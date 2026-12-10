// Every rule and physics constant of the simulator lives here.
// Values marked "verified" follow the research in docs/RESEARCH.md; the rest are
// our own choices (the original game's numbers are not published).

export const DEFAULT_CONFIG = Object.freeze({
  dt: 1 / 60,                 // fixed simulation step (s)

  // Maze
  cellSize: 60,               // corridors ≈ 2.3 tank widths (verified: "almost 2 tanks wide")
  wallHalf: 2,                // walls are 4 units thick
  extraOpenings: 0.25,        // fraction of interior walls removed after the spanning tree (loops)

  // Tanks
  tankRadius: 12,             // circular collision shape (simplification of the rectangle)
  tankSpeed: 80,              // forward speed (units/s), no acceleration
  tankReverseSpeed: 60,       // reverse speed
  tankTurnRate: 3.6,          // rad/s
  maxBullets: 5,              // verified: 5 bullets on screen per tank
  fireCooldown: 0.1,          // s between shots

  // Bullets
  bulletRadius: 2.5,
  bulletSpeed: 130,           // ≈1.6× tank speed
  bulletLife: 8,              // s (sources disagree: 7–8 s, 20 s, "a few seconds")
  maxBouncesPerStep: 16,      // safety bound for the reflection loop

  // Rounds
  roundTimeLimit: 60,         // s, then a draw (benchmark safeguard)
  postDeathGrace: 1.0,        // s; if the survivor dies in this window the round is a draw

  // Power-ups
  powerups: true,
  powerupFirstSpawn: [3, 10], // s range for the first box
  powerupInterval: [6, 12],   // s range between boxes
  powerupMaxOnMap: 2,
  powerupPickupRadius: 10,
  powerupTypes: ['laser', 'shotgun', 'double', 'homing', 'shield'],

  laserRange: 700,            // laser beam length with bounces (instant)
  laserFreeze: 0.3,           // tank cannot move after firing a laser (verified: "split second")
  shotgunShots: 3,            // verified: 3 shots
  shotgunPellets: 20,         // verified: ~20 pellets
  shotgunSpread: 0.35,        // rad half-angle
  shotgunSpeed: 180,
  shotgunLife: 0.7,
  doubleShots: 10,            // verified: 10 shots, shorter range
  doubleLife: 4,
  homingSpeed: 120,
  homingDelay: 2,             // verified: homes after ~2 s
  homingLife: 9,
  homingTurnRate: 2.6,        // rad/s steering
  shieldDuration: 6,          // verified: 6 s

  // Classic-era weapons (see docs/RESEARCH.md §8). Behaviour follows the
  // published descriptions; the numbers are our own choices.
  gatlingShots: 24,           // "many bullets within a small duration" while held
  gatlingInterval: 0.06,
  gatlingSpread: 0.07,        // rad, random jitter per bullet
  gatlingSpeed: 150,
  gatlingLife: 3,
  gatlingRadius: 2,
  fragSpeed: 110,             // bomb: bounces, detonated by pressing fire again
  fragLife: 4,                // "if you wait too long, it will automatically detonate"
  fragRadius: 4,
  fragArm: 0.3,               // earliest manual detonation (s after launch)
  fragShards: 18,
  fragShardSpeed: 220,
  fragShardLife: 0.45,
  deathrayCharge: 0.5,        // tank is locked while it charges, then fires
  deathrayHalfWidth: 4,       // passes through interior walls, stops at the border
  rcSpeed: 115,               // remote-controlled missile: steered with the turn
  rcLife: 7,                  // keys; the tank cannot move while steering
  rcTurnRate: 3.2,
  rcRadius: 4,
  mineCount: 3,               // booby traps: invisible to others once armed;
  mineArm: 1.0,               // trigger when driven over, explode when the
  mineRadius: 6,              // tank leaves (or after mineMaxHold)
  mineMaxHold: 3,
  mineShards: 16,
  mineShardSpeed: 200,
  mineShardLife: 0.4,
});

export function makeConfig(overrides = {}) {
  return Object.freeze({ ...DEFAULT_CONFIG, ...overrides });
}
