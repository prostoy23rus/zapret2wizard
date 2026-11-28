#!/usr/bin/env node
/* Browser E2E for the LuCI app (P0.4).
 *
 * Requires a running router and Chrome. Credentials are read from env and are
 * never written to the repo/log. Run with:
 *   NODE_PATH=E:\deepseek\e2e-playwright\node_modules \
 *   BCW_ROUTER_URL=http://192.168.1.1 BCW_USERNAME=root BCW_PASSWORD=... \
 *   node tools/browser_e2e.cjs
 */
const { chromium } = require('playwright-core');

const BASE = (process.env.BCW_ROUTER_URL || 'http://192.168.1.1').replace(/\/$/, '');
const USER = process.env.BCW_USERNAME || 'root';
const PASS = process.env.BCW_PASSWORD || '';
const CHROME = process.env.BCW_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const ART = process.env.BCW_ARTIFACTS || '';

function fail(message) {
  throw new Error(message);
}

(async () => {
  if (!PASS) fail('BCW_PASSWORD is not set');
  const browser = await chromium.launch({ headless: true, executablePath: CHROME, args: ['--disable-gpu', '--no-first-run'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(30000);
  const steps = [];
  const shot = async (name) => {
    if (ART) { try { await page.screenshot({ path: ART + '/' + name + '.png', fullPage: true }); } catch (e) {} }
    steps.push(name);
  };
  try {
    await page.goto(BASE + '/cgi-bin/luci/', { waitUntil: 'domcontentloaded' });
    if (await page.locator('#luci_username').count()) {
      await page.fill('#luci_username', USER);
      await page.fill('#luci_password', PASS);
      await Promise.all([
        page.waitForNavigation({ waitUntil: 'domcontentloaded' }).catch(() => {}),
        page.locator('button[type=submit], input[type=submit]').first().click()
      ]);
    }
    await page.goto(BASE + '/cgi-bin/luci/admin/services/blockcheckw', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(2500);
    const check = page.locator('button').filter({ hasText: 'Проверить доступность' }).first();
    await check.waitFor({ state: 'visible', timeout: 30000 });
    await shot('01-page');
    await check.click();
    // Keep the cancellable window deterministic even if a short `test` finishes
    // before the UI polls it: delay only job_status RPCs.
    await page.route('**/ubus/**', async (route) => {
      const body = route.request().postData() || '';
      if (body.includes('job_status')) await new Promise((r) => setTimeout(r, 8000));
      await route.continue();
    });
    await page.waitForTimeout(1000);
    const cancel = page.locator('button').filter({ hasText: 'Отменить' }).first();
    await cancel.waitFor({ state: 'attached', timeout: 45000 });
    await shot('02-running');
    await cancel.click({ force: true });
    await page.getByText('Проверка отменена', { exact: true }).first().waitFor({ state: 'visible', timeout: 30000 });
    await shot('03-cancelled');
    if (await page.getByText('Служба не готова к работе', { exact: false }).count()) {
      fail('repair banner appeared after cancellation');
    }
    // Mobile viewport smoke: key action must stay reachable and page must not
    // overflow horizontally (LuCI sidebar is expected to collapse).
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(2000);
    const mobileCheck = page.locator('button').filter({ hasText: 'Проверить доступность' }).first();
    await mobileCheck.waitFor({ state: 'visible', timeout: 30000 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    await shot('04-mobile');
    if (overflow > 2) fail('horizontal overflow on mobile: ' + overflow + 'px');
    console.log(JSON.stringify({ ok: true, steps, mobileOverflowPx: overflow }));
  } catch (e) {
    await shot('99-failure').catch(() => {});
    console.error('BROWSER_E2E_FAIL: ' + (e && e.stack ? e.stack.split('\n').slice(0, 8).join('\n') : String(e)));
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
})();
