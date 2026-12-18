// test-docx-export.mjs — Word 导出（零依赖 docx 生成）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildDocx, questionsToParagraphs } from './public/lib/docx-export.js';
import { zipEntries } from './public/lib/custom-parser.js';

test('生成的 docx 是合法 ZIP，含 OOXML 必需部件', async () => {
  const bytes = buildDocx({ title: '测试题库', paragraphs: [{ text: '1. 甲乙合作需要几天？' }, { text: '【答案】B', style: 'h2' }] });
  assert.equal(bytes[0], 0x50);
  assert.equal(bytes[1], 0x4b);
  const entries = await zipEntries(bytes);
  const names = entries.map((e) => e.name);
  for (const need of ['[Content_Types].xml', '_rels/.rels', 'word/document.xml']) {
    assert.ok(names.includes(need), `缺少部件 ${need}，实际：${names.join(',')}`);
  }
});

test('document.xml 含文本且 XML 转义正确', async () => {
  const bytes = buildDocx({ title: 'T', paragraphs: [{ text: '甲乙 <合作> & 分工' }] });
  const entries = await zipEntries(bytes);
  const doc = entries.find((e) => e.name === 'word/document.xml');
  assert.ok(doc, '应有 document.xml');
  assert.ok(doc.decoded.includes('甲乙 &lt;合作&gt; &amp; 分工'), '特殊字符应被转义');
  assert.ok(doc.decoded.includes('w:document'), '应是 WordprocessingML');
  assert.ok(doc.decoded.includes('测试') === false, '不同文档内容不应串');
});

test('题目排版：题目本不含答案，解析本含答案与解析', () => {
  const qs = [{ num: 1, prompt: '甲乙合作需几天？', options: ['A. 3 天', 'B. 4 天'], answer: 'B', analysis: '设工程量为 12。' }];
  const qOnly = questionsToParagraphs(qs, { withAnswer: false }).map((p) => p.text).join('\n');
  assert.ok(qOnly.includes('A. 3 天'));
  assert.ok(!qOnly.includes('【答案】'), '题目本不应出现答案');
  const aOnly = questionsToParagraphs(qs, { withAnswer: true }).map((p) => p.text).join('\n');
  assert.ok(aOnly.includes('【答案】B'));
  assert.ok(aOnly.includes('设工程量为 12。'));
});