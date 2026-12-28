// SPDX-License-Identifier: AGPL-3.0-or-later
import type { XYZ } from './geo-projection';
import type { Spawn } from './drive-protocol';
export interface Graph {
  nodes: Record<string, XYZ>;
  edges: { a: string; b: string; oneway: boolean; width: number; name: string }[];
}
export type Point = { x: number; z: number };
const d2 = (a: Point, b: Point) => (a.x - b.x) ** 2 + (a.z - b.z) ** 2;

/** North-up overview and a heading marker. Keep full-city drawing off the per-frame path. */
export class NavigatorMap {
  private graph: Graph;
  private canvas: HTMLCanvasElement;
  private atlas: HTMLCanvasElement;
  private scale = 1;
  private x = 0;
  private z = 0;
  private dest?: Point;
  private route: Point[] = [];
  constructor(canvas: HTMLCanvasElement, graph: Graph) {
    this.canvas = canvas;
    this.graph = graph;
    this.atlas = document.createElement('canvas');
    const a = this.atlas;
    a.width = a.height = 800;
    let minX = Infinity,
      minZ = Infinity,
      maxX = -Infinity,
      maxZ = -Infinity;
    for (const { x, z } of Object.values(graph.nodes)) {
      minX = Math.min(x, minX);
      maxX = Math.max(x, maxX);
      minZ = Math.min(z, minZ);
      maxZ = Math.max(z, maxZ);
    }
    this.x = (minX + maxX) / 2;
    this.z = (minZ + maxZ) / 2;
    this.scale = 720 / Math.max(1, maxX - minX, maxZ - minZ);
    const ctx = a.getContext('2d')!;
    ctx.translate(400, 400);
    ctx.scale(this.scale, this.scale);
    ctx.translate(-this.x, -this.z);
    ctx.lineCap = 'round';
    for (const wide of [false, true]) {
      ctx.beginPath();
      for (const e of graph.edges) {
        if (e.width >= 8.5 !== wide) continue;
        const p = graph.nodes[e.a],
          q = graph.nodes[e.b];
        ctx.moveTo(p.x, p.z);
        ctx.lineTo(q.x, q.z);
      }
      ctx.strokeStyle = wide ? '#ccd8d2' : '#647879';
      ctx.lineWidth = (wide ? 10 : 4) / this.scale;
      ctx.stroke();
    }
  }
  private nearest(p: Point) {
    let id = '',
      min = Infinity;
    for (const [key, n] of Object.entries(this.graph.nodes)) {
      const d = d2(n, p);
      if (d < min) {
        id = key;
        min = d;
      }
    }
    return id;
  }
  clearTarget() {
    this.route = [];
    this.dest = undefined;
  }
  /** A* on directed edges. Min-heap permits stale records, skipped when popped. */
  setTarget(px: number, py: number, pose: Point) {
    const { nodes, edges } = this.graph;
    const target = this.nearest({
      x: this.x + ((px - 0.5) * 800) / this.scale,
      z: this.z + ((py - 0.5) * 800) / this.scale,
    });
    const start = this.nearest(pose);
    const adj = new Map<string, string[]>();
    function add(a: string, b: string) {
      if (!adj.has(a)) adj.set(a, []);
      adj.get(a)!.push(b);
    }
    for (const e of edges) {
      add(e.a, e.b);
      if (!e.oneway) add(e.b, e.a);
    }
    const prev = new Map<string, string>(),
      cost = new Map([[start, 0]]);
    const queue: [number, string][] = [[0, start]],
      done = new Set<string>();
    while (queue.length) {
      const id = queue[0][1],
        last = queue.pop()!;
      if (queue.length) {
        let i = 0;
        while (2 * i + 1 < queue.length) {
          let j = 2 * i + 1;
          if (j + 1 < queue.length && queue[j + 1][0] < queue[j][0]) j++;
          if (last[0] <= queue[j][0]) break;
          queue[i] = queue[j];
          i = j;
        }
        queue[i] = last;
      }
      if (done.has(id)) continue;
      done.add(id);
      if (id === target) break;
      for (const next of adj.get(id) ?? []) {
        const g = cost.get(id)! + Math.sqrt(d2(nodes[id], nodes[next]));
        if (g >= (cost.get(next) ?? Infinity)) continue;
        cost.set(next, g);
        prev.set(next, id);
        const f = g + Math.sqrt(d2(nodes[next], nodes[target]));
        let i = queue.length;
        while (i && queue[(i - 1) >> 1][0] > f) {
          queue[i] = queue[(i - 1) >> 1];
          i = (i - 1) >> 1;
        }
        queue[i] = [f, next];
      }
    }
    this.clearTarget();
    if (!done.has(target)) return false;
    for (let id: string | undefined = target; id; id = prev.get(id)) this.route.push(nodes[id]);
    this.dest = nodes[target];
    return true;
  }
  draw(p: Spawn) {
    const ctx = this.canvas.getContext('2d')!,
      s = this.canvas.width;
    ctx.clearRect(0, 0, s, s);
    ctx.drawImage(this.atlas, 0, 0, s, s);
    const x = (q: Point) => s * (0.5 + ((q.x - this.x) * this.scale) / 800),
      y = (q: Point) => s * (0.5 + ((q.z - this.z) * this.scale) / 800);
    if (this.dest) {
      ctx.strokeStyle = '#ff8a47';
      ctx.lineWidth = s * 0.021;
      ctx.beginPath();
      for (const q of this.route) ctx.lineTo(x(q), y(q));
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(x(this.dest), y(this.dest), s * 0.032, 0, Math.PI * 2);
      ctx.fillStyle = '#ff8a47';
      ctx.fill();
      if (d2(this.dest, p) < 144) {
        this.dest = undefined;
        this.route = [];
      }
    }
    ctx.save();
    ctx.translate(x(p), y(p));
    ctx.rotate(p.heading);
    ctx.scale(s / 200, s / 200);
    ctx.fillStyle = '#dfff5a';
    ctx.strokeStyle = '#122421';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(0, -11);
    ctx.lineTo(8, 9);
    ctx.lineTo(0, 6);
    ctx.lineTo(-8, 9);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }
}
