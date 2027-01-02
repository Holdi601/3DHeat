/**
 * The size of the circle that shows who the camera follows through walls (src/render/followCut.ts), in the real page,
 * headless: a made-up level of brick walls, one behind the other, and a person beyond them. Set by the slider's
 * setting and by Shift and the wheel over the view. The circle's width on the picture is measured from what differs
 * from the picture with the walls whole, near and far, in a view with depth and in a parallel one: it has to be the
 * share of the picture's height that was asked for.
 *
 *   node tools/check-see-through.mjs [--backend=webgpu|webgl2] [--port=5319] [--shot=DIR] [--software] [--dist=DIR]
 *   node tools/check-see-through.mjs --app=EXE [--shot=DIR]
 *   ... --level=LEVEL.glb --recording=FILE [--who=NAME] [--mode=chase] [--far=6]
 *
 * `--dist`: a built page instead of the dev server. `--app`: the desktop app, hidden, on its native viewport, started
 * by `app-page.mjs` in a folder of its own (a development build of the page in `web/` beside the exe). With a level and a recording of one's
 * own nothing is measured: the circle small, medium and large where the most is in the way. Hold the GPU lock (agent
 * rules) while it runs, unless `--software`. Without those two files synthetic data only.
 */
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadFiles, startApp } from './app-page.mjs';
import { chromium, GUARD_ARGS, guardedEnv } from './browser-guard.mjs';

const argv = process.argv.slice(2);
const opt = (name, d) => argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? d;
const BACKEND = opt('backend', 'webgpu');
const PORT = Number(opt('port', 5319));
const OUT = resolve(opt('shot', 'tools/.shots/see-through'));
const SOFT = argv.includes('--software');
const DIST = opt('dist');
const APP = opt('app');
const NAME = APP ? 'app' : BACKEND;
const OWN = opt('level') && opt('recording');
mkdirSync(OUT, { recursive: true });

/** Boxes (min corner, max corner, colour) as a GLB of one mesh with a colour a corner. */
function boxes(list) {
  const pos = [], nrm = [], col = [], idx = [];
  for (const [a, b, c] of list)
    for (let axis = 0; axis < 3; axis++)
      for (const side of [0, 1]) {
        const at = pos.length / 3;
        for (const [i, j] of [[0, 0], [1, 0], [1, 1], [0, 1]]) {
          const p = [0, 0, 0];
          p[axis] = (side ? b : a)[axis];
          p[(axis + 1) % 3] = (i ? b : a)[(axis + 1) % 3];
          p[(axis + 2) % 3] = (j ? b : a)[(axis + 2) % 3];
          pos.push(...p);
          nrm.push(...[0, 1, 2].map((k) => (k === axis ? (side ? 1 : -1) : 0)));
          col.push(...c, 1);
        }
        idx.push(...(side ? [0, 1, 2, 0, 2, 3] : [0, 2, 1, 0, 3, 2]).map((k) => at + k));
      }
  const parts = [new Float32Array(pos), new Float32Array(nrm), new Float32Array(col), new Uint32Array(idx)].map((x) => Buffer.from(x.buffer));
  let at = 0;
  const views = parts.map((p) => ({ buffer: 0, byteOffset: (at += p.length) - p.length, byteLength: p.length }));
  const n = pos.length / 3;
  const lo = [0, 1, 2].map((k) => Math.min(...pos.filter((_, i) => i % 3 === k)));
  const hi = [0, 1, 2].map((k) => Math.max(...pos.filter((_, i) => i % 3 === k)));
  const json = {
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }], buffers: [{ byteLength: at }], bufferViews: views,
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1, COLOR_0: 2 }, indices: 3 }] }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: n, type: 'VEC3', min: lo, max: hi },
      { bufferView: 1, componentType: 5126, count: n, type: 'VEC3' },
      { bufferView: 2, componentType: 5126, count: n, type: 'VEC4' },
      { bufferView: 3, componentType: 5125, count: idx.length, type: 'SCALAR' },
    ],
  };
  const text = Buffer.from(JSON.stringify(json));
  const head = Buffer.concat([text, Buffer.alloc((4 - (text.length % 4)) % 4, 32)]);
  const bin = Buffer.concat(parts);
  const u = (...v) => Buffer.from(new Uint32Array(v).buffer);
  return Buffer.concat([u(0x46546c67, 2, 12 + 8 + head.length + 8 + bin.length), u(head.length, 0x4e4f534a), head, u(bin.length, 0x004e4942), bin]);
}
// The ground, five walls across the way to the person (at x 60) and a house well beyond.
const glb = boxes([
  [[0, -0.5, -60], [140, 0, 60], [0.45, 0.47, 0.44]],
  ...[20, 30, 40, 50, 57].map((x, i) => [[x, 0, -50], [x + 0.3, 60, 50], i % 2 ? [0.62, 0.36, 0.28] : [0.55, 0.5, 0.42]]),
  [[90, 0, -20], [100, 9, 14], [0.35, 0.4, 0.5]],
]);
// A person who walks away from the walls, slowly.
const table = ['time,player,team,type,x,y,z', ...Array.from({ length: 61 }, (_, i) => `${i / 2},person,red,Infantry,${60 + i * 0.05},0,0`)].join('\n');

const LEVEL = OWN ? resolve(opt('level')) : join(OUT, 'walls.glb');
const TABLE = OWN ? resolve(opt('recording')) : join(OUT, 'person.csv');
if (!OWN) {
  writeFileSync(LEVEL, glb);
  writeFileSync(TABLE, table);
}
let failed = 0;
const say = (ok, what) => {
  if (!ok) failed++;
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`);
};

/** The page in a browser, on this folder's dev server or a build. */
async function inBrowser() {
const server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', ...(DIST ? ['preview', '--outDir', DIST] : []), '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'], {
  env: guardedEnv(OUT), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
});
process.on('exit', () => server.kill());
await new Promise((res, rej) => {
  const t = setTimeout(() => rej(new Error('the server did not start')), 120_000);
  server.stdout.on('data', (d) => /Local:|ready in/i.test(String(d)) && (clearTimeout(t), res()));
  server.on('exit', (c) => rej(new Error(`the server exited ${c}`)));
});

const browser = await chromium.launch({
  headless: true,
  channel: 'msedge',
  args: [
    '--enable-unsafe-webgpu', '--renderer-process-limit=2', '--num-raster-threads=2', '--host-resolver-rules=MAP *.workers.dev ~NOTFOUND',
    ...(SOFT ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--use-webgpu-adapter=swiftshader'] : ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist']),
    ...GUARD_ARGS,
  ],
  guardGb: 6,
});
  const page = await browser.newPage({ viewport: SOFT ? { width: 800, height: 500 } : { width: 1600, height: 900 }, deviceScaleFactor: 1 });
  page.on('pageerror', (e) => say(false, `page error: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && !/WebSocket|Failed to load resource|net::ERR/.test(m.text()) && say(false, `the page says: ${m.text().slice(0, 400)}`));
  await page.addInitScript(() => localStorage.setItem('heat3d.crash.settings', JSON.stringify({ send: false, told: true })));
  await page.routeWebSocket(/./, () => {});
  await page.goto(`http://127.0.0.1:${PORT}/?layout=docks&backend=${BACKEND}`, { waitUntil: 'domcontentloaded', timeout: 180_000 });
  await page.waitForFunction(() => Boolean(globalThis.__3dheat_engine?.live?.backend && globalThis.__3dheat_engine.live.backend !== 'none' && globalThis.__3dheat), null, { timeout: 180_000 });
  await page.evaluate(() => {
    const i = Object.assign(document.createElement('input'), { type: 'file', multiple: true, id: 'probe-files' });
    i.style.display = 'none';
    document.body.append(i);
  });
  return { page, close: async () => (await browser.close(), server.kill()) };
}

/** The same in the desktop app. */
async function inApp() {
  const { page, close } = await startApp({ exe: resolve(APP), out: OUT, args: '--renderer-process-limit=2 --num-raster-threads=2', onError: (e) => say(false, `page error: ${e}`) });
  await page.evaluate(async () => (await globalThis.__3dheat.modules['ui/shell/shellStore']()).useShell.getState().setLayout('docks'));
  return { page, close };
}

const { page, close } = await (APP ? inApp() : inBrowser());
try {
  await loadFiles(page, [TABLE]);
  await page.setInputFiles('#probe-files', [LEVEL]);
  const backend = await page.evaluate(async ([who, mode]) => {
    const h = globalThis.__3dheat;
    const e = globalThis.__3dheat_engine;
    const { loadSharedLevel } = await h.modules['session/sharedLevel']();
    const file = document.querySelector('#probe-files').files[0];
    await loadSharedLevel(file.name, [file]);
    const raf = (k) => new Promise((done) => { const f = () => (k-- > 0 ? requestAnimationFrame(f) : done()); f(); });
    if (who === undefined) (await h.modules['state/raceStore']()).useRaceStore.getState().setTab('heat');
    const s = h.useStore.getState();
    s.setMode('team');
    s.patchTeam({ figures: true, trailSeconds: 0 });
    s.patchTimeline({ mode: 'play', window: 'cumulative', playing: false, speed: 1 });
    const { useReplayStore } = await h.modules['state/replayStore']();
    const r = useReplayStore.getState;
    r().patchSaved({ labels: false, followMode: mode });
    const names = h.useStore.getState().dataset.personLabels;
    const person = Math.max(0, who ? names.findIndex((n) => n.toLowerCase().includes(who.toLowerCase())) : 0);
    await raf(30);
    r().followTo(person);
    globalThis.__see = {
      async set(share, far, parallel) {
        e.setProjection(parallel ? 'orthographic' : 'perspective');
        if (parallel) e.camera.orthoHeight = far;
        r().setFollowDistance(far);
        r().patchSaved({ seeThrough: share });
        // Longer than the glide.
        await raf(40);
      },
      now: () => ({ set: r().seeThrough, open: e.openingNow(), far: r().followDistance, tall: e.camera.orthoHeight }),
      raf,
      seek: async (t) => (h.useStore.getState().seek(t), raf(20)),
      span: () => [...h.useStore.getState().dataset.timeRange],
      who: () => names[person],
      /** What the engine drew, in the app from its own viewport (the page has a hole there). */
      async view() {
        const f = await e.captureFrame();
        const c = Object.assign(document.createElement('canvas'), { width: f.width, height: f.height });
        c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(f.rgba), f.width, f.height), 0, 0);
        return c.toDataURL('image/png').split(',')[1];
      },
    };
    await globalThis.__see.seek(h.useStore.getState().dataset.timeRange[0] + 5);
    await raf(60);
    return e.live.backend;
  }, [OWN ? opt('who', '') : undefined, opt('mode', 'fixed')]);
  say(APP ? backend !== 'webgl2' && backend !== 'webgpu' : backend === BACKEND, `drawn by ${backend}`);
  // The page went on with the other one: what follows would prove nothing of this.
  if (failed) throw new Error(`no ${NAME} here`);
  // Only the view in the pictures measured.
  const quiet = OWN || APP ? null : await page.addStyleTag({ content: 'body *:not(:has(canvas)):not(canvas){visibility:hidden!important} canvas{visibility:visible!important}' });
  const box = await page.evaluate(() => {
    const all = [...document.querySelectorAll('canvas')].map((c) => c.getBoundingClientRect()).sort((a, b) => b.width * b.height - a.width * a.height);
    return { x: Math.round(all[0].x), y: Math.round(all[0].y), width: Math.round(all[0].width), height: Math.round(all[0].height) };
  });
  const see = (f, ...a) => page.evaluate(([f, a]) => globalThis.__see[f](...a), [f, a]);
  const pic = async (name) => {
    const p = APP ? Buffer.from(await see('view'), 'base64') : await page.screenshot({ clip: box });
    if (name) writeFileSync(join(OUT, `${NAME}-${name}.png`), p);
    return p.toString('base64');
  };
  /**
   * How wide the circle is in which two pictures differ, as a share of the picture's height: twice from the middle,
   * where the person is, to its right side. On the left the walls run toward the camera and smear its dark rim.
   */
  const wide = (a, b) => page.evaluate(async ([a, b]) => {
    const px = async (x) => {
      const i = new Image();
      i.src = `data:image/png;base64,${x}`;
      await i.decode();
      const c = new OffscreenCanvas(i.width, i.height).getContext('2d');
      c.drawImage(i, 0, 0);
      return c.getImageData(0, 0, i.width, i.height);
    };
    const p = await px(a), q = await px(b);
    let hi = -1;
    for (let x = 0; x < p.width; x++) {
      let n = 0;
      for (let y = 0; y < p.height; y++) {
        const i = (y * p.width + x) * 4;
        if (Math.abs(p.data[i] - q.data[i]) + Math.abs(p.data[i + 1] - q.data[i + 1]) + Math.abs(p.data[i + 2] - q.data[i + 2]) > 24) n++;
      }
      // A few pixels a column: no speck of an edge.
      if (n > 3) hi = x;
    }
    return hi < 0 ? 0 : Math.max(0, (2 * (hi + 1) - p.width) / p.height);
  }, [a, b]);

  /** The share of the picture that differs between two. */
  const share = (a, b) => page.evaluate(async ([a, b]) => {
    const px = async (x) => {
      const i = new Image();
      i.src = `data:image/png;base64,${x}`;
      await i.decode();
      const c = new OffscreenCanvas(320, 180).getContext('2d');
      c.drawImage(i, 0, 0, 320, 180);
      return c.getImageData(0, 0, 320, 180).data;
    };
    const p = await px(a), q = await px(b);
    let n = 0;
    for (let i = 0; i < p.length; i += 4) if (Math.abs(p[i] - q[i]) + Math.abs(p[i + 1] - q[i + 1]) + Math.abs(p[i + 2] - q[i + 2]) > 30) n++;
    return n / (p.length / 4);
  }, [a, b]);

  if (OWN) {
    const far = Number(opt('far', 6));
    const [from, to] = await see('span');
    console.log(`  ${await see('who')}, ${from.toFixed(0)} to ${to.toFixed(0)} s`);
    let best = [0, from + 5];
    for (let i = 1; i < 30; i++) {
      await see('seek', from + ((to - from) * i) / 30);
      await see('set', 0, far, false);
      const whole = await pic();
      await see('set', 0.3, far, false);
      const d = await wide(whole, await pic());
      const n = await share(whole, await pic());
      if (d > 0 && n > best[0]) best = [n, from + ((to - from) * i) / 30];
    }
    console.log(`  the most in the way at ${best[1].toFixed(1)} s: ${(best[0] * 100).toFixed(1)} % of the picture changes`);
    await see('seek', best[1]);
    for (const [name, size] of [['off', 0], ['small', 0.12], ['medium', 0.3], ['large', 0.65]]) {
      await see('set', size, far, false);
      await pic(`level-${name}`);
      if (!APP) await page.screenshot({ path: join(OUT, `${NAME}-level-${name}-page.png`) });
    }
    throw null;
  }

  for (const [view, far, parallel] of [['near', 12, false], ['far', 45, false], ['parallel', 25, true]]) {
    await see('set', 0, far, parallel);
    const whole = await pic(`${view}-off`);
    for (const share of [0.12, 0.35, 0.7, null]) {
      await see('set', share, far, parallel);
      const asked = share ?? (await see('now')).open;
      const got = await wide(whole, await pic(`${view}-${share === null ? 'automatic' : Math.round(share * 100)}`));
      say(Math.abs(got - asked) < 0.02 + asked * 0.03, `${view}, ${share === null ? 'automatic, ' : ''}asked for ${(asked * 100).toFixed(0)} % of the picture's height: ${(got * 100).toFixed(1)} %`);
    }
  }

  // Shift and the wheel, by the mouse itself: the size changes and nothing else, and the picture follows.
  await see('set', 0.2, 12, false);
  const before = await see('now');
  const small = await pic();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 3);
  await page.keyboard.down('Shift');
  for (let i = 0; i < 5; i++) await page.mouse.wheel(0, -100);
  await page.keyboard.up('Shift');
  await see('raf', 40);
  const after = await see('now');
  say(Math.abs(after.set - 0.4) < 0.005 && after.far === before.far, `Shift and five notches of the wheel: ${before.set} to ${after.set}, the camera ${before.far} m off before and ${after.far} m after`);
  say((await wide(small, await pic())) > 0.3, 'and the picture shows it');
  await page.mouse.wheel(0, 100);
  await see('raf', 5);
  const plain = await see('now');
  say(plain.set === after.set && plain.far > after.far, `the wheel alone moves the camera: ${after.far} to ${plain.far.toFixed(1)} m`);
  await quiet?.evaluate((x) => x.remove());
  await see('set', 0.12, 12, false);
  await page.screenshot({ path: join(OUT, `${NAME}-page-small.png`) });
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 3);
  await see('set', 0.66, 12, false);
  await page.keyboard.down('Shift');
  await page.mouse.wheel(0, -100);
  await page.keyboard.up('Shift');
  const said = await page.locator('.toast-host').innerText({ timeout: 5000 }).catch(() => '');
  say(/70\s%/.test(said), `the size is said for a moment: ${said}`);
  await see('raf', 40);
  await page.screenshot({ path: join(OUT, `${NAME}-page-large.png`) });
} catch (e) {
  // Null: the pictures of one's own level are all there was to do.
  if (e) say(false, String(e.stack ?? e).slice(0, 600));
} finally {
  await close();
}
console.log(failed ? `${failed} FAILED` : 'all ok');
process.exitCode = failed ? 1 : process.exitCode;
