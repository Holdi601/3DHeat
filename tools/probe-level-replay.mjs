/**
 * A converted match played on its own extracted level, as a user opens them: the Match tab, "Open files" with
 * the match's tables (and its `.match.json` / `.messages.parquet` beside them) and the level's `.glb` picked
 * together, Load. Headless Edge on this machine's graphics card. Per match it checks
 *
 *  - the match loads (rows, units) and the level comes with it (its trees, when it has some);
 *  - the units are on the level: nearly all positions inside the level's ground plan (a wrong axis or scale shows
 *    here first), and their heights within the level's height range;
 *  - the replay plays with figures while the camera circles the action: frame gaps p50/p99/max, unpaced (no vsync),
 *    so a gap is what a frame costs;
 *  - no page errors.
 *
 *   node tools/probe-level-replay.mjs [--url=http://127.0.0.1:5273/] [--backend=webgpu|webgl2] [--seconds=10]
 *        [--max-p99=33] [--max-frame=100] [--min-level-m=0] [--out=DIR] <match-folder-or-files> --level=<level.glb> [...]
 *
 * `--min-level-m`: the level must be at least that many metres across at the figures' scale (World of Warships
 * maps are tens of km: 10000 catches ships drawn at a person's scale).
 *
 * Each match is `--match=<folder of one match's files>` followed by its `--level=<level.glb>` (the level's
 * `.json` beside it is picked too). Real matches and levels stay local: nothing is written into the repo.
 * Needs the dev server. Hold the GPU lock (agent-rules) while it runs. Exit 1 when a check fails.
 */
import { chromium } from './browser-guard.mjs';
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

const argv = process.argv.slice(2);
const opt = (name, d) => argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? d;
const URL_ = opt('url', 'http://127.0.0.1:5273/');
const BACKEND = opt('backend', 'webgpu');
const SECONDS = Number(opt('seconds', 10));
const MAX_P99 = Number(opt('max-p99', 33));
const MAX_FRAME = Number(opt('max-frame', 100));
/** The level at least this many metres across at the figures' scale (0: not checked): a wrong scale draws the figures huge. */
const MIN_LEVEL_M = Number(opt('min-level-m', 0));
const OUT = resolve(opt('out', 'tools/.shots/level-replay'));
mkdirSync(OUT, { recursive: true });

/** The matches in the order given: each `--match=` with the `--level=` after it. */
const cases = [];
for (const a of argv) {
  if (a.startsWith('--match=')) cases.push({ match: resolve(a.slice(8)), level: null });
  else if (a.startsWith('--level=') && cases.length) cases[cases.length - 1].level = resolve(a.slice(8));
}
if (!cases.length || cases.some((c) => !c.level)) {
  console.log('usage: node tools/probe-level-replay.mjs --match=<folder> --level=<level.glb> [--match=... --level=...]');
  process.exit(2);
}

/** A match folder's files, or the one file given. */
const matchFiles = (p) => (statSync(p).isDirectory() ? readdirSync(p).map((f) => join(p, f)) : [p]).filter((f) => /\.(parquet|pq|json|3dheat)$/i.test(f));
const levelFiles = (glb) => {
  const side = join(dirname(glb), basename(glb).replace(/\.glb$/i, '.json'));
  return existsSync(side) ? [glb, side] : [glb];
};

const browser = await chromium.launch({
  headless: true,
  channel: 'msedge',
  args: ['--enable-unsafe-webgpu', '--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--disable-gpu-vsync', '--disable-frame-rate-limit', '--renderer-process-limit=2', '--num-raster-threads=2'],
});

let failed = false;
const results = [];
try {
  for (const c of cases) {
    const name = basename(c.level).replace(/\.glb$/i, '');
    const fails = [];
    const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.routeWebSocket(/./, () => {});
    await page.goto(`${URL_}?backend=${BACKEND}`, { waitUntil: 'domcontentloaded', timeout: 180_000 });
    await page.waitForFunction(() => Boolean(globalThis.__3dheat_engine?.live?.backend && globalThis.__3dheat_engine.live.backend !== 'none' && globalThis.__3dheat), null, { timeout: 180_000 });
    // The Match tab, its Open files, the match and the level together, Load.
    await page.keyboard.press('Control+Shift+3');
    await page.waitForTimeout(800);
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: /Open files/ }).first().click({ timeout: 20_000 });
    const t0 = Date.now();
    await (await chooser).setFiles([...matchFiles(c.match), ...levelFiles(c.level)]);
    await page.waitForTimeout(2500);
    // The load card's Load, once it has read what was picked.
    const load = page.locator('[data-testid=load-card-go]');
    if (await load.count()) {
      const ready = await page.waitForFunction(() => !document.querySelector('[data-testid=load-card-go]')?.disabled, null, { timeout: 120_000 }).then(() => true, () => false);
      if (!ready) {
        const card = await page.evaluate(() => document.querySelector('[data-testid=load-card-go]')?.closest('section, .card, div')?.parentElement?.innerText?.replace(/\s+/g, ' ').slice(0, 600));
        await page.screenshot({ path: join(OUT, `${name}-load-card.png`) }).catch(() => {});
        throw new Error(`Load stays disabled: ${card}`);
      }
      await load.first().click();
    }
    await page.waitForFunction(() => (globalThis.__3dheat.useStore.getState().dataset?.count ?? 0) > 0 && !!globalThis.__3dheat.useStore.getState().level, null, { timeout: 300_000 }).catch(() => {});
    // The level's uploads and the figures settle.
    await page.waitForFunction(() => !globalThis.__3dheat_engine.renderer?.uploadsPending, null, { timeout: 120_000 }).catch(() => {});
    const loadS = (Date.now() - t0) / 1000;
    const info = await page.evaluate(async () => {
      // The viewer's own figure scale (`data/worldUnits.ts`), not a copy of it.
      const { unitsPerMetreOf } = await import('/src/data/worldUnits.ts');
      const s = globalThis.__3dheat.useStore.getState();
      const d = s.dataset;
      const lv = s.level;
      if (!d || !lv) return { rows: d?.count ?? 0, level: !!lv };
      const b = lv.bounds;
      const padX = (b.maxX - b.minX) * 0.02;
      const padZ = (b.maxZ - b.minZ) * 0.02;
      const padY = Math.max(5, (b.maxY - b.minY) * 0.05);
      let inPlan = 0;
      let inHeight = 0;
      let n = 0;
      const step = Math.max(1, Math.floor(d.count / 200_000));
      for (let i = 0; i < d.count; i += step) {
        const x = d.px[i];
        const y = d.py[i];
        const z = d.pz[i];
        if (!Number.isFinite(x) || !Number.isFinite(z)) continue;
        n++;
        if (x >= b.minX - padX && x <= b.maxX + padX && z >= b.minZ - padZ && z <= b.maxZ + padZ) inPlan++;
        if (y >= b.minY - padY && y <= b.maxY + padY) inHeight++;
      }
      return {
        rows: d.count,
        units: d.personLabels.length,
        level: true,
        trees: lv.plants?.count ?? 0,
        triangles: lv.triangles ?? 0,
        inPlan: n ? inPlan / n : 0,
        inHeight: n ? inHeight / n : 0,
        bounds: b,
        backend: globalThis.__3dheat_engine.live.backend,
        mode: s.mode,
        // The figures' scale: data units a metre (the table's hints, `data/worldUnits.ts`).
        unitsPerMetre: unitsPerMetreOf(d),
      };
    });
    if (!info.rows) fails.push('the match did not load');
    if (!info.level) fails.push('the level did not load with it');
    if (MIN_LEVEL_M && info.bounds && info.unitsPerMetre) {
      const across = Math.max(info.bounds.maxX - info.bounds.minX, info.bounds.maxZ - info.bounds.minZ) / info.unitsPerMetre;
      if (across < MIN_LEVEL_M) fails.push(`the level is ${across.toFixed(0)} m across at the figures' scale, < ${MIN_LEVEL_M} m: figures drawn too big`);
    }
    if (info.level && info.rows) {
      if (info.inPlan < 0.95) fails.push(`only ${(info.inPlan * 100).toFixed(1)} % of positions on the level's ground plan`);
      if (info.inHeight < 0.95) fails.push(`only ${(info.inHeight * 100).toFixed(1)} % of heights within the level's`);
    }
    let motion = null;
    if (info.rows && info.level) {
      motion = await page.evaluate(
        (seconds) =>
          new Promise((done) => {
            const st = globalThis.__3dheat.useStore;
            const e = globalThis.__3dheat_engine;
            const d = st.getState().dataset;
            st.getState().patchTeam?.({ figures: true });
            st.getState().seek(d.timeRange[0] + (d.timeRange[1] - d.timeRange[0]) * 0.4);
            st.getState().patchTimeline({ mode: 'play', playing: true, speed: 4 });
            // The middle of the action: the units' mean position.
            let sx = 0;
            let sz = 0;
            let sy = 0;
            let n = 0;
            for (let i = 0; i < d.count; i += Math.max(1, Math.floor(d.count / 50_000))) {
              if (!Number.isFinite(d.px[i])) continue;
              sx += d.px[i];
              sy += d.py[i];
              sz += d.pz[i];
              n++;
            }
            const cx = sx / n;
            const cy = sy / n;
            const cz = sz / n;
            const b = st.getState().level.bounds;
            const r = Math.max(b.maxX - b.minX, b.maxZ - b.minZ) * 0.3;
            const gaps = [];
            let last = 0;
            let t0 = 0;
            let skip = 30;
            const tick = (now) => {
              if (!t0) t0 = now;
              else if (skip > 0) skip--;
              else gaps.push(now - last);
              last = now;
              const a = ((now - t0) / 1000) * 0.4;
              e.placeCamera({ x: cx + Math.cos(a) * r, y: cy + r * 0.45, z: cz + Math.sin(a) * r }, { x: cx, y: cy, z: cz });
              if (now - t0 < seconds * 1000) requestAnimationFrame(tick);
              else {
                const s = [...gaps].sort((x, y) => x - y);
                done({ frames: s.length, p50: +s[s.length >> 1].toFixed(2), p99: +s[Math.floor(s.length * 0.99)].toFixed(2), max: +s[s.length - 1].toFixed(2), drawnTrees: e.renderer?.plants?.planner?.trees ?? 0 });
              }
            };
            requestAnimationFrame(tick);
          }),
        SECONDS,
      );
      if (motion.p99 > MAX_P99) fails.push(`p99 ${motion.p99} ms > ${MAX_P99}`);
      if (motion.max > MAX_FRAME) fails.push(`longest frame ${motion.max} ms > ${MAX_FRAME}`);
      if (info.trees > 0 && !motion.drawnTrees) fails.push('a level with trees drew none');
    }
    await page.addStyleTag({ content: '[data-testid="start-screen"]{display:none!important}' }).catch(() => {});
    await page.screenshot({ path: join(OUT, `${name}-${BACKEND}.png`) }).catch(() => {});
    const errs = [...new Set(errors)].slice(0, 5);
    if (errs.length) fails.push(`page errors: ${errs.join(' | ')}`);
    results.push({ name, loadS, ...info, motion, fails });
    console.log(
      `${name} (${info.backend ?? '?'}): ${info.rows?.toLocaleString?.() ?? 0} rows, ${info.units ?? 0} units, ${(info.triangles ?? 0).toLocaleString()} tris, ${(info.trees ?? 0).toLocaleString()} trees, loaded in ${loadS.toFixed(1)} s; on plan ${((info.inPlan ?? 0) * 100).toFixed(1)} %, heights ${((info.inHeight ?? 0) * 100).toFixed(1)} %; figures at ${info.unitsPerMetre?.toFixed?.(4)} units a metre`,
    );
    if (motion) console.log(`  playing: p50 ${motion.p50} ms, p99 ${motion.p99} ms, max ${motion.max} ms over ${motion.frames} frames; ${motion.drawnTrees.toLocaleString()} trees drawn`);
    console.log(fails.length ? `  FAIL: ${fails.join('; ')}` : '  PASS');
    if (fails.length) failed = true;
    await page.close();
  }
} finally {
  writeFileSync(join(OUT, `results-${BACKEND}.json`), JSON.stringify(results, null, 1));
  await browser.close();
}
process.exitCode = failed ? 1 : 0;
