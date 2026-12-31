---
title: Keyboard and mouse reference
parent: Camera and controls
nav_order: 2
---

# Keyboard and mouse reference

Every key and mouse action in one place. No two of them share a key or a mouse action in one place: a test checks the shortcut table for it in the 3D view and in the map views (top and isometric), with the camera's held keys counted under `Shift` and `Alt` too. Press `F1` (or `?`) in the viewer for the **keyboard overview**: a keyboard drawn in your own layout (QWERTY, QWERTZ, AZERTY), with the keys that do something on the current tab coloured by what they belong to. Point at a key, click it or press it to see what it does; the **Shift**, **Ctrl** and **Alt** buttons (or holding those keys) show the keys used with them. Below the keyboard is a list you can search ("spot", "play", "follow"); **Also keys for other tabs** shows all of them, and ▶ does the action right away. The quick bar's keyboard button opens it too.

Click the view first so it has the keyboard. That click only gives it the focus, it opens no pick card. Letter, digit and punctuation keys act only while the view (or a button over it) has the focus, so a sentence typed with the focus in the wrong place sets nothing off. No key acts while a text box, a drop-down, an editor, the command palette or a dialog has the focus. One table in the code holds every key and every key handler asks it: [`shortcuts.ts`](https://github.com/Holdi601/3DHeat/blob/main/src/ui/shell/shortcuts.ts). Keys are matched by where they are on the keyboard: on a German keyboard the down key `Z` is the one printed `Y`, as the overview shows.

Quick finder:

| I want to ... | Press |
|---|---|
| see every key | `F1` or `?` |
| fly | `W A S D`, drag to look |
| see the action / everything | `F` / `Shift+F` |
| start over: 3D view, everything in sight | `R` |
| look down from above / isometric | `O` / `I` |
| play or pause | `K` |
| play backwards / forwards | `J` / `L` (again to pause) |
| step a second / ten seconds | `,` `.` / `Alt+,` `Alt+.` |
| play slower / faster | `Shift+,` / `Shift+.` |
| which heat | `1` `2` `3` `4` |
| show the heat as Spots, Paint, Cloud, Bars | `5` `6` `7` `8` |
| smaller / bigger spots | `[` / `]` (`Shift`: big steps) |
| top of the colour scale lower / higher | `-` / `=` |
| minimum heat lower / higher | `;` / `'` |
| open a part of the side panel | `Shift+1` … `Shift+9` |
| draw (again: highlighter, circle, line, arrow) | `B` |
| put a pin with a note / erase a mark / measure | `Shift+B` / `X` / `U` |
| find any action or setting | `Ctrl+K` |
| help: what the colours mean | `Shift+F1` |

## Everywhere

From [`keys.ts`](https://github.com/Holdi601/3DHeat/blob/main/src/ui/shell/keys.ts). These work on every tab, ahead of the tab's own keys.

| Key | Effect |
|---|---|
| `F1`, `?` | Keyboard overview (`?` not while typing in a box; `F1` with the focus anywhere) |
| `Shift+F1` | Help mode: what the colours mean, and what the label, figure or control under the pointer is ([Settings, units and keys](settings.md#help-mode)) |
| `Ctrl+Z` | While [Ask](assistant.md) has the focus: take the assistant's last step back |
| `Ctrl+K`, `F2` | Command palette: search every action, workspace, mode, camera view, panel and setting by name ([Interface guide](ui-guide.md#command-palette)). Works with the focus in a box too. |
| `Ctrl+B` | Hide or show the side panel (the new layout: the page beside the view; its strip of buttons stays) |
| `F4` | Only the view: every bar goes away. `F4` again or `Esc` brings them back |
| `Ctrl+,` | Settings |
| `Ctrl+O` | Open or close the [Library](library.md) |
| `Ctrl+Shift+O` | Open files |
| `Ctrl+Shift+1` … `Ctrl+Shift+6` | Heatmap, Race analysis, Match, Tactics, Vehicles, World map |
| `Esc` | One step back: closes what was opened last - a dialog, a menu, the settings, a window or card over the view - before anything else `Esc` does. In a text box it leaves the box first; a marking or drawing tool in hand is put down before a window beside the view closes |

## Camera

From [`camera.ts`](https://github.com/Holdi601/3DHeat/blob/main/src/render/camera.ts).

| Input | Effect |
|---|---|
| `W` / `↑` | Forward along the view direction |
| `S` / `↓` | Back |
| `A` / `←` | Strafe left |
| `D` / `→` | Strafe right |
| `Space` / `E` | Up. In the new layout a tap of `Space` plays and pauses, held it flies up |
| `Q` | Down. The View panel's **Fly down with** can add `Z` or left `Ctrl`; neither is on by default, as `Ctrl+W` closes the browser tab ([below](#ctrl-w)) |
| `Shift` (either) | Hold: 6× speed |
| left `Alt` | Hold: 15% speed |
| Left or right drag on the view | Look (pointer locked while the button is held) |
| Wheel (perspective) | Zoom toward the pointer, a fifth closer per notch (at most 4 notches per wheel event). It only zooms: the fly speed stays as it is |
| `Ctrl` + wheel (perspective) | Fly speed ×1.5 per notch, and nothing else; the new speed shows a moment on screen. The View panel's **Mouse wheel** setting swaps the wheel and `Ctrl`+wheel. `Shift` and `Alt` (fly fast, fly slow) never change what the wheel does |
| Wheel (parallel) | Zoom about the pointer, a quarter per notch. A **Parallel view** badge over the view says the projection is on, and its **Back to 3D** button turns it off |
| `W` `A` `S` `D` (parallel) | Move the map: up, left, down, right, at the same pace on screen at any zoom. A camera-view button (the side panel's **Top**, the board's **Top view**) hands the keys to the view, so they work right away; the line under the view says so |
| `Space` `E` / `Q` (parallel) | Move up and down; nothing behind the camera is cut away |
| Left or middle drag (parallel) | Move the map: the ground under the pointer stays under it. No pointer lock, and the tilt never changes, so an isometric view stays isometric |
| Right drag (parallel) | Turn the view about what is under the middle of the picture, keeping the tilt |
| Sideways scroll (parallel) | Move the map left and right (a trackpad's two fingers, a tilting wheel) |
| `Ctrl` + wheel (parallel) | Cut away the front of the scene to see behind walls, roofs and hills ([The cut](camera.md#the-cut)). A trackpad pinch zooms, though it also says `Ctrl` |
| Double-click | Perspective: turn to look at that spot. Parallel: slide it to the middle |
| Touch | One finger: look (perspective) or move the map (parallel). Two fingers: pinch to zoom; in a parallel view also move to pan and twist to turn |
| Right-click | Opens no context menu over the view |
| `Ctrl` + a letter | A command (`Ctrl+A`, `Ctrl+D`, `Ctrl+Z`), never also a flight: `Ctrl+A` does not fly left. Only with left `Ctrl` picked as the down key does `Ctrl` fly along |

## Camera views

On every 3D tab, from [`viewShortcuts.ts`](https://github.com/Holdi601/3DHeat/blob/main/src/ui/viewShortcuts.ts). `R`, `O` and `I` are the board's own keys in the Tactics tab.

| Key | Effect |
|---|---|
| `F` | Frame the action: the dense part of the data, not airfields and strays kilometres out ([Camera](camera.md#framing)). Not by a held key repeating |
| `Shift+F` | Frame everything: the full extent of the data |
| `R` | Start over: back to the 3D view with everything in sight |
| `O` | Top view: straight down, as a map ([Preset views](camera.md#preset-views)) |
| `I` | Isometric view; each press turns it a quarter (NE, SE, SW, NW) |
| `Shift+G` | Eye level: stand on the ground in the middle of the picture; again or `Esc` goes back up to where the camera was |
| `Shift+C` | Copy the camera's position, yaw and pitch ([camera readout](camera.md#camera-readout)) |
| `G` | Go to a typed point: opens the box under the camera readout |
| `T` | Tactical display look on or off ([Match replay](match-replay.md#display-style)) |
| `C` held, or middle mouse button held still | The quick wheel (below) |

## Drawing and marking

The same keys on every 3D tab - Heatmap (every heat mode and the figure overlay), Match, Race analysis, Tactics and Vehicles - in the 3D, top and isometric views, alone or in a session ([Marking tools](marking-tools.md)). On the Tactics tab the same keys pick the board's own Draw, Note, Erase and Measure.

| Key | Effect |
|---|---|
| `B` | Draw. Pressed again while drawing: the next shape - pen, highlighter, circle, line, arrow |
| `Shift+B` | Pin with a note (on the board: the Note tool) |
| `X` | Erase: click a mark to take it away |
| `U` | Measure (the ruler) |
| `Ctrl+Z` / `Ctrl+Y`, `Ctrl+Shift+Z` | Take the last mark back / put it back (with the marking bar open; on the board its own undo) |
| `Esc` | Drop a circle, line or arrow waiting for its second click; else put the tool down |

With a tool in hand only the plain left button draws. The camera keeps everything else: `W` `A` `S` `D` and the other flying keys, the right and middle buttons, the wheel and the gamepad; a left press with `Shift`, `Ctrl` or `Alt` held is the camera's (or the replay's Shift+click and Ctrl+click) too, never a mark.

One scheme for the number keys: they are the heat's (`1` … `4` which heat, `5` … `8` how it is shown) and never pick a tool. Until 2026-12-20 the board's tools were also on `1` … `9`, Draw also `7`, the match bookmark `B`, the session's pin `X` and pen `Shift+X`, and stop following `U`; the command palette finds each under its old key too ("was 7").

## Quick wheel

Hold the **middle mouse button** on the view without moving it (about a quarter of a second) and a ring of up to eight actions opens around the pointer: move onto one and let go to do it; let go in the middle to do nothing. A middle press that moves first stays a drag (the map view's pan), and a short middle click does nothing.

- **`C` held**: the same, with the ring around the pointer (or the middle of the view); let go of `C` over an action. **`C` tapped**: the ring stays open; the arrow keys or `Tab` move round it, `1` … `8` or `Enter` do an action, `Esc` closes, a click picks one.
- **Gamepad**: hold **X**, tilt either stick toward an action, let go of X; **B** closes. The sticks do not fly the camera while the ring is open.

The ring shows the actions of the open tab - play, framing, top view, heat modes and displays on the Heatmap tab; events, bookmarks and the 2D map on the Match tab; the board's tools, undo and redo on the Tactics tab - the ones you use most first. Every action you do from the ring or by its key counts, on this computer only; until there are counts the usual ones are shown. On the Match tab the ring keeps its places, clockwise from the top (and as keys `1` … `8`): **Reset view**, **Next camera**, **Next event** (right), **Go to a point**, **Note here** (bottom), **Small map**, **Previous event** (left), **To the start**; a place whose action cannot run now holds the most used of the rest. It runs the same action as the key, from the one shortcut table ([`radial.ts`](https://github.com/Holdi601/3DHeat/blob/main/src/ui/shell/radial.ts)).

## Time and view

On the Heatmap and Match tabs.

| Key | Effect |
|---|---|
| `K` | Play / pause the [timeline](timeline.md) |
| `J` / `L` | Play backwards / forwards; the same key again pauses |
| `,` / `.` | A second back / on, paused; held, it keeps stepping |
| `Alt+,` / `Alt+.` | Ten seconds back / on |
| `Shift+,` / `Shift+.` | Play slower / faster, through the speed menu's steps |
| `Home` / `End` | Jump to the start / the end |
| `Page Down` / `Page Up` | Next / previous event in data that has events (kills, hits, objectives). In the figure replay the camera goes there too, unless it follows a unit; in the heat views the time moves and the camera stays. In the heat views they need the focus on the view, so that they still scroll the side panel |
| `Esc` | Close the pick card; then stop looking at the second unit; then stop following a unit |
| `N` | A [data note](notes-and-analyses.md) on what is in sight: the pick card's heat spot or row, else the selected unit, else the place in the middle of the view |
| `Y` | Save this view |
| `Alt+1` … `Alt+3` | Go to the first three saved views |
| `Shift+N` | The [notes panel](notes-and-analyses.md#the-notes-panel) |
| `Shift+1` … `Shift+9` | Open that part of the side panel, counted from the top as it is shown (also on the Race analysis and Vehicles tabs); the keyboard overview lists them by name. In the new layout `Shift+1` … `Shift+5` open the pages beside the view, and the open page's key closes it |

## Heat

On the Heatmap and Match tabs. A value key says the new value over the view; held, the value keeps changing smoothly, and `Shift` makes the steps five times bigger.

| Key | Effect |
|---|---|
| `1` `2` `3` `4` | [Heat](heat.md), [Difference](difference.md), [Team heat](team-heat.md), [Lines](line-heat.md). A key for a mode the mode bar shows as unavailable does nothing |
| `5` `6` `7` `8` | Show the heat as Spots, Paint, Cloud, Bars ([Paint and cloud](surface-and-volume-heat.md)) |
| `[` / `]` | Spot size (the sprite radius) smaller / bigger |
| `-` / `=` | Top of the colour scale (the saturation point) lower / higher: lower makes more of the picture look hot. Setting it by key locks the scale |
| `;` / `'` | Minimum heat lower / higher: raised, single spots show up |
| `Alt+[` / `Alt+]` | Far cut-off closer / further ([Depth and culling](depth-and-culling.md#keyboard)) |
| `\` | Far cut-off off / back on where it was |

The **Figure overlay** mode has no number key; pick it in the mode bar or open the Match tab.

## Playing together

In a [multiplayer session](multiplayer.md), on the Heatmap, Match and Race analysis tabs.

| Key | Effect |
|---|---|
| `P` | Ask everyone to look where you look |
| `Shift+P` | Everyone follows your camera (as an admin), else ask to be followed |
| `Alt+U` | Stop following someone (was `U`, which measures now) |
| `Esc` | While following someone's camera: take your camera back (before what `Esc` does in the view; any camera input does the same) |
| `Shift+U` | Let everyone who follows you go |

Marks drawn in a session reach everyone: the [marking tools](#drawing-and-marking) (`B`, `Shift+B`, `X`, `U`) are the same with or without one.

## Volumes

While a volume is drawn or selected ([Volumes](volumes.md)).

| Key | Effect |
|---|---|
| `Enter` | Finish the shape being drawn |
| `Backspace` | Take the last corner back; with a volume selected, remove it |
| `Esc` | Stop drawing, or deselect |
| `Ctrl+Z` / `Ctrl+Y`, `Ctrl+Shift+Z` | Undo / redo |
| `Delete` | Remove the selected volume |
| `Ctrl+D` | Copy the selected volume |

## Match replay

In the Figure overlay mode, which the Match tab uses ([Match replay](match-replay.md)). They work when a unit is followed or not, except where noted:

| Key | Effect |
|---|---|
| `Shift+M` | Add a bookmark: the moment and the camera (was `B`, which draws now) |
| `M` | 2D map: corner, whole view, off |
| `V` / `Shift+V` | Next / previous camera view of the followed unit |
| `H` | Head-up display in the cockpit and padlock views |
| `Shift+H` | [Aim and shells](aim-and-shells.md) in the view on and off |
| `Page Down` / `Page Up` | Next / previous event of the kinds the event list shows |
| `0` / `9`, or `Shift+Page Down` / `Shift+Page Up` | Next / previous round of a match with rounds ([Rounds](match-replay.md#rounds)) |
| `Shift+Home` | Play this round once more from its start |
| `Esc` | Stop looking at the target first, then stop following |
| `Ctrl`+click or `Alt`+click a unit (in the view or in the unit list) | Look at it from the followed unit (the two-unit view); click it again to drop it |
| `Shift`+click two units | Measure between them: bearing, range, height difference |

Time keys (`K`, `J`, `L`, `,`, `.`) work here as above, and the [marking keys](#drawing-and-marking). `V` needs a followed unit. `M` is the 2D map here, and "move" in the Tactics tab.

## The cut (new layout)

From [`cutKeys.ts`](https://github.com/Holdi601/3DHeat/blob/main/src/ui/docks/cutKeys.ts). In the [new layout](ui-guide.md#two-layouts) on the Heatmap, Match and Tactics tabs: cutting the map and the data to a floor, with the bar at the left edge of the view. The key is the one left of `1`, whatever it prints (`^` on a German keyboard, `²` on a French one); the bar shows yours.

| Key | Effect |
|---|---|
| `` ` `` tapped | Everything, and back to the last cut. With no cut yet: to the floor of the player selected or followed, or of the spot clicked, else the roof comes off |
| `` ` `` held + wheel | A floor up or down; without floors the band moves by its own thickness |
| `` ` `` held + `Shift` + wheel | Thicker or thinner |
| `Alt+Page Up` / `Alt+Page Down` | A floor up / down |
| `` Shift+` `` | Cut to the player selected or the spot clicked |
| `` Ctrl+` `` | The cut follows the floor of the player the camera follows, or stops |
| `\` | Side cut on / off: the front of the map away, facing you |
| `Ctrl+C` | Copy the view as a picture, in the new layout and with no text marked |
| `Alt+[` / `Alt+]` | Pull the side cut nearer / push it further, while there is one |

## Following a unit

While the camera follows a unit, the wheel and the flying keys steer around the unit instead of flying free ([Camera](camera.md#while-following-a-unit)):

| Input | Effect |
|---|---|
| Wheel, `W` / `S` | Closer / further (higher / lower in the satellite view), instead of zooming at the pointer. Not in the cockpit and padlock views. |
| `Shift` + wheel | [See through walls](match-replay.md): a bigger or smaller circle about the unit, down to off; on the Race tab too, with the camera on a car. Not in the cockpit and padlock views. |
| `A` / `D`, `Q` / `E` | Orbit around the unit (chase and orbit views) |
| Drag | Look around the unit; in the cockpit, look around inside |
| `V` / `Shift+V` | Next / previous camera view |
| `V` / `Shift+V` in the new layout | Start or stop following / the next camera on the player |
| `Shift+[` / `Shift+]` in the new layout | Follow the player before / the next player of the list |
| `H` | Head-up display (cockpit and padlock views) |
| `Shift+L` in the new layout | Names on the map on and off |
| `Shift+T` in the new layout | Trails: short, long, off |
| `Shift+X` in the new layout | Shots on and off |
| `Shift+R` in the new layout | Sight lines of people, or the weapon ranges of vehicles, on and off |
| `Shift+O` in the new layout | Objectives on and off |
| `Esc` | Stop looking at the second unit, then stop following |

## Tactics board

In the Tactics tab ([Tactics board](tactics-board.md)). `F`, `Shift+F`, `Shift+C`, `G` and `T` work as above, and so do `W` `A` `S` `D` (in the top view they move the map), also with something selected; `R`, `O`, `I` are the board's own. The number keys pick no tool (they did until 2026-12-20; each tool's tooltip still says its old digit).

| Key | Effect |
|---|---|
| `V` | Select tool |
| `P` | Place tool |
| `L` | Waypoints tool |
| `H` | Throw tool |
| `O` | Area tool |
| `N` or `Shift+B` | Note tool |
| `B` | Draw tool; again: its next shape (pen, highlighter, circle) |
| `X` | Erase tool |
| `U` | Measure tool |
| `Ctrl+Z` | Undo |
| `Ctrl+Y` or `Ctrl+Shift+Z` | Redo |
| `Ctrl+A` | Select everything in the shown step |
| `Enter` | Finish the route, arrow or ruler being drawn |
| Double click, right click (without dragging) | Finish it too: the double click puts the last waypoint down first |
| `Esc` | Cancel a drag; else finish what is being drawn (or drop it when it has only its start point); else stop a move; else deselect |
| `Backspace` while drawing | Take the last point back |
| `Delete` or `Backspace` | Remove the selection, after a confirmation |
| `R` | With something selected: the gizmo's next mode, move → turn → size → move. The inspector's buttons pick one directly |
| `,` / `.` | Turn the figure to place (or the selection) 15° left / right, the same way as the editing bar's turn buttons |
| `M` | With a figure selected: move it to the next click |
| `K` | Play or pause the plan |
| `I` | Task picker for the selected units ([Unit tasks](tactics-tasks.md)); `Enter` takes the first match |
| `Shift+I` | Legend of the task symbols |
| `Shift+1` … `Shift+9` | Give the selection a task: attack, defend, patrol, sweep, overwatch, suppress, recon, hold until, CAP / orbit |
| `Enter` / `Esc` while drawing a task's points | Finish them / keep what is drawn if it is enough, else drop the drawing |
| Shift+click | Add to or remove from the selection |
| Shift+drag | Draw a box round what to select (adds to the selection) |
| `Ctrl` while dragging a handle | Snap to the grid or the angle step |

No board key takes a key the camera flies with: the gizmo once had `W` / `E` / `R` (or `G` / `R` / `S`), which stopped `W`, `E` and `S` moving the view whenever something was selected. The tool letters are ones the camera does not fly with. Each tool button shows its letter, and its tooltip the digit it had before.

## Library

In the [Library](library.md) over the view (`Ctrl+O`).

| Key | Effect |
|---|---|
| Arrow keys | Move between the items; with `Shift`, select along the way |
| `0` … `5` | Stars |
| `P` / `X` / `U` | Mark as a pick / rejected / take the mark away |
| `G` / `L` / `M` | Grid / list / groups by map, mode and type |
| `I` | Details on or off |
| `Enter` | Open the selected items |
| `Esc` | Deselect, then close the Library |
| `Ctrl+A` / `Ctrl+F` | Select everything / search |

## Dashboards

In a [dashboard](dashboards.md) window: `Ctrl+Z` undo, `Ctrl+Y` or `Ctrl+Shift+Z` redo, `Delete` or `Backspace` remove the selected tile, `Ctrl+D` copy it (while editing), `Esc` go back or deselect.

## Click-to-pick

With **Click shows what is there** on and the ruler off ([Click-to-pick](camera.md#click-to-pick)):

| Input | Effect |
|---|---|
| Left-click (without dragging more than 4 px) | Show the data point, or else the spot on the level, under the pointer |

## Measure

With **Ruler active** ([Measure](measure.md)):

| Input | Effect |
|---|---|
| Left-click (without dragging more than 4 px) | Drop a point |
| Right-click | Remove the last point |

## Elsewhere

| Where | Input | Effect |
|---|---|---|
| Any slider's grip (the handle beside the number) | Drag up / down | Change the value continuously, faster the further you drag; hold `Shift` for fine control. Release to stop. |
| The speed display over the view | Drag up / down | Change the fly speed the same way. |
| Pose boxes | `Enter` | Apply the typed position or orientation. |
| Curve editor | Double-click / Alt-click / right-click | Add a point / remove a point ([Sprite shape](sprite-shape.md#the-curve-editor)). |

## Race analysis tab

In the Race analysis tab `K` plays and pauses the race replay, `Home` rewinds it, and the number keys do nothing. In the new layout `9` and `0` watch the lap before and the next lap, and `Page Up` / `Page Down` jump to the corner or mistake before and the next one, with the focus in the view. The camera views (`F`, `R`, `O`, `I`), `Shift+1` … `Shift+9` and the session keys work as above. See [Race analysis](race-analysis.md).

## World map tab

The World map (the whole earth in 3D, [docs](globe.md)) uses the same keys as the other tabs' map views, and the free camera's up and down. Click the map first, so it has the keyboard; it also takes the keyboard when the tab opens.

| Input | Effect |
|---|---|
| Drag, middle drag, `W` `A` `S` `D` or the arrows (held) | Move the map |
| Right drag, or `Shift`+drag | Turn and tilt the view |
| `Shift+W` / `Shift+S` (or `Shift+↑` / `Shift+↓`), held | Tilt towards the horizon / back to straight down |
| `Shift+A` / `Shift+D` (or `Shift+←` / `Shift+→`), held | Turn the view |
| `Space` or `E` / `Q` (held) | Up / down (zoom out / in) |
| Wheel, pinch, `=` / `-` | Zoom; the wheel toward the pointer |
| Double-click | Fly closer to that spot |
| `O` | Look straight down, north up (2D) |
| `I` | Tilt into the 3D view |
| `R` | North up, tilted as the look wants (3D with buildings or terrain, straight down on the flat map) |
| `F` / `Shift+F` | Fly to the recording or the heat / show the whole earth |
| `K` | Play or stop the recording shown on the map |
| `Esc` | Stop following; let go of the picked unit |

## Keys the viewer keeps from the browser

Some browser shortcuts would close or reload the page and lose a loaded session; the viewer keeps them for itself. The list is generated from the code: [Browser keys](ref-browser-keys.md).

## Gamepad

See [Gamepad and HOTAS](gamepad.md).

## Ctrl+W and other browser keys {#ctrl-w}

No shortcut of the viewer uses a key the browser or the system keeps for itself (`Ctrl+W`, `Ctrl+T`, `Ctrl+N`, `Ctrl+Tab`, `Ctrl+1` … `Ctrl+9`, `Alt+F4`, `F5`, `F11`, `F12`); a test checks the table. Flying down is `Q`, so `Ctrl+W` is never "forward and down" by default. If you pick left `Ctrl` as a down key in the View panel (**Fly down with**), `Ctrl+W` becomes "forward and down" to the hand and "close the tab" to the browser, which a web page cannot stop in a normal window. The viewer then does what a page can:

- In full screen (the **Full screen** button in the View panel's camera section) it locks these keys with the Keyboard Lock API, so they reach the viewer. Browser full screen with `F11` is not the same and does not lock them. An installed app window may lock them too, where the browser allows it.
- Outside full screen, the browser asks before it closes or reloads the tab while data or a level is loaded, or while the camera is being flown (and for three seconds after).

In the desktop app there is no tab to close; the same keys are kept from the app's web view.

Which keys the viewer keeps from the browser: [Browser keys](ref-browser-keys.md).
