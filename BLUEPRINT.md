# CloudNest System Blueprint

This document summarizes CloudNest's core architecture, data invariants, cryptographic design, and operational guarantees as shipped in **`v1.0.0`**.

## 1. Core Architectural Principles

1. **SQLite WAL as Single Source of Truth:** All file trees, chunk geometries, provider placements, mirror replicas, file versions, share links, sessions, and audit logs live in a single local SQLite WAL database (`M0001`–`M0023`). Cloud providers store only opaque chunk objects inside isolated app folders.
2. **Complete Tier Isolation (`personal` vs `business`):** Personal consumer accounts (Google Drive, Dropbox, OneDrive, pCloud, MEGA) and Business object storage (S3/R2/B2/Wasabi/MinIO) never mix chunks, folders, shares, or dashboards.
3. **Streamed, Memory-Bounded I/O:** Uploads and downloads stream chunk-by-chunk under a bounded `MemoryBudget` with leak-free backpressure (`waitForDrainOrClose`), never buffering entire large files into RAM.
4. **Honest Capacity & Space-Aware Routing:** Files smaller than the split threshold (`8–64 MiB`) upload as a single whole object without padding. Larger files split into chunks routed by live free capacity minus safety reserve buffers and active inflight reservations.

## 2. Cryptographic Architecture

- **Credential Store (`server/src/providers/encryption.ts`):** A 32-byte random master key (`credential-master.key`, mode `0600`) encrypts all OAuth tokens and S3/MEGA credentials at rest using `AES-256-GCM`.
- **Zero-Trust Chunk Envelope (`server/src/uploads/chunk-crypto.ts`):** When `security.encryptChunks` is enabled, each chunk derives a unique 32-byte key via `HKDF-SHA256(masterKey, salt=fileId:chunkIndex)` and streams through `AES-256-GCM` into a 36-byte-overhead binary envelope (`MAGIC[6] || VERSION[1] || FLAGS[1] || NONCE[12] || CIPHERTEXT || AUTH_TAG[16]`).
- **Offline Recovery Kit (`server/src/maintenance/kit-export.ts`):** Wraps the 32-byte master key with `scrypt (N=65536, r=8, p=1)` + `AES-256-GCM` into a verifiable `.json` artifact with strict KDF parameter bounds (`N ∈ [16384, 131072]`, `r ∈ [8, 16]`, `p ∈ [1, 4]`) to prevent DoS during verification.

## 3. Reliability & Self-Healing

- **Deduplicated OAuth Refresh (`server/src/providers/auth-refresh.ts`):** Single-flight per-account lock prevents concurrent uploads from triggering parallel token refreshes or losing rotated refresh tokens.
- **Mirroring & Integrity Scrubber (`server/src/mirroring/mirror-service.ts`, `server/src/maintenance/scrubber-service.ts`):** Mirrored chunks hold active replicas (`is_active = 1, placement_role = 'mirror'`) on distinct providers. The 6-hour scheduler and on-demand scrubber group placements per chunk, deactivate unhealthy primaries, and atomically promote healthy active mirrors.
- **File Versioning (`server/src/files/version-service.ts`):** Retains up to 5 atomic snapshots (metadata, `manifest_hash`, chunk hashes/encryption algorithms, and all active placements) per file; restores capture a pre-restore snapshot inside the same SQLite transaction.

## 4. Network & Access Surfaces

- **Web UI (`web/`):** React 19 + Vite code-split SPA with History API routing, `Ctrl+K` command palette, `FileInspectorDrawer`, and 2-step `ConnectStorageDrawer`.
- **WebDAV (`/webdav/personal/`, `/webdav/business/`):** RFC 4918 Class 1 with Basic Auth rate limiting, constant-time password verification, `Range 206`, `CSP: sandbox`, and `TrashService`-backed deletion.
- **Remote Access:** Native Cloudflare Tunnel (`cloudflared`) integration plus SSRF-hardened live domain verification (`POST /api/settings/verify-domain`) for Caddy/Nginx reverse proxies.
