import { Router, type Request, type Response } from 'express';
import type Database from 'better-sqlite3';
import type { DownloadService } from '../downloads/download-service.js';
import type { FolderService } from '../files/folder-service.js';
import { verifyPassword } from '../auth/password.js';
import { safeContentType } from '../downloads/range.js';

/**
 * RFC 4918 WebDAV Class 1 Endpoint (/webdav/*).
 *
 * Allows mounting CloudNest directly as a network drive in Windows Explorer,
 * macOS Finder, Linux GNOME Files/Nautilus, Cyberduck, or rclone.
 *
 * Authenticated via HTTP Basic Auth against the CloudNest admin account
 * (passwords verified with the same Argon2id/scrypt verifier as web login).
 * Streams files transparently through DownloadService (including automatic
 * AES-256-GCM chunk decryption).
 */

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

export function webdavRouter(deps: {
  db: Database.Database;
  downloads: DownloadService;
  folders: FolderService;
}): Router {
  const router = Router();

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
    if (!admin || admin.username !== creds.username) {
      res.set('WWW-Authenticate', 'Basic realm="CloudNest WebDAV", charset="UTF-8"');
      res.status(401).send('Invalid credentials');
      return false;
    }
    const ok = await verifyPassword(creds.password, admin.password_hash);
    if (!ok) {
      res.set('WWW-Authenticate', 'Basic realm="CloudNest WebDAV", charset="UTF-8"');
      res.status(401).send('Invalid credentials');
      return false;
    }
    return true;
  }

  function decodeSegments(reqPath: string): string[] {
    const trimmed = reqPath.replace(/^\/+|\/+$/g, '');
    if (!trimmed) return [];
    return trimmed
      .split('/')
      .filter(Boolean)
      .map((s) => decodeURIComponent(s));
  }

  function resolvePath(segments: string[]): {
    kind: 'root' | 'folder' | 'file' | 'missing';
    folder?: FolderRow;
    file?: FileRow;
    parentFolderId: string | null;
    leafName?: string;
  } {
    if (segments.length === 0) {
      return { kind: 'root', parentFolderId: null };
    }
    let currentFolderId: string | null = null;
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i]!;
      const isLast = i === segments.length - 1;
      const folder = (
        currentFolderId === null
          ? deps.db
              .prepare('SELECT id, name, parent_id, updated_at FROM folders WHERE parent_id IS NULL AND name = ? LIMIT 1')
              .get(seg)
          : deps.db
              .prepare('SELECT id, name, parent_id, updated_at FROM folders WHERE parent_id = ? AND name = ? LIMIT 1')
              .get(currentFolderId, seg)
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
                  "SELECT id, original_name, size_bytes, mime_type, COALESCE(completed_at, created_at) AS updated_at, parent_id AS folder_id FROM files WHERE parent_id IS NULL AND original_name = ? AND state = 'completed' AND trashed_at IS NULL LIMIT 1",
                )
                .get(seg)
            : deps.db
                .prepare(
                  "SELECT id, original_name, size_bytes, mime_type, COALESCE(completed_at, created_at) AS updated_at, parent_id AS folder_id FROM files WHERE parent_id = ? AND original_name = ? AND state = 'completed' AND trashed_at IS NULL LIMIT 1",
                )
                .get(currentFolderId, seg)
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

  router.all(/^\/webdav(\/.*)?$/, async (req, res) => {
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

    let segments: string[];
    try {
      segments = decodeSegments(subPath);
    } catch {
      res.status(400).send('Invalid path encoding');
      return;
    }

    const resolved = resolvePath(segments);

    if (method === 'PROPFIND') {
      const depth = String(req.headers.depth ?? '1').trim();
      const baseHref = `/webdav/${segments.map(encodeHrefSegment).join('/')}${segments.length > 0 ? '/' : ''}`;

      if (resolved.kind === 'missing') {
        res.status(404).send('Not Found');
        return;
      }

      const items: string[] = [];
      if (resolved.kind === 'file' && resolved.file) {
        const fileHref = `/webdav/${segments.map(encodeHrefSegment).join('/')}`;
        items.push(renderFileResponse(fileHref, resolved.file));
      } else {
        const folderId = resolved.kind === 'folder' ? resolved.folder!.id : null;
        const folderName = resolved.kind === 'folder' ? resolved.folder!.name : 'CloudNest';
        const updatedAt = resolved.kind === 'folder' ? resolved.folder!.updated_at : new Date().toISOString();
        items.push(renderCollectionResponse(baseHref, folderName, updatedAt));

        if (depth !== '0') {
          const childFolders = (
            folderId === null
              ? deps.db.prepare('SELECT id, name, parent_id, updated_at FROM folders WHERE parent_id IS NULL ORDER BY name ASC').all()
              : deps.db.prepare('SELECT id, name, parent_id, updated_at FROM folders WHERE parent_id = ? ORDER BY name ASC').all(folderId)
          ) as FolderRow[];

          for (const f of childFolders) {
            items.push(renderCollectionResponse(`${baseHref}${encodeHrefSegment(f.name)}/`, f.name, f.updated_at));
          }

          const childFiles = (
            folderId === null
              ? deps.db
                  .prepare(
                    "SELECT id, original_name, size_bytes, mime_type, COALESCE(completed_at, created_at) AS updated_at, parent_id AS folder_id FROM files WHERE parent_id IS NULL AND state = 'completed' AND trashed_at IS NULL ORDER BY original_name ASC",
                  )
                  .all()
              : deps.db
                  .prepare(
                    "SELECT id, original_name, size_bytes, mime_type, COALESCE(completed_at, created_at) AS updated_at, parent_id AS folder_id FROM files WHERE parent_id = ? AND state = 'completed' AND trashed_at IS NULL ORDER BY original_name ASC",
                  )
                  .all(folderId)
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
      res.set('Content-Type', safeContentType(file.mime_type));
      res.set('Content-Length', String(file.size_bytes));
      res.set('Last-Modified', httpDate(file.updated_at));
      res.set('Cache-Control', 'private, no-store');
      if (method === 'HEAD') {
        res.status(200).end();
        return;
      }
      try {
        const prepared = deps.downloads.prepare(file.id, null, true);
        res.status(200);
        const controller = new AbortController();
        req.on('aborted', () => controller.abort());
        req.on('close', () => {
          if (!res.writableEnded) controller.abort();
        });
        for await (const chunk of deps.downloads.stream(prepared, controller.signal)) {
          if (controller.signal.aborted) break;
          if (!res.write(chunk)) {
            await new Promise<void>((resolve) => res.once('drain', () => resolve()));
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
        deps.folders.create('usr_admin', resolved.parentFolderId, resolved.leafName, 'personal');
        res.status(201).end();
      } catch {
        res.status(409).send('Could not create folder');
      }
      return;
    }

    if (method === 'DELETE') {
      if (resolved.kind === 'file' && resolved.file) {
        const now = new Date().toISOString();
        deps.db.prepare('UPDATE files SET trashed_at = ? WHERE id = ?').run(now, resolved.file.id);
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
