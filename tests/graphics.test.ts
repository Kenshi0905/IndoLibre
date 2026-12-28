// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from "node:assert/strict";
import { test } from "node:test";
import * as T from "three";
import { Geodetic, radians } from "@takram/three-geospatial";
import { aerialDensity, cuttackSkyFrame, preferPostAA, streetOcclusion, sunAt, useSkyLight, shutterPrototype, warmupSurfaces } from "../src/lib/world/city-sky";
import { cityPixelRatio, cockpitSeat, snapShadowTarget, sunShadow } from "../src/lib/world/renderer";
import { styleFacades } from "../src/lib/world/surface-detail";
import { hdSurface } from "../src/lib/world/hd-material";
import { surfaces, updateNightSurfaces } from "../src/lib/world/scene-assets";
import { finishCar, StreetLighting } from "../src/lib/world/vehicle-lighting";
import { project, TILE_SIZE } from "../src/lib/world/geo-projection";
import { WorldQuality, worldPlan } from "../src/lib/world/quality";
import { planAt } from "../src/lib/render/adaptive-quality";

test("shared-memory city rendering uses a single-sample HDR buffer with post-processing AA", () => {
  for (const name of ["AMD Radeon(TM) Graphics", "AMD Radeon 780M Graphics", "Intel(R) Iris(R) Xe Graphics"])
    assert.ok(preferPostAA(name));
  for (const name of ["AMD Radeon RX 7800 XT", "NVIDIA GeForce RTX", "WebKit WebGL", null])
    assert.equal(preferPostAA(name), false);
  const high=worldPlan(planAt("high",1,0),0,false,1);
  assert.equal(cityPixelRatio(high,true,1920,1080),2/3);
  assert.equal(cityPixelRatio({...high,quality:'medium'},true,1920,1080),1024/1920);
  assert.equal(cityPixelRatio({...high,quality:'medium'},true,1280,720),.8);
  assert.equal(cityPixelRatio(high,true,1280,720),1);
  assert.equal(cityPixelRatio(high,false,1920,1080),1);
  assert.equal(cityPixelRatio({...high,ultra:true},true,1920,1080),1);
  assert.equal(sunShadow(high,true).size,1280);
  const laptop = new WorldQuality({touch:false,sharedMemory:true,quality:'high'}).plan;
  assert.deepEqual([laptop.tileRadius,laptop.lodBias,laptop.propDensity],[2,0,1]);
  assert.equal(new WorldQuality({touch:false,sharedMemory:true,compactSkyline:true,quality:'medium'}).plan.tileRadius,3);
  assert.equal(new WorldQuality({touch:false,sharedMemory:true,quality:'ultra'}).plan.tileRadius,3);
});

function drive(options: ConstructorParameters<typeof WorldQuality>[0], gpuMs?: number) {
  const quality = new WorldQuality(options);
  // The uncapped display samples distinguish a 60 Hz phone slowing to 25 fps
  // after loading from one whose display has always run at a lower rate.
  for (let t = 0; t < 2_000; t += 16) quality.frame(t, false);
  const steps: { at: number; plan: typeof quality.plan }[] = [];
  for (let t = 2_000; t < 100_000; t += 40) {
    const previous = quality.plan;
    quality.frame(t, true, gpuMs);
    if (quality.plan !== previous) steps.push({ at: t, plan: quality.plan });
  }
  return { quality, steps };
}

test("reflection step-down keeps the current sky lighting without a new bake or stale hour", () => {
  for (const time of ["morning", "noon", "golden", "night"] as const) {
    assert.equal(useSkyLight(true, true, time), true);
    assert.equal(useSkyLight(true, false, time, time), true);
    assert.equal(useSkyLight(true, false, time), false);
    assert.equal(useSkyLight(true, false, time, time === "golden" ? "night" : "golden"), false);
    assert.equal(useSkyLight(false, true, time, time), false);
  }
});

test("mobile uses the native warm-up, three slow windows, cooldown and resolution floor", () => {
  const { quality, steps } = drive({ touch: true, minScale: 0.8 });
  assert.equal(steps[0].at, 25_000);
  assert.equal(steps[1].at, 33_000);
  assert.equal(steps[0].plan.trafficDensity, 0.5);
  assert.equal(steps[1].plan.tileRadius, 2);
  assert.deepEqual([...new Set(steps.map(({ plan }) => plan.renderScale))], [1, 0.85, 0.8]);
  assert.equal(quality.plan.tileRadius, 1);
  assert.equal(quality.plan.lodBias, 1);
  assert.equal(quality.plan.trafficDensity, 0);
  assert.equal(quality.plan.sharpLow, true);
  for (let t = 100_000; t < 160_000; t += 16) quality.frame(t, true);
  assert.equal(quality.plan.tileRadius, 1);
});

test("CPU-bound desktop sheds scenery before resolution and recovers in reverse", () => {
  const { quality } = drive({ touch: false }, 2);
  assert.equal(quality.plan.pixelRatio, 1);
  assert.equal(quality.plan.lodBias, 1);
  assert.equal(quality.plan.tileRadius, 1);
  for (let t = 100_000; t < 260_000; t += 16) quality.frame(t, true, 2);
  assert.equal(quality.plan.tileRadius, 3);
  assert.equal(quality.plan.lodBias, 0);
  assert.equal(quality.plan.trafficDensity, 1);
});

test("desktop retains native resolution steps and leaves manual settings alone", () => {
  const { steps } = drive({ touch: false }, 15);
  const scales = [...new Set(steps.map(({ plan }) => plan.renderScale))];
  assert.deepEqual(scales, [1, 0.85, 0.7]);
  assert.ok(steps.every(({ at, plan }) => at >= 47_000 || plan.renderScale === 1));
  assert.deepEqual(drive({ touch: false, automatic: false }).steps, []);
  const plan = worldPlan(planAt("low", 1, 0), 0, true, 3);
  assert.equal(plan.pixelRatio, 1);
  assert.equal(plan.tileRadius, 2);
});

test("drawing caps work independently of the input/physics loop", () => {
  for (const capFps of [30, 60, 90, 120]) {
    const quality = new WorldQuality({ touch: false, capFps });
    let rendered = 0;
    for (let i = 0; i < 1200; i++) {
      if (quality.frame(i * 1000 / 120, true)) rendered++;
    }
    assert.ok(Math.abs(rendered - 10 * capFps) <= 1, String(rendered));
  }
});

test("a slow first frame after a pause does not count as sustained overload", () => {
  const quality = new WorldQuality({ touch: false });
  const start = quality.plan;
  for (let t = 0; t < 22_200; t += 20) quality.frame(t, true);
  for (let t = 22_200; t < 24_300; t += 50) quality.frame(t, true);
  quality.frame(24_300, false);
  for (let t = 34_000; t < 40_000; t += 50) quality.frame(t, true);
  assert.equal(quality.plan, start);
  quality.frame(40_000, true);
  assert.notEqual(quality.plan, start);
});

test("previous-generation Intel devices follow the upstream gentle-start policy", () => {
  const gl = {
    isContextLost: () => false,
    getExtension: () => null,
    getParameter: () => "ANGLE (Intel(R) UHD Graphics 620)",
  } as unknown as WebGLRenderingContext;
  const quality = new WorldQuality({ touch: false, gl });
  assert.equal(quality.plan.quality, "low");
  assert.equal(quality.plan.renderScale, 1);
  assert.equal(quality.plan.tileRadius, 2);
});

test("the atmosphere follows the city's east/up/south frame and the sun crosses the horizon at night", () => {
  const frame = cuttackSkyFrame();
  for (const [lat, lon, alt] of [[20.42, 85.8, 4], [20.515, 85.945, 53]]) {
    const world = project(lat, lon, alt);
    const actual = new T.Vector3(world.x, world.y, world.z).applyMatrix4(frame);
    const ecef = new Geodetic(radians(lon), radians(lat), alt).toECEF();
    assert.ok(actual.distanceTo(ecef) < 0.001);
  }
  const morning = sunAt("morning"), noon = sunAt("noon"), sunset = sunAt("golden");
  assert.ok(morning.x > 0 && sunset.x < 0);
  assert.ok(noon.y > morning.y && morning.y > sunset.y && sunset.y > 0);
  assert.ok(sunAt("night").y < 0);
});

test("aerial haze covers each adaptive tile boundary and preserves near detail", () => {
  for (const time of ["morning", "noon", "golden", "night"] as const) {
    for (const radius of [1, 2, 3] as const) {
      const density = aerialDensity(time, radius);
      const visibility = (metres: number) => Math.exp(-Math.pow(density * metres, 2));
      assert.ok(visibility(radius * TILE_SIZE) < 0.02);
      assert.ok(visibility(50) > 0.95);
    }
  }
});

test("the sun shadow budget adapts and the frustum stays on the absolute texel grid", () => {
  const plan = worldPlan(planAt("high", 1, 0), 0, false, 1);
  const { size, extent } = sunShadow(plan);
  assert.ok(size > sunShadow({ ...plan, shadows: "half" }).size);
  assert.ok(size < sunShadow({ ...plan, ultra: true }).size);
  assert.equal(sunShadow({ ...plan, shadows: "off" }).size, 0);
  const sun = sunAt("golden");
  const point = new T.Vector3(6932, -18, -2388);
  const step = 2 * extent / size;
  const x = new T.Vector3(0, 1, 0).cross(sun).normalize();
  const y = sun.clone().cross(x).normalize();
  const target = point.clone();
  snapShadowTarget(target, sun, step);
  assert.ok(target.distanceTo(point) < step);
  for (const axis of [x, y]) {
    const texels = target.dot(axis) / step;
    assert.ok(Math.abs(texels - Math.round(texels)) < 1e-8);
  }
});

test("street occlusion runs only inside the full desktop HDR budget", () => {
  const pixels = 1920 * 1080;
  const high = worldPlan(planAt("high", 1, 0), 0, false, 1);
  assert.ok(streetOcclusion(high, pixels));
  for (const patch of [{ ao: false }, { msaa: false }, { shadows: "half" }, { lodBias: 1 }] as const) {
    assert.equal(streetOcclusion({ ...high, ...patch }, pixels), false);
  }
  assert.equal(streetOcclusion(high, 3840 * 2160), false);
  for (const quality of ["low", "medium", "high"] as const) {
    const plan = worldPlan(planAt(quality, 1, 0, { touch: true }), 0, false, 1);
    assert.equal(streetOcclusion(plan, pixels), false);
  }
});

test("right-hand drive cameras rotate with the body and stay in their seats across rebases", () => {
  const model = new T.Group(), rig = new T.Group(), camera = new T.PerspectiveCamera();
  model.name = "CAR";
  rig.rotation.set(.07, .92, -.04);
  for (const height of [1.239, .998]) {
    model.userData.cameras = { cockpit: { pos: [-.35, height, -.28], pitchDeg: -3, fov: 72 } };
    const seat = cockpitSeat(model);
    for (const origin of [0, -2500, 3500]) {
      rig.position.set(2812 + origin, -9, 3309 + origin);
      seat(camera, rig);
      const local = rig.worldToLocal(camera.position.clone());
      assert.ok(local.distanceTo(new T.Vector3(.35, height, .28)) < 1e-9);
      const direction = camera.getWorldDirection(new T.Vector3()).applyQuaternion(rig.quaternion.clone().invert());
      assert.ok(Math.abs(direction.y - Math.sin(-Math.PI / 60)) < 1e-9 && direction.z < -.99);
      assert.equal(camera.fov, 72);
    }
  }
});

test("a clipped building retains its facade seed between tiles and material batches", () => {
  function wall(id: number, p = new T.Float32BufferAttribute([0,0,0, 1,0,0, 0,1,0], 3)) {
    const geometry = new T.BufferGeometry().setAttribute("position", p);
    geometry.setIndex([0,1,2]);
    const mesh = new T.Mesh(geometry);
    mesh.userData.buildingSpanData = btoa(String.fromCharCode(id*2,0,1));
    assert.ok(styleFacades(mesh));
    return geometry.getAttribute("ilFacadeSeed");
  }
  const a = wall(13), b = wall(13), c = wall(17);
  assert.equal(a.array.byteLength,3);
  assert.equal(a.getX(0),a.getX(2));
  assert.deepEqual(a.array,b.array);
  assert.notEqual(a.getX(1),c.getX(1));
  const shared = new T.Float32BufferAttribute([0,0,0, 1,0,0, 0,1,0],3);
  assert.equal(wall(13,shared),wall(13,shared));
  const joined = new T.Mesh(new T.BufferGeometry().setAttribute("position",shared));
  joined.geometry.setIndex([0,1,2, 2,1,0]);
  joined.userData.buildingSpanData = btoa(String.fromCharCode(26,0,1, 8,0,1));
  assert.ok(styleFacades(joined));
  assert.equal(joined.geometry.index,null);
  const split = joined.geometry.getAttribute("ilFacadeSeed");
  assert.equal(split.getX(2),a.getX(0));
  assert.equal(split.getX(3),c.getX(0));
  assert.equal(wall(13,shared).getX(2),a.getX(0));
});

test("lit stadium fixtures use the same selective bloom layer as street lights", () => {
  const flood = new T.Mesh(new T.PlaneGeometry(), new T.MeshStandardMaterial());
  flood.name = "Landmark_Stadium_Flood";
  flood.material.userData.nightEmissive = { day: 0, night: 4 };
  surfaces(flood);
  assert.equal(flood.material.emissiveIntensity,0);
  assert.ok(flood.layers.isEnabled(13));
  updateNightSurfaces(flood,true);
  assert.equal(flood.material.emissiveIntensity,4);
});

test("river warmup includes both normal layouts and releases the shared map after the last user", () => {
  const group = warmupSurfaces();
  const [shop,near,far] = group.children as T.Mesh<T.BufferGeometry,T.MeshStandardMaterial>[];
  assert.equal(group.parent,null);
  assert.equal(group.children.length,3);
  assert.equal(near.material.customProgramCacheKey(),"cuttack-pbr-river");
  assert.equal(far.material.customProgramCacheKey(),near.material.customProgramCacheKey());
  assert.ok(near.geometry.getAttribute("normal"));
  assert.ok(!far.geometry.getAttribute("normal"));
  assert.equal(near.material.flatShading,false);
  assert.equal(far.material.flatShading,true);
  assert.ok(near.material.normalMap);
  assert.equal(near.material.normalMap,far.material.normalMap);
  let released=0;
  near.material.normalMap.addEventListener("dispose",()=>released++);
  shop.material.dispose();
  near.material.dispose();
  assert.equal(released,0);
  far.material.dispose();
  assert.equal(released,1);
  for (const mesh of group.children as T.Mesh[]) mesh.geometry.dispose();
});

test("shopfront warmup uses the same two-sided, flat shader as position-only shutter tiles", () => {
  const sample = shutterPrototype();
  const steel = new T.MeshStandardMaterial({side:T.DoubleSide, flatShading:true});
  hdSurface(steel,"shutter",false);
  assert.equal(sample.parent,null);
  assert.equal(sample.material.customProgramCacheKey(),steel.customProgramCacheKey());
  assert.equal(sample.material.flatShading,true);
  assert.equal(sample.material.side,steel.side);
  assert.deepEqual(Object.keys(sample.geometry.attributes),["position"]);
  assert.equal(sample.receiveShadow,true);
  sample.geometry.dispose();
  sample.material.dispose();
  steel.dispose();
});

test("shutters use screened metal ribs and varied window channels stay in register", () => {
  function compile(material: T.MeshStandardMaterial) {
    const shader = { ...T.ShaderLib.standard, uniforms: {} } as T.WebGLProgramParametersWithUniforms;
    material.onBeforeCompile(shader, {} as T.WebGLRenderer);
    return shader;
  }
  const steel = new T.MeshStandardMaterial(), wall = new T.MeshStandardMaterial();
  hdSurface(steel,"shutter",false);
  const shutter = compile(steel);
  assert.ok(steel.metalness > .5 && steel.roughness < .5);
  assert.match(shutter.fragmentShader,/fwidth\(slat\)/);
  assert.match(shutter.fragmentShader,/#include <lights_fragment_maps>/);
  hdSurface(wall,"balcony",false,true,true);
  const facade = compile(wall);
  assert.match(facade.vertexShader,/vMapUv \+= shift/);
  assert.match(facade.vertexShader,/vRoughnessMapUv \+= shift/);
  assert.match(facade.vertexShader,/vNormalMapUv \+= shift/);
  assert.match(facade.fragmentShader,/ilPaint\.a/);
  assert.match(facade.fragmentShader,/ilPacked\.a/);
  steel.dispose();
  wall.dispose();
});

test("car paint, tinted glass, brakes and light selection survive both lighting budgets", () => {
  for (const id of ["liana", "lc-gt3"] as const) {
    const model = new T.Group();
    for (const z of [-1.28, 1.28]) {
      const hub = new T.Group();
      hub.name = z > 0 ? "WHEEL_RF" : "WHEEL_RR";
      hub.position.set(.8, .31, z);
      model.add(hub);
    }
    const [paint, glass, disc, front, back] = ["Carpaint", "Window_Glass", "Brake_Disc", "Headlight", "Taillight"]
      .map(name => new T.Mesh(new T.PlaneGeometry(), new T.MeshStandardMaterial({ name })));
    glass.material.opacity = .87;
    glass.material.transparent = true;
    model.add(paint, glass, disc, front, back);
    const finish = finishCar(model, id);
    assert.ok(paint.material instanceof T.MeshPhysicalMaterial && paint.material.clearcoat > .5);
    assert.ok(paint.material.vertexColors && paint.geometry.hasAttribute("color"));
    assert.ok(glass.material instanceof T.MeshPhysicalMaterial && glass.material.roughness < .1);
    assert.equal(glass.material.opacity, .87);
    assert.ok(disc.material.metalness > .8);
    assert.ok(model.getObjectByName("Tyre ground contact"));
    assert.ok(front.layers.isEnabled(13) && back.layers.isEnabled(13) && !paint.layers.isEnabled(13));
    const beams = () => model.getObjectByName("Dipped beams")!.children.filter(p => p instanceof T.SpotLight && p.visible);
    finish.update(true, 0);
    assert.ok(finish.headlights && !finish.brakeLights && beams().length === 2);
    const idle = back.material.emissiveIntensity;
    finish.update(true, .7, true);
    assert.ok(finish.brakeLights && back.material.emissiveIntensity > idle);
    assert.equal(beams().length, 1);
    assert.equal(beams()[0].position.x, 0);
    finish.update(false, 0);
    assert.ok(!finish.headlights && !finish.brakeLights && back.material.emissiveIntensity < idle);
  }
});

test("a split streetlight lens produces one pool of light, follows rebases and resets while hidden", () => {
  const scene = new T.Scene();
  const streets = new StreetLighting(scene);
  const mesh = new T.Mesh(new T.PlaneGeometry(.57, .34).rotateX(Math.PI / 2));
  mesh.name = "Prop_3_Light";
  mesh.position.set(0.5, 7, 0.5); // Triangle centroids sit either side of a metre boundary.
  const tile = new T.Group();
  tile.add(mesh);
  scene.add(tile);
  const props = new Map([[mesh, 0.875]]);
  const car = new T.Vector3();
  const lights = scene.children.filter((node): node is T.PointLight => node instanceof T.PointLight);
  streets.update(true, props, car);
  const glow = mesh.getObjectByName("Optical glow") as T.Points;
  assert.equal(glow.geometry.getAttribute("position").count, 1);
  assert.equal(lights.filter(light => light.intensity > 0).length, 1);
  assert.equal(lights[0].position.x, 0.5);
  tile.position.x = car.x = -500;
  streets.update(true, props, car);
  assert.equal(lights[0].position.x, -499.5);
  streets.update(true, props, car, false);
  assert.ok(glow.visible && lights.every(light => !light.visible));
  mesh.visible = false;
  streets.update(false, props, car);
  mesh.visible = true;
  streets.update(false, props, car);
  assert.ok(!glow.visible && lights.every(light => !light.visible));
});
