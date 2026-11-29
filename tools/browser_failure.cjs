#!/usr/bin/env node
/* Deterministic failure-state browser test: invalid URL through Test Strategy. */
const { chromium } = require('playwright-core');
const BASE = (process.env.BCW_ROUTER_URL || 'http://192.168.1.1').replace(/\/$/, '');
const USER = process.env.BCW_USERNAME || 'root';
const PASS = process.env.BCW_PASSWORD || '';
const CHROME = process.env.BCW_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe';

(async () => {
  if (!PASS) throw new Error('BCW_PASSWORD is not set');
  const browser = await chromium.launch({ headless: true, executablePath: CHROME, args: ['--disable-gpu', '--no-first-run'] });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(30000);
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
    await page.locator('body[data-bcw-ready="1"]').waitFor({ state: 'attached', timeout: 30000 });

    const tile = page.locator('div.bcw-tile-btn').filter({ hasText: 'Тест стратегии' }).first();
    await tile.waitFor({ state: 'visible', timeout: 30000 });
    await tile.click();
    const input = page.locator('input[placeholder*="googlevideo"]').first();
    await input.waitFor({ state: 'visible', timeout: 10000 });
    await input.fill('https://nonexistent.invalid');

    await page.locator('button').filter({ hasText: 'Проверить доступность' }).first().click();
    await page.waitForFunction(() => {
      const t = document.body.innerText || '';
      return t.includes('Что делать') || t.includes('Не удалось выполнить проверку') || t.includes('Результаты проверки');
    }, null, { timeout: 120000 });
    const text = await page.evaluate(() => document.body.innerText);
    const mode = text.includes('Что делать') ? 'result-advice' : text.includes('Не удалось выполнить проверку') ? 'failure-modal' : 'result-modal';
    console.log(JSON.stringify({ ok: true, scenario: 'invalid-url', mode }));
  } finally {
    await context.close();
    await browser.close();
  }
})().catch((e) => { console.error('BROWSER_FAILURE_FAIL: ' + (e && e.stack ? e.stack.split('\n').slice(0, 8).join('\n') : String(e))); process.exitCode = 1; });
