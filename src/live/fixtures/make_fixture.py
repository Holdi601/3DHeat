"""
The live parity fixture: synthetic rows written by the Watcher's own `write_table`.

    PYTHONPATH=<3DHeat-Watcher checkout> python src/live/fixtures/make_fixture.py

Writes events.jsonl.gz (the rows, gzipped, as the live stream carries them) and heat.parquet (the table the Watcher
writes from them) beside this file. `live.test.ts` loads the table both ways and compares.
"""

import json
import math
import random
import gzip
import shutil
import tempfile
from pathlib import Path

from heat3d_watch.session import Axes, Session

here = Path(__file__).resolve().parent
rng = random.Random(7)
root = Path(tempfile.mkdtemp())
s = Session.open(root, "Fixture Game", "fixture", axes=Axes(up="y", flip_z=True), geo={"lat0": 42.0, "lon0": 41.5})
units = [("me", "1"), ("Red 1", "2"), ("Red 2", "2"), ("Blue 3", "1"), ("tank #7", None)]
for step in range(240):
    t = step * 0.25
    for i, (name, team) in enumerate(units):
        if name == "tank #7" and step < 40:
            continue
        a = t * 0.1 + i
        extra = {"speed": round(50 + 20 * math.sin(a), 3), "kind": "air" if i < 4 else "ground"}
        if i == 1:
            extra["alt_band"] = "low" if step % 3 else 2  # a column that turns to text
        if i == 2 and step % 5 == 0:
            extra["flag"] = True  # a boolean column: text, as the Watcher writes it
        if i == 3:
            extra["vehicle"] = "F-16C"
        s.event("position", t=t, ms=1797000000000 + int(t * 1000), x=1000 * math.cos(a) + i * 10,
                y=500 + 10 * i + rng.random(), z=1000 * math.sin(a), player=name, team=team, **extra)
    if step % 37 == 0:
        s.event("kill_feed", t=t, text=f"Red 1 shot down Blue {step}")
    if step == 120:
        s.event("death", t=t, x=1.0, y=2.0, z=3.0, player="Red 2", team="2", weapon="AIM-9")
s.close()
with open(s.folder / "events.jsonl", "rb") as f, gzip.GzipFile(here / "events.jsonl.gz", "wb", mtime=0) as g:
    shutil.copyfileobj(f, g)
shutil.copy(s.folder / "heat.parquet", here / "heat.parquet")
print(sum(1 for _ in gzip.open(here / "events.jsonl.gz", "rt", encoding="utf-8")), "rows")
