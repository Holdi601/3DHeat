/**
 * Roles, following, filters, rulers, the caster and the bytes on the line, in a session as colleagues use it
 * over the internet (user test 2026-12-12, S4-S9): a host and two members in real browser pages, the members on
 * a bad line (`net-impair.mjs`: delay, jitter, loss), everyone on the same dozens of matches, one server clock.
 *
 *  - S4 a viewer changes nobody's view: its mode, settings and match pick stay its own (not taken back a
 *    second later either), and a change it forces onto the wire is refused by the server;
 *  - S5 nobody's camera follows the host unless they choose to; one who does takes it back by moving it;
 *  - S6 an elevated member's filter reaches the host and stays on its own screen; a viewer sees the filters
 *    read-only, says "use my own" and then filters for itself alone;
 *  - S7 a ruler held up by anyone (a viewer too) shows its line and its length on everyone's screen;
 *  - S8 the caster's moment rings its units on every screen, not only the host's;
 *  - S9 what the line carries: bytes a second each way while the session plays, by message, held to a budget.
 *
 *   node tools/smoke-session-roles.mjs [--data DIR] [--matches N] [--delay MS] [--jitter MS] [--loss P]
 *        [--shots DIR] [--lock FILE] [--budget-down B] [--budget-up B]
 *
 * Without `--data`: the demo matches (`node tools/demo-data.mjs`: tools/.shots/demo/mass, made up). Needs the
 * dev server (APP, default http://127.0.0.1:5331/) and the server binary (HEAT3D_SERVE_BIN). Headless Chromium,
 * software GL; no window opens. Exits 1 when a check fails.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from './browser-guard.mjs';
import { impair } from './net-impair.mjs';
import { serveBin } from './serve-bin.mjs';

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
};
const APP = process.env.APP ?? 'http://127.0.0.1:5331/';
// The session server built from this checkout (or HEAT3D_SERVE_BIN): tools/serve-bin.mjs.
const BIN = serveBin();
const SHOTS = arg('shots', '');
const DELAY = Number(arg('delay', '100'));
const JITTER = Number(arg('jitter', '50'));
const LOSS = Number(arg('loss', '0.03'));
const LOCK = arg('lock', '');
/** Bytes a second a member may get while the session plays (presence, digest, clock, view changes). */
const BUDGET_DOWN = Number(arg('budget-down', '2500'));
/** Bytes a second a member may send then (its presence, its pings). */
const BUDGET_UP = Number(arg('budget-up', '900'));
const PORT = 8030 + Math.floor(Math.random() * 40);
const SERVER = `http://127.0.0.1:${PORT}`;
const PASSWORD = 'a roles smoke password';
const work = mkdtempSync(join(tmpdir(), 'heat3d-roles-'));
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` - ${detail}` : ''}`);
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

if (LOCK) {
  for (;;) {
    try {
      writeFileSync(LOCK, `smoke-session-roles ${new Date().toISOString()}`, { flag: 'wx' });
      break;
    } catch {
      try {
        if (Date.now() - statSync(LOCK).mtimeMs > 20 * 60_000) {
          writeFileSync(LOCK, `smoke-session-roles ${new Date().toISOString()}`);
          break;
        }
      } catch {
        continue;
      }
      await wait(100);
    }
  }
}

// ------------------------------------------------------------ the data: dozens of matches
const dataDir = resolve(arg('data', 'tools/.shots/demo/mass'));
if (!existsSync(dataDir)) throw new Error(`no data at ${dataDir}: run node tools/demo-data.mjs`);
const files = readdirSync(dataDir)
  .filter((f) => f.endsWith('.3dheat'))
  .sort()
  .slice(0, Number(arg('matches', '40')))
  .map((f) => join(dataDir, f));
console.log(`${files.length} matches, ${(files.reduce((n, f) => n + statSync(f).size, 0) / 2 ** 20).toFixed(1)} MiB`);

const line = await impair({ target: PORT, delay: DELAY, jitter: JITTER, loss: LOSS, burst: 0.02 });
const REMOTE = `http://127.0.0.1:${line.port}`;
const server = spawn(
  BIN,
  ['serve', '--plain-http', '--port', String(PORT), '--test-cost', '--password-env', 'HEAT3D_SMOKE_PW', '--allow-origin', new URL(APP).origin, '--state-dir', join(work, 'state'), '--name', 'Roles smoke', '--max-per-addr', '16', '--no-update-check'],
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
    await v.page.waitForFunction(fn, a, { timeout: ms, polling: 200 });
    return true;
  } catch {
    return false;
  }
};
const shot = async (v, name) => SHOTS && (await v.page.screenshot({ path: join(SHOTS, `${name}.png`), timeout: 15_000 }).catch(() => undefined));
const ss = (v) => S(v, () => JSON.parse(JSON.stringify(window.__heat3dSession.store.getState(), (k, x) => (typeof x === 'function' ? undefined : x))));
const view = (v, path) =>
  S(v, (path) => path.split('.').reduce((o, k) => (o == null ? o : o[k]), window.__heat3dSession.viewer.getState()), path);
const pos = (v) => S(v, () => window.__heat3dSession.client.engine.cameraPose().position);
const far = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

/** The matches, opened as a person does: Open files, then Load. */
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

try {
  const host = await open('host', SERVER);
  const viewer = await open('viewer', REMOTE);
  const elev = await open('elevated', REMOTE);
  const all = [host, viewer, elev];
  const counts = [];
  for (const v of all) counts.push(await load(v));
  check(`everyone has the same ${files.length} matches`, counts.every((n) => n === counts[0] && n >= Math.min(files.length, 2)), JSON.stringify(counts));

  await host.page.fill('.session-join input[autocomplete="nickname"]', 'Hosty');
  await host.page.getByTestId('session-host-here').click();
  check('the host is in', await until(host, () => window.__heat3dSession.store.getState().role === 'host'));
  for (const [v, name] of [
    [viewer, 'Vicky'],
    [elev, 'Eli'],
  ]) {
    await v.page.fill('.session-join input[autocomplete="nickname"]', name);
    await v.page.fill('.session-join input[type="password"]', PASSWORD);
    await v.page.locator('.session-join button[type="submit"]').click();
    await until(host, () => window.__heat3dSession.store.getState().waiting.length === 1);
    const id = await S(host, () => window.__heat3dSession.store.getState().waiting[0].id);
    await S(host, ({ id, role }) => window.__heat3dSession.client.admin('admit', id, { role }), { id, role: v === viewer ? 'viewer' : 'elevated' });
    check(`${name} is in`, await until(v, () => window.__heat3dSession.store.getState().state === 'joined'));
    v.me = (await ss(v)).me;
  }
  check('roles as given', (await ss(viewer)).role === 'viewer' && (await ss(elev)).role === 'elevated');
  // Joining takes the session's view (in sync by default); let it settle.
  await wait(4000);

  // ---------------------------------------------- S5: nobody follows unless they choose to; moving takes the camera back
  {
    const before = await Promise.all([viewer, elev].map(pos));
    await S(host, () => window.__heat3dSession.client.engine.setCameraPose({ x: 333, y: 120, z: -211 }, { x: 0, y: -0.5, z: -1 }));
    await wait(2500);
    const after = await Promise.all([viewer, elev].map(pos));
    const st = await Promise.all([viewer, elev].map(ss));
    check('S5 nobody follows the host by default: members keep their own camera', st.every((s) => s.followPeer === null && !s.sync.camera) && after.every((p, i) => far(p, before[i]) < 1), JSON.stringify({ follow: st.map((s) => s.followPeer), after }));
    await S(elev, () => window.__heat3dSession.client.setSync({ camera: true }));
    check('S5 a member who chooses to follow is moved with the host', await until(elev, () => {
      const p = window.__heat3dSession.client.engine.cameraPose().position;
      return Math.hypot(p.x - 333, p.y - 120, p.z + 211) < 3;
    }, null, 8000));
    // The wheel over the view zooms: the person moves the camera themselves.
    const box = await elev.page.locator('canvas').first().boundingBox();
    await elev.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    for (let i = 0; i < 4; i++) {
      await elev.page.mouse.wheel(0, -300);
      await wait(60);
    }
    const freed = await until(elev, () => window.__heat3dSession.store.getState().followPeer === null, null, 3000);
    await wait(2000);
    const p = await pos(elev);
    const s = await ss(elev);
    check('S5 moving the camera breaks free: no longer following, and it stays where it was moved', freed && !s.sync.camera && far(p, { x: 333, y: 120, z: -211 }) > 3, JSON.stringify({ p, camera: s.sync.camera }));
    await shot(elev, 's5-free');
  }

  // ---------------------------------------------- S4: a viewer changes nobody's view
  {
    const hostMode = await view(host, 'mode');
    const hostRadius = await view(host, 'heat.radius');
    const other = hostMode === 'heat-lines' ? 'heat-teams' : 'heat-lines';
    await S(viewer, (m) => window.__heat3dSession.viewer.getState().setMode(m), other);
    await S(viewer, () => window.__heat3dSession.viewer.getState().patchHeat({ radius: 17.25 }));
    await wait(4000);
    check('S4 a viewer\'s mode and settings reach neither the host nor the others', (await view(host, 'mode')) === hostMode && (await view(elev, 'mode')) === hostMode && (await view(host, 'heat.radius')) === hostRadius, `${await view(host, 'mode')} ${await view(elev, 'mode')} r ${await view(host, 'heat.radius')}`);
    const vs = await ss(viewer);
    check('S4 ...and stay on the viewer\'s own screen (not taken back by the digest), kept to itself', (await view(viewer, 'mode')) === other && (await view(viewer, 'heat.radius')) === 17.25 && vs.sync.own.includes('mode') && vs.sync.own.includes('heat'), JSON.stringify(vs.sync));
    // A change forced onto the wire (a changed page, a script): the server refuses it.
    await S(viewer, () => window.__heat3dSession.client.send({ case: 'view', value: { kind: 1, json: JSON.stringify({ l: 999999, s: { mode: 'heat-difference' }, ver: { mode: [999999, 1] } }), to: [] } }));
    await wait(2500);
    check('S4 the server refuses a viewer\'s change sent by hand', (await view(host, 'mode')) === hostMode && (await view(elev, 'mode')) === hostMode, `${await view(host, 'mode')} ${await view(elev, 'mode')}`);
    // The elevated member still changes the session's view; the host keeps its role and its session.
    await S(elev, () => window.__heat3dSession.viewer.getState().patchHeat({ radius: 6.5 }));
    check('S4 an elevated member\'s change reaches the host', await until(host, () => window.__heat3dSession.viewer.getState().heat.radius === 6.5, null, 8000));
    check('S4 the host is still host and joined', (await ss(host)).role === 'host' && (await ss(host)).state === 'joined');
    // Back in sync: ticked again, the viewer takes the session's view.
    await S(viewer, () => window.__heat3dSession.client.setSync({ own: [] }));
    check('S4 ticked back in sync, the viewer takes the session\'s view', await until(viewer, (m) => window.__heat3dSession.viewer.getState().mode === m && window.__heat3dSession.viewer.getState().heat.radius === 6.5, hostMode, 10_000), `${await view(viewer, 'mode')} r ${await view(viewer, 'heat.radius')}`);
    await shot(viewer, 's4-viewer');
  }

  // ---------------------------------------------- S6: filters
  {
    const pick = await S(elev, () => {
      const ds = window.__heat3dSession.viewer.getState().dataset;
      const a = ds.attrs.find((x) => x.categories && x.categories.length >= 2 && x.categories.length <= 64);
      return a ? { column: a.name, allowed: [0], name: a.categories[0] } : null;
    });
    if (!pick) check('S6 a category column to filter on', false);
    else {
      await S(elev, (p) => window.__heat3dSession.viewer.getState().setFilters([{ kind: 'categories', column: p.column, allowed: p.allowed }]), pick);
      const reached = await until(host, (c) => window.__heat3dSession.viewer.getState().filters.some((f) => f.column === c), pick.column, 8000);
      await wait(3500);
      const kept = await S(elev, (c) => window.__heat3dSession.viewer.getState().filters.some((f) => f.column === c), pick.column);
      check("S6 an elevated member's filter reaches the host and stays on its own screen (not taken back)", reached && kept, JSON.stringify({ reached, kept, resyncs: await S(elev, () => window.__heat3dSession.client.view.resyncs.slice(-3)) }));
      // The viewer: the session's filters (in the Explore task of the side panel), read-only, said plainly.
      await viewer.page.locator('.task-bar button[data-usage$=".explore"]').first().click().catch(() => undefined);
      // The section opens by itself while filters are in force; opened by hand otherwise.
      const opened = await until(viewer, () => !!document.querySelector('fieldset.filter-rows'), null, 8000);
      if (!opened) {
        await viewer.page.locator('[data-section="heat.filterPanel.title"] > header').first().click().catch(() => undefined);
        await until(viewer, () => !!document.querySelector('fieldset.filter-rows'), null, 4000);
      }
      check('S6 the filters in force open by themselves on the viewer', opened);
      const locked = await S(viewer, () => {
        const f = document.querySelector('fieldset.filter-rows');
        return { notice: !!document.querySelector('.filter-locked'), disabled: !!f && f.disabled };
      });
      check('S6 a viewer sees the filters read-only, with a note why', locked.notice && locked.disabled, JSON.stringify(locked));
      await shot(viewer, 's6-viewer-locked');
      if (locked.notice) {
        await viewer.page.locator('.filter-locked button').click();
        const free = await until(viewer, () => !document.querySelector('fieldset.filter-rows')?.disabled, null, 3000);
        await S(viewer, (p) => window.__heat3dSession.viewer.getState().setFilters([]), pick);
        await wait(3500);
        const hostHas = await S(host, (c) => window.__heat3dSession.viewer.getState().filters.some((f) => f.column === c), pick.column);
        const mine = await S(viewer, () => window.__heat3dSession.viewer.getState().filters.length);
        check('S6 "use my own filters": the viewer filters for itself, the host keeps the session\'s', free && hostHas && mine === 0, JSON.stringify({ free, hostHas, mine }));
      }
      await S(elev, () => window.__heat3dSession.viewer.getState().setFilters([]));
    }
  }

  // ---------------------------------------------- S7: rulers
  {
    await S(host, () => {
      const e = window.__heat3dSession.client.engine;
      e.measureEnabled = true;
      e.measure.points.push({ x: 0, y: 0, z: 0 }, { x: 30, y: 0, z: 40 });
    });
    const seen = await Promise.all(
      [viewer, elev].map((v) => until(v, () => [...document.querySelectorAll('.peer-ruler text')].some((t) => /50/.test(t.textContent ?? '') && /Hosty/.test(t.textContent ?? '')), null, 8000)),
    );
    check("S7 the host's ruler shows on both members' screens, with its length (50 m) and whose it is", seen.every(Boolean), JSON.stringify(await S(viewer, () => [...document.querySelectorAll('.peer-ruler text')].map((t) => t.textContent))));
    await shot(viewer, 's7-ruler');
    await S(host, () => {
      const e = window.__heat3dSession.client.engine;
      e.measure.points.length = 0;
      e.measureEnabled = false;
    });
    check('S7 put away, it goes from the others\' screens', await until(viewer, () => !document.querySelector('.peer-ruler'), null, 6000));
    await S(viewer, () => {
      const e = window.__heat3dSession.client.engine;
      e.measureEnabled = true;
      e.measure.points.push({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 12 });
    });
    check("S7 a viewer's ruler shows on the host's screen too", await until(host, () => [...document.querySelectorAll('.peer-ruler text')].some((t) => /12/.test(t.textContent ?? '') && /Vicky/.test(t.textContent ?? '')), null, 8000));
    await S(viewer, () => {
      const e = window.__heat3dSession.client.engine;
      e.measure.points.length = 0;
      e.measureEnabled = false;
    });
  }

  // ---------------------------------------------- S8: the caster's moment on every screen
  {
    const went = await S(host, async () => {
      const mods = window.__3dheat.modules;
      const { castMatch, castSource } = await mods['insights/cast/source']();
      const { findMoments } = await mods['insights/cast/moments']();
      const { goToMoment } = await mods['ui/insights/Caster']();
      const st = window.__heat3dSession.viewer.getState();
      const ds = st.dataset;
      const m = castMatch(ds, st.filters, st.team.session);
      const src = m && castSource(ds, m);
      const moments = src ? findMoments(src.input) : [];
      const best = moments.find((x) => x.actor >= 0 && x.other >= 0) ?? moments[0];
      if (!best) return null;
      goToMoment(best, src, ds, window.__heat3dSession.client.engine);
      return best.id;
    });
    if (!went) check('S8 the data has a caster moment', false);
    else {
      const ringed = (v) => until(v, (id) => {
        const c = window.__heat3dSession.cinema.getState();
        const r = Number(document.querySelector('.cast-ring-0')?.getAttribute('r') ?? 0);
        return c.moment?.id === id && r > 0;
      }, went, 20_000);
      const hostOk = await ringed(host);
      const mem = await Promise.all([viewer, elev].map(ringed));
      const why = await S(viewer, () => {
        const c = window.__heat3dSession.cinema.getState();
        return { moment: c.moment?.id ?? null, src: !!c.src, on: c.on, mode: window.__heat3dSession.viewer.getState().mode, r: document.querySelector('.cast-ring-0')?.getAttribute('r') ?? null };
      });
      check("S8 the caster's moment rings its units on the host's screen", hostOk);
      check("S8 ...and on every member's screen", mem.every(Boolean), JSON.stringify({ mem, viewer: why }));
      // A member following the host's camera: the caster's camera waits, its rings and the dimmed rest still show.
      await S(elev, () => window.__heat3dSession.client.setSync({ camera: true }));
      const dimmed = (v) => until(v, () => Number(document.querySelector('.cast-dim-rect')?.getAttribute('opacity') ?? 0) > 0.1 && Number(document.querySelector('.cast-ring-0')?.getAttribute('r') ?? 0) > 0, null, 10_000);
      check("S8 the rest is dimmed round the caster's units on the host's screen and on a member's that follows the host", (await dimmed(host)) && (await dimmed(elev)));
      await S(elev, () => window.__heat3dSession.client.followMember(null));
      await shot(viewer, 's8-caster-viewer');
      await shot(host, 's8-caster-host');
    }
  }

  // ---------------------------------------------- S9: the bytes on the line while it plays
  {
    await S(host, () => {
      const st = window.__heat3dSession.viewer.getState();
      if (!st.timeline.playing) st.setPlaying(true);
    });
    await wait(3000);
    const zero = (v) => S(v, () => {
      const t = window.__heat3dSession.client.traffic;
      t.up = {};
      t.down = {};
      window.__t0 = performance.now();
      window.__rs0 = window.__heat3dSession.client.view.resyncs.length;
    });
    for (const v of all) await zero(v);
    // The host and a member look around now and then (cameras, pointers), as people do.
    const SECS = 30;
    for (let i = 0; i < SECS; i++) {
      await S(host, (i) => window.__heat3dSession.client.engine.setCameraPose({ x: 300 + i * 4, y: 120, z: -200 }, { x: Math.sin(i / 5), y: -0.4, z: -1 }), i);
      if (i % 3 === 0) await S(elev, (i) => window.__heat3dSession.client.engine.setCameraPose({ x: 100 - i, y: 80, z: 50 }, { x: 0, y: -0.4, z: -1 }), i);
      await wait(100);
    }
    const read = (v) => S(v, () => ({ secs: (performance.now() - window.__t0) / 1000, ...window.__heat3dSession.client.traffic }));
    const tr = {};
    for (const v of all) tr[v.label] = await read(v);
    const rate = (r, dir) => Object.values(r[dir]).reduce((n, x) => n + x.bytes, 0) / r.secs;
    const fmt = (r, dir) =>
      Object.entries(r[dir])
        .sort((a, b) => b[1].bytes - a[1].bytes)
        .map(([k, x]) => `${k} ${Math.round(x.bytes / r.secs)} B/s (${x.n} x ${Math.round(x.bytes / x.n)} B)`)
        .join(', ');
    for (const v of all) console.log(`  ${v.label}: down ${Math.round(rate(tr[v.label], 'down'))} B/s [${fmt(tr[v.label], 'down')}]; up ${Math.round(rate(tr[v.label], 'up'))} B/s [${fmt(tr[v.label], 'up')}]`);
    const downs = [viewer, elev].map((v) => rate(tr[v.label], 'down'));
    const ups = [viewer, elev].map((v) => rate(tr[v.label], 'up'));
    check(`S9 a member gets at most ${BUDGET_DOWN} B/s while the session plays`, downs.every((x) => x <= BUDGET_DOWN), downs.map(Math.round).join(', '));
    check(`S9 a member sends at most ${BUDGET_UP} B/s`, ups.every((x) => x <= BUDGET_UP), ups.map(Math.round).join(', '));
    check(`S9 the host sends at most ${BUDGET_DOWN} B/s`, rate(tr.host, 'up') <= BUDGET_DOWN, String(Math.round(rate(tr.host, 'up'))));
    // Joining again: the whole view the host sends a member (the biggest single thing on the line).
    const state = await S(viewer, () => {
      const c = window.__heat3dSession.client;
      return c.view.state().length;
    });
    console.log(`  the whole view as it travels: ${state} bytes (JSON)`);
    const rs = await Promise.all(all.map((v) => S(v, () => window.__heat3dSession.client.view.resyncs.slice(window.__rs0))));
    check('S9 nobody needed a resync while it played on the bad line', rs.every((x) => x.length === 0), JSON.stringify(rs));
    const before = await Promise.all(all.map((v) => S(v, () => window.__heat3dSession.client.view.resyncs.slice(0, window.__rs0))));
    console.log(`  resyncs before (joining, role changes): ${JSON.stringify(before)}`);
  }
  check('no page errors', errors.length === 0, errors.slice(0, 5).join(' | '));
} catch (e) {
  check('the run finished', false, e instanceof Error ? e.stack : String(e));
} finally {
  for (const b of browsers) await b.close().catch(() => undefined);
  server.kill();
  await line.close();
  await wait(500);
  rmSync(work, { recursive: true, force: true });
  if (LOCK) rmSync(LOCK, { force: true });
}
const failed = results.filter((r) => !r.ok);
console.log(`${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
