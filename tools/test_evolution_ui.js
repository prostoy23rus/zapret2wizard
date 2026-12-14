#!/usr/bin/env node
'use strict';
// Offline Node VM regression test for actual Evolution & L1/L2 Memory UI code in main.js.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');

const source = fs.readFileSync(
  path.join(__dirname, '../openwrt/luci-app-blockcheckw/root/www/luci-static/resources/view/blockcheckw/main.js'),
  'utf8'
);

const ljtStart = source.indexOf('function longJobTitle(args) {');
const ljtEnd = source.indexOf('\nfunction removeLongJobButton()', ljtStart);
assert(ljtStart > 0 && ljtEnd > ljtStart, 'cannot slice longJobTitle from main.js');
const longJobSlice = source.slice(ljtStart, ljtEnd);

const evoStart = source.indexOf('\t\tvar memoryPanelRefresh = null;');
const evoEnd = source.indexOf('\n\t\t// -------- Проверка YouTube', evoStart);
assert(evoStart > 0 && evoEnd > evoStart, 'cannot slice Evolution/Memory UI from main.js');
const evoSlice = source.slice(evoStart, evoEnd);

async function flushMicrotasks(n = 20) {
  for (let i = 0; i < n; i++) {
    await Promise.resolve();
  }
}

function makeHarness(handlers) {
  const byId = new Map();
  const modals = [];
  const notices = [];
  const timers = [];
  let nextTimerId = 1;
  const storage = Object.create(null);

  function createEl(tag, attrs, children) {
    const listeners = Object.create(null);
    const classes = new Set();
    let _innerHTML = '';
    const el = {
      tagName: String(tag || 'div').toUpperCase(),
      attrs: attrs ? { ...attrs } : {},
      children: [],
      parentNode: null,
      style: {},
      disabled: !!(attrs && attrs.disabled),
      checked: !!(attrs && (attrs.checked === true || attrs.checked === 'checked')),
      value: (attrs && attrs.value != null) ? String(attrs.value) : '',
      textContent: '',
      classList: {
        add(c) { classes.add(c); },
        remove(c) { classes.delete(c); },
        toggle(c, force) {
          if (force === undefined) {
            if (classes.has(c)) classes.delete(c); else classes.add(c);
          } else if (force) classes.add(c);
          else classes.delete(c);
        },
        contains(c) { return classes.has(c); }
      },
      setAttribute(k, v) { el.attrs[k] = String(v); },
      appendChild(ch) {
        if (ch == null) return null;
        if (typeof ch === 'string' || typeof ch === 'number') {
          el.textContent += String(ch);
          return ch;
        }
        ch.parentNode = el;
        el.children.push(ch);
        return ch;
      },
      removeChild(ch) {
        const idx = el.children.indexOf(ch);
        if (idx >= 0) el.children.splice(idx, 1);
        if (ch) ch.parentNode = null;
        return ch;
      },
      get firstChild() { return el.children[0] || null; },
      get innerHTML() { return _innerHTML; },
      set innerHTML(v) {
        _innerHTML = String(v || '');
        if (_innerHTML === '') el.children.length = 0;
      },
      addEventListener(ev, fn) {
        (listeners[ev] = listeners[ev] || []).push(fn);
      },
      trigger(ev, payload) {
        if (el.disabled && ev === 'click') return;
        const list = listeners[ev] || [];
        for (const fn of list) fn.call(el, payload || {});
        if (ev === 'click' && typeof el._onClickAttr === 'function') {
          el._onClickAttr.call(el, payload || {});
        }
      },
      click() { el.trigger('click'); },
      focus() {},
      select() {},
      remove() {
        if (el.parentNode) el.parentNode.removeChild(el);
      },
      querySelector() { return null; }
    };

    if (attrs && attrs.class) {
      String(attrs.class).split(/\s+/).filter(Boolean).forEach(c => classes.add(c));
    }
    if (attrs && attrs.id) {
      el.id = attrs.id;
      byId.set(attrs.id, el);
    }
    if (attrs && typeof attrs.click === 'function') {
      el._onClickAttr = attrs.click;
    }

    const addChild = (c) => {
      if (c == null) return;
      if (Array.isArray(c)) {
        c.forEach(addChild);
      } else if (typeof c === 'string' || typeof c === 'number') {
        el.textContent += String(c);
      } else {
        el.appendChild(c);
      }
    };
    addChild(children);
    if (el.tagName === 'SELECT' && !el.value) {
      const firstOpt = el.children.find(c => c && c.tagName === 'OPTION');
      if (firstOpt) el.value = firstOpt.value;
    }
    return el;
  }

  function findAll(root, pred, out = []) {
    if (!root || typeof root !== 'object') return out;
    if (pred(root)) out.push(root);
    if (Array.isArray(root.children)) {
      for (const ch of root.children) findAll(ch, pred, out);
    }
    return out;
  }

  function findBtn(root, substr) {
    return findAll(root, n => n.tagName === 'BUTTON' && String(n.textContent).includes(substr))[0] || null;
  }

  const context = {
    HELPER_BIN: '/usr/bin/blockcheckw-helper',
    targetSectionCard: null,
    unifiedScanCard: null,
    historyCard: null,
    logCard: null,
    PRESET_DEFS: {
      preset_youtube: { name: 'YouTube', domain: 'www.youtube.com' },
      preset_discord: { name: 'Discord', domain: 'discord.com' },
      builtin: { name: 'Builtin', domain: 'rutracker.org' }
    },
    E: createEl,
    document: {
      getElementById: (id) => byId.get(id) || null,
      createElement: (tag) => createEl(tag, {}, []),
      body: createEl('body', {}, []),
      execCommand: () => true
    },
    localStorage: {
      getItem: (k) => (k in storage ? storage[k] : null),
      setItem: (k, v) => { storage[k] = String(v); }
    },
    URL: {
      createObjectURL: () => 'blob:mock',
      revokeObjectURL: () => {}
    },
    Blob: function MockBlob(parts) { this.parts = parts; },
    Date,
    Math,
    JSON,
    parseInt,
    isNaN,
    String,
    Array,
    Object,
    Promise,
    Error,
    parseHelperJson: (res) => {
      try { return JSON.parse(String((res && res.stdout) || '').trim() || 'null'); } catch { return null; }
    },
    makeToggleSwitch(initial, onChange, label) {
      let cur = !!initial;
      const el = createEl('span', { role: 'switch', 'aria-label': label || '' }, []);
      el.setChecked = (v) => { cur = !!v; if (onChange) onChange(cur); };
      el.setSilent = (v) => { cur = !!v; };
      el.getChecked = () => cur;
      el.click = () => el.setChecked(!cur);
      return el;
    },
    bcwShowModal(title, body, footerBtns) {
      const m = {
        title,
        body: createEl('div', {}, body || []),
        footer: createEl('div', {}, footerBtns || [])
      };
      modals.push(m);
      return m;
    },
    ui: {
      hideModal() { modals.pop(); },
      addNotification: (_n, node, kind) => notices.push({ text: node ? node.textContent : '', kind })
    },
    fs: {
      exec(bin, args) {
        if (handlers.exec) return handlers.exec(bin, args);
        return Promise.resolve({ stdout: '{}' });
      },
      read(file) {
        if (handlers.read) return handlers.read(file);
        return Promise.resolve('');
      },
      write(file, text) {
        if (handlers.write) return handlers.write(file, text);
        return Promise.resolve();
      }
    },
    runLongHelper(args, tmo) {
      if (handlers.runLongHelper) return handlers.runLongHelper(args, tmo);
      return Promise.resolve({ stdout: '{}', code: 0 });
    },
    startApplyCore(target, args) {
      if (handlers.startApplyCore) return handlers.startApplyCore(target, args);
      return Promise.resolve({ success: true, all_ok: true });
    },
    setTimeout(fn, ms) {
      const id = nextTimerId++;
      timers.push({ id, fn, ms, cleared: false });
      return id;
    },
    clearTimeout(id) {
      for (const t of timers) {
        if (t.id === id) t.cleared = true;
      }
    }
  };

  vm.runInNewContext(
    longJobSlice + '\n' + evoSlice + '\nthis.__evoPanel = mainTabPanels["evolve"];',
    context
  );

  return {
    context,
    evoPanel: context.__evoPanel,
    byId,
    modals,
    notices,
    timers,
    findAll,
    findBtn,
    async runTimers(filterMs) {
      const active = timers.filter(t => !t.cleared && (filterMs == null || t.ms === filterMs));
      active.forEach(t => { t.cleared = true; });
      for (const t of active) t.fn();
      await flushMicrotasks();
    }
  };
}

(async () => {
  const execCalls = [];
  const longCalls = [];
  let statusQueue = [];
  let suggestionResp = { exists: false };

  const h = makeHarness({
    exec(_bin, args) {
      execCalls.push(args);
      const cmd = args[0];
      if (cmd === 'memory_dump') {
        return Promise.resolve({
          stdout: JSON.stringify({
            domains: { 'www.youtube.com': { recipe: '--payload=tls_client_hello --lua-desync=multisplit:pos=1', verified: true } },
            subnets: {},
            recipes: {},
            banned: { 'www.youtube.com': [{ h: 'h1', args: '--foo', ts: 1796767000 }] }
          })
        });
      }
      if (cmd === 'memory_unban_all') {
        return Promise.resolve({ stdout: JSON.stringify({ ok: true, cleared: 1 }) });
      }
      if (cmd === 'evolve_start') {
        return Promise.resolve({ stdout: JSON.stringify({ success: true, target: args[1], confirm: Number(args[2]), id: '9001' }) });
      }
      if (cmd === 'evolve_status') {
        const next = statusQueue.length ? statusQueue.shift() : { provider: 'AS25490', running: false, total_genomes: 0, history: [], top: [], log_age_sec: 999 };
        if (next instanceof Error) return Promise.reject(next);
        if (typeof next === 'string') return Promise.resolve({ stdout: next });
        return Promise.resolve({ stdout: JSON.stringify(next) });
      }
      if (cmd === 'evolve_suggestion') {
        return Promise.resolve({ stdout: JSON.stringify(suggestionResp) });
      }
      if (cmd === 'evolve_night_get') {
        return Promise.resolve({ stdout: JSON.stringify({ enabled: false, hour: '4', minute: '0', targets: 'preset_youtube' }) });
      }
      if (cmd === 'evolve_night_set') {
        return Promise.resolve({ stdout: JSON.stringify({ success: true }) });
      }
      if (cmd === 'catalog_publish') {
        return Promise.resolve({
          stdout: JSON.stringify({
            ok: true,
            asn: 'AS25490',
            count: 3,
            target: 'genomes/AS25490.json',
            sha256: 'abcdef1234567890abcdef',
            index_entry: { file: 'AS25490.json', provider: 'AS25490', count: 3, exported_at: 1796767000 },
            content: '{"asn":"AS25490","genomes":[]}'
          })
        });
      }
      if (cmd === 'evolve_stop') {
        return Promise.resolve({ stdout: JSON.stringify({ stopped: true }) });
      }
      return Promise.resolve({ stdout: '{}' });
    },
    read(file) {
      if (file === '/tmp/bcw_evolve.log') return Promise.resolve('[00:01:02] == TLS-проба ==\n[00:01:05] кандидат 2/12');
      return Promise.resolve('');
    },
    runLongHelper(args, tmo) {
      longCalls.push({ args, tmo });
      if (args[0] === 'catalog_fetch' && args.length === 1) {
        return Promise.resolve({ stdout: JSON.stringify({ ok: false, error: 'нет данных', available: 'AS12389,AS25490' }), code: 1 });
      }
      if (args[0] === 'catalog_fetch' && args[1] === 'as25490') {
        return Promise.resolve({ stdout: JSON.stringify({ ok: true, imported: 3, total: 3 }), code: 0 });
      }
      if (args[0] === 'genome_apply') {
        return Promise.resolve({ stdout: JSON.stringify({ ok: true, applied: true }), code: 0 });
      }
      if (args[0] === 'catalog_upload') {
        return Promise.resolve({ stdout: JSON.stringify({ ok: true, asn: 'AS25490', count: 1, queued: true }), code: 0 });
      }
      if (args[0] === 'fix_ytapi') {
        return Promise.reject(new Error('rpc timeout'));
      }
      return Promise.resolve({ stdout: '{}', code: 0 });
    }
  });

  // 1. Lazy memory load
  assert.equal(execCalls.filter(a => a[0] === 'memory_dump').length, 0, 'buildMemoryPanel must not auto-call memory_dump on initial build');
  h.context.memoryPanelRefresh();
  await flushMicrotasks();
  assert.equal(execCalls.filter(a => a[0] === 'memory_dump').length, 1);
  console.log('PASS: lazy memory_dump avoids eager load and responds to refresh');

  // 2. Start -> 4s poll -> live buttons -> finish -> suggestion modal + auto memory refresh
  const confirmSw = h.findAll(h.evoPanel, n => n.tagName === 'SPAN' && n.attrs.role === 'switch')[0];
  confirmSw.click();
  assert.equal(h.context.evoConfirm, true);

  statusQueue.push(
    {
      provider: 'AS25490',
      running: true,
      phase: 'TLS-проба',
      progress_done: 2,
      progress_total: 12,
      total_genomes: 1,
      log_age_sec: 1,
      history: [],
      top: [{ id: '1cd7504f', args: '--payload=tls_client_hello --lua-desync=multisplit:pos=1', ok: 6, fail: 0, stability: 100, best: 872411, last: 1796767000 }]
    },
    {
      provider: 'AS25490',
      running: false,
      total_genomes: 2,
      log_age_sec: 999,
      history: [{ ts: 1796767100, generated: 12, crossed: 2, exploit: 1, stable: 1, total: 2, applied: '--payload=tls_client_hello --lua-desync=multisplit:pos=midsld' }],
      top: [{ id: '1cd7504f', args: '--payload=tls_client_hello --lua-desync=multisplit:pos=1', ok: 6, fail: 0, stability: 100, best: 872411, last: 1796767000 }]
    }
  );
  suggestionResp = {
    exists: true,
    target: 'preset_youtube',
    args: '--payload=tls_client_hello --lua-desync=multisplit:pos=midsld',
    bytes: 524288,
    stable: 1,
    checked: 3
  };

  h.context.evoStartBtn.click();
  await flushMicrotasks();
  assert.equal(h.context.evoStartBtn.disabled, true, 'startBtn must stay disabled after launch');
  assert.equal(h.context.evoStopBtn.disabled, false, 'stopBtn must enable after launch');

  const memCountBeforeDone = execCalls.filter(a => a[0] === 'memory_dump').length;
  await h.runTimers(1500);
  const summaryEl = h.byId.get('bcw-evo-summary');
  assert(summaryEl.textContent.includes('TLS-проба (2/12)'), 'live phase must render: ' + summaryEl.textContent);
  assert.equal(h.context.evoStartBtn.disabled, true);
  assert.equal(h.context.evoStopBtn.disabled, false);
  assert(h.timers.some(t => !t.cleared && t.ms === 4000), '4s refreshEvolution timer must be scheduled');
  assert.equal(h.byId.get('bcw-evo-logwrap').style.display, '');
  assert(h.byId.get('bcw-evo-log').textContent.includes('кандидат 2/12'));

  await h.runTimers(4000);
  assert.equal(h.context.evoStopBtn.disabled, true, 'stopBtn disables when finished');
  assert.equal(h.context.evoStartBtn.disabled, false, 'startBtn re-enables when finished');
  assert.equal(execCalls.filter(a => a[0] === 'memory_dump').length, memCountBeforeDone + 1, 'memoryPanelRefresh must run on completion');
  assert.equal(h.modals[h.modals.length - 1].title, 'Найдена стратегия — применить?');
  h.context.ui.hideModal();
  console.log('PASS: start -> 4s live polling -> button states -> suggestion modal -> memory refresh');

  // 3. Corrupt genomes.json banner
  statusQueue.push({ provider: 'AS25490', running: false, corrupt: true, total_genomes: 0, history: [], top: [], log_age_sec: 999 });
  h.context.refreshEvolution();
  await flushMicrotasks();
  assert(summaryEl.textContent.includes('повреждённый genomes.json'), 'corrupt notice missing: ' + summaryEl.textContent);
  console.log('PASS: corrupt genomes.json warning displayed in summary');

  // 4. Scheduled training modal (--enabled checkbox + time input)
  const nightBtn = h.findBtn(h.evoPanel, '🗓 Обучение');
  nightBtn.click();
  await flushMicrotasks();
  const nightModal = h.modals[h.modals.length - 1];
  assert.equal(nightModal.title, '🗓 Обучение по расписанию');
  const nightCbs = h.findAll(nightModal.body, n => n.tagName === 'INPUT' && n.attrs.type === 'checkbox');
  assert.equal(nightCbs[0].checked, false, 'cron_evolve checkbox must reflect enabled:false');
  nightCbs[0].checked = true;
  const timeInput = h.findAll(nightModal.body, n => n.tagName === 'INPUT' && n.attrs.type === 'time')[0];
  assert(timeInput && timeInput.value === '04:00', 'time input must default to 04:00, got ' + (timeInput && timeInput.value));
  const saveNightBtn = nightModal.footer.children.find(b => b.textContent.includes('Сохранить'));
  saveNightBtn.click();
  await flushMicrotasks();
  const setCall = execCalls.find(a => a[0] === 'evolve_night_set');
  assert.deepEqual(Array.from(setCall || []), ['evolve_night_set', '--enabled', '1', '4', '0', 'preset_youtube']);
  console.log('PASS: scheduled training modal toggles cron_evolve via --enabled and preserves time');

  // 5. Catalog by ASN (runLongHelper + available ASNs + manual fetch)
  const catalogBtn = h.findBtn(h.evoPanel, 'Каталог по ASN');
  catalogBtn.click();
  await flushMicrotasks();
  assert.deepEqual({ args: Array.from(longCalls[0].args), tmo: longCalls[0].tmo }, { args: ['catalog_fetch'], tmo: 90 });
  const catModal = h.modals[h.modals.length - 1];
  assert.equal(catModal.title, '🌐 Каталог геномов');
  assert(catModal.body.children[2].textContent.includes('Доступны в каталоге: AS12389,AS25490'));
  const asnInput = h.findAll(catModal.body, n => n.tagName === 'INPUT')[0];
  asnInput.value = 'as25490';
  const loadCatBtn = catModal.footer.children.find(b => b.textContent.includes('Загрузить'));
  loadCatBtn.click();
  await flushMicrotasks();
  assert.deepEqual({ args: Array.from(longCalls[1].args), tmo: longCalls[1].tmo }, { args: ['catalog_fetch', 'as25490'], tmo: 90 });
  console.log('PASS: catalog_fetch uses runLongHelper and shows available ASNs on miss');

  // 6. Publish modal & Genome apply modal
  const publishBtn = h.findBtn(h.evoPanel, 'Опубликовать в каталог');
  publishBtn.click();
  await flushMicrotasks();
  const pubModal = h.modals[h.modals.length - 1];
  assert.equal(pubModal.title, '📤 Публикация в каталог (AS25490)');
  const tas = h.findAll(pubModal.body, n => n.tagName === 'TEXTAREA');
  assert(tas[1].textContent.includes('"file": "AS25490.json"'), 'index_entry must use AS25490.json');
  h.context.ui.hideModal();

  statusQueue.push({
    provider: 'AS25490',
    running: false,
    total_genomes: 2,
    by_target: { preset_youtube: 1, preset_discord: 1 },
    history: [],
    top: [
      { id: '1cd7504f', target: 'preset_youtube', args: '--payload=tls_client_hello --lua-desync=multisplit:pos=1', ok: 6, fail: 0, stability: 100, best: 872411, last: 1796767000 },
      { id: '2de8605a', target: 'preset_discord', args: '--payload=tls_client_hello --lua-desync=fake:blob=fake_default_tls', ok: 4, fail: 0, stability: 100, best: 512000, last: 1796767100 }
    ],
    log_age_sec: 999
  });
  h.context.refreshEvolution();
  await flushMicrotasks();
  const filterPills = h.findAll(h.byId.get('bcw-evo-filter-pills'), n => n.tagName === 'BUTTON');
  assert(filterPills.some(b => b.textContent.includes('Все (2)')), 'filter bar must show Все (2)');
  const discordFilterBtn = filterPills.find(b => b.textContent.includes('Discord'));
  assert(discordFilterBtn, 'filter bar must include Discord preset pill');
  discordFilterBtn.click();
  await flushMicrotasks();
  const topBox = h.byId.get('bcw-evo-top');
  const filteredRows = h.findAll(topBox, n => n.tagName === 'TD' && typeof n._onClickAttr === 'function');
  assert.equal(filteredRows.length, 1, 'Discord filter pill must show only Discord genome');
  filteredRows[0].click();
  const genomeModal = h.modals[h.modals.length - 1];
  assert.equal(genomeModal.title, '🧬 Стратегия генома');
  const applyGenomeBtn = genomeModal.footer.children.find(b => b.textContent.includes('Применить'));
  assert(applyGenomeBtn.textContent.includes('Discord'), 'genome modal must target preset_discord');
  applyGenomeBtn.click();
  await flushMicrotasks();
  assert.deepEqual({ args: Array.from(longCalls[2].args), tmo: longCalls[2].tmo }, { args: ['genome_apply', '2de8605a', 'preset_discord'], tmo: 180 });
  console.log('PASS: publish modal, preset genome filter pills, and targeted genome_apply work');

  // 7. longJobTitle mappings including Tier-3 repair_now
  assert.equal(h.context.longJobTitle(['fix_ytapi', '--deep']), 'починку API YouTube');
  assert.equal(h.context.longJobTitle(['repair_now']), 'авторемонт сервиса');
  assert.equal(h.context.longJobTitle(['genome_apply']), 'применение генома');
  assert.equal(h.context.longJobTitle(['catalog_fetch']), 'загрузку каталога');
  assert.equal(h.context.longJobTitle(['evolve_import']), 'импорт геномов');
  assert.equal(h.context.longJobTitle(['catalog_upload']), 'загрузку геномов на GitHub');
  console.log('PASS: longJobTitle maps actions including repair_now and fix_ytapi');

  // 8. Polling resilience on transient RPC reject and empty stdout
  h.timers.forEach(t => { t.cleared = true; });
  h.context.lastEvoRunning = true;
  h.context.evoPollRetry = 0;
  statusQueue.push(
    new Error('rpc timeout'),
    '',
    { provider: 'AS25490', running: true, phase: 'тест стабильности 2/3', progress_done: 3, progress_total: 12, log_age_sec: 1, history: [], top: [], total_genomes: 1 }
  );
  h.context.refreshEvolution();
  await flushMicrotasks();
  assert.equal(h.context.evoPollRetry, 1);
  assert(h.timers.some(t => !t.cleared && t.ms === 5000), '5s retry timer must be scheduled after RPC error');
  await h.runTimers(5000);
  assert.equal(h.context.evoPollRetry, 2);
  assert(h.timers.some(t => !t.cleared && t.ms === 4000), '4s retry timer must be scheduled after empty stdout');
  await h.runTimers(4000);
  assert.equal(h.context.evoPollRetry, 0, 'evoPollRetry must reset after valid status');
  assert(summaryEl.textContent.includes('тест стабильности 2/3 (3/12)'), 'recovered phase missing: ' + summaryEl.textContent);
  console.log('PASS: refreshEvolution recovers from transient RPC errors and empty responses');

  // 9. GitHub direct upload modal & auto-upload toggle
  const autoUpSw = h.findAll(h.evoPanel, n => n.tagName === 'SPAN' && n.attrs.role === 'switch')[1];
  assert(autoUpSw, 'auto-upload switch must exist');
  autoUpSw.click();
  await flushMicrotasks();
  const cfgSetCall = execCalls.find(a => a[0] === 'catalog_upload_config_set' && a[1] === '--auto-upload');
  assert.deepEqual(Array.from(cfgSetCall || []), ['catalog_upload_config_set', '--auto-upload', '1']);

  publishBtn.click();
  await flushMicrotasks();
  const pubModal2 = h.modals[h.modals.length - 1];
  const urlInp = h.findAll(pubModal2.body, n => n.tagName === 'INPUT')[0];
  urlInp.value = 'https://relay.example.workers.dev/v1/genomes';
  const ghUploadBtn = pubModal2.footer.children.find(b => b.textContent.includes('Загрузить на GitHub'));
  assert(ghUploadBtn, 'GitHub upload button must exist in publish modal');
  ghUploadBtn.click();
  await flushMicrotasks();
  const upCall = longCalls.find(c => c.args[0] === 'catalog_upload');
  assert(upCall, 'catalog_upload must run via runLongHelper');
  assert.deepEqual(Array.from(upCall.args), ['catalog_upload', '--url', 'https://relay.example.workers.dev/v1/genomes']);
  assert.equal(upCall.tmo, 60);
  console.log('PASS: GitHub publish button & auto-upload toggle call catalog_upload and catalog_upload_config_set');

  // 10. v0.51.2 UX cleanup: human provider label, no youtubei target, no dead history panel, unban_all button
  assert.equal(h.byId.get('bcw-evo-hist'), undefined, 'dead История поколений panel must be removed');
  const tgtOpts = h.findAll(h.byId.get('bcw-evo-target'), n => n.tagName === 'OPTION').map(o => o.attrs.value);
  assert(!tgtOpts.includes('preset_youtubei'), 'preset_youtubei must not appear in Evolution targets');
  statusQueue.push({
    provider: 'AS12389_PJSC_Rostelecom_37.78.194.157_Krasnodar_sni_blocked',
    running: false,
    total_genomes: 0,
    log_age_sec: 999,
    top: [],
    nightly_last: { ts: 1796767000, result: 'skipped', reason: 'service healthy', target: 'preset_youtube', mode: 'weekly' }
  });
  h.context.refreshEvolution();
  await flushMicrotasks();
  assert(summaryEl.textContent.includes('PJSC Rostelecom (AS12389)'), 'provider must format cleanly: ' + summaryEl.textContent);
  assert(!summaryEl.textContent.includes('37.78.194.157'), 'provider summary must not leak IP: ' + summaryEl.textContent);
  assert(summaryEl.textContent.includes('сервис здоров'), 'nightly_last skip reason must render: ' + summaryEl.textContent);
  assert.equal(h.context.evoStopBtn.style.display, 'none', 'stopBtn must be hidden when idle');
  const unbanBtn = h.findBtn(h.evoPanel, 'Сбросить баны');
  assert(unbanBtn, 'unban_all button must render in L1/L2 memory panel');
  unbanBtn.click();
  await flushMicrotasks();
  assert(execCalls.some(a => a[0] === 'memory_unban_all'), 'clicking Сбросить баны must call memory_unban_all');
  console.log('PASS: v0.51.2 Evolution UX (clean provider, hidden idle stopBtn, no youtubei, unban_all)');
})().catch(err => {
  console.error(err);
  process.exitCode = 1;
});
