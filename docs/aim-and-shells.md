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
- **White crosses**, after the shells land: where each shell met the water inside the ellipse. **Green marks**: the
  shells that struck the target, where they did. White marks with a stem: shells that struck another ship.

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
- Luck allows for how roughly a volley's hit chance is known: "bad luck" needs fewer hits than 95 of 100 volleys with
  that chance get ("lucky": more than 95 of 100), as the model is approximate. The summary calls a ship lucky or
  unlucky only when its hits stand off the expected by more than chance gives. All of this was measured over 30 replays and holds on matches it was not fitted on.

## Per game

What each game's converted recording holds for this window (it appears for every recording with `salvo` rows):

| Game | Aim | Shots | Where they ended | Spread | Status |
|---|---|---|---|---|---|
| World of Warships | every ship: the aim's range exact, its side the volley's centre; coarse `aim` rows | every shell, with its own target point | water, land, ship and hit type, linked by shot | from the game files, checked against 75,000 shells | **shown** (Ext-WoWs with `salvo` rows) |
| CS2 | view angles 8 a second, aim punch, recoil index | one row per shot; the shot's inaccuracy, spread, recoil index and seed in `detail` | `hurt` with body part and point (by tick, no shot id) | **in the demo** (inaccuracy, spread) | possible: next |
| Arma Reforger (own mod) | weapon and look angles, aiming down sights | every round: origin, direction, muzzle speed, id, path | end and damage, linked by projectile | not recorded | aim and hits; spread from the game files |
| World of Tanks | turret yaw, gun step | shot, tracer (origin, direction, speed), shell id | explosion point; hits on the victim without the id | not in the replay | aim and hits; spread from the game files |
| DCS (Tacview) | airframe attitude | every shell its own object with its path | inferred hits (within 15 m) | can be measured from the paths | possible |
| War Thunder | every tank player's view (server replays); turret and gun set to each main-gun shot's line; the recording player's aim point and range | every gun shot (`gun_shot`), the shell's speed by its ammunition | hits only, with the projectile's point and direction (`shot`): a miss has no landing point | not in the replay (tank guns barely spread) | **next**: each shot's line against the target, lead and drop, hit or miss |
| Squad | view yaw and pitch | each projectile's origin and direction | vehicle hits only | could be measured (shot line against view) | aim and shots |
| Ready or Not | view angles 30 a second | fire calls, raw | raw | — | needs the calls decoded first |
| Arma 3 (OCAP) | heading only | shots with their end point | hits and kills by shooter | — | partial |
| Rainbow Six Siege | yaw only | count per tick, no direction | marks on walls | — | not possible |
| IL-2 | own aircraft only | rounds fired per poll | hits on the own aircraft | — | not possible |
| Battlefield, Valorant, Deadlock, Dota 2 | — | — | — | — | nothing in the recordings |

## For converter authors

A converter shows its volleys here by writing, per volley, one `salvo` row at the aim point:

- `shells`, `aimDistance` (metres), `dispH` and `dispV` (the ellipse's half-width and half-height, metres), `sigma`,
  `fall` (rad), `unitMetres` (metres per data unit for these), and `ellipseSide`, `ellipseAlong` (on the ground,
  data units);
- `dirX`, `dirZ` (the line of fire), `other` (the target), `targetHow`, `alsoNear`, and `toX`, `toZ`, `targetYaw`,
  `targetLength`, `targetHeight`, `targetBeam` (the target at arrival);
- `aimSide`, `aimRange`, `leadX`, `leadZ`, `leadSide`, `leadRange`, `turnSide`, `turnRange`, `targetTurned`,
  `turnDegrees`, `speedChange`, `targetSideSpeed`, `aimSideError`, `closeRange`;
- `hits`, `hitsExpected`, `hitsBest`, `luckP`, `spreadP`, `endsSeen`, `hitsOther`, `seconds`.

On the same shooter's `shot` rows: `volley`, `aimH`, `aimV` (the shell's offset in units of the half-axes). On its
`impact` rows: `volley`, and `salvoHit` 1 for a strike on the target. The World of Warships converter's
[Aim and dispersion](https://holdi601.github.io/3DHeat-Ext-WoWs/aim.html) page says how each is worked out.
