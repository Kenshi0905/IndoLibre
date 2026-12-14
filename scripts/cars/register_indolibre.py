"""Idempotently register only the two local car slots in a LibreCorsa checkout."""
import argparse
import re
from pathlib import Path


def replace_once(source, old, new):
    if source.count(new) == 1:
        return source
    if source.count(old) != 1:
        raise ValueError(f"Upstream has changed. Expected one occurrence of {old!r}")
    return source.replace(old, new, 1)


def register(repo):
    lib = Path(repo)/"src/lib"
    hosted, names, registry = (lib/p for p in ("hosted-content.ts", "cars/car-names.ts", "cars/car-registry.ts"))
    source = hosted.read_text(encoding="utf-8")
    match = re.search(r"REPO_CAR_IDS[^=]*=\s*new Set\(\[([^\]]*)\]\)", source)
    if not match:
        raise ValueError("Cannot locate the REPO_CAR_IDS literal in hosted-content.ts")
    items = match[1].strip().rstrip(",")
    for car in ("liana", "lc-gt3"):
        if not re.search(rf"""['"]{car}['"]""", items):
            items += (", " if items else "") + f'"{car}"'
    source = source[:match.start(1)] + items + source[match.end(1):]
    source = source.replace("The cars in the repository: none, every one is hosted",
                            "IndoLibre's locally generated car slots")
    meta = replace_once(names.read_text(encoding="utf-8"),
                        'title: "LC-GT3", preview: true }', 'title: "LC-GT3" }')
    reg = registry.read_text(encoding="utf-8")
    # The painter needs material names and UVs specific to the hosted bodies.
    # Only expose the procedurally generated models' own paint.
    for skins in ("LIANA_SKINS", "LC_GT3_SKINS"):
        reg = replace_once(reg, f"skins: {skins},", f"skins: {skins}.slice(0, 1),")
    reg = replace_once(reg, "The 3D model isn't his: it comes from a 2015 conversion that doesn't name its author.",
                       "IndoLibre supplies a separate procedural placeholder body and engine bank (CC0).")
    reg = replace_once(reg, 'title: "LC-GT3",\n      author: "LibreCorsa",',
                       'title: "LC-GT3",\n      author: "LibreCorsa",\n'
                       '      note: "LibreCorsa physics. Procedural body and engine tones by IndoLibre (CC0).",')
    reg = reg.replace('    // Until its body, sound and liveries are in: preview flag lives in CAR_META_BY_ID '
                      '(reached only by ?car=lc-gt3)\n', '')
    for path, value in ((hosted, source), (names, meta), (registry, reg)):
        if value != path.read_text(encoding="utf-8"):
            path.write_text(value, encoding="utf-8", newline="\n")


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("repo", type=Path, nargs="?", default=Path.cwd())
    register(cli.parse_args().repo)
