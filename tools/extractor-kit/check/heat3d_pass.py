"""
Near misses of a shot, the same reckoning in every 3DHeat converter: a path of straight pieces against a target's box, in
the target's own frame. The Python twin of the viewer's `src/nearmiss/pass.ts` (kept equal by
tools/extractor-kit/tests/test_heat3d_pass.py); the rows are described in docs/near-misses.md.

Metres, z up, x east, y north; headings in degrees clockwise from north. A converter whose recording has other axes turns
them first and back after. One source, copied into the converters that use it (sync_check.py); edit it there, not in a copy.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Any, Callable, Hashable, Iterable, NamedTuple, Sequence

NAN = float("nan")

#: The columns of a `nearmiss` row beside the usual ones (docs/near-misses.md), with their kind: f float, i small int, s text.
COLUMNS = {"missKind": "s", "missRole": "s", "missDistance": "f", "missRight": "f", "missUp": "f", "missFwd": "f",
           "missPassUp": "f", "closeX": "f", "closeY": "f", "closeZ": "f", "impactX": "f", "impactY": "f",
           "impactZ": "f", "missCalc": "i", "burst": "i", "missNear": "f"}


class Body(NamedTuple):
    """A target's box: half length, half width, and its bottom and top over the point its place is written at."""

    hl: float
    hw: float
    bottom: float
    top: float

    @property
    def mid(self) -> float:
        return (self.bottom + self.top) / 2


class Pose(NamedTuple):
    x: float
    y: float
    z: float
    head: float = 0.0
    pitch: float = 0.0
    roll: float = 0.0


class Miss(NamedTuple):
    kind: str
    distance: float
    right: float
    up: float
    fwd: float
    #: `short`: how far over (+) or under (-) the target's middle the path would have passed; else NaN.
    pass_up: float = NAN


def frame_of(head: float, pitch: float = 0.0, roll: float = 0.0):
    """Forward, up and right of a heading, pitch (nose up) and roll (right side down), degrees, as world vectors."""
    y, p, r = (math.radians(v) if math.isfinite(v) else 0.0 for v in (head, pitch, roll))
    sy, cy, sp, cp, sr, cr = math.sin(y), math.cos(y), math.sin(p), math.cos(p), math.sin(r), math.cos(r)
    r0, u0 = (cy, -sy, 0.0), (-sy * sp, -cy * sp, cp)
    return ((sy * cp, cy * cp, sp),
            (r0[0] * sr + u0[0] * cr, r0[1] * sr + u0[1] * cr, u0[2] * cr),
            (r0[0] * cr - u0[0] * sr, r0[1] * cr - u0[1] * sr, -u0[2] * sr))


def in_frame(f, x: float, y: float, z: float) -> tuple[float, float, float]:
    """A world offset in a frame: forward, up, right."""
    return tuple(a[0] * x + a[1] * y + a[2] * z for a in f)  # type: ignore[return-value]


def box_gap(b: Body, f: float, u: float, r: float) -> float:
    """Metres from a point (forward, up, right of the target's point) to its box; 0 inside."""
    a, c, e = max(abs(f) - b.hl, 0.0), max(b.bottom - u, u - b.top, 0.0), max(abs(r) - b.hw, 0.0)
    return math.sqrt(a * a + c * c + e * e)


def nearest(b: Body, p: Sequence[float], q: Sequence[float]) -> tuple[float, float, tuple[float, float, float]]:
    """Where on a piece of path (offsets in the target's frame) it came nearest the box: share 0..1, gap, offset."""
    d = (q[0] - p[0], q[1] - p[1], q[2] - p[2])

    def gap(s: float) -> float:
        return box_gap(b, p[0] + d[0] * s, p[1] + d[1] * s, p[2] + d[2] * s)

    lo, hi = 0.0, 1.0
    # The gap to a box along a line has one low: close in on it, to a millimetre over some hundred metres.
    for _ in range(44):
        m1, m2 = lo + (hi - lo) / 3, hi - (hi - lo) / 3
        if gap(m1) <= gap(m2):
            hi = m2
        else:
            lo = m1
    s = (lo + hi) / 2
    g = gap(s)
    for e in (0.0, 1.0):
        if gap(e) <= g + 1e-9:
            s, g = e, gap(e)
    return s, g, (p[0] + d[0] * s, p[1] + d[1] * s, p[2] + d[2] * s)


def passed(b: Body, gap: float, at: Sequence[float]) -> Miss:
    """The miss of a path that flew past: the face of the box it passed nearest says the kind."""
    f, u, r = at
    side = max(abs(f) - b.hl, abs(r) - b.hw)
    over, under = u - b.top, b.bottom - u
    kind = "over" if over > 0 and over >= side else "under" if under > 0 and under >= side else "beside"
    return Miss(kind, gap, r, u - b.mid, f)


def landed(b: Body, f, e: Sequence[float], v: Sequence[float], line: Sequence[float] | None = None) -> Miss:
    """
    The miss of a shot that struck the ground nearer the target than it ever flew. `e`: the impact from the target's
    point, `v`: the way the shot came in, both in the world. `line`: the line of fire on the ground where the way in says
    none (a bomb falling straight down).
    """
    at = in_frame(f, *e)
    h = math.hypot(v[0], v[1])
    dx, dy = v[0], v[1]
    if line is not None and not h > max(0.05 * abs(v[2]), 1e-9):
        dx, dy = line[0], line[1]
    n = math.hypot(dx, dy)
    dx, dy = (dx / n, dy / n) if n > 1e-9 else (1.0, 0.0)
    along, side = e[0] * dx + e[1] * dy, abs(e[0] * dy - e[1] * dx)
    fl = math.hypot(f[0][0], f[0][1]) or 1.0
    c = abs((f[0][0] * dx + f[0][1] * dy) / fl)
    s = math.sqrt(max(0.0, 1 - c * c))
    off_along, off_side = abs(along) - (b.hl * c + b.hw * s), side - (b.hl * s + b.hw * c)
    kind = "beside" if off_side > off_along else "short" if along < 0 else "over"
    up = e[2] + (v[2] / h) * -along - b.mid if kind == "short" and h > 1e-9 else NAN
    return Miss(kind, math.hypot(max(abs(at[0]) - b.hl, 0.0), max(abs(at[2]) - b.hw, 0.0)), at[2], at[1] - b.mid, at[0], up)


def covered(b: Body, f, e: Sequence[float], v: Sequence[float], reach: float) -> Miss | None:
    """
    A shot stopped before it came by, not by the ground: what its way carried on would have passed by (0: it would have
    hit); None where the way led away from the target, or it was further than `reach` on.
    """
    h = math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2])
    if not h > 1e-9:
        return None
    k = reach / h
    s, g, at = nearest(b, in_frame(f, *e), in_frame(f, e[0] + v[0] * k, e[1] + v[1] * k, e[2] + v[2] * k))
    return Miss("cover", g, at[2], at[1] - b.mid, at[0]) if 0 < s < 1 else None


@dataclass
class Found:
    """One target a shot narrowly missed."""

    key: Hashable
    miss: Miss
    time: float
    #: Where the target was, and the path's point nearest it (the impact, for a shot that landed; None for `cover`).
    pose: Pose
    close: tuple[float, float, float] | None
    #: `target` for the one it came nearest to, `bystander` for the others.
    role: str = "bystander"
    #: Its distance as a share of the game's "near", at most 1.
    near: float = 1.0
    burst: int = -1


@dataclass
class Limits:
    #: "Near" by the game's meaning (the viewer's default filter) and the farthest written, metres from the box.
    near: float
    far: float
    #: The farthest written for a shot that landed (from the box's edge, on the ground); None: `far`.
    landed: float | None = None
    #: Something in the way this near the target is its cover; further off it is just a hill between them.
    cover: float = 25.0
    #: A shot's end no higher over the target's foot than this is the ground.
    ground: float = 0.7
    #: Seconds between two of one shooter's shots at one target that are still one situation.
    burst: float = 2.0


@dataclass
class Passer:
    """The near misses of a match's shots, given one by one in any order; bursts are numbered at the end (`bursts`)."""

    limits: Limits
    found: list[tuple[Hashable, Found]] = field(default_factory=list)
    counts: dict[str, int] = field(default_factory=dict)

    def shot(self, shooter: Hashable, way: Sequence[tuple[float, float, float, float]],
             targets: Iterable[tuple[Hashable, Body, Callable[[float], "Pose | None"]]], ended: bool,
             hit: Iterable[Hashable] = (), limits: Limits | None = None, target: Hashable = None) -> list[Found]:
        """
        One shot's way as straight pieces (time, x, y, z), against each target (its key, box, and pose at a time).
        `ended`: the last point is where it really ended (on the ground or at something); else it was only lost there
        and flew on, and a target it was still nearing gives no row. `hit`: whom it struck, never missed. `target`:
        whom it was aimed at where the game says so; else the one it came nearest to.
        """
        lim = limits or self.limits
        hit = set(hit)
        out = []
        for key, body, pose in targets:
            f = None if key in hit else self._one(key, body, pose, way, ended, lim)
            if f is not None:
                f.near = min(1.0, f.miss.distance / lim.near)
                out.append(f)
        if out:
            aimed = [f for f in out if f.key == target] if target is not None else [] if hit else [min(out, key=lambda f: f.miss.distance)]
            for f in aimed:
                f.role = "target"
        for f in out:
            self.counts[f.miss.kind] = self.counts.get(f.miss.kind, 0) + 1
            self.found.append((shooter, f))
        return out

    @staticmethod
    def _one(key: Hashable, body: Body, pose: Callable[[float], Pose | None], way, ended: bool, lim: Limits) -> Found | None:
        best = None
        size = math.hypot(body.hl, body.hw) + max(abs(body.bottom), abs(body.top))
        for k in range(len(way) - 1):
            a, b = way[k], way[k + 1]
            p, q = pose(a[0]), pose(b[0])
            if p is None or q is None:
                continue
            m = Pose((p.x + q.x) / 2, (p.y + q.y) / 2, (p.z + q.z) / 2, p.head, p.pitch, p.roll)
            # Offsets with the target's own motion taken off.
            u = (a[1] - p.x, a[2] - p.y, a[3] - p.z)
            v = (b[1] - q.x, b[2] - q.y, b[3] - q.z)
            if _apart(u, v) > max(lim.far, lim.landed or 0) + lim.cover + size:
                continue
            f = frame_of(m.head, m.pitch, m.roll)
            s, g, at = nearest(body, in_frame(f, *u), in_frame(f, *v))
            if best is None or g < best[0]:
                best = (g, k, s, at, f, p, q)
        if best is None:
            return None
        g, k, s, at, f, p, q = best
        t = way[k][0] + (way[k + 1][0] - way[k][0]) * s
        where = Pose(*(p[i] + (q[i] - p[i]) * s for i in range(3)), p.head, p.pitch, p.roll)
        last, before = way[-1], way[-2]
        if k == len(way) - 2 and s >= 1.0:
            if not ended:
                return None
            e = (last[1] - where.x, last[2] - where.y, last[3] - where.z)
            v = (last[1] - before[1], last[2] - before[2], last[3] - before[3])
            if e[2] - body.bottom <= lim.ground:
                miss = landed(body, f, e, v)
                close = last[1:4]
            else:
                miss = covered(body, f, e, v, lim.cover)
                close = None
            if miss is None or miss.distance > (lim.far if miss.kind == "cover" or lim.landed is None else lim.landed) or (miss.distance <= 0 and miss.kind != "cover"):
                return None
            return Found(key, miss, t, where, close)
        if g <= 1e-6 or g > lim.far:
            return None
        a, b = way[k], way[k + 1]
        return Found(key, passed(body, g, at), t, where, tuple(a[i] + (b[i] - a[i]) * s for i in (1, 2, 3)))

    def bursts(self) -> int:
        """Number the situations: one shooter's shots at one target with gaps under `Limits.burst`. Returns how many."""
        n = 0
        last: dict[tuple[Hashable, Hashable], tuple[float, int]] = {}
        for shooter, f in sorted(self.found, key=lambda x: x[1].time):
            had = last.get((shooter, f.key))
            if had is None or f.time - had[0] > self.limits.burst:
                n += 1
                f.burst = n
            else:
                f.burst = had[1]
            last[(shooter, f.key)] = (f.time, f.burst)
        return n


def _apart(u: Sequence[float], v: Sequence[float]) -> float:
    """How near a straight piece comes to the origin."""
    d = (v[0] - u[0], v[1] - u[1], v[2] - u[2])
    n = d[0] * d[0] + d[1] * d[1] + d[2] * d[2]
    s = min(1.0, max(0.0, -(u[0] * d[0] + u[1] * d[1] + u[2] * d[2]) / n)) if n > 0 else 0.0
    return math.sqrt(sum((u[i] + d[i] * s) ** 2 for i in range(3)))


def columns(f: Found, calc: bool, impact: Sequence[float] | None, turn=lambda p: p) -> dict[str, Any]:
    """A row's miss columns, places turned into the recording's axes by `turn`; what is not known is left out."""
    m = f.miss
    out: dict[str, Any] = {"missKind": m.kind, "missRole": f.role, "missDistance": m.distance, "missRight": m.right,
                           "missUp": m.up, "missFwd": m.fwd, "missCalc": int(calc), "burst": f.burst, "missNear": f.near}
    if math.isfinite(m.pass_up):
        out["missPassUp"] = m.pass_up
    for name, p in (("close", f.close), ("impact", impact)):
        if p is not None:
            out.update(zip((name + "X", name + "Y", name + "Z"), turn(p)))
    return out
