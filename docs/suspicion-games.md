# Suspicious play: the games beside CS2

The detector ([suspicion.md](suspicion.md)) reads more games than Counter-Strike 2. Each game is a module in
`src/suspicion/games/<game>/`: it turns the converter's table into the detector's match. The generic aim,
information and movement signals then run on it, and the module adds checks only that game allows.

A check that finds something the game's own numbers do not allow names what else explains it: **a bug in the game, a
gap in the recording or a changed game file**. War Thunder, DCS World and IL-2 work out penetration, reloads and missiles
on their servers, so a bug, a gap in the damage model or in the recording is about as likely as help. These checks add
little on their own.

## What it needs

| Game | Replay | Also read, from your machine |
|---|---|---|
| War Thunder | `heat3d-wt-replay` 0.5.0 or newer (server replays: every player's camera and turret) | the battle's level (ground, for line of sight), the ranges catalogue (`heat3d-wt-ranges`: shells, penetration tables), the local model pack (armour plates) |
| DCS World, IL-2 | Tacview recordings converted to `.3dheat` | the ranges catalogue (missile top Mach, G limit, range) |
| World of Warships | `heat3d-wows-replay` newer than 0.15.0 (volley rows, `salvo`): every ship near the recording player | - |
| World of Tanks | `heat3d-wot-replay` newer than 0.7.0 (`salvo` rows): the recording player's own shots | - |
| Dota 2 | `dota-replay` table with its `units` sidecar | - |
| VALORANT | Riot's esports game files (`val_<id>.json.gz`) | - |
| Rainbow Six Siege | `r6-replay` | - |
| Squad | `squad-demo` | - |

The detector reads these files the way the viewer does: through its own server (the levels folder, `ranges` and the
model packs). A check that needs a missing piece is left out, and the match says which pieces were missing.

## The checks

**War Thunder** (the game's own players, who fill battles up, are never judged and never compared with; they still count
as enemies and as their team's eyes)

- `wt.turret`: the gun keeps following an enemy who is hidden behind terrain.
  - No one on the team could see that enemy, or had seen, heard or had them marked just before.
  - It watches the gun, not the camera (players turn the camera freely to look around).
  - Enemies still near their spawn do not count.
- `wt.lead`: a first round hits a far, crossing target that needed a large lead.
  - Realistic battles only (arcade shows a lead marker).
  - It is judged against everyone's first-round hits.
- `wt.leadAir`: an aircraft's first burst hits a far aircraft crossing its line of fire, where the burst needed a
  large lead (3D). Realistic and simulator battles only; judged against every pilot's first hits.
- `wt.leadNaval`: the same for a ship's first salvo at a far, moving ship. The ships' own fire control helps
  legitimately, so it counts little alone.
- `wt.pen`: a round got through more steel armour than it can.
  - Kinetic rounds: against their own penetration table at that range.
  - Shaped charges (HEAT, HEAT-FS, guided missiles): against their jet's penetration, which is the same at any range
    (read from the user's install into `levels/warthunder/wt-heat.json`, local only; without it they are skipped).
  - The armour is the struck plate's line-of-sight thickness.
  - It uses only rounds the converter names by their kill.
- `wt.reach`: a hit from farther than the shell flies.
- `wt.shell`: a shell arrives faster than its drag allows.
- `wt.reload`: two cannon shots come closer together than the best crew can load.
- `wt.traverse`: the turret turns faster than its drive while the hull keeps still.

**World of Warships and World of Tanks**

Shells fly for seconds, so a gunner has to judge where the target will be. The converters work out for every volley where
the target would have been on its course (the exact lead) and where it really was.

- `volley.lead`: the share of volleys at a crossing target that were laid within a tenth of its length on the exact
  lead. Good gunners get there often, so only the share against everyone else's counts.
- `volley.turn`: the target turned or changed speed while the shells flew, and the volley was laid on where it really
  came to be, not on where it was heading. Guessing a turn is part of the game; being right nearly every time is not.
- Not judged: how the shells spread and hit (the server works it out), single shells of a ship, volleys where two
  targets were about as close to the aim, and the bots of co-op battles.

**DCS World and IL-2**

- `acmi.missileSpeed`: a missile at more than 1.6 times its top Mach (a dive adds speed: one recorded missile in a
  thousand reaches 1.5 times).
- `acmi.missileRange`: a missile flying more than three times its launch range (from high and fast they coast: one in a
  thousand flies 2.6 times).
- `acmi.missileG`: an air-to-air or surface-to-air missile turning 1.4 times harder than its G limit (one in a
  thousand: 1.24 times). Only the turn counts, not the motor's push.
- `acmi.g`: an aircraft holding more g than any pilot can, at a steady speed (other pilots' aircraft are put right by the
  network in small steps, which is no turn).
- `acmi.speed`: an aircraft faster or climbing faster than anything in the game.
- `acmi.jump`: an aircraft placed far away between two samples.
- `acmi.unseen` (DCS, information): a missile fired at an aircraft that nothing on the shooter's side could see.
  - Its target is the enemy aircraft the missile ended nearest (a hit or a near miss).
  - Known, and not counted: within 12 km (eyes), inside the shooter's own radar (its range from the catalogue,
    160 km where the catalogue gives none, 70 degrees either side of the nose), in reach of the target's own radar
    while the shooter has a radar warner, or in range of any radar of the shooter's side (AWACS 400 km, other
    aircraft by datalink, ground and ship radars; a unit the catalogue does not know counts as having one).
  - It counts as a rate against all pilots: servers that show enemies on the map, call-outs and missiles fired
    blind explain it too.

A missile's life time is not checked: the sims keep missiles flying after it.

**Dota 2** (fog of war worked out generously: every allied unit's day sight, no trees, no high ground)

- `dota.cursor`: the mouse follows an enemy hero who is in the fog.
- `dota.order`: spells and attacks on the ground right where a fogged hero stood. It counts as a rate against everyone's.
  Orders at a unit are left out (the game takes them only at what the team sees), and many clicks in a row count once.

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
- **DCS World**: eyes to 12 km, the aircraft's radar and radar warner, and every radar of its side (see
  `acmi.unseen`).
- **Other games**: no line of sight is read, so the information checks stay quiet there.

## Measured

False alarms on recordings taken as fair (local data, never part of the repository). "Up to" is the upper end of the
95 % range: how high the true share could still be.

| Game | Recordings | Players | 50 % or more | 10 % or more |
|---|---|---|---|---|
| War Thunder | 287 ground and naval battles (nearly all arcade) | 1,827 | 0 (up to 0.2 %) | 0 |
| World of Warships | 68 battles | 1,070 | 0 (up to 0.4 %) | 0 |
| Rainbow Six Siege | 200 professional matches | 869 | 0 (up to 0.4 %) | 0 |
| Dota 2 | 281 professional matches | 2,810 heroes played | 0 (up to 0.1 %) | 18 (0.6 %) |
| DCS World | 590 missions | 6,447 pilots | 0 (up to 0.06 %) | 0 |

What made-up help looks like in them, put into one player of one recording:

- **World of Warships**: one battle is too little. A gunner who lays 85 % of the volleys right comes out at 10 % or more in
  3 of 10 battles for the lead, and at 50 % or more in 2 of 6 for guessed turns, with 15 such volleys to judge or more. There
  is a reason: the best fair gunner of these battles laid 83 % right in one battle. Several battles of the same player say more.
- **Rainbow Six Siege**: 85 % headshot kills in one match are not found (0 of 40): a match has too few kills to say so.
- **Dota 2**: a player whose orders land on fogged heroes 60 % of the time comes out at 25 to 50 % nearly every time:
  one kind of sign alone is not allowed to say more. A mouse that follows fogged heroes is not found in one match (too few
  such moments).
- **DCS World**: the limits for missiles were set from 22,157 missiles of a part of these missions. No made-up help was
  tried.

World of Tanks, IL-2, VALORANT, Squad and War Thunder's realistic ground battles have not been measured this way yet: treat their numbers
with more care.

## Limits

- War Thunder replays keep only rounds that hit, so accuracy is not known.
- Scouting and spotting marks are not in the replays.
- The penetration check judges only rolled and cast steel. It leaves out composite armour, reactive armour and
  screens.
- Positions in Siege replays are rounded and jitter, so the speed and teleport checks are off there.
- The % is not checked against known cheaters: there is no labelled list. Tests on clean replays give the false alarms
  only.

## Not built (and why)

- **War Thunder, buildings as walls**: the levels have the buildings, but houses can be knocked down and the replay
  does not say which. A house used as a wall could call an enemy hidden who was in plain view through the rubble, so
  sight uses the ground only (a hidden enemy is hidden for certain).
- **VALORANT, line of sight**: there is no VALORANT map geometry to read (no extractor exists), and the match data
  has only a few samples a second.
- **Rainbow Six Siege, line of sight**: the levels exist, but walls, floors and hatches are destroyed during a round
  and the replay does not record it, and drones and cameras (which show enemies legitimately) are not in it either.
  "Knew too much" would be unfair there, so Siege keeps the aim and statistics checks.
- **DCS, own sensors in detail**: what a radar or pod really saw (locks, terrain masking, notching) is not in the
  recordings; `acmi.unseen` only asks whether anything could have seen the target at all.
