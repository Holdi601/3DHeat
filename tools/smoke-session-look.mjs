/**
 * The tactical display ("Show as tactical display", the "Ace Combat" view) in a session, over a
 * bad line (FB12-S3): the host turns it on and picks its colour and parts; a member who reaches
 * the session through `tools/net-impair.mjs` (delay, jitter, loss) gets it on, in the same look,
 * keeps its own quality (its GPU's) and its own camera director, and draws it (its frame has the
 * screen pass). Turned off by the host, it goes off for the member too.
 *
 *   node tools/smoke-session-look.mjs [--impair 100,40,0.03]
 *
 * Needs the dev server (APP, default http://127.0.0.1:5318/), the synthetic data
 * (`node tools/demo-data.mjs`) and the server binary (HEAT3D_SERVE_BIN). Software GL: a correctness
 * test. Exit 1 on any failure.
 */
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { impair } from './net-impair.mjs';

const APP = process.env.APP ?? 'http://127.0.0.1:5318/';
const BIN = process.env.HEAT3D_SERVE_BIN ?? ['E:/cargo-targets/3dheat/release/3dheat.exe'].find(existsSync);
if (!BIN) throw new Error('no 3dheat binary: set HEAT3D_SERVE_BIN');
const argv = process.argv.slice(2);
const IMPAIR = (argv.includes('--impair') ? argv[argv.indexOf('--impair') + 1] : '100,40,0.03').split(',').map(Number);
const PORT = Number(process.env.SESSION_PORT ?? 7900 + Math.floor(Math.random() * 90));
const SERVER = `http://127.0.0.1:${PORT}`;
const TOKEN = randomBytes(32).toString('hex');
const PASSWORD = 'look smoke password 1234';

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` - ${detail}` : ''}`);
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const server = spawn(
  BIN,
  ['serve', '--plain-http', '--port', String(PORT), '--test-cost', '--host-token', TOKEN, '--password-env', 'HEAT3D_SMOKE_PW', '--allow-origin', new URL(APP).origin, '--max-per-addr', '16', '--state-dir', mkdtempSync(join(tmpdir(), 'heat3d-look-smoke-')), '--name', 'Look'],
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
const line = await impair({ target: `127.0.0.1:${PORT}`, delay: IMPAIR[0], jitter: IMPAIR[1], loss: IMPAIR[2], seed: 3 });
const MEMBER_SERVER = `http://127.0.0.1:${line.port}`;

const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--renderer-process-limit=2', '--num-raster-threads=2'],
});
const errors = [];
async function open(label, server, hash = '') {
  const ctx = await browser.newContext({ viewport: { width: 640, height: 420 } });
  const page = await ctx.newPage();
  for (const r of ['figure-pack', 'model-pack', 'unit-catalogs']) await ctx.route(`**/__heat3d/${r}*`, (x) => x.fulfill({ status: 204, body: '' }));
  page.on('pageerror', (e) => errors.push(`${label}: ${e.message}`));
  await page.goto(`${APP}?backend=webgl2&session=${encodeURIComponent(server)}${hash}`, { waitUntil: 'commit', timeout: 180_000 });
  await page.waitForFunction(() => !!window.__heat3dSession?.marks && !!window.__3dheat_engine && !!window.__3dheat, null, { timeout: 600_000 });
  return { label, page };
}
const S = (v, fn, arg) => v.page.evaluate(fn, arg);
async function until(v, pred, ms = 15000, arg) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    last = await S(v, pred, arg);
    if (last) return last;
    await wait(100);
  }
  return last;
}
async function loadData(v) {
  await S(v, async () => {
    const { loader } = await window.__3dheat.modules['data/loader']();
    const { autoMap } = await import('/src/data/automap.ts');
    const units = await window.__3dheat.modules['ui/replay/units']();
    const blob = await (await fetch('/tools/.shots/demo/tanks.parquet')).blob();
    const f = new File([blob], 'tanks.parquet');
    const p = await loader.preview(f);
    const mapping = autoMap({ columns: p.columns, rows: p.rows, numeric: p.numeric, logicalTypes: p.logicalTypes, hints: p.hints, constant: p.constant, fileCount: 1 });
    const size = await loader.measure([f]);
    const ds = await loader.ingest([f], mapping, p.columns, f.name, 1, size.rows);
    await units.prepareUnits(ds);
    window.__3dheat.useStore.getState().setDataset(ds);
  });
}
const look = (v) => S(v, async () => (await window.__3dheat.modules['state/replayStore']()).useReplayStore.getState().look);
const setLook = (v, p) => S(v, async (p) => (await window.__3dheat.modules['state/replayStore']()).useReplayStore.getState().setLook(p), p);

try {
  const host = await open('host', SERVER, `#host=${TOKEN}`);
  await until(host, () => window.__heat3dSession.store.getState().state === 'joined');
  const m = await open('member', MEMBER_SERVER);
  await Promise.all([host, m].map(loadData));
  await S(m, ({ url, password }) => window.__heat3dSession.client.join({ url, name: 'Anna', password }), { url: MEMBER_SERVER, password: PASSWORD });
  const id = await until(m, () => window.__heat3dSession.store.getState().me);
  await S(host, (id) => window.__heat3dSession.client.admin('admit', id, { role: 'draw' }), id);
  await until(m, () => window.__heat3dSession.store.getState().state === 'joined');
  // The member takes the host's changes without being asked each time (the default asks).
  await S(m, () => window.__heat3dSession.client.setSync({ on: true, askHost: false }));
  await wait(3000);
  // The match replay, as the host has it.
  await S(host, () => window.__3dheat.useStore.getState().setMode('team'));
  const team = await until(m, () => window.__3dheat.useStore.getState().mode === 'team');
  check('the match replay reaches the member', !!team);
  if (!team && process.env.LOOK_DEBUG)
    for (const v of [host, m])
      console.log(v.label, JSON.stringify(await S(v, () => {
        const st = window.__heat3dSession.store.getState();
        return { state: st.state, role: st.role, me: st.me, sync: st.sync, pending: st.syncPending, mode: window.__3dheat.useStore.getState().mode, members: (st.members ?? []).map((x) => [x.id, x.role]), ev: window.__heat3dSession.client.view.events.slice(-25) };
      })));
  // The member's own choices that must stay its own.
  await setLook(m, { quality: 'low', director: false });
  const t0 = Date.now();
  await setLook(host, { on: true, colour: 'amber', scan: false, quality: 'high', director: true });
  const got = await until(
    m,
    async () => {
      const l = (await window.__3dheat.modules['state/replayStore']()).useReplayStore.getState().look;
      return l.on && l.colour === 'amber' && !l.scan ? l : null;
    },
    15000,
  );
  check("the host's tactical display reaches the member over the bad line", !!got, `${Date.now() - t0} ms, ${JSON.stringify(await look(m))}`);
  const lm = await look(m);
  check("the member keeps its own quality and camera director", lm.quality === 'low' && lm.director === false, JSON.stringify(lm));
  // Drawn: the member's frames carry the screen pass (`FrameParams.post`).
  await S(m, () => {
    const r = window.__3dheat_engine.renderer;
    const render = r.render.bind(r);
    window.__lookPosts = 0;
    r.render = (p) => {
      if (p.post) window.__lookPosts++;
      return render(p);
    };
    window.__3dheat_engine.invalidate(4);
  });
  const posts = await until(m, () => (window.__lookPosts > 0 ? window.__lookPosts : 0), 10000);
  check('the member draws it (its frames have the screen pass)', posts > 0, `${posts} frames`);
  await setLook(host, { on: false });
  const off = await until(m, async () => !(await window.__3dheat.modules['state/replayStore']()).useReplayStore.getState().look.on);
  check('turned off by the host, it goes off for the member', !!off);
} catch (e) {
  check('ran', false, String(e?.stack ?? e));
} finally {
  if (errors.length) console.log(`page errors:\n  ${errors.slice(0, 10).join('\n  ')}`);
  console.log(`line: ${JSON.stringify(line.stats)}`);
  await browser.close();
  await line.close();
  server.kill();
}
const failed = results.filter((r) => !r.ok).length;
console.log(failed ? `FAIL ${failed} of ${results.length}` : `PASS ${results.length}`);
process.exit(failed ? 1 : 0);
