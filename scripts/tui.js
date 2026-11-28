#!/usr/bin/env node
/**
 * CloudNest Enterprise Terminal User Interface (TUI)
 * Multi-Tab System Console with TrueColor (24-bit RGB) ANSI Engine
 */
import readline from 'readline';
import process from 'process';
import path from 'path';
import os from 'os';
import crypto from 'crypto';
import fs from 'fs';
import { execSync } from 'child_process';
import Database from 'better-sqlite3';

const C = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  brand: '\x1b[38;2;0;102;218m',
  brandLight: '\x1b[38;2;38;132;252m',
  cyan: '\x1b[38;2;6;182;212m',
  green: '\x1b[38;2;16;185;129m',
  amber: '\x1b[38;2;245;158;11m',
  red: '\x1b[38;2;239;68;68m',
  purple: '\x1b[38;2;168;85;247m',
  slate: '\x1b[38;2;148;163;184m',
  darkGray: '\x1b[38;2;71;85;105m',
  border: '\x1b[38;2;51;65;85m',
  white: '\x1b[38;2;248;250;252m',
  tabActive: '\x1b[48;2;0;102;218m\x1b[38;2;255;255;255m\x1b[1m',
  tabInactive: '\x1b[48;2;30;41;59m\x1b[38;2;148;163;184m',
  bgPillGreen: '\x1b[48;2;6;78;59m\x1b[38;2;52;211;153m',
  bgPillAmber: '\x1b[48;2;120;53;15m\x1b[38;2;251;191;36m',
  bgPillBlue: '\x1b[48;2;30;58;138m\x1b[38;2;147;197;253m',
  bgPillPurple: '\x1b[48;2;88;28;135m\x1b[38;2;216;180;254m',
};

function formatBytes(bytes) {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB', 'PB'];
  let val = bytes;
  let u = -1;
  do {
    val /= 1024;
    u++;
  } while (val >= 1024 && u < units.length - 1);
  return `${val.toFixed(1)} ${units[u]}`;
}

function makeProgressBar(used, total, width = 14) {
  if (!total || total <= 0) return `${C.border}[${'░'.repeat(width)}]${C.reset} 0%`;
  const pct = Math.min(1, Math.max(0, used / total));
  const filled = Math.round(pct * width);
  const color = pct > 0.85 ? C.red : pct > 0.65 ? C.amber : C.green;
  return `${color}[${'█'.repeat(filled)}${C.border}${'░'.repeat(width - filled)}${color}]${C.reset} ${Math.round(pct * 100)}%`;
}

function resolveDbPath() {
  if (process.env.CLOUDNEST_DB_PATH) return process.env.CLOUDNEST_DB_PATH;
  const dataDir = process.env.DATA_DIR || process.env.CLOUDNEST_DATA_DIR || path.join(os.homedir(), '.local/share/CloudNest');
  return path.join(dataDir, 'cloudnest.db');
}

const TABS = [
  { id: 1, name: 'Overview' },
  { id: 2, name: 'Accounts' },
  { id: 3, name: 'Files & Jobs' },
  { id: 4, name: 'Users & Roles' },
  { id: 5, name: 'Tunnel & Net' },
  { id: 6, name: 'Action Center' },
];

class CloudNestEnterpriseTui {
  constructor() {
    this.dbPath = resolveDbPath();
    const parsedTab = parseInt(process.env.CLOUDNEST_TUI_TAB || '1', 10);
    this.activeTab = parsedTab >= 1 && parsedTab <= TABS.length ? parsedTab : 1;
    this.statusMessage = '';
    this.timer = null;
    this.paused = false;
    this.startTime = Date.now();
  }

  getDb(readonly = false) {
    try {
      return new Database(this.dbPath, { readonly });
    } catch {
      return null;
    }
  }

  renderHeader() {
    const elapsed = Math.floor((Date.now() - this.startTime) / 1000);
    const m = Math.floor(elapsed / 60);
    const s = elapsed % 60;
    const uptime = `${m}m ${s}s`;

    console.log(`${C.brand}╭──────────────────────────────────────────────────────────────────────────────────────────╮${C.reset}`);
    console.log(`${C.brand}│  ${C.bold}${C.white}☁  CloudNest Enterprise Console${C.reset} ${C.brandLight}v0.1.0${C.reset}       ${C.bgPillGreen} ● CONSOLE LIVE ${C.reset}  ${C.dim}Uptime: ${uptime}${C.reset}  ${C.brand}│${C.reset}`);
    console.log(`${C.brand}╰──────────────────────────────────────────────────────────────────────────────────────────╯${C.reset}`);

    let tabLine = '  ';
    TABS.forEach((tab) => {
      const active = tab.id === this.activeTab;
      const style = active ? C.tabActive : C.tabInactive;
      tabLine += `${style} [${tab.id}] ${tab.name} ${C.reset} `;
    });
    console.log(tabLine + '\n');
  }

  renderTab1Overview(accounts, files, trash, users) {
    const mem = process.memoryUsage();
    const port = process.env.PORT || 8787;
    let totalCapacity = 0;
    let totalUsed = 0;
    for (const a of accounts) {
      totalCapacity += a.quota_total_bytes || a.capacity_cap_bytes || 0;
      totalUsed += a.used_bytes || 0;
    }

    console.log(`${C.border}╭─ ${C.cyan}CORE ENGINE & RUNTIME${C.border} ───────────────╮╭─ ${C.cyan}UNIFIED STORAGE QUOTA POOL${C.border} ─────────────╮${C.reset}`);
    console.log(`${C.border}│${C.reset}  Process Memory: ${C.white}${formatBytes(mem.rss).padEnd(16)}${C.reset} ${C.border}││${C.reset}  Connected Pools:  ${C.bold}${C.white}${String(accounts.length).padEnd(20)}${C.reset} ${C.border}│${C.reset}`);
    console.log(`${C.border}│${C.reset}  Heap Active:    ${C.white}${formatBytes(mem.heapUsed).padEnd(16)}${C.reset} ${C.border}││${C.reset}  Total Capacity:   ${C.white}${formatBytes(totalCapacity).padEnd(20)}${C.reset} ${C.border}│${C.reset}`);
    console.log(`${C.border}│${C.reset}  Binding Port:   ${C.green}${String(port).padEnd(4)} (TCP/HTTP)${C.reset}  ${C.border}││${C.reset}  Used Across Pool: ${C.slate}${formatBytes(totalUsed).padEnd(20)}${C.reset} ${C.border}│${C.reset}`);
    console.log(`${C.border}│${C.reset}  Runtime Node:   ${C.purple}${process.version.padEnd(16)}${C.reset} ${C.border}││${C.reset}  Pool Utilization: ${makeProgressBar(totalUsed, totalCapacity, 14)} ${C.border}│${C.reset}`);
    console.log(`${C.border}│${C.reset}  Database WAL:   ${C.bgPillGreen} ACTIVE ${C.reset}         ${C.border}││${C.reset}  Storage Tiers:    ${C.slate}${accounts.filter((a) => a.tier === 'personal').length} Personal · ${accounts.filter((a) => a.tier === 'business').length} S3 Business${C.reset} ${C.border}│${C.reset}`);
    console.log(`${C.border}╰────────────────────────────────────────╯╰─────────────────────────────────────────────────╯${C.reset}`);

    console.log(`${C.border}╭─ ${C.cyan}SYSTEM METRICS & REPOSITORY${C.border} ────────────────────────────────────────────────────────────╮${C.reset}`);
    console.log(`${C.border}│${C.reset}  Active Managed Files: ${C.bold}${C.white}${String(files.length).padEnd(12)}${C.reset} │ Trash Items:      ${C.amber}${String(trash.length).padEnd(12)}${C.reset} │ Registered Users: ${C.white}${String(users.length).padEnd(10)}${C.reset}${C.border}│${C.reset}`);
    console.log(`${C.border}╰──────────────────────────────────────────────────────────────────────────────────────────╯${C.reset}`);
  }

  renderTab2Accounts(accounts) {
    const port = process.env.PORT || 8787;
    console.log(`${C.border}╭─ ${C.cyan}CONNECTED STORAGE PROVIDERS & POOL QUOTAS${C.border} ──────────────────────────────────────────────╮${C.reset}`);
    if (accounts.length === 0) {
      console.log(`${C.border}│${C.reset}  ${C.slate}No cloud accounts connected yet.${C.reset}                                                       ${C.border}│${C.reset}`);
      console.log(`${C.border}│${C.reset}  ${C.dim}Link accounts via Web UI at http://127.0.0.1:${port}/cloud-accounts                        ${C.reset}${C.border}│${C.reset}`);
    } else {
      accounts.forEach((acc) => {
        const badge = acc.tier === 'business' ? `${C.bgPillAmber} S3-BUS ${C.reset}` : `${C.bgPillBlue} PERSNL ${C.reset}`;
        const label = acc.display_label || acc.account_identifier || acc.provider_display_name || acc.provider;
        const name = String(label).slice(0, 24).padEnd(25);
        const usedBytes = acc.used_bytes || 0;
        const totalBytes = acc.quota_total_bytes || acc.capacity_cap_bytes || 0;
        const used = formatBytes(usedBytes).padStart(9);
        const total = formatBytes(totalBytes).padEnd(9);
        const pBar = makeProgressBar(usedBytes, totalBytes, 8);
        const status = acc.status === 'connected' ? `${C.green}active${C.reset}` : `${C.amber}${acc.status || 'unknown'}${C.reset}`;
        console.log(`${C.border}│${C.reset}  ${badge} ${C.white}${name}${C.reset} ${C.slate}${used} / ${total}${C.reset} ${pBar} ${status.padEnd(8)} ${C.border}│${C.reset}`);
      });
    }
    console.log(`${C.border}╰──────────────────────────────────────────────────────────────────────────────────────────╯${C.reset}`);
  }

  renderTab3Files(files, _trash, jobs) {
    console.log(`${C.border}╭─ ${C.cyan}ACTIVE TRANSFER JOBS IN FLIGHT${C.border} ────────────────────────────────────────────────────────╮${C.reset}`);
    if (jobs.length === 0) {
      console.log(`${C.border}│${C.reset}  ${C.slate}No active transfer jobs in queue.${C.reset}${' '.repeat(55)}${C.border}│${C.reset}`);
    } else {
      jobs.forEach((j) => {
        const totalStr = j.requested_bytes ? formatBytes(j.requested_bytes) : `${j.chunks_completed}/${j.chunks_total} chunks`;
        console.log(`${C.border}│${C.reset}  [${j.job_type}] Job ${j.id.slice(0, 8)}: ${j.state} - ${formatBytes(j.bytes_completed)} / ${totalStr}`);
      });
    }
    console.log(`${C.border}╰──────────────────────────────────────────────────────────────────────────────────────────╯${C.reset}`);

    console.log(`${C.border}╭─ ${C.cyan}RECENT MANAGED FILES IN REPOSITORY${C.border} ────────────────────────────────────────────────────╮${C.reset}`);
    if (files.length === 0) {
      console.log(`${C.border}│${C.reset}  ${C.slate}Repository is currently empty. Upload files through the web interface.${C.reset}${' '.repeat(17)}${C.border}│${C.reset}`);
    } else {
      files.slice(0, 5).forEach((f) => {
        const name = (f.original_name || f.id).slice(0, 36).padEnd(38);
        const size = formatBytes(f.size_bytes).padStart(10);
        console.log(`${C.border}│${C.reset}  📄 ${C.white}${name}${C.reset} ${C.slate}${size}${C.reset}  ${C.green}● completed${C.reset}  ${C.dim}${f.created_at ? f.created_at.slice(0, 10) : ''}${C.reset} ${C.border}│${C.reset}`);
      });
    }
    console.log(`${C.border}╰──────────────────────────────────────────────────────────────────────────────────────────╯${C.reset}`);
  }

  renderTab4Users(users) {
    console.log(`${C.border}╭─ ${C.cyan}REGISTERED SYSTEM USERS & ROLES${C.border} ───────────────────────────────────────────────────╮${C.reset}`);
    users.forEach((u) => {
      const rolePill = u.role === 'admin' ? `${C.bgPillPurple} ADMIN ${C.reset}` : `${C.bgPillBlue} MEMBER ${C.reset}`;
      const statusPill = u.status === 'active' ? `${C.green}active${C.reset}` : `${C.amber}${u.status}${C.reset}`;
      const email = (u.email || u.id).slice(0, 26).padEnd(28);
      const allowance = u.allowance_bytes ? formatBytes(u.allowance_bytes) : 'Unlimited';
      console.log(`${C.border}│${C.reset}  ${rolePill} ${C.white}${email}${C.reset} ${statusPill.padEnd(8)} Allowance: ${C.slate}${allowance.padEnd(10)}${C.reset} ${C.border}│${C.reset}`);
    });
    console.log(`${C.border}╰──────────────────────────────────────────────────────────────────────────────────────────╯${C.reset}`);
    console.log(`  ${C.dim}Tip: Press [P] to reset the root admin password, or [I] for a team user reset link.${C.reset}`);
  }

  renderTab5Tunnel() {
    const port = process.env.PORT || 8787;
    console.log(`${C.border}╭─ ${C.cyan}CLOUDFLARE ZERO-TRUST TUNNEL & NETWORK CONFIG${C.border} ─────────────────────────────────────╮${C.reset}`);
    console.log(`${C.border}│${C.reset}  Local Binding:    ${C.white}http://127.0.0.1:${port}${C.reset}${' '.repeat(44)}${C.border}│${C.reset}`);
    console.log(`${C.border}│${C.reset}  Tunnel Daemon:    ${C.green}Supported (cloudflared run)${C.reset}${' '.repeat(34)}${C.border}│${C.reset}`);
    console.log(`${C.border}│${C.reset}  Public Ingress:   ${C.slate}Configured via Settings > Tunnel${C.reset}${' '.repeat(31)}${C.border}│${C.reset}`);
    console.log(`${C.border}│${C.reset}  Healthcheck URL:  ${C.dim}http://127.0.0.1:${port}/api/health${C.reset}${' '.repeat(33)}${C.border}│${C.reset}`);
    console.log(`${C.border}╰──────────────────────────────────────────────────────────────────────────────────────────╯${C.reset}`);
  }

  renderTab6Actions() {
    console.log(`${C.border}╭─ ${C.cyan}ENTERPRISE CONTROL & MAINTENANCE ACTIONS${C.border} ──────────────────────────────────────────╮${C.reset}`);
    console.log(`${C.border}│${C.reset}  ${C.bold}${C.amber}[P]${C.reset} ${C.white}Reset Admin Password${C.reset}        - Launch interactive CLI credential recovery tool     ${C.border}│${C.reset}`);
    console.log(`${C.border}│${C.reset}  ${C.bold}${C.green}[I]${C.reset} ${C.white}Team User Reset Link${C.reset}        - Creates 1-time reset URL for a team user          ${C.border}│${C.reset}`);
    console.log(`${C.border}│${C.reset}  ${C.bold}${C.cyan}[V]${C.reset} ${C.white}Run SQLite Maintenance (VACUUM)${C.reset} - Reclaims unused pages & purges stale jobs    ${C.border}│${C.reset}`);
    console.log(`${C.border}│${C.reset}  ${C.bold}${C.purple}[E]${C.reset} ${C.white}Export Security Audit Logs${C.reset}  - Dumps audit events to cloudnest-audit-export.json   ${C.border}│${C.reset}`);
    console.log(`${C.border}│${C.reset}  ${C.bold}${C.brandLight}[R]${C.reset} ${C.white}Refresh Metrics Console${C.reset}     - Immediate real-time re-poll of system metrics       ${C.border}│${C.reset}`);
    console.log(`${C.border}│${C.reset}  ${C.bold}${C.red}[Q]${C.reset} ${C.white}Exit Terminal Console${C.reset}       - Detaches TUI (Server process continues running)     ${C.border}│${C.reset}`);
    console.log(`${C.border}╰──────────────────────────────────────────────────────────────────────────────────────────╯${C.reset}`);
  }

  renderScreen() {
    if (this.paused) return;
    const db = this.getDb(true);
    let accounts = [];
    let files = [];
    let trash = [];
    let users = [];
    let jobs = [];

    if (db) {
      try {
        accounts = db.prepare('SELECT * FROM provider_accounts ORDER BY tier, provider').all();
        files = db.prepare("SELECT * FROM files WHERE state = 'completed' AND trashed_at IS NULL ORDER BY created_at DESC LIMIT 20").all();
        trash = db.prepare("SELECT * FROM files WHERE trashed_at IS NOT NULL AND state <> 'deleted'").all();
        users = db.prepare('SELECT * FROM users ORDER BY role, created_at').all();
        jobs = db.prepare("SELECT id, job_type, state, bytes_completed, requested_bytes, chunks_completed, chunks_total FROM transfer_jobs WHERE state IN ('queued', 'running', 'paused') ORDER BY updated_at DESC LIMIT 5").all();
      } catch (e) {
        this.statusMessage = `DB Notice: ${e.message}`;
      } finally {
        db.close();
      }
    }

    console.clear();
    this.renderHeader();

    switch (this.activeTab) {
      case 1:
        this.renderTab1Overview(accounts, files, trash, users);
        break;
      case 2:
        this.renderTab2Accounts(accounts);
        break;
      case 3:
        this.renderTab3Files(files, trash, jobs);
        break;
      case 4:
        this.renderTab4Users(users);
        break;
      case 5:
        this.renderTab5Tunnel();
        break;
      case 6:
        this.renderTab6Actions();
        break;
    }

    if (this.statusMessage) {
      console.log(`\n  ${C.tabActive} NOTIFICATION ${C.reset} ${C.bold}${this.statusMessage}${C.reset}`);
    }
    console.log(`\n  ${C.dim}Navigation: Press [1-6] for Tabs · Hotkeys [P, I, V, E, R, Q] · Polling: 3s${C.reset}`);
  }

  runAction(action) {
    const key = (action || '').trim().toLowerCase();

    if (['1', '2', '3', '4', '5', '6'].includes(key)) {
      this.activeTab = parseInt(key, 10);
      this.statusMessage = `Switched to Tab [${this.activeTab}]: ${TABS[this.activeTab - 1].name}`;
      this.renderScreen();
      return;
    }

    if (key === 'q') {
      this.shutdown();
      return;
    }

    if (key === 'r') {
      this.statusMessage = 'Metrics refreshed successfully.';
      this.renderScreen();
      return;
    }

    if (key === 'e') {
      const db = this.getDb(true);
      if (!db) {
        this.statusMessage = 'Database connection unavailable.';
      } else {
        try {
          const events = db.prepare('SELECT * FROM audit_events ORDER BY created_at DESC LIMIT 5000').all();
          fs.writeFileSync('cloudnest-audit-export.json', JSON.stringify(events, null, 2));
          this.statusMessage = `Exported ${events.length} audit events to cloudnest-audit-export.json`;
        } catch (e) {
          this.statusMessage = `Audit export error: ${e.message}`;
        } finally {
          db.close();
        }
      }
      this.renderScreen();
      return;
    }

    if (key === 'v') {
      const db = this.getDb(false);
      if (!db) {
        this.statusMessage = 'Database connection unavailable.';
      } else {
        try {
          db.pragma('foreign_keys = ON');
          const purge = db.transaction(() => {
            const staleIds = db
              .prepare("SELECT id FROM transfer_jobs WHERE state IN ('completed', 'cancelled') AND updated_at < datetime('now', '-7 days')")
              .all()
              .map((r) => r.id);
            for (const id of staleIds) {
              db.prepare('DELETE FROM upload_attempts WHERE job_id = ?').run(id);
              db.prepare('DELETE FROM upload_chunk_allocations WHERE job_id = ?').run(id);
              db.prepare('DELETE FROM deletion_attempts WHERE job_id = ?').run(id);
              db.prepare('DELETE FROM transfer_jobs WHERE id = ?').run(id);
            }
          });
          purge();
          db.exec('VACUUM;');
          this.statusMessage = 'Database VACUUM completed and stale transfer records purged safely.';
        } catch (e) {
          this.statusMessage = `Maintenance error: ${e.message}`;
        } finally {
          db.close();
        }
      }
      this.renderScreen();
      return;
    }

    if (key === 'i') {
      const db = this.getDb(false);
      if (!db) {
        this.statusMessage = 'Database connection unavailable.';
      } else {
        try {
          const member = db.prepare("SELECT id, email FROM users WHERE id <> 'usr_admin' AND status <> 'disabled' ORDER BY created_at ASC LIMIT 1").get();
          if (!member) {
            this.statusMessage = 'Root admin uses [P] (CLI reset-admin). One-time reset links apply to team users created in Settings > Users.';
          } else {
            const port = process.env.PORT || 8787;
            const rawToken = crypto.randomBytes(32).toString('base64url');
            const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
            const now = new Date().toISOString();
            const expiresAt = Date.now() + 60 * 60 * 1000;
            db.prepare("INSERT INTO user_tokens (token_hash, user_id, purpose, expires_at, created_at) VALUES (?, ?, 'password_reset', ?, ?)").run(tokenHash, member.id, expiresAt, now);
            this.statusMessage = `Reset Link for ${member.email}: http://127.0.0.1:${port}/accept-invite?token=${rawToken}`;
          }
        } catch (e) {
          this.statusMessage = `Error generating token: ${e.message}`;
        } finally {
          db.close();
        }
      }
      this.renderScreen();
      return;
    }

    if (key === 'p') {
      this.paused = true;
      if (process.stdin.isTTY) process.stdin.setRawMode(false);
      console.clear();
      console.log(`\n${C.amber}▶ Launching Admin Password Reset Tool...${C.reset}\n`);
      try {
        execSync('node dist/server/src/scripts/reset-admin.js', { stdio: 'inherit' });
        this.statusMessage = 'Password reset process completed.';
      } catch {
        this.statusMessage = 'Password reset cancelled or exited.';
      }
      this.paused = false;
      if (process.stdin.isTTY) process.stdin.setRawMode(true);
      this.renderScreen();
    }
  }

  shutdown() {
    if (this.timer) clearInterval(this.timer);
    if (process.stdin.isTTY) process.stdin.setRawMode(false);
    console.clear();
    const port = process.env.PORT || 8787;
    console.log(`\n${C.green}✔ CloudNest Enterprise TUI detached. Server process remains live on :${port}.${C.reset}\n`);
    process.exit(0);
  }

  start() {
    this.renderScreen();
    readline.emitKeypressEvents(process.stdin);
    if (process.stdin.isTTY) process.stdin.setRawMode(true);
    process.stdin.on('keypress', (str, key) => {
      if (this.paused) return;
      if (key && key.ctrl && key.name === 'c') {
        this.shutdown();
        return;
      }
      this.runAction(str || (key && key.name));
    });
    this.timer = setInterval(() => {
      this.renderScreen();
    }, 3000);
  }
}

new CloudNestEnterpriseTui().start();
