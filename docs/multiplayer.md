---
title: Multiplayer sessions
nav_order: 90
---

# Multiplayer sessions

Look at the same data together, each with your own camera, filters and modes; point the others at what you found; plan on one shared tactics board; set notes and draw on the scene. One person hosts, the others join from a browser.

A session has a **host**: the session server runs on the host's machine and decides everything - who is in, who may do what, the order of every change. Each member's viewer renders the data itself, on its own GPU; what travels is small: where each camera is, the changes to the shared layers, and requests.

## Host from the browser version: `3dheat serve`

**Without a terminal (Windows):** double-click `3dheat.exe` and answer **Yes** to "Host a 3DHeat session from this PC now?". The server starts, the host page opens in your browser, and a small window says where others join; its **Yes** opens the host page again, **No** stops the server. Anyone who opens the server's page on the same PC (it lost the host page, say) gets **Host this session** in the session panel instead of the join form: only a page on this PC, straight over loopback, with no proxy or tunnel in between, and never on a server started with `--expose-internet` (`--no-local-claim` turns it off).

In the session, **Invite people** (at the top of the panel) holds everything to let others in: a password for people without a link, an **invite link** to copy (for one person or more, valid for so many hours), the server's address on your network to copy, **Make session public** for people outside your network, and **End the session**.

The panel's head always has the way out: a member's **Leave** (the session goes on without them; it also stops a reconnect that is still trying), the host's **End session**. Ending asks first and names who is disconnected (*End the session? Anna and Ben will be disconnected.*); in the app it stops the app's own session (as **Stop hosting**), with a session server started on its own (`3dheat.exe`) it stops that server. Both are in the command palette too.

The session server is one program, `3dheat` (built in `native/` with `cargo build --release -p heat3d-server`; the desktop app's `3dheat-app serve` is the same). It also answers the native core's data API at `/v1` ([The native app](native-app.md)). It serves the viewer itself, so the others need nothing but a browser.

1. Build the viewer once: `npm run build` (makes `dist/`).
2. Start the server next to it:

   ```
   3dheat serve --web dist --password-env HEAT3D_SESSION_PASSWORD
   ```

   It prints the **host address** (with a token after `#host=`: keep it to yourself), a **join address** for every network this machine is on, and the certificate's fingerprint.
3. Open the host address in your browser. You are in, as the host.
4. Send the join address to the others. They open it, type their name and the session password, and wait in the **waiting room** until you let them in (the session panel lists them under *Waiting*).

| Option | Meaning |
|---|---|
| `--port N` | The port (7878). |
| `--bind ADDR` | The address to listen on: all of this machine's (`0.0.0.0`) by default. |
| `--password-env VAR` / `--password-file FILE` | The session password (at least 12 characters), from an environment variable or a file - never on the command line, where other programs can read it. |
| `--no-waiting-room` | Members with the password join at once. Without a password there is always a waiting room. |
| `--max-clients N` | Members at most. By default there is no fixed number: big teams join, bounded by the connection limit and each member's budgets. Set it to cap the session. |
| `--max-per-addr N`, `--max-members-per-addr N` | From one address: clients not let in yet (the waiting room) at most (3), and members once in by an invite link, the password or admitted (256, so a team behind one office or home address all get in). |
| `--max-waiting N` | Clients in the waiting room at most (64). The host, invite links and members coming back still get in. |
| `--max-connections N` | TCP connections at most, all clients together (4096; 256 from one address). |
| `--publish FILE` | Makes a file fetchable by the members, by its content hash; the first is announced as the session's data. |
| `--cert FILE --key FILE` | A real certificate (PEM), e.g. from Let's Encrypt, instead of the self-signed one. |
| `--plain-http` | No TLS, on this machine only (`127.0.0.1`), for trying it out. |
| `--allow-origin ORIGIN` | Also accept a viewer from this origin (a development server). |
| `--state-dir DIR` | Where the certificate and published files are kept. |
| `--no-sandbox` | Run the network gateway inside the server's own process instead of a locked-down process of its own (for debugging; not with `--expose-internet`). |
| `--expose-internet` | Expert mode: answer any address directly, see [Port forwarding](#port-forwarding-expert). |
| `--direct` | Make the session public through this machine's router once the server runs, see [Direct through your router](#direct-through-your-router). Giving the flag is your OK to it. |
| `--direct-cert KIND` | With `--direct`: the certificate guests see: `self-signed` (default), `ip` (Let's Encrypt for the public address), `domain` or `duckdns` (named in the local configuration). |
| `--direct-address IP` | With `--direct`: the public address guests use when the router does not say it (you forwarded the port by hand). No website is asked for it. |
| `--trusted-proxy ADDR` | A reverse proxy (an address or a network such as `10.0.0.0/8`; repeatable) whose `X-Forwarded-For` / `X-Real-IP` name the client. See [Who the client is](#who-the-client-is-trusted-proxies). |
| `--trust-cloudflared` | Believe `CF-Connecting-IP` from `cloudflared` on this machine (a tunnel you run yourself; the server's own tunnel does this by itself). |
| `--local-config FILE` | This machine's settings for going public and for sharing (default: `local.json` in the state folder). Never put it in a repository. |
| `--catalog DIR` | The catalogue folder whose items the host may share (default: the `HEAT3D_LEVELS` folder). |

**The certificate.** The server makes a self-signed certificate once and keeps it, so its fingerprint stays the same across restarts (invite links carry it): a VPN or a virtual adapter coming and going makes no new one; only a move to another network, or 30 days before it ends (it lasts 825 days), does. A browser warns about it the first time: compare the fingerprint the server printed with the one the browser shows (the padlock, *Certificate*), then accept it. TLS matters beyond privacy: browsers give WebGPU only to secure pages, so without it the members would fall back to WebGL2.

## Host from the desktop app

The desktop app embeds the same server and **hosts a session by itself**: about a second and a half after the window opens, the server starts inside the app on port 7878 (the next free port up to 7897 when another program has it - the panel says so in plain words), on the app's own core, and the app's window joins it as the host - no click, no terminal, no browser. When a 3DHeat session server already runs on this PC on port 7878 (`3dheat.exe` started first), the app starts no second session beside it: the window joins that one as its host (the host's place a page on this PC may take), through a bridge on loopback, so there is one session; the panel says *You are hosting* and why. Should that server be closed, the app hosts the session itself. The window always joins its own session over this PC's loopback, whatever the panel's server field holds: that field (under *Join someone else's session*) is only for joining another server. A join that does not get through is tried again twice, then the panel says why with **Try again**; a server that does not answer is given up on after 8 seconds per try, never waited on in silence. Working alone looks as before; the people button only says *Session ready – invite people*. Until you invite people the server listens on this PC only (loopback), so nobody else can reach it and Windows asks nothing. Open the session panel (the people button) and use **Invite people** at any time: making an invite link or setting a password (or **Let people on my network join**) opens the session to your network on the same port - only then may Windows ask once whether 3DHeat may use the network (choose *Allow*; the panel explains it beforehand). Even then nobody gets in without an invite link, the password, or you letting them in from the waiting room; the server never hands out the host's key (the loopback host claim is off for the app's session, the window is told its key directly). Going public (Direct via the router, below) opens the network the same way. Until then the panel lists no network address to copy, and the session server's log says *this PC only until you invite people* and lists the addresses as *Join, once you invite people*; once the session is open to the network the panel shows them and the log prints them as `Join:`. Should the server stop by itself, the app starts it again on the same port with the same host key, the window joins again and the panel says what happened. **Stop hosting** ends it (nobody reaches the session any more), **Start hosting** brings it back, and the setting **Host a session when the app starts** (on by default, kept in `hosting.json` in the app's config folder) turns the automatic start off. The Library's own window does not host. Invite people from the same panel (a password, an invite link, the network addresses to copy, the certificate's fingerprint to compare). The window talks to its own server over plain HTTP on loopback (it cannot accept the self-signed certificate, and nothing on loopback travels over a network); everyone else comes in over TLS as usual. The join addresses (and so the invite link) list the real network first: an adapter whose default route has a real router (not on-link, as a VPN client sets it), hardware Ethernet or Wi-Fi before a VPN, a virtual switch or a tunnel (vEthernet/Hyper-V, WSL, Docker, WireGuard, TAP, Tailscale, ZeroTier), IPv4 before IPv6, a home network's 192.168.x.x before other private ranges. The others are still listed below, for the rare guest who reaches the PC through them.

## Join from the desktop app

Type the server's address (or paste an invite link) in the app's session panel, with your name and the password, and press **Join**. The app's window is its own page, which a session server does not answer, so the app joins through a bridge on its own loopback that speaks for the window with the server's origin (`heat3d_session::bridge`). An internet invite link carries the host's certificate fingerprint (`&fp=…`): the bridge lets only that certificate through, so the app joins with **no warning and no question**, and the panel says *Checked: this is the host's computer*; any other machine answering at that address (a home address that changed hands, say) is refused. Without a fingerprint in what you pasted (a plain address), the bridge takes the server's certificate once and shows its fingerprint in the panel: it should match the one the host sees under **Invite people** (or the one `3dheat serve` printed). A different certificate on a later connection is refused.

## Joining

Open the join address (or press the people button at the top of the side panel and type the server's address), give your name and the session password, and press **Join**. With an **invite link** (`…#invite=…`) there is no password and no waiting room: the link carries a role.

The button at the top of the side panel shows the connection: green connected, amber connecting or waiting, red disconnected. A dropped connection comes back by itself, with the same place in the session, and catches up on what it missed. Edits made while it was away are sent when it is back. A member's tab that reloads (or crashes and is opened again) takes its place up again by itself for ten minutes, without the password or a new invite link.

**Your own view.** Every member has their own camera, mode, filters and selection. What the session shares is listed below; nothing else changes on your screen because someone else changed theirs.

**Your data.** Each member loads the same data in their own viewer. When the host has published it (**Share your data** in the panel, after ticking that they may share it), the panel offers **Load the host's data**: every file the host picked (all its matches, with the documents beside them) is fetched from the host's server by its content hash and checked against it before it is used, and the member's data panel loads them as the host's pick. Levels, the catalogue and packs travel the same way, by content hash, once the host shares them: see [Sharing assets](#sharing-assets).

## What is shared

| Layer | Who changes it |
|---|---|
| **Presence**: each member's camera (a frustum with their name, in their colour) and pointer, in the same workspace | Everyone, by moving |
| **The view** (for those who keep it in sync): the workspace, the mode, heat, difference and team settings, the figures, lines, filters, the slice, layers, the replay display (with the tactical display: on or off, its colour and parts; its quality and its camera director stay each member's own), the finding picked in Insights (its outline and marks), the caster's moment and its subtitles, the race, match, tactics and vehicle views, and playback | Everyone but viewers (a viewer's change stays on its own screen), without a question (a part you keep to yourself is asked about) |
| **Rulers**: a ruler someone holds up (the Measure panel's or the tactics board's), its line and its length, with their name | Everyone, viewers too (it changes nothing anyone has) |
| **Marks**: pins with a note and drawings - pen, highlighter, circle, line, arrow - on the ground or on a unit ([Marking tools](marking-tools.md); the same keys alone and together); with hundreds on screen the nearest 300 are drawn and the nearest 40 show their text, so a big team's marks never cost the frame rate. *Erase mine* takes your own off every screen, *Erase all* everyone's (elevated and up); a member who reconnects gets the erased state, never the old marks. A line drawn while the session plays keeps every move of the mouse, also when the frame is busy | Draw-only and up: their own; elevated and up: anyone's |
| **The tactics board**: figures, routes, tasks, layers, keyframes, notes, drawings. A figure someone drags glides on everyone's board while it moves (its places travel five times a second beside the board, each with the time it was taken, and the others' screens move it at that pace, however unevenly they arrive); the board itself gets only where it is let go | Elevated and up; draw-only: their own drawings and notes on it |
| **Data notes and analysis documents**, chart signs, BI dashboards, volumes, replay bookmarks, and any other layer that registers itself; each note, analysis, dashboard or chart is shared or private | As for marks: draw-only and up their own, elevated and up anyone's |
| **Follow me** for everyone (each member says yes or no) | Admin and host |

Shared layers are changed by small operations - add this, set that field, delete that - which the host numbers in the order they arrive and sends to everyone. Where two members change the same field at the same moment, the one the host received last is kept, for both. A change the host refuses (the role does not allow it, the member is muted) disappears from the member's screen again.

**The pointer.** Where your mouse points, the others see a point in the world: a ring lying on what the ray from your camera hits (the level's ground, a building, a unit's figure, else the floor of the action), a short stalk with your name, and a dashed line from your camera to it. A pointer left still fades out after a few seconds. Members' cameras and pointers arrive ten times a second at most; they are shown gliding between those frames (a moving camera carried on along its motion for a moment), so a camera following a vehicle moves as smoothly as its owner's. A member's camera at your own place (you follow them or the same unit, or look where they look) is not drawn - it would flicker in front of you and behind you; the line *Here with you* in the corner names them instead.

**Shared or private.** A note, a written analysis, a dashboard or a chart sign is shared by default: everyone in the session has it. **Keep to myself** beside it makes it private (only you have it; it leaves the others' screens), **Share** shares it again in one click. Several people can type in the same note or analysis at once: each edit travels as the place it was made and what it changed, and is laid onto the text as it is by then, so nobody's words are lost; the host keeps the server's copy up to date, so whoever joins later gets the merged text. The same goes for the names and titles people type: a dashboard's, page's or tile's name (and a text tile's words), a chart sign's title, and the tactics board's layer names, figure and area labels, task labels and go-code names. A few typed things are not merged and keep the last one typed: the tactics board's own title and its team names. Settings that are numbers or choices (a colour, a size) are not text and keep the last one set; the camera's field of view is each viewer's own.

**View sync.** *Keep my view in sync with everyone* is on for everyone who joins (full sync: the view below, the host's camera, playback, marks and the pointer); turning it off is the one box at the top of the panel's *View sync*. While it is on, a change anyone makes to the mode, the settings, the filters or playback reaches everyone who keeps in sync, in every workspace (heatmap, difference, team, figure overlay, lines, race, match, tactics, vehicles), and so does the choice of [which matches to load whole](memory-and-budgets.md#whole-matches) when a pick is too big. The objectives go with it: whether they show, their labels, which kinds (zones, spawns, airfields, areas, bounds, targets) and whether battles of several modes show theirs at once, so everyone sees the same objectives with the same zone owners at the same playback time. Joining (or turning it on) takes the session's view from the host. Your camera is always your own unless you choose otherwise: *Move my camera with the host's* (off until you tick it) moves your camera with the host's; any camera input of yours (a fly key, a drag, the wheel, a touch, a double click, the pad), **Free camera** on the follow bar or `Esc` turns that box off, and you move your own camera again. What a camera follows (the unit in the replay, the car in the race view) belongs to that camera, not to the shared view: the host following a unit moves nobody else's camera. The figures' detail is each member's own as well: it is decided from your own camera and your own *Figure detail distance* ([Figures](figures.md)), never from where the host looks.

- In full sync nobody is asked anything: the host's changes (and everyone's) simply go in. The grid, the axes, mirrored axes and how spawns show go with the view too.
- **What stays in sync** (in the panel's *View sync*) lists the parts: untick one (say the heat settings or the playback) to keep it to yourself. Your changes to it then stay with you, and when someone changes it a card asks: **Apply too** (take it), **Ignore** (not this time) or **Ignore all from now on** (stop asking; the part stays yours). *Ask me when someone changes a part I keep to myself* turns the question back on. Ticking a part again takes the session's view of it.
- A change that went in says who made it, with **Back to my previous view**, also in the panel and the command palette: it puts your own view back for you alone.
- Turned off, your view is your own: other people's changes do not reach you and yours do not reach them.
- **Ask everyone to switch to my view** (or the host, or one member with the arrows button in their row) sends your whole view; each one switches or says no.
- Playback is one clock for everyone: play, pause, seek, speed and direction travel with the time of the server's clock they were made at, and while it plays every viewer - the one who pressed Play included - shows each frame the moment that clock says (from this start time, at this speed). So everyone sees the same moment however late a message came, a slow frame leaves nobody behind, and nothing has to catch up afterwards (no hurrying, no hops). Each viewer reads the server's clock from the quickest of its pings and takes a new reading over gently. Dragging the timeline reaches everyone while you drag (a few steps a second, eased between them) and exactly where you let go. The race and tactics-board playbacks run on the same clock: start, pause, seek and speed travel with the server's time, and every viewer draws each frame at the moment that clock says.
- The session heals itself. Every second the host sends a short digest of its view: a hash of every shared part (settings, mode, filters, figures, matches, objectives and the rest), the playback's time and play state, and the shared layers' position and hashes (marks, board, notes). Every tenth digest is whole; the ones between say only what changed since the one before (and the playback), so a still session costs a member a few dozen bytes a second; a member that reconnects waits for the next whole one. Each member checks its own against it, leaving out the parts it keeps to itself. If a part differs or a change went missing (a dropped connection, a reconnect, a late join), the member takes the host's whole view again at once: one step, no question. A playhead a little off the host's (more than a frame) is eased back onto the host's clock over half a second; only a large gap jumps. If the shared layers differ, the member reconnects and the server sends them whole. A difference that one resync does not mend (other data, say) is left alone after that one try instead of being asked for again and again. A member's own latest change that the host reads otherwise (a filter on a column the host has not read, say) stays on the member's screen: it is not taken back. Each member's resyncs are counted (`window.__heat3dSession.client.view.resyncs` in the console); on a good connection there are none.
- Other people's cameras and pointers are shown from when they were taken (each says it, by the server's clock), a moment in the past, between two of them: a moving camera you follow moves at its own pace, not at the pace the internet delivers it.
- Names, not numbers: a filter is sent by its values' names, a team by its label, a match by its name, as a saved view is, so the same data loaded on two machines means the same. Whatever arrives is checked against the viewer's own settings (only fields it has, of the same types, within sizes) before it goes in.

**Viewers watch.** A member with the viewer role sees everything the others change, but changes nobody's view: a mode, a setting, a filter, the playback or the matches picked that a viewer changes stays on the viewer's screen only (that part becomes one the viewer keeps to itself; ticking it again under *What stays in sync* takes the session's view of it back). The filters show read-only for a viewer, with **Use my own filters** to filter for oneself alone. The server enforces it as well: a viewer's view changes reach only the members looking through its eyes.

**Rulers.** A ruler someone lays out (the Measure panel, or the tactics board's ruler) shows on everyone's screen while it is out: its line in their colour, a dot at each point, and its length in your own units with their name. It travels as a few small frames a second over the view relay (points to the centimetre, a frame again only when it changed, else every 1.3 s), never kept.

**Look where I look.** *Ask everyone to look where I look* sends your camera with a note; each one decides to **Look** (their camera glides to yours) or to dismiss it. At most three such requests a minute per member.

**Follow me.** *Ask everyone to follow me* is a request too: each member answers **Follow** or **No thanks**, nobody is forced (also when an older viewer asks for an "enforced" follow: the server makes it a request). While following, your camera is where theirs is and looks where they look; ANY camera input of yours (a fly key, a drag, the wheel, a touch, a double click, the pad) stops following at once and the camera stays where you took it, as do **Free camera** on the follow bar and `Esc`; a click that only picks something does not. While the camera you follow follows a unit in the replay (or a car in the race view), yours follows the same one, worked out on your machine from the playhead, and does not also pull towards their camera; picking another unit yourself also stops following. A connection drop does not change it: a follower still follows after it, and someone who took their camera back is neither taken nor asked again. Following a host in the isometric or top view puts you in that view too, at the host's zoom ([Camera](camera.md#in-a-parallel-view)); with view sync on, a [cut](camera.md#the-cut) set in a parallel view reaches everyone too. **Stop following** or the **X** on the bar at the top ends it at once, and the same request is not asked again. *Let everyone go* stops everyone following you.

**See what they see.** The eye in a member's row shows their view for a while: their camera, their settings, and the name of their data if it is not yours; their changes keep coming while you look. **Back to my view** (on the bar at the top) brings your own view and camera back.

## Roles

| | Host | Admin | Elevated | Draw only | Viewer |
|---|---|---|---|---|---|
| Own camera and filters, see the others | ✓ | ✓ | ✓ | ✓ | ✓ |
| Look here, follow me, switch to my view (3 a minute) | ✓ | ✓ | ✓ | ✓ | ✓ |
| View sync (take the session's view), see a member's view | ✓ | ✓ | ✓ | ✓ | ✓ |
| Change the session's view (mode, settings, filters, playback, matches) | ✓ | ✓ | ✓ | ✓ | — |
| Show a ruler to everyone | ✓ | ✓ | ✓ | ✓ | ✓ |
| Own marks and drawings, erase them | ✓ | ✓ | ✓ | ✓ | — |
| Erase anyone's, edit the tactics board, set the session's data | ✓ | ✓ | ✓ | — | — |
| Ask everyone to follow (for members joining later too) | ✓ | ✓ | — | — | — |
| Let in from the waiting room, invite links, mute, remove, ban, unban, give roles | ✓ | ✓ (up to elevated, never against admins or the host) | — | — | — |
| Password, waiting room, publish data, open a session file into the session | ✓ | — | — | — | — |

**Moderation.** Open a member's menu (**⋯**) in the panel: change the role, **mute** (no marks, no drawing, no requests; for 5 minutes, an hour, a day or for good), **remove** (they may knock again), **ban** (for a while or for good; lifted from the *Bans* list). A ban holds the member's browser key, name and address; anyone determined can come back under another name, which is why invite links and the waiting room are the reliable way to keep a session among the people meant to be in it.

### Sides and fog of war

A mission opened on the tactics board under fog of war is shown to each member as the side they play sees it: their own units, what their briefing gives them, the places everyone knows. The server sends every member only that: what is hidden from a side never reaches the browsers of that side's members, and they cannot change it either. Each member picks the side they play; the member list shows it.

The **mission maker view** shows the whole mission, for people who build their own missions. Only the host and the member who opened the mission may turn it on, and the member list shows who has it on. The host or the mission's opener can lock the sides (members keep the side they picked) and, after the round, show everything to everyone for the debrief.

## Saving and opening a session

A session file needs no server: it is your work as one file. **Save session** and **Open session…** are in the data panel (the **Load** tab of the sidebar), in this panel under **Session file** (apart from joining a server, below it), and in the command palette (Ctrl+K). **Save session** writes one file, `name.3dheat-session`. It holds:

- every shared layer: marks and notes, the tactics board, and any other layer that registered itself, as their state;
- the saved views and the view on screen;
- the session's settings: the waiting room, follow, the invite links by who they were for and their role, the members' roles by name;
- the data and level it was made on, by name, size and fingerprint - not the data itself, unless **Pack the data in** is ticked (then the files follow the JSON in the same file, for handing the whole thing to someone).

Never in it: the password, any token, the ban list.

**Open session** works alone too: the layers come back on your board and in your view at once, and a report (in the data panel and in this panel) says what the file was made on that is not loaded here, and follows it until everything is back:

- **The level** loads by itself, by name, from the levels folder or the level library. Where it is in neither, the report says so, with a button to the level panel.
- **The data**: **Load the missing data…** asks for the folder that holds it. Only the files that are this session's data (the same name, size and fingerprint, also inside `.3dheat` files) are loaded, and they load at once; **Pick files…** does the same with single files. Where the browser can (Chromium), the folder is remembered: the next session file that lacks data offers it again (**From** *folder*), and the browser asks to allow reading it. A packed session file loads its own data by itself.
- **The view on screen** (camera, mode, filters, time, the match picked, layers) comes back once its data and level are loaded, not before: its filters name the data's columns and values. **Put it back now** applies it with what is there.
- The list of missing data shrinks as data is loaded (also data loaded by hand in the data panel) and goes when nothing is missing. The host opening a session file in a session replaces what everyone shares, and everyone sees the change. The host's viewer also keeps a copy every two minutes in the browser (**Restore the autosave** in the panel).

The file is JSON with `schema: heat3d.session/1`; a later version opens older files through its migrations.

## Security

The session server is built to be reached by people you did not choose: everything they send is checked before it is used, every resource they can claim has a limit, and the part that reads their bytes cannot touch your machine. `3dheat serve` was fuzzed and pentested before this was written (the gateway, its sandbox, limits, identity and content checks are described below).

### Two processes

`3dheat serve` is two processes:

- the **core**, with your rights: it listens on the port, keeps the files (the web build, what you published, uploads), the native core's data API, and the audit log;
- the **gateway**, with none: TLS, HTTP, the WebSocket, every limit and the session's rules - everything a stranger's bytes reach. It has no network of its own: the core accepts each connection and relays its bytes over a pipe, and serves the gateway's few requests for files on the same pipe, answering them as it would answer any member (published files by hash, the web build, never a file by path).

What the gateway gives up:

| System | The gateway runs as |
|---|---|
| Windows | an **AppContainer** without a single capability (no network at all, none of your files, folders or registry, read or write), in a **job** (one process: it cannot start programs; 2 GiB of memory; no clipboard, desktop or system settings; ended with the core), with the child-process policy (no process creation by any route) and mitigations (no dynamic code, no images from the network or of low integrity, strict handle checks), with an environment of its system folders only. Where no AppContainer can be made, a restricted token at low integrity instead (it could then still read what you can read). |
| Linux | `no_new_privs`, **Landlock** granting nothing (no file read, write or execute; on kernels 6.7 and later no TCP bind or connect), **seccomp** refusing sockets, `exec`, `ptrace`, namespaces, mounts, kernel modules and BPF, no core dumps, an empty environment, and the user `nobody` when started as root. |
| macOS and others | a separate process with an empty environment, nothing more yet. |

`3dheat sandbox-check` starts a gateway as `serve` does and has it try what someone who took it over would try: read and list your files, write there, connect to this machine, be reached on a port of its own, start a program. Each must say `blocked` (CI runs it on Windows and Linux). `3dheat serve` prints what is in force when it starts. If the gateway ends, the core starts a new one; the session then starts afresh (members come back through the waiting room or their invite links).

### Limits

| What | Limit |
|---|---|
| TCP connections | 4096 in all, 256 from one address (an IPv6 /64 counts as one); the core refuses the rest before a byte is read |
| TLS handshake, a request's head | 10 seconds each; a head is 16 KiB at most |
| A quiet connection | closed after 75 seconds; one whose client stops reading, after 30 seconds of no progress |
| HTTP requests | 400 at once, then 100 a second, from one address; then *429* |
| WebSocket upgrades | 60 at once, then five a second, from one address (a team joining from one office address) |
| Before the hello | 5 seconds; 8 such connections from one address, 256 in all; they hold no place in the session |
| Members, waiting room | no fixed number of members unless the host sets one (`--max-clients`); 256 members from one address; 64 waiting, 3 of them from one address; the host always gets in |
| Presence | each member's camera ten times a second; only who moved goes out, everyone once a second; from 24 members on each member's pose is thinned (every `members / 24` ticks, at most one a second), so the traffic grows with the room, not its square |
| A message | 64 KiB, checked before decoding; no compression (no decompression bombs) |
| Per member | messages, bytes, batches, presence, look-here and follow (3 a minute), view sync (10 a second, 48 KiB each; "switch to my view" 3 a minute), moderation and invites each have a budget; a flood is cut off; one that falls 8 MB behind is cut off; a slow one loses only presence frames |
| The shared layers | 1 MiB a second of operations for the whole session (every change goes to everyone), 64 MiB of documents in all, 16,000 characters per text, 512 operations per batch, 32 documents |
| Uploads | the host's only; 8 GiB each, two at a time; a session file 64 MiB |

### Identity, passwords and tokens

- **The browser's key.** Each browser makes an Ed25519 key pair once and keeps it in IndexedDB, its private half not extractable. Joining, the server sends a fresh challenge and the browser signs it: the server then knows the browser by its public key, not by anything the browser merely says. A member's own marks stay their own by it, a resume token works only from the browser that was given it (a copied token is useless), bans hold to it (and to the address and name), and an invite link used up still lets back in the browsers that joined with it. A browser without Ed25519 (or without IndexedDB) names a random key instead, which the server keeps apart (`u:...`) so it can never pass for a proven one.
- **Passwords** are kept only as an argon2id hash (64 MiB, 3 passes), never in the gateway's environment, and checked two at a time at most, one per address, eight waiting at most (a guess past that is turned away at once, so a flood of guesses cannot pile up work that outlasts it). Five wrong passwords from one address (an IPv6 /64 counts as one) lock it out for 15 minutes, twice as long each time it happens again; many failures across addresses slow every login down and tell the host. A wrong password, invite or host token all get the same answer.
- **Tokens** (the host's, resume and invite tokens) are 256 random bits, compared in constant time. Invite links expire (a day by default, a week at most) and are used up (one link may let in up to 1,000 people: a whole team); a member's token changes when their role does; the host's travels only in the address's fragment and is taken out of the address bar at once.

### What members send

- **Checked on the server**, before anything is done with it: its size, then its shape, then its values (finite coordinates inside the world, names and notes normalised and stripped of control and direction-override characters, no `__proto__`-style keys, bounded depth and length), then the sender's role (each operation of a batch on its own: what the role may not do is dropped and said), mute and budgets.
- **View sync is passed on, never kept.** The server checks a view message's kind, its size (48 KiB), that it is a JSON object, the sender's mute, role and budget (a viewer's changes and playback go only to the members looking through its eyes; its ruler goes to everyone), and sends it to the members named; each viewer then takes from it only the fields its own settings have, of the same types and within sizes, and matches names against its own data.
- **Shown as text.** Names, notes and labels are never markup. Notes and analysis documents are Markdown, rendered by the viewer's own renderer, which escapes all HTML, allows links only to `http`, `https`, `mailto` and the viewer's own places, and renders 64 KiB at most; pictures in notes must be raster images. Exported and printed analyses carry their own content security policy.
- **The page** has a strict content security policy (scripts only from the server itself, no frames, no plugins, no inline script), `nosniff`, no referrer, `frame-ancestors 'none'`, and HSTS with a real certificate. The WebSocket opens only from the server's own origin (and the origins you allow), so another site's page cannot use a member's browser to talk to it. The page and its files are checked again on every load (`Cache-Control: no-cache`, answered with a short "not changed" when they are the same), so after an update a member's browser never runs an older viewer than the host's.
- **Files** go out only if the host published them, by their SHA-256, as `application/octet-stream` and an attachment; there are no paths. The data API (`/v1`) answers members only, with a member's rights (never a file by path). The desktop app's own window server answers its window only. The local usage statistics (`/__heat3d/usage`, off unless switched on) answer the host's own browser only, by the host's token; a member's request never reaches them.

### The audit log

`audit.log` in the state folder (`--state-dir`) has one JSON line per join (how: host token, invite, password, admitted), failed login, lockout, role change, mute, kick, ban and unban, invite made and revoked, settings change (that the password changed, never the password), session file opened, file published, gateway restart, and once a minute how many connections and requests the limits refused. It never holds a password or a token. It does hold members' addresses: it stays on your machine, and the session never shows anyone another member's address.

### Supply chain and testing

`cargo-deny` and `cargo-audit` check the native workspace's dependencies (known vulnerabilities, sources, licences) and `npm audit` the viewer's, in CI (`.github/workflows/session-security.yml`), which also fuzzes every target for a minute on each change (`native/crates/session/fuzz`: every client message, structure-aware; the session file; the paths and assets through the gateway and the core; the channel between the two processes; and `tools/fuzz-markdown.mjs` for the Markdown renderer), and checks the sandbox on Windows and Linux. Lockfiles pin every version.

## Public sessions

By default only this machine and its local network get an answer (the app's own session: only this machine, until you invite people). To let people in from the internet, the host opens the session panel and uses **Make session public**. It offers four ways, says first what becomes reachable (the session's page, its connection and the files the host shares - nothing else on the machine) and whether the host's IP address can be seen, starts the way picked, runs a **self-test** (it fetches `/session.json` through the public address, and through the proxy on the local network where it knows it), and only then shows the join link to copy. **Stop public** ends it; so does ending the server. Public links keep the **waiting room** on: the host lets in everyone who joins with the password, and invite links (which carry their role) skip it. While the session is public, invite links point at its public address.

### Cloudflare Tunnel (the default)

For anyone without a domain of their own. Put the `cloudflared` program (from Cloudflare's releases; no installation, no administrator rights, no service) on the `PATH` or next to `3dheat`. **Make session public** then starts a *quick tunnel*: a random `https://….trycloudflare.com` address, no account, no open port on your router, your IP address hidden behind Cloudflare. For a fixed address, create a named tunnel with your Cloudflare account and name it in the local configuration (`"cloudflared": { "tunnel": "<name>", "hostname": "<its hostname>" }`). Quick tunnels have no uptime guarantee; they suit a session, not a service.

While the tunnel runs, the server takes each visitor's address from `CF-Connecting-IP`, and only from `cloudflared` on this machine (see below). The last hop is this machine's loopback to the server's own certificate.

### Your own domain, through a reverse proxy

If you have a domain with a valid certificate, run a small reverse proxy on a machine of your local network (a NAS, a small server) and forward one port of your router to it. The proxy terminates TLS with the real certificate, forwards to `3dheat serve` on your PC (WebSocket included) and filters floods before they reach it. A proxy that fits the server's own limits:

- per client address: 64 connections, 100 requests a second after a burst of 400, one WebSocket upgrade a second after 20; 1024 connections and 50 upgrades a second in all (a flood from many addresses cannot pile up password checks);
- request heads within 10 seconds, 16 KiB at most; bodies of 1 MiB (16 MiB for `/v1`); 75 seconds idle; WebSocket reads for 90 seconds;
- `X-Real-IP` and `X-Forwarded-For` **set** to the client's address (never appended to what the client sent), `CF-Connecting-IP` and `Forwarded` removed;
- `/api/publish`, `/api/load`, `/api/docs` and `/__heat3d/` refused: the host's own endpoints are for the host's browser on the PC, never through the public door;
- the server's certificate checked on the last hop (the self-signed one, by its name `localhost`), one upstream connection per request or WebSocket, no temporary files for large downloads;
- HSTS only while the certificate is valid; memory and CPU capped; no access log (visitors' addresses stay out of the proxy's logs);
- **off while no session is public**: started when the host makes the session public and stopped afterwards, and stopping by itself when the PC has been unreachable for a while.

nginx handles all of this with its stock modules (`limit_conn`, `limit_req`, `proxy_ssl_verify`, WebSocket upgrade headers).

**Keep the proxy updated.** It is the first thing the internet reaches. Pin its image by tag **and digest**, let the start command refuse an image older than the oldest release without known vulnerabilities (and raise that minimum with every security advisory), and serve only what the session needs: HTTP/1.1 and WebSocket, so turn HTTP/2 off, open no HTTP/3 / QUIC listener, configure no resolver and no mail or stream blocks. Scan the image for known vulnerabilities (Trivy, Grype) when you update it. Then tell the server about it in the local configuration (`local.json` in the state folder):

```json
{
  "trustedProxies": ["192.168.1.20"],
  "ownDomain": {
    "url": "https://sessions.example.org:8443",
    "upstream": "192.168.1.10",
    "start": ["ssh", "-o", "BatchMode=yes", "me@proxy-box", "~/heat3d-proxy/ctl.sh start {upstream}"],
    "stop": ["ssh", "-o", "BatchMode=yes", "me@proxy-box", "~/heat3d-proxy/ctl.sh stop"],
    "checkVia": "192.168.1.20:8443"
  }
}
```

`start` and `stop` are commands the server runs to start and stop the proxy (here over SSH with a key); `{upstream}` becomes this PC's address and the server's port, and the server's certificate is written to the start command's input, so the proxy can check whom it talks to. `checkVia` is the proxy's own address on the local network, for the self-test through it (routers often do not loop a public address back, so the test from outside may fail from inside even when it works).

On the PC: the server must listen on the local network (the default, `--bind 0.0.0.0`), and the firewall should let in **only the proxy's address**, on the server's port only. On Windows, as administrator:

```
New-NetFirewallRule -DisplayName "3DHeat session (reverse proxy)" -Direction Inbound -Action Allow -Protocol TCP -LocalPort 7878 -RemoteAddress 192.168.1.20 -Program "C:\path\to\3dheat.exe" -Profile Private
```

Create the rule before the server first listens on the network, so Windows does not ask (an answer of *Cancel* there makes a blocking rule that wins over this one). Your domain points at your public IP address: everyone with the link can see it.

### Direct through your router

For a host without a domain who does not want a third party in the way. 3DHeat asks **your router** (on your own network) for its public address and to forward the session's port to this computer, so friends join with a link and nobody sets up the router by hand. It is **never switched on by itself**: pick *Direct through your router* in **Make session public**, read what it opens, tick that you understood, and start. On a headless server, `--direct` is that OK.

What happens, in order:

1. **The router is found** on the local network: UPnP-IGD first (asked from each local address), else NAT-PMP or PCP at the default gateway. Its **public IPv4 address** comes from the router itself (`GetExternalIPAddress`, or NAT-PMP's answer). This computer's **global IPv6 addresses** are read locally. No service on the internet is asked, ever. When no router says the address, the panel asks you to type it (your router's settings page shows it, often as *WAN* or *public IP*); an address of your own network is refused. While the session is public the router is asked again every minute: home addresses change, and a new one becomes the link at once (see below).
2. **The port is forwarded**: TCP, the server's port, to this computer, described as *3DHeat session*, with a **lease of two hours**, renewed at half time while the session is public. Over IPv6, a **pinhole** is opened in the router's IPv6 firewall where it offers `WANIPv6FirewallControl`; otherwise the panel says which address and port to open in the router.
3. **Only now** the server answers addresses outside the local network, and **only over TLS** (TLS 1.3 preferred, 1.2 accepted; the page, the WebSocket and the data API alike; there is no plain-HTTP way in). Voice and video stay DTLS/SRTP as always.
4. **The self-test**: the router is asked whether it lists the forward, and this computer connects to its own public address as a guest would and checks that the answer is *this* server (its certificate's fingerprint, and `/session.json`). Many routers do not let a connection from inside loop back to their own public address; then the test says it could not tell, and a friend opening the link is the real test.
5. The panel shows **which address and port are open, how (UPnP / NAT-PMP / PCP) and for how long**, the IPv6 state, the certificate and when it ends. The invite and join links use the public address (IPv6 in brackets), with the token as always.

**Stop public**, ending the server, or a failed start removes everything: the forward and the pinhole are deleted on the router and the server shuts the internet out again. Each forward is **written down before it is used** (`direct-open.json` in the state folder), so one left by a crash or a power cut is removed when the server starts next, and only forwards that name this computer and *3DHeat session* while their lease runs; a lease that ran out is left alone (the router already dropped it). Without that, the lease ends it within two hours anyway. Routers that keep forwards only until they are removed (no lease) are handled the same way.

**This computer's firewall.** On Windows, if friends cannot connect, *Let it through the Windows firewall* adds one rule: inbound TCP, this port, the 3DHeat program only. Windows asks for permission; the rule is removed when you stop (Windows asks again; a rule a crash left behind is offered for removal next time). On Linux the panel and the console show the command when `ufw` or `firewalld` is installed (for example `sudo ufw allow 7878/tcp`).

**When it cannot work.** If the router's own internet address is shared with other customers (carrier-grade NAT: `100.64.0.0/10` or a private address), forwarding on your router does not reach you over IPv4; with a global IPv6 address it can still work over IPv6, otherwise use the Cloudflare Tunnel. If the router answers but refuses every change, UPnP is switched off in its settings (often called *UPnP* or *allow apps to open ports*).

**Security, plainly.** Direct puts this computer's session server on the internet with **nothing filtering in front of it**: no proxy, no flood protection beyond the server's own. The server's limits (connections and requests per address, the waiting room, the password with its lockout, invite tokens, the gateway's sandbox) still apply, and the panel says so before you start. Your public address is visible to everyone you send the link to. Prefer the Cloudflare Tunnel or your own domain through a proxy if you want your address hidden or a filter in front; those stay the default.

#### People outside your network: the invite panel

The quickest way to invite people from outside needs **nothing but the app and your router**: in **Invite people**, under *People outside your network (internet)*, press **Open to the internet**. That is Direct: the router is asked to forward the port to this PC's real LAN address (the LAN adapter's, never a VPN's or a virtual switch's), the lease is renewed while you host and the forward is removed when you close it, stop hosting or close 3DHeat. The panel shows the state: *forwarded by UPnP / NAT-PMP / PCP*, or, when the router does not answer or refuses (UPnP switched off in its settings, most often), a short card with the forward to make once by hand: protocol TCP (video comes over it too; UDP for the same port as well makes video smoother on a poor link), the port from the internet, this PC's LAN address and the port on this PC, each with a copy button, a link to the router's settings page (its LAN address), the alternative of switching UPnP on, and **Check again**, which tests the way in and turns the card green. A forward already in place works too, so a refusal is no failure; once a forward by hand was seen working it is remembered (`manual-forward.json` in the state folder, by port and LAN address), and the card does not come back at the next start. The address comes from the router; when it does not say it (no UPnP at all), the panel asks for it once (*Your internet address*, kept on this PC; the router's own answer wins whenever there is one). The invite link then comes twice: the **internet link** (`https://203.0.113.25:7878/#invite=…&fp=…`) and the link for your network.

**The certificate without a name** is the server's own (self-signed, kept across restarts); its SHA-256 fingerprint is in the internet link. What a guest sees:

- **In the 3DHeat app**: paste the link under *Join someone else's session* and press **Join**. The app checks the certificate against the link's fingerprint and joins with no warning (*Checked: this is the host's computer*).
- **In a browser**: open the link; the browser warns **once**, because this is a private connection. Click **Advanced**, then **Continue** (Firefox: *Accept the Risk and Continue*). The page then says it is a private connection and normal here, with the fingerprint to compare for whoever wants to (*Check it yourself*). The page is a secure context after that, so WebGPU, the session's WebSocket and video work as on the local network. **Copy invite message** puts exactly that step next to the link.

**Home addresses change.** While the session is open to the internet the router is asked for its address every minute (on the local network; nobody else is asked). When it changes, the panel's internet link is the new one and a warning says the address changed since the link was made (*Links you sent before do not work any more*), with **Copy new link**. A name or an address you typed is kept as it is.

**Optional: no browser warning at all.** Under **More options**, enter a DynDNS name (such as `yourname.duckdns.org`; kept in this window only) and open again: guests then use the name. The name is looked up first, with this PC's own DNS (a name that does not resolve changes nothing on the router); if it does not point at the router's internet address the panel says so. For a DuckDNS name the panel asks once for your **DuckDNS token** (from your duckdns.org page): it is kept in the state folder (`acme/duckdns-token`, readable by your user only, never logged) and used for a Let's Encrypt certificate for the name (`dns-01` through DuckDNS), so guests see no browser warning. Without the token, or for a name that is not a DuckDNS name (unless it is your own domain set up as below), guests' browsers warn and the panel says why; no CA is asked for a name you did not set up. **Test again** connects from this PC through the name as a guest would; many routers do not let a PC reach its own internet address from inside ("hairpin NAT"), so a failed test from inside is not proof - someone outside (a phone on mobile data) is the real test. If the app's own session had to move off port 7878 (another program has it), the panel warns that a forward made by hand to 7878 does not reach it (UPnP forwards the right port by itself).

#### The certificate guests see

| Kind | What guests see | What it needs |
|---|---|---|
| `self-signed` (default) | The 3DHeat app: no warning (it checks the fingerprint the link carries, `&fp=…`). A browser: one warning (*Advanced*, *Continue*); the join page says why and shows the fingerprint to compare (click the warning sign next to the address, open the certificate, compare its SHA-256 fingerprint; only a match means it is your server). | Nothing. |
| `ip` | No warning: a Let's Encrypt certificate for your **public IP address** (six days, the `shortlived` profile; renewed by itself with a third of its life left). | Port 80 on the router is forwarded to a small answer for the minute the check takes (`http-01`), then removed. Some routers refuse ports below 1024 through UPnP; then the self-signed one is used and the panel says why. |
| `domain` | No warning: a Let's Encrypt certificate for your **own domain**, whose address points at your router. | `"acme": { "domain": "sessions.example.org" }`; port 80 for the check as above. |
| `duckdns` | No warning: a Let's Encrypt certificate for a **DuckDNS** name. 3DHeat also points the name at your router's address. | `"acme": { "duckdns": { "domain": "myname", "tokenFile": "…" } }` (or `HEAT3D_DUCKDNS_TOKEN`); proved through DuckDNS's own API (`dns-01`), no port needed. |

Members on your local network keep seeing the server's own certificate (the one they checked); the CA's is shown to guests from the internet and to whoever asks for its name. The address or name goes **only** to Let's Encrypt (or the CA named in `acme.directory`) and, for a DuckDNS name, to DuckDNS: the ones you picked. The account key, the certificate and its key are kept in the state folder (`acme/`), readable by your user only; the DuckDNS token stays in your local configuration and is never logged. Choosing a Let's Encrypt certificate means accepting Let's Encrypt's terms.

The local configuration for Direct (all optional):

```json
{
  "direct": {
    "leaseMinutes": 120,
    "externalPort": 7878,
    "ipv6": true,
    "certificate": "ip",
    "acme": { "email": "me@example.org", "domain": "sessions.example.org", "duckdns": { "domain": "myname", "tokenFile": "C:/keys/duckdns.txt" } }
  }
}
```

### Host from your own PC

1. Start 3DHeat's server (`3dheat serve`, or *Host a session* in the app) and open the host page it shows.
2. In the session panel, **Make session public**, pick *Direct through your router*, choose the certificate (the free Let's Encrypt one for your address avoids the browser warning), read the notes, tick, and start.
3. When the panel shows the address and the checks, copy the join link or make an invite link and send it. With the self-signed certificate, tell your friends that the browser warns once (*Advanced*, *Continue*); the 3DHeat app does not warn.
4. If a friend cannot connect: on Windows press *Let it through the Windows firewall*; check that UPnP is on in your router; or use the Cloudflare Tunnel.
5. **Stop public** when you are done: the router forgets the forward at once.

### Host from your own server

On a headless machine (a home server, a NAS, a small Linux box behind your router):

```sh
3dheat serve --direct --direct-cert ip --password-file ~/.config/3dheat/password
```

The server starts, removes anything a previous crash left on the router, opens the way in and prints a summary: the join link, the router forward (address, port, how, lease left), the IPv6 state, the certificate (kind, for what, when it ends, or the fingerprint to compare), each check, and the firewall command if one is needed. It renews the forward and the certificate by itself while it runs and removes the forward when it stops (Ctrl+C, the service stopping, or **Stop** in the host's panel). On a server outside your home (a rented machine with its own public address), Direct is not needed: start it with `--expose-internet` and `--cert`/`--key` from your own ACME client, or use a reverse proxy.

### Port forwarding (expert)

`--expose-internet` makes the server answer any address directly (TLS required; with `--cert` and `--key` for a real certificate); off by default, and the viewer shows a note while it is on. Forward the port on your router to the PC. The server is **hardened** for it (see [Security](#security)), but nothing in front of it filters a flood that saturates your line, and your address is visible to everyone you invite. Name the address in `"portForward": { "url": "https://…:7878" }` to have **Make session public** test it and show the link. Use a long password, invite links and the waiting room, and stop the server when the session ends.

### Who the client is: trusted proxies

Behind a proxy or a tunnel every connection comes from the proxy, so every limit, lockout and ban by address would hit everyone at once. The server takes the client's address from forwarding headers **only** from peers it was told to trust:

| The connection comes from | The client's address is |
|---|---|
| a `--trusted-proxy` (or `trustedProxies` in the local configuration) | the right-most `X-Forwarded-For` entry that is not itself a trusted proxy, else `X-Real-IP` |
| `cloudflared` on loopback, while the server's tunnel runs or with `--trust-cloudflared` | `CF-Connecting-IP` - and nothing else (`X-Forwarded-For` from loopback is ignored) |
| anyone else | the connection's own address: forwarding headers are ignored |

A forwarded address that is this machine, no address or garbage is not believed (it would earn the host's own exemptions): such requests count as one unknown address together. A trusted proxy's connections count against the server's total only, and each request's client is then held to the per-address limits (requests, upgrades, waiting hellos, members per address, lockouts, bans), each request on its own (a proxy may carry several clients on one connection). Through a trusted proxy or tunnel the session says it is reachable from the internet.

## The host's room: everyone on the same map

The host's viewer keeps a small document only the host may write (`host-room`): the map it has loaded, that game's unit catalogue and model pack, and the loaded data, with what of it is shared. Every member's viewer follows it:

- **The host loads a map: every member loads it.** From the member's own levels folder when it has the map, else from what the host shares.
- A member who lacks something is told so ("The host has the map X, but you do not"), and the host is asked - when such a member joins and whenever the map changes - **"Share your map with the others?"**, with who lacks what and how big it is. Nothing is shared unless the host says so; **Not now** holds until someone new lacks something or the map changes.
- What the host shares and a member lacks: the member is asked once, **"The host shared these. Download them?"**. After **Yes** every file is fetched, checked by its hash and loaded by itself: the map becomes the level, the unit catalogue names the units, the model pack draws them as their own models. What is already in the browser's cache loads without asking.
- The same works for the host's data: once the host shares it, members download and load it - **all** of it: every file of the host's pick (each match's `.3dheat`, the match documents and layouts beside them, in their folders), so members end up with the same matches and the same match list. The host's card shows its files going up to its server; a member's shows the bytes coming down. A dropped connection does not start it over: the member is told, the download waits for the line to come back and goes on from the byte it stopped at; files already fetched stay in the browser's cache, so even a reload only fetches what is still missing.

What a member lacks goes back to the host with the member's presence (a list of short ids of the room's items, never names or paths).

## Sharing assets

The host can share **levels, the catalogue and figure or model packs** from the catalogue folder (the levels folder the extractors write into; `--catalog`, `share.catalog` in the local configuration, or `HEAT3D_LEVELS`) with the members, by content hash. Nothing is shared until the host presses a Share button in the session panel (**Share with the others**):

- **Share the loaded level** shares the whole level in one press: its model with everything beside it that belongs to it (layouts, side file, map pictures, tiled terrain; a `.gltf`'s buffers and images), and with the game's unit catalogue and model pack when the folder has them. Further items are ticked in a list and shared with one **Share** press. Shared items leave that list for the **Shared** list, where each can be stopped.
- **The host confirms the rights**: by the tick "I may share what I pick here" in the panel or the room's question, or in a confirmation before the share; the server logs it with the time for each item (in the audit log: what was shared, never where it lies). Anything over 512 MiB in all is warned about first: everyone downloads it from the host's machine.
- **Confidential items** are recognised and marked in the panel: anything under a folder named in the local configuration (`"share": { "blocked": ["D:/levels/licensed"], "blockedWords": ["codename"] }`), anything in or under a folder holding a file named `.3dheat-confidential`, and anything whose path has a word that marks confidential material. Links are followed before the check. Whether such data may go to the people in a session (colleagues under the same agreement, say) is the host's call: sharing one needs a second, explicit confirmation with a clear warning, is logged as such in the audit log, and members see the item marked confidential. For such a session the panel suggests invite links only and the waiting room. Nothing outside the catalogue folder is ever shared.
- **Packs made from a game's own model files** (model packs, car packs, local figure packs) stay on the host's machine: sharing one needs a second confirmation for that pack, with a warning.
- **Members** see each shared item's name, kind and size - never a path - and are asked to download what they lack (see the room above), or **Load** it from the list: its manifest first, then every file by its SHA-256, each checked before it is used. A level becomes the level (with its layouts and tiled terrain), a unit catalogue or model pack is installed in the figures, another single-file item is saved for the member; files are kept in the browser's cache by hash and checked again when taken from it.
- Members fetch the files from the host's server: through your own domain or a port forward they can see its address, which the panel asks the host to agree to before sharing; through a Cloudflare Tunnel the address stays hidden.

## Video mode (for devices that cannot draw the data)

A member whose device cannot draw the session's data - a phone, a weak graphics chip, a dataset far larger than its memory - can get **its own view as video** instead: the host's app draws that member's camera in its native viewport, encodes it on the graphics card (Windows: NVENC on NVIDIA, AMF on AMD, Quick Sync on Intel, Microsoft's software H.264 where there is none; Linux: through an installed `ffmpeg`, NVENC or VA-API, else x264 in software) and sends it over WebRTC. The member's page plays it where its own picture would be; its panels, labels and marks stay its own, and moving its camera moves the host's drawing of it.

- **Chosen by itself** when the device looks too weak for the session's data (no WebGPU or WebGL2, the data far beyond its memory, or its own picture slower than 20 frames a second for six seconds), or **by hand** in the session panel's *Video mode*: *Watch as video*, and *Stop the video* to draw it yourself again. *Turn on by itself when this device is too slow* (on by default, kept per browser) switches the automatic choice off.
- **The host's own frames come first**: members' views are drawn in the gaps between the host's frames, and when a host frame comes late the members get fewer frames until it keeps its pace again.
- **The host** needs the desktop app with **Settings > Native viewport** on. No fixed number of members: everyone who **follows the host** shares one video of the host's view (drawn and encoded once, sent to each), so a whole team can watch at the cost of one stream. Members with a view of their own get one each for as long as the graphics card and its encoders keep up: when they get tight, the members' pictures get fewer frames, then smaller, before anyone is turned away; a member the host has no room for is told so and tried again every 15 seconds. `--video-streams N` caps the views of their own by hand (0 for none). Viewers get up to 1280x720 at 30 fps, draw-only members 1920x1080 at 30, elevated and up 1920x1080 at 60. The bitrate follows the link; when the link is slow, the frame rate drops before the picture breaks up.
- **Codecs**: AV1 where the member's device decodes it in hardware and the host's graphics card encodes it (NVENC on newer NVIDIA cards): the same picture at about 60 % of H.264's bitrate. Otherwise H.264, which every browser plays. Either way a camera move shows in the picture about 50 ms later on the local network (one PC, 10 million rows). Everyone following the host shares one H.264 stream. H.265 is not used (a browser's page crashed on it in testing).
- **On the local network** the picture goes straight between the two machines over UDP; where this PC's firewall stops UDP, it comes over the session's TCP port instead, by itself. **From the internet** it works for a member who joined the host's own address (its DynDNS name or public address and the forwarded port of *Direct* or a port forward): the picture comes over that same port, as TCP (ICE-TCP; the session server tells it from the session's TLS by its first bytes), so nothing more needs opening on the router. A lost packet over TCP waits for the resend and holds the pictures behind it, so a link that loses packets stutters more than on the local network. **Faster on a poor link**: with *Direct* the host also opens UDP on the same port number (UPnP routers get that forward with the TCP one; with a forward by hand, forward UDP for the same port as well); the member's browser tries UDP first and keeps TCP where UDP does not get through. A member who joined through a tunnel or proxy (Cloudflare, your own domain's reverse proxy) gets no video: those pass only web requests.
- **On a poor link** the bitrate follows the link's estimate (the slowest member's, for a shared view) and the frame rate drops below about 2 Mbit/s and 0.8 Mbit/s before the picture breaks up; a lost packet is sent again (retransmission), and a picture that cannot be repaired asks for a key frame. **Repair without waiting** (forward error correction, ULPFEC in RED, which Chrome, Edge and Firefox decode): when the member's link loses packets and the round trip is long, each picture is sent with a few repair packets from which the browser rebuilds a lost one at once, instead of waiting a round trip for the resend. Their share follows the loss on the link, counted packet by packet from the browser's transport feedback (a packet that arrives out of order or late is not lost; the browser's own receiver reports count those as lost and read 15-40 % on a link that loses 1 %) (none below 0.4 % loss or on a short round trip, 10 % at 1 % loss, 18 % at 5 %, at most 34 %; each sent twice from 1 % loss on), and the bitrate gives up that share so the total stays within the link's estimate. A resend of a lost packet brings that picture's repair packets along again, and resends are not cut off before a third of what is sent. Over TCP nothing is lost, so no repair packets are sent there.
- **A picture that stands still** (H.264 in Chrome holds every later picture behind one it could not rebuild, and asks for a key frame itself only after 3 seconds): the member's page asks the host for a key frame when no picture has come for a round trip and 60 ms (at least 200 ms) while the host keeps sending, and again as late if it still stands. The host makes one at once, unless one it already sent is still on its way; key frames on a lossy link go out with at least half their size again in repair packets, each sent twice. At 150 ms round trip and 5 % loss each way the longest stand-still was under half a second (433-467 ms in four 35 s runs, H.264 and AV1), where it was 3.2 s before.
- **When UDP is blocked**: the host's session panel says so in plain words, under *Video mode*: *Video to people on your network comes the slower way (TCP): the Windows firewall blocks the faster way (UDP) for 3DHeat* (or, for people from the internet, that the router does not let UDP through - forward UDP for the session's port too). On Windows one click, **Let video through the firewall**, adds the inbound rule *3DHeat video UDP* (UDP, any port, for 3DHeat's own program only); Windows asks for an administrator's OK first, and nothing changes without it. Members already watching get UDP when they start the video again. The Windows installers add the same rule when 3DHeat is installed and remove it when it is uninstalled: the setup program (per user) asks for an administrator's OK once (say no and the button is still there; updates and silent installs do not ask), the MSI (for all users) adds it without a question. Updates keep it. The member's panel says *Video comes the slower way (TCP) because the faster way (UDP) is blocked*.
- **Security**: the offer and answer go through the session server with the member's token, like every other member request; the gateway names the member and role, and nothing else gets a stream. A stream ends within 15 seconds when its member leaves, is kicked or banned.
- What is in the video: everything the host's 3D view draws - the heat, the level, the grid, figures, glyphs and trails, the objectives' marks and lines, capture zones, spawn marks, volume contours, engagement ranges and the tactical display - drawn for the member's own camera. Each unit's level of detail and its least size on screen come from the member's camera too: the host's page places the figures once more for each member with a view of its own (and the graphics card places them from that camera for recordings of thousands of units), so a unit the member is close to shows its detailed model, and units do not grow in the member's picture when the host moves away. The same goes for what is sized or turned by the camera on the units: hit marks (their least size on screen, their lift off the hull, the floating markers), fires and smoke, and the weapons' tracers, shots and bursts are built once more for each member's camera, so they keep their size in the member's picture wherever the host's camera goes (`memberEffects.ts`, the packet's member triangles; `member_tris_section` in the viewport's tests). The host's own picture never takes anything from a member's view: the cloud and the bars are drawn into pictures of each view's own, and a member's view only shows the host's heat grid, never adds to it or rebuilds it, so a member looking round leaves the host's bars and cloud as they were (`a_member_camera_leaves_the_hosts_bars_and_cloud_alone` in the viewport's GPU tests). The words the host's page puts over the view (unit names and their fields, objective, heat, race, tactical and maneuver labels, the board's notes, the pick) go to the member with the stream and are drawn over the picture where the picture has them; session marks and pointers too, placed by the camera each frame was drawn with.

## For developers

- Protocol: [`native/proto/heat3d/session/v1/session.proto`](https://github.com/Holdi601/3DHeat/blob/main/native/proto/heat3d/session/v1/session.proto) (prost on the server, protobuf-es in the viewer: `npm run proto:session` regenerates `src/session/proto/`).
- Server: [`native/crates/session`](https://github.com/Holdi601/3DHeat/tree/main/native/crates/session): `session.rs` is every rule as pure logic, `gateway.rs` the network side (TLS, HTTP, WebSocket, limits), `server.rs` the core (port, files, audit log, the gateway process), `ipc.rs` the channel between them; [`native/crates/sandbox`](https://github.com/Holdi601/3DHeat/tree/main/native/crates/sandbox) locks the gateway down. `cargo test` runs the role matrix, limits, ordering and catch-up tests; `cargo +nightly fuzz run <target>` (in `fuzz/`: `client_msg`, `client_structured`, `doc_json`, `asset_paths`, `ipc_frames`) fuzzes it; `examples/attack.rs` and `tools/pentest-dos.mjs` are the pentest's load and abuse tools (`attack` also tries your own proxy on the local network with `HEAT3D_ATTACK_LAN=1`); `proxy.rs` decides whom to believe about client addresses, `share.rs` holds the block list.
- Viewer: [`src/session`](https://github.com/Holdi601/3DHeat/tree/main/src/session): `client.ts` the connection, `shared.ts` the shared layers (`registerSharedDoc` adds one), `sessionFile.ts` the session file, `sessionOpen.ts` an opened file followed until its data, level and view are back (`dataFolder.ts` the remembered data folder, `levelRequest.ts` a level asked for by name).
- `node tools/smoke-session-sharemany.mjs` checks sharing many matches: the host loads a folder of matches (synthetic with capture zones, or `--data DIR`), members join over a bad line, one member's line drops in the middle of the download, and every member must end up with every match the host has - and, with the host showing one match stopped at a few times, the same objectives in the same places with the same zone owners. `--late` lets one more member join after the others have everything (it must get every match too, without the host being asked again); `--watch` logs every page's download, load and heap every 15 s and shows where a page that stops answering is stuck; `--edge --gpu` run the pages in Edge on the graphics card, as the app's WebView2 does.
- `node native/tools/probe-video-link.mjs --runs codec:transport:delay:loss[:rtx[:fec[:jitter[:block|dropfirst|dropfec|reorder|fecgoneMS]]]]` measures the video link in a headless Chromium against `video_bench` (a stand-in host with its own impairment): camera-to-picture time, frame gaps and freezes, the bitrate and the share of repair packets; `fec` is off, auto or a fixed rate (`0.25x2` sends each repair packet twice); `block` drops all UDP (the member must fall back to TCP and the host must report UDP blocked); `reorder` lets the jitter pass packets past each other; `--timeline 1` adds the browser's counters every 250 ms, `--watch 0` turns the page's key frame ask off. `HEAT3D_VIDEO_FEC=off|auto|rate` sets the app's repair packets by hand; `HEAT3D_VIDEO_OFF=keyfec,keyhold,twcc,fecresend,rtxcap` turns the host's key frame protection, held key frame asks, transport feedback loss, repair packets with resends and raised resend cap off, to compare. `node native/tools/probe-video-overlays.mjs --match <match> --levels <folder>` checks a real match through the app: the picture, the labels over it, and session pins and pointers set by the host and drawn on a following member's video (a viewer's own pin must be refused).
- `node tools/net-impair.mjs --listen PORT --target HOST:PORT [--delay MS] [--jitter MS] [--loss P] [--rto MS] [--burst P] [--mbit N]` is that bad line, for any probe (`impair()` from a script, with `drop(ms)` to cut every connection): delay and jitter, loss and reordering as a TCP reader sees them (the bytes held back, never lost or out of order), a bandwidth cap.
- `node tools/smoke-session-camera.mjs` checks that every camera stays its owner's, over a bad line (100 ms +-50 ms, 3 % loss by default): a host and two members, then one joining late, on dozens of matches; "follow me" (also as "enforce") is only asked; following, each camera input by hand (a fly key, a drag, the wheel, a double click, `Esc`, **Free camera**) frees the camera and it is not pulled back; a click does not; the host's unit follow in the replay moves nobody who does not follow the host, and a follower follows that unit itself and is freed from both by a key; the host switching modes; a connection drop; and each member's figures detailed from its own camera with its own detail distance (not shared). Needs the dev server (`APP`); the server comes from `tools/serve-bin.mjs` (`HEAT3D_SERVE_BIN`, else built from this checkout); exits 1 on any failure.
- `node tools/smoke-session-roles.mjs` checks roles and what travels, as colleagues use a session over the internet: a host and two members (a viewer, an elevated member) on a bad line, all on dozens of matches; a viewer changes nobody's view (also one forced onto the wire), nobody's camera follows unless they choose to and moving it breaks free, an elevated member's filter stays, a viewer's filters are read-only, rulers and the caster's moment show on every screen, and the bytes a second each way while it plays stay within a budget (`--budget-down`, `--budget-up`; the console's `window.__heat3dSession.client.traffic` counts them by message).
- `node tools/smoke-session.mjs` starts a server and 2 to 20 headless viewers, and tries every action in every role; with `--proxy` the members join through a reverse proxy on this machine (`tools/proxy-chain.mjs`, each member its own client address), as in a public session.
