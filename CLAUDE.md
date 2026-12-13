# Space Pioneer 3D — Agent Brief

## What this project is

A 3D gravity-assist space navigation game, mechanically derived from the 2D game
[spacehacker](https://github.com/ralgara/spacehacker) (currently at v5.3.1), but built
as a fully independent codebase. The 2D game continues to evolve separately; this repo
is not a fork, not a branch — it is a clean-slate 3D prototype.

The goal is to test whether 3D orbital mechanics and a third control axis make the game
more intellectually and physically challenging without destroying the tight fuel-vs-gravity
tension that makes the 2D version compelling.

## Core design principles (carry over from 2D)

- **Pure HTML5 Canvas, no frameworks, no build step.** `index.html` + `game.js` + `version.js`.
  Open in a browser and play. `'use strict'` enforced.
- **Newtonian gravity:** `F = G·m / r²`, `G = 1950`. Ship feels all bodies. Bodies do NOT
  feel the ship (one-way gravity).
- **Fuel is the core constraint.** Every maneuver costs fuel. Running out means a death
  countdown. Refueling requires reaching objectives. Risk ↔ reward balance is intentional.
- **No win state.** Continuous waves; difficulty scales with run count and wave number.
- **60 fps Euler integration,** `dt` capped at 0.05 s.
- **Procedurally generated maps** per run — different star positions, planet counts, belt
  density. Seeded RNG for reproducibility if needed.

## 3D design decisions (agreed before this repo was created)

### Projection: fixed perspective camera (changed at v0.3.0)

- **The camera never rolls and always points at the ship.** Orientation therefore has
  exactly two degrees of freedom. Azimuth is player-selectable among **8 fixed 45° steps**;
  elevation is continuous within **15°–80°**; `Home` returns to the canonical 45° / 34°.
  Rotation is perspective-only.
- Eye distance is tied to zoom (`DIST = 1100 / zoom`), and focal length equals eye
  distance, so the on-screen scale at the look-at point is exactly `cam.zoom`. Every size,
  zoom value and grid step tuned against the old projection carries over unchanged.
- The world coordinate system is unchanged: `+x` right, `+y` into the screen, `+z` up.
- **Drop shadows:** every body and the ship cast a marker on the `z=0` plane — a rim
  ellipse, a centre dot and a dashed tether up to the body. Still mandatory. The tether is
  the part that carries the cue; the ellipse alone reads as decoration.

**Why this replaced the previous spec.** The original rule here was
`screen_x = wx - wz·cos(30°)`, `screen_y = wy - wz·sin(30°)`, described as "fixed
dimetric isometric". It was neither isometric nor dimetric — it is **cavalier oblique**,
and at `z = 0` it is the identity map, so the ground plane drew face-on as square graph
paper. The scene was a 2D top-down view with a z-shear bolted on, and it read exactly that
way.

The deeper problem was not oblique-versus-isometric. **No orthographic projection
converges.** With no vanishing point, nothing on screen can say that one part of the scene
is further away than another, so no quality of drop shadow can make the scene read as a
space. Measured on a 200-unit grid cell across the visible depth range: both orthographic
modes give the same 50 px cell at every distance (ratio 1.000, by construction);
perspective runs 59.2 px to 26.2 px, a 2.26:1 convergence.

Both orthographic modes are kept and reachable with `P`, because the comparison is the
argument and because the oblique one is what this document used to specify. They carry an
`orthographic - no recession` note in the HUD. The cost of the change was ~0.27 ms/frame
against ~0.29 ms/frame for oblique — no measurable difference, and no framework.

**What a projection change touches**, recorded because three of these were live bugs in
the `iso` mode shipped at v0.2.0 and nobody would have found them by reading the diff:
1. `worldToCanvas` must return a **local scale** per point, not `cam.zoom`. Every radius,
   line width and sprite size uses it, or nothing recedes.
2. Anything that rotates in screen space. `drawShip` did `ctx.rotate(ship.yaw)` — world
   yaw applied straight to the canvas, correct only when screen ≡ world. Project both ends
   of a short world vector and measure the angle instead; that is right in all three modes
   and handles pitch, which the old code ignored.
3. The painter's sort key. `z + screen_y` is meaningful only under oblique, and even there
   it conflates height with depth. Each projection needs its own.
4. A near plane. Lines crossing behind the eye must be broken, not joined across the clip.
5. Anything that assumes a *fixed* view direction. The orthographic modes bake theirs into
   `world2screen`'s 30° shear and into `depthKey`'s `wz * 1e6 + wy` / `wx + wy + wz`, so
   camera rotation is gated to perspective. Rotating under them would leave the painter's
   sort silently wrong while the picture still looked plausible.

**HUD positions are a third instance of the same class of bug, and are now structural.**
Hand-placed `y` constants in the top-left readout column collided twice: the grid legend
was drawn 4px from the `Q/E pitch` hint and painted over it, hiding a documented control
from the player; and the fuel-empty banner shifted `SPD`/`PITCH` down by 24px straight
through the legend — a collision that only appeared once you ran out of fuel, which is
exactly when nobody is studying the HUD. Every line in that column now goes through one
advancing cursor in `drawHUD` and cannot overlap by construction. Do not add a hand-placed
`y` there.

#### Why "never rotate the camera" became "rotate among 8 fixed frames" (v0.4.0)

The original rule was absolute: *never rotate the camera, every player has the same frame
of reference.* It was weakened deliberately, not forgotten, and the reasoning should
outlive the decision.

**What the rule was really protecting.** Not the projection, and not aesthetics — the
control mapping. `A`/`D` yaw is world-space. Under free rotation, "right" on screen stops
meaning "right" on the keyboard, and that is a worse problem than the one rotation solves.
Eight discrete frames keep the mapping learnable and keep the rule true in a real if
weaker sense: everyone shares the same eight. Elevation is left continuous because it does
not affect the left/right mapping at all.

**On gimbal lock.** There is none, and that is structural rather than lucky. Gimbal lock is
a three-axis problem — it is what happens when two of three rotation axes align and a
degree of freedom is lost. With two axes and no roll there is nothing to collide, so
quaternions would buy nothing here. What does exist is an ordinary coordinate singularity
at the poles. Measured on the +x axis across elevation:

| elevation | +x projects to | |
|---|---|---|
| 34° (home) | `dx +707, dy −395` | |
| 85° | `dx +707, dy −704` | steep but fine |
| 90.0° | `dx +707, dy −707` | the pole |
| **90.1°** | **`dx −707, dy +707`** | **mirrored — an instant 180° roll** |
| 0.0° | `dx +707, dy 0` | plane edge-on, every depth cue gone |

**No NaN at any elevation, the pole included** — `cos(π/2)` is `6.1e-17` in doubles, never
`0`, so the normalisation never divides by zero. The failure is a silent sign flip, which
is worse than a crash. Clamping strictly inside `(0°, 90°)` removes both failures outright,
and 15°–80° also keeps the z=0 plane readable at both ends.

Note the deliberate asymmetry with the ship's `PITCH_MAX`, which was *raised* to a full
±90°: thrust direction needs the whole sphere and `cos(pitch) → 0` is harmless there. The
camera wants the opposite bound for the opposite reason. Same analysis, opposite answers.

**Azimuth is never normalised** into `[0, 2π)`. Wrapping it would make the slew lerp spin
the long way round whenever a step crossed the seam; `sin`/`cos` do not care how large it
grows. The HUD normalises for display only.

### Controls
| Key | Action |
|-----|--------|
| `W` | Forward thrust (nose direction) |
| `S` | Retrograde thrust (×0.4) |
| `A / D` | Yaw (rotate in x/y plane) |
| `Q / E` | Pitch (tilt thrust vector into/out of z-plane) — new axis |
| `X` | Level off — drive pitch back to 0, held, at `PITCH_RATE` |
| `Shift` | Boost (×2 thrust, ×2 fuel burn) |
| `Space` | Fire laser *(not implemented)* |
| `F` | Emergency fuel tank (+30%, every other run) *(not implemented)* |
| `←` / `→` | Orbit camera azimuth, 45° steps (perspective only) |
| `↑` / `↓` | Camera elevation, continuous 15°–80° (perspective only) |
| `Home` | Reset camera to canonical 45° / 34° |
| `-/=` | Zoom — this is also the camera's **radial** distance (`DIST = 1100 / zoom`) |
| `G` | Reference grid on the z=0 plane |
| `P` | Projection: perspective → oblique → isometric (cycles) |
| `` ` `` | Cheat mode |
| `Tab` | Settings panel *(not implemented)* |
| `R` | Restart run |
| `Esc` | Pause |

Arrow-key azimuth steps on keydown and **ignores OS auto-repeat** — holding an arrow at
~30 repeats/s would spin the view uncontrollably. One press, one step.

`PITCH_MAX` is a full quarter turn (`Math.PI / 2`), so the thrust vector reaches
every direction on the sphere. It was `Math.PI / 2.5` (72°), which left an 18°
cone around the z axis unreachable — and since there is no roll, there was no way
to compose a rotation around the gap. There is deliberately **no roll control**:
rolling a symmetric point-mass thruster does not change where thrust goes, so
yaw + pitch is already a complete parameterisation of thrust direction.

### Ship orientation model
The ship has a 3D orientation vector `(sin(yaw)·cos(pitch), -cos(yaw)·cos(pitch), sin(pitch))`.
Yaw and pitch are the only degrees of freedom — no roll. Thrust always acts along this vector.

### What 3D buys the player
- Pass *over* or *under* a planet instead of always going around — new trajectory options
- Orbital inclination: approach angles that don't exist in 2D
- Z-separation: navigate through crowded multi-star systems by going above/below the plane
- Comets/asteroids on crossing inclinations — much harder to read and dodge

### Depth perception rules
1. Perspective recession — the grid converges. This is the primary cue; everything below
   is a supplement to it, and before v0.3.0 the list started at rule 2 and could not work.
2. Drop shadow on z=0 plane (mandatory)
3. Motion parallax. Background stars live in **world** space, tiled, so flying moves them.
   They were generated at `Math.random() * W` — screen pixels — so the starfield was glued
   to the monitor and the cheapest depth cue there is was simply absent.
4. Bodies at lower z (behind the plane) are rendered slightly dimmer
5. Trajectory preview (cheat mode) rendered as a 3D curve with perspective foreshortening
6. The ship's pitch angle shown on HUD as a small arc indicator

## World generation

Multi-star systems (same as 2D v4+):
- `systemCount` ≈ `MAP/4500`, clamped 2–7
- Minimum star separation: `max(4000, MAP×0.30)`
- Per-system: typed star, 3–5 planets on ring orbits, 1–4 moons per planet, asteroid belt
- Ship spawns in interstellar space (>2000 world units from any star, >14% from map edge)
- Planets, moons, stations are stationary (not true N-body). The ship is the only integrated particle.

**3D extension:** Bodies are placed in the `z=0` plane initially. Moons and asteroids may
be given small z-offsets (±200 world units) for visual interest and to create above/below
challenges, but planet and star z-positions stay at 0 so the map plane is predictable.

## Physics constants (retuned at v0.2.1 — no longer "same as 2D")

```javascript
const G          = 1950;       // unchanged from 2D; it sets the time scale
const SHIP_R     = 8;          // collision radius, world units
const DRAW_SCALE = 2.5;        // visual radius = body.radius * DRAW_SCALE
const THRUST     = 35;         // was 420 (2D value)
const BOOST_MULT = 2;
const FUEL_RATE  = 85;         // was 55
const FUEL_BOOST = 210;        // was 135
const DEAD_DRIFT = 8;          // seconds after fuel=0 before death
```

**The 2D thrust value does not survive the move to 3D, and it is worth being
explicit about why.** At `THRUST = 420` the thrust-to-gravity ratio at the
reference orbit was 45:1. A game whose central premise is gravity as the puzzle
cannot have thrust outweigh gravity 45-fold — gravity stops being a force the
player contends with and becomes a rounding error. A 0.3 s tap was 108% of
orbital velocity, so every burn was an escape or a crash with no third option,
and the full fuel tank was 65x orbital velocity, i.e. unspendable.

At 35 the ratio is 3.7:1, a 0.3 s tap is 9% of orbital velocity, and the tank is
3.5x orbital velocity. Measured consequences: a 30 deg plane change costs 15% of
the tank, a 90 deg one costs 40%, and a plane change large enough to escape the
system is reachable — so the manoeuvre has a ceiling as well as a price.

### Scene scale (v0.2.1)

| | v0.1.0 | v0.2.1 |
|---|---|---|
| Star mass | 10 000 | 10 000 (unchanged) |
| Planet masses | 18 000 / 28 000 / 12 000 | 100 / 155 / 65 |
| Planet:star | 5.8 : 1 **against** the star | 1 : 32 |
| Orbit radii | 900 / 1600 / 2500 | 1100 / 2600 / 4600 |
| Planet Hill radii | 759 / 1564 / 1842 (overlapping) | 164 / 449 / 595 |
| Ship spawn | r = 1442, v = 60 (half circular) | r = 1850, circular |
| Default zoom | 0.7 | 0.25 |

Spacing matters more than it looks, because **planets here are stationary** —
the ship is the only integrated particle. A near-miss is therefore far more
violent than the same encounter in a co-moving frame; there is no orbital
velocity to subtract. At the old spacing each planet's sphere of influence was
wider than the gap to its neighbours, so no heliocentric orbit in the inner
system survived a single revolution unperturbed.

The spawn orbit is **not** indefinitely stable: unpiloted it holds for ~695 s,
about six revolutions, then takes an encounter. Neighbouring radii do no better
(1750 -> 638 s, 1950 -> 633 s), so this is a chaotic region, not a near-miss, and
it should not be "fixed" by nudging the radius. Six revolutions is an order of
magnitude more than any manoeuvre needs. The outer gap at r = 3600 holds past
1200 s if a quiet orbit is wanted for testing, at the cost of a 300 s period.

## CONFIG object (runtime settings, adjustable via Tab panel)

```javascript
const CONFIG = {
  gravMult:        1.0,
  cometRate:       1.0,
  music:           true,
  showFPS:         false,
  fuelMax:         1000,
  refuelMult:      1.0,
  mapSize:         12000,
  bodyDensity:     1.0,
  gravContours:    false,   // cheat: iso-acceleration curves
  gravVectorScale: 1.0,     // cheat: grav arrow length
  fieldLineDensity:1.0,     // contour grid density
};
```

## Audio (Web Audio API synthesis, no files)

- Chord progression: Am → F → C → G (arpeggiated, sparse lead)
- Thrust: bandpass white noise, ramped by `nGain`
- Boost: 46 Hz sine oscillator, `boostGain`
- Chime: triangle wave chord on objective complete
- Edge alarm: square wave sweep on map boundary warning
- Laser: sine sweep 1400→200 Hz
- Death: sine sweep 220→40 Hz

## Rendering notes

### 2D reference rendering order (adapt for 3D z-sort)
1. Background fill (`#020818`)
2. Background stars (twinkling, layered)
3. Camera transform (translate to cam center, scale by zoom, translate by -cam)
4. Background stars in world space
5. Nebula / edge-of-space effect
6. SOI circles (cheat)
7. Gravity contours (cheat)
8. Bodies (stars, planets, moons, asteroids)
9. Comets
10. Objective markers
11. Lasers
12. Boost trail
13. Ship
14. Gravity vector arrow (cheat)
15. (restore camera transform)
16. Vignette overlay
17. Docking animation HUD
18. Trajectory preview (cheat)
19. HUD (fuel bar, objectives, wave, etc.)

**In 3D:** there is no canvas transform — a perspective divide is per-point, so it cannot
be expressed as `ctx.scale`/`ctx.translate`. Every draw call projects its own points
through `worldToCanvas` and scales by the local `s` it returns. Sort bodies with
`depthKey`, which is per-projection; `z + screen_y` was oblique-only and is gone. Drop
shadows go between the grid and the bodies.

### Sprite assets (from spacehacker)
- `assets/ship.webp` — 512×512, nose pointing upward, transparent bg
- `assets/station.webp` — 512×512, sci-fi station, transparent bg
- `assets/asteroid.webp` — 512×512, transparent bg

These can be copied from the spacehacker repo. The ship sprite will need a pitch-angle
visual indicator since the sprite itself is 2D.

## Objective system (same as 2D)

| Type | Completion | Notes |
|------|-----------|-------|
| `reach` | Dock with station (slow approach from nose/tail, within speed limit) | Snaps ship, animates refuel cable |
| `collect` | Proximity to resource pod | Spinning double-hexagon, no docking |
| `mine` | Hold mining arm on asteroid 3s | ARM_LEN safety distance |
| `orbit` | Maintain orbit around planet 5s | Speed+distance check |
| `slingshot` | Pass within SOI of N planets at high speed | Checks completed set |

**Risk multiplier:** `riskMult(x,y,z)` — grav field strength + distance + nearby asteroid
density → 1.0–3.8× fuel reward scaling. Labels show ⚡RISK / ⚡HIGH RISK / ⚡DANGER.

## What is NOT carried over (intentional clean slate)

- The 2D nebula edge-of-space rendering (revisit for 3D — a Z-bounded "ceiling" and "floor"
  might be more interesting than the red wall)
- Mining arm rendering (needs 3D update)
- The docking alignment check (nose/tail in 2D) — 3D needs a 3D alignment vector check

## Version scheme

Start at `v0.1.0`. This is a prototype. Don't tag stable releases until mechanics are
validated. Use `version.js` with `window.GAME_VER`.

## Suggested first milestone (v0.1.0)

Get a single star + 3 planets + ship on screen with working 3D controls and gravity:
1. `world2screen(x,y,z)` → `{sx, sy}` isometric projection
2. Ship with yaw + pitch controls, thrust, gravity from one star
3. Drop shadows for ship and star
4. Fuel bar HUD
5. Death on collision or fuel exhaustion
6. Trajectory preview in cheat mode (3D curve projected to screen)

Do not add objectives, audio, settings, or procedural generation until controls and
depth-perception feel right. The v0.1.0 goal is: *can a player intuitively understand
where they are in 3D space and make meaningful orbital maneuvers?*

## Repository notes

- GitHub remote will be `github.com/ralgara/space-pioneer-3d`
- Default branch: `main`
- No package.json, no node_modules, no build step — pure browser game
- `.github/workflows/static.yml` deploys to GitHub Pages on push to `main`; only the files it
  copies are published, so add any new asset there
- Commit messages: `vX.Y.Z: short description` or `feat/fix: description`
