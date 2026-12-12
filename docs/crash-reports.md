---
title: Problem reports
nav_order: 17
---

# Problem reports

When something goes wrong (a crash, an error, a freeze, a lost graphics device, a dropped session), 3DHeat writes a short report and sends it to its developers by itself, so the problem gets fixed without you having to describe it. Reports are **on by default**; the first start says so in one line.

## Switching them off

The gear (Settings) › **Send crash and error reports automatically**. Off, reports are still written, but they stay on your computer. **Show reports** lists them, each shown exactly as it would be sent, with **Send now** and (in the app) **Open the folder**.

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

Before anything leaves your computer, and again on the way, these are taken out: the names of your data, files, levels, maps, units, players and teams, file paths, web addresses and their queries, session links, IP addresses, e-mail addresses, keys and tokens. Data rows are never in a report.

## What is reported

- errors in the viewer's code, and errors it shows you (a file it cannot read, a failed load or conversion);
- the graphics device lost, or a shader or pipeline that fails;
- the view freezing: the app checks its window every 3 s; a window stuck for 15 s is reported, and one stuck for 45 s is loaded again;
- the app's page crashing or running out of memory (the app loads it again, with your workspace), the app closing unexpectedly, and its native code failing (a panic);
- a session dropping or reconnecting, a member refused, and the session's own warnings.

The same problem is sent once a day at most, and a page load sends at most 25. Without a connection reports wait and are tried again later.

## Where they are kept

- **The app:** `crash-reports` in its data folder (`%LOCALAPPDATA%\3DHeat` on Windows, `~/.local/share/3dheat` on Linux), one JSON file a report, the last 60.
- **A browser:** its local storage (`heat3d.crash.reports`), the last 20.

## Your workspace after a crash or reload

3DHeat keeps your workspace while you work: the tab, the mode, the camera, the settings, the tactics board and which files were loaded. After a crash, a reload or the app loading its page again, it is put back by itself. The data is read again from your files, never kept as a second copy:

- **in the app**, the files you opened are opened again;
- **in a browser**, files from your data folder are read again; files you picked by hand need picking again (a browser may not open them on its own).

A restore that crashes the page is not tried a second time. In a session the host's workspace comes back; members follow the host.
