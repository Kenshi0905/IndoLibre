/**
 * Where the zoomed, heading-up circuit map is drawn.
 *
 * It used to be an SVG whose viewBox was the window around the car (`carX - r, carY - r, 2r, 2r`), written again on
 * every frame along with the rotate about the car and the circle it was clipped to. A viewBox that moves relays out
 * the whole drawing: with a circuit of nine hundred-odd segments that was a layout, a paint and a raster of every
 * path thirty times a second, about 150 µs of main-thread work a frame on an M4.
 *
 * The window sits on the origin instead and never moves; the circuit is turned heading-up and slid under it by one
 * transform on one group. The clip circle and the car's own marker are then fixed too, so a frame writes a single
 * attribute. Nothing is laid out again (Chrome's trace: 240 layouts over 240 frames down to 6) and the same frame
 * costs about 127 µs.
 *
 * A point of the circuit lands on exactly the pixel it did before, which scripts/verify/verify-hud-minimap.ts works
 * out against the viewBox the HUD used to write.
 */

/** The window around the car, on the origin: it changes only with the circuit's scale */
export const localMapViewBox = (radius: number): string => `${-radius} ${-radius} ${2 * radius} ${2 * radius}`;

/**
 * The circuit under that window: turned heading-up about the car (`rotDeg`), then slid so the car is on the origin.
 * SVG applies the list left to right, so a map point goes through the slide first and the turn after it.
 */
export const localMapTransform = (rotDeg: number, carX: number, carY: number): string =>
  `rotate(${rotDeg.toFixed(2)}) translate(${-carX} ${-carY})`;
