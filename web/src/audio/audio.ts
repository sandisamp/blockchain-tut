// Every sound is synthesised here; there are no samples. Starts after the first user gesture.
export type SoundName = 'card' | 'chips' | 'chipsBig' | 'check' | 'fold' | 'win' | 'turn' | 'shuffle' | 'click';

const rnd = (a: number, b: number): number => a + Math.random() * (b - a);

class Audio {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private dry!: GainNode;
  private noise!: AudioBuffer;
  private room: { gain: GainNode; stop(): void } | null = null;
  private volume = 0.7;
  private muted = false;
  private ambience = false;
  private last = new Map<SoundName, number>();

  /** Arms a one-time listener: browsers only allow sound after a gesture. */
  arm(): void {
    const go = () => { this.start(); if (this.ctx?.state === 'running') { removeEventListener('pointerdown', go); removeEventListener('keydown', go); } };
    addEventListener('pointerdown', go); addEventListener('keydown', go);
  }

  private start(): void {
    if (this.ctx) { void this.ctx.resume(); return; }
    if (typeof AudioContext === 'undefined') return;
    const ctx = new AudioContext({ latencyHint: 'interactive' });
    this.ctx = ctx;
    const squash = ctx.createDynamicsCompressor();
    squash.threshold.value = -14; squash.ratio.value = 4;
    this.master = ctx.createGain();
    this.master.connect(squash).connect(ctx.destination);
    this.dry = ctx.createGain();
    this.dry.connect(this.master);
    // A short, dark room so nothing sounds pasted on.
    const reverb = ctx.createConvolver();
    const len = Math.floor(ctx.sampleRate * 0.9);
    const ir = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const d = ir.getChannelData(ch); let lp = 0;
      for (let i = 0; i < len; i++) { lp += 0.35 * (rnd(-1, 1) - lp); d[i] = lp * Math.pow(1 - i / len, 4); }
    }
    reverb.buffer = ir;
    const wet = ctx.createGain(); wet.gain.value = 0.22;
    this.dry.connect(reverb).connect(wet).connect(this.master);
    this.noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const n = this.noise.getChannelData(0);
    for (let i = 0; i < n.length; i++) n[i] = rnd(-1, 1);
    this.apply();
  }

  configure(o: { volume: number; muted: boolean; ambience: boolean }): void {
    this.volume = o.volume; this.muted = o.muted; this.ambience = o.ambience;
    this.apply();
  }
  private apply(): void {
    if (!this.ctx) return;
    this.master.gain.setTargetAtTime(this.muted ? 0 : this.volume ** 1.6, this.ctx.currentTime, 0.03);
    if (this.ambience && !this.muted) this.room ??= this.startRoom();
    else if (this.room) { this.room.stop(); this.room = null; }
  }

  private out(pan: number): AudioNode {
    const p = this.ctx!.createStereoPanner(); p.pan.value = pan; p.connect(this.dry); return p;
  }
  private env(at: number, peak: number, attack: number, decay: number, to: AudioNode): GainNode {
    const g = this.ctx!.createGain();
    g.gain.setValueAtTime(0.0001, at);
    g.gain.exponentialRampToValueAtTime(peak, at + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, at + attack + decay);
    g.connect(to); return g;
  }
  private swish(at: number, from: number, to: number, dur: number, peak: number, q = 0.9, pan = 0): void {
    const ctx = this.ctx!;
    const src = ctx.createBufferSource(); src.buffer = this.noise;
    const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = q;
    f.frequency.setValueAtTime(from, at); f.frequency.exponentialRampToValueAtTime(to, at + dur);
    src.connect(f).connect(this.env(at, peak, dur * 0.3, dur * 0.7, this.out(pan)));
    src.start(at, Math.random() * 1.5, dur + 0.05);
  }
  private tone(at: number, freq: number, dur: number, peak: number, type: OscillatorType = 'sine', attack = 0.002, glide = 1, pan = 0): void {
    const o = this.ctx!.createOscillator(); o.type = type;
    o.frequency.setValueAtTime(freq, at);
    if (glide !== 1) o.frequency.exponentialRampToValueAtTime(freq * glide, at + dur);
    o.connect(this.env(at, peak, attack, dur, this.out(pan)));
    o.start(at); o.stop(at + attack + dur + 0.05);
  }
  // Two clay discs touching: a tiny click, then a few inharmonic partials that die fast.
  private clink(at: number, level: number): void {
    const base = rnd(2150, 2750), pan = rnd(-0.25, 0.25);
    for (const [m, l, d] of [[1, 1, 0.05], [1.61, 0.55, 0.036], [2.43, 0.35, 0.024], [3.3, 0.16, 0.014]] as const) this.tone(at, base * m, d * rnd(0.85, 1.25), level * l, 'sine', 0.0008, 0.985, pan);
    this.swish(at, 5200, 3800, 0.014, level * 0.8, 0.7, pan);
    this.tone(at, 420, 0.03, level * 0.35, 'sine', 0.001, 0.8, pan);
  }

  play(name: SoundName): void {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running' || this.muted) return;
    const t = ctx.currentTime + 0.005;
    if (t - (this.last.get(name) ?? -1) < 0.03) return;
    this.last.set(name, t);
    switch (name) {
      case 'card': this.swish(t, rnd(1500, 1900), rnd(3600, 4400), 0.11, 0.17); this.swish(t + 0.085, 900, 500, 0.03, 0.12); break;
      case 'chips': for (let i = 0, at = t; i < 4; i++, at += rnd(0.028, 0.06)) this.clink(at, rnd(0.05, 0.09)); break;
      case 'chipsBig': for (let i = 0, at = t; i < 13; i++, at += rnd(0.02, 0.055)) this.clink(at, rnd(0.045, 0.1) * (1 - i * 0.045)); break;
      case 'check': for (const at of [t, t + 0.13]) { this.tone(at, 170, 0.07, 0.4, 'sine', 0.001, 0.55); this.swish(at, 900, 260, 0.03, 0.22, 0.6); } break;
      case 'fold': this.swish(t, 1500, 500, 0.2, 0.12); this.swish(t + 0.16, 700, 350, 0.05, 0.1); break;
      case 'shuffle': for (let i = 0; i < 26; i++) this.swish(t + i * 0.021 + rnd(0, 0.006), rnd(1900, 2900), 1300, 0.018, 0.05 + 0.07 * Math.sin((i / 26) * Math.PI), 1.4); this.swish(t + 0.6, 1200, 3000, 0.2, 0.08); break;
      case 'turn': this.bell(t, 659.25, 0.12); this.bell(t + 0.13, 987.77, 0.1); break;
      case 'win': [392, 493.88, 587.33, 783.99].forEach((f, i) => this.bell(t + i * 0.085, f, 0.11, 1.5)); break;
      case 'click': this.swish(t, 2400, 1600, 0.012, 0.05); break;
    }
  }
  private bell(at: number, f: number, level: number, dur = 0.8): void {
    this.tone(at, f, dur, level, 'sine', 0.006); this.tone(at, f * 2.01, dur * 0.45, level * 0.3, 'sine', 0.004); this.tone(at, f * 3.98, dur * 0.16, level * 0.12, 'sine', 0.002);
  }

  // Low air plus a slow murmur; quiet enough to forget about.
  private startRoom(): { gain: GainNode; stop(): void } {
    const ctx = this.ctx!, gain = ctx.createGain(), nodes: (AudioBufferSourceNode | OscillatorNode)[] = [];
    gain.gain.value = 0; gain.gain.setTargetAtTime(1, ctx.currentTime, 1.5); gain.connect(this.master);
    for (const [freq, q, level, lfo] of [[110, 0.4, 0.09, 0.05], [360, 0.8, 0.02, 0.11], [820, 1.1, 0.007, 0.17]] as const) {
      const src = ctx.createBufferSource(); src.buffer = this.noise; src.loop = true; src.playbackRate.value = rnd(0.7, 0.9);
      const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = freq; f.Q.value = q;
      const g = ctx.createGain(); g.gain.value = level;
      const osc = ctx.createOscillator(); osc.frequency.value = lfo; const depth = ctx.createGain(); depth.gain.value = level * 0.45;
      osc.connect(depth).connect(g.gain); src.connect(f).connect(g).connect(gain); src.start(); osc.start(); nodes.push(src, osc);
    }
    return { gain, stop: () => { gain.gain.setTargetAtTime(0, ctx.currentTime, 0.4); setTimeout(() => { nodes.forEach((n) => n.stop()); gain.disconnect(); }, 2000); } };
  }
}
export const audio = new Audio();
