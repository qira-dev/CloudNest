import crypto from 'node:crypto';
import type Database from 'better-sqlite3';

/**
 * File Versioning Service (M0022).
 *
 * Preserves up to MAX_VERSIONS_PER_FILE (5) immutable snapshots of a file's
 * metadata and active chunk placements. Snapshots can be created automatically
 * or manually before destructive edits, listed in the File Inspector Drawer,
 * and restored in one click (automatically saving the current state as a new
 * version first so nothing is ever lost).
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

interface SnapshotChunk {
  chunkId: string;
  chunkIndex: number;
  offsetBytes: number;
  sizeBytes: number;
  sha256: string | null;
  encryptionAlg: string | null;
  activePlacementId: string | null;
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
      let chunkCount = 0;
      try {
        const parsed = JSON.parse(r.chunk_snapshot_json) as unknown[];
        if (Array.isArray(parsed)) chunkCount = parsed.length;
      } catch {
        chunkCount = 0;
      }
      return {
        id: r.id,
        fileId: r.file_id,
        versionNumber: r.version_number,
        originalName: r.original_name,
        sizeBytes: r.size_bytes,
        sha256: r.sha256,
        chunkCount,
        createdAt: r.created_at,
        createdBy: r.created_by,
      };
    });
  }

  /** Capture an immutable snapshot of a file's current metadata & active chunk placements. */
  createSnapshot(fileId: string, createdBy: string | null = null): FileVersionRecord | null {
    const file = this.db
      .prepare('SELECT id, original_name, size_bytes, whole_sha256 FROM files WHERE id = ?')
      .get(fileId) as { id: string; original_name: string; size_bytes: number; whole_sha256: string | null } | undefined;
    if (!file) return null;

    const chunks = this.db
      .prepare(
        `SELECT c.id AS chunkId, c.chunk_index AS chunkIndex, c.offset_bytes AS offsetBytes,
                c.size_bytes AS sizeBytes, c.sha256, c.encryption_alg AS encryptionAlg,
                p.id AS activePlacementId
         FROM file_chunks c
         LEFT JOIN chunk_placements p ON p.chunk_id = c.id AND p.is_active = 1
         WHERE c.file_id = ?
         ORDER BY c.chunk_index ASC`,
      )
      .all(fileId) as SnapshotChunk[];

    const now = new Date().toISOString();
    const id = crypto.randomUUID();

    const insertAndPrune = this.db.transaction(() => {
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
          JSON.stringify(chunks),
          now,
          createdBy,
        );

      // Retain at most MAX_VERSIONS_PER_FILE newest snapshots
      this.db
        .prepare(
          `DELETE FROM file_versions
           WHERE file_id = ?
             AND id NOT IN (
               SELECT id FROM file_versions WHERE file_id = ? ORDER BY version_number DESC LIMIT ?
             )`,
        )
        .run(fileId, fileId, MAX_VERSIONS_PER_FILE);

      return versionNumber;
    });

    const versionNumber = insertAndPrune();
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

  /** Restore a saved version's metadata and active chunk placements, preserving current state first. */
  restoreVersion(fileId: string, versionId: string, actor: string | null = null): { restored: boolean; versionNumber?: number } {
    const target = this.db
      .prepare(
        `SELECT id, file_id, version_number, original_name, size_bytes, sha256, chunk_snapshot_json
         FROM file_versions
         WHERE id = ? AND file_id = ?`,
      )
      .get(versionId, fileId) as VersionRow | undefined;
    if (!target) return { restored: false };

    let snapshot: SnapshotChunk[] = [];
    try {
      snapshot = JSON.parse(target.chunk_snapshot_json) as SnapshotChunk[];
    } catch {
      return { restored: false };
    }

    // Snapshot the current live state before overwriting so the restore is reversible
    this.createSnapshot(fileId, actor);

    const now = new Date().toISOString();
    const applyRestore = this.db.transaction(() => {
      this.db
        .prepare('UPDATE files SET original_name = ?, size_bytes = ?, whole_sha256 = ? WHERE id = ?')
        .run(target.original_name, target.size_bytes, target.sha256, fileId);

      for (const ch of snapshot) {
        if (!ch.activePlacementId) continue;
        const exists = this.db
          .prepare('SELECT id FROM chunk_placements WHERE id = ? AND chunk_id = ?')
          .get(ch.activePlacementId, ch.chunkId) as { id: string } | undefined;
        if (!exists) continue;
        this.db
          .prepare('UPDATE chunk_placements SET is_active = 0, updated_at = ? WHERE chunk_id = ? AND is_active = 1')
          .run(now, ch.chunkId);
        this.db
          .prepare('UPDATE chunk_placements SET is_active = 1, updated_at = ? WHERE id = ?')
          .run(now, ch.activePlacementId);
      }
    });

    applyRestore();
    return { restored: true, versionNumber: target.version_number };
  }
}
