"""
What helped or hindered somebody while they shot: the `influence` rows, the same in every 3DHeat converter (described in
docs/influences.md). One row is one influence on one unit over one span of time. The rows go into the match's side file
`<match>.influences.parquet` (`side_table`), never into its main table: there they would count as something that happened.

A converter reads the states out of its recording as changes, `(time, value)` in time order, and gets spans from here:
`on_off` for a state that is on or off, `words` for one of several, `steps` for a value that rises and falls. Only what the
recording says, or what follows from it and the game's own values, becomes a row; `check` says what a recording leaves out.

One source, copied into the converters that use it (sync_check.py); edit it there, not in a copy.
"""

from __future__ import annotations

import math
from typing import Any, Iterable, Mapping, NamedTuple, Sequence

EVENT = "influence"
#: The side file's name in a match's files, and the rows' version in its parquet metadata.
ROLE = "influences"
FORMAT_KEY = b"heat3d.influences.version"
FORMAT = b"4"

#: The columns of an `influence` row beside the usual ones, with their kind: f float, i int, s text.
COLUMNS = {"inflId": "s", "inflName": "s", "inflKind": "s", "inflEffect": "i", "inflWhat": "s", "inflFactor": "f",
           "inflAdd": "f", "inflUnit": "s", "inflFrom": "f", "inflTo": "f", "inflLevel": "f", "inflColumn": "s",
           "inflBy": "s", "inflBySlot": "s", "inflOn": "s", "inflSource": "s", "inflSizeSource": "s"}

HELPS, HINDERS, UNSAID = 1, -1, 0


class Influence(NamedTuple):
    """What an influence is; `effect` 0 where the game does not say whether it helps, `what` empty where not what it changes."""

    id: str
    name: str
    kind: str
    effect: int = UNSAID
    what: str = ""
    factor: float | None = None
    add: float | None = None
    unit: str = ""
    source: str = "recorded"
    size_source: str = ""
    on: str = "own"


class Span(NamedTuple):
    """From when to when, None: still on at the end; the strength then, or the word it had."""

    start: float
    end: float | None
    value: Any = None


def words(changes: Iterable[tuple[float, Any]], until: float | None = None) -> list[Span]:
    """
    The spans of every value but None, "" and False, each until the next change. `until` cuts what is after it, and ends
    nothing: a state still on there has no end (the unit died or the file stopped, the state did not).
    """
    out: list[Span] = []
    on: tuple[float, Any] | None = None
    for t, v in changes:
        if until is not None and t > until:
            break
        v = None if v is None or v is False or v == "" or (isinstance(v, float) and math.isnan(v)) else v
        if on is not None and v == on[1]:
            continue
        if on is not None and t > on[0]:
            out.append(Span(on[0], t, on[1]))
        on = None if v is None else (t, v)
    if on is not None:
        out.append(Span(on[0], None, on[1]))
    return out


def on_off(changes: Iterable[tuple[float, Any]], until: float | None = None) -> list[Span]:
    """The spans in which a state was on."""
    return [Span(a, b) for a, b, _ in words(((t, bool(v)) for t, v in changes), until)]


def steps(changes: Iterable[tuple[float, float]], step: float, off: float | None = None, until: float | None = None) -> list[Span]:
    """
    A rising and falling value as spans of its level, rounded to `step`; none where that level is `off` (full stamina, no
    suppression). A level holds until the value is a whole step from it, so one trembling round a border is one span.
    """
    if not step > 0:
        raise ValueError("step must be above 0")
    level: float | None = None

    def held() -> Iterable[tuple[float, float | None]]:
        nonlocal level
        for t, v in changes:
            if v is None or not math.isfinite(v):
                level = None
                yield t, None
                continue
            if level is None or abs(v - level) >= step * (1 - 1e-6):
                level = round(round(v / step) * step, 6)
            yield t, None if off is not None and abs(level - off) < step / 2 else level

    # As one-element tuples: a level of 0 is a level, not "off".
    return [Span(s.start, s.end, s.value[0]) for s in words(((t, None if v is None else (v,)) for t, v in held()), until)]


def row(what: Influence, span: Span, level: float | None = None, column: str = "", by: str = "", by_slot: str = "") -> dict[str, Any]:
    """
    The `infl...` columns of one row; `column` names the table's own column that holds the changing strength, `by` who caused it
    and `by_slot` which player of the table that is.
    """
    out: dict[str, Any] = {"inflId": what.id, "inflName": what.name, "inflKind": what.kind, "inflEffect": what.effect,
                           "inflWhat": what.what, "inflFrom": span.start, "inflOn": what.on, "inflSource": what.source}
    for key, v in (("inflFactor", what.factor), ("inflAdd", what.add), ("inflTo", span.end), ("inflLevel", level),
                   ("inflUnit", what.unit), ("inflColumn", column), ("inflBy", by), ("inflBySlot", by_slot), ("inflSizeSource", what.size_source)):
        if v is not None and v != "":
            out[key] = v
    return out


def check(rows: Iterable[Mapping[str, Any]], not_recorded: Sequence[str]) -> dict[str, Any]:
    """
    `selfCheck.influences`: how many rows of each, and what the game has but this recording does not hold. The writer of the side
    file adds its name (`sidecar`), its rows (`count`) and their `format`.
    """
    counts: dict[str, int] = {}
    for r in rows:
        if r.get("event") == EVENT:
            counts[r["inflId"]] = counts.get(r["inflId"], 0) + 1
    return {"rows": dict(sorted(counts.items())), "notRecorded": [i for i in not_recorded if i not in counts]}


def side_table(rows: Sequence[Mapping[str, Any]], keys: Mapping[str, Any]) -> Any:
    """
    The side file's Arrow table: `keys` first, the main table's own columns that say when and whose a row is, by name with their
    Arrow types (`time`, the person's, `entity`, `team` ...), then `event` and the `infl...` columns. None without rows.
    """
    import pyarrow as pa

    if not rows:
        return None
    kinds = {"s": pa.string(), "i": pa.int32(), "f": pa.float64()}
    cols = {**keys, "event": pa.string(), **{c: kinds[k] for c, k in COLUMNS.items()}}
    t = pa.table({c: pa.array([r.get(c) for r in rows], k) for c, k in cols.items()})
    return t.replace_schema_metadata({FORMAT_KEY: FORMAT})
