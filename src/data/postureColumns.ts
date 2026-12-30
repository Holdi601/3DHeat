/**
 * The columns a person's stance is read from (`figures/personMotion.ts`, `docs/stances.md`), the same for every game.
 * Apart from the reader so that the load's mapping (`automap.ts`) keeps them without loading the figures.
 */

/** How far down into a crouch, 0 to 1 (or a flag), best first. */
export const CROUCH_COLUMNS = ['crouch', 'crouching', 'crouched', 'duck', 'duck_amount', 'duckamount', 'ducking', 'ducked', 'is_crouching', 'is_ducking'];
/** How far from there to lying, 0 to 1 (or a flag). */
export const PRONE_COLUMNS = ['prone', 'proning', 'is_prone', 'crawling'];
/** In the air: a flag, or its opposite. */
export const AIR_COLUMNS = ['airborne', 'is_airborne', 'in_air', 'inair', 'jumping'];
/** Down but not dead - knocked out, waiting for a medic -, a flag: on the back until up again. */
export const DOWN_COLUMNS = ['downed', 'is_downed', 'unconscious'];
export const GROUND_COLUMNS = ['on_ground', 'onground', 'grounded', 'is_on_ground'];
/** Hands up, giving up (a fake surrender too: the hands are up all the same), a flag. */
export const SURRENDER_COLUMNS = ['surrender', 'surrendered', 'surrendering', 'is_surrendering', 'hands_up', 'handsup', 'fakesurrender', 'fake_surrender', 'surrendercomplete', 'surrender_complete'];
/** What a person is doing in the game's own words (an AI's behaviour state); `cowering` crouches with hands over the head. */
export const BEHAVIOUR_COLUMNS = ['behaviour', 'behavior', 'ai_behaviour', 'ai_behavior', 'aibehaviour', 'aibehavior'];
/** Hands bound behind the back - cuffed, arrested, restrained -, a flag. */
export const CUFFED_COLUMNS = ['cuffed', 'handcuffed', 'zipcuffed', 'arrested', 'is_arrested', 'restrained', 'detained'];

/** How the hands hold the weapon - `holstered`, `low_ready`, `high_ready`, `ads`, `ready` -, a word (`figures/personActions.ts` `weaponCode`). */
export const WEAPON_STATE_COLUMNS = ['weaponstate', 'weapon_state', 'weaponpose', 'weapon_pose'];

/** Every one of them: what a reader asks of the columns left in the files (`data/columnWant.ts`), and what a load keeps. */
export const POSTURE_COLUMNS: readonly string[] = ['stance', 'posture', 'pose', 'lean', 'leaning', 'peek', ...CROUCH_COLUMNS, ...PRONE_COLUMNS, ...DOWN_COLUMNS, ...AIR_COLUMNS, ...GROUND_COLUMNS, ...SURRENDER_COLUMNS, ...CUFFED_COLUMNS, ...WEAPON_STATE_COLUMNS];

const NAMES = new Set(POSTURE_COLUMNS);

/** The columns of a table a person's stance is read from, as the table spells them. */
export function postureColumnsOf(columns: readonly string[]): string[] {
  return columns.filter((c) => NAMES.has(c.trim().toLowerCase()));
}
