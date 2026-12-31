/**
 * Rendered check of the damage overview (src/ui/damage/DamagePanel.tsx):
 * click a unit in Match replay, press Damage on its card, and the window
 * shows what the unit took - its hits by type (a fire striped, never as a
 * hit), by part and by enemy, its modules at the playhead (the engine
 * burning while the fire burns, the ammunition destroyed after the last
 * hit), when it could not drive and what worked again, the timeline and the
 * list; its fires with how long, and on the card what killed it. Then what
 * the unit dealt. No console
 * errors.
 *
 * Synthetic data only: two tanks; the blue one hits the red one three times
 * (a penetration that sets the engine on fire, a bounce, a killing HE round).
 * Starts its own dev server on port 5296 and renders in software.
 *
 *   node tools/check-damage-panel.mjs
 *   --url=http://127.0.0.1:5296/   against a server already running
 *   --port=<n>                     its own server on another port
 *   --shot=<file.png>              save the window as it looked
 */
import { spawn } from 'node:child_process';
import { chromium } from './browser-guard.mjs';

const argv = process.argv.slice(2);
const opt = (name) => argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? null;
const PORT = Number(opt('port') ?? 5296);
const SHOT = opt('shot');

let server = null;
let base = opt('url');
if (!base) {
  base = `http://127.0.0.1:${PORT}/`;
  server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'], { stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  server.stdout.on('data', (b) => (log += b));
  server.stderr.on('data', (b) => (log += b));
  const until = Date.now() + 60_000;
  for (;;) {
    try {
      if ((await fetch(base)).ok) {
        await new Promise((r) => setTimeout(r, 1000));
        if (server.exitCode === null) break;
        console.log(`port ${PORT} is taken by another server; pass --port`);
        process.exit(2);
      }
    } catch {
      // Not up yet.
    }
    if (Date.now() > until || server.exitCode !== null) {
      console.log(`dev server on ${PORT} did not start:\n${log}`);
      process.exit(2);
    }
    await new Promise((r) => setTimeout(r, 300));
  }
}
process.on('exit', () => {
  if (server && server.exitCode === null) server.kill();
});

const results = [];
function report(what, pass, detail) {
  results.push(pass);
  console.log(`  ${pass ? 'ok  ' : 'FAIL'} damage panel / ${what}: ${detail}`);
}

const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--renderer-process-limit=2', '--num-raster-threads=2'] });
const errors = [];
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 760 }, deviceScaleFactor: 1 });
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text().slice(0, 200));
  });
  await page.routeWebSocket(/./, () => {});
  await page.addInitScript(() => {
    try {
      localStorage.clear();
    } catch {
      // A private context has the defaults anyway.
    }
  });
  await page.goto(`${base}?backend=webgl2`, { waitUntil: 'domcontentloaded', timeout: 180_000 });
  await page.waitForFunction(() => Boolean(globalThis.__3dheat_engine && globalThis.__3dheat && globalThis.__3dheat_replay), null, { timeout: 180_000 });
  await page.waitForTimeout(1000);

  await page.evaluate(() => {
    // ev: 0 position, 1 shot, 2 hit_critical, 3 fire_on, 4 fire_off, 5 death, 6 module (the engine out, then working again).
    const shots = [
      { t: 10, outcome: 'penetration', part: 'body_side', damaged: 'driver_dm,engine_dm', destroyed: '', ammo: '75mm_test_ap', type: 'APCBC' },
      { t: 14, outcome: 'nonpenetration', part: 'turret_front', damaged: '', destroyed: '', ammo: '75mm_test_ap', type: 'APCBC' },
      { t: 30, outcome: 'kill', part: 'turret_top', damaged: '', destroyed: 'ammo_turret_01_dm', ammo: '75mm_test_he', type: 'HE' },
    ];
    const rows = [];
    for (let p = 0; p < 2; p++) for (let t = 0; t <= 40; t += 0.5) rows.push({ p, t, ev: 0, s: -1 });
    shots.forEach((s, i) => rows.push({ p: 0, t: s.t, ev: 1, s: i }));
    rows.push({ p: 1, t: 10, ev: 6, s: -1 }, { p: 1, t: 22, ev: 6, s: -1 }, { p: 1, t: 10.05, ev: 2, s: -1 }, { p: 1, t: 10.1, ev: 3, s: -1 }, { p: 1, t: 18, ev: 4, s: -1 }, { p: 1, t: 30.05, ev: 5, s: -1 });
    rows.sort((a, b) => a.t - b.t || a.ev - b.ev);
    const n = rows.length;
    const X = [-20, 20];
    const cat = (name, vals, of) => {
      const cats = [...vals];
      return { name, kind: 'category', data: Uint32Array.from(rows, (r) => { const v = of(r); let i = cats.indexOf(v); if (i < 0) i = cats.push(v) - 1; return i; }), min: 0, max: cats.length - 1, categories: cats };
    };
    const num = (name, of) => ({ name, kind: 'number', data: Float32Array.from(rows, of), min: 0, max: 1 });
    const sh = (r) => (r.s >= 0 ? shots[r.s] : null);
    const EV = ['position', 'shot', 'hit_critical', 'fire_on', 'fire_off', 'death', 'module'];
    const s = globalThis.__3dheat.useStore.getState();
    s.setLevel?.(null);
    s.setDataset({
      id: 'check-damage-panel', name: 'damage panel check', count: n,
      px: Float32Array.from(rows, (r) => X[r.p]), py: new Float32Array(n), pz: new Float32Array(n),
      time: Float32Array.from(rows, (r) => r.t), epochMs: null, lifetime: null, maxLifetimeGap: 0, personShared: null,
      yaw: Float32Array.from(rows, () => Math.PI / 2), pitch: new Float32Array(n),
      personId: Uint32Array.from(rows, (r) => r.p), teamId: Uint16Array.from(rows, (r) => r.p),
      personLabels: ['blue tank', 'red tank'], teamLabels: ['blue', 'red'],
      sessionId: null, sessionLabels: [], sessionRows: null, sessionStart: null, sessionEnd: null,
      personTeam: Uint16Array.of(0, 1), personSlot: null, teamSizes: Uint32Array.of(1, 1),
      attrs: [
        cat('kind', ['tank'], () => 'tank'),
        cat('event', EV, (r) => EV[r.ev]),
        cat('player', ['blue tank', 'red tank'], (r) => (r.p ? 'red tank' : 'blue tank')),
        cat('life', [], (r) => (r.p ? '2#1' : '1#1')),
        cat('Vehicle', [], (r) => (r.p ? 'tank_red' : 'tank_blue')),
        cat('other', [''], (r) => (r.ev === 1 ? 'red tank' : r.ev === 5 ? 'blue tank' : '')),
        cat('otherVehicle', [''], (r) => (r.ev === 1 ? 'tank_red' : '')),
        cat('otherLife', [''], (r) => (r.ev === 1 ? '2#1' : '')),
        cat('weapon', [''], (r) => (r.ev === 2 ? 'tank_blue' : r.ev === 5 ? '75mm_test_gun' : '')),
        cat('hitOutcome', [''], (r) => sh(r)?.outcome ?? ''),
        cat('hitPartName', [''], (r) => sh(r)?.part ?? ''),
        cat('damagedParts', [''], (r) => sh(r)?.damaged ?? ''),
        cat('destroyedParts', [''], (r) => sh(r)?.destroyed ?? ''),
        cat('partName', [''], (r) => (r.ev === 6 ? 'engine_dm' : '')),
        cat('moduleState', [''], (r) => (r.ev === 6 ? (r.t < 15 ? 'out' : 'repaired') : '')),
        num('partHealth', (r) => (r.ev === 6 ? (r.t < 15 ? 0 : 1) : NaN)),
        cat('ammoName', [''], (r) => sh(r)?.ammo ?? ''),
        cat('ammoType', [''], (r) => sh(r)?.type ?? ''),
        cat('fireId', [''], (r) => (r.ev === 3 || r.ev === 4 ? '7:1' : '')),
        cat('firePart', [''], (r) => (r.ev === 3 || r.ev === 4 ? 'engine_dm' : '')),
        num('hitLocalX', (r) => (r.ev === 1 ? 0.5 : NaN)),
        num('hitLocalY', (r) => (r.ev === 1 ? 1.5 : NaN)),
        num('hitLocalZ', (r) => (r.ev === 1 ? 0.8 : NaN)),
      ],
      warnings: [],
      bounds: { minX: -30, minY: 0, minZ: -10, maxX: 30, maxY: 4, maxZ: 10 },
      timeRange: [0, 40], timeSorted: true,
    });
    s.setMode('team');
    s.patchTimeline({ mode: 'play', window: 'cumulative', playing: false, speed: 1 });
    globalThis.__3dheat.useStore.getState().seek(12);
  });
  // The unit picked as a click on it would: again until its card shows (the load may settle after the first).
  let shown = false;
  for (let i = 0; i < 40 && !shown; i++) {
    await page.evaluate(() => globalThis.__3dheat_replay.setState({ selected: 'red tank' }));
    await page.waitForTimeout(500);
    shown = (await page.locator('.unit-card').count()) > 0;
  }
  if (!shown) {
    const state = await page.evaluate(() => ({ selected: globalThis.__3dheat_replay.getState().selected, mode: globalThis.__3dheat.useStore.getState().mode, rows: globalThis.__3dheat.useStore.getState().dataset?.count }));
    report('card shows', false, `no unit card: ${JSON.stringify(state)}; errors: ${errors.slice(0, 3).join(' | ')}`);
    throw new Error('no unit card');
  }

  // The card, its Damage button with the count of what it took.
  const button = page.locator('.unit-card .uc-dmg');
  await button.waitFor({ timeout: 30_000 });
  await page.waitForFunction(() => /\d/.test(document.querySelector('.unit-card .uc-dmg')?.textContent ?? ''), null, { timeout: 30_000 });
  const label = await button.textContent();
  report('card button', /Damage\s*4/.test(label ?? ''), `the card's button reads "${label}" (3 hits and a fire)`);
  await button.click();
  const win = page.locator('.dmg-window');
  await win.waitFor({ timeout: 10_000 });
  await page.waitForTimeout(600);
  const text = (await win.textContent()) ?? '';
  report('opens', text.includes('red tank') && text.includes('3 hits') && text.includes('1 fire'), `window: ${text.slice(0, 120)}`);
  const kinds = await page.$$eval('.dmg-kindrow .dmg-label', (l) => l.map((x) => x.textContent));
  report('kinds', ['Penetration', 'No penetration', 'Explosion', 'Fire'].every((k) => kinds.includes(k)), `by type: ${kinds.join(', ')}`);
  const fireStriped = await page.$$eval('.dmg-kindrow', (rows) => {
    const fire = rows.find((r) => r.querySelector('.dmg-label')?.textContent === 'Fire');
    const pen = rows.find((r) => r.querySelector('.dmg-label')?.textContent === 'Penetration');
    const bg = (r) => getComputedStyle(r.querySelector('.dmg-chip')).backgroundImage;
    return { fire: fire ? bg(fire) : '', pen: pen ? bg(pen) : '' };
  });
  report('fire apart from hits', /gradient/.test(fireStriped.fire) && !/gradient/.test(fireStriped.pen), `fire chip ${fireStriped.fire.slice(0, 40)}, penetration chip ${fireStriped.pen || 'flat'}`);
  report('missing said', text.includes('Not in this recording') && text.includes('how much damage'), 'the panel says the data has no hit points');
  report('by part and enemy', text.includes('Hull side') && text.includes('blue tank'), 'parts and the enemy listed');
  const modsAt = () => page.$$eval('.dmg-mod', (m) => Object.fromEntries(m.map((x) => [x.textContent, x.className.replace('dmg-mod ', '')])));
  const at12 = await modsAt();
  report('engine burns at 12 s', at12.Engine === 'st-burning' && at12.Driver === 'st-damaged', JSON.stringify(at12));
  await page.evaluate(() => globalThis.__3dheat.useStore.getState().seek(35));
  await page.waitForTimeout(700);
  const at35 = await modsAt();
  report('after the fire and the kill', at35.Engine !== 'st-burning' && at35.Ammunition === 'st-destroyed', JSON.stringify(at35));
  const ticks = await page.$$eval('.dmg-timeline rect[fill^="url(#dmg-stripe-fire"]', (r) => r.length);
  report('timeline', ticks === 1, `${ticks} striped fire bar in the timeline`);
  report('repairs', /Could not drive/.test(text) && /12 s/.test(text), (await page.locator('.dmg-section', { hasText: 'Knocked out and working again' }).textContent()) ?? '');
  await page.evaluate(() => globalThis.__3dheat.useStore.getState().seek(12));
  await page.waitForTimeout(700);
  const out = (await page.locator('.unit-card .uc-parts').textContent().catch(() => '')) ?? '';
  await page.evaluate(() => globalThis.__3dheat.useStore.getState().seek(23));
  await page.waitForTimeout(700);
  const back = (await page.locator('.unit-card .uc-parts').textContent().catch(() => '')) ?? '';
  report('unit card', /Cannot drive/.test(out) && /Works again: Engine/.test(back), `at 12 s "${out}", at 23 s "${back}"`);
  // Dead at 30 s: what killed it, on the card.
  await page.evaluate(() => globalThis.__3dheat.useStore.getState().seek(32));
  await page.waitForTimeout(700);
  const killed = (await page.locator('.unit-card .uc-killed').textContent().catch(() => '')) ?? '';
  report('what killed it', /^What killed it: Ammunition hit by blue tank .*with 75mm test he, from 40 m, 20 s after the first hit$/.test(killed) && !/killed/.test(out + back), killed);
  const burns = (await page.locator('[data-testid="damage-burns"]').textContent().catch(() => '')) ?? '';
  report('fires', /Fire \(Engine\)8 s/.test(burns), burns);
  // The list, and a click on its first line jumps there.
  await page.locator('.dmg-section summary', { hasText: 'Every event' }).click();
  await page.waitForTimeout(300);
  const lines = await page.locator('.dmg-section', { hasText: 'Every event' }).locator('.dmg-line').allTextContents();
  report('list', lines.length === 6 && lines.some((l) => /Works again: Engine/.test(l)) && lines.some((l) => /Fire.*until 0:18/.test(l)) && lines.some((l) => /Destroyed/.test(l)), `${lines.length} lines: ${lines.slice(0, 5).join(' | ').slice(0, 300)}`);
  await page.locator('.dmg-section', { hasText: 'Every event' }).locator('.dmg-line').first().click();
  await page.waitForTimeout(300);
  const ph = await page.evaluate(() => globalThis.__3dheat_engine.live.playhead);
  report('jump', Math.abs(ph - 10) < 0.6, `playhead after the click: ${ph.toFixed(2)} s`);
  if (SHOT) await win.screenshot({ path: SHOT });
  // Dealt: the blue tank's damage done.
  await page.evaluate(() => globalThis.__3dheat_replay.setState({ selected: 'blue tank' }));
  await page.locator('.unit-card .uc-dmg').click();
  await page.waitForTimeout(300);
  if (!(await page.locator('.dmg-window').count())) await page.locator('.unit-card .uc-dmg').click();
  await page.locator('.dmg-tools .seg button', { hasText: 'Dealt' }).click();
  await page.waitForTimeout(400);
  const dealt = (await page.locator('.dmg-window').textContent()) ?? '';
  report('dealt', dealt.includes('3 hits') && dealt.includes('1 fire') && dealt.includes('By target') && dealt.includes('red tank'), dealt.slice(0, 160));
  report('no errors', errors.length === 0, errors.length ? errors.slice(0, 3).join(' | ') : 'none');
} finally {
  await browser.close();
}
const failed = results.filter((r) => !r).length;
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
