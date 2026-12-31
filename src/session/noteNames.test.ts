import { describe, expect, it } from 'vitest';
import type { NotesBook } from '../notes/model';
import { emptyPlan } from '../tactics/plan';
import { namesOff, namesOn, planOff } from './noteNames';

const at = (key: string, name: string) => ({ kind: 'data', data: { key, name } });
const book = (name: string): NotesBook =>
  ({
    notes: [{ id: 'n1', title: 'Rush', anchor: at('k1', name) }, { id: 'n2', title: 'No data', anchor: { kind: 'unit', key: 'u', name: 'Unit 3' } }],
    docs: [{ id: 'd1', title: 'Doc', body: '', blocks: { b1: { type: 'chart', anchor: at('k1', name) }, b2: { type: 'text' } } }],
  }) as unknown as NotesBook;

describe('notes in a session', () => {
  it('go without the name of the data they were made on, everything else as it is', () => {
    const mine = book('E: my folder');
    const out = namesOff(mine);
    expect(JSON.stringify(out)).not.toContain('my folder');
    expect(out).toEqual(book(''));
    expect(mine).toEqual(book('E: my folder'));
    // The same book gives the same object: the sync compares by reference.
    expect(namesOff(mine)).toBe(out);
    const none = book('');
    expect(namesOff(none)).toBe(none);
  });

  it('a plan goes without the name of its level, on the board and in a note', () => {
    const plan = { ...emptyPlan('cs2', []), title: 'Push', level: 'my town' };
    expect(planOff(plan)).toEqual({ ...plan, level: '' });
    expect(planOff(plan)).toBe(planOff(plan));
    const with_ = (level: string) => ({ notes: [], docs: [{ id: 'd', title: '', body: '', blocks: { b: { type: 'plan', anchor: { kind: 'plan', title: 'Push', game: 'cs2', level, plan: { ...plan, level } } } } }] }) as unknown as NotesBook;
    expect(namesOff(with_('my town'))).toEqual(with_(''));
    expect(namesOn(with_(''), with_('my town'))).toEqual(with_('my town'));
  });

  it('come back with the name this viewer has for the same data', () => {
    expect(namesOn(book(''), book('mine'))).toEqual(book('mine'));
    const other = book('');
    expect(namesOn(other, { notes: [], docs: [] })).toBe(other);
  });
});
