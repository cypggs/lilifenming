import type { Mode } from '../game/modes';
import { MODE_INFO } from '../game/modes';
import type { Settings } from '../game/settings';
import { LIMITS } from '../game/settings';
import type { Layout } from '../game/layout';
import { formatTime } from '../core/math';
import type { StickMode } from '../core/stick';
import type { CompleteStats } from '../game/game';

export interface HudHandlers {
  onMode(m: Mode): void;
  onStickMode(m: StickMode): void;
  onToggleSound(): void;
  onOpenSettings(): void;
  onCloseSettings(): void;
  onAssist(): void;
  onRegenerate(): void;
  onSettingsChange(patch: Partial<Settings>): void;
  onResetSettings(): void;
  onCloseHint(): void;
}

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, html?: string): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (html !== undefined) el.innerHTML = html;
  return el;
}

const ICONS = {
  soundOn: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5 6 9H3v6h3l5 4z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M18.5 5.5a9 9 0 0 1 0 13"/></svg>',
  soundOff: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5 6 9H3v6h3l5 4z"/><path d="m22 9-6 6"/><path d="m16 9 6 6"/></svg>',
  settings: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M4 7h10M18 7h2M4 12h3M11 12h9M4 17h12M20 17h0"/><circle cx="16" cy="7" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="18" cy="17" r="2"/></svg>',
  refresh: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-3-6.7"/><path d="M21 3v6h-6"/></svg>',
  spark: '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M12 2c.6 4.8 2.4 7.4 7.5 8-5.1.6-6.9 3.2-7.5 8-.6-4.8-2.4-7.4-7.5-8C9.6 9.4 11.4 6.8 12 2z"/><path d="M19.5 14.5c.3 2 1 3 3 3.3-2 .3-2.7 1.3-3 3.2-.3-1.9-1-2.9-3-3.2 2-.3 2.7-1.3 3-3.3z" opacity=".7"/></svg>',
  close: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18"/></svg>',
  rice: '<svg viewBox="0 0 20 20" width="16" height="16"><ellipse cx="10" cy="10" rx="7.5" ry="3.2" transform="rotate(-30 10 10)" fill="#efe3c0" stroke="rgba(120,92,45,.5)" stroke-width=".8"/></svg>',
  lentil: '<svg viewBox="0 0 20 20" width="16" height="16"><circle cx="10" cy="10" r="6.5" fill="#ee9d32"/><ellipse cx="8.4" cy="8.2" rx="2" ry="1.2" fill="rgba(255,240,215,.55)"/></svg>',
  check: '<svg viewBox="0 0 48 48" width="44" height="44" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><circle cx="24" cy="24" r="20" stroke-opacity=".35"/><path d="m15 24 6 6 12-13"/></svg>',
};

export class Hud {
  private root: HTMLElement;
  private handlers: HudHandlers;
  private modeBtns = new Map<Mode, HTMLButtonElement>();
  private modeThumb: HTMLElement;
  private stickBtns = new Map<StickMode, HTMLButtonElement>();
  private soundBtn: HTMLButtonElement;
  private assistBtn: HTMLButtonElement;
  private assistBadge: HTMLElement;
  private progress: HTMLElement;
  private progressBar: HTMLElement;
  private progressText: HTMLElement;
  private labelRice: HTMLElement;
  private labelLentil: HTMLElement;
  private countRice: HTMLElement;
  private countLentil: HTMLElement;
  private hint: HTMLElement;
  private sheet: HTMLElement;
  private sheetScrim: HTMLElement;
  private dialog: HTMLElement;
  private toastEl: HTMLElement;
  private toastTimer = 0;
  private sliders = new Map<keyof Settings, { input: HTMLInputElement; value: HTMLElement }>();
  private showAssist = true;

  constructor(root: HTMLElement, handlers: HudHandlers) {
    this.root = root;
    this.handlers = handlers;
    root.innerHTML = '';
    this.build();
    this.soundBtn = root.querySelector('#btn-sound') as HTMLButtonElement;
    this.assistBtn = root.querySelector('#btn-assist') as HTMLButtonElement;
    this.assistBadge = root.querySelector('#assist-badge') as HTMLElement;
    this.progress = root.querySelector('#progress') as HTMLElement;
    this.progressBar = root.querySelector('#progress .bar-fill') as HTMLElement;
    this.progressText = root.querySelector('#progress .text') as HTMLElement;
    this.labelRice = root.querySelector('#label-rice') as HTMLElement;
    this.labelLentil = root.querySelector('#label-lentil') as HTMLElement;
    this.countRice = this.labelRice.querySelector('.count') as HTMLElement;
    this.countLentil = this.labelLentil.querySelector('.count') as HTMLElement;
    this.hint = root.querySelector('#hint') as HTMLElement;
    this.sheet = root.querySelector('#sheet') as HTMLElement;
    this.sheetScrim = root.querySelector('#sheet-scrim') as HTMLElement;
    this.dialog = root.querySelector('#dialog') as HTMLElement;
    this.toastEl = root.querySelector('#toast') as HTMLElement;
    this.modeThumb = root.querySelector('#modes .thumb') as HTMLElement;
  }

  private build(): void {
    const r = this.root;
    // 顶栏
    const top = h('header', 'topbar');
    top.appendChild(h('div', 'brand', `<span class="title">粒粒分明</span><span class="sub">GRAIN THERAPY</span>`));
    const modes = h('nav', 'seg modes');
    modes.id = 'modes';
    modes.appendChild(h('div', 'thumb'));
    (Object.keys(MODE_INFO) as Mode[]).forEach((m) => {
      const b = h('button', undefined, MODE_INFO[m].label);
      b.type = 'button';
      b.dataset.mode = m;
      b.addEventListener('click', () => this.handlers.onMode(m));
      modes.appendChild(b);
      this.modeBtns.set(m, b);
    });
    top.appendChild(modes);
    const actions = h('div', 'actions');
    const sound = h('button', 'icon-btn', ICONS.soundOn);
    sound.id = 'btn-sound';
    sound.type = 'button';
    sound.title = '声音';
    sound.setAttribute('aria-label', '声音开关');
    sound.addEventListener('click', () => this.handlers.onToggleSound());
    const settings = h('button', 'icon-btn', ICONS.settings);
    settings.id = 'btn-settings';
    settings.type = 'button';
    settings.title = '设置';
    settings.setAttribute('aria-label', '设置');
    settings.addEventListener('click', () => this.handlers.onOpenSettings());
    actions.appendChild(sound);
    actions.appendChild(settings);
    top.appendChild(actions);
    r.appendChild(top);

    // 挑战进度
    const prog = h('div', 'progress');
    prog.id = 'progress';
    const pbar = h('div', 'bar');
    pbar.appendChild(h('div', 'bar-fill'));
    prog.appendChild(pbar);
    prog.appendChild(h('span', 'text', ''));
    r.appendChild(prog);

    // 区域标签
    const lr = h('div', 'zone-label', `<span class="ic">${ICONS.rice}</span><span class="name">大米</span><span class="count">0</span>`);
    lr.id = 'label-rice';
    const ll = h('div', 'zone-label', `<span class="ic">${ICONS.lentil}</span><span class="name">扁豆</span><span class="count">0</span>`);
    ll.id = 'label-lentil';
    r.appendChild(lr);
    r.appendChild(ll);

    // 提示（可关闭）
    const hint = h('div', 'hint');
    hint.id = 'hint';
    const hintClose = h('button', 'hint-close', ICONS.close);
    hintClose.type = 'button';
    hintClose.setAttribute('aria-label', '关闭提示');
    hintClose.addEventListener('click', () => this.handlers.onCloseHint());
    hint.appendChild(hintClose);
    r.appendChild(hint);

    // 底部工具栏
    const bar = h('footer', 'toolbar');
    const stickSeg = h('div', 'seg small stick-mode');
    (['single', 'dual'] as StickMode[]).forEach((m) => {
      const b = h('button', undefined, m === 'single' ? '拨动' : '夹取');
      b.type = 'button';
      b.addEventListener('click', () => this.handlers.onStickMode(m));
      stickSeg.appendChild(b);
      this.stickBtns.set(m, b);
    });
    const assist = h('button', 'tool', `${ICONS.spark}<span>辅助</span><em id="assist-badge" class="badge"></em>`);
    assist.title = '辅助整理：自动分拣少量颗粒';
    assist.id = 'btn-assist';
    assist.type = 'button';
    assist.addEventListener('click', () => this.handlers.onAssist());
    const reset = h('button', 'tool', `${ICONS.refresh}<span>重开</span>`);
    reset.title = '重新生成混合颗粒';
    reset.id = 'btn-reset';
    reset.type = 'button';
    reset.addEventListener('click', () => this.handlers.onRegenerate());
    bar.appendChild(stickSeg);
    bar.appendChild(assist);
    bar.appendChild(reset);
    r.appendChild(bar);

    // 设置面板
    const scrim = h('div', 'scrim');
    scrim.id = 'sheet-scrim';
    scrim.addEventListener('click', () => this.handlers.onCloseSettings());
    const sheet = h('section', 'sheet');
    sheet.id = 'sheet';
    const head = h('div', 'sheet-head', `<h2>设置</h2>`);
    const close = h('button', 'icon-btn', ICONS.close);
    close.type = 'button';
    close.addEventListener('click', () => this.handlers.onCloseSettings());
    head.appendChild(close);
    sheet.appendChild(head);
    const body = h('div', 'sheet-body');
    this.buildSlider(body, 'count', '颗粒数量', LIMITS.count, (v) => `${v}`);
    this.buildSlider(body, 'riceRatio', '大米比例', LIMITS.riceRatio, (v) => `${Math.round(v * 100)}%`);
    this.buildSlider(body, 'stickRadius', '竹签粗细', LIMITS.stickRadius, (v) => (v < 1.9 ? '细' : v < 2.9 ? '中' : '粗'));
    this.buildSlider(body, 'sensitivity', '拨动灵敏度', LIMITS.sensitivity, (v) => (v < 19 ? '柔' : v < 32 ? '中' : '快'));
    this.buildSlider(body, 'volume', '音效音量', LIMITS.volume, (v) => `${Math.round(v * 100)}%`);
    const note = h('p', 'note', '调整颗粒数量或比例会重新生成当前场景。挑战模式的最佳用时按配置分别记录。');
    body.appendChild(note);
    const row = h('div', 'sheet-actions');
    const regen = h('button', 'primary', '重新生成混合颗粒');
    regen.type = 'button';
    regen.addEventListener('click', () => {
      this.handlers.onRegenerate();
      this.handlers.onCloseSettings();
    });
    const resetS = h('button', 'ghost', '恢复默认');
    resetS.type = 'button';
    resetS.addEventListener('click', () => this.handlers.onResetSettings());
    row.appendChild(regen);
    row.appendChild(resetS);
    body.appendChild(row);
    sheet.appendChild(body);
    r.appendChild(scrim);
    r.appendChild(sheet);

    // 完成对话框
    const dialog = h('section', 'dialog');
    dialog.id = 'dialog';
    dialog.appendChild(h('div', 'card'));
    r.appendChild(dialog);

    // Toast
    const toast = h('div', 'toast');
    toast.id = 'toast';
    r.appendChild(toast);
  }

  private buildSlider(parent: HTMLElement, key: keyof Settings, label: string, lim: readonly [number, number, number], fmt: (v: number) => string): void {
    const row = h('label', 'slider-row');
    const head = h('div', 'slider-head', `<span>${label}</span>`);
    const value = h('em', undefined, '');
    head.appendChild(value);
    const input = document.createElement('input');
    input.type = 'range';
    input.min = String(lim[0]);
    input.max = String(lim[1]);
    input.step = String(lim[2]);
    input.addEventListener('input', () => {
      const v = parseFloat(input.value);
      this.paintSlider(input, v);
      value.textContent = fmt(v);
      this.handlers.onSettingsChange({ [key]: v } as Partial<Settings>);
    });
    row.appendChild(head);
    row.appendChild(input);
    parent.appendChild(row);
    this.sliders.set(key, { input, value });
    row.dataset.key = key;
    row.dataset.fmt = '';
    (row as HTMLElement & { _fmt?: (v: number) => string })._fmt = fmt;
  }

  private paintSlider(input: HTMLInputElement, v: number): void {
    const min = parseFloat(input.min);
    const max = parseFloat(input.max);
    const p = ((v - min) / (max - min)) * 100;
    input.style.setProperty('--p', `${p}%`);
  }

  updateSettings(s: Settings): void {
    this.sliders.forEach(({ input, value }, key) => {
      const v = s[key] as number;
      input.value = String(v);
      this.paintSlider(input, v);
      const fmt = (input.closest('.slider-row') as HTMLElement & { _fmt?: (v: number) => string })._fmt;
      if (fmt) value.textContent = fmt(v);
    });
    this.setSound(s.muted);
  }

  setMode(m: Mode): void {
    const idx = (Object.keys(MODE_INFO) as Mode[]).indexOf(m);
    this.modeThumb.style.transform = `translateX(${idx * 100}%)`;
    this.modeBtns.forEach((b, k) => b.classList.toggle('on', k === m));
    const zen = m === 'zen';
    this.progress.style.display = m === 'challenge' ? '' : 'none';
    this.showAssist = !zen;
    this.assistBtn.style.display = zen ? 'none' : '';
    this.labelRice.style.display = zen ? 'none' : '';
    this.labelLentil.style.display = zen ? 'none' : '';
    this.setStickMode(this.currentStick());
  }

  setStickMode(m: StickMode): void {
    this.stickBtns.forEach((b, k) => b.classList.toggle('on', k === m));
  }
  private currentStick(): StickMode {
    return (this.stickBtns.get('dual')?.classList.contains('on') ? 'dual' : 'single');
  }

  setSound(muted: boolean): void {
    this.soundBtn.innerHTML = muted ? ICONS.soundOff : ICONS.soundOn;
    this.soundBtn.classList.toggle('off', muted);
  }

  setCounts(rice: number, lentil: number, bump?: 'rice' | 'lentil', now = performance.now()): void {
    this.countRice.textContent = String(rice);
    this.countLentil.textContent = String(lentil);
    void now;
    if (bump) {
      const el = bump === 'rice' ? this.countRice : this.countLentil;
      el.classList.remove('bump');
      void el.offsetWidth;
      el.classList.add('bump');
    }
  }

  setProgress(done: number, total: number, elapsedMs: number): void {
    const p = total > 0 ? (done / total) * 100 : 0;
    this.progressBar.style.width = `${p}%`;
    this.progressText.textContent = `${done} / ${total} · ${formatTime(elapsedMs)}`;
  }

  setAssist(left: number | null): void {
    this.assistBadge.textContent = left === null ? '✦' : String(left);
    this.assistBtn.classList.toggle('empty', left === 0);
  }

  setZones(layout: Layout | null): void {
    if (!layout || !layout.zones) {
      this.labelRice.style.display = 'none';
      this.labelLentil.style.display = 'none';
      this.hint.style.top = '50%';
      this.hint.style.bottom = 'auto';
      return;
    }
    const px = layout.scale;
    const rr = layout.zones.rice.rect;
    const rl = layout.zones.lentil.rect;
    const place = (el: HTMLElement, r: { x: number; y: number; w: number; h: number }) => {
      // 标签放在收集区正上方，不会被颗粒盖住
      el.style.left = `${(r.x + 4) * px}px`;
      el.style.top = `${(r.y - 22) * px}px`;
      el.style.width = `${(r.w - 8) * px}px`;
    };
    place(this.labelRice, rr);
    place(this.labelLentil, rl);
    if (this.showAssist) {
      this.labelRice.style.display = '';
      this.labelLentil.style.display = '';
    }
    // 提示位置：触控 → 手部区域中间；桌面 → 堆与收集区之间的空白带
    const pfBottomCss = (layout.pf.y + layout.pf.h) * px;
    if (layout.touch && layout.handCss > 0) {
      this.hint.style.top = `${(pfBottomCss + layout.cssH - layout.bottomCss) / 2}px`;
    } else {
      const pileBottom = (layout.pile.cy + layout.pile.ry) * px;
      const zoneTop = rr.y * px;
      this.hint.style.top = `${(pileBottom + zoneTop) / 2}px`;
    }
    this.hint.style.bottom = 'auto';
  }

  setHint(text: string | null): void {
    if (!text) {
      this.hint.classList.remove('show');
      return;
    }
    const close = this.hint.querySelector('.hint-close') as HTMLElement;
    this.hint.textContent = '';
    this.hint.appendChild(document.createTextNode(text));
    this.hint.appendChild(close);
    this.hint.classList.add('show');
  }

  /** 放错区域：标签短暂变琥珀色并轻微抖动 */
  flashZone(zone: 'rice' | 'lentil'): void {
    const el = zone === 'rice' ? this.labelRice : this.labelLentil;
    el.classList.remove('wrong');
    void el.offsetWidth;
    el.classList.add('wrong');
  }

  openSettings(open: boolean): void {
    this.sheet.classList.toggle('open', open);
    this.sheetScrim.classList.toggle('open', open);
    this.root.classList.toggle('sheet-open', open);
  }

  showComplete(s: CompleteStats, onReplay: () => void, onSwitch: () => void): void {
    const card = this.dialog.querySelector('.card') as HTMLElement;
    const best = s.best ? formatTime(s.best) : '—';
    card.innerHTML = `
      <div class="ok">${ICONS.check}</div>
      <h3>分拣完成</h3>
      <p class="muted">每一粒都回到了自己的位置</p>
      <div class="stats">
        <div><em>${formatTime(s.elapsed)}</em><span>用时</span></div>
        <div><em>${s.assists}</em><span>辅助</span></div>
        <div><em>${best}</em><span>${s.isNewBest ? '新纪录' : '最佳'}</span></div>
      </div>
      <div class="actions">
        <button class="primary" type="button">再来一局</button>
        <button class="ghost" type="button">切换模式</button>
      </div>`;
    card.querySelector('.primary')!.addEventListener('click', onReplay);
    card.querySelector('.ghost')!.addEventListener('click', onSwitch);
    this.dialog.classList.add('show');
  }

  hideComplete(): void {
    this.dialog.classList.remove('show');
  }

  toast(msg: string): void {
    this.toastEl.textContent = msg;
    this.toastEl.classList.add('show');
    window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => this.toastEl.classList.remove('show'), 2400);
  }

}
