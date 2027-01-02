import { motorOf, trackPitch } from '../data/motorSounds';
import { isGround, isHeli, kindOf, type VehicleKind, type VehicleSpec } from '../data/vehicles';
import { isTube, type ArmLook } from '../data/arms';
import type { AircraftVisual } from '../data/aircraftVisual';
import { Warn } from '../sim/types';
import { Drivetrain } from './drivetrain';
import type { SynthJob, SynthTake } from './synthWorker';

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
  /** Surface airflow under the rotor disc, shared with the vegetation. */
  groundWash?: number;
  vibration: number;
  warnings: number;
  cockpit: boolean;
  precip: number;
  snow: boolean;
  paused: boolean;
  destroyed: boolean;
  autohover: boolean;
  /** Jets: afterburner lit. */
  afterburner?: boolean;
  /** Ground vehicles: speed over the ground, m/s, the steering −1…1, and whether it is on soft ground. */
  groundSpeed?: number;
  steer?: number;
  soft?: boolean;
  /** The Osprey: how hard the motors that change its shape are working, 0–1. */
  servo?: number;
  /** The player's ears are at a drone, away from the vehicle: 0 beside it, 1 out of earshot. */
  away?: number;
}

/** What a round has struck: metal rings, masonry smacks, earth thuds. */
export type Struck = 'steel' | 'stone' | 'dirt';

/** How each gun in the hands sounds: the recording, its level and speed, the thump in the shoulder. */
const GUN_SOUND = {
  rifle: ['gun7', 0.6, 1, 0.13],
  smg: ['gun7', 0.4, 1.32, 0.07],
  pistol: ['gun7', 0.46, 1.18, 0.09],
  machinegun: ['gun7', 0.66, 0.9, 0.16],
  marksman: ['gun12', 0.62, 1.12, 0.22],
  shotgun: ['gun12', 0.72, 0.86, 0.32],
} as const;

/**
 * Engine and rotor sound synthesised with Web Audio, no samples.
 *
 *   rotor:   baked blade passages at the blade-passing rate: the push of each blade,
 *            and over it the hard slap of a blade cutting its own wake; plus the
 *            tail rotor's buzz
 *   turbine: a baked whistle at the gas-generator frequency and a hiss
 *   gearbox: a filtered sawtooth rumble
 *   ground:  a diesel at three engine speeds, blended as it climbs through its gears (or a
 *            tank's turbine), over the rumble of tracks or tyres
 *   wind, rain: filtered noise
 *   alerts:  master caution chime, autohover tones
 *   events:  guns, blasts, strikes, crashes and falling masonry, modelled sample by
 *            sample and baked once in a worker (see `synth`), then placed: late by the
 *            distance, dulled by the air, to the side they came from, with an outdoor
 *            reverb behind them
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
  /** The baked sounds, by name, each with its takes. */
  private bank = new Map<string, AudioBuffer[]>();
  private baker: Worker | null = null;
  private lastTake = new Map<string, number>();
  /** One-shots sounding now. */
  private voices = 0;
  /** A rotary gun held down, and when it falls silent unless another round goes. */
  private burst: { src: AudioBufferSourceNode; gain: GainNode; key: string; until: number; mm: number } | null = null;
  private nodes: { stop(): void }[] = [];
  private p: {
    push: AudioBufferSourceNode;
    pushGain: GainNode;
    slap: AudioBufferSourceNode;
    slapGain: GainNode;
    tail: OscillatorNode;
    tailGain: GainNode;
    turb: AudioBufferSourceNode;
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
  /** Jet engine sound (the helicopter's rotor graph is not built for them); on foot, only its wind and rain. */
  private e: {
    whine: AudioBufferSourceNode;
    whineGain: GainNode;
    roarGain: GainNode;
    roarFilter: BiquadFilterNode;
    abGain: GainNode;
    engine: OscillatorNode;
    engine2: OscillatorNode;
    engineGain: GainNode;
    engineFilter: BiquadFilterNode;
    air: Air;
  } | null = null;
  /** Ground vehicles: the motor, and what the vehicle runs on. */
  private g: {
    /** The diesel at rising engine speeds, all kept in step. */
    motor: { src: AudioBufferSourceNode; gain: GainNode; rpm: number }[];
    motorGain: GainNode;
    motorFilter: BiquadFilterNode;
    whine: AudioBufferSourceNode;
    whineGain: GainNode;
    rush: GainNode;
    rushFilter: BiquadFilterNode;
    /** Tracks slow and fast, or tyres. */
    run: { src: AudioBufferSourceNode; gain: GainNode }[];
    runFilter: BiquadFilterNode;
    squeal: GainNode;
    air: Air;
  } | null = null;
  private drive: Drivetrain | null = null;
  /** When something last knocked against the airframe or hull, and how hard. */
  private knock = { at: -1, speed: 0 };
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
      // (An iPhone also calls it "interrupted", after a call or another app.)
      if (this.ctx.state !== 'running') void this.ctx.resume();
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
    this.bake();
    if (this.aircraft && this.visual) this.build();
  }

  /** Have the worker make the sounds; each is usable as soon as it lands. */
  private bake(): void {
    const w = (this.baker = new Worker(new URL('./synthWorker.ts', import.meta.url), { type: 'module' }));
    w.onmessage = (e: MessageEvent<SynthTake>) => {
      const { name, data } = e.data, ctx = this.ctx!;
      const buf = ctx.createBuffer(1, data.length, BAKE_RATE);
      buf.copyToChannel(data as Float32Array<ArrayBuffer>, 0);
      const takes = this.bank.get(name);
      if (takes) takes.push(buf);
      else this.bank.set(name, [buf]);
      // The running engine was built before its own sound was ready.
      if (name.endsWith(':slap') || name.endsWith(`:${ENGINE_STEPS - 1}`) || name === 'burner') this.build();
    };
    // The rotor or the engine first: it is heard at once.
    if (this.aircraft) {
      this.rotorKey(this.aircraft);
      this.engineKey(this.aircraft);
    }
    w.postMessage({ sr: BAKE_RATE } satisfies SynthJob);
  }

  /** This helicopter's rotor, baked on first use. */
  private rotorKey(d: VehicleSpec): string {
    if (!isHeli(d)) return '';
    // Two rotors side by side turn together: what is heard is the beat of one.
    const R = d.rotor.pair ? { diameter: d.rotor.pair.diameter, blades: d.rotor.blades / 2 } : d.rotor;
    const bpf = (d.rotor.tipSpeed / (Math.PI * R.diameter)) * R.blades, key = `rotor${R.blades}@${bpf.toFixed(1)}`;
    if (!this.bank.has(`${key}:push`) && this.baker) {
      this.bank.set(`${key}:push`, []);
      this.baker.postMessage({ sr: BAKE_RATE, rotor: { key, blades: R.blades, bpf } } satisfies SynthJob);
    }
    return key;
  }

  /** This vehicle's diesel at a few engine speeds from idle to flat out, baked on first use. */
  private engineKey(d: VehicleSpec): { key: string; rpms: number[] } | null {
    const m = isGround(d) ? motorOf(d) : null;
    if (m?.kind !== 'diesel') return null;
    const { cylinders, litres, idle, top } = m, key = `engine${cylinders}x${litres}@${idle}-${top}`;
    const rpms = Array.from({ length: ENGINE_STEPS }, (_, i) => idle * Math.pow(top / idle, i / (ENGINE_STEPS - 1)));
    if (!this.bank.has(`${key}:0`) && this.baker) {
      this.bank.set(`${key}:0`, []);
      this.baker.postMessage({ sr: BAKE_RATE, engine: { key, cylinders, litres, rpms } } satisfies SynthJob);
    }
    return { key, rpms };
  }

  /** A baked loop as a source, silent until it has been baked. `at`: when to start, for loops that must keep step. */
  private loopOf(name: string, at = 0): AudioBufferSourceNode {
    const s = this.ctx!.createBufferSource();
    s.buffer = this.bank.get(name)?.[0] ?? null;
    s.loop = true;
    s.start(at);
    this.nodes.push(s);
    return s;
  }

  setVolume(v: number): void {
    this.volume = v;
    if (this.ctx) this.master.gain.setTargetAtTime(this.muted ? 0 : v, this.ctx.currentTime, 0.05);
  }

  setMuted(m: boolean): void {
    this.muted = m;
    this.setVolume(this.volume);
  }

  /** `running`: the same machine in another shape, its engines already turning. */
  setAircraft(d: VehicleSpec, v: AircraftVisual, running = false): void {
    this.aircraft = d;
    this.mode = kindOf(d);
    this.visual = v;
    this.ng = running ? 0.95 : 0;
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
    this.p = this.e = this.g = null;
    if (this.mode === 'ground') return this.buildGround();
    if (this.mode !== 'heli') return this.buildJet();
    const v = this.visual!.audio;
    const out = this.outside;

    const key = this.rotorKey(this.aircraft!);
    const pushGain = this.gain(0), slapGain = this.gain(0), tailGain = this.gain(0);
    const push = this.loopOf(`${key}:push`), slap = this.loopOf(`${key}:slap`);
    push.connect(pushGain).connect(out);
    slap.connect(slapGain).connect(out);
    // The tail rotor: small, fast blades, so a buzz rather than a beat.
    const tail = this.osc('sawtooth', 60);
    tail.connect(this.filter('lowpass', 420, 0.8)).connect(tailGain).connect(out);

    // Turbine whistle, and combustion hiss.
    const turbGain = this.gain(0), turb = this.loopOf('turbine');
    turb.connect(turbGain).connect(this.master);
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

    this.p = { push, pushGain, slap, slapGain, tail, tailGain, turb, turbGain, hissGain, hissFilter, rumble, rumbleGain, windGain, windFilter, rainGain, rainFilter };
  }

  /** Wind and rain, as every machine and anyone on foot hears them. */
  private buildAir(): Air {
    const windGain = this.gain(0), windFilter = this.filter('lowpass', 400, 0.5), rainGain = this.gain(0);
    this.noiseSource().connect(windFilter).connect(windGain).connect(this.master);
    this.noiseSource().connect(this.filter('highpass', 1800, 0.4)).connect(rainGain).connect(this.master);
    return { windGain, windFilter, rainGain };
  }

  /** `full`: the airspeed at which the wind is at its loudest, m/s. */
  private updateAir(a: Air, f: AudioFrame, full: number, quiet: number): void {
    const t = this.ctx!.currentTime, w = Math.min(1, f.airspeed / full);
    a.windGain.gain.setTargetAtTime((0.01 + 0.2 * w * w) * quiet * (f.cockpit ? 0.4 : 1), t, 0.08);
    a.windFilter.frequency.setTargetAtTime(250 + 2500 * w, t, 0.08);
    a.rainGain.gain.setTargetAtTime(f.precip * (f.snow ? 0.02 : 0.1) * quiet, t, 0.08);
    this.outside.frequency.setTargetAtTime(f.cockpit ? 2600 : 18000, t, 0.1);
  }

  /** Endless pink noise, the raw stuff of exhaust. */
  private roarSource(): AudioBufferSourceNode {
    const s = this.ctx!.createBufferSource();
    s.buffer = this.pink;
    s.loop = true;
    s.start();
    this.nodes.push(s);
    return s;
  }

  /**
   * Jets: a turbine whistle that climbs with the spool, a broad roar of exhaust
   * noise, and the deep, ragged rumble of the afterburner.
   */
  private buildJet(): void {
    const out = this.outside;
    const whineGain = this.gain(0), whine = this.loopOf('turbine');
    whine.connect(whineGain).connect(this.master);
    const roarGain = this.gain(0), roarFilter = this.filter('lowpass', 600, 0.6);
    this.roarSource().connect(roarFilter).connect(roarGain).connect(out);
    const abGain = this.gain(0);
    this.loopOf('burner').connect(abGain).connect(out);
    const engineGain = this.gain(0), engineFilter = this.filter('lowpass', 300, 1.4);
    const engine = this.osc('sawtooth', 30), engine2 = this.osc('square', 15);
    engine.connect(engineFilter);
    engine2.connect(this.gain(0.5)).connect(engineFilter);
    engineFilter.connect(engineGain).connect(out);
    this.e = { whine, whineGain, roarGain, roarFilter, abGain, engine, engine2, engineGain, engineFilter, air: this.buildAir() };
  }

  private updateJet(f: AudioFrame): void {
    const e = this.e!, d = this.aircraft!;
    const t = this.ctx!.currentTime;
    const set = (param: AudioParam, value: number, k = 0.08) => param.setTargetAtTime(value, t, k);
    const quiet = f.paused || f.destroyed ? 0 : 1;
    const n = Math.max(0, Math.min(1.1, f.rotorN));
    const inside = f.cockpit ? 0.5 : 1;
    const prop = this.mode === 'jet' ? (d as { engine?: { prop?: { rpm: number; blades: number } } }).engine?.prop : undefined;
    if (prop) {
      // Turboprops: the deep drone of the blades passing (four props, beating a little against
      // each other), a softer turbine whistle and less exhaust roar than a jet.
      const bpf = (prop.rpm / 60) * prop.blades * Math.max(0.05, n);
      set(e.engine.frequency, bpf, 0.3);
      set(e.engine2.frequency, bpf * 0.5 + 0.7, 0.3);
      set(e.engineFilter.frequency, 180 + 420 * n * (0.6 + 0.4 * f.torque));
      set(e.engineGain.gain, 0.3 * n * (0.5 + 0.5 * f.torque) * quiet * (f.cockpit ? 0.8 : 1));
      set(e.whine.playbackRate, (700 + 1500 * n) / TURBINE_HZ, 0.25);
      set(e.whineGain.gain, 0.02 * n * n * quiet);
      set(e.roarGain.gain, 0.18 * n * n * (0.5 + 0.5 * f.torque) * quiet * inside);
      set(e.roarFilter.frequency, 220 + 700 * n);
      set(e.abGain.gain, 0);
    } else {
      set(e.whine.playbackRate, (900 + 2900 * n) / TURBINE_HZ, 0.2);
      set(e.whineGain.gain, 0.07 * n * n * quiet * (f.cockpit ? 1.4 : 1));
      set(e.roarGain.gain, 0.6 * n * n * (0.6 + 0.4 * f.torque) * quiet * inside);
      set(e.roarFilter.frequency, 300 + 1500 * n);
      set(e.abGain.gain, (f.afterburner ? 0.6 : 0.14 * n * f.torque) * quiet * inside, 0.25);
      set(e.engineGain.gain, 0);
    }
    this.updateAir(e.air, f, this.mode === 'jet' ? 250 : 40, quiet);
  }

  /** A ground vehicle: its diesel or turbine, and its tracks or tyres. */
  private buildGround(): void {
    const d = this.aircraft!, out = this.outside;
    if (!isGround(d)) return;
    const motorGain = this.gain(0), motorFilter = this.filter('lowpass', 900, 0.6);
    motorFilter.connect(motorGain).connect(out);
    const m = motorOf(d), k = this.engineKey(d);
    if (m.kind !== 'diesel') this.drive = null;
    else if (this.drive?.motor !== m) this.drive = new Drivetrain(m);
    // Started together and always sped up together, so their firings fall on the same beat.
    const at = this.ctx!.currentTime + 0.03;
    const motor = (k?.rpms ?? []).map((rpm, i) => {
      const src = this.loopOf(`${k!.key}:${i}`, at), gain = this.gain(0);
      src.playbackRate.value = Math.max(1, this.drive!.rpm) / rpm;
      src.connect(gain).connect(motorFilter);
      return { src, gain, rpm };
    });
    // A tank's turbine, or a diesel's turbocharger: the same whistle at very different strengths.
    const whineGain = this.gain(0), whine = this.loopOf('turbine');
    whine.connect(whineGain).connect(out);
    const rush = this.gain(0), rushFilter = this.filter('lowpass', 600, 0.5);
    this.roarSource().connect(rushFilter).connect(rush).connect(out);
    const runFilter = this.filter('lowpass', 2600, 0.5);
    runFilter.connect(out);
    const run = (d.tracked ? ['tracksSlow', 'tracksFast'] : ['tyres']).map((name) => {
      const src = this.loopOf(name), gain = this.gain(0);
      src.connect(gain).connect(runFilter);
      return { src, gain };
    });
    const squeal = this.gain(0);
    if (d.tracked) this.loopOf('squeal').connect(squeal).connect(out);
    this.g = { motor, motorGain, motorFilter, whine, whineGain, rush, rushFilter, run, runFilter, squeal, air: this.buildAir() };
  }

  private updateGround(f: AudioFrame): void {
    const g = this.g!, d = this.aircraft!;
    if (!isGround(d)) return;
    // A moment ahead, so that everything set here takes effect together.
    const t = this.ctx!.currentTime + 0.012;
    const set = (param: AudioParam, value: number, k = 0.08) => param.setTargetAtTime(value, t, k);
    const quiet = f.paused || f.destroyed ? 0 : 1 - (f.away ?? 0);
    const speed = f.groundSpeed ?? 0, pace = Math.min(1.1, speed / (d.perf.topSpeedKmh / 3.6));
    // The physics idles at 0.3; below that the engine is being cranked or running down.
    const n = Math.max(0, Math.min(1, (f.rotorN - 0.3) / 0.7)), alive = Math.min(1, f.rotorN / 0.3), pull = Math.min(1, f.torque);
    const m = motorOf(d);
    if (m.kind === 'diesel' && this.drive) {
      const drive = this.drive;
      if (!f.paused) drive.update(f.dt, pace, pull, alive);
      const rpm = Math.max(30, drive.rpm), revs = Math.max(0, (rpm - m.idle) / (m.top - m.idle)), steps = g.motor;
      // Between which two recordings the engine is, by ratio.
      const at = Math.max(0, Math.min(steps.length - 1, (Math.log(rpm / m.idle) / Math.log(m.top / m.idle)) * (steps.length - 1)));
      steps.forEach((s, i) => {
        set(s.src.playbackRate, rpm / s.rpm, 0.05);
        set(s.gain.gain, Math.sqrt(Math.max(0, 1 - Math.abs(at - i))), 0.05);
      });
      set(g.motorFilter.frequency, 700 + 900 * revs + 2200 * drive.load);
      set(g.motorGain.gain, 0.42 * m.level * alive * alive * (0.5 + 0.22 * revs + 0.28 * drive.load) * quiet);
      // The turbocharger spools with the fire it is fed; its rush of air is most of what is heard.
      const boost = revs * (0.25 + 0.75 * drive.load);
      set(g.whine.playbackRate, (1500 + 2300 * boost) / TURBINE_HZ, 0.3);
      set(g.whineGain.gain, 0.022 * m.level * boost * quiet, 0.2);
      set(g.rush.gain, 0.1 * m.level * alive * (0.15 + 0.85 * boost) * quiet, 0.12);
      set(g.rushFilter.frequency, 420 + 900 * boost);
    } else if (m.kind === 'turbine') {
      // The gas generator idles at over half speed and never drops far below it.
      const spool = alive * (0.6 + 0.4 * Math.max(pull, n * 0.7));
      set(g.whine.playbackRate, (m.whine * Math.max(0.1, spool)) / TURBINE_HZ, 0.45);
      set(g.whineGain.gain, 0.16 * m.level * spool * spool * quiet, 0.3);
      set(g.rush.gain, 0.6 * m.level * alive * (0.3 + 0.35 * n + 0.35 * pull) * quiet, 0.25);
      set(g.rushFilter.frequency, 380 + 700 * n + 500 * pull, 0.25);
    }
    const moving = Math.min(1, speed / 2.5), fast = Math.min(1, pace);
    if (d.tracked) {
      // Links a second, each side. Slow, each pad is a separate thud; fast, they run into a roar.
      const rate = speed / trackPitch(d), blend = Math.max(0, Math.min(1, Math.log(Math.max(1, rate) / 26) / Math.log(60 / 26)));
      const level = 0.5 * moving * (0.45 + 0.55 * Math.sqrt(fast)) * quiet;
      set(g.run[0].src.playbackRate, Math.max(0.45, Math.min(2.2, rate / 18)));
      set(g.run[1].src.playbackRate, Math.max(0.5, Math.min(2, rate / 80)));
      set(g.run[0].gain.gain, level * Math.sqrt(1 - blend));
      set(g.run[1].gain.gain, level * Math.sqrt(blend));
      set(g.runFilter.frequency, f.soft ? 1500 : 2600);
      set(g.squeal.gain, 0.05 * Math.abs(f.steer ?? 0) * moving * (1 - 0.6 * fast) * quiet, 0.2);
    } else {
      // Heavy lugged tyres growl on a road; on soft ground they only rumble.
      const size = Math.min(1, d.mass.empty / 16000);
      set(g.run[0].src.playbackRate, Math.max(0.35, Math.min(2, speed / 15)));
      set(g.run[0].gain.gain, (0.2 + 0.12 * size) * moving * (0.15 + 0.85 * fast) * quiet);
      set(g.runFilter.frequency, f.soft ? 650 : 1900);
    }
    this.updateAir(g.air, f, 40, quiet * 0.7);
  }

  private rotors: { out: GainNode; tone: BiquadFilterNode; pan: StereoPannerNode; motors: OscillatorNode[]; quietAt: number } | null = null;

  /**
   * A drone's four small motors, each a little off the others so that they beat: `level` 0 to 1 at
   * the ear, `effort` how hard they work, `far` how much of the top the air has taken.
   */
  drone(level: number, effort: number, pan = 0, far = 0): void {
    const ctx = this.ctx;
    if (!ctx || (!this.rotors && level < 0.01)) return;
    if (!this.rotors) {
      const out = this.gain(0), tone = this.filter('lowpass', 3000, 0.6), p = ctx.createStereoPanner();
      const motors = [1, 1.013, 0.988, 1.031].map((k) => {
        const o = ctx.createOscillator();
        o.type = 'sawtooth';
        o.detune.value = 1200 * Math.log2(k);
        o.connect(tone);
        o.start();
        return o;
      });
      tone.connect(this.filter('highpass', 170, 0.6)).connect(out).connect(p).connect(this.master);
      this.rotors = { out, tone, pan: p, motors, quietAt: 0 };
    }
    const r = this.rotors, t = ctx.currentTime;
    r.motors.forEach((o, i) => o.frequency.setTargetAtTime(150 + 260 * effort + 9 * Math.sin(t * (2.1 + i * 0.7)), t, 0.07));
    r.tone.frequency.setTargetAtTime((900 + 2600 * effort) * (1 - 0.75 * far), t, 0.1);
    r.out.gain.setTargetAtTime(level * 0.075, t, 0.06);
    r.pan.pan.setTargetAtTime(Math.max(-0.9, Math.min(0.9, pan)), t, 0.08);
    if (level >= 0.01) r.quietAt = t;
    else if (t - r.quietAt > 1) {
      for (const o of r.motors) o.stop();
      r.pan.disconnect();
      this.rotors = null;
    }
  }

  private servo: { out: GainNode; whine: OscillatorNode; rush: AudioBufferSourceNode; peak: number } | null = null;

  /** Hydraulics: a pump's whine and the rush of fluid while parts move, and a clunk as the last one locks home. */
  private hydraulics(level: number): void {
    const ctx = this.ctx;
    if (!ctx || (!this.servo && level < 0.02)) return;
    if (!this.servo) {
      const out = this.gain(0), whine = ctx.createOscillator(), rush = ctx.createBufferSource();
      whine.type = 'sawtooth';
      rush.buffer = this.noise;
      rush.loop = true;
      whine.connect(this.filter('bandpass', 900, 2.2)).connect(this.gain(0.5)).connect(out);
      rush.connect(this.filter('bandpass', 1500, 0.8)).connect(this.gain(0.35)).connect(out);
      out.connect(this.master);
      whine.start();
      rush.start();
      this.servo = { out, whine, rush, peak: 0 };
    }
    const s = this.servo, t = ctx.currentTime;
    s.peak = Math.max(s.peak, level);
    s.whine.frequency.setTargetAtTime(170 + 330 * level, t, 0.08);
    s.out.gain.setTargetAtTime(level > 0.02 ? 0.16 * Math.sqrt(level) : 0, t, 0.04);
    if (level > 0.02) return;
    if (s.peak > 0.15) this.thump(0.3, 120, 48, 0.09, 0, this.master);
    s.whine.stop(t + 0.3);
    s.rush.stop(t + 0.3);
    this.servo = null;
  }

  update(f: AudioFrame): void {
    this.hydraulics(f.paused ? 0 : f.servo ?? 0);
    if (this.ctx && this.burst && this.ctx.currentTime > this.burst.until) this.endBurst();
    if (this.ctx && this.g) {
      this.updateGround(f);
      return;
    }
    if (this.ctx && this.e && this.aircraft) {
      // On foot there is no engine: only the wind and the rain.
      this.updateJet(this.mode === 'foot' ? { ...f, rotorN: 0, engineOn: false, torque: 0, load: 0, groundSpeed: 0, afterburner: false, cockpit: false } : f);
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

    const n = Math.min(1, f.rotorN);
    const load = Math.max(0, Math.min(1.6, f.load));
    // Slap grows with blade load, airspeed and descent through the wake.
    const slap = n * n * (0.25 + 0.5 * load + 0.008 * f.airspeed + 0.9 * f.slapBoost) * (0.6 + 0.6 * v.slap);
    const turn = Math.max(0.03, f.rotorN), tr = this.visual.tailRotor;
    set(p.push.playbackRate, turn);
    set(p.slap.playbackRate, turn);
    set(p.pushGain.gain, 0.42 * n * n * (0.4 + 0.6 * load) * v.gain * quiet);
    set(p.slapGain.gain, 0.26 * slap * v.gain * quiet);
    // Tail blades run at about the main rotor's tip speed on a far smaller circle.
    set(p.tail.frequency, Math.max(1, (d.rotor.tipSpeed / (2 * Math.PI * Math.max(0.3, tr[1]))) * tr[2] * f.rotorN));
    set(p.tailGain.gain, 0.022 * n * n * (0.6 + 0.4 * f.torque) * v.gain * (f.cockpit ? 0.5 : 1) * quiet);

    const ng = this.ng;
    set(p.turb.playbackRate, (v.turbineHz / TURBINE_HZ) * (0.25 + 0.75 * ng), 0.15);
    set(p.turbGain.gain, 0.09 * v.turbineGain * ng * ng * (f.cockpit ? 1.5 : 1) * quiet);
    set(p.hissGain.gain, 0.05 * ng * (0.5 + 0.5 * f.torque) * quiet);
    set(p.hissFilter.frequency, 1800 + 1600 * ng);
    set(p.rumble.frequency, v.rumbleHz * Math.max(0.05, f.rotorN));
    set(p.rumbleGain.gain, 0.07 * n * (0.5 + 0.5 * f.torque) * (f.cockpit ? 1.6 : 1) * (1 + f.vibration) * quiet);

    const w = Math.min(1, f.airspeed / 75);
    // Reuse the filtered noise source. Ground return strengthens the low
    // broadband rush in a hover, falling away in forward flight.
    const returnFlow = Math.min(1, f.groundWash ?? 0) * (1 - w) ** 2;
    set(p.windGain.gain, (0.02 + 0.25 * w * w + 0.15 * returnFlow) * quiet * (f.cockpit ? 0.45 : 1));
    set(p.windFilter.frequency, 250 + 2200 * w + 440 * returnFlow);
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

  /** One soldier through the door: two boots on the cabin floor and a rattle of kit, or gloves on a rope. */
  boots(rope: boolean): void {
    if (rope) {
      this.noiseHit(0.1, 'bandpass', 1500, 700, 0.5, 0, 1.2, true);
      return;
    }
    for (const at of [0, 0.15]) {
      this.noiseHit(0.32, 'lowpass', 420, 110, 0.09, at, 1.4, true);
      this.noiseHit(0.05, 'bandpass', 2600, 1900, 0.04, at + 0.02, 3, true);
    }
  }

  /** A line in the chat: a soft tick; from a squad, the click of a radio key. */
  chatter(squad: boolean): void {
    if (squad) this.noiseHit(0.07, 'bandpass', 2100, 1700, 0.07, 0, 1.6, true);
    else this.chime([1320], 0.05, 0.025);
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

  // ---- Baked one-shots ------------------------------------------------------------

  /**
   * Play a take of a baked sound. `distance` makes it late and dull and `pan` puts it to a side;
   * `level` is what it would be at the source, already allowing for how far off it is.
   */
  private shot(name: string, level: number, o: { distance?: number; pan?: number; rate?: number; delay?: number; send?: number; dest?: AudioNode; lowpass?: number } = {}): void {
    const takes = this.bank.get(name);
    if (!this.ctx || !takes?.length || level < 0.004) return;
    // A crowded sky: past this many at once the quiet ones could not be made out anyway.
    if (this.voices > 48 || (this.voices > 28 && level < 0.12)) return;
    const ctx = this.ctx, distance = o.distance ?? 0;
    let i = Math.floor(Math.random() * takes.length);
    if (takes.length > 1 && i === this.lastTake.get(name)) i = (i + 1) % takes.length;
    this.lastTake.set(name, i);
    const s = ctx.createBufferSource(), g = ctx.createGain();
    s.buffer = takes[i];
    s.playbackRate.value = (o.rate ?? 1) * (0.96 + 0.08 * Math.random());
    g.gain.value = level;
    let tip: AudioNode = s;
    // The air eats the highs first.
    const cut = Math.min(o.lowpass ?? 20000, Math.max(260, 17000 * Math.exp(-distance / 620)));
    if (cut < 15000) tip = tip.connect(this.filter('lowpass', cut, 0.5));
    tip = tip.connect(g);
    if (o.send !== 0) {
      const wet = this.gain(o.send ?? 0.12 + 0.5 * Math.min(1, distance / 1500));
      g.connect(wet).connect(this.reverbIn);
    }
    if (o.pan) {
      const p = ctx.createStereoPanner();
      p.pan.value = Math.max(-1, Math.min(1, o.pan)) * 0.8;
      tip = tip.connect(p);
    }
    tip.connect(o.dest ?? this.outside);
    this.voices++;
    s.onended = () => {
      this.voices--;
      g.disconnect();
    };
    s.start(ctx.currentTime + 0.004 + (o.delay ?? 0) + Math.min(9, distance / 343));
  }

  /** The report nearest a gun's calibre. */
  private report(mm: number): string {
    return mm < 10 ? 'gun7' : mm < 16 ? 'gun12' : mm < 26 ? 'gun20' : mm < 36 ? 'gun30' : 'gun40';
  }

  /** A round from our own gun, `mm` calibre at `rate` a second. Rotary guns run together into one tearing note. */
  gunShot(mm: number, rate: number): void {
    if (!this.ctx) return;
    // The structure it is bolted to carries it straight into the cabin too.
    if (rate < 40) {
      const k = Math.min(1.25, 0.45 + mm / 40);
      this.shot(this.report(mm), 0.62 * k, { dest: this.boomBus });
      this.thump(0.16 * k, 150 - mm, 60, 0.05, 0, this.master);
      return;
    }
    const key = rate > 75 ? 'burst100' : rate > 52 ? 'burst55' : 'burst50', now = this.ctx.currentTime;
    if (this.burst?.key !== key) {
      this.endBurst(false);
      const buf = this.bank.get(key)?.[0];
      if (!buf) return;
      const src = this.ctx.createBufferSource(), gain = this.gain(0);
      src.buffer = buf;
      src.loop = true;
      gain.gain.setTargetAtTime(0.5, now, 0.008);
      src.connect(gain).connect(this.boomBus);
      const wet = this.gain(0.16);
      gain.connect(wet).connect(this.reverbIn);
      // The barrels take a moment to come up to speed.
      // The tank-killer's 30 mm runs a fifth lower than the fighters' guns: a growl, not a zip.
      const pitch = mm >= 30 && rate <= 75 ? 0.8 : 1;
      src.playbackRate.setValueAtTime(0.72 * pitch, now);
      src.playbackRate.linearRampToValueAtTime(pitch, now + 0.22);
      src.start(now, Math.random() * 0.4);
      this.burst = { src, gain, key, until: 0, mm };
    }
    this.burst!.until = now + 0.075;
  }

  /** A shot from the weapon in our own hands: rifle, rocket or missile. */
  handShot(look: ArmLook): void {
    if (!this.ctx) return;
    if (!isTube(look)) {
      // Small calibres crack higher and shorter; the shotgun and the marksman's rifle are heavier.
      // The action is in the recording already.
      const [take, level, rate, low] = GUN_SOUND[look as keyof typeof GUN_SOUND];
      this.shot(take, level, { dest: this.boomBus, send: 0.3, rate });
      this.thump(low, 170 * Math.min(1, rate), 70 * Math.min(1, rate), 0.045 + low * 0.1, 0, this.master);
      if (look === 'shotgun') {
        this.noiseHit(0.17, 'bandpass', 1500, 900, 0.05, 0.2, 1.8, true);
        this.noiseHit(0.2, 'bandpass', 2300, 1500, 0.045, 0.4, 2, true);
      }
      return;
    }
    this.shot('rocket', 0.85, { dest: this.boomBus, send: 0.3 });
    if (look === 'launcher') this.shot('cannon', 0.55, { dest: this.boomBus, send: 0.4, rate: 1.5 });
  }

  /**
   * Reloading by hand: the magazine out and the new one in; one shell; or a fresh tube on the shoulder. `time`: how long it
   * takes. `dry`: the weapon was empty, so the bolt is worked at the end.
   */
  reload(look: ArmLook, time: number, dry: boolean): void {
    const clack = (at: number, level: number, f: number) => {
      this.noiseHit(level, 'bandpass', f, f * 0.55, 0.035, at, 2.6, true);
      this.noiseHit(level * 0.7, 'lowpass', 520, 180, 0.05, at, 1.2, true);
    };
    if (look === 'shotgun') {
      // One shell, thumbed in; the first into an empty gun goes home with the fore-end.
      clack(time * 0.62, 0.15, 1500 + 300 * Math.random());
      if (dry) clack(time * 0.9, 0.22, 2100);
    } else if (!isTube(look)) {
      clack(time * 0.22, 0.16, 2100);
      this.noiseHit(0.05, 'bandpass', 900, 500, 0.16, time * 0.3, 1, true);
      clack(time * 0.72, 0.22, 1700);
      if (!dry) return;
      clack(time * 0.88, 0.2, 3000);
      clack(time * 0.93, 0.17, 2400);
    } else {
      this.noiseHit(0.1, 'lowpass', 700, 200, 0.2, time * 0.12, 1, true);
      clack(time * 0.6, 0.2, 1100);
      clack(time * 0.85, 0.22, 1500);
    }
  }

  /** A grenade: its pin and lever, a bounce off something, or smoke hissing out. */
  grenade(what: 'throw' | 'clink' | 'hiss', dist = 0, pan = 0): void {
    const k = 1 / (1 + dist / 9);
    if (k < 0.04) return;
    if (what === 'throw') {
      this.noiseHit(0.1, 'bandpass', 4200, 3600, 0.02, 0, 5, true);
      this.noiseHit(0.09, 'bandpass', 900, 380, 0.16, 0.05, 0.8, true);
      this.noiseHit(0.07, 'bandpass', 3100, 2500, 0.03, 0.2, 4, true);
    } else if (what === 'clink') {
      this.noiseHit(0.22 * k, 'bandpass', 2700 + Math.random() * 700, 2000, 0.045, 0, 6, true);
      this.noiseHit(0.15 * k, 'lowpass', 500, 200, 0.05, 0, 1, true);
    } else {
      this.shot('rocket', 0.1 * k, { distance: dist, pan, rate: 1.7 });
      this.noiseHit(0.13 * k, 'bandpass', 5200, 3400, 3.2, 0.02, 0.7, true);
    }
  }

  /** A weapon brought up, or a trigger that finds nothing. */
  handling(dry: boolean): void {
    if (dry) this.noiseHit(0.12, 'bandpass', 3200, 2600, 0.018, 0, 4, true);
    else {
      this.noiseHit(0.08, 'bandpass', 1100, 700, 0.12, 0, 0.9, true);
      this.noiseHit(0.09, 'bandpass', 2300, 1500, 0.03, 0.16, 2.5, true);
    }
  }

  /** One footfall: `hard` on concrete and roofs, else grass and dirt, or water. */
  footstep(on: 'soft' | 'hard' | 'water', run: boolean): void {
    const k = run ? 1.5 : 1, r = 0.85 + Math.random() * 0.3;
    if (on === 'water') this.noiseHit(0.1 * k, 'bandpass', 900 * r, 350, 0.16, 0, 0.8, true);
    else if (on === 'hard') {
      this.noiseHit(0.13 * k, 'lowpass', 700 * r, 160, 0.055, 0, 1.3, true);
      this.noiseHit(0.03 * k, 'bandpass', 2600 * r, 1600, 0.03, 0.03, 2, true);
    } else {
      this.noiseHit(0.12 * k, 'lowpass', 380 * r, 110, 0.075, 0, 1.1, true);
      this.noiseHit(0.024 * k, 'bandpass', 3800 * r, 2400, 0.09, 0.015, 0.7, true);
    }
    // Webbing and magazines shift on the run.
    if (run) this.noiseHit(0.018, 'bandpass', 1800 * r, 1200, 0.05, 0.05, 1.5, true);
  }

  private endBurst(tail = true): void {
    const b = this.burst;
    if (!b || !this.ctx) return;
    this.burst = null;
    const now = this.ctx.currentTime;
    b.gain.gain.setTargetAtTime(0, now, 0.018);
    b.src.playbackRate.setTargetAtTime(0.6, now, 0.09);
    b.src.stop(now + 0.25);
    // The last round's report runs off over the land.
    if (tail) this.shot(this.report(b.mm), 0.4, { send: 0.6 });
  }

  /** One round from a gunship's battery, by the size of its blast: the howitzer, the Bofors, the rotary guns. */
  batteryShot(size: number, rate: number): void {
    if (size > 2) this.cannonShot(0);
    else if (size > 0.8) this.shot('gun40', 0.95, { dest: this.boomBus, send: 0.3 });
    else this.gunShot(size > 0.3 ? 30 : 20, rate);
  }

  /** A tank's main gun: ours, with the breech working inside; someone else's, late and duller by the distance. */
  cannonShot(distance: number, pan = 0): void {
    const near = Math.max(0, 1 - distance / 6000);
    if (near <= 0.02) return;
    if (distance < 12) {
      this.shot('cannon', 1.25, { dest: this.boomBus, send: 0.35 });
      this.shot('breech', 0.3, { dest: this.master, delay: 0.14, send: 0 });
      return;
    }
    this.shot('cannon', 0.15 + Math.pow(near, 1.7), { distance, pan });
  }

  /** A shell striking. */
  shellImpact(distance: number, on: Struck, pan = 0): void {
    const near = Math.max(0, 1 - distance / 3000);
    this.shot(on, 0.95 * Math.pow(near, 1.4), { distance, pan, rate: on === 'dirt' ? 1 : 0.75 });
  }

  /** A bullet striking near us: a knock off steel, a smack in brick or dirt, and now and then a ricochet off something hard. */
  bulletImpact(distance: number, on: Struck, pan = 0): void {
    const near = Math.max(0, 1 - distance / 260);
    if (near <= 0.02) return;
    const k = near * near;
    this.shot(on, 0.14 * k, { distance, pan, rate: 1.5 + 0.4 * Math.random(), send: 0.05 });
    if (on !== 'dirt' && Math.random() < 0.08) this.shot('ricochet', 0.1 * k, { distance, pan });
  }

  /** Enemy fire heard from a distance: the report comes after the round has gone by. */
  enemyShot(distance: number, flak: boolean, pan = 0): void {
    const k = Math.max(0, 1 - distance / 2600);
    this.shot(flak ? 'gun30' : 'gun12', (flak ? 0.6 : 0.42) * Math.pow(k, 1.8), { distance, pan });
  }

  /** A soldier's rifle: sharp close by, a dry pop far off. */
  rifleShot(distance: number, pan = 0): void {
    const k = Math.max(0, 1 - distance / 1300);
    this.shot('gun7', 0.34 * Math.pow(k, 2), { distance, pan });
  }

  missileLaunch(enemy: boolean, distance: number, pan = 0): void {
    const k = enemy ? Math.pow(Math.max(0.08, 1 - distance / 4500), 1.5) : 1;
    this.shot('rocket', 0.75 * k, { distance: enemy ? distance : 0, pan, dest: enemy ? undefined : this.boomBus });
  }

  flarePop(): void {
    this.noiseHit(0.32, 'highpass', 2200, 900, 0.07);
    this.noiseHit(0.12, 'bandpass', 3000, 1400, 0.6, 0.03, 2);
  }

  /** A round passing close by, faster than sound. */
  crack(): void {
    this.shot('crack', 0.5, { pan: Math.random() * 1.6 - 0.8, send: 0.06 });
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
    const f = this.filter('lowpass', Math.max(220, 16000 * Math.exp(-distance / 520)), 0.5);
    f.connect(this.boomBus);
    return f;
  }

  /**
   * An explosion of `size` (1 ≈ a missile warhead). Close by, the full blast; as it gets further
   * off, more and more only the long roll of it, late by the distance.
   */
  boom(distance: number, size: number, pan = 0, delay = 0): void {
    const reach = 3200 + 2600 * size, near = Math.max(0, 1 - distance / reach);
    if (near <= 0.01) return;
    const loud = Math.min(1.35, 0.5 + 0.42 * size) * Math.pow(near, 1.9);
    const take = size < 0.8 ? 'blast1' : size < 2.1 ? 'blast2' : 'blast3', base = size < 0.8 ? 0.45 : size < 2.1 ? 1.2 : 3.4;
    // Between the baked sizes, a bigger one is a slower one.
    const rate = Math.max(0.72, Math.min(1.3, Math.cbrt(base / Math.max(0.15, size)))), dest = distance < 250 ? this.boomBus : undefined;
    const far = Math.min(1, Math.max(0, (distance - 500) / 1500));
    this.shot(take, loud * (1 - 0.7 * far), { distance, pan, rate, delay, dest });
    if (far > 0) this.shot('far', 0.75 * far * Math.min(1.2, 0.4 + 0.4 * size) * Math.pow(near, 1.2), { distance, pan: pan * 0.6, rate, delay });
    // Close enough to feel.
    if (distance < 220) this.thump(0.8 * (1 - distance / 220) * Math.min(1.3, size), 52, 22, 0.45, delay + distance / 343);
  }

  /** Masonry coming down, `size` 0 to 1. */
  collapse(distance: number, size: number, pan = 0): void {
    const near = Math.max(0, 1 - distance / 2600);
    this.shot('collapse', (0.45 + 0.75 * size) * Math.pow(near, 1.6), { distance, pan, rate: 1.25 - 0.45 * size });
  }

  /** A piece of wreckage hitting something at `speed` m/s; `size` 0 to 1. */
  wreckHit(distance: number, speed: number, size: number, pan = 0): void {
    const near = Math.max(0, 1 - distance / 900), k = Math.min(1, speed / 25);
    const level = (0.15 + 0.6 * size) * k * near * near;
    this.shot(size > 0.45 ? 'crunch' : 'steel', level, { distance, pan, rate: 1.35 - 0.6 * size });
  }

  /** Touching down or striking the ground at `speed` m/s. */
  impact(speed: number): void {
    const k = Math.min(1, speed / 9);
    if (!this.ctx || k < 0.04) return;
    // The physics reports a contact on every step it lasts. It is one knock, unless it gets harder.
    const now = this.ctx.currentTime, last = this.knock;
    const same = now - last.at < 0.22 && speed < last.speed * 1.5;
    this.knock = { at: now, speed: same ? last.speed : speed };
    if (same) return;
    const d = this.aircraft;
    if (d && isGround(d) && speed < d.damage.hardLanding) {
      // Riding over something: the hull heaves on its springs and what is stowed in it shifts.
      const h = Math.max(0, speed - 1.8) / d.damage.hardLanding, m = Math.min(1, 0.5 + d.mass.empty / 60000);
      this.thump(0.9 * h * m, 62, 30, 0.13, 0, this.outside);
      this.layer(this.brown, 1.3 * h * m, 'lowpass', 520, 110, 0.012, 0.2, 0, 0.6, this.outside);
      return;
    }
    // Skids and airframe meeting the ground: a dull thud, never a clang.
    this.thump(0.25 + 0.75 * k, 95 + 40 * k, 38, 0.12 + 0.2 * k);
    this.layer(this.brown, 0.3 + 0.7 * k, 'lowpass', 500 + 1500 * k, 90, 0.002, 0.12 + 0.3 * k, 0, 0.6, this.boomBus, 0.15 * k);
    // Hard: the structure crumples.
    if (k > 0.3) this.shot('crunch', 0.9 * k, { dest: this.boomBus, rate: 1.25 - 0.35 * k });
  }

  /** Our own aircraft blowing up around us. */
  explode(): void {
    // The blow that did it is drowned in this.
    if (this.ctx) this.knock = { at: this.ctx.currentTime + 0.3, speed: Infinity };
    this.boom(8, OWN_BLAST);
    this.shot('crunch', 0.9, { delay: 0.12, rate: 0.85, dest: this.boomBus });
    this.shot('steel', 0.4, { delay: 0.9 });
    // Fuel and ammunition going, one after another.
    this.boom(14, 0.5, 0.4, 0.55 + Math.random() * 0.3);
    this.boom(20, 0.35, -0.4, 1.3 + Math.random() * 0.6);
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

  /**
   * A round striking us: a hard knock through the structure, not a bell; on foot, a dull punch.
   * `heavy`: a warhead, whose blast is played on its own; this is what it does to the airframe.
   */
  ping(heavy: boolean): void {
    if (!this.ctx) return;
    if (this.mode === 'foot') {
      this.thump(0.5, 130, 55, 0.07, 0, this.master);
      this.noiseHit(0.22, 'lowpass', 900, 200, 0.06, 0, 0.8, true);
    } else if (heavy) this.shot('crunch', 0.6, { dest: this.master, delay: 0.03, rate: 1.2, send: 0 });
    else {
      this.shot('steel', 0.42, { dest: this.master, rate: 0.9 + 0.3 * Math.random(), send: 0, lowpass: 4500 });
      this.thump(0.4, 170, 75, 0.06, 0, this.master);
    }
  }

  /** A target of ours destroyed: a low double knock, felt more than heard. The hit marker shows the hits. */
  kill(): void {
    this.thump(0.22, 150, 95, 0.05, 0, this.master);
    this.thump(0.26, 115, 70, 0.08, 0.09, this.master);
  }

  /** The trigger or the release pressed with nothing left: a relay closing on nothing. */
  empty(): void {
    this.thump(0.16, 190, 110, 0.03, 0, this.master);
    this.noiseHit(0.09, 'lowpass', 1300, 500, 0.03, 0, 0.8, true);
  }

  // ---- The nuclear bomb ------------------------------------------------------------

  /** The rack lets go of four tonnes: a clank through the airframe, and the aircraft heaving up without it. */
  nukeRelease(): void {
    this.shot('breech', 0.9, { dest: this.master, rate: 0.55, send: 0 });
    this.shot('steel', 0.5, { dest: this.master, rate: 0.6, send: 0, delay: 0.09 });
    this.thump(0.9, 64, 24, 0.5, 0.05, this.master);
  }

  /** Its canopies breaking out: cloth cracking open against the wind. */
  nukeChute(distance: number): void {
    const k = Math.pow(Math.max(0, 1 - distance / 5000), 1.6), late = Math.min(9, distance / 343), air = this.ctx ? this.air(distance * 0.5) : null;
    if (!air || k <= 0.02) return;
    for (let i = 0; i < 3; i++) this.layer(this.pink, (1 - i * 0.25) * k, 'lowpass', 2400 - 500 * i, 180, 0.004, 0.16 + 0.08 * i, late + i * 0.13, 0.6, air, 0.5);
    this.thump(0.7 * k, 90, 34, 0.3, late, air);
    this.layer(this.pink, 0.22 * k, 'bandpass', 700, 420, 0.4, 2.2, late + 0.3, 0.8, air, 0.2);
  }

  private sirens: { out: GainNode; stop: () => void } | null = null;

  /** The air-raid sirens of the towns round about, winding up and down while a bomb hangs in the air. */
  siren(on: boolean): void {
    if (!this.ctx || on === !!this.sirens) return;
    const ctx = this.ctx, t = ctx.currentTime;
    if (!on) {
      // Left to run down, as they do.
      const S = this.sirens!;
      S.out.gain.setTargetAtTime(0, t, 0.9);
      setTimeout(S.stop, 5000);
      this.sirens = null;
      return;
    }
    const out = this.gain(0), low = this.filter('lowpass', 1500, 0.4), wet = this.gain(0.9), osc: OscillatorNode[] = [];
    out.gain.setTargetAtTime(0.16, t, 1.2);
    // Three of them, at different distances and never in step: that is what makes it a town and not a phone.
    for (const [f, period, late, level, pan] of [[412, 8.4, 0, 1, -0.5], [398, 9.1, 1.7, 0.7, 0.45], [431, 7.7, 3.1, 0.45, 0.1]]) {
      const o = ctx.createOscillator(), o2 = ctx.createOscillator(), g = this.gain(level), p = ctx.createStereoPanner();
      o.type = 'sawtooth';
      o2.type = 'square';
      for (const [x, k] of [[o, 1], [o2, 1.2]] as const) {
        x.frequency.setValueAtTime(90 * k, t);
        // Up over three seconds, held, and down again: two minutes of it at most.
        for (let c = 0; c < 14; c++) {
          const at = t + late + c * period;
          x.frequency.setTargetAtTime(f * k, at, 0.95);
          x.frequency.setTargetAtTime(f * 0.62 * k, at + period * 0.56, 1.05);
        }
        x.start(t);
        osc.push(x);
      }
      p.pan.value = pan;
      const g2 = this.gain(0.35);
      o.connect(g);
      o2.connect(g2).connect(g);
      g.connect(p).connect(low);
    }
    low.connect(out).connect(this.outside);
    out.connect(wet).connect(this.reverbIn);
    this.sirens = { out, stop: () => { for (const o of osc) o.stop(); out.disconnect(); } };
  }

  /**
   * The burst itself: light, and no sound at all. The world seems to hold its breath, then the
   * ground begins to shake, for the shock runs quicker through rock. `wait`: until the blast is here, s.
   */
  nukeFlash(distance: number, wait: number): void {
    if (!this.ctx) return;
    const ctx = this.ctx, t = ctx.currentTime, g = this.master.gain, v = this.muted ? 0 : this.volume, near = Math.max(0, 1 - distance / 45000);
    if (near <= 0) return;
    this.siren(false);
    g.cancelScheduledValues(t);
    g.setTargetAtTime(v * (1 - 0.8 * near), t, 0.03);
    g.setTargetAtTime(v, t + Math.min(1.5, wait * 0.5), 0.5);
    // Everything electrical jumps.
    this.layer(this.noise, 0.18 * near, 'bandpass', 5200, 2400, 0.002, 0.12, 0, 1.4, this.master, 0);
    const roll = Math.min(3, distance / 5000);
    if (wait > roll + 0.8) {
      const run = Math.min(24, wait - roll);
      this.layer(this.brown, 0.85 * near, 'lowpass', 45, 95, run, 2.5, roll, 0.8, this.boomBus, 0.1);
      this.thump(0.5 * near, 34, 24, 1.4, roll);
    }
  }

  /** The shock goes over the listener, `distance` m from the burst. */
  nukeShock(distance: number): void {
    if (!this.ctx) return;
    const near = Math.max(0, 1 - distance / 24000), far = Math.min(1, Math.max(0, (distance - 9000) / 9000));
    const faint = Math.pow(Math.max(0, 1 - distance / 90000), 1.5);
    this.shot('nuke', 1.5 * (1 - 0.75 * far) * Math.min(1, near * 1.6), { dest: this.boomBus, send: 0.5, rate: 1 - 0.12 * far, lowpass: 9000 * (1 - 0.8 * far) + 300 });
    this.shot('nukeFar', 1.15 * faint * (0.45 + 0.55 * far), { dest: this.boomBus, send: 0.6, rate: 0.95 });
    this.thump(1.2 * near, 38, 15, 1.6);
    this.thump(0.9 * near, 30, 15, 2.2, 0.46);
    // The country groans on for most of a minute.
    for (let i = 0; i < 9; i++) this.layer(this.brown, 0.42 * faint * Math.exp(-i * 0.2) * (0.6 + 0.6 * Math.random()), 'lowpass', 150 - 8 * i, 42, 1.5, 4 + 2 * Math.random(), 9 + i * 4.2 + 2 * Math.random(), 0.7, this.boomBus, 0.6);
    for (let i = 0; i < 5; i++) if (near > 0.35) this.shot('collapse', 0.5 * near, { delay: 1.2 + i * 1.1 + Math.random(), rate: 0.7 + 0.2 * Math.random(), pan: Math.random() * 1.6 - 0.8, distance: 500 });
    // Ears.
    if (near > 0.3) {
      const ctx = this.ctx, t = ctx.currentTime + 1.2, o = ctx.createOscillator(), g = this.gain(0);
      o.frequency.value = 5900;
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(0.018 * near, t + 0.8);
      g.gain.setTargetAtTime(0, t + 1.5, 2.6);
      o.connect(g).connect(this.master);
      o.start(t);
      o.stop(t + 14);
    }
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

/** The baked sounds' sample rate: nothing in them sits above 14 kHz. */
const BAKE_RATE = 32000;
/** The size of our own aircraft blowing up. */
export const OWN_BLAST = 2.4;
/** How many engine speeds a diesel is baked at. */
const ENGINE_STEPS = 3;
/** The main whistle of the baked turbine, Hz. */
const TURBINE_HZ = 2000;

interface Air {
  windGain: GainNode;
  windFilter: BiquadFilterNode;
  rainGain: GainNode;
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
