"""
Is a recording of a whole Arma mission complete? The same check as after a conversion (heat3d_check.py), for the two
kinds of recording the viewer reads as they are: OCAP's of Arma 3 (`.json`, `.json.gz`; also what 3DHeat's Arma 3
recorder writes) and those of 3DHeat's Arma Reforger recorder (`.jsonl`). It reads and changes nothing.

    python tools/extractor-kit/check/arma.py [--json] <file or folder> ...

People are the players, not the soldiers the game plays itself. A mission has no winner of its own: what its end says is
quoted. What the recording holds that the viewer has no meaning for is counted as kept (it is in the viewer's rows as
text), what cannot be read at all as lost.
"""

from __future__ import annotations

import gzip
import json
import sys
from pathlib import Path
from typing import Any, Iterator

import heat3d_check as hc

#: Metres and seconds. A player may sit in a jet; the largest maps are some 80 km across.
RULES = hc.Rules("Arma", 90_000, 700, 5, ground=("x", "y"), up="z", track=("entity",), winner=False)
KNOWN = {"killed", "hit", "connected", "disconnected", "captured", "endMission", "generalEvent", "respawnTickets",
         "getin", "getout", "counterEvent", "counterInit", "capturedFlag", "contested", "terminalHackStarted",
         "terminalHackCanceled", "terminalHacked", "fired"}
END = ".json", ".json.gz", ".jsonl"


def _text(path: Path) -> str:
    data = path.read_bytes()
    return (gzip.decompress(data) if data[:2] == b"\x1f\x8b" else data).decode("utf-8", "replace")


def ocap(doc: dict[str, Any]) -> dict[str, Any]:
    """An OCAP mission as plain rows: every player's position a frame, the kills, what was not understood."""
    step = float(doc.get("captureDelay") or 1)
    names: dict[Any, str] = {}
    players: dict[str, int] = {}
    rows: list[tuple] = []
    lost = 0
    upright = "reforger" in str(doc.get("extensionBuild") or "").lower()  # its second number is the height
    for e in doc.get("entities") or []:
        if not isinstance(e, dict) or "id" not in e:
            lost += 1
            continue
        names[e["id"]] = f"{e.get('name') or e.get('class') or 'unit'} #{e['id']}"
        if e.get("type") != "unit" or not e.get("isPlayer"):
            continue
        who, last, start = names[e["id"]], None, int(e.get("startFrameNum") or 0)
        players.setdefault(who, 0)
        for i, p in enumerate(e.get("positions") or []):
            p = p or last
            if not p or not isinstance(p[0], list) or len(p[0]) < 2:
                lost += 1
                continue
            last = p
            players[who] += 1
            x, y, z = map(float, (p[0] + [0.0])[:3])
            rows.append(((start + i) * step, "position", who, "", x, *((z, y) if upright else (y, z)), str(e["id"])))
    ends = ""
    kinds: dict[str, int] = {}
    for ev in doc.get("events") or []:
        if not isinstance(ev, list) or len(ev) < 2:
            lost += 1
            continue
        kinds[str(ev[1])] = kinds.get(str(ev[1]), 0) + 1
        if ev[1] == "killed" and len(ev) > 3:
            by = ev[3][0] if isinstance(ev[3], list) and ev[3] else None
            killer, victim = names.get(by, ""), names.get(ev[2], str(ev[2]))
            rows.append((ev[0] * step, "kill" if killer and killer != victim else "death", killer or victim, victim if killer else "",
                         0.0, 0.0, 0.0, ""))
        elif ev[1] == "endMission" and len(ev) > 2:
            ends = ", ".join(str(x) for x in (ev[2] if isinstance(ev[2], list) else [ev[2]]) if x)
    return {"rows": rows, "players": players, "kinds": kinds, "entities": len(names), "lost": lost, "ends": ends,
            "seconds": float(doc.get("endFrame") or 0) * step, "cut": ""}


def reforger(lines: Iterator[str]) -> dict[str, Any]:
    """A Reforger recording's lines in OCAP's shape (`x` east, `z` north, `y` up in the file)."""
    step, end, lost = 1.0, None, 0
    entities: dict[Any, dict] = {}
    events: list[Any] = []
    top = 0
    for line in lines:
        if not line.strip():
            continue
        try:
            o = json.loads(line)
        except ValueError:
            lost += 1
            continue
        kind = o.get("type") or o.get("t")
        if kind == "header":
            step = float(o.get("captureDelay") or 1)
        elif kind == "entity":
            entities[o.get("id")] = {**o, "type": "vehicle" if o.get("kind") == "vehicle" else "unit", "positions": [],
                                     "startFrameNum": None, "isPlayer": o.get("isPlayer") or 0}
        elif kind == "frame":
            f = int(o.get("frame") or o.get("f") or 0)
            top = max(top, f)
            for u in o.get("units") or []:
                e = entities.get(u[0])
                if e is None or len(u) < 6:
                    lost += 1
                    continue
                if e["startFrameNum"] is None:
                    e["startFrameNum"] = f
                e["positions"] += [None] * (f - e["startFrameNum"] - len(e["positions"])) + [[[u[1], u[3], u[2]], u[4], u[5]]]
                if len(u) > 7 and u[7]:
                    e["isPlayer"] = 1
        elif kind == "event":
            events.append(o.get("event") or o.get("e"))
        elif kind == "end":
            end = o
        else:
            lost += 1
    got = ocap({"captureDelay": step, "endFrame": top, "entities": list(entities.values()), "events": events})
    return {**got, "lost": got["lost"] + lost, "cut": "" if end else "the recording has no last line"}


def check(path: str | Path) -> dict[str, Any]:
    """The verdict on one recording, as `heat3d_check.check` gives it. ValueError when the file is no such recording."""
    import pyarrow as pa

    path = Path(path)
    text = _text(path)
    if path.name.endswith(".jsonl"):
        if "heat3d-reforger" not in text[:400]:
            raise ValueError("no Arma recording")
        got = reforger(iter(text.splitlines()))
    else:
        doc = json.loads(text)
        if not isinstance(doc, dict) or "entities" not in doc or "worldName" not in doc:
            raise ValueError("no Arma recording")
        got = ocap(doc)
    cols = list(zip(*got["rows"])) or [()] * 8
    table = pa.table({n: pa.array(c, pa.float64() if n in ("time", "x", "y", "z") else pa.string())
                      for n, c in zip(("time", "event", "player", "other", "x", "y", "z", "entity"), cols)})
    unknown = {k: n for k, n in got["kinds"].items() if k not in KNOWN}
    facts = hc.Facts(people=[p for p in got["players"]], bench=[p for p, n in got["players"].items() if not n],
                     seconds=got["seconds"], cut=got["cut"], seen=got["entities"] + sum(got["kinds"].values()),
                     raw=sum(unknown.values()), lost=got["lost"])
    verdict = hc.check(table, None, "arma", facts, RULES)
    if got["ends"]:
        verdict["checks"].append({"id": "end", "ok": True, "text": f"The mission's end says: {got['ends']}."})
    return verdict


def main(argv: list[str]) -> int:
    if hasattr(sys.stdout, "reconfigure"):  # a file name the console has no letters for must not end the run
        sys.stdout.reconfigure(errors="backslashreplace")
    bad = 0
    for a in (Path(a) for a in argv if a != "--json"):
        for f in sorted(x for x in a.rglob("*") if x.name.endswith(END)) if a.is_dir() else [a]:
            try:
                v = check(f)
            except Exception as e:  # noqa: BLE001
                v = {"verdict": "incomplete", "reasons": [f"cannot be read: {type(e).__name__}: {e}"], "unknown": []}
            bad += v["verdict"] != "good"
            print(json.dumps({"file": str(f), **v}) if "--json" in argv else
                  f"{v['verdict']:10s} {f.name}" + "".join(f"\n           - {r}" for r in v["reasons"]))
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
