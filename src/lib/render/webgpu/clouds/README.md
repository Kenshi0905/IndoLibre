# Volumetric clouds on WebGPU (vendored)

The WebGPU twin of the takram clouds and atmosphere the WebGL path uses (`../../physical-sky.ts`). Copied into the repo,
not installed as a package. WebGPU-only: reached through the kit barrel `../index.ts` and nothing else.

## Where it comes from

- `./` (everything outside `takram/`): `three-clouds-webgpu` v0.1.0-alpha.9 by John Fewell, MIT (`LICENSE`), a TSL port of
  `@takram/three-clouds` 0.7.6. Source: https://github.com/johnfewell/three-clouds-webgpu (tag tarball, commit 0ac0194).
  Its `src/` without tests, the React bindings, demos, Storybook, docs and the baked texture assets.
- `takram/three-atmosphere`, `takram/three-geospatial`: the WebGPU sources (`src/webgpu`, plus the few files they import
  from the package root) of the fork builds `@takram/three-atmosphere` 0.19.1+fork.8 and `@takram/three-geospatial`
  0.9.1+fork.8 that the port pins (its `vendor/` tarballs), MIT, Copyright (c) 2024 Shota Matsuda (`takram/LICENSE`).
  The npm builds' WebGPU entries fail to import on three r185 and later; their WebGL entries are byte-identical to the
  fork's, so `@takram/three-atmosphere` and `@takram/three-geospatial` themselves still come from npm.

Files carry their upstream notices (Eric Bruneton and INRIA's BSD licence in the atmosphere's precompute files; the
port's credits to three.js, three-csm, GLM, TileableVolumeNoise, Structured Volume Sampling, Playdead and MJP).
`THIRD_PARTY_NOTICES.md` at the repo root lists them.

## What was changed

- Imports: the takram `/webgpu` barrels point at the vendored files (only the files reached are copied);
  `tiny-invariant` is `invariant.ts`; three's internal `NodeUtils.js` is `node-utils.ts` (three/webgpu's export).
- `march/intersections.ts`: the fork-build checks read the vendored `forkBuild` markers.
- `experimental/cloudEnvironment.ts`: a type annotation (`SkyNode`).
- `takram/three-geospatial/webgpu/FnLayout.ts`: layout functions set up the structs they name (and the structs nested in
  them, `registerStructDependencies`, registered in `takram/three-atmosphere/webgpu/AtmosphereContextBase.ts`) before
  their body builds. three r187 builds a layout function's body before its call's arguments, so the atmosphere's struct
  parameters were looked up unregistered and the clouds' pipeline failed to compile.
- `CloudsPassNode.compositeFilter` and `pass/compositeNodes.ts`: a hook on the resolved cloud sample before it blends over
  the scene (our scale, rain grey, night glow and depth test, `../physical-sky.ts`).
- `// @ts-nocheck` on the 27 vendored takram files that don't type-check against @types/three 0.187 (they were written
  against their own build typings): every file under `takram/` with that line at the top. The port's own files
  type-check.
- Further LibreCorsa edits are marked `LibreCorsa:` in the code.
