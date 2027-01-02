/**
 * Maps switched in a running 3DHeat (2026-12-31: the browser was seen past 10 GB after four): made-up textured levels
 * opened one after the other from a levels folder of its own, and after the last of them the page, its workers and its
 * graphics process hold what they held after the first, plus a little. Every level before the last is gone from the
 * page. Exits 1 when not.
 *
 *   node tools/check-level-memory.mjs [--times 5] [--triangles 400] [--placed 2000] [--webgl2] [--port 5291] [--browser <file>] [--most 900]
 *   node tools/check-level-memory.mjs --app <3dheat-app.exe> [--times 5] [--triangles 400] [--lose 3] [--level <file.glb>]
 *
 * --triangles: thousands a level; --placed: thousands more in structures placed many times; --most: seconds until it closes what it started
 * and fails (a shell's `timeout` around it would end the browser's processes under it and look like a crash). Starts its own development server, or the app hidden with a data folder of its own.
 * --level: this level, three times under other names, in place of the made-up ones (a level of your own stays here).
 * --lose (the app): then as often again a level is opened and the app's own view lost while the level is on its way to
 * it, as a driver reset would: the view started in its place has the level, and the lost one's memory is back. Once a
 * minute, as the page starts it again no more often.
 * Over a DevTools connection of its own: Playwright's keeps copies of what the page sends, and holds more with every
 * minute. Hold the GPU lock (agent rules) while it runs.
 */
import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import zlib from 'node:zlib';
import { GUARD_ARGS, guardedEnv, guardProcess } from './browser-guard.mjs';
import { ownAppEnv, RELAY_OFF } from './own-app-env.mjs';

const argv = process.argv.slice(2);
const opt = (n, d) => (argv.includes(`--${n}`) ? argv[argv.indexOf(`--${n}`) + 1] : d);
const exe = opt('app', null);
const times = Number(opt('times', 5));
const thousands = Number(opt('triangles', 400));
/** Thousand triangles of structures placed many times over (an extractor's buildings), each kind's shape in the file once. */
const placed = Number(opt('placed', 2000));
const lose = exe ? Number(opt('lose', 0)) : 0;
const port = Number(opt('port', 5291));
/** What may be held over the first level's when the last is up: kept shaders, a list of levels, the allocator's slack. */
const SPARE_GB = Number(opt('spare', 0.35));
/** Closed connections fail what is asked of them, so the run ends through its own cleaning up. */
const MOST_S = Number(opt('most', 900));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const GB = 2 ** 30;

// ------------------------------------------------------------------ the levels

const crcs = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function png(edge, turn) {
  const chunk = (type, data) => {
    const b = Buffer.alloc(12 + data.length);
    b.writeUInt32BE(data.length, 0);
    b.write(type, 4, 'latin1');
    data.copy(b, 8);
    let c = 0xffffffff;
    for (const x of b.subarray(4, 8 + data.length)) c = crcs[(c ^ x) & 255] ^ (c >>> 8);
    b.writeUInt32BE((c ^ 0xffffffff) >>> 0, 8 + data.length);
    return b;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(edge, 0);
  head.writeUInt32BE(edge, 4);
  head.set([8, 2], 8);
  const raw = Buffer.alloc(edge * (edge * 3 + 1));
  for (let y = 0; y < edge; y++) for (let x = 0; x < edge; x++) raw.set([(x ^ y) & 255, (x + turn * 40) & 255, (y * 2) & 255], y * (edge * 3 + 1) + 1 + x * 3);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(raw, { level: 1 })), chunk('IEND', Buffer.alloc(0))]);
}

/** A made-up level: `parts` textured pieces, a quarter of them ground, `thousands` triangles together. */
function glb(turn, parts = 16, edge = 1024) {
  const views = [];
  const accessors = [];
  const pieces = [];
  let at = 0;
  const view = (b) => {
    const pad = (4 - (at % 4)) % 4;
    if (pad) pieces.push(Buffer.alloc(pad));
    at += pad;
    views.push({ buffer: 0, byteOffset: at, byteLength: b.length });
    pieces.push(b);
    at += b.length;
    return views.length - 1;
  };
  const cells = Math.max(2, Math.round(Math.sqrt((thousands * 1000) / parts / 2)));
  const side = cells + 1;
  const gltf = { asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [] }], nodes: [], meshes: [], materials: [], textures: [], images: [] };
  for (let k = 0; k < parts; k++) {
    const ground = k % 4 === 0;
    const pos = new Float32Array(side * side * 3);
    const uv = new Float32Array(side * side * 2);
    for (let v = 0, i = 0; v < side; v++)
      for (let u = 0; u < side; u++, i++) {
        const [a, b] = [u / cells, v / cells];
        const [ox, oz] = [(k % 4) * 12, (k >> 2) * 12];
        pos.set(ground ? [ox + a * 12, Math.sin(a * 9 + turn) * 0.3, oz + b * 12] : [ox + a * 10, b * 4 + 0.3, oz + 5 + Math.sin(a * 20) * 0.5], i * 3);
        uv.set([a, b], i * 2);
      }
    const idx = new Uint32Array(cells * cells * 6);
    for (let v = 0, i = 0; v < cells; v++) for (let u = 0; u < cells; u++, i += 6) { const q = v * side + u; idx.set([q, q + side, q + 1, q + 1, q + side, q + side + 1], i); }
    const lo = [0, 1, 2].map((d) => pos.reduce((m, x, i) => (i % 3 === d ? Math.min(m, x) : m), Infinity));
    const hi = [0, 1, 2].map((d) => pos.reduce((m, x, i) => (i % 3 === d ? Math.max(m, x) : m), -Infinity));
    accessors.push(
      { bufferView: view(Buffer.from(pos.buffer)), componentType: 5126, count: side * side, type: 'VEC3', min: lo, max: hi },
      { bufferView: view(Buffer.from(uv.buffer)), componentType: 5126, count: side * side, type: 'VEC2' },
      { bufferView: view(Buffer.from(idx.buffer)), componentType: 5125, count: idx.length, type: 'SCALAR' },
    );
    gltf.images.push({ bufferView: view(png(edge, turn + k)), mimeType: 'image/png' });
    gltf.textures.push({ source: k });
    gltf.materials.push({ pbrMetallicRoughness: { baseColorTexture: { index: k }, metallicFactor: 0 } });
    gltf.meshes.push({ primitives: [{ attributes: { POSITION: k * 3, TEXCOORD_0: k * 3 + 1 }, indices: k * 3 + 2, material: k }] });
    gltf.nodes.push({ mesh: k, name: `${ground ? 'ground' : 'structure'}:made ${turn}` });
    gltf.scenes[0].nodes.push(k);
  }
  // Ten kinds of wall of 1,058 triangles, each at as many places as make up `placed`.
  const copies = Math.round((placed * 1000) / 10 / 1058);
  for (let k = 0; copies && k < 10; k++) {
    const n = 23;
    const pos = new Float32Array((n + 1) ** 2 * 3);
    for (let v = 0, i = 0; v <= n; v++) for (let u = 0; u <= n; u++, i += 3) pos.set([(u / n) * 2, (v / n) * 2, Math.sin((u / n) * 7 + k) * 0.2], i);
    const idx = new Uint32Array(n * n * 6);
    for (let v = 0, i = 0; v < n; v++) for (let u = 0; u < n; u++, i += 6) { const q = v * (n + 1) + u; idx.set([q, q + n + 1, q + 1, q + 1, q + n + 1, q + n + 2], i); }
    const to = Float32Array.from({ length: copies * 3 }, (_, i) => [(Math.floor(i / 3) * 37 + k * 11 + turn) % 46, (k % 3) * 2 + 0.3, (Math.floor(i / 3) * 53 + k * 7) % 46 + Math.floor(i / 138) * 0.17][i % 3]);
    const first = accessors.length;
    accessors.push(
      { bufferView: view(Buffer.from(pos.buffer)), componentType: 5126, count: pos.length / 3, type: 'VEC3', min: [0, 0, -0.2], max: [2, 2, 0.2] },
      { bufferView: view(Buffer.from(idx.buffer)), componentType: 5125, count: idx.length, type: 'SCALAR' },
      { bufferView: view(Buffer.from(to.buffer)), componentType: 5126, count: copies, type: 'VEC3' },
    );
    gltf.extensionsUsed = ['EXT_mesh_gpu_instancing'];
    gltf.scenes[0].nodes.push(gltf.nodes.length);
    gltf.nodes.push({ mesh: gltf.meshes.length, name: `placed ${k}`, extensions: { EXT_mesh_gpu_instancing: { attributes: { TRANSLATION: first + 2 } } }, extras: { kind: `made-up wall ${k}`, drawAs: 'structure' } });
    gltf.meshes.push({ primitives: [{ attributes: { POSITION: first }, indices: first + 1, material: k }] });
  }
  const bin = Buffer.concat([...pieces, Buffer.alloc((4 - (at % 4)) % 4)]);
  let json = JSON.stringify({ ...gltf, accessors, bufferViews: views, buffers: [{ byteLength: bin.length }] });
  json += ' '.repeat((4 - (json.length % 4)) % 4);
  const head = Buffer.alloc(20);
  const mid = Buffer.alloc(8);
  [0x46546c67, 2, 28 + json.length + bin.length, json.length, 0x4e4f534a].forEach((w, i) => head.writeUInt32LE(w, i * 4));
  [bin.length, 0x004e4942].forEach((w, i) => mid.writeUInt32LE(w, i * 4));
  return Buffer.concat([head, Buffer.from(json), mid, bin]);
}

// ------------------------------------------------------------------ the page

const dir = mkdtempSync(join(resolve(opt('out', tmpdir())), 'heat3d-level-memory-'));
const env = guardedEnv(dir);
for (let k = 0; k < 3; k++) {
  mkdirSync(join(dir, 'levels', 'made'), { recursive: true });
  const file = join(dir, 'levels', 'made', `town-${k}.glb`);
  if (opt('level', '')) copyFileSync(opt('level', ''), file);
  else writeFileSync(file, glb(k));
}

let server = null;
let program = null;
let guard = null;
let ws = null;
let failed = false;
const say = (s) => console.log(s);
const fail = (s) => {
  say(`FAIL ${s}`);
  failed = true;
};

let late = false;
const over = setTimeout(() => {
  late = true;
  fail(`not done after ${MOST_S} s`);
  program?.kill();
  ws?.close();
  for (const w of waiting.values()) w.no(new Error('time over'));
  waiting.clear();
}, MOST_S * 1000);

let asked = 0;
const waiting = new Map();
const workers = new Map();
const call = (method, params = {}, sessionId) =>
  new Promise((done, no) => {
    if (late) return no(new Error('time over'));
    waiting.set(++asked, { done, no });
    ws.send(JSON.stringify({ id: asked, method, params, ...(sessionId ? { sessionId } : {}) }));
  });

async function open() {
  const devtools = 9560 + Math.floor(Math.random() * 40);
  if (exe) {
    program = spawn(exe, [], {
      env: {
        ...ownAppEnv(dir),
        HEAT3D_LEVELS: env.HEAT3D_LEVELS,
        HEAT3D_FIGURE_PACK: env.HEAT3D_FIGURE_PACK,
        HEAT3D_MODEL_PACK: env.HEAT3D_MODEL_PACK,
        HEAT3D_HIDDEN_WINDOW: '1',
        ...(lose ? { HEAT3D_VIEWPORT_TEST: '1' } : {}),
        HEAT3D_SESSION_PORT: String(port),
        WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `${RELAY_OFF} --remote-debugging-port=${devtools} --renderer-process-limit=2 --num-raster-threads=2`,
      },
      stdio: 'ignore',
    });
    guard = guardProcess('', { port: devtools, end: () => program?.kill() });
  } else {
    server = spawn(process.execPath, [join(import.meta.dirname, '..', 'node_modules', 'vite', 'bin', 'vite.js'), '--port', String(port), '--strictPort', '--host', '127.0.0.1'], {
      cwd: join(import.meta.dirname, '..'),
      env,
      windowsHide: true,
      stdio: 'ignore',
    });
    for (let i = 0; i < 120; i++) if (await fetch(`http://127.0.0.1:${port}/`).then((r) => r.ok, () => false)) break; else await sleep(500);
    const mark = `--heat3d-guard-${process.pid}-${randomBytes(6).toString('hex')}`;
    const browser = [opt('browser', ''), 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].find((f) => f && existsSync(f));
    if (!browser) throw new Error('no browser found: --browser <file>');
    program = spawn(browser, ['--headless=new', `--remote-debugging-port=${devtools}`, `--user-data-dir=${join(dir, 'browser')}`, '--no-first-run', '--enable-unsafe-webgpu', '--window-size=1280,720', ...GUARD_ARGS, mark, 'about:blank'], {
      windowsHide: true,
      stdio: 'ignore',
    });
    guard = guardProcess(mark, { end: () => program?.kill() });
  }
  let version = null;
  for (let i = 0; i < 240 && !version; i++) version = await fetch(`http://127.0.0.1:${devtools}/json/version`).then((r) => r.json(), () => sleep(500));
  if (!version) throw new Error('no DevTools port');
  ws = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((done, no) => ((ws.onopen = done), (ws.onerror = no)));
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id) {
      const w = waiting.get(m.id);
      waiting.delete(m.id);
      return m.error ? w?.no(new Error(m.error.message)) : w?.done(m.result);
    }
    if (m.method === 'Target.attachedToTarget' && m.params.targetInfo.type === 'worker') workers.set(m.params.sessionId, m.params.targetInfo.url);
    if (m.method === 'Target.detachedFromTarget') workers.delete(m.params.sessionId);
  };
  let target = null;
  for (let i = 0; i < 240 && !target; i++) {
    target = (await call('Target.getTargets')).targetInfos.find((t) => t.type === 'page' && (!exe || /tauri\.localhost|127\.0\.0\.1/.test(t.url)));
    if (!target) await sleep(500);
  }
  const { sessionId } = await call('Target.attachToTarget', { targetId: target.targetId, flatten: true });
  await call('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, sessionId);
  if (!exe) await call('Page.navigate', { url: `http://127.0.0.1:${port}/${argv.includes('--webgl2') ? '?backend=webgl2' : ''}` }, sessionId);
  return sessionId;
}

/** The private memory of the page's processes (and the app's own), GB by kind. */
async function processes() {
  const kinds = new Map((await call('SystemInfo.getProcessInfo')).processInfo.map((p) => [p.id, p.type === 'renderer' ? 'page' : p.type === 'GPU' ? 'graphics' : 'browser']));
  if (exe) kinds.set(program.pid, 'app');
  const ids = [...kinds.keys()].join(',');
  const text = await new Promise((r) =>
    process.platform === 'win32'
      ? execFile('powershell', ['-NoProfile', '-Command', `Get-Process -Id ${ids} -ErrorAction SilentlyContinue | % { "$($_.Id) $($_.PrivateMemorySize64)" }; exit 0`], { windowsHide: true }, (_, out) => r(out))
      : execFile('ps', ['-o', 'pid=,rss=', '-p', ids], (_, out) => r(out.replace(/(\d+)\s*$/gm, (n) => String(n * 1024)))),
  );
  const by = { page: 0, graphics: 0, browser: 0, app: 0 };
  for (const l of text.trim().split(/\r?\n/)) {
    const [id, bytes] = l.trim().split(/\s+/).map(Number);
    if (kinds.has(id)) by[kinds.get(id)] += bytes / GB;
  }
  return { ...by, all: by.page + by.graphics + by.browser + by.app };
}

try {
  const page = await open();
  const ev = async (f, ...args) => {
    const r = await call('Runtime.evaluate', { expression: `(${f})(...${JSON.stringify(args)})`, awaitPromise: true, returnByValue: true }, page);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  for (let i = 0; ; i++) {
    if (await ev(() => !!globalThis.__heat3dSoak && !!globalThis.__3dheat_engine).catch(() => false)) break;
    if (i > 360) throw new Error('3DHeat did not start');
    await sleep(500);
  }
  const levels = await ev(() => globalThis.__heat3dSoak.levels());
  if (levels.length !== 3) throw new Error(`the levels folder has ${levels.length} levels, not its three`);
  const seen = [];
  /** What the app's own view holds (null in a browser): its level's bytes, all of it on the card as the app counts it. */
  const view = async () =>
    exe
      ? await ev(async () => {
          const r = globalThis.__3dheat_engine.renderer;
          const host = await globalThis.__TAURI_INTERNALS__.invoke('host_memory').catch(() => null);
          return { kind: r?.kind ?? null, lost: r?.lost ?? null, pending: !!(r?.levelPending || r?.levelRevealing), level: r?.snap?.levelBytes ?? 0, card: host?.vramOwnBytes ?? null };
        })
      : null;
  let lostAt = -Infinity;
  for (let k = 0; k < times + lose; k++) {
    const path = levels[k % 3];
    const losing = k >= times;
    if (losing) await sleep(Math.max(0, lostAt + 61_000 - Date.now()));
    await ev((p) => globalThis.__heat3dSoak.openLevel(p), path);
    if (losing) {
      lostAt = Date.now();
      if (!(await ev(() => globalThis.__3dheat_engine.simulateDeviceLoss('device')))) throw new Error('the view could not be lost');
      await sleep(1000);
      for (let i = 0; ; i++) {
        const v = await view();
        if (v.kind === 'native' && !v.lost && !v.pending && v.level > 0) break;
        if (i > 90) throw new Error(`no view with the level a minute and a half after it was lost: ${JSON.stringify(v)}`);
        await sleep(1000);
      }
    }
    // Its buffers and pictures go to the card over the next frames; then what nothing holds is collected.
    await sleep(5000);
    const up = await ev(() => globalThis.__heat3dSoak.state().level);
    if (!up || !path.includes(up.replace(/\.glb$/i, ''))) throw new Error(`${path} was opened, ${up} is there`);
    await ev(async (n) => {
      const store = globalThis.__3dheat?.useStore ?? (await globalThis.__heat3dNative.store());
      const l = store.getState().level;
      (globalThis.__levels ??= []).push({ n, it: new WeakRef(l), vertices: new WeakRef(l.vertices), picture: l.atlas && new WeakRef(l.atlas) });
    }, k + 1);
    for (let i = 0; i < 2; i++) {
      await call('HeapProfiler.collectGarbage', {}, page);
      await sleep(1000);
    }
    const heap = await call('Runtime.getHeapUsage', {}, page);
    const held = await processes();
    const alive = await ev(() => globalThis.__levels.filter((l) => l.it.deref() || l.vertices.deref() || l.picture?.deref()).map((l) => l.n));
    const v = await view();
    seen.push({ ...held, v, arrays: (heap.backingStorageSize ?? 0) / GB, workers: workers.size });
    say(`level ${k + 1}${losing ? ', its view lost on the way' : ''}: page ${held.page.toFixed(2)}, graphics ${held.graphics.toFixed(2)}, browser ${held.browser.toFixed(2)}${exe ? `, app ${held.app.toFixed(2)}` : ''} GB; arrays ${seen[k].arrays.toFixed(2)} GB, ${workers.size} workers; still in the page: ${alive.join(' ')}${v ? `; the view: level ${(v.level / GB).toFixed(3)} GB, card ${v.card === null ? '?' : (v.card / GB).toFixed(2)} GB` : ''}`);
    if (losing && Math.abs(v.level - seen[0].v.level) > 1e6) fail(`the view in place of the lost one holds ${v.level} bytes of level, the first one ${seen[0].v.level}`);
    const old = alive.filter((n) => n <= k);
    if (old.length) fail(`level ${old.join(', ')} is still held while ${k + 1} is drawn`);
  }
  const first = seen[0];
  const last = seen[seen.length - 1];
  for (const what of ['all', 'arrays']) if (last[what] > first[what] + (what === 'all' ? SPARE_GB : 0.05)) fail(`${what}: ${last[what].toFixed(2)} GB after ${times + lose} levels, ${first[what].toFixed(2)} after the first`);
  if (first.v?.card && last.v.card > first.v.card + SPARE_GB * GB) fail(`graphics card: ${(last.v.card / GB).toFixed(2)} GB after ${times + lose} levels, ${(first.v.card / GB).toFixed(2)} after the first`);
  say(`all processes: ${first.all.toFixed(2)} GB after the first level, ${last.all.toFixed(2)} after ${times + lose}, at most ${Math.max(...seen.map((s) => s.all)).toFixed(2)}`);
} catch (e) {
  fail(e instanceof Error ? e.message : String(e));
} finally {
  clearTimeout(over);
  guard?.close();
  if (ws) await Promise.race([call('Browser.close').catch(() => {}), sleep(3000)]);
  program?.kill();
  server?.kill();
  await sleep(1500);
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}
process.exit(failed ? 1 : 0);
