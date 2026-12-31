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
  War Thunder, World of Warships, World of Tanks, DCS World and IL-2 (Tacview),
  Dota 2, VALORANT, Rainbow Six Siege and Squad have their own modules ([their signals](suspicion-games.md)).

## Using it

1. Load matches as usual (Source panel), or add them in the panel itself
   (**Add matches…**, **Add a folder…**).
2. Press **Check**. Each match is read once and remembered; checking again is
   quick. It runs beside the view, which stays usable.
3. The list names the players whose play stood out, most first, each with a
   **chance of help** in percent and the range that number could as well have.
   Everyone else is under *more players: nothing stood out*. Click a player for
   their page: what stood out, how often it happened to them and to others, and
   the **moments to look at**, each with when it happened (match, round, time
   into the round), why it was picked and **what else explains it**.
4. Click a moment: **What could they know?** shows, step by step, whether they
   could see the enemy (green), could know of them another way - a sound, a
   team-mate, the radar (yellow) - or had no way to know (red).
5. **Watch through their eyes** jumps the replay to just before the moment,
   in the player's own view; **Watch from above** shows the place. The 3D view
   draws their way (blue), the enemy's (red), the line between them in the
   colours above, where they looked (white) and the enemy's sounds (yellow
   crosses). A match that is not part of the loaded data can be loaded from the
   moment.

### One match alone

A single match has ten players, too few to know what normal looks like. Two
things help:

- **How professionals play** (Counter-Strike 2): the program knows how far each
  measure spreads in fair professional play, and compares with that until 50
  players are checked.
- **Matches you checked before**: their measures stay on this computer, without
  names, and new matches are compared with them. **Forget the matches checked
  before** (under *About these numbers*) deletes them.

### Together with "Find what stands out"

A player who comes out at 50 % or more also stands at the end of the findings
of [Find what stands out](insights.md), with **See the moments** leading back
here. That finding is for your eyes only: it is never sent to an AI model, Ask
does not know of it, and it is left out of the debrief and of the copied report.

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
| Shots at the very moment the crosshair meets an enemy (`enter`) | aim | shots fired around the moment the crosshair came onto an enemy in plain sight: the share that falls in the first three ticks (45 ms) | people fire a little early or late; a trigger helper fires in that instant nearly every time |
| The view drawn toward enemies beyond the mouse (`pull`) | aim | with an enemy near the crosshair, the share of quarter seconds in which the view turned further toward them than the mouse moved it | soft aim: a helper that draws the view gently |
| After a kill, straight to the next hidden enemy (`nexthidden`) | info | the share of kills after which the crosshair is on the head of an enemy behind a wall whom nothing told them about, and stays there | wallhack, or an aimbot that picks its next target through walls |
| Instant switch to the next enemy (`next`) | aim | after a kill, time until the crosshair is on the next enemy's head | aimbot target switching |
| Bullets that go elsewhere than the view (`silent`) | aim, CS2 | the game's own record of each bullet against the view and recoil; not for a quarter second after the shooter was hit, which throws the aim off | silent aim |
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
| Firing faster than the gun can (`rof`) | state, CS2 | shots closer together than the gun's cycle time (a burst of the Glock or the FAMAS is not told) | rapid-fire hack |
| More damage than the gun can do (`damage`) | state, CS2 | a hit above the gun's most damage for that body part | damage hack |
| Hits on where the enemy used to be (`backtrack`) | aim, CS2 | for a hit on a moving enemy, how many ticks back the enemy had to be for the bullet to meet them, against the shooter's own quickest usual number in that match (the fifth of their hits nearest to now: their connection) | lag-compensation abuse ("backtrack") |
| A view the server did not allow (`fakeangle`) | aim, CS2 | the view the player's command asked for against the view the server gave (`cmdOff`; zero in fair matches) | fake angles, anti-aim |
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

Who is an enemy comes from the side everybody was on in each round, so the
half-time swap and overtime change nothing; a round in which a player stood
with the other team is not judged for that player.

From all checked matches of a map it learns, per 2.5 m spot and direction, how
often players there look at a hidden enemy in that direction when one is there,
so that pre-aiming common angles is not suspicious. A match's own looks are
left out of its own baseline. With fewer than two other matches' worth of
looks on that map, looking at hidden enemies is not judged at all: one match
alone says nothing about where players usually look.

## How sure

- Each moment is compared with the same measure of every other player in the
  checked matches and in the ones checked before (a player's own moments are left
  out of their own baseline).
  Strong legit players - pro matches - are the best baseline: the more of them
  are checked together, the better it knows what normal looks like.
- Per signal, all of a player's moments are tested together: the k-th most
  extreme of n against the others' spread (k = 1..5), so one lucky moment in
  hundreds says little. Where 50 or more players have a signal and more of
  them come out below 5 % than should, every p of that signal is raised by
  that factor.
- **Everybody has habits.** Somebody always looks at walls a little more, or
  hits the first shot a little more often, than most. Over a hundred matches
  even a tiny difference is no longer chance, and still means nothing. So how
  far fair players' habits lie apart is measured too, and allowed for: how far
  a player is from everyone else counts, not how many moments prove it.
- **When everyone looks strange, the recording is.** A game update can change
  what a recording holds. Where a signal stands out for more than half of a
  match's players, it is left out of that match, and the panel says in how many
  matches that happened.
- Bots are never judged and never compared with.
- **Across matches**: a player with two or more matches is also tested match
  by match - in how many of their matches a signal stood out on its own
  (p below 5 %), against how often any player's match does (measured on the
  checked matches; the share of fair players' matches that stand out is
  usually 2-13 % per signal, not exactly 5 %). Help switched on every match
  stands out match after match; a lucky day does not repeat. But a hand, a
  mouse and a role stay the same too: a few fair players stand out for the same
  signal in half of their matches or more. How alike one fair player's matches
  are was measured per signal on the professional matches (from 0 for many to
  0.19 for first shots that hit), and the test allows for it (a beta-binomial
  test); it is never taken lower, whatever the loaded matches say. This test
  may count for more than one signal's cap (1.5 more, log10). The player's page
  says "stood out on its own in k of m matches".
- A p-value is turned into evidence by the most it can be worth (Sellke,
  Bayarri and Berger: a likelihood ratio of at most 1 / (-e p ln p); p = 0.01
  is worth at most 8 to 1), scaled by the signal's power, capped per signal
  and per kind of help, less log10 of the number of signals looked at.
- **The chance of help** is a posterior: it starts at the prior (how common help is
  taken to be, 1 % unless changed under *About these numbers*) and grows only
  when several unusual things add up. The panel never shows more than "95 %+".
- **The range** beside it: the player's moments and matches are drawn again at
  random, 60 times, and scored each time; the range holds the middle 80 % of the
  answers. A wide range means the number hangs on a few moments or one match.
- Matches of different games are never compared with each other.

How honest that is: it has been measured on pro matches (false alarms: how
many presumably fair players get a high number) and on the same recordings
with made-up help added to one player (how often it is found) - see the
numbers below. It has **not** been calibrated on real, known cheaters: there
is no labelled set of them to check against. Treat it as a hint where to look,
never as proof.

### Measured

Measured on 2026-12-31 with `src/suspicion/measure.test.ts` on converted professional matches (local data, not part of
the repository), all taken as fair. The numbers behind the test (how alike one player's matches are, how far habits lie
apart) were set from 325 matches (471 players). The numbers below are from **385 other matches (939 players)**. Many players are in both, so it is a fresh look at their matches, not
always at the people.

**Being counted again:** 4 of the 385 and 2 of the 325 matches turned out to be converted with wrong player commands
(see the game's update of late 2026 below), and `silent` now leaves out shots right after a hit. The numbers here are
still those from before both.

**False alarms:** how many of these players came out high.

| Checked | 10 % or more | 50 % or more | 90 % or more |
|---|---|---|---|
| All 385 matches together | 2.1 % (20 of 939) | 0.5 % (5 of 939) | 0.2 % (2 of 939) |
| Three matches of one map | 1.6 % (51 of 3186) | 0.2 % (7 of 3186) | 0.1 % (3 of 3186) |
| Twelve matches of one map | 1.7 % (39 of 2311) | 0.5 % (12 of 2311) | 0.1 % (2 of 2311) |
| One match alone | 1.1 % (7 of 650) | 0.3 % (2 of 650) | 0.0 % (0 of 650) |

So about one fair player in 200 comes out at 50 % or more, and a few far higher: somebody's play is always the most unusual
of all. That is why the panel never gives a verdict: watch the moments. In small sets each player is counted once per
set.

**Found:** made-up help put into one real player's recording (`src/suspicion/inject.ts`), one match each in the same
385 matches, and four players per kind helped in every match they played (tuning matches).

| Help | one match, 50 % or more | one match, 10 % or more | all their matches, 50 % or more |
|---|---|---|---|
| *snap*: the view jumps onto a head 40 ms after an enemy shows | 42 of 44 | 42 of 44 | 4 of 4 |
| *smooth*: a helper closes a quarter of the gap every tick, on top of the hand | 33 of 42 | 37 of 42 | 4 of 4 |
| *next*: after a kill, straight onto the next head | 31 of 44 | 41 of 44 | 4 of 4 |
| *trigger*: the shot one tick after an enemy appears | 16 of 43 | 28 of 43 | 4 of 4 |
| *wall*: the view follows a hidden, unknown enemy for 2-4 s now and then | 14 of 43 | 22 of 43 | 4 of 4 |
| *strafe*: every tick in the air gains 96 % of what air control allows | 3 of 41 | 14 of 41 | 4 of 4 |
| *soft*: the view is drawn gently toward enemies near the crosshair | 1 of 42 | 9 of 42 | 1 of 4 |
| *macro*: every spray repeats the first one's mouse movement | 4 of 43 | 4 of 43 | 0 of 4 |
| *backtrack*: half the hits on a moving enemy go where they were 8-12 ticks before | 2 of 43 | 4 of 43 | 0 of 4 |

*Backtrack* is hardly found: a fair hit already meets the enemy 190 ms or more
further back than the shooter's usual in 1 % of hits (spread, and a shot and
its hit matched by time), and on online matches the server's own 200 ms limit
leaves little room above the connection's delay. *macro* is found only where
a player sprays the same gun several times. Subtle help needs several matches
of the same player.

**Matches recorded since the game's update of late 2026** need 3DHeat-CS2 1.15.0. Converted with an older version they lack
the recoil's kick of the view, so bullets that go elsewhere than the view (`silent`) are not judged, and in some of them
the player's commands are wrong, so `fakeangle` is left out for the whole match. Convert them again to have both judged.

With both judged, 139 professional matches of those game versions (190 players, 2026-12-31): nobody at 50 % or more, all
matches together (0 of 190, statistically up to 2.0 %), one match alone (0 of 1390) or three of one map (0 of 1112).
Nobody had a view the server did not allow. Two limits: only 41 of these matches hold the line of sight, so the checks about hidden
enemies count for those alone; and the rule for shots right after a hit on the shooter was found on these same matches
(before it, 7 of 1390 came out at 50 % or more with one match alone).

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
