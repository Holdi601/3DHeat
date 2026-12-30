/**
 * What a browser probe owes this machine: nothing of its levels and models listed or loaded, no error report sent, and a
 * browser that is ended when it holds too much memory (one grew to 25 GB and nearly took the PC down).
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const MARK = `--heat3d-probe-${process.pid}`;

/** The dev server's environment: only `scratch`'s own (empty) levels folder, no figure or model pack. */
export function guardedEnv(scratch) {
  mkdirSync(join(scratch, 'levels'), { recursive: true });
  return { ...process.env, BROWSER: 'none', HEAT3D_LEVELS: join(scratch, 'levels'), HEAT3D_FIGURE_PACK: join(scratch, 'none'), HEAT3D_MODEL_PACK: join(scratch, 'none') };
}

/** Arguments for the browser: its report relay blocked, few helper processes, and the mark the watchdog finds it by. */
export const GUARD_ARGS = ['--renderer-process-limit=2', '--num-raster-threads=2', '--host-resolver-rules=MAP *.workers.dev ~NOTFOUND', MARK];

/** Bytes this probe's browser holds now; 0 where it cannot tell. */
export function browserBytes() {
  if (process.platform !== 'win32') return 0;
  try {
    const ps = `(Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*${MARK}*' } | Measure-Object -Property PrivatePageCount -Sum).Sum`;
    return Number(execFileSync('powershell.exe', ['-NoProfile', '-Command', ps], { encoding: 'utf8', windowsHide: true }).trim()) || 0;
  } catch {
    return 0;
  }
}

/** Ends `browser` once it holds more than `limitGb`, and says so through `onTooBig`. Returns how to stop looking. */
export function watchBrowser(browser, limitGb, onTooBig) {
  const timer = setInterval(() => {
    const b = browserBytes();
    if (b <= limitGb * 2 ** 30) return;
    clearInterval(timer);
    onTooBig(`the browser held ${(b / 2 ** 30).toFixed(1)} GB (limit ${limitGb} GB): ended`);
    browser.close().catch(() => {});
  }, 5000);
  return () => clearInterval(timer);
}
