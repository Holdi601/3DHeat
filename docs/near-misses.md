---
title: Near misses
parent: Replay
nav_order: 9
---

# Near misses

A near miss is a shot that missed someone by a little: it flew past them, over them, landed in front of them, or
hit cover just before them. The converters write one `nearmiss` row per shot and per person or vehicle it passed.
Shots from your own team never count.

## On the map heat

On the Heatmap tab, open the **Filter** page. The section **Narrowly missed** appears when the data holds near misses.

- **Heat from near misses**: tick it and the heat shows only the near misses (and the hits, if you pick that below).
  Untick it to see all rows again. When none of them is in view, the camera goes to them; **F** frames them while it is on.
- **Show heat at**: **Target** (where the one who was missed stood), **Shooter** (where the shot came from), or
  **Impact** (where the shot landed: shots that hit the ground short of the target, or cover in the way).
- **Closer than**: only misses that passed closer than this. It starts at the game's own "near" (the table below) and
  goes up to the converter's far limit.
- **Count**: **Situations** (default; a burst of shots at one person counts once) or **Shots** (every shot counts).
- **Show**: **Missed** (only near misses), **Under fire** (near misses and hits together: where people were shot
  at), or **Missed vs hit** (warm where more shots missed narrowly, cool where more hit).
- **Also people the shot passed by chance**: shown when the data has misses near people who were not the shot's target.
- Under it, one sentence says how far shots usually pass by, for example *Usually 0.8 m too low* or *60 % of the
  misses land short, usually 12 m in front*, with the median, the middle half, a small histogram and the far limit
  the misses were counted up to. The far limit shapes the median: misses further out are not in the data.

The **Event type** filter has its own kind, **Narrowly missed**. Click a hot spot: the pick card's **Miss distance
here** gives the median and mean miss distance of the near misses at that place, so you can see where shots go wide.

A burst counts once as soon as one of its shots passed closer than the distance you set, at its closest shot. A hit
counts once too, however many rows the game writes for it. It stands where the target was, or where the shooter was:
the place written on the hit (`attackerX..`, `fromX..`), else the shooter's nearest sample within 5 seconds. A hit
whose place is not known is left out.

Only the heat's copy of the rows moves when you pick a place: the replay, the tracks and every analysis keep theirs. It works for every load,
also one the desktop app's core holds because it is too big for the page: the same near misses, counts and picture as a small one.
It is drawn as Heat, Team heat or Difference, not as line heat, not in the Match tab and not over ready-made heat tiles.

## On the unit heat map

On the Vehicles tab (the heat on a vehicle or a person), the **Display** page has a switch **Hits / Narrowly missed /
Both** at the head of the look section. Near misses are drawn round the figure, in its own frame (they turn with the
hull, like the hits), at their true distance, each kind in its own shape and colour: a sky-blue diamond where a shot
passed beside, a purple pyramid pointing up where it passed over, a blue one pointing down where it passed under, a
yellow cube where cover stopped it, and an orange ring flat on the ground where it landed short. Hits stay flat discs on
the surface, so a miss never reads as a hit; the colours stay apart for the common kinds of colour blindness, and the
shape alone tells the kind as well. Where many passed the marks are bigger and less see-through. A legend over the view
names the kinds the unit has and how many of each are drawn. A miss is never painted on the armour. The camera frames
them too. The **Filter** page has a **Miss distance** range for them, and its picks of matches, shooters, weapons and
the area hold for them as for the hits.

The **Analyse** page has **How far shots pass by**: the sentence and histogram for this unit, then the same per
distance band (for example *Usually 1.1 m too low, at over 800 m*), weapon, shooter or unit.

## In the replay

**Display → Near misses** (off by default) draws, for three seconds after each near miss, a line from the shooter to
the point where the shot came closest and a cross there, where the converter writes that point (`closeX..`); otherwise
a line to the one missed and a ring there as big as the gap the shot passed by, at the height it passed. A shot that
landed short gets a line to its impact and a cross. The jump arrows have a kind **Near misses** of their own. Near misses are
left out of the event list and of "All" unless you tick them there.

## Per game

Each converter writes misses up to its far limit and states the smallest distance it can honestly claim.

| Game | "Near" (default) | Far limit | Accuracy | How |
|---|---|---|---|---|
| CS2 | 0.5 m from the body | 2 m | about 0.1 m (8-tick samples, 0.06 s lag rewind) | every bullet's recorded line against the head and body capsules; walls from the map's level (`cover`) |
| War Thunder (ground) | 2 m from the hull box; short: 5 m on the ground | 10 m; short: 25 m | about 1.6 m (the gun line's fitted spread) | shell lines from hull and turret angles with the shell's drop (calculated); short and over from the install's ground |
| World of Warships | 30 m from the hull (or within the dispersion ellipse's minor radius) | 150 m | about 14 m (recorded hits off the fitted hull box, p50 4 m) | each shell's recorded end; HE within its splash radius counts as "could have splashed" |
| World of Tanks | 2 m from the hull | 10 m past it, 25 m for a shell that landed | 0.5 m (404 recorded hits: 19 of 20 within 0.4 m of the tank's box) | every shell's recorded start, velocity and end against the tanks' recorded places (one middling size for all tanks) |
| DCS (Tacview) | shells 10 m from the airframe or vehicle, missiles, bombs and rockets 50 m | shells 50 m, the others 200 m | 5 m (a sample every quarter to half second) | every shell, missile and bomb is an object of the recording: its own path against every enemy's at the same moment (calculated between the samples) |
| Arma 3 (OCAP) | bullets and gun rounds 3 m, rockets, shells and grenades 10 m | 15 m, 50 m | 2 m (one place a second) | the recorded end of each shot; the line from the shooter to it is calculated |
| Squad | bullets 0.5 m from the body, rockets and shells 10 m | 2 m, 50 m | 0.3 m (shots meet the persons they struck within 0.11 m to the side) | players: every shot's recorded muzzle and end; bots: the demo has their muzzle and direction only, so a row is written only where the way was open (below) |
| DCS and IL-2 (3DHeat's own recorders) | shells 10 m from the airframe or vehicle, missiles, bombs and rockets 50 m | shells 50 m, the others 200 m | 5 m | as for DCS: the recorded path of every shell, bomb, rocket and missile |
| Arma Reforger (own recorder, not released yet) | bullets 1 m, rockets, grenades and shells 10 m | 10 m, 50 m | 0.5 m | every projectile's recorded place in every frame; what it flew in its last frame is worked out |
| Ready or Not | 0.5 m from the body | 2 m | about 0.2 m (120 Hz rows, network positions) | each round's path (closest pellet for shotguns) against body capsules; walls from the level where installed (`missLevel` 1), else not checked (`missLevel` 0) |
| Others | per converter docs | per converter docs | | |

In a **DCS** recording a shell "came down" where its last sample stands; one that vanished at a unit struck it. The
recording says nothing of trees or buildings. The rows come from the converter (`tools/acmi-to-parquet.mjs`), and the same
ones appear when you open an `.acmi` file as it is.

A **Squad** demo holds no walls, and about half of what bots fire ends in cover. A bot's near miss is therefore written only
where its way was open: people walked along all of it during that match, or the same bot wounded that person within the same
second. The other shots are counted (`wayUnknown`), not shown, so real near misses through a window or over a roof are missing.
The rows are marked as worked out and as not checked against walls. Vehicles are not covered, their sizes are not in the demo.

In an **Arma 3** recording the rows appear by themselves when you open it. A bullet carries no weapon there, so
those rows name none (rockets, mortar shells and grenades do). Kneeling and lying are not recorded: a body counts as standing.
Recordings of the first OCAP hold no heights, so they only tell the shots that came down near someone, and their lines are
drawn level with the one missed. Smoke, flares,
stun grenades and practice rounds are left out.

### Walls

A near miss needs a free way to the one it passed. Who says that it was free differs:

- **The recording itself**, where it holds the shot's way or its end: World of Warships, World of Tanks, DCS, IL-2, Arma 3 and
  Arma Reforger. A shot that struck a wall ended there. No level is needed. Only a stretch past the last recorded place can be
  unknown (a bomb between two samples): those rows say that walls were not checked (`missLevel` 0).
- **The level**, where the recording holds the direction only: CS2, Ready or Not, War Thunder.
- **Neither**: a Squad bot's shots, see above.

A level does not judge better than the recording. Tried on Arma 3's own maps, it called 30 % of the bullets blocked that the
game had recorded as flying on: the shooter's place is written once a second only.

## For converter authors

One row per shot and per person or vehicle it narrowly missed, `event = "nearmiss"`, on the victim's row:

| Column | Meaning |
|---|---|
| `x`, `y`, `z` | where the victim was at the closest approach (the impact, for `short`) |
| `other` | the shooter |
| `fromX`, `fromY`, `fromZ` | where the shot came from |
| `weapon`, `ammoType`, `calibre` | what was fired |
| `missKind` | `beside`, `over`, `under`, `short` (struck the ground before the target), `cover` (stopped by the map first) |
| `missRole` | `target` or `bystander` |
| `missDistance` | metres: the gap between the path and the body or hull (never 0: that is a hit); `short`: from the edge to the impact; `cover`: the gap the path would have had |
| `missRight`, `missUp`, `missFwd` | metres from the target's centre in its own frame where the path came closest (for `short` the impact) |
| `missPassUp` | `short` only: how far over (+) or under the centre the path would have passed |
| `impactX`, `impactY`, `impactZ` | where the shot ended, where known |
| `closeX`, `closeY`, `closeZ` | the point of the path closest to the victim (world, the data's axes), where known: the replay's mark stands there |
| `missCalc` | 1 the converter's model of the path, 0 recorded by the game |
| `missLevel` | where written: 1 the path was checked against the level's walls, 0 not (no level installed, or the last stretch of its way is worked out) |
| `burst` | one shooter's shots at one victim close together; without it the viewer groups by shooter, victim and a gap (CS2 1 s, War Thunder 4 s, World of Warships 8 s) |
| `missNear` | the game's own "near" as a share of its threshold (0..1); for games not in the table the viewer takes its "near" from it |

The direction words come from `missKind` (`over` too high, `under` too low, `short`, `cover`) and, for `beside`, from
the larger of `missFwd` (in front, behind) and `missRight` (right, left).
