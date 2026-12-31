/**
 * "Reports" end to end in a browser: the button in the top bar, a report with its list of contents, the ZIP read back
 * (what is in it, no names, no match file), the answer and its number, a reply, no connection and a relay from before
 * reports by hand, pause and going on after a reload, deletion. The relay is `src/reports/fakeRelay.ts`: every request
 * is answered here, nothing leaves the PC. Screenshots at 1366 and 1600 px in English and German with SMOKE_SHOTS=<folder>.
 *
 *   node tools/smoke-reports.mjs [port]   (default 5311; starts and stops its own dev server)
 */
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { freemem } from 'node:os';
import { join, resolve } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { chromium } from 'playwright';
import { FakeRelay } from '../src/reports/fakeRelay.ts';

const REPO = resolve(import.meta.dirname, '..');
const PORT = Number(process.argv[2] ?? 5311);
const URL_ = `http://127.0.0.1:${PORT}`;
const SCRATCH = join(REPO, 'tools', '.smoke', 'reports');
const SHOTS = process.env.SMOKE_SHOTS ?? '';
const NEED_FREE_GB = Number(process.env.SMOKE_NEED_FREE_GB ?? 12);
const BROWSER_LIMIT_GB = Number(process.env.SMOKE_BROWSER_LIMIT_GB ?? 6);
if (freemem() < NEED_FREE_GB * 2 ** 30) {
  console.log(`skipped: ${(freemem() / 2 ** 30).toFixed(1)} GB free, ${NEED_FREE_GB} GB needed (SMOKE_NEED_FREE_GB)`);
  process.exit(2);
}
rmSync(SCRATCH, { recursive: true, force: true });
mkdirSync(join(SCRATCH, 'levels'), { recursive: true });
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

let failed = 0;
async function step(name, fn) {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}: ${e instanceof Error ? e.message.slice(0, 600) : e}`);
  }
}
const expect = (cond, what) => {
  if (!cond) throw new Error(what);
};

function unzip(b) {
  const out = {};
  let at = b.readUInt32LE(b.length - 6);
  for (let n = b.readUInt16LE(b.length - 12); n > 0; n--) {
    const name = b.readUInt16LE(at + 28);
    const local = b.readUInt32LE(at + 42);
    const from = local + 30 + b.readUInt16LE(local + 26);
    const raw = b.subarray(from, from + b.readUInt32LE(at + 20));
    out[b.subarray(at + 46, at + 46 + name).toString()] = b.readUInt16LE(at + 10) === 8 ? inflateRawSync(raw) : raw;
    at += 46 + name;
  }
  return out;
}

const vite = spawn(process.execPath, [join(REPO, 'node_modules', 'vite', 'bin', 'vite.js'), '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'], {
  cwd: REPO,
  env: { ...process.env, HEAT3D_LEVELS: join(SCRATCH, 'levels'), HEAT3D_FIGURE_PACK: join(SCRATCH, 'none'), HEAT3D_MODEL_PACK: join(SCRATCH, 'none') },
  stdio: ['ignore', 'pipe', 'pipe'],
  windowsHide: true,
});
let log = '';
for (const s of [vite.stdout, vite.stderr]) s.on('data', (d) => (log += d));
for (const until = Date.now() + 180_000; ; ) {
  if ((await fetch(URL_).catch(() => null))?.ok) break;
  if (Date.now() > until || vite.exitCode !== null) throw new Error(`dev server did not start:\n${log.slice(-2000)}`);
  await new Promise((r) => setTimeout(r, 500));
}

const MARK = `--smoke-reports-${process.pid}`;
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--renderer-process-limit=2', '--num-raster-threads=2', '--host-resolver-rules=MAP *.workers.dev ~NOTFOUND', MARK] });
const watchdog = setInterval(() => {
  if (process.platform !== 'win32') return;
  try {
    const ps = `(Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*${MARK}*' } | Measure-Object -Property PrivatePageCount -Sum).Sum`;
    if (Number(execFileSync('powershell.exe', ['-NoProfile', '-Command', ps], { encoding: 'utf8', windowsHide: true }).trim()) > BROWSER_LIMIT_GB * 2 ** 30) {
      failed++;
      console.log('FAIL the browser grew too large: ended');
      void browser.close().catch(() => {});
    }
  } catch {
    // Asked again.
  }
}, 5000);

const relay = new FakeRelay();
relay.part = 1500;
const allow = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type, x-heat3d-report, x-heat3d-reporter, x-heat3d-upload', 'access-control-expose-headers': 'retry-after' };
let slow = 0;

async function open(lang, layout = 'docks') {
  const context = await browser.newContext({ viewport: { width: 1366, height: 768 }, locale: lang, acceptDownloads: true });
  const page = await context.newPage();
  page.setDefaultTimeout(60_000);
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(String(e)));
  await context.route('https://*.workers.dev/**', async (route) => {
    const r = route.request();
    if (r.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: allow });
    const path = new URL(r.url()).pathname;
    if (path === '/upload-part' && slow) await new Promise((ok) => setTimeout(ok, slow));
    const a = relay.handle(r.method(), path, r.headers(), r.postDataBuffer() ?? Buffer.alloc(0));
    return (a ? route.fulfill({ status: a.status, headers: { ...allow, ...a.headers }, contentType: 'application/json', body: JSON.stringify(a.body) }) : route.abort()).catch(() => {});
  });
  await page.goto(`${URL_}/?layout=${layout}`);
  await page.waitForFunction(() => !!window.__3dheat_engine, null, { timeout: 120_000 });
  return page;
}
async function shot(page, name) {
  if (!SHOTS) return;
  for (const width of [1600, 1366]) {
    await page.setViewportSize({ width, height: width === 1366 ? 768 : 900 });
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(SHOTS, `reports-${name}-${width}.png`) });
  }
}
const id = (page, name) => page.getByTestId(name);
/** The welcome of a first start may lie over the button. */
const press = (page) => page.evaluate(() => document.querySelector('[data-testid="reports-open"]').click());
const issue = () => [...relay.issues.values()].at(-1);

try {
  const page = await open('en-US');
  await step('the button is in the top bar, in one row, without a number', async () => {
    const row = await page.evaluate(() => {
      const bar = document.querySelector('.dock-top');
      const b = document.querySelector('[data-testid="reports-open"]').getBoundingClientRect();
      return { fits: bar.scrollWidth <= bar.clientWidth, h: bar.clientHeight, w: b.width, right: b.right, count: document.querySelectorAll('.reports-count').length };
    });
    expect(row.fits && row.h < 60 && row.w > 20 && row.right <= 1366 && row.count === 0, JSON.stringify(row));
    await shot(page, 'button-en');
  });
  await step('the form lists what goes along; the match file is not ticked', async () => {
    await page.evaluate(async () => {
      window.__3dheat.load(20_000);
      const { noteDataFiles } = await import('/src/session/dataRefs.ts');
      noteDataFiles([new File(['x,y,z\n' + '1,2,3\n'.repeat(5000)], 'Jane-Doe-match.csv')]);
      console.warn('could not read Jane-Doe-match.csv at C:\\Users\\Jane\\maps from 192.168.1.9');
    });
    await press(page);
    await id(page, 'reports-list').waitFor();
    const send = await id(page, 'reports-send').boundingBox();
    expect(send && send.y + send.height <= 768, 'Send is below the edge');
    const ticks = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll('[data-testid^="reports-item-"]')].map((e) => [e.dataset.testid.slice(13), e.checked])));
    expect(ticks.logs && ticks.versions && ticks.match && ticks.matchFile === false && ticks.picture === false, JSON.stringify(ticks));
    await shot(page, 'new-en');
  });
  await step('Save ZIP: the logs without names, no match file', async () => {
    const wait = page.waitForEvent('download');
    // Behind More since DESIGN.md RA-28.
    await id(page, 'reports-more').locator('summary').click();
    await id(page, 'reports-save').click();
    const files = unzip(await import('node:fs').then(async (fs) => fs.readFileSync(await (await wait).path())));
    const all = Object.entries(files).map(([n, b]) => n + '\n' + b.toString('latin1')).join('\n');
    expect(files['logs/page.log'] && files['report.txt'] && files['match.json'] && files['frames.json'], Object.keys(files).join());
    expect(!/Jane|192\.168|maps/.test(files['logs/page.log'].toString() + files['match.json'] + files['settings/page.json']), files['logs/page.log'].toString().slice(0, 500));
    expect(!/Jane/.test(all) && !Object.keys(files).some((n) => n.startsWith('match/')), 'a name or the match file is in it');
    expect(relay.issues.size === 0, 'something was sent');
  });
  await step('sent in parts; the ZIP that arrives is whole; the thread shows it', async () => {
    await id(page, 'reports-words').fill('The heat vanished when I zoomed in on the bridge');
    await id(page, 'reports-send').click();
    await id(page, 'reports-thread').waitFor();
    await page.waitForFunction(() => /Sent/.test(document.querySelector('[data-testid="reports-mine"]')?.textContent ?? ''));
    const b = issue().body;
    const zip = Buffer.concat(Array.from({ length: b.bundle.parts }, (_, n) => Buffer.from(relay.parts.get(`${b.bundle.id}/${n}`))));
    expect(b.bundle.parts > 1 && zip.length === b.bundle.size, JSON.stringify(b.bundle).slice(0, 200));
    expect(unzip(zip)['report.txt'].toString().includes('vanished'), 'the words are not in it');
    expect((await page.locator('.reports-said b').count()) === 0, 'a report is drawn as HTML');
  });
  await step('an answer: the number on the button, read, replied to', async () => {
    relay.answer(issue().issue, 'Which map was it?');
    await page.keyboard.press('Escape');
    await page.evaluate(async () => (await import('/src/reports/store.ts')).refresh(true));
    await page.waitForFunction(() => document.querySelector('.reports-btn .reports-count')?.textContent === '1');
    await shot(page, 'number-en');
    await press(page);
    await page.getByText('Which map was it?').waitFor();
    await page.waitForFunction(() => !document.querySelector('.reports-btn .reports-count'));
    await id(page, 'reports-reply').fill('The harbour');
    await id(page, 'reports-reply-send').click();
    for (let i = 0; i < 100 && issue().thread.at(-1).text !== 'The harbour'; i++) await page.waitForTimeout(100);
    expect(issue().thread.at(-1).text === 'The harbour', 'the reply did not arrive');
    await shot(page, 'thread-en');
  });
  await step('no connection, then an old relay: kept and said; then sent after a reload', async () => {
    for (const mode of ['down', 'old']) {
      relay.mode = mode;
      await page.evaluate(async () => {
        (await import('/src/reports/client.ts')).forgetHello();
        const s = await import('/src/reports/store.ts');
        if (s.useReports.getState().list.length < 2) await s.addReport({ topic: 'wish', text: 'More colours', zip: new Blob([new Uint8Array(100_000)]) });
        await s.sendReports(true);
      });
      await id(page, 'reports-wait').waitFor();
      expect(new RegExp(mode === 'old' ? 'being updated' : 'No connection').test(await id(page, 'reports-wait').textContent()), mode);
    }
    await shot(page, 'waiting-en');
    relay.mode = 'ready';
    slow = 700;
    await page.reload();
    await page.waitForFunction(() => !!window.__3dheat_engine);
    await page.evaluate(async () => void (await import('/src/reports/store.ts')).sendReports(true));
    await press(page);
    await id(page, 'reports-tab-mine').click();
    await page.getByRole('button', { name: /More colours/ }).click();
    await page.waitForFunction(() => /Sending/.test(document.querySelector('.reports-files')?.textContent ?? ''));
    await id(page, 'reports-pause').click();
    await page.waitForTimeout(1500);
    const held = relay.parts.size;
    await page.waitForTimeout(1500);
    expect(relay.parts.size === held && relay.issues.size === 1, 'it went on while paused');
    slow = 0;
    await id(page, 'reports-pause').click();
    for (let i = 0; i < 100 && relay.issues.size < 2; i++) await page.waitForTimeout(200);
    expect(relay.issues.size === 2, 'not sent after going on');
  });
  await step('Delete my report and files: gone there and here', async () => {
    await id(page, 'reports-delete').click();
    await page.locator('.dialog.confirm').waitFor();
    await shot(page, 'delete-en');
    await page.locator('.dialog.confirm button.primary').click();
    for (let i = 0; i < 100 && relay.issues.size > 1; i++) await page.waitForTimeout(200);
    expect(relay.issues.size === 1, 'still there');
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="reports-mine"] li').length === 1);
  });
  await step('a failure said to the user leads to the form', async () => {
    await page.locator('.reports-window .dialog-head button').click();
    const say = () => page.evaluate(async () => (await import('/src/ui/shell/kit.tsx')).toast('This file could not be read', 'bad'));
    if (SHOTS) {
      await say();
      await shot(page, 'toast-en');
      await page.locator('.toast.bad').waitFor({ state: 'detached' });
    }
    await say();
    await page.locator('.toast.bad button').click();
    await page.getByText('3DHeat said: This file could not be read').waitFor();
  });
  expect(page.errors.length === 0, page.errors.join('\n'));
  await page.context().close();

  const de = await open('de-DE');
  await step('German at 1366 px: one row, the form', async () => {
    const fits = await de.evaluate(() => {
      const bar = document.querySelector('.dock-top');
      return bar.scrollWidth <= bar.clientWidth && document.querySelector('.dock-top .dock-help:last-child').getBoundingClientRect().right <= 1366;
    });
    expect(fits, 'the bar does not fit');
    await press(de);
    await id(de, 'reports-list').waitFor();
    expect(/Berichte/.test(await de.locator('.reports-window').textContent()), 'not German');
    await shot(de, 'new-de');
  });
  await de.context().close();
  const classic = await open('en-US', 'classic');
  await step('the classic header: the gear stays in the first row, Reports beside the games', async () => {
    const at = await classic.evaluate(() => {
      const top = (q) => document.querySelector(`.sidebar > .brand ${q}`).getBoundingClientRect().top;
      const rows = [...new Set([...document.querySelectorAll('.sidebar > .brand > *')].filter((e) => e.offsetParent).map((e) => Math.round((e.getBoundingClientRect().top + e.getBoundingClientRect().bottom) / 20)))];
      return { rows, reports: top('.reports-btn'), games: top('.games-btn') };
    });
    expect(at.rows.length <= 2 && Math.abs(at.reports - at.games) < 6, JSON.stringify(at));
    await shot(classic, 'classic-en');
  });
} catch (e) {
  failed++;
  console.log(`FAIL ${e instanceof Error ? e.message : e}`);
} finally {
  clearInterval(watchdog);
  await browser.close().catch(() => {});
  vite.kill();
  rmSync(SCRATCH, { recursive: true, force: true });
}
console.log(failed ? `${failed} failed` : 'all ok');
process.exit(failed ? 1 : 0);
