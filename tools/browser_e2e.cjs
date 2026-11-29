#!/usr/bin/env node
/* Browser E2E for the LuCI app. Credentials come from env; never logged. */
const { chromium } = require('playwright-core');

const BASE = (process.env.BCW_ROUTER_URL || 'http://192.168.1.1').replace(/\/$/, '');
const USER = process.env.BCW_USERNAME || 'root';
const PASS = process.env.BCW_PASSWORD || '';
const CHROME = process.env.BCW_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const ART = process.env.BCW_ARTIFACTS || '';

function fail(message) { throw new Error(message); }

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
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Network.enable');
    await cdp.send('Network.clearBrowserCache');
    await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
    await page.goto(BASE + '/cgi-bin/luci/admin/services/blockcheckw', { waitUntil: 'domcontentloaded' });
    await page.locator('body[data-bcw-ready="1"]').waitFor({ state: 'attached', timeout: 30000 });
    const check = page.locator('button').filter({ hasText: 'Проверить доступность' }).first();
    await check.waitFor({ state: 'visible', timeout: 30000 });
    await shot('01-page');

    // Real cancellation: diagnostics runs selftest long enough; no synthetic delays.
    await page.locator('button').filter({ hasText: 'Диагностика' }).first().click();
    await page.getByText('Диагностика службы', { exact: false }).first().waitFor({ state: 'visible', timeout: 30000 });
    const cancel = page.locator('button').filter({ hasText: 'Отменить' }).first();
    await cancel.waitFor({ state: 'attached', timeout: 20000 });
    await shot('02-running');
    await cancel.click({ force: true });
    await page.getByText('Проверка отменена', { exact: true }).first().waitFor({ state: 'visible', timeout: 30000 });
    await shot('03-cancelled');
    await page.locator('button').filter({ hasText: 'Закрыть' }).last().click();
    await page.waitForTimeout(400);

    // Limited HTTP speed sample must produce a result modal.
    await page.locator('button').filter({ hasText: 'Замер скорости' }).first().click();
    await page.getByText('Измеренная скорость', { exact: false }).first().waitFor({ state: 'visible', timeout: 90000 });
    await shot('05-speedtest');
    await page.locator('button').filter({ hasText: 'Закрыть' }).last().click();
    await page.waitForTimeout(400);

    // Preset + theme controls.
    const discordTile = page.locator('div.bcw-tile-btn').filter({ hasText: 'Discord' }).first();
    await discordTile.waitFor({ state: 'visible', timeout: 30000 });
    await discordTile.click();
    await page.waitForTimeout(500);
    if (!(await discordTile.evaluate((el) => el.classList.contains('active')))) fail('Discord preset did not become active');
    await page.selectOption('#bcw-theme-select', 'light');
    await page.waitForTimeout(500);
    const applied = await page.evaluate(() => document.body.getAttribute('data-bcw-theme') || (document.querySelector('.bcw-wrapper') || {}).getAttribute?.('data-theme'));
    if (applied !== 'light') fail('light theme not applied: ' + applied);
    await page.selectOption('#bcw-theme-select', 'auto');
    await page.waitForTimeout(400);
    await shot('07-preset-theme');

    // Mobile viewport smoke.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator('body[data-bcw-ready="1"]').waitFor({ state: 'attached', timeout: 30000 });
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
