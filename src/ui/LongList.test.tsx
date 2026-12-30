import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DRAWN_WHOLE, LongList, rowsInSight } from './LongList';

describe('a list of any length', () => {
  it('draws the rows in sight and a few each side', () => {
    expect(rowsInSight(500_000, 25, 0, 150)).toEqual([0, 18]);
    expect(rowsInSight(500_000, 25, 25_000, 150)).toEqual([988, 1018]);
    expect(rowsInSight(500_000, 25, 25 * 500_000 - 150, 150)).toEqual([499_982, 500_000]);
    // Fewer rows than were scrolled past.
    const [from, to] = rowsInSight(400, 25, 1e6, 150);
    expect(from).toBeLessThan(to);
    expect(to).toBe(400);
  });

  it('is whole while it is short, and as tall as whole when it is long', () => {
    const rows = (count: number) => renderToStaticMarkup(<LongList count={count} maxHeight={150} testid="l" row={(k) => <div key={k} className="team-row">{k}</div>} />);
    const count = (html: string) => html.split('team-row').length - 1;
    expect(count(rows(DRAWN_WHOLE))).toBe(DRAWN_WHOLE);
    const long = rows(100_000);
    expect(count(long)).toBeLessThan(60);
    const drawn = count(long);
    expect(long).toContain(`flex:0 0 ${(100_000 - drawn) * 26}px`);
  });
});
