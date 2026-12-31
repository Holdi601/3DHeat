#!/usr/bin/env node
/**
 * What is set once a session, on a real page: the window "Data, map, memory" with its four parts and every fold open,
 * the page "Your games" with games in every state, and the question about sharing maps and models with the line that
 * says why they are gone. Nothing is cut off, lies on its neighbour or makes its box scroll sideways; the two answers
 * are the same size and look and neither has the focus. Made-up data, games and guests only.
 *
 *   node tools/demo-data.mjs                                  once: the demo tables in tools/.shots/demo
 *   npx vite --port 5297 --strictPort --host 127.0.0.1
 *   node tools/check-window.mjs http://127.0.0.1:5297/ [--gpu] [--sizes 1366,1600] [--langs en,de]
 *
 * Pictures go to the folder in HEAT3D_SHOTS.
 */
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from './browser-guard.mjs';

const url = process.argv[2];
if (!url || url.startsWith('--')) {
  console.log('usage: node tools/check-window.mjs <dev server address> [--gpu] [--sizes 1366,1600,2560] [--langs en,de]');
  process.exit(2);
}
const arg = (f, or) => (process.argv.includes(f) ? process.argv[process.argv.indexOf(f) + 1] : or);
const DEMO = resolve(import.meta.dirname, '.shots', 'demo');
const dir = process.env.HEAT3D_SHOTS;
if (dir) mkdirSync(dir, { recursive: true });
let failed = 0;
let at = '';
const check = (name, good, detail = '') => {
  if (!good) failed++;
  console.log(`${good ? 'ok  ' : 'FAIL'} ${at}: ${name}${detail !== '' ? ` - ${detail}` : ''}`);
};
const id = (t) => `[data-testid="${t}"]`;

const b = await chromium.launch({
  headless: true,
  args: ['--renderer-process-limit=2', '--num-raster-threads=2', '--host-resolver-rules=MAP *.workers.dev ~NOTFOUND', ...(process.argv.includes('--gpu') ? ['--use-angle=d3d11', '--ignore-gpu-blocklist'] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'])],
});

// ------------------------------------------------------------------ made-up games
const counts = (c) => ({ new: 0, changed: 0, outdated: 0, current: 0, missing: 0, ...c });
function game(key, name, over = {}, c = null) {
  const main = `${key}-maps`;
  const maps = c ? Object.entries(c).flatMap(([state, n]) => Array.from({ length: n }, (_, i) => ({ id: `${state}_${i}`, name: `${state} map ${i + 1}`, state }))) : [];
  return {
    id: key, name, kind: 'game', what: 'Its maps and models', games: [{ id: key, label: name }], platforms: [], available: true, caps: ['maps', 'models'], main, icon: false,
    detected: `D:/Games/${name}`, replayFolders: [], installed: true, partial: false, version: '1.0.0', programs: [], needed: [main], missing: [], updates: [], retired: [],
    maps: c ? { program: main, manual: false, counts: counts(c), extract: null, status: { version: '1', levels: null, error: null, at: Date.now() / 1000, games: [{ game: key, label: name, found: true, build: null, maps, counts: counts(c) }] } } : null,
    catalogue: null, models: null, setup: null, replays: null, newContent: null, requirements: [], ...over,
  };
}
const running = game('orchard', 'Orchard Defence', {}, { current: 1, new: 10 });
running.maps.extract = { running: true, total: 11, ok: 3, failed: 0, maps: [], error: null, finished: false };
const GAMES = [
  game('harbour', 'Harbour Lines', {}, { current: 7, new: 3 }),
  running,
  game('valley', 'Valley Tanks', { installed: false }),
  game('quarry', 'Quarry Five', {}, { current: 12, changed: 2 }),
  game('dunes', 'Dune Racers', {}, { current: 24 }),
  game('summit', 'Summit Wings', { installed: false, setup: { phase: 'failed', error: 'no connection', extract: true } }),
  ...Array.from({ length: 12 }, (_, i) => game(`other${i}`, `Other game ${i + 1}`, { installed: false, detected: null })),
];
const SETTINGS = { autoUpdate: false, welcomed: true, skip: {} };
const PLACE = { platform: 'windows-x64', data: 'D:/3DHeat', levels: 'D:/3DHeat/levels', free: 180e9, settings: SETTINGS };

async function open(width, lang) {
  const height = { 1366: 768, 2560: 1440 }[width] ?? 900;
  const ctx = await b.newContext({ viewport: { width, height } });
  await ctx.addInitScript((l) => localStorage.setItem('heat3d.language', l), lang);
  const p = await ctx.newPage();
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  await p.route('**/__heat3d/extractors**', (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^.*\/__heat3d\/extractors/, '');
    const body = path === '' || path === '/' ? { format: '3dheat-extractors-state', ...PLACE, extractors: [] } : path.startsWith('/plugins') ? { format: '3dheat-plugins-state', ...PLACE, plugins: GAMES } : null;
    return body ? route.fulfill({ contentType: 'application/json', body: JSON.stringify(body) }) : route.fulfill({ status: 404, body: '' });
  });
  await p.goto(`${url}?layout=docks`, { waitUntil: 'load' });
  await p.waitForFunction(() => !!window.__3dheat_engine && !!window.__3dheat, null, { timeout: 120_000 });
  // The page's own copy of a module (the dev server may have given it a stamp).
  await p.evaluate(() => {
    window.__mod = (path) => {
      const seen = performance.getEntriesByType('resource').map((e) => e.name).filter((n) => new URL(n).pathname === path);
      return import(seen.length ? seen[seen.length - 1] : path);
    };
    performance.setResourceTimingBufferSize?.(5000);
  });
  const [chooser] = await Promise.all([p.waitForEvent('filechooser', { timeout: 10_000 }), p.evaluate(() => {
    delete window.showOpenFilePicker;
    delete window.showDirectoryPicker;
    return window.__3dheat.modules['ui/shell/openCommands']().then((m) => void m.runOpen(null, 'files'));
  })]);
  await chooser.setFiles([`${DEMO}/shooter.parquet`]);
  await p.waitForSelector(`${id('load-card-go')}:not([disabled])`, { timeout: 60_000 }).then((el) => el.click());
  await p.waitForFunction(() => !!window.__3dheat.useStore.getState().dataset, null, { timeout: 120_000 });
  await p.waitForTimeout(1000);
  return { p, ctx, errors, shot: (n) => (dir ? p.screenshot({ path: `${dir}/window-${n}-${width}-${lang}.png` }) : undefined) };
}

/** What in `box` is cut off at its side, lies on its neighbour, or makes it scroll sideways. */
const wrong = (p, box) =>
  p.evaluate((sel) => {
    const root = document.querySelector(sel);
    if (!root) return [`${sel} is not there`];
    const out = [];
    const r = root.getBoundingClientRect();
    // On a page that scrolls up and down (a full page in the docks) the content may be taller than the window:
    // then the scroll area is what has to sit inside the window, and the content only across.
    let pane = root.parentElement;
    while (pane && !(['auto', 'scroll'].includes(getComputedStyle(pane).overflowY) && pane.clientHeight)) pane = pane.parentElement;
    const v = pane ? pane.getBoundingClientRect() : r;
    if (pane && (v.top < -1 || v.bottom > innerHeight + 1)) out.push(`its scroll area is outside the window: ${[v.top, v.bottom].map(Math.round)}`);
    if (r.left < -1 || r.right > innerWidth + 1 || (!pane && (r.top < -1 || r.bottom > innerHeight + 1))) out.push(`the box is outside the window: ${[r.left, r.top, r.right, r.bottom].map(Math.round)}`);
    const seen = [...root.querySelectorAll('*')].filter((x) => x.checkVisibility?.({ visibilityProperty: true, opacityProperty: true }) !== false && x.getBoundingClientRect().width);
    for (const x of [root, ...seen]) if (x.scrollWidth > x.clientWidth + 2 && ['auto', 'scroll'].includes(getComputedStyle(x).overflowX) && x.clientWidth) out.push(`${x.className || x.tagName} scrolls sideways (${x.scrollWidth} in ${x.clientWidth})`);
    const controls = seen.filter((x) => x.matches('button, input:not([type=checkbox]), select, h2, h3, label'));
    for (const x of controls) {
      const q = x.getBoundingClientRect();
      if (q.right > r.right + 1 || q.left < r.left - 1) out.push(`"${(x.textContent || x.className).trim().slice(0, 40)}" ends outside`);
    }
    const buttons = controls.filter((x) => x.matches('button, select') && !x.parentElement.closest('button'));
    for (let i = 0; i < buttons.length; i++)
      for (let j = i + 1; j < buttons.length; j++) {
        const [a, z] = [buttons[i].getBoundingClientRect(), buttons[j].getBoundingClientRect()];
        if (buttons[i].contains(buttons[j]) || buttons[j].contains(buttons[i])) continue;
        const w = Math.min(a.right, z.right) - Math.max(a.left, z.left);
        const h = Math.min(a.bottom, z.bottom) - Math.max(a.top, z.top);
        if (w > 2 && h > 2) out.push(`"${buttons[i].textContent.trim().slice(0, 30)}" lies on "${buttons[j].textContent.trim().slice(0, 30)}"`);
      }
    return [...new Set(out)].slice(0, 8);
  }, box);

for (const width of arg('--sizes', '1366,1600,2560').split(',').map(Number))
  for (const lang of arg('--langs', 'en,de').split(',')) {
    at = `${width} ${lang}`;
    const { p, ctx, errors, shot } = await open(width, lang);

    // ---------------------------------------------------------------- Data, map, memory
    for (const part of ['data', 'map', 'cols', 'mem']) {
      await p.evaluate(async (x) => {
        const m = await window.__mod('/src/ui/docks/homes.ts');
        m.useHomes.setState({ folds: {}, allColumns: x === 'cols' });
        m.openHomes(x);
      }, part);
      await p.waitForSelector(id('data-window'), { timeout: 20_000 });
      await p.waitForTimeout(700);
      const bad = await wrong(p, id('data-window'));
      check(`the window, ${part}: whole`, !bad.length, bad.join('; '));
      await shot(`dw-${part}`);
      // Every fold open.
      await p.evaluate(async (x) => {
        const m = await window.__mod('/src/ui/docks/homes.ts');
        m.useHomes.setState({ folds: Object.fromEntries(m.FOLDS.filter((f) => f.part === x).map((f) => [f.id, true])) });
      }, part);
      await p.waitForTimeout(500);
      const all = await wrong(p, id('data-window'));
      check(`the window, ${part}, every fold open: whole`, !all.length, all.join('; '));
      if (part !== 'mem') await shot(`dw-${part}-open`);
    }
    await p.keyboard.press('Escape');
    await p.waitForTimeout(300);
    check('Esc closes the window', (await p.locator(id('data-window')).count()) === 0);

    // ---------------------------------------------------------------- Your games
    await p.evaluate(async () => (await window.__mod('/src/plugins/gamesStore.ts')).openGames());
    const there = await p.waitForSelector(id('games-step-harbour'), { timeout: 30_000 }).then(() => true, () => false);
    check('Your games lists a line for each game', there);
    if (there) {
      await p.waitForTimeout(500);
      const bad = await wrong(p, id('games-page'));
      check('Your games: whole', !bad.length, bad.join('; '));
      await shot('games');
      await p.locator('[data-plugin="harbour"] button[aria-expanded]').first().click().catch(() => {});
      await p.waitForTimeout(500);
      check('a line unfolds its maps', (await p.locator(id('games-maps-harbour')).count()) === 1);
      const open2 = await wrong(p, id('games-page'));
      check('Your games, a game unfolded: whole', !open2.length, open2.join('; '));
      await shot('games-open');
      // A game in an unusual place: its folder is asked for (typed, where there is no window of the system for it).
      await p.click(id('games-add-folder'));
      await p.waitForTimeout(400);
      check('"Add a game folder…" asks for the folder', (await p.locator(id('game-folder-path')).count()) === 1);
      await shot('games-folder');
      await p.keyboard.press('Escape');
      await p.waitForTimeout(300);
      check('Esc closes the question only', (await p.locator(id('game-folder-path')).count()) === 0 && (await p.locator(id('games-page')).count()) === 1);
    }
    await p.keyboard.press('Escape');
    await p.waitForTimeout(400);

    // ---------------------------------------------------------------- the question about sharing
    await p.evaluate(async () => {
      const s = await window.__mod('/src/session/store.ts');
      s.useSessionStore.setState({ members: [{ id: 1, name: 'Host', role: 'host', muted: false, mutedUntil: 0, connected: true }, { id: 2, name: 'Kai', role: 'viewer', muted: false, mutedUntil: 0, connected: true }] });
      const { ShareAgreementHost } = await window.__mod('/src/ui/session/ShareAgreement.tsx');
      // The page's own React: a second copy would not know its hooks.
      const dep = (n) => performance.getEntriesByType('resource').map((e) => e.name).find((x) => new URL(x).pathname.endsWith(`/deps/${n}.js`));
      const [{ default: dom }, { default: react }] = await Promise.all([import(dep('react-dom_client')), import(dep('react'))]);
      const box = document.createElement('div');
      document.querySelector('.app').append(box);
      dom.createRoot(box).render(react.createElement(ShareAgreementHost));
      const item = (path, kind, name, size, units) => ({ path, kind, game: 'synth', name, size, extracted: kind === 'model-pack', confidential: false, ...(units ? { units } : {}) });
      const a = await window.__mod('/src/ui/session/agreement.ts');
      window.__answer = 'none';
      void a.askAgreement([item('a', 'level', 'Demo valley', 251e6), item('b', 'model-pack', 'synth', 94e6, Array.from({ length: 14 }, (_, i) => `u${i}`))]).then((x) => (window.__answer = x));
    }).catch((e) => check('the question can be shown', false, String(e).slice(0, 200)));
    if (await p.waitForSelector(id('agree-dialog'), { timeout: 10_000 }).then(() => true, () => false)) {
      await p.waitForTimeout(400);
      const bad = await wrong(p, '.share-question');
      check('the question: whole', !bad.length, bad.join('; '));
      const same = await p.evaluate(() => {
        const [a, z] = ['agree-no', 'agree-yes'].map((x) => document.querySelector(`[data-testid="${x}"]`));
        const [p1, p2] = [a, z].map((x) => x.getBoundingClientRect());
        const [s1, s2] = [a, z].map((x) => getComputedStyle(x));
        return { size: Math.abs(p1.width - p2.width) < 1 && Math.abs(p1.height - p2.height) < 1 && Math.abs(p1.top - p2.top) < 1, look: ['color', 'backgroundColor', 'borderTopColor', 'fontWeight', 'fontSize', 'boxShadow'].every((k) => s1[k] === s2[k]), focus: [a, z].includes(document.activeElement) };
      });
      check('both answers are the same size and look, and neither has the focus', same.size && same.look && !same.focus, JSON.stringify(same));
      await shot('share');
      await p.keyboard.press('Enter');
      await p.waitForTimeout(200);
      check('Enter alone answers nothing', (await p.evaluate(() => window.__answer)) === 'none');
      await p.keyboard.press('Escape');
      await p.waitForTimeout(300);
      check('Esc means "Don\'t share"', (await p.evaluate(() => window.__answer)) === false);
    } else check('the question comes up', false);

    // ---------------------------------------------------------------- the guest's line
    await p.evaluate(async () => (await window.__3dheat.modules['session/room']()).useMemberRoom.setState({ stopped: true }));
    await p.waitForTimeout(300);
    const line = await p.locator(id('share-stopped')).boundingBox();
    check('the guest is told over the view why the map is gone, on one line', !!line && line.height < 60, JSON.stringify(line));
    await shot('stopped');
    check('no page errors', !errors.length, errors.slice(0, 3).join(' | '));
    await ctx.close();
  }
await b.close();
console.log(failed ? `\n${failed} failed` : '\nall good');
process.exit(failed ? 1 : 0);
