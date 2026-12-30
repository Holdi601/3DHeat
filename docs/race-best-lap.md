---
title: A simulated best lap
parent: Race analysis
nav_order: 59
---

# A simulated best lap

You drove a lap. How fast could the same car have gone, and what should you try first? A lap simulation works that out and writes a file. Load it beside your lap and the **Race analysis** tab shows the answer.

3DHeat does not simulate anything itself: the file comes from a separate program that knows the game's cars. The viewer shows what the file says.

## Using it

1. Open the **Race analysis** tab.
2. Press **Load lap files…** and pick your lap **and** the simulation's file, together or one after the other.
3. The simulated lap is in the list as a lap of its own, driven by "Simulation". It drives along as a ghost, and the charts compare its speed with yours. From a whole session, the lap it was made for is picked by itself.
4. Press **Analyse** and read **Best possible lap (simulated)** from the top. Every line is one corner and one thing to change. Click it: the cars line up before the corner and drive through it.

## What it tells you

| Part | What it means |
|---|---|
| the big number | the time between your lap and the best lap |
| **driving** | what you would gain on your own line by using more of the car's grip |
| **line** | what a better line adds |
| the sentence | the next step: one change in one corner, and what it gives. It is much smaller than the whole gap, so that you can really drive it on the next lap. "already managed this in corner 6" means you did the same there |
| **How sure** (opened) | which recorded lap came closest to the simulated one in this corner. A corner nobody has driven nearly that fast is marked as not very sure |
| **On paper** (opened) | what the car's physics would allow beyond that. No recorded driver has shown it, so it is not counted |
| **Setup to try** | changes to the car that were faster in the simulation. They are listed apart, never as a mistake of the driver |
| **Checked against these laps** | whose laps the simulation was compared with, and how good these drivers are |

Corners are judged whole: from the first braking for a corner to the first braking for the next one. A corner braked late and left slowly is one result, not a good and a bad one.

**A gap is not an error.** The simulation is not adjusted until it matches your lap. If it is two seconds faster, those are two seconds to look for, as far as the file is sure of them.

## The file

An ordinary `heat3d-lap` file ([file formats](race-loading-laps.md#file-formats)) holding the best lap, with a `coach` block:

| Field | Holds |
|---|---|
| `version` | 1 |
| `lap` | the lap that was judged: `driver`, `seconds` |
| `best`, `paper` | seconds of the best lap, and of the car's lap with all its grip |
| `laps` | every lap it was checked against: `name`, `level` (how good the driver is, in words), `seconds` |
| `corners` | one entry per corner, see below |
| `order` | corner numbers, biggest next step first |
| `setup` | `known` (whether the driven setup was known), `gain` in seconds, `changes`: `kind` (`wing`, `antiRollFront`, `antiRollRear`, `brakeBias`, `finalDrive`), `from`, `to`, `unit` |

A corner: `corner` (its number), `direction`, `start` / `middle` / `end` (positions `[x, y, z]` in the lap's own world), `seconds` and `best` (the two laps' times), `driver` and `line` (the two parts of the gap), `unproven` (what the paper lap has on the best lap), `certainty` (`high`, `medium`, `low`), `closest` (`[name, seconds]`: the recorded lap nearest to the best lap here), and `next`: `gain` in seconds, `shownIn` (a corner where the driver already did it) and `change`, one of

- `{"kind": "brakeLater", "metres": 8}`
- `{"kind": "carrySpeed", "kmh": 3}`
- `{"kind": "driveOut", "kmh": 4}`
- `{"kind": "line", "turnIn": 0.5, "middle": -1.2, "exit": 0.8}`: metres to the outside (+) or the inside (-)

Anything the viewer cannot read is left out; a file with a broken block still loads as a lap. Read by `src/race/coach.ts`, shown by `src/ui/race/CoachSection.tsx`.
