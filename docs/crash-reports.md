---
title: Problem reports
nav_order: 17
---

# Problem reports

There are two kinds: the ones **you** write, and the ones 3DHeat writes by itself when something breaks.

## Tell us something

Press **Reports** (the speech bubble with the exclamation mark, top right beside the question mark, with the word **Report** beside it in a window 1600 px wide or more; in the classic layout beside **Your games**, in the Library's own window at the top). It is also in **Find anything**, in the note after a crash and on every message that something failed (**Tell us more**), and `?report` at the end of a browser address opens it.

1. Pick **Something is wrong**, **It crashed or froze** or **A wish**.
2. Write what happened, in any language.
3. Press **Send**.

You need no account and no e-mail address. Without a connection the report waits on your computer and is sent by itself later.

### What goes along

With **Send technical details along** ticked, a ZIP file goes with your words. The window lists everything in it with its size, and you can untick each line:

| Line | What it is |
|---|---|
| Versions | of 3DHeat, its extractors and converters |
| Your computer | processor threads, memory, graphics card, the system check |
| Logs | of the app with its session server, the extractors, the converters and the Watcher, the last 7 days (in a browser: the page's own messages) |
| Your last clicks | which button, never what is on the screen |
| Settings | switches, numbers and short words; a text, an address or a name is only "(set)" |
| What is open now | tab, mode, camera |
| How fast it drew | frame times and memory |
| About the loaded match | the file's kind and size, its columns and row counts, what it lacks. No rows, no names |
| The level | its name and sizes, never its shape |
| The reports 3DHeat wrote by itself | the last 20 |
| A picture of the view | not ticked. Look at it first: names in the view are in it |
| What Windows noted about a blue screen or a failed driver | not ticked, only in the app on Windows and only after one in the last 14 days: the time, the error code and, where Windows names it, the driver. Nothing else of the computer |
| What the crash left in memory | not ticked, only in the app and only after a crash of the page. Names cannot be taken out of it |
| The match file itself | not ticked. It holds the names of other players |

Folders, web and IP addresses, e-mail addresses, passwords, keys, your own and your computer's name and the names of your data, levels and players are taken out first. Maps and models of a game are never sent.

**Save ZIP** (under **More**, beside **Add a saved ZIP**) saves the same file on your computer and sends nothing. **Send** is the one main button.

### Large files

A report can hold up to 2 GB. It goes up in pieces of 50 MB in the background: you see how far it is, can **Pause** it, and after a lost connection or a restart only the missing pieces are sent. While you share a session the pieces wait, so the session stays smooth. A computer can send up to 4 GB a day; more goes on the next day by itself.

### The answers

**My reports** shows each report with its state (sent, seen, answered, fixed in version X), the answers and a field to reply. A number on the button tells you of new answers. 3DHeat looks for them when it starts, when you open the window and every half hour while an answer may still come. Only your computer can open your reports: a random key made on it is the proof, so another computer or browser does not see them.

What 3DHeat sent by itself is in the list too, and you can write a line to it: what you did is often just what is missing.

### Where it goes and how long it stays

Your report goes to the developer's **private** storage (a private GitHub repository, through a small relay that checks it is private before every upload). It is never public and nobody else can open it. The text, the answers and all files are deleted **30 days after the report is closed**. **Delete my report and files** asks "Delete this report?" and then deletes them at once, there and on your computer. The thread shows each time short ("Today 23:59", "30 Dec"). What stays is a number and what the error was, without anything of yours.

### When 3DHeat does not start

- After a crash the next start offers **Tell us more**.
- After two starts that never showed the window, the third asks whether to save a problem report.
- **3DHeat Problem Report** in the start menu saves the ZIP without opening 3DHeat (on Linux too; or `3dheat-app problem-report`). Then open 3DHeat here or in any browser, press **Reports**, **More**, **Add a saved ZIP**.

## Reports 3DHeat writes by itself

When something goes wrong (a crash, an error, a freeze, a lost graphics device, a dropped session), 3DHeat writes a short report and sends it to its developers by itself, so the problem gets fixed without you having to describe it. Reports are **on by default**; the first start says so in one line, in the row over the view (the classic layout: under the window), until you press **OK**.

## Switching them off

The gear (Settings) › **Send crash and error reports automatically**. Off, reports are still written, but they stay on your computer. **Show reports** opens **My reports**; **What 3DHeat sent by itself** there lists them, each shown exactly as it would be sent, with **Send now** and (in the app) **Open the folder**.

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
- **Your own reports:** `reports` in the app's data folder, with the ZIPs that still wait; in a browser its local storage and its database.
- **The logs:** `logs` in the app's data folder: `app-<day>.log` (at most 3 files of 10 MB a day) and `extractor-<name>.log`, kept 14 days, on your computer only.

## Your workspace after a crash or reload

3DHeat keeps your workspace while you work: the tab, the mode, the camera, the settings, the tactics board and which files were loaded. After a crash, a reload or the app loading its page again, it is put back by itself. The data is read again from your files, never kept as a second copy:

- **in the app**, the files you opened are opened again;
- **in a browser**, files from your data folder are read again. In Chrome and Edge, files and folders you picked or dropped are kept by reference (the browser's file handles, in its storage): after a reload they are read again by themselves where the browser still allows it, else the data panel shows **Open my files again**: one click, and the browser asks once whether 3DHeat may read them. Other browsers (Firefox, Safari) cannot keep them: the data panel says the files need picking again.

A restore that crashes the page is not tried a second time. In a session the host's workspace comes back; members follow the host.

When the start put your last work back, a note at the bottom of the view says so, with **Start empty** (one click: the data and the level are put away and the load step opens) and a link to the setting. The setting **When 3DHeat starts, put my last level, data and session back** (under the gear, on by default) switches it off: every start is then an empty one.

**Unload the data** and **Unload the level** (top of the Source panel; the level panel has its own **Unload the level**) put one of them away, and **New: other level and data** puts both away and opens the load step. All three are in the command palette too. **Unload the data** also gives back the hits loaded in the Vehicles tab. The map stays, and still takes memory: the panel says so until you unload the level too. What you put away is forgotten for the next start as well: it does not come back by itself. In a session the host's unload also clears the session's data, so members are no longer offered it; what members loaded stays theirs.
