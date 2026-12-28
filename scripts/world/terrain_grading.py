"""Constrain a regular DEM mesh to the road ribbon, without flattening blocks."""
import math
from functools import lru_cache


def grade_roads(roads, grid, dem, step):
    """Lower the terrain as little as needed to clear the actual road surface.

    A linear difference on two intersecting triangles reaches its maximum
    at a vertex of the intersection. Test road corners, intersections with
    grid edges (including the common northwest/southeast diagonal) and any
    grid vertices inside the road triangle. A later cut can only lower the
    terrain, so it cannot undo a previously satisfied constraint.
    """
    if not grid:
        return {}
    cuts = {}

    @lru_cache(maxsize=None)
    def original(key):
        return dem(grid, *key)

    def constrain(x, y, z):
        i, j = math.floor(x/step)*step, math.floor(z/step)*step
        u, v = (x-i)/step, (z-j)/step
        a, b = (i,j), (i+step,j+step)
        c = (i+step,j) if u > v else (i,j+step)
        wa, wb, wc = 1-max(u,v), min(u,v), abs(u-v)
        ha, hb, hc = cuts.get(a, original(a)), cuts.get(b, original(b)), cuts.get(c, original(c))
        excess = wa*ha + wb*hb + wc*hc - y
        if excess > 0:
            # Minimum squared displacement of the three supporting vertices.
            scale = excess/(wa*wa+wb*wb+wc*wc)
            cuts[a], cuts[b], cuts[c] = ha-scale*wa, hb-scale*wb, hc-scale*wc

    def edge(a,b):
        x,y,z = a
        dx, dy, dz = b[0]-x, b[1]-y, b[2]-z
        for lo, delta in ((x,dx),(z,dz),(x-z,dx-dz)):
            hi = lo+delta
            for k in range(math.floor(min(lo,hi)/step)+1, math.ceil(max(lo,hi)/step)):
                t = (k*step-lo)/delta
                constrain(x+t*dx,y+t*dy,z+t*dz)

    def interior(a,b,c):
        dx, dz = b[0]-a[0], b[2]-a[2]
        ux, uz = c[0]-a[0], c[2]-a[2]
        det = dx*uz-dz*ux
        if abs(det)<1e-9:
            return
        for i in range(math.floor(min(a[0],b[0],c[0])/step)+1, math.ceil(max(a[0],b[0],c[0])/step)):
            for j in range(math.floor(min(a[2],b[2],c[2])/step)+1, math.ceil(max(a[2],b[2],c[2])/step)):
                x,z = i*step, j*step
                u,v = ((x-a[0])*uz-(z-a[2])*ux)/det, ((z-a[2])*dx-(x-a[0])*dz)/det
                if min(u,v,1-u-v) >= 0:
                    key = (x,z)
                    cuts[key] = min(cuts.get(key, original(key)), a[1]+u*(b[1]-a[1])+v*(c[1]-a[1]))

    seen = set()
    for pieces in roads.values():
        for s in pieces:
            if s in seen:
                continue
            seen.add(s)
            # Checking a bridge only removes DEM peaks above its deck. The
            # lower road is never raised to meet the overpass.
            if hasattr(s, "edge"):
                p, r = s.point, s.r
                ring = (p(0,-r), p(0,r), p(1,r), p(1,-r))
            else:
                ring = (s.center, *(s.rim(i) for i in range(s.steps+1)))
            for i,p in enumerate(ring):
                constrain(*p)
                edge(ring[i-1],p)
                if i >= 2:
                    interior(ring[0],ring[i-1],p)
                    if i+1 < len(ring):
                        edge(ring[0],p)
    return cuts
