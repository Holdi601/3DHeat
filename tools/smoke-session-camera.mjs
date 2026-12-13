/**
 * Every member's camera is its own, and so is the figures' detail, in a session over a bad line (user test
 * 2026-12-12, S1, S5, M1): a host and two members in real browser pages, the members (and a member joining late)
 * through `net-impair.mjs` (delay, jitter, loss), everyone on the same dozens of matches, through the real session
 * server. Real input only where a person's hand is meant (Playwright's keyboard and mouse on the view).
 *
 * Camera (S5):
 *  - nobody follows the host unless they choose to; "follow me" is asked, never forced, also when sent as "enforce";
 *  - following, EVERY kind of camera input takes the camera back at once: a fly key, a drag, the wheel, a double
 *    click; so do "Free camera" and Esc; a click that only picks does not; the camera is not pulled back after;
 *  - the host following a unit in the replay moves no member's camera; a member who follows the host's camera
 *    follows that unit on its own engine, and its own input frees it from both;
 *  - the host switching modes neither moves nor locks a member's camera; a member following keeps following;
 *  - a connection drop: a follower still follows after it, a member who freed its camera is not taken again;
 *  - a member joining late is asked, not moved.
 * Figure detail (S1, M1):
 *  - each member's figures take their build from its OWN camera (host far away, member close: the member's units
 *    are detailed, the host's not);
 *  - "Figure detail distance" is each member's own (not shared), defaults to 2x, and a member's distance decides
 *    how many of its units are detailed.
 *
 *   node tools/smoke-session-camera.mjs [--data DIR] [--matches N] [--delay MS] [--jitter MS] [--loss P] [--shots DIR]
 *
 * Without `--data`: the demo matches (`node tools/demo-data.mjs`: tools/.shots/demo/mass, made up). Needs the dev
 * server (APP, default http://127.0.0.1:5347/) and the server (tools/serve-bin.mjs: HEAT3D_SERVE_BIN or built here). Headless Chromium, software
 * GL; no window opens. Exits 1 when a check fails. Hold the bench lock around it (`gpu-lock.py`) on a shared PC.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { impair } from './net-impair.mjs';
import { serveBin } from './serve-bin.mjs';

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
};
const APP = process.env.APP ?? 'http://127.0.0.1:5347/';
// The session server built from this checkout (or HEAT3D_SERVE_BIN): tools/serve-bin.mjs.
const BIN = serveBin();
const SHOTS = arg('shots', '');
const DELAY = Number(arg('delay', '100'));
const JITTER = Number(arg('jitter', '50'));
const LOSS = Number(arg('loss', '0.03'));
const PORT = 8090 + Math.floor(Math.random() * 40);
const SERVER = `http://127.0.0.1:${PORT}`;
const PASSWORD = 'a camera smoke password';
const work = mkdtempSync(join(tmpdir(), 'heat3d-camera-'));
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` - ${detail}` : ''}`);
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const dataDir = resolve(arg('data', 'tools/.shots/demo/mass'));
if (!existsSync(dataDir)) throw new Error(`no data at ${dataDir}: run node tools/demo-data.mjs`);
const files = readdirSync(dataDir)
  .filter((f) => f.endsWith('.3dheat'))
  .sort()
  .slice(0, Number(arg('matches', '40')))
  .map((f) => join(dataDir, f));
console.log(`${files.length} matches, ${(files.reduce((n, f) => n + statSync(f).size, 0) / 2 ** 20).toFixed(1)} MiB; line ${DELAY} ms +-${JITTER}, ${LOSS * 100} % loss`);

const line = await impair({ target: PORT, delay: DELAY, jitter: JITTER, loss: LOSS, burst: 0.02 });
const REMOTE = `http://127.0.0.1:${line.port}`;
const server = spawn(
  BIN,
  ['serve', '--plain-http', '--port', String(PORT), '--test-cost', '--password-env', 'HEAT3D_SMOKE_PW', '--allow-origin', new URL(APP).origin, '--state-dir', join(work, 'state'), '--name', 'Camera smoke', '--max-per-addr', '16', '--no-update-check'],
  { env: { ...process.env, HEAT3D_SMOKE_PW: PASSWORD }, stdio: ['ignore', 'pipe', 'pipe'] },
);
server.stderr.on('data', () => {});
for (let i = 0; i < 100; i++) {
  try {
    if ((await fetch(`${SERVER}/session.json`)).ok) break;
  } catch {
    /* not up yet */
  }
  await wait(100);
}

const browsers = [];
const errors = [];
async function open(label, serverUrl) {
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--renderer-process-limit=2', '--num-raster-threads=2', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'] });
  browsers.push(browser);
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  for (const r of ['figure-pack', 'model-pack', 'unit-catalogs']) await ctx.route(`**/__heat3d/${r}*`, (x) => x.fulfill({ status: 204, body: '' }));
  page.on('pageerror', (e) => errors.push(`${label}: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && !/WebSocket|Failed to load resource|favicon|net::ERR/.test(m.text()) && errors.push(`${label}: ${m.text()}`));
  await page.goto(`${APP}?backend=webgl2&session=${encodeURIComponent(serverUrl)}#join`, { waitUntil: 'commit', timeout: 180_000 });
  await page.waitForFunction(() => !!window.__heat3dSession?.client?.engine && !!window.__heat3dSession?.viewer && !!window.__3dheat, null, { timeout: 600_000 });
  return { label, page };
}
const S = (v, fn, a) => v.page.evaluate(fn, a);
const until = async (v, fn, a, ms = 15_000) => {
  try {
    await v.page.waitForFunction(fn, a, { timeout: ms, polling: 100 });
    return true;
  } catch {
    return false;
  }
};
const shot = async (v, name) => SHOTS && (await v.page.screenshot({ path: join(SHOTS, `${name}.png`), timeout: 15_000 }).catch(() => undefined));
const ss = (v) => S(v, () => JSON.parse(JSON.stringify(window.__heat3dSession.store.getState(), (k, x) => (typeof x === 'function' ? undefined : x))));
const pos = (v) => S(v, () => window.__heat3dSession.client.engine.cameraPose().position);
const far = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const setPose = (v, p, f) => S(v, ({ p, f }) => window.__heat3dSession.client.engine.setCameraPose(p, f), { p, f });
const following = (v) => S(v, () => window.__heat3dSession.store.getState().followPeer);

async function load(v) {
  v.page.on('filechooser', (fc) => void fc.setFiles(files).catch(() => undefined));
  await v.page.getByRole('button', { name: /^Open files/ }).first().click();
  const go = v.page.locator('[data-testid=load-card-go], .sidebar button.primary:text-matches("^Load")').first();
  await go.waitFor({ timeout: 300_000 });
  await v.page.waitForFunction(() => !document.querySelector('[data-testid=load-card-go]')?.disabled, null, { timeout: 300_000 }).catch(() => undefined);
  await go.click();
  await until(v, () => !!window.__heat3dSession.viewer.getState().dataset && !window.__heat3dSession.viewer.getState().load.active, null, 600_000);
  return S(v, () => window.__heat3dSession.viewer.getState().dataset?.sessionLabels.length ?? 0);
}

async function joinAs(v, name, host) {
  await v.page.fill('.session-join input[autocomplete="nickname"]', name);
  await v.page.fill('.session-join input[type="password"]', PASSWORD);
  await v.page.locator('.session-join button[type="submit"]').click();
  await until(host, () => window.__heat3dSession.store.getState().waiting.length >= 1);
  const id = await S(host, () => window.__heat3dSession.store.getState().waiting[0].id);
  await S(host, (id) => window.__heat3dSession.client.admin('admit', id, { role: 'elevated' }), id);
  const ok = await until(v, () => window.__heat3dSession.store.getState().state === 'joined');
  v.me = (await ss(v)).me;
  return ok;
}

/** The middle of the view, where the hand acts. */
async function middle(v) {
  const box = await v.page.locator('canvas').first().boundingBox();
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** Follows the host's camera (as "Follow" in the member row does) and waits until its camera is there. */
async function followHost(v, host, at) {
  await S(v, (id) => window.__heat3dSession.client.followMember(id), host.me);
  return until(v, (at) => {
    const p = window.__heat3dSession.client.engine.cameraPose().position;
    return window.__heat3dSession.store.getState().followPeer !== null && Math.hypot(p.x - at.x, p.y - at.y, p.z - at.z) < 3;
  }, at, 10_000);
}

/**
 * Seeks the shared playback (the timeline's seek: the play slice's clock sends it to everyone). The timeline plays
 * at its playhead first: loaded, it shows the whole time ("all"), and then no unit is live to follow or look at.
 */
const seek = (v, t) =>
  S(v, (t) => {
    const s = window.__heat3dSession.viewer.getState();
    if (s.timeline.mode !== 'play') s.patchTimeline({ mode: 'play' });
    window.__heat3dSession.client.slices().find((x) => x.key === 'play').clock.seek(t);
  }, t);

/**
 * A unit there now in this viewer's replay, followed by it: `{ person, x, y, z, eye, forward }` (where it is, and where
 * the follow camera put this viewer's camera), or null. The engine's `liveTracks` hold every unit on the CPU path and
 * only the units in question (the followed one) on the GPU tracks path; a follow that moves the camera counts too.
 */
async function pickUnit(v) {
  const n = await S(v, () => window.__heat3dSession.viewer.getState().dataset?.personLabels.length ?? 0);
  const first = await S(v, () => window.__heat3dSession.client.engine.liveTracks[0]?.person ?? null);
  const order = [...(first !== null ? [first] : []), ...Array.from({ length: Math.min(n, 40) }, (_, i) => i).filter((p) => p !== first)];
  for (const p of order) {
    const before = await pos(v);
    await S(v, (p) => window.__heat3dSession.replay.getState().toggleFollow(p, null), p);
    const on = await until(v, (p) => window.__heat3dSession.client.engine.liveTracks.some((t) => t.person === p), p, 2500);
    await wait(1500);
    const cam = await S(v, () => window.__heat3dSession.client.engine.cameraPose());
    const t = await S(v, (p) => window.__heat3dSession.client.engine.liveTracks.find((t) => t.person === p) ?? null, p);
    if (on || far(cam.position, before) > 1) {
      const d = await S(v, () => window.__heat3dSession.replay.getState().followDistance);
      const at = t ?? { x: cam.position.x + cam.forward.x * d, y: cam.position.y + cam.forward.y * d, z: cam.position.z + cam.forward.z * d };
      return { person: p, x: at.x, y: at.y, z: at.z, eye: cam.position, forward: cam.forward };
    }
    await S(v, () => window.__heat3dSession.replay.getState().stopFollow());
  }
  return null;
}

/** The camera inputs a person makes, by hand on the view. */
const INPUTS = {
  'a fly key (W held)': async (v) => {
    await S(v, () => document.querySelector('canvas')?.focus());
    await v.page.keyboard.down('KeyW');
    await wait(350);
    await v.page.keyboard.up('KeyW');
  },
  'a drag that turns the camera': async (v) => {
    const m = await middle(v);
    await v.page.mouse.move(m.x, m.y);
    await v.page.mouse.down({ button: 'right' });
    for (let i = 1; i <= 8; i++) await v.page.mouse.move(m.x + i * 12, m.y + i * 4);
    await v.page.mouse.up({ button: 'right' });
  },
  'the wheel': async (v) => {
    const m = await middle(v);
    await v.page.mouse.move(m.x, m.y);
    for (let i = 0; i < 3; i++) {
      await v.page.mouse.wheel(0, -240);
      await wait(50);
    }
  },
  'a double click': async (v) => {
    const m = await middle(v);
    await v.page.mouse.dblclick(m.x, m.y);
  },
  'Esc': async (v) => {
    await S(v, () => document.querySelector('canvas')?.focus());
    await v.page.keyboard.press('Escape');
  },
  '"Free camera"': async (v) => {
    await v.page.getByTestId('free-camera').click();
  },
};

/** The detailed units in a viewer's picture now (CPU-placed figures: their held level 0), and the GPU tracks' threshold. */
const detail = (v) =>
  S(v, () => {
    const e = window.__heat3dSession.client.engine;
    const held = e.figureReplay?.detailHeld;
    let full = 0;
    let all = 0;
    if (held) for (const lv of held.values()) {
      all++;
      if ((lv & 3) === 0) full++;
    }
    return { full, all, gpuFullPx: e.gpuTracksParams?.fullPx ?? null, distance: window.__heat3dSession.detailDistance.getState().distance };
  });

try {
  const host = await open('host', SERVER);
  const a = await open('member A', REMOTE);
  const b = await open('member B', REMOTE);
  const counts = [];
  for (const v of [host, a, b]) counts.push(await load(v));
  check(`everyone has the same ${files.length} matches`, counts.every((n) => n === counts[0] && n >= Math.min(files.length, 2)), JSON.stringify(counts));
  await host.page.fill('.session-join input[autocomplete="nickname"]', 'Hosty');
  await host.page.getByTestId('session-host-here').click();
  check('the host is in', await until(host, () => window.__heat3dSession.store.getState().role === 'host'));
  host.me = (await ss(host)).me;
  check('member A is in (over the bad line)', await joinAs(a, 'Anna', host));
  check('member B is in (over the bad line)', await joinAs(b, 'Ben', host));
  await wait(4000);

  // ------------------------------------------------ nobody follows unless they choose; "follow me" is a request
  {
    const before = await Promise.all([a, b].map(pos));
    await setPose(host, { x: 333, y: 120, z: -211 }, { x: 0, y: -0.5, z: -1 });
    await wait(2500);
    const after = await Promise.all([a, b].map(pos));
    check('members keep their own camera by default', after.every((p, i) => far(p, before[i]) < 1), JSON.stringify(after));
    // "Follow me", also as the "enforce" an older viewer sends: asked, never forced.
    await S(host, () => window.__heat3dSession.client.send({ case: 'follow', value: { mode: 2, leader: 0 } }));
    const asked = await until(b, () => window.__heat3dSession.store.getState().followAsk !== null, null, 8000);
    await wait(1500);
    check('"follow me" (even sent as "enforce") is asked, nobody is moved', asked && (await following(b)) === null && far(await pos(b), before[1]) < 1, JSON.stringify({ asked, peer: await following(b) }));
    await b.page.getByRole('button', { name: 'No thanks' }).click().catch(() => undefined);
    await S(host, () => window.__heat3dSession.client.setFollow('off'));
  }

  // ------------------------------------------------ every kind of camera input frees the camera
  {
    const hostAt = { x: 333, y: 120, z: -211 };
    // A click that only picks does not take the camera.
    if (await followHost(a, host, hostAt)) {
      const m = await middle(a);
      await a.page.mouse.click(m.x + 40, m.y + 30);
      await wait(1200);
      check('a click that only picks keeps following', (await following(a)) === host.me);
    } else check('member A follows the host when it chooses to', false);
    for (const [what, act] of Object.entries(INPUTS)) {
      const on = await followHost(a, host, hostAt);
      if (!on) {
        check(`following again before ${what}`, false, JSON.stringify(await pos(a)));
        continue;
      }
      if (what === '"Free camera"') await shot(a, 'follow-bar');
      const t0 = Date.now();
      await act(a);
      const freed = await until(a, () => window.__heat3dSession.store.getState().followPeer === null, null, 3000);
      const ms = Date.now() - t0;
      // The host moves on: a freed camera is not pulled after it.
      await setPose(host, { x: hostAt.x + 40, y: hostAt.y, z: hostAt.z + 40 }, { x: 0, y: -0.5, z: -1 });
      await wait(2000);
      const p = await pos(a);
      await setPose(host, hostAt, { x: 0, y: -0.5, z: -1 });
      check(`${what} frees the camera at once, and it stays free`, freed && far(p, { x: hostAt.x + 40, y: hostAt.y, z: hostAt.z + 40 }) > 3 && (await following(a)) === null, JSON.stringify({ freed, ms, p, peer: await following(a), src: (await ss(a)).followSource }));
    }
    // Full sync's camera: freed by a hand on the view, and not taken again by the next tick.
    await S(a, () => window.__heat3dSession.client.setSync({ camera: true }));
    await until(a, () => window.__heat3dSession.store.getState().followPeer !== null, null, 5000);
    await INPUTS['the wheel'](a);
    await wait(2500);
    const s = await ss(a);
    check('"Move my camera with the host\'s": the hand frees it and it stays off', s.followPeer === null && !s.sync.camera, JSON.stringify({ peer: s.followPeer, camera: s.sync.camera }));
  }

  // ------------------------------------------------ the replay: the host's unit follow moves nobody's camera
  {
    await S(host, () => window.__heat3dSession.viewer.getState().setMode('team'));
    const team = await Promise.all([a, b].map((v) => until(v, () => window.__heat3dSession.viewer.getState().mode === 'team', null, 10_000)));
    check('the host switches to the replay: members switch with it (view sync)', team.every(Boolean));
    await wait(3000);
    await setPose(b, { x: -120, y: 300, z: 90 }, { x: 0.3, y: -0.8, z: -0.4 });
    await wait(500);
    const bBefore = await pos(b);
    // Member A follows the host's camera; then the host follows a unit.
    await followHost(a, host, await pos(host));
    // Mid-match, where the units are.
    await seek(host, 7);
    await wait(2000);
    const person = (await pickUnit(host))?.person ?? null;
    const unit = await S(host, () => window.__heat3dSession.replay.getState().followUnit);
    const aTook = await until(a, (u) => window.__heat3dSession.replay.getState().follow !== null && (u === null || window.__heat3dSession.replay.getState().followUnit === u), unit, 10_000);
    await wait(2000);
    const bAfter = await pos(b);
    const bReplay = await S(b, () => window.__heat3dSession.replay.getState().follow);
    check("the host following a unit moves no member's camera that does not follow the host", bReplay === null && far(bAfter, bBefore) < 1 && (await following(b)) === null, JSON.stringify({ bReplay, bAfter }));
    check("a member following the host's camera follows the same unit, on its own engine", aTook && person !== null, JSON.stringify({
      person,
      unit,
      host: await S(host, () => window.__heat3dSession.replay.getState().follow),
      a: await S(a, () => ({ f: window.__heat3dSession.replay.getState().follow, u: window.__heat3dSession.replay.getState().followUnit, peer: window.__heat3dSession.store.getState().followPeer, heard: [...window.__heat3dSession.followLive.getState().follows.entries()], mode: window.__heat3dSession.viewer.getState().mode })),
    }));
    await shot(a, 'replay-follow-member');
    // Its hand frees it from both: the host's camera and the unit.
    await INPUTS['a fly key (W held)'](a);
    const freed = await until(a, () => window.__heat3dSession.store.getState().followPeer === null && window.__heat3dSession.replay.getState().follow === null, null, 3000);
    check("a fly key frees a follower of the host's unit follow (camera and unit both let go)", freed, JSON.stringify(await S(a, () => ({ peer: window.__heat3dSession.store.getState().followPeer, f: window.__heat3dSession.replay.getState().follow }))));
    await S(host, () => window.__heat3dSession.replay.getState().stopFollow());
  }

  // ------------------------------------------------ the host switching modes neither moves nor locks a camera
  {
    await setPose(host, { x: 50, y: 200, z: 50 }, { x: 0, y: -1, z: 0.01 });
    await followHost(a, host, { x: 50, y: 200, z: 50 });
    await setPose(b, { x: -80, y: 150, z: 20 }, { x: 0.2, y: -0.7, z: -0.5 });
    await wait(500);
    const bAt = await pos(b);
    for (const m of ['heat-simple', 'team', 'heat-lines', 'heat-simple']) {
      await S(host, (m) => window.__heat3dSession.viewer.getState().setMode(m), m);
      await wait(1500);
    }
    check('the host switching modes: a follower still follows', (await following(a)) === host.me);
    check("the host switching modes: a member's own camera stays where it is", far(await pos(b), bAt) < 1, JSON.stringify(await pos(b)));
    await INPUTS['the wheel'](a);
    check('...and the follower still frees its camera with its hand', await until(a, () => window.__heat3dSession.store.getState().followPeer === null, null, 3000));
  }

  // ------------------------------------------------ connection drops: no follow taken again, none lost
  {
    await S(host, () => window.__heat3dSession.client.setFollow('follow', 0));
    await until(a, () => window.__heat3dSession.store.getState().followAsk !== null, null, 8000);
    await a.page.getByRole('button', { name: 'Follow', exact: true }).first().click().catch(() => undefined);
    await until(b, () => window.__heat3dSession.store.getState().followAsk !== null, null, 8000);
    await b.page.getByRole('button', { name: 'Follow', exact: true }).first().click().catch(() => undefined);
    await until(b, () => window.__heat3dSession.store.getState().followPeer !== null, null, 8000);
    // B takes its camera back by hand; A keeps following.
    await INPUTS['a drag that turns the camera'](b);
    await until(b, () => window.__heat3dSession.store.getState().followPeer === null, null, 3000);
    for (const v of [a, b]) await S(v, () => window.__heat3dSession.client.ws?.close());
    const back = await Promise.all([a, b].map((v) => until(v, () => window.__heat3dSession.store.getState().state === 'joined', null, 30_000)));
    await wait(4000);
    const [sa, sb] = await Promise.all([a, b].map(ss));
    check('after a connection drop both are back in', back.every(Boolean));
    check('a follower still follows after the drop', sa.followPeer === host.me, JSON.stringify({ peer: sa.followPeer }));
    check('a member who freed its camera is neither taken again nor asked again after the drop', sb.followPeer === null && sb.followAsk === null, JSON.stringify({ peer: sb.followPeer, ask: sb.followAsk }));
    await S(a, () => window.__heat3dSession.client.freeCamera());
  }

  // ------------------------------------------------ a member joining late is asked, not moved
  {
    await S(host, (p) => window.__heat3dSession.replay.getState().toggleFollow(p, null), await S(host, () => window.__heat3dSession.client.engine.liveTracks[0]?.person ?? null));
    await S(host, () => window.__heat3dSession.viewer.getState().setMode('team'));
    const c = await open('member C (late)', REMOTE);
    await load(c);
    const cBefore = await pos(c);
    check('member C joins late', await joinAs(c, 'Cleo', host));
    await wait(5000);
    const sc = await ss(c);
    check('joining late: "follow me" is asked, its camera is not moved, no unit followed', sc.followPeer === null && sc.followAsk !== null && (await S(c, () => window.__heat3dSession.replay.getState().follow)) === null, JSON.stringify({ peer: sc.followPeer, ask: sc.followAsk }));
    console.log(`  late joiner's camera moved ${far(await pos(c), cBefore).toFixed(2)} (framing its own data on joining is its own)`);
    await S(host, () => window.__heat3dSession.client.setFollow('off'));
    await S(host, () => window.__heat3dSession.replay.getState().stopFollow());
  }

  // ------------------------------------------------ figure detail: each member's own camera, each member's own distance
  {
    for (const v of [host, a, b]) await S(v, () => window.__heat3dSession.viewer.getState().setMode('team'));
    // "Model detail: High": the thresholds are the setting's whatever the frame time (software GL's frames are slow,
    // and the governors would hold the detail back: tested by the unit tests, not here).
    // Figures at true size (no smallest size on screen): grown to it, every unit is at least that long and so in its
    // full build wherever the camera is - the build would then not tell whose camera it came from.
    await S(host, () => window.__heat3dSession.viewer.getState().patchTeam({ modelDetail: 'high', figurePixels: 0 }));
    for (const v of [a, b]) await S(v, () => window.__heat3dSession.viewer.getState().team.figurePixels === 0 || window.__heat3dSession.viewer.getState().patchTeam({ figurePixels: 0 }));
    await wait(2500);
    check('the figure detail distance is 2x by default', (await detail(b)).distance === 2);
    // Member B sets its own; nobody else gets it.
    await S(b, () => window.__heat3dSession.detailDistance.getState().set(4));
    await wait(3000);
    check("a member's detail distance stays its own (not shared)", (await detail(host)).distance === 2 && (await detail(a)).distance === 2 && (await detail(b)).distance === 4);
    // The host far away, member B near the units: B's figures detailed by B's camera, not the host's.
    await seek(host, 7);
    await wait(2000);
    const unit = await pickUnit(b);
    await S(b, () => window.__heat3dSession.replay.getState().stopFollow());
    if (unit) {
      await setPose(host, { x: unit.x + 20000, y: unit.y + 20000, z: unit.z + 20000 }, { x: -1, y: -1, z: -1 });
      await setPose(b, { x: unit.x + 25, y: unit.y + 12, z: unit.z + 25 }, { x: -1, y: -0.45, z: -1 });
      await S(host, () => window.__heat3dSession.viewer.getState().setPlaying(false));
      await wait(3000);
      const [dh, db] = await Promise.all([detail(host), detail(b)]);
      const gpu = db.gpuFullPx !== null;
      check("member B's figures take their detail from B's own camera, not the host's", gpu ? db.gpuFullPx <= 40 / 4 + 1e-6 : db.full > 0 && db.full > dh.full, JSON.stringify({ host: dh, b: db }));
      // B's own distance decides how many of its units are detailed (from where B looks).
      await setPose(b, { x: unit.x + 160, y: unit.y + 80, z: unit.z + 160 }, { x: -1, y: -0.45, z: -1 });
      await S(b, () => window.__heat3dSession.detailDistance.getState().set(0.5));
      await wait(2500);
      const lo = await detail(b);
      await S(b, () => window.__heat3dSession.detailDistance.getState().set(4));
      await wait(2500);
      const hi = await detail(b);
      check("a member's own detail distance decides its units' detail (4x: more detailed than 0.5x from the same place)", gpu ? hi.gpuFullPx < lo.gpuFullPx : hi.full > lo.full, JSON.stringify({ lo, hi }));
      await shot(b, 'detail-own-camera');
    } else check('units to look at', false);
  }

  check('no page errors', errors.length === 0, errors.slice(0, 5).join(' | '));
  const tr = await Promise.all([a, b].map((v) => S(v, () => window.__heat3dSession.client.view.resyncs?.length ?? 0)));
  console.log(`  resyncs on the members: ${tr.join(', ')}; line: ${JSON.stringify(line.stats ?? {})}`);
} catch (e) {
  check('the run finished', false, e instanceof Error ? e.stack : String(e));
} finally {
  for (const b of browsers) await b.close().catch(() => undefined);
  server.kill();
  await line.close();
  await wait(500);
  rmSync(work, { recursive: true, force: true });
}
const failed = results.filter((r) => !r.ok);
console.log(`${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
