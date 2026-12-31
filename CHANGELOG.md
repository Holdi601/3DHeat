# Changelog

What changed for people who use the viewer, newest first. The format follows [Keep a Changelog](https://keepachangelog.com/). Releases of the app are tagged `v<version>`; the sections before them are dated.

## Unreleased

- **Suspicious play, the newest CS2 matches:** a shot fired right after being hit no longer counts as going elsewhere than the view. With 3DHeat-CS2 1.15.0 the newest matches are checked for silent aim and fake angles again; convert them again for it.
- **Who sits in the vehicle:** a vehicle's card lists the people in it with their seats, a person's card says what they sit in and with whom; click a name to go there. Arma 3 (the file names no seats), Squad and, with the next converter, Arma Reforger. Who rides is drawn in the vehicle and no longer runs beside it at 90 km/h.
- **Damage window, plainer:** hits, fires and floods are counted apart (*83 hits, 5 fires, 1 flood*), one enemy is one line, equal modules share a line, and parts, rounds and vehicles have the names people use. Squad shows fires and how much each hit took.
- **Big Arma 3 missions:** the **Damage** window of a mission with millions of moments no longer stays at *Reading the damage* for a minute. A gun on a vehicle reads *M2 [M2 Ball] on M1240* instead of the file's nested brackets.
- **Arma Reforger, vehicles that were hit:** each hit and each repair counted as a short death of the vehicle. Now only its end does.
- **Unit card:** the name is readable at every width, values a recording does not hold are left out instead of shown as a dash, a Squad soldier's card names the vehicle they are in now.
- **App, a map that stayed invisible:** in the app's own 3D view, a map that was ready only after the heat had settled showed nothing until you moved the view. It appears by itself now.
- **Race analysis, playing laps costs far less:** the driven lines and the coloured track are built and sent to the graphics card once, when a lap, a map or a setting changes, not again for every picture. **Find my best lap** also takes a rally run, from the start to the finish of a stage, when your lap tool knows the game. For a rally run it says what it cannot know: which tyres were fitted, what the crew weighs, how much slower a wet road is, and that damage is not counted. A lap tool can now also learn from your laps alone and find a best lap in every racing game, without the game's files.
- **Forza laps from FH Companion are whole laps again:** a lap that went on over the line into the next one was marked partial, so the fastest lap and **Find my best lap** left it out.
- **Find what stands out, for every kind of game:** it now also says what the winners of the fights had that the losers had not (higher, faster, a teammate near, ahead in level or money), which weapons hit more often than the others and from how near, what a skill or gadget brings, whether objectives fall right after a won fight, and which side wins at which site. In one match also: who took the objectives, since when a side was ahead for good, and in a mission how many suspects were taken alive. Every number is counted twice, as before, and too few matches are said to be too few.
- **Find what stands out, easier to read:** each line has its comparison (*The other weapons hit with 25%*) or none; how sure it is stands on a line only where it is less than very likely; sides are called what a reader calls them (*Red*, *Suspect*), not *red* or *2*.
- **Ask begins with questions your data can answer:** weapons, places and sides in a shooter, heroes and objectives in a hero game, missiles in a flight, arrests in a mission. With laps loaded it answers where you lose time, who brakes later and what to practise first, and shows the corner.
- **Race analysis, corners told apart again:** one lap that ended half way round or crawled after a spin merged corners into one for all laps. Monza has its corners back, and a lap is no longer judged at a corner it was not driven through.
- **Dota 2 and Deadlock, kills told with their victims:** the caster and the match story took each hero's life for a round of its own and lost who killed whom.
- **What stands out comes sooner:** a few thousand kills spread over open ground took seconds to search; now a fraction of one.
- **What killed me:** when a unit is dead, its card says in one sentence what did it: which part was hit, by whom, with what, from how far and how long after the first hit. It says only what the recording holds, in every game with kills.
- **World of Warships, fires and floods:** the **Damage** window lists each with its place on the ship, how long it lasted, what it did and who caused it. Floods show their place now, and with two fires at once each has its own damage.
- **World of Tanks, damage counted right:** a shell counted twice for the tank it hit and three times for the one that fired it. Replays converted with World of Tanks tools 0.8 also say for your own tank when a track was off and which parts and crew were hit.
- **Ready or Not, damage:** the **Damage** window names who shot and how much it did.
- **Speeds are right in every game:** a ship showed 336 kt because the place where its shells landed was taken for its own, and World of Warships ships read about two and a half times too fast. Ships now show the knots the game shows, distances to them and the map's scale the game's kilometres. In every game a respawn or a teleport no longer counts as a move at thousands of km/h, and World of Tanks distances are no longer halved.
- **Sessions, everyone sees the same again:** what came lately is now part of the shared view: near misses, the groups in Compare, "only what is inside the areas", a second round laid over, the debrief, open roofs and how people are drawn, and which values the labels show. A filter on a column another member has not read yet arrives there too instead of getting lost for everyone, a split means the same values for all, and a chart changed in the Charts bar no longer stands there twice for the others. Areas and charts that someone drags glide on your screen. A very long filter or list of matches no longer cuts the line. Ask, reports, ratings and your window layout stay yours ([Multiplayer](docs/multiplayer.md)).
- **Joining a friend, easier:** in the app, paste the invite link (or the whole message) at the top of the session panel; there is no need to end your own session first. A link opened in the browser asks for your name only. You are told when the host ended the session or has closed 3DHeat, when a link is used up (it said "Wrong password"), and as the host who is knocking, also with the panel closed. When the host shares nothing, the line says so for the recording too, not only for the map. Links for your home network explain the browser's warning, as links for the internet did.
- **Sessions, small things put right:** a starting chart someone changed and then deleted no longer comes back for the others; when a filter or a colouring from the session cannot work on your data, one line says which column or which file you lack; and the heat inside an area someone else drags moves with it smoothly. Two people planning at the very same moment both keep what they placed. Laps from Assetto Corsa logs reach the members (measurements with a space in their name kept the whole lap back), and a download that fails says so instead of only asking again.
- **Plan against replay:** a unit named like its player is found also when the game put your team on the other side.
- **Sessions, two people changing the same panel at once:** what each of you sets holds for everyone. Before, one could lose a setting while the other dragged a slider beside it, or the two screens stayed different.
- **Sessions leave what is yours alone:** in someone else's session your own board, notes, dashboards, bookmarks and the areas you keep for a map wait aside. Before, closing 3DHeat in the middle of a session left you with the host's in their place, and opening the match put your areas into everybody's session. What you made only for yourself in a session is kept when you leave.
- **Sessions with someone on an older 3DHeat:** a chart you changed in the Charts bar vanished for everybody as soon as a member on an older version was in the session. What an older version does not know now stays.
- **Plain words for how sure a finding is:** three dots and *very likely no coincidence*, *likely no coincidence* or *may be chance* in **What stands out**, the debrief, **Compare** and the analysis of many matches; the numbers of the tests are under **For experts**. The heat scale says *moments per km²*. **Count again** is a small arrow over the list, the rest of the search's details are under **More about this search**, and the numbers on the map no longer lie on each other.
- **Ask starts with what it can answer:** pick a question and connect an assistant in one step: a model on this computer (3DHeat finds it), Claude or ChatGPT with your key. What goes there is said before anything is sent; address, model and other services are under **Advanced**. In the app, a model server set up for this computer works also when its address is in a private network of your own ([Ask](docs/assistant.md)).
- **Heat of near misses says what it shows:** the line over the map reads *Narrowly missed* and counts them, where it said *Where players were* and *0 moments*; a click on such a spot reads the near misses there. When none of them is in view, the camera goes to them, and **F** frames them. Old Arma 3 recordings without heights draw the lines too.
- **Near misses for Squad, and for the DCS and IL-2 recorders:** who was narrowly missed, by how far and on which side, in recordings converted from now on. In Squad you also see where players' shots ended and whom they struck; the demo holds no walls, so a bot's near miss counts only where people walked along the way of the shot, or where it wounded that person at once.
- **Near misses for DCS and Arma 3:** the heat of narrow misses, on the map and round the unit, now works for Arma 3 (OCAP) recordings as you open them, and for DCS recordings, converted from now on or opened as `.acmi`: who was missed, by how far, on which side, short, over or beside. The desktop app's heat of recordings too big to open counts them too, and knows each side of a DCS recording as the browser does. Where the last bit of a shot's way is worked out, the panel says that walls were not checked.
- **Counter-Strike, the right side after half-time:** in the Match tab every player kept the side of the first round, so in the second half and in overtime terrorists were coloured, listed and hidden as counter-terrorists and the other way round. The same went for a player of several World of Warships battles loaded together who is an ally in one and an enemy in the next. Each player now has the side of the round or match on.
- **Whole matches, win rates by side put right:** the wins, kills and places of a Counter-Strike side counted the players' first half side for the whole match. Matches of several rounds are worked out again the first time you open them there.
- **Ready or Not, AI team mates:** unticking them under **People and stances** also took every suspect and civilian out of the view and the heat, their ticks still set. Players and AI team mates are one tick there now.
- **Ask:** an answer with a number of three places after the point (a K/D of 1.125) is no longer left out.
- **Suspicious play, fairer and clearer:** each player's chance of help now comes with the range it could as well have, every moment says what else explains it, and players nothing stood out about are folded away. One match alone works too: it is compared with how professionals play and with the matches you checked before (kept without names on this computer). New: shots at the very instant the crosshair meets an enemy, a view that is drawn to enemies beyond the mouse, the jump to the next hidden enemy after a kill, and volleys of ships and tanks laid on the exact lead. The side of each round counts, so half-time makes nobody look strange; bots are never judged; what a recording gets wrong for everybody is left out. DCS missiles flying far past their top speed, range or turn limit are found without calling usual flights odd. Of 939 professional players taken as fair, 5 came out at 50 % or more. Whoever is worth a look also stands at the end of **Find what stands out**, for your eyes only: never sent to an AI model ([Suspicious play](docs/suspicion.md)).
- **DCS hits counted better:** a shell that landed near a unit is no longer taken for a hit, and a shot is never given to a shooter of the wrong side (recordings converted from now on).
- **Find what stands out says less, and what it says counts:** checked on many real matches of four games. Gone are the shape of the map (where everyone fights and passes), what every player knows (the first kill wins rounds) and players seen in fewer than four matches. A narrow way is only told when it kills; vehicles are measured against their own kind; rounds and attack/defence are read from the data; places of different maps are no longer mixed ([Insights](docs/insights.md)).
- **Deaths of a player who is in several loaded matches are all counted.** All matches run on one clock, so a death in one hid a death in another: 3% were missing in a set of CS2 matches.
- **Ask is quicker and its numbers can be followed:** what the question names is counted at once, most answers need one to three turns of the model, and while a busy server keeps you waiting it says so. Click a number in the answer to open the count it comes from; a number counted for something else than the sentence says is pointed out ([Ask](docs/assistant.md)).
- **Near misses, counted right:** a burst of shots counts once however close you set the distance (it lost weight before), and **Under fire** and **Missed vs hit** count each hit once and where its target stood; World of Warships hits were counted up to three times, some at the shooter. Hits of World of Warships also know their real distance and where the ship that fired was.
- **Ask, put right:** it answers when a player's name has a dash in it (nothing went out before, only an error); taking a step back never brings a filter of the last file into the one loaded since; `Ctrl+Z` takes back the last step that changed something; and it goes on when the ground is fitted or a live match grows. The quick questions about **you** ask of all your data again, not of what the question before had filtered.
- **Race analysis, a simulated best lap:** load a lap simulation's result with your lap and the best lap drives beside yours as a ghost. The new section **Best possible lap (simulated)** says corner by corner how much time is in it, what of that is driving and what is the line, gives one next step you can really drive ("brake 8 m later"), and says in plain words how sure it is and whose laps it was checked against ([A simulated best lap](docs/race-best-lap.md)). With a lap tool for your game on this computer, **Find my best lap** does it at the press of a button: in the background, with progress and Cancel, and the result loads by itself. It also says what the recording leaves open (setup, fuel, tyres) and how far that can move the result.
- **Copies of replays a game deletes by itself:** World of Warships keeps only its newest 30 replays, Rainbow Six Siege 12 matches. With the new switch in the Library's settings (off at first) the Watcher copies each finished one into your library.
- **Renamed model packs and Watcher sessions keep your rating, tags and notes** in the Library, as renamed files already did.
- **Linked folders in the Library:** a folder inside a library folder that leads to another drive (a junction or a link) is looked through too. What it holds is listed once, however many ways lead to it.
- **Library, originals are safer:** a replay the game writes under a name it used before no longer takes the place of the first match, and it is not moved or deleted with it; a Rainbow Six match always goes as a whole; files beside a match keep to their own match when you move it; and a file is only ever taken away while a second one with the same content is there. Old folders are found and moved also when the new library lies in, around or beside them.
- **Your games, put right:** a new map is offered also when another game has one of the same name (Monza, Spa); getting maps and **Find my best lap** no longer lose their progress when a tool writes a name with umlauts; and a lap still on its way in can be cancelled.
- **The tools' own update on Windows works** when a tool is started on its own (it fetched the new version and never put it in place), and leaves what you keep in the tool's folder. Tools the app installs were not affected.
- **Reports hold no part of a file's name any more:** of a path with spaces in its last name (`Jane vs Max.dem`) some words were left.
- **Compare:** columns still waiting in the files are offered too, and a group read from one is no longer empty.
- **Where should your library be?** The question now says why it suggests a drive (it has the most room) and tells you when the drive of your folders is nearly full; the new folder is ticked then.

## 0.3.0

- **New replays turn into matches by themselves:** finish a match, and it is in the Library. For each game you say whether it is watched, whether new replays are converted right away, and whether the original stays, moves into your library or goes to the recycle bin (only after the match was checked, and never as the default). The Watcher shows the same settings and does it while 3DHeat is closed ([The Library](docs/library.md#new-replays-by-themselves)).
- **One library folder:** 3DHeat asks where your library should be and sorts matches and maps there by game and map, so it makes sense in your file browser too. Folders you already have stay as they are until you say otherwise.
- **Finer level surfaces at Full detail:** a level whose extractor writes its surface maps beside it (`<Level>.surfaces.glb`, Rainbow Six Siege first) gets relief, shine and sharper large surfaces when **Level detail** is **Full detail**; Automatic and Simplified stay as light as before. The level stays drawn while they are read.
- **Rainbow Six, Forza and Arma Reforger the right way round:** these worlds were drawn in mirror image, with writing on the walls backwards and left and right exchanged. Older tables, laps and levels are turned while they load; nothing has to be made again. "Invert world axis" is now kept for each game.
- **Converters can ask for a newer 3DHeat:** a release that needs one is not offered before 3DHeat itself is updated, and **Your games** says so.
- **Sessions with an older 3DHeat (0.2.0) go on working.** Only data, cameras and marks of the three games above are held back between the two versions, with a note who has to update.

## 0.2.0 (2026-11-28)

What is new in the app since 0.1.0:

- **Your games:** pick the games you play and 3DHeat installs what each needs (one plugin per game, from its own GitHub release), gets your maps, and later asks before it updates or removes anything. A welcome screen on first start asks "Which games do you play?" with the games found on this computer ticked. The app also looks for new maps and vehicles by itself and offers them.
- **Paint and cloud heat:** any heat drawn as paint on the level or as a 3D cloud, in the browser (WebGL2 and WebGPU) and in the app's own viewport.
- **Sessions:** full view sync by default (playback in time, a pointer in the world, follow as a request), sharing and rooms for large teams (no member cap, invites from the panel, host without a terminal), and video mode for members whose device cannot draw the data, with the host's heat, labels and marks over the picture.
- **Suspicious play:** a check for play that is hard to explain without help, ranking players by how sure it is with their moments to look at. CS2 first; War Thunder, DCS, IL-2, Dota 2, VALORANT, Siege and Squad plug into the same check.
- **Heat tiles:** heat for more rows than fit in memory, from tiles built once and drawn in both engines; zoomed in, the rows themselves fade in.
- **Native viewport (preview):** the app draws more of the view itself on the GPU: heat, paint and cloud, tracks with trails, heat tiles, the level, tiled terrain and big streamed maps, objectives and lines of sight; on Linux in a Wayland subsurface. A lost GPU device hands the view back to the browser engine without a reload.
- **Also:** mission planner for more games (IL-2, Falcon BMS, Arma 3, Arma Reforger, War Thunder user missions, DCS missions written back), the caster frames each kill, and the Maneuvers tab.

## 2026-11-14 to 2026-11-28 - in detail

### Added
- **Suspicious play** (Match tab, Compare): checks matches for play that is hard to explain without help - aiming at enemies behind walls whom nothing could have told the player about, aim that stops dead on heads or moves like a machine, shots faster than a person can react, bullets that go elsewhere than the view, views turning without the mouse, moving or firing beyond the game's limits - and ranks every player by how sure it is, with each player's moments to look at: when, why in plain words, what they could have known then (own sight, sounds by the game's distances, team-mates, the radar), a jump into the replay through their eyes and the moment drawn in 3D. Fair to good players: everything that could have told them counts, and where players usually look at each spot of the map is learnt from all checked matches. It never says someone cheated; how sure it is has been measured on pro matches and on recordings with made-up help, not on known cheaters. CS2 first (needs the CS2 tool 1.5.0's view data); other games plug into the same framework ([Suspicious play](docs/suspicion.md)).
- **Hits on people, CS2 wallbangs on every hit:** with tables from the CS2 tool 1.3.0, a hit that did not kill says whether the shot went through a wall too - traced through the map, labelled derived; the game's own answer still decides the killing hit. **Through a wall** filters and the wallbang rate count those hits; new filters for the material passed and the wall thickness; a click on a mark on the body opens the hit's card ("Through a wall: yes (2 surfaces: wood_panel, concrete, 14 cm) - traced through the map"); the **Wallbangs** dashboard shows the thickness passed and a table and chart by material. Tables converted before keep working as they did ([Hits on people](docs/person-hits.md)).
- **Hits on people, Arma 3:** with your install's catalogue (`heat3d-arma3-maps catalog` 0.4.0) a magazine the recording names gives its ammunition's calibre, and a unit whose role is one of the game's soldiers gets that soldier's default vest and helmet as its armour (an estimate: OCAP keeps no loadout) ([Hits on people](docs/person-hits.md)).
- **Vehicle hits, DCS World and IL-2:** a vehicle whose hits have no armour result colours its plates by hits instead of an empty penetration rate; the killing shot's result is `kill` (worked out from the death, labelled derived); missiles and bombs have their body diameter as calibre, the F-4E's numbered 20 mm rounds are named, IL-2's own object names (mission reports and the Tacview recordings it writes) give calibre and type, tank crews (Tank Crew) count on their tank by role, and an IL-2 aircraft's damage-model pieces say which region they are ([Vehicle hits](docs/vehicle-hits.md#dcs-world-and-il-2)).
- **Extractor windows:** every extractor and tool (21 of them) opens a window in the 3DHeat look, dark or light, with the logo and its own icon (the 3DHeat cube with a text badge for its game): a rail with the steps and what was found, a page that fills the window - find the game, choose maps or a job, progress with time left and cancel, done with Open in 3DHeat and, for a failure, what to do. No console window on Windows. The Extractors panel and the Library show each extractor's icon.
- **Replay readers share two verbs:** `convert <replay> -o <out> [--progress-json]` and `info <replay> --json` (what a replay holds, read from its header) in every replay reader ([Extractors](docs/extractors.md)).
- **The server, double-clicked on Windows,** says what it is for and points to the app's Host window, instead of flashing a console.
- **New logo:** a glass cube holding a heat terrain, with the 3DHEAT wordmark - in the side panel (the mark alone on a narrow panel), on the start screen, in the help panel, as the browser tab and app icon, in the installers, the docs and the README. All files, sizes and colours: [docs/brand.md](docs/brand.md).
- **DCS servers:** converted Tacview recordings of a DCS server say which server and mission they come from (`server`, `mission`), each aircraft's sortie and how it ended (landed, landed damaged, ejected, shot down, crashed, ...) with its kills, airfields and FARPs changing sides where a recording shows it, and who won the campaign where the server publishes it (a rounds file, its source named) - so outcome filters, the win-rate map and the breakdown work per server. A campaign round spans many recordings: `campaign` and `session` say which round and which session, the places taken between sessions are capture events, and rounds can be worked out from the recordings themselves by chaining each session's starting layout (`tools/dcs-campaign-rounds.mjs`). A round's recordings play as one series - session after session on one timeline, in the full and the many-match loader - with the places that changed hands drawn on the map by who held them at each session's start; served locally, the viewer loads a whole round from one of its recordings.
- **Win rate:** a win-rate map - each place coloured by how often the side of the rows there went on to win the round (or the match), against the overall rate, small samples pulled toward it - and outcome filters (round won or lost, match won or lost, how the round ended); a volume's statistics show its win rate. The outcome columns every converter writes are documented for new games.
- **Directional heat:** heat drawn as wedges that point the way each row faced, a field of arrows or streamlines over the heat, and a polar chart of the directions at a clicked spot or in a volume.
- **Value weighting:** what weapons, munitions, vehicles and fuel cost, as heat weights and totals, in real-world money or the game's own currency.
- **Filters for every source:** Event type, Player or AI, Vehicle class and Target class are worked out for every dataset; long category lists can be searched.
- **Volume comparison:** two or more volumes side by side - table, bars, over the match, visits and flow.
- **Breakdown:** who and what does best and worst in a spot, the view or a volume, and which factors (gear, states, utility) help or hurt.
- **Insights:** built-in detectors find what stands out and rank it with evidence; a written debrief by the built-in narrator or an external AI of your choice; a caster that plays the big moments of one match.
- **Knowledge lens:** findings read through doctrine, operations research, historical battles and game design literature, with measures from that literature.
- **Mass analysis:** thousands of `.3dheat` matches analysed from short per-match summaries, with drill-down into the 3D view.
- **Objectives:** capture zones, spawns, airfields and targets drawn on the level, with owner and capture progress.
- **Documentation site** with how-tos and pictures, generated reference pages, demo data and a glossary.

### Changed
- Number boxes show and accept numbers in the viewer's language; a point and a comma both work.
- Replay labels show what fits the unit: speed for ground units, height and airspeed for aircraft, speed and heading for ships.
- The level's simplification target applies to the level already loaded.
- Recordings far apart in time start together.

### Fixed
- The search at the top of the side panel is no longer cut off: the top row fits its width, the search drops its words, then its key, and on a narrow panel session and help fold into a "More" menu.
- Figures in the many-match overlay are drawn at the detail of the size they appear at, no longer as slabs.
- Value totals are spaced and grouped.
- A thrown object's flight is no longer counted as its thrower's position.

## 2026-11-07 to 2026-11-09 - first public version

### Added
- Heatmap, difference, team heat, line heat and the figure overlay over CSV, Parquet, Tacview ACMI and OCAP data, from one file to folder trees of tens of millions of rows, on WebGPU or WebGL2.
- Match replay with Tacview-style cameras, 2D map, bookmarks, tactical display, statistics and labels; tracers, weapons and decoys; hit marks on the units by calibre and outcome; wrecks and fires; turning turrets.
- Many matches at once: hundreds of recordings laid over each other, straight into the graphics card.
- `.3dheat` containers: one file a match, read in place.
- A figure catalogue of about 2,000 vehicles, aircraft, ships, weapons and soldiers built from published dimensions, plus free models; an optional local figure pack.
- World backdrop with terrain for flight data; DCS terrain and buildings; levels from the related tools.
- Volumes: boxes, prisms, cylinders and spheres drawn in 3D, with statistics, filtering and export.
- Race analysis, CS2 match analysis, the tactics board, hit analysis, camera paths and video, 40 languages, metric and imperial units.
- Visual checks for heat zoom invariance, flicker and jitter; budgets that hold the frame rate.

## Docs map

Where each feature is documented on the [documentation site](https://holdi601.github.io/3DHeat/) (pages under `docs/`):

| Feature | Page |
|---|---|
| First steps with made-up data | `demo-data.md` |
| Loading data, file types, column mapping, units and time | `getting-data-in.md`, `loading-files.md`, `column-mapping.md`, `axes-units-and-time.md`, `sessions-persons-groups.md`, `data-formats.md`, `ref-columns.md` |
| Tacview, converters, `.3dheat` | `tacview-acmi.md`, `converters.md`, `container.md` |
| Synthetic data, memory | `synthetic-generator.md`, `memory-and-budgets.md` |
| Heat modes | `heat-modes.md`, `heat.md`, `sprite-shape.md`, `colour-and-exposure.md`, `depth-and-culling.md`, `difference.md`, `team-heat.md`, `line-heat.md`, `box-replay.md` |
| Directional heat | `directional-heat.md` |
| Value weighting | `value-weighting.md`, `ref-value-tables.md` |
| Timeline and playback | `timeline.md` |
| Filters, teams, entities, slice, measure | `filters-and-tools.md`, `filters.md`, `teams-list.md`, `entities.md`, `slice.md`, `measure.md`, `ref-event-types.md` |
| Volumes and comparison, breakdown | `volumes.md`, `breakdown.md` |
| Insights, knowledge lens, mass analysis | `insights.md`, `knowledge.md`, `mass-analysis.md` |
| Match replay, Tacview parity, many matches | `match-replay.md`, `tacview-parity.md`, `many-matches.md` |
| Figures | `figures.md`, `figure-replay.md`, `figure-credits.md` |
| Hit analysis (Vehicles tab) | `hit-analysis.md` |
| Match analysis (CS2) | `match-analysis.md` |
| Race analysis | `race-analysis.md` and its child pages |
| Tactics board | `tactics-board.md`, `tactics-speeds.md` |
| Levels and world backdrop | `levels.md`, `map-images.md`, `model-levels.md`, `level-appearance.md`, `level-library.md`, `world-backdrop.md`, `world-backdrop-sources.md` |
| Camera, gamepad, keys, video | `camera.md`, `gamepad.md`, `keyboard-reference.md`, `camera-path-and-video.md`, `ref-browser-keys.md` |
| Settings, languages, updates | `settings.md`, `languages.md`, `ref-languages.md`, `ref-settings-storage.md`, `updates.md` |
| Rendering and performance | `rendering-internals.md` and its child pages |
| Words used | `glossary.md` |
| Command-line tools | `ref-tools.md` |
| Keeping the docs current | `maintaining.md`, `tools/docs-translate.md` |
