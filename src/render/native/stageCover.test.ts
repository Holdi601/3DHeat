import { describe, expect, it } from 'vitest';
import { coverStage, onStageCover, stageCovered } from './stageCover';

describe('views over the whole stage', () => {
  it('says covered while any view covers it, once per change', () => {
    const said: boolean[] = [];
    const off = onStageCover((c) => said.push(c));
    coverStage('library', true);
    coverStage('dashboard', true);
    coverStage('library', true);
    expect(stageCovered()).toBe(true);
    coverStage('library', false);
    expect(stageCovered()).toBe(true);
    coverStage('dashboard', false);
    expect(stageCovered()).toBe(false);
    coverStage('dashboard', false);
    expect(said).toEqual([true, false]);
    off();
    coverStage('library', true);
    expect(said).toEqual([true, false]);
    coverStage('library', false);
  });
});
