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
/** The game's own name of the way a person moves (Ready or Not's `moveStyle`: `male01_suspect_rifle_strafe`): picks their clips (`figures/peopleTrack.ts`). */
export const MOVE_STYLE_COLUMNS = ['movestyle', 'move_style', 'movementstyle', 'movement_style'];
/** Hands bound behind the back - cuffed, arrested, restrained -, a flag. */
export const CUFFED_COLUMNS = ['cuffed', 'handcuffed', 'zipcuffed', 'arrested', 'is_arrested', 'restrained', 'detained'];

/** How the hands hold the weapon - `holstered`, `low_ready`, `high_ready`, `ads`, `ready` -, a word (`figures/personActions.ts` `weaponCode`). */
export const WEAPON_STATE_COLUMNS = ['weaponstate', 'weapon_state', 'weaponpose', 'weapon_pose'];
/** Hanging on a zip line, a flag (Deadlock). */
export const ZIPLINE_COLUMNS = ['zipline', 'on_zipline', 'ziplining'];
/** On a ladder, a flag, or a movement type that names it (`figures/personActions.ts` `climbColumn`; Counter-Strike's `moveType`). */
export const CLIMB_COLUMNS = ['climbing', 'is_climbing', 'ladder', 'on_ladder', 'movetype', 'move_type'];
/** Aiming down the sights, a flag: at the eye while it says so, carried at the ready else; where no weapon state word is held. */
export const AIMING_COLUMNS = ['aiming', 'is_aiming', 'isaiming', 'ads', 'is_ads'];

/**
 * The item in a person's hands, in the game's own words (Ready or Not's `item`: `G3A4`, `Tablet`, `None`): drawn in their
 * hands from the model pack's weapons and gadgets (`figures/heldItems.ts`), best first: a name that says it is held before
 * the plain `item`, which other tables have for what an event is about (Rainbow Six: `heldItem` beside it). `weapon` last, and not kept by
 * every load as the others are (`POSTURE_COLUMNS`): a table that names each soldier's gun there (Counter-Strike's) loads
 * it for its own reader, and a load for where people go leaves it out.
 */
export const HELD_ITEM_COLUMNS = ['helditem', 'held_item', 'activeitem', 'active_item', 'equippeditem', 'equipped_item', 'activeweapon', 'active_weapon', 'currentweapon', 'current_weapon', 'item', 'weapon'];

/** The columns that say what is fitted to the weapon in the hands, in the game's own names (`figures/heldItems.ts` `attachmentNames`). */
export const ATTACHMENT_COLUMNS = ['attachments', 'weaponattachments', 'weapon_attachments'];
/** Whether the weapon's lamp is on, a flag (`figures/gunBeams.ts`). */
export const WEAPON_LIGHT_COLUMNS = ['weaponlight', 'weapon_light', 'flashlight_on', 'flashlighton'];
/** Whether the weapon's laser is on: 1, or 2 for one only night vision sees. */
export const WEAPON_LASER_COLUMNS = ['weaponlaser', 'weapon_laser', 'laser_on', 'laseron'];

/** Every one of them: what a reader asks of the columns left in the files (`data/columnWant.ts`), and what a load keeps. */
export const POSTURE_COLUMNS: readonly string[] = ['stance', 'posture', 'pose', 'lean', 'leaning', 'peek', ...CROUCH_COLUMNS, ...PRONE_COLUMNS, ...DOWN_COLUMNS, ...AIR_COLUMNS, ...GROUND_COLUMNS, ...SURRENDER_COLUMNS, ...CUFFED_COLUMNS, ...WEAPON_STATE_COLUMNS, ...AIMING_COLUMNS, ...ZIPLINE_COLUMNS, ...CLIMB_COLUMNS, ...BEHAVIOUR_COLUMNS, ...MOVE_STYLE_COLUMNS, ...HELD_ITEM_COLUMNS.filter((c) => c !== 'weapon'), ...ATTACHMENT_COLUMNS, ...WEAPON_LIGHT_COLUMNS, ...WEAPON_LASER_COLUMNS];

const NAMES = new Set(POSTURE_COLUMNS);

/** The columns of a table a person's stance is read from, as the table spells them. */
export function postureColumnsOf(columns: readonly string[]): string[] {
  return columns.filter((c) => NAMES.has(c.trim().toLowerCase()));
}
