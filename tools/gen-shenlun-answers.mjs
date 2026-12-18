#!/usr/bin/env node
// tools/gen-shenlun-answers.mjs — 申论「参考答案/采分点」离线生成器
// 用本地库里的给定材料 + 作答要求，让模型产出结构化采分点（非范文全文），结果落 JSON，可人工抽查后再入库。
//
// 用法：
//   node tools/gen-shenlun-answers.mjs --limit 3
//   node tools/gen-shenlun-answers.mjs --limit 100 --from 0 --out .build-env/shenlun-answers.json
//   node tools/gen-shenlun-answers.mjs --all            # 全量 3458 题（约 9M tokens）
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = { limit: 3, from: 0, concurrency: 2, out: path.join(ROOT, '.build-env', 'shenlun-answers.json'), all: false };
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--limit') opt.limit = Number(args[++i]) || 3;
  else if (a === '--from') opt.from = Number(args[++i]) || 0;
  else if (a === '--concurrency') opt.concurrency = Number(args[++i]) || 2;
  else if (a === '--out') opt.out = args[++i];
  else if (a === '--model') opt.model = args[++i];
  else if (a === '--recent') opt.recent = true;
  else if (a === '--years') opt.years = Number(args[++i]) || 3;
  else if (a === '--all') opt.all = true;
  else if (a === '--help' || a === '-h') { console.log('用法: node tools/gen-shenlun-answers.mjs [--limit N] [--from N] [--concurrency 2] [--out file] [--all]'); process.exit(0); }
}

// ---- 读 AI 配置（申论批改 AI）----
const aiDb = new DatabaseSync(path.join(ROOT, 'lib', 'ai-config.db'), { readOnly: true });
const agent = aiDb.prepare("SELECT * FROM ai_agents WHERE role = 'shenlun-grader' LIMIT 1").get();
if (!agent || !agent.api_key) { console.error('✗ 未配置「申论批改 AI」的 api_key（AI 设置页填写）'); process.exit(1); }
const BASE = String(agent.base_url || 'https://api.deepseek.com').replace(/\/+$/, '');
const MODEL = opt.model || 'deepseek-chat';

// ---- 读题库与材料 ----
const tiku = new DatabaseSync(path.join(ROOT, 'tiku.db'), { readOnly: true });
const mats = new DatabaseSync(path.join(ROOT, 'materials.db'), { readOnly: true });

let rows = tiku.prepare(`
  SELECT q.questionId, q.paperId, q.content, p.name AS paperName, p.category
  FROM questions q JOIN papers p ON p.id = q.paperId
  WHERE p.subjectName = '公务员·申论' AND q.chapter = '作答要求'
  ORDER BY q.paperId, q.questionId
`).all();
// 高频优先：只取近 N 年（默认 3 年）的卷子，国考/省考优先
if (opt.recent) {
  const nowY = new Date().getFullYear();
  const minY = nowY - (opt.years || 3);
  rows = rows.filter((r) => {
    const m = String(r.paperName || '').match(/(20\d{2})/);
    return m && Number(m[1]) >= minY;
  });
  const score = (r2) => (String(r2.paperName).includes('国考') ? 100 : 0) + (Number((String(r2.paperName).match(/(20\d{2})/) || [])[1]) || 0);
  rows.sort((a2, b2) => score(b2) - score(a2));
  console.log(`• 近 ${opt.years || 3} 年（>= ${minY}）的申论题：${rows.length} 道`);
}
const todo = opt.all ? rows.slice(opt.from) : rows.slice(opt.from, opt.from + opt.limit);
console.log(`• 申论作答要求共 ${rows.length} 题；本次处理 ${todo.length} 题（并发 ${opt.concurrency}，模型 ${MODEL}）`);

const matStmt = mats.prepare('SELECT title, idx, text FROM materials WHERE paperId = ? ORDER BY idx');

const PROMPT = (material, question) => `你是申论阅卷组的教研员。请根据【给定材料】与【作答要求】，产出这道题的采分点参考答案（不是写范文全文）。

【给定材料】
${material}

【作答要求】
${question}

【输出要求】严格输出 JSON，不要任何解释文字：
{
  "scorePoints": ["采分点1（≤40字）", "..."],   // 4-8 条，按分值权重从高到低
  "structure": "答题结构说明（如 总分总/并列/递进，≤60字）",
  "keywords": ["阅卷必现关键词", "..."],          // 5-10 个
  "pitfalls": ["常见失分点", "..."],              // 3 条
  "outline": "作答提纲（分条，每条≤30字，用于快速对照）"
}
硬性要求：只使用材料中出现的事实与表述，不得编造数据、政策名称或案例；采分点必须能对应到材料原文。`;

function extractJson(text) {
  const s = String(text || '');
  const i = s.indexOf('{');
  const j = s.lastIndexOf('}');
  if (i < 0 || j <= i) return null;
  try { return JSON.parse(s.slice(i, j + 1)); } catch { return null; }
}

async function genOne(item) {
  const blocks = matStmt.all(item.paperId);
  const material = blocks.map((b) => `${b.title ? b.title + '\n' : ''}${b.text}`).join('\n\n').slice(0, 4500);
  if (!material.trim()) return { questionId: item.questionId, error: '该卷无材料' };
  const t0 = Date.now();
  const r = await fetch(`${BASE}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${agent.api_key}` },
    body: JSON.stringify({
      model: MODEL,
      messages: [{ role: 'user', content: PROMPT(material, String(item.content || '').slice(0, 1200)) }],
      temperature: 0.3,
      max_tokens: 3000,
    }),
  });
  if (!r.ok) return { questionId: item.questionId, error: `HTTP ${r.status} ${(await r.text()).slice(0, 120)}` };
  const j = await r.json();
  const msg = (j.choices && j.choices[0] && j.choices[0].message) || {};
  const content = msg.content || msg.reasoning_content || '';
  const parsed = extractJson(content);
  const usage = j.usage || {};
  return {
    questionId: item.questionId,
    paperId: item.paperId,
    paperName: item.paperName,
    ms: Date.now() - t0,
    tokens: { in: usage.prompt_tokens || 0, out: usage.completion_tokens || 0 },
    answer: parsed,
    raw: parsed ? undefined : String(content || '').slice(0, 400),
  };
}

const out = { generatedAt: new Date().toISOString(), model: MODEL, items: [] };
const queue = todo.slice();
let done = 0;
let tin = 0;
let tout = 0;
const worker = async () => {
  while (queue.length) {
    const item = queue.shift();
    const res = await genOne(item).catch((e) => ({ questionId: item.questionId, error: e.message }));
    out.items.push(res);
    done++;
    tin += (res.tokens && res.tokens.in) || 0;
    tout += (res.tokens && res.tokens.out) || 0;
    console.log(`  [${done}/${todo.length}] 题 ${res.questionId} ${res.error ? '失败: ' + res.error : `✓ 采分点 ${res.answer ? (res.answer.scorePoints || []).length : 0} 条 (${res.ms}ms, in ${res.tokens ? res.tokens.in : 0}/out ${res.tokens ? res.tokens.out : 0})`}`);
  }
};
await Promise.all(Array.from({ length: Math.min(opt.concurrency, todo.length) }, () => worker()));

fs.mkdirSync(path.dirname(opt.out), { recursive: true });
fs.writeFileSync(opt.out, JSON.stringify(out, null, 1));
console.log(`\n✓ 完成 ${done} 题；token 输入 ${tin} / 输出 ${tout}；输出 ${opt.out}`);
const okCount = out.items.filter((x) => x.answer && (x.answer.scorePoints || []).length).length;
console.log(`  成功 ${okCount}/${done}；按全量 ${rows.length} 题估算：输入 ${Math.round(tin / Math.max(1, done) * rows.length / 1000)}k tokens，输出 ${Math.round(tout / Math.max(1, done) * rows.length / 1000)}k tokens`);

// ---- 写入 practice.db（App 从这里读展示）----
try {
  const pdb = new DatabaseSync(path.join(ROOT, 'practice.db'));
  pdb.exec(`CREATE TABLE IF NOT EXISTS shenlun_answers (
    question_id INTEGER PRIMARY KEY,
    score_points TEXT,
    structure TEXT,
    keywords TEXT,
    pitfalls TEXT,
    outline TEXT,
    model TEXT,
    created_at TEXT
  )`);
  const up = pdb.prepare(`INSERT OR REPLACE INTO shenlun_answers
    (question_id, score_points, structure, keywords, pitfalls, outline, model, created_at)
    VALUES (?,?,?,?,?,?,?,datetime('now'))`);
  let saved = 0;
  for (const it of out.items) {
    if (!it.answer || !Array.isArray(it.answer.scorePoints) || !it.answer.scorePoints.length) continue;
    up.run(it.questionId,
      JSON.stringify(it.answer.scorePoints),
      String(it.answer.structure || ''),
      JSON.stringify(it.answer.keywords || []),
      JSON.stringify(it.answer.pitfalls || []),
      String(it.answer.outline || ''),
      MODEL);
    saved++;
  }
  console.log(`  已写入 practice.db：${saved} 题`);
} catch (e) {
  console.error('  入库失败（不影响 JSON 输出）:', e.message);
}
