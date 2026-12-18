// test-exam-import.mjs — 整卷（题本类 PDF）导入回归：
//   ① 题号后直接接中文/《 也能切题（原规则要求空格，导致整卷只认出 1 题）
//   ② 判断题自动补「正确/错误」选项
//   ③ 答案串解析与按题号套用
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTxt } from './public/lib/custom-parser.js';
import { parseAnswerKey, applyAnswers, addJudgeOptions } from './public/lib/answer-key.js';

// 取自真实「网友回忆版」题本的排版特征（题号在行首、题号后直接接字、选项有的一行有的跨行）
const PAPER = [
  '一. 政治理论:根据题目要求,在四个选项中选出一个最恰当的答案。',
  '1.习近平总书记强调,政绩观问题是一个根本性问题。关于树立和践行正确政绩观,下列说法正确的有几项?',
  '①要落实"三个区分开来",激励干部开拓进取、干事创业',
  '②抓经济增速要成为领导干部政绩体现的核心内容',
  'A.4项 B.3项 C.2项 D.1项',
  '2.《教育发展"十五五"规划》提出推动教育强国建设迈上新台阶。下列表述正确的是:',
  'A.以高水平应用型大学为主体,布局建设一批国家交叉学科中心',
  'B.逐步推行"国家统筹、以省为主、市县结合"的基础教育管理机制',
  'C.推进学前教育优质发展,提高民办幼儿园学位占比',
  'D.落实教材建设国家事权,全面推进中国特色高质量教材体系建设',
  '3.若两个数的最小公倍数为 72,最大公约数为 12,则这两个数的积是( )。',
  'A. 864   B. 432',
  'C. 216   D. 108',
  '4.(判断题)中国共产党的理想信念,就是马克思主义信仰、共产主义远大理想和中国特色社会主义的共同理想。( )',
].join('\n');

test('整卷：题号后直接接中文/《 也能正确切题', () => {
  const qs = parseTxt(PAPER);
  assert.ok(qs.length >= 3, `应切出至少 3 题，实际 ${qs.length}`);
  const q1 = qs.find((q) => /政绩观/.test(q.prompt));
  const q2 = qs.find((q) => /教育发展/.test(q.prompt));
  assert.ok(q1, '第 1 题应被切出');
  assert.ok(q2, '第 2 题（题号后接《）应被切出');
  assert.equal(q1.options.length, 4, '第 1 题应有 4 个选项');
  assert.equal(q2.options.length, 4, '第 2 题应有 4 个选项');
});

test('整卷：选项跨行（2+2）也能合并成 4 项', () => {
  const qs = parseTxt(PAPER);
  const q3 = qs.find((q) => /最小公倍数/.test(q.prompt));
  assert.ok(q3, '第 3 题应被切出');
  assert.equal(q3.options.length, 4, `跨行选项应合并为 4 项，实际 ${q3.options.length}`);
});

test('判断题：无选项时自动补「正确/错误」', () => {
  const q = addJudgeOptions({ prompt: '4.(判断题)中国的首都是北京。( )', options: [], answer: '' });
  assert.equal(q.options.length, 2);
  assert.match(q.options[0], /正确/);
  assert.match(q.options[1], /错误/);
  // 非判断题不受影响
  const q2 = addJudgeOptions({ prompt: '5.下列说法正确的是:', options: [], answer: '' });
  assert.equal(q2.options.length, 0);
});

test('答案串：区间写法 1-5 ABCCD', () => {
  const map = parseAnswerKey('1-5 ABCCD');
  assert.equal(map.size, 5);
  assert.equal(map.get(1), 'A');
  assert.equal(map.get(3), 'C');
  assert.equal(map.get(5), 'D');
});

test('答案串：逐题写法 1.A 2.B / 1 A 2 B 与多行', () => {
  const map = parseAnswerKey('11.A 12.B 13.C\n14 D 15 B');
  assert.equal(map.get(11), 'A');
  assert.equal(map.get(13), 'C');
  assert.equal(map.get(14), 'D');
  assert.equal(map.get(15), 'B');
});

test('答案串：套用到题目（按题号匹配）', () => {
  const qs = [
    { prompt: '1.甲题', options: [], answer: '' },
    { prompt: '2.乙题', options: [], answer: '' },
    { prompt: '3.丙题', options: [], answer: '' },
  ];
  const applied = applyAnswers(qs, parseAnswerKey('1-3 BCD'));
  assert.equal(applied, 3);
  assert.equal(qs[0].answer, 'B');
  assert.equal(qs[0].answer_index, 1);
  assert.equal(qs[2].answer, 'D');
});