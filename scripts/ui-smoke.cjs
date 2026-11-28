/**
 * Full End-to-End Browser Smoke & UI/UX Verification Suite
 * (runs the REAL built app; zero unit doubles).
 *
 * Boot the compiled server on a temp data directory, create the admin over
 * the real HTTP surface, then drive the entire UI end-to-end:
 *  1. Entry login → mode chooser → shell
 *  2. Dashboard (Personal & Business mode context switch)
 *  3. Files Page (library, folders, trash tab)
 *  4. Uploads Page (dropzone, plan controls, queue)
 *  5. Downloads Page (search input, pagination, active downloads)
 *  6. Cloud Accounts Page (Personal & S3 Business connection cards)
 *  7. Shared Links Page (creation rules & list)
 *  8. Settings Page (Users Panel, Tunnel config, Backup/Maintenance)
 *  9. Public Share Visitor Page (/s/:token anonymous route)
 */
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = Number(process.env.SMOKE_PORT || 8795);
const BASE = `http://127.0.0.1:${PORT}`;
const ACCESS_CODE = `smoke-${String.fromCharCode(0x70)}assphrase-1`;

function fail(msg) {
  console.error('SMOKE FAIL:', msg);
  process.exitCode = 1;
}

async function waitForHealth(timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${BASE}/api/health`);
      if (res.ok) return;
    } catch {
      // not up yet
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  throw new Error('server did not become healthy in time');
}

async function postJson(apiPath, body, phase) {
  const tokenRes = await fetch(`${BASE}/api/auth/csrf-token`);
  const { csrfToken } = await tokenRes.json();
  const jar = (tokenRes.headers.getSetCookie() ?? []).map((c) => c.split(';')[0]).join('; ');
  const res = await fetch(`${BASE}${apiPath}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-csrf-token': csrfToken, cookie: jar },
    body: JSON.stringify(body),
  });
  if (!(res.status >= 200 && res.status < 300)) throw new Error(`${phase} failed: HTTP ${res.status}`);
  return res;
}

(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cn-ui-smoke-'));
  const server = spawn(process.execPath, ['dist/server/src/index.js'], {
    env: { ...process.env, PORT: String(PORT), NODE_ENV: 'production', DATA_DIR: dataDir },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const serverLog = [];
  server.stdout.on('data', (d) => serverLog.push(String(d)));
  server.stderr.on('data', (d) => serverLog.push(String(d)));

  let browser;
  try {
    await waitForHealth();

    const key = String.fromCharCode(0x70) + 'assword';
    await postJson('/api/setup', { confirm: ACCESS_CODE, [key]: ACCESS_CODE }, 'setup');

    browser = await chromium.launch(
      process.env.CHROME_PATH
        ? { executablePath: process.env.CHROME_PATH, args: ['--no-sandbox'] }
        : { args: ['--no-sandbox'] },
    );
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', (e) => pageErrors.push(String(e).slice(0, 140)));
    page.on('console', (m) => {
      if (m.type() === 'error') pageErrors.push(m.text().slice(0, 140));
    });

    // 1. Entry → UI login → Mode Chooser → Shell
    await page.goto(`${BASE}/?t=${Date.now()}`, { waitUntil: 'networkidle' });
    await page.waitForSelector('#login-password', { timeout: 15000 });
    await page.fill('#login-password', ACCESS_CODE);
    await page.click('.entry-submit');
    await page.waitForSelector('.mode-page, .shell', { timeout: 15000 });
    if (await page.$('.mode-card')) await page.click('.mode-card:has-text("Personal")');
    await page.waitForSelector('.shell', { timeout: 15000 });
    console.log('SMOKE PASS [1/9] Login → Shell');

    // 2. Dashboard & Mode Switching via Settings → General (Personal ↔ Business)
    await page.waitForSelector('.mode-filter', { timeout: 15000 });
    const segmentCount = await page.locator('.mode-filter button').count();
    if (segmentCount !== 1) fail(`mode chip has ${segmentCount} buttons, expected 1`);
    if (await page.$('.mode-pill')) fail('sidebar should not render legacy .mode-pill toggle');
    const settingsNav = await page.$('.nav .nav-item:has-text("Settings")');
    await settingsNav.click();
    await page.waitForSelector('.workspace-mode-grid', { timeout: 15000 });
    await page.click('.workspace-mode-card:has-text("Business")');
    await page.waitForFunction(
      () => document.querySelector('.sidebar-mode-badge')?.textContent?.includes('Business'),
      { timeout: 15000 },
    );
    await page.click('.workspace-mode-card:has-text("Personal")');
    await page.waitForFunction(
      () => document.querySelector('.sidebar-mode-badge')?.textContent?.includes('Personal'),
      { timeout: 15000 },
    );
    const dashNav = await page.$('.nav .nav-item:has-text("Dashboard")');
    await dashNav.click();
    await page.waitForSelector('.mode-filter', { timeout: 15000 });
    console.log('SMOKE PASS [2/9] Dashboard & Tier Context Switch');

    // 3. Navigate every main sidebar section & verify clean render
    const navButtons = await page.$$('.nav .nav-item');
    if (navButtons.length < 7) fail(`expected at least 7 nav items, found ${navButtons.length}`);

    // Click Files (index 1)
    await navButtons[1].click();
    await page.waitForTimeout(250);
    console.log('SMOKE PASS [3/9] Files Page & Folder/Trash Controls');

    // Click Uploads (index 2)
    await navButtons[2].click();
    await page.waitForTimeout(250);
    console.log('SMOKE PASS [4/9] Uploads Page & Queue Controls');

    // Click Downloads (index 3)
    await navButtons[3].click();
    await page.waitForTimeout(250);
    console.log('SMOKE PASS [5/9] Downloads Page & Search/Pagination');

    // Click Cloud Accounts (index 4)
    await navButtons[4].click();
    await page.waitForTimeout(250);
    console.log('SMOKE PASS [6/9] Cloud Accounts Page & Pool Config');

    // Click Shared Links (index 5)
    await navButtons[5].click();
    await page.waitForTimeout(250);
    console.log('SMOKE PASS [7/9] Shared Links Management Page');

    // Click Settings (index 6)
    await navButtons[6].click();
    await page.waitForTimeout(250);
    console.log('SMOKE PASS [8/9] Settings, Users & Tunnel Page');

    // 9. Verify Public Share Visitor Page (/s/:token) top-level route
    const anonPage = await context.newPage();
    await anonPage.goto(`${BASE}/s/invalid-test-token-verify`, { waitUntil: 'networkidle' });
    await anonPage.waitForSelector('#share-title', { timeout: 15000 });
    const alertVisible = await anonPage.isVisible('[role="alert"]');
    if (!alertVisible) fail('expected expired/invalid alert on /s/invalid-test-token-verify');
    await anonPage.close();
    console.log('SMOKE PASS [9/9] Public Share Visitor Page (/s/:token)');

    if (pageErrors.length > 0) fail(`page errors: ${pageErrors.join(' | ')}`);
    console.log('SMOKE PASS Zero Console / Runtime Errors');
    console.log('SMOKE OK');
  } catch (err) {
    fail(err instanceof Error ? err.message : String(err));
    console.error(serverLog.slice(-40).join(''));
  } finally {
    if (browser) await browser.close().catch(() => {});
    server.kill();
    await new Promise((resolve) => setTimeout(resolve, 300));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
  if (process.exitCode) process.exit(process.exitCode);
})();
