/**
 * Textured pack models (src/figures/skinLayout.ts, src/render/figureSkins.ts), timed and pictured on this
 * machine's graphics card, headless: writes a synthetic model pack (three tank types, each with a camouflage
 * image, a see-through window, a cut-out grille and an untextured gun) and a synthetic recording of `--units`
 * of them on two teams, starts the dev server with the pack, plays the recording following one unit close up,
 * at the default distance and from far above, with the atlases on and with none (budget 0). Says the frame
 * gaps (median, p99, max) of each, the atlases on the GPU and their megabytes, and saves a picture of each.
 *
 *   node tools/probe-figure-skins.mjs [--out=DIR] [--units=2000] [--backend=webgpu|webgl2] [--port=5291] [--seconds=8] [--pack=DIR] [--profile[=DISTANCE]]
 *   --pack: a model pack folder (model-pack.json + .glb, e.g. extracted samples) used instead of the synthetic one
 *   --tiny=off: game models without their tiny builds (src/figures/tiny.ts), as before them
 *   --maps=off: the synthetic tanks without their normal and metal/roughness maps (src/render/surfaceLight.ts), as before them
 *   --surface=off: the surface maps switched off at run time, for any pack (src/render/figureSkins.ts setSurfaceMaps)
 *   --looks: the synthetic tanks with a second look (KHR_materials_variants, a winter camouflage for team blue)
 *   --teams=A,B: the two teams' names in the recording (default red,blue), e.g. --teams=RU,CN to see a pack's team looks;
 *     each model is then on both teams (units 2k and 2k+1)
 *   --level=NAME: the scene's level name, so looks are picked by its climates (the pack's levelEnv), e.g. --level=avg_snow
 *   --pair-only: no timed views, only the pair below
 *   --tiny-pair: at the end, playback paused, a picture of the overview and the default distance with the tiny builds
 *     and one without, and how many pixels differ (the change between them must not show)
 *
 * Nothing here is game data: the models and their images are made here.
 */

import { chromium } from './browser-guard.mjs';
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { deflateSync } from 'node:zlib';

const argv = process.argv.slice(2);
const opt = (name, d) => argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? d;
const OUT = resolve(opt('out', 'tools/.shots/skinprobe'));
const UNITS = Number(opt('units', 2000));
const BACKEND = opt('backend', 'webgpu');
const PORT = Number(opt('port', 5291));
const SECONDS = Number(opt('seconds', 8));
const FOLLOW = Number(opt('follow', 0));
const OWN_PACK = opt('pack', '');
const PACK = OWN_PACK ? resolve(OWN_PACK) : join(OUT, 'pack');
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
/**
 * The paint's normal map (glTF: +Y green up): plates 64 texels across with bevelled edges, a row of rivets along each
 * seam, a faint hammered ripple.
 */
const panelNormals = png(256, 256, (x, y) => {
  let nx = 0;
  let ny = 0;
  const px = x % 64;
  const py = y % 64;
  // Bevels 5 texels wide: the plate's edge falls away from its middle.
  if (px < 5) nx = -0.55;
  else if (px > 58) nx = 0.55;
  if (py < 5) ny = 0.55;
  else if (py > 58) ny = -0.55;
  // Rivets every 16 texels, 3 texels across, 9 in from the seam.
  for (const [cx, cy] of [[(Math.round((px - 8) / 16) * 16) + 8, 9], [9, (Math.round((py - 8) / 16) * 16) + 8]]) {
    const dx = px - cx;
    const dy = py - cy;
    const r = Math.hypot(dx, dy);
    if (r < 3) {
      nx = (dx / 3) * 0.8;
      ny = (-dy / 3) * 0.8;
    }
  }
  nx += 0.06 * Math.sin(x * 0.9) * Math.sin(y * 0.7);
  return [Math.round(128 + nx * 127), Math.round(128 + ny * 127), 255, 255];
});
/** The paint's metal/roughness map: satin paint, worn to bare, shiny metal along the plates' edges. */
const paintMr = png(256, 256, (x, y) => {
  const px = x % 64;
  const py = y % 64;
  const worn = px < 4 || px > 59 || py < 4 || py > 59;
  return [255, worn ? 60 : 140 + Math.round(30 * Math.sin(x * 0.11 + y * 0.07)), worn ? 255 : 0, 255];
});
const MAPS = opt('maps', 'on') !== 'off';
const SURFACE = opt('surface', 'on') !== 'off';
const LOOKS = argv.includes('--looks');
const TEAMS = opt('teams', 'red,blue').split(',');
// Named teams: each model on both (units 2k and 2k+1 share a model), so a team's look has a unit to show it on.
const TWO_TEAMS = argv.some((a) => a.startsWith('--teams='));
const LEVEL = opt('level', '');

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
function tank(camoPng, lookPng) {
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
    const look = (q) => (lookPng ? { ...q, extensions: { KHR_materials_variants: { mappings: [{ material: 4, variants: [1] }] } } } : q);
    part('hull', [look(prim(box([-3.4, 0.5, -1.6], [3.4, 1.6, 1.6]), 0)), prim(box([2.2, 1.6, -0.6], [2.9, 1.9, 0.6]), 1)]);
    part('gear', [prim(box([-3.5, 0, -1.75], [3.5, 0.9, 1.75]), 2)]);
    part('turret', [look(prim(box([-1.4, 1.6, -1.2], [1.4, 2.4, 1.2]), 0))], { joint: 'yaw', pivot: [0, 1.6, 0] });
    part('gun', [prim(box([1.4, 1.9, -0.09], [5.6, 2.08, 0.09]), 3)], { joint: 'pitch', pivot: [1.3, 2.0, 0], parent: 'turret' });
  }
  const images = [
    { bufferView: view(camoPng), mimeType: 'image/png' },
    { bufferView: view(grille), mimeType: 'image/png' },
  ];
  const textures = [{ source: 0 }, { source: 1 }];
  const tex = (b) => {
    images.push({ bufferView: view(b), mimeType: 'image/png' });
    return textures.push({ source: images.length - 1 }) - 1;
  };
  const maps = MAPS ? { normalTexture: { index: tex(panelNormals) } } : {};
  const mr = MAPS ? { metallicRoughnessTexture: { index: tex(paintMr) }, roughnessFactor: 1, metallicFactor: 1 } : {};
  const json = {
    nodes,
    meshes,
    accessors,
    materials: [
      { pbrMetallicRoughness: { baseColorTexture: { index: 0 }, ...mr }, ...maps, extras: { kind: 'paint' } },
      { pbrMetallicRoughness: { baseColorFactor: [0.2, 0.35, 0.5, 0.4] }, alphaMode: 'BLEND', extras: { kind: 'glass' } },
      { pbrMetallicRoughness: { baseColorTexture: { index: 1 } }, alphaMode: 'MASK', alphaCutoff: 0.5, extras: { kind: 'track' } },
      { pbrMetallicRoughness: { baseColorFactor: [0.05, 0.05, 0.05, 1], roughnessFactor: 0.3, metallicFactor: 1 } },
    ],
    textures,
    images,
  };
  if (lookPng) {
    json.materials.push({ pbrMetallicRoughness: { baseColorTexture: { index: tex(lookPng) }, ...mr }, ...maps, extras: { kind: 'paint' } });
    json.extensionsUsed = ['KHR_materials_variants'];
    json.extensions = { KHR_materials_variants: { variants: [{ name: 'summer', extras: { default: true } }, { name: 'winter', extras: { team: 'blue', env: 'winter' } }] } };
  }
  return glb(json, views);
}

const TYPES = {
  skinprobe_woodland: camo([[40, 60, 30], [90, 110, 50], [70, 50, 30]], 1),
  skinprobe_desert: camo([[190, 160, 110], [150, 120, 80], [210, 190, 150]], 2),
  skinprobe_winter: camo([[230, 230, 230], [160, 165, 170], [80, 85, 90]], 3),
};
const units = {};
if (!OWN_PACK) {
  for (const [id, img] of Object.entries(TYPES)) {
    writeFileSync(join(PACK, `${id}.glb`), tank(img, LOOKS ? TYPES.skinprobe_winter : null));
    units[id] = { file: `${id}.glb`, name: id.replace('_', ' '), domain: 'ground', type: 'tank' };
  }
  writeFileSync(join(PACK, 'model-pack.json'), JSON.stringify({ format: '3dheat-model-pack', version: 1, game: 'skinprobe', units }));
}

// ------------------------------------------------------------------ a recording

const ownIndex = OWN_PACK ? JSON.parse(readFileSync(join(PACK, 'model-pack.json'), 'utf8')) : null;
const GAME = ownIndex ? ownIndex.game : 'skinprobe';
const ids = ownIndex ? Object.keys(ownIndex.units) : Object.keys(TYPES);
const side = Math.ceil(Math.sqrt(UNITS));
const rows = ['time,player_id,team,x,y,z,yaw,vehicle'];
for (let t = 0; t <= 60; t += 0.5)
  for (let u = 0; u < UNITS; u++) {
    const heading = ((u * 37) % 360) * (Math.PI / 180);
    const x0 = (u % side) * 25;
    const y0 = Math.floor(u / side) * 25;
    const sp = 2 + (u % 5);
    rows.push(`${t},p${u},${TEAMS[u % 2 ? 1 : 0] ?? 'blue'},${(x0 + Math.cos(heading) * sp * t).toFixed(2)},${(y0 + Math.sin(heading) * sp * t).toFixed(2)},${(0.01 * (u % 3)).toFixed(2)},${((heading * 180) / Math.PI).toFixed(1)},${ids[(TWO_TEAMS ? u >> 1 : u) % ids.length]}`);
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

// Headless Edge: Playwright's own Chromium fails to make a WebGPU device here (dxcompiler.dll does not load).
const browser = await chromium.launch({
  headless: true,
  channel: 'msedge',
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
  // The pack index is installed off the frame path after start; a recording loaded before it names no pack game.
  await page.waitForFunction(
    async ([id, game]) => (await import('/src/figures/figurepack.ts')).packGameOf([id]) === game,
    [ids[0], GAME],
    { timeout: 120_000, polling: 500 },
  );
  // --surface=off: every model's normal and metal/roughness maps left out at run time (a pack's own files too).
  if (LEVEL) await page.evaluate(async (n) => (await import('/src/figures/looks.ts')).setSceneLevel(n), LEVEL);
  if (!SURFACE) await page.evaluate(async () => (await import('/src/render/figureSkins.ts')).setSurfaceMaps(false));
  // No atlases until the timed run without them is done.
  await page.evaluate(async () => (await import('/src/render/figureSkins.ts')).setFigureSkinBudget(0));
  const loaded = await page.evaluate(async (game) => {
    const h = globalThis.__3dheat;
    // The recording's unit ids name the pack's game; should they not, draw it with the pack anyway ("Unit models").
    const { useModelChoice, OTHER_DATA } = await import('/src/figures/modelChoice.ts');
    useModelChoice.getState().set(OTHER_DATA, game);
    const r = await h.loadUrls(['/__skinprobe/units.csv']);
    const st = h.useStore.getState();
    st.setMode('team');
    st.patchTeam({ figures: true, trailSeconds: 0 });
    const d = h.useStore.getState().dataset;
    st.seek(d.timeRange[0] + (d.timeRange[1] - d.timeRange[0]) * 0.2);
    st.patchTimeline({ mode: 'play', window: 'cumulative', playing: true, speed: 1 });
    return r;
  }, GAME);
  console.log(`loaded: ${JSON.stringify(loaded)}`);
  // The models fetched, built and on the GPU before anything is timed (up to a minute).
  const t0 = Date.now();
  await page.waitForFunction(async () => { const s = (await import('/src/figures/packModels.ts')).packModelsState(); return s.asked > 0 && s.here === s.asked; }, null, { timeout: 60_000, polling: 500 }).catch(() => console.log('models still loading after a minute'));
  await page.waitForTimeout(2000);
  console.log(`models in place after ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  const tinyOn = (on) => page.evaluate(async (on) => ((await import('/src/figures/detail.ts')).tinyBuilds.on = on), on);
  await tinyOn(opt('tiny', 'on') !== 'off');
  // Where the look goes: the server's figure of the first unit, then the meshes the frame draws.
  const diagnosis = await page.evaluate(
    async ([game, id]) => {
      const out = {};
      try {
        const idx = await (await fetch('/__heat3d/model-pack')).json();
        const tag = idx.packs.find((p) => p.game === game)?.units[id]?.tag;
        const r = await fetch(`/__heat3d/model-pack/u/${encodeURIComponent(game)}/${encodeURIComponent(id)}?v=${encodeURIComponent(tag)}`);
        const bin = await import('/src/figures/figurepackBin.ts');
        // The model's file, as the app's server and the development server hand it out (vite.config.ts), or a pack figure.
        const bytes = new Uint8Array(await r.arrayBuffer());
        const glb = (r.headers.get('content-type') ?? '').includes('gltf-binary');
        const m = glb ? (await import('/src/figures/modelpack.ts')).figureFromModelGlb(bytes, Number(r.headers.get('x-heat3d-scale')) || 1) : bin.decodePackFigure(bytes);
        out.route = { status: r.status, type: r.headers.get('content-type'), materials: m?.materials?.length ?? 0, images: m?.images?.length ?? 0, skins: m?.skins?.length ?? 0 };
      } catch (e) {
        out.route = String(e);
      }
      const e = globalThis.__3dheat_engine;
      const meshes = [...(e.figureBatches ?? []).map((b) => b.mesh)];
      const store = (await import('/src/render/gpuTracks/store.ts')).registeredGpuTrackStore(globalThis.__3dheat.useStore.getState().dataset);
      if (store) meshes.push(...store.meshes);
      const tints = {};
      let skinned = 0;
      for (const m of meshes) {
        if (m.skin) skinned++;
        for (let v = 0; v < m.count; v += 97) {
          const w = m.data[v * 24 + 11];
          tints[w] = (tints[w] ?? 0) + 1;
        }
      }
      out.meshes = { cpuBatches: e.figureBatches?.length ?? 0, gpuTrackMeshes: store?.meshes.length ?? 0, skinned, tints };
      const pm = await import('/src/figures/packModels.ts');
      out.packModels = pm.packModelsState();
      const fp = await import('/src/figures/figurepack.ts');
      const { CATALOG } = await import('/src/figures/catalog.ts');
      const own = fp.ownGameModel(game, id);
      out.model = { game: fp.packGameOf([id]), own, inCatalog: !!(own && CATALOG[own]) };
      out.batchMeshes = (e.figureBatches ?? []).map((b) => ({ count: b.mesh.count, n: b.count, skin: !!b.mesh.skin }));
      const a = await navigator.gpu?.requestAdapter();
      out.adapter = a ? `${a.info?.vendor} ${a.info?.architecture} ${a.info?.description}` : 'no WebGPU adapter';
      return out;
    },
    [GAME, ids[0]],
  );
  console.log(`diagnosis: ${JSON.stringify(diagnosis)}`);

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
          // Long tasks on the page's thread meanwhile: a long gap with none is the GPU's.
          let longMs = 0;
          let longest = 0;
          const po = new PerformanceObserver((l) => {
            for (const x of l.getEntries()) {
              longMs += x.duration;
              longest = Math.max(longest, x.duration);
            }
          });
          po.observe({ type: 'longtask' });
          let last = performance.now();
          const end = last + ms;
          const tick = (t) => {
            gaps.push(t - last);
            last = t;
            if (t < end) requestAnimationFrame(tick);
            else {
              po.disconnect();
              const s = gaps.slice(2).sort((a, b) => a - b);
              done({ frames: s.length, median: s[s.length >> 1], p99: s[Math.floor(s.length * 0.99)], max: s[s.length - 1], longMs: Math.round(longMs), longest: Math.round(longest) });
            }
          };
          requestAnimationFrame(tick);
        }),
      ms,
    );
  const fmt = (r) => `median ${r.median.toFixed(2)} ms, p99 ${r.p99.toFixed(2)} ms, max ${r.max.toFixed(2)} ms (${r.frames} frames; long tasks ${r.longMs} ms, longest ${r.longest})`;
  // --profile[=DISTANCE]: where the page's thread spends 4 s at the default distance or DISTANCE metres (900: the
  // overview), self and total time by function.
  const profileAt = argv.find((a) => a === '--profile' || a.startsWith('--profile='));
  if (profileAt) {
    await view(FOLLOW, Number(profileAt.split('=')[1]) || 60);
    await page.waitForTimeout(2000);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Profiler.enable');
    await cdp.send('Profiler.start');
    await page.waitForTimeout(4000);
    const { profile } = await cdp.send('Profiler.stop');
    const self = new Map();
    const total = new Map();
    const byId = new Map(profile.nodes.map((n) => [n.id, n]));
    const parent = new Map();
    for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
    const name = (n) => `${n.callFrame.functionName || '(anon)'} ${n.callFrame.url.split('/').pop().split('?')[0]}:${n.callFrame.lineNumber + 1}`;
    const dt = profile.timeDeltas;
    for (let i = 0; i < profile.samples.length; i++) {
      const n = byId.get(profile.samples[i]);
      const ms = (dt[i] ?? 0) / 1000;
      self.set(name(n), (self.get(name(n)) ?? 0) + ms);
      const seen = new Set();
      for (let id = profile.samples[i]; id !== undefined; id = parent.get(id)) {
        const k = name(byId.get(id));
        if (seen.has(k)) continue;
        seen.add(k);
        total.set(k, (total.get(k) ?? 0) + ms);
      }
    }
    console.log('profile, self ms over 4 s:');
    for (const [k, v] of [...self].sort((a, b) => b[1] - a[1]).slice(0, 25)) console.log(`  ${v.toFixed(0).padStart(6)}  ${k}`);
    console.log('profile, total ms over 4 s:');
    for (const [k, v] of [...total].sort((a, b) => b[1] - a[1]).slice(0, 30)) console.log(`  ${v.toFixed(0).padStart(6)}  ${k}`);
  }
  // What a frame draws: vertices over the figure batches, and how many of them come from an atlas.
  const drawn = () =>
    page.evaluate(() => {
      let all = 0;
      let skinned = 0;
      for (const b of globalThis.__3dheat_engine.figureBatches ?? []) {
        all += b.mesh.count * b.count;
        if (b.mesh.skin) skinned += b.mesh.count * b.count;
      }
      const each = (globalThis.__3dheat_engine.figureBatches ?? []).filter((b) => b.count).map((b) => `${b.mesh.count}x${b.count}`);
      return `${(all / 1e6).toFixed(1)} M vertices drawn, ${(skinned / 1e6).toFixed(1)} M textured [${each.join(' ')}]`;
    });
  const results = [];
  for (const [label, follow, distance, bytes] of argv.includes('--pair-only') ? [] : [
    // None first: an atlas once made stays until it goes for room.
    ['close, no atlases', FOLLOW, 14, 0],
    ['close, atlases on', FOLLOW, 14, 256 * 1024 * 1024],
    ['default distance, atlases on', FOLLOW, 60, 256 * 1024 * 1024],
    ['overview, atlases on', FOLLOW, 900, 256 * 1024 * 1024],
  ]) {
    await budget(bytes);
    await view(follow, distance);
    // Settle: the atlases asked for made and written (timed too: they must arrive without holding a frame), then
    // timed while the camera chases a moving unit.
    const settle = await measure(3000);
    const r = await measure(SECONDS * 1000);
    const s = await skins();
    const d = await drawn();
    const shot = join(SHOTS, `${BACKEND}-${label.replace(/[^a-z]+/gi, '-')}.png`);
    await page.screenshot({ path: shot });
    results.push({ label, ...r, settle, skins: s, drawn: d });
    console.log(`${label}: ${fmt(r)}; arriving: max ${settle.max.toFixed(1)} ms, long tasks ${settle.longMs} ms (longest ${settle.longest}); ${d}; atlases ready ${s.ready}, coming ${s.coming}, waiting ${s.waiting}, ${s.mb} MB of ${s.budgetMb} MB, failed ${s.failed}`);
  }
  if (argv.includes('--tiny-pair')) {
    // The same paused frame with and without the tiny builds: pixels that differ by more than 24 of 255 in a channel.
    await page.evaluate(() => globalThis.__3dheat.useStore.getState().patchTimeline({ playing: false }));
    const diff = (a, b) =>
      page.evaluate(
        async ([a, b]) => {
          const img = async (s) => {
            const bm = await createImageBitmap(await (await fetch(`data:image/png;base64,${s}`)).blob());
            const c = new OffscreenCanvas(bm.width, bm.height);
            const g = c.getContext('2d');
            g.drawImage(bm, 0, 0);
            return g.getImageData(0, 0, bm.width, bm.height).data;
          };
          const [x, y] = [await img(a), await img(b)];
          let n = 0;
          let sum = 0;
          for (let i = 0; i < x.length; i += 4) {
            const d = Math.max(Math.abs(x[i] - y[i]), Math.abs(x[i + 1] - y[i + 1]), Math.abs(x[i + 2] - y[i + 2]));
            sum += d;
            if (d > 24) n++;
          }
          return { differ: n, share: +((n / (x.length / 4)) * 100).toFixed(3), mean: +(sum / (x.length / 4)).toFixed(3) };
        },
        [a.toString('base64'), b.toString('base64')],
      );
    for (const [label, distance] of [
      ['overview', 900],
      ['default distance', 60],
    ]) {
      await view(FOLLOW, distance);
      const shots = [];
      for (const on of [true, false, true]) {
        await tinyOn(on);
        // Paused, the view is drawn again only when asked.
        // Each unit's held build forgotten, so the switch takes effect at once (`detail.ts` `detailLevelHeld`).
        await page.evaluate(() => {
          globalThis.__3dheat_engine.figureReplay?.detailHeld?.clear();
          globalThis.__3dheat_engine.invalidate(30);
        });
        await page.waitForTimeout(1500);
        const d = await drawn();
        const png = await page.screenshot({ path: join(SHOTS, `${BACKEND}-pair-${label.replace(/ /g, '-')}-${on ? 'tiny' : 'notiny'}.png`) });
        shots.push({ on, png, d });
      }
      // Tiny against none, and tiny against itself (what differs from frame to frame with nothing changed).
      console.log(`tiny pair, ${label}: with ${shots[0].d}; without ${shots[1].d}; differ ${JSON.stringify(await diff(shots[0].png, shots[1].png))}, same frame again ${JSON.stringify(await diff(shots[0].png, shots[2].png))}`);
    }
    await tinyOn(true);
  }
  // The look each model was drawn in, per team key (`figures/replay.ts` lookOf): 0 its default, n its nth other look.
  const looks = await page.evaluate(() =>
    [...(globalThis.__3dheat_engine.figureReplay?.lookCache ?? new Map())].map(([ref, byKey]) => ({
      model: ref.key.split('/').pop(),
      looks: ref.looks?.map((l) => [l.name, l.team, l.faction, l.env].join('/')),
      own: ref.lookDefault,
      teams: globalThis.__3dheat.useStore.getState().dataset?.teamLabels,
      picked: [...byKey].map(([k, v]) => `${k} -> ${v ? (v.key.split('#')[1] ?? '0') : 'own'}`),
    })),
  );
  console.log(`looks: ${JSON.stringify(looks)}`);
  writeFileSync(join(OUT, `results-${BACKEND}.json`), JSON.stringify({ backend, units: UNITS, results, errors }, null, 1));
} finally {
  await browser.close();
  server.kill();
}
if (errors.length) console.log(`errors:\n  ${errors.slice(0, 20).join('\n  ')}`);
