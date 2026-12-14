import * as THREE from "three";

/*
 * The AI field's liveries on one texture, for the instanced pool (opponent-instanced-pool.ts): each car's painted atlas
 * (2048 px, procedural or a painted image) is copied once, scaled to a tile (1024 px; 512 on Low and phones), into a
 * sheet four tiles wide, and every car's paint is then drawn with the sheet and its tile's place in it (per instance).
 * One draw paints a zone of every car of a model.
 *
 * A tile is the atlas's image drawn on a canvas, so an atlas whose image cannot be drawn (compressed, raw data) has none:
 * that car's paint stays its own draw. The sheet grows a row when full, and a tile unused for a while (a car that left)
 * is given to the next livery.
 */

const COLUMNS = 4;
/** Rows the sheet starts with (12 tiles: a full field of AI cars) and grows to at most */
const START_ROWS = 3;
const MAX_ROWS = 6;
/** A tile unused for this many frames can be given to another livery */
const STALE_FRAMES = 120;

interface Tile {
  index: number;
  source: THREE.Texture;
  /** uv offset (xy) and scale (zw) of the tile in the sheet, for the source's own uvs */
  rect: THREE.Vector4;
  usedFrame: number;
}

type Drawable = CanvasImageSource & { width: number; height: number };

function drawableOf(tex: THREE.Texture): Drawable | null {
  if ((tex as THREE.CompressedTexture).isCompressedTexture || (tex as THREE.DataTexture).isDataTexture) return null;
  const img = tex.image as Drawable | undefined;
  if (!img || !(img.width > 0) || !(img.height > 0)) return null;
  const ok =
    (typeof HTMLImageElement !== "undefined" && img instanceof HTMLImageElement && img.complete) ||
    (typeof HTMLCanvasElement !== "undefined" && img instanceof HTMLCanvasElement) ||
    (typeof ImageBitmap !== "undefined" && img instanceof ImageBitmap) ||
    (typeof OffscreenCanvas !== "undefined" && img instanceof OffscreenCanvas);
  return ok ? img : null;
}

/**
 * How a new tile reaches the GPU once the sheet is there (WebGL: the session sets it): `tile` (a texture of the tile's
 * image, never uploaded itself) put into `sheet`'s level 0 at (x, y) in GL's rows (from the bottom), its mips made
 * again. False when the sheet is not on the GPU yet (its first upload takes the whole canvas). Without one (WebGPU) a
 * new tile uploads the whole sheet again: 50 MB with its mips on High, measured three times in a race's first 15 s.
 */
export type LiveryTileUploader = (tile: THREE.Texture, sheet: THREE.Texture, x: number, y: number) => boolean;

let tileUploader: LiveryTileUploader | null = null;
let tileCap = Infinity;

export function setLiveryTileUploader(uploader: LiveryTileUploader | null): void {
  tileUploader = uploader;
}

/** Lets go of `uploader` if it is still the one in use (a session's teardown: the next one may have set its own) */
export function releaseLiveryTileUploader(uploader: LiveryTileUploader): void {
  if (tileUploader === uploader) tileUploader = null;
}

/** The largest tile a sheet made from now on takes (px; null: no cap): a weak GPU's, for its shared memory */
export function setLiveryTileCap(px: number | null): void {
  tileCap = px === null || !(px > 0) ? Infinity : px;
}

export class LiverySheet {
  texture: THREE.CanvasTexture;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private rows = START_ROWS;
  private readonly tiles = new Map<THREE.Texture, Tile>();
  private readonly byIndex: (Tile | null)[] = [];
  private frame = 0;
  private readonly tileSize: number;
  /** A tile's image at the tile's size, for its own upload (tileUploader) */
  private tileCanvas: HTMLCanvasElement | null = null;
  private tileTexture: THREE.CanvasTexture | null = null;

  constructor(tileSize = 1024) {
    this.tileSize = Math.min(tileSize, tileCap);
    this.canvas = document.createElement("canvas");
    this.ctx = this.canvas.getContext("2d")!;
    this.texture = this.makeTexture();
    this.resize();
  }

  /** Starts a frame (tiles used since stay theirs) */
  tick(): void {
    this.frame++;
  }

  /**
   * The tile of `source` (offset, scale for its uvs), copying it in on first use; null when its image cannot be drawn
   * yet (or at all), or the sheet is full of liveries in use
   */
  tileOf(source: THREE.Texture): THREE.Vector4 | null {
    const known = this.tiles.get(source);
    if (known) {
      known.usedFrame = this.frame;
      return known.rect;
    }
    const img = drawableOf(source);
    if (!img) return null;
    let index = this.byIndex.findIndex((t) => t === null);
    if (index < 0 && this.byIndex.length < COLUMNS * this.rows) index = this.byIndex.length;
    if (index < 0) {
      // A tile no car has used for a while
      let oldest: Tile | null = null;
      for (const t of this.byIndex) if (t && this.frame - t.usedFrame > STALE_FRAMES && (!oldest || t.usedFrame < oldest.usedFrame)) oldest = t;
      if (oldest) {
        this.tiles.delete(oldest.source);
        index = oldest.index;
      } else if (this.rows < MAX_ROWS) {
        this.rows++;
        this.resize();
        index = this.byIndex.length;
      } else return null;
    }
    const tile: Tile = { index, source, rect: new THREE.Vector4(), usedFrame: this.frame };
    this.byIndex[index] = tile;
    this.tiles.set(source, tile);
    this.place(tile);
    if (!this.drawAndUpload(tile, img)) {
      this.draw(tile, img);
      this.texture.needsUpdate = true;
    }
    return tile.rect;
  }

  /** Drops every tile (a session's teardown) */
  dispose(): void {
    this.tiles.clear();
    this.byIndex.length = 0;
    this.texture.dispose();
    this.tileTexture?.dispose();
  }

  private makeTexture(): THREE.CanvasTexture {
    const tex = new THREE.CanvasTexture(this.canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    return tex;
  }

  /** Sizes the canvas for the rows (its content is lost: every tile is drawn again) and a new texture for it */
  private resize(): void {
    this.canvas.width = COLUMNS * this.tileSize;
    this.canvas.height = this.rows * this.tileSize;
    const old = this.texture;
    this.texture = this.makeTexture();
    old.dispose();
    for (const t of this.byIndex) {
      if (!t) continue;
      this.place(t);
      const img = drawableOf(t.source);
      if (img) this.draw(t, img);
    }
    this.texture.needsUpdate = true;
  }

  /** The tile's rect in the sheet's uvs (flipY: v = 0 at the canvas's bottom), for its source's own uv convention */
  private place(t: Tile): void {
    const col = t.index % COLUMNS;
    const row = Math.floor(t.index / COLUMNS);
    const su = 1 / COLUMNS;
    const sv = 1 / this.rows;
    // The source's v runs up its image when it is flipped (three's default), down it when not (an ImageBitmap's)
    if (t.source.flipY) t.rect.set(col * su, 1 - (row + 1) * sv, su, sv);
    else t.rect.set(col * su, 1 - row * sv, su, -sv);
  }

  /**
   * The tile drawn on its own canvas, copied into the sheet's canvas (kept whole for a later full upload: a context
   * restored, a resize) and put on the GPU alone: 4 MB at 1024 px rather than the sheet's 50 MB. False when there is no
   * uploader or the sheet is not on the GPU yet (nothing drawn)
   */
  private drawAndUpload(t: Tile, img: Drawable): boolean {
    if (!tileUploader) return false;
    const size = this.tileSize;
    if (!this.tileCanvas) {
      this.tileCanvas = document.createElement("canvas");
      this.tileCanvas.width = size;
      this.tileCanvas.height = size;
    }
    const ctx = this.tileCanvas.getContext("2d");
    if (!ctx) return false;
    ctx.clearRect(0, 0, size, size);
    ctx.drawImage(img, 0, 0, size, size);
    // One texture over the tile canvas, never bound for a draw (so its image is what the copy reads); its settings
    // aren't used by the copy (the sheet's are: flipY, sRGB)
    this.tileTexture ??= new THREE.CanvasTexture(this.tileCanvas);
    const col = t.index % COLUMNS;
    const row = Math.floor(t.index / COLUMNS);
    // GL's rows run up from the canvas's bottom (the sheet is uploaded flipped)
    if (!tileUploader(this.tileTexture, this.texture, col * size, this.canvas.height - (row + 1) * size)) return false;
    this.ctx.drawImage(this.tileCanvas, col * size, row * size);
    return true;
  }

  private draw(t: Tile, img: Drawable): void {
    const col = t.index % COLUMNS;
    const row = Math.floor(t.index / COLUMNS);
    this.ctx.drawImage(img, col * this.tileSize, row * this.tileSize, this.tileSize, this.tileSize);
  }
}
