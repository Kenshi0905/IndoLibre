// SPDX-License-Identifier: AGPL-3.0-or-later
/** Decode compact mesh-to-graph references while staging a tile's facade
 * buffer or servicing a diagnostics probe. Nothing retained per building. */
export function* buildingSpans(data: string, triangles: number) {
  const bytes = atob(data);
  let cursor = 0, feature = 0, previousEnd = 0;
  function read() {
    let n = 0;
    for (let shift = 0; shift < 35 && cursor < bytes.length; shift += 7) {
      const byte = bytes.charCodeAt(cursor++);
      n += (byte & 127) * 2 ** shift;
      if (byte < 128) return n;
    }
    throw Error('Invalid building span varint');
  }
  while (cursor < bytes.length) {
    const delta = read();
    feature += delta % 2 ? -(delta + 1) / 2 : delta / 2;
    const first = previousEnd + read();
    previousEnd = first + read();
    if (feature < 0 || previousEnd <= first || previousEnd > triangles)
      throw Error('Invalid building mesh range');
    yield { id: feature, start: 3 * first, end: 3 * previousEnd };
  }
}

type LegacyRange = { id: string; firstTriangle: number; triangleCount: number };
type BuildingExtras = { buildingSpanData?: string; buildingRanges?: LegacyRange[] };

/** Older surveyed tile sets store OSM ids and triangle ranges as plain JSON.
 * Keep them measurable when comparing a replacement map to its baseline. */
export function* facadeRanges(extras: BuildingExtras, triangles: number) {
  if (extras.buildingSpanData) {
    yield* buildingSpans(extras.buildingSpanData, triangles);
    return;
  }
  for (const { id, firstTriangle, triangleCount } of extras.buildingRanges ?? []) {
    const end = firstTriangle + triangleCount;
    if (firstTriangle < 0 || triangleCount <= 0 || end > triangles)
      throw Error('Invalid legacy mesh range');
    yield { id, start: 3 * firstTriangle, end: 3 * end };
  }
}
