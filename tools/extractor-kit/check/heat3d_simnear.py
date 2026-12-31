"""
Near misses of a simulator's recording whose shells, rockets, bombs and missiles are objects of their own with a path: the
Python twin of the viewer's `src/data/acmiNearMiss.ts` (kept equal by tools/extractor-kit/tests/test_heat3d_simnear.py),
for the recorders that write the Tacview table themselves (DCS, IL-2). One source, copied into the converters that use it
(sync_check.py), beside heat3d_pass.py; edit it there, not in a copy.

    near = TableNear()
    for row in rows:            # the table's rows, in time order
        table.add(row)
        for r in near.see(row): # `nearmiss` rows, a second behind (a hit may be told after the weapon is gone)
            table.add(r)
    for r in near.finish(): table.add(r)
    doc["selfCheck"]["aim"] = near.check()

The rules (docs/near-misses.md): the weapon's own samples joined straight against every enemy unit's box where that unit was
at the same moment; the box by the unit's Tacview type (no recording names sizes); a shell that came down has its last sample
there; what vanished in the air is carried on for that frame; whom it hit is never missed.
"""

from __future__ import annotations

import math
import re
from dataclasses import dataclass, field
from typing import Any, Hashable, Iterator, Sequence

try:
    from . import heat3d_pass as hp
except ImportError:  # the kit's own tests
    import heat3d_pass as hp

#: "Near" and the farthest written, metres from the box: shells and bullets; missiles, rockets, bombs, torpedoes.
SHELL_LIMIT = (10.0, 50.0)
WEAPON_LIMIT = (50.0, 200.0)
#: The smallest distance the rows can honestly claim: paths joined straight between samples, boxes by type.
ACCURACY = 5.0
#: Past this a unit's last sample is where it stands, not moved on at its speed, seconds.
STALE = 3.0
#: A removal this soon after the last sample: the last sample is the weapon's end.
SAME = 0.02
#: One shooter's shells at one unit further apart than this are two situations, seconds.
BURST_GAP = 1.0
CELL = 2000.0
#: A hit on a unit this near in time to a shot's passing it was most likely that shot's, seconds.
HURT = 0.5
#: Rows wait this long for such a hit to be told, seconds.
WAIT = 1.0
#: A weapon nobody names a launcher for came from its own side's unit nearest its first sample, within this, metres.
LAUNCHED = {"shell": 300.0, "weapon": 1500.0}

AIRPLANE = hp.Body(8, 6, -1.5, 2.5)
HELI = hp.Body(7, 3, -2, 2)
VEHICLE = hp.Body(3.5, 1.6, 0, 2.6)
PERSON = hp.Body(0.3, 0.3, 0, 1.8)
CARRIER = hp.Body(160, 35, 0, 30)
WARSHIP = hp.Body(70, 8, 0, 25)
BOAT = hp.Body(25, 5, 0, 8)

_I = re.IGNORECASE
_NEUTRAL = re.compile(r"^(neutral|neutrals|grey|gray|white)$", _I)
_CHUTE = re.compile("Parachutist", _I)
_SHELL = re.compile(r"(^|\+)(Shell|Bullet|Projectile)(\+|$)", _I)
_WEAPON = re.compile(r"(^|\+)(Missile|Rocket|Bomb|Torpedo|Weapon)(\+|$)", _I)
_PAD = re.compile("Aerodrome|FARP|AircraftCarrier", _I)
_TARGET = re.compile(r"(^|\+)(Air|Ground|Sea)(\+|$)", _I)
_NOT_TARGET = re.compile("Bullseye|Navaid|Waypoint|Decoy|Flare|Chaff|Shrapnel|Debris|Container|Parachutist|Weapon|Missile|"
                         "Rocket|Bomb|Shell|Bullet|Projectile|Torpedo|Grenade", _I)
_STATIC = re.compile(r"(^|\+)(Static|Building)(\+|$)", _I)

Vec = Sequence[float]


def kind_of(type_: str) -> str:
    """What an object is by its Tacview type: air, heli, target, shell, weapon, pad, chute, other."""
    if _CHUTE.search(type_):
        return "chute"
    if _SHELL.search(type_) and not re.search("Missile|Rocket|Bomb|Torpedo", type_, _I):
        return "shell"
    if _WEAPON.search(type_) and not re.search("Decoy|Flare|Chaff", type_, _I):
        return "weapon"
    if _PAD.search(type_):
        return "pad"
    if not _TARGET.search(type_) or _NOT_TARGET.search(type_):
        return "other"
    if re.search(r"(^|\+)Air(\+|$)", type_, _I) and not re.search(r"(^|\+)Ground(\+|$)", type_, _I):
        return "heli" if re.search("Rotorcraft|Helicopter", type_, _I) else "air"
    return "target"


def body_of(type_: str) -> hp.Body | None:
    """A unit's box by its type, None for what no shot is a near miss of."""
    k = kind_of(type_)
    if re.search("AircraftCarrier", type_, _I):
        return CARRIER
    if _STATIC.search(type_):
        return None
    if k in ("air", "heli"):
        return AIRPLANE if k == "air" else HELI
    if k != "target":
        return None
    if re.search("Human|Infantry|Parachutist", type_, _I):
        return PERSON
    if re.search("Sea|Watercraft", type_, _I):
        return WARSHIP if re.search("Warship|Frigate|Cruiser|Destroyer|Corvette", type_, _I) else BOAT
    return VEHICLE


@dataclass(eq=False)
class Unit:
    key: Hashable
    info: Any
    team: str
    body: hp.Body
    air: bool
    t: float
    at: Vec
    cell: tuple[int, int]
    was_t: float = 0.0
    was: Vec = (0.0, 0.0, 0.0)
    v: Vec = (0.0, 0.0, 0.0)
    head: float = math.nan
    pitch: float = math.nan
    roll: float = math.nan

    def place(self, t: float) -> tuple[float, ...]:
        """Where it was at `t`: between its last two samples, or moved on from the last."""
        if t >= self.t:
            lag = t - self.t if t - self.t <= STALE else 0.0
            return tuple(p + v * lag for p, v in zip(self.at, self.v))
        span = self.t - self.was_t
        s = max(0.0, (t - self.was_t) / span) if span > 1e-6 else 1.0
        return tuple(a + (b - a) * s for a, b in zip(self.was, self.at))


@dataclass
class Best:
    gap: float
    t: float
    at: Vec
    close: Vec
    frame: Any
    local: Vec
    #: Nearest at the path's last point: it was still coming.
    last: bool


@dataclass(eq=False)
class Shot:
    key: Hashable
    info: Any
    team: str
    shooter: str
    shell: bool
    limit: tuple[float, float]
    start: Vec
    t: float
    at: Vec
    v: Vec = (0.0, 0.0, 0.0)
    n: int = 1
    todo: list[tuple[float, ...]] = field(default_factory=list)
    best: dict[Unit, Best] = field(default_factory=dict)
    hit: set[Hashable] = field(default_factory=set)
    gone: float | None = None


@dataclass
class Near:
    """One unit a shot narrowly missed."""

    weapon: Hashable
    weapon_info: Any
    victim: Hashable
    victim_info: Any
    shooter: str
    t: float
    at: Vec
    close: Vec | None
    start: Vec
    impact: Vec | None
    miss: hp.Miss
    role: str
    calc: bool
    near: float
    burst: int
    #: Its last stretch is worked out and nothing says what stood there (`missLevel` 0). The rest of a path is recorded: a
    #: wall in the way would have ended it. In the air there is none.
    unchecked: bool = False


class SimNear:
    """
    Samples and removals of every object in time order; `out` fills with what the shots narrowly missed.

    `shell`, `weapon`: "near" and the farthest written. `same`: a removal this soon after the last sample has the weapon's
    end in that sample (seconds; negative: never, the recording writes the removal a frame after the end). `jitter`: how
    much longer than that frame a falling shell may still have taken to the ground.
    """

    def __init__(self, shell: tuple[float, float] = SHELL_LIMIT, weapon: tuple[float, float] = WEAPON_LIMIT, same: float = SAME,
                 jitter: float = 0.1) -> None:
        self.shell, self.weapon, self.same, self.jitter = shell, weapon, same, jitter
        self.counts: dict[str, int] = {"shots": 0, "through": 0}
        self.units: dict[Hashable, Unit] = {}
        self.shots: dict[Hashable, Shot] = {}
        self.cells: dict[tuple[int, int], dict[Unit, None]] = {}
        self.due: dict[Shot, None] = {}
        self.gone_units: list[Unit] = []
        self._bursts: dict[tuple[str, Hashable], tuple[int, float]] = {}
        self._next = 1
        self._now = -math.inf
        self.out: list[Near] = []

    def sample(self, key: Hashable, t: float, x: float, y: float, z: float, type_: str, team: str, info: Any,
               attitude: tuple[float, float, float] | None = None, shooter: str = "", muzzle: Vec | None = None,
               velocity: Vec | None = None) -> None:
        """An object at a moment. A weapon's `velocity` at its first sample, where known: one gone before a second still flew."""
        if not (math.isfinite(x) and math.isfinite(y) and math.isfinite(t)):
            return
        at = (x, y, z if math.isfinite(z) else 0.0)
        self.advance(t)
        w = self.shots.get(key)
        if w is not None:
            w.info = info
            dt = t - w.t
            if dt <= 1e-3:
                return
            w.todo.append((*w.at, w.t))
            w.v = tuple((b - a) / dt for a, b in zip(w.at, at))
            w.at, w.t, w.n = at, t, w.n + 1
            self.due[w] = None
            return
        cell = (math.floor(x / CELL), math.floor(y / CELL))
        u = self.units.get(key)
        if u is not None:
            u.info, u.team = info, team
            if attitude is not None:
                u.head, u.pitch, u.roll = attitude
            dt = t - u.t
            if dt > 1e-3:
                u.was, u.was_t = u.at, u.t
                u.v = tuple((b - a) / dt for a, b in zip(u.at, at))
                u.t = t
            u.at = at
            if cell != u.cell:
                self.cells.get(u.cell, {}).pop(u, None)
                u.cell = cell
                self.cells.setdefault(cell, {})[u] = None
            return
        kind = kind_of(type_)
        if kind in ("weapon", "shell"):
            self.counts["shots"] += 1
            self.shots[key] = Shot(key, info, team, shooter, kind == "shell", self.shell if kind == "shell" else self.weapon,
                                   muzzle or at, t, at)
            if velocity is not None:
                self.shots[key].v, self.shots[key].n = velocity, 2
            return
        body = body_of(type_)
        if body is None:
            return
        u = Unit(key, info, team, body, kind in ("air", "heli"), t, at, cell, t, at)
        if attitude is not None:
            u.head, u.pitch, u.roll = attitude
        self.units[key] = u
        self.cells.setdefault(cell, {})[u] = None

    def hit(self, weapon: Hashable, target: Hashable) -> None:
        """A weapon hit a unit: no near miss of that one. Before the weapon's `removed`."""
        if weapon in self.shots:
            self.shots[weapon].hit.add(target)

    def removed(self, key: Hashable, t: float) -> None:
        self.advance(t)
        w = self.shots.pop(key, None)
        if w is not None:
            w.gone = t
            self.due[w] = None
            return
        u = self.units.pop(key, None)
        if u is not None:
            self.gone_units.append(u)

    def advance(self, t: float) -> None:
        """The time is now `t`: the pieces and ends of the frames before are measured."""
        if t > self._now:
            self._settle()
            self._now = t

    def finish(self) -> None:
        self._settle()

    def _settle(self) -> None:
        for w in self.due:
            for i, a in enumerate(w.todo):
                b = w.todo[i + 1] if i + 1 < len(w.todo) else (*w.at, w.t)
                self._piece(w, a, b, i == len(w.todo) - 1)
            w.todo.clear()
            if w.gone is not None:
                self._end(w)
        self.due.clear()
        # Units gone in the frame that is over: they were there for its shots.
        for u in self.gone_units:
            self.cells.get(u.cell, {}).pop(u, None)
        self.gone_units.clear()

    def _piece(self, w: Shot, a: Vec, b: Vec, last: bool) -> None:
        """A way in the air from `a` to `b` (x, y, z, t) against every enemy near it."""
        if not w.team:
            return
        far = w.limit[1]
        (x0, x1), (y0, y1) = ((math.floor((min(a[k], b[k]) - far) / CELL), math.floor((max(a[k], b[k]) + far) / CELL)) for k in (0, 1))
        for k in w.best.values():
            k.last = False  # an older piece's low that was its end is one no more
        for cx in range(x0, x1 + 1):
            for cy in range(y0, y1 + 1):
                for u in self.cells.get((cx, cy), ()):
                    self._against(w, u, a, b, last)

    def _against(self, w: Shot, u: Unit, a: Vec, b: Vec, last: bool) -> None:
        if not u.team or u.team == w.team or _NEUTRAL.match(u.team) or u.key in w.hit:
            return
        pa, pb = u.place(a[3]), u.place(b[3])
        p = [a[k] - pa[k] for k in range(3)]
        q = [b[k] - pb[k] for k in range(3)]
        if hp._apart(p, q) > w.limit[1] + math.sqrt(u.body.hl ** 2 + u.body.hw ** 2 + max(u.body.top, -u.body.bottom) ** 2):
            return
        f = hp.frame_of(u.head, u.pitch, u.roll)
        s, gap, local = hp.nearest(u.body, hp.in_frame(f, *p), hp.in_frame(f, *q))
        had = w.best.get(u)
        if had is not None and had.gap <= gap:
            return
        t = a[3] + (b[3] - a[3]) * s
        w.best[u] = Best(gap, t, u.place(t), tuple(a[k] + (b[k] - a[k]) * s for k in range(3)), f, local, last and s >= 1)

    def _end(self, w: Shot) -> None:
        """A shot is over: whom it narrowly missed."""
        if w.n < 2 or not w.team or w.gone is None:
            return
        own = w.gone - w.t <= self.same
        # What it still flew, unsampled: up to the frame it was gone in.
        more = 0.0 if own else min(1.0, w.gone - w.t)
        if more > 0:
            before = dict(w.best)
            self._piece(w, (*w.at, w.t), (*(p + v * more for p, v in zip(w.at, w.v)), w.t + more), True)
            for u, k in w.best.items():
                k.last = before.get(u) is not k
        out: list[tuple[Unit, Best, hp.Miss, Vec | None, Vec | None, bool, float]] = []
        for u, b in w.best.items():
            if u.key in w.hit:
                continue
            r = self._ended(w, u, b, own, more) if b.last else (hp.passed(u.body, b.gap, b.local), w.at if own else None, b.close, False, b.t)
            if r is None:
                continue
            if r[0].distance <= 1e-6 and r[0].kind != "cover":
                self.counts["through"] += 1
            elif r[0].distance <= w.limit[1]:
                out.append((u, b, *r))
        out.sort(key=lambda o: o[2].distance)
        for i, (u, b, miss, impact, close, calc, t) in enumerate(out):
            self.counts[miss.kind] = self.counts.get(miss.kind, 0) + 1
            self.out.append(Near(w.key, w.info, u.key, u.info, w.shooter, t, b.at, close, w.start, impact, miss,
                                 "target" if i == 0 and not w.hit else "bystander", calc, min(1.0, miss.distance / w.limit[0]),
                                 self._burst(w, u, t), calc and miss.kind != "cover" and not _flying(u)))

    def _ended(self, w: Shot, u: Unit, b: Best, own: bool, more: float) -> tuple[hp.Miss, Vec | None, Vec | None, bool, float] | None:
        """The miss of a shot nearest at its very end."""
        flying = _flying(u)
        floor = b.at[2] + u.body.bottom
        e: Vec | None = None
        t = w.t
        if own:
            # Going down, or about as high as the unit stands: the ground (a shell burst on its way up is not). For an aircraft
            # only the second: low over the ground or standing on it.
            if abs(w.at[2] - floor) < 15 or (w.v[2] < 0 and not u.air):
                e = w.at
        elif not flying and w.v[2] < 0 and w.at[2] >= floor:
            s = (floor - w.at[2]) / w.v[2]
            if s <= more + self.jitter:
                e, t = (w.at[0] + w.v[0] * s, w.at[1] + w.v[1] * s, floor), w.t + s
        if e is not None:
            at = u.place(t)
            miss = hp.landed(u.body, b.frame, [e[k] - at[k] for k in range(3)], w.v, (e[0] - w.start[0], e[1] - w.start[1]))
            return miss, e, e, not own, t
        if not own and w.shell:
            # Gone in the air between two frames without its end written: it struck something that is no unit.
            at = u.place(w.t)
            speed = math.sqrt(sum(v * v for v in w.v))
            miss2 = hp.covered(u.body, b.frame, [w.at[k] - at[k] for k in range(3)],
                               [w.v[k] - (u.v[k] if flying else 0.0) for k in range(3)], speed * max(more, 1e-3))
            return None if miss2 is None else (miss2, None, None, True, b.t)
        return hp.passed(u.body, b.gap, b.local), w.at if own else None, b.close, not own, b.t  # burst or spent in the air

    def _burst(self, w: Shot, u: Unit, t: float) -> int:
        """The situation: one shooter's shells at one unit without a pause; every missile, rocket or bomb its own."""
        if w.shell:
            had = self._bursts.get((w.shooter, u.key))
            if had is not None and abs(t - had[1]) <= BURST_GAP:
                self._bursts[w.shooter, u.key] = (had[0], max(had[1], t))
                return had[0]
        n, self._next = self._next, self._next + 1
        if w.shell:
            self._bursts[w.shooter, u.key] = (n, t)
        return n


def _flying(u: Unit) -> bool:
    return u.air and math.sqrt(sum(v * v for v in u.v)) > 0.5


# ------------------------------------------------------------------ the Tacview table's rows

#: What a `nearmiss` row takes over from the last row of the unit it is about.
WHO = ("Object", "Name", "Type", "Pilot", "Group", "Country", "Coalition", "Color", "Recording", "Actor", "UnitName")


#: The columns the rows bring beside the table's own, for a schema written before the rows are known: a value of each kind.
COLUMNS: dict[str, Any] = {"other": "x", "WeaponName": "x", "ShooterVehicle": "x", "fromX": 0.0, "fromY": 0.0, "fromZ": 0.0,
                           **{c: "x" if k == "s" else 0.0 for c, k in hp.COLUMNS.items()}, "missLevel": 0.0}


class TableNear:
    """The near misses of a sim recorder's table, row by row (see the file's note)."""

    def __init__(self) -> None:
        self.sim = SimNear()
        self.launchers: dict[str, str] = {}
        self.hurt: dict[str, list[float]] = {}
        self.wait: list[Near] = []
        self.kinds: dict[str, int] = {}
        self.rows = 0
        self.struck = 0

    def see(self, row: dict) -> Iterator[dict]:
        key, event, t = str(row.get("Object") or ""), row.get("Event") or "", row.get("Time")
        if not isinstance(t, (int, float)):
            return
        if event in ("", "spawn") and key:
            self._sample(key, t, row)
        elif event in ("despawn", "end") and key:
            self.sim.removed(key, t)
        elif event == "launch" and row.get("Weapon") and row.get("Shooter"):
            self.launchers[str(row["Weapon"])] = str(row["Shooter"])
            w = self.sim.shots.get(str(row["Weapon"]))
            if w is not None:
                w.shooter = str(row["Shooter"])
        if event in ("hit", "hit_taken") and row.get("Target"):
            self.struck_by(str(row["Target"]), t, row.get("Weapon"))
        yield from self._take(t)

    def struck_by(self, target: str, t: float, weapon: Any = None) -> None:
        """A hit told by the recording, by a weapon it may name."""
        self.hurt.setdefault(target, []).append(t)
        if weapon not in (None, ""):
            self.sim.hit(str(weapon), target)

    def finish(self) -> Iterator[dict]:
        self.sim.finish()
        yield from self._take(math.inf)

    def check(self) -> dict[str, Any]:
        """What was counted, for the match document's `selfCheck.aim`."""
        return {"shots": self.sim.counts["shots"], "nearMisses": self.rows, "nearKinds": dict(sorted(self.kinds.items())),
                "through": self.sim.counts["through"], "hitInstead": self.struck,
                "near": {"shell": SHELL_LIMIT[0], "weapon": WEAPON_LIMIT[0]},
                "far": {"shell": SHELL_LIMIT[1], "weapon": WEAPON_LIMIT[1]}, "nearAccuracy": ACCURACY}

    def _sample(self, key: str, t: float, row: dict) -> None:
        x, y, z = (row.get(k) for k in ("X", "Y", "Altitude"))
        if not isinstance(x, (int, float)) or not isinstance(y, (int, float)):
            return
        z = z if isinstance(z, (int, float)) else math.nan
        type_, team = str(row.get("Type") or ""), str(row.get("Coalition") or "")
        shooter, muzzle = self.launchers.get(key, ""), None
        if key not in self.sim.shots and key not in self.sim.units:
            kind = kind_of(type_)
            if kind in LAUNCHED:
                by = self.sim.units.get(shooter) if shooter else self._nearest((x, y, z), t, team, LAUNCHED[kind])
                if by is not None:
                    shooter, muzzle, team = str(by.key), by.place(t), team or by.team
        att = tuple(v if isinstance(v, (int, float)) else math.nan for v in (row.get(k) for k in ("Heading", "Pitch", "Roll")))
        info = {k: row[k] for k in (*WHO, "Heading", "Pitch", "Roll", "Latitude", "Longitude", "X", "Y") if row.get(k) not in (None, "")}
        self.sim.sample(key, t, x, y, z, type_, team, info, att if math.isfinite(att[0]) else None, shooter, muzzle)  # type: ignore[arg-type]

    def _nearest(self, at: Vec, t: float, team: str, within: float) -> Unit | None:
        cx, cy = math.floor(at[0] / CELL), math.floor(at[1] / CELL)
        near = [(math.dist(u.place(t), at), i, u) for i, u in enumerate(
            u for dx in (-1, 0, 1) for dy in (-1, 0, 1) for u in self.sim.cells.get((cx + dx, cy + dy), ())) if u.team == team]
        d, _, u = min(near, default=(math.inf, 0, None))
        return u if d <= within else None

    def _take(self, now: float) -> Iterator[dict]:
        if self.sim.out:
            self.wait += self.sim.out
            self.sim.out = []
        if not self.wait or min(m.t for m in self.wait) + WAIT > now:
            return
        for m in [m for m in self.wait if m.t + WAIT <= now]:
            if any(abs(t - m.t) <= HURT for t in self.hurt.get(str(m.victim), ())):
                self.struck += 1  # the recording says that unit was hit then: not a near miss
            else:
                yield self._row(m)
        self.wait = [m for m in self.wait if m.t + WAIT > now]

    def _row(self, m: Near) -> dict:
        self.rows += 1
        self.kinds[m.miss.kind] = self.kinds.get(m.miss.kind, 0) + 1
        who, by = m.victim_info, self.sim.units.get(m.shooter)
        row = {k: v for k, v in who.items() if k not in ("X", "Y")}
        row.update(Time=m.t, X=m.at[0], Y=m.at[1], Altitude=m.at[2], Event="nearmiss", Inferred="inferred", Detail=m.miss.kind,
                   Shooter=m.shooter, other=m.shooter, Target=str(m.victim), Weapon=str(m.weapon),
                   WeaponName=m.weapon_info.get("Name", ""), ShooterVehicle=by.info.get("Name", "") if by is not None else "")
        if isinstance(who.get("Latitude"), (int, float)) and isinstance(who.get("Longitude"), (int, float)):
            lat = who["Latitude"] + (m.at[1] - who["Y"]) / 111320
            row["Latitude"] = lat
            row["Longitude"] = who["Longitude"] + (m.at[0] - who["X"]) / (111320 * max(0.01, math.cos(math.radians(lat))))
        row.update(zip(("fromX", "fromY", "fromZ"), m.start))
        found = hp.Found(m.victim, m.miss, m.t, hp.Pose(*m.at), m.close, m.role, m.near, m.burst)  # type: ignore[arg-type]
        row.update(hp.columns(found, m.calc, m.impact))
        if m.unchecked:
            row["missLevel"] = 0
        return row
