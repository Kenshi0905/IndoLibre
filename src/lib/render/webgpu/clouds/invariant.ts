// LibreCorsa: stands in for the `tiny-invariant` package the vendored sources import (same contract: throws when the
// condition is falsy, narrows the type when it is not)
export default function invariant(condition: unknown, message?: string | (() => string)): asserts condition {
  if (condition) return;
  const detail = typeof message === "function" ? message() : message;
  throw new Error(detail ? `Invariant failed: ${detail}` : "Invariant failed");
}
