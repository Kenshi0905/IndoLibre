"""Fetch the 1 arc-second AWS Terrain Tiles / Skadi height grid for both regions."""

import argparse
from array import array
import gzip
import hashlib
import json
from math import ceil, floor
from pathlib import Path
import sys
from urllib.request import Request, urlopen

if __package__:
    from .projection import BOUNDS
else:
    from projection import BOUNDS

TILE = "N20E085.hgt"
URL = "https://s3.amazonaws.com/elevation-tiles-prod/skadi/N20/" + TILE + ".gz"
SIDE = 3601
SIZE = SIDE * SIDE * 2
VOID = -32768


def fetch(path: Path, expected_sha256=None, bounds=BOUNDS["cuttack"]):
    request = Request(URL, headers={"User-Agent": "IndoLibre/1.0 (offline city compiler)"})
    with urlopen(request, timeout=180) as response, gzip.GzipFile(fileobj=response) as stream:
        data = stream.read(SIZE + 1)
    # Never replace a good local copy with a malformed or incomplete download.
    grid = Elevation.from_bytes(data)
    audit = grid.audit(bounds, expected_sha256)
    path.parent.mkdir(exist_ok=True, parents=True)
    path.write_bytes(data)
    return audit


def _weights(t):
    """Uniform cubic B-spline weights, four adjacent pixels, non-negative."""
    return ((1 - t)**3 / 6, (4 - 6*t*t + 3*t**3) / 6,
            (1 + 3*t + 3*t*t - 3*t**3) / 6, t**3 / 6)


class Elevation:
    """Sample a north-first big-endian 16-bit height grid in metres above sea level."""

    def __init__(self, path: Path):
        if path.stat().st_size != SIZE:
            raise ValueError(f"Expected an uncompressed {TILE} grid of {SIZE} bytes")
        self._load(path.read_bytes())

    @classmethod
    def from_bytes(cls, data):
        grid = cls.__new__(cls)
        grid._load(data)
        return grid

    def _load(self, data):
        if len(data) != SIZE:
            raise ValueError(f"Expected {SIZE} bytes of raw HGT, received {len(data)}")
        self.sha256 = hashlib.sha256(data).hexdigest()
        self.values = array("h")
        self.values.frombytes(data)
        if sys.byteorder == "little":
            self.values.byteswap()

    def audit(self, bounds=BOUNDS["cuttack"], expected_sha256=None):
        """Check every possible interpolation neighbourhood in the requested box.

        Support is smallest at an integer lattice point (3x3). Between two
        lattice lines the four positive weights cover both endpoint stencils.
        Include fractional box edges too, even for boxes smaller than a cell.
        """
        if expected_sha256 and expected_sha256.lower() != self.sha256:
            raise ValueError(f"DEM SHA-256 mismatch, received {self.sha256}")
        south, west, north, east = bounds
        if not (20 <= south <= north <= 21 and 85 <= west <= east <= 86):
            raise ValueError(f"Bounds {bounds} fall outside {TILE}")

        def axis(lo, hi):
            lo, hi = round(lo * (SIDE - 1), 8), round(hi * (SIDE - 1), 8)
            points = sorted({lo, *range(ceil(lo), floor(hi) + 1), hi})
            return [(p, max(0, floor(p)-1), min(SIDE, ceil(p)+2)) for p in points]

        cols, rows = axis(west-85, east-85), axis(21-north, 21-south)
        total_voids = empty = 0
        first = None
        lowest, highest = 32768, -32769
        for row in range(rows[0][1], rows[-1][2]):
            strip = self.values[row*SIDE + cols[0][1]:row*SIDE + cols[-1][2]]
            count = strip.count(VOID)
            total_voids += count
            if count:
                strip = [n for n in strip if n != VOID]
            if strip:
                lowest, highest = min(lowest, min(strip)), max(highest, max(strip))
        if total_voids:
            for z, top, bottom in rows:
                for x, left, right in cols:
                    if not any(self.values[r*SIDE+c] != VOID
                               for r in range(top, bottom) for c in range(left, right)):
                        empty += 1
                        if first is None:
                            first = (21-z/(SIDE-1), 85+x/(SIDE-1))
        if empty:
            raise ValueError(f"{empty} empty DEM neighbourhoods, first near {first}")
        return {"sha256": self.sha256, "bounds": bounds, "bytes": SIZE,
                "checkedNeighborhoods": len(rows) * len(cols), "emptyNeighborhoods": empty,
                "voidPixelsInSupport": total_voids, "minMeters": lowest, "maxMeters": highest}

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
    parser.add_argument("--verify", action="store_true", help="Audit --out locally without a download")
    parser.add_argument("--region", choices=BOUNDS, default="cuttack")
    args = parser.parse_args()
    box = BOUNDS[args.region]
    report = (Elevation(args.out).audit(box, args.sha256) if args.verify
              else fetch(args.out, args.sha256, box))
    print(f"{report['sha256']}  {args.out}")
    print(json.dumps(report, sort_keys=True))
