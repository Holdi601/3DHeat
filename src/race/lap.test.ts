import { describe, expect, it } from 'vitest';
import { formatDuration } from '../data/memory';
import { clockText } from '../outcome/narrate';
import { clock } from '../ui/replay/hooks';
import { formatLapTime } from './lap';

describe('times written as minutes and seconds', () => {
  it('never has sixty seconds in a minute', () => {
    expect(formatLapTime(119.9996)).toBe('2:00.000');
    expect(formatLapTime(59.9997)).toBe('1:00.000');
    expect(formatLapTime(89.616)).toBe('1:29.616');
    expect(formatLapTime(42.5)).toBe('42.500');
    // The clock over a replay read this for a moment before every full minute.
    expect(clock(59.96)).toBe('1:00.0');
    expect(clock(59.94)).toBe('0:59.9');
    expect(clockText(119.6)).toBe('2:00');
    expect(clockText(59.7)).toBe('1:00');
    expect(clockText(12)).toBe('12 s');
    expect(formatDuration(179.7)).toContain('3');
    expect(formatDuration(179.7)).not.toContain('60');
  });
});
