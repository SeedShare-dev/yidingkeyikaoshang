// tools/build-distill-stats.mjs — 生成 App 离线用的考点热力图快照（全量蒸馏完成后运行）
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const pdb = new DatabaseSync(path.join(ROOT, 'practice.db'), { readOnly: true });
const points = pdb.prepare(`SELECT point_l3 AS point, COUNT(*) AS n,
  SUM(CASE WHEN TRIM(COALESCE(doubt,'')) <> '' THEN 1 ELSE 0 END) AS doubt
  FROM question_distill WHERE subject = '公务员·行测' GROUP BY point_l3 ORDER BY n DESC`).all();
let total = 0;
try { total = pdb.prepare("SELECT COUNT(*) AS c FROM question_categories WHERE subject = '公务员·行测' AND category = '资料分析'").get().c; } catch { /* ignore */ }
const out = {
  generatedAt: new Date().toISOString(),
  subject: '公务员·行测',
  category: '资料分析',
  total,
  distilled: points.reduce((a, x) => a + x.n, 0),
  doubt: points.reduce((a, x) => a + x.doubt, 0),
  points: points.map((x) => ({ point: x.point, n: x.n, doubt: x.doubt || 0 })),
};
const dest = path.join(ROOT, 'public', 'app-assets', 'distill-stats.json');
fs.mkdirSync(path.dirname(dest), { recursive: true });
fs.writeFileSync(dest, JSON.stringify(out, null, 1));
console.log(`已生成 ${dest}：${out.points.length} 考点 / ${out.distilled} 题 / 疑点 ${out.doubt}`);

// 逐题提示阶梯快照（App 离线用）：question_id -> {point_l3, detail, ask_model, fast_method, reasoning, traps, boundary}
try {
  const rows = pdb.prepare("SELECT question_id, point_l1, point_l2, point_l3, detail, ask_model, reasoning, fast_method, traps, boundary, doubt FROM question_distill WHERE subject = '公务员·行测'").all();
  const map = {};
  for (const r of rows) {
    map[String(r.question_id)] = {
      point_l1: r.point_l1 || '', point_l2: r.point_l2 || '', point_l3: r.point_l3 || '',
      detail: r.detail || '', ask_model: r.ask_model || '', fast_method: r.fast_method || '',
      reasoning: r.reasoning || '', traps: r.traps || '', boundary: r.boundary || '', doubt: r.doubt || '',
    };
  }
  const mdest = path.join(ROOT, 'public', 'app-assets', 'distill-question-map.json');
  fs.writeFileSync(mdest, JSON.stringify(map));
  console.log(`已生成 ${mdest}：${Object.keys(map).length} 题提示数据（${(fs.statSync(mdest).size / 1024).toFixed(0)} KB）`);
} catch (e) { console.log('逐题快照生成失败:', e.message); }