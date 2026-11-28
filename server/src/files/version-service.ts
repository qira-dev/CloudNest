import crypto from 'node:crypto';
import type Database from 'better-sqlite3';

/**
 * File Versioning Service (M0022).
 *
 * Preserves up to MAX_VERSIONS_PER_FILE (5) immutable snapshots of a file's
 * metadata (including manifest_hash), chunk hashes/encryption algorithms, and
 * ALL active placements per chunk (preserving both primary and mirror replicas).
 * Restores run atomically in a single transaction (capturing the pre-restore
 * state first and pruning only after commit).
 */

export const MAX_VERSIONS_PER_FILE = 5;

export interface FileVersionRecord {
  id: string;
  fileId: string;
  versionNumber: number;
  originalName: string;
  sizeBytes: number;
  sha256: string | null;
  chunkCount: number;
  createdAt: string;
  createdBy: string | null;
}

interface SnapshotPlacement {
  id: string;
  role: string;
}

interface SnapshotChunk {
  chunkId: string;
  chunkIndex: number;
  offsetBytes: number;
  sizeBytes: number;
  sha256: string | null;
  encryptionAlg: string | null;
  activePlacements: SnapshotPlacement[];
}

interface SnapshotEnvelope {
  manifestHash: string | null;
  chunks: SnapshotChunk[];
}

interface VersionRow {
  id: string;
  file_id: string;
  version_number: number;
  original_name: string;
  size_bytes: number;
  sha256: string | null;
  chunk_snapshot_json: string;
  created_at: string;
  created_by: string | null;
}

export class FileVersionService {
  constructor(private readonly db: Database.Database) {}

  private parseSnapshot(raw: string): SnapshotEnvelope {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const env = parsed as Partial<SnapshotEnvelope>;
        return {
          manifestHash: typeof env.manifestHash === 'string' ? env.manifestHash : null,
          chunks: Array.isArray(env.chunks) ? env.chunks : [],
        };
      }
      if (Array.isArray(parsed)) {
        // Legacy array format backwards compatibility
        return {
          manifestHash: null,
          chunks: parsed.map((c: Record<string, unknown>) => ({
            chunkId: String(c['chunkId'] ?? ''),
            chunkIndex: Number(c['chunkIndex'] ?? 0),
            offsetBytes: Number(c['offsetBytes'] ?? 0),
            sizeBytes: Number(c['sizeBytes'] ?? 0),
            sha256: typeof c['sha256'] === 'string' ? c['sha256'] : null,
            encryptionAlg: typeof c['encryptionAlg'] === 'string' ? c['encryptionAlg'] : null,
            activePlacements: typeof c['activePlacementId'] === 'string'
              ? [{ id: c['activePlacementId'], role: 'primary' }]
              : [],
          })),
        };
      }
    } catch {
      // fall through
    }
    return { manifestHash: null, chunks: [] };
  }

  private captureCurrentChunks(fileId: string): SnapshotChunk[] {
    const chunkRows = this.db
      .prepare(
        `SELECT id, chunk_index, offset_bytes, size_bytes, sha256, encryption_alg
         FROM file_chunks
         WHERE file_id = ?
         ORDER BY chunk_index ASC`,
      )
      .all(fileId) as Array<{
        id: string;
        chunk_index: number;
        offset_bytes: number;
        size_bytes: number;
        sha256: string;
        encryption_alg: string | null;
      }>;

    const placementRows = this.db
      .prepare(
        `SELECT p.id, p.chunk_id, p.placement_role
         FROM chunk_placements p
         JOIN file_chunks c ON c.id = p.chunk_id
         WHERE c.file_id = ? AND p.is_active = 1`,
      )
      .all(fileId) as Array<{ id: string; chunk_id: string; placement_role: string | null }>;

    const byChunk = new Map<string, SnapshotPlacement[]>();
    for (const p of placementRows) {
      const list = byChunk.get(p.chunk_id) ?? [];
      list.push({ id: p.id, role: p.placement_role ?? 'primary' });
      byChunk.set(p.chunk_id, list);
    }

    return chunkRows.map((c) => ({
      chunkId: c.id,
      chunkIndex: c.chunk_index,
      offsetBytes: c.offset_bytes,
      sizeBytes: c.size_bytes,
      sha256: c.sha256,
      encryptionAlg: c.encryption_alg,
      activePlacements: byChunk.get(c.id) ?? [],
    }));
  }

  private insertSnapshotRaw(fileId: string, createdBy: string | null): FileVersionRecord | null {
    const file = this.db
      .prepare('SELECT id, original_name, size_bytes, whole_sha256, manifest_hash FROM files WHERE id = ?')
      .get(fileId) as {
        id: string;
        original_name: string;
        size_bytes: number;
        whole_sha256: string | null;
        manifest_hash: string | null;
      } | undefined;
    if (!file) return null;

    const chunks = this.captureCurrentChunks(fileId);
    const envelope: SnapshotEnvelope = { manifestHash: file.manifest_hash, chunks };
    const now = new Date().toISOString();
    const id = crypto.randomUUID();

    const latest = this.db
      .prepare('SELECT COALESCE(MAX(version_number), 0) AS maxVer FROM file_versions WHERE file_id = ?')
      .get(fileId) as { maxVer: number };
    const versionNumber = latest.maxVer + 1;

    this.db
      .prepare(
        `INSERT INTO file_versions
          (id, file_id, version_number, original_name, size_bytes, sha256, chunk_snapshot_json, created_at, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        fileId,
        versionNumber,
        file.original_name,
        file.size_bytes,
        file.whole_sha256,
        JSON.stringify(envelope),
        now,
        createdBy,
      );

    return {
      id,
      fileId,
      versionNumber,
      originalName: file.original_name,
      sizeBytes: file.size_bytes,
      sha256: file.whole_sha256,
      chunkCount: chunks.length,
      createdAt: now,
      createdBy,
    };
  }

  private pruneOldVersions(fileId: string, protectVersionId?: string): void {
    if (protectVersionId) {
      this.db
        .prepare(
          `DELETE FROM file_versions
           WHERE file_id = ?
             AND id <> ?
             AND id NOT IN (
               SELECT id FROM file_versions WHERE file_id = ? ORDER BY version_number DESC LIMIT ?
             )`,
        )
        .run(fileId, protectVersionId, fileId, MAX_VERSIONS_PER_FILE);
    } else {
      this.db
        .prepare(
          `DELETE FROM file_versions
           WHERE file_id = ?
             AND id NOT IN (
               SELECT id FROM file_versions WHERE file_id = ? ORDER BY version_number DESC LIMIT ?
             )`,
        )
        .run(fileId, fileId, MAX_VERSIONS_PER_FILE);
    }
  }

  listVersions(fileId: string): FileVersionRecord[] {
    const rows = this.db
      .prepare(
        `SELECT id, file_id, version_number, original_name, size_bytes, sha256, chunk_snapshot_json, created_at, created_by
         FROM file_versions
         WHERE file_id = ?
         ORDER BY version_number DESC`,
      )
      .all(fileId) as VersionRow[];
    return rows.map((r) => {
      const env = this.parseSnapshot(r.chunk_snapshot_json);
      return {
        id: r.id,
        fileId: r.file_id,
        versionNumber: r.version_number,
        originalName: r.original_name,
        sizeBytes: r.size_bytes,
        sha256: r.sha256,
        chunkCount: env.chunks.length,
        createdAt: r.created_at,
        createdBy: r.created_by,
      };
    });
  }

  /** Capture an immutable snapshot of a file's current metadata & active placements. */
  createSnapshot(fileId: string, createdBy: string | null = null): FileVersionRecord | null {
    const run = this.db.transaction(() => {
      const rec = this.insertSnapshotRaw(fileId, createdBy);
      if (rec) this.pruneOldVersions(fileId);
      return rec;
    });
    return run();
  }

  /** Atomically capture pre-restore snapshot, restore target version metadata + chunks + placements, and prune. */
  restoreVersion(fileId: string, versionId: string, actor: string | null = null): { restored: boolean; versionNumber?: number } {
    const run = this.db.transaction(() => {
      const target = this.db
        .prepare(
          `SELECT id, file_id, version_number, original_name, size_bytes, sha256, chunk_snapshot_json
           FROM file_versions
           WHERE id = ? AND file_id = ?`,
        )
        .get(versionId, fileId) as VersionRow | undefined;
      if (!target) return { restored: false };

      const env = this.parseSnapshot(target.chunk_snapshot_json);

      // Snapshot the current live state inside the SAME transaction before mutating
      this.insertSnapshotRaw(fileId, actor);

      const now = new Date().toISOString();
      this.db
        .prepare('UPDATE files SET original_name = ?, size_bytes = ?, whole_sha256 = ?, manifest_hash = ? WHERE id = ?')
        .run(target.original_name, target.size_bytes, target.sha256, env.manifestHash, fileId);

      for (const ch of env.chunks) {
        if (ch.sha256 !== null) {
          this.db
            .prepare('UPDATE file_chunks SET size_bytes = ?, sha256 = ?, encryption_alg = ?, updated_at = ? WHERE id = ? AND file_id = ?')
            .run(ch.sizeBytes, ch.sha256, ch.encryptionAlg, now, ch.chunkId, fileId);
        }
        if (ch.activePlacements.length === 0) continue;

        const validPlacements = ch.activePlacements.filter((pl) =>
          Boolean(this.db.prepare('SELECT id FROM chunk_placements WHERE id = ? AND chunk_id = ?').get(pl.id, ch.chunkId)),
        );
        if (validPlacements.length === 0) continue;

        this.db
          .prepare('UPDATE chunk_placements SET is_active = 0, updated_at = ? WHERE chunk_id = ? AND is_active = 1')
          .run(now, ch.chunkId);
        for (const pl of validPlacements) {
          this.db
            .prepare('UPDATE chunk_placements SET is_active = 1, placement_role = ?, updated_at = ? WHERE id = ?')
            .run(pl.role, now, pl.id);
        }
      }

      // Prune only AFTER restore succeeds, protecting the restored version
      this.pruneOldVersions(fileId, target.id);
      return { restored: true, versionNumber: target.version_number };
    });

    return run();
  }
}
