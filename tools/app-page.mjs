/**
 * The desktop app started for a probe: hidden, with its own data folder, its page driven over the DevTools port. The
 * page is a development build in `web/` beside the exe; its probe handle comes from the native hook (`nativeHandle`).
 */
import { execFile, spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import { connect } from 'node:net';
import path from 'node:path';
import { chromium } from './browser-guard.mjs';
import { ownAppEnv, RELAY_OFF } from './own-app-env.mjs';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** An error of a measured run stays here: the page finds no report address to send it to. */

/** Whether something listens on a port of this PC (a session server the app would join instead of its own). */
export const listening = (port) =>
  new Promise((r) => {
    const c = connect(port, '127.0.0.1');
    c.once('connect', () => (c.destroy(), r(true)));
    c.once('error', () => r(false));
  });

/** The page over the DevTools port, without the network events (a match's bytes would go through them). */
export async function quietCdp(port) {
  const { webSocketDebuggerUrl } = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
  const ws = new WebSocket(webSocketDebuggerUrl);
  await new Promise((ok, fail) => ((ws.onopen = ok), (ws.onerror = fail)));
  const t = {
    send(m) {
      if (m.method === 'Network.enable' || m.method === 'Network.disable') {
        queueMicrotask(() => t.onmessage?.({ id: m.id, ...(m.sessionId ? { sessionId: m.sessionId } : {}), result: {} }));
        return;
      }
      ws.send(JSON.stringify(m));
    },
    close: () => ws.close(),
  };
  ws.onmessage = (e) => t.onmessage?.(JSON.parse(e.data));
  ws.onclose = () => t.onclose?.();
  return t;
}

/**
 * In the page: `globalThis.__3dheat` from the native hook (`window.__heat3dNative`, src/data/native/devHook.ts) where a
 * built app has no development handle - its state store, the replay's store, and the workspace tabs by their buttons
 * (`data-usage="ws:<tab>"`, the same in every language). Probes that use more of the handle's `modules` get undefined.
 */
export async function nativeHandle() {
  if (globalThis.__3dheat) return 'dev';
  const n = globalThis.__heat3dNative;
  const useStore = await n.store();
  const useReplayStore = await n.replayStore();
  const setTab = (tab) => document.querySelector(`[data-usage="ws:${tab === 'vehicles' ? 'vehicle' : tab}"]`)?.click();
  globalThis.__3dheat = {
    useStore,
    native: true,
    modules: {
      'state/replayStore': async () => ({ useReplayStore }),
      'state/raceStore': async () => ({ useRaceStore: { getState: () => ({ setTab }) } }),
    },
  };
  return 'native';
}

/** Starts the app; `{ page, cdp, pid, close }` once its engine is up. */
export async function startApp({ exe, out, port = 5391, cdpPort = 9343, args = '', env = {}, onError = () => {} }) {
  const data = path.join(out, `app-data-${process.pid}`);
  rmSync(data, { recursive: true, force: true });
  const app = spawn(exe, [], {
    env: {
      ...ownAppEnv(data),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `${RELAY_OFF} --remote-debugging-port=${cdpPort} --enable-precise-memory-info ${args}`,
      HEAT3D_HIDDEN_WINDOW: '1',
      HEAT3D_SESSION_PORT: String(port),
      ...env,
    },
    stdio: 'ignore',
  });
  let browser = null;
  const close = async () => {
    await browser?.close().catch(() => {});
    app.kill();
  };
  try {
    for (const until = Date.now() + 120_000; !browser && Date.now() < until; )
      browser = await quietCdp(cdpPort).then((t) => chromium.connectOverCDP(t, { guardPort: cdpPort })).catch(() => sleep(250).then(() => null));
    let page = null;
    for (let i = 0; i < 600 && !page; i++) {
      page = browser.contexts().flatMap((c) => c.pages()).find((p) => /tauri\.localhost|127\.0\.0\.1/.test(p.url())) ?? null;
      if (!page) await sleep(100);
    }
    page.on('pageerror', (e) => onError(String(e).slice(0, 200)));
    // A built app has no `__3dheat` (the development server's handle) but its native hook: the same parts from that.
    await page.waitForFunction(() => !!globalThis.__3dheat_engine && !!(globalThis.__3dheat || globalThis.__heat3dNative), null, { timeout: 180_000 });
    await page.evaluate(nativeHandle);
    for (let i = 0; i < 40; i++) {
      if (await page.locator('.dialog-scrim').count()) {
        await page.evaluate(() => document.querySelector('.dialog-scrim .dialog-head button')?.click());
        break;
      }
      await sleep(250);
    }
    await page.evaluate(() => {
      const i = document.createElement('input');
      Object.assign(i, { type: 'file', multiple: true, id: 'probe-files' });
      i.style.display = 'none';
      document.body.append(i);
    });
    return { page, cdp: await page.context().newCDPSession(page), pid: app.pid, close };
  } catch (e) {
    await close();
    throw e;
  }
}

export const openTab = (page, name) => page.evaluate(async (n) => (await globalThis.__3dheat.modules['state/raceStore']()).useRaceStore.getState().setTab(n), name);

/** Files loaded as a person does: dropped on the Heatmap tab's view, Load pressed on the card; the card's text and the seconds. */
export async function loadFiles(page, files, timeout = 600_000) {
  await openTab(page, 'heat');
  await sleep(500);
  await page.setInputFiles('#probe-files', files);
  await page.evaluate(() => {
    const dt = new DataTransfer();
    for (const f of document.querySelector('#probe-files').files) dt.items.add(f);
    const stage = document.querySelector('.stage');
    for (const type of ['dragover', 'drop']) stage.dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }));
    globalThis.__before = globalThis.__3dheat.useStore.getState().dataset;
  });
  await page.waitForFunction(() => { const b = document.querySelector('[data-testid=load-card-go]'); return b && !b.disabled; }, null, { timeout: 180_000 });
  const card = (await page.locator('.load-card').innerText()).replace(/\s+/g, ' ');
  const t0 = Date.now();
  await page.getByTestId('load-card-go').click();
  await page.waitForFunction(() => { const s = globalThis.__3dheat.useStore.getState(); return s.dataset && s.dataset !== globalThis.__before && !s.load.active; }, null, { timeout });
  return { card, seconds: (Date.now() - t0) / 1000 };
}

/**
 * The memory (MB: V8's objects and array buffers) of each worker of the page, garbage collected first: workers live in
 * the page's process, so theirs counts against the same wall as the page's.
 */
export async function workerHeaps(cdpPort = 9343) {
  const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
  const at = list.find((t) => t.type === 'page' && /tauri\.localhost|127\.0\.0\.1/.test(t.url));
  if (!at) return {};
  const ws = new WebSocket(at.webSocketDebuggerUrl);
  await new Promise((ok, fail) => ((ws.onopen = ok), (ws.onerror = fail)));
  let id = 0;
  const waiting = new Map(), workers = [];
  const send = (method, params = {}, sessionId) =>
    new Promise((ok) => {
      waiting.set(++id, ok);
      ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id) waiting.get(m.id)?.(m.result ?? {});
    else if (m.method === 'Target.attachedToTarget') workers.push({ session: m.params.sessionId, url: m.params.targetInfo.url });
  };
  await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
  await sleep(300);
  const out = {};
  for (const w of workers) {
    const got = await Promise.race([
      send('HeapProfiler.collectGarbage', {}, w.session).then(() => send('Runtime.getHeapUsage', {}, w.session)),
      sleep(5000),
    ]);
    if (!got?.usedSize) continue;
    const name = w.url.split('/').pop().replace(/-[\w-]{8}\.js.*$/, '').replace(/\.[jt]s.*$/, '');
    out[name] = (out[name] ?? 0) + Math.round((got.usedSize + (got.backingStorageSize ?? 0)) / 1048576);
  }
  ws.close();
  return out;
}

/** The private memory (MB) of the app's processes: the app itself (the core), its page's renderer, the GPU process. */
export function processMemory(pid) {
  const ps = `$all = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, Name, CommandLine, PrivatePageCount; $ids = @(${pid}); $out = @(); for ($i = 0; $i -lt $ids.Count; $i++) { foreach ($p in $all) { if ($p.ProcessId -eq $ids[$i]) { $kind = if ($p.CommandLine -match '--type=([a-z-]+)') { $matches[1] } elseif ($p.ProcessId -eq ${pid}) { 'app' } else { 'webview' }; $out += "$kind $([math]::Round($p.PrivatePageCount / 1MB))" }; if ($p.ParentProcessId -eq $ids[$i] -and $ids -notcontains $p.ProcessId) { $ids += $p.ProcessId } } }; $out -join ';'`;
  return new Promise((r) =>
    execFile('powershell', ['-NoProfile', '-Command', ps], { windowsHide: true }, (e, text) => {
      const by = {};
      for (const x of (e ? '' : text).trim().split(';')) {
        const [k, v] = x.split(' ');
        if (k) by[k] = Math.max(by[k] ?? 0, Number(v));
      }
      r(by);
    }),
  );
}
