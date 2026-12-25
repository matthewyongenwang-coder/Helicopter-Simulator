import { BANK, engine, rotor } from './synth';

/** Bakes the sounds off the main thread. In: the sample rate (the whole bank), or a rotor or an engine to bake. Out: one take at a time. */
export type SynthJob = {
  sr: number;
  rotor?: { key: string; blades: number; bpf: number };
  engine?: { key: string; cylinders: number; litres: number; rpms: number[] };
};
export type SynthTake = { name: string; data: Float32Array };

const send = (name: string, data: Float32Array) => (self as unknown as Worker).postMessage({ name, data } satisfies SynthTake, [data.buffer]);

self.onmessage = (e: MessageEvent<SynthJob>) => {
  const { sr, rotor: k, engine: m } = e.data;
  if (k) {
    send(`${k.key}:push`, rotor(sr, k.blades, k.bpf, false, 1));
    send(`${k.key}:slap`, rotor(sr, k.blades, k.bpf, true, 2));
  } else if (m) {
    m.rpms.forEach((rpm, i) => send(`${m.key}:${i}`, engine(sr, m.cylinders, m.litres, rpm, 1)));
  } else for (const [name, [takes, make]] of Object.entries(BANK)) for (let i = 0; i < takes; i++) send(name, make(sr, i));
};
