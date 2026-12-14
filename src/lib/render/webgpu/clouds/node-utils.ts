// LibreCorsa: the vendored sources imported these from three's internal `three/src/nodes/core/NodeUtils.js`; the public
// `three/webgpu` entry exports the same module, so the bundle keeps one copy of three's node code
import { NodeUtils } from "three/webgpu";

export const hash = NodeUtils.hash;
export const hashString = NodeUtils.hashString;
