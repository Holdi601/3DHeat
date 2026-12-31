/**
 * The cloud from heat bricks (Stage 6, 3D) against the cloud from rows, in the real engine.
 *
 * Writes synthetic rows spread in 3D (clusters at several heights) to a Parquet file, has the core build their
 * octree (`heat3d-tiles --bricks`), then in the page draws the same rows as the volume cloud twice: from the rows
 * loaded (render/worldHeat.ts), and from the octree's bricks with no rows (render/heatBricks/), the camera and
 * exposure the same. Reports the pictures' difference (mean /255, share of pixels off by more than 8/255, SSIM of
 * the luminance), the exposure each meters on its own, the bricks read, time to the first and the settled cloud,
 * and frame times while the camera orbits over the bricks' cloud. Exits 1 past the gates.
 *
 *   node tools/probe-brick-cloud.mjs --tiles <heat3d-tiles.exe> [--rows 2] [--port 5293] [--dir <scratch>]
 *        [--seconds 8] [--shots <dir>]
 *
 * Needs a dev server (npx vite --port 5293) and a real GPU (WebGPU: the cloud from bricks is drawn there).
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from './browser-guard.mjs';

const arg = (k, d) => {
  const i = process.argv.indexOf(`--${k}`);
  return i > 0 ? process.argv[i + 1] : d;
};
const tilesExe = arg('tiles');
if (!tilesExe) throw new Error('--tiles <path to heat3d-tiles>');
const port = arg('port', '5293');
const dir = arg('dir', join(tmpdir(), 'probe-brick-cloud'));
const seconds = Number(arg('seconds', '8'));
const shots = arg('shots', null);
const wantRows = Number(arg('rows', '2')) * 1e6;
rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });

/** Row i of the synthetic load, deterministic (the page makes the same): clusters at several heights. */
const GEN = `(i) => {
  let a = (i * 2654435761 + 0x9e3779b9) >>> 0;
  const r = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const C = [[-1200, -800, 300, 350], [900, 600, 520, 250], [0, 0, 90, 500], [1500, -1400, 760, 180], [-300, 1300, 40, 300]];
  const c = C[Math.floor(r() * C.length)];
  const g = () => r() + r() + r() - 1.5;
  return [Math.fround(c[0] + g() * c[3]), Math.fround(c[1] + g() * c[3]), Math.fround(Math.max(0, c[2] + g() * c[3] * 0.4))];
}`;
const gen = eval(GEN);

async function open() {
  const browser = await chromium.launch({ channel: 'chromium', headless: true, args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--enable-gpu', '--js-flags=--max-old-space-size=8000'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.routeWebSocket(/./, () => {});
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`${m.type()}: ${m.text().slice(0, 400)}`);
  });
  await page.goto(`http://127.0.0.1:${port}/?backend=webgpu`, { waitUntil: 'domcontentloaded', timeout: 180_000 });
  await page.waitForFunction(() => Boolean(globalThis.__3dheat_engine?.live?.backend && globalThis.__3dheat_engine.live.backend !== 'none'), null, { timeout: 90_000 });
  await page.waitForTimeout(1500);
  return { browser, page, errors };
}

const { browser, page, errors } = await open();

/** The view alone (every panel over it hidden), as a data URL. */
async function canvasShot() {
  const box = await page.evaluate(() => {
    const c = [...document.querySelectorAll('canvas')].sort((a, b) => b.width * b.height - a.width * a.height)[0];
    for (let n = c; n && n.parentElement; n = n.parentElement) for (const sib of n.parentElement.children) if (sib !== n && sib.tagName !== 'CANVAS') sib.style.visibility = 'hidden';
    const r = c.getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  });
  await page.waitForTimeout(300);
  const png = await page.screenshot({ clip: box });
  await page.evaluate(() => {
    for (const e of document.querySelectorAll('[style*="visibility: hidden"]')) e.style.visibility = '';
  });
  return `data:image/png;base64,${png.toString('base64')}`;
}
let failed = false;
try {
  // The page's synthetic load sets the row count (players x ticks); its rows' places are ours.
  const count = await page.evaluate(async (rows) => {
    const H = globalThis.__3dheat;
    const ds = H.generateSynthetic({ ...H.DEFAULT_SYNTH, rows });
    globalThis.__probeDs = ds;
    return ds.count;
  }, wantRows);

  // The same rows as a Parquet file, and the core's octree of them.
  const { ParquetWriter, fileWriter } = await import('hyparquet-writer');
  const file = join(dir, 'rows.parquet');
  const cols = ['x', 'y', 'z'].map((name) => ({ name, type: 'FLOAT', repetition_type: 'REQUIRED' }));
  const w = new ParquetWriter({ writer: fileWriter(file), schema: [{ name: 'root', num_children: 3 }, ...cols], kvMetadata: [], statistics: true });
  const G = 1_000_000;
  for (let at = 0; at < count; at += G) {
    const n = Math.min(G, count - at);
    const x = new Float32Array(n);
    const y = new Float32Array(n);
    const z = new Float32Array(n);
    for (let k = 0; k < n; k++) [x[k], y[k], z[k]] = gen(at + k);
    w.write({ columnData: [{ name: 'x', data: x }, { name: 'y', data: y }, { name: 'z', data: z }], rowGroupSize: G });
  }
  w.finish();
  const cache = join(dir, 'heat-tiles');
  const built = execFileSync(tilesExe, [file, '--bricks', '--level', '4', '--cache', cache], { encoding: 'utf8' });
  const stat = JSON.parse(built.trim().split('\n').pop());
  const bdir = join(dir, 'heat-bricks', stat.key);
  const meta = JSON.parse(readFileSync(join(bdir, 'meta.json'), 'utf8'));
  const pack = readFileSync(join(bdir, 'bricks.bin'));
  console.log(`rows ${count}, octree leaf ${meta.leaf_level}, ${meta.z_cells} cells up, ${meta.bricks_written} bricks, ${(meta.bytes / 1e6).toFixed(1)} MB, built in ${stat.buildTotalMs.toFixed(0)} ms`);
  let requests = 0;
  let served = 0;
  await page.route('**/__heat3d_bricks', (route) => {
    const ids = JSON.parse(route.request().postData() ?? '[]');
    requests++;
    const parts = [Buffer.alloc(4)];
    for (const s of ids) {
      const id = BigInt(s);
      const l = Number(id >> 56n);
      const z = Number((id >> 38n) & 0x3ffffn);
      const y = Number((id >> 19n) & 0x7ffffn);
      const x = Number(id & 0x7ffffn);
      const side = 2 ** l;
      const at = meta.index[l]?.[String((z * side + y) * side + x)];
      const len = Buffer.alloc(4);
      if (at) {
        len.writeUInt32LE(at[1]);
        parts.push(len, pack.subarray(at[0], at[0] + at[1]));
        served += at[1];
      } else parts.push(len);
    }
    route.fulfill({ status: 200, body: Buffer.concat(parts), contentType: 'application/octet-stream' });
  });
  const info = {
    key: meta.key,
    x0: meta.x0,
    y0: meta.y0,
    z0: meta.z0,
    size: meta.size,
    leafLevel: meta.leaf_level,
    zCells: meta.z_cells,
    complete: true,
    estimateLevels: 0,
    rowsCounted: meta.rows_counted,
    rowsTotal: meta.rows_total,
    fraction: 1,
    how: meta.how,
    error: '',
    span: meta.span,
  };

  await page.evaluate(
    async ({ GEN, info, seconds }) => {
      const gen = (0, eval)(GEN);
      const H = globalThis.__3dheat;
      const eng = globalThis.__3dheat_engine;
      const st = () => H.useStore.getState();
      const raf = () => new Promise((r) => requestAnimationFrame(r));
      const ds = globalThis.__probeDs;
      // Data x, y across, z up: the world's X, Z and up (Y), as a pick of these columns is placed.
      let lo = [Infinity, Infinity, Infinity];
      let hi = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < ds.count; i++) {
        const [x, y, z] = gen(i);
        ds.px[i] = x;
        ds.pz[i] = y;
        ds.py[i] = z;
        lo = [Math.min(lo[0], x), Math.min(lo[1], z), Math.min(lo[2], y)];
        hi = [Math.max(hi[0], x), Math.max(hi[1], z), Math.max(hi[2], y)];
      }
      ds.bounds = { minX: lo[0], minY: lo[1], minZ: lo[2], maxX: hi[0], maxY: hi[1], maxZ: hi[2] };
      // The view alone: no ground grid or axes (drawn with rows, not with bricks alone).
      H.useStore.setState({ showGrid: false, showAxes: false });
      st().patchBudget({ adaptive: false, exact: true, heatScale: 1 });
      st().setMode('heat-simple');
      st().patchTimeline({ mode: 'all' });
      st().patchHeat({ display: 'volume', followExposure: true, exposureLocked: false, useCurve: false, weightBy: null });
      st().setDataset(ds);
      const live = eng.live;
      let until = performance.now() + 120_000;
      while (performance.now() < until && live.residentRows + live.droppedRows < ds.count) await raf();
      const view = () => {
        eng.camera.setOrientationDegrees(35, -32);
        eng.frameAround((lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2, Math.max(hi[0] - lo[0], hi[2] - lo[2]) * 0.55);
      };
      view();
      const settle = async (ok, ms) => {
        const t0 = performance.now();
        let still = 0;
        while (performance.now() - t0 < ms) {
          await raf();
          if (ok()) still++;
          else still = 0;
          if (still > 30) return performance.now() - t0;
        }
        return -1;
      };
      const rowsMs = await settle(() => !!live.worldHeat?.ready, 60_000);
      await new Promise((r) => setTimeout(r, 2500));
      const rowsSat = st().heat.saturation;
      const rowsCells = live.worldHeat?.cells ?? 0;
      // Rows out, the octree in; the rows' exposure kept for the picture, the bricks' own metered after.
      st().patchHeat({ followExposure: false, exposureLocked: true, saturation: rowsSat });
      await new Promise((r) => setTimeout(r, 500));
      globalThis.__probe = { lo, hi, view, settle, rowsMs, rowsSat, rowsCells };
      return null;
    },
    { GEN, info, seconds },
  );
  const shotRows = await canvasShot();
  await page.evaluate(
    async ({ info, seconds }) => {
      const H = globalThis.__3dheat;
      const eng = globalThis.__3dheat_engine;
      const st = () => H.useStore.getState();
      const raf = () => new Promise((r) => requestAnimationFrame(r));
      const live = eng.live;
      const { lo, hi, view, settle, rowsMs, rowsSat, rowsCells } = globalThis.__probe;
      st().setDataset(null);
      await raf();
      const { HeatBrickSource } = await import('/src/render/heatBricks/source.ts');
      let firstMs = -1;
      const transport = {
        query: async () => info,
        read: async (_key, ids) => {
          const res = await fetch('/__heat3d_bricks', { method: 'POST', body: JSON.stringify(ids.map(String)) });
          const buf = await res.arrayBuffer();
          const dv = new DataView(buf);
          const batch = { bricks: [], empty: [], pending: [], deferred: [] };
          let at = 4;
          for (const id of ids) {
            const n = dv.getUint32(at, true);
            at += 4;
            if (n === 0) batch.empty.push(id);
            else batch.bricks.push({ id, bytes: new Uint8Array(buf, at, n) });
            at += n;
          }
          return batch;
        },
      };
      view();
      const t0 = performance.now();
      const src = new HeatBrickSource(transport, { sx: 1, sz: 1, sv: 1 }, () => eng.invalidate(1));
      eng.setHeatBricks(src);
      src.start();
      let until = performance.now() + 60_000;
      while (performance.now() < until && !(live.worldHeat?.ready && (live.worldHeat?.bricks ?? 0) > 0)) await raf();
      firstMs = performance.now() - t0;
      const settledMs = (await settle(() => !!live.worldHeat?.settled && !!live.worldHeat?.ready, 60_000)) + firstMs;
      await new Promise((r) => setTimeout(r, 800));
      const bricksCells = live.worldHeat?.cells ?? 0;
      const used = { bricks: live.worldHeat?.bricks ?? 0, rows: live.worldHeat?.rows ?? 0 };
      globalThis.__probe = { ...globalThis.__probe, src, firstMs, settledMs, bricksCells, used };
      return null;
    },
    { info, seconds },
  );
  const shotBricks = await canvasShot();
  const r2 = await page.evaluate(
    async ({ seconds }) => {
      const H = globalThis.__3dheat;
      const eng = globalThis.__3dheat_engine;
      const st = () => H.useStore.getState();
      const raf = () => new Promise((r) => requestAnimationFrame(r));
      const { lo, hi, rowsMs, rowsSat, rowsCells, src, firstMs, settledMs, bricksCells, used } = globalThis.__probe;
      // Its own exposure, metered as a load is (from a wrong one, so a meter that never ran shows).
      st().patchHeat({ followExposure: true, exposureLocked: false, saturation: rowsSat * 3 });
      eng.invalidate(2);
      await new Promise((r) => setTimeout(r, 300));
      // The engine meters the cloud by itself once it is whole and shown alone.
      await new Promise((r) => setTimeout(r, 4000));
      const bricksSat = st().heat.saturation;
      // Orbit and dolly over the bricks' cloud: bricks stream about the camera.
      const dts = [];
      let last = performance.now();
      const end = last + seconds * 1000;
      for (let k = 0; performance.now() < end; k++) {
        eng.camera.setOrientationDegrees(eng.camera.yawDegrees + 0.4, Math.max(-80, Math.min(-15, eng.camera.pitchDegrees + Math.sin(k / 60) * 0.3)));
        if (k % 2 === 0) eng.frameAround((lo[0] + hi[0]) / 2 + Math.sin(k / 200) * 600, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2, (hi[0] - lo[0]) * (0.55 - 0.4 * Math.min(1, k / 400)));
        await raf();
        const now = performance.now();
        dts.push(now - last);
        last = now;
      }
      const s = dts.slice(30).sort((a, b) => a - b);
      const q = (p) => s[Math.min(s.length - 1, Math.floor(p * s.length))];
      eng.setHeatBricks(null);
      src.dispose();
      return { rowsMs, rowsSat, rowsCells, bricksCells, firstMs, settledMs, used, bricksSat, frames: { n: s.length, p50: q(0.5), p99: q(0.99), max: s[s.length - 1], over25: s.filter((v) => v > 25).length } };
    },
    { seconds },
  );
  Object.assign(r2, { shotRows, shotBricks });
  // The two pictures, pixel by pixel.
  const pics = await page.evaluate(async ({ a, b }) => {
    const load = async (u) => {
      const img = new Image();
      img.src = u;
      await img.decode();
      const c = new OffscreenCanvas(img.width, img.height);
      const g = c.getContext('2d');
      g.drawImage(img, 0, 0);
      return g.getImageData(0, 0, img.width, img.height).data;
    };
    const [p, q] = [await load(a), await load(b)];
    let sum = 0;
    let off = 0;
    const n = p.length / 4;
    const la = new Float32Array(n);
    const lb = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      let d = 0;
      for (let c = 0; c < 3; c++) d = Math.max(d, Math.abs(p[i * 4 + c] - q[i * 4 + c]));
      sum += d;
      if (d > 8) off++;
      la[i] = 0.299 * p[i * 4] + 0.587 * p[i * 4 + 1] + 0.114 * p[i * 4 + 2];
      lb[i] = 0.299 * q[i * 4] + 0.587 * q[i * 4 + 1] + 0.114 * q[i * 4 + 2];
    }
    // SSIM over 8 x 8 windows of the luminance.
    const W = Math.round(Math.sqrt(n * 1.6));
    const Hh = Math.round(n / W);
    let ssim = 0;
    let wins = 0;
    const C1 = (0.01 * 255) ** 2;
    const C2 = (0.03 * 255) ** 2;
    for (let y = 0; y + 8 <= Hh; y += 8) {
      for (let x = 0; x + 8 <= W; x += 8) {
        let ma = 0;
        let mb = 0;
        for (let j = 0; j < 8; j++) for (let i = 0; i < 8; i++) {
          ma += la[(y + j) * W + x + i];
          mb += lb[(y + j) * W + x + i];
        }
        ma /= 64;
        mb /= 64;
        let va = 0;
        let vb = 0;
        let cov = 0;
        for (let j = 0; j < 8; j++) for (let i = 0; i < 8; i++) {
          const da = la[(y + j) * W + x + i] - ma;
          const db = lb[(y + j) * W + x + i] - mb;
          va += da * da;
          vb += db * db;
          cov += da * db;
        }
        va /= 63;
        vb /= 63;
        cov /= 63;
        ssim += ((2 * ma * mb + C1) * (2 * cov + C2)) / ((ma * ma + mb * mb + C1) * (va + vb + C2));
        wins++;
      }
    }
    return { mean: sum / n, off: off / n, ssim: ssim / Math.max(1, wins) };
  }, { a: r2.shotRows, b: r2.shotBricks });
  if (shots) {
    mkdirSync(shots, { recursive: true });
    writeFileSync(join(shots, 'cloud-rows.png'), Buffer.from(r2.shotRows.split(',')[1], 'base64'));
    writeFileSync(join(shots, 'cloud-bricks.png'), Buffer.from(r2.shotBricks.split(',')[1], 'base64'));
  }
  const f = (v, d = 1) => (typeof v === 'number' ? v.toFixed(d) : String(v));
  console.log(`cloud from rows: ready ${f(r2.rowsMs, 0)} ms, grid ${r2.rowsCells} cells, exposure ${f(r2.rowsSat, 3)}`);
  console.log(`cloud from bricks: first ${f(r2.firstMs, 0)} ms, settled ${f(r2.settledMs, 0)} ms, grid ${r2.bricksCells} cells, ${r2.used.bricks} bricks of ${r2.used.rows} rows, ${requests} requests ${f(served / 1e6, 2)} MB, own exposure ${f(r2.bricksSat, 3)}`);
  console.log(`pictures rows vs bricks (same exposure): mean ${f(pics.mean, 2)}/255, ${f(pics.off * 100, 2)} % > 8/255, SSIM ${f(pics.ssim, 4)}`);
  console.log(`orbit over the bricks' cloud: frames p50/p99/max ${f(r2.frames.p50)}/${f(r2.frames.p99)}/${f(r2.frames.max)} ms, ${r2.frames.over25} of ${r2.frames.n} over 25 ms`);
  const expo = Math.abs(r2.bricksSat - r2.rowsSat) / Math.max(1e-9, r2.rowsSat);
  if (r2.rowsCells !== r2.bricksCells) failed = (console.log(`FAIL: grids differ (${r2.rowsCells} vs ${r2.bricksCells} cells)`), true);
  if (r2.used.rows !== count) failed = (console.log(`FAIL: bricks hold ${r2.used.rows} rows, not ${count}`), true);
  if (pics.mean > 2 || pics.ssim < 0.97) failed = (console.log('FAIL: pictures past the gates (mean 2/255, SSIM 0.97)'), true);
  if (expo > 0.05) failed = (console.log(`FAIL: exposures differ by ${f(expo * 100)} %`), true);
  if (errors.length) console.log(`page errors: ${errors.slice(0, 5).join(' | ')}`);
} finally {
  await browser.close().catch(() => {});
  if (!arg('keep', null)) rmSync(dir, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
