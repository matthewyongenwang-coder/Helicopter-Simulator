import { isHeli, kindOf, type VehicleKind, type VehicleSpec } from '../data/vehicles';
import type { AircraftVisual } from '../data/aircraftVisual';
import { Warn } from '../sim/types';

/** What the sound needs from the simulation each frame. */
export interface AudioFrame {
  dt: number;
  /** Rotor speed, fraction of nominal. */
  rotorN: number;
  engineOn: boolean;
  /** Thrust relative to weight (load on the blades). */
  load: number;
  torque: number;
  airspeed: number;
  /** Descending through the rotor's own wake: blade slap. */
  slapBoost: number;
  vibration: number;
  warnings: number;
  cockpit: boolean;
  precip: number;
  snow: boolean;
  paused: boolean;
  destroyed: boolean;
  autohover: boolean;
  /** Jets: afterburner lit. Ground vehicles: speed over the ground, m/s. */
  afterburner?: boolean;
  groundSpeed?: number;
}

/**
 * Engine and rotor sound synthesised with Web Audio, no samples.
 *
 *   rotor:   noise amplitude-modulated by a pulse train at the blade-passing
 *            frequency (the "wop"), plus a low thump at the same rate
 *   turbine: two detuned tones at the gas-generator frequency and a hiss
 *   gearbox: a filtered sawtooth rumble
 *   wind, rain: filtered noise
 *   alerts:  master caution chime, autohover tones
 *   events:  layered blasts (shock, thump, body, rumble, debris), ground
 *            impacts and thunder, built from brown and pink noise through an
 *            outdoor reverb, so they land as dull and heavy, never metallic
 */
export class FlightAudio {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private outside!: BiquadFilterNode;
  private noise!: AudioBuffer;
  /** Brown (1/f²) and pink (1/f) noise: the deep, solid stuff blasts and crashes are made of. */
  private brown!: AudioBuffer;
  private pink!: AudioBuffer;
  /** Outdoor reverb send: ground reflections and a long, darkening tail. */
  private reverbIn!: GainNode;
  /** Soft saturation for blasts: weight without the harsh edge of clipping. */
  private boomBus!: WaveShaperNode;
  private nodes: { stop(): void }[] = [];
  private p: {
    slapOsc: OscillatorNode;
    slapDepth: GainNode;
    slapGain: GainNode;
    slapFilter: BiquadFilterNode;
    thumpOsc: OscillatorNode;
    thumpGain: GainNode;
    turbA: OscillatorNode;
    turbB: OscillatorNode;
    turbGain: GainNode;
    hissGain: GainNode;
    hissFilter: BiquadFilterNode;
    rumble: OscillatorNode;
    rumbleGain: GainNode;
    windGain: GainNode;
    windFilter: BiquadFilterNode;
    rainGain: GainNode;
    rainFilter: BiquadFilterNode;
  } | null = null;
  private aircraft: VehicleSpec | null = null;
  private mode: VehicleKind = 'heli';
  /** Jet and ground-vehicle engine sound (the helicopter's rotor graph is not built for them). */
  private e: {
    whine: OscillatorNode;
    whineGain: GainNode;
    roarGain: GainNode;
    roarFilter: BiquadFilterNode;
    abGain: GainNode;
    engine: OscillatorNode;
    engine2: OscillatorNode;
    engineGain: GainNode;
    engineFilter: BiquadFilterNode;
    clatter: OscillatorNode;
    clatterDepth: GainNode;
    clatterGain: GainNode;
    windGain: GainNode;
    windFilter: BiquadFilterNode;
    rainGain: GainNode;
  } | null = null;
  private visual: AircraftVisual | null = null;
  private volume = 0.7;
  /** Gas generator speed, lags the rotor. */
  private ng = 0;
  private prevWarn = 0;
  private prevAuto = false;
  private muted = false;

  get running(): boolean {
    return !!this.ctx && this.ctx.state === 'running';
  }

  /** Audio can only start after a user gesture. */
  unlock(): void {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') void this.ctx.resume();
      return;
    }
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    const ctx = new AC();
    this.ctx = ctx;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -12;
    comp.knee.value = 8;
    comp.ratio.value = 5;
    comp.attack.value = 0.004;
    // A slow release so a blast's tail is not pumped back up under it.
    comp.release.value = 0.35;
    comp.connect(ctx.destination);
    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : this.volume;
    this.master.connect(comp);
    // Everything outside the cabin goes through this, so the cockpit view can muffle it.
    this.outside = ctx.createBiquadFilter();
    this.outside.type = 'lowpass';
    this.outside.frequency.value = 18000;
    this.outside.connect(this.master);
    const len = ctx.sampleRate * 2;
    this.noise = ctx.createBuffer(1, len, ctx.sampleRate);
    const ch = this.noise.getChannelData(0);
    for (let i = 0; i < len; i++) ch[i] = Math.random() * 2 - 1;
    this.brown = makeBrown(ctx, 4);
    this.pink = makePink(ctx, 4);
    const verb = ctx.createConvolver();
    verb.buffer = makeOutdoorIR(ctx, 3.2);
    this.reverbIn = ctx.createGain();
    this.reverbIn.gain.value = 0.55;
    this.reverbIn.connect(verb).connect(this.outside);
    this.boomBus = ctx.createWaveShaper();
    this.boomBus.curve = softClipCurve(2.0);
    this.boomBus.oversample = '2x';
    this.boomBus.connect(this.outside);
    if (this.aircraft && this.visual) this.build();
  }

  setVolume(v: number): void {
    this.volume = v;
    if (this.ctx) this.master.gain.setTargetAtTime(this.muted ? 0 : v, this.ctx.currentTime, 0.05);
  }

  setMuted(m: boolean): void {
    this.muted = m;
    this.setVolume(this.volume);
  }

  setAircraft(d: VehicleSpec, v: AircraftVisual): void {
    this.aircraft = d;
    this.mode = kindOf(d);
    this.visual = v;
    this.ng = 0;
    if (this.ctx) this.build();
  }

  private noiseSource(): AudioBufferSourceNode {
    const s = this.ctx!.createBufferSource();
    s.buffer = this.noise;
    s.loop = true;
    s.start(0, Math.random() * 1.5);
    this.nodes.push(s);
    return s;
  }

  private osc(type: OscillatorType | PeriodicWave, f: number): OscillatorNode {
    const o = this.ctx!.createOscillator();
    if (type instanceof PeriodicWave) o.setPeriodicWave(type);
    else o.type = type;
    o.frequency.value = f;
    o.start();
    this.nodes.push(o);
    return o;
  }

  private gain(v = 0): GainNode {
    const g = this.ctx!.createGain();
    g.gain.value = v;
    return g;
  }

  private filter(type: BiquadFilterType, f: number, q = 0.7): BiquadFilterNode {
    const b = this.ctx!.createBiquadFilter();
    b.type = type;
    b.frequency.value = f;
    b.Q.value = q;
    return b;
  }

  /** (Re)build the voice graph for the current aircraft. */
  private build(): void {
    for (const n of this.nodes) n.stop();
    this.nodes = [];
    if (this.mode !== 'heli') {
      this.p = null;
      this.buildEngine();
      return;
    }
    this.e = null;
    const ctx = this.ctx!, v = this.visual!.audio;
    const out = this.outside;

    // A sharp, one-sided pulse per blade passage: the sum of harmonics with a soft rolloff.
    const H = 24;
    const real = new Float32Array(H), imag = new Float32Array(H);
    for (let k = 1; k < H; k++) real[k] = Math.pow(0.86 - 0.18 * (1 - v.slap), k) * (1 + 0.6 * v.slap);
    const pulse = ctx.createPeriodicWave(real, imag);

    // Rotor "wop": band-passed noise whose loudness follows the pulse.
    const slapGain = this.gain(0);
    const slapDepth = this.gain(0);
    const slapOsc = this.osc(pulse, 15);
    slapOsc.connect(slapDepth).connect(slapGain.gain);
    const slapFilter = this.filter('bandpass', 420, 0.8);
    this.noiseSource().connect(slapFilter).connect(slapGain).connect(out);

    // Low thump at the same rate.
    const thumpGain = this.gain(0);
    const thumpOsc = this.osc(pulse, 15);
    thumpOsc.connect(this.filter('lowpass', 140, 0.9)).connect(thumpGain).connect(out);

    // Turbine whine: two tones a little apart, and combustion hiss.
    const turbGain = this.gain(0);
    const turbA = this.osc('sine', v.turbineHz);
    const turbB = this.osc('triangle', v.turbineHz * 0.503);
    turbA.connect(turbGain);
    turbB.connect(this.gain(0.35)).connect(turbGain);
    turbGain.connect(this.master);
    const hissGain = this.gain(0);
    const hissFilter = this.filter('bandpass', 2600, 0.6);
    this.noiseSource().connect(hissFilter).connect(hissGain).connect(out);

    // Gearbox rumble.
    const rumbleGain = this.gain(0);
    const rumble = this.osc('sawtooth', v.rumbleHz);
    rumble.connect(this.filter('lowpass', v.rumbleHz * 3, 1.2)).connect(rumbleGain).connect(this.master);

    // Wind and rain.
    const windGain = this.gain(0);
    const windFilter = this.filter('lowpass', 400, 0.5);
    this.noiseSource().connect(windFilter).connect(windGain).connect(this.master);
    const rainGain = this.gain(0);
    const rainFilter = this.filter('highpass', 1800, 0.4);
    this.noiseSource().connect(rainFilter).connect(rainGain).connect(this.master);


    this.p = { slapOsc, slapDepth, slapGain, slapFilter, thumpOsc, thumpGain, turbA, turbB, turbGain, hissGain, hissFilter, rumble, rumbleGain, windGain, windFilter, rainGain, rainFilter };
  }

  /**
   * Jets: a turbine whine that climbs with the spool, a broad roar of exhaust
   * noise, and the deep, ragged rumble of the afterburner. Ground vehicles: the
   * engine's firing note (or a turbine's whine for the tank), and the clatter of
   * track links or the hum of tyres, both following the speed.
   */
  private buildEngine(): void {
    const ctx = this.ctx!, out = this.outside;
    const whineGain = this.gain(0);
    const whine = this.osc('sine', 3000);
    whine.connect(whineGain).connect(this.master);
    const roarGain = this.gain(0);
    const roarFilter = this.filter('lowpass', 600, 0.6);
    const roar = ctx.createBufferSource();
    roar.buffer = this.pink;
    roar.loop = true;
    roar.start();
    this.nodes.push(roar);
    roar.connect(roarFilter).connect(roarGain).connect(out);
    const abGain = this.gain(0);
    const ab = ctx.createBufferSource();
    ab.buffer = this.brown;
    ab.loop = true;
    ab.start();
    this.nodes.push(ab);
    ab.connect(this.filter('lowpass', 220, 0.8)).connect(abGain).connect(out);
    const engineGain = this.gain(0);
    const engineFilter = this.filter('lowpass', 300, 1.4);
    const engine = this.osc('sawtooth', 30);
    const engine2 = this.osc('square', 15);
    engine.connect(engineFilter);
    engine2.connect(this.gain(0.5)).connect(engineFilter);
    engineFilter.connect(engineGain).connect(out);
    const clatterGain = this.gain(0);
    const clatterDepth = this.gain(0);
    const clatter = this.osc('square', 10);
    clatter.connect(clatterDepth).connect(clatterGain.gain);
    this.noiseSource().connect(this.filter('bandpass', 900, 1.2)).connect(clatterGain).connect(out);
    const windGain = this.gain(0);
    const windFilter = this.filter('lowpass', 400, 0.5);
    this.noiseSource().connect(windFilter).connect(windGain).connect(this.master);
    const rainGain = this.gain(0);
    this.noiseSource().connect(this.filter('highpass', 1800, 0.4)).connect(rainGain).connect(this.master);
    this.e = { whine, whineGain, roarGain, roarFilter, abGain, engine, engine2, engineGain, engineFilter, clatter, clatterDepth, clatterGain, windGain, windFilter, rainGain };
  }

  private updateEngine(f: AudioFrame): void {
    const e = this.e!, d = this.aircraft!;
    const t = this.ctx!.currentTime;
    const set = (param: AudioParam, value: number, k = 0.08) => param.setTargetAtTime(value, t, k);
    const quiet = f.paused || f.destroyed ? 0 : 1;
    const n = Math.max(0, Math.min(1.1, f.rotorN));
    const inside = f.cockpit ? 0.5 : 1;
    const prop = this.mode === 'jet' ? (d as { engine?: { prop?: { rpm: number; blades: number } } }).engine?.prop : undefined;
    if (prop) {
      // Turboprops: the deep drone of the blades passing (four props, beating a little against
      // each other), a softer turbine whine and less exhaust roar than a jet.
      const bpf = (prop.rpm / 60) * prop.blades * Math.max(0.05, n);
      set(e.engine.frequency, bpf, 0.3);
      set(e.engine2.frequency, bpf * 0.5 + 0.7, 0.3);
      set(e.engineFilter.frequency, 180 + 420 * n * (0.6 + 0.4 * f.torque));
      set(e.engineGain.gain, 0.14 * n * (0.5 + 0.5 * f.torque) * quiet * (f.cockpit ? 0.8 : 1));
      set(e.whine.frequency, 700 + 1500 * n, 0.25);
      set(e.whineGain.gain, 0.006 * n * n * quiet);
      set(e.roarGain.gain, 0.07 * n * n * (0.5 + 0.5 * f.torque) * quiet * inside);
      set(e.roarFilter.frequency, 220 + 700 * n);
      set(e.abGain.gain, 0);
      set(e.clatterGain.gain, 0);
    } else if (this.mode === 'jet') {
      set(e.whine.frequency, 900 + 4200 * n, 0.2);
      set(e.whineGain.gain, 0.012 * n * n * quiet * (f.cockpit ? 1.4 : 1));
      set(e.roarGain.gain, 0.16 * n * n * (0.6 + 0.4 * f.torque) * quiet * inside);
      set(e.roarFilter.frequency, 300 + 1500 * n);
      set(e.abGain.gain, (f.afterburner ? 0.55 : 0) * quiet * inside, 0.25);
      set(e.engineGain.gain, 0);
      set(e.clatterGain.gain, 0);
    } else {
      const g = d as { class?: string; tracked?: boolean };
      const turbine = g.class === 'mbt';
      const speed = f.groundSpeed ?? 0;
      // Firing note: about 25 Hz at idle to 75 Hz flat out (diesels); the tank's turbine whines instead.
      const fire = 22 + 55 * n;
      set(e.engine.frequency, fire, 0.12);
      set(e.engine2.frequency, fire / 2, 0.12);
      set(e.engineFilter.frequency, 160 + 500 * n * (0.5 + 0.5 * f.torque));
      set(e.engineGain.gain, (turbine ? 0.05 : 0.16) * (0.4 + 0.6 * n) * quiet);
      set(e.whine.frequency, turbine ? 1800 + 2600 * n : 700 + 500 * n, 0.2);
      set(e.whineGain.gain, (turbine ? 0.02 : 0.003) * n * quiet);
      set(e.roarGain.gain, (turbine ? 0.08 : 0.03) * n * (0.4 + 0.6 * f.torque) * quiet);
      set(e.roarFilter.frequency, 250 + 700 * n);
      set(e.abGain.gain, 0);
      // Track links strike the sprocket about every 15 cm; tyres only hiss.
      const clat = g.tracked ? Math.min(140, speed / 0.15) : speed / 0.9;
      set(e.clatter.frequency, Math.max(0.5, clat));
      set(e.clatterDepth.gain, g.tracked ? 0.5 : 0.15);
      set(e.clatterGain.gain, (g.tracked ? 0.06 : 0.02) * Math.min(1, speed / 3) * quiet);
    }
    const w = Math.min(1, f.airspeed / (this.mode === 'jet' ? 250 : 40));
    set(e.windGain.gain, (0.01 + 0.2 * w * w) * quiet * (f.cockpit ? 0.4 : 1));
    set(e.windFilter.frequency, 250 + 2500 * w);
    set(e.rainGain.gain, f.precip * (f.snow ? 0.02 : 0.1) * quiet);
    set(this.outside.frequency, f.cockpit ? 2600 : 18000, 0.1);
  }

  update(f: AudioFrame): void {
    if (this.ctx && this.e && this.aircraft && this.mode !== 'heli') {
      this.updateEngine(f);
      return;
    }
    if (!this.ctx || !this.p || !this.aircraft || !this.visual || !isHeli(this.aircraft)) return;
    const p = this.p, d = this.aircraft, v = this.visual.audio;
    const t = this.ctx.currentTime, tc = 0.06;
    const set = (param: AudioParam, value: number, k = tc) => param.setTargetAtTime(value, t, k);
    const quiet = f.paused ? 0 : 1;

    // Gas generator: spools ahead of the rotor on start, winds down when off.
    const ngTarget = f.engineOn ? Math.max(0.62, f.rotorN * (0.9 + 0.12 * f.torque)) : 0;
    this.ng += (ngTarget - this.ng) * Math.min(1, f.dt * (f.engineOn ? 0.9 : 0.35));

    const R = d.rotor.diameter / 2;
    const rps = (d.rotor.tipSpeed / (2 * Math.PI * R)) * f.rotorN;
    const bpf = Math.max(0.01, rps * d.rotor.blades);
    const n = Math.min(1, f.rotorN);
    const load = Math.max(0, Math.min(1.6, f.load));
    // Slap grows with blade load, airspeed and descent through the wake.
    const slap = n * n * (0.25 + 0.5 * load + 0.008 * f.airspeed + 0.9 * f.slapBoost) * (0.6 + 0.6 * v.slap);
    set(p.slapOsc.frequency, bpf);
    set(p.thumpOsc.frequency, bpf);
    set(p.slapDepth.gain, 0.5 * slap * v.gain * quiet);
    set(p.slapGain.gain, 0.04 * slap * v.gain * quiet);
    set(p.slapFilter.frequency, 280 + 260 * load + 300 * f.slapBoost);
    set(p.thumpGain.gain, 0.22 * n * n * (0.4 + 0.6 * load) * v.gain * quiet);

    const ng = this.ng;
    set(p.turbA.frequency, v.turbineHz * (0.25 + 0.75 * ng), 0.15);
    set(p.turbB.frequency, v.turbineHz * 0.503 * (0.25 + 0.75 * ng), 0.15);
    set(p.turbGain.gain, 0.03 * v.turbineGain * ng * ng * (f.cockpit ? 1.5 : 1) * quiet);
    set(p.hissGain.gain, 0.05 * ng * (0.5 + 0.5 * f.torque) * quiet);
    set(p.hissFilter.frequency, 1800 + 1600 * ng);
    set(p.rumble.frequency, v.rumbleHz * Math.max(0.05, f.rotorN));
    set(p.rumbleGain.gain, 0.07 * n * (0.5 + 0.5 * f.torque) * (f.cockpit ? 1.6 : 1) * (1 + f.vibration) * quiet);

    const w = Math.min(1, f.airspeed / 75);
    set(p.windGain.gain, (0.02 + 0.25 * w * w) * quiet * (f.cockpit ? 0.45 : 1));
    set(p.windFilter.frequency, 250 + 2200 * w);
    set(p.rainGain.gain, f.precip * (f.snow ? 0.02 : f.cockpit ? 0.22 : 0.1) * quiet);
    set(p.rainFilter.frequency, f.cockpit ? 900 : 2000);

    // Inside the cabin the outside world is muffled.
    set(this.outside.frequency, f.cockpit ? 2400 : 18000, 0.1);

    // Master caution on any new warning, distinct tones for autohover on and off.
    const serious = Warn.EngineOut | Warn.SinkRate | Warn.TailRotor | Warn.Damage | Warn.LowFuel;
    const fresh = f.warnings & serious & ~this.prevWarn;
    if (fresh && !f.paused && !f.destroyed) this.chime([880, 660], 0.09, 0.05);
    this.prevWarn = f.warnings;
    if (f.autohover !== this.prevAuto) {
      this.chime(f.autohover ? [660, 990] : [990, 660], 0.07, 0.035);
      this.prevAuto = f.autohover;
    }
  }

  /** Short tone sequence. */
  chime(freqs: number[], each: number, level: number): void {
    if (!this.ctx) return;
    const ctx = this.ctx;
    let t = ctx.currentTime + 0.01;
    for (const f of freqs) {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.type = 'sine';
      o.frequency.value = f;
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(level, t + 0.012);
      g.gain.setTargetAtTime(0, t + each * 0.7, 0.03);
      o.connect(g).connect(this.master);
      o.start(t);
      o.stop(t + each + 0.2);
      t += each;
    }
  }

  /** Filtered noise with a sweeping cutoff: gunfire, whooshes, cracks. */
  private noiseHit(level: number, type: BiquadFilterType, f0: number, f1: number, decay: number, delay = 0, q = 0.7, inside = false): void {
    if (!this.ctx) return;
    const ctx = this.ctx;
    const t = ctx.currentTime + delay;
    const s = ctx.createBufferSource();
    s.buffer = this.noise;
    const b = ctx.createBiquadFilter();
    b.type = type;
    b.Q.value = q;
    b.frequency.setValueAtTime(f0, t);
    b.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + decay);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(level, t + 0.004);
    g.gain.setTargetAtTime(0, t + 0.01, decay / 3);
    s.connect(b).connect(g).connect(inside ? this.master : this.outside);
    s.start(t, Math.random());
    s.stop(t + decay * 2 + 0.3);
  }

  /** A short tone: lock, warnings, empty clicks. */
  tone(freq: number, dur: number, level: number, type: OscillatorType = 'sine'): void {
    if (!this.ctx) return;
    const ctx = this.ctx, t = ctx.currentTime + 0.005;
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = type;
    o.frequency.value = freq;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(level, t + 0.008);
    g.gain.setTargetAtTime(0, t + dur * 0.8, 0.015);
    o.connect(g).connect(this.master);
    o.start(t);
    o.stop(t + dur + 0.15);
  }

  /** One round from the aircraft's own gun: a sharp report over a low thump. */
  gunShot(heavy: boolean): void {
    this.noiseHit(heavy ? 0.42 : 0.3, 'lowpass', heavy ? 2600 : 3600, 160, heavy ? 0.1 : 0.07);
    this.thump(heavy ? 0.5 : 0.3, heavy ? 140 : 180, 55, heavy ? 0.09 : 0.06);
    this.layer(this.brown, heavy ? 0.35 : 0.2, 'lowpass', 900, 120, 0.002, heavy ? 0.16 : 0.1, 0, 0.7, this.outside, 0.12);
  }

  /** One round from a gunship's battery, by the size of its blast: the howitzer, the Bofors, the rotary guns. */
  batteryShot(size: number): void {
    if (size > 2) this.cannonShot(0);
    else if (size > 0.8) {
      this.noiseHit(0.55, 'lowpass', 2200, 140, 0.12);
      this.thump(0.9, 95, 38, 0.2);
      this.layer(this.brown, 0.5, 'lowpass', 700, 90, 0.003, 0.5, 0, 0.7, this.outside, 0.4);
    } else this.gunShot(size > 0.3);
  }

  /**
   * A tank's main gun. Our own: a cracking muzzle blast, a deep chest punch, the
   * breech slamming back and the report rolling off the land. Someone else's:
   * the same, late by the distance and duller with it.
   */
  cannonShot(distance: number): void {
    if (!this.ctx) return;
    const near = Math.max(0, 1 - distance / 5000);
    if (near <= 0.02) return;
    const own = distance < 12;
    const delay = own ? 0 : Math.min(8, distance / 343);
    const k = own ? 1 : 0.25 + 0.75 * Math.pow(near, 1.4);
    const dest = own ? this.boomBus : this.air(distance);
    const close = own ? 1 : Math.max(0, 1 - distance / 600);
    // Muzzle blast: a very short, dense crack.
    if (close > 0) this.layer(this.pink, 1.1 * k * close, 'highpass', 900, 260, 0.001, 0.05, delay, 0.5, dest, 0.25);
    // The punch: two falling sines.
    this.thump(1.2 * k, 72, 26, 0.32, delay, dest);
    this.thump(0.8 * k, 46, 20, 0.5, delay + 0.008, dest);
    // Body: wide open brown noise closing down fast.
    this.layer(this.brown, 1.15 * k, 'lowpass', 3200 * (0.4 + 0.6 * close), 120, 0.003, 0.45, delay, 0.6, dest, 0.5);
    this.layer(this.pink, 0.6 * k, 'bandpass', 800, 220, 0.004, 0.22, delay, 0.5, dest, 0.4);
    // Report rolling away over the ground.
    this.layer(this.brown, 0.7 * k, 'lowpass', 300, 50, 0.08, 2.2, delay + 0.05, 0.7, dest, 0.9);
    if (own) {
      // Breech recoils and the empty stub case drops: a metallic clank a beat later.
      this.layer(this.pink, 0.35, 'bandpass', 2200, 1400, 0.002, 0.08, 0.18, 3, this.master);
      this.thump(0.35, 180, 90, 0.08, 0.2, this.master);
      this.layer(this.pink, 0.2, 'bandpass', 3200, 2600, 0.001, 0.12, 0.75, 6, this.master);
    }
  }

  /**
   * A shell striking: armour-piercing rounds ring off steel with a hard crack and
   * clang, or slam into earth with a heavy thud and falling dirt.
   */
  shellImpact(distance: number, hitSomething: boolean): void {
    if (!this.ctx) return;
    const near = Math.max(0, 1 - distance / 3000);
    if (near <= 0.02) return;
    const delay = Math.min(6, distance / 343);
    const k = Math.pow(near, 1.2);
    const air = this.air(distance);
    const close = Math.max(0, 1 - distance / 500);
    this.thump(0.9 * k, 95, 35, 0.22, delay, air);
    this.layer(this.brown, 0.9 * k, 'lowpass', 1800 + 1800 * close, 90, 0.002, 0.35, delay, 0.6, air, 0.4);
    if (hitSomething) {
      // Steel: a sharp crack and a short, damped clang.
      this.layer(this.pink, 0.8 * k, 'highpass', 2400, 900, 0.001, 0.04, delay, 0.6, air, 0.3);
      this.layer(this.pink, 0.45 * k, 'bandpass', 1300, 900, 0.002, 0.18, delay + 0.005, 4, air, 0.3);
      this.crackle(10, 0.5, 0.25 * k, 900, 3200, delay + 0.02, air, 0.2);
    } else {
      // Earth: a deep thud, then dirt and stones falling back.
      this.layer(this.pink, 0.4 * k, 'bandpass', 600, 180, 0.004, 0.2, delay, 0.5, air, 0.3);
      if (close > 0.05) this.crackle(18, 1.0, 0.25 * k * close, 200, 1800, delay + 0.12, air, 0.2);
    }
  }

  /** Enemy fire heard from a distance (arrives late, sounds duller further off). */
  enemyShot(distance: number, flak: boolean): void {
    const k = Math.max(0, 1 - distance / 2200);
    if (k <= 0.02) return;
    const delay = Math.min(4, distance / 343);
    this.noiseHit((flak ? 0.3 : 0.18) * k, 'lowpass', 600 + 2400 * k, 90, flak ? 0.16 : 0.08, delay);
  }

  missileLaunch(enemy: boolean, distance: number): void {
    const k = enemy ? Math.max(0.1, 1 - distance / 4000) : 1;
    const delay = enemy ? Math.min(6, distance / 343) : 0;
    this.layer(this.brown, 0.6 * k, 'lowpass', 900, 80, 0.01, 0.4, delay, 0.7, this.boomBus, 0.2);
    this.noiseHit(0.4 * k, 'bandpass', 500, 2600, 1.3, delay, 1.1);
  }

  flarePop(): void {
    this.noiseHit(0.32, 'highpass', 2200, 900, 0.07);
    this.noiseHit(0.12, 'bandpass', 3000, 1400, 0.6, 0.03, 2);
  }

  /** A round passing close by. */
  crack(): void {
    this.noiseHit(0.32, 'highpass', 4200, 1800, 0.035);
  }

  // ---- One-shot layers ------------------------------------------------------------

  /**
   * A shaped noise layer: `buf` through a filter that sweeps f0 → f1, with an
   * attack and an exponential decay, sent to `dest` and (by `send`) the reverb.
   */
  private layer(buf: AudioBuffer, level: number, type: BiquadFilterType, f0: number, f1: number, attack: number, decay: number, delay: number, q: number, dest: AudioNode, send = 0): void {
    if (!this.ctx || level <= 0.001) return;
    const ctx = this.ctx;
    const t = ctx.currentTime + 0.005 + delay;
    const s = ctx.createBufferSource();
    s.buffer = buf;
    const b = ctx.createBiquadFilter();
    b.type = type;
    b.Q.value = q;
    b.frequency.setValueAtTime(f0, t);
    b.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + attack + decay);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(level, t + Math.max(0.001, attack));
    g.gain.setTargetAtTime(0, t + attack, decay / 3);
    s.connect(b).connect(g).connect(dest);
    if (send > 0) {
      const sg = ctx.createGain();
      sg.gain.value = send;
      g.connect(sg).connect(this.reverbIn);
    }
    s.start(t, Math.random() * Math.max(0, buf.duration - (attack + decay * 2 + 0.6)));
    s.stop(t + attack + decay * 2.5 + 0.2);
  }

  /** A falling sine: the chest-punch body of a blast or a heavy landing. */
  private thump(level: number, f0: number, f1: number, decay: number, delay = 0, dest: AudioNode = this.boomBus): void {
    if (!this.ctx || level <= 0.001) return;
    const ctx = this.ctx;
    const t = ctx.currentTime + 0.005 + delay;
    const o = ctx.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(f0, t);
    o.frequency.exponentialRampToValueAtTime(Math.max(15, f1), t + decay * 1.2);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(level, t + 0.004);
    g.gain.setTargetAtTime(0, t + 0.01, decay / 2.5);
    o.connect(g).connect(dest);
    o.start(t);
    o.stop(t + decay * 2.5 + 0.2);
  }

  /**
   * Many tiny dull grains spread over time: debris landing, earth and stones
   * falling back, a crumpling airframe. Low-Q filters keep it from ringing.
   */
  private crackle(count: number, spread: number, level: number, fLo: number, fHi: number, delay: number, dest: AudioNode, send = 0): void {
    if (!this.ctx || level <= 0.001) return;
    const ctx = this.ctx;
    const t0 = ctx.currentTime + 0.005 + delay;
    const out = ctx.createGain();
    out.gain.value = level;
    out.connect(dest);
    if (send > 0) {
      const sg = ctx.createGain();
      sg.gain.value = send;
      out.connect(sg).connect(this.reverbIn);
    }
    for (let i = 0; i < count; i++) {
      const r = Math.random();
      // Most land early, a few straggle in late.
      const t = t0 + spread * r * r;
      const dur = 0.008 + Math.random() * 0.04;
      const s = ctx.createBufferSource();
      s.buffer = Math.random() < 0.5 ? this.pink : this.brown;
      const b = ctx.createBiquadFilter();
      b.type = 'bandpass';
      b.Q.value = 0.6 + Math.random() * 0.5;
      b.frequency.value = fLo * Math.pow(fHi / fLo, Math.random());
      const g = ctx.createGain();
      const a = (0.35 + 0.65 * Math.random()) * (1 - 0.6 * r);
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(a, t + 0.0015);
      g.gain.setTargetAtTime(0, t + 0.002, dur / 3);
      s.connect(b).connect(g).connect(out);
      s.start(t, Math.random() * 3);
      s.stop(t + dur * 2 + 0.05);
    }
  }

  /**
   * The hangar door rolling open: the motor engaging with a clunk, steel leaves
   * rumbling and rattling on their rollers as they speed up and slow down, and a
   * thud at the end stops. `delay` and `travel` match the door's own timing.
   * Returns a function that fades it out, for when the door is cut short.
   */
  hangarDoor(delay: number, travel: number): () => void {
    if (!this.ctx) return () => {};
    const ctx = this.ctx;
    const t0 = ctx.currentTime + 0.01 + delay, t1 = t0 + travel;
    const bus = ctx.createGain();
    // Loud, and with plenty of mid-range body so it carries on laptop speakers too.
    bus.gain.value = 1.7;
    bus.connect(this.master);
    const verb = ctx.createGain();
    verb.gain.value = 0.4;
    bus.connect(verb).connect(this.reverbIn);
    const sources: AudioScheduledSourceNode[] = [];
    const play = <T extends AudioScheduledSourceNode>(s: T, from: number, to: number, offset?: number): T => {
      if (s instanceof AudioBufferSourceNode) s.start(from, offset ?? 0);
      else s.start(from);
      s.stop(to);
      sources.push(s);
      return s;
    };
    const silent = (): GainNode => {
      const g = ctx.createGain();
      g.gain.value = 0;
      return g;
    };
    // The door eases in and out (smoothstep), so its speed is a hump, here 0..1.
    const N = 24;
    const speed = new Float32Array(N + 1);
    for (let i = 0; i <= N; i++) {
      const u = i / N;
      speed[i] = 0.03 + 0.97 * 4 * u * (1 - u);
    }
    const end = t1 + 0.001;

    // Motor and latch: a dull clunk as the leaves break free.
    const clunk = play(ctx.createOscillator(), t0 - 0.05, t0 + 0.6);
    clunk.frequency.setValueAtTime(140, t0 - 0.05);
    clunk.frequency.exponentialRampToValueAtTime(42, t0 + 0.25);
    const cg = silent();
    cg.gain.setValueAtTime(0, t0 - 0.05);
    cg.gain.linearRampToValueAtTime(0.5, t0 - 0.045);
    cg.gain.setTargetAtTime(0, t0 - 0.03, 0.07);
    clunk.connect(cg).connect(bus);
    const clank = play(ctx.createBufferSource(), t0 - 0.05, t0 + 0.4, Math.random() * 2);
    clank.buffer = this.pink;
    const kg = silent();
    kg.gain.setValueAtTime(0, t0 - 0.05);
    kg.gain.linearRampToValueAtTime(0.6, t0 - 0.046);
    kg.gain.setTargetAtTime(0, t0 - 0.04, 0.06);
    clank.connect(this.filter('bandpass', 700, 1.4)).connect(kg).connect(bus);

    // The rumble of tonnes of steel on a track, louder and brighter as it speeds up.
    const rumble = play(ctx.createBufferSource(), t0, t1 + 0.5, Math.random() * 2);
    rumble.buffer = this.brown;
    const rf = this.filter('lowpass', 160, 0.9);
    rf.frequency.setValueCurveAtTime(speed.map((s) => 200 + 700 * s), t0, travel);
    const rg = silent();
    rg.gain.setValueCurveAtTime(speed.map((s) => s * 1.1), t0, travel);
    rg.gain.setTargetAtTime(0, end, 0.08);
    rumble.connect(rf).connect(rg).connect(bus);
    // The leaves' sheet steel shuddering: the rumble's audible upper half.
    const sheet = play(ctx.createBufferSource(), t0, t1 + 0.5, Math.random() * 2);
    sheet.buffer = this.pink;
    const sf = this.filter('bandpass', 600, 0.8);
    sf.frequency.setValueCurveAtTime(speed.map((s) => 380 + 520 * s), t0, travel);
    const shg = silent();
    shg.gain.setValueCurveAtTime(speed.map((s) => 0.4 * s), t0, travel);
    shg.gain.setTargetAtTime(0, end, 0.07);
    sheet.connect(sf).connect(shg).connect(bus);
    // A drive motor's hum under it, rising in pitch with speed.
    const motor = play(ctx.createOscillator(), t0, t1 + 0.5);
    motor.type = 'sawtooth';
    motor.frequency.setValueCurveAtTime(speed.map((s) => 38 + 34 * s), t0, travel);
    const mg = silent();
    mg.gain.setValueCurveAtTime(speed.map((s) => 0.05 + 0.07 * s), t0, travel);
    mg.gain.setTargetAtTime(0, end, 0.08);
    motor.connect(this.filter('lowpass', 220, 0.7)).connect(mg).connect(bus);
    // A faint metallic whine where the rollers bite, drifting with speed.
    const whine = play(ctx.createBufferSource(), t0, t1 + 0.5, Math.random() * 2);
    whine.buffer = this.noise;
    const wf = this.filter('bandpass', 900, 14);
    wf.frequency.setValueCurveAtTime(speed.map((s) => 760 + 420 * s), t0, travel);
    const wg = silent();
    wg.gain.setValueCurveAtTime(speed.map((s) => 0.16 * s * s), t0, travel);
    wg.gain.setTargetAtTime(0, end, 0.06);
    whine.connect(wf).connect(wg).connect(bus);
    // Rollers ticking over the rail joints: grains that come faster as it speeds up.
    let t = t0 + 0.08;
    while (t < t1 - 0.05) {
      const s = speed[Math.round(((t - t0) / travel) * N)];
      const g = play(ctx.createBufferSource(), t, t + 0.12, Math.random() * 3);
      g.buffer = Math.random() < 0.5 ? this.pink : this.brown;
      const gg = silent();
      gg.gain.setValueAtTime(0, t);
      gg.gain.linearRampToValueAtTime((0.22 + 0.45 * s) * (0.5 + 0.5 * Math.random()), t + 0.002);
      gg.gain.setTargetAtTime(0, t + 0.004, 0.012);
      g.connect(this.filter('bandpass', 260 + Math.random() * 900, 0.9)).connect(gg).connect(bus);
      t += (0.2 - 0.14 * s) * (0.75 + 0.5 * Math.random());
    }

    // The leaves meeting their end stops.
    const stop = play(ctx.createOscillator(), t1 - 0.02, t1 + 0.9);
    stop.frequency.setValueAtTime(120, t1 - 0.02);
    stop.frequency.exponentialRampToValueAtTime(42, t1 + 0.35);
    const sg = silent();
    sg.gain.setValueAtTime(0, t1 - 0.02);
    sg.gain.linearRampToValueAtTime(0.55, t1 - 0.015);
    sg.gain.setTargetAtTime(0, t1, 0.11);
    stop.connect(sg).connect(bus);
    const ring = play(ctx.createBufferSource(), t1 - 0.02, t1 + 1.2, Math.random() * 2);
    ring.buffer = this.pink;
    const ng = silent();
    ng.gain.setValueAtTime(0, t1 - 0.02);
    ng.gain.linearRampToValueAtTime(0.5, t1 - 0.016);
    ng.gain.setTargetAtTime(0, t1, 0.2);
    ring.connect(this.filter('bandpass', 380, 2.5)).connect(ng).connect(bus);
    // And the clang of steel on steel ringing over it.
    const clang = play(ctx.createBufferSource(), t1 - 0.02, t1 + 1.0, Math.random() * 2);
    clang.buffer = this.noise;
    const lg = silent();
    lg.gain.setValueAtTime(0, t1 - 0.02);
    lg.gain.linearRampToValueAtTime(0.28, t1 - 0.017);
    lg.gain.setTargetAtTime(0, t1, 0.12);
    clang.connect(this.filter('bandpass', 1150, 6)).connect(lg).connect(bus);

    let cut = false;
    return () => {
      if (cut) return;
      cut = true;
      const now = ctx.currentTime;
      bus.gain.setTargetAtTime(0, now, 0.04);
      for (const s of sources) {
        try {
          s.stop(now + 0.3);
        } catch {
          // Already stopped.
        }
      }
    };
  }

  /** A low-pass for one event: the further away, the more the air eats the highs. */
  private air(distance: number): BiquadFilterNode {
    const f = this.ctx!.createBiquadFilter();
    f.type = 'lowpass';
    f.Q.value = 0.5;
    f.frequency.value = Math.max(220, 16000 * Math.exp(-distance / 520));
    f.connect(this.boomBus);
    return f;
  }

  /**
   * An explosion `size` (1 ≈ a missile warhead) at `distance` metres.
   * Layers, from the front: a short shock crack, a deep falling thump, the
   * broadband body, a rolling rumble that lingers, and debris pattering down.
   * Arrives late by the distance; far ones lose their highs and keep the rumble.
   */
  private blast(distance: number, size: number, extraDelay = 0): void {
    if (!this.ctx) return;
    const near = Math.max(0, 1 - distance / (2600 + 2400 * size));
    if (near <= 0.01) return;
    const delay = Math.min(7, distance / 343) + extraDelay;
    const loud = Math.min(1.5, (0.35 + 0.65 * size) * Math.pow(near, 1.3));
    const close = Math.max(0, 1 - distance / 700);
    const air = this.air(distance);
    const big = Math.min(1, size / 3);
    const send = 0.25 + 0.5 * (1 - close);
    // Shock front: only near, a very short dense crack.
    if (close > 0) this.layer(this.pink, 0.9 * loud * close, 'highpass', 700, 300, 0.001, 0.035, delay, 0.5, air, 0.2);
    // The punch you feel: two falling sines, the second an octave-ish lower.
    this.thump(1.0 * loud, 85 - 25 * big, 32, 0.32 + 0.25 * size, delay, air);
    this.thump(0.7 * loud, 55 - 18 * big, 24, 0.5 + 0.4 * size, delay + 0.012, air);
    // Body: brown noise that starts wide open and closes down fast.
    this.layer(this.brown, 1.1 * loud, 'lowpass', 2600 + 2400 * close, 110, 0.004, 0.55 + 0.45 * size, delay, 0.6, air, send);
    // The "boom" itself: lower mids that give it mass rather than hiss.
    this.layer(this.pink, 0.7 * loud, 'bandpass', 700, 200, 0.006, 0.3 + 0.2 * size, delay, 0.5, air, send);
    // Rolling rumble: swells a little after the hit and hangs on.
    this.layer(this.brown, 0.75 * loud, 'lowpass', 260, 55, 0.12 + 0.1 * size, 1.8 + 1.4 * size, delay + 0.04, 0.7, air, send * 1.2);
    if (size > 2) this.layer(this.brown, 0.5 * loud, 'lowpass', 140, 40, 0.5, 3 + size, delay + 0.6, 0.8, air, send);
    // Debris and earth falling back.
    if (close > 0.05 && size >= 0.6) {
      this.crackle(Math.round(10 + 14 * size), 0.8 + 1.2 * size, 0.28 * loud * close, 250, 2200, delay + 0.15, air, 0.25);
    }
  }

  /** Touching down or striking the ground at `speed` m/s. */
  impact(speed: number): void {
    const k = Math.min(1, speed / 9);
    if (k < 0.04) return;
    const dest = this.boomBus;
    // Skids and airframe meeting the ground: a dull thud, never a clang.
    this.thump(0.25 + 0.75 * k, 95 + 40 * k, 38, 0.12 + 0.2 * k, 0, dest);
    this.layer(this.brown, 0.3 + 0.9 * k, 'lowpass', 500 + 2200 * k, 90, 0.002, 0.12 + 0.35 * k, 0, 0.6, dest, 0.15 * k);
    if (k > 0.3) {
      // Hard: the structure crunches and bits scatter.
      this.layer(this.pink, 0.5 * k, 'bandpass', 900, 260, 0.003, 0.18 + 0.2 * k, 0.01, 0.5, dest, 0.2);
      this.crackle(Math.round(8 + 30 * k), 0.25 + 0.6 * k, 0.35 * k, 180, 1600, 0.02, dest, 0.2);
    }
  }

  /** Our own aircraft blowing up around us. */
  explode(): void {
    this.blast(8, 2.4);
    // The airframe breaking up: a long crunch and secondary pops as fuel and ammunition go.
    this.crackle(46, 2.6, 0.45, 160, 1800, 0.05, this.boomBus, 0.3);
    this.blast(14, 0.7, 0.45 + Math.random() * 0.3);
    this.blast(20, 0.5, 1.2 + Math.random() * 0.6);
  }

  /** A blast: louder and deeper the bigger it is, late by the distance. */
  boom(distance: number, size: number): void {
    this.blast(distance, size);
  }

  /**
   * A bomb falling near the listener: the shriek of air over its fins, a falling pitch over the
   * last seconds of its fall (`fall`, s), ending as it strikes. Louder and higher the closer it
   * comes down; a big bomb is deeper.
   */
  whistle(fall: number, distance: number, size: number): void {
    if (!this.ctx) return;
    const ctx = this.ctx, t = ctx.currentTime + 0.01, end = t + Math.max(0.4, fall);
    const near = Math.max(0, 1 - distance / 900);
    if (near <= 0.02) return;
    const level = 0.11 * near * near + 0.02;
    const deep = Math.min(1, size / 6);
    const f0 = 1650 - 500 * deep, f1 = 420 - 140 * deep;
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime(f0, t);
    o.frequency.exponentialRampToValueAtTime(f1, end);
    // A slow wobble, as the bomb's fins hunt.
    const lfo = ctx.createOscillator(), lg = ctx.createGain();
    lfo.frequency.value = 5.5;
    lg.gain.value = 18;
    lfo.connect(lg).connect(o.frequency);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(level, t + Math.min(0.6, fall * 0.3));
    g.gain.setValueAtTime(level, end - 0.05);
    g.gain.linearRampToValueAtTime(0, end);
    o.connect(g).connect(this.outside);
    o.start(t);
    lfo.start(t);
    o.stop(end + 0.05);
    lfo.stop(end + 0.05);
    // The rush of air round it, in a band that follows the tone down.
    this.layer(this.pink, level * 0.8, 'bandpass', f0 * 0.8, f1 * 0.9, Math.min(0.6, fall * 0.3), Math.max(0.3, fall - 0.2), 0, 0.4, this.outside, 0);
  }

  /** A round striking the airframe: a hard knock through the structure, not a bell. */
  ping(heavy: boolean): void {
    if (!this.ctx) return;
    if (heavy) {
      this.blast(6, 1.3);
      this.crackle(30, 1.2, 0.4, 200, 2000, 0.03, this.master, 0.2);
      return;
    }
    this.thump(0.55, 210, 90, 0.05, 0, this.master);
    this.layer(this.pink, 0.55, 'bandpass', 1600, 700, 0.001, 0.05, 0, 0.6, this.master);
    this.crackle(4, 0.08, 0.25, 600, 3000, 0.005, this.master);
  }

  /** Thunder: a crack if the strike is close, then rolling peals that arrive over seconds. */
  thunder(distance: number): void {
    if (!this.ctx) return;
    const k = Math.max(0.15, 1 - distance / 9000);
    const delay = distance / 343;
    const air = this.air(distance * 0.6);
    if (distance < 1500) {
      const c = 1 - distance / 1500;
      this.layer(this.pink, 0.8 * c, 'highpass', 1800, 600, 0.002, 0.25, delay, 0.5, air, 0.6);
      this.thump(0.9 * c, 70, 28, 0.6, delay, air);
    }
    const peals = 3 + Math.floor(Math.random() * 3);
    for (let i = 0; i < peals; i++) {
      const t = delay + 0.1 + i * (0.5 + Math.random() * 0.9);
      const l = 0.55 * k * (1 - i / (peals + 1));
      this.layer(this.brown, l, 'lowpass', 300 + 500 * k, 45, 0.15 + Math.random() * 0.3, 1.4 + Math.random() * 1.6, t, 0.7, air, 0.8);
    }
  }
}

/** Brown noise (integrated white), normalised. */
function makeBrown(ctx: BaseAudioContext, seconds: number): AudioBuffer {
  const n = Math.floor(ctx.sampleRate * seconds);
  const buf = ctx.createBuffer(1, n, ctx.sampleRate);
  const d = buf.getChannelData(0);
  let last = 0, peak = 0;
  for (let i = 0; i < n; i++) {
    last = (last + 0.02 * (Math.random() * 2 - 1)) / 1.02;
    d[i] = last;
    peak = Math.max(peak, Math.abs(last));
  }
  // Remove any DC wander, then scale to full range.
  let mean = 0;
  for (let i = 0; i < n; i++) mean += d[i];
  mean /= n;
  for (let i = 0; i < n; i++) d[i] = (d[i] - mean) / (peak || 1) * 0.95;
  return buf;
}

/** Pink noise (Paul Kellet's filter), normalised. */
function makePink(ctx: BaseAudioContext, seconds: number): AudioBuffer {
  const n = Math.floor(ctx.sampleRate * seconds);
  const buf = ctx.createBuffer(1, n, ctx.sampleRate);
  const d = buf.getChannelData(0);
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0, peak = 0;
  for (let i = 0; i < n; i++) {
    const w = Math.random() * 2 - 1;
    b0 = 0.99886 * b0 + w * 0.0555179;
    b1 = 0.99332 * b1 + w * 0.0750759;
    b2 = 0.969 * b2 + w * 0.153852;
    b3 = 0.8665 * b3 + w * 0.3104856;
    b4 = 0.55 * b4 + w * 0.5329522;
    b5 = -0.7616 * b5 - w * 0.016898;
    const v = b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362;
    b6 = w * 0.115926;
    d[i] = v;
    peak = Math.max(peak, Math.abs(v));
  }
  for (let i = 0; i < n; i++) d[i] = (d[i] / (peak || 1)) * 0.95;
  return buf;
}

/**
 * An open-air impulse response: two quick ground reflections, then a diffuse
 * tail (terrain, trees, buildings) that loses its highs as it dies away.
 */
function makeOutdoorIR(ctx: BaseAudioContext, seconds: number): AudioBuffer {
  const sr = ctx.sampleRate;
  const n = Math.floor(sr * seconds);
  const buf = ctx.createBuffer(2, n, sr);
  for (let c = 0; c < 2; c++) {
    const d = buf.getChannelData(c);
    let y = 0;
    for (let i = 0; i < n; i++) {
      const t = i / sr;
      // The tail builds over the first ~60 ms, then decays (about 3 s to -60 dB).
      const env = Math.min(1, t / 0.06) * Math.exp(-t / 0.45);
      const cut = Math.max(0.015, 0.75 * Math.exp(-t * 2.4));
      y += cut * ((Math.random() * 2 - 1) - y);
      d[i] = y * env * 0.6;
    }
    // Ground and near-object reflections, slightly different each side.
    for (const [ms, a] of [[11 + c * 3, 0.55], [27 + c * 5, 0.32], [46 - c * 4, 0.2]] as [number, number][]) {
      const i0 = Math.floor((ms / 1000) * sr);
      for (let k = 0; k < 64 && i0 + k < n; k++) d[i0 + k] += a * Math.exp(-k / 9) * (k % 2 ? -1 : 1) * 0.5;
    }
  }
  return buf;
}

/** tanh soft clip, normalised so full scale stays full scale. */
function softClipCurve(drive: number): Float32Array<ArrayBuffer> {
  const n = 2048;
  const curve = new Float32Array(n);
  const norm = Math.tanh(drive);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    curve[i] = Math.tanh(drive * x) / norm;
  }
  return curve;
}
