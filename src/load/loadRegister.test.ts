import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { fail, finish, loadParts, missing, report, resetLoads, type LoadPart } from './register';
import { DONE_MS, QUIET_MS, amount, lineOf } from './line';
import { REPORTERS } from './sources';

const part = (p: Partial<LoadPart> & Pick<LoadPart, 'id' | 'kind' | 'state'>): LoadPart => ({ since: 0, ended: 0, ...p });

describe('the load register', () => {
  beforeEach(() => resetLoads());

  it('keeps a part from its start to its end, and starts it again after', () => {
    report('a', { kind: 'figures', done: 2, total: 5, unit: 'count' });
    expect(loadParts()[0]).toMatchObject({ id: 'a', state: 'working', done: 2, total: 5 });
    finish('a');
    expect(loadParts()[0]).toMatchObject({ state: 'done', done: 5 });
    report('a', { kind: 'figures' });
    // A new run: the old counts are not its own.
    expect(loadParts()[0].done).toBeUndefined();
    // Another unit within a run: the share of a file, then rows by count, never "1,457,799 of 1" (2026-12-31).
    report('r', { kind: 'rows', done: 1, total: 1, unit: 'share' });
    report('r', { kind: 'rows', done: 1457799, unit: 'count' });
    const r = loadParts().find((p) => p.id === 'r')!;
    expect([r.done, r.total]).toEqual([1457799, undefined]);
    finish('r');
    fail('b', 'level', 'broken file');
    missing('c', 'weapons', '8 weapons have no model on this PC');
    expect(loadParts().map((p) => [p.id, p.state])).toEqual([
      ['r', 'done'],
      ['b', 'failed'],
      ['a', 'working'],
      ['c', 'missing'],
    ]);
  });
});

describe('the load line', () => {
  it('stays away for parts quicker than a moment', () => {
    const l = lineOf([part({ id: 'a', kind: 'level', state: 'working', since: 0 })], QUIET_MS - 100, 0);
    expect(l.mode).toBe('hidden');
    expect(l.nextMs).toBe(100);
    expect(lineOf([part({ id: 'a', kind: 'level', state: 'working', since: 0 })], QUIET_MS, 0).mode).toBe('loading');
  });

  it('says counts only where they are known, never a made-up share', () => {
    expect(amount(part({ id: 'a', kind: 'figures', state: 'working', done: 12, total: 20, unit: 'count' }))).toBe('12 of 20');
    expect(amount(part({ id: 'a', kind: 'rows', state: 'working', done: 0.64, total: 1, unit: 'share' }))).toBe('64 %');
    expect(amount(part({ id: 'a', kind: 'level', state: 'working', done: 62 * 2 ** 20, total: 140 * 2 ** 20, unit: 'bytes' }))).toMatch(/^62(\.0)? MB of 140(\.0)? MB$/);
    expect(amount(part({ id: 'a', kind: 'figures', state: 'working', done: 7, unit: 'count' }))).toBe('7 (size not known yet)');
    expect(amount(part({ id: 'a', kind: 'level', state: 'working' }))).toBe('working');
    const l = lineOf(
      [part({ id: 'f', kind: 'figures', state: 'working', done: 12, total: 20, unit: 'count' }), part({ id: 's', kind: 'surfaces', state: 'working', done: 0.64, total: 1, unit: 'share' })],
      1000,
      0,
    );
    expect(l.text).toBe('Loading: figures 12 of 20, map surfaces 64 %');
  });

  it('says "Everything loaded" a moment after the last part, then goes', () => {
    const done = [part({ id: 'a', kind: 'level', state: 'done', since: 0, ended: 1000 })];
    expect(lineOf(done, 1100, 1000)).toMatchObject({ mode: 'done', text: 'Everything loaded' });
    expect(lineOf(done, 1000 + DONE_MS + 1, 1000).mode).toBe('hidden');
    // Never shown (all quick): no "Everything loaded" either.
    expect(lineOf(done, 1100, 0).mode).toBe('hidden');
  });

  it('keeps what failed or is missing, in another look than finished', () => {
    const l = lineOf([part({ id: 'w', kind: 'weapons', state: 'missing', why: '8 weapons have no model on this PC' })], 5000, 0);
    expect(l).toMatchObject({ mode: 'incomplete', text: 'Loaded, but: 8 weapons have no model on this PC' });
  });
});

/** Every source file under src, tests left out. */
function sources(dir: string, out: string[] = []): string[] {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) sources(p, out);
    else if (/\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f)) out.push(p);
  }
  return out;
}

describe('every loader reports to the register', () => {
  // A new loader that says "loading" in its own panel only: the line would not know it (2026-12-31).
  it('names every file with words of loading in the list, or the file reports itself', () => {
    const src = join(__dirname, '..');
    const says = /t\('[a-zA-Z.]*(loading|Loading|progress|Progress|uploading|downloading)[a-zA-Z.]*'/;
    const unknown: string[] = [];
    for (const p of sources(src)) {
      const rel = relative(src, p).replace(/\\/g, '/');
      if (rel.startsWith('load/') || rel.startsWith('i18n/')) continue;
      const text = readFileSync(p, 'utf8');
      if (!says.test(text)) continue;
      if (/from '(\.\.\/)+load\/(register|useLoadPart)'/.test(text)) continue;
      if (!REPORTERS[rel]) unknown.push(rel);
    }
    expect(unknown, 'add each to REPORTERS in load/sources.ts, or report() from it').toEqual([]);
  });

  it('lists only files that are still there', () => {
    const src = join(__dirname, '..');
    for (const rel of Object.keys(REPORTERS)) expect(() => statSync(join(src, rel)), rel).not.toThrow();
  });
});

describe('where the line stands', () => {
  // On every tab, not only the heat's, and in the view, so never over the time bar.
  it('is in the view of every tab, and bottom left over the key hints', () => {
    const app = readFileSync(join(__dirname, '../App.tsx'), 'utf8');
    const at = app.indexOf('<LoadLine />');
    expect(at).toBeGreaterThan(app.indexOf('<SessionLayer />'));
    expect(at).toBeLessThan(app.indexOf('<div className="timeline-bar">'));
    expect(app.slice(app.lastIndexOf('{', at), at)).not.toMatch(/Tab \?/);
    const css = readFileSync(join(__dirname, '../ui/load/loadLine.css'), 'utf8');
    expect(css).toMatch(/\.load-line \{[^}]*bottom: 12px/);
    expect(css).toMatch(/\.stage:has\(\.help\) \.load-line \{[^}]*bottom: 60px/);
  });
});
