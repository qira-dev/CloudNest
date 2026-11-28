import { useCallback, useEffect, useState } from 'react';
import { Download, RefreshCw, ShieldCheck } from 'lucide-react';
import { api } from '../api.js';
import { Badge, EmptyState, SkeletonRows, formatDateTime } from './ui.js';

interface AuditEventRow {
  id: string;
  created_at: string;
  event_type: string;
  success: number;
  reason_code: string;
  metadata_json: string | null;
}

/**
 * Security & Operational Audit Log Panel (Phase 2).
 * Connects the backend `/api/maintenance/audit-events/export` endpoint directly
 * to Settings -> Security with live viewing + 1-click JSON & CSV export.
 */
export function AuditLogPanel() {
  const [events, setEvents] = useState<AuditEventRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.auditEvents();
      if (res.status === 200) {
        const data = res.data as { events?: AuditEventRow[] };
        setEvents((data.events ?? []).slice(0, 100));
      } else {
        setError('Could not load audit events.');
      }
    } catch {
      setError('Network error while loading audit events.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const query = filter.trim().toLowerCase();
  const visible = query
    ? events.filter(
        (ev) =>
          ev.event_type.toLowerCase().includes(query) ||
          ev.reason_code.toLowerCase().includes(query),
      )
    : events;

  return (
    <section className="card">
      <div className="card-head">
        <div>
          <h2>Security Audit Logs</h2>
          <p className="muted small">Recent authentication, backup, tunnel, and administrative events.</p>
        </div>
        <div className="card-tools">
          <a className="btn-secondary btn-compact" href={api.auditExportUrl('json')} download="cloudnest-audit-events.json">
            <Download size={14} aria-hidden="true" />
            Export JSON
          </a>
          <a className="btn-secondary btn-compact" href={api.auditExportUrl('csv')} download="cloudnest-audit-events.csv">
            <Download size={14} aria-hidden="true" />
            Export CSV
          </a>
          <button type="button" className="btn-secondary btn-compact" disabled={loading} onClick={() => void load()}>
            <RefreshCw size={14} aria-hidden="true" />
            Refresh
          </button>
        </div>
      </div>

      <div style={{ marginBottom: 12 }}>
        <input
          type="search"
          placeholder="Filter by event type or reason…"
          aria-label="Filter audit events"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          style={{ maxWidth: 320 }}
        />
      </div>

      {error ? (
        <div className="error-card" role="alert"><p>{error}</p></div>
      ) : loading && events.length === 0 ? (
        <SkeletonRows rows={4} />
      ) : visible.length === 0 ? (
        <EmptyState icon={ShieldCheck} title="No matching audit events" body="Events will appear here as actions occur." />
      ) : (
        <div className="table-scroll-container">
          <table className="accounts-table">
            <thead>
              <tr>
                <th>Time</th>
                <th>Event</th>
                <th>Outcome</th>
                <th>Reason</th>
              </tr>
            </thead>
            <tbody>
              {visible.slice(0, 50).map((ev) => (
                <tr key={ev.id}>
                  <td className="muted small">{formatDateTime(ev.created_at)}</td>
                  <td><code>{ev.event_type}</code></td>
                  <td>
                    <Badge tone={ev.success ? 'ok' : 'bad'}>
                      {ev.success ? 'Success' : 'Failed'}
                    </Badge>
                  </td>
                  <td className="muted small">{ev.reason_code}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
