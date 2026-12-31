/**
 * Ask (docs/assistant.md) in the desktop app, where the request is made by the app and not by the page: a made-up
 * match file opened as a user does, Ask set up with a made-up model server on this PC, the first question held until
 * the user has seen what goes out, the steps, the answer, a number clicked, everything taken back.
 *
 *   node tools/smoke-app-ask.mjs --exe <dir>/3dheat-app.exe [--out DIR] [--real]
 *
 * A built page in `web/` beside the exe is used instead of the one inside it (a page newer than the app).
 * --real: afterwards three questions to the model server set up for this computer (`local_llm_url`,
 * `local_llm_model`, `local_llm_auth_token`); its address and token are never printed. No key is ever stored: the
 * made-up server needs none, and the computer's own is read by the app from the environment.
 *
 * The window is hidden. Windows; hold the GPU lock (agent rules).
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { loadFiles, processMemory, sleep, startApp } from './app-page.mjs';

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
};
const EXE = path.resolve(arg('exe', path.join(process.env.CARGO_TARGET_DIR ?? 'native/target', 'release', '3dheat-app.exe')));
const OUT = path.resolve(arg('out', path.join(process.env.TEMP ?? '.', 'heat3d-app-ask')));
const REAL = process.argv.includes('--real');
const MOST_MB = 8000;
if (!existsSync(EXE)) throw new Error(`no app at ${EXE}`);
for (const d of ['levels', 'packs']) mkdirSync(path.join(OUT, d), { recursive: true });

// ---------------------------------------------------------------- the made-up matches
const WEAPONS = ['crossbow', 'crossbow', 'crossbow', 'dagger', 'dagger', 'sling'];
const kills = {};
const RED_DIES = { x: 300, z: 300 };
function sample() {
  const rows = ['match,t,player,team,event,weapon,x,y,z'];
  for (let m = 0; m < 6; m++)
    for (let i = 0; i < 300; i++) {
      for (let p = 0; p < 10; p++) {
        const a = i / 40 + p;
        rows.push(`m${m},${i},Zorblax${p},${p < 5 ? 'Red' : 'Blue'},position,,${(200 + Math.cos(a) * (60 + p * 9)).toFixed(1)},0,${(200 + Math.sin(a) * (60 + p * 9)).toFixed(1)}`);
      }
      if (i % 5) continue;
      const n = i / 5 + m;
      const weapon = WEAPONS[n % WEAPONS.length];
      const red = n % 2 === 0;
      const at = red ? [120 + (n % 9), 120 + (n % 7)] : [RED_DIES.x + (n % 9), RED_DIES.z + (n % 7)];
      kills[weapon] = (kills[weapon] ?? 0) + 1;
      rows.push(`m${m},${i},Zorblax${red ? n % 5 : 5 + (n % 5)},${red ? 'Red' : 'Blue'},kill,${weapon},${at[0] + 20},0,${at[1]}`);
      rows.push(`m${m},${i},Zorblax${red ? 5 + (n % 5) : n % 5},${red ? 'Blue' : 'Red'},death,${weapon},${at[0]},0,${at[1]}`);
    }
  const file = path.join(OUT, 'ask-sample.csv');
  writeFileSync(file, rows.join('\n') + '\n');
  return file;
}

// ---------------------------------------------------------------- the made-up service
const got = [];
const service = createServer(async (req, res) => {
  let text = '';
  for await (const c of req) text += c;
  got.push({ text, key: req.headers.authorization });
  const { messages } = JSON.parse(text);
  const tools = messages.filter((m) => m.role === 'tool');
  const call = (i, name, args) => ({ index: i, id: `c${i}`, type: 'function', function: { name, arguments: JSON.stringify(args) } });
  let delta;
  if (!tools.length) delta = { tool_calls: [call(0, 'count', { by: 'weapon' }), call(1, 'set_filter', { column: 'weapon', values: ['crossbow'] })] };
  else {
    const row = JSON.parse(tools[0].content).result.find((r) => r.label === 'crossbow');
    delta = { content: `The crossbow has ${row.kills} kills. Last year it was 912345.` };
  }
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  res.end(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: delta.tool_calls ? 'tool_calls' : 'stop' }] })}\n\ndata: [DONE]\n\n`);
});
await new Promise((r) => service.listen(0, '127.0.0.1', r));

// ---------------------------------------------------------------- the app
let failed = 0;
let page = null;
async function step(name, fn) {
  try {
    const r = await fn();
    console.log(`ok   ${name}${r ? `: ${r}` : ''}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}: ${e instanceof Error ? e.message : e}`);
    await page?.screenshot({ path: path.join(OUT, `fail-${failed}.png`) }).catch(() => {});
  }
}
const expect = (cond, what) => {
  if (!cond) throw new Error(what);
};

const errors = [];
const app = await startApp({
  exe: EXE,
  out: OUT,
  port: 5397,
  cdpPort: 9371,
  args: '--renderer-process-limit=2 --num-raster-threads=2',
  env: { HEAT3D_LEVELS: path.join(OUT, 'levels'), HEAT3D_FIGURE_PACK: path.join(OUT, 'packs'), HEAT3D_MODEL_PACK: path.join(OUT, 'packs') },
  onError: (e) => errors.push(e),
});
const watch = setInterval(async () => {
  const mb = Object.values(await processMemory(app.pid)).reduce((a, b) => a + b, 0);
  if (mb < MOST_MB) return;
  console.log(`FAIL the app takes ${mb} MB: closed`);
  await app.close();
  process.exit(1);
}, 5000);
try {
  page = app.page;
  page.setDefaultTimeout(30_000);
  const win = page.locator('.ask-window, .ask-page');
  const button = (name) => win.getByRole('button', { name, exact: true });
  const filters = () => page.evaluate(() => JSON.stringify(globalThis.__3dheat.useStore.getState().filters));
  const shot = (name) => page.screenshot({ path: path.join(OUT, `${name}.png`) }).catch(() => console.log(`     no picture of ${name}`));
  const idle = async (ms = 60_000) => {
    await sleep(400);
    await button('Stop').waitFor({ state: 'detached', timeout: ms });
    await sleep(300);
  };
  const ask = async (q) => {
    await win.locator('textarea').fill(q);
    await win.locator('textarea').press('Enter');
  };
  /** The service of this test, set by hand. */
  const other = async () => {
    await win.locator('.ins-ai-more > summary').click();
    await win.locator('.ins-ai-dialog select').first().selectOption('custom');
    await win.locator('.ins-ai-dialog input[type=url]').fill(`http://127.0.0.1:${service.address().port}/v1`);
    await win.locator('.ins-ai-dialog input[list]').fill('made-up');
    await win.getByTestId('ai-use').click();
  };

  await step('made-up matches opened from a file', async () => (await loadFiles(page, [sample()], 120_000)).card.slice(0, 80));
  await step('Ask from "Find anything", switched off, set up', async () => {
    await page.keyboard.press('Control+K');
    await page.locator('.palette-input input').fill('ask the assistant');
    await sleep(300);
    await page.keyboard.press('Enter');
    await win.waitFor();
    await button('Connect an assistant').click();
    await other();
    await win.locator('textarea').waitFor();
    expect(!got.length, 'something went out');
  });
  if (failed) throw new Error('not set up: the rest would go to a real service');

  const was = await filters();
  await step('the first question is held and holds no name', async () => {
    await ask('What does Zorblax1 do with his weapon?');
    await button('Send').waitFor();
    const text = await win.locator('.ask-waiting pre').textContent();
    expect(text.includes('Data summary') && !/Zorblax/.test(text), text.slice(0, 200));
    expect(!got.length, 'it was sent already');
  });
  await step('the app sends it, the steps run, the answer keeps counted numbers only', async () => {
    await button('Send').click();
    await idle();
    const text = await win.locator('.ask-one .ask-text').last().innerText();
    expect(got.length >= 2 && got.every((g) => !/Zorblax/.test(g.text) && !g.key), 'a name or a key went out');
    expect(text.replace(/\D/g, '') === String(kills.crossbow), `${text} (counted here: ${kills.crossbow})`);
    expect((await filters()) !== was, 'no filter');
    await shot('answer');
    return text;
  });
  await step('a number opens the step it was counted in', async () => {
    await win.locator('.ask-number').first().click();
    const line = await win.locator('.ask-counted tr.on').innerText();
    expect(line.includes('crossbow') && line.includes(String(kills.crossbow)), line);
    await shot('number');
  });
  await step('all of it taken back', async () => {
    await win.getByRole('button', { name: /^Undo all/ }).click();
    await sleep(1000);
    expect((await filters()) === was, await filters());
  });
  if (REAL) {
    await step("the computer's own model server is offered", async () => {
      await win.locator('.ask-foot button').first().click();
      await win.getByTestId('ai-own').click();
      await win.getByTestId('ai-connect').click();
      await win.locator('.ins-ai-dialog').waitFor({ state: 'detached' });
    });
    // Where the camera looks on the ground, against the place the file was made with (its rows' x and z).
    const looksAt = async (x, z) => {
      await sleep(1500);
      const { position: p, forward: f } = await page.evaluate(() => globalThis.__3dheat_engine.cameraPose());
      const k = f.y < 0 ? p.y / -f.y : 0;
      const off = Math.hypot(p.x + f.x * k - x, p.z + f.z * k - z);
      expect(off < 40, `the camera looks ${off.toFixed(0)} away from the place`);
    };
    if (!failed)
      for (const [q, right] of [
        ['Which weapon has the most kills, and how many?', (t) => expect(/crossbow/i.test(t) && t.includes(String(kills.crossbow)), t)],
        ['Show me where the Red team dies most.', () => looksAt(304, 303)],
        ['Wo macht die Armbrust (crossbow) ihre meisten Kills?', () => looksAt(144, 123)],
      ])
        await step(`the real model: ${q}`, async () => {
          const t0 = Date.now();
          await ask(q);
          // Another service: the first question to it is held too.
          const held = button('Send').waitFor({ timeout: 2000 });
          if (await held.then(() => true).catch(() => false)) await button('Send').click();
          await sleep(500);
          const one = win.locator('.ask-one').last();
          await one.locator('.ask-step').first().waitFor({ timeout: 120_000 });
          const first = (Date.now() - t0) / 1000;
          await idle(400_000);
          const text = await one.locator('.ask-text').innerText();
          await shot(`real-${q.split(' ')[0].toLowerCase()}`);
          console.log(`     ${text.replace(/\s+/g, ' ')}`);
          expect(text, 'no answer');
          await right(text);
          return `first step ${first.toFixed(1)} s, answer ${((Date.now() - t0) / 1000).toFixed(0)} s`;
        });
  }
  await step('no page errors', async () => expect(!errors.length, errors.slice(0, 5).join(' | ')));
} catch (e) {
  failed++;
  console.log(`FAIL ${e instanceof Error ? e.message : e}`);
  await page?.screenshot({ path: path.join(OUT, 'fail.png') }).catch(() => {});
} finally {
  clearInterval(watch);
  await app.close();
  service.closeAllConnections();
  service.close();
}
console.log(failed ? `${failed} step(s) failed` : 'all steps ok');
process.exit(failed ? 1 : 0);
