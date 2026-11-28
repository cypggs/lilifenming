import type { PointerInfo } from './types';

/**
 * 统一指针输入（Pointer Events）：鼠标、触摸、多点触控。
 * 触摸时签尖显示在手指上方一点，避免被手指遮挡。
 */
export class Input {
  pointers = new Map<number, PointerInfo>();
  /** 是否使用鼠标设备（用于提示文案）；启动时按媒体查询预判 */
  hasMouse = typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(hover: hover) and (pointer: fine)').matches;
  touchOffsetCss = 18;
  scale = 1;
  onFirstInteraction: (() => void) | null = null;
  private interacted = false;

  constructor(private el: HTMLCanvasElement) {}

  attach(): void {
    const el = this.el;
    const toWorld = (cx: number, cy: number, touch: boolean) => {
      const rect = el.getBoundingClientRect();
      const x = (cx - rect.left) / this.scale;
      let y = (cy - rect.top) / this.scale;
      if (touch) y -= this.touchOffsetCss / this.scale;
      return { x, y };
    };
    const first = () => {
      if (!this.interacted) {
        this.interacted = true;
        this.onFirstInteraction?.();
      }
    };

    el.addEventListener(
      'pointerdown',
      (e) => {
        e.preventDefault();
        try {
          el.setPointerCapture(e.pointerId);
        } catch {
          /* ignore */
        }
        const touch = e.pointerType !== 'mouse';
        if (!touch) this.hasMouse = true;
        const w = toWorld(e.clientX, e.clientY, touch);
        this.pointers.set(e.pointerId, { id: e.pointerId, x: w.x, y: w.y, down: true, touch });
        first();
      },
      { passive: false },
    );

    el.addEventListener(
      'pointermove',
      (e) => {
        const touch = e.pointerType !== 'mouse';
        if (!touch) this.hasMouse = true;
        const p = this.pointers.get(e.pointerId);
        const w = toWorld(e.clientX, e.clientY, touch);
        if (p) {
          p.x = w.x;
          p.y = w.y;
        } else if (!touch) {
          // 鼠标悬停：存在但未按下
          this.pointers.set(e.pointerId, { id: e.pointerId, x: w.x, y: w.y, down: false, touch: false });
        }
      },
      { passive: true },
    );

    const up = (e: PointerEvent) => {
      const p = this.pointers.get(e.pointerId);
      if (!p) return;
      if (e.pointerType === 'mouse') {
        p.down = false;
      } else {
        this.pointers.delete(e.pointerId);
      }
    };
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', (e) => this.pointers.delete(e.pointerId));
    el.addEventListener('pointerleave', (e) => {
      if (e.pointerType === 'mouse' && !this.pointers.get(e.pointerId)?.down) this.pointers.delete(e.pointerId);
    });
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    window.addEventListener('blur', () => this.pointers.clear());
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.pointers.clear();
    });
    // 防止 iOS 双击缩放 / 橡皮筋
    el.addEventListener('touchstart', (e) => e.preventDefault(), { passive: false });
    el.addEventListener('touchmove', (e) => e.preventDefault(), { passive: false });
  }
}
