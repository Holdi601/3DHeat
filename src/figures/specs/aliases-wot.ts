/**
 * World of Tanks vehicle ids (`vehicleType`, "nation:code_name", as replays
 * name them: `ussr:R04_T-34`) mapped to catalogue figures. The ids come from
 * published vehicle lists (open-source replay and mod projects), never from
 * the game's files. Keys are lower-case; variants of an id (`_IGR`, `_bot`,
 * `_7x7`, event copies) find their base through `figures/match.ts`, which
 * drops trailing words of a WoT id until one is known here.
 *
 * WOT_OWN: the vehicle's own figure, or one of its hull or variant.
 * WOT_NEAREST: paper and prototype vehicles with no figure of their own, as
 * the nearest real figure of the same nation, class, era and size where one
 * exists (the reason in each comment). Generated from a hand-kept table and
 * per-nation defaults by class and tier.
 */

import type { SpecSet } from './index';

/** Lower-case WoT id -> its own figure (same vehicle, hull or variant). */
export const WOT_OWN: Record<string, string> = {
  'china:ch01_type59': 'type-59',
  'china:ch02_type62': 'type-62-light',
  'china:ch08_type97_chi_ha': 'type-97-chi-ha',
  'china:ch09_m5': 'm5a1-stuart',
  'china:ch10_is2': 'is-2',
  'china:ch20_type58': 't-34-85',
  'china:ch21_t34': 't-34-85',
  'china:ch24_type64': 'm64-taiwan',
  'china:ch26_59_patton': 'type-59',
  'china:ch31_m3g_ft': 'm3-stuart',
  'china:ch32_su-76g_ft': 'su-76m',
  'china:ch42_walkerbulldog_m41d': 'm41',
  'china:ch53_t_26_china': 't-26',
  'china:ch65_type59_ic4_3dst': 'type-59',
  'czech:cz03_lt_vz35': 'pz-35t',
  'czech:cz05_t34_100': 't-34-100',
  'czech:cz10_lt_vz38': 'pz-38t',
  'france:f01_renaultft': 'renault-ft',
  'france:f03_d2': 'renault-d2',
  'france:f04_b1': 'b1-bis',
  'france:f06_arl_44': 'arl-44',
  'france:f08_amx_50_100': 'amx-50',
  'france:f09_amx_50_120': 'amx-50-120',
  'france:f100_panhard_ebr_90': 'panhard-ebr',
  'france:f106_panhard_ebr_75_mle1954': 'panhard-ebr',
  'france:f108_panhard_ebr_105': 'panhard-ebr',
  'france:f109_amd_panhard_178b': 'amd-35',
  'france:f10_amx_50b': 'amx-50-120',
  'france:f112_m10_rbfm': 'm10-gmc',
  'france:f113_bretagne_panther': 'panther',
  'france:f117_alt_proto_amx_30': 'amx-30',
  'france:f124_amx_13fl11': 'amx-13-fl-11',
  'france:f127_amx_elc_901': 'elc-901',
  'france:f129_arl_44_bpxiv': 'arl-44',
  'france:f12_hotchkiss_h35': 'hotchkiss-h35',
  'france:f138_renault_r35_fcm_36': 'renault-r35',
  'france:f142_m47_chevalier': 'm47-patton',
  'france:f16_amx_13_75': 'amx-13',
  'france:f17_amx_13_90': 'amx-13',
  'france:f19_lorraine40t': 'lorraine-40t',
  'france:f20_renaultbs': 'renault-ft',
  'france:f22_amx_105am': 'amx-13',
  'france:f23_amx_13f3am': 'amx-13',
  'france:f24_lorraine155_50': 'lorraine-155',
  'france:f25_lorraine155_51': 'lorraine-155',
  'france:f27_fcm_36pak40': 'fcm-36',
  'france:f28_105_lefh18b2': 'b1-bis',
  'france:f30_renaultft_ac': 'renault-ft',
  'france:f32_somua_sau_40': 'sau-40',
  'france:f37_amx50_foch': 'amx-50',
  'france:f42_amr_35': 'amr-35-zt3',
  'france:f43_amc_35_sh': 'amc-35',
  'france:f44_somua_s35': 'somua-s35',
  'france:f49_renaultr35': 'renault-r35',
  'france:f50_fcm36_20t': 'fcm-36',
  'france:f62_elc_amx': 'elc-bis',
  'france:f64_amx_50fosh_155': 'amx-50',
  'france:f64_amx_50fosh_b': 'amx-50',
  'france:f69_amx13_57_100': 'amx-13',
  'france:f71_amx_30_prototype': 'amx-30',
  'france:f72_amx_30': 'amx-30',
  'france:f73_m4a1_revalorise': 'm4a1-sherman',
  'france:f77_fcm_2c': 'char-2c',
  'france:f84_somua_sm': 'somua-sm',
  'france:f85_m4a1_fl10': 'm4a1-sherman',
  'france:f88_amx_13_105': 'amx-13',
  'germany:g02_hummel': 'hummel',
  'germany:g03_pzv_panther': 'panther',
  'germany:g04_pzvi_tiger_i': 'tiger-i',
  'germany:g04_pzvi_tiger_ia': 'tiger-i',
  'germany:g05_stug_40_ausfg': 'stug-iii-g',
  'germany:g06_pzii': 'pz-ii',
  'germany:g07_pz35t': 'pz-35t',
  'germany:g08_pz38t': 'pz-38t',
  'germany:g09_hetzer': 'hetzer',
  'germany:g1002_hummel_newonboarding': 'hummel',
  'germany:g1003_pzv_panther_storymodestealth': 'panther',
  'germany:g1004_pzvi_tiger_i_storymode': 'tiger-i',
  'germany:g1004_pzvi_tiger_i_storymodestealth': 'tiger-i',
  'germany:g1010_pziii_ausfj_newonboarding': 'pz-iii-l',
  'germany:g1010_pziii_ausfj_storymodestealth': 'pz-iii-l',
  'germany:g1016_pzvib_tiger_ii_newonboarding': 'tiger-ii',
  'germany:g1016_pzvib_tiger_ii_storymode': 'tiger-ii',
  'germany:g1018_jagdpanther_newonboarding': 'jagdpanther',
  'germany:g1018_jagdpanther_storymodestealth': 'jagdpanther',
  'germany:g101_stug_iii': 'stug-iii-d',
  'germany:g1025_pzii_luchs_storymode': 'pz-ii',
  'germany:g1025_pzii_luchs_storymodestealth': 'pz-ii',
  'germany:g102_pz_iii': 'pz-iii-e',
  'germany:g1037_ferdinand_storymode': 'ferdinand',
  'germany:g1037_ferdinand_storymodestealth': 'ferdinand',
  'germany:g103_ru_251': 'ru-251',
  'germany:g1042_maus_storymode': 'maus',
  'germany:g1044_jagdtiger_storymode': 'jagdtiger',
  'germany:g104_stug_iv': 'stug-iv',
  'germany:g1057_pzvi_tiger_p_newonboarding': 'tiger-p',
  'germany:g105_t-55_nva_ddr': 't-55a',
  'germany:g106_pzkpfwpanther_ausff': 'panther-f',
  'germany:g107_pzkpfwiii_ausfk': 'pz-iii-m',
  'germany:g1081_pz_iv_ausfh_newonboarding': 'pz-iv-h',
  'germany:g1081_pz_iv_ausfh_storymodestealth': 'pz-iv-h',
  'germany:g108_pzkpfwii_ausfd': 'pz-ii',
  'germany:g10_pziii_ausfj': 'pz-iii-l',
  'germany:g110_typ_205': 'maus',
  'germany:g112_kanonenjagdpanzer': 'kanonenjagdpanzer',
  'germany:g116_turan_iii_prot': 'turan-iii',
  'germany:g117_toldi_iii': 'toldi-iia',
  'germany:g120_m41_90': 'm41',
  'germany:g136_tiger_131': 'tiger-i-h1',
  'germany:g137_pzvi_tiger_217': 'tiger-i-e',
  'germany:g142_m48rpz': 'm48-patton',
  'germany:g151_pz_sfl_ic': 'pz-sfl-ic',
  'germany:g160_pz_kpfw_35_r_mit_t_26_turm': 'renault-r35',
  'germany:g163_pz_kpfw_kw_ir_mit_75mm_kwk40': 'kv-1',
  'germany:g169_t_54d': 't-54',
  'germany:g16_pzvib_tiger_ii': 'tiger-ii',
  'germany:g170_pzkpfwiv_ausf_f2': 'pz-iv-f2',
  'germany:g172_pzvib_tiger_ii_dit': 'tiger-ii',
  'germany:g173_bt42_dit': 'bt-42',
  'germany:g179_straussler_v4': 'v-4-40',
  'germany:g17_jagdpziv': 'jagdpanzer-iv',
  'germany:g18_jagdpanther': 'jagdpanther',
  'germany:g191_stug_iiif_cfe_a': 'stug-iii-f',
  'germany:g19_wespe': 'wespe',
  'germany:g204_pzvi_tiger_p_cfe_a': 'tiger-p',
  'germany:g21_panzerjager_i': 'panzerjager-i',
  'germany:g22_sturmpanzer_ii': 'sturmpanzer-ii',
  'germany:g25_pzii_luchs': 'pz-ii',
  'germany:g28_pziii_iv': 'pz-iii-m',
  'germany:g32_pzv_pziv': 'pz-iv-h',
  'germany:g33_h39_captured': 'hotchkiss-h35',
  'germany:g34_s35_captured': 'somua-s35',
  'germany:g35_b-1bis_captured': 'b1-bis',
  'germany:g36_pzii_j': 'pz-ii',
  'germany:g37_ferdinand': 'ferdinand',
  'germany:g39_marder_iii': 'marder-iii',
  'germany:g40_nashorn': 'nashorn',
  'germany:g41_dickermax': 'dicker-max',
  'germany:g42_maus': 'maus',
  'germany:g43_sturer_emil': 'sturer-emil',
  'germany:g44_jagdtiger': 'jagdtiger',
  'germany:g44_jagdtigerh': 'jagdtiger',
  'germany:g57_pzvi_tiger_p': 'tiger-p',
  'germany:g64_panther_ii': 'panther-ii',
  'germany:g65_jagdtiger_sdkfz_185': 'jagdtiger',
  'germany:g70_pziv_hydro': 'pz-iv-h',
  'germany:g77_pziv_schmalturm': 'pz-iv-j',
  'germany:g78_panther_m10': 'panther',
  'germany:g79_pz_iv_ausfgh': 'pz-iv-h',
  'germany:g80_pz_iv_ausfd': 'pz-iv-e',
  'germany:g81_pz_iv_ausfh': 'pz-iv-h',
  'germany:g82_pz_ii_ausfg': 'pz-ii',
  'germany:g83_pz_iv_ausfa': 'pz-iv-e',
  'germany:g85_auf_panther': 'panther',
  'germany:g85_aufklarungspanzer_v': 'panther',
  'germany:g89_leopard1': 'leopard-1',
  'germany:g91_pro_ag_a': 'leopard-1',
  'germany:g96_vk3002m': 'vk-3002m',
  'italy:it03_m15_42': 'fiat-m13-40',
  'italy:it04_fiat_3000': 'renault-ft',
  'italy:it05_carro_l6_40': 'l6-40',
  'italy:it06_m14_41': 'fiat-m13-40',
  'italy:it07_p26_40': 'p-40',
  'italy:it27_m43_da_105_25_bassoto': 'semovente-m43',
  'italy:it28_semovente_m41_da_75_18': 'semovente-75-18',
  'italy:it29_carro_celere_sahariano': 'celere-sahariano',
  'japan:j03_ha_go': 'type-95-ha-go',
  'japan:j04_ke_ni': 'type-98-ke-ni',
  'japan:j05_ke_ni_b': 'type-98-ke-ni',
  'japan:j07_chi_ha': 'type-97-chi-ha',
  'japan:j08_chi_nu': 'type-3-chi-nu',
  'japan:j09_chi_he': 'type-1-chi-he',
  'japan:j10_chi_to': 'type-4-chi-to',
  'japan:j11_chi_ri': 'type-5-chi-ri',
  'japan:j12_chi_nu_kai': 'type-3-chi-nu',
  'japan:j14_type_61': 'type-61',
  'japan:j19_tiger_i_jpn': 'tiger-i',
  'japan:j26_type_89': 'type-89-i-go',
  'japan:j32_chi_to_spg': 'type-4-chi-to',
  'japan:j35_ho_ri_3': 'ho-ri-production',
  'japan:j37_type_3_ho_ni_iii': 'ho-ni-iii',
  'poland:pl03_pzv_poland': 'panther',
  'poland:pl09_7tp': 't-26',
  'poland:pl16_t34_85_rudy': 't-34-85',
  'sweden:s01_strv_74_a2': 'strv-74',
  'sweden:s02_strv_m42': 'strv-m42',
  'sweden:s03_strv_m38': 'landsverk-l60',
  'sweden:s07_strv_74': 'strv-74',
  'sweden:s10_strv_103_0_series': 'strv-103',
  'sweden:s11_strv_103b': 'strv-103',
  'sweden:s12_strv_m40': 'strv-m40l',
  'sweden:s14_ikv_103': 'ikv-103',
  'sweden:s15_l_60': 'landsverk-l60',
  'sweden:s19_sav_m43': 'sav-m43',
  'sweden:s20_ikv_72': 'ikv-72',
  'sweden:s22_strv_s1': 'strv-103',
  'sweden:s23_strv_81': 'centurion',
  'sweden:s39_strv_m31': 'strv-m31',
  'uk:gb04_valentine': 'valentine',
  'uk:gb07_matilda': 'matilda-ii',
  'uk:gb08_churchill_i': 'churchill-i',
  'uk:gb09_churchill_vii': 'churchill-vii',
  'uk:gb1019_sherman_firefly_newonboarding': 'm4a4-firefly',
  'uk:gb1020_crusader_newonboarding': 'crusader-iii',
  'uk:gb105_black_prince_2019': 'black-prince',
  'uk:gb10_black_prince': 'black-prince',
  'uk:gb113_matilda_lvt': 'matilda-ii',
  'uk:gb114_vickers_mbt_mk3': 'vickers-mbt-mk3',
  'uk:gb116_harry_hopkins_i': 'harry-hopkins',
  'uk:gb11_caernarvon': 'centurion',
  'uk:gb122_staghound_mk_iii': 'staghound',
  'uk:gb124_aec_armoured_car': 'aec-mk2',
  'uk:gb12_conqueror': 'conqueror',
  'uk:gb133_charioteer_mkvii': 'charioteer',
  'uk:gb136_churchill_bpxiv': 'churchill-vii',
  'uk:gb137_cromwell_applique': 'cromwell',
  'uk:gb149_centurion_mki_a': 'centurion',
  'uk:gb14_m2': 'm2a4',
  'uk:gb150_churchill_vii_a': 'churchill-vii',
  'uk:gb15_stuart_i': 'm3-stuart',
  'uk:gb17_grant_i': 'grant',
  'uk:gb19_sherman_firefly': 'm4a4-firefly',
  'uk:gb20_crusader': 'crusader-iii',
  'uk:gb21_cromwell': 'cromwell',
  'uk:gb22_comet': 'comet',
  'uk:gb23_centurion': 'centurion',
  'uk:gb24_centurion_mk3': 'centurion',
  'uk:gb28_bishop': 'valentine',
  'uk:gb32_tortoise': 'tortoise',
  'uk:gb33_sentinel_ac_i': 'ac1-sentinel',
  'uk:gb35_sentinel_ac_iv': 'ac4-thunderbolt',
  'uk:gb39_universal_carrierqf2': 'universal-carrier',
  'uk:gb40_gun_carrier_churchill': 'churchill-gun-carrier',
  'uk:gb41_challenger': 'challenger-a30',
  'uk:gb44_archer': 'valentine-archer',
  'uk:gb45_achilles_iic': 'm10-gmc',
  'uk:gb50_sherman_iii': 'm4a2-sherman',
  'uk:gb51_excelsior': 'a33-excelsior',
  'uk:gb58_cruiser_mk_iii': 'a13-cruiser',
  'uk:gb59_cruiser_mk_iv': 'a13-cruiser',
  'uk:gb63_tog_ii': 'tog-ii',
  'uk:gb68_matilda_black_prince': 'matilda-ii',
  'uk:gb70_fv4202_105': 'fv4202',
  'uk:gb70_n_fv4202_105': 'fv4202',
  'uk:gb80_charioteer': 'charioteer',
  'uk:gb81_fv4004': 'conway',
  'uk:gb83_fv4005': 'fv4005',
  'uk:gb84_chieftain_mk6': 'chieftain-mk3',
  'uk:gb85_cromwell_berlin': 'cromwell',
  'uk:gb86_centurion_action_x': 'centurion',
  'uk:gb91_super_conqueror': 'conqueror',
  'uk:gb93_caernarvon_ax': 'centurion',
  'uk:gb94_centurion_mk5-1_raac': 'centurion',
  'uk:gb95_ekins_firefly_m4a4': 'm4a4-firefly',
  'usa:a02_m2_lt': 'm2a2-light-tank',
  'usa:a03_m3_stuart': 'm3-stuart',
  'usa:a04_m3_grant': 'm3-lee',
  'usa:a05_m4_sherman': 'm4a1-sherman',
  'usa:a06_m4a3e8_sherman': 'm4a3e8',
  'usa:a07_t20': 't20',
  'usa:a09_t1_hvy': 't1e1',
  'usa:a1005_m4_sherman_storymode': 'm4a1-sherman',
  'usa:a1006_m4a3e8_sherman_newonboarding': 'm4a3e8',
  'usa:a1006_m4a3e8_sherman_storymode': 'm4a3e8',
  'usa:a1006_m4a3e8_sherman_storymode_3_4': 'm4a3e8',
  'usa:a1006_m4a3e8_sherman_storymodehard': 'm4a3e8',
  'usa:a101_m56': 'm56-scorpion',
  'usa:a1034_m24_chaffee_storymode': 'm24-chaffee',
  'usa:a1034_m24_chaffee_storymodestealth': 'm24-chaffee',
  'usa:a1041_m18_hellcat_newonboarding': 'm18-hellcat',
  'usa:a104_m4a3e8a': 'm4a3e8',
  'usa:a106_m48a2_120': 'm48-patton',
  'usa:a10_m6': 'm6a1',
  'usa:a1118_m4_thunderbolt_newonboarding': 'm4a3e8',
  'usa:a111_t25_pilot': 't25',
  'usa:a116_xm551': 'm551-sheridan',
  'usa:a117_t26e5': 'm26-pershing',
  'usa:a118_m4_thunderbolt': 'm4a3e8',
  'usa:a11_t29': 't29',
  'usa:a120_m48a5': 'm48-patton',
  'usa:a121_m26_cologne': 'm26-pershing',
  'usa:a126_pzvi_tiger_ii_capt': 'tiger-ii',
  'usa:a130_super_hellcat': 'm18-super-hellcat',
  'usa:a134_m24e2_superchaffee': 'm24-chaffee',
  'usa:a13_t34_hvy': 't34-heavy',
  'usa:a152_m_project': 'm47-patton',
  'usa:a160_m24_594': 'm24-chaffee',
  'usa:a16_m7_priest': 'm7-priest',
  'usa:a172_m4a3e8_sherman_bpxiv': 'm4a3-76',
  'usa:a173_sherman_crab': 'm4-sherman',
  'usa:a174_t57_58_rush_ep1': 't58',
  'usa:a176_m103_110': 'm103',
  'usa:a192_m4a4_firefly_cfe_a': 'm4a4-firefly',
  'usa:a21_t14': 't14',
  'usa:a22_m5_stuart': 'm5a1-stuart',
  'usa:a25_m2_med': 'm2-medium',
  'usa:a30_m10_wolverine': 'm10-gmc',
  'usa:a31_m36_slagger': 'm36-jackson',
  'usa:a32_m12': 'm12-gmc',
  'usa:a34_m24_chaffee': 'm24-chaffee',
  'usa:a35_pershing': 'm26-pershing',
  'usa:a36_sherman_jumbo': 'm4a3e2-jumbo',
  'usa:a39_t28': 't95-super-heavy',
  'usa:a40_t95': 't95-super-heavy',
  'usa:a41_m18_hellcat': 'm18-hellcat',
  'usa:a43_m22_locust': 'm22-locust',
  'usa:a44_m4a2e4': 'm4a2-sherman',
  'usa:a45_m6a2e1': 'm6a2e1',
  'usa:a46_t3': 'm3-gmc',
  'usa:a57_m8a1': 'm8a1-gmc',
  'usa:a58_t67': 'm18-hellcat',
  'usa:a62_ram-ii': 'ram-ii',
  'usa:a63_m46_patton': 'm46-patton',
  'usa:a66_m103': 'm103',
  'usa:a67_t57_58': 't58',
  'usa:a76_m3_a3': 'm3a3-stuart',
  'usa:a80_t26_e4_superpershing': 'm26-super-pershing',
  'usa:a81_t95_e2': 't95-medium',
  'usa:a87_m44': 'm44',
  'usa:a88_m53_55': 'm55',
  'usa:a89_t54e1': 't54e1',
  'usa:a92_m60': 'm60',
  'usa:a94_t37': 'm41',
  'usa:a95_t95_e6': 't95e1',
  'usa:a97_m41_bulldog': 'm41',
  'usa:a99_t92_lt': 't92',
  'usa:m24_chaffee_gt': 'm24-chaffee',
  'ussr:r01_is': 'is-2',
  'ussr:r02_su-85': 'su-85',
  'ussr:r03_bt-7': 'bt-7',
  'ussr:r04_t-34': 't-34-1941',
  'ussr:r05_kv': 'kv-1',
  'ussr:r06_t-28': 't-28',
  'ussr:r07_t-34-85': 't-34-85',
  'ussr:r08_bt-2': 'bt-5',
  'ussr:r09_t-26': 't-26',
  'ussr:r1004_t-34_storymode': 't-34-1941',
  'ussr:r1008_t34_85m_newonboarding': 't-34-85',
  'ussr:r105_bt_7a': 'bt-7',
  'ussr:r106_kv85': 'kv-85',
  'ussr:r108_t34_85m': 't-34-85',
  'ussr:r112_t54_45': 't-54',
  'ussr:r115_is-3_auto': 'is-3',
  'ussr:r116_isu122c_berlin': 'isu-122s',
  'ussr:r117_t34_85_rudy': 't-34-85',
  'ussr:r118_t28_f30': 't-28',
  'ussr:r122_t44_100': 't-44-100',
  'ussr:r122_t44_100b': 't-44-100',
  'ussr:r127_t44_100_i': 't-44-100',
  'ussr:r127_t44_100_k': 't-44-100',
  'ussr:r127_t44_100_m': 't-44-100',
  'ussr:r127_t44_100_p': 't-44-100',
  'ussr:r127_t44_100_u': 't-44-100',
  'ussr:r133_kv_122': 'kv-122',
  'ussr:r13_kv-1s': 'kv-1s',
  'ussr:r140_m4_loza': 'm4a2-sherman',
  'ussr:r147_object_701': 'is-4',
  'ussr:r14_su-5': 'su-5-1',
  'ussr:r152_kv2_w': 'kv-2',
  'ussr:r154_t_34e_1943': 't-34-76-1943',
  'ussr:r156_is_2m': 'is-2',
  'ussr:r160_t_50_2': 't-50',
  'ussr:r174_bt-5': 'bt-5',
  'ussr:r175_is_2_screen': 'is-2',
  'ussr:r177_isu_152k_bl10': 'isu-152',
  'ussr:r17_su-100': 'su-100',
  'ussr:r185_t_34_l_11_1941': 't-34-1940',
  'ussr:r186_kv_1_screened': 'kv-1e',
  'ussr:r18_su-152': 'su-152',
  'ussr:r193_m4a2_t_34': 'm4a2-sherman',
  'ussr:r195_t34m_54': 't-34-85',
  'ussr:r197_kv_1s_mz': 'kv-1s',
  'ussr:r19_is-3': 'is-3',
  'ussr:r20_t-44': 't-44',
  'ussr:r22_t-46': 't-26',
  'ussr:r24_su-76': 'su-76m',
  'ussr:r31_valentine_ll': 'valentine',
  'ussr:r32_matilda_ii_ll': 'matilda-ii',
  'ussr:r33_churchill_ll': 'churchill-iii',
  'ussr:r38_kv-220': 'kv-220',
  'ussr:r40_t-54': 't-54',
  'ussr:r41_t-50': 't-50',
  'ussr:r42_t-60': 't-60',
  'ussr:r43_t-70': 't-70',
  'ussr:r44_t80': 't-80-light',
  'ussr:r45_is-7': 'is-7',
  'ussr:r47_isu-152': 'isu-152',
  'ussr:r49_su100y': 'su-100y',
  'ussr:r60_object416': 'object-416',
  'ussr:r61_object252': 'is-6',
  'ussr:r67_m3_ll': 'm3-stuart',
  'ussr:r70_t_50_2': 't-50',
  'ussr:r71_is_2b': 'is-2',
  'ussr:r75_su122_54': 'su-122-54',
  'ussr:r77_kv2': 'kv-2',
  'ussr:r80_kv1': 'kv-1',
  'ussr:r81_is8': 't-10m',
  'ussr:r84_tetrarch_ll': 'tetrarch',
  'ussr:r87_t62a': 't-62',
  'ussr:r90_is_4m': 'is-4',
  'ussr:r97_object_140': 'object-140',
  'ussr:r98_t44_85': 't-44',
  'ussr:r99_t44_122': 't-44-122',
  'ussr:t62a_sport': 't-62',
};

/** Lower-case WoT id -> the nearest real figure, for vehicles without one. */
export const WOT_NEAREST: Record<string, string> = {
  'china:ch03_wz-111': 'is-3', // WZ-111 (china heavy, tier 8): nearest real figure of its class and era
  'china:ch03_wz_111_a': 'is-3', // WZ-111 Alpine Tiger (china heavy, tier 8): nearest real figure of its class and era
  'china:ch04_t34_1': 't-44', // T-34-1, a paper T-34/T-44 blend
  'china:ch05_t34_2': 't-44', // T-34-2 (china medium, tier 8): nearest real figure of its class and era
  'china:ch06_renault_nc31': 'renault-ft', // Renault NC-31 (china light, tier 1): nearest real figure of its class and era
  'china:ch07_vickers_mke_type_bt26': 't-26', // Vickers 6-ton, the T-26's original
  'china:ch11_110': 'is-3', // 110, a paper heavy of the IS-3's layout
  'china:ch12_111_1_2_3': 't-10m', // WZ-111 model 1-4 (china heavy, tier 9): nearest real figure of its class and era
  'china:ch14_t34_3': 't-44', // T-34-3 (china medium, tier 8): nearest real figure of its class and era
  'china:ch15_59_16': 'type-62-light', // 59-16, the Type 62's forerunner
  'china:ch16_wz_131': 'type-62-light', // WZ-131 (china light, tier 7): nearest real figure of its class and era
  'china:ch17_wz131_1_wz132': 'type-62-light', // WZ-132 (china light, tier 8): nearest real figure of its class and era
  'china:ch18_wz-120': 'type-59', // WZ-120, the Type 59's forerunner
  'china:ch19_121': 'type-69-2', // 121, a paper successor of the Type 59
  'china:ch22_113': 'is-7', // 113 (china heavy, tier 10): nearest real figure of its class and era
  'china:ch22_113p': 'is-7', // 113 (china heavy, tier 10): nearest real figure of its class and era
  'china:ch23_112': 'is-3', // 112 (china heavy, tier 8): nearest real figure of its class and era
  'china:ch25_121_mod_1971b': 'type-69-2', // 121B (china medium, tier 10): nearest real figure of its class and era
  'china:ch28_wz_132a': 'type-62-light', // WZ-132A (china light, tier 9): nearest real figure of its class and era
  'china:ch29_type_62c_prot': 'type-62-light', // WZ-132-1 (china light, tier 10): nearest real figure of its class and era
  'china:ch30_t-26g_ft': 't-26', // T-26G FT (china tank destroyer, tier 2): nearest real figure of its class and era
  'china:ch33_60g_ft': 'su-85', // 60G FT (china tank destroyer, tier 5): nearest real figure of its class and era
  'china:ch34_wz131g_ft': 'su-100', // WZ-131G FT (china tank destroyer, tier 6): nearest real figure of its class and era
  'china:ch35_t-34-2g_ft': 'su-100', // T-34-2G FT (china tank destroyer, tier 7): nearest real figure of its class and era
  'china:ch36_wz111_1g_ft': 'isu-152', // WZ-111-1G FT (china tank destroyer, tier 8): nearest real figure of its class and era
  'china:ch37_wz111g_ft': 'su-122-54', // WZ-111G FT (china tank destroyer, tier 9): nearest real figure of its class and era
  'china:ch38_wz113g_ft': 'isu-152', // WZ-113G FT (china tank destroyer, tier 10): nearest real figure of its class and era
  'china:ch39_wz120_1g_ft': 'isu-152', // WZ-120-1G FT (china tank destroyer, tier 8): nearest real figure of its class and era
  'china:ch40_wz120g_ft': 'su-122-54', // WZ-120G FT (china tank destroyer, tier 9): nearest real figure of its class and era
  'china:ch41_wz_111_5a': 'is-7', // WZ-111 model 5A (china heavy, tier 10): nearest real figure of its class and era
  'china:ch41_wz_111_ql': 'is-7', // WZ-111 Qilin (china heavy, tier 10): nearest real figure of its class and era
  'china:ch41_wz_111_test': 'is-7', // WZ-111 TEST (china heavy, tier 10): nearest real figure of its class and era
  'china:ch43_wz_122_2': 'type-59', // 122 TM (china medium, tier 8): nearest real figure of its class and era
  'china:ch44_114_sp2': 'isu-152', // 114 SP2 (china tank destroyer, tier 10): nearest real figure of its class and era
  'china:ch45_wz_114': 't-10m', // WZ-114 (china heavy, tier 9): nearest real figure of its class and era
  'china:ch46_113_140': 'is-3', // WZ-113-II (china heavy, tier 8): nearest real figure of its class and era
  'china:ch47_bz_176': 'is-3', // BZ-176 (china heavy, tier 8): nearest real figure of its class and era
  'china:ch48_bz_75': 'is-7', // BZ-75 (china heavy, tier 10): nearest real figure of its class and era
  'china:ch49_bz_68': 't-10m', // BZ-68 (china heavy, tier 9): nearest real figure of its class and era
  'china:ch50_bz_166': 'is-3', // BZ-166 (china heavy, tier 8): nearest real figure of its class and era
  'china:ch51_bz_58': 'is-2', // BZ-58 (china heavy, tier 7): nearest real figure of its class and era
  'china:ch52_wz_122_6_f3': 'is-7', // 116-F3 (china heavy, tier 10): nearest real figure of its class and era
  'china:ch54_bz_72_1': 'is-7', // BZ-72-1 (china heavy, tier 10): nearest real figure of its class and era
  'china:ch56_bz_74_1': 'is-3', // BZ-74-1 (china heavy, tier 8): nearest real figure of its class and era
  'china:ch57_bzt_70': 'is-7', // BZT-70 (china heavy, tier 10): nearest real figure of its class and era
  'china:ch58_111_vz51': 'is-3', // WZ-111 model 6 (china heavy, tier 8): nearest real figure of its class and era
  'china:ch59_bz58_2': 't-10m', // BZ-58-2 (china heavy, tier 9): nearest real figure of its class and era
  'china:ch60_vickers_typeb': 't-26', // Vickers 6 ton (china light, tier 2): nearest real figure of its class and era
  'china:ch61_dzt_159': 'type-59', // DZT-159 (china medium, tier 9): nearest real figure of its class and era
  'china:ch62_bz_75_m': 'is-7', // Divine Valor (china heavy, tier 10): nearest real figure of its class and era
  'china:ch63_yong_bing': 't-10m', // Yong Bing (china heavy, tier 9): nearest real figure of its class and era
  'china:ch66_121_2_ziqiang': 'type-69-2', // 121, a paper successor of the Type 59
  'china:ch67_bz_79': 'is-7', // BZ-79 (china heavy, tier 11): nearest real figure of its class and era
  'china:ch68_pgz_70': 'type-59', // PGZ-70 (china medium, tier 9): nearest real figure of its class and era
  'china:ch70_ptz_78': 'isu-152', // PTZ-78 (china tank destroyer, tier 11): nearest real figure of its class and era
  'china:ch71_wz_219': 'ztq-15', // WZ-219 (china light, tier 11): nearest real figure of its class and era
  'china:ch72_yongshi': 'is-7', // Yongshi (china heavy, tier 10): nearest real figure of its class and era
  'china:ch74_waffentrager_15': 'waffentrager', // Erlang Shen (china tank destroyer, tier 10): nearest real figure of its class and era
  'czech:cz01_skoda_t40': 't-34-85', // Skoda T 40 (czech medium, tier 6): nearest real figure of its class and era
  'czech:cz02_tvp_t50': 't-54', // Skoda T 50 (czech medium, tier 9): nearest real figure of its class and era
  'czech:cz04_t50_51': 't-55a', // TVP T 50/51 (czech medium, tier 10): nearest real figure of its class and era
  'czech:cz06_kolohousenka': 'renault-ft', // Kolohousenka (czech light, tier 1): nearest real figure of its class and era
  'czech:cz07_tvp_46': 't-54', // TVP VTU Koncept (czech medium, tier 8): nearest real figure of its class and era
  'czech:cz08_t_25': 'pz-iv-h', // Skoda T 25 (czech medium, tier 6): nearest real figure of its class and era
  'czech:cz09_t_24': 'pz-iv-h', // Skoda T 24 (czech medium, tier 5): nearest real figure of its class and era
  'czech:cz11_v_8_h': 'pz-38t', // ST vz. 39 (czech medium, tier 4): nearest real figure of its class and era
  'czech:cz13_t_27': 't-34-85', // Skoda T 27 (czech medium, tier 8): nearest real figure of its class and era
  'czech:cz14_skoda_t-56': 'is-3', // Skoda T 56 (czech heavy, tier 8): nearest real figure of its class and era
  'czech:cz15_skoda_t-45_prem': 'is-2', // Skoda T 45 (czech heavy, tier 7): nearest real figure of its class and era
  'czech:cz16_tnh_t_vz51': 't-10m', // TNH T Vz. 51 (czech heavy, tier 9): nearest real figure of its class and era
  'czech:cz17_vz_55': 't-10m', // Vz. 55 (czech heavy, tier 10): nearest real figure of its class and era
  'czech:cz18_tnh_105_1000': 'is-3', // TNH 105/1000 (czech heavy, tier 8): nearest real figure of its class and era
  'czech:cz19_vz_44_1': 'is-2', // Vz. 44-1 (czech heavy, tier 7): nearest real figure of its class and era
  'czech:cz20_shptk_tvp_100_mm': 'su-100', // ShPTK-TVP 100 (czech tank destroyer, tier 8): nearest real figure of its class and era
  'czech:cz21_vz_60s': 't-10m', // Vz. 60S (czech heavy, tier 10): nearest real figure of its class and era
  'czech:cz22_skoda_t_15a': 'pz-38t', // Skoda T 15A (czech light, tier 4): nearest real figure of its class and era
  'czech:cz23_skoda_t_17': 'pz-38t', // Skoda T 17 (czech light, tier 7): nearest real figure of its class and era
  'czech:cz24_vz_64_blesk': 'pt-76', // Vz. 64 Blesk (czech light, tier 8): nearest real figure of its class and era
  'czech:cz28_lpt_67_selma': 'pt-76', // LPT-67 Selma (czech light, tier 9): nearest real figure of its class and era
  'czech:cz29_pzw_39': 'pz-38t', // Panzerwagen 39 (czech light, tier 3): nearest real figure of its class and era
  'czech:cz30_tbt': 't-10m', // TBT (czech heavy, tier 9): nearest real figure of its class and era
  'czech:cz32_vz_58_koncept': 't-10m', // Vz. 58 Medved (czech heavy, tier 9): nearest real figure of its class and era
  'czech:cz33_vz_68_squall': 'pt-76', // Vz. 68 Squall (czech light, tier 8): nearest real figure of its class and era
  'czech:cz34_vz_71_tesak': 'pt-76', // Vz. 71 Tesak (czech light, tier 10): nearest real figure of its class and era
  'czech:cz35_t56_g': 't-10m', // TT-130M (czech heavy, tier 9): nearest real figure of its class and era
  'czech:cz36_jezevec': 't-54', // Jezevec (czech medium, tier 8): nearest real figure of its class and era
  'czech:cz37_sdt_58_vlkodav': 't-54', // SDT-58 Vlkodav (czech medium, tier 9): nearest real figure of its class and era
  'czech:cz38_szdv_vz50': 'su-100', // SZDV Vz. 50 (czech tank destroyer, tier 8): nearest real figure of its class and era
  'czech:cz39_stmp_vz_62_jasan': 't-54', // Vz. 62 Jasan (czech medium, tier 9): nearest real figure of its class and era
  'czech:cz40_dbv_152': 'isu-152', // DBV-152 (czech tank destroyer, tier 10): nearest real figure of its class and era
  'czech:cz43_ogar': 't-54', // ZTS Vz.63-1 Ogar (czech medium, tier 9): nearest real figure of its class and era
  'czech:cz46_vz_63p': 'is-7', // Vz. 63P (czech heavy, tier 11): nearest real figure of its class and era
  'france:f02_d1': 'renault-d2', // D1, the D2's forerunner
  'france:f05_bdr_g1b': 'b1-bis', // BDR G1 B (france heavy, tier 5): nearest real figure of its class and era
  'france:f07_amx_m4_1945': 'amx-50', // AMX M4 mle. 45, the AMX 50's forerunner
  'france:f1035_amx_ac_mle1946_bootcamp': 'arl-44', // AMX AC mle. 46, a casemate on an ARL 44 type hull
  'france:f107_hotchkiss_ebr': 'panhard-ebr', // Hotchkiss EBR (france light, tier 7): nearest real figure of its class and era
  'france:f110_lynx_6x6': 'aml-90', // Panhard AML Lynx 6x6 (france light, tier 8): nearest real figure of its class and era
  'france:f111_am39_gendron_somua': 'amr-35-zt3', // AM 39 Gendron-Somua (france light, tier 2): nearest real figure of its class and era
  'france:f114_projet_4_1': 'amx-30', // Char Futur 4 (france medium, tier 9): nearest real figure of its class and era
  'france:f115_lorraine_50t': 'amx-50-120', // Lorraine 50 t (france heavy, tier 9): nearest real figure of its class and era
  'france:f116_bat_chatillon_bourrasque': 'lorraine-40t', // Bat.-Chatillon Bourrasque (france medium, tier 8): nearest real figure of its class and era
  'france:f118_char_mle_75': 'amx-13', // Char Mle. 75 (france light, tier 9): nearest real figure of its class and era
  'france:f119_char_murat': 'amx-30', // Char Murat (france medium, tier 9): nearest real figure of its class and era
  'france:f11_renault_g1r': 'somua-s35', // Renault G1 (france medium, tier 5): nearest real figure of its class and era
  'france:f120_projet_louis': 'amx-13', // Projet Louis (france light, tier 9): nearest real figure of its class and era
  'france:f122_vcs_6x6_ts90': 'aml-90', // VCS 6x6 TS 90 (france light, tier 9): nearest real figure of its class and era
  'france:f123_erac_105_proto': 'aml-90', // ERAC 105 Proto (france light, tier 9): nearest real figure of its class and era
  'france:f128_sfac_105': 'amx-13', // SFAC 105 (france tank destroyer, tier 8): nearest real figure of its class and era
  'france:f130_sentinelle': 'amx-50-120', // Sentinelle (france heavy, tier 9): nearest real figure of its class and era
  'france:f131_brennos': 'amx-50', // Brennos (france heavy, tier 8): nearest real figure of its class and era
  'france:f132_vercingetorix': 'amx-30', // Vercingetorix (france medium, tier 9): nearest real figure of its class and era
  'france:f134_lorraine_120_alby': 'amx-50', // Lorraine 120 Alby (france tank destroyer, tier 8): nearest real figure of its class and era
  'france:f135_as_xx_40_t': 'amx-32', // AS-XX 40 t (france medium, tier 11): nearest real figure of its class and era
  'france:f136_amx_67_imbattable': 'amx-50-120', // AMX 67 Imbattable (france heavy, tier 11): nearest real figure of its class and era
  'france:f137_leox': 'amx-30', // Leox (france medium, tier 9): nearest real figure of its class and era
  'france:f139_terrifiant': 'amx-50-120', // Terrifiant (france heavy, tier 9): nearest real figure of its class and era
  'france:f13_amx38': 'renault-r35', // AMX 38 (france light, tier 3): nearest real figure of its class and era
  'france:f140_fantome': 'amx-30', // Fantome (france medium, tier 9): nearest real figure of its class and era
  'france:f141_durendal': 'amx-30', // Durendal (france medium, tier 10): nearest real figure of its class and era
  'france:f143_fauteur': 'amx-50-120', // Fauteur (france heavy, tier 11): nearest real figure of its class and era
  'france:f147_amx29_belier': 'amx-30', // AMX 29 Belier (france medium, tier 10): nearest real figure of its class and era
  'france:f14_amx40': 'renault-r35', // the 1940 AMX 40 light tank, not the 1980s tank
  'france:f15_amx_12t': 'amx-13', // AMX 12 t, the AMX 13's forerunner
  'france:f18_bat_chatillon25t': 'lorraine-40t', // Bat.-Chatillon 25 t, an oscillating-turret medium like the Lorraine 40 t
  'france:f21_lorraine39_l_am': 'renault-ft', // Lorraine 39L AM (france SPG, tier 3): nearest real figure of its class and era
  'france:f33_s_35ca': 'sau-40', // S35 CA (france tank destroyer, tier 5): nearest real figure of its class and era
  'france:f34_arl_v39': 'sau-40', // ARL V39 (france tank destroyer, tier 6): nearest real figure of its class and era
  'france:f35_amx_ac_mle1946': 'arl-44', // AMX AC mle. 46, a casemate on an ARL 44 type hull
  'france:f36_amx_ac_mle1948': 'amx-50', // AMX AC mle. 48 (france tank destroyer, tier 8): nearest real figure of its class and era
  'france:f38_bat_chatillon155_58': 'amx-30-auf1', // Bat.-Chatillon 155 58 (france SPG, tier 10): nearest real figure of its class and era
  'france:f39_amr_p103': 'amr-35-zt3', // AMR P.103 (france light, tier 2): nearest real figure of its class and era
  'france:f52_renaultue57': 'amr-35-zt3', // Renault UE 57 (france tank destroyer, tier 3): nearest real figure of its class and era
  'france:f65_fcm_50t': 'amx-50', // FCM 50 t (france heavy, tier 8): nearest real figure of its class and era
  'france:f66_amx_ob_am105': 'amx-13', // AMX 105 AM mle. 47 (france SPG, tier 4): nearest real figure of its class and era
  'france:f67_bat_chatillon155_55': 'amx-30-auf1', // Bat.-Chatillon 155 55 (france SPG, tier 9): nearest real figure of its class and era
  'france:f68_amx_chasseur_de_char_46': 'lorraine-40t', // AMX Chasseur de chars (france medium, tier 8): nearest real figure of its class and era
  'france:f70_sarl42': 'somua-s35', // SARL 42 (france medium, tier 4): nearest real figure of its class and era
  'france:f74_amx_m4_1949': 'amx-50', // AMX M4 mle. 49 (france heavy, tier 8): nearest real figure of its class and era
  'france:f75_char_de_25t': 'lorraine-40t', // Bat.-Chatillon 25 t AP (france medium, tier 9): nearest real figure of its class and era
  'france:f81_char_de_65t': 'amx-50', // AMX 65 t (france heavy, tier 8): nearest real figure of its class and era
  'france:f82_amx_m4_mle1949_ter': 'amx-50', // AMX M4 mle. 54 (france heavy, tier 10): nearest real figure of its class and era
  'france:f83_amx_m4_mle1949_bis': 'amx-50', // AMX M4 mle. 51 (france heavy, tier 9): nearest real figure of its class and era
  'france:f87_batignolles-chatillon_12t': 'amx-13', // Bat.-Chatillon 12 t (france light, tier 8): nearest real figure of its class and era
  'france:f89_canon_dassaut_de_105': 'amx-50', // AMX Canon d'assaut 105 (france tank destroyer, tier 8): nearest real figure of its class and era
  'france:f97_elc_even_90': 'elc-bis', // ELC EVEN 90 (france light, tier 8): nearest real figure of its class and era
  'germany:g00_k_bomber__hw_21_ai': 'pz-ii', // Fireball 21 (germany light, tier 1): nearest real figure of its class and era
  'germany:g100_gtraktor_krupp': 'neubaufahrzeug', // Grosstraktor, the Neubaufahrzeug's forerunner
  'germany:g1023_grille_storymodestealth': 'wespe', // Grille (germany SPG, tier 5): nearest real figure of its class and era
  'germany:g1027_vk3001p_newonboarding': 'tiger-p', // VK 30.01 (P), the Tiger (P)'s forerunner
  'germany:g109_steyr_wt': 'waffentrager', // Krupp-Steyr Waffentrager (germany tank destroyer, tier 7): nearest real figure of its class and era
  'germany:g113_sp_i_c': 'ru-251', // Spahpanzer SP I C (germany light, tier 7): nearest real figure of its class and era
  'germany:g114_rheinmetall_skorpian': 'kanonenjagdpanzer', // Rheinmetall Skorpion G (germany tank destroyer, tier 8): nearest real figure of its class and era
  'germany:g114_skorpian': 'kanonenjagdpanzer', // Rheinmetall Skorpion (germany tank destroyer, tier 8): nearest real figure of its class and era
  'germany:g115_typ_205_4_jun': 'maus', // VK 100.01 (P) Ausf. B (germany heavy, tier 8): nearest real figure of its class and era
  'germany:g115_typ_205b': 'maus', // VK 100.01 (P), the Maus's forerunner
  'germany:g118_vk4503': 'tiger-ii', // VK 45.03 (germany heavy, tier 7): nearest real figure of its class and era
  'germany:g119_panzer58': 'panther-ii', // Panzer 58 (germany medium, tier 8): nearest real figure of its class and era
  'germany:g119_pz58_mutz': 'panther-ii', // Panzer 58 Mutz (germany medium, tier 8): nearest real figure of its class and era
  'germany:g11_bison_i': 'sturmpanzer-ii', // Bison, a 15 cm gun carrier like the Sturmpanzer II
  'germany:g121_grille_15_l63': 'waffentrager', // Grille 15 (germany tank destroyer, tier 10): nearest real figure of its class and era
  'germany:g122_vk6501h': 'tiger-i', // VK 65.01 (H) (germany heavy, tier 5): nearest real figure of its class and era
  'germany:g124_pz_kpfw_38_k': 'pz-38t', // Pz.Kpfw. 38 (K) (germany medium, tier 5): nearest real figure of its class and era
  'germany:g125_spz_57_rh': 'ru-251', // Rheinmetall Panzerwagen (germany light, tier 10): nearest real figure of its class and era
  'germany:g126_hwk_12': 'ru-251', // HWK 12 (germany light, tier 8): nearest real figure of its class and era
  'germany:g12_ltraktor': 'pz-ii', // Leichttraktor (germany light, tier 1): nearest real figure of its class and era
  'germany:g134_pzkpfw_vii': 'tiger-ii', // Pz.Kpfw. VII (germany heavy, tier 10): nearest real figure of its class and era
  'germany:g138_vk168_02': 'maus', // VK 168.01 (P) (germany heavy, tier 8): nearest real figure of its class and era
  'germany:g139_mka': 'pz-ii', // MKA (germany light, tier 2): nearest real figure of its class and era
  'germany:g13_vk3001h': 'pz-iv-h', // VK 30.01 (H), a 1941 medium prototype
  'germany:g140_hwk_30': 'ru-251', // HWK 30 (germany light, tier 8): nearest real figure of its class and era
  'germany:g141_vk7501k': 'maus', // VK 75.01 (K) (germany heavy, tier 8): nearest real figure of its class and era
  'germany:g143_e75_ts': 'tiger-ii', // E 75 TS (germany heavy, tier 8): nearest real figure of its class and era
  'germany:g144_kpz_50t': 'panther-ii', // Kampfpanzer 50 t (germany medium, tier 9): nearest real figure of its class and era
  'germany:g147_kunze_panzer': 'panther-ii', // Kunze Panzer (germany medium, tier 9): nearest real figure of its class and era
  'germany:g154_kpz_07_rh': 'panther-ii', // Kampfpanzer 07 RH (germany medium, tier 8): nearest real figure of its class and era
  'germany:g158_vk2801_105_spxxi': 'ru-251', // VK 28.01 mit 10,5 cm L/28 (germany light, tier 6): nearest real figure of its class and era
  'germany:g159_kpz_3_project_07_hk': 'kanonenjagdpanzer', // KPz 3 Projekt 07 HK (germany tank destroyer, tier 9): nearest real figure of its class and era
  'germany:g15_vk3601h': 'tiger-i', // VK 36.01 (H), the Tiger I's forerunner
  'germany:g161_pz_kpfw_m15_38_t': 'pz-38t', // Pz.Kpfw. M 15 (germany light, tier 3): nearest real figure of its class and era
  'germany:g162_project_kpz_07p_e': 'maus', // Kampfpanzer 07 P(E) (germany heavy, tier 10): nearest real figure of its class and era
  'germany:g164_kpz_pr_68_p': 'panther-ii', // Mittlerer Kpz. Pr. 68 (P) (germany medium, tier 8): nearest real figure of its class and era
  'germany:g165_erich_konzept_i': 'panther-ii', // Kpz. Erich Konzept I (germany medium, tier 9): nearest real figure of its class and era
  'germany:g166_lkpz_70_k': 'ru-251', // Leichter Kpz. 70 (K) (germany light, tier 8): nearest real figure of its class and era
  'germany:g167_tiger_maus_120t': 'maus', // Tiger-Maus (germany heavy, tier 9): nearest real figure of its class and era
  'germany:g168_kjpz_t_iii': 'kanonenjagdpanzer', // KJPZ TIII Jager (germany tank destroyer, tier 9): nearest real figure of its class and era
  'germany:g171_e77': 'tiger-ii', // E 77 (germany heavy, tier 9): nearest real figure of its class and era
  'germany:g174_kpz3_gst_turm': 'kanonenjagdpanzer', // Kpz. 3 GST Turm (germany tank destroyer, tier 8): nearest real figure of its class and era
  'germany:g175_rheinmetall_begleitwagen': 'neubaufahrzeug', // Rheinmetall Begleitwagen (germany medium, tier 3): nearest real figure of its class and era
  'germany:g176_jagdpanzer_e90': 'jagdtiger', // Jagdpanzer E 90 (germany tank destroyer, tier 9): nearest real figure of its class and era
  'germany:g177_e65_zwilling': 'tiger-ii', // E 65 Zwilling (germany heavy, tier 8): nearest real figure of its class and era
  'germany:g178_kanjpz_2': 'kanonenjagdpanzer', // Kanonenjagdpanzer 2 (germany tank destroyer, tier 8): nearest real figure of its class and era
  'germany:g183_fossa_vm_68': 'luchs', // Fossa VM 68 (germany medium, tier 10): nearest real figure of its class and era
  'germany:g183_radkampfwagen': 'luchs', // a wheeled German scout of its size
  'germany:g184_windhund': 'luchs', // Windhund (germany tank destroyer, tier 8): nearest real figure of its class and era
  'germany:g185_leopard_120_verbessert': 'leopard-1', // Leopard 120 Verbessert (germany medium, tier 11): nearest real figure of its class and era
  'germany:g186_schwertwal': 'maus', // Schwertwal (germany heavy, tier 10): nearest real figure of its class and era
  'germany:g187_taschenratte': 'maus', // Taschenratte (germany heavy, tier 11): nearest real figure of its class and era
  'germany:g188_lekpz_borkenkafer': 'ru-251', // leKpz Borkenkafer (germany light, tier 11): nearest real figure of its class and era
  'germany:g189_hirschkafer': 'jagdtiger', // Hirschkafer (germany tank destroyer, tier 11): nearest real figure of its class and era
  'germany:g193_pz_kpfw_55': 'tiger-ii', // Pz.Kpfw. 55 (germany heavy, tier 8): nearest real figure of its class and era
  'germany:g195_hwk_40': 'tiger-ii', // HWK 40 (germany heavy, tier 9): nearest real figure of its class and era
  'germany:g196_versuchspanzer_57': 'tiger-ii', // Versuchspanzer 57 (germany heavy, tier 9): nearest real figure of its class and era
  'germany:g197_pz_kpfw_neu': 'maus', // Pz.Kpfw. Neu (germany heavy, tier 11): nearest real figure of its class and era
  'germany:g198_kampfpanzer_67': 'maus', // Kampfpanzer 67 (germany heavy, tier 10): nearest real figure of its class and era
  'germany:g200_chi_go': 'panther', // Chi-Go (germany medium, tier 7): nearest real figure of its class and era
  'germany:g20_marder_ii': 'marder-iii', // Marder II, the Marder III's sibling
  'germany:g23_grille': 'wespe', // Grille (germany SPG, tier 5): nearest real figure of its class and era
  'germany:g24_vk3002db': 'panther', // VK 30.02 (D), the Daimler rival of the Panther
  'germany:g26_vk1602': 'pz-ii', // VK 16.02 Leopard, a Pz.Kpfw. II Luchs successor
  'germany:g27_vk3001p': 'tiger-p', // VK 30.01 (P), the Tiger (P)'s forerunner
  'germany:g45_g_tiger': 'hummel', // G.W. Tiger (germany SPG, tier 9): nearest real figure of its class and era
  'germany:g46_t-25': 'pz-iv-h', // Pz.Kpfw. T 25 (germany medium, tier 5): nearest real figure of its class and era
  'germany:g48_e-25': 'hetzer', // E 25 (germany tank destroyer, tier 7): nearest real figure of its class and era
  'germany:g49_g_panther': 'hummel', // G.W. Panther (germany SPG, tier 7): nearest real figure of its class and era
  'germany:g50_t-15': 'pz-38t', // Pz.Kpfw. T 15 (germany light, tier 3): nearest real figure of its class and era
  'germany:g51_lowe': 'tiger-ii', // Lowe (germany heavy, tier 8): nearest real figure of its class and era
  'germany:g52_pz38_na': 'pz-38t', // Pz.Kpfw. 38 (t) n.A., a 38 (t) successor
  'germany:g53_pzi': 'pz-ii', // Pz.Kpfw. I, the Pz.Kpfw. II's forerunner
  'germany:g54_e-50': 'panther-ii', // E 50, a paper Panther II successor
  'germany:g55_e-75': 'tiger-ii', // E 75, a paper Tiger II successor
  'germany:g56_e-100': 'maus', // E 100, a super-heavy of the Maus's size
  'germany:g58_vk4502p': 'tiger-ii-p', // VK 45.02 (P) Ausf. B (germany heavy, tier 9): nearest real figure of its class and era
  'germany:g58_vk4502p7': 'tiger-ii-p', // VK 45.02 (P) Ausf. B7 (germany heavy, tier 7): nearest real figure of its class and era
  'germany:g61_g_e': 'hummel', // G.W. E 100 (germany SPG, tier 10): nearest real figure of its class and era
  'germany:g63_pzi_ausf_c': 'pz-ii', // Pz.Kpfw. I Ausf. C (germany light, tier 3): nearest real figure of its class and era
  'germany:g66_vk2801': 'ru-251', // VK 28.01 (germany light, tier 6): nearest real figure of its class and era
  'germany:g67_vk4502a': 'tiger-ii-p', // VK 45.02 (P) Ausf. A, a paper Tiger (P) successor
  'germany:g71_jagdpantherii': 'jagdpanther', // Jagdpanther II (germany tank destroyer, tier 8): nearest real figure of its class and era
  'germany:g72_jagdpz_e100': 'jagdtiger', // Jagdpanzer E 100, a paper super-heavy casemate
  'germany:g73_e50_ausf_m': 'panther-ii', // E 50 Ausf. M (germany medium, tier 10): nearest real figure of its class and era
  'germany:g76_pz_sfl_ivc': 'nashorn', // Pz.Sfl. IVc, an open 8.8 cm gun carrier
  'germany:g86_vk2001db': 'pz-iii-m', // VK 20.01 (D) (germany medium, tier 4): nearest real figure of its class and era
  'germany:g87_vk3002db_v1': 'panther', // VK 30.01 (D) (germany medium, tier 6): nearest real figure of its class and era
  'germany:g88_indien_panzer': 'panther-ii', // Indien-Panzer (germany medium, tier 8): nearest real figure of its class and era
  'germany:g90_dw_ii': 'tiger-i', // Durchbruchswagen 2, the Tiger I's forerunner
  'germany:g92_vk7201': 'maus', // VK 72.01 (K) (germany heavy, tier 10): nearest real figure of its class and era
  'germany:g93_gw_mk_vie': 'wespe', // G.Pz. Mk. VI (e) (germany SPG, tier 2): nearest real figure of its class and era
  'germany:g94_gw_tiger_p': 'hummel', // G.W. Tiger (P) (germany SPG, tier 8): nearest real figure of its class and era
  'germany:g95_pz_sfl_ivb': 'wespe', // Pz.Sfl. IVb (germany SPG, tier 4): nearest real figure of its class and era
  'germany:g97_waffentrager_iv': 'waffentrager', // Waffentrager auf Pz. IV (germany tank destroyer, tier 9): nearest real figure of its class and era
  'germany:g98_waffentrager_e100': 'waffentrager', // Waffentrager auf E 100 (germany tank destroyer, tier 10): nearest real figure of its class and era
  'germany:g98_wt_auf_e_100_phonix': 'waffentrager', // WT auf E 100 Phonix (germany tank destroyer, tier 10): nearest real figure of its class and era
  'germany:g99_rhb_waffentrager': 'waffentrager', // Rhm.-Borsig Waffentrager (germany tank destroyer, tier 8): nearest real figure of its class and era
  'italy:it08_progetto_m40_mod_65': 'leopard-1', // Progetto M40 mod. 65 (italy medium, tier 10): nearest real figure of its class and era
  'italy:it09_p43_ter': 'p-40', // P.43 ter (italy medium, tier 7): nearest real figure of its class and era
  'italy:it10_p43_bis': 'p-40', // P.43 bis (italy medium, tier 6): nearest real figure of its class and era
  'italy:it11_p43': 'p-40', // P.43, a paper P26/40 successor
  'italy:it12_prototipo_standard_b': 'leopard-1', // Prototipo Standard B, of the Standard-Panzer programme that gave the Leopard 1
  'italy:it13_progetto_m35_mod_46': 'leopard-1', // Progetto M35 mod. 46 (italy medium, tier 8): nearest real figure of its class and era
  'italy:it14_p44_pantera': 'p-40', // P.44 Pantera (italy medium, tier 8): nearest real figure of its class and era
  'italy:it15_rinoceronte': 'leopard-1', // Rinoceronte (italy heavy, tier 10): nearest real figure of its class and era
  'italy:it16_carro_d_assalto_p88': 'p-40', // Carro d'assalto P.88 (italy heavy, tier 7): nearest real figure of its class and era
  'italy:it17_progetto_cc55_mod_54': 'p-40', // Progetto CC55 mod. 54 (italy heavy, tier 8): nearest real figure of its class and era
  'italy:it18_progetto_c45_mod_71': 'p-40', // Bisonte C45 (italy heavy, tier 8): nearest real figure of its class and era
  'italy:it19_progetto_c50_mod_66': 'leopard-1', // Progetto C50 mod. 66 (italy heavy, tier 9): nearest real figure of its class and era
  'italy:it20_carro_combattimento_45t': 'leopard-1', // Carro da Combattimento 45 t (italy medium, tier 10): nearest real figure of its class and era
  'italy:it21_lion': 'leopard-1', // Lion (italy medium, tier 10): nearest real figure of its class and era
  'italy:it23_cc_3': 'kanonenjagdpanzer', // Controcarro 3 Minotauro (italy tank destroyer, tier 10): nearest real figure of its class and era
  'italy:it24_controcarro_1_mk2': 'kanonenjagdpanzer', // Controcarro 1 Mk. 2 (italy tank destroyer, tier 9): nearest real figure of its class and era
  'italy:it26_cc_56': 'semovente-m43', // SMV CC-56 (italy tank destroyer, tier 7): nearest real figure of its class and era
  'italy:it30_cc_mod_64_prem': 'kanonenjagdpanzer', // SMV CC-64 Vipera (italy tank destroyer, tier 8): nearest real figure of its class and era
  'italy:it31_cc_67_b': 'kanonenjagdpanzer', // SMV CC-67 (italy tank destroyer, tier 8): nearest real figure of its class and era
  'italy:it33_prototipo_6': 'leopard-1', // Prototipo 6 (italy medium, tier 8): nearest real figure of its class and era
  'italy:it34_toro': 'leopard-1', // Toro (italy heavy, tier 9): nearest real figure of its class and era
  'italy:it35_felice': 'leopard-1', // Felice (italy medium, tier 9): nearest real figure of its class and era
  'italy:it36_progetto_c45_mod_71_m': 'p-40', // Stone Sentinel (italy heavy, tier 8): nearest real figure of its class and era
  'italy:it37_serpente': 'leopard-1', // Serpente (italy medium, tier 9): nearest real figure of its class and era
  'italy:it38_donnola': 'amx-13', // Donnola (italy light, tier 9): nearest real figure of its class and era
  'italy:it39_coccodrillo': 'leopard-1', // Coccodrillo (italy medium, tier 10): nearest real figure of its class and era
  'italy:it40_predatore': 'leopard-1', // Predatore (italy medium, tier 9): nearest real figure of its class and era
  'italy:it41_cerbero': 'kanonenjagdpanzer', // Cerbero (italy tank destroyer, tier 9): nearest real figure of its class and era
  'italy:it43_cav_mod_71': 'leopard-1', // CAV mod. 71 (italy medium, tier 11): nearest real figure of its class and era
  'japan:j01_nc27': 'renault-ft', // Renault Otsu, a Renault NC
  'japan:j02_te_ke': 'type-94-tk', // Type 97 Te-Ke (japan light, tier 2): nearest real figure of its class and era
  'japan:j06_ke_ho': 'type-98-ke-ni', // Type 5 Ke-Ho (japan light, tier 4): nearest real figure of its class and era
  'japan:j13_sta_1': 'type-61', // STA-1, the Type 61's prototype
  'japan:j15_chi_ni': 'type-97-chi-ha', // Chi-Ni (japan medium, tier 2): nearest real figure of its class and era
  'japan:j16_st_b1': 'type-74', // STB-1, the Type 74's prototype
  'japan:j18_sta_2_3': 'type-61', // STA-2 (japan medium, tier 8): nearest real figure of its class and era
  'japan:j20_type_2605': 'maus', // Type 5 Heavy (japan heavy, tier 10): nearest real figure of its class and era
  'japan:j21_type_91': 'ro-go', // Type 91 Heavy, the Ro-Go's successor
  'japan:j22_type_95': 'ro-go', // Type 95 Heavy (japan heavy, tier 4): nearest real figure of its class and era
  'japan:j23_mi_to': 'type-5-chi-ri', // O-I Experimental (japan heavy, tier 5): nearest real figure of its class and era
  'japan:j24_mi_to_130_tons': 'type-5-chi-ri', // O-I (japan heavy, tier 6): nearest real figure of its class and era
  'japan:j25_type_4': 'maus', // Type 4 Heavy (japan heavy, tier 9): nearest real figure of its class and era
  'japan:j27_o_i_120': 'maus', // O-Ho (japan heavy, tier 8): nearest real figure of its class and era
  'japan:j28_o_i_100': 'type-5-chi-ri', // O-Ni (japan heavy, tier 7): nearest real figure of its class and era
  'japan:j29_nameless': 'maus', // Nameless (japan heavy, tier 8): nearest real figure of its class and era
  'japan:j30_edelweiss': 'type-61', // Edelweiss (japan medium, tier 8): nearest real figure of its class and era
  'japan:j31_type_5_kari': 'ho-ri-prototype', // Type 5 Ka-Ri (japan tank destroyer, tier 8): nearest real figure of its class and era
  'japan:j33_ho_ri_2': 'ho-ri-prototype', // Ho-Ri 2 (japan tank destroyer, tier 8): nearest real figure of its class and era
  'japan:j34_ho_ri_1': 'ho-ri-prototype', // Ho-Ri 1 (japan tank destroyer, tier 9): nearest real figure of its class and era
  'japan:j36_type_63_ht': 'type-61', // Type 63 (japan heavy, tier 8): nearest real figure of its class and era
  'japan:j38_type_95_ji_ro': 'ho-ni-iii', // Type 95 Ji-Ro (japan tank destroyer, tier 6): nearest real figure of its class and era
  'japan:j39_type_57': 'type-61', // Type 57 (japan heavy, tier 8): nearest real figure of its class and era
  'japan:j40_type_71': 'type-61', // Type 71 (japan heavy, tier 10): nearest real figure of its class and era
  'japan:j41_type_68': 'type-61', // Type 68 (japan heavy, tier 9): nearest real figure of its class and era
  'japan:j42_chi_se': 'maus', // Chi-Se (japan heavy, tier 8): nearest real figure of its class and era
  'japan:j43_type_4_ju-to': 'type-5-chi-ri', // Type 4 Ju-To (japan heavy, tier 7): nearest real figure of its class and era
  'japan:j44_type_3_ju_nu': 'type-5-chi-ri', // Type 3 Ju-Nu (japan heavy, tier 6): nearest real figure of its class and era
  'japan:j45_mitsu_108': 'type-5-chi-ri', // Mitsu 108 (japan heavy, tier 5): nearest real figure of its class and era
  'japan:j48_saryuda': 'ho-ri-production', // Saryuda (japan tank destroyer, tier 9): nearest real figure of its class and era
  'japan:j49_kame': 'type-61', // Kame (japan medium, tier 9): nearest real figure of its class and era
  'japan:j50_type_1_ho_ni_ii': 'ho-ni-i', // Type 1 Ho-Ni II (japan tank destroyer, tier 4): nearest real figure of its class and era
  'japan:j51_ashigaru': 'ho-ri-production', // Ashigaru (japan tank destroyer, tier 10): nearest real figure of its class and era
  'japan:j52_stk_2': 'maus', // STK-2 (japan heavy, tier 11): nearest real figure of its class and era
  'japan:j53_ho_ri_shugo': 'ho-ri-production', // Ho-Ri Shugo (japan tank destroyer, tier 11): nearest real figure of its class and era
  'poland:pl01_tks_20mm': 'type-94-tk', // a tankette of the TKS's size
  'poland:pl05_50tp_tyszkiewicza': 't-10m', // 50TP Tyszkiewicza (poland heavy, tier 9): nearest real figure of its class and era
  'poland:pl06_10tp': 'bt-7', // 10TP, a Christie tank like the BT
  'poland:pl07_14tp': 'bt-7', // 14TP (poland light, tier 4): nearest real figure of its class and era
  'poland:pl08_50tp_prototyp': 'is-3', // 50TP prototyp (poland heavy, tier 8): nearest real figure of its class and era
  'poland:pl08_50tp_prototyp_resilient': 'is-3', // 50TP Resilient (poland heavy, tier 8): nearest real figure of its class and era
  'poland:pl10_40tp_habicha': 't-34-85', // 40TP Habicha (poland medium, tier 6): nearest real figure of its class and era
  'poland:pl11_45tp_habicha': 'is-2', // 45TP Habicha (poland heavy, tier 7): nearest real figure of its class and era
  'poland:pl12_25tp_ksust_ii': 't-28', // 25TP KSUST II (poland medium, tier 5): nearest real figure of its class and era
  'poland:pl13_53tp_markowskiego': 'is-3', // 53TP Markowskiego (poland heavy, tier 8): nearest real figure of its class and era
  'poland:pl14_4tp': 'pz-ii', // 4TP (poland light, tier 1): nearest real figure of its class and era
  'poland:pl15_60tp_lewandowskiego': 'is-7', // 60TP Lewandowskiego (poland heavy, tier 10): nearest real figure of its class and era
  'poland:pl17_ds_pzlnz': 't-28', // DS PZInz (poland medium, tier 5): nearest real figure of its class and era
  'poland:pl18_bugi': 't-34-85', // B.U.G.I. (poland medium, tier 6): nearest real figure of its class and era
  'poland:pl19_cs_52_lis': 't-54', // CS-52 LIS (poland medium, tier 8): nearest real figure of its class and era
  'poland:pl20_cs_44': 't-44', // CS-44 (poland medium, tier 7): nearest real figure of its class and era
  'poland:pl21_cs_63': 't-62', // CS-63 (poland medium, tier 10): nearest real figure of its class and era
  'poland:pl22_cs_59': 't-55a', // CS-59 (poland medium, tier 9): nearest real figure of its class and era
  'poland:pl23_cs_53': 't-54', // CS-53 (poland medium, tier 8): nearest real figure of its class and era
  'poland:pl24_56tp': 'is-3', // 56TP (poland heavy, tier 8): nearest real figure of its class and era
  'poland:pl25_cs_52_c': 't-54', // CS-52 C (poland medium, tier 8): nearest real figure of its class and era
  'poland:pl26_czolg_p_wz_46': 't-10m', // CC-46 Pancernik (poland heavy, tier 9): nearest real figure of its class and era
  'poland:pl27_sdp_wz_66t': 'su-122-54', // SDP wz 66 Grom (poland tank destroyer, tier 8): nearest real figure of its class and era
  'poland:pl28_sdp_wz_60': 'su-122-54', // SDP 60 Gonkiewicza (poland tank destroyer, tier 9): nearest real figure of its class and era
  'poland:pl29_nc_wz_70t': 'isu-152', // NC 70 Blyskawica (poland tank destroyer, tier 10): nearest real figure of its class and era
  'poland:pl30_sdp_wz58t': 'su-122-54', // SDP 58 Kilana (poland tank destroyer, tier 8): nearest real figure of its class and era
  'poland:pl31_sdp_wz_57d': 'su-100', // SDP 57 Gowika (poland tank destroyer, tier 7): nearest real figure of its class and era
  'poland:pl32_sdp_wz_44': 'su-100', // SDP 44 Burza (poland tank destroyer, tier 6): nearest real figure of its class and era
  'poland:pl33_sdp_wz_40': 'su-100', // SDP 40 Zadymka (poland tank destroyer, tier 5): nearest real figure of its class and era
  'poland:pl34_cs53_56_woitek': 't-54', // CS-53/56 Wojtek (poland medium, tier 8): nearest real figure of its class and era
  'poland:pl36_wz_64gc_bzyg': 'is-7', // Wz. 64GC Bzyg (poland heavy, tier 10): nearest real figure of its class and era
  'poland:pl37_cs_67_szakal': 't-62', // CS-67 Szakal (poland medium, tier 11): nearest real figure of its class and era
  'poland:pl38_63tp_rycerski': 't-10m', // 63TP Rycerski (poland heavy, tier 9): nearest real figure of its class and era
  'poland:pl39_husarz': 'su-122-54', // Husarz (poland tank destroyer, tier 8): nearest real figure of its class and era
  'poland:pl40_krazownik': 'is-3', // Krazownik (poland heavy, tier 8): nearest real figure of its class and era
  'poland:pl44_kolczatka': 'su-122-54', // Kolczatka (poland tank destroyer, tier 9): nearest real figure of its class and era
  'sweden:s04_lago_i': 'strv-m42', // Lago, the Strv m/42's forerunner
  'sweden:s05_strv_m21_29': 'renault-ft', // Strv fm/21 (sweden light, tier 1): nearest real figure of its class and era
  'sweden:s06_ikv_90_typ_b_bofors': 'ikv-91', // Ikv 90 Typ B, the Ikv 91's paper sibling
  'sweden:s08_ikv_65_alt_2': 'ikv-103', // Ikv 65 Alt II (sweden tank destroyer, tier 6): nearest real figure of its class and era
  'sweden:s09_l_120_td': 'strv-m40l', // Pvlvv fm/42 (sweden tank destroyer, tier 2): nearest real figure of its class and era
  'sweden:s13_leo': 'strv-74', // Leo (sweden medium, tier 7): nearest real figure of its class and era
  'sweden:s16_kranvagn': 'amx-50', // Kranvagn, an oscillating-turret heavy like the AMX 50
  'sweden:s17_emil_1952_e2': 'amx-50', // Emil II (sweden heavy, tier 9): nearest real figure of its class and era
  'sweden:s18_emil_1951_e1': 'strv-74', // Emil I (sweden heavy, tier 8): nearest real figure of its class and era
  'sweden:s21_udes_03': 'strv-103', // UDES 03 (sweden tank destroyer, tier 8): nearest real figure of its class and era
  'sweden:s25_emil_51': 'strv-74', // EMIL 1951 (sweden heavy, tier 8): nearest real figure of its class and era
  'sweden:s26_lansen_c': 'strv-74', // Lansen C (sweden medium, tier 8): nearest real figure of its class and era
  'sweden:s27_udes_16': 'strv-74', // UDES 16 (sweden medium, tier 9): nearest real figure of its class and era
  'sweden:s28_udes_15_16': 'strv-103', // UDES 15/16, a turretless hull like the Strv 103
  'sweden:s29_udes_14_5': 'strv-74', // UDES 14 Alt 5 (sweden medium, tier 8): nearest real figure of its class and era
  'sweden:s30_udes_03_alt_3': 'strv-103', // UDES 03 Alt 3 (sweden medium, tier 9): nearest real figure of its class and era
  'sweden:s31_strv_k': 'amx-50', // Strv K (sweden heavy, tier 9): nearest real figure of its class and era
  'sweden:s32_bofors_tornvagn': 'strv-74', // Bofors Tornvagn (sweden heavy, tier 8): nearest real figure of its class and era
  'sweden:s33_latt_stridsfordon_120': 'ikv-91', // Latt Stridsfordon 120 (sweden tank destroyer, tier 9): nearest real figure of its class and era
  'sweden:s34_lago_m38': 'landsverk-l60', // Lago M38 (sweden light, tier 3): nearest real figure of its class and era
  'sweden:s35_stridsyxa': 'strv-74', // Stridsyxa (sweden medium, tier 8): nearest real figure of its class and era
  'sweden:s36_strv_107_12': 'strv-103', // Strv 107-12 (sweden tank destroyer, tier 11): nearest real figure of its class and era
  'sweden:s37_ambassador': 'amx-50', // Ambassador (sweden heavy, tier 9): nearest real figure of its class and era
  'sweden:s41_bv_111': 'strv-103', // BV-111 (sweden medium, tier 11): nearest real figure of its class and era
  'uk:gb01_medium_mark_i': 'a13-cruiser', // Vickers Medium, nearest British tank of its era
  'uk:gb03_cruiser_mk_i': 'a13-cruiser', // Cruiser Mk. I (uk light, tier 1): nearest real figure of its class and era
  'uk:gb05_vickers_medium_mk_ii': 'a13-cruiser', // Vickers Medium Mk. II (uk medium, tier 2): nearest real figure of its class and era
  'uk:gb06_vickers_medium_mk_iii': 'a13-cruiser', // Vickers Medium Mk. III (uk medium, tier 3): nearest real figure of its class and era
  'uk:gb100_manticore': 'fv101-scorpion', // Manticore (uk light, tier 10): nearest real figure of its class and era
  'uk:gb101_fv1066_senlac': 'fv101-scorpion', // FV1066 Senlac (uk light, tier 8): nearest real figure of its class and era
  'uk:gb102_lhmtv': 'fv101-scorpion', // LHMTV (uk light, tier 8): nearest real figure of its class and era
  'uk:gb103_gsor3301_avr_fs': 'fv101-scorpion', // GSOR 3301 AVR FS (uk light, tier 9): nearest real figure of its class and era
  'uk:gb104_gsr_3301_setter': 'fv101-scorpion', // GSR 3301 Setter (uk light, tier 7): nearest real figure of its class and era
  'uk:gb106_cobra': 'centurion', // Cobra (uk medium, tier 9): nearest real figure of its class and era
  'uk:gb107_cavalier': 'cromwell', // Cavalier, the Cromwell's sibling
  'uk:gb108_a46': 'comet', // A46 (uk light, tier 6): nearest real figure of its class and era
  'uk:gb109_gsor_1008': 'charioteer', // GSOR 1008 (uk tank destroyer, tier 8): nearest real figure of its class and era
  'uk:gb110_fv4201_chieftain_prototype': 'chieftain-mk3', // FV4201 Chieftain Proto (uk heavy, tier 9): nearest real figure of its class and era
  'uk:gb111_charlemagne': 'conqueror', // Charlemagne (uk heavy, tier 8): nearest real figure of its class and era
  'uk:gb112_caliban': 'conqueror', // Caliban (uk heavy, tier 8): nearest real figure of its class and era
  'uk:gb115_gonsalo': 'conqueror', // Gonsalo (uk heavy, tier 8): nearest real figure of its class and era
  'uk:gb120_concept_no_5': 'centurion', // Concept No. 5 (uk medium, tier 10): nearest real figure of its class and era
  'uk:gb121_gsor_1010_fb': 'centurion', // GSOR 1010 FB (uk medium, tier 8): nearest real figure of its class and era
  'uk:gb123_gsor_1006_v7': 'fv721-fox', // GSOR 1006 Scheme 7 (uk medium, tier 9): nearest real figure of its class and era
  'uk:gb125_saladin': 'fv721-fox', // FV601 Saladin, nearest British armoured car
  'uk:gb126_fsv_scheme_a': 'fv721-fox', // FSV Scheme A (uk medium, tier 7): nearest real figure of its class and era
  'uk:gb127_a7e3': 'a13-cruiser', // A7E3 (uk light, tier 3): nearest real figure of its class and era
  'uk:gb128_nemesis': 'centurion', // Nemesis (uk medium, tier 8): nearest real figure of its class and era
  'uk:gb130_fv225_collector': 'conqueror', // FV225 Collector (uk heavy, tier 9): nearest real figure of its class and era
  'uk:gb131_crusher': 'conqueror', // Crusher (uk heavy, tier 8): nearest real figure of its class and era
  'uk:gb132_taurus_cat': 'charioteer', // Taurus CAT (uk tank destroyer, tier 8): nearest real figure of its class and era
  'uk:gb134_gryphon': 'conqueror', // Gryphon (uk heavy, tier 10): nearest real figure of its class and era
  'uk:gb139_fv226_contradictious': 'conqueror', // FV226 Contradictious (uk heavy, tier 8): nearest real figure of its class and era
  'uk:gb13_fv215b': 'conqueror', // FV215b (uk heavy, tier 10): nearest real figure of its class and era
  'uk:gb140_fv224_chopper': 'black-prince', // FV224 Chopper (uk heavy, tier 7): nearest real figure of its class and era
  'uk:gb141_gsor_the_tank': 'centurion', // GSOR the TANK (uk medium, tier 9): nearest real figure of its class and era
  'uk:gb142_fv230_canopener': 'conqueror', // FV230 Canopener (uk heavy, tier 10): nearest real figure of its class and era
  'uk:gb143_fv229_contender': 'conqueror', // FV229 Contender (uk heavy, tier 9): nearest real figure of its class and era
  'uk:gb145_crusher_ase_4': 'conqueror', // Nergal (uk heavy, tier 8): nearest real figure of its class and era
  'uk:gb146_gabler_s_destroyer': 'crusader-iii', // Gabler's Destroyer (uk light, tier 5): nearest real figure of its class and era
  'uk:gb147_fv4025_contriver': 'conqueror', // FV4025 Contriver (uk heavy, tier 11): nearest real figure of its class and era
  'uk:gb148_fv227_conceiver': 'conqueror', // FV227 Conceiver (uk heavy, tier 8): nearest real figure of its class and era
  'uk:gb151_headshaker': 'tortoise', // Headshaker (uk tank destroyer, tier 9): nearest real figure of its class and era
  'uk:gb152_at_fv230_breaker': 'fv4005', // AT-FV230 Breaker (uk tank destroyer, tier 11): nearest real figure of its class and era
  'uk:gb155_pike': 'conqueror', // Pike (uk heavy, tier 9): nearest real figure of its class and era
  'uk:gb156_black_prince_ii': 'black-prince', // Black Prince II (uk heavy, tier 7): nearest real figure of its class and era
  'uk:gb157_fv214t': 'conqueror', // FV214t (uk heavy, tier 9): nearest real figure of its class and era
  'uk:gb158_executor': 'chieftain-mk3', // Executor (uk medium, tier 11): nearest real figure of its class and era
  'uk:gb25_loyd_gun_carriage': 'universal-carrier', // Loyd Gun Carriage (uk SPG, tier 2): nearest real figure of its class and era
  'uk:gb26_birch_gun': 'm7-priest', // Birch Gun (uk SPG, tier 4): nearest real figure of its class and era
  'uk:gb27_sexton': 'm7-priest', // Sexton, a 25-pdr carrier like the Priest
  'uk:gb29_crusader_5inch': 'crusader-iii', // Crusader 5.5-in. SP (uk SPG, tier 7): nearest real figure of its class and era
  'uk:gb30_fv3805': 'm44', // FV3805 (uk SPG, tier 9): nearest real figure of its class and era
  'uk:gb31_conqueror_gun': 'conqueror', // Conqueror Gun Carriage (uk SPG, tier 10): nearest real figure of its class and era
  'uk:gb37_valliant': 'matilda-ii', // Valiant (uk medium, tier 5): nearest real figure of its class and era
  'uk:gb42_valentine_at': 'valentine-archer', // Valentine AT (uk tank destroyer, tier 4): nearest real figure of its class and era
  'uk:gb48_fv215b_183': 'fv4005', // FV215b (183) (uk tank destroyer, tier 10): nearest real figure of its class and era
  'uk:gb52_a45': 'centurion', // FV201 (A45) (uk heavy, tier 7): nearest real figure of its class and era
  'uk:gb57_alecto': 'harry-hopkins', // Alecto (uk tank destroyer, tier 4): nearest real figure of its class and era
  'uk:gb60_covenanter': 'crusader-ii', // Covenanter (uk light, tier 5): nearest real figure of its class and era
  'uk:gb69_cruiser_mk_ii': 'a13-cruiser', // Cruiser Mk. II (uk light, tier 2): nearest real figure of its class and era
  'uk:gb71_at_15a': 'tortoise', // AT 15A (uk tank destroyer, tier 7): nearest real figure of its class and era
  'uk:gb72_at15': 'tortoise', // AT 15, the Tortoise's forerunner
  'uk:gb73_at2': 'churchill-gun-carrier', // AT 2 (uk tank destroyer, tier 5): nearest real figure of its class and era
  'uk:gb74_at8': 'churchill-gun-carrier', // AT 8 (uk tank destroyer, tier 6): nearest real figure of its class and era
  'uk:gb75_at7': 'tortoise', // AT 7 (uk tank destroyer, tier 7): nearest real figure of its class and era
  'uk:gb76_mk_vic': 'tetrarch', // Light Mk. VIC (uk light, tier 2): nearest real figure of its class and era
  'uk:gb77_fv304': 'm44', // FV304 (uk SPG, tier 6): nearest real figure of its class and era
  'uk:gb78_sexton_i': 'm7-priest', // Sexton I (uk SPG, tier 3): nearest real figure of its class and era
  'uk:gb79_fv206': 'm44', // FV207 (uk SPG, tier 8): nearest real figure of its class and era
  'uk:gb87_chieftain_t95_turret': 'chieftain-mk3', // Chieftain/T95 (uk medium, tier 8): nearest real figure of its class and era
  'uk:gb88_t95_chieftain_turret': 'chieftain-mk3', // T95/Chieftain (uk heavy, tier 10): nearest real figure of its class and era
  'uk:gb92_fv217': 'tortoise', // FV217 Badger (uk tank destroyer, tier 10): nearest real figure of its class and era
  'uk:gb96_excalibur': 'challenger-a30', // Excalibur (uk tank destroyer, tier 6): nearest real figure of its class and era
  'uk:gb97_chimera': 'centurion', // Chimera (uk medium, tier 8): nearest real figure of its class and era
  'uk:gb98_t95_fv4201_chieftain': 'chieftain-mk3', // T95/FV4201 Chieftain (uk heavy, tier 10): nearest real figure of its class and era
  'uk:gb99_turtle_mk1': 'charioteer', // Turtle Mk. I (uk tank destroyer, tier 8): nearest real figure of its class and era
  'usa:a01_t1_cunningham': 'm2a2-light-tank', // T1 Cunningham, a 1920s light tank
  'usa:a08_t23': 't20', // T23 (usa medium, tier 8): nearest real figure of its class and era
  'usa:a100_t49': 'm41', // T49, a 90 mm gun on an M41 type hull
  'usa:a102_t28_concept': 'm36-jackson', // T28 Concept (usa tank destroyer, tier 7): nearest real figure of its class and era
  'usa:a103_t71e1': 'm41', // T71 DA (usa light, tier 7): nearest real figure of its class and era
  'usa:a107_t1_hmc': 'm8-scott', // T1 HMC (usa SPG, tier 2): nearest real figure of its class and era
  'usa:a108_t18_hmc': 'm8-scott', // T18 HMC (usa SPG, tier 3): nearest real figure of its class and era
  'usa:a109_t56_gmc': 'm8a1-gmc', // T56 GMC (usa tank destroyer, tier 3): nearest real figure of its class and era
  'usa:a112_t71e2': 'm41', // T71 CMCD P (usa light, tier 7): nearest real figure of its class and era
  'usa:a112_t71e2r': 'm41', // T71 CMCD (usa light, tier 7): nearest real figure of its class and era
  'usa:a115_chrysler_k': 'm103', // Chrysler K (usa heavy, tier 8): nearest real figure of its class and era
  'usa:a122_ts-5': 't95-super-heavy', // TS-5 (usa tank destroyer, tier 8): nearest real figure of its class and era
  'usa:a123_t78': 'm18-hellcat', // T78 (usa tank destroyer, tier 6): nearest real figure of its class and era
  'usa:a124_t54e2': 'm103', // M54 Renegade (usa heavy, tier 8): nearest real figure of its class and era
  'usa:a125_aep_1': 'm103', // AE Phase I (usa heavy, tier 9): nearest real figure of its class and era
  'usa:a127_tl_1_lpc': 'm26-pershing', // TL-1 LPC (usa medium, tier 8): nearest real figure of its class and era
  'usa:a128_concept_1b': 'm103', // Concept 1B (usa heavy, tier 9): nearest real figure of its class and era
  'usa:a129_t6_medium': 'm3-lee', // T6 Medium (usa medium, tier 4): nearest real figure of its class and era
  'usa:a12_t32': 't29', // T32, a T29 development
  'usa:a132_t77': 't58', // T77 (usa heavy, tier 8): nearest real figure of its class and era
  'usa:a136_t42': 'm47-patton', // T42, the M47's forerunner
  'usa:a139_m_iii_y': 't29', // M-III-Y (usa heavy, tier 8): nearest real figure of its class and era
  'usa:a140_astron_rex_105mm': 'm26-pershing', // ASTRON Rex 105 mm (usa medium, tier 8): nearest real figure of its class and era
  'usa:a141_m_iv_y': 't29', // M-IV-Y (usa heavy, tier 8): nearest real figure of its class and era
  'usa:a142_pawlack_tank': 'm6a1', // Pawlack Tank (usa heavy, tier 6): nearest real figure of its class and era
  'usa:a143_m_v_y': 'm103', // M-V-Y (usa heavy, tier 10): nearest real figure of its class and era
  'usa:a144_m_vi_y': 'm103', // M-VI-Y (usa heavy, tier 9): nearest real figure of its class and era
  'usa:a145_ts_54': 't29', // TS-54 (usa heavy, tier 8): nearest real figure of its class and era
  'usa:a146_tl_7_120': 't95-super-heavy', // TL-7 (usa tank destroyer, tier 9): nearest real figure of its class and era
  'usa:a147_m_ii_y': 't29', // M-II-Y (usa heavy, tier 7): nearest real figure of its class and era
  'usa:a148_convertible_medium_tank_t3': 'bt-7', // a Christie convertible tank like the BT
  'usa:a149_ambt': 'm26-pershing', // AMBT (usa medium, tier 8): nearest real figure of its class and era
  'usa:a14_t30': 't95-super-heavy', // T30 (usa tank destroyer, tier 9): nearest real figure of its class and era
  'usa:a150_mbt_b': 'm103', // MBT-B (usa heavy, tier 10): nearest real figure of its class and era
  'usa:a151_ts_60': 't95-super-heavy', // TS-60 (usa tank destroyer, tier 9): nearest real figure of its class and era
  'usa:a153_xm66f': 't95-super-heavy', // XM66F (usa tank destroyer, tier 8): nearest real figure of its class and era
  'usa:a154_convertible_medium_tank_t3e2': 'bt-7', // T3E2 Medium Tank (usa medium, tier 3): nearest real figure of its class and era
  'usa:a155_aat60': 'm26-pershing', // AAT60 (usa medium, tier 8): nearest real figure of its class and era
  'usa:a156_t54_2022': 'm103', // T54 Heavy Tank (usa heavy, tier 9): nearest real figure of its class and era
  'usa:a158_t832': 't29', // T-832 (usa heavy, tier 8): nearest real figure of its class and era
  'usa:a159_chrysler_mtc_2': 'm26-pershing', // Chrysler MTC 2TC (usa medium, tier 8): nearest real figure of its class and era
  'usa:a15_t57': 'm8-scott', // T57 (usa SPG, tier 2): nearest real figure of its class and era
  'usa:a161_armt': 'm4a1-sherman', // ARMT (usa medium, tier 5): nearest real figure of its class and era
  'usa:a166_h_3': 'm103', // H3 (usa heavy, tier 9): nearest real figure of its class and era
  'usa:a167_ts_6': 'm103', // TS-6 (usa heavy, tier 9): nearest real figure of its class and era
  'usa:a168_xm_57': 't95-super-heavy', // XM57 (usa tank destroyer, tier 8): nearest real figure of its class and era
  'usa:a169_pattoniii_120': 'm48-patton', // Patton the Tank (usa medium, tier 9): nearest real figure of its class and era
  'usa:a170_m_vii_y': 'm103', // M-VII-Y (usa heavy, tier 9): nearest real figure of its class and era
  'usa:a171_imt': 'm26-pershing', // IMT (usa medium, tier 8): nearest real figure of its class and era
  'usa:a175_ltc_ii': 'm551-sheridan', // LTC II (usa light, tier 9): nearest real figure of its class and era
  'usa:a178_spht': 'm103', // SPHT (usa heavy, tier 9): nearest real figure of its class and era
  'usa:a179_black_rock': 'm103', // Black Rock (usa heavy, tier 11): nearest real figure of its class and era
  'usa:a17_m37': 'm7-priest', // M37 (usa SPG, tier 4): nearest real figure of its class and era
  'usa:a182_t803': 'm103', // T803 (usa heavy, tier 11): nearest real figure of its class and era
  'usa:a183_xm69_hacker': 'm60', // XM69 Hacker (usa medium, tier 11): nearest real figure of its class and era
  'usa:a186_xm94_shadow': 'm26-pershing', // XM94 Shadow (usa medium, tier 8): nearest real figure of its class and era
  'usa:a187_ares_75': 'm26-pershing', // Ares 75 (usa medium, tier 8): nearest real figure of its class and era
  'usa:a188_ares_mtb': 'm46-patton', // Ares MTB (usa medium, tier 9): nearest real figure of its class and era
  'usa:a189_ares_90': 'm48-patton', // Ares 90 (usa medium, tier 10): nearest real figure of its class and era
  'usa:a18_m41': 'm12-gmc', // M41 (usa SPG, tier 5): nearest real figure of its class and era
  'usa:a190_ares_85': 'm46-patton', // Ares 85 (usa medium, tier 9): nearest real figure of its class and era
  'usa:a191_ares_90_c': 'm60', // Ares 90 C (usa medium, tier 11): nearest real figure of its class and era
  'usa:a194_aht_7': 't95-super-heavy', // AHT-7 (usa tank destroyer, tier 10): nearest real figure of its class and era
  'usa:a195_gorilla': 't95-super-heavy', // Gorilla (usa tank destroyer, tier 11): nearest real figure of its class and era
  'usa:a197_jezevec': 'm46-patton', // Jezevec (usa medium, tier 9): nearest real figure of its class and era
  'usa:a19_t2_lt': 'm2a2-light-tank', // T2 Light Tank (usa light, tier 2): nearest real figure of its class and era
  'usa:a23_m7_med': 'm24-chaffee', // M7, a 1942 light-medium prototype
  'usa:a24_t2_med': 'm2-medium', // T2 Medium Tank (usa medium, tier 2): nearest real figure of its class and era
  'usa:a26_t18': 'm8-scott', // T18 (usa tank destroyer, tier 2): nearest real figure of its class and era
  'usa:a27_t82': 'm8-scott', // T82 HMC (usa SPG, tier 4): nearest real figure of its class and era
  'usa:a29_t40': 'm3-lee', // T40, a gun on an M3 Lee hull
  'usa:a33_mtls-1g14': 'm2a4', // MTLS-1G14 (usa light, tier 3): nearest real figure of its class and era
  'usa:a37_m40m43': 'm12-gmc', // M40, the M12's successor
  'usa:a38_t92': 'm55', // T92 HMC (usa SPG, tier 10): nearest real figure of its class and era
  'usa:a64_t25_at': 'm36-jackson', // T25 AT (usa tank destroyer, tier 7): nearest real figure of its class and era
  'usa:a68_t28_prototype': 't95-super-heavy', // T28 Prototype (usa tank destroyer, tier 8): nearest real figure of its class and era
  'usa:a69_t110e5': 'm103', // T110E5, a paper heavy of the M103's era
  'usa:a71_t21': 'm24-chaffee', // T21 (usa light, tier 6): nearest real figure of its class and era
  'usa:a72_t25_2': 'm36-jackson', // T25/2 (usa tank destroyer, tier 7): nearest real figure of its class and era
  'usa:a74_t1_e6': 'm2a2-light-tank', // T1E6 (usa light, tier 2): nearest real figure of its class and era
  'usa:a78_m4_improved': 'm4a3-76', // M4 Improved (usa medium, tier 5): nearest real figure of its class and era
  'usa:a83_t110e4': 't95-super-heavy', // T110E4 (usa tank destroyer, tier 10): nearest real figure of its class and era
  'usa:a85_t110e3': 't95-super-heavy', // T110E3 (usa tank destroyer, tier 10): nearest real figure of its class and era
  'usa:a86_t23e3': 't20', // T23, the T20's sibling
  'usa:a90_t69': 't20', // T69, a T42 hull prototype
  'usa:a93_t7_combat_car': 'm2a2-light-tank', // T7 Combat Car (usa light, tier 2): nearest real figure of its class and era
  'usa:sexton_i': 'm7-priest', // Sexton_I (usa SPG, tier 3): nearest real figure of its class and era
  'usa:t110_fallout': 'm103', // T110E5 (D) (usa heavy, tier 10): nearest real figure of its class and era
  'usa:t57_58_fallout': 'm103', // T57 Heavy Tank (D) (usa heavy, tier 10): nearest real figure of its class and era
  'ussr:object268_fallout': 'isu-152', // Object 268 (D) (ussr tank destroyer, tier 10): nearest real figure of its class and era
  'ussr:object_140_fallout': 't-62', // Object 140 (D) (ussr medium, tier 10): nearest real figure of its class and era
  'ussr:r100_su122a': 'su-122', // SU-122A (ussr SPG, tier 5): nearest real figure of its class and era
  'ussr:r101_mt25': 't-50', // MT-25, a paper light tank
  'ussr:r104_object_430_ii': 'object-140', // Object 430 Version II (ussr medium, tier 9): nearest real figure of its class and era
  'ussr:r107_ltb': 'pt-76', // LTTB, a post-war light tank project
  'ussr:r109_t54s': 't-54', // T-54 lightweight
  'ussr:r10_at-1': 'su-76m', // AT-1, a T-26 based gun carrier
  'ussr:r110_object_260': 'is-7', // Object 260, the IS-7's sibling
  'ussr:r111_isu130': 'isu-122', // ISU-130 (ussr tank destroyer, tier 8): nearest real figure of its class and era
  'ussr:r113_object_730': 'is-3', // IS-5, an IS-3 era prototype
  'ussr:r114_object_244': 'kv-85', // Object 244 (ussr heavy, tier 6): nearest real figure of its class and era
  'ussr:r119_object_777': 'is-7', // Object 777 Version II (ussr heavy, tier 9): nearest real figure of its class and era
  'ussr:r119_object_777c': 'is-7', // Object 777 Dynamic (ussr heavy, tier 10): nearest real figure of its class and era
  'ussr:r11_ms-1': 't-26', // MS-1 (ussr light, tier 1): nearest real figure of its class and era
  'ussr:r120_t22sr_a22': 't-54', // T-22 medium (ussr medium, tier 10): nearest real figure of its class and era
  'ussr:r121_kv4_ktt': 'isu-152', // KV-4 KTTS (ussr tank destroyer, tier 8): nearest real figure of its class and era
  'ussr:r123_kirovets_1': 'is-3', // Kirovets-1 (ussr heavy, tier 8): nearest real figure of its class and era
  'ussr:r125_t_45': 't-60', // T-45, a T-40/T-60 era light tank
  'ussr:r126_object_730_5': 'isu-152', // Object 268 Version V (ussr tank destroyer, tier 10): nearest real figure of its class and era
  'ussr:r128_kv4_kreslavskiy': 'kv-220', // KV-4 Kreslavskiy (ussr heavy, tier 8): nearest real figure of its class and era
  'ussr:r129_object_257': 'is-7', // Object 257 (PA) (ussr heavy, tier 10): nearest real figure of its class and era
  'ussr:r12_a-20': 'bt-7', // A-20, the BT's successor prototype
  'ussr:r131_tank_gavalov': 'pt-76', // LTG, a post-war light tank project
  'ussr:r132_vnii_100lt': 'object-906', // T-100 LT
  'ussr:r134_object_252k': 'is-6', // Object 252U Defender (ussr heavy, tier 8): nearest real figure of its class and era
  'ussr:r134_object_252u': 'is-6', // Object 252U (ussr heavy, tier 8): nearest real figure of its class and era
  'ussr:r135_t_103': 'su-100p', // T-103 (ussr tank destroyer, tier 8): nearest real figure of its class and era
  'ussr:r139_is_m': 'is-3', // IS-M (ussr heavy, tier 8): nearest real figure of its class and era
  'ussr:r143_t_29': 't-28', // T-29, the T-28 on Christie running gear
  'ussr:r144_k_91': 't-62', // K-91, a paper medium of the T-62's era
  'ussr:r145_object_705_a': 'is-7', // Object 705A (ussr heavy, tier 10): nearest real figure of its class and era
  'ussr:r146_stg': 't-54', // STG (ussr medium, tier 8): nearest real figure of its class and era
  'ussr:r148_object_430_u': 't-64a', // Object 430U, the T-64's forerunner
  'ussr:r149_object_268_4': 'isu-152', // Object 268 Version 4 (ussr tank destroyer, tier 10): nearest real figure of its class and era
  'ussr:r151_object_257_2': 't-10m', // Object 257 (ussr heavy, tier 9): nearest real figure of its class and era
  'ussr:r153_object_705': 'is-4', // Object 705 (ussr heavy, tier 9): nearest real figure of its class and era
  'ussr:r155_object_277': 't-10m', // Object 277, a T-10 based prototype
  'ussr:r157_object_279r': 'is-7', // Object 279 early (ussr heavy, tier 10): nearest real figure of its class and era
  'ussr:r158_lt_432': 'pt-76', // LT-432 (ussr light, tier 8): nearest real figure of its class and era
  'ussr:r159_su_130pm': 'su-100p', // SU-130PM (ussr tank destroyer, tier 8): nearest real figure of its class and era
  'ussr:r15_s-51': 'kv-1', // S-51, a 203 mm gun on a KV-1 hull
  'ussr:r161_t_116': 't-26', // T-116 (ussr light, tier 3): nearest real figure of its class and era
  'ussr:r165_object_703_ii': 'is-3', // Object 703 Version II (ussr heavy, tier 8): nearest real figure of its class and era
  'ussr:r169_st_ii': 'is-4', // ST-II (ussr heavy, tier 10): nearest real figure of its class and era
  'ussr:r16_su-18': 'su-76m', // SU-18 (ussr SPG, tier 2): nearest real figure of its class and era
  'ussr:r170_is_2_ii': 'is-2', // IS-2-II (ussr heavy, tier 8): nearest real figure of its class and era
  'ussr:r171_is_3_ii': 'is-3', // IS-3-II (ussr heavy, tier 9): nearest real figure of its class and era
  'ussr:r172_object_752': 't-10m', // Object 752 (ussr heavy, tier 9): nearest real figure of its class and era
  'ussr:r173_k_91_2': 't-62', // K-91 Version II (ussr medium, tier 9): nearest real figure of its class and era
  'ussr:r178_object_780': 'is-7', // Object 780 (ussr heavy, tier 10): nearest real figure of its class and era
  'ussr:r180_object_274_a': 't-54', // Object 274a (ussr medium, tier 8): nearest real figure of its class and era
  'ussr:r182_st_66': 't-62', // ST-66 (ussr medium, tier 8): nearest real figure of its class and era
  'ussr:r183_k_91_pt': 'su-122-54', // K-91-PT (ussr tank destroyer, tier 9): nearest real figure of its class and era
  'ussr:r187_object_590': 't-62', // Object 590 (ussr medium, tier 9): nearest real figure of its class and era
  'ussr:r188_object_259a': 'is-3', // Object 259A (ussr heavy, tier 8): nearest real figure of its class and era
  'ussr:r191_object_283': 't-62', // Object 283 (ussr medium, tier 9): nearest real figure of its class and era
  'ussr:r192_k_2': 'is-3', // K-2 (ussr heavy, tier 8): nearest real figure of its class and era
  'ussr:r194_st_62_var_2': 't-62', // ST-62 Version 2 (ussr medium, tier 10): nearest real figure of its class and era
  'ussr:r196_object_452k': 'is-7', // Object 452K (ussr heavy, tier 10): nearest real figure of its class and era
  'ussr:r198_lts_85': 'pt-76', // LTS-85 (ussr light, tier 8): nearest real figure of its class and era
  'ussr:r199_su_122v': 'su-122-54', // SU-122V (ussr tank destroyer, tier 9): nearest real figure of its class and era
  'ussr:r200_kv_4_turchaninov': 'kv-220', // KV-4 Turchaninov (ussr heavy, tier 8): nearest real figure of its class and era
  'ussr:r201_it_3': 't-28', // IT-3 (ussr medium, tier 4): nearest real figure of its class and era
  'ussr:r202_su_2_122': 'su-76m', // SU-2-122 (ussr tank destroyer, tier 5): nearest real figure of its class and era
  'ussr:r203_object_168n': 't-54', // Object 168 German (ussr medium, tier 8): nearest real figure of its class and era
  'ussr:r204_isu_122_2': 'isu-122', // ISU-122-2 (ussr tank destroyer, tier 8): nearest real figure of its class and era
  'ussr:r205_tank_rozanova': 't-54', // TITT Rozanov (ussr medium, tier 8): nearest real figure of its class and era
  'ussr:r211_object_261_4': 'isu-152', // ussr:r211_object_261_4 (ussr tank): nearest real figure of its class and era
  'ussr:r211_object_261_5': 'isu-152', // ussr:r211_object_261_5 (ussr tank): nearest real figure of its class and era
  'ussr:r217_object_kust': 'su-122-54', // Object Kust (ussr tank destroyer, tier 8): nearest real figure of its class and era
  'ussr:r218_t_115': 't-34-85', // T-115 (ussr medium, tier 5): nearest real figure of its class and era
  'ussr:r219_object_265t': 'is-4', // Object 265T (ussr heavy, tier 9): nearest real figure of its class and era
  'ussr:r219_waffentrager_e100_gold': 'waffentrager', // ussr:r219_waffentrager_e100_gold (ussr tank): nearest real figure of its class and era
  'ussr:r225_su_100i': 'su-100', // SU-100I (ussr tank destroyer, tier 5): nearest real figure of its class and era
  'ussr:r228_kr_1': 'is-7', // KR-1 (ussr heavy, tier 11): nearest real figure of its class and era
  'ussr:r230_object_432u': 't-64a', // Object 432U (ussr medium, tier 11): nearest real figure of its class and era
  'ussr:r231_buryan': 'is-4', // Buryan (ussr heavy, tier 9): nearest real figure of its class and era
  'ussr:r233_nk_1': 'is-4', // NK-1 (ussr heavy, tier 9): nearest real figure of its class and era
  'ussr:r234_t_13': 'is-7', // T-13 (ussr heavy, tier 10): nearest real figure of its class and era
  'ussr:r235_kb_52': 't-54', // KB-52 (ussr medium, tier 9): nearest real figure of its class and era
  'ussr:r236_object_265_ii': 'is-4', // Object 265-II (ussr heavy, tier 9): nearest real figure of its class and era
  'ussr:r239_object_veles': 'is-7', // Object Veles (ussr heavy, tier 10): nearest real figure of its class and era
  'ussr:r23_t-43': 't-34-85', // T-43, a T-34 based prototype
  'ussr:r25_gaz-74b': 'su-76m', // SU-85B, on an SU-76 type hull
  'ussr:r26_su-8': 'su-122', // SU-8 (ussr SPG, tier 6): nearest real figure of its class and era
  'ussr:r27_su-14': 'isu-152', // SU-14-2 (ussr SPG, tier 8): nearest real figure of its class and era
  'ussr:r34_bt-sv': 'bt-7', // BT-SV, a sloped BT prototype
  'ussr:r39_kv-3': 'kv-220', // KV-3, a KV-220 era prototype
  'ussr:r46_kv-13': 'is-1', // KV-13, the IS-1's forerunner
  'ussr:r50_su76i': 'stug-iii-f', // SU-76I, built on captured Pz.Kpfw. III hulls
  'ussr:r51_object_212': 'isu-152', // 212A (ussr SPG, tier 9): nearest real figure of its class and era
  'ussr:r52_object_261': 'isu-152', // Object 261 (ussr SPG, tier 10): nearest real figure of its class and era
  'ussr:r53_object_704': 'isu-152', // Object 704, an IS based casemate
  'ussr:r54_kv-5': 'kv-220', // KV-5 (ussr heavy, tier 8): nearest real figure of its class and era
  'ussr:r56_t-127': 't-126', // T-127, a paper T-126 development
  'ussr:r57_a43': 't-34-1942', // A-43, a T-34 development
  'ussr:r58_su-101': 'su-100p', // SU-101, a casemate on a SU-100P type hull
  'ussr:r59_a44': 't-44', // A-44, a T-34 successor project
  'ussr:r63_st_i': 'is-4', // ST-I (ussr heavy, tier 9): nearest real figure of its class and era
  'ussr:r66_su-26': 't-26', // SU-26, a gun on a T-26 hull
  'ussr:r68_a-32': 't-34-1940', // A-32, the T-34's prototype
  'ussr:r72_t150': 'kv-1', // T-150, a KV-1 hull prototype
  'ussr:r73_kv4': 'kv-220', // KV-4 (ussr heavy, tier 8): nearest real figure of its class and era
  'ussr:r74_su100m1': 'su-100', // SU-100M1 (ussr tank destroyer, tier 7): nearest real figure of its class and era
  'ussr:r78_su_85i': 'stug-iii-f', // SU-85I, built on captured Pz.Kpfw. III hulls
  'ussr:r86_ltp': 't-50', // LTP (ussr light, tier 3): nearest real figure of its class and era
  'ussr:r88_object268': 'isu-152', // Object 268, a T-10 based casemate
  'ussr:r89_su122_44': 'su-100', // SU-122-44, a T-44 based casemate
  'ussr:r91_su14_1': 'isu-152', // SU-14-1 (ussr SPG, tier 7): nearest real figure of its class and era
  'ussr:r93_object263': 'isu-152', // Object 263 (ussr tank destroyer, tier 9): nearest real figure of its class and era
  'ussr:r93_object263b': 'isu-152', // Object 263B (ussr tank destroyer, tier 10): nearest real figure of its class and era
  'ussr:r95_object_907': 't-62', // Object 907, a T-55/T-62 era prototype
  'ussr:r95_object_907a': 't-62', // Object 907A (ussr medium, tier 10): nearest real figure of its class and era
  'ussr:r96_object_430': 'object-140', // Object 430, a prototype of the same era
  'ussr:r96_object_430b': 'object-140', // Object 430B (ussr medium, tier 10): nearest real figure of its class and era
  'ussr:r98_t44_85m': 't-44', // T-44 lightweight
};

export const WOT_ALIASES: SpecSet = { aliases: { ...WOT_OWN, ...WOT_NEAREST } };
