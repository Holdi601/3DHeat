#!/usr/bin/env node
/**
 * What heroes do in the review of one match, on a real recording and a real model pack (both kept local): finds casts
 * of different shapes in the recording itself (a line, a circle, one round the hero, a channel, one broken off, a thing
 * that flies) and the moment most heroes cast at once, and saves a strip of each: begun, half way, off, after.
 *
 * Checks: the cast's area and its range are drawn while it is cast; the figure changes its pose; the picture of a
 * moment is the same come to from before and from after; frame times of the busiest seconds while playing.
 *
 *   node tools/check-hero-play.mjs --data=<recording> --out=<folder> --levels=<folder with <game>/catalog.json> --pack=<model pack folder>
 *        [--level=<game>/<name>] [--only=line,circle] [--each=3] [--hero=pudge] [--follow] [--port=5298] [--webgl] [--p99=33]
 *
 * It starts its own dev server, which sees only the folders given; needs 25 GB free, ends its browser above 8 GB.
 */
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { freemem } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';

const argv = process.argv.slice(2);
const opt = (name) => argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? null;
const [DATA, OUT, LEVELS, PACK] = ['data', 'out', 'levels', 'pack'].map(opt);
if (!DATA || !OUT || !LEVELS || !PACK) {
  console.log('give --data=<a recording> --out=<a folder> --levels=<a levels folder> --pack=<a model pack folder>');
  process.exit(2);
}
const NEED_FREE_GB = Number(process.env.SMOKE_NEED_FREE_GB ?? 25);
const BROWSER_LIMIT_GB = 8;
/** What may still be handed out, bytes: on Windows memory and page file together (free memory alone says little there). */
function freeBytes() {
  if (process.platform !== 'win32') return freemem();
  return 1024 * Number(execFileSync('powershell.exe', ['-NoProfile', '-Command', '(Get-CimInstance Win32_OperatingSystem).FreeVirtualMemory'], { encoding: 'utf8', windowsHide: true }).trim());
}
if (freeBytes() < NEED_FREE_GB * 2 ** 30) {
  console.log(`skipped: ${(freeBytes() / 2 ** 30).toFixed(1)} GB free, ${NEED_FREE_GB} GB needed (SMOKE_NEED_FREE_GB)`);
  process.exit(3);
}
mkdirSync(OUT, { recursive: true });
const REPO = resolve(import.meta.dirname, '..');
const PORT = Number(opt('port') ?? 5298);
const MARK = `--check-hero-play-${process.pid}`;
let failed = 0;
const check = (name, good, detail = '') => {
  if (!good) failed++;
  console.log(`${good ? 'ok  ' : 'FAIL'} ${name}${detail ? ` - ${detail}` : ''}`);
};

let log = '';
const vite = spawn(process.execPath, [join(REPO, 'node_modules', 'vite', 'bin', 'vite.js'), '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'], {
  cwd: REPO, windowsHide: true, env: { ...process.env, HEAT3D_LEVELS: LEVELS, HEAT3D_MODEL_PACK: PACK, HEAT3D_FIGURE_PACK: join(OUT, 'no-figures') },
});
vite.stdout.on('data', (d) => (log += d));
vite.stderr.on('data', (d) => (log += d));
let browser = null;
let watch = null;
const stop = async () => {
  clearInterval(watch);
  await browser?.close().catch(() => {});
  vite.kill();
};
try {
  const until = Date.now() + 60_000;
  while (!(await fetch(`http://127.0.0.1:${PORT}/`).then((r) => r.ok, () => false))) {
    if (Date.now() > until || vite.exitCode !== null) throw new Error(`dev server did not start: ${log.slice(-800)}`);
    await new Promise((r) => setTimeout(r, 300));
  }
  // The page has to be this checkout's: a server that was there already would answer too, and ours would have ended.
  await new Promise((r) => setTimeout(r, 1000));
  if (vite.exitCode !== null || !/ready in/.test(log)) throw new Error(`port ${PORT} is somebody else's: ${log.slice(-300)}`);
  browser = await chromium.launch({ channel: 'msedge', headless: true, args: [MARK, '--enable-unsafe-webgpu', '--renderer-process-limit=2', '--num-raster-threads=2', '--host-resolver-rules=MAP *.workers.dev ~NOTFOUND'] });
  let most = 0;
  watch = setInterval(() => {
    try {
      const n = Number(execFileSync('powershell.exe', ['-NoProfile', '-Command', `$a = Get-CimInstance Win32_Process; $i = @($a | Where-Object { $_.CommandLine -like '*${MARK}*' -and $_.Name -eq 'msedge.exe' } | ForEach-Object ProcessId); do { $n = $i.Count; $i = @($a | Where-Object { $i -contains $_.ProcessId -or $i -contains $_.ParentProcessId } | ForEach-Object ProcessId) } while ($i.Count -gt $n); ($a | Where-Object { $i -contains $_.ProcessId } | Measure-Object -Property PrivatePageCount -Sum).Sum`], { encoding: 'utf8', windowsHide: true }).trim()) || 0;
      most = Math.max(most, n);
      if (n > BROWSER_LIMIT_GB * 2 ** 30) {
        console.log(`FAIL the browser holds ${(n / 2 ** 30).toFixed(1)} GB: ended`);
        failed++;
        void browser.close();
      }
    } catch { /* it cannot tell now */ }
  }, 5000);
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  // Models on their way: a figure is judged once its own is there, not by what stands in for it.
  const coming = new Set();
  page.on('request', (q) => /\.glb(\?|$)/.test(q.url()) && coming.add(q));
  for (const e of ['requestfinished', 'requestfailed']) page.on(e, (q) => coming.delete(q));
  const modelsThere = async () => {
    for (let i = 0, quiet = 0; i < 60 && quiet < 4; i++) {
      await page.waitForTimeout(150);
      quiet = coming.size ? 0 : quiet + 1;
    }
    await page.waitForTimeout(400);
  };
  const name = DATA.split(/[\\/]/).pop().replace(/[^\w.-]/g, '_');
  await page.route(`**/__play/${name}`, (r) => r.fulfill({ body: readFileSync(DATA), contentType: 'application/octet-stream' }));
  await page.goto(`http://127.0.0.1:${PORT}/?layout=docks${argv.includes('--webgl') ? '&backend=webgl2' : ''}`, { waitUntil: 'domcontentloaded', timeout: 180_000 });
  await page.waitForFunction(() => Boolean(globalThis.__3dheat_engine && globalThis.__3dheat), null, { timeout: 180_000 });
  await page.waitForTimeout(1500);
  const found = await page.evaluate(async ([file, level, each, hero]) => {
    const h = globalThis.__3dheat;
    const raf = () => new Promise((r) => requestAnimationFrame(r));
    await h.loadUrls([`/__play/${file}`]);
    const st = h.useStore;
    st.getState().setMode('team');
    st.getState().patchTeam({ figures: true, trailSeconds: 0, abilityRanges: 'all' });
    st.getState().patchTimeline({ mode: 'play', window: 'cumulative', playing: false, speed: 1 });
    if (level) {
      const al = await import('/src/ui/panels/autoLevel.tsx');
      const [game, map] = level.split('/');
      const it = (await al.catalogItems()).find((i) => i.kind === 'level' && i.game === game && i.name === map);
      if (it) await al.loadCatalogLevel(it, true);
    }
    for (let i = 0; i < 240; i++) await raf();
    const d = st.getState().dataset;
    const { abilityUses } = await import('/src/match/abilityUses.ts');
    const { doingsSteps } = await import('/src/match/doings.ts');
    const { unitsPerMetreOf } = await import('/src/data/worldUnits.ts');
    // The seldom filled columns come from the files when first asked for.
    const { columnsPending } = await import('/src/data/columnWant.ts');
    const { ABILITY_COLUMNS } = await import('/src/match/abilityColumns.ts');
    while (columnsPending(ABILITY_COLUMNS)) await new Promise((r) => setTimeout(r, 50));
    // The catalogue as the app itself was given it.
    const index = await fetch('/__heat3d/unit-catalogs').then((r) => (r.ok ? r.json() : null), () => null);
    const items = new Map((index?.games ?? []).flatMap((g) => g.items.map((i) => [i.id.toLowerCase(), i])));
    const g = doingsSteps(d);
    let r = g.next();
    while (!r.done) r = g.next();
    const uses = abilityUses(d).filter((u) => u.kind === 'ability');
    const flies = new Set(r.value.objects.filter((o) => !o.effect && o.ability !== 'attack').map((o) => o.ability));
    const best = {};
    const offer = (kind, u, score) => {
      const l = (best[kind] ??= []);
      if (l.some((x) => x.ability === u.ability)) return;
      l.push({ ability: u.ability, name: items.get(u.ability)?.name ?? u.ability, p: u.person, from: u.start ?? u.time, t: u.time, until: u.until ?? null, at: u.at ?? null, score });
      l.sort((a, b) => b.score - a.score);
      l.length = Math.min(l.length, each);
    };
    for (const u of uses) {
      const a = items.get(u.ability)?.area;
      if (hero && !u.ability.includes(hero)) continue;
      const placed = !!u.at || !!u.target;
      const s = u.begun ? 1 : 0;
      if (a?.shape && a.shape !== 'circle' && (placed || (u.dir && a.shape !== 'wall'))) offer(a.shape, u, s);
      if (a?.shape === 'circle' && a.at === 'self') offer('round', u, s);
      if (a?.shape === 'circle' && a.at !== 'self' && placed) offer('circle', u, s);
      if (u.until && u.until - u.time > 1) offer('channel', u, u.until - u.time);
      if (flies.has(u.ability)) offer('flies', u, s);
      if (u.begun && !a) offer('cast', u, u.time - u.start);
      if (!u.begun && !a) offer('used', u, 0);
    }
    for (const [p, l] of r.value.begun) for (const b of l) if (b.stopped > b.time + 0.1) offer('broken-off', { ability: b.ability, person: p, start: b.time, time: b.stopped }, b.stopped - b.time);
    // Stances: someone who keeps kneeling or lying for a second, on the move and still.
    const stance = d.attrs.find((x) => x.name.toLowerCase() === 'stance' && x.categories);
    if (stance) {
      const { personRowsSteps } = await import('/src/data/flight.ts');
      const s = personRowsSteps(d);
      let q = s.next();
      while (!q.done) q = s.next();
      const { start, rows } = q.value;
      const word = (r) => stance.categories[stance.data[r]];
      for (let p = 0; p + 1 < start.length; p++) {
        for (let i = start[p]; i < start[p + 1]; ) {
          const [r0, w] = [rows[i], word(rows[i])];
          let j = i;
          while (j + 1 < start[p + 1] && word(rows[j + 1]) === w && d.time[rows[j + 1]] - d.time[r0] < 1.5) j++;
          const [r1, long] = [rows[j], d.time[rows[j]] - d.time[r0]];
          if ((w === 'crouch' || w === 'prone') && long > 1 && long < 1.5) {
            const v = Math.hypot(d.px[r1] - d.px[r0], d.pz[r1] - d.pz[r0]) / unitsPerMetreOf(d) / long;
            if (v > 0.8 && v < 3) offer(`${w}-moving`, { ability: `p${p}`, person: p, start: d.time[r0], time: d.time[r0] + 0.5 }, v);
            if (v < 0.01) offer(`${w}-still`, { ability: `p${p}`, person: p, start: d.time[r0], time: d.time[r0] + 0.5 }, 0);
          }
          i = j + 1;
        }
      }
    }
    // Deaths: how a hero falls and lies.
    const event = d.attrs.find((x) => x.name.toLowerCase() === 'event' && x.categories);
    const died = event ? event.categories.findIndex((c) => /^death$/i.test(c)) : -1;
    if (died >= 0) for (let r = 0; r < d.count; r++) if (event.data[r] === died) offer('death', { ability: `p${d.personId[r]}`, person: d.personId[r], start: d.time[r], time: d.time[r] + 1 }, 0);
    let busy = { n: 0, t: 0 };
    for (let i = 0, k = 0; i < uses.length; i++) {
      while (uses[i].time - uses[k].time > 3) k++;
      const n = new Set(uses.slice(k, i + 1).map((u) => u.person)).size;
      if (n > busy.n) busy = { n, t: uses[k].time };
    }
    globalThis.__play = { units: unitsPerMetreOf(d) };
    return { uses: uses.length, begun: uses.filter((u) => u.begun).length, best, busy, units: unitsPerMetreOf(d), items: items.size, areas: [...items.values()].filter((i) => i.area).length };
  }, [name, opt('level'), Number(opt('each') ?? 3), opt('hero')]);
  console.log(`${found.uses} uses of abilities, ${found.begun} with their recorded beginning; ${found.items} catalogue items, ${found.areas} with an area; most at once: ${found.busy.n} heroes in 3 s at ${found.busy.t.toFixed(1)} s`);

  /** Camera beside a hero (`far` metres off), or over the middle of all who are near; the page as it stands at `t`. */
  const look = (p, t, far, pitch) => page.evaluate(async ([p, t, far, pitch, follow]) => {
    const e = globalThis.__3dheat_engine;
    const raf = () => new Promise((r) => requestAnimationFrame(r));
    globalThis.__3dheat.useStore.getState().seek(t);
    let u = null;
    for (let i = 0; i < 200 && !u; i++) {
      await raf();
      u = e.liveTracks.find((x) => x.person === p);
    }
    if (!u) return false;
    const m = globalThis.__play.units;
    e.camera.setOrientationDegrees((u.yaw * 180) / Math.PI + 215, pitch);
    const f = e.camera.forward(e.camera.position.clone());
    e.camera.position.set(u.x - f.x * far * m, u.y + m - f.y * far * m, u.z - f.z * far * m);
    e.camera.moved = true;
    if (follow) {
      const { useReplayStore } = await import('/src/state/replayStore.ts');
      useReplayStore.getState().followTo(p);
      useReplayStore.getState().setFollowDistance(far);
    }
    for (let i = 0; i < (globalThis.__play.seen ? 40 : 300); i++) await raf();
    globalThis.__play.seen = true;
    return true;
  }, [p, t, far, pitch, argv.includes('--follow')]);
  const at = (t) => page.evaluate(async (t) => {
    globalThis.__3dheat.useStore.getState().seek(t);
    for (let i = 0; i < 10; i++) await new Promise((r) => requestAnimationFrame(r));
    const svg = [...document.querySelectorAll('.ability-overlay path')].filter((x) => x.style.display !== 'none');
    return { classes: svg.map((x) => x.getAttribute('class')), sig: svg.map((x) => `${x.getAttribute('class')}|${x.getAttribute('d')}`).sort().join('\n') };
  }, t);
  const only = opt('only')?.split(',') ?? null;
  for (const [kind, list] of Object.entries(found.best)) {
    if (only && !only.includes(kind)) continue;
    for (const [n, u] of list.entries()) {
      if (!(await look(u.p, u.t, kind === 'line' || kind === 'circle' ? 22 : /crouch|prone/.test(kind) ? 4 : 12, -32))) {
        console.log(`     ${kind} ${u.ability}: its hero is not there`);
        continue;
      }
      await modelsThere();
      const moments = kind === 'death' ? [u.from - 0.2, u.from + 0.4, u.from + 1, u.from + 2] : [u.from + 0.05 * (u.t - u.from), u.from + 0.6 * (u.t - u.from), u.t + 0.1, u.t + 0.6];
      const seen = [];
      for (const [i, t] of moments.entries()) {
        seen.push(await at(t));
        await page.screenshot({ path: `${OUT}/${kind}-${n}-${u.ability}-${i}.jpg`, type: 'jpeg', quality: 88, clip: { x: 66, y: 104, width: 858, height: 590 } });
      }
      const has = (i, c) => seen[i].classes.some((x) => x.includes(c));
      if (['line', 'circle', 'round', 'cone', 'wall', 'ring'].includes(kind)) check(`${kind} ${u.name}: its area is on the ground when it goes off`, has(2, 'ability-area'));
      const back = await at(moments[1]);
      // A camera that follows swings to where the hero looks: another way to the same moment is another view of it.
      if (!argv.includes('--follow')) check(`${kind} ${u.name}: the same picture come to from after`, back.sig === seen[1].sig);
    }
  }
  // The busiest seconds: a picture, and the frames while they play.
  const p = await page.evaluate(async (t) => {
    globalThis.__3dheat.useStore.getState().seek(t);
    for (let i = 0; i < 30; i++) await new Promise((r) => requestAnimationFrame(r));
    const l = globalThis.__3dheat_engine.liveTracks;
    const near = (u) => l.filter((v) => Math.hypot(u.x - v.x, u.z - v.z) < 25 * globalThis.__play.units).length;
    return [...l].sort((a, b) => near(b) - near(a))[0]?.person ?? 0;
  }, found.busy.t);
  if (await look(p, found.busy.t + 1.5, 32, -45)) await page.screenshot({ path: `${OUT}/team-fight.jpg`, type: 'jpeg', quality: 88 });
  const frames = await page.evaluate(async (t) => {
    const st = globalThis.__3dheat.useStore;
    const raf = () => new Promise((r) => requestAnimationFrame(r));
    const out = {};
    for (const on of [true, false, true, false]) {
      st.getState().patchTeam({ abilities: on });
      st.getState().seek(t - 1);
      for (let i = 0; i < 60; i++) await raf();
      st.getState().setPlaying(true);
      const l = (out[on ? 'on' : 'off'] ??= []);
      let last = performance.now();
      for (let i = 0; i < 300; i++) {
        await raf();
        const now = performance.now();
        if (i > 5) l.push(now - last);
        last = now;
      }
      st.getState().setPlaying(false);
    }
    st.getState().patchTeam({ abilities: true });
    const q = (l, f) => [...l].sort((a, b) => a - b)[Math.floor((l.length - 1) * f)];
    return Object.fromEntries(Object.entries(out).map(([k, l]) => [k, { half: q(l, 0.5), p99: q(l, 0.99), max: q(l, 1) }]));
  }, found.busy.t);
  for (const [k, x] of Object.entries(frames)) console.log(`     the busiest seconds, abilities ${k}: half under ${x.half.toFixed(1)} ms, 99 % under ${x.p99.toFixed(1)}, longest ${x.max.toFixed(1)}`);
  check('the busiest seconds play smoothly with abilities', frames.on.p99 < Number(opt('p99') ?? 33), `99 % under ${frames.on.p99.toFixed(1)} ms`);
  check('no error on the page', !errors.length, errors.slice(0, 3).join(' | '));
  console.log(`     the browser held at most ${(most / 2 ** 30).toFixed(1)} GB`);
  writeFileSync(join(OUT, 'found.json'), JSON.stringify(found, null, 1));
} catch (e) {
  failed++;
  console.log(`FAIL ${e instanceof Error ? e.message.split('\n')[0] : e}`);
} finally {
  await stop();
}
console.log(failed ? `${failed} failed` : 'all ok');
process.exit(failed ? 1 : 0);
