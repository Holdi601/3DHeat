/**
 * Textured pack models (src/figures/skinLayout.ts, src/render/figureSkins.ts), timed and pictured on this
 * machine's graphics card, headless: writes a synthetic model pack (three tank types, each with a camouflage
 * image, a see-through window, a cut-out grille and an untextured gun) and a synthetic recording of `--units`
 * of them on two teams, starts the dev server with the pack, plays the recording following one unit close up,
 * at the default distance and from far above, with the atlases on and with none (budget 0). Says the frame
 * gaps (median, p99, max) of each, the atlases on the GPU and their megabytes, and saves a picture of each.
 *
 *   node tools/probe-figure-skins.mjs [--out=DIR] [--units=2000] [--backend=webgpu|webgl2] [--port=5291] [--seconds=8]
 *
 * Nothing here is game data: the models and their images are made here.
 */

import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { deflateSync } from 'node:zlib';

const argv = process.argv.slice(2);
const opt = (name, d) => argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? d;
const OUT = resolve(opt('out', 'tools/.shots/skinprobe'));
const UNITS = Number(opt('units', 2000));
const BACKEND = opt('backend', 'webgpu');
const PORT = Number(opt('port', 5291));
const SECONDS = Number(opt('seconds', 8));
const PACK = join(OUT, 'pack');
const SHOTS = join(OUT, 'shots');
mkdirSync(PACK, { recursive: true });
mkdirSync(SHOTS, { recursive: true });

// ------------------------------------------------------------------ a PNG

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
/** A `w` x `h` RGBA PNG, `px(x, y)` giving each texel. */
function png(w, h, px) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const [r, g, b, a] = px(x, y);
      raw.set([r, g, b, a], y * (w * 4 + 1) + 1 + x * 4);
    }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/** Blotchy camouflage in three colours. */
function camo(cols, seed) {
  const blob = (x, y, f) => Math.sin(x * f + seed) + Math.sin(y * f * 1.3 + seed * 2) + Math.sin((x + y) * f * 0.7 + seed * 3);
  return png(256, 256, (x, y) => {
    const v = blob(x / 256, y / 256, 9) + 0.5 * blob(x / 256, y / 256, 23);
    const c = v > 1 ? cols[2] : v > -0.6 ? cols[1] : cols[0];
    // Panel lines every 64 texels, so the texture is plain to see.
    const line = x % 64 < 2 || y % 64 < 2;
    return line ? [c[0] * 0.5, c[1] * 0.5, c[2] * 0.5, 255] : [...c, 255];
  });
}
/** A grille: bars, the gaps cut out. */
const grille = png(64, 64, (x, y) => (x % 16 < 6 || y % 16 < 4 ? [40, 40, 40, 255] : [0, 0, 0, 0]));

// ------------------------------------------------------------------ a model

/** A box of 24 corners (each face its own, with texture coordinates 0..`rep`), faces wound outwards. */
function box(lo, hi, rep = 1) {
  const p = [];
  const uv = [];
  const idx = [];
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
        uv.push(u * rep, v * rep);
      }
      if (s > 0) idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
      else idx.push(base, base + 2, base + 1, base, base + 3, base + 2);
    }
  return { p: new Float32Array(p), uv: new Float32Array(uv), idx: new Uint16Array(idx) };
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

/** A tank: hull (camouflage, a see-through window), running gear behind a cut-out grille, turret, an untextured gun. */
function tank(camoPng) {
  const views = [];
  const accessors = [];
  const meshes = [];
  const view = (b) => views.push(Buffer.from(b.buffer, b.byteOffset, b.byteLength)) - 1;
  const prim = (q, material) => ({
    attributes: {
      POSITION: accessors.push({ bufferView: view(q.p), componentType: 5126, count: q.p.length / 3, type: 'VEC3' }) - 1,
      TEXCOORD_0: accessors.push({ bufferView: view(q.uv), componentType: 5126, count: q.uv.length / 2, type: 'VEC2' }) - 1,
    },
    indices: accessors.push({ bufferView: view(q.idx), componentType: 5123, count: q.idx.length, type: 'SCALAR' }) - 1,
    material,
  });
  const nodes = [{ name: 'unit', children: [], extras: { anchor: 'ground' } }];
  for (let l = 0; l < 3; l++) {
    const li = nodes.push({ name: `lod${l}`, children: [] }) - 1;
    nodes[0].children.push(li);
    const part = (name, prims, extras) => {
      const m = meshes.push({ primitives: prims }) - 1;
      nodes[li].children.push(nodes.push({ name, mesh: m, ...(extras ? { extras } : {}) }) - 1);
    };
    part('hull', [prim(box([-3.4, 0.5, -1.6], [3.4, 1.6, 1.6]), 0), prim(box([2.2, 1.6, -0.6], [2.9, 1.9, 0.6]), 1)]);
    part('gear', [prim(box([-3.5, 0, -1.75], [3.5, 0.9, 1.75]), 2)]);
    part('turret', [prim(box([-1.4, 1.6, -1.2], [1.4, 2.4, 1.2]), 0)], { joint: 'yaw', pivot: [0, 1.6, 0] });
    part('gun', [prim(box([1.4, 1.9, -0.09], [5.6, 2.08, 0.09]), 3)], { joint: 'pitch', pivot: [1.3, 2.0, 0], parent: 'turret' });
  }
  const camoView = view(camoPng);
  const grilleView = view(grille);
  return glb(
    {
      nodes,
      meshes,
      accessors,
      materials: [
        { pbrMetallicRoughness: { baseColorTexture: { index: 0 } }, extras: { kind: 'paint' } },
        { pbrMetallicRoughness: { baseColorFactor: [0.2, 0.35, 0.5, 0.4] }, alphaMode: 'BLEND', extras: { kind: 'glass' } },
        { pbrMetallicRoughness: { baseColorTexture: { index: 1 } }, alphaMode: 'MASK', alphaCutoff: 0.5, extras: { kind: 'track' } },
        { pbrMetallicRoughness: { baseColorFactor: [0.05, 0.05, 0.05, 1] } },
      ],
      textures: [{ source: 0 }, { source: 1 }],
      images: [
        { bufferView: camoView, mimeType: 'image/png' },
        { bufferView: grilleView, mimeType: 'image/png' },
      ],
    },
    views,
  );
}

const TYPES = {
  skinprobe_woodland: camo([[40, 60, 30], [90, 110, 50], [70, 50, 30]], 1),
  skinprobe_desert: camo([[190, 160, 110], [150, 120, 80], [210, 190, 150]], 2),
  skinprobe_winter: camo([[230, 230, 230], [160, 165, 170], [80, 85, 90]], 3),
};
const units = {};
for (const [id, img] of Object.entries(TYPES)) {
  writeFileSync(join(PACK, `${id}.glb`), tank(img));
  units[id] = { file: `${id}.glb`, name: id.replace('_', ' '), domain: 'ground', type: 'tank' };
}
writeFileSync(join(PACK, 'model-pack.json'), JSON.stringify({ format: '3dheat-model-pack', version: 1, game: 'skinprobe', units }));

// ------------------------------------------------------------------ a recording

const ids = Object.keys(TYPES);
const side = Math.ceil(Math.sqrt(UNITS));
const rows = ['time,player,team,x,y,z,yaw,vehicle'];
for (let t = 0; t <= 60; t += 0.5)
  for (let u = 0; u < UNITS; u++) {
    const heading = ((u * 37) % 360) * (Math.PI / 180);
    const x0 = (u % side) * 25;
    const y0 = Math.floor(u / side) * 25;
    const sp = 2 + (u % 5);
    rows.push(`${t},p${u},${u % 2 ? 'blue' : 'red'},${(x0 + Math.cos(heading) * sp * t).toFixed(2)},${(y0 + Math.sin(heading) * sp * t).toFixed(2)},${(0.01 * (u % 3)).toFixed(2)},${((heading * 180) / Math.PI).toFixed(1)},${ids[u % ids.length]}`);
  }
const csv = Buffer.from(rows.join('\n'));
console.log(`pack: ${ids.length} models in ${PACK}; recording: ${UNITS} units, ${rows.length - 1} rows`);

// ------------------------------------------------------------------ the server and the page

const server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'], {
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

const browser = await chromium.launch({
  headless: true,
  args: ['--enable-unsafe-webgpu', '--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--disable-gpu-vsync', '--disable-frame-rate-limit', '--renderer-process-limit=2', '--num-raster-threads=2'],
});
const errors = [];
try {
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' || /figure atlas/.test(m.text())) errors.push(`${m.type()}: ${m.text().slice(0, 300)}`);
  });
  await page.routeWebSocket(/./, () => {});
  await page.route('**/__skinprobe/units.csv', (r) => r.fulfill({ body: csv, contentType: 'text/csv' }));
  await page.goto(`http://127.0.0.1:${PORT}/?backend=${BACKEND}`, { waitUntil: 'domcontentloaded', timeout: 180_000 });
  await page.waitForFunction(() => Boolean(globalThis.__3dheat_engine?.live?.backend && globalThis.__3dheat_engine.live.backend !== 'none'), null, { timeout: 180_000 });
  const backend = await page.evaluate(() => globalThis.__3dheat_engine.live.backend);
  console.log(`backend: ${backend}`);
  const loaded = await page.evaluate(async () => {
    const h = globalThis.__3dheat;
    const r = await h.loadUrls(['/__skinprobe/units.csv']);
    const st = h.useStore.getState();
    st.setMode('team');
    st.patchTeam({ figures: true, trailSeconds: 0 });
    const d = h.useStore.getState().dataset;
    st.seek(d.timeRange[0] + (d.timeRange[1] - d.timeRange[0]) * 0.2);
    st.patchTimeline({ mode: 'play', window: 'cumulative', playing: true, speed: 1 });
    return r;
  });
  console.log(`loaded: ${JSON.stringify(loaded)}`);
  await page.waitForTimeout(4000);

  const skins = () => page.evaluate(async () => (await import('/src/render/figureSkins.ts')).figureSkinsState());
  const view = (follow, distance) =>
    page.evaluate(
      async ([follow, distance]) => {
        const rs = (await globalThis.__3dheat.modules['state/replayStore']()).useReplayStore;
        if (follow === null) rs.getState().stopFollow();
        else {
          if (rs.getState().follow !== follow) rs.getState().toggleFollow(follow);
          rs.getState().setFollowDistance(distance);
        }
      },
      [follow, distance],
    );
  const budget = (bytes) => page.evaluate(async (b) => (await import('/src/render/figureSkins.ts')).setFigureSkinBudget(b), bytes);
  const measure = (ms) =>
    page.evaluate(
      (ms) =>
        new Promise((done) => {
          const gaps = [];
          let last = performance.now();
          const end = last + ms;
          const tick = (t) => {
            gaps.push(t - last);
            last = t;
            if (t < end) requestAnimationFrame(tick);
            else {
              const s = gaps.slice(2).sort((a, b) => a - b);
              done({ frames: s.length, median: s[s.length >> 1], p99: s[Math.floor(s.length * 0.99)], max: s[s.length - 1] });
            }
          };
          requestAnimationFrame(tick);
        }),
      ms,
    );
  const fmt = (r) => `median ${r.median.toFixed(2)} ms, p99 ${r.p99.toFixed(2)} ms, max ${r.max.toFixed(2)} ms (${r.frames} frames)`;
  const results = [];
  for (const [label, follow, distance, bytes] of [
    // None first: an atlas once made stays until it goes for room.
    ['close, no atlases', 0, 14, 0],
    ['close, atlases on', 0, 14, 256 * 1024 * 1024],
    ['default distance, atlases on', 0, 60, 256 * 1024 * 1024],
    ['overview, atlases on', 0, 900, 256 * 1024 * 1024],
  ]) {
    await budget(bytes);
    await view(follow, distance);
    // Settle: the atlases asked for made and written, then timed while the camera chases a moving unit.
    await page.waitForTimeout(3000);
    const r = await measure(SECONDS * 1000);
    const s = await skins();
    const shot = join(SHOTS, `${BACKEND}-${label.replace(/[^a-z]+/gi, '-')}.png`);
    await page.screenshot({ path: shot });
    results.push({ label, ...r, skins: s });
    console.log(`${label}: ${fmt(r)}; atlases ready ${s.ready}, coming ${s.coming}, waiting ${s.waiting}, ${s.mb} MB of ${s.budgetMb} MB, failed ${s.failed}`);
  }
  writeFileSync(join(OUT, `results-${BACKEND}.json`), JSON.stringify({ backend, units: UNITS, results, errors }, null, 1));
} finally {
  await browser.close();
  server.kill();
}
if (errors.length) console.log(`errors:\n  ${errors.slice(0, 20).join('\n  ')}`);
