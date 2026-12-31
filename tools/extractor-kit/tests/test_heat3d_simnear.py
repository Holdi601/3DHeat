"""
The near misses of the sim recorders (check/heat3d_simnear.py), and the scenes whose numbers the viewer's own finder
(src/data/acmiNearMiss.ts) must give too: `python test_heat3d_simnear.py` writes src/data/acmiNearMiss.fixture.json, which
both test suites read.
"""

import json
import math
import random
import sys
from pathlib import Path

KIT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(KIT / "check"))
import heat3d_simnear as sn  # noqa: E402

FIXTURE = KIT.parents[1] / "src" / "data" / "acmiNearMiss.fixture.json"
TYPES = ["Ground+Heavy+Armor+Vehicle+Tank", "Air+FixedWing", "Air+Rotorcraft", "Ground+Light+Human+Infantry", "Sea+Watercraft+Warship",
         "Ground+Static+Building"]
SHOTS = ["Projectile+Shell", "Weapon+Missile", "Medium+Weapon+Bomb"]


def scenes() -> list[dict]:
    """Made-up scenes: each a list of steps in time order, [key, t, x, y, z, type, team, heading, pitch, roll] or [key, t] (gone)."""
    rnd = random.Random(20261231)
    out = []
    for n in range(24):
        steps = []
        units = []
        for i in range(4):
            type_ = rnd.choice(TYPES)
            up = rnd.uniform(200, 600) if type_.startswith("Air") else 0.0
            v = [rnd.uniform(-60, 60), rnd.uniform(-60, 60), 0.0] if type_.startswith("Air") else [rnd.uniform(-8, 8), rnd.uniform(-8, 8), 0.0]
            units.append((f"u{i}", type_, "blue" if i else "red", [rnd.uniform(-120, 120), rnd.uniform(-120, 120), up], v,
                          [rnd.uniform(0, 360), rnd.uniform(-10, 10), rnd.uniform(-30, 30)]))
        at_ = rnd.choice(units[1:])
        start = [rnd.uniform(-900, 900), rnd.uniform(-900, 900), rnd.uniform(0, 900)]
        type_, step, flight = rnd.choice(SHOTS), rnd.choice([0.25, 0.4]), rnd.uniform(1.0, 2.5)
        goal = [at_[3][k] + at_[4][k] * (1 + flight) + rnd.uniform(-15, 15) for k in range(3)]
        v = [(goal[k] - start[k]) / flight for k in range(3)]
        for i in range(14):
            for key, ty, team, p, w, att in units:
                steps.append([key, i * 0.5, *(p[k] + w[k] * i * 0.5 for k in range(3)), ty, team, *att])
        t = 1.0
        last = None
        while t <= 1.0 + flight + rnd.choice([0.0, 0.0, 0.6]):
            last = [start[k] + v[k] * (t - 1.0) for k in range(3)]
            steps.append(["w", t, *last, type_, "red", 0.0, 0.0, 0.0])
            t += step
        if n % 2 and last:  # its end written, in the frame it is removed in, the step cut short
            e = t - step + 0.1
            steps.append(["w", e, *(start[k] + v[k] * (e - 1.0) for k in range(3)), type_, "red", 0.0, 0.0, 0.0])
            steps.append(["w", e])
        else:
            steps.append(["w", t])
        steps.sort(key=lambda s: (s[1], len(s) == 2))
        steps = [[round(q, 4) if isinstance(q, float) else q for q in s] for s in steps]
        out.append({"steps": steps, "rows": _rows(steps)})
    return out


def _rows(steps: list[list]) -> list[list]:
    near = sn.SimNear()
    for s in steps:
        if len(s) == 2:
            near.removed(s[0], s[1])
        else:
            key, t, x, y, z, type_, team, *att = s
            near.sample(key, t, x, y, z, type_, team, key, tuple(att), "gun")
    near.finish()
    return [[m.victim, m.miss.kind, m.role, int(m.calc), int(m.unchecked), m.burst, *(_num(v) for v in (
        m.t, m.near, m.miss.distance, m.miss.right, m.miss.up, m.miss.fwd, m.miss.pass_up, *m.at, *(m.close or []), *(m.impact or [])))]
        for m in near.out]


def _num(v: float):
    return None if math.isnan(v) else round(v, 5)


def close(a, b) -> bool:
    if isinstance(a, list):
        return isinstance(b, list) and len(a) == len(b) and all(close(x, y) for x, y in zip(a, b))
    return abs(a - b) < 1e-3 if isinstance(a, (int, float)) and isinstance(b, (int, float)) else a == b


def test_the_viewer_finds_the_same_misses():
    kept = json.loads(FIXTURE.read_text(encoding="utf-8"))
    assert all(close(json.loads(json.dumps(s["rows"])), k["rows"]) for s, k in zip(scenes(), kept, strict=True))
    kinds = {r[1] for k in kept for r in k["rows"]}
    assert {"over", "under", "beside", "short"} <= kinds and {r[3] for k in kept for r in k["rows"]} == {0, 1}
    assert {(r[3], r[4]) for k in kept for r in k["rows"]} == {(0, 0), (1, 0), (1, 1)}


def table(rows: list[dict]) -> tuple[list[dict], sn.TableNear]:
    near = sn.TableNear()
    out = [r for row in sorted(rows, key=lambda r: r["Time"]) for r in near.see(row)]
    return out + list(near.finish()), near


def unit(key: str, type_: str, side: str, x: float, y: float) -> list[dict]:
    return [{"Object": key, "Name": f"{key}-1", "Type": type_, "Coalition": side, "Time": i * 0.5, "X": x, "Y": y, "Altitude": 0.0,
             "Heading": 0.0, "Event": "", "Latitude": 40.0, "Longitude": 30.0} for i in range(10)]


def shell(x: float, key: str = "s") -> list[dict]:
    """400 m/s north past y 0..600, 1 m up, gone at 2.5 s."""
    way = [{"Object": key, "Name": "M1", "Type": "Projectile+Shell", "Coalition": "Red", "Time": 1 + i * 0.25, "X": x, "Y": i * 100.0,
            "Altitude": 1.0, "Event": ""} for i in range(7)]
    return [*way, {"Object": key, "Time": 2.6, "Event": "despawn"}]


TANK = "Ground+Heavy+Armor+Vehicle+Tank"


def test_a_table_gets_its_rows_at_the_unit_missed():
    rows, near = table([*unit("gun", TANK, "Red", 0, 0), *unit("foe", TANK, "Blue", 5, 300), *unit("pal", TANK, "Red", -5, 400), *shell(0)])
    (r,) = rows
    assert (r["Object"], r["Event"], r["Shooter"], r["Target"], r["WeaponName"], r["ShooterVehicle"]) == ("foe", "nearmiss", "gun", "foe", "M1", "gun-1")
    assert r["missKind"] == "beside" and abs(r["missDistance"] - 3.4) < 1e-6 and r["missRight"] == -5 and r["missCalc"] == 0
    assert (r["fromX"], r["fromY"], r["X"], r["Coalition"]) == (0, 0, 5, "Blue") and abs(r["Latitude"] - 40.0) < 1e-9
    assert near.check()["nearMisses"] == 1 and near.check()["shots"] == 1


def test_a_unit_the_recording_says_was_hit_was_not_missed():
    foe = [*unit("gun", TANK, "Red", 0, 0), *unit("foe", TANK, "Blue", 5, 300), *shell(0)]
    # The hit is told after the shell is gone.
    rows, near = table([*foe, {"Time": 2.0, "Event": "hit", "Object": "gun", "Target": "foe", "Shooter": "gun"}])
    assert rows == [] and near.check()["hitInstead"] == 1
    rows, _ = table([*foe, {"Time": 1.1, "Event": "hit", "Object": "gun", "Target": "foe", "Weapon": "s", "Shooter": "gun"}])
    assert rows == []


def test_the_launcher_told_is_the_shooter():
    rows, _ = table([*unit("gun", TANK, "Red", 0, 0), *unit("far", TANK, "Red", 0, -900), *unit("foe", TANK, "Blue", 5, 300), *shell(0),
                     {"Time": 0.9, "Event": "launch", "Object": "far", "Shooter": "far", "Weapon": "s"}])
    assert [r["Shooter"] for r in rows] == ["far"]


def test_a_shell_without_a_side_is_its_launchers():
    shells = [{k: v for k, v in r.items() if k != "Coalition"} for r in shell(0)]
    foe = [*unit("gun", TANK, "Red", 0, 0), *unit("foe", TANK, "Blue", 5, 300), *shells]
    assert table(foe)[0] == []  # nobody says whose it is
    told = {"Time": 0.9, "Event": "launch", "Object": "gun", "Shooter": "gun", "Weapon": "s"}
    assert [r["Object"] for r in table([*foe, told])[0]] == ["foe"]


if __name__ == "__main__":
    FIXTURE.write_text(json.dumps(scenes(), separators=(",", ":")).replace('{"steps"', '\n{"steps"') + "\n", encoding="utf-8")
    print(f"written: {FIXTURE}")
