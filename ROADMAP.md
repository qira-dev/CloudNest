# CloudNest Roadmap

## Shipped (`v1.0.0`)
- [x] **Multi-Cloud Storage Pool:** Unified Google Drive, Dropbox, OneDrive, pCloud, MEGA, and S3-compatible (Cloudflare R2, Backblaze B2, Wasabi, AWS S3, MinIO) connectors
- [x] **Workspace Isolation:** Personal & Business modes with onboarding selection and safe `Settings → General` switching
- [x] **Zero-Trust Security:** Per-chunk `AES-256-GCM` + `HKDF-SHA256` encryption and password-protected offline Recovery Kit
- [x] **Reliability & Ops:** Multi-cloud mirroring, Integrity Scrubber & Auto-Heal, File Versioning (5 snapshots), daily auto-backups, and Webhook/Discord/Telegram alerting
- [x] **Access & Sharing:** RFC 4918 WebDAV mounting (`/webdav/`), secure password/expiry/download-capped Public Share Links with `Range 206` streaming, Cloudflare Tunnel, and SSRF-hardened live custom domain verification
- [x] **DevOps & CI/CD:** 520+ backend tests, 9/9 Playwright E2E browser tests, multi-arch `linux/amd64` + `linux/arm64` Docker images on GHCR, hardened `systemd` service, and automated GitHub Releases

## Next (`v1.1.x`)
- [ ] **WebDAV `PUT` Write Support:** Full read/write native OS drive mounting (creating and editing files directly from Finder / Explorer / Linux Files)
- [ ] **Continuous Folder Sync Agent:** Optional lightweight desktop/CLI background watcher for automatic two-way folder sync
- [ ] **Full Multi-Language i18n Coverage:** Complete translations for all v1.0 panels (`OpsPanels`, `ConnectStorageDrawer`, `CommandPalette`, `AuditLogPanel`)

## Future (`v2.0`)
- [ ] **CloudNest Mobile Companion (`CloudNest-APK`):** Native Android client for automatic camera backup, offline caching, and zero-trust mobile browsing
- [ ] **Client-Side WebCrypto E2EE Mode:** Optional browser-side encryption before chunks reach even a self-hosted remote server
- [ ] **Erasure Coding (Reed-Solomon):** Space-efficient redundancy across 3+ clouds without 2× mirroring overhead
