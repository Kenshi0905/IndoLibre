"use client";

import { useEffect, useRef } from "react";
import {
  anyButtonOrHatDown,
  connectedPads,
  newlyPressedAxis,
  newlyPressedButton,
  newlyPressedPadPedal,
  PAD_PEDAL_AXIS_RELEASE,
  snapshotButtons,
  type ButtonBinding,
  type PadLike,
} from "@/lib/input/device-input";
import type { PadPedalSource } from "@/lib/input/bindings";
import { suspendMenuNav } from "../useMenuNav";

/** Longest the menus stay suspended after a capture waiting for every button to come up (a pad resting "pressed") */
const RELEASE_WAIT_MAX_MS = 2000;

/**
 * A capture with nothing pressed gives up after this long: every pad button binds, so a controller has no button left
 * to cancel with. The prompts name the wait.
 */
export const CAPTURE_TIMEOUT_S = 6;

/**
 * Waits for the next button press and reports it; Esc cancels, and so does pressing nothing for CAPTURE_TIMEOUT_S.
 * Menu navigation is suspended while capturing, and afterwards until the captured button is released, so it does not
 * also act on the menu. `target` names what is being bound (null = not capturing); a new target starts a fresh wait.
 * `standardOnly` limits it to standard-mapping controllers (the controller step); otherwise any device counts (wheel
 * rim, button box, shifter). `axes` also takes a position on an axis that isn't an 8-way hat (a button box's D-pad,
 * joystick or 4-way hat the browser reports as an axis), never one `axes.exclude` names (the steering, the pedals).
 */
export function useButtonCapture(
  target: string | null,
  onButton: (b: ButtonBinding) => void,
  onCancel: () => void,
  options: { standardOnly?: boolean; axes?: { exclude?: (padId: string, axis: number) => boolean } } = {}
): void {
  // Through refs: callers pass fresh closures each render, which must not restart the capture
  const onButtonRef = useRef(onButton);
  const onCancelRef = useRef(onCancel);
  onButtonRef.current = onButton;
  onCancelRef.current = onCancel;
  const standardOnly = options.standardOnly === true;
  const axesRef = useRef(options.axes);
  axesRef.current = options.axes;

  useEffect(() => {
    if (target === null) return;
    const resume = suspendMenuNav();
    const watched = (): PadLike[] => {
      const all = connectedPads();
      return standardOnly ? all.filter((p) => p.mapping === "standard") : all;
    };
    // One predicate for "down" throughout: the capture's own (pressed, analogue button past half, or POV hat direction)
    const anyDown = () => anyButtonOrHatDown(snapshotButtons(watched()));
    let prev = snapshotButtons(watched());
    // Where each axis rested when the capture began: a press made of an axis position is measured from here
    const baseline = prev;
    let raf = 0;
    const poll = () => {
      raf = requestAnimationFrame(poll);
      const pads = watched();
      const axes = axesRef.current;
      const hit = newlyPressedButton(prev, pads) ?? (axes ? newlyPressedAxis(baseline, prev, pads, axes.exclude) : null);
      prev = snapshotButtons(pads);
      if (hit) onButtonRef.current(hit);
    };
    raf = requestAnimationFrame(poll);
    const timeout = window.setTimeout(() => onCancelRef.current(), CAPTURE_TIMEOUT_S * 1000);
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== "Escape") return;
      e.preventDefault();
      e.stopImmediatePropagation();
      onCancelRef.current();
    };
    window.addEventListener("keydown", onKey, { capture: true });
    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(timeout);
      window.removeEventListener("keydown", onKey, { capture: true });
      // Hold the menus until the captured button is released, but not forever: a pad reporting a button pressed at
      // rest (a stuck trigger) would otherwise leave every menu dead
      const until = performance.now() + RELEASE_WAIT_MAX_MS;
      const wait = () => {
        if (performance.now() < until && anyDown()) requestAnimationFrame(wait);
        else resume();
      };
      wait();
    };
  }, [target, standardOnly]);
}

/**
 * Waits for the next button press or stick push (axes 0..3) on a standard-mapping controller and reports it as a
 * {@link PadPedalSource}. Mirrors {@link useButtonCapture} (suspends menu nav, Esc cancels, times out after
 * CAPTURE_TIMEOUT_S) and also waits for deflected stick axes to return near centre before resuming menu navigation.
 */
export function usePedalCapture(
  target: string | null,
  onSource: (source: PadPedalSource) => void,
  onCancel: () => void,
): void {
  const onSourceRef = useRef(onSource);
  const onCancelRef = useRef(onCancel);
  onSourceRef.current = onSource;
  onCancelRef.current = onCancel;

  useEffect(() => {
    if (target === null) return;
    const resume = suspendMenuNav();
    const watched = (): PadLike[] => connectedPads().filter((p) => p.mapping === "standard");
    const anyDown = () => {
      const pads = watched();
      if (anyButtonOrHatDown(snapshotButtons(pads))) return true;
      return pads.some((p) => p.axes.slice(0, 4).some((v) => Math.abs(v) > PAD_PEDAL_AXIS_RELEASE));
    };
    let prev = snapshotButtons(watched());
    const baseline = prev;
    let raf = 0;
    const poll = () => {
      raf = requestAnimationFrame(poll);
      const pads = watched();
      const hit = newlyPressedPadPedal(baseline, prev, pads);
      prev = snapshotButtons(pads);
      if (hit) onSourceRef.current(hit);
    };
    raf = requestAnimationFrame(poll);
    const timeout = window.setTimeout(() => onCancelRef.current(), CAPTURE_TIMEOUT_S * 1000);
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== "Escape") return;
      e.preventDefault();
      e.stopImmediatePropagation();
      onCancelRef.current();
    };
    window.addEventListener("keydown", onKey, { capture: true });
    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(timeout);
      window.removeEventListener("keydown", onKey, { capture: true });
      const until = performance.now() + RELEASE_WAIT_MAX_MS;
      const wait = () => {
        if (performance.now() < until && anyDown()) requestAnimationFrame(wait);
        else resume();
      };
      wait();
    };
  }, [target]);
}
