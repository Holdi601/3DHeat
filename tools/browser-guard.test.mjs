import { spawn } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { getPriority } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { chromium, guardProcess, steadyArgs, treeOf } from './browser-guard.mjs';

const ROOT = join(import.meta.dirname, '..');
const scripts = ['tools', 'native/tools'].flatMap((d) =>
  readdirSync(join(ROOT, d))
    .filter((f) => /\.(mjs|cjs|js|ts|py)$/.test(f) && !f.startsWith('browser-guard'))
    .map((f) => ({ file: `${d}/${f}`, text: readFileSync(join(ROOT, d, f), 'utf8') })),
);

const started = [];
const run = (code, ...args) => {
  const p = spawn(process.execPath, ['-e', code, ...args], { windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'] });
  started.push(p);
  return p;
};
afterAll(() => started.forEach((p) => p.kill()));
const line = (p) => new Promise((r) => p.stdout.once('data', (d) => r(String(d).trim())));
const alive = (pid) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};
const until = async (f, ms = 60_000) => {
  for (const end = Date.now() + ms; !f() && Date.now() < end; ) await new Promise((r) => setTimeout(r, 100));
  return f();
};

describe('the memory guard of a test browser', () => {
  it('starts one that draws with the processor without the engine that keeps memory for every blurred picture, one on the card as it is', () => {
    const soft = ['--use-gl=angle', '--use-angle=swiftshader'];
    expect(steadyArgs(soft)).toEqual([...soft, '--disable-skia-graphite']);
    expect(steadyArgs([...soft, '--enable-skia-graphite'])).toEqual([...soft, '--enable-skia-graphite']);
    expect(steadyArgs(['--use-angle=d3d11'])).toEqual(['--use-angle=d3d11']);
  });

  it('counts what a program started, at any depth, and nothing else', () => {
    const all = [[1, 0], [10, 1], [11, 10], [12, 11], [20, 1], [21, 20]].map(([pid, ppid]) => ({ pid, ppid, bytes: 1 }));
    expect(treeOf(all, new Set([10])).map((p) => p.pid).sort()).toEqual([10, 11, 12]);
    // The program itself gone: what it had started counts on.
    expect(treeOf(all.filter((p) => p.pid !== 10), new Set([10, 11, 12])).map((p) => p.pid).sort()).toEqual([11, 12]);
  });

  it("ends the whole tree once a grandchild fills the memory, without the mark on its command line, and leaves the others", async () => {
    const mark = `--guard-test-${process.pid}`;
    const other = run('setInterval(() => {}, 1000); console.log(process.pid)');
    // As a browser: the marked program holds little, what it started (a page, the graphics process) grows.
    const grow = "const a = []; console.log(process.pid); setInterval(() => a.length < 50 && a.push(Buffer.alloc(16 * 2 ** 20, 1)), 20)";
    const mid = `const c = require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(grow)}], { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true }); c.stdout.on('data', (d) => console.log(String(d).trim())); setInterval(() => {}, 1000)`;
    const said = [];
    const browser = run(mid, '--', mark);
    const child = Number(await line(browser));
    const g = guardProcess(mark, { limitGb: 0.5, onEnd: (why) => said.push(why) });
    expect(await until(() => said.length > 0)).toBe(true);
    expect(said[0]).toMatch(/held 0\.\d GB \(limit 0\.5 GB\): ended/);
    expect(g.processes).toBeGreaterThanOrEqual(2);
    expect(await until(() => !alive(browser.pid) && !alive(child), 10_000)).toBe(true);
    expect(alive(other.pid)).toBe(true);
  });

  it.runIf(process.platform === 'win32')('puts a graphics process that draws with the processor behind everything else, and no other', async () => {
    const mark = (of) => `--guard-test-${of}-${process.pid}`;
    const high = "require('os').setPriority(-7); console.log(process.pid); setInterval(() => {}, 1000)";
    const kid = (...args) => `require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(high)}, '--', ...${JSON.stringify(args)}], { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true }).stdout.on('data', (d) => console.log(String(d).trim()));`;
    const soft = run(`${kid('--use-angle=swiftshader-webgl')} setInterval(() => {}, 1000)`, '--', mark('soft'));
    const card = run(`${kid('--use-angle=d3d11')} setInterval(() => {}, 1000)`, '--', mark('card'));
    const [a, b] = [Number(await line(soft)), Number(await line(card))];
    guardProcess(mark('soft'), { onEnd: () => {} });
    const g = guardProcess(mark('card'), { onEnd: () => {} });
    try {
      expect(await until(() => getPriority(a) > 0)).toBe(true);
      expect(await until(() => g.processes >= 2)).toBe(true);
      await new Promise((r) => setTimeout(r, 3000));
      expect(getPriority(b)).toBeLessThan(0);
    } finally {
      for (const pid of [a, b]) process.kill(pid);
    }
  });

  it.runIf(process.platform === 'win32')("finds the app by its window's DevTools port and ends it whole; another's app is left alone", async () => {
    const listen = "const s = require('net').createServer().listen(0, '127.0.0.1', () => console.log(s.address().port)); globalThis.a = Buffer.alloc(300 * 2 ** 20, 1)";
    const app = run(`const c = require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(listen)}], { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true }); c.stdout.on('data', (d) => console.log(String(d).trim())); setInterval(() => {}, 1000)`);
    const said = [];
    guardProcess('', { port: Number(await line(app)), limitGb: 0.2, onEnd: (why) => said.push(why) });
    expect(await until(() => said.length > 0)).toBe(true);
    expect(said[0]).toMatch(/limit 0\.2 GB\): ended/);
    expect(await until(() => !alive(app.pid), 10_000)).toBe(true);
    // Listened to by this very process, which no script of ours started.
    const { createServer } = await import('node:net');
    const s = createServer();
    await new Promise((r) => s.listen(0, '127.0.0.1', r));
    const g = guardProcess('', { port: s.address().port, limitGb: 0.0001, onEnd: (why) => said.push(why) });
    expect(await until(() => g.gone)).toBe(true);
    expect(said).toHaveLength(1);
    s.close();
  });

  it('does not take a connection it could not guard', async () => {
    await expect(chromium.connectOverCDP({ send() {}, close() {} })).rejects.toThrow(/guardPort/);
  });

  it('is on every browser a tool starts: `chromium` comes from browser-guard.mjs, never from Playwright', () => {
    const users = scripts.filter((s) => s.text.includes('browser-guard.mjs'));
    expect(users.length).toBeGreaterThan(150);
    for (const s of scripts) {
      expect(s.text.match(/(?:from|import\(|require\()\s*['"]playwright[^'"]*['"]/g) ?? [], `${s.file}: take chromium from tools/browser-guard.mjs`).toEqual([]);
      // The app over a connection of the script's own: the guard needs its port (2026-12-31: it saw nothing of it).
      for (const [call] of s.text.matchAll(/connectOverCDP\((?!endpoint|\s*[`'"])[^\n]*/g)) expect(call, `${s.file}: say guardPort`).toContain('guardPort');
      // A guard of its own that looks for a mark on command lines sees the main process only.
      expect(/Win32_Process[^\n]*CommandLine -like '\*\$\{MARK\}/.test(s.text), `${s.file}: give the limit as guardGb`).toBe(false);
    }
  });
});
