import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Item } from './api';
import { lib } from './api';
import { pick } from './LibraryGrid';
import { PAGE, useLibrary } from './store';

const page = (n: number, first = 0) => Array.from({ length: PAGE }, (_, i) => ({ id: first + n * PAGE + i }) as Item);
const plain = { ctrlKey: false, metaKey: false, shiftKey: false };
const shift = { ...plain, shiftKey: true };
const settled = () => new Promise((r) => setTimeout(r, 5));
const start = useLibrary.getState();

afterEach(() => {
  vi.restoreAllMocks();
  useLibrary.setState(start, true);
});

describe('a run selected with Shift', () => {
  it('holds what lies between, also the pages never scrolled to', async () => {
    vi.spyOn(lib, 'ids').mockResolvedValue({ ids: Array.from({ length: 5 * PAGE }, (_, i) => i) });
    // The first page and the last: the scroll bar was pulled over the three between.
    useLibrary.setState({ pages: { 0: page(0), 4: page(4) }, total: 5 * PAGE });
    pick(plain, 10, 10);
    pick(shift, 4 * PAGE + 5, 4 * PAGE + 5);
    await settled();
    expect(useLibrary.getState().selected.size).toBe(4 * PAGE - 4);
  });

  it('begins at the item that was clicked, not at its old place in the listing', async () => {
    // Three new replays came in at the top meanwhile.
    vi.spyOn(lib, 'ids').mockResolvedValue({ ids: [900, 901, 902, ...Array.from({ length: 50 }, (_, i) => i)] });
    useLibrary.setState({ pages: { 0: page(0).slice(0, 50) }, total: 50 });
    pick(plain, 4, 4);
    useLibrary.setState({ pages: { 0: [900, 901, 902, ...Array.from({ length: 50 }, (_, i) => i)].map((id) => ({ id }) as Item) }, total: 53 });
    pick(shift, 10, 7);
    await settled();
    expect([...useLibrary.getState().selected]).toEqual([4, 5, 6, 7]);
  });

  it('is there at once where everything is in memory, and a later click keeps its own', async () => {
    const ids = vi.spyOn(lib, 'ids').mockResolvedValue({ ids: Array.from({ length: 5 * PAGE }, (_, i) => i) });
    useLibrary.setState({ pages: { 0: page(0), 4: page(4) }, total: 5 * PAGE });
    pick(plain, 3, 3);
    pick(shift, 6, 6);
    expect([...useLibrary.getState().selected].sort()).toEqual([3, 4, 5, 6]);
    expect(ids).not.toHaveBeenCalled();
    pick(shift, 4 * PAGE, 4 * PAGE);
    pick(plain, 1, 1);
    await settled();
    expect([...useLibrary.getState().selected]).toEqual([1]);
  });
});
