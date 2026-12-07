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
let projMode = 'oblique';   // 'oblique' (CLAUDE.md spec) | 'iso' (true isometric)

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
function applyCamera() {
  ctx.translate(W / 2, H / 2);
  ctx.scale(cam.zoom, cam.zoom);
  ctx.translate(-cam.x, -cam.y);
}

function worldToCanvas(wx, wy, wz) {
  const { sx, sy }    = world2screen(wx, wy, wz);
  const { sx: cx0, sy: cy0 } = world2screen(cam.x, cam.y, cam.z);
  return {
    cx: (sx - cx0) * cam.zoom + W / 2,
    cy: (sy - cy0) * cam.zoom + H / 2
  };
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
  const rx = spread * cam.zoom;
  ctx.beginPath();
  ctx.ellipse(ground.cx, ground.cy, rx, rx * 0.45, 0, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(' + rgb + ',' + (fade * 0.10).toFixed(3) + ')';
  ctx.fill();
  ctx.strokeStyle = 'rgba(' + rgb + ',' + (fade * 0.65).toFixed(3) + ')';
  ctx.lineWidth = 1.25;
  ctx.stroke();

  // 3. Centre dot pins the exact plane position once the ellipse gets wide.
  ctx.beginPath();
  ctx.arc(ground.cx, ground.cy, Math.max(1, 1.6 * cam.zoom), 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(' + rgb + ',' + (fade * 0.9).toFixed(3) + ')';
  ctx.fill();

  ctx.restore();
}

function drawStar(b) {
  const { cx, cy } = worldToCanvas(b.x, b.y, b.z);
  const r = b.radius * DRAW_SCALE * cam.zoom;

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
  const { cx, cy } = worldToCanvas(b.x, b.y, b.z);
  const r = b.radius * DRAW_SCALE * cam.zoom;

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
  const { cx, cy } = worldToCanvas(ship.x, ship.y, ship.z);
  const sz = 18 * cam.zoom;

  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(ship.yaw);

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
// Note what this projection does to it. world2screen leaves z=0 untouched
// (sx = wx, sy = wy), so the ground plane draws as a face-on square grid, not a
// receding one. That is inherent to the oblique projection CLAUDE.md specifies:
// the plane is undistorted and ONLY off-plane things get sheared. Depth here is
// carried entirely by displacement off the grid, never by the grid itself.
const GRID_STEPS = [200, 400, 800, 1600, 3200, 6400, 12800];
let showGrid = true;

function drawGrid() {
  if (!showGrid) return;

  // Pick the coarsest spacing that still keeps lines ~28px apart on screen.
  let step = GRID_STEPS[GRID_STEPS.length - 1];
  for (const g of GRID_STEPS) {
    if (g * cam.zoom >= 28) { step = g; break; }
  }

  // Enough half-extent to cover the viewport in either projection, capped so a
  // wide zoom-out cannot turn this into thousands of strokes.
  const reach = Math.hypot(W, H) / cam.zoom;
  const n = Math.min(70, Math.ceil(reach / step));
  const gx0 = Math.round(cam.x / step) * step;
  const gy0 = Math.round(cam.y / step) * step;
  const span = n * step;

  ctx.save();
  ctx.lineWidth = 1;

  const line = (ax, ay, bx, by, axis) => {
    const a = worldToCanvas(ax, ay, 0);
    const b = worldToCanvas(bx, by, 0);
    ctx.beginPath();
    ctx.moveTo(a.cx, a.cy);
    ctx.lineTo(b.cx, b.cy);
    ctx.strokeStyle = axis;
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

  // Scale legend, so the grid is a ruler and not just texture. It goes in the
  // top-left readout column: the bottom-left hint list grows as controls are
  // added, and anything parked near it eventually lands on top of a control.
  ctx.fillStyle = 'rgba(100,140,190,0.6)';
  ctx.font = '10px monospace';
  ctx.fillText('GRID ' + step + 'u  z=0  [' + projMode + ']', 18, 84);
  ctx.restore();
}

function drawBackground() {
  ctx.fillStyle = '#020818';
  ctx.fillRect(0, 0, W, H);

  // Static background stars
  ctx.fillStyle = 'rgba(200,220,255,0.6)';
  // Use seeded positions stored on first draw
  if (!drawBackground._stars) {
    drawBackground._stars = Array.from({ length: 200 }, () => ({
      x: Math.random() * W,
      y: Math.random() * H,
      r: Math.random() * 1.2 + 0.3
    }));
  }
  for (const s of drawBackground._stars) {
    ctx.beginPath();
    ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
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
    const { cx: ax, cy: ay } = worldToCanvas(a.x, a.y, a.z);
    const { cx: bx, cy: by } = worldToCanvas(b.x, b.y, b.z);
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
  const { cx, cy } = worldToCanvas(ship.x, ship.y, ship.z);
  const { ax, ay } = gravAccel(ship.x, ship.y, ship.z);
  const mag = Math.sqrt(ax*ax + ay*ay) * 200;
  const angle = Math.atan2(ay, ax);
  ctx.save();
  ctx.strokeStyle = 'rgba(255,80,80,0.7)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(cx, cy);
  ctx.lineTo(cx + Math.cos(angle) * mag * cam.zoom,
             cy + Math.sin(angle) * mag * cam.zoom);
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

  // Speed
  const spd = Math.sqrt(ship.vx**2 + ship.vy**2 + ship.vz**2);
  ctx.fillStyle = '#667799';
  ctx.font = '11px monospace';
  ctx.fillText(`SPD ${spd.toFixed(0)}`, pad, pad + barH + (ship.fuel <= 0 ? 44 : 20));

  // Pitch indicator
  ctx.fillStyle = '#88aacc';
  const pitchPct = ship.pitch / PITCH_MAX;
  ctx.fillText(`PITCH ${(ship.pitch * 180 / Math.PI).toFixed(1)}°`, pad, pad + barH + (ship.fuel <= 0 ? 60 : 36));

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
  const hints = ['W/S thrust', 'A/D yaw', 'Q/E pitch', 'X level off', 'Shift boost', '-/= zoom', 'G grid', 'P projection', '` cheat', 'R restart', 'Esc pause'];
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

  // Draw background (no camera transform)
  drawBackground();

  // The z=0 reference plane, under everything else.
  drawGrid();

  // Sort bodies by z + screen_y (painter's algorithm)
  const sorted = [...bodies].sort((a, b) => {
    const sa = world2screen(a.x, a.y, a.z);
    const sb = world2screen(b.x, b.y, b.z);
    return (a.z + sa.sy) - (b.z + sb.sy);
  });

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
    projMode = projMode === 'iso' ? 'oblique' : 'iso';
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

  // Prevent scroll on space/arrows
  if (['Space','ArrowUp','ArrowDown'].includes(e.code)) e.preventDefault();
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
