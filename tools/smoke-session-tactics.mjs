/**
 * The tactics board's playback in a session (user test 2026-12-12, T1-T9):
 * two real browsers on a local `3dheat serve`, the member over an impaired
 * line (tools/net-impair.mjs: delay, jitter, loss, a line that drops).
 *
 *  - the host builds a plan as a user does: a tank driving round a corner
 *    with its turret held on a point, a soldier squad, a jet at a height, a
 *    soldier shooting along an attack arrow, a third side;
 *  - the member gets the same plan (aims, squads, heights, sides);
 *  - both pages compute the same poses (turns, aims, bank) and the same
 *    shots at fixed moments;
 *  - the host plays the board: both show the same moment of the one synced
 *    clock, also after the line dropped for a while.
 *
 *   node tools/smoke-session-tactics.mjs [--impair 150,60,0.03]
 *
 * Needs the dev server (APP, default http://127.0.0.1:5291/) and the server
 * binary (HEAT3D_SERVE_BIN). Software GL: a correctness test.
 */
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { impair } from './net-impair.mjs';

const APP = process.env.APP ?? 'http://127.0.0.1:5291/';
const BIN = process.env.HEAT3D_SERVE_BIN ?? ['H:/3DHeat-app/current/3dheat.exe', 'E:/cargo-targets/3dheat/release/3dheat.exe'].find(existsSync);
if (!BIN) throw new Error('no 3dheat binary: set HEAT3D_SERVE_BIN');
const arg = (name, dflt) => (process.argv.includes(`--${name}`) ? process.argv[process.argv.indexOf(`--${name}`) + 1] : dflt);
const [DELAY, JITTER, LOSS] = arg('impair', '150,60,0.03').split(',').map(Number);
const PORT = Number(process.env.SESSION_PORT ?? 7700 + Math.floor(Math.random() * 90));
const SERVER = `http://127.0.0.1:${PORT}`;
const TOKEN = randomBytes(32).toString('hex');
const PASSWORD = 'tactics smoke password 1234';

let failed = 0;
const check = (name, ok, detail = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` - ${detail}` : ''}`);
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const server = spawn(
  BIN,
  ['serve', '--plain-http', '--port', String(PORT), '--test-cost', '--host-token', TOKEN, '--password-env', 'HEAT3D_SMOKE_PW', '--allow-origin', new URL(APP).origin, '--max-per-addr', '16', '--state-dir', mkdtempSync(join(tmpdir(), 'heat3d-tactics-smoke-')), '--name', 'Tactics'],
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
const proxy = await impair({ target: `127.0.0.1:${PORT}`, delay: DELAY, jitter: JITTER, loss: LOSS, seed: 11 });
const MEMBER_SERVER = `http://127.0.0.1:${proxy.port}`;

const browsers = [];
const errors = [];
async function open(label, url, hash = '') {
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--renderer-process-limit=2', '--num-raster-threads=2'] });
  browsers.push(browser);
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 800 } });
  const page = await ctx.newPage();
  for (const r of ['figure-pack', 'model-pack', 'unit-catalogs']) await ctx.route(`**/__heat3d/${r}*`, (x) => x.fulfill({ status: 204, body: '' }));
  page.on('pageerror', (e) => errors.push(`${label}: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/WebSocket connection to .* failed|Failed to load resource|ERR_CONNECTION|net::/.test(m.text())) errors.push(`${label}: ${m.text()}`);
  });
  await page.goto(`${APP}?backend=webgl2&session=${encodeURIComponent(url)}${hash}`, { waitUntil: 'commit', timeout: 180_000 });
  await page.waitForFunction(() => !!window.__heat3dSession && !!window.__3dheat_engine && !!window.__3dheat, null, { timeout: 600_000 });
  return { label, page };
}
const S = (v, fn, arg) => v.page.evaluate(fn, arg);
async function until(v, pred, arg, ms = 30_000) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    last = await S(v, pred, arg);
    if (last) return last;
    await wait(200);
  }
  return last;
}

/** What playback is computed from: the plan without what differs per page (nothing should). */
const planOf = (v) => S(v, () => JSON.stringify(window.__heat3dSession.plan.getState().plan));

/** Poses and shots at fixed moments of the first step, as text. */
const playback = (v) =>
  S(v, async () => {
    const P = await window.__3dheat.modules['tactics/plan']();
    const F = await window.__3dheat.modules['tactics/fire']();
    const plan = window.__heat3dSession.plan.getState().plan;
    const dur = (await import('/src/tactics/timing.ts')).stepDuration(plan, 0);
    const out = [];
    for (const u of [0.02, 0.17, 0.33, 0.5, 0.71, 0.9, 0.99]) {
      const poses = P.posesAt(plan, 0, u);
      const round = (x) => (typeof x === 'number' ? Math.round(x * 1e4) / 1e4 : x);
      out.push([u, [...poses].map(([id, p]) => [id, Object.fromEntries(Object.entries(p).map(([k, x]) => [k, round(x)]))]), F.fireEffects(plan, 0, u * dur, poses).length]);
    }
    return JSON.stringify(out);
  });

/** The board's playhead on each frame for `ms`, against this machine's wall clock. */
const clockRun = (v, ms) =>
  S(
    v,
    (ms) =>
      new Promise((done) => {
        const e = window.__3dheat_engine;
        const out = [];
        const end = performance.now() + ms;
        const tick = () => {
          const now = performance.now();
          const t = e.boardSessionClock?.() ?? null;
          if (t !== null) out.push([performance.timeOrigin + now, t]);
          if (now < end) requestAnimationFrame(tick);
          else done(out);
        };
        requestAnimationFrame(tick);
      }),
    ms,
  );
/** How far apart two playheads are (ms of plan time), at the same wall moments. */
function apart(a, b) {
  const d = [];
  for (const [w, t] of a) {
    const i = b.findIndex(([x]) => x >= w);
    if (i < 1) continue;
    const [w0, t0] = b[i - 1];
    const [w1, t1] = b[i];
    const tb = t0 + ((t1 - t0) * (w - w0)) / Math.max(1e-6, w1 - w0);
    d.push(Math.abs(t - tb) * 1000);
  }
  d.sort((x, y) => x - y);
  return { n: d.length, p50: Math.round(d[Math.floor(d.length / 2)] ?? NaN), max: Math.round(d.at(-1) ?? NaN) };
}

try {
  const host = await open('host', SERVER, `#host=${TOKEN}`);
  await until(host, () => window.__heat3dSession.store.getState().state === 'joined');
  const member = await open('member', MEMBER_SERVER);
  await S(member, ({ url, password }) => window.__heat3dSession.client.join({ url, name: 'Member', password }), { url: MEMBER_SERVER, password: PASSWORD });
  const id = await until(member, () => window.__heat3dSession.store.getState().me);
  await S(host, ({ id }) => window.__heat3dSession.client.admin('admit', id, { role: 'draw' }), { id });
  check('the member joined over the impaired line', !!(await until(member, () => window.__heat3dSession.store.getState().state === 'joined')));
  for (const v of [host, member]) await v.page.getByRole('tab', { name: /^Tactics/ }).click();

  // ------------------------------------------------------------ the host builds a plan
  const built = await S(host, () => {
    const s = () => window.__heat3dSession.plan.getState();
    const at = (x, z, y = 0) => ({ x, y, z });
    s().setGame('battlefield');
    const place = (kind, x, z) => {
      s().setKind(kind);
      s().click(at(x, z), null);
      return s().selected;
    };
    const route = (f, ...pts) => {
      s().setTool('waypoints');
      s().click(at(0, 0), f);
      for (const [x, z] of pts) s().click(at(x, z), null);
      s().finish();
      s().setTool('select');
    };
    const tank = place('mbt', 0, 0);
    route(tank, [80, 0], [80, 80], [0, 90]);
    s().select(tank);
    s().startAim('turret');
    s().click(at(-150, -200), null);
    s().startAim(null);
    s().setSquadPick('bf-squad');
    s().click(at(-40, 30), null);
    s().setSquadPick(null);
    const shooter = place('soldier', 20, 40);
    s().setArrowStyle('attack');
    s().setTool('waypoints');
    s().click(at(20, 40), shooter);
    s().click(at(60, 90), null);
    s().finish();
    s().setAirHeight(500);
    const jet = place('f-16c', -300, -300);
    route(jet, [300, -300], [300, 300]);
    s().setAirHeight(null);
    const third = s().addTeam();
    s().setStepSeconds?.(0, 20);
    const p = s().plan;
    return {
      figures: p.figures.length,
      squads: p.teams.filter((t) => t.parent).length,
      sides: p.teams.filter((t) => !t.parent).length,
      aims: (p.figures.find((f) => f.id === tank)?.aims ?? []).length,
      jetY: p.figures.find((f) => f.id === jet)?.keys?.[0]?.y,
      third: !!third,
    };
  });
  check('the host built the plan: tank, squad, shooter, jet, third side', built.figures >= 7 && built.squads >= 1 && built.sides >= 3 && built.aims >= 1 && built.jetY >= 400, JSON.stringify(built));
  const want = await planOf(host);
  const t0 = Date.now();
  const got = await until(member, (w) => JSON.stringify(window.__heat3dSession.plan.getState().plan) === w, want, 40_000);
  check('the member gets the same plan: aims, squads, heights, sides', !!got, `${Date.now() - t0} ms`);
  const [hp, mp] = await Promise.all([host, member].map(playback));
  check('both compute the same turns, aims, bank and shots at fixed moments', hp === mp && hp.length > 100, hp === mp ? '' : `${hp.slice(0, 200)} | ${mp.slice(0, 200)}`);

  // ------------------------------------------------------------ the host plays the board: one clock
  await S(host, () => window.__heat3dSession.plan.getState().play(true));
  check('the play reaches the member', !!(await until(member, () => window.__heat3dSession.plan.getState().playing)));
  await wait(1500);
  let [a, b] = await Promise.all([host, member].map((v) => clockRun(v, 2500)));
  let gap = apart(a, b);
  check('playing, both show the same moment of the board (within 30 ms)', gap.n > 20 && gap.max <= 30, JSON.stringify(gap));
  proxy.drop(2500);
  await wait(4000);
  [a, b] = await Promise.all([host, member].map((v) => clockRun(v, 2500)));
  gap = apart(a, b);
  check('after the line dropped, still the same moment (within 30 ms)', gap.n > 20 && gap.max <= 30, JSON.stringify(gap));
  await S(host, () => window.__heat3dSession.plan.getState().play(false));
  check('the stop reaches the member', !!(await until(member, () => !window.__heat3dSession.plan.getState().playing)));
  console.log(`impaired line (${DELAY}±${JITTER} ms, loss ${LOSS}): ${JSON.stringify(proxy.stats)}`);
  check('no page errors', !errors.length, errors.slice(0, 4).join(' | '));
} finally {
  for (const x of browsers) await x.close().catch(() => {});
  await proxy.close();
  server.kill();
}
process.exit(failed ? 1 : 0);
