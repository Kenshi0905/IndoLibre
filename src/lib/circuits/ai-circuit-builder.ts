/** A portable build request for the offline compiler. The static app never executes shell commands. */
export interface CircuitRequest {
  id: string;
  prompt?: string;
  name?: string;
  /** Ordered OSM node IDs or [latitude, longitude] pairs. */
  waypoints?: (string | [number, number])[];
  minWidthM?: number;
  corridorM?: number;
  lineMarginM?: number;
  estimatedScenery?: boolean;
  sprint?: boolean;
}

export function circuitRequest(input: CircuitRequest): CircuitRequest {
  if (!/^[a-z0-9_]{1,64}$/.test(input.id) || /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/.test(input.id)) {
    throw new Error('Choose a valid circuit ID using lowercase letters, digits and underscores.');
  }
  const prompt = input.prompt?.trim();
  const waypoints = input.waypoints;
  if (!prompt && !waypoints?.length) throw new Error('Enter a route description or choose waypoints.');
  if (input.sprint && (waypoints?.length ?? 0) < 2) throw new Error('Select at least two waypoints for a sprint.');
  for (const wp of waypoints ?? []) {
    if (
      typeof wp === 'string'
        ? !wp
        : wp.length !== 2 || !wp.every(Number.isFinite) || Math.abs(wp[0]) > 90 || Math.abs(wp[1]) > 180
    )
      throw new Error('Invalid waypoint.');
  }
  const minWidthM = input.minWidthM ?? 8.5;
  const corridorM = input.corridorM ?? 150;
  if (!(minWidthM >= 4 && minWidthM <= 100)) throw new Error('Road width must be between 4 and 100 m.');
  if (!(corridorM >= 0 && corridorM <= 1000)) throw new Error('Scenery distance must be between 0 and 1,000 m.');
  const lineMarginM = input.lineMarginM ?? 0;
  if (!(lineMarginM >= 0 && lineMarginM <= 5)) throw new Error('Racing line clearance must be between 0 and 5 m.');
  return {
    id: input.id,
    name: input.name?.trim(),
    prompt,
    waypoints,
    minWidthM,
    corridorM,
    lineMarginM,
    estimatedScenery: input.estimatedScenery ?? false,
    sprint: input.sprint ?? false,
  };
}

export function downloadCircuitRequest(input: CircuitRequest): void {
  const request = circuitRequest(input);
  const file = new Blob([JSON.stringify(request, null, 2) + '\n'], { type: 'application/json' });
  const url = URL.createObjectURL(file);
  const anchor = document.createElement('a');
  anchor.download = request.id + '.json';
  anchor.href = url;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
