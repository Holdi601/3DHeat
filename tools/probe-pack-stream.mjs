/**
 * Frames while game models stream in: a recording is loaded and played at once, the camera flies over the units
 * while their pack models are fetched, built, put on the GPU and swapped in, and every frame gap and every long task
 * on the page's thread is kept. Says the gaps' median, p99 and max and the long tasks while the models arrive (until
 * every model asked for is in place) and after, with how many models were asked for and in place. Exit 1 when a
 * frame while they arrive is over `--max-frame` ms or their p99 over `--max-p99` ms.
 *
 * Synthetic (the default; nothing of a game): writes a model pack of `--models` heavy textured types and a recording
 * of `--units` units of them, starts the dev server with that pack on `--port` and checks the thresholds - the
 * regression probe for the frame path while models stream in (agent rule: frame drops judged by p99/max under motion).
 *
 *   node tools/probe-pack-stream.mjs [--models=24] [--units=96] [--port=5297] [--backend=webgpu|webgl2]
 *        [--seconds=20] [--max-p99=34] [--max-frame=60] [--out=DIR]
 *
 * A real recording instead (kept local, nothing written to the repo), against a dev server already running with the
 * local packs (`tools/local-data.json`): `--url=http://127.0.0.1:5273/ --match=<recording files or folder>
 * [--level=<.glb>]` (the level's `.json` beside it is picked too). `--shots`: a picture at the end into `--out`.
 *
 * The app's native viewport instead: `--target=app --exe=<3dheat-app.exe>` (a copy of the app with a `dist` beside it,
 * or the app as built). Started with its window hidden, its own data folder and the levels folder `--levels=<dir>`
 * (synthetic: the pack written under `--out`); driven over its DevTools port. Then the viewport's own present intervals
 * (`NativeRenderer.times`) are judged too, and the page's frames as the packets' pace.
 *
 * Headless Edge (or the app) on this machine's graphics card: hold the GPU lock (agent rules) while it runs.
 */

import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { deflateSync } from 'node:zlib';

const argv = process.argv.slice(2);
const opt = (name, d) => argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? d;
const MODELS = Number(opt('models', 24));
const UNITS = Number(opt('units', 96));
const PORT = Number(opt('port', 5297));
const BACKEND = opt('backend', 'webgpu');
const SECONDS = Number(opt('seconds', 20));
const MAX_P99 = Number(opt('max-p99', 34));
const MAX_FRAME = Number(opt('max-frame', 60));
const OUT = resolve(opt('out', 'tools/.shots/pack-stream'));
const SHOTS = argv.includes('--shots');
const matches = argv.filter((a) => a.startsWith('--match=')).map((a) => resolve(a.slice(8)));
const LEVEL = opt('level', '');
const TARGET = opt('target', 'browser');
const APP = TARGET === 'app';
const EXE = opt('exe', '');
const CDP = Number(opt('cdp', 9351));
const REAL = matches.length > 0;
const URL_ = opt('url', REAL ? 'http://127.0.0.1:5273/' : `http://127.0.0.1:${PORT}/`);
mkdirSync(OUT, { recursive: true });

// ------------------------------------------------------------------ a synthetic pack (PNG, glb)

const CRC = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc = (b) => {
  let c = 0xffffffff;
  for (const x of b) c = CRC[(c ^ x) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'ascii');
  data.copy(out, 8);
  out.writeUInt32BE(crc(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}
function png(w, h, px) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw.set(px(x, y), y * (w * 4 + 1) + 1 + x * 4);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/** Boxes into one primitive: positions, texture coordinates, 32-bit indices. */
function boxes(list) {
  const p = [];
  const uv = [];
  const idx = [];
  for (const [lo, hi] of list)
    for (let a = 0; a < 3; a++)
      for (const s of [-1, 1]) {
        const b = (a + 1) % 3;
        const c = (a + 2) % 3;
        const base = p.length / 3;
        for (const [u, v] of [[0, 0], [1, 0], [1, 1], [0, 1]]) {
          const q = [0, 0, 0];
          q[a] = s > 0 ? hi[a] : lo[a];
          q[b] = lo[b] + u * (hi[b] - lo[b]);
          q[c] = lo[c] + v * (hi[c] - lo[c]);
          p.push(...q);
          uv.push(u, v);
        }
        if (s > 0) idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
        else idx.push(base, base + 2, base + 1, base, base + 3, base + 2);
      }
  return { p: new Float32Array(p), uv: new Float32Array(uv), idx: new Uint32Array(idx) };
}

function glb(json, views) {
  let size = 0;
  const bufferViews = views.map((b) => {
    const v = { buffer: 0, byteOffset: size, byteLength: b.length };
    size += (b.length + 3) & ~3;
    return v;
  });
  const bin = Buffer.alloc(size);
  views.forEach((b, k) => bin.set(b, bufferViews[k].byteOffset));
  let js = Buffer.from(JSON.stringify({ asset: { version: '2.0' }, ...json, bufferViews, buffers: [{ byteLength: size }] }));
  if (js.length & 3) js = Buffer.concat([js, Buffer.alloc(4 - (js.length & 3), 32)]);
  const head = Buffer.alloc(20);
  head.writeUInt32LE(0x46546c67, 0);
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(28 + js.length + bin.length, 8);
  head.writeUInt32LE(js.length, 12);
  head.writeUInt32LE(0x4e4f534a, 16);
  const bh = Buffer.alloc(8);
  bh.writeUInt32LE(bin.length, 0);
  bh.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([head, js, bh, bin]);
}

/**
 * A heavy ship-like model: a hull of `n` plates (12 triangles each) at lod0, a fifth and a twentieth of them at lod1
 * and lod2, a turret and its gun, one camouflage image of its own.
 */
function heavy(seed, n) {
  const views = [];
  const accessors = [];
  const meshes = [];
  const view = (b) => views.push(Buffer.from(b.buffer, b.byteOffset, b.byteLength)) - 1;
  const prim = (q, material) => ({
    attributes: {
      POSITION: accessors.push({ bufferView: view(q.p), componentType: 5126, count: q.p.length / 3, type: 'VEC3' }) - 1,
      TEXCOORD_0: accessors.push({ bufferView: view(q.uv), componentType: 5126, count: q.uv.length / 2, type: 'VEC2' }) - 1,
    },
    indices: accessors.push({ bufferView: view(q.idx), componentType: 5125, count: q.idx.length, type: 'SCALAR' }) - 1,
    material,
  });
  let r = seed * 7919 + 1;
  const rnd = () => (r = (r * 16807) % 2147483647) / 2147483647;
  const L = 60 + seed * 3;
  const plates = (k) =>
    Array.from({ length: k }, () => {
      const x = (rnd() - 0.5) * L;
      const w = 2 + 5 * (1 - (2 * Math.abs(x)) / L);
      const y = rnd() * 6;
      const z = (rnd() - 0.5) * w;
      const s = 0.4 + rnd() * 1.6;
      return [[x - s, y, z - s * 0.5], [x + s, y + s * 0.6, z + s * 0.5]];
    });
  const nodes = [{ name: 'unit', children: [], extras: { anchor: 'ground' } }];
  for (const [l, share] of [[0, 1], [1, 0.2], [2, 0.05]]) {
    const li = nodes.push({ name: `lod${l}`, children: [] }) - 1;
    nodes[0].children.push(li);
    const part = (name, prims, extras) => {
      const m = meshes.push({ primitives: prims }) - 1;
      nodes[li].children.push(nodes.push({ name, mesh: m, ...(extras ? { extras } : {}) }) - 1);
    };
    part('hull', [prim(boxes([[[-L / 2, 0, -3], [L / 2, 3, 3]], ...plates(Math.max(4, Math.round(n * share)))]), 0)]);
    part('turret', [prim(boxes([[[-3, 6, -2], [3, 8, 2]]]), 0)], { joint: 'yaw', pivot: [L * 0.25, 6, 0] });
    part('gun', [prim(boxes([[[3, 6.8, -0.2], [12, 7.2, 0.2]]]), 1)], { joint: 'pitch', pivot: [3, 7, 0], parent: 'turret' });
  }
  const camo = png(512, 512, (x, y) => {
    const v = Math.sin(x / 23 + seed) + Math.sin(y / 31 + seed * 2) + Math.sin((x + y) / 17 + seed * 3);
    return v > 1 ? [70, 80, 90, 255] : v > -0.5 ? [120, 130, 140, 255] : [40, 45, 55, 255];
  });
  return glb(
    {
      nodes,
      meshes,
      accessors,
      materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } }, extras: { kind: 'paint' } }, { pbrMetallicRoughness: { baseColorFactor: [0.1, 0.1, 0.1, 1] } }],
      textures: [{ source: 0 }],
      images: [{ bufferView: view(camo), mimeType: 'image/png' }],
    },
    views,
  );
}

// ------------------------------------------------------------------ the page

let server = null;
let csv = null;
const GAME = 'streamprobe';
const LEVELS = resolve(opt('levels', join(OUT, 'levels')));
let csvFile = null;
if (!REAL) {
  const PACK = join(LEVELS, 'model-packs', GAME);
  mkdirSync(PACK, { recursive: true });
  const units = {};
  for (let i = 0; i < MODELS; i++) {
    const id = `streamprobe_${String(i).padStart(2, '0')}`;
    writeFileSync(join(PACK, `${id}.glb`), heavy(i + 1, 4000));
    units[id] = { file: `${id}.glb`, name: `Stream ${i}`, domain: 'sea', kind: 'ship', type: 'destroyer' };
  }
  writeFileSync(join(PACK, 'model-pack.json'), JSON.stringify({ format: '3dheat-model-pack', version: 1, game: GAME, units }));
  const ids = Object.keys(units);
  const rows = ['time,player_id,team,x,y,z,yaw,vehicle'];
  const side = Math.ceil(Math.sqrt(UNITS));
  for (let t = 0; t <= 120; t += 0.5)
    for (let u = 0; u < UNITS; u++) {
      const heading = ((u * 37) % 360) * (Math.PI / 180);
      const x0 = (u % side) * 160;
      const z0 = Math.floor(u / side) * 160;
      rows.push(`${t},p${u},${u % 2 ? 'red' : 'blue'},${(x0 + Math.cos(heading) * 0.8 * t).toFixed(2)},${(z0 + Math.sin(heading) * 0.8 * t).toFixed(2)},0,${((heading * 180) / Math.PI).toFixed(1)},${ids[u % ids.length]}`);
    }
  csv = Buffer.from(rows.join('\n'));
  csvFile = join(OUT, 'units.csv');
  writeFileSync(csvFile, csv);
  console.log(`synthetic pack: ${MODELS} models in ${PACK}; recording: ${UNITS} units`);
}
if (!REAL && !APP) {
  const PACK = join(LEVELS, 'model-packs', GAME);
  server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', String(PORT), '--strictPort', '--host', '127.0.0.1', '--bypass-lock'], {
    env: { ...process.env, HEAT3D_MODEL_PACK: PACK, BROWSER: 'none' },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error('dev server did not start')), 120_000);
    server.stdout.on('data', (d) => {
      if (/Local:|ready in/i.test(String(d))) {
        clearTimeout(t);
        res();
      }
    });
    server.on('exit', (c) => rej(new Error(`dev server exited ${c}`)));
  });
}

let app = null;
let appLog = '';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** The app started hidden with its own data folder, and its page over the DevTools port. */
async function openApp() {
  if (!EXE) throw new Error('--exe is required with --target=app');
  const data = join(OUT, 'app-data');
  rmSync(data, { recursive: true, force: true });
  app = spawn(EXE, [], {
    env: {
      ...process.env,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${CDP}`,
      HEAT3D_HIDDEN_WINDOW: '1',
      HEAT3D_DATA_DIR: join(data, 'data'),
      HEAT3D_LEVELS: LEVELS,
      WEBVIEW2_USER_DATA_FOLDER: join(data, 'webview2'),
      APPDATA: join(data, 'appdata'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  app.stdout.on('data', (d) => (appLog += d));
  app.stderr.on('data', (d) => (appLog += d));
  let b = null;
  for (const until = Date.now() + 120_000; !b && Date.now() < until; ) {
    try {
      b = await chromium.connectOverCDP(`http://127.0.0.1:${CDP}`);
    } catch {
      await sleep(200);
    }
  }
  if (!b) throw new Error(`no DevTools port: ${appLog.slice(-2000)}`);
  let page = null;
  for (let i = 0; i < 300 && !page; i++) {
    page = b
      .contexts()
      .flatMap((c) => c.pages())
      .find((p) => /tauri\.localhost|127\.0\.0\.1/.test(p.url()));
    if (!page) await sleep(100);
  }
  await page.waitForFunction(() => !!globalThis.__heat3dNative && !!globalThis.__3dheat_engine, null, { timeout: 90_000 });
  return { browser: b, page };
}

/** `files` (paths) into the app as the flicker gate does: a hidden file input, then the native hook's load. */
async function appLoad(page, files, game) {
  await page.evaluate(() => {
    const i = document.createElement('input');
    i.type = 'file';
    i.multiple = true;
    i.id = '__stream_files';
    i.style.display = 'none';
    document.body.appendChild(i);
  });
  const cdp = await page.context().newCDPSession(page);
  const { root } = await cdp.send('DOM.getDocument');
  const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: '#__stream_files' });
  await cdp.send('DOM.setFileInputFiles', { nodeId, files });
  await cdp.detach().catch(() => {});
  await page.evaluate(async (g) => {
    const n = globalThis.__heat3dNative;
    if (g) await n.skins(undefined, g);
    const fs = [...document.getElementById('__stream_files').files];
    const data = fs.filter((f) => !/\.(glb|json)$/i.test(f.name));
    await n.loadFiles(data, 1, undefined, true);
  }, game);
}

let browser = null;
let failed = false;
try {
  let page;
  const errors = [];
  if (APP) {
    const o = await openApp();
    browser = o.browser;
    page = o.page;
    page.on('pageerror', (e) => errors.push(e.message));
    await page.waitForFunction(async () => ((await globalThis.__heat3dNative.models()).installed ?? true) !== false, null, { timeout: 120_000, polling: 500 }).catch(() => {});
    await appLoad(page, REAL ? matches.flatMap((p) => (statSync(p).isDirectory() ? readdirSync(p).map((f) => join(p, f)) : [p])) : [csvFile], REAL ? null : GAME);
    await page.waitForFunction(async () => ((await globalThis.__heat3dNative.store()).getState().dataset?.count ?? 0) > 0, null, { timeout: 300_000, polling: 250 });
  } else {
    browser = await chromium.launch({
      headless: true,
      channel: 'msedge',
      args: ['--enable-unsafe-webgpu', '--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--disable-gpu-vsync', '--disable-frame-rate-limit', '--renderer-process-limit=2', '--num-raster-threads=2'],
    });
    page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
    page.on('pageerror', (e) => errors.push(e.message));
    await page.routeWebSocket(/./, () => {});
    if (csv) await page.route('**/__streamprobe/units.csv', (r) => r.fulfill({ body: csv, contentType: 'text/csv' }));
    await page.goto(`${URL_}?backend=${BACKEND}`, { waitUntil: 'domcontentloaded', timeout: 180_000 });
    await page.waitForFunction(() => Boolean(globalThis.__3dheat_engine?.live?.backend && globalThis.__3dheat_engine.live.backend !== 'none' && globalThis.__3dheat), null, { timeout: 180_000 });
    // The pack indexes are installed off the frame path after start: a recording loaded before names no model.
    await page.waitForFunction(async () => (await import('/src/figures/figurepack.ts')).packGames().length > 0, null, { timeout: 120_000, polling: 500 }).catch(() => {});
  }
  if (APP) {
    // loaded above
  } else if (REAL) {
    const files = matches.flatMap((p) => (statSync(p).isDirectory() ? readdirSync(p).map((f) => join(p, f)) : [p])).filter((f) => /\.(parquet|pq|json|3dheat|csv)$/i.test(f));
    if (LEVEL) {
      files.push(resolve(LEVEL));
      const side = join(dirname(resolve(LEVEL)), basename(LEVEL).replace(/\.glb$/i, '.json'));
      if (existsSync(side)) files.push(side);
    }
    await page.keyboard.press('Control+Shift+3');
    await page.waitForTimeout(800);
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: /Open files/ }).first().click({ timeout: 20_000 });
    await (await chooser).setFiles(files);
    await page.waitForTimeout(2500);
    const load = page.locator('[data-testid=load-card-go]');
    if (await load.count()) {
      await page.waitForFunction(() => !document.querySelector('[data-testid=load-card-go]')?.disabled, null, { timeout: 120_000 });
      await load.first().click();
    }
    await page.waitForFunction((lv) => (globalThis.__3dheat.useStore.getState().dataset?.count ?? 0) > 0 && (!lv || !!globalThis.__3dheat.useStore.getState().level), !!LEVEL, { timeout: 300_000 });
  } else {
    await page.evaluate(async (game) => {
      const { useModelChoice, OTHER_DATA } = await import('/src/figures/modelChoice.ts');
      useModelChoice.getState().set(OTHER_DATA, game);
      await globalThis.__3dheat.loadUrls(['/__streamprobe/units.csv']);
    }, GAME);
  }
  // Played at once, the camera flying low over the units while their models come in.
  const result = await page.evaluate(
    async ({ seconds }) => {
      const nat = globalThis.__heat3dNative;
      const e = globalThis.__3dheat_engine;
      const st = nat ? await nat.store() : globalThis.__3dheat.useStore;
      st.getState().setMode('team');
      st.getState().patchTeam({ figures: true });
      const d = st.getState().dataset;
      st.getState().seek(d.timeRange[0] + (d.timeRange[1] - d.timeRange[0]) * 0.3);
      st.getState().patchTimeline({ mode: 'play', window: 'cumulative', playing: true, speed: 1 });
      // The models' state: in the app through its hook (no source modules there), polled off the frame.
      let models = { asked: 0, here: 0 };
      const pm = nat ? null : await import('/src/figures/packModels.ts');
      const poll = nat
        ? setInterval(() => void nat.models().then((m) => (models = m)), 250)
        : null;
      const modelsNow = () => (pm ? pm.packModelsState() : models);
      // The viewport's own presents (the app): its intervals, read every half second.
      const presents = [];
      const times = e.renderer?.times ? setInterval(() => void e.renderer.times().then((t) => t && presents.push({ at: performance.now(), iv: t.intervals })), 500) : null;
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity, sy = 0, n = 0;
      for (let i = 0; i < d.count; i += Math.max(1, Math.floor(d.count / 50_000))) {
        if (!Number.isFinite(d.px[i])) continue;
        minX = Math.min(minX, d.px[i]);
        maxX = Math.max(maxX, d.px[i]);
        minZ = Math.min(minZ, d.pz[i]);
        maxZ = Math.max(maxZ, d.pz[i]);
        sy += d.py[i];
        n++;
      }
      const cx = (minX + maxX) / 2, cz = (minZ + maxZ) / 2, cy = sy / n;
      const rx = (maxX - minX) * 0.35, rz = (maxZ - minZ) * 0.35;
      const height = Math.max(maxX - minX, maxZ - minZ) * 0.04;
      const long = [];
      const po = new PerformanceObserver((l) => {
        for (const x of l.getEntries()) long.push({ at: x.startTime, ms: x.duration });
      });
      try {
        po.observe({ type: 'longtask', buffered: false });
      } catch {
        // no long tasks here
      }
      const frames = [];
      let doneAt = -1;
      let t0 = 0;
      let last = 0;
      await new Promise((done) => {
        const tick = (now) => {
          if (!t0) t0 = now;
          else frames.push({ at: now, ms: now - last });
          last = now;
          const s = (now - t0) / 1000;
          // A slow figure eight low over the units: every model comes near and goes far again.
          const a = s * 0.25;
          e.placeCamera({ x: cx + Math.sin(a) * rx, y: cy + height, z: cz + Math.sin(2 * a) * rz }, { x: cx + Math.sin(a + 0.15) * rx, y: cy, z: cz + Math.sin(2 * a + 0.3) * rz });
          const ms = modelsNow();
          if (doneAt < 0 && ms.asked > 0 && ms.here >= ms.asked) doneAt = now;
          if (s < seconds) requestAnimationFrame(tick);
          else done();
        };
        requestAnimationFrame(tick);
      });
      po.disconnect();
      if (poll) clearInterval(poll);
      if (times) clearInterval(times);
      if (e.renderer?.times) {
        const t = await e.renderer.times();
        if (t) presents.push({ at: performance.now(), iv: t.intervals });
      }
      const end = doneAt < 0 ? Infinity : doneAt;
      const stat = (xs) => {
        const s = xs.map((f) => f.ms).sort((p, q) => p - q);
        return s.length ? { frames: s.length, p50: +s[s.length >> 1].toFixed(1), p99: +s[Math.floor(s.length * 0.99)].toFixed(1), max: +s[s.length - 1].toFixed(1), over33: s.filter((x) => x > 33.4).length } : null;
      };
      // The first second after the load settles the page itself, not the models: left out.
      const settled = frames.filter((f) => f.at - t0 > 1000);
      const longIn = (a, b) => long.filter((x) => x.at >= a && x.at < b);
      const sum = (xs) => ({ count: xs.length, ms: Math.round(xs.reduce((s, x) => s + x.ms, 0)), longest: Math.round(Math.max(0, ...xs.map((x) => x.ms))) });
      // A batch of present intervals read at `at` covers the half second before it.
      const ivIn = (a, b) => presents.filter((x) => x.at > a && x.at - 500 <= b).flatMap((x) => x.iv.map((ms) => ({ ms })));
      return {
        rows: d.count,
        backend: e.live?.backend,
        models: { asked: modelsNow().asked, here: modelsNow().here },
        presentsArriving: presents.length ? stat(ivIn(t0 + 1000, end)) : undefined,
        presentsAfter: presents.length ? stat(ivIn(end, Infinity)) : undefined,
        worstPresents: presents.length ? presents.flatMap((x) => x.iv.map((ms, i) => ({ atS: +((x.at - t0) / 1000).toFixed(1), ms: +ms.toFixed(1), i }))).sort((p, q) => q.ms - p.ms).slice(0, 8) : undefined,
        arrivedAfterS: doneAt < 0 ? null : +((doneAt - t0) / 1000).toFixed(1),
        arriving: stat(settled.filter((f) => f.at <= end)),
        after: stat(settled.filter((f) => f.at > end)),
        longArriving: sum(longIn(t0 + 1000, end)),
        longAfter: sum(longIn(end, Infinity)),
        worst: [...settled].sort((p, q) => q.ms - p.ms).slice(0, 8).map((f) => ({ atS: +((f.at - t0) / 1000).toFixed(2), ms: +f.ms.toFixed(1) })),
        worstLong: [...long].sort((p, q) => q.ms - p.ms).slice(0, 8).map((x) => ({ atS: +((x.at - t0) / 1000).toFixed(2), ms: Math.round(x.ms) })),
      };
    },
    { seconds: SECONDS },
  );
  console.log(JSON.stringify(result, null, 1));
  if (SHOTS) await page.screenshot({ path: join(OUT, 'end.png') });
  if (errors.length) console.log('page errors:', errors.slice(0, 5));
  if (APP) {
    const pa = result.presentsArriving;
    if (!pa) {
      console.log('FAIL the viewport presented nothing while the models arrived');
      failed = true;
    } else {
      if (pa.p99 > MAX_P99) {
        console.log(`FAIL viewport presents p99 while models arrive ${pa.p99} ms > ${MAX_P99}`);
        failed = true;
      }
      if (pa.max > MAX_FRAME) {
        console.log(`FAIL longest viewport present while models arrive ${pa.max} ms > ${MAX_FRAME}`);
        failed = true;
      }
    }
  }
  const a = result.arriving;
  if (!a) {
    console.log('FAIL no frames while the models arrived');
    failed = true;
  } else {
    if (a.p99 > MAX_P99) {
      console.log(`FAIL p99 while models arrive ${a.p99} ms > ${MAX_P99}`);
      failed = true;
    }
    if (a.max > MAX_FRAME) {
      console.log(`FAIL longest frame while models arrive ${a.max} ms > ${MAX_FRAME}`);
      failed = true;
    }
  }
  if (!REAL && !(result.models.asked > 0)) {
    console.log('FAIL no pack model was asked for: the probe measured nothing');
    failed = true;
  }
  if (!failed) console.log('ok');
} finally {
  await browser?.close().catch(() => {});
  server?.kill();
  if (app) {
    app.kill();
    if (failed) console.log(appLog.split('\n').filter((l) => /viewport|figure|mesh|error/i.test(l)).slice(-30).join('\n'));
  }
}
process.exit(failed ? 1 : 0);
