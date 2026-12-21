import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  vi.stubGlobal('window', Object.assign(globalThis, { addEventListener: () => {}, removeEventListener: () => {} }));
  vi.stubGlobal('document', { querySelectorAll: () => [], addEventListener: () => {} });
});

import { pageSettings } from '../shell/commands';

describe('"Find a setting" on a page', () => {
  const labels = (s: string) => s === 'replay.labels.title';

  it('finds the lines of the sections on the page that have every word, with the part each is in', () => {
    const found = pageSettings('match', 'size', labels);
    expect(found.length).toBeGreaterThan(0);
    for (const f of found) {
      expect(f.path[0]).toBe('replay.labels.title');
      expect(`${f.label} ${f.part}`.toLowerCase()).toContain('size');
      expect(f.part.startsWith('Labels')).toBe(true);
    }
  });

  it('a part by its name brings its lines, words in any order', () => {
    expect(pageSettings('match', 'labels', labels).length).toBeGreaterThan(pageSettings('match', 'size', labels).length);
    expect(pageSettings('match', 'SIZE label', labels)).toEqual(pageSettings('match', 'label size', labels));
  });

  it('nothing for a word that fits nothing, for nothing typed, and for sections on other pages', () => {
    expect(pageSettings('match', 'zzqx', labels)).toEqual([]);
    expect(pageSettings('match', '  ', labels)).toEqual([]);
    expect(pageSettings('match', 'size', () => false)).toEqual([]);
  });
});
