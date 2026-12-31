/**
 * Whether the unit the camera follows is seen in a wood and between houses (src/render/followCut.ts), in the real
 * page, headless: a made-up level (hills with a dense wood, or a town) and three made-up units going through it - a
 * person, a tank, a plane on the ground. Followed from low behind, from halfway up and from straight above, near and
 * far, in a view with depth and in a parallel one. Of each the share of the unit's pixels that show is measured: the
 * units are in their side's colour, the level is grey, so its pixels are the coloured ones, with the trees and without them. Then it goes on in small steps, and
 * the share must neither fall away nor jump: a hole that opens and shuts is flicker. Also measured with the cut off,
 * which has to hide units, or the scene proves nothing.
 *
 *   node tools/check-follow-wood.mjs [--backend=webgpu|webgl2] [--port=5318] [--shot=DIR] [--level=file.glb]
 *                                    [--steps=12] [--min=0.8] [--software] [--only=person,tank,plane] [--scene=DIR]
 *
 * Hold the GPU lock (agent rules) while it runs. Synthetic data only.
 */
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parquetWriteBuffer } from 'hyparquet-writer';
import { chromium, GUARD_ARGS, guardedEnv } from './browser-guard.mjs';
import { groundAt, plantsLevel } from './make-plants-level.mjs';

const argv = process.argv.slice(2);
const opt = (name, d) => argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? d;
const BACKEND = opt('backend', 'webgpu');
const PORT = Number(opt('port', 5318));
const OUT = resolve(opt('shot', 'tools/.shots/follow-wood'));
const STEPS = Number(opt('steps', 12));
const MIN = Number(opt('min', 0.8));
const SOFT = argv.includes('--software');
const ONLY = opt('only', 'person,tank,plane').split(',');
const SIZE = 600;
/** Each unit's way, by its number: no tree stands on the plane's, whose wings are as long as the gaps are wide. */
const LANE = (p) => 180 + p * 110;
mkdirSync(OUT, { recursive: true });

const glb = opt('level') ? readFileSync(opt('level')) : plantsLevel(Number(opt('trees', 14_000)), SIZE, (x, z) => Math.abs(z - LANE(2)) < 9);
const files = createServer((q, r) => {
  r.writeHead(200, { 'access-control-allow-origin': '*', 'content-type': 'model/gltf-binary', 'content-length': glb.length });
  r.end(glb);
});
await new Promise((res) => files.listen(0, '127.0.0.1', res));

const server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'], {
  env: guardedEnv(OUT), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
});
process.on('exit', () => server.kill());
await new Promise((res, rej) => {
  const t = setTimeout(() => rej(new Error('dev server did not start')), 120_000);
  server.stdout.on('data', (d) => /Local:|ready in/i.test(String(d)) && (clearTimeout(t), res()));
  server.on('exit', (c) => rej(new Error(`dev server exited ${c}`)));
});

const browser = await chromium.launch({
  headless: true,
  channel: 'msedge',
  args: [
    '--enable-unsafe-webgpu', '--renderer-process-limit=2', '--num-raster-threads=2', '--host-resolver-rules=MAP *.workers.dev ~NOTFOUND',
    ...(SOFT ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist']),
    ...GUARD_ARGS,
  ],
  guardGb: 6,
});
let failed = 0;
const say = (ok, what) => {
  if (!ok) failed++;
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`);
};
try {
  const page = await browser.newPage({ viewport: { width: 1000, height: 700 }, deviceScaleFactor: 1 });
  page.on('pageerror', (e) => say(false, `page error: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && !/WebSocket|Failed to load resource|net::ERR/.test(m.text()) && say(false, `the page says: ${m.text().slice(0, 400)}`));
  await page.routeWebSocket(/./, () => {});
  await page.goto(`http://127.0.0.1:${PORT}/?layout=docks&backend=${BACKEND}`, { waitUntil: 'domcontentloaded', timeout: 180_000 });
  await page.waitForFunction(() => Boolean(globalThis.__3dheat_engine?.live?.backend && globalThis.__3dheat_engine.live.backend !== 'none' && globalThis.__3dheat), null, { timeout: 180_000 });
  await page.addStyleTag({ content: 'body *:not(:has(canvas)):not(canvas){visibility:hidden!important} canvas{visibility:visible!important}' });
  const UNITS = [
    ['person', '', 1.4],
    ['tank', 'T-90A', 6],
    ['plane', 'F-16C', 8],
  ];
  // A sample every half second along a straight way through the wood, on the ground.
  const cols = { time: [], player: [], team: [], x: [], y: [], z: [], vehicle: [] };
  for (let t = 0; t <= 60; t += 0.5)
    UNITS.forEach(([name, vehicle, v], p) => {
      const x = 120 + v * t;
      const z = LANE(p);
      [t, name, 'red', x, groundAt(x, z), z, vehicle].forEach((c, i) => Object.values(cols)[i].push(c));
    });
  const heat3d = {
    version: 1, kind: 'madeup-replay', axes: { up: 'y', flipX: false, flipY: false, flipZ: false, scale: 1 }, entity: { size: 1 },
    columns: { x: 'x', y: 'y', z: 'z', time: 'time', timeUnit: 'seconds', personId: 'player', teamId: 'team', extra: ['vehicle'] },
  };
  const table = Buffer.from(parquetWriteBuffer({
    columnData: Object.entries(cols).map(([name, data]) => ({ name, data, type: typeof data[0] === 'number' ? 'DOUBLE' : 'STRING' })),
    kvMetadata: [{ key: 'heat3d', value: JSON.stringify(heat3d) }],
  }));
  if (opt('scene')) {
    // The same scene as files, for a look in the desktop app.
    writeFileSync(join(opt('scene'), 'wood.parquet'), table);
    writeFileSync(join(opt('scene'), 'wood.glb'), glb);
  }
  await page.route('**/__wood/units.parquet', (q) => q.fulfill({ body: table, contentType: 'application/octet-stream' }));
  const backend = await page.evaluate(async ([port]) => {
    await globalThis.__3dheat.loadUrls(['/__wood/units.parquet']);
    const { loadSharedLevel } = await globalThis.__3dheat.modules['session/sharedLevel']();
    const bytes = await (await fetch(`http://127.0.0.1:${port}/wood.glb`)).blob();
    await loadSharedLevel('wood.glb', [new File([bytes], 'wood.glb', { type: 'model/gltf-binary' })]);
    const st = globalThis.__3dheat.useStore;
    const s = st.getState();
    s.setMode('team');
    s.patchTeam({ figures: true, trailSeconds: 0 });
    s.patchTimeline({ mode: 'play', window: 'cumulative', playing: false, speed: 1 });
    const { useReplayStore } = await globalThis.__3dheat.modules['state/replayStore']();
    useReplayStore.getState().patchSaved({ labels: false });
    const e = globalThis.__3dheat_engine;
    const raf = (k) => new Promise((done) => { const f = () => (k-- > 0 ? requestAnimationFrame(f) : done()); f(); });
    globalThis.__wood = {
      raf,
      async follow(name, far, mode, cutOn, pitch, parallel) {
        const r = useReplayStore.getState();
        r.patchSaved({ followMode: mode, inTheWay: cutOn ? 'cut' : 'leave' });
        e.setProjection(parallel ? 'orthographic' : 'perspective');
        if (parallel) e.camera.orthoHeight = far * 1.15;
        r.followTo(st.getState().dataset.personLabels.indexOf(name));
        r.setFollowDistance(far);
        await raf(3);
        e.camera.pitch = pitch;
        await raf(8);
      },
      seek: async (t) => (st.getState().seek(t), raf(5)),
      // The trees put away, the ground left: it hides the lowest of a unit itself.
      trees: async (on) => (st.getState().patchLevel({ showPlants: on }), raf(4)),
    };
    await raf(200);
    return e.live.backend;
  }, [files.address().port]);
  say(backend === BACKEND, `drawn by ${backend}`);

  const box = await page.evaluate(() => {
    const all = [...document.querySelectorAll('canvas')].map((c) => c.getBoundingClientRect()).sort((a, b) => b.width * b.height - a.width * a.height);
    return { x: Math.round(all[0].x), y: Math.round(all[0].y), width: Math.round(all[0].width), height: Math.round(all[0].height) };
  });
  const pic = async () => (await page.screenshot({ clip: box })).toString('base64');
  /** The coloured pixels of a picture: the unit's. */
  const coloured = (a) => page.evaluate(async (a) => {
    const i = await createImageBitmap(await (await fetch(`data:image/png;base64,${a}`)).blob());
    const c = new OffscreenCanvas(i.width, i.height).getContext('2d');
    c.drawImage(i, 0, 0);
    const p = c.getImageData(0, 0, i.width, i.height).data;
    let n = 0;
    for (let i = 0; i < p.length; i += 4) if (Math.max(p[i], p[i + 1], p[i + 2]) - Math.min(p[i], p[i + 1], p[i + 2]) > 45) n++;
    return n;
  }, a);
  const w = (f, ...a) => page.evaluate(([f, a]) => globalThis.__wood[f](...a), [f, a]);
  /** The share of the unit's pixels that show, and the picture. */
  const seen = async () => {
    const picture = await pic();
    await w('trees', false);
    const alone = await pic();
    await w('trees', true);
    const all = await coloured(alone);
    return { share: (await coloured(picture)) / Math.max(1, all), all, picture };
  };

  const VIEWS = [
    ['low behind', 'chase', -0.2, false, 1],
    ['halfway up', 'orbit', -0.8, false, 2],
    ['from above', 'orbit', -1.4, false, 5],
    ['parallel from above', 'orbit', -1.4, true, 2],
  ];
  const NEAR = { person: 7, tank: 22, plane: 40 };
  let hidden = 0;
  for (const [name] of UNITS) {
    if (!ONLY.includes(name)) continue;
    for (const [view, mode, pitch, parallel, k] of VIEWS) {
      const shares = [];
      let pixels = 0;
      for (let i = 0; i < STEPS; i++) {
        await w('seek', 10 + i * 0.35);
        if (!i) await w('follow', name, NEAR[name] * k, mode, true, pitch, parallel);
        const s = await seen();
        shares.push(s.share);
        pixels = s.all;
        if (i === 0 || s.share < MIN) writeFileSync(join(OUT, `${BACKEND}-${name}-${view.replace(/ /g, '-')}-${i ? 'worst' : 'first'}.png`), Buffer.from(s.picture, 'base64'));
      }
      await w('follow', name, NEAR[name] * k, mode, false, pitch, parallel);
      const off = await seen();
      writeFileSync(join(OUT, `${BACKEND}-${name}-${view.replace(/ /g, '-')}-off.png`), Buffer.from(off.picture, 'base64'));
      if (off.share < 0.5) hidden++;
      const low = Math.min(...shares);
      const jump = Math.max(...shares.slice(1).map((s, i) => Math.abs(s - shares[i])));
      say(low >= MIN && jump < 0.25 && pixels > 40, `${name}, ${view}: ${Math.round(low * 100)} % of it shows at worst, ${Math.round(jump * 100)} % the biggest change in a step (${pixels} pixels); left whole: ${Math.round(off.share * 100)} %`);
    }
  }
  say(hidden >= 2, `the wood hides the unit in ${hidden} views when nothing is cut away`);
} finally {
  await browser.close();
  files.close();
  server.kill();
}
console.log(failed ? `${failed} FAILED` : 'all ok');
process.exitCode = failed ? 1 : process.exitCode;
