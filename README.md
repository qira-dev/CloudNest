<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/wordmark-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="assets/wordmark-light.svg">
  <img alt="CloudNest" src="assets/wordmark-light.svg" width="460">
</picture>

**Self-Hosted, Zero-Trust Multi-Cloud Storage Orchestrator**

*Unifies **Google Drive, Dropbox, OneDrive, pCloud, MEGA**, and **S3-compatible object storage** (Cloudflare R2, Backblaze B2, Wasabi, AWS S3, MinIO) into a single encrypted, space-aware virtual drive—with **AES-256-GCM zero-trust chunk encryption**, **multi-cloud mirroring & auto-heal**, **RFC 4918 WebDAV mounting**, **secure public share links**, **file versioning**, and **zero vendor lock-in**.*

[![CI](https://github.com/qira-dev/CloudNest/actions/workflows/ci.yml/badge.svg)](https://github.com/qira-dev/CloudNest/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/qira-dev/CloudNest?label=Release&color=blue)](https://github.com/qira-dev/CloudNest/releases/latest)
[![License: Apache-2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)
[![Node.js 24](https://img.shields.io/badge/Node.js-24.x-339933.svg)](.nvmrc)
[![Docker GHCR](https://img.shields.io/badge/Docker-linux%2Famd64_%7C_arm64-2496ED.svg)](https://github.com/qira-dev/CloudNest/pkgs/container/cloudnest)
[![Zero-Trust](https://img.shields.io/badge/Encryption-AES--256--GCM_%2B_HKDF-7C3AED.svg)](#zero-trust-security--encryption)
[![WebDAV](https://img.shields.io/badge/Mount-WebDAV_Class_1-teal.svg)](#native-drive-mount-webdav)

[**Architecture**](#system-architecture) · [**Supported Clouds**](#supported-storage-providers) · [**Zero-Trust Security**](#zero-trust-security--encryption) · [**Quickstart**](#quickstart) · [**Docker & Systemd**](#production-deployment) · [**WebDAV Mount**](#native-drive-mount-webdav) · [**CLI & TUI**](#cli--tui-controller) · [**Blueprint**](BLUEPRINT.md) · [**Changelog**](CHANGELOG.md)

</div>

---

## Why CloudNest?

Most people and teams scatter files across half a dozen cloud accounts—15 GB on Google Drive, 20 GB on MEGA, 5 GB on OneDrive, 10 GB on pCloud, or multiple Cloudflare R2 / Backblaze B2 / AWS S3 buckets—with no single library, no cross-cloud resilience, and plaintext files sitting on third-party servers.

**CloudNest** turns those fragmented accounts into **one cohesive, self-hosted storage engine** running on your own machine or server:

- **Unified Space-Aware Storage Pool:** Automatically splits large files into configurable chunks (`8–64 MiB`; smaller files upload whole without padding) and routes chunks across your connected providers based on live free capacity, reserve buffers, and health.
- **Personal & Business Workspace Isolation:** Choose **Personal** (Google Drive, Dropbox, OneDrive, pCloud, MEGA) or **Business** (S3-compatible buckets with direct browser-to-S3 presigned uploads and multi-user RBAC) during setup—switchable anytime in `Settings → General` with zero data loss.
- **Zero-Trust AES-256-GCM Chunk Encryption + Recovery Kit:** Optional per-chunk HKDF-derived AES-256-GCM encryption before bytes leave your server, paired with a password-protected (`scrypt` + `AES-256-GCM`) offline **Recovery Kit** export & live verifier.
- **Multi-Cloud Mirroring & Integrity Auto-Heal:** Replicate critical files across distinct cloud providers. A scheduled **Integrity Scrubber** detects disconnected or degraded primaries and automatically promotes healthy active mirrors.
- **Native OS Drive Mounting (`WebDAV`):** Mount CloudNest directly in Linux Files, macOS Finder, Windows Explorer, or `rclone` at `/webdav/personal/` and `/webdav/business/`—with transparent on-the-fly chunk decryption and HTTP `206` Range streaming.
- **Enterprise-Grade Operations Built In:** File Versioning (up to 5 atomic snapshots with one-click restore), secure password/expiry/download-capped Public Share Links with inline media streaming, live SSRF-hardened Custom Domain verification + Cloudflare Tunnel wizard, daily automated SQLite backups (7-day retention), and **Webhook / Discord / Telegram** DevOps alerting.

---

## System Architecture

```mermaid
flowchart TD
    subgraph Clients["Access Surfaces"]
        C1["Modern React 19 Web UI\nDashboard · Files · Inspector · Ctrl+K Palette"]
        C2["Native OS Drive (WebDAV)\nLinux Files · macOS Finder · Windows · rclone"]
        C3["Public Share Portal (/s/:token)\nPassword · Expiry · Download Cap · Range 206"]
        C4["CLI & Terminal UI\nbin/cloudnest.js · scripts/tui.js"]
    end

    subgraph Core["CloudNest Node.js 24 + SQLite WAL Core"]
        A1["Security & Auth Layer\nArgon2id/scrypt · CSRF · Rate Limits · SSRF Guard"]
        A2["Space-Aware Chunk Router & Presigned S3 Engine\n8–64 MiB Split Threshold · Deduplicated OAuth Refresh"]
        A3["Zero-Trust Crypto Engine\nHKDF-SHA256 + AES-256-GCM Chunk Envelope"]
        A4["Reliability & Ops Scheduler\nMirroring · Integrity Scrubber · Auto-Heal · File Versioning · Alerts"]
        DB[("SQLite WAL Metadata Store\nMigrations M0001–M0023 · Daily Auto-Backup")]
    end

    subgraph Clouds["Storage Pools (6 First-Class Connectors)"]
        P1["Personal Pool\nGoogle Drive · Dropbox · OneDrive · pCloud · MEGA"]
        P2["Business Pool (Direct Presigned PUT)\nCloudflare R2 · Backblaze B2 · Wasabi · AWS S3 · MinIO"]
    end

    C1 & C2 & C3 & C4 --> A1
    A1 --> A2 --> A3
    A2 --> DB
    A4 --> DB
    A3 --> P1
    A2 -->|"Presigned Direct / Proxy"| P2
    A4 -->|"Mirror & Auto-Heal"| P1 & P2
```

### Zero-Trust Upload, Mirroring & Auto-Heal Dataflow

```mermaid
sequenceDiagram
    participant U as Client (Web / WebDAV)
    participant S as CloudNest Server
    participant K as HKDF + AES-256-GCM
    participant P1 as Primary Cloud (e.g. Google Drive)
    participant P2 as Mirror Cloud (e.g. Dropbox / R2)

    U->>S: POST /api/uploads/plan (file metadata + split threshold)
    S-->>U: Chunk allocations (files < threshold stay 1 whole object)
    loop Each Chunk
        U->>S: PUT /api/uploads/:jobId/chunks/:index
        S->>K: Derive unique chunk key & wrap in AES-256-GCM envelope
        K->>P1: Stream encrypted ciphertext (known size, zero full-file RAM buffer)
        P1-->>S: Remote object ID + checksum confirmation
    end
    Note over S,P2: Optional Mirroring replicates chunks to a distinct healthy provider
    S->>P2: Copy encrypted chunk to secondary account (placement_role = mirror)
    Note over S,P1: Periodic Integrity Scrubber detects if Primary account disconnects
    S->>S: Auto-Heal promotes healthy active Mirror to Primary atomically
```

---

## Supported Storage Providers

| Provider | Workspace Tier | Auth Method | Upload / Download / Mirror | Streaming Notes |
| :--- | :--- | :--- | :---: | :--- |
| **Google Drive** | Personal | OAuth 2.0 (Single-Flight Refresh) | ✅ Full | Resumable upload & Range download |
| **Dropbox** | Personal | OAuth 2.0 (Token Rotation Safe) | ✅ Full | App Folder isolated namespace |
| **OneDrive** | Personal | Microsoft Graph OAuth 2.0 | ✅ Full | Auto upload sessions for >4 MiB chunks |
| **pCloud** | Personal | OAuth 2.0 (US / EU) | ✅ Full | Streamed chunk placement |
| **MEGA** | Personal | Email + Password (+ optional 2FA) | ✅ Full | Known-size streaming, permanent chunk cleanup |
| **S3-Compatible** | Business | Access Key + Secret (SigV4) | ✅ Full | Cloudflare R2, Backblaze B2, Wasabi, AWS S3, MinIO (Direct Presigned PUT) |

See [`PROVIDER_STATUS.md`](PROVIDER_STATUS.md) for the complete adapter capability matrix.

---

## Zero-Trust Security & Encryption

- **At-Rest Chunk Encryption:** Enable `Settings → Security → Zero-Trust Chunk Encryption` to wrap every newly uploaded chunk in an authenticated `AES-256-GCM` binary envelope using a per-chunk `HKDF-SHA256` key. Cloud providers never see plaintext bytes or filenames.
- **Offline Encryption Recovery Kit:** Export a password-protected (`scrypt N=65536` + `AES-256-GCM`) Recovery Kit `.json` from `Settings → Security` and verify it anytime against your active server master key fingerprint.
- **Hardened Web & API Surface:** Double-submit CSRF protection, per-route rate limiters (login, credential changes, WebDAV Basic Auth, public shares, domain verification), SSRF IP/DNS validation on custom domains and alert webhooks, strict `Content-Security-Policy: sandbox` on inline previews, and zero plaintext secrets in logs or API responses.

---

## Quickstart

### Prerequisites
- **Node.js 24.x** (see `.nvmrc`) or **Docker**

### 1. Run with Docker (Recommended — 1 Command)

```bash
docker run -d \
  --name cloudnest \
  --restart unless-stopped \
  -p 8787:8787 \
  -v cloudnest_data:/data \
  ghcr.io/qira-dev/cloudnest:latest
```

Open **`http://127.0.0.1:8787`**, create your admin password, choose **Personal** or **Business**, and connect your first storage account.

### 2. Run from Source

```bash
git clone https://github.com/qira-dev/CloudNest.git
cd CloudNest
npm ci
npm run build
npm start
```

---

## Production Deployment

### Docker Compose
```bash
docker compose up -d
```
Includes a non-root container user (`uid 1001`), pre-compiled `better-sqlite3` runtime, native Node 24 `/api/health` healthcheck, and persistent `/data` volume.

### Linux `systemd` Service
A hardened systemd unit (`ProtectSystem=strict`, `NoNewPrivileges=true`, `Restart=on-failure`) is included at [`deploy/cloudnest.service`](deploy/cloudnest.service):
```bash
sudo cp deploy/cloudnest.service /etc/systemd/system/cloudnest.service
sudo systemctl daemon-reload
sudo systemctl enable --now cloudnest
```

### Remote Access (Cloudflare Tunnel or Reverse Proxy)
- **Cloudflare Tunnel (Zero Port Forwarding):** Built right into `Settings → Remote Domain`—authorize via browser, pick a hostname, and CloudNest manages the tunnel lifecycle automatically.
- **Custom Reverse Proxy (Caddy / Nginx):** Proxy HTTPS traffic to `http://127.0.0.1:8787`, then enter your origin in `Settings → Remote Domain` and click **Verify & Save** (CloudNest performs a live SSRF-protected `/api/health` instance-ID handshake before saving).

---

## Native Drive Mount (WebDAV)

CloudNest exposes an RFC 4918 WebDAV Class 1 endpoint authenticated with your admin credentials and cleanly isolated by workspace tier:

- **Root:** `http://127.0.0.1:8787/webdav/` (lists `personal/` and `business/`)
- **Linux (GNOME Files):** Other Locations → `dav://127.0.0.1:8787/webdav`
- **macOS Finder:** `Cmd + K` → `http://127.0.0.1:8787/webdav`
- **rclone:**
  ```bash
  rclone config create cloudnest webdav url=http://127.0.0.1:8787/webdav vendor=other
  ```

---

## CLI & TUI Controller

```bash
# Start server or interactive Terminal UI
node bin/cloudnest.js start
node bin/cloudnest.js status
npm run tui

# Run full test suite (520+ backend tests) & Playwright E2E browser smoke suite (9/9 routes)
npm test
npm run test:ui
```

---

## Documentation & Community

- [**System Blueprint**](BLUEPRINT.md) — Architecture, chunk math, encryption envelope, and database schema
- [**Roadmap**](ROADMAP.md) — Completed `v1.0.0` milestones and upcoming releases
- [**Changelog**](CHANGELOG.md) — Version history and release notes
- [**Provider Status**](PROVIDER_STATUS.md) — Per-provider capabilities and limits
- [**Security Policy**](SECURITY.md) — Vulnerability disclosure and threat model
- [**Privacy**](PRIVACY.md) · [**Support**](SUPPORT.md) · [**Contributing**](CONTRIBUTING.md)

---

## License

Licensed under the **Apache License 2.0** — see [`LICENSE`](LICENSE) for details.
