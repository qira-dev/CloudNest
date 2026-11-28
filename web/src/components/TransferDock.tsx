import { useEffect, useRef, useState } from 'react';
import { ChevronDown, CloudUpload, Download, Upload } from 'lucide-react';
import { formatBytes } from './ui.js';
import { useI18n } from '../i18n-context.js';

/**
 * Always-available transfer dock fed strictly from server-persisted job rows,
 * enhanced with truthful observed throughput (MB/s) and ETA computed only from
 * real byte progression between server polls.
 */

export interface UploadDockJob {
  jobId: string;
  fileName: string | null;
  state: string;
  bytesCompleted: number;
  sizeBytes: number;
}

export interface DownloadDockJob {
  jobId: string;
  fileId: string | null;
  state: string;
  requestedBytes: number | null;
  bytesCompleted: number;
}

interface SpeedSample {
  lastBytes: number;
  lastTs: number;
  bps: number;
}

const ACTIVE_STATES = new Set(['queued', 'running', 'paused']);

function formatEta(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '';
  if (seconds < 60) return `~${Math.ceil(seconds)}s`;
  const mins = Math.floor(seconds / 60);
  const secs = Math.round(seconds % 60);
  if (mins < 60) return secs > 0 ? `~${mins}m ${secs}s` : `~${mins}m`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? `~${hrs}h ${remMins}m` : `~${hrs}h`;
}

export function TransferDock({
  uploads,
  downloads,
  onOpenUploads,
  onOpenDownloads,
  collapsed,
  onToggleCollapsed,
}: {
  uploads: UploadDockJob[];
  downloads: DownloadDockJob[];
  onOpenUploads: () => void;
  onOpenDownloads: () => void;
  collapsed: boolean;
  onToggleCollapsed: () => void;
}) {
  const { t, tf, plural } = useI18n();
  const samplesRef = useRef<Map<string, SpeedSample>>(new Map());
  const [speeds, setSpeeds] = useState<Record<string, number>>({});

  const visibleUploads = uploads.filter((job) => ACTIVE_STATES.has(job.state));
  const visibleDownloads = downloads.filter((job) => ACTIVE_STATES.has(job.state));

  useEffect(() => {
    const now = Date.now();
    const activeIds = new Set<string>();
    const nextSpeeds: Record<string, number> = {};
    const allJobs = [
      ...visibleUploads.map((j) => ({ id: j.jobId, bytes: j.bytesCompleted, state: j.state })),
      ...visibleDownloads.map((j) => ({ id: j.jobId, bytes: j.bytesCompleted, state: j.state })),
    ];
    for (const job of allJobs) {
      activeIds.add(job.id);
      const prev = samplesRef.current.get(job.id);
      if (!prev) {
        samplesRef.current.set(job.id, { lastBytes: job.bytes, lastTs: now, bps: 0 });
        continue;
      }
      if (job.state !== 'running') {
        samplesRef.current.set(job.id, { lastBytes: job.bytes, lastTs: now, bps: 0 });
        continue;
      }
      const dtSec = (now - prev.lastTs) / 1000;
      const dBytes = job.bytes - prev.lastBytes;
      if (dtSec >= 0.5 && dBytes > 0) {
        const instantBps = dBytes / dtSec;
        const smoothed = prev.bps > 0 ? prev.bps * 0.4 + instantBps * 0.6 : instantBps;
        samplesRef.current.set(job.id, { lastBytes: job.bytes, lastTs: now, bps: smoothed });
        nextSpeeds[job.id] = smoothed;
      } else if (prev.bps > 0 && dtSec < 12) {
        nextSpeeds[job.id] = prev.bps;
      }
    }
    for (const key of samplesRef.current.keys()) {
      if (!activeIds.has(key)) samplesRef.current.delete(key);
    }
    setSpeeds(nextSpeeds);
  }, [uploads, downloads]);

  if (visibleUploads.length === 0 && visibleDownloads.length === 0) return null;

  const percent = (done: number, total: number | null): number =>
    total !== null && total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;

  const telemetryLine = (jobId: string, done: number, total: number | null, state: string): string => {
    const pct = percent(done, total);
    const bps = state === 'running' ? (speeds[jobId] ?? 0) : 0;
    const parts: string[] = [`${pct}%`];
    if (bps > 0) {
      parts.push(`${formatBytes(Math.round(bps))}/s`);
      if (total !== null && total > done) {
        const eta = formatEta((total - done) / bps);
        if (eta) parts.push(`${eta} left`);
      }
    }
    return parts.join(' · ');
  };

  const count = visibleUploads.length + visibleDownloads.length;
  const totalDone = [...visibleUploads, ...visibleDownloads].reduce<number>((sum, job) => sum + job.bytesCompleted, 0);
  const totalSize = [
    ...visibleUploads.map((job) => job.sizeBytes),
    ...visibleDownloads.map((job) => job.requestedBytes),
  ].reduce<number>((sum, size) => sum + (size ?? 0), 0);
  const aggregate = percent(totalDone, totalSize > 0 ? totalSize : null);
  const ring = 2 * Math.PI * 8;

  if (collapsed) {
    return (
      <button
        type="button"
        className="transfer-dock-pill"
        aria-label={t.dock.ariaCollapsed}
        title={t.dock.expand}
        onClick={onToggleCollapsed}
      >
        <CloudUpload size={16} aria-hidden="true" />
        <span className="transfer-count">{count}</span>
        <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true" className="dock-pill-ring">
          <circle cx="10" cy="10" r="8" fill="none" stroke="var(--cn-border)" strokeWidth="2.5" />
          <circle
            cx="10" cy="10" r="8" fill="none"
            stroke="var(--cn-primary)" strokeWidth="2.5" strokeLinecap="round"
            strokeDasharray={`${(aggregate / 100) * ring} ${ring}`}
            transform="rotate(-90 10 10)"
          />
        </svg>
      </button>
    );
  }

  return (
    <aside className="transfer-dock" aria-label={t.dock.aria}>
      <div className="dock-head">
        <CloudUpload size={15} aria-hidden="true" />
        <strong>
          {visibleDownloads.length === 0
            ? plural(t.dock.uploadsOnly, visibleUploads.length)
            : visibleUploads.length === 0
              ? plural(t.dock.downloadsOnly, visibleDownloads.length)
              : tf(t.dock.both, { up: visibleUploads.length, down: visibleDownloads.length })}
        </strong>
        <button
          type="button"
          className="dock-collapse-btn"
          aria-label={t.dock.collapse}
          title={t.dock.collapse}
          onClick={onToggleCollapsed}
        >
          <ChevronDown size={16} aria-hidden="true" />
        </button>
      </div>
      <ul className="dock-rows">
        {visibleUploads.map((job) => {
          const pct = percent(job.bytesCompleted, job.sizeBytes);
          return (
            <li key={job.jobId} className="dock-row">
              <Upload size={14} aria-hidden="true" className="muted" />
              <div className="dock-row-body">
                <span className="dock-row-name ellipsis" title={job.fileName ?? ''}>
                  {job.fileName ?? t.fileTypes.file}
                </span>
                <div className="progress-track dock-progress" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
                  <div className="progress-fill" style={{ width: `${pct}%` }} />
                </div>
                <span className="muted small">{telemetryLine(job.jobId, job.bytesCompleted, job.sizeBytes, job.state)}</span>
              </div>
              <span className={`state state-${job.state === 'paused' ? 'bad' : 'warn'}`}>
                {(t.states.job as Record<string, string | undefined>)[job.state] ?? job.state}
              </span>
            </li>
          );
        })}
        {visibleDownloads.map((job) => {
          const pct = percent(job.bytesCompleted, job.requestedBytes);
          return (
            <li key={job.jobId} className="dock-row">
              <Download size={14} aria-hidden="true" className="muted" />
              <div className="dock-row-body">
                <span className="dock-row-name ellipsis">{tf(t.dock.downloadRow, { bytes: formatBytes(job.bytesCompleted) })}</span>
                <div className="progress-track dock-progress" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
                  <div className="progress-fill" style={{ width: `${pct}%` }} />
                </div>
                <span className="muted small">{telemetryLine(job.jobId, job.bytesCompleted, job.requestedBytes, job.state)}</span>
              </div>
              <span className={`state state-${job.state === 'paused' ? 'bad' : 'warn'}`}>
                {(t.states.job as Record<string, string | undefined>)[job.state] ?? job.state}
              </span>
            </li>
          );
        })}
      </ul>
      <div className="dock-links">
        {visibleUploads.length > 0 && (
          <button type="button" className="btn-inline" onClick={onOpenUploads}>{t.dock.openUploads}</button>
        )}
        {visibleDownloads.length > 0 && (
          <button type="button" className="btn-inline" onClick={onOpenDownloads}>{t.dock.openDownloads}</button>
        )}
      </div>
    </aside>
  );
}
