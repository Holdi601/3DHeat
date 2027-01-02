---
title: A simulated best lap
parent: Race analysis
nav_order: 59
---

# A simulated best lap

You drove a lap. How fast could the same car have gone, and what should you try first? A lap simulation works that out and writes a file. Load it beside your lap and the **Race analysis** tab shows the answer.

3DHeat does not simulate anything itself: the file comes from a separate program that knows the game's cars. The viewer shows what the file says.

## With a button

In the app, with a [lap tool](#lap-tools) for your game on this computer, there is nothing to load by hand:

1. Open your laps in the **Race analysis** tab: pick a course and a car under [Your laps on this computer](race-loading-laps.md#your-laps-on-this-computer), or load your files.
2. Under **Best possible lap (simulated)**, pick the lap you want to improve (your quickest one is picked already) and press **Find my best lap**.
3. Go on working. It takes a few minutes, longer while the computer is busy: the tool steps back behind the programs you use. **Cancel** ends it. When it is done, its lap is loaded by itself.

Some tools know a game's cars and need the game on this computer. Others learn from your laps alone what you and the car can do, and work for every racing game whose laps hold the pedals and the way driven. Load a few laps of the same car on the same track for those: the more you load, the better they know the car. The result then shows what you can already do, put together in one lap. The car itself may have more in it.

Without such a tool, or in a plain browser, there is no button. A lap that was not driven from line to line cannot be used.

## With a file

1. Open the **Race analysis** tab.
2. Press **Load lap files…** and pick your lap **and** the simulation's file, together or one after the other.
3. The simulated lap is in the list as a lap of its own, driven by "Simulation". It drives along as a ghost, and the charts compare its speed with yours. From a whole session, the lap it was made for is picked by itself.
4. Press **Analyse** and read **Best possible lap (simulated)** from the top. Every line is one corner. The three where another lap gained the most come first, **Show all corners** opens the rest. Click a line: the cars line up before the corner and drive through it.

Load several laps of the same car, not only one: where another lap was faster through the corner, the line says what was different there, for example *Lap 4 was 0.45 s faster here, with the brakes on 8 m later, 5 km/h more at the slowest point and full throttle 20 m earlier.* Below it is what its line did: *turned in 10 m later and 1.5 m further out at the slowest point.* One more lap already helps; with only one lap loaded the list says so.

## What it tells you

| Part | What it means |
|---|---|
| **Measured**, at the top | how much faster other laps of the same car already were in the first three corners, added up; below it the time of a lap made of your quickest run through every corner. Each of them was really driven, only not in one lap |
| **Calculated**, below the corners | the time between your lap and the simulated best lap, and right beside it how far off that can be (*7.06 s, give or take 3.5 s*). With no quicker lap loaded it stands at the top |
| **driving** | what you would gain on your own line by using more of the car's grip |
| **line** | what a better line adds |
| **Measured** | another loaded lap of the same car was faster here: by how much, and what it did differently with the brakes, the slowest point, the throttle, the speed on the way out and the line. Both laps were really driven |
| **Rule of thumb** | no other loaded lap was faster here, so there is only what is right in about 3 of 4 corners: more speed at the slowest point |
| **Calculated only** (opened) | the simulation's next step: one change in one corner, and what it gives. It is much smaller than the whole gap, so that you can really drive it on the next lap. "already worked in corner 6" means you did the same there |
| **How sure** (opened) | which recorded lap came closest to the simulated one in this corner. A corner nobody has driven nearly that fast is marked as not very sure |
| **On paper** (opened) | what the car's physics would allow beyond that. No recorded driver has shown it, so it is not counted |
| **The recording does not say …** | what is not known about your lap, such as the setup or the fuel, and how far that can move the best lap. A corner where this matters says so when you open it, and counts as less sure |
| **Setup to try** | changes to the car that were faster in the simulation. They are listed apart, never as a mistake of the driver |
| **Checked against these laps** | whose laps the simulation was compared with, and how good these drivers are |

A rally stage works the same way: the run from the start to the finish takes the place of the lap.

**Which to follow first?** The measured line. It was checked like this: the simulation and the list saw only a driver's slower laps, and what they said was compared with the fast laps of the same driver, which were held back. The list was set up on 22 groups of laps (one driver, one car, one circuit) and then checked once on 40 others, each with another car or another circuit (four of them driven by a computer):

| Checked on the 40 groups kept out | Result |
|---|---|
| The first three corners, with one more lap loaded | 93 % of the most time any three corners held |
| The first three corners, with a single lap | 83 % (picked at random: 49 %) |
| Another lap was faster with more speed at the slowest point | the fast laps had more there too in 89 % of the corners |
| ... with full throttle earlier | 85 % |
| ... with the brakes on later | 79 % |
| ... turned in earlier or later | 88 % |
| ... drove further in or out | 77 % |

Where no lap was faster there is only the rule of thumb, more speed at the slowest point: right in 80 % of the first three corners and 75 % of all corners. The simulation's own next step was right less often, in 68 % and 69 %. That is why it is only in the opened row. "Full throttle earlier" is no rule: without a lap that shows it, it was right in only half of those corners.

Corners are judged whole: from the first braking for a corner to the first braking for the next one. A corner braked late and left slowly is one result, not a good and a bad one.

**A gap is not an error.** The simulation is not adjusted until it matches your lap. If it is two seconds faster, those are two seconds to look for, as far as the file is sure of them.

## The file

An ordinary `heat3d-lap` file ([file formats](race-loading-laps.md#file-formats)) holding the best lap, with a `coach` block:

| Field | Holds |
|---|---|
| `version` | 1 |
| `lap` | the lap that was judged: `driver` (a name, or `#4` for the fourth lap in the recording), `seconds` |
| `best`, `paper` | seconds of the best lap, and of the car's lap with all its grip |
| `laps` | every lap it was checked against: `name`, `level` (how good the driver is, in words), `seconds` |
| `corners` | one entry per corner, see below |
| `order` | corner numbers that have a next step, the most time to the best lap first |
| `unsure` | what the recording does not say: `missing`, a list of `kind` (`setup`, `setupGuessed`, `fuel`, `tyres`: how warm they were, `compound`: which ones were fitted, `crew`: the weight of the people on board, `trackGrip`, `air`, `driver`, `car`: a car not checked against fast drivers yet, `parts`: parts of the car the simulation leaves out, with `parts` one or more of `hybrid`, `drs`, `movingWings`, `wet`: a wet road, slower only, `damage`: not counted, without a number, `ownLaps`: worked out from recorded laps alone, `gap`: the recorder lost a piece of the lap, with `corners` the numbers of the corners left out, without a number) and `seconds` (how far it can move the best lap) |
| `influences` | optional: what the car carried or drove on that cost the best lap time, worked out with the game's own values. Each has `inflId` (`fuel`, `tyre-temp`, `tyre-pressure`, `track-grip`), `inflSeconds`, and `inflLevel` (litres) for fuel or `inflFactor` (0.97 = 3 % less grip) for the others. `inflChecked: true` only when real laps confirmed the size of the time; without it the line says "Calculated, not checked against real laps" |
| `setup` | `known` (whether the driven setup was known), `from` (`given`, `guessed`: the one saved last before the drive, `standard`), `gain` in seconds, `changes`: `kind` (`wing`, `antiRollFront`, `antiRollRear`, `brakeBias`, `finalDrive`), `from`, `to`, `unit` |

A corner: `corner` (its number), `direction`, `start` / `middle` / `end` (positions `[x, y, z]` in the lap's own world), `seconds` and `best` (the two laps' times), `driver` and `line` (the two parts of the gap), `unproven` (what the paper lap has on the best lap), `unsure` (seconds what is not known can move this corner), `certainty` (`high`, `medium`, `low`), `closest` (`[name, seconds]`: the recorded lap nearest to the best lap here), and `next`: `gain` in seconds, `shownIn` (a corner where the driver already did it) and `change`, one of

- `{"kind": "brakeLater", "metres": 8}`
- `{"kind": "carrySpeed", "kmh": 3}`
- `{"kind": "driveOut", "kmh": 4}`
- `{"kind": "line", "turnIn": 0.5, "middle": -1.2, "exit": 0.8}`: metres to the outside (+) or the inside (-)

Anything the viewer cannot read is left out; a file with a broken block still loads as a lap. Read by `src/race/coach.ts`, shown by `src/ui/race/CoachSection.tsx`.

## Lap tools

A lap tool is a program on your computer that takes a recorded lap and writes the file above. 3DHeat has none of its own and downloads none. Put one into a folder of its own in the app's data folder (Windows: `%LOCALAPPDATA%\3DHeat\lap-tools\my-tool\`), with a `lap-tool.json` beside it:

```json
{
  "format": "3dheat-lap-tool", "version": 1,
  "name": "My lap tool", "games": ["some-game"],
  "program": "tool.exe",
  "args": ["--in", "{in}", "--out", "{out}", "--threads", "{threads}"],
  "lapArgs": ["--lap", "{lap}"]
}
```

- `games`: the `game` of the recordings it takes.
- `"anyGame": true` (optional): it needs nothing of the game but how the laps were driven, and is offered for whole laps of every other game too. It then gets a `heat3d-session` the viewer writes: the picked lap as number 1 and up to seven more of the same car and course that are loaded, quickest first, with `time`, `x`, `y`, `z`, `speed`, `throttle`, `brake` and `gear`.
- `{in}` is the recording as it was loaded, `{out}` the file to write, `{threads}` how many threads it may use (half of the computer's, at most 8). `lapArgs` are added when the recording numbers its laps.
- On standard output, one JSON object per line: `{"progress": 0.4, "step": "lines"}` (steps with words of their own: `reading`, `track`, `lines`, `setups`), or `{"error": "noCar", "text": "..."}` where it cannot go on (codes with words of their own: `noGame`, `noCar`, `noTrack`, `noLap`, `holes`).

One runs at a time, at below-normal priority on Windows, and it ends with the app. Started by `native/crates/extractors/src/lap_tool.rs`, asked for by `src/race/lapTool.ts`.
