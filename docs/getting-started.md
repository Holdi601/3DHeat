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

The first time 3DHeat opens, it asks **"Which games do you play?"**

- The games found on this computer are at the top and already ticked.
- Tick or untick what you like, and leave **"Also get their maps now"** on.
- Click **Add**. 3DHeat downloads what it needs for each game, checks every download against the checksums of its release, and then reads the maps out of your own copy of the game. This runs in the background; you can close the window and look around.

You can come back any time: **Your games** on the start screen, in the Extractors panel (Heatmap > Load), or by typing "games" in the command search (Ctrl+K).

On **Your games** each game has one card:

| The card says | What you can do |
|---|---|
| On this computer | **Add** - everything for that game in one click |
| Installing / Getting maps | wait; the bar shows how far it is |
| Installed | **Remove**, **Open its own window** (the game's tool with all its options) |
| Update to 1.2.0 | **Update** shows what is new; **Update now**, **Later** or **Skip this version** |
| 3 new maps | **Get them** - a game update brought new maps |

Nothing is updated without asking you, unless you tick **Update automatically**.

## 3. Open a replay

Click **Open a replay** at the end of the welcome, or **Open files** on the start screen, and pick a replay or demo of your game. 3DHeat converts it with that game's plugin and lays it on the game's own map. The [Library](library.md) (`3DHeat Library` in the start menu) finds the replays in the folders your games keep them in, and converts many at once.

## What a plugin is

A plugin is everything 3DHeat can do for one game: its **maps** (or courses), its **catalogue** (vehicles, weapons, gadgets), its **3D models**, and its **replays** or telemetry. Each plugin is a small program of its own, with its own public repository and releases, installed into 3DHeat's data folder (`%LOCALAPPDATA%\3DHeat\extractors` on Windows, `~/.local/share/3dheat/extractors` on Linux). It reads only your own copy of the game, and nothing is sent anywhere. How a plugin describes itself: [Plugin manifest](plugins.md).

The plugins still work on their own too: each has its own window, which you can download from its repository without 3DHeat.

## Without the app

The browser version of 3DHeat opens files you already have (tables, converted replays, Tacview recordings), but it cannot install anything. Its **Your games** page says which games have plugins and where to get the app.
