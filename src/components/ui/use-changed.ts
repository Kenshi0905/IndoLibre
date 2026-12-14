"use client";

import { useState } from "react";

/**
 * True once `value` has differed from what it was when the part first drew: a mark that arrives by a choice (a check,
 * the changed dot) may pop in, while the same mark on a screen that opens with it simply stands there.
 */
export function useChangedSinceMount(value: unknown): boolean {
  const [state, setState] = useState({ first: value, changed: false });
  const changed = state.changed || !Object.is(state.first, value);
  if (changed && !state.changed) setState({ first: state.first, changed: true });
  return changed;
}
