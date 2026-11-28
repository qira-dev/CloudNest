/**
 * Shared upload constants, types, Web Crypto SHA-256 helper, and drag-and-drop
 * directory walker extracted from UploadsPage so upload logic is reusable
 * across pages (UploadsPage, FilesPage dropzone, etc.).
 */

export const CHUNK_SIZES = [8, 16, 32, 64] as const;
export const DEFAULT_CHUNK_MIB = 64;
export const DEFAULT_GLOBAL_WORKERS = 4;
export const MAX_PER_ACCOUNT_WORKERS = 2;
export const DIRECT_WORKER_POOL = 16;
export const MAX_PER_ACCOUNT_S3 = 32;
export const OBJECT_COUNT_WARN_THRESHOLD = 1000;
export const MAX_CHUNK_ATTEMPTS = 5;
export const TRANSIENT_UPLOAD_CODES = new Set([
  'provider_rate_limited',
  'account_busy',
  'provider_unavailable',
  'upload_failed',
]);

export interface QueueItem {
  id: string;
  file: File;
  parentId: string | null;
  path: string | null;
  status: 'waiting' | 'active' | 'done' | 'failed';
  message?: string;
}

export interface CapacityDetail {
  totalUsableBytes: number | null;
  shortfallBytes: number;
  accounts: Array<{ label: string; reasonCode: string | null; usableBytes: number | null }>;
  suggestedChunkSizeMiB: number | null;
}

export interface JobView {
  jobId: string;
  fileId: string | null;
  originalName: string | null;
  state: string;
  chunksCompleted: number;
  chunksTotal: number;
  bytesCompleted: number;
  sizeBytes: number;
  retryCount: number;
  safeErrorCode: string | null;
  resumable: boolean;
  cancellable: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ChunkPlanEntry {
  chunkIndex: number;
  offsetBytes: number;
  sizeBytes: number;
}

export interface DashboardSummary {
  accounts: Array<{ id: string; provider: string; displayLabel: string; status: string; quotaStatus: string }>;
  activeJobs: number;
  recentFiles: number;
  totalFiles: number;
}

/** SHA-256 via the platform Web Crypto API (no dependency). */
export async function sha256Hex(data: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Drag-drop walker: dropped FOLDERS come through as filesystem entries; every
 * file keeps its path so the queue can recreate the structure. A plain file
 * drop falls back to the flat file list.
 */
export async function filesFromDataTransfer(
  dt: DataTransfer,
): Promise<Array<{ file: File; relativePath: string | null }>> {
  const picked: Array<{ file: File; relativePath: string | null }> = [];
  const items = Array.from(dt.items ?? []);
  const entries = items
    .map((item) => (typeof item.webkitGetAsEntry === 'function' ? item.webkitGetAsEntry() : null))
    .filter((entry): entry is FileSystemEntry => entry !== null);
  if (entries.length === 0) {
    for (const file of Array.from(dt.files ?? [])) picked.push({ file, relativePath: null });
    return picked;
  }
  const readAll = async (reader: FileSystemDirectoryReader): Promise<FileSystemEntry[]> => {
    const all: FileSystemEntry[] = [];
    for (;;) {
      const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => {
        reader.readEntries((results) => resolve(results as FileSystemEntry[]), () => reject(new Error('read_failed')));
      });
      if (batch.length === 0) return all;
      all.push(...batch);
    }
  };
  const walk = async (entry: FileSystemEntry, path: string): Promise<void> => {
    if (entry.isFile) {
      const file = await new Promise<File | null>((resolve) => {
        (entry as FileSystemFileEntry).file(resolve, () => resolve(null));
      });
      if (file) picked.push({ file, relativePath: path });
      return;
    }
    if (path.split('/').length > 12) return;
    const children = await readAll((entry as FileSystemDirectoryEntry).createReader());
    for (const child of children) await walk(child, `${path}/${child.name}`);
  };
  for (const entry of entries) {
    try {
      await walk(entry, entry.name);
    } catch {
      // one unreadable entry must not sink the whole drop
    }
  }
  return picked;
}
