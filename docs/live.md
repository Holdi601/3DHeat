---
title: Watching a game live
parent: Getting data in
nav_order: 11
---

# Watching a game live

3DHeat can show a match while it is being played. Positions, trails and events come in as the game sends them, and the heat builds up as the match goes on. When the match ends, it stays in the view as an ordinary replay, and you can save it as the same file the Watcher writes.

The data comes from the [3DHeat Watcher](https://github.com/Holdi601/3DHeat-Watcher), the small program that records your matches. It only reads what games publish for tools like this: telemetry ports, game-state web pages and Tacview's real-time stream. It never reads game memory in multiplayer games and never touches the game itself.

**Do this now:**

1. Start the 3DHeat Watcher (version 1.5.0 or newer) on the computer you play on.
2. In 3DHeat, press **Watch a game live** on the start screen, or in the **Data** panel.
3. Start your game. The match shows up in the **Live** card as soon as the game sends data, and 3DHeat starts showing it by itself.

## The Live card

- **LIVE** means the view follows the newest data. It runs a moment behind the game, about one second on a fast computer. That way figures move smoothly between the game's updates instead of jumping.
- **x s behind** says how far behind the game the view is right now. Hover over it to see how long new data takes to reach 3DHeat.
- Scrub the timeline, pause or change the speed, and the view stops following. **Back to live** jumps to the newest data again.
- **Save recording** saves what came so far as a `.parquet` file. It is the same table the Watcher writes when the match ends, so it opens exactly like a recording.
- **Stop** stops following the game. What you saw stays in the view as a replay.

The level is picked as it is for a recording: by the game and map the Watcher reports. For DCS, the theatre comes from the map position. For War Thunder, the in-game map picture is laid under the data.

## Which games

Every game the Watcher records with positions can be watched live. These are the most useful ones:

| Game | What to switch on in the game | What comes live |
|---|---|---|
| DCS World | Tacview's **real-time telemetry**: Options > Special > Tacview > Real-time telemetry on, port 42674, no password | every aircraft, vehicle, ship and weapon the exporter sends, with heading and pitch |
| War Thunder | nothing (the game's local map page on port 8111) | the map's units and the minimap picture |
| Racing sims | their telemetry output (see the Watcher's game pages) | your car's position, speed and inputs |

The Watcher's game pages list every game, the port to switch on, and what each one sends.

## In a multiplayer session

When the host of a [multiplayer session](multiplayer.md) watches a game live, everyone in the session watches it too, with nothing to press. The members get the host's data a few times a second in small compressed messages. A DCS server match costs a member a few KB a second; even 200 units sending their position five times a second stay under about 90 KB a second. Members play on the host's playhead, which runs a little further behind the game (about 1.5 seconds more) so the data reaches everyone first.

- Everyone plays the same moment, on one clock: the host's playhead is the session's playback line. To stay the same distance behind the game the host moves that line a little at a time (at most half a second a second), and every member follows each move within a few frames, eased - the figures speed up or slow down a little, they never jump.

- Someone who joins late gets the match so far in one download, then the new data as it comes.
- If a connection drops, the member asks the host for what it missed when it is back.
- When the host stops, everyone keeps the same match as a replay.

## Testing without a game

The Watcher's repository has a replayer that plays a recording through the live path in real time, as if the game were running:

```
python tools/live_replay.py acmi <a Tacview .acmi recording> --watch
```

This serves the recording as Tacview's real-time stream on port 42674. A Watcher started with it (`--watch`) records it, and 3DHeat's **Watch a game live** shows it. `python tools/live_replay.py wt <a War Thunder heat.parquet> --watch` plays a War Thunder recording as the game's port-8111 map, and `python tools/live_replay.py session <a recorded session folder>` plays any recorded session again.

For developers, `node tools/live-feed.mjs` serves a made-up match on the Watcher's live port, without the Watcher.

## Checks

These checks run without a game:

- `src/live/live.test.ts`: the live table is the recording, value for value, however the rows arrived.
- `src/live/liveRelay.test.ts`: a member's copy and packets.
- `node tools/probe-live.mjs`: frame times, smoothness and lag on the graphics card.
- `node tools/smoke-session-live.mjs`: a host and two members on a bad line (delay, jitter, loss, a dropped line), checked to the byte; the members' playheads must stay within 0.35 s of the host's and never hop. `--trace` prints every sample and both sides' play-clock events.
- `src/session/viewSync.test.ts` ("live: one clock on a bad line"): the host takes the line once its load settled and moves it; members follow on a line with delay, jitter and loss, without a hop.
