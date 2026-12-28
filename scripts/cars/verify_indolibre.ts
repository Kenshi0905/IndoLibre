/** Smoke-test both generated models through Three's actual GLB importer. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "meshoptimizer";
import { cleanPortedCarMaterial } from "../../src/lib/render/ported-car-materials";
import { prepareCar } from "../../src/lib/world/scene-assets";
import { finishCar } from "../../src/lib/world/vehicle-lighting";
import type { WheelPoses } from "../../src/lib/world/drive-protocol";

async function run() {
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  for (const id of ["liana", "lc-gt3"] as const) {
    const path = join(process.argv[2] ?? "public/cars", id, "model", id + ".glb");
    const bytes = readFileSync(path);
    const { scene } = await loader.parseAsync(new Uint8Array(bytes).buffer, "");
    const car = scene.getObjectByName("CAR");
    assert(car && car.getObjectByName("BODY") && car.getObjectByName("STEER"));
    const materials = new Set<THREE.Material>();
    car.traverse(node => {
      if (!(node as THREE.Mesh).isMesh) return;
      const mesh = node as THREE.Mesh;
      const material = mesh.material;
      assert(!Array.isArray(material));
      mesh.material = cleanPortedCarMaterial(material);
      materials.add(mesh.material);
      assert(mesh.geometry.attributes.normal);
    });
    for (const side of ["RF","LF","RR","LR"]) {
      const name = "WHEEL_" + side;
      const hub = car.getObjectByName(name);
      assert(hub);
      assert(hub.position.distanceTo(new THREE.Vector3().fromArray(car.userData.wheelCentres[name])) < 1e-5);
      for (const suffix of ["_TYRE", "_RIM"]) {
        const mesh = hub.getObjectByName(name + suffix) as THREE.Mesh;
        assert(mesh?.isMesh);
        assert.equal(mesh.parent, hub);
        if (suffix === "_TYRE") {
          const box = new THREE.Box3().setFromObject(mesh);
          assert(Math.abs(box.min.y) < .00001);
          assert(Math.abs(box.max.y/2 - car.userData.tyreRadius[side]) < .00001);
        }
      }
    }
    assert(Object.keys(car.userData.cameras).length >= 6);
    const animate = prepareCar(scene);
    const finish = finishCar(scene, id);
    const corners: WheelPoses = [[1, -.24, -.03], [2, -.19, .02], [3, 0, -.02], [4, .001, .03]];
    animate(.3, 0, 0, corners);
    finish.update(true, 0, false, true, corners);
    assert(scene.getObjectByName("Reverse lamps")?.visible && !finish.brakeLights);
    for (const [i, side] of ["RF", "LF", "RR", "LR"].entries()) {
      const name = "WHEEL_" + side;
      const hub: THREE.Object3D = car.getObjectByName(name)!;
      const [spin, yaw, height] = corners[i];
      assert.equal(hub.rotation.y, yaw);
      assert(Math.abs(hub.position.y - car.userData.tyreRadius[side] - height) < 1e-5);
      for (const suffix of ["_RIM", "_TYRE", "_DISC"])
        assert.equal(hub.getObjectByName(name + suffix)!.rotation.x, spin);
    }
    animate(0, 0);
    finish.update(false, 1);
    assert(!scene.getObjectByName("Reverse lamps")?.visible && finish.brakeLights);
    assert(Math.abs(car.getObjectByName("WHEEL_RF")!.position.y - car.userData.tyreRadius.RF) < 1e-5);
    console.log(id, "loaded with", materials.size, "materials and four independent wheels");
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
