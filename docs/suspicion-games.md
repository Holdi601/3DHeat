# Suspicious play: the games beside CS2

The detector ([suspicion.md](suspicion.md)) reads more games than Counter-Strike 2. Each game is a module in
`src/suspicion/games/<game>/`: it turns the converter's table into the detector's match. The generic aim,
information and movement signals then run on it, and the module adds checks only that game allows.

A check that finds something the game's own numbers do not allow says **"a cheat or a game bug"**. War Thunder, DCS
World and IL-2 work out penetration, reloads and missiles on their servers. So a bug, a gap in the damage model or a
gap in the recording is about as likely as help. These checks add little on their own.

## What it needs

| Game | Replay | Also read, from your machine |
|---|---|---|
| War Thunder | `heat3d-wt-replay` 0.5.0 or newer (server replays: every player's camera and turret) | the battle's level (ground, for line of sight), the ranges catalogue (`heat3d-wt-ranges`: shells, penetration tables), the local model pack (armour plates) |
| DCS World, IL-2 | Tacview recordings converted to `.3dheat` | the ranges catalogue (missile top Mach, G limit, range) |
| Dota 2 | `dota-replay` table with its `units` sidecar | - |
| VALORANT | Riot's esports game files (`val_<id>.json.gz`) | - |
| Rainbow Six Siege | `r6-replay` | - |
| Squad | `squad-demo` | - |

The detector reads these files the way the viewer does: through its own server (the levels folder, `ranges` and the
model packs). A check that needs a missing piece is left out, and the match says which pieces were missing.

## The checks

**War Thunder**

- `wt.turret`: the gun keeps following an enemy who is hidden behind terrain.
  - No one on the team could see that enemy, or had seen, heard or had them marked just before.
  - It watches the gun, not the camera (players turn the camera freely to look around).
  - Enemies still near their spawn do not count.
- `wt.lead`: a first round hits a far, crossing target that needed a large lead.
  - Realistic battles only (arcade shows a lead marker).
  - It is judged against everyone's first-round hits.
- `wt.pen`: a kinetic round got through more steel armour than its own penetration table allows at that range.
  - The armour is the struck plate's line-of-sight thickness.
  - It uses only rounds the converter names by their kill.
- `wt.reach`: a hit from farther than the shell flies.
- `wt.shell`: a shell arrives faster than its drag allows.
- `wt.reload`: two cannon shots come closer together than the best crew can load.
- `wt.traverse`: the turret turns faster than its drive while the hull keeps still.

**DCS World and IL-2**

- `acmi.missileSpeed`: a missile far past its top Mach.
- `acmi.missileRange`: a missile flying far past its launch range.
- `acmi.missileG`: an air-to-air or surface-to-air missile turning harder than its G limit.
- `acmi.g`: an aircraft holding more g than any pilot can.
- `acmi.speed`: an aircraft faster or climbing faster than anything in the game.
- `acmi.jump`: an aircraft placed far away between two samples.

A missile's life time is not checked: the sims keep missiles flying after it.

**Dota 2** (fog of war worked out generously: every allied unit's day sight, no trees, no high ground)

- `dota.cursor`: the mouse follows an enemy hero who is in the fog.
- `dota.order`: attacks and spells aimed right where a fogged hero stood. It counts as a rate against everyone's.

**VALORANT, Rainbow Six Siege**

- `val.head`, `r6.head`: how often hits (or kills) are on the head.
- `val.wall`: how often hits go through walls.
- Both are judged against every other player loaded. Pro matches make a strong fair baseline.

**Squad**: the generic aim and movement checks on soldiers. Bots are left out.

## What the information model knows per game

- **War Thunder**:
  - line of sight over the level's ground (buildings and trees are not used, so a hidden enemy is hidden for certain);
  - team-mates' sight, as if called out 1.5 s later;
  - shots heard up to 1.5 km and engines up to 150 m;
  - in arcade battles, the game's markers on every enemy a team-mate sees.
- **Dota 2**: the fog of war as above, and team-mates' pings.
- **Other games**: no line of sight is read, so the information checks stay quiet there.

## Limits

- War Thunder replays keep only rounds that hit, so accuracy is not known.
- Scouting and spotting marks are not in the replays.
- The penetration check judges only rolled and cast steel. It leaves out composite armour, reactive armour, screens
  and HEAT.
- Positions in Siege replays are rounded and jitter, so the speed and teleport checks are off there.
- The % is not checked against known cheaters: there is no labelled list. Tests on clean replays give the false alarms
  only.
