/*
 * The painted liveries' atlas size (the F1, GT3, LMDh and Liana painters, and painted image atlases): 2048 px on
 * desktops and tablets, 1024 px on compact viewports, and at most a weak GPU's cap (a session on an older Intel HD /
 * UHD chip sets 1024: a quarter of the upload and of the shared memory for each car's livery, on the GPU that is short
 * of both; other GPUs keep 2048).
 */

let cap = Infinity;

/** The largest atlas made from now on (px; null: no cap). A session sets it before its cars are built */
export function setLiveryAtlasCap(px: number | null): void {
  cap = px === null || !(px > 0) ? Infinity : px;
}

/** An atlas's size for a painter whose full size is `full` */
export function liveryAtlasSize(full: number): number {
  const compact = typeof window !== "undefined" && typeof window.innerWidth === "number" && window.innerWidth > 0 && window.innerWidth < 768;
  return Math.min(compact ? Math.min(full, 1024) : full, cap);
}
