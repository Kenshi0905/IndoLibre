# Interface sound sets

The short cues the menus play (docs/DESIGN.md §12), one folder per set:

- `felt/`: Felt piano. A real upright piano played softly, in E major, in a small studio room.
- `desk/`: Desk. Real hand actions: a fingertip on wood, a trackpad's click, rocker switches, a key, a page, a drawer.
- `marimba/`: Marimba. A real marimba played softly with soft mallets, in E major, in a small studio room.

The fourth set, Synth, has no files: the browser makes it (src/lib/audio/ui-sound.ts).

Each cue is `<cue>.ogg` (Opus, for Chrome, Firefox and Safari 18.4 on) and `<cue>.mp3` (older Safari), and the cursor
and value cues have four takes (`move-1` to `move-4`, `tick-1` to `tick-4`). `manifest.json` lists every take with the
Earshot design it came from, the request that made it, its length and its loudness. The game fetches only the chosen
set, and only once the player has turned the sound on.

## Source and licence

Rendered with [Earshot](https://github.com/Leonxlnx/earshot) 1.0 (MIT). Its designs are learned from CC0 and
public-domain recordings, and what it renders is free for any use, no credit required.

## Regenerating

    python scripts/audio/earshot_ui_sounds.py

needs Python 3.10 or newer, `earshot` 1.0 and ffmpeg on PATH. The script holds every request, levels each take to its
place on the loudness ladder, trims and damps it, and writes both formats and the manifest. The same arguments give the
same files.
