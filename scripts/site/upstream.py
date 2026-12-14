"""Complete the vendored engine with the optional upstream Next.js race client.
Only adds missing files from a specific commit. Never checks out over the working tree.
"""
import argparse
import subprocess
from pathlib import Path
from shutil import copyfileobj
from tempfile import TemporaryDirectory
from zipfile import ZipFile

PIN = "0bdfa57556955762ab7c17e377fd7f44c5199a3a"
URL = "https://github.com/librecorsa/librecorsa.git"
ROOT = Path(__file__).resolve().parents[2]


def include(name):
    # Avoid upstream CI, account deployment tools and unrelated promotional pages.
    if name.startswith("src/app/"):
        return name.startswith(("src/app/fonts/", "src/app/play/")) or name.endswith(".css")
    return (name.startswith(("src/", "scripts/", "public/"))
            or name in {"postcss.config.mjs", "next-env.d.ts", "tailwind.config.ts", "next.config.ts",
                        "LICENSE", "ADDITIONAL-TERMS.md", "TRADEMARK.md", "CREDITS.md", "THIRD_PARTY_NOTICES.md"})


def install(archive, root):
    with ZipFile(archive) as z:
        if z.comment.decode("ascii") != PIN:
            raise ValueError("Expected a git archive of commit " + PIN)
        count = 0
        for member in z.infolist():
            if member.is_dir():
                continue
            name = member.filename.removeprefix("librecorsa-" + PIN + "/")
            if not include(name):
                continue
            dest = (root / name).resolve()
            if not dest.is_relative_to(root) or dest.is_symlink():
                raise ValueError("Unsafe archive member")
            if dest.exists():
                continue
            dest.parent.mkdir(parents=True, exist_ok=True)
            with z.open(member) as src, dest.open("xb") as target:
                copyfileobj(src, target)
            count += 1
        print("Added", count, "files from", PIN)


def main():
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("--zip", type=Path, help="Pinned GitHub archive, if already downloaded")
    options = args.parse_args()
    marker = ROOT / ".upstream" / PIN
    if marker.is_file() and (ROOT / "src/app/play/page.tsx").is_file():
        return
    if options.zip:
        install(options.zip, ROOT)
    else:
        with TemporaryDirectory() as folder:
            def git(*cmd):
                subprocess.run(["git", "-C", folder, *cmd], check=True)
            git("init", "-q")
            git("fetch", "--depth=1", "--no-tags", URL, PIN)
            archive = Path(folder)/"snapshot.zip"
            git("archive", "--format=zip", "-o", str(archive), PIN)
            install(archive, ROOT)
    if not (ROOT / "src/app/play/page.tsx").is_file():
        raise RuntimeError("No race client in the archive")
    marker.parent.mkdir(exist_ok=True)
    marker.write_text(PIN)


if __name__ == "__main__":
    main()
