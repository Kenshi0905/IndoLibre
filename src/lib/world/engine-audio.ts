/** Free roam uses the car's existing LibreCorsa exterior loop bank. The native
 * circuit client continues to use the complete CarAudio mixer. */
import { asset } from './bundled';
import { restoreEngineLoop } from './engine-loop';
import { tyreAudio } from './tyre-audio';
interface Clip {
  file: string;
  rpm: number;
  layer: 'on' | 'off';
}
interface Voice extends Clip {
  node: AudioBufferSourceNode;
  gain: GainNode;
}

export class EngineAudio {
  private ctx?: AudioContext;
  private master?: GainNode;
  private rolling?: ReturnType<typeof tyreAudio>;
  private abort?: AbortController;
  private muted = false;
  private layers: Voice[][] = [[], []];
  private speed = 0;
  private pedal = 0;

  /** Startup is non-blocking, including when the browser awaits a user gesture. */
  async start(basePath: string, carId: 'liana' | 'lc-gt3'): Promise<void> {
    this.dispose();
    if (typeof AudioContext === 'undefined') return;
    const abort = new AbortController();
    this.abort = abort;
    const signal = abort.signal;
    try {
      const ctx = new AudioContext();
      this.ctx = ctx;
      this.speed = carId === 'liana' ? 850 : 1900;
      this.pedal = 0;
      const master = ctx.createGain();
      this.master = master;
      master.gain.value = this.muted ? 0 : 0.55;
      master.connect(ctx.destination);
      this.rolling = tyreAudio(ctx, master);
      const unlock = () => {
        if (ctx.state === 'suspended') void ctx.resume().catch(() => {});
      };
      window.addEventListener('pointerdown', unlock, { signal });
      window.addEventListener('keydown', unlock, { signal });
      unlock();

      const root = basePath.replace(/\/$/, '') + '/cars/' + carId + '/audio/';
      const get = async (path: string) => {
        const response = await asset(root + path, signal);
        if (!response.ok) throw new Error('Engine bank missing ' + path);
        return response;
      };
      const bank = await (await get('manifest.json')).json();
      const clips: Clip[] = bank.engine.ext;
      const ready = await Promise.all(
        clips.map(async (clip) => {
          const bytes = await (await get(clip.file)).arrayBuffer();
          const decoded = await ctx.decodeAudioData(bytes);
          const buffer = restoreEngineLoop(ctx, decoded, clip.rpm, bank.loopSeconds);
          return { clip, buffer };
        }),
      );
      if (signal.aborted) return;
      const time = ctx.currentTime + 0.012;
      for (const { clip, buffer } of ready) {
        const node = ctx.createBufferSource();
        node.loop = true;
        node.buffer = buffer;
        const gain = ctx.createGain();
        gain.gain.value = 0;
        node.connect(gain);
        gain.connect(master);
        this.layers[clip.layer === 'off' ? 0 : 1].push({ ...clip, node, gain });
        node.start(time);
      }
      this.layers.forEach((layer) => layer.sort((a, b) => a.rpm - b.rpm));
      this.update(this.speed, this.pedal);
    } catch {
      // Missing assets, unsupported codecs and disabled audio must never stop driving.
      if (!signal.aborted) this.dispose();
    }
  }

  update(rpm: number, throttle: number, speedKmh = 0): void {
    if (!this.ctx || !Number.isFinite(rpm) || !Number.isFinite(throttle)) return;
    this.rolling?.update(speedKmh);
    this.speed = Math.max(0, rpm);
    this.pedal = Math.max(0, Math.min(1, throttle));
    const t = this.ctx.currentTime;
    for (let j = 0; j < this.layers.length; j++) {
      const layer = this.layers[j];
      if (!layer.length) continue;
      // Equal-power crossfades across both the throttle and the RPM anchors.
      const volume = Math.sin(((j ? this.pedal : 1 - this.pedal) * Math.PI) / 2);
      let low = 0;
      while (low + 1 < layer.length && this.speed >= layer[low + 1].rpm) low++;
      const high = layer[low + 1];
      const blend = high ? Math.max(0, (this.speed - layer[low].rpm) / (high.rpm - layer[low].rpm)) : 0;
      for (let i = 0; i < layer.length; i++) {
        const voice = layer[i];
        const mix =
          i === low ? Math.cos((blend * Math.PI) / 2) : i === low + 1 ? Math.sin((blend * Math.PI) / 2) : 0;
        const rate = Math.min(4, Math.max(0.25, this.speed / voice.rpm));
        voice.node.playbackRate.setTargetAtTime(rate, t, 0.03);
        voice.gain.gain.setTargetAtTime(this.speed < 100 ? 0 : volume * mix, t, 0.035);
      }
    }
  }

  mute(muted: boolean): void {
    this.muted = muted;
    if (this.master && this.ctx) this.master.gain.setTargetAtTime(muted ? 0 : 0.55, this.ctx.currentTime, 0.02);
  }

  dispose(): void {
    this.abort?.abort();
    this.abort = undefined;
    for (const layer of this.layers) {
      for (const { node, gain } of layer) {
        node.stop();
        node.disconnect();
        gain.disconnect();
      }
      layer.length = 0;
    }
    this.rolling?.dispose();
    this.rolling = undefined;
    this.master?.disconnect();
    this.master = undefined;
    if (this.ctx && this.ctx.state !== 'closed') void this.ctx.close().catch(() => {});
    this.ctx = undefined;
  }
}
