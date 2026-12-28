"""Small runtime road index. The authoritative attributed graph stays alongside it."""
import hashlib
import math
from pathlib import Path
import struct


def write_navigation(graph, out):
    """ILN1 little-endian: XYZ float32 nodes, (from, to, signed width) edges.

    Only traffic and the minimap consume this data. Keep every resampled node
    and directed link, without sending terrain or building polygons to the UI.
    Node references are local to this index. A negative width means one-way.
    """
    nodes, edges = graph['nodes'], graph['edges']
    if not nodes or not edges:
        raise ValueError("Empty navigation graph")
    lookup = {key: i for i, key in enumerate(nodes)}
    data = bytearray(struct.pack('<4sII', b'ILN1', len(nodes), len(edges)))
    for n in nodes.values():
        point = (n['x'], n['y'], n['z'])
        if not all(math.isfinite(v) for v in point):
            raise ValueError("Invalid navigation coordinate")
        data.extend(struct.pack('<fff', *point))
    for e in edges:
        width = e['width']
        if not math.isfinite(width) or width <= 0:
            raise ValueError("Invalid navigation road width")
        data.extend(struct.pack('<IIf', lookup[e['a']], lookup[e['b']], -width if e['oneway'] else width))
    target = Path(out) / 'navigation.bin'
    target.write_bytes(data)
    return dict(file=target.name, bytes=len(data), nodes=len(nodes), edges=len(edges),
                sha256=hashlib.sha256(data).hexdigest())
