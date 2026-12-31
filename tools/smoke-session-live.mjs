/**
 * A game watched live in a session, as colleagues on the internet see it: the host watches a live feed (a
 * synthetic match from tools/live-feed.mjs, or a real one: `--feed URL` of a running Watcher or
 * `tools/live_replay.py` in the Watcher's repository), two members on a bad line (`net-impair.mjs`: delay,
 * jitter, loss) watch it with the host, one of them joining late, and the line drops once.
 *
 *  - a member sees the host's live game by itself, nothing to press;
 *  - it is on the session's line (the host's playhead) and caught up soon after its first rows (a snapshot may be
 *    seconds old: it jumps to the line once); the checks below watch from then on;
 *  - its data stays close behind the host's (rows and seconds) and its playhead plays with the host's;
 *  - figures move smoothly: no frame without data, no playhead hop;
 *  - the late joiner catches up from a snapshot;
 *  - after the line drops, the member catches up again;
 *  - the bytes a member gets stay within budget;
 *  - when the host stops, everyone keeps the same session, to the byte (the recording each would save).
 *
 *   node tools/smoke-session-live.mjs [--feed URL] [--units 200] [--hz 5] [--seconds 30]
 *        [--delay 100] [--jitter 50] [--loss 0.03] [--budget-down 120000]
 *
 * Needs the dev server (APP, default http://127.0.0.1:5273/) and the server binary (HEAT3D_SERVE_BIN, else
 * built: tools/serve-bin.mjs). Headless Chromium, software GL: a correctness test (frame times: probe-live.mjs).
 * Hold the GPU lock (work/gpu-lock.py) around it. Exits 1 when a check fails.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from './browser-guard.mjs';
import { startFeed } from './live-feed.mjs';
import { impair } from './net-impair.mjs';
import { serveBin } from './serve-bin.mjs';

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
};
const APP = process.env.APP ?? 'http://127.0.0.1:5273/';
const BIN = serveBin();
const SECONDS = Number(arg('seconds', '30'));
// Every sample and every play-clock event of both, printed (what the clock did, to read against each other).
const TRACE = process.argv.includes('--trace');
const DELAY = Number(arg('delay', '100'));
const JITTER = Number(arg('jitter', '50'));
const LOSS = Number(arg('loss', '0.03'));
const BUDGET_DOWN = Number(arg('budget-down', '120000'));
const PORT = 7700 + Math.floor(Math.random() * 90);
const SERVER = `http://127.0.0.1:${PORT}`;
const PASSWORD = 'a live smoke password';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const work = mkdtempSync(join(tmpdir(), 'heat3d-live-smoke-'));

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` - ${detail}` : ''}`);
};

const feed = arg('feed', null)
  ? { url: arg('feed'), stop() {}, external: true }
  : await startFeed({ units: Number(arg('units', '200')), hz: Number(arg('hz', '5')), backlogSeconds: 30 });
console.log(`feed ${feed.url}${feed.external ? '' : ' (synthetic)'}`);

const line = await impair({ target: PORT, delay: DELAY, jitter: JITTER, loss: LOSS, burst: 0.02 });
const REMOTE = `http://127.0.0.1:${line.port}`;
const server = spawn(
  BIN,
  ['serve', '--plain-http', '--port', String(PORT), '--test-cost', '--password-env', 'HEAT3D_SMOKE_PW', '--allow-origin', new URL(APP).origin, '--state-dir', join(work, 'state'), '--name', 'Live smoke', '--max-per-addr', '16', '--no-update-check'],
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
  const ctx = await browser.newContext({ viewport: { width: 960, height: 600 } });
  const page = await ctx.newPage();
  for (const r of ['figure-pack', 'model-pack', 'unit-catalogs']) await ctx.route(`**/__heat3d/${r}*`, (x) => x.fulfill({ status: 204, body: '' }));
  page.on('pageerror', (e) => errors.push(`${label}: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && !/WebSocket|Failed to load resource|favicon|net::ERR|EventSource/.test(m.text()) && errors.push(`${label}: ${m.text()}`));
  await page.goto(`${APP}?backend=webgl2&session=${encodeURIComponent(serverUrl)}#join`, { waitUntil: 'commit', timeout: 180_000 });
  await page.waitForFunction(() => !!window.__heat3dSession?.client?.engine && !!window.__3dheat?.modules, null, { timeout: 600_000 });
  await page.evaluate(async () => {
    // Refusals the server answers without a request id (view messages over its budget) end as a notice: counted.
    window.__refused = {};
    window.__heat3dSession.store.subscribe((st, was) => {
      if (st.notice && st.notice !== was.notice) window.__refused[st.notice] = (window.__refused[st.notice] ?? 0) + 1;
    });
    window.__live = await window.__3dheat.modules['live/live']();
    window.__liveFeed = await window.__3dheat.modules['session/liveFeed']();
  });
  return { label, page };
}
const S = (v, fn, a) => v.page.evaluate(fn, a);
const until = async (v, fn, a, ms = 15_000) => {
  try {
    await v.page.waitForFunction(fn, a, { timeout: ms, polling: 200 });
    return true;
  } catch {
    return false;
  }
};

/** What a viewer has of the live session now. */
const state = (v) =>
  S(v, () => {
    const l = window.__live.useLive.getState();
    const s = l.watching ? l.sessions[l.watching] : null;
    const ds = window.__3dheat.useStore.getState().dataset;
    return { watching: l.watching, fromHost: l.fromHost, received: s?.received ?? 0, lastTime: s?.lastTime ?? null, shownRows: l.shownRows, newest: ds?.timeRange[1] ?? null, playhead: window.__heat3dSession.client.engine.live.playhead, at: Date.now(), delay: l.delay, origin: ds?.timeOrigin ?? null, epochMs: ds?.epochMs ?? null, first: ds?.timeRange[0] ?? null, periodMs: l.periodMs, buildMs: l.buildMs, pnow: Math.round(performance.now()), line: !!window.__heat3dSession.client.engine.sessionClock, ver: window.__heat3dSession.client.view.ver?.get?.('play')?.join('.') ?? null, following: l.following };
  });

async function admit(v, name, admitAs) {
  await v.page.fill('.session-join input[autocomplete="nickname"]', name);
  await v.page.fill('.session-join input[type="password"]', PASSWORD);
  await v.page.locator('.session-join button[type="submit"]').click();
  await until(host, () => window.__heat3dSession.store.getState().waiting.length === 1);
  const id = await S(host, () => window.__heat3dSession.store.getState().waiting[0].id);
  await S(host, ({ id, role }) => window.__heat3dSession.client.admin('admit', id, { role }), { id, role: admitAs });
  return until(v, () => window.__heat3dSession.store.getState().state === 'joined');
}

/** Waits until a member's newest row is within 3 s of the host's (true), or `ms` passed (false). */
async function closeTo(v, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const [h, m] = await Promise.all([state(host), state(v)]);
    if (m.lastTime !== null && h.lastTime !== null && m.received > 0 && h.lastTime - m.lastTime < 3) return true;
    await wait(1000);
  }
  return false;
}

/** Frames of a viewer for `ms`: empty ones (nothing drawn) and playhead hops beyond the frame's time. */
const frames = (v, ms) =>
  S(
    v,
    (ms) =>
      new Promise((done) => {
        const e = window.__heat3dSession.client.engine;
        let last = null;
        let empty = 0;
        let hop = 0;
        let hopAt = null;
        let n = 0;
        const t0 = performance.now();
        // The playhead in the data's own time: a live table whose time 0 moved (earlier rows came) is no hop.
        const shown = () => {
          const d = window.__3dheat.useStore.getState().dataset;
          return e.live.playhead + (d ? (d.epochMs != null ? d.epochMs / 1000 : (d.timeOrigin ?? 0)) : 0);
        };
        // The end of the data this viewer has, in the same time.
        const end = () => {
          const d = window.__3dheat.useStore.getState().dataset;
          return d ? d.timeRange[1] + (d.epochMs != null ? d.epochMs / 1000 : (d.timeOrigin ?? 0)) : 0;
        };
        const step = () => {
          const at = e.live.playheadAt;
          if (last && at !== last.at) {
            n++;
            if (e.live.residentRows === 0) empty++;
            const dt = (at - last.at) / 1000;
            const h = Math.abs(shown() - last.p - dt);
            if (window.__3dheat.useStore.getState().timeline.playing && h > hop) {
              hop = h;
              // Where the playhead was against the end of its data before the hop (0: held at the end).
              hopAt = { before: +(last.end - last.p).toFixed(3), after: +(end() - shown()).toFixed(3), at: Math.round(performance.now()), from: +last.p.toFixed(3), to: +shown().toFixed(3) };
            }
          }
          last = { at, p: shown(), end: end() };
          if (performance.now() - t0 < ms) requestAnimationFrame(step);
          else done({ n, empty, hop, hopAt });
        };
        requestAnimationFrame(step);
      }),
    ms,
  );

/** The recording a viewer would save of the session it watched: its hash and rows. */
const recording = (v) =>
  S(v, async () => {
    const r = await window.__live.recordingBytes();
    if (!r) return null;
    const d = await crypto.subtle.digest('SHA-256', r.bytes);
    return { hash: [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join(''), size: r.bytes.byteLength };
  });

let host;
try {
  host = await open('host', SERVER);
  const a = await open('member', REMOTE);
  await host.page.fill('.session-join input[autocomplete="nickname"]', 'Hosty');
  await host.page.getByTestId('session-host-here').click();
  check('the host is in', await until(host, () => window.__heat3dSession.store.getState().role === 'host'));
  check('a member is in', await admit(a, 'Ann', 'elevated'));

  // The host watches the game live (the Live button).
  await S(host, (url) => window.__live.connect(url), feed.url);
  check('the host watches the game live', await until(host, () => window.__live.useLive.getState().shownRows > 0, null, 60_000));
  check('the host is asked whether the others may see it, and until then they do not', (await until(host, () => !!document.querySelector('[data-testid="out-ask"]'), null, 20_000)) && !(await S(a, () => window.__live.useLive.getState().fromHost)));
  await host.page.getByTestId('out-yes').click();
  const memberLive = await until(a, () => window.__live.useLive.getState().fromHost && window.__live.useLive.getState().shownRows > 0, null, 60_000);
  check('the member watches it too, nothing pressed', memberLive);
  if (!memberLive) {
    // What the member has: its live state, and how its snapshot download went.
    console.log(
      await S(a, () =>
        JSON.stringify({
          live: { ...window.__live.useLive.getState(), sessions: Object.keys(window.__live.useLive.getState().sessions), feed: undefined },
          fetched: performance.getEntriesByType('resource').filter((r) => /\/a\//.test(r.name)).map((r) => [r.name.slice(-16), r.responseStatus, Math.round(r.duration)]),
          traffic: Object.keys(window.__heat3dSession.client.traffic.down),
        }),
      ),
    );
  }

  // Joining: the member's first rows may be a snapshot seconds old, played by itself until the session's line comes
  // (then it jumps to it once). Measured here; the steady watching after.
  const joinT0 = Date.now();
  const joined = await until(a, () => !!window.__heat3dSession.client.engine.sessionClock, null, 30_000);
  const near = joined && (await closeTo(a, 30_000));
  const joinS = (Date.now() - joinT0) / 1000;
  check('the member plays on the session\'s line, caught up, soon after its first rows', joined && near && joinS < 15, `in ${joinS.toFixed(1)} s (line ${joined}, within 3 s of the host's rows ${near})`);

  // A while of watching: how far the member is behind, and how it plays.
  const lags = [];
  const seconds = [];
  const plays = [];
  let atEnd = 0;
  const series = [];
  const end = Date.now() + SECONDS * 1000;
  const sampleFrames = frames(a, Math.min(12_000, SECONDS * 1000));
  while (Date.now() < end) {
    const [h, m] = await Promise.all([state(host), state(a)]);
    lags.push(Math.max(0, h.received - m.received));
    if (h.lastTime !== null && m.lastTime !== null) seconds.push(Math.max(0, h.lastTime - m.lastTime));
    // In the data's own time: each one's dataset counts from its own first row (`session/sharedTime.ts`).
    const abs = (x) => x.playhead + (x.epochMs !== null ? x.epochMs / 1000 : (x.origin ?? 0));
    plays.push(Math.abs(abs(h) + (m.at - h.at) / 1000 - abs(m)));
    series.push({ at: m.at, h: +abs(h).toFixed(2), m: +abs(m).toFixed(2), hEnd: h.newest, mEnd: m.newest, ...(TRACE ? { hp: h.pnow, mp: m.pnow, hDelay: +h.delay.toFixed(2), mDelay: +m.delay.toFixed(2), hLine: h.line, mLine: m.line, hVer: h.ver, mVer: m.ver, hFol: h.following, mFol: m.following } : {}) });
    // The member's playhead held at the end of the data it has (its rows not in yet).
    if (m.newest !== null && m.newest - m.playhead < 0.02) atEnd++;
    await wait(500);
  }
  const fr = await sampleFrames;
  const q = (arr, p) => [...arr].sort((x, y) => x - y)[Math.min(arr.length - 1, Math.floor(p * arr.length))] ?? 0;
  const hs = await state(host);
  // Where each one's dataset time counts from: the playheads compare only on the same origin.
  const ms = await state(a);
  console.log(`  time origin: host ${hs.origin} (epoch ${hs.epochMs}), member ${ms.origin} (epoch ${ms.epochMs})`);
  // Where they were apart, and what each one's view sync said about the play clock (printed when it failed).
  if (TRACE || q(plays, 0.9) >= 0.35 || fr.hop >= 0.3) {
    const worst = plays.indexOf(Math.max(...plays));
    if (TRACE) for (const x of series) console.log(`  ${JSON.stringify(x)}`);
    else console.log(`  samples around the widest gap: ${JSON.stringify(series.slice(Math.max(0, worst - 3), worst + 3))}`);
    const ev = (v) => S(v, (all) => ({ now: Math.round(performance.now()), ev: window.__heat3dSession.client.view.events.filter((x) => all || /play|resync|line|retime|clock/.test(x)).slice(all ? -200 : -40) }), TRACE);
    console.log(`  host view events: ${JSON.stringify(await ev(host))}`);
    console.log(`  member view events: ${JSON.stringify(await ev(a))}`);
  }
  console.log(`  member held at its data's end in ${atEnd} of ${plays.length} samples; rebuilt every ${ms.periodMs?.toFixed?.(0)} ms (build ${ms.buildMs?.toFixed?.(0)} ms), host every ${hs.periodMs?.toFixed?.(0)} ms; largest hop ${JSON.stringify(fr.hopAt)}`);
  check('the member stays close behind the host', q(seconds, 0.9) < 2, `behind p50 ${q(seconds, 0.5).toFixed(2)} s, p90 ${q(seconds, 0.9).toFixed(2)} s, max ${Math.max(...seconds).toFixed(2)} s (rows p90 ${q(lags, 0.9)})`);
  check('the member plays with the host (one clock)', q(plays, 0.9) < 0.35, `playhead apart p50 ${(q(plays, 0.5) * 1000).toFixed(0)} ms, p90 ${(q(plays, 0.9) * 1000).toFixed(0)} ms`);
  check('the member never draws a frame without data', fr.empty === 0 && fr.n > 0, `${fr.empty} of ${fr.n} frames empty`);
  check('the member\'s playhead does not hop', fr.hop < 0.3, `largest hop ${(fr.hop * 1000).toFixed(0)} ms`);
  check('the host plays behind the newest row by the relay margin', hs.delay > 1.5, `delay ${hs.delay.toFixed(2)} s`);

  // The bytes the member got, a second.
  const traffic = await S(a, () => window.__heat3dSession.client.traffic.down);
  const liveBytes = (traffic['view:live']?.bytes ?? 0) + (traffic['view:livi']?.bytes ?? 0);
  const perSecond = liveBytes / SECONDS;
  const stats = await S(host, () => ({ ...window.__liveFeed.liveFeedStats }));
  // What the host sent a second, by kind, and what the server refused (a refused live packet is a gap to ask for).
  const hostUp = await S(host, (sec) => Object.fromEntries(Object.entries(window.__heat3dSession.client.traffic.up).map(([k, v]) => [k, +(v.n / sec).toFixed(1)])), SECONDS);
  console.log(`  host sends a second: ${JSON.stringify(hostUp)}; refused: host ${JSON.stringify(await S(host, () => window.__refused))}, member ${JSON.stringify(await S(a, () => window.__refused))}`);
  check(`the live feed costs a member at most ${BUDGET_DOWN} B/s`, perSecond <= BUDGET_DOWN, `${Math.round(perSecond)} B/s; host sent ${stats.packets} packets, ${stats.resent} again, ${stats.snapshots} snapshots, ${stats.asks} asks`);

  // A member joining late: the snapshot, then the rows since.
  const b = await open('late', REMOTE);
  check('a late member is in', await admit(b, 'Bo', 'viewer'));
  const joinedAt = Date.now();
  const caught = await closeTo(b, 60_000);
  const [h2, b2] = await Promise.all([state(host), state(b)]);
  check('the late member catches up from a snapshot', caught && h2.lastTime - b2.lastTime < 3, `in ${((Date.now() - joinedAt) / 1000).toFixed(1)} s: ${b2.received} rows of ${h2.received}, ${(h2.lastTime - b2.lastTime).toFixed(2)} s behind`);

  // The line drops for three seconds: the member reconnects and asks for what it missed.
  line.drop(3000);
  await wait(3500);
  const back = await until(a, () => window.__heat3dSession.store.getState().state === 'joined', null, 30_000);
  const backAt = Date.now();
  const again = await closeTo(a, 60_000);
  const [h3, a3] = await Promise.all([state(host), state(a)]);
  check('after the line dropped, the member catches up', back && again && h3.lastTime - a3.lastTime < 3, `in ${((Date.now() - backAt) / 1000).toFixed(1)} s: ${a3.received} rows of ${h3.received}, ${(h3.lastTime - a3.lastTime).toFixed(2)} s behind`);

  // The game ends for the host (its feed stops), then the host stops watching: everyone keeps the session as a
  // replay, the same rows.
  await S(host, () => window.__live.disconnect());
  const final = (await state(host)).received;
  await until(a, (n) => window.__live.useLive.getState().sessions[window.__live.useLive.getState().watching]?.received >= n, final, 20_000);
  await until(b, (n) => window.__live.useLive.getState().sessions[window.__live.useLive.getState().watching]?.received >= n, final, 20_000);
  await S(host, () => window.__live.stopWatching(true));
  const settled = await until(a, () => window.__live.useLive.getState().watching === null, null, 20_000);
  await until(b, () => window.__live.useLive.getState().watching === null, null, 20_000);
  const [rh, ra, rb] = await Promise.all([recording(host), recording(a), recording(b)]);
  const same = (x, y) => !!x && !!y && x.hash === y.hash;
  check('the members leave live too, keeping the session as a replay', settled && (await S(a, () => !!window.__3dheat.useStore.getState().dataset)));
  check('each member has the host\'s session, to the byte', same(rh, ra) && same(rh, rb), JSON.stringify({ rows: final, host: rh?.size, member: ra?.size, late: rb?.size }));
  check('no page errors', errors.length === 0, errors.slice(0, 5).join(' | '));
} catch (e) {
  check('the smoke ran', false, e instanceof Error ? e.stack : String(e));
} finally {
  for (const b of browsers) await b.close().catch(() => undefined);
  server.kill();
  line.close();
  feed.stop();
  try {
    rmSync(work, { recursive: true, force: true });
  } catch {
    /* in use a moment longer */
  }
}
const failed = results.filter((r) => !r.ok).length;
console.log(failed ? `${failed} check(s) failed` : 'all checks passed');
process.exit(failed ? 1 : 0);
