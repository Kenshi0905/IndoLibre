/**
 * Posting a league's results or standings to its own Discord channel through the channel's webhook. The post goes
 * from the organiser's browser straight to Discord (its API answers browsers from any site), so nothing passes through
 * LibreCorsa's servers and it costs nobody anything. The webhook link is kept in that browser only: never in a room,
 * a results file or a championship file.
 */

/** A Discord webhook link, and nothing else: the post can't be pointed anywhere but Discord */
const WEBHOOK_RE = /^https:\/\/(?:(?:canary|ptb)\.)?discord(?:app)?\.com\/api\/(?:v\d{1,2}\/)?webhooks\/(\d{15,22})\/([A-Za-z0-9_-]{20,100})$/;

const STORE_KEY = 'lc.leagueDiscordWebhook';

/** Discord's own error codes the post tells apart */
const UNKNOWN_WEBHOOK = 10015;
const INVALID_TOKEN = 50027;
const FORUM_NEEDS_THREAD = 220001;

/** A thread's name in a forum channel (Discord's limit) */
const THREAD_NAME_MAX = 100;

/** The webhook link as pasted, tidied (spaces, a trailing slash, a query), or null when it isn't one */
export function cleanWebhookUrl(raw: string): string | null {
  const s = raw.trim().replace(/[?#].*$/, '').replace(/\/+$/, '');
  return WEBHOOK_RE.test(s) ? s : null;
}

/** The end of the link to show, so the organiser can tell which webhook it is without the whole secret on screen */
export function webhookHint(url: string): string {
  const m = WEBHOOK_RE.exec(url);
  return m ? `…/${m[1].slice(-4)}/${m[2].slice(0, 4)}…` : '';
}

export function loadWebhook(): string | null {
  try {
    const v = (globalThis as { localStorage?: Storage }).localStorage?.getItem(STORE_KEY);
    return v ? cleanWebhookUrl(v) : null;
  } catch {
    return null;
  }
}

export function saveWebhook(url: string | null): void {
  try {
    const store = (globalThis as { localStorage?: Storage }).localStorage;
    if (url) store?.setItem(STORE_KEY, url);
    else store?.removeItem(STORE_KEY);
  } catch {
    // Storage off: the link lasts as long as the page
  }
}

export interface DiscordPost {
  /** The message (Markdown, up to Discord's 2000 characters) */
  content: string;
  /** In a forum channel, the new thread's name */
  threadName: string;
  /** A file to attach (a results or championship file) */
  file?: { name: string; text: string; type: string };
}

export type PostResult =
  | { ok: true }
  | { ok: false; reason: 'bad_url' | 'unknown_webhook' | 'network' }
  | { ok: false; reason: 'rate_limited'; retryS: number }
  | { ok: false; reason: 'refused'; status: number };

type FetchLike = (url: string, init: { method: string; body: FormData }) => Promise<{ ok: boolean; status: number; headers: { get(name: string): string | null }; json(): Promise<unknown> }>;

function body(post: DiscordPost, withThread: boolean): FormData {
  const form = new FormData();
  form.append(
    'payload_json',
    JSON.stringify({
      content: post.content,
      // Driver names are typed by players: none of them may ping anyone (`@everyone`, a role)
      allowed_mentions: { parse: [] },
      ...(withThread ? { thread_name: Array.from(post.threadName).slice(0, THREAD_NAME_MAX).join('') } : {}),
      ...(post.file ? { attachments: [{ id: 0, filename: post.file.name }] } : {}),
    }),
  );
  if (post.file) form.append('files[0]', new Blob([post.file.text], { type: post.file.type }), post.file.name);
  return form;
}

/**
 * Posts to the webhook. A form body needs no preflight, and Discord's answer is readable from any site, so its errors
 * are told apart: a deleted webhook, a rate limit, a forum channel (posted again as a new thread)
 */
export async function postToDiscord(url: string, post: DiscordPost, fetchImpl: FetchLike = fetch as unknown as FetchLike): Promise<PostResult> {
  const hook = cleanWebhookUrl(url);
  if (!hook) return { ok: false, reason: 'bad_url' };
  let withThread = false;
  for (let attempt = 0; attempt < 2; attempt++) {
    let res: Awaited<ReturnType<FetchLike>>;
    try {
      res = await fetchImpl(`${hook}?wait=true`, { method: 'POST', body: body(post, withThread) });
    } catch {
      return { ok: false, reason: 'network' };
    }
    if (res.ok) return { ok: true };
    const answer = (await res.json().catch(() => null)) as { code?: unknown; retry_after?: unknown } | null;
    if (res.status === 429) {
      const after = Number(answer?.retry_after ?? res.headers.get('Retry-After'));
      return { ok: false, reason: 'rate_limited', retryS: Number.isFinite(after) && after > 0 ? Math.ceil(after) : 5 };
    }
    if (res.status === 404 || res.status === 401 || answer?.code === UNKNOWN_WEBHOOK || answer?.code === INVALID_TOKEN) return { ok: false, reason: 'unknown_webhook' };
    if (answer?.code === FORUM_NEEDS_THREAD && !withThread) {
      withThread = true;
      continue;
    }
    return { ok: false, reason: 'refused', status: res.status };
  }
  return { ok: false, reason: 'refused', status: 400 };
}
