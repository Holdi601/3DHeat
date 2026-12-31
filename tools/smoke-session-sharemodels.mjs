/**
 * Sharing unit models, end to end, as people use it, with the members on a bad line (`net-impair.mjs`: delay,
 * jitter, loss): a real session server (`3dheat serve`) on a synthetic catalogue folder of three games, each with a
 * model pack of a few small units and one big one no match uses. The packs are kept in another folder and linked in,
 * as people do whose levels disk is full.
 *
 * - Before the host agrees to share its game assets nothing of them is served to a member, and no member can agree:
 *   the question's Share is off until the host ticks the notice.
 *
 * - The host's share list shows what belongs to what is loaded (the level's game) and says so; "Show all games"
 *   shows every game's items.
 * - The host loads a level and a match naming two units of its game's pack (and one the pack has not): the room
 *   asks for those two models only - their size, not the pack's - and the panel says where the pack is, what the
 *   data needs of it and how long members take to fetch it.
 * - The host shares (Allow all, the pack's warning confirmed): the shared item is "2 of N models"; each member says
 *   yes to the download and their units switch to the models without a reload; their panel says which unit still
 *   is a simple figure, and why (the host has no model of it either).
 * - The host loads a second match with one more unit: the panel offers that one model, the host shares it, and each
 *   member takes it by itself (no new question for the pack), fetching only the new model's file and the manifest.
 * - The host stops sharing its game assets in the panel: the server serves none of them from then on. A map of
 *   another game is asked about anew, unticked; on "Don't share" the members are told the host is not sharing it.
 *
 *   node tools/smoke-session-sharemodels.mjs [--delay MS] [--jitter MS] [--loss P] [--shots DIR]
 *
 * Needs the dev server (APP, default http://127.0.0.1:5343/) started with HEAT3D_LEVELS=<the folder this script
 * makes, SHARE_ROOT, printed first> and the server binary (HEAT3D_SERVE_BIN, else built: `serve-bin.mjs`).
 * Headless Chromium; exits 1 when a check fails.
 */
import { chromium } from './browser-guard.mjs';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NO_REPORTS } from './own-app-env.mjs';
import { impair } from './net-impair.mjs';
import { serveBin } from './serve-bin.mjs';
import { tickAgreement } from './share-agree.mjs';

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
};
const APP = process.env.APP ?? 'http://127.0.0.1:5343/';
const ROOT = process.env.SHARE_ROOT ?? join(tmpdir(), 'heat3d-sharemodels-smoke-levels');
const SHOTS = arg('shots', process.env.SHOTS ?? '');
const PORT = Number(process.env.SESSION_PORT ?? 7990 + Math.floor(Math.random() * 30));
const SERVER = `http://127.0.0.1:${PORT}`;
const PASSWORD = 'a models smoke password';

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` - ${detail}` : ''}`);
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------ a synthetic catalogue folder

/** A glb of one box `size` high, padded with `pad` bytes of extra buffer (a big model). */
function glb(size, pad = 0) {
  const s = size / 2;
  const p = new Float32Array([-s, 0, -s, s, 0, -s, s, 0, s, -s, 0, s, -s, size, -s, s, size, -s, s, size, s, -s, size, s]);
  const i = new Uint16Array([0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6, 0, 4, 5, 0, 5, 1, 1, 5, 6, 1, 6, 2, 2, 6, 7, 2, 7, 3, 3, 7, 4, 3, 4, 0]);
  const bin = Buffer.concat([Buffer.from(p.buffer), Buffer.from(i.buffer), Buffer.alloc(pad + ((4 - ((96 + 72 + pad) % 4)) % 4))]);
  const json = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: 'unit', children: [1] }, { name: 'hull', mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 8, type: 'VEC3', min: [-s, 0, -s], max: [s, size, s] },
      { bufferView: 1, componentType: 5123, count: 36, type: 'SCALAR' },
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 96 },
      { buffer: 0, byteOffset: 96, byteLength: 72 },
    ],
    buffers: [{ byteLength: bin.length }],
  };
  let js = Buffer.from(JSON.stringify(json));
  if (js.length % 4) js = Buffer.concat([js, Buffer.alloc(4 - (js.length % 4), 0x20)]);
  const head = Buffer.alloc(12);
  head.writeUInt32LE(0x46546c67, 0);
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(12 + 8 + js.length + 8 + bin.length, 8);
  const c = (len, type) => {
    const b = Buffer.alloc(8);
    b.writeUInt32LE(len, 0);
    b.writeUInt32LE(type, 4);
    return b;
  };
  return Buffer.concat([head, c(js.length, 0x4e4f534a), js, c(bin.length, 0x004e4942), bin]);
}

/** Where the packs really are: linked into the catalogue folder. */
const AWAY = `${ROOT}-packs`;
const put = (rel, body, root = ROOT) => {
  const f = join(root, rel);
  mkdirSync(join(f, '..'), { recursive: true });
  writeFileSync(f, body);
};
for (const d of [ROOT, AWAY]) rmSync(d, { recursive: true, force: true });
/**
 * Three games, each with a level, a catalogue and a pack: units a, b, c (small) and huge (4 MiB, never used).
 * Each model is its own size: files of the same bytes are one file by hash, and nothing would be fetched for a new one.
 */
const GAMES = [
  { game: 'synthsea', domain: 'sea', type: 'destroyer', stand: 'patrol-boat' },
  { game: 'synthair', domain: 'air', type: 'fighter', stand: 'fighter' },
  { game: 'synthland', domain: 'ground', type: 'mbt', stand: 'mbt' },
];
const modelOf = (u) => glb({ a: 6, b: 7, c: 8, huge: 9 }[u], u === 'huge' ? 4 << 20 : 2000);
for (const g of GAMES) {
  put(`${g.game}/map1/map1.glb`, glb(400));
  put(`${g.game}/catalog.json`, JSON.stringify({ format: '3dheat-catalog', version: 1, game: g.game, items: ['a', 'b', 'c'].map((u) => ({ id: `${g.game}_${u}`, name: `${g.game} ${u}`, kind: g.type, domain: g.domain })) }));
  const units = {};
  for (const u of ['a', 'b', 'c', 'huge']) {
    units[`${g.game}_${u}`] = { file: `${g.game}_${u}.glb`, name: `${g.game} ${u}`, domain: g.domain, type: g.type, kind: g.type };
    put(`${g.game}/${g.game}_${u}.glb`, modelOf(u), AWAY);
  }
  put(`${g.game}/model-pack.json`, JSON.stringify({ format: '3dheat-model-pack', version: 1, game: g.game, units }), AWAY);
  mkdirSync(join(ROOT, 'model-packs'), { recursive: true });
  symlinkSync(join(AWAY, g.game), join(ROOT, 'model-packs', g.game), 'junction');
}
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

// ------------------------------------------------------------ the server and the bad line
const state = mkdtempSync(join(tmpdir(), 'heat3d-sharemodels-state-'));
const server = spawn(
  serveBin(),
  ['serve', '--plain-http', '--port', String(PORT), '--test-cost', '--password-env', 'HEAT3D_SMOKE_PW', '--allow-origin', new URL(APP).origin, '--state-dir', state, '--name', 'Models smoke', '--catalog', ROOT, '--max-per-addr', '16', '--no-update-check'],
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
/** The page's loaded data: its rows, the pack models its units are drawn with (game:unit), the stand-ins. */
const drawn = (v) => S(v, () => window.__heat3dSession.room.modelNeeds());
const rows = async (v) => (await drawn(v)).rows;
/** Whether the page draws `n` units of `game` with that game's pack models. */
const drawsModels = ([game, n]) => window.__heat3dSession.room.modelNeeds().then((x) => x.models.filter((m) => m.startsWith(`${game}:`)).length === n);

const host = await open('host', SERVER, true);
await host.page.fill('.session-join input[autocomplete="nickname"]', 'Hosty');
await host.page.getByTestId('session-host-here').click();
check('the host is in', await until(host, () => window.__heat3dSession.store.getState().role === 'host'));
const members = [];
for (const name of ['Alice', 'Bob']) {
  const v = await open(name, REMOTE, false);
  await v.page.fill('.session-join input[autocomplete="nickname"]', name);
  await v.page.fill('.session-join input[type="password"]', PASSWORD);
  await v.page.locator('.session-join button[type="submit"]').click();
  members.push(v);
}
check('the members wait for the host', await until(host, () => window.__heat3dSession.store.getState().waiting.length === 2));
for (let i = 0; i < 2; i++) {
  await host.page.locator('.session-sec button.primary.small', { hasText: /Let in/ }).first().click();
  await wait(500);
}
for (const v of members) check(`${v.label} is in over the bad line`, await until(v, () => window.__heat3dSession.store.getState().state === 'joined', null, 60_000));

// ------------------------------------------------------------ the host loads a level and a match
await S(host, async () => {
  const c = await import('/src/ui/panels/CatalogSection.tsx');
  const l = await import('/src/ui/panels/autoLevel.tsx');
  const it = await c.catalogLevel((i) => i.name === 'map1' && i.game === 'synthsea');
  if (it) await l.loadCatalogLevel(it, true);
});
const levelState = () => S(host, async () => {
  const st = await import('/src/state/store.ts');
  const l = await import('/src/ui/panels/autoLevel.tsx');
  const a = l.useAutoLevel.getState();
  return { level: st.useStore.getState().level?.name ?? null, status: a.status, error: a.error };
});
check('the host has the level', await until(host, () => import('/src/state/store.ts').then((m) => !!m.useStore.getState().level), null, 120_000), JSON.stringify(await levelState()));
const hasRows = () => window.__heat3dSession.room.modelNeeds().then((x) => x.rows > 0);
await loadData(host, 'match1.csv', csv(['synthsea_a', 'synthsea_b', 'patrol-boat']));
check('the host has the match', await until(host, hasRows, null, 180_000));
console.log(`(host level after the data: ${JSON.stringify(await levelState())})`);
const hostDrawn = await drawn(host);
check('the host draws the two units with the pack, the third as a stand-in', hostDrawn.models.join() === 'synthsea:synthsea_a,synthsea:synthsea_b' && hostDrawn.standIns.join() === 'patrol-boat', JSON.stringify(hostDrawn));
check('the room asks for the two models only, at their size', await until(host, () => {
  const n = window.__heat3dSession.room.useRoom.getState().doc.needs.find((x) => x.kind === 'model-pack');
  return !!n && n.units === 2 && n.size > 4000 && n.size < 1 << 20;
}), JSON.stringify(await S(host, () => window.__heat3dSession.room.useRoom.getState().doc.needs)));

// ------------------------------------------------------------ the host's panel
await S(host, () => window.__heat3dSession.store.getState().setPanel(true));
const title = await host.page.getByTestId('share-pick-title').textContent({ timeout: 10_000 }).catch(() => '');
check('the share list shows the loaded game only, and says so', /for/.test(title) && !/synthair|synthland/i.test(title), title);
await host.page.getByTestId('share-pick-title').click();
const listed = async () => (await host.page.getByTestId('share-can').textContent()) ?? '';
check('only the loaded game\'s items are listed', !/synthair|synthland/.test(await listed()), await listed());
await host.page.getByTestId('share-all-games').check();
check('"Show all games" lists every game', /synthair/.test(await listed()) && /synthland/.test(await listed()));
await host.page.getByTestId('share-all-games').uncheck();
const plan = (await host.page.getByTestId('pack-plans').textContent({ timeout: 10_000 }).catch(() => '')) ?? '';
check('the panel says where the pack is, what the data needs and how long members take', /model-packs\/synthsea/.test(plan) && /2 models needed/.test(plan) && /about/.test(plan), plan);
await shot(host, '01-host-panel');

// ------------------------------------------------------------ share, members download
check('the host is asked to share', await until(host, () => !!document.querySelector('[data-testid="room-host-ask"]'), null, 60_000));
const MODEL_A = createHash('sha256').update(modelOf('a')).digest('hex');
/** What a member's own token gets from the server: a model by its hash, the list of what is shared, and saying yes in the host's place. */
const tries = (v) => S(v, async (hash) => {
  const c = window.__heat3dSession.client;
  const at = new URL(c.serverUrl(), location.href).origin;
  const go = (path, body) => fetch(`${at}${path}`, { method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${c.token()}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body && JSON.stringify(body) }).then((r) => r, () => ({ status: 0, json: async () => ({}) }));
  const pack = 'model-packs/synthsea/model-pack.json';
  return {
    file: (await go(`/a/${hash}`)).status,
    list: ((await (await go('/api/shared')).json()).items ?? []).length,
    agree: (await go('/__heat3d/share/agree', { paths: [pack], rights: true })).status,
    share: (await go('/__heat3d/share', { path: pack, rights: true, allow_extracted: true })).status,
  };
}, MODEL_A);
const before = await tries(members[0]);
check('before the host agrees a member gets nothing, and cannot agree in its place', before.file === 404 && before.list === 0 && [before.agree, before.share].every((x) => x === 401 || x === 403), JSON.stringify(before));
check('the question about maps and models has two answers of the same size and look, neither focused', await S(host, () => {
  const [yes, no] = ['room-host-share', 'room-host-decline'].map((x) => document.querySelector(`[data-testid="${x}"]`));
  if (!yes || !no || yes.disabled || no.disabled) return false;
  const [a, b] = [yes, no].map((x) => [x.getBoundingClientRect(), getComputedStyle(x)]);
  const same = ['color', 'backgroundColor', 'borderColor', 'fontWeight', 'fontSize'].every((k) => a[1][k] === b[1][k]);
  return same && Math.abs(a[0].width - b[0].width) < 1 && Math.abs(a[0].height - b[0].height) < 1 && ![yes, no].includes(document.activeElement);
}));
await shot(host, '01b-host-agreement');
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
check('the host shares everything the members lack', await hostShares(['level', 'catalog', 'model-pack', 'data'], 90_000));
const shared = async () => S(host, () => window.__heat3dSession.room.useShareIndex.getState().index?.shared ?? []);
check('the pack is shared in part: 2 of 4 models', await until(host, () => (window.__heat3dSession.room.useShareIndex.getState().index?.shared ?? []).some((s) => s.kind === 'model-pack' && s.units === 2 && s.of === 4), null, 30_000), JSON.stringify((await shared()).map((s) => [s.kind, s.units, s.of, s.size])));
const packItem = (await shared()).find((s) => s.kind === 'model-pack');
const after = await tries(members[0]);
check('after it the model of the linked pack is served to a member, over the bad line', after.file === 200 && after.list > 0, JSON.stringify(after));
check('the shared pack is small: the big unit stays home', !!packItem && packItem.size < 1 << 20, String(packItem?.size));
for (const v of members) {
  check(`${v.label} is asked to download`, await until(v, () => !!document.querySelector('[data-testid="room-member-ask"]'), null, 60_000));
}
/**
 * Yes to every question until the match is there. The host shares its items one after the other, so the first
 * question can come before the data is offered; the data is then a question of its own. Each one is logged.
 */
async function yesUntilRows(v, ms) {
  const end = Date.now() + ms;
  let n = 0;
  const asked = [];
  while (Date.now() < end) {
    if (await S(v, hasRows).catch(() => false)) {
      check(`${v.label} is asked about each thing once`, new Set(asked).size === asked.length, asked.join(', '));
      return true;
    }
    const kinds = await S(v, () => (document.querySelector('[data-testid="room-member-yes"]') ? window.__heat3dSession.room.useMemberRoom.getState().ask.map((o) => o.kind) : null)).catch(() => null);
    if (kinds?.length) {
      console.log(`(${v.label} question ${++n}: ${kinds.join(', ')})`);
      asked.push(...kinds);
      await v.page.getByTestId('room-member-yes').click({ timeout: 5_000 }).catch((e) => console.log(`(${v.label}: Yes not clicked: ${e.message.split('\n')[0]})`));
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  console.log(`(${v.label} room: ${JSON.stringify(await S(v, () => { const r = window.__heat3dSession.room.useMemberRoom.getState(); return { ask: r.ask.map((o) => o.kind), status: r.status, progress: r.progress, error: r.error }; }).catch((e) => e.message))})`);
  return false;
}
const gotMatch = await Promise.all(members.map((v) => yesUntilRows(v, 180_000)));
for (const [i, v] of members.entries()) {
  check(`${v.label} has the host's match`, gotMatch[i], String(await rows(v)));
  check(`${v.label}: the units switch to the shared models without a reload`, await until(v, drawsModels, ['synthsea', 2], 120_000), JSON.stringify(await drawn(v)));
  check(`${v.label}: the panel names the stand-in and why`, await until(v, () => /patrol-boat/.test(document.querySelector('[data-testid="stand-ins"]')?.textContent ?? '') && !!document.querySelector('[data-testid="stand-ins"] [data-why="host"]'), null, 20_000));
}
await S(members[0], () => window.__heat3dSession.store.getState().setPanel(true));
await shot(members[0], '02-member-standins');

// ------------------------------------------------------------ new data: one more model
for (const v of members) v.fetched.length = 0;
await loadData(host, 'match2.csv', csv(['synthsea_a', 'synthsea_b', 'synthsea_c', 'patrol-boat']));
check('the host has the second match', await until(host, drawsModels, ['synthsea', 3], 180_000));
check('the panel offers the one more model the new data needs', await until(host, () => /1 more model/.test(document.querySelector('[data-testid="pack-share-needed"]')?.textContent ?? ''), null, 30_000), (await host.page.getByTestId('pack-plans').textContent().catch(() => '')) ?? '');
await shot(host, '03-host-more');
await host.page.getByTestId('pack-share-needed').click();
await okConfirms(host);
check('the pack is shared with 3 models now, one item', await until(host, () => {
  const s = (window.__heat3dSession.room.useShareIndex.getState().index?.shared ?? []).filter((x) => x.kind === 'model-pack');
  return s.length === 1 && s[0].units === 3;
}, null, 30_000));
// Each member takes the third model by itself (no question), fetching only it and the pack's new list.
const newPack = (await shared()).find((s) => s.kind === 'model-pack');
for (const v of members) {
  const arrived = await until(v, () => window.__heat3dSession.room.unitModel('synthsea', 'synthsea_c').then((x) => !!x.name), null, 180_000);
  check(`${v.label}: the third model arrives by itself, without a question`, arrived);
}
for (const v of members) {
  // The new list and the third model's file: the pack's index and the two models it had are not fetched again.
  const got = [...new Set(v.fetched)];
  check(`${v.label} fetched only what is new (the new model, the pack's new list), nothing it had`, got.length === 2 && got.includes(newPack?.manifest) && newPack?.files === (packItem?.files ?? 0) + 1, `${got.length} fetched (${newPack?.files} files in the share, ${packItem?.files} before)`);
}
// The data changed too: the host shares it (asked), each member takes it.
check('the host shares the new match', await hostShares(['data'], 60_000));
const hostAsked = await until(host, () => !!document.querySelector('[data-testid="room-host-ask"]'), null, 5_000);
console.log(`(host asked again: ${hostAsked}; host offers: ${JSON.stringify(await S(host, () => window.__heat3dSession.room.useRoom.getState().doc.offers.map((o) => [o.kind, o.name, o.units ?? ''])))})`);
for (const v of members) {
  const asked = await until(v, () => !!document.querySelector('[data-testid="room-member-ask"]'), null, 60_000);
  console.log(`(${v.label} asked: ${asked}; room: ${JSON.stringify(await S(v, () => ({ needs: window.__heat3dSession.room.useRoom.getState().doc.needs.map((n) => [n.kind, n.name]), status: window.__heat3dSession.room.useMemberRoom.getState().status, progress: window.__heat3dSession.room.useMemberRoom.getState().progress })))})`);
  const text = asked ? ((await v.page.getByTestId('room-member-ask').textContent().catch(() => '')) ?? '') : '';
  check(`${v.label} is not asked about the models again (only the new match)`, !/unit models/.test(text), text);
  if (asked) await v.page.getByTestId('room-member-yes').click();
  check(`${v.label}: with the new match, the third unit is drawn with its model`, await until(v, drawsModels, ['synthsea', 3], 300_000), JSON.stringify(await drawn(v)));
}
await shot(members[1], '04-member-third');

// ------------------------------------------------------------ the host changes its mind, then another game
await S(host, () => window.__heat3dSession.store.getState().setPanel(true));
await host.page.getByTestId('agree-withdraw').click({ timeout: 10_000 });
check('the host stops sharing its game assets: none is on offer any more, its match still is', await until(members[0], () => {
  const d = window.__heat3dSession.room.useRoom.getState().doc;
  return d.offers.length > 0 && d.offers.every((o) => o.kind === 'data') && (d.notSharing ?? []).length > 0;
}, null, 30_000), JSON.stringify(await S(members[0], () => window.__heat3dSession.room.useRoom.getState().doc)));
const gone = await tries(members[0]);
check('the server serves none of them from then on', gone.file === 404 && gone.list === 0, JSON.stringify(gone));
await S(host, async () => {
  const c = await import('/src/ui/panels/CatalogSection.tsx');
  const l = await import('/src/ui/panels/autoLevel.tsx');
  const it = await c.catalogLevel((i) => i.name === 'map1' && i.game === 'synthair');
  if (it) await l.loadCatalogLevel(it, true);
});
// The same map name here and there: what the members lack is the other game's unit list (and models, once data needs them).
const again = await until(host, () => !!document.querySelector('.share-question [data-testid="room-host-ask"]'), null, 60_000);
check('something of another game is asked about anew', again, (await host.page.getByTestId('room-host-ask').textContent({ timeout: 2000 }).catch(() => '')) ?? '');
await shot(host, '05-host-other-game');
if (again) await host.page.getByTestId('room-host-decline').click();
for (const v of members) check(`${v.label} is told the host is not sharing it`, await until(v, () => /not sharing/.test(document.querySelector('[data-testid="room-member-not-sharing"]')?.textContent ?? ''), null, 30_000), (await v.page.getByTestId('room-member-not-sharing').textContent({ timeout: 2000 }).catch(() => '')) ?? '');
await shot(members[0], '06-member-not-sharing');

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
