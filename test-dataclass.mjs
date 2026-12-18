// test-dataclass.mjs — 资料分析问法分类器（规则版）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyDataQuestion, classifyAsk, classifyTopic } from './public/lib/dataclass.js';

const ask = (t) => classifyAsk(t);

test('增长量：问"增加/减少了多少"', () => {
  assert.equal(ask('2020年上半年，我国水产品出口额同比减少约多少亿美元').ask, 'X');
  assert.equal(ask('2018年1-5月，粮油类零售额同比增加多少亿元').ask, 'X');
});

test('增长率：问"增长百分之几/增速"', () => {
  assert.equal(ask('2018年该省大豆产量同比增长率约为多少').ask, 'R');
  assert.equal(ask('与上年相比，该指标增速为').ask, 'R');
});

test('比重：出现"占比/比重/贡献率"', () => {
  assert.equal(ask('2019年第三产业增加值占GDP的比重约为').ask, 'P');
  assert.equal(ask('该行业对经济增长的贡献率是').ask, 'P');
});

test('平均数与倍数', () => {
  assert.equal(ask('2020年该省人均粮食产量约为多少公斤').ask, 'M');
  assert.equal(ask('2021年A是B的多少倍').ask, 'N');
});

test('比较：极值/排序/最接近', () => {
  assert.equal(ask('以下年份中，同比增长率最高的是').ask, 'C');
  assert.equal(ask('男女博士比率最接近的是哪一年').ask, 'C');
});

test('综合分析：下列说法正确/能推出', () => {
  assert.equal(ask('根据上述资料，下列说法正确的是').ask, 'S');
  assert.equal(ask('从上述材料中能够推出的是').ask, 'S');
});

test('基期：上年/去年/同期', () => {
  assert.equal(ask('2019年该省粮食产量比上年约增加多少万吨').ask, 'X');
  assert.equal(ask('该指标去年约为多少').ask, 'B');
});

test('七章考点归类', () => {
  assert.equal(classifyTopic('混合增长率介于两者之间', 'R'), 'yanshui');
  assert.equal(classifyTopic('同比增长率最高的是', 'C'), 'bijiao');
  assert.equal(classifyTopic('占GDP比重约为', 'P'), 'bizhong');
  assert.equal(classifyTopic('人均产量约为', 'M'), 'beishu');
  assert.equal(classifyTopic('同比增长了多少', 'X'), 'abrx');
});

test('一体化分类带置信度', () => {
  const r = classifyDataQuestion({ content: '2019年该省粮食产量同比增长率约为多少', options: ['1.2%', '2.3%', '3.4%', '4.5%'] });
  assert.equal(r.ask, 'R');
  assert.equal(r.topic, 'abrx');
  assert.ok(r.confidence >= 0.8, '关键词命中 + 数值选项 → 高置信，实际 ' + r.confidence);
  assert.equal(classifyDataQuestion({ content: '下列说法正确的是', options: [] }).ask, 'S');
});