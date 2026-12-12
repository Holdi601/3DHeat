import { describe, expect, it } from 'vitest';
import { CATALOG } from '../catalog';
import { figureFor, figureForName } from '../match';

/**
 * War Thunder units (ids from the public wiki's vehicle trees) that had no figure, or drew on an unlike one (the
 * float biplanes on the Swordfish), until the 2026-12 catalogue round: each gets its own figure, or its nearest
 * counterpart of the same kind.
 */
const EXPECTED: [string, string, string][] = [
  // New figures of their own.
  ['su_15tm', 'su-15tm', 'air'],
  ['aw_249_pre_serie', 'aw-249', 'heli'],
  ['jp_cruiser_takao', 'takao', 'sea'],
  ['fr_destroyer_le_hardi_class_le_hardi', 'le-hardi', 'sea'],
  ['it_destroyer_audace', 'audace', 'sea'],
  ['uk_cruiser_danae_class', 'danae', 'sea'],
  ['us_erie_class', 'erie', 'sea'],
  ['us_pce_842_class', 'pce-842', 'sea'],
  ['fr_l990_monitor', 'l-990', 'sea'],
  ['fr_vc1', 'vc-1', 'sea'],
  ['germ_sub_type_21', 'type-xxi', 'sea'],
  ['us_sub_tang', 'tang', 'sea'],
  ['soc_1', 'soc-1', 'air'],
  ['kor_1', 'kor-1', 'air'],
  ['ro_43', 'ro-43', 'air'],
  ['ro_44', 'ro-43', 'air'],
  ['o3u_1', 'o3u-1', 'air'],
  ['f1m2', 'f1m2', 'air'],
  ['e7k2', 'e7k2', 'air'],
  ['fairey_3f_mk3b', 'fairey-iiif', 'air'],
  ['osprey_mk4', 'osprey', 'air'],
  // The same airframe or hull under another name.
  ['f_15ia', 'f-15e', 'air'],
  ['q_5d', 'q-5', 'air'],
  ['b_33_indonesia', 'il-10', 'air'],
  ['jp_bmp_3f', 'bmp-3', 'ground'],
  ['fr_prtl', 'flakpanzer-gepard', 'ground'],
  ['sw_pv_m39', 'pbil-m40', 'ground'],
  // Own figures since the round after (they drew on a near relative before).
  ['uk_olifant_optimering', 'olifant-optimering', 'ground'],
  ['it_v_4_straussler', 'v-4-40', 'ground'],
  ['fulmar_mk2', 'fulmar', 'air'],
  ['walrus_mk1', 'walrus', 'air'],
  ['wm_21', 'wm-21', 'air'],
  ['do_17z_2', 'do-17z', 'air'],
  ['do_17z_7', 'do-17z', 'air'],
  ['do_17e_1', 'do-17e', 'air'],
  ['p-66', 'p-66', 'air'],
  ['uk_fv4202', 'fv4202', 'ground'],
  // AI and event units.
  ['us_destroyer_halsey', 'arleigh-burke', 'sea'],
  ['cn_destroyer_type052d', 'type-052c', 'sea'],
  ['us_ai_mlrs_atacms_m270', 'm270-mlrs', 'ground'],
  ['ussr_ai_tbm_9k720_m_iskander', 'iskander-tel', 'ground'],
  ['uav_inf_recon_drone', 'quadcopter', 'heli'],
];

describe('War Thunder units added in the 2026-12 round', () => {
  it.each(EXPECTED)('%s is drawn as %s', (id, figure, domain) => {
    expect(figureForName(id)).toBe(figure);
    expect(CATALOG[figure].domain).toBe(domain);
  });

  it('World of Warships Takao-class cruisers take the Takao, not the Myoko', () => {
    // The converter's ship numbers for Atago and Maya.
    expect(figureFor(['4255037136'], ['ship'])).toBe('takao');
    expect(figureFor(['3752769232'], ['ship'])).toBe('takao');
  });

  it('builds each new figure at its published size', () => {
    const size: [string, number][] = [['su-15tm', 22.03], ['aw-249', 17.63], ['takao', 203.8], ['le-hardi', 117.2], ['audace', 140.7], ['danae', 144.0], ['erie', 100.1], ['pce-842', 56.2], ['type-xxi', 76.7], ['tang', 82], ['soc-1', 10.97], ['e7k2', 14.0], ['fairey-iiif', 13.94], ['walrus', 13.97], ['wm-21', 12.9], ['fulmar', 14.13], ['p-66', 10.92], ['do-17z', 18.0], ['do-17e', 18.0]];
    for (const [name, longest] of size) {
      const t = CATALOG[name].build();
      const L = Math.max(t.max[0] - t.min[0], t.max[1] - t.min[1], t.max[2] - t.min[2]);
      expect(Math.abs(L - longest) / longest, name).toBeLessThan(0.05);
    }
  });

  it('draws the split near relatives apart: smaller than the figure they shared', () => {
    const extent = (n: string) => {
      const t = CATALOG[n].build();
      return [t.max[0] - t.min[0], t.max[1] - t.min[1], t.max[2] - t.min[2]];
    };
    const area = (n: string) => extent(n).reduce((a, b) => a * b, 1);
    expect(area('do-17z')).toBeLessThan(area('do-217') * 0.9);
    expect(area('p-66')).toBeLessThan(area('p-36'));
    // The FV4202 stands a quarter metre lower than the Centurion and is shorter.
    const [fv, ce] = [extent('fv4202'), extent('centurion')];
    expect(Math.min(...fv)).toBeLessThan(Math.min(...ce) - 0.15);
    expect(Math.max(...fv)).toBeLessThan(Math.max(...ce));
  });
});
