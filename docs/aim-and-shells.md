---
title: Aim and shells
parent: Replay
nav_order: 8
---

# Aim and shells

In **Match** replay, click a ship to open its card, then press **Aim & shells**. The number on the button is how
many volleys the ship fired. A window opens at the right of the view. For each volley it shows where the ship
aimed, how the shells spread, and whether a miss came from the aim, from the target turning, or from bad luck.

In the view, the selected ship's volleys are drawn from the moment they are fired until a few seconds after they
land. To show every ship's volleys, or none, use **Display → Aim & shells** (*selected* by default). `Shift+H` hides them and shows them again:

- **Yellow cross and ellipse** on the water: the aim point, and where the game spreads the shells around it. Half of
  all shells land inside the inner ring.
- **Red outline**: the target where it was when the shells arrived.
- **Blue diamond**, joined to the outline by a dashed line: where the target would have been if it had kept its
  course and speed from the moment of firing. The dashed line is the target's own move.
- After the shells land, a **thin solid line** runs from the aim point to where each shell ended, with a small cross
  there. Its colour says where the shell went against the target (seen along the line of fire): **green** hit,
  **orange** short (came down before the target), **violet** over (came down behind it), **pink** beside (went past
  its side), **white** with a stem: hit another ship. The end is the replay's own where it holds one (all hits, and
  misses near the recording player); for the other shells it is where the shell's recorded target point meets the
  water along its fall (those lines are a little fainter).
- **Pale arcs**: each shell's flight from its gun to its end while it flies, faint afterwards for the newest volley.
- **Thick dashed blue arrow** with words such as *Aim 180 m further left, 90 m further*: from the aim point to where
  the aim should have been, the place the target's course and speed at the moment of firing led to (what the
  shooter could know). Along the range it points half the ship's height up its side: a shell aimed beyond the
  ship's middle still hits its side when it comes in flat (at close range by hundreds of metres), so an aim
  anywhere up the side counts as on. Parts smaller than a quarter of the target's length are left out; no arrow
  when the aim was on. Files without a lead point use the target's real place.
- **Solid is recorded, dashed is worked out**: the shell ends come from the replay; the ellipse, the lead diamond and
  the arrow are the model's. The window shows the colours and this rule above the volley list.
- **Volleys kept in the view** (in the window, 1 to 10, default 1): how many of each ship's last volleys stay drawn.
  A volley stays until that many newer ones were fired, at most a minute after its shells land. Older ones are
  drawn dimmer with their aim point, target and shell ends only; the newest keeps its ellipse and the arrow.

The view works out what it draws from the playhead alone. In a watch-together session every member sees the same
thing at the same moment.

## The window

- **Volleys**: one line per volley, with its time, target, hits out of shells and a dot (green: good aim, yellow: a
  bit off, red: off). Click a line to jump there. Without a click, the window follows the newest volley at the
  playhead.
- The **verdict** in one sentence, for example *Your aim was off by 240 m (too short)*, *Your aim was right for
  where the ship was going, but it turned away (35°) while the shells flew*, or *Your aim was good. The spread was
  bad luck: 0 of 12 hit, 3.4 would on average.*
- **Hits against the expected**: how many hit, how many hit on average with this aim and spread, and how many with
  a perfect aim (the target's middle).
- **Seen from your guns**: the volley in the upright plane at the aim point. It shows the ellipse with the rings that
  half and nine in ten of all shells fall within, each shell where the game sent it, and the target as the band a
  shell had to pass through to strike it.
- **For experts**: aim quality (hits with this aim over hits with a perfect aim), the aim's error against the target
  and against its course, the target's own move, the luck and grouping percentiles, the ellipse's size and sigma,
  the fall angle and flight time, how many shell ends the replay holds, and how the target was found.
- **Summary**: all volleys added up, for this ship, for the recording player over all loaded matches, or for
  everyone. Every count there is a count of volleys. It shows hits against the expected, how good the aim was,
  what each volley's misses came from, histograms of luck and grouping (level bars mean fair luck; the luck of a
  volley that could only miss or hit once is spread evenly over its share, so few expected hits do not pile up in
  the middle), aim error and quality by range, and where the shells fell inside the ellipse, all volleys stacked.
- In the view, volleys carry no "salvo" word over the ships: the aim layer draws them. The event list leaves them
  out unless you tick them; the window lists them.

Shown plainly in the window:

- The spread is the gun's own, 7 % tighter as with the upgrade most players fit. Upgrades and captain skills are
  not in the replay, so one ship's spread may differ.
- The target is the enemy nearest the aim, never the ship that happened to be hit: hits on another ship are counted
  apart. Picking it by the hits would judge only volleys that hit, and every volley would look lucky.
- Under 8 km a volley's hits vary far more than further out, so its luck is not judged: the window says the aim
  was good or not, and that luck can't be told apart at that range. Its expected hits include what close range adds
  (shells there hit more often than their recorded spread says). Under 3 km the numbers are rough, and flagged.
- When another enemy was nearly as close to the aim, it is named, with the reason the target was picked.
- A target that turned or changed speed while the shells flew is flagged.
- When the replay holds no end of any shell of a volley (far from the recording player), it missed: hits always
  reach the replay, misses only near the recording player. The window says so.
- A volley that came down on an island before the target, none hitting (World of Warships converter 0.16.0 or later),
  says so: *An island was in the way*. Its card still gives what the aim would have hit with nothing in the way, but
  the summary counts it under *Island in the way* and leaves it out of the expected hits and the luck: no aim from
  there could hit.
- A volley whose target sank to someone else's fire before the shells came down says so, and is left out of the
  expected hits and the luck the same way (World of Warships converter 0.16.0 or later).
- Luck allows for how roughly a volley's hit chance is known: "bad luck" needs fewer hits than 95 of 100 volleys with
  that chance get ("lucky": more than 95 of 100), as the model is approximate. The summary calls a ship lucky or
  unlucky only when its hits stand off the expected by more than chance gives. All of this was measured over 30 replays and holds on matches it was not fitted on.

Shots that missed someone by a little have a page of their own: [Near misses](near-misses.md) (heat by the target,
the shooter or the impact, round the unit, and how far shots usually pass by, with the per-game accuracy).

## War Thunder: one shell a shot

A tank gun fires one shell and barely spreads, so each shot is judged on its own, in the upright plane at its
target (the window works the same; it says *shot* where World of Warships says *volley*):

- In the view: a **pale line** from the muzzle along the shell's path, a **yellow upright cross** where the shell
  passed the target, the target's **red box** on the ground, and after the shot a thin line from the cross to where
  the shell ended, coloured as for ships (green hit, orange short, violet over, pink beside, white another unit), and
  the dashed arrow to where the aim should have been (left or right, higher or lower).
- The verdict: the aim was off (too far left or right; too high or too low only when off by more than 4 m, as the
  replay's gun angles are rough up and down), the shell went into the ground before the target, or the aim was on
  and it hit, or the aim was on and it still missed. A miss with the aim on is said plainly to be unexplained: a
  building or tree in between, a gap in the target's shape, or the replay's rough angles; the replay cannot tell
  which. Buildings and trees are not checked, because shells go through what can be destroyed and the replay does
  not say what already was.
- **Seen from your gun**: the target's box as the shell saw it, where the shell passed (+), and a dashed ring for
  how exact the replay's gun angles are at that range.
- The **Summary** counts misses from the aim, from the target turning, and from ground in the way. There is no luck
  histogram: one shell either hits or not.

The chance of a hit was fitted on 104 battles and checked on halves it was not fitted on (the converter's
[Aim and shells](https://holdi601.github.io/3DHeat-Ext-WarThunder/aim.html) page has the numbers).

## CS2: every bullet's own line

A CS2 demo holds each shot's aim and the seed the game moved the bullet off it with, so the spread is not guessed:
the window shows where you aimed (+), where the bullet really went (dot) and the weapon's spread round the aim
(dashed ring), against the target's body. The verdict tells the aim from the spread: *your aim was on the
target; the weapon's spread pushed the bullet off* is bad luck, *the spread carried it onto the target* good luck.
With the map's walls at hand (your own CS2's), the converter checks them too: *Stopped by cover* is a shot at a target
no part of which was open to the shooter, or a bullet on its line that a wall took. Without them, a bullet on target with
no hit met a wall, another player or the server's lag correction.
The converter's [Aim and spread](https://holdi601.github.io/3DHeat-CS2/aim.html) page has the measured numbers.

**How wide the spread was** (CS2 converter 1.16.0 or later): the shot's card shows the spread the server drew the
bullet with, as its radius at the target's range. That total is recorded, and it is exact. If CS2 was installed when
the match was converted, the card also splits the total. Each part says where it comes from:

- standing or crouched, the scope (or the weapon's second mode) and being in the air: *from the game's files*;
- the shots before it in the burst: *worked out* from those files;
- *movement and the rest*: what is left of the recorded total after the other parts. Movement is not worked out
  because the game's speed curve is not in its files.

The recoil line gives the weapon's kick and how far its direction varies, from the files. The card adds no recoil
sum to them. If CS2 was not installed during the conversion, the card shows only the total and says why.

## World of Tanks: your own circle

A World of Tanks replay holds the recording player's aiming circle ten times a second, and every shell's muzzle,
velocity and end. The window shows for your own shots where the middle of the circle was on the target (+), where the shell
really went (dot) and how big the circle was when you fired (dashed ring). The verdict tells the aim from the spread: *your aim
was on the target; the weapon's spread pushed the bullet off* is bad luck, a shell that struck something before the target
says so. How the shells spread inside the circle is measured on few shots, so the chance of a hit is approximate. Other
players' circles are not in the replay: their shells and near misses are shown, their aim is not.

## Per game

What each game's converted recording holds for this window (it appears for every recording with `salvo` rows):

| Game | Aim | Shots | Where they ended | Spread | Status |
|---|---|---|---|---|---|
| World of Warships | every ship: the aim's range exact, its side the volley's centre; coarse `aim` rows | every shell, with its own target point | water, land, ship and hit type, linked by shot | from the game files, checked against 75,000 shells | **shown** (Ext-WoWs with `salvo` rows) |
| CS2 | every shot's aim angles and eye (`fire_bullets`) | one row per shot; the shot's inaccuracy, spread and seed: each bullet's own line | `hurt` with body part and point, matched by tick and shooter | **in the demo**: the game's own draw from the seed | **shown** (CS2 converter with `salvo` rows): aim and bullet against the body, spread luck, hit chance |
| Arma Reforger (own mod) | weapon and look angles, aiming down sights | every round: origin, direction, muzzle speed, id, path | end and damage, linked by projectile | not recorded | aim and hits; spread from the game files |
| World of Tanks | the recording player's own reticle ten times a second: the point aimed at and the circle; others: turret yaw, gun step | every shell seen: muzzle, velocity, its own fall | explosion, or where it struck the ground or a wall; hits by shooter and moment | the circle's size at each own shot | **shown** (Ext-WoT with `salvo` rows) for the recording player: circle and shell against the target, spread luck, hit chance |
| DCS (Tacview) | airframe attitude | every shell its own object with its path | inferred hits (within 15 m) | can be measured from the paths | possible |
| War Thunder | every tank's gun line at each main-gun shot (hull, turret, gun); every tank player's view (server replays) | every gun shot (`gun_shot`), the shell's drop and drag by its ammunition | hits with their point; a miss where its path met the ground, else where it passed the target | not in the replay (tank guns barely spread); the reading's own error measured instead | **shown** (Ext-WarThunder with `salvo` rows): line against target, lead, ground in the way, hit chance |
| Squad | body yaw and view pitch; a shot's direction already has the spread in it | every shot: muzzle and direction | players: the recorded end, with surface and object, and the persons struck; bots: not in the demo | not recorded | not possible: the place aimed at is not in the demo |
| Ready or Not (own converter, not released yet) | view angles 30 a second | every shot with its weapon, every pellet's path | place and what was struck | — | shots and hits; near misses |
| Arma 3 (OCAP) | heading only | shots with their end point | hits and kills by shooter | — | not possible: heading only |
| Rainbow Six Siege | yaw only | count per tick, no direction | marks on walls | — | not possible |
| IL-2 (own recorder) | airframe attitude | every shell, bomb and rocket its own object with its path | hits by shooter, target and ammunition; else the path's last point | not recorded | not possible: no gunsight recorded |
| DCS (own recorder) | airframe attitude | every shell, bomb, rocket and missile with its path | hits by weapon and target; else the path's last point | not recorded | not possible: no gunsight recorded |
| Battlefield, Valorant, Deadlock, Dota 2 | — | — | — | — | nothing in the recordings |

For the narrow misses (which side, how far, short, over or beside) see the table on [Near misses](near-misses.md#per-game).
World of Tanks has both. **DCS**, **IL-2**, **Arma 3** and **Squad** have them, but no line from the aimed place to where the
shell landed: a DCS or IL-2 recording holds the aircraft's attitude and not its gunsight, an Arma 3 recording only which way a
body faces, and a Squad demo the shot's direction after the spread moved it. Where a gunner aimed would be a guess there, so
nothing is drawn.

| Game | Narrow misses | Landed short, over, beside | Line from the aimed place to the landing |
|---|---|---|---|
| World of Warships, World of Tanks, War Thunder (ground) | yes | yes | yes (World of Tanks: the recording player's shots) |
| CS2 | yes | stopped by cover, where the converter had the map's walls | aim and bullet, in the window |
| DCS (Tacview), DCS and IL-2 (own recorders) | yes | yes | no |
| Arma 3 (OCAP) | yes | yes | no |
| Squad | yes (bots' shots only where the way was open) | players' shots | no |
| Arma Reforger (own recorder, not released yet) | yes | yes | no |
| Ready or Not (own converter, not released yet) | yes | no | no |
| Rainbow Six Siege, Battlefield, Valorant | no: no shot line in the recording | no | no |

## For converter authors

The window's notes about how a game's recording was measured (the note over the list, the caption under the picture, the
experts' paragraph and luck note, the words for a miss behind cover) are each game's own, from one table
(`src/salvo/gameNotes.ts`). A game not in it gets plain words that claim nothing about its recording. A new game with
its own measured facts adds its row there and its texts under `salvo.<game>.*`.

A converter shows its volleys here by writing, per volley, one `salvo` row at the aim point:

- `shells`, `aimDistance` (metres), `dispH` and `dispV` (the ellipse's half-width and half-height, metres), `sigma`,
  `fall` (rad), `unitMetres` (metres per data unit for these), and `ellipseSide`, `ellipseAlong` (on the ground,
  data units);
- `dirX`, `dirZ` (the line of fire), `other` (the target), `targetHow`, `alsoNear`, and `toX`, `toZ`, `targetYaw`,
  `targetLength`, `targetHeight`, `targetBeam` (the target at arrival);
- `aimSide`, `aimRange`, `leadX`, `leadZ`, `leadSide`, `leadRange`, `turnSide`, `turnRange`, `targetTurned`,
  `turnDegrees`, `speedChange`, `targetSideSpeed`, `aimSideError`, `closeRange`;
- `hits`, `hitsExpected`, `hitsBest`, `luckP`, `spreadP`, `endsSeen`, `hitsOther`, `seconds`.

A single shell judged in the upright plane at its target (War Thunder) writes `aimUp` (metres over the target's
middle) instead of `aimRange`, `shells` 1, `ellipseSide` and `ellipseAlong` 0, `dispH` and `dispV` as the reading's
spread (one standard deviation, metres), `fromX/Y/Z` (the muzzle), `cover` and `coverAt` (the path went into the
ground, metres out) and `reason` (`aim`, `ground`, `near`); its `impact` row's `reason` is `hit` or `ground` or empty.

On the same shooter's `shot` rows: `volley`, `aimH`, `aimV` (the shell's offset in units of the half-axes). On its
`impact` rows: `volley`, and `salvoHit` 1 for a strike on the target. The World of Warships converter's
[Aim and dispersion](https://holdi601.github.io/3DHeat-Ext-WoWs/aim.html) page says how each is worked out.
