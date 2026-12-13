'use strict';

// ─── Constants ───────────────────────────────────────────────────────────────
// G is deliberately UNCHANGED from the 2D game. It sets the time scale, and the
// time scale was already right: with the star at 10 000 the reference orbit has
// a period of ~78 s, which is long enough to plan a manoeuvre inside and short
// enough to see one through. Everything wrong with the v0.2.0 flight model was
// wrong relative to that scale, not because of it.
const G          = 1950;
const SHIP_R     = 8;
const DRAW_SCALE = 2.5;
// Was 420. At 420 the thrust-to-gravity ratio at the reference orbit was 45:1 —
// which means gravity was not a force the player contended with, it was a
// rounding error. A gravity-assist game in which thrust dominates gravity by a
// factor of 45 has no gravity puzzle in it at all. A 0.3 s tap was 108% of
// orbital velocity: every burn was an escape or a crash and there was no third
// option. At 35 the ratio is 3.7:1 — thrust wins, as it must for the ship to be
// flyable, but gravity sets the terms. A 0.3 s tap is now 9% of orbital
// velocity: a nudge.
const THRUST     = 35;
const BOOST_MULT = 2;
// Raised with THRUST so the tank is a budget rather than a formality. The full
// tank was 65x orbital velocity, i.e. unspendable; it is now 3.5x — enough for
// a capture, a circularisation, a plane change and a reserve, and not enough to
// ignore. A 30 deg plane change costs 15% of it, a 90 deg one costs 40%.
const FUEL_RATE  = 85;
const FUEL_BOOST = 210;
const DEAD_DRIFT = 8;
const FUEL_MAX   = 1000;
const YAW_RATE   = 2.2;   // rad/s
const PITCH_RATE = 1.8;   // rad/s
// Full quarter turn. At 2.5 (72 deg) there was an 18 deg cone around the z axis
// that could not be aimed into at all — and with no roll there is no way to
// compose a rotation around the gap, so "burn straight up out of the plane" was
// simply not expressible. cos(pitch) goes to 0 at the limit, which is correct:
// thrust becomes purely vertical. Nothing downstream divides by it.
const PITCH_MAX  = Math.PI / 2;

// ─── Isometric projection ────────────────────────────────────────────────────
// screen_x = wx - wz * cos(30°)
// screen_y = wy - wz * sin(30°)
const ISO_CX = Math.cos(Math.PI / 6);  // cos 30°
const ISO_SX = Math.sin(Math.PI / 6);  // sin 30°

// CLAUDE.md calls this "isometric", but it is not: it is a CAVALIER OBLIQUE
// projection. It leaves the x/y plane completely untouched (at z=0, sx=wx and
// sy=wy) and shears only the z axis. The ground plane therefore draws face-on,
// as square graph paper, and the whole scene reads flat — because it IS a 2D
// top-down view with a z-shear bolted onto it.
//
// 'iso' is the real thing: rotate the ground plane as well, so both world axes
// run diagonally and z runs straight up the screen. The grid becomes diamonds,
// a body's shadow sits directly below it, and height reads without being
// decoded. Toggle with P to compare.
// 'persp' is a FIXED perspective camera and is the default. Neither orthographic
// mode converges — no vanishing point, so nothing on screen can say that one
// part of the scene is further away than another, and the result reads flat no
// matter how good the shadows are. The two orthographic modes are kept because
// the comparison is the whole argument, and because CLAUDE.md specifies one of
// them.
//
// CLAUDE.md's actual design rule — "never rotate the camera, every player has
// the same frame of reference" — survives intact: the eye sits at a FIXED
// azimuth and elevation and only ever translates to follow the ship. What is
// abandoned is orthographic projection, not the fixed frame.
let projMode = 'persp';   // 'persp' (default) | 'oblique' (CLAUDE.md spec) | 'iso'

// Eye placement. The camera NEVER rolls and always points at the ship, so its
// orientation has exactly two degrees of freedom: azimuth and elevation.
//
// That is why there is no gimbal lock here and no need for quaternions. Gimbal
// lock is a three-axis problem — it is what happens when two of three rotation
// axes align and one is lost. With two axes and no roll there is nothing to
// collide. What does exist is an ordinary coordinate singularity at the poles,
// and measurement says exactly what it costs:
//
//   elevation  +x projects to            what you see
//   -------------------------------------------------------------------
//   34 deg     dx +707, dy -395          the default
//   85 deg     dx +707, dy -704          steep but fine
//   90.0 deg   dx +707, dy -707          the pole
//   90.1 deg   dx -707, dy +707          MIRRORED — an instant 180 deg roll
//    0.0 deg   dx +707, dy    0          plane edge-on; every depth cue gone
//
// No NaN at any of these, including exactly at the pole: cos(PI/2) is 6.1e-17
// in doubles, never 0, so the normalisation below never divides by zero. The
// failure is a sign flip, not a crash, which is worse — it is silent. Clamping
// elevation strictly inside (0, 90) removes both failures outright.
//
// Note the deliberate asymmetry with the SHIP's PITCH_MAX, which was RAISED to
// a full +/-90: thrust direction needs the whole sphere and cos(pitch) -> 0 is
// harmless there. The camera wants the opposite bound, for the opposite
// reason. Same analysis, opposite conclusions.
const CAM_EL_MIN  = 15 * Math.PI / 180;
const CAM_EL_MAX  = 80 * Math.PI / 180;
const CAM_AZ_HOME = Math.PI / 4;        // 45 deg around z
const CAM_EL_HOME = 34 * Math.PI / 180; // 34 deg above the z=0 plane

// Azimuth moves in 45 deg steps — eight fixed frames, not free rotation.
//
// This is a deliberate weakening of CLAUDE.md's original "never rotate the
// camera" rather than an abandonment of it. That rule existed because A/D yaw
// is world-space: rotate the view freely and "right" on screen stops meaning
// "right" on the keyboard, which is a worse problem than the one rotation
// solves. Eight learnable frames keep the screen-to-control mapping memorable
// and keep "every player has the same frame of reference" true in a real if
// weaker sense — everyone shares the same eight. Elevation stays continuous
// because it does not affect the left/right mapping at all.
const CAM_AZ_STEP = Math.PI / 4;
const CAM_EL_RATE = 0.9;   // rad/s while an arrow is held
const CAM_SLEW    = 7;     // lerp rate toward the target angles

// az is intentionally UNBOUNDED — never normalised into [0, 2pi). Wrapping it
// would make the lerp below spin the long way round whenever a step crossed
// the seam; sin/cos do not care how large it grows.
const camOrbit = { az: CAM_AZ_HOME, el: CAM_EL_HOME,
                   azT: CAM_AZ_HOME, elT: CAM_EL_HOME };

function camOrbitHome() {
  camOrbit.az = camOrbit.azT = CAM_AZ_HOME;
  camOrbit.el = camOrbit.elT = CAM_EL_HOME;
}

// Rotation is perspective-only. The two orthographic modes bake the view
// direction into their constants — world2screen's 30 deg shear, and depthKey's
// `wz * 1e6 + wy` / `wx + wy + wz` — so turning the eye under them would leave
// the painter's sort silently wrong while the picture still looked plausible.
function cameraCanRotate() { return projMode === 'persp'; }

function updateCameraOrbit(dt) {
  if (cameraCanRotate()) {
    if (keys['ArrowUp'])   camOrbit.elT += CAM_EL_RATE * dt;
    if (keys['ArrowDown']) camOrbit.elT -= CAM_EL_RATE * dt;
    camOrbit.elT = Math.min(CAM_EL_MAX, Math.max(CAM_EL_MIN, camOrbit.elT));
  }
  const k = Math.min(1, CAM_SLEW * dt);
  camOrbit.az += (camOrbit.azT - camOrbit.az) * k;
  camOrbit.el += (camOrbit.elT - camOrbit.el) * k;
}
// Eye distance is tied to zoom (DIST = CAM_DIST / zoom) for two reasons: it
// keeps the perspective strength constant relative to the viewport at every
// zoom level, and it guarantees the scene stays in front of the near plane when
// the player zooms out — a fixed eye distance puts the camera inside the grid.
const CAM_DIST = 1100;
const CAM_NEAR = 1;

// Basis, recomputed only when the eye moves (i.e. every frame, cheaply).
const camBasis = { fx:0, fy:0, fz:0, rx:0, ry:0, rz:0, ux:0, uy:0, uz:0,
                   ex:0, ey:0, ez:0, focal:1 };

function updateCamBasis() {
  const dist = CAM_DIST / cam.zoom;
  const ce = Math.cos(camOrbit.el), se = Math.sin(camOrbit.el);
  // Offset from the look-at point to the eye.
  const ox = ce * Math.sin(camOrbit.az), oy = ce * Math.cos(camOrbit.az), oz = se;
  camBasis.ex = cam.x + ox * dist;
  camBasis.ey = cam.y + oy * dist;
  camBasis.ez = cam.z + oz * dist;
  const fx = -ox, fy = -oy, fz = -oz;             // unit: eye -> look-at
  // right = up_world x forward, so +x lands on the right of the screen.
  let rx = -fy, ry = fx, rz = 0;
  const rl = Math.hypot(rx, ry, rz) || 1;
  rx /= rl; ry /= rl; rz /= rl;
  // up = forward x right, so +z lands at the top of the screen and +y below.
  const ux = fy*rz - fz*ry, uy = fz*rx - fx*rz, uz = fx*ry - fy*rx;
  camBasis.fx = fx; camBasis.fy = fy; camBasis.fz = fz;
  camBasis.rx = rx; camBasis.ry = ry; camBasis.rz = rz;
  camBasis.ux = ux; camBasis.uy = uy; camBasis.uz = uz;
  // focal == dist makes the on-screen scale at the look-at point exactly
  // cam.zoom, so every zoom value, grid step and sprite size tuned against the
  // orthographic modes carries over unchanged.
  camBasis.focal = dist;
}

function world2screen(wx, wy, wz) {
  if (projMode === 'iso') {
    return {
      sx: (wx - wy) * ISO_CX,
      sy: (wx + wy) * ISO_SX - wz
    };
  }
  return {
    sx: wx - wz * ISO_CX,
    sy: wy - wz * ISO_SX
  };
}

// ─── State ───────────────────────────────────────────────────────────────────
let canvas, ctx;
let W, H;
let cam = { x: 0, y: 0, z: 0, zoom: 1 };
let keys = {};
let gameState = 'playing';  // 'playing' | 'dead' | 'paused'
let deathTimer = 0;
let cheatMode = false;
let lastTime = 0;

const ship = {
  x: 0, y: 0, z: 0,
  vx: 0, vy: 0, vz: 0,
  yaw: 0,       // radians, 0 = pointing up (+y)
  pitch: 0,     // radians, 0 = in x/y plane
  fuel: FUEL_MAX,
  dead: false
};

// Single star + 3 planets for v0.1.0
const star = {
  x: 0, y: 0, z: 0,
  mass: 10000,   // unchanged; the planets were the problem, not the star
  radius: 55,
  color: '#ffe066',
  glowColor: 'rgba(255,220,80,0.18)'
};

let planets = [];
let bodies  = [];  // star + planets, sorted each frame

function initWorld() {
  // Place star at origin
  star.x = 0; star.y = 0; star.z = 0;

  // 3 planets on ring orbits in z=0 plane.
  //
  // Was [900, 1600, 2500]. The spacing mattered more than it looked. Planets
  // here are STATIONARY (CLAUDE.md: the ship is the only integrated particle),
  // so a near-miss is far more violent than the same encounter would be in a
  // co-moving frame — there is no orbital velocity to subtract. At the old
  // spacing the gaps between orbits were comparable to the planets' spheres of
  // influence, so any heliocentric orbit in the inner system got a hard kick
  // once per revolution and no orbit survived. Widened to roughly 2.3x and 1.8x
  // ratios, which is both more like a real system and enough clearance that the
  // gaps are navigable. Measured: a circular start at r = 1850 holds e = 0.19
  // over 300 s instead of hitting something inside 130 s.
  const orbits = [1100, 2600, 4600];
  const colors = ['#4a9eff', '#e87a3e', '#7ec87e'];
  // Was [18000, 28000, 12000] — 5.8:1 against the star, so the "system" had no
  // central body in any meaningful sense. Worse, each planet's Hill radius
  // (759 / 1564 / 1842) exceeded the gaps between the orbits, so the spheres of
  // influence overlapped one another and the star: there was no region of the
  // map in which a stable orbit existed to be inclined, which is why every test
  // run escaped or crashed within ten seconds. Scaled down by ~90x, preserving
  // the relative ordering. Hill radii are now 164 / 449 / 595 — each several
  // times the planet's drawn radius, so it is a place you can orbit, and a
  // fraction of the 1500 / 2000 gaps to its neighbours, so it is a local
  // feature rather than a competing centre. Local circular velocity near a
  // planet is 31-37 u/s against 70-100 u/s heliocentric, so capture and
  // slingshot are both real manoeuvres rather than rounding errors.
  const masses  = [100, 155, 65];
  const radii   = [22, 30, 18];
  const angles  = [0.5, 2.1, 4.3];

  planets = orbits.map((r, i) => ({
    x: r * Math.cos(angles[i]),
    y: r * Math.sin(angles[i]),
    z: (i === 1) ? 180 : 0,   // middle planet slightly above plane
    mass: masses[i],
    radius: radii[i],
    color: colors[i],
    orbitRadius: r
  }));

  bodies = [star, ...planets];

  // Spawn on a CIRCULAR orbit about the star. Previously the ship started at
  // (0, 60) — magnitude 60 against a circular velocity of 116, i.e. already
  // falling into the star before the player touched anything. The question this
  // prototype exists to answer is whether an orbit can be meaningfully
  // inclined, so the default scene has to contain an orbit. Computed rather
  // than hardcoded, so it stays correct if the spawn point moves.
  // r = 1850 is the gap between the first two planet orbits: a closed, slightly
  // eccentric orbit (e = 0.19) with a ~113 s period — long enough to plan a
  // burn inside, short enough to see the result. Previously the ship spawned at
  // (0, 60) against a circular velocity of 116, i.e. already falling into the
  // star before the player touched anything.
  //
  // It is NOT indefinitely stable: unpiloted it survives ~695 s, about six
  // revolutions, and then takes an encounter. That is not a tuning failure and
  // should not be "fixed" by nudging the radius — 1750 and 1950 give 638 s and
  // 633 s, so this is a chaotic region rather than a near-miss, and a gap orbit
  // threading three stationary attractors has no business being stable forever.
  // Six revolutions is an order of magnitude more than any manoeuvre needs. The
  // outer gap at r = 3600 does hold for 1200 s+ if a quiet orbit is ever wanted
  // for testing, at the cost of a 300 s period.
  ship.x = 1850 * Math.cos(-0.6); ship.y = 1850 * Math.sin(-0.6); ship.z = 0;
  const r0  = Math.hypot(ship.x - star.x, ship.y - star.y);
  const vc0 = Math.sqrt(G * star.mass / r0);
  ship.vx = -(ship.y - star.y) / r0 * vc0;
  ship.vy =  (ship.x - star.x) / r0 * vc0;
  ship.vz = 0;
  // Point the nose prograde so W is a prograde burn from the first frame.
  ship.yaw = Math.atan2(ship.vx, -ship.vy);
  ship.pitch = 0;
  ship.fuel = FUEL_MAX;
  ship.dead = false;
  gameState = 'playing';
  deathTimer = 0;

  cam.x = ship.x;
  cam.y = ship.y;
  cam.z = ship.z;
  // Was 0.7, which frames ~570 world units — tighter than the ship's own orbit
  // and far tighter than the widened planet spacing, so the default view showed
  // empty space with no scale reference in it. 0.25 frames ~1600, which is the
  // orbit itself: the grid, the star and the inner planet are all on screen.
  cam.zoom = 0.25;
  camOrbitHome();
}

// ─── Physics ─────────────────────────────────────────────────────────────────
function shipOrientation() {
  // (sin(yaw)*cos(pitch), -cos(yaw)*cos(pitch), sin(pitch))
  const cp = Math.cos(ship.pitch);
  return {
    nx: Math.sin(ship.yaw) * cp,
    ny: -Math.cos(ship.yaw) * cp,
    nz: Math.sin(ship.pitch)
  };
}

function gravAccel(x, y, z) {
  let ax = 0, ay = 0, az = 0;
  for (const b of bodies) {
    const dx = b.x - x;
    const dy = b.y - y;
    const dz = b.z - z;
    const r2 = dx*dx + dy*dy + dz*dz;
    const r  = Math.sqrt(r2);
    if (r < 1) continue;
    const a  = G * b.mass / r2 / r;  // G*m/r^2 * (1/r) for direction unit vector
    ax += a * dx;
    ay += a * dy;
    az += a * dz;
  }
  return { ax, ay, az };
}

function updatePhysics(dt) {
  if (dt > 0.05) dt = 0.05;

  // Controls
  const boost = keys['ShiftLeft'] || keys['ShiftRight'];
  const thrusting = keys['KeyW'];
  const retro     = keys['KeyS'];
  const yawLeft   = keys['KeyA'];
  const yawRight  = keys['KeyD'];
  const pitchUp   = keys['KeyQ'];
  const pitchDown = keys['KeyE'];
  const levelOff  = keys['KeyX'];

  // Yaw / pitch
  if (yawLeft)   ship.yaw   -= YAW_RATE   * dt;
  if (yawRight)  ship.yaw   += YAW_RATE   * dt;
  if (pitchUp)   ship.pitch  = Math.min(PITCH_MAX,  ship.pitch + PITCH_RATE * dt);
  if (pitchDown) ship.pitch  = Math.max(-PITCH_MAX, ship.pitch - PITCH_RATE * dt);

  // Level off. The whole premise of the game is a predictable z=0 map plane, so
  // "put me back on it" needs to be a control and not an eyeballing exercise
  // against a two-digit readout. Held, at the same rate Q/E move pitch, so it
  // feels like the same control — and it lands exactly on zero rather than
  // dithering across it.
  if (levelOff && ship.pitch !== 0) {
    const dp = PITCH_RATE * dt;
    ship.pitch = Math.abs(ship.pitch) <= dp
      ? 0
      : ship.pitch - Math.sign(ship.pitch) * dp;
  }

  // Thrust
  if ((thrusting || retro) && ship.fuel > 0) {
    const tMult = boost ? BOOST_MULT : 1;
    const fMult = retro ? 0.4 : 1;
    const burnRate = boost ? FUEL_BOOST : FUEL_RATE;
    const { nx, ny, nz } = shipOrientation();
    const tForce = THRUST * tMult * fMult;

    ship.vx += nx * tForce * dt;
    ship.vy += ny * tForce * dt;
    ship.vz += nz * tForce * dt;

    ship.fuel = Math.max(0, ship.fuel - burnRate * tMult * dt);
  }

  // Gravity
  const { ax, ay, az } = gravAccel(ship.x, ship.y, ship.z);
  ship.vx += ax * dt;
  ship.vy += ay * dt;
  ship.vz += az * dt;

  // Integrate position
  ship.x += ship.vx * dt;
  ship.y += ship.vy * dt;
  ship.z += ship.vz * dt;

  // Collision check
  for (const b of bodies) {
    const dx = ship.x - b.x;
    const dy = ship.y - b.y;
    const dz = ship.z - b.z;
    const dist = Math.sqrt(dx*dx + dy*dy + dz*dz);
    const minDist = b.radius * DRAW_SCALE + SHIP_R;
    if (dist < minDist) {
      triggerDeath();
      return;
    }
  }

  // Fuel death countdown
  if (ship.fuel <= 0 && !ship.dead) {
    deathTimer += dt;
    if (deathTimer >= DEAD_DRIFT) {
      triggerDeath();
    }
  }

  // Camera follows ship
  cam.x += (ship.x - cam.x) * Math.min(1, 4 * dt);
  cam.y += (ship.y - cam.y) * Math.min(1, 4 * dt);
  cam.z += (ship.z - cam.z) * Math.min(1, 4 * dt);
}

function triggerDeath() {
  if (gameState !== 'dead') {
    gameState = 'dead';
    ship.dead = true;
  }
}

// ─── Trajectory preview (cheat mode) ────────────────────────────────────────
function computeTrajectory(steps, stepDt) {
  let px = ship.x, py = ship.y, pz = ship.z;
  let vx = ship.vx, vy = ship.vy, vz = ship.vz;
  const points = [];
  for (let i = 0; i < steps; i++) {
    const { ax, ay, az } = gravAccel(px, py, pz);
    vx += ax * stepDt;
    vy += ay * stepDt;
    vz += az * stepDt;
    px += vx * stepDt;
    py += vy * stepDt;
    pz += vz * stepDt;
    points.push({ x: px, y: py, z: pz });
  }
  return points;
}

// ─── Rendering helpers ───────────────────────────────────────────────────────
// Every projection returns the same shape:
//   cx, cy  canvas position
//   s       LOCAL scale at that point, px per world unit. In the orthographic
//           modes this is just cam.zoom everywhere; under perspective it falls
//           off with depth, which is what makes a radius or a line width recede.
//           Callers must use this instead of cam.zoom — that substitution is
//           most of what porting the camera consists of.
//   vis     false when the point is behind the near plane. Callers skip it.
function worldToCanvas(wx, wy, wz) {
  if (projMode !== 'persp') {
    const { sx, sy } = world2screen(wx, wy, wz);
    const { sx: cx0, sy: cy0 } = world2screen(cam.x, cam.y, cam.z);
    return {
      cx: (sx - cx0) * cam.zoom + W / 2,
      cy: (sy - cy0) * cam.zoom + H / 2,
      s: cam.zoom, depth: 0, vis: true
    };
  }
  const B = camBasis;
  const vx = wx - B.ex, vy = wy - B.ey, vz = wz - B.ez;
  const depth = vx*B.fx + vy*B.fy + vz*B.fz;
  if (depth < CAM_NEAR) {
    return { cx: 0, cy: 0, s: 0, depth, vis: false };
  }
  const f = B.focal * cam.zoom / depth;
  return {
    cx: W / 2 + f * (vx*B.rx + vy*B.ry + vz*B.rz),
    cy: H / 2 - f * (vx*B.ux + vy*B.uy + vz*B.uz),
    s: f, depth, vis: true
  };
}

// Painter's algorithm key. LARGER = NEARER the viewer; render ascending.
// The old key was `z + screen_y`, which is only meaningful under the oblique
// projection it was written for, and even there it conflated height with depth.
function depthKey(wx, wy, wz) {
  if (projMode === 'persp') return -( (wx - camBasis.ex) * camBasis.fx +
                                      (wy - camBasis.ey) * camBasis.fy +
                                      (wz - camBasis.ez) * camBasis.fz );
  if (projMode === 'iso')   return wx + wy + wz;
  // Oblique: the eye is at +z infinity looking down -z, so depth IS z. Ties
  // (and CLAUDE.md keeps nearly everything at z=0) break on screen y.
  return wz * 1e6 + wy;
}

// Screen-space direction of a world-space vector anchored at a point.
// drawShip and drawGravVectors previously rotated by ship.yaw in RAW SCREEN
// SPACE, which is only correct when screen == world — true in oblique, false in
// iso and false in perspective. Projecting both ends of a short world vector
// and measuring the angle between them is correct in all three.
function screenAngle(ox, oy, oz, dx, dy, dz, fallback) {
  const a = worldToCanvas(ox, oy, oz);
  const k = 60 / Math.max(cam.zoom, 0.01);   // world length, zoom-independent
  const b = worldToCanvas(ox + dx*k, oy + dy*k, oz + dz*k);
  if (!a.vis || !b.vis) return fallback || 0;
  const ddx = b.cx - a.cx, ddy = b.cy - a.cy;
  if (Math.hypot(ddx, ddy) < 1e-6) return fallback || 0;  // vector along the eye axis
  return Math.atan2(ddy, ddx);
}

// A black shadow on a #020818 page is a shadow nobody can see. The cue has to be
// drawn in light, not in darkness: a rim on the z=0 plane plus a tether up to the
// body. The tether is what actually sells height — the ellipse alone reads as
// decoration, because an offset you cannot trace to its owner is not an offset.
const SHADOW_UP   = '140,215,255';  // above the map plane: cool
const SHADOW_DOWN = '255,150,90';   // below the map plane: warm
const SHADOW_FULL = 1200;           // altitude at which fade/spread saturate

function drawDropShadow(wx, wy, wz, r, alpha) {
  const ground = worldToCanvas(wx, wy, 0);   // the plane position
  const body   = worldToCanvas(wx, wy, wz);  // where it is actually drawn
  if (!ground.vis || !body.vis) return;
  const hz     = Math.abs(wz);
  const t      = Math.min(1, hz / SHADOW_FULL);
  const rgb    = wz < 0 ? SHADOW_DOWN : SHADOW_UP;

  // Fade with altitude, as a real shadow does, but never all the way out.
  const fade   = alpha * (1 - 0.4 * t);
  // Spread with altitude, so the puddle reads distance and not only offset.
  const spread = r * (1 + 0.35 * t);

  ctx.save();

  // 1. Tether. Dashes are a fixed screen length, so the number of them is
  //    itself a read-out of how far off the plane the body sits.
  if (hz > 0.5) {
    ctx.beginPath();
    ctx.moveTo(body.cx, body.cy);
    ctx.lineTo(ground.cx, ground.cy);
    ctx.setLineDash([5, 4]);
    ctx.strokeStyle = 'rgba(' + rgb + ',' + (fade * 0.8).toFixed(3) + ')';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // 2. Puddle on the plane: faint fill, hard rim. The rim is the part that
  //    survives against the background; the fill alone does not.
  // Scale from the GROUND point, not the camera: under perspective the puddle
  // belongs to the plane and must recede with it.
  const rx = spread * ground.s;
  ctx.beginPath();
  ctx.ellipse(ground.cx, ground.cy, rx, rx * 0.45, 0, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(' + rgb + ',' + (fade * 0.10).toFixed(3) + ')';
  ctx.fill();
  ctx.strokeStyle = 'rgba(' + rgb + ',' + (fade * 0.65).toFixed(3) + ')';
  ctx.lineWidth = 1.25;
  ctx.stroke();

  // 3. Centre dot pins the exact plane position once the ellipse gets wide.
  ctx.beginPath();
  ctx.arc(ground.cx, ground.cy, Math.max(1, 1.6 * ground.s), 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(' + rgb + ',' + (fade * 0.9).toFixed(3) + ')';
  ctx.fill();

  ctx.restore();
}

function drawStar(b) {
  const { cx, cy, s, vis } = worldToCanvas(b.x, b.y, b.z);
  if (!vis) return;
  const r = Math.max(0.5, b.radius * DRAW_SCALE * s);

  // Glow
  const grd = ctx.createRadialGradient(cx, cy, r * 0.3, cx, cy, r * 2.8);
  grd.addColorStop(0, 'rgba(255,230,100,0.35)');
  grd.addColorStop(1, 'rgba(255,180,0,0)');
  ctx.beginPath();
  ctx.arc(cx, cy, r * 2.8, 0, Math.PI * 2);
  ctx.fillStyle = grd;
  ctx.fill();

  // Core
  const core = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
  core.addColorStop(0, '#fff8e0');
  core.addColorStop(0.5, b.color);
  core.addColorStop(1, '#c8820a');
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fillStyle = core;
  ctx.fill();
}

function drawPlanet(b) {
  const { cx, cy, s, vis } = worldToCanvas(b.x, b.y, b.z);
  if (!vis) return;
  const r = Math.max(0.5, b.radius * DRAW_SCALE * s);

  // Dim slightly if behind z=0
  const dimAlpha = b.z > 0 ? 1.0 : 0.75;
  ctx.save();
  ctx.globalAlpha = dimAlpha;

  const grd = ctx.createRadialGradient(cx - r*0.3, cy - r*0.3, r*0.1, cx, cy, r);
  grd.addColorStop(0, '#ffffff44');
  grd.addColorStop(0.4, b.color);
  grd.addColorStop(1, '#00000088');
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fillStyle = grd;
  ctx.fill();
  ctx.restore();
}

function drawShip() {
  const { cx, cy, s, vis } = worldToCanvas(ship.x, ship.y, ship.z);
  if (!vis) return;
  // Floor the sprite size: at a wide zoom the ship is the one thing that must
  // stay findable, and unlike a planet it has no glow to locate it by.
  const sz = Math.max(5, 18 * s);

  // The sprite is drawn nose-up (toward -y on screen), so rotate by the
  // projected heading plus a quarter turn. Previously this was rotate(ship.yaw)
  // — world yaw applied directly to the canvas — which pointed the ship wrong
  // in every projection but oblique, and ignored pitch entirely.
  const { nx, ny, nz } = shipOrientation();
  const heading = screenAngle(ship.x, ship.y, ship.z, nx, ny, nz, -Math.PI/2);

  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(heading + Math.PI / 2);

  // Body
  ctx.beginPath();
  ctx.moveTo(0, -sz);           // nose
  ctx.lineTo(sz * 0.5, sz * 0.6);
  ctx.lineTo(0, sz * 0.3);
  ctx.lineTo(-sz * 0.5, sz * 0.6);
  ctx.closePath();
  ctx.fillStyle = '#c8e8ff';
  ctx.strokeStyle = '#88bbff';
  ctx.lineWidth = 1.5;
  ctx.fill();
  ctx.stroke();

  // Pitch indicator arc
  const arcR = sz * 0.85;
  ctx.beginPath();
  ctx.arc(0, 0, arcR, -Math.PI/2, -Math.PI/2 + ship.pitch, ship.pitch < 0);
  ctx.strokeStyle = ship.pitch > 0 ? '#00ffcc' : '#ff8844';
  ctx.lineWidth = 2;
  ctx.stroke();

  // Thrust flame
  const thrusting = keys['KeyW'] || keys['KeyS'];
  if (thrusting && ship.fuel > 0) {
    const boost = keys['ShiftLeft'] || keys['ShiftRight'];
    const flameLen = boost ? sz * 1.8 : sz * 1.1;
    const flameW   = sz * 0.25;
    ctx.beginPath();
    ctx.moveTo(-flameW, sz * 0.3);
    ctx.lineTo(0, sz * 0.3 + flameLen + (Math.random() - 0.5) * sz * 0.4);
    ctx.lineTo(flameW, sz * 0.3);
    ctx.closePath();
    ctx.fillStyle = boost ? 'rgba(80,140,255,0.85)' : 'rgba(255,160,40,0.8)';
    ctx.fill();
  }

  ctx.restore();
}

// ─── Reference grid on the z=0 plane ────────────────────────────────────────
// Floating bodies on black have nothing to be seen against. The grid IS the map
// plane: it is the surface every drop shadow lands on, and without it the shadow
// offset is the only depth information on screen.
//
// The grid is also the clearest readout of what each projection does, which is
// why it was the thing that settled the argument:
//   oblique  leaves z=0 untouched (sx=wx, sy=wy), so the plane draws as a
//            FACE-ON square grid. Depth is carried entirely by displacement off
//            the grid and never by the grid itself.
//   iso      rotates the plane into diamonds, but still never converges.
//   persp    the plane recedes. Cell spacing shrinks with distance, which is
//            the cue neither orthographic mode can produce at any quality of
//            shadow, because orthographic projections have no vanishing point.
const GRID_STEPS = [200, 400, 800, 1600, 3200, 6400, 12800];
let showGrid = true;

// The coarsest spacing that still keeps lines ~28px apart on screen. Shared
// with the HUD, which reports it as a scale legend.
function gridStep() {
  for (const g of GRID_STEPS) if (g * cam.zoom >= 28) return g;
  return GRID_STEPS[GRID_STEPS.length - 1];
}

function drawGrid() {
  if (!showGrid) return;

  const step = gridStep();

  // Enough half-extent to cover the viewport in either projection, capped so a
  // wide zoom-out cannot turn this into thousands of strokes.
  const reach = Math.hypot(W, H) / cam.zoom;
  const n = Math.min(70, Math.ceil(reach / step));
  const gx0 = Math.round(cam.x / step) * step;
  const gy0 = Math.round(cam.y / step) * step;
  const span = n * step;

  ctx.save();
  ctx.lineWidth = 1;

  // Drawn as a polyline rather than a single segment. A straight world line
  // stays straight under perspective, so the subdivision is not for curvature —
  // it is so that a line running past the near plane is broken at the clip
  // instead of being joined across it, which draws a stroke clean across the
  // viewport.
  const SEGS = projMode === 'persp' ? 8 : 1;
  const line = (ax, ay, bx, by, style) => {
    ctx.strokeStyle = style;
    ctx.beginPath();
    let pen = false;
    for (let k = 0; k <= SEGS; k++) {
      const t = k / SEGS;
      const pt = worldToCanvas(ax + (bx - ax) * t, ay + (by - ay) * t, 0);
      if (!pt.vis) { pen = false; continue; }
      if (pen) ctx.lineTo(pt.cx, pt.cy);
      else { ctx.moveTo(pt.cx, pt.cy); pen = true; }
    }
    ctx.stroke();
  };

  for (let i = -n; i <= n; i++) {
    const gx = gx0 + i * step;
    const gy = gy0 + i * step;
    const majX = Math.round(gx / step) % 5 === 0;
    const majY = Math.round(gy / step) % 5 === 0;
    line(gx, gy0 - span, gx, gy0 + span,
         gx === 0 ? 'rgba(120,200,255,0.34)'
                  : 'rgba(90,140,200,' + (majX ? 0.15 : 0.07) + ')');
    line(gx0 - span, gy, gx0 + span, gy,
         gy === 0 ? 'rgba(120,200,255,0.34)'
                  : 'rgba(90,140,200,' + (majY ? 0.15 : 0.07) + ')');
  }

  ctx.restore();
}

// Background stars live in WORLD space, tiled. They were generated at
// `Math.random() * W` — screen coordinates, fixed pixels, camera-independent —
// so the starfield was glued to the monitor and flying produced no background
// motion whatsoever. Motion parallax is the cheapest depth cue there is and it
// was absent.
//
// Tiled rather than placed once: the field wraps into a cube re-centred on the
// camera each frame, so it is effectively infinite for a few hundred points and
// the ship can never fly out of it. Two layers at different z spreads give
// near-field points that stream past and far-field points that barely move.
const STAR_TILE = 9000;    // world units; the wrap period
const STAR_N    = 460;

function wrapTo(v, c, period) {
  return c + ((((v - c) % period) + period * 1.5) % period) - period / 2;
}

function drawBackground() {
  ctx.fillStyle = '#020818';
  ctx.fillRect(0, 0, W, H);

  if (!drawBackground._stars) {
    drawBackground._stars = Array.from({ length: STAR_N }, () => ({
      x: (Math.random() - 0.5) * STAR_TILE,
      y: (Math.random() - 0.5) * STAR_TILE,
      z: (Math.random() - 0.5) * 5000,
      r: Math.random() * 1.1 + 0.35,
      a: Math.random() * 0.35 + 0.25
    }));
  }

  for (const st of drawBackground._stars) {
    const wx = wrapTo(st.x, cam.x, STAR_TILE);
    const wy = wrapTo(st.y, cam.y, STAR_TILE);
    const pt = worldToCanvas(wx, wy, st.z);
    if (!pt.vis) continue;
    if (pt.cx < -8 || pt.cx > W + 8 || pt.cy < -8 || pt.cy > H + 8) continue;
    // Size is clamped hard: a point that wraps in close to the eye would
    // otherwise bloom into a disc, which reads as a nearby object rather than
    // as a star.
    const r = Math.min(1.8, Math.max(0.35, st.r * (projMode === 'persp'
      ? pt.s / Math.max(cam.zoom, 1e-3) : 1)));
    ctx.fillStyle = 'rgba(200,220,255,' + st.a.toFixed(2) + ')';
    ctx.beginPath();
    ctx.arc(pt.cx, pt.cy, r, 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawTrajectory() {
  if (!cheatMode) return;
  const traj = computeTrajectory(300, 0.12);
  ctx.save();
  ctx.lineWidth = 1.5;
  for (let i = 1; i < traj.length; i++) {
    const a = traj[i - 1];
    const b = traj[i];
    const pa = worldToCanvas(a.x, a.y, a.z);
    const pb = worldToCanvas(b.x, b.y, b.z);
    if (!pa.vis || !pb.vis) continue;
    const { cx: ax, cy: ay } = pa;
    const { cx: bx, cy: by } = pb;
    const alpha = 1 - i / traj.length;
    ctx.strokeStyle = `rgba(0,255,200,${alpha * 0.7})`;
    ctx.beginPath();
    ctx.moveTo(ax, ay);
    ctx.lineTo(bx, by);
    ctx.stroke();
  }
  ctx.restore();
}

function drawGravVectors() {
  if (!cheatMode) return;
  const { cx, cy, s, vis } = worldToCanvas(ship.x, ship.y, ship.z);
  if (!vis) return;
  // Was atan2(ay, ax) in raw screen space, with az DISCARDED — so in a game
  // whose premise is the third axis, the gravity readout was the 2D one and
  // silently lied whenever the dominant pull was out of plane.
  const { ax, ay, az } = gravAccel(ship.x, ship.y, ship.z);
  const mag3 = Math.hypot(ax, ay, az);
  if (mag3 < 1e-9) return;
  const angle = screenAngle(ship.x, ship.y, ship.z, ax/mag3, ay/mag3, az/mag3, 0);
  const len = mag3 * 200 * s;
  ctx.save();
  ctx.strokeStyle = 'rgba(255,80,80,0.7)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(cx, cy);
  ctx.lineTo(cx + Math.cos(angle) * len, cy + Math.sin(angle) * len);
  ctx.stroke();
  ctx.restore();
}

function drawHUD() {
  const pad = 18;
  const barW = 200, barH = 14;

  // Fuel bar
  const fuelPct = ship.fuel / FUEL_MAX;
  ctx.fillStyle = '#1a2240';
  ctx.fillRect(pad, pad, barW, barH);
  const fuelColor = fuelPct > 0.4 ? '#22ee88' : fuelPct > 0.15 ? '#eecc22' : '#ee3322';
  ctx.fillStyle = fuelColor;
  ctx.fillRect(pad, pad, barW * fuelPct, barH);
  ctx.strokeStyle = '#334466';
  ctx.lineWidth = 1;
  ctx.strokeRect(pad, pad, barW, barH);
  ctx.fillStyle = '#aabbcc';
  ctx.font = '11px monospace';
  ctx.fillText('FUEL', pad + 4, pad + barH - 2);

  // Fuel-empty warning
  if (ship.fuel <= 0) {
    const t = Math.floor(DEAD_DRIFT - deathTimer);
    ctx.fillStyle = `rgba(255,60,60,${0.5 + 0.5 * Math.sin(Date.now() / 200)})`;
    ctx.font = 'bold 16px monospace';
    ctx.fillText(`FUEL EMPTY — DEATH IN ${Math.max(0,t)}s`, pad, pad + barH + 20);
  }

  // ── Top-left readout column ────────────────────────────────────────────
  // One advancing cursor, not hand-placed y constants. Those have now collided
  // twice: the grid legend was drawn 4px from the `Q/E pitch` hint and painted
  // over it, hiding a documented control; and the fuel-empty banner shifted
  // SPD to y=76 and PITCH to y=92, straight through the legend at 84 and the
  // projection note at 96 — a collision that only appeared once you ran out of
  // fuel, which is exactly when you are not studying the HUD. Every line in
  // this column now goes through `line()` and cannot overlap by construction.
  let hudY = pad + barH + (ship.fuel <= 0 ? 44 : 20);
  const line = (text, color, size) => {
    ctx.fillStyle = color;
    ctx.font = (size || 11) + 'px monospace';
    ctx.fillText(text, pad, hudY);
    hudY += (size || 11) + 5;
  };

  const spd = Math.sqrt(ship.vx**2 + ship.vy**2 + ship.vz**2);
  line(`SPD ${spd.toFixed(0)}`, '#667799');
  line(`PITCH ${(ship.pitch * 180 / Math.PI).toFixed(1)}°`, '#88aacc');
  line(`GRID ${gridStep()}u  z=0  [${projMode}]`, 'rgba(100,140,190,0.6)', 10);
  if (projMode === 'persp') {
    // az is unbounded, so normalise for display only.
    const azDeg = ((camOrbit.az * 180 / Math.PI) % 360 + 360) % 360;
    const home = Math.abs(camOrbit.azT - CAM_AZ_HOME) < 1e-6 &&
                 Math.abs(camOrbit.elT - CAM_EL_HOME) < 1e-6;
    line(`CAM az ${azDeg.toFixed(0)}°  el ${(camOrbit.el * 180 / Math.PI).toFixed(0)}°`
         + (home ? '' : '  [Home]'),
         home ? 'rgba(100,140,190,0.6)' : 'rgba(120,220,255,0.75)', 10);
  } else {
    line('orthographic - no recession, no rotation  [P]', 'rgba(255,170,90,0.55)', 10);
  }

  // Cheat mode label
  if (cheatMode) {
    ctx.fillStyle = 'rgba(0,255,200,0.6)';
    ctx.font = '11px monospace';
    ctx.fillText('CHEAT MODE', W - 100, H - 12);
  }

  // Version
  ctx.fillStyle = '#334455';
  ctx.font = '10px monospace';
  ctx.fillText(window.GAME_VER || 'v0.0.1', W - 50, H - 6);

  // Controls hint (bottom left)
  ctx.fillStyle = '#334466';
  ctx.font = '10px monospace';
  const hints = ['W/S thrust', 'A/D yaw', 'Q/E pitch', 'X level off', 'Shift boost',
                 '←/→ orbit cam', '↑/↓ cam height', 'Home reset cam', '-/= zoom',
                 'G grid', 'P persp/obliq/iso', '` cheat', 'R restart', 'Esc pause'];
  hints.forEach((h, i) => ctx.fillText(h, pad, H - pad - (hints.length - 1 - i) * 14));
}

function drawDeadScreen() {
  ctx.fillStyle = 'rgba(0,0,0,0.55)';
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#ff4444';
  ctx.font = 'bold 36px monospace';
  ctx.textAlign = 'center';
  ctx.fillText('SHIP DESTROYED', W / 2, H / 2 - 20);
  ctx.fillStyle = '#aabbcc';
  ctx.font = '18px monospace';
  ctx.fillText('Press R to restart', W / 2, H / 2 + 20);
  ctx.textAlign = 'left';
}

function drawPausedScreen() {
  ctx.fillStyle = 'rgba(0,0,0,0.4)';
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#aaccff';
  ctx.font = 'bold 28px monospace';
  ctx.textAlign = 'center';
  ctx.fillText('PAUSED', W / 2, H / 2);
  ctx.fillStyle = '#667799';
  ctx.font = '16px monospace';
  ctx.fillText('Press Esc to resume', W / 2, H / 2 + 30);
  ctx.textAlign = 'left';
}

// ─── Main render loop ────────────────────────────────────────────────────────
function render(timestamp) {
  const dt = Math.min((timestamp - lastTime) / 1000, 0.05);
  lastTime = timestamp;

  if (gameState === 'playing') {
    updatePhysics(dt);
  }

  // Camera orbit is driven here rather than in updatePhysics, which does not
  // run while paused — looking around a frozen scene is exactly when you want
  // to, and it costs nothing to allow.
  updateCameraOrbit(dt);

  // The eye follows cam, which lerps toward the ship, so the basis is stale by
  // one frame unless it is rebuilt here — after updatePhysics, before any draw.
  updateCamBasis();

  drawBackground();

  // The z=0 reference plane, under everything else.
  drawGrid();

  // Painter's algorithm: far to near, by a key that is correct per projection.
  const sorted = [...bodies].sort(
    (a, b) => depthKey(a.x, a.y, a.z) - depthKey(b.x, b.y, b.z));

  // Drop shadows (z=0 plane). Drawn for EVERY body, including the ones at z=0 —
  // CLAUDE.md keeps stars and planets on the plane, so a `z !== 0` guard meant
  // almost nothing got a shadow and the few that did had no on-plane neighbours
  // to be compared against. At z=0 the puddle simply coincides with the body,
  // which is correct and is itself the cue for "this one is on the plane".
  for (const b of sorted) {
    drawDropShadow(b.x, b.y, b.z, b.radius * DRAW_SCALE, 0.7);
  }
  drawDropShadow(ship.x, ship.y, ship.z, SHIP_R * 1.4, 0.85);

  // Bodies
  for (const b of sorted) {
    if (b === star) drawStar(b);
    else drawPlanet(b);
  }

  // Ship (if not dead, still draw during dead animation)
  if (!ship.dead) drawShip();

  // Cheat overlays
  drawTrajectory();
  drawGravVectors();

  // HUD
  drawHUD();

  if (gameState === 'dead')   drawDeadScreen();
  if (gameState === 'paused') drawPausedScreen();

  requestAnimationFrame(render);
}

// ─── Input ───────────────────────────────────────────────────────────────────
function onKeyDown(e) {
  keys[e.code] = true;

  if (e.code === 'Backquote') {
    cheatMode = !cheatMode;
  }
  if (e.code === 'KeyG') {
    showGrid = !showGrid;
  }
  if (e.code === 'KeyP') {
    const order = ['persp', 'oblique', 'iso'];
    projMode = order[(order.indexOf(projMode) + 1) % order.length];
  }
  if (e.code === 'KeyR') {
    initWorld();
  }
  if (e.code === 'Escape') {
    if (gameState === 'playing') gameState = 'paused';
    else if (gameState === 'paused') gameState = 'playing';
  }
  if (e.code === 'Minus') cam.zoom = Math.max(0.15, cam.zoom * 0.85);
  if (e.code === 'Equal') cam.zoom = Math.min(3.0,  cam.zoom * 1.18);

  // Azimuth is discrete, so it steps on the keydown and deliberately ignores
  // the OS auto-repeat — holding an arrow at ~30 repeats/s would spin the view
  // uncontrollably. One press, one 45 deg step. Elevation is continuous and is
  // read from `keys` in updateCameraOrbit instead.
  if (cameraCanRotate() && !e.repeat) {
    if (e.code === 'ArrowLeft')  camOrbit.azT -= CAM_AZ_STEP;
    if (e.code === 'ArrowRight') camOrbit.azT += CAM_AZ_STEP;
  }
  if (e.code === 'Home') camOrbitHome();

  // Prevent scroll
  if (['Space','ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Home'].includes(e.code)) {
    e.preventDefault();
  }
}

function onKeyUp(e) {
  keys[e.code] = false;
}

// ─── Init ────────────────────────────────────────────────────────────────────
function init() {
  canvas = document.getElementById('gameCanvas');
  ctx    = canvas.getContext('2d');

  function resize() {
    W = canvas.width  = window.innerWidth;
    H = canvas.height = window.innerHeight;
  }
  window.addEventListener('resize', resize);
  resize();

  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup',   onKeyUp);

  initWorld();
  lastTime = performance.now();
  requestAnimationFrame(render);
}

window.addEventListener('load', init);
