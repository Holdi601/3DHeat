#!/usr/bin/env node
/**
 * The parts a layout is made of, on a real page: every section and bar of every tab taken into a slot elsewhere
 * and put back (src/ui/shell/placement.tsx) with the same controls in it, Measure from its button and its key,
 * the next and previous event, the ways to open things, and the "your last work is back" note clear of the bars.
 * Made-up data only. Exits 1 when something is wrong.
 *
 *   node tools/demo-data.mjs                                  once: the demo tables in tools/.shots/demo
 *   npx vite --port 5297 --strictPort --host 127.0.0.1
 *   node tools/check-ui-parts.mjs http://127.0.0.1:5297/ [--gpu]
 *
 * Pictures go to the folder in HEAT3D_SHOTS (none when unset).
 */
import { resolve } from 'node:path';
import { chromium } from './browser-guard.mjs';

const url = process.argv[2];
if (!url) {
  console.log('usage: node tools/check-ui-parts.mjs <dev server address> [--gpu]');
  process.exit(2);
}
const DEMO = resolve(import.meta.dirname, '.shots', 'demo');
const dir = process.env.HEAT3D_SHOTS;
const SIZES = [
  [1366, 768],
  [1600, 900],
  [2560, 1440],
];
let failed = 0;
const fail = (m) => {
  failed++;
  console.log('FAIL', m);
};
const ok = (m) => console.log('ok  ', m);

const b = await chromium.launch({ headless: true, args: ['--renderer-process-limit=2', '--num-raster-threads=2', ...(process.argv.includes('--gpu') ? ['--use-angle=d3d11', '--ignore-gpu-blocklist'] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'])] });
try {
  const ctx = await b.newContext({ viewport: { width: 1600, height: 900 } });
  const p = await ctx.newPage();
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  const shot = (name) => (dir ? p.screenshot({ path: `${dir}/${name}.png` }) : undefined);
  await p.goto(url, { waitUntil: 'load' });
  await p.waitForSelector('[data-testid="start-open-files"]', { timeout: 120_000 });
  const tab = async (t) => {
    await p.evaluate(async (t) => (await window.__3dheat.modules['state/raceStore']()).useRaceStore.getState().setTab(t), t);
    await p.waitForTimeout(900);
  };

  // Data on every tab: a match with events, laps.
  await tab('heat');
  const [chooser] = await Promise.all([p.waitForEvent('filechooser', { timeout: 10_000 }).catch(() => null), p.evaluate(() => {
    // The plain file input, which a test can answer; the browser's own picker it cannot.
    delete window.showOpenFilePicker;
    delete window.showDirectoryPicker;
    return window.__3dheat.modules['ui/shell/openCommands']().then((m) => void m.runOpen(null, 'files'));
  })]);
  if (!chooser) fail('Open files opens no file picker');
  else await chooser.setFiles([`${DEMO}/shooter.parquet`]);
  await p.waitForSelector('[data-testid="load-card-go"]:not([disabled])', { timeout: 60_000 }).then((el) => el.click()).catch(() => fail('no load card after Open files'));
  await p.waitForFunction(() => !!window.__3dheat.useStore.getState().dataset, null, { timeout: 120_000 });
  ok('Open files, from the shared commands, loads the demo match');
  await p.evaluate(async () => (await window.__3dheat.modules['ui/race/actions']()).loadDemoLaps());

  // ------------------------------------------------ one measure, events
  const tool = () => p.evaluate(async () => (await window.__3dheat.modules['session/marks']()).useMarks.getState().tool);
  await p.click('.quick-bar [data-usage="cmd:ruler"]');
  if ((await tool()) !== 'measure') fail('the quick bar’s ruler does not take Measure in hand');
  if (!(await p.evaluate(() => window.__3dheat_engine.measureEnabled))) fail('the engine does not measure with the tool in hand');
  await p.click('.quick-bar [data-usage="cmd:ruler"]');
  if ((await tool()) !== 'off') fail('the ruler pressed again does not put Measure down');
  await p.focus('canvas');
  await p.keyboard.press('u');
  if ((await tool()) !== 'measure') fail('U does not take Measure in hand');
  await p.keyboard.press('Escape');
  ok('Measure: the button and U are one tool');

  const head = () => p.evaluate(() => window.__3dheat.useStore.getState().timeline.playhead);
  const pose = () => p.evaluate(() => JSON.stringify(window.__3dheat_engine.camera?.position ?? null));
  for (const t of ['heat', 'match']) {
    await tab(t);
    await p.evaluate(() => {
      const st = window.__3dheat.useStore.getState();
      st.setPlaying(false);
      st.seek(st.dataset.timeRange[0]);
    });
    await p.waitForTimeout(300);
    await p.focus('canvas');
    const [t0, c0] = [await head(), await pose()];
    await p.keyboard.press('PageDown');
    await p.waitForTimeout(600);
    const t1 = await head();
    await p.keyboard.press('PageDown');
    await p.waitForTimeout(600);
    const t2 = await head();
    await p.keyboard.press('PageUp');
    await p.waitForTimeout(600);
    const t3 = await head();
    if (!(t1 > t0 && t2 > t1 && Math.abs(t3 - t1) < 0.1)) fail(`${t}: Page Down, Page Down, Page Up went ${[t0, t1, t2, t3].join(' > ')}`);
    else ok(`${t}: next and previous event`);
    if (t === 'heat' && (await pose()) !== c0) fail('heat: the next event moved the camera');
  }

  // ------------------------------------------------ every section elsewhere and back
  let sections = 0;
  for (const t of ['heat', 'match', 'race', 'plan', 'vehicle', 'globe']) {
    await tab(t);
    await p.waitForTimeout(1200);
    const r = await p.evaluate(async () => {
      const m = await window.__3dheat.modules['ui/shell/placement']();
      const wait = (ms) => new Promise((f) => setTimeout(f, ms));
      const side = document.querySelector('.sidebar');
      // Out of the side panel, in the page's own grid cell over the view, as wide as a dock.
      const host = document.createElement('div');
      host.style.cssText = 'position:fixed;right:0;top:0;width:336px;max-height:100vh;overflow:auto;background:var(--panel);z-index:60';
      document.querySelector('.app').append(host);
      const words = (el) => (el.getAttribute('aria-label') || el.textContent || el.getAttribute('title') || el.getAttribute('type') || '').replace(/\s+/g, ' ').replace(/[\d.,:]+/g, '#').trim().slice(0, 60);
      const controls = (root) => [...root.querySelectorAll('.body button, .body input, .body select, .body textarea, .body summary')].map((c) => `${c.tagName}|${words(c.closest('label') ?? c)}`).sort();
      const secs = [...side.querySelectorAll('.section[data-section]')].filter((s) => !s.parentElement.closest('.section'));
      const ids = [...new Set(secs.map((s) => s.dataset.section))];
      const out = { count: 0, bad: [], controls: 0 };
      const at = (root, id) => root.querySelector(`.section[data-section="${CSS.escape(id)}"]`);
      for (const id of ids) {
        const sec = at(side, id);
        if (!sec) continue;
        if (!sec.classList.contains('open')) sec.querySelector(':scope > header').click();
        await wait(60);
        const before = controls(at(side, id));
        const many = side.querySelectorAll(`.section[data-section="${CSS.escape(id)}"]`).length;
        for (const frame of ['fold', 'bare']) {
          const slot = document.createElement('div');
          slot.className = 'section-slot';
          host.append(slot);
          const end = m.placeSection(id, slot, frame);
          await wait(90);
          const there = at(slot, id);
          if (!there) out.bad.push(`${id} (${frame}): not in the slot`);
          else {
            if (side.querySelectorAll(`.section[data-section="${CSS.escape(id)}"]`).length !== many - 1) out.bad.push(`${id} (${frame}): still in the side panel`);
            const now = controls(there);
            if (now.join('\n') !== before.join('\n')) out.bad.push(`${id} (${frame}): ${before.length} controls became ${now.length}: ${before.filter((x) => !now.includes(x)).slice(0, 3).join('; ')} / ${now.filter((x) => !before.includes(x)).slice(0, 3).join('; ')}`);
            const box = there.getBoundingClientRect();
            if (box.height < 12 || Math.abs(box.width - slot.clientWidth) > 1) out.bad.push(`${id} (${frame}): ${Math.round(box.width)} x ${Math.round(box.height)} px`);
            if (frame === 'bare' && there.querySelector(':scope > header')) out.bad.push(`${id}: bare with a header`);
          }
          end();
          await wait(60);
          slot.remove();
          const back = at(side, id);
          if (!back) out.bad.push(`${id} (${frame}): not back in the side panel`);
          else if (controls(back).join('\n') !== before.join('\n')) out.bad.push(`${id} (${frame}): came back with ${controls(back).length} of ${before.length} controls`);
        }
        out.count++;
        out.controls += before.length;
        at(side, id)?.querySelector(':scope > header')?.click();
      }
      // The last section folds with the next drawing: counted before that, its controls would seem lost.
      await wait(120);
      for (const id of m.MOVABLES) {
        if (!m.sectionThere(id)) continue;
        const slot = document.createElement('div');
        slot.className = 'section-slot';
        host.append(slot);
        const n = side.querySelectorAll('button, select').length;
        const end = m.placeSection(id, slot);
        await wait(60);
        const moved = slot.querySelectorAll('button, select').length;
        if (side.querySelectorAll('button, select').length + moved !== n) out.bad.push(`${id}: ${n} controls became ${side.querySelectorAll('button, select').length} + ${moved}`);
        end();
        await wait(60);
        slot.remove();
        if (side.querySelectorAll('button, select').length !== n) out.bad.push(`${id}: not back`);
        out.count++;
      }
      host.remove();
      return out;
    });
    sections += r.count;
    for (const x of r.bad) fail(`${t}: ${x}`);
    if (!r.bad.length) ok(`${t}: ${r.count} sections and bars, ${r.controls} controls, elsewhere and back`);
  }
  if (sections < 80) fail(`only ${sections} sections seen on the six tabs`);

  // A section shown elsewhere is where the palette leads.
  await tab('heat');
  const led = await p.evaluate(async () => {
    const [m, c, s] = await Promise.all([window.__3dheat.modules['ui/shell/placement'](), window.__3dheat.modules['ui/shell/commands'](), window.__3dheat.modules['ui/shell/shellStore']()]);
    const slot = document.createElement('div');
    slot.className = 'section-slot';
    slot.style.cssText = 'position:fixed;right:0;top:80px;width:320px;background:var(--panel);z-index:60';
    document.querySelector('.app').append(slot);
    s.useShell.getState().setSidebarHidden(true);
    const end = m.placeSection('heat.filterPanel.title', slot, 'bare');
    const el = await c.reveal({ tab: 'heat', path: ['heat.filterPanel.title'] });
    const r = { inSlot: !!el && slot.contains(el), hidden: s.useShell.getState().sidebarHidden };
    end();
    slot.remove();
    s.useShell.getState().setSidebarHidden(false);
    return r;
  });
  if (!led.inSlot || !led.hidden) fail(`the palette's way to a section in a slot: ${JSON.stringify(led)}`);
  else ok('the palette leads to a section in a slot, the side panel stays hidden');

  // ------------------------------------------------ the note clear of the bars
  for (const [width, height] of [...SIZES, [1000, 700]]) {
    await p.setViewportSize({ width, height });
    for (const t of ['heat', 'match', 'race', 'plan', 'vehicle', 'globe']) {
      await tab(t);
      const hit = await p.evaluate(async () => {
        (await window.__3dheat.modules['session/workspaceKeep']()).useRestored.setState({ what: 'view' });
        (await window.__3dheat.modules['session/marks']()).useMarks.getState().setBar(true);
        await new Promise((f) => setTimeout(f, 500));
        const note = document.querySelector('.restored-bar');
        if (!note) return ['no note'];
        const n = note.getBoundingClientRect();
        const over = [];
        // Not the cards of the cars on Race: they fill the view of a small window, take no clicks, and the note goes.
        for (const sel of ['.quick-bar', '.mark-bar', '.auto-level', '.heat-legend', '.projection-badge', '.toast-host', '.globe-tilt', '.cut-panel'])
          for (const el of document.querySelectorAll(sel)) {
            const r = el.getBoundingClientRect();
            if (r.width && r.height && r.left < n.right && r.right > n.left && r.top < n.bottom && r.bottom > n.top) over.push(sel);
          }
        return over;
      });
      if (hit.length) fail(`${width}x${height} ${t}: the note over ${hit.join(', ')}`);
      await shot(`note-${width}-${t}`);
      await p.evaluate(async () => {
        (await window.__3dheat.modules['session/workspaceKeep']()).useRestored.setState({ what: null });
        (await window.__3dheat.modules['session/marks']()).useMarks.getState().setBar(false);
      });
    }
  }
  if (!failed) ok('the note is clear of the bars at every size, on every tab');
  for (const e of new Set(errors)) fail(`page error: ${e}`);
} finally {
  await b.close();
}
console.log(failed ? `${failed} failed` : 'all passed');
process.exitCode = failed ? 1 : 0;
