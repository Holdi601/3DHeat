---
title: One match, several recordings
parent: Getting data in
nav_order: 12
---

# One match, several recordings

Two friends play the same match and both record it. Each recording knows its own player best and sees others only when they are near. Load both and 3DHeat can show them as **one match**: everybody once, on one clock, with everything either of them saw.

## Use it

1. Load the recordings together: pick them both, drop them both, or drop the folder they are in. Containers (`.3dheat`) and loose tables (`.parquet` with its `.match.json`) both work.
2. If 3DHeat finds recordings of one match, the loading window says so. **Show as one match** lays them together; **Keep apart** loads them as they are. Your answer is remembered for these files.
3. Once shown as one, the line of the loaded files says how many recordings it is and how exactly their clocks agree. **Show apart** undoes it.

Your files are never changed. The merged match is made in memory each time you load them.

If 3DHeat is not sure, it asks: "These two recordings look like the same match. Is that right?" It never lays an uncertain pair together by itself. If it finds nothing but you know better, choose **These are one match** in the loading window; when nothing in the recordings tells how the clocks go together, type how many seconds later the second one began.

If you kept two recordings apart and change your mind, the same place has **Kept apart: show it as one match**.

In the [Library](library.md) such recordings are one entry with "2 recordings" on its card when the game's own match number proves it, and open as one match.

In a [shared session](multiplayer.md) everybody sees the merged match. Each recording is sent once; every computer lays them together itself.

## How it knows

| Sign | What it says |
| --- | --- |
| The game's own number of the match is in both | The same match |
| Different numbers, another map, another game, or starts more than three hours apart | Two matches |
| No number: the same people were in the same places, and the same things happened at the same moments | Probably the same: you are asked |
| Only one of these agrees | Perhaps the same: you are asked |
| The same player, the same start, the same length | One recording converted twice: not offered |

Two matches of the same friends on the same map fail the test of places: at the same moment the same people stand elsewhere.

## How the clocks are lined up

1. **Things that happened.** A kill with the same killer and victim, the same door, the same line of chat: the time between the two clocks that most of these agree on wins. Things that happen all the time are left out, because they fit anywhere.
2. **A clock that runs faster.** Over a long match one computer's clock can gain on the other's. The gain is measured and taken out, up to 5 seconds in 1,000.
3. **Places.** The ways of people both recordings saw are laid on each other. This is often finer than the events.
4. **Rounds.** If one player joined in round three, or a converter leaves another break between rounds, each round is lined up by itself.

What is left is the uncertainty shown, for example "clocks agree to 0.02 s".

## What is taken from where

- **One person is one person.** The same name, the same name with a clan tag, or two names that are in the same place all along. Numbered bots ("Suspect 2") are never matched by their number alone, since each computer numbers them itself: they must go together for at least 10 seconds, or the same thing must happen to them at the same moment. If some are left that could be the same one, 3DHeat says so and the recordings **stay two**: their kills would count twice otherwise.
- **Places:** a player's own recording comes first. For everybody else, the recording that saw them most. The others fill the gaps only.
- **Events** (kills, hits, shots, chat): one that both hold counts once. What one of them lacks, like the weapon, is filled in from the other.
- **Damage** learned late, as one sum when a target comes back into sight, is not added to the hits that make it up.
- **Shots:** a player's own recording has all of their shots, so shots others think they saw from them are not added.
- **Sides** that are named from the recorder's view ("ally", "enemy") become one pair of sides.
- **Contradictions** stay visible: the first recording's word is shown, the other's is kept beside it.

Every row says where it is from, in two columns you can filter by and see when you click a point:

| Column | Holds |
| --- | --- |
| `recordedBy` | The recorder the row comes from, or several joined with ` + ` where they all hold it |
| `recordingsDiffer` | What another recording says otherwise about the same event |

## What a second recording brings, by game

| Game | Adds | Can contradict |
| --- | --- | --- |
| Ready or Not | The other player's own way, view and health; suspects and civilians out of the first one's sight | Bots are numbered by each computer; team numbers |
| War Thunder | The other's own flight data and instruments; vehicles the first never spotted | Places of far vehicles are guessed between sightings; each life is a track of its own |
| World of Warships | Ships spotted only near the other; more shots, hits and damage; the other ship's name | "Ally" and "enemy"; damage learned late; the computers' own clocks |
| World of Tanks | Tanks spotted only by the other side, damage they saw | The same as World of Warships |
| DCS, Tacview files | Units out of the first one's range | Only as good as each export; the mission's clock is usually the same |
| Rainbow Six Siege | Rounds the first player missed | Breaks between rounds |
| Counter-Strike 2, Dota 2, Deadlock | Nothing: these demos are the server's and hold everybody | - |
| Racing and other telemetry | Each driver's own car | Each clock starts by itself |
| Videos (Battlefield 6 and others) | The other player's way | See below |

## Limits

- **Videos read from the minimap** each have an origin of their own: the piece of map that video showed. Two of them cannot be laid on each other yet. Videos placed on the level can.
- Both recordings must use the same coordinates: the same axes, units and origin. If they do not, 3DHeat says so and keeps them apart.
- Up to 16 recordings of one match, together at most 12 million rows.
- What lies beside the table in its file (objectives, raw messages) is taken from the first recording, the one that ran longest.
- In a pick of more than eight recordings, those without the game's own number of the match are only compared when they are on one map and began within 15 minutes of each other.
- Raw replay files are not looked at. Convert them first; in the desktop app this happens when you open them.

## For developers

The code is in [`src/samematch`](https://github.com/Holdi601/3DHeat/tree/main/src/samematch): `facts.ts` reads what a recording says, `recognise.ts` decides whether two show one match, `align.ts` and `rounds.ts` line up the clocks, `people.ts` finds who is who, `plan.ts` picks the best source of every row, `merge.ts` writes the result, `find.ts` looks through a pick. It runs in a worker. The result is an ordinary [`.3dheat` container](container.md) made in memory, so every view, the session and the desktop app open it like any match; its manifest names the recordings, their offsets and what was counted once under `extensions["3dheat/same-match"]`. The same recordings give the same file on every computer.

`npx vitest run src/samematch` checks it with made-up matches: another start, a clock that runs faster, a player who leaves early, one person under two names, bots with other numbers, two matches of the same friends, overlapping events, hundreds of matches drawn at random and compared with what really happened (`random.test.ts`), damage learned late, rounds with other breaks, three recordings. `node tools/smoke-same-match.mjs` does it in a browser, with a session over a bad line.
