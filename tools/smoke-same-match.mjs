/**
 * Two recordings of one match, end to end in the browser, as people meet it (docs/same-match.md), with made-up
 * recordings of a made-up match (`src/samematch/twoPlayers.fixture.ts`):
 *
 * - Both files picked: the load card says they are the same match. "Show as one match", Load: everybody once, every
 *   kill once, the line under the data says what it is made of. "Show apart" brings both back; "Show as one match"
 *   is remembered when the files are opened again.
 * - A pair without the game's number is a question. "No, keep apart" is remembered.
 * - A session over a bad line (`net-impair.mjs`): the host shares two recordings shown as one; both members get the
 *   same people, rows and times, each file sent once. The host shows them apart: the members are offered that, and no
 *   file is sent again.
 *
 *   node tools/smoke-same-match.mjs [port] [--gpu] [--shots DIR]
 * Starts its own dev server (default port 5433) and session server (HEAT3D_SERVE_BIN, else built: serve-bin.mjs).
 * Headless, no window opens. Exits 1 when a check fails.
 */
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from './browser-guard.mjs';
import { impair } from './net-impair.mjs';
import { serveBin } from './serve-bin.mjs';
import { tickAgreement } from './share-agree.mjs';
import { docOf, makeWorld, tableOf, viewRows } from '../src/samematch/twoPlayers.fixture.ts';

const REPO = resolve(import.meta.dirname, '..');
const VITE = Number(/^\d+$/.test(process.argv[2] ?? '') ? process.argv[2] : 5433);
const APP = `http://127.0.0.1:${VITE}/`;
/** On the graphics card: SwiftShader's process grows by about 100 MB a second while it draws. */
const GPU = process.argv.includes('--gpu');
const shotsAt = process.argv.indexOf('--shots');
const SHOTS = shotsAt > 0 ? process.argv[shotsAt + 1] : '';
const work = mkdtempSync(join(process.env.SMOKE_TMP ?? tmpdir(), 'heat3d-same-match-'));
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

let failed = 0;
const check = (name, ok, detail = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail && !ok ? ` - ${detail}` : ''}`);
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------ the recordings
const PEOPLE = 8;
const save = async (f) => {
  const p = join(work, f.name);
  writeFileSync(p, Buffer.from(await f.arrayBuffer()));
  return p;
};
async function recording(world, view, name, doc) {
  return [await save(tableOf(viewRows(world, view), {}, `${name}.parquet`)), await save(docOf(doc, `${name}.match.json`))];
}
const w1 = makeWorld(41, PEOPLE, 600);
const w2 = makeWorld(42, PEOPLE, 400);
const ID = '00000000000000a1';
const known = [...(await recording(w1, { me: 0 }, 'evening-a', { recorder: w1.names[0], sessionId: ID })), ...(await recording(w1, { me: 1, from: 31.5, zero: 0, match: 'made-up-b' }, 'evening-b', { recorder: w1.names[1], sessionId: ID }))];
const unknown = [...(await recording(w2, { me: 0 }, 'other-a', { recorder: w2.names[0] })), ...(await recording(w2, { me: 1, from: 12, zero: 0, match: 'made-up-b' }, 'other-b', { recorder: w2.names[1] }))];

// ------------------------------------------------------------ the servers
const own = { HEAT3D_LEVELS: join(work, 'levels'), HEAT3D_FIGURE_PACK: join(work, 'figures'), HEAT3D_MODEL_PACK: join(work, 'models') };
for (const d of Object.values(own)) mkdirSync(d, { recursive: true });
const vite = spawn(process.execPath, [join(REPO, 'node_modules', 'vite', 'bin', 'vite.js'), '--port', String(VITE), '--strictPort', '--host', '127.0.0.1'], { cwd: REPO, env: { ...process.env, ...own }, stdio: ['ignore', 'ignore', 'inherit'], windowsHide: true });
const PORT = 8030 + Math.floor(Math.random() * 30);
const PASSWORD = 'a same match smoke password';
const server = spawn(serveBin(), ['serve', '--plain-http', '--port', String(PORT), '--test-cost', '--password-env', 'HEAT3D_SMOKE_PW', '--allow-origin', new URL(APP).origin, '--state-dir', join(work, 'state'), '--name', 'Same match smoke', '--max-per-addr', '16', '--no-update-check'], {
  env: { ...process.env, HEAT3D_SMOKE_PW: PASSWORD },
  stdio: ['ignore', 'ignore', 'inherit'],
  windowsHide: true,
});
const line = await impair({ target: PORT, delay: 50, jitter: 100, loss: 0.03, burst: 0.02, mbit: 20 });
const answers = async (url) => {
  for (let i = 0; i < 300; i++) {
    if (await fetch(url).then((r) => r.ok, () => false)) return true;
    await wait(200);
  }
  return false;
};

// ------------------------------------------------------------ the pages
const browsers = [];
const errors = [];
const sent = [];
async function open(label, sessionUrl) {
  const browser = await chromium.launch({
    args: [...(GPU ? ['--use-angle=d3d11'] : ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']), '--ignore-gpu-blocklist', '--renderer-process-limit=2', '--num-raster-threads=2', '--host-resolver-rules=MAP *.workers.dev ~NOTFOUND'],
  });
  browsers.push(browser);
  const page = await (await browser.newContext({ viewport: { width: 1366, height: 820 } })).newPage();
  page.on('pageerror', (e) => errors.push(`${label}: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && !/WebSocket|Failed to load resource|favicon|net::ERR/.test(m.text()) && errors.push(`${label}: ${m.text()}`));
  page.on('request', (r) => /\/api\/publish/.test(r.url()) && sent.push(new URL(r.url()).searchParams.get('name')));
  await page.goto(sessionUrl ? `${APP}?backend=webgl2&session=${encodeURIComponent(sessionUrl)}#join` : `${APP}?backend=webgl2`, { waitUntil: 'commit', timeout: 180_000 });
  await page.waitForFunction(() => !!window.__heat3dSession?.room && !!window.__heat3dSession?.viewer && !!window.__heat3dSession?.client?.engine, null, { timeout: 300_000 });
  return { label, page };
}
const S = (v, fn, a) => v.page.evaluate(fn, a);
const shot = async (v, name) => SHOTS && (await v.page.screenshot({ path: join(SHOTS, `${name}.png`), timeout: 60_000 }).catch(() => console.log(`no picture ${name}: the machine is busy`)));
const until = (v, fn, a, ms = 60_000) => v.page.waitForFunction(fn, a, { timeout: ms, polling: 200 }).then(() => true, () => false);
const see = (v, id, ms = 60_000) => v.page.getByTestId(id).first().waitFor({ state: 'visible', timeout: ms }).then(() => true, () => false);
const click = (v, id) => v.page.getByTestId(id).first().click();
/** Files dropped on the view, as a person does. */
async function drop(v, paths) {
  await S(v, () => {
    document.getElementById('__files')?.remove();
    const i = Object.assign(document.createElement('input'), { type: 'file', multiple: true, id: '__files' });
    i.style.display = 'none';
    document.body.appendChild(i);
  });
  await v.page.locator('#__files').setInputFiles(paths);
  await S(v, () => {
    const dt = new DataTransfer();
    for (const f of document.getElementById('__files').files) dt.items.add(f);
    const stage = document.querySelector('.stage');
    stage.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true }));
    stage.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
  });
}
const loaded = (v) =>
  S(v, () => {
    const d = window.__heat3dSession.viewer.getState().dataset;
    return d && { people: d.personLabels.filter(Boolean).length, matches: d.sessionLabels.length, rows: d.count, span: Math.round(d.timeRange[1] - d.timeRange[0]) };
  });
const isLoaded = (v, matches) =>
  until(v, (n) => {
    const s = window.__heat3dSession.viewer.getState();
    return !!s.dataset && !s.load.active && s.dataset.sessionLabels.length === n;
  }, matches, 120_000);
const load = async (v) => {
  await until(v, () => document.querySelector('[data-testid=load-card-go]')?.disabled === false);
  await click(v, 'load-card-go');
};
/** The window "Data, map, memory", where the loaded data stands (the page's own copy of its module). */
const dataWindow = (v, show = true) =>
  S(v, async (on) => {
    const url = performance.getEntriesByType('resource').map((r) => r.name).find((n) => /\/src\/ui\/docks\/homes\.ts/.test(n)) ?? '/src/ui/docks/homes.ts';
    const m = await import(url);
    if (on) m.openHomes('data');
    else m.useHomes.getState().close();
  }, show);

try {
  check('the dev server answers', await answers(APP));
  check('the session server answers', await answers(`http://127.0.0.1:${PORT}/session.json`));

  // ---------------------------------------------- one browser
  let a = await open('host', `http://127.0.0.1:${PORT}`);
  await drop(a, known);
  check('two recordings with the game’s number: said to be the same match', await see(a, 'same-match-offer'));
  await shot(a, '01-offer');
  await click(a, 'same-match-join');
  check('the card says what it is made of', await see(a, 'same-match-shown'));
  await shot(a, '02-as-one');
  await load(a);
  await isLoaded(a, 1);
  const one = await loaded(a);
  check('loaded as one match with everybody once', one?.matches === 1 && one.people === PEOPLE, JSON.stringify(one));
  await wait(1500);
  await dataWindow(a);
  await shot(a, '03-loaded');
  check('the loaded data says so too, with the way back', await see(a, 'same-match-undo', 15_000));
  await click(a, 'same-match-undo');
  await dataWindow(a, false);
  await isLoaded(a, 2);
  const two = await loaded(a);
  check('shown apart: both recordings again, every row of each', two?.matches === 2 && two.rows > one.rows, JSON.stringify(two));

  await drop(a, unknown);
  check('without the number it asks', await see(a, 'same-match-ask'));
  await shot(a, '04-question');
  await click(a, 'same-match-no');
  check('the answer closes the question', await until(a, () => !document.querySelector('[data-testid=same-match-ask]')));
  await drop(a, unknown);
  await until(a, () => document.querySelector('[data-testid=load-card-go]')?.disabled === false);
  await wait(3000);
  check('and is remembered', !(await a.page.getByTestId('same-match-ask').isVisible()));

  await drop(a, known);
  await until(a, () => document.querySelector('[data-testid=load-card-go]')?.disabled === false);
  await wait(3000);
  check('kept apart before: not offered again by itself', !(await a.page.getByTestId('same-match-offer').isVisible()));
  check('but the way to it is there', await see(a, 'same-match-again', 5000));
  await click(a, 'same-match-again');
  await see(a, 'same-match-shown');
  await load(a);
  await isLoaded(a, 1);
  await drop(a, known);
  check('shown as one before: so again, by itself', await see(a, 'same-match-shown'));
  await load(a);
  await isLoaded(a, 1);

  // ---------------------------------------------- a session over a bad line (a browser of its own, see GPU)
  await a.page.context().browser().close();
  a = await open('host', `http://127.0.0.1:${PORT}`);
  await drop(a, known);
  await see(a, 'same-match-offer');
  await click(a, 'same-match-join');
  await see(a, 'same-match-shown');
  await load(a);
  await isLoaded(a, 1);
  await S(a, () => window.__heat3dSession.store.getState().setPanel(true));
  await a.page.fill('.session-join input[autocomplete="nickname"]', 'Host');
  await a.page.fill('.session-join input[type="password"]', PASSWORD);
  await a.page.locator('.session-join button[type="submit"]').click();
  check('the host is in', await until(a, () => window.__heat3dSession.store.getState().state === 'joined'), JSON.stringify(await S(a, () => { const s = window.__heat3dSession.store.getState(); return { state: s.state, error: s.error }; })));
  const members = [];
  for (const name of ['Member 1', 'Member 2']) {
    const v = await open(name, `http://127.0.0.1:${line.port}`);
    members.push(v);
    await v.page.fill('.session-join input[autocomplete="nickname"]', name);
    await v.page.fill('.session-join input[type="password"]', PASSWORD);
    await v.page.locator('.session-join button[type="submit"]').click();
    await until(a, () => window.__heat3dSession.store.getState().waiting.length > 0);
    await S(a, () => window.__heat3dSession.store.getState().setPanel(true));
    await a.page.locator('.session-sec button.primary.small', { hasText: /Let in/ }).first().click();
    check(`${name} is in`, await until(v, () => window.__heat3dSession.store.getState().state === 'joined'));
  }
  check('the host is asked to share', await see(a, 'room-host-ask'));
  await tickAgreement(a.page);
  await click(a, 'room-host-share');
  for (let i = 0; i < 4; i++) {
    await wait(400);
    await tickAgreement(a.page);
    const b = a.page.locator('.confirm .dialog-actions button.primary');
    if (await b.isVisible().catch(() => false)) await b.click();
  }
  const host = await loaded(a);
  for (const v of members) {
    check(`${v.label} is asked to take the data`, await see(v, 'room-member-ask'));
    await click(v, 'room-member-yes');
    await isLoaded(v, 1);
    const got = await loaded(v);
    check(`${v.label} has the same one match`, JSON.stringify(got) === JSON.stringify(host), JSON.stringify({ got, host }));
  }
  await shot(members[0], '05-member');
  const recordings = () => sent.filter((n) => /^evening-/.test(n ?? '')).length;
  check('each file was sent once', recordings() === known.length, JSON.stringify(sent));

  await wait(1500);
  await dataWindow(a);
  await click(a, 'same-match-undo');
  await dataWindow(a, false);
  await isLoaded(a, 2);
  const apart = await loaded(a);
  for (const v of members) {
    check(`${v.label} is offered what the host shows now`, await see(v, 'room-member-ask'));
    await click(v, 'room-member-yes');
    await isLoaded(v, 2);
    const got = await loaded(v);
    check(`${v.label} has both apart, as the host`, JSON.stringify(got) === JSON.stringify(apart), JSON.stringify({ got, apart }));
  }
  check('no file was sent a second time', recordings() === known.length, JSON.stringify(sent));
  check('no page errors', errors.length === 0, errors.slice(0, 5).join(' | '));
} catch (e) {
  check('the run finished', false, e instanceof Error ? e.stack : String(e));
  for (const [i, b] of browsers.entries()) if (SHOTS) await b.contexts()[0]?.pages()[0]?.screenshot({ path: join(SHOTS, `end-${i}.png`) }).catch(() => undefined);
} finally {
  for (const b of browsers) await b.close().catch(() => undefined);
  server.kill();
  vite.kill();
  await line.close();
  await wait(500);
  rmSync(work, { recursive: true, force: true });
}
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
