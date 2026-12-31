import { describe, expect, it } from 'vitest';
import { LabelRoom, TIER, type Outcome } from './labelRoom';
import type { Written } from './abilityDraw';
import { allocated } from '../../data/fixtures/allocated';

const box = (key: number, x: number, y: number, far: number, w = 60, h = 16): Written => ({ key, x, y, w, h, far });

describe('one pass for every kind of word over the view', () => {
  it('names first, then status, abilities, lines and events; across kinds a word over another is counted at it', () => {
    const room = new LabelRoom();
    const got: Record<string, Outcome<Written>> = {};
    const keep = (k: string) => (w: Outcome<Written>) => (got[k] = w);
    // Handed in out of order, as the layers' frame callbacks run: events first, names last.
    room.ask('events', TIER.events, [box(1, 100, 100, 1), box(2, 400, 300, 1), box(3, 700, 100, 1)], 1000, 600, keep('events'));
    room.ask('abilities', TIER.ability, [box(1, 105, 102, 50), box(2, 700, 105, 50)], 1000, 600, keep('abilities'));
    room.ask('status', TIER.status, [box(1, 110, 98, 80)], 1000, 600, keep('status'));
    room.placed('names', [box(9, 400, 305, 0)], 1000, 600, keep('names'));
    room.flush();
    // The name stands before the event on it, even though the event is nearer.
    expect(got.names.map((o) => [o.item.key, o.more])).toEqual([[9, 1]]);
    // The status sign (tier 0) before the ability name and the event at the same place, nearer as those are.
    expect(got.status.map((o) => [o.item.key, o.more])).toEqual([[1, 2]]);
    // An ability name before the event on it; the event alone where nothing else is.
    expect(got.abilities.map((o) => [o.item.key, o.more])).toEqual([[2, 1]]);
    expect(got.events).toEqual([]);
    // Nobody in the picture is lost: written or counted.
    const all = Object.values(got).flat();
    expect(all.reduce((n, o) => n + 1 + o.more, 0)).toBe(7);
  });

  it('within a kind the nearest first, and every word with room is written', () => {
    const room = new LabelRoom();
    let ev: Outcome<Written> = [];
    const many = Array.from({ length: 300 }, (_, i) => box(i, 40 + (i % 15) * 64, 20 + Math.floor(i / 15) * 20, i));
    room.ask('events', TIER.events, [...many, box(1000, 40, 20, -1)], 1000, 420, (w) => (ev = w));
    room.flush();
    expect(ev).toHaveLength(300);
    expect(ev.find((o) => o.item.key === 1000)?.more).toBe(1);
  });

  it('calls each layer back once a pass, with nothing when nothing of it can be read', () => {
    const room = new LabelRoom();
    let calls = 0;
    room.ask('lines', TIER.lines, [box(1, -500, -500, 1)], 800, 600, (w) => {
      calls++;
      expect(w).toEqual([]);
    });
    room.flush();
    room.flush();
    expect(calls).toBe(1);
  });
});

// A copy of every word, a map and closures a word a frame, for the collector: 267 kB for a fight's 200 words, 27 kB now (2026-12-31).
it('places the words of a frame without a copy of them', () => {
  const room = new LabelRoom();
  const at = (key: number) => ({ key, x: (key * 137) % 1600, y: (key * 71) % 900, w: 80, h: 17, far: key % 50 });
  const names = Array.from({ length: 60 }, (_, i) => at(i));
  const events = Array.from({ length: 150 }, (_, i) => at(1000 + i));
  let written = 0;
  const bytes = allocated(2000, () => {
    room.placed('names', names, 1600, 900, (w) => void (written = w.length));
    room.ask('events', TIER.events, events, 1600, 900, (w) => void (written += w.length));
    room.flush();
  });
  expect(written).toBeGreaterThan(100);
  expect(bytes).toBeLessThan(80_000);
});
