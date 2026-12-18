/**
 * tools/distill-pilot.mjs — 考点蒸馏试点（参照 ERRRC/xingcezhenti 的《蒸馏方法参考》）
 *
 * 目标：先用 50 道题验证字段设计，再决定要不要全量。
 * 指标：字段完备率 / 三级考点 1:1 率 / 疑点率（疑点率=0 要警惕，说明安全阀没接上）
 *
 * 用法：
 *   node tools/distill-pilot.mjs --mock        # 不用 AI，验证管线（几秒）
 *   node tools/distill-pilot.mjs --n 50        # 真实调用（需在 ai-config.db 配好 api_key）
 *   node tools/distill-pilot.mjs --n 50 --subject 事业编·公基 --category 常识判断
 */
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { listAgents, callAgent, initAiConfig, setUsageRecorder } from '../lib/ai-agents.mjs';

const ROOT = process.cwd();
const argv = process.argv.slice(2);
const arg = (k, d) => { const i = argv.indexOf('--' + k); return i >= 0 ? argv[i + 1] : d; };
const N = Number(arg('n', 50));
const SUBJECT = arg('subject', '公务员·行测');
const CATEGORY = arg('category', '资料分析');
const MOCK = argv.includes('--mock');

setUsageRecorder((u) => {
  try {
    pdb.prepare('INSERT INTO ai_usage (role, model, prompt_tokens, completion_tokens, total_tokens, ms, ok) VALUES (?,?,?,?,?,?,?)')
      .run(u.role || 'distill-pilot', u.model, u.promptTokens, u.completionTokens, u.totalTokens, u.ms, u.ok);
  } catch { /* 忽略 */ }
});
const tiku = new DatabaseSync(path.join(ROOT, 'tiku.db'), { readOnly: true });
const pdb = new DatabaseSync(path.join(ROOT, 'practice.db'));
pdb.exec(`CREATE TABLE IF NOT EXISTS question_distill (
  question_id INTEGER PRIMARY KEY,
  subject TEXT, category TEXT,
  point_l1 TEXT, point_l2 TEXT, point_l3 TEXT, detail TEXT,
  ask_model TEXT, reasoning TEXT, fast_method TEXT, traps TEXT, boundary TEXT,
  doubt TEXT, model TEXT, created_at TEXT DEFAULT (datetime('now','localtime'))
)`);

/** 取候选题：按 practice 分类索引，排除已蒸馏的 */
/** 取该卷材料（q_material_map → materials），并把材料里的公式图 OCR 文本拼进来 */
function getMaterial(questionId, paperId) {
  try {
    let text = '';
    const map = pdb.prepare('SELECT material_id FROM q_material_map WHERE question_id = ? LIMIT 1').get(questionId);
    if (map && map.material_id) {
      const m = pdb.prepare('SELECT content FROM q_materials WHERE material_id = ?').get(map.material_id);
      if (m) text = String(m.content || '');
    }
    if (!text) {
      const rows = pdb.prepare('SELECT DISTINCT qm.content FROM q_material_map qmm JOIN q_materials qm ON qm.material_id = qmm.material_id WHERE qmm.paper_id = ?').all(paperId);
      text = rows.map((r) => String(r.content || '')).join('\n');
    }
    const urls = [...String(text).matchAll(/https?:\/\/[^"'\s]+/g)].map((x) => x[0]);
    const extra = [];
    for (const u of urls.slice(0, 12)) {
      const f = pdb.prepare('SELECT text FROM formula_text WHERE url = ?').get(u);
      if (f && f.text && !extra.includes(f.text)) extra.push(f.text);
    }
    return { text: String(text).slice(0, 3000), formulas: extra };
  } catch { return { text: '', formulas: [] }; }
}
function pickQuestions() {
  const norm = (x) => String(x || '').replace(/[\s\u3000，。；：、"'（）()【】\[\],.;:!?？]/g, '').slice(0, 80);
  const ids = pdb.prepare('SELECT question_id id FROM question_categories WHERE subject = ? AND category = ?').all(SUBJECT, CATEGORY).map((r) => r.id);
  const done = new Set(pdb.prepare('SELECT question_id id FROM question_distill').all().map((r) => r.id));
  const out = [];
  for (let i = 0; i < ids.length && out.length < N; i += 1) {
    const id = ids[(i * 7919) % ids.length];           // 打散抽样（文档 §3.2：必须打散，否则全落在同一题型）
    if (done.has(id) || out.some((x) => x.questionId === id)) continue;
    const q = tiku.prepare('SELECT questionId, paperId, chapter, content, options, answer, answerIndex, analysis FROM questions WHERE questionId = ?').get(id);
    if (q && q.content) {
      const key = norm(q.content);
      if (out.some((x) => norm(x.content) === key)) continue;   // 题目去重（跨省重复率很高）
      out.push(q);
    }
  }
  return out;
}

const CANON = [
  ['基期比重', /基期.*比重/], ['基期和差', /基期.*(和差|差值|之差)/], ['基期量计算', /基期.*(量|值)/],
  ['现期比重', /现期.*比重|比重.*(计算|读数)/], ['比重变化判断', /比重.*(变化|升降|判断)/],
  ['增长率比较', /增长率.*(比较|大小|排序)/], ['一般增长率计算', /增长率/],
  ['增长量比较', /增长量.*(比较|大小)/], ['增长量计算', /增长量/],
  ['平均数比较', /平均数.*(比较|大小)/], ['平均数计算', /平均数/],
  ['倍数计算', /倍数/], ['比值比较', /比值.*(比较|大小)|两期.*比值/],
  ['极差比较', /极差/], ['直接读数', /直接读数|读数/], ['综合分析', /综合|其他/],
];
function canonical(l3) {
  const name = String(l3 || '').replace(/（[^）]*）|\([^)]*\)/g, '');
  for (const [std, re] of CANON) if (re.test(name)) return std;
  return '综合分析';
}

const PROMPT = (q) => `你是行测真题教研员。请对下面这道题做「考点蒸馏」，只输出一个 JSON 对象，不要多余文字。

【铁律】
1. 官方答案是唯一事实，禁止改写；若你的分析与官方解析矛盾，只能写进 doubt 字段。
2. 不得引入外部知识（通用解题方法论除外）。
3. 只输出 JSON。

【封闭取值】二级题型只能是：逻辑填空|片段阅读|语句表达|图形推理|定义判断|类比推理|逻辑判断|数学运算|资料分析|常识判断|政治理论。
三级考点：写「大类-小类」，纯考点名，**不要带括号、不要写本题具体做法**（做法写进 detail）。

【资料分析标准考点（必须从这里选，禁止同义换写、禁止加括号、禁止自造）】
基期量计算 | 基期比重 | 基期和差 | 现期和差 | 现期比重 | 比重变化判断 | 一般增长率计算 |
增长率比较 | 增长量计算 | 增长量比较 | 倍数计算 | 平均数计算 | 平均数比较 |
比值比较 | 极差比较 | 直接读数 | 综合分析

【字段】
{
 "l3": "大类-小类（如 资料分析-基期量计算）",
 "detail": "本题在该考点下的具体特征（如 增长量为绝对量型/间隔基期）",
 "ask_model": "题干怎么问 → 该用什么模型（一句话）",
 "reasoning": "3-8 步分步推理，每步必须引用题干里的具体数字或词句，不允许空话",
 "fast_method": "考场最快解法：方法名 + 关键步骤",
 "traps": "1-3 条易错点",
 "boundary": "什么时候不能用这个方法、和相邻考点怎么区分",
 "doubt": "仅当材料缺失/图表缺字/答案与解析矛盾时填写；考点不在标准表里不属于 doubt，留空"
}

 材料：${(q.material || '').slice(0, 2500) || '（本题无材料）'}
${q.formulas && q.formulas.length ? '材料中的公式（OCR）：' + q.formulas.join('；') : ''}

题干：${String(q.content).slice(0, 1200)}
选项：${JSON.stringify(q.options || [])}
官方答案：选项索引 ${q.answerIndex}（从 0 开始），对应字母 ${String.fromCharCode(65 + Number(q.answerIndex))}
官方解析：${String(q.analysis || '').slice(0, 800)}`;

function mockResult(q) {
  // 管线自检用：模拟模型返回（字段齐全、含一条疑点样本）
  return {
    l3: '资料分析-基期量计算',
    detail: '题干给了增长率与增长量，求基期',
    ask_model: '问"上年是多少" → 基期量 = 现期 - 增长量',
    reasoning: '1) 找到现期值；2) 找到增长量；3) 相减；4) 对照选项量级',
    fast_method: '减法是首选，避免求增长率',
    traps: '单位不统一；选项差距小要用尾数',
    boundary: '若只给增长率不给增长量，不能用减法，要用除法',
    doubt: '',
  };
}

const agent = MOCK ? null : await (async () => { await initAiConfig(); const all = listAgents(false); return all.find((x) => x.api_key && String(x.role).includes('xingce')) || all.find((x) => x.api_key); })();
if (!MOCK && !agent) { console.error('✗ 没有配置 api_key 的 AI，先在 App「AI 设置」或 lib/ai-config.db 配好'); process.exit(1); }

const qs = pickQuestions();
console.log(`专题：${SUBJECT} / ${CATEGORY} | 抽样 ${qs.length} 题（${MOCK ? 'MOCK 管线自检' : '真实调用'}）`);

const ins = pdb.prepare(`INSERT OR REPLACE INTO question_distill
 (question_id, subject, category, point_l1, point_l2, point_l3, detail, ask_model, reasoning, fast_method, traps, boundary, doubt, model)
 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
let ok = 0, doubt = 0, fail = 0;
const l3s = new Set();
for (const q of qs) {
  const _m = getMaterial(q.questionId, q.paperId);
  q.material = _m.text;
  q.formulas = _m.formulas;
  let j = null;
  if (MOCK) j = mockResult(q);
  else {
    try {
      const r = await callAgent(agent, PROMPT(q));
      if (r.error) { fail++; continue; }
      const m = String(r.content || '').match(/\{[\s\S]*\}/);
      j = m ? JSON.parse(m[0]) : null;
    } catch { j = null; }
  }
  if (!j || !j.l3) { fail++; continue; }
  const l3 = String(j.l3 || '');
  const l2 = l3.includes('-') ? l3.split('-')[0] : CATEGORY;
  const rawL3 = l3.includes('-') ? l3.split('-').slice(1).join('-') : l3;
  const l3name = canonical(rawL3);
  l3s.add(l3name);
  if (String(j.doubt || '').trim()) doubt++;
  ins.run(q.questionId, SUBJECT, CATEGORY, CATEGORY, l2, l3name, String(j.detail || ''), String(j.ask_model || ''),
    String(j.reasoning || ''), String(j.fast_method || ''), String(j.traps || ''), String(j.boundary || ''), String(j.doubt || ''),
    MOCK ? 'mock' : (agent.model || ''));
  ok++;
}

// ===== 指标 =====
const rows = pdb.prepare('SELECT * FROM question_distill WHERE subject = ? AND category = ?').all(SUBJECT, CATEGORY);
const fieldList = ['point_l2', 'point_l3', 'detail', 'ask_model', 'reasoning', 'fast_method', 'traps', 'boundary'];
const full = rows.length ? rows.reduce((a, r) => a + (fieldList.every((f) => String(r[f] || '').trim().length > 0) ? 1 : 0), 0) / rows.length : 0;
const distinct = new Set(rows.map((r) => r.point_l3).filter(Boolean)).size;
console.log('\n===== 指标 =====');
console.log(`成功 ${ok} / 失败 ${fail}`);
console.log(`字段完备率：${(full * 100).toFixed(1)}%   （目标 ≥95%）`);
console.log(`三级考点 1:1 率：${rows.length ? (distinct / rows.length * 100).toFixed(1) : 0}%   （>30% 说明字段还混，改 prompt 重跑）`);
console.log(`疑点率：${rows.length ? (doubt / rows.length * 100).toFixed(1) : 0}%   （为 0 要警惕：安全阀可能没接上）`);
console.log(`不同考点数：${distinct}`);
console.log('\nTop 考点：');
const dist = {};
for (const r of rows) dist[r.point_l3] = (dist[r.point_l3] || 0) + 1;
Object.entries(dist).sort((a, b) => b[1] - a[1]).slice(0, 8).forEach(([k, v]) => console.log(`  ${k}: ${v}`));