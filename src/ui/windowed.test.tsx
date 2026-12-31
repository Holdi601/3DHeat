import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Windowed } from './windowed';
import { WindowedList } from './WindowedList';

describe('a long list on the page', () => {
  it('puts the blocks in sight and one on either side, and keeps the whole height', () => {
    const w = new Windowed(100_000, 20, 20);
    expect(w.at(0, 260)).toEqual({ from: 0, to: 2, before: 0, after: 100_000 * 20 - 800 });
    const mid = w.at(1_000_000, 260);
    expect([mid.from, mid.to]).toEqual([2499, 2502]);
    expect(mid.before + mid.after + (mid.to - mid.from) * 400).toBe(2_000_000);
    // At the end, and scrolled past it (a filter made the list shorter).
    expect(w.at(2_000_000 - 260, 260).to).toBe(5000);
    expect(w.at(9_999_999, 260).to).toBe(5000);
    expect(new Windowed(0, 20, 20).at(0, 260)).toEqual({ from: 0, to: 0, before: 0, after: 0 });
  });

  it('goes by the heights as laid out, the rest by their mean', () => {
    const w = new Windowed(90, 20, 20);
    expect(w.took(0, 800)).toBe(true);
    expect(w.took(0, 800)).toBe(false);
    expect(w.height(1)).toBe(800);
    // The last block has ten rows only.
    expect(w.height(4)).toBe(400);
    expect(w.took(0, 600)).toBe(true);
    expect(w.height(1)).toBe(600);
    expect(w.at(650, 260)).toMatchObject({ from: 0, to: 3 });
    expect(w.took(7, 100)).toBe(false);
  });

  it('makes few rows however long the list is', () => {
    let made = 0;
    const html = renderToStaticMarkup(
      <WindowedList items={Array.from({ length: 50_000 }, (_, i) => i)} row={(i) => (made++, <button key={i}>{i}</button>)} />,
    );
    expect(made).toBeLessThanOrEqual(60);
    expect(html).toContain('<button>0</button>');
    expect(html).not.toContain('<button>600</button>');
  });
});
