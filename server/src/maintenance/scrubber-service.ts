import type Database from 'better-sqlite3';

/**
 * Storage Integrity Scrubber & Auto-Heal Service.
 *
 * Scans active files, chunks, and provider placements to detect:
 *  1. Chunks whose active placement sits on a disconnected/unhealthy account.
 *  2. Auto-Heal: if a healthy mirror placement exists on a connected account,
 *     atomically promotes that mirror to active primary (`is_active = 1`).
 *  3. At-risk chunks with no healthy replica remaining.
 *  4. Orphan placements belonging to deleted files or removed accounts.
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

interface ActiveChunkRow {
  file_id: string;
  original_name: string;
  chunk_id: string;
  chunk_index: number;
  placement_id: string | null;
  provider_account_id: string | null;
  account_status: string | null;
  placement_state: string | null;
}

interface MirrorCandidateRow {
  id: string;
  provider_account_id: string;
  provider: string;
  display_label: string;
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

    const rows = this.db
      .prepare(
        `SELECT
           f.id AS file_id,
           f.original_name,
           c.id AS chunk_id,
           c.chunk_index,
           p.id AS placement_id,
           p.provider_account_id,
           pa.status AS account_status,
           p.state AS placement_state
         FROM files f
         JOIN file_chunks c ON c.file_id = f.id
         LEFT JOIN chunk_placements p ON p.chunk_id = c.id AND p.is_active = 1
         LEFT JOIN provider_accounts pa ON pa.id = p.provider_account_id
         WHERE f.state = 'completed' AND f.trashed_at IS NULL
         ORDER BY f.id, c.chunk_index`,
      )
      .all() as ActiveChunkRow[];

    const findHealthyMirror = this.db.prepare(
      `SELECT p.id, p.provider_account_id, pa.provider, pa.display_label
       FROM chunk_placements p
       JOIN provider_accounts pa ON pa.id = p.provider_account_id
       WHERE p.chunk_id = ?
         AND p.is_active = 0
         AND p.state IN ('uploaded', 'stored', 'verified')
         AND pa.status = 'connected'
       LIMIT 1`,
    );

    const promotePlacement = this.db.transaction((chunkId: string, newPlacementId: string) => {
      const now = new Date().toISOString();
      this.db
        .prepare('UPDATE chunk_placements SET is_active = 0, updated_at = ? WHERE chunk_id = ? AND is_active = 1')
        .run(now, chunkId);
      this.db
        .prepare('UPDATE chunk_placements SET is_active = 1, updated_at = ? WHERE id = ?')
        .run(now, newPlacementId);
    });

    let healthyChunks = 0;
    let healedChunks = 0;
    let atRiskChunks = 0;

    for (const row of rows) {
      const primaryOk =
        row.placement_id !== null &&
        row.account_status === 'connected' &&
        (row.placement_state === 'uploaded' || row.placement_state === 'stored' || row.placement_state === 'verified');

      if (primaryOk) {
        healthyChunks++;
        continue;
      }

      const mirror = findHealthyMirror.get(row.chunk_id) as MirrorCandidateRow | undefined;
      if (mirror && autoHeal) {
        promotePlacement(row.chunk_id, mirror.id);
        healedChunks++;
        healthyChunks++;
        if (findings.length < 100) {
          findings.push({
            severity: 'healed',
            fileId: row.file_id,
            fileName: row.original_name,
            chunkId: row.chunk_id,
            chunkIndex: row.chunk_index,
            detail: `Auto-healed by promoting healthy mirror on ${mirror.provider} (${mirror.display_label})`,
          });
        }
      } else {
        atRiskChunks++;
        if (findings.length < 100) {
          findings.push({
            severity: 'at_risk',
            fileId: row.file_id,
            fileName: row.original_name,
            chunkId: row.chunk_id,
            chunkIndex: row.chunk_index,
            detail: row.placement_id === null
              ? 'No active placement found for chunk'
              : `Primary account is ${row.account_status ?? 'missing'} (placement ${row.placement_state ?? 'unknown'})${mirror ? ' — healthy mirror available (enable auto-heal)' : ' — no healthy mirror'}`,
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
           WHERE f.state = 'deleted' AND p.state IN ('stored', 'verified')`,
        )
        .get() as { n: number }
    ).n;

    const report: ScrubReport = {
      runAt: new Date().toISOString(),
      durationMs: Date.now() - started,
      autoHealEnabled: autoHeal,
      filesScanned: activeFilesCount,
      chunksScanned: rows.length,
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
