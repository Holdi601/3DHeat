---
title: The Library
parent: "Reference"
nav_order: 21
---

# The Library

The 3DHeat Library keeps your replays, Tacview recordings, demos, converted matches, extracted levels, model packs and Watcher sessions in one place. You manage them the way a photo library manages photos: you add the folders where they are, and the Library shows them as a grid of pictures. You can filter, rate, tag and collect them, convert many at once, and open one match or a whole collection in 3DHeat.

It is part of the desktop app ([The native app](native-app.md)). Open it with the **Library** button at the top of the side panel (or `Ctrl+O`), or start it in a window of its own. Over the viewer, the first button at the top left says what it leads back to (**Back to** the match or map that waits); `Esc` (from every page of the Library: what is open over it closes first, then a selection is cleared) and `Ctrl+O` go back too. The window's X with the Library over the viewer closes only the Library; nothing done in the Library quits the app. The X of the Library's own window closes only that window, and a viewer it opened comes to the front.

```
3dheat-app --library
```

The installer adds a Start menu entry, **3DHeat Library**, on Windows. The Debian package adds a desktop entry on Linux (Wayland).

## Everything stays on this computer

- The catalogue is one SQLite file in the app's data folder: `%LOCALAPPDATA%\3DHeat\library\library.sqlite` on Windows, `~/.local/share/3dheat/library/library.sqlite` on Linux. Nothing in it is uploaded.
- Paths and player names from the catalogue never go into shared session files or usage statistics. The statistics count which Library buttons are used, never what they were used on.
- The catalogue is served only to the app's own window, on its loopback server, with a key only that window knows. A multiplayer session's members never reach it.
- Your files stay where they are. The Library only reads them, unless you choose **Move into the library folder**.

## Where your library is

The first time, the Library asks **Where should your library be?** (the Watcher's window asks the same, and whoever is answered first counts for both):

- **One folder for everything:** choose a folder, on this computer or on a NAS. 3DHeat says how much room is free there and warns when it is little, or when it is the drive your system is on. On Windows it suggests the drive with the most room and says so (the drive your system is on is left out). In it, everything has a place that makes sense in your file browser too:

  ```
  3DHeat Library
    Matches    Counter-Strike 2\<map>\MAP_MODE_TYPE_MatchId.3dheat
    Levels     the maps of your games
    Originals  Counter-Strike 2\...   original replays, if you want them moved here
  ```

- **Use the folders I already have:** everything stays where it is. This is what is ticked when you used the Library before, unless the drive of these folders is nearly full and another one has room: then 3DHeat says so and ticks the new folder.
- **Not now:** nothing changes; it asks again next time.

When you had folders before and choose one folder for everything, nothing is moved by itself. The next page shows how many files lie in the old folders, how large they are and whether they fit, and moves them only when you press **Move them**. Files whose name is taken stay where they are, and what you leave stays in the Library from its old place.

You can change the folder later in the Library's **Settings**. The viewer's own settings lead there too: **Library and new replays** › **Open…**. Programs you start on their own (the extractors) use the same folder. Model packs lie in `Levels\model-packs`, and the folders inside `Levels` keep the extractors' names: the viewer finds maps by them.

## New replays by themselves

**Settings** (and the page **Games and replays** in the Watcher's window) says what happens to a new replay. There is one default for every game, and a row for each game that follows it until you change something there; such a row says **own settings** and has **Back to the default**.

| Switch | What it does |
|---|---|
| Watch this game | off: nothing new of this game is converted or recorded. A conversion that runs is finished; nothing is deleted or changed |
| Convert new replays right away | on: a new replay becomes a match as soon as the game has finished writing it. While a game runs, one at a time and at low priority |
| Original afterwards | leave it where it is (as delivered), move it into the library's `Originals`, or put it in the recycle bin |
| Keep a copy of every replay | off at first. For games that delete their own replays (World of Warships keeps 30, Rainbow Six Siege 12 matches; War Thunder and World of Tanks replace older ones): the Watcher copies each finished replay into the library's `Originals`, never twice, and never touches the game's own file. The row says how many are kept and how much room they take ([more](https://github.com/Holdi601/3DHeat-Watcher/blob/main/docs/watcher.md#copies-of-replays-a-game-deletes)) |
| Folders | where the game writes replays is known; add more, or give the game its own folder for matches |

Replays written after you switched converting on are taken by themselves. When older ones without a match are there, the Library says so under the switch, for example "12 older replays are waiting (3.1 GB). Convert them too?": **Convert** takes them all, **Only new ones** leaves them, and it does not ask again until you switch converting on anew. You can also select single ones and press **Convert**. The original of an older replay is never put in the recycle bin by itself.

One to three replays you convert or open by hand are converted at the usual speed, because you are waiting for them. Whole batches, new replays that come in by themselves and the fetching of maps stay behind the other programs on the computer, and while a game runs everything does.

**Deleting originals** can only be switched on for a single game, never as the default. A better converter that comes later can then not read more from those matches. An original goes to the recycle bin (Linux: the trash) only when all of this is true:

- the match opens, its checksums are right, it has a map, players or units, and a length that makes sense;
- the converter counted what it could not read, says that nothing that matters is missing, and the match says which converter and which version of the game it is from;
- the replay is from after you switched deleting on;
- it does not lie on a network drive (there is no recycle bin there);
- the match was made from exactly this file. A new replay the game wrote under the same name is another match: it stays, is converted for itself, and its match gets a number behind its name (`<match> (1).3dheat`).

A Rainbow Six match is a folder with a file a round: it is converted, moved and deleted as a whole, also when you pick one of its rounds by hand. An original that lies in your library's `Originals` already stays there. Where a safety copy of it holds its place, that copy goes to the recycle bin and the original takes its name.

Anything else keeps the original, and the Library says why under **Replays that did not simply come through**. What became of every original is written down in `<data>\library\originals.jsonl`.

New replays are taken in while 3DHeat is open. With 3DHeat closed, the Watcher does it, without a window.

## Adding folders

Press **Add a folder** and type or browse to a folder. Everything the Library knows inside it is found, in every subfolder:

| What | Files |
|---|---|
| Replays and demos (converted before viewing) | War Thunder `.wrpl`, Counter-Strike 2 and Dota 2 `.dem`, Rainbow Six Siege `.rec`, World of Warships `.wowsreplay`, World of Tanks `.wotreplay`, Unreal Engine `.replay` (Squad), League of Legends `.rofl` |
| Recordings the viewer reads as they are | Tacview `.acmi`, `.txt.acmi`, `.zip.acmi` |
| Laps | iRacing's `.ibt`, and the telemetry FH Companion writes beside each lap (`<lap>.json.tele.gz`; the lap file beside it is read along). They open on the **Race analysis** tab, and the [bookmarks](race-loading-laps.md#bookmarks-on-the-course) set on their course stay with them. A lap that is only a `.json` is not listed |
| Matches | `.3dheat`, Parquet tables (with their side tables beside them), CSV and TSV tables with positions |
| Watcher sessions | a folder with `meta.json` and `heat.parquet` or `events.jsonl` |
| Levels | `.glb` levels and courses, with the picture beside them where the extractor wrote one |
| Model and figure packs | each folder in `model-packs\` or `figure-packs\` is one pack; `.h3dcars` |

The dialog also lists folders found on this computer that are worth adding: the levels folder, the converted folder, the Watcher's sessions, Tacview's recordings, and the replay folders of games in your Steam libraries.

The converted folders are listed without adding them: the Library's own (Settings), `converted` beside the levels folder and `converted` in the app's data folder, where the extractors' own converts write (`converted\<game>\...`). Each becomes a watched folder as soon as it exists (looked for every minute), unless a folder already listed holds it. One you take out stays out.

A **watched** folder is looked at when 3DHeat starts and again every few minutes (Settings), so new replays appear by themselves. The folder your converted matches go to is watched from the first match on, and a new one in it shows within half a minute. Press ⟳ next to a folder to look at it now.

**Drives that are not there.** An unplugged drive or a NAS that is asleep shows its folder as *offline*. Nothing under it changes: its items keep their ratings, tags and notes, and come back when the drive does. **Renamed and moved files.** Rename a file or move it to another folder of the Library: its item goes with it, with rating, label, note, tags and collections. The Library knows it by its content, not by its name. The same goes for the folders it lists as one item, model packs and Watcher sessions. A copy is an item of its own. A file that was deleted, or moved out of the Library's folders, shows as *missing*, with everything you set on it kept. The **Only missing files** filter lists them.

**Linked folders.** A folder that leads to another drive (a junction or a symbolic link) is looked through like any other. Its files are listed with the path where they really are, each once, however many links lead there.

## What the Library reads

The Library reads what each file says about its match without converting it:

| Format | Read |
|---|---|
| `.3dheat` | the manifest (game, map, mode, date, converter and its version) and the match summary (length, players, sides, winner, a heat grid for the picture) |
| Parquet | the `heat3d` reading instructions, the rows, and the match document beside it (`<match>.match.json`: map, players, sides, score, rounds, the demo it was made from); the picture is drawn from the positions |
| Tacview ACMI | the header at once (title, source, recording time, the theatre from the reference point); the length, the pilots, the sides and a picture of the tracks in the background |
| Counter-Strike 2 and Dota 2 demos | the file header (map, server, game, build) and the file info (length; for Dota 2 the match, the winner and the players) |
| Watcher sessions | `meta.json` (game, track, start, length) |
| Laps | the game, and for FH Companion's laps the course from its folder |
| Levels | the game from its folder, the extractor and game build from the levels index (`.3dheat-index.json`), its picture |

**What the source says (`<match>.meta.json`).** A file can have a small JSON file with the same name beside it: `vitality-vs-mouz-m1-mirage.3dheat` and `vitality-vs-mouz-m1-mirage.meta.json`. Tools that download pro matches write one, saying what the file itself does not know: the event, a readable title, the date, the teams and players, and tags. The Library adds its tags to the item's tags and fills the rest where the file is silent (the file's own teams and players come first). The keys:

| Key | Meaning |
|---|---|
| `event` | the tournament or league, shown in the details and as the **Event** filter |
| `title` | the name shown in the grid instead of the file name |
| `teams`, `players` | lists of names; the teams become the **Teams** filter |
| `started` | the date (ISO 8601) |
| `map` | the map, when the file does not say it |
| `tags` | tags added to the item; the ones you set stay as they are |
| `mapNumber`, `bestOf`, `seriesScore`, `stage`, `hltvMatch`, `dotaMatch`, `leagueTier`, `source`, `sourceUrl`, `winner` | kept in the item's record (search and the Library API) |

A `.3dheat` manifest may carry the same keys itself. The Library reads the `.meta.json` file when it reads the match, so write it before the match file, or rescan the folder after changing it.

Replay formats that only their own converter reads (War Thunder, Rainbow Six Siege, World of Warships, World of Tanks, Squad) are listed with their name, size and the date in their file name. When the installed converter offers it (`info --json`, below), the Library asks it for more.

Every file gets a quick fingerprint at once: SHA-256 over its size and its first and last 64 KiB. The full SHA-256 is worked out in the background, a few files at a time, while no scan runs. Files on network paths are not read whole unless you allow it in Settings.

### The pictures

A match's thumbnail is a small heat map of where the action was, drawn from its summary's grid or from a sample of its positions. When the level it was played on has a map picture with known coordinates (War Thunder's levels do), the heat is drawn over it. A level's thumbnail is its own picture. An item without a picture of its own shows its converted match's, or else the picture of the level of its map; only when there is none of these does it show its game's mark. The pictures are made once, while a folder is read, and kept in the catalogue. These marks are plain monograms, not the games' logos.

## Finding things

- **Search** finds names, maps, games, modes, players, tags and notes, with word prefixes (`dus` finds `de_dust2`).
- **Filters** on the left: rating and picks, game, map, mode, type, your result, year and tags. **More filters** holds the rest: a date range, winner, event, teams, players, kind, converted, converter version, file type, only items with copies, only missing files. A group with nothing to choose (one game, a mode nobody told) is left out. Each value shows how many items it has. The count is taken over the other filters, so ticking a second game adds to the first.
- **What an entry is called.** The two teams where the match names them (*Alpha – Bravo 13:9*; the score only where the file gives it by team), else the title its source gave it, else its map and mode. The map is the first word of the file's name where the file is named by the converters' rule (*Abandoned Factory*), not the game's short word for it. The second line adds the type, the date and the players. The file's name is in the tooltip and in the details.
- **Your result** (won, lost, draw) is known only where the file itself names the player who recorded it, the side that player was on and the side that won: today War Thunder replays (where the replay holds the result) and World of Warships replays (from converter versions that write the winner). World of Tanks names the recorder but no winner; Rainbow Six Siege gives a winner per round, not for the match; server, spectator and tournament recordings (Counter-Strike 2, Dota 2, Deadlock, DCS, Squad) name no recording player. They have no result of this kind. The filter shows only when at least one entry has one. Nothing is guessed.
- **One entry per match.** A replay and the match made from it are one entry: the match, marked *Replay kept*. A replay that is not converted yet is an entry of its own. A replay stands alone where its match is not in the folder, collection or filter shown. **More filters › Show replays beside their matches** lists every file; so do the *Converted* and *Kind › Replay* filters.
- **Sort** by date played, date added, name, map, game, length, players, file size or rating.
- **Grid, list, or groups by map, mode and type** (`G`, `L`, `M`). The Library starts as the grid of picture cards, in the window of its own and as a page of the new layout; there the third view is the table by map, mode and type. The slider sets the size of the pictures.

The grid draws only what is in sight and loads its items 200 at a time, so a library of 100,000 items scrolls like one of 100.

### Mode and type

The **mode** is what is played (Competitive, Conquest, Domination, Race), the **type** is the kind of match (Premier, Pro, Ranked, Realistic-Ground, Random-T10; for races the weather, the laps and the class or car). They are the same words the converters put into the file names: `<Map>_<Mode>_<Type>_..._<id>`.

- A file with such a name says both in its name. A file with an older name gets the same words from what is in it: its manifest, its match document, or the `.meta.json` beside it. So old and new files stand in the same groups.
- What a match does not say stays open: its value in the filter is *Not known*. The Library does not guess.
- A replay that is not converted yet has a mode and a type only when its file tells them (Dota 2 demos do in part). Once it is converted, it has those of its match.
- A Library from before this version learns the words at the next look at each folder. Ratings, tags, notes and saved filters stay as they are.

### A whole group in one click

**Groups** (`M`) lists every map, under it its modes, and under a mode its types. **Open all as a heat map** opens everything of that line as one load, so the matches lie over each other:

- at a type (*Pro*) only the matches of that type;
- at a mode (*Alpha › Conquest*) all of its types mixed;
- at a map all of its modes and types mixed.

A level with only one thing in it has no line of its own: *Alpha › Conquest › Pro* is one line. The filters on the left and the search narrow the groups: tick two types there, and a map opens with those two. A click on a name shows its matches in the grid, where you can also tick any matches of the map, of any mode and type, and open those.

In the **new layout** (Settings) the groups are a table, and the Library starts with it:

- **At the left, a tree** of maps, modes and types with how many matches each has. A click shows only that part, the same click again (or **All matches**) everything. With many maps it has a search of its own, and an order: most matches, last played, A to Z. The table goes by the same order.
- **A tick box on every line**: a map, a mode, a type or one match. The line above the table says what is picked. The button at the top opens it as one heat map.
- Types may be mixed. Modes too, and then a line says that both ways of playing lie over each other. A heat map shows one map: while something is ticked, the tick boxes of other maps are off, but **Open all as a heat map** there still changes the map.
- **Moments** is how many rows of telemetry a match holds, as its file says in its head (`.3dheat`) or its foot (Parquet). It stays empty where the file does not say, a CSV table for example: no file is read whole for it.
- **Type**, **Event** and **Team** above the table narrow it. The last two, and the column **Event**, are there only when some match has them. The event is short in the table (`HC 2026`), its tip has it in full.
- A click on a column's head sorts the matches inside every group.
- With more than 200 matches every map starts folded to one line, except the one open in the view. A folded map can be ticked and opened as it is.

The same is one click away in other places:

- the ▶ at the end of a map in the **Map** filter opens that map;
- **Open all as a heat map** in **Maps and levels** opens everything played on that map;
- **Open all like this** in a match's details opens every match of the same map, mode and type.

Only what opens as it is belongs to a group: converted matches and Tacview recordings that are there now. A map name two games share is not mixed: the Library shows both, and you pick one. Before a very large load (over 4 GB) it asks.

## Rating, flags, tags, notes, collections

| | |
|---|---|
| Rating | 0 to 5 stars: the keys `0`-`5`, or the stars in the details |
| Flags | **Pick** (`P`), **Reject** (`X`), none (`U`) |
| Tags | any words, typed in the details (commas between several), for one item or the whole selection |
| Note | free text per item, searchable |
| Collections | **made by hand**: `+` makes one from the selection, and `+` on a collection adds the selection to it. **Smart**: **Save the filter as a smart collection** keeps the current filter and search, and the collection fills itself |

Selecting works as in a photo library: click, `Ctrl`+click to add, `Shift`+click for a run, `Ctrl+A` for everything the filter shows. The arrow keys move, `Enter` opens, `G`, `L` and `M` switch between grid, list and by map and mode, `I` shows or hides the details, `Ctrl+F` searches, and `Esc` goes back to the viewer (one step at a time: a selection is cleared first).

**Duplicates** lists the groups of copies (the same fingerprint), largest first, with the space they take. *Identical* means their full hashes agree. Nothing is deleted there.

## Converting

Select replays and press **Convert**. The Library runs the converter the Extractors manager installed for their format, as a separate program, one job per replay, in a queue:

- Jobs run at below-normal priority, several at once: half the cores by default, and never more than one per 4 GB of memory (Settings).
- **Queue** shows what runs (with progress when the converter reports it), what waits and what failed. You can pause the queue (running jobs finish, no new ones start), cancel a job, retry a failed one, and read each job's log.
- A failed job says why in words, and what to do about it:
  - **The converter X is not installed**, with a button that opens the Extractors panel;
  - **Needs the Oodle library from your own game install**: point the converter at it in the Extractors panel (nothing is downloaded);
  - **The converter did not find the game's install**: set the game's folder there.
- A converter writes into a staging folder of its own job. Only when it ends well are its files moved into place: `<converted>\<game>\...`, one match a file (in a library folder of your own: `Matches\<Game>\<Map>\...`). The converted folder is set in Settings; it defaults to `converted` beside the levels folder (`HEAT3D_LEVELS`), else `converted` in the app's data folder.
- **The newest converter's output wins.** Converting a replay again replaces its earlier output. When a converter is updated, every match it made with an older version is marked **Outdated**, and so is its replay. The status line counts them. Select them (the *Converted: Outdated* filter) and press **Convert** to make them again.

The Library links each converted match to the replay it was made from: by the demo its match document names, else by the replay's name. A replay then shows **Converted**, **Not converted**, **Outdated** or **Failed**, and opens as its newest match.

Tacview recordings, `.3dheat` files, tables and Watcher sessions open as they are: there is nothing to convert.

## Opening in 3DHeat

**Open in 3DHeat** (or a double click, or `Enter`) opens the selection:

| | |
|---|---|
| Open in the view | every file in one load, as if picked in the Source panel: the viewer's mass load of many matches |
| Open in the mass analysis | the files go to the mass analysis window |
| Open and share in a session | opened, and the session panel shown, where the host shares the loaded data with the session's members (with their consent tick, as always) |
| Move into the library folder | moves the selected files (with a match's side files) into `<library folder>\<game>\`; the catalogue follows them |

Several players' recordings of one match are **one entry**, with "2 recordings" on its card, and open as one match ([One match, several recordings](same-match.md)). The Library joins them only when both files carry the game's own match number (War Thunder, World of Warships, World of Tanks) and name different recorders; anything less certain stays two entries, and you are asked when you open both together. Where a folder, a search, a tag or your stars fit only one of the recordings, that one is listed.

Over the viewer, the Library closes and the files load in that window. In the Library's own window, they open in a new viewer window. A replay opens as its newest converted match. A replay without one is converted first, while a window says how far it is, and then opened (**Go on in the background** closes the window, the work goes on).

The app hands the files to the native core by their path, so the core reads them in place ([The native app](native-app.md)).

A session saved afterwards (**Save session**) is linked to the Library items it was made from. The details of each item list the sessions saved from it.

## What stands out over many matches

In the desktop app, choose two matches or more (or show a list of them) and press **Find what stands out in … matches**. 3DHeat then looks for what the [Insights](insights.md) panel finds in one load - strong places, deadly ground, players and weapons far above the others - over all of them, without opening any.

- The matches are read one by one. A bar says how far it is; **Cancel** ends it at once. You can go on working, and close the Library: its status line, or a short note when it is done, leads back to the result.
- It waits while a game runs, and says so.
- The same match recorded twice counts once. People, teams, weapons and maps are told apart by their names, as in one load. With **Number teams by map side** on, the sides are lined up from where everybody started.
- Click a finding for its details; **Open its matches** there loads those it rests on.
- Matches not converted yet, without times or events, or that cannot be read are left out, and a line says how many.
- What it needs does not grow without end: a single match at a time in the core, then the lists of people and names and the few rows the findings are judged from, up to 8 million rows and 2.9 million people (each counted once a match). What is past that is left out, and the line says so. Beside the app's data folder it keeps a temporary file, gone when the search ends; it stops before the disk has less than 10 GB free.

The browser version has no core to put matches aside in; there the button says so. Open the matches together instead.

## Maps and levels

The **Maps and levels** tab lists, per game:

- the extracted levels and model packs, with size, extractor, game build and fingerprint, and how many matches are played on each (a click shows them);
- the maps that matches are played on but that have no level yet, each with **Extract missing level**;
- what each installed map extractor says about your own game install: **N new maps available**, and how many are changed or outdated (after a DLC or a game update). **Extract all** extracts them one after the other, and each one has its own **Extract** button. **Check** asks the extractor again.

The map status and the extracts are the Extractors manager's ([Extractors](extractors.md), the same as its panel shows): the manager runs the extractor, map by map, and the Library shows its progress and looks at the levels folder again when it is done. Where no manager is there (a development setup), the Library runs the extractor's `status --json` and `extract` itself, in its queue.

## The extractor contract

The Library contains no converter or extractor code. It runs the programs the Extractors manager installed, by these verbs:

| Verb | What it does |
|---|---|
| `convert <input> -o <out>` | one replay into one match file under `<out>`; progress as `NN%`, `n/m` or `{"progress": 0.4}` lines, if any. The readers of War Thunder, World of Warships, World of Tanks, Squad and Rainbow Six Siege replays take the replay without the verb (`<input> -o <out>`), as their own command lines do |
| `info --json <input>` | the replay's metadata (optional; not asked yet) |
| `status --json` | the maps of the user's install: `{"game": "...", "maps": [{"id": "...", "name": "...", "state": "new" \| "changed" \| "outdated" \| "current"}]}` |
| `extract <map>... -o <levels>` | those maps into levels |

The environment variables `HEAT3D_LEVELS` (the levels folder) and `HEAT3D_MANAGED=1` are set for each run.

A converter never downloads anything big by itself. `HEAT3D_DOWNLOAD` tells it what it may do: `ask` (nobody was asked yet), `yes` or `no` (the user's answer; `no` also for a replay that came in by itself). With `ask`, a converter that lacks something ends with an exit code other than 0 and this line, sizes in bytes:

```json
{"needsDownload": {"bytes": 2100000000, "disk": 2200000000, "folder": "D:\\3DHeat\\game-files\\bar", "optional": false, "parts": [{"what": "engine", "name": "Engine 1.2", "bytes": 25000000}, {"what": "game", "name": "Version 3", "bytes": 2075000000}]}}
```

3DHeat then shows the parts with their sizes and the folder, and runs the same job again with the answer. `what` is `engine`, `game`, `map` or a word of its own (then `name` is shown). With `"optional": true` the converter can also do without, and the user is offered that too. What was downloaded belongs in a folder that stays (`game-files\<game>` beside the levels folder), so it is asked for once.

What is installed is read from the manager's folders, as the manager reads it: `<data>\extractors\<id>\current` names the version, and `<data>\extractors\<id>\<version>\<id>\<id>.exe` is the program. A list, `<data>\extractors\installed.json` (`HEAT3D_EXTRACTORS` names another one), may add or override entries, for a development setup or the tests:

```json
{ "extractors": [
  { "id": "heat3d-warthunder", "version": "0.2.4", "exe": "heat3d-warthunder/heat3d-warthunder.exe",
    "games": ["warthunder"], "converts": ["wrpl"], "produces": ["heat3d-wt-replay"], "maps": true }
] }
```

`exe` is relative to the list's folder. `command` (a list) may stand in its place. `convert`, `info`, `status` and `extract` may give an extractor's own argument lists, with `{input}`, `{out}`, `{maps}` and `{levels}`. `produces` names the converter a match's manifest records, which is how outputs are matched to the installed version. The known extractors' games, formats and outputs are built in. Tools that stay local by design are never listed.

## Settings

Your library's folder (or the single folders for converted matches, moved files and levels), new replays by game, conversions at once; how often watched folders are looked at; and whether files on network drives are hashed whole.

## Measured

On the development PC (16 cores, NVMe, the machine busy with other work), on a data folder of about 2,200 items (levels, model packs, Tacview recordings, `.3dheat` matches, tables, demos and replays):

| | |
|---|---|
| First scan, cold | about 9 s for the three folders (some 8,000 files walked): every item's metadata, fingerprint and picture |
| First scan, files in the system's cache | 2.3 s for 2,254 items; a folder with nothing changed opens no file |
| Background pass | 3 min 45 s: the full SHA-256 of every file (about 150 GB), every recording's tracks and length, the pictures of tables |
| The same folders on a NAS (SMB, 1 Gbit/s) | 2,694 items in 11 min, the NAS and the PC busy with other work: every file's header and fingerprint read over the network |
| 100,000 items in the catalogue (test, debug build) | a filtered page in 70 to 85 ms, all facets in 0.5 to 0.8 s, search in about 20 ms |

## For developers

The Library is the crate `native/crates/library` (`heat3d-library`). The app's window server mounts it at `/__heat3d/library` (`native/crates/server/src/library.rs`), and the Library's levels folder at `/__heat3d/catalog` for the page's automatic level and Catalogue section (`native/crates/server/src/catalog.rs`: the folder's files as a plain list, which the page sorts into items as the development server does, and each file with byte ranges; the window's own page only, by its `Host`):

| Module | What it is |
|---|---|
| `kinds` | what a file is, by its name |
| `meta` | the metadata readers (open formats only), the quick and full fingerprints |
| `scan` | the walk, the fast pass (on every core, written in batches) and the deep pass |
| `thumb` | the pictures (PNG) |
| `db` | the SQLite catalogue: schema, filters, facets, search (FTS5), collections, duplicates, links |
| `extractors`, `jobs` | the installed converters, the queue and its workers |
| `settings` | the settings and the rules per game: one file, `<data>/library/settings.json`, shared with the Watcher and the extractors (`tools/extractor-kit/app/library.py`); every change is a patch (RFC 7386) put on under a lock. Both sides are held to the same cases, `tools/extractor-kit/tests/library-rules.json` |
| `intake` | new replays: found, waited for, queued, checked, the original settled. Any number of programs may do it at once: each replay is one row, and a lock file per program says whose work was left behind |
| `verify` | whether a match is surely whole; the converter's own word is the table's key `heat3d_check` (`{"v": 1, "verdict": "good" \| "incomplete", "reasons": [...]}`). Without it an original is never deleted |
| `provenance` | what a converted match says of its making: the game's build, the converter and its version, the original's name and hash |
| `setup` | the first question, the preview and the move of old folders |
| `sys` | disks, open files, the recycle bin, moves with a checked copy |
| `api` | the JSON interface |

The page side is `src/library/`. New replays: `GET replays` (the games, their rules and counts), `GET replays/notes`, `GET`/`POST replays/older` (what was there before converting came on; `POST {games}` takes it in), `POST originals {ids, action}`; the folder: `GET`/`POST setup`, `GET setup/check?path=`, `GET setup/plan`, `GET`/`POST setup/move`.

`3dheat library intake [--once] [--data DIR]` (or `3dheat-app --library-intake`) runs the queue without a window until its input is closed. The Watcher starts it while no app is open (`<data>/library/run/app.lock` is held by an open one), from what the app left in `<data>/library/app.json`; it reads the games and their counts from `<data>/library/games.json`, and lists the games it records itself in `watcher-games.json`.

`tests/intake.rs` tries it with made-up replays: a file still being written, a conversion that breaks off, the power gone between converting and deleting, two programs at the same replay, a full disk, a network share, and matches that are not surely whole. `tools/smoke-library-setup.mjs` goes through the first start in a browser.

```
cargo test -p heat3d-library                                  # the unit tests, and the synthetic library end to end
3dheat library scan <folder>... [--data DIR] [--deep]         # add folders, scan them now, print the numbers
3dheat library serve --port 5341 [--data DIR]                 # the API on 127.0.0.1, for the development server
HEAT3D_LIBRARY_URL=http://127.0.0.1:5341 npm run dev          # the viewer, with /__heat3d/library proxied to it
node tools/smoke-library.mjs                                  # the UI smoke test on a synthetic library
```

The tests and the smoke test make their library from nothing (`heat3d_library::testkit`, `fake-converter`): no real replays are in the repository.
