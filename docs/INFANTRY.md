# Infantry

Status: **stage 1 (AI squads and troop transport) and [stage 2](#stage-2-play-as-a-soldier-done) (playing as a soldier)
are built.** Soldiers stand, walk, shoot, get shot, ride in helicopters and the
Bradley, go down ropes, take compounds, need rescuing, and hold zones in online matches.

## The goal

Give transport helicopters and the Bradley a real job. You land, soldiers climb in, you fly
them to a fight, and they take ground and hold it.

- Soldiers move and fight as **squads of six**. The player never controls one directly.
- Singleplayer gets garrisons, compound captures and rescues.
- Multiplayer gets squads that hold zones in Domination and King of the Hill.
- Playable soldiers are stage 2, below.

## How it plays

**Singleplayer**

1. A friendly squad waits at your home pad and at supply points.
2. Land within 30 m, stop, and press **I**. The squad boards.
3. Shoot up a compound's guns first. Live machine guns cut squads down.
4. Land nearby and press **I** again. The squad gets out and attacks.
5. Once the garrison is dead and the squad has stood inside the walls for 15 s, the compound is captured.
6. A captured compound stays down for as long as the squad holding it is alive. Today every compound comes back after two minutes.

A **rescue** also appears now and then: a stranded squad on open ground, marked with smoke.
Pick it up and take it to any supply point.

**Multiplayer (Domination and King of the Hill only)**

1. Each team has up to four squads: two by the helipads and two at the motor pool.
2. They wait there for a ride. The motor pool is about 2 km from the centre, too far to walk.
3. Set down near a zone, they walk in and hold it after you leave.
4. A squad that is wiped out comes back at base after 45 s.

Team Deathmatch and Capture the Flag do not change. Squad kills never add to the score.

## Who carries what

A soldier with kit weighs 100 kg, so a full squad is 600 kg. The last column is the lift left
with full fuel and the default payload setting, from `src/data/aircraft.ts`.

| Vehicle | Squads | Spare lift |
|---|---|---|
| Mule | 1 | 843 kg |
| Petrel | 1 | 1,162 kg |
| Nightjar | 1 | 2,445 kg |
| Atlas | 4 | 9,997 kg |
| Bradley (IFV), LAV-25 | 1 | weight ignored |
| Everything else | 0 | |

- Boarding adds real weight, so a loaded Mule will feel heavy.
- If the squad would put the helicopter over its maximum takeoff weight, boarding is refused and the HUD says why.
- The Petrel's Medevac kit perk also heals one lost soldier every 10 s in flight. This extends that perk, because each vehicle has exactly two.

## Starting numbers

These all go in `src/data/squads.ts` and will be tuned by playing.

| Setting | Value |
|---|---|
| Walk, run | 1.8, 4 m/s |
| Boarding or getting out | One soldier through the door every 0.42 s, after running over: 3 to 8 s. Vehicle stopped (under 1.2 m/s) |
| Down ropes | From a hover below 30 m, under 3 m/s; 6.5 m/s down, one soldier every 0.6 s |
| Taking a compound | 15 s alone in the yard |
| Rifle range, against squads and aircraft | 400 m |
| Rifle damage to aircraft | 0.004 per hit (a compound machine gun does 0.011); the marksman's 0.0075, but one shot at a time |
| Launcher, against ground vehicles and compounds | 200 m range, one shot every 12 s, unguided |
| Squad against squad | 0.055 kills per second per soldier within 150 m, falling to 0 at 400 m |
| Garrison soldiers against squads | 0.7 of that rate |
| Friendly squad attacks a compound | From within 600 m of its walls, at a 3 m/s jog |
| Squad against a compound's guns and buildings | From 110 m: 1.5 hit points a second per rifle (a fifth of that on the command post and barracks), 120 per rocket |
| Compound guns against squads | Within 220 m, in full up to 80 m: 0.012 soldiers per machine-gun round, 0.018 per anti-aircraft round, so about 0.04 a second from each gun |
| Target squad is holding still | Loses soldiers half as fast |
| Smallest squad that counts in a zone | 3 soldiers |
| Garrison | 1 squad per compound, 2 at large ones |

A squad below three soldiers does not count in a zone. Otherwise one hidden survivor could
block a point for the whole match.

## Design decisions

**The squad is the unit, not the soldier.** The simulation stores one position, heading, order
and a six-bit "who is alive" mask per squad. Each soldier's place is worked out from those, so
every player draws the same soldiers from very little data.

**One player's game runs the squads.** In a match this is the host that already runs scores
(`Multiplayer.hosting`). Everyone else keeps a full copy, so a new host can carry on.

**Each game simulates enemy squads shooting at its own vehicle.** Compounds already work this
way. It needs no network traffic, and nobody is hit late from someone else's screen.

**The shooter decides whether a soldier was hit**, as with vehicles today. The host then
removes the soldier.

**Squads find paths on a small grid.** A 4 m grid and an A* search cover the whole walk. The
grid comes in 256 m tiles, built in the world workers from the seed. Straight-line walking would get stuck in the city and at compound walls, which
have only one gate.

## Traps found in the code

| Trap | What we do |
|---|---|
| Buildings only load around the player: 4.5 km on low quality. A host flying at the map edge would have no buildings at the far zones, so squads would walk through walls. | Path-finding builds its own collision data with `buildStructureCell`, which needs only the seed. |
| `Multiplayer.takeHit` ignores hits from a teammate. If the host sent damage for enemy squads, its own team would be immune. | Squad fire at vehicles never goes over the network (see above). |
| The relay drops events it does not know. | Deploy the relay before the new game version. |
| A hidden browser tab stops running, and another player stands in as host. | Accept squad updates by the same rule as `match` events, including the stand-in check. |
| Compound walls and buildings are not in the shared collision set. | Path-finding adds them from the compound's own layout. |
| **I** is the only letter key still free. | Use it for boarding and getting out. Stage 2 will need context-sensitive keys. |

## Build order

Each step ends with something that runs and is tested. **Step 3 is the checkpoint.** If carrying
squads is not fun by then, stop before the multiplayer work.

### 1. Soldiers that stand and walk (done)

- `src/data/squads.ts`: the numbers above.
- `src/game/squads.ts`: `SquadSim`, with squads, orders, formation and movement. No drawing code, so it can be tested headless.
- `src/world/navTile.ts`: one 256 m tile of the grid, built in a worker. A city block takes 10 to 43 ms, too long for the main thread.
- `src/game/squadNav.ts`: the path search across tiles, limited to a small amount of work per frame.
- `src/render/squadView.ts`: one instanced mesh for all soldiers, with the walk animation in the shader. Drawn out to 900 m.
- `src/game/game.ts`: create both, and update them each frame.

Done when: a squad walks from open ground to the middle of the city and through a compound gate
without getting stuck, on 20 different seeds.

Result: both walks pass on all 20 seeds (`tests/game/squadNav.test.ts`, `tests/game/squadGate.test.ts`).
Eight squads take 0.11 ms a frame on average. All soldiers are one draw call, plus one for each
shadow pass. In singleplayer one squad waits by the home pad and another patrols round it.
Matches got theirs in step 5.

### 2. Shooting, both ways (done)

- `src/game/combat.ts`: rounds hit soldiers in `updateBullets`. The player's bombs, shells, missiles and rockets all go through `blast()`, so soldiers are added there once. Buildings give cover through `burstBlocked`.
- Squads fire rifles at aircraft and the launcher at ground vehicles, using the existing bullets.
- Squads fight each other using the kill rate above, with tracers for show.
- Your own fire never hurts friendly squads. Missiles cannot lock on to soldiers.

Done when: tests cover a direct hit, a blast, a blast blocked by a wall, friendly fire, and a
fight between two equal squads that lasts 30 to 90 s.

Result: `tests/game/squadFight.test.ts` covers all of these. Over 60 fights between equal squads
at 120 m, at least nine in ten last 30 to 90 s and either side can win. The planned 0.04 kills a
second made too many fights run past 90 s, so it is now 0.055.

- `src/game/squadFight.ts`: who each squad sees and shoots at, and who gets hit. `Combat` calls it through the small `Troops` interface.
- `src/game/garrisons.ts`: enemy squads at compounds, moved here from step 4 so that there is someone to fight. One patrols inside and out of the gate, and large compounds have a second outside. Losses last until the compound is rebuilt.
- A squad on the move stops to fight an enemy squad, forms a line facing it, and walks on afterwards. A squad told to run keeps running.
- Compound walls stop level fire at soldiers, but not fire from above.
- Ten squads fighting take 0.17 ms a frame on average (`tests/e2e/firefight.mjs`).

### 3. Pick up and drop off (done, checkpoint)

- `src/game/transport.ts`: the landing check, modelled on `Resupply`, plus boarding, seats and weight.
- `src/data/controls.ts`: a `troops` action on **I**.
- `src/data/aircraft.ts` and `src/data/vehicles.ts`: a `squads` seat count.
- `src/data/perks.ts`: the Medevac kit change.
- `src/ui/combatHud.ts`: a prompt ("Press I to board"), a squad count, and the reason for any refusal.
- Squads can only get out on open ground or a ground-level helipad, not on roofs or water. (Ropes came later, in step 4.)
- If the vehicle is destroyed, the squad aboard is lost.

Done when: you can fly a squad from the home pad, drop it, pick it up and bring it back, in the
Mule and Atlas, and drive one there and back in the Bradley.

Result: `tests/e2e/transport.mjs` does exactly that with the **I** key, and
`tests/game/transport.test.ts` covers the rules. The trips themselves are skipped over in the
browser test; a unit test lifts a full Mule off with its engine.

- Soldiers run to the side doors, or to the ramp of the Atlas and Bradley, and go round the hull, not through it. With something in between, the squad finds its own way round first.
- They get in one at a time and each adds 100 kg. Lift off early and the squad stays behind, whole.
- With room for more and a squad aboard, the Atlas has two choices on one landing: tap **I** for the one on the prompt, hold it for the other. It goes on as it began, so four taps load four squads.
- Squads getting out form up 9 to 22 m from the door, on open ground clear of other squads.
- Home is made up to two squads again when the player starts afresh or is over 1 km away, with at most six friendly squads out at once. Otherwise there would soon be nobody left to carry.
- The Bradley starts at a motor pool, so squads wait there too.

### 4. Singleplayer missions (done)

- Attacking is done: `src/game/assault.ts`. A squad put down within 600 m of a compound goes for the guns, then the buildings, until it falls, then for what is left of the garrison. If there is no way on foot it says so and stays. `tests/game/assault.test.ts` and `tests/e2e/assault.mjs` cover it.
- Garrisons at compounds are done (step 2), and so are the guns: machine guns and anti-aircraft guns shoot at a squad when it is nearer to them than the player, or when they cannot see the player. Missiles never do.
- Over 16 real compounds, one squad put down in the middle with no help wins 6, and two win 14.
- Capture and hold: `src/game/holds.ts`. `Combat.respawnDue` skips a compound while a squad is in its yard.
- Rescues: `src/game/rescue.ts`. One at a time, 3 to 6 km away, on level ground, with no tree or road within 45 m, and at least 1.2 km from any compound.
- Squads delivered to a supply point return to full strength, one soldier every 1.5 s.
- Ropes, asked for after the checkpoint: from a hover below 30 m, under 3 m/s, with nobody landing.

Done when: a full capture and a full rescue work from takeoff to finish.

Result: `tests/game/assault.test.ts` runs a capture from the first shot to the flag, and
`tests/game/rescue.test.ts` a rescue from the call to the supply point. `tests/e2e/rappel.mjs` does both in
the browser, with the flights between places skipped over and the compound blown up directly.

- Two ropes, one on each side or both off the ramp. With a wall under one side, everyone takes the other.
- One soldier starts every 0.6 s and slides at 6.5 m/s: a squad is down from 20 m in about 8 s.
- The ropes are let go if the helicopter drifts faster than 6 m/s or climbs over 40 m.
- A soldier shot on a rope falls from there.

### 5. Multiplayer (done)

- `src/game/squadMatch.ts`: which squad is where, for everyone in the match. The player running the match decides; everyone else follows its list and moves their own copies.
- `src/net/protocol.ts`: three events, each checked in `isEvent`.

  | Event | Sent by | Contents |
  |---|---|---|
  | `sq` | Host, once a second and at once on a change | 8 numbers per squad: id, team, state, x, z, heading, alive mask, carrier |
  | `sqb` | A pilot whose squad gets in, is aboard, gets out or is lost | Squad id, which of those, alive mask, x, z, heading |
  | `sqh` | The shooter | Squad id, mask of soldiers hit |

- `Match.hostUpdate` is unchanged: the host adds each squad of three or more to its list of players.
- The host checks each request against where that pilot is, how fast they are and who has the squad already. If two pilots ask, the first one gets it and the other is told.
- If a carrier leaves the match, the squad returns to base. If the carrier's tab is only hidden, it keeps the squad.
- Squads cannot be dropped in the enemy base.
- A new round resets every squad.
- Put down within 350 m of a zone, a squad walks into it by itself.
- Squad against squad is decided by the host alone. Shots by players are decided by the shooter, like all other hits.

Done when: two browser tabs on a local relay agree on squads, boarding, casualties and zone
ownership, including after the host closes its tab.

Result: `tests/e2e/matchsquads.mjs` does exactly that. `tests/game/squadMatch.test.ts` plays up to three
games against each other over a line with a delay. Eight squads cost the host under 1 KB/s.

### 6. Polish and documentation (done)

- Squads are on the minimap in their side's colour. Enemy ones show there, and are marked on screen, only within 600 m and in line of sight, and for 2 s after (`src/game/spotting.ts`).
- Boots on the cabin floor as each soldier gets in or out, and short messages in the chat (`src/data/squadLines.ts`), with a bubble over the squad if it is in view. They used to be spoken by the browser's own voice.

## Stage 2: play as a soldier (done)

- `src/sim/soldier.ts`: how someone on foot moves. `src/data/soldiers.ts` and `src/data/arms.ts`: the numbers.
- `src/game/hands.ts`: three weapons, each with its own magazine. `src/render/handsView.ts` draws them in your hands.
- `src/game/onFoot.ts`: the view, getting in and out, and the vehicle you left, which waits for you in singleplayer (and in a shared world, where the others see it).
- `src/ui/footHud.ts`: the crosshair opens as your aim does; the launcher's sight gives the range.
- Enemy squads and compound machine guns shoot at you. They see you from 340 m, or 190 m if you kneel, so there is a way in.
- In a match: rides with team mates, ropes from their helicopters, and starts beside zones your team holds.

  | Event | Sent by | Contents |
  |---|---|---|
  | `rd` | Whoever climbs in or out | The driver's id, in or out |

- An enemy on foot has a name over them only within 180 m and in plain view. Otherwise hiding would be useless.
- Rotors turn overhead and do no harm. A hull that comes at you faster than a crash does.

Result: `tests/e2e/soldier.mjs` plays alone and `tests/e2e/footmatch.mjs` with two players: they see each other, one shoots
the other, takes a zone, rides, goes down a rope, and goes down with the helicopter.

## Stage 3: interiors, classes and more guns (done)

- **Interiors.** `src/world/interiors.ts` works out the inside of a building from its size and seed: rooms, stairs, furniture, windows.
  Nothing is sent, because every game works out the same one.
- Only the buildings within 70 m of someone on foot are open, 16 at most (`src/game/interiors.ts`). The rest stay solid boxes, which is why it costs little.
- Some stay shut: those on a steep slope, very small ones, and ruins. Squads of soldiers do not go in.
- **Classes.** Five soldiers in `src/data/soldiers.ts`, each with its own guns, grenades and speed. Their weapons are in `src/data/arms.ts`.
- **Medic and engineer** (`src/game/aid.ts`). Whoever is hurt works out their own healing from who stands near. That also needs no message.
- **Grenades** (`src/game/grenades.ts`). The thrower's game decides what the blast hits. Everyone else's draws the same flight.

  | Event | Sent by | Contents |
  |---|---|---|
  | `gr` | Whoever throws | Where from, how fast, the fuse, and frag or smoke |

- A vehicle that has stopped on the ground shows **Enter: Get out**. Nothing on screen said so before.
- **Q** aims as well as the right mouse button, because most people play on a trackpad (`src/game/aimKey.ts`). Hold it, or tap it to keep the sights up.
- Smoke blocks the sight of squads, compound guns and missile locks. It lasts about 25 s.

Result: `soldier.mjs classes` fires every gun, `soldier.mjs inside` walks into a city building and a house and up the stairs,
and `footmatch.mjs` has a medic heal another player.

## Stage 4: looks, gunplay and chat (done)

- **Soldiers** (`src/render/soldierModel.ts`). Each class has its own kit, so you can tell them apart at a distance: the medic's aid
  bag with a white cross on green, the engineer's shovel and cutters, the marksman's hat and scarf, the gunner's big pack and belts.
  A squad has a rifleman, gunner, medic, marksman, engineer and a second rifleman (`roleIn`), each with their own gun.
- **Guns** (`src/data/arms.ts`). Damage falls off with range, the air slows rounds, legs take less, and each gun takes its own
  time to reach the shoulder. A held trigger climbs hardest at first, then drifts the same way every time.
- **Reloads** (`src/game/hands.ts`). Quicker with a round in the chamber. The shotgun loads shell by shell, and firing breaks it off.
- **Squad soldiers take wounds** from hand-held guns: half a player's health. The shooter's game keeps count and only tells others
  when one goes down. Anything mounted on a vehicle still kills with one hit.
- **How squads shoot** depends on the soldier (`FIRE.by`): long loose bursts from the gunner, single accurate rounds from the marksman.
- **Chat** (`src/ui/chat.ts`). `/` opens it, Return sends. It goes to everyone in the room.

  | Event | Sent by | Contents |
  |---|---|---|
  | `say` | Whoever types | One line, 120 characters at most, cleaned by `cleanChat` |

- The relay checks each line and lets a player send five at once, then one every 1.5 s. Mutes are kept by the reader's own game, until the page closes.
- There is no word filter.

## Checks

- **New tests:** `squads.test.ts`, `squadNav.test.ts`, `transport.test.ts` and `squadMatch.test.ts` in `tests/game/`, plus new cases in `tests/net/net.test.ts`.
- **All existing tests still pass.** `hostUpdate` keeps working without squads, so the match tests do not change.
- **Speed:** 60 fps on medium and low. Squads add at most 0.5 ms of main-thread time per frame. Draw calls: one for each class and each kind of gun in view (13 at most), and as many again for shadows.
- **Network:** squads add under 2 KB/s from the host.
- **By eye:** screenshots of a squad on the ground, boarding, in a compound and in the city, by day and at night.

## Release

1. Deploy the relay (`npm run deploy` in `relay/`). Older game versions ignore the new events. An older relay drops the ones it does not know, so chat (`say`) needs the new relay.
2. Then release the game.

Both steps need the owner's go-ahead at the time.

## Left out on purpose

- Drones. War Thunder's testers named them as a major balance problem.
- Parachutes and door gunners. (Fast-roping was on this list until step 4.)
- Gun customisation, money and unlocks.
- Squads that call for their own rides, or drive vehicles.
