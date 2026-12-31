---
title: Extractors
parent: Levels and background geometry
nav_order: 6
---

# Extractors

The extractors are separate programs, one per game or tool, that read a game from your own install (its levels, its replays) and write files 3DHeat opens: levels as `.glb`, matches as tables. Each one has its own public repository and its own releases on GitHub. 3DHeat does not contain them; it can install and start them for you, or you download them yourself.

Most people never see this list: **Your games** installs everything one game needs in one click, by the game's [plugin manifest](plugins.md) ([Getting started](getting-started.md)). The Extractors panel keeps each program on its own, under "Each program on its own (advanced)".

## The Extractors panel (the 3DHeat app)

In the app, **Heatmap › Load › Extractors** (or Ctrl+K, "Extractors") lists every extractor with the games it reads, the version installed, the latest version released, and its state: not installed, installed, update available, running or error.

- **Install** downloads the latest release for your system from GitHub, checks it against the release's `SHA256SUMS` (and the checksum GitHub reports for the file), and unpacks it into its own folder. A download that does not match is deleted and nothing is installed.
- **Update** and **Update all** first show the new version(s) with their release notes and ask: **Update now**, **Later**, or **Skip this version** (that version is not offered again; a newer one is, and **Offer again** undoes it). Update now installs the release beside the old one, switches to it once it is complete, then deletes the old version. **Look for updates** asks GitHub again (otherwise the answer is kept for a few hours).
- **Update automatically** (off by default): when on, newer versions are installed without asking, except a version you skipped. You need not open this panel for it: 3DHeat looks a minute after it starts and then once a day while it runs, and updates the installed extractors one after the other. It waits while a match plays, others are in your session, a game runs, or an extractor is open or extracting. When off, nothing is looked up or installed by itself; the panel shows what is new and asks for each extractor. The setting and the skipped versions are kept in `extractors/manager.json` in the app data folder below, nowhere else.
- **Run** opens the extractor's own window, as a program of its own. It writes into the levels folder shown at the top of the panel; the level library picks the levels up from there.
- **Check** asks the extractor what it needs and shows the answer: whether the game install was found, whether a file it reads from your install is there, and whether there is enough free disk space.
- **Remove** deletes the extractor's folder.

An extractor that is open, or extracting maps, cannot be updated or removed until it is done.

### New maps

For each installed map extractor the panel shows, per game, how many maps of your install are **new** (not extracted yet), **changed** (the game's files differ from those extracted), **outdated** (extracted by an older version of the extractor) or no longer in the install. **Extract** extracts the new ones, **Extract changed and outdated** the others, and **Choose maps…** lists every map to pick single ones. Maps are extracted one at a time, and the panel follows each: which map, how many of how many, and why one failed. **Stop** ends an extract after the map in progress. The counts are taken again when an extract finishes and when you **Look for updates**. In the new layout the lines of **Your games** also remove single maps: the map's files in the levels folder go (nothing else, and never anything outside that folder), the game itself is not touched, and the map can be extracted again.

Behind it the manager runs the extractor's `status --json` (it only reads, except that it records maps the extractor confirms were extracted before it kept a record; see *untracked* below) and `extract ... --progress-json`, with the levels folder below. Readers of replays only have no maps and show none.

### New content

3DHeat looks for new things in your games by itself: new maps or courses, a new vehicle or weapon list, new vehicles in a game update. It looks when the app starts (a minute and a half later, unless it looked in the last half hour) and then every 6 hours, while the app is open. When it finds something, a small card says so over the 3D view, the Library shows it beside your replays (**New things for your games**), and the Extractors section and **Your games** list it, with a badge on the game:

- "New maps for Forza Horizon: 3. Extract now?" — **Extract now** extracts them as **Extract** above does.
- "New vehicles for War Thunder: 3" — **Update the list** extracts the vehicle list again.
- "Update 25 maps for Forza Horizon? Their game files changed." — **Update**. Anything that replaces files you already have says so and only ever runs when you click.
- "3 new things were added for … by itself." — what it extracted without asking (below).

**Not now** puts a notice away until something else is new for that game.

Some notices only tell, without a button (**OK** puts them away):

- "Forza: 8 maps or lists were made by a newer extractor than yours. They stay as they are." A map or list whose record (`extractor_version` in `<levels>/<game>/.heat3d-extract.json`, or the version the tool's `status --json` gives) is newer than the installed extractor is never offered to be made again by it: the older tool would replace better files with worse ones. One made by an older version is offered as before. Where one tool's records in several game folders hold the same id, the game's own folder decides, else the record made on the game's current build, else the newest.
- "R6: 52 maps or lists are already there, made by an unknown version of the extractor. They stay as they are." A map whose files are there but which no record names (a tool may call it new), and one whose files were written over an hour after its record says it was made (something later rewrote them, so the record's version says nothing), are never extracted by the regular look and never offered: nothing can tell whether the installed extractor would make them better or worse. The look's own extract leaves them out by name (a `.glb` of that name, or a folder of that name, in a game's folder of the levels folder).
- "Forza was extracted again. 14 things could not be read by this version of the extractor." After an **Update**, when the look right after it finds the same set again with the same extractor version and the same game build, the notice is put away by itself and said once like this. A new build of the game or a new extractor version offers it again.
- "Deadlock is updating. New things wait until the game update is done." (or "… is running. New things wait until you close the game."). While a game runs or updates, what the last look offered for it is not offered: that look may be from before the update.

While an extract runs, its notices show how far it is ("Extracting 3 of 12…") and **Cancel**. An **Update** pressed while the extractor is busy (extracting, or the regular look asks it) waits its turn ("1 more waits."); **Cancel** stops the extract and every extract waiting for that extractor.

### Which maps come by themselves

A game can have more than 150 maps and tens of gigabytes of them, and you need the few you have matches on. So 3DHeat fetches, in this order:

1. **The map of the match you open.** With the game set up it starts by itself; a line over the view says so and has **Stop**. Otherwise the line **No map under this match** offers **Get this map** (or adds the game and gets it). It goes before everything else: an extract under way makes room and goes on after it.
2. **The maps of your other matches**, of all replays and matches in the [Library](library.md): right after you add a game, and at each regular look.
3. **What a game update brought**, when you have at least as many of the game's maps as are new, or when no more than five are new.
4. **All the others only when you ask**: **Get all maps…** on **Your games** says first about how long that takes and how much room it needs. From then on, new maps of that game all come by themselves, until you stop it before it is through.

**Get the maps of my matches and new content automatically** (on by default, in the Extractors section and on **Your games**) lets the opened match and the regular look fetch by themselves. It only adds files: changed or outdated maps and lists are never replaced without your click. Turn it off and every new thing waits for **Extract now**. **Look for new things now** looks at once.

The look stays out of your way:

- Each extractor runs at low priority (Windows: idle; Linux: `nice -n 10`) and never opens a window. One runs at a time, also with several 3DHeat apps open over the same levels folder (`<levels>/.heat3d-status/look.lock`), and it ends when 3DHeat ends, also after a crash.
- While a match or a lap plays, or others are in your session, no look starts, and one under way is held still until that is over. A look you asked for yourself (**Look for new things now**) goes on.
- While it works, a line over the 3D view and in the Extractors section names the extractor.
- A map that 3DHeat was closed in the middle of is extracted again at the next look (`<levels>/.heat3d-status/<id>.adding` names what was under way). The same holds for an extract you stopped, or one that made room for the map of the match you opened.
- Before an extractor is even started, each of its games is looked at: a program running from the game's folder (the folder the extractor's own check found), one of the game's programs its plugin names, or an update under way (Steam's app manifest, or a file at the top of the game folder written in the last 10 minutes). Such a game is left out; if all of an extractor's games are, the extractor is not started and 3DHeat looks again in half an hour. Only which programs run is read, nothing of them.
- An extractor that is open, installing or extracting is not asked.

How each extractor is asked: one that answers `check-new` (its `--help` names it, tools of the extractor kit) is run as `check-new --json`, once more with `--auto-extract` if that found something new and the setting is on, and `--game KEY` per game when some of its games are left out (where only some of a game's new maps are wanted, `extract <ids> --game KEY` instead); the result is its status file `<levels>/.heat3d-status/<id>.json` (below). An older one is asked `status --json` and nothing is extracted by itself. A plugin's manifest (`plugin.json` beside the program) may set the interval (`newContent.everyHours`), name the game's programs (`detect.processes`), or mark the program `legacy` (its work done by the plugin's main program: then it is not asked). A manifest whose main program has a `checkNew` verb (or `newContent.verb: "checkNew"`) is asked `check-new` without its `--help` first, with the manifest's own arguments; a `status` verb is the fallback when `--help` names neither. Where the program's own `--check --json` names no game folder, the manifest's `detect` (Steam folders, paths) finds the game, so it is still left alone while it runs or updates. After any extract the extractor is looked at again, so the notices follow.

What it keeps, in `extractors/content.json` of the app data folder: when each extractor was asked, how, which of its games ran or updated then, which notices you put away, and what each **Update** was tried on (the notice's set, the extractor version, the game build). Two 3DHeat windows (the app and the Library) share it, and only one of them looks at a time (`extractors/content-watch.lock`). An app started with `HEAT3D_NO_CONTENT_WATCH=1` or hidden for a test (`HEAT3D_HIDDEN_WINDOW=1`) never looks by itself, and `HEAT3D_DATA_DIR` gives an app a data folder of its own, extractors included. Nothing of it goes into a session file or anywhere else.

For other parts of the app, and plugins, the manager serves (the owner only, as below):

| | |
|---|---|
| `GET /__heat3d/extractors/content` | `{"format": "3dheat-content-state", autoExtractNew, everyHours, checking, paused: "playing"\|"session"\|null, lastRound, nextRound, tools: [{id, name, source: "plugin"\|"index", verb: "check-new"\|"status"\|null, checkedAt, skipped: "running"\|"updating"\|"busy"\|"notFound"\|"nothing"\|null, error, checking, extracting, progress: {total, done, failed, last}\|null, queued, everyHours, content: {tool, toolVersion, at, games: [{game, label, found, build, buildChanged, skipped, newMaps, replaceMaps, newContent, replaceContent, newItems: {kind: [ids]}, newItemCount, autoExtracted, failed, madeNewer}]}}], notices: [...]}`; `progress` while the extractor extracts, `queued` the extracts waiting for it, `madeNewer` what was taken out of the replace lists as made by a newer extractor, `madeUnknown` what was taken out as made by an unknown version; times in seconds since 1970 |
| a notice | `{key, tool, game, label, kind: "maps"\|"content"\|"items"\|"replace"\|"added"\|"newer"\|"unknown"\|"again"\|"waiting", count, ids, itemKinds, replaces, action, sig, waits?: "running"\|"updating"}`; `action` (or `null` for one that only tells) is the body for `POST /__heat3d/extractors/extract/<tool>`; while the extractor is busy that extract waits its turn, and `POST .../cancel/<tool>` stops it and the ones waiting |
| `POST .../content/check[?id=<id>]` | looks now (every extractor, or one); 202, 409 while a look runs |
| `POST .../content/quiet[?why=playing\|session]` | the regular look keeps still (said again within 90 s, or it is over), or, without `why`, goes on |
| `POST .../content/dismiss?key=<key>&sig=<sig>` | puts a notice away until its set changes |
| `POST .../content/settings?autoExtractNew=0\|1` | the setting (`POST .../settings?autoExtractNew=` takes it too) |

`POST /__heat3d/extractors/extract/<id>` also takes `"content": ["catalog", ...]`: content entries of the extractor's status, extracted as `content:<id>`.

Where things go:

| | Windows | Linux | macOS |
|---|---|---|---|
| The extractors | `%LOCALAPPDATA%\3DHeat\extractors\<id>\<version>\` | `${XDG_DATA_HOME:-~/.local/share}/3dheat/extractors/<id>/<version>/` | `~/Library/Application Support/3DHeat/extractors/<id>/<version>/` |
| The levels they write | `%LOCALAPPDATA%\3DHeat\levels` | `${XDG_DATA_HOME:-~/.local/share}/3dheat/levels` | `~/Library/Application Support/3DHeat/levels` |

Builds exist for Windows (x64) for every extractor, for Linux (x64; native games and Steam/Proton installs) for those whose games run there, and for macOS (Apple silicon) for those whose games exist on it; the panel shows the others as not built for your system.

What is installed is read from these folders; the panel keeps no other record, and nothing about your games or folders goes into a session file.

When you host a session with `3dheat serve`, the panel works in your own browser (it carries your host token). Members of the session do not reach it: they see the download links below.

## Get the extractors yourself

In the web viewer (and for session members) the panel shows **Get the extractors** instead: one link per extractor to its latest release on GitHub. Download the archive for your system, unpack it anywhere and start the program inside. Each one runs on your own machine and reads your own install; nothing of a game is downloaded by any of them.

By default an extractor writes into the levels folder above, asks before it updates itself, and updates without asking only when you turn on its own "Update automatically". To use another folder, set `HEAT3D_LEVELS` before starting it. A dev or preview server of the viewer reads the same default folder when it exists (see [Level library](level-library.md)).

## The extractor program: window and command line

Every extractor is the same kind of program: its window, command line and updates come from one shared
part, kept in [`tools/extractor-kit/`](../tools/extractor-kit/) and copied into each tool's repository.

**The window.** Started without arguments it opens a window in the 3DHeat look, dark or light, that walks
through four steps: find the game (each requirement with its fix), choose (maps ticked when there is
something to do; replay and recording jobs with their fields), work (progress, time left, cancel; recorders
run until Stop), done (open in 3DHeat, open the output folder, and for a failure what went wrong and what to
do). On Windows the program is a window program: no console window opens. From a terminal it prints as
before; `<id>-cli.cmd` beside it makes a terminal wait for it.

A newer version is offered in a small window with its notes: **Update now**, **Later** or **Skip this version**, and
the same window shows how far the update is. While the program only works beside the clock, its icon says so instead.
The window speaks German or English, by your system or the link at the lower left, in every tool that brings the
German texts of its own jobs (`Spec.texts`, `app/lang.py`); the others stay English.

A tool that records in the background (`Spec.tray`) has the switch **Start with Windows**, off at first: it then starts
as `<id> --background`, without its window, as the icon by the clock (`app/autostart.py`). `Spec.begin` names the job
that begins by itself when the window opens, `Spec.home` a start page of the tool's own.

**For tests:** `HEAT3D_HIDDEN=1` puts all windows of a tool on a desktop of its own that is never shown (Windows).
The kit's tests set it, and a test that would open a window on the user's screen fails (`app/hidden.py`).
The same guard keeps the tests out of the user's own folders (`%LOCALAPPDATA%\3DHeat`, `%APPDATA%`): a test that tries to
change something there fails the run. The viewer's tests have it too (`tools/own-folders-guard.mjs`).

**The command line**, the same in every extractor:

| call | does |
|---|---|
| `<id> --version`, `--help` | the version; the tools inside and these calls |
| `<id> --check --json` | what is found and missing: `{"id", "version", "levels", "checks": [{"id", "label", "ok", "detail"}]}` |
| `<id> status --json` | the maps of each game and their state (new, changed, outdated, current, missing); also its other content and new items (below) |
| `<id> extract [--new] [--changed] [--outdated] [--all] [<map>...] [--progress-json]` | extracts, one map at a time; `--new` alone means new maps. With `--progress-json` stdout carries `{"event":"start","total":N}`, then `{"event":"plan","total":N,"seconds":[low,high]}` (how long the whole run is likely to take), per map `{"event":"map","index":i,"id":"...","state":"ok"\|"failed","detail":"..."}`, and `{"event":"done","ok":n,"failed":m}`. Tools that can tell how far a map is add `{"event":"step","index":i,"id":"...","stage":"read"\|"build"\|"write","fraction":0.45,"left":[low,high],"runLeft":[low,high]}` (at most one every 2 s; `left` and `runLeft` are rough ranges in seconds, missing until the share done says something). The games page shows the stage, the share and the time left |
| `<id> extract --content [--new\|--changed\|--outdated\|--all]`, `<id> extract content:<id>` | the same for the other content too (a vehicle list, a model pack): `--new --content` extracts new maps and new content; `content:<id>` one entry |
| `<id> check-new [--json] [--auto-extract] [--game KEY]` | the unattended check (below): never opens a window, writes the status file |
| `<id> convert <replay>... -o <out> [--progress-json]` | replay readers: each replay into a match under `<out>`; with `--progress-json` stdout carries only JSON lines: `{"event":"start","total":N}`, `{"event":"file","index":i,"input":"...","state":"ok"\|"failed","detail":"..."}`, `{"progress":0.5}`, `{"event":"done","ok":n,"failed":m}`; exit 1 when one failed |
| `<id> info <replay> --json` | replay readers: what the replay says about its match, from its header, without converting it |
| `<id> --update` | looks for a newer release and applies it (asks first): the whole package, checked, started once before it takes the old one's place; if anything goes wrong the old program is put back and started again |
| `<id> <tool> [args...]`, `<id> [args...]` | the tool's own commands, unchanged (so `<id> <replay> -o <out>` keeps working) |

A command that nobody listens to any more (its caller was closed) ends quietly with 1, and an error is written to stderr;
neither ever waits in an error window.

`info --json` answers one object; keys the replay does not hold are `null` (or `[]`):

| key | |
|---|---|
| `game` | the game key (`warthunder`, `wows`, `wot`, `squad`, `r6`, `cs2`, `dota`, `riot`) |
| `map`, `map_title` | the map id the converter writes, and a display name when the file has one |
| `mode` | the game mode as the game names it |
| `date` | ISO 8601; `date_from: "file"` when it is the file's own time because the replay holds none |
| `duration_s` | the match length in seconds |
| `players` | `[{"name", "team", ...}]`, with what the header gives cheaply (vehicle, ship, hero, clan, ...) |
| `teams` | `[{"id", "name"?, "score"?}]` |
| `outcome` | `{"winner": <team id or null>, "result": "..."}` or `null` |
| `game_version` | the game's version or build as the file states it |
| `converter` | `{"id", "version"}` of the program that answered |
| `complete` | `true` when the reader looked into the replay, `false` when only the file name and date are known |
| `file`, `size` | the replay's file name and size |

An unreadable file answers `{"error": "..."}` with exit code 1. Readers add keys of their own (for
example `match`, `layer`, `server_replay`); the Library ignores what it does not know.

### New content: maps, vehicle lists, models

Besides maps an extractor can offer other content of an install: a catalogue (vehicles, weapons, ammo),
a model pack, a gadget list, a car file. Each entry gets the same states as a map, from the game files it
is made from (recorded in `<levels>/<game>/.heat3d-extract.json` under the key `content:<id>`). Where the
tool can list the items an install holds, they are compared with the items of the extracted catalogue
(`<levels>/<game>/catalog.json` unless the tool says otherwise), so a game update that adds three tanks
shows as three new items even before anything is extracted. The window lists the content entries below
the maps and says how many items are new.

`status --json` gains, per game, beside `maps` and `counts` (a tool without content has them empty):

| field | |
|---|---|
| `content` | `[{"id", "kind", "title", "state", "extracted_version"}]`; `kind` is `catalog`, `models`, `gadgets`, `cars`, ... |
| `content_counts` | `{new, changed, outdated, current, missing}` of the content entries |
| `items` | `{"install": {kind: n}, "extracted": {kind: n}, "new": {kind: [ids]}, "new_count": n, "gone_count": n}`; `new` lists at most 50 ids per kind, the counts are complete |
| `build_changed` | `true` when the game's build differs from the one recorded at the last extract |

### Maps extracted before the manifest (untracked)

A map or content entry whose outputs exist but that has no entry in `.heat3d-extract.json` was
extracted before the manifest existed (or by hand). It is not called outdated just for that:

1. A tool that knows its own outputs answers through `GameSpec.adopt(install, map, out)` with
   `(extractor_version, "current" | "changed")`, or `None` when it cannot tell (for example from a version
   stamp the tool wrote into its outputs). `"current"` records the entry in the manifest with that
   version and the game files as they are now, so from then on it is tracked like any extract; its state
   is then `current`, or `outdated` when that version is older than the game's `output_version`.
   **`status` writes the manifest in this case** (only to add adopted entries). `"changed"` reports
   `changed` and records nothing.
2. Without a hook, or when it answers `None`: when every existing output is newer than every game file
   it is made from, the entry is `current` with `"extracted_version": null` and `"untracked": true` in its
   JSON (not recorded); otherwise it is `outdated`.

Neither `extract --outdated` nor `check-new --auto-extract` replaces an untracked `current` entry, and
`--auto-extract` never touches existing outputs at all.

A game file whose size and time match the record counts as unchanged without reading it, except when
its time lies within two seconds of the extract: then its hash decides (a file rewritten in the same
clock tick keeps its time).

### The unattended check (`check-new`)

`<id> check-new [--json] [--auto-extract] [--game KEY]` is what the 3DHeat app, a tray icon or a
scheduled task runs to look for new content without anyone watching:

- It first lowers its own priority (Windows: below normal, background I/O; Linux: nice 10, idle I/O), and
  never opens a window.
- It leaves a game alone while it **runs** (a program started from the game's folder) or **updates**
  (Steam: the app is not fully installed or is downloading; other stores: a file in the game folder's top
  two levels written in the last 10 minutes). Such a game is reported with `"skipped": "running"` or
  `"updating"`; the exit code is 0 all the same.
- `--auto-extract` extracts only what adds files: maps and content that are new and were never
  extracted. Anything that would replace files (changed, outdated) is listed in `replace_maps` /
  `replace_content` and waits for you.
- What the install holds by item (vehicles, weapons) is kept in `<levels>/.heat3d-status/<id>.items.json` and read
  again only when the game's build, its files or the tool changed: that is most of a look that finds nothing new.
- It writes its answer to `<levels>/.heat3d-status/<id>.json` (whole or not at all; the entries of games
  not checked this time stay), and prints it with `--json`:

```json
{"format": "3dheat-content-status", "version": 1, "tool": "<id>", "toolVersion": "1.2.0",
 "at": "2026-11-28T12:00:00Z",
 "games": [{"game": "<key>", "label": "<name>", "found": true, "build": "123", "build_changed": false,
            "skipped": null, "counts": {...}, "content_counts": {...}, "items": {...},
            "new_maps": ["<map id>"], "replace_maps": [], "new_content": ["content:catalog"],
            "replace_content": [], "auto_extracted": [], "failed": [{"id": "<id>", "detail": "..."}]}]}
```

`auto_extracted` and `failed` use the ids `extract` takes (`content:<id>` for content); when a catalogue
was extracted automatically, `auto_extracted_items` keeps the items that were new before. A tool with a
tray icon tells a new finding by a notification ("New maps for <game>: 3").

## The manager's state, for other parts of the viewer

`GET /__heat3d/extractors` (the owner only, as above) answers the panel's state as JSON, `"format": "3dheat-extractors-state"`, with `platform`, `levels` (the levels folder), `free` (bytes), `settings` (`autoUpdate`, `skip`: id → skipped version, `autoExtractNew`) and `extractors`, one object per extractor of the index:

| field | |
|---|---|
| `id`, `name`, `games`, `what`, `repo`, `supported` | from the index; `supported`: built for this system |
| `held` | a newer release this 3DHeat is too old for, `{version, app}`, or `null` ([Plugin manifest](plugins.md#a-release-that-needs-a-newer-3dheat)); `latest` is then the newest one that works here |
| `installed`, `latest`, `notes`, `published`, `skipped` | the installed version, the latest release, its notes, its date, whether it is the skipped version |
| `running`, `job`, `check` | the window open, an install under way (`phase`, `done`, `total`, `error`), the last requirements check |
| `status` | the last map status, or `null` until taken: `{version, levels, at, error, games: [{game, label, found, build, counts: {new, changed, outdated, current, missing}, maps: [{id, title, state, extractedVersion}]}]}`; kept until **Look for updates** or an extract finishes |
| `extract` | the last extract: `{running, total, ok, failed, finished, error, maps: [{index, id, state, detail}]}` |

`POST /__heat3d/extractors/status/<id>` takes the map status when none is kept (`?fresh=1`: again) and answers it.
