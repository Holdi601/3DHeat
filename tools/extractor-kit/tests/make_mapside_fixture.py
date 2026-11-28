"""
Writes `src/data/fixtures/mapSides.json`: synthetic, real-shaped matches with the converters' `mapSide` and
`mapSideFrom` (mapside.py), for the viewer's test that its own line-up gives the same sides (teamSides.test.ts).

    python tools/extractor-kit/tests/make_mapside_fixture.py

Shapes (all made up here, no game data): a tank map whose teams each have two spawn groups, used either way match by
match, with shells and far-off aircraft that are not spawns, spawns lying across a diagonal (one team's first
positions spread along the far edge); a north-south map; a clan match with an end swap at half time and in overtime
(per round); a match with a third team and teamless rows.
"""

from __future__ import annotations

import json
import random
import sys
from pathlib import Path

import numpy as np

KIT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(KIT))
import mapside  # noqa: E402

rnd = random.Random(601)
rows: list[dict] = []


def unit(session, person, team, x, z, t, rnd_no=None, kind="unit"):
    rows.append({"s": session, "p": person, "t": team, "x": round(x, 2), "z": round(z, 2), "time": round(t, 3),
                 "r": rnd_no, "k": kind})


# A tank map: the north-west team's spawns at (-640, -650) and (-260, -690); the other team's at (-330, 820) and
# (590, 370). The mission hands its two sides to teams "1" and "2" either way; each match uses some spawn points.
NW = [(-640, -650), (-260, -690)]
SE = [(-330, 820), (590, 370)]
for m in range(10):
    session = f"avg_test_RB_Dom_2026-11-{10 + m:02d}_12-00-00_server"
    nw_team = rnd.choice(["1", "2"])
    se_team = "2" if nw_team == "1" else "1"
    for team, groups in ((nw_team, NW), (se_team, SE)):
        use = rnd.choice([[0], [1], [0, 1]])
        for i in range(14):
            gx, gz = groups[rnd.choice(use)]
            p = f"{session}/{team}/{i}"
            t0 = rnd.uniform(0, 20)
            unit(session, p, team, gx + rnd.uniform(-30, 30), gz + rnd.uniform(-30, 30), t0)
            for k in range(1, 6):
                unit(session, p, team, rnd.uniform(-500, 500), rnd.uniform(-500, 500), t0 + k * 30)
            if rnd.random() < 0.4:  # a respawn mid-map (a captured point)
                q = f"{p}/2"
                unit(session, q, team, rnd.uniform(-200, 200), rnd.uniform(-200, 200), t0 + 300)
        for i in range(25):  # shells: first seen wherever they were fired
            unit(session, f"{session}/{team}/shell{i}", team, rnd.uniform(-900, 900), rnd.uniform(-900, 900),
                 rnd.uniform(30, 600), kind="shell")
        far = 14000 if team == se_team else -14000  # anti-aircraft guns at the map's edge
        for i in range(4):
            unit(session, f"{session}/{team}/aa{i}", team, rnd.uniform(-800, 800), far, 1.0)

# A north-south map, one team per end, spawns slightly off the north-south line.
for m in range(6):
    session = f"avg_line_AB_Conq_2026-11-{10 + m:02d}_12-00-00_server"
    south = rnd.choice(["1", "2"])
    for team in ("1", "2"):
        z = 1200 if team == south else -1100
        for i in range(10):
            unit(session, f"{session}/{team}/{i}", team, 60 + rnd.uniform(-150, 150), z + rnd.uniform(-60, 60), i)

# A clan match in rounds: clan A starts at the west end, the ends swap at round 13 and every 3 rounds of overtime.
session = "clan-a-vs-clan-b m1"
for r in range(1, 31):
    swaps = (r >= 13) + max(0, (r - 25) // 3 + 1 if r >= 25 else 0)
    a_west = swaps % 2 == 0
    for team in ("A", "B"):
        west = (team == "A") == a_west
        for i in range(5):
            x = -1500 if west else 1400
            unit(session, f"{team}{i}", team, x + rnd.uniform(-80, 80), 200 + rnd.uniform(-80, 80), r * 200 + i * 0.01, r)
            unit(session, f"{team}{i}", team, rnd.uniform(-300, 300), rnd.uniform(-300, 300), r * 200 + 60, r)

# Three teams and teamless rows: nobody is lined up.
session = "skirmish 2026-11-20_12-00-00"
for team, (x, z) in (("1", (-900, 0)), ("2", (900, 0)), ("3", (0, 900))):
    for i in range(4):
        unit(session, f"s/{team}/{i}", team, x, z, i)
unit(session, "s/neutral", "0", 0, 0, 0)

east = np.array([r["x"] for r in rows], float)
south = np.array([r["z"] for r in rows], float)
spawn = [r["k"] == "unit" for r in rows]
side, fro = mapside.map_sides([r["s"] for r in rows], [r["p"] for r in rows], [r["t"] for r in rows], east, south,
                              [r["time"] for r in rows], [np.nan if r["r"] is None else r["r"] for r in rows],
                              spawn_rows=spawn)
out = {k: [r[k] for r in rows] for k in ("s", "p", "t", "x", "z", "time", "r")}
out["mapSide"] = side.tolist()
out["mapSideFrom"] = fro
path = KIT.parents[1] / "src" / "data" / "fixtures" / "mapSides.json"
path.write_text(json.dumps(out, separators=(",", ":")) + "\n", encoding="utf-8")
print(path, len(rows), "rows")
