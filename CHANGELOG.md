# Changelog

All notable changes to **CloudNest** are documented in this file.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and [Semantic Versioning](https://semver.org/).

## [1.0.0] — 2026-11-28

### Added
- **Zero-Trust Chunk Encryption (`AES-256-GCM` + `HKDF-SHA256`):** Per-chunk authenticated encryption before bytes leave the server (`M0021`), with transparent decryption on downloads, public shares, and WebDAV.
- **Offline Encryption Recovery Kit:** Password-protected (`scrypt N=65536` + `AES-256-GCM`) key export and live verification in `Settings → Security`.
- **Storage Integrity Scrubber & Auto-Heal:** Detects disconnected or unhealthy primary placements and atomically promotes healthy active mirrors (`M0015`), wired both on-demand (`Settings → Diagnostics`) and into the 6-hour background scheduler.
- **Native Drive Mount (WebDAV Class 1):** RFC 4918 `/webdav/personal/` and `/webdav/business/` endpoints with Basic Auth rate limiting, `Range 206` streaming, `CSP: sandbox`, and `TrashService`-backed deletion.
- **File Versioning (`M0022`):** Up to 5 atomic snapshots per file with one-click restore from the File Inspector Drawer.
- **Multi-Channel DevOps Alerts:** Generic Webhook (JSON), Discord Webhook, and Telegram Bot alerts wired to quota thresholds, periodic scrub at-risk findings, and automated backup failures.
- **Live Custom Domain Verification:** SSRF-protected `POST /api/settings/verify-domain` performing a live `/api/health` instance-ID handshake before saving `domain.publicBaseUrl`.
- **First-Class MEGA Support:** Full upload, download, delete, and mirroring support alongside Google Drive, Dropbox, OneDrive, pCloud, and S3-compatible buckets.
- **Open-Book Frontend & Workspace UX:** History API router, `React.lazy` code-splitting, 2-step `ConnectStorageDrawer`, `FileInspectorDrawer` with inline media preview, `CommandPalette` (`Ctrl+K`), `AuditLogPanel` (JSON/CSV export), and clean `Settings → General` Workspace Mode switching.
- **Production DevOps:** Multi-stage non-root `Dockerfile` (with `web/dist` and prebuilt `better-sqlite3`), `docker-compose.yml`, hardened `deploy/cloudnest.service`, and automated `linux/amd64` + `linux/arm64` GHCR + GitHub Release pipeline.

### Security & Hardening
- Blocked SSRF on custom domain verification and alert webhooks (DNS-resolved private/loopback/link-local/metadata IP checks + 4 KiB bounded body reads).
- Added rate limiting across WebDAV Basic Auth, credential changes (`change-password`/`change-username`), and domain verification.
- Fixed backpressure `'drain'` connection/memory-budget leaks on client disconnect across Downloads, Public Shares, and WebDAV.
- Enforced safe inline MIME allowlist + `Content-Security-Policy: sandbox` on public share previews.
- Patched production dependency advisories (`body-parser` `2.4.0`, `qs` `6.17.1`) — 0 vulnerabilities in `npm audit --omit=dev`.
- Added SQLite performance & integrity indexes (`M0023`).
