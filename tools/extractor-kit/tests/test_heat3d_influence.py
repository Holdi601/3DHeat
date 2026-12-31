import math
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "check"))

import heat3d_influence as infl  # noqa: E402

BIPOD = infl.Influence("deployed", "Bipod deployed", "stance", infl.HELPS, "aimTime", size_source="developer")


def test_a_state_is_a_span_from_on_to_off():
    assert infl.on_off([(1, False), (2, True), (3, True), (5, False), (8, True)]) == [(2, 5, None), (8, None, None)]


def test_a_state_still_on_at_a_death_has_no_end():
    changes = [(2, True), (9, False)]
    assert infl.on_off(changes, until=6) == [(2, None, None)]
    assert infl.on_off(changes, until=1) == []


def test_one_of_several_words():
    assert infl.words([(0, ""), (1, "gas"), (4, "flash"), (6, None)]) == [(1, 4, "gas"), (4, 6, "flash")]


def test_two_changes_at_one_moment_make_no_empty_span():
    assert infl.words([(1, "left"), (1, "right"), (2, "")]) == [(1, 2, "right")]


def test_a_changing_value_is_steps_and_none_where_it_is_off():
    fall = [(t, 1 - t / 100) for t in range(0, 31)]
    got = infl.steps(fall, 0.1, off=1.0)
    assert [(s.start, s.value) for s in got] == [(10, 0.9), (20, 0.8), (30, 0.7)]
    assert got[0].end == 20 and got[-1].end is None


def test_a_value_trembling_round_a_border_is_one_step():
    got = infl.steps([(t, 0.55 + (0.01 if t % 2 else -0.01)) for t in range(50)], 0.1, off=1.0)
    assert len(got) == 1


def test_a_level_of_nothing_is_a_level():
    assert [s.value for s in infl.steps([(0, 0.0)], 0.1, off=1.0)] == [0.0]


def test_a_gap_in_the_values_is_a_gap():
    assert infl.steps([(0, 0.5), (1, math.nan), (2, 0.5)], 0.1) == [(0, 1, 0.5), (2, None, 0.5)]


def test_the_columns_of_a_row():
    r = infl.row(BIPOD, infl.Span(2.0, None))
    assert set(r) <= set(infl.COLUMNS)
    assert (r["inflId"], r["inflEffect"], r["inflFrom"], r["inflSource"], r["inflOn"]) == ("deployed", 1, 2.0, "recorded", "own")
    assert infl.row(BIPOD, infl.Span(2.0, 3.0), by="other", by_slot="4")["inflBySlot"] == "4"
    assert "inflBy" not in r and "inflTo" not in r and "inflFactor" not in r and "inflLevel" not in r


def test_what_is_there_is_not_said_to_be_missing():
    rows = [{"event": "influence", "inflId": "stamina"}, {"event": "influence", "inflId": "stamina"}, {"event": "position"}]
    assert infl.check(rows, ["stamina", "suppressed"]) == {"rows": {"stamina": 2}, "notRecorded": ["suppressed"]}


def test_the_side_file_has_the_tables_own_keys_and_the_formats_version():
    pa = pytest.importorskip("pyarrow")
    keys = {"time": pa.float64(), "player": pa.string(), "team": pa.int16()}
    rows = [{"time": 2.0, "player": "a", "team": 1, "x": 5.0, "event": infl.EVENT, **infl.row(BIPOD, infl.Span(2.0, None))}]
    t = infl.side_table(rows, keys)
    assert t.column_names == ["time", "player", "team", "event", *infl.COLUMNS] and t.schema.field("team").type == pa.int16()
    assert t.schema.metadata[b"heat3d.influences.version"] == b"4"
    r = t.to_pylist()[0]
    assert (r["event"], r["player"], r["inflId"], r["inflTo"], r["inflFactor"]) == ("influence", "a", "deployed", None, None)
    assert infl.side_table([], keys) is None
