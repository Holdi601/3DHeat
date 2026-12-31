/**
 * The way into a session as a first-time user, step by step with a picture of each: what the host and a friend see from
 * the first page to the end, on the pages and in the app people have (`dist`, a release app), nothing prepared.
 *
 * - Browser: the host opens the address `3dheat serve` printed, loads a match on a map, makes an invite link; the friend
 *   opens it, types a name, is in; the host is asked before its map goes out (nothing goes without the yes), says no,
 *   then yes from the panel; a second friend opens the used-up link; the host ends the session.
 * - The host's program goes away without a word: the friend is told so, and comes back in when it runs again.
 * - App (`--app EXE`, with `dist` beside it as `web`): the app hosts by itself, a friend's app gets the invite message
 *   pasted, the host closes the app, the friend is told; a link that is used up.
 *
 *   node tools/smoke-session-wayin.mjs [--shots DIR] [--app EXE] [--only browser|app] [--gpu]
 *
 * Needs `npx vite build` and the server (HEAT3D_SERVE_BIN, or this checkout's). Synthetic map and match, own folders,
 * no window opens; exits 1 when a check fails.
 */
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, guardedEnv } from './browser-guard.mjs';
import { dropInApp, openAppPage } from './release-app-page.mjs';
import { serveBin } from './serve-bin.mjs';

const arg = (name, def = '') => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? (process.argv[i + 1] ?? '') : def;
};
const SHOTS = arg('shots');
const EXE = arg('app');
const ONLY = arg('only');
const GPU = process.argv.includes('--gpu');
const DIST = fileURLToPath(new URL('../dist', import.meta.url));
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const work = mkdtempSync(join(process.env.WAYIN_TMP ?? tmpdir(), 'heat3d-wayin-'));
const levels = join(work, 'levels');

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail && !ok ? ` - ${detail}` : ''}`);
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------ a map and a match on it, made up

/** A glb of boxes `[x, y, z, w, h, d]` in metres. */
function glb(boxes) {
  const p = [];
  const idx = [];
  for (const [x, y, z, w, h, d] of boxes) {
    const at = p.length / 3;
    for (const [a, b, c] of [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1], [0, 1, 0], [1, 1, 0], [1, 1, 1], [0, 1, 1]]) p.push(x + (a - 0.5) * w, y + b * h, z + (c - 0.5) * d);
    for (const i of [0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6, 0, 4, 5, 0, 5, 1, 1, 5, 6, 1, 6, 2, 2, 6, 7, 2, 7, 3, 3, 7, 4, 3, 4, 0]) idx.push(at + i);
  }
  const pos = Buffer.from(new Float32Array(p).buffer);
  const ids = Buffer.from(new Uint32Array(idx).buffer);
  const axis = (k, f) => f(...p.filter((_, i) => i % 3 === k));
  const json = Buffer.from(
    JSON.stringify({
      asset: { version: '2.0' },
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [{ name: 'ground', mesh: 0 }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
      accessors: [
        { bufferView: 0, componentType: 5126, count: p.length / 3, type: 'VEC3', min: [0, 1, 2].map((k) => axis(k, Math.min)), max: [0, 1, 2].map((k) => axis(k, Math.max)) },
        { bufferView: 1, componentType: 5125, count: idx.length, type: 'SCALAR' },
      ],
      bufferViews: [
        { buffer: 0, byteOffset: 0, byteLength: pos.length },
        { buffer: 0, byteOffset: pos.length, byteLength: ids.length },
      ],
      buffers: [{ byteLength: pos.length + ids.length }],
    }),
  );
  const js = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, 0x20)]);
  const words = (...n) => Buffer.from(new Uint32Array(n).buffer);
  return Buffer.concat([words(0x46546c67, 2, 28 + js.length + pos.length + ids.length), words(js.length, 0x4e4f534a), js, words(pos.length + ids.length, 0x004e4942), pos, ids]);
}
const houses = [[0, -1, 0, 400, 1, 400]];
for (let i = 0; i < 40; i++) houses.push([Math.cos(i * 2.4) * (30 + i * 3.6), 0, Math.sin(i * 2.4) * (30 + i * 3.6), 10 + (i % 5) * 2, 6 + (i % 7) * 2, 9 + (i % 3) * 3]);
mkdirSync(join(levels, 'synthgame', 'testmap'), { recursive: true });
writeFileSync(join(levels, 'synthgame', 'testmap', 'testmap.glb'), glb(houses));
mkdirSync(join(work, 'none'), { recursive: true });
const rows = ['t,player,team,event,x,y,z'];
for (let i = 0; i < 240; i++) for (let p = 0; p < 8; p++) {
  const a = i / 40 + p * 0.8;
  rows.push(`${i / 2},Player ${p + 1},${p % 2 ? 'Red' : 'Blue'},${i % 60 === 59 && p === i % 8 ? 'death' : 'position'},${(Math.cos(a) * (40 + p * 14)).toFixed(2)},${(Math.sin(a) * (40 + p * 14)).toFixed(2)},0`);
}
const match = join(work, 'testmap.csv');
writeFileSync(match, rows.join('\n') + '\n');
const map = join(levels, 'synthgame', 'testmap', 'testmap.glb');

// ------------------------------------------------------------ people

const S = (v, fn, a) => v.page.evaluate(fn, a);
const st = (v) => S(v, () => { const s = window.__heat3dSession.store.getState(); return { state: s.state, role: s.role, error: s.error, tries: s.tries, members: s.members.filter((m) => m.connected).length }; });
const until = async (v, fn, a, ms = 30_000) => {
  for (const end = Date.now() + ms; ; await wait(250)) {
    if (await v.page.evaluate(fn, a).catch(() => false)) return true;
    if (Date.now() > end) return false;
  }
};
const seen = (v, id, ms = 30_000) => until(v, (x) => !!document.querySelector(`[data-testid="${x}"]`)?.getClientRects().length, id, ms);
const words = (v, id) => S(v, (x) => document.querySelector(`[data-testid="${x}"]`)?.innerText ?? '', id);
const press = (v, id) => S(v, (x) => document.querySelector(`[data-testid="${x}"]`)?.click(), id);
const shot = async (v, name) => {
  await wait(700);
  if (SHOTS) await v.page.screenshot({ path: join(SHOTS, `${name}.png`), timeout: 30_000 }).catch((e) => console.log(`(no picture ${name}: ${e.message.split('\n')[0]})`));
};
/** What in the panel is wider than the panel (a bar to scroll sideways): '' when nothing is. */
const tooWide = (v) =>
  S(v, () => {
    for (const b of document.querySelectorAll('.session-panel, .session-panel *')) {
      if (b.scrollWidth <= b.clientWidth + 1 || !/auto|scroll/.test(getComputedStyle(b).overflowX)) continue;
      const right = b.getBoundingClientRect().left + b.clientLeft + b.clientWidth;
      const out = [...b.querySelectorAll('*')].filter((e) => e.getBoundingClientRect().right > right + 1).map((e) => `${e.tagName.toLowerCase()}.${e.className} ${Math.round(e.getBoundingClientRect().right - right)} px`);
      // Text that may not wrap, or something drawn past its own box, has no box of its own out there.
      const text = [...b.querySelectorAll('*')].filter((e) => e.scrollWidth > e.clientWidth + 1 && e.getBoundingClientRect().left + e.scrollWidth > right + 1 && getComputedStyle(e).overflowX === 'visible').map((e) => `${e.tagName.toLowerCase()}.${e.className} "${(e.textContent ?? '').slice(0, 30)}" ${e.scrollWidth} of ${e.clientWidth}`);
      return `${b.className} ${b.scrollWidth} of ${b.clientWidth}: ${[...out.slice(0, 6), ...text.slice(-6)].join(', ')}`;
    }
    return '';
  });
const joined = (v, ms) => until(v, () => window.__heat3dSession.store.getState().state === 'joined', null, ms);

const servers = [];
async function serve(port, state, extra = []) {
  const p = spawn(serveBin(), ['serve', '--plain-http', '--port', String(port), '--test-cost', '--state-dir', state, '--name', 'Friday evening', '--catalog', levels, '--web', DIST, '--max-per-addr', '16', '--no-update-check', ...extra], { env: guardedEnv(work), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const s = { p, out: '' };
  servers.push(s);
  p.stdout.on('data', (d) => (s.out += d));
  p.stderr.on('data', (d) => (s.out += d));
  for (let i = 0; i < 150; i++) {
    if (await fetch(`http://127.0.0.1:${port}/session.json`).then((r) => r.ok).catch(() => false)) return s;
    await wait(100);
  }
  throw new Error(`the server did not answer: ${s.out.slice(-500)}`);
}

let browser = null;
const apps = [];
const errors = [];
async function person(label, url) {
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 850 } });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(`${label}: ${e.message}`));
  await page.goto(url, { waitUntil: 'commit', timeout: 120_000 });
  await page.waitForFunction(() => !!window.__heat3dSession?.room && !!document.querySelector('.stage canvas'), null, { timeout: 180_000 });
  await wait(1500);
  return { label, page, ctx };
}
/** The invite link the host's panel shows after the button. */
async function inviteLink(v, uses = 1) {
  await S(v, () => window.__heat3dSession.store.getState().setPanel(true));
  await seen(v, 'invite-make');
  await v.page.locator('.session-step-block input[type="number"]').first().fill(String(uses));
  await press(v, 'invite-make');
  await seen(v, 'invite-link', 15_000);
  return v.page.locator('[data-testid="invite-link"] input').inputValue();
}
const typeName = (v, name) => v.page.fill('.session-join input[autocomplete="nickname"]', name);

async function inBrowsers() {
  const port = 7990 + Math.floor(Math.random() * 9);
  const base = `http://127.0.0.1:${port}/`;
  const state = join(work, 'state');
  const keep = ['--keep-session', join(work, 'keep.json')];
  let s = await serve(port, state, keep);
  const hostUrl = s.out.match(/https?:\/\/\S+#host=[0-9a-f]+/)?.[0]?.replace(/\/\/[^/]+\//, `//127.0.0.1:${port}/`);
  check('3dheat serve prints the host address', !!hostUrl, s.out.slice(-600));
  browser = await chromium.launch({ guardGb: 6, args: [...(GPU ? [] : ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']), '--host-resolver-rules=MAP *.workers.dev ~NOTFOUND', '--renderer-process-limit=2', '--num-raster-threads=2'] });
  const host = await person('host', hostUrl);
  check('the host is in', await joined(host));
  await shot(host, '01-host-first-page');
  await dropInApp(host.page, [map, match]);
  check('the host has the match and the map', await until(host, () => window.__heat3dSession.room.useRoom.getState().doc.needs.length > 0));
  await wait(4000);
  await shot(host, '02-host-with-a-match');
  const link = await inviteLink(host);
  check('the panel gives an invite link', /#invite=[0-9a-f]{32,}/.test(link), link);
  await shot(host, '03-host-invite-link');
  const own = link.replace(/\/\/[^/]+\//, `//127.0.0.1:${port}/`);

  // ---------------------------------------------- the friend opens the link
  const bea = await person('friend', own);
  check('the friend is asked for a name only', await S(bea, () => document.querySelectorAll('.session-join input').length === 1 && !!document.querySelector('[data-testid="join-by-link"]')));
  await shot(bea, '10-friend-opens-link');
  await typeName(bea, 'Bea');
  await bea.page.locator('.session-join button[type="submit"]').click();
  check('the friend is in', await joined(bea), JSON.stringify(await st(bea)));
  await shot(bea, '11-friend-in');
  check('the host is asked before its map goes to the friend', await seen(host, 'room-host-ask'), JSON.stringify(await S(host, () => window.__heat3dSession.room.useRoom.getState().doc)));
  await shot(host, '12-host-asked');
  const offers = () => S(bea, () => window.__heat3dSession.room.useRoom.getState().doc.offers.length);
  check('nothing is on offer before the host said yes', (await offers()) === 0);
  await press(host, 'room-host-decline');
  check('the friend is told that the host shares nothing', await seen(bea, 'room-member-not-sharing') || (await seen(bea, 'room-member-missing', 2000)));
  await shot(bea, '13-friend-host-said-no');
  check('... and still nothing is on offer', (await offers()) === 0);
  await shot(host, '14-host-after-no');

  // ---------------------------------------------- the used-up link
  const max = await person('second friend', own);
  await typeName(max, 'Max');
  await max.page.locator('.session-join button[type="submit"]').click();
  await until(max, () => window.__heat3dSession.store.getState().state === 'closed');
  check('a used-up link is called that, not a wrong password', (await st(max)).error === 'inviteGone', JSON.stringify(await st(max)));
  await shot(max, '20-used-up-link');
  await max.ctx.close();

  // ---------------------------------------------- a third one: the host says yes
  const cem = await person('third friend', (await inviteLink(host)).replace(/\/\/[^/]+\//, `//127.0.0.1:${port}/`));
  await typeName(cem, 'Cem');
  await cem.page.locator('.session-join button[type="submit"]').click();
  check('the third friend is in', await joined(cem));
  check('the host is asked again for someone new', await seen(host, 'room-host-ask'));
  await press(host, 'room-host-share');
  check('the friend is asked before anything is downloaded', await seen(cem, 'room-member-ask', 60_000));
  await shot(cem, '21-friend-asked-to-download');
  await press(cem, 'room-member-yes');
  check('... and has the map and the match after a yes', await until(cem, () => { const r = window.__heat3dSession.room; const n = r.useRoom.getState().doc.needs; const s = r.useMemberRoom.getState(); return n.length > 0 && !s.ask.length && !s.progress && n.every((x) => s.status[x.id] !== 'missing'); }, null, 90_000), JSON.stringify(await S(cem, () => { const { ask, status, error } = window.__heat3dSession.room.useMemberRoom.getState(); return { ask, status, error }; })));
  await wait(3000);
  await shot(cem, '22-friend-has-it');

  // ---------------------------------------------- the host's program is gone, and comes back
  for (const v of [bea, cem]) await S(v, () => window.__heat3dSession.store.getState().setPanel(false));
  s.p.kill();
  check('the friend is told over the view that the connection is gone', await seen(bea, 'conn-lost', 30_000));
  await shot(bea, '30-friend-host-gone');
  check('... and after a while that the host may have closed it', await until(bea, () => /closed it/.test(document.querySelector('[data-testid="conn-lost"]')?.innerText ?? ''), null, 90_000), await words(bea, 'conn-lost'));
  await shot(bea, '31-friend-host-gone-long');
  s = await serve(port, state, keep);
  check('the host runs again: the friend is back in by itself', (await joined(bea, 40_000)) && !(await seen(bea, 'conn-lost', 500)), JSON.stringify(await st(bea)));

  // ---------------------------------------------- the host ends the session
  // A server started again prints a new host address: the page of the one before says so, and calls nothing a password.
  check('the host’s old page says what to do', await until(host, () => window.__heat3dSession.store.getState().error === 'hostGone', null, 40_000), JSON.stringify(await st(host)));
  await shot(host, '31b-host-old-page');
  await host.page.goto('about:blank');
  await host.page.goto(s.out.match(/https?:\/\/\S+#host=[0-9a-f]+/)[0].replace(/\/\/[^/]+\//, `//127.0.0.1:${port}/`), { waitUntil: 'commit' });
  await until(host, () => !!window.__heat3dSession?.room && window.__heat3dSession.store.getState().state === 'joined', null, 60_000);
  await S(host, () => window.__heat3dSession.store.getState().setPanel(true));
  await wait(500);
  await press(host, 'session-end');
  await wait(700);
  await shot(host, '32-host-ends');
  await S(host, () => document.querySelector('.confirm .dialog-actions button.primary, .confirm .dialog-actions button.danger')?.click());
  check('the friend is told that the session ended', await until(bea, () => window.__heat3dSession.store.getState().error === 'ended', null, 15_000), JSON.stringify(await st(bea)));
  check('... over the view', await seen(bea, 'conn-over', 3000), await words(bea, 'conn-over'));
  await shot(bea, '33-friend-session-ended');
  await shot(cem, '34-friend-with-map-session-ended');
  await browser.close();
  browser = null;
}

async function inApps() {
  const env = { HEAT3D_MODEL_PACK: '', HEAT3D_FIGURE_PACK: '' };
  const host = await openAppPage({ exe: EXE, dir: join(work, 'app-host'), port: 8610, env: { ...env, HEAT3D_LEVELS: levels } });
  apps.push(host);
  check('the app hosts by itself', await joined(host, 60_000), host.log().slice(-300));
  await dropInApp(host.page, [map, match]);
  await wait(4000);
  await S(host, () => window.__heat3dSession.store.getState().setPanel(true));
  await shot(host, '40-app-host-panel');
  check('nothing in the panel is wider than it', !(await tooWide(host)), await tooWide(host));
  const link = await inviteLink(host);
  await shot(host, '41-app-host-link');
  check('the link names an address others reach, not this window', /^https:\/\/\d/.test(link) && !/127\.0\.0\.1|localhost/.test(link), link);

  const friend = await openAppPage({ exe: EXE, dir: join(work, 'app-friend'), port: 8640, env });
  apps.push(friend);
  await joined(friend, 60_000);
  await shot(friend, '50-app-friend-start');
  await S(friend, () => window.__heat3dSession.store.getState().setPanel(true));
  check('the friend finds where to paste the link, with nothing to leave first', await seen(friend, 'friend-link', 10_000));
  await shot(friend, '51-app-friend-panel');
  await friend.page.locator('[data-testid="friend-link"] input').first().fill(`Join my 3DHeat session: ${link} Your browser will warn once.`);
  await wait(300);
  await friend.page.fill('[data-testid="friend-link"] input[autocomplete="nickname"]', 'Bea');
  await shot(friend, '52-app-friend-pasted');
  await press(friend, 'friend-join');
  check('the friend is in the host’s session', await until(friend, () => { const s = window.__heat3dSession.store.getState(); return s.state === 'joined' && s.role !== 'host'; }, null, 40_000), JSON.stringify(await st(friend)));
  await shot(friend, '53-app-friend-in');
  check('the host is asked before its map goes out', await seen(host, 'room-host-ask'));
  await shot(host, '54-app-host-asked');
  await press(host, 'room-host-share');
  check('the friend is asked to download', await seen(friend, 'room-member-ask', 60_000));
  await press(friend, 'room-member-yes');
  await wait(6000);
  await shot(friend, '55-app-friend-has-it');
  check('no line about different versions between the same ones', !(await seen(friend, 'version-gap', 500)));
  await S(friend, () => window.__heat3dSession.store.getState().setPanel(false));
  await host.close();
  check('the host’s app is closed: the friend is told over the view', await seen(friend, 'conn-lost', 40_000), JSON.stringify(await st(friend)));
  await shot(friend, '56-app-friend-host-closed');
  await S(friend, () => document.querySelector('[data-testid="conn-lost"] button')?.click());
  check('Leave: back in its own session', await until(friend, () => { const s = window.__heat3dSession.store.getState(); return s.state === 'joined' && s.role === 'host'; }, null, 20_000), JSON.stringify(await st(friend)));

  // The host opens it again: the session is taken up, its used-up link lets nobody else in.
  const again = await openAppPage({ exe: EXE, dir: join(work, 'app-host-2'), port: 8611, env });
  apps.push(again);
  await joined(again, 60_000);
  const gone = (await inviteLink(again)).replace(/#invite=[0-9a-f]+/, `#invite=${'ab'.repeat(32)}`);
  await S(friend, () => window.__heat3dSession.store.getState().setPanel(true));
  await seen(friend, 'friend-link', 10_000);
  await friend.page.locator('[data-testid="friend-link"] input').first().fill(gone);
  await wait(300);
  await press(friend, 'friend-join');
  check('a link that does not work is said, though the window is home again', (await seen(friend, 'conn-over', 20_000)) && /does not work/.test(await words(friend, 'conn-over')), await words(friend, 'conn-over'));
  await until(friend, () => window.__heat3dSession.store.getState().role === 'host', null, 10_000);
  await shot(friend, '57-app-friend-bad-link');
}

try {
  if (ONLY !== 'app') await inBrowsers();
  if (EXE && ONLY !== 'browser') await inApps();
  check('no page error', errors.length === 0, errors.slice(0, 5).join(' | '));
} catch (e) {
  check('the walk went through', false, String(e?.stack ?? e));
} finally {
  await browser?.close().catch(() => {});
  for (const a of apps) await a.close().catch(() => {});
  for (const s of servers) s.p.kill();
  await wait(1000);
  try {
    rmSync(work, { recursive: true, force: true });
  } catch {
    console.log(`(left: ${work})`);
  }
}
const bad = results.filter((r) => !r.ok).length;
console.log(`${results.length - bad} of ${results.length} passed`);
process.exit(bad ? 1 : 0);
