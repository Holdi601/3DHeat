import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FigureMesh } from './instances';
import { gpuEvictions, GPU_IDLE_FRAMES, MeshLru, undrawnSince } from './meshBudget';
import { askAgain, ASK_AGAIN_MS, beforeLetGo, giveAgain, hasVertices, legWord, meshBytes, wanted } from './meshVertices';
import { meshHere, nextToUpload, setMeshUploader, uploaded } from './residency';

let ids = 5000;
const mesh = (floats = 72, again?: () => void): FigureMesh => ({ id: ids++, data: new Float32Array(floats).fill(2), count: floats / 24, ...(again ? { again } : {}) });

describe('a mesh on the GPU only', () => {
  afterEach(() => setMeshUploader(false));

  it('lets go of its vertices once a renderer has it, keeps what is read of them, and gets them again when asked', () => {
    setMeshUploader(true);
    const again = vi.fn();
    const seen: number[] = [];
    beforeLetGo((m) => void seen.push(m.data.length));
    const m = mesh(72, again);
    uploaded(m);
    expect([hasVertices(m), meshBytes(m), legWord(m), meshHere(m)]).toEqual([false, 288, 2, true]);
    expect(seen).toEqual([72]);
    // Its copy went (another renderer): asked for once, however many frames want it, and again after a while.
    setMeshUploader(false);
    setMeshUploader(true);
    expect(meshHere(m)).toBe(false);
    askAgain(m, 100);
    askAgain(m, 200);
    expect(again).toHaveBeenCalledTimes(1);
    askAgain(m, 100 + ASK_AGAIN_MS);
    expect(again).toHaveBeenCalledTimes(2);
    expect(wanted(m)).toBe(true);
    // Another figure's vertices are not taken for it.
    expect(giveAgain(m, new Float32Array(48), 2)).toBe(false);
    expect(giveAgain(m, new Float32Array(72), 3)).toBe(true);
    expect([wanted(m), meshHere(m)]).toEqual([false, true]);
  });

  it('keeps the vertices of a mesh nobody can make again', () => {
    setMeshUploader(true);
    const m = mesh();
    uploaded(m);
    expect(hasVertices(m)).toBe(true);
    expect(nextToUpload()).toBeUndefined();
  });

  it('goes once the data was unloaded and no later frame draws it, without waiting for frames an idle view never draws', () => {
    setMeshUploader(true);
    const [match, board, gone, kept] = [mesh(), mesh(), mesh(72, () => undefined), mesh(72, () => undefined)];
    [gone, kept].forEach(uploaded);
    (gone as { dropped?: boolean }).dropped = true;
    // The last frame with the match was 7; the tactics board's own figure is drawn on.
    const on = new Map([[match, 7], [board, 8], [gone, 3], [kept, 3]].map(([m, used]) => [(m as FigureMesh).id, { mesh: m as FigureMesh, used: used as number }] as [number, { mesh: FigureMesh; used: number }]));
    expect(undrawnSince(on, 7)).toEqual([match.id, gone.id]);
  });

  it('stays on the GPU while undrawn, and goes when its figure was let go or the room is full, the longest undrawn first', () => {
    setMeshUploader(true);
    const page = mesh();
    const [a, b, c] = [0, 1, 2].map(() => mesh(72, () => undefined));
    [a, b, c].forEach(uploaded);
    const frame = 10 * GPU_IDLE_FRAMES;
    const on = new Map([page, a, b, c].map((m, i) => [m.id, { mesh: m, used: i * 10 }] as [number, { mesh: FigureMesh; used: number }]));
    expect(gpuEvictions(on, frame, 1e9)).toEqual([page.id]);
    expect(gpuEvictions(on, frame, 2 * 288)).toEqual([page.id, a.id]);
    const l = new MeshLru('t', () => 0, { idleMs: 0, now: () => 1, held: () => false });
    l.schedule = () => undefined;
    l.add('b', 1, [b], () => undefined);
    l.step();
    expect(gpuEvictions(on, frame, 1e9)).toEqual([page.id, b.id]);
    // One a frame drew lately stays, whatever the room.
    on.get(a.id)!.used = frame - 1;
    expect(gpuEvictions(on, frame, 0)).not.toContain(a.id);
  });
});

describe('the figure caches after an unload', () => {
  it('let go of all that is not in use, whatever the budget', () => {
    const now = { t: 50_000 };
    const l = new MeshLru('t', () => 1e9, { idleMs: 1000, perStep: 10, now: () => now.t, held: () => false });
    l.schedule = () => undefined;
    const gone: string[] = [];
    for (const k of ['a', 'b']) l.add(k, 1000, [mesh()], () => gone.push(k));
    now.t += 5000;
    l.touch('b');
    l.step();
    expect(gone).toEqual([]);
    l.clear();
    l.step();
    expect(gone).toEqual(['a']);
    now.t += 5000;
    l.step();
    expect([gone, l.bytes]).toEqual([['a', 'b'], 0]);
  });
});
