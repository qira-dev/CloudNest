import { useCallback, useEffect, useState } from 'react';
import {
  Activity, AlertCircle, Building2, CheckCircle2, CloudCog, Download, Globe,
  Server, Share2, ShieldCheck, SlidersHorizontal, UploadCloud, User, Users,
} from 'lucide-react';
import { api } from '../api.js';
import { useUiMode } from '../ui-mode-context.js';
import { ChangePasswordPanel } from './AuthPages.js';
import { UsersPanel } from './UsersPanel.js';
import { ProviderSetupCard } from '../components/ProviderSetupCard.js';
import { AuditLogPanel } from '../components/AuditLogPanel.js';
import { AlertsConfigCard, IntegrityScrubberCard, RecoveryKitCard, WebDavMountCard } from '../components/OpsPanels.js';
import { applyTheme, currentTheme, type Theme } from '../theme.js';
import { setConfirmDestructivePreference, confirmDestructive } from '../confirm.js';
import { formatBytes, formatDateTime } from '../components/ui.js';
import { useI18n } from '../i18n-context.js';
import { LOCALES, LOCALE_NAMES, type Locale } from '../i18n.js';

/**
 * Settings (M12.a).
 *
 * Every control either works or is explicitly disabled with a reason. No
 * placeholder is shown as if it worked, and no status is invented. All copy
 * resolves through the app-wide i18n context. The Language select shares the
 * single app-wide preference/instance: changing it updates the entire
 * interface immediately and persists across navigation, refresh and logout.
 */

type SectionKey =
  | 'general' | 'upload' | 'downloads' | 'sharing' | 'domain' | 'security' | 'system' | 'diagnostics' | 'providerSetup' | 'users';

const SECTION_KEYS: SectionKey[] = [
  'general', 'upload', 'downloads', 'sharing', 'domain', 'security', 'system', 'diagnostics', 'providerSetup', 'users',
];

type NumericDrafts = { workers: string; downloadConcurrency: string; expiryDays: string; downloadLimit: string };

interface Settings {
  'upload.chunkSizeMiB': number;
  'upload.workerLimit': number;
  'upload.spaceAwareRouting': boolean;
  'upload.verifyIntegrity': boolean;
  'download.concurrency': number;
  'share.defaultExpiryDays': number | null;
  'share.requirePassword': boolean;
  'share.defaultDownloadLimit': number | null;
  'security.confirmDestructive': boolean;
  'security.encryptChunks': boolean;
  'domain.publicBaseUrl': string | null;
  'alerts.enabled'?: boolean;
  'alerts.quotaThresholdPct'?: number;
  'alerts.webhookUrl'?: string | null;
  'alerts.discordWebhookUrl'?: string | null;
  'alerts.telegramBotToken'?: string | null;
  'alerts.telegramChatId'?: string | null;
}

interface SystemInfo {
  appVersion: string;
  dataDir: string;
  port: number;
  appBaseUrl: string;
  bindMode: string;
}

interface TunnelInfo {
  enabled: boolean;
  state: string;
  hostname: string | null;
  cloudflaredAvailable: boolean;
  safeErrorCode: string | null;
  /** Browser-authorization lifecycle (design §6 — no API token anywhere). */
  authorization: { state: string; authUrl: string | null; safeErrorCode: string | null; certStored: boolean };
  /** The connector's own "Registered tunnel connection" evidence. */
  connectorRegistered: boolean | null;
}

interface BackupInfo {
  directory: string;
  createdAt: string;
  databaseBytes: number;
  appVersion: string;
}

export function SettingsPage({
  onGoToCloudAccounts,
  initialSection,
  onRequestModeSwitch,
}: {
  onGoToCloudAccounts?: () => void;
  initialSection?: SectionKey;
  onRequestModeSwitch?: (target: 'personal' | 'business') => void;
} = {}) {
  const { t, tf, locale, setLocale } = useI18n();
  const { uiMode, setUiMode } = useUiMode();
  const activeMode = uiMode ?? 'personal';
  const [section, setSection] = useState<SectionKey>(initialSection ?? 'general');
  const [focusProviderSetup, setFocusProviderSetup] = useState(false);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [system, setSystem] = useState<SystemInfo | null>(null);
  const [tunnel, setTunnel] = useState<TunnelInfo | null>(null);
  const [backups, setBackups] = useState<BackupInfo[]>([]);
  // ST-03: restore flow state — which backup, which target directory, and the
  // explicit two-step confirmation the destructive action requires.
  const [restoreSource, setRestoreSource] = useState<string | null>(null);
  const [restoreTarget, setRestoreTarget] = useState('');
  const [restoreConfirm, setRestoreConfirm] = useState('');
  const [restoreOverwrite, setRestoreOverwrite] = useState(false);
  const [keyWarning, setKeyWarning] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [saveStatus, setSaveStatus] = useState<'saving' | 'saved' | null>(null);
  const [numericDrafts, setNumericDrafts] = useState<NumericDrafts>({ workers: '', downloadConcurrency: '', expiryDays: '', downloadLimit: '' });
  const [diagnostics, setDiagnostics] = useState<string>('');
  const [tunnelHost, setTunnelHost] = useState('');
  const [authBusy, setAuthBusy] = useState(false);
  const [dnsResult, setDnsResult] = useState<{ record: string | null; actions: string[] } | null>(null);
  const [theme, setTheme] = useState<Theme>(currentTheme());
  const [domainDraft, setDomainDraft] = useState('');
  const [domainVerifying, setDomainVerifying] = useState(false);
  const [domainVerifyResult, setDomainVerifyResult] = useState<{ verified: boolean; message: string; latencyMs?: number } | null>(null);

  const load = useCallback(async () => {
    // FE-04: a network failure must not leave the Settings page on "Loading…"
    try {
      const [s, b] = await Promise.all([api.getSettings(), api.listBackups()]);
      if (s.status === 200) {
        const data = s.data as { settings: Settings; system: SystemInfo; tunnel: TunnelInfo };
        setSettings(data.settings);
        setSystem(data.system);
        setTunnel(data.tunnel);
        setDomainDraft(data.settings['domain.publicBaseUrl'] ?? '');
        if (data.tunnel?.hostname) setTunnelHost(data.tunnel.hostname);
      } else {
        setError(t.settings.errorLoad);
      }
      if (b.status === 200) {
        const data = b.data as { backups: BackupInfo[]; key: { warning: string | null } };
        setBackups(data.backups ?? []);
        setKeyWarning(data.key?.warning ?? null);
      }
    } catch {
      setError(t.common.errorNetwork);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- loads are mount-driven; a language change must not re-fetch
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  /** Wizard step 2: poll the authorize status until the owner finishes. */
  const pollAuthorize = useCallback(async (): Promise<void> => {
    setAuthBusy(true);
    for (let i = 0; i < 150; i++) {
      await new Promise((r) => setTimeout(r, 2000));
      try {
        const res = await api.getTunnelAuthStatus();
        if (res.status !== 200) break;
        const auth = (res.data as { authorization: TunnelInfo['authorization'] }).authorization;
        setTunnel((prev) => (prev ? { ...prev, authorization: auth } : prev));
        if (auth.state === 'authorized') {
          setNotice(t.settings.domain.authorizeDone);
          break;
        }
        if (auth.state === 'failed') {
          setError(tf(t.settings.domain.authorizeFailed, { code: auth.safeErrorCode ?? 'unknown' }));
          break;
        }
      } catch {
        break; // the next manual retry is honest
      }
    }
    setAuthBusy(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a language change must not restart the poll
  }, []);

  useEffect(() => {
    if (!settings) return;
    setNumericDrafts({
      workers: String(settings['upload.workerLimit']),
      downloadConcurrency: String(settings['download.concurrency']),
      expiryDays: settings['share.defaultExpiryDays'] === null ? '' : String(settings['share.defaultExpiryDays']),
      downloadLimit: settings['share.defaultDownloadLimit'] === null ? '' : String(settings['share.defaultDownloadLimit']),
    });
  }, [settings]);

  // Arriving via “Configure Provider” from Cloud Accounts opens the dedicated
  // Provider Setup section and places keyboard focus in the form.
  useEffect(() => {
    let pending: string | null = null;
    try { pending = sessionStorage.getItem('cloudnest.pendingConnect'); } catch { /* private mode */ }
    if (!pending) return;
    setFocusProviderSetup(true);
    setSection('providerSetup');
  }, []);

  useEffect(() => {
    if (!focusProviderSetup || section !== 'providerSetup' || !settings) return;
    window.setTimeout(() => {
      const panel = document.getElementById('provider-setup');
      panel?.scrollIntoView({ block: 'start', behavior: 'smooth' });
      panel?.querySelector<HTMLElement>('input, button, select')?.focus();
      setFocusProviderSetup(false);
    }, 100);
  }, [focusProviderSetup, section, settings]);

  async function save(patch: Record<string, unknown>): Promise<void> {
    setBusy(true);
    setError(null);
    setNotice(null);
    setSaveStatus('saving');
    try {
      const res = await api.saveSettings(patch);
      if (res.status === 200) {
        setSettings((res.data as { settings: Settings }).settings);
        // keep the confirmation gate in sync with what was just saved, so the
        // change applies to the next destructive action without a reload
        if (typeof patch['security.confirmDestructive'] === 'boolean') {
          setConfirmDestructivePreference(patch['security.confirmDestructive']);
        }
        setSaveStatus('saved');
      } else {
        const body = res.data as { message?: string; code?: string };
        setError(body.message ?? (body.code ? tf(t.settings.saveFailed, { code: body.code }) : t.settings.saveRejected));
        setSaveStatus(null);
      }
    } catch {
      setError(t.common.errorNetwork);
      setSaveStatus(null);
    } finally {
      setBusy(false);
    }
  }

  function commitNumber<K extends keyof Settings>(
    inputId: string,
    key: K,
    value: string,
  ): void {
    const input = document.getElementById(inputId) as HTMLInputElement | null;
    if (!input?.checkValidity()) {
      input?.reportValidity();
      return;
    }
    const next = value.trim() === '' ? null : Number(value);
    if (next !== null && !Number.isFinite(next)) return;
    void save({ [key]: next });
  }

  async function makeBackup(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      const res = await api.createBackup();
      if (res.status === 201) {
        setNotice(t.settings.backup.created);
        await load();
      } else {
        setError(t.settings.backup.failed);
      }
    } finally {
      setBusy(false);
    }
  }

  async function verify(databasePath: string): Promise<void> {
    const res = await api.verifyBackup(databasePath);
    if (res.status === 200) {
      const v = (res.data as { verification: { readable: boolean; chunksWithoutPlacement: number; integrityCheck: string } }).verification;
      setNotice(
        v.readable
          ? tf(t.settings.backup.verified, { integrity: v.integrityCheck, count: v.chunksWithoutPlacement })
          : t.settings.backup.unreadable,
      );
    } else {
      setError(t.settings.backup.verifyFailed);
    }
  }

  async function runRestore(): Promise<void> {
    if (!restoreSource) return;
    if (restoreConfirm !== 'RESTORE') {
      setError(t.settings.restore.confirmMismatch);
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const overwriteConfirmed = restoreOverwrite && restoreConfirm === 'RESTORE';
      const res = await api.restoreBackup(restoreSource, restoreTarget.trim(), overwriteConfirmed);
      if (res.status === 200) {
        const body = res.data as { restoredPath: string; notice: string };
        setNotice(`${body.notice} ${tf(t.settings.restore.pathNotice, { path: body.restoredPath })}`);
        setRestoreSource(null);
        setRestoreTarget('');
        setRestoreConfirm('');
      } else {
        const body = res.data as { code?: string };
        setError(body.code === 'restore_target_invalid'
          ? t.settings.restore.targetInvalid
          : body.code === 'restore_target_exists'
            ? t.settings.restore.targetExists
            : t.settings.restore.failed);
      }
    } catch {
      setError(t.settings.restore.reachFailed);
    } finally {
      setBusy(false);
    }
  }

  async function copyDiagnostics(): Promise<void> {
    const res = await api.getDiagnostics();
    if (res.status === 200) {
      const text = (res.data as { text: string }).text;
      setDiagnostics(text);
      try {
        await navigator.clipboard.writeText(text);
        setNotice(t.settings.diagnostics.copied);
      } catch {
        setNotice(t.settings.diagnostics.copyFailed);
      }
    } else {
      setError(t.settings.diagnostics.failed);
    }
  }

  if (!settings || !system) {
    return (
      <section className="card">
        <h1 className="page-title">{t.settings.title}</h1>
        <p className="muted">{error ?? t.common.loading}</p>
      </section>
    );
  }

  return (
    <>
      <div className="settings-heading">
        <h1 className="page-title">{t.settings.title}</h1>
        {saveStatus && (
          <span className="settings-save-status small muted" role="status">
            {saveStatus === 'saving' ? t.common.working : t.settings.saved}
          </span>
        )}
      </div>
      {notice && <div className="card notice-card" role="status"><p>{notice}</p></div>}
      {error && <div className="card error-card" role="alert"><p>{error}</p></div>}

      <div className="settings-layout">
      <div className="settings-nav">
      {(() => {
        const visibleKeys: SectionKey[] = activeMode === 'business'
          ? SECTION_KEYS
          : SECTION_KEYS.filter((k) => k !== 'users');
        return (
          <>
      <label className="settings-mobile-select">
        <span className="sr-only">{t.settings.tabsAria}</span>
        <select value={visibleKeys.includes(section) ? section : 'general'} onChange={(e) => setSection(e.target.value as SectionKey)}>
          {visibleKeys.map((key) => (
            <option key={key} value={key}>{key === 'providerSetup' ? t.settings.providerSetup.title : key === 'users' ? t.users.title : t.settings.tab[key]}</option>
          ))}
        </select>
      </label>
      <div className="tabs settings-tabs" role="tablist" aria-orientation="vertical" aria-label={t.settings.tabsAria}>
        {([
          { label: 'Workspace', keys: ['general', 'upload', 'downloads', 'sharing'] as SectionKey[] },
          { label: 'Cloud & Network', keys: ['domain', 'providerSetup'] as SectionKey[] },
          {
            label: 'Security & Access',
            keys: (activeMode === 'business' ? ['users', 'security'] : ['security']) as SectionKey[],
          },
          { label: 'System', keys: ['system', 'diagnostics'] as SectionKey[] },
        ]).map((group) => {
          const iconFor = (k: SectionKey) => {
            switch (k) {
              case 'general': return <SlidersHorizontal size={15} aria-hidden="true" />;
              case 'upload': return <UploadCloud size={15} aria-hidden="true" />;
              case 'downloads': return <Download size={15} aria-hidden="true" />;
              case 'sharing': return <Share2 size={15} aria-hidden="true" />;
              case 'domain': return <Globe size={15} aria-hidden="true" />;
              case 'providerSetup': return <CloudCog size={15} aria-hidden="true" />;
              case 'users': return <Users size={15} aria-hidden="true" />;
              case 'security': return <ShieldCheck size={15} aria-hidden="true" />;
              case 'system': return <Server size={15} aria-hidden="true" />;
              case 'diagnostics': return <Activity size={15} aria-hidden="true" />;
            }
          };
          return (
          <div key={group.label} className="settings-nav-group">
            <span className="settings-nav-group-label">{group.label}</span>
            {group.keys.map((key) => (
              <button
                key={key}
                id={`settings-tab-${key}`}
                type="button"
                role="tab"
                aria-selected={section === key}
                aria-controls={section === key ? `settings-panel-${key}` : undefined}
                tabIndex={section === key ? 0 : -1}
                className={`tab settings-tab${section === key ? ' active' : ''}`}
                onClick={() => setSection(key)}
                onKeyDown={(e) => {
                  const idx = visibleKeys.findIndex((x) => x === key);
                  let next: number | null = null;
                  if (e.key === 'ArrowDown') next = (idx + 1) % visibleKeys.length;
                  else if (e.key === 'ArrowUp') next = (idx - 1 + visibleKeys.length) % visibleKeys.length;
                  else if (e.key === 'Home') next = 0;
                  else if (e.key === 'End') next = visibleKeys.length - 1;
                  if (next !== null) {
                    e.preventDefault();
                    setSection(visibleKeys[next]!);
                    document.getElementById(`settings-tab-${visibleKeys[next]!}`)?.focus();
                  }
                }}
              >
                {iconFor(key)}
                <span>{key === 'providerSetup' ? t.settings.providerSetup.title : key === 'users' ? t.users.title : t.settings.tab[key]}</span>
              </button>
            ))}
          </div>
          );
        })}
      </div>
          </>
        );
      })()}
      </div>
      <div className="settings-content">

      {section === 'general' && (
        <div role="tabpanel" id="settings-panel-general" aria-labelledby="settings-tab-general">
        <section className="card">
          <h2>{t.settings.general.title}</h2>
          <p className="muted small">{tf(t.settings.general.version, { version: system.appVersion })}</p>
          <div className="upload-form">
            <label htmlFor="theme">{t.settings.general.theme}</label>
            <select
              id="theme"
              value={theme}
              onChange={(e) => {
                const next = e.target.value as Theme;
                // client-side per the design contract: applied and persisted at
                // once, with no server round-trip
                applyTheme(next);
                setTheme(next);
              }}
            >
              <option value="light">{t.settings.general.light}</option>
              <option value="dark">{t.settings.general.dark}</option>
            </select>
            <p className="muted small">{t.settings.general.themeNote}</p>
            <label htmlFor="language">{t.settings.general.language}</label>
            <select
              id="language"
              value={locale}
              onChange={(e) => {
                // the shared preference/instance: applies app-wide instantly
                // and persists for later visits
                setLocale(e.target.value as Locale);
              }}
            >
              {LOCALES.map((id) => <option key={id} value={id}>{LOCALE_NAMES[id]}</option>)}
            </select>
            <p className="muted small">{t.settings.general.languageNote}</p>
          </div>
        </section>

        <section className="card" style={{ marginTop: 16 }}>
          <h2>Workspace Mode</h2>
          <p className="muted small">
            Your workspace stays in the mode you chose during setup. Switch here anytime without losing any files or connected storage accounts.
          </p>
          <div className="workspace-mode-grid" role="group" aria-label={t.uiMode.switchAria}>
            <button
              type="button"
              className={`workspace-mode-card${activeMode === 'personal' ? ' active' : ''}`}
              aria-pressed={activeMode === 'personal'}
              onClick={() => {
                if (activeMode === 'personal') return;
                if (onRequestModeSwitch) onRequestModeSwitch('personal');
                else setUiMode('personal');
              }}
            >
              <div className="workspace-mode-head">
                <User size={18} aria-hidden="true" />
                <strong>{t.uiMode.personal}</strong>
                {activeMode === 'personal' && <span className="workspace-mode-active-pill">Active</span>}
              </div>
              <span className="muted small">{t.uiMode.personalDesc}</span>
            </button>
            <button
              type="button"
              className={`workspace-mode-card${activeMode === 'business' ? ' active' : ''}`}
              aria-pressed={activeMode === 'business'}
              onClick={() => {
                if (activeMode === 'business') return;
                if (onRequestModeSwitch) onRequestModeSwitch('business');
                else setUiMode('business');
              }}
            >
              <div className="workspace-mode-head">
                <Building2 size={18} aria-hidden="true" />
                <strong>{t.uiMode.business}</strong>
                {activeMode === 'business' && <span className="workspace-mode-active-pill">Active</span>}
              </div>
              <span className="muted small">{t.uiMode.businessDesc}</span>
            </button>
          </div>
        </section>
        </div>
      )}

      {section === 'upload' && (
        <div role="tabpanel" id="settings-panel-upload" aria-labelledby="settings-tab-upload">
        <section className="card">
          <h2>{t.settings.upload.title}</h2>
          <div className="upload-form">
            <label htmlFor="chunk-size">{t.settings.upload.chunkSize} (split threshold)</label>
            <select
              id="chunk-size"
              value={settings['upload.chunkSizeMiB']}
              onChange={(e) => void save({ 'upload.chunkSizeMiB': Number(e.target.value) })}
              disabled={busy}
            >
              {[8, 16, 32, 64].map((size) => <option key={size} value={size}>{size} MiB max per chunk</option>)}
            </select>
            <p className="muted small">
              Files smaller than <strong>{settings['upload.chunkSizeMiB']} MiB</strong> upload whole at their exact size (never padded). Only larger files are split into {settings['upload.chunkSizeMiB']} MiB chunks.
            </p>
            <label htmlFor="workers">{t.settings.upload.workers}</label>
            <input
              id="workers"
              type="number"
              min={1}
              max={8}
              required
              value={numericDrafts.workers}
              onChange={(e) => setNumericDrafts((drafts) => ({ ...drafts, workers: e.target.value }))}
              onBlur={(e) => commitNumber('workers', 'upload.workerLimit', e.currentTarget.value)}
              disabled={busy}
            />
          </div>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={settings['upload.spaceAwareRouting']}
              disabled={busy}
              onChange={(e) => void save({ 'upload.spaceAwareRouting': e.target.checked })}
            />
            {t.settings.upload.spaceRouting}
          </label>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={settings['upload.verifyIntegrity']}
              disabled={busy}
              onChange={(e) => void save({ 'upload.verifyIntegrity': e.target.checked })}
            />
            {t.settings.upload.verify}
          </label>
          <p className="muted small">{t.settings.upload.note}</p>
        </section>
        </div>
      )}

      {section === 'downloads' && (
        <div role="tabpanel" id="settings-panel-downloads" aria-labelledby="settings-tab-downloads">
        <section className="card">
          <h2>{t.settings.downloads.title}</h2>
          <div className="upload-form">
            <label htmlFor="dl-concurrency">{t.settings.downloads.concurrency}</label>
            <input
              id="dl-concurrency"
              type="number"
              min={1}
              max={8}
              required
              value={numericDrafts.downloadConcurrency}
              onChange={(e) => setNumericDrafts((drafts) => ({ ...drafts, downloadConcurrency: e.target.value }))}
              onBlur={(e) => commitNumber('dl-concurrency', 'download.concurrency', e.currentTarget.value)}
              disabled={busy}
            />
          </div>
          <p className="muted small">{t.settings.downloads.note}</p>
        </section>
        </div>
      )}

      {section === 'sharing' && (
        <div role="tabpanel" id="settings-panel-sharing" aria-labelledby="settings-tab-sharing">
        <section className="card">
          <h2>{t.settings.sharing.title}</h2>
          <div className="upload-form">
            <label htmlFor="expiry">{t.settings.sharing.expiry}</label>
            <input
              id="expiry"
              type="number"
              min={1}
              value={numericDrafts.expiryDays}
              onChange={(e) => setNumericDrafts((drafts) => ({ ...drafts, expiryDays: e.target.value }))}
              onBlur={(e) => commitNumber('expiry', 'share.defaultExpiryDays', e.currentTarget.value)}
              disabled={busy}
            />
            <label htmlFor="dl-limit">{t.settings.sharing.limit}</label>
            <input
              id="dl-limit"
              type="number"
              min={1}
              value={numericDrafts.downloadLimit}
              onChange={(e) => setNumericDrafts((drafts) => ({ ...drafts, downloadLimit: e.target.value }))}
              onBlur={(e) => commitNumber('dl-limit', 'share.defaultDownloadLimit', e.currentTarget.value)}
              disabled={busy}
            />
          </div>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={settings['share.requirePassword']}
              disabled={busy}
              onChange={(e) => void save({ 'share.requirePassword': e.target.checked })}
            />
            {t.settings.sharing.requirePassword}
          </label>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={settings['security.confirmDestructive']}
              disabled={busy}
              onChange={(e) => void save({ 'security.confirmDestructive': e.target.checked })}
            />
            {t.settings.sharing.confirmDestructive}
          </label>
          <p className="muted small">
            <strong>{t.settings.sharing.note}</strong>
          </p>
        </section>
        </div>
      )}

      {section === 'domain' && (
        <div role="tabpanel" id="settings-panel-domain" aria-labelledby="settings-tab-domain">
        <section className="card">
          <h2>{t.settings.domain.title}</h2>
          <p className="muted small">{tf(t.settings.domain.bind, { mode: system.bindMode, port: system.port })}</p>
          <div className="upload-form">
            <label htmlFor="public-url">{t.settings.domain.publicUrl}</label>
            <div className="domain-verify-row">
              <input
                id="public-url"
                type="url"
                placeholder="https://files.yourdomain.com"
                value={domainDraft}
                onChange={(e) => {
                  setDomainDraft(e.target.value);
                  setDomainVerifyResult(null);
                }}
                disabled={busy || domainVerifying}
              />
              <button
                type="button"
                className="btn-primary"
                disabled={busy || domainVerifying || !domainDraft.trim()}
                onClick={async () => {
                  setDomainVerifying(true);
                  setDomainVerifyResult(null);
                  setError(null);
                  setNotice(null);
                  try {
                    const res = await api.verifyDomain(domainDraft.trim());
                    const data = (res.data ?? {}) as { verified?: boolean; normalizedUrl?: string; message?: string; latencyMs?: number };
                    if (res.status === 200 && data.verified && data.normalizedUrl) {
                      setDomainVerifyResult({ verified: true, message: data.message ?? 'Domain verified.', latencyMs: data.latencyMs });
                      setDomainDraft(data.normalizedUrl);
                      await save({ 'domain.publicBaseUrl': data.normalizedUrl });
                    } else {
                      setDomainVerifyResult({
                        verified: false,
                        message: data.message ?? 'Domain could not be verified. It must route to this CloudNest server.',
                      });
                    }
                  } catch {
                    setDomainVerifyResult({ verified: false, message: 'Network error while verifying domain.' });
                  } finally {
                    setDomainVerifying(false);
                  }
                }}
              >
                {domainVerifying ? 'Verifying…' : 'Verify & Save'}
              </button>
              {settings['domain.publicBaseUrl'] && (
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={busy || domainVerifying}
                  onClick={async () => {
                    setDomainDraft('');
                    setDomainVerifyResult(null);
                    await save({ 'domain.publicBaseUrl': null });
                  }}
                >
                  Clear
                </button>
              )}
            </div>
            {domainVerifyResult && (
              <div
                className={`domain-verify-banner ${domainVerifyResult.verified ? 'verified' : 'rejected'}`}
                role={domainVerifyResult.verified ? 'status' : 'alert'}
              >
                {domainVerifyResult.verified
                  ? <CheckCircle2 size={16} aria-hidden="true" />
                  : <AlertCircle size={16} aria-hidden="true" />}
                <span>{domainVerifyResult.message}</span>
              </div>
            )}
            <div className="domain-guide-box">
              <strong>How custom domains actually work in CloudNest:</strong>
              <ol className="muted small">
                <li><strong>Option A (Easiest — Cloudflare Tunnel below):</strong> Authorize Cloudflare and enter your hostname; CloudNest creates the tunnel &amp; HTTPS route automatically without opening router ports.</li>
                <li><strong>Option B (Your own Reverse Proxy):</strong> Point a DNS A/CNAME record to this machine and proxy HTTPS traffic via Caddy or Nginx to <code>http://127.0.0.1:{system.port}</code>, then click <strong>Verify &amp; Save</strong> above.</li>
                <li><strong>Strict verification:</strong> CloudNest probes <code>/api/health</code> with a live instance check — unrelated domains (like <code>google.com</code>) are automatically rejected and never saved.</li>
              </ol>
            </div>
          </div>
          <h3>{t.settings.domain.tunnelTitle}</h3>
          <p className="muted small">
            {t.settings.domain.tunnelIntro}{' '}
            <strong>{tunnel?.state ?? t.settings.domain.unknownState}</strong>
            {tunnel?.hostname ? ` ${tf(t.settings.domain.tunnelHostSuffix, { hostname: tunnel.hostname })}` : ''}
            {tunnel?.cloudflaredAvailable ? '' : ` ${t.settings.domain.tunnelNotInstalled}`}
          </p>

          {/* design §6 wizard: browser authorization → hostname → live.
              NO API token step exists anymore. */}
          {tunnel && !tunnel.authorization.certStored && tunnel.authorization.state !== 'authorizing' && (
            <div className="upload-form">
              <p className="muted small">{t.settings.domain.connectHint}</p>
              <button
                type="button"
                className="btn-primary"
                disabled={busy || authBusy || !tunnel.cloudflaredAvailable}
                onClick={async () => {
                  setBusy(true);
                  setError(null);
                  const res = await api.startTunnelAuth();
                  setBusy(false);
                  if (res.status === 200) {
                    const auth = (res.data as { authorization: TunnelInfo['authorization'] }).authorization;
                    setTunnel((prev) => (prev ? { ...prev, authorization: auth } : prev));
                    void pollAuthorize();
                  } else {
                    const body = res.data as { code?: string };
                    setError(tf(t.settings.domain.authorizeFailed, { code: body.code ?? 'unknown' }));
                  }
                }}
              >
                {t.settings.domain.connectDomain}
              </button>
            </div>
          )}

          {tunnel?.authorization.state === 'authorizing' && (
            <div className="notice-card" role="status">
              <p>{t.settings.domain.authorizingNote}</p>
              {tunnel.authorization.authUrl && (
                <p>
                  <a className="btn-primary" href={tunnel.authorization.authUrl} target="_blank" rel="noreferrer">
                    {t.settings.domain.openAuthorize}
                  </a>
                </p>
              )}
            </div>
          )}

          {tunnel?.authorization.certStored && (
            <div className="upload-form">
              <label htmlFor="tunnel-host">{t.settings.domain.host}</label>
              <input
                id="tunnel-host"
                type="text"
                placeholder="cloudnest.example.com"
                value={tunnelHost}
                onChange={(e) => setTunnelHost(e.target.value)}
              />
              <p className="muted small">{t.settings.domain.authorizedNote}</p>
            </div>
          )}

          {tunnel?.authorization.certStored && (
            <div className="actions">
              <button
                type="button"
                className="btn-primary"
                disabled={busy || !tunnelHost.trim()}
                onClick={async () => {
                  setBusy(true);
                  setError(null);
                  setDnsResult(null);
                  const res = await api.startTunnel(tunnelHost.trim());
                  if (res.status === 200) {
                    const data = res.data as { status: TunnelInfo; actions: string[] };
                    setTunnel(data.status);
                    setDnsResult({ record: null, actions: data.actions ?? [] });
                    setNotice(t.settings.domain.startNotice);
                  } else {
                    const body = res.data as { code?: string };
                    setError(tf(t.settings.domain.startFailed, { code: body.code ?? 'unknown' }));
                  }
                  setBusy(false);
                }}
              >
                {tunnel?.state === 'running' || tunnel?.state === 'starting' ? t.settings.domain.reconnect : t.settings.domain.start}
              </button>
              {(tunnel?.state === 'running' || tunnel?.state === 'starting') && (
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={busy}
                  onClick={async () => {
                    const res = await api.stopTunnel();
                    if (res.status === 200) {
                      setTunnel((res.data as { status: TunnelInfo }).status);
                      setDnsResult(null);
                      setNotice((res.data as { notice: string }).notice);
                    } else {
                      setError(t.settings.domain.stopFailed);
                    }
                  }}
                >
                  {t.settings.domain.disconnect}
                </button>
              )}
              <button
                type="button"
                className="btn-secondary"
                disabled={busy}
                onClick={async () => {
                  const res = await api.getTunnel();
                  if (res.status === 200) {
                    const data = res.data as { status: TunnelInfo; connectionCheck: { registered: boolean | null } };
                    setTunnel(data.status);
                    setNotice(data.connectionCheck.registered === true
                      ? t.settings.domain.registeredOk
                      : t.settings.domain.registeredNone);
                  }
                }}
              >
                {t.settings.domain.connectionCheck}
              </button>
              <button
                type="button"
                className="btn-secondary"
                disabled={busy || authBusy}
                onClick={async () => {
                  const ok = await confirmDestructive(t.settings.domain.forgetConfirm, { title: t.settings.domain.forgetAuth });
                  if (!ok) return;
                  const res = await api.forgetTunnelAuth();
                  if (res.status === 200) {
                    setTunnel((res.data as { status: TunnelInfo }).status);
                    setNotice(t.settings.domain.forgetDone);
                  }
                }}
              >
                {t.settings.domain.forgetAuth}
              </button>
            </div>
          )}

          {tunnel && tunnel.connectorRegistered !== null && (
            <p className="muted small">
              {tunnel.connectorRegistered ? t.settings.domain.registeredOk : t.settings.domain.registeredNone}
            </p>
          )}

          {dnsResult && (
            <div className="notice-card" role="status">
              {dnsResult.actions.length > 0 && (
                <ul className="plain-list">
                  {dnsResult.actions.map((action) => <li key={action} className="muted small">{action}</li>)}
                </ul>
              )}
              <p className="muted small">{t.settings.domain.dnsNote}</p>
            </div>
          )}
        </section>
        <WebDavMountCard baseUrl={settings['domain.publicBaseUrl'] ?? system.appBaseUrl} />
        </div>
      )}

      {section === 'security' && (
        <div role="tabpanel" id="settings-panel-security" aria-labelledby="settings-tab-security">
        <>
          <ChangePasswordPanel onDone={(message) => setNotice(message)} />
          {keyWarning && (
            <section className="card error-card">
              <p>{keyWarning}</p>
            </section>
          )}
          <section className="card">
            <h2>Zero-Trust Chunk Encryption (AES-256-GCM)</h2>
            <p className="muted small">
              Encrypt every newly uploaded chunk with a unique HKDF-derived AES-256-GCM key before bytes leave your server. Cloud providers only ever store opaque ciphertext. Existing unencrypted files remain readable.
            </p>
            <label className="checkbox-row" style={{ marginTop: 10 }}>
              <input
                type="checkbox"
                checked={settings['security.encryptChunks'] === true}
                onChange={(e) => void save({ 'security.encryptChunks': e.target.checked })}
              />
              <span>Encrypt new file chunks at rest (use the Recovery Kit below to back up your master key)</span>
            </label>
          </section>
          <RecoveryKitCard />
          <section className="card">
            <h2>{t.settings.security.providerStatus}</h2>
            <p className="muted small">{t.settings.security.providerStatusNote}</p>
          </section>
          <AuditLogPanel />
        </>
        </div>
      )}

      {section === 'system' && (
        <div role="tabpanel" id="settings-panel-system" aria-labelledby="settings-tab-system">
        <>
          <section className="card">
            <h2>{t.settings.system.title}</h2>
            <ul className="plain-list">
              <li><strong>{t.settings.system.version}</strong> {system.appVersion}</li>
              <li><strong>{t.settings.system.hostPort}</strong> 127.0.0.1 : {system.port}</li>
              <li><strong>{t.settings.system.baseUrl}</strong> {system.appBaseUrl}</li>
              <li><strong>{t.settings.system.dataDir}</strong> {system.dataDir}</li>
            </ul>
          </section>
          <section className="card">
            <h2>{t.settings.system.project.title}</h2>
            <p className="muted small">{t.settings.system.project.note}</p>
            <div className="actions project-links">
              <a className="btn-secondary" href="https://github.com/qira-dev/CloudNest/blob/main/docs/DOCUMENTATION.md" target="_blank" rel="noreferrer">{t.settings.system.project.docs}</a>
              <a className="btn-secondary" href="https://github.com/qira-dev/CloudNest/blob/main/SUPPORT.md" target="_blank" rel="noreferrer">{t.settings.system.project.support}</a>
              <a className="btn-secondary" href="https://github.com/qira-dev/CloudNest/blob/main/PRIVACY.md" target="_blank" rel="noreferrer">{t.settings.system.project.privacy}</a>
              <a className="btn-secondary" href="https://github.com/qira-dev/CloudNest" target="_blank" rel="noreferrer">{t.settings.system.project.repository}</a>
            </div>
          </section>
          <section className="card">
            <h2>{t.settings.backup.title}</h2>
            <p className="muted small">{t.settings.backup.note}</p>
            <div className="actions">
              <button type="button" className="btn-primary" disabled={busy} onClick={() => void makeBackup()}>
                {busy ? t.common.working : t.settings.backup.create}
              </button>
            </div>
            {backups.length === 0 ? (
              <p className="muted">{t.settings.backup.none}</p>
            ) : (
              <div className="table-scroll-container">
              <table className="accounts-table">
                <thead><tr><th>{t.settings.backup.created_}</th><th>{t.settings.backup.size}</th><th>{t.settings.backup.version}</th><th>{t.settings.backup.actions}</th></tr></thead>
                <tbody>
                  {backups.map((b) => (
                    <tr key={b.directory}>
                      <td className="muted small">{formatDateTime(b.createdAt)}</td>
                      <td>{formatBytes(b.databaseBytes)}</td>
                      <td className="muted small">{b.appVersion}</td>
                      <td className="actions">
                        <button type="button" className="btn-secondary" onClick={() => void verify(`${b.directory}/cloudnest.db`)}>
                          {t.settings.backup.verify}
                        </button>{' '}
                        <button
                          type="button"
                          className="btn-secondary"
                          disabled={busy}
                          onClick={() => {
                            // ST-03: start the restore flow from this backup
                            setRestoreSource(`${b.directory}/cloudnest.db`);
                            setRestoreTarget('');
                            setRestoreConfirm('');
                            setRestoreOverwrite(false);
                            setError(null);
                            setNotice(null);
                          }}
                        >
                          {t.settings.backup.restore}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </div>
            )}
            {restoreSource && (
              <div className="upload-form" style={{ marginTop: 12 }} role="group" aria-label={t.settings.restore.groupAria}>
                <h3>{t.settings.restore.title}</h3>
                <p className="muted small">{t.settings.restore.source} <code>{restoreSource}</code></p>
                <label htmlFor="restore-target">{t.settings.restore.target}</label>
                <input
                  id="restore-target"
                  type="text"
                  value={restoreTarget}
                  onChange={(e) => setRestoreTarget(e.target.value)}
                  placeholder="/absolute/path/to/restore-into"
                />
                <p className="muted small">{t.settings.restore.note}</p>
                <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <input
                    type="checkbox"
                    checked={restoreOverwrite}
                    onChange={(e) => setRestoreOverwrite(e.target.checked)}
                  />
                  {t.settings.restore.allowOverwrite}
                </label>
                <label htmlFor="restore-confirm">{t.settings.restore.confirmLabel}</label>
                <input
                  id="restore-confirm"
                  type="text"
                  value={restoreConfirm}
                  onChange={(e) => setRestoreConfirm(e.target.value)}
                  autoComplete="off"
                />
                <div className="actions">
                  <button type="button" className="btn-danger" disabled={busy || restoreConfirm !== 'RESTORE' || restoreTarget.trim() === ''} onClick={() => void runRestore()}>
                    {busy ? t.common.working : t.settings.restore.now}
                  </button>
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={busy}
                    onClick={() => { setRestoreSource(null); setRestoreTarget(''); setRestoreConfirm(''); }}
                  >
                    {t.dialog.cancel}
                  </button>
                </div>
              </div>
            )}
            {!restoreSource && (
              <p className="muted small">{t.settings.restore.hint}</p>
            )}
          </section>
          <AlertsConfigCard settings={settings} onSave={save} busy={busy} />
        </>
        </div>
      )}

      {section === 'diagnostics' && (
        <div role="tabpanel" id="settings-panel-diagnostics" aria-labelledby="settings-tab-diagnostics">
        <IntegrityScrubberCard />
        <section className="card" style={{ marginTop: 16 }}>
          <h2>{t.settings.diagnostics.title}</h2>
          <p className="muted small">{t.settings.diagnostics.note}</p>
          <div className="actions">
            <button type="button" className="btn-primary" onClick={() => void copyDiagnostics()}>
              {t.settings.diagnostics.copy}
            </button>
          </div>
          {diagnostics && <pre className="diagnostics-output">{diagnostics}</pre>}
        </section>
        </div>
      )}

      {section === 'providerSetup' && (
        <div role="tabpanel" id="settings-panel-providerSetup" aria-labelledby="settings-tab-providerSetup">
          <section className="card" id="provider-setup">
            <h2>{t.settings.providerSetup.title}</h2>
            <ProviderSetupCard onChanged={() => void load()} onGoToCloudAccounts={onGoToCloudAccounts} />
          </section>
        </div>
      )}

      {section === 'users' && (
        <div role="tabpanel" id="settings-panel-users" aria-labelledby="settings-tab-users">
          <UsersPanel />
        </div>
      )}
      </div>
      </div>
    </>
  );
}
