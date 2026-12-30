import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { meGame, meIn, useMe } from './meStore';

describe('who "you" are (R3-2)', () => {
  it("is the file's recording player first, else the one marked for that game", () => {
    expect(meIn({ byGame: { wt: 'Ann' }, recorded: null }, 'wt')).toBe('Ann');
    expect(meIn({ byGame: { wt: 'Ann' }, recorded: null }, 'cs2')).toBeNull();
    expect(meIn({ byGame: { wt: 'Ann' }, recorded: 'Bob' }, 'wt')).toBe('Bob');
    expect(meGame({ axes: { game: 'wt' } })).toBe('wt');
    expect(meGame(null)).toBe('');
  });
  it('marks and forgets per game', () => {
    useMe.getState().setMine('g', 'Ann');
    expect(useMe.getState().byGame.g).toBe('Ann');
    useMe.getState().setMine('g', null);
    expect(useMe.getState().byGame.g).toBeUndefined();
  });
  it('is never read by the session code (nothing of it is sent)', () => {
    const files: string[] = [];
    const walk = (d: string) => {
      for (const f of readdirSync(d)) {
        const p = join(d, f);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.tsx?$/.test(f)) files.push(p);
      }
    };
    walk(join(__dirname, '..', 'session'));
    const readers = files.filter((f) => /state\/meStore'|\buseMe\b|'heat3d\.me'/.test(readFileSync(f, 'utf8')));
    expect(readers).toEqual([]);
  });
});
