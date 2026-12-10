// Exact geometry for circles moving among axis-aligned wall rectangles.
// A circle of radius r against a rectangle is a ray against the rectangle grown
// by r with rounded corners (two grown slabs + four corner circles).

const EPS = 1e-9;

// Ray (px,py)+t(dx,dy), t in [0,maxT], against an axis-aligned box.
// Returns entry {t,nx,ny} or null. If the ray starts inside, returns t=0 with
// the least-penetration face normal, but only when moving into that face.
function rayBox(px, py, dx, dy, maxT, x0, y0, x1, y1, out) {
  let tEnter = -Infinity, tExit = Infinity, nx = 0, ny = 0;
  if (Math.abs(dx) < EPS) {
    if (px <= x0 || px >= x1) return false;
  } else {
    let t0 = (x0 - px) / dx, t1 = (x1 - px) / dx, n = -1;
    if (t0 > t1) { const tmp = t0; t0 = t1; t1 = tmp; n = 1; }
    if (t0 > tEnter) { tEnter = t0; nx = n; ny = 0; }
    if (t1 < tExit) tExit = t1;
  }
  if (Math.abs(dy) < EPS) {
    if (py <= y0 || py >= y1) return false;
  } else {
    let t0 = (y0 - py) / dy, t1 = (y1 - py) / dy, n = -1;
    if (t0 > t1) { const tmp = t0; t0 = t1; t1 = tmp; n = 1; }
    if (t0 > tEnter) { tEnter = t0; nx = 0; ny = n; }
    if (t1 < tExit) tExit = t1;
  }
  if (tEnter > tExit || tExit <= EPS || tEnter > maxT) return false;
  if (tEnter >= -EPS) {
    out.t = Math.max(0, tEnter); out.nx = nx; out.ny = ny;
    return true;
  }
  // Started inside: push out along the face of least penetration.
  const pen = [px - x0, x1 - px, py - y0, y1 - py];
  let k = 0;
  for (let i = 1; i < 4; i++) if (pen[i] < pen[k]) k = i;
  const nrm = [[-1, 0], [1, 0], [0, -1], [0, 1]][k];
  if (dx * nrm[0] + dy * nrm[1] >= 0) return false;
  out.t = 0; out.nx = nrm[0]; out.ny = nrm[1];
  return true;
}

function rayCircle(px, py, dx, dy, maxT, cx, cy, r, out) {
  const fx = px - cx, fy = py - cy;
  const a = dx * dx + dy * dy;
  if (a < EPS) return false;
  const b = fx * dx + fy * dy;
  const c = fx * fx + fy * fy - r * r;
  if (c < 0) return false;          // inside the corner circle: slabs handle it
  if (b >= 0) return false;         // moving away
  const disc = b * b - a * c;
  if (disc < 0) return false;
  const t = (-b - Math.sqrt(disc)) / a;
  if (t < -EPS || t > maxT) return false;
  const hx = fx + t * dx, hy = fy + t * dy;
  const len = Math.hypot(hx, hy) || 1;
  out.t = Math.max(0, t); out.nx = hx / len; out.ny = hy / len;
  return true;
}

const tmp = { t: 0, nx: 0, ny: 0 };

// First contact of a circle (radius r) moving along (dx,dy) for t in [0,maxT]
// with a rectangle {x0,y0,x1,y1}. Writes into out and returns true on hit.
export function sweepCircleRect(px, py, dx, dy, maxT, rect, r, out) {
  let best = Infinity, bnx = 0, bny = 0;
  const { x0, y0, x1, y1 } = rect;
  if (rayBox(px, py, dx, dy, maxT, x0 - r, y0, x1 + r, y1, tmp) && tmp.t < best) { best = tmp.t; bnx = tmp.nx; bny = tmp.ny; }
  if (rayBox(px, py, dx, dy, maxT, x0, y0 - r, x1, y1 + r, tmp) && tmp.t < best) { best = tmp.t; bnx = tmp.nx; bny = tmp.ny; }
  if (r > 0) {
    if (rayCircle(px, py, dx, dy, maxT, x0, y0, r, tmp) && tmp.t < best) { best = tmp.t; bnx = tmp.nx; bny = tmp.ny; }
    if (rayCircle(px, py, dx, dy, maxT, x1, y0, r, tmp) && tmp.t < best) { best = tmp.t; bnx = tmp.nx; bny = tmp.ny; }
    if (rayCircle(px, py, dx, dy, maxT, x0, y1, r, tmp) && tmp.t < best) { best = tmp.t; bnx = tmp.nx; bny = tmp.ny; }
    if (rayCircle(px, py, dx, dy, maxT, x1, y1, r, tmp) && tmp.t < best) { best = tmp.t; bnx = tmp.nx; bny = tmp.ny; }
  }
  if (best === Infinity) return false;
  out.t = best; out.nx = bnx; out.ny = bny;
  return true;
}

const hit = { t: 0, nx: 0, ny: 0 };

// First wall contact along a sweep; returns {t,nx,ny,wall} or null.
export function sweepWalls(px, py, dx, dy, maxT, walls, r, out = {}) {
  const ex = dx * maxT, ey = dy * maxT;
  const bx0 = Math.min(px, px + ex) - r, bx1 = Math.max(px, px + ex) + r;
  const by0 = Math.min(py, py + ey) - r, by1 = Math.max(py, py + ey) + r;
  let best = Infinity, w = -1, nx = 0, ny = 0;
  for (let i = 0; i < walls.length; i++) {
    const R = walls[i];
    if (R.x1 < bx0 || R.x0 > bx1 || R.y1 < by0 || R.y0 > by1) continue;
    if (sweepCircleRect(px, py, dx, dy, Math.min(maxT, best), R, r, hit) && hit.t < best) {
      best = hit.t; w = i; nx = hit.nx; ny = hit.ny;
    }
  }
  if (w < 0) return null;
  out.t = best; out.nx = nx; out.ny = ny; out.wall = w;
  return out;
}

// Advance a moving circle by time T with mirror reflections.
// p = {x,y,vx,vy}; mutates p. Optional onSegment(x0,y0,x1,y1,tStart,tEnd).
// Returns the number of bounces.
const sw = { t: 0, nx: 0, ny: 0, wall: -1 };
export function advanceBouncing(p, T, walls, r, maxBounces = 16, onSegment = null, tBase = 0) {
  let remaining = T, bounces = 0, tNow = tBase;
  while (remaining > 1e-12) {
    const h = bounces < maxBounces ? sweepWalls(p.x, p.y, p.vx, p.vy, remaining, walls, r, sw) : null;
    if (!h) {
      const nx = p.x + p.vx * remaining, ny = p.y + p.vy * remaining;
      if (onSegment) onSegment(p.x, p.y, nx, ny, tNow, tNow + remaining);
      p.x = nx; p.y = ny;
      break;
    }
    const t = h.t;
    const nx = p.x + p.vx * t, ny = p.y + p.vy * t;
    if (onSegment) onSegment(p.x, p.y, nx, ny, tNow, tNow + t);
    p.x = nx; p.y = ny;
    const dot = p.vx * h.nx + p.vy * h.ny;
    if (dot < 0) { p.vx -= 2 * dot * h.nx; p.vy -= 2 * dot * h.ny; }
    remaining -= t; tNow += t;
    bounces++;
  }
  return bounces;
}

// Squared distance from point (cx,cy) to segment (x0,y0)-(x1,y1); also returns
// the parameter of the closest point via out.u when out is given.
export function segPointDist2(x0, y0, x1, y1, cx, cy, out) {
  const dx = x1 - x0, dy = y1 - y0;
  const L = dx * dx + dy * dy;
  let u = L > 0 ? ((cx - x0) * dx + (cy - y0) * dy) / L : 0;
  if (u < 0) u = 0; else if (u > 1) u = 1;
  if (out) out.u = u;
  const qx = x0 + u * dx - cx, qy = y0 + u * dy - cy;
  return qx * qx + qy * qy;
}

// Push a circle out of walls (tank vs walls). Mutates pos. Returns true if moved.
export function resolveCircleWalls(pos, R, walls) {
  let moved = false;
  for (let iter = 0; iter < 3; iter++) {
    let any = false;
    for (let i = 0; i < walls.length; i++) {
      const w = walls[i];
      if (pos.x + R <= w.x0 || pos.x - R >= w.x1 || pos.y + R <= w.y0 || pos.y - R >= w.y1) continue;
      const qx = pos.x < w.x0 ? w.x0 : pos.x > w.x1 ? w.x1 : pos.x;
      const qy = pos.y < w.y0 ? w.y0 : pos.y > w.y1 ? w.y1 : pos.y;
      let dx = pos.x - qx, dy = pos.y - qy;
      const d2 = dx * dx + dy * dy;
      if (d2 >= R * R) continue;
      if (d2 > 1e-12) {
        const d = Math.sqrt(d2);
        pos.x = qx + (dx / d) * R; pos.y = qy + (dy / d) * R;
      } else {
        // Centre inside the rectangle: leave by the nearest face.
        const pen = [pos.x - w.x0, w.x1 - pos.x, pos.y - w.y0, w.y1 - pos.y];
        let k = 0;
        for (let j = 1; j < 4; j++) if (pen[j] < pen[k]) k = j;
        if (k === 0) pos.x = w.x0 - R; else if (k === 1) pos.x = w.x1 + R;
        else if (k === 2) pos.y = w.y0 - R; else pos.y = w.y1 + R;
      }
      any = moved = true;
    }
    if (!any) break;
  }
  return moved;
}

// True if the straight segment (with radius r) is free of walls.
export function segmentClear(x0, y0, x1, y1, walls, r = 0) {
  const dx = x1 - x0, dy = y1 - y0;
  return !sweepWalls(x0, y0, dx, dy, 1, walls, r, {});
}

// Shortest distance from a point to any wall surface (0 if inside).
export function wallClearance(x, y, walls) {
  let best = Infinity;
  for (const w of walls) {
    const qx = x < w.x0 ? w.x0 : x > w.x1 ? w.x1 : x;
    const qy = y < w.y0 ? w.y0 : y > w.y1 ? w.y1 : y;
    const d = Math.hypot(x - qx, y - qy);
    if (d < best) best = d;
  }
  return best;
}

export function angleWrap(a) {
  a = (a + Math.PI) % (2 * Math.PI);
  if (a < 0) a += 2 * Math.PI;
  return a - Math.PI;
}
