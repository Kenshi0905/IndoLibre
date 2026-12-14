"""WGS84 geographic <-> regional tangent plane. Engine axes are east, up, south."""

from math import atan2, cos, degrees, hypot, radians, sin, sqrt

ORIGIN = {"lat": 20.4625, "lon": 85.883, "alt": 36.0}
# south, west, north, east (Overpass order)
BOUNDS = {"cuttack": (20.420, 85.800, 20.515, 85.945),
          "barabati": (20.465, 85.854, 20.487, 85.882),
          "bhubaneswar": (20.230, 85.750, 20.420, 85.920)}
A = 6378137.0
F = 1 / 298.257223563
E2 = F * (2 - F)


def _ecef(lat, lon, alt):
    phi, lam = radians(lat), radians(lon)
    n = A / sqrt(1 - E2 * sin(phi)**2)
    radius = (n + alt) * cos(phi)
    return radius * cos(lam), radius * sin(lam), (n * (1 - E2) + alt) * sin(phi)


_X, _Y, _Z = _ecef(**ORIGIN)
_SP, _CP = sin(radians(ORIGIN["lat"])), cos(radians(ORIGIN["lat"]))
_SL, _CL = sin(radians(ORIGIN["lon"])), cos(radians(ORIGIN["lon"]))


def project(lat, lon, alt=ORIGIN["alt"]):
    X, Y, Z = _ecef(lat, lon, alt)
    dx, dy, dz = X - _X, Y - _Y, Z - _Z
    radial = _CL * dx + _SL * dy
    return -_SL * dx + _CL * dy, _CP * radial + _SP * dz, _SP * radial - _CP * dz


def unproject(x, y, z):
    radial = _CP * y + _SP * z
    X = _X - _SL * x + _CL * radial
    Y = _Y + _CL * x + _SL * radial
    Z = _Z + _SP * y - _CP * z
    r = hypot(X, Y)
    phi = atan2(Z, r * (1 - E2))
    for _ in range(5):
        n = A / sqrt(1 - E2 * sin(phi)**2)
        phi = atan2(Z + E2 * n * sin(phi), r)
    return degrees(phi), degrees(atan2(Y, X)), r / cos(phi) - n
