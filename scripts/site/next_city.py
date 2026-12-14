"""Export the IndoLibre garage and driving worker without the optional /play UI.

The city client stages its export separately so either build can publish to
out/. Both use the same TypeScript sources, generated maps and source offer.
This build checks dependencies of the page and of its worker entry point.
"""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

from source import ROOT


def main():
    stage = ROOT / ".cache-next-city"
    app = stage / "app"
    app.mkdir(parents=True, exist_ok=True)
    templates = ROOT / "scripts/site/city"
    shutil.copyfile(templates / "layout.tsx", app / "layout.tsx")
    shutil.copyfile(templates / "next.config.mjs", stage / "next.config.mjs")
    (app / "page.tsx").write_text("export { default } from '../../src/app/page';\n", encoding="utf-8")
    (stage / "tsconfig.json").write_text(json.dumps({
        "extends": "../tsconfig.json",
        "include": ["next-env.d.ts", "app/**/*.tsx", ".next/types/**/*.ts",
                    "../src/lib/world/drive-worker.ts"],
    }, indent=2) + "\n", encoding="utf-8")
    manifest = ROOT / "scripts/site/build-offline-manifest.mjs"
    env = dict(os.environ, NEXT_PUBLIC_CITY_ONLY="1", NEXT_PUBLIC_PORTABLE="0")

    def run(*args, cwd=ROOT):
        subprocess.run(args, cwd=cwd, env=env, check=True)

    run(sys.executable, "scripts/site/source.py")
    run("node", ROOT / "node_modules/next/dist/bin/next", "build", "--webpack", cwd=stage)
    output = stage / "out"
    run("node", "scripts/site/release-assets.mjs", output)
    run("node", manifest, output)
    # Publish only after the page, worker, maps and shell have all succeeded.
    # Discard no user files if a directory already happens to be named out.
    destination = ROOT / "out"
    if destination.exists():
        if (destination.is_symlink() or destination.resolve() != destination or
                not (destination / "_next/static").is_dir() or
                not (destination / "offline-manifest.json").is_file()):
            raise SystemExit(f"Preserving unrecognized directory {destination}. Build is in {output}.")
        previous = Path(tempfile.mkdtemp(prefix="previous-", dir=stage))
        backup = previous / "out"
        destination.rename(backup)
        try:
            output.rename(destination)
        except OSError:
            backup.rename(destination)
            raise
        print("Previous export preserved at", backup)
    else:
        output.rename(destination)
    print("City-only Next.js export:", destination)


if __name__ == "__main__":
    main()
