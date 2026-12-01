/**
 * Sharing many matches, end to end, as people use it: the host loads a folder
 * of matches, a session's members join over a slow line (a proxy that adds
 * internet latency and a bandwidth cap), the host is asked to share and says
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
 *
 *   node tools/smoke-session-sharemany.mjs [--data DIR] [--matches N] [--rows N] [--members N]
 *        [--latency MS] [--jitter MS] [--mbit N] [--no-drop] [--shots DIR] [--lock FILE]
 *
 * Without `--data`: N synthetic matches (`synthetic-matches.mjs`, made up, no game's data).
 * Needs the dev server (APP, default http://127.0.0.1:5331/) and the server binary
 * (HEAT3D_SERVE_BIN: `3dheat.exe`). Headless Chromium; no window opens. Exits 1 when a check fails.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { writeSyntheticMatches } from './synthetic-matches.mjs';

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
};
const APP = process.env.APP ?? 'http://127.0.0.1:5331/';
const BIN = process.env.HEAT3D_SERVE_BIN;
if (!BIN || !existsSync(BIN)) throw new Error('set HEAT3D_SERVE_BIN to the 3dheat server binary');
const SHOTS = arg('shots', '');
const MEMBERS = Number(arg('members', '2'));
const LATENCY = Number(arg('latency', '40'));
const JITTER = Number(arg('jitter', '40'));
const MBIT = Number(arg('mbit', '80'));
const DROP = !process.argv.includes('--no-drop');
const LOCK = arg('lock', '');
const PORT = 7990 + Math.floor(Math.random() * 30);
const PROXY_PORT = PORT + 40;
const SERVER = `http://127.0.0.1:${PORT}`;
const REMOTE = `http://127.0.0.1:${PROXY_PORT}`;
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
  for (;;) {
    try {
      const age = Date.now() - statSync(LOCK).mtimeMs;
      if (age > 20 * 60_000) break;
      await wait(5000);
    } catch {
      break;
    }
  }
  writeFileSync(LOCK, `smoke-session-sharemany ${new Date().toISOString()}`);
}

// ------------------------------------------------------------ the data
let dataDir = arg('data', '');
if (!dataDir) {
  dataDir = join(work, 'matches');
  await writeSyntheticMatches(dataDir, Number(arg('matches', '10')), Number(arg('rows', '20000')));
}
dataDir = resolve(dataDir);
const files = readdirSync(dataDir)
  .filter((f) => !f.startsWith('.'))
  .map((f) => join(dataDir, f))
  .filter((f) => statSync(f).isFile());
const totalBytes = files.reduce((n, f) => n + statSync(f).size, 0);
console.log(`${files.length} files, ${(totalBytes / 2 ** 20).toFixed(0)} MiB`);

// ------------------------------------------------------------ a slow line: latency, jitter, a bandwidth cap, and a drop on demand
const line = (() => {
  const socks = new Set();
  let downUntil = 0;
  /** When the cap lets the next bytes through, per direction. */
  const free = { down: 0, up: 0 };
  const rate = (MBIT * 1e6) / 8 / 1000; // bytes per ms
  const later = (dir) => {
    let last = 0;
    return (len) => {
      const now = Date.now();
      const d = LATENCY + Math.random() * JITTER;
      free[dir] = Math.max(free[dir], now) + len / rate;
      // In order: never before the bytes ahead of it.
      last = Math.max(last, now + d, free[dir]);
      return last - now;
    };
  };
  const pipe = (from, to, dir) => {
    const delay = later(dir);
    // One timer a direction, the bytes in their order (timers of their own could pass each other).
    const queue = [];
    let timer = null;
    const pump = () => {
      timer = null;
      const now = Date.now();
      while (queue.length && queue[0].due <= now) {
        const { buf } = queue.shift();
        if (to.destroyed) continue;
        if (buf) to.write(buf);
        else to.end();
      }
      if (queue.length) timer = setTimeout(pump, queue[0].due - now);
    };
    const push = (buf, ms) => {
      queue.push({ due: Date.now() + ms, buf });
      if (!timer) timer = setTimeout(pump, ms);
    };
    from.on('data', (b) => push(b, delay(b.length)));
    // The other side closes once the bytes ahead of its close have gone through.
    let ended = false;
    const end = () => {
      if (ended) return;
      ended = true;
      push(null, delay(0));
    };
    from.on('end', end);
    from.on('close', end);
    from.on('error', () => to.destroy());
  };
  const server = net.createServer((client) => {
    if (Date.now() < downUntil) return client.destroy();
    const up = net.connect(PORT, '127.0.0.1');
    socks.add(client);
    socks.add(up);
    client.on('close', () => socks.delete(client));
    up.on('close', () => socks.delete(up));
    pipe(client, up, 'up');
    pipe(up, client, 'down');
  });
  server.listen(PROXY_PORT, '127.0.0.1');
  return {
    /** Every connection cut, and none let through for `ms`. */
    drop(ms) {
      downUntil = Date.now() + ms;
      for (const s of socks) s.destroy();
    },
    close: () => {
      for (const s of socks) s.destroy();
      server.close();
    },
  };
})();

// ------------------------------------------------------------ the server
const state = join(work, 'state');
mkdirSync(state, { recursive: true });
const server = spawn(
  BIN,
  ['serve', '--plain-http', '--port', String(PORT), '--test-cost', '--password-env', 'HEAT3D_SMOKE_PW', '--allow-origin', new URL(APP).origin, '--state-dir', state, '--name', 'Share many smoke', '--max-per-addr', '16', '--no-update-check'],
  { env: { ...process.env, HEAT3D_SMOKE_PW: PASSWORD }, stdio: ['ignore', 'pipe', 'pipe'] },
);
server.stderr.on('data', (d) => process.stderr.write(`[server] ${d}`));
let up = false;
for (let i = 0; i < 100 && !up; i++) {
  try {
    up = (await fetch(`${SERVER}/session.json`)).ok;
  } catch {
    await wait(100);
  }
}
check('server answers', up);

// ------------------------------------------------------------ the browsers: one each, as on their own machines
const browsers = [];
const errors = [];
async function open(label, serverUrl) {
  const browser = await chromium.launch({
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--renderer-process-limit=2', '--num-raster-threads=2'],
  });
  browsers.push(browser);
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(`${label}: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && !/WebSocket|Failed to load resource|favicon|net::ERR/.test(m.text()) && errors.push(`${label}: ${m.text()}`));
  if (process.env.DEBUG_NET) {
    page.on('response', (r) => /\/a\/[0-9a-f]{64}/.test(r.url()) && console.log(`  [${label}] ${r.status()} ${r.url().slice(-12)} ${r.request().headers().range ?? ''} ${new Date().toISOString().slice(11, 23)}`));
    page.on('requestfailed', (r) => /\/a\//.test(r.url()) && console.log(`  [${label}] failed ${r.url().slice(-12)} ${r.failure()?.errorText}`));
  }
  await page.goto(`${APP}?backend=webgl2&session=${encodeURIComponent(serverUrl)}#join`, { waitUntil: 'commit', timeout: 180_000 });
  await page.waitForFunction(() => !!window.__heat3dSession?.room && !!window.__3dheat_engine, null, { timeout: 600_000 });
  return { label, page, ctx };
}
const S = (v, fn, a) => v.page.evaluate(fn, a);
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
    const b = v.page.locator('.confirm .dialog-actions button.primary');
    if (await b.isVisible().catch(() => false)) await b.click();
  }
};
/** What a page has loaded: its matches by name, its rows, its match list (the app's own store: importing its URL from the page gets a second copy). */
const loaded = (v) =>
  S(v, async () => {
    const { useStore } = window.__3dheat;
    const { matchesOf } = await import('/src/match/matches.ts');
    const ds = useStore.getState().dataset;
    if (!ds) return null;
    return { matches: [...ds.sessionLabels].sort(), rows: ds.count, list: matchesOf(ds).entries.length };
  });

try {
  const host = await open('host', SERVER);
  await host.page.fill('.session-join input[autocomplete="nickname"]', 'Hosty');
  await host.page.getByTestId('session-host-here').click();
  check('the host is in, as the host', await until(host, () => window.__heat3dSession.store.getState().role === 'host'));

  // ---------------------------------------------- the host loads the folder (Open files, Load)
  host.page.on('filechooser', (fc) => void fc.setFiles(files).catch((e) => console.log('setFiles', e.message)));
  await host.page.getByRole('button', { name: /^Open files/ }).first().click();
  const loadBtn = host.page.locator('[data-testid=load-card-go], .sidebar button.primary:text-matches("^Load")').first();
  await loadBtn.waitFor({ timeout: 300_000 });
  await host.page.waitForFunction(() => !document.querySelector('[data-testid=load-card-go]')?.disabled, null, { timeout: 300_000 }).catch(() => undefined);
  await loadBtn.click();
  const hostHas = (await until(host, () => !!window.__3dheat.useStore.getState().dataset && !window.__3dheat.useStore.getState().load.active, null, 900_000)) ? await loaded(host) : null;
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
  }
  check('the members wait for the host', await until(host, (n) => window.__heat3dSession.store.getState().waiting.length === n, MEMBERS));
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
  const ticker = process.env.DEBUG_NET ? setInterval(() => void S(members[0], () => JSON.stringify(window.__heat3dSession.room.useMemberRoom.getState().progress)).then((p) => console.log(`  progress ${p}`)).catch(() => undefined), 5000) : null;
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
      const { useStore } = window.__3dheat;
      const ds = useStore.getState().dataset;
      return !!ds && !useStore.getState().load.active && ds.sessionLabels.length === n;
    }, hostHas?.matches.length ?? 0, 1_200_000);
    const got = await loaded(v);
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
  if (ticker) clearInterval(ticker);
  console.log(`download and load: ${((Date.now() - t0) / 1000).toFixed(1)} s for ${(totalBytes / 2 ** 20).toFixed(0)} MiB at ${MBIT} Mbit/s, ${LATENCY}+${JITTER} ms`);
  await shot(members[0], '06-member-loaded');
  check('the host is asked no more', await until(host, () => !document.querySelector('[data-testid="room-host-ask"]'), null, 30_000));
  check('no page errors', errors.length === 0, errors.slice(0, 5).join(' | '));
} catch (e) {
  check('the run finished', false, e instanceof Error ? e.stack : String(e));
} finally {
  for (const b of browsers) await b.close().catch(() => undefined);
  server.kill();
  line.close();
  await wait(500);
  rmSync(work, { recursive: true, force: true });
  if (LOCK) rmSync(LOCK, { force: true });
}
const failed = results.filter((r) => !r.ok);
console.log(`${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
