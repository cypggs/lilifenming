/**
 * 双竹签控制器。
 *  - 单签模式：一根竹签，签尖跟随指针；按下 = 落在桌面上（可推动）。
 *  - 双签模式：两根竹签成 "V" 形。
 *      鼠标：移动控制中点，按住 → 两签闭合夹取，松开 → 张开放下。
 *      触摸：单指 = 控制中点（张开，可推）；双指 = 各控制一根，靠近即夹取。
 *  - 夹住的颗粒为运动学体：跟随中点，大米沿两签连线方向，松开时继承速度（可轻抛）。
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
}

export interface StickEvents {
  onGrip(g: Grain): void;
  onRelease(g: Grain): void;
}

export const OPEN_SPREAD = 36;
export const STICK_MARGIN = 2.2;
export const MIN_SPREAD = 7;

export function gripDistance(g: Grain): number {
  return g.h > 0 ? (g.h + g.r) * 1.5 : g.r * 2.0;
}

export class Chopsticks {
  mode: StickMode = 'single';
  radius = 2.4;
  sensitivity = 25;
  bottom = 1000;

  private sx = 0;
  private sy = 0;
  private sInit = false;
  mx = 0;
  my = 0;
  private mInit = false;
  spread = OPEN_SPREAD;
  targetSpread = OPEN_SPREAD;
  closing = false;
  private twoFinger = false;
  t1x = 0;
  t1y = 0;
  t2x = 0;
  t2y = 0;

  onTable = false;
  visible = false;
  alpha = 0;
  grip: Grain | null = null;
  private gripDist = 0;
  private prevDown = false;

  views: StickView[] = [];
  caps: Capsule[] = [];
  speed = 0;
  events: StickEvents = { onGrip() {}, onRelease() {} };

  private prevTips: number[] = [];

  reset(): void {
    this.grip = null;
    this.sInit = false;
    this.mInit = false;
    this.spread = OPEN_SPREAD;
    this.targetSpread = OPEN_SPREAD;
    this.closing = false;
    this.onTable = false;
  }

  update(dt: number, pointers: Map<number, PointerInfo>, grains: Grain[], now: number): void {
    const list = Array.from(pointers.values());
    const k = 1 - Math.exp(-this.sensitivity * dt);
    let wantVisible = false;
    let onTable = false;
    let tipAx = 0;
    let tipAy = 0;
    let tipBx = 0;
    let tipBy = 0;
    let tiltA = 0.11;
    let tiltB = 0.11;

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
      tiltA = tiltB = 0.11;
    } else {
      tiltA = -0.12;
      tiltB = 0.12;
      if (list.length >= 2) {
        const p1 = list[0];
        const p2 = list[1];
        if (!this.mInit) {
          this.t1x = p1.x; this.t1y = p1.y; this.t2x = p2.x; this.t2y = p2.y;
          this.mInit = true;
        }
        this.t1x += (p1.x - this.t1x) * k;
        this.t1y += (p1.y - this.t1y) * k;
        this.t2x += (p2.x - this.t2x) * k;
        this.t2y += (p2.y - this.t2y) * k;
        const prevSpread = this.spread;
        this.mx = (this.t1x + this.t2x) * 0.5;
        this.my = (this.t1y + this.t2y) * 0.5;
        this.spread = Math.hypot(this.t2x - this.t1x, this.t2y - this.t1y);
        this.twoFinger = true;
        this.closing = this.spread < prevSpread - 0.2;
        this.targetSpread = this.spread;
        wantVisible = true;
        onTable = true;
      } else if (list.length === 1) {
        const p = list[0];
        wantVisible = true;
        this.twoFinger = false;
        if (!this.mInit) {
          this.mx = p.x; this.my = p.y;
          this.mInit = true;
        }
        this.mx += (p.x - this.mx) * k;
        this.my += (p.y - this.my) * k;
        if (p.touch) {
          this.targetSpread = OPEN_SPREAD;
          this.closing = false;
          onTable = true;
        } else {
          if (p.down && !this.prevDown) {
            this.closing = true;
            this.targetSpread = MIN_SPREAD;
          }
          if (!p.down) {
            this.closing = false;
            this.targetSpread = OPEN_SPREAD;
          }
          onTable = p.down && !this.closing;
        }
        const rate = 400 * dt;
        const d = this.targetSpread - this.spread;
        this.spread += Math.abs(d) <= rate ? d : Math.sign(d) * rate;
        this.t1x = this.mx - this.spread * 0.5;
        this.t1y = this.my;
        this.t2x = this.mx + this.spread * 0.5;
        this.t2y = this.my;
      } else {
        this.twoFinger = false;
      }
      tipAx = this.t1x;
      tipAy = this.t1y;
      tipBx = this.t2x;
      tipBy = this.t2y;
    }
    this.prevDown = list.length > 0 ? list[0].down : false;

    // ---- 夹取逻辑 ----
    if (this.mode === 'dual' && list.length > 0) {
      if (!this.grip) {
        const closingNow = this.twoFinger ? this.spread < 30 && this.closing : this.closing;
        if (closingNow) {
          const cand = this.findCandidate(grains);
          if (cand) {
            const gd = gripDistance(cand);
            if (!this.twoFinger) this.targetSpread = gd;
            if (this.spread <= gd + 0.6) this.gripGrain(cand, gd, now);
          }
        }
      } else if (this.spread > this.gripDist + 8) {
        this.release(now);
      }
    } else if (this.grip) {
      this.release(now);
    }
    if (!this.twoFinger && this.closing && !this.grip && Math.abs(this.targetSpread - this.spread) < 0.5) this.closing = false;
    if (this.grip) {
      const g = this.grip;
      const k2 = 1 - Math.exp(-34 * dt);
      g.gx += (this.mx - g.gx) * k2;
      g.gy += (this.my - g.gy) * k2;
      if (g.type === RICE) {
        const target = Math.atan2(this.t2y - this.t1y, this.t2x - this.t1x);
        let d = target - g.ga;
        while (d > Math.PI) d -= Math.PI * 2;
        while (d < -Math.PI) d += Math.PI * 2;
        g.ga += d * k2;
      }
      onTable = false; // 夹着时竹签抬起
    }

    this.onTable = onTable;
    this.visible = wantVisible;
    this.alpha += ((wantVisible ? 1 : 0) - this.alpha) * (1 - Math.exp((wantVisible ? -14 : -10) * dt));
    if (!wantVisible && this.alpha < 0.02) this.alpha = 0;

    // ---- 生成视图与物理胶囊 ----
    this.views.length = 0;
    this.caps.length = 0;
    this.speed = 0;
    if (this.alpha <= 0) return;
    const r = this.radius;
    const tips = this.mode === 'single' ? [[tipAx, tipAy, tiltA]] : [[tipAx, tipAy, tiltA], [tipBx, tipBy, tiltB]];
    for (let i = 0; i < tips.length; i++) {
      const [tx, ty, tilt] = tips[i];
      const dx = Math.sin(tilt);
      const dy = Math.cos(tilt);
      const L = (this.bottom + 80 - ty) / dy;
      this.views.push({ ax: tx, ay: ty, bx: tx + dx * L, by: ty + dy * L, r, alpha: this.alpha, lifted: !onTable });
      // 物理半径略大于视觉半径：手感更“推得动”，看起来仍是细签
      const pr = r + STICK_MARGIN;
      const pi = i * 2;
      const ptx = this.prevTips[pi];
      const pty = this.prevTips[pi + 1];
      let vx = 0;
      let vy = 0;
      if (ptx !== undefined) {
        vx = (tx - ptx) / dt;
        vy = (ty - pty) / dt;
      }
      this.prevTips[pi] = tx;
      this.prevTips[pi + 1] = ty;
      if (onTable) {
        const c = makeCapsule();
        c.ax = tx; c.ay = ty; c.bx = tx + dx * L; c.by = ty + dy * L; c.r = pr; c.vx = vx; c.vy = vy;
        this.caps.push(c);
        const sp = Math.hypot(vx, vy);
        if (sp > this.speed) this.speed = sp;
      }
    }
  }

  private findCandidate(grains: Grain[]): Grain | null {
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

  private gripGrain(g: Grain, gd: number, now: number): void {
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
    this.events.onGrip(g);
    void now;
  }

  private release(now: number): void {
    const g = this.grip;
    if (!g) return;
    g.gripped = false;
    g.landT = now + 160;
    this.grip = null;
    this.events.onRelease(g);
  }
}
