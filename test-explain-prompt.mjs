// test-explain-prompt.mjs — AI 解析「简版/详细版」提示词
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EXPLAIN_BRIEF_RULE, withExplainMode } from './public/lib/explain-prompt.mjs';

const BASE = '请解析这道题，输出以下结构：\n1. 【考点】\n2. 【正确项解析】\n3. 【错误项排除】\n4. 【解题技巧】';

test('简版：追加简版要求，且原结构保留', () => {
  const p = withExplainMode(BASE, true);
  assert.ok(p.includes(EXPLAIN_BRIEF_RULE.trim()), '应包含简版要求');
  assert.ok(p.includes('【考点】'), '基础提示词应保留');
  assert.ok(p.includes('300 字'), '应有字数上限');
  assert.ok(p.length > BASE.length);
});

test('详细版：原样返回，不追加简版要求', () => {
  const p = withExplainMode(BASE, false);
  assert.equal(p, BASE);
  assert.ok(!p.includes('简版要求'));
});

test('健壮性：空提示词/未传 brief 不报错', () => {
  assert.equal(withExplainMode('', false), '');
  assert.ok(withExplainMode('', true).includes('简版要求'));
  assert.equal(withExplainMode(undefined, false), '');
});
test('例题卡提示词：包含决策字段、边界与防编造约束', async () => {
  const { exampleCardsPrompt, cardsToMarkdown } = await import('./public/lib/ai-prompts.mjs');
  const p = exampleCardsPrompt({ name: 't', text: '例1：看到"求上年"先定除以1+r，别乘…' });
  for (const k of ['首步动作', '排除过程', '关键一步', 'BOUNDARY', 'inferred']) {
    assert.ok(p.includes(k), `提示词应包含「${k}」`);
  }
  assert.ok(p.includes('不要写知识点总结'), '应有防"总结化"约束');
  const md = cardsToMarkdown({ name: 'x', cards: [{ title: 'A', firstMove: '先看问法' }], rules: [{ if: '求上年', then: '除以1+r', boundary: '求增长量时不适用' }] });
  assert.ok(md.includes('## 一、规则卡'), 'Markdown 应含规则卡段');
  assert.ok(md.includes('## 二、例题卡'), 'Markdown 应含例题卡段');
  assert.ok(md.includes('BOUNDARY'), 'Markdown 应保留边界');
});
