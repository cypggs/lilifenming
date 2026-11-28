import type { Grain } from '../core/types';
import type { StickView } from '../core/stick';
import { buildSprites, type SpriteSet } from './sprites';
import type { Effects } from './effects';
import type { Layout } from '../game/layout';

export interface RenderScene {
  grains: Grain[];
  views: StickView[];
  effects: Effects;
  layout: Layout;
  /** 收成淡出进度 0..1 */
  harvestProgress(g: Grain, now: number): number;
}

/** 每帧绘制：阴影层 → 颗粒层 → 抬起层 → 竹签 → 特效 */
export class Renderer {
  sprites: SpriteSet | null = null;
  private ctx: CanvasRenderingContext2D;
  private px = 1;

  constructor(private canvas: HTMLCanvasElement) {
    const ctx = canvas.getContext('2d', { alpha: true });
    if (!ctx) throw new Error('Canvas 2D 不可用');
    this.ctx = ctx;
  }

  resize(cssW: number, cssH: number, dpr: number): void {
    this.canvas.width = Math.max(1, Math.round(cssW * dpr));
    this.canvas.height = Math.max(1, Math.round(cssH * dpr));
    this.canvas.style.width = `${cssW}px`;
    this.canvas.style.height = `${cssH}px`;
  }

  /** px = 设备像素 / 世界单位 */
  setUnitPx(px: number): void {
    if (this.sprites && Math.abs(this.sprites.px - px) < 0.01) return;
    this.sprites = buildSprites(px);
  }

  render(scene: RenderScene, now: number): void {
    const ctx = this.ctx;
    const sp = this.sprites;
    if (!sp) return;
    const px = sp.px;
    this.px = px;
    const { grains, views, effects, layout, harvestProgress } = scene;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.globalAlpha = 1;

    effects.drawGlows(ctx, layout, now);

    const offX = 1.4 * px;
    const offY = 2.0 * px;
    const lox = 4 * px;
    const loy = 7 * px;

    // 颗粒层裁剪：滑入的颗粒从顶栏下方"冒出"，不会画到顶栏区域
    ctx.save();
    ctx.beginPath();
    const clipTop = layout.pf.y * px;
    ctx.rect(0, clipTop, this.canvas.width, this.canvas.height - clipTop);
    ctx.clip();

    // ---- 阴影层 ----
    ctx.globalAlpha = 0.4;
    this.forEachGrain(grains, (g) => effects.grainScale(g, now) * (1 - harvestProgress(g, now)), (g, s) => {
      if (g.h === 0) {
        const k = (g.r / sp.lentilR) * s;
        const w = sp.shadowCircleUnits * k * px;
        ctx.drawImage(sp.shadowCircle, g.x * px - w / 2 + offX, g.y * px - w / 2 + offY, w, w);
      } else {
        const k = (g.r / sp.riceR) * s;
        const w = sp.shadowRiceWUnits * ((g.h + g.r) / (sp.riceH + sp.riceR)) * s * px;
        const h = sp.shadowRiceHUnits * k * px;
        ctx.setTransform(Math.cos(g.a), Math.sin(g.a), -Math.sin(g.a), Math.cos(g.a), g.x * px + offX, g.y * px + offY);
        ctx.drawImage(sp.shadowRice, -w / 2, -h / 2, w, h);
      }
    }, false);
    // 抬起的颗粒（夹取 / 飞行）：更大的柔和阴影
    ctx.globalAlpha = 0.3;
    this.forEachGrain(grains, (g) => (g.gripped || g.flying ? effects.grainScale(g, now) * 1.12 : 0), (g, s) => {
      if (g.h === 0) {
        const k = (g.r / sp.lentilR) * s;
        const w = sp.liftedShadowCircleUnits * k * px;
        ctx.drawImage(sp.liftedShadowCircle, g.x * px - w / 2 + lox, g.y * px - w / 2 + loy, w, w);
      } else {
        const k = (g.r / sp.riceR) * s;
        const w = sp.liftedShadowRiceWUnits * ((g.h + g.r) / (sp.riceH + sp.riceR)) * s * px;
        const h = sp.liftedShadowRiceHUnits * k * px;
        ctx.setTransform(Math.cos(g.a), Math.sin(g.a), -Math.sin(g.a), Math.cos(g.a), g.x * px + lox, g.y * px + loy);
        ctx.drawImage(sp.liftedShadowRice, -w / 2, -h / 2, w, h);
      }
    }, true);

    // ---- 颗粒层 ----
    ctx.globalAlpha = 1;
    this.forEachGrain(grains, (g) => effects.grainScale(g, now) * (1 - harvestProgress(g, now)), (g, s) => {
      const hp = harvestProgress(g, now);
      ctx.globalAlpha = 1 - hp;
      if (g.h === 0) {
        const w = sp.lentils[g.variant].width * (g.r / sp.lentilR) * s;
        ctx.drawImage(sp.lentils[g.variant], g.x * px - w / 2, g.y * px - w / 2, w, w);
      } else {
        const spr = sp.rices[g.variant];
        const k = (g.r / sp.riceR) * s;
        const w = spr.width * k;
        const h = spr.height * k;
        ctx.setTransform(Math.cos(g.a), Math.sin(g.a), -Math.sin(g.a), Math.cos(g.a), g.x * px, g.y * px);
        ctx.drawImage(spr, -w / 2, -h / 2, w, h);
      }
    }, false);
    // 抬起层：再画一遍，略放大
    this.forEachGrain(grains, (g) => (g.gripped || g.flying ? effects.grainScale(g, now) * 1.12 : 0), (g, s) => {
      ctx.globalAlpha = 1;
      if (g.h === 0) {
        const w = sp.lentils[g.variant].width * (g.r / sp.lentilR) * s;
        ctx.drawImage(sp.lentils[g.variant], g.x * px - w / 2, g.y * px - w / 2, w, w);
      } else {
        const spr = sp.rices[g.variant];
        const k = (g.r / sp.riceR) * s;
        const w = spr.width * k;
        const h = spr.height * k;
        ctx.setTransform(Math.cos(g.a), Math.sin(g.a), -Math.sin(g.a), Math.cos(g.a), g.x * px, g.y * px);
        ctx.drawImage(spr, -w / 2, -h / 2, w, h);
      }
    }, true);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.restore();

    // ---- 竹签 ----
    for (const v of views) this.drawStick(v);

    // ---- 特效 ----
    effects.drawOver(ctx, px, now);
  }

  /** 先画圆（单位矩阵），再画胶囊（各自矩阵），最后复位矩阵 */
  private forEachGrain(grains: Grain[], scaleOf: (g: Grain) => number, draw: (g: Grain, s: number) => void, liftedOnly: boolean): void {
    const ctx = this.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    for (const g of grains) {
      if (liftedOnly !== (g.gripped || g.flying)) continue;
      if (g.h !== 0) continue;
      const s = scaleOf(g);
      if (s <= 0) continue;
      draw(g, s);
    }
    for (const g of grains) {
      if (liftedOnly !== (g.gripped || g.flying)) continue;
      if (g.h === 0) continue;
      const s = scaleOf(g);
      if (s <= 0) continue;
      draw(g, s);
    }
  }

  private drawStick(v: StickView): void {
    const ctx = this.ctx;
    const sp = this.sprites!;
    const px = this.px;
    if (v.handle) {
      // 握持点指示：指腹下的柔和圆环（真机上多半被手指遮住）
      const [hx, hy] = v.handle;
      ctx.save();
      ctx.globalAlpha = v.alpha * (v.lifted ? 0.12 : 0.28);
      const g = ctx.createRadialGradient(hx * px, hy * px, 2 * px, hx * px, hy * px, 13 * px);
      g.addColorStop(0, 'rgba(255,235,200,0.55)');
      g.addColorStop(0.7, 'rgba(255,235,200,0.12)');
      g.addColorStop(1, 'rgba(255,235,200,0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(hx * px, hy * px, 13 * px, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    const ax = v.ax * px;
    const ay = v.ay * px;
    const L = Math.hypot((v.bx - v.ax) * px, (v.by - v.ay) * px);
    const ang = Math.atan2(v.by - v.ay, v.bx - v.ax);
    const r = Math.max(1.5, v.r * px);
    ctx.save();
    ctx.translate(ax, ay);
    ctx.rotate(ang);
    // 投影
    const so = v.lifted ? { x: 5 * px, y: 8 * px, a: 0.24 } : { x: 2 * px, y: 3 * px, a: 0.36 };
    ctx.save();
    ctx.translate(so.x, so.y);
    const ss = sp.stickShadow;
    const shUnits = ss.height / sp.px;
    const shH = shUnits * (v.r / 2.4) * px;
    ctx.globalAlpha = v.alpha * so.a;
    ctx.drawImage(ss, 0, -shH / 2, L + 2 * px, shH);
    ctx.restore();
    ctx.globalAlpha = v.alpha;
    // 竹身
    const tipLen = 14 * px;
    const grad = ctx.createLinearGradient(0, -r, 0, r);
    grad.addColorStop(0, '#ecd49c');
    grad.addColorStop(0.45, '#d3ab63');
    grad.addColorStop(1, '#98723a');
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(tipLen, -r);
    ctx.lineTo(L, -r);
    ctx.arc(L, 0, r, -Math.PI / 2, Math.PI / 2);
    ctx.lineTo(tipLen, r);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();
    // 竹纤维
    ctx.strokeStyle = 'rgba(95,62,20,0.22)';
    ctx.lineWidth = Math.max(1, r * 0.16);
    ctx.beginPath();
    ctx.moveTo(tipLen + 2 * px, -r * 0.32);
    ctx.lineTo(L, -r * 0.32);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(tipLen + 8 * px, r * 0.34);
    ctx.lineTo(L, r * 0.34);
    ctx.stroke();
    // 高光
    ctx.strokeStyle = 'rgba(255,255,255,0.3)';
    ctx.lineWidth = Math.max(1, r * 0.28);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(tipLen + 3 * px, -r * 0.58);
    ctx.lineTo(L, -r * 0.58);
    ctx.stroke();
    // 削尖的签尖（浅色木质）
    const tg = ctx.createLinearGradient(0, 0, tipLen, 0);
    tg.addColorStop(0, 'rgba(248,236,205,0.95)');
    tg.addColorStop(1, 'rgba(248,236,205,0)');
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(tipLen, -r * 0.92);
    ctx.lineTo(tipLen, r * 0.92);
    ctx.closePath();
    ctx.fillStyle = tg;
    ctx.fill();
    // 轮廓
    ctx.strokeStyle = 'rgba(60,40,10,0.35)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(tipLen, -r);
    ctx.lineTo(L, -r);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(tipLen, r);
    ctx.lineTo(L, r);
    ctx.stroke();
    ctx.restore();
  }
}
