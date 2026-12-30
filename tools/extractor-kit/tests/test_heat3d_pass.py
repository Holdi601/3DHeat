"""
The near-miss reckoning the converters share (check/heat3d_pass.py), and the numbers the viewer's own (src/nearmiss/pass.ts)
must give too: `python test_heat3d_pass.py` writes src/nearmiss/pass.fixture.json, which both test suites read.
"""

import json
import math
import random
import sys
from pathlib import Path

KIT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(KIT / "check"))
import heat3d_pass as hp  # noqa: E402

FIXTURE = KIT.parents[1] / "src" / "nearmiss" / "pass.fixture.json"
TANK = hp.Body(3.5, 1.5, 0, 2)


def cases() -> list[dict]:
    rnd = random.Random(20261231)
    out = []
    for i in range(80):
        body = hp.Body(rnd.uniform(0.2, 9), rnd.uniform(0.2, 6), rnd.uniform(-2, 0), rnd.uniform(1, 4))
        f = hp.frame_of(rnd.uniform(0, 360), rnd.uniform(-40, 40), rnd.uniform(-60, 60))
        a, b = ([rnd.uniform(-60, 60), rnd.uniform(-60, 60), rnd.uniform(-20, 20)] for _ in range(2))
        s, g, at = hp.nearest(body, hp.in_frame(f, *a), hp.in_frame(f, *b))
        e = [rnd.uniform(-30, 30), rnd.uniform(-30, 30), rnd.uniform(-1, 1)]
        v = [rnd.uniform(-300, 300), rnd.uniform(-300, 300), rnd.uniform(-80, 5)]
        c = hp.covered(body, f, e, v, 40)
        out.append({"body": body._asdict(), "pose": [a, b], "frame": f, "near": [s, g, *at],
                    "passed": _nums(hp.passed(body, g, at)), "e": e, "v": v, "landed": _nums(hp.landed(body, f, e, v)),
                    "covered": c and _nums(c)})
    return out


def _nums(m: hp.Miss) -> list:
    return [None if isinstance(v, float) and math.isnan(v) else v for v in m]


def close(a, b) -> bool:
    if isinstance(a, (list, tuple)):
        return len(a) == len(b) and all(close(x, y) for x, y in zip(a, b))
    if isinstance(a, dict):
        return a.keys() == b.keys() and all(close(a[k], b[k]) for k in a)
    return abs(a - b) < 1e-5 if isinstance(a, (int, float)) and isinstance(b, (int, float)) else a == b


def test_the_viewer_reckons_with_the_same_numbers():
    assert close(json.loads(json.dumps(cases())), json.loads(FIXTURE.read_text(encoding="utf-8")))


def still(x, y, z=0.0, head=0.0):
    return lambda t: hp.Pose(x, y, z, head)


def test_a_shot_past_two_tanks_and_into_the_ground():
    p = hp.Passer(hp.Limits(2, 10))
    way = [(0, 0, 0, 1), (1, 0, 400, 1)]
    got = p.shot("a", way, [("near", TANK, still(3, 200)), ("far", TANK, still(-8, 300)), ("no", TANK, still(30, 300))], True)
    assert {f.key: (f.role, f.miss.kind, round(f.miss.distance, 3)) for f in got} == {
        "near": ("target", "beside", 1.5), "far": ("bystander", "beside", 6.5)}
    assert got[0].close == (0, 200 - 3.5, 1) or abs(got[0].close[0]) < 1e-9
    assert got[0].miss.right == -3 and got[0].near == 0.75
    short = p.shot("a", [(1, 0, 0, 2), (2, 0, 190, 0)], [("near", TANK, still(0, 200))], True)[0]
    assert short.miss.kind == "short" and abs(short.miss.distance - 6.5) < 1e-6 and short.close == (0, 190, 0)
    assert p.counts == {"beside": 2, "short": 1}


def test_whom_it_struck_a_path_through_and_a_lost_end_give_no_row():
    p = hp.Passer(hp.Limits(2, 10))
    way = [(0, 0, 0, 1), (1, 0, 199, 1)]
    t = [("tank", TANK, still(0, 200))]
    assert p.shot("a", way, t, True, hit=["tank"]) == []
    assert p.shot("a", [(0, 0, 0, 1), (1, 0, 400, 1)], t, True) == []  # through it, no hit known: nothing claimed
    assert p.shot("a", [(0, 0, 0, 1), (1, 0, 190, 1)], t, False) == []  # lost before it came by
    # Whom it struck was its target: the others it passed are bystanders.
    beside = p.shot("a", way, t + [("other", TANK, still(4, 100))], True, hit=["tank"])
    assert [(f.key, f.role) for f in beside] == [("other", "bystander")]


def test_a_wall_before_the_target_is_cover_and_a_hill_far_off_is_not():
    p = hp.Passer(hp.Limits(2, 30))
    t = [("tank", TANK, still(0, 200))]
    wall = p.shot("a", [(0, 2, 0, 1.5), (1, 2, 190, 1.5)], t, True)[0]
    assert wall.miss.kind == "cover" and abs(wall.miss.distance - 0.5) < 1e-6 and wall.close is None
    assert p.shot("a", [(0, 2, 0, 1.5), (1, 2, 160, 1.5)], t, True) == []


def test_a_moving_target_is_met_where_it_is_and_bursts_are_situations():
    p = hp.Passer(hp.Limits(2, 10, burst=3))
    t = [("tank", TANK, lambda t: hp.Pose(10 * t, 200, 0, 90))]
    for t0 in (0, 2, 9):
        way = [(t0, 10 * t0 + 4, 0, 1), (t0 + 1, 10 * t0 + 4, 400, 1)]
        f = p.shot("a", way, t, True)
        assert f == [] or f[0].miss.kind == "beside"  # it drives into the line: through its box
        g = p.shot("a", [(t0, 10 * t0 + 12, 0, 1), (t0 + 1, 10 * t0 + 12, 400, 1)], t, True)[0]
        assert abs(g.miss.distance - 3.5) < 0.05 and g.miss.fwd > 6.9
    assert p.bursts() == 2
    assert [f.burst for _, f in p.found] == [1, 1, 2]


def test_the_columns_leave_out_what_is_not_known():
    p = hp.Passer(hp.Limits(2, 10))
    f = p.shot("a", [(0, 0, 0, 1), (1, 0, 400, 1)], [("t", TANK, still(3, 200))], True)[0]
    p.bursts()
    c = hp.columns(f, False, None, lambda q: (q[0], q[2], q[1]))
    assert set(c) < set(hp.COLUMNS) and "impactX" not in c and "missPassUp" not in c
    assert (c["closeY"], c["missCalc"], c["burst"]) == (1, 0, 1)


if __name__ == "__main__":
    FIXTURE.write_text(json.dumps(cases(), indent=None, separators=(",", ":")) + "\n", encoding="utf-8", newline="\n")
