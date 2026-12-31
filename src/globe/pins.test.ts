import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useSessionStore } from '../session/store';
import { registerBuiltInDocs } from '../session/docs';
import { localStates, sharedDoc, SharedSync, type OutBatch } from '../session/shared';
import { NO_PINS, parsePins, useGlobePins } from './pins';

const pin = { lat: 48.85660004, lon: 2.3522, text: ' Meeting point ', color: [1, 0, 0] as [number, number, number], author: 'A', key: 'u:a' };

beforeEach(() => {
  vi.stubGlobal('location', { origin: 'http://session.test', href: 'http://session.test/' });
  registerBuiltInDocs();
  useGlobePins.setState({ doc: NO_PINS, placing: false, ask: null });
});

describe('places marked on the World map', () => {
  it('are set, renamed and taken off', () => {
    const { add, setText, remove } = useGlobePins.getState();
    const id = add(pin)!;
    expect(useGlobePins.getState().doc.pins).toMatchObject([{ id, lat: 48.8566, lon: 2.3522, text: 'Meeting point' }]);
    setText(id, 'Here');
    expect(useGlobePins.getState().doc.pins[0].text).toBe('Here');
    remove(id);
    expect(useGlobePins.getState().doc.pins).toEqual([]);
  });

  it('of someone else are read field by field', () => {
    const good = { id: 'g1', lat: 1, lon: 2, text: 'x', color: [0, 1, 0], author: 'B', key: 'k', created: 5 };
    const bad = [null, 3, {}, { ...good, id: '' }, { ...good, id: 'g2', lat: 91 }, { ...good, id: 'g3', lon: '2' }, { ...good, id: 'g4', lat: NaN }, good];
    expect(parsePins({ pins: [good, ...bad] }).pins).toEqual([good]);
    expect(parsePins({ pins: [{ ...good, text: 4, color: [9, 9, 9], author: {}, extra: 1 }] }).pins).toEqual([{ ...good, text: '', color: [1, 0.78, 0.2], author: '' }]);
    for (const v of [null, 1, {}, { pins: 'x' }]) expect(parsePins(v)).toBe(NO_PINS);
  });

  it('go to the others as typed, with no data shared, and theirs come here', () => {
    useSessionStore.setState({ state: 'joined', role: 'host', me: 1, info: null, members: [{ id: 1, name: 'A', role: 'host', connected: true } as never, { id: 2, name: 'B', role: 'draw', connected: true } as never] });
    useGlobePins.getState().add(pin);
    const sent: OutBatch[] = [];
    const sync = new SharedSync((b) => sent.push(b));
    sync.snapshot({}, true);
    sync.tick();
    const mine = sent.filter((b) => b.doc === 'globepins');
    expect(JSON.stringify(mine)).toContain('Meeting point');
    for (const b of mine) sync.remote(b.doc, b.id, b.ops);
    sync.remote('globepins', 'x1', [{ op: 'add', coll: 'pins', id: 'g9', value: { id: 'g9', lat: 3, lon: 4, text: 'theirs', color: [0, 0, 1], author: 'B', key: 'b', created: 1 } }]);
    expect(useGlobePins.getState().doc.pins.map((p) => p.text)).toEqual(['Meeting point', 'theirs']);
    sent.length = 0;
    sync.tick();
    expect(sent.filter((b) => b.doc === 'globepins')).toEqual([]);
    sync.close(false);
    useSessionStore.setState({ state: 'off', role: null, me: null, members: [] });
  });

  it('are in the session file', () => {
    useGlobePins.getState().add(pin);
    expect(localStates().globepins.colls.pins).toHaveLength(1);
    expect(sharedDoc('globepins')!.hasContent!(useGlobePins.getState().doc)).toBe(true);
  });
});
