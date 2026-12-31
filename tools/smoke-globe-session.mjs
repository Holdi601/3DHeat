/**
 * The World map in a shared session on a bad line (150 ms +- 90 ms each way, 2 % loss): two whole viewers in browsers,
 * a made-up recording or real ones, and what each really draws.
 *
 *   node tools/smoke-globe-session.mjs [dist] [outDir] [file...]
 *
 * Serves the built viewer by itself; the session server is HEAT3D_SERVE_BIN (else it is built, tools/serve-bin.mjs).
 * Checks (exit 1 on a failure): the map opened by one opens for both; played by one, both draw the same unit at the
 * same place at the same moment, without hops; the member following the host's camera sees it move evenly, also on a
 * unit the host follows (still in the middle, looked at from the same side); any hand on the member's map frees it;
 * what is picked reaches the other; the server refused nothing. Says nothing of what is in the files.
 * Needs the graphics card.
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, mkdtempSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, normalize } from 'node:path';
import { browserPeakGb, chromium } from './browser-guard.mjs';
import { recording } from './globe-made-up.mjs';
import { impair } from './net-impair.mjs';
import { serveBin } from './serve-bin.mjs';

const dist = process.argv[2] ?? 'H:/temp/globe-next/dist';
const out = process.argv[3] ?? 'H:/temp/globe-next/session';
mkdirSync(out, { recursive: true });
const files = process.argv.slice(4);
if (!files.length) writeFileSync((files[0] = join(out, 'made-up-plain.acmi')), recording());
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const pct = (a, p) => [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor((p / 100) * a.length))];
const failures = [];
const check = (ok, what) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) failures.push(what);
};

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.png': 'image/png' };
const web = createServer((q, r) => {
  const p = join(dist, normalize(decodeURIComponent(new URL(q.url, 'http://x').pathname)).replace(/^[\\/]+/, ''));
  const f = existsSync(p) && statSync(p).isDirectory() ? join(p, 'index.html') : p;
  if (!f.startsWith(normalize(dist)) || !existsSync(f)) return void r.writeHead(404).end();
  r.writeHead(200, { 'content-type': MIME[extname(f)] ?? 'application/octet-stream', 'cross-origin-opener-policy': 'same-origin', 'cross-origin-embedder-policy': 'credentialless' });
  createReadStream(f).pipe(r);
});
await new Promise((r) => web.listen(0, '127.0.0.1', r));
const APP = `http://127.0.0.1:${web.address().port}`;

const PASSWORD = 'a globe smoke password';
const PORT = 7800 + Math.floor(Math.random() * 90);
const TOKEN = randomBytes(32).toString('hex');
const server = spawn(serveBin(), ['serve', '--plain-http', '--port', String(PORT), '--test-cost', '--host-token', TOKEN, '--password-env', 'HEAT3D_SMOKE_PW', '--allow-origin', APP, '--max-per-addr', '16', '--state-dir', mkdtempSync(join(tmpdir(), 'heat3d-globe-')), '--name', 'Globe', '--no-update-check'], { env: { ...process.env, HEAT3D_SMOKE_PW: PASSWORD }, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
let said = '';
server.stderr.on('data', (d) => (said = (said + d).slice(-2000)));
const SERVER = `http://127.0.0.1:${PORT}`;
for (let i = 0; i < 100 && !(await fetch(`${SERVER}/session.json`).then((r) => r.ok, () => false)); i++) await wait(100);
const line = await impair({ target: PORT, delay: 150, jitter: 90, loss: 0.02, burst: 0.02, seed: 5 });
const REMOTE = `http://127.0.0.1:${line.port}`;

const browser = await chromium.launch({
  headless: true,
  args: ['--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=d3d11', '--renderer-process-limit=2', '--num-raster-threads=2', '--host-resolver-rules=MAP *.workers.dev ~NOTFOUND', '--disable-renderer-backgrounding', '--disable-background-timer-throttling'],
  guardGb: Number(process.env.SMOKE_BROWSER_LIMIT_GB ?? 9),
  onTooBig: (why) => check(false, why),
});
const errors = [];
async function open(label, at, hash = '') {
  const page = await (await browser.newContext({ viewport: { width: 960, height: 640 } })).newPage();
  page.on('pageerror', (e) => errors.push(`${label}: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && !/WebSocket|Failed to load resource|ERR_/.test(m.text()) && errors.push(`${label}: ${m.text().slice(0, 300)}`));
  await page.goto(`${APP}/?session=${encodeURIComponent(at)}${hash}`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => !!window.__heat3dSession?.client?.engine, null, { timeout: 90_000 });
  return page;
}
const until = async (p, fn, a, ms = 20_000) => p.waitForFunction(fn, a, { timeout: ms }).then(() => true, () => false);
const closeDialogs = async (p) => {
  for (let i = 0; i < 8; i++) {
    await p.evaluate(() => document.querySelector('.dialog-scrim .dialog-head button')?.click());
    await wait(200);
  }
};
async function load(p) {
  await p.evaluate(() => {
    const i = Object.assign(document.createElement('input'), { type: 'file', multiple: true, id: 'smoke-files' });
    i.style.display = 'none';
    document.body.append(i);
  });
  await p.setInputFiles('#smoke-files', files);
  await p.evaluate(() => {
    const dt = new DataTransfer();
    for (const f of document.querySelector('#smoke-files').files) dt.items.add(f);
    for (const type of ['dragover', 'drop']) document.querySelector('.stage').dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }));
  });
  const go = p.getByTestId('load-card-go');
  await go.waitFor({ timeout: 90_000 }).catch(() => undefined);
  if (await go.count()) await go.click();
}
/** Both pages' picture of `ms`, each frame with the session's clock: `[server ms, replay s, unit's place, its place on the screen, the camera]`. */
const watch = (p, id, ms) =>
  p.evaluate(
    ([id, ms]) =>
      new Promise((done) => {
        const g = globalThis.__globeCamera;
        const { clock } = window.__heat3dSession.client;
        const rows = [];
        const t0 = performance.now();
        const step = () => {
          // The session's time when the frame shown was made, not when it is looked at.
          rows.push({ w: clock.now() + g.frameAt() - performance.now(), t: g.units().clock, at: g.unitAt(id), on: g.unitOnScreen(id), cam: g.get(), f: g.frameAt() });
          if (performance.now() - t0 < ms) requestAnimationFrame(step);
          else done(rows);
        };
        requestAnimationFrame(step);
      }),
    [id, ms],
  );
const metres = (a, b) => Math.hypot((a[0] - b[0]) * 111_320, (a[1] - b[1]) * 111_320 * Math.cos((a[0] * Math.PI) / 180), (a[2] ?? 0) - (b[2] ?? 0));

try {
  const host = await open('host', SERVER, `#host=${TOKEN}`);
  await until(host, () => window.__heat3dSession.store.getState().state === 'joined');
  await closeDialogs(host);
  await load(host);
  const anna = await open('member', REMOTE);
  await closeDialogs(anna);
  await load(anna);
  await anna.evaluate(([url, password]) => window.__heat3dSession.client.join({ url, name: 'Anna', password }), [REMOTE, PASSWORD]);
  await until(anna, () => window.__heat3dSession.store.getState().me);
  await host.evaluate((id) => window.__heat3dSession.client.admin('admit', id, { role: 'elevated' }), await anna.evaluate(() => window.__heat3dSession.store.getState().me));
  check(await until(anna, () => window.__heat3dSession.store.getState().state === 'joined'), 'the member is in');
  await anna.evaluate(() => window.__heat3dSession.client.setSync({ camera: false }));
  await wait(4000);

  await host.click('[data-usage="ws:globe"]');
  const both = (await Promise.all([host, anna].map((p) => until(p, () => (globalThis.__globeCamera?.units().units ?? 0) > 0, null, 60_000)))).every(Boolean);
  check(both, 'the World map opened by the host opens for both, with the recording');
  await wait(5000);
  const id = await host.evaluate(() => {
    // An aircraft, the fastest there is.
    const all = globalThis.__globeCamera.unitsNow();
    return all.filter((u) => u.speed > 60).sort((a, b) => b.speed - a.speed)[0]?.person ?? all[0].person;
  });
  await host.click('[data-usage="globe:unitsPlay"]');
  await wait(4000);
  {
    const [a, b] = await Promise.all([watch(host, id, 5000), watch(anna, id, 5000)]);
    const off = (r) => pct(r.map((x) => x.t - x.w / 1000), 50);
    const gap = Math.abs(off(a) - off(b)) * 1000;
    check(gap < 60, `both play the same moment (${gap.toFixed(0)} ms apart)`);
    for (const [n, r] of [['host', a], ['member', b]]) {
      const hop = Math.max(...r.slice(1).map((x, i) => Math.abs(x.t - r[i].t - (x.w - r[i].w) / 1000))) * 1000;
      check(hop < 60, `the ${n}'s clock does not hop (${hop.toFixed(0)} ms at most)`);
    }
    // The unit at one moment of the replay, on both.
    const at = b[b.length >> 1];
    const near = a.reduce((x, y) => (Math.abs(y.t - at.t) < Math.abs(x.t - at.t) ? y : x));
    check(!!at.at && metres(near.at, at.at) < 10, `the same unit is at the same place (${metres(near.at, at.at).toFixed(1)} m apart)`);
  }

  const hostId = await host.evaluate(() => window.__heat3dSession.store.getState().me);
  await anna.evaluate((h) => window.__heat3dSession.client.followMember(h), hostId);
  await wait(2500);
  /** How even a camera's way is: the largest change of its step from frame to frame, over the usual step. */
  const even = (all) => {
    const r = all.filter((x, i) => !i || x.f > all[i - 1].f);
    const v = r.slice(1).map((x, i) => metres([x.cam.lat, x.cam.lon], [r[i].cam.lat, r[i].cam.lon]) / (x.f - r[i].f));
    const usual = pct(v, 50);
    return { usual, most: Math.max(...v) / usual, least: Math.min(...v) / usual };
  };
  {
    // The host's camera goes over the land at an even pace, turning.
    const go = host.evaluate(
      () =>
        new Promise((done) => {
          const g = globalThis.__globeCamera;
          const c = g.get();
          const t0 = performance.now();
          const step = () => {
            const s = (performance.now() - t0) / 1000;
            g.set({ lat: c.lat, lon: c.lon + s * 0.01, range: 6000, tilt: 1, heading: s * 0.2 });
            if (s < 8) requestAnimationFrame(step);
            else done();
          };
          step();
        }),
    );
    await wait(3000);
    const r = await watch(anna, id, 4000);
    await go;
    const e = even(r);
    check(e.usual > 0 && e.most < 2.5 && e.least > 0.2, `the camera followed moves evenly (${e.least.toFixed(2)} to ${e.most.toFixed(2)} of its pace)`);
    await wait(2500);
    const [a, b] = [await host.evaluate(() => globalThis.__globeCamera.get()), await anna.evaluate(() => globalThis.__globeCamera.get())];
    check(metres([a.lat, a.lon], [b.lat, b.lon]) < 1 && Math.abs(a.range - b.range) < 5, 'and stands where the host stopped');
  }
  await host.evaluate((i) => globalThis.__globeCamera.followUnit(i), id);
  await wait(3500);
  for (const mode of ['chase', 'fixed']) {
    await host.selectOption('[data-usage="globe:unitsView"]', mode);
    await wait(2500);
    const r = await watch(anna, id, 3000);
    const on = r.map((x) => x.on).filter(Boolean);
    const off = Math.max(...on.map((q) => Math.hypot(q.x - 0.5, q.y - 0.5))) * 640;
    const shake = pct(on.slice(1).map((q, k) => Math.hypot(q.x - on[k].x, q.y - on[k].y)), 99) * 640;
    check(on.length > r.length * 0.9 && off < 30, `${mode}: the unit the host follows is in the middle of the member's view (${off.toFixed(1)} px off at most)`);
    check(shake < 1.5, `${mode}: and does not shake (${shake.toFixed(2)} px from frame to frame, p99)`);
    const [a, b] = await Promise.all([host, anna].map((p) => p.evaluate(() => globalThis.__globeCamera.get())));
    const turn = Math.abs(Math.atan2(Math.sin(a.heading - b.heading), Math.cos(a.heading - b.heading)));
    check(turn < 0.15 && Math.abs(Math.log(a.range / b.range)) < 0.05, `${mode}: from the same side and as near (${turn.toFixed(2)} rad, ${Math.round(a.range)} and ${Math.round(b.range)} m)`);
    await host.screenshot({ path: join(out, `host-${mode}.png`) });
    await anna.screenshot({ path: join(out, `member-${mode}.png`) });
  }
  await anna.mouse.move(480, 320);
  await anna.mouse.wheel(0, 300);
  await wait(800);
  check(await anna.evaluate(() => window.__heat3dSession.store.getState().followPeer === null && !globalThis.__globeCamera.following()), 'a turn of the wheel frees the member’s camera');

  await anna.click('[data-usage="globe:unitsPlay"]');
  check(await until(host, () => !document.querySelector('[data-usage="globe:unitsPlay"].on') && !document.querySelector('[data-usage="globe:unitsPlay"][aria-pressed=true]'), null, 5000), 'stopped by the member it stops for the host');
  await wait(3000);
  const views = await Promise.all([host, anna].map((p) => p.evaluate(() => JSON.parse(window.__heat3dSession.client.view.state()).s)));
  for (const k of ['globe', 'globedata', 'tab']) check(JSON.stringify(views[0][k]?.v ?? views[0][k]) === JSON.stringify(views[1][k]?.v ?? views[1][k]), `both read "${k}" the same`);
  const stop = views.map((v) => (v.globeplay?.v ?? v.globeplay)?.t);
  check(Math.abs(stop[0] - stop[1]) < 1e-3, 'and stand at the same moment');
  // The host's pointer on the member's map.
  await host.mouse.move(400, 300);
  await wait(300);
  await host.mouse.move(430, 330, { steps: 4 });
  await wait(1500);
  await anna.screenshot({ path: join(out, 'member-pointer.png') });
  const refused = await Promise.all([host, anna].map((p) => p.evaluate(() => window.__heat3dSession.store.getState().noticeFor ?? null)));
  check(refused.every((x) => !x), `nothing was refused${refused.some(Boolean) ? `: ${refused.join(' | ')}` : ''}`);
} catch (e) {
  check(false, `it ran to its end: ${e instanceof Error ? e.message.slice(0, 600) : e}`);
  if (said) console.log(said.slice(-500));
} finally {
  check(!errors.length, `no errors on the pages${errors.length ? `: ${[...new Set(errors)].slice(0, 4).join(' | ').slice(0, 900)}` : ''}`);
  await browser.close().catch(() => undefined);
  server.kill();
  line.close();
  web.close();
}
console.log(`browser memory at most ${browserPeakGb(browser).toFixed(1)} GB; pictures in ${out}`);
console.log(failures.length ? `${failures.length} failed` : 'all passed');
process.exit(failures.length ? 1 : 0);
