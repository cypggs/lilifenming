import { TAU, roundRectPath } from '../core/math';
import type { Grain, GrainType } from '../core/types';
import type { Layout } from '../game/layout';

interface Pop { x: number; y: number; t0: number; type: GrainType }
interface Wave { x: number; y: number; t0: number; speed: number; maxR: number; amp: number }
interface FloatText { x: number; y: number; t0: number; text: string; color: string }
interface ZoneGlow { zone: 'rice' | 'lentil'; t0: number; dur: number }

export const POP_COLORS: Record<GrainType, string> = { 0: '#f3a93c', 1: '#f1e6c6' };

function easeOut(t: number): number {
  return 1 - (1 - t) * (1 - t);
}

/** 视觉反馈：分拣成功的轻弹/光环、完成时的波纹、浮动文字、区域辉光、计数弹跳 */
export class Effects {
  private pops: Pop[] = [];
  private waves: Wave[] = [];
  private texts: FloatText[] = [];
  private glows: ZoneGlow[] = [];
  bumps: Record<'rice' | 'lentil', number> = { rice: -1e9, lentil: -1e9 };

  addPop(x: number, y: number, type: GrainType, now: number): void {
    if (this.pops.length > 60) this.pops.shift();
    this.pops.push({ x, y, t0: now, type });
  }
  addWave(x: number, y: number, now: number, maxR: number, amp = 0.14, speed = 260): void {
    this.waves.push({ x, y, t0: now, speed, maxR, amp });
  }
  addText(x: number, y: number, text: string, color: string, now: number): void {
    this.texts.push({ x, y, t0: now, text, color });
  }
  addGlow(zone: 'rice' | 'lentil', now: number, dur = 900): void {
    this.glows.push({ zone, t0: now, dur });
  }
  bump(zone: 'rice' | 'lentil', now: number): void {
    this.bumps[zone] = now;
  }

  update(now: number): void {
    this.pops = this.pops.filter((p) => now - p.t0 < 420);
    this.waves = this.waves.filter((w) => (now - w.t0) * w.speed < w.maxR + 90);
    this.texts = this.texts.filter((t) => now - t.t0 < 1000);
    this.glows = this.glows.filter((g) => now - g.t0 < g.dur);
  }

  /** 颗粒的视觉缩放（出生弹入 / 落地轻压 / 完成波纹） */
  grainScale(g: Grain, now: number): number {
    let s = 1;
    if (g.born > 0) {
      const t = (now - g.born) / 220;
      if (t < 0) return 0;
      if (t < 1) s *= 0.5 + 0.5 * easeOut(t);
      else g.born = 0;
    }
    if (g.landT > 0) {
      const t = (now - g.landT) / 180;
      if (t >= 0) {
        if (t < 1) s *= 1 + 0.18 * Math.sin(Math.PI * t);
        else g.landT = 0;
      }
    }
    for (const w of this.waves) {
      const d = Math.hypot(g.x - w.x, g.y - w.y);
      const ph = (now - w.t0) * w.speed - d;
      if (ph > 0 && ph < 90) s *= 1 + w.amp * Math.sin((Math.PI * ph) / 90);
    }
    return s;
  }

  drawGlows(ctx: CanvasRenderingContext2D, layout: Layout, now: number): void {
    if (this.glows.length === 0 || !layout.zones) return;
    const px = layout.scale;
    for (const g of this.glows) {
      const z = layout.zones[g.zone];
      const r = z.rect;
      const t = (now - g.t0) / g.dur;
      const a = Math.sin(Math.PI * Math.min(1, Math.max(0, t))) * 0.28;
      const cx = (r.x + r.w / 2) * px;
      const cy = (r.y + r.h / 2) * px;
      const rad = Math.max(r.w, r.h) * px * 0.65;
      const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, rad);
      const col = g.zone === 'rice' ? '243,232,200' : '240,160,60';
      grad.addColorStop(0, `rgba(${col},${a})`);
      grad.addColorStop(1, `rgba(${col},0)`);
      ctx.fillStyle = grad;
      roundRectPath(ctx, r.x * px, r.y * px, r.w * px, r.h * px, z.radius * px);
      ctx.fill();
    }
  }

  drawOver(ctx: CanvasRenderingContext2D, px: number, now: number): void {
    for (const p of this.pops) {
      const t = (now - p.t0) / 420;
      if (t < 0 || t > 1) continue;
      const col = POP_COLORS[p.type];
      const e = easeOut(t);
      ctx.strokeStyle = col;
      ctx.globalAlpha = (1 - t) * 0.7;
      ctx.lineWidth = 1.5 * Math.min(px, 2);
      ctx.beginPath();
      ctx.arc(p.x * px, p.y * px, (3 + 11 * e) * px, 0, TAU);
      ctx.stroke();
      ctx.fillStyle = col;
      for (let k = 0; k < 4; k++) {
        const a = (k / 4) * TAU + 0.785;
        const d = (4 + 13 * e) * px;
        ctx.globalAlpha = (1 - t) * 0.8;
        ctx.beginPath();
        ctx.arc(p.x * px + Math.cos(a) * d, p.y * px + Math.sin(a) * d, 1.6 * (1 - t) * Math.min(px, 2), 0, TAU);
        ctx.fill();
      }
    }
    for (const t of this.texts) {
      const k = (now - t.t0) / 1000;
      if (k < 0 || k > 1) continue;
      ctx.globalAlpha = k < 0.15 ? k / 0.15 : 1 - (k - 0.15) / 0.85;
      ctx.fillStyle = t.color;
      ctx.font = `600 ${Math.round(13 * Math.min(px, 1.6))}px -apple-system, "PingFang SC", "Helvetica Neue", sans-serif`;
      ctx.textAlign = 'center';
      ctx.fillText(t.text, t.x * px, (t.y - 22 * easeOut(k)) * px);
    }
    ctx.globalAlpha = 1;
  }
}
