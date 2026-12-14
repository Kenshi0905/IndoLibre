import { useSyncExternalStore } from "react";
import { APPLE_APP, isStoreBuild } from "./store-mode";

const noSubscribe = () => () => {};
const serverValue = () => APPLE_APP;

/**
 * isStoreBuild (store-mode.ts) for components the server renders too: false there and while the page hydrates, except
 * in the App Store build, which is a store build from its first byte
 */
export function useStoreBuild(): boolean {
  return useSyncExternalStore(noSubscribe, isStoreBuild, serverValue);
}
