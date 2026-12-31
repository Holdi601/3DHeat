"""
Copy the completeness check (heat3d_check.py) into the converters that carry it, or see whether they are the same. The
near-miss reckoning (heat3d_pass.py; for the sim recorders heat3d_simnear.py with it) goes along where a converter has a copy
already, and so do the `influence` rows' helpers (heat3d_influence.py); `--pass` (`--sim`: both) or `--influence` puts the first
one there.

    python tools/extractor-kit/check/sync_check.py [--check] [--pass | --sim] [--influence] <package folder> ...    e.g. .../heat3d_ext_wows
"""

import sys
from pathlib import Path

HOME = Path(__file__).resolve().parent / "heat3d_check.py"
PASS = HOME.with_name("heat3d_pass.py")
SIM = HOME.with_name("heat3d_simnear.py")
INFLUENCE = HOME.with_name("heat3d_influence.py")


def main(argv: list[str]) -> int:
    only_look = "--check" in argv
    first = {PASS: "--pass" in argv or "--sim" in argv, SIM: "--sim" in argv, INFLUENCE: "--influence" in argv}
    off = 0
    for package in (Path(a) for a in argv if not a.startswith("--")):
        if not (package / "__init__.py").is_file():
            print(f"no package: {package}")
            return 2
        for home in (HOME, PASS, SIM, INFLUENCE):
            theirs = package / home.name
            if home is not HOME and not theirs.is_file() and not first[home]:
                continue
            mine = home.read_bytes().replace(b"\r\n", b"\n")
            if theirs.is_file() and theirs.read_bytes().replace(b"\r\n", b"\n") == mine:
                continue
            off += 1
            print(f"{'differs' if only_look else 'written'}: {theirs}")
            if not only_look:
                theirs.write_bytes(mine)
    return 1 if only_look and off else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
