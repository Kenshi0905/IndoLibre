"use client";

/**
 * Replay clip export: a button on the replay bar, and the dialog it opens. The player picks a length ending at the
 * playhead (up to the whole replay, as long as there is room for the file) and whether the cars' sound goes in. With
 * sound, the drive first plays the stretch at its own pace and records the mix (drive-session.ts recordClip); then it
 * plays it frame by frame off the clock and each frame is encoded (replay-clip/clip-export.ts, loaded only now), the
 * sound laid in beside it. Then the file is shared where the browser can share files (phones), or saved. The button
 * shows only where the browser encodes a video (clip-codec.ts).
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslations } from "use-intl/react";
import { Button, Meter, Modal, Select, SettingRow, Toggle } from "@/components/ui";
import { Icon } from "@/components/ui/icons/Icon";
import { isTouchDevice } from "@/lib/input/touch-input";
import {
  chooseClipFormat,
  CLIP_FPS,
  CLIP_HEIGHT,
  CLIP_MEMORY_BYTES,
  clipBytes,
  clipExportAvailable,
  clipLengthOptions,
  clipMaxSeconds,
  clipSize,
  type ClipFormat,
} from "@/lib/replay-clip/clip-codec";
import { clipFrameCount, clipSampleCount, type ClipSink } from "@/lib/replay-clip/clip-sink";

type ClipModule = typeof import("@/lib/replay-clip/clip-export");

/** A finished file's link and private-storage copy outlive the dialog this long, so a save under way completes (ms) */
const KEEP_FILE_MS = 120_000;
/** Progress shown at most this often (ms) */
const PROGRESS_EVERY_MS = 150;

export interface ClipExportProps {
  /** The replay's recorded span and where the playhead is (s) */
  startS: number;
  timeS: number;
  /** The drive's clip recorder (drive-session.ts recordClip) */
  record: (sink: ClipSink) => (() => void) | null;
  /** The drawing buffer's height (px) */
  drawHeight: () => number;
  /** The rate the drive's sound would be recorded at, or null when it can't be */
  soundRate: () => number | null;
  trackId: string;
  /** Compact sizing for dense mobile replay toolbars */
  compact?: boolean;
  /** The dialog is open: the replay bar's keys stand aside */
  onOpenChange: (open: boolean) => void;
}

type Stage =
  | { kind: "setup" }
  | { kind: "sound"; done: number; total: number }
  | { kind: "picture"; done: number; total: number; leftS: number | null }
  | { kind: "finishing" }
  | { kind: "ready"; file: File; url: string }
  | { kind: "stopped" }
  | { kind: "failed" };

/** The clip's size and rate here: 1080p60 on a desktop, 720p30 on a phone or tablet */
function clipTarget(drawHeight: number) {
  const touch = isTouchDevice();
  return { ...clipSize(drawHeight, touch ? CLIP_HEIGHT.touch : CLIP_HEIGHT.desktop), fps: touch ? CLIP_FPS.touch : CLIP_FPS.desktop };
}

/** The formats the browser encodes at the clip's size: with the cars' sound (null where it can't) and without; asked once as the replay opens */
function useClipFormats(drawHeight: () => number, soundRate: () => number | null): { sound: ClipFormat | null; silent: ClipFormat | null } {
  const [formats, setFormats] = useState<{ sound: ClipFormat | null; silent: ClipFormat | null }>({ sound: null, silent: null });
  const heightRef = useRef(drawHeight);
  heightRef.current = drawHeight;
  const rateRef = useRef(soundRate);
  rateRef.current = soundRate;
  useEffect(() => {
    if (!clipExportAvailable()) return;
    let live = true;
    const { width, height, fps } = clipTarget(heightRef.current());
    const rate = rateRef.current();
    void Promise.all([rate !== null ? chooseClipFormat(width, height, fps, rate) : Promise.resolve(null), chooseClipFormat(width, height, fps)]).then(([withSound, silent]) => {
      if (live) setFormats({ sound: withSound?.audio ? withSound : null, silent });
    });
    return () => {
      live = false;
    };
  }, []);
  return formats;
}

const shareable = (file: File): boolean => {
  try {
    return typeof navigator.share === "function" && typeof navigator.canShare === "function" && navigator.canShare({ files: [file] });
  } catch {
    return false;
  }
};

/** "1:05", "12:40" */
const clock = (s: number): string => {
  const whole = Math.max(0, Math.round(s));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
};

export function ClipExportButton(props: ClipExportProps) {
  const tx = useTranslations("hud.replayBar.clip");
  const formats = useClipFormats(props.drawHeight, props.soundRate);
  const [open, setOpen] = useState(false);
  const { onOpenChange } = props;
  const setOpenBoth = useCallback(
    (next: boolean) => {
      setOpen(next);
      onOpenChange(next);
    },
    [onOpenChange]
  );
  if (!formats.silent) return null;
  return (
    <>
      <Button variant="secondary" size={props.compact ? "xs" : "sm"} icon={<Icon name="download" />} onClick={() => setOpenBoth(true)} title={tx("buttonTitle")} className="shrink-0">
        {tx("button")}
      </Button>
      {open ? <ClipExportDialog {...props} withSound={formats.sound} silent={formats.silent} onClose={() => setOpenBoth(false)} /> : null}
    </>
  );
}

function ClipExportDialog({
  startS,
  timeS,
  record,
  trackId,
  withSound,
  silent,
  onClose,
}: ClipExportProps & { withSound: ClipFormat | null; silent: ClipFormat; onClose: () => void }) {
  const tx = useTranslations("hud.replayBar.clip");
  const touch = useMemo(() => isTouchDevice(), []);
  // The stretch ends where the playhead was as the dialog opened (the replay waits under it)
  const [endS] = useState(timeS);
  const availableS = Math.max(0, endS - startS);
  const [soundOn, setSoundOn] = useState(withSound !== null);
  const format = soundOn && withSound ? withSound : silent;
  // The free room of the page's private storage (null: the clip is built in memory), once the last clips are cleared
  const [diskRoom, setDiskRoom] = useState<number | null | undefined>(undefined);
  const modRef = useRef<Promise<ClipModule> | null>(null);
  const loadModule = useCallback(() => (modRef.current ??= import("@/lib/replay-clip/clip-export")), []);
  useEffect(() => {
    let live = true;
    void loadModule()
      .then(async (mod) => {
        await mod.clearClipFiles();
        return mod.clipDiskRoom();
      })
      .then(
        (room) => live && setDiskRoom(room),
        () => live && setDiskRoom(null)
      );
    return () => {
      live = false;
    };
  }, [loadModule]);

  const maxS = clipMaxSeconds(format, diskRoom ?? null, touch);
  const lengths = useMemo(() => clipLengthOptions(availableS, maxS), [availableS, maxS]);
  const [pickedS, setPickedS] = useState<number>(30);
  // The pick, or the nearest length offered below it (the list changes with the sound and the room)
  const lengthS = lengths.find((l) => l.s === pickedS)?.s ?? [...lengths].reverse().find((l) => l.s <= pickedS)?.s ?? lengths[0].s;
  const lengthLabel = useCallback(
    (l: { s: number; whole: boolean }) => (l.whole ? tx("whole", { duration: clock(l.s) }) : l.s < 60 ? tx("seconds", { seconds: l.s }) : tx("minutes", { minutes: l.s / 60 })),
    [tx]
  );

  const [stage, setStage] = useState<Stage>({ kind: "setup" });
  const stopRef = useRef<(() => void) | null>(null);
  /** Stops and drops everything under way: the encoders and the file */
  const dropRef = useRef<(() => void) | null>(null);
  /** The finished file's link and storage (kept a while after the dialog closes) */
  const keepRef = useRef<{ url: string; discard: () => void } | null>(null);
  /** The dialog is gone: a clip still setting up (loading, measuring, opening its file) never starts */
  const goneRef = useRef(false);

  // Closed or gone mid-clip: the drive and the encoders stop and the file goes; a finished file goes a little later
  useEffect(
    () => () => {
      goneRef.current = true;
      stopRef.current?.();
      dropRef.current?.();
      const keep = keepRef.current;
      if (keep) {
        window.setTimeout(() => {
          URL.revokeObjectURL(keep.url);
          keep.discard();
        }, KEEP_FILE_MS);
      }
    },
    []
  );

  const start = useCallback(async () => {
    const clipStartS = Math.max(startS, endS - lengthS);
    const total = clipFrameCount(clipStartS, endS, format.fps);
    const audio = format.audio;
    setStage(audio ? { kind: "sound", done: 0, total: clipSampleCount(clipStartS, endS, audio.sampleRate) } : { kind: "picture", done: 0, total, leftS: null });
    let mod: ClipModule;
    let output: import("@/lib/replay-clip/clip-export").ClipOutput;
    /** The sound encoder's lead-in (samples), trimmed so the sound keeps time with the picture */
    let soundDelay = 0;
    try {
      mod = await loadModule();
      if (audio) soundDelay = await mod.measureEncoderDelay(audio);
      output = await mod.openClipOutput(mod.clipFileName(trackId, format.ext), diskRoom !== null && diskRoom !== undefined);
    } catch {
      if (!goneRef.current) setStage({ kind: "failed" });
      return;
    }
    // Closed while it set up: the file goes, nothing starts
    if (goneRef.current) {
      void mod.discardClipOutput(output);
      return;
    }
    // The storage couldn't be written after all and the clip is too long to build in memory
    if (output.kind === "memory" && clipBytes(format, endS - clipStartS) > (touch ? CLIP_MEMORY_BYTES.touch : CLIP_MEMORY_BYTES.desktop)) {
      setStage({ kind: "failed" });
      return;
    }
    let ended = false;
    let failed = false;
    let sound: import("@/lib/replay-clip/clip-export").ClipSoundEncoder | null = null;
    let encoder: import("@/lib/replay-clip/clip-export").ClipEncoder | null = null;
    const drop = () => {
      if (ended) return;
      ended = true;
      sound?.cancel();
      encoder?.cancel();
      void mod.discardClipOutput(output);
    };
    dropRef.current = drop;
    const fail = () => {
      failed = true;
      stopRef.current?.();
      drop();
      setStage({ kind: "failed" });
    };
    if (!audio) {
      try {
        encoder = new mod.ClipEncoder(format, output, total, null);
      } catch {
        return fail();
      }
    }
    let shownMs = 0;
    let pictureFromMs = 0;
    const due = (last: boolean) => {
      const now = performance.now();
      if (!last && now - shownMs < PROGRESS_EVERY_MS) return false;
      shownMs = now;
      return true;
    };
    const sink: ClipSink = {
      startS: clipStartS,
      endS,
      fps: format.fps,
      frame: (canvas, index) => {
        if (!encoder) return;
        encoder.frame(canvas, index);
        if (index === 0) pictureFromMs = performance.now();
        if (due(index === total - 1)) {
          const done = index + 1;
          const leftS = done >= format.fps ? (((performance.now() - pictureFromMs) / done) * (total - done)) / 1000 : null;
          setStage({ kind: "picture", done, total, leftS });
        }
      },
      busy: () => !encoder || encoder.busy(),
      done: () => {
        stopRef.current = null;
        const enc = encoder;
        if (!enc || ended) return;
        setStage({ kind: "finishing" });
        void enc.finish().then(
          (file) => {
            if (ended) return;
            ended = true;
            dropRef.current = null;
            const url = URL.createObjectURL(file);
            keepRef.current = { url, discard: () => void mod.discardClipOutput(output) };
            setStage({ kind: "ready", file, url });
          },
          () => fail()
        );
      },
      aborted: () => {
        stopRef.current = null;
        if (failed || ended) return;
        const encoderFailed = encoder?.error != null || sound?.error != null;
        drop();
        setStage({ kind: encoderFailed ? "failed" : "stopped" });
      },
      ...(audio
        ? {
            sound: {
              begin: (rate: number) => {
                sound?.cancel();
                sound = null;
                try {
                  sound = new mod.ClipSoundEncoder({ ...audio, sampleRate: rate }, rate === audio.sampleRate ? soundDelay : 0);
                } catch {
                  return fail();
                }
                setStage({ kind: "sound", done: 0, total: clipSampleCount(clipStartS, endS, rate) });
              },
              pcm: (left: Float32Array, right: Float32Array) => {
                if (!sound || ended) return;
                try {
                  sound.add(left, right);
                } catch {
                  return fail();
                }
                const s = sound;
                if (due(false)) setStage((st) => (st.kind === "sound" ? { ...st, done: s.given } : st));
              },
              done: () => {
                const s = sound;
                if (!s || ended) return;
                setStage({ kind: "picture", done: 0, total, leftS: null });
                // The picture waits (busy) until the file is open with the sound's track in it
                void s.finish().then(
                  (track) => {
                    if (ended) return;
                    try {
                      encoder = new mod.ClipEncoder(format, output, total, track);
                    } catch {
                      fail();
                    }
                  },
                  () => fail()
                );
              },
            },
          }
        : {}),
    };
    const stop = record(sink);
    if (!stop) return fail();
    stopRef.current = stop;
  }, [startS, endS, lengthS, format, record, trackId, diskRoom, loadModule, touch]);

  const cancel = useCallback(() => {
    stopRef.current?.();
    onClose();
  }, [onClose]);

  const save = useCallback((file: File, url: string) => {
    const a = document.createElement("a");
    a.href = url;
    a.download = file.name;
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    a.remove();
  }, []);

  const share = useCallback(
    (file: File, url: string) => {
      void navigator.share({ files: [file], title: tx("shareTitle") }).catch((err: unknown) => {
        // Dismissed by the player: nothing to do. Refused (no gesture left, too large): saved instead
        if ((err as { name?: string })?.name !== "AbortError") save(file, url);
      });
    },
    [save, tx]
  );

  const busy = stage.kind === "sound" || stage.kind === "picture" || stage.kind === "finishing";
  const sizeMb = Math.max(1, Math.round(clipBytes(format, lengthS) / 1_048_576));
  const quality = `${tx("quality", { height: format.height, fps: format.fps, container: format.container.toUpperCase() })} · ${tx("estimate", { size: sizeMb })}`;
  const progressLabel =
    stage.kind === "finishing"
      ? tx("finishing")
      : stage.kind === "sound"
        ? tx("recordingSound")
        : stage.kind === "picture" && stage.leftS !== null
          ? `${tx("recording")} · ${tx("remaining", { time: clock(stage.leftS) })}`
          : tx("recording");
  const progress = stage.kind === "sound" || stage.kind === "picture" ? stage.done / Math.max(1, stage.total) : 1;

  return (
    <Modal open onClose={cancel} title={tx("title")} size="md">
      {stage.kind === "setup" ? (
        <>
          <p className="m-0 text-[14px] text-lc-fog">{tx("intro")}</p>
          <SettingRow label={tx("length")}>
            <Select
              options={lengths.map((l) => ({ id: String(l.s), label: lengthLabel(l) }))}
              value={String(lengthS)}
              onChange={(id) => setPickedS(Number(id))}
              disabled={diskRoom === undefined}
            />
          </SettingRow>
          <SettingRow label={tx("sound")} hint={withSound ? tx("soundNote") : tx("soundUnavailable")} disabled={!withSound}>
            <Toggle checked={soundOn && withSound !== null} onChange={setSoundOn} disabled={!withSound} />
          </SettingRow>
          <p className="lc-mono m-0 text-[12px] text-lc-fog">{quality}</p>
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="secondary" size="sm" onClick={cancel}>
              {tx("cancel")}
            </Button>
            <Button variant="primary" size="sm" icon={<Icon name="download" />} onClick={() => void start()} disabled={diskRoom === undefined} data-nav-default="">
              {tx("export")}
            </Button>
          </div>
        </>
      ) : null}
      {busy ? (
        <>
          <Meter role="progressbar" label={progressLabel} value={progress} stacked />
          <p className="m-0 text-[13px] text-lc-fog">{stage.kind === "sound" ? tx("recordingSoundNote") : tx("recordingNote")}</p>
          <div className="flex justify-end">
            <Button variant="secondary" size="sm" onClick={cancel} data-nav-default="">
              {tx("cancel")}
            </Button>
          </div>
        </>
      ) : null}
      {stage.kind === "ready" ? (
        <>
          <p className="m-0 text-[14px] text-lc-chalk">{tx("ready", { size: (stage.file.size / 1_048_576).toFixed(1) })}</p>
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="secondary" size="sm" onClick={onClose}>
              {tx("close")}
            </Button>
            {shareable(stage.file) ? (
              <Button variant="secondary" size="sm" icon={<Icon name="share" />} onClick={() => share(stage.file, stage.url)}>
                {tx("share")}
              </Button>
            ) : null}
            <Button variant="primary" size="sm" icon={<Icon name="download" />} onClick={() => save(stage.file, stage.url)} data-nav-default="">
              {tx("save")}
            </Button>
          </div>
        </>
      ) : null}
      {stage.kind === "stopped" || stage.kind === "failed" ? (
        <>
          <p className="m-0 text-[14px] text-lc-chalk">{stage.kind === "stopped" ? tx("stopped") : tx("failed")}</p>
          <div className="flex justify-end">
            <Button variant="secondary" size="sm" onClick={onClose} data-nav-default="">
              {tx("close")}
            </Button>
          </div>
        </>
      ) : null}
    </Modal>
  );
}
