import { useEffect, useState } from 'react';
import { Copy, Download, ExternalLink, FolderInput, History, Pencil, RotateCcw, Share2, Trash2, X } from 'lucide-react';
import { api } from '../api.js';
import { useFileActions } from './FileActionsProvider.js';
import { Badge, TypeIcon, formatBytes, formatDateTime } from './ui.js';
import { useI18n } from '../i18n-context.js';

export interface InspectorFile {
  id: string;
  originalName: string;
  sizeBytes: number;
  mimeType: string | null;
  chunkCount: number;
  chunkSizeBytes: number;
  state: string;
  storedAcross: string[];
  storageHealth?: {
    status: 'ok' | 'account_unavailable';
    unavailable: Array<{ accountId: string; label: string; accountStatus: string }>;
  };
  createdAt: string;
  completedAt: string | null;
}

type PreviewKind = 'image' | 'video' | 'audio' | 'pdf' | 'none';

function detectPreviewKind(name: string, mimeType: string | null): PreviewKind {
  const mime = (mimeType ?? '').toLowerCase();
  const ext = name.toLowerCase().split('.').pop() ?? '';
  if (mime.startsWith('image/') || ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'avif', 'svg'].includes(ext)) {
    return 'image';
  }
  if (mime.startsWith('video/') || ['mp4', 'webm', 'mov', 'ogv'].includes(ext)) {
    return 'video';
  }
  if (mime.startsWith('audio/') || ['mp3', 'wav', 'flac', 'm4a', 'ogg', 'aac'].includes(ext)) {
    return 'audio';
  }
  if (mime === 'application/pdf' || ext === 'pdf') {
    return 'pdf';
  }
  return 'none';
}

export function FileInspectorDrawer({
  file,
  onClose,
  onReload,
  onGoToCloudAccounts,
}: {
  file: InspectorFile;
  onClose: () => void;
  onReload: () => void | Promise<void>;
  onGoToCloudAccounts?: () => void;
}) {
  const { t, tf } = useI18n();
  const actions = useFileActions();

  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const canPreview = file.state === 'completed' && file.storageHealth?.status !== 'account_unavailable';
  const kind = canPreview ? detectPreviewKind(file.originalName, file.mimeType) : 'none';
  const inlineUrl = api.inlineUrl(file.id);

  return (
    <div className="drawer-backdrop" onClick={onClose}>
      <aside
        className="drawer-panel"
        role="dialog"
        aria-modal="true"
        aria-label={t.files.details.title}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="drawer-head">
          <span className="drawer-title-wrap">
            <TypeIcon name={file.originalName} size={20} />
            <h2 className="drawer-title ellipsis" title={file.originalName}>{file.originalName}</h2>
          </span>
          <button type="button" className="btn-inline" aria-label={t.common.close} onClick={onClose}>
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <div className="drawer-body">
          <div className="preview-stage">
            {kind === 'image' ? (
              <img className="preview-img" src={inlineUrl} alt={file.originalName} loading="lazy" />
            ) : kind === 'video' ? (
              <video className="preview-video" controls preload="metadata" src={inlineUrl} />
            ) : kind === 'audio' ? (
              <div className="preview-audio-wrap">
                <TypeIcon name={file.originalName} size={36} />
                <audio className="preview-audio" controls preload="metadata" src={inlineUrl} />
              </div>
            ) : kind === 'pdf' ? (
              <iframe className="preview-pdf" src={inlineUrl} title={file.originalName} />
            ) : (
              <div className="preview-placeholder">
                <TypeIcon name={file.originalName} size={40} />
                <span className="muted small">{formatBytes(file.sizeBytes)}</span>
              </div>
            )}
          </div>

          <div className="drawer-actions">
            <button
              type="button"
              className="btn-primary btn-compact"
              disabled={file.state !== 'completed'}
              onClick={() => actions.download(file)}
            >
              <Download size={14} aria-hidden="true" />
              {t.downloads.download}
            </button>
            {kind !== 'none' && (
              <a
                className="btn-secondary btn-compact"
                href={inlineUrl}
                target="_blank"
                rel="noopener noreferrer"
              >
                <ExternalLink size={14} aria-hidden="true" />
                Open
              </a>
            )}
            <button
              type="button"
              className="btn-secondary btn-compact"
              disabled={file.state !== 'completed'}
              onClick={() => actions.share(file, onReload)}
            >
              <Share2 size={14} aria-hidden="true" />
              {t.table.share}
            </button>
            <button
              type="button"
              className="btn-secondary btn-compact"
              onClick={() => actions.rename(file, onReload)}
            >
              <Pencil size={14} aria-hidden="true" />
              {t.table.rename}
            </button>
            <button
              type="button"
              className="btn-secondary btn-compact"
              onClick={() => actions.move([file], onReload)}
            >
              <FolderInput size={14} aria-hidden="true" />
              {t.table.move}
            </button>
            <button
              type="button"
              className="btn-secondary btn-compact"
              disabled={file.state !== 'completed'}
              onClick={() => actions.mirror(file, onReload)}
            >
              <Copy size={14} aria-hidden="true" />
              {t.table.mirror}
            </button>
            <button
              type="button"
              className="btn-danger btn-compact"
              disabled={file.state === 'deleted'}
              onClick={() => {
                actions.remove(file, () => {
                  onClose();
                  return onReload();
                });
              }}
            >
              <Trash2 size={14} aria-hidden="true" />
              {t.table.delete}
            </button>
          </div>

          <ul className="plain-list drawer-meta">
            <li><strong>{t.files.details.sizeLabel}</strong> {formatBytes(file.sizeBytes)} ({file.sizeBytes.toLocaleString()} bytes)</li>
            <li><strong>{t.files.details.typeLabel}</strong> {file.mimeType ?? t.common.unknown}</li>
            <li><strong>{t.files.details.chunksLabel}</strong> {tf(t.files.details.chunksValue, { count: file.chunkCount, size: formatBytes(file.chunkSizeBytes) })}</li>
            <li>
              <strong>{t.files.details.stateLabel}</strong>{' '}
              <Badge tone={file.state === 'completed' ? 'ok' : 'warn'}>{file.state}</Badge>
            </li>
            <li><strong>{t.files.details.storedAcrossLabel}</strong> {file.storedAcross.length === 0 ? t.common.notPlaced : file.storedAcross.join(', ')}</li>
            <li>
              <strong>{t.files.details.availabilityLabel}</strong>{' '}
              {file.storageHealth?.status === 'account_unavailable' ? (
                <>
                  {tf(t.files.details.reconnectRequired, {
                    accounts: file.storageHealth.unavailable.map((u) => u.label).join(', '),
                  })}
                  {onGoToCloudAccounts && (
                    <button type="button" className="btn-inline" style={{ marginLeft: 8 }} onClick={onGoToCloudAccounts}>
                      {t.files.details.goToCloudAccounts}
                    </button>
                  )}
                </>
              ) : (
                t.files.details.allAccountsOk
              )}
            </li>
            <li><strong>{t.files.details.createdLabel}</strong> {formatDateTime(file.createdAt)}</li>
            <li><strong>{t.files.details.completedLabel}</strong> {formatDateTime(file.completedAt)}</li>
          </ul>
          <VersionHistoryBlock fileId={file.id} onRestored={onReload} />
        </div>
      </aside>
    </div>
  );
}

interface VersionEntry {
  id: string;
  versionNumber: number;
  originalName: string;
  sizeBytes: number;
  chunkCount: number;
  createdAt: string;
}

function VersionHistoryBlock({ fileId, onRestored }: { fileId: string; onRestored: () => Promise<void> | void }) {
  const [versions, setVersions] = useState<VersionEntry[]>([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void api.listFileVersions(fileId).then((r) => {
      if (active && r.status === 200) {
        setVersions((r.data as { versions: VersionEntry[] }).versions ?? []);
      }
    });
    return () => { active = false; };
  }, [fileId]);

  async function saveSnapshot() {
    setBusy(true);
    setMsg(null);
    try {
      const r = await api.createFileVersion(fileId);
      if (r.status === 201) {
        const list = await api.listFileVersions(fileId);
        if (list.status === 200) setVersions((list.data as { versions: VersionEntry[] }).versions ?? []);
        setMsg('Snapshot saved.');
      }
    } finally {
      setBusy(false);
    }
  }

  async function restore(versionId: string, verNum: number) {
    setBusy(true);
    setMsg(null);
    try {
      const r = await api.restoreFileVersion(fileId, versionId);
      if (r.status === 200) {
        const list = await api.listFileVersions(fileId);
        if (list.status === 200) setVersions((list.data as { versions: VersionEntry[] }).versions ?? []);
        await onRestored();
        setMsg(`Restored v${verNum} (previous state saved automatically).`);
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ marginTop: 18, paddingTop: 14, borderTop: '1px solid var(--cn-border)' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 8 }}>
        <strong style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13.5 }}>
          <History size={15} aria-hidden="true" /> Version History (up to 5)
        </strong>
        <button type="button" className="btn-secondary btn-compact" disabled={busy} onClick={() => void saveSnapshot()}>
          Save Snapshot
        </button>
      </div>
      {msg && <p className="muted small" role="status" style={{ marginBottom: 6 }}>{msg}</p>}
      {versions.length === 0 ? (
        <p className="muted small">No saved snapshots yet. Click Save Snapshot to lock in a restorable point.</p>
      ) : (
        <ul className="plain-list" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {versions.map((v) => (
            <li key={v.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, fontSize: 12.5 }}>
              <span>
                <strong>v{v.versionNumber}</strong> · {formatBytes(v.sizeBytes)} · <span className="muted">{formatDateTime(v.createdAt)}</span>
              </span>
              <button
                type="button"
                className="btn-inline"
                disabled={busy}
                onClick={() => void restore(v.id, v.versionNumber)}
              >
                <RotateCcw size={12} aria-hidden="true" /> Restore
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
