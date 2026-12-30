import { describe, expect, it } from 'vitest';
import { recorderOf } from './recorder';

describe('the recording player a match document names (R3-2)', () => {
  it('takes recorder first', () => {
    expect(recorderOf({ recorder: 'Ann', players: [{ name: 'Bob', own: true }] })).toBe('Ann');
  });
  it('falls back to a player marked own', () => {
    expect(recorderOf({ players: [{ name: 'Cid' }, { name: 'Bob', own: true }] })).toBe('Bob');
  });
  it('matches authorUserId to a userId, never the author with its clan tag', () => {
    expect(recorderOf({ author: '[TAG] Dee', authorUserId: 42, players: [{ name: 'Dee', userId: '42' }] })).toBe('Dee');
    expect(recorderOf({ author: '[TAG] Dee', players: [{ name: 'Dee' }] })).toBeNull();
  });
  it('names nobody in a server or tournament recording', () => {
    expect(recorderOf({ players: [{ name: 'A' }] })).toBeNull();
    expect(recorderOf(null)).toBeNull();
  });
});
