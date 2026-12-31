---
title: Insights
nav_order: 7
has_children: true
---

# Insights

**Insights** looks through the loaded data for what stands out - strong positions, deadly ground, spawn traps, choke points, players far above their peers - and tells you, strongest first, with the evidence. Use it to learn in a minute where a match was won or lost. It can then write a debrief, and in a single replay it can act as a caster that jumps to the big moments.

Everything is counted in your browser. Nothing leaves your computer unless you switch on an external AI (see [External AI](#external-ai)).

![Insights on the tank demo: 14 findings, strongest first](assets/img/en/insights.webp)

The section **What stands out** is in the sidebar of the Heatmap and Match tabs. It has three tabs: **Findings**, **Debrief** and **Caster**.

## Findings

1. Load data - one match or thousands of them, of any game - open **What stands out** and press **Find what stands out**. Nothing is counted before you press it.
   - The bar and the four parts under it (*Reading the matches*; *Places, spawns, weapons and times*; *What decided the rounds*; *Players and turning points*) show how far it is. You can go on working meanwhile: the counting runs beside the view, in threads of its own.
   - The first findings, the match story, are listed after a few seconds however much is loaded. What is found after them joins below; what you are reading stays where it is. The whole list is put in order when the search is done.
   - In the desktop app every row counts, also of a load too large for the view to hold whole: there the app's core goes through the rows piece by piece, so beside the load itself it needs little memory (measured: 174 million rows made by repeating real ones, 592 recordings with 250,000 people, counted in 82 s with 1.4 GB). It gives way to other programs and waits while a game runs; the panel says so. Where the core cannot count (an analysis over matches laid over each other, say), the view's own copy is counted, and a line over the list says when that is a share of the rows.
   - For hundreds of matches you do not want to load, choose them in the [Library](library.md#what-stands-out-over-many-matches) and search there (desktop app).
   - **Cancel** stops it and puts the list from before back.
   - Changing the filters while it looks starts it again for the new filters.
2. Read the list. Every finding has a number, a bar for how much it is worth, what is different in one plain sentence with its count and size, and dots for how sure it is (two: *Likely no coincidence*, one: *May be chance*, a lead to check, not a fact). What is *very likely no coincidence* is said once, over the list, not on each line. The first ten are shown; **Show more** lists the rest, **Show fewer** folds them again. The chips over the list pick one kind: places, spawns, players, weapons and vehicles, times, wins. **Numbers on the map** puts each finding's number at its place in the view, a little beside it where two would lie on each other; click one to open it. **More about this search** holds the totals of the [value columns](value-weighting.md), what was left out and why, and **Copy JSON**, which copies the whole report.
3. **Click a finding**: the viewer applies its filters, jumps to the time and fits the place to the finding's own events (below). The place is outlined in the view - a ring at its floor and at its ceiling, joined at four corners, with a mast - a pulse runs out from its centre three times, each event it is about gets a small cross, and the camera frames it. The details open:
   - the comparison: how unusual it is and against what (*Players spent 0.2% of their time here, so about 0.7 would be expected...*), and which side makes most of it where one does (*Red makes 81% of the kills here.*);
   - **Why it matters** and **What to do**;
   - the events it rests on and the evidence; over several matches (or the rounds of one), in how many it holds and how much the biggest one makes (*Seen in 14 of 20 rounds; the biggest single round makes 12% of it.*);
   - **For experts** (folded): the effect with its 95% interval, how often chance alone would do this, the same made stricter for everything looked at, and the counted evidence;
   - **Volume here**, which draws a [volume](volumes.md) fitted to the finding.

   Click the open finding's title again to close it and remove the outline.
4. While a finding is shown, a bar at the top of the view says which (*Finding 2 of 6*) and steps to the one before or after. **Back to my view** there, or Esc, brings back the filters, the camera, the time and the match from before the first finding was shown.

When every difference in the data can be chance, the answer is *Nothing stands out*, and that is meant: see [How it keeps quiet](#how-it-keeps-quiet).

### The match story

Where the data has kills and deaths, the list starts with the **match story**, counted from the kills and deaths themselves:

- **Who won**, and how many vehicles each side lost (*Won by side 1: they lost 26 vehicles, side 2 lost 45.*);
- **Where the match turned**: the stretch where the gap opened most (*The match turned between 4:27 and 5:29: side 2 lost 10 vehicles there, side 1 only 1.*);
- **Standout players** and why: the best of each side, with what set them apart - the spot most of their kills came from, a longer range than the match's usual, the vehicle (*3 of them were shot from one spot about 240 m across.*). A player is all of their lives together, not one vehicle;
- **Spots that paid off** (many kills from there, few losses there) and **traps** (many losses there, little hit back from there), each drawn as the outline of the points it counts;
- over several matches: which side won clearly more often than the other, and **vehicles** far above or below others of their kind (aircraft against aircraft, tanks against tanks) in kills a life, driven by several players. What a ship sent out - its planes, its torpedoes - is no life of the ship. A balance that is close to even is not a finding and is not listed.

Every story finding has a **Watch it** list: each kill or loss it rests on with its time and who destroyed whom. Click one and the replay plays from five seconds before it, with the camera over the shooter and the target.

### Every number is checked

Before a finding is shown, every number it states is counted again from the rows by separate code, and the finding is left out when a number does not hold, or when it states numbers there is no way to count again. A line under **More about this search** says how many were left out. One destruction is one death: War Thunder writes a `death` row and several `dead` rows for one destruction, and the wreck's position rows go on until it is removed; the extra rows count neither as deaths nor as time spent there ([`deaths.ts`](https://github.com/Holdi601/3DHeat/blob/main/src/data/deaths.ts) `ghostRows`, [`validate.ts`](https://github.com/Holdi601/3DHeat/blob/main/src/insights/validate.ts), [`story.ts`](https://github.com/Holdi601/3DHeat/blob/main/src/insights/story.ts)).

A place as wide as the fighting itself (more than 30% of the area the kills and deaths cover) is left out as saying nothing.

Counting uses the current filters, hidden groups and picked match over the whole time range. When you change the filters afterwards, a note says so; press **Count again** (the round arrow over the list).

The lines at the top of the list (for example the money totals) summarise the whole data before the findings.

![A finding opened: the shots-fired hot zone, its numbers, and a matching passage from the literature](assets/img/en/insights-finding.webp)

### The detectors

| Detector | What it finds | Needs in the data |
|---|---|---|
| **Power positions** | Places with much better kill-to-death odds than the rest of the map, and *safe ground* where few die for the time spent | kill and death events |
| **Hot and cold zones** | Places where an event kind (shots, hits, captures ...) happens far more or less often than time spent there predicts | an event column |
| **Open ground and cover** | Deaths in the open against near level geometry, and slow against fast movement | deaths; a 3D level for the geometry part |
| **Spawns** | Strong spawns, spawn traps, safe spawns, time to first contact | time and persons |
| **Class by place** | A vehicle class, or players against AI, doing much better or worse in an area | kills plus a vehicle class or player/AI column |
| **Side by side** | One thing set against all the others: a weapon that makes far more of the kills from one place than from the rest of the map, a side or a vehicle that wins its fights at a place, a vehicle that wins them everywhere, a side that makes most of the kills in one stretch of the match, a place fought over at one time only, a stretch of the match with far more deaths than the rest | kills and deaths, and a weapon, team, vehicle or time column |
| **How fights were won** | What the winner of a fight had that the loser had not (higher, faster, a teammate near, a higher level or more money); weapons that hit more or less often than the others, and from how near; what a skill or a gadget brings; whether objectives fall right after a won fight; which side wins more rounds at which site, and with which hero or operator ([below](#how-fights-were-won)) | kills with both sides' tracks; hits and misses; objectives; won rounds |
| **Players** | Players killing or dying far more or less than others in the same class (AI units only when they kill far more) | persons and kills |
| **Chokes** | Narrow ways that kill: far more crossings than the ground around, and at least twice the map's deaths a crossing (8 deaths or more). Where the data has no deaths, the busiest narrow ways | persons |
| **Value** | *Costly ground* and *Earning ground*, in the game's own currencies (not a converter's real-world price estimate), at most two and ranked below the tactical findings | [value columns](value-weighting.md) |
| **What decided the rounds** | What separated won from lost rounds, and the players who added or cost the most win probability (see [Who won](#who-won-what-decided-the-rounds)) | rounds, kills and deaths, and the [outcome columns](data-formats.md#outcome-columns) (`won`) |

Detectors that cannot run on the data are listed at the bottom with the reason.

### How fights were won

These questions go by the kind of data, not by the game, so each game gets those its recordings can answer:

| Question | Asked where | Example of the answer |
|---|---|---|
| Did the higher one win, or the faster one? | both sides of a kill have positions just before it, and are of one kind: a plane against a gun on the ground is not compared | *Whoever was at least 200 m higher won 70% of the fights (35 of 50).* |
| Did the one with a teammate near win? | teams | *Where only one of the two had a teammate within 20 m, that one won 75% of the fights (30 of 40).* |
| Did the one further ahead win? | a level, souls, net worth or the value of the kit | *Whoever was ahead in "level" by 2 or more won 80% of the fights (48 of 60).* |
| Does a weapon hit more often than the others, and from how near? | hits and misses | *This missile hit with 50% of its shots (40 of 80). The other weapons hit with 25%.* |
| What did a skill, a gadget or an item bring? | its use is recorded with its name | *When it was used close to a fight, its user made a knock-out within 8 s in 40% of cases (36 of 90).* |
| Do objectives fall right after a won fight? | towers, points, bosses with the side that took them | *18 of 22 objectives were taken right after a won fight.* |
| Which side wins more at which site? Which hero, agent or operator wins more rounds? | won rounds, with the site or the pick | *Attackers won 65% of the 60 rounds at one site (39). At the other sites it was 45%.* |

The examples are made up. Each question is tested like all the others, needs 20 fights, 30 shots or 12 rounds, and says nothing where the difference can be chance. In one match the story also says who took the objectives, since when a side was ahead for good, and in a mission how many suspects were arrested alive.

What is not among these questions: racing laps have their [own analysis](race-analysis.md), corner by corner, and rooms, reaction times and spacing indoors have [theirs](close-quarters.md), which needs the level's walls.

### Players worth a look

After a check in [Suspicious play](suspicion.md), a player who came out at 50 % or more stands at the end of the list, with a button to their moments. It is a hint, not a verdict, and for your eyes only: it is left out of the debrief, of the copied report and of everything sent to an AI model.

### How it keeps quiet

Look at enough places, weapons and minutes and some will look special by luck alone. Three things keep those out:

- **All questions count.** The tests of all detectors are corrected together (Benjamini-Hochberg, 5%), however many thousand there are. The more places and weapons there are to compare, the more a single one has to stand out.
- **Rounds and sides are read from the data.** Where the rows count rounds, each round is one, whatever the load calls a session. Where the teams are names that change from match to match and a column says attacking or defending, the sides are those. The story of one match uses the teams' own names.
- **A match counts as one, not its kills.** Kills in one match belong together: the same players, the same spots. From eight matches on, a difference is measured from match to match; with fewer matches, from player to player. So one player's good evening at one window is not a finding about the window.
- **What each match is like is taken out first.** A side that is strong all over does not make every place *its* place; a comparison is against the same match's other fights.

This is checked with made-up matches ([`standout.test.ts`](https://github.com/Holdi601/3DHeat/blob/main/src/insights/standout.test.ts)): with five effects planted in them - a weapon at a place, a side at a place, a vehicle, a side's strong minutes, a place fought over early - each is found where it was put and one player camping is not reported; in matches made by pure chance (one match, five, sixty) nothing is listed.

### How findings are ranked

Every place or group is tested against the rest of the map (exact binomial or rate tests); a player against the players of the same vehicle class. The false discovery rate is held at 5% (Benjamini-Hochberg). Chance can look like a pattern; this keeps false alarms low: among the findings shown, at most about one in twenty is expected to be chance. Effects from few events are pulled toward "no effect" before ranking. At most 40 findings are listed.

A connected area of significant cells is split into its peaks: the best cell and its neighbours that score at least 30% of it (the score is the excess of events over what the time spent predicts). So one hot spot is one finding a few cells across, never a sprawl over half the map.

A finding that passes its test can still say nothing. These are left out, and a line under the list counts them by reason:

| Left out | When |
|---|---|
| covered most of the map | the place is wider than 35% of the map (60% for a flank route); spawn areas are exempt |
| held most of all such events | a hot zone with more than half of all events of its kind: the whole fight ("99% of it happens here"), not a place in it |
| everybody knows | where the shots and hits were, where most people die (unless one side does most of the dying there), a narrow way that costs no more than any other, and that the opening kill, the better buy, the trade and more utility go with winning a round |
| mixed several maps | every place, when no map holds nine tenths of the rows |
| judged a player by an evening | over several matches, a player with fewer than four of their own (or fewer than all, where fewer are loaded) |
| only reflected where everyone spends their time | every quiet zone and every stretch of safe ground: on real data a place where people spend time and little happens was always a rear, a rotation, a spawn or a parked unit |
| rested on a handful of events | fewer than 10 events (below); and a "player" with no kill and no death at all (an observer, a camera, a parked unit) |
| were explained by a spawn nearby | a quiet zone or safe ground overlapping a spawn finding |
| were spawns or joins | hot or quiet zones of spawn, join, leave, take-off, landing, rearm, capture and similar events, which happen where the game puts them |
| were explained by a spawn nearby | also: quiet ground, safe ground, choke points and money paid or earned in a cell where at least 1% of all lives start (a freeze time, a buy, an airfield, a parked unit) |
| were kills by place | hot zones of kills, and quiet zones of deaths, where the power positions already read kills and deaths by place |
| came mostly from one match | over three or more matches (or rounds): one match makes more than 40% of it, or only one has it at all |
| held in too few matches | it holds in fewer than two matches, in fewer than a tenth of all (from ten matches up), or in fewer than a quarter of those that have it |
| repeated a place | the same place already listed for another kind of event: the most useful one says it |
| were more of a kind | more than a few of one kind (two quiet zones, two target areas, four choke points, five of most kinds) |
| held in too few matches (single match) | hot zones of shots, hits, explosions and the like in a single match: they show where that match's fight was; over three or more matches they must recur. Deaths per time spent (deadly ground) stand on their own |
| mixed cause and effect | deaths by movement speed: people slow down, or run, to fight, so the speed at death says little about what to do |
| followed from winning the round | what decided the rounds: a plant, a place held (see [below](#who-won-what-decided-the-rounds)) |

A finding rests on at least 10 events (an absence on at least 10 expected; a choke point on 30 crossings; open ground against cover on 20 deaths in the two compared thirds). A choke point must be a passage: the traffic round it runs through it from two opposite sides with little across, not out in every direction as from a spawn or an airfield. The choke points and flank routes need four or more people's tracks.

The rest are ordered by **usefulness**: the evidence strength times how specific the place is (smaller against the map is better), what the kind of finding tells a player or a designer (rounds and power positions most, target areas and quiet zones least), how many events it rests on and, over several matches, the share of them it holds in. Each further finding of a kind counts 15% less than the one above it, so the top of the list mixes kinds; the list is strictly in that order.

Sizes are in the viewer's units from the data's own scale (a CS2 unit is an inch), to two figures; shares to two figures (*under 0.1%* rather than *0.0%*); a count of nothing is said as nothing (*No deaths*, *never died*). Movement speeds are measured while a life is in play, after it has left the cell it started in, so time spent waiting at a spawn does not count as standing still. Rows exactly at the origin (0, 0, 0) are a converter's mark for an event it could not place and are left out. The analysis grid's cells are never under a metre in the data's own units.

These standards are functions other analyses can hold their findings to: [`curate.ts`](https://github.com/Holdi601/3DHeat/blob/main/src/insights/curate.ts) (`curateInsights`, `rankInsights`, `spreadFails`), [`consistency.ts`](https://github.com/Holdi601/3DHeat/blob/main/src/insights/consistency.ts) (`spreadOf`) and the narration in [`plain.ts`](https://github.com/Holdi601/3DHeat/blob/main/src/ui/insights/plain.ts).

A hot zone where players spend less than 2% of their time is told for what it is: for effects (explosions, hits, impacts) *where they land, while whoever caused them stands somewhere else*; for actions (shots, launches, drops) *a spot people stop at to fire and move on*; for deaths *a deadly crossing*, where people die passing through.

### Fitted places

A finding's place comes from the analysis grid. When a finding is clicked, or **Volume here** pressed, its place is fitted to its own events - the rows its filters select (event kinds, team, player) within reach of the place:

- the footprint is the tightest shape holding most of them: the outline (convex hull) of the 85% nearest the densest point, grown a little so the edge events are inside, drawn as that shape rather than a circle; **Volume here** makes a prism volume of the same outline;
- each yellow cross is one of the events the finding counts (the legend under the finding says how many); a wreck's rows and a death said twice are not marked;
- the height band is their 5th to 95th height percentile with a margin of 15% (at least 1 m), never more than half a metre below the lowest of them, so the volume does not reach into the sky or under the ground.

With fewer than four rows the grid place is kept, a few cells high around its height. The scan runs a few milliseconds at a time between frames ([`fit.ts`](https://github.com/Holdi601/3DHeat/blob/main/src/insights/fit.ts), [`curate.ts`](https://github.com/Holdi601/3DHeat/blob/main/src/insights/curate.ts), [`highlight.ts`](https://github.com/Holdi601/3DHeat/blob/main/src/insights/highlight.ts), [`plain.ts`](https://github.com/Holdi601/3DHeat/blob/main/src/ui/insights/plain.ts)).

### Who won: what decided the rounds

Where the data says who won each round (the `won` [outcome column](data-formats.md#outcome-columns): CS2, Rainbow Six Siege, War Thunder ...), the result is what Insights is about. For each side it splits the rounds by what happened in them and compares the win rates:

| Factor | The side's rounds with it | ... and without it |
|---|---|---|
| Opening duel | it made the first kill | it died first |
| Buy | its buy was better than the other side's | worse |
| Traded first death | its first death was traded within 5 s | not traded |
| Plant | it planted | no plant |
| Utility | more grenades than its usual round | fewer |
| Early contact | the first duel came before the match's median time | later |
| A place held | a player stood at the place 5 s or more | nobody did |
| A place reached early | a player got there in the first 25 s (the route) | nobody did |

Each comparison is a difference of two win rates with its 95% interval (Newcombe), Fisher's exact p, and a q over every factor tried (Benjamini-Hochberg). An arm with fewer than 8 rounds is marked *few rounds*. Those under the 5% false discovery rate become findings; the strongest rank above the other detectors' (an outcome finding weighs 1.35 times one of the same effect and evidence).

A made-up example over 40 rounds:

> **T** won 79% of the 19 rounds it held **Mid**, against 24% of 21 without it (55 points, 95% 26 to 74) - q 0.004.

It also follows the round's **win probability** - the chance each side had at every moment, from the men alive, the plant and the clock: fitted to the rounds when there are 30 or more, else a fixed prior model (and the text says which). From it come the **turning points** (the kills and plants that moved the chance most) and each player's **win probability added**: the kills and plants they made count for them, their deaths against, in rounds' worth over the match, a round on average with its interval, tested against zero. The places get the same balance: which side gained the most in the duels fought there.

The data needs rounds, kills and deaths with both sides, and the `won` column; named places (`place`) for places held, a `buy` column for the buy.

## Debrief

The **Debrief** tab writes the findings up as a short text: a lead, the clearest finding, one for tactics, one for balancing, then - where the data says who won - what decided the rounds, the rest grouped by detector, and how many rest on weaker evidence.

What decided the rounds comes in four paragraphs: the score and where the win probabilities come from; the strongest factors with their numbers, their interval and how sure they are (when none passes the false discovery rate the text says *none of it certain yet*, and still names the strongest); the three biggest turning points; and the players who added and cost the most win probability, with the places that gained the most. A made-up example:

> T won 23 and CT won 17 of 40 rounds with a known result (T: 58%, 95% 42% to 72%). The win probabilities come from a model fitted to these rounds.
>
> What separated won from lost rounds: T won 79% of the 19 rounds it held Mid, against 24% of 21 without it (55 points, 95% 26 to 74) (very likely no coincidence), ...
>
> Turning points: round 17 at 48 s, a kill by CT at B site moved its chance from 31% to 58%, and it took the round, ...

Each paragraph has numbered buttons that show its findings. **Copy text** copies it.

![The debrief written by the built-in narrator](assets/img/en/debrief.webp)

The built-in narrator works offline, in your language.

### External AI

**AI settings** connects an assistant that writes the debrief instead: a model on this computer, Claude or ChatGPT. It is the same connection as for [Ask](assistant.md#connect-an-assistant), which answers a question by using 3DHeat. Everything else is under **Advanced**:

| Setting | Meaning |
|---|---|
| **Provider** | Anthropic (Claude), OpenAI (ChatGPT), OpenRouter, Ollama (local), LM Studio (local), llama.cpp server (local), or any OpenAI-compatible endpoint |
| **Base URL**, **Model** | Filled in by the provider; **List models** asks the server |
| **API key** | Sent only to the base URL. Never logged, never saved in views, exports or `.3dheat` files. Most local servers need none. |
| **Remember the key in this browser** | Off by default: the key is forgotten when the page closes. In the app there is no such choice: the key goes into the system's key store (Windows Credential Manager, the desktop keyring on Linux) and the page cannot read it back; **Remove the key** deletes it there |
| **Send player names** | Off by default: players are sent as P1, P2 ... |

Then type an optional question and press **Write with AI**. Only the findings and their numbers are sent - never the rows of your data. The answer streams in; cited findings become buttons. Where the data says who won, the model is told to lead with what decided the rounds, with each number's interval and q, and to say when a factor rests on few rounds or the win probabilities come from the prior model.

## Caster

For **one match** (pick one if several are loaded), the **Caster** finds the moments worth watching: first blood, multi-kills, trades, clutches, objective swings, comebacks, standout players, long shots, and **turning points** - the kills that moved a side's chance to win the round the most (by the players left alive on each side, in rounds without respawns).

Where the data says who won each round, every moment says it: *"Anna takes down Ben: T's chance to win the round goes from 38% to 62% - and they take the round."* A moment of the side that went on to win counts for more when the caster picks which to keep, and a comeback is counted in rounds won.

![The caster's moments for one round of the shooter demo](assets/img/en/caster.webp)

- Click a moment: the view switches to the replay and jumps a few seconds before it - 4 s for a small moment, up to 8 s for the biggest - so you see it coming. With **Caster camera** on (the default) the caster films it (below) and stops at the moment's end; off, the camera flies there and stays where it went: your jump is not undone by following a player or by the tactical display's **Director** (which waits until you press **Resume director**).
- **Play the moments** plays each one to its end and moves on; **Previous** / **Next** step through them. Without the caster camera the camera follows each moment's player.

A kill is counted once however the data writes it: a War Thunder destruction is a `dead`, a `kill` and a `death` row at the same instant plus more `dead` rows while the wreck falls, and a missile battery's launcher and radar going down with their player are one kill, not three. A kill credit with nobody seen dying does not make a multi-kill. A long shot is a ground target hit from far away by a ground unit or a helicopter: an aircraft shot down flies on or falls before the kill counts, and an aeroplane's bomb falls a long way, so neither is measured.

### Caster camera and subtitles

With **Caster camera** on, the caster moves the camera itself:

- **No cuts.** The replay waits while the camera moves to a new moment, then plays the lead-in and the moment. The camera's position and the point it looks at each follow their target on a critically damped spring - a move across the map rises over the ground and comes down onto the shot in about two seconds - and while it films it moves along with the units, so a fast unit is followed without lag or wobble. The field of view eases from shot to shot and goes back to yours when the caster stops.
- **Framing.** Each kill of a moment is filmed in turn, a second and a half kept on each after it: the shooter and the one shot seen from the side, both in the picture and big enough to make out; when they are too far apart for that, from just behind and above the shooter, looking past it at the target (a long shot, a helicopter's missile); a single unit circled from above.
- **Highlight.** The shooter is ringed in amber, the one shot in red (a dashed ring once it is down), each with its name beside the ring (their usual label over the unit is left out meanwhile, so each name shows once); a dashed line joins them in the seconds before the kill; the rest of the view dims.
- **See through walls and roofs** (on by default, with a 3D level loaded): while the caster films, the level above the chest of the lowest unit it films is cut away - roofs, ceilings, upper floors and the top of every wall - so the players stay in sight indoors. The cut follows the units smoothly, the figures and the data are never cut, and the whole level is back when the caster stops. A [slice](slice.md) you set yourself takes its place.
- **Caption.** Next to the shooter a short caption says what happens (*First kill of the match*, *Kill 2 of 3*, *Shoots first* / *Hits back 3 s later*, *Hits from 2,400 m away*), with a countdown (*in 3 s*) before the kill.
- **Subtitles** (on by default): a bar at the bottom of the view with the moment's kind, its time (and round, and distance where it has one) and the caster's line.
- **You take over** by moving the camera or following a unit: the caster lets go at once and the bar and the panel offer **Resume caster camera**, which flies back to the moment. **×** on the bar stops the caster.

The settings are remembered in this browser ([`cinema.ts`](https://github.com/Holdi601/3DHeat/blob/main/src/insights/cast/cinema.ts), [`CasterCinema.tsx`](https://github.com/Holdi601/3DHeat/blob/main/src/ui/insights/CasterCinema.tsx)).
- With an external AI on, **Commentary by AI** writes a commentary from the moment list (kinds, times, names or pseudonyms, teams, classes, distances).

It needs persons and kill/death (or capture) events; an `other`/`victim` column makes trades and long shots possible.

## Knowledge lens

The findings list no longer shows the knowledge lens: its literature and metrics read as jargon beside the findings. The lens is still described in [The knowledge lens](knowledge.md).

## Data that makes insights work

- positions with **time**, a **person** and a **team** column;
- an **event** column with kills and deaths (`kill`, `death`), and others (`hit`, `fire`, `capture` ...);
- an **other party** column (`other`, `victim`) for trades and directions;
- a **vehicle** or **type** column for classes; an `ai` column for players against AI;
- a **session** / **match** / **round** column when there are several matches.

The [demo data](demo-data.md) has all of them.
