// Project OSM multipolygons into the same XZ plane as the road graph.
// Use Three's bundled Earcut for holes and long outlines in one Node pass.
import { readFileSync } from 'node:fs';
import { ShapeUtils, Vector2 } from 'three';

const polygons = JSON.parse(readFileSync(0, 'utf8'));
const indices = polygons.map((rings) => {
  const [outer, ...holes] = rings.map((ring) => ring.map(([x, , z]) => new Vector2(x, z)));
  return ShapeUtils.triangulateShape(outer, holes);
});
process.stdout.write(JSON.stringify(indices));
