export const LENTIL = 0 as const;
export const RICE = 1 as const;
export type GrainType = typeof LENTIL | typeof RICE;

/**
 * 一粒谷物。扁豆 = 圆（h = 0），大米 = 胶囊（h > 0 为半段长）。
 * Verlet 积分：速度由 (当前 - 上一步) 推导。
 */
export interface Grain {
  type: GrainType;
  variant: number;
  x: number;
  y: number;
  a: number;
  px: number;
  py: number;
  pa: number;
  invM: number;
  invI: number;
  r: number;
  h: number;
  ca: number;
  sa: number;
  ex: number;
  ey: number;
  sleeping: boolean;
  sleepT: number;
  sorted: boolean;
  gripped: boolean;
  flying: boolean;
  entering: boolean;
  gx: number;
  gy: number;
  ga: number;
  born: number;
  landT: number;
  settleT: number;
  /** 本步内求解器累计位移（预算控制） */
  cx: number;
  cy: number;
  /** 生成阶段标记（参与预热聚拢） */
  pending: boolean;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PointerInfo {
  id: number;
  x: number;
  y: number;
  down: boolean;
  touch: boolean;
  /** 本帧是否移动过（用于混合设备上的控制权判定） */
  moved: boolean;
}
