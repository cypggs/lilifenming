/**
 * 竹签控制器 v2
 *
 * 触摸（手机）—— 握持模型：
 *   手指 = 竹签底部（握持点 Handle），签尖（Tip）= 握持点 + 固定签长 × 角度，
 *   角度由二阶动力学算出：手部水平加速度耦合（签尖滞后摆动）+ 回复力 + 阻尼。
 *   快速甩动时签尖有明显拖尾，慢速时几乎无延迟，不影响精度。
 *     - 夹取模式 + 单指：一双手筷（两签并行、签尖可闭合）。状态机：
 *         HOLDING（可轻拨）→ 松开：签尖 16 单位内有颗粒则 PINCH → CARRYING（运动学跟随）→ 再按住拖动 → 松开 DROP。
 *     - 拨动模式 + 单指：一根竹签，签尖推拨。
 *     - 双指：左右手各握一根，按 pointerId 固定映射，独立移动/旋转，签尖真实推拨。
 *
 * 鼠标（桌面）—— 保持原有操作：
 *   拨动：签尖跟随鼠标；夹取：双签中点跟随鼠标，按住闭合夹取、松开放下。
 */
import { makeCapsule, type Capsule } from './physics';
import { RICE, type Grain, type PointerInfo } from './types';

export type StickMode = 'single' | 'dual';

export interface StickView {
  ax: number;
  ay: number;
  bx: number;
  by: number;
  r: number;
  alpha: number;
  lifted: boolean;
  /** 触控握持模型：显示握持点指示 */
  handle?: [number, number];
}

export interface StickState {
  hx: number;
  hy: number;
  th: number;
  w: number;
  tipX: number;
  tipY: number;
  buttX: number;
  buttY: number;
  alpha: number;
  vx: number;
  vy: number;
  ax: number;
  inited: boolean;
}

export interface StickEvents {
  onGrip(g: Grain): void;
  onRelease(g: Grain, vx: number, vy: number): void;
  onSecondFinger(): void;
}

export const OPEN_SPREAD = 30;
export const MIN_SPREAD = 7;
export const STICK_MARGIN = 2.2;
export const PINCH_RADIUS = 16;
/** 角度动力学参数 */
const ANG_RESTORE = 81; // 1/s²
const ANG_DAMP = 18; // 1/s
const ANG_ACC_COUPLE = 0.6;
const ANG_MAX = 0.45;
const HANDLE_SMOOTH = 30; // 1/s

export function gripDistance(g: Grain): number {
  return g.h > 0 ? (g.h + g.r) * 1.5 : g.r * 2.0;
}

function newStick(): StickState {
  return { hx: 0, hy: 0, th: 0, w: 0, tipX: 0, tipY: 0, buttX: 0, buttY: 0, alpha: 0, vx: 0, vy: 0, ax: 0, inited: false };
}

export type TouchPhase = 'idle' | 'holding' | 'carrying' | 'carryDrag';

export class Chopsticks {
  mode: StickMode = 'single';
  radius = 2.4;
  sensitivity = 25;
  bottom = 1000;
  /** 握持模型的签长（世界单位），由布局设置 */
  length = 200;

  // 两根竹签（触控握持模型）
  sticks: [StickState, StickState] = [newStick(), newStick()];
  /** pointerId → 竹签槽位 */
  private slot: [number | null, number | null] = [null, null];
  private prevVx: [number, number] = [0, 0];
  pairSpread = OPEN_SPREAD;
  private pairTargetSpread = OPEN_SPREAD;
  private pairTheta = 0;
  private pairW = 0;
  private pairAx = 0;
  private pairVx = 0;
  private pairMid: [number, number] = [0, 0];
  private pairMidPrev: [number, number] = [0, 0];
  /** 手筷握持点（平滑后的手指位置） */
  private pairH: [number, number] = [0, 0];
  private wasTouchDown = false;
  private wasSplit = false;

  // 鼠标（桌面）旧逻辑状态
  private sx = 0;
  private sy = 0;
  private sInit = false;
  mx = 0;
  my = 0;
  private mInit = false;
  spread = OPEN_SPREAD;
  targetSpread = OPEN_SPREAD;
  closing = false;
  private prevDown = false;

  phase: TouchPhase = 'idle';
  grip: Grain | null = null;
  private gripDist = 0;
  touchActive = false;
  split = false;
  onTable = false;
  visible = false;
  speed = 0;
  /** 签尖最近是否有推拨接触（驱动沙沙声） */
  touching = 0;

  views: StickView[] = [];
  caps: Capsule[] = [];
  events: StickEvents = { onGrip() {}, onRelease() {}, onSecondFinger() {} };
  private prevCaps: Capsule[] = [];

  reset(): void {
    this.grip = null;
    this.phase = 'idle';
    this.sInit = false;
    this.mInit = false;
    this.spread = OPEN_SPREAD;
    this.targetSpread = OPEN_SPREAD;
    this.closing = false;
    this.onTable = false;
    this.pairSpread = OPEN_SPREAD;
    this.pairTargetSpread = OPEN_SPREAD;
    this.pairTheta = 0;
    this.pairW = 0;
    for (const s of this.sticks) {
      s.inited = false;
      s.alpha = 0;
    }
  }

  update(dt: number, pointers: Map<number, PointerInfo>, grains: Grain[], now: number, cancelUp = false): void {
    const list = Array.from(pointers.values());
    const touches = list.filter((p) => p.touch);
    const mice = list.filter((p) => !p.touch);
    // 触控模型具有“粘性”：混合设备上，鼠标没有新的动作前不抢回控制权（避免悬停指针干扰搬运中的颗粒）
    const mouseActive = mice.some((p) => p.down || p.moved);
    if (touches.length > 0 || (this.touchActive && !mouseActive)) {
      this.touchActive = true;
      this.updateTouch(dt, touches, grains, now, cancelUp);
    } else {
      this.touchActive = false;
      this.updateMouse(dt, mice, grains, now);
    }
  }

  // ====================================================================== 触控握持模型

  private updateTouch(dt: number, touches: PointerInfo[], grains: Grain[], now: number, cancelUp: boolean): void {
    const L = this.length;
    const pinchMode = this.mode === 'dual';
    const anyDown = touches.length > 0;

    // ---- pointerId ↔ 竹签槽位映射（双指时固定，直到抬起） ----
    const ids = touches.map((p) => p.id);
    if (this.slot[0] !== null && !ids.includes(this.slot[0])) this.slot[0] = null;
    if (this.slot[1] !== null && !ids.includes(this.slot[1])) this.slot[1] = null;
    for (const id of ids) {
      if (this.slot[0] === id || this.slot[1] === id) continue;
      if (this.slot[0] === null) this.slot[0] = id;
      else if (this.slot[1] === null) {
        this.slot[1] = id;
        // 新手指落下：按 x 坐标决定左右（左→A，右→B）
        const pa = touches.find((p) => p.id === this.slot[0])!;
        const pb = touches.find((p) => p.id === this.slot[1])!;
        if (pa.x > pb.x) {
          this.slot[0] = pb.id;
          this.slot[1] = pa.id;
        }
        if (!pinchMode || !this.grip) this.events.onSecondFinger();
      }
    }

    const carrying = this.phase === 'carrying' || this.phase === 'carryDrag';
    const wantSplit = touches.length >= 2 && !carrying;
    if (this.split && !wantSplit) {
      // 退出双指模式：手筷从两签当前位置的中点继续（不跳回旧位置）
      const a = this.sticks[0];
      const b = this.sticks[1];
      this.pairH[0] = (a.hx + b.hx) * 0.5;
      this.pairH[1] = (a.hy + b.hy) * 0.5;
      this.pairTheta = (a.th + b.th) * 0.5;
      this.pairW = 0;
      this.pairVx = 0;
      this.pairAx = 0;
    }
    this.wasSplit = this.split;
    this.split = wantSplit;

    const kH = 1 - Math.exp(-HANDLE_SMOOTH * dt);

    if (wantSplit) {
      // ---- 双指：两根竹签各自跟随手指（底部） ----
      for (let i = 0; i < 2; i++) {
        const id = this.slot[i];
        const p = touches.find((t) => t.id === id);
        const s = this.sticks[i];
        if (!p) {
          s.alpha += (0 - s.alpha) * (1 - Math.exp(-10 * dt));
          continue;
        }
        this.driveStick(s, i, p.x, p.y, kH, dt, L);
        s.alpha += (1 - s.alpha) * (1 - Math.exp(-14 * dt));
      }
      this.pairSpread += (OPEN_SPREAD - this.pairSpread) * (1 - Math.exp(-8 * dt));
    } else {
      // ---- 单指：手筷（夹取模式）或单签（拨动模式） ----
      const s0 = this.sticks[0];
      const s1 = this.sticks[1];
      const p = touches[0];
      if (p) {
        // 手指 = 握持点的目标；搬运中用稍缓的跟随，像手在空中移动
        const tx = p.x;
        const ty = p.y;
        const kFollow = this.phase === 'carryDrag' ? 1 - Math.exp(-16 * dt) : kH;
        if (!s0.inited) {
          this.pairH[0] = tx; this.pairH[1] = ty; s0.inited = true;
          this.pairMidPrev[0] = tx; this.pairMidPrev[1] = ty - L;
        }
        // 手部水平加速度 → 手筷角度动力学
        const ohx = this.pairH[0];
        const ohy = this.pairH[1];
        const nhx = ohx + (tx - ohx) * kFollow;
        const nhy = ohy + (ty - ohy) * kFollow;
        this.pairH[0] = nhx;
        this.pairH[1] = nhy;
        const vx = (nhx - ohx) / dt;
        const aRaw = (vx - this.pairVx) / dt;
        this.pairAx += (aRaw - this.pairAx) * (1 - Math.exp(-dt / 0.04));
        this.pairVx = vx;
        s0.hx = nhx;
        s0.hy = nhy;
        const acc = -(this.pairAx / L) * ANG_ACC_COUPLE * Math.cos(this.pairTheta) - ANG_RESTORE * this.pairTheta - ANG_DAMP * this.pairW;
        this.pairW += acc * dt;
        this.pairTheta += this.pairW * dt;
        if (this.pairTheta > ANG_MAX) { this.pairTheta = ANG_MAX; this.pairW = Math.min(0, this.pairW); }
        else if (this.pairTheta < -ANG_MAX) { this.pairTheta = -ANG_MAX; this.pairW = Math.max(0, this.pairW); }
        s0.th = this.pairTheta;
        s0.w = this.pairW;
        s1.th = this.pairTheta;
        s1.w = this.pairW;
        // 闭合动画
        const rate = 320 * dt;
        const d = this.pairTargetSpread - this.pairSpread;
        this.pairSpread += Math.abs(d) <= rate ? d : Math.sign(d) * rate;
        this.layoutPair(s0, s1, nhx, nhy, L, pinchMode);
        s0.alpha += (1 - s0.alpha) * (1 - Math.exp(-14 * dt));
        s1.alpha += ((pinchMode ? 1 : 0) - s1.alpha) * (1 - Math.exp(-14 * dt));
      } else {
        // 无手指：原地休息
        this.pairSpread += (this.pairTargetSpread - this.pairSpread) * (1 - Math.exp(-8 * dt));
        const targetA = carrying ? 0.9 : 0.6;
        s0.alpha += (targetA - s0.alpha) * (1 - Math.exp(-6 * dt));
        s1.alpha += ((pinchMode ? targetA : 0) - s1.alpha) * (1 - Math.exp(-6 * dt));
        if (s0.inited) this.layoutPair(s0, s1, this.pairH[0], this.pairH[1], L, pinchMode);
      }

      // ---- 夹取状态机（仅夹取模式、且是单指会话；双指拨动的抬手不触发夹取） ----
      if (pinchMode) {
        const down = anyDown;
        if (this.wasSplit) {
          this.phase = this.grip ? this.phase : 'idle';
        } else if (down && !this.wasTouchDown) {
          if (this.phase === 'carrying') {
            this.phase = 'carryDrag';
          } else if (this.phase === 'idle') {
            this.phase = 'holding';
            this.pairTargetSpread = OPEN_SPREAD;
          }
        } else if (!down && this.wasTouchDown) {
          if (this.phase === 'carryDrag') {
            this.drop(now);
          } else if (this.phase === 'holding' && !cancelUp) {
            this.tryPinch(grains, now);
            if (this.phase === 'holding') this.phase = 'idle';
          } else if (this.phase === 'holding') {
            this.phase = 'idle';
          }
        }
        if (!anyDown && this.phase === 'carryDrag') this.drop(now);
      } else if (this.grip) {
        this.drop(now);
      }
      this.wasTouchDown = anyDown;
    }

    // ---- 携带：颗粒跟随手筷签尖中点（轻微弹簧晃动） ----
    if (this.grip) {
      const g = this.grip;
      const k2 = 1 - Math.exp(-22 * dt);
      g.gx += (this.pairMid[0] - g.gx) * k2;
      g.gy += (this.pairMid[1] - g.gy) * k2;
      if (g.type === RICE) {
        const target = this.pairTheta + Math.PI / 2;
        let d = target - g.ga;
        while (d > Math.PI) d -= Math.PI * 2;
        while (d < -Math.PI) d += Math.PI * 2;
        g.ga += d * k2;
      }
    }

    this.pairMidPrev[0] = this.pairMid[0];
    this.pairMidPrev[1] = this.pairMid[1];

    // ---- 生成视图与物理胶囊 ----
    this.views.length = 0;
    this.caps.length = 0;
    this.speed = 0;
    const onTable = anyDown && !carrying;
    this.onTable = onTable;
    this.visible = this.sticks[0].alpha > 0.01 || this.sticks[1].alpha > 0.01;
    for (let i = 0; i < 2; i++) {
      const s = this.sticks[i];
      if (s.alpha <= 0.01 || !s.inited) continue;
      this.views.push({ ax: s.tipX, ay: s.tipY, bx: s.buttX, by: s.buttY, r: this.radius, alpha: s.alpha, lifted: carrying, handle: [s.hx, s.hy] });
      if (onTable && (i === 0 || this.split)) {
        const c = makeCapsule();
        const prev = this.prevCaps[i];
        c.ax = s.tipX; c.ay = s.tipY; c.bx = s.buttX; c.by = s.buttY; c.r = this.radius + STICK_MARGIN;
        if (prev && prev.r === c.r + 0) {
          c.pax = prev.ax; c.pay = prev.ay; c.pbx = prev.bx; c.pby = prev.by;
        } else {
          c.pax = c.ax; c.pay = c.ay; c.pbx = c.bx; c.pby = c.by;
        }
        // 防止跨帧跳变导致的巨幅速度（手指重新落点）
        const jump = Math.hypot(c.ax - c.pax, c.ay - c.pay);
        if (jump > 60) { c.pax = c.ax; c.pay = c.ay; c.pbx = c.bx; c.pby = c.by; }
        this.caps.push(c);
        this.prevCaps[i] = c;
        const sp = Math.hypot(c.ax - c.pax, c.ay - c.pay) / dt;
        if (sp > this.speed) this.speed = sp;
      } else if (!onTable) {
        this.prevCaps[i] = makeCapsule();
      }
    }
  }

  /** 单根竹签（双指模式）跟随手指：握持点平滑 + 角度动力学 + 几何 */
  private driveStick(s: StickState, i: number, x: number, y: number, kH: number, dt: number, L: number): void {
    if (!s.inited) {
      s.hx = x; s.hy = y; s.inited = true;
      this.prevVx[i] = 0;
    }
    const nhx = s.hx + (x - s.hx) * kH;
    const nhy = s.hy + (y - s.hy) * kH;
    const vx = (nhx - s.hx) / dt;
    const aRaw = (vx - this.prevVx[i]) / dt;
    s.ax += (aRaw - s.ax) * (1 - Math.exp(-dt / 0.04));
    this.prevVx[i] = vx;
    s.hx = nhx;
    s.hy = nhy;
    s.vx = vx;
    const acc = -(s.ax / L) * ANG_ACC_COUPLE * Math.cos(s.th) - ANG_RESTORE * s.th - ANG_DAMP * s.w;
    s.w += acc * dt;
    s.th += s.w * dt;
    if (s.th > ANG_MAX) { s.th = ANG_MAX; s.w = Math.min(0, s.w); }
    else if (s.th < -ANG_MAX) { s.th = -ANG_MAX; s.w = Math.max(0, s.w); }
    const dx = Math.sin(s.th);
    const dy = -Math.cos(s.th);
    s.tipX = s.hx + dx * L;
    s.tipY = s.hy + dy * L;
    s.buttX = s.hx - dx * L * 0.14;
    s.buttY = s.hy - dy * L * 0.14;
  }

  /** 手筷几何：两签握持点相距 ~10 单位，签尖按 pairSpread 张开 */
  private layoutPair(s0: StickState, s1: StickState, hx: number, hy: number, L: number, pinchMode: boolean): void {
    const th = this.pairTheta;
    const dx = Math.sin(th);
    const dy = -Math.cos(th);
    const px = Math.cos(th);
    const py = Math.sin(th);
    const half = pinchMode ? this.pairSpread * 0.5 : 0;
    const gripHalf = pinchMode ? 5 : 0;
    const midX = hx + dx * L;
    const midY = hy + dy * L;
    this.pairMid[0] = midX;
    this.pairMid[1] = midY;
    const place = (s: StickState, side: number) => {
      s.inited = true;
      s.hx = hx + px * gripHalf * side;
      s.hy = hy + py * gripHalf * side;
      s.tipX = midX + px * half * side;
      s.tipY = midY + py * half * side;
      const vx = s.tipX - s.hx;
      const vy = s.tipY - s.hy;
      const len = Math.hypot(vx, vy) || 1;
      s.buttX = s.hx - (vx / len) * L * 0.14;
      s.buttY = s.hy - (vy / len) * L * 0.14;
    };
    place(s0, -1);
    place(s1, 1);
  }

  private tryPinch(grains: Grain[], now: number): void {
    const mx = this.pairMid[0];
    const my = this.pairMid[1];
    let best: Grain | null = null;
    let bestD = PINCH_RADIUS * PINCH_RADIUS;
    for (const g of grains) {
      if (g.flying || g.gripped) continue;
      const ddx = g.x - mx;
      const ddy = g.y - my;
      const d2 = ddx * ddx + ddy * ddy;
      if (d2 < bestD) {
        bestD = d2;
        best = g;
      }
    }
    if (!best) return;
    const g = best;
    g.gripped = true;
    g.sleeping = false;
    g.sleepT = 0;
    g.gx = g.x;
    g.gy = g.y;
    g.ga = g.a;
    g.px = g.x;
    g.py = g.y;
    g.pa = g.a;
    this.grip = g;
    this.gripDist = gripDistance(g) * 0.9;
    this.pairTargetSpread = this.gripDist;
    this.phase = 'carrying';
    this.events.onGrip(g);
    void now;
  }

  private drop(now: number): void {
    const g = this.grip;
    if (!g) return;
    g.gripped = false;
    // 继承部分签尖速度 + 轻微向下“落入”
    const tvx = (this.pairMid[0] - this.pairMidPrev[0]) / (1 / 120);
    const tvy = (this.pairMid[1] - this.pairMidPrev[1]) / (1 / 120);
    const vx = tvx * 0.35;
    const vy = tvy * 0.35 + 45;
    g.px = g.gx - vx / 120;
    g.py = g.gy - vy / 120;
    g.x = g.gx;
    g.y = g.gy;
    g.pa = g.a = g.ga;
    g.landT = now + 120;
    this.grip = null;
    this.pairTargetSpread = OPEN_SPREAD;
    this.phase = 'idle';
    this.events.onRelease(g, vx, vy);
  }

  /** 当前签尖中点（触控手筷）/ 鼠标中点（供提示与测试） */
  get tipMid(): [number, number] {
    return this.touchActive ? [this.pairMid[0], this.pairMid[1]] : [this.mx, this.my];
  }

  // ====================================================================== 鼠标（桌面，保持原逻辑）

  private updateMouse(dt: number, mice: PointerInfo[], grains: Grain[], now: number): void {
    const k = 1 - Math.exp(-this.sensitivity * dt);
    let wantVisible = false;
    let onTable = false;
    let tipAx = 0;
    let tipAy = 0;
    let tipBx = 0;
    let tipBy = 0;
    let tiltA = 0.11;
    let tiltB = 0.11;
    const list = mice;

    if (this.mode === 'single') {
      const p = list[0];
      if (p) {
        wantVisible = true;
        onTable = p.down;
        if (!this.sInit) {
          this.sx = p.x;
          this.sy = p.y;
          this.sInit = true;
        }
        this.sx += (p.x - this.sx) * k;
        this.sy += (p.y - this.sy) * k;
      }
      tipAx = tipBx = this.sx;
      tipAy = tipBy = this.sy;
    } else {
      tiltA = -0.12;
      tiltB = 0.12;
      const p = list[0];
      if (p) {
        wantVisible = true;
        if (!this.mInit) {
          this.mx = p.x; this.my = p.y;
          this.mInit = true;
        }
        this.mx += (p.x - this.mx) * k;
        this.my += (p.y - this.my) * k;
        if (p.down && !this.prevDown) {
          this.closing = true;
          this.targetSpread = MIN_SPREAD;
        }
        if (!p.down) {
          this.closing = false;
          this.targetSpread = OPEN_SPREAD;
        }
        onTable = p.down && !this.closing;
      } else {
        this.closing = false;
        this.targetSpread = OPEN_SPREAD;
      }
      const rate = 400 * dt;
      const d = this.targetSpread - this.spread;
      this.spread += Math.abs(d) <= rate ? d : Math.sign(d) * rate;
      tipAx = this.mx - this.spread * 0.5;
      tipAy = this.my;
      tipBx = this.mx + this.spread * 0.5;
      tipBy = this.my;
    }
    this.prevDown = list.length > 0 ? list[0].down : false;

    // ---- 鼠标夹取逻辑（原样保留） ----
    if (this.mode === 'dual' && list.length > 0) {
      if (!this.grip) {
        if (this.closing) {
          const cand = this.findCandidateMouse(grains);
          if (cand) {
            const gd = gripDistance(cand);
            this.targetSpread = gd;
            if (this.spread <= gd + 0.6) this.gripGrainMouse(cand, gd);
          }
        }
      } else if (this.spread > this.gripDist + 8) {
        this.releaseMouse(now);
      }
    } else if (this.grip && !this.touchActive) {
      this.releaseMouse(now);
    }
    if (this.closing && !this.grip && Math.abs(this.targetSpread - this.spread) < 0.5) this.closing = false;
    if (this.grip) {
      const g = this.grip;
      const k2 = 1 - Math.exp(-34 * dt);
      g.gx += (this.mx - g.gx) * k2;
      g.gy += (this.my - g.gy) * k2;
      if (g.type === RICE) {
        const target = Math.atan2(tipBy - tipAy, tipBx - tipAx);
        let d = target - g.ga;
        while (d > Math.PI) d -= Math.PI * 2;
        while (d < -Math.PI) d += Math.PI * 2;
        g.ga += d * k2;
      }
      onTable = false;
    }

    this.onTable = onTable;
    this.visible = wantVisible;
    this.split = false;

    // ---- 视图与胶囊（签身延伸到屏幕底部之外） ----
    this.views.length = 0;
    this.caps.length = 0;
    this.speed = 0;
    const mAlpha = wantVisible ? 1 : 0;
    for (const s of this.sticks) s.alpha = 0;
    if (!wantVisible) return;
    const r = this.radius;
    const tips = this.mode === 'single' ? [[tipAx, tipAy, tiltA]] : [[tipAx, tipAy, tiltA], [tipBx, tipBy, tiltB]];
    for (let i = 0; i < tips.length; i++) {
      const [tx, ty, tilt] = tips[i];
      const dx = Math.sin(tilt);
      const dy = Math.cos(tilt);
      const L = (this.bottom + 80 - ty) / dy;
      this.views.push({ ax: tx, ay: ty, bx: tx + dx * L, by: ty + dy * L, r, alpha: mAlpha, lifted: !onTable });
      const pr = r + STICK_MARGIN;
      const prev = this.prevCaps[i];
      if (onTable) {
        const c = makeCapsule();
        c.ax = tx; c.ay = ty; c.bx = tx + dx * L; c.by = ty + dy * L; c.r = pr;
        if (prev && prev.r === pr) {
          c.pax = prev.ax; c.pay = prev.ay; c.pbx = prev.bx; c.pby = prev.by;
        } else {
          c.pax = c.ax; c.pay = c.ay; c.pbx = c.bx; c.pby = c.by;
        }
        const jump = Math.hypot(c.ax - c.pax, c.ay - c.pay);
        if (jump > 60) { c.pax = c.ax; c.pay = c.ay; c.pbx = c.bx; c.pby = c.by; }
        this.caps.push(c);
        this.prevCaps[i] = c;
        const sp = jump / dt;
        if (sp > this.speed) this.speed = sp;
      } else {
        this.prevCaps[i] = makeCapsule();
      }
    }
    void grains;
  }

  private findCandidateMouse(grains: Grain[]): Grain | null {
    let best: Grain | null = null;
    let bestD = 18 * 18;
    for (const g of grains) {
      if (g.flying || g.gripped) continue;
      const dx = g.x - this.mx;
      const dy = g.y - this.my;
      const d2 = dx * dx + dy * dy;
      if (d2 < bestD) {
        bestD = d2;
        best = g;
      }
    }
    return best;
  }

  private gripGrainMouse(g: Grain, gd: number): void {
    g.gripped = true;
    g.sleeping = false;
    g.sleepT = 0;
    g.gx = g.x;
    g.gy = g.y;
    g.ga = g.a;
    g.px = g.x;
    g.py = g.y;
    g.pa = g.a;
    this.grip = g;
    this.gripDist = gd;
    this.phase = 'carrying';
    this.events.onGrip(g);
  }

  private releaseMouse(now: number): void {
    const g = this.grip;
    if (!g) return;
    g.gripped = false;
    g.landT = now + 160;
    this.grip = null;
    this.phase = 'idle';
    this.events.onRelease(g, 0, 0);
  }
}
