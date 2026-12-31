/**
 * What the World map's probes share: the built viewer served by itself, a
 * browser with a limit on its memory, checks that decide the exit code, and a
 * page on the World map with its first dialogs closed. Needs the graphics card.
 * `PROBE_LAYOUT=docks` (or `classic`): the page in that layout; `PROBE_ONLY=reach`:
 * only whether every control is at hand there.
 */
import { execFileSync } from 'node:child_process';
import { createReadStream, existsSync, mkdirSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { freemem } from 'node:os';
import { extname, join, normalize } from 'node:path';
import { chromium } from 'playwright';

const NEED_FREE_GB = Number(process.env.SMOKE_NEED_FREE_GB ?? 12);
const BROWSER_LIMIT_GB = Number(process.env.SMOKE_BROWSER_LIMIT_GB ?? 8);

export const pct = (a, p) => {
  const s = [...a].sort((x, y) => x - y);
  return s.length ? s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))] : NaN;
};

/** Runs a probe: `run({ page, check, shot, errors, settle, cam, drop, reach, out })`. Exit 1 on a failed check, 2 when there is too little memory. */
export async function probe(name, { dist, out }, run) {
  mkdirSync(out, { recursive: true });
  if (!existsSync(join(dist, 'index.html'))) throw new Error(`no built viewer in ${dist}`);
  if (freemem() < NEED_FREE_GB * 2 ** 30) {
    console.log(`skipped: ${(freemem() / 2 ** 30).toFixed(1)} GB free, ${NEED_FREE_GB} GB needed`);
    process.exit(2);
  }
  const failures = [];
  const check = (ok, what) => {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
    if (!ok) failures.push(what);
  };

  const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.png': 'image/png' };
  const server = createServer((q, r) => {
    const p = join(dist, normalize(decodeURIComponent(new URL(q.url, 'http://x').pathname)).replace(/^[\\/]+/, ''));
    const f = existsSync(p) && statSync(p).isDirectory() ? join(p, 'index.html') : p;
    if (!f.startsWith(normalize(dist)) || !existsSync(f)) {
      r.writeHead(404).end();
      return;
    }
    // Cross-origin isolated as the real hosts are; the tiles come with open cross-origin headers.
    r.writeHead(200, { 'content-type': MIME[extname(f)] ?? 'application/octet-stream', 'cross-origin-opener-policy': 'same-origin', 'cross-origin-embedder-policy': 'credentialless' });
    createReadStream(f).pipe(r);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}/${process.env.PROBE_LAYOUT ? `?layout=${process.env.PROBE_LAYOUT}` : ''}`;

  const MARK = `--probe-${name}-${process.pid}`;
  const browserBytes = () => {
    if (process.platform !== 'win32') return 0;
    try {
      return Number(execFileSync('powershell.exe', ['-NoProfile', '-Command', `(Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*${MARK}*' } | Measure-Object -Property PrivatePageCount -Sum).Sum`], { encoding: 'utf8', windowsHide: true }).trim()) || 0;
    } catch {
      return 0;
    }
  };
  const browser = await chromium.launch({
    headless: true,
    args: ['--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=d3d11', '--renderer-process-limit=2', '--num-raster-threads=2', '--host-resolver-rules=MAP *.workers.dev ~NOTFOUND', MARK],
  });
  let peak = 0;
  const watchdog = setInterval(() => {
    const b = browserBytes();
    peak = Math.max(peak, b);
    if (b > BROWSER_LIMIT_GB * 2 ** 30) {
      check(false, `the browser held ${(b / 2 ** 30).toFixed(1)} GB (limit ${BROWSER_LIMIT_GB})`);
      void browser.close();
    }
  }, 5000);
  const errors = [];
  try {
    const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => m.type() === 'error' && !/Failed to load resource|ERR_/.test(m.text()) && errors.push(m.text()));
    const shot = (n) => page.screenshot({ path: join(out, `${n}.png`) });
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-usage="ws:globe"]', { timeout: 60_000 });
    for (let i = 0; i < 12; i++) {
      if (await page.locator('.dialog-scrim').count()) await page.evaluate(() => document.querySelector('.dialog-scrim .dialog-head button')?.click());
      await page.waitForTimeout(250);
    }
    await page.click('[data-usage="ws:globe"]');
    await page.waitForFunction(() => !!globalThis.__globeCamera, null, { timeout: 30_000 });
    /** Files dropped on the view, as from the desktop. */
    const drop = async (files) => {
      await page.evaluate(() => {
        document.querySelector('#probe-files')?.remove();
        const i = document.createElement('input');
        Object.assign(i, { type: 'file', id: 'probe-files', multiple: true });
        i.style.display = 'none';
        document.body.append(i);
      });
      await page.setInputFiles('#probe-files', files);
      await page.evaluate(() => {
        const dt = new DataTransfer();
        for (const f of document.querySelector('#probe-files').files) dt.items.add(f);
        for (const type of ['dragover', 'drop']) document.querySelector('.stage').dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }));
      });
    };
    /** Until nothing more loads or moves, or `ms` have passed. */
    const settle = async (ms) => {
      const t0 = Date.now();
      await page.waitForTimeout(600);
      while (Date.now() - t0 < ms) {
        if (await page.evaluate(() => globalThis.__globeCamera.idle())) return true;
        await page.waitForTimeout(300);
      }
      return false;
    };
    /** Each of these controls (name: selector) is there and nothing lies over it, also in a small window. */
    const reach = async (what) => {
      for (const [width, height] of [[1600, 900], [1366, 768]]) {
        await page.setViewportSize({ width, height });
        await page.waitForTimeout(500);
        const bad = await page.evaluate((all) => {
          const out = [];
          for (const [name, css] of Object.entries(all)) {
            const e = document.querySelector(css);
            if (!e) {
              out.push(`${name}: not there`);
              continue;
            }
            e.scrollIntoView({ block: 'nearest' });
            const b = e.getBoundingClientRect();
            const at = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
            const own = e.closest('label') ?? e;
            if (!b.width || !b.height) out.push(`${name}: hidden`);
            else if (!at || !(own.contains(at) || at.contains(e))) out.push(`${name}: under ${at ? at.className || at.tagName : 'the edge'}`);
            else if (at !== e && at.contains(e) && !own.contains(at)) out.push(`${name}: under ${at.className || at.tagName}`);
          }
          return out;
        }, what);
        check(!bad.length, `everything can be clicked at ${width} x ${height} (${Object.keys(what).length} controls)${bad.length ? `: ${bad.join('; ')}` : ''}`);
        await shot(`reach-${width}`);
      }
      await page.setViewportSize({ width: 1600, height: 900 });
      await page.waitForTimeout(500);
    };
    const cam = () => page.evaluate(() => globalThis.__globeCamera.get());
    await run({ page, check, shot, errors, settle, cam, drop, reach, out });
  } catch (e) {
    check(false, `the probe ran to its end: ${e instanceof Error ? e.message.slice(0, 600) : e}`);
  } finally {
    // Also after a probe that broke off: an error on the page is often why.
    check(!errors.length, `no errors on the page${errors.length ? `: ${[...new Set(errors)].slice(0, 5).join(' | ').slice(0, 900)}` : ''}`);
    clearInterval(watchdog);
    await browser.close().catch(() => undefined);
    server.close();
  }
  console.log(`browser memory at most ${(peak / 2 ** 30).toFixed(1)} GB; pictures in ${out}`);
  console.log(failures.length ? `${failures.length} failed` : 'all passed');
  process.exit(failures.length ? 1 : 0);
}
