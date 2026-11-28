import type { Mode } from './modes';
import type { StickMode } from '../core/stick';

export interface Settings {
  mode: Mode;
  stickMode: StickMode;
  count: number;
  riceRatio: number; // 0.3 - 0.7
  stickRadius: number; // 1.2 - 4
  sensitivity: number; // 12 - 45
  volume: number; // 0 - 1
  muted: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  mode: 'free',
  stickMode: 'single',
  count: 360,
  riceRatio: 0.5,
  stickRadius: 2.4,
  sensitivity: 25,
  volume: 0.6,
  muted: false,
};

export const LIMITS = {
  count: [200, 1000, 20],
  riceRatio: [0.3, 0.7, 0.05],
  stickRadius: [1.2, 4.4, 0.2],
  sensitivity: [12, 45, 1],
  volume: [0, 1, 0.05],
} as const;
