# Suspicious play

The **Suspicious play** panel (Match tab, *Compare* group) looks through matches
for play that is hard to explain without help - aiming at enemies behind walls,
aim that moves like a machine, shots faster than a person can react - and shows
the moments worth a closer look. It is a review aid for your own recordings,
offline. It never says that someone cheated: it says *what* stood out, *why*,
and *how sure* it is, and lets you watch the moment.

It reads the recordings only. It never touches a game, its memory or its
anti-cheat.

## What it needs

- **Counter-Strike 2**: matches converted by
  [3DHeat-CS2](https://github.com/Holdi601/3DHeat-CS2) 1.5.0 or newer. Next to
  each match's table it writes a `view` sidecar (`<match>.view.parquet`, also
  inside a `.3dheat` file): every tick of every living player - position, view,
  mouse movement, recoil - and which enemies were in clear line of sight
  through the map. Matches converted before 1.5.0 get it with the tool's `view`
  step, without converting them again. Without the map's level at conversion
  the line-of-sight columns stay empty and the "knew too much" checks stay
  quiet.
- Other games plug in the same way (see [For other games](#for-other-games));
  War Thunder, DCS World and IL-2 (Tacview), Dota 2, VALORANT, Rainbow Six
  Siege and Squad have their own modules ([their signals](suspicion-games.md)).

## Using it

1. Load matches as usual (Source panel), or add them in the panel itself
   (**Add matches…**, **Add a folder…**).
2. Press **Check**. Each match is read once and remembered; checking again is
   quick.
3. The list ranks every player by **How sure**. Click a player for their page:
   what stood out, and the **moments to look at**, each with when it happened
   (match, round, time into the round), how unusual it was and why, in plain
   words.
4. Click a moment: **What could they know?** shows, step by step, whether they
   could see the enemy (green), could know of them another way - a sound, a
   team-mate, the radar (yellow) - or had no way to know (red).
5. **Watch through their eyes** jumps the replay to just before the moment,
   in the player's own view; **Watch from above** shows the place. The 3D view
   draws their way (blue), the enemy's (red), the line between them in the
   colours above, where they looked (white) and the enemy's sounds (yellow
   crosses). A match that is not part of the loaded data can be loaded from the
   moment.

## What it looks for

Every signal gives a measure per moment; whether it is unusual is decided
against everyone else's measures in the checked matches (see
[How sure](#how-sure)).

| Signal | Kind | The moment | Why it can mean help |
|---|---|---|---|
| Very fast reactions (`reaction`) | aim | an enemy comes into view, unknown before; time until the view starts turning onto them | people need about 150 ms to see and start moving |
| Turns that stop dead on the head (`flick`) | aim | a fast turn ending on an enemy's head: how far from its centre, for its size | hands overshoot and correct; an aimbot stops exactly |
| Shots the instant an enemy appears (`trigger`) | aim | an enemy shows up where the crosshair already was and the shot goes off | a trigger helper fires within a frame or two |
| Machine-smooth aim (`smooth`) | aim | a turn onto an enemy whose gap shrinks by the same share every tick | an aim helper's smoothing |
| Crosshair glued to moving enemies (`lock`) | aim | following a moving enemy, the crosshair's distance from their head | aim magnetism |
| Instant switch to the next enemy (`next`) | aim | after a kill, time until the crosshair is on the next enemy's head | aimbot target switching |
| Bullets that go elsewhere than the view (`silent`) | aim, CS2 | the game's own record of each bullet against the view and recoil | silent aim |
| View turning without the mouse (`nomouse`) | aim, CS2 | a quarter second's turn against the mouse movement the player's input carried | something other than the mouse turned the view |
| Sprays with no kick (`recoil`) | recoil, CS2 | bullets 4+ of a spray against the enemy aimed at | recoil scripts |
| Impossible view angles (`angles`) | aim, CS2 | looking past straight up or down; spinning faster than anyone turns | spin bots, angle hacks |
| Looking at hidden enemies (`attention`) | info | looking at an enemy behind a wall whom nothing could have told them about, against how often players at that spot look at hidden enemies that way | wallhack / ESP; also "skips the usual corners and looks straight at the enemy" |
| Following hidden enemies through walls (`follow`) | info | while an unknown enemy moves behind a wall, how much of their sideways movement the view turns with | wallhack: tracking someone nobody can see |
| Shooting at hidden enemies before they show (`prefire`) | info | a shot at an unknown, hidden enemy who then shows or is hit, at a spot players rarely look at | wallhack |
| Hits through walls on unknown enemies (`wallhit`) | info | the share of a player's hits that went through a wall onto someone they could not know about | wallhack |
| Quick turns to silent, hidden enemies (`turn`) | info | a big quick turn ending on a hidden enemy who made no sound, rather than on anything known | wallhack: reacting to what cannot be heard |
| Moving faster than the game allows (`speed`) | movement | ground speed above the game's limit for a quarter second | speed hack |
| Jumping from place to place (`teleport`) | movement | a jump between two ticks, then moving on | teleport |
| Firing faster than the gun can (`rof`) | state, CS2 | shots closer together than the gun's cycle time | rapid-fire hack |
| More damage than the gun can do (`damage`) | state, CS2 | a hit above the gun's most damage for that body part | damage hack |

### Being fair to good players

Everything that could have told a player where an enemy was counts as
knowledge: their own sight (line of sight and inside the view, not flashed),
sounds they could hear (footsteps, jumps, shots, reloads, scoping, pick-ups,
utility, the bomb - by the game's distances, on the generous side), what a
team-mate saw or heard (as if called out 0.4 s later), the radar (the game's
spotting) and where they last saw someone (for 4 s, while the enemy stays
near). A target counts as seen if it was in sight at any time in the last
quarter second (what the shooter's screen showed lags the server).

From all checked matches of a map it learns, per 2.5 m spot and direction, how
often players there look at a hidden enemy in that direction when one is there,
so that pre-aiming common angles is not suspicious. A match's own looks are
left out of its own baseline.

## How sure

- Each moment is compared with the same measure of every other player in the
  checked matches (a player's own moments are left out of their own baseline).
  Strong legit players - pro matches - are the best baseline: the more of them
  are checked together, the better it knows what normal looks like.
- Per signal, all of a player's moments are tested together: the k-th most
  extreme of n against the others' spread (k = 1..5), so one lucky moment in
  hundreds says little. Where 50 or more players have a signal and more of
  them come out below 5 % than should, every p of that signal is raised by
  that factor.
- A p-value is turned into evidence by the most it can be worth (Sellke,
  Bayarri and Berger: a likelihood ratio of at most 1 / (-e p ln p); p = 0.01
  is worth at most 8 to 1), scaled by the signal's power, capped per signal
  and per kind of help, less log10 of the number of signals looked at.
- **How sure** is a posterior: it starts at the prior (how common help is
  taken to be, 1 % unless changed under *About these numbers*) and grows only
  when several unusual things add up.

How honest that is: it has been measured on pro matches (false alarms: how
many presumably fair players get a high number) and on the same recordings
with made-up help added to one player (how often it is found) - see the
numbers below. It has **not** been calibrated on real, known cheaters: there
is no labelled set of them to check against. Treat it as a hint where to look,
never as proof.

### Measured

Measured with `src/suspicion/measure.test.ts` on converted pro matches (local
data, not part of the repository), one player per match given made-up help
(`src/suspicion/inject.ts`: *snap* - the view jumps onto a head 40 ms after an
enemy shows; *smooth* - closing a quarter of the gap every tick; *trigger* -
the shot moved to one tick after an enemy appears at a held angle; *wall* -
the view follows a hidden, unknown enemy for 2-4 s now and then), each scored
against the clean matches alone:

On 64 pro matches (185 players, 8 maps, 2026-11-28; each player in one or more matches) and one made-up helper
per match, 16 of each kind:

| | How sure: 10 % or more | 25 % or more | 50 % or more | 90 % or more |
|---|---|---|---|---|
| Clean players (false alarms) | 0 % | 0 % | 0 % | 0 % |
| *snap* aim helper | 100 % | 100 % | 100 % | 25 % |
| *wall* (following hidden enemies) | 38 % | 38 % | 13 % | 6 % |
| *trigger* at held angles | 6 % | 0 % | 0 % | 0 % |
| *smooth* aim helper | 0 % | 0 % | 0 % | 0 % |

The most suspicious clean player came out at 4.7 %. So: it is careful - a
blatant aim helper is found every time, wall-hacking is found when it is
used a lot, while subtle helpers (smoothed aim, a trigger only at held angles)
mostly pass as strong play in a single match; more matches of the same player
add up. The spread factors measured on these matches (how much wider players
differ than a test that takes every moment as independent) are kept as the
defaults for small checks (fewer than 50 players): looking at hidden enemies
11, reactions 3.4, quick turns 2.2, triggers 1.4, prefires 1.3, others 1.

## For other games

The detector is game-generic (`src/suspicion/`). A game module
(`GameModule` in `types.ts`, registered in `registry.ts`) turns its recordings
into a `MatchInput`: players and teams, per-sample view tracks (eye or turret:
time, position in metres, yaw and pitch in degrees), shots, hits, sounds with
the game's own audible distances, the game's reveals (radar, spotting, fog of
war), a `Sight` (line of sight through the level, or `null` when not known)
and the game's rules (field of view, lag, memory, call-out delay, hitbox
sizes, movement limits, and how far a hidden enemy still counts for the
looking-at-hidden-enemies signals - 50 m unless the game sets
`attentionReach`). The generic aim, information and movement signals
then run on it as they are; a module adds its own signals (`SignalModule`,
with how to judge them: against the baseline, as a rate, by map spot, or
self-evident with its own p - a penetration the shell cannot make, a reload
faster than the game's data).

## Not covered yet

- Jump scripts: scroll-wheel jumping is allowed and gives near-perfect timing
  on its own.
- Backtrack, fake lag, lag-compensation abuse: the recording holds the
  server's ticks and the ping only coarsely.
- Fake angles / desync: the view sidecar records `cmdOff` (view asked for
  against view given), zero in every checked match; a signal waits for real
  examples to set its limits.
- Pre-nades on unseen spots, rotations toward unseen enemies: utility lineups
  and rotations follow tactics and call-outs; a fair baseline needs much more
  data per spot.
- Sameness of sprays across a match (recoil macros), reloads faster than the
  gun, statistics against rank (headshot share, accuracy) and help switched on
  only in some rounds.
