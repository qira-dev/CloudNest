import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase, runMigrations } from '../src/db/index.js';
import { allMigrations } from '../src/db/migrations.js';
import {
  exportRecoveryKit,
  masterKeyFingerprint,
  unwrapRecoveryKit,
  verifyRecoveryKit,
} from '../src/maintenance/kit-export.js';
import { ScrubberService } from '../src/maintenance/scrubber-service.js';
import { FileVersionService, MAX_VERSIONS_PER_FILE } from '../src/files/version-service.js';
import { SettingsService } from '../src/settings/settings-service.js';
import { AlertService } from '../src/alerts/alert-service.js';
import { isPrivateOrReservedIp } from '../src/routes/settings.js';

function makeTempDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cloudnest-ops-'));
  const dbPath = path.join(dir, 'test.db');
  const opened = openDatabase(dbPath);
  runMigrations(opened.db, allMigrations);
  return {
    db: opened.db,
    cleanup: () => {
      opened.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('Pillar 1: Recovery Kit exports, verifies, unwraps, and rejects tampering, wrong passphrase, or DoS KDF params', () => {
  const key = crypto.randomBytes(32);
  const pass = 'Super-Strong-Passphrase-2026!';

  assert.throws(() => exportRecoveryKit(key, 'short', '0.1.0'), /at least 12/);

  const kit = exportRecoveryKit(key, pass, '0.1.0');
  assert.equal(kit.format, 'cloudnest-recovery-kit');
  assert.equal(kit.version, 1);
  assert.equal(kit.keyFingerprint, masterKeyFingerprint(key));

  const verified = verifyRecoveryKit(kit, pass, key);
  assert.equal(verified.valid, true);
  assert.equal(verified.matchesActiveKey, true);

  const otherKey = crypto.randomBytes(32);
  const mismatch = verifyRecoveryKit(kit, pass, otherKey);
  assert.equal(mismatch.valid, true);
  assert.equal(mismatch.matchesActiveKey, false);

  const wrongPass = verifyRecoveryKit(kit, 'Wrong-Passphrase-2026!', key);
  assert.equal(wrongPass.valid, false);

  const tampered = structuredClone(kit);
  tampered.cipher.ciphertextB64 = Buffer.alloc(32, 0xaa).toString('base64');
  assert.throws(() => unwrapRecoveryKit(tampered, pass));

  // DoS guard: reject unbounded scrypt p/N parameters immediately
  const dosKit = structuredClone(kit);
  dosKit.kdf.p = 100000;
  assert.throws(() => unwrapRecoveryKit(dosKit, pass), /out of safe bounds/);

  const unwrapped = unwrapRecoveryKit(kit, pass);
  assert.ok(crypto.timingSafeEqual(unwrapped, key));
});

test('Pillar 2: Integrity Scrubber detects disconnected primary and auto-heals via active M0015 mirror', () => {
  const { db, cleanup } = makeTempDb();
  try {
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO provider_accounts (id, provider, account_identifier, display_label, status, quota_status, tier, created_at, updated_at)
       VALUES (?, 'google_drive', 'g1', 'Broken Drive', 'disconnected', 'current', 'personal', ?, ?)`,
    ).run('acc-bad', now, now);
    db.prepare(
      `INSERT INTO provider_accounts (id, provider, account_identifier, display_label, status, quota_status, tier, created_at, updated_at)
       VALUES (?, 'dropbox', 'd1', 'Healthy Dropbox', 'connected', 'current', 'personal', ?, ?)`,
    ).run('acc-good', now, now);

    db.prepare(
      `INSERT INTO files (id, user_id, original_name, size_bytes, chunk_count, chunk_size_bytes, state, tier, created_at)
       VALUES ('file-1', 'usr_admin', 'archive.zip', 1024, 1, 8388608, 'completed', 'personal', ?)`,
    ).run(now);
    db.prepare(
      `INSERT INTO file_chunks (id, file_id, chunk_index, offset_bytes, size_bytes, sha256, state, created_at, updated_at)
       VALUES ('chunk-1', 'file-1', 0, 0, 1024, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'uploaded', ?, ?)`,
    ).run(now, now);
    // Real M0015 mirror layout: BOTH primary and mirror have is_active = 1
    db.prepare(
      `INSERT INTO chunk_placements (id, chunk_id, provider_account_id, remote_object_id, state, is_active, placement_role, created_at, updated_at)
       VALUES ('pl-bad', 'chunk-1', 'acc-bad', 'obj-1', 'verified', 1, 'primary', ?, ?)`,
    ).run(now, now);
    db.prepare(
      `INSERT INTO chunk_placements (id, chunk_id, provider_account_id, remote_object_id, state, is_active, placement_role, created_at, updated_at)
       VALUES ('pl-good', 'chunk-1', 'acc-good', 'obj-2', 'verified', 1, 'mirror', ?, ?)`,
    ).run(now, now);

    const scrubber = new ScrubberService(db);
    const report = scrubber.runScrub({ autoHeal: true });
    assert.equal(report.filesScanned, 1);
    assert.equal(report.chunksScanned, 1, 'mirrored chunk must not be double-counted');
    assert.equal(report.healedChunks, 1);
    assert.equal(report.atRiskChunks, 0);
    assert.equal(report.healthyChunks, 1);

    const activePrimary = db
      .prepare("SELECT id, placement_role FROM chunk_placements WHERE chunk_id = ? AND is_active = 1")
      .all('chunk-1') as Array<{ id: string; placement_role: string }>;
    assert.equal(activePrimary.length, 1);
    assert.equal(activePrimary[0]!.id, 'pl-good');
    assert.equal(activePrimary[0]!.placement_role, 'primary');
  } finally {
    cleanup();
  }
});

test('Pillar 6: File Versioning caps retention at 5 and restores previous state atomically', () => {
  const { db, cleanup } = makeTempDb();
  try {
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO files (id, user_id, original_name, size_bytes, chunk_count, chunk_size_bytes, state, tier, created_at)
       VALUES ('file-v', 'usr_admin', 'report-v1.pdf', 500, 0, 8388608, 'completed', 'personal', ?)`,
    ).run(now);

    const svc = new FileVersionService(db);
    const v1 = svc.createSnapshot('file-v', 'usr_admin');
    assert.ok(v1 && v1.versionNumber === 1);

    for (let i = 2; i <= 6; i++) {
      db.prepare('UPDATE files SET original_name = ?, size_bytes = ? WHERE id = ?').run(`report-v${i}.pdf`, i * 500, 'file-v');
      svc.createSnapshot('file-v', 'usr_admin');
    }

    const list = svc.listVersions('file-v');
    assert.equal(list.length, MAX_VERSIONS_PER_FILE);
    assert.equal(list[0]!.versionNumber, 6);
    assert.equal(list[list.length - 1]!.versionNumber, 2);

    const targetV2 = list[list.length - 1]!;
    const restored = svc.restoreVersion('file-v', targetV2.id, 'usr_admin');
    assert.equal(restored.restored, true);
    assert.equal(restored.versionNumber, 2);

    const row = db.prepare('SELECT original_name, size_bytes FROM files WHERE id = ?').get('file-v') as {
      original_name: string;
      size_bytes: number;
    };
    assert.equal(row.original_name, 'report-v2.pdf');
    assert.equal(row.size_bytes, 1000);
  } finally {
    cleanup();
  }
});

test('Pillar 4: AlertService respects disabled state and validates alert settings', async () => {
  const { db, cleanup } = makeTempDb();
  try {
    const settings = new SettingsService(db);
    assert.throws(() => settings.set('alerts.quotaThresholdPct', 10));
    assert.throws(() => settings.set('alerts.webhookUrl', 'javascript:alert(1)'));

    settings.setMany({
      'alerts.enabled': false,
      'alerts.quotaThresholdPct': 85,
      'alerts.webhookUrl': 'https://hooks.example.invalid/test',
    });

    const alerts = new AlertService(settings);
    const skipped = await alerts.dispatch({
      event: 'quota_warning',
      severity: 'warning',
      title: 'Test',
      message: 'Should be skipped when disabled',
    });
    assert.equal(skipped.configuredChannels, 0);
    assert.equal(skipped.receipts.length, 0);
  } finally {
    cleanup();
  }
});

test('SSRF defense: isPrivateOrReservedIp blocks loopback, metadata, RFC1918, ULA, and IPv4-mapped IPv6', () => {
  for (const ip of ['127.0.0.1', '169.254.169.254', '10.0.0.1', '172.16.0.5', '192.168.1.1', '100.64.0.1', '::1', '::ffff:127.0.0.1', 'fc00::1', 'fe80::1']) {
    assert.equal(isPrivateOrReservedIp(ip), true, `${ip} must be blocked`);
  }
  for (const ip of ['1.1.1.1', '8.8.8.8', '93.184.216.34', '2606:4700:4700::1111']) {
    assert.equal(isPrivateOrReservedIp(ip), false, `${ip} must be allowed`);
  }
});
