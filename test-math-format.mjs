// test-math-format.mjs — AI 解析里的公式整理
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeMathText, normalizeMathBlock } from './public/lib/math-format.js';

test('分数：纯数字直接斜杠，含字母加括号', () => {
  assert.equal(normalizeMathText('\\frac{1}{2}'), '1/2');
  assert.equal(normalizeMathText('效率 \\frac{W}{t} 恒定'), '效率 (W)/(t) 恒定');
  assert.equal(normalizeMathText('\\dfrac{3}{4}'), '3/4');
});

test('符号：乘除、根号、上下标、希腊字母', () => {
  assert.equal(normalizeMathText('a \\times b \\div c'), 'a × b ÷ c');
  assert.equal(normalizeMathText('x^{2} + y^{3}'), 'x² + y³');
  assert.equal(normalizeMathText('\\sqrt{16} = 4'), '√16 = 4');
  assert.equal(normalizeMathText('\\pi r^{2}'), 'π r²');
});

test('清理：美元符、代码块、残留命令', () => {
  assert.equal(normalizeMathText('$x = 5$'), 'x = 5');
  assert.equal(normalizeMathText('```latex\n\\frac{2}{3}\n```'), '2/3');
  assert.ok(!normalizeMathText('\\frac{1}{2}').includes('\\'));
});

test('不动普通中文与换行结构', () => {
  const src = '第一步：设工程量为 12。\n第二步：效率 = 12/20 = 0.6。';
  assert.equal(normalizeMathBlock(src), src);
});

test('复杂行：百分比与括号分数', () => {
  assert.equal(normalizeMathText('利润率 = \\frac{50}{100} \\times 100\\%'), '利润率 = 50/100 × 100%');
});
test('材料引用：[materialid] → 给定资料N（不重复"给定资料"）', async () => {
  const { humanizeMaterialRefs, buildMaterialIndex } = await import('./public/lib/text-fix.mjs');
  const map = buildMaterialIndex([{ id: 187364, idx: 0 }, { id: 187365, idx: 1 }, { id: 187366, idx: 2 }]);
  const a = humanizeMaterialRefs('根据给定资料[materialid]187366[/materialid]，概括问题。', map);
  assert.equal(a, '根据给定资料3，概括问题。');
  const b = humanizeMaterialRefs('[materialid]187364[/materialid]~[materialid]187366[/materialid]反映了什么？', map);
  assert.equal(b, '给定资料1~3反映了什么？');
  const c = humanizeMaterialRefs('给定资料[materialid]187364[/materialid]~[materialid]187366[/materialid]', map);
  assert.equal(c, '给定资料1~3');
  // 未知 id 退化为「见材料」，不留裸标记
  const d = humanizeMaterialRefs('[materialid]999[/materialid]的内容', map);
  assert.ok(!d.includes('[materialid]'), '不应残留标记');
});

test('公式图内联：有 OCR 文本则替换，无则占位', async () => {
  const { inlineFormulaImages } = await import('./public/lib/text-fix.mjs');
  const html = '总额增长<img flag="tex" src="https://x/a?latex=AAA" />，出口增长<img flag="tex" src="https://x/b?latex=BBB" />。';
  const out = inlineFormulaImages(html, (u) => (u.includes('AAA') ? '12.33%' : ''));
  assert.ok(out.includes('12.33%'), '应替换已知公式');
  assert.ok(!out.includes('<img'), '不应残留 img 标签');
  assert.ok(out.includes('（公式）'), '未知公式应占位');
});
