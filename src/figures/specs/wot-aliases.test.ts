import { describe, expect, it } from 'vitest';
import { CATALOG } from '../catalog';
import { figureFor, figureForName } from '../match';
import { WOT_NEAREST, WOT_OWN } from './aliases-wot';

/** World of Tanks `vehicleType` ids as the replay converter writes them, typed "tank". */
const SAMPLE: [string, string][] = [
  ['ussr:R04_T-34', 't-34-1941'],
  ['ussr:R07_T-34-85', 't-34-85'],
  ['ussr:R19_IS-3', 'is-3'],
  ['ussr:R45_IS-7', 'is-7'],
  ['ussr:R40_T-54', 't-54'],
  ['ussr:R144_K_91', 't-62'],
  ['ussr:R88_Object268', 'object-268'],
  ['ussr:R47_ISU-152', 'isu-152'],
  ['germany:G04_PzVI_Tiger_I', 'tiger-i'],
  ['germany:G03_PzV_Panther', 'panther'],
  ['germany:G16_PzVIB_Tiger_II', 'tiger-ii'],
  ['germany:G42_Maus', 'maus'],
  ['germany:G56_E-100', 'maus'],
  ['germany:G89_Leopard1', 'leopard-1'],
  ['germany:G18_JagdPanther', 'jagdpanther'],
  ['germany:G44_JagdTiger', 'jagdtiger'],
  ['germany:G02_Hummel', 'hummel'],
  ['usa:A29_T40', 'm3-lee'],
  ['usa:A05_M4_Sherman', 'm4a1-sherman'],
  ['usa:A35_Pershing', 'm26-pershing'],
  ['usa:A66_M103', 'm103'],
  ['usa:A69_T110E5', 'm103'],
  ['usa:A41_M18_Hellcat', 'm18-hellcat'],
  ['usa:A40_T95', 't95-super-heavy'],
  ['uk:GB01_Medium_Mark_I', 'vickers-medium-ii'],
  ['uk:GB60_Covenanter', 'covenanter'],
  ['uk:GB125_Saladin', 'saladin'],
  ['usa:A37_M40M43', 'm40-gmc'],
  ['ussr:R15_S-51', 's-51'],
  ['ussr:R96_Object_430', 'object-430'],
  ['germany:G13_VK3001H', 'vk-3001h'],
  ['uk:GB21_Cromwell', 'cromwell'],
  ['uk:GB23_Centurion', 'centurion'],
  ['uk:GB12_Conqueror', 'conqueror'],
  ['uk:GB32_Tortoise', 'tortoise'],
  ['france:F18_Bat_Chatillon25t', 'bat-chatillon-25t'],
  ['france:F10_AMX_50B', 'amx-50-120'],
  ['france:F37_AMX50_Foch', 'amx-50'],
  ['france:F100_Panhard_EBR_90', 'panhard-ebr'],
  ['france:F72_AMX_30', 'amx-30'],
  ['china:Ch01_Type59', 'type-59'],
  ['china:Ch03_WZ-111', 'wz-111'],
  ['japan:J07_Chi_Ha', 'type-97-chi-ha'],
  ['japan:J14_Type_61', 'type-61'],
  ['czech:Cz05_T34_100', 't-34-100'],
  ['czech:Cz10_LT_vz38', 'pz-38t'],
  ['sweden:S11_Strv_103B', 'strv-103'],
  ['poland:Pl16_T34_85_Rudy', 't-34-85'],
  ['italy:It05_Carro_L6_40', 'l6-40'],
  ['italy:It07_P26_40', 'p-40'],
];

describe('World of Tanks vehicles', () => {
  it.each(SAMPLE)('%s is drawn as %s', (id, figure) => {
    expect(figureFor([id], ['tank'])).toBe(figure);
  });

  it('every WoT id draws a ground figure, never an aircraft or a ship', () => {
    const all = { ...WOT_OWN, ...WOT_NEAREST };
    const wrong = Object.entries(all).filter(([, f]) => CATALOG[f]?.domain !== 'ground');
    expect(wrong).toEqual([]);
    const typed = Object.keys(all).filter((id) => CATALOG[figureFor([id], ['tank']) ?? '']?.domain !== 'ground');
    expect(typed).toEqual([]);
  });

  it('an id is either its own figure or a nearest one, not both', () => {
    expect(Object.keys(WOT_OWN).filter((id) => id in WOT_NEAREST)).toEqual([]);
  });

  it("a variant id (an event copy, a bot, '_IGR') is drawn as the vehicle it copies", () => {
    // Before the WoT rule the spelling match took "Tiger_I_IGR" for the Tiger II.
    expect(figureFor(['germany:G04_PzVI_Tiger_I_IGR'], ['tank'])).toBe('tiger-i');
    expect(figureFor(['france:F10_AMX_50B_fallout'], ['tank'])).toBe('amx-50-120');
    expect(figureForName('ussr:R19_IS-3_Some_New_Event')).toBe('is-3');
  });

  it('the 1940 AMX 40 light tank is not drawn as the 1980s AMX-40 of the same name', () => {
    expect(figureFor(['france:F14_AMX40'], ['tank'])).not.toBe('amx-40');
  });

  it('the WoT rule needs a nation prefix and keeps the code with one word', () => {
    // Other games' names keep their own matching.
    expect(figureForName('T-34-85')).toBe('t-34-85');
    // An unknown vehicle is never taken for another one by its code alone.
    expect(figureForName('ussr:R04_Zzzq')).not.toBe('t-34-1941');
  });
});
