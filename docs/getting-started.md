---
title: Getting started
nav_order: 2
---

# Getting started

Three steps: install 3DHeat, pick your games, open a replay.

## 1. Install 3DHeat

Download the installer for your computer from the [latest release](https://github.com/Holdi601/3DHeat/releases/latest) and run it.

| Your computer | Take |
|---|---|
| Windows 10 or 11 | `3DHeat_<version>_x64-setup.exe` (or the `.msi`) |
| Linux | the `.AppImage`, or the `.deb` / `.rpm` for your system |

The installer checks what 3DHeat needs and fetches what is missing by itself (on Windows the WebView2 runtime). It also checks your graphics card and tells you if its driver is too old. Details: [the native app](native-app.md#what-the-installers-check).

That is the only download. Everything else for your games is added from inside 3DHeat.

## 2. Pick your games

The first time 3DHeat opens, a **Welcome to 3DHeat** window asks **"Which games do you play?"**

![The welcome: the games found on this computer are at the top and already ticked](assets/img/en/games-welcome.webp)

- The games found on this computer are at the top, marked **On this computer**, and already ticked.
- Tick or untick what you like, and leave **"Also get the maps of my matches"** on. Then the map of a match comes by itself when you open the match. All maps of a game come only when you ask for them on **Your games** (**Get all maps…**); that can take hours.
- Click **Add 2 games** (the button counts the games you ticked). 3DHeat downloads what it needs for each game, checks every download against the checksums of its release, and then reads the maps you have matches on out of your own copy of the game (all maps where a game has only a few). Each game shows how far it is; this keeps going if you close the window, and you can already look around.
- When it is done, **See your games** goes to the page below. **Not now** closes the welcome without adding anything; it does not come back by itself.

Before anything is open, Heatmap, Match and Race are drawn dim in the top bar; pointing at one says what to open first (a match, a table or a race lap). They can still be clicked.

You can come back any time with the **Your games** button in the top bar (in the new layout right of the workspaces, in the classic layout under the name at the top of the side panel), in every workspace. A second click on it leads back to the view. It is also on the start screen, in the Extractors panel (Heatmap > Load), and found by typing "games" in the command search (Ctrl+K).

![Your games: one card per game, with what it can do and what to click](assets/img/en/games-page.webp)

On **Your games** each game has one card. The badges at the top say where it stands, the grey labels what it can do (maps, replays, vehicles and weapons, 3D models), and the buttons below what you can do now:

| The card says | What you can do |
|---|---|
| On this computer / Not installed | **Add** (with the download size) - everything for that game in one click |
| Not finished | **Finish adding** - a download was cut off |
| Installing / Getting maps | wait; the bar shows how far it is |
| Installed 0.7.0 | **Remove**, **Open its own window** (the game's tool with all its options) |
| Update to 0.7.1 | **Update to 0.7.1** shows what is new; **Update now**, **Later** or **Skip this version** |
| 3 new maps | **Get them** - a game update brought new maps |
| Ready: the map of a match comes when you open it | nothing to do; **Get all maps…** fetches the rest and says first how long it takes |
| Vehicles and weapons, 3D models | **Get the vehicle and weapon list** / **Get the 3D models** (or **Update ...** when the game changed them); once they are there the card says they are up to date, and **Get again** makes them anew |
| Not for this computer | nothing yet: there is no version of that game's plugin for your system |

3DHeat also looks for new maps, vehicles and the like by itself every few hours, while the game is closed; what it finds shows as a badge on the card and as a note over the view (see [New content](extractors.md#new-content)). The tools at the bottom (**Tools for many games**) record while you play or build a track from a lap you drove.

In the [new layout](ui-guide.md#two-layouts) each game is a line instead of a card, with its one next step as the button; the rest is behind the line's arrow.

Nothing is updated without asking you, unless you tick **Update automatically** (then 3DHeat looks shortly after it starts and once a day, and waits while a game runs). **Look for updates** asks right now.

## 3. Open a replay

Press **Open files** on the start screen and pick a replay or demo as your game wrote it, or drop it anywhere on the window. 3DHeat reads it with that game's plugin; a window in the middle says how far it is, and the match opens when it is done, on the game's own map. If that map is not there yet, 3DHeat fetches it first of all, and a line over the view says so. **Go on in the background** closes the window: a line with **Open** tells you when the match is ready. If the game's plugin is missing, the same window offers to add it.

For many replays, open the [Library](library.md) (the books in the top bar, or `3DHeat Library` in the start menu), click **Add a folder** and pick the folder your game keeps its replays in. There you can filter them, pick some and convert them all at once.

**Open files** also opens what is ready to look at: converted matches (`.3dheat`), tables (`.csv`, `.parquet`), Tacview recordings, GPS tracks and lap files (those open in **Race**).

Once the Library holds two or more matches of one map, the start screen offers **All n matches on that map as a heat map**: the map with the most matches, opened in one click.

## What a plugin is

A plugin is everything 3DHeat can do for one game: its **maps** (or courses), its **catalogue** (vehicles, weapons, gadgets), its **3D models**, and its **replays** or telemetry. Each plugin is a small program of its own, with its own public repository and releases, installed into 3DHeat's data folder (`%LOCALAPPDATA%\3DHeat\extractors` on Windows, `~/.local/share/3dheat/extractors` on Linux). It reads only your own copy of the game, and nothing is sent anywhere. How a plugin describes itself: [Plugin manifest](plugins.md).

The plugins still work on their own too: each has its own window, which you can download from its repository without 3DHeat.

## Without the app

The browser version of 3DHeat opens files you already have (tables, converted replays, Tacview recordings), but it cannot install anything. Its **Your games** page says which games have plugins and where to get the app.
