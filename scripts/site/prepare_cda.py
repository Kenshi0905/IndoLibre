# SPDX-License-Identifier: AGPL-3.0-or-later
"""Restore the CDA runtime and matching editable city from verified release parts."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from functools import lru_cache
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
from tempfile import TemporaryDirectory
from zipfile import BadZipFile, ZipFile

from source import write_offer

ROOT = Path(__file__).resolve().parents[2]
RELEASE = ROOT / "releases/cda"
NAME = "IndoLibre-CDA.zip"
PUBLIC = {"cars", "tracks", "world"}
REQUIRED = {"index.html", "_next/static/drive.js", "_next/static/sim.js",
            "world/index.json", "world/NOTICE.txt", "world/CDLA-Permissive-2.0.txt",
            "world/cuttack/road_graph.json", "world/cuttack/world_manifest.json",
            "tracks/index.json", "cars/lc-gt3/model/lc-gt3.glb", "cars/liana/model/liana.glb"}


def assemble(work, spec):
    """Verify every part and the combined ZIP before opening any members."""
    archive = work / NAME
    if spec["file"] != NAME:
        raise ValueError("Unexpected release name")
    digest = hashlib.sha256()
    with archive.open("xb") as output:
        for i, part in enumerate(spec["parts"], 1):
            path = RELEASE / f"{NAME}.{i:03d}"
            if part["file"] != path.name or path.stat().st_size != part["bytes"]:
                raise ValueError(f"Incorrect release part or size for {path.name}")
            check = hashlib.sha256()
            with path.open("rb") as source:
                while buf := source.read(1024 * 1024):
                    output.write(buf)
                    digest.update(buf)
                    check.update(buf)
            if check.hexdigest() != part["sha256"]:
                raise ValueError(f"SHA-256 mismatch for {path.name}")
    if archive.stat().st_size != spec["bytes"] or digest.hexdigest() != spec["sha256"]:
        raise ValueError("Combined release does not match manifest.json")
    return archive


def members(archive, spec):
    entries = archive.infolist()
    names = {item.filename for item in entries}
    if (len(entries) != spec["files"] or len({n.casefold() for n in names}) != len(entries)
            or sum(item.file_size for item in entries) != spec["unpackedBytes"]
            or not REQUIRED.issubset(names)):
        raise ValueError("Unexpected, incomplete or duplicated runtime files")
    for item in entries:
        parts = item.filename.split("/")
        if (not all(re.fullmatch(r"[a-zA-Z0-9_-]+(?:[.][a-zA-Z0-9_-]+)*", p) for p in parts)
                or stat.S_ISLNK(item.external_attr >> 16)
                or parts[0] not in PUBLIC | {"_next", "surface", "sky", "index.html",
                                             "sw.js", "offline-manifest.json"}):
            raise ValueError(f"Unsafe release entry {item.filename}")
    plan = json.loads((ROOT / "src/lib/world/cda-plan.json").read_bytes())
    city = json.loads(archive.read("world/cuttack/world_manifest.json"))
    if not plan["revision"] == city["roadGraphSha256"] == spec["roadGraphSha256"]:
        raise ValueError("CDA plan and released city differ")
    return entries


@lru_cache(maxsize=None)
def safe_parent(path):
    if path == ROOT:
        return
    safe_parent(path.parent)
    if os.path.lexists(path) and (not path.is_dir() or path.resolve() != path):
        raise ValueError(f"Refusing linked or non-directory parent {path}")


def stage(data, relative, pending, verify):
    """Existing files are checked byte for byte. Never replace a different file."""
    dest = ROOT / relative
    safe_parent(dest.parent)
    if os.path.lexists(dest):
        if dest.is_symlink() or not dest.is_file() or dest.stat().st_size != len(data) or dest.read_bytes() != data:
            raise ValueError(f"File differs from the release. No replacement made: {dest}")
    elif verify:
        raise ValueError(f"Missing {dest}")
    else:
        path = pending / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("xb") as output:
            output.write(data)


def install(pending, dest):
    # Whole new trees can be moved at once. For a partially prepared copy,
    # merge only absent files using exclusive creation.
    if pending.is_dir():
        if not os.path.lexists(dest):
            pending.rename(dest)
        else:
            for child in pending.iterdir():
                install(child, dest / child.name)
    else:
        with pending.open("rb") as source, dest.open("xb") as out:
            shutil.copyfileobj(source, out)


def prepare(verify=False):
    spec = json.loads((RELEASE / "manifest.json").read_bytes())
    safe_parent.cache_clear()
    with TemporaryDirectory(prefix=".cache-cda-", dir=ROOT) as tmp:
        work = Path(tmp)
        archive = assemble(work, spec)
        print("Verified", len(spec["parts"]), "parts and ZIP SHA-256", spec["sha256"], flush=True)
        pending = work / "pending"
        with ZipFile(archive) as release:
            entries = members(release, spec)

            def restore(item):
                data = release.read(item)  # Decompress and check the member CRC.
                if len(data) != item.file_size:
                    raise ValueError(f"Short read for {item.filename}")
                if item.filename == "world/cuttack/road_graph.json":
                    if hashlib.sha256(data).hexdigest() != spec["roadGraphSha256"]:
                        raise ValueError("Released road database does not match the CDA plan")
                path = Path(item.filename)
                stage(data, Path("dist") / path, pending, verify)
                if path.parts[0] in PUBLIC:
                    stage(data, Path("public") / path, pending, verify)

            with ThreadPoolExecutor(max_workers=6) as pool:
                for i, _ in enumerate(pool.map(restore, entries), 1):
                    if i % 2000 == 0:
                        print(i, "of", len(entries), "files checked", flush=True)

        # Build a fresh source offer from the checkout, not from a previous
        # release. The release hashes cover the runtime, not local source edits.
        if not verify:
            offer = work / "source.zip"
            write_offer(offer)
            data = offer.read_bytes()
            for folder in ("public", "dist"):
                stage(data, Path(folder) / "source.zip", pending, False)
            if pending.exists():
                install(pending, ROOT)
        print("Checked" if verify else "Prepared", len(entries), "runtime files and public map assets")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--verify", action="store_true", help="Compare installed runtime files without changing them")
    try:
        prepare(parser.parse_args().verify)
    except (OSError, BadZipFile, ValueError, KeyError) as error:
        parser.error(str(error))
