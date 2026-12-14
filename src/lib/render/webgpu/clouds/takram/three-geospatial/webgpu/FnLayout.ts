// @ts-nocheck: vendored takram source, written against its own build typings rather than @types/three 0.187
import type {
  ProxiedTuple,
  ShaderCallNodeInternal,
  ShaderNodeFn
} from 'three/src/nodes/TSL.js'
import { Fn } from 'three/tsl'
import { StructTypeNode, type NodeBuilder } from 'three/webgpu'

import type { Node, NodeType } from './node'

type FnLayoutType =
  | NodeType
  | (new (...args: any[]) => any)
  | ((...args: any[]) => any)

export interface FnLayoutInput<T extends FnLayoutType = FnLayoutType> {
  name: string
  type: T
}

export interface FnLayout<
  T extends FnLayoutType,
  Inputs extends readonly FnLayoutInput[] = []
> {
  typeOnly?: boolean
  name: string
  type: T
  inputs?: Inputs
}

type InferNodeObject<T extends FnLayoutType> = T extends NodeType
  ? Node<T>
  : T extends new (...args: any[]) => any
    ? InstanceType<T>
    : T extends (...args: any[]) => any
      ? ReturnType<T>
      : never

type InferNodeObjects<Inputs extends readonly FnLayoutInput[]> = {
  [K in keyof Inputs]: Inputs[K] extends FnLayoutInput<infer T>
    ? InferNodeObject<T>
    : never
}

export type FnLayoutResult<
  T extends FnLayoutType,
  Inputs extends readonly FnLayoutInput[],
  Nodes extends readonly unknown[] = InferNodeObjects<Inputs>
> = (
  callback: (
    ...args: [] extends Nodes ? [NodeBuilder] : [Nodes, NodeBuilder]
  ) => InferNodeObject<T> | ShaderCallNodeInternal
) => ShaderNodeFn<ProxiedTuple<Nodes>>

function transformType(type: FnLayoutType): string {
  if (typeof type === 'string') {
    return type
  }
  // three r184: struct() exposes its StructTypeNode on .layout.
  if ('layout' in type && type.layout instanceof StructTypeNode) {
    if (type.layout.name == null) {
      throw new Error('Struct name is required.')
    }
    return type.layout.name
  }
  // three r185+: struct() returns a proxy that forwards property reads to its
  // StructTypeNode. The proxy has no "has" trap, so test by reading, not "in".
  if (Reflect.get(type, 'isStructTypeNode') === true) {
    const name: unknown = Reflect.get(type, 'name')
    if (typeof name !== 'string') {
      throw new Error('Struct name is required.')
    }
    return name
  }
  throw new Error(`Unsupported layout type: ${type}`)
}

// LibreCorsa: three r187 builds a layout function's body (buildFunctionNode) before the arguments of its first call,
// so a struct-typed parameter's members were looked up before anything had registered that struct in the builder's
// current stage ("Member ... not found in struct ..."), and the clouds' pipeline failed. The wrapper below registers
// each struct the layout names (and the structs nested in it, registerStructDependencies) before the body builds.
const structDependencies = new WeakMap<object, readonly object[]>()

/** Structs whose members a struct's own members are (set up with it, before it) */
export function registerStructDependencies(struct: object, dependencies: readonly object[]): void {
  structDependencies.set(struct, dependencies)
}

function setupStruct(struct: object, builder: NodeBuilder, seen: Set<object>): void {
  if (seen.has(struct)) return
  seen.add(struct)
  for (const dependency of structDependencies.get(struct) ?? []) setupStruct(dependency, builder, seen)
  // struct() hands back a proxy of its StructTypeNode; an instance holds the node itself, the one later code keys on
  const typeNode = (struct as (...args: unknown[]) => { structTypeNode: { setup(b: NodeBuilder): void } })().structTypeNode
  typeNode.setup(builder)
}

function withStructsRegistered(layoutTypes: readonly FnLayoutType[], callback: any): any {
  const structs = layoutTypes.filter(
    t => typeof t !== 'string' && Reflect.get(t as object, 'isStructTypeNode') === true
  ) as object[]
  if (structs.length === 0) return callback
  return (...args: any[]) => {
    const builder = args[args.length - 1] as NodeBuilder
    const seen = new Set<object>()
    for (const struct of structs) setupStruct(struct, builder, seen)
    return callback(...args)
  }
}

export function FnLayout<
  T extends FnLayoutType,
  const Inputs extends readonly FnLayoutInput[] = []
>({
  typeOnly = false,
  ...layout
}: FnLayout<T, Inputs>): FnLayoutResult<T, Inputs> {
  return typeOnly
    ? callback => Fn(callback as any)
    : callback =>
        Fn(withStructsRegistered([layout.type, ...(layout.inputs?.map(input => input.type) ?? [])], callback)).setLayout({
          ...layout,
          type: transformType(layout.type),
          inputs:
            layout.inputs?.map(input => ({
              ...input,
              type: transformType(input.type)
            })) ?? []
        })
}
