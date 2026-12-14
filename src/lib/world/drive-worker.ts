// SPDX-License-Identifier: AGPL-3.0-or-later
import { DriveSession } from './drive-session';
import type { DriveCommand, DriveEvent } from './drive-protocol';

const session = new DriveSession();
const send = (event: DriveEvent) => self.postMessage(event);
let last = performance.now();
let published = -Infinity;
let failed = false;

function report(error: unknown) {
  failed = true;
  send({ type: 'error', message: error instanceof Error ? error.message : String(error) });
}

self.addEventListener('message', (event: MessageEvent<DriveCommand>) => {
  try {
    const msg = event.data;
    session.command(msg);
    if (msg.type === 'init' || msg.type === 'reset' || msg.type === 'pause') {
      last = performance.now();
      published = -Infinity;
      if (msg.type !== 'pause') failed = false;
    }
  } catch (error) {
    report(error);
  }
});

// Timer wake-ups only supply a time budget. Fixed 2 ms steps (each with
// LibreCorsa's four physics substeps) are independent of presentation cadence.
setInterval(() => {
  if (failed) return;
  const now = performance.now();
  try {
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
}, 4);
