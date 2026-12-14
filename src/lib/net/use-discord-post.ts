"use client";

/**
 * The "Post to Discord" control's state (discord-webhook.ts): the league's webhook link from this browser, or one being
 * typed; kept only after a post through it worked, so a mistyped link is never remembered
 */
import { useCallback, useEffect, useState } from "react";
import { cleanWebhookUrl, loadWebhook, postToDiscord, saveWebhook, type DiscordPost, type PostResult } from "./discord-webhook";

export type DiscordPostState = { kind: "idle" } | { kind: "posting" } | { kind: "posted" } | { kind: "failed"; result: Exclude<PostResult, { ok: true }> };

export function useDiscordPost() {
  const [webhook, setWebhook] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [editing, setEditing] = useState(true);
  const [state, setState] = useState<DiscordPostState>({ kind: "idle" });

  useEffect(() => {
    const kept = loadWebhook();
    setWebhook(kept);
    setEditing(kept === null);
  }, []);

  const url = editing ? cleanWebhookUrl(draft) : webhook;

  const post = useCallback(
    async (make: () => DiscordPost | null) => {
      if (!url) {
        setState({ kind: "failed", result: { ok: false, reason: "bad_url" } });
        return;
      }
      const p = make();
      if (!p) return;
      setState({ kind: "posting" });
      const result = await postToDiscord(url, p);
      if (result.ok) {
        saveWebhook(url);
        setWebhook(url);
        setEditing(false);
        setDraft("");
        setState({ kind: "posted" });
      } else {
        setState({ kind: "failed", result });
      }
    },
    [url]
  );

  return {
    /** The link kept in this browser */
    webhook,
    draft,
    setDraft: (v: string) => {
      setDraft(v);
      if (state.kind === "failed") setState({ kind: "idle" });
    },
    /** A link is being typed (none kept, or the organiser is changing it) */
    editing,
    /** The link a post would go to now; null when none is usable */
    url,
    change: () => {
      setEditing(true);
      setDraft("");
      setState({ kind: "idle" });
    },
    cancelChange: () => {
      setEditing(webhook === null);
      setDraft("");
      setState({ kind: "idle" });
    },
    /** Forgets the kept link in this browser */
    forget: () => {
      saveWebhook(null);
      setWebhook(null);
      setEditing(true);
      setDraft("");
      setState({ kind: "idle" });
    },
    state,
    post,
    /** A new results file or table: the next post is a new one, not "posted" */
    reset: () => setState({ kind: "idle" }),
  };
}
