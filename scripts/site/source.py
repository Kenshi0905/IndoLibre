"""Produce a source offer without credentials, dependency directories or local geodata."""
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED
import os

ROOT = Path(__file__).resolve().parents[2]


def paths():
    for name in ("README.md", "CREDITS.md", "ADDITIONAL-TERMS.md", "LICENSE", "TRADEMARK.md",
                 "THIRD_PARTY_NOTICES.md", "package.json", "package-lock.json", "tsconfig.json", "next.config.ts",
                 ".gitignore", ".python-version", "pyproject.toml", "uv.lock", "postcss.config.mjs", "public/sw.js",
                 "Build-Cuttack.cmd", "Play-Cuttack.cmd", "HANDOFF.md", ".agents/skills/indolibre-cda/SKILL.md"):
        if (ROOT/name).is_file():
            yield ROOT/name
    for directory in ("src", "scripts", "docs", "tests"):
        for path in sorted((ROOT/directory).rglob("*")):
            if (path.is_file() and not path.is_symlink() and "__pycache__" not in path.parts
                    and "node_modules" not in path.parts and not path.name.startswith(".env")
                    and path.suffix not in {".pyc",".log",".tsbuildinfo"}):
                yield path
    # Needed when building the optional Next client.
    for folder in ("basis", "fonts", "branding", "sky", "surface/cuttack"):
        for path in sorted((ROOT/"public"/folder).rglob("*")):
            if path.is_file() and not path.is_symlink():
                yield path
    # The optional browser overlays and their Blender/geometry generators
    # live outside src. Include build inputs but never generated caches,
    # captures, linked .blend libraries or compressed release parts.
    for name in ("tonpe-km", "cda-blender"):
        project = ROOT/name
        for folder in (project, project/"src", project/"qa", project/"assets", project/"data"):
            for path in sorted(folder.glob("*")):
                allowed = {".ts", ".mjs", ".py", ".cmd", ".ps1", ".md"}
                if folder == project/"data":
                    if name != "cda-blender" or path.name not in {
                            "places.json", "sign-cells.json", "PLACES.md", "CDLA-Permissive-2.0.txt",
                            "highways.json.gz", "N20E085.hgt.gz"}:
                        continue
                    allowed.update({".txt", ".gz"})
                if folder == project/"qa" and path.name in {
                        "references.json", "tour.html", "directory.html", "places.json", "roads.json"}:
                    allowed.add(path.suffix)
                if folder != project/"qa":
                    allowed.add(".json")
                if (path.is_file() and not path.is_symlink() and not path.name.startswith(".")
                        and path.suffix in allowed):
                    yield path


def write_offer(destination):
    with ZipFile(destination, "w", compression=ZIP_DEFLATED, compresslevel=7) as z:
        for path in paths():
            z.write(path, path.relative_to(ROOT).as_posix())


if __name__ == "__main__":
    destination = ROOT/"public"/"source.zip"
    write_offer(destination.with_suffix(".tmp"))
    os.replace(destination.with_suffix(".tmp"), destination)
    print("Source offer", destination.stat().st_size, "bytes")
