import { describe, expect, it } from 'vitest';
import type { NotesBook } from '../notes/model';
import { emptyPlan } from '../tactics/plan';
import { namesOn } from './noteNames';

const at = (key: string, name: string) => ({ kind: 'data', data: { key, name } });
const book = (name: string): NotesBook =>
  ({
    notes: [{ id: 'n1', title: 'Rush', anchor: at('k1', name) }, { id: 'n2', title: 'No data', anchor: { kind: 'unit', key: 'u', name: 'Unit 3' } }],
    docs: [{ id: 'd1', title: 'Doc', body: '', blocks: { b1: { type: 'chart', anchor: at('k1', name) }, b2: { type: 'text' } } }],
  }) as unknown as NotesBook;

describe('notes in a session', () => {
  it('a plan in a note comes back with the name of its level', () => {
    const plan = { ...emptyPlan('cs2', []), title: 'Push', level: 'my town' };
    const with_ = (level: string) => ({ notes: [], docs: [{ id: 'd', title: '', body: '', blocks: { b: { type: 'plan', anchor: { kind: 'plan', title: 'Push', game: 'cs2', level, plan: { ...plan, level } } } } }] }) as unknown as NotesBook;
    expect(namesOn(with_(''), with_('my town'))).toEqual(with_('my town'));
  });

  it('come back with the name this viewer has for the same data', () => {
    expect(namesOn(book(''), book('mine'))).toEqual(book('mine'));
    const other = book('');
    expect(namesOn(other, { notes: [], docs: [] })).toBe(other);
  });
});
