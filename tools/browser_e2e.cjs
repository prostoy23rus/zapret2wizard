#!/usr/bin/env node
/* Browser E2E for the LuCI app. Each scenario runs in its own browser context
 * so a cancelled long job cannot contaminate the next check. Credentials are
 * read from env and never logged. */
const { chromium } = require('playwright-core');

const BASE = (process.env.BCW_ROUTER_URL || 'http://192.168.1.1').replace(/\/$/, '');
const USER = process.env.BCW_USERNAME || 'root';
const PASS = process.env.BCW_PASSWORD || '';
const CHROME = process.env.BCW_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const ART = process.env.BCW_ARTIFACTS || '';
const steps = [];

function fail(message) { throw new Error(message); }

async function openApp(browser, viewport) {
  const context = await browser.newContext({ viewport });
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
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.clearBrowserCache');
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  await page.goto(BASE + '/cgi-bin/luci/admin/services/blockcheckw', { waitUntil: 'domcontentloaded' });
  await page.locator('body[data-bcw-ready="1"]').waitFor({ state: 'attached', timeout: 30000 });
  return { context, page };
}

async function shot(page, name) {
  if (ART) { try { await page.screenshot({ path: ART + '/' + name + '.png', fullPage: true }); } catch (e) {} }
  steps.push(name);
}

async function scenario(browser, name, viewport, fn) {
  const { context, page } = await openApp(browser, viewport);
  try {
    await fn(page);
  } catch (e) {
    await shot(page, '99-' + name + '-failure').catch(() => {});
    throw e;
  } finally {
    await context.close();
  }
}

(async () => {
  if (!PASS) fail('BCW_PASSWORD is not set');
  const browser = await chromium.launch({ headless: true, executablePath: CHROME, args: ['--disable-gpu', '--no-first-run'] });
  try {
    await scenario(browser, 'batch-count', { width: 1280, height: 900 }, async (page) => {
      const yt = page.locator('div.bcw-tile-btn').filter({ hasText: 'YouTube' }).first();
      await yt.waitFor({ state: 'visible', timeout: 30000 });
      await yt.click();
      await page.waitForTimeout(3000);
      const ytText = await page.evaluate(() => {
        const b = Array.from(document.querySelectorAll('button')).find((x) => x.textContent.includes('Перебрать все найденные'));
        return b && b.offsetParent !== null ? b.textContent : '';
      });
      if (!/\(\d+\)/.test(ytText) || ytText.includes('(0)')) fail('YouTube batch button missing/stale: ' + ytText);
      const builtin = page.locator('div.bcw-tile-btn').filter({ hasText: 'Встроенные хосты' }).first();
      await builtin.click();
      await page.waitForTimeout(3000);
      const builtinText = await page.evaluate(() => {
        const b = Array.from(document.querySelectorAll('button')).find((x) => x.textContent.includes('Перебрать все найденные'));
        return b && b.offsetParent !== null ? b.textContent : '';
      });
      if (builtinText && builtinText === ytText) fail('stale batch button kept previous target count: ' + builtinText);
      const title = await page.locator('#bcw-results-card .bcw-card-title').first().innerText();
      if (!title) fail('results card title missing after target switch');
      await shot(page, '06-batch-count');
    });

    await scenario(browser, 'preset-theme', { width: 1280, height: 900 }, async (page) => {
      const discord = page.locator('div.bcw-tile-btn').filter({ hasText: 'Discord' }).first();
      await discord.waitFor({ state: 'visible', timeout: 30000 });
      await discord.click();
      await page.waitForTimeout(500);
      if (!(await discord.evaluate((el) => el.classList.contains('active')))) fail('Discord preset did not become active');
      await page.selectOption('#bcw-theme-select', 'light');
      await page.waitForTimeout(500);
      const applied = await page.evaluate(() => document.body.getAttribute('data-bcw-theme') || (document.querySelector('.bcw-wrapper') || {}).getAttribute?.('data-theme'));
      if (applied !== 'light') fail('light theme not applied: ' + applied);
      await page.selectOption('#bcw-theme-select', 'auto');
      await page.waitForTimeout(400);
      await shot(page, '04-preset-theme');
    });

    await scenario(browser, 'mobile', { width: 390, height: 844 }, async (page) => {
      const check = page.locator('button').filter({ hasText: 'Проверить доступность' }).first();
      await check.waitFor({ state: 'visible', timeout: 30000 });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      await shot(page, '05-mobile');
      if (overflow > 2) fail('horizontal overflow on mobile: ' + overflow + 'px');
    });

    console.log(JSON.stringify({ ok: true, steps }));
  } catch (e) {
    console.error('BROWSER_E2E_FAIL: ' + (e && e.stack ? e.stack.split('\n').slice(0, 8).join('\n') : String(e)));
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
})();
