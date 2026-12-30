---
title: Problem reports
nav_order: 17
---

# Problem reports

When something goes wrong (a crash, an error, a freeze, a lost graphics device, a dropped session), 3DHeat writes a short report and sends it to its developers by itself, so the problem gets fixed without you having to describe it. Reports are **on by default**; the first start says so in one line.

## Switching them off

The gear (Settings) › **Send crash and error reports automatically**. Off, reports are still written, but they stay on your computer. **Show reports** lists them, each shown exactly as it would be sent, with **Send now** and (in the app) **Open the folder**.

Test runs keep their reports and never send them: a browser driven by automation (`navigator.webdriver`) or without a window, the development server's page, and an app started with `HEAT3D_NO_REPORTS=1`, hidden, driven from outside or out of cargo's build folder. A test of the sending itself sets `__HEAT3D_SEND_REPORTS__` on the page or `HEAT3D_SEND_REPORTS=1` for the app.

In a session every member's own app reports its own problems; nothing goes through the host.

## What a report holds

Technical details only:

| Part | What it is |
|---|---|
| Kind and severity | crash, error, freeze, graphics, session, out of memory, loading; fatal, error or warning |
| Versions | 3DHeat's version and build, the operating system, the browser engine, the graphics card and drawing engine (WebGPU, WebGL2, native) |
| The error | its type, message and the code lines it came from |
| Where | the workspace and mode open, how long 3DHeat had run, how much memory it used |
| Last steps | the last clicks, named by the control's own id (`ctl:replay/play`), never by what is on the screen |
| Log | the last lines 3DHeat wrote for itself (errors and warnings); a long log goes along as a text file |

Before anything leaves your computer, and again on the way, these are taken out: the names of your data, files (also of one that did not load), levels, maps, units, players and teams, file paths, web addresses and their queries, session links, IP addresses, e-mail addresses, keys and tokens. Data rows are never in a report.

## What is reported

- errors in the viewer's code, and errors it shows you (a file it cannot read, a failed load or conversion);
- the graphics device lost, or a shader or pipeline that fails;
- the view freezing (with the functions that held it, where the browser tells: Chrome and Edge): the app checks its window every 3 s; a window stuck for 15 s is reported, and one stuck for 45 s is loaded again. In a browser a small background worker listens for the page's heartbeat (every second, only while the page is visible): a page that does not answer for 15 s is reported once it answers again, with a **Reload** button (your workspace comes back); a page that was closed or reloaded while stuck is reported by the next one, which says so;
- the app's page crashing or running out of memory (the app loads it again, with your workspace), the app closing unexpectedly (the next start reports it, with that run's version, how long it ran, when it was last alive, the memory the machine had left and its last log lines; shutting Windows down is no crash), and its native code failing (a panic);
- errors in the app's native code that are not panics: a part of the data, a level or a figure that did not build or upload, a GPU error, memory the graphics card refused, the session server or the app's own core not starting. The app writes these itself, already scrubbed, the same problem once a run and at most 25 a run, and sends them within a few minutes;
- a helper thread of the native view (filter columns, per-row data, the level, the ground's edges) failing: only that piece of work ends, what waited on it is told it failed (nothing stays "loading" for good), and the panic is reported once;
- the app's core not answering a request in time (the team colours of a load: after 15 s the data's own teams are drawn and it is reported);
- a session dropping (how the connection closed, how long it had held), what a member shares not matching the host's, a member refused (and what was asked), and the session's own warnings.

The same problem is sent once a day at most, and a page load (or an app run, for what the app writes itself) makes at most 25. Without a connection reports wait and are tried again later.

## Where they are kept

- **The app:** `crash-reports` in its data folder (`%LOCALAPPDATA%\3DHeat` on Windows, `~/.local/share/3dheat` on Linux), one JSON file a report, the last 60.
- **A browser:** its local storage (`heat3d.crash.reports`), the last 20.

## Your workspace after a crash or reload

3DHeat keeps your workspace while you work: the tab, the mode, the camera, the settings, the tactics board and which files were loaded. After a crash, a reload or the app loading its page again, it is put back by itself. The data is read again from your files, never kept as a second copy:

- **in the app**, the files you opened are opened again;
- **in a browser**, files from your data folder are read again. In Chrome and Edge, files and folders you picked or dropped are kept by reference (the browser's file handles, in its storage): after a reload they are read again by themselves where the browser still allows it, else the data panel shows **Open my files again**: one click, and the browser asks once whether 3DHeat may read them. Other browsers (Firefox, Safari) cannot keep them: the data panel says the files need picking again.

A restore that crashes the page is not tried a second time. In a session the host's workspace comes back; members follow the host.

When the start put your last work back, a note at the bottom of the view says so, with **Start empty** (one click: the data and the level are put away and the load step opens) and a link to the setting. The setting **When 3DHeat starts, put my last level, data and session back** (under the gear, on by default) switches it off: every start is then an empty one.

**Unload the data** and **Unload the level** (top of the Source panel; the level panel has its own **Unload the level**) put one of them away, and **New: other level and data** puts both away and opens the load step. All three are in the command palette too. **Unload the data** also gives back the hits loaded in the Vehicles tab. The map stays, and still takes memory: the panel says so until you unload the level too. What you put away is forgotten for the next start as well: it does not come back by itself. In a session the host's unload also clears the session's data, so members are no longer offered it; what members loaded stays theirs.
