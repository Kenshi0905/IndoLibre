"""Reconcile the pinned PR #1 open layers with the measured Phase 2 graph.

The PR's OSM snapshot differs. Re-test every candidate against *this*
graph's obstacles. Never append its prefiltered list without a spatial join.
"""
import argparse
from collections import Counter
import gzip
import hashlib
import json
from pathlib import Path
import zlib

import numpy as np
import shapely as shp

if __package__:
    from .projection import ORIGIN, BOUNDS, unproject
    from .merge_buildings import _roads, _polygon
else:
    from projection import ORIGIN, BOUNDS, unproject
    from merge_buildings import _roads, _polygon

HERE = Path(__file__).parent
PIN = {
    'cuttack': ('3d02fd27e01a0e8c6d6a92d03484e8fca3d281cdf0a365eb4179e710c3507190',
                '371b44a6d6a501d9333557ee0ed54f5a4503e32c0ec5a834ccf4c11d12579aac'),
    'barabati': ('fcc159a20c371bf6d7fbd485375ef365d0e79df1d4be1365334bb7f4fc0cbf3c',
                 'c2bce8e1ce9dc6999281b5ecfab59d2a971ffd3336a67914dc07f72e3378b24a'),
}
BUILDINGS = 'https://sites.research.google/gr/open-buildings/'
LAND = 'https://esa-worldcover.org/en/data-access'
ODBL = 'https://opendatacommons.org/licenses/odbl/1-0/'
CCBY = 'https://creativecommons.org/licenses/by/4.0/'
CREDIT = ('Google Open Buildings v3 (ODbL 1.0) · © ESA WorldCover project 2021 / '
          'Contains modified Copernicus Sentinel data (2021), CC BY 4.0')


def choose(graph, candidates, roads):
    """Block even partial overlap with earlier providers. Keep prediction rings intact."""
    polys = np.array([_polygon(f) for f in candidates])
    reject = np.full(len(polys), '', dtype=object)
    def block(tree, distance, reason):
        i = np.flatnonzero(reject == '')
        hits, _ = tree.query(polys[i], predicate='dwithin', distance=distance)
        reject[i[hits]] = reason

    for kind, margin in [('building', .12), ('water', .5), ('park', .3)]:
        surfaces = [_polygon(f) for f in graph['features'] if f['kind'] == kind]
        block(shp.STRtree(shp.make_valid(surfaces)), margin, kind)
    block(roads, 1.65, 'road')
    paths = [shp.LineString([(x,z) for x,_,z in w['points']]).buffer(w['width']/2)
             for w in graph.get('nonDrivableWays', []) if len(w['points']) >= 2]
    block(shp.STRtree(paths), .2, 'path')
    block(shp.STRtree(shp.make_valid([_polygon(f) for f in graph.get('exclusionZones', [])
                                     if len(f['points']) >= 3])), .3, 'exclusion')
    index = shp.STRtree(polys)
    accepted = set()
    for i in sorted(np.flatnonzero(reject == ''), key=lambda k: (-candidates[k]['confidence'],candidates[k]['id'])):
        if accepted.intersection(index.query(polys[i], predicate='intersects')):
            reject[i] = 'sameProvider'
        else:
            accepted.add(i)
    return [candidates[i] for i in sorted(accepted)], dict(Counter(r for r in reject if r))


def estimate(f, area):
    # Only generic massing. A mapped height, storey count, building type or
    # special roof (including an open canopy) always takes precedence.
    if f.get('heightSource') not in ('type','areaEstimate') or f.get('buildingType') != 'yes':
        return
    seed = zlib.crc32(f['id'].encode())
    floors = (1 if area < 48 else 1 + int(seed % 100 < 56) if area < 98 else
              2 + int(seed % 100 < 26) if area < 210 else 2 + seed % 3 if area < 750 else 3)
    relief = max(p[1] for p in f['points']) - min(p[1] for p in f['points'])
    # The shop fascia needs 3.2 m even on a single-storey structure.
    f.update(height=round(max(3.45 + 3.12*(floors-1) + (seed//256 % 5)*.075, relief+3.3), 2),
             heightSource='areaEstimate')


# These are visual matches to *existing* source rings, keyed to the pinned
# snapshot. Street scenes are time-specific. Never amend the OSM name/tag or
# treat these estimates as surveyed business locations or storey counts.
# Values: presentation, two original ring indices, estimated total height.
FRONTS = {
    '489213774': ('showroom', 3, 0, 14.2),
    '772355224': ('bazaar', 0, 1, 12.6),
    'ms:123311030:83008': ('bank', 4, 3, 9.75),
    'ms:123311030:161870': ('communication', 2, 1, 9.25),
    'ms:123311030:151483': ('sector6', 0, 5, 10.3),
}


def street_studies(graph):
    for f in graph['features']:
        if f['kind'] != 'building' or f['id'] not in FRONTS:
            continue
        style, i, j, height = FRONTS[f['id']]
        a,b = (f['points'][k] for k in (i,j))
        f['streetStudy'] = dict(style=style, edge=[a[::2], b[::2]])
        if f.get('heightSource') in ('type','areaEstimate'):
            f.update(height=height,heightSource='streetEstimate')
    # Restrict the unstriped stretches to the two checked approaches.
    for edge in graph['edges']:
        point = graph['nodes'][edge['a']]
        if 'laneMarkings' not in edge and (
                (edge['way']=='77355403' and abs(point['z']+1128)<110) or
                (edge['way']=='462049948' and abs(point['z']+1587)<64)):
            edge.update(laneMarkings=False,markingSource='streetStudy')


def attach(graph, region):
    digest, osm = PIN[region]
    data = (HERE/f'{region}.layers.json.gz').read_bytes()
    if hashlib.sha256(data).hexdigest() != digest:
        raise ValueError('Satellite crop changed, review provenance before updating pins')
    layer = json.loads(gzip.decompress(data))
    hashes = graph['sha256']
    merge = graph['buildingMerge']
    if (graph['origin'] != ORIGIN or graph['bounds'] != list(BOUNDS[region]) or
            not (graph['bounds'][0] <= layer['bounds'][0] and graph['bounds'][1] <= layer['bounds'][1] and graph['bounds'][2] >= layer['bounds'][2] and graph['bounds'][3] >= layer['bounds'][3]) or graph['synthetic'] is not False or
            graph['estimatedElevation'] is not False or hashes['dem'] != layer['inputs']['dem'] or
            hashes['osm'] != osm or merge['provider'] != 'microsoft' or 'satellite' in hashes):
        raise ValueError('Expected a pinned OSM + HGT + Microsoft input graph')
    added, rejected = choose(graph, layer['buildings'], _roads(graph))
    for f in added:
        f.update(source='google', buildingType='yes', roofShape='flat')
    graph['features'].extend(added)
    buildings = [f for f in graph['features'] if f['kind']=='building']
    polygons = [_polygon(f) for f in buildings]
    for f, area in zip(buildings, shp.area(polygons)):
        estimate(f, area)
    street_studies(graph)
    centres = shp.get_coordinates(shp.centroid(polygons))
    tiles, counts = np.unique(np.floor(centres / 500).astype(int), axis=0, return_counts=True)
    info = dict(cropBounds=layer["bounds"], credit=CREDIT, sha256=digest, inputs=layer['inputs'], sources=layer['sources'],
                url=BUILDINGS, licenseUrl=ODBL, coverUrl=LAND, coverLicenseUrl=CCBY,
                candidates=len(layer['buildings']), added=len(added), rejected=rejected)
    merge.update(satellite=info, primaryFootprints=merge['externalFootprints'],
                 externalFootprints=merge['externalFootprints']+len(added), mergedFootprints=len(buildings),
                 centroidTiles=len(tiles), maxCentroids=int(counts.max()),
                 densestTile='tile_%d_%d'%tuple(tiles[int(counts.argmax())]))
    graph['landCover'] = layer['landCover']
    graph['sources'].extend([BUILDINGS, ODBL, LAND, CCBY])
    graph['attribution'] += ' · ' + CREDIT
    hashes['satellite'] = digest
    lines = (HERE/'cuttack.power.json').read_bytes()
    power = json.loads(lines)
    if graph['osmSource']['sha256'] != power['pbfSha256']:
        raise ValueError('Power-line crop belongs to a different regional PBF')
    hashes['power'] = hashlib.sha256(lines).hexdigest()
    south, west, north, east = graph['bounds']
    def inside(p):
        lat, lon, _ = unproject(*p)
        return south <= lat <= north and west <= lon <= east
    graph['powerLines'] = []
    for line in power['lines']:
        part = []
        for p in [*line['points'], None]:
            if p and inside(p):
                part.append(p)
            else:
                if len(part) > 1:
                    graph['powerLines'].append(dict(line,points=part))
                part = []
    return graph


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('--graph', type=Path, required=True)
    cli.add_argument('--out', type=Path, required=True)
    cli.add_argument('--region', choices=PIN, required=True)
    args = cli.parse_args()
    result = attach(json.loads(args.graph.read_bytes()), args.region)
    args.out.parent.mkdir(exist_ok=True, parents=True)
    args.out.write_bytes(json.dumps(result, separators=(',',':'), allow_nan=False).encode())
    print(result['buildingMerge']['satellite'], result['buildingMerge']['mergedFootprints'])
