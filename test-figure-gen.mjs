// test-figure-gen.mjs — 图推配方引擎：规则推导 + 唯一性校验（保证零废题）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyRule, validateQuestion, buildQuestion, questionSvg, sameSpec } from './public/lib/figure-gen.js';

test('数量递增：1→2→3→4', () => {
  const base = { shape: 'circle', count: 1 };
  const rule = { type: 'count_increment', params: { step: 1 } };
  assert.deepEqual([0, 1, 2, 3].map((i) => applyRule(base, i, rule).count), [1, 2, 3, 4]);
});

test('旋转：每次 +90°', () => {
  const base = { shape: 'triangle', rotation: 0 };
  const rule = { type: 'rotation_step', params: { deg: 90 } };
  assert.deepEqual([0, 1, 2, 3].map((i) => applyRule(base, i, rule).rotation), [0, 90, 180, 270]);
});

test('组合规律：形状循环 + 数量递增（不常规题）', () => {
  const base = { shape: 'circle', count: 1 };
  const rule = { type: 'combo', params: { parts: [{ type: 'shape_cycle', params: { list: ['circle', 'square', 'triangle'] } }, { type: 'count_increment', params: { step: 1 } }] } };
  const seq = [0, 1, 2, 3].map((i) => applyRule(base, i, rule));
  assert.deepEqual(seq.map((s) => s.shape), ['circle', 'square', 'triangle', 'circle']);
  assert.deepEqual(seq.map((s) => s.count), [1, 2, 3, 4]);
});

test('校验：恰好一个选项符合规律，选项数固定 4', () => {
  const r = validateQuestion({
    base: { shape: 'circle', count: 1 },
    rule: { type: 'count_increment', params: { step: 1 } },
    distractors: [{ shape: 'circle', count: 3 }, { shape: 'circle', count: 2 }],
  });
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.options.length, 4);
  const hits = r.options.filter((o) => sameSpec(o, r.expected)).length;
  assert.equal(hits, 1, '正确答案必须唯一');
  assert.equal(r.options[r.answerIndex] && sameSpec(r.options[r.answerIndex], r.expected), true, 'answerIndex 必须指向正确项');
});

test('校验：干扰项与答案重复时不影响成立（自动补足）', () => {
  const r = validateQuestion({
    base: { shape: 'square', count: 1 },
    rule: { type: 'count_increment', params: { step: 1 } },
    distractors: [{ shape: 'square', count: 4 }, { shape: 'square', count: 4 }],
  });
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.options.length, 4);
});

test('校验：缺少 base/rule 时明确拒绝', () => {
  assert.equal(validateQuestion({}).ok, false);
  assert.equal(validateQuestion({ base: { shape: 'circle' } }).ok, false);
});

test('渲染：题面含 3 帧 + 问号 + 4 个选项标签', () => {
  const r = buildQuestion({ base: { shape: 'circle', count: 1 }, rule: { type: 'count_increment', params: { step: 1 } } });
  assert.equal(r.ok, true);
  const svg = r.svg || questionSvg(r.sequence, r.options);
  assert.ok(svg.includes('<svg'), '应输出 SVG');
  for (const L of ['A', 'B', 'C', 'D']) assert.ok(svg.includes(`>${L}</text>`), `应含选项标签 ${L}`);
  assert.ok(svg.includes('?'), '应含问号');
});
test('防一题多解：形状循环题里，选项不能有两个都是正确形状', () => {
  const r = validateQuestion({
    base: { shape: 'circle', count: 1 },
    rule: { type: 'shape_cycle', params: { list: ['circle', 'square', 'triangle'] } },
    // 故意给一个"形状正确但大小不同"的干扰项（旧版本会放过 → 一题多解）
    distractors: [{ shape: 'circle', size: 0.8 }, { shape: 'square' }, { shape: 'triangle' }],
  });
  assert.equal(r.ok, true, r.reason);
  const circles = r.options.filter((o) => o.shape === 'circle').length;
  assert.equal(circles, 1, '只能有一个选项是正确形状，实际 ' + circles);
});

test('数量递增题：干扰项数量必须都不同（不能靠忽实忽空凑数）', () => {
  const r = validateQuestion({
    base: { shape: 'circle', count: 1 },
    rule: { type: 'count_increment', params: { step: 1 } },
    distractors: [{ shape: 'circle', count: 4, fill: false }, { shape: 'circle', count: 4, size: 0.8 }, { shape: 'circle', count: 4, rotation: 90 }],
  });
  assert.equal(r.ok, true, r.reason);
  const counts = r.options.map((o) => o.count);
  assert.equal(new Set(counts).size, 4, '四个选项数量应互不相同，实际 ' + JSON.stringify(counts));
});

test('成对数量公式：应为 1,1,2,2（截图里的坏题就是这里错了）', () => {
  const base = { shape: 'circle', count: 1 };
  const rule = { type: 'count_mirror', params: {} };
  assert.deepEqual([0, 1, 2, 3].map((i) => applyRule(base, i, rule).count), [1, 1, 2, 2]);
});

test('截图回归：数量成对 + 形状循环，答案必须是 2 个圆而不是 3 个圆', () => {
  const r = validateQuestion({
    base: { shape: 'circle', count: 1 },
    rule: { type: 'combo', params: { parts: [{ type: 'count_mirror', params: {} }, { type: 'shape_cycle', params: { list: ['circle', 'triangle', 'square'] } }] } },
    distractors: [{ shape: 'circle', count: 3 }, { shape: 'triangle', count: 2 }, { shape: 'square', count: 1 }],
  });
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.expected.shape, 'circle');
  assert.equal(r.expected.count, 2, '第 4 帧应是 2 个圆');
  assert.ok(typeof r.ruleText === 'string' && r.ruleText.includes('组合规律'), '应输出中文规律描述');
});
