// SPDX-License-Identifier: AGPL-3.0-or-later
import { DriveSession } from './drive-session';
import { WORKER_INTERVAL_MS } from './drive-profile';
import type { DriveCommand, DriveEvent } from './drive-protocol';

let session = new DriveSession();
const send = (event: DriveEvent) => self.postMessage(event);
let last = performance.now();
let published = -Infinity;
let failed = false;
let warmStart = false;
let paused = false;
let timer: ReturnType<typeof setInterval> | undefined;

function report(error: unknown) {
  failed = true;
  clearInterval(timer);
  timer = undefined;
  send({ type: 'error', message: error instanceof Error ? error.message : String(error) });
}

self.addEventListener('message', (event: MessageEvent<DriveCommand | {type:"retire"}>) => {
  try {
    const msg = event.data;
    if (msg.type === 'retire') {
      // Keep compiled simulation code hot between garage visits. Drop all
      // vehicle, timing, input, and collider references before acknowledging.
      clearInterval(timer);
      timer = undefined;
      paused = true;
      session = new DriveSession();
      self.postMessage({ type: 'retired' });
      return;
    }
    session.command(msg);
    // A new drive inherits compiled code but has a fresh collider index.
    // Exercise the moving wheel probes against this ground before handing
    // over the controls. A reset within the same drive stays immediate.
    if (msg.type === 'init') warmStart = true;
    if (msg.type === 'init' || msg.type === 'reset' || msg.type === 'pause') {
      last = performance.now();
      published = -Infinity;
      if (msg.type !== 'pause') failed = false;
      // No timer wake-ups or duplicate pose messages while paused.
      if (msg.type !== 'reset') paused = msg.type === 'pause' && msg.paused;
      if (paused) {
        clearInterval(timer);
        timer = undefined;
      } else if (!failed) {
        timer ??= setInterval(wake, WORKER_INTERVAL_MS);
      }
    }
  } catch (error) {
    report(error);
  }
});

// Timer wake-ups only supply a time budget. Fixed 2 ms steps (each with
// LibreCorsa's four physics substeps) are independent of presentation cadence.
function wake() {
  if (failed) return;
  try {
    // A cold car factory can take longer than the 100 ms backlog cap. No
    // driver can control the car during construction. Start at rest and keep
    // the normal catch-up budget intact for every subsequent live wake.
    if (session.prepare(warmStart)) {
      warmStart = false;
      last = performance.now();
      published = -Infinity;
      return;
    }
    const now = performance.now();
    session.advance(now - last);
    last = now;
    if (now - published >= 1000 / 120) {
      const sample = session.snapshot();
      if (sample) send(sample);
      published = now;
    }
  } catch (error) {
    report(error);
  }
}
