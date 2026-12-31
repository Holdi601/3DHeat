/**
 * No test changes what 3DHeat keeps for the user of this machine (`%LOCALAPPDATA%\3DHeat`, `%APPDATA%`, on Linux and
 * macOS the folders that stand for them): trying is an error, and where the code swallows it the test file still fails.
 * Loaded before every test file (`vite.config.ts`, `setupFiles`). The tools' Python tests have the same in the kit
 * (`tools/extractor-kit/app/hidden.py`, `keep_out`).
 */
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { homedir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const NAMES = ['3dheat', 'io.github.holdi601'];
const TOPS =
  process.platform === 'win32'
    ? [
        [join(homedir(), 'AppData', 'Local'), NAMES],
        [join(homedir(), 'AppData', 'Roaming'), ['']],
      ]
    : [['.local', 'share'], ['.config'], ['Library', 'Application Support']].map((d) => [join(homedir(), ...d), NAMES]);

/** Whether a path lies there, whatever the environment says. */
export function ownFolder(path) {
  if (typeof path !== 'string' && !(path instanceof URL) && !Buffer.isBuffer(path)) return false;
  const p = resolve(path instanceof URL ? fileURLToPath(path) : String(path)).toLowerCase();
  return TOPS.some(([top, names]) => {
    const t = top.toLowerCase() + sep;
    return p.startsWith(t) && names.some((n) => p.slice(t.length).startsWith(n));
  });
}

/** What was tried; not empty: the test file fails. */
export const tried = [];

/** Function -> which of its arguments are paths that change. */
const CHANGES = {
  writeFile: [0], appendFile: [0], mkdir: [0], mkdtemp: [0], rename: [0, 1], unlink: [0], rm: [0], rmdir: [0], copyFile: [1], cp: [1],
  symlink: [1], link: [1], truncate: [0], utimes: [0],
};

function check(name, args, at) {
  for (const i of at) {
    if (!ownFolder(args[i])) continue;
    tried.push(`${name} ${args[i]}`);
    throw new Error(`a test changes the user's own folder: ${name} ${args[i]} (tools/own-folders-guard.mjs)`);
  }
}

function guard(of, name, at, only) {
  const real = of[name];
  if (typeof real !== 'function' || real.guarded) return;
  const g = function (...args) {
    if (!only || only(args)) check(name, args, at);
    return real.apply(this, args);
  };
  Object.assign(g, real, { guarded: true });
  of[name] = g;
}

const writes = ([, flags]) => (typeof flags === 'string' ? /[wa+]/.test(flags) : typeof flags === 'number' && (flags & 3) !== 0);
for (const [name, at] of Object.entries(CHANGES)) {
  guard(fs, `${name}Sync`, at);
  guard(fs, name, at);
  guard(fs.promises, name, at);
}
for (const [of, name] of [[fs, 'openSync'], [fs, 'open'], [fs.promises, 'open']]) guard(of, name, [0], writes);
guard(fs, 'createWriteStream', [0]);
syncBuiltinESMExports();
