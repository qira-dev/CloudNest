import dns from 'node:dns/promises';
import net from 'node:net';
import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import type { SettingsService } from '../settings/settings-service.js';
import { SettingsError } from '../settings/settings-service.js';
import type { Queries } from '../db/queries.js';
import type { CsrfBundle } from '../auth/csrf.js';
import { requireAdmin } from '../middleware/require-admin.js';
import { makeLimiterKey } from '../middleware/limiter-key.js';

const MAX_HEALTH_BODY_BYTES = 4096;

/** Return true if an IPv4 or IPv6 address belongs to loopback, private, link-local, CGNAT, or reserved ranges. */
export function isPrivateOrReservedIp(rawIp: string): boolean {
  const ip = rawIp.toLowerCase().replace(/^\[|\]$/g, '');
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true; // link-local / cloud metadata
    if (a === 172 && b! >= 16 && b! <= 31) return true; // RFC 1918
    if (a === 192 && b === 168) return true; // RFC 1918
    if (a === 100 && b! >= 64 && b! <= 127) return true; // CGNAT
    if (a! >= 224) return true; // multicast / reserved
    return false;
  }
  if (net.isIPv6(ip)) {
    if (ip === '::' || ip === '::1') return true;
    if (ip.startsWith('fc') || ip.startsWith('fd')) return true; // ULA fc00::/7
    if (ip.startsWith('fe8') || ip.startsWith('fe9') || ip.startsWith('fea') || ip.startsWith('feb')) return true; // fe80::/10
    if (ip.startsWith('ff')) return true; // multicast
    const mapped = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateOrReservedIp(mapped[1]!);
    return false;
  }
  return true;
}

/** Read a response body up to `maxBytes`, aborting & cancelling immediately if exceeded. */
async function readBoundedText(res: Response, maxBytes: number): Promise<string | null> {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel();
          return null;
        }
        chunks.push(value);
      }
    }
    return Buffer.concat(chunks).toString('utf8');
  } catch {
    try { await reader.cancel(); } catch { /* ignore */ }
    return null;
  }
}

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
  tunnelRunning?: () => boolean;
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
  const verifyLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    keyGenerator: makeLimiterKey(deps.tunnelRunning ?? (() => false)),
    message: { verified: false, code: 'too_many_requests', message: 'Too many domain verification attempts. Try again later.' },
  });

  router.get('/api/settings', adminOnly, (_req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({
      settings: deps.settings.all(),
      system: {
        appVersion: deps.appVersion,
        dataDir: deps.dataDir,
        port: deps.port,
        appBaseUrl: deps.appBaseUrl,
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

  router.post('/api/settings/verify-domain', adminOnly, deps.csrf.doubleCsrfProtection, verifyLimiter, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const raw = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
    if (!raw) {
      res.status(400).json({ verified: false, code: 'empty_url', message: 'Enter a public HTTPS domain URL (e.g. https://files.yourdomain.com).' });
      return;
    }
    let parsed: URL;
    try {
      parsed = new URL(raw);
    } catch {
      res.status(400).json({ verified: false, code: 'invalid_url', message: 'Invalid URL format. Example: https://files.yourdomain.com' });
      return;
    }
    if (parsed.protocol !== 'https:') {
      res.status(400).json({ verified: false, code: 'invalid_protocol', message: 'Custom domain URL must use https://.' });
      return;
    }
    if (parsed.username || parsed.password || parsed.search || parsed.hash || (parsed.pathname !== '/' && parsed.pathname !== '')) {
      res.status(400).json({ verified: false, code: 'invalid_origin', message: 'Enter an origin only (no path, query, or credentials).' });
      return;
    }

    const hostLower = parsed.hostname.toLowerCase();
    if (
      net.isIP(hostLower.replace(/^\[|\]$/g, '')) !== 0 ||
      hostLower === 'localhost' ||
      hostLower.endsWith('.localhost') ||
      hostLower.endsWith('.local') ||
      hostLower.endsWith('.internal')
    ) {
      res.status(400).json({
        verified: false,
        code: 'blocked_host',
        message: 'Private, loopback, or IP-literal hosts are not allowed for custom domains.',
      });
      return;
    }

    // SSRF defense: resolve DNS and reject any private/reserved address
    try {
      const records = await dns.lookup(hostLower, { all: true });
      if (records.length === 0 || records.some((r) => isPrivateOrReservedIp(r.address))) {
        res.status(400).json({
          verified: false,
          code: 'blocked_host',
          message: 'Domain resolves to a private or reserved network address and cannot be verified.',
        });
        return;
      }
    } catch {
      res.json({
        verified: false,
        code: 'unreachable',
        message: `Could not resolve DNS for ${parsed.host}. Check your DNS A/CNAME record first.`,
      });
      return;
    }

    const normalizedUrl = parsed.origin;
    const healthUrl = `${normalizedUrl}/api/health`;
    const started = Date.now();
    try {
      const probe = await fetch(healthUrl, {
        method: 'GET',
        redirect: 'manual',
        signal: AbortSignal.timeout(6000),
        headers: {
          Accept: 'application/json',
          'Accept-Encoding': 'identity',
        },
      });
      const latencyMs = Date.now() - started;
      const remoteInstance = probe.headers.get('x-cloudnest-instance');
      if (probe.status !== 200) {
        try { await probe.body?.cancel(); } catch { /* ignore */ }
        res.json({
          verified: false,
          code: 'not_cloudnest',
          message: `${parsed.host} does not route to this CloudNest server. Point DNS and forward HTTPS traffic to 127.0.0.1:${deps.port} via Cloudflare Tunnel or a reverse proxy first.`,
        });
        return;
      }
      const text = await readBoundedText(probe, MAX_HEALTH_BODY_BYTES);
      let payload: { status?: string } | null = null;
      if (text !== null) {
        try {
          payload = JSON.parse(text) as { status?: string };
        } catch {
          payload = null;
        }
      }
      if (!payload || payload.status !== 'ok') {
        res.json({
          verified: false,
          code: 'not_cloudnest',
          message: `${parsed.host} responded, but it is not serving this CloudNest instance.`,
        });
        return;
      }
      if (deps.instanceId && remoteInstance !== deps.instanceId) {
        res.json({
          verified: false,
          code: 'instance_mismatch',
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
    } catch {
      res.json({
        verified: false,
        code: 'unreachable',
        message: `Could not reach ${parsed.host} over HTTPS. Make sure DNS and your reverse proxy or Cloudflare Tunnel are active.`,
      });
    }
  });

  return router;
}
