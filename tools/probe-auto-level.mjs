/**
 * The level under a plain table, picked by itself (autoLevel.tsx): a converted CS2 match table names its map
 * only in its `map` column and its game only in its `heat3d` hints, and the level of that map must arrive
 * without the user choosing it (was: "wanted map null", no level). In a real browser on the dev server, with
 * the levels folder's catalogue; pass/fail per step, exit code 1 on any failure.
 *
 *   npx vite --port 5291 --strictPort        (another shell)
 *   node tools/probe-auto-level.mjs <match.parquet> <expected level name> [url]
 *
 * Screenshots go to $PROBE_OUT (default: the OS temp folder). Only one browser at a time on this machine:
 * hold the GPU lock (work/agent-rules.md).
 */
import { chromium } from './browser-guard.mjs';
import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const [file, expected, url = 'http://127.0.0.1:5291/'] = process.argv.slice(2);
if (!file || !expected) {
  console.log('usage: node tools/probe-auto-level.mjs <match.parquet> <expected level name> [url]');
  process.exit(2);
}
const OUT = process.env.PROBE_OUT ?? path.join(tmpdir(), 'probe-auto-level');
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({ args: ['--use-angle=d3d11', '--ignore-gpu-blocklist', '--renderer-process-limit=2', '--num-raster-threads=2'] });
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
let failed = 0;
async function step(name, fn) {
  try {
    const note = await fn();
    console.log(`ok   ${name}${note ? ` - ${note}` : ''}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}: ${e instanceof Error ? e.message.split('\n')[0] : e}`);
    await page.screenshot({ path: path.join(OUT, `fail-${failed}.png`) }).catch(() => {});
  }
}
const expect = (cond, what) => {
  if (!cond) throw new Error(what);
};
const auto = () =>
  page.evaluate(async () => {
    const m = await globalThis.__3dheat.modules['ui/panels/autoLevel']();
    const s = m.useAutoLevel.getState();
    return { wanted: s.wanted, status: s.status, level: s.level, reading: !!s.reading, error: s.error, now: globalThis.__3dheat.useStore.getState().level?.name ?? null };
  });

try {
  await page.goto(url, { timeout: 240_000 });
  await page.waitForFunction(() => !!globalThis.__3dheat_engine && !!globalThis.__3dheat, null, { timeout: 240_000 });

  await step('open the table as a first-time user does (Open files, Load)', async () => {
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: /Open files/ }).first().click({ timeout: 20_000 });
    await (await chooser).setFiles([file]);
    await page.waitForTimeout(2500);
    const load = page.locator('button.primary').filter({ hasText: /^(Load|Load file)$/ });
    if (await load.count()) await load.first().click();
    await page.waitForFunction(() => (globalThis.__3dheat.useStore.getState().dataset?.count ?? 0) > 0, null, { timeout: 240_000 });
    return `${await page.evaluate(() => globalThis.__3dheat.useStore.getState().dataset.count)} rows`;
  });

  await step('the table says its game and map', async () => {
    const end = Date.now() + 15_000;
    let a = await auto();
    while (a.reading && Date.now() < end) {
      await page.waitForTimeout(250);
      a = await auto();
    }
    // A map named with its folder (World of Warships: `spaces/44_Path_warrior`) is matched by its last part too.
    const map = a.wanted?.map?.toLowerCase() ?? '';
    expect(map === expected.toLowerCase() || map.split(/[\\/]/).pop() === expected.toLowerCase(), `wanted ${JSON.stringify(a.wanted)}`);
    return JSON.stringify(a.wanted);
  });

  await step(`the level ${expected} arrives by itself`, async () => {
    await page.waitForFunction(() => !!globalThis.__3dheat.useStore.getState().level, null, { timeout: 240_000 });
    const a = await auto();
    expect(a.status === 'loaded' && a.level === a.now, `auto ${JSON.stringify(a)}`);
    expect(new RegExp(expected, 'i').test(a.now ?? ''), `level ${a.now}`);
    await page.waitForTimeout(1500);
    await page.screenshot({ path: path.join(OUT, 'auto-level.png') });
    return a.now;
  });
} finally {
  await browser.close();
}
console.log(failed ? `${failed} step(s) failed` : 'all steps passed');
process.exit(failed ? 1 : 0);
