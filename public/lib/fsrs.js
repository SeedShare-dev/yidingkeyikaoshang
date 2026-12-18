// public/lib/fsrs.js — FSRS-4.5 简化实现（间隔重复排期，纯函数、无依赖、可单测）
// 相比固定间隔（1/3/7/15/30 天），FSRS 按「记忆稳定性 S + 难度 D + 检索概率 R」动态算下次复习时间，
// 在相同记忆留存下复习次数更少（通常省 20-30% 时间）。
export const DAY_MS = 86400000;
export const TARGET_R = 0.9; // 目标留存率
const DECAY = -0.5;
const FACTOR = 19 / 81; // 使 R=0.9 时间隔约等于 S
// FSRS-4.5 默认权重
const W = [0.4872, 1.4003, 3.7145, 13.8206, 5.1618, 1.2298, 0.8975, 0.031,
  1.6474, 0.1367, 1.0461, 2.1072, 0.0793, 0.3246, 1.587, 0.2272, 2.8755];

const clampD = (d) => Math.min(10, Math.max(1, d));
const safeS = (s) => Math.max(0.1, Number(s) || 0);

/** 初始稳定性（按首次评分） */
export function initStability(grade) {
  return Math.max(0.1, W[Math.min(4, Math.max(1, grade)) - 1]);
}
/** 初始难度 */
export function initDifficulty(grade) {
  return clampD(W[4] - Math.exp(W[5] * (grade - 1)) + 1);
}
/** 检索概率：elapsedDays 天后还记得的概率 */
export function retrievability(elapsedDays, stability) {
  const t = Math.max(0, Number(elapsedDays) || 0);
  const s = safeS(stability);
  return Math.pow(1 + (FACTOR * t) / s, DECAY);
}
/** 由稳定性算下次间隔（天），目标留存 TARGET_R */
export function intervalFromStability(stability) {
  const s = safeS(stability);
  const i = (s / FACTOR) * (Math.pow(TARGET_R, 1 / DECAY) - 1);
  return Math.max(1, Math.round(i));
}
/** 新卡 */
export function newCard(now = Date.now()) {
  return { S: 0, D: 0, reps: 0, lapses: 0, last: 0, due: now, state: 'new', v: 2 };
}
/**
 * 一次复习后的新卡状态
 * @param {object} card 旧卡（可为 null）
 * @param {1|2|3|4} grade 1=忘了 2=勉强 3=记得 4=很熟
 * @param {number} now 时间戳
 */
export function review(card, grade, now = Date.now()) {
  const g = Math.min(4, Math.max(1, Number(grade) || 3));
  const old = card && card.S ? card : null;
  let S;
  let D;
  let lapses = (card && card.lapses) || 0;
  if (!old) {
    S = initStability(g);
    D = initDifficulty(g);
    if (g === 1) lapses += 1;
  } else {
    const elapsedDays = Math.max(0, (now - (card.last || now)) / DAY_MS);
    const r = retrievability(elapsedDays, card.S) || 0.9;
    if (g === 1) {
      S = W[11] * Math.pow(card.D || 5, -W[12]) * (Math.pow(card.S + 1, W[13]) - 1) * Math.exp(W[14] * (1 - r));
      lapses += 1;
    } else {
      const hard = g === 2 ? W[15] : 1;
      const easy = g === 4 ? W[16] : 1;
      S = card.S * (1 + Math.exp(W[8]) * (11 - (card.D || 5)) * Math.pow(card.S, -W[9]) * (Math.exp(W[10] * (1 - r)) - 1) * hard * easy);
    }
    const dAfter = (card.D || 5) - W[6] * (g - 3);
    D = clampD(W[7] * initDifficulty(4) + (1 - W[7]) * dAfter);
  }
  S = Math.max(0.1, Math.min(36500, S));
  const interval = intervalFromStability(S);
  return {
    S: Math.round(S * 100) / 100,
    D: Math.round(D * 100) / 100,
    reps: ((card && card.reps) || 0) + 1,
    lapses,
    last: now,
    due: now + interval * DAY_MS,
    interval,
    state: 'review',
    v: 2,
    lastGrade: g,
  };
}
/** 兼容旧的固定间隔记录：{i, reps, due, last} → 转成等效 FSRS 卡 */
export function migrateLegacy(rec, now = Date.now()) {
  if (!rec) return null;
  if (rec.v === 2 && rec.S) return rec;
  const steps = [1, 3, 7, 15, 30];
  const i = Math.min(Math.max(Number(rec.i) || 0, 0), steps.length - 1);
  const S = Math.max(0.5, steps[i] / 1.0); // 档位天数 ≈ 稳定性
  const reps = Number(rec.reps) || 0;
  return {
    S,
    D: clampD(5 + (reps ? -0.2 * Math.min(reps, 8) : 0)),
    reps,
    lapses: 0,
    last: Number(rec.last) || 0,
    due: Number(rec.due) || now,
    state: 'review',
    v: 2,
  };
}