#!/usr/bin/env node
/**
 * The way back on a real page: every window, panel, dialog and pop-up opened one after the other, in either layout.
 * Each shows its X at its own top right, not under anything and not over its title; Esc closes it wherever the focus is,
 * and a second one opened over it closes first. Camera, playhead and tab are the same after all of it. Made-up data only.
 * Exits 1 when something is wrong. (`src/ui/shell/wayBack.test.tsx` keeps the list of what there is.)
 *
 *   node tools/demo-data.mjs                                  once: the demo tables in tools/.shots/demo
 *   npx vite --port 5297 --strictPort --host 127.0.0.1        started afresh, so every module is there once
 *   node tools/check-ways.mjs http://127.0.0.1:5297/ [--gpu] [--langs en,de] [--layouts docks,classic] [--size 1600]
 *
 * Pictures go to the folder in HEAT3D_SHOTS (none when unset).
 */
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from 'playwright';

const url = process.argv[2];
if (!url || url.startsWith('--')) {
  console.log('usage: node tools/check-ways.mjs <dev server address> [--gpu] [--langs en,de] [--layouts docks,classic] [--size 1600]');
  process.exit(2);
}
const arg = (n, d) => (process.argv.includes(n) ? process.argv[process.argv.indexOf(n) + 1].split(',') : d);
const DEMO = resolve(import.meta.dirname, '.shots', 'demo');
const dir = process.env.HEAT3D_SHOTS;
if (dir) mkdirSync(dir, { recursive: true });
const width = Number(arg('--size', ['1600'])[0]);
let failed = 0;
const check = (name, ok, detail = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` - ${detail}` : ''}`);
};

/** What is opened: the name of its way back, the tab it is on, and how (run on the page, `m` imports a module of src). */
const OPEN = [
  ['settings', 'heat', async (m) => (await m('ui/shell/shellStore.ts')).useShell.getState().setSettings(true)],
  ['palette', 'heat', async (m) => (await m('ui/shell/shellStore.ts')).useShell.getState().setPalette(true)],
  ['dialog', 'heat', async (m) => (await m('ui/shell/shellStore.ts')).useShell.getState().setSheet(true), 'shortcuts'],
  ['dialog', 'heat', async (m) => (await m('plugins/gamesStore.ts')).openGames(), 'your-games'],
  ['dialog', 'heat', async (m) => (await m('ui/usage/UsageUI.tsx')).openUsagePage(), 'usage'],
  ['dialog', 'heat', async (m) => (await m('ui/levels/LevelsFolder.tsx')).openLevelsDialog(), 'maps-folder'],
  ['help', 'heat', async (m) => (await m('state/helpStore.ts')).useHelpStore.getState().toggle()],
  ['compare', 'heat', async (m) => {
    const v = (await m('volumes/store.ts')).useVolumeStore.getState();
    const c = window.__3dheat_engine.camera.target ?? [0, 0, 0];
    for (const k of [0, 1]) v.add({ kind: 'box', center: [c[0] + k * 20, c[1], c[2]], size: [8, 8, 8], yaw: 0, pitch: 0, roll: 0 });
    (await m('ui/compare/ComparePanel.tsx')).useCompareUi.getState().set({ open: true });
  }],
  ['signs', 'heat', async (m) => (await m('volumes/signs/store.ts')).useSignStore.getState().openEditor((await m('volumes/store.ts')).useVolumeStore.getState().volumes[0].id)],
  ['breakdown', 'heat', async (m) => (await m('ui/breakdown/BreakdownPanel.tsx')).useBreakdownUi.getState().set({ open: true, region: 'all' })],
  ['versus', 'heat', async (m) => (await m('ui/versus/VersusPanel.tsx')).useVersus.getState().set({ open: true })],
  ['mass', 'heat', async (m) => (await m('mass/client.ts')).useMass.setState({ open: true, facets: { games: [], maps: [], modes: [] } })],
  ['dashboards', 'heat', async (m) => (await m('dashboards/store.ts')).useDash.getState().setShown(true)],
  ['analysis', 'heat', async (m) => {
    const s = (await m('notes/store.ts')).useNotes.getState();
    s.set({ docOpen: s.addDoc('A', '# B').id });
  }],
  ['session', 'heat', async (m) => (await m('session/store.ts')).useSessionStore.getState().setPanel(true)],
  ['damage', 'match', async (m) => {
    const { unitsSteps } = await m('ui/replay/units.ts');
    const { rowsOf } = await m('state/lineage.ts');
    const s = window.__3dheat.useStore.getState();
    const it = unitsSteps(rowsOf(s.dataset));
    let r = it.next();
    while (!r.done) r = it.next();
    (await m('ui/damage/DamagePanel.tsx')).useDamageUi.getState().open([...r.value.byKey.keys()][0]);
  }],
  ['library-add', 'heat', async (m) => (await m('library/store.ts')).useLibrary.setState({ open: true, addOpen: true })],
];

const run = (p, fn) => p.evaluate(`(${fn.toString()})((f) => import('/src/' + f))`);
const there = (p, way) => p.locator(`[data-way="${way}"]`).count();

/** The X against its panel: how far from the corner, whether something lies over it. */
const corner = (way) => {
  const x = [...document.querySelectorAll(`[data-way="${way}"]`)].at(-1);
  const r = x.getBoundingClientRect();
  let box = x.closest('[role="dialog"], .help-panel');
  const b = box.getBoundingClientRect();
  const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  // Words under the X: a title that runs into it.
  const words = [...box.querySelectorAll('h2, strong, b, .settings-title, .units-popover-title')].filter((e) => !e.contains(x) && e.getClientRects().length).some((e) => {
    const t = document.createRange();
    t.selectNodeContents(e);
    return [...t.getClientRects()].some((c) => c.right > r.left + 1 && c.left < r.right - 1 && c.bottom > r.top + 1 && c.top < r.bottom - 1);
  });
  return { right: Math.round(b.right - r.right), top: Math.round(r.top - b.top), free: !!top && (top === x || x.contains(top)), words, inside: r.right <= innerWidth && r.top >= 0 };
};

const state = () => {
  const e = window.__3dheat_engine;
  return JSON.stringify([e.camera.yaw, e.camera.pitch, e.camera.target, window.__3dheat.useStore.getState().timeline.playhead]);
};

const b = await chromium.launch({
  headless: true,
  args: ['--renderer-process-limit=2', '--num-raster-threads=2', '--host-resolver-rules=MAP *.workers.dev ~NOTFOUND', ...(process.argv.includes('--gpu') ? ['--use-angle=d3d11', '--ignore-gpu-blocklist'] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'])],
});
try {
  for (const layout of arg('--layouts', ['docks', 'classic']))
    for (const lang of arg('--langs', ['en'])) {
      const ctx = await b.newContext({ viewport: { width, height: Math.round((width * 9) / 16) } });
      await ctx.addInitScript((l) => localStorage.setItem('heat3d.language', l), lang);
      const p = await ctx.newPage();
      const errors = [];
      p.on('pageerror', (e) => errors.push(e.message));
      await p.goto(`${url}?layout=${layout}`, { waitUntil: 'load' });
      await p.waitForFunction(() => !!window.__3dheat_engine && !!window.__3dheat, null, { timeout: 120_000 });
      const [chooser] = await Promise.all([
        p.waitForEvent('filechooser', { timeout: 20_000 }),
        p.evaluate(() => {
          delete window.showOpenFilePicker;
          delete window.showDirectoryPicker;
          return window.__3dheat.modules['ui/shell/openCommands']().then((m) => void m.runOpen(null, 'files'));
        }),
      ]);
      await chooser.setFiles([`${DEMO}/shooter.parquet`]);
      const at = `${layout} ${lang}`;
      const shot = (name) => (dir ? p.screenshot({ path: `${dir}/ways-${layout}-${lang}-${name}.png` }) : undefined);
      await p.waitForSelector('[data-testid="load-card-go"]:not([disabled])', { timeout: 60_000 });
      const load = await p.evaluate(corner, 'load');
      check(`${at}: load card: the X in its corner`, load.right <= 16 && load.top <= 16 && load.free && !load.words, JSON.stringify(load));
      await shot('load');
      await p.click('[data-testid="load-card-go"]');
      await p.waitForFunction(() => !!window.__3dheat.useStore.getState().dataset, null, { timeout: 120_000 });
      await p.waitForTimeout(1500);
      let tab = '';
      check(`${at}: nothing waits for Esc with nothing open`, (await run(p, async (m) => (await m('ui/shell/wayBack.tsx')).lastWay()?.id ?? '')) === '');
      for (const [way, on, open, name = way] of OPEN) {
        if (tab !== on) {
          await p.evaluate(async (t) => (await import('/src/state/raceStore.ts')).useRaceStore.getState().setTab(t), on);
          await p.waitForTimeout(1200);
          tab = on;
        }
        const before = await p.evaluate(state);
        await run(p, open);
        const shown = await p.waitForSelector(`[data-way="${way}"]`, { timeout: 15_000 }).catch(() => null);
        if (!shown) {
          check(`${at}: ${name} opens`, false);
          continue;
        }
        await p.waitForTimeout(500);
        const c = await p.evaluate(corner, way);
        check(`${at}: ${name}: the X in its corner, free, clear of the title`, c.right <= 20 && c.top <= 20 && c.free && c.inside && !c.words, JSON.stringify(c));
        await shot(name);
        // The focus wherever the panel put it: a text box lets go first, so at most two presses.
        await p.keyboard.press('Escape');
        await p.waitForTimeout(250);
        const box = await there(p, way);
        if (box) await p.keyboard.press('Escape');
        await p.waitForTimeout(250);
        check(`${at}: ${name}: Esc closes it`, (await there(p, way)) === 0, box ? 'the second press, the first left its text box' : '');
        check(`${at}: ${name}: the view as it was`, before === (await p.evaluate(state)));
      }
      // The full page goes back with its button, and with Esc.
      await p.evaluate(async () => (await import('/src/library/store.ts')).useLibrary.getState().setOpen(true));
      await p.waitForSelector('[data-testid="library-back"]');
      await shot('library');
      await p.click('[data-testid="library-back"]');
      check(`${at}: the Library's button leads back`, (await p.locator('.lib-root-view').count()) === 0);

      // One over the other: the last opened first. And the X itself, by a click.
      await run(p, OPEN.find((o) => o[0] === 'versus')[2]);
      await run(p, OPEN[0][2]);
      await p.waitForSelector('[data-way="settings"]');
      await p.click('.units-more');
      await p.waitForSelector('[data-way="units"]');
      await shot('settings-units');
      const left = [];
      for (let i = 0; i < 3; i++) {
        await p.keyboard.press('Escape');
        await p.waitForTimeout(250);
        left.push(`${await there(p, 'units')}${await there(p, 'settings')}${await there(p, 'versus')}`);
      }
      check(`${at}: three open, three presses, one at a time`, left.join() === '011,001,000', left.join());
      await run(p, OPEN[0][2]);
      await p.click('[data-way="settings"]');
      check(`${at}: a click on the X closes the settings`, (await there(p, 'settings')) === 0);
      check(`${at}: no errors on the page`, errors.length === 0, errors.slice(0, 3).join(' | '));
      await ctx.close();
    }
} finally {
  await b.close();
}
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
