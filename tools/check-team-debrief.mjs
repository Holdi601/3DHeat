#!/usr/bin/env node
/**
 * The team debrief on a real page (src/teamwork, src/ui/teamwork), a made-up house and a made-up squad: two people
 * through one door, both to the left, somebody standing on the right, a shot at a man who had given up. The list
 * says so, a click goes there with its marks, the eyes' view follows the person, the arrows know the moments, and
 * measuring holds no frame. With a recording and level of one's own it only takes pictures and times.
 *
 *   npx vite --port 5341 --strictPort --host 127.0.0.1
 *   node tools/check-team-debrief.mjs http://127.0.0.1:5341/ [--gpu] [--lang de] [--data <file> --level <glb>]
 *
 * Pictures go to the folder in HEAT3D_SHOTS.
 */
import { mkdirSync, readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { cpus } from 'node:os';
import { chromium } from './browser-guard.mjs';

const url = process.argv[2];
if (!url || url.startsWith('--')) {
  console.log('usage: node tools/check-team-debrief.mjs <dev server address> [--gpu] [--lang de] [--data <file> --level <glb>]');
  process.exit(2);
}
const has = (f) => process.argv.includes(f);
const arg = (f, or) => (has(f) ? process.argv[process.argv.indexOf(f) + 1] : or);
const lang = arg('--lang', 'en');
const own = arg('--data', null);
const dir = process.env.HEAT3D_SHOTS;
if (dir) mkdirSync(dir, { recursive: true });
let failed = 0;
const check = (name, ok, detail = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` - ${detail}` : ''}`);
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** Boxes [x0, y0, z0, x1, y1, z1] by part as one glTF binary. */
function glb(parts) {
  const bins = [];
  let at = 0;
  const json = { asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [] }], nodes: [], meshes: [], accessors: [], bufferViews: [], buffers: [] };
  const put = (a) => {
    bins.push(Buffer.from(a.buffer));
    json.bufferViews.push({ buffer: 0, byteOffset: at, byteLength: a.byteLength });
    at += a.byteLength;
    return json.bufferViews.length - 1;
  };
  Object.entries(parts).forEach(([name, boxes], n) => {
    const pos = [];
    const idx = [];
    for (const [x0, y0, z0, x1, y1, z1] of boxes) {
      const v = [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]];
      for (const f of [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [3, 7, 6, 2], [0, 4, 7, 3], [1, 2, 6, 5]]) {
        const o = pos.length / 3;
        for (const c of f) pos.push(...v[c]);
        idx.push(o, o + 1, o + 2, o, o + 2, o + 3);
      }
    }
    const k = (i, f) => f(...pos.filter((_, q) => q % 3 === i));
    json.accessors.push({ bufferView: put(new Float32Array(pos)), componentType: 5126, count: pos.length / 3, type: 'VEC3', min: [0, 1, 2].map((i) => k(i, Math.min)), max: [0, 1, 2].map((i) => k(i, Math.max)) });
    json.accessors.push({ bufferView: put(new Uint32Array(idx)), componentType: 5125, count: idx.length, type: 'SCALAR' });
    json.meshes.push({ name, primitives: [{ attributes: { POSITION: n * 2 }, indices: n * 2 + 1 }] });
    json.nodes.push({ name, mesh: n });
    json.scenes[0].nodes.push(n);
  });
  const bin = Buffer.concat(bins);
  json.buffers.push({ byteLength: bin.length });
  let text = Buffer.from(JSON.stringify(json));
  text = Buffer.concat([text, Buffer.alloc((4 - (text.length % 4)) % 4, 0x20)]);
  const u32 = (...v) => Buffer.from(Uint32Array.from(v).buffer);
  return Buffer.concat([u32(0x46546c67, 2, 28 + text.length + bin.length, text.length, 0x4e4f534a), text, u32(bin.length, 0x004e4942), bin]);
}
const LEVEL = own
  ? readFileSync(arg('--level'))
  : glb({
      Ground: [[-20, -0.3, -20, 20, 0, 20]],
      House_Walls: [[-4.2, 0, -6.2, -4, 2.8, 6.2], [4, 0, -6.2, 4.2, 2.8, 6.2], [-4, 0, -6.2, 4, 2.8, -6], [-4, 0, 6, 4, 2.8, 6.2], [-4, 0, -0.1, -0.5, 2.8, 0.1], [0.5, 0, -0.1, 4, 2.8, 0.1], [-0.5, 2.1, -0.1, 0.5, 2.8, 0.1]],
      House_Roof: [[-4.2, 2.8, -6.2, 4.2, 3, 6.2]],
    });

/** The made-up mission, ten rows a second; the table is z up, so the level's z is its y. */
function table() {
  const rows = [];
  const say = (t, who, kind, x, y, look, gaveUp, event = 'position', target = '') => {
    rows.push([t.toFixed(2), x.toFixed(3), y.toFixed(3), '0', look.toFixed(2), Math.sin(t).toFixed(2), who, kind, gaveUp, event, target]);
  };
  const at = (keys, t) => {
    let i = 0;
    while (i + 2 < keys.length && keys[i + 1][0] <= t) i++;
    const [a, b] = [keys[i], keys[i + 1]];
    const f = Math.min(1, Math.max(0, (t - a[0]) / (b[0] - a[0])));
    return [a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f, t >= b[0] ? b[3] : a[3]];
  };
  const way = (t0, x0, to) => [[0, x0, 4, 0], [t0 - 1.5, 0, 2, 0], [t0, 0, 0, -60], [t0 + 0.6, 0, -1, -60], [t0 + 2, ...to, -60], [30, ...to, 0], [60, ...to, 0]];
  const [ann, ben] = [way(10, 0, [-3, -2]), way(11, 0.6, [-2.4, -3])];
  // Columns with one value in the first rows are not offered as such: a word more at the start.
  for (const w of ['Ann', 'Ben']) say(0, w, 'officer', w === 'Ann' ? 0 : 0.6, 4, 0, 0, 'spawn');
  for (let i = 0; i <= 600; i++) {
    const t = i / 10;
    say(t, 'Ann', 'officer', ...at(ann, t), 0);
    say(t, 'Ben', 'officer', ...at(ben, t), 0);
    say(t, 'Gus', 'suspect', 3.4, -1, -90, 0);
    say(t, 'Hal', 'suspect', -3, -5, 180, t > 30 ? 1 : 0);
  }
  say(40, 'Ann', 'officer', -3, -2, 0, 0, 'shot');
  say(40, 'Hal', 'suspect', -3, -5, 180, 1, 'hit', 'Ann');
  rows.sort((a, b) => a[0] - b[0]);
  return `time,x,y,z,yaw,pitch,player,kind,surrendered,event,target\n${rows.map((r) => r.join(',')).join('\n')}\n`;
}

/** Idle and whole time of all processor cores so far: a long frame on a full PC says little about the page. */
const cpu = () => cpus().reduce(([i, a], c) => [i + c.times.idle, a + Object.values(c.times).reduce((x, y) => x + y)], [0, 0]);
const errors = [];
let page = null;
const browser = await chromium.launch({
  headless: true,
  args: ['--renderer-process-limit=2', '--num-raster-threads=2', '--host-resolver-rules=MAP *.workers.dev ~NOTFOUND', ...(has('--gpu') ? ['--use-angle=d3d11', '--ignore-gpu-blocklist'] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'])],
});
try {
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 900 }, locale: lang });
  await ctx.addInitScript((l) => localStorage.setItem('heat3d.language', l), lang);
  const p = (page = await ctx.newPage());
  p.on('pageerror', (e) => errors.push(e.message));
  p.on('console', (m) => /team debrief/.test(m.text()) && errors.push(m.text()));
  /** Every picture at both widths, the wide one last. */
  const shot = async (n) => {
    if (!dir) return;
    for (const [w, h] of own ? [[1600, 900]] : [[1366, 768], [1600, 900]]) {
      await p.setViewportSize({ width: w, height: h });
      await wait(1200);
      await p.screenshot({ path: `${dir}/team-${own ? 'own' : 'made'}-${lang}-${n}-${w}.png` });
    }
  };
  await p.goto(`${url}?layout=docks`, { waitUntil: 'load', timeout: 180_000 });
  await p.waitForFunction(() => !!window.__3dheat_engine && !!window.__3dheat, null, { timeout: 180_000 });
  await p.click('[data-testid="crash-first"] button, .crash-notice button', { timeout: 2000 }).catch(() => undefined);
  const [chooser] = await Promise.all([
    p.waitForEvent('filechooser', { timeout: 20_000 }),
    p.evaluate(() => {
      delete window.showOpenFilePicker;
      delete window.showDirectoryPicker;
      return window.__3dheat.modules['ui/shell/openCommands']().then((m) => void m.runOpen(null, 'files'));
    }),
  ]);
  await chooser.setFiles(own ? own : [{ name: 'mission.csv', mimeType: 'text/csv', buffer: Buffer.from(table()) }]);
  await p.waitForSelector('[data-testid="load-card-go"]:not([disabled])', { timeout: 120_000 }).then((el) => el.click());
  await p.waitForFunction(() => !!window.__3dheat.useStore.getState().dataset, null, { timeout: 180_000 });
  // The level as a file of the page's own, so a big one crosses in no message.
  await p.evaluate(() => document.body.appendChild(Object.assign(document.createElement('input'), { type: 'file', id: 'tw-level', hidden: true })));
  await p.setInputFiles('#tw-level', own ? arg('--level') : { name: 'house.glb', mimeType: 'model/gltf-binary', buffer: LEVEL });
  await p.evaluate(async () => {
    const file = document.getElementById('tw-level').files[0];
    const m = await (await window.__3dheat.modules['data/modelLoader']()).modelLoader.load(file, 4_000_000);
    window.__3dheat.useStore.getState().setLevel({ ...m, kind: 'model', name: 'house', opacity: 1, desaturate: 0.85, brightness: 0.9, wireframe: false });
    (await window.__3dheat.modules['state/raceStore']()).useRaceStore.getState().setTab('match');
    window.__3dheat.useStore.getState().setMode('team');
  });
  await wait(2500);
  // The page "Analyse" of the Match tab, and the section open.
  await p.click('[data-testid="page-analyse"]', { timeout: 10_000 }).catch(() => console.log('     no page button found'));
  await p.waitForSelector('[data-section="teamwork.title"]', { timeout: 20_000 });
  if (!(await p.locator('[data-testid="teamwork"]').count())) await p.click('[data-section="teamwork.title"] > header');
  await p.waitForSelector('[data-testid="teamwork-run"]', { timeout: 20_000 });
  await shot('before');

  // Frames at rest, then while it measures: a long one the page has anyway is not the debrief's.
  const frames = () => p.evaluate(() => {
    const f = (window.__tw = { ms: [], last: performance.now(), on: true });
    const step = (n) => (f.ms.push(n - f.last), (f.last = n), f.on && requestAnimationFrame(step));
    requestAnimationFrame((n) => ((f.last = n), requestAnimationFrame(step)));
  });
  const read = () => p.evaluate(() => ((window.__tw.on = false), window.__tw.ms.sort((a, b) => a - b)));
  // With HEAT3D_TRACE a trace for the developer tools: who held a frame, the collector included. Started before the
  // frames at rest: starting it takes up to a second itself.
  const trace = own ? process.env.HEAT3D_TRACE : null;
  if (trace) await browser.startTracing(p, { path: trace, categories: ['devtools.timeline', 'v8.execute', 'disabled-by-default-v8.gc', 'disabled-by-default-v8.cpu_profiler', 'blink.user_timing'] });
  await frames();
  await wait(own ? 8000 : 2000);
  const rest = await read();
  console.log(`     at rest ${rest.length} frames, p99 ${rest[Math.floor(rest.length * 0.99)]?.toFixed(1)} ms, longest ${rest[rest.length - 1]?.toFixed(1)} ms`);
  await frames();
  // Which script held a long frame, and how far the debrief was then.
  await p.evaluate(async () => {
    const w = (window.__loaf = { t0: performance.now(), said: [], at: [] });
    if (window.__heat3dSlices) window.__heat3dSlices.long.length = 0;
    const m = await window.__3dheat.modules['teamwork/client']?.();
    m?.useTeamwork.subscribe((s) => w.at.push([performance.now() - w.t0, s.state, s.progress]));
    new PerformanceObserver((l) => {
      // Where it went: until drawing began, drawing's own scripts, style and layout to the end.
      for (const e of l.getEntries()) w.said.push({ at: e.startTime - w.t0, ms: e.duration, blocked: e.blockingDuration, parts: [e.renderStart && e.renderStart - e.startTime, e.renderStart && e.styleAndLayoutStart - e.renderStart, e.styleAndLayoutStart && e.startTime + e.duration - e.styleAndLayoutStart], scripts: e.scripts.map((s) => `${s.sourceFunctionName || s.invoker} ${s.sourceURL.split('/').pop().split('?')[0]} ${s.duration.toFixed(0)}`) });
    }).observe({ type: 'long-animation-frame' });
  });
  const t0 = Date.now();
  const cpu0 = cpu();
  await p.click('[data-testid="teamwork-run"]');
  await p.waitForSelector('.tw-list', { timeout: 300_000 });
  const f = await read();
  const took = (Date.now() - t0) / 1000;
  const [idle, all] = cpu().map((v, i) => v - cpu0[i]);
  if (trace) await browser.stopTracing();
  const worst = f[f.length - 1] ?? 0;
  console.log(`     measured in ${took.toFixed(1)} s, ${f.length} frames, median ${f[f.length >> 1]?.toFixed(1)} ms, p99 ${f[Math.floor(f.length * 0.99)]?.toFixed(1)} ms, longest ${worst.toFixed(1)} ms; the whole PC ${Math.round(100 * (1 - idle / all))} % busy`);
  if (worst > 50)
    for (const line of await p.evaluate(() => {
      const { said, at } = window.__loaf;
      const phase = (t) => at.filter((x) => x[0] <= t).pop();
      return [
        ...said.sort((a, b) => b.ms - a.ms).slice(0, 8).map((x) => `${x.ms.toFixed(0)} ms at ${x.at.toFixed(0)} (${phase(x.at)?.slice(1).join(' ') ?? 'before'}): ${x.scripts.join(', ') || 'no script'}; before drawing ${x.parts[0].toFixed(0)}, drawing ${x.parts[1].toFixed(0)}, layout ${x.parts[2].toFixed(0)}, blocked ${x.blocked.toFixed(0)}`),
        ...(window.__heat3dSlices?.long ?? []).map((x) => `step ${x.ms.toFixed(0)} ms: ${x.at.replace(/https?:\/\/[^/]+\//g, '').slice(0, 200)}`),
        `phases ${at.filter((x, i) => !i || x[1] !== at[i - 1][1] || x[2] < 0.12).map((x) => `${x[0].toFixed(0)}:${x[1]} ${x[2].toFixed(2)}`).join(' ')}`,
      ];
    }))
      console.log(`     ${line}`);
  if (has('--gpu')) check('measuring holds no frame', worst < 100, `${worst.toFixed(0)} ms`);
  await shot('list');

  const picked = () =>
    p.evaluate(async () => {
      const s = window.__3dheat.useStore.getState();
      const l = (await window.__3dheat.modules['teamwork/lines']()).useTeamLines.getState();
      const r = (await window.__3dheat.modules['state/replayStore']()).useReplayStore.getState();
      return { head: s.timeline.playhead, lines: l.lines?.count ?? 0, tags: l.tags.map((x) => x.text), cut: window.__3dheat_engine.subjectCut, follow: r.follow, mode: r.followMode, words: [...document.querySelectorAll('.mv-label')].filter((x) => x.style.display !== 'none').map((x) => x.textContent) };
    });
  /** The eyes' camera: metres over the floor under it, and its near plane. */
  const eyes = () =>
    p.evaluate(() => {
      const e = window.__3dheat_engine;
      const c = e.camera.position;
      const k = 1 / (window.__3dheat.useStore.getState().dataset.metresPerUnit || 1);
      const hit = e.inspector.firstSolid(c.x, c.y, c.z, c.x, c.y - 4 * k, c.z);
      return { up: hit === null ? null : hit * 4, near: e.viewNear / k };
    });
  const eyesRight = async (what) => {
    // The floor is known once the level's index is built, in idle time after the first question.
    let v = await eyes();
    for (let i = 0; i < 240 && v.up === null; i++) {
      await wait(500);
      v = await eyes();
    }
    await wait(300);
    v = await eyes();
    check(`${what}: the eyes at 1.4 to 1.8 m over the floor, no wall of the room clipped away`, v.up !== null && v.up > 1.4 && v.up < 1.8 && v.near < 0.35, `${v.up?.toFixed(2)} m up, near ${v.near.toFixed(3)} m`);
  };
  if (own) {
    for (const k of ['room', 'openDoor', 'unseen', 'held', 'openAngle', 'entryGap', 'firstShot', 'trade']) {
      const b = p.locator(`[data-testid="teamwork-${k}"]`).first();
      if (!(await b.count()) || !(await b.isVisible())) continue;
      await b.click();
      await shot(k);
      if (!(await p.locator('[data-testid="teamwork-eyes"]').count())) continue;
      await p.click('[data-testid="teamwork-eyes"]');
      await eyesRight(k);
      await shot(`${k}-eyes`);
    }
  } else {
    const text = await p.locator('[data-testid="teamwork"]').innerText();
    if (lang === 'en') {
      check('says that nobody looked right and who stood there', /nobody looked to the right/.test(text) && /Gus was standing there/.test(text));
      check('says that both went left', /Ann and Ben both went left/.test(text));
      check('says that a man who had given up was hit', /Ann hit Hal, who had surrendered/.test(text));
    }
    await p.click('[data-testid="teamwork-openAngle"]');
    await wait(1200);
    let s = await picked();
    check('a click lands two seconds before the moment', Math.abs(s.head - 8) < 0.3, `${s.head}`);
    check('its marks are drawn, the numbers as words', s.lines > 50 && ['1', '2'].every((x) => s.tags.includes(x)), `${s.lines} lines, ${s.tags}`);
    if (lang === 'en') check('the door and the room are named in the picture', s.words.some((x) => /^(door|opening) 1$/.test(x)) && s.words.some((x) => /^Room \d$/.test(x)), s.words.join());
    check('the numbers stand over the picture', s.words.includes('1') && s.words.includes('2'), s.words.join());
    check('the roof is cut off', s.cut > 1.5 && s.cut < 2.8, `${s.cut}`);
    await shot('angle');
    await p.click('[data-testid="teamwork-eyes"]');
    await wait(1200);
    s = await picked();
    check('through their eyes: followed in first person, the level whole', s.follow !== null && s.mode === 'cockpit' && s.cut === null);
    await eyesRight('made-up house');
    await shot('eyes');
    await p.click('[data-testid="jump-kind"]');
    check('the arrows know the moments', (await p.locator('[data-testid="jump-team"]').count()) === 1);
    await p.click('[data-testid="jump-team"]').catch(() => undefined);
    await shot('timeline');
    await p.keyboard.press('Escape');
    await p.click('[data-usage="teamwork:clear"]');
    s = await picked();
    check('the marks go away', s.lines === 0 && s.tags.length === 0);

    // Room by room, and who looks where on the floor.
    const painted = () =>
      p.evaluate(async () => {
        const m = await window.__3dheat.modules['teamwork/floorNow']();
        const s = window.__3dheat.useStore.getState();
        const g = m.withTeamFloor(null, s.timeline.playhead, s.team.session);
        let amber = 0;
        for (let i = 0; g && i < g.count; i++) if (g.data[i * 7 + 3] === 1 && Math.abs(g.data[i * 7 + 4] - 0.62) < 1e-3) amber++;
        return { count: g?.count ?? 0, amber };
      });
    const rooms = p.locator('[data-testid="teamwork-room"]');
    check('the room they went into is in the list, the hall they began in is not', (await rooms.count()) === 1, `${await rooms.count()}`);
    if (lang === 'en') check('it says who followed whom', /Ann went in first, then Ben \(1\.0 s later\)\. (Only \d+ % of the floor|Looked over after)/.test(await rooms.first().innerText()), await rooms.first().innerText());
    await rooms.first().click();
    await wait(1200);
    s = await picked();
    check('a click on the room goes there', Math.abs(s.head - 8) < 0.4 && s.cut > 1.5 && s.lines > 0, `${s.head}`);
    await p.evaluate(() => window.__3dheat.useStore.getState().seek(12.5));
    await wait(800);
    const on = await painted();
    check('the floor shows both views and what nobody looked at', on.count > 200 && on.amber > 6, JSON.stringify(on));
    await shot('room');
    await p.locator('[data-testid="teamwork-floor"] input').uncheck();
    check('the switch takes the paint off', (await painted()).count === 0);
    await shot('room-plain');
    await p.locator('[data-testid="teamwork-floor"] input').check();
    if (has('--gpu')) {
      // In turns without and with the paint: on a full PC frames drop either way, and that says nothing about the paint.
      const play = (on) => p.evaluate(async (on) => {
        const box = document.querySelector('[data-testid="teamwork-floor"] input');
        if (box.checked !== on) box.click();
        window.__3dheat.useStore.getState().seek(9);
        await new Promise((done) => setTimeout(done, 300));
        window.__3dheat.useStore.getState().setPlaying(true);
        const l = [];
        await new Promise((done) => {
          let last = performance.now();
          const end = last + 4000;
          const step = (n) => (l.push(n - last), (last = n), n < end ? requestAnimationFrame(step) : done());
          requestAnimationFrame(step);
        });
        window.__3dheat.useStore.getState().setPlaying(false);
        return l.slice(5);
      }, on);
      const all = { off: [], on: [] };
      const c0 = cpu();
      for (let k = 0; k < 3; k++) for (const how of ['off', 'on']) all[how].push(...(await play(how === 'on')));
      const [idle, whole] = cpu().map((v, i) => v - c0[i]);
      const say = (l) => (l.sort((a, b) => a - b), `median ${l[l.length >> 1].toFixed(1)}, p99 ${l[Math.floor(l.length * 0.99)].toFixed(1)}, longest ${l[l.length - 1].toFixed(1)} ms, over 20 ms ${l.filter((x) => x > 20).length} of ${l.length}`);
      console.log(`     without the paint: ${say(all.off)}`);
      console.log(`     with the paint:    ${say(all.on)}; the whole PC ${Math.round(100 * (1 - idle / whole))} % busy`);
      const p99 = (l) => l[Math.floor(l.length * 0.99)];
      if (p99(all.off) >= 25) console.log('     not judged: frames drop without the paint too');
      else check('playing with the paint on drops no frame', p99(all.on) < 25, `p99 ${p99(all.on).toFixed(1)} ms, without ${p99(all.off).toFixed(1)} ms`);
    }
  }
  check('no error on the page', errors.length === 0, errors.slice(0, 3).join(' | '));
} catch (e) {
  failed++;
  console.log(`FAIL it stopped: ${String(e.message ?? e).slice(0, 600)}`);
  if (errors.length) console.log(`     page errors: ${errors.slice(0, 3).join(' | ')}`);
  if (page && dir) await page.screenshot({ path: `${dir}/team-stopped-${own ? 'own' : 'made'}-${lang}.png` }).catch(() => undefined);
} finally {
  await browser.close();
}
process.exit(failed ? 1 : 0);
