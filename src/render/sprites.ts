/**
 * 预渲染精灵：扁豆 / 大米（多色变体）、柔和投影、竹签投影。
 * 全部在离屏 canvas 上按设备像素比渲染，运行时只做 drawImage，保证移动端流畅。
 */
import { TAU, hsl, roundRectPath } from '../core/math';
import { GRAIN } from '../game/layout';

/** 大米长宽比（半段长 / 半径） */
export const RICE_SHAPES = [1.75, 2.15, 2.55];

export interface SpriteSet {
  px: number;
  lentils: HTMLCanvasElement[];
  rices: HTMLCanvasElement[]; // variant = color*3 + shape
  riceDims: Array<{ h: number; r: number }>; // 各形状的基准尺寸（单位）
  lentilR: number; // 渲染基准（单位）
  riceH: number; // 最长形状的半段长
  riceR: number;
  pad: number; // 单位
  shadowCircle: HTMLCanvasElement;
  shadowCircleUnits: number; // 精灵覆盖的总尺寸（单位）
  shadowRice: HTMLCanvasElement;
  shadowRiceWUnits: number;
  shadowRiceHUnits: number;
  liftedShadowCircle: HTMLCanvasElement;
  liftedShadowCircleUnits: number;
  liftedShadowRice: HTMLCanvasElement;
  liftedShadowRiceWUnits: number;
  liftedShadowRiceHUnits: number;
  stickShadow: HTMLCanvasElement;
}

function mk(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.ceil(w));
  c.height = Math.max(1, Math.ceil(h));
  return c;
}

function lentilSprite(R: number, hue: number, sat: number, light: number): HTMLCanvasElement {
  const pad = 2.5;
  const size = Math.ceil((R + pad) * 2);
  const c = mk(size, size);
  const ctx = c.getContext('2d')!;
  ctx.translate(size / 2, size / 2);
  let g = ctx.createRadialGradient(-R * 0.28, -R * 0.32, R * 0.05, 0, 0, R);
  g.addColorStop(0, hsl(hue + 4, sat, light + 13));
  g.addColorStop(0.5, hsl(hue, sat, light + 1));
  g.addColorStop(0.85, hsl(hue - 3, sat, light - 7));
  g.addColorStop(1, hsl(hue - 6, sat - 5, light - 18));
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(0, 0, R, 0, TAU);
  ctx.fill();
  g = ctx.createRadialGradient(R * 0.45, R * 0.5, 0, R * 0.45, R * 0.5, R * 0.85);
  g.addColorStop(0, 'rgba(70,25,0,0.30)');
  g.addColorStop(1, 'rgba(70,25,0,0)');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(0, 0, R, 0, TAU);
  ctx.fill();
  g = ctx.createRadialGradient(-R * 0.38, -R * 0.4, 0, -R * 0.38, -R * 0.4, R * 0.6);
  g.addColorStop(0, 'rgba(255,244,220,0.5)');
  g.addColorStop(1, 'rgba(255,244,220,0)');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(0, 0, R, 0, TAU);
  ctx.fill();
  ctx.save();
  ctx.translate(R * 0.28, R * 0.1);
  ctx.rotate(-0.5);
  ctx.fillStyle = 'rgba(255,236,190,0.38)';
  ctx.beginPath();
  ctx.ellipse(0, 0, R * 0.24, R * 0.14, 0, 0, TAU);
  ctx.fill();
  ctx.restore();
  ctx.strokeStyle = 'rgba(110,45,0,0.22)';
  ctx.lineWidth = Math.max(1, R * 0.07);
  ctx.beginPath();
  ctx.arc(0, 0, R * 0.965, 0, TAU);
  ctx.stroke();
  return c;
}

function riceSprite(hp: number, rp: number, hue: number, sat: number, light: number): HTMLCanvasElement {
  const pad = 2.5;
  const W = Math.ceil(hp * 2 + rp * 2 + pad * 2);
  const H = Math.ceil(rp * 2 + pad * 2);
  const c = mk(W, H);
  const ctx = c.getContext('2d')!;
  ctx.translate(W / 2, H / 2);
  roundRectPath(ctx, -hp, -rp, hp * 2, rp * 2, rp);
  let g = ctx.createLinearGradient(0, -rp, 0, rp);
  g.addColorStop(0, hsl(hue - 2, sat + 4, light - 12));
  g.addColorStop(0.3, hsl(hue + 2, sat - 6, light + 5));
  g.addColorStop(0.6, hsl(hue + 2, sat - 8, light + 4));
  g.addColorStop(1, hsl(hue - 3, sat + 4, light - 16));
  ctx.fillStyle = g;
  ctx.fill();
  ctx.save();
  roundRectPath(ctx, -hp, -rp, hp * 2, rp * 2, rp);
  ctx.clip();
  g = ctx.createLinearGradient(-hp, 0, hp, 0);
  g.addColorStop(0, 'rgba(255,255,240,0)');
  g.addColorStop(0.3, 'rgba(255,255,240,0.38)');
  g.addColorStop(0.7, 'rgba(255,255,240,0.38)');
  g.addColorStop(1, 'rgba(255,255,240,0)');
  ctx.fillStyle = g;
  ctx.fillRect(-hp, -rp * 0.4, hp * 2, rp * 0.8);
  ctx.fillStyle = 'rgba(255,255,255,0.45)';
  roundRectPath(ctx, -hp * 0.72, -rp * 0.74, hp * 1.44, rp * 0.36, rp * 0.18);
  ctx.fill();
  ctx.fillStyle = 'rgba(120,90,40,0.12)';
  ctx.fillRect(-hp, rp * 0.55, hp * 2, rp * 0.5);
  ctx.restore();
  ctx.strokeStyle = 'rgba(120, 92, 45, 0.38)';
  ctx.lineWidth = 1;
  roundRectPath(ctx, -hp, -rp, hp * 2, rp * 2, rp);
  ctx.stroke();
  return c;
}

function shadowSprite(wU: number, hU: number, blurU: number, shape: 'circle' | 'capsule', px: number): { c: HTMLCanvasElement; wU: number; hU: number } {
  const blur = blurU * px;
  const extra = 6;
  const W = Math.ceil(wU * px + blur * 2 + extra);
  const H = Math.ceil(hU * px + blur * 2 + extra);
  const c = mk(W, H);
  const ctx = c.getContext('2d')!;
  ctx.shadowColor = 'rgba(0,0,0,0.95)';
  ctx.shadowBlur = blur;
  const off = W + 20;
  ctx.shadowOffsetX = off;
  ctx.fillStyle = '#000';
  ctx.translate(-off, 0);
  if (shape === 'circle') {
    ctx.beginPath();
    ctx.arc(W / 2, H / 2, (wU * px) / 2, 0, TAU);
    ctx.fill();
  } else {
    roundRectPath(ctx, (W - wU * px) / 2, (H - hU * px) / 2, wU * px, hU * px, (hU * px) / 2);
    ctx.fill();
  }
  return { c, wU: W / px, hU: H / px };
}

export function buildSprites(px: number): SpriteSet {
  const lentilR = GRAIN.lentilR[1];
  const riceR = GRAIN.riceR[1];
  const shapes = RICE_SHAPES;
  const riceDims = shapes.map((a) => ({ h: riceR * a, r: riceR }));
  const riceH = riceR * shapes[shapes.length - 1];
  const lentilHues = [30, 34, 27, 37, 32, 25];
  const lentils = lentilHues.map((h, i) => lentilSprite(lentilR * px, h, 86 + (i % 3) * 3, 55 + ((i * 7) % 3) * 2.5));
  const riceHues = [46, 48, 44, 50, 47, 45];
  const rices: HTMLCanvasElement[] = [];
  for (let c = 0; c < 6; c++) {
    for (let s = 0; s < shapes.length; s++) {
      rices.push(riceSprite(riceDims[s].h * px, riceR * px, riceHues[c], 42 + (c % 3) * 6, 74 + ((c * 5) % 3) * 2));
    }
  }
  const sc = shadowSprite(lentilR * 2, lentilR * 2, 2.2, 'circle', px);
  const sr = shadowSprite(riceH * 2 + riceR * 2, riceR * 2, 2.0, 'capsule', px);
  const lc = shadowSprite(lentilR * 2, lentilR * 2, 5, 'circle', px);
  const lr = shadowSprite(riceH * 2 + riceR * 2, riceR * 2, 4.5, 'capsule', px);
  const ss = shadowSprite(120, 4.4, 3, 'capsule', px);
  return {
    px,
    lentils,
    rices,
    riceDims,
    lentilR,
    riceH,
    riceR,
    pad: 2.5,
    shadowCircle: sc.c,
    shadowCircleUnits: sc.wU,
    shadowRice: sr.c,
    shadowRiceWUnits: sr.wU,
    shadowRiceHUnits: sr.hU,
    liftedShadowCircle: lc.c,
    liftedShadowCircleUnits: lc.wU,
    liftedShadowRice: lr.c,
    liftedShadowRiceWUnits: lr.wU,
    liftedShadowRiceHUnits: lr.hU,
    stickShadow: ss.c,
  };
}
