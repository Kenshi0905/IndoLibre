"""Produce a source offer without credentials, dependency directories or local geodata."""
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED
import os

ROOT = Path(__file__).resolve().parents[2]


def paths():
    for name in ("README.md", "CREDITS.md", "ADDITIONAL-TERMS.md", "LICENSE", "TRADEMARK.md",
                 "THIRD_PARTY_NOTICES.md", "package.json", "package-lock.json", "tsconfig.json", "next.config.ts",
                 ".gitignore", ".python-version", "pyproject.toml", "uv.lock", "postcss.config.mjs", "public/sw.js",
                 "Build-Cuttack.cmd", "Play-Cuttack.cmd"):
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


if __name__ == "__main__":
    destination = ROOT/"public"/"source.zip"
    with ZipFile(destination.with_suffix(".tmp"), "w", compression=ZIP_DEFLATED, compresslevel=7) as z:
        for path in paths():
            z.write(path, path.relative_to(ROOT).as_posix())
    os.replace(destination.with_suffix(".tmp"), destination)
    print("Source offer", destination.stat().st_size, "bytes")
