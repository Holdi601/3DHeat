import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ColumnMapping } from '../state/types';
import { onDemandEligible } from './columnSource';
import { coreColumnsPerRow } from './memory';
import { leaveInFiles, PAGE_COLUMN_ROOM, UNREAD_COLUMNS } from './pageColumns';

const mapping = (extra: string[], more: Partial<ColumnMapping> = {}) =>
  ({ x: 'x', y: 'y', z: 'z', time: 'time', personId: 'player', teamId: 'team', extra, onDemand: [], extraNumeric: {}, rowFilter: [], ...more }) as unknown as ColumnMapping;

describe('columns a very large load leaves in the files', () => {
  it('leaves a load that fits as it is', () => {
    const m = mapping(['health', 'xRaw', 'yRaw']);
    expect(leaveInFiles(m, 1_000_000, 45)).toBe(m);
  });

  it('leaves out only as many unread columns as it takes, and never one a view reads', () => {
    const m = mapping(['health', 'xRaw', 'yRaw', 'zRaw', 'roll']);
    const steady = coreColumnsPerRow(m, 2);
    const rows = Math.floor(PAGE_COLUMN_ROOM / (steady - 6));
    const out = leaveInFiles(m, rows, 2);
    expect(out.onDemand).toEqual(['xRaw', 'yRaw']);
    expect(out.extra).toEqual(['health', 'zRaw', 'roll']);
    expect(rows * (steady - 8)).toBeLessThanOrEqual(PAGE_COLUMN_ROOM);
    expect(leaveInFiles(m, rows * 100, 2).extra).toEqual(['health', 'roll']);
  });

  it('keeps a column the row filter reads', () => {
    const m = mapping(['xRaw', 'yRaw'], { rowFilter: [{ column: 'xRaw', kind: 'set', values: ['1'] }] as unknown as ColumnMapping['rowFilter'] });
    expect(leaveInFiles(m, 1e10, 2).extra).toEqual(['xRaw']);
  });

  it('names no column that the viewer reads by name', () => {
    let src = '';
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) {
          // src/samematch reads every column from the files themselves, before a load: nothing of a page's.
          if (e.name !== 'i18n' && e.name !== 'samematch') walk(p);
        } else if (/\.tsx?$/.test(e.name) && !/\.test\./.test(e.name) && e.name !== 'pageColumns.ts') src += readFileSync(p, 'utf8').toLowerCase();
      }
    };
    walk(path.resolve(__dirname, '..'));
    const named = UNREAD_COLUMNS.filter((c) => new RegExp(`['"\`]${c.toLowerCase()}['"\`]`).test(src));
    expect(named).toEqual([]);
    expect(UNREAD_COLUMNS.filter((c) => !onDemandEligible(c))).toEqual([]);
    // Reads every source file: slow on a busy disk.
  }, 30_000);
});
