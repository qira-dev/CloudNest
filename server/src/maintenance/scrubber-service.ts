import type Database from 'better-sqlite3';

/**
 * Storage Integrity Scrubber & Auto-Heal Service.
 *
 * Scans active completed files and groups all active (`is_active = 1`)
 * placements per chunk (both `primary` and `mirror` replicas from M0015):
 *  1. Healthy: at least one active primary placement is on a connected account
 *     in state `uploaded` or `verified`.
 *  2. Auto-Heal: if the primary is unhealthy/missing AND a healthy active
 *     `mirror` placement exists on a connected account, atomically deactivates
 *     the broken primary (`is_active = 0`) and promotes the healthy active
 *     mirror to `placement_role = 'primary'`. Never promotes stale `is_active = 0` rows.
 *  3. At-Risk: zero healthy active placements remain for the chunk.
 *  4. Orphans: counts placements on deleted files still in uploaded/verified/deletion_pending.
 */

export interface ScrubFinding {
  severity: 'healed' | 'at_risk' | 'orphan';
  fileId: string;
  fileName: string;
  chunkId: string;
  chunkIndex: number;
  detail: string;
}

export interface ScrubReport {
  runAt: string;
  durationMs: number;
  autoHealEnabled: boolean;
  filesScanned: number;
  chunksScanned: number;
  healthyChunks: number;
  healedChunks: number;
  atRiskChunks: number;
  orphanPlacements: number;
  findings: ScrubFinding[];
}

interface JoinedChunkPlacementRow {
  file_id: string;
  original_name: string;
  chunk_id: string;
  chunk_index: number;
  placement_id: string | null;
  placement_role: string | null;
  placement_state: string | null;
  provider: string | null;
  display_label: string | null;
  account_status: string | null;
}

interface ChunkGroup {
  fileId: string;
  fileName: string;
  chunkId: string;
  chunkIndex: number;
  placements: Array<{
    id: string;
    role: string;
    state: string;
    provider: string;
    displayLabel: string;
    accountStatus: string;
    healthy: boolean;
  }>;
}

export class ScrubberService {
  private lastReport: ScrubReport | null = null;

  constructor(private readonly db: Database.Database) {}

  getLastReport(): ScrubReport | null {
    return this.lastReport;
  }

  runScrub(options: { autoHeal?: boolean } = {}): ScrubReport {
    const autoHeal = options.autoHeal ?? true;
    const started = Date.now();
    const findings: ScrubFinding[] = [];

    const activeFilesCount = (
      this.db
        .prepare("SELECT COUNT(*) AS n FROM files WHERE state = 'completed' AND trashed_at IS NULL")
        .get() as { n: number }
    ).n;

    // Single batch query (zero N+1) across all active placements per chunk
    const rows = this.db
      .prepare(
        `SELECT
           f.id AS file_id,
           f.original_name,
           c.id AS chunk_id,
           c.chunk_index,
           p.id AS placement_id,
           p.placement_role,
           p.state AS placement_state,
           pa.provider,
           pa.display_label,
           pa.status AS account_status
         FROM files f
         JOIN file_chunks c ON c.file_id = f.id
         LEFT JOIN chunk_placements p ON p.chunk_id = c.id AND p.is_active = 1
         LEFT JOIN provider_accounts pa ON pa.id = p.provider_account_id
         WHERE f.state = 'completed' AND f.trashed_at IS NULL
         ORDER BY f.id, c.chunk_index`,
      )
      .all() as JoinedChunkPlacementRow[];

    const groups = new Map<string, ChunkGroup>();
    for (const r of rows) {
      let g = groups.get(r.chunk_id);
      if (!g) {
        g = {
          fileId: r.file_id,
          fileName: r.original_name,
          chunkId: r.chunk_id,
          chunkIndex: r.chunk_index,
          placements: [],
        };
        groups.set(r.chunk_id, g);
      }
      if (r.placement_id) {
        const healthy =
          r.account_status === 'connected' &&
          (r.placement_state === 'uploaded' || r.placement_state === 'verified');
        g.placements.push({
          id: r.placement_id,
          role: r.placement_role ?? 'primary',
          state: r.placement_state ?? 'unknown',
          provider: r.provider ?? 'unknown',
          displayLabel: r.display_label ?? 'unknown',
          accountStatus: r.account_status ?? 'missing',
          healthy,
        });
      }
    }

    const promoteMirrorToPrimary = this.db.transaction((unhealthyPrimaryIds: string[], healthyMirrorId: string) => {
      const now = new Date().toISOString();
      for (const badId of unhealthyPrimaryIds) {
        this.db
          .prepare('UPDATE chunk_placements SET is_active = 0, updated_at = ? WHERE id = ?')
          .run(now, badId);
      }
      this.db
        .prepare("UPDATE chunk_placements SET placement_role = 'primary', is_active = 1, updated_at = ? WHERE id = ?")
        .run(now, healthyMirrorId);
    });

    let healthyChunks = 0;
    let healedChunks = 0;
    let atRiskChunks = 0;

    for (const g of groups.values()) {
      const healthyPrimary = g.placements.find((p) => p.role === 'primary' && p.healthy);
      if (healthyPrimary) {
        healthyChunks++;
        continue;
      }

      const healthyMirror = g.placements.find((p) => p.role === 'mirror' && p.healthy);
      if (healthyMirror && autoHeal) {
        const badPrimaries = g.placements.filter((p) => p.role === 'primary' && !p.healthy).map((p) => p.id);
        promoteMirrorToPrimary(badPrimaries, healthyMirror.id);
        healedChunks++;
        healthyChunks++;
        if (findings.length < 100) {
          findings.push({
            severity: 'healed',
            fileId: g.fileId,
            fileName: g.fileName,
            chunkId: g.chunkId,
            chunkIndex: g.chunkIndex,
            detail: `Auto-healed by promoting healthy active mirror on ${healthyMirror.provider} (${healthyMirror.displayLabel}) to primary`,
          });
        }
      } else if (healthyMirror && !autoHeal) {
        // Chunk is still readable via its active mirror, but primary needs healing
        healthyChunks++;
        if (findings.length < 100) {
          findings.push({
            severity: 'at_risk',
            fileId: g.fileId,
            fileName: g.fileName,
            chunkId: g.chunkId,
            chunkIndex: g.chunkIndex,
            detail: `Primary placement unhealthy; active mirror on ${healthyMirror.provider} (${healthyMirror.displayLabel}) available (enable Auto-Heal to promote)`,
          });
        }
      } else {
        atRiskChunks++;
        if (findings.length < 100) {
          const primary = g.placements.find((p) => p.role === 'primary');
          findings.push({
            severity: 'at_risk',
            fileId: g.fileId,
            fileName: g.fileName,
            chunkId: g.chunkId,
            chunkIndex: g.chunkIndex,
            detail: !primary
              ? 'No active placement found for chunk'
              : `Primary account is ${primary.accountStatus} (placement ${primary.state}) — no healthy active mirror`,
          });
        }
      }
    }

    const orphanPlacements = (
      this.db
        .prepare(
          `SELECT COUNT(*) AS n
           FROM chunk_placements p
           JOIN file_chunks c ON c.id = p.chunk_id
           JOIN files f ON f.id = c.file_id
           WHERE f.state = 'deleted' AND p.state IN ('uploaded', 'verified', 'deletion_pending')`,
        )
        .get() as { n: number }
    ).n;

    const report: ScrubReport = {
      runAt: new Date().toISOString(),
      durationMs: Date.now() - started,
      autoHealEnabled: autoHeal,
      filesScanned: activeFilesCount,
      chunksScanned: groups.size,
      healthyChunks,
      healedChunks,
      atRiskChunks,
      orphanPlacements,
      findings,
    };
    this.lastReport = report;
    return report;
  }
}
