/**
 * Circuit models rebuilt after their track data went up. A circuit's track_data.json on R2 names its model
 * (`metadata.mesh.url`), the file every deployed copy of the game loads, so a rebuild never replaces it: the new file
 * goes up next to it as `/tracks/<id>/<id>.<build>.glb`, `<build>` being the first 8 hex digits of its sha256, and this
 * list points the game at it. Upload the file before deploying code that names it; until then, and in a copy without
 * it, the game falls back to the track data's model.
 *
 * Keyed by the track data's url, as ktx2-models.ts is (a phone's KTX2 conversion of the rebuilt model stays listed
 * there under the same url).
 */

export interface ModelBuild {
  /** The model the track data names (`metadata.mesh.url`) */
  model: string;
  /** The first 8 hex digits of the rebuilt file's sha256 */
  build: string;
}

export const MODEL_BUILDS: readonly ModelBuild[] = [
  // Site-wide chunks split into 500 m cells (scripts/tracks/split-track-chunks.mjs): the Strip's lag
  { model: "/tracks/las_vegas/las_vegas.glb", build: "25c79e3f" },
];

/** The rebuilt model that stands in for a circuit model, if there is one (relative to the base path) */
export function modelBuildUrl(model: string | undefined): string | undefined {
  if (!model) return undefined;
  const entry = MODEL_BUILDS.find((m) => m.model === model);
  return entry ? model.replace(/\.glb$/, `.${entry.build}.glb`) : undefined;
}
