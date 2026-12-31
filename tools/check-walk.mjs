/**
 * How people move in the review of one match, on a real recording (kept local): finds moments of each way of moving
 * in the recording itself (standing, walking, running, sprinting, sideways, backwards, crouch-walking, crawling,
 * turning on the spot, in the air, climbing, reloading, firing, throwing, slashing, dying, and each state of the weapon), and saves a strip of
 * six pictures of each, the camera still and beside the person. Beside the pictures it measures on the figures as
 * drawn: how many of them change their pose while they move.
 *
 * It starts only with 25 GB of memory free and ends its browser above 10 GB (WALK_NEED_FREE_GB, WALK_BROWSER_LIMIT_GB).
 * `--commit`: fails unless the page is the checkout this script lies in (the server must be this checkout's own).
 *
 *   node tools/check-walk.mjs --data=<recording> --out=<folder> [--level=<game>/<name>] [--url=...] [--webgl] [--only=walk,run]
 *
 * Fails (exit 1) when a person who moves is drawn in one unchanging pose, when a movement the recording has is not
 * drawn, and when the person shown is a box or a simple figure standing in for their model.
 */

import { chromium } from 'playwright';
import { execFile } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { freemem } from 'node:os';
import { join, resolve } from 'node:path';

const argv = process.argv.slice(2);
const opt = (name) => argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? null;
const DATA = opt('data');
const OUT = opt('out');
if (!DATA || !OUT) {
  console.log('give --data=<a recording> and --out=<a folder>');
  process.exit(2);
}
mkdirSync(OUT, { recursive: true });
const NEED_FREE_GB = Number(process.env.WALK_NEED_FREE_GB ?? 25);
const LIMIT_GB = Number(process.env.WALK_BROWSER_LIMIT_GB ?? 10);
if (freemem() < NEED_FREE_GB * 2 ** 30) {
  console.log(`not run: ${(freemem() / 2 ** 30).toFixed(1)} GB of memory free, ${NEED_FREE_GB} GB needed (WALK_NEED_FREE_GB)`);
  process.exit(2);
}
const MARK = `--check-walk-${process.pid}`;
const base = opt('url') ?? 'http://127.0.0.1:5273/';
const body = readFileSync(DATA);
const name = DATA.split(/[\\/]/).pop().replace(/[^\w.-]/g, '_');
if (argv.includes('--commit')) {
  // A file only this checkout has, asked of the server: another agent's build answers without it.
  const file = join(resolve(import.meta.dirname), `${MARK.slice(2)}.txt`);
  writeFileSync(file, MARK);
  const got = await fetch(`${base}tools/${MARK.slice(2)}.txt`).then((r) => r.text(), () => '');
  rmSync(file, { force: true });
  if (got !== MARK) {
    console.log(`FAIL: ${base} does not serve this checkout`);
    process.exit(1);
  }
}
const browser = await chromium.launch({
  channel: 'msedge',
  headless: true,
  args: ['--enable-unsafe-webgpu', '--renderer-process-limit=2', '--num-raster-threads=2', '--host-resolver-rules=MAP *.workers.dev ~NOTFOUND', MARK],
});
let failed = 0;
let mostGb = 0;
const watchdog = setInterval(() => {
  if (process.platform !== 'win32') return;
  // The browser and its children (page, graphics), which do not carry its command line's mark.
  const ps = `$p = Get-CimInstance Win32_Process; $r = @($p | Where-Object { $_.CommandLine -like '*${MARK}*' -and $_.Name -notlike 'powershell*' } | ForEach-Object ProcessId); ($p | Where-Object { $r -contains $_.ProcessId -or $r -contains $_.ParentProcessId } | Measure-Object -Property PrivatePageCount -Sum).Sum`;
  execFile('powershell.exe', ['-NoProfile', '-Command', ps], { windowsHide: true }, (_e, out) => {
    const gb = (Number(String(out).trim()) || 0) / 2 ** 30;
    mostGb = Math.max(mostGb, gb);
    if (gb <= LIMIT_GB) return;
    console.log(`FAIL: the browser holds ${gb.toFixed(1)} GB (limit ${LIMIT_GB} GB): ended`);
    process.exitCode = 1;
    void browser.close().finally(() => process.exit(1));
  });
}, 5000);
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
  page.on('pageerror', (e) => console.log('  pageerror:', e.message));
  await page.routeWebSocket(/./, () => {});
  await page.route(`**/__walk/${name}`, (r) => r.fulfill({ body, contentType: 'application/octet-stream' }));
  await page.goto(base + (argv.includes('--webgl') ? '?backend=webgl2' : ''), { waitUntil: 'domcontentloaded', timeout: 180_000 });
  await page.waitForFunction(() => Boolean(globalThis.__3dheat_engine && globalThis.__3dheat), null, { timeout: 180_000 });
  await page.waitForTimeout(1500);
  const found = await page.evaluate(
    async ([file, level, only]) => {
      const h = globalThis.__3dheat;
      const e = globalThis.__3dheat_engine;
      const raf = () => new Promise((r) => requestAnimationFrame(r));
      await h.loadUrls([`/__walk/${file}`]);
      const st = h.useStore;
      st.getState().setMode('team');
      st.getState().patchTeam({ figures: true, trailSeconds: 0 });
      st.getState().patchTimeline({ mode: 'play', window: 'cumulative', playing: false, speed: 1 });
      if (level) {
        const al = await import('/src/ui/panels/autoLevel.tsx');
        const [game, map] = level.split('/');
        const it = (await al.catalogItems()).find((i) => i.game === game && i.name === map);
        if (it) await al.loadCatalogLevel(it, true);
      }
      for (let i = 0; i < 300; i++) await raf();
      const d = st.getState().dataset;
      const { postureColumns, trackSteps, personNow } = await import('/src/figures/personMotion.ts');
      const { personRowsSteps } = await import('/src/data/flight.ts');
      const { actionsOf, weaponCodes } = await import('/src/figures/personActions.ts');
      const { unitsPerMetreOf } = await import('/src/data/worldUnits.ts');
      const end = (g) => {
        for (;;) {
          const r = g.next();
          if (r.done) return r.value;
        }
      };
      const fr = e.figureReplay;
      const idx = end(personRowsSteps(d));
      // Only a person's own places: a shot's row has the muzzle's, which is no step.
      const { positionRows } = await import('/src/figures/motion.ts');
      const places = positionRows(d);
      const theirs = (r) => !places.own || places.own[places.ids(r)] === 1;
      const cols = postureColumns(d);
      const acts = actionsOf(d);
      const wcol = weaponCodes(d.attrs.find((a) => /^weapon_?(state|pose)$/i.test(a.name)));
      const now = personNow();
      const best = {};
      const ev = d.attrs.find((a) => /^events?$/i.test(a.name.trim()) && a.categories);
      const died = new Map();
      if (ev) {
        const dead = new Set(ev.categories.flatMap((c, i) => (/^(death|died|dead)$/i.test(c.trim()) ? [i] : [])));
        for (let r = 0; r < d.count; r++) if (dead.has(ev.data[r])) died.set(d.personId[r], Math.min(d.time[r], died.get(d.personId[r]) ?? Infinity));
      }
      const offer = (kind, score, p, t) => {
        if (only && !only.includes(kind)) return;
        // The best moment of each of a few people: one may be out of sight then.
        const l = (best[kind] ??= []);
        const own = l.find((x) => x.p === p);
        if (own) {
          if (score > own.score) Object.assign(own, { score, t });
        } else l.push({ score, p, t });
        l.sort((a, b) => b.score - a.score);
        l.length = Math.min(l.length, 5);
      };
      const { deadAt, deathsSoon } = await import('/src/data/deaths.ts');
      let deaths = null;
      for (let i = 0; i < 600 && !(deaths = deathsSoon(d)); i++) await raf();
      const people = [];
      for (let p = 0; p + 1 < idx.start.length && people.length < 200; p++) {
        const [a, b] = [idx.start[p], idx.start[p + 1]];
        if (b - a < 20) continue;
        const kind = fr.kindOf(d, idx.rows[a]);
        const t = fr.templateOf(kind);
        const rows = [];
        for (let k = a; k < b; k++) {
          const r = idx.rows[k];
          if (theirs(r) && Number.isFinite(d.px[r]) && (!rows.length || d.time[r] - d.time[rows[rows.length - 1]] > 1e-3)) rows.push(r);
        }
        // Nor who never looks anywhere: doors and things on the ground.
        if (rows.length < 20 || (d.yaw && !rows.some((r) => Number.isFinite(d.yaw[r])))) continue;
        // Grenades, gadgets, drones and shells have tracks too.
        if (!t && fr.closeQuarters(d)) continue;
        if (t && !t.person && !t.rig && t.domain !== 'person') continue;
        people.push({ p, kind, person: !!t?.person || /person/.test(JSON.stringify(t?.domain ?? '')) });
        const tr = end(trackSteps(d, cols, { rows, from: 0, to: rows.length }, 0.9, p));
        const t0 = d.time[rows[0]];
        // A recording may have a place a second only (Arma 3): out of sight is where one is missing.
        const steps = rows.slice(1).map((r, i) => d.time[r] - d.time[rows[i]]).sort((a, b) => a - b);
        const apart = Math.max(0.3, 1.5 * steps[steps.length >> 1]);
        const t1 = d.time[rows[rows.length - 1]];
        const yawAt = (s) => {
          let lo = 0;
          let hi = rows.length - 1;
          while (lo < hi) {
            const m = (lo + hi + 1) >> 1;
            if (d.time[rows[m]] <= s) lo = m;
            else hi = m - 1;
          }
          return [d.yaw?.[rows[lo]] ?? NaN, rows[lo]];
        };
        for (let s = t0 + 0.6; s < t1 - 0.6; s += 0.25) {
          // The dead move no more.
          if (deaths?.any && (deadAt(deaths, p, s) || deadAt(deaths, p, s + 0.6))) continue;
          const v = [-0.4, 0, 0.4].map((o) => ({ ...tr.at(s + o, NaN, NaN, now) }));
          const lo = Math.min(...v.map((x) => x.speed));
          const hi = Math.max(...v.map((x) => x.speed));
          const m = v[1];
          const back = tr.phaseAt(s + 0.1, NaN, NaN) < tr.phaseAt(s - 0.1, NaN, NaN);
          const even = 1 - (hi - lo) / Math.max(0.5, hi);
          const [y, row] = yawAt(s);
          // Between two rounds, or where they are out of sight, there is nothing to see.
          if ([-0.5, -0.25, 0, 0.25, 0.5].some((o) => s + o - d.time[yawAt(s + o)[1]] > apart)) continue;
          const turn = Math.abs(((yawAt(s + 0.4)[0] - yawAt(s - 0.4)[0] + 3 * Math.PI) % (2 * Math.PI)) - Math.PI);
          const up = m.level < 0.2;
          const fwd = Math.abs(m.legs) < 0.4 && !back;
          if (up && hi < 0.05 && turn < 0.05) offer('stand', 1, p, s);
          if (up && fwd && lo > 0.8 && hi < 2.3) offer('walk', even, p, s);
          if (up && fwd && lo > 2.8 && hi < 5) offer('run', even, p, s);
          if (up && fwd && lo > 5.2) offer('sprint', even, p, s);
          if (up && Math.min(...v.map((x) => Math.abs(x.legs))) > 1.2 && lo > 0.8) offer('sideways', even, p, s);
          if (up && back && Math.abs(m.legs) < 0.5 && lo > 0.8) offer('backwards', even, p, s);
          if (m.level > 0.7 && m.level < 1.2 && lo > 0.5) offer('crouch-walk', even, p, s);
          if (m.level > 0.9 && m.level < 1.1 && hi < 0.05) offer('crouch', 1, p, s);
          if (m.level > 1.9 && lo > 0.2) offer('crawl', even, p, s);
          if (hi < 0.1 && turn > 0.7 && turn < 2.5) offer('turn', turn, p, s);
          if (m.air > 0.9 && hi < 12 && !fr.climbCol?.[row]) offer('air', hi, p, s);
          if ([-0.3, 0, 0.3].every((o) => fr.climbCol?.[yawAt(s + o)[1]])) offer('climb', Math.abs(d.py[yawAt(s + 0.3)[1]] - d.py[yawAt(s - 0.3)[1]]), p, s);
          if (wcol && wcol[row] && up) offer(`weapon-${wcol[row]}`, lo > 0.5 ? 1 + even : 0, p, s);
          void y;
        }
        for (let k = acts.start[p]; k < acts.start[p + 1]; k++) {
          // What the hands do is seen best on one who stands.
          const kind = ['', 'fire', 'reload', 'use', '', '', '', '', 'throw', 'slash'][acts.code[k]] || 'act';
          offer(kind, 1 / (1 + tr.speedAt(acts.time[k])), p, acts.time[k] + (kind === 'reload' ? 0.9 : 0.35));
        }
      }
      for (const [p, t] of [...died].slice(0, 5)) offer('death', 1, p, t + 0.35);
      globalThis.__walk = { units: unitsPerMetreOf(d) };
      return { people: people.slice(0, 40), best, posture: cols && Object.keys(cols).filter((k) => cols[k]), attrs: d.attrs.map((a) => a.name), units: unitsPerMetreOf(d) };
    },
    [name, opt('level'), opt('only')?.split(',') ?? null],
  );
  console.log(`${name}: ${found.people.length} people, ${found.units} units a metre, posture ${found.posture ?? 'none'}`);
  console.log(`  figures: ${[...new Set(found.people.map((x) => x.kind))].slice(0, 12).join(', ')}`);
  for (const [kind, all] of Object.entries(found.best)) {
    let r = null;
    let m = all[0];
    for (m of all) {
    r = await page.evaluate(
      async ([p, t, moving]) => {
        const h = globalThis.__3dheat;
        const e = globalThis.__3dheat_engine;
        const st = h.useStore;
        const raf = () => new Promise((r) => requestAnimationFrame(r));
        const cv = Object.assign(document.createElement('canvas'), { width: 6 * 260, height: 400 });
        const cx = cv.getContext('2d');
        // Only their own round and match: laid over each other nobody is seen.
        const all = st.getState().dataset;
        const own = all.personId.indexOf(p);
        if (all.sessionId && own >= 0) st.getState().patchTeam({ session: all.sessionId[own] });
        st.getState().seek(t);
        let u = null;
        for (let i = 0; i < 200 && !u; i++) {
          await raf();
          u = e.liveTracks.find((x) => x.person === p);
        }
        if (!u) return null;
        const size = globalThis.__walk.units * (e.figureScale ?? 1);
        // Beside the person, a little in front.
        const cam = e.camera;
        const place = () => {
          cam.setOrientationDegrees((u.yaw * 180) / Math.PI + (moving ? 285 : 215), -6);
          const f = cam.forward(cam.position.clone());
          const k = 4.2 * size;
          cam.position.set(u.x - f.x * k, u.y + 0.95 * size - f.y * k, u.z - f.z * k);
          cam.moved = true;
        };
        place();
        // The models come from their files first.
        const { packModelsStatus } = await import('/src/figures/packModels.ts');
        for (let i = 0; i < 90; i++) await raf();
        const until = performance.now() + (globalThis.__walk.seen ? 10_000 : 60_000);
        const shown = () => e.figureReplay.placed.some((x) => x.row >= 0 && st.getState().dataset.personId[x.row] === p && x.shown && x.kind.includes('@model:'));
        // Asked for by the first frame that draws them: a moment's grace for a figure no pack has.
        const grace = performance.now() + 8000;
        while (performance.now() < until && (packModelsStatus().loading || (!shown() && performance.now() < grace))) await raf();
        globalThis.__walk.seen = true;
        const words = [];
        const drawn = new Set();
        const data = st.getState().dataset;
        for (let i = 0; i < 6; i++) {
          st.getState().seek(t - 0.35 + i * 0.14);
          for (let k = 0; k < 8; k++) await raf();
          u = e.liveTracks.find((x) => x.person === p) ?? u;
          place();
          for (let k = 0; k < 4; k++) await raf();
          const s = await e.captureFrame();
          const one = Object.assign(document.createElement('canvas'), { width: s.width, height: s.height });
          one.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(s.rgba), s.width, s.height), 0, 0);
          const w = (s.height * 260) / 400;
          cx.drawImage(one, (s.width - w) / 2, 0, w, s.height, i * 260, 0, 260, 400);
          // The figure's middle, coarse: what of it changes from picture to picture.
          const g = cx.getImageData(i * 260 + 60, 40, 140, 330).data;
          words.push(g);
          const as = e.figureReplay.placed.find((x) => x.row >= 0 && data.personId[x.row] === p);
          drawn.add(!as ? (e.liveTracks.some((x) => x.person === p) ? 'a box' : 'gone') : `${as.kind}${as.kind.includes('@model:') && !as.shown ? ' as a simple figure' : ''}`);
        }
        let changed = 0;
        for (let i = 1; i < 6; i++) for (let k = 0; k < words[0].length; k += 4) if ([0, 1, 2].some((c) => Math.abs(words[i][k + c] - words[i - 1][k + c]) > 24)) changed++;
        return { url: cv.toDataURL('image/jpeg', 0.9), changed: changed / (5 * 140 * 330), drawn: [...drawn], loading: packModelsStatus().loading };
      },
      [m.p, m.t, !/stand|turn|death|fire|reload|throw|slash/.test(kind)],
    );
    if (r) break;
    }
    if (!r) {
      failed++;
      console.log(`  ${kind}: none of ${all.map((x) => `${x.p} at ${x.t.toFixed(2)} s`).join(', ')} is drawn`);
      continue;
    }
    writeFileSync(`${OUT}/${kind}.jpg`, Buffer.from(r.url.split(',')[1], 'base64'));
    const still = /walk|run|sprint|side|back|crawl|climb/.test(kind) && r.changed < 0.004;
    const stand = r.drawn.some((x) => / simple |^a box/.test(x));
    if (still || stand) failed++;
    console.log(`  ${kind}: person ${m.p} (${r.drawn.join(' / ')}${r.loading ? `; ${r.loading} figures still loading` : ''}${stand ? ' - NOT THEIR MODEL' : ''}) at ${m.t.toFixed(2)} s, ${(100 * r.changed).toFixed(1)} % of the picture changes${still ? ' - NOT MOVING' : ''}`);
  }
  // Everybody in view, playing the same seconds, people moving and not in turn: what the movement costs a frame.
  // Left out (`--no-times`) where another check has the card at the same time.
  const frames = process.argv.includes('--no-times') ? null : await page.evaluate(async () => {
    const st = globalThis.__3dheat.useStore;
    const e = globalThis.__3dheat_engine;
    const { usePeopleMove } = await import('/src/ui/peopleMove.ts');
    const raf = () => new Promise((r) => requestAnimationFrame(r));
    const f = e.figureReplay;
    const build = f.build.bind(f);
    let spent = 0;
    f.build = (...a) => {
      const t = performance.now();
      const r = build(...a);
      spent += performance.now() - t;
      return r;
    };
    const from = st.getState().timeline.playhead ?? 0;
    const sum = { on: { dt: [], cpu: [] }, off: { dt: [], cpu: [] }, empty: { dt: [], cpu: [] } };
    const was = usePeopleMove.getState().on;
    let people = 0;
    for (const way of ['warm', 'on', 'off', 'empty', 'empty', 'off', 'on', 'on', 'empty', 'off']) {
      // What the items in their hands cost: the same with none.
      if (way === 'empty') f.itemBeside = () => '';
      else delete f.itemBeside;
      usePeopleMove.setState({ on: way !== 'off' });
      st.getState().seek(from);
      st.getState().patchTimeline({ playing: true, speed: 1 });
      for (let i = 0; i < 90; i++) await raf();
      let last = performance.now();
      spent = 0;
      for (let i = 0; i < 300; i++) {
        await raf();
        const now = performance.now();
        if (way !== 'warm') {
          sum[way].dt.push(now - last);
          sum[way].cpu.push(spent);
        }
        last = now;
        spent = 0;
      }
      people = Math.max(people, e.liveTracks.length);
      st.getState().patchTimeline({ playing: false });
    }
    usePeopleMove.setState({ on: was });
    delete f.build;
    delete f.itemBeside;
    const at = (l, q) => [...l].sort((a, b) => a - b)[Math.min(l.length - 1, Math.floor(l.length * q))];
    const told = (x) => ({ half: at(x.dt, 0.5), most: at(x.dt, 0.99), worst: at(x.dt, 1), late: x.dt.filter((v) => v > 20).length, cpu: at(x.cpu, 0.5), cpuMost: at(x.cpu, 0.99), n: x.dt.length });
    return { people, on: told(sum.on), off: told(sum.off), empty: told(sum.empty) };
  });
  console.log(`  figures' memory: ${JSON.stringify(await page.evaluate(async () => {
    const { modelLru } = await import('/src/figures/meshBudget.ts');
    return { MB: Math.round(modelLru.bytes / 1e6), room: Math.round(modelLru.budget() / 1e6), kept: modelLru.size, letGo: modelLru.evicted };
  }))}`);
  for (const way of frames ? ['on', 'off', 'empty'] : []) {
    const x = frames[way];
    console.log(`  playing, ${frames.people} people, ${way === 'empty' ? 'movement on, no items beside them' : `movement ${way}`}: half under ${x.half.toFixed(1)} ms, 99 % under ${x.most.toFixed(1)}, longest ${x.worst.toFixed(1)}, ${x.late} of ${x.n} over 20 ms; figures ${x.cpu.toFixed(2)} ms a frame, 99 % under ${x.cpuMost.toFixed(2)}`);
  }
  console.log(`  not in the recording: ${['stand', 'walk', 'run', 'sprint', 'sideways', 'backwards', 'crouch-walk', 'crawl', 'turn', 'air', 'climb', 'fire', 'reload', 'throw', 'slash', 'death'].filter((k) => !found.best[k]).join(', ') || 'nothing'}`);
} finally {
  clearInterval(watchdog);
  console.log(`  the browser's memory: ${mostGb.toFixed(1)} GB at most`);
  await browser.close();
}
console.log(failed ? `FAIL: ${failed}` : 'PASS');
process.exit(failed ? 1 : 0);
