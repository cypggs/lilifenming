/**
 * 轻量 2D 颗粒物理内核（俯视桌面，无重力）。
 *
 * 设计：
 *  - 半隐式积分 + 位置式约束求解（PBD / split-impulse）：位置修正不注入速度，
 *    速度只来自积分与显式冲量 → 密集堆积不抖动、不爆炸，推挤不会“弹射”。
 *  - 扁豆 = 圆，大米 = 胶囊（带旋转、转动惯量）。
 *  - 宽相：单轴扫描排序（sweep & prune，对近乎有序的数据是 O(n)）。
 *  - 竹签 = 运动学胶囊；快速拖动时按子步扫掠，杜绝穿透。
 *  - 休眠：静止颗粒停止积分，被显著推动时才唤醒 → 堆积“死寂”且省 CPU。
 *  - 速度阶段：法向非弹性 + 阈值以上的微弹性，库仑摩擦（产生自然滚动）。
 */
import { LENTIL, RICE, type Grain, type GrainType } from './types';
import { clamp } from './math';

export const DT = 1 / 120;

const SLOP = 0.12; // 允许的穿透（单位）
  
const POS_BIAS = 0.9;

const WAKE_CORR = 0.1;
const WAKE_PEN = 0.5;
const SLEEP_CORR = 0.25;
const MU = 0.55;
const MU_STICK = 0.8;
const RESTITUTION = 0.18;
const BOUNCE_THRESH = 140;
const TABLE_DAMP = 3.4; // 桌面摩擦（1/s）
const ANG_DAMP = 9.0;
const SLEEP_LIN = 2.2;
const SLEEP_ANG = 0.15;
const SLEEP_TIME = 0.3;
const MAX_SPEED = 1600;
const MAX_ANG = 28;
const MAX_ANG_CORR = 0.025; // 竹签推动：单次最大角修正（弧度）
const MAX_ANG_CORR_PAIR = 0.006; // 颗粒间：单接触单迭代最大角修正（避免过冲振荡）
const IMPACT_MIN = 60;
const PAIR_MARGIN = 2.0;
const CORR_BUDGET = 4.0; // 单步内单个颗粒允许的求解器总位移（单位）

/** 运动学胶囊（竹签）：当前两端点 + 上一步两端点（用于扫掠与沿签身变化的接触点速度） */
export interface Capsule {
  ax: number;
  ay: number;
  bx: number;
  by: number;
  pax: number;
  pay: number;
  pbx: number;
  pby: number;
  r: number;
}

export function makeCapsule(): Capsule {
  return { ax: 0, ay: 0, bx: 0, by: 0, pax: 0, pay: 0, pbx: 0, pby: 0, r: 2 };
}

/** 胶囊上参数 u∈[0,1] 处的速度 */
function capsuleVelocity(s: Capsule, u: number, dt: number, out: Float64Array): void {
  const vax = (s.ax - s.pax) / dt;
  const vay = (s.ay - s.pay) / dt;
  const vbx = (s.bx - s.pbx) / dt;
  const vby = (s.by - s.pby) / dt;
  out[0] = vax + (vbx - vax) * u;
  out[1] = vay + (vby - vay) * u;
}

/** 接触点在胶囊上的参数 */
function capsuleParam(s: Capsule, cx: number, cy: number): number {
  const dx = s.bx - s.ax;
  const dy = s.by - s.ay;
  const len2 = dx * dx + dy * dy;
  if (len2 < 1e-9) return 0;
  let u = ((cx - s.ax) * dx + (cy - s.ay) * dy) / len2;
  u = u < 0 ? 0 : u > 1 ? 1 : u;
  return u;
}

const MASS_REF = 80; // 参考质量：面积 80 的颗粒质量为 1

export function makeGrain(type: GrainType, variant: number, x: number, y: number, a: number, r: number, h: number): Grain {
  const area = h === 0 ? Math.PI * r * r : 4 * h * r + Math.PI * r * r;
  const m = area / MASS_REF;
  let I: number;
  if (h === 0) I = (m * r * r) / 2;
  else I = (m * ((h + r) * (h + r) + r * r)) / 4;
  return {
    type,
    variant,
    x,
    y,
    a,
    px: x,
    py: y,
    pa: a,
    invM: 1 / m,
    invI: 1 / I,
    r,
    h,
    ca: Math.cos(a),
    sa: Math.sin(a),
    ex: r,
    ey: r,
    sleeping: false,
    sleepT: 0,
    sorted: false,
    gripped: false,
    flying: false,
    entering: false,
    gx: x,
    gy: y,
    ga: a,
    born: 0,
    landT: 0,
    settleT: 0,
    cx: 0,
    cy: 0,
    pending: false,
  };
}

// ---------------------------------------------------------------------------
// 碰撞检测
// ---------------------------------------------------------------------------

const CT = { nx: 0, ny: 0, pen: 0, cx: 0, cy: 0 };
const SS = { c1x: 0, c1y: 0, c2x: 0, c2y: 0, d2: 0 };

function closestSegSeg(
  p1x: number, p1y: number, d1x: number, d1y: number,
  p2x: number, p2y: number, d2x: number, d2y: number,
): void {
  const rx = p1x - p2x;
  const ry = p1y - p2y;
  const a = d1x * d1x + d1y * d1y;
  const e = d2x * d2x + d2y * d2y;
  const f = d2x * rx + d2y * ry;
  const EPS = 1e-9;
  let s: number;
  let t: number;
  if (a <= EPS && e <= EPS) {
    s = 0;
    t = 0;
  } else if (a <= EPS) {
    s = 0;
    t = clamp(f / e, 0, 1);
  } else {
    const c = d1x * rx + d1y * ry;
    if (e <= EPS) {
      t = 0;
      s = clamp(-c / a, 0, 1);
    } else {
      const b = d1x * d2x + d1y * d2y;
      const denom = a * e - b * b;
      s = denom > EPS ? clamp((b * f - c * e) / denom, 0, 1) : 0;
      t = (b * s + f) / e;
      if (t < 0) {
        t = 0;
        s = clamp(-c / a, 0, 1);
      } else if (t > 1) {
        t = 1;
        s = clamp((b - c) / a, 0, 1);
      }
    }
  }
  SS.c1x = p1x + d1x * s;
  SS.c1y = p1y + d1y * s;
  SS.c2x = p2x + d2x * t;
  SS.c2y = p2y + d2y * t;
  const dx = SS.c2x - SS.c1x;
  const dy = SS.c2y - SS.c1y;
  SS.d2 = dx * dx + dy * dy;
}

/** 颗粒间接触。法线从 A 指向 B。margin > 0 时把“近接触”也算作接触（pen 可为负）。 */
function contact(A: Grain, B: Grain, margin: number): boolean {
  if (A.h === 0 && B.h === 0) {
    const dx = B.x - A.x;
    const dy = B.y - A.y;
    const rs = A.r + B.r + margin;
    const d2 = dx * dx + dy * dy;
    if (d2 >= rs * rs) return false;
    const d = Math.sqrt(d2);
    let nx = 1;
    let ny = 0;
    if (d > 1e-6) {
      nx = dx / d;
      ny = dy / d;
    }
    const pen = A.r + B.r - d;
    CT.nx = nx;
    CT.ny = ny;
    CT.pen = pen;
    CT.cx = A.x + nx * (A.r - pen * 0.5);
    CT.cy = A.y + ny * (A.r - pen * 0.5);
    return true;
  }
  if (A.h === 0 || B.h === 0) {
    const flip = A.h !== 0; // A 是胶囊？
    const S = flip ? A : B;
    const C = flip ? B : A;
    let t = (C.x - S.x) * S.ca + (C.y - S.y) * S.sa;
    t = clamp(t, -S.h, S.h);
    const px = S.x + S.ca * t;
    const py = S.y + S.sa * t;
    const dx = C.x - px;
    const dy = C.y - py;
    const rs = S.r + C.r + margin;
    const d2 = dx * dx + dy * dy;
    if (d2 >= rs * rs) return false;
    const d = Math.sqrt(d2);
    let nx: number;
    let ny: number;
    if (d > 1e-6) {
      nx = dx / d;
      ny = dy / d;
    } else {
      nx = -S.sa;
      ny = S.ca;
      if ((C.x - S.x) * nx + (C.y - S.y) * ny < 0) {
        nx = -nx;
        ny = -ny;
      }
    }
    const pen = S.r + C.r - d;
    const m = (d - C.r + S.r) * 0.5;
    CT.nx = flip ? nx : -nx;
    CT.ny = flip ? ny : -ny;
    CT.pen = pen;
    CT.cx = px + nx * m;
    CT.cy = py + ny * m;
    return true;
  }
  const ax = A.ca * A.h;
  const ay = A.sa * A.h;
  const bx = B.ca * B.h;
  const by = B.sa * B.h;
  closestSegSeg(A.x - ax, A.y - ay, ax * 2, ay * 2, B.x - bx, B.y - by, bx * 2, by * 2);
  const rs = A.r + B.r + margin;
  if (SS.d2 >= rs * rs) return false;
  const d = Math.sqrt(SS.d2);
  let nx: number;
  let ny: number;
  if (d > 1e-6) {
    nx = (SS.c2x - SS.c1x) / d;
    ny = (SS.c2y - SS.c1y) / d;
  } else {
    nx = -A.sa;
    ny = A.ca;
    if ((B.x - A.x) * nx + (B.y - A.y) * ny < 0) {
      nx = -nx;
      ny = -ny;
    }
  }
  const pen = A.r + B.r - d;
  const m = (d - B.r + A.r) * 0.5;
  CT.nx = nx;
  CT.ny = ny;
  CT.pen = pen;
  CT.cx = SS.c1x + nx * m;
  CT.cy = SS.c1y + ny * m;
  return true;
}

/** 竹签(胶囊 ax,ay→bx,by) 与颗粒接触。法线从竹签指向颗粒。 */
function contactStick(ax: number, ay: number, bx: number, by: number, r: number, G: Grain, margin: number): boolean {
  const sdx = bx - ax;
  const sdy = by - ay;
  if (G.h === 0) {
    const len2 = sdx * sdx + sdy * sdy;
    let t = len2 > 0 ? ((G.x - ax) * sdx + (G.y - ay) * sdy) / len2 : 0;
    t = clamp(t, 0, 1);
    const px = ax + sdx * t;
    const py = ay + sdy * t;
    const ex = G.x - px;
    const ey = G.y - py;
    const rs = r + G.r + margin;
    const d2 = ex * ex + ey * ey;
    if (d2 >= rs * rs) return false;
    const d = Math.sqrt(d2);
    let nx = 1;
    let ny = 0;
    if (d > 1e-6) {
      nx = ex / d;
      ny = ey / d;
    }
    const pen = r + G.r - d;
    const m = (d - G.r + r) * 0.5;
    CT.nx = nx;
    CT.ny = ny;
    CT.pen = pen;
    CT.cx = px + nx * m;
    CT.cy = py + ny * m;
    return true;
  }
  const gx = G.ca * G.h;
  const gy = G.sa * G.h;
  closestSegSeg(ax, ay, sdx, sdy, G.x - gx, G.y - gy, gx * 2, gy * 2);
  const rs = r + G.r + margin;
  if (SS.d2 >= rs * rs) return false;
  const d = Math.sqrt(SS.d2);
  let nx: number;
  let ny: number;
  if (d > 1e-6) {
    nx = (SS.c2x - SS.c1x) / d;
    ny = (SS.c2y - SS.c1y) / d;
  } else {
    const len = Math.hypot(sdx, sdy) || 1;
    nx = -sdy / len;
    ny = sdx / len;
    if ((G.x - ax) * nx + (G.y - ay) * ny < 0) {
      nx = -nx;
      ny = -ny;
    }
  }
  const pen = r + G.r - d;
  const m = (d - G.r + r) * 0.5;
  CT.nx = nx;
  CT.ny = ny;
  CT.pen = pen;
  CT.cx = SS.c1x + nx * m;
  CT.cy = SS.c1y + ny * m;
  return true;
}

/** 竹签约尖的小圆头（物理半径略大于视觉），法线从签尖指向颗粒 */
const TIP_R = 3.6;
function contactTip(ax: number, ay: number, G: Grain, margin: number): boolean {
  const dx = G.x - ax;
  const dy = G.y - ay;
  const lim = TIP_R + G.h + G.r + margin;
  if (dx * dx + dy * dy > lim * lim) return false;
  const tip = TIP_TMP;
  tip.x = ax;
  tip.y = ay;
  tip.r = TIP_R;
  return contact(tip, G, margin);
}
const TIP_TMP = makeGrain(0, 0, 0, 0, 0, TIP_R, 0);

// ---------------------------------------------------------------------------
// 物理世界
// ---------------------------------------------------------------------------

export class Physics {
  grains: Grain[] = [];
  walls = { x0: 0, y0: 0, x1: 100, y1: 100 };
  iterations = 8;
  velIterations = 3;
  maxCorr = 1.0;
  maxCorrStick = 0.35;
  stickPushMin = 0.8;
  /** 本帧各类型最大撞击速度（由外部读取并清零） */
  impactMax: [number, number] = [0, 0];
  /** 预热聚拢力（仅生成阶段使用）：把颗粒向 (x,y) 拉，ky 放大竖向分量使堆变扁 */
  pull = { x: 0, y: 0, kx: 1, ky: 2.5, a: 0 };

  private order!: Int32Array;
  private minX!: Float32Array;
  private maxX!: Float32Array;
  private minY!: Float32Array;
  private maxY!: Float32Array;
  private pairA!: Int32Array;
  private pairB!: Int32Array;
  private vx!: Float32Array;
  private vy!: Float32Array;
  private w!: Float32Array;
  private cap = 0;

  constructor(capacity = 1024) {
    this.reserve(capacity);
  }

  reserve(n: number): void {
    if (n <= this.cap) return;
    const size = Math.ceil(n * 1.5);
    this.order = new Int32Array(size);
    for (let i = 0; i < size; i++) this.order[i] = i;
    this.minX = new Float32Array(size);
    this.maxX = new Float32Array(size);
    this.minY = new Float32Array(size);
    this.maxY = new Float32Array(size);
    this.vx = new Float32Array(size);
    this.vy = new Float32Array(size);
    this.w = new Float32Array(size);
    const pairs = size * 24;
    this.pairA = new Int32Array(pairs);
    this.pairB = new Int32Array(pairs);
    this.cap = size;
  }

  clear(): void {
    this.grains.length = 0;
    this.impactMax[0] = 0;
    this.impactMax[1] = 0;
    this.rebuildOrder();
  }

  /** 重置扫描顺序为恒等排列（颗粒集合变化后必须调用） */
  rebuildOrder(): void {
    const o = this.order;
    for (let i = 0; i < o.length; i++) o[i] = i;
  }

  add(g: Grain): void {
    this.reserve(this.grains.length + 1);
    this.grains.push(g);
  }

  wakeAll(): void {
    for (const g of this.grains) {
      g.sleeping = false;
      g.sleepT = 0;
    }
  }

  takeImpacts(): [number, number] {
    const r: [number, number] = [this.impactMax[0], this.impactMax[1]];
    this.impactMax[0] = 0;
    this.impactMax[1] = 0;
    return r;
  }

  /** 穿透分布统计（测试用） */
  penDistribution(): { over1_5: number; over2: number; over3: number } {
    let over1_5 = 0, over2 = 0, over3 = 0;
    const g = this.grains;
    for (let i = 0; i < g.length; i++) {
      for (let j = i + 1; j < g.length; j++) {
        const A = g[i], B = g[j];
        if (A.flying || B.flying) continue;
        const dx = B.x - A.x, dy = B.y - A.y;
        const lim = (A.h + A.r) + (B.h + B.r);
        if (dx * dx + dy * dy > lim * lim) continue;
        if (!contact(A, B, 0)) continue;
        const p = CT.pen;
        if (p > 1.5) over1_5++;
        if (p > 2) over2++;
        if (p > 3) over3++;
      }
    }
    return { over1_5, over2, over3 };
  }

  /** 指定两颗粒的穿透（测试用）
  worstPairFor(A: Grain, B: Grain): number {
    return contact(A, B, 0) ? CT.pen : 0;
  }

  /** 最差穿透对（测试用） */
  worstPair(): { pen: number; info: string } {
    let pen = 0;
    let info = '';
    const g = this.grains;
    for (let i = 0; i < g.length; i++) {
      for (let j = i + 1; j < g.length; j++) {
        const A = g[i];
        const B = g[j];
        if (A.flying || B.flying) continue;
        const dx = B.x - A.x;
        const dy = B.y - A.y;
        const lim = (A.h + A.r) + (B.h + B.r);
        if (dx * dx + dy * dy > lim * lim) continue;
        if (contact(A, B, 0) && CT.pen > pen) {
          pen = CT.pen;
          info = `${A.type ? 'rice' : 'lentil'}(${A.x.toFixed(1)},${A.y.toFixed(1)} a${A.a.toFixed(2)} sl=${A.sleeping}) - ${B.type ? 'rice' : 'lentil'}(${B.x.toFixed(1)},${B.y.toFixed(1)} a${B.a.toFixed(2)} sl=${B.sleeping}) n=(${CT.nx.toFixed(2)},${CT.ny.toFixed(2)})`;
        }
      }
    }
    return { pen, info };
  }

  /** 生成阶段用：候选位置是否与现有颗粒重叠（真实胶囊/圆判定） */
  overlapsAt(x: number, y: number, a: number, r: number, h: number, list: Grain[], margin: number): boolean {
    const tmp = this._tmp;
    tmp.x = x; tmp.y = y; tmp.a = a; tmp.r = r; tmp.h = h;
    tmp.ca = Math.cos(a); tmp.sa = Math.sin(a);
    tmp.ex = h > 0 ? Math.abs(tmp.ca) * h + r : r;
    tmp.ey = h > 0 ? Math.abs(tmp.sa) * h + r : r;
    const lim = (h + r) * 2 + 1;
    for (const g of list) {
      const dx = g.x - x;
      const dy = g.y - y;
      if (dx * dx + dy * dy > lim * lim) continue;
      if (contact(tmp, g, margin)) return true;
    }
    return false;
  }

  private _tmp: Grain = makeGrain(0, 0, 0, 0, 0, 1, 0);

  /** 稳定性诊断（测试用） */
  diagnostics(): { maxPen: number; maxSpeed: number; awake: number; pairs: number } {
    let maxPen = 0;
    let maxSpeed = 0;
    let awake = 0;
    const g = this.grains;
    for (let i = 0; i < g.length; i++) {
      const A = g[i];
      if (A.flying) continue;
      if (!A.sleeping) awake++;
      const sp = Math.hypot(A.x - A.px, A.y - A.py) / DT;
      if (sp > maxSpeed) maxSpeed = sp;
      for (let j = i + 1; j < g.length; j++) {
        const B = g[j];
        if (B.flying) continue;
        if (contact(A, B, 0) && CT.pen > maxPen) maxPen = CT.pen;
      }
    }
    return { maxPen, maxSpeed, awake, pairs: 0 };
  }

  step(sticks: Capsule[], dt: number): void {
    const g = this.grains;
    const n = g.length;
    if (n === 0) return;
    const damp = Math.exp(-TABLE_DAMP * dt);
    const angDamp = Math.exp(-ANG_DAMP * dt);
    for (let i = 0; i < n; i++) this.integrate(i, g[i], damp, angDamp, dt);
    for (const s of sticks) if (s.ax !== s.pax || s.ay !== s.pay || s.bx !== s.pbx || s.by !== s.pby) this.sweepStick(s, dt);
    // 预通行：竹签先推开并唤醒颗粒，保证它们的邻居对进入宽相
    for (const s of sticks) this.solveStickPosition(s);
    const count = this.sweep();
    for (let it = 0; it < this.iterations; it++) {
      for (let p = 0; p < count; p++) this.solvePairPosition(g[this.pairA[p]], g[this.pairB[p]]);
      for (const s of sticks) this.solveStickPosition(s);
      this.solveWalls();
    }
    for (let it = 0; it < this.velIterations; it++) {
      for (let p = 0; p < count; p++) this.solvePairVelocity(this.pairA[p], this.pairB[p]);
      for (const s of sticks) this.solveStickVelocity(s, dt);
    }
    this.solveWallVelocity();
    this.finish(dt);
  }

  /** 预热/静置 N 步 */
  settle(steps: number): void {
    for (let i = 0; i < steps; i++) this.step([], DT);
  }

  // ---------------------------------------------------------------------------

  private integrate(i: number, b: Grain, damp: number, angDamp: number, dt: number): void {
    if (b.flying) {
      this.minX[i] = Infinity;
      return;
    }
    b.cx = 0;
    b.cy = 0;
    const vx = this.vx;
    const vy = this.vy;
    const w = this.w;
    if (b.gripped) {
      let gx = ((b.gx - b.x) / dt);
      let gy = ((b.gy - b.y) / dt);
      const sp = Math.hypot(gx, gy);
      if (sp > MAX_SPEED) {
        const k = MAX_SPEED / sp;
        gx *= k;
        gy *= k;
      }
      b.px = b.x;
      b.py = b.y;
      b.pa = b.a;
      b.x += gx * dt;
      b.y += gy * dt;
      b.a = b.ga;
      vx[i] = gx;
      vy[i] = gy;
      w[i] = 0;
    } else if (!b.sleeping) {
      let ux = ((b.x - b.px) / dt) * damp;
      let uy = ((b.y - b.py) / dt) * damp;
      let uw = ((b.a - b.pa) / dt) * angDamp;
      const P = this.pull;
      if (P.a > 0) {
        const dx = (P.x - b.x) * P.kx;
        const dy = (P.y - b.y) * P.ky;
        const d = Math.hypot(dx, dy);
        if (d > 0.5) {
          ux += (dx / d) * P.a * dt;
          uy += (dy / d) * P.a * dt;
        }
      }
      const sp = Math.hypot(ux, uy);
      if (sp > MAX_SPEED) {
        const k = MAX_SPEED / sp;
        ux *= k;
        uy *= k;
      }
      if (uw > MAX_ANG) uw = MAX_ANG;
      else if (uw < -MAX_ANG) uw = -MAX_ANG;
      b.px = b.x;
      b.py = b.y;
      b.pa = b.a;
      b.x += ux * dt;
      b.y += uy * dt;
      b.a += uw * dt;
      vx[i] = ux;
      vy[i] = uy;
      w[i] = uw;
    } else {
      b.px = b.x;
      b.py = b.y;
      b.pa = b.a;
      vx[i] = 0;
      vy[i] = 0;
      w[i] = 0;
    }
    this.updateExtents(i, b);
    // 被夹住的颗粒已"离开桌面"：不参与与桌上颗粒的碰撞（放下后恢复）
    if (b.gripped) this.minX[i] = Infinity;
  }

  private updateExtents(i: number, b: Grain): void {
    if (b.h === 0) {
      b.ex = b.r;
      b.ey = b.r;
    } else {
      const c = Math.cos(b.a);
      const s = Math.sin(b.a);
      b.ca = c;
      b.sa = s;
      b.ex = Math.abs(c) * b.h + b.r;
      b.ey = Math.abs(s) * b.h + b.r;
    }
    this.minX[i] = b.x - b.ex - PAIR_MARGIN;
    this.maxX[i] = b.x + b.ex + PAIR_MARGIN;
    this.minY[i] = b.y - b.ey - PAIR_MARGIN;
    this.maxY[i] = b.y + b.ey + PAIR_MARGIN;
  }

  private sweepStick(s: Capsule, dt: number): void {
    const dax = s.ax - s.pax;
    const day = s.ay - s.pay;
    const dbx = s.bx - s.pbx;
    const dby = s.by - s.pby;
    const dist = Math.max(Math.hypot(dax, day), Math.hypot(dbx, dby));
    const steps = Math.min(16, Math.max(1, Math.ceil(dist / 2)));
    const g = this.grains;
    const n = g.length;
    for (let k = 1; k <= steps; k++) {
      const t = k / steps;
      const ax = s.pax + dax * t;
      const ay = s.pay + day * t;
      const bx = s.pbx + dbx * t;
      const by = s.pby + dby * t;
      const rr = s.r + 2;
      const minx = Math.min(ax, bx) - rr;
      const maxx = Math.max(ax, bx) + rr;
      const miny = Math.min(ay, by) - rr;
      const maxy = Math.max(ay, by) + rr;
      for (let i = 0; i < n; i++) {
        const b = g[i];
        if (b.flying || b.gripped) continue;
        const mnx = this.minX[i];
        if (mnx === Infinity || mnx > maxx || this.maxX[i] < minx || this.minY[i] > maxy || this.maxY[i] < miny) continue;
        if (!contactStick(ax, ay, bx, by, s.r, b, 0) && !contactTip(ax, ay, b, 0)) continue;
        const { nx, ny, pen, cx, cy } = CT;
        if (pen > SLOP) {
          this.pushOut(b, nx, ny, pen, cx, cy, POS_BIAS, true);
          this.updateExtents(i, b);
        }
        if (b.sleeping) continue;
        // 签身旋转：接触点速度沿签身线性变化
        const q = (k - 1) / steps;
        const vax = (ax - (s.pax + dax * q)) / dt;
        const vay = (ay - (s.pay + day * q)) / dt;
        const vbx = (bx - (s.pbx + dbx * q)) / dt;
        const vby = (by - (s.pby + dby * q)) / dt;
        const u = capsuleParam(s, cx, cy);
        const svx = vax + (vbx - vax) * u;
        const svy = vay + (vby - vay) * u;
        let vx = this.vx[i];
        let vy = this.vy[i];
        let w = this.w[i];
        const rx = cx - b.x;
        const ry = cy - b.y;
        const vcx = vx - w * ry;
        const vcy = vy + w * rx;
        const rvx = vcx - svx;
        const rvy = vcy - svy;
        const vn = rvx * nx + rvy * ny;
        if (vn < 0) {
          const raN = rx * ny - ry * nx;
          const wn = b.invM + b.invI * raN * raN;
          const jn = -vn / wn;
          vx += nx * jn * b.invM;
          vy += ny * jn * b.invM;
          w += jn * b.invI * raN;
          const tx = -ny;
          const ty = nx;
          const vt = rvx * tx + rvy * ty;
          const raT = rx * ty - ry * tx;
          const wt = b.invM + b.invI * raT * raT;
          let jt = -vt / wt;
          const mf = MU_STICK * jn;
          if (jt > mf) jt = mf;
          else if (jt < -mf) jt = -mf;
          vx += tx * jt * b.invM;
          vy += ty * jt * b.invM;
          w += jt * b.invI * raT;
          if (-vn > IMPACT_MIN) this.recordImpact(b.type, -vn);
        }
        this.vx[i] = vx;
        this.vy[i] = vy;
        this.w[i] = w;
      }
    }
  }

  private sweep(): number {
    const g = this.grains;
    const n = g.length;
    const order = this.order;
    const minX = this.minX;
    for (let i = 1; i < n; i++) {
      const v = order[i];
      const k = minX[v];
      let j = i - 1;
      while (j >= 0 && minX[order[j]] > k) {
        order[j + 1] = order[j];
        j--;
      }
      order[j + 1] = v;
    }
    let count = 0;
    const pairA = this.pairA;
    const pairB = this.pairB;
    const maxX = this.maxX;
    const minY = this.minY;
    const maxY = this.maxY;
    const maxPairs = pairA.length;
    for (let ii = 0; ii < n; ii++) {
      const i = order[ii];
      if (i >= n) continue;
      const xi = maxX[i];
      if (minX[i] === Infinity) continue;
      for (let jj = ii + 1; jj < n; jj++) {
        const j = order[jj];
        if (j >= n) continue;
        if (minX[j] > xi) break;
        if (count >= maxPairs) return count;
        if (minY[i] > maxY[j] || minY[j] > maxY[i]) continue;
        const bi = g[i];
        const bj = g[j];
        if (bi.sleeping && bj.sleeping) {
          // 安全网：休眠对若仍明显穿透则唤醒（如重排/落地后）
          if (!contact(bi, bj, 0) || CT.pen < WAKE_PEN) continue;
          this.wake(bi);
          this.wake(bj);
        }
        pairA[count] = i;
        pairB[count] = j;
        count++;
      }
    }
    return count;
  }

  private wake(b: Grain): void {
    b.sleeping = false;
    b.sleepT = 0;
  }

  private recordImpact(type: GrainType, speed: number): void {
    if (speed > this.impactMax[type]) this.impactMax[type] = speed;
  }

  /** 位移预算：返回允许的缩放比例（0 表示本步预算耗尽） */
  private budget(b: Grain, dx: number, dy: number): number {
    const used = Math.abs(b.cx) + Math.abs(b.cy);
    const need = Math.abs(dx) + Math.abs(dy);
    if (used + need <= CORR_BUDGET) return 1;
    const remain = CORR_BUDGET - used;
    if (remain <= 1e-6) return 0;
    return remain / need;
  }

  /** 把单个颗粒沿法线推出（竹签/墙体等无限质量物体） */
  private pushOut(b: Grain, nx: number, ny: number, pen: number, cx: number, cy: number, bias: number, allowWake: boolean): void {
    const rx = cx - b.x;
    const ry = cy - b.y;
    const raN = rx * ny - ry * nx;
    const w = b.invM + b.invI * raN * raN;
    if (w <= 0) return;
    if (pen < this.stickPushMin) return;
    const corr = Math.min(this.maxCorrStick, bias * (pen - SLOP));
    if (corr <= 0) return;
    const lam = corr / w;
    let da = lam * b.invI * raN;
    if (da > MAX_ANG_CORR) da = MAX_ANG_CORR;
    else if (da < -MAX_ANG_CORR) da = -MAX_ANG_CORR;
    // 旋转被限制时，剩余分离量由平移完成
    let tr = corr - da * raN;
    const k = this.budget(b, nx * tr, ny * tr);
    if (k <= 0) return;
    da *= k;
    tr *= k;
    b.x += nx * tr;
    b.y += ny * tr;
    b.cx += nx * tr;
    b.cy += ny * tr;
    b.a += da;
    if (b.sleeping && allowWake) this.wake(b);
  }

  private solvePairPosition(A: Grain, B: Grain): void {
    if (!contact(A, B, 0)) return;
    const { nx, ny, pen, cx, cy } = CT;
    if (pen <= SLOP) return;
    const rax = cx - A.x;
    const ray = cy - A.y;
    const rbx = cx - B.x;
    const rby = cy - B.y;
    const raN = rax * ny - ray * nx;
    const rbN = rbx * ny - rby * nx;
    let wA = A.gripped || A.flying ? 0 : A.invM + A.invI * raN * raN;
    let wB = B.gripped || B.flying ? 0 : B.invM + B.invI * rbN * rbN;
    let sum = wA + wB;
    if (sum <= 0) return;
    const corr = Math.min(this.maxCorr, POS_BIAS * (pen - SLOP));
    if (A.sleeping) {
      if (corr * (wA / sum) > WAKE_CORR) this.wake(A);
      else wA = 0;
    }
    if (B.sleeping) {
      if (corr * (wB / sum) > WAKE_CORR) this.wake(B);
      else wB = 0;
    }
    sum = wA + wB;
    if (sum <= 0) return;
    const lam = corr / sum;
    if (wA > 0) {
      const dx = -nx * lam * wA;
      const dy = -ny * lam * wA;
      const k = this.budget(A, dx, dy);
      if (k > 0) {
        const da = lam * A.invI * raN * k;
        A.x += dx * k;
        A.y += dy * k;
        A.cx += dx * k;
        A.cy += dy * k;
        A.a -= da > MAX_ANG_CORR_PAIR ? MAX_ANG_CORR_PAIR : da < -MAX_ANG_CORR_PAIR ? -MAX_ANG_CORR_PAIR : da;
        if (lam * wA * k > SLEEP_CORR) A.sleepT = 0;
      }
    }
    if (wB > 0) {
      const dx = nx * lam * wB;
      const dy = ny * lam * wB;
      const k = this.budget(B, dx, dy);
      if (k > 0) {
        const db = lam * B.invI * rbN * k;
        B.x += dx * k;
        B.y += dy * k;
        B.cx += dx * k;
        B.cy += dy * k;
        B.a += db > MAX_ANG_CORR_PAIR ? MAX_ANG_CORR_PAIR : db < -MAX_ANG_CORR_PAIR ? -MAX_ANG_CORR_PAIR : db;
        if (lam * wB * k > SLEEP_CORR) B.sleepT = 0;
      }
    }
  }

  private stickAABB(s: Capsule, out: Float64Array): void {
    const rr = s.r + 3;
    out[0] = Math.min(s.ax, s.bx) - rr;
    out[1] = Math.max(s.ax, s.bx) + rr;
    out[2] = Math.min(s.ay, s.by) - rr;
    out[3] = Math.max(s.ay, s.by) + rr;
  }

  private aabb = new Float64Array(4);
  private sv = new Float64Array(2);

  private solveStickPosition(s: Capsule): void {
    const box = this.aabb;
    this.stickAABB(s, box);
    const g = this.grains;
    const n = g.length;
    for (let i = 0; i < n; i++) {
      const b = g[i];
      const mnx = this.minX[i];
      if (mnx === Infinity || mnx > box[1] || this.maxX[i] < box[0] || this.minY[i] > box[3] || this.maxY[i] < box[2]) continue;
      if (b.gripped) continue;
      if (!contactStick(s.ax, s.ay, s.bx, s.by, s.r, b, 0) && !contactTip(s.ax, s.ay, b, 0)) continue;
      if (CT.pen > SLOP) {
        this.pushOut(b, CT.nx, CT.ny, CT.pen, CT.cx, CT.cy, POS_BIAS, true);
        this.updateExtents(i, b);
      }
    }
  }

  private solveWalls(): void {
    const { x0, y0, x1, y1 } = this.walls;
    for (const b of this.grains) {
      if (b.flying || b.gripped) continue;
      if (b.x - b.ex < x0) b.x = x0 + b.ex;
      else if (b.x + b.ex > x1) b.x = x1 - b.ex;
      if (!b.entering) {
        if (b.y - b.ey < y0) b.y = y0 + b.ey;
        else if (b.y + b.ey > y1) b.y = y1 - b.ey;
      } else if (b.y - b.ey > y0) {
        b.entering = false;
      }
    }
  }

  private solvePairVelocity(ia: number, ib: number): void {
    const g = this.grains;
    const A = g[ia];
    const B = g[ib];
    if (!contact(A, B, 0.5)) return;
    const { nx, ny, cx, cy } = CT;
    const rax = cx - A.x;
    const ray = cy - A.y;
    const rbx = cx - B.x;
    const rby = cy - B.y;
    const raN = rax * ny - ray * nx;
    const rbN = rbx * ny - rby * nx;
    const kinA = A.sleeping || A.gripped;
    const kinB = B.sleeping || B.gripped;
    const iA = kinA ? 0 : A.invM;
    const iIA = kinA ? 0 : A.invI;
    const iB = kinB ? 0 : B.invM;
    const iIB = kinB ? 0 : B.invI;
    const wn = iA + iIA * raN * raN + iB + iIB * rbN * rbN;
    if (wn <= 0) return;
    const vx = this.vx;
    const vy = this.vy;
    const w = this.w;
    const vax = vx[ia] - w[ia] * ray;
    const vay = vy[ia] + w[ia] * rax;
    const vbx = vx[ib] - w[ib] * rby;
    const vby = vy[ib] + w[ib] * rbx;
    const rvx = vbx - vax;
    const rvy = vby - vay;
    const vn = rvx * nx + rvy * ny;
    if (vn >= 0) return;
    const e = vn < -BOUNCE_THRESH ? RESTITUTION : 0;
    const jn = (-(1 + e) * vn) / wn;
    vx[ia] -= nx * jn * iA;
    vy[ia] -= ny * jn * iA;
    w[ia] -= jn * iIA * raN;
    vx[ib] += nx * jn * iB;
    vy[ib] += ny * jn * iB;
    w[ib] += jn * iIB * rbN;
    // 库仑摩擦
    const tx = -ny;
    const ty = nx;
    const raT = rax * ty - ray * tx;
    const rbT = rbx * ty - rby * tx;
    const wt = iA + iIA * raT * raT + iB + iIB * rbT * rbT;
    if (wt <= 0) return;
    const vt = rvx * tx + rvy * ty;
    let jt = -vt / wt;
    const mf = MU * jn;
    if (jt > mf) jt = mf;
    else if (jt < -mf) jt = -mf;
    vx[ia] -= tx * jt * iA;
    vy[ia] -= ty * jt * iA;
    w[ia] -= jt * iIA * raT;
    vx[ib] += tx * jt * iB;
    vy[ib] += ty * jt * iB;
    w[ib] += jt * iIB * rbT;
    if (-vn > IMPACT_MIN) {
      this.recordImpact(A.type, -vn);
      this.recordImpact(B.type, -vn);
    }
  }

  private solveStickVelocity(s: Capsule, dt: number): void {
    const box = this.aabb;
    this.stickAABB(s, box);
    const g = this.grains;
    const n = g.length;
    for (let i = 0; i < n; i++) {
      const b = g[i];
      const mnx = this.minX[i];
      if (mnx === Infinity || mnx > box[1] || this.maxX[i] < box[0] || this.minY[i] > box[3] || this.maxY[i] < box[2]) continue;
      if (b.gripped || b.sleeping) continue;
      if (!contactStick(s.ax, s.ay, s.bx, s.by, s.r, b, 0.5) && !contactTip(s.ax, s.ay, b, 0.5)) continue;
      const { nx, ny, cx, cy } = CT;
      capsuleVelocity(s, capsuleParam(s, cx, cy), dt, this.sv);
      let vx = this.vx[i];
      let vy = this.vy[i];
      let w = this.w[i];
      const rx = cx - b.x;
      const ry = cy - b.y;
      const vcx = vx - w * ry;
      const vcy = vy + w * rx;
      const rvx = vcx - this.sv[0];
      const rvy = vcy - this.sv[1];
      const vn = rvx * nx + rvy * ny;
      if (vn >= 0) continue;
      const raN = rx * ny - ry * nx;
      const wn = b.invM + b.invI * raN * raN;
      const jn = -vn / wn;
      vx += nx * jn * b.invM;
      vy += ny * jn * b.invM;
      w += jn * b.invI * raN;
      const tx = -ny;
      const ty = nx;
      const vt = rvx * tx + rvy * ty;
      const raT = rx * ty - ry * tx;
      const wt = b.invM + b.invI * raT * raT;
      let jt = -vt / wt;
      const mf = MU_STICK * jn;
      if (jt > mf) jt = mf;
      else if (jt < -mf) jt = -mf;
      vx += tx * jt * b.invM;
      vy += ty * jt * b.invM;
      w += jt * b.invI * raT;
      this.vx[i] = vx;
      this.vy[i] = vy;
      this.w[i] = w;
    }
  }

  private solveWallVelocity(): void {
    const { x0, y0, x1, y1 } = this.walls;
    const g = this.grains;
    const vx = this.vx;
    const vy = this.vy;
    const w = this.w;
    for (let i = 0; i < g.length; i++) {
      const b = g[i];
      if (b.sleeping || b.flying) continue;
      let x = vx[i];
      let y = vy[i];
      let ww = w[i];
      let hit = false;
      if (!b.entering && b.y - b.ey <= y0 + SLOP && y < 0) {
        y = 0;
        x *= 0.85;
        ww *= 0.75;
        hit = true;
      } else if (b.y + b.ey >= y1 - SLOP && y > 0) {
        y = 0;
        x *= 0.85;
        ww *= 0.75;
        hit = true;
      }
      if (b.x - b.ex <= x0 + SLOP && x < 0) {
        x = 0;
        y *= 0.85;
        ww *= 0.75;
        hit = true;
      } else if (b.x + b.ex >= x1 - SLOP && x > 0) {
        x = 0;
        y *= 0.85;
        ww *= 0.75;
        hit = true;
      }
      if (hit) {
        vx[i] = x;
        vy[i] = y;
        w[i] = ww;
      }
    }
  }

  private finish(dt: number): void {
    const g = this.grains;
    const vx = this.vx;
    const vy = this.vy;
    const w = this.w;
    const lin2 = SLEEP_LIN * SLEEP_LIN;
    for (let i = 0; i < g.length; i++) {
      const b = g[i];
      if (b.flying || b.sleeping) continue;
      let x = vx[i];
      let y = vy[i];
      let ww = w[i];
      const sp = Math.hypot(x, y);
      if (sp > MAX_SPEED) {
        const k = MAX_SPEED / sp;
        x *= k;
        y *= k;
      }
      if (ww > MAX_ANG) ww = MAX_ANG;
      else if (ww < -MAX_ANG) ww = -MAX_ANG;
      b.px = b.x - x * dt;
      b.py = b.y - y * dt;
      b.pa = b.a - ww * dt;
      if (b.gripped) {
        b.sleepT = 0;
        continue;
      }
      if (x * x + y * y < lin2 && Math.abs(ww) < SLEEP_ANG) {
        b.sleepT += dt;
        if (b.sleepT >= SLEEP_TIME) {
          b.sleeping = true;
          b.px = b.x;
          b.py = b.y;
          b.pa = b.a;
        }
      } else {
        b.sleepT = 0;
      }
    }
  }
}

export const GRAIN_TYPE_COUNT = 2;
export type { GrainType as TGrainType };
export { LENTIL, RICE };
