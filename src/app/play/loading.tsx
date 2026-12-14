import { LIGHTS, LOADING_ROOT, LoadingShell } from "@/components/menu/LoadingShell";

/**
 * Route fallback before the simulator mounts: the first frame of the simulator's own loading screen, drawn by the same
 * layout (LoadingShell), so nothing moves as one hands over to the other. Before any script runs, so its words are
 * the English the game boots in.
 */
export default function Loading() {
  return (
    <div className={LOADING_ROOT}>
      <LoadingShell
        value={0}
        percent={0}
        lit={0}
        lightsOut={false}
        lightsLabel={`Start lights: 0 of ${LIGHTS}`}
        stage="Starting up"
        extra={
          <>
            {/* Before any script runs, so plain markup: a page with JavaScript off, or a game that never started */}
            <noscript>
              <p className="lc-body m-0 max-w-[46ch] text-lc-chalk">LibreCorsa needs JavaScript. Turn it on for this site, then reload the page.</p>
            </noscript>
            <p className="lc-shell-late lc-body m-0 max-w-[46ch]">
              Still on 0%? On a slow connection the first start can take a minute. If this screen doesn&apos;t move,{" "}
              <a href="" className="text-lc-chalk underline decoration-lc-keyline underline-offset-4">
                reload the page
              </a>
              . LibreCorsa runs in an up-to-date Chrome, Edge, Firefox or Safari, with JavaScript and WebGL 2 on.
            </p>
          </>
        }
      />
    </div>
  );
}
