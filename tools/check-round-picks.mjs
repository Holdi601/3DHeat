#!/usr/bin/env node
/**
 * Single rounds picked in the Round filter, on a real page: a made-up match of eight rounds, each fought in a place of
 * its own. Two clicks on "+ Filter > Round > 3, 7" leave two places in the heat, those rounds in the event list and in
 * the team debrief, and the same after the view is saved and opened again. Starts its own dev server; draws with the
 * processor. Made-up data only.
 *
 *   node tools/check-round-picks.mjs [--port 5386] [--lang de]
 *
 * Pictures go to the folder in HEAT3D_SHOTS.
 */
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from './browser-guard.mjs';

const arg = (f, or) => (process.argv.includes(f) ? process.argv[process.argv.indexOf(f) + 1] : or);
const PORT = Number(arg('--port', '5386'));
const lang = arg('--lang', 'en');
const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = process.env.HEAT3D_SHOTS;
if (dir) mkdirSync(dir, { recursive: true });
let failed = 0;
const check = (name, ok, detail = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` - ${detail}` : ''}`);
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const ROUNDS = 8;
const STEP = 100;
/** Four people a round at x = round * 100: a kill, answered two seconds later, so every round has a finding. */
function table() {
  const out = ['time,x,y,z,yaw,pitch,player,side,match,round,event,other,weapon'];
  const names = ['Ann', 'Ben', 'Cid', 'Dot'];
  // A column with one value in its first rows is not offered: another event to begin with.
  const begin = (p) => out.push([0, STEP, '0', p, '0', '0', names[p], p < 2 ? 'CT' : 'T', 'made-up', 1, 'spawn', names[(p + 1) % 4], 'rifle'].join(','));
  for (let p = 0; p < 4; p++) begin(p);
  for (let r = 1; r <= ROUNDS; r++) {
    const t0 = (r - 1) * 60;
    const row = (p, dt, event, other = '') => {
      const a = p * 1.6 + dt * 0.1;
      out.push([(t0 + dt).toFixed(2), (r * STEP + Math.cos(a) * 12).toFixed(2), '0', (Math.sin(a) * 12).toFixed(2), ((a * 57) % 360).toFixed(1), Math.sin(dt).toFixed(2), names[p], p < 2 ? 'CT' : 'T', 'made-up', r, event, other, 'rifle'].join(','));
    };
    const dead = [99, 99, 20, 99];
    dead[0] = 18;
    for (let dt = 0; dt <= 50; dt += 0.1) for (let p = 0; p < 4; p++) if (dt <= dead[p]) row(p, dt, 'position');
    row(2, 18, 'kill', 'Ann');
    row(0, 18, 'death', 'Cid');
    row(1, 20, 'kill', 'Cid');
    row(2, 20, 'death', 'Ben');
  }
  return out.join('\n');
}

const scratch = mkdtempSync(join(tmpdir(), 'heat3d-round-picks-'));
const none = join(scratch, 'none');
const vite = spawn(process.execPath, [join(REPO, 'node_modules', 'vite', 'bin', 'vite.js'), '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'], {
  cwd: REPO,
  // Nothing of this machine is listed or loaded.
  env: { ...process.env, HEAT3D_LEVELS: scratch, HEAT3D_FIGURE_PACK: none, HEAT3D_MODEL_PACK: none },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let log = '';
vite.stdout.on('data', (d) => (log += d));
vite.stderr.on('data', (d) => (log += d));
const errors = [];
let browser = null;
try {
  const url = `http://127.0.0.1:${PORT}/`;
  for (const until = Date.now() + 120_000; ; await wait(500)) {
    if (vite.exitCode !== null || Date.now() > until) throw new Error(`dev server did not start:\n${log.slice(-2000)}`);
    if (await fetch(url).then((r) => r.ok, () => false)) break;
  }
  browser = await chromium.launch({
    guardGb: 4,
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--renderer-process-limit=2', '--num-raster-threads=2', '--host-resolver-rules=MAP *.workers.dev ~NOTFOUND'],
  });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, locale: lang });
  await ctx.addInitScript((l) => localStorage.setItem('heat3d.language', l), lang);
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(e.message));
  const shot = (n) => (dir ? p.screenshot({ path: join(dir, `round-picks-${lang}-${n}.png`) }) : undefined);
  await p.goto(`${url}?layout=docks`, { waitUntil: 'commit', timeout: 180_000 });
  await p.waitForFunction(() => !!window.__3dheat_engine && !!window.__3dheat, null, { timeout: 240_000 });
  await p.click('[data-testid="crash-first"] button, .crash-notice button', { timeout: 2000 }).catch(() => undefined);
  const [chooser] = await Promise.all([
    p.waitForEvent('filechooser', { timeout: 30_000 }),
    p.evaluate(() => {
      delete window.showOpenFilePicker;
      delete window.showDirectoryPicker;
      return window.__3dheat.modules['ui/shell/openCommands']().then((m) => void m.runOpen(null, 'files'));
    }),
  ]);
  await chooser.setFiles([{ name: 'made-up.csv', mimeType: 'text/csv', buffer: Buffer.from(table()) }]);
  await p.waitForSelector('[data-testid="load-card-go"]:not([disabled])', { timeout: 120_000 }).then((el) => el.click());
  await p.waitForFunction(() => !!window.__3dheat.useStore.getState().dataset, null, { timeout: 180_000 });
  await wait(3000);

  /** Where along the x axis (in rounds) the heat is, from the picture itself: against the picture with no row let through. */
  const places = () => p.evaluate(async ([step, rounds]) => {
    const eng = window.__3dheat_engine;
    const st = () => window.__3dheat.useStore.getState();
    const look = async () => {
      for (let i = 0; i < 30; i++) {
        eng.camera.moved = true;
        await new Promise((r) => requestAnimationFrame(r));
      }
      return eng.captureFrame();
    };
    const had = st().filters;
    const on = await look();
    st().setFilters([{ kind: 'range', column: 'round', min: -2, max: -1 }]);
    const off = await look();
    st().setFilters(had);
    const { width: w, rgba: a } = on;
    const cols = new Uint32Array(w);
    for (let q = 0; q < a.length; q += 4) if (Math.max(...[0, 1, 2].map((k) => Math.abs(a[q + k] - off.rgba[q + k]))) > 24) cols[(q / 4) % w]++;
    const runs = [];
    for (let x = 0; x < w; x++) if (cols[x] > 1) (runs.length && x - runs[runs.length - 1][1] < 6 ? (runs[runs.length - 1][1] = x) : runs.push([x, x]));
    return runs.filter(([b, e]) => e - b > 4).map(([b, e]) => (b + e) / 2 / w);
  }, [STEP, ROUNDS]);
  // Seen from above, the row of places across the picture.
  await p.evaluate(async ([step, rounds]) => {
    const eng = window.__3dheat_engine;
    const pose = eng.cameraPose();
    const mid = (step * (rounds + 1)) / 2;
    eng.setCameraPose({ ...pose, position: { x: mid, y: 750, z: 1 }, forward: { x: 0, y: -1, z: -0.001 } });
  }, [STEP, ROUNDS]);
  const all = await places();
  check('with no filter every round shows its place', all.length === ROUNDS, JSON.stringify(all.map((x) => +x.toFixed(2))));

  // One click opens the filters, the next the round, then the rounds themselves.
  await p.click('[data-testid="filter-add"]');
  await p.waitForSelector('[data-testid="filter-menu"]');
  const round = p.locator('[data-testid="filter-menu"] button', { has: p.locator('.col-name[title="round"]') });
  await round.click();
  await p.waitForSelector('[data-testid="round-pick"]');
  const button = (n) => p.locator('[data-testid="filter-edit"] [data-testid="round-pick"] button', { hasText: new RegExp(`^${n}$`) });
  check('one button per round', (await p.locator('[data-testid="filter-edit"] [data-testid="round-pick"] button').count()) === ROUNDS);
  await button(3).click();
  await button(7).click();
  const heading = await p.locator('[data-testid="filter-edit"] .val').first().innerText();
  check('the heading says the rounds', heading.trim() === '3, 7', heading);
  await wait(500);
  await shot('filter');
  const two = await places();
  const near = (x, y) => Math.abs(x - y) < 0.03;
  check('3 and 7 together: their two places in the heat, none between', two.length === 2 && near(two[0], all[2]) && near(two[1], all[6]), JSON.stringify(two.map((x) => +x.toFixed(2))));
  await button(5).click({ modifiers: ['Shift'] });
  const span = await p.evaluate(() => window.__3dheat.useStore.getState().filters);
  check('Shift+click adds the rounds between', JSON.stringify(span[0]?.allowed) === '[3,5,6,7]', JSON.stringify(span));
  await button(5).click();
  await button(6).click();
  const chip = await p.locator('[data-testid="filter-chip"]').allInnerTexts();
  check('the chip says them', chip.some((c) => /3, 7/.test(c)), chip.join(' | '));
  await p.keyboard.press('Escape');

  // Saved and opened again.
  const again = await p.evaluate(async () => {
    const m = await import('/src/state/savedViews.ts');
    const { toFilterSpec } = await import('/src/insights/apply.ts');
    const s = window.__3dheat.useStore.getState();
    const saved = JSON.parse(JSON.stringify(s.filters.map((f) => m.filterToSaved(f, { categories: () => undefined, teams: [], persons: [] }))));
    return saved.map((f) => toFilterSpec(s.dataset, f));
  });
  check('a saved view brings them back', JSON.stringify(again) === '[{"kind":"categories","column":"round","allowed":[3,7]}]', JSON.stringify(again));

  // The event list and the team debrief of the Match tab.
  await p.evaluate(async () => {
    (await window.__3dheat.modules['state/raceStore']()).useRaceStore.getState().setTab('match');
    window.__3dheat.useStore.getState().setMode('team');
  });
  await wait(3000);
  const kept = await p.evaluate(async () => {
    const { listTests } = await import('/src/ui/replay/listTests.ts');
    const s = window.__3dheat.useStore.getState();
    const tests = listTests(s.dataset, s.filters);
    const round = s.dataset.attrs.find((a) => a.name === 'round');
    const { rowReader } = await import('/src/data/packed.ts');
    const at = rowReader(round);
    const seen = new Set();
    for (let i = 0; i < s.dataset.count; i++) if (tests.every((t) => t(i))) seen.add(at(i));
    return [...seen].sort();
  });
  check('the filter is still 3 and 7 in the Match tab', JSON.stringify(kept) === '[3,7]', JSON.stringify(kept));
  await p.click('[data-testid="page-analyse"]', { timeout: 10_000 }).catch(() => undefined);
  await p.waitForSelector('[data-section="teamwork.title"]', { timeout: 30_000 }).catch(async (e) => {
    await shot('no-debrief');
    const why = await p.evaluate(async () => {
      const d = window.__3dheat.useStore.getState().dataset;
      const { mayHaveRounds } = await import('/src/match/roundInfo.ts');
      return { yaw: !!d.yaw, person: !!d.personId, teams: d.teamLabels, rounds: mayHaveRounds(d), attrs: d.attrs.map((a) => a.name), sections: [...document.querySelectorAll('[data-section]')].map((x) => x.dataset.section), pages: [...document.querySelectorAll('[data-testid^="page-"]')].map((x) => x.dataset.testid) };
    });
    throw new Error(`no team debrief: ${JSON.stringify(why)} ${e.message.split('\n')[0]}`);
  });
  if (!(await p.locator('[data-testid="teamwork"]').count())) await p.click('[data-section="teamwork.title"] > header');
  await p.click('[data-testid="teamwork-run"]', { timeout: 30_000 });
  await p.waitForSelector('[data-testid="teamwork-round"]', { timeout: 120_000 });
  const said = await p.evaluate(() => ({ choice: document.querySelector('[data-testid="teamwork-round"]').selectedOptions[0].textContent, times: [...document.querySelectorAll('.tw-time')].map((e) => e.textContent) }));
  const from = new Set(said.times.map((x) => /\d+/.exec(x)?.[0]));
  check('the team debrief tells of rounds 3 and 7 only', /3.*7/.test(said.choice) && from.size === 2 && from.has('3') && from.has('7'), JSON.stringify(said));
  await p.locator('[data-section="teamwork.title"]').scrollIntoViewIfNeeded();
  await shot('debrief');
  await p.evaluate(() => window.__3dheat.useStore.getState().setFilters([]));
  await wait(300);
  const whole = await p.evaluate(() => new Set([...document.querySelectorAll('.tw-time')].map((e) => /\d+/.exec(e.textContent)?.[0])).size);
  check('without the filter it tells of every round again', whole === ROUNDS, String(whole));
  check('no page errors', !errors.length, errors.slice(0, 3).join(' | '));
} catch (e) {
  failed++;
  console.log(`FAIL ${e.message}`);
} finally {
  await browser?.close().catch(() => undefined);
  vite.kill();
  rmSync(scratch, { recursive: true, force: true, maxRetries: 5 });
}
console.log(failed ? `${failed} failed` : 'all good');
process.exit(failed ? 1 : 0);
