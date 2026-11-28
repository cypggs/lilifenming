import { clamp } from '../core/math';
import type { Rect } from '../core/types';
import type { Mode } from './modes';

export interface Zone {
  rect: Rect;
  radius: number;
}

export interface Layout {
  cssW: number;
  cssH: number;
  scale: number;
  W: number;
  H: number;
  /** 触控握持模型：手部区域（游戏区下方），及竹签长度（世界单位） */
  touch: boolean;
  handCss: number;
  stickLength: number;
  pf: Rect;
  pile: { cx: number; cy: number; rx: number; ry: number };
  zones: { rice: Zone; lentil: Zone } | null;
  portrait: boolean;
  topCss: number;
  bottomCss: number;
}

export const GRAIN = {
  lentilR: [4.3, 5.3],
  riceR: [2.4, 2.9],
  riceH: [4.6, 6.2],
  avgArea: 76,
};

export function computeLayout(cssW: number, cssH: number, topCss: number, bottomCss: number, count: number, mode: Mode, touch = false): Layout {
  const portrait = cssH >= cssW * 1.05;
  const zoom = clamp(Math.sqrt(count / 360), 1, 1.7);
  const scale = clamp(Math.min(cssW / 340, cssH / 560), 0.9, 2.2) / zoom;
  const W = cssW / scale;
  const H = cssH / scale;
  const mx = 6;
  // 触控握持模型：游戏区下方留出“手部区域”，保证收集区底部在签尖可达范围内
  let handCss = 0;
  let stickLength = 0;
  if (touch) {
    handCss = Math.max(bottomCss + 30, (portrait ? 0.3 : 0.24) * cssH);
    const reach = (handCss - bottomCss) / scale + 2;
    stickLength = Math.max(60, Math.min(0.24 * H, reach));
  }
  const pf: Rect = { x: mx, y: topCss / scale, w: W - mx * 2, h: H - (topCss + Math.max(handCss, bottomCss)) / scale };

  // 混合堆：椭圆，面积按颗粒数
  // 宽松撒放的椭圆（RSA 饱和密度约 0.55；略小以让少量颗粒轻微重叠填缝）
  const area = (count * GRAIN.avgArea) / 0.64;
  let rx = portrait ? pf.w * 0.46 : pf.w * 0.3;
  let ry = area / (Math.PI * rx);
  const ryMax = pf.h * (portrait ? 0.2 : 0.22);
  if (ry > ryMax) {
    ry = ryMax;
    rx = Math.min(pf.w * (portrait ? 0.49 : 0.45), area / (Math.PI * ry));
  }
  const cy = pf.y + ry + pf.h * 0.03;

  let zones: Layout['zones'] = null;
  if (mode !== 'zen') {
    const zw = portrait ? pf.w * 0.46 : pf.w * 0.26;
    const zh = portrait ? pf.h * (touch ? 0.28 : 0.26) : pf.h * 0.3;
    const bottom = pf.y + pf.h - 6;
    zones = {
      rice: { rect: { x: pf.x + 3, y: bottom - zh, w: zw, h: zh }, radius: 16 },
      lentil: { rect: { x: pf.x + pf.w - 3 - zw, y: bottom - zh, w: zw, h: zh }, radius: 16 },
    };
  }
  return { cssW, cssH, scale, W, H, touch, handCss, stickLength, pf, pile: { cx: pf.x + pf.w / 2, cy, rx, ry }, zones, portrait, topCss, bottomCss };
}

export function inRect(r: Rect, x: number, y: number): boolean {
  return x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;
}
