---
title: Timeline and playback
nav_order: 5
---

# Timeline and playback

The bar under the picture is like a video player: you can play the data as a movie, pause it, jump around and change the speed.

![The timeline bar: 1 All/Play, 2 transport buttons, 3 clock, 4 Speed, 5 History, with Window and a Span of 30 s](assets/img/en/timeline-bar.webp)

The bar under the view is the timeline ([`Timeline.tsx`](https://github.com/Holdi601/3DHeat/blob/main/src/ui/Timeline.tsx)). It decides which rows are visible at any moment. It needs a time column; without one the whole bar is disabled, the view stays in **All**, and the sidebar says *No time column in this data - the timeline is disabled and every datapoint is shown at once.*

## All and Play

Two top-level modes, because they answer different questions.

- **All** (the default on every load) ignores the playhead entirely and shows every row that passes the filters. It is the "where does this happen" view, and it is not the same as scrubbing to the end. The scrubber is disabled and the clock reads `all · <span> of data`.
- **Play** runs the data as a timelapse. The scrubber, the transport and the history settings appear.

Choosing **All** also stops playback.

## The controls

| Control | Default | Meaning |
|---|---|---|
| Scrubber | the start | The playhead. Drag to seek; 20,000 steps across the range. |
| **All** / **Play** | All | See above. |
| ▶ / ❚❚ | paused | Play or pause; also `K`. |
| ◀ **Play backwards (J)** | | Plays the data in reverse. Shown in the **Figure overlay** mode only; the key `J` works in every mode (see [Keyboard](#keyboard)). |
| ⏮ | | Back to the start of the range. |
| Clock | | `elapsed / total` as `mm:ss` (or `h:mm:ss`); tenths (`mm:ss.s`) while playing slower than 0.3×, frame by frame, and, when the time column is an absolute timestamp, the wall-clock time of day of the playhead as `HH:MM:SSZ` (UTC). |
| **Speed** | 1× | Dataset seconds per real second. The menu has 17 steps from 0.01× to 1800× (0.01, 0.02, 0.05, 0.1, 0.25, 0.5, 1, 2, 4, 8, 16, 32, 64, 128, 256, 600, 1800), plus **Custom…**: type any speed from 0.001× to 3600× (for example 0.3 or 12) and press Enter; Esc keeps the current speed. The last speed is remembered for the next visit (see [Stored settings](ref-settings-storage.md)). |
| **History** | Cumulative | What counts as visible at the playhead: *Cumulative*, *Window* or *Lifetime* (below). |
| **Span** (Window; in Lines mode also Lifetime) | 30 s | Length of the window ending at the playhead; at least 0.01 s. In [Line heat](line-heat.md#playback) it is the tail length. |
| **Fallback life** (Lifetime only, not in Lines mode) | 10 s | How long a datapoint with no next sample of its person stays visible. |
| **Fade** (Lifetime only, not in Lines mode) | 0.4 | Fraction of each datapoint's life spent fading out, 0-1. |
| **Loop** | on | At the end, start again; off stops at the end. |
| Right side | | The dataset's name. |

The **range** is the dataset's time span - or, in the [figure overlay](box-replay.md) with a session selected, that session's span.

In the Match tab, data with rounds has the match's rounds over the bar and the previous round, next round and replay buttons beside Play; the bar then covers the round, or the whole match, and what happens at a round's end is chosen there instead of with Loop ([Rounds](match-replay.md#rounds)).

## History

In Play mode:

- **Cumulative** - everything from the start of the range up to the playhead. Heat builds up as it plays.
- **Window** - a fixed span of history ending at the playhead (*Span*).
- **Lifetime** - each datapoint lives until the **same person's next sample** (in the same session), so exactly one position per person is current at any instant. A datapoint whose person never appears again - a death, a disconnect, the end of the log - has no next sample, and lives for the *Fallback life* instead of vanishing at once or persisting forever. Datapoints **fade out** over the last *Fade* fraction of their life rather than popping off: with one sample live per person, a datapoint disappearing between one frame and the next makes the whole field flicker at the sample rate. *Fade* 0 restores the hard cut.

Lifetime needs a person column as well as a time column; without one the history falls back to Cumulative on load. In [Line heat](line-heat.md#playback) the history sets how long a route's tail stays visible; in the [figure overlay](box-replay.md) the *Fallback life* is how long a person with no further samples is held.

## Playback behaviour

From the frame loop ([`engine.ts`](https://github.com/Holdi601/3DHeat/blob/main/src/render/engine.ts)):

- The playhead advances by *frame time × speed*. The frame time is capped at 0.1 s, so switching tabs does not teleport the playhead.
- Pressing play at the very end of the range starts from the beginning, as a media player does. On every load the playhead is parked at the start, so the first press of play plays.
- At the end of the range the playhead jumps back to the start (Loop on) or stops there and playback ends (Loop off).
- The scrubber reads the engine's playhead directly every frame; the application state is updated on seeks, starts, stops and loops.
- Picking a session in the Session picker seeks to that session's start.

## Why playback is smooth, and cheap

Rows are stored sorted by time, so a time window is two binary searches over the time column: advancing the playhead moves two integers and touches no row, and playback cost follows the number of rows in the window, not the size of the dataset.

How the heat is kept steady while the window moves depends on the history ([Accumulation](accumulation.md)):

- **Cumulative** only ever grows, so each frame adds just the rows that became visible since the last one, at full weight. The field builds monotonically and pausing changes nothing, because there is nothing left to arrive. (Re-estimating instead would make each frame light a different random subset and then fade it, which reads as bursts flaring and vanishing.)
- **Window** and **Lifetime** genuinely change every frame and are re-estimated, blended as an exponential moving average (weight 0.34 for the new frame), which is unbiased in steady state and much quieter than starting over.
- In Lifetime mode the candidate rows are those from *playhead - max(longest gap in the data, Fallback life)* up to the playhead; the shader then drops each row whose own life has ended and applies the fade.

Switching between All and Play, or changing the history, restarts the accumulation.

## Why a jump does not hold the view

A jump to a new moment (a seek, or scrubbing the timeline) brings dozens of units on screen that the viewer has not drawn before. What their first frame needs is worked out so that no frame waits for it:

- **Flight data for the labels** (speeds, G, angle of attack...) is worked out in a worker. The page only gathers each track's samples, within a few milliseconds of each frame; a label shows its values a few frames after the jump.
- **Figures, the guns' aim, the shots and fires, the motion model** are built a slice a frame, a few milliseconds of each; a unit whose figure is not built yet shows as its box or symbol for those frames. When the Match tab opens they are built ahead in the time the viewer leaves between frames, so a jump usually finds them ready.
- **The level's pick index** (what a click on the ground hits) is built only in that spare time too, not in front of the frames.
- **Figures are built in a worker.** A unit type's figure (its parts, its coarse and far versions) is made off the page and handed over without a copy; the unit shows as its box until it arrives. Types not on screen are built ahead in the worker and kept there, so the page only takes in what it draws. Their meshes go to the GPU a slice a frame (about 1 MB), so no frame carries all of a jump's new figures.
- **A result many units ask for in the same frame** (the motion model, worked out a step at a time) gets one step past the frame's budget, not one for each unit that asks.
- **The ground fit runs between frames and the motion model waits for it.** The ground check works a slice a frame in what the frame's budget leaves (on timers its slices ran back to back and held one frame for over 100 ms). While it may still hand over new heights, the motion model (which reads heights) is not made: units move in straight lines for those moments, and the model is made once, for the heights that stay, instead of once before and once after.
- **Opening the Match tab holds no frame.** The tab's lists (the recording's events, its deaths, the marks on the timeline) are worked out between frames after a load, so the tab usually opens on them ready; opened sooner, a list shows a few frames later. The panels go on screen one a frame, top to bottom, and long lists (events, units, matches) lay out only the rows in sight. The unit list builds a group's rows only while the group is open (the AI units and weapons, closed by default, were hundreds of rows built for nothing), and the unit list and the scoreboards put their rows on screen a few dozen a frame; a match's kill list is built when it is opened; the War Thunder match summaries come one a frame. Each had laid out in one frame of about 16 ms. In one frame, all this held the first frame of the tab for half a second. The matches' spans and each match's rows are also worked out between frames after a load (as one frame they held the frame the data came in for 45 ms, and the tab's first frame for 5 ms more), and the GPU programs first drawn while a match loads or its tab opens (the far-off glyphs, the capture zones, the lines over the picture) are compiled in the background from the start: compiled where first drawn, each held the browser's GPU process, and with it every frame, for up to 100 ms. Work spread over frames takes only what the frames' own work leaves of 13 ms (in the app, where a frame's own work is 10-12 ms, the full share on top made every other frame miss the screen's refresh while the motion model was made), and none once the frame's own work has run 12 ms, so a long frame (the replay's first, as the tab opens) is not made longer by it.
- **A scrub's frame does only what the scrub changed.** Moving forward, each unit's next sample is looked for again only for the units whose next sample the move went past (before, every frame looked through up to a million rows for all of them, about 1 ms a frame while scrubbing or playing); a short step back looks again only for the units whose last sample it went back over (before, every step back looked back and forth over two million rows, 8 ms a frame while scrubbing backwards). A long track's samples for the labels are gathered a few thousand at a time (gathered whole, one track held its frame for 5-7 ms); the motion model's last pass over every sample and the level's pick index (steps of about a millisecond, before 5-9 ms) are cut the same way; the event list has every line, and only those in sight are on the page (600 at once held a frame for about 28 ms, and stayed in memory).
- **The ground fit keeps what does not depend on heights.** A few seconds after loading, the ground check moves units onto the level, which gives new heights. The rows stay the same, so the unit, event and bookmark lists, the matches, the subtitles and the labels' fields are kept as they are, the panels are not drawn again, and the time stays where it is.

Worked out in the frame of the jump, these held it for up to a second on the first jump into a big battle (17 War Thunder matches: one frame of 420 ms, several of 100-160 ms; right after loading, one of 800 ms). Now the browser's first 30 jumps take at most 42 ms a frame and a long scrub at most 28 ms. With the figures built in the worker and the ground fit keeping the panels, the browser's first 10 seconds after loading (scrubbing all the while) have no frame over 133 ms (before: 366-383 ms, the longest being the ground fit's swap), and a later scrub and playback run at p99 16.8 ms (before: up to 33-50 ms). With the Match tab and the motion model worked out between frames and the GPU programs compiled ahead, the tab opens in frames of at most 33-67 ms (before: one of 420-500 ms), and the first 10 seconds after loading have no frame over 19 ms in a browser that has run the viewer before (3 runs; a browser's very first run still compiles its own drawing programs once, 100-130 ms).

**At start**, the model packs' index and the games' unit catalogues (every installed game's vehicles and their real names, about 20,000) are put in place a slice a frame, the way the Match tab's lists are: in one task they held the window's first frames for 150-200 ms. The page sees the old packs or the new ones, never half of them: everything they change is changed at the end, in one step.

## Keyboard

| Key | Effect |
|---|---|
| `K` | Play / pause |
| `J` | Play backwards; pressing it again pauses |
| `L` | Play forwards; pressing it again pauses |
| `,` / `.` | A second back / on (`Alt`: ten seconds) |
| `Shift+,` / `Shift+.` | Slower / faster |
| `Home` / `End` | To the start / the end |

`J` and `L` also switch the timeline to **Play**. The keys are ignored while a text box or menu has focus. In the Race analysis tab `K` drives that tab's own replay instead.
