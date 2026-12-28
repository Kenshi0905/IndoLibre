// SPDX-License-Identifier: AGPL-3.0-or-later
import type { DriveCommand } from './drive-protocol';

type Controls = Extract<DriveCommand, { type: 'controls' }>;

/** Keyboard and pointer edges reach the worker immediately. Polling analog
 * devices each frame only sends a message when a control actually changed. */
export class DriveInput {
  private readonly keys = new Set<string>();
  private readonly buttons = new Set<string>();
  private stick = 0;
  private previous?: Controls;

  constructor(private readonly send: (command: Controls) => void) {}

  clear() {
    this.keys.clear();
    this.buttons.clear();
    this.stick = 0;
    this.previous = undefined;
  }

  press(code: string, down: boolean, touch = false) {
    const held = touch ? this.buttons : this.keys;
    if (held.has(code) === down) return false;
    if (down) held.add(code);
    else held.delete(code);
    return true;
  }

  steer(value: number) {
    this.stick = value;
  }

  private held(code: string, alt?: string) {
    return Number(this.keys.has(code) || this.buttons.has(code) ||
      (alt !== undefined && (this.keys.has(alt) || this.buttons.has(alt))));
  }

  update(tilt: number, pad?: Gamepad | null): Controls {
    const axis = pad?.axes[0] ?? 0;
    const key = this.held('KeyD', 'ArrowRight') - this.held('KeyA', 'ArrowLeft');
    const analog = this.stick || tilt || (Math.abs(axis) > 0.09 ? axis : 0);
    const throttle = Math.max(this.held('KeyW', 'ArrowUp'), pad?.buttons[7]?.value ?? 0);
    const brake = Math.max(this.held('KeyS', 'ArrowDown'), pad?.buttons[6]?.value ?? 0);
    const handbrake = this.held('Space');
    const source = key || !analog ? 'keyboard' : 'pad';
    const steer = key || analog;
    const prev = this.previous;
    if (prev && prev.source === source && prev.steer === steer && prev.throttle === throttle &&
        prev.brake === brake && prev.handbrake === handbrake) return prev;
    const next: Controls = { type: 'controls', source, steer, throttle, brake, handbrake };
    this.send(next);
    this.previous = next;
    return next;
  }
}
