import { DT, Physics, makeGrain } from '../core/physics';
import { Chopsticks, type StickEvents } from '../core/stick';
import { LENTIL, RICE, type Grain, type GrainType, type PointerInfo } from '../core/types';
import { GRAIN, inRect, type Layout } from './layout';
import type { Mode } from './modes';
import type { Settings } from './settings';
import { Effects } from '../render/effects';
import { RICE_SHAPES } from '../render/sprites';
import { TAU, clamp, mulberry32, shuffle } from '../core/math';
import { AudioEngine } from '../audio/audio';
import { clearChallenge, decodeGrains, encodeGrains, loadChallenge, loadStats, saveChallenge, saveStats, type Stats } from './storage';

export interface Flight {
  g: Grain;
  x0: number;
  y0: number;
  cx: number;
  cy: number;
  x1: number;
  y1: number;
  a0: number;
  a1: number;
  t0: number;
  dur: number;
}

export interface CompleteStats {
  elapsed: number;
  assists: number;
  best: number | null;
  isNewBest: boolean;
}

export interface GameEvents {
  onCounts(): void;
  onComplete(s: CompleteStats): void;
  onToast(msg: string): void;
  onFirstSort(): void;
  onAssistChanged(): void;
  onProgress(): void;
  onWrongZone(zone: 'rice' | 'lentil'): void;
  onSecondFinger(): void;
}

const ASSIST_PER_USE = 10;
const CHALLENGE_ASSISTS = 6;

export class Game {
  mode: Mode;
  physics = new Physics(1200);
  sticks = new Chopsticks();
  layout!: Layout;
  effects = new Effects();
  settings: Settings;
  audio: AudioEngine;
  events: GameEvents = { onCounts() {}, onComplete() {}, onToast() {}, onFirstSort() {}, onAssistChanged() {}, onProgress() {}, onWrongZone() {}, onSecondFinger() {} };
  /** 触觉反馈（支持的设备） */
  private lastHaptic = 0;
  haptic(ms: number): void {
    const nav = navigator as Navigator & { vibrate?: (p: number) => boolean };
    if (!nav.vibrate) return;
    const now = performance.now();
    if (now - this.lastHaptic < 90) return;
    this.lastHaptic = now;
    try {
      nav.vibrate(ms);
    } catch {
      /* ignore */
    }
  }
  stickEvents: StickEvents;

  riceInZone = 0;
  lentilInZone = 0;
  totalRice = 0;
  totalLentil = 0;
  assistLeft = CHALLENGE_ASSISTS;
  assistsUsed = 0;
  elapsed = 0;
  started = false;
  completed = false;
  completedAt = 0;
  totalSorted = 0;
  harvested = 0;
  batches = 1;
  stats: Stats;
  seed = 1;

  private flights: Flight[] = [];
  private harvestFade: Array<{ g: Grain; t0: number }> = [];
  private nextFreeCheck = 0;
  private assistCooldownUntil = 0;
  private lastDing = 0;
  private lastNow = 0;
  private rng = mulberry32((Date.now() & 0xffff) + 1);
  private sortSeen = false;
  /** 切换模式时在内存中保留的挑战快照 */
  private challengeSnapshot: { grains: Grain[]; elapsed: number; assistLeft: number; assistsUsed: number; riceInZone: number; lentilInZone: number } | null = null;
  private lastSave = 0;
  private firstInteractionDone = false;

  constructor(settings: Settings, audio: AudioEngine) {
    this.settings = settings;
    this.audio = audio;
    this.mode = settings.mode;
    this.stats = loadStats();
    this.stickEvents = {
      onGrip: (g) => {
        this.audio.grip();
        this.haptic(12);
        this.effects.addPop(g.x, g.y, g.type, performance.now());
      },
      onRelease: (g) => {
        this.audio.release();
        this.haptic(8);
        // 放错区域：轻微提示（不消失、不传送）
        const zones = this.layout.zones;
        if (zones) {
          const wrong = g.type === RICE ? zones.lentil.rect : zones.rice.rect;
          if (inRect(wrong, g.x, g.y)) {
            this.audio.wrong();
            this.events.onWrongZone(g.type === RICE ? 'lentil' : 'rice');
          }
        }
      },
      onSecondFinger: () => {
        this.events.onSecondFinger();
      },
    };
    this.sticks.events = this.stickEvents;
  }

  // ------------------------------------------------------------------ 布局

  setLayout(layout: Layout): void {
    const old = this.layout;
    this.layout = layout;
    this.physics.walls = { x0: layout.pf.x, y0: layout.pf.y, x1: layout.pf.x + layout.pf.w, y1: layout.pf.y + layout.pf.h };
    this.sticks.bottom = layout.pf.y + layout.pf.h;
    if (layout.stickLength > 0) this.sticks.length = layout.stickLength;
    if (old && old.pf.w > 0 && old.pf.h > 0 && this.physics.grains.length) {
      for (const g of this.physics.grains) {
        g.x = layout.pf.x + ((g.x - old.pf.x) / old.pf.w) * layout.pf.w;
        g.y = layout.pf.y + ((g.y - old.pf.y) / old.pf.h) * layout.pf.h;
        g.px = g.x;
        g.py = g.y;
      }
      this.physics.wakeAll();
    }
    const n = this.physics.grains.length;
    this.physics.iterations = n > 900 ? 6 : 8;
    this.physics.velIterations = n > 900 ? 2 : 3;
  }

  applySettings(s: Settings): void {
    this.settings = s;
    this.sticks.radius = s.stickRadius;
    this.sticks.sensitivity = s.sensitivity;
  }

  // ------------------------------------------------------------------ 模式与生成

  setMode(mode: Mode, now: number): void {
    if (mode === this.mode && this.physics.grains.length) return;
    if (this.mode === 'challenge' && !this.completed && this.physics.grains.length && this.totalRice + this.totalLentil > 0) {
      this.challengeSnapshot = {
        grains: this.physics.grains.slice(),
        elapsed: this.elapsed,
        assistLeft: this.assistLeft,
        assistsUsed: this.assistsUsed,
        riceInZone: this.riceInZone,
        lentilInZone: this.lentilInZone,
      };
    } else if (this.mode === 'challenge') {
      this.challengeSnapshot = null;
      clearChallenge();
    }
    this.mode = mode;
    this.flights = [];
    this.harvestFade = [];
    this.sticks.reset();
    this.effects = new Effects();
    this.completed = false;
    this.started = false;
    this.elapsed = 0;
    this.assistLeft = CHALLENGE_ASSISTS;
    this.assistsUsed = 0;
    this.harvested = 0;
    this.totalSorted = 0;
    this.batches = 1;
    this.sortSeen = false;

    if (mode === 'challenge' && this.challengeSnapshot) {
      const snap = this.challengeSnapshot;
      this.challengeSnapshot = null;
      this.physics.clear();
      for (const g of snap.grains) {
        g.flying = false;
        g.gripped = false;
        g.px = g.x;
        g.py = g.y;
        g.pa = g.a;
        g.sleeping = true;
        this.physics.add(g);
      }
      this.elapsed = snap.elapsed;
      this.assistLeft = snap.assistLeft;
      this.assistsUsed = snap.assistsUsed;
      this.started = true;
      this.recountTotals();
      this.events.onCounts();
      this.events.onAssistChanged();
      return;
    }
    this.regenerate(now);
  }

  regenerate(now: number): void {
    this.flights = [];
    this.harvestFade = [];
    this.physics.clear();
    this.effects = new Effects();
    this.sticks.reset();
    this.completed = false;
    this.started = false;
    this.elapsed = 0;
    this.assistLeft = CHALLENGE_ASSISTS;
    this.assistsUsed = 0;
    this.harvested = 0;
    this.totalSorted = 0;
    this.batches = 1;
    this.sortSeen = false;
    this.seed = Math.floor(this.rng() * 1000);
    if (this.mode === 'zen') {
      this.spawnScatter(Math.round(this.settings.count * 1.4));
    } else {
      this.spawnPile(this.settings.count, this.settings.riceRatio, now, false);
      this.physics.settle(45);
    }
    this.recountTotals();
    this.riceInZone = 0;
    this.lentilInZone = 0;
    for (const g of this.physics.grains) g.sorted = false;
    if (this.mode === 'challenge') clearChallenge();
    this.events.onCounts();
    this.events.onAssistChanged();
    this.events.onProgress();
  }

  private randomDims(type: GrainType): { r: number; h: number; variant: number } {
    if (type === LENTIL) {
      return { r: GRAIN.lentilR[0] + this.rng() * (GRAIN.lentilR[1] - GRAIN.lentilR[0]), h: 0, variant: Math.floor(this.rng() * 6) };
    }
    const r = GRAIN.riceR[0] + this.rng() * (GRAIN.riceR[1] - GRAIN.riceR[0]);
    const shape = Math.floor(this.rng() * RICE_SHAPES.length);
    return { r, h: r * RICE_SHAPES[shape], variant: Math.floor(this.rng() * 6) * RICE_SHAPES.length + shape };
  }

  private gridKey(x: number, y: number): string {
    return `${Math.floor(x / 24)},${Math.floor(y / 24)}`;
  }

  private overlapsAny(grid: Map<string, Grain[]>, x: number, y: number, a: number, r: number, h: number): boolean {
    const gx = Math.floor(x / 24);
    const gy = Math.floor(y / 24);
    const near: Grain[] = [];
    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) {
        const cell = grid.get(`${gx + i},${gy + j}`);
        if (cell) near.push(...cell);
      }
    }
    if (near.length === 0) return false;
    return this.physics.overlapsAt(x, y, a, r, h, near, 0.6);
  }

  private addToGrid(grid: Map<string, Grain[]>, g: Grain): void {
    const k = this.gridKey(g.x, g.y);
    let cell = grid.get(k);
    if (!cell) {
      cell = [];
      grid.set(k, cell);
    }
    cell.push(g);
  }

  /**
   * 在上方生成混合堆：宽松撒放（真实接触判定）→ 少量落点轻微重叠 → 短时静置填缝。
   * 压力很小，不会出现尺寸分离；保持参考图那种松散、随机的混合感。
   * slideIn=true 时从画面外滑入（自由模式的新一堆）。
   */
  private spawnPile(count: number, riceRatio: number, now: number, slideIn: boolean): void {
    const types: GrainType[] = [];
    const nRice = Math.round(count * riceRatio);
    for (let i = 0; i < count; i++) types.push(i < nRice ? RICE : LENTIL);
    shuffle(types, this.rng);
    const { pf, pile } = this.layout;
    const grid = new Map<string, Grain[]>();
    const strayCount = slideIn ? 0 : Math.round(count * 0.025);
    for (let i = 0; i < types.length; i++) {
      const type = types[i];
      const { r, h, variant } = this.randomDims(type);
      let x = pile.cx;
      let y = pile.cy;
      let a = this.rng() * TAU;
      const stray = i < strayCount;
      const tries = stray ? 12 : 5;
      for (let t = 0; t < tries; t++) {
        const ang = this.rng() * TAU;
        const rad = Math.sqrt(this.rng());
        const edge = 1 + 0.06 * Math.sin(3 * ang + this.seed) + 0.04 * Math.sin(7 * ang + 2.1);
        const rr = stray ? 1.03 + this.rng() * 0.12 : rad * edge * 0.96;
        x = pile.cx + Math.cos(ang) * rr * pile.rx;
        y = pile.cy + Math.sin(ang) * rr * pile.ry;
        if (slideIn) y = pf.y - pile.ry * 0.9 + Math.sin(ang) * rad * pile.ry * 0.8 - 6;
        a = this.rng() * TAU;
        if (!this.overlapsAny(grid, x, y, a, r, h)) break;
      }
      if (!slideIn) {
        const ex = h + r;
        x = clamp(x, pf.x + ex, pf.x + pf.w - ex);
        y = clamp(y, pf.y + ex, pf.y + pf.h - ex);
      }
      const g = makeGrain(type, variant, x, y, a, r, h);
      if (slideIn) {
        g.entering = true;
        g.py = y - 230 * DT;
        g.born = now;
      }
      this.physics.add(g);
      this.addToGrid(grid, g);
    }
  }

  /** 纯粹整理：满桌散落 */
  private spawnScatter(count: number): void {
    const { pf } = this.layout;
    const grid = new Map<string, Grain[]>();
    const nRice = Math.round(count * 0.5);
    for (let i = 0; i < count; i++) {
      const type: GrainType = i < nRice ? RICE : LENTIL;
      const { r, h, variant } = this.randomDims(type);
      let x = pf.x + pf.w / 2;
      let y = pf.y + pf.h / 2;
      let a = this.rng() * TAU;
      for (let t = 0; t < 16; t++) {
        x = pf.x + 10 + this.rng() * (pf.w - 20);
        y = pf.y + 10 + this.rng() * (pf.h - 20);
        a = this.rng() * TAU;
        if (!this.overlapsAny(grid, x, y, a, r, h)) break;
      }
      const g = makeGrain(type, variant, x, y, a, r, h);
      this.physics.add(g);
      this.addToGrid(grid, g);
    }
    this.physics.settle(50);
  }

  private recountTotals(): void {
    this.totalRice = 0;
    this.totalLentil = 0;
    for (const g of this.physics.grains) {
      if (g.type === RICE) this.totalRice++;
      else this.totalLentil++;
    }
  }

  // ------------------------------------------------------------------ 主循环

  /** 物理步 */
  step(dt: number, pointers: Map<number, PointerInfo>, now: number, cancelUp = false): void {
    for (const g of this.physics.grains) {
      if (g.entering) {
        // 滑入期间保持向下的最小速度，直到完全进入游戏区
        const vy = g.y - g.py;
        const minV = 170 * dt;
        if (vy < minV) g.py = g.y - minV;
      }
    }
    this.sticks.mode = this.settings.stickMode;
    this.sticks.radius = this.settings.stickRadius;
    this.sticks.sensitivity = this.settings.sensitivity;
    this.sticks.update(dt, pointers, this.physics.grains, now, cancelUp);
    this.physics.step(this.sticks.caps, dt);
  }

  /** 渲染帧逻辑 */
  frame(dt: number, now: number): void {
    this.lastNow = now;
    this.effects.update(now);
    this.updateFlights(now);
    this.checkZones(now);
    if (this.mode === 'challenge' && this.started && !this.completed) {
      this.elapsed += dt * 1000;
      this.events.onProgress();
      if (now - this.lastSave > 12000) this.saveProgress();
    }
    for (const g of this.physics.grains) {
      if (g.sorted && g.sleeping && !g.flying) g.settleT += dt;
      else g.settleT = 0;
    }
    if (this.mode === 'free' && now > this.nextFreeCheck) {
      this.nextFreeCheck = now + 600;
      this.freeLogic(now);
    }
    if (this.mode === 'challenge' && !this.completed && this.totalRice + this.totalLentil > 0 && this.riceInZone + this.lentilInZone === this.totalRice + this.totalLentil) {
      this.complete(now);
    }
    this.updateHarvest(now);
    if (!this.firstInteractionDone && this.sticks.onTable) {
      this.firstInteractionDone = true;
      this.started = true;
    }
  }

  private checkZones(now: number): void {
    const zones = this.layout.zones;
    if (!zones) return;
    let rice = 0;
    let lentil = 0;
    let newSort = 0;
    for (const g of this.physics.grains) {
      if (g.flying) continue;
      const z = g.type === RICE ? zones.rice : zones.lentil;
      const inside = inRect(z.rect, g.x, g.y);
      if (inside) {
        if (g.type === RICE) rice++;
        else lentil++;
      }
      if (inside !== g.sorted) {
        g.sorted = inside;
        if (inside) {
          this.effects.addPop(g.x, g.y, g.type, now);
          this.effects.bump(g.type === RICE ? 'rice' : 'lentil', now);
          newSort++;
          if (now - this.lastDing > 70) {
            this.lastDing = now;
            this.audio.sorted(g.type);
          }
        }
      }
    }
    const changed = rice !== this.riceInZone || lentil !== this.lentilInZone;
    this.riceInZone = rice;
    this.lentilInZone = lentil;
    if (changed) {
      this.events.onCounts();
      if (this.mode === 'challenge') this.events.onProgress();
    }
    if (newSort > 0) {
      this.totalSorted += newSort;
      this.stats.totalSorted += newSort;
      if (!this.sortSeen) {
        this.sortSeen = true;
        this.events.onFirstSort();
      }
    }
  }

  // ------------------------------------------------------------------ 辅助分拣（飞行）

  assist(now: number): boolean {
    if (this.mode === 'zen') return false;
    if (this.mode === 'challenge' && this.assistLeft <= 0) {
      this.events.onToast('本局辅助次数已用完，用手把剩下的分完吧 ✦');
      return false;
    }
    if (now < this.assistCooldownUntil) return false;
    const zones = this.layout.zones;
    if (!zones) return false;
    const cands = this.physics.grains
      .filter((g) => !g.sorted && !g.flying && !g.gripped && !this.harvestFade.some((h) => h.g === g))
      .sort((a, b) => {
        const da = this.distToZoneCenter(a);
        const db = this.distToZoneCenter(b);
        return db - da;
      })
      .slice(0, ASSIST_PER_USE);
    if (cands.length === 0) {
      this.events.onToast(this.mode === 'free' ? '这一堆已经分完了，新的一堆马上来' : '没有需要分拣的颗粒');
      return false;
    }
    cands.forEach((g, i) => {
      const z = g.type === RICE ? zones.rice : zones.lentil;
      const target = this.pickLanding(g, z.rect);
      const f: Flight = {
        g,
        x0: g.x,
        y0: g.y,
        cx: (g.x + target.x) / 2 + (this.rng() - 0.5) * 40,
        cy: Math.min(g.y, target.y) - 60 - this.rng() * 30,
        x1: target.x,
        y1: target.y,
        a0: g.a,
        a1: this.rng() * TAU,
        t0: now + i * 70,
        dur: 520,
      };
      g.flying = true;
      g.sleeping = false;
      g.px = g.x;
      g.py = g.y;
      g.pa = g.a;
      this.flights.push(f);
    });
    this.audio.swoosh();
    if (this.mode === 'challenge') {
      this.assistLeft--;
      this.assistsUsed++;
      this.events.onAssistChanged();
    }
    this.assistCooldownUntil = now + (this.mode === 'free' ? 2500 : 1200);
    return true;
  }

  private distToZoneCenter(g: Grain): number {
    const z = this.layout.zones!;
    const r = (g.type === RICE ? z.rice : z.lentil).rect;
    return Math.hypot(g.x - (r.x + r.w / 2), g.y - (r.y + r.h / 2));
  }

  /** 在区域内选一个落点：候选中邻居最少者 */
  private pickLanding(g: Grain, rect: { x: number; y: number; w: number; h: number }): { x: number; y: number } {
    const inset = 0.18;
    let best = { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 };
    let bestScore = Infinity;
    for (let k = 0; k < 7; k++) {
      const x = rect.x + rect.w * (inset + this.rng() * (1 - 2 * inset));
      const y = rect.y + rect.h * (inset + this.rng() * (1 - 2 * inset));
      let score = 0;
      for (const o of this.physics.grains) {
        if (o === g || o.flying) continue;
        const d = Math.hypot(o.x - x, o.y - y);
        if (d < 9) score += 9 - d;
      }
      score += this.rng() * 2;
      if (score < bestScore) {
        bestScore = score;
        best = { x, y };
      }
    }
    return best;
  }

  private updateFlights(now: number): void {
    if (this.flights.length === 0) return;
    const keep: Flight[] = [];
    for (const f of this.flights) {
      const t = (now - f.t0) / f.dur;
      const g = f.g;
      if (t < 0) {
        keep.push(f);
        continue;
      }
      if (t < 1) {
        const u = 1 - t;
        g.x = u * u * f.x0 + 2 * u * t * f.cx + t * t * f.x1;
        g.y = u * u * f.y0 + 2 * u * t * f.cy + t * t * f.y1;
        g.a = f.a0 + (f.a1 - f.a0) * t;
        g.px = g.x;
        g.py = g.y;
        g.pa = g.a;
        keep.push(f);
      } else {
        g.flying = false;
        g.x = f.x1;
        g.y = f.y1;
        g.a = f.a1;
        g.px = g.x;
        g.py = g.y;
        g.pa = g.a;
        g.sleeping = false;
        g.sleepT = 0;
        g.landT = now;
        for (const o of this.physics.grains) {
          if (o.sleeping && Math.abs(o.x - g.x) < 14 && Math.abs(o.y - g.y) < 14) {
            o.sleeping = false;
            o.sleepT = 0;
          }
        }
        this.audio.land();
      }
    }
    this.flights = keep;
  }

  // ------------------------------------------------------------------ 自由模式：新一堆 / 收成

  private freeLogic(now: number): void {
    if (this.flights.length) return;
    const batch = this.settings.count;
    let unsorted = 0;
    for (const g of this.physics.grains) if (!g.sorted && !g.flying) unsorted++;
    if (unsorted > Math.max(8, batch * 0.12)) return;
    const cap = batch * 3;
    if (this.physics.grains.length + batch > cap) this.harvest(now, Math.ceil(batch * 0.8));
    this.spawnPile(batch, this.settings.riceRatio, now, true);
    this.recountTotals();
    this.batches++;
    this.effects.addText(this.layout.pile.cx, this.layout.pile.cy, '新的一堆', 'rgba(240,230,210,0.9)', now);
  }

  private harvest(now: number, n: number): void {
    const zones = this.layout.zones;
    if (!zones) return;
    const cands = this.physics.grains
      .filter((g) => g.sorted && g.sleeping && g.settleT > 1.5 && !this.harvestFade.some((h) => h.g === g))
      .sort((a, b) => this.distToZoneCenter(a) - this.distToZoneCenter(b))
      .slice(0, n);
    if (cands.length === 0) return;
    for (const g of cands) this.harvestFade.push({ g, t0: now });
    this.harvested += cands.length;
    this.audio.harvest();
    const z = zones[cands[0].type === RICE ? 'rice' : 'lentil'].rect;
    this.effects.addText(z.x + z.w / 2, z.y + 10, `收成 +${cands.length}`, 'rgba(240,230,210,0.85)', now);
  }

  private updateHarvest(now: number): void {
    if (this.harvestFade.length === 0) return;
    const done: Grain[] = [];
    for (const h of this.harvestFade) {
      const t = (now - h.t0) / 500;
      if (t >= 1) done.push(h.g);
    }
    if (done.length) {
      this.harvestFade = this.harvestFade.filter((h) => !done.includes(h.g));
      const set = new Set(done);
      this.physics.grains = this.physics.grains.filter((g) => !set.has(g));
      this.physics.rebuildOrder();
      this.recountTotals();
      for (const g of this.physics.grains) if (g.sleeping) g.sleeping = false;
    }
  }

  /** 收成淡出进度 0..1（渲染用） */
  harvestProgress(g: Grain, now: number): number {
    for (const h of this.harvestFade) if (h.g === g) return clamp((now - h.t0) / 500, 0, 1);
    return 0;
  }

  // ------------------------------------------------------------------ 挑战完成与存档

  private complete(now: number): void {
    this.completed = true;
    this.completedAt = now;
    const zones = this.layout.zones!;
    this.effects.addGlow('rice', now, 1600);
    this.effects.addGlow('lentil', now, 1600);
    for (const key of ['rice', 'lentil'] as const) {
      const r = zones[key].rect;
      this.effects.addWave(r.x + r.w / 2, r.y + r.h / 2, now, Math.max(r.w, r.h) * 0.8, 0.16, 220);
    }
    this.audio.complete();
    const statKey = `${this.settings.count}-${Math.round(this.settings.riceRatio * 100)}`;
    const prev = this.stats.bestTime[statKey];
    const isNewBest = prev === undefined || this.elapsed < prev;
    if (isNewBest) this.stats.bestTime[statKey] = this.elapsed;
    this.stats.plays++;
    saveStats(this.stats);
    clearChallenge();
    window.setTimeout(() => {
      this.events.onComplete({ elapsed: this.elapsed, assists: this.assistsUsed, best: this.stats.bestTime[statKey] ?? null, isNewBest });
    }, 1300);
  }

  saveProgress(): void {
    if (this.mode !== 'challenge' || this.completed || !this.started) return;
    this.lastSave = this.lastNow;
    saveChallenge({
      grains: encodeGrains(this.physics.grains),
      elapsed: this.elapsed,
      assistLeft: this.assistLeft,
      count: this.settings.count,
      riceRatio: this.settings.riceRatio,
      savedAt: Date.now(),
    });
  }

  /** 启动时恢复未完成的挑战 */
  tryRestoreChallenge(now: number): boolean {
    if (this.mode !== 'challenge') return false;
    const saved = loadChallenge();
    if (!saved) return false;
    const arr = decodeGrains(saved.grains);
    if (!arr || arr.length === 0) return false;
    this.physics.clear();
    for (const d of arr) {
      const g = makeGrain(d.type, d.variant, d.x, d.y, d.a, d.r, d.h);
      g.sleeping = true;
      this.physics.add(g);
    }
    this.recountTotals();
    this.elapsed = saved.elapsed;
    this.assistLeft = saved.assistLeft;
    this.started = true;
    this.checkZones(now);
    void now;
    return true;
  }
}
