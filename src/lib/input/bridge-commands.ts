/**
 * The terminal lines that start the force-feedback bridge (`npm run ffb`) from a copy of the project, for the shell a
 * player has: the setup screen shows them to copy, and docs/TELEMETRY.md and docs/CONTROLS.md spell out the same lines.
 * scripts/verify/verify-ffb-bridge.ts checks them.
 */
import { REPO_URL } from "@/lib/site";

export type BridgeShell = "powershell" | "cmd" | "unix";
export const BRIDGE_SHELLS: readonly BridgeShell[] = ["powershell", "cmd", "unix"];

/** Node.js's own download page (the LTS installer) */
export const NODE_DOWNLOAD_URL = "https://nodejs.org/en/download";
/** The project as a ZIP, for players without git */
export const PROJECT_ZIP_URL = `${REPO_URL}/archive/refs/heads/main.zip`;

/** The shell a player most likely has: PowerShell on Windows (the terminal it opens by default), sh elsewhere */
export const defaultBridgeShell = (windows: boolean): BridgeShell => (windows ? "powershell" : "unix");

/**
 * The lines to run in the project's folder: install its packages once, then start the bridge, telling it the page's
 * origin when the page isn't served from this PC (`origin` null: a page on this PC, which the bridge always takes)
 */
export function bridgeCommands(shell: BridgeShell, origin: string | null): string {
  const install = "npm install";
  if (!origin) return `${install}\nnpm run ffb`;
  switch (shell) {
    case "powershell":
      return `${install}\n$env:FFB_ALLOW_ORIGIN="${origin}"; npm run ffb`;
    case "cmd":
      // Two lines: `set X=Y && …` would keep the space before && in the value
      return `${install}\nset "FFB_ALLOW_ORIGIN=${origin}"\nnpm run ffb`;
    case "unix":
      return `${install}\nFFB_ALLOW_ORIGIN=${origin} npm run ffb`;
  }
}
