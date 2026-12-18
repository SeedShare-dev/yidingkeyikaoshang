// tools/gen-formula-drills.mjs — 批量预生成「只列式」题（一次付费，之后离线可用）
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 3000);
const BASE = `http://127.0.0.1:${PORT}`;
const LIMIT = Number(process.argv.find((a) => a.startsWith('--limit='))?.split('=')[1] || 300);
const CONC = Number(process.argv.find((a) => a.startsWith('--concurrency='))?.split('=')[1] || 4);

const tiku = new DatabaseSync(`${ROOT}/tiku.db`, { readOnly: true });
const pdb = new DatabaseSync(`${ROOT}/practice.db`);
pdb.exec('CREATE TABLE IF NOT EXISTS formula_drills (key TEXT PRIMARY KEY, data TEXT, created_at TEXT)');
const done = new Set(pdb.prepare('SELECT key FROM formula_drills').all().map((r) => String(r.key)));
console.log('已有缓存:', done.size);

// 资料分析题 → 取题干 + 该卷材料
const ids = pdb.prepare("SELECT question_id AS id FROM question_categories WHERE category = '资料分析' AND subject = '公务员·行测' ORDER BY RANDOM() LIMIT 4000").all()
  .map((r) => String(r.id)).filter((id) => !done.has(id));
console.log('候选资料分析题:', ids.length);

const qStmt = tiku.prepare('SELECT questionId, paperId, content, options FROM questions WHERE questionId = ?');
const mapStmt = pdb.prepare('SELECT material_id FROM q_material_map WHERE question_id = ? AND material_id IS NOT NULL LIMIT 1');
const matStmt = pdb.prepare('SELECT content FROM q_materials WHERE material_id = ?');
const picked = [];
for (const id of ids) {
  const q = qStmt.get(Number(id));
  if (!q || !String(q.content || '').match(/\d/)) continue;
  let material = '';
  try {
    const mp = mapStmt.get(Number(id));
    if (mp && mp.material_id != null) {
      const m = matStmt.get(mp.material_id);
      material = m && m.content ? String(m.content) : '';
    }
  } catch { material = ''; }
  if (material.length < 80) continue;
  picked.push({ id, content: q.content, material, options: JSON.parse(q.options || '[]') });
  if (picked.length >= LIMIT) break;
}
console.log('待生成:', picked.length);
if (!picked.length) process.exit(0);

const t0 = Date.now();
let ok = 0, fail = 0;
const up = pdb.prepare("INSERT OR REPLACE INTO formula_drills (key, data, created_at) VALUES (?,?,datetime('now'))");
async function one(r) {
  try {
    const res = await fetch(BASE + '/api/ai/formula-drill', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ questionId: r.id, content: r.content, material: r.material, options: r.options }),
    });
    const j = await res.json();
    if (j && j.ok && Array.isArray(j.options) && j.options.length >= 2) {
      up.run(r.id, JSON.stringify({ stem: j.stem, options: j.options, answer_index: j.answer_index, note: j.note }));
      ok++;
    } else { fail++; if (fail <= 2) console.log('  失败样例:', JSON.stringify(j).slice(0, 160)); }
  } catch (e) { fail++; if (fail <= 2) console.log('  异常:', e.message.slice(0, 120)); }
  if ((ok + fail) % 20 === 0) console.log(`  ${ok + fail}/${picked.length} 成 ${ok} 败 ${fail} ${((Date.now() - t0) / 1000).toFixed(0)}s`);
}
const queue = [...picked];
await Promise.all(Array.from({ length: CONC }, async () => { for (;;) { const r = queue.shift(); if (!r) return; await one(r); } }));
console.log(`✓ 生成 ${ok}，失败 ${fail}，耗时 ${((Date.now() - t0) / 1000).toFixed(0)}s`);

const tx = pdb.prepare("INSERT OR REPLACE INTO formula_drills (key, data, created_at) VALUES (?,?,datetime('now'))");
for (const [k, d] of collected) tx.run(k, d);
const all = pdb.prepare('SELECT key, data FROM formula_drills').all();
const map = {};
for (const r of all) { try { map[r.key] = JSON.parse(r.data); } catch { /* 跳过 */ } }
fs.writeFileSync(`${ROOT}/public/app-assets/formula-drills.json`, JSON.stringify(map));
console.log('导出', Object.keys(map).length, '题 →', (JSON.stringify(map).length / 1024).toFixed(0), 'KB');
