/**
 * A worker thread of the racing-line optimiser (scripts/ai/lib/line-workers.ts): the module serves the jobs it is
 * sent when loaded as a worker's script. Its own file, so the launcher's converter bundles it as a script of its own
 * (launcher/converter/build.mjs).
 */
import './line-workers';
