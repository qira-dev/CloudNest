import { Router } from 'express';
import type { SettingsService } from '../settings/settings-service.js';
import { SettingsError } from '../settings/settings-service.js';
import type { Queries } from '../db/queries.js';
import type { CsrfBundle } from '../auth/csrf.js';
import { requireAdmin } from '../middleware/require-admin.js';

/**
 * Settings API (M12.a). Only allowlisted non-secret keys are writable, and a
 * bulk update is all-or-nothing so a typo cannot partially apply.
 */
export function settingsRouter(deps: {
  queries: Queries;
  csrf: CsrfBundle;
  settings: SettingsService;
  appVersion: string;
  dataDir: string;
  port: number;
  appBaseUrl: string;
  instanceId?: string;
  tunnelStatus: () => {
    enabled: boolean;
    state: string;
    hostname: string | null;
    cloudflaredAvailable: boolean;
    safeErrorCode: string | null;
  };
}): Router {
  const router = Router();
  const adminOnly = requireAdmin(deps.queries);

  router.get('/api/settings', adminOnly, (_req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({
      settings: deps.settings.all(),
      system: {
        appVersion: deps.appVersion,
        dataDir: deps.dataDir,
        port: deps.port,
        appBaseUrl: deps.appBaseUrl,
        // an honest statement of where the app is reachable
        bindMode: 'loopback-only' as const,
      },
      tunnel: deps.tunnelStatus(),
    });
  });

  router.patch('/api/settings', adminOnly, deps.csrf.doubleCsrfProtection, (req, res) => {
    res.set('Cache-Control', 'no-store');
    const body = (req.body ?? {}) as Record<string, unknown>;
    try {
      const updated = deps.settings.setMany(body);
      deps.queries.recordAudit('settings_updated', true, 'saved', { keys: Object.keys(body).length });
      res.json({ ok: true, settings: updated });
    } catch (err) {
      if (err instanceof SettingsError) {
        res.status(400).json({ error: err.safeCode, code: err.safeCode, message: err.message });
        return;
      }
      res.status(500).json({ error: 'settings_failed', code: 'settings_failed' });
    }
  });

  router.post('/api/settings/verify-domain', adminOnly, deps.csrf.doubleCsrfProtection, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const raw = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
    if (!raw) {
      res.status(400).json({ verified: false, code: 'empty_url', message: 'Enter a full URL starting with https:// or http://' });
      return;
    }
    let parsed: URL;
    try {
      parsed = new URL(raw);
    } catch {
      res.status(400).json({ verified: false, code: 'invalid_url', message: 'Invalid URL format. Example: https://files.yourdomain.com' });
      return;
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      res.status(400).json({ verified: false, code: 'invalid_protocol', message: 'URL must start with https:// or http://' });
      return;
    }
    const normalizedUrl = `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`;
    const healthUrl = `${normalizedUrl}/api/health`;
    const started = Date.now();
    try {
      const probe = await fetch(healthUrl, {
        method: 'GET',
        redirect: 'manual',
        signal: AbortSignal.timeout(6000),
        headers: { Accept: 'application/json' },
      });
      const latencyMs = Date.now() - started;
      const remoteInstance = probe.headers.get('x-cloudnest-instance');
      if (probe.status !== 200) {
        res.json({
          verified: false,
          code: 'not_cloudnest',
          httpStatus: probe.status,
          latencyMs,
          message: `${parsed.host} returned HTTP ${probe.status} instead of this CloudNest server. Point DNS and forward traffic to 127.0.0.1:${deps.port} via Cloudflare Tunnel or a reverse proxy first.`,
        });
        return;
      }
      let payload: { status?: string } | null = null;
      try {
        payload = (await probe.json()) as { status?: string };
      } catch {
        payload = null;
      }
      if (!payload || payload.status !== 'ok') {
        res.json({
          verified: false,
          code: 'not_cloudnest',
          httpStatus: probe.status,
          latencyMs,
          message: `${parsed.host} responded, but it is not serving CloudNest (/api/health check failed).`,
        });
        return;
      }
      if (deps.instanceId && remoteInstance !== deps.instanceId) {
        res.json({
          verified: false,
          code: 'instance_mismatch',
          httpStatus: probe.status,
          latencyMs,
          message: `${parsed.host} does not route to THIS CloudNest instance. Check your reverse proxy or tunnel target port (${deps.port}).`,
        });
        return;
      }
      res.json({
        verified: true,
        normalizedUrl,
        latencyMs,
        message: `Verified — ${parsed.host} routes directly to this CloudNest server (${latencyMs} ms).`,
      });
    } catch (err) {
      const reason = err instanceof Error && err.name === 'TimeoutError'
        ? `Timed out waiting for ${parsed.host} (6s). Check DNS records, firewall, and reverse proxy.`
        : `Could not connect to ${parsed.host}. Make sure DNS is configured and your reverse proxy or Cloudflare Tunnel is running.`;
      res.json({ verified: false, code: 'unreachable', message: reason });
    }
  });

  return router;
}
