/**
 * Do people in one session see the same? With real matches of several games, whole viewers in browsers, a bad line
 * (150 ms +- 90 ms each way, 2 % loss), a line that drops for five seconds, a member who joins late, and one on an
 * older version of 3DHeat. What came to the shared view since December 2026 is changed one by one by the host and by a member, and
 * after each every viewer must read every shared part the same (the digest's hashes) and play the same moment.
 *
 *   node tools/smoke-session-together.mjs --match FILE[,FILE...] [--match ...] [--old http://127.0.0.1:PORT/]
 *        [--delay 150] [--jitter 90] [--loss 0.02] [--gpu] [--shots DIR]
 *
 * --match: the files of one load (a .3dheat; a table with its .match.json), one session each. --old: a dev server of
 * an older checkout for the member on the older version. Needs the dev server (APP) and the session server
 * (tools/serve-bin.mjs, HEAT3D_SERVE_BIN). Says nothing of what is in the files: they hold people's names.
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from './browser-guard.mjs';
import { impair } from './net-impair.mjs';
import { serveBin } from './serve-bin.mjs';

const args = process.argv.slice(2);
const arg = (n, d) => (args.includes(`--${n}`) ? args[args.indexOf(`--${n}`) + 1] : d);
const sets = args.flatMap((a, i) => (a === '--match' ? [args[i + 1].split(',')] : []));
if (!sets.length) {
  console.error('--match FILE[,FILE...] is needed');
  process.exit(2);
}
const APP = process.env.APP ?? 'http://127.0.0.1:5318/';
const OLD = arg('old', '');
const SHOTS = arg('shots', '');
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const GPU = args.includes('--gpu');
const BIN = serveBin();
const PASSWORD = 'a together smoke password';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
let game = '';
const check = (name, ok, detail = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'} [${game}] ${name}${detail ? ` - ${detail}` : ''}`);
};

const browser = await chromium.launch({
  args: [...(GPU ? ['--use-angle=d3d11', '--enable-gpu'] : ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']), '--ignore-gpu-blocklist', '--num-raster-threads=2', '--host-resolver-rules=MAP *.workers.dev ~NOTFOUND', '--disable-renderer-backgrounding', '--disable-background-timer-throttling'],
});
const errors = [];

const S = (v, fn, a) => {
  let timer;
  return Promise.race([v.page.evaluate(fn, a), new Promise((_, no) => (timer = setTimeout(() => no(new Error(`${v.label} did not answer`)), 60_000)))]).finally(() => clearTimeout(timer));
};
async function until(v, fn, a, ms = 20_000) {
  const end = Date.now() + ms;
  for (;;) {
    const x = await S(v, fn, a);
    if (x || Date.now() > end) return x;
    await wait(200);
  }
}
async function open(label, app, server, hash = '') {
  const ctx = await browser.newContext({ viewport: { width: 960, height: 600 } });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(`${label}: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && !/WebSocket|Failed to load resource|favicon|net::ERR/.test(m.text()) && errors.push(`${label}: ${m.text().slice(0, 300)}`));
  await page.goto(`${app}?backend=webgl2&session=${encodeURIComponent(server)}${hash}`, { waitUntil: 'commit', timeout: 180_000 });
  await page.waitForFunction(() => !!window.__heat3dSession?.client?.engine && !!window.__3dheat?.useStore, null, { timeout: 300_000 });
  return { label, page, ctx };
}
/** The files loaded as a person does: dropped on the view, Load pressed. */
async function load(v, files) {
  await S(v, () => {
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
  const go = v.page.getByTestId('load-card-go');
  if (await go.isVisible().catch(() => false)) await go.click();
  await v.page.waitForFunction(() => window.__3dheat.useStore.getState().dataset && !window.__3dheat.useStore.getState().load.active, null, { timeout: 300_000 });
}

/** Runs `fn` with the viewer's own modules (by path under src/): what a click there would call. */
const use = (v, paths, fn, a) =>
  S(
    v,
    async ([paths, src, a]) => {
      const m = Object.assign({}, ...(await Promise.all(paths.map((p) => import(/* @vite-ignore */ `/src/${p}`)))));
      return (0, eval)(`(${src})`)(m, a);
    },
    [paths, fn.toString(), a],
  );

/** The parts of the view two viewers read otherwise, by key: of an older version only what it knows too (a field new since is not in it). */
async function apart(host, v) {
  const [a, b] = await Promise.all([host, v].map((x) => S(x, () => JSON.parse(window.__heat3dSession.client.view.state()).s)));
  const out = [];
  const isObj = (x) => x && typeof x === 'object' && !Array.isArray(x);
  const diff = (x, y, at, clock) => {
    if (Array.isArray(x) && Array.isArray(y) && x.length === y.length && x.some(isObj)) x.forEach((v, i) => diff(v, y[i], `${at}[${i}]`, false));
    else if (isObj(x) && isObj(y)) {
      for (const k of Object.keys(x)) if (k in y && !(clock && ['t', 'w', 'n'].includes(k))) diff(x[k], y[k], `${at}.${k}`, false);
    } else if (JSON.stringify(x) !== JSON.stringify(y)) out.push(at);
  };
  // Versions of before 2026-12-31 never change between "every label" and a choice of them.
  if (v.label === 'older version' && a.replay && b.replay) delete a.replay.labelFields;
  // They say a filter's values in their own data's order.
  if (v.label === 'older version') for (const [i, f] of (a.filters?.filters ?? []).entries()) {
    // Since 2026-12-21 a match's aircraft and torpedoes are among its people; before, only the players were: an older
    // version says exactly the players of the filter, every one of them (`olderKnows` has checked who they are).
    if (players && f.by === 'person' && f.values) f.values = f.values.filter((n) => players.has(n));
    // How they differ, in numbers: the values are people's names.
    const [x, y] = [f.values, b.filters?.filters?.[i]?.values];
    if (x && y && new Set([...x, ...y]).size !== Math.min(new Set(x).size, new Set(y).size)) console.log(`  filter ${i + 1}: ${x.length} values (${new Set(x).size} different) and ${y.length} (${new Set(y).size}), ${x.filter((n) => !y.includes(n)).length} only in the first, ${y.filter((n) => !x.includes(n)).length} only in the second`);
  }
  if (v.label === 'older version') for (const s of [a, b]) for (const f of s.filters?.filters ?? []) f.values?.sort();
  for (const k of Object.keys(a)) if (k in b) diff(a[k], b[k], k, k.endsWith('play'));
  return out;
}
/** The match's players by name, without the units a ship sent out; null until `olderKnows` has looked. */
let players = null;
/** Before any filter: the older version has every player of the match, and what it has not are aircraft and torpedoes only. */
async function olderKnows(host, old) {
  const people = await use(host, ['state/store.ts', 'data/unitGroups.ts'], (m) => {
    const d = m.useStore.getState().dataset;
    return d.personLabels.map((n, p) => [n, m.unitGroupOfPerson(d, p)]);
  });
  const known = await use(old, ['state/store.ts'], (m) => m.useStore.getState().dataset.personLabels);
  players = new Set(people.filter(([, g]) => !g).map(([n]) => n));
  const kinds = {};
  for (const [n, g] of people) if (!known.includes(n)) kinds[g ?? 'player'] = (kinds[g ?? 'player'] ?? 0) + 1;
  check(
    'the older version knows every player, and lacks aircraft and torpedoes at most',
    players.size > 0 && known.length === players.size && known.every((n) => players.has(n)) && !kinds.player,
    `${known.length} of ${players.size} players; lacking: ${Object.entries(kinds).map(([k, n]) => `${n} ${k}`).join(', ') || 'none'}`,
  );
}
/** Everyone reads every part as the host does, within `ms`. */
async function same(what, host, others, ms = 9000) {
  for (const v of others) {
    const end = Date.now() + ms;
    let d;
    do {
      await wait(300);
      d = await apart(host, v);
    } while (d.length && Date.now() < end);
    check(`${what}: ${v.label} sees it as the host does`, !d.length, d.join(', '));
  }
}
/** Each viewer's playhead at the session's clock, every frame for `ms`. */
const sample = (v, ms) =>
  S(
    v,
    (ms) =>
      new Promise((done) => {
        const c = window.__heat3dSession.client;
        const out = [];
        const t0 = performance.now();
        const step = () => {
          out.push([c.clock.now(), c.engine.live.playhead]);
          if (performance.now() - t0 < ms) requestAnimationFrame(step);
          else done(out);
        };
        requestAnimationFrame(step);
      }),
    ms,
  );
async function together(what, all) {
  const runs = await Promise.all(all.map((v) => sample(v, 4000)));
  // Playhead minus the clock (at speed 1): the same number everywhere is the same moment.
  const mid = runs.map((r) => {
    const o = r.map(([w, t]) => t - w / 1000).sort((a, b) => a - b);
    return o[o.length >> 1];
  });
  const gap = mid.map((m) => Math.round((m - mid[0]) * 1000));
  const hop = runs.map((r) => Math.round(1000 * Math.max(...r.slice(1).map(([w, t], i) => Math.abs(t - r[i][1] - (w - r[i][0]) / 1000)))));
  check(`${what}: everyone at the same moment (60 ms)`, gap.every((g) => Math.abs(g) <= 60), `apart ${gap.join(' ')} ms`);
  check(`${what}: nobody's playback hops`, hop.every((h) => h <= 100), `largest step off the clock ${hop.join(' ')} ms`);
}

async function session(files) {
  const PORT = 7700 + Math.floor(Math.random() * 90);
  const SERVER = `http://127.0.0.1:${PORT}`;
  const TOKEN = randomBytes(32).toString('hex');
  const origins = [APP, OLD].filter(Boolean).flatMap((o) => ['--allow-origin', new URL(o).origin]);
  const server = spawn(BIN, ['serve', '--plain-http', '--port', String(PORT), '--test-cost', '--host-token', TOKEN, '--password-env', 'HEAT3D_SMOKE_PW', ...origins, '--max-per-addr', '16', '--state-dir', mkdtempSync(join(tmpdir(), 'heat3d-together-')), '--name', 'Together', '--no-update-check'], { env: { ...process.env, HEAT3D_SMOKE_PW: PASSWORD }, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
  server.stderr.on('data', () => {});
  for (let i = 0; i < 100 && !(await fetch(`${SERVER}/session.json`).then((r) => r.ok, () => false)); i++) await wait(100);
  const line = await impair({ target: PORT, delay: Number(arg('delay', '150')), jitter: Number(arg('jitter', '90')), loss: Number(arg('loss', '0.02')), burst: 0.02, seed: 5 });
  const REMOTE = `http://127.0.0.1:${line.port}`;
  const all = [];
  try {
    const host = await open('host', APP, SERVER, `#host=${TOKEN}`);
    all.push(host);
    await until(host, () => window.__heat3dSession.store.getState().state === 'joined');
    const join_ = async (label, app) => {
      const v = await open(label, app, REMOTE);
      await load(v, files);
      await S(v, ([url, name, password]) => window.__heat3dSession.client.join({ url, name, password }), [REMOTE, label, PASSWORD]);
      const id = await until(v, () => window.__heat3dSession.store.getState().me);
      await S(host, (id) => window.__heat3dSession.client.admin('admit', id, { role: 'elevated' }), id);
      check(`${label} is in`, await until(v, () => window.__heat3dSession.store.getState().state === 'joined'));
      v.id = id;
      all.push(v);
      return v;
    };
    await load(host, files);
    const anna = await join_('member', APP);
    const old = OLD ? await join_('older version', OLD) : null;
    const now = old ? [anna, old] : [anna];
    // The page's modules are the running ones, not second copies.
    check('the tests drive the stores the page runs on', await use(host, ['state/store.ts'], (m) => m.useStore === window.__3dheat.useStore));

    await S(host, () => window.__heat3dSession.client.setSync({ camera: false }));
    await wait(5000);
    await same('on joining', host, now);

    await use(host, ['state/raceStore.ts', 'state/store.ts'], (m) => (m.useRaceStore.getState().setTab('match'), m.useStore.getState().setMode('team')));
    await same('the match opened', host, now);
    const rounds = await use(host, ['match/roundInfo.ts', 'state/store.ts', 'match/roundPlay.ts'], (m) => {
      const plan = m.roundPlan(m.useStore.getState().dataset);
      if (!plan || plan.rounds.length < 4) return 0;
      m.goToRound(plan, plan.rounds[1]);
      return plan.rounds.length;
    });
    if (rounds) {
      await same('a round picked', host, now);
      await use(host, ['ui/docks/ghost.ts', 'state/store.ts'], (m) => m.useGhost.setState({ of: m.useStore.getState().dataset.id, round: 3 }));
      await same('a second round over it', host, now);
      check('the second round is the same one', await use(anna, ['ui/docks/ghost.ts'], (m) => m.useGhost.getState().round === 3));
    }
    await use(host, ['state/nearMissStore.ts'], (m) => m.useNearMiss.getState().set({ on: true, matchMarks: true, closer: 3, place: 'shooter' }));
    await same('near misses', host, now);
    await use(anna, ['state/replayStore.ts'], (m) => {
      const s = m.useReplayStore.getState();
      m.useReplayStore.setState({ labelFields: ['name', 'health'], roofs: 'closed', aids: { ...s.aids, salvos: 'all', salvoKeep: 5, vectors: 'all' } });
    });
    await same('labels, roofs and aim lines (by a member)', host, now);
    const older = now.find((v) => v.label === 'older version');
    players = null;
    if (older) await olderKnows(host, older);
    // Everyone's third player and a text column's values: by name, some of its columns still in the files.
    const filtered = await use(host, ['state/store.ts', 'data/columnStore.ts'], async (m) => {
      const st = m.useStore.getState();
      const d = st.dataset;
      const few = (a) => a.kind === 'category' && a.categories?.length > 1 && a.categories.length < 200;
      const wait = Object.values(m.useColumnStore.getState().entries).find((e) => e.kind === 'category' && e.state === 'deferred');
      if (wait) await m.ensureColumns([wait.name]);
      const col = (wait && d.attrs.find((a) => a.name === wait.name && few(a))) ?? m.useStore.getState().dataset.attrs.find(few);
      const f = [];
      if (d.personLabels.length > 3) f.push({ kind: 'persons', allowed: d.personLabels.map((_, i) => i).filter((i) => i % 3) });
      if (col) f.push({ kind: 'categories', column: col.name, allowed: col.categories.map((_, i) => i).slice(0, -1) });
      st.setFilters(f);
      if (col) st.setSplit({ kind: 'categories', column: col.name, positive: [0], negative: [1] });
      return { n: f.length, waited: !!wait };
    });
    await same(`filters and a split by values (${filtered.n} filters${filtered.waited ? ', one on a column still in the files' : ''})`, host, now, 15_000);
    check('every filter is on for the member', await until(anna, (n) => window.__3dheat.useStore.getState().filters.length === n, filtered.n, 10_000));
    await S(anna, () => window.__3dheat.useStore.getState().setFilters([]));
    await same('the filters cleared (by a member)', host, now);

    await use(host, ['volumes/store.ts', 'state/store.ts'], (m) => {
      const b = m.useStore.getState().dataset.bounds;
      const r = Math.max(b.maxX - b.minX, b.maxZ - b.minZ) / 8;
      m.useVolumeStore.getState().add({ kind: 'cylinder', x: (b.minX + b.maxX) / 2, z: (b.minZ + b.maxZ) / 2, radius: r, floor: b.minY, ceil: b.maxY }, 'Test area');
      m.useVolumeStore.getState().setFilter('inside');
    });
    await same('an area, and only what is inside it', host, now);
    check('the area is there for all', (await Promise.all(now.map((v) => until(v, async () => (await import('/src/volumes/store.ts')).useVolumeStore.getState().volumes.length === 1)))).every(Boolean));
    // The host drags it for two seconds, 60 times a second; what the member draws is watched.
    const watch = use(anna, ['volumes/store.ts'], (m) => new Promise((done) => {
      const xs = [];
      const t0 = performance.now();
      const step = () => {
        xs.push(m.shownVolumes()[0].shape.x);
        if (performance.now() - t0 < 4500) requestAnimationFrame(step);
        else done(xs);
      };
      step();
    }));
    const span = await use(host, ['volumes/store.ts', 'state/store.ts'], async (m) => {
      const b = m.useStore.getState().dataset.bounds;
      const v = m.useVolumeStore.getState().volumes[0];
      const far = (b.maxX - b.minX) / 4;
      for (let i = 1; i <= 120; i++) {
        m.useVolumeStore.getState().update(v.id, { shape: { ...v.shape, x: v.shape.x + (far * i) / 120 } }, false);
        await new Promise((r) => requestAnimationFrame(r));
      }
      return far;
    });
    const xs = await watch;
    const steps = xs.slice(1).map((x, i) => Math.abs(x - xs[i]));
    check('the area glides for the member as the host drags it', Math.max(...steps) < span / 5 && steps.filter((s) => s > 0).length > 30, `largest step ${((100 * Math.max(...steps)) / span).toFixed(1)} % of the way, ${steps.filter((s) => s > 0).length} steps`);

    await use(anna, ['ui/versus/VersusPanel.tsx', 'volumes/store.ts'], (m) => {
      const a = m.useVolumeStore.getState().volumes[0];
      m.useVersus.getState().set({ groups: [{ id: m.gid(), label: 'In', filter: '', areas: [a.id] }, { id: m.gid(), label: 'Out', filter: '', areas: [a.id], outside: true }] });
    });
    await same('two groups to compare (by a member)', host, now);
    await use(host, ['ui/chartsBar/place.ts', 'volumes/signs/bar.ts', 'state/store.ts'], (m) => {
      const s = m.starters(m.useStore.getState().dataset)[0];
      if (s) m.own(s);
    });
    await wait(2500);
    const bars = await Promise.all([host, anna].map((v) => use(v, ['volumes/signs/bar.ts', 'volumes/signs/store.ts', 'volumes/store.ts', 'state/store.ts'], (m) => m.barSigns(m.useStore.getState().dataset, m.useSignStore.getState().signs, m.useVolumeStore.getState().volumes, m.useBar.getState().off).map((s) => (s.from ?? s.id).replace(/^(?!bar:).*/, 'own')).sort().join(','))));
    check('the same charts in the bar for both', bars[0] === bars[1], bars.join(' | '));
    await use(host, ['volumes/store.ts', 'state/store.ts'], (m) => (m.useVolumeStore.getState().setFilter('off'), m.useStore.getState().setSplit({ kind: 'teams' })));

    // ---- playback
    await S(host, () => {
      const s = window.__3dheat.useStore.getState();
      s.patchTimeline({ speed: 1 });
      s.setPlaying(true);
    });
    await wait(4000);
    await together('playing', all);
    if (SHOTS) {
      await S(host, () => window.__3dheat.useStore.getState().setPlaying(false));
      await wait(2500);
      const pose = await S(host, () => window.__3dheat_engine.cameraPose());
      await S(anna, (p) => window.__3dheat_engine.setCameraPose(p.position, p.forward), pose);
      await wait(1500);
      for (const v of all) await v.page.screenshot({ path: join(SHOTS, `${game}-${v.label.replace(' ', '-')}.png`) });
      await S(host, () => window.__3dheat.useStore.getState().setPlaying(true));
      await wait(1500);
    }
    // ---- everyone's line drops while things change
    line.drop(5000);
    await use(host, ['state/nearMissStore.ts', 'state/replayStore.ts'], (m) => {
      m.useNearMiss.getState().set({ on: false, closer: 5 });
      m.useReplayStore.setState({ labelFields: null });
    });
    await wait(9000);
    for (const v of now) check(`${v.label} is back after the line dropped`, await until(v, () => window.__heat3dSession.store.getState().state === 'joined', null, 40_000));
    await same('what changed while the line was down', host, now, 15_000);
    const late = await join_('late member', APP);
    await wait(5000);
    await same('joining late', host, [late], 15_000);
    await together('after the drop and the late join', all);
    // ---- at rest: no copies again and again, nobody out of step
    const up = () => S(host, () => Object.values(window.__heat3dSession.client.traffic.up).reduce((n, x) => n + x.bytes, 0));
    const resyncs = () => Promise.all(all.map((v) => S(v, () => window.__heat3dSession.client.view.resyncs.length)));
    const [u0, r0] = [await up(), await resyncs()];
    await wait(15_000);
    const [u1, r1] = [await up(), await resyncs()];
    check('the host sends a trickle while it plays (2 kB/s)', (u1 - u0) / 15 < 2000, `${Math.round((u1 - u0) / 15)} B/s`);
    check('nobody finds itself out of step at rest', r1.every((n, i) => n === r0[i]), `${r1.map((n, i) => n - r0[i]).join(' ')}; in all ${r1.join(' ')}`);
    if (r1.some((n) => n > 0)) for (const v of all) console.log(`  ${v.label}: ${await S(v, () => JSON.stringify([...new Set(window.__heat3dSession.client.view.resyncs.map((x) => x.why))]).slice(0, 600))}`);
    const notes = await Promise.all(all.map((v) => S(v, () => window.__heat3dSession.store.getState().notice)));
    check('nothing was refused', notes.every((n) => !n), notes.join(' '));
  } catch (e) {
    check('ran to its end', false, String(e).slice(0, 400));
  } finally {
    for (const v of all) await v.ctx.close().catch(() => undefined);
    line.close();
    server.kill();
  }
}

for (const [i, files] of sets.entries()) {
  game = `match ${i + 1}`;
  await session(files);
}
if (errors.length) console.log(`page errors:\n  ${[...new Set(errors)].slice(0, 20).join('\n  ')}`);
await browser.close();
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
