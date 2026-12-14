import { useRef } from "react";

/**
 * The last value that was there: what a dialog keeps drawing while it leaves. A dialog driven by "the thing it shows,
 * or null" stays mounted with `open={value !== null}` and draws this, so it plays its exit (the kit's Overlay freezes
 * its content as it closes) instead of vanishing when the value goes.
 */
export function useLatched<T>(value: T | null | undefined): T | null {
  const last = useRef<T | null>(value ?? null);
  if (value !== null && value !== undefined) last.current = value;
  return last.current;
}
