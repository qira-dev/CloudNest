import { useEffect, useState, type FormEvent } from 'react';
import {
  ArrowLeft, Check, ChevronRight, Copy, ExternalLink, KeyRound, ShieldCheck, X,
} from 'lucide-react';
import { api, type ProviderInfo } from '../api.js';
import { ProviderLogo } from './ProviderLogo.js';
import { Badge } from './ui.js';
import { useI18n } from '../i18n-context.js';

const DEV_CONSOLE_URLS: Record<string, { label: string; url: string }> = {
  google_drive: { label: 'Google Cloud Console', url: 'https://console.cloud.google.com/apis/credentials' },
  dropbox: { label: 'Dropbox App Console', url: 'https://www.dropbox.com/developers/apps' },
  onedrive: { label: 'Microsoft Entra App Registrations', url: 'https://portal.azure.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade' },
  pcloud: { label: 'pCloud Developer Apps', url: 'https://docs.pcloud.com/my_apps/' },
};

const PROVIDER_SUBTITLES: Record<string, string> = {
  google_drive: 'Personal Google Drive storage via OAuth',
  dropbox: 'Dropbox App Folder storage via OAuth',
  onedrive: 'Microsoft OneDrive storage via OAuth',
  pcloud: 'pCloud US / EU storage via OAuth',
  s3: 'Cloudflare R2, Backblaze B2, Wasabi, AWS S3, MinIO',
  mega: 'Experimental — read-only quota & identity',
};

export function ConnectStorageDrawer({
  providers,
  tier,
  onClose,
  onConnected,
  onOAuthStarted,
}: {
  providers: ProviderInfo[];
  tier: 'personal' | 'business';
  onClose: () => void;
  onConnected: (message: string) => void | Promise<void>;
  onOAuthStarted: (provider: ProviderInfo, authorizeUrl: string) => void;
}) {
  const { t } = useI18n();
  const [selected, setSelected] = useState<ProviderInfo | null>(() => {
    const tierProviders = providers.filter((p) => (p.id === 's3' ? tier === 'business' : tier === 'personal'));
    return tierProviders.length === 1 ? tierProviders[0]! : null;
  });
  const [showExperimental, setShowExperimental] = useState(false);
  const [editingKeys, setEditingKeys] = useState(false);

  // OAuth app keys
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [authority, setAuthority] = useState('common');
  const [copiedUri, setCopiedUri] = useState(false);

  // S3 fields
  const [s3Name, setS3Name] = useState('');
  const [s3Endpoint, setS3Endpoint] = useState('');
  const [s3Region, setS3Region] = useState('auto');
  const [s3Bucket, setS3Bucket] = useState('');
  const [s3AccessKey, setS3AccessKey] = useState('');
  const [s3SecretKey, setS3SecretKey] = useState('');
  const [s3Prefix, setS3Prefix] = useState('cloudnest');
  const [s3CapGb, setS3CapGb] = useState('');

  // MEGA fields
  const [megaEmail, setMegaEmail] = useState('');
  const [megaPassword, setMegaPassword] = useState('');
  const [mega2fa, setMega2fa] = useState('');

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && !busy) onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose, busy]);

  const tierProviders = providers.filter((p) => (p.id === 's3' ? tier === 'business' : tier === 'personal'));
  const mainProviders = tierProviders.filter((p) => !p.experimental);
  const experimentalProviders = tierProviders.filter((p) => p.experimental);

  function selectProvider(p: ProviderInfo) {
    setSelected(p);
    setError(null);
    setEditingKeys(false);
    setClientId('');
    setClientSecret('');
    setCopiedUri(false);
  }

  async function copyUri(uri: string) {
    try {
      await navigator.clipboard.writeText(uri);
      setCopiedUri(true);
      setTimeout(() => setCopiedUri(false), 1800);
    } catch {
      setError('Could not copy automatically — copy the URI manually.');
    }
  }

  async function launchOAuth(p: ProviderInfo) {
    setBusy(true);
    setError(null);
    try {
      const res = await api.oauthStart(p.id);
      if (res.status === 200) {
        const data = res.data as { authorizationUrl?: string; authorizeUrl?: string };
        const authorizeUrl = data.authorizationUrl ?? data.authorizeUrl;
        if (!authorizeUrl) {
          setError('Provider did not return an authorization URL.');
          return;
        }
        onOAuthStarted(p, authorizeUrl);
        onClose();
      } else {
        const body = res.data as { error?: string; code?: string };
        setError(body.error ?? body.code ?? 'Could not start authorization.');
      }
    } catch {
      setError(t.common.errorNetwork);
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveAndConnectOAuth(ev: FormEvent) {
    ev.preventDefault();
    if (!selected) return;
    setBusy(true);
    setError(null);
    try {
      const saveRes = await api.saveProviderConfig(selected.id, {
        clientId: clientId.trim(),
        clientSecret: clientSecret.trim(),
        ...(selected.id === 'onedrive' ? { authority: authority.trim() || 'common' } : {}),
      });
      if (saveRes.status !== 200) {
        const body = saveRes.data as { error?: string; code?: string };
        setError(body.error ?? body.code ?? 'Could not save OAuth app settings.');
        return;
      }
      const startRes = await api.oauthStart(selected.id);
      if (startRes.status === 200) {
        const data = startRes.data as { authorizationUrl?: string; authorizeUrl?: string };
        const authorizeUrl = data.authorizationUrl ?? data.authorizeUrl;
        if (!authorizeUrl) {
          setError('Saved keys, but provider did not return an authorization URL.');
          return;
        }
        onOAuthStarted(selected, authorizeUrl);
        onClose();
      } else {
        const body = startRes.data as { error?: string; code?: string };
        setError(body.error ?? body.code ?? 'Saved keys, but failed to start OAuth.');
      }
    } catch {
      setError(t.common.errorNetwork);
    } finally {
      setBusy(false);
    }
  }

  async function handleConnectS3(ev: FormEvent) {
    ev.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const capNum = s3CapGb.trim() ? Number(s3CapGb.trim()) : null;
      const capacityCapBytes = capNum !== null && Number.isFinite(capNum) && capNum > 0
        ? Math.round(capNum * 1024 * 1024 * 1024)
        : null;
      const res = await api.connectS3({
        endpoint: s3Endpoint.trim(),
        region: s3Region.trim() || 'auto',
        bucket: s3Bucket.trim(),
        accessKeyId: s3AccessKey.trim(),
        secretAccessKey: s3SecretKey.trim(),
        prefix: s3Prefix.trim() || 'cloudnest',
        capacityCapBytes,
        providerName: s3Name.trim() || null,
      });
      if (res.status === 200 || res.status === 201) {
        await onConnected(`Connected ${s3Name.trim() || s3Bucket.trim()} successfully.`);
        onClose();
      } else {
        const body = res.data as { error?: string; code?: string };
        setError(body.error ?? body.code ?? 'Could not connect S3 bucket.');
      }
    } catch {
      setError(t.common.errorNetwork);
    } finally {
      setBusy(false);
    }
  }

  async function handleConnectMega(ev: FormEvent) {
    ev.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await api.megaConnect(
        megaEmail.trim(),
        megaPassword,
        mega2fa.trim() || undefined,
      );
      if (res.status === 200 || res.status === 201) {
        await onConnected('MEGA account connected.');
        onClose();
      } else {
        const body = res.data as { error?: string; code?: string };
        setError(body.error ?? body.code ?? 'Could not connect MEGA account.');
      }
    } catch {
      setError(t.common.errorNetwork);
    } finally {
      setBusy(false);
    }
  }

  const isOAuthConfigured =
    selected !== null &&
    selected.requiresAppConfig &&
    (selected.verificationStatus === 'verified' || selected.verificationStatus === 'saved');

  const devConsole = selected ? DEV_CONSOLE_URLS[selected.id] : undefined;

  return (
    <div className="drawer-backdrop" onClick={() => { if (!busy) onClose(); }}>
      <aside
        className="drawer-panel"
        role="dialog"
        aria-modal="true"
        aria-label={t.accounts.connectAccount}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="drawer-head">
          <span className="drawer-title-wrap">
            {selected && tierProviders.length > 1 && (
              <button
                type="button"
                className="btn-inline"
                aria-label="Back to providers"
                disabled={busy}
                onClick={() => { setSelected(null); setError(null); }}
              >
                <ArrowLeft size={16} aria-hidden="true" />
              </button>
            )}
            {selected && <ProviderLogo provider={selected.id} size={22} />}
            <h2 className="drawer-title">
              {selected ? `Connect ${selected.displayName}` : t.accounts.connectAccount}
            </h2>
          </span>
          <button type="button" className="btn-inline" aria-label={t.common.close} disabled={busy} onClick={onClose}>
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <div className="drawer-body">
          {error && <div className="card error-card" role="alert" style={{ marginBottom: 14 }}><p>{error}</p></div>}

          {!selected ? (
            <div className="connect-provider-list">
              <p className="muted small" style={{ marginTop: 0 }}>
                Choose a storage provider to add to your {tier === 'business' ? 'Business' : 'Personal'} pool.
              </p>
              {mainProviders.map((p) => {
                const ready = !p.requiresAppConfig || p.verificationStatus === 'verified' || p.verificationStatus === 'saved';
                return (
                  <button
                    key={p.id}
                    type="button"
                    className="connect-provider-row"
                    onClick={() => selectProvider(p)}
                  >
                    <ProviderLogo provider={p.id} size={26} />
                    <span className="connect-provider-info">
                      <strong>{p.displayName}</strong>
                      <span className="muted small">{PROVIDER_SUBTITLES[p.id] ?? ''}</span>
                    </span>
                    <Badge tone={ready ? 'ok' : 'muted'}>
                      {ready ? 'Ready' : '1-time setup'}
                    </Badge>
                    <ChevronRight size={16} className="muted" aria-hidden="true" />
                  </button>
                );
              })}

              {experimentalProviders.length > 0 && (
                <div style={{ marginTop: 14 }}>
                  <button
                    type="button"
                    className="btn-inline small muted"
                    onClick={() => setShowExperimental((v) => !v)}
                  >
                    {showExperimental ? 'Hide experimental providers' : 'Show experimental providers (MEGA)'}
                  </button>
                  {showExperimental && experimentalProviders.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      className="connect-provider-row"
                      style={{ marginTop: 8 }}
                      onClick={() => selectProvider(p)}
                    >
                      <ProviderLogo provider={p.id} size={26} />
                      <span className="connect-provider-info">
                        <strong>{p.displayName}</strong>
                        <span className="muted small">{PROVIDER_SUBTITLES[p.id] ?? ''}</span>
                      </span>
                      <Badge tone="warn">Experimental</Badge>
                      <ChevronRight size={16} className="muted" aria-hidden="true" />
                    </button>
                  ))}
                </div>
              )}
            </div>
          ) : selected.requiresAppConfig ? (
            isOAuthConfigured && !editingKeys ? (
              <div className="connect-ready-box">
                <div className="connect-ready-badge">
                  <ShieldCheck size={20} aria-hidden="true" />
                  <span>OAuth app configured for {selected.displayName}</span>
                </div>
                <p className="muted small">
                  You will be redirected to {selected.displayName} to approve access, then returned here automatically.
                </p>
                <button
                  type="button"
                  className="btn-primary btn-block"
                  disabled={busy}
                  onClick={() => void launchOAuth(selected)}
                >
                  {busy ? t.common.working : `Continue to ${selected.displayName}`}
                </button>
                <button
                  type="button"
                  className="btn-inline small muted"
                  style={{ marginTop: 12 }}
                  onClick={() => setEditingKeys(true)}
                >
                  <KeyRound size={13} aria-hidden="true" />
                  Update OAuth App Keys
                </button>
              </div>
            ) : (
              <form className="upload-form" onSubmit={(e) => void handleSaveAndConnectOAuth(e)}>
                <p className="muted small" style={{ marginTop: 0 }}>
                  Self-hosted one-time setup: create an OAuth app in {selected.displayName} once, paste the keys below, and CloudNest will immediately open the login flow.
                </p>

                {selected.callbackUri && (
                  <div className="redirect-uri-box" style={{ marginBottom: 12 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                      <span className="small muted"><strong>1.</strong> Authorized Redirect URI</span>
                      {devConsole && (
                        <a href={devConsole.url} target="_blank" rel="noopener noreferrer" className="btn-inline small">
                          {devConsole.label} <ExternalLink size={12} aria-hidden="true" />
                        </a>
                      )}
                    </div>
                    <div className="redirect-uri-row">
                      <code className="callback-uri">{selected.callbackUri}</code>
                      <button type="button" className="btn-secondary btn-compact" onClick={() => void copyUri(selected.callbackUri!)}>
                        {copiedUri ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
                        {copiedUri ? 'Copied' : 'Copy'}
                      </button>
                    </div>
                  </div>
                )}

                <span className="small muted" style={{ display: 'block', marginBottom: 4 }}>
                  <strong>2.</strong> Paste OAuth App Keys (stored encrypted with AES-256-GCM)
                </span>
                <label htmlFor="connect-client-id">Client ID</label>
                <input
                  id="connect-client-id"
                  type="text"
                  required
                  autoComplete="off"
                  placeholder={`Enter ${selected.displayName} Client ID`}
                  value={clientId}
                  disabled={busy}
                  onChange={(e) => setClientId(e.target.value)}
                />

                <label htmlFor="connect-client-secret">Client Secret</label>
                <input
                  id="connect-client-secret"
                  type="password"
                  required
                  autoComplete="new-password"
                  placeholder="Enter Client Secret"
                  value={clientSecret}
                  disabled={busy}
                  onChange={(e) => setClientSecret(e.target.value)}
                />

                {selected.id === 'onedrive' && (
                  <>
                    <label htmlFor="connect-authority">Microsoft Authority</label>
                    <input
                      id="connect-authority"
                      type="text"
                      value={authority}
                      disabled={busy}
                      onChange={(e) => setAuthority(e.target.value)}
                    />
                  </>
                )}

                <div className="actions" style={{ marginTop: 14 }}>
                  <button
                    type="submit"
                    className="btn-primary btn-block"
                    disabled={busy || !clientId.trim() || !clientSecret.trim()}
                  >
                    {busy ? t.common.working : `Save & Connect ${selected.displayName}`}
                  </button>
                </div>
                {isOAuthConfigured && (
                  <button
                    type="button"
                    className="btn-inline small muted"
                    style={{ marginTop: 8 }}
                    onClick={() => setEditingKeys(false)}
                  >
                    Cancel editing keys
                  </button>
                )}
              </form>
            )
          ) : selected.id === 's3' ? (
            <form className="upload-form" onSubmit={(e) => void handleConnectS3(e)}>
              <label htmlFor="s3-name">Provider Name (optional)</label>
              <input id="s3-name" type="text" placeholder="e.g. Cloudflare R2, Backblaze B2, Wasabi" value={s3Name} onChange={(e) => setS3Name(e.target.value)} />

              <label htmlFor="s3-endpoint">Endpoint URL</label>
              <input id="s3-endpoint" type="url" required placeholder="https://<account>.r2.cloudflarestorage.com" value={s3Endpoint} onChange={(e) => setS3Endpoint(e.target.value)} />

              <label htmlFor="s3-region">Region</label>
              <input id="s3-region" type="text" placeholder="auto" value={s3Region} onChange={(e) => setS3Region(e.target.value)} />

              <label htmlFor="s3-bucket">Bucket</label>
              <input id="s3-bucket" type="text" required placeholder="my-cloudnest-bucket" value={s3Bucket} onChange={(e) => setS3Bucket(e.target.value)} />

              <label htmlFor="s3-access">Access Key ID</label>
              <input id="s3-access" type="text" required autoComplete="off" value={s3AccessKey} onChange={(e) => setS3AccessKey(e.target.value)} />

              <label htmlFor="s3-secret">Secret Access Key</label>
              <input id="s3-secret" type="password" required autoComplete="new-password" value={s3SecretKey} onChange={(e) => setS3SecretKey(e.target.value)} />

              <label htmlFor="s3-prefix">Key Prefix</label>
              <input id="s3-prefix" type="text" placeholder="cloudnest" value={s3Prefix} onChange={(e) => setS3Prefix(e.target.value)} />

              <label htmlFor="s3-cap">Storage Cap in GB (optional)</label>
              <input id="s3-cap" type="number" min="1" step="1" placeholder="e.g. 500" value={s3CapGb} onChange={(e) => setS3CapGb(e.target.value)} />

              <button type="submit" className="btn-primary btn-block" disabled={busy} style={{ marginTop: 12 }}>
                {busy ? t.common.working : 'Test & Connect Bucket'}
              </button>
            </form>
          ) : (
            <form className="upload-form" onSubmit={(e) => void handleConnectMega(e)}>
              <p className="muted small" style={{ marginTop: 0 }}>
                MEGA is experimental (identity & quota only; uploads/downloads are currently gated off).
              </p>
              <label htmlFor="mega-d-email">MEGA Email</label>
              <input id="mega-d-email" type="email" required value={megaEmail} onChange={(e) => setMegaEmail(e.target.value)} />

              <label htmlFor="mega-d-pw">Password</label>
              <input id="mega-d-pw" type="password" required value={megaPassword} onChange={(e) => setMegaPassword(e.target.value)} />

              <label htmlFor="mega-d-2fa">2FA Code (if enabled)</label>
              <input id="mega-d-2fa" type="text" inputMode="numeric" autoComplete="one-time-code" value={mega2fa} onChange={(e) => setMega2fa(e.target.value)} />

              <button type="submit" className="btn-primary btn-block" disabled={busy} style={{ marginTop: 12 }}>
                {busy ? t.common.working : 'Connect MEGA'}
              </button>
            </form>
          )}
        </div>
      </aside>
    </div>
  );
}
