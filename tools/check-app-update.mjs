/**
 * The update from an installed older 3DHeat to a new one, as a person has it, on a machine made for it
 * (.github/workflows/update-check.yml): the old installer from its public release, its own notice, a click on
 * "Update now", the new version started again, and what the person had is still there. Then the new version on its
 * own: an old file, a new file, a new level, a tool from its public release, and a fresh start on an empty profile.
 *
 *   node tools/check-app-update.mjs --old 3DHeat_0.2.0_x64-setup.exe --new 3DHeat_0.3.0_x64-setup.exe --data DIR
 *        --out DIR [--latest latest.json] [--tool heat3d-acc]
 *
 * With `--latest` (a signed draft) the old program is used as it is: it must accept the real signature. Without it, a
 * key pair made here and thrown away signs the new installer, and the old program's copy gets that public key.
 *
 * The releases page is played by a small server here: github.com points to this machine (hosts file, a certificate of
 * its own), so nothing has to be published to test it. THAT CHANGES THE COMPUTER, so it runs on a GitHub runner only.
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { appendFileSync, createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { basename, join, relative, resolve } from 'node:path';
import { chromium } from './browser-guard.mjs';
import { ownAppEnv, RELAY_OFF } from './own-app-env.mjs';
import { holdFiles, loadInApp } from './release-app-page.mjs';

if (process.env.GITHUB_ACTIONS !== 'true' || process.platform !== 'win32') throw new Error('Only on a Windows runner of GitHub: it changes the hosts file and the trusted certificates.');

const arg = (n, d) => (process.argv.includes(`--${n}`) ? process.argv[process.argv.indexOf(`--${n}`) + 1] : d);
const OLD = resolve(arg('old')), NEW = resolve(arg('new')), DATA = resolve(arg('data')), OUT = resolve(arg('out', 'update-check'));
const LATEST = arg('latest'), TOOL = arg('tool', 'heat3d-acc');
const version = (f) => /_(\d+\.\d+\.\d+)_/.exec(basename(f))[1];
const FROM = version(OLD), TO = version(NEW), PATHS = '/Holdi601/3DHeat/releases';
const HOSTS = 'C:\\Windows\\System32\\drivers\\etc\\hosts', HOST_LINE = '127.0.0.1 github.com';
const HOME = join(process.env.LOCALAPPDATA, '3DHeat'), CONFIG = join(process.env.APPDATA, 'io.github.holdi601.heat3d');
/** The app's own folders for this check; a first start gets new ones (`fresh`). */
let own = join(process.env.RUNNER_TEMP, 'app');
mkdirSync(OUT, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ps = (s) => execFileSync('powershell', ['-NoProfile', '-Command', `$ErrorActionPreference='Stop'; ${s}`], { encoding: 'utf8' }).trim();
let failed = 0;
const check = (name, ok, more = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${more ? ` - ${more}` : ''}`);
  return ok;
};
const note = (name, more) => console.log(`note ${name} - ${more}`);
async function until(what, ms, fn) {
  let why = '';
  for (const end = Date.now() + ms; Date.now() < end; await sleep(500)) {
    const r = await Promise.resolve().then(fn).catch((e) => void (why = String(e.message).split('\n')[0]));
    if (r) return r;
  }
  throw new Error(`waited ${ms / 1000} s for ${what}${why ? ` (${why})` : ''}`);
}

// ---------------------------------------------------------------- the app, as installed

const installed = () => {
  const r = spawnSync('reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\3DHeat', '/v', 'InstallLocation'], { encoding: 'utf8' });
  const dir = /InstallLocation\s+REG_SZ\s+"?([^"\r\n]+)"?/.exec(r.stdout ?? '')?.[1]?.trim();
  return dir ? join(dir, '3dheat-app.exe') : null;
};
const fileVersion = (exe) => ps(`(Get-Item -LiteralPath '${exe}').VersionInfo.ProductVersion`);
/** The ids of the program this test installed (by its path), also when the installer started it again. */
const running = () => {
  const exe = installed();
  return exe ? ps(`(Get-CimInstance Win32_Process -Filter "Name='3dheat-app.exe'" | Where-Object ExecutablePath -eq '${exe}' | ForEach-Object ProcessId) -join ','`).split(',').filter(Boolean).map(Number) : [];
};
/** Closed as a person does (the X of the window): what the page saved lately reaches the disk. */
const close = async (name) => {
  for (const id of running()) spawnSync('taskkill', ['/PID', String(id)]);
  const gone = await until('the app to close', 30_000, () => running().length === 0).catch(() => false);
  check(`${name} closes by its window`, !!gone);
  await endAll();
};
const endAll = async () => {
  for (const id of running()) spawnSync('taskkill', ['/F', '/T', '/PID', String(id)]);
  await until('the app to end', 30_000, () => running().length === 0);
  await sleep(1500);
};
function install(setup) {
  const r = spawnSync(setup, ['/S'], { timeout: 300_000 });
  if (r.status !== 0) throw new Error(`${basename(setup)} ended with ${r.status}`);
  return installed();
}

let cdp = 9500;
async function start(exe, name) {
  cdp++;
  const log = [];
  const env = { ...ownAppEnv(own), WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `${RELAY_OFF} --remote-debugging-port=${cdp} --enable-unsafe-swiftshader`, HEAT3D_NO_UPDATE: '' };
  // The places the app chooses by itself, inside that folder: 0.2.0 does not know this variable everywhere.
  delete env.HEAT3D_DATA_DIR;
  if (name === 'fresh') rmSync(join(own, 'localappdata', '3DHeat'), { recursive: true, force: true });
  // A runner works as administrator, and for one WebView2 takes its arguments from the machine's policies only.
  execFileSync('reg', ['add', 'HKLM\\SOFTWARE\\Policies\\Microsoft\\Edge\\WebView2\\AdditionalBrowserArguments', '/v', '3dheat-app.exe', '/t', 'REG_SZ', '/d', env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS, '/f']);
  const p = spawn(exe, [], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const s of [p.stdout, p.stderr]) s.on('data', (d) => log.push(d));
  p.on('exit', () => writeFileSync(join(OUT, `${name}.log`), Buffer.concat(log)));
  const browser = await until(`${name}: the page's DevTools port`, 120_000, () => chromium.connectOverCDP(`http://127.0.0.1:${cdp}`, { guardPort: cdp }));
  const page = await until(`${name}: the page`, 60_000, () => browser.contexts().flatMap((c) => c.pages()).find((x) => /tauri\.localhost|127\.0\.0\.1/.test(x.url())));
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('crash', () => errors.push('the page crashed'));
  await page.waitForFunction(() => !!globalThis.__3dheat_engine, null, { timeout: 120_000 });
  return { p, page, browser, errors, shot: (n) => page.screenshot({ path: join(OUT, `${n}.png`) }).catch((e) => note(`no picture ${n}`, e.message)) };
}
/** The whole screen: the app draws its 3D view beside the page, whose own picture leaves it out. */
const screen = (n) =>
  ps(`Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $b = [Windows.Forms.Screen]::PrimaryScreen.Bounds; $i = New-Object Drawing.Bitmap $b.Width, $b.Height;
      [Drawing.Graphics]::FromImage($i).CopyFromScreen(0, 0, 0, 0, $i.Size); $i.Save('${join(OUT, `${n}.png`)}')`);
const invoke = (page, cmd, args = {}) => page.evaluate(([c, a]) => globalThis.__TAURI_INTERNALS__.invoke(c, a), [cmd, args]);

/** What a person keeps: every file of the data and config folders but caches and logs. */
function kept() {
  const out = {};
  const walk = (root, dir) => {
    for (const e of existsSync(dir) ? readdirSync(dir, { withFileTypes: true }) : []) {
      const f = join(dir, e.name);
      if (e.isDirectory()) {
        if (!/^(EBWebView|web|cache|logs?|crash.*)$/i.test(e.name)) walk(root, f);
      } else if (!/\.(log|exe|dll|tmp|lock)$/i.test(e.name)) out[`${basename(root)}/${relative(root, f)}`] = statSync(f).size;
    }
  };
  for (const root of [HOME, CONFIG, join(own, 'localappdata'), join(own, 'appdata')]) walk(root, root);
  return out;
}

// ---------------------------------------------------------------- the releases page, played here

const asked = [];
function releasesPage(latest) {
  const pfx = join(OUT, 'page.pfx');
  ps(`$c = New-SelfSignedCertificate -DnsName github.com -CertStoreLocation Cert:\\LocalMachine\\My -NotAfter (Get-Date).AddDays(1);
      Export-PfxCertificate -Cert $c -FilePath '${pfx}' -Password (ConvertTo-SecureString 'x' -AsPlainText -Force) | Out-Null;
      Export-Certificate -Cert $c -FilePath '${pfx}.cer' | Out-Null; Import-Certificate -FilePath '${pfx}.cer' -CertStoreLocation Cert:\\LocalMachine\\Root | Out-Null`);
  const s = createServer({ pfx: readFileSync(pfx), passphrase: 'x' }, (req, res) => {
    asked.push(req.url);
    if (req.url === `${PATHS}/latest/download/latest.json`) return res.writeHead(200, { 'content-type': 'application/json' }).end(latest);
    if (req.url === `${PATHS}/download/v${TO}/${basename(NEW)}`) {
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': statSync(NEW).size });
      return createReadStream(NEW).pipe(res);
    }
    res.writeHead(404).end();
  });
  rmSync(pfx);
  return new Promise((r) => s.listen(443, '127.0.0.1', () => r(s)));
}
const hosts = (on) => {
  const rest = readFileSync(HOSTS, 'utf8').split(/\r?\n/).filter((l) => l !== HOST_LINE).join('\r\n');
  writeFileSync(HOSTS, on ? `${rest.trimEnd()}\r\n${HOST_LINE}\r\n` : rest);
  spawnSync('ipconfig', ['/flushdns']);
};

/** A key pair for this run only: signs the new installer; the old program's copy takes its public key. */
function throwaway(exe) {
  const dir = join(process.env.RUNNER_TEMP, 'throwaway-key'), key = join(dir, 'key'), native = resolve(import.meta.dirname, '..', 'native');
  mkdirSync(dir, { recursive: true });
  const tauri = (...a) => execFileSync('npx', ['tauri', 'signer', ...a], { cwd: native, shell: true, stdio: 'pipe' });
  try {
    tauri('generate', '--ci', '--force', '-p', '""', '-w', key);
    tauri('sign', '-f', key, '-p', '""', NEW);
    const mine = readFileSync(`${key}.pub`, 'latin1').trim();
    const theirs = JSON.parse(readFileSync(join(native, 'crates', 'app-tauri', 'tauri.conf.json'), 'utf8')).plugins.updater.pubkey;
    const old = readFileSync(exe);
    if (mine.length !== theirs.length) throw new Error('the keys differ in length');
    let n = 0;
    for (let at = old.indexOf(theirs, 0, 'latin1'); at >= 0; at = old.indexOf(theirs, at + 1, 'latin1'), n++) old.write(mine, at, 'latin1');
    if (!n) throw new Error('the old program holds no update key');
    writeFileSync(exe, old);
    const signature = readFileSync(`${NEW}.sig`, 'utf8').trim();
    return JSON.stringify({ version: TO, notes: arg('notes') ? readFileSync(arg('notes'), 'utf8') : `3DHeat ${TO}`, pub_date: new Date().toISOString(), platforms: { 'windows-x86_64': { signature, url: `https://github.com${PATHS}/download/v${TO}/${basename(NEW)}` } } });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------- the update

async function update() {
  const exe = install(OLD);
  if (!check(`${FROM} installs without a question`, !!exe && existsSync(exe) && fileVersion(exe).startsWith(FROM), exe ?? 'not found')) throw new Error('no old version to update');
  const latest = LATEST ? readFileSync(LATEST, 'utf8') : throwaway(exe);
  note('signature', LATEST ? 'the real one, checked by the old program as it was published' : 'a key made for this run');
  const page = await releasesPage(latest);
  hosts(true);
  try {
    // The person's things: a choice in the settings, an installed tool, the library.
    // Beside the installed program too: there they lie on a person's computer.
    for (const root of [HOME, join(own, 'localappdata', '3DHeat')])
      for (const [f, text] of [['extractors/heat3d-made-up/keep.txt', 'a tool'], ['library/keep.txt', 'the library']]) {
        mkdirSync(join(root, f, '..'), { recursive: true });
        writeFileSync(join(root, f), text);
      }
    const a = await start(exe, 'old');
    await invoke(a.page, 'update_settings', { skip: '0.1.9' }).catch((e) => note('update_settings', String(e)));
    await a.page.evaluate(() => localStorage.setItem('heat3d.updateCheck', 'kept'));
    const banner = a.page.locator('[data-testid="app-update"]');
    await banner.waitFor({ timeout: 90_000 });
    const text = (await banner.innerText()).replace(/\s+/g, ' ');
    check(`${FROM} offers ${TO}`, text.includes(TO), text);
    await a.shot('1-notice');
    await sleep(6000); // what the page saved reaches the disk
    const settings = (await invoke(a.page, 'update_status')).settings;
    const before = kept();
    note('kept files before', Object.keys(before).join(', '));
    const pid = a.p.pid;
    await a.page.evaluate(() => document.querySelector('[data-testid="app-update"] button.primary').click());
    await until('the old app to close', 240_000, () => !running().includes(pid)).catch(async (e) => {
      note('the notice says', await banner.innerText().catch(() => '?'));
      await a.shot('1-stuck');
      throw e;
    });
    await until(`version ${TO} in place`, 240_000, () => fileVersion(exe).startsWith(TO));
    check(`${TO} is in the same folder`, installed() === exe, exe);
    const again = await until('the new version to start by itself', 90_000, () => running().length > 0).catch(() => false);
    check(`${TO} starts by itself after the update`, !!again);
    check('the installer came from the releases page', asked.includes(`${PATHS}/download/v${TO}/${basename(NEW)}`));
    await sleep(8000);
    check(`${TO} is still running after 8 s`, running().length > 0);
    await endAll();
    const after = kept(), gone = Object.keys(before).filter((f) => !(f in after));
    check('everything 3DHeat had kept is still there', gone.length === 0, gone.length ? `gone: ${gone.join(', ')}` : `${Object.keys(before).length} files`);
    const b = await start(exe, 'updated');
    const status = await invoke(b.page, 'update_status');
    check('the running program says its version', status.current === TO, status.current);
    check('the update choices are kept', settings.skip === '0.1.9' && status.settings.skip === '0.1.9' && status.settings.auto === settings.auto, JSON.stringify(status.settings));
    note('what the page itself had saved', (await b.page.evaluate(() => localStorage.getItem('heat3d.updateCheck'))) === 'kept' ? 'kept' : `not found (the page of ${FROM} had another address)`);
    check(`${TO} does not offer itself again`, (await invoke(b.page, 'update_check')).available == null);
    await b.page.evaluate(() => localStorage.setItem('heat3d.updateCheck2', 'kept'));
    await b.shot('2-updated');
    await sleep(6000);
    check('no error on the page after the update', b.errors.length === 0, b.errors.slice(0, 3).join(' | '));
    const at = b.page.url();
    await close(TO);
    const c = await start(exe, 'updated-again');
    check(`what the page of ${TO} saves is there at the next start`, (await c.page.evaluate(() => localStorage.getItem('heat3d.updateCheck2'))) === 'kept', `${at} then ${c.page.url()}`);
    await close(TO);
  } finally {
    hosts(false);
    page.close();
  }
  return exe;
}

// ---------------------------------------------------------------- the new version on its own

async function use(exe) {
  const a = await start(exe, 'use');
  await sleep(4000);
  for (let i = 0; i < 3; i++, await sleep(1000)) await a.page.evaluate(() => document.querySelector('.dialog-scrim .dialog-head button')?.click());
  for (const [name, file, least] of [[`a file as ${FROM} had it`, join(DATA, 'old', 'shooter.parquet'), 1000], [`a tank match as ${FROM} had it`, join(DATA, 'old', 'tanks', 'match-01.parquet'), 1000], [`a file of ${TO} (abilities)`, join(DATA, 'new', 'heroes.parquet'), 1000]]) {
    const rows = await loadInApp(a.page, [file]).catch((e) => (note(name, e.message), 0));
    check(`${name} opens`, rows >= least, `${rows} rows`);
    await sleep(6000);
    screen(`3-${basename(file, '.parquet')}`);
  }
  const level = async (name, file, shot) => {
    await holdFiles(a.page, [file]);
    await a.page.evaluate(() => {
      const dt = new DataTransfer();
      for (const f of document.getElementById('__probe_files').files) dt.items.add(f);
      for (const type of ['dragover', 'drop']) document.querySelector('.stage').dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }));
    });
    const word = basename(file, '.glb');
    const bytes = await until(name, 120_000, () => a.page.evaluate((w) => document.body.innerText.includes(`Level: ${w}`) && globalThis.__3dheat_engineLive?.levelBytes, word)).catch((e) => (note(name, e.message), 0));
    check(`${name} opens`, bytes > 0, `${(bytes / 1e6).toFixed(2)} MB on the graphics side`);
    for (const s of [20, 90]) {
      await sleep((s === 20 ? 20 : 70) * 1000);
      screen(`${shot}-${s}s`);
    }
    const { frames, levelBytes, tier, backend } = await a.page.evaluate(() => ({ ...globalThis.__3dheat_engineLive, backend: globalThis.__3dheat_engine?.renderer?.constructor?.name }));
    note(name, JSON.stringify({ frames, levelBytes, tier, backend }));
  };
  await level(`a level as ${FROM} had it`, join(DATA, 'old', 'demo-yard.glb'), '4-yard');
  await level('a new level with placed houses and trees', join(DATA, 'new', 'town.glb'), '4-town');
  // The same by the page's own engine, which takes over where the app's 3D view cannot start.
  const home = a.page.url();
  await a.page.goto(`${home.split('?')[0]}?backend=webgl2`);
  await a.page.waitForFunction(() => !!globalThis.__3dheat_engine, null, { timeout: 120_000 });
  await sleep(4000);
  await level('the new level in the page\'s own engine', join(DATA, 'new', 'town.glb'), '5-town-page');
  await a.page.goto(home);
  await a.page.waitForFunction(() => !!globalThis.__3dheat_engine, null, { timeout: 120_000 });
  const job = await a.page.evaluate(async (id) => {
    // As the page asks for it (src/extractors/manager.ts): the window's own server, with its key.
    const { url, key } = await globalThis.__TAURI_INTERNALS__.invoke('core_endpoint');
    const at = url.replace(/\/v1$/, '/__heat3d/extractors'), headers = { 'x-heat3d-key': key };
    const one = async () => (await (await fetch(at, { headers })).json()).extractors.find((x) => x.id === id);
    await fetch(`${at}/refresh?fresh=1`, { method: 'POST', headers });
    const r = await fetch(`${at}/install/${id}`, { method: 'POST', headers });
    if (!r.ok) return `the app answered ${r.status}`;
    for (let i = 0; i < 300; i++) {
      const x = await one();
      if (x?.installed && !x.job) return x;
      if (x?.job?.phase === 'failed') return JSON.stringify(x.job);
      await new Promise((done) => setTimeout(done, 1000));
    }
    return 'not finished after 5 minutes';
  }, TOOL).catch((e) => e.message);
  check('a tool installs from its public release', typeof job === 'object' && job.installed === job.latest && !job.check?.error, typeof job === 'object' ? `${TOOL} ${job.installed}` : job);
  check('no error on the page', a.errors.length === 0, a.errors.slice(0, 3).join(' | '));
  check('the app is still running', a.p.exitCode === null);
  await endAll();
}

async function fresh(exe) {
  const gone = spawnSync(join(exe, '..', 'uninstall.exe'), ['/S'], { timeout: 120_000 });
  await until('the uninstall', 60_000, () => !existsSync(exe)).catch(() => {});
  check(`${TO} uninstalls`, gone.status === 0 && !existsSync(exe));
  for (const d of [HOME, CONFIG, join(process.env.LOCALAPPDATA, 'io.github.holdi601.heat3d')]) rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  own += '-fresh';
  const a = await start(install(NEW), 'fresh');
  await sleep(6000);
  await a.shot('6-fresh');
  const text = await a.page.evaluate(() => document.body.innerText);
  check('a first start greets with the games question', /games do you play|your games/i.test(text), text.replace(/\s+/g, ' ').slice(0, 160));
  check('no error on the page at the first start', a.errors.length === 0, a.errors.slice(0, 3).join(' | '));
  await endAll();
}

async function probe(exe) {
  const run = async (name, query, data, files) => {
    const a = await start(exe, name);
    await sleep(3000);
    if (query) {
      await a.page.goto(`${a.page.url().split('?')[0]}?${query}`);
      await a.page.waitForFunction(() => !!globalThis.__3dheat_engine, null, { timeout: 120_000 });
    }
    for (let i = 0; i < 6; i++, await sleep(1000)) await a.page.evaluate(() => document.querySelector('.dialog-scrim .dialog-head button')?.click());
    if (data) await loadInApp(a.page, [join(DATA, 'new', data)]);
    await sleep(3000);
    for (const f of files) {
      await holdFiles(a.page, [join(DATA, 'new', f)]);
      await a.page.evaluate(() => {
        const dt = new DataTransfer();
        for (const f of document.getElementById('__probe_files').files) dt.items.add(f);
        for (const type of ['dragover', 'drop']) document.querySelector('.stage').dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }));
      });
      await sleep(40000);
      screen(`${name}-${f}`);
      note(name, await a.page.evaluate(() => JSON.stringify({ live: Object.fromEntries(Object.entries(globalThis.__3dheat_engineLive).filter(([, v]) => typeof v !== 'object')) })));
      note(`${name} snapshot`, String(await invoke(a.page, 'viewport_snapshot').catch((e) => e)).slice(0, 3000));
    }
    await endAll();
  };
  await run('native-empty', '', '', ['demo-yard.glb', 'town.glb']);
  await run('native-data', '', 'heroes.parquet', ['town.glb']);
  await run('page-data', 'backend=webgl2', 'heroes.parquet', ['town.glb']);
  await run('native-shooter', '', 'shooter.parquet', ['demo-yard.glb']);
}
let exe = null;
exe = install(NEW);
await probe(exe);
process.exit(0);
