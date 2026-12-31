---
title: Figure overlay
parent: Heat modes
nav_order: 8
---

# Figure overlay (box replay)

A little movie: one figure for each person, moving as time runs, with a trail behind it.

The mode is called **Figure overlay** in the mode bar. This page used to be called "box replay", because before figures existed each person was a box; "figure replay" and "box replay" mean the same thing. **Figure overlay** has no number key: pick it in the mode bar. It draws one figure (or box) per [person](glossary.md), moving along the [timeline](timeline.md), with optional look rays and trails. It is playback rather than density: *who was where, when*. It needs a person column; without a time column every sample is drawn at once.

![The figure overlay on demo tanks, paused at about 30 s, with 30 s trails and the Team viewer panel open](assets/img/en/box-replay-overlay.webp)

## How to use it

1. Load data with a person column and a time column.
2. Pick **Figure overlay** in the mode bar.
3. Switch the timeline to **Play** and press play (`K`).
4. Open **Players as blocks** (formerly Team viewer) to change **Trail length**, the figure size or the look rays.

No heat is drawn in this mode, and the adaptive sprite budget is idle.

By default each person is drawn as the figure of what they are rather than a box - see [Figures](figures.md) for which figure a unit gets, and [Match replay](match-replay.md) for labels, the follow camera, measuring between two units and the event list.

## The Team viewer panel

Shown instead of the heat panels in this mode.

| Control | Default | Range (jog) | Meaning |
|---|---|---|---|
| **Figures instead of boxes** | on | | Each person as the figure of what they are: a soldier on foot, the tank or aircraft the data names. What the data says nothing about stays a box. |
| **Figure size** | 1× | | 1× is true size. |
| **Smallest figure on screen** | 36 px | 0 = always true size | True size up close; further away figures grow to stay this many pixels long. |
| **Explosions and shots** | All; This match when more than three play at once | This match, All, Off | Weapons in flight with smoke, tracers, impacts, hits and kills. Tracers inferred from a hit are dashed. *This match*: only those of the match the followed or clicked unit plays in ([Matches played together](match-replay.md#weapons-decoys-and-tracers)). |
| **Block size** | entity size, or extent / 500, on load | 0.05-200 m, logarithmic (5000) | Edge length of each box. See [entity size](sessions-persons-groups.md#entity-size). |
| **Interpolate between samples** | on | | Between two samples of the same person in the same session, place the box on a smooth curve through them. Never across a session boundary. Fast fliers (aircraft, missiles, and units the data names no kind for) point their nose along that curve; ships, vehicles and people keep the heading their data records, so a ship never shakes about its course or turns round when it goes astern. Where a recording stamped its samples when they arrived rather than when they were true (a World of Warships replay's position packets come bunched: none for 0.3 s, then two 0.02 s apart, while the steps along the water stay even), the curve takes each sample's time from its neighbours' pace instead, so the unit does not stop and sprint a few times a second; stamps only a little off, and units speeding up, slowing down or sampled unevenly, keep their own times. A unit the recording has not seen yet is not drawn: its first rows may be its shots and where they struck, not where it is. |
| **Show look direction** | on | | A ray from each box along the person's look direction (needs [look columns](axes-units-and-time.md#look-direction)). |
| **Look ray length** | entity size × 4, or extent / 200, on load | 0.5-500 m, logarithmic (20,000) | Shown while look direction is on. |
| **Trail length** | 8 s | 0-300 s (86,400); 0 = off | Seconds of history drawn behind each person. |
| **Draw every raw sample** | off | | A box per stored sample in the window rather than one interpolated box per person. Subsampled to stay interactive. |

Hints in the panel explain that interpolation and trails join samples within one session only, and, when the load has [shared names](sessions-persons-groups.md#names-worn-by-several-things-at-once), how many names are drawn as single samples.

## The session being played

With a session column, the **Match** picker at the top of the sidebar ([Sessions](sessions-persons-groups.md#the-session-picker)) decides which match is played back. The busiest is chosen on load. Only rows of that session become boxes and trails, and the timeline runs over that session's span instead of the whole dataset's. *All matches* plays every session at once, still never joining samples across sessions.

## What is drawn when

From [`TrackCursor`](https://github.com/Holdi601/3DHeat/blob/main/src/data/tracks.ts):

**Live boxes** (Play mode, raw samples off). For each visible person, their latest sample at or before the playhead:

- If the person has a next sample, it is in the same session, and the name is not shared, the box is placed between the two samples in proportion to time, with the yaw interpolated along the shorter way round and the pitch linearly (when *Interpolate* is on).
- Otherwise the box stays at the last sample for the **Fallback life** of the timeline (default 10 s) and is then dropped, so eliminated players do not linger.
- With figures on, a thing leaves when its data does ([`despawn.ts`](https://github.com/Holdi601/3DHeat/blob/main/src/data/despawn.ts)): at its end row (`despawn`, `removed`, `left`...); where the data ends things with such rows (War Thunder), one without an end row stays until its next row. A **munition** - a bomb, rocket, missile, torpedo, shell or dropped load, by its `kind` or `type` (`Weapon+...`, `Projectile+...`) - is the exception: it is drawn from its first row to its last and gone at most 1 s after (`MUNITION_HOLD`), so a bomb whose data ends without an end row never hangs frozen in the sky.

**All mode** ignores the playhead and draws every sample in range as a box.

**Raw samples** draws a box per stored sample in the window: the *Span* with the *Window* history, everything up to the playhead otherwise. A sample's box is made once and kept on the graphics card (24 bytes), a few blocks of 16,384 a frame with the newest first, so after a jump or another choice of people the boxes fill in over a moment. Where the card has no room for all of them (a quarter of the GPU budget, or half of what is left of it), every *k*th is drawn over the whole window. A line over the view says how many are not shown.

**Trails** (when the trail length is above 0 and raw samples are not drawn): a line between each pair of consecutive samples of a person within the last *trail length* seconds up to the playhead, fading from 80% opacity to transparent with age. A trail stops at a session change and is not drawn for shared names. At most 131,072 vertices; with more, rows are skipped evenly.

**Who is visible:** a person is hidden when their group is unticked in the [Teams list](teams-list.md) (their group being that of their first row), when a group filter excludes it, or when the [Entities](entities.md) panel has a selection that does not include them. Column [filters](filters.md) do not apply to boxes.

## Colours

One hue family per group and one shade per member, so a glance tells you which side someone is on ([`teamMemberColor`](https://github.com/Holdi601/3DHeat/blob/main/src/render/colors.ts)). Group hues cycle through a fixed list of ten - blue, red, green, amber, violet, cyan, magenta, lime, orange, indigo - and members of a group are spread across lightness 42-76% and saturation 90-65%.

## Notes

- The figure overlay rebuilds its figures only when something changes; an idle frame redraws the last ones.
- The *Cubes* line of the [stats overlay](performance-and-stats.md) (developer tools) counts the boxes on screen.
- The figure overlay draws in the same scene as the level, so [depth of field](camera.md#depth-of-field) blurs the boxes but never the heat.
