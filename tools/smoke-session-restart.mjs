/**
 * A session server that dies and comes back (the user's app crashed or was closed and opened): `3dheat serve
 * --keep-session FILE` with a host and two members, one far away (tools/net-impair.mjs: delay, jitter and loss
 * on the line), one the host kicks. Then the server process is killed, the members must say they are
 * reconnecting (with the try), the server is started again with the same keep file, and:
 *   - the host and the far member are back by themselves, the same member id and role, no new invite, no
 *     waiting room;
 *   - the kicked member is not let back in (the host sees no such member);
 *   - the member's own line dropping for a few seconds (no restart) brings it back by itself too.
 *
 *   node tools/smoke-session-restart.mjs
 *
 * Needs the dev server (APP, default http://127.0.0.1:5275/) and the server binary (HEAT3D_SERVE_BIN, default the
 * build of this checkout: tools/serve-bin.mjs). Software GL; a correctness test.
 */
import { spawn, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from './browser-guard.mjs';
import { impair } from './net-impair.mjs';
import { serveBin } from './serve-bin.mjs';

const APP = process.env.APP ?? 'http://127.0.0.1:5275/';
const BIN = serveBin();
const PORT = Number(process.env.SESSION_PORT ?? 7900 + Math.floor(Math.random() * 90));
const SERVER = `http://127.0.0.1:${PORT}`;
const TOKEN = randomBytes(32).toString('hex');
const PASSWORD = 'smoke test password 1234';
const dir = mkdtempSync(join(tmpdir(), 'heat3d-session-restart-'));
const KEEP = join(dir, 'session-keep.json');

let failed = 0;
const check = (name, ok, detail = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` - ${detail}` : ''}`);
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

let server = null;
async function startServer() {
  server = spawn(
    BIN,
    ['serve', '--plain-http', '--port', String(PORT), '--test-cost', '--host-token', TOKEN, '--password-env', 'HEAT3D_SMOKE_PW', '--allow-origin', new URL(APP).origin, '--max-per-addr', '64', '--state-dir', join(dir, 'state'), '--name', 'Restart', '--keep-session', KEEP],
    { env: { ...process.env, HEAT3D_SMOKE_PW: PASSWORD }, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  server.stderr.on('data', (d) => process.stderr.write(`[server] ${d}`));
  for (let i = 0; i < 200; i++) {
    try {
      if ((await fetch(`${SERVER}/session.json`)).ok) return;
    } catch {
      /* not up yet */
    }
    await wait(100);
  }
  throw new Error('the server did not answer');
}
/** The process killed, as a crash: no goodbye to anyone. */
function killServer() {
  if (process.platform === 'win32') execFileSync('taskkill', ['/PID', String(server.pid), '/T', '/F'], { stdio: 'ignore' });
  else server.kill('SIGKILL');
  server = null;
}

await startServer();
// The far member's line: 80 ms each way, jitter, 3 % loss.
const line = await impair({ target: `127.0.0.1:${PORT}`, delay: 80, jitter: 40, loss: 0.03, seed: 7 });
const FAR = `http://127.0.0.1:${line.port}`;

const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--renderer-process-limit=2', '--num-raster-threads=2'] });
async function open(label, server, hash = '') {
  const ctx = await browser.newContext({ viewport: { width: 640, height: 400 } });
  const page = await ctx.newPage();
  for (const r of ['figure-pack', 'model-pack', 'unit-catalogs']) await ctx.route(`**/__heat3d/${r}*`, (x) => x.fulfill({ status: 204, body: '' }));
  page.on('pageerror', (e) => console.log(`${label} pageerror: ${e.message}`));
  await page.goto(`${APP}?backend=webgl2&session=${encodeURIComponent(server)}${hash}`, { waitUntil: 'commit', timeout: 180_000 });
  await page.waitForFunction(() => !!window.__heat3dSession?.client, null, { timeout: 600_000 });
  return { label, page, server };
}
const st = (v) =>
  v.page.evaluate(() => {
    const s = window.__heat3dSession.store.getState();
    return { state: s.state, me: s.me, role: s.role, tries: s.tries, members: s.members.map((m) => m.name), waiting: s.waiting.length, error: s.error };
  });
async function until(v, pred, ms = 15000) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    last = await st(v).catch(() => last);
    if (last && pred(last)) return last;
    await wait(200);
  }
  return last;
}
const join_ = (v, name) => v.page.evaluate(({ url, name, password }) => window.__heat3dSession.client.join({ url, name, password }), { url: v.server, name, password: PASSWORD });
const admin = (v, ...a) => v.page.evaluate((a) => window.__heat3dSession.client.admin(...a), a);

try {
  const host = await open('host', SERVER, `#host=${TOKEN}`);
  let hs = await until(host, (s) => s.state === 'joined');
  check('the host joins by its token', hs.state === 'joined' && hs.role === 'host');

  const far = await open('far', FAR);
  const kicked = await open('kicked', SERVER);
  await join_(far, 'far member');
  await join_(kicked, 'kicked member');
  const fw = await until(far, (s) => s.state === 'waiting');
  const kw = await until(kicked, (s) => s.state === 'waiting');
  await admin(host, 'admit', fw.me, { role: 'draw' });
  await admin(host, 'admit', kw.me, { role: 'viewer' });
  const fs = await until(far, (s) => s.state === 'joined');
  const ks = await until(kicked, (s) => s.state === 'joined');
  check('both members are let in', fs.state === 'joined' && ks.state === 'joined');
  await admin(host, 'kick', ks.me);
  hs = await until(host, (s) => !s.members.includes('kicked member'));
  check('the kicked member is gone', !hs.members.includes('kicked member'), hs.members.join(','));
  // The keep file is written within a second of a change.
  for (let i = 0; i < 40 && !existsSync(KEEP); i++) await wait(100);
  await wait(1500);
  check('the session is kept on disk', existsSync(KEEP));

  // ---- the server process dies
  killServer();
  const fr = await until(far, (s) => s.state === 'reconnecting' && s.tries >= 1);
  check('the far member says it is reconnecting, with the try', fr.state === 'reconnecting' && fr.tries >= 1, `${fr.state} try ${fr.tries}`);
  await wait(4000);
  await startServer();

  const fb = await until(far, (s) => s.state === 'joined', 30000);
  check('the far member is back by itself, same id and role', fb.state === 'joined' && fb.me === fs.me && fb.role === 'draw', `${fb.state} ${fb.me}/${fs.me} ${fb.role}`);
  const hb = await until(host, (s) => s.state === 'joined', 30000);
  check('the host is back by itself', hb.state === 'joined' && hb.role === 'host', `${hb.state} ${hb.role}`);
  const hm = await until(host, (s) => s.members.includes('far member'));
  check('the host sees the far member again, not the kicked one', hm.members.includes('far member') && !hm.members.includes('kicked member'), hm.members.join(','));
  check('nobody waits in the waiting room', hm.waiting === 0, `${hm.waiting}`);

  // A kicked member that tries again goes to the waiting room, never straight in.
  await join_(kicked, 'kicked member');
  const kr = await until(kicked, (s) => s.state === 'waiting' || s.state === 'joined' || !!s.error);
  check('the kicked member is not let back in by itself', kr.state !== 'joined', kr.state);

  // ---- the far member's line drops for a few seconds (the server stays up)
  line.drop(5000);
  const fd = await until(far, (s) => s.state === 'reconnecting');
  check('a dropped line shows reconnecting', fd.state === 'reconnecting', fd.state);
  const fu = await until(far, (s) => s.state === 'joined', 30000);
  check('the far member is back after the line drop, same id', fu.state === 'joined' && fu.me === fs.me, `${fu.state} ${fu.me}`);
} catch (e) {
  check('the run', false, e instanceof Error ? e.message : String(e));
} finally {
  await browser.close().catch(() => {});
  line.close();
  if (server) killServer();
  await wait(500);
  rmSync(dir, { recursive: true, force: true });
}
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
