/**
 * "Find what stands out" and Ask in the new layout (top bar, rail at the right), by real clicks on made-up matches:
 * the list on Analyse, a finding shown with its bar over the view, the progress, nothing found, Ask off, its set-up and
 * an answer whose number opens the count it comes from. Everything has to be inside the window, with no old sidebar.
 *
 *   node tools/check-standout-docks.mjs [url] [--gpu] [--lang de] [--width 1366] [--shots DIR] [--only Ask]
 *
 * --only runs the steps whose name has these words: a second look at one part on a busy machine.
 */
import { chromium } from './browser-guard.mjs';
import { mkdirSync } from 'node:fs';
import { createServer } from 'node:http';

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
};
const url = process.argv.find((a) => a.startsWith('http')) ?? 'http://127.0.0.1:5273/';
const lang = arg('lang', 'en');
const width = Number(arg('width', 1366));
const dir = arg('shots', null);
const only = arg('only', '');
if (dir) mkdirSync(dir, { recursive: true });

const service = createServer(async (req, res) => {
  const head = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
  if (req.method === 'OPTIONS') return res.writeHead(204, head).end();
  let text = '';
  for await (const c of req) text += c;
  const body = JSON.parse(text);
  const tool = body.messages.find((m) => m.role === 'tool');
  const laps = body.tools?.some((x) => x.function.name === 'race_corners');
  const call = (index, name, args) => ({ index, id: `c${index}`, type: 'function', function: { name, arguments: JSON.stringify(args) } });
  let delta = { tool_calls: laps ? [call(0, 'race_corners', {})] : [call(0, 'count', { by: 'weapon' }), call(1, 'set_filter', { column: 'weapon', values: ['crossbow'] })] };
  if (tool) {
    const lines = JSON.parse(tool.content).result;
    const bow = lines.find((r) => r.label === 'crossbow');
    // Laps: the corner that costs the most.
    const worst = lines.filter((r) => r.label !== 'total' && r.lost > 0).sort((a, b) => b.lost - a.lost)[0];
    if (bow) delta = { content: lang === 'de' ? `Die Armbrust (crossbow) hat die meisten Abschüsse: ${bow.kills}.` : `The crossbow has the most knock-outs: ${bow.kills}.` };
    else delta = { content: lang === 'de' ? `Am meisten Zeit geht in ${worst.label} verloren: ${String(worst.lost).replace('.', ',')} s.` : `Most time is lost in ${worst.label}: ${worst.lost} s.` };
  }
  res.writeHead(200, { ...head, 'content-type': 'text/event-stream' });
  res.end(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: tool ? 'stop' : 'tool_calls' }] })}\n\ndata: [DONE]\n\n`);
});
await new Promise((r) => service.listen(0, '127.0.0.1', r));

const browser = await chromium.launch({
  args: [
    '--renderer-process-limit=2',
    '--num-raster-threads=2',
    '--host-resolver-rules=MAP *.workers.dev ~NOTFOUND',
    ...(process.argv.includes('--gpu') ? ['--use-angle=d3d11', '--ignore-gpu-blocklist'] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']),
  ],
});
let failed = 0;
const errors = [];
const context = await browser.newContext({ viewport: { width, height: width < 1500 ? 768 : 950 } });
await context.addInitScript((l) => localStorage.setItem('heat3d.language', l), lang);
const page = await context.newPage();
page.setDefaultTimeout(30_000);
page.on('pageerror', (e) => errors.push(String(e)));
const expect = (cond, what) => {
  if (!cond) throw new Error(what);
};
const shot = async (name) => {
  if (dir) await page.screenshot({ path: `${dir}/standout-${name}-${width}-new${lang === 'en' ? '' : `-${lang}`}.png` }).catch(() => console.log(`     no picture of ${name}`));
};
async function step(name, fn) {
  if (only && !name.includes(only)) return;
  try {
    const r = await fn();
    console.log(`ok   ${name}${r ? `: ${r}` : ''}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}: ${e instanceof Error ? e.message : e}`);
    await shot(`fail-${failed}`);
  }
}
const inside = async (at, what) => {
  const b = await at.boundingBox();
  expect(b && b.x >= 0 && b.y >= 0 && b.x + b.width <= width + 1, `${what} is not inside the window: ${JSON.stringify(b)}`);
};
const load = (matches, plant) =>
  page.evaluate(
    async ([m, p]) => {
      const { synthMatches, ALL_PLANTS } = await import('/src/insights/standout.synth.ts');
      globalThis.__3dheat.useStore.getState().setDataset(synthMatches({ matches: m, seed: p ? 11 : 3, plant: p ? ALL_PLANTS : {} }));
    },
    [matches, plant],
  );
const store = () =>
  page.evaluate(async () => {
    const s = (await globalThis.__3dheat.modules['insights/store']()).useInsights.getState();
    return { running: s.running, n: s.report?.insights.length ?? -1, all: s.progress?.all ?? 0 };
  });
const until = async (ok, ms, what) => {
  for (const end = Date.now() + ms; Date.now() < end; await page.waitForTimeout(100)) if (ok(await store())) return;
  throw new Error(what);
};
const section = page.locator('.ins');
const find = section.getByTestId('ins-run').first();
const ask = page.getByTestId('ask-page');

try {
  await page.goto(`${url}?layout=docks`, { waitUntil: 'load', timeout: 240_000 });
  await page.waitForFunction(() => !!globalThis.__3dheat_engine && !!globalThis.__3dheat, null, { timeout: 240_000 });
  // The notice of a first start answered, as a user does.
  await page
    .locator('[data-testid=crash-first] button')
    .first()
    .click({ timeout: 8000 })
    .catch(() => {});

  await step('the new layout, Analyse open, the section in it', async () => {
    await load(60, true);
    await page.waitForTimeout(1500);
    expect((await page.locator('html').getAttribute('data-layout')) === 'docks', 'not the new layout');
    await page.locator('[data-usage="page:analyse"]').click();
    if (!(await find.isVisible().catch(() => false))) await page.locator('[data-usage="analyse:standsOut"]').click();
    await find.waitFor();
    await inside(find, 'the button');
  });
  await step('the findings', async () => {
    await find.click();
    await until((s) => !s.running && s.n >= 0, 240_000, 'still looking');
    await section.locator('.ins-item').first().waitFor();
    await section.locator('.ins-item').first().scrollIntoViewIfNeeded();
    await inside(section.locator('.ins-item').first(), 'the first finding');
    expect((await section.locator('.ins-no').first().innerText()) === '1', 'the list does not begin with number 1');
    expect(!/\b[pq] ?[<=0-9]/.test(await section.innerText()), 'a p or q in plain sight');
    await shot('findings');
    return `${(await store()).n}`;
  });
  await step('a finding shown, its bar over the view', async () => {
    await section.locator('.ins-item .ins-head').first().click();
    await page.locator('.ins-viewbar').waitFor();
    await page.waitForTimeout(2500);
    await inside(page.locator('.ins-viewbar'), 'the bar');
    await shot('shown');
    const said = (await page.locator('.ins-viewbar').innerText()).replace(/\s+/g, ' ');
    await page.locator('.ins-viewbar-back').click();
    return said.slice(0, 90);
  });
  await step('the progress while it looks', async () => {
    await load(400, true);
    await page.waitForTimeout(3000);
    await find.click();
    await until((s) => s.running && s.all > 0.1, 60_000, 'no progress');
    await section.locator('.ins-progress').waitFor();
    await shot('looking');
    await section.locator('.ins-search button').first().click();
    await until((s) => !s.running, 10_000, 'Cancel did not end it');
  });
  await step('nothing found is said', async () => {
    await load(60, false);
    await page.waitForTimeout(1500);
    await find.click();
    await until((s) => !s.running && s.n === 0, 240_000, 'something was found in chance');
    await page.waitForTimeout(300);
    await shot('nothing');
  });
  await step('Ask in the rail: off, set up, an answer with a number to click', async () => {
    await load(20, true);
    await page.getByTestId('page-ask').click();
    await ask.locator('.ask-setup').waitFor();
    await shot('ask-off');
    await ask.locator('.ask-setup').click();
    await inside(ask.locator('.ins-ai-dialog'), 'the set-up');
    expect(!(await ask.locator('.ins-ai-dialog input[type=url]').isVisible()), 'it begins with the form');
    await shot('ask-setup');
    await ask.getByTestId('ai-anthropic').click();
    expect(await ask.getByTestId('ai-connect').isDisabled(), 'connects without a key');
    await inside(ask.getByTestId('ai-connect'), 'the Connect button');
    await shot('ask-setup-key');
    await ask.locator('.ins-ai-more > summary').click();
    await ask.locator('.ins-ai-dialog select').first().selectOption('custom');
    await ask.locator('.ins-ai-dialog input[list]').fill('my-model');
    await ask.locator('.ins-ai-dialog input[type=url]').fill(`http://127.0.0.1:${service.address().port}/v1`);
    await ask.getByTestId('ai-use').click();
    await ask.locator('textarea').fill(lang === 'de' ? 'Welche Waffe hat die meisten Abschüsse?' : 'Which weapon has the most knock-outs?');
    await ask.locator('textarea').press('Enter');
    await ask.locator('.ask-waiting').scrollIntoViewIfNeeded();
    await shot('ask-first');
    await ask.locator('.ask-waiting button.primary').click();
    await ask.locator('.ask-number').first().click();
    await ask.locator('.ask-counted tr.on').waitFor();
    await inside(ask.locator('.ask-counted'), 'the counted table');
    await inside(ask.locator('.ask-counted th').last(), 'its last column');
    await page.waitForTimeout(800);
    await shot('ask-answer');
    return (await ask.locator('.ask-text').innerText()).trim();
  });
  await step('Ask about laps: its three questions, and the corner that costs the most', async () => {
    await page.evaluate(async () => {
      const { DEMO_CARS, syntheticLap } = await import('/src/race/synthetic.ts');
      const { useStore } = globalThis.__3dheat;
      const { useRaceStore } = await globalThis.__3dheat.modules['state/raceStore']();
      useStore.getState().setDataset(null);
      useRaceStore.getState().addLaps([syntheticLap(DEMO_CARS[0], {}, 'one'), syntheticLap(DEMO_CARS[0], { brakeEarly: { corner: 2, metres: 40 }, overslow: { corner: 4, factor: 0.88 } }, 'two')]);
    });
    await page.waitForTimeout(1500);
    if (!(await ask.isVisible().catch(() => false))) await page.getByTestId('page-ask').click();
    // The talk about the matches stays until a new one is begun.
    await ask.getByRole('button', { name: lang === 'de' ? 'Neues Gespräch' : 'New talk' }).click();
    const ideas = ask.locator('.ask-ideas button');
    await ideas.first().waitFor();
    expect((await ideas.count()) === 3, `${await ideas.count()} questions`);
    await shot('ask-laps-first');
    await ideas.first().click();
    const go = ask.locator('.ask-waiting button.primary');
    await Promise.race([go.waitFor().then(() => go.click()), ask.locator('.ask-number').last().waitFor()]);
    await ask.locator('.ask-number').last().click();
    await ask.locator('.ask-counted tr.on').last().waitFor();
    await inside(ask.locator('.ask-counted th').last(), 'its last column');
    await page.waitForTimeout(800);
    await shot('ask-laps');
    return (await ask.locator('.ask-text').last().innerText()).trim();
  });
  await step('no page errors', async () => expect(!errors.length, errors.slice(0, 3).join(' | ')));
} finally {
  await browser.close();
  service.closeAllConnections();
  service.close();
}
console.log(failed ? `${failed} step(s) failed` : 'all steps ok');
process.exit(failed ? 1 : 0);
