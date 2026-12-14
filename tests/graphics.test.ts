// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from "node:assert/strict";
import { test } from "node:test";
import * as T from "three";
import { Geodetic, radians } from "@takram/three-geospatial";
import { cuttackSkyFrame, sunAt } from "../src/lib/world/city-sky";
import { StreetLighting } from "../src/lib/world/vehicle-lighting";
import { project } from "../src/lib/world/geo-projection";
import { WorldQuality, worldPlan } from "../src/lib/world/quality";
import { planAt } from "../src/lib/render/adaptive-quality";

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
  mesh.visible = false;
  streets.update(false, props, car);
  mesh.visible = true;
  streets.update(false, props, car);
  assert.ok(!glow.visible && lights.every(light => !light.visible));
});
