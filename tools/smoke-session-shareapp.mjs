/**
 * Sharing from the desktop app, end to end, with the member on a bad line (`net-impair.mjs`: delay, jitter, loss):
 * the real app hosts, hidden (`release-app-page.mjs`), with its own server, a synthetic levels folder and a data folder of its
 * own; the member is a browser on the page the app's session server hands out, over TLS, with no packs of its own.
 *
 * - The app itself draws a match's vehicles with the levels folder's figure pack and its people (with their joints)
 *   with the game's model pack: both are handed to its window by its own server.
 * - It loads its car file and two laps and lines them up: the room asks for the bodies those draw only, the match and
 *   the laps. The host is asked once, the member once for each, and the member then has the same match, the same laps
 *   under the same ids number for number, draws the same cars and figures, and follows the reference, the hidden
 *   laps, the race tab and the race's clock.
 * - One lap more, in a third car: the host is asked, the member takes both by itself, and only what is new is fetched.
 *
 *   node tools/smoke-session-shareapp.mjs --app EXE [--delay MS] [--jitter MS] [--loss P] [--shots DIR]
 *
 * EXE: the release app with the page's `dist` beside it as `web`. Windows, no window opens; exits 1 when a check fails.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from './browser-guard.mjs';
import { NO_REPORTS } from './own-app-env.mjs';
import { dropInApp, holdFiles, openAppPage } from './release-app-page.mjs';
import { impair } from './net-impair.mjs';
import { syntheticCarFile } from './synthetic-cars.mjs';
import { tickAgreement } from './share-agree.mjs';

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
};
const EXE = arg('app', process.env.HEAT3D_APP_EXE ?? '');
const SHOTS = arg('shots', '');
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const PASSWORD = 'an app share smoke password';
const work = mkdtempSync(join(tmpdir(), 'heat3d-shareapp-'));
const levels = join(work, 'levels');

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` - ${detail}` : ''}`);
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------ a synthetic levels folder

const put = (rel, bytes) => {
  const f = join(levels, rel);
  mkdirSync(join(f, '..'), { recursive: true });
  writeFileSync(f, bytes);
  return f;
};
/** A glb of boxes `[x, y, z, w, h, d]` in metres, as one hull (the same at every level of detail). */
function glb(boxes) {
  const p = [];
  const idx = [];
  for (const [x, y, z, w, h, d] of boxes) {
    const at = p.length / 3;
    for (const [a, b, c] of [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1], [0, 1, 0], [1, 1, 0], [1, 1, 1], [0, 1, 1]]) p.push(x + (a - 0.5) * w, y + b * h, z + (c - 0.5) * d);
    for (const i of [0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6, 0, 4, 5, 0, 5, 1, 1, 5, 6, 1, 6, 2, 2, 6, 7, 2, 7, 3, 3, 7, 4, 3, 4, 0]) idx.push(at + i);
  }
  const pos = Buffer.from(new Float32Array(p).buffer);
  const ids = Buffer.from(new Uint16Array(idx.length + (idx.length % 2)).fill(0).map((_, i) => idx[i] ?? 0).buffer);
  const axis = (k, f) => f(...p.filter((_, i) => i % 3 === k));
  const json = Buffer.from(
    JSON.stringify({
      asset: { version: '2.0' },
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [{ name: 'unit', children: [1, 2, 3] }, ...[0, 1, 2].map((k) => ({ name: `lod${k}`, children: [4 + k] })), ...[0, 1, 2].map(() => ({ name: 'hull', mesh: 0 }))],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
      accessors: [
        { bufferView: 0, componentType: 5126, count: p.length / 3, type: 'VEC3', min: [0, 1, 2].map((k) => axis(k, Math.min)), max: [0, 1, 2].map((k) => axis(k, Math.max)) },
        { bufferView: 1, componentType: 5123, count: idx.length, type: 'SCALAR' },
      ],
      bufferViews: [
        { buffer: 0, byteOffset: 0, byteLength: pos.length },
        { buffer: 0, byteOffset: pos.length, byteLength: idx.length * 2 },
      ],
      buffers: [{ byteLength: pos.length + ids.length }],
    }),
  );
  const js = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, 0x20)]);
  const words = (...n) => Buffer.from(new Uint32Array(n).buffer);
  return Buffer.concat([words(0x46546c67, 2, 28 + js.length + pos.length + ids.length), words(js.length, 0x4e4f534a), js, words(pos.length + ids.length, 0x004e4942), pos, ids]);
}
/** A person in boxes, `t` tall, arms out, with the joints a people's pack carries. */
const person = (t) => glb([[0, 0, -0.1, 0.12, t * 0.5, 0.12], [0, 0, 0.1, 0.12, t * 0.5, 0.12], [0, t * 0.5, 0, 0.25, t * 0.33, 0.4], [0, t * 0.85, 0, 0.2, t * 0.15, 0.2], [0, t * 0.76, -0.5, 0.1, 0.1, 0.6], [0, t * 0.76, 0.5, 0.1, 0.1, 0.6]]);
const side = (s, z) => ({ [`hip_${s}`]: [0, 0.94, z * 0.1], [`knee_${s}`]: [0, 0.5, z * 0.1], [`ankle_${s}`]: [0, 0.08, z * 0.1], [`shoulder_${s}`]: [0, 1.42, z * 0.22], [`elbow_${s}`]: [0, 1.42, z * 0.52], [`wrist_${s}`]: [0, 1.42, z * 0.8] });
const RIG = { format: 1, pose: 'tpose', armed: false, points: { pelvis: [0, 0.95, 0], spine: [0, 1.15, 0], neck: [0, 1.5, 0], head: [0, 1.65, 0], ...side('l', -1), ...side('r', 1) } };

const carFile = put('synthrace/synthrace.h3dcars', Buffer.from(syntheticCarFile(4, 'synthrace', 9000)));
put('figure-packs/mine/figures.json', readFileSync(new URL('../native/vectors/share/figures.json', import.meta.url)));
// Two games of people: a match of one, and one no match is of.
for (const game of ['synthteam', 'synthsiege']) {
  const units = {};
  for (const [i, u] of ['one', 'two', 'three'].entries()) {
    units[`${game}_${u}`] = { file: `${u}.glb`, name: `${game} ${u}`, domain: 'person', type: 'agent', kind: 'agent', rig: RIG };
    put(`model-packs/${game}/${u}.glb`, person(1.7 + i / 20));
  }
  put(`model-packs/${game}/model-pack.json`, JSON.stringify({ format: '3dheat-model-pack', version: 1, game, units }));
}
const rows = ['t,player,vehicle,x,y,z'];
for (let i = 0; i < 120; i++)
  ['synth_tank_one', 'synth_tank_two', 'synthteam_one', 'synthteam_three'].forEach((u, p) => {
    const a = i / 20 + p;
    rows.push(`${(i / 2).toFixed(1)},p${p},${u},${(Math.cos(a) * (60 + p * 10)).toFixed(2)},${(Math.sin(a) * (60 + p * 10)).toFixed(2)},0`);
  });
const match = join(work, 'match1.csv');
writeFileSync(match, rows.join('\n') + '\n');

/** A lap of a round course in car number `ordinal`, `slower` than the best, as the capture tool writes it. */
function lapFile(name, ordinal, slower) {
  const ch = { time: [], x: [], y: [], z: [], speed: [], throttle: [], lateralG: [] };
  for (let i = 0; i < 600; i++) {
    const a = (i / 599) * 2 * Math.PI;
    ch.time.push(+(((a * 100) / 30) * slower).toFixed(3));
    ch.x.push(+(Math.cos(a) * (100 + slower)).toFixed(3));
    ch.y.push(0);
    ch.z.push(+(Math.sin(a) * (100 + slower)).toFixed(3));
    ch.speed.push(30 / slower);
    ch.throttle.push(+(0.5 + 0.5 * Math.sin(a * 6)).toFixed(4));
    ch.lateralG.push(0.9);
  }
  const f = join(work, name);
  writeFileSync(f, JSON.stringify({ format: 'heat3d-lap', version: 1, game: 'synthrace', track: 'Round', car: { carOrdinal: ordinal, name: `Lap car ${ordinal}` }, lap: { complete: true, seconds: ch.time[599] }, channels: ch }));
  return f;
}

// ------------------------------------------------------------ the app hosts, the member comes over a bad line
const errors = [];
const listen = (label, page) => {
  page.on('pageerror', (e) => errors.push(`${label}: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && !/WebSocket|Failed to load resource|favicon|net::ERR/.test(m.text()) && errors.push(`${label}: ${m.text()}`));
};
const S = (v, fn, a) => v.page.evaluate(fn, a);
const until = async (v, fn, a, ms = 30_000) => {
  const end = Date.now() + ms;
  for (;;) {
    if (await v.page.evaluate(fn, a).catch(() => false)) return true;
    if (Date.now() > end) return false;
    await wait(250);
  }
};
const shot = async (v, name) => SHOTS && (await v.page.screenshot({ path: join(SHOTS, `${name}.png`), timeout: 30_000 }).catch((e) => console.log(`(no picture ${name}: ${e.message.split('\n')[0]})`)));
/** Files given to the race tab's Load. */
async function loadLaps(v, files) {
  await holdFiles(v.page, files);
  await S(v, async () => (await window.__heat3dSession.room.probe()).loadLapFiles([...document.getElementById('__probe_files').files]));
}
/** The loaded laps, number for number, and what is said of them; the bodies drawn (`src/session/shareProbe.ts`). */
const laps = (v) => S(v, async () => JSON.stringify(await (await window.__heat3dSession.room.probe()).lapsHere()));
const bodies = (v) => S(v, async () => (await window.__heat3dSession.room.probe()).bodiesHere());
const room = (v) => S(v, () => window.__heat3dSession.room.useRoom.getState().doc);
/** The host says yes to every question until each kind is offered; the kinds of each question. */
async function hostShares(v, kinds, units, ms) {
  const asked = [];
  for (const end = Date.now() + ms; Date.now() < end; await wait(250)) {
    const doc = await room(v);
    if (kinds.every((k) => doc.offers.some((o) => o.kind === k && (!units[k] || o.units >= units[k])))) return { ok: true, asked };
    await tickAgreement(v.page);
    const ask = await S(v, () => (document.querySelector('[data-testid="room-host-share"]:not([disabled])') ? (window.__heat3dSession.room.useHostAsk.getState().ask?.needs.map((x) => x.kind) ?? null) : null));
    if (!ask) continue;
    asked.push(ask.join('+'));
    await S(v, () => document.querySelector('[data-testid="room-host-share"]')?.click());
    for (let i = 0; i < 6; i++) {
      await wait(400);
      await tickAgreement(v.page);
      await S(v, () => document.querySelector('.confirm .dialog-actions button.primary')?.click());
    }
  }
  return { ok: false, asked: [...asked, JSON.stringify((await room(v)).needs), JSON.stringify(await S(v, () => [...document.querySelectorAll('.toast')].map((x) => x.textContent)))] };
}

let app = null;
let browser = null;
let line = null;
try {
  app = await openAppPage({ exe: EXE, dir: join(work, 'app'), env: { HEAT3D_LEVELS: levels, HEAT3D_MODEL_PACK: '', HEAT3D_FIGURE_PACK: '' } });
  const host = { page: app.page };
  listen('app', app.page);
  check('the app hosts by itself', await until(host, () => { const s = window.__heat3dSession.store.getState(); return s.state === 'joined' && s.role === 'host'; }, null, 60_000), app.log().slice(-400));

  // ---------------------------------------------- the app draws with its own packs, without a session member
  await dropInApp(app.page, [match]);
  check('the app draws the vehicles with the figure pack and the people with the model pack of its levels folder', await until(host, () => window.__heat3dSession.room.modelNeeds().then((x) => x.rows > 0 && x.figures.length === 2 && x.models.length === 2 && !x.standIns.length), null, 90_000), `${JSON.stringify(await S(host, () => window.__heat3dSession.room.modelNeeds()))}`);
  const own = await bodies(host);
  check('... and has their data', Object.keys(own).length === 4 && !Object.values(own).includes('not here'), JSON.stringify(own));
  const rigs = await S(host, async () => (await (await fetch('/__heat3d/model-pack')).json()).packs.map((p) => `${p.game}:${Object.values(p.units).filter((u) => Object.keys(u.rig?.points ?? {}).length === 16).length}`).sort().join());
  check("the app's server hands out the people's joints", rigs === 'synthsiege:3,synthteam:3', rigs);

  // ---------------------------------------------- laps, a reference, one hidden, the race playing
  await loadLaps(host, [carFile, lapFile('a.json', 9000, 1), lapFile('b.json', 9002, 1.04)]);
  await S(host, async () => {
    const s = (await window.__heat3dSession.room.probe()).useRaceStore;
    s.getState().setTab('race');
    s.getState().setReference(s.getState().laps[1].id);
    s.getState().toggleLap(s.getState().laps[0].id);
  });
  check('the app draws both laps with its car file', await until(host, () => window.__heat3dSession.room.carsDrawn().then((c) => c.length === 2 && c.every((x) => !x.own))), JSON.stringify(await S(host, () => window.__heat3dSession.room.carsDrawn())));
  const want = { cars: 2, 'figure-pack': 2, 'model-pack': 2, laps: 2 };
  const asks = async () => Object.fromEntries((await room(host)).needs.map((n) => [n.kind, n.units ?? 0]));
  let a = await asks();
  for (const end = Date.now() + 30_000; Date.now() < end && !Object.entries(want).every(([k, n]) => a[k] === n); a = await asks()) await wait(300);
  check('the room asks for two cars, two figures, two people of one game and two laps only', Object.entries(want).every(([k, n]) => a[k] === n) && (await room(host)).needs.filter((n) => n.kind === 'model-pack').length === 1 && 'data' in a, JSON.stringify(a));
  check('what the room says names no path of this PC', !/[\\/]|h3dcars|\.json/.test(JSON.stringify(await room(host)).replace(/match1\.csv/g, '')), JSON.stringify((await room(host)).needs));

  // ---------------------------------------------- the member
  await S(host, () => window.__heat3dSession.store.getState().setPanel(true));
  await app.page.getByTestId('invite-password').fill(PASSWORD);
  await S(host, () => [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Set')?.click());
  check('the password is set', await until(host, () => !!window.__heat3dSession.store.getState().info?.passwordSet));
  line = await impair({ target: app.port, delay: Number(arg('delay', '60')), jitter: Number(arg('jitter', '80')), loss: Number(arg('loss', '0.03')), burst: 0.02 });
  browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--renderer-process-limit=2', '--num-raster-threads=2', NO_REPORTS] });
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 760 }, ignoreHTTPSErrors: true });
  const member = { page: await ctx.newPage() };
  listen('member', member.page);
  let fetched = [];
  member.page.on('request', (r) => {
    const m = /\/a\/([0-9a-f]{64})/.exec(r.url());
    if (m) fetched.push(m[1]);
  });
  await member.page.goto(`https://127.0.0.1:${line.port}/?backend=webgl2#join`, { waitUntil: 'commit', timeout: 120_000 });
  await member.page.waitForFunction(() => !!window.__heat3dSession?.room?.probe && !!window.__heat3dSession.client?.engine, null, { timeout: 180_000 });
  await member.page.fill('.session-join input[autocomplete="nickname"]', 'Alice');
  await member.page.fill('.session-join input[type="password"]', PASSWORD);
  await member.page.locator('.session-join button[type="submit"]').click();
  check('the member waits for the host', await until(host, () => window.__heat3dSession.store.getState().waiting.length === 1, null, 60_000));
  await S(host, () => [...document.querySelectorAll('.session-sec button.primary.small')].find((b) => /Let in/.test(b.textContent))?.click());
  check('the member is in over the bad line', await until(member, () => window.__heat3dSession.store.getState().state === 'joined', null, 60_000));
  const s1 = await hostShares(host, ['cars', 'figure-pack', 'model-pack', 'data', 'laps'], want, 120_000);
  check('the host is asked about the laps with the rest, and shares', s1.ok && s1.asked.some((x) => x.includes('laps')), JSON.stringify(s1.asked));
  await shot(host, '01-host');
  /** Yes to each question until `done` holds; the kinds asked about. */
  const yesUntil = async (done, x, ms) => {
    const asked = [];
    for (const end = Date.now() + ms; Date.now() < end && !(await S(member, done, x).catch(() => false)); await wait(400)) {
      const kinds = await S(member, () => {
        const b = document.querySelector('[data-testid="room-member-yes"]');
        const k = b ? window.__heat3dSession.room.useMemberRoom.getState().ask.map((o) => o.kind) : [];
        b?.click();
        return k;
      }).catch(() => []);
      asked.push(...kinds);
    }
    return asked;
  };
  const all = async (n) => {
    const r = window.__heat3dSession.room;
    const need = await r.modelNeeds();
    const c = await r.carsDrawn();
    return c.length === n && c.every((x) => !x.own) && need.figures.length === 2 && need.models.length === 2;
  };
  const asked = await yesUntil(all, 2, 240_000);
  check('the member is asked about each thing once', new Set(asked).size === asked.length && ['cars', 'figure-pack', 'model-pack', 'data', 'laps'].every((k) => asked.includes(k)), asked.join(', '));
  check('the member draws what the host draws', JSON.stringify(await S(member, () => window.__heat3dSession.room.modelNeeds())) === JSON.stringify(await S(host, () => window.__heat3dSession.room.modelNeeds())), JSON.stringify(await S(member, () => window.__heat3dSession.room.modelNeeds())));
  const same = async (ms) => {
    let x = ['', '-'];
    for (const end = Date.now() + ms; Date.now() < end; await wait(500)) {
      x = [await laps(member), await laps(host)];
      if (x[0] === x[1]) return { ok: true, x };
    }
    return { ok: false, x };
  };
  const l1 = await same(30_000);
  check("the member's laps are the host's, number for number, with its reference, hidden lap and tab", l1.ok && JSON.parse(l1.x[1]).laps.length === 2 && JSON.parse(l1.x[1]).tab === 'race', l1.ok ? l1.x[0] : l1.x.join(' <> '));
  const [mine, theirs] = [await bodies(member), await bodies(host)];
  check('each of the six bodies is the host\'s', Object.keys(theirs).length === 6 && !Object.values(theirs).includes('not here') && new Set(Object.values(theirs)).size === 6 && JSON.stringify(Object.entries(mine).sort()) === JSON.stringify(Object.entries(theirs).sort()), JSON.stringify({ member: mine, host: theirs }));

  // ---------------------------------------------- the race plays: the member's clock goes with the host's
  const clock = (v) => S(v, async () => [Date.now(), (await window.__heat3dSession.room.probe()).raceClock.time]);
  await S(host, async () => {
    const m = await window.__heat3dSession.room.probe();
    m.raceClock.set(2);
    m.useRaceStore.getState().patchReplay({ playing: true, loop: true });
  });
  await wait(4000);
  const apart = [];
  let from = null;
  for (let i = 0; i < 12; i++) {
    const [[th, h], [tm, m]] = await Promise.all([clock(host), clock(member)]);
    from ??= m;
    apart.push(Math.abs(m - h - (tm - th) / 1000));
    await wait(250);
  }
  const moved = (await clock(member))[1] - from;
  await S(host, async () => (await window.__heat3dSession.room.probe()).useRaceStore.getState().patchReplay({ playing: false }));
  apart.sort((x, y) => x - y);
  check("the member's race plays with the host's", moved > 1.5 && apart[6] < 0.3, `moved ${moved.toFixed(2)} s, apart by ${apart[6].toFixed(3)} s (median)`);
  await shot(member, '02-member-race');

  // ---------------------------------------------- one lap more, in a third car
  fetched = [];
  await loadLaps(host, [lapFile('c.json', 9001, 1.02)]);
  const s2 = await hostShares(host, ['cars', 'laps'], { cars: 3, laps: 3 }, 60_000);
  check('the host is asked about the new lap', s2.ok && s2.asked.some((x) => x.includes('laps')), JSON.stringify(s2.asked));
  check('the member takes the new lap and its car by itself', await until(member, all, 3, 120_000), JSON.stringify(await S(member, () => window.__heat3dSession.room.carsDrawn())));
  check('... asked nothing', !(await S(member, () => window.__heat3dSession.room.useMemberRoom.getState().ask.length)));
  const l2 = await same(30_000);
  check("... and all three laps are the host's", l2.ok && JSON.parse(l2.x[1]).laps.length === 3, l2.ok ? '' : l2.x.join(' <> '));
  const got = new Set(fetched).size;
  check('... fetching the lists, the car and the laps\' last file only', got > 0 && got <= 5, `${got} files`);
  // The app's own share list holds the packs, never a path outside the folder; the laps are no file of it.
  const real = errors.filter((e) => !/WebGL2 context lost/.test(e));
  check('no page errors', real.length === 0, real.slice(0, 5).join(' | '));
} catch (e) {
  check('the run', false, String(e?.stack ?? e).slice(0, 800));
} finally {
  await browser?.close().catch(() => {});
  line?.close();
  await app?.close();
  for (let i = 0; i < 10; i++) {
    try {
      rmSync(work, { recursive: true, force: true });
      break;
    } catch {
      await wait(500);
    }
  }
}
const failed = results.filter((r) => !r.ok);
console.log(`${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
