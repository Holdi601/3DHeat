---
title: Interface guide
parent: Camera and controls
nav_order: 0
---

# Interface guide

How the viewer is laid out, and the quick ways to reach anything: the command palette, the keyboard overview, the task bar and the quick bar.

## First start: open your data

With nothing loaded, the Heatmap and Match views show the start screen. In the new layout it stands alone under the top bar: no settings page, no rails, no transport and no read-outs until something is open. Where the [Library](library.md) has found matches in your game folders, your latest ones come first as cards: **Watch now** on the newest, **Watch** on the others, each on its own map; **See all** opens the Library.

![The start screen: Open your data, with Open files…, Open folder… and Open session…](assets/img/en/start-screen.webp)

1. Press **Open files…** (or **Open folder…** for a folder of matches), or drop files or a folder anywhere on the view. Parquet and CSV tables, replays converted with the 3DHeat tools (`.3dheat`), Tacview `.acmi` and GPS tracks open; the full list is in [Data formats](data-formats.md#files).
2. The files go to the **Source** panel, the first in the side panel: check the **Column mapping** (usually filled in already) and the **Memory estimate**, then press **Load**. See [Loading files](loading-files.md).
3. To put a level under the data, open **Map and background**. The start screen says how many levels are ready, in your library and in the levels folder the map tools write into.

**Open session…** opens a saved `.3dheat-session` (views, notes, the board, and the data it was made on by name); **Take up the last session** appears when this browser kept one. No data yet? The [demo data](demo-data.md) makes some, and the small link **No data yet? Try a generated sample** loads a made-up match for a first look.

## Layout

| Part | Where | What it holds |
|---|---|---|
| Header | Top of the side panel | The name, **Search…** (the command palette), **?** (help) and the gear (settings: theme, animations, units, language, developer tools) |
| Workspaces | Under the header | **Heatmap**, **Race analysis**, **Match**, **Tactics**, **Vehicles**. `Ctrl+Shift+1` … `5` |
| Task bar | Every workspace | **All** and the workspace's task groups (below): shows one group of panels at a time |
| Side panel | Left | The panels of the workspace, each a section that opens and closes. `Ctrl+B` hides it |
| Quick bar | Top of the view | The actions used most, one click each |
| Timeline | Bottom | Play, scrub and the time window (the race chart and the board's steps on their tabs) |

### Two layouts

The gear's **Layout** setting (also in the palette) switches between two arrangements of the same viewer. Nothing is lost or loaded again when you switch: the data, the camera, the playhead and every setting stay.

| | **Classic** (the default) | **New (preview)** |
|---|---|---|
| Opening something | The buttons in the Source panel | The **Open** menu at the top left (`Ctrl+Shift+O` opens files): files, folder, Library, session, live, map, games, extractors, mass analysis, saving, playing together, the settings, and what was open lately |
| Tabs | Under the header of the side panel | In the top bar |
| **Search…**, **?**, playing together | Header of the side panel, quick bar | Right end of the top bar |
| What is shown (Heat, Difference, ...; replay or heat; which match) | Top of the side panel | The bar under the top bar, on every page |
| What it is a picture of | The panels | First in that bar: the map and the match (a click opens the page with the data). Then what is shown (**Players**, **Heat**, **Compare**, **By team**, **Paths**), the teams (a click hides one), **+ Filter** with **Won** and **Lost** for the round and the match (where the recording says who won), **Stance** (standing, crouched, lying, in the air, as far as the recording says them), **Part hit** (head, chest, arms, legs, where the recording names hit groups; for vehicles turret, hull, tracks, engine, where it names the part struck) and the filters used before, then the columns to filter by, those many games share in the viewer's words with the file's name small under them (a game's own column keeps its name; the file's event column is left out where **Event type** says the same), a chip for each filter in force (click to change it, **×** takes it off), and the colour scale |
| Teams or sides | | In a game of rounds the switch with two arrows before the teams puts the rows together by team or by attack and defence, since the teams change sides at half-time. Each player is shown on the side they play in the round on, and with several matches loaded on their side in the match played. The two colours stay |
| Heat strength | **Saturation**, **Minimum heat** | The two ends of the colour scale: the right one to the left makes the heat brighter, the left one to the right lifts single spots. The keys `-`, `=`, `;` and `'` do it too |
| On the map | Team viewer section | While the players are shown, a row over the view switches names, trails, shots, explosions, sight lines or ranges, objectives and more, as far as the data has them; in the Match tab the same switches also stand at the top of the **Display** page while it is open. In a heat mode it says what is counted instead, after the word **Count**: **All**, moved, fired, hit, lost, kills. From 1600 px wide each choice shows its word beside its icon; on smaller screens pointing at one says its sentence in the place of the one beside the strip. Its number on the right is what is drawn, with the part of the time it is of ("0 up to now" before the first kill); the number at the colour scale is where a spot is fully bright ("full from 140") |
| Whom to show | The unit list's ticks | **only** and **hide** on each row and each team of the list |
| Graphs of who is followed | The flight data panel | **Graphs** in the time row |
| Colour of the track in Race | The track's section | **Coloured by** in the bar under the top bar, with its key in the view |
| Data, map and memory | The panels of the **Load** group | One window, **Data, map, memory**, from the bar's first entry: what is loaded (each with an **X** to take it away), how much of it and which rows, which map is shown and how it looks, which column means what, and how much memory is in use with what can be freed. What fits is measured against this computer's own memory in the app; only a browser tab has a limit |
| Files opened for one purpose | The choice in the Source panel | While less than everything is loaded, a line over the view says what you see and **Show instead: Everything** loads the rest |
| Your games | A card for each game | A page with a line for each game: what is here, and the one next step (**Get its maps**, **Get 3 new maps**, ...). The arrow unfolds its maps, to get or remove single ones |
| The Library | Pictures, with filters at the left | A table of matches under map, mode and type with a tick box on each level, and a tree of them at the left ([The Library](library.md)). `G` and `L` show pictures and the plain list as before |
| Panels | Left, in task groups | Right, on five pages with a button each: **Display**, **Filter**, a list (**Players**, **Laps**, **Data**, ...), **Analyse**, **Views**. `Shift+1` … `Shift+5` (not on Tactics, where they give tasks); the open page's button or `Ctrl+B` closes it, and what is needed now and then is under **More settings** at the end of a page. In Heatmap and Match, **Analyse** starts with three buttons: **Two groups** (the Compare window), **What stands out** and **The map** (each opens its part). **Map check** says whether a level lies under the data, how many positions lie on it, and whether the data and the level are of one size (data in centimetres over a level in metres shows as a hundred times too large). Under it, where the file has one, the converter's own verdict ([the verdict](converters.md#the-verdict)): whole or incomplete with its reasons, and the share of positions inside the game's largest map; it knows the game, not the level shown |
| Tools | Quick bar and marking bar over the view | The rail at the left edge: **Select**, **Draw**, **Pin**, **Measure** (on Tactics the board's tools), undo and redo |
| Camera | Quick bar, keys | The rail: **Follow** (in a match), **Top**, **Tilted**, **Eye level**, **Reset**, and three buttons for the first saved views (an empty one saves the view) |
| Cutting to a floor | The **Slice** section | The **Cut** bar at the left edge of the view: a button per floor (named by the game's places where they name them, else guessed from where the data lies and drawn dashed), a band to drag, **All**, what the cut takes (**Map**, **Data**), **More** (the side cut, the box and how solid the walls are; it stays open once used, and opens by itself while one of them is on), and **Follow floor** while the camera follows a player. The caption says what is cut away and how much. While nothing is cut the bar is only its floor buttons (on a map without floors only a small framed **Cut** button with its icon, at one place under the tools on the left, open or not; from 1600 px wide the floor buttons carry their names, below that their letters), on no panel, so units and names at the left edge stay in sight; pointing at it opens the rest. While it is open, framing (**F**, a corner badge) puts the view's subject to the right of the bar and its tag, never under them. One key does it too ([The cut](keyboard-reference.md#the-cut-new-layout)) |
| Time | The time bar with all its settings | One row: play with the round and its arrows beside it, backwards, the time, the event jump, a bookmark, the speed (**−** and **+**, the wheel over it, a click on the number goes back to 1×) and **Showing** (**Whole matches**, **Up to now**, **Last 30 s**, **This instant**, **Span**); where the bar is narrow, **Showing** is one button with the choices in a list |
| Jumping to what happened | The arrows jump over every mark | The word between the arrows says what they jump to: **Knock-outs**, the followed player's own, **Shots**, **Objectives**, **Bookmarks** or **All**, whatever the recording holds, each with how many there are. The same menu sets how many seconds before the event it lands, and whether the camera goes there. In Race the jump goes to **Corners** and **Mistakes** |
| A part of the time | **From now** / **To now** | **Span**: two handles on the time bar, or `Shift` and a drag on it. A double click takes it away. Every count is the count inside it |
| A second round | | `Ctrl`+click a round in the strip, or **2nd round** and then the round. Match runs its players along as pale outlines at the same second of the round; **As heat**, beside it, sets the two rounds against each other in the heatmap ([Difference](difference.md#two-rounds-against-each-other)); **Players** in the bar over the view leads back to the round watched, the second one still over it |
| Who the camera follows | The **Follow** settings | A chip at the top right of the view: the player before and the next, the camera on them, the one they are fighting, and stop. The camera's list also holds how far, how big the circle is that shows them through walls, the target with its swap, the head-up display, looking ahead again and the keys |
| Who you are | Nowhere | **You** beside your own name in the player list and on your card. Where the replay names its recording player (World of Warships, World of Tanks, War Thunder, Rainbow Six Siege), that player is you. Otherwise **This is me** on a player's card marks you, once per game; it is kept on this computer only and never sent to others in a session. Once you are known, the Match list starts with a **You** row: **Follow you**, **Only you**, and quick questions, each one click to the map with a filter and one sentence: *Where do I die most?*, *Where do I get my kills?*, *Where do I spend my time?*, *Where am I narrowly missed?* (with near misses in the data) and *What stands out for me?*. They run the same steps as [Ask](assistant.md), so Ask lists them and takes them back; with too little in the data a question says so. The same questions stand first on **Filter** while no filter is on, on Heatmap too |
| Walls in the way | **Opacity** of the level | A button behind **More** in the **Cut** bar: solid, glass, lines only |
| What the labels say (Match) | The **Labels** panel with every value and the units | **Display › Labels**: the switch (the same as **Names** over the view), ticks for Name, Vehicle (with people: **Stance**, crouched, lying or in the air; standing says nothing), Health and a speed, and the size; **More values…** opens every value in a window, by kind of unit with its priority. Keeping labels apart and messages as subtitles are folded under **More**. Units of measure are set once in **Settings › General** |
| Abilities (hero games; Rainbow Six: **Gadgets**) | The **Abilities** switch in the team viewer, the heat block in the Filter panel | **Abilities** in the row over the view, in the place of **Explosions** (Rainbow Six keeps **Gadgets** there, for what is thrown and what the operators set). The small arrow beside it has five ticks: **Names**, **Target line**, **Ring**, **Effects**, **Status signs**; **Effects** also has its own switch next to it; one the recording cannot fill is grey and says so. **Display › Abilities** has the same, a sentence on each, and **Heat map of abilities**, which opens **+ Filter › Ability** (who, which ability, what it hit, where it was used or landed) with the match shown as heat; its chip's **×** goes back. The event jump has **Abilities** as one of its kinds |
| Lines, ranges and the tactical look (Match) | A long list of switches, each with its own "for whom" | **Display › Tactical display**: ticks for Speed arrows, Path ahead, Lines between fighters and Line of sight (with aircraft also Nose and lift lines, Locks, Radar cones and Links; grey where the recording has none) and one **For** (Selected units, All units, Aircraft). **Style and figures**: **Natural** or **Tactical (T)**, with Tactical its colour and six ticks, then the figures (game models or simple, size, far away, buildings and roofs); they are in this one part only, no longer under Team viewer too. **Engagement ranges**: For, and ticks for Weapon ranges, Sensors and View cone. **Shots and hits** (with vehicles): Shots (the same switch as over the view), Hit marks on the part hit, and **Show hits that** killed, were critical, did damage, did nothing (a hit whose outcome the recording does not say is always shown); how long marks stay, their size, floating markers, fires and aim lines are folded. **Objectives** are on the Display page too: the switch, the kinds and Labels as ticks; the level's layout, spawns and the mode are folded. The Players page lists each zone and site with its state now (held, neutral, being captured with its share, played now); a click flies there. **People and stances** has ticks for how the weapon is held, what became of people and their side, where the recording says so ([Stances](stances.md#weapon-held-state-and-side)). Everything else of a part is folded under its **More settings (n)**, which stays open until closed |
| What one unit reads right now | The card's values, always open | The card of the clicked unit has **Right now**, folded; its header says the two main values (a person's stance while not standing, speed, heading; an aircraft's altitude and speed). Open, it shows every chosen value, and **Choose values…** picks them |
| Where a person was hit | A list of the parts | The damage window (**Damage** on the card) shows a small figure beside **By part hit**: head, chest, arms and legs in the colour of the damage they took, grey where nothing struck; the tip of each part says how many hits |
| Your games | A small link on the start screen | A button **Your games** in the top bar, in every workspace; a second click leads back. The classic layout has it under the name at the top of the side panel |
| A folded part's value | Opening it | Its header says it: **On**, **Off**, or how many lines are on |
| A setting on the Display page | Looking through the panels | **Find a setting** on top of every Display page: the lines of that page that have the words, folded ones and those under **More settings** too, each with the part it is in; a click opens the part. Nothing fits: the search of the whole program, `Ctrl+K` |
| A picture of the view | | **Picture** at the foot of the rail, or `Ctrl+C`: the view with its sentence and scale, in the clipboard or as a file |
| Laps | The lap list | A row under the top bar in Race: the lap watched with its arrows, the lap it is set against with the time between them, swap, **Best**, **Lap before**, and **other drivers…** with every other car's fastest lap where more than one car is loaded |
| `Space` | Flies up | Tapped it plays and pauses, held it flies up |
| Notices (an update is ready) | Side panel | One line over the view |

`F4` leaves only the view in either layout; `F4` again or `Esc` brings the bars back.

The new layout is being built step by step; what has not moved yet looks as it does in the classic one.

## What is still loading

While anything of the picture is still on its way, one line at the bottom left of the 3D view says what and how much: for example "Loading: map 62 MB of 140 MB, figures 12 of 20, textures 310 (size not known yet)". It counts what is really known: bytes where the size of a file is known, a count of things otherwise, and "working" where neither is. Click it for one row per part, each with its bar and what the picture looks like until it is there ("people stand as simple figures", "walls are plain grey").

The parts are the recording's rows, the map and its surfaces, the terrain round it, what is on its way to the graphics card, figures with their weapons and animations, figure textures, the heat from tiles, hits of many matches, influences, salvos, an overlay of many matches, the World map's pieces, and what a session host shares.

The line has four looks:

- **Loading**: parts of the picture are not there yet.
- **Only finer detail**: everything is there, closer shapes or sharper textures are still coming. Quieter, and never a fault.
- **Loaded, but**: something failed or is not on this computer, for example "8 weapons have no model on this PC". It stays until the data goes.
- **Everything loaded**: for two seconds, then the line is gone.

A part that takes less than half a second never shows. The line reads its numbers a few times a second, never each frame; it is the same in both layouts, in the app, in the browser and for session guests.

## The way back

The same in both layouts and everywhere: a window, a panel or a pop-up has an **X** at its top right, and `Esc` goes one step back - what was opened last closes first, whatever has the focus. In a text box `Esc` leaves the box and the next one closes the window around it; a marking or drawing tool in hand is put down before a window beside the view closes. A note, a chart or feedback that is not saved yet is not thrown away without asking. 

A page that covers the view instead - the Library, and in the new layout the settings and **Your games** too - has no X but a button that says where it leads: **Back to** the match, the map or the laps that wait, with the time or the filters under it. In the new layout it is always the first thing at the top left, the tabs above stay on show, and a click on the lit tab leads back as well; the classic Library has it first in its header. `Esc` does the same. Everything is as it was left: camera, time, selection. A match that was playing waits while the page is open and plays on at return; in a shared session the clock keeps running for everyone.

## Task groups

On every workspace the panels are grouped by what you are doing. Heatmap and Match:

| Group | Panels |
|---|---|
| **Load** | Source (what is loaded, **Open files…**, **Open folder…**, **Open session…**), Map and background, matches and series (Match). Under **More**: Many matches at once, and the developer tools when they are on |
| **Explore** | The heat or the figures, lines, teams, entities, filters, slice, the match's units, objectives and scoreboards |
| **Compare** | Difference split, volumes, insights, mass analysis, the ruler |
| **Present** | Saved views, camera path and video, Camera & scene. Under **More**: Performance |

The other workspaces:

| Workspace | Groups |
|---|---|
| **Race analysis** | **Load**: Laps, Map and background · **Analyse**: Course statistics, Where to improve, Corner by corner, Car control, Cars compared · **Present**: View, Camera & scene |
| **Tactics** | **Draw**: Tools (with the options of the tool in hand under them), the selection, Figures, Layers · **Plan**: Tasks, Timing, Compare with match data · **Load**: File (save, open, import a mission, clear), Map and background, the level's layouts (Objectives) · **Present**: Camera & scene. The game, the plan's name and the side stay above the task bar |
| **Vehicles** | **Load**: Source · **Explore**: Vehicle heatmap, hit areas, Look, Filter · **Analyse**: the tallies (penetration, hit areas, sides, body parts, modules) · **Present**: Camera & scene |

**All** shows every group, each under its name. A group only hides the others' panels; nothing is reset, and a filter or setting in a hidden panel keeps working. The task picked is kept per workspace.

Panels used now and then sit under **More** at the end of their group (and in **Heat shape**'s neighbours: *Distance culling*). **More** opens by itself while a panel inside it is open.

The viewer remembers, in this browser: which sections are open, the group picked on each workspace, which **More** folds are open, and whether the side panel is hidden. A panel that has something to show (a loaded file's mapping, a volume just drawn) opens by itself whatever was remembered.

## Command palette

`Ctrl+K`, or **Search…** at the top of the side panel. Type a few letters of what you want:

- an action (*Play / pause*, *Next event*, *Frame the action*, *Frame everything*, *Save the current view*, *Copy the camera position*, *Theme: Light*, *Keyboard shortcuts*);
- anything that opens something: files, a folder, a map, a session, the Library, the Extractors, and the last files again;
- a workspace or task group (*Go to Match*, *Show the Compare panels*);
- a view mode (*Heat*, *Difference*, *Team heat*, *Lines*, *Figure overlay*);
- a camera view (*Camera: Top*, *Camera: Iso NE*, *Perspective*, *Parallel*);
- a panel (*Volumes*, *Camera path & render*);
- a setting in any panel, also in a closed one or on another workspace (*Sprite radius*, *Saturation point*, *Follow the view*);
- a saved view, by its name or its note;
- something in the loaded data: a value to filter by (*bow*), a match, a finding, a map on this computer. It runs as a [command](commands.md), and the line that says what it did has an **Undo**;
- with the AI switched on, whatever you typed as a question (*Ask: ...*, see [Ask](assistant.md)).

`↑` `↓` move, `Enter` runs, `Esc` closes. Each line shows the group and the key, when there is one. A setting is *revealed*: the viewer goes to its workspace (and to the view mode that shows it), shows the side panel and the group, opens the sections around it, scrolls to it, highlights it and puts the keyboard focus on it - so the next arrow key or typed number changes it. With nothing typed, the last commands run come first.

Words are matched at their start first, anywhere in the label next, then in the panel's name. Accents do not matter (*echelle* finds *Échelle*).

The settings of panels that are not on the screen come from an index of the whole side panel that is read from the source code itself ([`tools/commandIndex.ts`](https://github.com/Holdi601/3DHeat/blob/main/tools/commandIndex.ts)) whenever the viewer is built or served, so a new panel or control is in the palette without a separate step. Labels kept in a table (the camera presets, the volume tools, the label fields of the figure replay) and labels made from a list of words count too; whatever is on the screen when the palette opens is read from the page as well.

## Key sheet

`F1` or `?` (not while typing in a box) opens the keyboard overview: a keyboard in your own layout with the keys that work on this tab coloured by what they belong to, what a key does when you point at it or press it, the `Shift`, `Ctrl` and `Alt` layers, and a searchable list of every key grouped by where it works. The same list, with links to what each key does: [Keyboard and mouse reference](keyboard-reference.md).

## Quick bar

Over the top of the view:

| Button | Does | Key |
|---|---|---|
| Play / pause | The timeline, the race or the plan, by workspace | `K` |
| Frame | Frames the action, the dense part of the data ([Camera](camera.md#framing)) | `F` (`Shift+F` frames everything) |
| Look straight down | The top view, framed, in a parallel projection. The button stays lit while the parallel view is on, and a second press goes back to 3D. A **Parallel view** badge at the bottom right of the view says the same, with a **Back to 3D** button | |
| Bookmark | Saves the current view under the next free name ([Saved views](saved-views.md)) | |
| Ruler | Takes the [Measure](measure.md) tool in hand, the same one the tool strip has, and puts it down again; lit while it is in hand | `U` |
| Side panel | Hides or shows it | `Ctrl+B` |
| Search | The command palette | `Ctrl+K` |
| Keyboard | The keyboard overview | `F1`, `?` |

While a unit is followed, the bar shows its name and **Stop following** (`Esc`).

## Help

`Shift+F1` or **?** turns on the help mode: what the colours mean, and *Under the pointer* - the label or figure over the view, or the control in the side panel, the bars or the settings, named with what its tooltip or hint says. `Shift+F1` works with the focus in any control. See [Settings, units and keys](settings.md#help-mode).

## Look and accessibility

- **Theme**: dark by default; **Light** and **System** in the settings. The 3D view and everything drawn over it stay dark. Team colours are the team palette's (*Auto*, *Soft*, *Strong*, *Strong alt*) in every theme.
- **Animations**: **Auto** turns transitions, glows and blur off while the view runs under 30 fps and back on when it recovers; the system's *reduce motion* setting always wins.
- Every control is reachable with `Tab`, shows a ring in the accent colour when it has the keyboard focus, and section headers open and close with `Enter` or `Space`. Text meets WCAG AA contrast in both themes.

Colours, spaces, radii, type sizes, shadows and durations are design tokens on the page root ([`app.css`](https://github.com/Holdi601/3DHeat/blob/main/src/app.css)); the light theme redefines the colours only.

## Developer tools

Off by default, and not needed to analyse anything: they are for checking performance and debugging the viewer. **Developer tools** in the settings (the gear) turns them on and keeps the choice in this browser; `?dev` in the address turns them on for one page. With them on:

- **Developer tools → Test data (performance check)** under **More** in the Heatmap's **Load** group: made-up data of any size ([Test data](synthetic-generator.md));
- the full [stats overlay](performance-and-stats.md#the-stats-overlay) at the top right of the view (without them only the amber **Not resident** line shows there, when rows did not fit on the graphics card);
- **Sprites / frame** and **Progressive refinement** in the Performance panel, **Sprite pixel clamps** beside Heat shape, and the heap and per-column bytes in **Memory in use**.

The command palette offers *Show developer tools* and *Hide developer tools*, and lists their panels only while they are on.
