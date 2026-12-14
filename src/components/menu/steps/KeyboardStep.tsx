"use client";

import React, { useEffect, useState } from "react";
import { useTranslations } from "use-intl/react";
import {
  clearKey,
  DEFAULT_KEY_BINDINGS,
  KEY_ACTIONS,
  KEY_LAYOUT_IDS,
  KEY_SLOTS,
  keyLabel,
  keyLayoutBindings,
  matchKeyLayout,
  originalDialLabel,
  rebindKey,
  RESERVED_CODES,
  type KeyAction,
  type KeyLayout,
} from "@/lib/input/bindings";
import { useKeyLayout } from "@/lib/input/use-key-layout";
import { Button, ConfirmDialog, Disclosure, IconButton, OptionTile, OptionTileGroup, SettingRow, Tooltip } from "@/components/ui";
import { Icon } from "@/components/ui/icons";
import { KeyCap } from "@/components/ui/prompts";
import { useSettingsEnv } from "@/components/settings/env";
import { SettingsCard } from "@/components/settings/fields";
import { keyboardFeel, mouseRows } from "@/components/settings/defs";
import { suspendMenuNav } from "../useMenuNav";
import { CAPTURE_TIMEOUT_S } from "./button-capture";
import { LISTENING, LISTENING_ROW, StatusPill } from "./setup-ui";

const ARROW_WORDS: Record<string, string> = { ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left", ArrowRight: "Right" };

/** A key's name as words (arrows by name, not by glyph) */
export const keyWord = (code: string | undefined) => (code && ARROW_WORDS[code]) || keyLabel(code);

/** A bound key's name in the table: an MFD dial's original key as the character the MFD reads it by (− = , .) */
const boundWord = (action: KeyAction, code: string) => originalDialLabel(action, code) ?? keyWord(code);

/** The four keys that drive in the W A S D layout, as printed on this keyboard ("ZQSD" on AZERTY) */
const wasdLetters = () => ["KeyW", "KeyA", "KeyS", "KeyD"].map(keyLabel).join("");

/**
 * The two layouts (#561): W A S D with the MFD on the arrows, or the arrows with the MFD on W A S D. A pick replaces
 * every key binding: straight away from one layout to the other, after a question when the player has keys of their own
 * (a save from before the layouts too, which reads as Custom). Not one of the card's rows, so the card's Reset and
 * Delete on a row never go round the question.
 */
function KeyLayoutRow() {
  const tx = useTranslations("setup.keyBindings");
  const { settings, update } = useSettingsEnv();
  const [asking, setAsking] = useState<KeyLayout | null>(null);
  // The dialog is drawn as it last was while it goes
  const [asked, setAsked] = useState<KeyLayout>("wasd");
  const current = matchKeyLayout(settings.keys);
  const letters = wasdLetters();
  const title = (id: KeyLayout) => (id === "wasd" ? letters : tx("layoutArrows"));
  // Where the MFD's dials are
  const mfdOn = (id: KeyLayout) => (id === "wasd" ? tx("layoutMfdOnArrows") : tx("layoutMfdOn", { keys: letters }));
  const apply = (id: KeyLayout) => update((s) => ({ ...s, keys: keyLayoutBindings(id) }));
  const pick = (id: KeyLayout) => {
    if (current !== null) {
      apply(id);
      return;
    }
    setAsked(id);
    setAsking(id);
  };
  return (
    <>
      <SettingRow label={tx("layout")} hint={current === null ? tx("customLayout") : undefined} hintLive="polite" stacked>
        <OptionTileGroup aria-label={tx("layout")} columns={2} className="w-full">
          {KEY_LAYOUT_IDS.map((id) => (
            <OptionTile key={id} checked={id === current} onSelect={() => pick(id)} title={title(id)} description={mfdOn(id)} />
          ))}
        </OptionTileGroup>
      </SettingRow>
      <ConfirmDialog
        open={asking !== null}
        title={tx("layoutConfirmTitle", { layout: title(asked) })}
        confirmLabel={tx("layoutConfirm")}
        onCancel={() => setAsking(null)}
        onConfirm={() => {
          if (asking) apply(asking);
          setAsking(null);
        }}
      >
        {tx("layoutConfirmBody")}
      </ConfirmDialog>
    </>
  );
}

/**
 * The keys a newcomer drives with, in the table's own order so they pair up in two columns (throttle and brake, steer
 * left and right, boost and aero, gear up and down, camera and restart), and the flying-lap restart a time trial is
 * driven on. First-run setup shows these first.
 */
const ESSENTIAL_KEYS: ReadonlySet<KeyAction> = new Set<KeyAction>([
  "throttle",
  "brake",
  "steerLeft",
  "steerRight",
  "boostHold",
  "aero",
  "shiftUp",
  "shiftDown",
  "camera",
  "restart",
  "flyingLap",
]);

/**
 * The slot columns: every row has the same two fixed-width slots, each a key cap and its unbind button, so the caps
 * line up down the table. A third key (Boost has three by default) wraps under the first slot; a row narrower than two
 * slots (a small phone) stacks them. On touch screens the unbind button grows to 44 px, and the slot with it.
 */
const SLOT_GRID = "flex w-61.5 max-w-full flex-wrap gap-1.5 pointer-coarse:w-65.5";
const SLOT = "flex w-30 shrink-0 items-center gap-1 pointer-coarse:w-32";
/** A key cap: fixed width so every slot starts and ends in the same place; the padding is trimmed so L-SHIFT fits */
const CAP = "w-20 px-2.5!";
/** About what a key cap shows before its name is cut (14 px caps in 60 px) */
const CAP_CHARS = 6;

/**
 * Key bindings: press a slot, then the new key. Taking a key from another action swaps the two. Reset asks first and
 * is never where the cursor lands. `essentials` (first-run setup) shows the keys a newcomer needs and puts the rest
 * behind a disclosure; Settings shows every key.
 */
export function KeyBindingsCard({ first, essentials }: { first?: boolean; essentials?: boolean }) {
  // Key names as printed on this keyboard (AZERTY's KeyW is "Z"), re-read when the layout is known or changes
  useKeyLayout();
  const tx = useTranslations("setup.keyBindings");
  const { settings, update } = useSettingsEnv();
  const [capture, setCapture] = useState<{ action: KeyAction; slot: number } | null>(null);
  /** A key the game keeps, or one taken from another action (worded when drawn) */
  const [notice, setNotice] = useState<{ code: string; from?: KeyAction } | null>(null);

  useEffect(() => {
    if (!capture) return;
    const resume = suspendMenuNav();
    const onKey = (e: KeyboardEvent) => {
      // Capture phase + stopImmediatePropagation: the menu and the simulator never see this key
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.code === "Escape") {
        setNotice(null);
        setCapture(null);
        return;
      }
      if (RESERVED_CODES.has(e.code)) {
        // Still listening: the line says so until another key is pressed
        setNotice({ code: e.code });
        return;
      }
      const owner = KEY_ACTIONS.find((a) => settings.keys[a.id].includes(e.code) && a.id !== capture.action);
      update((s) => ({ ...s, keys: rebindKey(s.keys, capture.action, capture.slot, e.code) }));
      setNotice(owner ? { code: e.code, from: owner.id } : null);
      setCapture(null);
    };
    window.addEventListener("keydown", onKey, { capture: true });
    // Gives up like the controller and wheel captures, so a controller that opened it is never stuck here
    const timeout = window.setTimeout(() => {
      setNotice(null);
      setCapture(null);
    }, CAPTURE_TIMEOUT_S * 1000);
    return () => {
      window.clearTimeout(timeout);
      window.removeEventListener("keydown", onKey, { capture: true });
      // Let the key-up of the captured key pass before menus listen again
      window.setTimeout(resume, 0);
    };
  }, [capture, settings.keys, update]);

  const noticeText = notice
    ? notice.from
      ? tx("moved", { key: keyWord(notice.code), action: KEY_ACTIONS.find((a) => a.id === notice.from)?.label ?? notice.from })
      : tx("reserved", { key: keyWord(notice.code) })
    : null;
  const changed = KEY_ACTIONS.some(({ id }) => settings.keys[id].join() !== DEFAULT_KEY_BINDINGS[id].join());
  // The cursor starts on the table's first key (Throttle), shown in both hosts
  const firstAction = KEY_ACTIONS[0]?.id;

  const row = ({ id, label }: (typeof KEY_ACTIONS)[number]) => {
    const codes = settings.keys[id];
    // One empty slot at most: an action with no key shows a single Add, not two, in the first free column
    const slots = Math.min(Math.max(KEY_SLOTS, codes.length), codes.length + 1);
    return (
      <SettingRow key={id} label={label} className={capture?.action === id ? LISTENING_ROW : undefined}>
        <span className={SLOT_GRID}>
          {Array.from({ length: slots }, (_, slot) => {
            const listening = capture?.action === id && capture.slot === slot;
            // An empty slot binds the next free one, so the slot pressed and the one listening can differ
            const target = Math.min(slot, codes.length);
            const code = codes[slot];
            const press = () => {
              setNotice(null);
              setCapture(listening ? null : { action: id, slot: target });
            };
            const navDefault = first && id === firstAction && slot === 0 ? "" : undefined;
            return (
              <span key={slot} className={SLOT}>
                {listening ? (
                  // Listening takes the whole slot: its unbind button is hidden meanwhile
                  <Button size="sm" variant="primary" className={`w-full px-2.5! ${LISTENING}`} aria-label={tx("pressKeyFor", { action: label })} data-nav-default={navDefault} onClick={press}>
                    {tx("pressKey")}
                  </Button>
                ) : code ? (
                  <>
                    {/* A long key name is cut to the cap: the tooltip shows it whole, to the pointer, the cursor and a held touch */}
                    <Tooltip content={boundWord(id, code).length > CAP_CHARS ? boundWord(id, code) : undefined}>
                      <Button
                        size="sm"
                        variant="secondary"
                        className={CAP}
                        aria-label={tx("boundAria", { action: label, key: boundWord(id, code) })}
                        data-nav-default={navDefault}
                        onClick={press}
                      >
                        {boundWord(id, code)}
                      </Button>
                    </Tooltip>
                    <IconButton
                      size="sm"
                      variant="ghost"
                      aria-label={tx("unbind", { key: boundWord(id, code), action: label })}
                      icon={<Icon name="close" />}
                      onClick={() => update((s) => ({ ...s, keys: clearKey(s.keys, id, slot) }))}
                    />
                  </>
                ) : (
                  // The plus alone: the slot is a key cap wide, and "Add" in most languages ("Hinzufügen") is not
                  <Tooltip content={tx("add")}>
                    <Button
                      size="sm"
                      variant="secondary"
                      className={`${CAP} [&_.lc-title]:hidden`}
                      icon={<Icon name="add" />}
                      aria-label={tx("addFor", { action: label })}
                      data-nav-default={navDefault}
                      onClick={press}
                    >
                      {null}
                    </Button>
                  </Tooltip>
                )}
              </span>
            );
          })}
        </span>
      </SettingRow>
    );
  };

  const TABLE = "grid gap-x-8 gap-y-1 xl:grid-cols-2";
  const shown = essentials ? KEY_ACTIONS.filter((a) => ESSENTIAL_KEYS.has(a.id)) : KEY_ACTIONS;
  const more = essentials ? KEY_ACTIONS.filter((a) => !ESSENTIAL_KEYS.has(a.id)) : [];

  return (
    <SettingsCard
      title={tx("title")}
      description={tx("description")}
      extraReset={{ changed, reset: () => update((s) => ({ ...s, keys: DEFAULT_KEY_BINDINGS })) }}
      resetWhat={tx("resetWhat")}
    >
      <KeyLayoutRow />
      <div className={TABLE}>{shown.map(row)}</div>
      {more.length ? (
        // The rest of the table, opened in place above the button (no count: "(20)" would read as the total)
        <Disclosure moreLabel={tx("showAll")} lessLabel={tx("showFewer")}>
          <div className={TABLE}>{more.map(row)}</div>
        </Disclosure>
      ) : null}
      <div className="pt-2">
        <StatusPill tone={capture ? "live" : notice ? "info" : "idle"}>
          {capture
            ? (noticeText ?? tx("capturing", { seconds: CAPTURE_TIMEOUT_S }))
            : (noticeText ?? tx("escPauses"))}
        </StatusPill>
      </div>
    </SettingsCard>
  );
}

type FixedKey = "pause" | "moveView" | "viewHeight" | "boostChat" | "switchTabs";

/**
 * Keys the game keeps for itself, listed so they can be found (S137). The view and tab keys are physical positions
 * (KeyboardEvent.code), named as printed on this keyboard; the chat key is the character typed (event.key). The MFD's
 * dials were here until they became bindings (#561)
 */
const fixedKeys = (arrows: string): { id: FixedKey; keys: string[] }[] => [
  { id: "pause", keys: ["Esc"] },
  { id: "moveView", keys: ["Alt", arrows] },
  { id: "viewHeight", keys: ["Minus", "Equal", "BracketLeft", "BracketRight"].map(keyLabel) },
  { id: "boostChat", keys: ["/"] },
  { id: "switchTabs", keys: ["KeyQ", "KeyE"].map(keyLabel) },
];

export function FixedKeysCard() {
  useKeyLayout();
  const tx = useTranslations("setup.fixedKeys");
  return (
    <SettingsCard title={tx("title")} advanced>
      {fixedKeys(tx("arrows")).map((f) => (
        <div key={f.id} className="flex min-h-11 items-center justify-between gap-3">
          <span className="lc-body">{tx(f.id)}</span>
          <span className="flex shrink-0 items-center gap-1">
            {f.keys.map((k, i) => (
              <KeyCap key={i}>{k}</KeyCap>
            ))}
          </span>
        </div>
      ))}
    </SettingsCard>
  );
}

/**
 * Settings > Controls > Keyboard (every key), and the keyboard step of first-run setup (`essentials`: the driving keys
 * first, the rest on request). `autoFocusFirst` stays off in the wizard so pressing Enter advances instead of starting
 * a key rebind on Throttle.
 */
export function KeyboardSetup({ essentials, autoFocusFirst = true }: { essentials?: boolean; autoFocusFirst?: boolean }) {
  const tx = useTranslations("setup.keyboard");
  return (
    <>
      <KeyBindingsCard first={autoFocusFirst} essentials={essentials} />
      <SettingsCard title={tx("mouse")} rows={mouseRows} />
      <SettingsCard title={tx("feel")} rows={keyboardFeel} />
      <FixedKeysCard />
    </>
  );
}

export const KeyboardStep: React.FC = () => (
  <div className="flex flex-col gap-3">
    <KeyboardSetup essentials autoFocusFirst={false} />
  </div>
);
