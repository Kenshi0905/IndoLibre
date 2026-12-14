import * as THREE from "three/webgpu";

/**
 * A stage of the post chain that can be switched off and on again without a rebuild (post.ts).
 *
 * The chain reads a stage's image through this texture. While the stage draws, it is the stage's own output.
 * Switched off, it is the image the stage reads instead (its input), and the stage's passes don't run at all: no draw,
 * no copy. Only the texture bound where it is read changes (a new bind group, no new pipeline), so the graph and every
 * pipeline stay as they were built. The input may be another switch, so a run of stages switched off reads through to
 * the first one drawing.
 *
 * Both the stage and the input are built with whoever reads the switch (as a pass's texture builds its pass), so
 * their passes are set up and run each frame before the reader's: the input's always, the stage's (gateUpdates) only
 * while it draws.
 *
 * Both images must be the same kind of texture (2D, half float RGBA: the scene pass's outputs, the stages' own render
 * targets, the resolve's), as the graph is built for one of them.
 */
export class StageSwitch extends THREE.TextureNode {
  private readonly stage: THREE.TextureNode;
  private readonly input: THREE.TextureNode;
  private readonly draws: () => boolean;

  constructor(stage: THREE.TextureNode, input: THREE.TextureNode, draws: () => boolean) {
    super(stage.value);
    this.stage = stage;
    this.input = input;
    this.draws = draws;
    this.updateMatrix = false;
    // Its own binding: a mergeable texture node shares the binding of any node holding the same texture when the
    // graph is built, and would stay bound to that one texture (the stage's or the input's) whichever it is later
    this.mergeable = false;
    const producer = producerOf(stage);
    if (producer) gateUpdates(producer, draws);
  }

  get value(): THREE.Texture {
    // The constructor's own read (TextureNode sets its value) comes before the fields are set
    if (!this.stage) return super.value;
    return (this.draws() ? this.stage : this.input).value;
  }

  set value(texture: THREE.Texture) {
    // Only the constructor sets it (TextureNode keeps it until the fields are set)
    super.value = texture;
  }

  setup(builder: THREE.NodeBuilder): THREE.Node | null | undefined {
    // Built as dependencies (their passes set up and run before the reader's), never sampled here
    const properties = (builder as unknown as { getNodeProperties(n: unknown): Record<string, unknown> }).getNodeProperties(this);
    properties.stage = this.stage;
    properties.input = this.input;
    return super.setup(builder);
  }

  /** As RTTNode's: a plain texture node reading through this one (`sample`, `level` and the like clone it) */
  clone(): this {
    const node = new THREE.TextureNode(this.value, this.uvNode, this.levelNode);
    node.sampler = this.sampler;
    node.referenceNode = this as unknown as THREE.TextureNode;
    return node as unknown as this;
  }
}

/**
 * `tex` read at `at`, at mip `level` (an explicit level: taps in non-uniform control flow need one in WGSL). Use this,
 * never `tex.sample(at).level(l)`, for any texture a pass hands out (the resolve's, a blur's): three's PassTextureNode
 * clones itself for each of those calls and its clone drops the uv and level, so the chained call reads the pixel
 * itself whatever `at` says
 */
export function sampleAt(tex: THREE.TextureNode, at: THREE.Node, level: number | THREE.Node = 0): THREE.TextureNode {
  const node = tex.sample(at as THREE.Node<"vec2">);
  node.levelNode = typeof level === "number" ? THREE.TSL.float(level) : level;
  return node;
}

/** The node whose update draws a texture node's image: a pass's (the scene, the resolve, a blur), a render-to-texture's */
function producerOf(node: THREE.TextureNode): THREE.Node | null {
  const pass = (node as unknown as { isPassTextureNode?: boolean; passNode?: THREE.Node }).isPassTextureNode
    ? (node as unknown as { passNode: THREE.Node }).passNode
    : null;
  if (pass) return pass;
  return node.updateBeforeType !== THREE.NodeUpdateType.NONE ? node : null;
}

/**
 * Makes a node's passes (its updateBefore) run only while `runs` says so: for the parts of a stage that keep drawing
 * while one of their own is off (the atmosphere's scattering under the sun's rays), and nodes read straight into the
 * chain's last pass (the lens), whose sampled images are then left out by a switch in the shader
 */
export function gateUpdates(node: THREE.Node, runs: () => boolean): void {
  const own = node.updateBefore.bind(node);
  node.updateBefore = (frame: THREE.NodeFrame) => (runs() ? own(frame) : undefined);
}
