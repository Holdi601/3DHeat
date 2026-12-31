/**
 * Loading for a purpose (docs/loading-files.md#what-do-you-want-to-see) in a real browser, as a first-time
 * user does it: made-up War Thunder-like matches are opened, the load card asks "What do you want to see?",
 * Kills and deaths loads only those rows, the switch goes to Where everyone goes, to Hits on vehicles (the
 * Vehicles tab's analysis), back to Kills and deaths and to Everything - each time the rows on screen are
 * counted against the files (exactly the rows the view needs) and what was loaded before must be let go.
 * Then the hit load runs out of memory on purpose (a tiny ceiling), the panel asks which vehicles to keep,
 * and reading again with one vehicle keeps only its hits. Frame times are measured while the loads run.
 * Fails on a console error or any step that is not as it should be.
 *
 *   node tools/smoke-purpose.mjs [url]          (dev server, default http://127.0.0.1:5273/)
 */
import { chromium } from './browser-guard.mjs';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parquetWriteBuffer } from 'hyparquet-writer';
import { writeContainer } from './container.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const url = process.argv.find((a) => a.startsWith('http')) ?? 'http://127.0.0.1:5273/';
const OUT = path.join(ROOT, 'tools/.smoke');
mkdirSync(OUT, { recursive: true });

let seed = 11;
const R = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const pick = (xs) => xs[Math.floor(R() * xs.length)];

const COLS = {
  time: 'DOUBLE', event: 'STRING', player: 'STRING', team: 'STRING', life: 'STRING', Vehicle: 'STRING', ai: 'BOOLEAN',
  x: 'FLOAT', y: 'FLOAT', z: 'FLOAT', other: 'STRING', otherVehicle: 'STRING', otherLife: 'STRING', weapon: 'STRING',
  targetX: 'FLOAT', targetY: 'FLOAT', targetZ: 'FLOAT', hitLocalX: 'FLOAT', hitLocalY: 'FLOAT', hitLocalZ: 'FLOAT',
  hitDirX: 'FLOAT', hitDirY: 'FLOAT', hitDirZ: 'FLOAT', hitOutcome: 'STRING', calibre: 'FLOAT', ammoType: 'STRING', ammoName: 'STRING',
  turretYaw: 'FLOAT', gunPitch: 'FLOAT', rpm: 'FLOAT', fuel: 'FLOAT',
};

/** Two maps, two tanks a side; the counts of each kind of row, to check the loads against. */
async function synthSet(n) {
  const dir = path.join(OUT, 'purpose-set');
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(path.join(dir, '.tmp'), { recursive: true });
  const count = { position: 0, shot: 0, kill: 0, death: 0, all: 0, hitsOn: {} };
  for (let m = 0; m < n; m++) {
    const rows = [];
    const units = Array.from({ length: 8 }, (_, k) => ({ name: `p${k}`, team: k < 4 ? '1' : '2', life: `${100 + k}#1`, vehicle: k % 2 ? 'us_m1a2_sep' : 'ussr_t_72b3', x: k < 4 ? -700 : 700, z: (k % 4) * 80 }));
    for (let t = 0; t < 200; t++) {
      for (const u of units) rows.push({ time: t, event: 'position', player: u.name, team: u.team, life: u.life, Vehicle: u.vehicle, ai: false, x: u.x + t, y: 10, z: u.z, turretYaw: 0, gunPitch: 1, rpm: 2000 + R() * 500, fuel: 0.5 });
      if (R() < 0.5) {
        const a = pick(units), b = pick(units.filter((x) => x.team !== a.team));
        const out = R() < 0.15 ? 'kill' : R() < 0.5 ? 'penetration' : 'nonpenetration';
        rows.push({ time: t + 0.5, event: 'shot', player: a.name, team: a.team, life: a.life, Vehicle: a.vehicle, ai: false, x: a.x, y: 10, z: a.z, other: b.name, otherVehicle: b.vehicle, otherLife: b.life, targetX: b.x, targetY: 11, targetZ: b.z, hitLocalX: 3, hitLocalY: 1, hitLocalZ: 0, hitDirX: -1, hitDirY: 0, hitDirZ: 0, hitOutcome: out, calibre: 125, ammoType: 'APFSDS', ammoName: 'test_dart', weapon: 'gun' });
        count.hitsOn[b.vehicle] = (count.hitsOn[b.vehicle] ?? 0) + 1;
        if (out === 'kill') {
          rows.push({ time: t + 0.9, event: 'kill', player: a.name, team: a.team, life: a.life, Vehicle: a.vehicle, x: a.x, y: 10, z: a.z, other: b.name, otherVehicle: b.vehicle, weapon: 'gun' });
          rows.push({ time: t + 0.9, event: 'death', player: b.name, team: b.team, life: b.life, Vehicle: b.vehicle, x: b.x, y: 10, z: b.z, other: a.name });
        }
      }
    }
    for (const r of rows) {
      count[r.event]++;
      count.all++;
    }
    const columnData = Object.entries(COLS).map(([name, type]) => ({ name, type, data: rows.map((r) => r[name] ?? null) }));
    const stem = `purpose_map${m % 2}_${String(m).padStart(3, '0')}`;
    const file = path.join(dir, '.tmp', `${stem}.parquet`);
    writeFileSync(file, Buffer.from(parquetWriteBuffer({ columnData })));
    await writeContainer(path.join(dir, `${stem}.3dheat`), [{ file, role: 'table' }], {
      game: 'warthunder', match: stem, map: `test_map_${m % 2}`, mode: 'RB ground',
      started: new Date(Date.UTC(2026, 10, 1 + m, 12)).toISOString(), converter: { name: 'smoke', version: '0.9.0' },
    });
  }
  rmSync(path.join(dir, '.tmp'), { recursive: true, force: true });
  return { dir, count, files: Array.from({ length: n }, (_, m) => path.join(dir, `purpose_map${m % 2}_${String(m).padStart(3, '0')}.3dheat`)) };
}

const set = await synthSet(30);
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--enable-webgl', '--ignore-gpu-blocklist', '--renderer-process-limit=2', '--num-raster-threads=2'] });
const page = await browser.newPage({ viewport: { width: 1500, height: 950 } });
const errors = [];
page.on('console', (m) => m.type() === 'error' && !/Failed to load resource/.test(m.text()) && errors.push(m.text()));
page.on('pageerror', (e) => errors.push(String(e)));
let failed = 0;
async function step(name, fn) {
  try {
    const note = await fn();
    console.log(`ok   ${name}${note ? ` - ${note}` : ''}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}: ${e instanceof Error ? e.message : e}`);
    await page.screenshot({ path: path.join(OUT, `purpose-fail-${failed}.png`) }).catch(() => null);
  }
}
const expect = (cond, what) => {
  if (!cond) throw new Error(what);
};
const state = () =>
  page.evaluate(() => {
    const st = globalThis.__3dheat.useStore.getState();
    const vh = globalThis.__vh.getState();
    return { rows: st.dataset?.count ?? 0, attrs: (st.dataset?.attrs ?? []).map((a) => a.name), loading: st.load.active, error: st.load.error, hits: vh.active ? (vh.stats?.hits ?? 0) : -1, hitsRunning: !!vh.stats?.running, purpose: globalThis.__purpose.getState() };
  });
async function until(what, cond, ms = 120_000) {
  const t0 = Date.now();
  for (;;) {
    const s = await state();
    if (s.error) throw new Error(s.error);
    if (cond(s)) return s;
    if (Date.now() - t0 > ms) throw new Error(`${what}: not after ${ms / 1000} s (${JSON.stringify({ ...s, attrs: s.attrs.length })})`);
    await page.waitForTimeout(300);
  }
}
async function startFrames() {
  await page.evaluate(() => {
    globalThis.__frames = [];
    globalThis.__measuring = true;
    let last = performance.now();
    const tick = (now) => {
      globalThis.__frames.push(now - last);
      last = now;
      globalThis.__3dheat_engine?.invalidate?.(1);
      if (globalThis.__measuring) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}
const stopFrames = () =>
  page.evaluate(() => {
    globalThis.__measuring = false;
    const t = globalThis.__frames.slice(2).sort((a, b) => a - b);
    return { p99: t[Math.min(t.length - 1, Math.floor(t.length * 0.99))] ?? 0, max: t[t.length - 1] ?? 0, n: t.length };
  });

try {
  await page.goto(url, { timeout: 240_000 });
  await page.waitForFunction(() => !!globalThis.__3dheat_engine && !!globalThis.__3dheat, null, { timeout: 240_000 });
  await page.evaluate(async () => {
    globalThis.__vh = (await globalThis.__3dheat.modules['vehicle/mass/client']()).useHitMass;
    globalThis.__purpose = (await globalThis.__3dheat.modules['state/purpose']()).usePurpose;
  });

  await step('open the matches: the card asks what to see, with the views War Thunder gives', async () => {
    page.once('filechooser', (fc) => void fc.setFiles(set.files));
    await page.getByRole('button', { name: /^Open files/ }).first().click();
    await page.waitForSelector('[data-testid=purpose-list]', { timeout: 120_000 });
    const offered = await page.$$eval('[data-testid=purpose-list] input', (els) => els.map((e) => e.getAttribute('data-testid')));
    for (const id of ['kills', 'moves', 'vehicleHits', 'everything']) expect(offered.includes(`purpose-${id}`), `${id} not offered (${offered})`);
    expect(!offered.includes('purpose-personHits'), 'hits on people offered for War Thunder');
    await page.screenshot({ path: path.join(OUT, 'purpose-card.png') });
    return offered.join(', ');
  });

  await step('Kills and deaths loads exactly the kill and death rows, without the measures', async () => {
    await page.locator('[data-testid=purpose-kills]').check();
    const go = page.locator('[data-testid=load-card-go]');
    await page.waitForFunction(() => !document.querySelector('[data-testid=load-card-go]')?.hasAttribute('disabled'), null, { timeout: 120_000 });
    await startFrames();
    await go.click();
    const s = await until('kills loaded', (x) => !x.loading && x.rows > 0);
    const f = await stopFrames();
    expect(s.rows === set.count.kill + set.count.death, `${s.rows} rows, want ${set.count.kill + set.count.death}`);
    expect(!s.attrs.includes('rpm') && !s.attrs.includes('fuel'), `measures loaded: ${s.attrs}`);
    expect(s.purpose.shown === 'kills', `shown ${s.purpose.shown}`);
    await page.waitForSelector('[data-testid=purpose-switch]', { timeout: 30_000 });
    await page.screenshot({ path: path.join(OUT, 'purpose-kills.png') });
    return `${s.rows} rows of ${set.count.all}; frames p99 ${f.p99.toFixed(1)} max ${f.max.toFixed(1)} ms`;
  });

  await step('switch to Where everyone goes: only the position rows, the kills let go first', async () => {
    await page.evaluate(() => {
      // The kills' dataset must be gone before the positions arrive.
      globalThis.__sawEmpty = false;
      globalThis.__3dheat.useStore.subscribe((s) => {
        if (!s.dataset) globalThis.__sawEmpty = true;
      });
    });
    await page.locator('[data-testid=purpose-switch-moves]').click();
    const s = await until('moves loaded', (x) => !x.loading && x.rows > 0 && x.purpose.shown === 'moves');
    expect(s.rows === set.count.position, `${s.rows} rows, want ${set.count.position}`);
    expect(await page.evaluate(() => globalThis.__sawEmpty), 'the kills were not let go before the reload');
    return `${s.rows} rows`;
  });

  await step('switch to Hits on vehicles: the Vehicles tab reads only the hits, the rows let go', async () => {
    await page.locator('[data-testid=purpose-switch-vehicleHits]').click();
    const s = await until('hits loaded', (x) => x.hits > 0 && !x.hitsRunning);
    const want = Object.values(set.count.hitsOn).reduce((a, b) => a + b, 0);
    expect(s.hits === want, `${s.hits} hits, want ${want}`);
    expect(s.rows === 0, `rows still loaded: ${s.rows}`);
    await page.waitForSelector('[data-testid=purpose-switch]', { timeout: 30_000 });
    await page.screenshot({ path: path.join(OUT, 'purpose-hits.png') });
    return `${s.hits} hits`;
  });

  await step('memory full: the panel asks which vehicles; one kept, read again, only its hits', async () => {
    await page.evaluate(async () => {
      const mod = await globalThis.__3dheat.modules['vehicle/mass/client']();
      // A ceiling the first thousand hits pass (the store's first 1024 rows take 64 KB): the load stops after a third of the files.
      await mod.loadHits(mod.loadedHitFiles(), { budget: 70_000 });
    });
    await page.waitForSelector('[data-vhits=keep]', { timeout: 60_000 });
    const boxes = page.locator('[data-vhits=keep] input[type=checkbox]');
    const n = await boxes.count();
    expect(n >= 2, `${n} vehicles offered`);
    // Only the first vehicle.
    for (let i = 0; i < n; i++) if (await boxes.nth(i).isChecked()) await boxes.nth(i).uncheck();
    await boxes.nth(0).check();
    await page.screenshot({ path: path.join(OUT, 'purpose-keep.png') });
    await page.locator('[data-vhits=keep-go]').click();
    await page.waitForSelector('[data-vhits=only]', { timeout: 60_000 });
    const r = await page.evaluate(() => ({ stats: globalThis.__vh.getState().stats, only: globalThis.__vh.getState().only }));
    expect(r.only?.length === 1, `only ${r.only}`);
    expect(r.stats.stopped === 0, `${r.stats.stopped} files still unread`);
    expect(r.stats.hits === set.count.hitsOn[r.only[0]], `${r.stats.hits} hits, want ${set.count.hitsOn[r.only[0]]} on ${r.only[0]}`);
    return `${r.stats.hits} hits on ${r.only[0]}`;
  });

  await step('from the hit analysis back to Kills and deaths: the hits let go, the kill rows loaded', async () => {
    await page.locator('[data-testid=purpose-switch-kills]').click();
    const s = await until('kills again', (x) => !x.loading && x.rows > 0 && x.purpose.shown === 'kills');
    expect(s.hits === -1, 'the hit analysis still holds its hits');
    expect(s.rows === set.count.kill + set.count.death, `${s.rows} rows`);
    return `${s.rows} rows`;
  });

  await step('Everything: every row', async () => {
    await page.locator('[data-testid=purpose-switch-everything]').click();
    const s = await until('everything', (x) => !x.loading && x.rows > 0 && x.purpose.shown === 'everything');
    expect(s.rows === set.count.all, `${s.rows} rows, want ${set.count.all}`);
    return `${s.rows} rows`;
  });

  await step('no console errors', async () => {
    expect(errors.length === 0, errors.slice(0, 5).join(' | '));
  });
} finally {
  await browser.close();
}
console.log(failed ? `${failed} step(s) failed` : 'all steps passed');
process.exit(failed ? 1 : 0);
