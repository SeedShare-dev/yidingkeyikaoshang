// test-backup-export.mjs — 数据备份完整性回归：自定义题库 / 疑点 / 考点蒸馏 必须进入备份（防换机丢数据）
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import { DatabaseSync } from 'node:sqlite';

const PORT = 4700 + Math.floor(Math.random() * 200);
let server;
let __seededBatchId = 0;

before(async () => {
  await new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(PORT, () => { srv.close(resolve); });
    srv.on('error', reject);
  });
  server = spawn(process.execPath, ['server.mjs', String(PORT)], { stdio: 'ignore' });
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    try { const r = await fetch(`http://localhost:${PORT}/`); if (r.ok) break; } catch { /* wait */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  // 干净克隆的 practice.db 是空库：临时种一条自定义题，让备份导出/幂等测试有意义（测完 after 里删掉）
  try {
    const pdb = new DatabaseSync('practice.db');
    const cnt = pdb.prepare('SELECT COUNT(*) c FROM custom_questions').get().c;
    if (!cnt) {
      const info = pdb.prepare('INSERT INTO custom_batches (name, subject) VALUES (?, ?)').run('备份测试批次', '自定义');
      __seededBatchId = Number(info.lastInsertRowid);
      pdb.prepare('INSERT INTO custom_questions (batch_id, prompt, material, options, answer, answer_index, analysis, images, material_id, category, sub) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
        .run(__seededBatchId, '备份测试题（临时）', '', '[]', '', -1, '', '[]', '', '', '');
    }
    pdb.close();
  } catch (e) { console.error('seed failed:', e.message); }
});
after(() => {
  try { server?.kill(); } catch { /* ignore */ }
  try {
    if (__seededBatchId) {
      const pdb = new DatabaseSync('practice.db');
      pdb.prepare('DELETE FROM custom_questions WHERE batch_id = ?').run(__seededBatchId);
      pdb.prepare('DELETE FROM custom_batches WHERE id = ?').run(__seededBatchId);
      pdb.close();
    }
  } catch { /* ignore */ }
});

test('备份导出包含自定义题库 / 疑点 / 考点蒸馏', async () => {
  const r = await fetch(`http://localhost:${PORT}/api/backup/export`);
  assert.equal(r.status, 200);
  const d = await r.json();
  for (const k of ['customBatches', 'customQuestions', 'doubts', 'distills']) {
    assert.ok(Array.isArray(d[k]), `备份缺少字段 ${k}`);
    assert.equal(typeof d.counts[k], 'number', `counts 缺少 ${k}`);
    assert.equal(d.counts[k], d[k].length, `counts.${k} 与数组长度不一致`);
  }
  assert.ok(d.counts.customQuestions > 0, '当前库中自定义题应大于 0，说明备份确实带出');
  if (d.customQuestions.length) {
    const q = d.customQuestions[0];
    assert.ok('prompt' in q && 'batch_id' in q, '自定义题应带 prompt / batch_id 用于导入重建');
  }
  if (d.customBatches.length) {
    assert.ok('name' in d.customBatches[0], '自定义批次应带 name（导入按名称判重）');
  }
});

test('备份导入幂等：同一份备份重复导入不会翻倍自定义题', async () => {
  const exp = await (await fetch(`http://localhost:${PORT}/api/backup/export`)).json();
  // 仅用自定义题做幂等检查：把批次名改成不存在的名字以便第一次必导入
  const mod = JSON.parse(JSON.stringify(exp));
  for (const b of mod.customBatches) b.name = '幂等测试-' + b.name;
  const before2 = await (await fetch(`http://localhost:${PORT}/api/backup/export`)).json();
  const r1 = await (await fetch(`http://localhost:${PORT}/api/backup/import`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(mod) })).json();
  assert.equal(r1.ok, true);
  assert.ok(r1.customBatches > 0, '第一次应导入批次');
  const r2 = await (await fetch(`http://localhost:${PORT}/api/backup/import`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(mod) })).json();
  assert.equal(r2.ok, true);
  assert.equal(r2.customBatches, 0, '第二次同名批次应全部跳过');
  assert.equal(r2.customQuestions, 0, '第二次自定义题应全部跳过');
  // 清理：删掉这次测试导入的批次与题目
  const after2 = await (await fetch(`http://localhost:${PORT}/api/backup/export`)).json();
  const created = after2.customBatches.filter((b) => String(b.name).startsWith('幂等测试-'));
  for (const b of created) {
    await fetch(`http://localhost:${PORT}/api/custom/batch`, { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: b.id }) });
  }
  const after3 = await (await fetch(`http://localhost:${PORT}/api/backup/export`)).json();
  assert.equal(after3.counts.customBatches, before2.counts.customBatches, '测试批次应已清理干净');
});