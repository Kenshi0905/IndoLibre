// SPDX-License-Identifier: AGPL-3.0-or-later
// Pins reference real OSM nodes on the audited 13 December 2026 snapshot.
// Recheck these locations if a newer extract splits or reverses a way.
/** @type {[string, string, string, string, number][]} */
const starts = [
  // id, display name, way, start node, target km/h
  ['barabati', 'Barabati Stadium', '1230825646', '910578011', 43],
  ['ring', 'Mahanadi Ring Road', '1213513245', '5527697132', 62],
  ['buxi', 'Buxi Bazaar', '77355403', '9926260506', 23],
  ['cda', 'CDA Sector 6', '462049948', '9164004147', 28],
  ['mahanadi', 'Mahanadi Bridge', '44946872', '4555261324', 125],
];

/**
 * @param {{nodes: Record<string, {x:number,y:number,z:number}>,
 *          edges: {a:string,b:string,way:string,bridge:boolean}[]}} graph
 */
export function routes(graph) {
  return starts.map(([id, name, way, node, speedKmh]) => {
    const edges = graph.edges.filter(e => e.way === way);
    const start = edges.findIndex(e => e.a === node);
    if (start < 0) throw Error('Missing ' + name + ' launch node ' + node + ' on way ' + way);
    const { x, y, z } = graph.nodes[node];
    const points = [[x, z]];
    let length = 0;
    // Keep at least 350 m where available for the higher-speed suspension probe.
    for (let i = start; i < edges.length && length < Math.max(350, 22 * speedKmh / 3.6 + 25); i++) {
      if (i > start && edges[i - 1].b !== edges[i].a) throw Error('Disconnected ' + name + ' centreline');
      const a = graph.nodes[edges[i].a], b = graph.nodes[edges[i].b];
      const span = Math.hypot(b.x - a.x, b.z - a.z);
      if (!(span > 0 && span <= 13)) throw Error('Invalid ' + name + ' segment ' + i);
      if (id === 'mahanadi' && !edges[i].bridge) throw Error('Expected a Mahanadi bridge deck');
      length += span;
      points.push([b.x, b.z]);
    }
    if (length < 21 * speedKmh / 3.6) throw Error(name + ' route is too short for a 21 second drive');
    const heading = Math.atan2(points[1][0] - x, z - points[1][1]);
    return { id, name, spawn: { x, y, z, heading }, way, points, speedKmh };
  });
}

// Injected into Playwright as a virtual gamepad. Only consumes the live pose.
// No pose writes, timing overrides or changes to the worker's integration step.
/**
 * @param {{points:number[][], speedKmh:number}} route
 * @param {{x:number,z:number,heading:number,speedKmh:number,waiting:boolean}} pose
 * @param {number} seconds
 */
export function control(route, pose, seconds) {
  const { points, speedKmh } = route;
  if (!pose || pose.waiting) return { steer: 0, throttle: 0, brake: 0 };
  const { x, z, heading } = pose;
  let nearest = Infinity, left = 0, index = 0;
  // Project onto the route so the preview distance is invariant to node spacing.
  for (let i = 1; i < points.length; i++) {
    const [ax, az] = points[i - 1], dx = points[i][0] - ax, dz = points[i][1] - az;
    const d2 = dx * dx + dz * dz;
    const u = Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / d2));
    const error = (ax + u * dx - x) ** 2 + (az + u * dz - z) ** 2;
    if (error < nearest) {
      nearest = error;
      index = i;
      left = (1 - u) * Math.sqrt(d2);
    }
  }
  const preview = 6 + 0.63 * (pose.speedKmh / 3.6);
  while (left < preview && index < points.length - 1) {
    const [px, pz] = points[index++];
    left += Math.hypot(points[index][0] - px, points[index][1] - pz);
  }
  const [bx, bz] = points[index], dx = points[index - 1][0] - bx, dz = points[index - 1][1] - bz;
  const back = Math.max(0, (left - preview) / Math.hypot(dx, dz));
  const lateral = (bx + dx * back - x) * Math.cos(heading) + (bz + dz * back - z) * Math.sin(heading);
  const command = Math.min(0.65, Math.max(-0.65, 32 * lateral / (preview * preview)));
  // The actual gamepad dead zone is 0.09. Leave it centred for tiny errors.
  const steer = Math.abs(command) < 0.025 ? 0 : Math.sign(command) * Math.max(0.091, Math.abs(command));
  const target = seconds >= 17 && seconds < 18.6 ? 0.5 * speedKmh : speedKmh;
  const error = target - pose.speedKmh;
  const throttle = Math.min(0.86, Math.max(0, 0.12 + error * 0.045));
  const brake = Math.min(0.48, Math.max(0, (-error - 3) * 0.045));
  return { steer, throttle, brake };
}
