import { describe, expect, it } from 'vitest';
import { postureSign, type PostureColumns } from './personMotion';

const none: PostureColumns = { stance: null, codes: null, crouch: null, prone: null, downed: null, lean: null, leans: null, air: null, ground: false };
const words = (list: string[], rows: number[], extra: Partial<PostureColumns> = {}): PostureColumns => ({
  ...none,
  stance: { name: 'stance', kind: 'category', categories: list, data: new Uint32Array(rows) } as unknown as PostureColumns['stance'],
  codes: list.map((w) => ({ stand: 0, crouch: 1, prone: 2, supine: 3 })[w] ?? null),
  ...extra,
});

describe('the sign beside a player', () => {
  it('says crouched and lying by the stance words, nothing for standing or knocked out', () => {
    const c = words(['stand', 'crouch', 'prone', 'supine'], [0, 1, 2, 3]);
    expect([0, 1, 2, 3].map((r) => postureSign(c, r))).toEqual([null, 'crouch', 'prone', null]);
  });

  it('reads a crouch share (Counter-Strike 2), and in the air before anything else', () => {
    const c = { ...none, crouch: new Float32Array([0, 0.3, 0.8, 1]), air: new Float32Array([0, 0, 0, 1]) };
    expect([0, 1, 2, 3].map((r) => postureSign(c, r))).toEqual([null, null, 'crouch', 'air']);
    // A column that says on the ground.
    const g = { ...none, air: new Float32Array([1, 0]), ground: true };
    expect([0, 1].map((r) => postureSign(g, r))).toEqual([null, 'air']);
  });

  it('knocked out is no sign, whatever else the row says; no columns and no row, none', () => {
    const c = { ...none, crouch: new Float32Array([1]), downed: new Float32Array([1]) };
    expect(postureSign(c, 0)).toBe(null);
    expect(postureSign(null, 0)).toBe(null);
    expect(postureSign(words(['crouch'], [0]), -1)).toBe(null);
  });
});
