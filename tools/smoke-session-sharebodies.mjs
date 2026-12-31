/**
 * Sharing a game's cars and the figure pack's figures body by body, end to end, with the member on a bad line
 * (`net-impair.mjs`: delay, jitter, loss): a real session server (`3dheat serve`) on a synthetic levels folder with a
 * car file of four cars and a figure pack of three figures.
 *
 * - The host loads its car file, two laps in two of its cars, and a match naming two units of the figure pack: the
 *   room asks for those two cars and two figures only.
 * - The member has the same laps and no car file: it draws the viewer's own cars, and its panel says which and why.
 *   After the share and one Yes it draws the host's cars and figures without a reload, each the same as the host's
 *   byte for byte (shape, images, joints), and knows the cars not shared by name only.
 * - A lap in a third car: the panel offers that one car, and the member takes it by itself, fetching only that car
 *   and the new lists.
 *
 *   node tools/smoke-session-sharebodies.mjs [--delay MS] [--jitter MS] [--loss P] [--shots DIR]
 *
 * Needs the dev server (APP, default http://127.0.0.1:5343/) started with HEAT3D_LEVELS=<SHARE_ROOT, printed first>
 * and HEAT3D_FIGURE_PACK=<SHARE_ROOT>/figure-packs/figures.json, and the server binary (HEAT3D_SERVE_BIN, else built:
 * `serve-bin.mjs`). Headless Chromium; exits 1 when a check fails.
 */
import { chromium } from './browser-guard.mjs';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NO_REPORTS } from './own-app-env.mjs';
import { impair } from './net-impair.mjs';
import { serveBin } from './serve-bin.mjs';
import { syntheticCarFile } from './synthetic-cars.mjs';
import { tickAgreement } from './share-agree.mjs';

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
};
const APP = process.env.APP ?? 'http://127.0.0.1:5343/';
const ROOT = process.env.SHARE_ROOT ?? join(tmpdir(), 'heat3d-sharebodies-smoke-levels');
const SHOTS = arg('shots', process.env.SHOTS ?? '');
const PORT = Number(process.env.SESSION_PORT ?? 7990 + Math.floor(Math.random() * 30));
const SERVER = `http://127.0.0.1:${PORT}`;
const PASSWORD = 'a bodies smoke password';

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` - ${detail}` : ''}`);
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------ a synthetic levels folder

const put = (rel, bytes) => {
  const f = join(ROOT, rel);
  mkdirSync(join(f, '..'), { recursive: true });
  writeFileSync(f, bytes);
};
rmSync(ROOT, { recursive: true, force: true });
const CARS = Buffer.from(syntheticCarFile(4, 'synthrace', 9000));
put('synthrace/synthrace.h3dcars', CARS);
put('figure-packs/figures.json', readFileSync(new URL('../native/vectors/share/figures.json', import.meta.url)));
console.log(`SHARE_ROOT ${ROOT}`);

/** A match of `units` (the data's `vehicle` names), a minute of circles. */
function csv(units) {
  const rows = ['t,player,vehicle,x,y,z'];
  for (let i = 0; i < 120; i++)
    units.forEach((u, p) => {
      const a = i / 20 + p;
      rows.push(`${(i / 2).toFixed(1)},p${p},${u},${(Math.cos(a) * (60 + p * 10)).toFixed(2)},${(Math.sin(a) * (60 + p * 10)).toFixed(2)},0`);
    });
  return rows.join('\n') + '\n';
}

/** A lap of a round course in car number `ordinal`, as the capture tool writes it. */
function lap(ordinal) {
  const n = 600;
  const ch = { time: [], x: [], y: [], z: [], speed: [] };
  for (let i = 0; i < n; i++) {
    const a = (i / (n - 1)) * 2 * Math.PI;
    ch.time.push(+(a * 100 / 30).toFixed(3));
    ch.x.push(+(Math.cos(a) * 100).toFixed(3));
    ch.y.push(0);
    ch.z.push(+(Math.sin(a) * 100).toFixed(3));
    ch.speed.push(30);
  }
  return JSON.stringify({ format: 'heat3d-lap', version: 1, game: 'synthrace', track: 'Round', car: { carOrdinal: ordinal, name: `Lap car ${ordinal}` }, lap: { complete: true, seconds: ch.time[n - 1] }, channels: ch });
}

// ------------------------------------------------------------ the server and the bad line
const state = mkdtempSync(join(tmpdir(), 'heat3d-sharebodies-state-'));
const server = spawn(
  serveBin(),
  ['serve', '--plain-http', '--port', String(PORT), '--test-cost', '--password-env', 'HEAT3D_SMOKE_PW', '--allow-origin', new URL(APP).origin, '--state-dir', state, '--name', 'Bodies smoke', '--catalog', ROOT, '--max-per-addr', '16', '--no-update-check'],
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
const line = await impair({ target: PORT, delay: Number(arg('delay', '80')), jitter: Number(arg('jitter', '40')), loss: Number(arg('loss', '0.03')), burst: 0.02 });
const REMOTE = `http://127.0.0.1:${line.port}`;

// ------------------------------------------------------------ the browsers
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--renderer-process-limit=2', '--num-raster-threads=2', NO_REPORTS] });
const errors = [];
/** `packs`: whether this person's own page has the packs (the host's dev server does; members have none). */
async function open(label, server, packs) {
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 760 } });
  const page = await ctx.newPage();
  const fetched = [];
  if (!packs) for (const r of ['figure-pack', 'model-pack', 'catalog', 'unit-catalogs']) await ctx.route(`**/__heat3d/${r}*`, (x) => x.fulfill({ status: 204, body: '' }));
  page.on('request', (r) => {
    const m = /\/a\/([0-9a-f]{64})/.exec(r.url());
    if (m) fetched.push(m[1]);
  });
  page.on('pageerror', (e) => errors.push(`${label}: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && !/WebSocket|Failed to load resource|favicon/.test(m.text()) && errors.push(`${label}: ${m.text()}`));
  await page.goto(`${APP}?backend=webgl2&session=${encodeURIComponent(server)}#join`, { waitUntil: 'commit', timeout: 180_000 });
  await page.waitForFunction(() => !!window.__heat3dSession?.room && !!window.__3dheat_engine, null, { timeout: 600_000 });
  return { label, page, ctx, fetched };
}
const S = (v, fn, a) => v.page.evaluate(fn, a);
const shot = async (v, name) => SHOTS && (await v.page.screenshot({ path: join(SHOTS, `${name}.png`), timeout: 90_000 }).catch((e) => console.log(`(no screenshot ${name}: ${e.message.split('\n')[0]})`)));
/** Whether `fn` (run in the page; it may be async: its result is awaited) holds within `ms`. */
const until = async (v, fn, a, ms = 30_000) => {
  const end = Date.now() + ms;
  for (;;) {
    if (await v.page.evaluate(fn, a).catch(() => false)) return true;
    if (Date.now() > end) return false;
    await wait(250);
  }
};
const okConfirms = async (v, n = 4) => {
  for (let i = 0; i < n; i++) {
    await wait(500);
    await tickAgreement(v.page);
    const b = v.page.locator('.confirm .dialog-actions button.primary');
    if (await b.isVisible().catch(() => false)) await b.click();
  }
};
/** The page's loaded data: a match as a CSV file, picked (as Open files hands it over) and loaded with Load. */
async function loadData(v, name, text) {
  await S(
    v,
    async ({ name, text }) => (await import('/src/ui/panels/OpenData.tsx')).takeFiles([{ file: new File([text], name, { type: 'text/csv' }), relativePath: name }]),
    { name, text },
  );
  const go = v.page.locator('[data-testid=load-card-go], .sidebar button.primary:text-matches("^Load")').first();
  await go.waitFor({ timeout: 60_000 }).catch(() => undefined);
  await v.page.waitForFunction(() => !document.querySelector('[data-testid=load-card-go]')?.disabled, null, { timeout: 60_000 }).catch(() => undefined);
  await go.click({ timeout: 30_000 }).catch((e) => console.log('load click', e.message.split('\n')[0]));
}
/** Laps (and a car file) as the race tab's Load takes them. */
const loadLaps = (v, laps, cars) =>
  S(
    v,
    async ({ laps, cars }) => {
      const files = laps.map(([name, text]) => new File([text], name, { type: 'application/json' }));
      if (cars) files.push(new File([Uint8Array.from(atob(cars), (c) => c.charCodeAt(0))], 'synthrace.h3dcars'));
      await (await import('/src/ui/race/actions.ts')).loadLapFiles(files);
    },
    { laps, cars },
  );
const cars = (v) => S(v, () => window.__heat3dSession.room.carsDrawn());
const drawn = (v) => S(v, () => window.__heat3dSession.room.modelNeeds());
const fromFile = (n) => window.__heat3dSession.room.carsDrawn().then((c) => c.filter((x) => !x.own).length === n);
/** Hashes of what the page draws: each loaded lap's car from a car file (shape and images), each pack figure. */
const bodies = (v) =>
  S(v, async () => {
    const hex = async (b) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', b))].map((x) => x.toString(16).padStart(2, '0')).join('').slice(0, 16);
    const [{ useRaceStore }, { matchCar }, cp, fp, sf] = await Promise.all([import('/src/state/raceStore.ts'), import('/src/race/carMatch.ts'), import('/src/race/carPack.ts'), import('/src/figures/figurepack.ts'), import('/src/figures/sharedFigure.ts')]);
    const s = useRaceStore.getState();
    const out = {};
    for (const l of s.laps) {
      const car = matchCar(l.car, l.game, s.carPacks).car;
      const pack = s.carPacks.find((p) => p.cars.includes(car));
      if (!car || car.absent || !pack) continue;
      out[car.key] = [await hex(await cp.readPackCarData(pack, car)), ...(await Promise.all(car.images.map(async (i) => hex(await pack.blob.slice(i.at, i.at + i.bytes).arrayBuffer()))))].join();
    }
    const figures = (await window.__heat3dSession.room.modelNeeds()).figures;
    await fp.loadPackFigures(figures);
    // The bytes each page builds the figure from: the host's from its own server, the member's from the shared file.
    for (const f of figures) {
      const at = fp.packFigureSource(f);
      const bytes = at.startsWith('shared-figure:') ? await sf.sharedFigureBytes(at.split('?')[0]) : await (await fetch(at)).arrayBuffer();
      out[f] = bytes?.byteLength > 100 && fp.packFigureLoaded(f) ? await hex(bytes) : 'not here';
    }
    return out;
  });

const host = await open('host', SERVER, true);
await host.page.fill('.session-join input[autocomplete="nickname"]', 'Hosty');
await host.page.getByTestId('session-host-here').click();
check('the host is in', await until(host, () => window.__heat3dSession.store.getState().role === 'host'));
const member = await open('Alice', REMOTE, false);
await member.page.fill('.session-join input[autocomplete="nickname"]', 'Alice');
await member.page.fill('.session-join input[type="password"]', PASSWORD);
await member.page.locator('.session-join button[type="submit"]').click();
check('the member waits for the host', await until(host, () => window.__heat3dSession.store.getState().waiting.length === 1, null, 60_000));
await host.page.locator('.session-sec button.primary.small', { hasText: /Let in/ }).first().click();
check('the member is in over the bad line', await until(member, () => window.__heat3dSession.store.getState().state === 'joined', null, 60_000));

// ------------------------------------------------------------ two cars, two figures
const LAPS = [['a.json', lap(9000)], ['b.json', lap(9002)]];
await loadData(host, 'match1.csv', csv(['synth_tank_one', 'synth_tank_two', 'patrol-boat']));
check('the host draws two units with the figure pack', await until(host, () => window.__heat3dSession.room.modelNeeds().then((x) => x.rows > 0 && x.figures.length === 2), null, 180_000), JSON.stringify(await drawn(host)));
await loadLaps(host, LAPS, CARS.toString('base64'));
await loadLaps(member, LAPS);
check('the host draws both laps with its car file', await until(host, fromFile, 2), JSON.stringify(await cars(host)));
check('the member draws the viewer\'s own cars', await until(member, () => window.__heat3dSession.room.carsDrawn().then((c) => c.length === 2 && c.every((x) => x.own))), JSON.stringify(await cars(member)));
const needs = () => S(host, () => window.__heat3dSession.room.useRoom.getState().doc.needs.map((n) => [n.kind, n.units ?? 0, n.size]));
check('the room asks for two cars and two figures only', await until(host, () => {
  const n = window.__heat3dSession.room.useRoom.getState().doc.needs;
  return n.find((x) => x.kind === 'cars')?.units === 2 && n.find((x) => x.kind === 'figure-pack')?.units === 2;
}), JSON.stringify(await needs()));
check('... at less than the whole car file\'s size', (await needs()).find((n) => n[0] === 'cars')?.[2] < CARS.length, `${(await needs()).find((n) => n[0] === 'cars')?.[2]} of ${CARS.length} bytes`);
await S(member, () => window.__heat3dSession.store.getState().setPanel(true));
const standIns = () => S(member, () => document.querySelector('[data-testid="stand-ins"]')?.textContent ?? '');
check('the member\'s panel names the two cars and says they are not shared yet', await until(member, () => {
  const e = document.querySelector('[data-testid="stand-ins"]');
  return /9000/.test(e?.textContent ?? '') && /9002/.test(e?.textContent ?? '') && !!e.querySelector('[data-why="notShared"]');
}, null, 30_000), await standIns());
await shot(member, '01-member-standins');
await S(host, () => window.__heat3dSession.store.getState().setPanel(true));
await shot(host, '02-host-panel');

/**
 * The host says yes to every question until the room offers each kind of `kinds`. The members' lists of what they
 * lack come in one after the other over the bad line, so there can be more than one question. Each is logged; when
 * something stays unshared, so is whether the host was being asked (the smoke's own miss) or not (the app's).
 */
async function hostShares(kinds, ms) {
  const end = Date.now() + ms;
  let n = 0;
  const state = () => S(host, () => {
    const r = window.__heat3dSession.room;
    const doc = r.useRoom.getState().doc;
    return { ask: r.useHostAsk.getState().ask?.needs.map((x) => x.kind) ?? null, open: !!document.querySelector('[data-testid="room-host-share"]:not([disabled])'), offered: doc.needs.filter((x) => doc.offers.some((o) => o.need === x.id)).map((x) => x.kind) };
  });
  while (Date.now() < end) {
    await tickAgreement(host.page);
    const s = await state();
    if (kinds.every((k) => s.offered.includes(k))) return true;
    if (s.ask && s.open) {
      console.log(`(host question ${++n}: ${s.ask.join(', ')})`);
      await host.page.getByTestId('room-host-share').click({ timeout: 5_000 }).catch((e) => console.log(`(host: Share not clicked: ${e.message.split('\n')[0]})`));
      await okConfirms(host);
    }
    await wait(250);
  }
  const toasts = await S(host, () => [...document.querySelectorAll('.toast')].map((x) => x.textContent));
  console.log(`(host: not all shared: ${JSON.stringify(await state())}; toasts ${JSON.stringify(toasts)})`);
  return false;
}
check('the host shares what the member lacks', await hostShares(['cars', 'figure-pack', 'data'], 90_000));
const shared = () => S(host, () => (window.__heat3dSession.room.useShareIndex.getState().index?.shared ?? []).map((s) => ({ kind: s.kind, units: s.units, of: s.of, files: s.files, size: s.size, manifest: s.manifest })));
const first = await shared();
const of = (list, kind) => list.find((s) => s.kind === kind);
check('2 of 4 cars and 2 of 3 figures are shared', of(first, 'cars')?.units === 2 && of(first, 'cars')?.of === 4 && of(first, 'figure-pack')?.units === 2 && of(first, 'figure-pack')?.of === 3, JSON.stringify(first));
/** Yes to each question until `done` holds; the kinds asked about. */
async function yesUntil(done, a, ms) {
  const end = Date.now() + ms;
  const asked = [];
  while (Date.now() < end && !(await S(member, done, a).catch(() => false))) {
    const kinds = await S(member, () => (document.querySelector('[data-testid="room-member-yes"]') ? window.__heat3dSession.room.useMemberRoom.getState().ask.map((o) => o.kind) : null)).catch(() => null);
    if (kinds?.length) {
      asked.push(...kinds);
      await member.page.getByTestId('room-member-yes').click({ timeout: 5_000 }).catch((e) => console.log(`(Yes not clicked: ${e.message.split('\n')[0]})`));
    }
    await wait(500);
  }
  return asked;
}
const everything = () => window.__heat3dSession.room.carsDrawn().then(async (c) => c.filter((x) => !x.own).length === 2 && (await window.__heat3dSession.room.modelNeeds()).figures.length === 2);
const asked = await yesUntil(everything, null, 180_000);
check('the member is asked about each thing once', new Set(asked).size === asked.length && asked.includes('cars') && asked.includes('figure-pack'), asked.join(', '));
check('the member draws the host\'s cars without a reload', JSON.stringify(await cars(member)) === JSON.stringify(await cars(host)), JSON.stringify(await cars(member)));
check('the member draws the host\'s figures without a reload', (await drawn(member)).figures.join() === (await drawn(host)).figures.join(), JSON.stringify(await drawn(member)));
const [mine, theirs] = [await bodies(member), await bodies(host)];
check('each of the four bodies is the host\'s, byte for byte', Object.keys(theirs).length === 4 && !Object.values(theirs).includes('not here') && new Set(Object.values(theirs)).size === 4 && JSON.stringify(mine) === JSON.stringify(theirs), JSON.stringify({ member: mine, host: theirs }));
check('no car is named as a stand-in any more', !/900\d/.test(await standIns()), await standIns());
const absent = () => S(member, async () => (await import('/src/state/raceStore.ts')).useRaceStore.getState().carPacks.flatMap((p) => p.cars.filter((c) => c.absent).map((c) => c.key)));
check('the two cars not shared are known by name only', (await absent()).join() === 'SYN_Saloon_1,SYN_Saloon_3', (await absent()).join());
await shot(member, '03-member-shared');

// ------------------------------------------------------------ a lap in a third car
member.fetched.length = 0;
const THIRD = [['c.json', lap(9001)]];
await loadLaps(host, THIRD);
await loadLaps(member, THIRD);
check('the panel offers the one more car the new lap needs', await until(host, () => [...document.querySelectorAll('[data-testid="pack-share-needed"]')].some((b) => /1 more model/.test(b.textContent)), null, 30_000), (await host.page.getByTestId('pack-plans').textContent().catch(() => '')) ?? '');
await host.page.getByTestId('pack-share-needed').filter({ hasText: /1 more model/ }).click();
await okConfirms(host);
check('the member takes the third car by itself', await until(member, fromFile, 3, 120_000), JSON.stringify(await cars(member)));
const second = of(await shared(), 'cars');
const got = [...new Set(member.fetched)];
check('... fetching only that car and the new lists', got.length > 0 && got.length <= 3 && got.includes(second?.manifest) && second?.files === of(first, 'cars').files + 1, `${got.length} fetched, ${second?.files} files in the share`);
check('... and nobody asked it again', !(await S(member, () => window.__heat3dSession.room.useMemberRoom.getState().ask.some((o) => o.kind === 'cars'))));
check('all five bodies are the host\'s', JSON.stringify(await bodies(member)) === JSON.stringify(await bodies(host)) && Object.keys(await bodies(host)).length === 5);

// The software renderer losing its context with three pages on one CPU is this machine's, not the page's.
const real = errors.filter((e) => !/WebGL2 context lost/.test(e));
check('no page errors', real.length === 0, real.slice(0, 5).join(' | '));
await browser.close();
line.close();
server.kill();
rmSync(state, { recursive: true, force: true });
const failed = results.filter((r) => !r.ok);
console.log(`${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
