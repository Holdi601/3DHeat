#!/usr/bin/env node
/**
 * A match by its rounds, on a real page: a made-up CS2-shaped table (each round a session, freeze time) and a
 * Siege-shaped one (a session a match, a `round` column, a drone phase), 30 rounds with overtime each, at 1366 px.
 * The strip and the buttons beside Play fit and work, a round change keeps the camera, the followed player, the
 * speed and play, and holds no frame; a round's end goes on to the next; Round is in the Filters section. Then a
 * session: the host and two members over a bad line, all in the same round at the same time. Made-up data only.
 *
 *   npx vite --port 5297 --strictPort --host 127.0.0.1
 *   node tools/check-rounds.mjs http://127.0.0.1:5297/ [--gpu] [--no-session] [--only cs2|siege]
 *
 * Pictures go to the folder in HEAT3D_SHOTS. The session part needs the server binary (tools/serve-bin.mjs).
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from './browser-guard.mjs';
import { impair } from './net-impair.mjs';

const url = process.argv[2];
if (!url || url.startsWith('--')) {
  console.log('usage: node tools/check-rounds.mjs <dev server address> [--gpu] [--no-session] [--only cs2|siege]');
  process.exit(2);
}
const has = (f) => process.argv.includes(f);
const only = has('--only') ? process.argv[process.argv.indexOf('--only') + 1] : '';
const dir = process.env.HEAT3D_SHOTS;
if (dir) mkdirSync(dir, { recursive: true });
let failed = 0;
const check = (name, ok, detail = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` - ${detail}` : ''}`);
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- the tables
const ROUNDS = 30;
const HALF = 12;
const PREP = 15;
const LIVE = 40;
const REASONS = ['elimination', 'bomb', 'defuse', 'time'];

function table(shape, match) {
  const cs2 = shape === 'cs2';
  const head = ['time', 'x', 'y', 'z', 'player', 'side', 'team', 'match', 'round', ...(cs2 ? ['roundId'] : []), 'phase', 'event', 'other', 'won', 'roundEndReason', cs2 ? 'place' : 'site', 'weapon'];
  const out = [head.join(',')];
  const names = Array.from({ length: 10 }, (_, i) => `Player ${i + 1}`);
  for (let r = 1; r <= ROUNDS; r++) {
    const t0 = (r - 1) * (PREP + LIVE + (cs2 ? 0 : 5));
    const over = r > 2 * HALF;
    const crossed = over ? Math.floor((r - 2 * HALF - 1) / 3) % 2 === 0 : r > HALF;
    const winner = (r * 7) % 3 === 0 ? 1 : 0;
    const reason = REASONS[r % 4];
    const row = (p, dt, event, other = '', at = null) => {
      const team = p < 5 ? 0 : 1;
      const attack = (team === 0) !== crossed;
      const a = p * 0.63 + (t0 + dt) * 0.05;
      const x = (at ?? 0) + Math.cos(a) * (10 + p) + (team ? 12 : -12);
      const z = Math.sin(a) * (10 + p);
      out.push([
        (t0 + dt).toFixed(2), x.toFixed(2), '0', z.toFixed(2), names[p],
        cs2 ? (attack ? 'T' : 'CT') : attack ? 'attack' : 'defense', team ? 'Bears' : 'Foxes', match, r,
        ...(cs2 ? [`${match} #${String(r).padStart(2, '0')}`] : []),
        dt < PREP ? (cs2 ? 'freeze' : 'prep') : cs2 ? 'live' : 'action', event, other, winner === team ? 1 : 0, reason,
        cs2 ? 'BombsiteA' : '1F Kitchen', 'rifle',
      ].join(','));
    };
    for (let p = 0; p < 10; p++) for (let dt = 0; dt <= PREP + LIVE; dt += 0.25) row(p, dt, 'position');
    for (let k = 0; k < 6; k++) {
      row(k % 5, PREP + 4 + k * 5, 'kill', names[5 + (k % 5)]);
      row(5 + (k % 5), PREP + 4 + k * 5, 'death', names[k % 5]);
    }
    if (reason === 'bomb' || reason === 'defuse') row(0, PREP + 22, 'plant');
    if (reason === 'defuse') row(5, PREP + 36, 'defuse');
  }
  return out.join('\n');
}

// ---------------------------------------------------------------- pages
const GL = has('--gpu') ? ['--use-angle=d3d11', '--ignore-gpu-blocklist'] : ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'];
const browser = await chromium.launch({ args: [...GL, '--renderer-process-limit=4', '--num-raster-threads=2', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'] });
const errors = [];
async function open(label, query = '', hash = '', size = { width: 1366, height: 768 }) {
  const ctx = await browser.newContext({ viewport: size });
  for (const r of ['figure-pack', 'model-pack', 'unit-catalogs']) await ctx.route(`**/__heat3d/${r}*`, (x) => x.fulfill({ status: 204, body: '' }));
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(`${label}: ${e.message}`));
  await page.goto(`${url}${query}${hash}`, { waitUntil: 'commit', timeout: 180_000 });
  await page.waitForFunction(() => !!window.__3dheat_engine && !!window.__3dheat, null, { timeout: 240_000 });
  return { label, page };
}
const S = (v, fn, arg) => v.page.evaluate(fn, arg);
const until = (v, fn, arg, ms = 30_000) => v.page.waitForFunction(fn, arg, { timeout: ms, polling: 50 }).then(() => true, () => false);
const shot = (v, name) => (dir ? v.page.screenshot({ path: join(dir, `${name}.png`), timeout: 60_000 }).catch(() => undefined) : undefined);

/** Through the real reader and ingest worker, into the Match tab, playing. */
async function load(v, shape, matches = ['fox-bear']) {
  await S(v, async ({ texts, shape }) => {
    const { loader } = await window.__3dheat.modules['data/loader']();
    const { autoMap } = await import('/src/data/automap.ts');
    const units = await window.__3dheat.modules['ui/replay/units']();
    const files = texts.map((t, i) => new File([t], `made-up-${i}.csv`));
    const p = await loader.preview(files[0]);
    const m = autoMap({ columns: p.columns, rows: p.rows, numeric: p.numeric, logicalTypes: p.logicalTypes, hints: p.hints, constant: p.constant, fileCount: files.length });
    const cs2 = shape === 'cs2';
    const mapping = { ...m, sessionId: cs2 ? 'roundId' : 'match', teamId: 'side', personId: 'player', extraNumeric: {}, time: 'time', x: 'x', y: 'y', z: 'z', extra: ['match', 'round', 'phase', 'event', 'other', 'won', 'roundEndReason', cs2 ? 'place' : 'site', 'weapon', 'team'] };
    for (const c of mapping.extra) mapping.extraNumeric[c] = c === 'round' || c === 'won';
    const size = await loader.measure(files);
    const ds = await loader.ingest(files, mapping, p.columns, 'made-up match', 1, size.rows);
    await units.prepareUnits(ds);
    window.__3dheat.useStore.getState().setDataset(ds);
  }, { texts: matches.map((m) => table(shape, m)), shape });
}
const matchTab = (v) => S(v, async () => {
  (await window.__3dheat.modules['state/raceStore']()).useRaceStore.getState().setTab('match');
  const s = window.__3dheat.useStore.getState();
  s.setMode('team');
  s.patchTimeline({ mode: 'play' });
  if (window.__3dheat.useStore.getState().team.session < 0) s.patchTeam({ session: 0 });
});
const state = (v) => S(v, async () => {
  const s = window.__3dheat.useStore.getState();
  const r = await import('/src/match/roundPlay.ts');
  const now = r.roundsNow();
  const u = (await window.__3dheat.modules['state/replayStore']()).useReplayStore.getState();
  const c = window.__3dheat_engine.cameraPose();
  return { round: now?.round?.number ?? null, start: now?.round?.start, end: now?.round?.end, live: now?.round?.live, head: window.__3dheat_engine.live.playhead, playing: s.timeline.playing, speed: s.timeline.speed, follow: u.followUnit, camera: [c.position, c.forward] };
});
const bar = '[data-testid="round-bar"]';

async function alone(shape) {
  console.log(`-- ${shape}`);
  const v = await open(shape);
  const p = v.page;
  await load(v, shape);
  await matchTab(v);
  await p.click('[data-testid="crash-first"] button, .crash-notice button', { timeout: 2000 }).catch(() => undefined);
  check('the strip shows', await p.waitForSelector(bar, { timeout: 60_000 }).then(() => true, () => false));
  await wait(1500);
  const first = await state(v);
  check('opens at the first round’s start', first.round === 1 && first.head - first.start < 1, JSON.stringify([first.round, first.head, first.start, first.playing]));
  const fit = await S(v, () => {
    const box = (s) => document.querySelector(s).getBoundingClientRect();
    const b = box('[data-testid="round-bar"]');
    const tl = box('.timeline-bar');
    const cells = [...document.querySelectorAll('.round-tab')];
    const strip = document.querySelector('.round-tabs');
    const kids = [...document.querySelectorAll('.tl-controls > *, .round-bar > *')].map((e) => e.getBoundingClientRect());
    const play = [...document.querySelectorAll('.tl-controls > *')].map((e) => e.dataset.testid || e.className);
    return { cells: cells.length, least: Math.min(...cells.map((c) => c.getBoundingClientRect().width)), scrolls: strip.scrollWidth > strip.clientWidth + 1, out: kids.filter((k) => k.right > tl.right + 1 || k.bottom > tl.bottom + 1 || k.top < tl.top - 1).length, bar: [b.width, b.height], icons: cells.filter((c) => c.querySelector('svg')).length, swaps: document.querySelectorAll('.round-tab.swap').length, ot: document.querySelectorAll('.round-tab.ot').length, play };
  });
  check(`${ROUNDS} rounds fit at 1366 px`, fit.cells === ROUNDS && !fit.scrolls && fit.out === 0 && fit.least >= 15, JSON.stringify(fit));
  check('how each round ended, the swaps and overtime are marked', fit.icons === ROUNDS && fit.swaps >= 1 && fit.ot === 1);
  const at = fit.play.lastIndexOf('play');
  check('previous and next stand beside play', fit.play[at - 1] === 'round-prev' && fit.play[at + 1] === 'round-next' && fit.play[at + 2] === 'round-again', fit.play.join(' '));
  await shot(v, `rounds-${shape}-1366`);

  // Following someone at double speed, playing: a round change keeps it all.
  await S(v, async () => {
    const d = window.__3dheat.useStore.getState().dataset;
    const { unitsOf } = await window.__3dheat.modules['ui/replay/units']();
    const unit = unitsOf(d).units[2];
    (await window.__3dheat.modules['state/replayStore']()).useReplayStore.setState({ follow: unit.persons[0], followUnit: unit.key });
    window.__3dheat.useStore.getState().patchTimeline({ speed: 2 });
  });
  await p.click('.round-tab[data-round="5"]');
  let s = await state(v);
  check('a click plays that round from its start', s.round === 5 && Math.abs(s.head - s.start) < 1, JSON.stringify([s.round, s.head, s.start]));
  await p.click('.tl-controls .play[title*="(K)"]');
  await wait(400);
  const before = await state(v);
  await p.focus('canvas');
  await p.keyboard.press('0');
  await wait(150);
  s = await state(v);
  check('0 goes to the next round; play, speed and the player followed stay', s.round === 6 && s.playing && before.playing && s.speed === 2 && s.follow === before.follow && !!s.follow, JSON.stringify({ ...s, camera: undefined }));
  await p.keyboard.press('9');
  await wait(100);
  check('9 goes back', (await state(v)).round === 5);
  await p.keyboard.press('Shift+PageDown');
  await wait(100);
  check('Shift+Page Down still works', (await state(v)).round === 6);
  await wait(900);
  await p.keyboard.press('Shift+Home');
  await wait(100);
  s = await state(v);
  check('Shift+Home plays the round again', s.round === 6 && s.head - s.start < 1.5 && s.playing, JSON.stringify([s.round, s.head, s.start]));

  // The camera, nobody followed.
  await S(v, async () => (await window.__3dheat.modules['state/replayStore']()).useReplayStore.setState({ followUnit: null, follow: null }));
  await S(v, () => window.__3dheat.useStore.getState().setPlaying(false));
  await wait(600);
  const c0 = (await state(v)).camera;
  await p.keyboard.press('0');
  await wait(400);
  s = await state(v);
  const moved = Math.hypot(...['x', 'y', 'z'].map((k) => s.camera[0][k] - c0[0][k]));
  check('the camera stays, and paused stays paused', moved < 0.01 && !s.playing && s.round === 7, `moved ${moved.toFixed(3)}`);

  // The card.
  await p.hover('.round-tab[data-round="13"]');
  const card = await p.locator('[data-testid="round-card"]').innerText();
  check('the card says score, winner, reason, site and first kill', ['Score', 'Won by', 'First kill', shape === 'cs2' ? 'Site A' : 'Site 1F'].every((x) => card.includes(x)), card.replace(/\n/g, ' / '));
  await shot(v, `rounds-${shape}-card`);
  await p.mouse.move(700, 300);

  // Skip the preparation, and back with one click.
  await p.click('[data-testid="round-skip"]');
  s = await state(v);
  check('skipping starts at the action', Math.abs(s.head - s.live) < 0.5 && s.live - s.start === PREP, JSON.stringify([s.head, s.live, s.start]));
  await p.click('[data-testid="round-skip"]');
  s = await state(v);
  check('one click gives the full round back', Math.abs(s.head - s.start) < 0.5);

  // A round's end.
  const end = async (choice, back = false) => {
    await p.selectOption('[data-testid="round-end"]', choice);
    await p.click('.round-tab[data-round="8"]');
    await S(v, (e) => {
      const st = window.__3dheat.useStore.getState();
      st.patchTimeline({ speed: 2, reverse: false });
      st.seek(e - 1);
      st.setPlaying(true);
    }, (await state(v)).end);
    await wait(1600);
    const r = await state(v);
    await S(v, () => window.__3dheat.useStore.getState().setPlaying(false));
    return r;
  };
  s = await end('repeat');
  check('at the end: this round again', s.round === 8 && s.playing && s.head < s.start + 10, JSON.stringify([s.round, s.head]));
  s = await end('stop');
  check('at the end: stop', s.round === 8 && !s.playing && Math.abs(s.head - s.end) < 0.1, JSON.stringify([s.round, s.head, s.end]));
  s = await end('next');
  check('at the end: the next round', s.round === 9 && s.playing, JSON.stringify([s.round, s.head]));

  // The whole match.
  await p.click('[data-testid="round-whole"]');
  await wait(300);
  const span = await S(v, () => { const i = document.querySelector('.scrub input[type=range]'); return [Number(i.min), Number(i.max)]; });
  check('the bar over the whole match', span[1] - span[0] > (ROUNDS - 1) * (PREP + LIVE), JSON.stringify(span));
  await shot(v, `rounds-${shape}-whole`);
  await p.click('[data-testid="round-whole"]');

  // No frame held by a round change: the frames while playing, without and with a change every half second.
  const frames = (steps) => S(v, async (steps) => {
    const st = window.__3dheat.useStore.getState();
    const { stepPlayedRound } = await import('/src/match/roundPlay.ts');
    st.setPlaying(true);
    const out = [];
    let last = performance.now();
    let n = 0;
    await new Promise((done) => {
      const t0 = last;
      const tick = (now) => {
        out.push(now - last);
        last = now;
        if (steps && now - t0 > (n + 1) * 500) {
          n++;
          if (!stepPlayedRound(n % 40 < 20 ? 1 : -1)) stepPlayedRound(-1);
        }
        if (now - t0 < 10_000) requestAnimationFrame(tick);
        else done();
      };
      requestAnimationFrame(tick);
    });
    out.splice(0, 5);
    out.sort((a, b) => a - b);
    return { frames: out.length, p50: out[out.length >> 1], p99: out[Math.floor(out.length * 0.99)], max: out[out.length - 1] };
  }, steps);
  await p.click('.round-tab[data-round="2"]');
  await frames(false);
  const calm = await frames(false);
  const busy = await frames(true);
  const say = (f) => `${f.frames} frames, p50 ${f.p50.toFixed(1)}, p99 ${f.p99.toFixed(1)}, max ${f.max.toFixed(1)} ms`;
  check('a round change holds no frame', busy.max <= Math.max(calm.max + 17, 34), `playing: ${say(calm)}; 20 round changes: ${say(busy)}`);

  // Round in the Filters section, on the Heatmap.
  await S(v, async () => {
    const s = window.__3dheat.useStore.getState();
    s.setPlaying(false);
    s.patchTimeline({ mode: 'all' });
    s.setMode('heat-simple');
    (await window.__3dheat.modules['state/raceStore']()).useRaceStore.getState().setTab('heat');
  });
  await wait(800);
  check('no strip on the Heatmap', (await p.locator(bar).count()) === 0);
  const head = p.locator('[data-section="heat.filterPanel.title"] > header').first();
  if (!(await p.locator('[data-section="heat.filterPanel.title"] .field').count())) await head.click();
  await wait(500);
  const labels = await p.locator('[data-section="heat.filterPanel.title"] .field .label').allInnerTexts();
  check('Round is in the Filters section', labels.some((l) => /^Round\b/.test(l.trim())), labels.map((l) => l.split('\n')[0]).join(', '));
  await p.locator('[data-section="heat.filterPanel.title"] .field .label', { hasText: /^\s*Round/ }).first().scrollIntoViewIfNeeded();
  await shot(v, `rounds-${shape}-filter`);

  // Two matches: the list at the left, the strip the picked one's.
  await load(v, shape, ['fox-bear', 'owl-lynx']);
  await matchTab(v);
  await p.waitForSelector('.round-match', { timeout: 30_000 });
  await p.selectOption('.round-match', { index: 1 });
  await wait(500);
  s = await S(v, async () => { const n = (await import('/src/match/roundPlay.ts')).roundsNow(); return [n.match.id, n.round?.number, document.querySelectorAll('.round-tab').length, document.querySelector('.match-row.on')?.textContent ?? '']; });
  check('two matches: each its own rounds', s[1] === 1 && s[2] === ROUNDS && /owl/.test(s[0]) && /owl/.test(s[3]), JSON.stringify(s));
  await shot(v, `rounds-${shape}-two`);
  await p.setViewportSize({ width: 2560, height: 1440 });
  await wait(800);
  await shot(v, `rounds-${shape}-2560`);
  await p.context().close();
}

// ---------------------------------------------------------------- a session over a bad line
async function together(shape) {
  console.log(`-- ${shape}, a session: 100 ms +-50, 3 % loss`);
  const { serveBin } = await import('./serve-bin.mjs');
  const PORT = 8140 + Math.floor(Math.random() * 40);
  const TOKEN = randomBytes(32).toString('hex');
  const PASSWORD = 'rounds check password';
  const line = await impair({ target: PORT, delay: 100, jitter: 50, loss: 0.03, burst: 0.02 });
  const server = spawn(serveBin(), ['serve', '--plain-http', '--port', String(PORT), '--test-cost', '--host-token', TOKEN, '--password-env', 'HEAT3D_SMOKE_PW', '--allow-origin', new URL(url).origin, '--max-per-addr', '16', '--no-update-check', '--state-dir', mkdtempSync(join(tmpdir(), 'heat3d-rounds-')), '--name', 'Rounds'], { env: { ...process.env, HEAT3D_SMOKE_PW: PASSWORD }, stdio: ['ignore', 'ignore', 'ignore'], windowsHide: true });
  try {
    for (let i = 0; i < 100; i++) {
      if (await fetch(`http://127.0.0.1:${PORT}/session.json`).then((r) => r.ok, () => false)) break;
      await wait(100);
    }
    const far = `http://127.0.0.1:${line.port}`;
    const small = { width: 900, height: 600 };
    const q = (s) => `?backend=webgl2&session=${encodeURIComponent(s)}`;
    const host = await open('host', q(`http://127.0.0.1:${PORT}`), `#host=${TOKEN}`, small);
    const members = [await open('Anna', q(far), '', small), await open('Ben', q(far), '', small)];
    const all = [host, ...members];
    await until(host, () => window.__heat3dSession?.store.getState().state === 'joined', null, 60_000);
    for (const v of all) await load(v, shape);
    for (const v of members) {
      await S(v, ({ server, name, password }) => window.__heat3dSession.client.join({ url: server, name, password }), { server: far, name: v.label, password: PASSWORD });
      await until(host, () => window.__heat3dSession.store.getState().waiting.length > 0);
      await S(host, () => window.__heat3dSession.client.admin('admit', window.__heat3dSession.store.getState().waiting[0].id, { role: 'elevated' }));
      check(`${v.label} joined`, await until(v, () => window.__heat3dSession.store.getState().state === 'joined'));
    }
    await matchTab(host);
    for (const v of all) check(`${v.label}: the strip`, await until(v, () => !!document.querySelector('[data-testid="round-bar"]'), null, 60_000));
    await wait(3000);
    // Everyone writes down, on this machine's one clock, the round they are in and the time shown.
    for (const v of all)
      await S(v, async () => {
        const { roundsNow } = await import('/src/match/roundPlay.ts');
        window.__rounds = [];
        setInterval(() => window.__rounds.push([Date.now(), roundsNow()?.round?.number ?? null, window.__3dheat_engine.live.playhead]), 20);
      });
    const collect = async () => {
      const logs = await Promise.all(all.map((v) => S(v, () => window.__rounds.splice(0))));
      const from = Math.max(...logs.map((l) => l[0][0]));
      const to = Math.min(...logs.map((l) => l[l.length - 1][0]));
      const at = (l, t) => { let i = l.findIndex((x) => x[0] > t); return l[Math.max(0, (i < 0 ? l.length : i) - 1)]; };
      let apart = 0;
      let longest = 0;
      let off = 0;
      let n = 0;
      const heads = [];
      for (let t = from; t <= to; t += 20) {
        const now = logs.map((l) => at(l, t));
        n++;
        if (new Set(now.map((x) => x[1])).size > 1) { apart++; off += 20; longest = Math.max(longest, off); }
        else { off = 0; heads.push(Math.max(...now.map((x) => x[2])) - Math.min(...now.map((x) => x[2]))); }
      }
      heads.sort((a, b) => a - b);
      return { rounds: [...new Set(logs[0].map((x) => x[1]))].join(','), apartMs: apart * 20, longest, of: n * 20, headP95: heads[Math.floor(heads.length * 0.95)] ?? 0 };
    };
    await S(host, () => { const s = window.__3dheat.useStore.getState(); s.patchTimeline({ speed: 8 }); s.setPlaying(true); });
    await wait(3000);
    await collect();
    await wait(24_000);
    let r = await collect();
    // Eight times the speed: a frame at a software renderer's rate is most of what they are apart.
    check('rounds’ ends: everyone goes on at the same moment', r.rounds.split(',').length >= 3 && r.longest <= 200, JSON.stringify(r));
    // Someone steps, back and forth.
    for (const [v, key] of [[host, '0'], [members[0], '0'], [members[1], '9'], [host, '0']]) {
      await v.page.focus('canvas');
      await v.page.keyboard.press(key);
      await wait(2500);
    }
    r = await collect();
    check('a round picked by anyone is everyone’s, after the line’s delay', r.longest <= 1500, JSON.stringify(r));
    await wait(1500);
    const last = await Promise.all(all.map(state));
    check('all in the same round in the end', new Set(last.map((x) => x.round)).size === 1, last.map((x) => `${x.round} @${x.head.toFixed(1)}`).join(', '));
    const seen = await S(members[1], () => { const c = document.querySelector('.round-tab.on').getBoundingClientRect(); const b = document.querySelector('.round-tabs').getBoundingClientRect(); return c.left >= b.left - 1 && c.right <= b.right + 1; });
    check('a narrow window: the round played is in sight in the strip', seen);
    // The choices are everyone's too.
    await members[0].page.click('[data-testid="round-skip"]');
    check('skipping the preparation is everyone’s', await until(host, () => document.querySelector('[data-testid="round-skip"]').getAttribute('aria-pressed') === 'true'));
    await shot(members[1], `rounds-${shape}-session`);
    for (const v of all) await v.page.context().close();
  } finally {
    server.kill();
    line.close();
  }
}

try {
  for (const shape of ['cs2', 'siege']) {
    if (only && only !== shape) continue;
    await alone(shape);
    if (!has('--no-session')) await together(shape);
  }
} catch (e) {
  check('ran to the end', false, e instanceof Error ? e.stack.split('\n').slice(0, 3).join(' ') : String(e));
}
if (errors.length) check('no page errors', false, [...new Set(errors)].slice(0, 5).join(' | '));
await browser.close();
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
