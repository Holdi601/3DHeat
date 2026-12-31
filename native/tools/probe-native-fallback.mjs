/**
 * The native viewport's runtime safety net, in the built app: a technical error at run time
 * hands the view to the web engine without a reload, with the data, the level, the view and the
 * settings as they were.
 *
 *   node native/tools/probe-native-fallback.mjs [--exe <3dheat-app.exe>] [--out <folder>]
 *        [--kind device|panic] [--port 9481]
 *
 * Starts the release app (the page from `<target>\release\web`, as `probe-native-viewport.mjs`
 * runs it) with the native viewport on and `HEAT3D_VIEWPORT_TEST=1` (the app's test hook
 * `viewport_test_lose`), builds a synthetic load in the page (units on circles, two teams) over a
 * synthetic model level (ground, a lake, a grid of see-through walls), and takes two pictures
 * on the native viewport: the heat over the level, and the box replay's figures. Then the hook
 * loses the viewport twice (the first time it is started again) - `device` destroys its GPU device as a driver reset would, `panic` panics
 * its thread - and the probe waits for the engine to switch to WebGPU, checks that the data, the
 * level, the camera and the playhead are the same objects and values as before, that the notice
 * is shown, and takes the same two pictures again. Gated as the parity probe gates its box
 * replay and heat pictures: mean difference <= 1.5/255, under 2 % of pixels off by more than 8/255.
 *
 * Exits 1 when a gate fails. Windows (WebView2's DevTools port). Needs the real GPU: check that
 * nothing else uses it (a game) before running.
 */
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { deflateSync } from 'node:zlib';
import { chromium } from '../../tools/browser-guard.mjs';
import { ownAppEnv, RELAY_OFF } from '../../tools/own-app-env.mjs';

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
};
const target = process.env.CARGO_TARGET_DIR ?? resolve(import.meta.dirname, '..', 'target');
const exe = arg('exe', join(target, 'release', '3dheat-app.exe'));
const out = resolve(arg('out', join(process.env.TEMP ?? '.', 'heat3d-native-fallback')));
const kind = arg('kind', 'device');
const PORT = Number(arg('port', 9481));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
mkdirSync(out, { recursive: true });

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function png(width, height, rgba) {
  const chunk = (type, data) => {
    const b = Buffer.alloc(12 + data.length);
    b.writeUInt32BE(data.length, 0);
    b.write(type, 4, 'ascii');
    data.copy(b, 8);
    b.writeUInt32BE(crc32(b.subarray(4, 8 + data.length)), 8 + data.length);
    return b;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head[8] = 8;
  head[9] = 6;
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) Buffer.from(rgba.buffer, rgba.byteOffset + y * width * 4, width * 4).copy(raw, y * (width * 4 + 1) + 1);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/** Mean per-channel difference (of 255) and the share of pixels off by more than 8/255. */
function compare(a, b) {
  if (!a || !b || a.width !== b.width || a.height !== b.height) return { mean: Infinity, off: 1, lit: 0 };
  let sum = 0;
  let off = 0;
  let lit = 0;
  const n = a.width * a.height;
  for (let i = 0; i < n; i++) {
    let m = 0;
    for (let c = 0; c < 3; c++) {
      const d = Math.abs(a.rgba[i * 4 + c] - b.rgba[i * 4 + c]);
      sum += d;
      m = Math.max(m, d);
    }
    if (m > 8) off++;
    if (a.rgba[i * 4] + a.rgba[i * 4 + 1] + a.rgba[i * 4 + 2] > 120) lit++;
  }
  return { mean: sum / (n * 3), off: off / n, lit: lit / n };
}

// ---------------------------------------------------------------- in the page

/** The synthetic load and level, once; the native viewport draws it. */
async function setup() {
  const useStore = await globalThis.__heat3dNative.store();
  const eng = globalThis.__3dheat_engine;
  const st = () => useStore.getState();
  const raf = () => new Promise((r) => requestAnimationFrame(r));
  const P = 400;
  const SAMPLES = 25;
  const DT = 5;
  let seed = 11;
  const rnd = () => {
    seed = (seed + 0x6d2b79f5) >>> 0;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const unit = Array.from({ length: P }, () => {
    const R = 80 + 400 * rnd();
    return { cx: (rnd() - 0.5) * 3000, cz: (rnd() - 0.5) * 3000, R, w: (15 + 25 * rnd()) / R, ph: rnd() * 2 * Math.PI, y: 5 + 20 * rnd() };
  });
  const n = P * SAMPLES;
  const px = new Float32Array(n), py = new Float32Array(n), pz = new Float32Array(n), time = new Float32Array(n), yaw = new Float32Array(n);
  const personId = new Uint32Array(n), teamId = new Uint16Array(n);
  let i = 0;
  for (let k = 0; k < SAMPLES; k++)
    for (let p = 0; p < P; p++, i++) {
      const u = unit[p];
      const t = k * DT;
      const a = u.ph + u.w * t;
      px[i] = u.cx + u.R * Math.sin(a);
      py[i] = u.y;
      pz[i] = u.cz - u.R * Math.cos(a);
      time[i] = t;
      yaw[i] = a;
      personId[i] = p;
      teamId[i] = p % 2;
    }
  st().setLevel?.(null);
  st().setDataset({
    id: 'probe-fallback', name: 'probe fallback', count: n,
    px, py, pz, time, epochMs: null, lifetime: null, maxLifetimeGap: 0, personShared: null,
    yaw, pitch: new Float32Array(n), personId, teamId,
    personLabels: Array.from({ length: P }, (_, p) => `u${p}`), teamLabels: ['blue', 'red'],
    sessionId: null, sessionLabels: [], sessionRows: null, sessionStart: null, sessionEnd: null,
    personTeam: Uint16Array.from({ length: P }, (_, p) => p % 2), personSlot: null, teamSizes: Uint32Array.of(P / 2, P / 2),
    attrs: [{ name: 'kind', kind: 'category', data: new Uint32Array(n), min: 0, max: 0, categories: ['soldier'] }], warnings: [],
    bounds: { minX: -2000, minY: 0, minZ: -2000, maxX: 2000, maxY: 30, maxZ: 2000 },
    timeRange: [0, (SAMPLES - 1) * DT], timeSorted: true,
  });
  for (let k = 0; k < 10; k++) await raf();
  // A model level in display space: the ground under the rows, a lake, 4 x 4 see-through walls.
  const b = eng.toDisplay(eng.dataset.bounds);
  const y0 = b.minY - 2, y1 = b.maxY + 40;
  const v = [], ground = [], structure = [], edges = [], water = [];
  const sx = b.maxX - b.minX, sz = b.maxZ - b.minZ;
  const vert = (x, y, z, nx, ny, nz) => (v.push(x, y, z, nx, ny, nz), v.length / 6 - 1);
  const quad = (a, bb, cc, d, tri, edge) => {
    tri.push(a, bb, cc, a, cc, d);
    edge?.push(a, bb, bb, cc, cc, d, d, a);
  };
  quad(vert(b.minX, y0, b.minZ, 0, 1, 0), vert(b.maxX, y0, b.minZ, 0, 1, 0), vert(b.maxX, y0, b.maxZ, 0, 1, 0), vert(b.minX, y0, b.maxZ, 0, 1, 0), ground);
  const wy = y0 + 0.5;
  quad(vert(b.minX, wy, b.minZ, 0, 1, 0), vert(b.minX + sx * 0.2, wy, b.minZ, 0, 1, 0), vert(b.minX + sx * 0.2, wy, b.minZ + sz * 0.2, 0, 1, 0), vert(b.minX, wy, b.minZ + sz * 0.2, 0, 1, 0), water);
  for (let a = 0; a < 4; a++)
    for (let k = 0; k < 4; k++) {
      const cx = b.minX + sx * (0.125 + a * 0.25), cz = b.minZ + sz * (0.125 + k * 0.25), hx = sx * 0.08, hz = sz * 0.08;
      quad(vert(cx - hx, y0, cz, 0, 0, 1), vert(cx + hx, y0, cz, 0, 0, 1), vert(cx + hx, y1, cz, 0, 0, 1), vert(cx - hx, y1, cz, 0, 0, 1), structure, edges);
      quad(vert(cx, y0, cz - hz, 1, 0, 0), vert(cx, y0, cz + hz, 1, 0, 0), vert(cx, y1, cz + hz, 1, 0, 0), vert(cx, y1, cz - hz, 1, 0, 0), structure, edges);
    }
  st().setLevel({
    kind: 'model', name: 'probe level', vertices: new Float32Array(v), indices: new Uint32Array(ground),
    structureIndices: new Uint32Array(structure), structureEdges: new Uint32Array(edges), waterIndices: new Uint32Array(water),
    triangles: (ground.length + structure.length + water.length) / 3, structureTriangles: structure.length / 3, waterTriangles: water.length / 3,
    sourceTriangles: (ground.length + structure.length + water.length) / 3,
    bounds: { minX: b.minX, maxX: b.maxX, minY: y0, maxY: y1, minZ: b.minZ, maxZ: b.maxZ },
    opacity: 1, desaturate: 0, brightness: 1, wireframe: false,
    structureOpacity: 0.25, structureWireOpacity: 0.6, showStructureFaces: true, showStructureWire: true, showWater: true,
  });
  st().patchHeat({ occlusion: 0.85, occlusionFloor: 0.1, hideBehindGround: true });
  st().patchBudget({ adaptive: false, exact: true, heatScale: 1 });
  st().patchTimeline({ mode: 'all', playing: false });
  st().seek(((SAMPLES - 1) * DT) / 2);
  eng.camera.setOrientationDegrees(30, -40);
  eng.frameDataset(true);
  for (let k = 0; k < 60; k++) await raf();
  return { backend: eng.live.backend, rows: eng.dataset?.count ?? 0 };
}

/** One picture of `what` ('heat': the heat over the level; 'figures': the box replay), converged. */
async function picture(what) {
  const useStore = await globalThis.__heat3dNative.store();
  const eng = globalThis.__3dheat_engine;
  const st = useStore.getState();
  const raf = () => new Promise((r) => requestAnimationFrame(r));
  if (what === 'heat') {
    st.setMode('heat-simple');
    st.patchTimeline({ mode: 'all', playing: false });
  } else {
    st.patchTeam({ figures: true, showRawSamples: false, trailSeconds: 0 });
    st.patchTimeline({ mode: 'play', playing: false });
    st.setMode('team');
  }
  for (const end = performance.now() + 120_000; performance.now() < end; ) {
    await raf();
    eng.invalidate(2);
    if (!eng.renderer?.uploadsPending && !eng.live.dataPending) break;
  }
  for (let i = 0; i < 8; i++) {
    eng.camera.moved = true;
    eng.invalidate(2);
    await raf();
  }
  for (let i = 0; i < 120; i++) await raf();
  // The exposure held from the first picture on, so both backends composite at the same scale.
  if (what === 'heat' && !useStore.getState().heat.exposureLocked) {
    for (let i = 0, still = 0, last = NaN; i < 600 && still < 30; i++) {
      await raf();
      const s = eng.shownSaturation ?? useStore.getState().heat.saturation;
      still = s === last ? still + 1 : 0;
      last = s;
    }
    eng.lockExposure(true);
    for (let i = 0; i < 30; i++) await raf();
  }
  const cap = await eng.captureFrame();
  return {
    backend: eng.live.backend,
    picture: cap ? { width: cap.width, height: cap.height, rgba: Array.from(cap.rgba) } : null,
  };
}

/** What has to survive the switch: the same objects and values. */
async function state() {
  const useStore = await globalThis.__heat3dNative.store();
  const eng = globalThis.__3dheat_engine;
  const st = useStore.getState();
  globalThis.__probeKeep ??= { dataset: st.dataset, level: st.level };
  return {
    backend: eng.live.backend,
    sameDataset: st.dataset === globalThis.__probeKeep.dataset && eng.dataset === st.dataset,
    sameLevel: st.level === globalThis.__probeKeep.level,
    rows: eng.dataset?.count ?? 0,
    resident: eng.live.residentRows,
    yaw: eng.camera.yawDegrees,
    pitch: eng.camera.pitchDegrees,
    pos: [eng.camera.position.x, eng.camera.position.y, eng.camera.position.z],
    playhead: eng.live.playhead,
    saturation: st.heat.saturation,
    mode: st.mode,
    nativeClass: document.documentElement.classList.contains('native-viewport'),
    notice: [...document.querySelectorAll('.toast-host .toast')].map((t) => t.textContent).join(' | '),
  };
}

// ---------------------------------------------------------------- the run

const vlog = join(out, `viewport-${kind}.log`);
rmSync(vlog, { force: true });
const app = spawn(exe, [], {
  env: {
    ...ownAppEnv(out),
    // An error the probe makes itself is not reported.
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `${RELAY_OFF} --remote-debugging-port=${PORT}`,
    HEAT3D_HIDDEN_WINDOW: '1',
    WEBVIEW2_USER_DATA_FOLDER: join(out, `webview2-${PORT}`),
    HEAT3D_VIEWPORT_LOG: vlog,
    HEAT3D_VIEWPORT_TEST: '1',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let log = '';
app.stdout.on('data', (d) => (log += d));
app.stderr.on('data', (d) => (log += d));
let browser;
let failed = false;
const gate = (ok, what) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) failed = true;
};
try {
  for (const until = Date.now() + 120_000; !browser && Date.now() < until; ) {
    try {
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`);
    } catch {
      await sleep(200);
    }
  }
  if (!browser) throw new Error(`no DevTools port: ${log}`);
  let page;
  for (let i = 0; i < 300 && !page; i++) {
    page = browser.contexts().flatMap((c) => c.pages()).find((p) => /tauri\.localhost|127\.0\.0\.1/.test(p.url()));
    if (!page) await sleep(100);
  }
  const errors = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.waitForFunction(() => !!globalThis.__3dheat_engine?.live?.backend && globalThis.__3dheat_engine.live.backend !== 'none', null, { timeout: 60_000 });
  await page.evaluate(() => localStorage.setItem('heat3d.nativeViewport', 'on'));
  await page.reload();
  await page.waitForFunction(() => !!globalThis.__heat3dNative && globalThis.__3dheat_engine?.live?.backend === 'native', null, { timeout: 60_000 });
  const s0 = await page.evaluate(setup);
  console.log(`load: ${s0.rows} rows on ${s0.backend}`);
  const before = { heat: await page.evaluate(picture, 'heat'), figures: await page.evaluate(picture, 'figures') };
  await page.evaluate(picture, 'heat');
  const keep = await page.evaluate(state);
  gate(keep.backend === 'native' && keep.nativeClass, `drawn by the native viewport before (${keep.backend})`);

  // The first loss: the native viewport is started again, with everything kept.
  await page.evaluate((k) => {
    globalThis.__lost = globalThis.__3dheat_engine.renderer;
    globalThis.__3dheat_engine.simulateDeviceLoss(k);
  }, kind);
  await page.waitForFunction(() => globalThis.__3dheat_engine.renderer && globalThis.__3dheat_engine.renderer !== globalThis.__lost, null, { timeout: 30_000 }).catch(() => {});
  const again = await page.evaluate(state);
  gate(again.backend === 'native' && again.nativeClass && again.sameDataset && again.sameLevel, `the native viewport started again after the first ${kind} loss (${again.backend})`);
  const redrawn = await page.evaluate(picture, 'heat');
  const r = compare(before.heat.picture, redrawn.picture);
  gate(r.mean <= 1.5 && r.off <= 0.02, `heat: the restarted viewport draws the same (mean ${r.mean.toFixed(3)}/255, ${(r.off * 100).toFixed(2)} % off by > 8/255)`);

  // Lost again soon after: the switch, no reload (the page's own objects stay), WebGPU draws.
  const t0 = Date.now();
  await page.evaluate((k) => globalThis.__3dheat_engine.simulateDeviceLoss(k), kind);
  await page.waitForFunction(() => globalThis.__3dheat_engine?.live?.backend === 'webgpu', null, { timeout: 30_000 }).catch(() => {});
  const switchMs = Date.now() - t0;
  const now = await page.evaluate(state);
  gate(now.backend === 'webgpu', `WebGPU took over after the ${kind} loss in ${switchMs} ms (${now.backend})`);
  gate(!now.nativeClass, 'the page is opaque again (no native-viewport class)');
  gate(now.sameDataset && now.sameLevel && now.rows === keep.rows, `the same data and level, no reload (${now.rows} rows)`);
  gate(now.yaw === keep.yaw && now.pitch === keep.pitch && now.pos.every((v, i) => v === keep.pos[i]), 'the same camera');
  gate(now.playhead === keep.playhead && now.saturation === keep.saturation && now.mode === keep.mode, 'the same playhead, exposure and mode');
  gate(now.notice.length > 0, `the notice shows: "${now.notice}"`);
  gate(errors.some((e) => /renderer stopped/.test(e)), 'logged as an error');

  const after = { heat: await page.evaluate(picture, 'heat'), figures: await page.evaluate(picture, 'figures') };
  for (const what of ['heat', 'figures']) {
    const a = before[what].picture;
    const b = after[what].picture;
    if (a) writeFileSync(join(out, `${kind}-${what}-native.png`), png(a.width, a.height, Uint8Array.from(a.rgba)));
    if (b) writeFileSync(join(out, `${kind}-${what}-webgpu.png`), png(b.width, b.height, Uint8Array.from(b.rgba)));
    const d = compare(a, b);
    gate(after[what].backend === 'webgpu' && d.mean <= 1.5 && d.off <= 0.02, `${what}: WebGPU's picture matches the native one (mean ${d.mean.toFixed(3)}/255, ${(d.off * 100).toFixed(2)} % off by > 8/255, ${(d.lit * 100).toFixed(1)} % lit)`);
  }
  const vl = (() => {
    try {
      return readFileSync(vlog, 'utf8');
    } catch {
      return '';
    }
  })();
  gate(/stopped drawing/.test(vl), `the viewport log says why (${(vl.match(/stopped drawing: .*/) ?? [''])[0]})`);
  const lostLines = vl.split('\n').filter((l) => /GPU error/.test(l)).length;
  gate(lostLines < 20, `the viewport log is not spammed (${lostLines} GPU error lines)`);
  await browser.close();
} catch (e) {
  console.error(e);
  failed = true;
} finally {
  app.kill();
}
console.log(failed ? 'FAILED' : 'passed');
process.exit(failed ? 1 : 0);
