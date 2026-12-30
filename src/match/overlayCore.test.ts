import { describe, expect, it } from 'vitest';
import type { Dataset } from '../state/types';
import type { SourceBlock } from '../data/builder';
import { DatasetBuilder } from '../data/builder';
import { buildOverlay, figuresAtLeastSteps, isOverlay, overlayGroups, runSteps } from './overlay';
import { buildOverlayAsync, overlayPageFit, overlayThin, pageByKeysOf, type OverlayNote } from './overlayBuild';
import { columnBuffers, isPacked, rowReader } from '../data/packed';
import { OVERLAY_PAGE_MIN_ROWS, overlayPageRows, overlayPartSender, type OverlayCoreSink, type OverlayCoreStats, type OverlayPart, type OverlayPartIo } from './overlayCore';
import { GPU_TRACKS_FROM_OVERLAY } from '../render/gpuTracks/forced';

/** `n` rows of `players` players in `rounds` rounds, two teams, an events column. */
function synth(n: number, rounds = 3, players = 5): Dataset {
  let seed = 7;
  const rnd = () => (seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32;
  return {
    count: n,
    name: 'synthetic',
    px: Float32Array.from({ length: n }, () => rnd() * 100),
    py: Float32Array.from({ length: n }, () => rnd() * 10),
    pz: Float32Array.from({ length: n }, () => rnd() * 100),
    time: Float32Array.from({ length: n }, (_, i) => i * 0.1),
    yaw: null,
    pitch: null,
    personId: Uint32Array.from({ length: n }, () => Math.floor(rnd() * players)),
    personLabels: Array.from({ length: players }, (_, i) => `p${i}`),
    teamId: Uint16Array.from({ length: n }, () => Math.floor(rnd() * 2)),
    teamLabels: ['T', 'CT'],
    sessionId: Uint32Array.from({ length: n }, () => Math.floor(rnd() * rounds)),
    sessionLabels: Array.from({ length: rounds }, (_, i) => `r${i + 1}`),
    timeRange: [0, (n - 1) * 0.1],
    timeSorted: true,
    metresPerUnit: 0.5,
    attrs: [{ name: 'Event', kind: 'category', data: Uint32Array.from({ length: n }, (_, i) => (i % 40 === 3 ? 1 : 0)), min: 0, max: 1, categories: [' position ', 'kill'] }],
  } as unknown as Dataset;
}

/** A core in this thread: the blocks it was sent built as the page builds them, and what it was asked. */
function fakeCore(fail?: 'append' | 'finish') {
  let b: DatasetBuilder | null = null;
  const seen = { begun: 0, blocks: 0, rows: 0, finish: null as null | { rows: number; pageRows: number; byKeys: unknown }, dropped: 0 };
  const sink: OverlayCoreSink = {
    async begin() {
      seen.begun++;
    },
    append(block: SourceBlock) {
      if (fail === 'append') throw new Error('the core is gone');
      // Copied at once, as the real sink copies it into its request.
      b ??= new DatasetBuilder(block.rows);
      b.append(structuredClone(block));
      seen.blocks++;
      seen.rows += block.rows;
    },
    async room() {},
    async finish({ name, rows, pageRows, byKeys }) {
      seen.finish = { rows, pageRows, byKeys };
      if (fail === 'finish') throw new Error('no memory');
      const d = b!.finish(name);
      d.native = { handle: 42, rows, pageStep: 1, chunks: [], shared: true, onDemand: [] };
      return d;
    },
    drop() {
      seen.dropped++;
    },
  };
  return { sink, seen };
}

describe('figure overlay built by the core', () => {
  it('sends every picked row and takes the dataset the core finished as the overlay', async () => {
    const d = synth(30_000);
    const opts = { groups: [0, 2], colour: 'team' as const, only: null };
    const { sink, seen } = fakeCore();
    const o = await buildOverlayAsync(d, opts, { core: sink, worker: false, yieldToPage: async () => {} });
    const want = buildOverlay(d, opts)!;
    expect(o).not.toBeNull();
    expect(isOverlay(o)).toBe(true);
    expect(o!.native?.handle).toBe(42);
    expect(seen.begun).toBe(1);
    expect(seen.rows).toBe(want.count);
    expect(seen.finish!.rows).toBe(want.count);
    expect(o!.count).toBe(want.count);
    expect(o!.personLabels).toEqual(want.personLabels);
    // Few figures: the CPU places them, from every row.
    expect(seen.finish!.pageRows).toBe(want.count);
    expect(seen.finish!.byKeys).toBeNull();
  });

  it('sends 4 bytes a row of every column, also of those the loaded data keeps in 1 or 2', async () => {
    // A core-built dataset keeps a column of few labels in a Uint8Array or Uint16Array: passed on as they were,
    // the core read past the part and the page built the overlay itself (43 War Thunder battles, 2026-12-22).
    const d = synth(20_000);
    const ev = d.attrs[0];
    d.attrs = [
      { ...ev, data: Uint8Array.from(ev.data as Uint32Array) } as unknown as Dataset['attrs'][number],
      { name: 'Vehicle', kind: 'category', data: Uint16Array.from({ length: d.count }, (_, i) => i % 3), min: 0, max: 2, categories: ['a', 'b', 'c'] } as unknown as Dataset['attrs'][number],
    ];
    const opts = { groups: null, colour: 'team' as const, only: null };
    const { blockRequests } = await import('../data/native/blocks');
    const { sink, seen } = fakeCore();
    const sent: SourceBlock[] = [];
    const append = sink.append.bind(sink);
    sink.append = (block) => {
      sent.push(block);
      // Each column's bytes in the request the real sink makes: 4 a row, as the core reads them.
      for (const r of blockRequests('t', block)) {
        if (r.body.case !== 'appendBlock') continue;
        const rows = Number(r.body.value.rows);
        for (const a of r.body.value.attrs ?? []) expect(Number(a.values!.length)).toBe(rows * 4);
      }
      append(block);
    };
    const o = await buildOverlayAsync(d, opts, { core: sink, worker: false, yieldToPage: async () => {} });
    expect(o!.native?.handle).toBe(42);
    expect(seen.rows).toBe(d.count);
    const all = sent.flatMap((b) => [...(b.attrs.find((a) => a.name === 'Event')!.data as Uint32Array)]);
    expect(all.filter((v) => v === 1).length).toBe([...(ev.data as Uint32Array)].filter((v) => v === 1).length);
    for (const b of sent) for (const a of b.attrs) expect(a.data.BYTES_PER_ELEMENT).toBe(4);
  });

  it('falls back to the page when the core cannot build it', async () => {
    const d = synth(5_000);
    const opts = { groups: null, colour: 'group' as const, only: null };
    for (const fail of ['append', 'finish'] as const) {
      const { sink, seen } = fakeCore(fail);
      const o = await buildOverlayAsync(d, opts, { core: sink, worker: false, yieldToPage: async () => {} });
      expect(o).not.toBeNull();
      expect(o!.native).toBeUndefined();
      expect(o!.count).toBe(buildOverlay(d, opts)!.count);
      expect(seen.dropped).toBe(1);
    }
  });

  it('says so in numbers when the page builds it in place of the core, never silently', async () => {
    const d = synth(5_000);
    const notes: OverlayNote[] = [];
    const { sink } = fakeCore('finish');
    await buildOverlayAsync(d, { groups: null, colour: 'team', only: null }, { core: sink, worker: false, yieldToPage: async () => {}, onNote: (n) => notes.push(n) });
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ why: 'no memory', rows: 5_000, step: 1 });
    expect(notes[0].bytes).toBe(5_000 * 48);
  });

  it('reads the loaded columns through each row\'s place instead of copying them, however many there are', async () => {
    const d = synth(5_000);
    const many = Array.from({ length: 40 }, (_, i) => ({ name: `afterHit${i}`, kind: 'number', data: new Float32Array(d.count), min: 0, max: 1 }));
    d.attrs = [...d.attrs, { name: 'unitType', kind: 'category', data: new Uint32Array(d.count), min: 0, max: 0, categories: ['tank'] }, ...many] as Dataset['attrs'];
    for (const [k, a] of many.entries()) for (let r = 0; r < d.count; r++) a.data[r] = r * (k + 1);
    const o = await buildOverlayAsync(d, { groups: null, colour: 'team', only: null }, { core: null, worker: false, yieldToPage: async () => {} });
    const names = o!.attrs.map((a) => a.name);
    expect(names).toEqual(expect.arrayContaining(['Event', 'unitType', 'afterHit0', 'afterHit39']));
    // One place a row for all the columns together; none is an array of its own yet.
    const own = new Set(o!.attrs.filter(isPacked).flatMap((a) => [...columnBuffers(a)]));
    expect(own.size).toBe(1);
    expect([...own][0].byteLength).toBe(o!.count * 4);
    // And every row reads what its loaded row holds, one at a time and as an array.
    const at = o!.attrs.find((a) => a.name === 'afterHit1')!;
    const base = o!.attrs.find((a) => a.name === 'afterHit0')!;
    const one = rowReader(at);
    for (let r = 0; r < o!.count; r += 7) {
      expect(one(r)).toBe(base.data[r] * 2);
      expect(at.data[r]).toBe(base.data[r] * 2);
      expect(o!.px[r]).toBe(d.px[base.data[r]]);
    }
    // The figures' events are all there.
    const ev = o!.attrs.find((a) => a.name === 'Event')!;
    expect(Array.from(ev.data as Uint32Array).filter((v) => ev.categories![v].trim() === 'kill').length).toBe(Math.ceil((5_000 - 3) / 40));
  });

  it('keeps every few positions of each unit and every event where they would not all fit', async () => {
    const d = synth(40_000);
    const tight = overlayPageFit(d, d.count * 12);
    expect(tight).toEqual({ bytes: d.count * 12, all: d.count * 48, step: 4 });
    expect(overlayPageFit(d).step).toBe(1);
    const step = 4;
    const thin = overlayThin(d, step)!;
    const o = await buildOverlayAsync(d, { groups: null, colour: 'team', only: null, thin }, { core: null, worker: false, yieldToPage: async () => {} });
    const ev = o!.attrs.find((a) => a.name === 'Event')!;
    const kinds = Array.from(ev.data as Uint32Array, (v) => ev.categories![v].trim());
    const kills = [...(d.attrs[0].data as Uint32Array)].filter((v) => v === 1).length;
    // Every kill there, the positions about a quarter.
    expect(kinds.filter((k) => k === 'kill').length).toBe(kills);
    const positions = kinds.filter((k) => k === 'position').length;
    expect(Math.abs(positions - (d.count - kills) / step)).toBeLessThan(step * 5 * 3);
    // Each unit of each round keeps its tracks: the same figures as the whole build.
    expect(o!.personLabels.length).toBe(buildOverlay(d, { groups: null, colour: 'team', only: null })!.personLabels.length);
    expect(overlayThin(d, 1)).toBeNull();
  });

  it('builds the thinned copy on the page where the core fails and says the step', async () => {
    const d = synth(5_000);
    const notes: OverlayNote[] = [];
    const { sink } = fakeCore('finish');
    const o = await buildOverlayAsync(d, { groups: null, colour: 'team', only: null }, { core: sink, worker: false, yieldToPage: async () => {}, onNote: (n) => notes.push(n) });
    expect(notes[0].step).toBe(1);
    expect(o!.count).toBe(5_000);
  });

  it('gives the build up when it is stopped', async () => {
    const d = synth(50_000);
    const stop = new AbortController();
    const { sink, seen } = fakeCore();
    let turns = 0;
    const o = await buildOverlayAsync(
      d,
      { groups: null, colour: 'team', only: null },
      {
        core: sink,
        worker: false,
        budgetMs: 0,
        sliceRows: 1000,
        yieldToPage: async () => {
          if (++turns === 3) stop.abort();
        },
        signal: stop.signal,
      },
    );
    expect(o).toBeNull();
    expect(seen.finish).toBeNull();
    expect(seen.dropped).toBe(1);
  });

  it('asks for a thinned copy by the keys where the GPU places the figures', async () => {
    // 400 rounds of 5 players: 2,000 figures.
    const d = synth(200_000, 400);
    const { sink, seen } = fakeCore();
    await buildOverlayAsync(d, { groups: null, colour: 'team', only: null }, { core: sink, worker: false, yieldToPage: async () => {} });
    expect(seen.finish!.rows).toBe(200_000);
    expect(seen.finish!.pageRows).toBe(overlayPageRows(200_000, 2000, null));
    // Under a million rows the page keeps them all (`OVERLAY_PAGE_MIN_ROWS`), so no keys are asked for.
    expect(seen.finish!.pageRows).toBe(200_000);
    expect(seen.finish!.byKeys).toBeNull();
  });
});

describe('figuresAtLeastSteps', () => {
  it('tells whether the overlay reaches the GPU path, as many figures as it will have', () => {
    const d = synth(60_000, 300);
    const g = overlayGroups(d)!;
    const all = { groups: null, colour: 'team' as const, only: null };
    const figures = buildOverlay(d, all)!.personLabels.length;
    expect(runSteps(figuresAtLeastSteps(d, all, g, null, figures))).toBe(true);
    expect(runSteps(figuresAtLeastSteps(d, all, g, null, figures + 1))).toBe(false);
    // Two rounds of five players cannot make 11 figures: told without a pass.
    const two = { ...all, groups: [0, 1] };
    const steps = figuresAtLeastSteps(d, two, g, null, 11);
    expect(steps.next()).toEqual({ done: true, value: false });
    const inTwo = buildOverlay(d, two)!.personLabels.length;
    expect(runSteps(figuresAtLeastSteps(d, two, g, null, inTwo))).toBe(true);
    expect(runSteps(figuresAtLeastSteps(d, two, g, null, inTwo + 1))).toBe(false);
  });
});

describe('overlayPageRows', () => {
  it('keeps every row for the CPU path and a tenth (at least a million) for the GPU path', () => {
    expect(overlayPageRows(50e6, GPU_TRACKS_FROM_OVERLAY - 1, null)).toBe(50e6);
    expect(overlayPageRows(50e6, GPU_TRACKS_FROM_OVERLAY, null)).toBe(5e6);
    expect(overlayPageRows(200e6, 3000, null)).toBe(20e6);
    expect(overlayPageRows(5e6, 3000, null)).toBe(OVERLAY_PAGE_MIN_ROWS);
    expect(overlayPageRows(500_000, 3000, null)).toBe(500_000);
    // `?gputracks=0` / the probe's `--gpu-tracks off`: the CPU draws them from every row.
    expect(overlayPageRows(50e6, 3000, false)).toBe(50e6);
    expect(overlayPageRows(50e6, 10, true)).toBe(5e6);
  });

  it('names the events column and its own-position labels for the keys', () => {
    const k = pageByKeysOf(synth(100));
    expect(k).toEqual({ units: 2, events: 'Event', own: ['position'] });
  });
});

describe('overlayPartSender', () => {
  const stats = (): OverlayCoreStats => ({ parts: 0, bytes: 0, uploadMs: 0, takeMs: 0, appendMs: 0, finishMs: 0, sendMs: 0 });
  const part = (n: number, fill: number): OverlayPart => ({
    body: { case: 'appendBlock', value: { token: 't', rows: BigInt(n) } },
    payload: new Uint8Array(n).fill(fill),
  });
  /** A core that answers each call when `answer` is called, and logs what it was asked. */
  function fakeCore(fail?: (what: string, i: number) => boolean) {
    const log: string[] = [];
    const memory = new Map<number, ArrayBuffer>();
    const appended: number[][] = [];
    const released: ArrayBuffer[] = [];
    const held: Array<{ what: string; answer: () => void }> = [];
    let next = 1;
    let uploads = 0;
    let appends = 0;
    const later = <T>(what: string, f: () => T) =>
      new Promise<T>((resolve, reject) =>
        held.push({
          what,
          answer: () => {
            try {
              resolve(f());
            } catch (e) {
              reject(e);
            }
          },
        }),
      );
    const io: OverlayPartIo = {
      upload: (bytes) => {
        const i = uploads++;
        log.push(`upload ${i}`);
        return later('upload', () => {
          if (fail?.('upload', i)) throw new Error(`upload ${i} failed`);
          const id = next++;
          memory.set(id, new ArrayBuffer(bytes));
          return BigInt(id);
        });
      },
      take: async (id) => memory.get(id)!,
      release: (b) => void released.push(b),
      append: (_body, sid) => {
        const i = appends++;
        log.push(`append ${i}`);
        return later('append', () => {
          if (fail?.('append', i)) throw new Error(`append ${i} failed`);
          // What the part wrote: its bytes, up to the first zero (the memory is a megabyte).
          const all = new Uint8Array(memory.get(Number(sid))!);
          appended.push([...all.subarray(0, all.indexOf(0) < 0 ? all.length : all.indexOf(0))]);
        });
      },
    };
    /** Answers every call asked so far (of one kind), and the ones they lead to. */
    const settle = async (what?: string) => {
      for (let k = 0; k < 50; k++) {
        await new Promise((r) => setTimeout(r, 0));
        for (let i = 0; i < held.length; i++) {
          if (what && held[i].what !== what) continue;
          held.splice(i--, 1)[0].answer();
        }
      }
    };
    return { io, log, appended, released, memory, settle, answerOne: () => held.shift()?.answer() };
  }

  it('sends the parts in order, the next payload while the core takes the last', async () => {
    const c = fakeCore();
    const recycled: ArrayBuffer[] = [];
    const s = overlayPartSender(c.io, stats(), (b) => recycled.push(b));
    const parts = [part(3, 1), part(2, 2), part(4, 3)];
    s.send(parts.slice(0, 2));
    s.send(parts.slice(2));
    // The first upload answered: its append is asked, and the second upload with it.
    await new Promise((r) => setTimeout(r, 0));
    c.answerOne();
    for (let k = 0; k < 5; k++) await new Promise((r) => setTimeout(r, 0));
    expect([...c.log].sort()).toEqual(['append 0', 'upload 0', 'upload 1']);
    expect(c.appended).toEqual([]);
    await c.settle();
    await s.done();
    expect(c.appended).toEqual([[1, 1, 1], [2, 2], [3, 3, 3, 3]]);
    expect(recycled).toEqual(parts.map((p) => p.payload.buffer));
    // Two pieces of memory, taken in turns; given back at the end.
    expect(c.log.filter((l) => l.startsWith('upload'))).toEqual(['upload 0', 'upload 1']);
    expect(c.released).toEqual([]);
    await s.close();
    expect(c.released).toEqual([...c.memory.values()]);
  });

  it('writes a part only once the core has read the last one in that memory', async () => {
    const c = fakeCore();
    const s = overlayPartSender(c.io, stats());
    s.send([part(2, 1), part(2, 2), part(2, 3), part(2, 4), part(2, 5)]);
    // The core reads nothing yet: the third part waits for the first's memory.
    await c.settle('upload');
    const first = new Uint8Array(c.memory.get(1)!);
    expect([...first.subarray(0, 2)]).toEqual([1, 1]);
    expect(c.memory.size).toBe(2);
    await c.settle();
    await s.done();
    expect(c.appended).toEqual([[1, 1], [2, 2], [3, 3], [4, 4], [5, 5]]);
    expect(c.memory.size).toBe(2);
  });

  it('stops at the first failure and says so', async () => {
    const c = fakeCore((what, i) => what === 'append' && i === 1);
    const st = stats();
    const s = overlayPartSender(c.io, st);
    s.send([part(1, 1), part(1, 2), part(1, 3), part(1, 4)]);
    await c.settle();
    await expect(s.done()).rejects.toThrow('append 1 failed');
    await expect(s.room()).rejects.toThrow('append 1 failed');
    expect(c.appended).toEqual([[1]]);
    expect(st.parts).toBe(1);
    // Nothing after the failure was appended.
    expect(c.log.filter((l) => l.startsWith('append'))).toEqual(['append 0', 'append 1']);
  });

  it('sends nothing more once stopped', async () => {
    const c = fakeCore();
    const s = overlayPartSender(c.io, stats());
    s.send([part(1, 1), part(1, 2)]);
    const stopped = s.stop();
    await c.settle();
    await stopped;
    expect(c.appended).toEqual([]);
    await expect(s.done()).rejects.toThrow('stopped');
  });
});
