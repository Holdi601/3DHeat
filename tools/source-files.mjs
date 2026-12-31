/**
 * Every source file with its text, for the tests that look for something in all of the code. Read one by one, 2,500
 * files took each of those tests 7 s on a quiet PC and over 30 s on a busy one; so the texts are kept in one file
 * between the tests, and only a file that has changed since is read again.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

const under = (dir, rel = '') =>
  readdirSync(join(dir, rel), { withFileTypes: true }).flatMap((e) => {
    const at = rel ? `${rel}/${e.name}` : e.name;
    return e.isDirectory() ? under(dir, at) : /\.tsx?$/.test(e.name) ? [at] : [];
  });

/** The `.ts` and `.tsx` files under `dir`: `{ rel, text }`, `rel` from `dir` with forward slashes. Tests only if asked for. */
export function sourceFiles({ dir = join(ROOT, 'src'), kept = join(ROOT, 'node_modules/.cache/heat3d-sources'), tests = false } = {}) {
  const file = join(kept, `${createHash('sha256').update(dir).digest('hex').slice(0, 16)}.json`);
  let known = {};
  try {
    known = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    // Nothing kept yet.
  }
  let read = 0;
  const now = {};
  for (const rel of under(dir)) {
    const s = statSync(join(dir, rel));
    const as = `${s.mtimeMs} ${s.size}`;
    if (known[rel]?.as === as) now[rel] = known[rel];
    else {
      now[rel] = { as, text: readFileSync(join(dir, rel), 'utf8') };
      read++;
    }
  }
  if (read || Object.keys(known).length !== Object.keys(now).length) {
    // Whole or not at all: another test may be looking. Whoever comes second leaves the other's.
    const part = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}`;
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(part, JSON.stringify(now));
    try {
      renameSync(part, file);
    } catch {
      unlinkSync(part);
    }
  }
  return Object.entries(now)
    .filter(([rel]) => tests || !/\.test\.tsx?$/.test(rel))
    .map(([rel, { text }]) => ({ rel, text }));
}
