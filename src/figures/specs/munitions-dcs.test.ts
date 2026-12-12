import { describe, expect, it } from 'vitest';
import { CATALOG } from '../catalog';
import { figureFor } from '../match';

/**
 * DCS weapons as Tacview writes them (name, type) and BMS / Tacview aircraft names: each drawn as its own figure or
 * the nearest of its kind, never as the Sidewinder or Mk 82 the type alone gives, and never as another domain's thing
 * of a similar name (the Hawk SAM's missile is no BAe Hawk, "Su-15" no SU-152).
 */
const WEAPONS: [string, string, string][] = [
  ['P_73', 'Weapon+Missile', 'r-73'],
  ['R-73 (AA-11)', 'Weapon+Missile', 'r-73'],
  ['P_27PE', 'Weapon+Missile', 'r-27er'],
  ['P_27TE', 'Weapon+Missile', 'r-27et'],
  ['P_77', 'Weapon+Missile', 'r-77'],
  ['P_33E', 'Weapon+Missile', 'r-33'],
  ['MMagicII', 'Weapon+Missile', 'magic-2'],
  ['PL-8B', 'Weapon+Missile', 'python-3'],
  ['C_8', 'Weapon+Rocket', 's-8'],
  ['C_13', 'Weapon+Rocket', 's-13'],
  ['SNEB_TYPE257_F1B', 'Weapon+Rocket', 'hydra-70'],
  ['SA5B55', 'Weapon+Missile', '5v55'],
  ['SA9M330', 'Weapon+Missile', '9m330'],
  ['SA9M33', 'Weapon+Missile', '9m33-osa'],
  ['SA57E6', 'Weapon+Missile', '57e6-pantsir'],
  ['ROLAND_R', 'Weapon+Missile', 'roland-missile'],
  ['SA5B27', 'Weapon+Missile', '5v27-neva'],
  ['SA9M31', 'Weapon+Missile', '9m31-strela'],
  ['SA9M333', 'Weapon+Missile', '9m333-strela'],
  ['HAWK_RAKETA', 'Weapon+Missile', 'mim-23'],
  ['MIM_72G', 'Weapon+Missile', 'mim-72'],
  ['SM_2', 'Weapon+Missile', 'sm-2mr'],
  ['SM_2ER', 'Weapon+Missile', 'sm-2er'],
  ['RIM_116A', 'Weapon+Missile', 'rim-116'],
  ['Ataka_9M120', 'Weapon+Missile', '9m120-ataka'],
  ['AT_6', 'Weapon+Missile', '9m114-shturm'],
  ['MALUTKA', 'Weapon+Missile', '9m14-malyutka'],
  ['REFLEX', 'Weapon+Missile', '9m119-refleks'],
  ['AGM_45B', 'Weapon+Missile', 'agm-45'],
  ['AGM_62_I', 'Weapon+Bomb', 'agm-62'],
  ['M_117', 'Weapon+Bomb', 'm117-bomb'],
  ['X_29T', 'Weapon+Missile', 'kh-29t'],
  ['OH58D_FIM_92', 'Weapon+Missile', 'stinger'],
  ['HY-2', 'Weapon+Missile', 'p-15-termit'],
];

const AIRCRAFT: [string, string, string][] = [
  ['F-22A', 'Air+FixedWing', 'f-22'],
  ['T-38A', 'Air+FixedWing', 't-38'],
  ['MQ-9', 'Air+FixedWing', 'mq-9-reaper'],
  ['E-3C', 'Air+FixedWing', 'e-3a'],
  ['Su-15', 'Air+FixedWing', 'su-15tm'],
  ['Tu-16', 'Air+FixedWing', 'h-6'],
  ['J-8II', 'Air+FixedWing', 'j-8b'],
  ['Puma', 'Air+Rotorcraft', 'sa-330-puma'],
  ['Tiger', 'Air+Rotorcraft', 'tiger-hap'],
  ['Sea King', 'Air+Rotorcraft', 'sh-3-sea-king'],
];

describe('DCS weapons and Tacview aircraft names', () => {
  it.each(WEAPONS)('%s (%s) is drawn as %s', (name, type, figure) => {
    expect(CATALOG[figure]?.domain).toBe('missile');
    expect(figureFor([name], [type])).toBe(figure);
  });

  it.each(AIRCRAFT)('%s (%s) is drawn as %s', (name, type, figure) => {
    expect(figureFor([name], [type])).toBe(figure);
  });

  it('a Puma or Tiger typed as a vehicle stays the tank', () => {
    expect(CATALOG[figureFor(['Tiger'], ['Ground+Heavy+Armor+Vehicle+Tank'])!].domain).toBe('ground');
    expect(CATALOG[figureFor(['Puma'], ['Ground+Vehicle'])!].domain).toBe('ground');
  });

  it('every new missile figure builds at its published length', () => {
    const lengths: Record<string, number> = { 'r-33': 4.15, 'sm-2er': 7.98, '5v27-neva': 6.09, '9m14-malyutka': 0.86, 'm117-bomb': 2.16 };
    for (const f of ['r-33', 'magic-2', 'python-3', 'mim-72', 'agm-45', 'agm-62', 'm117-bomb', '9m14-malyutka', '9m114-shturm', '9m120-ataka', '9m119-refleks', '9m33-osa', '57e6-pantsir', 'roland-missile', '9m31-strela', '9m333-strela', '5v27-neva', 'sm-2mr', 'sm-2er', 'rim-116']) {
      const t = CATALOG[f].build();
      expect(t.triangles, f).toBeGreaterThan(0);
      const extent = Math.max(t.max[0] - t.min[0], t.max[1] - t.min[1], t.max[2] - t.min[2]);
      if (lengths[f]) expect(Math.abs(extent - lengths[f]) / lengths[f], f).toBeLessThan(0.1);
    }
  });
});
