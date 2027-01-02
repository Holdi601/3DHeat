/**
 * What people do together with their own recordings, two whole viewers in browsers, the member over a bad line
 * (150 ms +- 90 ms each way, 2 % loss), who has nothing of the host's:
 *
 *   --plan FILE     a match: host and member plan it on the empty board first (units, routes, a note), then the host
 *                   loads the replay of it and shares it, both compare it with the plan, and one puts a match right.
 *   --folder      made-up matches picked with other files beside them: the member gets the matches' files.
 *   --old URL     the member's page is this one, a viewer of an older version (with --folder).
 *   --people FILE   a match of people: at moments they walk, run, or have just changed what they hold, both viewers draw
 *                   them the same (picture against picture, the same camera, the clock stopped).
 *   --laps FILE,FILE  a recorded session and the simulated best lap of one of its laps: the member gets both, reads the
 *                   same advice, and both drive the race at the same moment.
 *   --debrief FILE  a match of two sides: the team debrief opened and a finding picked by the host is picked for the member
 *                   too, and the other way round; the charts and who stands in the room's list are the same for both.
 *   --world FILE    a recording with its place on the earth: on the World map nobody hears where the host looks before it is
 *                   shared; shared, the camera, the pointer and marked places go both ways; with shapes of the host's own on the
 *                   map the place is its own again until "Show the others".
 *   --kept DIST     (a built viewer, served by the session server itself as the app does) the app's session server dies and comes back: the session waits for the host's click, lets nobody in
 *                   until then, and the member is back by itself after it.
 *
 *   node tools/smoke-session-real.mjs [--gpu] [--shots DIR] [--delay 150] [--jitter 90] [--loss 0.02] ...
 *
 * Needs the dev server (APP) and the session server (tools/serve-bin.mjs, HEAT3D_SERVE_BIN). Says nothing of what is in
 * the files: they hold people's names. The pictures do: keep them on this computer.
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { chromium } from './browser-guard.mjs';
import { impair } from './net-impair.mjs';
import { serveBin } from './serve-bin.mjs';

const args = process.argv.slice(2);
const arg = (n, d = '') => (args.includes(`--${n}`) ? args[args.indexOf(`--${n}`) + 1] : d);
const all = (n) => args.flatMap((a, i) => (a === `--${n}` ? [args[i + 1].split(',')] : []));
const APP = process.env.APP ?? 'http://127.0.0.1:5318/';
/** The member's page from elsewhere: a viewer of an older version (--old URL). */
const OLD = arg('old');
const SHOTS = arg('shots');
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
let part = '';
const check = (name, ok, detail = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'} [${part}] ${name}${detail ? ` - ${detail}` : ''}`);
  return !!ok;
};

const browser = await chromium.launch({
  args: [...(args.includes('--gpu') ? ['--use-angle=d3d11', '--enable-gpu'] : ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']), '--ignore-gpu-blocklist', '--renderer-process-limit=2', '--num-raster-threads=2', '--host-resolver-rules=MAP *.workers.dev ~NOTFOUND', '--disable-renderer-backgrounding', '--disable-background-timer-throttling'],
});
const errors = [];
const S = (v, fn, a) => {
  let timer;
  return Promise.race([v.page.evaluate(fn, a), new Promise((_, no) => (timer = setTimeout(() => no(new Error(`${v.label} did not answer`)), 90_000)))]).finally(() => clearTimeout(timer));
};
async function until(v, fn, a, ms = 30_000) {
  for (const end = Date.now() + ms; ; await wait(200)) {
    const x = await S(v, fn, a).catch(() => null);
    if (x || Date.now() > end) return x;
  }
}
/** Runs `fn` with the viewer's own modules (by path under src/). */
const use = (v, paths, fn, a) =>
  S(v, async ([paths, src, a]) => (0, eval)(`(${src})`)(Object.assign({}, ...(await Promise.all(paths.map((p) => import(/* @vite-ignore */ `/src/${p}`))))), a), [paths, fn.toString(), a]);
async function open(label, query = '', app = APP) {
  const ctx = await browser.newContext({ viewport: { width: 1000, height: 640 }, ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(`${label}: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && !/WebSocket|Failed to load resource|favicon|net::ERR/.test(m.text()) && errors.push(`${label}: ${m.text().slice(0, 300)}`));
  await page.goto(`${app}?backend=webgl2${query}`, { waitUntil: 'commit', timeout: 180_000 });
  await page.waitForFunction((built) => !!window.__heat3dSession?.room && !!window.__heat3dSession?.client?.engine && (built || !!window.__3dheat?.useStore), app !== APP && app !== OLD, { timeout: 300_000 });
  return { label, page, ctx };
}
/** The files dropped on the view, Load pressed. */
async function load(v, files) {
  await S(v, () => {
    document.getElementById('smoke-files')?.remove();
    const i = Object.assign(document.createElement('input'), { type: 'file', multiple: true, id: 'smoke-files' });
    i.style.display = 'none';
    document.body.append(i);
  });
  await v.page.setInputFiles('#smoke-files', files);
  await S(v, () => {
    const dt = new DataTransfer();
    for (const f of document.querySelector('#smoke-files').files) dt.items.add(f);
    for (const type of ['dragover', 'drop']) document.querySelector('.stage').dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }));
  });
  await v.page.waitForFunction(() => window.__3dheat.useStore.getState().dataset || (document.querySelector('[data-testid=load-card-go]') && !document.querySelector('[data-testid=load-card-go]').disabled), null, { timeout: 180_000 });
  await S(v, () => document.querySelector('[data-testid=load-card-go]')?.click());
  await loaded(v);
}
const loaded = (v) => v.page.waitForFunction(() => window.__3dheat.useStore.getState().dataset && !window.__3dheat.useStore.getState().load.active, null, { timeout: 300_000 });
const shot = async (v, name) => SHOTS && (await v.page.screenshot({ path: join(SHOTS, `${part}-${name}-${v.label}.png`), timeout: 30_000 }).catch(() => undefined));
/** The host says yes to what the member lacks, the member to the download, until the member lacks nothing. */
async function share(host, member, kinds = null, ms = 180_000) {
  for (const end = Date.now() + ms; Date.now() < end; await wait(400)) {
    await S(host, () => (document.querySelector('[data-testid="agree-yes"]:not(:disabled)') ?? document.querySelector('[data-testid="room-host-share"]:not(:disabled)') ?? document.querySelector('.confirm .dialog-actions button.primary'))?.click());
    await S(member, () => document.querySelector('[data-testid="room-member-yes"]')?.click());
    const has = await S(member, (kinds) => {
      const r = window.__heat3dSession.room;
      const s = r.useMemberRoom.getState();
      const needs = r.useRoom.getState().doc.needs.filter((n) => !kinds || kinds.includes(n.kind));
      return needs.length > 0 && !s.ask.length && !s.progress && needs.every((n) => s.status[n.id] === 'have');
    }, kinds);
    if (has) return true;
  }
  console.log(`  what is missing: ${await S(member, () => { const r = window.__heat3dSession.room; const m = r.useMemberRoom.getState(); return JSON.stringify([r.useRoom.getState().doc.needs.map((n) => [n.kind, m.status[n.id]]), m.ask.length, !!m.progress]); })}`);
  return false;
}

async function session(run, more = []) {
  // The app's own session (`--network-later`) is on TLS with a certificate of its own.
  const scheme = more.length ? 'https' : 'http';
  if (more.length) process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
  const PORT = 7700 + Math.floor(Math.random() * 90);
  const TOKEN = randomBytes(32).toString('hex');
  const STATE = mkdtempSync(join(tmpdir(), 'heat3d-real-'));
  const start = async () => {
    server = spawn(serveBin(), ['serve', ...(more.length ? [] : ['--plain-http']), '--port', String(PORT), '--test-cost', '--host-token', TOKEN, '--password-env', 'HEAT3D_SMOKE_PW', '--allow-origin', new URL(APP).origin, ...(OLD ? ['--allow-origin', new URL(OLD).origin] : []), '--max-per-addr', '16', '--state-dir', STATE, '--name', 'Real', '--no-update-check', ...more.map((m) => m.replace('STATE', STATE))], { env: { ...process.env, HEAT3D_SMOKE_PW: 'a real smoke password' }, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
    server.stderr.on('data', () => {});
    for (let i = 0; i < 100 && !(await fetch(`${scheme}://127.0.0.1:${PORT}/session.json`).then((r) => r.ok, () => false)); i++) await wait(100);
  };
  let server;
  await start();
  const line = await impair({ target: PORT, delay: Number(arg('delay', '150')), jitter: Number(arg('jitter', '90')), loss: Number(arg('loss', '0.02')), burst: 0.02, seed: 5 });
  const people = [];
  try {
    const own = more.length ? `${scheme}://127.0.0.1:${PORT}/` : APP;
    const host = await open('host', `&session=${encodeURIComponent(`${scheme}://127.0.0.1:${PORT}`)}#host=${TOKEN}`, own);
    people.push(host);
    await until(host, () => window.__heat3dSession.store.getState().state === 'joined');
    const url = `${scheme}://127.0.0.1:${line.port}`;
    const anna = await open('member', `&session=${encodeURIComponent(url)}`, more.length ? `${url}/` : OLD || APP);
    people.push(anna);
    await S(anna, (url) => window.__heat3dSession.client.join({ url, name: 'Anna', password: 'a real smoke password' }), url);
    const id = await until(anna, () => window.__heat3dSession.store.getState().me);
    await S(host, (id) => window.__heat3dSession.client.admin('admit', id, { role: 'elevated' }), id);
    check('the member is in', await until(anna, () => window.__heat3dSession.store.getState().state === 'joined'));
    await run(host, anna, line, { kill: () => new Promise((done) => (server.once('exit', done), server.kill())), start, state: STATE });
  } catch (e) {
    check('ran to its end', false, String(e).slice(0, 1600));
  } finally {
    for (const v of people) await v.ctx.close().catch(() => undefined);
    line.close();
    server.kill();
  }
}

// ------------------------------------------------------------ planned together, then compared with what happened

const board = (v) => use(v, ['state/planStore.ts'], (m) => { const p = m.usePlanStore.getState().plan; return JSON.stringify({ f: p.figures, a: p.arrows, n: p.notes, d: p.debrief ?? null, t: p.teams }); });
async function sameBoard(what, host, anna, ms = 15_000) {
  let a;
  let b;
  for (const end = Date.now() + ms; Date.now() < end; await wait(300)) {
    [a, b] = await Promise.all([board(host), board(anna)]);
    const sort = (s) => JSON.stringify(Object.fromEntries(Object.entries(JSON.parse(s)).map(([k, x]) => [k, Array.isArray(x) ? [...x].sort((p, q) => (p.id < q.id ? -1 : 1)) : x])));
    if (sort(a) === sort(b)) return check(what, true, `${JSON.parse(a).f.length} units, ${JSON.parse(a).a.length} routes`);
  }
  return check(what, false, `${a?.length} and ${b?.length} characters`);
}
const verdicts = (v) =>
  until(v, async () => {
    const { useDebrief } = await window.__3dheat.modules['state/debriefStore']();
    const s = useDebrief.getState();
    return s.result ? JSON.stringify({ units: s.result.units.map((u) => [u.label, u.unit, u.verdict, Math.round(u.offShare * 1000)]).sort(), steps: s.result.steps.length, end: Math.round(s.result.end), unmatched: s.result.unmatched }) : null;
  });

async function planned(files) {
  // Who went where, read on a page of its own: the plan is made before anybody has the replay.
  const scout = await open('scout');
  await load(scout, files);
  const units = await use(scout, ['state/store.ts'], (m) => {
    const d = m.useStore.getState().dataset;
    const [t0] = d.timeRange;
    const by = new Map();
    for (let r = 0; r < d.count; r++) {
      const p = d.personId[r];
      if (!Number.isFinite(d.px[r]) || d.time[r] > t0 + 180) continue;
      const l = by.get(p) ?? by.set(p, []).get(p);
      l.push([d.time[r] - t0, d.px[r], d.py[r], d.pz[r], d.teamId?.[r] ?? 0]);
    }
    const out = [];
    for (const [p, l] of by) {
      l.sort((a, b) => a[0] - b[0]);
      if (l.length < 20 || !d.personLabels[p]) continue;
      const pts = [0, 0.33, 0.66, 0.999].map((k) => l[Math.floor(k * l.length)]);
      const way = pts.slice(1).reduce((n, q, i) => n + Math.hypot(q[1] - pts[i][1], q[3] - pts[i][3]), 0);
      out.push({ label: d.personLabels[p], team: pts[0][4], way, pts: pts.map(([, x, y, z]) => ({ x, y, z })) });
    }
    return out.sort((a, b) => b.way - a.way).slice(0, 4);
  });
  await scout.ctx.close();
  if (!check('the replay has units that move', units.length === 4)) return;
  await session(async (host, anna, line) => {
    const place = (v, list) =>
      use(v, ['state/planStore.ts'], async (m, list) => {
        const st = m.usePlanStore.getState;
        const ids = [];
        for (const u of list) {
          st().setTeam(st().plan.teams[Math.min(u.team, st().plan.teams.length - 1)].id);
          st().setKind(st().kind);
          st().click(u.pts[0], null);
          const id = st().selected;
          ids.push(id);
          st().setLabel(id, u.label);
          st().setArrowStyle('move');
          st().click(u.pts[0], id);
          for (const q of u.pts.slice(1)) st().click(q, null);
          st().finish();
          for (let i = 0; i < 50 && st().routing; i++) await new Promise((r) => setTimeout(r, 100));
        }
        return ids;
      }, list);
    for (const v of [host, anna]) await use(v, ['state/raceStore.ts'], (m) => m.useRaceStore.getState().setTab('tactics'));
    await wait(1500);
    // Both at once, as people do.
    await Promise.all([place(host, units.slice(0, 2)), place(anna, units.slice(2))]);
    await sameBoard('planned by both at once: one plan', host, anna);
    line.drop(3000);
    await use(anna, ['state/planStore.ts'], (m) => { const s = m.usePlanStore.getState(); s.setStepSeconds(0, 180); });
    await sameBoard('... also what was changed while the line was down', host, anna, 25_000);
    for (const v of [host, anna]) await shot(v, 'planned');
    await load(host, files);
    check('the member gets the replay after both said yes', await share(host, anna));
    await loaded(anna);
    await wait(2000);
    check('the plan is still there beside the replay', JSON.parse(await board(host)).f.length === 4 && JSON.parse(await board(anna)).f.length === 4);
    await S(host, async () => (await window.__3dheat.modules['state/debriefStore']()).useDebrief.getState().start());
    const a = await verdicts(host);
    await until(anna, async () => !!(await window.__3dheat.modules['state/planStore']()).usePlanStore.getState().plan.debrief);
    await S(anna, async () => (await window.__3dheat.modules['state/debriefStore']()).useDebrief.getState().open());
    let b = await verdicts(anna);
    check('every planned unit is found in the replay by its name', a && JSON.parse(a).units.filter((u) => u[1]).length === 4, a ? `${JSON.parse(a).units.filter((u) => u[1]).length} of 4` : 'no comparison');
    check('both read the same comparison', !!a && a === b, a === b ? '' : `${a?.length} and ${b?.length} characters`);
    await S(anna, async () => {
      const { useDebrief } = await window.__3dheat.modules['state/debriefStore']();
      const s = useDebrief.getState();
      const [one, two] = s.result.units.filter((u) => u.unit);
      s.setMatch(one.figure, two.unit);
    });
    await sameBoard('a match the member put right holds for both', host, anna);
    await wait(1500);
    const c = await verdicts(host);
    b = await verdicts(anna);
    check('... and both read the new comparison', c === b && c !== a);
    for (const v of [host, anna]) await shot(v, 'compared');
  });
}

// ------------------------------------------------------------ matches picked with other files beside them

async function folder() {
  const dir = mkdtempSync(join(tmpdir(), 'heat3d-folder-'));
  const put = (name, text) => (writeFileSync(join(dir, name), text), join(dir, name));
  const table = (shift) => ['time,player,team,x,y,z', ...Array.from({ length: 400 }, (_, i) => `${i / 4},p${i % 4},t${i % 2},${(i % 40) + shift},0,${i % 25}`)].join('\n');
  const theirs = [put('a.csv', table(0)), put('a.match.json', '{}'), put('b.csv', table(5))];
  const others = [put('notes.txt', 'a line\nanother line\n'), put('letter.pdf', '%PDF-1.4 made up'), put('b.docx', 'made up'), put('c.match.json', '{}'), put('town.obj', 'v 0 0 0\nv 9 0 0\nv 0 0 9\nf 1 3 2\n')];
  await session(async (host, anna) => {
    await load(host, [...others, ...theirs]);
    // Nobody has said yes yet: the member may know that something is there, not what it is called.
    const asks = await until(host, () => !!document.querySelector('[data-testid="room-host-share"], [data-testid="agree-yes"], [data-testid="data-out"]'));
    check('the host is asked', asks);
    await wait(3000);
    const out = await S(host, () => document.querySelector('[data-testid="data-out"]')?.textContent ?? '');
    check('... and told how many matches', out.includes('2'), out);
    await shot(host, 'asked');
    const before = await S(anna, () => JSON.stringify(window.__heat3dSession.room.useRoom.getState().doc) + document.body.textContent);
    const told = [...others, ...theirs, dir].map((f) => basename(f)).filter((n) => before.includes(n));
    check('the member reads no name before the yes', !told.length && !(await S(anna, () => !!window.__3dheat.useStore.getState().dataset)), told.map((n) => `${n}: ...${before.slice(Math.max(0, before.indexOf(n) - 80), before.indexOf(n) + 40)}`).join(' | '));
    check('the member gets the matches', await share(host, anna, ['data']));
    await loaded(anna);
    const names = (v) => use(v, ['session/dataRefs.ts'], (m) => (m.loadedData().source ?? m.loadedData().picked).map((p) => p.file.name).sort().join());
    const got = await names(anna);
    await shot(anna, 'arrived');
    check('the host picked all of them', (await names(host)).split(',').length === others.length + theirs.length);
    check('what arrived is the matches and what is read beside them', got === 'a.csv,a.match.json,b.csv', got);
    const rows = (v) => S(v, () => window.__3dheat.useStore.getState().dataset.count);
    check('both have the same rows', (await rows(host)) === 800 && (await rows(anna)) === 800, `${await rows(host)} and ${await rows(anna)}`);
  });
}

// ------------------------------------------------------------ people: the same step, the same thing in the hand

async function people(files) {
  await session(async (host, anna) => {
    await load(host, files);
    await load(anna, files);
    await use(host, ['state/raceStore.ts', 'state/store.ts'], (m) => (m.useRaceStore.getState().setTab('match'), m.useStore.getState().setMode('team')));
    await wait(6000);
    const moments = await use(host, ['state/store.ts', 'data/worldUnits.ts'], (m) => {
      const d = m.useStore.getState().dataset;
      const upm = m.unitsPerMetreOf(d) || 1;
      const by = new Map();
      for (let r = 0; r < d.count; r++) if (Number.isFinite(d.px[r])) (by.get(d.personId[r]) ?? by.set(d.personId[r], []).get(d.personId[r])).push(r);
      const held = d.attrs.find((a) => a.categories?.length > 1 && /^(held|holding|item|weapon)(_?(name|item|class))?$/i.test(a.name));
      const out = { walks: [], runs: [], hands: [] };
      for (const [p, rows] of by) {
        if (rows.length < 200 || (d.yaw && !rows.some((r) => Number.isFinite(d.yaw[r])))) continue;
        rows.sort((a, b) => d.time[a] - d.time[b]);
        const took = new Set();
        for (let i = 6; i + 6 < rows.length; i += 3) {
          const [a, r, b] = [rows[i - 6], rows[i], rows[i + 6]];
          const dt = d.time[b] - d.time[a];
          if (dt <= 0 || dt > 4) continue;
          const v = Math.hypot(d.px[b] - d.px[a], d.pz[b] - d.pz[a]) / upm / dt;
          const kind = v > 1 && v < 2.2 ? 'walks' : v > 3 && v < 6 ? 'runs' : null;
          const at = { p, t: d.time[r], x: d.px[r], y: d.py[r], z: d.pz[r], upm };
          if (kind && !took.has(kind) && out[kind].length < 3) took.add(kind), out[kind].push(at);
          if (held && !took.has('hands') && out.hands.length < 3 && held.data[rows[i - 3]] !== held.data[r] && held.data[r] === held.data[rows[i + 3]]) took.add('hands'), out.hands.push(at);
        }
      }
      return { ...out, held: held?.name ?? null };
    });
    console.log(`  moments: ${moments.walks.length} walking, ${moments.runs.length} running, ${moments.hands.length} with something else in the hand (${moments.held ?? 'no such column'})`);
    // Only the scene: what lies over it names people and shows the others' pointers.
    for (const v of [host, anna]) await v.page.addStyleTag({ content: 'body.bare .stage > *:not(canvas):not(:has(canvas)) { visibility: hidden !important; } body.bare .session-panel, body.bare .toast { display: none !important; }' });
    const at = async (v, m) => {
      await use(v, ['state/store.ts'], (_, m) => {
        const s = window.__3dheat.useStore.getState();
        s.setPlaying(false);
        s.patchTimeline({ mode: 'play' });
        document.body.classList.add('bare');
        const e = window.__3dheat_engine;
        const [dx, dy, dz] = [2.2 * m.upm, 1.3 * m.upm, 2.2 * m.upm];
        const l = Math.hypot(dx, dy * 0.3, dz);
        e.setCameraPose({ x: m.x + dx, y: m.y + dy, z: m.z + dz }, { x: -dx / l, y: (-dy * 0.3) / l, z: -dz / l });
      }, m);
    };
    for (const kind of ['walks', 'runs', 'hands'])
      for (const [i, m] of moments[kind].entries()) {
        await S(host, (t) => { const s = window.__3dheat.useStore.getState(); s.setPlaying(false); s.seek(t); }, m.t);
        await wait(1500);
        for (const v of [host, anna]) await at(v, m);
        await wait(1800);
        const heads = await Promise.all([host, anna].map((v) => S(v, () => window.__3dheat_engine.live.playhead)));
        const pics = await Promise.all([host, anna].map((v) => v.page.screenshot({ type: 'png', timeout: 30_000 })));
        if (SHOTS) for (const [k, v] of [host, anna].entries()) (await import('node:fs')).writeFileSync(join(SHOTS, `${part}-${kind}-${i}-${v.label}.png`), pics[k]);
        const d = await S(host, async (pics) => {
          const [a, b] = await Promise.all(pics.map(async (p) => {
            const bmp = await createImageBitmap(await (await fetch(`data:image/png;base64,${p}`)).blob());
            const c = new OffscreenCanvas(bmp.width, bmp.height).getContext('2d');
            c.drawImage(bmp, 0, 0);
            return c.getImageData(bmp.width * 0.3, bmp.height * 0.15, bmp.width * 0.4, bmp.height * 0.7).data;
          }));
          let off = 0;
          let flat = 0;
          for (let i = 0; i < a.length; i += 4) {
            if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 60) off++;
            if (i > 4 && a[i] === a[i - 4] && a[i + 1] === a[i - 3]) flat++;
          }
          return { off: (400 * off) / a.length, flat: (400 * flat) / a.length };
        }, pics.map((p) => p.toString('base64')));
        check(`${kind} ${i + 1}: both draw the same person the same way`, Math.abs(heads[0] - heads[1]) < 0.002 && d.off < 0.5 && d.flat < 99.5, `${d.off.toFixed(2)} % of the picture differs, moments ${Math.round(1000 * Math.abs(heads[0] - heads[1]))} ms apart`);
      }
    check('there was somebody to look at', moments.walks.length + moments.runs.length > 0);
  });
}

// ------------------------------------------------------------ a simulated best lap

async function laps(files) {
  await session(async (host, anna, line) => {
    await S(host, () => { const i = Object.assign(document.createElement('input'), { type: 'file', multiple: true, id: 'lap-files' }); i.style.display = 'none'; document.body.append(i); });
    await host.page.setInputFiles('#lap-files', files);
    await S(host, async () => {
      const p = await window.__heat3dSession.room.probe();
      p.useRaceStore.getState().setTab('race');
      await p.loadLapFiles([...document.querySelector('#lap-files').files]);
    });
    check('the member gets the laps after both said yes', await share(host, anna));
    const here = (v) => S(v, async () => JSON.stringify(await (await window.__heat3dSession.room.probe()).lapsHere()));
    const coach = (v) => S(v, async () => JSON.stringify((await window.__heat3dSession.room.probe()).useRaceStore.getState().laps.filter((l) => l.coach).map((l) => l.coach)));
    let a;
    let b;
    for (const end = Date.now() + 30_000; Date.now() < end && (!a || a !== b); await wait(400)) [a, b] = await Promise.all([here(host), here(anna)]);
    check('the same laps, number for number, shown the same way', a === b, a === b ? `${JSON.parse(a).laps.length} laps` : `host ${JSON.parse(a).laps.length} laps, member ${JSON.parse(b).laps.length}; ${Object.keys(JSON.parse(a)).filter((k) => JSON.stringify(JSON.parse(a)[k]) !== JSON.stringify(JSON.parse(b)[k])).join()}`);
    [a, b] = await Promise.all([coach(host), coach(anna)]);
    check('the best lap’s advice is the same, corner for corner', a.length > 10 && a === b, `${a.length} and ${b.length} characters`);
    line.drop(3000);
    await S(host, async () => { const p = await window.__heat3dSession.room.probe(); p.useRaceStore.getState().patchReplay({ playing: true }); });
    await wait(9000);
    const gaps = await Promise.all([host, anna].map((v) => S(v, async () => { const p = await window.__heat3dSession.room.probe(); const c = window.__heat3dSession.client.clock; return [p.raceClock.time, c.now()]; })));
    const off = 1000 * (gaps[1][0] - gaps[0][0]) - (gaps[1][1] - gaps[0][1]);
    check('both drive at the same moment', gaps[0][0] > 0 && Math.abs(off) < 80, `${Math.round(off)} ms apart`);
    for (const v of [host, anna]) await shot(v, 'best-lap');
  });
}

// ------------------------------------------------------------ the team debrief, the charts, the room

/** Both read the same of `fn` within `ms`; says what it is. */
async function alike(what, all, paths, fn, say = () => '', ms = 20_000) {
  let got = [];
  for (const end = Date.now() + ms; Date.now() < end; await wait(400)) {
    got = await Promise.all(all.map((v) => use(v, paths, fn).catch((e) => String(e))));
    if (got[0] && got.every((g) => g === got[0])) return check(what, true, say(got[0]));
  }
  return check(what, false, got.map((g) => String(g).length).join(' and ') + ' characters');
}

async function debriefed(files) {
  await session(async (host, anna, line) => {
    await load(host, files);
    check('the member gets the match', await share(host, anna, ['data']));
    await loaded(anna);
    await wait(3000);
    const both = [host, anna];
    await alike('the same room for both: who is in, and with which role', both, ['session/store.ts'], (m) => JSON.stringify(m.useSessionStore.getState().members.map((x) => [x.id, x.name, x.role, x.connected]).sort()));
    await use(host, ['state/raceStore.ts', 'state/store.ts'], (m) => (m.useRaceStore.getState().setTab('match'), m.useStore.getState().setMode('team')));
    await use(host, ['teamwork/client.ts'], (m) => void m.runTeamwork());
    const counts = (v) => until(v, async () => { const s = (await import('/src/teamwork/client.ts')).useTeamwork.getState(); return s.state === 'done' ? JSON.stringify(s.done.report.findings.map((f) => [f.id, Math.round(f.t * 10)])) : s.state === 'failed' ? 'failed' : null; }, null, 240_000);
    const [a, b] = await Promise.all(both.map(counts));
    if (!check('opened by the host it is measured for both, with the same findings', a && a !== 'failed' && JSON.parse(a).length > 0 && a === b, `${a && a !== 'failed' ? JSON.parse(a).length : a} and ${b && b !== 'failed' ? JSON.parse(b).length : b} findings`)) return;
    const pick = (v, i) => use(v, ['teamwork/client.ts', 'ui/teamwork/go.ts'], (m, i) => { const { done } = m.useTeamwork.getState(); const f = done.report.findings[i % done.report.findings.length]; m.goTo(window.__heat3dSession.client.engine, done, f, 'above'); return f.id; }, i);
    const shown = (v) => use(v, ['teamwork/client.ts', 'teamwork/lines.ts'], (m) => [m.useTeamwork.getState().picked, !!m.useTeamLines.getState().lines]);
    for (const [who, v, other, i] of [['host', host, anna, 1], ['member', anna, host, 4]]) {
      if (who === 'member') line.drop(3000);
      const id = await pick(v, i);
      let s;
      for (const end = Date.now() + 15_000; Date.now() < end; await wait(300)) if ((s = await shown(other))[0] === id && s[1]) break;
      check(`a finding the ${who} picks is picked and drawn for the other${who === 'member' ? ', the line cut meanwhile' : ''}`, s[0] === id && s[1], `${s[1] ? 'drawn' : 'not drawn'}`);
      await alike('both stand at its moment', both, ['state/store.ts'], () => String(Math.round(window.__heat3dSession.client.engine.live.playhead * 5)));
      for (const w of both) await shot(w, `finding-${who}`);
    }
    await use(host, ['ui/chartsBar/place.ts', 'state/store.ts'], (m) => { for (const s of m.starters(m.useStore.getState().dataset).slice(0, 3)) m.own(s); });
    await wait(1500);
    await alike('the same charts in the bar for both', both, ['volumes/signs/bar.ts', 'volumes/signs/store.ts', 'volumes/store.ts', 'state/store.ts'], (m) => m.barSigns(m.useStore.getState().dataset, m.useSignStore.getState().signs, m.useVolumeStore.getState().volumes, m.useBar.getState().off).map((s) => (s.from ?? s.id).replace(/^(?!bar:).*/, 'own')).sort().join(','), (s) => `${s.split(',').length} charts`);
    await use(anna, ['teamwork/client.ts'], (m) => m.clearTeamwork());
    await wait(3000);
    check('put away by the member it is away for the host', await use(host, ['teamwork/client.ts'], (m) => m.useTeamwork.getState().state === 'idle'));
  });
}

// ------------------------------------------------------------ the World map: where one looks, marked places

async function world(files) {
  await session(async (host, anna, line) => {
    await load(host, files);
    const hostId = await S(host, () => window.__heat3dSession.store.getState().me);
    const annaId = await S(anna, () => window.__heat3dSession.store.getState().me);
    for (const v of [host, anna]) await use(v, ['state/raceStore.ts'], (m) => m.useRaceStore.getState().setTab('globe'));
    const open_ = (v) => until(v, async () => !!(await import('/src/globe/viewShare.ts')).globeView.cam, null, 90_000);
    check('the World map is open for both', (await Promise.all([host, anna].map(open_))).every(Boolean));
    const point = async (v) => { const b = await v.page.locator('canvas').first().boundingBox(); for (let i = 0; i < 6; i++) { await v.page.mouse.move(b.x + b.width / 2 + i * 6, b.y + b.height / 2 + i * 3); await wait(120); } };
    /** What `v` has heard of member `id`: nothing, the camera, or the pointer too. */
    const heard = (v, id) => use(v, ['session/globeLive.ts'], (m, id) => (m.onGlobe().includes(id) ? (m.globePointers(performance.now(), (i) => ({ name: String(i), colour: '#fff' })).some((p) => p.name === String(id)) ? 'pointer' : 'camera') : ''), id);
    const hears = async (v, other, id, want, ms = 20_000) => {
      let h;
      for (const end = Date.now() + ms; Date.now() < end; await wait(300)) { await point(other); if ((h = await heard(v, id)) === want) return true; }
      console.log(`  heard: ${h || 'nothing'}; the pointer there: ${await use(other, ['globe/viewShare.ts'], (m) => JSON.stringify([!!m.globeView.pointer, !!m.globeView.cam]))}`);
      await shot(other, 'not-heard');
      return false;
    };
    const none = async (v, other, id) => { for (const end = Date.now() + 7000; Date.now() < end; await wait(300)) { await point(other); if (await heard(v, id)) return false; } return true; };
    const recording = await until(host, async () => !!(await import('/src/globe/unitsStore.ts')).useGlobeUnits.getState().recording, null, 90_000);
    check('the recording stands on the host’s map', recording);
    check('not shared: the member hears nothing of where the host looks', await none(anna, host, hostId));
    check('the host reads that only it sees that', await host.page.getByTestId('globe-alone').isVisible());
    check('the host sees where the member points, who has nothing of its own there', await hears(host, anna, annaId, 'pointer'));
    await shot(host, 'alone');
    check('the member gets the recording', await share(host, anna, ['data'], 300_000));
    for (const v of [host, anna]) await S(v, () => window.__heat3dSession.store.setState({ panel: false }));
    check('shared: the member sees where the host points', await hears(anna, host, hostId, 'pointer', 60_000));
    check('and the line on the host’s map is gone', !(await host.page.getByTestId('globe-alone').isVisible()));
    await wait(2000);
    check('the recording stands on the member’s map too', await until(anna, async () => !!(await import('/src/globe/unitsStore.ts')).useGlobeUnits.getState().recording, null, 90_000));
    const pin = (v, text, d) => use(v, ['globe/pins.ts', 'globe/viewShare.ts'], (m, [text, d]) => m.useGlobePins.getState().add({ lat: m.globeView.cam.lat + d, lon: m.globeView.cam.lon + d, text, color: [1, 0.5, 0.2], author: '', key: '' }), [text, d]);
    await pin(host, 'A test place', 0.01);
    line.drop(2500);
    await pin(anna, 'Another test place', -0.01);
    await alike('places marked by both are there for both, the line cut meanwhile', [host, anna], ['globe/pins.ts'], (m) => { const p = m.useGlobePins.getState().doc.pins; return p.length === 2 ? JSON.stringify(p.map((x) => [x.id, x.lat, x.lon, x.text]).sort()) : ''; }, (s) => `${JSON.parse(s).length} places`);
    await use(host, ['globe/layerActions.ts', 'globe/viewShare.ts'], async (m) => {
      const { lat, lon } = m.globeView.cam;
      const ring = [[lon - 0.1, lat - 0.1], [lon + 0.1, lat - 0.1], [lon + 0.1, lat + 0.1], [lon - 0.1, lat - 0.1]];
      await m.loadGlobeFile(new File([JSON.stringify({ type: 'FeatureCollection', features: [{ type: 'Feature', properties: { name: 'mine' }, geometry: { type: 'Polygon', coordinates: [ring] } }] })], 'own-test-area.geojson'));
    });
    check('with a file of its own on the map the host’s place is its own again', await hears(anna, host, hostId, '', 15_000) && await none(anna, host, hostId));
    for (const v of [host, anna]) await shot(v, 'own-file');
    await host.page.getByTestId('globe-show-place').click({ timeout: 10_000 });
    check('"Show the others": the member sees where the host points', await hears(anna, host, hostId, 'pointer'));
    check('and learns nothing of the file itself', await use(anna, ['globe/layerStore.ts'], (m) => { const s = m.useGlobeLayers.getState(); return !s.shapes && !JSON.stringify(window.__heat3dSession.client.view?.state?.() ?? '').includes('own-test-area'); }));
    for (const v of [host, anna]) await shot(v, 'shown');
  });
}

// ------------------------------------------------------------ the session from before, after the app was gone

async function kept(dist) {
  await session(
    async (host, anna, line, server) => {
      const me = await S(anna, () => window.__heat3dSession.store.getState().me);
      const state = (v) => S(v, () => window.__heat3dSession.store.getState().state);
      await wait(2500);
      await server.kill();
      check('the member reads that it is coming back', await until(anna, () => window.__heat3dSession.store.getState().state === 'reconnecting', null, 20_000));
      await wait(2000);
      await server.start();
      check('the host is back in its session', await until(host, () => window.__heat3dSession.store.getState().state === 'joined', null, 60_000));
      // The question stands over the view while the session panel is closed.
      await S(host, () => window.__heat3dSession.store.setState({ panel: false }));
      const bar = host.page.getByTestId('kept-bar');
      check('the host is asked about the session from before', await bar.waitFor({ timeout: 20_000 }).then(() => true, () => false));
      check('the host sees nobody else in it', await S(host, () => window.__heat3dSession.store.getState().members.filter((m) => m.connected).length === 1 && !document.querySelector('[data-testid=session-here]')), await S(host, () => JSON.stringify([window.__heat3dSession.store.getState().members.map((m) => [m.id, m.connected]), document.querySelector('[data-testid=session-here]')?.textContent?.length ?? 0])));
      await shot(host, 'asked');
      // Nobody is let in while it waits, however often they try.
      let inside = false;
      for (const end = Date.now() + 12_000; Date.now() < end; await wait(300)) inside ||= (await state(anna)) === 'joined';
      check('until the answer nobody else is in', !inside, await state(anna));
      if (inside) console.log(readFileSync(join(server.state, 'audit.log'), 'utf8').split('\n').slice(-8).join('\n'));
      check('its buttons lie on top', await bar.evaluate((b) => [...b.querySelectorAll('button')].every((x) => { const r = x.getBoundingClientRect(); return x.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); })));
      await host.page.getByTestId('kept-go-on').first().click();
      check('one click, and the member is back by itself, the same one', await until(anna, (me) => { const s = window.__heat3dSession.store.getState(); return s.state === 'joined' && s.me === me; }, me, 60_000), await state(anna));
      check('the host sees the member, and is asked no more', (await until(host, (me) => window.__heat3dSession.store.getState().members.some((m) => m.id === me && m.connected), me)) && !(await bar.isVisible()));
      await shot(host, 'went-on');
      // Once more, and ended this time.
      await wait(2500);
      await server.kill();
      await wait(1000);
      await server.start();
      await until(host, () => window.__heat3dSession.store.getState().state === 'joined', null, 60_000);
      await host.page.getByTestId('kept-end').first().click({ timeout: 30_000 });
      await wait(12_000);
      check('ended: the member does not come back into it', (await state(anna)) !== 'joined', await state(anna));
    },
    ['--network-later', '--no-local-claim', '--web', dist, '--keep-session', 'STATE/session-keep.json'],
  );
}

if (args.includes('--kept')) (part = 'kept'), await kept(arg('kept'));
for (const [i, f] of all('debrief').entries()) (part = `debrief ${i + 1}`), await debriefed(f);
for (const [i, f] of all('world').entries()) (part = `world ${i + 1}`), await world(f);
if (args.includes('--folder')) (part = 'folder'), await folder();
for (const [i, f] of all('plan').entries()) (part = `plan ${i + 1}`), await planned(f);
for (const [i, f] of all('people').entries()) (part = `people ${i + 1}`), await people(f);
for (const [i, f] of all('laps').entries()) (part = `laps ${i + 1}`), await laps(f);
if (errors.length) console.log(`page errors:\n  ${[...new Set(errors)].slice(0, 20).join('\n  ')}`);
await browser.close();
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed || errors.length ? 1 : 0);
