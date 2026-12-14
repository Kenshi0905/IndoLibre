# Local road and GT3 cars

The two cars reuse LibreCorsa's native vehicle IDs, drivetrain models, suspension, tyres, aero, electronics and setup logic. The generated bodywork is deliberately generic. It does not depict either manufacturer's exact exterior. The downloaded vehicle models, textures, sound recordings and liveries from the hosted game are unnecessary.

| ID | Native configuration | Wheelbase | Front / rear track | Tyre radius | Steering lock per side |
| --- | --- | --- | --- | --- | --- |
| `liana` | Suzuki Liana 1.6, front wheel drive, 5-speed manual | 2.46 m | 1.428 / 1.432 m | 288 mm | 540° |
| `lc-gt3` | LC-GT3, rear wheel drive, 5.4 L V8, 6-speed sequential, 12 ABS maps and adjustable traction control | 2.70 m | 1.70 / 1.69 m | 340 / 352.5 mm | 270° |

Physics data lives in `src/lib/sim/road/SuzukiLianaConfig.ts`, `src/lib/sim/gt3/LcGt3Config.ts` and the inherited GT3 platform configuration in `AmgGt3Config.ts`. Geometry uses the matching track widths and tyre radii. The 3D origin sits on the road at the wheelbase midpoint. LibreCorsa's axes are +X left, +Y up and +Z forward.

## Rebuild and check

Run at the project root. The default Python build uses the standard library. Pillow with NumPy enables menu thumbnails. The optional soundfile package or system libsndfile enables Ogg Vorbis. On Windows one can set `INDOLIBRE_SNDFILE` to the full filename of a trusted installed libsndfile DLL. Without either encoder, the generator emits larger PCM WAVs playable by Web Audio. Use `--vorbis` to enforce the Ogg format required by upstream's sound verification.

```sh
uv run --python 3.14 --with pillow --with numpy --with soundfile python scripts/cars/build_indolibre.py --vorbis
python -m unittest discover -s scripts/cars -p "test_indolibre*.py"
node --import tsx scripts/cars/verify_indolibre.ts
node --import tsx --test tests/engine-audio.test.ts
```

The generator writes `public/cars/<id>/model/<id>.glb`, `thumb.webp` and `audio/manifest.json` with 16 two-second loops per vehicle. Each engine has a distinct firing frequency. The synthesizer renders in-cabin and exterior, on- and off-throttle layers at four RPM anchors. It does not supply recordings, one-shot effects or granular sweeps. Free roam crossfades the exterior bank. The full circuit client uses LibreCorsa's original audio code.

Pass `--meshopt` after installing the Node dependencies for compressed generated models. Leave it off for raw geometry tools. Both formats work with Three's GLTFLoader plus MeshoptDecoder. Use `--car liana` or `--car lc-gt3` to rebuild one slot and `--out path/to/cars` for a separate destination.

For a complete matching LibreCorsa checkout, run `python scripts/cars/register_indolibre.py path/to/checkout`. The script marks the local IDs available, removes the LC-GT3 preview gate, updates credits and limits each menu to its factory paint. Other IDs and track registrations are preserved. It is safe to repeat against the same upstream version. Generate the assets under that checkout's public directory before building it. With the full upstream client installed, run `npx tsx scripts/verify/verify-ported-roots.ts` and check `/?car=liana` and `/?car=lc-gt3`.

## Replace a body

Use a licensed GLB with its complete source and redistribution notice. Back up the chosen slot first. This command replaces that slot's model, validates the rig and copies the notice into the model folder.

```sh
python scripts/cars/build_indolibre.py --car liana --import-glb models/sedan.glb --credit models/NOTICE.txt
```

Export a single self-contained glTF 2.0 binary with an identity `CAR` root. Use one `BODY` group, a separate `STEER` pivot aligned along its local +Z column, and four unrotated hub nodes `WHEEL_RF`, `WHEEL_LF`, `WHEEL_RR`, `WHEEL_LR` directly beneath `CAR`. Each hub needs single-primitive `_RIM` and `_TYRE` mesh children prefixed with that hub's full name. Those children spin around local X. A `_DISC` mesh is optional. The tyre's lowest point reaches world Y = 0. Use `Carpaint`, `Tyre_Rubber`, `Rim_Alloy`, `Window_Glass`, `Carbon_trim` and `Taillight` material names to match the renderer's classification rules. The supplied rigs and `Car.extras()` show the exact wheel coordinates, six camera definitions and root metadata.

Regeneration preserves a body exported with a different generator tag. Imported models need their own menu thumbnail and any original factory livery settings should be revised accordingly. In a full checkout use `npm run car-thumbs`. Update the credits in the menu and the distribution to match the actual model and its licence, and include its editable source if required.

## Asset licence

The original generic meshes, generated thumbnails and synthesized loops from these scripts are dedicated to the public domain under [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/). The dedication applies only to those generated assets. All project code remains under the project's AGPL terms. LibreCorsa's source credit, additional terms and third-party notices remain in effect. An imported asset keeps its own licence.
