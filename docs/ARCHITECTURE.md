# Architecture

## Layers

```
src/data/     Plain data. Aircraft specs, physics tuning, world-gen parameters,
              default key bindings, graphics presets. No logic.
src/sim/      Flight physics. Pure TypeScript, no DOM, no Three.js. Fixed 120 Hz.
src/world/    World generation. Pure functions of (seed, x, z). Runs unchanged on
              the main thread (physics queries, minimap), in Web Workers (meshing)
              and in Node (tests).
src/render/   Three.js: terrain streaming, props, water, sky, aircraft models, cameras.
src/ui/       DOM/canvas overlay: spawn menu, HUD, minimap, controls guide (words in src/data/guide.ts).
src/audio/    Web Audio synthesis.
src/net/      Multiplayer: wire format, relay client, pose smoothing. No DOM
              or Three.js; shared with the relay.
src/game/     Orchestration: main loop, input, settings, spawn/respawn, multiplayer.
relay/        Cloudflare Worker + Durable Object, one per room (world seed).
```

Dependencies only point downward in that list (`game → render/ui/audio/net → world/sim → data`).
`sim` talks to the world through one small interface (`Environment`): surface height
and normal, wind, air density, obstacle collision. Tests plug in a flat environment.

## Flight model (`src/sim`)

A 6-DOF rigid body integrated with semi-implicit Euler at a fixed 120 Hz.
The governing rule: **no key applies a force**. Keys move the collective lever and
command attitude rates. Every translational force is rotor thrust along the rotor
axis, gravity, drag or contact.

| Subsystem | Model |
|---|---|
| Thrust | Blade-element thrust from blade pitch, rotor speed and inflow. Collective drives blade pitch through a servo lag; induced velocity is a lagged state (dynamic inflow). |
| Induced flow | Momentum theory (Glauert) in climb and forward flight, empirical curve in axial descent, windmill-brake branch beyond. Translational lift, vertical damping and autorotation all fall out of this rather than being scripted. |
| Ground effect | Cheeseman–Bennett reduction of induced velocity by rotor height, fading with forward speed. |
| Vortex ring state | Thrust loss and buffet when descending at 0.35–1.7× hover induced velocity with low airspeed. |
| Retreating-blade stall | Thrust loss, roll-left and pitch-up above a limit in advance ratio and blade loading. |
| Engine and rotor | Rotor speed is a state: `I·dΩ/dt = Q_engine − Q_rotor`. A governor with a collective anticipator and turbine lag holds 100 %. Start runs a 15 s reference ramp at idle torque only, so full power is unavailable until RPM is in the green. Overpitching droops RPM. With the engine out the airflow drives the rotor (autorotation). |
| Anti-torque | The fuselage feels engine shaft torque. Tail-rotor thrust comes from pedal = interlink(collective) + trim + key, and scales with rotor RPM² and airspeed. Raising collective leaves a residual that yaws the nose. |
| Attitude | Cyclic gives a control moment against rotor damping, which makes pitch/roll/yaw rate-command axes: hold a key for a steady rate, release and the attitude stays. Nothing returns the aircraft to level. A vertical fin adds weathervaning in yaw at speed. |
| Drag and wind | Body-axis drag areas on air-relative velocity. Wind and gusts come from the environment. |
| Mass | Empty + crew + payload + fuel. Fuel burn follows engine power and lightens the aircraft. |
| Contact | Spring-damper gear points (skids or wheels) with stick/slip friction, stiff hull points, rotor-tip strike points, water. Impact speed drives damage. |

Derived quantities (blade pitch range, drag area that yields the listed top speed,
inertia, pedal interlink, gear stiffness) are computed from the data file in
`sim/derive.ts`, so the numbers in `data/aircraft.ts` are the ones a pilot would
recognise: mass, rotor diameter, power, top speed, rates.

### Autohover (`sim/autohover.ts`)

A cascaded controller that only writes to the same channels the pilot has:
attitude-rate commands, the collective lever and pedal trim.

- Horizontal: velocity/position error → desired acceleration → desired thrust
  direction (a lean against the motion) → attitude-rate commands.
- Vertical: altitude/vertical-speed error → required thrust → collective, using the
  inverse of the rotor model plus an integrator.
- Yaw: heading error → yaw-rate command; pedal trim follows the torque it measures.

Each axis is handed back to the pilot while its key is held and recaptured on release.
The controller may use more cyclic authority than the keyboard does, which is how it
reaches a stable hover in 1–2 s. It is unavailable unless the engine is running with
RPM in the green. Switching it off changes nothing: lever and trim stay where they are.

### The Osprey (`sim/transformer.ts`)

One vehicle with three bodies: `Helicopter`, `Jet` and `GroundVehicle`, one of them active.
`Transformer` holds them, takes the request for a shape, and hands position, velocity, fuel and
health from one body to the next at the moment the parts could carry it (rotors up to speed,
wheels out and on the ground). While a jet is slow its nozzles hold it up (`Jet.vtol`).
`OspreyJoints` works out every joint (tilt, spread, sweep, wheels, guns) as springs heading
for the asked shape, so a change can be turned round at any point. The renderer poses the
model from the same joints (`render/ospreyModel.ts`), and other players' games run their own
from the shape in the pose flags.

`Simulation.body` is the active body and `Simulation.shape` the transformer (null for every other
vehicle). `specFor(id, kind)` gives the spec for the shape in use: `VEHICLES.osprey` is the
helicopter one.

### Testing

`Simulation` wraps the helicopter with the key-binding map and a fixed-step clock.
Tests feed it scripted key events (`press KeyJ at t=0`, `release Space at t=21.5`)
and assert on the resulting state. Nothing in the tests reaches into the controller.

## World (`src/world`)

One seed drives everything. All generation is a deterministic function of position:

- **Terrain**: layered noise (continents, hills, ridged mountains), with rivers and
  lakes carved to a single global water level. Settlement sites and road corridors
  flatten the terrain around them.
- **Regions**: the plane is divided into coarse cells. Each cell deterministically
  yields settlement sites (hamlet → city) and the roads that link neighbouring sites.
  Regions are computed lazily and cached, so there is no edge.
- **Chunks**: workers build terrain meshes for a quadtree of LOD nodes and instance
  lists for props (buildings, trees, lights, pylons). Results transfer as typed arrays.
- **Floating origin**: physics keeps double-precision world coordinates. The renderer
  subtracts an origin that re-centres on the aircraft, so GPU floats stay small.

## Rendering, UI, audio

- Terrain quadtree with skirts, distance fog matched to the sky. Vertices carry a cover code;
  the shader turns it into turf, soil, rock and snow per pixel. Far ground skips the finest
  layers. Only squares that hold a crater patch use the shader variant that can `discard`.
- Dug ground is drawn as finer 32 m patches (`deformTiles.ts`). `CraterField.blast` starts
  from the floor of the hole already there, so repeated hits dig deeper and wider.
- Trees (`foliage*.ts`, `treeLod.ts`) have three levels of detail with a dithered change
  between them; grass and shrubs (`groundCover.ts`) follow the camera.
- Building damage: `game/buildings.ts` decides (holes, `sheared` top floors, `collapsed`),
  `buildingView.ts` and `wallHoles.ts` draw it. All of it is shared online (see Multiplayer).
- Wrecks (`wreck.ts`): the model is cut into parts at the moment it is destroyed. Each part has
  a strength in m/s; an impact above it tears the part off to run its own simple physics.
- `dynamicResolution.ts` lowers the internal resolution when frames run long.
- **Never change how many lights are visible during play.** Three.js builds the light count into
  every shader, so one light hidden or shown rebuilds them all and freezes the game for seconds.
  Set `intensity` to 0 instead. `npm run e2e` checks this across a break-up.
- Instanced props in cell layers with their own view radii and distance fade.
- Water plane with analytic waves, fresnel sky reflection and sun glint.
- Procedural aircraft built from primitives per spec.
- HUD and menus as a DOM/canvas overlay; minimap samples the world functions directly. The
  flight instruments (`ui/flightDisplay.ts`) are drawn without boxes, as head-up symbology.
- Audio graph per aircraft: blade-pass thump, turbine whine, wind, warnings. One-shot sounds
  (`audio/synth.ts`) are baked once in `audio/synthWorker.ts` and played from buffers.
- Ground vehicles: `data/motorSounds.ts` describes each engine, `audio/drivetrain.ts` works out its
  revs and gear for the ear, and three loops at rising engine speeds are blended to match. Build
  loops from soft swells, never struck knocks: a beat of sharp knocks is heard as ticking.
- One event, one sound: `audio/blasts.ts` keeps the biggest of several blasts in one place, and
  `FlightAudio.impact` treats a contact reported on every physics step as a single knock.

### The nuclear bomb

- `data/nuke.ts` holds it all as plain functions of distance and time: how far the shock has got, what is left
  standing, the crater, the fall. Physics, shaders, sound and every player's game use the same ones, so only the
  drop, the burst and the end of a bomb are ever sent (`bld` events whose id starts with `N:`, which the relay passes on).
- `game/nuke.ts` (`NukeWar`) runs the falling bomb and the bursts, and flattens colliders cell by cell as the shock
  crosses them. The game that dropped a bomb decides when it bursts or fails; if it leaves, the others burst it.
- Nothing is destroyed object by object. `render/nukeWarp.ts` gives every scenery material the last three ground
  zeros and how far each shock has got, and the vertex shader bends it to fit, so scenery that streams in later is
  already ruined.
- `render/mushroom.ts` ray-marches the fireball and cloud at part resolution. `render/nukeView.ts` does the rest: the
  bomb and its parachutes, dust wall, flash, and the fireball's light, which borrows the sun (see the rule on lights above).
- `ui/nukeHud.ts` is the warning card and its marks.

## Verification

- `npm test`: Vitest physics and world tests (headless, scripted inputs).
- `node tests/e2e/sound.mjs`: records every ground vehicle's drive to a WAV and fails if one ticks.
- `npm run e2e`: Playwright loads the built game, checks console errors and frame
  rate, drives a flight, and saves screenshots.
- `tests/e2e/bench.mjs`: GPU frame cost of fixed scenes, for before and after comparisons.
- The browser tests start through `tests/e2e/launch.mjs`, which falls back to an installed
  Chrome when Playwright's own browser is missing.

## Soldiers (`src/game/squads.ts`)

- The squad is the unit. `SquadSim` keeps a position, heading, order and who is alive; the
  soldiers walk in file along the trail the squad has left, and stand in a ring facing out.
- `SquadNav` finds paths with A* on a 4 m grid, at most 260 steps a frame. The grid comes in
  256 m tiles (`src/world/navTile.ts`) built in the world workers from the seed alone, so it is
  the same for everyone and does not depend on what is loaded around the player.
- `SquadFight` picks targets, fires, and decides who is hit. Squads wear each other down at a set
  rate and their rounds at each other are only for show. Rounds at the player are real bullets.
  `Combat` knows soldiers only through its `Troops` interface, and `blast()` reaches them once for
  every kind of explosion.
- `Garrisons` puts enemy squads at compounds near the player, in the open world only (alone or shared).
- `Assault` (`src/game/assault.ts`) sends friendly squads near a compound from one target to the next,
  in the open world only. It only gives orders to this player's own squads, when they have nothing else to do. The shooting is
  `SquadFight`'s: rifles wear a part down at a set rate, a rocket does its harm where it lands.
- A compound's guns pick the nearer of the player and a squad they can see (`Combat.gunSquad`). Their
  rounds at squads are for show; each one adds a little harm through `Troops.rake`.
- `Transport` (`src/game/transport.ts`) decides who may get in or out, where, and what they weigh
  (`Body.cargo`). It hands `SquadSim` a `Cabin`, which knows the doors, and the soldiers do the rest.
  A squad aboard is taken out of `SquadSim` and put back when it gets out. While a squad is half in,
  its `inside` mask hides those soldiers: use `present(q)`, not `q.alive`, for who can be seen or hit.
- Ropes are part of `Transport` too: it moves the `Rope`s with the helicopter and `RopeView` draws them.
  `SquadSim.descend` slides the soldiers down. Those on a rope are in the squad's `roped` mask: they can be
  seen and shot, but the formation leaves them alone. `cutLoose` splits off whoever is still in the cabin.
- `Holds` (`src/game/holds.ts`) sets `taking` and `held` on a fallen compound, and `Combat` rebuilds neither.
- `Rescues` (`src/game/rescue.ts`) runs one stranded squad at a time and brings squads at supply points
  back to strength. `stranded` squads get no orders from `Assault`.
- `SquadMatch` (`src/game/squadMatch.ts`) shares eight squads in Domination and King of the Hill. The player
  running the match keeps the list (`sq`); the others ask (`sqb`) and report hits (`sqh`). Each game moves its
  own copies by the same rules, so only orders and losses travel. A pilot's own squad answers at once; if the
  list still disagrees after 2 s, the list wins. `cabin.ts` gives other players' vehicles doors and ropes.
- `Spotting` (`src/game/spotting.ts`) keeps the enemy squads the player can see, for the markers and the map.
- `SquadView` draws all soldiers, standing and fallen, as instanced meshes posed in the vertex shader: one for each class's
  body and one for each gun with the arms that hold it, so any class can hold any gun. The shapes come from `soldierModel.ts`.

## The player on foot (`src/sim/soldier.ts`, `src/game/onFoot.ts`)

- `Soldier` is a `Body` like any vehicle: walking, sprinting, jumping, kneeling, swimming and ropes.
  `pos` is the middle of the body, 0.9 m over the feet. `carried` puts it in someone else's vehicle.
- `OnFoot` is everything round it: the view, getting in and out, and the empty vehicle left behind.
  `lift`, `board` and `leave` are filled in by `Multiplayer` for rides with other players.
- `Hands` (`src/game/hands.ts`) keeps magazines, reloading, recoil and spread for the weapons in `src/data/arms.ts`.
  `Combat` fires them: the rocket is a shell, and the missile uses the same lock as an aircraft's.
- Your own arms are drawn by `HandsView`. Every other soldier, players too, is a `Figure` in
  `SquadView.people`, drawn with the squads.
- Over the network a soldier is a pose like any vehicle's. The one spare number holds the weapon, where
  they look up or down, kneeling and roped (`packMan`). Someone riding along is sent as if in the menu,
  so there is only the vehicle to see and hit, and the driver hears of it with `rd`.
- A long line cannot be tested against the colliders in one go, so aim on foot goes in 150 m stretches.
- `Interiors` (`src/game/interiors.ts`) swaps the solid box of a building near someone on foot for the walls, floors
  and stairs that `interior()` makes (`src/world/interiors.ts`), and swaps it back when everyone has gone. The same
  numbers place the doors and windows in the building shaders. `InteriorView` draws one mesh for each open building.
- Only someone on foot may walk in: `ColliderSet.walkIn` is off for vehicles, which still meet the solid box.
- `Grenades` (`src/game/grenades.ts`) moves grenades in small fixed steps and answers whether smoke hides one point from
  another. `Combat.sight` and `lineOfSight` ask it, so everything that looks for a target is blinded alike.
- `Aid` (`src/game/aid.ts`): medics and engineers. The one who is hurt does the sum.

## Vehicles with a job of their own

- `GroundVehicle` meets the water: it wades, drowns in the deep, or swims if its data has `swim`.
- `Workshop` (`src/game/workshop.ts`) is the repair truck's reach. Whoever is being mended does the sum, as with `Aid`.
- A drone is a `Missile` with `drone` set, moved by `flyDrone` (`src/game/drone.ts`) from `Combat.droneStick`.
  `DronePilot` (`src/game/dronePilot.ts`) owns the rest: the buttons, `Simulation.hold` (the truck stays braked),
  `CameraRig.drone` (the view) and what `DroneOverlay` shows. Other players get it with the other missiles (`msl`);
  they know it for a drone by the vehicle that sent it. A round that strikes it there sends an ordinary `boom`,
  and the owner's game takes the drone down if that went off beside it.

## Multiplayer (`src/net`, `relay/`)

- A room is a world seed and what is played on it (`src/data/modes.ts`): `TDM-…` and the like are matches,
  `COOP-…` and `PVP-…` singleplayer worlds that others may join. Every pilot flies their own aircraft with the full flight model
  and runs their own compounds, which shoot only at them. Only poses and wrecks are shared.
- Each pilot sends a pose (position, rotation, velocity, rotor speed, flags) 12 times a
  second in 34 bytes. Others draw it 180 ms in the past, on a cubic through the two
  updates either side using their velocities, so motion stays smooth through jitter. A player
  who is sent less often is drawn further back (`PoseBuffer.delay`, up to about 350 ms), and
  the delay drifts slowly so the change is not seen. A jump of more than 250 m (a respawn)
  snaps instead of sweeping.
- The relay passes nothing on at once. 20 times a second each player gets one message of poses
  and one of events, each marked with how long it was held. Players within 3 km of each other
  get every pose, those out to 6 km 4 a second, and the rest (and anyone in the menu) 2 a
  second. Going down, changing vehicle or side, and leaving the menu never wait. A `hit` goes
  only to its target, and plain gunfire only to players it passes within 3 km of. A room holds
  32; the relay has been measured to 64 with no more delay.
- The hello and the welcome carry a protocol version. The relay still speaks the first one
  (JSON, a message for each thing) to an old game, and the game speaks it to an old relay, so
  either can be deployed first. `VEHICLE_CODES` may only be added to at the end.
- `Fleet` (`src/render/remoteView.ts`) draws everyone else. Each vehicle type is built once,
  ahead of need, with its parts merged where nothing between them moves; players share the
  geometry. Only the largest on screen (8, 12 or 20 by quality) are full models. The rest are
  one draw call of coarse meshes, one of rotor discs and one of lights.
  One shot down is cut into a `Wreck` from the type's untouched model if it is at least 8 px
  long on screen, one a frame; further off it only turns black.
- A start is picked clear of everyone else (`Match.clearStart`): another slot, or a step higher.
  There are only three helipads to a base.
- Wrecks travel as events (`part`, `cmp`). The relay keeps the set in Durable Object storage
  so late joiners start with them (with each fallen compound's age, so it rebuilds on the same
  schedule everywhere), forgets a compound once it has rebuilt, and forgets everything when
  the room empties. A part wrecked by
  someone else blows up locally but sets off no secondary blasts: the wrecking pilot's world
  sends its own chain. Wrecks for compounds not yet loaded wait and apply silently on load.
- Damage to buildings travels as `bld` events carrying `DamageRecord`s (10 a second at most):
  how much one player has done to one building in all, in tenths, and the holes that go with it.
  A building's strength is what it began with less everyone's totals, so every game comes to the
  same answer in any order, and a record that arrives twice changes nothing. Holes blown close
  together join into one, which depends on their order, so `wallHoles.ts` works them out in the
  order of the strikes' numbers (each one higher than any its player had seen), not of arrival.
  Only the game whose player did the damage works it out; a `remote` explosion digs the ground but
  leaves buildings to the record. The player running the match sends the lot, marked `q`, to anyone who joins,
  and again 8 s later; it is then simply there, with no dust or noise. Records for buildings not
  yet loaded wait for them. The relay passes a `bld` on whatever else is in it, so relays from
  before this work too. Craters from before a player joined are not sent.
- Explosions, missile launches and flares from others are injected into the local combat
  event stream marked `remote`, so effects and sounds play and nothing is sent back.
- Every round a pilot fires goes out in `shot` batches (10 a second). Others queue each round
  until its shooter, drawn a moment behind, is seen firing it, then fly it as a `remote` bullet:
  tracer, muzzle flash, impact sparks and near-miss cracks, but no damage (the shooter's game
  scores hits). Missiles in flight go out as `msl` tracks (10 a second, and an empty list when
  the last ends); others fly them on between reports and ease onto each one. A missile tracked
  at you counts as incoming, with the same marker and warning as a SAM.
- Pose flags carry damage (smoking, burning, wrecked), so others draw your smoke and fire and
  see you blow up. Three more say which shape an Osprey is heading for and whether it is on its
  wheels. The relay passes them on unread, so it needs no update for them.
- The clock and weather are the room's: the pilot there longest (lowest id) sends a `wx`
  snapshot every 2.5 s and at once to a newcomer; the others follow it and never draw their
  own next preset. A change made from the menu is sent marked `set` and everyone takes it.
  Online, pausing does not stop the clock, and a hidden tab catches up when it returns.
- Chat is the event `say`. Both ends run the text through `cleanChat`, it only reaches the page as `textContent`, and the relay
  gives each player a small allowance (`ChatAllowance`) apart from the limit on other events. `Chat` (`src/ui/chat.ts`) also
  shows what squads say (`src/data/squadLines.ts`). `KeyboardInput.first` lets it open on the key press itself, before the game sees it.
- **Shared worlds** (`game.open`, no `match`). `Game.friend(team)` is the one place that says who is on
  whose side: the same team in a match, everyone in a `COOP` world, nobody in a `PVP` one.
  - No host. The world is loaded only round each player, so no game could run all of it. Each squad
    is looked after by one player's game (`SquadShare`): it runs what singleplayer runs and sends its own list
    every second and on a change; the others keep a copy that follows (`Squad.remote`) while within 1.5 km.
  - Picking a squad up takes it over. Each change of hands counts up a version; the higher one wins,
    and between two at once the lower player id. A squad not heard of for 4 s is taken on by whoever is near.
  - Hits on another player's squad, and a medic's help, go to its owner as `sqh`.
  - A compound's garrison is put out by the lowest id near it. Holds are sent with the parked vehicles, once a second
    (`packPlaces`), and a compound does not rebuild while any player is near it.
  - It all travels in `sq`, `sqh` and `match` events with their own layouts, which the relay passes on
    unread, so it needed no relay update.
  - Felled trees are neither loaded nor saved, so that everyone has the same forest.
- The relay runs no game rules: it checks and stamps each message, reads positions only to
  decide who needs what, rate-limits per socket and caps stored wrecks. It uses the WebSocket hibernation
  API, so an idle room costs nothing.
