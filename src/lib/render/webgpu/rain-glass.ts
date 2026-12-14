import * as THREE from "three/webgpu";
import * as TSL from "three/tsl";
import type { FxUniforms } from "../effects-gpu";
import type { RainGlassGpu, RainGlassOptions, RainGlassStep } from "../rain-glass-gpu";
import { flipToTexture, hash as hash12, nodeMaterial, writeWater } from "./effects";

/*
 * Ultra's rain on the glass: the drops of windscreen-water.ts' DropletField, tens of thousands of them, simulated in
 * compute shaders in the windscreen's plane (metres across and up the glass), and drawn into the same water map.
 *
 * Each fixed step (60 a second):
 * 1. clear   the merge grid (10 mm cells) and keep the live count for the landing rate
 * 2. insert  every drop into its cell (up to GRID_K a cell)
 * 3. merge   a drop overlapping a larger one gives it its volume (an atomic sum) and is gone
 * 4. move    volumes merged in are added; rain lands in free slots; the forces (gravity and the car's acceleration
 *            along the glass, the air at speed) move a drop heavy enough to break loose against its pinning, which is
 *            re-drawn as it runs (stick-slip); a running drop leaves water behind in the film (its trail) and loses that
 *            volume; the wiper carries what its blade swept to just ahead of it, so a wall of water builds along the
 *            rubber and merges, and spills off the blade's outer end
 * 5. film    the fine wetness between the drops (the beads too small to simulate) per texel of a film over the glass:
 *            rain adds to it, the air dries it, the drops' trails add to it; where the blade passed, a thin sheet is
 *            left that beads back over a second or two, with streaks where a worn blade leaves more
 *
 * The five go out as one dispatch a step (`stepPasses`), so the step costs one command encoder and one submit
 * rather than five.
 *
 * The film is written to a texture the fine-bead material reads (R wetness, G the wipe count, B the sheet, A the
 * streaks), drawn into the map with the drops. Everything reading the map (the glass, the blade, the extras of
 * Ultra's glass in effects.ts) is shared with the CPU path.
 */

type N = any;

const {
  Fn,
  If,
  Loop,
  Discard,
  abs,
  atan,
  atomicAdd,
  atomicLoad,
  atomicStore,
  clamp,
  cos,
  dot,
  float,
  floor,
  fract,
  hash,
  instanceIndex,
  instancedArray,
  int,
  ivec2,
  max,
  min,
  mix,
  positionGeometry,
  pow,
  screenUV,
  select,
  sin,
  smoothstep,
  sqrt,
  storageTexture,
  texture,
  textureStore,
  uint,
  uniform,
  varying,
  vec2,
  vec3,
  vec4,
} = TSL as N;

/** Merge grid cell (m): as wide as the largest merge reach, so a 3 × 3 block finds every neighbour */
const CELL_M = 0.012;
/** Grid cells allocated (a 2.3 × 1.6 m glass) and drops kept per cell */
const MAX_CELLS = 32768;
const GRID_K = 8;
/** The film over the glass (texels, whatever the glass's size) */
const FILM_W = 192;
const FILM_H = 96;
/** Volumes summed in fixed point: units of 1e-6 mm³ */
const VOL_SCALE = 1e6;
/** As windscreen-water.ts */
const R_MAX = 0.0068;
const DRAW_SCALE = 1.9;
const R_MIN = 0.00012;
const R_TRAIL_MIN = 0.00075;
const PIN = 40;
const AIR = 0.052;
const MOBILITY = 0.046;
const MAX_DROP_SPEED = 1.65;

export function createRainGlass(renderer: THREE.WebGPURenderer, opts: RainGlassOptions): RainGlassGpu | null {
  // Compute needs the WebGPU backend (three's WebGL2 fallback has none worth using here)
  if (!(renderer.backend as unknown as { isWebGPUBackend?: boolean }).isWebGPUBackend) return null;
  const cap = opts.capacity;

  // --- State -----------------------------------------------------------------------------------------------------
  const posR = instancedArray(cap, "vec4") as N; // x, y (m), radius (m), pinning
  const vel = instancedArray(cap, "vec4") as N; // vx, vy (m/s), distance run since the last trail (m), unused
  const acc = (instancedArray(cap, "uint") as N).toAtomic(); // volume merged in this step (fixed point)
  const fate = instancedArray(cap, "uint") as N; // 1: merged into another this step
  const counts = (instancedArray(MAX_CELLS, "uint") as N).toAtomic();
  const items = instancedArray(MAX_CELLS * GRID_K, "uint") as N;
  const stats = (instancedArray(2, "uint") as N).toAtomic(); // live drops counted this step, and last step's
  const film = instancedArray(FILM_W * FILM_H, "vec4") as N; // wetness, wipe count, sheet, streaks
  const trail = (instancedArray(FILM_W * FILM_H, "uint") as N).toAtomic();
  const filmTexture = new THREE.StorageTexture(FILM_W, FILM_H);
  filmTexture.minFilter = THREE.LinearFilter;
  filmTexture.magFilter = THREE.LinearFilter;

  // --- Per-step values -------------------------------------------------------------------------------------------
  const uW = uniform(1.4);
  const uH = uniform(0.7);
  const uCols = uniform(140, "int");
  const uRows = uniform(70, "int");
  const uDt = uniform(1 / 60);
  const uSeed = uniform(0, "uint");
  const uSpawnP = uniform(0); // drops landing this step (the probability per free slot is worked out on the GPU)
  const uSize = uniform(1);
  const uAx = uniform(0);
  const uAy = uniform(-7);
  const uAir = uniform(0);
  const uGain = uniform(0);
  const uAirLoss = uniform(0);
  const uSweep = uniform(0); // 1: the blades swept this step
  const uPivA = uniform(new THREE.Vector2());
  const uPivB = uniform(new THREE.Vector2());
  const uPivots = uniform(1);
  const uReach = uniform(new THREE.Vector2(0.1, 0.6)); // inner, outer (m)
  const uSweepRad = uniform(new THREE.Vector2()); // from, to (rad)
  const uWear = uniform(0.3);
  const uClear = uniform(0);

  const rand = (salt: number): N => hash(instanceIndex.add(uSeed.mul(uint(7919))).add(uint(salt * 104729)));
  const cellOf = (x: N, y: N): N => {
    const cx = clamp(int(floor(x.div(CELL_M))), int(0), uCols.sub(1));
    const cy = clamp(int(floor(y.div(CELL_M))), int(0), uRows.sub(1));
    return cy.mul(uCols).add(cx);
  };
  const filmIndex = (x: N, y: N): N => {
    const fx = clamp(int(floor(x.div(uW).mul(FILM_W))), int(0), int(FILM_W - 1));
    const fy = clamp(int(floor(y.div(uH).mul(FILM_H))), int(0), int(FILM_H - 1));
    return fy.mul(FILM_W).add(fx);
  };
  /** Whether a point at (x, y) on the glass was swept this step by the blade about `pivot`, and its polar place */
  const swept = (x: N, y: N, pivot: N, r: N): { inBand: N; rho: N; ang: N } => {
    const dx = x.sub(pivot.x);
    const dy = y.sub(pivot.y);
    const rho = sqrt(dx.mul(dx).add(dy.mul(dy))).toVar();
    const a0 = atan(dy, dx);
    const ang = select(a0.lessThan(-Math.PI / 2), a0.add(Math.PI * 2), a0).toVar();
    const lo = min(uSweepRad.x, uSweepRad.y);
    const hi = max(uSweepRad.x, uSweepRad.y);
    const inBand = rho
      .greaterThanEqual(uReach.x.sub(0.01))
      .and(rho.lessThanEqual(uReach.y.add(r)))
      .and(ang.greaterThanEqual(lo.sub(0.002)))
      .and(ang.lessThanEqual(hi.add(0.002)));
    return { inBand, rho, ang };
  };

  // 1. Clear the grid
  const clearPass = Fn(() => {
    atomicStore(counts.element(instanceIndex), uint(0));
    If(instanceIndex.equal(uint(0)), () => {
      atomicStore(stats.element(1), atomicLoad(stats.element(0)));
      atomicStore(stats.element(0), uint(0));
    });
  })().compute(MAX_CELLS);

  // 2. Every live drop into its cell
  const insertPass = Fn(() => {
    const p = posR.element(instanceIndex);
    If(p.z.greaterThan(0.0), () => {
      const c = cellOf(p.x, p.y).toVar();
      const slot = atomicAdd(counts.element(c), uint(1)).toVar();
      If(slot.lessThan(uint(GRID_K)), () => {
        items.element(uint(c).mul(uint(GRID_K)).add(slot)).assign(instanceIndex);
      });
    });
  })().compute(cap);

  // 3. A drop overlapping a larger one (or an equal one listed first) gives it its volume
  const mergePass = Fn(() => {
    const i = instanceIndex;
    const p = posR.element(i).toVar();
    fate.element(i).assign(uint(0));
    If(p.z.greaterThan(0.0), () => {
      const done = int(0).toVar();
      const cx = int(floor(p.x.div(CELL_M))).toVar();
      const cy = int(floor(p.y.div(CELL_M))).toVar();
      Loop({ start: int(0), end: int(9), type: "int", condition: "<", name: "nb" }, ({ nb }: N) => {
        const gx = cx.add(nb.mod(3)).sub(1);
        const gy = cy.add(nb.div(3)).sub(1);
        If(done.equal(0).and(gx.greaterThanEqual(0)).and(gy.greaterThanEqual(0)).and(gx.lessThan(uCols)).and(gy.lessThan(uRows)), () => {
          const c = gy.mul(uCols).add(gx).toVar();
          const n = min(atomicLoad(counts.element(c)), uint(GRID_K)).toVar();
          Loop({ start: uint(0), end: n, type: "uint", condition: "<", name: "k" }, ({ k }: N) => {
            const j = items.element(uint(c).mul(uint(GRID_K)).add(k)).toVar();
            If(done.equal(0).and(j.notEqual(i)), () => {
              const q = posR.element(j).toVar();
              const dx = q.x.sub(p.x);
              const dy = q.y.sub(p.y);
              const reach = p.z.add(q.z).mul(1.05);
              const bigger = q.z.greaterThan(p.z).or(q.z.equal(p.z).and(j.lessThan(i)));
              If(q.z.greaterThan(0.0).and(dx.mul(dx).add(dy.mul(dy)).lessThan(reach.mul(reach))).and(bigger), () => {
                const rMm = p.z.mul(1000.0);
                atomicAdd(acc.element(j), uint(rMm.mul(rMm).mul(rMm).mul(VOL_SCALE)));
                fate.element(i).assign(uint(1));
                done.assign(1);
              });
            });
          });
        });
      });
    });
  })().compute(cap);

  // 4. Merged volumes in, rain landing, the forces, trails, the blade
  const movePass = Fn(() => {
    const i = instanceIndex;
    const p = posR.element(i).toVar();
    const v = vel.element(i).toVar();
    const merged = float(atomicLoad(acc.element(i))).div(VOL_SCALE).toVar(); // mm³
    atomicStore(acc.element(i), uint(0));
    If(fate.element(i).equal(uint(1)).or(uClear.greaterThan(0.5)), () => {
      p.z.assign(0.0);
    });
    If(p.z.greaterThan(0.0).and(merged.greaterThan(0.0)), () => {
      const rMm = p.z.mul(1000.0);
      p.z.assign(min(pow(rMm.mul(rMm).mul(rMm).add(merged), 1.0 / 3.0).div(1000.0), R_MAX));
    });
    // Landing in a free slot: the step's landings shared over the slots free at the last count
    If(p.z.lessThanEqual(0.0).and(uClear.lessThan(0.5)), () => {
      const free = max(float(cap).sub(float(atomicLoad(stats.element(1)))), 1.0);
      If(rand(1).lessThan(uSpawnP.div(free)), () => {
        const s = rand(2);
        // Plump multi-scale raindrops (1.1..4.2 mm landing radius) that merge into juicy hero beads
        const rLand = float(0.0011).add(pow(s, 2.2).mul(0.0031)).mul(uSize);
        p.assign(vec4(rand(3).mul(uW), rand(4).mul(uH), rLand, rand(5).mul(0.8).add(0.6)));
        v.assign(vec4(0.0));
      });
    });
    If(p.z.greaterThan(0.0), () => {
      const rMm = max(p.z.mul(1000.0), 0.2).toVar();
      const ax = uAx.toVar();
      const ay = uAy.toVar();
      If(uAir.greaterThan(0.5), () => {
        const push = float(AIR).mul(uAir).mul(uAir).div(rMm);
        // Up the glass, fanning radially outward towards the A-pillars at speed
        const side = p.x.div(uW).sub(0.5).mul(2.0);
        ax.addAssign(push.mul(side).mul(p.y.div(uH).mul(0.65).add(0.22)));
        ay.addAssign(push);
      });
      const a = sqrt(ax.mul(ax).add(ay.mul(ay))).toVar();
      // Contact-angle hysteresis: a drop already sliding needs less force to keep moving than a pinned drop needs to break loose
      const moving = v.x.mul(v.x).add(v.y.mul(v.y)).greaterThan(1e-4);
      const hold = float(PIN).mul(p.w).mul(select(moving, float(0.62), float(1.0))).div(rMm.mul(rMm));
      If(a.greaterThan(hold), () => {
        const speed = min(float(MAX_DROP_SPEED), a.sub(hold).mul(MOBILITY).mul(rMm)).toVar();
        const ux = ax.div(a);
        const uy = ay.div(a);
        // Smooth spatial meander along the drop's track instead of per-step white noise
        const wander = sin(p.y.mul(26.0).add(float(i).mul(0.73))).mul(0.14);
        const vx = ux.sub(uy.mul(wander)).mul(speed);
        const vy = uy.add(ux.mul(wander)).mul(speed);
        v.x.assign(vx);
        v.y.assign(vy);
        const px = p.x.toVar();
        const py = p.y.toVar();
        p.x.addAssign(vx.mul(uDt));
        p.y.addAssign(vy.mul(uDt));
        const moved = speed.mul(uDt);
        v.z.addAssign(moved);
        // Water left behind every few radii run: the trail, into the film; it costs the drop that volume
        const rb = p.z.mul(rand(7).mul(0.16).add(0.26));
        If(v.z.greaterThan(p.z.mul(3.0)).and(rb.greaterThan(R_TRAIL_MIN)), () => {
          v.z.assign(0.0);
          const rbMm = rb.mul(1000.0);
          const volB = rbMm.mul(rbMm).mul(rbMm);
          atomicAdd(trail.element(filmIndex(px, py)), uint(volB.mul(1000.0)));
          const rNow = p.z.mul(1000.0);
          p.z.assign(pow(max(rNow.mul(rNow).mul(rNow).sub(volB), 0.0), 1.0 / 3.0).div(1000.0));
        });
        // Stick-slip: the glass holds harder or softer as the drop meets clean or wet patches
        If(rand(8).lessThan(moved.mul(48.0)), () => {
          p.w.assign(rand(9).mul(0.75).add(0.62));
        });
      }).Else(() => {
        v.x.assign(0.0);
        v.y.assign(0.0);
      });
      // The blade: what it swept rides just ahead of it, and spills off its outer end into the unwiped corners
      If(uSweep.greaterThan(0.5), () => {
        const dir = select(uSweepRad.y.greaterThan(uSweepRad.x), float(1.0), float(-1.0));
        const carry = (pivot: N) => {
          const b = swept(p.x, p.y, pivot, p.z);
          If(b.inBand, () => {
            const lead = uSweepRad.y.add(dir.mul(float(0.012).add(p.z.div(max(b.rho, 0.05)))));
            // Near the tip the wall leaks outward along the rubber into the unwiped upper corners
            const swept4 = clamp(abs(uSweepRad.y.sub(uSweepRad.x)).div(0.07), 0.0, 2.0);
            const spill = smoothstep(uReach.y.sub(0.08), uReach.y, b.rho).mul(0.008).mul(rand(10).add(0.5)).mul(swept4);
            const rr = min(b.rho, uReach.y).add(spill);
            p.x.assign(pivot.x.add(cos(lead).mul(rr)));
            p.y.assign(pivot.y.add(sin(lead).mul(rr)));
            v.assign(vec4(0.0, 0.0, 0.0, v.w));
          });
        };
        carry(uPivA);
        If(uPivots.greaterThan(1.5), () => carry(uPivB));
      });
      // The finest residue dries; a drop off the glass is gone
      If(p.z.lessThan(R_TRAIL_MIN), () => {
        p.z.subAssign(float(0.00006).mul(uDt));
      });
      const out = p.x.lessThan(p.z.negate()).or(p.x.greaterThan(uW.add(p.z))).or(p.y.lessThan(p.z.negate())).or(p.y.greaterThan(uH.add(p.z)));
      If(p.z.lessThan(R_MIN).or(out), () => {
        p.z.assign(0.0);
      }).Else(() => {
        atomicAdd(stats.element(0), uint(1));
      });
    });
    posR.element(i).assign(p);
    vel.element(i).assign(v);
  })().compute(cap);

  // 5. The film: fine wetness, the trails, the blade's sheet and streaks
  const filmStore = storageTexture(filmTexture);
  const filmPass = Fn(() => {
    const i = instanceIndex;
    const f = film.element(i).toVar();
    const fx = int(i.mod(uint(FILM_W)));
    const fy = int(i.div(uint(FILM_W)));
    const x = float(fx).add(0.5).div(FILM_W).mul(uW);
    const y = float(fy).add(0.5).div(FILM_H).mul(uH);
    const trailMm3 = float(atomicLoad(trail.element(i))).div(1000.0);
    atomicStore(trail.element(i), uint(0));
    // A texel's share of the glass (mm²): a trail's volume spread over it as a film about 0.15 mm deep is full wetness
    const texelMm2 = uW.mul(uH).mul(1e6).div(FILM_W * FILM_H);
    const keep = TSL.exp(uAirLoss.add(0.01).mul(uDt).negate());
    f.x.assign(min(f.x.mul(keep).add(uGain.mul(uDt)).add(trailMm3.div(texelMm2.mul(0.15))), 1.0));
    // The sheet left by the blade flashes clear in a fraction of a second (clean wiped glass contrast)
    f.z.assign(f.z.mul(TSL.exp(uDt.mul(-2.8))));
    If(uSweep.greaterThan(0.5), () => {
      const wipe = (pivot: N) => {
        const b = swept(x, y, pivot, float(0.0));
        If(b.inBand.and(b.rho.lessThanEqual(uReach.y)), () => {
          // Clean wipe: clear micro-wetness completely so the swept arc stays crystal clear against unwiped corners
          const t = b.rho.sub(uReach.x).div(max(uReach.y.sub(uReach.x), 0.01));
          const band = hash12(vec2(floor(t.mul(90.0)), 3.7));
          const streak = smoothstep(float(1.0).sub(uWear.mul(0.04)), 1.0, band).mul(uWear).mul(0.5);
          f.x.assign(0.0);
          f.y.assign(fract(f.y.add(1.0 / 256.0)));
          f.z.assign(max(f.z, float(0.28)));
          f.w.assign(streak);
        });
      };
      wipe(uPivA);
      If(uPivots.greaterThan(1.5), () => wipe(uPivB));
    });
    f.w.assign(f.w.mul(TSL.exp(uDt.mul(-0.9))));
    If(uClear.greaterThan(0.5), () => {
      f.assign(vec4(0.0, f.y, 0.0, 0.0));
    });
    film.element(i).assign(f);
    textureStore(filmStore, ivec2(fx, fy), vec4(f.x, f.y.mul(256.0 / 255.0), f.z, f.w));
  })().compute(FILM_W * FILM_H);

  /*
   * The step's five passes as one dispatch. `renderer.compute(array)` records them all into a single command encoder
   * and a single compute pass, and submits once, instead of an encoder, a pass and a submit each (three's
   * WebGPUBackend beginCompute/finishCompute). Order is kept — a compute pass runs its dispatches one after the other,
   * and what one writes the next reads — which is what the chain of grid, merge, move and film needs. The array is
   * held, not built each step: three keys the pass's encoder off it.
   */
  const stepPasses = [clearPass, insertPass, mergePass, movePass, filmPass];

  // --- Drawing into the water map ---------------------------------------------------------------------------------
  const waterU: FxUniforms = { uReversed: opts.reversed, uSlopeRange: { value: opts.slopeRange } };

  // The drops: one quad each, from the state as an instanced attribute (a dead slot collapses to nothing)
  const quad = new THREE.PlaneGeometry(2, 2);
  const dropGeometry = new THREE.InstancedBufferGeometry();
  dropGeometry.index = quad.index;
  dropGeometry.setAttribute("position", quad.getAttribute("position"));
  dropGeometry.instanceCount = cap;
  const dropMaterial = nodeMaterial(new THREE.NodeMaterial(), "RAIN_GLASS_DROP", {
    blending: THREE.NoBlending,
    depthTest: true,
    depthWrite: true,
    depthFunc: THREE.LessEqualDepth,
    side: THREE.DoubleSide,
  });
  {
    const m = dropMaterial;
    const d = posR.toAttribute() as N;
    const dv = vel.toAttribute() as N;
    const sp = sqrt(dv.x.mul(dv.x).add(dv.y.mul(dv.y)));
    const k = min(sp.mul(5.0), 2.5);
    const dirV = select(sp.greaterThan(1e-4), dv.xy.div(max(sp, 1e-4)), vec2(0.0, 1.0));
    const sideV = vec2(dirV.y, dirV.x.negate());
    const q = (positionGeometry as N).xy;
    const alongV = select(q.y.greaterThan(0.0), q.y, q.y.mul(float(1.0).add(k.mul(1.85))));
    const r = min(d.z.mul(DRAW_SCALE), R_MAX * DRAW_SCALE);
    const pos = d.xy.add(sideV.mul(q.x).add(dirV.mul(alongV)).mul(r.mul(1.12)));
    m.vertexNode = flipToTexture(pos.div(vec2(uW, uH)).mul(2.0).sub(1.0));
    const vLocal = varying(vec2(q.x, alongV).mul(1.12), "vRgLocal") as N;
    const vTail = varying(float(1.0).add(k.mul(1.85)), "vRgTail") as N;
    const vHeight = varying(r.div(opts.rMax), "vRgHeight") as N;
    const vDir = varying(dirV, "vRgDir") as N;
    const vSeed = varying(d.w.mul(12.566), "vRgSeed") as N;
    m.fragmentNode = Fn(() => {
      const tail = vLocal.y.lessThan(0.0);
      const sa = select(tail, vTail, float(1.0));
      const sb = select(tail, float(1.0).div(float(1.0).add(vLocal.y.negate().div(vTail).mul(0.72))), float(1.0));
      const a = vLocal.y.div(sa).toVar();
      const b = vLocal.x.div(sb).toVar();
      // Subtle organic liquid lobe perturbation on resting/slow drops, smoothing out on sleek running rivulets
      const ang = atan(b, a);
      const wobbleAmt = float(1.0).div(vTail);
      const lobe = float(1.0).add(cos(ang.mul(2.0).add(vSeed)).mul(0.065).add(sin(ang.mul(3.0).sub(vSeed.mul(1.7))).mul(0.045)).mul(wobbleAmt));
      const d2 = a.mul(a).add(b.mul(b)).div(lobe.mul(lobe)).toVar();
      Discard(d2.greaterThanEqual(1.0).or(vHeight.lessThanEqual(0.0)));
      // Spherical-cap meniscus dome: smooth crown, steep refracting rim, soft edge AA
      const dome = sqrt(max(float(0.0), float(1.0).sub(d2)));
      const edgeAA = smoothstep(float(1.0), float(0.86), d2);
      const h = vHeight.mul(0.76).mul(dome).mul(edgeAA);
      const invDome = float(1.0).div(sqrt(max(float(0.16), float(1.0).sub(d2))));
      const local = vec2(b.div(sb), a.div(sa)).mul(invDome.mul(-0.78));
      const side = vec2(vDir.y, vDir.x.negate());
      return writeWater(m, waterU, h, side.mul(local.x).add(vDir.mul(local.y)));
    })();
  }
  const dropMesh = new THREE.Mesh(dropGeometry, dropMaterial);
  dropMesh.frustumCulled = false;

  // Sparse, crisp fine beads in unwiped wet zones (no high-frequency static/sand across the glass)
  const microMaterial = nodeMaterial(new THREE.NodeMaterial(), "RAIN_GLASS_FILM", {
    blending: THREE.NoBlending,
    depthTest: true,
    depthWrite: true,
    depthFunc: THREE.LessEqualDepth,
  });
  {
    const m = microMaterial;
    const wetT = texture(filmTexture) as N;
    m.vertexNode = vec4((positionGeometry as N).xy, 0.0, 1.0);
    const extent = vec2(uW, uH);
    const bead = (p: N, cellM: number, salt: number, share: number): N => {
      const cell = floor(p.div(cellM)).toVar();
      const wg = wetT.sample(cell.add(0.5).mul(cellM).div(extent)).rg.toVar();
      const gen = floor(wg.y.mul(255.0).add(0.5));
      const seed = cell.add(vec2(gen.mul(17.13).add(salt), gen.mul(31.71).sub(salt))).toVar();
      const present = hash12(seed).lessThanEqual(wg.x.mul(share));
      const r = float(cellM).mul(float(0.16).add(hash12(seed.add(7.7)).mul(0.22))).mul(float(0.7).add(wg.x.mul(0.3))).toVar();
      const jitter = vec2(hash12(seed.add(3.1)), hash12(seed.add(11.3))).sub(0.5);
      const c = cell.add(0.5).add(jitter.mul(float(1.0).sub(r.mul(2.0).div(cellM)))).mul(cellM);
      const dd = p.sub(c).div(r).toVar();
      const d2 = dot(dd, dd).toVar();
      const dome = sqrt(max(float(0.0), float(1.0).sub(d2)));
      const invDome = float(1.0).div(sqrt(max(float(0.18), float(1.0).sub(d2))));
      return select(
        present.and(d2.lessThan(1.0)),
        vec3(r.div(opts.rMax).mul(0.72).mul(dome).mul(smoothstep(float(1.0), float(0.84), d2)), dd.mul(invDome.mul(-0.76))),
        vec3(0.0)
      );
    };
    m.fragmentNode = Fn(() => {
      const p = screenUV.mul(extent).toVar();
      const ws = wetT.sample(screenUV).toVar();
      // Two well-spaced pearl grids so clear glass remains visible between beads
      const a = bead(p, 0.016, 0.0, 0.34).toVar();
      const b = bead(p.add(0.0063), 0.028, 51.7, 0.26).toVar();
      const beads = select(a.x.greaterThanEqual(b.x), a, b).toVar();
      // Smooth faint sheen only on worn-blade streaks (no pixelated high-frequency hash ripple)
      const sheetH = ws.w.mul(0.005).toVar();
      const sheet = vec3(sheetH, vec2(0.0, ws.w.mul(0.05)));
      const w = select(beads.x.greaterThanEqual(sheetH), beads, sheet).toVar();
      Discard(w.x.lessThanEqual(0.003));
      return writeWater(m, waterU, w.x, w.yz);
    })();
  }
  const tri = new THREE.BufferGeometry();
  tri.setAttribute("position", new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
  const microMesh = new THREE.Mesh(tri, microMaterial);
  microMesh.frustumCulled = false;

  let stepNo = 0;
  let clearNext = true;
  return {
    capacity: cap,
    meshes: [dropMesh, microMesh],
    resize(width: number, height: number): void {
      uW.value = Math.max(0.05, width);
      uH.value = Math.max(0.05, height);
      // A glass larger than the grid holds is merged on the grid's share of it (the drops beyond still move)
      let cols = Math.max(1, Math.ceil(uW.value / CELL_M));
      let rows = Math.max(1, Math.ceil(uH.value / CELL_M));
      while (cols * rows > MAX_CELLS) {
        cols = Math.ceil(cols * 0.9);
        rows = Math.ceil(rows * 0.9);
      }
      uCols.value = cols;
      uRows.value = rows;
      clearNext = true;
    },
    clear(): void {
      clearNext = true;
    },
    step(r: unknown, s: RainGlassStep): void {
      const gpu = r as unknown as THREE.WebGPURenderer;
      uDt.value = s.dt;
      uSeed.value = ++stepNo & 0x3fffffff;
      uSpawnP.value = s.rate * s.dt;
      uSize.value = s.sizeScale;
      uAx.value = s.ax;
      uAy.value = s.ay;
      uAir.value = s.airMs;
      uGain.value = s.wetGain;
      uAirLoss.value = s.airLoss;
      uWear.value = s.wear;
      uClear.value = clearNext ? 1 : 0;
      clearNext = false;
      const sw = s.sweep;
      uSweep.value = sw && Math.abs(sw.toDeg - sw.fromDeg) > 1e-5 ? 1 : 0;
      if (sw) {
        uPivots.value = sw.pivots.length;
        uPivA.value.set(sw.pivots[0][0], sw.pivots[0][1]);
        if (sw.pivots[1]) uPivB.value.set(sw.pivots[1][0], sw.pivots[1][1]);
        uReach.value.set(sw.inner, sw.outer);
        uSweepRad.value.set(THREE.MathUtils.degToRad(sw.fromDeg), THREE.MathUtils.degToRad(sw.toDeg));
      }
      void gpu.compute(stepPasses);
    },
    dispose(): void {
      dropGeometry.dispose();
      dropMaterial.dispose();
      microMaterial.dispose();
      tri.dispose();
      filmTexture.dispose();
      quad.dispose();
    },
  };
}
