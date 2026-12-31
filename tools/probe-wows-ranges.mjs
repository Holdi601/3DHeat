/**
 * The ranges a World of Warships replay gives its ships, in a real browser: loads a converted replay (heat3d-wows
 * 0.11.0 or later, with `range` rows), plays it in the Match tab with every ship's ranges of every kind on, and checks
 *  - rings are drawn, each at its range's metres / 30 data units (the game's distances: `gameUnitsPerMetreOf`);
 *  - a consumable's range only while it works (`range_on`), the panel's count honest;
 *  - building the ranges costs under 1 ms a frame for all ships (median of 200 builds).
 * Exit code 1 on a failed check. Pictures (they show the replay: keep them local) in SHOTS or H:/temp/wows-ranges.
 *
 *   node tools/probe-wows-ranges.mjs <replay.parquet> [port=5391]
 */
import { chromium } from './browser-guard.mjs';
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const file = process.argv[2];
const PORT = Number(process.argv[3] ?? 5391);
if (!file) throw new Error('a converted replay (.parquet) is needed');
const OUT = process.env.SHOTS ?? 'H:/temp/wows-ranges/shots';
mkdirSync(OUT, { recursive: true });

const server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'], { stdio: ['ignore', 'pipe', 'pipe'] });
await new Promise((res, rej) => {
  const t = setTimeout(() => rej(new Error('dev server did not start')), 120_000);
  server.stdout.on('data', (b) => {
    if (/Local/.test(String(b).replace(/\x1b\[[0-9;]*m/g, ''))) {
      clearTimeout(t);
      res();
    }
  });
  server.on('exit', (c) => rej(new Error(`dev server exited ${c}`)));
});

const failures = [];
const check = (ok, what) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) failures.push(what);
};

const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--renderer-process-limit=2', '--num-raster-threads=2'] });
try {
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`http://127.0.0.1:${PORT}/?backend=webgl2`);
  await page.waitForFunction(() => Boolean(globalThis.__3dheat_engine?.live?.backend && globalThis.__3dheat_engine.live.backend !== 'none'), null, { timeout: 180_000 });
  await page.evaluate(() => {
    const i = document.createElement('input');
    i.type = 'file';
    i.id = 'probe-files';
    i.style.display = 'none';
    document.body.appendChild(i);
  });
  await page.setInputFiles('#probe-files', [file]);
  await page.evaluate(async () => {
    const { loader } = await import('/src/data/loader.ts');
    const { autoMap } = await import('/src/data/automap.ts');
    const H = globalThis.__3dheat;
    const files = [...document.getElementById('probe-files').files];
    const preview = await loader.preview(files[0]);
    const mapping = autoMap({ columns: preview.columns, rows: preview.rows, numeric: preview.numeric, logicalTypes: preview.logicalTypes, hints: preview.hints, constant: preview.constant, fileCount: 1 });
    const size = await loader.measure(files);
    const ds = await loader.ingest(files, mapping, preview.columns, 'probe', 1, size.rows, () => {}, { threads: 2, ram: H.useStore.getState().budgets.ram });
    const { prepareUnits } = await import('/src/ui/replay/units.ts');
    await prepareUnits(ds);
    H.useStore.getState().setDataset(ds);
    const st = H.useStore.getState();
    st.setMode('team');
    st.patchTeam({ figures: true });
    const rs = (await H.modules['state/replayStore']()).useReplayStore;
    const all = Object.fromEntries(Object.keys(rs.getState().ranges.kinds).map((k) => [k, true]));
    rs.getState().setRanges({ on: true, kinds: all, groups: { own: true, allies: true, enemies: true, picked: true }, maxUnits: 32 });
    st.seek(ds.timeRange[0] + (ds.timeRange[1] - ds.timeRange[0]) * 0.35);
    st.patchTimeline({ mode: 'play', window: 'cumulative', playing: false });
    globalThis.__3dheat_engine.frameDataset(true);
  });
  const ready = await page.waitForFunction(() => !!globalThis.__3dheat_engine.rangeLayer.recorded.set, null, { timeout: 60_000 }).then(() => true, () => false);
  if (!ready) {
    const state = await page.evaluate(async () => {
      const e = globalThis.__3dheat_engine;
      const H = globalThis.__3dheat;
      const d = H.useStore.getState().dataset;
      const rs = (await H.modules['state/replayStore']()).useReplayStore.getState().ranges;
      return { rows: d?.count, mode: H.useStore.getState().mode, tracks: e.liveTracks?.length, on: rs.on, hasRangeName: !!d?.attrs.some((a) => a.name === 'rangeName'), reader: { done: e.rangeLayer.recorded.done } };
    });
    console.log('not ready: ' + JSON.stringify(state) + ' ' + errors.slice(0, 3).join(' | '));
    throw new Error('the ranges were not read');
  }
  await page.waitForTimeout(3000);

  const result = await page.evaluate(async () => {
    const e = globalThis.__3dheat_engine;
    const H = globalThis.__3dheat;
    const d = H.useStore.getState().dataset;
    const { gameUnitsPerMetreOf } = await import('/src/data/worldUnits.ts');
    const { useRangeInfo } = await import('/src/ranges/layer.ts');
    const k = gameUnitsPerMetreOf(d);
    const draw = e.rangeDraw;
    const set = e.rangeLayer.recorded.set;
    const info = useRangeInfo.getState().data;
    // Every ring's radius is one of its unit's ranges working now (as the frame's build listed them) at k.
    const t = H.useStore.getState().timeline.playhead;
    let matched = 0;
    const radii = [];
    for (let i = 0; draw && i < draw.count; i++) radii.push(draw.shells[i * 24 + 3]);
    const expected = new Set();
    for (const u of info?.units ?? []) for (const a of u.ranges) if (a.on) expected.add(Math.fround(a.metres * k));
    for (const r of radii) if (expected.has(Math.fround(r))) matched++;
    // Build cost, all ships, all kinds.
    const tracks = e.liveTracks.map((tr) => ({ person: tr.person, row: tr.row, x: tr.x, y: tr.y, z: tr.z, fwd: [0, 0, -1], team: d.personTeam ? d.personTeam[tr.person] : -1 }));
    const rs = (await H.modules['state/replayStore']()).useReplayStore.getState().ranges;
    const ctx = { settings: rs, kindOf: () => null, vehicleOf: () => '', selected: new Set(), colourOf: () => [1, 0, 0], camera: [0, 0, 0], origin: [0, 0, 0], k, t, floorY: 0 };
    const times = [];
    for (let i = 0; i < 200; i++) {
      const a = performance.now();
      e.rangeLayer.build(d, tracks, ctx);
      times.push(performance.now() - a);
    }
    times.sort((a, b) => a - b);
    return { k, rings: radii.length, matched, units: info?.units.length ?? 0, total: info?.total ?? 0, ships: set.byPerson.size, median: times[100], p99: times[197] };
  });
  console.log(JSON.stringify(result));
  check(Math.abs(result.k - 1 / 30) < 1e-9, `game distances 30 m a unit (k ${result.k.toFixed(5)})`);
  check(result.rings > 0, `rings drawn: ${result.rings} for ${result.units} of ${result.total} ships in view (${result.ships} with ranges)`);
  check(result.matched === result.rings, `every ring at its range's metres / 30 (${result.matched} of ${result.rings})`);
  check(result.units <= 32 && result.units <= result.total, 'honest count');
  check(result.median < 1, `build ${result.median.toFixed(3)} ms median, ${result.p99.toFixed(3)} ms p99 (under 1 ms)`);
  // Pictures from above, near the own ship.
  await page.evaluate(async () => {
    const e = globalThis.__3dheat_engine;
    e.frameDataset(true);
  });
  await page.waitForTimeout(2000);
  await page.screenshot({ path: join(OUT, 'wows-ranges-overview.png') });
  // The defaults (own ship: detection, main guns, torpedoes, radar, hydro) and the panel as a user opens it.
  await page.evaluate(async () => {
    const H = globalThis.__3dheat;
    const rs = (await H.modules['state/replayStore']()).useReplayStore;
    const { DEFAULT_RANGES } = await import('/src/ranges/settings.ts');
    rs.getState().setRanges({ ...DEFAULT_RANGES, on: true });
  });
  await page.getByRole('tab', { name: 'Match' }).click().catch(() => {});
  await page.waitForTimeout(1500);
  await page.getByText('Explore', { exact: true }).first().click().catch(() => {});
  await page.waitForTimeout(2500);
  const section = page.getByText(/^\W*Engagement ranges\W*$/).first();
  console.log(`section titles found: ${await page.getByText('Engagement ranges', { exact: true }).count()}; ${await page.evaluate(() => { const t = document.body.innerText; const i = t.indexOf('ngagement'); return i < 0 ? 'not in the page; sections: ' + [...document.querySelectorAll('button, summary, h3, h4')].map((e) => e.textContent.trim()).filter((x) => x && x.length < 40).slice(0, 60).join(' / ') : t.slice(i - 20, i + 40); })}`);
  await section.scrollIntoViewIfNeeded().catch(() => {});
  await section.click().catch((e) => console.log('section click: ' + e.message.split('\n')[0]));
  await page.waitForTimeout(1500);
  const panel = await page.getByText('Seen by ships from').count();
  check(panel > 0, 'the panel lists the replay\'s range kinds');
  await page.screenshot({ path: join(OUT, 'wows-ranges-defaults.png') });
  check(!errors.length, `no page errors${errors.length ? ': ' + errors.slice(0, 3).join(' | ') : ''}`);
} finally {
  await browser.close();
  server.kill();
}
process.exit(failures.length ? 1 : 0);
