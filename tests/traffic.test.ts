// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from "node:assert/strict";
import { test } from "node:test";
import { Color, InstancedMesh, Matrix4, Scene } from "three";
import { createTraffic } from "../src/lib/world/traffic";
import { createGoogleBackdrop, type BackdropOptions } from "../src/lib/world/google-3d-tiles";

function street(oneway: boolean) {
  return {
    nodes: { a: { x: -600, y: 1, z: 0 }, b: { x: 600, y: 1, z: 0 } },
    edges: [{ a: "a", b: "b", width: 8, oneway }],
  };
}
const zero = { x: 0, y: 0, z: 0 };

function ready(oneway: boolean) {
  const scene = new Scene();
  const traffic = createTraffic(scene, street(oneway));
  function sample(t = 0, origin = zero, density = 1) {
    traffic.update(t, zero, origin, density);
    const out: Matrix4[] = [];
    for (const mesh of scene.children) {
      assert.ok(mesh instanceof InstancedMesh);
      for (let i = 0; i < mesh.count; i++) {
        const matrix = new Matrix4();
        mesh.getMatrixAt(i, matrix);
        out.push(matrix);
      }
    }
    return out.map(matrix => matrix.elements);
  }
  return { scene, traffic, sample };
}

test("cars use India's left lanes, respect one-way roads and move along local -Z", () => {
  const east = ready(true);
  const before = east.sample();
  const after = east.sample(100);
  assert.ok(before.length > 0);
  before.forEach((m, i) => {
    assert.equal(m[14], -2);
    assert.equal(m[8], -1);
    assert.ok(after[i][12] > m[12]);
  });
  east.traffic.dispose();
  const both = ready(false);
  const directions = both.sample();
  assert.ok(directions.some(m => m[8] === 1));
  assert.ok(directions.some(m => m[8] === -1));
  assert.ok(directions.every(m => m[14] === 2 * m[8]));
  both.traffic.dispose();
});

test("traffic is repeatable, shifts with the floating origin and honors the draw budget", () => {
  const a = ready(false), b = ready(false);
  const before = a.sample();
  assert.deepEqual(before, b.sample());
  const origin = { x: 2000, y: 5, z: -3000 };
  a.sample(0, origin).forEach((m, i) => {
    for (const [j, shift] of [origin.x, origin.y, origin.z].entries()) {
      assert.ok(Math.abs(m[12 + j] + shift - before[i][12 + j]) < 0.001);
    }
  });
  assert.ok(a.sample(100, zero, 0.25).length <= 5);
  assert.equal(a.sample(200, zero, 0).length, 0);
  a.traffic.dispose();
  b.traffic.dispose();
  assert.equal(a.scene.children.length, 0);
});

test("synthetic and disabled backdrops return before loading any external renderer", async () => {
  const disabled = { enabled: false, synthetic: false } as BackdropOptions;
  const fixture = { enabled: true, synthetic: true } as BackdropOptions;
  assert.equal(await createGoogleBackdrop(disabled), null);
  assert.equal(await createGoogleBackdrop(fixture), null);
});

test("procedural traffic shares three draws with independent paint, grounded wheels and an open auto", () => {
  const {scene, traffic, sample} = ready(false);
  sample();
  assert.equal(scene.children.length,3);
  const paints = new Set<number>();
  for (const mesh of scene.children as InstancedMesh[]) {
    const auto = mesh.name === 'Traffic_Auto';
    const {position,paintMask} = mesh.geometry.attributes;
    assert.equal(position.count,paintMask.count);
    assert.ok(position.count/3 < 1300);
    const contacts = new Set<string>();
    for (let i=0;i<position.count;i++) {
      if (position.getY(i)<.001)
        contacts.add([Math.round(position.getX(i)),Math.sign(position.getZ(i))].join(','));
    }
    assert.equal(contacts.size,auto ? 3 : 4);
    assert.equal(contacts.has('0,-1'),auto);
    for (let i=0;i<mesh.count;i++) {
      const paint = new Color();
      mesh.getColorAt(i,paint);
      paints.add(paint.getHex());
    }
  }
  assert.ok(paints.size>2);
  traffic.dispose();
});

test("cars keep a following gap across short edges and changes of traffic cell", () => {
  const nodes: Record<string, typeof zero> = {}, edges = [];
  for (let i=0;i<351;i++) {
    nodes[i] = {x:i*5-800,y:1,z:0};
    if (i) edges.push({a:String(i-1),b:String(i),width:5.5,oneway:true});
  }
  const scene = new Scene(), traffic = createTraffic(scene,{nodes,edges});
  const matrix = new Matrix4();
  for (let tick=0;tick<360;tick++) {
    traffic.update(tick*100,{x:tick,y:1,z:0},zero,1);
    const positions = [];
    for (const mesh of scene.children as InstancedMesh[]) for (let i=0;i<mesh.count;i++) {
      mesh.getMatrixAt(i,matrix);
      assert.equal(matrix.elements[14],0);
      positions.push(matrix.elements[12]);
    }
    positions.sort((a,b)=>a-b);
    assert.ok(positions.length>=10);
    for (let i=1;i<positions.length;i++) assert.ok(positions[i]-positions[i-1] >= 5.39);
  }
  traffic.dispose();
});
