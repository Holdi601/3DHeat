/**
 * Inviting someone from outside with nothing but the app and the router (no DynDNS, no token, no
 * website asked), as a first-time host and guests do it, on this PC:
 *
 * Phase 1 (this network's real router, `--no-real-router` skips it): the app hosts; Invite people
 * -> Make an invite link -> Open to the internet. The router forwards a high port for the minute
 * the probe runs (removed at the end) and says the public address; the internet link carries the
 * server's own certificate's fingerprint. Then
 *   - a browser member (fresh profile, certificates NOT ignored) opens the internet link through
 *     an HTTP CONNECT proxy that stands in for the internet: the URL stays https://<public>:<port>,
 *     the bytes go through `tools/net-impair.mjs` (delay, jitter, loss) to the host. It meets the
 *     browser's certificate warning, clicks Advanced -> Continue, and the page must be a secure
 *     context with WebGPU, show the "private connection" note, and join;
 *   - a member in the app pastes the same link: with a wrong fingerprint it is refused, with the
 *     link's own it joins with no question (the bridge pins the fingerprint). Its bytes go through
 *     the impairing proxy too (the bridge dials the public address straight when this router loops
 *     back - "hairpin" - else the same link with the proxy's address, fingerprint and all);
 *   - the host shares dozens of matches, both members load them; the browser member asks for video.
 *
 * Phase 2 (a stand-in router on this PC, `upnpSearch` in the app's local configuration): the
 * router's public address changes while the session is open: the host's panel says so and offers
 * "Copy new link"; then a router that does not answer at all: the panel asks for the address, it
 * is typed, and the session opens with the forward-by-hand card.
 *
 *   node tools/smoke-invite-internet.mjs [--exe 3dheat-app.exe] [--out DIR] [--shots DIR]
 *        [--impair DELAY,JITTER,LOSS] [--no-real-router] [--only 1|2]
 *
 * Windows. Exits 1 when a check fails. The public address is never printed.
 */
import { execFile, spawn } from 'node:child_process';
import dgram from 'node:dgram';
import http from 'node:http';
import { createHash } from 'node:crypto';
import net from 'node:net';
import os from 'node:os';
import tls from 'node:tls';
import { mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from './browser-guard.mjs';
import { impair } from './net-impair.mjs';
import { ownAppEnv, RELAY_OFF } from './own-app-env.mjs';
import { tickAgreement } from './share-agree.mjs';

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
};
const target = process.env.CARGO_TARGET_DIR ?? resolve(import.meta.dirname, '..', 'native', 'target');
const EXE = resolve(arg('exe', join(target, 'release', '3dheat-app.exe')));
const OUT = resolve(arg('out', join(process.env.TEMP ?? '.', 'heat3d-invite-internet')));
const SHOTS = arg('shots', '');
const DEMO = resolve(arg('demo', join(import.meta.dirname, '.shots', 'demo')));
const [DELAY, JITTER, LOSS] = arg('impair', '120,40,0.03').split(',').map(Number);
const ONLY = arg('only', '');
const REAL = !process.argv.includes('--no-real-router');
const HOST_PORT = 7893;
const MEMBER_PORT = 7896;
const ROUTER_PORT = 47893;

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let phase = '';
let secret = [];
// The real router's public address never reaches the output: named ones, and in phase 1 any
// address that is not a home-network or test one.
const ownNet = /^(10\.|127\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|81\.2\.3\.|0\.)/;
const hide = (s) =>
  secret
    .reduce((t, x) => t.split(x).join('<public>'), String(s))
    .replace(/\b\d{1,3}(\.\d{1,3}){3}\b/g, (a) => (phase === 'real-router' && !ownNet.test(a) ? '<public>' : a));
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name: `${phase} ${name}`, ok: !!ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} [${phase}] ${name}${detail && !ok ? ` - ${hide(String(detail)).slice(0, 500)}` : ''}`);
  return !!ok;
};
const note = (s) => console.log(`  ${hide(s)}`);
const started = [];
const errors = [];

// ---------------------------------------------------------------- the app

async function startApp(label, { port, local }) {
  const dir = join(OUT, label);
  mkdirSync(join(dir, 'state'), { recursive: true });
  if (local) writeFileSync(join(dir, 'state', 'local.json'), JSON.stringify(local));
  const cdp = 9480 + Math.floor(Math.random() * 40);
  const proc = spawn(EXE, [], {
    env: {
      ...ownAppEnv(dir),
      // No window and no focus taken: a run like this must never pull anyone out of what they do.
      HEAT3D_HIDDEN_WINDOW: '1',
      HEAT3D_SESSION_PORT: String(port),
      HEAT3D_STATE_DIR: join(dir, 'state'),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `${RELAY_OFF} --remote-debugging-port=${cdp} --disable-features=CalculateNativeWinOcclusion --disable-renderer-backgrounding --disable-background-timer-throttling`,
      HEAT3D_LEVELS: join(dir, 'levels'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const app = { label, proc, log: '', cdp };
  started.push(() => new Promise((r) => execFile('taskkill', ['/PID', String(proc.pid), '/T', '/F'], () => r())));
  proc.stdout.on('data', (d) => (app.log += d));
  proc.stderr.on('data', (d) => (app.log += d));
  for (const until = Date.now() + 120_000; !app.browser && Date.now() < until; ) {
    try {
      app.browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`);
    } catch {
      await sleep(250);
    }
  }
  if (!app.browser) throw new Error(`the app's DevTools port did not open: ${app.log}`);
  started.push(() => app.browser.close().catch(() => {}));
  for (let i = 0; i < 300 && !app.page; i++) {
    app.page = app.browser.contexts().flatMap((c) => c.pages()).find((p) => /^http:\/\/127\.0\.0\.1:\d+\/(\?.*)?$/.test(p.url()));
    if (!app.page) await sleep(100);
  }
  watch(app);
  await app.page.waitForFunction(() => !!window.__heat3dSession?.client?.engine, null, { timeout: 120_000 });
  return app;
}

function watch(v) {
  v.page.on('pageerror', (e) => errors.push(`${v.label}: ${e.message}`));
  v.page.on('console', (m) => {
    if (m.type() === 'error' && !/WebSocket|Failed to load resource|favicon|net::ERR/.test(m.text())) errors.push(`${v.label}: ${m.text().slice(0, 300)}`);
  });
}

const S = (v, fn, a) => v.page.evaluate(fn, a);
const ss = (v) => S(v, () => { const s = window.__heat3dSession.store.getState(); return { state: s.state, role: s.role, error: s.error, members: s.members.filter((m) => m.connected).length }; });
async function until(v, fn, a, ms = 20_000) {
  try {
    await v.page.waitForFunction(fn, a, { timeout: ms, polling: 250 });
    return true;
  } catch {
    return false;
  }
}
const shot = async (v, name) => {
  if (!SHOTS) return;
  await v.page.screenshot({ path: join(SHOTS, `${phase}-${name}-${v.label}.png`), timeout: 60_000 }).catch(() => {});
};
const openPanel = (v) => S(v, () => window.__heat3dSession.store.getState().setPanel(true));
const text = (v, id) => S(v, (id) => document.querySelector(`[data-testid="${id}"]`)?.textContent ?? '', id);
const inputOf = (v, id) => S(v, (id) => document.querySelector(`[data-testid="${id}"] input`)?.value ?? '', id);
const visible = (v, id) => v.page.getByTestId(id).isVisible().catch(() => false);

async function dropFiles(v, paths) {
  const files = paths.map((p) => ({ name: p.split(/[\\/]/).pop(), b64: readFileSync(p).toString('base64') }));
  await S(v, (files) => {
    const dt = new DataTransfer();
    for (const f of files) {
      const bin = atob(f.b64);
      const u = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
      dt.items.add(new File([u], f.name));
    }
    const stage = document.querySelector('.stage');
    stage.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true }));
    stage.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
  }, files);
  const b = v.page.getByTestId('load-card').getByRole('button', { name: 'Load', exact: true });
  await b.waitFor({ state: 'visible', timeout: 60_000 });
  await b.click();
}

/** The app hosts by itself; its panel's Invite people: an invite link, then Open to the internet. */
async function hostOpens(host, routerPort) {
  check('the app hosts by itself (its window is the host)', await until(host, () => window.__heat3dSession.store.getState().state === 'joined' && window.__heat3dSession.store.getState().role === 'host', null, 60_000), JSON.stringify(await ss(host)));
  await openPanel(host);
  // Two guests by one link: "Uses" 2 (a link lets one person in unless told otherwise).
  await host.page.locator('label', { hasText: 'Uses' }).locator('input').fill('2');
  await host.page.getByTestId('invite-make').click();
  check('an invite link is made', await until(host, () => /#invite=[0-9a-f]{32,}/.test(document.querySelector('[data-testid="invite-link"] input')?.value ?? ''), null, 20_000));
  await host.page.getByTestId('internet-invite').waitFor({ state: 'visible', timeout: 20_000 });
  // Nothing about DynDNS or a token in the way: they wait folded under More options.
  check('no DynDNS name or token is asked for up front', !(await visible(host, 'net-name')) && !(await visible(host, 'net-token')));
  check('Open to the internet can be pressed with nothing typed', await host.page.getByTestId('net-open').isEnabled());
  if (routerPort) {
    await host.page.getByTestId('net-more').locator('summary').click();
    await host.page.getByTestId('net-port').fill(String(routerPort));
    await host.page.getByTestId('net-more').locator('summary').click();
  }
  await shot(host, 'before-open');
  await host.page.getByTestId('net-open').click();
}

// ---------------------------------------------------------------- the internet, stood in for

/** An HTTP CONNECT proxy for a browser: `public:port` goes to `to` (the impairing proxy); nothing else. */
function connectProxy(publicHostPort, to) {
  return new Promise((res) => {
    const seen = [];
    const srv = http.createServer((_, r) => r.writeHead(403).end());
    srv.on('connect', (req, sock, head) => {
      seen.push(req.url);
      if (req.url !== publicHostPort) {
        sock.end('HTTP/1.1 403 Forbidden\r\n\r\n');
        return;
      }
      const up = net.connect(to.port, to.host, () => {
        sock.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head?.length) up.write(head);
        up.pipe(sock);
        sock.pipe(up);
      });
      up.on('error', () => sock.destroy());
      sock.on('error', () => up.destroy());
    });
    srv.listen(0, '127.0.0.1', () => {
      started.push(() => new Promise((r) => srv.close(() => r())));
      res({ port: srv.address().port, seen });
    });
  });
}

/** The fingerprint (`AA:BB:..`) of the certificate a TLS server at `host:port` shows, or an error. */
function certAt(host, port, ms = 6000) {
  return new Promise((res) => {
    const s = tls.connect({ host, port, rejectUnauthorized: false, servername: undefined, timeout: ms }, () => {
      const der = s.getPeerCertificate()?.raw;
      s.destroy();
      res(der ? createHash('sha256').update(der).digest('hex') : 'none');
    });
    s.on('error', (e) => res(`error: ${e.code ?? e.message}`));
    s.on('timeout', () => {
      s.destroy();
      res('error: timeout');
    });
  });
}

function lanIp() {
  for (const list of Object.values(os.networkInterfaces())) for (const a of list ?? []) if (a.family === 'IPv4' && !a.internal && /^(192\.168|10\.|172\.(1[6-9]|2\d|3[01]))/.test(a.address)) return a.address;
  return '127.0.0.1';
}

const chromes = [];
async function browserMember(label, link, proxyPort) {
  const browser = await chromium.launch({
    channel: 'chromium',
    headless: true,
    args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu', '--renderer-process-limit=2', '--num-raster-threads=2', `--proxy-server=http://127.0.0.1:${proxyPort}`],
  });
  chromes.push(browser);
  started.push(() => browser.close().catch(() => {}));
  // A first-time guest: a fresh profile, and the certificate is NOT waved through.
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 720 } });
  const page = await ctx.newPage();
  const v = { label, page, ctx, loaded: [] };
  watch(v);
  page.on('request', (r) => v.loaded.push(r.url()));
  let warned = '';
  await page.goto(link, { waitUntil: 'commit', timeout: 120_000 }).catch((e) => (warned = String(e.message)));
  return { v, warned };
}

// ---------------------------------------------------------------- phase 1: the real router

async function phase1() {
  phase = 'real-router';
  const host = await startApp('host', { port: HOST_PORT });
  await hostOpens(host, ROUTER_PORT);
  const on = await until(host, () => document.querySelector('[data-testid="internet-invite"]')?.dataset.phase === 'on' || document.querySelector('[data-testid="internet-invite"]')?.dataset.phase === 'failed', null, 120_000);
  const ph = await S(host, () => document.querySelector('[data-testid="internet-invite"]')?.dataset.phase);
  const panelText = await host.page.getByTestId('internet-invite').innerText().catch(() => '');
  if (!check('Open to the internet: on, with nothing but the router', on && ph === 'on', panelText)) {
    await shot(host, 'open-failed');
    return;
  }
  const link = await inputOf(host, 'invite-link-internet');
  const u = new URL(link);
  secret.push(u.hostname);
  await shot(host, 'open');
  note(`router: ${(await text(host, 'net-mapped')) || (await text(host, 'net-manual')).slice(0, 120) || 'manual ok'}`);
  check('the internet link names the public address and the router port', /^\d+\.\d+\.\d+\.\d+$/.test(u.hostname) && u.port === String(ROUTER_PORT), link);
  const fp = new URLSearchParams(u.hash.slice(1)).get('fp') ?? '';
  const serverFp = (await certAt('127.0.0.1', HOST_PORT)).replace(/:/g, '');
  check("the link carries the host's certificate fingerprint", /^[0-9a-f]{64}$/.test(fp) && fp === serverFp, `${fp} vs ${serverFp}`);
  check('the panel says browsers warn once and the app does not', /once/.test(await text(host, 'net-cert-self')) && /Advanced/.test(await text(host, 'net-browser-step')));
  check('an invite message to copy is offered', await visible(host, 'net-copy-text'));
  check('the address guests use is shown', /port/.test(await text(host, 'net-reach')));
  // Hairpin: does this router let this PC reach its own public address?
  const hair = await certAt(u.hostname, Number(u.port));
  const hairpin = hair.replace(/:/g, '') === fp;
  note(`this router loops back to its own public address (hairpin): ${hairpin ? 'yes' : `no (${hair.startsWith('error') ? hair : 'another certificate'})`}`);

  // The internet, stood in for: delay, jitter and loss in front of the host.
  const lan = lanIp();
  const imp = await impair({ target: `${lan}:${HOST_PORT}`, delay: DELAY, jitter: JITTER, loss: LOSS, seed: 7 });
  started.push(async () => {
    note(`impaired (${DELAY}/${JITTER} ms, ${LOSS * 100} % loss): ${JSON.stringify(imp.stats)}`);
    await imp.close();
  });
  const cp = await connectProxy(`${u.hostname}:${u.port}`, { host: '127.0.0.1', port: imp.port });

  // A guest in a browser.
  const { v: b, warned } = await browserMember('browser', link, cp.port);
  check('the browser warns about the certificate first (a private connection)', /CERT|ERR_/.test(warned) || (await b.page.locator('#details-button').count()) > 0, warned);
  let through = false;
  try {
    await b.page.locator('#details-button').click({ timeout: 20_000 });
    await shot(b, 'warning');
    await b.page.locator('#proceed-link').click({ timeout: 10_000 });
    through = true;
  } catch (e) {
    note(`no interstitial to click (${String(e.message).slice(0, 100)})`);
  }
  check('Advanced -> Continue takes the guest to the page', through && (await b.page.waitForFunction(() => !!window.__heat3dSession?.client?.engine, null, { timeout: 300_000 }).then(() => true).catch(() => false)));
  if (!through) return;
  check('the address bar still shows the internet link (public address and port)', b.page.url().startsWith(`https://${u.hostname}:${u.port}/`), b.page.url());
  const env = await S(b, async () => ({ secure: window.isSecureContext, gpu: !!navigator.gpu, adapter: !!(await navigator.gpu?.requestAdapter?.().catch(() => null)), backend: window.__heat3dSession.client.engine?.backend ?? window.__heat3dSession.client.engine?.live?.backend ?? null }));
  check('the page is a secure context after Continue', env.secure, JSON.stringify(env));
  check('the browser has WebGPU there', env.gpu && env.adapter, JSON.stringify(env));
  note(`browser engine: ${JSON.stringify(env)}`);
  check('the page explains the warning (private connection) with the fingerprint to compare', /Private connection/.test(await text(b, 'session-fingerprint')), await text(b, 'session-fingerprint'));
  await shot(b, 'join-form');
  await b.page.fill('.session-join input[autocomplete="nickname"]', 'Bea');
  await b.page.locator('.session-join button[type="submit"]').click();
  check('the browser guest joins by the internet link', await until(b, () => window.__heat3dSession.store.getState().state === 'joined', null, 60_000), JSON.stringify(await ss(b)));
  // The browser itself may reach for its own services (refused by the stand-in); the page may not.
  const others = [...new Set(cp.seen.filter((x) => x !== `${u.hostname}:${u.port}`))];
  if (others.length) note(`the browser itself also asked for (refused): ${others.join(', ')}`);
  check('everything the page loaded came from the internet link', cp.seen.includes(`${u.hostname}:${u.port}`) && b.loaded.every((x) => x.startsWith(`https://${u.hostname}:${u.port}/`) || /^(data|blob):/.test(x)), JSON.stringify(b.loaded.filter((x) => !x.startsWith(`https://${u.hostname}:${u.port}/`)).slice(0, 5)));

  // A guest in the app: the same link, pasted.
  const m = await startApp('member', { port: MEMBER_PORT });
  await until(m, () => window.__heat3dSession.store.getState().state === 'joined', null, 60_000);
  const imp2 = await impair({ target: `${lan}:${HOST_PORT}`, delay: DELAY, jitter: JITTER, loss: LOSS, seed: 9 });
  started.push(async () => {
    note(`impaired for the app (${DELAY}/${JITTER} ms, ${LOSS * 100} % loss): ${JSON.stringify(imp2.stats)}`);
    await imp2.close();
  });
  // Without hairpin the app's bridge cannot dial the public address from here: the same link at the proxy's address.
  const appLink = hairpin ? link : link.replace(`//${u.hostname}:${u.port}/`, `//127.0.0.1:${imp2.port}/`);
  note(`the app member dials ${hairpin ? 'the public address (hairpin)' : 'the impairing proxy with the same link (no hairpin)'}`);
  // The app hosts its own session first: Leave it, then "Join someone else's session".
  await openPanel(m);
  await m.page.locator('.session-leave').click();
  await until(m, () => ['off', 'closed'].includes(window.__heat3dSession.store.getState().state), null, 20_000);
  await m.page.getByTestId('join-other').locator('summary').click();
  const server = m.page.locator('.session-join input').first();
  await server.waitFor({ state: 'visible', timeout: 20_000 });
  const wrong = appLink.replace(/fp=[0-9a-f]{64}/, `fp=${'ab'.repeat(32)}`);
  await server.fill(wrong);
  await m.page.fill('.session-join input[autocomplete="nickname"]', 'Max');
  await m.page.locator('.session-join button[type="submit"]').click();
  check("the app refuses a link whose fingerprint is not the host's", await until(m, () => /not the host/.test(document.body.innerText), null, 30_000), (await m.page.locator('body').innerText()).slice(-300));
  await sleep(1500);
  await server.fill(appLink);
  await m.page.locator('.session-join button[type="submit"]').click();
  check('the app guest joins by the pasted internet link with no question', await until(m, () => window.__heat3dSession.store.getState().state === 'joined' && window.__heat3dSession.store.getState().role !== 'host', null, 60_000), JSON.stringify(await ss(m)) + m.log.slice(-300));
  check("the app says it checked the host's certificate (pinned)", await until(m, () => document.querySelector('[data-testid="bridge-fingerprint"]')?.dataset.pinned === '1', null, 10_000), await text(m, 'bridge-fingerprint'));
  await shot(m, 'joined');
  check('the host sees both guests', await until(host, () => window.__heat3dSession.store.getState().members.filter((x) => x.connected).length === 3, null, 30_000), JSON.stringify(await ss(host)));

  // Data: dozens of matches from the host, loaded by both guests over the impaired line.
  const files = ['tanks.parquet', 'shooter.parquet', 'air.parquet'].map((f) => join(DEMO, f));
  await dropFiles(host, files);
  check('the host loads its matches', await until(host, () => !!window.__heat3dSession.client.view.stateExtra?.()?.data, null, 120_000));
  const asked = await until(host, () => !!document.querySelector('[data-testid="room-host-share"]'), null, 60_000);
  check('the host is asked to share with the guests', asked);
  await tickAgreement(host.page);
  if (asked) await host.page.getByTestId('room-host-share').click();
  for (let i = 0; i < 4; i++) {
    await sleep(400);
    await tickAgreement(host.page);
    const ok = host.page.locator('.confirm .dialog-actions button.primary');
    if (await ok.isVisible().catch(() => false)) await ok.click();
  }
  for (const v of [b, m]) {
    const got = await until(v, () => !!document.querySelector('[data-testid="room-member-yes"]'), null, 60_000);
    if (got) await v.page.getByTestId('room-member-yes').click();
    check(`${v.label}: the host's matches load over the internet link`, await until(v, () => {
      const st = window.__heat3dSession.room.useMemberRoom.getState().status;
      const needs = window.__heat3dSession.room.useRoom.getState().doc.needs;
      return needs.length >= 1 && needs.every((n) => st[n.id] === 'have') && !!window.__heat3dSession.client.view.stateExtra?.()?.data;
    }, null, 240_000), JSON.stringify(await S(v, () => window.__heat3dSession.room.useMemberRoom.getState().status)));
  }
  await shot(b, 'data');

  // Video for the browser guest, over the session's own port.
  await openPanel(b);
  const watchBtn = b.page.getByRole('button', { name: 'Watch as video' });
  const can = await watchBtn.isEnabled({ timeout: 10_000 }).catch(() => false);
  const why = await S(b, async () => {
    const r = await fetch(`${location.origin}/__heat3d/video/info`, { method: 'POST', headers: { Authorization: `Bearer ${window.__heat3dSession.client.token()}` }, body: '' });
    return `${r.status} ${(await r.text()).slice(0, 200)}`;
  }).catch((e) => String(e));
  note(`video info for the browser guest: ${why}`);
  if (can) {
    await watchBtn.click();
    const playing = await until(b, () => {
      const x = [...document.querySelectorAll('video')].find((e) => e.videoWidth > 0);
      return !!x && x.currentTime > 0.5;
    }, null, 60_000);
    check('the browser guest gets video over the internet link', playing, JSON.stringify(await S(b, () => [...document.querySelectorAll('video')].map((x) => ({ w: x.videoWidth, t: x.currentTime })))));
    await shot(b, 'video');
  } else {
    check('the browser guest may ask for video (the host app draws it)', false, why);
  }

  // Close to the internet: the router's forward goes.
  await openPanel(host);
  await host.page.getByTestId('net-stop').click();
  check('Close to the internet: off again', await until(host, () => document.querySelector('[data-testid="internet-invite"]')?.dataset.phase === 'off', null, 30_000));
}

// ---------------------------------------------------------------- phase 2: a stand-in router

/** A UPnP-IGD on this PC (search on UDP, description and control over HTTP). `ext`: its public address. */
async function fakeRouter(ext) {
  const r = { ext, table: new Map(), quiet: false, asked: 0 };
  const svc = 'urn:schemas-upnp-org:service:WANIPConnection:1';
  const tag = (b, n) => b.match(new RegExp(`<${n}>([^<]*)<`))?.[1] ?? '';
  const soap = (a, inner) => `<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body><u:${a}Response xmlns:u="${svc}">${inner}</u:${a}Response></s:Body></s:Envelope>`;
  const fault = (c, d) => `<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><s:Fault><faultcode>s:Client</faultcode><faultstring>UPnPError</faultstring><detail><UPnPError xmlns="urn:schemas-upnp-org:control-1-0"><errorCode>${c}</errorCode><errorDescription>${d}</errorDescription></UPnPError></detail></s:Fault></s:Body></s:Envelope>`;
  const desc = `<?xml version="1.0"?><root xmlns="urn:schemas-upnp-org:device-1-0"><device><deviceType>urn:schemas-upnp-org:device:InternetGatewayDevice:1</deviceType><deviceList><device><deviceType>urn:schemas-upnp-org:device:WANDevice:1</deviceType><deviceList><device><deviceType>urn:schemas-upnp-org:device:WANConnectionDevice:1</deviceType><serviceList><service><serviceType>${svc}</serviceType><serviceId>urn:upnp-org:serviceId:WANIPConn1</serviceId><controlURL>/ctl</controlURL><eventSubURL>/evt</eventSubURL><SCPDURL>/scpd.xml</SCPDURL></service></serviceList></device></deviceList></device></deviceList></device></root>`;
  const scpd = `<?xml version="1.0"?><scpd xmlns="urn:schemas-upnp-org:service-1-0"><actionList>${['AddPortMapping', 'DeletePortMapping', 'GetExternalIPAddress', 'GetGenericPortMappingEntry'].map((a) => `<action><name>${a}</name></action>`).join('')}</actionList></scpd>`;
  const web = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      r.asked++;
      if (req.url === '/desc.xml') return res.end(desc);
      if (req.url === '/scpd.xml') return res.end(scpd);
      const action = String(req.headers.soapaction ?? '').replace(/"/g, '').split('#').pop();
      const ok = (inner = '') => res.writeHead(200, { 'Content-Type': 'text/xml' }).end(soap(action, inner));
      const err = (c, d) => res.writeHead(500, { 'Content-Type': 'text/xml' }).end(fault(c, d));
      if (action === 'GetExternalIPAddress') return ok(`<NewExternalIPAddress>${r.ext}</NewExternalIPAddress>`);
      if (action === 'AddPortMapping') {
        r.table.set(tag(body, 'NewExternalPort') + tag(body, 'NewProtocol'), { client: tag(body, 'NewInternalClient'), port: tag(body, 'NewInternalPort'), proto: tag(body, 'NewProtocol'), desc: tag(body, 'NewPortMappingDescription'), lease: tag(body, 'NewLeaseDuration'), ext: tag(body, 'NewExternalPort') });
        return ok();
      }
      if (action === 'DeletePortMapping') return r.table.delete(tag(body, 'NewExternalPort') + tag(body, 'NewProtocol')) ? ok() : err(714, 'NoSuchEntryInArray');
      if (action === 'GetGenericPortMappingEntry') {
        const e = [...r.table.values()][Number(tag(body, 'NewPortMappingIndex'))];
        return e ? ok(`<NewRemoteHost></NewRemoteHost><NewExternalPort>${e.ext}</NewExternalPort><NewProtocol>${e.proto}</NewProtocol><NewInternalPort>${e.port}</NewInternalPort><NewInternalClient>${e.client}</NewInternalClient><NewEnabled>1</NewEnabled><NewPortMappingDescription>${e.desc}</NewPortMappingDescription><NewLeaseDuration>${e.lease}</NewLeaseDuration>`) : err(713, 'SpecifiedArrayIndexInvalid');
      }
      err(401, 'Invalid Action');
    });
  });
  await new Promise((res) => web.listen(0, '127.0.0.1', res));
  const hp = web.address().port;
  const udp = dgram.createSocket('udp4');
  udp.on('message', (m, from) => {
    if (r.quiet || !String(m).startsWith('M-SEARCH')) return;
    const reply = `HTTP/1.1 200 OK\r\nCACHE-CONTROL: max-age=1800\r\nEXT:\r\nLOCATION: http://127.0.0.1:${hp}/desc.xml\r\nSERVER: test UPnP/1.0\r\nST: urn:schemas-upnp-org:device:InternetGatewayDevice:1\r\nUSN: uuid:test::urn:schemas-upnp-org:device:InternetGatewayDevice:1\r\n\r\n`;
    udp.send(reply, from.port, from.address);
  });
  await new Promise((res) => udp.bind(0, '127.0.0.1', res));
  r.search = `127.0.0.1:${udp.address().port}`;
  started.push(() => new Promise((res) => { udp.close(); web.close(() => res()); }));
  return r;
}

async function phase2() {
  phase = 'address-change';
  const router = await fakeRouter('81.2.3.4');
  const host = await startApp('host2', { port: HOST_PORT + 1, local: { direct: { upnpSearch: router.search, ipv6: false, natPmp: false, checkVia: '127.0.0.1', addressCheckSecs: 2 } } });
  await hostOpens(host, 0);
  check('open to the internet through the router', await until(host, () => document.querySelector('[data-testid="internet-invite"]')?.dataset.phase === 'on', null, 60_000), await host.page.getByTestId('internet-invite').innerText().catch(() => ''));
  const before = await inputOf(host, 'invite-link-internet');
  check("the internet link is the router's address", before.startsWith('https://81.2.3.4:'), before);
  // A stand-in router on 127.0.0.1 sees this PC as 127.0.0.1, which is never forwarded to (the real router above was).
  note(`stand-in router: ${(await text(host, 'net-mapped')) || 'no forward to 127.0.0.1 (the forward-by-hand card shows)'}`);
  check('no warning before anything changed', !(await visible(host, 'net-address-changed')));
  router.ext = '81.2.3.99';
  const seen = await until(host, () => !!document.querySelector('[data-testid="net-address-changed"]'), null, 40_000);
  check('a new router address shows as "your address changed" within seconds', seen);
  await shot(host, 'changed');
  check('the warning names the old address', /81\.2\.3\.4/.test(await text(host, 'net-address-changed')), await text(host, 'net-address-changed'));
  check('the link in the box is the new one', (await inputOf(host, 'invite-link-internet')).startsWith('https://81.2.3.99:'));
  await host.page.getByTestId('net-copy-new').click();
  check('Copy new link: the warning goes', await until(host, () => !document.querySelector('[data-testid="net-address-changed"]'), null, 5000));
  await host.page.getByTestId('net-stop').click();
  await until(host, () => document.querySelector('[data-testid="internet-invite"]')?.dataset.phase === 'off', null, 30_000);
  check('the router forwards nothing after Close', router.table.size === 0, JSON.stringify([...router.table.values()]));

  phase = 'no-router';
  router.quiet = true;
  await host.page.getByTestId('net-open').click();
  const asks = await until(host, () => !!document.querySelector('[data-testid="net-needs-address"]'), null, 60_000);
  check('a router that says nothing: the panel asks for the internet address', asks, `${await S(host, async () => [...document.querySelectorAll('.toast')].map((x) => x.textContent).join(' | ') + ' :: ' + JSON.stringify(await (await fetch(`${new URL(window.__heat3dSession.client.serverUrl?.() || location.href, location.href).origin}/__heat3d/public`, { headers: { Authorization: `Bearer ${window.__heat3dSession.client.hostToken?.() ?? ''}` } })).json().catch(() => null)))} :: ${host.log.slice(-300)}`);
  await shot(host, 'needs-address');
  await host.page.getByTestId('net-address').fill('192.168.1.50');
  await host.page.getByTestId('net-open').click();
  check('an address of the home network is refused', await until(host, () => /inside your network/.test(document.querySelector('[data-testid="internet-invite"]')?.textContent ?? ''), null, 60_000));
  await host.page.getByTestId('net-more').locator('summary').click().catch(() => {});
  const field = (await visible(host, 'net-address')) ? 'net-address' : 'net-address-own';
  await host.page.getByTestId(field).fill('81.2.3.7');
  await host.page.getByTestId('net-open').click();
  check('with the typed address it opens', await until(host, () => document.querySelector('[data-testid="internet-invite"]')?.dataset.phase === 'on', null, 60_000), await host.page.getByTestId('internet-invite').innerText().catch(() => ''));
  check('the internet link uses the typed address', (await inputOf(host, 'invite-link-internet')).startsWith('https://81.2.3.7:'));
  check('the forward-by-hand card is shown', await visible(host, 'net-forward-card'));
  await shot(host, 'typed');
  await host.page.getByTestId('net-stop').click();
}

// ---------------------------------------------------------------- run

let code = 0;
try {
  if (REAL && ONLY !== '2') await phase1();
  if (ONLY !== '1') await phase2();
} catch (e) {
  console.log(`ERROR ${hide(e.stack ?? e)}`);
  code = 1;
} finally {
  for (const f of started.reverse()) await f().catch(() => {});
}
const failed = results.filter((r) => !r.ok);
if (errors.length) console.log(`page errors:\n  ${errors.slice(0, 10).map(hide).join('\n  ')}`);
console.log(`${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length || code ? 1 : 0);
