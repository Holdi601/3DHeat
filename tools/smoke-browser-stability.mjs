/**
 * Smoke test of the browser's stability pieces (FB12-R stability), in a real browser, pass/fail:
 *
 * - kept file handles: data loaded from a folder handle (the Origin Private File System stands in for a picked folder:
 *   automation cannot click the browser's own picker) comes back by itself after a reload;
 * - a browser without File System Access says plainly that files need picking again;
 * - the freeze watchdog: a page held for 18 s reports a freeze when it answers again and offers a reload; a page closed
 *   while stuck is reported by the next page, which says so;
 * - no report names the file or its folder, and nothing is sent (sending is switched off here).
 *
 * Needs a dev server: `npx vite --port 5297 --strictPort`, then
 *
 *   node tools/smoke-browser-stability.mjs [http://127.0.0.1:5297/?backend=webgl2]
 */
import { chromium } from './browser-guard.mjs';

const url = process.argv.slice(2).find((a) => a.startsWith('http')) ?? 'http://127.0.0.1:5297/?backend=webgl2';
const CSV_NAME = 'stability-sample-5531.csv';
const ROWS = 24_000;
const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` - ${detail}` : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function sample() {
  const rows = ['t,player,x,y,z'];
  for (let i = 0; i < 1200; i++)
    for (let p = 0; p < 20; p++) {
      const a = i / 60 + p;
      rows.push(`${(i / 10).toFixed(1)},p${p},${(Math.cos(a) * (50 + p * 5)).toFixed(2)},${(Math.sin(a) * (50 + p * 5)).toFixed(2)},${(p % 3).toFixed(1)}`);
    }
  return rows.join('\n') + '\n';
}

const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--renderer-process-limit=2', '--num-raster-threads=2'],
});
/** Reports are kept, never sent, and the first-start line is answered. */
const quiet = () =>
  localStorage.getItem('heat3d.crash.settings') || localStorage.setItem('heat3d.crash.settings', JSON.stringify({ send: false, told: true }));

const rowsOf = (p) => p.evaluate(() => globalThis.__3dheat?.useStore.getState().dataset?.count ?? 0).catch(() => 0);
async function waitRows(p, ms) {
  const t0 = Date.now();
  let n = 0;
  while (Date.now() - t0 < ms) {
    n = await rowsOf(p);
    if (n > 0) return n;
    await sleep(500);
  }
  return n;
}
async function ready(p) {
  await p.goto(url, { waitUntil: 'domcontentloaded' });
  await p.waitForFunction(() => !!globalThis.__3dheat?.modules, null, { timeout: 60_000 });
}
/** Whether an element shows within `ms` (Playwright's isVisible does not wait). */
const shown = (p, sel, ms) => p.locator(sel).waitFor({ state: 'visible', timeout: ms }).then(() => true, () => false);
const reportsOf = (p) => p.evaluate(() => JSON.parse(localStorage.getItem('heat3d.crash.reports') ?? '[]')).catch(() => []);

try {
  // ------------------------------------------------------------ kept handles: back by themselves after a reload
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 860 } });
  await ctx.addInitScript(quiet);
  let p = await ctx.newPage();
  await ready(p);
  await p.evaluate(
    async ({ name, text }) => {
      const root = await navigator.storage.getDirectory();
      const dir = await root.getDirectoryHandle('smoke-data', { create: true });
      const fh = await dir.getFileHandle(name, { create: true });
      const w = await fh.createWritable();
      await w.write(text);
      await w.close();
      const m = await globalThis.__3dheat.modules['data/fileHandles']();
      const files = await m.walkHandle(dir);
      m.noteRoot(files, dir);
      (await globalThis.__3dheat.modules['ui/panels/OpenData']()).showLoadGroup();
      await new Promise((r) => setTimeout(r, 500));
      (await globalThis.__3dheat.modules['session/dataRefs']()).handPicked(files, true);
    },
    { name: CSV_NAME, text: sample() },
  );
  const first = await waitRows(p, 90_000);
  check('the folder pick loads', first === ROWS, `${first} rows`);
  // The workspace is kept every 10 s; the handles when the data is loaded.
  await sleep(12_000);
  const kept = await p.evaluate(async () => (await (await globalThis.__3dheat.modules['data/fileHandles']()).keptHandles())?.paths ?? []);
  check('the loaded file is kept by its folder handle', kept.length === 1 && kept[0].endsWith(CSV_NAME), JSON.stringify(kept));
  await p.reload({ waitUntil: 'domcontentloaded' });
  await p.waitForFunction(() => !!globalThis.__3dheat?.modules, null, { timeout: 60_000 });
  const back = await waitRows(p, 90_000);
  check('after a reload the data is back by itself', back === ROWS, `${back} rows`);

  // ------------------------------------------------------------ freeze: answers again
  await sleep(3000);
  await p.evaluate(() => {
    const t = Date.now();
    while (Date.now() - t < 18_000);
  });
  const notice = await shown(p, '[data-testid=freeze-notice]', 10_000);
  check('a page held for 18 s shows the freeze notice', notice);
  check('the notice offers a reload', await p.locator('[data-testid=freeze-reload]').isVisible().catch(() => false));
  await sleep(1000);
  const stalled = (await reportsOf(p)).find((r) => r.report?.kind === 'freeze' && r.report.exception?.type === 'PageStalled');
  check('it writes a freeze report', !!stalled, stalled?.report.exception.message);

  // ------------------------------------------------------------ freeze: closed while stuck
  void p
    .evaluate(() => {
      const t = Date.now();
      while (Date.now() - t < 60_000);
    })
    .catch(() => {});
  await sleep(22_000);
  await p.close({ runBeforeUnload: false });
  p = await ctx.newPage();
  await ready(p);
  const ended = await shown(p, '[data-testid=freeze-notice]', 20_000);
  check('the next page says the last one stopped responding', ended);
  await sleep(1000);
  const dead = (await reportsOf(p)).find((r) => r.report?.kind === 'freeze' && r.report.exception?.type === 'PageUnresponsive');
  check('it reports the page that ended stuck', !!dead, dead?.report.exception.message);
  const all = await reportsOf(p);
  const text = JSON.stringify(all);
  check('no report names the file or its folder', all.length > 0 && !text.includes('stability-sample') && !text.includes('smoke-data'), `${all.length} reports`);
  check('nothing was sent (sending off)', all.every((r) => r.issue === null));
  await ctx.close();

  // ------------------------------------------------------------ no File System Access: said plainly
  const old = await browser.newContext({ viewport: { width: 1400, height: 860 } });
  await old.addInitScript(quiet);
  await old.addInitScript(() => {
    delete window.showOpenFilePicker;
    delete window.showDirectoryPicker;
  });
  p = await old.newPage();
  await ready(p);
  await p.evaluate(
    async ({ name, text }) => {
      const f = new File([text], name);
      (await globalThis.__3dheat.modules['ui/panels/OpenData']()).showLoadGroup();
      await new Promise((r) => setTimeout(r, 500));
      (await globalThis.__3dheat.modules['session/dataRefs']()).handPicked([{ file: f, relativePath: name }], true);
    },
    { name: CSV_NAME, text: sample() },
  );
  check('a plain pick loads', (await waitRows(p, 90_000)) === ROWS);
  await sleep(12_000);
  await p.reload({ waitUntil: 'domcontentloaded' });
  await p.waitForFunction(() => !!globalThis.__3dheat?.modules, null, { timeout: 60_000 });
  const said = await shown(p, '[data-testid=reopen-unsupported]', 30_000);
  check('after a reload the data panel says the files need picking again', said);
  await old.close();
} catch (e) {
  check('the run finished', false, e.message);
} finally {
  await browser.close();
}
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
