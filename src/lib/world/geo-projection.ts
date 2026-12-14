// SPDX-License-Identifier: AGPL-3.0-or-later
/** WGS84 tangent frame. The renderer and the offline compiler use (east, up, -north). */
export const CUTTACK_ORIGIN = { lat: 20.4625, lon: 85.883, alt: 36 } as const;
export const BOUNDS = {
  cuttack: [20.42, 85.8, 20.515, 85.945],
  bhubaneswar: [20.23, 85.75, 20.42, 85.92],
} as const;
export type XYZ = { x: number; y: number; z: number };
const rad = Math.PI / 180,
  a = 6378137,
  f = 1 / 298.257223563,
  e2 = f * (2 - f);
const { lat, lon, alt } = CUTTACK_ORIGIN;
const sp = Math.sin(lat * rad),
  cp = Math.cos(lat * rad),
  sl = Math.sin(lon * rad),
  cl = Math.cos(lon * rad);
const radius = (phi: number) => a / Math.sqrt(1 - e2 * Math.sin(phi) ** 2);
function ecef(latitude: number, longitude: number, altitude: number) {
  const p = latitude * rad,
    l = longitude * rad,
    n = radius(p);
  const d = (n + altitude) * Math.cos(p);
  return [d * Math.cos(l), d * Math.sin(l), (n * (1 - e2) + altitude) * Math.sin(p)];
}
const [X, Y, Z] = ecef(lat, lon, alt);
export function project(latitude: number, longitude: number, altitude: number = alt): XYZ {
  const [u, v, w] = ecef(latitude, longitude, altitude);
  const dx = u - X,
    dy = v - Y,
    dz = w - Z,
    r = cl * dx + sl * dy;
  return { x: -sl * dx + cl * dy, y: cp * r + sp * dz, z: sp * r - cp * dz };
}
export function unproject({ x, y, z }: XYZ) {
  const r = cp * y + sp * z,
    u = X - sl * x + cl * r,
    v = Y + cl * x + sl * r,
    w = Z + sp * y - cp * z;
  const d = Math.hypot(u, v);
  let p = Math.atan2(w, d * (1 - e2));
  for (let i = 0; i < 5; i++) p = Math.atan2(w + e2 * radius(p) * Math.sin(p), d);
  return { lat: p / rad, lon: Math.atan2(v, u) / rad, alt: d / Math.cos(p) - radius(p) };
}
export const TILE_SIZE = 500;
export const tileIndex = (m: number) => Math.floor(m / TILE_SIZE);
export const tileId = (x: number, z: number) => 'tile_' + x + '_' + z;
/** Only render positions shift. Never feed a relative coordinate back to physics. */
export class FloatingOrigin {
  offset: XYZ = { x: 0, y: 0, z: 0 };
  update(p: XYZ) {
    if (Math.hypot(p.x - this.offset.x, p.z - this.offset.z) < 2000) return false;
    this.offset = { x: Math.round(p.x / TILE_SIZE) * TILE_SIZE, y: 0, z: Math.round(p.z / TILE_SIZE) * TILE_SIZE };
    return true;
  }
}
