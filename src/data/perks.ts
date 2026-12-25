/**
 * Vehicle perks: what each vehicle is better at than the rest, in a specific situation.
 * Every vehicle declares its perks here by name, with a one-line description for the
 * menu and the numbers behind it. Combat, multiplayer and resupply read `perkEffects`;
 * nothing else about a vehicle changes.
 *
 * Effects someone else's weapon must respect (seeker range against this vehicle, for
 * instance) are applied by whichever game flies that weapon, from the vehicle the
 * target is in, so they hold against other players as well as the enemy's sites.
 */
import { VEHICLES } from './vehicles';
import type { Loadout } from './weapons';

/** All multipliers default to 1 and floors to 0: a vehicle with no perk is unchanged. */
export interface PerkEffects {
  // ---- Against this vehicle -------------------------------------------------------
  /** Seekers aimed at it (enemy SAM sites, other players' missiles) lock only within this share of their range. */
  seekerRange: number;
  /** Seekers aimed at it take this many times as long to lock. */
  seekerTime: number;
  /** Enemy SAM radars cannot see it below this height above the ground, m (they already miss anything under ENEMY.sam.minAgl). */
  samFloor: number;
  /** Enemy machine guns and flak open fire on it only within this share of their range. */
  spotRange: number;
  /** Chance one of its flare salvos pulls a missile off, as a multiple of the usual. */
  flareChance: number;
  /** Missile warheads and flak bursts do this share of their usual damage. */
  blastTaken: number;
  /** Chance a hit takes out a critical system (the tail rotor), as a multiple of the usual. */
  critTaken: number;
  // ---- Its own weapons and crew ---------------------------------------------------
  /** Its missiles' seeker: time to lock, and lock range (for drones, how far their radio reaches), as multiples of the loadout's. */
  lockTime: number;
  lockRange: number;
  /** Seconds between its missile or rocket launches, as a multiple. */
  launchInterval: number;
  /** A radar-laid gun's lead window, as a multiple. */
  gunLead: number;
  /** Artillery scatter around the aim point, as a multiple. */
  artySpread: number;
  /** How fast supply points and arming pads repair, refuel and rearm it, as a multiple. */
  resupply: number;
  /** Repairs itself, away from any supply point, up to this share of health (0 = never)... */
  fieldRepairTo: number;
  /** ...at this much health per second... */
  fieldRepairRate: number;
  /** ...once it has gone this many seconds without taking damage. */
  fieldRepairDelay: number;
  /** Seconds in flight to put one lost soldier of a squad aboard back on their feet (0 = never). */
  medic: number;
}

export interface Perk {
  name: string;
  /** One line for the menu: the situation it helps in and by how much. */
  text: string;
  effects: Partial<PerkEffects>;
}

export const NO_PERKS: Readonly<PerkEffects> = Object.freeze({
  seekerRange: 1,
  seekerTime: 1,
  samFloor: 0,
  spotRange: 1,
  flareChance: 1,
  blastTaken: 1,
  critTaken: 1,
  lockTime: 1,
  lockRange: 1,
  launchInterval: 1,
  gunLead: 1,
  artySpread: 1,
  resupply: 1,
  fieldRepairTo: 0,
  fieldRepairRate: 0,
  fieldRepairDelay: 0,
  medic: 0,
});

export const PERKS: Record<string, Perk[]> = {
  // ---- Helicopters ----------------------------------------------------------------
  scout: [
    { name: 'Small signature', text: 'Enemy machine guns and flak hold fire until you are within 70% of their range.', effects: { spotRange: 0.7 } },
    { name: 'Hot rearm', text: 'Supply points turn you around 60% faster.', effects: { resupply: 1.6 } },
  ],
  utility: [
    { name: 'Field mechanic', text: 'Patches itself back up to 60% health after 8 s without taking a hit.', effects: { fieldRepairTo: 0.6, fieldRepairRate: 0.02, fieldRepairDelay: 8 } },
    { name: 'Decoy dispensers', text: 'Flares are 30% more likely to pull a missile off.', effects: { flareChance: 1.3 } },
  ],
  medium: [
    { name: 'Low observable', text: 'Missiles aimed at you lock from only 60% of their range and take 40% longer to lock.', effects: { seekerRange: 0.6, seekerTime: 1.4 } },
    { name: 'Terrain masking', text: 'SAM radars cannot see you below 35 m above the ground.', effects: { samFloor: 35 } },
  ],
  heavy: [
    { name: 'Redundant systems', text: 'Hits are 70% less likely to take out the tail rotor.', effects: { critTaken: 0.3 } },
    { name: 'Blast-hardened', text: 'Missile warheads and flak bursts do 25% less damage.', effects: { blastTaken: 0.75 } },
  ],
  attack: [
    { name: 'Armoured tub', text: 'Missile warheads and flak bursts do 30% less damage.', effects: { blastTaken: 0.7 } },
    { name: 'Fast seeker', text: 'Missiles lock 40% faster.', effects: { lockTime: 0.6 } },
  ],
  gunship: [
    { name: 'Long-range sight', text: 'Missiles lock from 25% farther away.', effects: { lockRange: 1.25 } },
    { name: 'Ripple control', text: 'Fires missiles 25% faster when you hold the trigger.', effects: { launchInterval: 0.75 } },
  ],
  rescue: [
    { name: 'Medevac kit', text: 'Repairs itself up to 75% health after 6 s without a hit. In flight, a squad aboard gets a lost soldier back every 10 s.', effects: { fieldRepairTo: 0.75, fieldRepairRate: 0.03, fieldRepairDelay: 6, medic: 10 } },
    { name: 'Rescue priority', text: 'Supply points turn you around twice as fast.', effects: { resupply: 2 } },
  ],
  // ---- Jets ------------------------------------------------------------------------
  f16: [
    { name: 'Dogfighter', text: 'Missiles lock 35% faster.', effects: { lockTime: 0.65 } },
    { name: 'Quick turn', text: 'Arming pads turn you around 50% faster.', effects: { resupply: 1.5 } },
  ],
  f22: [
    { name: 'Stealth airframe', text: 'Missiles aimed at you lock from only 70% of their range and take 25% longer to lock.', effects: { seekerRange: 0.7, seekerTime: 1.25 } },
    { name: 'Advanced countermeasures', text: 'Flares are 25% more likely to pull a missile off.', effects: { flareChance: 1.25 } },
  ],
  f35: [
    { name: 'Sensor fusion', text: 'Missiles lock 25% faster and from 20% farther away.', effects: { lockTime: 0.75, lockRange: 1.2 } },
    { name: 'Reduced signature', text: 'Missiles aimed at you lock from only 80% of their range.', effects: { seekerRange: 0.8 } },
  ],
  a10: [
    { name: 'Titanium tub', text: 'Missile warheads and flak bursts do 40% less damage.', effects: { blastTaken: 0.6 } },
    { name: 'Down in the weeds', text: 'Enemy SAM radars cannot see it below 160 m above the ground.', effects: { samFloor: 160 } },
  ],
  b52: [
    { name: 'Armoured airframe', text: 'Missile warheads and flak bursts do 25% less damage.', effects: { blastTaken: 0.75 } },
    { name: 'ALQ-172 jammer', text: 'Missiles aimed at you take 40% longer to lock, and flares are 25% more likely to pull one off.', effects: { seekerTime: 1.4, flareChance: 1.25 } },
  ],
  ac130: [
    { name: 'Armoured flight deck', text: 'Missile warheads and flak bursts do 45% less damage.', effects: { blastTaken: 0.55 } },
    { name: 'Angel flares', text: 'Flare salvos are nearly twice as likely to pull a missile off.', effects: { flareChance: 1.9 } },
  ],
  // ---- Ground ----------------------------------------------------------------------
  mbt: [
    { name: 'Composite armour', text: 'Missiles that get through the armour do 35% less damage.', effects: { blastTaken: 0.65 } },
    { name: 'Crew repairs', text: 'The crew patches the tank up to 50% health after 10 s without taking a hit.', effects: { fieldRepairTo: 0.5, fieldRepairRate: 0.012, fieldRepairDelay: 10 } },
  ],
  ifv: [
    { name: 'TOW crew', text: 'Reloads the TOW launcher 35% faster.', effects: { launchInterval: 0.65 } },
    { name: 'Quick resupply', text: 'Garages turn you around 50% faster.', effects: { resupply: 1.5 } },
  ],
  lav: [
    { name: 'Wide berth', text: 'Enemy machine guns and flak hold fire until you are within 70% of their range.', effects: { spotRange: 0.7 } },
    { name: 'Landing party', text: 'Garages turn you around 35% faster, and the crew patches the hull up to 40% health after 12 s without taking a hit.', effects: { resupply: 1.35, fieldRepairTo: 0.4, fieldRepairRate: 0.012, fieldRepairDelay: 12 } },
  ],
  spaa: [
    { name: 'Fire-control radar', text: 'The radar lays your rounds on the lead from 60% farther off it.', effects: { gunLead: 1.6 } },
    { name: 'Camouflage netting', text: 'Missiles aimed at you lock from only 75% of their range.', effects: { seekerRange: 0.75 } },
  ],
  samtruck: [
    { name: 'Track-while-scan', text: 'Missiles lock 35% faster.', effects: { lockTime: 0.65 } },
    { name: 'Long-range search', text: 'Missiles lock from 15% farther away.', effects: { lockRange: 1.15 } },
  ],
  rocket: [
    { name: 'Precision guidance', text: 'Rockets land in half the scatter around the aim point.', effects: { artySpread: 0.5 } },
    { name: 'Shoot and scoot', text: 'Rockets leave the rails 30% faster, so you can fire and move sooner.', effects: { launchInterval: 0.7 } },
  ],
  drone: [
    { name: 'Long aerial', text: 'Drones fly 25% farther from the truck before the picture goes.', effects: { lockRange: 1.25 } },
    { name: 'Ready crew', text: 'The next drone is set to launch in half the time.', effects: { launchInterval: 0.5 } },
  ],
  repair: [
    { name: 'Own workshop', text: 'The crew mends the truck itself, all the way, after 8 s without taking a hit.', effects: { fieldRepairTo: 1, fieldRepairRate: 0.02, fieldRepairDelay: 8 } },
    { name: 'Behind the lines', text: 'Enemy machine guns and flak hold fire until you are within 75% of their range.', effects: { spotRange: 0.75 } },
  ],
  humvee: [
    { name: 'Scout', text: 'Enemy machine guns and flak hold fire until you are within 60% of their range.', effects: { spotRange: 0.6 } },
    { name: 'Low profile', text: 'Missiles aimed at you lock from only 70% of their range.', effects: { seekerRange: 0.7 } },
  ],
  // ---- On foot ---------------------------------------------------------------------
  rifleman: [
    { name: 'Hard to see', text: 'Enemy guns only spot you from 340 m, or 190 m when you kneel, and soldiers open fire 20% closer. Radars never see you.', effects: { spotRange: 0.8 } },
    { name: 'Second wind', text: 'Wounds close by themselves after 6 s without being hit.', effects: { fieldRepairTo: 1, fieldRepairRate: 0.09, fieldRepairDelay: 6 } },
  ],
  medic: [
    { name: 'First aid', text: 'Team mates on foot within 7 m get better, and your own wounds close twice as fast, 4 s after the last hit.', effects: { fieldRepairTo: 1, fieldRepairRate: 0.18, fieldRepairDelay: 4 } },
    { name: 'Field surgeon', text: 'Stay with one of your squads, and a fallen soldier gets back up every 7 s (not in online matches). Soldiers open fire on you 20% closer.', effects: { spotRange: 0.8 } },
  ],
  engineer: [
    { name: 'Tool kit', text: 'Friendly vehicles that stand within 7 m of you mend by themselves, all the way. Soldiers open fire on you 20% closer.', effects: { spotRange: 0.8 } },
    { name: 'Blast suit', text: 'Blasts from missiles, shells and grenades hurt you 35% less. Wounds close after 6 s without being hit.', effects: { blastTaken: 0.65, fieldRepairTo: 1, fieldRepairRate: 0.09, fieldRepairDelay: 6 } },
  ],
  marksman: [
    { name: 'Ghillie', text: 'Soldiers and enemy guns only open fire on you from half as far.', effects: { spotRange: 0.5 } },
    { name: 'Second wind', text: 'Wounds close by themselves after 6 s without being hit.', effects: { fieldRepairTo: 1, fieldRepairRate: 0.09, fieldRepairDelay: 6 } },
  ],
  gunner: [
    { name: 'Dug in', text: 'On one knee the machine gun strays half as far and kicks less. Soldiers open fire on you 20% closer.', effects: { spotRange: 0.8 } },
    { name: 'Second wind', text: 'Wounds close by themselves after 6 s without being hit.', effects: { fieldRepairTo: 1, fieldRepairRate: 0.09, fieldRepairDelay: 6 } },
  ],
  // ---- Admin -----------------------------------------------------------------------
  osprey: [
    { name: 'Living hull', text: 'Repairs itself to full health after 4 s without taking a hit.', effects: { fieldRepairTo: 1, fieldRepairRate: 0.08, fieldRepairDelay: 4 } },
    { name: 'Spoofed seekers', text: 'Flares are 60% more likely to pull a missile off, and warheads do 60% less damage.', effects: { flareChance: 1.6, blastTaken: 0.4 } },
  ],
};

/** A vehicle's declared perks (none for an unknown id). */
export function perksOf(id: string | undefined): Perk[] {
  return (id && Object.hasOwn(PERKS, id) ? PERKS[id] : undefined) ?? [];
}

const cache = new Map<string, PerkEffects>();

/** Everything a vehicle's perks add up to: multipliers multiply, floors and field repair take the largest. */
export function perkEffects(id: string | undefined): PerkEffects {
  if (!id || !Object.hasOwn(VEHICLES, id)) return NO_PERKS;
  let out = cache.get(id);
  if (out) return out;
  out = { ...NO_PERKS };
  for (const p of perksOf(id)) {
    for (const [k, v] of Object.entries(p.effects) as [keyof PerkEffects, number][]) {
      if (k === 'samFloor' || k === 'medic' || k.startsWith('fieldRepair')) out[k] = Math.max(out[k], v);
      else out[k] *= v;
    }
  }
  cache.set(id, out);
  return out;
}

/** A loadout with the vehicle's own weapon perks applied (seeker, launch rate, radar lead, scatter). */
export function perkLoadout(id: string, l: Loadout): Loadout {
  const e = perkEffects(id);
  const out: Loadout = { ...l };
  if (l.missile) {
    out.missile = {
      ...l.missile,
      reload: l.missile.reload * e.launchInterval,
      lockTime: l.missile.lockTime * e.lockTime,
      lockRange: l.missile.lockRange * e.lockRange,
      ...(l.missile.drone ? { drone: { ...l.missile.drone, reach: l.missile.drone.reach * e.lockRange } } : {}),
    };
  }
  if (l.gun?.lead) out.gun = { ...l.gun, lead: l.gun.lead * e.gunLead };
  if (l.artillery) {
    const a = l.artillery;
    out.artillery = {
      ...a,
      rocket: { ...a.rocket, reload: a.rocket.reload * e.launchInterval, spread: a.rocket.spread * e.artySpread },
      heavy: { ...a.heavy, reload: a.heavy.reload * e.launchInterval, spread: a.heavy.spread * e.artySpread },
    };
  }
  return out;
}
