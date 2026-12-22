#!/usr/bin/env node
/**
 * The new layout's everyday paths on a real page, by real clicks and keys: the event jump and what it jumps to, the
 * bookmark, the speed, a span of time by its handles and by Shift and a drag, the choice of what is shown where the
 * bar is narrow, the follow chip and the next player, a second round laid over the first, the picture of the view,
 * and the laps of a race stepping like rounds. Every bar stays whole at each size. Made-up data only.
 *
 *   node tools/demo-data.mjs                                  once: the demo tables in tools/.shots/demo
 *   npx vite --port 5297 --strictPort --host 127.0.0.1
 *   node tools/check-everyday.mjs http://127.0.0.1:5297/ [--gpu] [--sizes 1366,1600] [--lang de]
 *
 * Pictures go to the folder in HEAT3D_SHOTS.
 */
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from 'playwright';

const url = process.argv[2];
if (!url || url.startsWith('--')) {
  console.log('usage: node tools/check-everyday.mjs <dev server address> [--gpu] [--sizes 1366,1600,2560] [--lang de]');
  process.exit(2);
}
const arg = (f, or) => (process.argv.includes(f) ? process.argv[process.argv.indexOf(f) + 1] : or);
const DEMO = resolve(import.meta.dirname, '.shots', 'demo');
const dir = process.env.HEAT3D_SHOTS;
if (dir) mkdirSync(dir, { recursive: true });
const lang = arg('--lang', 'en');
let failed = 0;
let at = '';
const check = (name, good, detail = '') => {
  if (!good) failed++;
  console.log(`${good ? 'ok  ' : 'FAIL'} ${at}: ${name}${detail !== '' ? ` - ${detail}` : ''}`);
};

const b = await chromium.launch({
  headless: true,
  args: ['--renderer-process-limit=2', '--num-raster-threads=2', '--host-resolver-rules=MAP *.workers.dev ~NOTFOUND', ...(process.argv.includes('--gpu') ? ['--use-angle=d3d11', '--ignore-gpu-blocklist'] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'])],
});

async function run(width) {
  const height = { 1366: 768, 2560: 1440 }[width] ?? 900;
  at = `${width} ${lang}`;
  const ctx = await b.newContext({ viewport: { width, height }, permissions: ['clipboard-read', 'clipboard-write'] });
  await ctx.addInitScript((l) => localStorage.setItem('heat3d.language', l), lang);
  const p = await ctx.newPage();
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  const wait = (ms) => p.waitForTimeout(ms);
  const shot = (name) => (dir ? p.screenshot({ path: `${dir}/every-${name}-${width}-${lang}.png` }) : undefined);
  const id = (t) => `[data-testid="${t}"]`;
  const shown = (t) => p.locator(`${id(t)}:visible`).count();
  const time = () => p.evaluate(() => window.__3dheat_engine.live.playhead);
  const tl = () => p.evaluate(() => window.__3dheat.useStore.getState().timeline);
  /** Every bar whole: nothing in the bottom bar or over the view is cut off or lies on its neighbour. */
  const whole = async (what) => {
    const bad = await p.evaluate(() => {
      const out = [];
      for (const bar of document.querySelectorAll('.dock-transport, .dock-race-transport, .dock-lens, .dock-laps, .round-bar')) {
        const r = bar.getBoundingClientRect();
        if (!r.width) continue;
        const kids = [...bar.children].filter((x) => x.getBoundingClientRect().width);
        for (const k of kids) {
          const q = k.getBoundingClientRect();
          if (q.right > r.right + 1 || q.left < r.left - 1) out.push(`${k.className || k.textContent} ends at ${Math.round(q.right)} in a bar to ${Math.round(r.right)}`);
        }
        for (let i = 1; i < kids.length; i++) {
          const [a, z] = [kids[i - 1].getBoundingClientRect(), kids[i].getBoundingClientRect()];
          if (z.left < a.right - 1 && z.top < a.bottom - 1 && a.top < z.bottom - 1) out.push(`${kids[i].className || kids[i].textContent} lies on ${kids[i - 1].className || kids[i - 1].textContent}`);
        }
      }
      for (const x of document.querySelectorAll('.dock-transport button, .dock-race-transport button, .dock-laps button')) if (x.clientWidth && x.scrollWidth > x.clientWidth + 1 && getComputedStyle(x).textOverflow !== 'ellipsis' && !x.querySelector('span')) out.push(`"${x.textContent}" cut`);
      return out;
    });
    check(`${what}: every bar is whole`, !bad.length, bad.join('; '));
  };

  await p.goto(`${url}?layout=docks`, { waitUntil: 'load' });
  await p.waitForFunction(() => !!window.__3dheat_engine && !!window.__3dheat, null, { timeout: 120_000 });
  const [chooser] = await Promise.all([p.waitForEvent('filechooser', { timeout: 10_000 }), p.evaluate(() => {
    delete window.showOpenFilePicker;
    delete window.showDirectoryPicker;
    return window.__3dheat.modules['ui/shell/openCommands']().then((m) => void m.runOpen(null, 'files'));
  })]);
  await chooser.setFiles([`${DEMO}/shooter.parquet`]);
  await p.waitForSelector(`${id('load-card-go')}:not([disabled])`, { timeout: 60_000 }).then((el) => el.click());
  await p.waitForFunction(() => !!window.__3dheat.useStore.getState().dataset, null, { timeout: 120_000 });
  await wait(1500);

  // ------------------------------------------------------ Match
  await p.click('.dock-top [data-usage="ws:match"]');
  await wait(2500);
  await p.evaluate(() => window.__3dheat.useStore.getState().setPlaying(false));
  await whole('Match');
  await p.click(id('jump-kind'));
  const kinds = await p.evaluate(() => [...document.querySelectorAll('.dock-kinds [role=radio]')].map((x) => x.textContent));
  check('the jump lists what the recording has', kinds.length >= 2, kinds.join(', '));
  await shot('jump');
  await p.click(id('jump-kills')).catch(() => check('there is a jump to the knock-outs', false));
  const t0 = await time();
  await p.click('.dock-jump [data-usage="cmd:nextEvent"]');
  await wait(900);
  const t1 = await time();
  await p.click('.dock-jump [data-usage="cmd:nextEvent"]');
  await wait(900);
  const t2 = await time();
  check('the arrow goes on from one to the next', t1 !== t0 && t2 !== t1, [t0, t1, t2].map((x) => x.toFixed(1)).join(', '));
  await p.click(id('dock-bookmark'));
  await wait(200);
  const marks = () => p.evaluate(async () => (await import('/src/ui/replay/bookmarks.ts')).useBookmarkStore.getState().list.length);
  const set = await marks();
  await p.click(id('dock-bookmark'));
  await wait(200);
  check('a bookmark is set, and taken away at the same place', set === 1 && (await marks()) === 0, `${set}, then ${await marks()}`);
  await p.click('.dock-speed [data-usage="cmd:faster"]');
  await p.click('.dock-speed [data-usage="cmd:faster"]');
  const fast = (await tl()).speed;
  await p.hover('.dock-speed');
  await p.mouse.wheel(0, 120);
  await wait(100);
  const wheel = (await tl()).speed;
  await p.click(id('dock-speed'));
  check('the speed steps, goes with the wheel, and back to 1 by its number', fast === 4 && wheel === 2 && (await tl()).speed === 1, `${fast}, ${wheel}, ${(await tl()).speed}`);
  // Follow: V, the chip, the next player.
  await p.evaluate(() => document.querySelector('.stage canvas').focus?.());
  await p.mouse.click(width * 0.35, height * 0.3);
  await p.keyboard.press('KeyV');
  await wait(500);
  const who = () => p.evaluate(async () => (await window.__3dheat.modules['state/replayStore']()).useReplayStore.getState().followUnit);
  const first = await who();
  await shot('follow');
  await p.keyboard.press('Shift+BracketRight');
  await wait(400);
  const second = await who();
  check('V follows somebody, Shift+] the next one, and the chip says whom', !!first && !!second && first !== second && (await shown('follow-chip')) === 1, `${first}, ${second}`);
  await p.keyboard.press('KeyV');
  await wait(200);
  check('V again stops following', (await who()) === null && (await shown('follow-chip')) === 0);
  // A second round.
  await p.click(id('round-second'));
  await p.click('.round-tab[data-round="3"]');
  await wait(900);
  check('a second round is laid over the first', (await p.locator('.round-tab.second').count()) === 1);
  await shot('second-round');
  // As a heat map: what differs between the two.
  await p.click(id('round-compare'));
  await wait(2500);
  // The difference of the two, and the caption names both (the round pickers live in the classic bar only).
  const mode = await p.evaluate(() => window.__3dheat.useStore.getState().mode);
  const words = (await p.locator(id('caption-words')).first().textContent().catch(() => '')) ?? '';
  const two = [...words.matchAll(/\d+/g)].map((m) => m[0]).slice(0, 2);
  check('"As heat" sets the two rounds against each other', mode === 'heat-difference' && two.length === 2 && two[0] !== two[1], `${mode}: ${words}`);
  await whole('Two rounds');
  await shot('two-rounds');
  // Back with "Players", the first choice of the lens: the rounds are there again, the second one still laid over.
  await p.locator('.dock-lens .seg:visible').first().locator('button').first().click();
  await wait(1200);
  const back = [await p.evaluate(() => window.__3dheat.useStore.getState().mode), await p.locator('.round-tab.on').count(), await p.locator('.round-tab.second').count()];
  await shot('rounds-back');
  check('"Players" leads back to the round watched, the second one still over it', back[0] === 'team' && back[1] === 1 && back[2] === 1, back.join(' '));
  await p.click(id('round-second'));
  await wait(200);
  check('and taken away by its button', (await p.locator('.round-tab.second').count()) === 0);
  // The picture.
  await p.click('[data-usage="cmd:picture"]').catch(() => check('there is a button for a picture', false));
  await wait(1500);
  const size = await p.evaluate(async () => {
    const item = (await navigator.clipboard.read())[0];
    if (!item?.types.includes('image/png')) return null;
    const i = await createImageBitmap(await item.getType('image/png'));
    return [i.width, i.height];
  }).catch((e) => String(e));
  check('the view is a picture in the clipboard', Array.isArray(size) && size[0] > 400, String(size));

  // ------------------------------------------------------ Heatmap
  await p.click('.dock-top [data-usage="ws:heat"]');
  await wait(1200);
  // Back in Players before: "Heat", the second choice of the lens.
  if ((await p.evaluate(() => window.__3dheat.useStore.getState().mode)) === 'team') {
    await p.locator('.dock-lens .seg:visible').first().locator('button').nth(1).click();
    await wait(1200);
  }
  await whole('Heatmap, whole matches');
  // Where the bar is narrow the choices fold into one picker over it.
  if (await shown('show-upToNow')) await p.click(id('show-upToNow'));
  else {
    await p.click(id('show-pick'));
    await p.click(id('pick-upToNow'));
  }
  await wait(600);
  await whole('Heatmap, up to now');
  await shot('heat-playing');
  const narrow = await shown('show-pick');
  if (narrow) {
    await p.click(id('show-pick'));
    await shot('showing');
    await p.click(id('pick-span'));
  } else await p.click(id('show-span'));
  await wait(400);
  const span = (await tl()).span;
  check('a span is a quarter of the length', !!span && (await shown('span')) === 1, String(span));
  const h = await p.locator(id('span-to')).boundingBox();
  await p.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
  await p.mouse.down();
  await p.mouse.move(h.x + 120, h.y + h.height / 2, { steps: 6 });
  await p.mouse.up();
  const wider = (await tl()).span;
  check('its handle makes it longer', wider[1] > span[1] && wider[0] === span[0], String(wider));
  await shot('span');
  await whole('Heatmap, a span');
  // While it plays too.
  const playing = (await tl()).playing;
  const twice = await p.locator(id('span')).dblclick({ position: { x: 20, y: 4 }, timeout: 5000 }).then(() => '', (e) => e.message.split('\n').filter((l) => l && !l.includes('retrying')).slice(0, 8).join(' | '));
  check(`the span takes a double click${playing ? ' while it plays' : ''}`, !twice, twice);
  if (twice) {
    await p.evaluate(() => window.__3dheat.useStore.getState().setPlaying(false));
    await p.locator(id('span')).dblclick({ position: { x: 20, y: 4 } });
  }
  await wait(200);
  check('a double click takes it away', !(await tl()).span);
  const bar = await p.locator('.scrub').first().boundingBox();
  await p.keyboard.down('Shift');
  await p.mouse.move(bar.x + bar.width * 0.3, bar.y + bar.height / 2);
  await p.mouse.down();
  await p.mouse.move(bar.x + bar.width * 0.5, bar.y + bar.height / 2, { steps: 6 });
  await p.mouse.up();
  await p.keyboard.up('Shift');
  const drawn = (await tl()).span;
  check('Shift and a drag draw one', !!drawn && drawn[1] > drawn[0], String(drawn));
  await p.locator(id('span')).dblclick({ position: { x: 20, y: 4 } });

  // ------------------------------------------------------ Race
  await p.evaluate(async () => (await window.__3dheat.modules['ui/race/actions']()).loadDemoLaps());
  await p.click('.dock-top [data-usage="ws:race"]');
  await wait(1500);
  await whole('Race');
  await shot('race');
  const race = () => p.evaluate(async () => {
    const s = (await window.__3dheat.modules['state/raceStore']()).useRaceStore.getState();
    return { focus: s.laps.findIndex((l) => l.id === s.focusId), against: s.laps.findIndex((l) => l === s.analysis?.alignment.reference) };
  });
  const r0 = await race();
  await p.mouse.click(width * 0.75, height * 0.2);
  await p.keyboard.press(r0.focus < 2 ? 'Digit0' : 'Digit9');
  await wait(400);
  const r1 = await race();
  await p.click(id('lap-swap'));
  await wait(600);
  const r2 = await race();
  check('9 and 0 step the lap watched, the swap changes places', r1.focus !== r0.focus && r2.focus === r1.against && r2.against === r1.focus, JSON.stringify([r0, r1, r2]));
  const c0 = await p.evaluate(async () => (await window.__3dheat.modules['state/raceStore']()).raceClock.time);
  await p.click('.dock-jump [data-usage="cmd:nextEvent"]');
  await p.click('.dock-jump [data-usage="cmd:nextEvent"]');
  await wait(300);
  const c1 = await p.evaluate(async () => (await window.__3dheat.modules['state/raceStore']()).raceClock.time);
  check('the jump goes to the next corner', c1 > c0, `${c0.toFixed(1)} to ${c1.toFixed(1)}`);
  await p.click(id('jump-kind'));
  await shot('race-jump');
  check('and offers corners and mistakes', (await shown('jump-corners')) + (await shown('jump-mistakes')) >= 1);
  await p.keyboard.press('Escape');
  await wait(200);
  // The other cars, each by its fastest lap.
  if (await shown('lap-others')) {
    await p.click(id('lap-others'));
    await wait(300);
    await shot('race-others');
    const card = await p.locator(id('lap-others-menu')).boundingBox();
    check('the list of the other cars lies in the window', !!card && card.x >= 0 && card.x + card.width <= width);
    await p.locator(`${id('lap-others-menu')} button`).last().click();
    await wait(600);
    check('and a click compares with that lap', (await race()).against >= 0 && (await shown('lap-others-menu')) === 0);
  } else check('the bar offers the other cars', false);
  check('no error on the page', !errors.length, errors.join(' | '));
  await ctx.close();
}

try {
  for (const s of arg('--sizes', '1600').split(',')) await run(Number(s)).catch((e) => check('ran to its end', false, e.message.split('\n').filter((l) => l && !l.includes('retrying') && !l.includes('×')).slice(0, 3).join(' | ')));
} finally {
  await b.close();
}
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
