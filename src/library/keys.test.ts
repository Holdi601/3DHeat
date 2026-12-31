import { describe, expect, it } from 'vitest';
import { gridHears } from './LibraryView';

const at = (tag: string) => ({ closest: (sel: string) => (sel.split(', ').includes(tag) ? {} : null) }) as unknown as Element;

describe('the Library\'s keys', () => {
  it('leave a question and a focused button alone: Enter there answers or presses, and opens no match besides', () => {
    expect(gridHears({ key: 'Enter' }, at('div'), false)).toBe(true);
    expect(gridHears({ key: 'Enter' }, at('button'), false)).toBe(false);
    expect(gridHears({ key: 'ArrowDown' }, at('button'), false)).toBe(true);
    expect(gridHears({ key: 'Enter' }, null, false)).toBe(true);
    // "Put the replays into the recycle bin?": neither opened nor marked meanwhile.
    for (const key of ['Enter', 'x', 'Escape', 'ArrowDown']) expect(gridHears({ key }, at('div'), true), key).toBe(false);
  });
});
