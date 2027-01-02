# Combined Arms

A browser combined-arms game: helicopters, jets and ground vehicles in a seeded world.
Singleplayer is an endless open world with enemy outposts, alone or with others let in;
multiplayer is a bounded battlefield for two teams with four game modes. Fight on foot as one of five kinds of soldier, or in one of twenty-three vehicles (seven helicopters,
the F-16, F-22, F-35 and A-10, the B-52 and AC-130, a main battle tank, an IFV, a carrier that swims,
an anti-aircraft gun truck, a SAM truck, a rocket launcher, a drone truck, a repair truck, a turreted humvee, and an Osprey for admins that
turns from helicopter to jet to ground vehicle), each on its own 6-DOF model at a fixed 120 Hz. Everything
you see and hear is generated: there are no downloaded models, textures or audio files.

Weapons change the world. Blasts dig craters with rims, and hitting the same hole again
digs on from its floor, down to a deep pit. Buildings lose chunks of wall you can see
into, then their top floors, then come down as rubble. A destroyed vehicle comes apart:
rotor blades, wings, tail, wheels or turret fly off, tumble and burn where they land.

Built with Three.js, TypeScript and Vite.

## Running it

```bash
npm install
```

```bash
npm run dev
```

Then open the URL Vite prints (usually http://localhost:5173). The title screen offers
**Singleplayer** (the open world, where you can let others join) and **Multiplayer** (create or
join a match, or join someone's world: pick a game mode, share the code). Pick a vehicle in the Hangar and press **Fly** or **Deploy**.

Other scripts:

| Command | What it does |
|---|---|
| `npm run build` | Typecheck and build to `dist/` |
| `npm run preview` | Serve the production build |
| `npm test` | Physics and world tests (Vitest, headless) |
| `node tests/e2e/groundGraphics.mjs` | Drive the Humvee and Abrams, cycle through crew and sight views, and capture weather and lighting on all three presets |
| `node tests/e2e/vehicles.mjs lav` | Drive the LAV and Abrams into the same water and check the result |
| `npm run e2e` | Load the game in headless Chromium, fly it, check frame rate and errors, save screenshots to `tests/e2e/out/` |

URL parameters: `?seed=K7M2-QX9` (any text works), `quality=low|medium|high`,
`aircraft=scout|utility|medium|heavy|attack|rescue`, `weather=clear|fair|gale|mist|overcast|showers|rain|storm|fog|snow`,
`hour=0–24`, `autostart=1` (skip the menu), `mp=TDM-37M2-QX9` (join that match: mode
`TDM`, `KOTH`, `CTF` or `DOM`, then the map seed). `aircraft=` also takes `f16`, `f22`,
`f35`, `a10`, `b52`, `ac130`, `mbt`, `ifv`, `lav`, `spaa`, `samtruck`, `rocket`, `drone`, `repair` and `humvee`. The `osprey` is not
taken here: its password is asked for in the Hangar on every load.

## Picture settings

Open **Settings → Picture and sound** to change graphics quality. On first run, devices
reporting four or fewer logical processors or at most 4 GB of memory start on Low, and
so do Windows machines drawing with the graphics built into their processor. Others
start on Medium. Saved choices and explicit quality links take precedence.

All three presets adapt resolution to frame time and limit the drawing buffer on
high-density displays. Press the backtick key in flight to see frame rate, render
scale, relief and draw calls. Except on Macs, Medium and High also shed their costliest
effects when a machine is still late at the smallest picture, up to three steps (the
`relief` figure), and try them again once there is room: first water reflections and leaf
shadows, then ambient occlusion and half the edge smoothing, last the cloud layer, mist and
sun shafts.

On Windows, Chrome draws everything on one graphics chip, on laptops usually the
slower built-in one. To use the other, turn on `chrome://flags/#force-high-performance-gpu`
and restart Chrome.

Medium and High use depth-masked sun shafts, two sun shadow
cascades, screen-space ambient occlusion, volumetric clouds, low mist, HDR bloom
and ACES filmic tone mapping. High increases shadow and reflection resolution and
samples the mist and sun shafts more finely.

On Medium and High, procedural normal, roughness and occlusion maps add grain to
the ground, roads, runways and motor pools. Rain darkens the surface and brings
out wheel tracks. Look across shallow water to see planar reflections of the
shore, or down through it to see moving caustics in daylight. Leaves use a thin
sheet approximation for subsurface scattering. Fresnel rim lighting picks out
leaf edges and the outline of armour.

Low keeps the basic terrain relief, contact shade under trees and buildings,
sky reflections and ACES tone mapping. It skips the shadow, cloud, planar
reflection and post-processing passes. Its smaller grass radius and simpler crowns
reduce geometry without moving the trees that provide cover.

Flying low bends grass and brush under the rotor and adds a rush of air to the
synthesized wind. Exhaust pipes share a trim sheet with baked cavity shading,
roughness and metalness. Beyond the physical forest, groups of trees use a
single instanced batch of camera-facing cutouts with baked canopy lighting.
Off-camera groves and those fully hidden behind terrain are skipped.

On Medium and High, **Motion blur** softens fast motion near the edges of the outside
flight view. The centre, cockpit, sights and HUD stay sharp. The switch takes effect
immediately and remembers your choice. Its initial value follows your device's
reduced-motion setting.

## Phones and tablets

On a phone or tablet the game shows its own controls: the left joystick flies, drives or walks, the right one climbs and
turns an aircraft, and a few round buttons shoot. Drag anywhere else to look and aim; the dots in the top corner hold the
rest. Helicopters start with Hover on, so letting go of the joystick stops them. Settings > Controls switches flying
between the joystick and tilting the device (an iPhone or iPad asks for its motion sensors then). Graphics start on Low,
drawn at up to twice the usual sharpness. Nothing changes on a computer; `?touch=1` shows the touch controls there.

Buttons, layout and the how-to-play text are in `src/data/touch.ts`, tilt in `src/game/tilt.ts`, and every style for small
screens in `src/ui/touch.css`, under `html.touch`.

## Jets

Fly-by-wire: the stick commands a pitch and roll rate inside the g and angle-of-attack
limits, and the jet holds its attitude hands off. Lift falls away past the stall; drag
rises through the transonic. In the F-22, **V** switches the
angle-of-attack limiter off and on, and raises the pitch rate and g ceiling by a gain that grows
with engine thrust and is largest at low speed (it fades, but never to nothing, as speed rises);
the HUD shows a red "FBW OFF" while they are off. Engaging autoland (X) or respawning turns them
back on. Slow, with FBW off, pitch authority is lost sooner and only engine thrust holds some of
it back. The F-22 also has extra drag with angle of attack (`cdAlpha` in its wing data).

There is no takeoff or landing assist on any jet: no flare, no tail-strike protection and no
limit on how fast the nose rotates on the runway. A held pull at rotate speed scrapes the tail
(it dents the jet, it does not wreck it), and a hands-off descent into the runway is not eased out.

All jets also align slowly with their flight path: with the stick still, the nose pitches and yaws
toward the velocity vector, a little, and less and less as angle of attack grows (nothing past
about 60% of the stall angle).

The A-10 is the slow one: no afterburner, about 750 km/h flat out, and it turns well inside a fighter.
Its 30 mm cannon goes through a tank's roof, so dive at 12° or more; along the ground the armour stops it.

| Key | Action |
|---|---|
| **Space** / **Shift** | Throttle up / down (afterburner past 95 %) |
| **W** / **S**, **A** / **D**, **Q** / **E** | Pitch, roll, rudder (also nosewheel steering) |
| **U** | Landing gear |
| **Z** | Airbrake (wheel brakes on the ground) |
| **B** | Parking brake |
| **Y** | Drop a bomb |
| **Enter** | Get out, once you have stopped on the ground |

In singleplayer jets start in the air; in multiplayer on their team's runway (release
the parking brake, full throttle, pull back at about 280 km/h).

## Ground vehicles

The mouse aims: the turret and gun follow the sight at their real traverse and
elevation rates, and a small circle shows where the gun actually points.

| Key | Action |
|---|---|
| **W** / **S** | Drive forward / reverse |
| **A** / **D** | Steer (tanks pivot on the spot at a standstill) |
| **Space** | Brake |
| Left click / **F** | Main gun (tank), cannon or machine gun |
| Right click / **G** | Coaxial machine gun (tank), TOW (IFV: flies down your sight line) |
| **T** | Switch shell (tank: armour-piercing / high explosive; costs a reload) |
| **C** | Gunner's sight; **O** zooms it |
| **I** | Pick up or drop off a squad (IFV, LAV-25) |
| **Enter** | Get out, once you have stopped |

Armour is real: rounds carry a penetration figure, and a hit on armour it cannot get
through does nothing. Tanks are thickest at the front.

Water stops ground vehicles. They can wade the shallows, but deep water drowns them: use a bridge,
a landing, or the **LAV-25**, which swims (slowly, steering with the same keys) and climbs out where
the bank is low.

The **repair truck** mends and rearms friendly vehicles that stand within 14 m while it is stopped,
other players' included. It is as good as a garage anywhere, but slower, and has one machine gun to defend itself.

The **drone truck** has no gun. Stop, out of sight, and click to launch one of its eight drones. You
then fly it through its own camera while the truck stands where you left it:

| Key | Action, flying a drone |
|---|---|
| Mouse, **W** / **S** | Fly where you look (a dive is faster), back off |
| **A** / **D**, **Space** / **Shift** | Sideways, up and down |
| Left click / **F** | Set it off. Flying into something does too |
| Right click / **G** | Give it up and go back to the truck |

A drone has 90 s of battery and about 2.6 km of radio range; the picture breaks up before the link
goes. Dive onto a tank's roof: three hits kill one, and its front armour stops a drone along the
ground. Guns shoot drones down, and if the truck is lost its drone falls.

## On foot

Pick **Infantry** in the Hangar to start as a soldier, or press **Enter** to climb out of a helicopter
or ground vehicle that has stopped on the ground (as the soldier you last played).

| Soldier | Carries | Good at |
|---|---|---|
| **Rifleman** | Rifle, anti-tank launcher, anti-air missile | A bit of everything |
| **Medic** | Submachine gun, pistol, three smoke grenades | Heals team mates within 7 m, and in singleplayer gets a squad's fallen soldiers back up |
| **Engineer** | Shotgun, anti-tank launcher, pistol | Repairs friendly vehicles that stand within 7 m |
| **Marksman** | Scoped rifle, pistol | Two hits kill, or one to the head |
| **Machine gunner** | Belt-fed machine gun, pistol | A hundred rounds without a reload; steadiest on one knee |

The launcher's rocket drops with distance (the sight shows the range). The missile needs a lock on an aircraft.

| Key | Action |
|---|---|
| **W** **A** **S** **D** | Walk |
| **Shift** | Sprint, while your stamina lasts |
| **Space** | Jump |
| **X** | Kneel: steadier, smaller, and harder to spot |
| Left click / **F** | Fire |
| **Q** / Right click | Aim through the sights: hold, or tap **Q** to keep them up until you tap it again or sprint |
| **1** **2** **3** or **T** | Choose a weapon |
| **G** | Throw a grenade: it goes off after about 3 s, so mind the bounce |
| **K** | Throw smoke: nobody, soldiers and guns included, sees through it for about 25 s |
| **R** | Reload: quicker with a round left in the gun than from empty. A shotgun takes shells one at a time, and firing stops it |
| **C** | Over the shoulder, or through your own eyes |
| **Enter** | Get in or out of a vehicle. To get out it has to be stopped on the ground: the screen says when |

- Many buildings can be entered. Walk in at the door: there are rooms, furniture, windows to shoot from, and
  stairs to the upper floors. If the building comes down with you inside, so do you.
- In singleplayer your vehicle stays where you left it, and you can get back in. In a shared world the others see it standing there.
- In a match, **Enter** beside a team mate's stopped helicopter or ground vehicle gets you a ride. Get out
  when it stops on the ground, or go down a rope from a hover below 30 m. If it is shot down, so are you.
- In a match you can start at your base or near a zone your team holds.
- You count as one player in a zone, and in singleplayer you can take a fallen compound's yard by yourself.
- Four rifle hits kill a player, or two to the head; hits to the legs count for less. A squad's soldiers
  take two rifle hits to the body, or one to the head.
- Every gun has its range. The submachine gun is quickest up close and weak past 100 m, the shotgun is for
  inside a building, the rifles reach a few hundred metres and the marksman's further still. Rounds slow down in
  the air, and the sights allow for the drop.
- Hold the trigger and a gun climbs hardest at first, then drifts the same way each time, so you can learn to hold it.
  Short bursts stay on target. Light guns come up to your eye faster than heavy ones.
- Wounds close after 6 s without a hit, and supply points fill your ammunition.

## The admin Osprey

At the bottom of the Hangar, behind a password. Pick it, type the password and it is yours;
the game asks again each time the page loads. The check (`src/data/admin.ts`) runs in the browser, so it keeps out
friends, not anyone who reads the code.

| Key | Shape | What moves |
|---|---|---|
| **1** | Helicopter | The nacelles stand up and the rotors spread and spin |
| **2** | Jet | The nacelles tip forward, the blades fold back along them and the nozzles open |
| **3** | Ground vehicle | The wing swings back along the hull, six wheels come out of the sides, the guns rise onto the roof and armour slides over the canopy |

Go to jet from the air. Go to ground vehicle from a low, slow hover or on the ground: it sets
itself down. From the ground it needs room for its rotors before it will take off. Press another
key halfway through and it turns round from where it has got to. It flies as a real
helicopter, jet or ground vehicle in each shape, with that shape's keys.

## The admin nuclear bomb

The B-52 can carry one B53, a real 9 megaton bomb. On the B-52's page in the Hangar, type the
password under **Special weapon**. It goes in the bay in place of the Mk 84s and the MOP;
**Unload** takes it out again. It has a password of its own, asked for each time the page loads.

1. Press **T** until the B53 is selected. The sight shows ground zero and how long the fall takes.
2. Press **Y** to drop it. It comes down on parachutes and bursts 40 to 50 s later.
3. Fly straight on. From 1,300 m up at full speed you are far enough out when the shock arrives.

| Distance from ground zero | What happens |
|---|---|
| 0–2.2 km | The fireball. Nothing is left but a crater 840 m across |
| to 6.5 km | Everything is flattened, concrete too |
| to 14.5 km | Every vehicle, aircraft and person dies when the shock arrives; buildings are rubble, forests lie flat |
| to 28 km | Damage and a hard shake for aircraft, thinning out with distance |

In a match:

- Everyone hears sirens and sees a countdown, how far they are from ground zero and how far they have to get.
- The bomb can be shot down on its way. That is the other side's best answer to it.
- It wipes the board: every zone is neutral again and flags go home. The side that dropped it gets a bonus:
  5 in Team Deathmatch, 60 in King of the Hill, 1 in Capture the Flag, 80 in Domination.
- It does not spare your own side, but killing them scores nothing.
- The next one has to wait 3 minutes. Whoever joins later finds the ruins, and a new round puts everything back.
- Runways, pads and bridges stay usable, so both sides can carry on.

In a singleplayer world that others have joined, a bomb with PvP off destroys the country but not the other players.

It carries four miniguns that fire 100 rounds a second between them, each round as strong as the
AC-130's howitzer shell (999,999 of them), and missiles that never run out and lock on
from 6.9 km, in matches too.

## Multiplayer matches

Two teams, West and East, each with a base (vehicle park, helipads, airfield). You can
only start at your own base. Neutral resupply depots sit between the bases. Leaving the
battlefield gives a ten-second warning, then the vehicle is lost.

| Mode | How to win |
|---|---|
| Team Deathmatch | First to 30 kills |
| King of the Hill | Hold the zone in the city centre alone; 300 points |
| Capture the Flag | Take the enemy flag home while yours is at base; 3 captures |
| Domination | Hold capture points A, B and C; 400 points |

In King of the Hill and Domination each side also has four squads of soldiers: two by the helipads and
two at the motor pool. Pick one up with **I** and let it out within 350 m of a zone: it walks in and
holds it, counting as one player for as long as three of the six are left. A squad that is wiped out is
back at base after 45 s. You cannot let one out in the enemy base.

### Chat

Press **/** to write to everyone in the match and **Return** to send. **Escape** or a click on the view closes
the box. What people say shows at the left and in a bubble over their heads. Type `/mute` and a name to stop
seeing someone's messages, and `/unmute` to undo it. You can send five messages at once, then about one every
two seconds. Your squads write there too, alone or in a match, when they board, land, attack or need fetching.

The player who has been in the match longest runs the scores and objectives; every
other game follows them.

## Flying

No key moves the helicopter directly. The keys change the collective (rotor thrust) and
the attitude of the aircraft; all motion comes from where the thrust points.

| Key | Action |
|---|---|
| **J** | Engine start / stop. The rotor takes about 15 s to reach the green. |
| **Space** / **Shift** | Raise / lower the collective. The lever stays where you leave it. |
| **W** / **S** | Pitch nose down / up |
| **A** / **D** | Roll left / right |
| **Q** / **E** | Yaw left / right |
| **X** | Autohover on / off |
| **B** | Wheel brake (wheeled aircraft) |
| **L** | Landing light |
| **N** | Night vision (white phosphor) |
| **C** | Chase / cockpit camera |
| Mouse | Look around: click the view once and the camera follows the mouse. **Esc** frees the cursor. |
| **V** | Centre the view |
| **M** | Minimap zoom |
| **H** or **F1** | How to play and every key, for whatever you are in (change any key here) |
| Left click / **F** | Fire the gun (hold) |
| Right click / **G** | Fire a missile (hold to ripple-fire) |
| **K** | Release flares |
| **I** | Pick up a squad (on the ground); drop it off (on the ground, or down ropes from a low hover) |
| **Enter** | Get out, once you have landed |
| **R** | Respawn at the last helipad you landed on |
| **Esc** / **P** | Menu (with Resume) |
| **`** | Debug read-out |

Your first flight:

1. Press **J** and keep the collective down while the rotor spools up. The NR gauge turns green.
2. Hold **Space** until the aircraft lifts off, then press **X**. Autohover levels it and holds the hover.
3. Hold **W** to fly forward. Let go and autohover leans back, brakes and stops.
4. To land, give **Shift** short pushes to step down, and let autohover hold each new height.

With autohover off, the aircraft does exactly what you tell it. A tilt you leave in stays,
and the aircraft keeps accelerating. The flight model is built for flying hard, not for
procedure: the rotor holds 100 % whatever you do with the lever, pulling past the engine's
power just tops out the lift, the nose never yaws on its own when you move the collective,
and there is no vortex ring state, retreating-blade stall or overtorque. Loops, rolls and
full-collective pull-ups are all fair game. What still matters:

- **Autorotation**: with the engine out, lower the collective to keep the rotor turning and flare at the bottom.
- **Hard landings** damage the airframe; rotor or tail strikes and crashes destroy it.

The card at the top left shows the time of day on a sun and moon dial, the weather (with
the change under way, if one is), and the wind.

## Aircraft

| | Role | Character |
|---|---|---|
| Wasp | Light scout | Nimble and twitchy, easy to over-correct |
| Mule | Utility transport | Two-bladed, steady, slow |
| Nightjar | Medium assault | Stealthy night raider |
| Atlas | Heavy lift | Huge, sluggish, very powerful |
| Shrike | Attack | Agile and tough |
| Mantis | Heavy gunship | Heavier, 24 missiles |
| Petrel | Rescue / medevac | Fast, long range |

The menu compares their specs in a table. Climb rate, hover ceiling and range are
computed from the flight model, not typed in.

## Combat

Hostile compounds are scattered through the countryside, away from towns and roads. Each is
a walled outpost (command post, barracks, fuel, ammunition, trucks, guard towers) defended
by machine-gun nests, often a flak gun, and usually a surface-to-air missile launcher with
its radar. Red diamonds mark them on screen and on the minimap. Come within about 1.1 km and
the machine guns open up; flak reaches 1.7 km; the SAM site locks on out to 3.3 km once you
are more than 14 m above the ground (35 m for the Nightjar) and it can see you. Hills block their line of sight, so
low, terrain-masked flight is the way in.

| Aircraft | Weapons | Flares |
|---|---|---|
| Wasp | 12.7 mm gun pods, 2 missiles | 30 |
| Nightjar | 20 mm turret, 4 missiles | 60 |
| Shrike | 30 mm chin turret, 8 missiles | 60 |
| Mantis | 30 mm chin turret, 24 missiles | 90 |
| Osprey (admin) | 4 miniguns firing howitzer rounds, endless missiles | 600 |
| Mule, Atlas, Petrel | Unarmed | 30–90 |

The reticle shows where you are aiming: the guns fire where you look (turrets traverse,
fixed pods only a little). Hold the reticle near a target and the missile seeker locks on
(the box closes and turns red); a missile fired without a lock flies to the reticle. Hold the missile button to
ripple-fire: the Mantis empties all 24 rails in about five seconds. When a
SAM launches you hear a fast warning tone and see a red tick around the reticle pointing at
it. Press **K** to dump flares, which pull most missiles off. Without flares, a missile can
still be dodged, barely: it tracks a steady turn, but a hard flip the other way a second or
so before it arrives can make it miss. Parts of a compound burn and
blow up as you hit them, and fuel and ammunition take their neighbours with them. Break it
below 40 % and the whole compound goes up, then burns for minutes under a column of smoke.
A missile's blast also shakes the whole compound, so two or three well-placed missiles bring
one down. Put the reticle on a compound (or lock a missile onto it) and a card at the top of
the screen names it and shows its strength, marked **Raiding** while it stands and
**Destroyed** once it falls. Two minutes after it falls the enemy moves back in: once you are
more than 1.2 km away the compound is rebuilt at full strength, and a **reoccupied** notice
tells you it is hostile again. A friendly squad in its yard stops that: see below.

In singleplayer, squads of six soldiers guard the compounds: one at each, and a second outside
the walls at large ones. They fire rifles at aircraft within 400 m and rockets at ground
vehicles within 200 m. Guns, bombs and missiles all hurt them, but missiles cannot lock on to
them, and walls and buildings give them cover. Friendly squads (blue bands) fight enemy squads
(red bands) on sight, and your own fire never hurts them.

You can carry the friendly ones. Two squads wait where you start, by the home pad or the Bradley's
motor pool. The Mule, Nightjar, Petrel, Bradley and LAV-25 take one squad and the Atlas takes four. Stop
within 30 m of a squad and press **I**: they run over and climb in. Set down on open ground, press
**I** again, and they get out and form up. A helicopter does not have to land for that: hold a
steady hover below 30 m (**X** does it for you) and press **I**, and they slide down two ropes. Stay
put until they are all out. Fly off early and the ropes are let go: whoever is on them gets down, and
whoever is still inside stays aboard. Picking them up still takes a landing. Six soldiers weigh 600 kg, and a helicopter that would be
too heavy refuses them and says by how much. If you crash, whoever is aboard is lost. If you take
off early, the squad stays behind. In the Atlas, when both are possible, tap **I** for what the
prompt says and hold it for the other.

Squads attack by themselves. Let one out within 600 m of a compound's walls and it jogs in, stops to
fight whoever it meets, shoots up the guns first and then rockets the buildings until the compound
falls. A message tells you when it sets off, or that there is no way there on foot. The compound's
machine guns and anti-aircraft guns fire back at squads within 220 m, or at you if you are nearer to
them. One squad alone wins about one time in three. Send two, or shoot up the guns yourself first;
large compounds have two garrison squads.
Pick them up again with **I** at any time.

Once a compound is down and nobody is left to defend it, a squad nearby walks into the yard. After 15 s
alone there the compound is **captured**: their blue flag goes up, it turns blue on the minimap, and the
enemy cannot come back for as long as anyone in that squad is alive and there. Squads holding compounds
do not count toward the six you can have out, up to ten in all.

Now and then, while you fly a helicopter with seats, a squad is **stranded** 3 to 6 km away with only
three to five soldiers left. They wait in a clearing, with no tree within
45 m. An orange marker shows the way and orange smoke marks the spot. Land by them, press **I**, and take them to any supply point. Any friendly squad at a supply point, aboard or on
the ground beside it, gets its lost soldiers back one by one.

Every friendly squad is on the minimap in blue. An enemy squad within 600 m that you can see is marked in
red, on the map and on the screen.

**Supply points** (a green cross on a painted apron, crates and a blinking green beacon;
green tiles on the minimap, and a green marker on screen for the nearest) stand in open
fields every few kilometres, well out of reach of the compounds. The helipad you start from
is one too. Land inside the ring and stay put: after a second the ground crew patches the
airframe (fully in about 20 s, tail rotor included), fills the tanks and reloads the gun,
missiles and flares. The card at the top of the screen shows their progress.

### Vehicle perks

Every vehicle has two perks that give it an edge in a particular situation. They are
listed in the Hangar under each vehicle and declared in `src/data/perks.ts`. Perks that
work against an enemy's weapons, such as stealth against missile locks, apply to enemy
compounds and to other players alike.

| Vehicle | Perks |
|---|---|
| Wasp | **Small signature**: enemy machine guns and flak hold fire until you are within 70 % of their range. **Hot rearm**: supply points turn you around 60 % faster. |
| Mule | **Field mechanic**: repairs itself up to 60 % health after 8 s without a hit. **Decoy dispensers**: flares are 30 % more likely to pull a missile off. |
| Nightjar | **Low observable**: missiles aimed at you lock from only 60 % of their range and take 40 % longer to lock. **Terrain masking**: SAM radars cannot see you below 35 m. |
| Atlas | **Redundant systems**: hits are 70 % less likely to take out the tail rotor. **Blast-hardened**: missile warheads and flak bursts do 25 % less damage. |
| Shrike | **Armoured tub**: missile warheads and flak bursts do 30 % less damage. **Fast seeker**: missiles lock 40 % faster. |
| Mantis | **Long-range sight**: missiles lock from 25 % farther away. **Ripple control**: fires missiles 25 % faster. |
| Petrel | **Medevac kit**: repairs itself up to 75 % health after 6 s without a hit, and in flight a squad aboard gets a lost soldier back every 10 s. **Rescue priority**: supply points turn you around twice as fast. |
| F-16C | **Dogfighter**: missiles lock 35 % faster. **Quick turn**: arming pads turn you around 50 % faster. |
| F-22A | **Stealth airframe**: missiles aimed at you lock from only 70 % of their range and take 25 % longer to lock. **Advanced countermeasures**: flares are 25 % more likely to pull a missile off. |
| F-35A | **Sensor fusion**: missiles lock 25 % faster and from 20 % farther away. **Reduced signature**: missiles aimed at you lock from only 80 % of their range. |
| M1A2 Abrams | **Composite armour**: missiles that get through the armour do 35 % less damage. **Crew repairs**: repairs itself up to 50 % health after 10 s without a hit. |
| A-10C | **Titanium tub**: missile warheads and flak bursts do 40 % less damage. **Down in the weeds**: SAM radars cannot see it below 160 m. |
| M2A3 Bradley | **TOW crew**: reloads the TOW 35 % faster. **Quick resupply**: garages turn you around 50 % faster. |
| LAV-25 | **Wide berth**: enemy machine guns and flak hold fire until you are within 70 % of their range. **Landing party**: garages turn you around 35 % faster, and the crew repairs it up to 40 % health after 12 s without a hit. |
| AA truck | **Fire-control radar**: the radar lays your rounds on the lead from 60 % farther off it. **Camouflage netting**: missiles aimed at you lock from only 75 % of their range. |
| SAM truck | **Track-while-scan**: missiles lock 35 % faster. **Long-range search**: missiles lock from 15 % farther away. |
| M142 HIMARS | **Precision guidance**: half the rocket scatter. **Shoot and scoot**: rockets leave the rails 30 % faster. |
| M977 drone truck | **Long aerial**: drones fly 25 % farther from the truck. **Ready crew**: the next drone is set to launch in half the time. |
| M984 repair truck | **Own workshop**: repairs itself to full health after 8 s without a hit. **Behind the lines**: enemy machine guns and flak hold fire until you are within 75 % of their range. |
| HMMWV | **Scout**: enemy machine guns and flak hold fire until you are within 60 % of their range. **Low profile**: missiles aimed at you lock from only 70 % of their range. |
| Osprey (admin) | **Living hull**: repairs itself to full health after 4 s without a hit. **Spoofed seekers**: flares are 60 % more likely to pull a missile off, and warheads do 60 % less damage. |

In a match, perks that extend your own lock range apply on top of the match's shorter
lock ranges (the Mantis locks from 1,875 m instead of 1,500 m).

## Multiplayer

### Letting others into your singleplayer world

Choose **Singleplayer** on the title screen and switch on **Let others join**. A second switch, **PvP**,
says whether players can hurt each other:

| | PvP off (co-op) | PvP on |
|---|---|---|
| Players | All on the same side. Shots, crashes and being driven into do no harm between them | Everyone for themselves |
| Rides, medics and engineers | Work between players | Do not |
| Start next to another player | Yes, in the air behind them (helicopters and jets) | No |
| Room code | `COOP-37M2-QX9` | `PVP-37M2-QX9` |

Your world is then on the list under **Multiplayer** for anyone to join, and **Copy invite link** on the
menu's Players page gives a link to it. Up to 32 players share it. The enemy outposts, squads,
compounds you have taken, wrecks and damage are the same for everyone. The world goes on when the
player who opened it leaves, for as long as someone is in it. PvP is fixed when the world is opened.

### Matches

Matches are played on the battlefield. On the title screen choose
**Multiplayer**, set your callsign, then either pick a mode under **New match** and press
**Create match**, join one from the list, or type a match code (for example
`TDM-37M2-QX9`) under **Join by code**. The code carries the mode and the map, so everyone
who uses it lands in the same match. **Copy invite link** in the menu gives a link that
opens the match directly. In the menu's Match page you can see both teams and switch sides.
You see the other players' vehicles, callsigns and minimap arrows, their gunfire, missiles,
flares and explosions, and what they do to buildings: holes, lost top floors and collapses are the same for everyone
(a player who joins later finds them that way too). Up to 32 players share a match.

Pilots can fight each other. Guns hit other aircraft, and the missile seeker locks on to a
pilot inside its cone before any compound (the box frames them and turns red). A pilot with
a missile locked on them gets the missile warning, and their flares can pull it away (or a
well-timed hard flip; a missile that connects takes about three quarters of an airframe). When
someone goes down, everyone sees who shot whom. Aircraft are solid: flying into another
one wrecks you (two aircraft resting on the ground only nudge apart, and there is no
collision for 5 s after a spawn). Any pilot within 3 km has a marker over their
aircraft with their callsign and distance: blue on your side, red if you may fight them.

The game stays a static site. A small relay on Cloudflare (`relay/`, one Durable Object per
room) passes each pilot's updates to the others and remembers the wrecks; it runs no
physics, because the world comes from the seed. A pilot sends about 12 updates a second at
under 0.5 KB/s. The relay gathers what each player needs and sends it 20 times a second:
everyone within 3 km in full, those further off a few times a second. With 32 players in a
busy match that is about 21 KB/s to each.

Try it on one machine:

```bash
cd relay && npm install && npm run dev
```

```bash
npm run dev
```

Open the game in two windows with `?seed=TEST&online=1`. `node tests/net/relay.mjs`,
`node tests/e2e/multiplayer.mjs` and `node tests/e2e/sync.mjs` (shared weather, tracers,
missiles and explosions) test it against the local relay. `node tests/net/load.mjs --check`
fills a room with simulated players and measures the traffic, and
`node tests/e2e/crowd.mjs` measures what a full match costs to draw. Set `RELAY` (or pass the
address to the two in `tests/net`) for a relay on another port.

Put it online:

1. `cd relay`, then `npx wrangler login` (sign in to a free Cloudflare account) and
   `npm run deploy`. Wrangler prints the relay's address, `https://helicopter-relay.<you>.workers.dev`.
2. In the Vercel project, add the environment variable
   `VITE_RELAY_URL=wss://helicopter-relay.<you>.workers.dev` and redeploy.
3. Optional: in the Cloudflare dashboard, set the relay's `ALLOWED_ORIGINS` variable to the
   game's address (for example `https://helicopter-simulator.vercel.app`) so other sites
   cannot use it.

The relay address is fixed when the game is built, never read from the page's URL, so a
link cannot send players to someone else's server. The relay checks every message, cleans
callsigns, drops poses past 30 a second and disconnects a pilot who floods it.

## The world

Every launch gets a random seed, shown at the top left; the same seed always builds the
same world. Terrain, rivers, lakes and biomes come from layered noise. Settlements range
from hamlets to cities with skyscraper downtowns, joined by roads with bridges, and there
are forests, helipads, power lines, wind farms and boats. Terrain is meshed in Web Workers,
streamed as a level-of-detail quadtree, and drawn around a floating origin, so there is
no edge and no precision jitter.

Weather is either changing (a new spell every one to three minutes, blended over 40
seconds) or fixed in the menu: clear, fair, gale, mist, overcast, showers, rain, storm
(with lightning and thunder), fog or snow. No two spells are drawn quite alike, and
within one the cloud, haze, gusts and rain swell and ease; showers come and go. A day
passes in about 12 minutes, with nights running faster than daylight. Wind veers and
gusts, and the air is rougher over mountains and cities, bumpy with thermals over sunny
land, and calmer over water.

## Architecture

```
src/data/    Plain data: aircraft, visuals and sound, tuning, world-gen, weather, graphics, bindings
src/sim/     Flight physics. Pure TypeScript, no DOM or Three.js, fixed 120 Hz
src/world/   World generation. Pure functions of (seed, x, z); runs in workers, the main thread and tests
src/render/  Three.js: engine and floating origin, terrain, props, water, sky, clouds, effects, models, cameras
src/ui/      Menu, HUD, minimap, controls guide (its words are in src/data/guide.ts)
src/audio/   Web Audio synthesis
src/net/     Multiplayer wire format, relay client, and smoothing of other pilots' aircraft
src/game/    Orchestration: frame loop, input, settings, weather, spawn and respawn, multiplayer
relay/       Cloudflare Worker and Durable Object that relays a room's messages
```

Dependencies only point down that list. The flight model sees the world through one small
`Environment` interface (surface height, wind, air density, obstacles), so the tests can
fly it over flat ground with scripted key presses.

- **Flight model**: blade-element rotor thrust with dynamic inflow, momentum-theory induced
  flow with an empirical descent branch (which gives translational lift and autorotation),
  ground effect, an ideal governor that holds rotor speed while the engine runs (excess
  demand caps thrust instead), rate-command attitude and yaw, drag and wind, fuel burn, and
  spring-damper gear contact.
- **Night vision**: the scene is drawn into a linear HDR target, then amplified with an
  auto-gain, given grain, halos around bright lights and an eyepiece vignette, and written
  out in white phosphor.
- **Autohover**: a cascaded controller that writes only to the pilot's own channels
  (attitude-rate commands, the collective lever, pedal trim). Each axis is handed back while
  its key is held.
- **Rendering**: terrain quadtree with skirts and cloud shadows, with soil, turf, rock and
  snow decided per pixel; leafy trees that step down to simpler ones with distance, and
  grass close by and instanced buildings with lit windows at night. The water and sky
  share a Rayleigh and aerosol scattering model. Clouds use a ray-marched volume with
  3D density noise. Aircraft use procedural cross-sections, tangent-space normal maps
  and packed metalness and roughness. The GPU animates rain and snow from vertex IDs.
  The rotor cones under load and leads the fuselage when you move the cyclic. The internal resolution drops by itself when the
  frame rate does, and climbs back.
- **Audio**: blade slap from noise modulated at each aircraft's blade-passing frequency,
  turbine whine, gearbox rumble, wind and rain. Each ground vehicle has its own engine (cylinders,
  revs, gear changes, or the tank's turbine) over the rumble of its tracks or tyres. Gunfire, explosions, impacts and collapses
  are modelled and baked in a worker at start, then played with distance delay, muffling
  and stereo position. All synthesised.

More detail is in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). [PROGRESS.md](PROGRESS.md)
covers what was verified, the design decisions and the known issues.

## Tests

- `npm test` runs the Vitest tests: engine start, lift-off only in the green, manual flight
  without self-levelling, a full loop with no warning, autohover from a steep tilt in under
  2 s, each autohover axis, ground effect, translational lift, no rotor droop at full
  collective, autorotation, contact and
  damage, the seven aircraft against each other, seeded worlds, settlements and bridges,
  weather and turbulence, compound placement, aiming and missile lock, enemy fire, flares,
  destroying a compound, its rebuild, ripple fire, every vehicle's perks, the Osprey's
  changes of shape and its password, the nuclear bomb and what it does to a match, crater digging,
  building damage, the baked sounds, the multiplayer wire format, and squads of soldiers walking
  into the city and through compound gates on 20 seeds, and shooting: hits, blasts, cover,
  friendly fire, squad against squad, compound garrisons, and squads riding in
  vehicles, going down ropes, attacking and holding compounds, being rescued, and shared between
  the players of a match.
- `node tests/e2e/squads.mjs` walks squads about in a real browser and checks what they cost.
- `node tests/e2e/firefight.mjs` has squads fight each other and a garrison fire at a hovering
  helicopter, checks what it costs, and saves screenshots.
- `node tests/e2e/transport.mjs` picks a squad up, sets it down and brings it home in the Mule,
  the Atlas and the Bradley. Add `utility`, `heavy` or `ifv` for just one.
- `node tests/e2e/assault.mjs` lets a squad out in the middle of a compound and another outside it,
  and checks that they attack by themselves. Add `inside` or `outside` for just one.
- `node tests/e2e/rappel.mjs` sends squads down ropes, takes a fallen compound and rescues a stranded
  squad. Add `ropes`, `atlas`, `capture` or `rescue` for just one.
- `node tests/e2e/soldier.mjs` plays as a soldier: walking, shooting, every class's guns, grenades and smoke,
  getting in and out, inside buildings, and the menus. Add `look`, `classes`, `seats`, `inside` or `menu` for just one.
- `node tests/e2e/vehicles.mjs` drives and flies the A-10, LAV-25, repair truck and drone truck, each doing what it is for, and takes
  all four into a match. Add `a10`, `lav`, `repair`, `drone` or `match` for just one; shared worlds and the match need `RELAY`.
- `node tests/e2e/models.mjs mbt` photographs a vehicle's model from all sides and inside. Name any vehicles.
- `node tests/e2e/openworld.mjs` opens a singleplayer world to a second player through a local relay, with PvP off and then on.
- `node tests/e2e/footmatch.mjs` has two players on foot in one match, healing and smoke included, through a local relay.
- `node tests/e2e/nuke.mjs` unlocks the nuclear bomb in the menu, drops it in a match on another player, and has a third
  join afterwards, then one in a shared world with PvP off, through a local relay. Add `match` or `coop` for just one.
- `node tests/e2e/chat.mjs` has two players write to each other through a local relay.
- `node tests/e2e/matchsquads.mjs` has two players share the squads of one Domination match, through a
  relay running locally (`RELAY=ws://localhost:8787`).
- `node tests/e2e/combat.mjs` flies the Shrike at a compound in headless Chromium: it is
  engaged, dodges a SAM with flares, destroys the compound with guns and missiles, and
  saves screenshots of the explosion to `tests/e2e/out/`.
- `npm run e2e` checks the menu, every aircraft model, the HUD, weather, damage, the
  cockpit, rebinding, pause and resume, and the city, bridge and night scenes. It flies a
  165 kt streaming cruise and a real key-press playtest (start, lift off, hover, fly out,
  return and land on the pad), checks for leaks, and measures frame rate. Add `--soak=300`
  for a long flight that watches memory.
- `node tests/e2e/bench.mjs` times fixed scenes (city, forest, mountain, night, battle,
  cockpit) with the frame loop stopped, so the numbers are the cost of a frame and not the
  display's rate. Close other programs first.
