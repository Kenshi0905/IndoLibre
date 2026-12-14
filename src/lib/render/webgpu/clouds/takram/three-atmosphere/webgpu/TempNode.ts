import { Node, type NodeBuilder } from 'three/webgpu'

/**
 * three r187's `TempNode` (deprecated: its constructor warns once per node made) without the warning: these nodes'
 * code is cached only when it is used more than once, as before.
 */
export class TempNode extends Node {
  readonly isTempNode = true

  override isCacheable(builder: NodeBuilder): boolean {
    return this.hasDependencies(builder)
  }

  hasDependencies(builder: NodeBuilder): boolean {
    return (builder as unknown as { getDataFromNode(node: Node): { usageCount: number } }).getDataFromNode(this).usageCount > 1
  }
}
