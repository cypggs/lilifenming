export type Mode = 'free' | 'challenge' | 'zen';

export const MODE_INFO: Record<Mode, { label: string; name: string; hint: string }> = {
  free: { label: '自由', name: '自由解压', hint: '没有目标，没有时间。把混合的颗粒一点点拨开，分完一堆会再来一堆。' },
  challenge: { label: '挑战', name: '分类挑战', hint: '把所有颗粒正确分类到对应区域。不计时倒逼，只记录你用了多久。' },
  zen: { label: '纯粹', name: '纯粹整理', hint: '不计分，不评价。随意整理、归类、摆放，享受从混乱到整齐。' },
};

export const STICK_INFO = {
  single: { label: '单签 · 拨动' },
  dual: { label: '双签 · 夹取' },
} as const;
