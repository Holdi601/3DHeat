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
| Hits on where the enemy used to be (`backtrack`) | aim, CS2 | for a hit on a moving enemy, how many ticks back the enemy had to be for the bullet to meet them, against the shooter's own quickest usual number in that match (the fifth of their hits nearest to now: their connection) | lag-compensation abuse ("backtrack") |
| A view the server did not allow (`fakeangle`) | aim, CS2 | the view the player's command asked for against the view the server gave (`cmdOff`; zero in every checked fair match) | fake angles, anti-aim |
| Movement held back and sent in bursts (`fakelag`) | movement, CS2 | a moving player standing still for three ticks or more, then catching up, four times within four seconds (fair players: never more than one tick) | fake lag (or a very bad connection) |
| Air strafing that gains the most speed every tick (`strafe`) | movement, CS2 | in the air above 250 units/s, each tick's speed gain against the most air control allows (30 units/s at a right angle): the weaker quarter of a jump's ticks | auto-strafer |
| Bunny hops on the first tick (`bhop`) | movement, CS2 | chains of four or more hops: the share taken on the first tick back on the ground | jump scripts (scroll-wheel jumping is allowed: weak) |
| Grenades at enemies nobody knew about (`prenade`) | info, CS2 | each enemy a grenade hurt or blinded (flash: 1 s or more): could the thrower know of them when it was thrown? A share against everyone's | wallhack used for utility |
| Sprays that repeat the same mouse movement (`spraysame`) | recoil, CS2 | per spray of 8+ bullets, the bullet-by-bullet mouse movement against the closest other spray of the same gun (0 = the same) | recoil macro |
| Headshot kills, first shots that hit (`hs`, `firstshot`) | stats, CS2 | shares over all of a player's matches against everyone's | aim help in general (weak alone) |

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
left out of its own baseline. With fewer than two other matches' worth of
looks on that map, looking at hidden enemies is not judged at all: one match
alone says nothing about where players usually look.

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
- **Across matches**: a player with two or more matches is also tested match
  by match - in how many of their matches a signal stood out on its own
  (p below 5 %), against how often any player's match does (measured on the
  checked matches; the share of fair players' matches that stand out is
  usually 2-13 % per signal, not exactly 5 %). Help switched on every match
  stands out match after match; a lucky day does not repeat. Matches are far
  more independent of each other than the moments of one match, so this test
  may count for more than one signal's cap (1.5 more, log10). The player's
  page says "stood out on its own in k of m matches".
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
data, not part of the repository), with made-up help put into real players'
recordings (`src/suspicion/inject.ts`): *snap* - the view jumps onto a head
40 ms after an enemy shows; *smooth* - the helper closes a quarter of what is
left of the gap every tick, on top of the player's own hand; *trigger* - the
shot moved to one tick after an enemy appears at a held angle; *wall* - the
view follows a hidden, unknown enemy for 2-4 s now and then; *backtrack* -
half the hits on a moving enemy go to where they were 8-12 ticks before;
*strafe* - every tick in the air gains 96 % of what air control allows;
*macro* - every spray repeats the first spray's vertical mouse movement count
for count. Helpers are scored against the clean matches.

On 165 pro matches (327 players, 8 maps, 2026-11-29). *One match*: one
helped player per match (22-24 of each kind). *All their matches*: six
players per kind helped in every match they played (6-12 matches each):

| How sure: 50 % or more (10 % or more) | one match | all their matches |
|---|---|---|
| Clean players (false alarms) | 0.6 % (2.1 %) | - |
| *snap* aim helper | 100 % (100 %) | 100 % (100 %) |
| *smooth* aim helper | 83 % (92 %) | 100 % (100 %) |
| *wall* (following hidden enemies) | 21 % (42 %) | 83 % (100 %) |
| *trigger* at held angles | 17 % (35 %) | 67 % (83 %) |
| *strafe* (auto-strafer) | 4 % (22 %) | 100 % (100 %) |
| *macro* (recoil macro) | 4 % (9 %) | 17 % (50 %) |
| *backtrack* | 0 % (0 %) | 0 % (0 %) |

No clean player reached 90 %; two of 327 came out above 50 % (61 % and 57 %:
one unusually even air strafing and bullets off the view in three of five
matches, one similar sprays and a steady crosshair) - the kind of player a
reviewer would look at and clear. Before (64 matches, 2026-11-28): no false
alarm above 10 %, *snap* 100 %, *wall* 13 %, *trigger* 0 %, *smooth* 0 % at
50 % in one match; part of the *smooth* gain is a fixed test helper (it used to
pull the view toward the head without adding up, which no real helper does).
What changed: the test across matches, the trigger's hard limit set from the
fair data (one tick), the new signals, and the spread factors, the share of
fair matches that stand out per signal and the hard limits of `strafe` and
`spraysame` measured on these matches (kept as the defaults for small
checks).

*Backtrack* is not found: a fair hit already meets the enemy 190 ms or more
further back than the shooter's usual in 1 % of hits (spread, and a shot and
its hit matched by time), and on online matches the server's own 200 ms limit
leaves little room above the connection's delay. *macro* is found only where
a player sprays the same gun several times. Subtle help still needs several
matches of the same player.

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

- Rotations toward unseen enemies: rotations follow tactics and call-outs; a
  fair baseline needs much more data per spot. Pre-nades are judged only as a
  share against everyone's (`prenade`), not per spot.
- Reloads faster than the gun (needs the clip per tick), statistics against a
  player's rank (pro demos have no ranks: the baseline is everyone checked),
  help switched on only in some rounds.
- Desync of the body against the view: the sidecar has the view only.
- Backtrack against the shooter's real ping: the demos have no usable ping, so
  each hit is judged against the shooter's own usual delay in that match.
