import type { Missile } from './combat';
import type { Game } from './game';
import { droneStick, type DroneLoss } from './drone';

/** The picture stays, breaking up, this long after the drone is gone, s. */
const AFTER = 0.9;
/** The truck must be slower than this to launch, m/s. */
const STILL = 1;

/** What the drone's display shows. */
export interface DronePicture {
  /** Height over the ground, speed, distance from the truck, heading. */
  height: number;
  speed: number;
  range: number;
  heading: number;
  battery: number;
  /** Battery when full, s. */
  charge: number;
  signal: number;
  /** Tilt of the horizon in its picture, radians. */
  roll: number;
  pitch: number;
  /** The way back to the truck, from straight ahead (radians, right positive). */
  home: number;
  /** 0 while it flies; 0 to 1 as the picture goes once it has ended. */
  ending: number;
}

/**
 * Flying the drone truck's drones: launch from a standing truck, hand the keys and the mouse to
 * the drone while the truck stays braked, look through its camera, and come back to the truck
 * when it ends.
 */
export class DronePilot {
  /** What the display shows, or null when there is no drone. */
  picture: DronePicture | null = null;
  /** Something to tell the player. */
  say: ((text: string, tone: 'info' | 'warn') => void) | null = null;
  private flown: Missile | null = null;
  private after = 0;
  private roll = 0;
  private held = { fire: false, drop: false };
  /** Where the truck's view pointed. */
  private view = { yaw: 0, pitch: 0 };

  constructor(private g: Game) {}

  /** The player is at the drone's controls, or watching its picture go. */
  get on(): boolean {
    return !!this.picture;
  }

  private get carries(): boolean {
    return this.g.combat.loadout.missile?.guidance === 'drone' && !this.g.foot.body;
  }

  /** Before the simulation steps: the keys fly the drone, not the truck. */
  before(): void {
    const g = this.g;
    if (this.picture && (!this.carries || g.sim.body.destroyed || (this.flown?.alive && !g.combat.missiles.includes(this.flown)))) this.finish();
    g.sim.hold = this.on;
    const m = this.flown, spec = m?.spec;
    if (!m?.alive || !spec) return;
    const A = g.sim.actions, ax = (a: Parameters<typeof A.isHeld>[0], b: Parameters<typeof A.isHeld>[0]) => (A.isHeld(a) ? 1 : 0) - (A.isHeld(b) ? 1 : 0);
    droneStick(spec, g.rig.aimYaw, g.rig.aimPitch, ax('pitchDown', 'pitchUp'), ax('rollRight', 'rollLeft'), ax('collectiveUp', 'collectiveDown'), g.combat.droneStick);
  }

  /** The buttons, each frame. True to launch one now. */
  trigger(fire: boolean, drop: boolean, live: boolean): boolean {
    const pull = live && fire && !this.held.fire, let_ = live && drop && !this.held.drop;
    this.held.fire = fire;
    this.held.drop = drop;
    const g = this.g, c = g.combat;
    if (this.on) {
      // Clear of the trays first, so a double press does not set it off over the truck.
      if (this.flown?.alive && this.flown.age > 1) {
        if (pull) c.setOffDrone();
        else if (let_) c.dropDrone();
      }
      return false;
    }
    if (!(pull || let_)) return false;
    if (c.missilesLeft > 0 && g.sim.body.tel.groundSpeed > STILL) {
      this.say?.('Stop the truck to launch', 'warn');
      return false;
    }
    return true;
  }

  /** After the frame's shooting: take up a drone that has just left, and see to one that has ended. */
  update(dt: number, live: boolean): void {
    const g = this.g, m = g.combat.drone, rig = g.rig;
    if (m && m !== this.flown) {
      this.flown = m;
      this.after = 0;
      this.roll = 0;
      this.view.yaw = rig.aimYaw;
      this.view.pitch = rig.aimPitch;
      rig.aimYaw = m.drone!.yaw;
      rig.aimPitch = 0;
    }
    if (!this.flown) return;
    if (!live) return;
    const f = this.flown, d = f.drone!, spec = f.spec!, h = g.sim.body.pos;
    // It leans into its turns: sideways speed still to be gained tips the picture.
    const S = g.combat.droneStick, side = (S.x - d.vx) * Math.cos(d.yaw) + (S.z - d.vz) * Math.sin(d.yaw);
    this.roll += (Math.max(-0.42, Math.min(0.42, f.alive && !d.lost ? side * 0.022 : this.roll)) - this.roll) * Math.min(1, dt * 7);
    if (d.lost && f.alive) this.roll += dt * 1.6;
    if (!f.alive) this.after += dt;
    if (this.after >= AFTER) {
      this.finish();
      return;
    }
    const at = Math.atan2(h.x - f.x, -(h.z - f.z)) - rig.aimYaw;
    this.picture = {
      height: Math.max(0, f.y - Math.max(0, g.env.ground(f.x, f.z))), speed: f.speed, range: d.range, heading: rig.aimYaw,
      battery: d.battery, charge: spec.life, signal: f.alive ? d.signal : 0, roll: this.roll, pitch: rig.aimPitch,
      home: Math.atan2(Math.sin(at), Math.cos(at)), ending: Math.min(1, this.after / AFTER),
    };
    // Its camera sits just ahead of the body; once it is gone the last view holds, backed off what it met.
    const back = f.alive ? 0.12 : -0.8;
    rig.drone = { x: f.x + Math.sin(rig.aimYaw) * back, y: f.y + 0.05 + (f.alive ? 0 : 0.5), z: f.z - Math.cos(rig.aimYaw) * back, roll: this.roll, shake: f.alive ? 0.0025 + 0.003 * (f.speed / spec.speed) : 0 };
  }

  /** Our drone's place, for the ears and the map, or null. */
  get at(): { x: number; y: number; z: number; heading: number } | null {
    const f = this.flown;
    return f && this.on ? { x: f.x, y: f.y, z: f.z, heading: this.g.rig.aimYaw } : null;
  }

  /** How fast its motors turn, 0 to 1: steady in the hover, straining as it is pushed. */
  get effort(): number {
    const f = this.flown, d = f?.drone, S = this.g.combat.droneStick;
    if (!f?.alive || !d || d.lost) return 0;
    return Math.min(1, 0.45 + 0.3 * (f.speed / f.spec!.speed) + 0.02 * Math.hypot(S.x - d.vx, S.y - d.vy, S.z - d.vz));
  }

  /** Back to the truck. */
  private finish(): void {
    const rig = this.g.rig;
    this.g.combat.dropDrone();
    this.flown = null;
    this.picture = null;
    this.g.sim.hold = false;
    if (rig.drone && !rig.foot) {
      rig.aimYaw = this.view.yaw;
      rig.aimPitch = this.view.pitch;
    }
    rig.drone = null;
    rig.snapTo();
  }
}

/** Why a drone was lost, in words. */
export const DRONE_LOST: Record<DroneLoss | 'shot', string> = {
  battery: 'Drone lost · battery empty', signal: 'Drone lost · out of radio range', truck: 'Drone lost · truck knocked out', dropped: 'Drone given up', shot: 'Drone shot down',
};
