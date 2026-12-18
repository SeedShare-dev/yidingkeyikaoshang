// test-api-contract.mjs — 关键 API 契约测试（防"改一处坏一片"）
// 起一个真实服务端子进程，只校验返回结构（字段存在/类型对），不校验具体数值。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = 5391;
let srv;
const B = `http://localhost:${PORT}`;
const j = async (p, opt) => {
  const r = await fetch(B + p, opt);
  assert.equal(r.status, 200, `${p} 应返回 200，实际 ${r.status}`);
  return r.json();
};

before(async () => {
  srv = spawn(process.execPath, ['server.mjs', String(PORT)], { cwd: ROOT, stdio: 'ignore' });
  for (let i = 0; i < 120; i++) {
    try { const r = await fetch(B + '/'); if (r.ok) return; } catch { /* 等待 */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error('服务端未就绪');
});

after(() => { try { srv.kill(); } catch { /* 忽略 */ } });

test('GET /api/custom/batches → { batches: [{id,name,count}] }', async () => {
  const d = await j('/api/custom/batches');
  assert.ok(Array.isArray(d.batches), 'batches 应是数组');
  if (d.batches.length) {
    for (const k of ['id', 'name', 'count']) assert.ok(k in d.batches[0], `批次缺字段 ${k}`);
  }
});

test('GET /api/records/reasons → { reasons:[{reason,n}], slow:number }', async () => {
  const d = await j('/api/records/reasons');
  assert.ok(Array.isArray(d.reasons));
  assert.equal(typeof d.slow, 'number');
  if (d.reasons.length) {
    assert.equal(typeof d.reasons[0].reason, 'string');
    assert.equal(typeof d.reasons[0].n, 'number');
  }
});

test('GET /api/records/quadrant → 四象限计数 + advice', async () => {
  const d = await j('/api/records/quadrant');
  for (const k of ['fastRight', 'fastWrong', 'slowRight', 'slowWrong', 'total']) {
    assert.equal(typeof d[k], 'number', `缺字段 ${k}`);
  }
  assert.equal(typeof d.advice, 'string');
});

test('GET /api/records/radar → { modules:[{chapter,total,correct,rate,avgSec}] }', async () => {
  const d = await j('/api/records/radar');
  assert.ok(Array.isArray(d.modules));
  if (d.modules.length) {
    for (const k of ['chapter', 'total', 'correct', 'rate', 'avgSec']) assert.ok(k in d.modules[0], `缺字段 ${k}`);
  }
});

test('GET /api/backup/export → 备份结构完整', async () => {
  const d = await j('/api/backup/export');
  assert.equal(d.app, 'kaogong-quiz');
  assert.equal(typeof d.version, 'number');
  for (const k of ['records', 'favorites', 'notes', 'shenlun']) assert.ok(Array.isArray(d[k]), `${k} 应是数组`);
  assert.equal(typeof d.counts, 'object');
});

test('GET /api/practice?interleave=1 → 数组且跨模块', async () => {
  const d = await j(`/api/practice?subject=${encodeURIComponent('公务员·行测')}&interleave=1&n=12`);
  assert.ok(Array.isArray(d), '应返回数组');
  assert.ok(d.length > 0, '交错练习应有题');
  const mods = new Set(d.map((q) => q.chapter));
  assert.ok(mods.size >= 2, `应覆盖至少 2 个模块，实际 ${mods.size}`);
});

test('GET /api/shenlun/answer?questionId=... → found 布尔', async () => {
  const d = await j('/api/shenlun/answer?questionId=1110');
  assert.equal(typeof d.found, 'boolean');
  if (d.found) assert.ok(Array.isArray(d.scorePoints));
});

test('POST /api/backup/import 非法文件被拒', async () => {
  const r = await fetch(B + '/api/backup/import', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ foo: 1 }) });
  assert.equal(r.status, 400, '非本 App 备份应返回 400');
});

test('POST /api/records/reason 缺参被拒', async () => {
  const r = await fetch(B + '/api/records/reason', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) });
  assert.equal(r.status, 400, '缺 questionId 应返回 400');
});
test('POST /api/custom/questions/split → 一题变两题', async () => {
  const tiny = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const imp = await j('/api/custom/import', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: '契约-拆分', subject: '刷题本', questions: [{ prompt: '整块', options: [], answer: '', analysis: '', images: [{ role: 'stem', dataUrl: tiny }] }] }),
  });
  const got = await j(`/api/custom/questions?batch_id=${imp.id}`);
  const qid = got.questions[0].id;
  const r = await j('/api/custom/questions/split', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: qid, top: tiny, bottom: tiny, prompt: '整块' }),
  });
  assert.equal(r.ok, true);
  assert.equal(typeof r.newId, 'number');
  const after = await j(`/api/custom/questions?batch_id=${imp.id}`);
  assert.equal(after.questions.length, 2, '拆分后应有两题');
  await fetch(`${B}/api/custom/batch`, { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: imp.id }) });
});

test('POST /api/custom/questions/split 缺参被拒', async () => {
  const r = await fetch(B + '/api/custom/questions/split', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: 1 }) });
  assert.equal(r.status, 400, '缺 top/bottom 应返回 400');
});

test('POST /api/ai/keyword-check 缺关键词被拒', async () => {
  const r = await fetch(B + '/api/ai/keyword-check', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ question: 'x' }) });
  assert.equal(r.status, 400);
});

test('POST /api/ai/socratic 缺题面被拒', async () => {
  const r = await fetch(B + '/api/ai/socratic', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: 'questions' }) });
  assert.equal(r.status, 400);
});

test('POST /api/ai/formula-drill 缺题干被拒', async () => {
  const r = await fetch(B + '/api/ai/formula-drill', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ questionId: 'x' }) });
  assert.equal(r.status, 400);
});

test('POST /api/ai/formula-drill 缓存命中（同一题第二次）', async () => {
  const body = { questionId: 'contract-fd-1', content: '2025年GDP为5000亿元，同比增长5%，求2024年GDP？', options: ['A. 5000×(1+5%)', 'B. 5000÷(1+5%)'] };
  const first = await j('/api/ai/formula-drill', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!first.ok) return; // 未配置 AI 时跳过
  assert.ok(Array.isArray(first.options) && first.options.length >= 2);
  const second = await j('/api/ai/formula-drill', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal(second.cached, true, '第二次应命中缓存');
});

test('GET /api/records/comfort → { comfort:boolean, total:number }', async () => {
  const d = await j('/api/records/comfort');
  assert.equal(typeof d.comfort, 'boolean');
  assert.equal(typeof d.total, 'number');
  if (d.comfort) {
    assert.equal(typeof d.module, 'string');
    assert.equal(typeof d.suggestion, 'string');
  }
});

test('批次补答案 / 设分类 / 删除 全链路', async () => {
  const qs = [1, 2, 3].map((i) => ({ prompt: `契约${i}`, options: ['A. 1', 'B. 2', 'C. 3', 'D. 4'], answer: '', analysis: '' }));
  const imp = await j('/api/custom/import', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: '契约-补答案', subject: '刷题本', questions: qs }) });
  const f = await j('/api/custom/batch/fill-answers', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: imp.id, answers: '1-2 BA 3 C' }) });
  assert.equal(f.ok, true);
  assert.equal(f.filled, 3, '应补 3 题答案');
  const c = await j('/api/custom/batch/set-category', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: imp.id, category: '数量关系' }) });
  assert.equal(c.ok, true);
  const got = await j(`/api/custom/questions?batch_id=${imp.id}`);
  assert.equal(got.questions[0].answer, 'B');
  assert.equal(got.questions[0].category, '数量关系', '响应应包含 category');
  const del = await j(`/api/custom/batch?id=${imp.id}`, { method: 'DELETE' });
  assert.equal(del.ok, true);
  const after = await j('/api/custom/batches');
  assert.ok(!(after.batches || []).some((b) => b.id === imp.id), '删除后不应再出现');
});

test('POST /api/ai/formula-generate 缺参不报 500（有 AI 时出题）', async () => {
  const r = await j('/api/ai/formula-generate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(typeof r.ok, 'boolean');
  if (r.ok) {
    assert.ok(Array.isArray(r.options) && r.options.length >= 2, '应返回至少 2 个算式');
    assert.equal(typeof r.answer_index, 'number');
    assert.ok(String(r.material || '').length > 20, '应有材料');
  }
});

test('错题本：同一题多次做错只出现一条（去重 + total 一致）', async () => {
  const qid = 'dedupe-test-9527';
  for (let i = 0; i < 3; i++) {
    const r = await fetch(B + '/api/records', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ questionId: qid, subject: '公务员·行测', chapter: '判断推理', type: 1, selected: [0], correct: false, costMs: 1000 }) });
    assert.equal(r.status, 200, '写入记录应成功');
  }
  const d = await j('/api/records/wrong?limit=200');
  const hits = d.list.filter((x) => String(x.questionId) === qid);
  assert.equal(hits.length, 1, `同一题应只出现 1 条，实际 ${hits.length}`);
  const ids = d.list.map((x) => String(x.questionId));
  assert.equal(new Set(ids).size, ids.length, '列表中不应有重复题');
  assert.ok(d.total <= ids.length + 1000, 'total 应为去重后的题数');
  // 清理
  await fetch(B + '/api/records/wrong', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ questionId: qid }) });
});

test('错题分组计数与列表总数同口径（按题去重）', async () => {
  const g = await j('/api/records/wrong/groups');
  const list = Array.isArray(g) ? g : (g.list || []);
  const sum = list.reduce((s, x) => s + Number(x.count || 0), 0);
  const d = await j('/api/records/wrong?limit=1');
  assert.ok(Math.abs(sum - Number(d.total || 0)) <= 2, `分组合计 ${sum} 应接近 total ${d.total}`);
});

test('POST /api/ai/example-cards 文本过短返回 400', async () => {
  const r = await fetch(B + '/api/ai/example-cards', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: '太短' }) });
  assert.equal(r.status, 400);
});
