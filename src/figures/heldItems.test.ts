import { describe, expect, it } from 'vitest';
import { itemColumn, matchItem, oneHanded } from './heldItems';
import type { PackItem } from './figurepack';

/** Ready or Not's pack units as its reader names them (ids lower case, with their mesh aliases), a few of 156. */
const PACK: PackItem[] = [
  ['secondary_python_v2', 'SK_Pistol_Python'],
  ['secondary_s_python', 'SK_Pistol_Python'],
  ['primary_calico', 'SK_SMG_Suspect_Calico'],
  ['primary_g3a4', 'SK_RIF_G3'],
  ['primary_g3a3', 'SK_RIF_G3'],
  ['primary_s_g3a3', 'SK_RIF_G3'],
  ['primary_sawnoff', 'SK_Shotgun_Sawnoff'],
  ['secondary_makarov', 'SK_Pistol_Suspect_Makarov'],
  ['secondary_makarov_2handed', 'SK_Pistol_Suspect_Makarov'],
  ['device_tablet', 'SK_Tablet'],
  ['m32a1', 'SK_GL_M32A1'],
].map(([id, alias]) => ({ id, names: [alias], model: `item@model:readyornot:${id}` }));

describe('the items a Ready or Not mission names, against its pack', () => {
  it("finds each recorded item's own model: the suspects' revolver and SMG as much as the officers' rifle", () => {
    // The names the user's mission writes in its item column (2026-12-31): a suspect at 73 s held the Python.
    const found = Object.fromEntries(['Python', 'Calico', 'G3A4', 'Sawnoff', 'Makarov_2Handed', 'Tablet', 'M32A1_Flash'].map((n) => [n, matchItem(n, PACK)?.id ?? null]));
    expect(found).toEqual({
      Python: 'secondary_python_v2',
      Calico: 'primary_calico',
      G3A4: 'primary_g3a4',
      Sawnoff: 'primary_sawnoff',
      Makarov_2Handed: 'secondary_makarov_2handed',
      Tablet: 'device_tablet',
      M32A1_Flash: 'm32a1',
    });
    // Empty hands are none, and nothing stands in for a name the pack does not have.
    expect(matchItem('None', PACK)).toBeNull();
    expect(matchItem('Beanbag', PACK)).toBeNull();
    // Pistols and rifles are held in both hands.
    expect(oneHanded('Python')).toBe(false);
  });
});

describe('the column that says what the hands hold', () => {
  it('is the one that says held or active, before an item an event is about (Rainbow Six has both)', () => {
    const col = (name: string) => ({ name, kind: 'category', categories: ['AK-12'] }) as unknown as Parameters<typeof itemColumn>[0][number];
    expect(itemColumn([col('weapon'), col('item'), col('heldItem')])?.name).toBe('heldItem');
    expect(itemColumn([col('weapon'), col('item'), col('activeWeapon')])?.name).toBe('activeWeapon');
    expect(itemColumn([col('weapon'), col('item')])?.name).toBe('item');
    expect(itemColumn([col('weapon')])?.name).toBe('weapon');
  });
});
