/**
 * The game's side of the live count (cloudflare/api/presence.ts). While the game's page is open, it holds one
 * connection to <api>/live; while the page is in view it sends "ping" on it every half minute, and while hidden,
 * nothing. The server counts the connections pinged in the last minute. No body, no id, no cookie: it keeps when each
 * connection opened and nothing else. Only while the online side says the count is on and the player leaves
 * anonymous usage on.
 *
 * The connection is one request for as long as the page stays open; the heartbeat it replaces was one a minute.
 * Where a connection can't be had (a network that blocks them, a server from before them: two in a row that never
 * open), the page falls back to the heartbeat: an empty POST <api>/live once a minute while in view.
 */
import { useEffect } from "react";
import { loadPlayerSettings, subscribePlayerSettings } from "@/lib/settings/player-settings";
import { onlineSocketUrl, onlineUrl, watchOnlineConfig } from "./online-config";

/** One heartbeat a minute per tab in view: the server counts a minute's worth */
export const HEARTBEAT_MS = 60_000;
/** A ping on the connection this often while in view (ms); the server's LIVE_PING_MS */
export const PING_MS = 30_000;
/** What the page sends on the connection (the server's LIVE_PING) */
export const PING = "ping";
/** Connections in a row that close without opening before the page beats instead */
export const SOCKET_TRIES = 2;
/** After a connection that never opened: the first retry (ms) and the longest wait */
export const RETRY_FIRST_MS = 5_000;
export const RETRY_MAX_MS = 5 * 60_000;
/** After an open connection closes (a deploy closes them all at once): back within this long (ms), spread out */
export const REOPEN_MAX_MS = 15_000;

/** When this page last sent a heartbeat: a tab never sends two within the minute, however often it is shown and hidden */
let lastSentMs = Number.NEGATIVE_INFINITY;

/**
 * When the next heartbeat is due (ms from now), or null while the page is hidden. Kept apart from the timers so the
 * rule can be checked on its own: in view, one at once unless one went out in the last minute, then one a minute.
 */
export function nextHeartbeatInMs(visible: boolean, nowMs: number, lastMs: number): number | null {
  if (!visible) return null;
  return Math.max(0, lastMs + HEARTBEAT_MS - nowMs);
}

/**
 * The wait before the next connection (ms): after one that was open, a spread-out moment (`random` in [0, 1)); after
 * `failed` in a row that never opened, 5 s, 10 s, 20 s... up to five minutes
 */
export function reconnectInMs(failed: number, random: number): number {
  if (failed <= 0) return Math.round(1_000 + random * (REOPEN_MAX_MS - 1_000));
  return Math.min(RETRY_MAX_MS, RETRY_FIRST_MS * 2 ** Math.min(failed - 1, 20));
}

/** The part of a WebSocket the count uses */
export interface LiveSocket {
  onopen: (() => void) | null;
  onclose: (() => void) | null;
  onerror: (() => void) | null;
  send(data: string): void;
  close(code?: number): void;
}

/** What the count runs on: the browser, or a check's fakes */
export interface LiveCountEnv {
  /** POST here for a heartbeat */
  beatUrl: string;
  /** The connection's address; null where there is none (the page beats) */
  socketUrl: string | null;
  openSocket: ((url: string) => LiveSocket) | null;
  beat: (url: string) => void;
  now: () => number;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (id: unknown) => void;
  visible: () => boolean;
  random: () => number;
}

export interface LiveCount {
  /** The count wanted or not (the server's switch and the player's choice together), or the page shown or hidden */
  update(wanted: boolean): void;
  stop(): void;
}

/** The count's connection, pings and fallback heartbeats; `update` with each change, `stop` when the page goes */
export function startLiveCount(env: LiveCountEnv): LiveCount {
  let wanted = false;
  let stopped = false;
  /** Beating instead of connecting: no connection to be had */
  let beating = env.socketUrl === null || env.openSocket === null;
  let socket: LiveSocket | null = null;
  let opened = false;
  /** Connections in a row that closed without opening */
  let failed = 0;
  let lastPingMs = Number.NEGATIVE_INFINITY;
  let pingTimer: unknown = null;
  let beatTimer: unknown = null;
  let retryTimer: unknown = null;

  const clear = (id: unknown): null => {
    if (id !== null) env.clearTimer(id);
    return null;
  };

  const closeSocket = () => {
    pingTimer = clear(pingTimer);
    const s = socket;
    socket = null;
    opened = false;
    if (!s) return;
    s.onopen = s.onclose = s.onerror = null;
    try {
      s.close(1000);
    } catch {
      // Closed already
    }
  };

  const ping = () => {
    if (!socket || !opened) return;
    try {
      socket.send(PING);
    } catch {
      // Its close follows
    }
    lastPingMs = env.now();
  };

  /** In view: a ping once PING_MS has passed since the last one (at once if it has); hidden: none */
  const schedulePing = () => {
    pingTimer = clear(pingTimer);
    if (!socket || !opened || !env.visible()) return;
    pingTimer = env.setTimer(() => {
      pingTimer = null;
      if (!env.visible()) return;
      ping();
      schedulePing();
    }, Math.max(0, lastPingMs + PING_MS - env.now()));
  };

  const scheduleBeat = () => {
    beatTimer = clear(beatTimer);
    const wait = nextHeartbeatInMs(env.visible(), env.now(), lastSentMs);
    if (wait === null) return;
    beatTimer = env.setTimer(() => {
      beatTimer = null;
      if (stopped || !wanted || !env.visible()) return;
      lastSentMs = env.now();
      env.beat(env.beatUrl);
      scheduleBeat();
    }, wait);
  };

  const connect = () => {
    if (!env.socketUrl || !env.openSocket) return;
    let s: LiveSocket;
    try {
      s = env.openSocket(env.socketUrl);
    } catch {
      onClosed(false);
      return;
    }
    socket = s;
    opened = false;
    s.onopen = () => {
      if (socket !== s) return;
      opened = true;
      failed = 0;
      // The server counts a connection from its opening: the first ping is due a ping's time later
      lastPingMs = env.now();
      schedulePing();
    };
    s.onclose = () => {
      if (socket !== s) return;
      const wasOpen = opened;
      socket = null;
      opened = false;
      pingTimer = clear(pingTimer);
      onClosed(wasOpen);
    };
    // A failed connection closes too: its close does the rest
  };

  const onClosed = (wasOpen: boolean) => {
    if (!wasOpen) failed++;
    if (failed >= SOCKET_TRIES) beating = true;
    if (beating) {
      apply();
      return;
    }
    retryTimer = clear(retryTimer);
    retryTimer = env.setTimer(() => {
      retryTimer = null;
      apply();
    }, reconnectInMs(wasOpen ? 0 : failed, env.random()));
  };

  const apply = () => {
    if (stopped || !wanted) {
      closeSocket();
      beatTimer = clear(beatTimer);
      retryTimer = clear(retryTimer);
      return;
    }
    if (beating) {
      closeSocket();
      scheduleBeat();
      return;
    }
    // A hidden page keeps an open connection (unpinged) but opens none
    if (socket) schedulePing();
    else if (retryTimer === null && env.visible()) connect();
  };

  return {
    update(next: boolean) {
      wanted = next;
      apply();
    },
    stop() {
      stopped = true;
      apply();
    },
  };
}

/** Holds the count's connection for as long as the calling component (the game's page) is mounted and anonymous usage is on */
export function useLiveHeartbeat(): void {
  useEffect(() => {
    const beatUrl = onlineUrl("/live");
    if (!beatUrl) return;
    const count = startLiveCount({
      beatUrl,
      socketUrl: onlineSocketUrl("/live"),
      // Its handlers take no event here: assigning ours to a WebSocket's is safe
      openSocket: typeof WebSocket === "function" ? (url) => new WebSocket(url) as unknown as LiveSocket : null,
      beat: (url) =>
        void fetch(url, { method: "POST", credentials: "omit", cache: "no-store" }).catch(() => {
          // Not counted this minute, and nothing to tell the player
        }),
      now: Date.now,
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
      visible: () => document.visibilityState !== "hidden",
      random: Math.random,
    });
    let on = false;
    let optedIn = loadPlayerSettings().profile.anonymousUsage;
    const apply = () => count.update(on && optedIn);
    // Followed, not asked once: a server out of reach at start is counted once it answers
    const unwatch = watchOnlineConfig((online) => {
      on = online.config.live;
      apply();
    });
    const unsubSettings = subscribePlayerSettings((s) => {
      if (optedIn === s.profile.anonymousUsage) return;
      optedIn = s.profile.anonymousUsage;
      apply();
    });
    document.addEventListener("visibilitychange", apply);
    return () => {
      unwatch();
      unsubSettings();
      document.removeEventListener("visibilitychange", apply);
      count.stop();
    };
  }, []);
}
