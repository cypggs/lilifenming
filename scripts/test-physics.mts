/* 无头物理稳定性测试：node scripts/test-physics.mts */
import { Physics, makeGrain, makeCapsule, DT } from '../src/core/physics';
import { mulberry32 } from '../src/core/math';
import { RICE, type Grain } from '../src/core/types';

const rng = mulberry32(42);
const W = 340, H = 600;
const phys = new Physics(1024);
phys.walls = { x0: 0, y0: 0, x1: W, y1: H };

function size(type: number) {
  if (type === 0) return { r: 4.3 + rng() * 1.0, h: 0 };
  return { r: 2.4 + rng() * 0.5, h: 4.6 + rng() * 1.6 };
}

function overlaps(x: number, y: number, r: number, h: number, a: number, list: Grain[]) {
  const tmp = makeGrain(0, 0, x, y, a, r, h);
  for (const g of list) {
    const dx = g.x - x, dy = g.y - y;
    if (dx * dx + dy * dy > 30 * 30) continue;
    // rough: use distance vs sum of extents
    const d = Math.hypot(dx, dy);
    const lim = (g.h + g.r) + (h + r) - 1.5;
    if (d < lim * 0.75) return true;
  }
  return tmp.h >= 0 ? false : false;
}

const N = 400;
const cx = W / 2, cy = 120, rx = 158, ry = 112;
const list: Grain[] = [];
let placed = 0, tries = 0;
while (placed < N && tries < N * 40) {
  tries++;
  const type = placed % 2 === 0 ? 0 : 1;
  const x = cx + (rng() * 2 - 1) * rx;
  const y = cy + (rng() * 2 - 1) * ry;
  if (((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 > 1) continue;
  const { r, h } = size(type);
  const a = rng() * Math.PI * 2;
  if (overlaps(x, y, r, h, a, list)) continue;
  const g = makeGrain(type as 0 | 1, 0, x, y, a, r, h);
  list.push(g);
  phys.add(g);
  placed++;
}
console.log('placed', placed, 'tries', tries);

const t0 = performance.now();
phys.settle(60);
const t1 = performance.now();
console.log('settle 60 steps ms', (t1 - t0).toFixed(1));
console.log('after settle', phys.diagnostics());

// stick sweep: move a stick across the pile
const s = makeCapsule();
s.r = 2;
const path: [number, number][] = [];
for (let i = 0; i <= 120; i++) path.push([45 + (W - 90) * (i / 120), 150 + Math.sin(i / 10) * 20]);
let prev = path[0];
s.ax = prev[0]; s.ay = prev[1]; s.bx = prev[0] + 10; s.by = prev[1] + 600;
let maxPen = 0, maxSpeed = 0, maxAwake = 0;
const t2 = performance.now();
let steps = 0;
for (let f = 0; f < 400; f++) {
  const p = path[Math.min(path.length - 1, f)];
  s.vx = (p[0] - prev[0]) / (DT * 2);
  s.vy = (p[1] - prev[1]) / (DT * 2);
  s.ax = p[0]; s.ay = p[1]; s.bx = p[0] + 10; s.by = p[1] + 600;
  prev = p;
  for (let k = 0; k < 2; k++) { phys.step([s], DT); steps++; }
  const d = phys.diagnostics();
  if (d.maxPen > maxPen) { maxPen = d.maxPen; if (maxPen > 2.5) console.log('  worst@', f, phys.worstPair()); }
  if (d.maxSpeed > maxSpeed) maxSpeed = d.maxSpeed;
  if (d.awake > maxAwake) maxAwake = d.awake;
}
const t3 = performance.now();
console.log('sweep phase: steps', steps, 'ms', (t3 - t2).toFixed(1), 'per step ms', ((t3 - t2) / steps).toFixed(3));
console.log({ maxPen, maxSpeed, maxAwake });
phys.settle(400);
const d2 = phys.diagnostics();
console.log('final', d2);
// out of bounds check
let oob = 0;
for (const g of phys.grains) if (g.x < -1 || g.x > W + 1 || g.y < -1 || g.y > H + 1) oob++;
console.log('out of bounds', oob);
// distribution
let left = 0, right = 0;
for (const g of phys.grains) { if (g.x < W / 2) left++; else right++; }
console.log({ left, right });

// 定位最差穿透对
function worst() {
  let best = { pen: 0, info: '' };
  const g = phys.grains;
  for (let i = 0; i < g.length; i++) for (let j = i + 1; j < g.length; j++) {
    const A = g[i], B = g[j];
    const dx = B.x - A.x, dy = B.y - A.y;
    const lim = (A.h + A.r) + (B.h + B.r);
    if (dx * dx + dy * dy > lim * lim) continue;
    // approximate pen for circles; exact for cc
    if (A.h === 0 && B.h === 0) {
      const pen = A.r + B.r - Math.hypot(dx, dy);
      if (pen > best.pen) best = { pen, info: `cc A(${A.x.toFixed(1)},${A.y.toFixed(1)}) r${A.r.toFixed(1)} sl=${A.sleeping} B(${B.x.toFixed(1)},${B.y.toFixed(1)}) r${B.r.toFixed(1)} sl=${B.sleeping}` };
    }
  }
  return best;
}
phys.wakeAll(); phys.settle(120);
const s2 = makeCapsule(); s2.r = 2; let prev2 = [170, 60];
s2.ax = 170; s2.ay = 60; s2.bx = 175; s2.by = 700;
for (let f = 0; f < 60; f++) {
  const p = [170 + f * 2, 60 + f * 1.5] as [number, number];
  s2.vx = (p[0] - prev2[0]) / (DT * 2); s2.vy = (p[1] - prev2[1]) / (DT * 2);
  s2.ax = p[0]; s2.ay = p[1]; s2.bx = p[0] + 5; s2.by = p[1] + 640;
  prev2 = p;
  phys.step([s2], DT); phys.step([s2], DT);
  const w = worst();
  if (f % 10 === 0 || w.pen > 3) console.log(f, 'stick', p.map(v => v.toFixed(0)).join(','), 'worst', w.pen.toFixed(2), w.info);
}
