---
name: indolibre-cda
description: Improve or review the IndoLibre CDA district in Cuttack. Use for real shop and landmark corrections, Dr Tonpe Road, Blender frontage generation, road and collider alignment, WebGL streaming, or reproducible driving benchmarks.
---

# IndoLibre CDA

Start from the repository root. Read [HANDOFF.md](../../../HANDOFF.md) for launch commands and known gaps. Check `git status --short` before changing generated files. Work in a separate branch and preserve existing edits. Keep the checkout, temporary files and caches together on the project drive. Use D on the original installation.

## Locate the change

1. Prepare the base with `python -B scripts/site/prepare_cda.py`. Use `--verify` to compare an existing installation. If it finds a conflicting export, use a clean checkout to avoid overwriting work.
2. Open [Street-Index.html](../../../cda-blender/Street-Index.html) locally. Search by the displayed business or landmark name. Record the source, reference date, nearest game start, side of road and seed or way ID. Use [CDA.html](../../../cda-blender/CDA.html) for the approach views and their Street View links.
3. Check the graph hash in `public/world/cuttack/world_manifest.json` against `src/lib/world/cda-plan.json`, `tonpe-km/sites.json`, `cda-blender/layout.json` and the cell index. Stop combining those assets if revisions differ. Recreate dependent surveys and recheck each anchor after a graph revision.
4. Resolve the seed in `layout.json` to a batch in `zones/`. Sector numbers in the camera timeline are distinct from the spatial batch IDs. Game coordinates are in metres. Convert game (x,y,z) to Blender (x+5700,−z−1600,y). For a frontage normal (nx,nz), the positive local horizontal direction is (nz,−nx).

## Edit the owner of the data

- Check [the place review rules](../../../cda-blender/data/PLACES.md). For each new public business retain a source URL, a corroborating location, original spelling, observation date if known and any uncertainty. Compare the entrance, junction and neighbouring signs. Avoid duplicating an existing mapped POI or projecting a brand across a road. Leave only category text for uncertain premises. Do not publish personal contact details, faces, plates, screenshots or copied map textures.
- For regular shops update `cda-blender/data/places.json` and use `src/art.mjs` and `src/shops.py` inside that project. Preserve sign-cell ownership and check `qa/places.json`. Match each brand to one active seed. Use `tonpe-km/src/frontages.json` and its survey for the separate corridor. Avoid double ownership of seeds listed in `sites.replaced`.
- For landmarks use `cda-blender/src/amenities.py` and update the clearance model in `src/verges.mjs`. Check the original building shell. For homes edit `src/housing.py`. Preserve stable per-seed variation, material sharing, bounds, grade, normals and camera visibility. Save manual Blender experiments separately. Regeneration overwrites generated libraries.
- For road paint and surface issues run `node src/streets.mjs` from `cda-blender`. Compare the audited sources and `qa/roads.json`. Keep decoder changes revision-gated in `src/streets.ts`. Rebuild both browser and Blender scenery. For a centreline correction change the upstream road input and regenerate the graph, meshes, collision tiles and dependent plans together. Record the measurement source. An inferred width or a passing triangle check alone cannot establish physical accuracy.

## Validate and hand off

Use the rebuild and test order in [HANDOFF.md](../../../HANDOFF.md). Run the server and compare both approaches at road height. Check labels, overhangs, tyre contact, curb clearance, vegetation, pop-in and missing tiles. Run a short local drive first, e.g. `node qa/drive.mjs --key cda01 --out trial`. Keep incomplete tests out of release reports.

Run all starts and the continuous kilometre on the same build, without concurrent rendering. Report the tested resolution, quality, traffic, average FPS, slowest frame, p95 and failed gates. Recreate the atlas and index. Check relative Blender links in a clean checkout. Review the staged file list and licence notices. Exclude caches, raw downloads and unrelated changes. Include references, uncertainty, affected IDs, comparison images and reproduction steps in the proposed change.
