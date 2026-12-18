// test-fsrs.mjs — 间隔重复排期（FSRS）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DAY_MS, newCard, review, retrievability, intervalFromStability, migrateLegacy } from './public/lib/fsrs.js';

const T0 = 1765000000000;

test('新卡首次评分：到期时间在未来，间隔 ≥1 天', () => {
  const c = review(null, 3, T0);
  assert.ok(c.S > 0 && c.D >= 1 && c.D <= 10);
  assert.ok(c.interval >= 1);
  assert.ok(c.due > T0);
  assert.equal(c.reps, 1);
});

test('连续答对：稳定性与间隔单调增长', () => {
  let c = review(null, 3, T0);
  const s1 = c.S, i1 = c.interval;
  c = review(c, 3, T0 + i1 * DAY_MS);
  const i2 = c.interval;
  c = review(c, 3, T0 + (i1 + i2) * DAY_MS);
  assert.ok(c.S > s1, '稳定性应增长');
  assert.ok(c.interval > i2 && i2 >= i1, '间隔应递增');
});

test('答错：稳定性下降、间隔缩短、lapses+1', () => {
  let c = review(null, 3, T0);
  for (let k = 0; k < 3; k++) c = review(c, 3, T0 + (k + 1) * c.interval * DAY_MS);
  const before = c.interval;
  const lapses0 = c.lapses;
  const worse = review(c, 1, T0 + 100 * DAY_MS);
  assert.ok(worse.S < c.S, '答错后稳定性应下降');
  assert.ok(worse.interval < before, '间隔应缩短');
  assert.equal(worse.lapses, lapses0 + 1);
});

test('评分越高间隔越长：4 ≥ 3 ≥ 2', () => {
  let base = review(null, 3, T0);
  for (let k = 0; k < 3; k++) base = review(base, 3, T0 + (k + 1) * 30 * DAY_MS);
  const t = T0 + 200 * DAY_MS;
  const g2 = review({ ...base }, 2, t).interval;
  const g3 = review({ ...base }, 3, t).interval;
  const g4 = review({ ...base }, 4, t).interval;
  assert.ok(g3 >= g2 && g4 >= g3, `应满足 4≥3≥2，实际 ${g4}/${g3}/${g2}`);
});

test('检索概率随时间下降', () => {
  const r0 = retrievability(0, 10);
  const r30 = retrievability(30, 10);
  assert.ok(r0 > r30 && r0 > 0.9 && r30 < 0.9);
});

test('间隔与稳定性关系：目标留存 90% 时间隔约等于 S', () => {
  assert.ok(Math.abs(intervalFromStability(10) - 10) <= 1);
  assert.ok(intervalFromStability(0.1) >= 1, '极短稳定性也至少 1 天');
});

test('旧固定间隔记录可迁移', () => {
  const legacy = { i: 2, reps: 3, due: T0, last: T0 - 3 * DAY_MS };
  const c = migrateLegacy(legacy, T0);
  assert.equal(c.v, 2);
  assert.ok(c.S >= 0.5);
  assert.equal(c.reps, 3);
  assert.equal(c.due, T0);
});
