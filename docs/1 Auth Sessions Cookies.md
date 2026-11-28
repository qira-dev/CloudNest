### 1. Auth, Sessions, Cookies, CSRF & Role Checks

* **Severity:** P1 (High)
* **Exact location:** `server/src/users/user-service.ts:189` (called by `POST /api/auth/accept-invite` at `server/src/routes/auth.ts:305`)
* **Exact bug/hole & concrete exploit or failure path:** `claimToken()` deletes only the single claimed token (`this.q.deleteToken.run(tokenRow.token_hash)`) and never calls `deleteTokensForUser(user.id)`. If an admin issued multiple invite or password-reset links for the same account, claiming the newest link leaves all previously issued links valid until expiry—anyone holding an earlier link can later overwrite the user's password and take over the account. Additionally, line 185 returns `409 user_disabled` for disabled accounts vs. `400 token_invalid` for unknown tokens, leaking account status.
* **Exact fix required:** Inside the transaction at `server/src/users/user-service.ts:188–199`, replace `this.q.deleteToken.run(tokenRow.token_hash)` with `this.q.deleteTokensForUser.run(user.id)` (already prepared in `users-queries.ts`). Return the same `400 token_invalid` when `user.status === 'disabled'` instead of `409 user_disabled`.
* **Severity:** P2 (Medium)
* **Exact location:** `server/src/app.ts:173–197`
* **Exact bug/hole & concrete exploit or failure path:** `trust proxy` is toggled to `1` only when `tunnel.status().enabled` is true (`tunnelActive()`), and `cookie.secure` is set to `'auto'`. When CloudNest is deployed behind a user-managed reverse proxy (nginx/Caddy/Traefik) with a custom domain (explicitly supported via `verify-domain`), `tunnelActive()` is `false`, so `trust proxy` stays `false`: (1) `req.protocol` is always `'http'`, so `cloudnest.sid` is never marked `Secure` over HTTPS; (2) `req.ip` is always `127.0.0.1`, collapsing all visitors into one shared rate-limit bucket so a single client can lock out all users from login/shares. Conversely, when `tunnelActive()` is `true`, `server/src/middleware/limiter-key.ts:32–36` blindly trusts any client-supplied `cf-connecting-ip` header up to 64 chars without verifying the hop, allowing any local caller or misrouted proxy request to rotate fake header values and bypass all rate limiters.
* **Exact fix required:** Add an explicit `TRUST_PROXY` / reverse-proxy setting (default loopback-only) independent of `tunnelActive()`, validate `cf-connecting-ip` as a real IPv4/IPv6 literal (`net.isIP(cf) !== 0`) before keying on it, and force `cookie.secure = true` whenever `domain.publicBaseUrl` starts with `https://` or `tunnelActive()` is true.
* **Severity:** P2 (Medium)
* **Exact location:** `server/src/routes/auth.ts:161` and `server/src/routes/auth.ts:260`
* **Exact bug/hole & concrete exploit or failure path:** Neither `POST /api/auth/change-password` nor `POST /api/auth/change-username` has rate limiting, despite both invoking `verifyPassword()` on `currentPassword`. A hijacked session cookie allows unlimited online brute-forcing of `currentPassword` (to permanently take over the account or rename the root admin) and allows unbounded CPU exhaustion via repeated password-hash verification.
* **Exact fix required:** Apply a dedicated rate limiter (e.g., 10 requests per 15 minutes keyed by `principal.id` + limiter key) to both `POST /api/auth/change-password` and `POST /api/auth/change-username`.
* **Severity:** P2 (Medium)
* **Exact location:** `server/src/routes/auth.ts:70–97`
* **Exact bug/hole & concrete exploit or failure path:** Username/account-existence timing oracle. When `username.toLowerCase()` does not match `admin.username` and `queries.getUserByEmail(...)` returns `undefined` or a non-active user, short-circuit evaluation at lines 94–97 skips `verifyPassword()`. Because password hashing takes tens to hundreds of milliseconds while SQLite lookup takes <1 ms, an unauthenticated caller can enumerate valid admin usernames and active member emails by response latency.
* **Exact fix required:** Always execute `verifyPassword(password, DUMMY_PASSWORD_HASH)` on the non-matching / inactive-user branch before returning `401` so valid and invalid identifiers take equivalent time.
* **Severity:** P2 (Medium)
* **Exact location:** `server/src/tunnel/tunnel-service.ts:630` and `server/src/tunnel/tunnel-service.ts:124–126` (mounted at `server/src/app.ts:153`)
* **Exact bug/hole & concrete exploit or failure path:** `if (host !== '' && ...)` skips Host validation completely when an HTTP/1.0 request omits the `Host` header. Additionally, `hostnameFromHostHeader()` uses `hostHeader.split(':')[0]`, which mangles bracketed IPv6 literals like `[::1]:8787` into `[`, falsely rejecting legitimate IPv6 loopback requests with `421`. And `isStateChangingMethod()` at line 661 omits WebDAV mutation methods (`MKCOL`), skipping `Origin` checks for those requests.
* **Exact fix required:** Reject empty `Host` headers with `400`/`421` (`if (host === '' || ...)`), parse hostnames via `new URL('http://' + hostHeader).hostname` to handle IPv6 literals properly, and include `MKCOL` (and any future WebDAV write methods) in `isStateChangingMethod()`.
* **Severity:** P3 (Low)
* **Exact location:** `server/src/routes/auth.ts:200`, `server/src/routes/auth.ts:156`, `server/src/app.ts:445`
* **Exact bug/hole & concrete exploit or failure path:** Three minor logic bugs: (1) Root admin password change calls `queries.deleteAllSessions()` at `auth.ts:200`, forcibly logging out every active member/other admin on the instance; (2) `logout` at `auth.ts:156` calls `res.clearCookie('cloudnest.sid', { path: '/' })` without matching `httpOnly: true, sameSite: 'lax', secure` attributes; (3) Central error handler at `app.ts:445` uses `message.includes('csrf')` instead of `err === csrf.invalidCsrfTokenError`, which can misclassify unrelated errors containing `"csrf"` as HTTP `403`.
* **Exact fix required:** Delete only root-admin sessions (`session_json LIKE '%"adminId":1%'`) on root admin password change, pass matching cookie options to `res.clearCookie()`, and check `err === csrf.invalidCsrfTokenError` in `app.ts:445`.

---

### 2. Zero-Trust AES-256-GCM Chunk Encryption & Recovery Kit

* **Severity:** P1 (High)
* **Exact location:** `server/src/maintenance/kit-export.ts:117–121` (exposed at `server/src/routes/maintenance.ts:250`)
* **Exact bug/hole & concrete exploit or failure path:** `unwrapRecoveryKit()` passes caller-supplied `k.kdf.N`, `k.kdf.r`, and `k.kdf.p` directly into synchronous `crypto.scryptSync()` with zero bounds or type validation. Because `p` scales CPU work linearly without increasing peak RAM (bypassing Node's default 32 MiB `maxmem` cap), submitting a kit JSON with `N: 16384, r: 8, p: 100000` to `POST /api/maintenance/recovery-kit/verify` blocks the single-threaded Node.js event loop for minutes/hours, causing a complete server DoS. Also lines 108–111 call `Buffer.from(k.kdf.saltB64, 'base64')` without verifying those fields are strings.
* **Exact fix required:** Strictly validate `typeof` for all Base64 string fields, enforce integer bounds on `N` (power of 2 in `[16384, 131072]`), `r` (`[8, 16]`), `p` (`[1, 4]`), and `maxmem`, and switch both `exportRecoveryKit()` and `unwrapRecoveryKit()` to asynchronous `crypto.scrypt` (promisified) so KDF execution runs on the libuv threadpool instead of blocking the event loop.
* **Severity:** P1 (High)
* **Exact location:** `server/src/routes/maintenance.ts:234–248`
* **Exact bug/hole & concrete exploit or failure path:** `POST /api/maintenance/recovery-kit/export` allows any authenticated admin session (including non-root `users`-table admins) to export the instance's 32-byte master key wrapped in a caller-chosen passphrase without re-verifying `currentPassword`. A single stolen admin session cookie + CSRF token immediately exfiltrates the master key that decrypts every user's chunks and every provider credential.
* **Exact fix required:** Require `currentPassword` in the request body and verify it against the authenticated principal's stored password hash before calling `exportRecoveryKit()`, and restrict export to the root admin (`principal.kind === 'admin'`) unless multi-admin key custody is explicitly desired.
* **Severity:** P2 (Medium)
* **Exact location:** `server/src/providers/encryption.ts:63–65` and `server/src/providers/encryption.ts:98–100`
* **Exact bug/hole & concrete exploit or failure path:** (1) In `CredentialKey.loadOrCreate()`, the `EEXIST` race-condition handler at line 65 executes `new CredentialKey(fs.readFileSync(keyPath), keyPath)` without re-running `lstatSync(keyPath).isFile()` and without checking `key.length === KEY_BYTES`. If a concurrent process just created the file with `openSync('wx')` and has not yet completed `writeFileSync`, the racing caller reads 0 or partial bytes and returns an invalid `CredentialKey`; if swapped with a symlink in the TOCTOU window, it follows the symlink. (2) In `decrypt()` (lines 98–100), neither `blob.nonce.length === NONCE_BYTES` nor `blob.authTag.length === TAG_BYTES` is validated, and `createDecipheriv` omits `{ authTagLength: TAG_BYTES }`. In Node.js, omitting `authTagLength` allows truncated GCM tags down to 4 bytes if tampered in storage.
* **Exact fix required:** On `EEXIST`, write the new key to a temp file in `dataDir` and atomically link/rename it (or re-verify `lstatSync().isFile()` and `key.length === KEY_BYTES` before returning). In `decrypt()`, enforce `blob.nonce.length === NONCE_BYTES` and `blob.authTag.length === TAG_BYTES`, and pass `{ authTagLength: TAG_BYTES }` to `crypto.createDecipheriv()`.
* **Severity:** P2 (Medium)
* **Exact location:** `server/src/maintenance/kit-export.ts:33, 64, 125`
* **Exact bug/hole & concrete exploit or failure path:** `SCRYPT_N = 16384` ($2^{14}$, 16 MiB) is weak for offline cracking of an exported master-key recovery file if the kit JSON is leaked. Furthermore, GCM AAD is a static string `'cloudnest-recovery-kit:v1'` that does not authenticate `kdf` parameters or `keyFingerprint`, allowing an attacker to tamper with kit metadata fields without failing GCM verification.
* **Exact fix required:** Raise `SCRYPT_N` to at least `65536` ($2^{16}$, 64 MiB, `maxmem: 128 * 1024 * 1024`) for new exports (keeping `16384` accepted for v1 unwrap backwards compatibility) and bind `format`, `version`, `kdf` parameters, and `keyFingerprint` into the AAD for v2 kits.
* **Severity:** P3 (Low)
* **Exact location:** `server/src/uploads/chunk-crypto.ts:52–54, 118–128`
* **Exact bug/hole & concrete exploit or failure path:** `decryptChunkEnvelope()` validates `MAGIC` (`0..5`) and `VERSION` (`envelope[6]`) but ignores `FLAGS` (`envelope[7]`) and does not include the 8-byte header prefix (`MAGIC || VERSION || FLAGS`) in GCM AAD, leaving byte 7 malleable without failing authentication. Also `ChunkEncryptTransform` does not check `masterKey.length === 32` and neither `ChunkEncryptTransform` nor `decryptChunkEnvelope()` zeroes the derived 32-byte `key` buffer (`key.fill(0)`) after constructing the cipher/decipher.
* **Exact fix required:** Enforce `if (masterKey.length !== 32) throw new Error(...)`, check `if (envelope[7] !== FLAGS) throw new Error('chunk_envelope_unsupported_flags')`, include `header` in AAD on any v2 envelope format, and zero `key.fill(0)` immediately after `createCipheriv`/`createDecipheriv` in a `finally` block.

---

### 3. WebDAV Endpoint (`server/src/routes/webdav.ts`)

* **Severity:** P0 (Critical)
* **Exact location:** `server/src/routes/webdav.ts:73–95` and `server/src/routes/webdav.ts:193`
* **Exact bug/hole & concrete exploit or failure path:** `webdavRouter` has **zero rate limiting** on HTTP Basic Auth. Because `/webdav/*` verifies against the root admin's `password_hash` (`admin_users WHERE id = 1`), any unauthenticated remote attacker can run unlimited concurrent password-guessing requests against `/webdav/`, completely bypassing `loginLimiter` (10 req / 15 min on `/api/auth/login`), while also saturating CPU with unbounded password hashing. Compounding this: line 84 (`if (!admin || admin.username !== creds.username)`) short-circuits before `verifyPassword()` (username timing oracle), matches username case-sensitively (inconsistent with `auth.ts`), and never calls `recordAudit()` on failed or successful logins.
* **Exact fix required:** Mount `express-rate-limit` (using `makeLimiterKey(tunnelRunning)`, e.g. strict failed-auth limiter with `skipSuccessfulRequests: true`) on `webdavRouter`, perform a dummy `verifyPassword()` on unknown usernames, match `admin.username === creds.username.trim().toLowerCase()`, and record audit events on authentication failures.
* **Severity:** P1 (High)
* **Exact location:** `server/src/routes/webdav.ts:123–149, 239–258, 317, 328`
* **Exact bug/hole & concrete exploit or failure path:** Complete lack of user/tier isolation and unsafe deletion:
1. `resolvePath()` (lines 123–149) and `PROPFIND` (lines 239–258) query `folders` and `files` with **no `user_id` and no `tier` filter**. Every user's files and both `personal` and `business` tiers are flattened into one namespace; name collisions across users or tiers hit `LIMIT 1` nondeterministically, hiding files or causing `GET`/`DELETE` to operate on the wrong user's/tier's file.
2. `MKCOL` (line 317) hardcodes `deps.folders.create('usr_admin', resolved.parentFolderId, resolved.leafName, 'personal')`, creating `personal`/`usr_admin` child folders inside `business` or member-owned parent folders.
3. `DELETE` (line 328) executes raw SQL `UPDATE files SET trashed_at = ? WHERE id = ?`, bypassing `TrashService.trash()`—so active public share links for the trashed file are **never revoked** (`shares.revokeLinksForFile()` is skipped) and remain publicly downloadable.


* **Exact fix required:** Scope WebDAV to a single authenticated principal and tier (e.g., `/webdav/personal/...` and `/webdav/business/...` or authenticated user's own `user_id`), authenticate members as well as admin if multi-user WebDAV is desired, pass the resolved `tier` and `principal.id` to `folders.create()`, and route `DELETE` through `TrashService.trash()` so share links are revoked and trash metadata stays consistent.
* **Severity:** P1 (High)
* **Exact location:** `server/src/routes/webdav.ts:298–300`
* **Exact bug/hole & concrete exploit or failure path:** Unbounded memory-budget and connection leak on client disconnect during backpressure. When `res.write(chunk)` returns `false`, line 299 awaits `new Promise<void>((resolve) => res.once('drain', () => resolve()))`. If the client aborts or closes the TCP socket while the write buffer is full, `'drain'` never fires—only `'close'`/`'error'` fires. The awaited promise hangs indefinitely, keeping the `DownloadService.stream()` generator alive and permanently leaking its `MemoryBudget` chunk reservation until process restart.
* **Exact fix required:** Race `'drain'` against `'close'`, `'error'`, and `controller.signal` abort (removing all listeners in a `finally` block) so the loop exits immediately on disconnect.
* **Severity:** P2 (Medium)
* **Exact location:** `server/src/routes/webdav.ts:36–43, 97–104`
* **Exact bug/hole & concrete exploit or failure path:** (1) `xmlEscape()` escapes `& < > " '` but does not strip XML 1.0 illegal control characters (`\x00–\x08`, `\x0B`, `\x0C`, `\x0E–\x1F`). Any file or folder name containing such a byte produces malformed XML in `PROPFIND`, breaking WebDAV directory listings in strict clients (Finder, Windows Explorer, rclone). (2) `decodeSegments()` decodes `%2F` into `/` and accepts `.` / `..` / `\0` segments; on `MKCOL`, a segment like `foo%2Fbar` or `..` is passed directly as `leafName` into `folders.create()`, creating unresolvable/ambiguous WebDAV paths.
* **Exact fix required:** Strip illegal XML 1.0 control characters (`[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]`) in `xmlEscape()`. In `decodeSegments()`, reject any decoded segment that is `.`, `..`, empty, or contains `/`, `\`, or `\0` with HTTP `400`.
* **Severity:** P2 (Medium)
* **Exact location:** `server/src/routes/webdav.ts:280–289`
* **Exact bug/hole & concrete exploit or failure path:** (1) `GET` ignores the `Range` header completely and always calls `deps.downloads.prepare(file.id, null, true)` with `200 OK`, omitting `Accept-Ranges: bytes`—breaking resumable downloads, media seeking, and causing OS WebDAV clients to re-download entire files on range probes. (2) `GET` serves `safeContentType(file.mime_type)` (which permits `text/html` and `image/svg+xml`) inline on the app's own origin without `X-Content-Type-Options: nosniff` or `Content-Security-Policy: sandbox`.
* **Exact fix required:** Support `Range` requests via `parseSingleRange()` (returning `206`/`416` and `Accept-Ranges: bytes` on `GET`/`HEAD`), set `X-Content-Type-Options: nosniff`, and set `Content-Security-Policy: sandbox` (or force `Content-Disposition: attachment` for browser-executable MIME types).

---

### 4. Public Share Links (`shares.ts`, `public-shares.ts`, `share-service.ts`, `unlock-gate.ts`)

* **Severity:** P1 (High)
* **Exact location:** `server/src/shares/share-service.ts:257–281` and `server/src/routes/shares.ts:376–427`
* **Exact bug/hole & concrete exploit or failure path:** Download-limit bypass via reusable 15-minute session tokens. `consumeDownloadStart()` increments `download_count` once and mints a `sessionToken` valid for 15 minutes (`SESSION_TTL_MS`). However, `authorizeSession()` never consumes or single-uses the session token and never binds it to a single download—so a share link configured with `downloadLimit = 1` allows a recipient (or anyone they forward `/s/d/<sessionToken>` to) to download the entire file up to 60 times per IP (and unlimited times across IPs) during the 15-minute window.
* **Exact fix required:** Either mark a non-Range full download session as consumed upon first `200 OK` completion (or track a small per-session byte/request cap for Range resumes, e.g., binding `sessionToken` to the client's `HttpOnly` session/cookie or capping total bytes streamed per session to `file.sizeBytes * 2`).
* **Severity:** P1 (High)
* **Exact location:** `server/src/routes/shares.ts:388–393` (and `HEAD` at `server/src/routes/shares.ts:436`)
* **Exact bug/hole & concrete exploit or failure path:** `GET /s/d/:sessionToken?inline=1` sets `Content-Disposition: inline` and sets `Content-Type` directly to unsanitized `file.mimeType ?? 'application/octet-stream'` (bypassing `safeContentType()`), without setting `Content-Security-Policy: sandbox`. Any shared `text/html`, `image/svg+xml`, or `application/xhtml+xml` file renders inline on the exact same origin as the CloudNest admin UI (inheriting `style-src 'unsafe-inline'` and `frame-ancestors 'self'`).
* **Exact fix required:** Always sanitize `Content-Type` with `safeContentType(file.mimeType)`, allow `?inline=1` only for a strict allowlist of safe preview MIME types (`image/png`, `image/jpeg`, `image/webp`, `image/gif`, `application/pdf`, `video/*`, `audio/*`, `text/plain`), force `attachment` for `text/html` / `image/svg+xml` / XML types, and add `Content-Security-Policy: sandbox` on `/s/d/:sessionToken` responses.
* **Severity:** P1 (High)
* **Exact location:** `server/src/routes/shares.ts:410`
* **Exact bug/hole & concrete exploit or failure path:** Same hanging `'drain'` promise bug as `webdav.ts:299`: `if (!res.write(chunk)) await new Promise<void>((resolve) => res.once('drain', () => resolve()));`. If a public share downloader disconnects while backpressured (easily triggered remotely by opening a stream and stopping TCP reads, then closing), `'drain'` never fires and the `DownloadService.stream()` generator hangs permanently, exhausting the global 128 MiB `MemoryBudget` and DoS-ing all downloads server-wide.
* **Exact fix required:** Race `'drain'` against `'close'`, `'error'`, and `controller.signal` abort, cleaning up listeners in `finally`.
* **Severity:** P2 (Medium)
* **Exact location:** `server/src/shares/share-service.ts:112–154`
* **Exact bug/hole & concrete exploit or failure path:** `createWithPassword()` omits two validations that `create()` performs: (1) it never validates `input.expiresAt` with `Date.parse()`, so an unparseable string (e.g., `"invalid"`) is stored in `expires_at`, causing `Date.parse(link.expires_at) <= Date.now()` to evaluate `NaN <= now` (`false`)—**silently creating a non-expiring link**; (2) it never checks `input.fileIds.length === 0`, allowing creation of empty orphan share links hidden from `listLinks()`.
* **Exact fix required:** Share a single validation helper between `create()` and `createWithPassword()` that validates `fileIds.length > 0`, `Number.isFinite(Date.parse(input.expiresAt))`, and `downloadLimit`.
* **Severity:** P2 (Medium)
* **Exact location:** `server/src/shares/share-service.ts:62, 125, 193, 219`
* **Exact bug/hole & concrete exploit or failure path:** `create()`, `createWithPassword()`, `publicView()`, and `consumeDownloadStart()` check `f.state = 'completed'` but **never check `f.trashed_at IS NULL**`. Users can create share links for trashed files, and any file trashed without calling `revokeLinksForFile()` (such as via WebDAV `DELETE`) remains publicly listed and downloadable.
* **Exact fix required:** Add `AND trashed_at IS NULL` to all file queries in `ShareService` (`create`, `createWithPassword`, `publicView`, `consumeDownloadStart`) and in `downloads.getFile()` for shared streams.
* **Severity:** P2 (Medium)
* **Exact location:** `server/src/routes/shares.ts:333–368` (shadowed by `server/src/app.ts:302`)
* **Exact bug/hole & concrete exploit or failure path:** `publicSharesRouter` in `shares.ts` still contains the legacy, **unprotected** `POST /api/public/shares/:token/files/:fileId/download-session` handler that issues download sessions without checking an unlock grant. It is only prevented from executing because `gatedPublicSharesRouter` is mounted immediately before it in `app.ts:302`. Any route reordering or test/deployment mounting `publicSharesRouter` alone immediately re-exposes the full password-bypass vulnerability.
* **Exact fix required:** Remove the shadowed `/unlock` and `/download-session` handlers from `publicSharesRouter` in `shares.ts` (or consolidate the gate check directly inside `ShareService` / `publicSharesRouter`).
* **Severity:** P3 (Low)
* **Exact location:** `server/src/routes/shares.ts:430–442`, `server/src/shares/share-service.ts:160–170, 315–334`
* **Exact bug/hole & concrete exploit or failure path:** (1) `HEAD /s/d/:sessionToken` ignores `Range` headers and always returns `200 OK` with full `Content-Length`, inconsistent with `GET` (`206`/`416`). (2) `resolve()` returns `404 share_not_found` for unknown tokens vs. `410 share_revoked` / `410 share_expired` for revoked/expired tokens, contradicting the comment at `shares.ts:326` and disclosing link existence/lifecycle state. (3) `update()` lets an admin extend `expiresAt` on an already-`'expired'` link without resetting `state` back to `'active'`, leaving the extended link permanently broken with `410 share_expired`.
* **Exact fix required:** Parse `Range` in `HEAD /s/d/:sessionToken`, return a uniform `404 share_not_found` for unknown/expired/revoked tokens if indistinguishability is desired, and in `update()` reset `state = 'active'` when extending `expiresAt` into the future on a link whose `state === 'expired'`.

---

### 5. Custom Domain Verification (`POST /api/settings/verify-domain` in `server/src/routes/settings.ts`)

* **Severity:** P0 (Critical)
* **Exact location:** `server/src/routes/settings.ts:64–141`
* **Exact bug/hole & concrete exploit or failure path:** Unrestricted Server-Side Request Forgery (SSRF) + internal port/latency oracle + self-loopback verification bypass:
1. Lines 70–83 validate only `parsed.protocol === 'https:' || parsed.protocol === 'http:'`, with **zero hostname, IP, or DNS validation**. Any admin (or hijacked admin session) can force the server to issue HTTP GET requests to `127.0.0.1:<any-port>`, `[::1]`, RFC 1918 LAN hosts (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`), link-local/cloud metadata (`169.254.169.254`, `fd00::/8`), or internal Docker/Kubernetes services.
2. Lines 94–140 return exact `httpStatus`, exact `latencyMs`, and distinct error codes (`unreachable` vs. 6s `TimeoutError` vs. `not_cloudnest` with HTTP status), acting as a full internal port scanner and HTTP service fingerprinter.
3. Supplying `[http://127.0.0.1](http://127.0.0.1):<deps.port>` (CloudNest's own loopback port) reaches `/api/health`, receives `200 OK` with the matching `x-cloudnest-instance` header, and returns `{ verified: true }`.
4. `parsed.pathname` is preserved at line 82, allowing arbitrary path prefixes before `/api/health`.


* **Exact fix required:** Reject IP literals, `localhost`, `.local`, `.internal`, and non-root paths (`parsed.pathname !== '/' && parsed.pathname !== ''`); require `https:` (or explicitly disallow loopback/private); resolve DNS via `dns.lookup(..., { all: true })` and reject any host where **any** resolved IPv4/IPv6 address falls in loopback (`127.0.0.0/8`, `::1`), private (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `fc00::/7`), link-local (`169.254.0.0/16`, `fe80::/10`), CGNAT (`100.64.0.0/10`), multicast, or unspecified (`0.0.0.0/8`, `::`) ranges—and pin the validated IP using a custom undici `Agent`/`lookup` so DNS rebinding cannot bypass the check. Return generic failure responses without leaking raw internal `httpStatus` or precise `latencyMs` on non-CloudNest targets.
* **Severity:** P1 (High)
* **Exact location:** `server/src/routes/settings.ts:64, 86–109`
* **Exact bug/hole & concrete exploit or failure path:** No rate limiting + unbounded response-body buffering (OOM / gzip-bomb DoS) + uncancelled redirect/error response bodies:
1. `POST /api/settings/verify-domain` has no `express-rate-limit` middleware, allowing unlimited concurrent 6-second outbound probes (`AbortSignal.timeout(6000)`) against tarpit endpoints to exhaust sockets.
2. At line 106, `await probe.json()` reads the entire HTTP response body into memory with no size limit and with automatic `gzip`/`br`/`deflate` decompression enabled in Node's `fetch`. Pointing `verify-domain` at a hostile endpoint returning `200 OK` with a multi-hundred-MB stream or gzip bomb crashes the Node.js process with OOM.
3. When `probe.status !== 200` (including 3xx from `redirect: 'manual'`), `probe.body?.cancel()` is never called, leaking underlying undici connections until GC.


* **Exact fix required:** Apply a strict rate limiter (e.g., 10 requests / 15 min) to `POST /api/settings/verify-domain`, read `probe.body` incrementally with a hard byte cap (e.g., 4 KiB max—`/api/health` is tiny JSON) aborting immediately if exceeded, send `Accept-Encoding: identity`, and always call `await probe.body?.cancel()` in non-200 branches and `finally`.




### 1. Upload/Download Pipeline & Chunk Math

* **Severity:** P1 (High)
* **Exact location:** `server/src/routes/uploads.ts:487–495`
* **Exact bug, race condition, or logic gap:** `POST /api/uploads/:jobId/chunks/:chunkIndex/begin` calls `deps.uploads.beginAttempt(...)` (line 487)—inserting a live `upload_attempts` row in state `'uploading'` and flipping `upload_chunk_allocations.state` to `'uploading'`—**before** checking `if (accountRow.provider !== 's3' || deps.settings.get('security.encryptChunks') === true)` at line 492. When returning `{ mode: 'proxy' }`, the attempt and allocation are never rolled back; the client then sends `PUT /api/uploads/:jobId/chunks/:chunkIndex`, which calls `beginAttempt()` a second time (line 167), permanently leaking an orphaned `'uploading'` row in `upload_attempts` for every single proxy or encrypted chunk upload until server restart. If the client abandons before sending the `PUT`, the allocation stays stuck in `'uploading'`, permanently occupying one of the account's `MAX_PER_ACCOUNT_INFLIGHT` slots.
* **Exact fix required:** Move the `if (accountRow.provider !== 's3' || deps.settings.get('security.encryptChunks') === true)` check above `deps.uploads.beginAttempt(...)` so `{ mode: 'proxy' }` returns without creating an attempt row or mutating allocation state.
* **Severity:** P1 (High)
* **Exact location:** `server/src/routes/uploads.ts:191–198`, `server/src/providers/onedrive-files.ts:24, 319`, `server/src/providers/dropbox-files.ts:20, 176`
* **Exact bug, race condition, or logic gap:** When `security.encryptChunks === true`, `outboundSize = allocation.size_bytes + CHUNK_ENVELOPE_OVERHEAD` adds 36 bytes. For a 64 MiB chunk (`67,108,864` bytes), `outboundSize` is `67,108,900` bytes, which exceeds `SINGLE_REQUEST_MAX_BYTES` (`64 * 1024 * 1024`) in both `onedrive-files.ts:319` and `dropbox-files.ts:176`. Every 64 MiB encrypted chunk routed to OneDrive or Dropbox unconditionally fails with HTTP `413`. Additionally, `plan()`, `upload_chunk_allocations.size_bytes`, `s3QuotaOverrides()`, and `reconcileUploadedPendingQuota()` account only for plaintext `size_bytes`, causing 36 bytes/chunk of quota-accounting drift on encrypted uploads.
* **Exact fix required:** Increase `SINGLE_REQUEST_MAX_BYTES` in `onedrive-files.ts` and `dropbox-files.ts` to at least `64 * 1024 * 1024 + CHUNK_ENVELOPE_OVERHEAD` (Dropbox single-PUT ceiling is 150 MB; OneDrive uses upload sessions above 4 MiB), and include `CHUNK_ENVELOPE_OVERHEAD` in reservation/capacity math when `security.encryptChunks` is enabled.
* **Severity:** P1 (High)
* **Exact location:** `server/src/uploads/upload-service.ts:366–414`
* **Exact bug, race condition, or logic gap:** Pool-capacity TOCTOU race in `plan()`. `capacityInputs()`, `preflight()`, and `allocateChunks()` (lines 366–395) execute **outside** `this.db.transaction()` (line 414). Two concurrent `POST /api/uploads/plan` calls read the same `listAllActiveAllocations` snapshot before either transaction writes its `upload_chunk_allocations` rows, allowing both plans to pass preflight against the same free bytes and overcommit provider accounts past quota and `reserve_bytes`.
* **Exact fix required:** Move `capacityInputs()`, `preflight()`, `allocateChunks()`, and the idempotency lookup inside the `this.db.transaction()` (using `db.transaction(...).immediate()` so concurrent writers serialize before reading active allocations).
* **Severity:** P1 (High)
* **Exact location:** `server/src/routes/downloads.ts:142`
* **Exact bug, race condition, or logic gap:** Backpressure disconnect hang/leak. When `res.write(chunk)` returns `false`, `await new Promise<void>((resolve) => res.once('drain', () => resolve()))` never resolves if the client aborts or closes the socket while backpressured (`'close'`/`'error'` fire instead of `'drain'`). The `DownloadService.stream()` generator stays suspended forever, permanently leaking its `MemoryBudget` chunk reservation and `activeStreams` entry.
* **Exact fix required:** Race `'drain'` against `res.once('close', ...)`, `res.once('error', ...)`, and `controller.signal` abort, cleaning up all listeners in a `finally` block.
* **Severity:** P2 (Medium)
* **Exact location:** `server/src/uploads/upload-service.ts:669–700, 1040–1082`
* **Exact bug, race condition, or logic gap:** Two partial-upload cleanup & cancellation bugs:
1. `cancel()` (line 1057) skips `if (attempt.state === 'committed' || attempt.state === 'cleaned') continue;`. Cancelling a partially uploaded multi-chunk file leaves all already-committed remote objects, `file_chunks`, `chunk_placements`, and the `files` row (stuck in `state = 'uploading'`) orphaned forever—permanently consuming both remote provider storage and the user's `allowance_bytes` (`WHERE state <> 'deleted'`).
2. `commitChunk()` (lines 669–700) does not recheck `job.state === 'cancelled'` inside its transaction. An in-flight chunk PUT that finishes after `cancel()` commits a placement onto a cancelled job—and if it is the final chunk, transitions the cancelled job and file to `'completed'`.


* **Exact fix required:** Inside `commitChunk()`'s transaction, reject if `job.state === 'cancelled'` (recording the remote object as `cleanup_pending` instead of committing). In `cancel()`, enqueue deletion/cleanup for already-committed placements of the incomplete file and mark the `files` row `'deleted'`/`'deletion_pending'` so neither remote storage nor user allowance leaks.
* **Severity:** P2 (Medium)
* **Exact location:** `server/src/routes/uploads.ts:95, 294, 454`
* **Exact bug, race condition, or logic gap:** `chunkLimiter`, `planLimiter`, and `directLimiter` omit `keyGenerator: makeLimiterKey(tunnelRunning)`. Behind a Cloudflare Tunnel, all visitors share `127.0.0.1` and contend on a single rate-limit bucket, allowing one active uploader to throttle every other user.
* **Exact fix required:** Pass `tunnelRunning` into `rawChunkRouter` and `uploadsRouter` and configure `keyGenerator: makeLimiterKey(deps.tunnelRunning)` on all three limiters.
* **Severity:** P2 (Medium)
* **Exact location:** `server/src/routes/downloads.ts:43–45, 82`
* **Exact bug, race condition, or logic gap:** `GET /api/files/:fileId/download?inline=1` serves `safeContentType(mimeType)` (which permits `text/html` and `image/svg+xml`) with `Content-Disposition: inline` on the CloudNest app origin without `Content-Security-Policy: sandbox`.
* **Exact fix required:** Allow `inline` only for a safe preview MIME allowlist (images excluding SVG, PDF, video, audio, `text/plain`), force `attachment` for HTML/SVG/XML, and set `Content-Security-Policy: sandbox` on inline file responses.

---

### 2. All 6 Provider Adapters & `auth-refresh.ts`

* **Severity:** P1 (High)
* **Exact location:** `server/src/providers/mega-files.ts:94–125, 166–200, 254, 289`
* **Exact bug, race condition, or logic gap:** Four concrete MEGA adapter failures:
1. **2FA broken on all file operations:** `mega-files.ts:110` and `mega-files.ts:289` never pass `secondFactorCode` (and 2FA codes are never persisted), so any 2FA-enabled MEGA account connects via `mega.ts` and then fails on every upload, download, list, and delete.
2. **Abort signal ignored:** `uploadObjectStreamImpl` (line 166) destructures `{ rootId, objectKey, readable, sizeBytes }` and completely ignores `params.signal`—client/server cancellation cannot stop an in-flight MEGA upload until the 5-minute timeout expires.
3. **Rubbish Bin quota leak:** `deleteAppObjectImpl` (line 254) calls `target.delete(false)` (`permanent = false`), moving deleted chunks to MEGA's Rubbish Bin where they continue consuming storage quota instead of freeing it.
4. **Timer leak:** `withTimeout()` (line 94, and `mega.ts:39`) never calls `clearTimeout()` when the operation resolves, leaking active timers (up to 300 s each) per chunk.


* **Exact fix required:** Pass `target.delete(true)` for permanent chunk deletion; wire `params.signal` to destroy the `megajs` upload stream and close `Storage`; clear timers in `withTimeout()`'s `finally`; and explicitly reject or document 2FA MEGA accounts at connect time unless session-token persistence is implemented.
* **Severity:** P1 (High)
* **Exact location:** `server/src/providers/auth-refresh.ts:64`, `server/src/providers/google-drive-files.ts:18`, `server/src/providers/onedrive-files.ts:44`, `server/src/providers/dropbox-files.ts:56` (and `dropbox.ts:34`)
* **Exact bug, race condition, or logic gap:**
1. `auth-refresh.ts:64` skips refresh when `exp === undefined` and provides no reactive refresh on `401` if a token is revoked early.
2. Every file-primitive module (`google-drive-files.ts:18`, `onedrive-files.ts:44`, `dropbox-files.ts:38`) still embeds its own un-deduplicated `ensureFresh()` that refreshes tokens **without** `inFlightRefreshes` and **never persists** the refreshed/rotated `refreshToken` back to `CredentialsStore`. Any direct adapter call (e.g., `connectAndReadAccount`, `getQuota`, or a long transfer crossing the 60 s mark) can rotate a refresh token and immediately discard it, permanently bricking the account with `needs_reauth`.
3. `dropbox.ts:34` and `dropbox-files.ts:56` never copy `tokenRes.refresh_token` onto the returned bundle if Dropbox rotates it.


* **Exact fix required:** Remove duplicate `ensureFresh()` calls from `*-files.ts` (or route all credential refreshes exclusively through `loadValidAccountBundle()` with a `forceRefresh` flag for reactive 401 retry), and preserve `refreshToken: tokenRes.refresh_token ?? bundle.refreshToken` in Dropbox's refresh handler.
* **Severity:** P1 (High)
* **Exact location:** `server/src/providers/onedrive-files.ts:86–91`
* **Exact bug, race condition, or logic gap:** In `mapGraphError()`, `if (status === 403) return new ProviderError('needs_reauth', 403)` (line 86) is evaluated **before** `if (status === 507 || code === 'quotalimitreached' || code === 'storagelimitreached')` (line 89). When OneDrive/SharePoint returns HTTP `403` with `quotaLimitReached` or `storageLimitReached`, it is misclassified as `needs_reauth`, causing `auth-refresh.ts` / callers to mark a healthy full account as needing re-authentication instead of `provider_no_space` (`markQuotaStale`).
* **Exact fix required:** Move the `quotaLimitReached` / `storageLimitReached` / `status === 507` check above the `status === 403` check in `mapGraphError()`.
* **Severity:** P2 (Medium)
* **Exact location:** `server/src/providers/s3-files.ts:131, 184, 302`
* **Exact bug, race condition, or logic gap:** `s3Fetch()` enforces a hardcoded `options.timeoutMs ?? 30000` (30 s) timeout (line 131), and `uploadObjectStreamImpl` (line 184) does not override `timeoutMs`. Uploading a 64 MiB chunk over any uplink slower than ~2.1 MB/s (~17 Mbps) deterministically aborts at 30 seconds with `504 provider_unavailable`. Conversely, `google-drive-files.ts`, `onedrive-files.ts`, `dropbox-files.ts`, and `pcloud-files.ts` have **no timeout at all** on streaming upload/download `fetch()` calls (e.g., `onedrive-files.ts:238`), allowing hung TCP connections to block workers indefinitely.
* **Exact fix required:** Use a generous transfer timeout (e.g., 5–10 minutes or an inactivity/stall timeout) for `s3-files.ts` `uploadObjectStreamImpl`, and add bounded stall/transfer timeouts to streaming `fetch()` calls in Google Drive, OneDrive, Dropbox, and pCloud adapters.
* **Severity:** P2 (Medium)
* **Exact location:** `server/src/providers/google-drive-files.ts:222, 258`
* **Exact bug, race condition, or logic gap:**
1. At line 222 (resumable upload abort probe `status === 308`), `uploadObjectStreamImpl` throws `Object.assign(new Error(...), { safeCode: 'upload_aborted', ... })` instead of a `ProviderError` instance. In `server/src/routes/uploads.ts:262`, `err instanceof ProviderError` evaluates `false`, skipping ambiguous-upload probing and returning `500 upload_failed` instead of `499 upload_aborted`.
2. `listAppObjectsImpl` (line 258) requests `pageSize=200` once and never follows `nextPageToken`, silently truncating listings for any Google Drive account holding >200 chunks.


* **Exact fix required:** Throw a `ProviderError('upload_aborted', 499)` (with `acknowledgedBytes` attached if needed) at line 222, and loop on `res.nextPageToken` in `listAppObjectsImpl` (including `nextPageToken` in `fields`).
* **Severity:** P2 (Medium)
* **Exact location:** `server/src/providers/pcloud-files.ts:86, 93, 280, 328` (and `pcloud.ts:34, 52, 91`)
* **Exact bug, race condition, or logic gap:**
1. `findAppObjectByKeyImpl` (line 280) calls `listFolderChildren()` on the entire CloudNest folder instead of pCloud's `stat` endpoint, and `pcloudJson()` enforces `if (text.length > 1_000_000) throw` (line 93). Once an account accumulates ~3,000–5,000 chunks, `listfolder` exceeds 1 MB and permanently breaks `findAppObjectByKey`, `listAppObjects`, and `ensureAppRoot`.
2. `downloadObjectStreamImpl` (line 328) fetches `https://${host}${path}` using the API-returned `host` without validating that `host` matches `*.pcloud.com` (the `url.startsWith('https://')` check on line 329 is a no-op).
3. `pcloud-files.ts:86` and `pcloud.ts:34, 52, 91` send the non-expiring `access_token` in URL query strings instead of `Authorization: Bearer`.


* **Exact fix required:** Use pCloud's `stat` endpoint with `path` in `findAppObjectByKeyImpl`, validate `downloadObjectStreamImpl` hosts against `/^[a-z0-9.-]+\.pcloud\.com$/i`, and pass the token via `Authorization: Bearer` header.
* **Severity:** P2 (Medium)
* **Exact location:** `server/src/providers/s3-files.ts:30–39, 248`
* **Exact bug, race condition, or logic gap:** (1) `isBlockedS3Hostname()` blocks only literal IPv4 strings and `localhost`/`::1`, missing IPv6 ULA (`fc00::/7`), link-local (`fe80::/10`), IPv4-mapped IPv6 (`[::ffff:127.0.0.1]`), and DNS-resolved private IPs (DNS rebinding). (2) `listAppObjectsImpl` silently stops at `LIST_MAX_PAGES = 100` (100,000 objects) without flagging truncation.
* **Exact fix required:** Resolve DNS and reject any private/reserved IPv4/IPv6 CIDR (with IP pinning) in `s3EndpointOrigin`/agent lookup, and throw or return a `truncated` indicator if `LIST_MAX_PAGES` is reached while `IsTruncated === 'true'`.

---

### 3. Mirroring, File Versioning & Integrity Scrubber

* **Severity:** P0 (Critical)
* **Exact location:** `server/src/maintenance/scrubber-service.ts:87, 99, 108, 130, 169`
* **Exact bug, race condition, or logic gap:** Scrubber auto-heal is fundamentally inverted against the M0015 mirror schema and can **destroy healthy mirrors and corrupt files**:
1. `MirrorService` creates mirror placements with `is_active = 1, placement_role = 'mirror'`, yet `findHealthyMirror` (line 99) queries `WHERE p.is_active = 0`. It **never** finds active mirror replicas and instead selects **deactivated/superseded** placements from prior re-uploads (potentially holding stale/different bytes or already-deleted remote objects).
2. The main scan query (line 87) does `LEFT JOIN chunk_placements p ON p.chunk_id = c.id AND p.is_active = 1`. Every mirrored chunk returns **two rows** (primary + mirror), double-counting `chunksScanned`. When the primary account is disconnected and the mirror is connected, Row 1 (primary) fails `primaryOk`; if a stale `is_active = 0` row exists, `promotePlacement()` (line 108) runs `UPDATE chunk_placements SET is_active = 0 WHERE chunk_id = ? AND is_active = 1`—**deactivating the live healthy mirror** and promoting the stale row! If no `is_active = 0` row exists, it falsely reports the healthy mirrored chunk as `at_risk`.
3. Line 169 checks `WHERE f.state = 'deleted' AND p.state IN ('stored', 'verified')`—`'stored'` is not a valid value in `chunk_placements.state`'s `CHECK` constraint, while `'uploaded'` (the actual state of most placements) is omitted, severely undercounting orphans.


* **Exact fix required:** Group `runScrub()` by `chunk_id` (fetching all active placements per chunk once): a chunk is healthy if **any** active placement (`is_active = 1`) sits on a `'connected'` account in state `('uploaded', 'verified')`; auto-heal should only deactivate unhealthy active placements (`is_active = 0`) and promote the healthy active mirror's `placement_role` to `'primary'` (never promoting `is_active = 0` rows). Fix line 169 to `p.state IN ('uploaded', 'verified', 'deletion_pending')`.
* **Severity:** P0 (Critical)
* **Exact location:** `server/src/files/version-service.ts:97, 177, 182–195`
* **Exact bug, race condition, or logic gap:** Version snapshots and restores corrupt mirrored files and break chunk verification:
1. `createSnapshot()` (line 97) joins `LEFT JOIN chunk_placements p ON p.chunk_id = c.id AND p.is_active = 1`, emitting **duplicate entries per `chunkIndex**` for mirrored files. On restore (`restoreVersion()`, line 192), the loop deactivates all active placements for `chunkId` on each entry—so the second entry wipes out the first placement it just activated, destroying mirroring.
2. `restoreVersion()` (lines 182–195) restores `files.original_name`, `size_bytes`, `whole_sha256` and flips `chunk_placements.is_active`, **without restoring `file_chunks.sha256`, `file_chunks.size_bytes`, `file_chunks.encryption_alg`, or `files.manifest_hash**`. If any chunk was re-uploaded since the snapshot, the restored placement's bytes no longer match `file_chunks.sha256` / `files.manifest_hash`, causing `DownloadService` to fail with `chunk_hash_mismatch` and mark the file `needs_repair`.
3. `this.createSnapshot(fileId, actor)` at line 177 runs **outside** the `applyRestore` transaction (line 180) and immediately prunes to `MAX_VERSIONS_PER_FILE` (5). Restoring the 5th (oldest) version deletes the target version row before `applyRestore` executes—if `applyRestore` fails, that version is permanently lost.


* **Exact fix required:** Store `activePlacementIds: string[]` (grouped per `chunkId`) plus `manifestHash` in `file_versions`; wrap pre-restore snapshot + restore in a single transaction; restore `file_chunks.sha256`, `size_bytes`, `encryption_alg`, and `files.manifest_hash` alongside the placements; and prune versions only after the restore succeeds (never pruning the version being restored).
* **Severity:** P1 (High)
* **Exact location:** `server/src/mirroring/mirror-service.ts:279–326, 351, 364, 479`
* **Exact bug, race condition, or logic gap:** Three bugs in `MirrorService`:
1. **Silent orphan leak on failed mirror commit:** `mirrorOneChunk()` never updates `upload_attempts.remote_object_id` before `commitTxn()`. In the catch block (line 479), `attempt?.remote_object_id` is **always `null**`, so any failure after `targetAdapter.uploadObjectStream()` (or an ambiguous timeout where the provider stored the object) marks the attempt `'failed'` instead of `'cleanup_pending'`, permanently leaking remote objects.
2. **Error code erased during `process()`:** When a chunk fails, line 322 writes `last_safe_error_code = code`, and line 325 immediately calls `this.updateProgress(jobId, file.id)`, which runs `updateJobProgress` with `last_safe_error_code: null` (line 351)—erasing the error code on every chunk.
3. **No concurrent `process(jobId)` guard & encrypted overhead missing:** Concurrent calls from `resumePending()` and `retry()` both transition the job to `'running'` and race on the same chunks (causing duplicate remote uploads or `UNIQUE` constraint errors on `idx_chunk_placements_active`). Also line 364 reserves plaintext `chunk.size_bytes` instead of `chunk.size_bytes + CHUNK_ENVELOPE_OVERHEAD` for encrypted chunks.


* **Exact fix required:** Guard `process(jobId)` with an atomic conditional update (`UPDATE transfer_jobs SET state = 'running' WHERE id = ? AND state IN ('queued','failed')` checking `changes === 1`) or an in-process lock set; store `ref.remoteObjectId` on the attempt (and probe ambiguous errors via `findAppObjectByKey`) so `failTxn` records `cleanup_pending`; stop overwriting `last_safe_error_code` with `null` in `updateProgress()`; and reserve `isEncrypted ? chunk.size_bytes + CHUNK_ENVELOPE_OVERHEAD : chunk.size_bytes`.

---

### 4. SQLite Schema, Migrations & Queries

* **Severity:** P1 (High)
* **Exact location:** `server/src/db/migrations.ts:807–890` (`M0013_MULTI_USER`)
* **Exact bug, race condition, or logic gap:** `M0013_MULTI_USER` sets `requiresForeignKeysOff: true` (runs outside a transaction) but lacks the crash-recovery guards used in `M0012` and `M0015`. It executes `CREATE TABLE users` without `IF NOT EXISTS` and unconditionally runs `DROP TABLE IF EXISTS files_new;` (line 864) before `DROP TABLE files;` (line 889) -> `ALTER TABLE files_new RENAME TO files;`. A crash after `DROP TABLE files` leaves `files` missing and `files_new` holding the only copy of all file metadata; restarting the server re-runs `M0013` and either fails on `users already exists` or drops `files_new`, permanently destroying the `files` table.
* **Exact fix required:** Apply the same idempotent recovery pattern used in `M0012`/`M0015` (`CREATE TABLE IF NOT EXISTS`, `hasParent`/`hasStaging` guard around `files` vs `files_new`, `INSERT OR IGNORE` for `usr_admin`, and `columnExists` before `ALTER TABLE share_links ADD COLUMN created_by`)—or add a protective startup check for any interrupted M0013 state.
* **Severity:** P2 (Medium)
* **Exact location:** `server/src/db/migrations.ts` (missing indexes across M0002–M0022)
* **Exact bug, race condition, or logic gap:** Several hot queries perform full table scans due to missing indexes:
1. `chunk_placements(provider_account_id, is_active)` — missing; `s3QuotaOverrides()` and `storageHealthForFile()` scan all `chunk_placements`.
2. `transfer_jobs(file_id, job_type)` — missing; `MirrorService.jobForFile()` and `enqueue()` scan all jobs of `job_type`.
3. `upload_attempts(state)` — missing (only `(job_id, state)` exists); `cleanupPendingAttempts` and `recoverOnStartup()` full-scan `upload_attempts`.
4. `files(user_id, tier, trashed_at, created_at)` and `files(tier, trashed_at, created_at)` — missing; paginated library listings and `listFilesInRoot` (`parent_id IS NULL`) cannot use `idx_files_parent` (`WHERE parent_id IS NOT NULL`) and scan/sort all user files.
5. `deletion_attempts(file_id)` — missing.


* **Exact fix required:** Add a new migration creating `idx_chunk_placements_account_active`, `idx_transfer_jobs_file_type`, `idx_upload_attempts_state`, `idx_files_user_tier_active`, and `idx_deletion_attempts_file`.
* **Severity:** P2 (Medium)
* **Exact location:** `server/src/db/migrations.ts:1101–1121, 1168–1197`
* **Exact bug, race condition, or logic gap:** Missing schema integrity constraints in recent migrations:
1. `M0022_FILE_VERSIONS` (`file_versions`) has no `UNIQUE(file_id, version_number)`, no `CHECK(version_number >= 1)`, no `CHECK(size_bytes >= 0)`, and `created_by` has no `REFERENCES users(id)`.
2. `M0021_CHUNK_ENCRYPTION` (`file_chunks.encryption_alg`) has no `CHECK(encryption_alg IS NULL OR encryption_alg IN ('aes-256-gcm-v1'))`.
3. `M0018_MODE_CONTEXT_TIER` (`notifications.tier`) has no `CHECK(tier IS NULL OR tier IN ('personal','business'))`.


* **Exact fix required:** Add a migration enforcing `CREATE UNIQUE INDEX idx_file_versions_unique ON file_versions(file_id, version_number)` and add validation/CHECK constraints on `version_number`, `size_bytes`, `encryption_alg`, and `notifications.tier`.
* **Severity:** P2 (Medium)
* **Exact location:** `server/src/routes/uploads.ts:375`, `server/src/uploads/upload-service.ts:1047`, `server/src/maintenance/scrubber-service.ts:130`, `server/src/db/upload-queries.ts:120–135`
* **Exact bug, race condition, or logic gap:** Three N+1 query loops and unescaped SQL `LIKE` wildcards:
1. `GET /api/uploads` (`routes/uploads.ts:375`) calls `deps.uploads.publicJob(job.id)` per row, issuing 2 queries (`getJob` + `getFile`) per job (up to 101 queries per request) even though `listJobs` already joined `files`.
2. `UploadService.cancel()` (`upload-service.ts:1047`) runs `listAttemptsForChunk.all(jobId, a.chunk_index)` inside `allocations.flatMap(...)` (1 query per chunk).
3. `ScrubberService.runScrub()` (`scrubber-service.ts:130`) executes `findHealthyMirror.get(row.chunk_id)` per unhealthy chunk inside the loop.
4. `searchFiles` / `searchFilesForUser` (`upload-queries.ts:120–135`) use `LIKE '%' || ? || '%'` without `ESCAPE '\'`, so `%` or `_` in search input acts as a wildcard.


* **Exact fix required:** Join `original_name` and `size_bytes` directly in `listJobs`/`listJobsForUser` and shape in memory; add a single `listAttemptsForJob` (`WHERE job_id = ?`) query for `cancel()`; batch-load placements in `ScrubberService`; and escape `\`, `%`, `_` with `ESCAPE '\'` in `searchFiles*`.





### 1. API Contract Mismatches & Broken User Flows

* **Severity:** P0 (Critical)
* **Exact location:** `web/src/pages/FilesPage.tsx:365–376` (against `server/src/routes/uploads.ts:346`)
* **Exact mismatch, UX flaw, or dead control:** Drag-and-drop upload on the Files page is completely broken and **silently claims success**. `POST /api/uploads/plan` returns `{ jobId, fileId, chunkCount, allocations: [...] }` (`allocations`, not `chunks`), but `FilesPage.tsx:365–367` casts `planRes.data` to `{ jobId, chunks }` and loops `for (const c of planData.chunks ?? [])`. Because `planData.chunks` is always `undefined`, **zero chunks are uploaded**, `ok` remains `true`, `uploaded++` increments, and a green success toast `"Uploaded N file(s)"` fires while every dropped file stays permanently stuck in `state = 'uploading'` with 0 chunks.
* **Exact fix required:** Read `planData.allocations` (not `planData.chunks`), verify `allocations.length === planData.chunkCount`, and handle Business/S3 direct presigned uploads via `beginChunkDirect` (or delegate to a shared upload runner used by both `UploadsPage` and `FilesPage`).
* **Severity:** P1 (High)
* **Exact location:** `web/src/pages/EntryPage.tsx:434–457` and `web/src/api.ts:154`
* **Exact mismatch, UX flaw, or dead control:** First-run `SetupForm` renders a "Confirm password" field (`confirm`), but `submit()` never checks `password !== confirm` and calls `api.setup(password)`, which sends `{ password, confirm: password }` (always matching). A typo in the confirmation field silently succeeds and can lock the admin out of a fresh installation.
* **Exact fix required:** Add `if (password !== confirm) { setError(e.setup.mismatch); return; }` in `SetupForm.submit()` and pass `{ password, confirm }` through `api.setup(password, confirm)`.
* **Severity:** P1 (High)
* **Exact location:** `web/src/pages/UploadsPage.tsx:182–187`
* **Exact mismatch, UX flaw, or dead control:** Stale React state closure in `applySuggestedChunk()`. Calling `setChunkMiB(suggestedChunkMiB); setSuggestedChunkMiB(null); void createPlan();` invokes `createPlan()` in the same render tick before `chunkMiB` updates, so `createPlan()` re-sends the old failing `chunkMiB` to `/api/uploads/plan`.
* **Exact fix required:** Pass `chunkSizeMiB` as an explicit optional parameter to `createPlan({ chunkSizeMiB: suggestedChunkMiB })` instead of relying on the closure state.
* **Severity:** P1 (High)
* **Exact location:** `web/src/pages/CloudAccountsPage.tsx:166–170, 484`
* **Exact mismatch, UX flaw, or dead control:** OAuth connect completion polling compares the wrong baseline. Line 484 sets `const baseline = accounts.length` (total accounts across **all** providers), while line 166 computes `const count = rows.filter((r) => r.provider === oauthWait.providerId).length` and checks `count > oauthWait.baseline`. Whenever the user already has $\ge 1$ account on another provider (e.g., 2 Google Drive accounts) and connects their first Dropbox account, `1 > 2` is `false`, so the UI stays stuck on `"Waiting for Dropbox..."` until the 3-minute timeout expires despite a successful connection.
* **Exact fix required:** Set `const baseline = accounts.filter((a) => a.provider === p.id).length;` at line 484.
* **Severity:** P1 (High)
* **Exact location:** `web/src/pages/UploadsPage.tsx:547–566`
* **Exact mismatch, UX flaw, or dead control:** Folder drag-and-drop / folder-picker upload fails whenever any target folder already exists. `ensureFoldersFor()` calls `api.createFolder()` and throws on any `res.status !== 201` (including `409 folder_already_exists`), marking every file in that folder `'failed'` instead of resolving the existing folder ID via `api.folderChildren()`.
* **Exact fix required:** On `res.status === 409`, look up the existing folder via `api.folderChildren(parent ?? 'root', tier)`, cache its `id`, and continue (matching `FilesPage.tsx:333–343`).
* **Severity:** P1 (High)
* **Exact location:** `web/src/pages/DownloadsPage.tsx:127, 182–198`
* **Exact mismatch, UX flaw, or dead control:** Double-download and leaked stream on native fallback and save-dialog cancel. `startDownload()` calls `const res = await fetch(api.downloadUrl(file.id))` (line 127), which immediately starts a server-side `GET` download job and begins streaming chunks. On browsers without `showSaveFilePicker` (Firefox, Safari, mobile, non-HTTPS LAN), `res.body` is never cancelled and line 195 triggers `<a href={api.downloadUrl(file.id)} download>`—starting a **second** simultaneous full download job while the first stream continues consuming server bandwidth and `MemoryBudget`. Similarly, when the user cancels `showSaveFilePicker` (`AbortError`, line 182), `res.body?.cancel()` is never called.
* **Exact fix required:** Call `void res.body?.cancel()` on `AbortError` and before falling back to the anchor download; or issue a `HEAD` preflight check first and only open `GET` once the download strategy is chosen.

---

### 2. State Management, Stale UI & Personal vs Business Mode Leaks

* **Severity:** P1 (High)
* **Exact location:** `web/src/pages/SettingsPage.tsx:355–361, 369, 402–412`, `web/src/App.tsx:480–483`, `web/src/components/CommandPalette.tsx:89`
* **Exact mismatch, UX flaw, or dead control:** Personal vs Business mode leak and broken Settings keyboard navigation:
1. In Personal mode, `SettingsPage` hides the `'users'` tab from the desktop tablist (`activeMode === 'business' ? ['users', 'security'] : ['security']`, line 369), **but** the mobile `<select>` (line 357) renders all `SECTION_KEYS` (including `'users'`).
2. The tablist keyboard handler (line 402) navigates `SECTION_KEYS` (which includes `'users'`), so pressing `ArrowDown`/`End` in Personal mode selects `'users'` even though no `#settings-tab-users` button exists in the DOM, dropping focus.
3. Both `App.tsx` Account menu (`goToUsers`, line 480) and `CommandPalette.tsx:89` (`Manage Users & Roles`) remain visible in Personal mode and navigate directly to `Settings → users`, bypassing the mode boundary.


* **Exact fix required:** Derive `visibleSections` from `activeMode` and use it consistently across the desktop tablist, mobile `<select>`, and keyboard handler; gate `goToUsers` in `App.tsx` and `nav-users` in `CommandPalette.tsx` on `uiMode === 'business'` (or intentionally expose Users in both modes consistently).
* **Severity:** P1 (High)
* **Exact location:** `web/src/pages/DashboardPage.tsx:166, 250, 551`, `web/src/pages/FilesPage.tsx:58–62`, `web/src/pages/DownloadsPage.tsx:48`, `web/src/pages/SharedLinksPage.tsx:53`
* **Exact mismatch, UX flaw, or dead control:**
1. **Duplicate React keys in Business mode:** `DashboardPage.tsx:166` emits `provider: 's3'` for every S3 account, and line 551 renders `<section className="provider-card" key={slot.provider}>`. With 2+ S3 accounts connected, every card collides on `key="s3"`.
2. **Stale pagination/folder/selection state across Personal ↔ Business mode switches:** None of `DashboardPage` (`page`), `FilesPage` (`currentFolder`, `page`, `detail`), `DownloadsPage` (`filePage`), or `SharedLinksPage` (`selected`, `filePage`) reset when `tier` changes. Switching from a Personal folder to Business mode causes `FilesPage` to request `folderChildren(personalFolderId, 'business')` and display an error card; switching in `SharedLinksPage` keeps Personal `selected` file IDs checked while browsing Business files, allowing accidental cross-tier share links.


* **Exact fix required:** Include `accountId` on `ProviderSlot` and key cards by `slot.accountId ?? slot.provider`. Add `useEffect` on `[tier]` in all four pages to reset `page`/`filePage` to `0`, `currentFolder`/`detail` to `null`, and `selected` to `[]`.
* **Severity:** P2 (Medium)
* **Exact location:** `web/src/pages/FilesPage.tsx:581, 712–719` and `web/src/components/FileInspectorDrawer.tsx:227–274`
* **Exact mismatch, UX flaw, or dead control:**
1. `FilesPage` stores a snapshot of the selected `FileView` in `detail`. When the user renames the file or restores a previous version inside `FileInspectorDrawer`, `onReload()` refreshes `files[]`, but `detail` is never synchronized—leaving the open drawer showing the stale filename, size, and state until closed and reopened.
2. In `VersionHistoryBlock` (`FileInspectorDrawer.tsx:242–273`), `saveSnapshot()` and `restore()` only handle `status === 201` / `status === 200` and silently swallow all non-2xx responses and network errors with zero feedback to the user.


* **Exact fix required:** Store `detailId: string | null` in `FilesPage` and derive `detail = files.find((f) => f.id === detailId) ?? null` so drawer metadata updates live after `load()`. Surface non-2xx and catch errors in `VersionHistoryBlock` via an error alert.
* **Severity:** P2 (Medium)
* **Exact location:** `web/src/components/OpsPanels.tsx:215–235`
* **Exact mismatch, UX flaw, or dead control:** `AlertsConfigCard` copies `settings['alerts.*']` into local `useState` once on mount and never syncs them when the `settings` prop updates after a reload or save, leaving stale inputs if settings change externally.
* **Exact fix required:** Add a `useEffect` syncing `webhook`, `discord`, `tgToken`, `tgChat`, and `threshold` whenever `settings` changes.
* **Severity:** P2 (Medium)
* **Exact location:** `web/src/App.tsx:254–255, 271, 421, 626` and `web/src/pages/CloudAccountsPage.tsx:107–119`
* **Exact mismatch, UX flaw, or dead control:**
1. Startup `useEffect` (`App.tsx:254–255`) calls `await refreshMe()` (which calls `api.me()`) and then immediately calls `await api.me()` a second time redundantly.
2. Topbar `transfer-indicator` (`App.tsx:626`) calls `setActive('Uploads')` instead of `navigate('Uploads')`, leaving the URL out of sync with the displayed page (and jumping to Uploads even when only Downloads are active).
3. Three redundant `?connect=` handlers exist (`App.tsx:271`, `App.tsx:421`, `CloudAccountsPage.tsx:107`). Because `App.tsx:277` calls `replaceRoute('Cloud Accounts')` first (stripping `window.location.search`), `CloudAccountsPage.tsx:107–119` is dead code that never runs.


* **Exact fix required:** Return the boolean result from `refreshMe()` to avoid the duplicate `api.me()` call; change line 626 to `navigate(dockUploads.length > 0 ? 'Uploads' : 'Downloads')`; and consolidate `?connect=` handling into a single place (`App.tsx` only).
* **Severity:** P2 (Medium)
* **Exact location:** `web/src/pages/SharedLinksPage.tsx:180` and `web/src/pages/PublicSharePage.tsx:137, 161–183`
* **Exact mismatch, UX flaw, or dead control:**
1. `SharedLinksPage.tsx:180` ignores the backend error code on `POST /api/share-links` failure—when admin enables `share.requirePassword` (`400 share_password_required_by_policy`), the user only sees generic `"Could not create share link"` with no indication that a password is required.
2. In `PublicSharePage.tsx:161–183`, `previewFile()` calls `api.createPublicDownloadSession()` (which increments `download_count` on the server), and clicking Download calls it a second time—consuming **2 downloads** for one file and locking out downloads entirely on `downloadLimit = 1` links after previewing.


* **Exact fix required:** Map `res.data.code` (`share_password_required_by_policy`, `invalid_share_metadata`) to specific error copy in `SharedLinksPage`. In `PublicSharePage`, reuse the `preview.url` session path (stripped of `?inline=1`) when downloading a file that already has an active preview session, and display `expiresAt` / remaining downloads from `shareData`.

---

### 3. Dead Controls, Hardcoded English (i18n Gaps), Mobile & Accessibility Issues

* **Severity:** P2 (Medium)
* **Exact location:** `web/src/pages/CloudAccountsPage.tsx:32, 48, 333–335, 552, 646`
* **Exact mismatch, UX flaw, or dead control:**
1. `openWizardSetup(_account: AccountInfo)` (line 333, invoked from the OAuth account row menu `"Edit app config"` at line 646) ignores `_account` and simply opens `ConnectStorageDrawer` at the generic provider list instead of opening that provider's OAuth key editor (`editingKeys = true`).
2. `PENDING_KEY` (line 32) and the `onGoToSettings` prop (line 48) are unused dead code.
3. The tier tablist (line 552) filters `['personal', 'business'].filter((tier) => tier === uiMode)`, rendering a `role="tablist"` with only **one single tab**, which is a non-functional/confusing tab bar.


* **Exact fix required:** Pass `initialProviderId` + `initialEditKeys` into `ConnectStorageDrawer` from `openWizardSetup(account)`; remove unused `PENDING_KEY`/`onGoToSettings`; and replace the single-tab `role="tablist"` with a plain status pill/heading badge.
* **Severity:** P2 (Medium)
* **Exact location:** `web/src/components/ConnectStorageDrawer.tsx`, `web/src/components/OpsPanels.tsx`, `web/src/components/CommandPalette.tsx`, `web/src/components/AuditLogPanel.tsx`, `web/src/components/FileInspectorDrawer.tsx:130, 276–302`, `web/src/components/AppSidebar.tsx:100–103`, `web/src/pages/SettingsPage.tsx:365–371, 456–494, 598–651, 882–895`, `web/src/pages/FilesPage.tsx:381–393, 452–457`, `web/src/pages/UploadsPage.tsx:762–778`, `web/src/pages/SharedLinksPage.tsx:256–273`, `web/src/pages/PublicSharePage.tsx:273, 305`, `web/src/pages/DashboardPage.tsx:537–540`
* **Exact mismatch, UX flaw, or dead control:** Extensive hardcoded English UI copy bypassing `useI18n()`. Switching the language selector (e.g., to Bengali or any non-English locale) leaves `ConnectStorageDrawer`, all 4 `OpsPanels` cards, `CommandPalette`, `AuditLogPanel`, `FileInspectorDrawer` Version History, `SettingsPage` nav groups/Workspace Mode/Domain Verification/Zero-Trust Encryption sections, `FilesPage` dropzone/toasts, `SharedLinksPage` summary strip, and `PublicSharePage` preview controls completely untranslated.
* **Exact fix required:** Move all user-facing strings in these components/pages into `web/src/i18n.ts` and render them through `useI18n()` (`t` / `tf` / `e`).
* **Severity:** P2 (Medium)
* **Exact location:** `web/src/pages/UsersPanel.tsx:216`, `web/src/pages/FilesPage.tsx:669`, `web/src/pages/SettingsPage.tsx:952`
* **Exact mismatch, UX flaw, or dead control:** Mobile layout overflow. The Users table (`UsersPanel.tsx:216`), Trash table (`FilesPage.tsx:669`), and Backups table (`SettingsPage.tsx:952`) render `<table className="accounts-table">` directly without `<div className="table-scroll-container">`, breaking horizontal layout on narrow mobile screens (all other tables wrap in `.table-scroll-container`).
* **Exact fix required:** Wrap all three `<table className="accounts-table">` elements in `<div className="table-scroll-container">`.
* **Severity:** P3 (Low)
* **Exact location:** `web/src/components/CommandPalette.tsx:148–171`, `web/src/components/ConnectStorageDrawer.tsx:206`, `web/src/components/FileInspectorDrawer.tsx:69`, `web/src/App.tsx:605–613`
* **Exact mismatch, UX flaw, or dead control:** Accessibility gaps:
1. `CommandPalette` input (`CommandPalette.tsx:150`) omits `role="combobox"`, `aria-expanded`, `aria-controls`, and `aria-activedescendant` (unlike the header search in `App.tsx`), and closing does not restore focus to `.cmdk-trigger`.
2. `ConnectStorageDrawer` and `FileInspectorDrawer` declare `role="dialog" aria-modal="true"` without focus trapping or focus restoration on close.
3. `App.tsx:608–612` hardcodes `"Command palette (Ctrl+K)"` / `<kbd>Ctrl K</kbd>` without platform detection (`⌘K` on macOS) or i18n.


* **Exact fix required:** Add combobox ARIA attributes (`role="combobox"`, `aria-controls`, `aria-activedescendant`) to `CommandPalette`, trap/restore focus in the drawer dialogs, and localize the command palette trigger label.




### 1. Container & Deployment (`Dockerfile`, `docker-compose.yml`, `deploy/cloudnest.service`)

* **Severity:** P0 (Critical)
* **Exact location:** `Dockerfile:44–46` (and `.github/workflows/release.yml:74`)
* **Exact bug, operational flaw, or gap:** Both the production Docker image and the GitHub Release tarball **completely omit `web/dist**` (the compiled React frontend). `web/vite.config.ts:5, 19` outputs the UI to `web/dist/`, and `server/src/app.ts:431` serves `path.resolve('web/dist')`. `Dockerfile:44–46` copies `/app/dist`, `/app/scripts`, and raw TypeScript source `/app/server/src` (unnecessary in production) while omitting `/app/web/dist`. Any container or release tarball deployment boots an API-only server where `GET /` returns `404 Cannot GET /`.
* **Exact fix required:** Add `COPY --from=builder --chown=cloudnest:cloudnest /app/web/dist ./web/dist` to `Dockerfile`, remove `COPY --from=builder ... /app/server/src ./server/src`, and add `web/dist` to the `tar -czf` command in `.github/workflows/release.yml:74`.
* **Severity:** P0 (Critical)
* **Exact location:** `Dockerfile:41`
* **Exact bug, operational flaw, or gap:** Stage 2 (`runner`) executes `RUN npm ci --omit=dev` **without `python3`, `make`, or `g++**` (which exist only in Stage 1 `builder`), and executes it as `root` before `USER cloudnest` (leaving `node_modules` root-owned). Whenever `better-sqlite3` lacks a prebuilt binary for the target architecture or Node 24 ABI (e.g., `linux/arm64` or newer Node 24 minor), the Stage 2 image build fails to compile native bindings.
* **Exact fix required:** Run `npm prune --omit=dev` in `builder` (or a dedicated `prod-deps` stage that has `python3/make/g++`) and copy the compiled `node_modules` into `runner` with `COPY --from=builder --chown=cloudnest:cloudnest /app/node_modules ./node_modules`.
* **Severity:** P1 (High)
* **Exact location:** `Dockerfile:21–24`, `docker-compose.yml:11–12`, `server/src/app.ts:153`, `server/src/config/env.ts:52`
* **Exact bug, operational flaw, or gap:** Docker binds `HOST=0.0.0.0` and maps `8787:8787` for LAN/host access, but `hostOriginGuard` (`app.ts:153`) rejects any `Host` other than `127.0.0.1`, `localhost`, `::1`, `APP_BASE_URL`, `domain.publicBaseUrl`, or an active Cloudflare Tunnel with `421 host_not_allowed`—and `env.ts:52` forbids setting `APP_BASE_URL=http://<lan-ip>:8787`. Reaching a Docker deployment from another machine on a LAN fails immediately with `421`.
* **Exact fix required:** Document reverse-proxy HTTPS + `APP_BASE_URL=https://...` in `docker-compose.yml` or add an explicit `ALLOWED_HOSTS` env allowlist for LAN/reverse-proxy Docker deployments.
* **Severity:** P2 (Medium)
* **Exact location:** `server/src/index.ts:95–116`, `Dockerfile:26–30, 52–53`, `deploy/cloudnest.service:10–16`
* **Exact bug, operational flaw, or gap:**
1. `shutdown()` (`server/src/index.ts:95`) never calls `scheduler.stop()`, and `server.close()` waits for open HTTP keep-alive connections without calling `server.closeIdleConnections()`—frequently hitting the 5 s hard `process.exit(1)` during `docker stop` or `systemctl stop`.
2. `Dockerfile` installs `curl` solely for `HEALTHCHECK` (~15 MB extra + attack surface) even though Node 24 has native `fetch`.
3. `deploy/cloudnest.service` omits `EnvironmentFile=-/etc/cloudnest.env` (requiring edits to the unit file to change `PORT`/`APP_BASE_URL`) and sets `ProtectHome=true` while CLI tools default to `~/.local/share/CloudNest`.


* **Exact fix required:** Call `scheduler.stop()` and `server.closeIdleConnections()` inside `shutdown()`; replace `curl` healthcheck in `Dockerfile`/`docker-compose.yml` with `node -e "fetch('[http://127.0.0.1:8787/api/health').then(r=](http://127.0.0.1:8787/api/health').then(r=)>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"`; add `EnvironmentFile=-/etc/cloudnest.env` to `deploy/cloudnest.service`.

---

### 2. CI/CD & Release Pipelines (`.github/workflows/ci.yml`, `.github/workflows/release.yml`)

* **Severity:** P1 (High)
* **Exact location:** `.github/workflows/release.yml:9–11, 34, 36, 43, 49, 51, 77`
* **Exact bug, operational flaw, or gap:**
1. **Unpinned mutable action tags in a privileged release workflow:** Unlike `ci.yml`, `release.yml` uses floating major tags (`docker/setup-buildx-action@v3`, `docker/login-action@v3`, `docker/metadata-action@v5`, `docker/build-push-action@v6`, `softprops/action-gh-release@v2`) while holding top-level `contents: write` and `packages: write` (which also over-privileges the `verify` job).
2. **`:latest` tag never pushed on releases:** Line 49 sets `type=raw,value=latest,enable={{is_default_branch}}`. On tag pushes (`refs/tags/v*.*.*`), `is_default_branch` is `false`, so `ghcr.io/<repo>:latest` is never updated.
3. **Missing `linux/arm64` multi-arch build:** Line 51 builds `linux/amd64` only, excluding Raspberry Pi / ARM64 self-hosters.
4. **Missing `web/dist` in tarball:** Line 74 omits `web/dist` (covered in P0 above).


* **Exact fix required:** Move `permissions:` to per-job least privilege (`contents: read` on `verify`, `packages: write` on `docker-ghcr`, `contents: write` on `github-release`); pin all 5 actions to immutable 40-char commit SHAs; enable `:latest` on semver tags (`enable={{is_default_branch}}` → `type=raw,value=latest` on non-prerelease tags); add `platforms: linux/amd64,linux/arm64`; and include `web/dist` in the release tarball.
* **Severity:** P2 (Medium)
* **Exact location:** `package.json:14`, `.github/workflows/ci.yml:16–36`, `.github/workflows/release.yml:13–28`
* **Exact bug, operational flaw, or gap:** `package.json:14` hardcodes 58 test file paths in `npm test` and **omits `server/test/ops-pillars.test.ts**` (Recovery Kit, Scrubber, Alerts, Versioning, WebDAV), so that entire suite never executes in CI or Release verification. Also `release.yml` skips `ui-smoke` and never verifies that the built Docker container boots and passes `/api/health`.
* **Exact fix required:** Add `server/test/ops-pillars.test.ts` to `npm test` (or use `tsx --test "server/test/*.test.ts"` excluding `*-live.test.ts`), and add a container boot + `/api/health` + `GET /` smoke step in `release.yml` before pushing.

---

### 3. CLI, TUI & Ops (`bin/cloudnest.js`, `scripts/tui.js`, `alert-service.ts`, `maintenance-service.ts`, `background-scheduler.ts`)

* **Severity:** P1 (High)
* **Exact location:** `server/src/alerts/alert-service.ts:60–145`, `server/src/settings/settings-service.ts:132–157`, `server/src/scheduler/background-scheduler.ts:105–155`
* **Exact bug, operational flaw, or gap:**
1. **Promised alert triggers are NOT wired:** `alert-service.ts:6–9` documents alerts for quota threshold (`alerts.quotaThresholdPct`), integrity scrub at-risk chunks, and automated backup failures. In reality, `alerts.dispatch()` is only wired to manual `POST /api/maintenance/scrub/run` and `POST /api/maintenance/alerts/test`. `background-scheduler.ts` **never runs `scrubber.runScrub()**`, **never checks `alerts.quotaThresholdPct**` after `refreshQuotas()`, and **silently swallows `autoBackup()` failures** in `catch {}` without alerting.
2. **Alert secrets stored & returned in plaintext:** `settings-service.ts:152` stores `alerts.telegramBotToken`, `alerts.discordWebhookUrl`, and `alerts.webhookUrl` in plaintext `app_settings` (contradicting the module's no-secrets invariant) and returns them unredacted on `GET /api/settings`.
3. **SSRF on webhook URLs:** `sendWebhook()` and `sendDiscord()` fetch any `http(s)://` URL with no private/loopback IP block or `redirect: 'manual'`.
4. **Telegram Markdown crash:** `alert-service.ts:145` uses `parse_mode: 'Markdown'` with unescaped `title`/`message`—any filename containing `_` or `*` fails with Telegram HTTP `400`.


* **Exact fix required:** Wire `scrubber` (daily/6-hourly), quota-threshold checks in `refreshQuotas()`, and `backupTick()` catch-block alerts into `background-scheduler.ts`; encrypt `alerts.telegramBotToken` / webhook URLs in `CredentialsStore` (or mask on `GET /api/settings`); apply SSRF IP filtering to webhook URLs; and switch Telegram to HTML escaping or plain text (`parse_mode` omitted).
* **Severity:** P1 (High)
* **Exact location:** `scripts/tui.js:298, 317` and `bin/cloudnest.js:77, 97, 209`
* **Exact bug, operational flaw, or gap:**
1. `scripts/tui.js:317` (`[V]` Maintenance) runs `DELETE FROM transfer_jobs WHERE state IN ('completed', 'cancelled') ...` without enabling `PRAGMA foreign_keys = ON` and without deleting child rows in `upload_chunk_allocations`, `upload_attempts`, and `deletion_attempts` (which reference `transfer_jobs(id) ON DELETE RESTRICT`). This **silently creates orphaned child rows** that later fail `PRAGMA foreign_key_check` on backups and migrations!
2. `scripts/tui.js:298` (`[E]` Export) writes `cloudnest-audit-export.json` to `process.cwd()` with default mode `0644` (world-readable).
3. `bin/cloudnest.js:77` interpolates `port` (from `-p` or `process.env.PORT`) directly into `execSync('lsof -t -i :' + port)` without integer validation (command-injection risk + fails when `lsof` is absent).
4. `bin/cloudnest.js:97` hardcodes `~/.local/share/CloudNest` ignoring `DATA_DIR`/`CLOUDNEST_DATA_DIR`, and `bin/cloudnest.js:209` (`reset-admin`) crashes if `dist/` hasn't been built yet.


* **Exact fix required:** In `tui.js`, enable `PRAGMA foreign_keys = ON`, delete child `upload_chunk_allocations`/`upload_attempts`/`deletion_attempts` rows first inside a transaction before deleting `transfer_jobs`, and write audit exports with `mode: 0o600`. In `bin/cloudnest.js`, validate `port` as an integer `1..65535`, use `execFileSync('lsof', ['-t', '-i', `:${port}`])`, honor `DATA_DIR`/`CLOUDNEST_DATA_DIR`, and guard `reset-admin` with an existence check.
* **Severity:** P2 (Medium)
* **Exact location:** `server/src/maintenance/maintenance-service.ts:136, 175, 251–254`
* **Exact bug, operational flaw, or gap:**
1. `verifyBackup()` (`maintenance-service.ts:251–254`) counts `file_chunks` with no active placement **without filtering out `files.state = 'deleted'**`, producing false-positive `chunksWithoutPlacement > 0` warnings on every backup after any file purge.
2. `autoBackup()` (`maintenance-service.ts:175`) renames `result.directory` to `auto-<stamp>` after creation; if `auto-<stamp>` already exists, `renameSync` throws and leaves an unpruned non-`auto-` backup directory behind.
3. `backup()` (`maintenance-service.ts:136`) runs synchronous `VACUUM INTO` and `fs.readFileSync()` (whole-DB RAM buffer for SHA-256), blocking the event loop on large databases.


* **Exact fix required:** Join `files f ON f.id = c.file_id WHERE f.state <> 'deleted'` in `verifyBackup()`; pass a `prefix` parameter (`'auto-'`) into `backup()` so `autoBackup()` allocates a unique `auto-<stamp>` directory directly; and stream the backup file into `crypto.createHash('sha256')` instead of `fs.readFileSync()`.

---

### 4. Test Coverage Gaps (`server/test/` & `scripts/ui-smoke.cjs`)

* **Severity:** P1 (High)
* **Exact location:** `package.json:14`, `scripts/ui-smoke.cjs:123–145`
* **Exact bug, operational flaw, or gap:**
1. `server/test/ops-pillars.test.ts` is not wired into `npm test`, leaving Recovery Kit, Scrubber, Alerts, File Versioning, and WebDAV untested in CI.
2. No tests exist for: `POST /api/settings/verify-domain` SSRF/timeout/size-cap; `ScrubberService` against real `MirrorService` active mirrors (`is_active = 1, placement_role = 'mirror'`); `FileVersionService` restore on mirrored/re-uploaded files; WebDAV rate-limiting, tier/user isolation, `DELETE` share revocation, and `Range 206`.
3. `scripts/ui-smoke.cjs:123–145` only clicks sidebar links and sleeps 250 ms—it never asserts page headings, never tests file upload (which missed the P0 `FilesPage` drop-upload `planData.chunks` bug!), never tests download, folder creation, share creation/unlock, or mobile viewport (`375px`).


* **Exact fix required:** Add `ops-pillars.test.ts` to `npm test`; add dedicated regression tests for every P0/P1 finding above; and upgrade `ui-smoke.cjs` to exercise real folder creation, file upload (including `FilesPage` drop), download, share link creation/unlock, and mobile layout checks.

---

### Unified Prioritized Fix Roadmap (Parts 1–4 Combined)

#### P0 — Critical (Fix Immediately Before Any Release)

1. **Packaging (`Dockerfile:44`, `release.yml:74`, `Dockerfile:41`):** Copy `web/dist` into both Docker image and release tarball; copy compiled `node_modules` from `builder` instead of running `npm ci --omit=dev` without build tools in Stage 2.
2. **SSRF (`server/src/routes/settings.ts:64–141`):** Add DNS-resolved private/loopback/link-local IP blocking + IP pinning, strip internal status/latency oracles, reject loopback self-verification, cap response body (4 KiB), and rate-limit `POST /api/settings/verify-domain`.
3. **WebDAV Auth Brute-Force (`server/src/routes/webdav.ts:73–95, 193`):** Add `express-rate-limit`, constant-time dummy password check, case-insensitive username match, and audit logging.
4. **Scrubber Auto-Heal Corruption (`server/src/maintenance/scrubber-service.ts:87–169`):** Rewrite `runScrub()` to group by `chunk_id` over `is_active = 1` placements (never promoting `is_active = 0` rows), fix mirror promotion, and fix orphan query (`'uploaded'` instead of invalid `'stored'`).
5. **Version Restore Corruption (`server/src/files/version-service.ts:97, 177–195`):** Store grouped `activePlacementIds[]` + `manifestHash`, restore `file_chunks.sha256`/`size_bytes`/`encryption_alg` and `files.manifest_hash` atomically in one transaction with pre-restore snapshot, and prune only after commit.
6. **FilesPage Drag-and-Drop Silent Failure (`web/src/pages/FilesPage.tsx:365–376`):** Read `planData.allocations` (not `planData.chunks`) and verify chunk uploads before reporting success.

#### P1 — High (Fix Before Production Rollout)

7. **Auth & Recovery Kit Security:** Invalidate all pending user tokens in `claimToken()` (`user-service.ts:189`); bound `N/r/p` and switch `scryptSync` → async `scrypt` in `kit-export.ts:117`; require `currentPassword` on `POST /api/maintenance/recovery-kit/export` (`maintenance.ts:234`).
8. **Streaming Backpressure Leak (`webdav.ts:299`, `shares.ts:410`, `downloads.ts:142`):** Race `'drain'` against `'close'`, `'error'`, and `AbortSignal` so disconnected clients cannot permanently leak `MemoryBudget`.
9. **Public Share & WebDAV Isolation:** Enforce single-use/bounded download sessions (`share-service.ts:257`); sanitize `Content-Type` + `CSP: sandbox` + safe allowlist for `?inline=1` (`shares.ts:388`); scope WebDAV by `user_id`/`tier` and route `DELETE` through `TrashService.trash()` (`webdav.ts:123, 328`).
10. **Upload Pipeline & Provider Adapters:** Move `beginAttempt()` after the proxy check (`routes/uploads.ts:487`); allow `64 MiB + 36 B` in OneDrive/Dropbox (`onedrive-files.ts:24`, `dropbox-files.ts:20`); move `preflight()`/`allocateChunks()` inside `db.transaction().immediate()` (`upload-service.ts:366`); fix OneDrive `403` vs `quotaLimitReached` order (`onedrive-files.ts:86`); fix MEGA `delete(true)`, `signal` abort, timer leak, and 2FA handling (`mega-files.ts`); route all OAuth refreshes through `loadValidAccountBundle` and persist rotated Dropbox refresh tokens (`auth-refresh.ts`, `dropbox-files.ts`).
11. **Mirroring & M0013 Crash Safety:** Guard `MirrorService.process()` against concurrent runs, record `remote_object_id` for `cleanup_pending`, stop zeroing `last_safe_error_code`, and include `+36 B` encrypted overhead (`mirror-service.ts`); add idempotent crash-recovery guards to `M0013_MULTI_USER` (`migrations.ts:807`).
12. **Frontend Flows & Mode Isolation:** Validate `password === confirm` in `SetupForm` (`EntryPage.tsx:434`); fix `applySuggestedChunk()` stale closure (`UploadsPage.tsx:182`); fix OAuth `baseline` count (`CloudAccountsPage.tsx:484`); handle `409` existing folders in `UploadsPage.tsx:547`; cancel `fetch` body before native fallback in `DownloadsPage.tsx:127`; fix duplicate `key="s3"` (`DashboardPage.tsx:551`), tier-switch state resets, and Settings Personal/Business `users` tab leaks (`SettingsPage.tsx:355–402`).
13. **CI/CD, Alerts, TUI & Test Wiring:** Pin all actions in `release.yml` to commit SHAs, scope permissions per job, fix `:latest` + `linux/arm64`; wire periodic scrub, quota-threshold, and backup-failure alerts in `background-scheduler.ts`, encrypt/mask alert secrets, add SSRF guard + fix Telegram Markdown; fix `tui.js:317` FK violation and `bin/cloudnest.js:77` `lsof` injection; add `ops-pillars.test.ts` to `npm test`.

#### P2 — Medium (Hardening, Performance & Polish)

14. **Auth & Reverse-Proxy Hardening:** Add `TRUST_PROXY` / `ALLOWED_HOSTS` config (`app.ts:173`, `env.ts:52`); validate `cf-connecting-ip` via `net.isIP()`; rate-limit `change-password`/`change-username`; add dummy hash timing-oracle defense on login; reject empty `Host`, fix IPv6 `hostnameFromHostHeader`, add `MKCOL` to `isStateChangingMethod`.
15. **Crypto & Provider Resilience:** Fix `CredentialKey` `EEXIST` race + `authTagLength: 16` in `encryption.ts`; raise `SCRYPT_N` to `65536` in `kit-export.ts`; fix S3 30 s upload timeout + DNS-rebinding SSRF (`s3-files.ts`); add pagination to Google Drive `listAppObjects` and throw `ProviderError` on 308 abort (`google-drive-files.ts`); use pCloud `stat` + `Authorization: Bearer` + host validation (`pcloud-files.ts`).
16. **Data Hygiene, Indexes & Queries:** Add missing SQLite indexes (`chunk_placements`, `transfer_jobs`, `upload_attempts`, `files`, `deletion_attempts`) and CHECK/UNIQUE constraints on `file_versions`/`file_chunks`/`notifications`; eliminate N+1 loops in `GET /api/uploads`, `cancel()`, and `runScrub()`; escape `LIKE` wildcards; fix `createWithPassword()` validation + `trashed_at IS NULL` in `ShareService` + remove shadowed routes in `shares.ts`; fix `cancel()` committed-chunk cleanup and `commitChunk()` cancelled-job guard; fix `verifyBackup()` deleted-file false positives and `autoBackup()` rename collision; call `scheduler.stop()` + `server.closeIdleConnections()` in `index.ts`.
17. **Frontend UX, i18n & Mobile:** Move hardcoded English strings in `ConnectStorageDrawer`, `OpsPanels`, `CommandPalette`, `AuditLogPanel`, `FileInspectorDrawer`, `SettingsPage`, `FilesPage`, `SharedLinksPage`, and `PublicSharePage` into `i18n.ts`; wrap Users/Trash/Backups tables in `.table-scroll-container`; sync `FileInspectorDrawer` `detail` + `AlertsConfigCard` state; fix `PublicSharePage` preview double-counting downloads; fix `CloudAccountsPage.openWizardSetup` and single-tab tablist.

#### P3 — Low (Cleanup & Accessibility)

18. **Minor Fixes:** Check `envelope[7] === FLAGS` and zero derived keys in `chunk-crypto.ts`; scope root-admin password-change session clear to `adminId: 1`; match `clearCookie` options on logout; check `err === csrf.invalidCsrfTokenError` in `app.ts:445`; align `HEAD /s/d/:sessionToken` Range handling and `ShareService.update()` state reactivation; add combobox ARIA to `CommandPalette` and focus trapping/restoration to `ConnectStorageDrawer` and `FileInspectorDrawer`.
