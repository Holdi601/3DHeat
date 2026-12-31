/**
 * The desktop app as people have it (a release build, without the probe hooks `app-page.mjs` drives) for a probe or
 * smoke test: started hidden (no window, never the focus), with its own folders (`own-app-env.mjs`), session port and an
 * empty levels folder, and its page over WebView2's DevTools port.
 *
 *   const app = await openAppPage({ exe, dir, env: { HEAT3D_LEVELS: levels } });
 *   await dropInApp(app.page, ['match.csv']);
 *   await app.close();
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from './browser-guard.mjs';
import { ownAppEnv, RELAY_OFF } from './own-app-env.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** @param {{exe: string, dir: string, port?: number, cdp?: number, env?: Record<string, string>}} o */
export async function openAppPage({ exe, dir, port = 8600 + Math.floor(Math.random() * 60), cdp = 9500 + Math.floor(Math.random() * 90), env = {} }) {
  if (!existsSync(exe)) throw new Error(`no app at ${exe}`);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, 'no-levels'), { recursive: true });
  const app = spawn(exe, [], {
    env: {
      ...ownAppEnv(dir),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `${RELAY_OFF} --remote-debugging-port=${cdp}`,
      HEAT3D_HIDDEN_WINDOW: '1',
      HEAT3D_SESSION_PORT: String(port),
      HEAT3D_LEVELS: join(dir, 'no-levels'),
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let log = '';
  app.stdout.on('data', (d) => (log += d));
  app.stderr.on('data', (d) => (log += d));
  let browser = null;
  const close = async () => {
    await browser?.close().catch(() => {});
    app.kill();
    await sleep(1500);
  };
  try {
    for (const until = Date.now() + 120_000; !browser && Date.now() < until; ) browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`).catch(() => sleep(250).then(() => null));
    if (!browser) throw new Error(`the app's DevTools port did not open: ${log.slice(-2000)}`);
    let page = null;
    for (let i = 0; i < 600 && !page; i++) {
      page = browser.contexts().flatMap((c) => c.pages()).find((p) => /tauri\.localhost|127\.0\.0\.1/.test(p.url())) ?? null;
      if (!page) await sleep(100);
    }
    if (!page) throw new Error('the app has no page');
    await page.waitForFunction(() => !!globalThis.__heat3dNative && !!globalThis.__3dheat_engine && !!globalThis.__heat3dSession?.room, null, { timeout: 120_000 });
    // A fresh data folder: the welcome ("Where are your maps?") is closed as a person would.
    for (let i = 0; i < 20; i++) {
      if (await page.locator('.dialog-scrim').count()) {
        await page.evaluate(() => document.querySelector('.dialog-scrim .dialog-head button')?.click());
        break;
      }
      await sleep(250);
    }
    return { page, browser, port, log: () => log, close };
  } catch (e) {
    await close();
    throw e;
  }
}

/** An input on the page that holds these files of this PC, as if picked; its selector. */
export async function holdFiles(page, files) {
  await page.evaluate(() => {
    const i = Object.assign(document.createElement('input'), { type: 'file', multiple: true, id: '__probe_files' });
    i.style.display = 'none';
    document.getElementById('__probe_files')?.remove();
    document.body.appendChild(i);
  });
  const cdp = await page.context().newCDPSession(page);
  const { root } = await cdp.send('DOM.getDocument');
  const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: '#__probe_files' });
  await cdp.send('DOM.setFileInputFiles', { nodeId, files });
  await cdp.detach().catch(() => {});
}

/** Data files (paths on this PC) loaded into the app; the rows shown. Not known to the session as a pick: `dropInApp`. */
export async function loadInApp(page, files) {
  await holdFiles(page, files);
  return page.evaluate(async () => (await globalThis.__heat3dNative.loadFiles([...document.getElementById('__probe_files').files], 1, undefined, true)).rows);
}

/** Data files dropped on the view as a person drops them, and loaded with the card's Load. */
export async function dropInApp(page, files) {
  await holdFiles(page, files);
  await page.evaluate(() => {
    const dt = new DataTransfer();
    for (const f of document.getElementById('__probe_files').files) dt.items.add(f);
    const stage = document.querySelector('.stage');
    for (const type of ['dragover', 'drop']) stage.dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }));
  });
  await page.waitForFunction(() => { const b = document.querySelector('[data-testid=load-card-go]'); return !!b && !b.disabled; }, null, { timeout: 60_000 });
  await page.evaluate(() => document.querySelector('[data-testid=load-card-go]').click());
}
