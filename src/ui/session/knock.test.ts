import { describe, expect, it } from 'vitest';
import { knocking, lineGone } from './RoomPrompts';

const s = { state: 'joined', role: 'host', panel: false, tries: 0, waiting: [{ id: 7, name: 'Bea', since: 0 }] } as Parameters<typeof knocking>[0];

// 2026-12-31: a friend who types the password waits for the host; with the panel closed the host saw a small number only.
describe('over the view while the panel is closed', () => {
  it('the host and admins see who knocks; nobody else does, and not twice beside the panel', () => {
    expect(knocking(s)?.name).toBe('Bea');
    expect(knocking({ ...s, role: 'admin' })?.name).toBe('Bea');
    expect(knocking({ ...s, role: 'elevated' })).toBeUndefined();
    expect(knocking({ ...s, panel: true })).toBeUndefined();
    expect(knocking({ ...s, waiting: [] })).toBeUndefined();
  });
  it('a member is told that the line is gone once it is no short drop', () => {
    expect(lineGone({ ...s, state: 'reconnecting', tries: 1 })).toBe(false);
    expect(lineGone({ ...s, state: 'reconnecting', tries: 4 })).toBe(true);
    expect(lineGone({ ...s, state: 'reconnecting', tries: 4, panel: true })).toBe(false);
    expect(lineGone({ ...s, tries: 4 })).toBe(false);
  });
});
