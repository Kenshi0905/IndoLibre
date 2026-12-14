// SPDX-License-Identifier: AGPL-3.0-or-later
// Only the transport is emulated. The worker entry and its clock run as shipped.
const { parentPort, workerData } = require('node:worker_threads');
globalThis.self = globalThis;
globalThis.addEventListener = (type, fn) => {
  if (type === 'message') parentPort.on('message', data => fn({data}));
};
globalThis.postMessage = message => parentPort.postMessage(message);
if (workerData?.bundle) require(workerData.bundle);
else {
  require('tsx/cjs');
  require('../../src/lib/world/drive-worker.ts');
}
