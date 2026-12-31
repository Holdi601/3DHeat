import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FrameParams } from '../types';
import { SECTION } from './framePacket';
import { AGAIN, frameLost, GoneFlight, WorldFlight, type WorldCarry } from './packetLoss';

// Of the frame's own block nothing matters here.
vi.mock('./framePacket', async (real) => ({ ...(await real<typeof import('./framePacket')>()), writeFrame: () => {}, writePlan: () => {} }));

const row = (n: number) => n as unknown as WorldCarry['plan'][number];
const carry = (plan: number[], o: Partial<WorldCarry> = {}): WorldCarry => ({ plan: plan.map(row), reset: false, publish: false, release: false, ...o });

describe('a frame whose packet never reached the viewport', () => {
  it('is told by the answer: asked for again, none, or an error', () => {
    expect([AGAIN, '', null, undefined].map(frameLost)).toEqual([true, true, true, true]);
    // `{}`: there, and still at its first frame.
    expect(['{}', '{"frames":1}'].map(frameLost)).toEqual([false, false]);
  });

  it('is answered with the words the page looks for', () => {
    const rust = readFileSync('native/crates/viewport/src/packet.rs', 'utf8');
    expect(/pub const AGAIN: &str = r#"(.*?)"#;/.exec(rust)?.[1]).toBe(AGAIN);
  });

  it('tells the blocks to let go again, and only the lost ones', () => {
    const f = new GoneFlight();
    f.add(1, [4, 5]);
    f.add(2, [6]);
    f.add(3, []);
    expect([f.answered(2, false), f.answered(1, true), f.answered(1, true), f.answered(3, true)]).toEqual([[], [4, 5], [], []]);
  });

  it('gives back the rows it laid into the heat grid, and only those', () => {
    const f = new WorldFlight();
    f.add(1, carry([1, 2]));
    f.add(2, carry([3], { publish: true }));
    f.arrived(2);
    expect(f.lost(1)).toEqual(carry([1, 2]));
    expect(f.lost(1)).toBeNull();
    f.add(3, carry([]));
    expect(f.lost(3)).toBeNull();
  });

  it('starts the grid anew with what the packets after it laid, answered already or not', () => {
    const f = new WorldFlight();
    f.add(1, carry([1], { reset: true }));
    f.add(2, carry([2]));
    f.add(3, carry([3], { publish: true }));
    f.arrived(2);
    expect(f.lost(1)).toEqual(carry([1, 2, 3], { reset: true, publish: true }));
  });

  it('misses nothing once a later packet started the grid anew, or let it go', () => {
    for (const later of [carry([5], { reset: true }), carry([], { release: true })]) {
      const f = new WorldFlight();
      f.add(1, carry([1], { reset: true, publish: true }));
      f.add(2, later);
      expect(f.lost(1)).toBeNull();
    }
  });
});

/** A packet's sections: tag and words. */
function sections(bytes: Uint8Array): Map<number, Uint32Array> {
  const w = new Uint32Array(bytes.slice().buffer);
  const out = new Map<number, Uint32Array>();
  for (let i = 0, at = 4; i < w[3]; i++) {
    out.set(w[at], w.slice(at + 2, at + 2 + w[at + 1]));
    at += 2 + w[at + 1];
  }
  return out;
}

describe('the frame after a lost one', () => {
  afterEach(() => vi.unstubAllGlobals());

  // A match's marks went with the first packet only; that one lost (its request came without its body as the page
  // loaded), they were missing for as long as the page was open.
  it('carries what goes over only once: the marks, the colour table, the filters', async () => {
    const sent: Uint8Array[] = [];
    const answers = [AGAIN, '{"frames":1}', '{"frames":2}'];
    const canvas = { getBoundingClientRect: () => ({ left: 0, top: 0, width: 8, height: 8 }), addEventListener() {}, removeEventListener() {} };
    vi.stubGlobal('__TAURI_INTERNALS__', {
      invoke: async (cmd: string, body: unknown) => {
        if (cmd !== 'viewport_frame') return null;
        sent.push(body as Uint8Array);
        return answers.shift();
      },
    });
    vi.stubGlobal('window', globalThis);
    vi.stubGlobal('addEventListener', () => {});
    vi.stubGlobal('removeEventListener', () => {});
    const { NativeRenderer } = await import('./nativeRenderer');
    const r = new (NativeRenderer as unknown as new (c: unknown, info: string) => { render(p: FrameParams): unknown; readonly uploadsPending: boolean })(canvas, 'test (texture 8192)');
    const p = {
      width: 8, height: 8, mode: 'team', plan: [], heat: {}, filters: [], splitMode: 0, compositeOnly: true,
      colorLut: new Uint8Array(16), curveLut: new Float32Array(1), teamSign: new Int8Array(8),
      viewProj: new Float32Array(16), proj: new Float32Array(16), cameraPos: [0, 0, 0],
      topStatic: { data: new Float32Array(21).fill(3), count: 3, version: 5 },
    } as unknown as FrameParams;
    const settled = () => new Promise((done) => setTimeout(done, 0));
    for (let i = 0; i < 3; i++) {
      r.render(p);
      await settled();
      // Lost: the engine is told that a whole frame is owed, so a still view asks for the next one.
      expect(r.uploadsPending).toBe(i === 0);
    }
    const [first, again, usual] = sent.map(sections);
    for (const tag of [SECTION.top, SECTION.colorLut, SECTION.filters, SECTION.volumes]) {
      expect(again.get(tag)?.length).toBe(first.get(tag)?.length);
      expect(first.get(tag)?.length).toBeGreaterThan(0);
    }
    expect(usual.has(SECTION.colorLut)).toBe(false);
    expect(usual.get(SECTION.top)!.length).toBeLessThan(first.get(SECTION.top)!.length);
  });
});
