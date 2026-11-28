/**
 * 程序化音效（Web Audio，无音频文件）：
 *  - 颗粒碰撞：短噪声脉冲经带通滤波（扁豆低沉"嗒"，大米清亮"沙"），音量随撞击速度，严格限频。
 *  - 竹签划桌面：持续低通噪声，音量随签速。
 *  - 分拣成功：柔和正弦"叮"，两类音高不同。
 *  - 夹取/放下/完成/收成：细微提示音。
 */
import type { GrainType } from '../core/types';

export class AudioEngine {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private noise!: AudioBuffer;
  private slideGain: GainNode | null = null;
  private slideFilter: BiquadFilterNode | null = null;
  volume = 0.6;
  muted = false;
  private lastTick: [number, number] = [0, 0];
  private tickBudget = 0;
  private budgetT = 0;
  private delay!: DelayNode;

  /** 必须在用户手势中调用 */
  ensure(): void {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') void this.ctx.resume();
      return;
    }
    const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    const ctx = new AC();
    this.ctx = ctx;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -18;
    comp.knee.value = 20;
    comp.ratio.value = 4;
    comp.attack.value = 0.003;
    comp.release.value = 0.15;
    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : this.volume;
    this.master.connect(comp);
    comp.connect(ctx.destination);
    // 简单混响：短延迟反馈
    this.delay = ctx.createDelay(0.5);
    this.delay.delayTime.value = 0.16;
    const fb = ctx.createGain();
    fb.gain.value = 0.28;
    const wet = ctx.createGain();
    wet.gain.value = 0.22;
    this.delay.connect(fb);
    fb.connect(this.delay);
    this.delay.connect(wet);
    wet.connect(this.master);

    // 噪声缓冲
    const len = ctx.sampleRate * 1.2;
    this.noise = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    let seed = 99;
    for (let i = 0; i < len; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      d[i] = ((seed >>> 8) / 16777216) * 2 - 1;
    }

    // 竹签滑动噪声（持续）
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    src.loop = true;
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = 700;
    f.Q.value = 0.6;
    const g = ctx.createGain();
    g.gain.value = 0;
    src.connect(f);
    f.connect(g);
    g.connect(this.master);
    src.start();
    this.slideGain = g;
    this.slideFilter = f;
  }

  setVolume(v: number): void {
    this.volume = v;
    this.apply();
  }
  setMuted(m: boolean): void {
    this.muted = m;
    this.apply();
  }
  private apply(): void {
    if (!this.ctx) return;
    this.master.gain.setTargetAtTime(this.muted ? 0 : this.volume, this.ctx.currentTime, 0.05);
  }

  private noiseHit(freq: number, q: number, gain: number, decay: number, type: BiquadFilterType = 'bandpass'): void {
    const ctx = this.ctx;
    if (!ctx || this.muted) return;
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    src.playbackRate.value = 0.9 + Math.random() * 0.2;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq * (0.88 + Math.random() * 0.24);
    f.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(gain, t + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0005, t + decay);
    src.connect(f);
    f.connect(g);
    g.connect(this.master);
    const off = Math.random() * 0.8;
    src.start(t, off, decay + 0.02);
    src.stop(t + decay + 0.03);
  }

  private tone(freq: number, gain: number, decay: number, type: OscillatorType = 'sine', slide = 0, delay = 0): void {
    const ctx = this.ctx;
    if (!ctx || this.muted) return;
    const t = ctx.currentTime + delay;
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (slide) o.frequency.exponentialRampToValueAtTime(freq * slide, t + decay * 0.6);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(gain, t + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0005, t + decay);
    o.connect(g);
    g.connect(this.master);
    g.connect(this.delay);
    o.start(t);
    o.stop(t + decay + 0.05);
  }

  /** 颗粒碰撞。speed: 相对法向速度（单位/秒） */
  tick(type: GrainType, speed: number): void {
    if (!this.ctx || this.muted) return;
    const now = performance.now();
    const nowS = now / 1000;
    if (now - this.budgetT > 1) {
      this.budgetT = now;
      this.tickBudget = 0;
    }
    if (this.tickBudget > 22) return;
    if (now - this.lastTick[type] < (type === 0 ? 45 : 60)) return;
    this.lastTick[type] = now;
    this.tickBudget++;
    void nowS;
    const v = Math.min(1, speed / 260);
    if (type === 0) this.noiseHit(1900 + Math.random() * 600, 2.2, 0.22 * v, 0.045);
    else this.noiseHit(5200 + Math.random() * 1500, 1.4, 0.12 * v, 0.035, 'bandpass');
  }

  /** 竹签划桌面：每帧调用 */
  slide(speed: number, onTable: boolean): void {
    if (!this.ctx || !this.slideGain) return;
    const target = onTable ? Math.min(0.09, (speed / 1400) * 0.09) : 0;
    this.slideGain.gain.setTargetAtTime(this.muted ? 0 : target, this.ctx.currentTime, 0.06);
    if (this.slideFilter) this.slideFilter.frequency.setTargetAtTime(500 + Math.min(900, speed * 0.4), this.ctx.currentTime, 0.08);
  }

  sorted(type: GrainType): void {
    if (type === 0) {
      this.tone(620, 0.09, 0.22, 'sine', 0.92);
      this.tone(1240, 0.025, 0.12, 'sine');
    } else {
      this.tone(880, 0.06, 0.18, 'sine', 0.94);
      this.tone(1760, 0.018, 0.1, 'sine');
    }
  }

  grip(): void {
    this.noiseHit(3000, 3, 0.08, 0.03, 'highpass');
  }
  release(): void {
    this.noiseHit(900, 1.5, 0.06, 0.05);
  }
  land(): void {
    this.noiseHit(1400, 1.8, 0.07, 0.05);
  }
  swoosh(): void {
    const ctx = this.ctx;
    if (!ctx || this.muted) return;
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const f = ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.Q.value = 1.2;
    f.frequency.setValueAtTime(600, t);
    f.frequency.exponentialRampToValueAtTime(2400, t + 0.35);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.05, t + 0.08);
    g.gain.exponentialRampToValueAtTime(0.0005, t + 0.45);
    src.connect(f);
    f.connect(g);
    g.connect(this.master);
    src.start(t, Math.random() * 0.5, 0.5);
    src.stop(t + 0.5);
  }
  harvest(): void {
    this.tone(988, 0.06, 0.3, 'triangle', 1.0);
    this.tone(1319, 0.05, 0.4, 'triangle', 1.0, 0.08);
  }
  complete(): void {
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((f, i) => {
      this.tone(f, 0.11, 0.9, 'sine', 1, i * 0.14);
      this.tone(f * 2, 0.03, 0.5, 'sine', 1, i * 0.14);
    });
  }
  /** 放错区域：柔和的低音提示 */
  wrong(): void {
    this.tone(196, 0.07, 0.28, 'sine', 0.9);
    this.noiseHit(500, 1.2, 0.05, 0.08, 'lowpass');
  }
  uiClick(): void {
    this.noiseHit(2500, 4, 0.04, 0.02, 'highpass');
  }
}
