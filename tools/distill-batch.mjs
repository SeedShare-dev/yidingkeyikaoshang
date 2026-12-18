/**
 * tools/distill-batch.mjs — 按「材料」批量蒸馏（省钱版）
 * 同一份材料下的 2-5 道小题合并成一次调用，材料只发一次。
 * 用法：node tools/distill-batch.mjs --groups 5
 */
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { listAgents, callAgent, initAiConfig, setUsageRecorder } from '../lib/ai-agents.mjs';

const ROOT = process.cwd();
const argv = process.argv.slice(2);
const arg = (k, d) => { const i = argv.indexOf('--' + k); return i >= 0 ? argv[i + 1] : d; };
const GROUPS = Number(arg('groups', 5));
const SUBJECT = arg('subject', '公务员·行测');
const CATEGORY = arg('category', '资料分析');

const tiku = new DatabaseSync(path.join(ROOT, 'tiku.db'), { readOnly: true });
const pdb = new DatabaseSync(path.join(ROOT, 'practice.db'));
pdb.exec('PRAGMA busy_timeout = 20000');
pdb.exec(`CREATE TABLE IF NOT EXISTS ai_usage (id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT DEFAULT (datetime('now','localtime')), role TEXT, model TEXT, prompt_tokens INTEGER, completion_tokens INTEGER, total_tokens INTEGER, ms INTEGER, ok INTEGER)`);
setUsageRecorder((u) => {
  try {
    pdb.prepare('INSERT INTO ai_usage (role, model, prompt_tokens, completion_tokens, total_tokens, ms, ok) VALUES (?,?,?,?,?,?,?)')
      .run(u.role || 'distill-batch', u.model, u.promptTokens, u.completionTokens, u.totalTokens, u.ms, u.ok);
  } catch { /* 忽略 */ }
});

const CANON = [
  ['基期比重', /基期.*比重/], ['基期和差', /基期.*(和差|差值|之差)/], ['基期量计算', /基期.*(量|值)/],
  ['现期比重', /现期.*比重|比重.*(计算|读数)/], ['比重变化判断', /比重.*(变化|升降)/],
  ['增长率比较', /增长率.*(比较|大小|排序)/], ['一般增长率计算', /增长率/],
  ['增长量比较', /增长量.*(比较|大小)/], ['增长量计算', /增长量/],
  ['平均数比较', /平均数.*(比较|大小)/], ['平均数计算', /平均数/],
  ['倍数计算', /倍数/], ['比值比较', /比值.*(比较|大小)|两期.*比值/],
  ['极差比较', /极差/], ['直接读数', /直接读数|读数/], ['综合分析', /综合|其他/],
];
const canonical = (l3) => {
  const name = String(l3 || '').replace(/（[^）]*）|\([^)]*\)/g, '');
  for (const [std, re] of CANON) if (re.test(name)) return std;
  return '综合分析';
};

function materialOf(questionId, paperId) {
  try {
    let text = '';
    const map = pdb.prepare('SELECT material_id FROM q_material_map WHERE question_id = ? LIMIT 1').get(questionId);
    if (map && map.material_id) {
      const m = pdb.prepare('SELECT content FROM q_materials WHERE material_id = ?').get(map.material_id);
      if (m) text = String(m.content || '');
    }
    if (!text) text = pdb.prepare('SELECT text FROM materials WHERE paperId = ? ORDER BY idx').all(paperId).map((r) => String(r.text || '')).join('\n');
    const urls = [...String(text).matchAll(/https?:\/\/[^"'\s]+/g)].map((x) => x[0]);
    const formulas = [];
    for (const u of urls.slice(0, 12)) {
      const f = pdb.prepare('SELECT text FROM formula_text WHERE url = ?').get(u);
      if (f && f.text && !formulas.includes(f.text)) formulas.push(f.text);
    }
    return { text: String(text).slice(0, 3000), formulas };
  } catch { return { text: '', formulas: [] }; }
}

// 按 paperId 分组：同一卷里连续的资料分析题（共享材料）
function pickGroups() {
  const ids = pdb.prepare("SELECT question_id id FROM question_categories WHERE subject = ? AND category = ?").all(SUBJECT, CATEGORY).map((r) => r.id);
  const done = new Set(pdb.prepare('SELECT question_id id FROM question_distill').all().map((r) => r.id));
  const byPaper = new Map();
  for (const id of ids) {
    if (done.has(id)) continue;
    const q = tiku.prepare('SELECT questionId, paperId, chapter, content, options, answer, answerIndex, analysis FROM questions WHERE questionId = ?').get(id);
    if (!q || !q.content) continue;
    if (!byPaper.has(q.paperId)) byPaper.set(q.paperId, []);
    byPaper.get(q.paperId).push(q);
  }
  const groups = [...byPaper.values()].filter((g) => g.length >= 1).sort((a, b) => b.length - a.length);
  return groups.slice(0, GROUPS);
}

const PROMPT = (mat, qs) => `你是行测真题教研员。下面是一份资料分析材料 + 该材料下的 ${qs.length} 道小题，请逐题做「考点蒸馏」，只输出一个 JSON 对象。

【铁律】
1. 官方答案是唯一事实，禁止改写；答案与解析矛盾只能写进 doubt。
1.5 若某题的考点确实不在标准表里，l3 写成「扩展:考点名」（照样禁止括号与同义换写），**不要**把这件事写进 doubt。
2. 不得引入外部知识（通用方法论除外）。
3. 只输出 JSON：{"items":[{"qid":<题号>,"l3":..,"detail":..,"ask_model":..,"reasoning":..,"fast_method":..,"traps":..,"boundary":..,"doubt":..}（doubt 只在材料缺失或答案矛盾时填，否则空字符串）]}

【资料分析标准考点（必须选一个，禁止同义换写/加括号/自造）】
基期量计算 | 基期比重 | 基期和差 | 现期和差 | 现期比重 | 比重变化判断 | 一般增长率计算 | 增长率比较 | 增长量计算 | 增长量比较 | 倍数计算 | 平均数计算 | 平均数比较 | 比值比较 | 极差比较 | 直接读数 | 综合分析

【材料】
${mat.text || '（无材料）'}
${mat.formulas.length ? '材料中的公式（OCR）：' + mat.formulas.join('；') : ''}

【小题】
${qs.map((q, i) => `第 ${i + 1} 题（qid=${q.questionId}）
题干：${String(q.content).slice(0, 600)}
选项：${JSON.stringify(q.options || [])}
官方答案：索引 ${q.answerIndex}（字母 ${String.fromCharCode(65 + Number(q.answerIndex))}）`).join('\n\n')}

注意：同一材料下的多题，考点要区分开（别都写同一个），reasoning 每步引用材料里的具体数字。`;

const agent = await (async () => { await initAiConfig(); const a = listAgents(false); return a.find((x) => x.api_key && String(x.role).includes('xingce')) || a.find((x) => x.api_key); })();
if (!agent) { console.error('✗ 没有可用 api_key'); process.exit(1); }

let groups = pickGroups();
const CHUNK = Number(arg('chunk', 10));
if (CHUNK > 0) {
  const split = [];
  for (const g of groups) for (let i = 0; i < g.length; i += CHUNK) split.push(g.slice(i, i + CHUNK));
  groups = split;
}
console.log(`按材料分组：${groups.length} 组，共 ${groups.reduce((a, g) => a + g.length, 0)} 题（${agent.model}）`);

const ins = pdb.prepare(`INSERT OR REPLACE INTO question_distill
 (question_id, subject, category, point_l1, point_l2, point_l3, detail, ask_model, reasoning, fast_method, traps, boundary, doubt, model)
 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
let ok = 0, doubt = 0, fail = 0;
for (let gi = 0; gi < groups.length; gi++) {
  const g = groups[gi];
  const mat = materialOf(g[0].questionId, g[0].paperId);
  let items = null;
  try {
    const r = await callAgent(agent, PROMPT(mat, g));
    if (r.error) { console.log('  组失败:', r.error.slice(0, 60)); fail += g.length; continue; }
    const m = String(r.content || '').match(/\{[\s\S]*\}/);
    const j = m ? JSON.parse(m[0]) : null;
    items = j && Array.isArray(j.items) ? j.items : null;
  } catch { items = null; }
  if (!items) { fail += g.length; console.log('  组解析失败，跳过', g.length, '题'); continue; }
  for (const it of items) {
    const qid = Number(it.qid);
    const q = g.find((x) => x.questionId === qid) || g[0];
    if (!q) continue;
    const l3 = canonical(it.l3);
    if (String(it.doubt || '').trim()) doubt++;
    const row = [q.questionId, SUBJECT, CATEGORY, CATEGORY, '资料分析', l3, String(it.detail || ''), String(it.ask_model || ''), String(it.reasoning || ''), String(it.fast_method || ''), String(it.traps || ''), String(it.boundary || ''), String(it.doubt || ''), agent.model || ''];
    let okIns = false;
    for (let attempt = 0; attempt < 12 && !okIns; attempt++) {
      try { ins.run(...row); okIns = true; }
      catch (e) { console.log('  ⚠ 写库失败重试:', String((e && e.message) || e).slice(0, 60)); await new Promise((r) => setTimeout(r, 3000)); }
    }
    if (!okIns) { console.log('  ⚠ 写库被锁 36s，跳过 1 题:', q.questionId); fail++; continue; }
    ok++;
  }
  console.log(`[进度 ${gi + 1}/${groups.length}] 成功 ${ok} · 疑点 ${doubt} · 失败 ${fail}`);
}

const rows = pdb.prepare('SELECT * FROM question_distill WHERE subject = ? AND category = ?').all(SUBJECT, CATEGORY);
const distinct = new Set(rows.map((r) => r.point_l3)).size;
const u = pdb.prepare("SELECT prompt_tokens pt, completion_tokens ct, total_tokens tt, ms FROM ai_usage WHERE role = ?").all(agent.role || 'xingce-explainer');
const pt = u.reduce((a, r) => a + (r.pt || 0), 0), ct = u.reduce((a, r) => a + (r.ct || 0), 0), ms = u.reduce((a, r) => a + (r.ms || 0), 0);
const cost = (pt * 0.5 + ct * 2) / 1e6;
console.log('\n===== 结果 =====');
console.log(`成功 ${ok} 题 / 失败组影响 ${fail} 题`);
console.log(`1:1 率：${rows.length ? (distinct / rows.length * 100).toFixed(1) : 0}%（${distinct} 个考点 / ${rows.length} 题）`);
console.log(`疑点率：${rows.length ? (doubt / rows.length * 100).toFixed(1) : 0}%（${doubt} 条）`);
console.log(`本次用量：${pt} 输入 + ${ct} 输出 token，耗时 ${(ms / 1000).toFixed(1)}s，约 ¥${cost.toFixed(4)}`);
console.log(`折算单题：¥${rows.length ? (cost / rows.length).toFixed(5) : 0}`);
const dist = {};
for (const r of rows) dist[r.point_l3] = (dist[r.point_l3] || 0) + 1;
console.log('考点分布:', Object.entries(dist).sort((a, b) => b[1] - a[1]).map(([k, v]) => k + ':' + v).join(' | '));