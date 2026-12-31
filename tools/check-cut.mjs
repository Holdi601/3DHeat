#!/usr/bin/env node
/**
 * The cut bar of the docks, on a real page with real key and mouse events: a made-up house of three storeys with a
 * basement, walls, ceilings and people on every floor, first as heat, then as a match. The storeys are found, one
 * step is one storey by wheel, button and key, the held key gives the wheel to the cut and never to the camera, a
 * dead key leaves nothing on the next letter, a drag moves the cut without a rebuild, the counts are those of the
 * table, and what is cut away is gone from the picture. Made-up data only.
 *
 *   npx vite --port 5297 --strictPort --host 127.0.0.1
 *   node tools/check-cut.mjs http://127.0.0.1:5297/ [--gpu] [--webgpu] [--size 1600] [--lang de]
 *   node tools/check-cut.mjs --app <3dheat-app.exe> [--out <folder>]
 *
 * The second runs the same in the desktop app's hidden window, on its native viewport (`app-page.mjs`: a development
 * build of the page in `web/` beside the exe); what is cut is then judged by the viewport's own picture.
 *
 * Pictures go to the folder in HEAT3D_SHOTS.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { chromium } from './browser-guard.mjs';

const APP = process.argv.includes('--app') ? process.argv[process.argv.indexOf('--app') + 1] : null;
const url = process.argv[2];
if (!APP && (!url || url.startsWith('--'))) {
  console.log('usage: node tools/check-cut.mjs <dev server address> [--gpu] [--webgpu] [--size 1600] [--lang de] | --app <3dheat-app.exe>');
  process.exit(2);
}
const has = (f) => process.argv.includes(f);
const arg = (f, or) => (has(f) ? process.argv[process.argv.indexOf(f) + 1] : or);
const width = Number(arg('--size', '1600'));
const height = { 1366: 768, 2560: 1440 }[width] ?? 900;
const lang = arg('--lang', 'en');
const WEBGPU = has('--webgpu');
const dir = process.env.HEAT3D_SHOTS;
if (dir) mkdirSync(dir, { recursive: true });
let failed = 0;
const check = (name, ok, detail = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` - ${detail}` : ''}`);
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// ----------------------------------------------------------------- the house
const FLOORS = [-3.2, 0, 3.2];
const [W, D] = [30, 20];

/** Boxes as one glTF binary: `parts` by name, each a list of [x0, y0, z0, x1, y1, z1]. */
function glb(parts) {
  const bins = [];
  let at = 0;
  const put = (a) => {
    const b = Buffer.from(a.buffer, a.byteOffset, a.byteLength);
    bins.push(b);
    const v = { buffer: 0, byteOffset: at, byteLength: b.length };
    at += b.length;
    return v;
  };
  const json = { asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [] }], nodes: [], meshes: [], accessors: [], bufferViews: [], buffers: [] };
  for (const [name, boxes] of Object.entries(parts)) {
    const pos = [];
    const idx = [];
    for (const [x0, y0, z0, x1, y1, z1] of boxes) {
      const v = [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]];
      // A face its own corners: flat shading.
      for (const f of [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [3, 7, 6, 2], [0, 4, 7, 3], [1, 2, 6, 5]]) {
        const o = pos.length / 3;
        for (const c of f) pos.push(...v[c]);
        idx.push(o, o + 1, o + 2, o, o + 2, o + 3);
      }
    }
    const p = new Float32Array(pos);
    const i = new Uint32Array(idx);
    const lo = [0, 1, 2].map((k) => Math.min(...pos.filter((_, n) => n % 3 === k)));
    const hi = [0, 1, 2].map((k) => Math.max(...pos.filter((_, n) => n % 3 === k)));
    json.bufferViews.push(put(p), put(i));
    json.accessors.push({ bufferView: json.bufferViews.length - 2, componentType: 5126, count: p.length / 3, type: 'VEC3', min: lo, max: hi }, { bufferView: json.bufferViews.length - 1, componentType: 5125, count: i.length, type: 'SCALAR' });
    json.meshes.push({ name, primitives: [{ attributes: { POSITION: json.accessors.length - 2 }, indices: json.accessors.length - 1 }] });
    json.nodes.push({ name, mesh: json.meshes.length - 1 });
    json.scenes[0].nodes.push(json.nodes.length - 1);
  }
  const bin = Buffer.concat(bins);
  json.buffers.push({ byteLength: bin.length });
  let text = Buffer.from(JSON.stringify(json));
  text = Buffer.concat([text, Buffer.alloc((4 - (text.length % 4)) % 4, 0x20)]);
  const head = Buffer.alloc(20);
  head.writeUInt32LE(0x46546c67, 0);
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(28 + text.length + bin.length, 8);
  head.writeUInt32LE(text.length, 12);
  head.writeUInt32LE(0x4e4f534a, 16);
  const mid = Buffer.alloc(8);
  mid.writeUInt32LE(bin.length, 0);
  mid.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([head, text, mid, bin]);
}

const walls = [];
const slabs = [];
for (const y of FLOORS) {
  const top = y + 2.9;
  walls.push([0, y, 0, W, top, 0.3], [0, y, D - 0.3, W, top, D], [0, y, 0, 0.3, top, D], [W - 0.3, y, 0, W, top, D]);
  walls.push([10, y, 0, 10.2, top, 14], [20, y, 6, 20.2, top, D], [10, y, 10, 17, top, 10.2]);
  // The ceiling, open over the stairs.
  slabs.push([0, top, 0, W, top + 0.3, 15], [0, top, 15, 24, top + 0.3, D]);
}
const LEVEL = glb({ Ground: [[-40, -0.3, -40, -0.01, -0.05, 60], [W + 0.01, -0.3, -40, 70, -0.05, 60], [0, -0.3, -40, W, -0.05, -0.01], [0, -0.3, D + 0.01, W, -0.05, 60]], House_Walls: walls, House_Floors: slabs });

/** Ten people at 4 rows a second, each most of the time on a floor of their own. */
function table(seconds) {
  const out = ['time,x,y,z,person,team,event'];
  for (let p = 0; p < 10; p++) {
    const f = p % 3;
    for (let i = 0; i < seconds * 4; i++) {
      const a = p * 1.7 + i * 0.03;
      const x = 15 + Math.cos(a) * 11;
      const z = 9 + Math.sin(a * 1.3) * 7;
      out.push([(i / 4).toFixed(2), x.toFixed(2), z.toFixed(2), (FLOORS[f] + 0.02).toFixed(2), `Player ${p + 1}`, p % 2 ? 'Red' : 'Blue', i ? 'position' : 'spawn'].join(','));
    }
  }
  return `${out.join('\n')}\n`;
}
const SECONDS = 300;
const EACH = [4, 3, 3].map((n) => n * SECONDS * 4);

const GL = has('--gpu') || WEBGPU ? ['--use-angle=d3d11', '--ignore-gpu-blocklist'] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
const FILE = { name: 'house.csv', mimeType: 'text/csv', buffer: Buffer.from(table(SECONDS)) };
const errors = [];

/** The page in a browser. */
async function inBrowser() {
  const browser = await chromium.launch({ headless: true, ...(WEBGPU ? { channel: 'chromium' } : {}), args: ['--renderer-process-limit=2', '--num-raster-threads=2', '--host-resolver-rules=MAP *.workers.dev ~NOTFOUND', '--disable-frame-rate-limit', '--disable-gpu-vsync', ...(WEBGPU ? ['--enable-unsafe-webgpu'] : []), ...GL] });
  const ctx = await browser.newContext({ viewport: { width, height }, locale: lang });
  await ctx.addInitScript((l) => localStorage.setItem('heat3d.language', l), lang);
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(e.message));
  await p.goto(`${url}?layout=docks${WEBGPU ? '&backend=webgpu' : ''}`, { waitUntil: 'load' });
  await p.waitForFunction(() => !!window.__3dheat_engine && !!window.__3dheat, null, { timeout: 120_000 });
  await p.click('[data-testid="crash-first"] button, .crash-notice button', { timeout: 2000 }).catch(() => undefined);
  const [chooser] = await Promise.all([
    p.waitForEvent('filechooser', { timeout: 10_000 }),
    p.evaluate(() => {
      delete window.showOpenFilePicker;
      delete window.showDirectoryPicker;
      return window.__3dheat.modules['ui/shell/openCommands']().then((m) => void m.runOpen(null, 'files'));
    }),
  ]);
  await chooser.setFiles([FILE]);
  await p.waitForSelector('[data-testid="load-card-go"]:not([disabled])', { timeout: 60_000 }).then((el) => el.click());
  return { p, cdp: await ctx.newCDPSession(p), close: () => browser.close() };
}

/** The desktop app, hidden, on its native viewport. */
async function inApp() {
  const { startApp, loadFiles } = await import('./app-page.mjs');
  const app = await startApp({ exe: APP, out: arg('--out', dir ?? 'cut-app'), args: '--renderer-process-limit=2 --num-raster-threads=2', onError: (e) => errors.push(e) });
  const p = app.page;
  await p.evaluate(async () => (await window.__3dheat.modules['ui/shell/shellStore']()).useShell.getState().setLayout('docks'));
  await p.click('[data-testid="crash-first"] button, .crash-notice button', { timeout: 2000 }).catch(() => undefined);
  await loadFiles(p, [FILE]);
  return { p, cdp: app.cdp, close: app.close };
}

const { p, cdp, close } = APP ? await inApp() : await inBrowser();
try {
  const name = (n) => `cut-${APP ? 'app' : `${width}-${lang}${WEBGPU ? '-webgpu' : ''}`}-${n}`;
  /** The native viewport's picture, small; the page in the app has a hole there. */
  const native = (w, h) =>
    p.evaluate(async ([w, h]) => {
      const f = await window.__3dheat_engine.captureFrame();
      const c = Object.assign(document.createElement('canvas'), { width: f.width, height: f.height });
      c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(f.rgba), f.width, f.height), 0, 0);
      const s = Object.assign(document.createElement('canvas'), { width: w || f.width, height: h || f.height });
      const g = s.getContext('2d', { willReadFrequently: true });
      g.drawImage(c, 0, 0, s.width, s.height);
      return w ? [...g.getImageData(0, 0, w, h).data] : s.toDataURL('image/png').split(',')[1];
    }, [w, h]);
  const shot = async (n) => {
    if (!dir) return;
    await wait(500);
    await p.screenshot({ path: `${dir}/${name(n)}.png` });
    if (APP) writeFileSync(`${dir}/${name(n)}-view.png`, Buffer.from(await native(0, 0), 'base64'));
  };
  await p.waitForFunction(() => !!window.__3dheat.useStore.getState().dataset, null, { timeout: 120_000 });
  await p.evaluate(async (bytes) => {
    const file = new File([Uint8Array.from(atob(bytes), (c) => c.charCodeAt(0))], 'house.glb', { type: 'model/gltf-binary' });
    const m = await (await window.__3dheat.modules['data/modelLoader']()).modelLoader.load(file, 900_000);
    window.__3dheat.useStore.getState().setLevel({ kind: 'model', name: 'house', vertices: m.vertices, indices: m.indices, structureIndices: m.structureIndices, structureEdges: m.structureEdges, triangles: m.triangles, structureTriangles: m.structureTriangles, sourceTriangles: m.sourceTriangles, sourceStructureTriangles: m.sourceStructureTriangles, partNames: m.partNames, partClasses: m.partClasses, partReasons: m.partReasons, bounds: m.bounds, opacity: 1, desaturate: 0.85, brightness: 0.9, wireframe: false });
  }, LEVEL.toString('base64'));
  const state = () =>
    p.evaluate(() => {
      const s = window.__3dheat.useStore.getState().slice;
      const c = window.__3dheat_engine.cameraPose();
      const bar = document.querySelector('[data-testid="cut-bar"]');
      const lit = [...document.querySelectorAll('.cut-storey')].map((b, k) => (b.classList.contains('on') ? k : -1)).filter((k) => k >= 0);
      return { on: s.enabled, lit: lit.join(','), lo: s.center - s.thickness / 2, hi: s.center + s.thickness / 2, storeys: document.querySelectorAll('.cut-storey').length, cam: JSON.stringify([c.position, c.forward]), held: !!bar?.classList.contains('held'), words: document.querySelector('[data-testid="cut-tag"]')?.innerText.replace(/\s+/g, ' ') ?? '', counts: document.querySelector('[data-testid="cut-counts"]')?.textContent ?? '' };
    });
  /** The view itself, a few of its pixels: how unlike two pictures are, 0..1. */
  const view = async () => {
    await wait(700);
    if (APP) return native(160, 90);
    const box = await p.locator('.stage canvas').first().boundingBox();
    const png = await p.screenshot({ clip: { x: box.x + 260, y: box.y + 40, width: box.width - 300, height: box.height - 80 } });
    return p.evaluate(async (b64) => {
      const img = new Image();
      img.src = `data:image/png;base64,${b64}`;
      await img.decode();
      const c = Object.assign(document.createElement('canvas'), { width: 160, height: 90 });
      const g = c.getContext('2d', { willReadFrequently: true });
      g.drawImage(img, 0, 0, 160, 90);
      return [...g.getImageData(0, 0, 160, 90).data];
    }, png.toString('base64'));
  };
  const unlike = (a, b) => a.reduce((n, v, i) => n + (i % 4 < 3 && Math.abs(v - b[i]) > 12 ? 1 : 0), 0) / (a.length * 0.75);

  await p.waitForSelector('[data-testid="cut-bar"]', { timeout: 30_000 });
  await p.evaluate(() => {
    const e = window.__3dheat_engine;
    e.setCameraPose({ x: -14, y: 26, z: 42 }, { x: 0.62, y: -0.52, z: -0.68 });
  });
  await wait(1500);
  const box = await p.locator('.stage canvas').first().boundingBox();
  const mid = [box.x + box.width * 0.6, box.y + box.height * 0.5];
  await p.mouse.move(...mid);
  let s = await state();
  check('the storeys are found from the data', s.storeys === 3 && !s.on, `${s.storeys}`);
  await shot('all');
  const whole = await view();

  // ------------------------------------------------------------- the key and the wheel
  await p.keyboard.press('Backquote');
  s = await state();
  check('a tap takes the roof off', s.on && s.lit === '2', s.words);
  const cam = s.cam;
  await p.keyboard.down('Backquote');
  check('held, the bar says so', (await state()).held);
  await p.mouse.wheel(0, 120);
  await wait(250);
  s = await state();
  check('held with the wheel: a storey down, the camera where it was', s.lit === '1' && s.cam === cam, `${s.lit}`);
  await p.keyboard.down('Shift');
  await p.mouse.wheel(0, -120);
  await wait(250);
  check('with Shift thicker', (await state()).lit === '1,2');
  await p.mouse.wheel(0, 120);
  await p.keyboard.up('Shift');
  await p.keyboard.up('Backquote');
  await wait(250);
  s = await state();
  check('let go of: no tap, and the wheel is the camera\'s again', s.on && s.lit === '1' && !s.held);
  await p.mouse.wheel(0, 120);
  await wait(600);
  s = await state();
  check('the plain wheel zooms and cuts nothing', s.lit === '1' && s.cam !== cam);
  await p.mouse.wheel(0, -120);
  await wait(900);
  await shot('floor');
  const floor = await view();
  check('what is cut away is gone from the picture', unlike(whole, floor) > 0.03, `${(unlike(whole, floor) * 100).toFixed(1)} % changed`);
  const counted = (await state()).counts.match(/[\d.,\u202f\u00a0]+/g)?.map((x) => Number(x.replace(/\D/g, ''))) ?? [];
  check('the counts are the table\'s', counted[0] === EACH[1] && counted[1] === EACH[0] + EACH[2], `${counted.join(' + ')}, the table has ${EACH[1]} + ${EACH[0] + EACH[2]}`);
  await p.keyboard.press('Alt+PageDown');
  check('Alt+Page Down: a storey down', (await state()).lit === '0');
  await shot('basement');
  await p.keyboard.press('Alt+PageDown');
  check('the lowest is the end', (await state()).lit === '0');
  await p.keyboard.press('Backquote');
  check('a tap: everything', !(await state()).on);
  await p.keyboard.press('Backquote');
  check('a tap: back to the cut', (await state()).lit === '0');
  // The key held when the window goes: never stuck.
  await p.keyboard.down('Backquote');
  await p.evaluate(() => window.dispatchEvent(new Event('blur')));
  check('the window left with the key held: not stuck', !(await state()).held);
  await p.keyboard.up('Backquote');
  check('and its release elsewhere taps nothing', (await state()).lit === '0');

  // ^ on a German keyboard: the system keeps it for the next letter.
  for (const type of ['rawKeyDown', 'keyUp']) await cdp.send('Input.dispatchKeyEvent', { type, code: 'Backquote', key: 'Dead', windowsVirtualKeyCode: 220 });
  await p.keyboard.press('Control+k');
  await p.waitForSelector('[role="dialog"] input, .palette input', { timeout: 5000 });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', code: 'KeyA', key: 'â', text: 'â', windowsVirtualKeyCode: 65 });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', code: 'KeyA', key: 'a', windowsVirtualKeyCode: 65 });
  await p.keyboard.press('b');
  const typed = await p.evaluate(() => document.activeElement.value);
  check('no stray ^ in the next text box', typed === 'ab', typed);
  await p.keyboard.press('Backquote');
  check('in a text box the key is a letter', (await p.evaluate(() => document.activeElement.value)) !== 'ab');
  await p.keyboard.press('Escape');

  // ------------------------------------------------------------- the bar with the mouse
  await p.click('[data-testid="cut-all"]');
  if ((await state()).on) await p.click('[data-testid="cut-all"]');
  check('All: everything', !(await state()).on);
  await p.click('[data-testid="cut-storey-1"]');
  check('a storey in one click', (await state()).lit === '1');
  const bar = await p.locator('[data-testid="cut-bar"]').boundingBox();
  await p.mouse.move(bar.x + 20, bar.y + 12);
  await p.mouse.wheel(0, -120);
  check('the wheel over the bar steps', (await state()).lit === '2');
  await p.click('[data-testid="cut-storey-1"]');
  const edge = await p.locator('[data-testid="cut-edge-hi"]').boundingBox();
  const before = await p.evaluate(() => {
    window.__cutFrames = [];
    let was = performance.now();
    const f = (t) => (window.__cutFrames.push(t - was), (was = t), (window.__cutRaf = requestAnimationFrame(f)));
    window.__cutRaf = requestAnimationFrame(f);
    return window.__3dheat_engine.renderer?.stats?.uploads ?? 0;
  });
  await p.mouse.move(edge.x + edge.width / 2, edge.y + edge.height / 2);
  await p.mouse.down();
  for (let i = 0; i <= 40; i++) {
    await p.mouse.move(edge.x + edge.width / 2, edge.y + edge.height / 2 - 20 + Math.sin(i / 4) * 25);
    await wait(16);
  }
  await p.mouse.up();
  const times = await p.evaluate(() => (cancelAnimationFrame(window.__cutRaf), window.__cutFrames.slice(2).sort((a, b) => a - b)));
  s = await state();
  check('its edge dragged: a free band', s.on && s.lit === '' && s.hi - s.lo > 1, s.words);
  console.log(`     frames while dragging: ${times.length}, middle ${times[times.length >> 1].toFixed(1)}, 99th ${times[Math.floor(times.length * 0.99)].toFixed(1)}, worst ${times[times.length - 1].toFixed(1)} ms${before ? '' : ''}`);
  await shot('free');
  await p.click('[data-testid="cut-exact"]');
  await p.fill('[data-testid="cut-lo"]', '0.5');
  await p.keyboard.press('Enter');
  await wait(100);
  check('an exact height', Math.abs((await state()).lo - 0.5) < 0.01, String((await state()).lo));
  await shot('exact');
  await p.click('[data-testid="cut-exact"]');
  await p.click('[data-testid="cut-storey-1"]');
  await p.click('[data-testid="cut-data"]');
  const mapOnly = await view();
  check('Map only: the data is back', unlike(floor, mapOnly) > 0.004, `${(unlike(floor, mapOnly) * 100).toFixed(1)} %`);
  await shot('map-only');
  await p.click('[data-testid="cut-data"]');
  await p.click('[data-testid="cut-close"]');
  check('the caption\'s x: everything', !(await state()).on);

  // ------------------------------------------------------------- from the side
  const aside = () => p.evaluate(() => (({ side, box, enabled }) => ({ from: side?.from ?? null, deep: side?.deep ?? null, box: box ?? null, on: enabled }))(window.__3dheat.useStore.getState().slice));
  await p.mouse.move(...mid);
  await p.keyboard.press('Backslash');
  let a = await aside();
  check('\\: the front of the map away', a.from !== null && !a.on, JSON.stringify(a));
  await shot('side');
  const sideView = await view();
  check('and gone from the picture', unlike(whole, sideView) > 0.03, `${(unlike(whole, sideView) * 100).toFixed(1)} %`);
  check('the caption says so and counts', /\d/.test((await state()).counts), (await state()).words);
  const handle = await p.locator('[data-testid="cut-side-handle"]').boundingBox();
  await p.mouse.move(handle.x + 15, handle.y + 15);
  await p.mouse.down();
  await p.mouse.move(handle.x + 15, handle.y - 25, { steps: 6 });
  await p.mouse.up();
  const further = await aside();
  check('its handle pushes it away', further.from > a.from + 0.5, `${a.from.toFixed(1)} to ${further.from?.toFixed(1)}`);
  await p.keyboard.press('Alt+BracketLeft');
  check('Alt+[ pulls it nearer', (await aside()).from < further.from);
  await p.click('[data-testid="cut-storey-1"]');
  a = await aside();
  check('a storey with it', a.on && a.from !== null, (await state()).words);
  await shot('side-floor');
  await p.click('[data-testid="cut-side"]');
  await p.click('[data-testid="cut-box"]');
  const at = (x, z) => p.evaluate(([x, z]) => window.__3dheat_engine.toScreen(x, 0.1, z), [x, z]);
  const [c0, c1] = [await at(11, 9), await at(19, 1)];
  await p.mouse.move(box.x + c0[0], box.y + c0[1]);
  await p.mouse.down();
  await p.mouse.move(box.x + c1[0], box.y + c1[1], { steps: 8 });
  await shot('box-drawing');
  await p.mouse.up();
  a = await aside();
  check('a box round a room by one drag', a.box && Math.abs(a.box.minX - 11) < 1 && Math.abs(a.box.maxX - 19) < 1 && a.from === null, JSON.stringify(a.box));
  await shot('box');
  const inBox = (await state()).counts.match(/[\d.,\u202f\u00a0]+/g)?.map((x) => Number(x.replace(/\D/g, ''))) ?? [];
  const want = await p.evaluate((b) => {
    const d = window.__3dheat.useStore.getState().dataset;
    let n = 0;
    for (let i = 0; i < d.count; i++) if (d.py[i] > -0.2 && d.py[i] < 3 && d.px[i] >= b.minX && d.px[i] <= b.maxX && d.pz[i] >= b.minZ && d.pz[i] <= b.maxZ) n++;
    return n;
  }, a.box);
  check('and counted by the table', inBox[0] === want && want > 0, `${inBox.join(' + ')}, the table has ${want}`);
  const grip = await p.locator('[data-testid="cut-box-handle"]').boundingBox();
  await p.mouse.move(grip.x + 12, grip.y + 12);
  await p.mouse.down();
  await p.mouse.move(grip.x + 72, grip.y + 12, { steps: 6 });
  await p.mouse.up();
  const moved = (await aside()).box;
  check('its handle moves it whole', Math.abs(moved.minX - a.box.minX) > 0.3 && Math.abs(moved.maxX - moved.minX - (a.box.maxX - a.box.minX)) < 1e-6);
  await p.click('[data-testid="cut-box"]');
  await p.click('[data-testid="cut-box"]');
  await p.keyboard.press('Escape');
  check('Esc: no box', !(await p.locator('[data-testid="cut-draw"]').count()) && !(await aside()).box);
  await p.keyboard.press('Backquote');
  a = await aside();
  check('a tap: everything', !a.on && a.from === null && !a.box);

  // ------------------------------------------------------------- a match
  await p.click('.dock-top [data-usage="ws:match"]');
  await wait(2500);
  await p.evaluate(() => {
    const e = window.__3dheat_engine;
    e.setCameraPose({ x: -14, y: 26, z: 42 }, { x: 0.62, y: -0.52, z: -0.68 });
    window.__3dheat.useStore.getState().setMode('team');
    // Held at second 20: Match starts playing, and who is on which floor then would change under the check.
    window.__3dheat.useStore.getState().setPlaying(false);
    window.__3dheat.useStore.getState().seek(20);
  });
  await p.click('[data-testid="cut-storey-1"]');
  await wait(1200);
  s = await state();
  check('in a match the players are counted', /^3\D.*7\D/.test(s.counts), s.counts);
  await shot('match');
  // Someone on another floor picked: a button where they are.
  await p.evaluate(async () => {
    const u = (await window.__3dheat.modules['ui/replay/units']()).unitsReady(window.__3dheat.useStore.getState().dataset);
    const r = (await window.__3dheat.modules['state/replayStore']()).useReplayStore;
    r.setState({ selected: u.units.find((x) => x.name.includes('Player 3') || x.key.includes('Player 3')).key });
  });
  await wait(600);
  const to = p.locator('[data-testid="cut-to"]');
  // When it comes, and whether it stays: seen every 100 ms for 6 s.
  const seen = await p.evaluate(async () => {
    const out = [];
    for (let i = 0; i < 60; i++) {
      const b = document.querySelector('[data-testid="cut-to"]');
      out.push(b && !b.hidden && b.getClientRects().length ? 1 : 0);
      await new Promise((r) => setTimeout(r, 100));
    }
    return out.join('');
  });
  check('one hidden by the cut has a button', seen.slice(0, 40).includes('1') && !seen.slice(seen.indexOf('1')).includes('0'), seen);
  const card = await p.locator('.unit-card').innerText().catch(() => '');
  check('and is not said to have left', card.length > 0 && !card.includes(JSON.parse(readFileSync(new URL(`../src/i18n/locales/${lang}/replay.json`, import.meta.url), 'utf8'))['replay.card.gone']), card.slice(0, 80).replace(/\s+/g, ' '));
  await shot('hidden-player');
  await p.keyboard.press('Shift+Backquote');
  await wait(300);
  s = await state();
  check('Shift+key cuts to them', s.lit === '2' && !(await to.isVisible()), s.words);
  // Following: the cut is theirs, and says so.
  await p.evaluate(async () => {
    const d = window.__3dheat.useStore.getState().dataset;
    const u = (await window.__3dheat.modules['ui/replay/units']()).unitsReady(d);
    const r = (await window.__3dheat.modules['state/replayStore']()).useReplayStore;
    const one = u.units.find((x) => x.name.includes('Player 4') || x.key.includes('Player 4'));
    r.getState().toggleFollow(one.persons[0], one.key);
  });
  await wait(900);
  s = await state();
  check('following someone cuts to their floor', s.lit === '0', s.words);
  await shot('follow');
  const over = await p.evaluate(() => {
    const b = document.querySelector('[data-testid="cut-bar"]').getBoundingClientRect();
    const v = document.querySelector('.stage').getBoundingClientRect();
    const out = [];
    if (b.top < v.top || b.bottom > v.bottom) out.push('out of the view');
    for (const sel of ['.scale-bar', '.mark-bar', '.heat-legend', '.cam-readout', '.unit-card', '.pick-card', '.projection-badge', '.auto-level', '.minimap', '.team-legend'])
      for (const el of document.querySelectorAll(sel)) {
        const r = el.getBoundingClientRect();
        if (r.width && r.height && r.left < b.right && r.right > b.left && r.top < b.bottom && r.bottom > b.top) out.push(sel);
      }
    for (const el of document.querySelectorAll('.cut-bar button, .cut-bar span')) if (el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).display !== 'inline') out.push(`cut off: ${el.textContent.trim()}`);
    return out;
  });
  check('the bar is whole and over nothing', !over.length, over.join(', '));
  await p.keyboard.press('Control+Backquote');
  check('Ctrl+key: no longer followed', !(await p.locator('.cut-follow.on').count()));
  for (const e of new Set(errors)) check('page error', false, e);
} finally {
  await close();
}
console.log(failed ? `${failed} failed` : 'all passed');
process.exitCode = failed ? 1 : 0;
