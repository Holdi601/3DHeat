import { describe, expect, it } from 'vitest';
import type { Dataset } from '../state/types';
import { BLOCKS_A_FRAME, BLOCK_ROWS, BOX_WORDS, SampleBoxes, sampleRoom, type SampleView } from './sampleBoxes';
import { PacketWriter, SECTION, writeSampleBoxes } from './native/framePacket';

const N = BLOCK_ROWS * 20 + 77;
const dataset = {
  count: N,
  px: Float32Array.from({ length: N }, (_, i) => i),
  py: new Float32Array(N),
  pz: new Float32Array(N),
  yaw: null,
  pitch: null,
  personId: Uint32Array.from({ length: N }, (_, i) => i % 3),
} as unknown as Dataset;
const owner = {};
const view = (o: Partial<SampleView> = {}): SampleView => ({ owner, dataset, list: null, lo: 0, hi: N, look: [], shown: () => true, colours: new Float32Array(9).fill(1), keep: null, room: 1e9, ...o });

/** The rows on the picture, as a card that keeps what it is given would draw them. */
class Card {
  held = new Map<number, Uint32Array>();
  sent = 0;
  draw(s: SampleBoxes): number[] {
    for (const id of s.takeGone()) this.held.delete(id);
    const rows: number[] = [];
    for (const d of s.draws) {
      if (d.block.data) {
        this.held.set(d.block.id, d.block.data);
        this.sent += d.block.count;
        s.took(d.block);
      }
      const f = new Float32Array(this.held.get(d.block.id)!.buffer);
      for (let k = d.first; k < d.first + d.count; k++) rows.push(f[k * BOX_WORDS]);
    }
    return rows.sort((a, b) => a - b);
  }
}
const slow = () => {
  let t = 0;
  return () => (t += 0.01);
};
const settle = (s: SampleBoxes, card: Card, v: SampleView) => {
  let rows: number[] = [];
  let frames = 0;
  do {
    s.frame(v, slow());
    rows = card.draw(s);
    expect(rows.length + s.left).toBe(v.hi - v.lo);
    frames++;
  } while (s.filling && frames < 100);
  return { rows, frames };
};

describe('the raw samples as boxes', () => {
  it('are all drawn, past the 65,536 a frame drew at most, a few blocks a frame with the newest first', () => {
    const s = new SampleBoxes();
    const card = new Card();
    s.frame(view(), slow());
    const first = card.draw(s);
    expect(first.length).toBeLessThanOrEqual(BLOCKS_A_FRAME * BLOCK_ROWS);
    expect(first.at(-1)).toBe(N - 1);
    expect(s.left).toBe(N - first.length);
    expect(s.filling).toBe(true);
    const { rows, frames } = settle(s, card, view());
    expect(frames).toBeLessThan(5);
    expect(rows).toHaveLength(N);
    expect(s.left).toBe(0);
  });

  it('go to the card once: playing on sends no box again, and the page keeps none', () => {
    const s = new SampleBoxes();
    const card = new Card();
    settle(s, card, view({ hi: 100_000 }));
    const sent = card.sent;
    for (let hi = 100_010; hi < 114_000; hi += 1000) {
      const { rows } = settle(s, card, view({ lo: hi - 90_000, hi }));
      expect([rows[0], rows.at(-1)]).toEqual([hi - 90_000, hi - 1]);
    }
    expect(card.sent).toBe(sent);
    expect(s.draws.every((d) => d.block.data === null)).toBe(true);
  });

  it('of people hidden, or outside a volume, are not drawn, and only the ones left are counted as such', () => {
    const s = new SampleBoxes();
    const card = new Card();
    settle(s, card, view({ hi: 50_000 }));
    const v = view({ lo: 1000, hi: 50_000, look: [1], shown: (p) => p !== 1, keep: (_, x) => x >= 20_000 });
    let rows: number[] = [];
    for (let i = 0; i < 4; i++) {
      s.frame(v, slow());
      rows = card.draw(s);
    }
    expect(rows).toEqual(Array.from({ length: 30_000 }, (_, i) => 20_000 + i).filter((i) => i % 3 !== 1));
    expect(s.left).toBe(0);
  });

  it('without room for all of them are every k-th over the whole window, and the rest told', () => {
    const s = new SampleBoxes();
    const card = new Card();
    const { rows } = settle(s, card, view({ room: N / 3 }));
    expect(s.step).toBe(4);
    expect(rows).toEqual(Array.from({ length: Math.ceil(N / 4) }, (_, i) => i * 4));
    expect(s.left).toBe(N - rows.length);
    // A window that moves on keeps the ones it had.
    const next = new Set(settle(s, card, view({ lo: 1001, room: N / 3 })).rows);
    expect(rows.filter((r) => r >= 1001 && !next.has(r))).toEqual([]);
  });

  it('are freed on the card some frames after they are over, and go again to another renderer', () => {
    const s = new SampleBoxes();
    const card = new Card();
    settle(s, card, view());
    s.reset();
    for (let i = 0; i < 40; i++) card.draw(s);
    expect(card.held.size).toBe(0);
    settle(s, card, view());
    const other = new Card();
    expect(settle(s, other, view({ owner: {} })).rows).toHaveLength(N);
  });

  it('go again whole when a packet with some of them was lost, and the ones the card had are let go', () => {
    const s = new SampleBoxes();
    const card = new Card();
    settle(s, card, view());
    // Of the card's blocks one never came.
    card.held.delete([...card.held.keys()][0]);
    s.again();
    const { rows } = settle(s, card, view());
    expect(rows).toHaveLength(N);
    const blocks = s.draws.length;
    for (let i = 0; i < 40; i++) card.draw(s);
    expect(card.held.size).toBe(blocks);
  });

  it('answer a click with the nearest one drawn', () => {
    const s = new SampleBoxes();
    s.frame(view({ shown: (p) => p !== 0 }), slow());
    // Clip space x is the row over N, w 1.
    const viewProj = Float32Array.from([2 / N, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -1, 0, 0, 1]);
    const it = s.nearest({ viewProj, width: N, height: 100 }, { x: 300_000, y: 50 }, () => 8);
    let r = it.next();
    while (!r.done) r = it.next();
    expect(r.value!.row % 3).not.toBe(0);
    expect(Math.abs(r.value!.row - 300_000)).toBe(1);
  });

  it('have a share of the graphics budget', () => {
    expect(sampleRoom(16 * 2 ** 30, 0)).toBeGreaterThan(100_000_000);
    expect(sampleRoom(2 ** 30, 2 ** 30)).toBe(4 * BLOCK_ROWS);
  });

  it('are told to the app block by block (`samples.rs` reads the same words)', () => {
    const s = new SampleBoxes();
    s.frame(view({ hi: 2 }), slow());
    const w = new PacketWriter();
    w.begin(1);
    writeSampleBoxes(w, s, [7]);
    const bytes = w.view();
    const words = new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4).slice(4);
    const id = s.draws[0].block.id;
    expect(Array.from(words.slice(0, 8))).toEqual([SECTION.samples, words.length - 2, 1, 1, 1, 7, id, BLOCK_ROWS]);
    expect(Array.from(words.slice(-3))).toEqual([id, 0, 2]);
  });
});
