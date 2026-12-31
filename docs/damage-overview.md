---
title: Damage overview of a unit
parent: Replay
nav_order: 7
---

# Damage overview of a unit

In **Match** replay, click a unit to open its card, then press **Damage** on the card. The number on the button is how many damage events the unit took. A window opens at the right of the view. It shows how the unit was damaged, and it works in every game whose recording holds damage.

## What it shows

- **Taken / Dealt**: the damage the unit took, or the damage it did to others.
- **This unit / Every <type> in the loaded matches**: only this unit, or every unit of the same vehicle or ship type in all loaded matches added together.
- The first line counts hits, fires, floods and bleeding apart: *83 hits, 5 fires, 1 flood*, with the damage they did and how much of it came from fire or flooding.
- **By type**: each kind of damage (penetration, hit, no penetration, explosion, torpedo, fire, flooding, bleeding...), with a count, the damage where the recording has it, and the seconds a fire or flood lasted. This list is also the legend and the filter: click a type to hide or show it everywhere in the window.
- **By part hit**: the part or module that was struck, such as *hull side*, *citadel* or *head*.
- **By enemy** (by target when showing Dealt): who did the damage, with their vehicle and the weapons or rounds they used. One enemy is one line, however many vehicles or rounds they used. *Not known* means that the recording does not say who it was.
- **Modules now**: each module's state at the playhead (OK, damaged, destroyed, burning, flooding). It changes as the replay plays. Equal modules in the same state share a line (*Turret ×3*). Where a local model pack has the unit's damage model, the full module list comes from it.
- **Knocked out and working again**: when the unit could not drive and when it could not shoot, for how long, and which part kept it from it (track, engine, transmission or driver; gun breech, barrel or gunner). Below it every part that was knocked out, by whom, and when it worked again. A part still broken at the unit's death says so. Where the recording does not follow the unit's parts, the section says that instead of showing an empty list. Under the parts come its fires and floods: where on it, how long, how much damage each did, and who caused it where the recording names them.
- **Timeline**: dots are hits, striped bars are damage over time, orange bars are the times in which a part was out (the green end is the moment it worked again), ✕ is the unit's death, the white line is the playhead. Click it to jump to that time.
- **Every event**: one line for each hit, fire, flood, death or bail-out, showing when, the kind, the damage, who did it, with what, where it struck and which modules it damaged or destroyed. *Works again* lines tell when parts were repaired or a crew member took over. Click a line to jump there. Events later than the playhead are dimmed.

**Fire, flooding and bleeding** are always striped (orange, blue, dark red), in the list, in the timeline and on the modules. They never look like an impact. A fire's attacker is shown in italics when the recording does not name one and it comes from the hit just before the fire started. A kind marked `*` was worked out by the viewer, for example from the round's type, because the recording does not state it.

The window starts with one line such as *Not in this recording: how much damage, modules*. That line names everything the game's data does not carry. Nothing is made up to fill those gaps.

The card that opens when you point at a **hit mark** on a figure also shows that one hit's damage, kind, part and modules: the crew and parts it knocked out, those it damaged with what they had left, and the shell's speed - recorded, measured from its path, or *not recorded for this hit*.

The **unit card** in the replay says the same for the moment: *Cannot drive*, *Cannot shoot*, what is out now, and for a few seconds what works again.

After its death the card says **what killed it** in one sentence, *What killed you* for your own: *Ammunition hit by X (T-90M), with 3BM60, from 1.2 km, 4 s after the first hit*. It holds only what the recording says: without a named killer there is none, a hit that merely came shortly before is not given as the cause, and a distance is there only where both places are known at that moment. For DCS recordings, which do not say what a weapon hit, it adds that this was worked out from the flight paths, and the distance is how far the weapon flew.

## Per game

| Game | Shows | Not in the data |
|---|---|---|
| War Thunder | every hit with the part struck, outcome (penetration, no penetration, ricochet, critical, kill), round, the crew and parts it damaged with what they had left, and when each worked again (replays converted with the newest converter: nearly every player's vehicle in a server replay, only your own in a replay your game saved); the shell's speed for some hits; fires with the burning module from start to end; bail-outs; deaths with the killer's weapon | hit points (the game has none); parts and repairs of the other vehicles in a replay your game saved |
| DCS World (Tacview converter) | every damaging weapon, its type (missile, bomb, shell), the shooter and their aircraft, where on the unit; crashes, ejections, deaths | how much damage, parts, modules, repairs, fires; the weapon's speed is measured from its path |
| World of Warships | for every ship which turret, engine, steering gear or torpedo tube was out and when it worked again; each fire and flood with its place, how long it lasted, its damage and mostly who caused it; each shell's impact with the point on the ship, the ship's damage and health left joined onto the impact of that moment, the recording player's dealt damage, deaths | which shell broke which part, a shell's speed; in tables made before the converter's damage fields: hit kind, part, fires and floods (see the converter's notes) |
| CS2, Valorant, Rainbow Six, Deadlock | each hurt with attacker, weapon, body part, damage and health left; grenades as explosions; molotov fire as one span | modules |
| Dota 2 | each hurt with attacker, ability, damage and health left | parts, modules |
| Arma (OCAP) | hits and kills with the shooter and weapon | how much damage, parts |
| World of Tanks | each shell with its shooter, damage and health left; for your own tank (converter 0.8 or newer) which track was off and for how long, and which other parts and crew members were hit | names of the parts other than the tracks and the crew members' roles (the replay has a number); parts and crew of all other tanks |
| Squad | each hit on a vehicle or soldier with its damage and the health left, worked out from the health before and after; fires, with how long and how much they took; who sits in the vehicle | parts; who fired, where the recording does not name them |
| Arma Reforger (3DHeat's recorder) | who hit whom with what and from which vehicle, the hit zone, parts of a vehicle damaged, out and repaired, fires and bleeding, who sits where. Written after the recorder's own format; no real recording has been tried yet | ammunition names where the game gives none |
| IL-2, other converters | each hit the victim's rows hold, with what they carry | depends on the converter |

## For converter authors

A converter fills the overview by writing these optional columns on its event rows: `damageKind` (one of the kinds above), `damagePart`, `damagedParts` / `destroyedParts` (comma lists), `damagedHealth` (the per cent each damaged part had left, in the same order), `damagedFrom` (`health`: the unit's parts are followed, so a hit that lists none damaged none), `crewDamaged`, `shellSpeed`, `damage` or `value`, `health`, `other` (the attacker on a victim's row), `weapon`, `ammoName`, `hitLocalX/Y/Z`. Fires and floods are rows `fire_on` / `fire_off` and `flood_on` / `flood_off` on the burning unit, with `fireId` / `floodId` and `firePart` / `floodPart`. Damage ticks of a fire or flood may also come as `hurt` rows with `damageKind` set to `fire` or `flooding`. The viewer adds them into one span. A part's own changes are rows `module` on its unit, with `partName`, `moduleState` (`damaged`, `out`, `repaired`, `destroyed`) and `partHealth` (0 to 1).
