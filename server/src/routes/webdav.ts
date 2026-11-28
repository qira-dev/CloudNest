import { Router, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import type Database from 'better-sqlite3';
import type { DownloadService } from '../downloads/download-service.js';
import type { FolderService } from '../files/folder-service.js';
import type { TrashService } from '../files/trash-service.js';
import type { Queries } from '../db/queries.js';
import { verifyPassword } from '../auth/password.js';
import { parseSingleRange, safeContentType } from '../downloads/range.js';
import { makeLimiterKey } from '../middleware/limiter-key.js';

/**
 * RFC 4918 WebDAV Class 1 Endpoint (/webdav/*).
 *
 * Namespaced cleanly by storage tier:
 *   /webdav/           → lists `personal/` and `business/`
 *   /webdav/personal/  → admin's Personal workspace files & folders
 *   /webdav/business/  → admin's Business workspace files & folders
 *
 * Protected with failed-auth rate limiting, constant-time dummy password check,
 * audit logging, path-segment validation, Range 206 streaming, CSP sandbox,
 * TrashService-backed DELETE (revoking public shares), and leak-free drain handling.
 */

// Pre-computed dummy scrypt hash used to equalize latency on unknown usernames
const DUMMY_PASSWORD_HASH =
  'scrypt:16384:8:1:00000000000000000000000000000000:0000000000000000000000000000000000000000000000000000000000000000';

const ADMIN_USER_ID = 'usr_admin';
type Tier = 'personal' | 'business';

interface FolderRow {
  id: string;
  name: string;
  parent_id: string | null;
  updated_at: string;
}

interface FileRow {
  id: string;
  original_name: string;
  size_bytes: number;
  mime_type: string | null;
  updated_at: string;
  folder_id: string | null;
}

function xmlEscape(s: string): string {
  return s
    // Strip illegal XML 1.0 control characters
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function encodeHrefSegment(segment: string): string {
  return encodeURIComponent(segment);
}

function httpDate(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? new Date().toUTCString() : d.toUTCString();
}

function parseBasicAuth(header: string | undefined): { username: string; password: string } | null {
  if (!header || !header.startsWith('Basic ')) return null;
  try {
    const decoded = Buffer.from(header.slice(6).trim(), 'base64').toString('utf8');
    const sep = decoded.indexOf(':');
    if (sep < 0) return null;
    return { username: decoded.slice(0, sep), password: decoded.slice(sep + 1) };
  } catch {
    return null;
  }
}

/** Leak-free backpressure wait: resolves immediately on drain, close, error, or abort. */
export function waitForDrainOrClose(res: Response, signal: AbortSignal): Promise<void> {
  if (signal.aborted || res.destroyed || res.writableEnded) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const done = () => {
      res.removeListener('drain', done);
      res.removeListener('close', done);
      res.removeListener('error', done);
      signal.removeEventListener('abort', done);
      resolve();
    };
    res.once('drain', done);
    res.once('close', done);
    res.once('error', done);
    signal.addEventListener('abort', done, { once: true });
  });
}

export function webdavRouter(deps: {
  db: Database.Database;
  downloads: DownloadService;
  folders: FolderService;
  trash?: TrashService;
  queries?: Queries;
  tunnelRunning?: () => boolean;
}): Router {
  const router = Router();

  const authFailLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 15,
    skipSuccessfulRequests: true,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    keyGenerator: makeLimiterKey(deps.tunnelRunning ?? (() => false)),
    message: 'Too many authentication attempts. Try again later.',
  });

  async function authenticate(req: Request, res: Response): Promise<boolean> {
    const creds = parseBasicAuth(req.headers.authorization);
    if (!creds) {
      res.set('WWW-Authenticate', 'Basic realm="CloudNest WebDAV", charset="UTF-8"');
      res.status(401).send('Authentication required');
      return false;
    }
    const admin = deps.db
      .prepare('SELECT id, username, password_hash FROM admin_users WHERE id = 1')
      .get() as { id: number; username: string; password_hash: string } | undefined;

    const normalizedUser = creds.username.trim().toLowerCase();
    const userMatches = Boolean(admin && admin.username.toLowerCase() === normalizedUser);
    const hashToCheck = userMatches ? admin!.password_hash : DUMMY_PASSWORD_HASH;
    const passwordOk = await verifyPassword(creds.password, hashToCheck).catch(() => false);

    if (!userMatches || !passwordOk) {
      deps.queries?.recordAudit('webdav_auth_failed', false, 'invalid_credentials');
      res.set('WWW-Authenticate', 'Basic realm="CloudNest WebDAV", charset="UTF-8"');
      res.status(401).send('Invalid credentials');
      return false;
    }
    return true;
  }

  function decodeSegments(reqPath: string): string[] | null {
    const trimmed = reqPath.replace(/^\/+|\/+$/g, '');
    if (!trimmed) return [];
    const out: string[] = [];
    for (const raw of trimmed.split('/')) {
      if (!raw) continue;
      const decoded = decodeURIComponent(raw);
      if (
        !decoded ||
        decoded === '.' ||
        decoded === '..' ||
        decoded.includes('/') ||
        decoded.includes('\\') ||
        decoded.includes('\0')
      ) {
        return null;
      }
      out.push(decoded);
    }
    return out;
  }

  function resolveTierPath(tier: Tier, subSegments: string[]): {
    kind: 'tier-root' | 'folder' | 'file' | 'missing';
    folder?: FolderRow;
    file?: FileRow;
    parentFolderId: string | null;
    leafName?: string;
  } {
    if (subSegments.length === 0) {
      return { kind: 'tier-root', parentFolderId: null };
    }
    let currentFolderId: string | null = null;
    for (let i = 0; i < subSegments.length; i++) {
      const seg = subSegments[i]!;
      const isLast = i === subSegments.length - 1;
      const folder = (
        currentFolderId === null
          ? deps.db
              .prepare(
                'SELECT id, name, parent_id, updated_at FROM folders WHERE user_id = ? AND tier = ? AND parent_id IS NULL AND name = ? LIMIT 1',
              )
              .get(ADMIN_USER_ID, tier, seg)
          : deps.db
              .prepare(
                'SELECT id, name, parent_id, updated_at FROM folders WHERE user_id = ? AND tier = ? AND parent_id = ? AND name = ? LIMIT 1',
              )
              .get(ADMIN_USER_ID, tier, currentFolderId, seg)
      ) as FolderRow | undefined;

      if (folder) {
        if (isLast) return { kind: 'folder', folder, parentFolderId: currentFolderId };
        currentFolderId = folder.id;
        continue;
      }

      if (isLast) {
        const file = (
          currentFolderId === null
            ? deps.db
                .prepare(
                  "SELECT id, original_name, size_bytes, mime_type, COALESCE(completed_at, created_at) AS updated_at, parent_id AS folder_id FROM files WHERE user_id = ? AND tier = ? AND parent_id IS NULL AND original_name = ? AND state = 'completed' AND trashed_at IS NULL LIMIT 1",
                )
                .get(ADMIN_USER_ID, tier, seg)
            : deps.db
                .prepare(
                  "SELECT id, original_name, size_bytes, mime_type, COALESCE(completed_at, created_at) AS updated_at, parent_id AS folder_id FROM files WHERE user_id = ? AND tier = ? AND parent_id = ? AND original_name = ? AND state = 'completed' AND trashed_at IS NULL LIMIT 1",
                )
                .get(ADMIN_USER_ID, tier, currentFolderId, seg)
        ) as FileRow | undefined;
        if (file) return { kind: 'file', file, parentFolderId: currentFolderId };
        return { kind: 'missing', parentFolderId: currentFolderId, leafName: seg };
      }

      return { kind: 'missing', parentFolderId: null };
    }
    return { kind: 'missing', parentFolderId: null };
  }

  function renderCollectionResponse(href: string, name: string, updatedAt: string): string {
    return [
      '  <D:response>',
      `    <D:href>${xmlEscape(href)}</D:href>`,
      '    <D:propstat>',
      '      <D:prop>',
      `        <D:displayname>${xmlEscape(name)}</D:displayname>`,
      '        <D:resourcetype><D:collection/></D:resourcetype>',
      `        <D:getlastmodified>${xmlEscape(httpDate(updatedAt))}</D:getlastmodified>`,
      '      </D:prop>',
      '      <D:status>HTTP/1.1 200 OK</D:status>',
      '    </D:propstat>',
      '  </D:response>',
    ].join('\n');
  }

  function renderFileResponse(href: string, file: FileRow): string {
    return [
      '  <D:response>',
      `    <D:href>${xmlEscape(href)}</D:href>`,
      '    <D:propstat>',
      '      <D:prop>',
      `        <D:displayname>${xmlEscape(file.original_name)}</D:displayname>`,
      '        <D:resourcetype/>',
      `        <D:getcontentlength>${file.size_bytes}</D:getcontentlength>`,
      `        <D:getcontenttype>${xmlEscape(safeContentType(file.mime_type))}</D:getcontenttype>`,
      `        <D:getlastmodified>${xmlEscape(httpDate(file.updated_at))}</D:getlastmodified>`,
      '      </D:prop>',
      '      <D:status>HTTP/1.1 200 OK</D:status>',
      '    </D:propstat>',
      '  </D:response>',
    ].join('\n');
  }

  router.all(/^\/webdav(\/.*)?$/, authFailLimiter, async (req, res) => {
    const method = req.method.toUpperCase();
    const subPath = req.path.replace(/^\/webdav/, '') || '/';

    if (method === 'OPTIONS') {
      res.set('DAV', '1');
      res.set('MS-Author-Via', 'DAV');
      res.set('Allow', 'OPTIONS, PROPFIND, GET, HEAD, MKCOL, DELETE');
      res.status(200).end();
      return;
    }

    if (!(await authenticate(req, res))) return;

    let segments: string[] | null;
    try {
      segments = decodeSegments(subPath);
    } catch {
      segments = null;
    }
    if (segments === null) {
      res.status(400).send('Invalid path');
      return;
    }

    // Root `/webdav/` exposes the two isolated workspace tiers: `personal/` and `business/`
    if (segments.length === 0) {
      if (method === 'PROPFIND') {
        const depth = String(req.headers.depth ?? '1').trim();
        const now = new Date().toISOString();
        const items = [renderCollectionResponse('/webdav/', 'CloudNest', now)];
        if (depth !== '0') {
          items.push(renderCollectionResponse('/webdav/personal/', 'personal', now));
          items.push(renderCollectionResponse('/webdav/business/', 'business', now));
        }
        res.status(207);
        res.set('Content-Type', 'application/xml; charset=utf-8');
        res.send(`<?xml version="1.0" encoding="utf-8"?>\n<D:multistatus xmlns:D="DAV:">\n${items.join('\n')}\n</D:multistatus>\n`);
        return;
      }
      res.status(405).send('Method Not Allowed on root');
      return;
    }

    const tierCandidate = segments[0]!.toLowerCase();
    if (tierCandidate !== 'personal' && tierCandidate !== 'business') {
      res.status(404).send('Workspace tier not found (use /webdav/personal/ or /webdav/business/)');
      return;
    }
    const tier: Tier = tierCandidate;
    const tierSub = segments.slice(1);
    const resolved = resolveTierPath(tier, tierSub);

    if (method === 'PROPFIND') {
      const depth = String(req.headers.depth ?? '1').trim();
      const baseHref = `/webdav/${[tier, ...tierSub].map(encodeHrefSegment).join('/')}/`;

      if (resolved.kind === 'missing') {
        res.status(404).send('Not Found');
        return;
      }

      const items: string[] = [];
      if (resolved.kind === 'file' && resolved.file) {
        const fileHref = `/webdav/${[tier, ...tierSub].map(encodeHrefSegment).join('/')}`;
        items.push(renderFileResponse(fileHref, resolved.file));
      } else {
        const folderId = resolved.kind === 'folder' ? resolved.folder!.id : null;
        const folderName = resolved.kind === 'folder' ? resolved.folder!.name : tier;
        const updatedAt = resolved.kind === 'folder' ? resolved.folder!.updated_at : new Date().toISOString();
        items.push(renderCollectionResponse(baseHref, folderName, updatedAt));

        if (depth !== '0') {
          const childFolders = (
            folderId === null
              ? deps.db
                  .prepare(
                    'SELECT id, name, parent_id, updated_at FROM folders WHERE user_id = ? AND tier = ? AND parent_id IS NULL ORDER BY name ASC',
                  )
                  .all(ADMIN_USER_ID, tier)
              : deps.db
                  .prepare(
                    'SELECT id, name, parent_id, updated_at FROM folders WHERE user_id = ? AND tier = ? AND parent_id = ? ORDER BY name ASC',
                  )
                  .all(ADMIN_USER_ID, tier, folderId)
          ) as FolderRow[];

          for (const f of childFolders) {
            items.push(renderCollectionResponse(`${baseHref}${encodeHrefSegment(f.name)}/`, f.name, f.updated_at));
          }

          const childFiles = (
            folderId === null
              ? deps.db
                  .prepare(
                    "SELECT id, original_name, size_bytes, mime_type, COALESCE(completed_at, created_at) AS updated_at, parent_id AS folder_id FROM files WHERE user_id = ? AND tier = ? AND parent_id IS NULL AND state = 'completed' AND trashed_at IS NULL ORDER BY original_name ASC",
                  )
                  .all(ADMIN_USER_ID, tier)
              : deps.db
                  .prepare(
                    "SELECT id, original_name, size_bytes, mime_type, COALESCE(completed_at, created_at) AS updated_at, parent_id AS folder_id FROM files WHERE user_id = ? AND tier = ? AND parent_id = ? AND state = 'completed' AND trashed_at IS NULL ORDER BY original_name ASC",
                  )
                  .all(ADMIN_USER_ID, tier, folderId)
          ) as FileRow[];

          for (const fl of childFiles) {
            items.push(renderFileResponse(`${baseHref}${encodeHrefSegment(fl.original_name)}`, fl));
          }
        }
      }

      const xml = `<?xml version="1.0" encoding="utf-8"?>\n<D:multistatus xmlns:D="DAV:">\n${items.join('\n')}\n</D:multistatus>\n`;
      res.status(207);
      res.set('Content-Type', 'application/xml; charset=utf-8');
      res.send(xml);
      return;
    }

    if (method === 'GET' || method === 'HEAD') {
      if (resolved.kind !== 'file' || !resolved.file) {
        res.status(404).send('Not Found');
        return;
      }
      const file = resolved.file;
      let range: { start: number; end: number; length: number } | null = null;
      if (typeof req.headers.range === 'string' && req.headers.range.trim() !== '') {
        try {
          range = parseSingleRange(req.headers.range, file.size_bytes);
        } catch {
          res.set('Content-Range', `bytes */${file.size_bytes}`);
          res.status(416).send('Range Not Satisfiable');
          return;
        }
      }

      res.set('Content-Type', safeContentType(file.mime_type));
      res.set('X-Content-Type-Options', 'nosniff');
      res.set('Content-Security-Policy', 'sandbox');
      res.set('Accept-Ranges', 'bytes');
      res.set('Last-Modified', httpDate(file.updated_at));
      res.set('Cache-Control', 'private, no-store');

      if (range) {
        res.status(206);
        res.set('Content-Range', `bytes ${range.start}-${range.end}/${file.size_bytes}`);
        res.set('Content-Length', String(range.length));
      } else {
        res.status(200);
        res.set('Content-Length', String(file.size_bytes));
      }

      if (method === 'HEAD') {
        res.end();
        return;
      }

      try {
        const prepared = deps.downloads.prepare(file.id, range, true);
        const controller = new AbortController();
        req.on('aborted', () => controller.abort());
        req.on('close', () => {
          if (!res.writableEnded) controller.abort();
        });
        for await (const chunk of deps.downloads.stream(prepared, controller.signal)) {
          if (controller.signal.aborted) break;
          if (!res.write(chunk)) {
            await waitForDrainOrClose(res, controller.signal);
          }
        }
        if (!controller.signal.aborted) res.end();
        else res.destroy();
      } catch {
        if (!res.headersSent) res.status(502).send('Failed to stream file');
        else res.destroy();
      }
      return;
    }

    if (method === 'MKCOL') {
      if (resolved.kind !== 'missing' || !resolved.leafName) {
        res.status(resolved.kind === 'folder' || resolved.kind === 'file' ? 405 : 409).send('Cannot create folder');
        return;
      }
      try {
        deps.folders.create(ADMIN_USER_ID, resolved.parentFolderId, resolved.leafName, tier);
        res.status(201).end();
      } catch {
        res.status(409).send('Could not create folder');
      }
      return;
    }

    if (method === 'DELETE') {
      if (resolved.kind === 'file' && resolved.file) {
        if (deps.trash) {
          deps.trash.trash(null, resolved.file.id);
        } else {
          const now = new Date().toISOString();
          deps.db.prepare('UPDATE files SET trashed_at = ? WHERE id = ?').run(now, resolved.file.id);
        }
        res.status(204).end();
        return;
      }
      res.status(404).send('Not Found');
      return;
    }

    res.status(405).set('Allow', 'OPTIONS, PROPFIND, GET, HEAD, MKCOL, DELETE').send('Method Not Allowed');
  });

  return router;
}
