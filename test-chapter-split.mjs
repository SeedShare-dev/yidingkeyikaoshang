// test-chapter-split.mjs — 章节目录识别（题本按章拆分）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectChapters } from './public/lib/custom-parser.js';

const BOOK = [
  '第一章 工程问题',
  '1. 一项工程甲单独做要 20 天，乙单独做要 30 天，合作需几天？',
  'A. 10 天', 'B. 12 天', 'C. 15 天', 'D. 18 天',
  '2. 甲管注满需 6 小时，乙管需 4 小时，同时开需多久？',
  'A. 2 小时', 'B. 2.4 小时', 'C. 3 小时', 'D. 3.6 小时',
  '第二章 行程问题',
  '1. 甲乙两地相距 120 公里，两车相向而行，速度分别 40、20，几小时相遇？',
  'A. 1 小时', 'B. 2 小时', 'C. 3 小时', 'D. 4 小时',
  '第三章 利润问题',
  '1. 某商品进价 100 元，标价 150 元，打八折后利润率是多少？',
  'A. 10%', 'B. 20%', 'C. 25%', 'D. 30%',
].join('\n');

test('识别「第X章」并把题目分到各章', () => {
  const chs = detectChapters(BOOK);
  assert.equal(chs.length, 3, `应识别 3 章，实际 ${chs.length}`);
  assert.ok(chs[0].title.includes('工程问题'));
  assert.equal(chs[0].questions, 2, '第一章应有 2 题');
  assert.equal(chs[1].questions, 1);
  assert.equal(chs[2].questions, 1);
});

test('识别「一、/专题/模块/考点」等标题', () => {
  const t = [
    '专题一 言语理解',
    '1. 逻辑填空题一道，选项如下（ ）。',
    'A. 甲', 'B. 乙', 'C. 丙', 'D. 丁',
    '专题二 判断推理',
    '1. 图形推理一道，问下一个是什么。',
    'A. 图一', 'B. 图二', 'C. 图三', 'D. 图四',
  ].join('\n');
  const chs = detectChapters(t);
  assert.equal(chs.length, 2);
  assert.ok(chs[0].title.includes('言语理解'));
});

test('目录页（只有标题没有题目）不会被误判', () => {
  const t = ['第一章 工程问题', '第二章 行程问题', '第三章 利润问题'].join('\n');
  assert.deepEqual(detectChapters(t), []);
});

test('普通题目文本（没有章节标题）返回空', () => {
  const t = ['1. 甲乙丙三人合作，需要几天？', 'A. 3 天', 'B. 4 天', 'C. 5 天', 'D. 6 天'].join('\n');
  assert.deepEqual(detectChapters(t), []);
});

test('只有章节才算，题号里带「一」不误判', () => {
  const t = ['一、工程问题', '1. 甲乙合作需几天？', 'A. 3', 'B. 4', 'C. 5', 'D. 6', '二、行程问题', '1. 相遇问题，求时间。', 'A. 1', 'B. 2', 'C. 3', 'D. 4'].join('\n');
  const chs = detectChapters(t);
  assert.equal(chs.length, 2);
  assert.ok(chs[0].title.startsWith('一、'));
});
test('按需附图：文字题不附图，图形题才附图', async () => {
  const { needsFigureImage } = await import('./public/lib/custom-parser.js');
  // 普通文字题（有 4 个选项）→ 不附图
  assert.equal(needsFigureImage({ prompt: '甲乙合作需要几天？', options: ['A. 3 天', 'B. 4 天', 'C. 5 天', 'D. 6 天'] }), false);
  // 图形题：没有文字选项 → 附图
  assert.equal(needsFigureImage({ prompt: '从所给的四个选项中，选择最合适的一个填入问号处。', options: [] }), true);
  // 题干含"如图/表格" → 附图
  assert.equal(needsFigureImage({ prompt: '如图所示，求阴影面积。', options: ['A. 1', 'B. 2'] }), true);
  assert.equal(needsFigureImage({ prompt: '根据下表回答问题。', options: ['A. 1', 'B. 2'] }), true);
  // AI 标记
  assert.equal(needsFigureImage({ prompt: '题干', options: ['A. x', 'B. y'], needsImage: true }), true);
  // 选项只有空白 → 视为图形题
  assert.equal(needsFigureImage({ prompt: '选出不同的一项', options: ['', '  '] }), true);
});
