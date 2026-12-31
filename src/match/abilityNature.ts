/**
 * What an ability is made of, for the effect drawn for it (`render/abilityFx.ts`): fire, smoke or lightning where the
 * game's own words say so, else plain light in the ability's colour. Read from what the game files name: what the
 * catalogue says it does (`area.what`, Rainbow Six), else the ability's name and its id without its hero's name
 * ("ember_spirit_searing_chains" is no fire because its hero is one).
 */

export type Nature = 'plain' | 'fire' | 'smoke' | 'electric' | 'flash';

/** Kinds of effect the catalogues name themselves. */
const SAID: Record<string, Nature> = { smoke: 'smoke', flash: 'flash', emp: 'electric', fire: 'fire', explosion: 'fire' };

// Words, not parts of words ("nothing" holds "thing", "misty" is no mist): each stands at a word's start. "Focus Fire" and its
// like are shots, not flames.
const FIRE = /(?<!\b(?:focus|slam|burst|return|rapid|faerie|arctic|ink) )\b(fire(?!d\b|arm)|flam|burn|blaz|incendiar|inferno|immolat|magma|lava|scorch|searing|ember|meteor|molotov|volcan|hot hands|dragon ?fire|grenade launcher|frag\b|nitro|breach charge|exothermic|explo)/;
const ELECTRIC = /\b(lightning|(?<!rolling )thunder|static|electr(?!on)|emp\b|shock(?!wave)|spark(?!l)|zap|taser|tazer|storm cloud|power surge|overdrive|relay bolt)/;
const SMOKE = /\b(smoke|fog|mist\b|gas\b|cloud|nebula|dust|haze|toxic screen|dark cover|ruse\b|cove\b|viper s pit|smog)/;
const FLASH = /\b(flash|blinding|dizzy|curveball|guiding light|leer\b|arc rose|blindside)/;

/** `owner`: the unit it belongs to, as the catalogue names it ("npc_dota_hero_ember_spirit"). */
export function natureOf(id: string, name: string, owner = '', what = ''): Nature {
  const said = SAID[what.toLowerCase()];
  if (said) return said;
  const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  let bare = plain(id);
  const of = plain(owner).replace(/^npc dota (hero )?|^hero /, '');
  if (of && bare.startsWith(`${of} `)) bare = bare.slice(of.length + 1);
  const words = `${plain(name)} | ${bare}`;
  if (FLASH.test(words)) return 'flash';
  if (ELECTRIC.test(words)) return 'electric';
  if (SMOKE.test(words)) return 'smoke';
  if (FIRE.test(words)) return 'fire';
  // What only does harm in a circle of its own with nothing said (Rainbow Six' charges).
  return what === 'damage' ? 'fire' : 'plain';
}
