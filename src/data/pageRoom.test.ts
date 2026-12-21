import { describe, expect, it, vi } from 'vitest';
import { noteRefusal, onMemoryRefused, RELIEVE_EVERY_MS, SAY_EVERY_MS, setMemorySaid } from './pageRoom';

describe('an allocation refused', () => {
  it('lets go of what can be loaded again, and says so once', () => {
    const free = vi.fn();
    const said = vi.fn();
    setMemorySaid(said);
    const off = onMemoryRefused(() => {
      throw new Error('one that fails keeps no other from making room');
    });
    onMemoryRefused(free);
    expect(noteRefusal('pack figure x: no readable model', 0)).toBe(false);
    expect(free).not.toHaveBeenCalled();
    expect(noteRefusal('RangeError: Array buffer allocation failed', 0)).toBe(true);
    // Refusals come in runs: the heap is collected before room is made again.
    expect(noteRefusal('pack figure x: RangeError: Array buffer allocation failed', 100)).toBe(true);
    expect([free.mock.calls.length, said.mock.calls.length]).toEqual([1, 1]);
    noteRefusal('out of memory', RELIEVE_EVERY_MS + 1);
    expect([free.mock.calls.length, said.mock.calls.length]).toEqual([2, 1]);
    noteRefusal('out of memory', SAY_EVERY_MS + 1);
    expect([free.mock.calls.length, said.mock.calls.length]).toEqual([3, 2]);
    off();
  });
});
