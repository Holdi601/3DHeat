---
title: Plugin manifest
parent: Levels and background geometry
nav_order: 7
---

# Plugin manifest (`plugin.json`)

A 3DHeat plugin is one program that does everything 3DHeat can do for one game, with a manifest, `plugin.json`, at the root of its repository. The release build puts the manifest (and the icon) beside the program in every release archive. 3DHeat's manager reads it to know what the program does and how to call it: which verbs it answers, where the game keeps its replays, how to tell the game is on this computer, and when converted matches are out of date.

3DHeat also has a copy of every known plugin's manifest built in (`src/plugins/manifests/` in the viewer). It uses that copy until an installed release brings its own. Downloads only ever come from the repositories pinned in 3DHeat (`src/extractors/extractors.json`). A manifest can describe a program, but it can never add a new place to download from.

## An example

```json
{
  "format": "3dheat-plugin",
  "version": 1,
  "id": "warthunder",
  "name": "War Thunder",
  "kind": "game",
  "what": "Your replays as heatmaps, on the game's own maps",
  "games": [{ "id": "warthunder", "name": "War Thunder" }],
  "platforms": ["windows-x64", "linux-x64", "macos-arm64"],
  "icon": "icon-64.png",
  "programs": [
    {
      "id": "heat3d-warthunder",
      "repo": "Holdi601/3DHeat-Ext-WarThunder",
      "verbs": {
        "check": ["--check", "--json"],
        "status": ["status", "--json"],
        "extract": ["extract", "{maps}", "--progress-json"],
        "convert": ["convert", "{input}", "-o", "{out}"],
        "info": ["info", "--json", "{input}"]
      }
    }
  ],
  "capabilities": {
    "maps": { "program": "heat3d-warthunder" },
    "replays": { "program": "heat3d-warthunder" }
  },
  "replays": [
    {
      "game": "warthunder",
      "format": "wrpl",
      "patterns": ["*.wrpl"],
      "folders": ["{steam:War Thunder}/Replays", "{localappdata}/WarThunder/Replays"],
      "converter": { "names": ["heat3d-wt-replay"], "output": "3dheat", "currentFrom": "0.5.0" }
    }
  ],
  "newContent": { "verb": "status", "everyHours": 6, "whileGameClosed": true, "autoExtract": ["new"] },
  "requirements": [{ "id": "game", "label": "The game installed on this computer", "auto": false }],
  "detect": { "steam": ["War Thunder"], "paths": ["{localappdata}/WarThunder"], "processes": ["aces.exe"] }
}
```

## Fields

| Field | What it is |
|---|---|
| `format`, `version` | `"3dheat-plugin"` and `1`. A 3DHeat that does not know the version uses its built-in copy instead. Fields it does not know are ignored, so new fields can be added without breaking older versions. |
| `app` | The oldest 3DHeat this release works with, for example `"1.4.0"`. Leave it out when any works. See [A release that needs a newer 3DHeat](#a-release-that-needs-a-newer-3dheat). |
| `id` | The plugin's id, lower case, `a-z 0-9 -`: `warthunder`, `r6`, `dota2`. |
| `name`, `what` | What the Games page shows: the name, and what the plugin does in one plain sentence. |
| `kind` | `game` (one game, or a family like League of Legends and VALORANT) or `tool` (for many games, shown under "Tools for many games"). |
| `games` | The games, with the ids the viewer and the Library use (`bf6`, `lol`, `cs2`, ...). |
| `platforms` | `windows-x64`, `linux-x64`, `macos-arm64`: where it runs. |
| `icon` | A PNG file beside the program in the archive (the shared kit's build puts its icon there as `icon-64.png`). |
| `programs` | The programs. The first one that is not `legacy` is the main program. `id` and `repo` must match the pinned index. `verbs` says how each verb is called (see below). |
| `companions` | Programs of other plugins this one uses, installed with it and removed with the last plugin that uses them (a racing game's laps come from `heat3d-gamecapture`). |
| `capabilities` | What the plugin does, and which program does it: `maps` (maps, levels or courses, by `status` and `extract`), `catalogue` (vehicles, weapons, gadgets), `models` (model packs), `replays` (replays, demos or telemetry). `verb` names the verb where it is not the usual one, `live: true` marks recording while playing, and `manual: true` means "only in the program's own window" (it needs a lap or a file chosen by hand). |
| `replays` | Per replay format: `game`, `format` (the Library's name: `wrpl`, `dem`, `rec`, `ue-replay`, ...), file `patterns`, the `folders` the game writes them to, and the `converter`: the `names` its converted matches carry, its `output` (`parquet`, `3dheat`), and `currentFrom`. With `currentFrom`, matches converted by that version or later are kept; without it, any match converted by an older version than the one installed is converted again. |
| `newContent` | How new maps or content are looked for in the background: the verb (`checkNew`, or `status` for a program from before it), how often, only while the game is closed, and which map states may be extracted without asking (`new`), where the user turned that on. 3DHeat's background check asks `check-new` straight away when the main program has a `checkNew` verb or `newContent.verb` is `checkNew`; otherwise it reads the program's `--help`, and falls back to `status`. Where the program's own `--check --json` names no game folder, `detect` finds the game, so a running or updating game is still left alone. |
| `requirements` | What the program needs. Its `--check --json` reports each one by `id`; `auto: true` means the program sees to it itself. Something big it has to download for a replay is asked about when it is needed, with its size: `needsDownload` ([Library](library.md)). |
| `detect` | How 3DHeat knows the game is on this computer before anything is installed: folder names under `steamapps/common` of every Steam library, other `paths`, and the game's `processes`: in a plugin of several games one program per game, in the order of `games` (a folder the user points at is known by them, see [A game in an unusual place](#a-game-in-an-unusual-place)). |

### Verbs

Each verb is the list of arguments after the program, with these placeholders: `{input}` (a replay), `{out}` (the output folder), `{maps}` (the map ids chosen; expands to several arguments), `{levels}` (the levels folder), `{game}` (a game key of the program's `status`). The programs built with the shared extractor kit (`tools/extractor-kit`) all answer:

| Verb | Arguments | What it answers |
|---|---|---|
| `check` | `--check --json` | what is found and what is missing, one line per requirement |
| `status` | `status --json` | per game, every map: new, changed, outdated, current or missing |
| `extract` | `extract [maps] [--game g] [--new] [--changed] [--outdated] --progress-json` | one JSON line per map, then `done`; also `plan` up front and `step` lines inside a map when the tool tells them (see extractors.md) |
| `convert` | `convert <replay> -o <folder>` | one replay into one match |
| `info` | `info --json <replay>` | the replay's header (map, date, players) |
| `checkNew` | `check-new --json` | the unattended look for new content (writes `<levels>/.heat3d-status/<program>.json`) |

`catalog` and `models` are the program's own sub-commands, for example `["heat3d-reforger-maps", "catalog"]`.

### Places

Folders in `replays[].folders` and `detect.paths` use forward slashes and these placeholders: `{home}`, `{documents}`, `{localappdata}`, `{appdata}`, `{programdata}`, `{programfiles}`, `{programfilesx86}`, `{systemdrive}`, `{xdgdata}`, `{data}` (3DHeat's own data folder), and `{steam:<folder>}`, which means that folder under `steamapps/common` in every Steam library. One path segment may hold `*` or `?` (`{systemdrive}/Games/World_of_Tanks*/replays`). `..` is never allowed. A place that only applies to some systems is written as `{ "path": "...", "os": ["linux"] }`. A place with a placeholder this system has no value for (for example `{programfiles}` on Linux) is skipped.

## A game in an unusual place

A game that is in no Steam library and in none of `detect.paths` can be shown by hand: in the new layout, **Your games** has **Add a game folder…** under the list, and every game's unfolded line says where it was found, with **Choose another folder…**. 3DHeat works out which games are in the folder, so there is nothing else to pick, and a folder of several games gives all of them.

A folder is only used if the game really is in it:

1. One of the game's own programs (`detect.processes`) has to be in the folder, up to seven folders down. A folder that only has the right name is refused.
2. If the game's extractor is installed, it is asked (`--check --json`) whether it finds the game there: the check `game:<key>` has to be ok and name that folder. If not, the folder used before stays. If it is not installed yet, it is asked right after its installation.

The folder is kept on this computer only: in `manager.json` (`games`), and for the extractor in its own settings file `extractors/settings/<id>.json` as `{"games": {"<key>": "<folder>"}}`, the same setting its window writes. Replays are then looked for in that folder too. If the folder goes away (an unplugged drive), the usual places count again until it is back; **Find it by itself again** forgets it. Nothing in the folder is changed. Network folders need a drive letter.

## Joining two programs into one

Some games started with two programs, one for maps and one for replays. Once one program does both, the built-in manifest lists the old one as `"legacy": true` with `"until": "<version>"`: the version of the main program that took the old program's work over. Until that version is installed, 3DHeat installs both and gives the old one its old work. From that version on, it needs only the main program, and it removes the old one after the update. Old command names keep working, because the joined program still answers them. The joined release's own `plugin.json` lists only the main program.

## A release that needs a newer 3DHeat

A converter sometimes changes what it writes in a way an older 3DHeat would show wrongly. Such a release names the oldest 3DHeat it works with, in `app`:

- The shared release workflow then writes `Needs 3DHeat <version> or newer.` as the first line of the release's notes and makes the draft a **pre-release**. Leave it one when you publish it. A 3DHeat from before this rule (0.2.0 and older) does not know `app`; it only asks GitHub for the latest full release, so it does not see this one and keeps the last release that works with it.
- 3DHeat lists the releases, passes over those that ask for a newer 3DHeat than it is, and offers the newest that is left. **Your games** says which version is waiting and which 3DHeat it needs. "Update automatically" does not install it either. Other pre-releases are never offered.
- After the download, the `app` in the archive's own `plugin.json` is checked once more before the new version is switched to, in case the notes do not say it.

Once nobody uses the old 3DHeat any more, the release can be made a full one.

## Checking a manifest

- In a tool repository, the shared kit's test `test_plugin_manifest_names_this_tool` checks that the manifest names this tool, as its main program, with this repository, and that it lists every replay file the tool reads. The release build refuses an archive whose manifest does not.
- In the viewer, `cargo test -p heat3d-plugins` checks every built-in manifest: ids, repositories, verbs and placeholders, places, legacy versions. `src/plugins/plugins.test.ts` checks that every program is one the index pins.

The manager's side: [Extractors](extractors.md). For players: [Getting started](getting-started.md).
