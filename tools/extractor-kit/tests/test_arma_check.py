"""The verdict on recorded Arma missions (check/arma.py), on made-up missions only."""

import gzip
import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

pytest.importorskip("pyarrow")
HERE = Path(__file__).resolve().parents[1] / "check"
if not (HERE / "arma.py").is_file():
    pytest.skip("the kit's own test", allow_module_level=True)
sys.path.insert(0, str(HERE))
import arma  # noqa: E402


def mission(n: int = 200, **more) -> dict:
    def unit(i: int, player: int) -> dict:
        return {"id": i, "type": "unit", "name": f"man{i}", "side": "WEST", "isPlayer": player, "startFrameNum": 0,
                "positions": [[[100 + 3 * f, 200 + 10 * i, 5], 90, 1, 0, f"man{i}", player] for f in range(n)]}

    return {"missionName": "Made up", "worldName": "nowhere", "captureDelay": 1, "endFrame": n,
            "entities": [unit(0, 1), unit(1, 1), unit(2, 0)],
            "events": [[50, "killed", 1, [0, "gun"], 30.0], [60, "killed", 2, ["null"], 0], [n, "endMission", ["WEST", "won"]]], **more}


def put(tmp_path, doc) -> Path:
    f = tmp_path / "m.json.gz"
    f.write_bytes(gzip.compress(json.dumps(doc).encode()))
    return f


def bad(v: dict) -> list[str]:
    return [c["id"] for c in v["checks"] if c["ok"] is False]


def test_a_whole_mission_is_good(tmp_path):
    v = arma.check(put(tmp_path, mission()))
    assert v["verdict"] == "good", v["reasons"]
    texts = {c["id"]: c["text"] for c in v["checks"]}
    assert texts["people"].startswith("2 of 2") and "WEST, won" in texts["end"]


def test_what_is_missing_is_said(tmp_path):
    assert bad(arma.check(put(tmp_path, mission(endFrame=2000)))) == ["duration"]
    doc = mission()
    doc["entities"].append("cut")
    assert bad(arma.check(put(tmp_path, doc))) == ["undecoded"]
    doc = mission()
    for p in doc["entities"][0]["positions"][::2]:
        p[0] = [40_000, 40_000, 0]
    assert bad(arma.check(put(tmp_path, doc))) == ["speed"]


def test_reforgers_own_recording(tmp_path):
    def lines(end: bool) -> str:
        out = [{"type": "header", "format": "heat3d-reforger", "version": 1, "captureDelay": 1.0},
               {"type": "entity", "id": 0, "kind": "unit", "name": "Player", "playerId": 1}]
        out += [{"type": "frame", "frame": f, "units": [[0, 100 + 3 * f, 15.0, 900, 0, 1, 0, 1]], "vehicles": []} for f in range(100)]
        return "\n".join(json.dumps(o) for o in out + ([{"type": "end", "frame": 100}] if end else []))

    f = tmp_path / "m.jsonl"
    f.write_text(lines(True), encoding="utf-8")
    assert arma.check(f)["verdict"] == "good"
    f.write_text(lines(False), encoding="utf-8")
    assert bad(arma.check(f)) == ["duration"]


def test_another_file_is_no_mission(tmp_path):
    f = tmp_path / "a.json"
    f.write_text("{}", encoding="utf-8")
    with pytest.raises(ValueError):
        arma.check(f)


@pytest.mark.parametrize("script", ["arma", "heat3d_check"])
def test_a_name_the_console_cannot_write_does_not_end_the_run(tmp_path, script):
    f = tmp_path / ("\u041c\u0438\u0441\u0441\u0438\u044f" + (".json" if script == "arma" else ".parquet"))
    f.write_text("{}", encoding="utf-8")
    r = subprocess.run([sys.executable, Path(arma.__file__).with_name(script + ".py"), f], capture_output=True, text=True,
                       env={**os.environ, "PYTHONIOENCODING": "cp1252", "PYTHONUTF8": "0"}, check=False)
    assert "Traceback" not in r.stderr
    assert r.stdout.startswith("incomplete")
