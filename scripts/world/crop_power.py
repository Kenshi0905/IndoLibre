"""Recreate the small Cuttack power-line reference from the regional OSM snapshot."""
import argparse
import hashlib
import json
from pathlib import Path

if __package__:
    from .fetch_dem import Elevation
    from .projection import BOUNDS, project
else:
    from fetch_dem import Elevation
    from projection import BOUNDS, project


def crop(source, elevation):
    import osmium
    s, w, n, e = BOUNDS['cuttack']
    lines = []
    stream = osmium.FileProcessor(source, osmium.osm.NODE | osmium.osm.WAY).with_locations('sparse_mem_array')
    stream.with_filter(osmium.filter.EntityFilter(osmium.osm.WAY))
    stream.with_filter(osmium.filter.TagFilter(('power', 'line'), ('power', 'minor_line')))
    for way in stream:
        points = []
        key, tags = f'w{way.id}', {'power': way.tags['power']}
        for node in way.nodes:
            if node.location.valid() and s <= node.lat <= n and w <= node.lon <= e:
                point = project(node.lat, node.lon, elevation.sample(node.lat, node.lon))
                points.append([round(v, 3) for v in point])
            else:
                if len(points) > 1:
                    lines.append(dict(id=f'{key}:{len(lines)}', points=points, tags=tags))
                points = []
        if len(points) > 1:
            lines.append(dict(id=key, points=points, tags=tags))
    with source.open('rb') as f:
        checksum = hashlib.file_digest(f, 'sha256').hexdigest()
    return dict(pbfSha256=checksum, lines=lines)


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('--pbf', type=Path, required=True)
    cli.add_argument('--dem', type=Path, default=Path('data/N20E085.hgt'))
    cli.add_argument('--out', type=Path, required=True)
    args = cli.parse_args()
    result = crop(args.pbf, Elevation(args.dem))
    args.out.write_bytes(json.dumps(result, separators=(',', ':')).encode())
    print(len(result['lines']), 'power lines from', result['pbfSha256'])
