---
title: Marking tools
parent: Camera and controls
nav_order: 3
---

# Marking tools

Draw on the replay to point things out: a circle round a ship, an arrow from a tank to where it should go, a line between two aircraft, a pin with a few words. The tools are the same on every tab - Heatmap (every heat mode and the figure overlay), Match, Race analysis, Tactics and Vehicles - in the 3D view, the top view and the isometric views, in the browser and in the desktop app, for every game, alone or in a [session](multiplayer.md).

## Start

Press `B`, or the pen button in the quick bar at the top of the view. The marking bar opens under the quick bar:

| Button | Key | What it does |
|---|---|---|
| Pin with a note | `Shift+B` | Click the ground or a unit, type a few words, **Set**. |
| Pen | `B` | Drag to draw freehand. |
| Highlighter | `B` again | Drag: a wide, see-through line. |
| Circle | `B` again | Click the middle, then the edge (or drag from the middle to the edge). |
| Line | `B` again | Click the start, then the end (or drag). |
| Arrow | `B` again | As a line, with a head at the end. |
| Measure | `U` | The ruler ([Measure](measure.md)): click points, right-click takes the last one back. |
| Erase | `X` | Click a mark to take it away. |
| Colour, width | | Six colours, three widths, for the next mark. |
| Undo / redo | `Ctrl+Z` / `Ctrl+Y` | Take your last mark back / put it back. |
| Clock | | Show each mark only from 20 seconds before to 20 seconds after the moment it was drawn. Off: marks show all the time. |
| Eye | | Show or hide all marks. |
| Bin | | Erase every mark you made (after asking). |
| × | `Esc` | Close the bar and put the tool down. |

`B` pressed while drawing steps to the next shape: pen, highlighter, circle, line, arrow, pen. `Esc` first drops a circle, line or arrow waiting for its second click, then puts the tool down. A line under the bar says how the tool in hand works.

On the **Tactics** tab the same keys pick the board's own Draw (`B`, again for highlighter and circle), Note (`Shift+B` or `N`), Erase (`X`) and Measure (`U`): what is drawn there belongs to the plan and its steps ([Tactics board](tactics-board.md)).

## The camera keeps working

With a tool in hand only the plain left button draws. Everything else still moves the camera: `W` `A` `S` `D` and the other flying keys, the right button (look or turn), the middle button (move the map in the top and isometric views), the wheel and the gamepad. A left drag with `Shift`, `Ctrl` or `Alt` held is the camera's too, so it never makes a mark. In the top and isometric views the left button draws instead of moving the map; move the map with the middle button or `W` `A` `S` `D`.

With no tool in hand a click on a unit picks it as always.

A pen or one finger on a touch screen marks as the plain left button does; two fingers move the map, and a second finger mid-mark drops the mark ([Tactics board](tactics-board.md#pen-and-finger)).

## On the ground or on a unit

Where a mark starts decides what it belongs to. While a tool is in hand, the unit under the pointer has a dashed ring round it and its name ("on ..."): a mark started there goes with that unit.

- **On the ground**: started on the ground, the level's surface or the water, the mark stays where it was drawn.
- **On a unit**: started on a unit's figure, the mark is kept in the unit's own frame - so far ahead, above and to the side of its middle - and moves and turns with the unit, with its heading, pitch and roll (an aircraft's bank, a ship's roll). That holds at every moment of the replay: playing, playing backwards, dragging the time slider and jumping to an event. A unit drawn bigger than true size from far away carries its marks at the same place on its figure.
- **A line or an arrow** keeps each end on what it was put on: from one unit to another it follows both, from a unit to the ground it stretches.
- **A circle** with its middle on a unit is a ring that goes with the unit. With its edge on the same unit it grows with the figure; with its edge off the unit it keeps its true radius (a range ring).
- **A pin** on a unit rides with it.
- **A unit that is gone** (sunk, shot down, left the data): its marks stay where it was last. Before the unit exists in the replay its marks show where they were drawn.

## Which match, which moment

Each mark remembers the match it was drawn in and the replay time. Marks of another match are kept and hidden, and come back with that match; marks drawn with all matches of a file shown also show with one of them, and the other way round. By default a mark shows all the time; the clock button shows each one only around its own moment. Without data (a level alone) every mark shows.

## Together

In a session the marks are shared: everyone sees everyone's marks, and a line shows on the others' screens while it is being drawn. A mark on a unit travels as the unit and the mark's place on it; each member places it on the unit as their own replay shows it, on the session's one clock, so it never jumps when a message arrives late. Draw-only members and up set and erase their own marks, elevated members and up anyone's ([Multiplayer](multiplayer.md)). The session panel's **Marks** has **Erase mine** and **Erase all**. Undo and redo take back only your own marks.

## Keys that moved

The marking keys are the same on every tab since 2026-12-20, and the number keys are the heat's (`1` … `4` which heat, `5` … `8` how it is shown) and never pick a tool. These keys moved; the command palette (`Ctrl+K`) still finds each by its old key ("was B"), and the board's tool tooltips say their old digit:

| Was | Now |
|---|---|
| Board tools `1` … `9` | Their letters: `V` `P` `L` `H` `O` `N` `B` `X` `U` |
| Match bookmark `B` | `Shift+M` |
| Session pin `X`, pen `Shift+X` | `Shift+B`, `B` (alone too, not only in a session) |
| Stop following someone `U` | `Alt+U` (or `Esc`) |

All keys: [Keyboard and mouse reference](keyboard-reference.md#drawing-and-marking).
