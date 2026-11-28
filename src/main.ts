import './styles.css';
import { Game } from './game/game';
import { Hud, type HudHandlers } from './ui/hud';
import { Renderer } from './render/renderer';
import { renderBackground } from './render/background';
import { Input } from './core/input';
import { AudioEngine } from './audio/audio';
import { loadSettings, saveSettings } from './game/storage';
import { computeLayout, type Layout } from './game/layout';
import { DT } from './core/physics';
import type { Mode } from './game/modes';
import type { Settings } from './game/settings';
import { DEFAULT_SETTINGS } from './game/settings';

const bgCanvas = document.getElementById('bg') as HTMLCanvasElement;
const gameCanvas = document.getElementById('game') as HTMLCanvasElement;
const uiRoot = document.getElementById('ui') as HTMLElement;

const settings: Settings = loadSettings();
const audio = new AudioEngine();
audio.volume = settings.volume;
audio.muted = settings.muted;
const game = new Game(settings, audio);
const renderer = new Renderer(gameCanvas);
const input = new Input(gameCanvas);
input.attach();

let dpr = Math.min(window.devicePixelRatio || 1, 2);
let layout: Layout | null = null;
let hintDismissed = false;
let hintTimer = 0;
let regenTimer = 0;

const hud = new Hud(uiRoot, {
  onMode(m) {
    audio.ensure();
    audio.uiClick();
    if (m === settings.mode) return;
    settings.mode = m;
    saveSettings(settings);
    hud.hideComplete();
    uiRoot.classList.toggle('has-progress', m === 'challenge');
    game.setMode(m, performance.now());
    resize();
    afterSceneChange();
  },
  onStickMode(m) {
    audio.ensure();
    audio.uiClick();
    settings.stickMode = m;
    saveSettings(settings);
    hud.setStickMode(m);
    hintDismissed = false;
    showHint(true);
  },
  onToggleSound() {
    audio.ensure();
    settings.muted = !settings.muted;
    audio.setMuted(settings.muted);
    saveSettings(settings);
    hud.setSound(settings.muted);
    if (!settings.muted) audio.uiClick();
  },
  onOpenSettings() {
    audio.ensure();
    hud.updateSettings(settings);
    hud.openSettings(true);
  },
  onCloseSettings() {
    hud.openSettings(false);
  },
  onAssist() {
    audio.ensure();
    game.assist(performance.now());
    syncAssist();
  },
  onRegenerate() {
    audio.ensure();
    audio.uiClick();
    hud.hideComplete();
    game.regenerate(performance.now());
    afterSceneChange();
  },
  onSettingsChange(patch) {
    audio.ensure();
    Object.assign(settings, patch);
    saveSettings(settings);
    game.applySettings(settings);
    if (patch.volume !== undefined) audio.setVolume(settings.volume);
    if (patch.count !== undefined || patch.riceRatio !== undefined) {
      window.clearTimeout(regenTimer);
      regenTimer = window.setTimeout(() => {
        hud.hideComplete();
        game.regenerate(performance.now());
        afterSceneChange();
        if (settings.mode === 'challenge') hud.toast('配置已更改，本局重新开始');
      }, 450);
    }
  },
  onResetSettings() {
    Object.assign(settings, DEFAULT_SETTINGS, { mode: settings.mode, muted: settings.muted });
    saveSettings(settings);
    game.applySettings(settings);
    audio.setVolume(settings.volume);
    hud.updateSettings(settings);
    hud.setStickMode(settings.stickMode);
    window.clearTimeout(regenTimer);
    regenTimer = window.setTimeout(() => {
      hud.hideComplete();
      game.regenerate(performance.now());
      afterSceneChange();
    }, 300);
  },
} satisfies HudHandlers);

game.events = {
  onCounts() {
    hud.setCounts(game.riceInZone, game.lentilInZone);
    if (settings.mode === 'challenge') hud.setProgress(game.riceInZone + game.lentilInZone, game.totalRice + game.totalLentil, game.elapsed);
  },
  onProgress() {
    hud.setProgress(game.riceInZone + game.lentilInZone, game.totalRice + game.totalLentil, game.elapsed);
  },
  onComplete(s) {
    hud.showComplete(
      s,
      () => {
        audio.uiClick();
        hud.hideComplete();
        game.regenerate(performance.now());
        afterSceneChange();
      },
      () => {
        audio.uiClick();
        hud.hideComplete();
        const next: Mode = settings.mode === 'challenge' ? 'free' : 'challenge';
        settings.mode = next;
        saveSettings(settings);
        uiRoot.classList.toggle('has-progress', next === 'challenge');
        game.setMode(next, performance.now());
        resize();
        afterSceneChange();
      },
    );
  },
  onToast(msg) {
    hud.toast(msg);
  },
  onFirstSort() {
    window.setTimeout(() => {
      hintDismissed = true;
      hud.setHint(null);
    }, 1500);
  },
  onAssistChanged() {
    syncAssist();
  },
};

function syncAssist(): void {
  hud.setAssist(settings.mode === 'challenge' ? game.assistLeft : null);
}

function afterSceneChange(): void {
  hud.setMode(settings.mode);
  hud.setCounts(game.riceInZone, game.lentilInZone);
  syncAssist();
  if (settings.mode === 'challenge') hud.setProgress(0, game.totalRice + game.totalLentil, game.elapsed);
  hintDismissed = false;
  showHint(true);
  if (layout) hud.setZones(layout);
}

function showHint(force = false): void {
  if (hintDismissed && !force) return;
  const touch = !input.hasMouse;
  let text: string;
  if (game.mode === 'zen') text = '随意整理、归类、摆放。没有目标，没有评价。';
  else if (settings.stickMode === 'single') text = touch ? '按住并拖动竹签，把大米拨到左下、扁豆拨到右下' : '按住拖动竹签拨动颗粒：大米拨到左下，扁豆拨到右下';
  else text = touch ? '单指移动双签，双指靠近夹住颗粒，抬指放下' : '移到颗粒上方，按住让双签闭合夹取，拖到区域后松开';
  hud.setHint(text);
  window.clearTimeout(hintTimer);
  hintTimer = window.setTimeout(() => {
    hintDismissed = true;
    hud.setHint(null);
  }, 14000);
}

function resize(): void {
  const cssW = window.innerWidth;
  const cssH = window.innerHeight;
  const topH = (uiRoot.querySelector('.topbar') as HTMLElement).getBoundingClientRect().height;
  const bottomH = (uiRoot.querySelector('.toolbar') as HTMLElement).getBoundingClientRect().height;
  const progressH = settings.mode === 'challenge' ? 30 : 0;
  layout = computeLayout(cssW, cssH, topH + progressH, bottomH, settings.count, game.mode);
  game.setLayout(layout);
  renderer.resize(cssW, cssH, dpr);
  renderer.setUnitPx(layout.scale * dpr);
  renderBackground(bgCanvas, layout, dpr);
  hud.setZones(layout);
  input.scale = layout.scale;
}

input.onFirstInteraction = () => {
  audio.ensure();
  hintDismissed = true;
  hud.setHint(null);
};

// ---- 启动 ----
hud.setMode(settings.mode);
hud.setStickMode(settings.stickMode);
hud.setSound(settings.muted);
hud.updateSettings(settings);
uiRoot.classList.toggle('has-progress', settings.mode === 'challenge');
resize();
if (settings.mode === 'challenge' && game.tryRestoreChallenge(performance.now())) {
  hud.toast('已恢复上次的挑战进度');
  game.started = true;
} else {
  game.setMode(settings.mode, performance.now());
}
afterSceneChange();
if (settings.mode === 'challenge') hud.setProgress(game.riceInZone + game.lentilInZone, game.totalRice + game.totalLentil, game.elapsed);

let resizeTimer = 0;
window.addEventListener('resize', () => {
  window.clearTimeout(resizeTimer);
  resizeTimer = window.setTimeout(() => {
    uiRoot.classList.toggle('has-progress', settings.mode === 'challenge');
    resize();
  }, 120);
});
window.addEventListener('orientationchange', () => {
  window.setTimeout(resize, 250);
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) game.saveProgress();
});
window.addEventListener('pagehide', () => game.saveProgress());

// ---- 主循环 ----
let last = performance.now();
let acc = 0;
let frameSamples: number[] = [];
let lastQualityCheck = performance.now();
const lastBump: { rice: number; lentil: number } = { rice: -1e9, lentil: -1e9 };

let seenMouse = false;
function loop(now: number): void {
  const dt = Math.min(0.05, Math.max(0, (now - last) / 1000));
  last = now;
  if (!seenMouse && input.hasMouse) {
    seenMouse = true;
    if (!hintDismissed) showHint(true);
  }
  game.frame(dt, now);
  acc += dt;
  let steps = 0;
  while (acc >= DT && steps < 4) {
    game.step(DT, input.pointers, now);
    acc -= DT;
    steps++;
  }
  if (steps >= 4) acc = 0;
  const imp = game.physics.takeImpacts();
  if (imp[0] > 0) audio.tick(0, imp[0]);
  if (imp[1] > 0) audio.tick(1, imp[1]);
  audio.slide(game.sticks.speed, game.sticks.onTable);
  // 计数弹跳（跟随特效层的 bump 时间戳）
  const bumps = game.effects.bumps;
  if (bumps.rice !== lastBump.rice) {
    lastBump.rice = bumps.rice;
    hud.setCounts(game.riceInZone, game.lentilInZone, 'rice');
  }
  if (bumps.lentil !== lastBump.lentil) {
    lastBump.lentil = bumps.lentil;
    hud.setCounts(game.riceInZone, game.lentilInZone, 'lentil');
  }
  if (layout) {
    renderer.render(
      {
        grains: game.physics.grains,
        views: game.sticks.views,
        effects: game.effects,
        layout,
        harvestProgress: (g, n) => game.harvestProgress(g, n),
      },
      now,
    );
  }
  // 自适应画质：持续掉帧则降低渲染分辨率
  frameSamples.push(dt);
  if (now - lastQualityCheck > 3000) {
    const avg = frameSamples.reduce((a, b) => a + b, 0) / Math.max(1, frameSamples.length);
    frameSamples = [];
    lastQualityCheck = now;
    if (avg > 0.03 && dpr > 1.2) {
      dpr = 1.2;
      resize();
    }
  }
  requestAnimationFrame(loop);
(window as unknown as { __game: Game; __settings: Settings }).__game = game;
(window as unknown as { __settings: Settings }).__settings = settings;
}
requestAnimationFrame(loop);
(window as unknown as { __game: Game; __settings: Settings }).__game = game;
(window as unknown as { __settings: Settings }).__settings = settings;
