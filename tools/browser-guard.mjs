/**
 * What a browser probe owes this machine: nothing of its levels and models listed or loaded, no error report sent, and a
 * browser that is ended when it holds too much memory (one grew to 25 GB and nearly took the PC down).
 *
 * `chromium` here is Playwright's, with a watchdog on every browser it starts: every tool takes it from here, not from
 * 'playwright' (tools/browser-guard.test.mjs fails one that does not). The browser is found once by a mark on its
 * command line, and everything under it by who started whom: its pages and its graphics process do not carry the mark,
 * and the guards that looked for it saw 0.1 GB of a browser that held gigabytes.
 *
 * Past the limit (10 GB; HEAT3D_BROWSER_LIMIT_GB, or `guardGb` in the launch options) that browser's processes are
 * ended, nothing else, and the script ends as failed. On Windows a small program of its own looks and ends it
 * (browser-guard-watch.ps1): it goes on while the script is busy.
 *
 * It also keeps a browser that draws with the processor from filling the memory by itself (`steadyArgs`).
 */
import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium as plain } from 'playwright';

export const BROWSER_LIMIT_GB = 10;
/** A guard that has not found its browser after this long protects nothing: said, and the browser ended. */
const FIND_MS = 120_000;
const EVERY_MS = 2000;
const GB = 2 ** 30;

/** The dev server's environment: only `scratch`'s own (empty) levels folder, no figure or model pack. */
export function guardedEnv(scratch) {
  mkdirSync(join(scratch, 'levels'), { recursive: true });
  return { ...process.env, BROWSER: 'none', HEAT3D_LEVELS: join(scratch, 'levels'), HEAT3D_FIGURE_PACK: join(scratch, 'none'), HEAT3D_MODEL_PACK: join(scratch, 'none') };
}

/** Arguments for the browser: its report relay blocked, few helper processes. */
export const GUARD_ARGS = ['--renderer-process-limit=2', '--num-raster-threads=2', '--host-resolver-rules=MAP *.workers.dev ~NOTFOUND'];

/** Of `all` ({ pid, ppid, bytes }), those in `known` and everything started by them, at any depth. */
export function treeOf(all, known) {
  const kids = new Map();
  for (const p of all) kids.get(p.ppid)?.push(p) ?? kids.set(p.ppid, [p]);
  const tree = new Map(all.filter((p) => known.has(p.pid)).map((p) => [p.pid, p]));
  for (const p of tree.values()) for (const k of kids.get(p.pid) ?? []) if (!tree.has(k.pid)) tree.set(k.pid, k);
  return [...tree.values()];
}

/** Every process of this machine but Windows', with the memory it holds; `mark`: whose command line has it. */
function processes(mark) {
  return new Promise((done) =>
    execFile('ps', ['-A', '-ww', '-o', 'pid=,ppid=,rss=,args='], { maxBuffer: 64 * 2 ** 20 }, (e, out) =>
      done(e ? null : out.split('\n').flatMap((l) => {
        const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s(.*)$/.exec(l);
        return m ? [{ pid: +m[1], ppid: +m[2], bytes: +m[3] * 1024, marked: m[4].includes(mark) }] : [];
      })),
    ),
  );
}

/** Elsewhere than on Windows: looked at from here. The same lines as browser-guard-watch.ps1 says. */
function watchHere(mark, limit, say) {
  let known = new Set();
  let over = false;
  const look = async () => {
    const all = await processes(mark);
    if (over) return;
    if (all) {
      if (!known.size) known = new Set(all.filter((p) => p.marked && p.ppid === process.pid).map((p) => p.pid));
      const tree = treeOf(all, known);
      if (known.size && !tree.length) return say('GONE');
      if (tree.length) {
        known = new Set(tree.map((p) => p.pid));
        const bytes = tree.reduce((s, p) => s + p.bytes, 0);
        say(`HELD ${bytes} ${tree.length}`);
        if (bytes > limit) {
          say(`ENDED ${bytes}`);
          for (const p of tree) try { process.kill(p.pid, 'SIGKILL'); } catch { /* gone already */ }
          return;
        }
      }
    }
    setTimeout(look, EVERY_MS).unref();
  };
  void look();
  return () => (over = true);
}

function watchFromBeside(mark, limit, say, lost, port) {
  const w = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join(import.meta.dirname, 'browser-guard-watch.ps1')], {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'ignore'],
    // Not on its command line: it would find itself.
    env: { ...process.env, HEAT3D_GUARD_MARK: mark, HEAT3D_GUARD_PORT: String(port), HEAT3D_GUARD_PARENT: String(process.pid), HEAT3D_GUARD_LIMIT: String(Math.round(limit)), HEAT3D_GUARD_EVERY: String(EVERY_MS) },
  });
  let rest = '';
  w.stdout.on('data', (d) => {
    const l = (rest + d).split(/\r?\n/);
    rest = l.pop();
    l.forEach(say);
  });
  w.on('error', lost);
  w.on('exit', lost);
  w.unref();
  w.stdout.unref?.();
  return () => {};
}

const guards = new WeakMap();
/** The apps guarded, by their DevTools port: a script may connect to one again. */
const apps = new Map();
/** The most `browser` and everything under it held so far, GB; 0 before the first look. */
export const browserPeakGb = (browser) => (guards.get(browser)?.peak ?? 0) / GB;
/** What `browser` and everything under it held at the last look, GB, and in how many processes. */
export const browserHeld = (browser) => ({ gb: (guards.get(browser)?.held ?? 0) / GB, processes: guards.get(browser)?.processes ?? 0 });

/** The script ends as failed, whatever it says on its way out. */
let failing = false;
function fail() {
  process.exitCode = 1;
  if (failing) return;
  failing = true;
  process.on('exit', () => void (process.exitCode ||= 1));
}

/**
 * The watchdog on the program started from here whose command line carries `mark`, or that owns the DevTools `port`;
 * `end` ends it where its processes cannot be seen. `chromium` does it by itself.
 */
export function guardProcess(mark, { port = 0, limitGb = Number(process.env.HEAT3D_BROWSER_LIMIT_GB) || BROWSER_LIMIT_GB, end = () => {}, onEnd } = {}) {
  if (port && process.platform !== 'win32') return null;
  const g = { peak: 0, held: 0, processes: 0, ended: false, closed: false };
  const tell = (why) => {
    if (g.ended) return;
    g.ended = true;
    clearTimeout(blind);
    if (onEnd) return onEnd(why);
    console.log(`FAIL ${why}`);
    fail();
  };
  const unseen = (why) => {
    if (g.closed || g.ended || g.gone) return;
    tell(`${why}: ended, nothing would stop it from filling the memory`);
    end();
  };
  const blind = setTimeout(() => unseen('the memory guard cannot see the browser'), FIND_MS);
  blind.unref();
  const say = (line) => {
    const [what, bytes, n] = line.trim().split(' ');
    if (what === 'HELD') {
      clearTimeout(blind);
      Object.assign(g, { held: +bytes, processes: +n, peak: Math.max(g.peak, +bytes) });
    } else if (what === 'ENDED') {
      g.peak = Math.max(g.peak, +bytes);
      tell(`the browser held ${(bytes / GB).toFixed(1)} GB (limit ${limitGb} GB): ended`);
    } else if (what === 'GONE' || what === 'NOTOURS') {
      g.gone = true;
      clearTimeout(blind);
    }
  };
  const stop = (process.platform === 'win32' ? watchFromBeside : watchHere)(mark, limitGb * GB, say, () => unseen('the memory guard stopped'), port);
  /** The program was closed: nothing is looked for any more. */
  g.close = () => {
    g.closed = true;
    clearTimeout(blind);
    stop();
  };
  return g;
}

/**
 * A browser that draws with the processor keeps memory for every picture that has a blurred panel over it
 * (`backdrop-filter`) and never gives it back: about 100 MB a second on our start page, 200 with six such panels, on a
 * page with nothing of ours too (Chrome 159, its Graphite engine on SwiftShader; found 2026-12-31). The engine before
 * it holds still, as fast on that page (slower only with many blurs on top of each other: six give 25 pictures a
 * second instead of 60). `check-browser-guard.mjs` looks whether it does.
 */
export const steadyArgs = (args) => (args.some((a) => /swiftshader/i.test(a)) && !args.some((a) => /skia-graphite/i.test(a)) ? [...args, '--disable-skia-graphite'] : args);

/** `go(args with a mark)` starts the browser or a context with a browser of its own. */
async function guarded({ guardGb, onTooBig, args = [], ...options }, go) {
  const mark = `--heat3d-guard-${process.pid}-${randomBytes(6).toString('hex')}`;
  let started;
  const g = guardProcess(mark, { ...(guardGb ? { limitGb: guardGb } : {}), onEnd: onTooBig && ((why) => (fail(), onTooBig(why))), end: () => started?.close().catch(() => {}) });
  try {
    started = await go({ ...options, args: [...steadyArgs(args), mark] });
  } catch (e) {
    g.close();
    throw e;
  }
  started.on(started.contexts ? 'disconnected' : 'close', g.close);
  guards.set(started, g);
  return started;
}

/**
 * Playwright's Chromium, every browser it starts guarded. Two launch options of its own: `guardGb`, the limit, and
 * `onTooBig(why)`, told instead of the console when the browser was ended.
 */
export const chromium = {
  launch: (options = {}) => guarded(options, (o) => plain.launch(o)),
  launchPersistentContext: (dir, options = {}) => guarded(options, (o) => plain.launchPersistentContext(dir, o)),
  /**
   * The app's window: the app this script started is guarded whole, with its core; one it did not start is not.
   * `guardPort`: its DevTools port, where `endpoint` is a connection of the script's own instead of an address.
   */
  async connectOverCDP(endpoint, { guardGb, guardPort, ...options } = {}) {
    if (typeof endpoint !== 'string' && !guardPort) throw new Error('connectOverCDP: say guardPort, the DevTools port, or the memory guard cannot find the app');
    const browser = await plain.connectOverCDP(endpoint, options);
    const port = guardPort ?? Number(/^\w+:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):(\d+)/.exec(endpoint)?.[1] ?? 0);
    let g = apps.get(port);
    if (port && (!g || g.gone || g.ended)) {
      g = guardProcess('', { port, ...(guardGb ? { limitGb: guardGb } : {}), end: () => browser.close().catch(() => {}) });
      if (g) apps.set(port, g);
    }
    if (g) guards.set(browser, g);
    return browser;
  },
  executablePath: (...a) => plain.executablePath(...a),
};
