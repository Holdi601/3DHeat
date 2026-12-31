/**
 * "Find what stands out" in the built app: the core counts every row where the page holds a share of them, and finds
 * what the page finds that holds them all.
 *
 *   node native/tools/probe-native-search.mjs [--exe <3dheat-app.exe>] [--out <folder>] [--port 9487] [--matches 60]
 *
 * Writes made-up matches with effects planted in them (src/insights/standout.synth.ts) as a CSV, and searches them in
 * the app three times: built by the page (`heat3d.nativeBuild` off), by the core with the page holding every row, and
 * by the core with the page holding a tenth (`heat3d.nativePageRows`). Exits 1 unless the three say the same, the core
 * was asked in the last two only, and a search stopped on its way ends at once. The window is hidden, the app's data
 * is in --out. Windows only (WebView2's DevTools port).
 */
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runnerImport } from 'vite';
import { chromium } from '../../tools/browser-guard.mjs';
import { ownAppEnv, RELAY_OFF } from '../../tools/own-app-env.mjs';

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
};
const ROOT = resolve(import.meta.dirname, '..', '..');
const exe = arg('exe', join(process.env.CARGO_TARGET_DIR ?? join(ROOT, 'native', 'target'), 'release', '3dheat-app.exe'));
const out = resolve(arg('out', join(process.env.TEMP ?? '.', 'heat3d-native-search')));
const PORT = Number(arg('port', 9487));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
mkdirSync(out, { recursive: true });

const { module: synth } = await runnerImport(join(ROOT, 'src/insights/standout.synth.ts'), { root: ROOT, configFile: false, logLevel: 'error' });
const ds = synth.synthMatches({ matches: Number(arg('matches', 60)), seed: 11, plant: synth.ALL_PLANTS });
const csv = join(out, 'matches.csv');
{
  const col = (name) => ds.attrs.find((a) => a.name === name);
  const [weapon, vehicle] = [col('weapon') ?? col('Weapon'), col('vehicle') ?? col('Vehicle')];
  const said = (a, i) => (a ? a.categories[a.data[i]] : '');
  const event = ds.attrs.find((a) => a.categories?.some((c) => /kill/i.test(c)));
  // The sides are written: worked out from where each match starts, a share of made-up rows says other ones than all.
  const lines = ['match,time,player,team,x,y,z,event,weapon,vehicle,mapSide,mapSideFrom'];
  for (let i = 0; i < ds.count; i++) lines.push([`m${ds.sessionId[i]}`, (ds.time[i] % 2000).toFixed(3), `p${ds.personId[i]}`, `t${ds.teamId[i]}`, ds.px[i].toFixed(3), 0, ds.pz[i].toFixed(3), said(event, i), said(weapon, i), said(vehicle, i), ds.teamId[i] + 1, 'declared'].join(','));
  writeFileSync(csv, lines.join('\n'));
}

const app = spawn(exe, [], {
  env: { ...ownAppEnv(out), WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `${RELAY_OFF} --remote-debugging-port=${PORT}`, HEAT3D_HIDDEN_WINDOW: '1' },
  stdio: 'ignore',
});
let browser;
let failed = 0;
const check = (ok, what) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) failed++;
};
try {
  for (const until = Date.now() + 120_000; !browser && Date.now() < until; ) browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`).catch(() => sleep(300).then(() => null));
  if (!browser) throw new Error('no DevTools port');
  let page;
  for (let i = 0; i < 300 && !page; i++) {
    page = browser.contexts().flatMap((c) => c.pages()).find((p) => /tauri\.localhost|127\.0\.0\.1/.test(p.url()));
    if (!page) await sleep(100);
  }
  await page.waitForFunction(() => !!globalThis.__heat3dNative && !!globalThis.__3dheat_engine, null, { timeout: 120_000 });
  await page.evaluate(() => {
    const input = document.createElement('input');
    Object.assign(input, { type: 'file', id: '__probe_files' });
    input.style.display = 'none';
    document.body.appendChild(input);
  });
  const cdp = await page.context().newCDPSession(page);
  const { root } = await cdp.send('DOM.getDocument');
  const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: '#__probe_files' });
  await cdp.send('DOM.setFileInputFiles', { nodeId, files: [csv] });
  const search = (build, pageRows, stopMs) =>
    page.evaluate(
      async ([build, pageRows, stopMs]) => {
        localStorage.setItem('heat3d.nativeBuild', build);
        if (pageRows) localStorage.setItem('heat3d.nativePageRows', String(pageRows));
        else localStorage.removeItem('heat3d.nativePageRows');
        await globalThis.__heat3dNative.loadFiles([...document.getElementById('__probe_files').files]);
        const r = await globalThis.__heat3dNative.insights(stopMs);
        return { ...r, report: typeof r.report === 'string' ? r.report : { list: r.report.insights, base: r.report.baseline, rows: r.report.dataset.rows } };
      },
      [build, pageRows, stopMs],
    );
  const say = (r) => `${r.report.list?.length} findings of ${r.report.rows} rows, the page holding ${r.pageRows}; ${r.ms.toFixed(0)} ms, first after ${r.first.toFixed(0)}, ${r.coreSteps} steps in the core`;
  const byPage = await search('off', 0);
  check(byPage.coreSteps === 0 && byPage.report.list.length > 3, `by the page: ${say(byPage)}`);
  const whole = await search('on', 0);
  check(whole.coreSteps >= 3, `by the core: ${say(whole)}`);
  const share = await search('on', Math.ceil(ds.count / 10));
  check(share.coreSteps >= 3 && share.pageRows < ds.count / 2 && share.report.rows === ds.count, `by the core, a share in the page: ${say(share)}`);
  const text = (r) => JSON.stringify([r.report.list, r.report.base]);
  check(text(whole) === text(byPage), 'the core finds what the page finds');
  check(text(share) === text(byPage), 'and so it does where the page holds a share');
  if (failed) writeFileSync(join(out, 'reports.json'), JSON.stringify({ byPage, whole, share }, null, 1));
  const stopped = await search('on', 0, 30);
  check(stopped.report === 'AbortError' && stopped.ms < 2000, `stopped on its way: ${JSON.stringify(stopped.report).slice(0, 40)} after ${stopped.ms.toFixed(0)} ms`);
} catch (e) {
  check(false, String(e));
} finally {
  await browser?.close().catch(() => {});
  app.kill();
}
process.exit(failed ? 1 : 0);
