# Combined-arms expansion plan

| # | Phase | Status |
|---|---|---|
| 0 | Flares lower the odds instead of always decoying | **Done** (`FLARES` in `data/weapons.ts`, `Combat.tryDecoy` / `seekPrey`) |
| 1 | Title menu: Singleplayer / Multiplayer / Settings | **Done** (`ui/title.ts`, match rooms `MODE-SEED`) |
| 2 | Destruction: craters, dents, debris, lingering smoke, fire, building holes and collapse | **Done** (`world/craters.ts`, `render/deformTiles.ts`, `game/buildings.ts`, `render/buildingView.ts`) |
| 3 | Vehicle abstraction (`Body` interface shared by Helicopter, Jet, GroundVehicle) | **Done** (`sim/body.ts`, `sim/rigid.ts`) |
| 4 | Ground vehicles: MBT, IFV, SPAAG truck, SAM truck, turreted humvee; later the HIMARS, LAV-25 (swims), repair truck and drone truck | **Done** (`sim/ground.ts`, `game/workshop.ts`, `game/drone.ts`) |
| 5 | Jets: F-16, F-22, F-35, later the A-10 (fly-by-wire fixed-wing model) | **Done** (`sim/jet.ts`) |
| 6 | Bounded arena map + two teams, half-map spawns, neutral resupply zones, no compounds | **Done** (`world/arena.ts`) |
| 7 | Game modes: Team Deathmatch, King of the Hill, Capture the Flag, Domination | **Done** (`game/match.ts`) |
| 8 | Infantry, stage 1: AI squads and troop transport | **Done**: squads walk, shoot, get shot, ride in helicopters and the Bradley, go down ropes, take and hold compounds, need rescuing, and hold zones in matches ([INFANTRY.md](INFANTRY.md)) |
| 9 | Infantry, stage 2: play as a soldier | **Done**: rifle, anti-tank launcher and anti-air missile, getting in and out, riding with team mates, ropes, starts near held zones ([INFANTRY.md](INFANTRY.md)) |
| 10 | Infantry, stage 3: interiors, classes, more guns | **Done**: buildings and houses to walk into, five kinds of soldier, five more guns, grenades and smoke, healing and repairs ([INFANTRY.md](INFANTRY.md)) |

Verified in the browser: tank, IFV and jets driven and flown; a tank's shell killed an
IFV in a second tab over a local relay and the team score synced; an F-22 took off from
its team runway. 191 unit tests pass.

The relay must be redeployed (`npm run deploy` in `relay/`) whenever `src/net/protocol.ts`
changes, because it shares that file.

## Constraints found in the code

- `Simulation.heli` is a `Helicopter`. The game layer mostly reads `pos, vel, q, omega, att, tel,
  health, destroyed, engine, takeHit, repair, refuel`; heli-only fields (`rotorN, autohover, cmd`)
  appear in `game.ts` animation/effects and the HUD. Plan: a `Body` interface, `Simulation.body`,
  keep `sim.heli` for the physics tests.
- Bindings map over: W/S drive or pitch, A/D steer or roll, Q/E rudder or turret, Space/Shift
  throttle (jets) or brake (ground). New actions: gear, flaps, ammo type, sight zoom.
- `World` is rebuilt from the seed inside workers, so the arena needs a map option passed to
  `World` and `WorkerPool`.
- Bullets hit only terrain and compound parts today, not buildings: add a segment test against
  the oriented boxes in `game/colliders.ts`.
- The relay is a dumb fan-out with shooter-decided hits. Match state (score, captures, flags) is
  run by the room host (lowest id, as weather already is) and broadcast.

## Decisions

- Craters: a crater/dent list drives physics height; the GPU gets a displacement texture in two
  clip levels (fine near the camera, coarse wide) for vertex displacement and per-pixel normals,
  so bullet dents still show on coarse terrain LODs.
- Buildings: impact decals accumulate; enough damage collapses the building into rubble with dust,
  and its collider drops to rubble height. Explosions leave fires and slowly fading smoke.
- "Missile truck" = radar SAM launcher; "anti-air truck" = radar-laid twin autocannon.
- Armour: rounds carry penetration; vehicles have front/side/rear armour applied by hit facing.
- Arena: ~8 x 8 km air boundary, ground fighting in the central ~4 x 3 km; a river with bridges
  between the halves, central city with a rubble district, suburbs, fields, forest; team bases
  (ground spawn, helipads, airfield) at opposite ends; terrain rises outside; leaving the area
  starts a countdown.
- Singleplayer keeps the infinite world and AI compounds with every vehicle available (jets start
  airborne there). Others can be let in, with PvP on or off (`COOP-SEED` and `PVP-SEED` rooms).
