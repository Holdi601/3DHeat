#!/usr/bin/env node
/**
 * The docks layout (src/ui/docks) on a real page, at a laptop's, a desktop's and a big screen's size, in English and
 * German, on every tab: no bar runs over or cuts a word, no dock lies on the view, the view fills the room that is
 * left, and going to the classic layout and back keeps the engine, the data, the camera and the playhead.
 * Made-up data only. Exits 1 when something is wrong.
 *
 *   node tools/demo-data.mjs                                  once: the demo tables in tools/.shots/demo
 *   npx vite --port 5297 --strictPort --host 127.0.0.1
 *   node tools/check-layout.mjs http://127.0.0.1:5297/ [--gpu] [--sizes 1366,1600] [--langs en,de] [--tabs heat,match]
 *
 * Frame times instead, the classic layout against the docks: the heatmap of ten million rows from thousands of
 * matches with the camera going round, and a match played back. Without a cap on the frame rate, so work shows that a
 * 60 Hz screen would hide; alternating, so both see the same computer. Needs --gpu to say anything:
 *   node tools/check-layout.mjs http://127.0.0.1:5297/ --gpu --frames
 *
 * Pictures go to the folder in HEAT3D_SHOTS (none when unset).
 */
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from 'playwright';

const url = process.argv[2];
if (!url || url.startsWith('--')) {
  console.log('usage: node tools/check-layout.mjs <dev server address> [--gpu] [--sizes 1366,1600] [--langs en,de] [--tabs heat,match]');
  process.exit(2);
}
const arg = (n, d) => (process.argv.includes(n) ? process.argv[process.argv.indexOf(n) + 1].split(',') : d);
const SIZES = [[1366, 768], [1600, 900], [2560, 1440]].filter(([w]) => arg('--sizes', ['1366', '1600', '2560']).includes(String(w)));
const LANGS = arg('--langs', ['en', 'de']);
const TABS = arg('--tabs', ['heat', 'match', 'race', 'plan', 'vehicle', 'globe']);
const DEMO = resolve(import.meta.dirname, '.shots', 'demo');
const dir = process.env.HEAT3D_SHOTS;
if (dir) mkdirSync(dir, { recursive: true });

let failed = 0;
const check = (name, ok, detail = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` - ${detail}` : ''}`);
};

const GL = process.argv.includes('--gpu') ? ['--use-angle=d3d11', '--ignore-gpu-blocklist'] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
const FRAMES = process.argv.includes('--frames');
const FREE = FRAMES ? ['--disable-gpu-vsync', '--disable-frame-rate-limit'] : [];
const browser = await chromium.launch({ headless: true, args: [...FREE, '--renderer-process-limit=2', '--num-raster-threads=2', '--host-resolver-rules=MAP *.workers.dev ~NOTFOUND', ...GL] });

/** Frame times with the camera going round for `ms`: the middle, the 99th of 100 and the worst, and the long tasks. */
const frames = (ms) =>
  new Promise((done) => {
    const e = window.__3dheat_engine;
    const at = [];
    let long = 0;
    const seen = new PerformanceObserver((l) => (long += l.getEntries().length));
    seen.observe({ type: 'longtask' });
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
      at.sort((a, b) => a - b);
      const q = (f) => Math.round(at[Math.min(at.length - 1, Math.floor(at.length * f))] * 10) / 10;
      done({ frames: at.length, p50: q(0.5), p99: q(0.99), max: q(1), long });
    };
    requestAnimationFrame(tick);
  });

async function frameTimes() {
  const p = await (await browser.newContext({ viewport: { width: 1600, height: 900 } })).newPage();
  await p.goto(`${url}?layout=classic`, { waitUntil: 'load' });
  await p.waitForFunction(() => !!window.__3dheat_engine && !!window.__3dheat, null, { timeout: 120_000 });
  await p.evaluate(async () => (await import('/src/data/perfData.ts')).generatePerfData({ rows: 10_000_000 }));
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
    for (const l of ['classic', 'docks']) console.log(`     ${tab} ${l}: ${got[l].map((g) => `p50 ${g.p50} p99 ${g.p99} max ${g.max} ms, ${g.long} long`).join(' | ')}`);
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
  for (const sel of ['.dock-top', '.dock-lens', '.dock-caption', '.dock-rail', '.dock-inspector', '.timeline-bar', '.app > .sidebar']) {
    const el = document.querySelector(sel);
    if (!el || !shown(el)) continue;
    const r = el.getBoundingClientRect();
    if (el.scrollWidth > el.clientWidth + 1) out.push(`${sel} runs over: ${el.scrollWidth} in ${el.clientWidth}`);
    if (r.left < stage.right - 0.5 && r.right > stage.left + 0.5 && r.top < stage.bottom - 0.5 && r.bottom > stage.top + 0.5) out.push(`${sel} lies on the view`);
    if (r.left < -0.5 || r.right > innerWidth + 0.5 || r.bottom > innerHeight + 0.5) out.push(`${sel} out of the window`);
  }
  // A word cut off in a bar: every button there shows its whole text.
  for (const b of document.querySelectorAll('.dock-top button, .dock-lens button, .dock-rail button, .dock-strip button')) {
    if (!shown(b) || b.closest('.dock-menu, .settings-popover')) continue;
    if (b.scrollWidth > b.clientWidth + 1) out.push(`"${b.textContent.trim()}" cut: ${b.scrollWidth} in ${b.clientWidth}`);
  }
  const canvas = document.querySelector('.stage canvas').getBoundingClientRect();
  if (Math.abs(canvas.width - stage.width) > 1 || Math.abs(canvas.height - stage.height) > 1) out.push(`the picture ${canvas.width}x${canvas.height} in a view ${stage.width}x${stage.height}`);
  return { bad: out, view: Math.round((100 * stage.width * stage.height) / (innerWidth * innerHeight)) };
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
    const shot = (name) => (dir ? p.screenshot({ path: `${dir}/${name}-${width}-${lang}.png`, timeout: 60_000 }) : undefined);
    const look = async (name) => {
      const r = await p.evaluate(bars);
      check(`${at}: ${name}`, !r.bad.length, r.bad.join('; ') || `the view is ${r.view} % of the window`);
      await shot(name);
    };
    await p.goto(`${url}?layout=docks`, { waitUntil: 'load' });
    await p.waitForSelector('[data-testid="dock-top"]', { timeout: 120_000 });
    await p.waitForFunction(() => !!window.__3dheat_engine && !!window.__3dheat, null, { timeout: 120_000 });
    await p.click('[data-testid="crash-first"] button, .crash-notice button', { timeout: 3000 }).catch(() => undefined);
    await look('start');
    // The Open menu: whole in the window, closed by Esc and by a click beside it.
    await p.click('[data-testid="dock-open"]');
    await p.waitForSelector('[data-testid="open-menu"]');
    await p.waitForTimeout(400);
    const menu = await p.evaluate(() => {
      const r = document.querySelector('.dock-menu').getBoundingClientRect();
      // Words running out of their entry, into the key beside them or the next column.
      const over = [...document.querySelectorAll('.dock-menu .dock-item')].filter((b) => {
        const room = b.querySelector('kbd')?.getBoundingClientRect().left ?? b.getBoundingClientRect().right;
        const text = document.createRange();
        text.selectNodeContents(b.querySelector('span'));
        return [...text.getClientRects()].some((c) => c.right > room + 0.5);
      });
      return { over: over.map((b) => b.textContent.trim()), inside: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight, items: document.querySelectorAll('.dock-menu .dock-item').length };
    });
    check(`${at}: the Open menu`, menu.inside && menu.items >= 12 && !menu.over.length, `${menu.items} entries${menu.over.length ? `, words out of: ${menu.over.join('; ')}` : ''}`);
    await shot('open-menu');
    await p.keyboard.press('Escape');
    check(`${at}: Esc closes it`, (await p.locator('.dock-menu').count()) === 0);
    await p.click('[data-testid="dock-open"]');
    await p.click('[data-testid="open-settings"]');
    await p.waitForSelector('.settings-popover');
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
    }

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
    const classic = await p.evaluate(() => ({ docks: document.querySelectorAll('.dock-top, .dock-caption, .dock-lens, .dock-rail, .dock-inspector').length, side: document.querySelector('.sidebar').getBoundingClientRect().left }));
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
