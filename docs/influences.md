---
title: What affected a shot
parent: Replay
nav_order: 10
---

# What affected a shot

Things that made a shot or a spell better or worse at that moment, where the recording holds them. For example an
upgrade that tightens the spread, a consumable that was running, a gunner who was knocked out, crouching, being
flashed, or a hero's slow. The **shot card** lists them under **What affected this shot**. Each line shows a sign,
the name and the size in the game's own numbers ("Spread 7 % tighter"). The sign is ▲ when it helps, ▼ when it
hinders, ◆ when it does both, and ● when the recording does not say which (crouched, leaning). Where the
recording gives a strength (stamina, suppression, G), the line shows it ("Stamina 60 %"). A line also shows who caused it where someone did. A
second list shows what the target had against shots fired at it. The **unit card** in the replay lists what is on
the unit at the current moment. In World of Warships, for example, Concealment
System Modification 1 makes shells fired at the ship spread 5 % wider.

Nothing is guessed. A line is either something the recording says, or something that follows from it plus the
game's own values read from your install. When the game gives no number, the line says so. When a game's recordings
hold nothing of this kind, the card says so and names what they leave out. A match converted before its converter wrote influences says **Not recorded for this match**, never that
nothing affected the shot: convert it again to get them. A match whose converter read it and found nothing on writes an
empty side file (World of Warships 0.16.0, War Thunder 0.14.0, World of Tanks 0.8.0 or later): its card says
**Nothing in the recording affected this shot**, with what the recordings leave out.

**Spread with and without.** Where something that was on changes the spread by a known amount (World of Warships
first), the volley shows the spread across the line of fire three ways, never mixed: **from the gun** (the game
files), **with what was on** (the gun's spread times the game's factors of the shooter's influences and of the
target's on shells fired at it: worked out, not measured), and **measured** (the farthest shell end of that volley
from its centre). In the replay a second, violet dashed ellipse beside the gun's amber one shows the spread with
what was on. Influences on the spread without a known size are named but left out of the sum.

**At the figure.** The labels of the followed and the selected unit, and of the three nearest units in view, have
a last line with what acts on the unit now: up to three signs with names, its own influences first, then "+n" for the
rest ("▲ Aiming Upgrade  ▼ Concealment"). The other labels leave it out, so a crowded scene stays readable. Where the
strength changes from moment to moment (stamina, suppression), the line and the unit card show the value at the
playhead. An aircraft pulling 4 g or more shows **High G** with the most it pulled in that turn, worked out from its
own track. The line is the label field **What acts on it**; turn it off in the label settings like any other field.

**On the timeline**, along its upper edge, a small mark where something that comes and goes began for the followed
or selected unit (a consumable, damage, a hurt crew member, a status): blue where it helped, vermillion where it
hindered, grey otherwise. Fitted items and states that change every second (crouched, scoped) are not marked.

**With and without.** The volleys' summary lists each influence that was on at some of the volleys and off at
others: how many volleys each way, their hits and the hits expected. It counts, it does not weigh: a few volleys on
one side say little, and with fewer than 10 judged volleys on either side the line says it is too few to tell anything. A choice above it shows only the volleys with, or only those without, one of them. It changes
the volley list and the summary, not the heat.

Influences are kept apart from the match's positions and events. They never add to the heat, the event lists or the
row and event counts, and they are read only when a card or line asks for them.

## Per game

| Game | Shown | Not in the recording |
|---|---|---|
| World of Warships | upgrades, signals and commander skills that change the main battery's spread, reload, range or turret speed; the spotter plane and the reload booster while they work; a map's or mode's buffs that change the main battery, while the ship had them, a main turret out of action or destroyed until it works again, and a commander skill's triggered part while it was on for ships with exactly one such skill that is on or off (converter 0.16.0, not released yet); Concealment System Modification 1 on shots fired at the ship | a skill's triggered part on ships with several trigger skills or one that counts up (the replay packs them into one number not worked out yet), combat instructions |
| War Thunder | (converter 0.14.0, not released yet) a hurt or knocked-out gunner, machine gunner, loader or commander; a damaged or knocked-out gun, turret drive or optics, until it works again; each life on its own. Directions as the game's makers state them | crew skill and level; how much a hurt part changes the aim or the reload; the spread while moving (the speed at each shot is in the table); consumables |
| CS2 | in the air (worse aim), crouched, shift-walking, scoped, flashed (you see less, the weapon is unchanged): from what every converted demo holds, good to an eighth of a second. With CS2 converter 1.16.0 (not released yet) and the game installed, the shot card also shows how wide each shot's spread was and why: standing or crouched, scoped, in the air, the shots before it, and the rest (moving and other things) | how much a hit slowed the player |
| World of Tanks | (converter 0.8.0, not released yet) a crew member of your own tank hurt or knocked out until he is back; the aiming circle the game drew, measured, is in the table (`aimRadius`) | which crew member it was (so not what it changed); damage to the gun, turret ring or optics; stun; equipment, consumables, crew skills; anything of other tanks; the spread while moving |
| Dota 2 | what is on a hero, from when to when and by whom: stunned, silenced, disarmed and the like (rooted and slowed stand as signs at the hero), and the effects of abilities, items and auras that change cast range, cast time, cooldown, spell or attack damage, attack speed, accuracy or damage taken. The size comes from your own install's hero catalogue; without a catalogue the states show without a size | an effect whose size grows with stacks shows without a size; who caused a state when several players acted at the same moment |
| Deadlock | the same for abilities, items and auras, with fire rate, reload, spread, weapon and spirit damage. Exact effects need a match converted by a reader that writes `effectId`; older files show the states and only a few sizes | stacks and effects without a name in the game's files |
| Rainbow Six Siege, VALORANT, League of Legends | nothing yet: the files read today hold no such state on a person | flashed, slowed, stunned, buffs and items |
| Ready or Not | crouched, leaning, aiming through the sights, flashbanged, gassed, tased, pepper-sprayed, stunned, wounded, reloading: read from what the files already hold | stamina, bleeding, recoil and sway; how much a stun or a wound changes the aim |
| Squad | crouched and prone, bipod down (the makers say: the sights line up faster), aiming through the sights, bleeding, a bot's stamina (from the match's side file, Squad reader 0.10.0). Files of an older reader: stance and sights only, no direction | suppression, a player's stamina and held breath, recoil and sway: the player's own PC works them out |
| Arma Reforger | crouched, prone, leaning, sprinting, aiming through the sights, weapon rested or on its bipod, reloading, wounded, bleeding, stamina; for AI also suppression: read from what the recorder writes | recoil and sway, suppression of a player; in which direction or how much a state changes the aim |
| Arma 3 (OCAP) | nothing: the file says alive, unconscious or dead and which vehicle, no more | stance, stamina, suppression, wounds, resting the weapon |
| DCS World, IL-2, other Tacview files | turns of 4 g and more with the most that was pulled, from the recording's own G value where it has one, else worked out from the track (then marked so) | damage to single guns, sights or controls: a unit's life is one number; the wounds of a crew |

The shot card lists what a game's recordings leave out under what it shows ("Not in this game's recordings: …"), so a missing line never reads as "nothing affected it". Where a game's recordings hold none of it, the card says so in one line.

4 g is a line drawn by 3DHeat, not by a game. An effect the game's makers do not state is shown without a direction.

## For converter authors

Influences go into a **side file**, never into the main table: `<match>.influences.parquet` beside the table, or
the member of role `influences` inside the match's `.3dheat` (listed in its manifest like the other side tables;
`selfCheck.influences` in the match document names it). One file per match, so a match is still one `.3dheat`.

- **Same time base and unit keys as the main table**: `time` on the table's clock, and the table's unit columns
  (`player` or `name`, `entity`, `team`, `vehicle`; the viewer finds the unit by the main table's person column).
- **The row format's version** in the parquet metadata: key `heat3d.influences.version`, value `4`. A newer version
  than the viewer knows is not read.
- One row per influence, per unit and per span, `event = "influence"`, with these columns:

| Column | Type | Meaning |
|---|---|---|
| `inflId` | text | a stable id: the game's own where it has one (`PCM006_MainGun_Mod_I`, `gunner_dm`), else a shared id from the list below. The viewer translates by this id. |
| `inflName` | text | the game's own English name, for display when the id is not in the viewer's list |
| `inflKind` | text | `upgrade`, `skill`, `signal`, `consumable`, `instruction`, `equipment`, `damage`, `crew`, `movement`, `stance`, `scope`, `recoil`, `status` (flashed, stunned, slowed, bleeding, suppressed), `load` (G, stamina) |
| `inflEffect` | int8 | +1 helps, -1 hinders, 0 the game does not say (crouched, leaning) or it does both. Never required to be +1 or -1. |
| `inflWhat` | text | what it changes: `spread`, `sigma`, `reload`, `range`, `aimTime`, `recoil`, `traverse`, `shellSpeed`, `sight`, `handling`, `speed`, `sway`, `castRange`, `castTime`, `cooldown`, `spellDamage`, `attackDamage`, `attackSpeed`, `attackRange`, `missChance`, `manaCost`, `noCast`, `noAttack`, `noItems`, `damageTaken` (with `inflOn = incoming`), `grip`, `weight`, `drive`, or empty when unknown. A row may also be split into one row per changed quantity, same `inflId`. |
| `inflFactor` | float | the size as the game multiplies it (0.93 = 7 % smaller). Empty when the game's value is unknown. |
| `inflAdd` | float | the size where the game adds instead (sigma +0.1). Empty otherwise. |
| `inflUnit` | text | the unit of `inflAdd` or `inflLevel` in the game's own terms: `sigma`, `s`, `km`, `deg`, `%`, `g`, `stacks` |
| `inflFrom` | float | start, on the table's clock (= `time`). The match start for things fitted before the battle (upgrades, signals, skills). |
| `inflTo` | float | end. **Empty = open**: still on when the unit died or the file ended. |
| `inflLevel` | float | the current strength where it changes during the span (stamina 0-1, G, suppression 0-1, duck 0-1). Either one row per step (same `inflId`, consecutive spans), or empty with `inflColumn` naming the per-frame column that holds it. |
| `inflColumn` | text | the table column that carries the changing value (`duck`, `stamina`, `g`), when steps are not written |
| `inflBy` | text | who or what caused it: a player, a hero/ability id, a tower or creep (`badguys_tower1_top`), the map. Empty when it is the unit's own (an upgrade, a stance). |
| `inflBySlot` | text | the causer's `slot` or entity as in the table. Empty when no player caused it. It decides the colour (friend or foe). |
| `inflOn` | text | `own` = it changes this unit's own shots (default); `incoming` = it changes shots fired at this unit |
| `inflSource` | text | `recorded` (the file says it) or `worked` (recorded state plus the game's own values) |
| `inflSeconds` | float | racing only: lap time it cost (+) or gained (-) over the span, or over the whole lap for an open span. Empty when nobody can say. |
| `inflSecondsSource` | text | `simulated` (a lap simulation with the game's own values) or empty |
| `inflSizeSource` | text | where the size comes from: `recorded`, `game-files`, `developer` (a direction the game's makers state in public notes, no file gives it: then `inflEffect` only, never a size), or empty (no size) |

Shared ids for states without a game id: `moving`, `airborne`, `crouched`, `prone`, `leaning`, `sprinting`, `walking`,
`scoped`, `ads`, `deployed`, `burst-recoil`, `flashed`, `stunned`, `slowed`, `bleeding`, `suppressed`, `low-stamina`,
`high-g`, `turning`, `stamina` (inflLevel 0-1, steps of 0.1), `wounded`, `gassed`, `tased`, `peppered`, `reloading`, `crew-hurt`, `gun-damaged`, `optics-damaged`, `turret-drive-damaged`; racing: `abs`, `tc`, `drs`, `push-to-pass`, `pit-limiter`, `standing-water`, `car-ahead`, `fuel`,
`tyre-temp`, `tyre-pressure`, `tyre-wear`, `track-grip`.

- Write only what the file says, or what follows from it plus the game's own values. Leave out anything unknown.
- An empty `inflTo` means the state was still on when the unit died or the file ended. The viewer ends it at the
  unit's death: a soldier who dies crouched is not crouched after the respawn. Only fitted and learnt kinds
  (`upgrade`, `skill`, `signal`, `equipment`) stay over a death and into the match's later rounds; every other kind
  ends with the life or the round.
- One item that changes several things gets one row per thing, all with the same `inflId` and span. The viewer joins
  them into one line.
- Fitted items (upgrades, signals, skills) get one row per item per unit, from the match start, with `inflTo` empty.
- `selfCheck.influences` in the match document counts rows per `inflId`. Its `notRecorded` lists what the game has
  but this file does not hold.
- The Python helper `tools/extractor-kit/check/heat3d_influence.py` gives the columns, spans and the check. Copy it
  with `sync_check.py --influence <package>`.
- In a load of several matches, each match's side file is read for that match only. Recordings of one match merged
  together are joined per unit: the same span from two recordings is one line.
- Games whose files already hold such spans in rows of their own get an adapter in the viewer
  (`registerInfluenceSource` in `src/influence/types.ts`) instead of a second conversion.
