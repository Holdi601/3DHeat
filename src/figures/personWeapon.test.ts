import { describe, expect, it } from 'vitest';
import { POSTURE_COLUMNS, WEAPON_STATE_COLUMNS } from '../data/postureColumns';
import { armCodes, heldArms, weaponArms, weaponCode, weaponCodes } from './personActions';
import { ACTION, WEAPON, poseParts, poseWord } from './personRig';

describe('how the hands hold the weapon', () => {
  it('reads the weapon-state words of a table', () => {
    expect(weaponCode('ads')).toBe(WEAPON.ads);
    expect(weaponCode('Aiming')).toBe(WEAPON.ads);
    expect(weaponCode('high_ready')).toBe(WEAPON.high);
    expect(weaponCode('Low Ready')).toBe(WEAPON.low);
    expect(weaponCode('holstered')).toBe(WEAPON.holstered);
    expect(weaponCode('ready')).toBe(WEAPON.ready);
    // Nothing known: no pose of its own.
    expect(weaponCode('')).toBe(0);
    expect(weaponCode('reloading')).toBe(0);
  });

  it('turns a category column into a state a row, kept by every load', () => {
    const col = { kind: 'category', data: Uint32Array.from([0, 1, 2, 3, 4, 5]), categories: ['', 'ready', 'ads', 'low_ready', 'high_ready', 'holstered'] };
    expect(Array.from(weaponCodes(col)!)).toEqual([0, WEAPON.ready, WEAPON.ads, WEAPON.low, WEAPON.high, WEAPON.holstered]);
    // A column of other words, or numbers, is none.
    expect(weaponCodes({ kind: 'category', data: Uint32Array.from([0]), categories: ['x'] })).toBeNull();
    expect(weaponCodes({ kind: 'number', data: Float32Array.from([1]) })).toBeNull();
    expect(WEAPON_STATE_COLUMNS).toContain('weaponstate');
    // The game's own behaviour word `cowering` is the cower pose, over any weapon state; other behaviours change nothing.
    const behaviour = { kind: 'category', data: Uint32Array.from([0, 1, 2, 0, 1, 0]), categories: ['normal', 'cowering', 'scared'] };
    expect(Array.from(weaponCodes(col, behaviour)!)).toEqual([0, WEAPON.cower, WEAPON.ads, WEAPON.low, WEAPON.cower, WEAPON.holstered]);
    expect(Array.from(weaponCodes(undefined, behaviour)!)).toEqual([0, WEAPON.cower, 0, 0, WEAPON.cower, 0]);
    expect(Array.from(armCodes([{ name: 'behaviour', ...behaviour }])!)).toEqual([0, WEAPON.cower, 0, 0, WEAPON.cower, 0]);
    expect(weaponCodes(undefined, { kind: 'category', data: Uint32Array.from([0]), categories: ['scared'] })).toBeNull();
    for (const c of WEAPON_STATE_COLUMNS) expect(POSTURE_COLUMNS).toContain(c);
  });

  it('carries the state in the pose word exactly, after the hands up or bound', () => {
    const codes = Uint8Array.from([0, WEAPON.low, WEAPON.ads]);
    expect(weaponArms(codes, 0)).toEqual([0, 0]);
    expect(weaponArms(codes, -1)).toEqual([0, 0]);
    expect(weaponArms(null, 1)).toEqual([0, 0]);
    for (const code of Object.values(WEAPON)) {
      const [act, prog] = weaponArms(Uint8Array.from([code]), 0);
      const p = poseParts(poseWord(1, 0, 0.3, act, prog));
      expect(p.action).toBe(ACTION.weapon);
      expect(Math.round(p.progress * 63)).toBe(code);
    }
    // Bound or raised hands come first (the reader asks for them before the weapon).
    expect(heldArms(Float32Array.from([1]), null, 0)).toEqual([ACTION.cuffed, 1]);
  });
});
