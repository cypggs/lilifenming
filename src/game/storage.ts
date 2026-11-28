import type { Grain } from '../core/types';
import { DEFAULT_SETTINGS, type Settings } from './settings';

const KEY_SETTINGS = 'gt.settings.v1';
const KEY_STATS = 'gt.stats.v1';
const KEY_CHALLENGE = 'gt.challenge.v1';

function safeGet(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function safeSet(key: string, v: string): void {
  try {
    localStorage.setItem(key, v);
  } catch {
    /* quota / private mode */
  }
}
function safeRemove(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    /* ignore */
  }
}

export function loadSettings(): Settings {
  const raw = safeGet(KEY_SETTINGS);
  if (!raw) return { ...DEFAULT_SETTINGS };
  try {
    const obj = JSON.parse(raw) as Partial<Settings>;
    return { ...DEFAULT_SETTINGS, ...obj };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(s: Settings): void {
  safeSet(KEY_SETTINGS, JSON.stringify(s));
}

export interface Stats {
  bestTime: Record<string, number>;
  totalSorted: number;
  plays: number;
}

export function loadStats(): Stats {
  const raw = safeGet(KEY_STATS);
  if (!raw) return { bestTime: {}, totalSorted: 0, plays: 0 };
  try {
    const obj = JSON.parse(raw) as Partial<Stats>;
    return { bestTime: obj.bestTime ?? {}, totalSorted: obj.totalSorted ?? 0, plays: obj.plays ?? 0 };
  } catch {
    return { bestTime: {}, totalSorted: 0, plays: 0 };
  }
}

export function saveStats(s: Stats): void {
  safeSet(KEY_STATS, JSON.stringify(s));
}

// ---- 挑战进度 ----

export interface SavedChallenge {
  grains: string;
  elapsed: number;
  assistLeft: number;
  count: number;
  riceRatio: number;
  savedAt: number;
}

export function encodeGrains(grains: Grain[]): string {
  const n = grains.length;
  const arr = new Float32Array(n * 7);
  for (let i = 0; i < n; i++) {
    const g = grains[i];
    const o = i * 7;
    arr[o] = g.type;
    arr[o + 1] = g.variant;
    arr[o + 2] = g.x;
    arr[o + 3] = g.y;
    arr[o + 4] = g.a;
    arr[o + 5] = g.r;
    arr[o + 6] = g.h;
  }
  const bytes = new Uint8Array(arr.buffer);
  let bin = '';
  const CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH) bin += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + CH)));
  return btoa(bin);
}

export function decodeGrains(s: string): Array<{ type: 0 | 1; variant: number; x: number; y: number; a: number; r: number; h: number }> | null {
  try {
    const bin = atob(s);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const arr = new Float32Array(bytes.buffer);
    const n = Math.floor(arr.length / 7);
    const out: Array<{ type: 0 | 1; variant: number; x: number; y: number; a: number; r: number; h: number }> = [];
    for (let i = 0; i < n; i++) {
      const o = i * 7;
      out.push({ type: (arr[o] === 1 ? 1 : 0) as 0 | 1, variant: arr[o + 1], x: arr[o + 2], y: arr[o + 3], a: arr[o + 4], r: arr[o + 5], h: arr[o + 6] });
    }
    return out;
  } catch {
    return null;
  }
}

export function saveChallenge(c: SavedChallenge): void {
  safeSet(KEY_CHALLENGE, JSON.stringify(c));
}
export function loadChallenge(): SavedChallenge | null {
  const raw = safeGet(KEY_CHALLENGE);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as SavedChallenge;
  } catch {
    return null;
  }
}
export function clearChallenge(): void {
  safeRemove(KEY_CHALLENGE);
}
