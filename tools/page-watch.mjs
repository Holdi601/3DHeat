/**
 * A browser started by itself, driven over a plain DevTools connection without network events (Playwright's own keeps
 * them, and a big file's bytes with them), and a second connection that only watches: every few seconds what the
 * page's heap and buffers hold, what each process holds, and how much memory the PC has left. If the page dies, the
 * browser says why: `oom` (its memory ran out), `crashed` (a fault) or `killed` (somebody else ended it).
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { quietCdp } from './app-page.mjs';
import { chromium } from './browser-guard.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The headless browser that `chromium.launch({ headless: true })` starts, beside the full one. */
function shellPath() {
  const full = chromium.executablePath();
  const shell = full.replace(/([\\/])chromium-(\d+)([\\/])chrome-([\w-]+)([\\/])chrome(\.exe)?$/, '$1chromium_headless_shell-$2$3chrome-headless-shell-$4$5chrome-headless-shell$6');
  return existsSync(shell) ? shell : full;
}

/** `{ browser, port, close }`. `dir`: an empty folder for its profile. */
export async function bareBrowser({ args = [], dir, guardGb }) {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const app = spawn(shellPath(), ['--headless', '--remote-debugging-port=0', `--user-data-dir=${dir}`, '--no-first-run', '--no-default-browser-check', '--enable-precise-memory-info', ...args, 'about:blank'], { stdio: 'ignore', windowsHide: true });
  let gone = false;
  app.once('exit', () => (gone = true));
  try {
    // The port it chose is the first line of a file in its profile.
    let port = 0;
    for (const until = Date.now() + 30_000; !port && !gone && Date.now() < until; await sleep(100)) {
      try {
        port = Number(readFileSync(join(dir, 'DevToolsActivePort'), 'utf8').split('\n')[0]);
      } catch {
        // Not written yet.
      }
    }
    if (!port) throw new Error('the browser did not open its DevTools port');
    const browser = await chromium.connectOverCDP(await quietCdp(port), { guardGb, guardPort: port });
    const close = async () => {
      await browser.close().catch(() => undefined);
      app.kill();
      for (let i = 0; i < 50 && !gone; i++) await sleep(100);
      await sleep(300);
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    };
    return { browser, port, close };
  } catch (e) {
    app.kill();
    throw e;
  }
}

/** Watches the page at `url` in the browser at `port`; `say` gets the lines. Returns `{ stop, last, died }`. */
export async function watchPage(port, url, say, every = 2000) {
  const T0 = Date.now();
  const at = () => `[${((Date.now() - T0) / 1000).toFixed(0)} s]`;
  const w = { last: null, died: null, peakMB: 0, stop: () => undefined };
  const { webSocketDebuggerUrl } = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
  const ws = new WebSocket(webSocketDebuggerUrl);
  await new Promise((ok, fail) => ((ws.onopen = ok), (ws.onerror = fail)));
  let n = 0;
  const waiting = new Map();
  const send = (method, params = {}, sessionId) =>
    new Promise((r) => {
      waiting.set(++n, r);
      ws.send(JSON.stringify({ id: n, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  let mine = '';
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id) {
      waiting.get(m.id)?.(m);
      waiting.delete(m.id);
    } else if (m.method === 'Target.targetCrashed' && m.params.targetId === mine) {
      w.died = m.params;
      say(`${at()} the page died: ${m.params.status}, code ${m.params.errorCode}; the last seen of it: ${text(w.last)}`);
    }
  };
  await send('Target.setDiscoverTargets', { discover: true });
  const targets = (await send('Target.getTargets')).result.targetInfos;
  mine = targets.find((t) => t.type === 'page' && t.url.startsWith(url))?.targetId ?? '';
  if (!mine) throw new Error(`no page ${url} to watch`);
  const session = (await send('Target.attachToTarget', { targetId: mine, flatten: true })).result.sessionId;
  const text = (m) => (m ? `heap ${m.heap} MB, buffers ${m.buffers} MB, ${Object.entries(m.processes).map(([k, v]) => `${k} ${v} MB`).join(', ')}, the PC has ${m.free} GB left` : 'nothing');

  // One PowerShell for the whole time: what the browser's processes hold, and what the PC can still give.
  const ps = `$b = ${(await send('SystemInfo.getProcessInfo')).result.processInfo.find((p) => p.type === 'browser').id}; while ($true) { $o = Get-CimInstance Win32_OperatingSystem; $l = @(Get-CimInstance Win32_Process -Filter "ProcessId=$b or ParentProcessId=$b" | ForEach-Object { $k = if ($_.CommandLine -match '--type=([a-z-]+)') { $matches[1] } else { 'browser' }; "$k=$([math]::Round($_.PrivatePageCount / 1MB))" }) -join ';'; "$([math]::Round($o.FreeVirtualMemory / 1MB, 1))|$l"; Start-Sleep -Milliseconds ${every} }`;
  let free = NaN;
  let processes = {};
  const beside = process.platform === 'win32' ? spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }) : null;
  let rest = '';
  beside?.stdout.on('data', (d) => {
    const lines = (rest + d).split(/\r?\n/);
    rest = lines.pop();
    for (const l of lines) {
      const [f, list = ''] = l.split('|');
      free = Number(f.replace(',', '.'));
      processes = {};
      for (const x of list.split(';').filter(Boolean)) {
        const [k, v] = x.split('=');
        processes[k] = Math.max(processes[k] ?? 0, Number(v));
      }
    }
  });
  let told = 0;
  let asking = false;
  let heap = { heap: 0, buffers: 0 };
  const timer = setInterval(async () => {
    // The page answers between its frames: a busy one leaves the question open, the processes are told all the same.
    if (!asking && !w.died) {
      asking = true;
      void send('Runtime.getHeapUsage', {}, session).then(({ result: u }) => {
        asking = false;
        if (u) heap = { heap: Math.round(u.usedSize / 1048576), buffers: Math.round((u.backingStorageSize ?? 0) / 1048576) };
      });
    }
    w.last = { ...heap, processes, free };
    const now = heap.heap + heap.buffers + (processes.renderer ?? 0);
    w.peakMB = Math.max(w.peakMB, processes.renderer ?? 0);
    if (Math.abs(now - told) < 300 || w.died) return;
    told = now;
    say(`${at()} ${text(w.last)}`);
  }, every);
  w.stop = () => {
    clearInterval(timer);
    beside?.kill();
    ws.close();
  };
  return w;
}
