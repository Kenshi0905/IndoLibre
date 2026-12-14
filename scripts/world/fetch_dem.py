"""Fetch the 1 arc-second AWS Terrain Tiles / Skadi height grid for both regions."""

import argparse
from array import array
import gzip
import hashlib
from math import floor
from pathlib import Path
import sys
from urllib.request import Request, urlopen

TILE = "N20E085.hgt"
URL = "https://s3.amazonaws.com/elevation-tiles-prod/skadi/N20/" + TILE + ".gz"
SIDE = 3601
SIZE = SIDE * SIDE * 2
VOID = -32768


def fetch(path: Path, expected_sha256=None):
    request = Request(URL, headers={"User-Agent": "IndoLibre/1.0 (offline city compiler)"})
    with urlopen(request, timeout=180) as response, gzip.GzipFile(fileobj=response) as stream:
        data = stream.read(SIZE + 1)
    if len(data) != SIZE:
        raise ValueError(f"Expected {SIZE} bytes of raw HGT, received {len(data)}")
    digest = hashlib.sha256(data).hexdigest()
    if expected_sha256 and expected_sha256.lower() != digest:
        raise ValueError(f"DEM SHA-256 mismatch, received {digest}")
    path.parent.mkdir(exist_ok=True, parents=True)
    path.write_bytes(data)
    print(f"{digest}  {path}")


def _weights(t):
    """Uniform cubic B-spline weights, four adjacent pixels, non-negative."""
    return ((1 - t)**3 / 6, (4 - 6*t*t + 3*t**3) / 6,
            (1 + 3*t + 3*t*t - 3*t**3) / 6, t**3 / 6)


class Elevation:
    """Sample a north-first big-endian 16-bit height grid in metres above sea level."""

    def __init__(self, path: Path):
        if path.stat().st_size != SIZE:
            raise ValueError(f"Expected an uncompressed {TILE} grid of {SIZE} bytes")
        self.values = array("h")
        with path.open("rb") as stream:
            self.values.fromfile(stream, SIDE * SIDE)
        if sys.byteorder == "little":
            self.values.byteswap()

    def sample(self, lat, lon):
        if not (20 <= lat <= 21 and 85 <= lon <= 86):
            raise ValueError(f"{lat:.6f}, {lon:.6f} falls outside {TILE}")
        x, z = (lon - 85) * (SIDE - 1), (21 - lat) * (SIDE - 1)
        i, j = floor(x), floor(z)
        wx, wz = _weights(x - i), _weights(z - j)
        total = mass = 0.0
        for row, wrow in enumerate(wz, j - 1):
            base = min(SIDE - 1, max(0, row)) * SIDE
            for col, wcol in enumerate(wx, i - 1):
                value = self.values[base + min(SIDE - 1, max(0, col))]
                if value != VOID:
                    total += value * wrow * wcol
                    mass += wrow * wcol
        if not mass:
            raise ValueError(f"No valid DEM samples near {lat}, {lon}")
        return total / mass


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, default=Path("data") / TILE)
    parser.add_argument("--sha256", help="Require a previous uncompressed grid checksum")
    args = parser.parse_args()
    fetch(args.out, args.sha256)
