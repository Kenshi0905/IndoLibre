// SPDX-License-Identifier: AGPL-3.0-or-later
// Only the optional file:// build embeds assets. Normal builds use HTTP + the upstream service worker.
declare global {
  interface Window {
    indoLibreAssets?: Record<string, string>;
  }
}
export function packed() {
  return typeof window === 'undefined' ? undefined : window.indoLibreAssets;
}
function bytes(data: string) {
  const str = atob(data);
  const output = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) output[i] = str.charCodeAt(i);
  return output;
}
export async function asset(path: string, signal?: AbortSignal) {
  const files = packed();
  if (!files) return fetch(path, { signal });
  signal?.throwIfAborted();
  if (!Object.hasOwn(files, path)) return new Response(null, { status: 404 });
  const stream = new Blob([bytes(files[path])]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream);
}
export function embeddedDriver(name: '@worker' | '@tiles' = '@worker') {
  const src = packed()?.[name];
  if (!src) return;
  const url = URL.createObjectURL(new Blob([bytes(src)], { type: 'text/javascript' }));
  const worker = new Worker(url, { type: 'module' });
  const release = () => URL.revokeObjectURL(url);
  worker.addEventListener('message', release, { once: true });
  worker.addEventListener('error', release, { once: true });
  return worker;
}
