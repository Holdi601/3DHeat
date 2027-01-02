import { describe, expect, it } from 'vitest';
import { FRAME_AT, PacketWriter, SECTION } from './framePacket';
import { BEAT_MS, SETTLE_MS, StillPackets } from './stillPackets';

const FRAME = Math.max(...Object.values(FRAME_AT)) + 4;
/** A packet as `NativeRenderer.render` writes one: the picture it names, the frame's block at `t`, a plan. */
function packet(w: PacketWriter, seq: number, t: number, o: { show?: number; zoom?: number; plan?: number[] } = {}): Uint32Array {
  w.begin(seq);
  if (o.show) {
    w.open(SECTION.show);
    w.word(o.show);
    w.close();
  }
  const f = new Float32Array(FRAME);
  f[FRAME_AT.viewProj] = o.zoom ?? 1;
  f[FRAME_AT.spinTime] = t / 1000;
  f[FRAME_AT.frameTime] = t;
  w.open(SECTION.frame);
  w.floats(f);
  w.close();
  w.open(SECTION.plan);
  w.words(o.plan ?? []);
  w.close();
  return w.written();
}

/** How many of a second's packets at 120 a second go, each made by `of`. */
function sent(s: StillPackets, from: number, ms: number, of: (seq: number, t: number) => [Uint32Array, boolean]): number {
  let n = 0;
  for (let t = from, i = 1; t < from + ms; t += 1000 / 120, i++) {
    const [words, quiet] = of(i, t);
    if (!s.stays(words, quiet, t)) n++;
  }
  return n;
}

describe('the packets of a picture that stands still', () => {
  const w = new PacketWriter();

  it('go on for a moment, then a few a second', () => {
    const s = new StillPackets();
    const first = sent(s, 1000, SETTLE_MS, (i, t) => [packet(w, i, t), true]);
    expect(first).toBeGreaterThanOrEqual(59);
    const later = sent(s, 1000 + SETTLE_MS, 10_000, (i, t) => [packet(w, i, t), true]);
    expect(later).toBeLessThanOrEqual(10_000 / BEAT_MS + 1);
    expect(later).toBeGreaterThan(30);
  });

  it('all go while anything else than the clock changes', () => {
    for (const of of [
      (i: number, t: number) => packet(w, i, t, { zoom: 1 + i * 1e-4 }),
      (i: number, t: number) => packet(w, i, t, { plan: [i] }),
      (i: number, t: number) => packet(w, i, t, { plan: new Array<number>(i % 2).fill(0) }),
    ])
      expect(sent(new StillPackets(), 0, 3000, (i, t) => [of(i, t), true])).toBe(360);
  });

  it('all go while the scene is drawn or something is on its way', () => {
    expect(sent(new StillPackets(), 0, 3000, (i, t) => [packet(w, i, t), false])).toBe(360);
  });

  it('go at once when the picture changes after standing still', () => {
    const s = new StillPackets();
    sent(s, 0, 3000, (i, t) => [packet(w, i, t), true]);
    expect(s.stays(packet(w, 999, 3001, { zoom: 2 }), true, 3001)).toBe(false);
    expect(s.stays(packet(w, 1000, 3009, { zoom: 2 }), true, 3009)).toBe(false);
  });

  it('a picture named for showing is no change of what is drawn', () => {
    const s = new StillPackets();
    const n = sent(s, 0, 10_000, (i, t) => [packet(w, i, t, { show: i % 3 ? 0 : i }), true]);
    expect(n).toBeLessThan(110);
  });
});
