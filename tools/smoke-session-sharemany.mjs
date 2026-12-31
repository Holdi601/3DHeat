/**
 * Sharing many matches, end to end, as people use it: the host loads a folder
 * of matches, a session's members join over a bad line (`net-impair.mjs`:
 * internet delay and jitter, loss and reordering as TCP shows them, a
 * bandwidth cap), the host is asked to share and says
 * yes, each member says yes to the download - and every member ends up with
 * every match the host has loaded, not just the first file.
 *
 * - The host's question and the members' download question name all the
 *   files ("N files"); the host's share shows its progress.
 * - The members' download shows its bytes; one member's connection drops in
 *   the middle of it (the proxy cuts every connection and refuses new ones
 *   for a few seconds): the download says so, goes on where it stopped once
 *   the line is back, and finishes.
 * - Every member loads the same matches (by name), the same rows and the
 *   same match list as the host, and the host is asked no more.
 * - The objectives: the host shows one match and stops its playback at a few
 *   times; each member (taking the host's change when asked, as people do)
 *   shows the same match's objectives in the same places, and its capture
 *   zones held by the same side, at the same time.
 *
 *   node tools/smoke-session-sharemany.mjs [--data DIR] [--matches N] [--rows N] [--members N]
 *        [--delay MS] [--jitter MS] [--loss P] [--burst P] [--mbit N] [--no-drop]
 *        [--shots DIR] [--lock FILE] [--gpu] [--edge] [--watch] [--late]
 *
 * Without `--data`: N synthetic matches with capture zones (`synthetic-matches.mjs`, made up,
 * no game's data).
 * Needs the dev server (APP, default http://127.0.0.1:5331/) and the server binary
 * (HEAT3D_SERVE_BIN: `3dheat.exe`). Headless Chromium; no window opens. Exits 1 when a check fails.
 */
import { apart, motionOf, playState, sample } from './playback-motion.mjs';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from './browser-guard.mjs';
import { impair } from './net-impair.mjs';
import { writeSyntheticMatches } from './synthetic-matches.mjs';
import { serveBin } from './serve-bin.mjs';
import { ownAppEnv, RELAY_OFF } from './own-app-env.mjs';
import { tickAgreement } from './share-agree.mjs';

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
};
const APP = process.env.APP ?? 'http://127.0.0.1:5331/';
/** `--app EXE`: the desktop app hosts (its own session server, its window the host; `<exe dir>/web` its pages). */
const APP_EXE = arg('app', '');
if (APP_EXE && !existsSync(APP_EXE)) throw new Error(`no app at ${APP_EXE}`);
// The session server built from this checkout (or HEAT3D_SERVE_BIN): tools/serve-bin.mjs.
const BIN = APP_EXE ? null : serveBin();
/** While a game runs: the app's window hidden and never focused (HEAT3D_HIDDEN_WINDOW), its timings not counted. */
const HIDDEN = process.argv.includes('--hidden');
const SHOTS = arg('shots', '');
const MEMBERS = Number(arg('members', '2'));
const DELAY = Number(arg('delay', '50'));
const JITTER = Number(arg('jitter', '100'));
const LOSS = Number(arg('loss', '0.03'));
const BURST = Number(arg('burst', '0.02'));
const MBIT = Number(arg('mbit', '80'));
const DROP = !process.argv.includes('--no-drop');
const GPU = process.argv.includes('--gpu');
const EDGE = process.argv.includes('--edge');
const WATCH = process.argv.includes('--watch') || !!process.env.DEBUG_NET;
const LATE = process.argv.includes('--late');
const LOCK = arg('lock', '');
/** The app hosts on its own port, over TLS (its certificate made for this PC). */
const APP_PORT = 7878;
const PORT = APP_EXE ? APP_PORT : 7990 + Math.floor(Math.random() * 30);
const SERVER = APP_EXE ? `https://127.0.0.1:${PORT}` : `http://127.0.0.1:${PORT}`;
const PASSWORD = 'a share many smoke password';
const work = mkdtempSync(join(tmpdir(), 'heat3d-sharemany-'));
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` - ${detail}` : ''}`);
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------ the one browser/app run per machine
if (LOCK) {
  // Taken the moment it is free (created only if nobody else did), or once it is older than 20 minutes.
  for (;;) {
    try {
      writeFileSync(LOCK, `smoke-session-sharemany ${new Date().toISOString()}`, { flag: 'wx' });
      break;
    } catch {
      try {
        if (Date.now() - statSync(LOCK).mtimeMs > 20 * 60_000) {
          writeFileSync(LOCK, `smoke-session-sharemany ${new Date().toISOString()}`);
          break;
        }
      } catch {
        continue;
      }
      await wait(500);
    }
  }
}

// ------------------------------------------------------------ the data
let dataDir = arg('data', '');
if (!dataDir) {
  dataDir = join(work, 'matches');
  await writeSyntheticMatches(dataDir, Number(arg('matches', '10')), Number(arg('rows', '20000')), { objectives: true });
}
dataDir = resolve(dataDir);
const files = readdirSync(dataDir)
  .filter((f) => !f.startsWith('.'))
  .map((f) => join(dataDir, f))
  .filter((f) => statSync(f).isFile());
const totalBytes = files.reduce((n, f) => n + statSync(f).size, 0);
console.log(`${files.length} files, ${(totalBytes / 2 ** 20).toFixed(0)} MiB`);

// ------------------------------------------------------------ the bad line the members are on
const line = await impair({ target: PORT, delay: DELAY, jitter: JITTER, loss: LOSS, burst: BURST, mbit: MBIT });
const REMOTE = `${APP_EXE ? 'https' : 'http'}://127.0.0.1:${line.port}`;

// ------------------------------------------------------------ the server
const state = join(work, 'state');
mkdirSync(state, { recursive: true });
const server = APP_EXE ? null : spawn(
  BIN,
  ['serve', '--plain-http', '--port', String(PORT), '--test-cost', '--password-env', 'HEAT3D_SMOKE_PW', '--allow-origin', new URL(APP).origin, '--state-dir', state, '--name', 'Share many smoke', '--max-per-addr', '16', '--no-update-check'],
  { env: { ...process.env, HEAT3D_SMOKE_PW: PASSWORD }, stdio: ['ignore', 'pipe', 'pipe'] },
);
server?.stderr.on('data', (d) => process.stderr.write(`[server] ${d}`));
if (server) {
  let up = false;
  for (let i = 0; i < 100 && !up; i++) {
    try {
      up = (await fetch(`${SERVER}/session.json`)).ok;
    } catch {
      await wait(100);
    }
  }
  check('server answers', up);
}

// ------------------------------------------------------------ the app as the host (`--app`)
const appProcs = [];
/** The app, started with WebView2's DevTools port and folders of its own; its page driven as the host's. */
async function openApp(label) {
  const cdpPort = 9440 + Math.floor(Math.random() * 40);
  const dir = join(work, label);
  mkdirSync(join(dir, 'levels'), { recursive: true });
  const proc = spawn(APP_EXE, [], {
    env: {
      ...ownAppEnv(dir),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `${RELAY_OFF} --remote-debugging-port=${cdpPort} --disable-features=CalculateNativeWinOcclusion --disable-renderer-backgrounding --disable-background-timer-throttling`,
      HEAT3D_LEVELS: join(dir, 'levels'),
      ...(HIDDEN ? { HEAT3D_HIDDEN_WINDOW: '1' } : {}),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  appProcs.push(proc);
  let log = '';
  proc.stdout.on('data', (d) => (log += d));
  proc.stderr.on('data', (d) => (log += d));
  let browser = null;
  for (const until = Date.now() + 120_000; !browser && Date.now() < until; ) {
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdpPort}`).catch(() => null);
    if (!browser) await wait(250);
  }
  if (!browser) throw new Error(`the app's DevTools port did not open: ${log.slice(-800)}`);
  browsers.push(browser);
  let page = null;
  for (let i = 0; i < 300 && !page; i++) {
    page = browser.contexts().flatMap((c) => c.pages()).find((p) => /^http:\/\/127\.0\.0\.1:\d+\/(\?.*)?$/.test(p.url())) ?? null;
    if (!page) await wait(100);
  }
  if (!page) throw new Error("the app's page did not open");
  page.on('pageerror', (e) => errors.push(`${label}: ${e.message} (${(e.stack ?? '').split(String.fromCharCode(10)).slice(1, 3).join(' ').trim()})`));
  page.on('console', (m) => m.type() === 'error' && !/WebSocket|Failed to load resource|favicon|net::ERR/.test(m.text()) && errors.push(`${label}: ${m.text()}`));
  await page.waitForFunction(() => !!window.__heat3dSession?.client?.engine && !!window.__heat3dSession?.viewer && !!window.__heat3dNative, null, { timeout: 180_000 });
  return { label, page, ctx: page.context(), cdp: null, stuck: 0, log: () => log };
}
/** Files given to the app's page as a person picks them (a file input), then dropped on the view. */
async function appPick(v, paths) {
  await S(v, () => {
    document.getElementById('__probe_files')?.remove();
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.id = '__probe_files';
    input.style.display = 'none';
    document.body.appendChild(input);
  });
  const cdp = await v.ctx.newCDPSession(v.page);
  const { root } = await cdp.send('DOM.getDocument');
  const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: '#__probe_files' });
  await cdp.send('DOM.setFileInputFiles', { nodeId, files: paths });
  await S(v, () => {
    const input = document.getElementById('__probe_files');
    const dt = new DataTransfer();
    for (const f of input.files) dt.items.add(f);
    const stage = document.querySelector('.stage');
    stage.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true }));
    stage.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
  });
}

// ------------------------------------------------------------ the browsers: one each, as on their own machines
const browsers = [];
const errors = [];
async function open(label, serverUrl) {
  const browser = await chromium.launch({
    ...(EDGE ? { channel: 'msedge' } : {}),
    // Software drawing by default (no window, any machine); `--gpu` draws on the graphics card, as members do
    // (a pick of a gigabyte and more needs it).
    args: [...(GPU ? ['--use-angle=d3d11', '--enable-gpu'] : ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']), '--ignore-gpu-blocklist', '--renderer-process-limit=2', '--num-raster-threads=2'],
  });
  browsers.push(browser);
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(`${label}: ${e.message} (${(e.stack ?? '').split(String.fromCharCode(10)).slice(1, 3).join(' ').trim()}, ${new Date().toISOString().slice(11, 19)})`));
  page.on('crash', () => {
    errors.push(`${label}: the page crashed`);
    console.log(`  (${label}: the page crashed)`);
  });
  page.on('console', (m) => m.type() === 'error' && !/WebSocket|Failed to load resource|favicon|net::ERR/.test(m.text()) && errors.push(`${label}: ${m.text()} (${(m.location()?.url ?? '').split('/').pop()}:${m.location()?.lineNumber ?? ''}, ${new Date().toISOString().slice(11, 19)})`));
  if (process.env.DEBUG_NET) {
    page.on('response', (r) => /\/a\/[0-9a-f]{64}/.test(r.url()) && console.log(`  [${label}] ${r.status()} ${r.url().slice(-12)} ${r.request().headers().range ?? ''} ${new Date().toISOString().slice(11, 23)}`));
    page.on('requestfailed', (r) => /\/a\//.test(r.url()) && console.log(`  [${label}] failed ${r.url().slice(-12)} ${r.failure()?.errorText}`));
  }
  // Hosted by the app: the pages its server serves (the same build as its own); else the dev server's, pointed at the server.
  await page.goto(APP_EXE ? `${serverUrl}/#join` : `${APP}?backend=webgl2&session=${encodeURIComponent(serverUrl)}#join`, { waitUntil: 'commit', timeout: 180_000 });
  await page.waitForFunction(() => !!window.__heat3dSession?.room && !!window.__heat3dSession?.client?.engine && !!window.__heat3dSession?.viewer, null, { timeout: 600_000 });
  // --watch: a page that stops answering is paused, to show where its main thread is.
  let cdp = null;
  if (WATCH) {
    cdp = await ctx.newCDPSession(page);
    await cdp.send('Debugger.enable');
  }
  return { label, page, ctx, cdp, stuck: 0 };
}
/** A page call; a page that hangs (a busy main thread, a lost renderer) fails it after two minutes rather than the run. */
const S = (v, fn, a, ms = 120_000) => {
  let timer;
  return Promise.race([v.page.evaluate(fn, a), new Promise((_, no) => (timer = setTimeout(() => no(new Error(`${v.label} did not answer in ${ms / 1000} s`)), ms)))]).finally(() => clearTimeout(timer));
};
const shot = async (v, name) => SHOTS && (await v.page.screenshot({ path: join(SHOTS, `${name}.png`), timeout: 15_000 }).catch((e) => console.log(`  (no picture ${name}: ${String(e).split('\n')[0]})`)));
const until = async (v, fn, a, ms = 30_000) => {
  const t0 = Date.now();
  try {
    await v.page.waitForFunction(fn, a, { timeout: ms, polling: 250 });
    return true;
  } catch (e) {
    if (!/Timeout/i.test(String(e)) || Date.now() - t0 < ms - 1000) console.log(`  (${v.label}: ${String(e).split('\n')[0]})`);
    return false;
  }
};
const okConfirms = async (v) => {
  for (let i = 0; i < 4; i++) {
    await wait(400);
    await tickAgreement(v.page);
    const b = v.page.locator('.confirm .dialog-actions button.primary');
    if (await b.isVisible().catch(() => false)) await b.click();
  }
};
/** What a page has loaded: its matches by name, its rows, its match list (the app's own store: importing its URL from the page gets a second copy). */
const loaded = (v) =>
  S(v, async () => {
    const useStore = window.__heat3dSession.viewer;
    const matchesOf = window.__heat3dSession.matchesOf;
    const ds = useStore.getState().dataset;
    if (!ds) return null;
    return { matches: [...ds.sessionLabels].sort(), rows: ds.count, list: matchesOf(ds).entries.length };
  });

/** What a viewer that has not loaded the data shows instead: the load card, the load, the room, the hand-over. */
const whyNotLoaded = (v) =>
  S(v, () => {
    const st = window.__heat3dSession.viewer.getState();
    const go = document.querySelector('[data-testid=load-card-go]');
    const card = go?.closest('[class*=card]') ?? go?.parentElement;
    const r = window.__heat3dSession.room.useMemberRoom.getState();
    return JSON.stringify({ load: st.load, card: go ? { disabled: go.disabled, text: (card?.textContent ?? '').slice(0, 400) } : null, room: { status: r.status, error: r.error, progress: r.progress }, source: document.querySelector('.sidebar')?.textContent?.slice(0, 300) ?? null });
  }, null, 20_000).catch((e) => String(e));

/** What a viewer shows of the objectives: which matches', where each one is, and its zones' owners at its playhead. */
const objectivesShown = (v) =>
  S(v, () => {
    const e = window.__heat3dSession.client.engine;
    const src = e?.objectivesShown ?? [];
    return {
      matches: src.map((s) => s.match),
      places: src.map((s) => s.objectives.map((o) => `${o.type}:${o.letter || o.name}@${o.position.map((x) => Math.round(x)).join(',')}`).join(';')),
      zones: e?.objectiveStateShown ?? '',
      // The zones are those of the last frame drawn: read only once it was drawn at the playhead.
      zonesAt: e?.objectiveStateAt ?? NaN,
      playhead: window.__heat3dSession.viewer.getState().timeline.playhead,
    };
  });
/** A member takes what the host changed when it is asked (the sync card), as people do. */
async function takeHostChanges(v) {
  const b = v.page.locator('.session-sync-card button.primary');
  if (await b.first().isVisible().catch(() => false)) await b.first().click().catch(() => undefined);
}

/**
 * The host shows one match and stops at three times; every member must show the same objectives
 * in the same places with the same zone owners at the same time.
 */
async function objectivesSame(host, members, hostHas) {
  if (!hostHas || hostHas.matches.length < 2) return;
  const match = hostHas.matches[1];
  await S(host, (name) => {
    const st = window.__heat3dSession.viewer.getState();
    st.setPlaying(false);
    st.patchTeam({ session: st.dataset.sessionLabels.indexOf(name) });
  }, match);
  const range = await S(host, () => window.__heat3dSession.viewer.getState().dataset.timeRange);
  for (const f of [0.25, 0.55, 0.85]) {
    const t = range[0] + f * (range[1] - range[0]);
    await S(host, (x) => window.__heat3dSession.viewer.getState().seek(x), t);
    let want = null;
    for (let i = 0; i < 40; i++) {
      want = await objectivesShown(host);
      if (want.matches.length === 1 && want.zones && Math.abs(want.playhead - t) < 0.01 && Math.abs(want.zonesAt - t) < 0.01) break;
      await wait(500);
    }
    const shows = !!want && want.matches.length === 1 && want.places[0].length > 0;
    check(`the host shows one match's objectives at ${f}`, shows, JSON.stringify(want).slice(0, 300));
    for (const v of members) {
      let got = null;
      let same = false;
      for (let i = 0; i < 60 && !same; i++) {
        await takeHostChanges(v);
        got = await objectivesShown(v);
        same = JSON.stringify([got.matches, got.places, got.zones]) === JSON.stringify([want?.matches, want?.places, want?.zones]) && Math.abs(got.playhead - t) < 0.5 && Math.abs(got.zonesAt - want.zonesAt) < 1e-3;
        if (!same) await wait(500);
      }
      check(`${v.label}: the same objectives, places and zone owners as the host at ${f}`, same, JSON.stringify({ host: want && [want.matches, want.zones, want.playhead, want.zonesAt], member: got && [got.matches, got.zones, got.playhead, got.zonesAt] }).slice(0, 400));
    }
  }
  await shot(members[0], '07-member-objectives');
  await shot(host, '07-host-objectives');
}

/**
 * Playing the loaded matches together over the bad line: one clock for everyone. Each viewer's playhead,
 * a frame at a time for a few seconds: how evenly it moves (the largest hop: a frame that moved the time more
 * or less than its length at the speed, in ms of the clock), its frame times, and where it stands against the
 * server's clock (data time less speed x server time: the same for everyone on one clock). Then the host drags
 * the timeline while paused: the members follow as it drags and end where it let go. Nobody is asked anything.
 */
/** Each viewer's view as the host's digest says it (slices hashed, play state) and the shared layers. */
const digestOf = (v) => S(v, () => {
  const c = window.__heat3dSession.client;
  const d = c.view.digest();
  return { h: d.h, data: d.data, own: [...c.view.own], seq: window.__heat3dSession.store.getState().seq, docs: c.sync?.confirmedHashes() ?? {} };
});

/**
 * Self-healing: after a change has settled, every member's digest is the host's (each slice, the data, the
 * shared layers), but for the parts a member keeps to itself. Waits up to `ms` for it.
 */
async function digestSame(host, members, what, ms = 8000) {
  const t0 = Date.now();
  let diff = [];
  for (;;) {
    const h = await digestOf(host);
    diff = [];
    for (const v of members) {
      const m = await digestOf(v);
      const keys = Object.keys(h.h).filter((k) => !m.own.includes(k) && m.h[k] !== h.h[k]);
      const docs = Object.keys(h.docs).filter((k) => m.docs[k] !== h.docs[k]);
      if (keys.length || docs.length || m.data !== h.data || m.seq !== h.seq) diff.push({ who: v.label, keys, docs, data: m.data === h.data, seq: [m.seq, h.seq] });
    }
    if (!diff.length || Date.now() - t0 > ms) break;
    await wait(500);
  }
  check(`every member's view is the host's, digest for digest (${what})`, !diff.length, JSON.stringify(diff));
  if (diff.length) {
    console.log(`  host digests: ${await S(host, () => window.__heat3dSession.client.view.digests)}, lines: ${await S(host, () => JSON.stringify(window.__heat3dSession.viewer.getState().lines))}`);
    for (const v of members) console.log(`  ${v.label}: lines ${await S(v, () => JSON.stringify(window.__heat3dSession.viewer.getState().lines))}, events ${JSON.stringify(await S(v, () => window.__heat3dSession.client.view.events.slice(-12)))}`);
  }
}

/** How often each member found itself out of step and took the host's view again, and why. */
async function resyncCount(all) {
  const r = [];
  for (const v of all) r.push({ who: v.label, ...(await S(v, () => ({ resyncs: window.__heat3dSession.client.view.resyncs.map((x) => x.why), eased: window.__heat3dSession.client.view.eased, digests: window.__heat3dSession.client.view.digests }))) });
  console.log(`resyncs: ${JSON.stringify(r)}`);
  return r;
}

async function playbackSmooth(host, members) {
  const all = [host, ...members];
  for (const v of members) await S(v, () => {
    window.__asked = 0;
    clearInterval(window.__askedI);
    window.__askedI = setInterval(() => { if (document.querySelector('.session-sync-card')) window.__asked++; }, 50);
  });
  await S(host, () => {
    const st = window.__heat3dSession.viewer.getState();
    st.setMode('team');
    st.patchTimeline({ mode: 'play', speed: 8, loop: true });
    st.seek(st.dataset.timeRange[0] + 30);
    st.setPlaying(true);
  });
  await wait(4000);
  const runs = await Promise.all(all.map((v) => S(v, sample, 8000)));
  const motion = runs.map(motionOf);
  const gap = apart(motion);
  console.log(`playback over the bad line: ${JSON.stringify(motion.map((m, i) => ({ who: all[i].label, hopMs: m.hopMs, p99: m.p99, max: m.max, frames: m.frames, apartMs: gap[i] })))}`);
  check("playing together, every clock within one frame of the host's (17 ms)", gap.every((d) => Math.abs(d) <= 17), JSON.stringify(gap));
  await digestSame(host, members, 'playing');
  check("playing together, every viewer's playhead moves evenly (no frame jumps it by more than 25 ms of the clock)", motion.every((m) => m.hopMs <= 25 && m.frames > 30), JSON.stringify(motion.map(({ line, ...m }) => m)));
  const same = gap.every((d) => Math.abs(d) <= 60);
  check('playing together, everyone shows the same moment (within 60 ms of the clock)', same, JSON.stringify(gap));
  if (!same || motion.some((m) => m.hopMs > 25)) for (let i = 0; i < all.length; i++) console.log(`  ${all[i].label} plays: ${JSON.stringify(playState(runs[i]))}`);
  // Paused, the host drags the timeline back and forth.
  await S(host, () => window.__heat3dSession.viewer.getState().setPlaying(false));
  await wait(1500);
  for (const v of members) await S(v, () => {
    window.__drag = [];
    clearInterval(window.__dragI);
    window.__dragI = setInterval(() => window.__drag.push(window.__heat3dSession.client.engine.live.playhead), 40);
  });
  // The path in parts of the range played (a short synthetic match or a long real one), inside it.
  const [t0, t1] = await S(host, () => window.__heat3dSession.viewer.getState().dataset.timeRange);
  const at = (f) => t0 + f * Math.min(t1 - t0, 200);
  const path = [0.3, 0.375, 0.475, 0.6, 0.75, 0.9, 0.75, 0.6, 0.45, 0.35, 0.425, 0.55, 0.6675].map(at);
  for (const x of path) {
    await S(host, (x) => window.__heat3dSession.viewer.getState().seek(x), x);
    await wait(70);
  }
  await wait(2500);
  for (const v of members) {
    const d = await S(v, () => { clearInterval(window.__dragI); return window.__drag; });
    const moves = d.filter((x, i) => i && Math.abs(x - d[i - 1]) > 1e-3).length;
    const peak = Math.max(...d);
    const end = await S(v, () => window.__heat3dSession.client.engine.live.playhead);
    const back = d.slice(d.indexOf(peak)).some((x) => x < at(0.55));
    check(`${v.label} follows the host's drag of the timeline as it drags (both ways), and ends where it let go`, moves >= 6 && peak > at(0.7) && back && Math.abs(end - path[path.length - 1]) < 1e-3, JSON.stringify({ moves, peak: peak - t0, back, end: end - t0, want: path[path.length - 1] - t0 }));
  }
  const asked = [];
  for (const v of members) asked.push(await S(v, () => { clearInterval(window.__askedI); return window.__asked; }));
  check('in full sync nobody was asked anything ("Apply too" never showed)', asked.every((x) => x === 0), JSON.stringify(asked));
  await digestSame(host, members, 'after the drag');
  await shot(members[0], '08-member-played');
}

try {
  const host = APP_EXE ? await openApp('app') : await open('host', SERVER);
  const watched = [host];
  // --watch: every 15 s, where each page is (download, load, matches, heap) and the server's memory.
  const ticker = WATCH
    ? setInterval(() => {
        const at = new Date().toISOString().slice(11, 19);
        for (const v of watched)
          void S(v, () => {
            const st = window.__heat3dSession.viewer.getState();
            const p = window.__heat3dSession.room.useMemberRoom.getState().progress;
            const heap = performance.memory ? Math.round(performance.memory.usedJSHeapSize / 2 ** 20) : -1;
            return JSON.stringify({ p: p && { done: p.done, all: p.all, mb: Math.round((p.bytes ?? 0) / 2 ** 20), retrying: p.retrying }, load: st.load.active && [st.load.label, st.load.fraction, st.load.rowsSoFar], matches: st.dataset?.sessionLabels.length ?? 0, heap });
          }, null, 10_000)
            .then((x) => console.log(`  ${at} [${v.label}] ${x}`))
            .catch((e) => {
              console.log(`  ${at} [${v.label}] ${String(e).split('\n')[0]}`);
              if (!v.cdp || v.stuck++ % 4) return;
              v.cdp.once('Debugger.paused', (ev) => {
                const where = ev.callFrames.slice(0, 18).map((f) => `${f.functionName || '(anon)'} ${f.url.replace(/^.*\/src\//, 'src/').replace(/\?.*$/, '')}:${f.location.lineNumber + 1}`);
                console.log(`  ${at} [${v.label}] stuck in:\n    ${where.join('\n    ')}`);
                void v.cdp.send('Debugger.resume').catch(() => undefined);
              });
              void v.cdp.send('Debugger.pause').catch((x) => console.log(`  (pause: ${String(x).split('\n')[0]})`));
            });
        const mem = spawnSync('tasklist', ['/FI', 'IMAGENAME eq 3dheat.exe', '/FO', 'CSV', '/NH'], { encoding: 'utf8' }).stdout.trim().split('\n').map((l) => l.split('","').pop()?.replace(/"/g, '')).join(' + ');
        console.log(`  ${at} [server] ${mem}`);
      }, 15_000)
    : null;
  ticker?.unref();
  if (APP_EXE) {
    // The app hosts by itself (its window joins its own session as the host); the password from its panel.
    check('the host is in, as the host (the app hosts by itself)', await until(host, () => window.__heat3dSession.store.getState().state === 'joined' && window.__heat3dSession.store.getState().role === 'host', null, 60_000), host.log().slice(-600));
    await S(host, () => window.__heat3dSession.store.getState().setPanel(true));
    await host.page.getByTestId('invite-password').fill(PASSWORD);
    await host.page.getByRole('button', { name: 'Set', exact: true }).first().click();
    check('the password is set from the app', await until(host, () => !!window.__heat3dSession.store.getState().info?.passwordSet));
    await S(host, () => window.__heat3dSession.store.getState().setPanel(false));
  } else {
    await host.page.fill('.session-join input[autocomplete="nickname"]', 'Hosty');
    await host.page.getByTestId('session-host-here').click();
    check('the host is in, as the host', await until(host, () => window.__heat3dSession.store.getState().role === 'host'));
  }

  // ---------------------------------------------- the host loads the folder (Open files, Load)
  host.page.on('filechooser', (fc) => void fc.setFiles(files).catch((e) => console.log('setFiles', e.message)));
  if (APP_EXE) await appPick(host, files);
  else await host.page.getByRole('button', { name: /^Open files/ }).first().click();
  const loadBtn = host.page.locator('[data-testid=load-card-go], .sidebar button.primary:text-matches("^Load")').first();
  await loadBtn.waitFor({ timeout: 300_000 });
  await host.page.waitForFunction(() => !document.querySelector('[data-testid=load-card-go]')?.disabled, null, { timeout: 300_000 }).catch(() => undefined);
  await loadBtn.click();
  const hostHas = (await until(host, () => !!window.__heat3dSession.viewer.getState().dataset && !window.__heat3dSession.viewer.getState().load.active, null, 1_800_000)) ? await loaded(host) : null;
  check('the host loads every match of the folder', !!hostHas && hostHas.matches.length >= 2, JSON.stringify(hostHas && { matches: hostHas.matches.length, rows: hostHas.rows }));
  await shot(host, '01-host-loaded');

  // ---------------------------------------------- members join over the slow line
  const members = [];
  for (let i = 0; i < MEMBERS; i++) {
    const v = await open(`member${i + 1}`, REMOTE);
    await v.page.fill('.session-join input[autocomplete="nickname"]', `Member ${i + 1}`);
    await v.page.fill('.session-join input[type="password"]', PASSWORD);
    await v.page.locator('.session-join button[type="submit"]').click();
    members.push(v);
    watched.push(v);
  }
  check('the members wait for the host', await until(host, (n) => window.__heat3dSession.store.getState().waiting.length === n, MEMBERS));
  // The waiting room is in the session panel (the app's host closed it after setting the password).
  await S(host, () => window.__heat3dSession.store.getState().setPanel(true));
  for (let i = 0; i < MEMBERS; i++) {
    await host.page.locator('.session-sec button.primary.small', { hasText: /Let in/ }).first().click();
    await wait(500);
  }
  for (const v of members) check(`${v.label} is in`, await until(v, () => window.__heat3dSession.store.getState().state === 'joined'));

  // ---------------------------------------------- the host is asked and shares
  const nFiles = files.length;
  check('the host is asked to share the data, all of its files', await until(host, (n) => new RegExp(`\\(${n} files\\)`).test(document.querySelector('[data-testid="room-host-ask"]')?.textContent ?? ''), nFiles, 60_000), await S(host, () => document.querySelector('[data-testid="room-host-ask"]')?.textContent ?? ''));
  await shot(host, '02-host-asked');
  // The host's progress card may be up for a moment only (a fast disk, this machine's server): watched from before the press.
  await S(host, () => {
    window.__sawPublishing = false;
    new MutationObserver(() => {
      if (document.querySelector('[data-testid="room-host-publishing"] progress')) window.__sawPublishing = true;
    }).observe(document.body, { childList: true, subtree: true });
  });
  await tickAgreement(host.page);
  await host.page.getByTestId('room-host-share').click();
  await okConfirms(host);
  check('the host published every file and their list', await until(host, (n) => {
    const r = window.__heat3dSession.room.useRoom.getState().doc;
    return r.offers.some((o) => o.kind === 'data' && o.files === n);
  }, nFiles, 600_000), JSON.stringify(await S(host, () => window.__heat3dSession.room.useRoom.getState().doc.offers)));
  check("the host's share showed its progress", await S(host, () => window.__sawPublishing));

  // ---------------------------------------------- members download
  for (const v of members) {
    check(`${v.label} is asked to download all ${nFiles} files`, await until(v, (n) => new RegExp(`\\(${n} files\\)`).test(document.querySelector('[data-testid="room-member-ask"]')?.textContent ?? ''), nFiles, 60_000), await S(v, () => document.querySelector('[data-testid="room-member-ask"]')?.textContent ?? ''));
  }
  await shot(members[0], '03-member-asked');
  const t0 = Date.now();
  for (const v of members) await v.page.getByTestId('room-member-yes').click();
  check('the download shows its bytes', await until(members[0], () => /of/.test(document.querySelector('[data-testid="room-member-progress"]')?.textContent ?? '') && !!document.querySelector('[data-testid="room-member-progress"] progress'), null, 60_000));
  await shot(members[0], '04-member-downloading');
  if (DROP) {
    // A third of the way: the line drops for five seconds.
    await until(members[0], () => {
      const p = window.__heat3dSession.room.useMemberRoom.getState().progress;
      return !!p && p.total > 0 && p.bytes > p.total / 3;
    }, null, 600_000);
    const before = await S(members[0], () => window.__heat3dSession.room.useMemberRoom.getState().progress);
    line.drop(5000);
    check('the member is told the connection dropped and the download waits', await until(members[0], () => !!document.querySelector('[data-testid="room-member-retrying"]'), null, 20_000));
    await shot(members[0], '05-member-retrying');
    const after = await until(members[0], (b) => {
      const p = window.__heat3dSession.room.useMemberRoom.getState().progress;
      return !p || (p.bytes > b && !p.retrying);
    }, before?.bytes ?? 0, 120_000);
    check('the download goes on where it stopped once the line is back', after);
  }
  for (const v of members) {
    const ok = await until(v, (n) => {
      const useStore = window.__heat3dSession.viewer;
      const ds = useStore.getState().dataset;
      return !!ds && !useStore.getState().load.active && ds.sessionLabels.length === n;
    }, hostHas?.matches.length ?? 0, 1_200_000);
    const got = await loaded(v);
    if (!ok) console.log(`  ${v.label} has not loaded: ${await whyNotLoaded(v)}`);
    check(`${v.label} has every match the host has (${hostHas?.matches.length})`, ok && JSON.stringify(got?.matches) === JSON.stringify(hostHas?.matches), JSON.stringify(got && { matches: got.matches.length, rows: got.rows }));
    check(`${v.label}: the same rows and the same match list`, !!got && got.rows === hostHas?.rows && got.list === hostHas?.list, JSON.stringify({ got: got && [got.rows, got.list], host: hostHas && [hostHas.rows, hostHas.list] }));
    check(`${v.label}: the room says it has the data`, await until(v, () => {
      const r = window.__heat3dSession.room;
      const n = r.useRoom.getState().doc.needs.find((x) => x.kind === 'data');
      return !!n && r.useMemberRoom.getState().status[n.id] === 'have';
    }, null, 180_000), await S(v, () => {
      const r = window.__heat3dSession.room;
      const n = r.useRoom.getState().doc.needs.find((x) => x.kind === 'data');
      return JSON.stringify({ need: n?.id, here: r.loadedDataNeed(), status: n && r.useMemberRoom.getState().status[n.id] });
    }));
  }
  console.log(`download and load: ${((Date.now() - t0) / 1000).toFixed(1)} s for ${(totalBytes / 2 ** 20).toFixed(0)} MiB at ${MBIT} Mbit/s, ${DELAY}+${JITTER} ms, loss ${LOSS}, bursts ${BURST} (${JSON.stringify(line.stats)})`);
  await shot(members[0], '06-member-loaded');
  check('the host is asked no more', await until(host, () => !document.querySelector('[data-testid="room-host-ask"]'), null, 30_000));
  if (LATE) {
    // ---------------------------------------------- one more joins late, over the same bad line
    const v = await open('late', REMOTE);
    watched.push(v);
    await v.page.fill('.session-join input[autocomplete="nickname"]', 'Late');
    await v.page.fill('.session-join input[type="password"]', PASSWORD);
    await v.page.locator('.session-join button[type="submit"]').click();
    check('the late member waits for the host', await until(host, () => window.__heat3dSession.store.getState().waiting.length === 1));
    await S(host, () => window.__heat3dSession.store.getState().setPanel(true));
    await host.page.locator('.session-sec button.primary.small', { hasText: /Let in/ }).first().click();
    check('the late member is in', await until(v, () => window.__heat3dSession.store.getState().state === 'joined'));
    // The files are on the server already: the late one is offered them as they are.
    check(`the late member is asked to download all ${nFiles} files`, await until(v, (n) => new RegExp(`\\(${n} files\\)`).test(document.querySelector('[data-testid="room-member-ask"]')?.textContent ?? ''), nFiles, 120_000), await S(v, () => document.querySelector('[data-testid="room-member-ask"]')?.textContent ?? ''));
    const tl = Date.now();
    await v.page.getByTestId('room-member-yes').click();
    const ok = await until(v, (n) => {
      const st = window.__heat3dSession.viewer.getState();
      return !!st.dataset && !st.load.active && st.dataset.sessionLabels.length === n;
    }, hostHas?.matches.length ?? 0, 1_200_000);
    const got = await loaded(v);
    if (!ok) console.log(`  late has not loaded: ${await whyNotLoaded(v)}`);
    check(`the late member has every match the host has (${hostHas?.matches.length})`, ok && JSON.stringify(got?.matches) === JSON.stringify(hostHas?.matches) && got?.rows === hostHas?.rows && got?.list === hostHas?.list, JSON.stringify(got && { matches: got.matches.length, rows: got.rows, list: got.list }));
    console.log(`late member: download and load ${((Date.now() - tl) / 1000).toFixed(1)} s`);
    check('the host was not asked again for the late member', !(await S(host, () => !!document.querySelector('[data-testid="room-host-ask"]'))));
    members.push(v);
  }
  if (ticker) clearInterval(ticker);
  await objectivesSame(host, members, hostHas);
  await digestSame(host, members, 'data shared and loaded');
  await playbackSmooth(host, members);
  const rs = await resyncCount([host, ...members]);
  // The host never; a member only where something was lost (the dropped line) or missed while it joined.
  check('self-healing: the host never resyncs, a member at most a few times (lost on the dropped line)', rs[0].resyncs.length === 0 && rs.slice(1).every((x) => x.resyncs.length <= 3), JSON.stringify(rs));
  check('no page errors', errors.length === 0, errors.slice(0, 5).join(' | '));
} catch (e) {
  check('the run finished', false, e instanceof Error ? e.stack : String(e));
} finally {
  for (const b of browsers) await b.close().catch(() => undefined);
  server?.kill();
  for (const p of appProcs) await new Promise((r) => spawn('taskkill', ['/PID', String(p.pid), '/T', '/F']).on('exit', r));
  await line.close();
  await wait(500);
  rmSync(work, { recursive: true, force: true });
  if (LOCK) rmSync(LOCK, { force: true });
}
const failed = results.filter((r) => !r.ok);
console.log(`${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
