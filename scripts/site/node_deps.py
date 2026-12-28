"""Use Node's package search path, including the parent of an SSD build."""
from functools import lru_cache
from pathlib import Path
import shutil
import subprocess


@lru_cache
def has_package(name):
    node = shutil.which('node')
    if not node:
        return False
    return subprocess.run(
        [node, '-e', 'require.resolve(process.argv[1])', name],
        cwd=Path(__file__).resolve().parents[2], stderr=subprocess.DEVNULL,
    ).returncode == 0
