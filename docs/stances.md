---
title: Stances and movement
parent: Figures
grand_parent: Replay
nav_order: 4
---

# Stances and movement

In the [replay](match-replay.md) a person stands, crouches, kneels, lies, leans, walks, runs and jumps as the player did, and moves from one stance to the next instead of switching. This page says which columns the figures read, and what each game's files hold.

Moving needs nothing but positions over time: a figure walks or runs by its own speed over the ground, in any direction, for every game. Stances need the file to say them. Where a file says nothing about them, people stand; the viewer does not guess a stance.

**In the list of players** (new layout, Match › Players) a small sign beside a name says that the player is crouched, lying or in the air at the playhead. Standing shows none, nor does a knocked-out player. The sign reads the same columns as the figures. **Display › People and stances** says what the recording holds (crouched, lying, in the air, leaning, knocked out) and what it does not: people then stand, nothing is guessed.

**People move through their stances**, the switch at the top of that part, is on by default. Off, everybody stands and glides along; the dead still lie.

## The columns

One set for every game. 3DHeat's own converters write these names, and your own data can use them too. Upper and lower case make no difference.

| Column | Holds | Also read as |
|---|---|---|
| `stance` | `stand`, `crouch`, `prone` (on the belly), `supine` (on the back), `down` (alive, but knocked out); or the codes 0, 1, 2, 3 | `posture`, `pose`; words such as standing, crouched, kneeling, crawling, lying |
| `crouch` | how far down into a crouch: 0 to 1, or a flag | `duck`, `duck_amount`, `ducking`, `ducked`, `crouching`, `crouched`, `is_crouching`, `is_ducking` |
| `prone` | how far from a crouch to lying: 0 to 1, or a flag | `proning`, `is_prone`, `crawling` |
| `lean` | -1 (the player's own left) to 1 (right), or `left`, `right`, `none` | `leaning`, `peek` |
| `airborne` | 1 with no ground under the feet | `in_air`, `is_airborne`, `jumping`; or the opposite, `on_ground`, `grounded`, `is_on_ground` |
| `downed` | 1 while alive but knocked out: on the back (face down where `stance` says prone, e.g. cuffed where they fell) | `is_downed`, `unconscious` |
| `aiming` | 1 while aiming down the sights: the weapon at the eye, at 0 carried at the ready. Read where there is no `weaponState` | `is_aiming`, `ads`, `is_ads` |
| `zipline` | 1 while hanging on a zip line: a hero with a clip for it hangs on it | `on_zipline`, `ziplining` |
| `climbing` | 1 while on a ladder: hands and feet go up in turn with the height, whatever they hold is put away | `is_climbing`, `ladder`, `on_ladder`; or a movement type that names it (`movetype` 9 of Counter-Strike tables) |
| `movestyle` | the game's own name of the way a person moves (Ready or Not: `male01_suspect_rifle_strafe`): picks the set of the game's own clips (below) | `move_style`, `movementstyle` |
| `surrender` | 1 while the hands are up, giving up (a fake surrender looks the same) | `surrendered`, `surrendering`, `hands_up`, `fakesurrender`, `surrendercomplete` (any case) |
| `cuffed` | 1 while the hands are bound behind the back | `arrested`, `handcuffed`, `zipcuffed`, `restrained`, `detained` |
| `weaponstate` | how the hands hold the weapon (Ready or Not tables call it weaponState): `ready` (at the hip), `low_ready` (pointed down), `high_ready` (pointed up), `ads` (at the eye, following the aim), `holstered` (put away: the arms swing) | `weapon_state`, `weaponpose`; words such as aiming, high, low, holster |
| `heldItem`, or `item` where a table has no such column | the item in the hands, in the game's own words (Ready or Not: `G3A4`, `Tablet`, `None`; Rainbow Six: `L85A2`, `Drone`, `None`; Counter-Strike: `AK-47`, `Knife`): a person drawn from the game's model pack holds that weapon or gadget from the pack, true size, posed by the weapon state; put away while holstered, cowering, with the hands up or bound, and where the cell is `None` or an item the pack has no model of (never another weapon in its place). An empty cell says nothing: they hold what they held. Each row's own item, in its own colours: switching to the pistol, a grenade or the tablet shows it. People moved by their game's own animations take a moment for a new item's figure the first time it appears, and stay as they were drawn until it is there. Large crowds drawn on the GPU hold one item a person for now (the one they hold most; at the rows they hold another the hands are empty) | `activeitem`, `equippeditem`, `activeweapon`, `currentweapon`; a weapon column where the load has it |
| `attachments` | what is fitted to the weapon in the hands, in the game's own names, one after another with a vertical bar between them (character 124), an empty place for a slot with nothing on it (Ready or Not has eight: scope, muzzle, underbarrel, overbarrel, illuminator, grip, stock, magazine; `Scope_Holosight_HS510C` is a scope): each part sits on the weapon where the game puts it, and hides what the game hides under it, such as the iron sight. An empty cell: the weapon as the game builds it; names the pack does not have are left off | `weaponattachments`, `weapon_attachments` |
| `weaponLight` | 1 while the lamp on the weapon is on: a small cone of light from it. It fades out in the air after 2.5 m and lights nothing up | `weapon_light`, `flashlight_on` |
| `weaponLaser` | 1 while the laser on the weapon is on, 2 while only the infrared one is: a thin line from it, pale for the infrared one. It fades out after 10 m, whatever it points at | `weapon_laser`, `laser_on` |
| `behaviour` | the game's own word for what a person is doing; `cowering` (any case) shows them down in a crouch with the hands over the head, over any weapon state (no other word changes the figure, and nothing is guessed from movement) | `behavior` |

- A number says more than a word. With `crouch` and `prone` a figure is exactly as low as the player was at that moment; with `stance` alone it takes 0.3 seconds for a step. Where both are there, the numbers say how low, the word which way up.
- An empty cell means *not known*, not *standing*: the figure stays as it was.
- These columns are always loaded, however many other columns the file has.
- Without an `airborne` column, people who rise or fall as in a jump are shown in the air; stairs and lifts are not taken for jumps.
- Hands up and bound hands go with any stance: standing or kneeling with the hands up, kneeling or lying with them bound. Kneeling comes from the stance (`crouch`). Bound hands win over hands up. A shot, a reload or a plant shows instead while it lasts.
- The weapon state shows standing or kneeling, when the hands are neither up nor bound: a figure with free arms holds a long gun at the shoulder (at the hip, pointed down, pointed up, or at the eye), both hands on it at any aim, each arm solved to its hand; a figure with its own weapon turns it down or up. Lying, it changes nothing. An empty cell or another word: the arms swing as they walk. Large loads whose people the graphics card places show the same arms (weapon state, hands up, cuffed), switching at each recorded position where near people blend; the desktop app's own track builder does not read these columns yet.

## What each game's files hold

| Game | In the recording | Columns | From |
|---|---|---|---|
| Counter-Strike 2 | crouch as a share, in the air, walking key, on a ladder | `duck`, `airborne`, `walking`, `movetype` | CS2 reader; tables that lack the columns need converting again |
| Rainbow Six Siege | standing, crouched, prone and the way between; lean; aiming | `stance`, `crouch`, `prone`, `lean`, `aiming` | Siege reader 0.17.0 |
| Squad (server demos) | standing, crouched, prone, wounded; falling; aiming (players, not bots) | `stance`, `airborne`, `aiming` | Squad reader 0.8.0 |
| Deadlock | ducked or sliding; in the air; on a zip line | `crouch`, `airborne`, `zipline` | Deadlock reader 0.2.0 |
| Ready or Not | crouched, down (knocked out or playing dead), lean; hands up, arrested (kneeling, or face down when knocked out); weapon held at the hip, low or high ready, aimed down the sights, or holstered; cowering (over-the-rifle aim and prone are not in the game's recordings) | `stance`, `crouch`, `lean`, `downed`, `surrendered`, `fakeSurrender`, `surrenderComplete`, `arrested`, `weaponState`, `behaviour` | Ready or Not reader 0.3.0 (0.2.x files had no people: convert them again) |
| Arma 3 (OCAP) | knocked out; no stance | `Downed`, only where someone was | the viewer, straight from the file |
| Arma Reforger | no stance | | |
| Dota 2 | heroes have none | | |
| DCS and other Tacview files | none for infantry | | |
| VALORANT (published match data) | knocked down; no crouch | `downed` | VALORANT reader |

People whose files say no stance still walk and run by their speed, turn, fall when killed and act by their events. They are shown standing, and the unit card says so: **standing (assumed, not recorded)**. Who is in a vehicle sits, see [Match replay](match-replay.md). Where a file has a place only every second or so (Arma 3, Arma Reforger), people move along a smooth curve between the places and the legs turn with it.

## Weapon held, state and side

Where a recording says more of its people, the match replay shows it for every game alike:

| What | Columns | Words |
|---|---|---|
| Weapon held | `weaponState` (also `weapon_state`, `weaponPose`) | `ads`, `high_ready`, `low_ready`, `ready` (at the hip), `holstered` |
| Surrendered, cuffed, reported, cowering, dead | flags `surrendered`, `arrested` / `cuffed`, `reported`, `cowering`, `dead` (1 yes, 0 no, -1 not known) | or the words of `behaviour` (`cowering`, `cuffed`) and `healthStatus` (`HS_Dead`) |
| Side | `kind` (also `side`, `faction`, `role`) | `officer` / `swat` / `player`, `suspect` / `enemy`, `civilian` / `hostage`; with an `ai` flag a player and an AI team mate are told apart |

They are label values and card values (**Weapon held**, **State**, **Side**), and on the Display page under **People and stances** ticks that leave out people while they hold the weapon so, are in that state or on that side. Unticked is an ordinary filter: the filter bar shows it as a chip ("Side: without civilian") and the heat leaves the same moments out. A player cannot be told from an AI team mate where the file has no `ai` flag; where it flags suspects and civilians too (Ready or Not), players and AI team mates are one tick.

## Which figures move

- **Built figures** (soldiers, operators, most heroes) and **game models** alike, on every graphics backend.
- A game model with joints in its pack (`rig` in `model-pack.json`: Siege operators, Arma 3 soldiers, Counter-Strike agents and Dota 2 heroes written by the current readers) bends at its own joints. A model without them gets joints from its own shape: feet, legs, body and arms are found in the mesh, and arms held out in a T or A are lowered. A model made in a firing stance (Arma's, Reforger's and Battlefield's soldiers) stands up first: its legs are laid straight under the hips, as the walk needs them. A person of a pack that came without joints takes those the others of the pack share, where their feet stand alike.
- Figures that do not stand on two legs - riders, serpents, beasts, robes to the floor, a pilot under a parachute - glide along as they are.

## The movement

- The foot on the ground stays where it stands while the body passes over it; the stride grows with the speed. The heel comes up before the foot leaves and the toes are up as it lands, the hips stay nearly level, and a runner is in the air between two steps. Moving backwards they step backwards, going aside the legs turn that way and the upper body keeps looking where the player looked.
- Everything follows from the time on the playhead alone. Slow motion, playing backwards and jumping to a moment show the same pose at the same time.
- In crowds of thousands of people - many matches played over each other -, drawn whole on the graphics card, everyone walks, crouches, lies and jumps too. There a killed person falls, but the actions (reload, plant) and the hands up or bound are not played.
- Counter-Strike people hold the weapon, knife or grenade their row names, from the model pack, at the ready; another one comes up from below. Without that column in the load the hands are empty. A knife or a grenade is held in the right hand alone, the left arm swings; at its `throw` row the grenade goes over the shoulder and leaves the hand, at a `slash` row the knife comes down. On a long gun the left hand goes forward to the handguard (where the model names no place for it, an estimate from its length).
- One who stands and looks round turns the body over the feet first; past fifty degrees the feet step round after it.
- The arms take a quarter of a second from one way of holding the weapon to another. A shot is fired from the way it is held.

### The game's own clips

Where the model pack holds the game's own animations for its people, they move by those instead: walking, running, sprinting and crouching in eight directions, for each way of moving the recording names (officer, rifle, pistol, unarmed, scared, cuffed, giving up ...), the arms as the weapon state says, reloading, turning, falling. A movement the pack holds for the whole body (giving up, staggering from a hit) moves the legs as well while the person stands; while they walk it moves the arms alone. The steps are as long as the clip's own and go by the metres walked, so a foot on the ground stays there. Ready or Not's reader writes them with `heat3d-ron models`, or `heat3d-ron clips` for a pack made before (`people.clips.glb` and a `.skin.glb` a figure). For now some two hundred people at a time; more, and very large loads, move as built figures do. Their feet stand still while they are on the ground: a recorded stride is put right once for the way really gone, and between a walk and a run one of the two is played faster or slower instead of a mixture of both. Where a row names the game's own animation (Ready or Not: `animation tp_spct_python_reload_morale_01` beside a reload, a magazine check, evidence picked up, cuffing, a pushed door, giving up, a hit), the person plays that clip from the pack for its own length, coming in and going out over a quarter of a second (a sixth of a shorter clip). Where the pack has no such clip (packs made before the reader of Unreal's ACL compression lack the G3's reload and magazine check, a flashbang's blinding, the arrest pairs and the pain clips), a reload or magazine check plays the generic one and anything else leaves the figure's own movement.

Heroes of Dota 2 and Deadlock have clips of their own each: they run by the metres gone, and in Deadlock crouch, creep, slide (crouched at five metres a second and more) and hang on zip lines where the recording says so. Their abilities, attacks and stuns play over that. Rainbow Six operators have clips of their own too, and hold the weapon of the row where the game's own model of it says the right hand goes. Coats, dresses and capes hang on the body and go along: the games work their cloth out as they run, and no clip has it.

- The same in the desktop app, also for loads so large that the app prepares them itself.

### Hit marks on people who move

Where a recording says at which point of the body a person was hit, the mark lies on the part it struck and goes with it: on a forearm it is raised with the weapon, on a thigh it runs along, on one who fell it lies with them. That holds for the walk 3DHeat works out and for the game's own clips, whatever the person holds. In crowds drawn whole on the graphics card the marks stay where the figure has that point when it stands still.

See [Figures](figures.md) for the models, lean and actions.
