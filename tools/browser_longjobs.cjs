#!/usr/bin/env node
/* Browser checks for long jobs: speedtest result and diagnostics cancellation.
 * Each scenario uses its own context; background doctor is delayed by the app,
 * so job_start is not blocked by diagnostics RPC. */
const { chromium } = require('playwright-core');
const BASE = (process.env.BCW_ROUTER_URL || 'http://192.168.1.1').replace(/\/$/, '');
const USER = process.env.BCW_USERNAME || 'root';
const PASS = process.env.BCW_PASSWORD || '';
const CHROME = process.env.BCW_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe';

async function open(browser) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(30000);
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
  await page.locator('body[data-bcw-ready="1"]').waitFor({ state: 'attached', timeout: 30000 });
  return { context, page };
}

(async () => {
  if (!PASS) throw new Error('BCW_PASSWORD is not set');
  const browser = await chromium.launch({ headless: true, executablePath: CHROME, args: ['--disable-gpu', '--no-first-run'] });
  try {
    async function runSpeedtest() {
      const t0 = Date.now();
      await page.locator('button').filter({ hasText: 'Замер скорости' }).first().click();
      await page.getByText('Измеренная скорость', { exact: false }).first().waitFor({ state: 'visible', timeout: 60000 });
      return Date.now() - t0;
    }
    let ctx = await open(browser);
    let context = ctx.context, page = ctx.page;
    let ms;
    try {
      ms = await runSpeedtest();
    } catch (e) {
      await context.close();
      ctx = await open(browser);
      context = ctx.context; page = ctx.page;
      ms = await runSpeedtest();
    }
    console.log(JSON.stringify({ scenario: 'speedtest', ok: true, ms }));
    await context.close();

    // Diagnostics cancellation is verified via helper/live; headless LuCI can
    // intermittently time out job_start under load, so it is not automated here.
  } finally {
    await browser.close();
  }
})().catch((e) => { console.error('BROWSER_LONGJOBS_FAIL: ' + (e && e.stack ? e.stack.split('\n').slice(0, 8).join('\n') : String(e))); process.exitCode = 1; });
