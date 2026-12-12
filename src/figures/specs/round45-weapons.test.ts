import { describe, expect, it } from 'vitest';
import { CATALOG } from '../catalog';
import { figureFor } from '../match';

/**
 * The weapons and dropped stores of the remaining DCS recordings (all 591 scanned), as Tacview writes them (name,
 * type): each its own figure or the nearest of its kind, never the Sidewinder or Mk 82 the type alone gives, and a
 * dropped pod ("Shrapnel") a pod rather than nothing.
 */
const NAMES: [string, string, string][] = [
  ['M31', 'Weapon+Missile', 'm31-gmlrs'],
  ['M26', 'Weapon+Rocket', 'm26-mlrs'],
  ['M48', 'Weapon+Missile', 'mgm-140-atacms'],
  ['GRAD_9M22U', 'Weapon+Rocket', 'grad-9m22u'],
  ['URAGAN_9M27F', 'Weapon+Rocket', 'uragan-9m27f'],
  ['ARF8M3HEI', 'Weapon+Rocket', 's-5'],
  ['ARAKM70BAPPX', 'Weapon+Rocket', 'arak-m70'],
  ['R4M', 'Weapon+Rocket', 'r4m'],
  ['British_HE_60LBFNo1_3INCHNo1', 'Weapon+Rocket', 'rp-3'],
  ['SNEB_TYPE251_H1', 'Weapon+Rocket', 'hydra-70'],
  ['ADM_141A', 'Weapon+Missile', 'adm-141a'],
  ['AGM_12B', 'Weapon+Missile', 'agm-12b'],
  ['AGM_12C_ED', 'Weapon+Missile', 'agm-12c'],
  ['Kh-66_Grom', 'Weapon+Missile', 'kh-66'],
  ['C_701IR', 'Weapon+Missile', 'c-701'],
  ['CM-802AKG', 'Weapon+Missile', 'c-802'],
  ['Sea Eagle', 'Weapon+Missile', 'sea-eagle'],
  ['M.S530D', 'Weapon+Missile', 'super-530d'],
  ['R530F IR', 'Weapon+Missile', 'r-530'],
  ['R-55', 'Weapon+Missile', 'rs-2us'],
  ['Rb 05A', 'Weapon+Missile', 'rb-05'],
  ['HQ-16', 'Weapon+Missile', '9m38'],
  ['X_65', 'Weapon+Missile', 'kh-55'],
  ['LS_6', 'Weapon+Missile', 'ls-6'],
  ['BAT-120', 'Weapon+Bomb', 'bat-120'],
  ['Durandal', 'Weapon+Bomb', 'durandal'],
  ['BAP-100', 'Weapon+Bomb', 'bap-100'],
  ['GBU_8_B', 'Weapon+Bomb', 'gbu-8'],
  ['BL_755', 'Weapon+Bomb', 'bl-755'],
  ['Mk_81', 'Weapon+Bomb', 'mk-81'],
  ['BDU_33', 'Weapon+Bomb', 'bdu-33'],
  ['Mk 118', 'Weapon+Bomb', 'mk-118'],
  ['BLU-18/B', 'Weapon+Bomb', 'bomblet'],
  ['PTAB-2.5KO', 'Weapon+Bomb', 'ptab-2.5'],
  ['LUU_2B', 'Weapon+Bomb', 'luu-2'],
  ['OH58D_Red_Smoke_Grenade', 'Weapon+Bomb', 'smoke-grenade'],
  ['sorbtsiya', 'Weapon+Bomb', 'sorbtsiya-pod'],
  ['AN/AAQ-28 LITENING', 'Shrapnel', 'litening-pod'],
  ['DEFA-553', 'Shrapnel', 'gun-pod'],
  ['UPK-23-250', 'Shrapnel', 'gun-pod-23'],
  ['SPRD-99', 'Shrapnel', 'jato-booster'],
  ['AB-212_m134_l', 'Shrapnel', 'm134-minigun'],
  ['HEBOMBD', 'Weapon+Bomb', 'mk-81'],
  ['Type_200A', 'Weapon+Bomb', 'durandal'],
  ['PG_16V', 'Weapon+Rocket', 'pg-16v'],
  ['Rkt_90-1_HE', 'Weapon+Rocket', 's-8'],
  ['LAU-131', 'Weapon+Bomb', 'rocket-pod-7'],
  ['2B11 mortar','Ground+Heavy+Armor+Vehicle+Tank', '2b11-mortar'],
  ['LiAZ Bus', 'Ground+Vehicle', 'liaz-677'],
  // The Rapier's missile is no Rapier launcher, and the launcher stays one.
  ['Rapier', 'Weapon+Missile', 'rapier-missile'],
];

describe('DCS weapons and dropped stores, round 45', () => {
  it.each(NAMES)('%s (%s) is drawn as %s', (name, type, figure) => {
    expect(figureFor([name], [type, ...type.split('+').map((s) => s.toLowerCase()).reverse()])).toBe(figure);
  });

  it('keeps the Rapier launcher on the ground', () => {
    expect(CATALOG[figureFor(['Rapier'], ['Ground+AntiAircraft'])!].domain).toBe('ground');
  });

  it('builds the new figures at their published lengths', () => {
    const size: [string, number][] = [
      ['m26-mlrs', 3.94], ['mgm-140-atacms', 3.98], ['grad-9m22u', 2.87], ['uragan-9m27f', 4.83], ['r4m', 0.81], ['rp-3', 1.4],
      ['adm-141a', 2.34], ['agm-12b', 3.2], ['agm-12c', 4.14], ['c-701', 2.51], ['c-802', 6.39], ['sea-eagle', 4.14], ['rapier-missile', 2.24],
      ['r-530', 3.28], ['rb-05', 3.6], ['durandal', 2.7], ['bat-120', 1.5], ['gbu-8', 3.68], ['bl-755', 2.45], ['mk-81', 1.88], ['luu-2', 0.91],
      ['litening-pod', 2.2], ['lantirn-pod', 2.5], ['gpu-5', 4.2], ['liaz-677', 10.53],
    ];
    const off: string[] = [];
    for (const [name, length] of size) {
      const t = CATALOG[name].build();
      const L = Math.max(t.max[0] - t.min[0], t.max[1] - t.min[1], t.max[2] - t.min[2]);
      if (Math.abs(L - length) / length > 0.06) off.push(`${name} ${L.toFixed(2)} (${length})`);
    }
    expect(off).toEqual([]);
  });

  it("draws the 2B11's barrel about 1.9 m long, the light mortar's about 1 m", () => {
    const extent = (f: string) => {
      const t = CATALOG[f].build();
      return Math.max(t.max[0] - t.min[0], t.max[2] - t.min[2]);
    };
    expect(extent('2b11-mortar')).toBeGreaterThan(1.6);
    expect(extent('mortar')).toBeLessThan(1.2);
  });
});
