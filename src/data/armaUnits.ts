/**
 * What an Arma recording's vehicle is, in words the figures and model packs
 * know: the `Unit` column of an OCAP table (`ocap.ts`).
 *
 * - Arma Reforger names a vehicle by its prefab (`Prefabs/Vehicles/Wheeled/
 *   M151A2/M151A2_transport.et`) or its editor name, often a string-table
 *   key (`#AR-Vehicle_M151A2_Name`): the unit is the prefab's base name, the
 *   id the Reforger catalogue and model pack use (`M151A2_transport`).
 * - Arma 3's own vehicles have made-up names for real ones ("M2A4 Slammer"
 *   is a Merkava Mk.4): the unit is the real vehicle, so another game's model
 *   of it can stand in, only ever on a figure of the same kind (a "Hunter"
 *   typed as a car is never the Hawker jet). Mods that use real names (CUP,
 *   RHS: "T-72B3", "UH-60M") need nothing: their names are matched as they
 *   are.
 */

/** Arma 3's vehicles by a word of their name, as the real vehicle each is drawn from; by OCAP class where a word is ambiguous. */
const ARMA3_REAL: [RegExp, string, RegExp?][] = [
  [/\bslammer\b/i, 'Merkava Mk.4'],
  [/\bvarsuk\b|\bangara\b/i, 'T-14'],
  [/\bkuma\b/i, 'Leopard 2A6'],
  [/\brhino\b/i, 'Centauro II'],
  [/\bnyx\b/i, 'Wiesel 2'],
  [/\bmarshall\b/i, 'Patria AMV'],
  [/\bgorgon\b/i, 'Pandur II'],
  [/\bmora\b/i, 'ASCOD'],
  [/\bmarid\b/i, 'BTR-90'],
  [/\btigris\b/i, '2S6 Tunguska'],
  [/\bscorcher\b/i, 'M109'],
  [/\bsochor\b/i, '2S19 Msta'],
  [/\bsandstorm\b/i, 'M270 MLRS'],
  [/\bhunter\b/i, 'M-ATV', /^(car|truck)$/],
  [/\bstrider\b/i, 'Fennek'],
  [/\bhemtt\b/i, 'HEMTT'],
  [/\bghost ?hawk\b/i, 'UH-60M'],
  [/\bblackfoot\b/i, 'RAH-66 Comanche'],
  [/\bkajman\b/i, 'Mi-28N'],
  [/\borca\b/i, 'Ka-60 Kasatka'],
  [/\bhummingbird\b/i, 'MH-6 Little Bird'],
  [/\bpawnee\b/i, 'AH-6 Little Bird'],
  [/\bhellcat\b/i, 'AW159 Wildcat'],
  [/\bmohawk\b/i, 'AW101 Merlin'],
  [/\bhuron\b/i, 'CH-47F'],
  [/\bblackfish\b/i, 'V-22 Osprey'],
  [/\bwipeout\b/i, 'A-10C'],
  [/\bneophron\b/i, 'Yak-130'],
  [/\bbuzzard\b/i, 'L-159'],
  [/\bblack wasp\b/i, 'F-35A'],
  [/\bshikra\b/i, 'Su-57'],
  [/\bgryphon\b/i, 'JAS 39 Gripen'],
  [/\bgreyhawk\b/i, 'MQ-1 Predator'],
  [/\bsentinel\b/i, 'X-47B'],
  [/\bstomper\b/i, 'Crusher UGV'],
  // Bare class words the vehicle is listed by: the civilian cab-over truck, the special-forces RHIB.
  [/^truck$/i, 'Cab-over light truck', /^(car|truck)$/],
  [/^rhib$/i, 'NSW RIB', /^(sea|boat|ship)$/],
];

/** The real vehicle an Arma 3 vehicle name stands for, or ''. `cls` is OCAP's class (car, tank, heli...). */
export function arma3RealVehicle(name: string, cls = ''): string {
  for (const [re, real, only] of ARMA3_REAL) if (re.test(name) && (!only || only.test(cls))) return real;
  return '';
}

/**
 * A Reforger vehicle's catalogue id from its recorded name: a prefab path's
 * base name, a string-table key's middle, '' for a display name (matched by
 * the figures as it is).
 */
export function reforgerUnitId(name: string): string {
  const n = name.trim();
  const prefab = /(?:^|[\\/])([A-Za-z0-9_-]+)\.et$/i.exec(n.replace(/^\{[0-9A-Fa-f]+\}/, ''));
  if (prefab) return prefab[1];
  const key = /^#AR-(?:Vehicle_|Vehicles?_)?([A-Za-z0-9_-]+?)(?:_Name)?$/i.exec(n);
  if (key) return key[1];
  return '';
}

/** Reforger's three stock factions as the OCAP recorder for Reforger maps them to sides; any other faction it records as CIV. */
const REFORGER_FACTION: Record<string, string> = {
  WEST: 'US',
  EAST: 'USSR',
  GUER: 'FIA',
};

/** The faction a Reforger recording's side stands for, where the recorder's mapping leaves only one; '' otherwise. */
export function reforgerFactionOfSide(side: string): string {
  return REFORGER_FACTION[side.toUpperCase()] ?? '';
}

/** A faction key (Reforger's `US`, `USSR`, `FIA`, Arma 3's `BLU_F`...) as the side OCAP uses; '' when not known. */
export function sideOfFaction(faction: string): string {
  const f = faction.trim().toUpperCase();
  if (!f) return '';
  if (/^(WEST|EAST|GUER|CIV)$/.test(f)) return f;
  if (f === 'US' || f === 'USA' || /^BLU_/.test(f)) return 'WEST';
  if (f === 'USSR' || f === 'RUSSIA' || /^OPF_/.test(f)) return 'EAST';
  if (f === 'FIA' || /^IND_/.test(f)) return 'GUER';
  if (/^CIV/.test(f)) return 'CIV';
  return '';
}

/** The side a mission's end message names as the winner ("BLUFOR triumphed!"), or '' for none or several. */
export function winnerOfText(text: string): string {
  const said = [
    /\b(blufor|west|nato)\b/i.test(text) ? 'WEST' : '',
    /\b(opfor|east|csat|redfor)\b/i.test(text) ? 'EAST' : '',
    /\b(indfor|independent|guer|resistance|aaf)\b/i.test(text) ? 'GUER' : '',
  ].filter(Boolean);
  return said.length === 1 ? said[0] : '';
}

/** OCAP's role class of an Arma 3 soldier (each frame's `Leader`, `MG`...) as the role of the extractor's soldier units. */
const SOLDIER_CLASS: Record<string, string> = {
  leader: 'leader',
  officer: 'officer',
  mg: 'mg',
  medic: 'medic',
  at: 'at',
  aa: 'aa',
  engineer: 'engineer',
  explosivespecialist: 'explosive',
  gl: 'gl',
  sniper: 'sniper',
  marksman: 'marksman',
  pilot: 'pilot',
  crew: 'crew',
};

/**
 * A slot's text (the lobby's "GPMG", "Asst. MG", "Coy Commander@Coy HQ") as a role: the first that matches. The
 * Arma 3 extractor reads the same words the same way (`soldiers.py` `ROLE_WORDS`).
 */
const SOLDIER_SLOT: [RegExp, string][] = [
  // An assistant carries a rifle and the gunner's ammunition: the game's assistant autorifleman for a gunner's,
  // else a rifleman.
  [/\b(asst|assistant|ammo|ammunition)\b.*\b(g?pmg|lmg|mg|ar|bar|auto.?rifleman|machine.?gunner)\b|\b(g?pmg|lmg|mg|ar|auto.?rifleman)\b.*\b(asst|assistant)\b/i, 'mgAssist'],
  [/\b(asst|assistant|ammo|ammunition)\b/i, 'rifleman'],
  // A medic's slot may name a rank too ("Medic (WO2)").
  [/\b(medic|cls|cmt\d?|ctm|corpsman|medical)\b/i, 'medic'],
  [/\b(uav|drone)\b/i, 'uav'],
  [/\b(heli|helicopter|rotary)\w*\b.*\bpilot\b|\bpilot\b.*\b(heli|helicopter|rotary)/i, 'helipilot'],
  [/\bpilot\b/i, 'pilot'],
  [/\b(crew|crewman|driver)\b/i, 'crew'],
  [/\b(commander|leader|sl|tl|ftl|[12]?ic|sgt|sergeant|cpl|corporal)\b/i, 'leader'],
  [/\b(officer|oc|wo[12]|lt|capt|captain|major)\b/i, 'officer'],
  [/\b(g?pmg|lmg|mg|ar|bar|auto.?rifleman|machine.?gunner)\b/i, 'mg'],
  [/\b(aa|anti.?air)\b/i, 'aa'],
  [/\b(mat|hat|missile|javelin|titan)\b/i, 'mat'],
  [/\b([lr]?at|anti.?tank)\b/i, 'at'],
  [/\b(engineer|sapper|logistics)\b/i, 'engineer'],
  [/\brepair\b/i, 'repair'],
  [/\b(demo|demolitions?|explosives?)\b/i, 'explosive'],
  [/\b(gl|grenadier)\b/i, 'gl'],
  [/\b(spotter|observer)\b/i, 'spotter'],
  [/\bsniper\b/i, 'sniper'],
  [/\b(marksman|dmr)\b/i, 'marksman'],
];

/** The extractor's soldier units by OCAP side (`soldiers.py`: `arma3-soldier:<side>:<role>`). */
const SOLDIER_SIDE: Record<string, string> = { WEST: 'west', EAST: 'east', GUER: 'guer', INDEPENDENT: 'guer', RESISTANCE: 'guer', CIV: 'civ', CIVILIAN: 'civ' };

/**
 * A role the pack has no soldier of for a side: the next one to stand in, as the extractor lists its soldiers'
 * names (`soldiers.py` `NEAREST`). A pack written before a role was added has the nearer ones.
 */
export const ARMA3_NEAREST_ROLE: Record<string, string> = {
  mgAssist: 'rifleman', spotter: 'sniper', sniper: 'marksman', marksman: 'rifleman', mat: 'at', repair: 'engineer',
  explosive: 'engineer', engineer: 'rifleman', uav: 'rifleman', helipilot: 'pilot', pilot: 'crew', crew: 'rifleman',
  journalist: 'civilian', officer: 'leader', leader: 'rifleman', mg: 'rifleman', medic: 'rifleman', at: 'rifleman',
  aa: 'at', gl: 'rifleman',
};

/**
 * The keys an Arma 3 soldier's figure key may have in the pack, the key itself first, then its role's stand-ins
 * (`ARMA3_NEAREST_ROLE`) on the same side; [] for anything else.
 */
export function arma3SoldierKeys(key: string): string[] {
  const m = /^arma3-soldier:(\w+):(\w+)$/i.exec(key.trim());
  if (!m) return [];
  const side = m[1].toLowerCase();
  const out: string[] = [];
  const roles = Object.keys(ARMA3_NEAREST_ROLE);
  let role: string | undefined = roles.find((r) => r.toLowerCase() === m[2].toLowerCase()) ?? m[2];
  while (role && out.length < 12) {
    const k = `arma3-soldier:${side}:${role}`.toLowerCase();
    if (out.includes(k)) break;
    out.push(k);
    role = ARMA3_NEAREST_ROLE[role];
  }
  return out;
}

/**
 * An Arma 3 soldier as the Arma 3 model pack's soldier of their side and role (`arma3-soldier:west:leader`), the
 * `Figure` column of an infantry row; '' for a side the pack has no soldiers of. `role` is OCAP's role class of the
 * frame (`Leader`, `MG`, `Man`...) or, in recordings without one, the slot's text; `slot` the slot's text. A plain
 * `Man` is what the slot says, else a rifleman; a civilian is a civilian, a pilot or a journalist. The key names no
 * built-in figure: without the pack the row's role and type find theirs as before.
 */
export function arma3SoldierUnit(side: string, role: string, slot = ''): string {
  const s = SOLDIER_SIDE[side.trim().toUpperCase()];
  if (!s) return '';
  if (s === 'civ') {
    const t = `${role.split('@')[0]} ${slot.split('@')[0]}`;
    return `arma3-soldier:civ:${/\bpilot\b/i.test(t) ? 'pilot' : /\b(journalist|press|reporter)\b/i.test(t) ? 'journalist' : 'civilian'}`;
  }
  const cls = SOLDIER_CLASS[role.trim().toLowerCase()];
  if (cls) return `arma3-soldier:${s}:${cls}`;
  for (const text of [role, slot]) {
    const t = text.split('@')[0];
    for (const [re, r] of SOLDIER_SLOT) if (re.test(t)) return `arma3-soldier:${s}:${r}`;
  }
  return `arma3-soldier:${s}:rifleman`;
}
