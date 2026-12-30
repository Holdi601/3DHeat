"""
Copy the completeness check (heat3d_check.py) into the converters that carry it, or see whether they are the same. The
near-miss reckoning (heat3d_pass.py) goes along where a converter has a copy already; `--pass` puts the first one there.

    python tools/extractor-kit/check/sync_check.py [--check] [--pass] <package folder> ...    e.g. .../heat3d_ext_wows
"""

import sys
from pathlib import Path

HOME = Path(__file__).resolve().parent / "heat3d_check.py"
PASS = HOME.with_name("heat3d_pass.py")


def main(argv: list[str]) -> int:
    only_look = "--check" in argv
    off = 0
    for package in (Path(a) for a in argv if a not in ("--check", "--pass")):
        if not (package / "__init__.py").is_file():
            print(f"no package: {package}")
            return 2
        for home in (HOME, PASS):
            theirs = package / home.name
            if home is PASS and not theirs.is_file() and "--pass" not in argv:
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
