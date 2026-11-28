import { roundRectPath } from '../core/math';
import type { Layout, Zone } from '../game/layout';

/** 静态背景：深灰磨砂桌面 + 顶部柔光 + 细噪点 + 暗角 + 收集区（浅凹盘） */
export function renderBackground(canvas: HTMLCanvasElement, layout: Layout, dpr: number): void {
  const px = layout.scale;
  const W = Math.round(layout.cssW);
  const H = Math.round(layout.cssH);
  canvas.width = Math.round(W * dpr);
  canvas.height = Math.round(H * dpr);
  canvas.style.width = `${W}px`;
  canvas.style.height = `${H}px`;
  const ctx = canvas.getContext('2d')!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);

  // 桌面底色
  ctx.fillStyle = '#2a2c30';
  ctx.fillRect(0, 0, W, H);

  // 顶部柔光（像一盏灯在上方）
  let g = ctx.createRadialGradient(W * 0.5, -H * 0.15, 0, W * 0.5, -H * 0.15, H * 1.05);
  g.addColorStop(0, 'rgba(255,250,240,0.10)');
  g.addColorStop(0.5, 'rgba(255,250,240,0.035)');
  g.addColorStop(1, 'rgba(255,250,240,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);

  // 细噪点（磨砂质感）
  const tile = makeNoiseTile();
  if (tile) {
    const pat = ctx.createPattern(tile, 'repeat');
    if (pat) {
      ctx.globalAlpha = 0.075;
      ctx.fillStyle = pat;
      ctx.fillRect(0, 0, W, H);
      ctx.globalAlpha = 1;
    }
  }

  // 收集区
  if (layout.zones) {
    drawZone(ctx, layout.zones.rice, px, 'rgba(243,232,200,0.9)');
    drawZone(ctx, layout.zones.lentil, px, 'rgba(240,160,60,0.9)');
  }

  // 触控布局：游戏区下缘一道柔和的“桌边”阴影，提示手部区域从这里开始
  if (layout.touch && layout.handCss > 0) {
    const edgeY = (layout.pf.y + layout.pf.h) * px;
    const eg = ctx.createLinearGradient(0, edgeY - 2, 0, edgeY + 28 * px);
    eg.addColorStop(0, 'rgba(0,0,0,0.28)');
    eg.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = eg;
    ctx.fillRect(0, edgeY - 2, W, 28 * px + 2);
  }

  // 暗角
  g = ctx.createRadialGradient(W * 0.5, H * 0.5, Math.min(W, H) * 0.35, W * 0.5, H * 0.5, Math.max(W, H) * 0.78);
  g.addColorStop(0, 'rgba(0,0,0,0)');
  g.addColorStop(1, 'rgba(0,0,0,0.32)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
}

function drawZone(ctx: CanvasRenderingContext2D, z: Zone, px: number, tint: string): void {
  const r = z.rect;
  const x = r.x * px;
  const y = r.y * px;
  const w = r.w * px;
  const h = r.h * px;
  const rad = z.radius * px;

  // 外圈：比桌面更暗的一圈，让盘子"凹"进去
  ctx.save();
  roundRectPath(ctx, x - 3 * px, y - 3 * px, w + 6 * px, h + 6 * px, rad + 3 * px);
  ctx.fillStyle = 'rgba(0,0,0,0.22)';
  ctx.fill();
  ctx.restore();
  // 盘底：略亮的磨砂面
  ctx.save();
  const bg = ctx.createLinearGradient(0, y, 0, y + h);
  bg.addColorStop(0, '#3f4249');
  bg.addColorStop(1, '#44474e');
  roundRectPath(ctx, x, y, w, h, rad);
  ctx.fillStyle = bg;
  ctx.fill();
  ctx.restore();

  // 内部：浅凹盘（顶部内阴影 + 底部微亮边）
  ctx.save();
  roundRectPath(ctx, x, y, w, h, rad);
  ctx.clip();
  let g = ctx.createLinearGradient(0, y, 0, y + h);
  g.addColorStop(0, 'rgba(0,0,0,0.34)');
  g.addColorStop(0.16, 'rgba(0,0,0,0.06)');
  g.addColorStop(0.9, 'rgba(255,255,255,0)');
  g.addColorStop(1, 'rgba(255,255,255,0.07)');
  ctx.fillStyle = g;
  ctx.fillRect(x, y, w, h);
  // 极淡的类型色调
  g = ctx.createRadialGradient(x + w / 2, y + h / 2, 0, x + w / 2, y + h / 2, Math.max(w, h) * 0.6);
  g.addColorStop(0, tint.replace('0.9', '0.06'));
  g.addColorStop(1, tint.replace('0.9', '0'));
  ctx.fillStyle = g;
  ctx.fillRect(x, y, w, h);
  ctx.restore();

  // 边线
  roundRectPath(ctx, x + 0.5, y + 0.5, w - 1, h - 1, rad);
  ctx.strokeStyle = 'rgba(255,255,255,0.2)';
  ctx.lineWidth = 1;
  ctx.stroke();
}

let noiseTile: HTMLCanvasElement | null = null;
function makeNoiseTile(): HTMLCanvasElement | null {
  if (noiseTile) return noiseTile;
  const size = 128;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  if (!ctx) return null;
  const img = ctx.createImageData(size, size);
  let seed = 12345;
  for (let i = 0; i < img.data.length; i += 4) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const v = 120 + ((seed >>> 24) & 0x7f);
    img.data[i] = v;
    img.data[i + 1] = v;
    img.data[i + 2] = v;
    img.data[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  noiseTile = c;
  return c;
}

