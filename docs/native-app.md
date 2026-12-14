---
title: The native app
parent: "Reference"
nav_order: 20
---

# The native app

3DHeat also runs as a desktop app. It is the same viewer, with every feature of the browser version, in a window of its own. Behind it sits a native core that reads your files with every core of the machine and has the machine's whole memory to work with.

The app is new (Stage 2c of the native version). Today the core reads the files and, for Parquet tables, builds the whole dataset; the heat is drawn by the viewer in the window, from chunks the core packed. On Windows the app draws the 3D view itself by default, the native viewport (see [Native viewport](#native-viewport)).

## System requirements

| System | Requirement |
|---|---|
| Windows | Windows 10 (version 1809 or later) or 11, 64-bit, with the Microsoft Edge WebView2 runtime (the installer fetches it when missing), and a graphics card with a DirectX 12 driver |
| Linux | 64-bit, **a Wayland session**, and a Vulkan driver. X11 is not supported: the app refuses to start without `WAYLAND_DISPLAY`, and says so in a dialog |

## Downloads

Each release on the [releases page](https://github.com/Holdi601/3DHeat/releases) carries:

| File | What it is |
|---|---|
| `3DHeat_<version>_x64-setup.exe` | Windows: the app's installer (for the current user, no administrator rights) |
| `3DHeat_<version>_x64_en-US.msi` | Windows: the app as an MSI package, for managed installs |
| `3DHeat_<version>_amd64.AppImage` | Linux: the app in one file, with what it can bundle (WebKitGTK, the Vulkan loader); updates itself |
| `3DHeat_<version>_amd64.deb`, `3DHeat-<version>-1.x86_64.rpm` | Linux: the app as a package for apt (Debian, Ubuntu) or dnf/zypper (Fedora, openSUSE) |
| `3dheat-server-<version>-windows-x64.zip` | Windows: the headless server, portable (unpack and run) |
| `3dheat-server-<version>-linux-x64.tar.gz`, `...-linux-arm64.tar.gz` | Linux: the headless server, portable |
| `3dheat-server_<version>_amd64.deb`, `..._arm64.deb` | Linux: the headless server as a package, with a systemd unit installed **disabled** |
| `SHA256SUMS` | the SHA-256 of every file above |
| `*.sig`, `latest.json` | the updater's signatures and manifest |

Check a download with `sha256sum -c SHA256SUMS --ignore-missing` (Linux) or `Get-FileHash <file>` (Windows, compare with its line).

The server's packages hold the program and the web viewer it serves (`dist/`, beside the program; `/usr/share/3dheat/dist` in the .deb). The .deb's service (`3dheat.service`) runs as its own unprivileged user with its state in `/var/lib/3dheat`; its options go in `/etc/default/3dheat`, and it starts only after `sudo systemctl enable --now 3dheat`.

### As a container

`native/packaging/docker/` holds a `Dockerfile` for the server with the web viewer, and an example `compose.yaml`. The image runs as an unprivileged user (65532) on a read-only filesystem, keeps its state in the `/state` volume, and has a health check (`3dheat healthcheck`). It is not in a registry yet: build it from the repository root,

```
docker build -f native/packaging/docker/Dockerfile -t 3dheat-server:local .
HEAT3D_SESSION_PASSWORD=... docker compose -f native/packaging/docker/compose.yaml up -d
```

and take the Host address from `docker compose ... logs`. The release workflow builds the image for amd64 and arm64 and keeps it as a workflow artifact (`docker load < 3dheat-server-<version>-docker-<arch>.tar.gz`).

## What the installers check

| Where | Checked | When something is missing |
|---|---|---|
| Windows installer (NSIS) | 64-bit Windows 10 1809 or later | says so and installs nothing |
| | the WebView2 runtime | installs it (Microsoft's bootstrapper, embedded in the installer) |
| | the graphics card: a DirectX 12 device, Vulkan, the memory (`3dheat-app --check-requirements`, once the files are in place) | says what is missing, with the card maker's driver page. Drivers cannot be installed by 3DHeat |
| MSI | 64-bit Windows 10 or 11, the WebView2 runtime | as above; the card is checked at the first start |
| .deb and .rpm | WebKitGTK 4.1, GTK 3, the Vulkan loader (`libvulkan1` / `vulkan-loader`) as dependencies; Mesa's Vulkan drivers recommended | the package manager installs them |
| AppImage | bundles WebKitGTK and the Vulkan loader; the driver must be the system's | checked at the first start |

**The video's firewall rule.** Both Windows installers add the inbound rule *3DHeat video UDP* (UDP, any port, `3dheat-app.exe` of the install folder only), the same rule as the session panel's **Let video through the firewall** ([Multiplayer](multiplayer.md)), and their uninstallers remove it (only that program's). The setup program installs per user, so it asks for an administrator's OK once (`netsh` via `runas`; skipped when the rule is there, on updates and on silent installs; declined, the button remains); the MSI runs as administrator and adds it without a question (`WixQuietExec64`, failures ignored). Updates keep the rule. `installer/hooks.nsh`, `installer/requirements.wxs`; a test in `crates/server/src/firewall.rs` keeps them equal to the button's rule.

The Visual C++ runtime is linked into both programs (`3dheat-app.exe` and `3dheat.exe`), so no Visual C++ redistributable is needed; what they use besides is the Universal CRT, which Windows 10 and 11 ship. The release workflow checks this with `dumpbin /dependents`.

**The system check.** At its first start (once per version), the app checks the machine and opens its system check page when anything is missing: Windows and WebView2, or the Wayland session; the graphics card with DirectX 12 or Vulkan (a software-only Vulkan device counts as missing on Linux); the memory; and whether the window gets a WebGPU adapter. Each line says what was found, and **Fix** opens the page that fixes it: the card maker's driver page (NVIDIA, AMD, Intel), the WebView2 download, Windows Update, or the Linux notes below. Settings › **System check…** opens it again.

### Linux

The app runs on Wayland only (GNOME, KDE Plasma and most desktops offer a Wayland session at the login screen). It draws with Vulkan: install the loader and your card's Vulkan driver, for example `sudo apt install libvulkan1 mesa-vulkan-drivers` (Debian, Ubuntu) or `sudo dnf install vulkan-loader mesa-vulkan-drivers` (Fedora); NVIDIA's own driver brings its Vulkan driver with it. `vulkaninfo --summary` shows what the system offers.

**The server** checks what would stop it before it starts, and says so plainly: a port another program holds (`--port N` picks another), a port below 1024 that the user may not open, a `--bind` address that is not the machine's, `--cert`/`--key` files that are missing, unreadable or not PEM, and a `--web` folder without the web build.

## Updates

**The app asks before it updates.** It checks the releases on GitHub about 20 seconds after it starts and every six hours. When a newer version is out, a notice shows the version, an excerpt of its notes and three buttons: **Update now** (downloads it, checks its signature, installs it and starts again), **Later** (asks again at the next start), and **Skip this version** (not offered again; **Check now** in Settings offers it anyway).

With Settings › **Update automatically** on, the app updates without asking: it downloads the new version in the background, checks its signature, and installs it when the app closes, so a session in progress is never cut. The Windows installer and the AppImage update in place; a .deb or .rpm install is updated by the package manager, so there the notice opens the release page instead.

**Each version shows its own viewer.** After an update (or when an older and a newer copy of the app are used one after the other) the window always shows the viewer of the copy that is running; settings and the workspace stay. Every copy keeps the window on the same address, so the page's settings stay, and the window's web engine keeps one cache for all of them; the app therefore has the engine check each viewer file on every load (`Cache-Control: no-cache`) and tags it with the copy's build (`heat3d_session::web`), so a file another copy left in that cache is never used. Copies from before 2026-12-13 let the engine keep files for hours without asking, so when the window opens under another copy than last time (noted in `window-build.txt` in the app's data folder), it starts blank, the engine's disk cache is emptied, and then the viewer loads (Windows; `app-tauri/src/web_cache.rs`). Only that cache: settings, saved workspaces and stored data stay. `native/tools/probe-web-cache.mjs` and `probe-app-web-cache.mjs` check both in a real engine. The session server hands members' browsers the viewer the same way.

**The server asks too.** `3dheat serve` checks at start and every six hours, in the way the other 3DHeat tools do (one request to GitHub, the answer kept six hours, quiet when offline), and prints a notice: `[3dheat] 3DHeat 0.2.0 is out (this is 0.1.0). <release page>`. Then:

| Command | What it does |
|---|---|
| `3dheat --check-update` | says whether a newer release is out, with the first lines of its notes |
| `3dheat update` | asks `Update now? [Y/n]`, then updates the folder the program is in; `--yes` skips the question |
| `3dheat serve --auto-update` (or `"autoUpdate": true` in the server's `local.json`) | updates by itself when a newer release is out; the new version is used from the next start, so a running session is never cut |
| `3dheat serve --no-update-check` (or `"updateCheck": false`, or `HEAT3D_NO_UPDATE=1`) | no check at all |

Only the portable server (zip, tar.gz) updates itself. The .deb is updated by the package manager, and a container by its new image; for those there is only the notice.

**Signatures.** Every update is checked before it is installed: the app's updater and the server both verify the release's minisign signature (`.sig`) against the public key built into them, and refuse a package that does not match. The signatures are made on the maintainer's own machine; the private key is not on GitHub, not even as a secret. How a release comes about:

1. A version tag (or a manual run of the `release` workflow) builds every package above, unsigned, writes `SHA256SUMS`, and leaves everything in a **draft** release. The workflow never publishes.
2. The maintainer runs `native/tools/sign-release.ps1 -Tag v<version> -KeyFile <private key> -PasswordFile <password file>`: it downloads the draft, checks every file against `SHA256SUMS`, signs the Windows setup, the AppImage and the server archives, writes `latest.json` (the app updater's manifest: version, notes, and per platform the installer and its signature), and uploads those to the draft.
3. Publishing the draft (`gh release edit v<version> --draft=false`) is a separate, deliberate step. From then on the updaters offer the version.

The key pair is made once with `npx tauri signer generate -w <file>` (in `native/`); only its public half goes into the app (`plugins.updater.pubkey` in `tauri.conf.json`) and the server (`crates/server/src/update.rs`; a test keeps the two equal). Lose the private key and no update can be signed for the installed copies any more, so keep a backup of it offline.

## What the core does

When you pick or drop files, they open in the viewer as always. On Windows the viewer also hands them to the core, which then reads them in place:

| Format | What the core does |
|---|---|
| Parquet (and the tables in a `.3dheat` file) | reads the columns the load plan kept, one row group per core, with the row pre-filter applied while reading |
| CSV and other delimited text | scans the file in parallel pieces, with the row pre-filter and the row step |
| Tacview ACMI (text and zipped) | parses the recording |
| `.3dheat` | opens the container and reads its tables in place |

The core gives the viewer exactly what the viewer's own readers would have built. This is checked by tests that compare both on the same inputs. A file the core does not read (an unusual Parquet type, a file made inside the viewer) is read by the viewer as in the browser, and the console says why.

On Linux the viewer reads its files itself for now.

### Datasets built by the core

A load of Parquet tables (plain or in `.3dheat` files) goes further: the core builds the whole dataset, not just its columns. It merges the files, puts the rows in time order, measures the extent, builds the roster, the sessions and each row's lifetime, and packs the GPU chunks the engine draws from, all with every core. The viewer then takes over:

- **the columns**, without a copy: the core writes them into memory the window shares with it (WebView2 shared buffers), and from then on core and viewer read the same memory;
- **the GPU chunks**, already packed: the engine writes them to the GPU a slice a frame, as it does with its own, and gives each chunk's bytes back as soon as it is on the GPU;
- **columns left in the files** (the load plan's "read when needed"): the core reads them when the view asks, and keeps them; the viewer drops its copy when memory is short and asks again.

Past what the page holds the viewer keeps every k-th row (say every 2nd of 400 million on a machine with room for 200 million in the page): tracks, replay, picking and the analyses work on that copy, while the heat on the GPU draws every row. Filters reach every row too; their columns come from the core a chunk at a time. The difference split's column, the value weight, the route heat and the direction wedges work on the viewer's copy only for such a load, and are not drawn over all rows yet.

The core builds exactly what the viewer's own build would have: tests compare both on shared inputs (`native/vectors/build`), and the app's smoke run compares both in the app. The columns the viewer's build adds to a load (*Event type*, *Player or AI*, *Vehicle class*, *Target class* and the value columns, from an event, a vehicle name, a weapon, a cost or an AI flag) are worked out by the core too, over every row it holds: the page decides everything that depends on names and labels (the event taxonomy, the figure catalogue's classes, the cost tables) and sends it as a plan, per label or per distinct combination of labels ([`derivePlan.ts`](https://github.com/Holdi601/3DHeat/blob/main/src/data/derivePlan.ts)); the core runs the per-row passes (a weapon's first row its launch, a grenade's flights, one death a destruction, prices, fuel, totals) and adds the columns (`DeriveColumns`, `native/crates/core/src/derive.rs`). Tests hold both to the page's own build on shared tables (`native/vectors/derive`). A Tacview recording converted before its events were worked out has them found by the core as well (launches, hits, misses, kills, deaths, crashes, take-offs, landings, stops, rearms, ejections, spawns: the same finder as the viewer's [`acmiEvents.ts`](https://github.com/Holdi601/3DHeat/blob/main/src/data/acmiEvents.ts), in `native/crates/core/src/derive_acmi.rs`), and its weapons given to the units that launched them. Every other load is built by the core too (since 2026-12-12): CSV, Tacview, OCAP, the geo formats, ISO-8601 times, a file the core cannot open, a mix of formats. The viewer's worker still parses each file into its block, as in a browser, but does not merge them: each block goes to a build in the core as it is parsed (`BeginBuild`, `AppendBlock`, in parts of at most 32 MiB; in the window the page writes each part into memory the core shares with it for that, `ShareUpload`, as WebView2 uploads a request body at only about 25 MB/s), which merges them exactly as the viewer's build does (the same shared labels, the same columns filled in for files without them, the same `Source file` column and label ceiling) and finishes the dataset as it finishes a Parquet load (`FinishBuild`). A CSV file the core can open it reads into its block itself (`ScanCsvBlock`), so its rows never pass through the page; only ISO-8601 time labels come to the page once, to be read as the browser reads them. The page holds the blocks in flight (at most 256 MiB waiting) and then its copy, so such a load is judged against the machine too. Tests hold the core's build of the page's blocks to the page's own build (`native/vectors/build`, the CSV, Tacview, OCAP, ISO-8601 and mixed cases). Two differences remain: columns the load plan leaves to be read when needed are read with the rows (as in a browser load of these formats), and a Tacview or OCAP recording is parsed whole in the page before its block goes, so the page's peak is the largest single recording. Where a load goes is decided from the files and the mapping before the fit check (`buildPath`); `localStorage['heat3d.blockBuild'] = 'off'` builds these loads in the page again, held to the tab's 12 GB, for comparing. The console says which way a load went.

## Measured

On a 16-core PC (32 threads) with 61 GB of memory and an RTX 5080 (16 GB), on the synthetic 10-million-row tables of the row-ceiling probe (x, y, z, time, player, team; eight more measures left to be read when needed), while other work shared the machine (`native/tools/probe-native-load.mjs`, each load twice):

| Rows | Browser (Chromium tab) | App, the page building the dataset (Stage 2a) | App, the core building it (Stage 2c) |
|---|---|---|---|
| 100 million | 13 to 17 s, 8 GB | 19 s (42 s on the day the 2c numbers were taken), page 7 to 10 GB | **10 to 12 s** until every row is on the GPU, the dataset ready after 4.6 to 5.4 s; page 0.7 GB, core 3.9 to 5.4 GB at its peak and 0.85 GB after |
| 400 million | no result within 10 minutes (the tab's memory ceiling) | does not fit the page | **32 to 40 s** until all 400 million rows are on the GPU, the dataset ready after 16 to 19 s; page 0.6 GB, core 15 to 17.7 GB at its peak |
| 1 billion | | | not measured: it needs about 40 GB free, and the machine had about 20 |

The 400-million-row loads ran with the page's copy at 100 million rows (every 4th row, `heat3d.nativePageRows`), since the machine had only about 20 GB free; the default of 200 million adds about 3 GB of shared memory.

Frame times with the camera moving and the timeline playing, once loaded: p99 19 ms at 100 million rows, 21 to 23 ms at 400 million (p50 16.7 ms, the display's 60 Hz). Single frames of up to 69 ms happened on the shared machine, at 100 million rows as on the page's own path before.

The core's own share: at 100 million rows reading 2.1 s, merging 0.8 s, sorting 1.6 s, lifetimes 0.2 s; at 400 million reading 7 to 8 s, sorting 6.5 to 7 s. Alone (`heat3d-ingest --dataset`), 400 million rows build and pack in 18 s at a peak of 16 GB. What follows the build is the GPU upload: the engine writes the chunks a slice a frame, about 0.3 to 0.5 GB/s, so that no frame waits for it, while the chunks already there draw.

"Page" is the window's own memory (its private bytes). The columns the page took over are in memory it shares with the core, counted once, in neither; at 100 million rows that is about 3 GB. Every row's chunk bytes are given back as soon as they are on the GPU.

Moving bytes from the core into the page: about 0.6 GB/s through the app's loopback server, 1.1 to 1.3 GB/s through WebView2 shared memory (what the app uses for columns and chunks), 0.1 GB/s through a custom URL scheme. A shared buffer holds at most 2 GiB, so the page's copy stops at 536 million rows (a column of 4 bytes a row in one buffer) whatever the memory.

What limits a load now: the core's memory (about 40 bytes a row at its peak), and the GPU budget (12 bytes a row of chunks), both of them what the machine has free (see below). The page no longer does.

## Native viewport

Settings > **Native viewport** lets the app draw the 3D view itself instead of the page. It is on by default on Windows (since 2026-11-28: every mode the page's engine draws is drawn natively, and the parity probe finds the same heat and pictures), off by default on Linux, and a change applies when the window loads again (the setting offers **Reload now**). On Linux it is built (Wayland: the app draws into a surface of its own below the page) but not tried on a real desktop yet; if it does not start there, the page draws as before. If the native viewport hits a graphics error while it runs (the device lost, its thread gone), the page's engine takes over at once with the data, view and settings kept, and a notice says so. A surface that cannot be set up again within 8 s counts as such an error too, and so does a viewport that answers no frame for 25 s; a takeover that does not finish within 10 s tries the next engine. If the window's page itself crashes or runs out of memory, the app loads it again (at most 4 times in 10 minutes) and the workspace comes back with its files ([Problem reports](crash-reports.md#your-workspace-after-a-crash-or-reload)).

**Start.** The window and its panels show about a second after the app starts; the viewport makes its graphics pipelines side by side on several cores and draws about 2 s after the start (measured 1.8-2.6 s, 3 starts). Until 2026-12-05 it took 40-45 s: DirectX 12's shader compiler unrolled the zero-fill of one heat shader's workgroup memory (2,816 words) and spent 41 s on it; that shader now clears its own memory.

With it on, the window has two layers. The app's own renderer draws into the window with the graphics card's native interface (DirectX 12 on Windows, with Vulkan as the fallback; Vulkan on Linux), and the page lies on top of it, transparent where the view is. Every panel, button and label is still the page, and the page still gets every click, drag and key: it moves the camera as before and sends each frame to the app, with the camera, the heat settings, the filters, the time window and the mode in it. The app draws that frame with the very shaders the page's WebGPU engine runs (the same WGSL, compiled by wgpu instead of the browser), so the picture is the same.

The rows of a load the core built go to the graphics card straight from the core: nothing of them passes through the page. A load the page built (CSV, Tacview, a mixed selection) is packed by the page and handed over chunk by chunk.

What the preview draws:

- the heat as points, binned on the GPU or splatted exactly as the web engine decides, in plain heat, team colours and the difference (by group, or split by a column), and heat weighed by a value column
- filters (any number, folded into one bit a row on the GPU; changing one moves no rows), the time window, lifetimes and their fade, the slice and the distance cut
- the accumulation across frames, the colour ramp, the floor and the response curve; the exposure reads the native heat, of the frame the page has just sent and only once the whole load is drawn, so a load's first exposure is the web engine's
- a model level's ground (the mesh, relief, contours and its colours), its water, its structures as see-through shells with their edges, the grid and the axes
- the heat dimmed behind walls as on the web: the structures' depth sealed into the scene's, three peeled layers behind the nearest wall so each wall in front of a row dims it again, and the nearest structure surface of its own so points behind the terrain can be cut while walls are looked through
- line heat (each route's segments, with playback's moving head and fading tail), the wedges that turn each row's heat along its bearing, the direction field's arrows and streamlines over the heat, and the difference as a rate map
- the heat as Paint (on the ground and the buildings), as a Cloud and as Bars ("Show the heat as"; the bars folded and listed on the GPU and drawn indirect, as on the web): the grid in the world built a slice of rows a frame, folded and shown in the app with the same shaders, the first field fading in over the spots, the cloud's densest values metered for the exposure
- the box replay: units as their figures (each model sent to the app once, a slice a frame, then drawn instanced from the frame's positions; a game model from a model pack with its textures, its atlas sent a slice a frame too and drawn with once whole - 2,000 DCS or War Thunder pack units in the app on an RTX 5080: following one at 14 m and 60 m and from far above, presents p99 20-23 ms, at most 28 ms, the viewport's GPU 2-4 ms) or as cubes with their look lines, the weapons and effects drawn on the figures, the far-off symbols, the trails, and the ruler's and probe's lines
- the objectives' marks on the ground, under the units or over the picture, the capture zones' discs, and the other lines drawn over the finished picture (the mass analysis' places, the movement analysis' maneuvers)
- a level layout's spawn marks with their lines to their owners, and the volumes' outlines where they cut the level
- the engagement ranges: the shells, cut where each unit's line of sight ends (its views taken from a model level, a few faces a frame), and the ground it sees within reach
- the tactical display (the glow, glowing edges, height lines and the measuring grid read from the depth, scan lines, colour fringes, vignette, grain, fog, tint and the cut's flash: the same screen pass as the web engine) and depth of field
- large recordings (3,000 units or more, or a figure overlay of 1,000 figures or more) placed on the graphics card: their tracks sent to the app once, then every frame one pass places every unit at the playhead and each model is drawn once for all units that use it, with no work per unit on the processor; with labels or the 2D map on, the page works out where each unit is as the pass does (every frame for the units whose labels show, the rest in turn, about 600 a frame), never reading anything back from the card

Heat painted on surfaces and heat as a volume cloud are drawn too, and lines of sight are taken from the level and its world tiles as on the web. The heat under the cursor is read from the viewport.

A big level (over about 260,000 triangles in its ground, structures or water) is split into cells over the ground, and only the cells in view are drawn. Each cell also keeps coarser copies of itself, its corners snapped together on grids of twice, four times... its own triangle size. On a textured level (the War Thunder maps) corners join only where their places in the texture run on smoothly; corners on a texture seam stay where they are in every copy, so no triangle stretches across the texture and no crack opens along a seam. A far cell is drawn from the coarsest copy that moves no corner more than three quarters of a pixel on screen and no more than half a heat sprite in the world, so the picture and the heat's hiding behind the ground stay the full level's. A 10-million-triangle DCS theatre seen whole costs about a third of what it did. `HEAT3D_VIEWPORT_LOD=off` draws every cell whole, `HEAT3D_VIEWPORT_CELLS=off` the level whole.

Measured on the PC above (`native/tools/probe-native-viewport.mjs`: the same app and the same load, once with the page's WebGPU engine, once with the native viewport), 10 million rows of the synthetic row-ceiling table, while another 3D program shared the graphics card:

| | Web engine (WebView2) | Native viewport |
|---|---|---|
| Heat field after converging (plain, team colours, a filter, a time window) | | identical: p50, p90 and p99 of the lit texels within 0.01 %, SSIM 1.000 |
| The picture | | 0.1/255 apart on average, 0.4 % of pixels by more than 8/255 (line edges) |
| Until every row is on the GPU | 1.3 s | 1.1 to 2.4 s |
| Frames with the camera turning and the timeline playing (p50 / p99 / max) | 16.7 / 17.3 / 17.9 ms | the page 16.7 / 18.1 / 19.2 ms, the viewport's presents 16.6 / 19.2 / 22.8 ms (DX12) and 16.8 / 23.4 / 24.4 ms (Vulkan), none past 25 ms |

**Render video** (Camera path & render) works the same with the preview on: same panel, same file types (MP4, MKV, WebM), same sizes, every frame still exact. The app draws each frame of the path, reads the picture back into a small ring of buffers on the graphics card (the view keeps drawing while a picture is on its way) and hands it to the page in shared memory; the page encodes it as before. Measured with `native/tools/probe-native-record.mjs` (10 million rows, 2 s at 30 fps): 1080p took 4.9 s on both engines, each picture back in 24-27 ms (web 31-37 ms); the app's view thread was busy at most 3.9 ms between two presents while it rendered; the native file is 0.9-1.4/255 per pixel from the web engine's file of the same path (H.264 or VP9 at 16 Mbit/s on both).

**Large levels.** Everything large the page hands the view - a level's mesh and texture, the chunks of a load the page built, filter columns - goes over in WebView2 shared memory on Windows (from 1 MB up, in buffers of up to 256 MB): the page writes the bytes into a buffer the app made and tells the app it is full. Through the app's command channel WebView2 moves only about 30 MB/s and holds up the whole window meanwhile (input, other requests), so a 180 MB level froze the window for tens of seconds, and sometimes for good. Measured on a 17-match load with its level picked automatically (180 MB, 1.5 million triangles): the level is drawn about 3 s after the matches, with no pause of the page. Elsewhere (Linux) the command channel still carries them, in 4 MB parts. Unit models' meshes and their texture atlases, and the slices of the GPU tracks' store, go the same way from 128 KB up, each slice in a buffer of its own: through the command channel a megabyte of an arriving model's mesh and a megabyte of its atlas each frame held the page 60-70 ms a frame for as long as models came in (40 War Thunder models), and a 4 MB slice of the tracks' store over 100 ms. An app from before this takes them through the command channel as before.

**The objectives' marks travel once.** A battle's objective marks laid on the ground and over the picture are big arrays (tens of megabytes on a large level), made anew whenever their colours change - a zone changes hands, or the timeline moves into another battle with the sides the other way round. The page no longer sends them whole each time: their points go once, keyed by their content, a few megabytes a frame, and the viewport keeps up to six such sets until the page lets one go; after that an array is its points' key and its colours as runs of one colour, a few kilobytes. A battle seen before, or the same marks in other colours, costs no resend; until the points of new marks are all in (about ten frames for 1.6 million vertices), the previous marks stay drawn. The lines under the units are sent as their colours alone when only their colours change. Small arrays (under 256 KB) go whole, as before.

**Labels are drawn by the viewport.** Everything the page places in the world - unit, player and objective labels, markers, measurement and drawing labels, route handles, the session members' cursors and views, the cockpit HUD's pitch ladder - is drawn by the viewport, in the same picture as the world and with the camera that picture is drawn with, so a label stays on its point in every presented frame on every screen. The page still lays each one out (text, fonts, boxes, colours, fading, decluttering, what is hidden behind the ground) and hides its own copy (it stays there for the pointer); it sends the viewport a world point per label and where the label sits from it on screen. Glyphs are drawn once by the page, white, at the screen's own pixel size, into an atlas the viewport keeps: only new glyphs and pictures travel, the places every frame. The replay's unit labels have no element on the page at all: the page sends their words, and reads the look of each kind of label (box, colours, font) once from a hidden sample of it. A label's look, its boxes and glyphs, goes to the viewport once and is kept there; a frame then sends only which look goes where (20 bytes a label), and a look not used for ten seconds is let go. New labels take at most 4 ms of a frame, the rest coming in the frames after (a label whose words changed keeps its old look until then), and the glyphs of the units' names are drawn in the page's idle time before the labels are first shown. Pieces too intricate to rebuild from boxes, lines and text (icons, small charts) are sent as pictures. The viewport no longer waits for the page before it presents: it shows each picture as soon as it is drawn. Measured with the window's own frames grabbed (Windows.Graphics.Capture) while the camera sweeps a page marker anchored as a label and a marker drawn by the viewport at the same point, 17 War Thunder matches and their level loaded: on the 60 Hz screen the two are 0.6 px apart at the median and at most 1.2 px (labels drawn by the page: 14 px median, 27 px at the 99th percentile, up to 46 px), on a 144 Hz screen at most 1.1 px (page: 13-14 px median, up to 35 px); no frame a step apart, where the page's labels were in 49-79 % of the frames. The viewport's own time per present while the camera orbits that load is 2 ms at the median and 3-5 ms at the 99th percentile (with the page's labels and held pictures: 16-41 ms); a present that came late was a wait for the page's next frame, which the viewport's own clock now fills (below). Left on the page, as they are fixed to the screen or the pointer: panels and cards, tooltips, the compass, the caster view's dimming, the volume signs' panels, the boxes of a drag, and the labels over a member's video. In the browser the page draws everything, as before. `heat3d.nativeLabels` = `off` in the page's local storage (or `?nativeLabels=off`) lets the page draw its labels again, with pictures held for them as before (below).

**The viewport keeps its own clock.** When the page's next frame is late while the camera moves (a slow page frame, or its packet held up on the way), the viewport does not wait: a frame interval and a quarter after its last picture it draws the last scene again with the camera carried on to now, by the camera's last step between the page's frames and the page's own frame clock, which each frame now carries with its projection. A frame or two in which the camera stood (a mouse read less often than the screen refreshes) does not stop it. The labels are placed by the camera of the picture drawn, so they stay on their points in these pictures too. The page's next frame takes over as it comes. Only the camera moves in such a picture; what the page moves itself (the units on the timeline) waits for the page. The viewport carries the camera at most 100 ms past the page's last frame, only where the scene's heat starts over each frame (no accumulation, no world heat being stamped), and only while the GPU keeps up. `HEAT3D_VIEWPORT_CLOCK=off` turns it off, and `viewport_times` counts its pictures and why one was not drawn. Measured with 17 War Thunder matches and their level, the camera orbiting for 480 frames, the window shown on the primary screen and on the 144 Hz screen (the page drew at 144 Hz on both), 4 runs each: presents p50 6.9 ms, p99 9.4-18 ms, at most 21 ms, none over 25 ms; in the run with a 42 ms page frame, 22 pictures of the viewport's own filled it. Without it, 6 runs: p99 10-22 ms, single presents of 43-53 ms. Before the objectives' lines stopped travelling with every frame, presents were at p99 45-63 ms.

**Frames go their own way.** A Tauri command reaches the app through the WebView (on Windows a request WebView2 hands over on the window's UI thread), and WebView2 moves a request's body at about 30 MB/s. A frame with the figures' weapons, fires and hit marks carries 1-2 MB, so during playback and scrubbing the frames queued behind each other: the viewport got them up to 280 ms after the page sent them, and the page skipped up to half its frames meanwhile. The page therefore sends its frame packets to the app over a WebSocket on the machine's own loopback, opened from a worker of its own (owned by the page's busy main thread, the socket moved a frame at 10 MB/s), at 120-150 MB/s, read on a thread of the app's own straight into the viewport's queue, in the order sent; the app tells only this window's page the address, with a key checked against the page's origin. Meshes, the tracks and levels stay on the commands (behind them a frame would wait for seconds). The figures' triangles go as their points and colour runs where their colours come in long runs (1.5 MB a playing frame became 0.9 MB), and otherwise (the weapons' shell bursts and smoke, lit and fading from vertex to vertex: up to 100 thousand vertices a frame while scrubbing) as their points and a byte per colour channel, 16 bytes a vertex instead of 28. Measured with 17 War Thunder matches and their level on the 144 Hz screen, 3 runs against 2 over the commands: playback presents p99 10-17 ms, at most 29 ms (commands: p99 23-31, up to 53 ms), every frame sent (commands: 6 in 10), a frame's round trip p99 11-16 ms (36-62); orbiting unchanged (p99 9-11 ms); scrubbing p99 46-66 ms (117-120 ms), what remained being the page's own frames at the first seeks (up to 215 ms of the page's own work), not the way. With the page's first-seek work taken off its frames ([Timeline](timeline.md#why-a-jump-does-not-hold-the-view)), scrubbing presents p99 27-31 ms, at most 35-48 ms (3 runs, none over 50 ms); the page's frames p99 21-28 ms. With the weapons' triangles in byte colours a scrubbing frame carries 1.3 MB (p99 2.4 MB; before 2.2 and 4.2 MB) and reaches the app within 5 ms (p99; before 18 ms); scrubbing presents p99 27-39 ms against 33-35 ms before, measured while other work held about four of the machine's cores, which also slowed the page's frames in orbit and playback; p99 under 25 ms is not reached yet. Work spread over frames (the motion model after a load) takes only what the page's own frame work leaves of 13 ms ([Timeline](timeline.md#why-a-jump-does-not-hold-the-view)): in the first 10 s after loading, scrubbing, the page's frames missed the refresh 2-7 times in 600 (before: 10-28), measured with the window hidden while other work held about four cores; presents there p99 27-28 ms (before 27-30). The 105 ms present seen once at the start of playback was such a wait: from the first playing frame each frame carries the figures' triangles. Each frame packet is copied into a buffer the worker gave back once the app answered the frame before, not into a new one (a new half-megabyte array a frame, 60 MB a second at 144 Hz, made the page stop for garbage collection for 15-25 ms now and then while scrubbing); figure meshes the viewport no longer needs are let go a few a frame (hundreds at once held one frame for 70 ms). `HEAT3D_VIEWPORT_CHANNEL=off` (or `heat3d.viewportChannel` = `off` in the page's local storage, `?viewportChannel=off`) keeps the frames on the commands; the page falls back to them by itself when the socket does not open or closes, and sends the frames not yet answered again. `viewport_times` lists for each frame when the page sent it, when the app took it in, when the viewport received it and which way it came (`transit`), and the presents' times (`presentAt`); with `HEAT3D_UI_WATCH=1` also how long the window's UI thread was held and by which commands (`ui`).

**Each frame on the page's beat.** Taken apart a present at a time (`viewport_times` `steps`: the wait for the page's packet, decoding it, the image's acquire, the encode, the present call; `transit` now also has when each packet's frame began), the time between the page's frames and the viewport's presents was not lost in the app: the packet's way in (p99 1-3 ms), its decode (p99 1-3 ms), the acquire (0.1 ms) and the encode (p99 2-4 ms) together stay under 5 ms. A long present was a packet that left the page late: the page sends its frame's packet once its own work for the frame is done (the frame, the slices of background work it leaves room for, the layers' labels), 8-13 ms after the frame began and now and then 20-30 ms, so the packets came 16.7 ms apart on average but 25-30 ms apart after a frame whose work ran long (and 5-10 ms apart after it). Counted by its timestamps, the page's own frames stayed at 16.8 ms. The viewport can present each page frame a fixed time after its frame began (the page's clock in the packet): the time 95 % of the last second's frames reached it by, at most 10 ms more than the quickest. A frame drawn before then waits for it; a later one is presented at once; the viewport's own pictures (its clock, above) are not held. Measured with 17 matches it gave fewer presents over 25 ms (16 against 22 over a run) but no better scrubbing, and it holds each frame 1-4 ms, so it stays off: `HEAT3D_VIEWPORT_PACE=on` turns it on, a number from 0.5 to 1 sets the share of frames waited for. What spreads the presents while scrubbing is the packets' size (below).

**What a scrubbing frame sends.** Scrubbing 17 matches, a packet was 1.3 MB, and one that size took 4-20 ms to reach the viewport. Nearly all of it was the scene's own lines and triangles, made anew every frame: the weapons' tracers, smoke and bursts (more than half), the hit marks on the units (a quarter) and the trails (a sixth). Two of them now go smaller:

- *The bursts as instances.* A burst, fireball or puff of smoke was a ball of 504 vertices; it is now one instance (16 floats) of a ball mesh the viewport has, drawn with the figures (`weapons.ts` `ballMesh`), the same triangles in the same colours.
- *Trails kept in the viewport.* A unit's trail was its curve over the last seconds, two vertices a segment, sent whole though only its newest end and its fading had changed. Now the viewport keeps each unit's trail points (where, when, and whether it joins the point before) and works out the fading from the time itself (`trailkeep.rs`); each packet brings per unit the points finished since the last one, how many old ones to let go, and the few points up to the playhead (`keptTrails.ts`). A trail's points are the motion curve's, each stretch between two samples cut into equal steps, so a finished stretch never goes again. The page mirrors what the viewport holds, so a packet dropped before it went changes nothing; a unit played backwards or jumped past its trail is sent again whole, as are all of them to a viewport made again. The browser draws the trails as before.

**Pictures held for the page's labels (with native labels off).** The page draws its own layers over the view. The compositor shows the page's frames and the viewport's pictures each on their own clock, so a picture presented as soon as it was drawn could show an older camera than the labels over it (flying forward, the labels had already moved while the level behind still showed the old view, worst under a big load). On Windows the viewport therefore holds each picture it draws: once the graphics card has finished it, its number goes into a few words of memory the page reads directly (WebView2 shared memory). At its next frame the page places every layer by that picture's camera and names the picture in the packet it sends, and the viewport presents it the moment that arrives, so both change on the same display refresh. While the viewport is slow, the labels wait for it rather than run ahead. A picture with no new camera is shown at once; one the page never names (the page gone quiet) after a quarter of a second. `HEAT3D_VIEWPORT_SYNC=off` presents as drawn.

The viewport presents each of the page's frames as it comes (mailbox), so the page's clock paces the view. With vsync of its own (Fifo) it fell into the 14/21 ms beat of this PC's mixed 60 and 144 Hz screens, and under Vulkan held a frame for four refreshes now and then. At 100 million rows both engines draw the same heat (fields equal, pictures 0.1-0.2/255 apart); the app loads them in 6.1 s against the page's 8.3 s. At 200 million rows Vulkan lost its device at the first heat frame on this PC, so Windows now starts on DirectX 12, which draws them with the viewport's presents at p99 22 ms. The viewport reports its own GPU time per frame and for the heat, and the page's sprite cap and heat level steer by it, as they do by the browser's GPU timer on the web.

## Memory budget

The app budgets what the machine has free, not a fixed share of it, and reads it again every five seconds:

| | What the app reads | The budget |
|---|---|---|
| Graphics card | Windows: the OS's budget for one program (DXGI `QueryVideoMemoryInfo`), and what every program and the app itself hold on the card (the "GPU Adapter Memory" and "GPU Process Memory" counters). Linux: the Vulkan driver's budget (`VK_EXT_memory_budget`), else the card's size | the card, or the OS's budget where lower, less what other programs hold, less 1 GB or 5 % of the card (whichever is more), less what the app holds besides its rows (the level, the render targets) |
| System memory | installed, and available now | what is free less 5 % of the machine (at least 2 GB, at most 4 GB); the rows already loaded count as free |

A budget you left at the detected figure follows the machine; one you chose under Resource budgets stays. The GPU figure the system allows now caps either: when another program takes memory on the card, the budget drops within seconds, and the app gives rows back, one chunk at a time between frames (the least recently drawn first: those outside the time window, then the latest), never in a frame. Those rows then show as not resident, as for a load larger than the budget; loading again brings them back. A choice above what the system allows applies again once the other program gives its memory back.

The page's copy of a load the core built follows free memory too: about 30 bytes a row for the page beside about 40 for the core, within the 12 GB of arrays a page holds and at most 536 million rows (one 2 GiB buffer of a 4-byte column; until 2026-12-13 at most 200 million). `heat3d.nativePageRows` sets it by hand.

The Memory panel shows the reading: the card, what the system allows, what other programs and 3DHeat hold, what is kept free, what the rows may use, the system memory, and how long ago it was read. In the browser the dev server reports the system memory and the card's size once; Re-detect reads them again.

## Letting others in: `3dheat serve`

The app and the browser version host multiplayer sessions with one server, `3dheat serve` ([Multiplayer](multiplayer.md)). It serves the web viewer, runs the session, and answers the native core's data API at `/v1`, so a session's browsers read the host's shared data through the host's core:

```
3dheat serve --web dist --password-env HEAT3D_SESSION_PASSWORD     # headless (built from native/crates/server)
3dheat-app serve --password-env HEAT3D_SESSION_PASSWORD            # the same, from the installed app
3dheat-app --host --password-env HEAT3D_SESSION_PASSWORD           # the app's window, and a session beside it
```

Beside the window, the session uses the same core as the window: what the host loaded, the session can serve. A browser from another machine can only use files the host shared, never name a path on the host.

Without any of these the app is self-contained: everything it needs starts with it, in the background, nothing to run first. The window's own loopback server (the viewer, the core's data API at `/v1`, the levels folder's catalogue at `/__heat3d/catalog`, its unit models at `/__heat3d/model-pack` and unit catalogues at `/__heat3d/unit-catalogs`, the Extractors panel's route with its regular look for new content, the Library's catalogue) starts before the window and listens again at the same address should it ever stop. It takes the same port as at the last start where that is free (noted in `<data>\window-port.txt`), so the window's origin and the settings the page saved stay. The viewer it serves is the one the app bundles (`web\` beside the program), else a `dist\` folder beside it. The levels folder is the one the user picked at the first start or under Settings ([Levels](levels.md#where-the-maps-come-from)); the unit models go to the page as the packs hold them, and the page builds their figures itself (the browser's server converts them first), with the same levels of detail. The session the app hosts by itself ([Multiplayer](multiplayer.md#host-from-the-desktop-app)) starts a moment after the window, on this PC only until the host invites people; its network gateway runs as a locked-down process of its own, started again by the server should it end, and the server itself is started again by the app should it stop (`native/crates/app-tauri/src/hosting.rs`), each time said in the session panel.

## The Library

`3dheat-app --library` opens the Library in a window of its own (the Start menu entry **3DHeat Library**); in the viewer, the Library button at the top of the side panel opens it over the view. It catalogues your replays, recordings, matches and levels, converts them with the installed converters, and opens them in 3DHeat: [The Library](library.md).

## For developers

Everything lives in `native/`, a Rust workspace:

| Crate | What it is |
|---|---|
| `crates/proto` | the protocol between a viewer and a core (`proto/heat3d/v1/heat3d.proto`), generated for Rust at build time; `npm run proto` in `native/` generates the TypeScript side into `src/data/native/gen` |
| `crates/core` | the readers, the parallel sort, the dataset build (`build.rs`: everything the viewer's build does after reading), the built datasets held by handle (`dataset.rs`: columns, chunks packed on request, columns read on demand), and the request handler. No Tauri in it. `cargo test -p heat3d-core` |
| `crates/library` | the Library ([The Library](library.md)): the SQLite catalogue of replays, recordings, matches and levels, the scanner and metadata readers, thumbnails, and the conversion queue that runs the installed converters. `cargo test -p heat3d-library` |
| `crates/session` | the multiplayer session server (roles, waiting room, presence, the shared layers' op log); its messages are in `proto/heat3d/session/v1` |
| `crates/server` | the data API over HTTP and WebSocket, the window's loopback server, and `3dheat serve` (session plus data API, headless) |
| `crates/app-tauri` | the desktop app (`3DHeat`), a thin layer: the window, loaded from its own loopback server (`/v1` with a key only the window gets), the file handover, and the server embedded |
| `crates/viewport` | the native viewport: the web engine's WGSL on wgpu (DX12 then Vulkan on Windows, Vulkan on Linux), fed one packet a frame by the page (`src/render/native/framePacket.ts`) and the rows straight from the core. The shaders and the packet's layout are exported from the TypeScript (`src/render/native/shaderExport.ts`; after a shader change `UPDATE_WGSL=1 npx vitest run src/render/native/shaderExport.test.ts`), and `cargo test -p heat3d-viewport` checks naga compiles every one; its `gpu_smoke` test draws a frame offscreen on whatever GPU there is, and on lavapipe (Mesa's software Vulkan) in the Linux CI job |

`vectors/` holds test inputs both sides are held to: `.3dheat` files read by the TypeScript and the Rust reader (`container/`), and Parquet loads built by the viewer's build and by the core's (`build/`: `node native/vectors/make-build-vectors.mjs` makes the files, `UPDATE_VECTORS=1 npx vitest run src/data/native/buildVectors.test.ts` writes what the viewer builds of them, `cargo test -p heat3d-core --test build_vectors` checks the core against it).

Building:

```
npm ci && (cd native && npm ci && npm run icons)
cd native && npx tauri build
```

The installers land in `target/release/bundle/` (NSIS and MSI on Windows, AppImage, deb and rpm on Linux). The server's packages: `bash native/packaging/server-package.sh <version> <windows-x64|linux-x64|linux-arm64> <program> dist <out folder>`. `.github/workflows/release.yml` builds all of them on a version tag, and the container image, into a draft release (see Updates). `node native/tools/smoke-shell.mjs` starts the built app (`3dheat-app.exe` in the build folder), picks a synthetic Parquet file, loads it through the core and checks that the heat draws, then builds two of the shared vectors' loads both ways (core and viewer) and checks every column is the same. `node native/tools/probe-native-load.mjs --dir <row-ceiling folder> --rows 100,400` measures loads in the app: time until every row is on the GPU, the page's and the core's memory, and frame times under camera motion with the timeline playing (`--path page` for the viewer building the dataset, as before). `node tools/smoke-app-levels.mjs` checks the first-start levels folder welcome and the unit-model routes on a synthetic folder (`--only real --levels <folder> --match <file>` loads a real match too); with `HEAT3D_IPC_STATS=1` the app writes every five seconds which calls the page made into it and how many bytes they carried, the frame packet's sections apart. A probe that times the page in the app should drive it over the DevTools protocol without its Network domain (Playwright's `connectOverCDP` turns it on): with it on, WebView2 copies every command's body and socket message to the probe, its browser process saturates and the frames' timings are the probe's own.
