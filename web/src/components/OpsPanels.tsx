import { useEffect, useState } from 'react';
import { AlertCircle, Bell, CheckCircle2, Copy, Download, HardDrive, KeyRound, RefreshCw, ShieldCheck } from 'lucide-react';
import { api } from '../api.js';

/** 1. Password-Protected Encryption Recovery Kit Card (Settings → Security) */
export function RecoveryKitCard() {
  const [fingerprint, setFingerprint] = useState<string | null>(null);
  const [passphrase, setPassphrase] = useState('');
  const [verifyPassphrase, setVerifyPassphrase] = useState('');
  const [verifyText, setVerifyText] = useState('');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; msg: string } | null>(null);

  useEffect(() => {
    void api.getRecoveryKitStatus().then((r) => {
      if (r.status === 200) {
        const d = r.data as { keyFingerprint?: string };
        setFingerprint(d.keyFingerprint ?? null);
      }
    });
  }, []);

  async function handleExport() {
    if (passphrase.length < 12) {
      setStatus({ ok: false, msg: 'Passphrase must be at least 12 characters.' });
      return;
    }
    setBusy(true);
    setStatus(null);
    try {
      const res = await api.exportRecoveryKit(passphrase);
      if (res.status === 200) {
        const kit = (res.data as { kit: unknown }).kit;
        const blob = new Blob([JSON.stringify(kit, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `cloudnest-recovery-kit-${fingerprint ?? 'v1'}.json`;
        a.click();
        URL.revokeObjectURL(url);
        setPassphrase('');
        setStatus({ ok: true, msg: 'Encrypted Recovery Kit downloaded. Store it offline in a password manager or USB drive.' });
      } else {
        setStatus({ ok: false, msg: ((res.data as { message?: string })?.message) ?? 'Export failed.' });
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleVerify() {
    setBusy(true);
    setStatus(null);
    try {
      let parsed: unknown;
      try {
        parsed = JSON.parse(verifyText);
      } catch {
        setStatus({ ok: false, msg: 'Paste valid JSON from a CloudNest Recovery Kit file.' });
        return;
      }
      const res = await api.verifyRecoveryKit(parsed, verifyPassphrase);
      const d = (res.data ?? {}) as { valid?: boolean; matchesActiveKey?: boolean; keyFingerprint?: string; reason?: string };
      if (res.status === 200 && d.valid) {
        setStatus({
          ok: Boolean(d.matchesActiveKey),
          msg: d.matchesActiveKey
            ? `Verified — Recovery Kit decrypts cleanly and matches this server's active master key (${d.keyFingerprint}).`
            : `Valid kit (${d.keyFingerprint}), but it belongs to a different CloudNest instance.`,
        });
      } else {
        setStatus({ ok: false, msg: d.reason ?? 'Wrong passphrase or corrupted Recovery Kit.' });
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card" style={{ marginTop: 16 }}>
      <h3 style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 0 }}>
        <KeyRound size={17} aria-hidden="true" /> Encryption Recovery Kit
      </h3>
      <p className="muted small">
        Export a scrypt + AES-256-GCM encrypted backup of your server master key. Without this key, zero-trust encrypted chunks cannot be decrypted after a disk failure.
        {fingerprint && (
          <> Active key fingerprint: <code>{fingerprint}</code></>
        )}
      </p>
      <div className="domain-verify-row" style={{ marginTop: 10 }}>
        <input
          type="password"
          placeholder="Recovery passphrase (min 12 chars)"
          value={passphrase}
          onChange={(e) => setPassphrase(e.target.value)}
          disabled={busy}
        />
        <button type="button" className="btn-primary" disabled={busy || passphrase.length < 12} onClick={() => void handleExport()}>
          <Download size={14} aria-hidden="true" /> Download Kit (.json)
        </button>
      </div>
      <details style={{ marginTop: 12 }}>
        <summary className="muted small" style={{ cursor: 'pointer' }}>Verify an existing Recovery Kit</summary>
        <div className="upload-form" style={{ marginTop: 8 }}>
          <textarea
            rows={4}
            placeholder="Paste Recovery Kit JSON here..."
            value={verifyText}
            onChange={(e) => setVerifyText(e.target.value)}
            disabled={busy}
          />
          <div className="domain-verify-row">
            <input
              type="password"
              placeholder="Passphrase used during export"
              value={verifyPassphrase}
              onChange={(e) => setVerifyPassphrase(e.target.value)}
              disabled={busy}
            />
            <button type="button" className="btn-secondary" disabled={busy || !verifyText.trim() || !verifyPassphrase} onClick={() => void handleVerify()}>
              Verify Kit
            </button>
          </div>
        </div>
      </details>
      {status && (
        <div className={`domain-verify-banner ${status.ok ? 'verified' : 'rejected'}`} role="status">
          {status.ok ? <CheckCircle2 size={16} aria-hidden="true" /> : <AlertCircle size={16} aria-hidden="true" />}
          <span>{status.msg}</span>
        </div>
      )}
    </section>
  );
}

/** 2. Background Chunk Scrubber & Auto-Heal Card (Settings → Diagnostics) */
export function IntegrityScrubberCard() {
  interface ScrubReport {
    runAt: string;
    durationMs: number;
    filesScanned: number;
    chunksScanned: number;
    healthyChunks: number;
    healedChunks: number;
    atRiskChunks: number;
    orphanPlacements: number;
    findings: Array<{ severity: string; fileName: string; chunkIndex: number; detail: string }>;
  }
  const [report, setReport] = useState<ScrubReport | null>(null);
  const [autoHeal, setAutoHeal] = useState(true);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void api.getScrubStatus().then((r) => {
      if (r.status === 200) {
        setReport((r.data as { report: ScrubReport | null }).report);
      }
    });
  }, []);

  async function runNow() {
    setBusy(true);
    try {
      const res = await api.runScrub(autoHeal);
      if (res.status === 200) {
        setReport((res.data as { report: ScrubReport }).report);
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card" style={{ marginTop: 16 }}>
      <h3 style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 0 }}>
        <ShieldCheck size={17} aria-hidden="true" /> Storage Integrity Scrubber &amp; Auto-Heal
      </h3>
      <p className="muted small">
        Verifies every active file chunk against connected cloud accounts. If a primary account is disconnected and a healthy mirror exists, Auto-Heal promotes the mirror automatically.
      </p>
      <div className="actions" style={{ alignItems: 'center', gap: 14, marginTop: 10 }}>
        <button type="button" className="btn-primary" disabled={busy} onClick={() => void runNow()}>
          <RefreshCw size={14} aria-hidden="true" /> {busy ? 'Scanning…' : 'Run Integrity Scrub Now'}
        </button>
        <label className="checkbox-row" style={{ margin: 0 }}>
          <input type="checkbox" checked={autoHeal} onChange={(e) => setAutoHeal(e.target.checked)} disabled={busy} />
          Auto-heal using healthy mirrors
        </label>
      </div>
      {report && (
        <div style={{ marginTop: 12 }}>
          <div className="security-summary-strip">
            <div className="security-metric"><span className="muted small">Files scanned</span><strong>{report.filesScanned}</strong></div>
            <div className="security-metric"><span className="muted small">Healthy chunks</span><strong>{report.healthyChunks}/{report.chunksScanned}</strong></div>
            <div className="security-metric"><span className="muted small">Auto-healed</span><strong>{report.healedChunks}</strong></div>
            <div className="security-metric"><span className="muted small">At risk</span><strong>{report.atRiskChunks}</strong></div>
          </div>
          <p className="muted small">
            Last run: {new Date(report.runAt).toLocaleString()} ({report.durationMs} ms) · Orphan placements: {report.orphanPlacements}
          </p>
          {report.findings.length > 0 && (
            <ul className="muted small" style={{ marginTop: 6 }}>
              {report.findings.slice(0, 10).map((f, i) => (
                <li key={i}><strong>[{f.severity}]</strong> {f.fileName} (chunk #{f.chunkIndex}): {f.detail}</li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}

/** 3. Multi-Channel DevOps Alerts Card (Settings → System) */
export function AlertsConfigCard({
  settings,
  onSave,
  busy,
}: {
  settings: {
    'alerts.enabled'?: boolean;
    'alerts.quotaThresholdPct'?: number;
    'alerts.webhookUrl'?: string | null;
    'alerts.discordWebhookUrl'?: string | null;
    'alerts.telegramBotToken'?: string | null;
    'alerts.telegramChatId'?: string | null;
  };
  onSave: (patch: Record<string, unknown>) => Promise<void>;
  busy: boolean;
}) {
  const [webhook, setWebhook] = useState(settings['alerts.webhookUrl'] ?? '');
  const [discord, setDiscord] = useState(settings['alerts.discordWebhookUrl'] ?? '');
  const [tgToken, setTgToken] = useState(settings['alerts.telegramBotToken'] ?? '');
  const [tgChat, setTgChat] = useState(settings['alerts.telegramChatId'] ?? '');
  const [threshold, setThreshold] = useState(String(settings['alerts.quotaThresholdPct'] ?? 90));
  const [testing, setTesting] = useState(false);
  const [testMsg, setTestMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    setWebhook(settings['alerts.webhookUrl'] ?? '');
    setDiscord(settings['alerts.discordWebhookUrl'] ?? '');
    setTgToken(settings['alerts.telegramBotToken'] ?? '');
    setTgChat(settings['alerts.telegramChatId'] ?? '');
    setThreshold(String(settings['alerts.quotaThresholdPct'] ?? 90));
  }, [
    settings['alerts.webhookUrl'],
    settings['alerts.discordWebhookUrl'],
    settings['alerts.telegramBotToken'],
    settings['alerts.telegramChatId'],
    settings['alerts.quotaThresholdPct'],
  ]);

  async function saveAlerts() {
    await onSave({
      'alerts.webhookUrl': webhook.trim() || null,
      'alerts.discordWebhookUrl': discord.trim() || null,
      'alerts.telegramBotToken': tgToken.trim() || null,
      'alerts.telegramChatId': tgChat.trim() || null,
      'alerts.quotaThresholdPct': Math.min(99, Math.max(50, Number(threshold) || 90)),
    });
  }

  async function sendTest() {
    setTesting(true);
    setTestMsg(null);
    try {
      await saveAlerts();
      const res = await api.sendTestAlert();
      if (res.status === 200) {
        const result = (res.data as { result: { configuredChannels: number; receipts: Array<{ channel: string; ok: boolean; error?: string }> } }).result;
        if (result.configuredChannels === 0) {
          setTestMsg({ ok: false, text: 'No alert channels configured yet. Add a Webhook, Discord, or Telegram destination first.' });
        } else {
          const summary = result.receipts.map((r) => `${r.channel}: ${r.ok ? 'OK' : r.error ?? 'failed'}`).join(' · ');
          setTestMsg({ ok: result.receipts.every((r) => r.ok), text: summary });
        }
      } else {
        setTestMsg({ ok: false, text: 'Failed to dispatch test alert.' });
      }
    } finally {
      setTesting(false);
    }
  }

  return (
    <section className="card" style={{ marginTop: 16 }}>
      <h3 style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 0 }}>
        <Bell size={17} aria-hidden="true" /> DevOps Alerts (Webhook / Discord / Telegram)
      </h3>
      <p className="muted small">
        Receive instant notifications when a storage account nears full capacity, an integrity scrub finds at-risk chunks, or an automated backup fails.
      </p>
      <label className="checkbox-row">
        <input
          type="checkbox"
          checked={Boolean(settings['alerts.enabled'])}
          disabled={busy}
          onChange={(e) => void onSave({ 'alerts.enabled': e.target.checked })}
        />
        Enable automated operational alerts
      </label>
      <div className="upload-form" style={{ marginTop: 10 }}>
        <label htmlFor="alert-threshold">Quota warning threshold (%)</label>
        <input id="alert-threshold" type="number" min={50} max={99} value={threshold} onChange={(e) => setThreshold(e.target.value)} disabled={busy} />

        <label htmlFor="alert-webhook">Generic Webhook URL (JSON POST)</label>
        <input id="alert-webhook" type="url" placeholder="https://hooks.example.com/cloudnest" value={webhook} onChange={(e) => setWebhook(e.target.value)} disabled={busy} />

        <label htmlFor="alert-discord">Discord Webhook URL</label>
        <input id="alert-discord" type="url" placeholder="https://discord.com/api/webhooks/..." value={discord} onChange={(e) => setDiscord(e.target.value)} disabled={busy} />

        <label htmlFor="alert-tg-token">Telegram Bot Token</label>
        <input id="alert-tg-token" type="password" placeholder="123456:ABC-DEF..." value={tgToken} onChange={(e) => setTgToken(e.target.value)} disabled={busy} />

        <label htmlFor="alert-tg-chat">Telegram Chat ID</label>
        <input id="alert-tg-chat" type="text" placeholder="-1001234567890" value={tgChat} onChange={(e) => setTgChat(e.target.value)} disabled={busy} />
      </div>
      <div className="actions" style={{ marginTop: 12 }}>
        <button type="button" className="btn-primary" disabled={busy || testing} onClick={() => void saveAlerts()}>Save Alert Channels</button>
        <button type="button" className="btn-secondary" disabled={busy || testing} onClick={() => void sendTest()}>
          {testing ? 'Sending…' : 'Send Test Alert'}
        </button>
      </div>
      {testMsg && (
        <div className={`domain-verify-banner ${testMsg.ok ? 'verified' : 'rejected'}`} role="status">
          {testMsg.ok ? <CheckCircle2 size={16} aria-hidden="true" /> : <AlertCircle size={16} aria-hidden="true" />}
          <span>{testMsg.text}</span>
        </div>
      )}
    </section>
  );
}

/** 4. Native Drive Mount (WebDAV) Card (Settings → Remote Domain) */
export function WebDavMountCard({ baseUrl }: { baseUrl: string }) {
  const [copied, setCopied] = useState(false);
  const webdavUrl = `${baseUrl.replace(/\/+$/, '')}/webdav`;

  async function copyUrl() {
    try {
      await navigator.clipboard.writeText(webdavUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // ignore clipboard errors
    }
  }

  return (
    <section className="card" style={{ marginTop: 16 }}>
      <h3 style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 0 }}>
        <HardDrive size={17} aria-hidden="true" /> Mount as Native Drive (WebDAV)
      </h3>
      <p className="muted small">
        Mount CloudNest directly in Linux Files, macOS Finder, Windows Explorer, or <code>rclone</code> using your admin username and password. Encrypted chunks decrypt transparently on the fly.
      </p>
      <div className="domain-verify-row" style={{ marginTop: 8 }}>
        <input type="text" readOnly value={webdavUrl} aria-label="WebDAV URL" />
        <button type="button" className="btn-secondary" onClick={() => void copyUrl()}>
          <Copy size={14} aria-hidden="true" /> {copied ? 'Copied' : 'Copy URL'}
        </button>
      </div>
      <ul className="muted small" style={{ marginTop: 8 }}>
        <li><strong>Linux (GNOME Files):</strong> Other Locations → <code>dav://{webdavUrl.replace(/^https?:\/\//, '')}</code></li>
        <li><strong>macOS Finder:</strong> Go → Connect to Server (<code>Cmd+K</code>) → <code>{webdavUrl}</code></li>
        <li><strong>rclone:</strong> <code>rclone config create cloudnest webdav url={webdavUrl} vendor=other</code></li>
      </ul>
    </section>
  );
}
