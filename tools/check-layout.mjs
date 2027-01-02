#!/usr/bin/env node
/**
 * The docks layout (src/ui/docks) on a real page, at a laptop's, a desktop's and a big screen's size, in English and
 * German, on every tab: no bar runs over or cuts a word, every word can be read on what is behind it, no dock lies on the view, the view fills the room that is
 * left, every section and control of the side panel is on one of the inspector's pages, and going to the classic layout and back keeps the engine, the data, the camera and the playhead.
 * Made-up data only. Exits 1 when something is wrong.
 *
 *   node tools/demo-data.mjs                                  once: the demo tables in tools/.shots/demo
 *   npx vite --port 5297 --strictPort --host 127.0.0.1
 *   node tools/check-layout.mjs http://127.0.0.1:5297/ [--gpu] [--sizes 1280,1366,1600] [--langs en,de] [--tabs heat,match] [--theme light]
 *
 * Frame times instead, the classic layout against the docks: the heatmap of ten million rows from thousands of
 * matches with the camera going round, and a match played back. Alternating, so both see the same computer; --uncapped
 * runs without a screen's 60 Hz, so work shows that it would hide. Needs --gpu to say anything:
 * Says on which card and renderer it ran, and of the frames over 25 ms how much was script, layout and paint of the
 * page; what is left was waiting for the graphics card.
 *   node tools/check-layout.mjs http://127.0.0.1:5297/ --gpu --frames [--webgpu] [--rows 10000000]
 *
 * Pictures go to the folder in HEAT3D_SHOTS (none when unset).
 */
import { mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from './browser-guard.mjs';

const url = process.argv[2];
if (!url || url.startsWith('--')) {
  console.log('usage: node tools/check-layout.mjs <dev server address> [--gpu] [--sizes 1366,1600] [--langs en,de] [--tabs heat,match]');
  process.exit(2);
}
const arg = (n, d) => (process.argv.includes(n) ? process.argv[process.argv.indexOf(n) + 1].split(',') : d);
const SIZES = [[1280, 720], [1366, 768], [1600, 900], [2560, 1440]].filter(([w]) => arg('--sizes', ['1366', '1600', '2560']).includes(String(w)));
const LANGS = arg('--langs', ['en', 'de']);
const TABS = arg('--tabs', ['heat', 'match', 'race', 'plan', 'vehicle', 'globe']);
/** Messages by language, to tell English words left standing in another language's page. */
const words = (l) => {
  const at = resolve(import.meta.dirname, '..', 'src', 'i18n', 'locales', l);
  return Object.assign({}, ...readdirSync(at).map((f) => JSON.parse(readFileSync(resolve(at, f), 'utf8'))));
};
const english = words('en');
/** English messages that read otherwise in German, by their text: none may be on a German page. */
const german = words('de');
const own = new Set(Object.values(german));
const LEFT = Object.entries(english).filter(([k, v]) => german[k] !== v && !v.includes('{') && /\p{L}{2}/u.test(v) && v.length > 3 && !own.has(v)).map(([, v]) => v);
const DEMO = resolve(import.meta.dirname, '.shots', 'demo');
const dir = process.env.HEAT3D_SHOTS;
if (dir) mkdirSync(dir, { recursive: true });

let failed = 0;
const check = (name, ok, detail = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` - ${detail}` : ''}`);
};

const THEME = arg('--theme', ['dark'])[0];
const WEBGPU = process.argv.includes('--webgpu');
const GL = process.argv.includes('--gpu') ? ['--use-angle=d3d11', '--ignore-gpu-blocklist'] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
const FRAMES = process.argv.includes('--frames');
const FREE = FRAMES && process.argv.includes('--uncapped') ? ['--disable-gpu-vsync', '--disable-frame-rate-limit'] : [];
const browser = await chromium.launch({ headless: true, ...(WEBGPU ? { channel: 'chromium' } : {}), args: [...FREE, ...(WEBGPU ? ['--enable-unsafe-webgpu'] : []), '--renderer-process-limit=2', '--num-raster-threads=2', '--host-resolver-rules=MAP *.workers.dev ~NOTFOUND', ...GL] });

/** Frame times with the camera going round for `ms`: the middle, the 99th of 100 and the worst, and the long tasks. */
const frames = (ms) =>
  new Promise((done) => {
    const e = window.__3dheat_engine;
    const at = [];
    // The browser's own account of each frame over 50 ms: which script, and how long its layout and paint were.
    let long = 0;
    let layout = 0;
    const scripts = new Map();
    const seen = new PerformanceObserver((l) => {
      for (const x of l.getEntries()) {
        long++;
        if (x.styleAndLayoutStart) layout += x.startTime + x.duration - x.styleAndLayoutStart;
        for (const s of x.scripts ?? []) {
          const k = `${s.sourceURL.split('/').pop().split('?')[0]}:${s.sourceFunctionName || s.invoker}`;
          scripts.set(k, (scripts.get(k) ?? 0) + s.duration);
        }
      }
    });
    seen.observe({ type: 'long-animation-frame' });
    // The page's own work in each frame (every animation callback), and the card's where it can be timed (`?gpuprof`).
    const raf = window.requestAnimationFrame;
    const work = new Map();
    window.requestAnimationFrame = (f) =>
      raf.call(window, (t) => {
        const a = performance.now();
        f(t);
        work.set(t, (work.get(t) ?? 0) + performance.now() - a);
      });
    const gpu = e.renderer?.prof?.frames;
    const gpuFrom = gpu?.n ?? 0;
    let last = performance.now();
    const end = last + ms;
    const tick = () => {
      const now = performance.now();
      at.push(now - last);
      last = now;
      e.camera.yaw += 0.004;
      e.requestRender?.();
      if (now < end) return requestAnimationFrame(tick);
      seen.disconnect();
      window.requestAnimationFrame = raf;
      const top = (list) => ((s) => (s.length ? [0.5, 0.99, 1].map((f) => Math.round(s[Math.min(s.length - 1, Math.floor(s.length * f))] * 10) / 10).join('/') : '-'))([...list].sort((a, b) => a - b));
      const took = `the page's work ${top(work.values())} ms, the card's ${gpu ? top(gpu.ms.slice(0, Math.min(gpu.n - gpuFrom, gpu.ms.length))) : '-'} ms (middle/99th/worst)`;
      at.sort((a, b) => a - b);
      const q = (f) => Math.round(at[Math.min(at.length - 1, Math.floor(at.length * f))] * 10) / 10;
      const slow = [...scripts].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k, v]) => `${k} ${Math.round(v)} ms`);
      const live = window.__3dheat_engine.live;
      done({ took, late: at.filter((x) => x > 25).length, layout: Math.round(layout), slow, card: `${live.gpuName} (${live.backend})`, drawn: `${live.splats} rows drawn, spots at ${live.heatScale} of the size`, frames: at.length, p50: q(0.5), p99: q(0.99), max: q(1), long });
    };
    requestAnimationFrame(tick);
  });

async function frameTimes() {
  const p = await (await browser.newContext({ viewport: { width: 1600, height: 900 } })).newPage();
  await p.goto(`${url}?layout=classic${WEBGPU ? '&backend=webgpu&gpuprof' : ''}`, { waitUntil: 'load' });
  await p.waitForFunction(() => !!window.__3dheat_engine && !!window.__3dheat, null, { timeout: 120_000 });
  await p.evaluate(async (rows) => (await import('/src/data/perfData.ts')).generatePerfData({ rows }), Number(arg('--rows', ['10000000'])[0]));
  for (const tab of ['heat', 'match']) {
    await p.evaluate((t) => window.__3dheat.useStore.getState().setMode(t), tab);
    await p.waitForTimeout(4000);
    if (tab === 'match') await p.evaluate(() => window.__3dheat.useStore.getState().setPlaying(true));
    const got = { classic: [], docks: [] };
    for (let round = 0; round < 6; round++) {
      const l = round % 2 ? 'docks' : 'classic';
      await p.evaluate(async (l) => (await window.__3dheat.modules['ui/shell/shellStore']()).useShell.getState().setLayout(l), l);
      await p.waitForTimeout(1200);
      got[l].push(await p.evaluate(frames, 6000));
    }
    const mid = (l, k) => got[l].map((g) => g[k]).sort((a, b) => a - b)[1];
    for (const l of ['classic', 'docks']) console.log(`     ${tab} ${l}: ${got[l].map((g) => `p50 ${g.p50} p99 ${g.p99} max ${g.max} ms, ${g.late} of ${g.frames} over 25 ms`).join(' | ')}`);
    for (const l of ['classic', 'docks']) console.log(`     ${tab} ${l}, last run: ${got[l][2].card}; ${got[l][2].drawn}; ${got[l][2].took}; page layout and paint in long frames ${got[l][2].layout} ms; scripts ${got[l][2].slow.join(', ') || 'none'}`);
    // The middle run of three each. 1.5 ms: what the same layout differs from itself by on a busy computer.
    check(`${tab}: the docks' 99th frame is no slower`, mid('docks', 'p99') <= mid('classic', 'p99') * 1.15 + 1.5, `${mid('docks', 'p99')} ms, classic ${mid('classic', 'p99')} ms`);
    check(`${tab}: nor the worst one`, mid('docks', 'max') <= Math.max(mid('classic', 'max') * 1.3 + 4, 16.7), `${mid('docks', 'max')} ms, classic ${mid('classic', 'max')} ms`);
  }
}

/** What is wrong with the bars as drawn now: read from the page, so it holds for any language and data. */
const bars = () => {
  const out = [];
  const shown = (el) => el.getClientRects().length > 0;
  const stage = document.querySelector('.stage').getBoundingClientRect();
  for (const sel of ['.dock-top', '.dock-lens', '.dock-caption', '.dock-rail', '.dock-strip', '.timeline-bar', '.app > .sidebar']) {
    const el = document.querySelector(sel);
    if (!el || !shown(el)) continue;
    const r = el.getBoundingClientRect();
    if (el.scrollWidth > el.clientWidth + 1) out.push(`${sel} runs over: ${el.scrollWidth} in ${el.clientWidth}`);
    if (r.left < stage.right - 0.5 && r.right > stage.left + 0.5 && r.top < stage.bottom - 0.5 && r.bottom > stage.top + 0.5) out.push(`${sel} lies on the view`);
    if (r.left < -0.5 || r.right > innerWidth + 0.5 || r.bottom > innerHeight + 0.5) out.push(`${sel} out of the window`);
  }
  // The bar over the view is one line: what needs more is on a page.
  const lens = document.querySelector('.dock-lens');
  const line = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--dock-lens'));
  if (lens && shown(lens) && lens.getBoundingClientRect().height > line + 1) {
    const tall = [...lens.querySelectorAll('*')].filter((x) => x.getClientRects().length).sort((x, z) => z.getBoundingClientRect().height - x.getBoundingClientRect().height).slice(0, 3).map((x) => `${x.tagName.toLowerCase()}.${String(x.className).split(' ')[0]} ${Math.round(x.getBoundingClientRect().height)}`);
    const f = lens.querySelector('.dock-filters');
    const kids = f ? [...f.childNodes].map((x) => { const r = x.nodeType === 1 ? x.getBoundingClientRect() : (() => { const g = document.createRange(); g.selectNodeContents(x); return g.getBoundingClientRect(); })(); return `${x.nodeType === 1 ? `${x.tagName.toLowerCase()}.${String(x.className).split(' ')[0]}` : `"${x.textContent.slice(0, 12)}"`} ${Math.round(r.height)}@${Math.round(r.top)}`; }) : [];
    out.push(`the bar over the view is ${Math.round(lens.getBoundingClientRect().height)} px high, not ${line} (${tall.join(', ')}; filters: ${kids.join(', ')})`);
  }
  // A word cut off in a bar: every button there shows its whole text.
  for (const b of document.querySelectorAll('.dock-top button, .dock-lens button, .dock-rail button, .dock-strip button')) {
    if (!shown(b) || b.closest('.dock-menu, .settings-popover')) continue;
    if (b.scrollWidth > b.clientWidth + 1) out.push(`"${b.textContent.trim()}" cut: ${b.scrollWidth} in ${b.clientWidth}`);
  }
  // Beside the view a word has room on both sides.
  for (const b of document.querySelectorAll('.dock-rail > button, .dock-strip button')) {
    const word = [...b.childNodes].flatMap((n) => (n.nodeType === 3 ? [n] : n.matches?.('svg, kbd') ? [] : [...n.childNodes])).find((n) => n.nodeType === 3 && n.textContent.trim());
    if (!word || !shown(b)) continue;
    const r = document.createRange();
    r.selectNodeContents(word);
    const [w, e] = [r.getBoundingClientRect(), b.getBoundingClientRect()];
    if (w.left < e.left + 2 || w.right > e.right - 2) out.push(`"${word.textContent.trim()}" touches the edge: ${(w.left - e.left).toFixed(1)} and ${(e.right - w.right).toFixed(1)} px beside it`);
  }
  // One page is open at most, and looks it.
  const lit = [...document.querySelectorAll('.dock-strip [data-testid^="page-"]')].filter((b) => !/, 0\)$|^transparent$/.test(getComputedStyle(b).backgroundColor) && !b.matches(':hover:not(.on)'));
  if (lit.length > 1) out.push(`${lit.length} pages look open: ${lit.map((b) => b.textContent.trim()).join(', ')}`);
  const canvas = document.querySelector('.stage canvas').getBoundingClientRect();
  if (Math.abs(canvas.width - stage.width) > 1 || Math.abs(canvas.height - stage.height) > 1) out.push(`the picture ${canvas.width}x${canvas.height} in a view ${stage.width}x${stage.height}`);
  return { bad: out, view: Math.round((100 * stage.width * stage.height) / (innerWidth * innerHeight)) };
};

/** Words in the bars too faint to read on what is behind them: under 4.5 to 1 (3 to 1 for ones out of use or large). */
const faint = () => {
  const c2d = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  const rgba = (c) => {
    c2d.clearRect(0, 0, 1, 1);
    c2d.fillStyle = c;
    c2d.fillRect(0, 0, 1, 1);
    const d = c2d.getImageData(0, 0, 1, 1).data;
    return [d[0], d[1], d[2], d[3] / 255];
  };
  const over = (a, b) => [0, 1, 2].map((k) => a[k] * a[3] + b[k] * (1 - a[3]));
  const lum = (c) => {
    const [r, g, b] = c.map((v) => (v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const out = new Map();
  for (const el of document.querySelectorAll(':is(.dock-top, .dock-lens, .dock-caption, .dock-rail, .dock-strip, .timeline-bar, .app > .sidebar) *')) {
    const word = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent.trim()).join('');
    if (!word || !el.getClientRects().length || el.closest('option, svg, [aria-hidden="true"]')) continue;
    const layers = [];
    let shown = 1;
    let picture = false;
    for (let x = el; x; x = x.parentElement) {
      const s = getComputedStyle(x);
      shown *= Number(s.opacity);
      if (s.backgroundImage !== 'none') picture = true;
      const c = rgba(s.backgroundColor);
      if (c[3] > 0) layers.push(c);
      if (c[3] >= 0.999) break;
    }
    if (picture) continue;
    let back = [128, 128, 128];
    for (const l of layers.reverse()) back = over(l, back);
    const st = getComputedStyle(el);
    const ink = rgba(st.color);
    ink[3] *= shown;
    const [a, b] = [lum(over(ink, back)), lum(back)].sort((x, y) => y - x);
    const ratio = (a + 0.05) / (b + 0.05);
    const least = el.closest(':disabled, [aria-disabled="true"]') ? 0 : parseFloat(st.fontSize) >= 18 ? 3 : 4.5;
    if (ratio < least - 0.02) out.set(`${word.slice(0, 24)} ${ratio.toFixed(1)}`, 1);
  }
  return [...out.keys()];
};

/** The Open menu as drawn: whether it is whole in the window, and which entries' words run into the key beside them or the next column. */
const openMenu = () => {
  const r = document.querySelector('.dock-menu').getBoundingClientRect();
  // Words running out of their entry, into the key beside them or the next column.
  const over = [...document.querySelectorAll('.dock-menu .dock-item')].filter((b) => {
    const room = b.querySelector('kbd')?.getBoundingClientRect().left ?? b.getBoundingClientRect().right;
    const text = document.createRange();
    text.selectNodeContents(b.querySelector('span'));
    return [...text.getClientRects()].some((c) => c.right > room + 0.5);
  });
  return { over: over.map((b) => b.textContent.trim()), inside: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight, items: document.querySelectorAll('.dock-menu .dock-item').length };
};

if (FRAMES) await frameTimes();
else for (const lang of LANGS)
  for (const [width, height] of SIZES) {
    const at = `${width} ${lang}`;
    const ctx = await browser.newContext({ viewport: { width, height }, locale: lang });
    await ctx.addInitScript((l) => localStorage.setItem('heat3d.language', l), lang);
    const p = await ctx.newPage();
    const errors = [];
    p.on('pageerror', (e) => errors.push(e.message));
    const shot = (name) => (dir ? p.screenshot({ path: `${dir}/${name}-${width}-${lang}${THEME === 'dark' ? '' : `-${THEME}`}.png`, timeout: 60_000 }) : undefined);
    const look = async (name) => {
      const r = await p.evaluate(bars);
      if (lang === 'de') {
        const en = await p.evaluate((left) => {
          const set = new Set(left);
          return [...new Set([...document.querySelectorAll('.app *')].filter((el) => el.childElementCount === 0 && el.getClientRects().length && !el.closest('option, .legend-data, [translate="no"]')).map((el) => el.textContent.trim()).filter((x) => set.has(x)))];
        }, LEFT);
        check(`${at}: ${name}, nothing left in English`, !en.length, en.join(' | '));
      }
      // The classic layout keeps the look it had.
      const dim = name === 'classic' ? [] : await p.evaluate(faint);
      check(`${at}: ${name}, every word readable`, !dim.length, dim.slice(0, 12).join(' | '));
      check(`${at}: ${name}`, !r.bad.length, r.bad.join('; ') || `the view is ${r.view} % of the window`);
      await shot(name);
    };
    await p.goto(`${url}?layout=docks`, { waitUntil: 'load' });
    await p.waitForSelector('[data-testid="dock-top"]', { timeout: 120_000 });
    await p.waitForFunction(() => !!window.__3dheat_engine && !!window.__3dheat, null, { timeout: 120_000 });
    await p.click('[data-testid="crash-first"] button, .crash-notice button', { timeout: 3000 }).catch(() => undefined);
    if (THEME !== 'dark') await p.evaluate(async (t) => (await window.__3dheat.modules['ui/shell/shellStore']()).useShell.getState().setTheme(t), THEME);
    // The colours fade over from one theme to the other: read when they are there.
    await p.waitForTimeout(600);
    await look('start');
    // The Open menu: whole in the window, closed by Esc and by a click beside it.
    await p.click('[data-testid="dock-open"]');
    await p.waitForSelector('[data-testid="open-menu"]');
    await p.waitForTimeout(400);
    const menu = await p.evaluate(openMenu);
    check(`${at}: the Open menu`, menu.inside && menu.items >= 12 && !menu.over.length, `${menu.items} entries${menu.over.length ? `, words out of: ${menu.over.join('; ')}` : ''}`);
    await shot('open-menu');
    // The check itself: with the entries on one line, as they were at first, it has to find the words running over.
    const was = await p.addStyleTag({ content: '.dock-menu .dock-item, .dock-menu .dock-item * { white-space: nowrap !important; }' });
    const old = await p.evaluate(openMenu);
    // English is short enough to fit even so.
    if (lang !== 'en') check(`${at}: the check finds words running over`, old.over.length > 0, `${old.over.length} entries`);
    await was.evaluate((el) => el.remove());
    await p.keyboard.press('Escape');
    check(`${at}: Esc closes it`, (await p.locator('.dock-menu').count()) === 0);
    await p.click('[data-testid="dock-open"]');
    await p.click('[data-testid="open-settings"]');
    // The settings are a page of their own in the docks (src/ui/docks/SettingsPage.tsx).
    await p.waitForSelector('[data-testid="full-settings"]');
    // Faded in.
    await p.waitForTimeout(300);
    await shot('settings');
    await p.keyboard.press('Escape');

    // Data on every tab.
    const [chooser] = await Promise.all([p.waitForEvent('filechooser', { timeout: 10_000 }), p.evaluate(() => {
      delete window.showOpenFilePicker;
      delete window.showDirectoryPicker;
      return window.__3dheat.modules['ui/shell/openCommands']().then((m) => void m.runOpen(null, 'files'));
    })]);
    await chooser.setFiles([`${DEMO}/shooter.parquet`]);
    await p.waitForSelector('[data-testid="load-card-go"]:not([disabled])', { timeout: 60_000 }).then((el) => el.click());
    await p.waitForFunction(() => !!window.__3dheat.useStore.getState().dataset, null, { timeout: 120_000 });
    await p.evaluate(async () => (await window.__3dheat.modules['ui/race/actions']()).loadDemoLaps());
    for (const tab of TABS) {
      await p.click(`.dock-top [data-usage="ws:${tab}"]`);
      await p.waitForTimeout(1500);
      await look(tab);
      // Every page: what is in sight on it is marked, and nothing of the side panel is left without a mark.
      const pages = await p.evaluate(() => [...document.querySelectorAll('.dock-strip [data-testid^="page-"]')].map((b) => [b.dataset.testid, b.classList.contains('on')]));
      const first = pages.find(([, on]) => on)?.[0];
      check(`${at}: ${tab} opens on a page`, pages.length === 5 && !!first, first ?? 'none open');
      const empty = [];
      for (const [id] of pages) {
        if (!(await p.locator(`[data-testid="${id}"].on`).count())) await p.click(`[data-testid="${id}"]`);
        const at0 = await p.evaluate(bars);
        if (at0.bad.length) check(`${at}: ${tab}, ${id}, at once`, false, at0.bad.join('; '));
        const fold = p.locator('.dock-more:not(.on)');
        const folded = await fold.count();
        if (id !== first) await shot(`${tab}-${id}`);
        if (folded) await fold.click();
        await p.waitForTimeout(120);
        const n = await p.evaluate(() => {
          let n = 0;
          for (const el of document.querySelectorAll('.app > .sidebar :is(.section, button, input, select, a)')) if (el.getClientRects().length) el.dataset.seen = '1';
          for (const el of document.querySelectorAll('.app > .sidebar .section[data-page]')) if (el.getClientRects().length) n++;
          return n;
        });
        if (!n) empty.push(id);
        const r = await p.evaluate(bars);
        if (r.bad.length) check(`${at}: ${tab}, ${id}`, false, r.bad.join('; '));
        if (folded) await p.click('.dock-more.on');
      }
      const lost = await p.evaluate(() => {
        const out = [];
        for (const el of document.querySelectorAll('.app > .sidebar :is(.section, button, input, select, a)')) {
          if (el.dataset.seen) continue;
          // Out of sight in the classic layout too (a file box behind its button, the data waiting), or a bar the docks have elsewhere.
          if (el.closest('.task-bar, .more-toggle, [hidden]') || el.matches('input[type=file]')) continue;
          for (let a = el; a && !a.matches('.sidebar'); a = a.parentElement) if (a.style.display === 'none') el.dataset.seen = 'own';
          if (!el.dataset.seen) out.push(el.dataset.section ?? el.textContent.trim().slice(0, 40) ?? el.outerHTML.slice(0, 80));
        }
        return out;
      });
      check(`${at}: ${tab}, everything is on a page`, !lost.length, lost.slice(0, 8).join(' | ') || (empty.length ? `nothing yet on ${empty.join(', ')}` : 'five pages'));
      await p.click(`[data-testid="${first}"]`);
    }

    // The page's own button closes it, says how it comes back, and the note opens it again; F4 leaves only the view.
    await p.click('.dock-top [data-usage="ws:heat"]');
    await p.waitForTimeout(300);
    const width0 = await p.evaluate(() => document.querySelector('.stage').clientWidth);
    await p.click('.dock-strip button.on[data-testid^="page-"]');
    await p.waitForSelector('[data-testid="dock-cue"]', { timeout: 3000 });
    const width1 = await p.evaluate(() => document.querySelector('.stage').clientWidth);
    await shot('page-closed');
    await p.click('[data-testid="dock-cue"]');
    await p.waitForTimeout(100);
    check(`${at}: a page closes and opens`, width1 > width0 + 250 && (await p.evaluate(() => document.querySelector('.stage').clientWidth)) === width0, `${width0} to ${width1} px`);
    // With a notice about crash reports in its row under the view.
    await p.evaluate(async () => (await window.__3dheat.modules['crash/reports']()).useCrashReports.setState({ told: false }));
    await p.keyboard.press('F4');
    await p.waitForTimeout(200);
    const clean = await p.evaluate(() => { const r = document.querySelector('.stage').getBoundingClientRect(); const n = document.querySelector('.crash-notice')?.getBoundingClientRect(); return !!n && r.width === innerWidth && r.height + n.height === innerHeight; });
    await shot('clean');
    await p.keyboard.press('Escape');
    check(`${at}: F4 leaves only the view, Esc brings the bars back`, clean && (await p.locator('.dock-top:visible').count()) === 1);
    // "Show me where", as the palette does it: the page with the section, a folded one too.
    const where = await p.evaluate(async () => {
      const { reveal } = await window.__3dheat.modules['ui/shell/commands']();
      const seen = [];
      for (const id of ['heat.slicePanel.title', 'extractors.title', 'heat.heatPanel.shape']) {
        await reveal({ tab: 'heat', path: [id] });
        seen.push(!!document.querySelector(`.sidebar .section[data-section="${id}"]`)?.getClientRects().length);
      }
      return seen;
    });
    check(`${at}: the search opens the page of a section`, where.every(Boolean), where.join(' '));

    // The rail and the bottom bar work what they say: a tool, the camera, what of the time shows, playing, Space.
    await p.click('.dock-top [data-usage="ws:heat"]');
    await p.waitForTimeout(300);
    const tl = () => p.evaluate(() => { const x = window.__3dheat.useStore.getState().timeline; return `${x.mode} ${x.window} ${x.playing}`; });
    const lit = (id) => p.locator(`[data-testid="${id}"].on`).count();
    await p.click('[data-testid="rail-measure"]');
    const tool = (await lit('rail-measure')) === 1;
    await p.click('[data-testid="rail-select"]');
    check(`${at}: the rail's tools`, tool && (await lit('rail-select')) === 1 && (await lit('rail-measure')) === 0);
    const pose = () => p.evaluate(() => { const c = window.__3dheat_engine.cameraPose(); return JSON.stringify([c.position, c.forward].map((v) => [v.x, v.y, v.z].map((n) => Math.round(n * 100)))); });
    await p.click('[data-testid="rail-reset"]');
    await p.waitForTimeout(300);
    const up = await pose();
    await p.click('[data-testid="rail-eye"]');
    await p.waitForTimeout(200);
    const down = await p.evaluate(() => window.__3dheat_engine.cameraPose().forward.y);
    await shot('eye-level');
    await p.click('[data-testid="rail-eye"]');
    await p.waitForTimeout(200);
    check(`${at}: eye level and back up`, Math.abs(down) < 1e-3 && (await pose()) === up);
    const said = [];
    // Where the bar is narrow the choices fold into one picker over it.
    const showing = async (id) => {
      if (await p.locator(`[data-testid="show-${id}"]:visible`).count()) await p.click(`[data-testid="show-${id}"]`);
      else {
        await p.click('[data-testid="show-pick"]');
        await p.click(`[data-testid="pick-${id}"]`);
      }
    };
    for (const [id, want] of [['whole', 'all'], ['upToNow', 'play cumulative'], ['last', 'play fixed'], ['instant', 'play lifetime'], ['whole', 'all']]) {
      await showing(id);
      if (!(await tl()).startsWith(want)) said.push(`${id}: ${await tl()}`);
    }
    await p.click('[data-testid="dock-play"]');
    await p.waitForTimeout(400);
    if ((await tl()) !== 'play cumulative true') said.push(`play: ${await tl()}`);
    await shot('playing');
    // The view gets the keyboard, then Space is tapped, and then held.
    await p.evaluate(() => document.querySelector('.stage canvas').focus());
    await p.keyboard.press('Space');
    await p.waitForTimeout(100);
    if (!(await tl()).endsWith('false')) said.push(`Space tapped: ${await tl()}`);
    const y0 = await p.evaluate(() => window.__3dheat_engine.cameraPose().position.y);
    await p.keyboard.down('Space');
    await p.waitForTimeout(700);
    await p.keyboard.up('Space');
    const y1 = await p.evaluate(() => window.__3dheat_engine.cameraPose().position.y);
    if (y1 <= y0 || !(await tl()).endsWith('false')) said.push(`Space held: ${Math.round(y0)} to ${Math.round(y1)}, ${await tl()}`);
    check(`${at}: showing, play and Space`, !said.length, said.join('; '));
    await p.click('[data-testid="time-more"]');
    const pop = await p.evaluate(() => { const r = document.querySelector('.dock-pop').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.top >= 0; });
    await shot('time-more');
    await p.keyboard.press('Escape');
    check(`${at}: more about time`, pop && (await p.locator('.dock-pop').count()) === 0);
    await showing('whole');

    // To the classic layout and back, in the page: nothing starts anew.
    await p.click('.dock-top [data-usage="ws:heat"]');
    await p.waitForTimeout(500);
    const state = () => p.evaluate(() => {
      const s = window.__3dheat.useStore.getState();
      const c = window.__3dheat_engine.cameraPose();
      window.__canvas ??= document.querySelector('.stage canvas');
      window.__engine ??= window.__3dheat_engine;
      window.__data ??= s.dataset;
      return { same: window.__canvas === document.querySelector('.stage canvas') && window.__engine === window.__3dheat_engine && window.__data === s.dataset, pose: JSON.stringify([c.position, c.forward]), head: s.timeline.playhead, mode: s.mode };
    });
    const layout = (l) => p.evaluate(async (l) => (await window.__3dheat.modules['ui/shell/shellStore']()).useShell.getState().setLayout(l), l);
    const before = await state();
    await layout('classic');
    await p.waitForSelector('.sidebar > .brand');
    await p.waitForTimeout(400);
    if (lang === LANGS[0]) await shot('classic');
    await look('classic');
    const classic = await p.evaluate(() => ({ docks: document.querySelectorAll('.dock-top, .dock-caption, .dock-lens, .dock-rail, .dock-strip, .dock-page-head').length, side: document.querySelector('.sidebar').getBoundingClientRect().left }));
    await layout('docks');
    await p.waitForSelector('[data-testid="dock-top"]');
    await p.waitForTimeout(400);
    const after = await state();
    check(`${at}: to classic and back`, before.same && after.same && after.pose === before.pose && after.head === before.head && after.mode === before.mode && classic.docks === 0 && classic.side === 0, JSON.stringify(classic));
    check(`${at}: no page error`, !errors.length, [...new Set(errors)].join('; '));
    await ctx.close();
  }
await browser.close();
console.log(failed ? `${failed} failed` : 'all passed');
process.exitCode = failed ? 1 : 0;
