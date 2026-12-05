import { describe, expect, it } from 'vitest';
import { DocRegistry, SharedSync, underFog, type DocState, type OutBatch, type SharedDoc } from './shared';

type Board = { fog?: { on: boolean; reveal?: boolean }; figures: { id: string; label?: string; x?: number; vis?: string[] }[] };

/** A member's viewer of a board under fog of war, synced through `SharedSync`. */
function member() {
  let state: object = { figures: [] };
  const sent: OutBatch[] = [];
  const reg = new DocRegistry();
  const doc: SharedDoc = { key: 'tactics', colls: ['figures'], get: () => state, set: (s) => (state = s), empty: () => ({ figures: [] }) };
  reg.register(doc);
  const sync = new SharedSync((b) => sent.push(b), () => {}, reg);
  return { get: () => state as Board, edit: (f: (s: Board) => Board) => (state = f(state as Board)), sync, sent };
}

const docState = (meta: Record<string, unknown>, figures: Board['figures']): DocState => ({ meta, colls: { figures } });

describe('fog of war in a session (the server sends each member their side: native/crates/session/src/fog.rs)', () => {
  it('a member takes a new state mid-session with its own unsent edits on top, and empty batches keep the count', () => {
    const m = member();
    // Joining: blue's view of the mission.
    m.sync.snapshot({ tactics: docState({ fog: { on: true } }, [{ id: 'b1', label: 'Viper', vis: ['blue'], x: 0 }]) }, false);
    expect(m.get().figures.map((f) => f.id)).toEqual(['b1']);
    // Blue moves its flight; the batch is on its way.
    m.edit((s) => ({ ...s, figures: s.figures.map((f) => ({ ...f, x: 5 })) }));
    m.sync.tick();
    expect(m.sent).toHaveLength(1);
    // A change to a red unit reaches blue as a number with nothing in it.
    m.sync.remote('tactics', 'host-red-move', []);
    expect(m.get().figures).toEqual([{ id: 'b1', label: 'Viper', vis: ['blue'], x: 5 }]);
    // A red unit handed to blue: the whole state again; blue's own move stays on top until it is numbered.
    m.sync.snapshot({ tactics: docState({ fog: { on: true } }, [{ id: 'b1', label: 'Viper', vis: ['blue'], x: 0 }, { id: 'r9', label: 'Spotted', vis: ['red', 'blue'] }]) }, false);
    expect(m.get().figures.map((f) => [f.id, f.x])).toEqual([
      ['b1', 5],
      ['r9', undefined],
    ]);
    m.sync.remote('tactics', m.sent[0].id, m.sent[0].ops);
    expect(m.sync.pendingCount()).toBe(0);
    expect(m.get().figures.find((f) => f.id === 'b1')?.x).toBe(5);
  });

  it('a document under fog is left out of the self-healing comparison (each side has its own), revealed it is in again', () => {
    expect(underFog({ fog: { on: true } })).toBe(true);
    expect(underFog({ fog: { on: true, reveal: true } })).toBe(false);
    expect(underFog({ fog: { on: false } })).toBe(false);
    expect(underFog({ figures: [] })).toBe(false);
    const m = member();
    m.sync.snapshot({ tactics: docState({ fog: { on: true } }, [{ id: 'b1' }]) }, false);
    expect(m.sync.confirmedHashes()).toEqual({});
    m.sync.snapshot({ tactics: docState({ fog: { on: true, reveal: true } }, [{ id: 'b1' }, { id: 'r1' }]) }, false);
    expect(Object.keys(m.sync.confirmedHashes())).toEqual(['tactics']);
  });
});
