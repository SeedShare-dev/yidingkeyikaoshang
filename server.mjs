/**
 * 考公刷题 Web 服务（零依赖）
 *  - 静态文件：public/
 *  - 题库 API：tiku.db（node:sqlite 只读）
 *  - 刷题/判分逻辑：选择题 answerIndex 判分；多选数组判分；申论返回 AI 批改占位
 *  - AI 配置 API：ai-config.db（五个 AI 智能体的 prompt/skill/key/url 热更新）
 *
 * 启动：node server.mjs [端口]   （默认 3000）
 */
import http from 'node:http';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import os from 'node:os';
import { humanizeMaterialRefs, buildMaterialIndex, inlineFormulaImages } from './public/lib/text-fix.mjs';
import { createLocalApi } from './public/lib/local-queries.js';
import { formulaGenPrompt, extractJsonLoose, exampleCardsPrompt, cardsToMarkdown, figureRecipePrompt } from './public/lib/ai-prompts.mjs';
import { buildQuestion } from './public/lib/figure-gen.js';
import { withExplainMode } from './public/lib/explain-prompt.mjs';
/** 统一的数学与排版输出规范：所有 AI 输出都必须遵守（防止 \frac 满天飞） */
export const OUTPUT_RULES = `【数学与排版规范（必须遵守）】
1. 禁止使用 LaTeX 语法：不要出现 \( \) \[ \] $ $ \frac \dfrac \sqrt \times \div \quad \Rightarrow \text{} 等命令。
2. 分数写成 A/B 或 (A+B)/12；带字母的分子分母要加括号，如 (A+B)/12。
3. 乘号用 ×、除号用 ÷、约等号用 ≈、不等于用 ≠、箭头用 ⇒。
4. 平方用 ²、立方用 ³；上下标能写成正常文字就写文字。
5. 计算过程一行一步，每步前面用「步骤1：」这类中文标签，不要用加粗星号。
6. 选项写「D. 20」，不要写成 **D. 20**。`;
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { listAgents, setUsageRecorder, getAgent, updateAgent, getHistory, callAgent, callAgentStream, initAiConfig, listUserSkills, addUserSkill, deleteUserSkill } from './lib/ai-agents.mjs';
import { extractMaterialFromPdf } from './lib/pdf-ocr.mjs';
import { FENBI_TREE, ESSAY_TREE, SHENLUN_TREE, ZONGYING_TREE } from './lib/fenbi-tree.mjs';
import { mapChapterToNode } from './lib/xingce-chapter-map.mjs';
import { buildQuantityPrompt, buildVerbalPrompt, parseGeneratedQuestions } from './public/lib/question-gen.js';
import { buildSkillPrompt, buildShenlunMethodPrompt, parseSkillOutput } from './public/lib/skill-gen.js';
import { customQuestionHtml, parseImages } from './public/lib/custom-parser.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.argv[2] || process.env.PORT || 3000);
// 默认只监听本机回环地址，避免同一 Wi-Fi 下的其他设备直接读写你的做题记录 / 调用 AI 接口。
// 需要手机在局域网访问时：设置 KAOGONG_HOST=0.0.0.0（同时启用访问令牌），启动后按终端打印的带 token 链接打开。
const HOST = process.env.KAOGONG_HOST || '127.0.0.1';
const isLoopbackHost = ['127.0.0.1', 'localhost', '::1'].includes(HOST);
const ACCESS_TOKEN = String(process.env.KAOGONG_TOKEN || '').trim()
  || (isLoopbackHost ? '' : crypto.randomBytes(18).toString('hex'));
const DB_FILE = path.join(__dirname, 'tiku.db');
const PUBLIC_DIR = path.join(__dirname, 'public');
const outDir = path.join(__dirname, 'out');

if (!fs.existsSync(DB_FILE)) {
  console.error(`✗ 找不到题库文件: ${DB_FILE}`);
  console.error('  题库以 tiku.db.part-* 分卷随仓库分发，请先运行一次：node tools/reassemble-tiku.mjs');
  process.exit(1);
}

const db = new DatabaseSync(DB_FILE, { readOnly: true });

/** 公式图 → OCR 文本（进程内缓存） */
const formulaCache = new Map();
function formulaLookup(url) {
  if (formulaCache.has(url)) return formulaCache.get(url);
  let t = '';
  try {
    const row = pdb.prepare('SELECT text FROM formula_text WHERE url = ?').get(url);
    t = row && row.text ? row.text : '';
  } catch { t = ''; }
  formulaCache.set(url, t);
  return t;
}

/** 某题的「给定资料」编号表：material_id → 1..N */
function materialIndexForQuestion(questionId) {
  try {
    const row = db.prepare('SELECT paperId FROM questions WHERE questionId = ?').get(String(questionId)) || db.prepare('SELECT paperId FROM questions WHERE questionId = ?').get(Number(questionId));
    if (!row) return new Map();
    const qrows = db.prepare('SELECT questionId, content FROM questions WHERE paperId = ?').all(row.paperId);
    // 该卷题干里出现的 materialId
    const seen = new Set();
    for (const r of qrows) for (const m of String(r.content || '').matchAll(/\[materialid\]\s*(\d+)/g)) seen.add(Number(m[1]));
    const sorted = [...seen].sort((a, b) => a - b);
    const span = sorted.length ? sorted[sorted.length - 1] - sorted[0] + 1 : 0;
    // 真实映射（q_material_map）
    let mats = [];
    const ids = qrows.map((r) => r.questionId);
    if (ids.length) {
      const ph = ids.map(() => '?').join(',');
      try { mats = pdb.prepare(`SELECT DISTINCT material_id AS id FROM q_material_map WHERE question_id IN (${ph}) AND material_id IS NOT NULL ORDER BY material_id`).all(...ids); } catch { mats = []; }
      if (!mats.length) {
        try { mats = pdb.prepare(`SELECT DISTINCT material_id AS id FROM q_material_map WHERE question_id IN (${ph}) AND material_id IS NOT NULL ORDER BY material_id`).all(...ids.map(String)); } catch { mats = []; }
      }
    }
    // 映射条数覆盖不了 id 跨度时（申论常见），用 id 差值还原真实资料序号
    if (mats.length && mats.length >= span) return buildMaterialIndex(mats.map((m, i) => ({ id: m.id, idx: i })));
    if (sorted.length) {
      // 申论常见：materialid 是源库 id、不连续（跨度很大）→ 按题干中首次出现的顺序编号 1..N（与材料1..N一致）
      if (span > 50) {
        const order = [];
        for (const r of qrows) for (const m of String(r.content || '').matchAll(/\[materialid\]\s*(\d+)/g)) { const idn = Number(m[1]); if (!order.includes(idn)) order.push(idn); }
        if (order.length) return buildMaterialIndex(order.map((idn, i) => ({ id: String(idn), idx: i })));
      }
      const minId = sorted[0];
      return buildMaterialIndex(sorted.map((id) => ({ id: String(id), idx: id - minId })));
    }
    return new Map();
  } catch {
    return new Map();
  }
}

/** 题干/材料清洗：[materialid] → 给定资料N；公式图 → OCR 文本 */
function fixQuestionText(text, questionId) {
  let out = String(text || '');
  if (!out) return out;
  if (out.includes('[materialid]')) out = humanizeMaterialRefs(out, questionId != null ? materialIndexForQuestion(questionId) : new Map());
  if (out.includes('flag="tex"')) out = inlineFormulaImages(out, formulaLookup);
  return out;
}

/** 批量清洗练习结果里的题干/材料（公式图 → 文本，materialid → 给定资料N） */
function fixPracticeText(list) {
  if (!Array.isArray(list)) return list;
  return list.map((q) => {
    if (!q) return q;
    const out = { ...q };
    if (out.content) out.content = fixQuestionText(out.content, out.questionId);
    if (out.contentHtml) out.contentHtml = fixQuestionText(out.contentHtml, out.questionId);
    if (out.material) out.material = fixQuestionText(out.material, out.questionId);
    if (out.materialHtml) out.materialHtml = fixQuestionText(out.materialHtml, out.questionId);
    return out;
  });
}

// 题库完整性守卫：重组不完整/分卷损坏会拼出缺表的库，这里给出可执行的指引而不是让接口报 no such table
{
  const hasSchema = db.prepare(
    "SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name IN ('questions','papers')"
  ).get().n;
  if (hasSchema < 2) {
    console.error('✗ tiku.db 不完整（缺少题库核心表）。可能是分卷下载不完整或重组时 MD5 校验失败后被忽略。');
    console.error('  处理：删除 tiku.db → 重新 git clone 本仓库 → 再运行 node tools/reassemble-tiku.mjs（看它是否打印 MD5 校验通过）。');
    process.exit(1);
  }
}
initAiConfig(); // 初始化 ai-config.db（首次自动写入五个 AI 默认配置）

// ---------- 做题记录库（可写 practice.db，独立于只读 tiku.db） ----------
const PRACTICE_DB = process.env.KAOGONG_PRACTICE_DB || path.join(__dirname, 'practice.db');
const pdb = new DatabaseSync(PRACTICE_DB, { timeout: 10000 });

// 疑点复核表（做题时标"存疑"的题）
pdb.exec("CREATE TABLE IF NOT EXISTS doubts (question_id TEXT PRIMARY KEY, subject TEXT, chapter TEXT, reason TEXT, created_at TEXT)");

// AI 用量统计表（token/耗时；用于「我的 → AI 用量」）
pdb.exec(`CREATE TABLE IF NOT EXISTS ai_usage (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT DEFAULT (datetime('now','localtime')),
  role TEXT, model TEXT,
  prompt_tokens INTEGER, completion_tokens INTEGER, total_tokens INTEGER,
  ms INTEGER, ok INTEGER
)`);
try { pdb.exec("ALTER TABLE ai_usage ADD COLUMN feature TEXT DEFAULT ''"); } catch { /* 列已存在 */ }
try {
  setUsageRecorder((u) => {
    pdb.prepare('INSERT INTO ai_usage (role, model, prompt_tokens, completion_tokens, total_tokens, ms, ok, feature) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(u.role, u.model, u.promptTokens, u.completionTokens, u.totalTokens, u.ms, u.ok, u.feature || '');
  });
} catch { /* 忽略 */ }

// ---------- 派生索引自检（question_categories / q_materials / q_material_map 存于 practice.db） ----------
// 这三张表是纯派生数据（无用户数据）：新机上由随仓库分发的 tiku-index.db 自动灌入，一次性。
{
  const DERIVED = ['question_categories', 'q_materials', 'q_material_map'];
  const exists = (t) =>
    pdb.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name=?").get(t).n > 0;
  const missing = DERIVED.filter((t) => !exists(t));
  if (missing.length > 0) {
    const IDX_FILE = path.join(__dirname, 'tiku-index.db');
    if (!fs.existsSync(IDX_FILE)) {
      console.error(`✗ practice.db 缺少派生索引表（${missing.join(', ')}），且找不到 tiku-index.db。`);
      console.error('  请确认已完整 git clone 本仓库（勿用第三方下载工具），仓库根目录应有 tiku-index.db。');
      process.exit(1);
    }
    console.log('… 检测到 practice.db 缺少派生索引表，正在从 tiku-index.db 灌入（仅首次 / 重建库时执行，不影响做题记录）');
    pdb.exec(`ATTACH DATABASE '${IDX_FILE.replace(/'/g, "''")}' AS idxsrc`);
    pdb.exec(`
      CREATE TABLE IF NOT EXISTS question_categories (
        question_id INTEGER NOT NULL,
        subject TEXT NOT NULL,
        category TEXT NOT NULL,
        sub TEXT NOT NULL,
        updated_at TEXT DEFAULT (datetime('now','localtime')),
        PRIMARY KEY (question_id, subject)
      );
      CREATE INDEX IF NOT EXISTS idx_qc_category ON question_categories(category, sub);
      CREATE TABLE IF NOT EXISTS q_materials (
        material_id INTEGER NOT NULL,
        subject TEXT NOT NULL,
        content TEXT,
        updated_at TEXT DEFAULT (datetime('now','localtime')),
        PRIMARY KEY (material_id, subject)
      );
      CREATE TABLE IF NOT EXISTS q_material_map (
        question_id INTEGER NOT NULL,
        subject TEXT NOT NULL,
        material_id INTEGER,
        PRIMARY KEY (question_id, subject)
      );
    `);
    for (const t of DERIVED) {
      const n = pdb.prepare(`INSERT OR REPLACE INTO main.${t} SELECT * FROM idxsrc.${t}`).run().changes;
      console.log(`  ${t}: ${n} 行`);
    }
    pdb.exec('DETACH DATABASE idxsrc');
    console.log('… 索引灌入完成（已写入 practice.db，后续启动会自动跳过；更新代码或题库不会重复灌入）');
  }
}
// 附加只读题库,供 practice.db 侧的统计 SQL 引用真实题目(排除已删题的索引残留)
pdb.exec(`ATTACH DATABASE ${JSON.stringify(DB_FILE)} AS tiku`);
pdb.exec(`
  CREATE TABLE IF NOT EXISTS practice_records (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    question_id INTEGER NOT NULL,
    paper_id INTEGER DEFAULT NULL,
    subject TEXT NOT NULL,
    chapter TEXT NOT NULL DEFAULT '',
    question_type INTEGER DEFAULT 0,
    selected TEXT DEFAULT '',
    is_correct INTEGER,             -- 客观题 0/1；主观题（申论/综应）为 NULL 待批改
    cost_ms INTEGER DEFAULT 0,
    archived INTEGER DEFAULT 0,     -- 错题本移除标记（保留历史供统计/进度 AI）
    group_key TEXT DEFAULT '',      -- 错题本/收藏/笔记 来源归档：大模块（科目名 / 'custom' / ''=未分类）
    sub_key TEXT DEFAULT '',        -- 子模块（章节树大模块；自定义题不分子模块）
    created_at TEXT DEFAULT (datetime('now','localtime'))
  );
  CREATE INDEX IF NOT EXISTS idx_records_subject ON practice_records(subject, chapter);
  CREATE INDEX IF NOT EXISTS idx_records_correct ON practice_records(is_correct);
  CREATE INDEX IF NOT EXISTS idx_records_time ON practice_records(created_at);
`);
// 兼容已存在的库：补充 archived 列
try { pdb.exec('ALTER TABLE practice_records ADD COLUMN archived INTEGER DEFAULT 0'); } catch {}
// 兼容已存在的库：补充来源归档列（group_key/sub_key，旧数据靠"一键整理"回填）
try { pdb.exec("ALTER TABLE practice_records ADD COLUMN group_key TEXT DEFAULT ''"); } catch {}
try { pdb.exec("ALTER TABLE practice_records ADD COLUMN sub_key TEXT DEFAULT ''"); } catch {}
// 来源归档索引（旧库补列后才可建，故单独执行）
try { pdb.exec('CREATE INDEX IF NOT EXISTS idx_records_group ON practice_records(group_key, sub_key, archived, is_correct)'); } catch {}
// 兼容已存在的库：custom_batches 补充 subject 列（旧库无此列）
try { pdb.exec('ALTER TABLE custom_batches ADD COLUMN subject TEXT DEFAULT \'自定义\''); } catch {}
try { pdb.exec("ALTER TABLE custom_questions ADD COLUMN sub TEXT DEFAULT ''"); } catch {}
// ---- 自定义题库（2026-08-15）：批次 = 一次导入的文件；题目字段与粉笔 questions 同构 ----
pdb.exec(`
  CREATE TABLE IF NOT EXISTS custom_batches (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    subject TEXT DEFAULT '自定义',
    created_at TEXT DEFAULT (datetime('now','localtime')),
    updated_at TEXT DEFAULT (datetime('now','localtime'))
  );
  CREATE TABLE IF NOT EXISTS custom_questions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    batch_id INTEGER NOT NULL,
    prompt TEXT NOT NULL,
    material TEXT DEFAULT '',
    options TEXT DEFAULT '[]',
    answer TEXT DEFAULT '',
    answer_index INTEGER DEFAULT -1,
    analysis TEXT DEFAULT ''
  );
  CREATE INDEX IF NOT EXISTS idx_cq_batch ON custom_questions(batch_id);
`);
// 兼容已存在的库：自定义题补充 images 列（图片题：题干图/材料图，JSON [{role,dataUrl}]）
try { pdb.exec("ALTER TABLE custom_questions ADD COLUMN images TEXT DEFAULT '[]'"); } catch {}
// 兼容已存在的库：自定义题补充 material_id 列（材料分组：同 material_id 的题共用一份材料，刷题时显示 第 n/m 小问）
try { pdb.exec("ALTER TABLE custom_questions ADD COLUMN material_id TEXT DEFAULT ''"); } catch {}
// 申论答案补充「材料逻辑」列（按材料行文逻辑组织答案用）
pdb.exec("CREATE TABLE IF NOT EXISTS shenlun_answers (question_id INTEGER PRIMARY KEY, score_points TEXT, structure TEXT, keywords TEXT, pitfalls TEXT, outline TEXT, model TEXT, created_at TEXT, logic TEXT)");
try { pdb.exec("ALTER TABLE shenlun_answers ADD COLUMN logic TEXT"); } catch {}
// 兼容已存在的库：做题记录补充 reason 列（错题归因：计算错/看错题/知识点不会/蒙的；'' 表示未标注）
try { pdb.exec("ALTER TABLE practice_records ADD COLUMN reason TEXT DEFAULT ''"); } catch {}
try { pdb.exec("ALTER TABLE practice_records ADD COLUMN confidence TEXT DEFAULT ''"); } catch {}
// 兼容已存在的库：自定义题补充 category 列（知识点大类，如「数量关系」；AI 识文时自动带上，用于接入组卷/模块练习）
try { pdb.exec("ALTER TABLE custom_questions ADD COLUMN category TEXT DEFAULT ''"); } catch {}
// 申论材料缓存表（从真题 PDF OCR 提取）
pdb.exec(`
  CREATE TABLE IF NOT EXISTS materials (
    paper_id INTEGER PRIMARY KEY,
    subject TEXT NOT NULL,
    name TEXT DEFAULT '',
    text TEXT NOT NULL,
    pages INTEGER DEFAULT 0,
    updated_at TEXT DEFAULT (datetime('now','localtime'))
  );
`);
// 材料库（materials.db：PDF 提取的"材料1..N"分块，独立可写库）
const MATERIALS_DB = path.join(__dirname, 'materials.db');
let mdb = null;
try { if (fs.existsSync(MATERIALS_DB)) mdb = new DatabaseSync(MATERIALS_DB, { readOnly: true }); } catch {}
// 收藏表（跨设备同步）
pdb.exec(`
  CREATE TABLE IF NOT EXISTS favorites (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    question_id INTEGER NOT NULL UNIQUE,
    subject TEXT DEFAULT '',
    chapter TEXT DEFAULT '',
    group_key TEXT DEFAULT '',      -- 来源归档：大模块（科目名 / 'custom' / ''=未分类）
    sub_key TEXT DEFAULT '',        -- 子模块（章节树大模块；自定义题不分子模块）
    created_at TEXT DEFAULT (datetime('now','localtime'))
  );
`);
// 兼容已存在的库：收藏补充来源归档列
try { pdb.exec("ALTER TABLE favorites ADD COLUMN group_key TEXT DEFAULT ''"); } catch {}
try { pdb.exec("ALTER TABLE favorites ADD COLUMN sub_key TEXT DEFAULT ''"); } catch {}
// 笔记表（跨设备同步；一题一笔记，重复添加=更新；question_id 用 TEXT 支持 custom- 前缀自定义题）
pdb.exec(`
  CREATE TABLE IF NOT EXISTS notes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    question_id TEXT NOT NULL UNIQUE,
    subject TEXT DEFAULT '',
    chapter TEXT DEFAULT '',
    note TEXT DEFAULT '',
    group_key TEXT DEFAULT '',      -- 来源归档：大模块（科目名 / 'custom' / ''=未分类）
    sub_key TEXT DEFAULT '',        -- 子模块（章节树大模块；自定义题不分子模块）
    created_at TEXT DEFAULT (datetime('now','localtime')),
    updated_at TEXT DEFAULT (datetime('now','localtime'))
  );
`);
// 兼容已存在的库：笔记补充来源归档列
try { pdb.exec("ALTER TABLE notes ADD COLUMN group_key TEXT DEFAULT ''"); } catch {}
try { pdb.exec("ALTER TABLE notes ADD COLUMN sub_key TEXT DEFAULT ''"); } catch {}
// AI 解析缓存表（同一题同一作答只调一次 LLM，之后秒回；跨设备同步）
pdb.exec(`
  CREATE TABLE IF NOT EXISTS ai_explains (
    question_id INTEGER NOT NULL,
    selected TEXT NOT NULL DEFAULT 'none',
    correct TEXT NOT NULL DEFAULT 'none',
    content TEXT NOT NULL,
    image_note TEXT,
    model TEXT DEFAULT '',
    created_at TEXT DEFAULT (datetime('now','localtime')),
    PRIMARY KEY (question_id, selected, correct)
  );
`);

// ---------- 工具 ----------
const json = (res, code, data) => {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
};
const err = (res, code, msg) => json(res, code, { error: msg });

/** 开启 SSE 流式响应（AI 解析 / 考后建议等长耗时接口）：event: delta | done | error */
const startSSE = (res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  let closed = false;
  res.on('close', () => { closed = true; });
  return {
    send(event, data) {
      if (closed || res.writableEnded) return;
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    },
    end() { if (!res.writableEnded) res.end(); },
    get closed() { return closed; },
  };
};

/** 多模态识图调用（OpenAI 兼容 image_url 格式，用于 GLM-4.1V-Thinking-Flash / GLM-4V-Flash 等视觉模型）
 *  含 429 限流自动重试（免费视觉模型常见访问量过大）
 *  mode='ocr' 时提示词为作答文字转写，否则为图形/图表转写 */
async function callVision(apiKey, baseUrl, model, imgs, mode = 'describe') {
  if (!apiKey || !baseUrl) return { error: '未配置 API key/URL' };
  const url = baseUrl.replace(/\/+$/, '') + '/chat/completions';
  const text = mode === 'ocr'
    ? '这是一张考生手写或打印的答题纸图片。请逐字准确转写图片中的全部作答文字（包括标点、数字、段落换行）。要求：1) 手写潦草处根据上下文合理推断；2) 不要修改、润色或添加任何内容；3) 只输出识别出的原文，不要任何解释或标记。'
: mode === 'structure'
	    ? '这是一张考公题目图片（试卷/练习册/资料截图，可能包含一道或多道题，也可能混有笔记、页码、答题App界面元素等非题目内容）。\n\n请仔细观察整张图片，先筛选出真正的题目，再每道题整理为结构化 JSON。\n\n## 一、题型识别\n\n### 1. 图形推理题\n- 题干：引导语如「从所给的四个选项中，选择最合适的一个填入问号处」「左图为给定的多面体」「左边给定的是正方体的外表面展开图」「把下面的六个图形分为两类」等\n- 选项：\n  - 普通图推 → 图片中选项是图形，无法转写文字时写 {"A. A", "B. B", "C. C", "D. D"}\n  - 分类题（题干含「把下面的六个图形分为两类」）→ 选项是编号文字，原样保留如 "A. ①②④，③⑤⑥"\n- prompt 只放引导语原文，不要描述图形内容\n\n### 2. 定义判断题\n- 题干：一段概念定义 + 问题「根据上述定义，下列…」「以下符合…的是」「以下不属于…的是」\n- 选项：4 个完整的事例描述，逐字转写\n\n### 3. 逻辑判断题\n- 题干：一段论述 + 问题\n- 选项：4 个完整推理\n\n### 4. 判断题（对错题）\n- 选项固定为 ["正确", "错误"]\n- answer 为"正确"或"错误"\n\n### 5. 材料题（资料分析/一拖五）\n- 题干前有材料（图表或文字），材料文字摘要放入 material 字段\n- 每道小题独立一条记录，每条的 material 都填同一材料\n\n## 二、输出格式\n{"questions":[{"prompt":"题干","material":"材料（没有则为空字符串）","options":["A. 选项1","B. 选项2"],"answer":"答案字母，单选如 A / 多选如 ABD / 判断如 正确；图片未显示答案则留空","analysis":"解析（没有则为空字符串）","category":"题目分类（言语理解/判断推理/数量关系/资料分析/常识判断/申论/综应；不确定则留空）"}]}\n\n## 三、要求\n1) 忠实图片内容，不编造、不补全缺失信息；一道题一个对象\n2) 图形推理题选项为占位符 "A. A" "B. B" "C. C" "D. D"，不要编造图形文字\n3) 分类题选项完整保留编号文字，如 "A. ①②④，③⑤⑥"\n4) 材料题的图表文字尽量准确转写进 material\n5) answer 只能从图片中明确标注的答案信息提取；图片未显示答案时必须留空字符串，禁止自行计算\n6) 判断图片中题目的类别并填入 category 字段\n7) 过滤噪音：页码、标题、答题按钮、统计行等非题目内容\n8) 只输出一个 JSON，不要任何其他文字、解释、Markdown 代码块或思考过程'
    : '这是一道考公题目的图片（可能包含题干图形序列和 A/B/C/D 选项图形）。请逐一详细转写图片中的全部内容：题干部分描述每个图形的形状/线条/数量/位置/规律；选项部分标注 A/B/C/D 对应关系。不要遗漏任何图形或文字。';
  const content = [
    { type: 'text', text },
    ...imgs.map((i) => ({ type: 'image_url', image_url: { url: `data:${i.mime};base64,${i.b64}` } })),
  ];
  const body = { model, messages: [{ role: 'user', content }], temperature: 0.1, max_tokens: mode === 'structure' ? 8000 : 4000, stream: false };
  // 推理型模型（mimo/deepseek 等）默认思维链极长，会吃光 max_tokens 导致 content 为空；
  // 传 reasoning_effort=low 抑制过度思考（网关不支持时自动回退重试）
  body.reasoning_effort = 'low';
  let lastErr = '';
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 90000);
      const r = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
      clearTimeout(t);
      if (r.status === 429 || r.status >= 500) {
        lastErr = `识图 API ${r.status}（第 ${attempt} 次，稍后重试）`;
        // 429 限流（智谱等免费视觉模型 RPM 极低，重试本身也消耗配额）：等 60 秒、最多重试 2 次；其他 5xx 短等
        if (attempt < 3) await new Promise((res) => setTimeout(res, r.status === 429 ? 60000 : attempt * 4000));
        continue;
      }
      if (!r.ok) {
        const text = (await r.text()).slice(0, 200);
        // 部分模型 max_tokens 上限较低（如 glm-4v-flash 仅 1024）→ 降级后重试
        if (/max_tokens/i.test(text) && body.max_tokens > 1024 && attempt < 3) {
          body.max_tokens = 1024;
          lastErr = `识图 API ${r.status}: max_tokens 超限，降级为 1024 重试`;
          continue;
        }
        // 网关不支持 reasoning_effort 参数 → 去掉后重试一次
        if (body.reasoning_effort && (r.status === 400 || r.status === 422 || /reasoning_effort|Unknown parameter|Unsupported parameter/i.test(text)) && attempt < 3) {
          delete body.reasoning_effort;
          lastErr = `识图 API ${r.status}: 网关不支持 reasoning_effort，去掉后重试`;
          continue;
        }
        return { error: `识图 API ${r.status}: ${text}` };
      }
      const d = await r.json().catch(() => null);
      if (!d) return { error: `识图 API 返回异常：状态 200 但响应体不是有效 JSON（网关异常）` };
      const c = d.choices?.[0]?.message?.content;
      if (c) return { content: c };
      // 推理模型思维链吃光 max_tokens 的典型表现：finish_reason=length 且只有 reasoning_content
      const reason = d.choices?.[0]?.finish_reason;
      const hasReasoning = !!d.choices?.[0]?.message?.reasoning;
      if (reason === 'length' && hasReasoning) {
        return { error: '识图模型输出超长被截断（思维链吃光 max_tokens）。请在 AI 设置页把识图转写员 max_tokens 调大到 8000 以上，或切换非推理型识图模型。' };
      }
      return { error: '识图返回为空' };
    } catch (e) {
      lastErr = `识图请求失败: ${e.message}`;
      if (attempt < 3) await new Promise((res) => setTimeout(res, attempt * 4000));
    }
  }
  return { error: lastErr };
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
};

/** 判分：选项索引 → 是否正确（与前端 judge 逻辑对齐） */
// node:sqlite 无 transaction()，手工事务包装
function withTx(fn) {
  pdb.exec('BEGIN');
  try { const r = fn(); pdb.exec('COMMIT'); return r; }
  catch (e) { try { pdb.exec('ROLLBACK'); } catch {} throw e; }
}

function checkAnswer(q, selected) {
  const opts = JSON.parse(q.options || '[]');
  const sel = (Array.isArray(selected) ? selected : [selected]).map(Number);
  const ans = String(q.answer ?? '').trim();
  // 多选1：JSON 数组（如 "[0,1,3]"；兼容双层 JSON "[[2,3]]"）
  if (ans.startsWith('[')) {
    let parsed = JSON.parse(ans);
    if (Array.isArray(parsed) && parsed.length && Array.isArray(parsed[0])) parsed = parsed[0];
    const correct = parsed.map(Number);
    const ok = correct.length === sel.length && correct.every((v) => sel.includes(v));
    return { ok, correct, selected: sel, correctText: correct.map((i) => opts[i]).filter(Boolean) };
  }
  // 多选2：逗号分隔数字（如 "0,2,3"）
  if (ans && /^[\d,\s]+$/.test(ans) && ans.includes(',')) {
    const correct = ans.split(',').map(Number);
    const ok = correct.length === sel.length && correct.every((v) => sel.includes(v));
    return { ok, correct, selected: sel, correctText: correct.map((i) => opts[i]).filter(Boolean) };
  }
  // 判断/无选项题
  if (!opts.length) {
    if (!ans) return { ok: null, correct: [], selected: sel, correctText: [] }; // 无答案：不判分
    const a = Number(ans);
    return { ok: sel[0] === a, correct: [a], selected: sel, correctText: [sel[0] === a ? '正确' : '错误'] };
  }
  // 单选：answerIndex 优先，其次单数字 answer
  if (q.answerIndex != null && q.answerIndex >= 0) {
    return { ok: sel[0] === q.answerIndex, correct: [q.answerIndex], selected: sel, correctText: opts[q.answerIndex] ? [opts[q.answerIndex]] : [] };
  }
  if (ans && /^\d+$/.test(ans)) {
    const a = Number(ans);
    return { ok: sel[0] === a, correct: [a], selected: sel, correctText: opts[a] ? [opts[a]] : [] };
  }
  return { ok: null, correct: [], selected: sel, correctText: [] }; // 真正无答案：不判分
}

// ---------- 预编译查询 ----------
const qPapersBySubject = db.prepare(
  "SELECT id, category, name, questionCount, difficulty FROM papers WHERE subjectName = ? ORDER BY category, id DESC"
);
const qPapersByCategory = db.prepare(
  "SELECT id, name, questionCount, difficulty FROM papers WHERE subjectName = ? AND category = ? ORDER BY id DESC"
);
const qPaperById = db.prepare(
  "SELECT id, subjectName, category, name, questionCount, difficulty, chapters FROM papers WHERE id = ?"
);
const qQuestionsByPaper = db.prepare(
  "SELECT q.questionId, q.paperId, q.chapter, q.type, q.content, q.contentHtml, q.options, q.answer, q.answerIndex, q.difficulty, q.analysis FROM questions q WHERE q.paperId = ? ORDER BY q.id"
);
const qQuestionById = db.prepare(
  "SELECT questionId, paperId, chapter, type, content, contentHtml, options, answer, answerIndex, difficulty, analysis FROM questions WHERE questionId = ? LIMIT 1"
);
const qChaptersBySubject = db.prepare(
  "SELECT DISTINCT q.chapter FROM questions q JOIN papers p ON p.id = q.paperId WHERE p.subjectName = ? AND q.chapter != '' ORDER BY q.chapter"
);
const qRandomByChapter = db.prepare(
  "SELECT q.questionId, q.paperId, q.chapter, q.type, q.content, q.contentHtml, q.options, q.answer, q.answerIndex, q.difficulty, q.analysis FROM questions q JOIN papers p ON p.id = q.paperId WHERE p.subjectName = ? AND q.chapter = ? ORDER BY RANDOM() LIMIT ?"
);
const qRandomBySubject = db.prepare(
  "SELECT q.questionId, q.paperId, q.chapter, q.type, q.content, q.contentHtml, q.options, q.answer, q.answerIndex, q.difficulty, q.analysis FROM questions q JOIN papers p ON p.id = q.paperId WHERE p.subjectName = ? ORDER BY RANDOM() LIMIT ?"
);
// 真题/模拟题过滤（mock: '0'=真题  '1'=模拟题  undefined=不限）
function mockCond(mock) {
  if (mock === '0') return " AND (p.category NOT LIKE '%模拟%' AND p.category NOT LIKE '%模考%')";
  if (mock === '1') return " AND (p.category LIKE '%模拟%' OR p.category LIKE '%模考%')";
  return '';
}
// ============ 题库精简（2026-08）：只保留近十年试卷（年份取试卷名前缀，如 "2024年..."） ============
// 无年份名称（如 "天津市2"）substr 得非数字 → 自然排除；按分类刷试卷(/api/papers)不受影响
const NOW_YEAR = new Date().getFullYear();
const YEAR_FROM = NOW_YEAR - 9; // 近十年下限（2026 年即 2017）
const YEAR_TO = NOW_YEAR;
// year: 'all'=不限（自定义刷题可选） | '3'/'5'/'10'=近 N 年 | 缺省=近十年（精简口径）
function yearCond(year) {
  if (year === 'all' || year == null || year === '') return '';
  const y = parseInt(year, 10);
  const n = Number.isInteger(y) && y >= 3 ? y : 10;
  return ` AND substr(p.name, 1, 4) BETWEEN '${NOW_YEAR - n + 1}' AND '${NOW_YEAR}'`;
}
// 难度过滤（自定义刷题/组卷共用口径，粉笔 difficulty 1-9）：random/缺省不限难度（含未标注）
function diffCond(difficulty) {
  if (difficulty === 'random' || difficulty == null || difficulty === '') return '';
  const d = XINGCE_DIFFICULTY[difficulty];
  if (!d) return '';
  return ` AND q.difficulty BETWEEN ${d.min} AND ${d.max}`;
}
// 模块两级分组（粉笔风格：大模块 → 子模块）
const MODULE_GROUPS = [
  { name: '言语理解与表达', keys: ['言语', '选词填空', '实词填空', '阅读理解', '段落阅读', '语句表达', '逻辑填空'] },
  { name: '判断推理', keys: ['判断', '图形', '定义判断', '类比', '逻辑', '演绎', '推理'] },
  { name: '数量关系', keys: ['数量关系', '数学运算', '数字推理', '数理能力', '计算'] },
  { name: '资料分析', keys: ['资料', '综合分析'] },
  { name: '常识判断', keys: ['常识', '公共基础', '法律', '科学', '政治理论', '时政'] },
];
function groupChapter(name) {
  for (const g of MODULE_GROUPS) if (g.keys.some((k) => name.includes(k))) return g.name;
  return '其他';
}
// 中模块（粉笔标准知识点大类）关键词映射：chapter → 中模块
const SUB_KEYWORDS = [
  { name: '图形推理', keys: ['图形'] },
  { name: '定义判断', keys: ['定义'] },
  { name: '类比推理', keys: ['类比'] },
  { name: '逻辑判断', keys: ['逻辑', '演绎'] },
  { name: '事件排序', keys: ['事件排序'] },
  { name: '逻辑填空', keys: ['选词', '实词', '成语', '逻辑填空', '词语'] },
  { name: '片段阅读', keys: ['片段', '阅读理解', '段落阅读', '主旨', '意图', '阅读'] },
  { name: '语句表达', keys: ['语句', '表达'] },
  { name: '数学运算', keys: ['数学运算', '运算', '数量关系（数学'] },
  { name: '数字推理', keys: ['数字推理', '数量关系（数字'] },
  { name: '资料分析', keys: ['资料', '综合'] },
  { name: '政治', keys: ['政治', '时政'] },
  { name: '经济', keys: ['经济'] },
  { name: '法律', keys: ['法律', '法规'] },
  { name: '人文历史', keys: ['人文', '历史', '文学', '文化'] },
  { name: '科技常识', keys: ['科技', '科学'] },
  { name: '常识综合', keys: ['常识', '公共基础', '基本常识', '国情', '地理', '生活'] },
  { name: '言语综合', keys: ['言语'] },
  { name: '判断综合', keys: ['判断', '推理'] },
  { name: '数量综合', keys: ['数量', '数理', '计算'] },
];
function mapChapterSub(name) {
  for (const s of SUB_KEYWORDS) if (s.keys.some((k) => name.includes(k))) return s.name;
  return '综合';
}

// ============ 主观题树（ESSAY_TREE）章节映射：事业编章节 → 树节点 ============
// 返回 { group, sub } 或 null（客观题型 → 归"客观题"大模块）
function mapEssayChapterToNode(ch) {
  // 案例分析题
  if (/(案例分析|材料分析|综合题|综合分析|材料题|简答|论述)/.test(ch)) return { group: '案例分析题', sub: '全部' };
  // 实务处理题
  if (/(情景模拟|实务处理|应急|沟通)/.test(ch)) return { group: '实务处理题', sub: '全部' };
  // 公文写作题
  if (/(公文|应用文|写作|改错|评改|文稿)/.test(ch)) return { group: '公文写作题', sub: '全部' };
  return null; // 客观题型（单选/判断/多选等）→ 归"客观题"组
}
/** 客观题题型归类（事业编）：章节名 → 题型组 */
function essayObjectiveGroup(ch) {
  if (/(单项选择|单选题|单选)/.test(ch)) return '单选';
  if (/(多项选择|多选题|多选)/.test(ch)) return '多选';
  if (/(判断)/.test(ch)) return '判断';
  if (/(不定项)/.test(ch)) return '不定项';
  if (/(填空)/.test(ch)) return '填空';
  return '其他';
}

// ============ 错题本/收藏/笔记 来源归类（2026-08-22，与 lib/local-queries.mjs classifySource 同构，双端同步维护） ============
// 归档维度：groupKey=大模块（科目），subKey=子模块（章节树大模块 / 自定义题不分子模块 / ''=未分类）
const SOURCE_GROUPS = [
  { key: '公务员·行测', name: '行测' },
  { key: '事业编·职测', name: '职测' },
  { key: '公务员·申论', name: '申论' },
  { key: '事业编·综应', name: '综应' },
  { key: 'custom', name: '自定义题库' },
  { key: '', name: '未分类' },
];
function sourceGroupName(key) {
  return (SOURCE_GROUPS.find((g) => g.key === key) || SOURCE_GROUPS[SOURCE_GROUPS.length - 1]).name;
}
/** 题目来源分类：custom- 前缀 → 自定义题库；内置题 → 按科目章节目录映射到章节树大模块；查不到 → 未分类 */
function classifySource(questionId) {
  const id = String(questionId || '');
  if (id.startsWith('custom-')) return { groupKey: 'custom', groupName: sourceGroupName('custom'), subKey: '', subName: '', paperId: null };
  if (id.startsWith('aipt-') || id.startsWith('aip-') || id.startsWith('ai-')) return { groupKey: '公务员·行测', groupName: sourceGroupName('公务员·行测'), subKey: '资料分析', subName: '资料分析', paperId: null };
  if (id.startsWith('aid-')) return { groupKey: '公务员·行测', groupName: sourceGroupName('公务员·行测'), subKey: '常识判断', subName: '常识判断', paperId: null };
  const q = qQuestionById.get(id);
  if (!q) return { groupKey: '', groupName: sourceGroupName(''), subKey: '', subName: '', paperId: null };
  const p = qPaperById.get(q.paperId);
  const subject = p ? (p.subjectName || '') : '';
  let sub = '';
  if (subject === '公务员·行测' || subject === '事业编·职测') {
    const node = mapChapterToNode(q.chapter);
    if (node) sub = node.group;
  } else if (subject === '公务员·申论' || subject === '事业编·综应') {
    const node = mapEssayChapterToNode(q.chapter);
    if (node) sub = node.group;
    else if (essayObjectiveGroup(q.chapter) !== '其他') sub = '客观题';
  }
  return { groupKey: subject, groupName: sourceGroupName(subject), subKey: sub, subName: sub, paperId: q.paperId ?? null };
}
/** 分组总览组装：固定 5 大模块（空计数也返回）+ 未分类（仅 >0 时）；rows=[{g,s,c}] */
function buildSourceGroups(rows) {
  const totals = new Map();
  const subs = new Map();
  for (const r of rows) {
    totals.set(r.g, (totals.get(r.g) || 0) + r.c);
    if (!subs.has(r.g)) subs.set(r.g, new Map());
    subs.get(r.g).set(r.s || '', (subs.get(r.g).get(r.s || '') || 0) + r.c);
  }
  const list = SOURCE_GROUPS.filter((g) => g.key !== '').map(({ key, name }) => {
    const sm = subs.get(key) || new Map();
    return {
      key, name, count: totals.get(key) || 0,
      subs: [...sm.entries()].map(([k, c]) => ({ key: k, name: k || '未分类', count: c })).sort((a, b) => b.count - a.count),
    };
  });
  const unclassified = totals.get('') || 0;
  if (unclassified > 0) list.push({ key: '', name: '未分类', count: unclassified, subs: [] });
  return list;
}
/** 随机出题（支持真题/模拟题过滤；chapters 为数组时可多章节混出；year: 'all'|'3'|'5'|'10'，缺省近十年；difficulty: 'easy'|'balanced'|'hard'|'random'）
 *  注意：题库删除后 id 有空洞，单点取样会落空 → 多轮取样 + 顺序补取，凑够 n 道
 *  去重：同一 questionId 可能出现在多套卷（联考卷共享），按 questionId 去重保证按题刷题不重复 */
function randomQuestions(subject, chapters, n, mock, year, difficulty) {
  const cond = mockCond(mock) + yearCond(year === undefined ? '10' : year) + diffCond(difficulty);
  const chList = Array.isArray(chapters) ? chapters.filter(Boolean) : (chapters ? [chapters] : []);
  const chCond = chList.length ? `AND q.chapter IN (${chList.map(() => '?').join(',')}) ` : '';
  const where = `p.subjectName = ? ${chCond}${cond}`;
  const params = [...(chList.length ? [subject, ...chList] : [subject])];
  const maxId = db.prepare('SELECT COALESCE(MAX(id), 0) m FROM questions').get().m;
  const seenQid = new Set();
  const picks = []; // 已入选的 q.id（questionId 唯一）
  const tryAdd = (rows) => {
    for (const r of rows) {
      if (!seenQid.has(r.questionId)) { seenQid.add(r.questionId); picks.push(r.id); }
    }
  };
  for (let attempt = 0; attempt < 20 && picks.length < n; attempt++) {
    const start = Math.floor(Math.random() * Math.max(maxId, 1));
    const need = Math.max(n - picks.length, 1) * 8;
    const cand = db.prepare(
      `SELECT q.id, q.questionId FROM questions q JOIN papers p ON p.id = q.paperId WHERE ${where} AND q.id >= ? ORDER BY q.id LIMIT ?`
    ).all(...params, start, need);
    if (!cand.length && attempt === 0) {
      // 兜底：直接顺序取（表可能极小或全被过滤）
      const all = db.prepare(
        `SELECT q.id, q.questionId FROM questions q JOIN papers p ON p.id = q.paperId WHERE ${where} LIMIT ?`
      ).all(...params, n * 4);
      tryAdd(all);
      break;
    }
    tryAdd(cand);
  }
  if (picks.length < n) {
    // 兜底 2：窗口抽样仍不足（职测等 id 聚集/低密度科目）→ 全量随机一次
    const all = db.prepare(
      `SELECT q.id, q.questionId FROM questions q JOIN papers p ON p.id = q.paperId WHERE ${where} ORDER BY RANDOM() LIMIT ?`
    ).all(...params, n * 4);
    tryAdd(all);
  }
  if (!picks.length) return [];
  // 打乱顺序取 n
  for (let i = picks.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [picks[i], picks[j]] = [picks[j], picks[i]];
  }
  const sel = picks.slice(0, n);
  const qs = db.prepare(
    `SELECT q.questionId, q.paperId, q.chapter, q.type, q.content, q.contentHtml, q.options, q.answer, q.answerIndex, q.difficulty, q.analysis
     FROM questions q WHERE q.id IN (${sel.map(() => '?').join(',')})`
  ).all(...sel);
  // 保持随机顺序
  return qs.sort(() => Math.random() - 0.5);
}

const SUBJECTS = ['公务员·行测', '公务员·申论', '事业编'];

/** 组装题目响应（去掉多余字段） */
function toQuestion(q) {
  return {
    id: q.questionId,
    paperId: q.paperId ?? null,
    chapter: q.chapter,
    type: q.type,
    content: q.content,
    contentHtml: q.contentHtml,
    options: JSON.parse(q.options || '[]'),
    answer: q.answer,
    answerIndex: q.answerIndex,
    difficulty: q.difficulty,
    analysis: q.analysis ?? null,
  };
}

// ---------- 路由 ----------
// 题组增强：把题目按材料（material_id）归组，返回组信息 + 材料内容
function enrichGroups(rows, subject, diffFilter) {
  const qids = rows.map((r) => r.id ?? r.questionId);
  let dropped = null; // 难度过滤时被整组剔除的题
  let maps = [];
  if (qids.length) {
    maps = pdb.prepare(`SELECT question_id, material_id FROM q_material_map WHERE subject = ? AND question_id IN (${qids.map(() => '?').join(',')})`).all(subject, ...qids);
  }
  const gidOf = new Map(maps.filter((m) => m.material_id != null).map((m) => [m.question_id, m.material_id]));
  const gids = [...new Set(gidOf.values())];
  // 组内全部题（同 material_id）；difficulty 过滤（自定义刷题）时整组必须全部满足，否则整组剔除
  const groupMembers = new Map(); // material_id -> [question_id...]
  if (gids.length) {
    const mem = pdb.prepare(`SELECT question_id, material_id FROM q_material_map WHERE subject = ? AND material_id IN (${gids.map(() => '?').join(',')})`).all(subject, ...gids);
    for (const m of mem) {
      if (!groupMembers.has(m.material_id)) groupMembers.set(m.material_id, []);
      groupMembers.get(m.material_id).push(m.question_id);
    }
    if (diffFilter) {
      const allIds = [...new Set([...qids, ...[...groupMembers.values()].flat()])];
      const diffs = new Map(db.prepare(`SELECT questionId, difficulty FROM questions WHERE questionId IN (${allIds.map(() => '?').join(',')})`).all(...allIds).map((q) => [q.questionId, q.difficulty]));
      const bad = new Set(); // 不满足难度的题
      for (const [gid, members] of groupMembers) {
        const ok = members.every((mid) => {
          const d = diffs.get(mid);
          return d != null && d >= diffFilter.min && d <= diffFilter.max;
        });
      if (!ok) { bad.add(gid); for (const mid of members) bad.add(mid); }
      }
      dropped = bad;
      for (const mid of bad) gidOf.delete(mid);
      for (const gid of bad) if (groupMembers.has(gid)) groupMembers.delete(gid);
    }
  }
  // gidOf 覆盖组内全部题（含补充题）
  for (const [gid, members] of groupMembers) {
    for (const mid of members) gidOf.set(mid, gid);
  }
  const materials = new Map(); // material_id -> content
  if (gids.length) {
    const ms = pdb.prepare(`SELECT material_id, content FROM q_materials WHERE subject = ? AND material_id IN (${gids.map(() => '?').join(',')})`).all(subject, ...gids);
    for (const m of ms) materials.set(m.material_id, m.content);
  }
  // 汇总所有需要详情的题（原 rows + 组内补充题）
  const allIds = [...new Set([...qids, ...[...groupMembers.values()].flat()])];
  let qs = [];
  if (allIds.length) {
    qs = db.prepare(`SELECT q.questionId, q.paperId, q.chapter, q.type, q.content, q.contentHtml, q.options, q.answer, q.answerIndex, q.difficulty, q.analysis FROM questions q WHERE q.questionId IN (${allIds.map(() => '?').join(',')}) GROUP BY q.questionId`).all(...allIds);
  }
  // 卷内顺序：按 paperId + id（导入顺序）
  const orderOf = new Map(qs.map((q) => [q.questionId, q.id]));
  const byId = new Map(qs.map((q) => [q.questionId, q]));
  const out = [];
  for (const q of qs) {
    if (dropped?.has(q.questionId)) continue; // 难度过滤：整组剔除的题不输出
    const gid = gidOf.get(q.questionId);
    const o = byId.get(q.questionId);
    let gi = 0, gt = 1, mat = null;
    if (gid != null) {
      const members = (groupMembers.get(gid) || []).sort((a, b) => (orderOf.get(a) || 0) - (orderOf.get(b) || 0));
      gi = members.indexOf(q.questionId);
      gt = members.length;
      mat = materials.get(gid) || null;
    }
    out.push({ ...toQuestion(q), groupId: gid ?? null, groupIndex: gi, groupTotal: gt, material: mat });
  }
  // 按原顺序 + 组聚合排序：同组相邻
  const pos = new Map(qids.map((id, i) => [id, i]));
  // 排序规则：同一组内按卷序；组与组/组与单题之间按各自首题（或自身）在原列表位置——
  // 保证材料组连续，但不再把组题无条件前置（组卷时模块内子题型顺序由 subIdx 控制）
  const firstPosOf = (gid) => Math.min(...qs.filter((q) => gidOf.get(q.questionId) === gid).map((q) => pos.get(q.questionId) ?? 99));
  out.sort((a, b) => {
    const ga = a.groupId, gb = b.groupId;
    if (ga != null && gb != null && ga === gb) return a.groupIndex - b.groupIndex;
    if (ga != null && gb != null) return firstPosOf(ga) - firstPosOf(gb);
    if (ga != null) return firstPosOf(ga) - (pos.get(b.id) ?? 99);
    if (gb != null) return (pos.get(a.id) ?? 99) - firstPosOf(gb);
    return (pos.get(a.id) ?? 99) - (pos.get(b.id) ?? 99);
  });
  return out;
}

// ============ 随机练习题量规则（2026-08 用户要求）============
// 行测/职测随机练习固定 15 题；言语理解与表达/判断推理/资料分析（材料组题）放宽到 15-20 封顶；
// 申论/综应（主观题难）固定 2 题。max 用于材料组扩充后的封顶裁剪。
const MATERIAL_GROUPS = ['言语理解与表达', '判断推理', '资料分析'];
function practiceMax(subject, group, chList) {
  if (subject === '公务员·申论' || subject === '事业编·综应') return 2;
  const names = [group, ...(chList || [])].filter(Boolean);
  for (const name of names) {
    const node = mapChapterToNode(name); // 章节/节点名 → 模块（group）
    const label = node ? node.group : name;
    if (MATERIAL_GROUPS.includes(label)) return 20;
  }
  return 15;
}
/** 材料组扩充后的封顶裁剪：优先移除尾部非组题（保持材料组完整），仍超则整组移除；
 *  裁剪后不足 max（如申论/综应 n=2 抽中同一大材料组、全科目抽中多组）→ 按原顺序补足到 max，
 *  保证"固定 N 题"规则兑现（组完整性让步于题量） */
function trimToMax(rows, max) {
  if (!rows || rows.length <= max) return rows;
  const out = rows.slice();
  for (let i = out.length - 1; i >= 0 && out.length > max; i--) {
    if (out[i].groupId == null) out.splice(i, 1);
  }
  if (out.length > max) {
    const gids = [...new Set(out.map((r) => r.groupId).filter((g) => g != null))].reverse();
    for (const gid of gids) {
      if (out.length <= max) break;
      for (let i = out.length - 1; i >= 0; i--) {
        if (out[i].groupId === gid) out.splice(i, 1);
      }
    }
  }
  if (out.length < max) {
    for (const r of rows) {
      if (out.length >= Math.min(max, rows.length)) break;
      if (!out.includes(r)) out.push(r);
    }
  }
  return out.slice(0, max);
}

// 行测考情基准（2025/2026 国考）：市地级/执法 130 题、副省 135 题，120 分钟，满分 100；
// 官方模块序：政治理论→常识判断→言语理解与表达→数量关系→判断推理→资料分析（副省数量 15 题）。
// score 为机构通行单题分值估算（官方不公布单题分值）；subs 为子知识点配额（对应粉笔分类索引）。
const XINGCE_TEMPLATE = [
  { name: '政治理论', count: 20, score: 0.5, tint: 'tint-red', subs: [['新思想', 10], ['时事政治', 6], ['马克思主义', 2], ['毛中特', 2]] },
  { name: '常识判断', count: 15, score: 0.5, tint: 'tint-amber', subs: [['人文常识', 6], ['法律常识', 3], ['科技常识', 3], ['地理国情', 2], ['经济常识', 1]] },
  { name: '言语理解与表达', count: 30, score: 0.8, tint: 'tint-blue', subs: [['片段阅读', 12], ['逻辑填空', 10], ['语句表达', 8]] },
  { name: '数量关系', count: 10, score: 0.8, tint: 'tint-orange', subs: [['数学运算', 10]] },
  { name: '判断推理', count: 35, score: 0.8, tint: 'tint-violet', subs: [['图形推理', 9], ['定义判断', 9], ['类比推理', 9], ['逻辑判断', 8]] },
  { name: '资料分析', count: 20, score: 1.0, tint: 'tint-green', subs: [['综合', 7], ['增长', 6], ['比重', 3], ['平均数', 3], ['倍数', 1]] },
];
const XINGCE_TOTAL = 130;      // 模板基准题量（市地级）
const XINGCE_MINUTES = 120;    // 官方考试时长（分钟）

/**
 * 超量裁剪：资料分析等材料题为整组抽取（每组固定 5 题），当配额非 5 的倍数（weak 加权 / 模块白名单 / 子题配额取整后）
 * 实际题数会超过目标 count 1~4 题。策略：优先裁非材料组单题（保持材料组完整与模块序），单题不足时再裁各组组尾题。
 * 返回裁剪后的数组；同时回写 sourceCounts（按 q.paperId 归源，键不存在则跳过）。
 */
function trimToCount(list, count, sourceCounts) {
  if (list.length <= count) return list;
  let over = list.length - count;
  const srcIdOf = (q) => {
    try { return sourceIdOfCategory(paperCategoryOf(q.paperId)); } catch { return null; }
  };
  // 第一轮：非材料组单题，从尾部裁
  for (let i = list.length - 1; i >= 0 && over > 0; i--) {
    if (list[i].groupId != null) continue;
    const sid = srcIdOf(list[i]);
    if (sourceCounts && sid != null && sourceCounts[sid] != null) sourceCounts[sid] = Math.max(0, sourceCounts[sid] - 1);
    list.splice(i, 1);
    over--;
  }
  // 第二轮：材料组组尾题（每组裁最后 1 题，保持组首题与组内顺序）
  for (let i = list.length - 1; i >= 0 && over > 0; i--) {
    if (list[i].groupId == null) continue;
    if (i > 0 && list[i - 1].groupId === list[i].groupId) continue; // 非组尾
    const sid = srcIdOf(list[i]);
    if (sourceCounts && sid != null && sourceCounts[sid] != null) sourceCounts[sid] = Math.max(0, sourceCounts[sid] - 1);
    list.splice(i, 1);
    over--;
  }
  return list;
}
const XINGCE_DIFFICULTY = {    // 难度档位（粉笔 difficulty 1-9）
  easy: { min: 1, max: 3 },
  balanced: { min: 3, max: 6 },
  hard: { min: 5, max: 9 },    // 原 6-9：偏难题少（行测仅 6302 题）易"题库资源有限"→ 下调到 5-9（53383 题）
  random: { min: 1, max: 9 },  // 随机：不限难度（含未标注难度）
};
// 四个题库源（按卷型来源划分，保证题目来源多样；category 取值来自 tiku.papers）
const PAPER_SOURCES = [
  { id: 'tikuA', label: '国考', cond: "p.category LIKE '%国考%'" },
  { id: 'tikuB', label: '联考省考', cond: "p.category IN ('黑龙江','吉林','湖北','新疆','江西','河南','天津','重庆','福建','安徽','云南','河北','山西','广西','青海','陕西','贵州','湖南','辽宁','甘肃','海南','内蒙古','宁夏','西藏','四川')" },
  { id: 'tikuC', label: '独立命题', cond: "p.category IN ('江苏','浙江','广东','山东','北京','上海','深圳市考','广州市考')" },
  { id: 'tikuD', label: '选调/其他', cond: "p.category IN ('选调','政法干警')" },
];
const XINGCE_GROUP_SIZE = 5;   // 资料分析标准材料组题数
// 卷型分类 → 源 id（与 PAPER_SOURCES.cond 对应；JS 侧用于组内题归属）
const LIAOKAO_SET = new Set(['黑龙江', '吉林', '湖北', '新疆', '江西', '河南', '天津', '重庆', '福建', '安徽', '云南', '河北', '山西', '广西', '青海', '陕西', '贵州', '湖南', '辽宁', '甘肃', '海南', '内蒙古', '宁夏', '西藏', '四川']);
const DULI_SET = new Set(['江苏', '浙江', '广东', '山东', '北京', '上海', '深圳市考', '广州市考']);
function sourceIdOfCategory(cat) {
  if (!cat) return null;
  if (String(cat).includes('国考')) return 'tikuA';
  if (LIAOKAO_SET.has(cat)) return 'tikuB';
  if (DULI_SET.has(cat)) return 'tikuC';
  if (cat === '选调' || cat === '政法干警') return 'tikuD'; // 与 srcMatch tikuD 精确匹配对齐
  return null;
}
function paperCategoryOf(qid) {
  // 由 getPaperPool().paperCat（全量内存索引）取代逐题 SQL 缓存；查不到时回退单查（理论仅未入库残留）
  const c = getPaperPool().paperCat.get(qid);
  if (c !== undefined) return c;
  const row = db.prepare('SELECT p.category FROM questions q JOIN papers p ON p.id = q.paperId WHERE q.questionId = ?').get(qid);
  return row?.category ?? null;
}

/** 按权重比例分配整数配额（largest remainder，保证总和 === total；weights 全 0 时全 0） */
function allocateQuota(weights, total) {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum <= 0 || total <= 0) return weights.map(() => 0);
  const floors = weights.map((w) => Math.floor((w * total) / sum));
  const rest = weights.map((w, i) => [i, (w * total) / sum - floors[i]]);
  rest.sort((a, b) => b[1] - a[1]);
  let remain = total - floors.reduce((a, b) => a + b, 0);
  for (const [i] of rest) {
    if (remain <= 0) break;
    floors[i] += 1;
    remain -= 1;
  }
  return floors;
}

// ============ 智能组卷内存抽题池 ============
// 只读题库（question_categories / q_material_map / questions / papers）静态索引一次性载入内存。
// 抽题、组题全部改为内存过滤 + Fisher-Yates 洗牌，不再执行 ORDER BY RANDOM()：
// 该写法在 SQLite 中强制全量物化 + 全表排序（且 NOT EXISTS 相关子查询逐行扫描），实测单次 ~560ms，
// 默认行测组卷约 44 次调用 → 总耗时 4-8 秒。题库运行时不变，载入一次后长期有效（与 chapterCache 同哲学）。
let paperPool = null;
function getPaperPool() {
  if (paperPool) return paperPool;
  const t0 = performance.now();
  const byKey = new Map();       // `${subject}|${category}|${sub}` → 行（含 diff/type/pcat/psub/chapter）
  const groups = new Map();      // material_id → { subject, members[] }（members 按卷序 q.id 升序）
  const materialSetBySubject = new Map(); // subject → Set<question_id>（材料组题，抽单题时排除）
  const paperCat = new Map();    // question_id → papers.category
  for (const r of pdb.prepare(`
    SELECT qc.subject subj, qc.category cat, qc.sub sub, qc.question_id qid,
           q.difficulty diff, q.type type, p.category pcat, p.subjectName psub, q.chapter chapter
    FROM question_categories qc
    JOIN tiku.questions q ON q.questionId = qc.question_id
    JOIN tiku.papers p ON p.id = q.paperId AND substr(p.name, 1, 4) BETWEEN '${YEAR_FROM}' AND '${YEAR_TO}'
  `).all()) {
    const key = `${r.subj}|${r.cat}|${r.sub}`;
    let arr = byKey.get(key);
    if (!arr) { arr = []; byKey.set(key, arr); }
    arr.push(r);
  }
  for (const r of pdb.prepare(`
    SELECT mm.subject msub, mm.material_id gid, mm.question_id qid,
           q.difficulty diff, q.type type, p.category pcat, p.subjectName psub, q.chapter chapter, q.id seq
    FROM q_material_map mm
    JOIN tiku.questions q ON q.questionId = mm.question_id
    JOIN tiku.papers p ON p.id = q.paperId AND substr(p.name, 1, 4) BETWEEN '${YEAR_FROM}' AND '${YEAR_TO}'
    WHERE mm.material_id IS NOT NULL
    ORDER BY q.id
  `).all()) {
    let g = groups.get(r.gid);
    if (!g) { g = { subject: r.msub, members: [] }; groups.set(r.gid, g); }
    g.members.push(r);
    let s = materialSetBySubject.get(r.msub);
    if (!s) { s = new Set(); materialSetBySubject.set(r.msub, s); }
    s.add(r.qid);
  }
  for (const r of db.prepare(`
    SELECT q.questionId qid, p.category pcat FROM questions q JOIN papers p ON p.id = q.paperId
  `).all()) paperCat.set(r.qid, r.pcat);
  paperPool = { byKey, groups, materialSetBySubject, paperCat };
  console.log(`[组卷池] 内存抽题池就绪: ${byKey.size} 分类 / ${groups.size} 材料组 / ${paperCat.size} 题卷源（${(performance.now() - t0).toFixed(0)}ms）`);
  return paperPool;
}
// 启动后异步预热，避免首个组卷请求等待载入
setImmediate(() => { try { getPaperPool(); } catch (e) { console.error('[组卷池] 预热失败:', e.message); } });

/** 题库源匹配（等价于 PAPER_SOURCES / ZHI_CE_SOURCES 的 cond SQL 语义；无 id 的兜底调用恒全匹配） */
function srcMatch(pcat, srcId) {
  switch (srcId) {
    case 'tikuA': return String(pcat).includes('国考');
    case 'tikuB': return LIAOKAO_SET.has(pcat);
    case 'tikuC': return DULI_SET.has(pcat);
    case 'tikuD': return pcat === '选调' || pcat === '政法干警'; // 与原 cond IN ('选调','政法干警') 精确匹配
    case 'zcA': return pcat === '联考A类';
    case 'zcB': return pcat === '联考B类';
    case 'zcC': return pcat === '联考C类';
    case 'sd': return pcat === '山东';
    default: return true; // 'any' / 无 id（cond='1=1'）
  }
}

/** 已做题 question_id 集合（动态数据：每次组卷实时查 practice_records，绝不缓存） */
function practiceDoneQids() {
  return new Set(pdb.prepare('SELECT question_id FROM practice_records').all().map((r) => r.question_id));
}

/** 单题抽题：分类索引 × 源 × 难度 × 题型（避开材料组题；weak 时未做题优先）
 *  内存版：题库静态索引已在 getPaperPool 载入，过滤 + Fisher-Yates 洗牌，O(候选数) 无 SQL */
function pickSingle(subject, category, sub, src, difficulty, types, quota, weak, skipDup) {
  if (quota <= 0) return [];
  const pool = getPaperPool();
  const rows = pool.byKey.get(`${subject}|${category}|${sub}`);
  if (!rows || !rows.length) return [];
  const diffMin = difficulty.min, diffMax = difficulty.max;
  const typeSet = types && types.length ? new Set(types) : null;
  const srcId = src?.id;
  const materialSet = pool.materialSetBySubject.get(subject);
  const cand = [];
  const diffAll = diffMin === 1 && diffMax === 9; // 随机档：未标注难度也纳入
  for (const r of rows) {
    if (r.diff == null) { if (!diffAll) continue; }
    else if (r.diff < diffMin || r.diff > diffMax) continue;
    if (r.psub !== subject) continue;
    if (typeSet && !typeSet.has(r.type)) continue;
    if (!srcMatch(r.pcat, srcId)) continue;
    if (materialSet && materialSet.has(r.qid)) continue;
    cand.push(r.qid);
  }
  // Fisher-Yates 洗牌（等价 ORDER BY RANDOM()，无 SQL 物化开销）
  for (let i = cand.length - 1; i > 0; i--) {
    const j = (Math.random() * (i + 1)) | 0;
    [cand[i], cand[j]] = [cand[j], cand[i]];
  }
  const out = [];
  const take = (list) => {
    for (const qid of list) {
      if (out.length >= quota) break;
      if (!skipDup.has(qid)) { skipDup.add(qid); out.push(qid); }
    }
  };
  if (weak) {
    // 未做优先；不足回退到全量（已做题也纳入）——等价原 SQL 的 weak 回退
    const done = practiceDoneQids();
    take(cand.filter((qid) => !done.has(qid)));
    if (out.length < quota) take(cand);
  } else {
    take(cand);
  }
  return out;
}

/** 材料组抽题（资料分析：整组入卷；逻辑判断一拖五：单组 + 单题补齐）
 *  chapterLike 可为字符串或数组（职测 B/C 类资料组在"数量分析"章节下，需多章节匹配） */
function pickGroups(subject, src, difficulty, types, needGroups, skipDup, chapterLike, minSize, maxSize) {
  if (needGroups <= 0) return [];
  const likes = (Array.isArray(chapterLike) ? chapterLike : [chapterLike]).map((l) => l.slice(1, -1)); // '%资料%' → '资料'
  const pool = getPaperPool();
  const diffMin = difficulty.min, diffMax = difficulty.max;
  const typeSet = types && types.length ? new Set(types) : null;
  const srcId = src?.id;
  const cand = [];
  for (const [gid, g] of pool.groups) {
    if (g.subject !== subject) continue;
    let n = 0;
    for (const r of g.members) {
      if (r.diff == null || r.diff < diffMin || r.diff > diffMax) continue;
      if (r.psub !== subject) continue;
      if (typeSet && !typeSet.has(r.type)) continue;
      if (!srcMatch(r.pcat, srcId)) continue;
      if (!likes.some((l) => r.chapter && r.chapter.includes(l))) continue;
      n++;
    }
    if (n >= minSize && n <= maxSize) cand.push(gid);
  }
  for (let i = cand.length - 1; i > 0; i--) {
    const j = (Math.random() * (i + 1)) | 0;
    [cand[i], cand[j]] = [cand[j], cand[i]];
  }
  const out = [];
  for (const gid of cand) {
    if (out.length >= needGroups) break;
    if (!skipDup.has(gid)) { skipDup.add(gid); out.push(gid); }
  }
  return out;
}

/** 取一组材料题的全部 question_id（组内按卷序） */
function groupQuestionIds(subject, gid) {
  const g = getPaperPool().groups.get(gid);
  if (!g || g.subject !== subject) return [];
  return g.members.map((r) => r.qid);
}

/** 生成智能组卷（行测）：官方模块配额 × 四源并发 → 聚合去重 → 材料整组 → 官方模块序连排 */
async function buildXingcePaper(opts) {
  const subject = '公务员·行测';
  const count = Math.max(1, Math.min(130, Number(opts.count) || 20));
  const difficulty = (typeof opts.difficulty === 'string' && XINGCE_DIFFICULTY[opts.difficulty])
    ? XINGCE_DIFFICULTY[opts.difficulty]
    : { min: Number(opts.difficulty?.min) || 3, max: Number(opts.difficulty?.max) || 6 };
  const types = Array.isArray(opts.types) && opts.types.length ? opts.types.map(Number).filter((t) => t > 0) : [1];
  const weakSet = new Set(Array.isArray(opts.weak) ? opts.weak : []);
  // 模块白名单（无效名忽略；空 = 全模块）
  let modules = XINGCE_TEMPLATE.map((m) => ({ ...m }));
  if (Array.isArray(opts.chapters) && opts.chapters.length) {
    const want = new Set(opts.chapters);
    modules = modules.filter((m) => want.has(m.name));
  }
  // 模块配额（largest remainder）；weak 模块 +30%
  let quota = allocateQuota(modules.map((m) => m.count), count);
  if (weakSet.size) {
    const boosted = modules.map((m, i) => (weakSet.has(m.name) ? Math.round(quota[i] * 1.3) : quota[i]));
    let total = boosted.reduce((a, b) => a + b, 0);
    let guard = 0;
    while (total !== count && guard++ < 1000) {
      if (total > count) {
        // 从最大的非 weak 模块扣 1
        let best = -1, bestV = 0;
        boosted.forEach((v, i) => { if (!weakSet.has(modules[i].name) && v > bestV) { bestV = v; best = i; } });
        if (best < 0) best = boosted.indexOf(Math.max(...boosted));
        boosted[best] = Math.max(0, boosted[best] - 1);
        total -= 1;
      } else {
        let best = -1, bestV = 0;
        boosted.forEach((v, i) => { if (weakSet.has(modules[i].name) && v > bestV) { bestV = v; best = i; } });
        if (best < 0) best = boosted.indexOf(Math.max(...boosted));
        boosted[best] += 1;
        total += 1;
      }
    }
    quota = boosted;
  }
  modules = modules.map((m, i) => ({ ...m, quota: quota[i] })).filter((m) => m.quota > 0);
  // 源启用与权重（perSource: {id:false} 禁用；{id:{weight:n}} 调权）
  const activeSources = PAPER_SOURCES.filter((s) => {
    const ps = opts.perSource?.[s.id];
    return ps !== false && ps !== null;
  });
  if (!activeSources.length) activeSources.push(...PAPER_SOURCES); // 源全被禁用时视为全启用（与无 perSource 默认一致）
  const sourceWeights = activeSources.map((s) => {
    const w = Number(opts.perSource?.[s.id]?.weight);
    return Number.isFinite(w) && w > 0 ? w : 1;
  });
  const sourcePicks = new Map(activeSources.map((s) => [s.id, []]));
  const skipQ = new Set(); // 全局去重（跨源）
  const skipG = new Set(); // 组去重（跨源）
  const notices = [];
  // 四路并发：每模块 × 每源独立抽题
  for (const m of modules) {
    // 源级配额：按权重精确均摊（largest remainder，总和 = 模块配额）
    const srcQuotas = allocateQuota(sourceWeights, m.quota);
    if (m.name === '资料分析') {
      // 资料分析：整组抽取（标准 5 题一组，容错 3-6）；组数 = ceil(配额/5)，不限源整体抽组
      //（按源拆分会让小源候选不足而整模块落空），组内题按其所属卷型归属源
      const G = Math.ceil(m.quota / XINGCE_GROUP_SIZE);
      const gids = pickGroups(subject, { id: 'any', label: '全部', cond: '1=1' }, difficulty, types, G, skipG, '%资料%', 3, 6);
      for (const gid of gids) {
        for (const qid of groupQuestionIds(subject, gid)) {
          if (skipQ.has(qid)) continue;
          skipQ.add(qid);
          const srcId = sourceIdOfCategory(paperCategoryOf(qid));
          const srcPicks = sourcePicks.get(srcId) ?? sourcePicks.get(activeSources[0].id); // srcId 不在 activeSources 时归入首源（跨源兜底）
          srcPicks.push({ questionId: qid, groupId: gid, module: m.name, subIdx: 0 });
        }
      }
      continue;
    }
    const srcTasks = activeSources.map(async (src, si) => {
      const srcQuota = srcQuotas[si];
      if (srcQuota <= 0) return;
      const picks = [];
      // 普通模块：子知识点配额分配
      const subWeights = m.subs.map(([, w]) => w);
      const subQuota = allocateQuota(subWeights, srcQuota);
      m.subs.forEach(([subName], si2) => {
        const q = subQuota[si2];
        if (q <= 0) return;
        // 判断推理·逻辑判断（市地一拖五）：配额 ≥5 时含 1 组材料题 + 单题补齐
        if (m.name === '判断推理' && subName === '逻辑判断' && q >= XINGCE_GROUP_SIZE) {
          const gids = pickGroups(subject, src, difficulty, types, 1, skipG, '%逻辑%', 4, 6);
          if (gids.length) {
            const gid = gids[0];
            const members = groupQuestionIds(subject, gid);
            for (const qid of members) {
              if (!skipQ.has(qid)) { skipQ.add(qid); picks.push({ questionId: qid, groupId: gid, subIdx: si2 }); }
            }
            const rest = q - members.length;
            if (rest > 0) {
              for (const qid of pickSingle(subject, m.name, subName, src, difficulty, types, rest, weakSet.has(m.name), skipQ)) picks.push({ questionId: qid, groupId: null, subIdx: si2 });
            }
            return;
          }
        }
        for (const qid of pickSingle(subject, m.name, subName, src, difficulty, types, q, weakSet.has(m.name), skipQ)) picks.push({ questionId: qid, groupId: null, subIdx: si2 });
      });
      if (picks.length) sourcePicks.get(src.id).push(...picks.map((p) => ({ ...p, module: m.name })));
    });
    await Promise.all(srcTasks);
    // 模块级补齐：该模块配额未满（题源不足），跨源补抽单题
    const have = [...sourcePicks.values()].flat().filter((p) => p.module === m.name).length;
    if (have < m.quota && m.name !== '资料分析') {
      const need = m.quota - have;
      const subWeights = m.subs.map(([, w]) => w);
      const subQuota = allocateQuota(subWeights, need);
      m.subs.forEach(([subName], si2) => {
        if (subQuota[si2] <= 0) return;
        for (const qid of pickSingle(subject, m.name, subName, { cond: '1=1' }, { min: 1, max: 9 }, types, subQuota[si2], false, skipQ)) {
          sourcePicks.get(activeSources[0].id).push({ questionId: qid, groupId: null, module: m.name, subIdx: si2, fallback: true });
        }
      });
    }
  }
  // 统计与失败源（fallback 补齐题归属首个启用源）
  const sourceCounts = {};
  for (const s of activeSources) sourceCounts[s.id] = sourcePicks.get(s.id).length;
  const failedSources = activeSources.filter((s) => sourceCounts[s.id] === 0).map((s) => s.id);
  for (const s of activeSources) if (sourceCounts[s.id] === 0) notices.push(`「${s.label}」无可用题目`);
  // 组卷顺序：官方模块序连排；模块内按子题型（模板 subs 顺序）稳定排序，同题型内随机；逐模块 enrichGroups 保证材料组内相邻
  const ordered = [];
  for (const m of modules) {
    const picks = [...sourcePicks.values()].flat().filter((p) => p.module === m.name);
    picks.sort((a, b) => (a.subIdx ?? 0) - (b.subIdx ?? 0)); // 稳定排序：同 subIdx 保持抽题随机序
    const rows = picks.map((p) => ({ questionId: p.questionId, groupId: p.groupId }));
    const enriched = enrichGroups(rows, subject);
    for (const q of enriched) q.module = m.name; // 规范模块名（粉笔原始 chapter 名不统一）
    ordered.push(...enriched);
  }
  const enriched = ordered;
  const total = enriched.length;
  if (total !== count && Math.abs(total - count) <= 6) trimToCount(enriched, count, sourceCounts); // 资料组超量裁剪，保组完整
  const total2 = enriched.length;
  if (Math.abs(total2 - count) > 6) notices.push(`题库资源有限，实际组卷 ${total2} 题（资料分析为整组材料）`);
  return {
    ok: true,
    paperId: `paper_gen_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    title: `智能组卷 · ${subject} ${total2}题`,
    subject,
    total: total2,
    durationMinutes: Math.max(5, Math.round((total2 * XINGCE_MINUTES) / XINGCE_TOTAL)),
    difficulty,
    sourceCounts,
    failedSources,
    questions: enriched,
    notice: notices.length ? notices.join('；') : undefined,
  };
}

// ============ 职测组卷引擎（事业编·职测）============
// 职测考情（2025 版考试大纲，联考 A/B/C 类与山东通用）：90 分钟 / 满分 150（2026 年起改 100）。
// 模块构成 = 官方通行口径 ∩ 题库实测均值（A/B/C 各 100 题、山东 90 题）；subs 权重 = 官方子模块配额比。
const ZHI_CE_COMMON_SUBS = {
  常识判断: [['常识判断', '人文常识', 8], ['常识判断', '科技常识', 4], ['常识判断', '法律常识', 3], ['常识判断', '地理国情', 3], ['常识判断', '经济常识', 2]],
  言语理解与表达: [['言语理解与表达', '逻辑填空', 8], ['言语理解与表达', '片段阅读', 8], ['言语理解与表达', '语句表达', 4]],
  判断推理: [['判断推理', '图形推理', 7], ['判断推理', '定义判断', 9], ['判断推理', '类比推理', 9], ['判断推理', '逻辑判断', 10]],
  资料分析: [['资料分析', '综合', 6], ['资料分析', '增长', 4], ['资料分析', '比重', 2], ['资料分析', '平均数', 2], ['资料分析', '倍数', 1]],
};
const ZHI_CE_TEMPLATES = {
  '联考A类': {
    total: 100, minutes: 90, score: 150,
    modules: [
      { name: '常识判断', count: 20, tint: 'tint-amber', subs: ZHI_CE_COMMON_SUBS.常识判断 },
      { name: '言语理解与表达', count: 20, tint: 'tint-blue', subs: ZHI_CE_COMMON_SUBS.言语理解与表达 },
      { name: '数量关系', count: 10, tint: 'tint-orange', subs: [['数量关系', '数学运算', 10]] },
      { name: '判断推理', count: 35, tint: 'tint-violet', subs: ZHI_CE_COMMON_SUBS.判断推理 },
      { name: '资料分析', count: 15, tint: 'tint-green', subs: ZHI_CE_COMMON_SUBS.资料分析 },
    ],
  },
  '联考B类': {
    total: 100, minutes: 90, score: 150,
    modules: [
      { name: '常识判断', count: 20, tint: 'tint-amber', subs: ZHI_CE_COMMON_SUBS.常识判断 },
      { name: '言语理解与表达', count: 25, tint: 'tint-blue', subs: ZHI_CE_COMMON_SUBS.言语理解与表达 },
      { name: '数量分析', count: 15, tint: 'tint-orange', subs: [['数量关系', '数学运算', 5], ...ZHI_CE_COMMON_SUBS.资料分析] }, // 官方：数学运算 5 + 资料分析 10
      { name: '判断推理', count: 30, tint: 'tint-violet', subs: ZHI_CE_COMMON_SUBS.判断推理 },
      { name: '综合分析', count: 10, tint: 'tint-red', subs: [['言语理解与表达', '片段阅读', 10]] }, // 篇章阅读 ≈ 片段阅读
    ],
  },
  '联考C类': {
    total: 100, minutes: 90, score: 150,
    modules: [
      { name: '常识判断', count: 20, tint: 'tint-amber', subs: ZHI_CE_COMMON_SUBS.常识判断 },
      { name: '言语理解与表达', count: 25, tint: 'tint-blue', subs: ZHI_CE_COMMON_SUBS.言语理解与表达 },
      { name: '数量分析', count: 10, tint: 'tint-orange', subs: [['数量关系', '数学运算', 5], ['资料分析', '综合', 2], ['资料分析', '增长', 2], ['资料分析', '比重', 1]] }, // 数学运算 5 + 资料分析 5
      { name: '判断推理', count: 30, tint: 'tint-violet', subs: ZHI_CE_COMMON_SUBS.判断推理 },
      { name: '综合分析', count: 15, tint: 'tint-red', subs: [['数量关系', '数学运算', 5], ...ZHI_CE_COMMON_SUBS.资料分析] }, // 数学方法/策略制定/实验设计 ≈ 数运+资料
    ],
  },
  '山东': {
    total: 90, minutes: 90, score: 150,
    modules: [
      { name: '常识判断', count: 15, tint: 'tint-amber', subs: [...ZHI_CE_COMMON_SUBS.常识判断.slice(0, 5), ['政治理论', '新思想', 1]] }, // 山东含政治理论（并入常识）
      { name: '言语理解与表达', count: 20, tint: 'tint-blue', subs: ZHI_CE_COMMON_SUBS.言语理解与表达 },
      { name: '数量关系', count: 5, tint: 'tint-orange', subs: [['数量关系', '数学运算', 5]] },
      { name: '判断推理', count: 35, tint: 'tint-violet', subs: ZHI_CE_COMMON_SUBS.判断推理 },
      { name: '资料分析', count: 15, tint: 'tint-green', subs: ZHI_CE_COMMON_SUBS.资料分析 },
    ],
  },
};
// 四类卷型源（职测的"四源"= 四类卷，主源为所选类别，题不足时其他类别兜底）
const ZHI_CE_SOURCES = [
  { id: 'zcA', label: '联考A类', cond: "p.category = '联考A类'" },
  { id: 'zcB', label: '联考B类', cond: "p.category = '联考B类'" },
  { id: 'zcC', label: '联考C类', cond: "p.category = '联考C类'" },
  { id: 'sd', label: '山东', cond: "p.category = '山东'" },
];

/** 弱项加权：模块配额 +30%，差额从其余模块按比例扣回（行测/职测共用；保证总和 = total） */
function applyWeakQuota(modules, weakSet, total) {
  const boosted = modules.map((m) => (weakSet.has(m.name) ? Math.round(m.quota * 1.3) : m.quota));
  let sum = boosted.reduce((a, b) => a + b, 0);
  let guard = 0;
  while (sum !== total && guard++ < 1000) {
    if (sum > total) {
      let best = -1, bestV = 0;
      boosted.forEach((v, i) => { if (!weakSet.has(modules[i].name) && v > bestV) { bestV = v; best = i; } });
      if (best < 0) best = boosted.indexOf(Math.max(...boosted));
      boosted[best] = Math.max(0, boosted[best] - 1);
      sum -= 1;
    } else {
      let best = -1, bestV = 0;
      boosted.forEach((v, i) => { if (weakSet.has(modules[i].name) && v > bestV) { bestV = v; best = i; } });
      if (best < 0) best = boosted.indexOf(Math.max(...boosted));
      boosted[best] += 1;
      sum += 1;
    }
  }
  return boosted;
}

/** 生成职测智能组卷：按所选卷型（类别）模板 → 主源抽题 + 其他类别兜底 → 官方模块序连排 */
async function buildZhiCePaper(opts) {
  const subject = '事业编·职测';
  const category = ZHI_CE_TEMPLATES[opts.category] ? opts.category : '联考A类';
  const template = ZHI_CE_TEMPLATES[category];
  const difficulty = (typeof opts.difficulty === 'string' && XINGCE_DIFFICULTY[opts.difficulty])
    ? XINGCE_DIFFICULTY[opts.difficulty]
    : { min: Number(opts.difficulty?.min) || 3, max: Number(opts.difficulty?.max) || 6 };
  const types = Array.isArray(opts.types) && opts.types.length ? opts.types.map(Number).filter((t) => t > 0) : [1];
  const weakSet = new Set(Array.isArray(opts.weak) ? opts.weak : []);
  // 模块配额 = 官方卷型题量（不缩放）；weak 模块 +30%
  let modules = template.modules.map((m) => ({ ...m, quota: m.count }));
  if (weakSet.size) {
    const boosted = applyWeakQuota(modules, weakSet, template.total);
    modules = modules.map((m, i) => ({ ...m, quota: boosted[i] })).filter((m) => m.quota > 0);
  }
  // 主源（所选类别）+ 兜底源（其他类别，题不足时按序补齐）
  const mainSrc = ZHI_CE_SOURCES.find((s) => s.cond.includes(`'${category}'`)) || ZHI_CE_SOURCES[0];
  const fallbackSrcs = ZHI_CE_SOURCES.filter((s) => s.id !== mainSrc.id);
  const skipQ = new Set();
  const skipG = new Set();
  const picks = []; // {questionId, groupId, module, srcId}
  const notices = [];
  /** 单题抽：主源优先（weak 时未做优先），不足 → 其他类别兜底 */
  const pickSubWithFallback = (cat, sub, quota) => {
    const out = [];
    const trySrc = (src, q, w) => {
      for (const qid of pickSingle(subject, cat, sub, src, difficulty, types, q, w, skipQ)) out.push({ questionId: qid, srcId: src.id });
    };
    trySrc(mainSrc, quota, weakSet.has(cat));
    let need = quota - out.length;
    for (const src of fallbackSrcs) {
      if (need <= 0) break;
      trySrc(src, need, false);
      need = quota - out.length;
    }
    return out;
  };
  for (const m of modules) {
    const subWeights = m.subs.map(([, , w]) => w);
    const subQuota = allocateQuota(subWeights, m.quota);
    // 资料分析子项合并为整组抽取；其余按知识点单题抽
    let dataQuota = 0;
    m.subs.forEach(([cat, sub], si) => {
      if (cat === '资料分析') dataQuota += subQuota[si];
      else if (subQuota[si] > 0) {
        picks.push(...pickSubWithFallback(cat, sub, subQuota[si]).map((p) => ({ ...p, groupId: null, module: m.name, subIdx: si })));
      }
    });
    if (dataQuota > 0) {
      // 资料组：A 类/山东在"资料分析"章节，B/C 类归入"数量分析"章节 → 多章节匹配
      const G = Math.max(1, Math.ceil(dataQuota / XINGCE_GROUP_SIZE));
      const gids = pickGroups(subject, mainSrc, difficulty, types, G, skipG, ['%资料%', '%数量分析%'], 3, 6);
      if (!gids.length) notices.push(`「资料分析」暂无可用整组材料`);
      for (const gid of gids) {
        for (const qid of groupQuestionIds(subject, gid)) {
          if (!skipQ.has(qid)) {
            skipQ.add(qid);
            picks.push({ questionId: qid, groupId: gid, module: m.name, srcId: sourceIdOfCategory(paperCategoryOf(qid)) ?? mainSrc.id, subIdx: 0 });
          }
        }
      }
    }
  }
  // 统计与失败源（职测仅主源为预期来源：只报告主源失败，兜底源 0 题不算失败）
  const sourceCounts = {};
  for (const s of ZHI_CE_SOURCES) sourceCounts[s.id] = picks.filter((p) => p.srcId === s.id).length;
  const failedSources = sourceCounts[mainSrc.id] === 0 ? [mainSrc.id] : [];
  if (sourceCounts[mainSrc.id] === 0) notices.push(`「${mainSrc.label}」无可用题目`);
  // 官方模块序连排；模块内按子题型（模板 subs 顺序）稳定排序，同题型内随机；逐模块 enrichGroups 保持材料组相邻
  const ordered = [];
  for (const m of modules) {
    const mPicks = picks.filter((p) => p.module === m.name);
    mPicks.sort((a, b) => (a.subIdx ?? 0) - (b.subIdx ?? 0));
    const enriched = enrichGroups(mPicks.map((p) => ({ questionId: p.questionId, groupId: p.groupId })), subject);
    for (const q of enriched) q.module = m.name;
    ordered.push(...enriched);
  }
  const total = ordered.length;
  if (total !== template.total && Math.abs(total - template.total) <= 6) trimToCount(ordered, template.total, sourceCounts); // 资料组超量裁剪，保组完整
  const total2 = ordered.length;
  if (Math.abs(total2 - template.total) > 6) notices.push(`题库资源有限，实际组卷 ${total2} 题（资料分析为整组材料）`);
  return {
    ok: true,
    paperId: `paper_gen_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    title: `智能组卷 · ${subject}·${category} ${total2}题`,
    subject,
    category,
    total: total2,
    durationMinutes: template.minutes,
    difficulty,
    sourceCounts,
    failedSources,
    questions: ordered,
    notice: notices.length ? notices.join('；') : undefined,
  };
}

// 只读题库的静态统计缓存（题库运行时不变；仅缓存 totals/idxMap 等不含做题统计的数据）
const chapterCache = new Map();

/**
 * 自定义题材料分组组装（Web/App 双端同构）：
 * 同一 material_id 的题归为一组（组内按 id 升序，整组在出题序列中连续排列），
 * 组内所有题共用「第一个有材料内容」的题的材料文本与材料图，并标记 groupId/groupIndex/groupTotal，
 * 前端据此显示材料框与「第 n/m 小问」（material_id 为空的题不分组、保持原顺序）。
 * rows: 按 id 升序的 custom_questions 行；mapper(r): 单题行 → 出题对象。
 */
function groupCustomPracticeRows(rows, mapper) {
  const byId = new Map(rows.map((r) => [String(r.id), r]));
  const groups = new Map();   // material_id -> 成员行（组内 id 升序）
  const order = [];           // 'q:<id>' | 'g:<gid>'：出题序列（按组首次出现位置放置整组）
  for (const r of rows) {
    const gid = String(r.material_id || '').trim();
    if (!gid) { order.push('q:' + r.id); continue; }
    if (!groups.has(gid)) { groups.set(gid, []); order.push('g:' + gid); }
    groups.get(gid).push(r);
  }
  const out = [];
  for (const key of order) {
    if (key.startsWith('q:')) {
      const r = byId.get(key.slice(2));
      if (r) out.push(mapper(r));
      continue;
    }
    const gid = key.slice(2);
    const members = groups.get(gid);
    // 材料持有者：组内第一个有材料文本的题（否则取组首题；其材料可能为空）
    const holder = members.find((m) => String(m.material || '').trim()) || members[0];
    const holderMatImgs = parseImages(holder.images).filter((im) => im.role === 'material');
    const holderHtml = customQuestionHtml({ ...holder, images: holderMatImgs }).materialHtml;
    members.forEach((m, i) => {
      const q = mapper(m);
      q.material = String(holder.material || '').trim();
      q.materialHtml = holderHtml;
      q.groupId = gid;
      q.groupIndex = i;
      q.groupTotal = members.length;
      out.push(q);
    });
  }
  return out;
}

// 复用 App 同款查询层（tiku/practice 适配 node:sqlite 接口），用于练习与组卷
// 统计类接口短缓存（错题本首屏会连发 quadrant/reasons/groups，5 秒内复用）
const __statCache = new Map();
const statCached = (key, ttlMs, fn) => {
  const hit = __statCache.get(key);
  if (hit && Date.now() - hit.t < ttlMs) return hit.v;
  const v = fn();
  __statCache.set(key, { t: Date.now(), v });
  return v;
};

// 错题本/统计常用索引（首次启动自动创建，之后无开销）
try {
  pdb.exec('CREATE INDEX IF NOT EXISTS idx_pr_wrong ON practice_records(is_correct, archived)');
  pdb.exec('CREATE INDEX IF NOT EXISTS idx_pr_qid ON practice_records(question_id, is_correct)');
  pdb.exec('CREATE INDEX IF NOT EXISTS idx_pr_group ON practice_records(group_key, sub_key, is_correct)');
  pdb.exec('CREATE INDEX IF NOT EXISTS idx_cq_batch ON custom_questions(batch_id)');
} catch { /* 索引失败不影响运行 */ }

const __tikuA = { all: (sql, ...params) => db.prepare(sql).all(...params), get: (sql, ...params) => db.prepare(sql).get(...params) };
const __practiceA = { all: (sql, ...params) => pdb.prepare(sql).all(...params), get: (sql, ...params) => pdb.prepare(sql).get(...params) };
const __statsA = { doneBySubject: new Map(), chapterStats: new Map(), subStats: new Map(), catStats: new Map() };
const localQuery = createLocalApi(__tikuA, __practiceA, __statsA);


/** 读取请求体：按 Buffer 收集后统一 UTF-8 解码，避免多字节字符被分块截断（大 JSON 导入必需） */
async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    const b = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
    size += b.length;
    if (size > 160 * 1024 * 1024) { const e = new Error('请求体过大（>160MB）'); e.status = 413; throw e; }
    chunks.push(b);
  }
  return Buffer.concat(chunks).toString('utf8');
}

// ===== 考点热力图 · AI 出题：Bing 搜索 + 统计公报抓取（2026-12-15） =====
const SEARCH_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';
function decodeHtmlEnt(s) {
  return String(s || '').replace(/&nbsp;/g, ' ').replace(/&ensp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)));
}
async function bingSearchSnippets(q, limit = 8) {
  try {
    const url = 'https://www.bing.com/search?q=' + encodeURIComponent(q) + '&setlang=zh-Hans&cc=cn';
    const r = await fetch(url, { headers: { 'User-Agent': SEARCH_UA, 'Accept-Language': 'zh-CN,zh;q=0.9' }, signal: AbortSignal.timeout(15000) });
    if (!r.ok) return [];
    const html = await r.text();
    const blocks = html.split(/<li[^>]*class="[^"]*\bb_algo\b[^"]*"/).slice(1);
    const out = [];
    for (const blk of blocks) {
      const tm = blk.match(/<h2[^>]*>[\s\S]*?<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/);
      if (!tm) continue;
      const sm = blk.match(/<p[^>]*>([\s\S]*?)<\/p>/);
      const title = decodeHtmlEnt(tm[2].replace(/<[^>]+>/g, '')).trim();
      const snippet = decodeHtmlEnt(sm ? sm[1].replace(/<[^>]+>/g, '') : '').replace(/\s+/g, ' ').trim();
      out.push({ url: decodeHtmlEnt(tm[1]), title: title.slice(0, 100), snippet: snippet.slice(0, 260) });
      if (out.length >= limit) break;
    }
    return out;
  } catch { return []; }
}
function htmlToPlainText(html) {
  return decodeHtmlEnt(String(html || '').replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}
function extractStatsExcerpt(text, maxLen = 6000) {
  const keys = ['国内生产总值', '居民人均可支配收入', '社会消费品零售总额', '固定资产投资', '货物进出口', '居民消费价格', '常住人口', '粮食产量', '城镇调查失业率', '规模以上工业', '服务业增加值', '能源消费总量'];
  const parts = [];
  let len = 0;
  for (const k of keys) {
    const i = String(text || '').indexOf(k);
    if (i < 0) continue;
    const seg = text.slice(Math.max(0, i - 90), i + 720);
    if (parts.some((p) => p.includes(seg.slice(0, 60)))) continue;
    parts.push(seg);
    len += seg.length;
    if (len >= maxLen) break;
  }
  return parts.join('\n---\n').slice(0, maxLen);
}
const AGENT_FALLBACK = { 'xingce-proposer': ['xingce-explainer'], 'xingce-verifier': ['xingce-explainer'], 'shizheng-editor': ['xingce-explainer'], 'shenlun-proposer': ['shenlun-grader'] };
/** 按职能取 agent；该 agent 没配 key 就回落到原 agent（保证不因新 agent 未配置而不可用） */
function getAgentOr(role) {
  const a = getAgent(role);
  if (a && String(a.api_key || '').trim()) return a;
  for (const fb of (AGENT_FALLBACK[role] || [])) { const b = getAgent(fb); if (b && String(b.api_key || '').trim()) return b; }
  return a || getAgent('xingce-explainer');
}
let __aiQColsReady = false;
function ensureAiQuestionCols() {
  if (__aiQColsReady) return;
  try {
    pdb.exec("CREATE TABLE IF NOT EXISTS ai_point_questions (id INTEGER PRIMARY KEY AUTOINCREMENT, batch_id TEXT, point TEXT, material TEXT, prompt TEXT, options TEXT, answer_index INTEGER, analysis TEXT, source_title TEXT, source_url TEXT, created_at TEXT DEFAULT (datetime('now','localtime')))");
    for (const [col, ddl] of [['kind', "TEXT DEFAULT 'point'"], ['source', "TEXT DEFAULT 'ai-practice'"], ['agent', "TEXT DEFAULT ''"], ['verified', 'INTEGER DEFAULT 0']]) {
      try { pdb.exec('ALTER TABLE ai_point_questions ADD COLUMN ' + col + ' ' + ddl); } catch { /* 列已存在 */ }
    }
  } catch { /* ignore */ }
  __aiQColsReady = true;
}
/** 审题复核：xingce-verifier 独立逐题验算 → { passed, note }（解析失败则原样通过） */
async function verifyAiQuestions(questions) {
  const out = { passed: questions, note: '' };
  try {
    const listText = JSON.stringify(questions.map((q, i) => ({ i, material: q.material || '', prompt: q.prompt, options: q.options, answer_index: q.answerIndex, analysis: q.analysis })));
    const vPrompt = `你是行测审题复核员。请逐题复核下面 ${questions.length} 道题的答案是否唯一正确、是否与材料数据一致、选项是否无重复、考点是否成立。
【题目】
${listText}
【要求】只输出 JSON 数组：[{"i":0,"ok":true,"note":""}]；ok 为 false 表示答案错误或无法确认。`;
    const vr = await callAgent(getAgentOr('xingce-verifier'), vPrompt, { feature: 'verify' });
    if (vr.error) return out;
    const vs = String(vr.content || '');
    const va = vs.indexOf('['), vb = vs.lastIndexOf(']');
    if (va < 0 || vb <= va) return out;
    let vlist = null;
    try { vlist = JSON.parse(vs.slice(va, vb + 1)); } catch { return out; }
    if (!Array.isArray(vlist) || !vlist.length) return out;
    const bad = new Set(vlist.filter((x) => x && x.ok === false && Number.isFinite(Number(x.i))).map((x) => Number(x.i)));
    const passed = questions.filter((_, i) => !bad.has(i));
    if (passed.length && passed.length < questions.length) { out.passed = passed; out.note = '已校验，剔除 ' + (questions.length - passed.length) + ' 道存疑题'; }
  } catch { /* ignore */ }
  return out;
}
const staticGzCache = new Map();
const searchCache = new Map();
let __shenlunCharsOf = null;
const server = http.createServer(async (req, res) => {
  let url;
  try { url = new URL(req.url, `http://${req.headers.host || 'localhost'}`); } catch { res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('Bad Request'); return; }
  let pathname;
  try { pathname = decodeURIComponent(url.pathname); } catch { res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('Bad URL encoding'); return; }

  // ---- 访问令牌（开放局域网监听时生效；本机回环请求始终放行） ----
  if (ACCESS_TOKEN && pathname.startsWith('/api/')) {
    const addr = String((req.socket && req.socket.remoteAddress) || '');
    const fromLoopback = addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
    if (!fromLoopback) {
      const cookie = String(req.headers.cookie || '');
      const cm = cookie.match(/(?:^|;\s*)kg_token=([^;]+)/);
      const provided = [
        req.headers['x-kaogong-token'],
        cm ? decodeURIComponent(cm[1]) : '',
        String(req.headers.authorization || '').replace(/^Bearer\s+/i, ''),
        url.searchParams.get('token') || '',
      ].map((v) => String(v || '').trim()).filter(Boolean);
      if (!provided.includes(ACCESS_TOKEN)) {
        return err(res, 401, '需要访问令牌：请使用启动时终端打印的带 ?token=... 的完整链接打开（或重启后设置 KAOGONG_TOKEN）');
      }
      if (url.searchParams.get('token') === ACCESS_TOKEN) {
        res.setHeader('Set-Cookie', `kg_token=${encodeURIComponent(ACCESS_TOKEN)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000`);
      }
    }
  }

  // ---- API ----
  if (pathname.startsWith('/api/')) {
    try {
      // 科目列表（questions = 唯一题目数，跨卷重复题去重；done = 该科目答对且去重的已做题目数）
      if (pathname === '/api/subjects' && req.method === 'GET') {
        if (!chapterCache.has('subjects|static')) {
          chapterCache.set('subjects|static', pdb.prepare(`
            SELECT tp.subjectName,
                   COUNT(DISTINCT tp.id) AS papers,
                   COUNT(DISTINCT tq.questionId) AS questions
            FROM tiku.papers tp
            LEFT JOIN tiku.questions tq ON tq.paperId = tp.id
            WHERE substr(tp.name, 1, 4) BETWEEN '${YEAR_FROM}' AND '${YEAR_TO}'
            GROUP BY tp.subjectName
          `).all());
        }
        const staticRows = chapterCache.get('subjects|static');
        // 综应只保留 A 类：主界面题目数按分类树口径（question_categories），与专项练习一致（静态，缓存）
        let zongyingN = chapterCache.get('zongying|static');
        if (zongyingN == null) {
          zongyingN = pdb.prepare(`SELECT COUNT(DISTINCT qc.question_id) AS n FROM question_categories qc
            JOIN tiku.questions q ON q.questionId = qc.question_id
            JOIN tiku.papers p ON p.id = q.paperId AND substr(p.name, 1, 4) BETWEEN '${YEAR_FROM}' AND '${YEAR_TO}'
            WHERE qc.subject = '事业编·综应'`).get().n;
          chapterCache.set('zongying|static', zongyingN);
        }
        // 动态部分：已做对的去重题数（随做题记录变化，不缓存；subject 以题库为准）
        const doneRows = pdb.prepare(`
          SELECT tp.subjectName, COUNT(DISTINCT r.question_id) AS done
          FROM tiku.papers tp
          JOIN tiku.questions tq ON tq.paperId = tp.id
          JOIN practice_records r ON r.question_id = tq.questionId AND r.is_correct = 1
          WHERE substr(tp.name, 1, 4) BETWEEN '${YEAR_FROM}' AND '${YEAR_TO}'
          GROUP BY tp.subjectName
        `).all();
        const doneMap = new Map(doneRows.map((r) => [r.subjectName, Number(r.done || 0)]));
        return json(res, 200, staticRows.map((r) => {
          const questions = r.subjectName === '事业编·综应' ? Number(zongyingN) : Number(r.questions);
          return { ...r, papers: Number(r.papers), questions, done: doneMap.get(r.subjectName) || 0 };
        }));
      }
      // 科目下分类（questions = 唯一题目数，跨卷重复题去重）
      if (pathname === '/api/categories' && req.method === 'GET') {
        const subject = url.searchParams.get('subject');
        if (!subject) return err(res, 400, '缺少 subject');
        const catKey = `categories|${subject}`;
        if (!chapterCache.has(catKey)) {
          // 综应只保留 A 类（用户要求）：过滤联考B/C/D类试卷分类
          const rows = db.prepare(
            `SELECT p.category, COUNT(DISTINCT p.id) AS papers, COUNT(DISTINCT q.questionId) AS questions FROM papers p LEFT JOIN questions q ON q.paperId = p.id WHERE p.subjectName = ? AND substr(p.name, 1, 4) BETWEEN '${YEAR_FROM}' AND '${YEAR_TO}' GROUP BY p.category ORDER BY papers DESC, category`
          ).all(subject);
          const filtered = subject === '事业编·综应' ? rows.filter((r) => !['联考B类', '联考C类', '联考D类'].includes(r.category)) : rows;
          chapterCache.set(catKey, filtered);
        }
        return json(res, 200, chapterCache.get(catKey));
      }
      // 试卷列表
      if (pathname === '/api/papers' && req.method === 'GET') {
        const subject = url.searchParams.get('subject');
        const category = url.searchParams.get('category');
        const limit = Math.min(Number(url.searchParams.get('limit') || 50), 500);
        if (!subject) return err(res, 400, '缺少 subject');
        const rows = category
          ? qPapersByCategory.all(subject, category).slice(0, limit)
          : qPapersBySubject.all(subject).slice(0, limit);
        return json(res, 200, rows);
      }
      // 试卷详情（含题目）
      if (pathname.match(/^\/api\/papers\/\d+$/) && req.method === 'GET') {
        const id = Number(pathname.split('/')[3]);
        const paper = qPaperById.get(id);
        if (!paper) return err(res, 404, '试卷不存在');
        paper.chapters = JSON.parse(paper.chapters || '[]');
        paper.questions = qQuestionsByPaper.all(id).map(toQuestion);
        return json(res, 200, paper);
      }
      // 试卷材料（materials.db 分块：材料1..N）
      if (pathname.match(/^\/api\/papers\/\d+\/materials$/) && req.method === 'GET') {
        const id = Number(pathname.split('/')[3]);
        if (!mdb) return json(res, 200, []);
        const rows = mdb.prepare('SELECT title, idx, text FROM materials WHERE paperId = ? ORDER BY idx').all(id);
        return json(res, 200, rows);
      }
      // 按 paperId 查材料（同卷多题复用缓存）
      if (pathname === '/api/materials' && req.method === 'GET') {
        const paperId = Number(url.searchParams.get('paperId') || 0);
        if (!mdb || !paperId) return json(res, 200, []);
        const rows = mdb.prepare('SELECT title, idx, text FROM materials WHERE paperId = ? ORDER BY idx').all(paperId);
        return json(res, 200, rows);
      }
      // 按章节随机出题（刷题；mock=0 真题 / mock=1 模拟题 / 缺省不限；chapters 逗号分隔多章节；group+sub 按树节点）
      // 清空错题（软删除：archived=1，统计历史保留；按 id 单条移除；questionId 按题移除；subject 指定时只清该模块）
      if (pathname === '/api/records/wrong' && req.method === 'DELETE') {
        let body = '';
        body = await readBody(req);
        const { id, questionId, subject, group } = JSON.parse(body || '{}');
        if (id) pdb.prepare('UPDATE practice_records SET archived = 1 WHERE id = ?').run(id);
        else if (questionId) pdb.prepare('UPDATE practice_records SET archived = 1 WHERE question_id = ? AND is_correct = 0 AND archived = 0').run(questionId);
        else if (group != null) pdb.prepare('UPDATE practice_records SET archived = 1 WHERE group_key = ? AND is_correct = 0 AND archived = 0').run(group);
        else if (subject) pdb.prepare('UPDATE practice_records SET archived = 1 WHERE is_correct = 0 AND subject = ?').run(subject);
        else pdb.prepare('UPDATE practice_records SET archived = 1 WHERE is_correct = 0').run();
        return json(res, 200, { ok: true });
      }
      // 一键整理：错题本/收藏/笔记 全部按题目真实来源重新归档（幂等可重复；老用户历史数据回填 group_key/sub_key）
      if (pathname === '/api/organize' && req.method === 'POST') {
        let body = '';
        body = await readBody(req);
        const { target } = JSON.parse(body || '{}');
        const tables = {
          wrong: { table: 'practice_records', where: ' WHERE is_correct = 0 AND archived = 0' },
          favorites: { table: 'favorites', where: '' },
          notes: { table: 'notes', where: '' },
        };
        const t = tables[target];
        if (!t) return err(res, 400, 'target 应为 wrong / favorites / notes');
        const rows = pdb.prepare(`SELECT id, question_id, group_key, sub_key FROM ${t.table}${t.where} ORDER BY id`).all();
        const groupCount = new Map();
        let fixed = 0;
        const updates = [];
        for (const r of rows) {
          const c = classifySource(r.question_id);
          const gk = c.groupKey ?? '';
          const sk = c.subKey ?? '';
          groupCount.set(gk, (groupCount.get(gk) || 0) + 1);
          if (gk !== (r.group_key || '') || sk !== (r.sub_key || '')) {
            updates.push([gk, sk, r.id]);
            fixed++;
          }
        }
        const upd = pdb.prepare(`UPDATE ${t.table} SET group_key = ?, sub_key = ? WHERE id = ?`);
        withTx(() => { for (const [gk, sk, id] of updates) upd.run(gk, sk, id); });
        const groups = [...groupCount.entries()]
          .map(([key, count]) => ({ key, name: sourceGroupName(key), count }))
          .sort((a, b) => SOURCE_GROUPS.findIndex((g) => g.key === a.key) - SOURCE_GROUPS.findIndex((g) => g.key === b.key));
        return json(res, 200, { ok: true, target, total: rows.length, fixed, groups });
      }
      // 最近记录（答题历史）
      if (pathname === '/api/records/recent' && req.method === 'GET') {
        const lim = Math.min(Math.max(Number(url.searchParams.get('limit') || 50), 1), 5000);
        const rows = pdb.prepare(`
          SELECT id, question_id, subject, chapter, is_correct, cost_ms, created_at
          FROM practice_records ORDER BY id DESC LIMIT ?
        `).all(lim);
        return json(res, 200, rows);
      }
      // ---- AI 智能体配置 ----
      // 列表（key 脱敏）
      if (pathname === '/api/ai/agents' && req.method === 'GET') {
        return json(res, 200, listAgents(true));
      }
      // 单个配置（脱敏：与列表一致，改 key 走 PUT；完整 key 仅服务端内部使用）
      if (pathname.match(/^\/api\/ai\/agents\/\d+$/) && req.method === 'GET') {
        const id = Number(pathname.split('/')[4]);
        const a = getAgent(id);
        if (!a) return err(res, 404, 'AI 不存在');
        const k = String(a.api_key || '');
        if (k) {
          a.api_key_masked = k.length > 8 ? `${k.slice(0, 4)}…${k.slice(-4)}` : '****';
          a.api_key = '';
        }
        return json(res, 200, a);
      }
      // 更新配置（热更新：只更新传入字段，prompt/skill 变更自动存历史；
      // prompt/skill 变化会清空题目解析缓存，否则改完提示词看到的还是旧解析）
      if (pathname.match(/^\/api\/ai\/agents\/\d+$/) && req.method === 'PUT') {
        const id = Number(pathname.split('/')[4]);
        let body = '';
        body = await readBody(req);
        const fields = JSON.parse(body || '{}');
        const r = updateAgent(id, fields);
        if (r.error) return err(res, 400, r.error);
        if (r.promptChanged) {
          const n = pdb.prepare('DELETE FROM ai_explains').run().changes;
          if (n > 0) console.log(`[ai] prompt/skill 变更，已清空 ${n} 条题目解析缓存`);
        }
        return json(res, 200, { ok: true, promptChanged: !!r.promptChanged, agent: listAgents(true).find((a) => a.id === id) });
      }
      // 手动清空题目解析缓存
      if (pathname === '/api/ai/explain-cache' && req.method === 'DELETE') {
        const n = pdb.prepare('DELETE FROM ai_explains').run().changes;
        return json(res, 200, { ok: true, cleared: n });
      }
      // 模型列表代理（Web 浏览器直连第三方网关被 CORS 拦截时的兜底；
      // 服务端 node fetch 无 CORS；App 端走 CapacitorHttp 直连无需此代理）
      if (pathname === '/api/ai/models-proxy' && req.method === 'POST') {
        let body = '';
        body = await readBody(req);
        const { baseUrl, apiKey } = JSON.parse(body || '{}');
        let base = String(baseUrl || '').trim().replace(/\/+$/, '');
        if (!base) return err(res, 400, '请先填写 Base URL');
        let parsedBase;
        try { parsedBase = new URL(base); } catch { return err(res, 400, 'Base URL 格式不正确（需以 http:// 或 https:// 开头）'); }
        if (!/^https?:$/.test(parsedBase.protocol)) return err(res, 400, 'Base URL 仅支持 http / https');
        // 避免把带 key 的探测请求指向链路本地 / 云元数据地址
        if (/^(169\.254\.|fe80:|\[?fe80:)/i.test(parsedBase.hostname) || parsedBase.hostname === 'metadata.google.internal') {
          return err(res, 400, '不支持探测该地址');
        }
        base = base.replace(/\/chat\/completions$/, '');
        const cands = [`${base}/models`];
        if (!/\/v1$/.test(base)) cands.push(`${base}/v1/models`);
        let lastErr = '';
        for (const u of cands) {
          try {
            const ctrl = new AbortController();
            const t = setTimeout(() => ctrl.abort(), 30000);
            const resp = await fetch(u, {
              headers: { Accept: 'application/json', ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) },
              redirect: 'manual',
              signal: ctrl.signal,
            });
            clearTimeout(t);
            const text = await resp.text();
            if (resp.ok) {
              try {
                const data = JSON.parse(text);
                if (Array.isArray(data.data)) return json(res, 200, data);
              } catch {}
              return err(res, 400, '接口返回了非预期格式');
            }
            if (resp.status === 401 || resp.status === 403) return err(res, 401, `HTTP ${resp.status}：请先填写正确的 API Key`);
            lastErr = `HTTP ${resp.status}：${text.slice(0, 150)}`;
          } catch (e) {
            lastErr = `网络错误：${e.message}`;
          }
        }
        return err(res, 400, lastErr || '获取模型列表失败');
      }
      // 版本历史
      if (pathname.match(/^\/api\/ai\/agents\/\d+\/history$/) && req.method === 'GET') {
        const id = Number(pathname.split('/')[4]);
        return json(res, 200, getHistory(id));
      }
      // 测试调用（用当前配置真实调用一次 LLM）
      if (pathname.match(/^\/api\/ai\/agents\/\d+\/test$/) && req.method === 'POST') {
        const id = Number(pathname.split('/')[4]);
        let body = '';
        body = await readBody(req);
        const { content } = JSON.parse(body || '{}');
        const agent = getAgent(id);
        if (!agent) return err(res, 404, 'AI 不存在');
        const userContent = content || '（测试）请用一句话介绍你的职责，并说明你准备好了。';
        const r = await callAgent(agent, userContent, { feature: 'test' });
        if (r.error) return json(res, 200, { ok: false, error: r.error });
        return json(res, 200, { ok: true, content: r.content });
      }
      // ---- 技能库（用户导入技能包；App 端同构路由见 public/local-handler.js） ----
      // 列表（不含 text 全文；附 inUse 引用标记）
      if (pathname === '/api/skills' && req.method === 'GET') {
        return json(res, 200, listUserSkills());
      }
      // 新增/覆盖技能（同名 = 覆盖）；被智能体引用时清空解析缓存（覆盖前的旧技能内容仍在缓存里）
      if (pathname === '/api/skills' && req.method === 'POST') {
        let body = '';
        body = await readBody(req);
        const r = addUserSkill(JSON.parse(body || '{}'));
        if (r.error) return err(res, 400, r.error);
        if (r.referenced) {
          const n = pdb.prepare('DELETE FROM ai_explains').run().changes;
          if (n > 0) console.log(`[skills] 技能「${r.name}」被智能体引用，已清空 ${n} 条题目解析缓存`);
        }
        return json(res, 200, { ok: true, name: r.name, replaced: r.replaced, referenced: r.referenced });
      }
      // 删除技能（被引用智能体的 skill 字段保留原值，解析回落纯文本 → 清缓存避免旧解析残留）
      if (pathname.match(/^\/api\/skills\/[^/]+$/) && req.method === 'DELETE') {
        const name = decodeURIComponent(pathname.split('/')[3]);
        const r = deleteUserSkill(name);
        if (r.error) return err(res, 400, r.error);
        const n = pdb.prepare('DELETE FROM ai_explains').run().changes;
        if (n > 0) console.log(`[skills] 删除技能「${name}」，已清空 ${n} 条题目解析缓存`);
        return json(res, 200, r);
      }
      // URL 代理拉取（Web 浏览器直连被 CORS 挡住时的兜底；App 端走 CapacitorHttp 直连无此问题）
      if (pathname === '/api/skills/fetch' && req.method === 'POST') {
        let body = '';
        body = await readBody(req);
        const { url } = JSON.parse(body || '{}');
        const u = String(url || '').trim();
        if (!/^https?:\/\//i.test(u)) return err(res, 400, '仅支持 http(s) 链接');
        try {
          const ctrl = new AbortController();
          const t = setTimeout(() => ctrl.abort(), 30000);
          const resp = await fetch(u, { signal: ctrl.signal, redirect: 'follow' });
          clearTimeout(t);
          if (!resp.ok) return err(res, 400, `拉取失败：HTTP ${resp.status}`);
          const contentLength = Number(resp.headers.get('content-length') || 0);
          if (contentLength > 20 * 1024 * 1024) return err(res, 400, '文件过大（>20MB）');
          const buf = Buffer.from(await resp.arrayBuffer());
          if (buf.length > 20 * 1024 * 1024) return err(res, 400, '文件过大（>20MB）');
          const contentType = String(resp.headers.get('content-type') || '');
          const isZip = /zip|octet-stream/i.test(contentType) || (buf[0] === 0x50 && buf[1] === 0x4b);
          const isJson = /json/i.test(contentType);
          const filename = decodeURIComponent(String(u).split('/').pop().split('?')[0] || '');
          return json(res, 200, {
            kind: isZip ? 'zip' : (isJson ? 'json' : 'text'),
            data: isZip ? buf.toString('base64') : buf.toString('utf8'),
            filename,
          });
        } catch (e) {
          return err(res, 400, `拉取失败：${e.message}`);
        }
      }
      // 行测 AI 解析（真实调用行测解析 AI，按题目 + 作答情况生成解析）
      if (pathname === '/api/ai/explain' && req.method === 'POST') {
        let body = '';
        body = await readBody(req);
        const { questionId, selected, correct, questionData, brief = false, stream = false } = JSON.parse(body || '{}');
        if (questionId == null && !(questionData && (questionData.content || questionData.prompt))) return err(res, 400, '缺少 questionId');
        const agent = getAgent('xingce-explainer');
        if (!agent || !agent.api_key) {
          return json(res, 200, {
            notice: '行测解析 AI 尚未配置 api_key，请到「AI 设置」页面填写后重试。',
            content: null,
          });
        }
        // 题目来源：custom 题（前端直接带 questionData，或 custom- 前缀查自定义库）优先；粉笔题查 tiku
        let q = null;
        let customMaterial = '';
        if (questionData && String(questionData.content || questionData.prompt || '').trim()) {
          const pText = String(questionData.content || questionData.prompt || '').trim();
          customMaterial = String(questionData.material || '').trim();
          q = {
            content: pText,
            contentHtml: pText + (customMaterial ? `<p>【材料】</p>${customMaterial}` : ''),
            options: JSON.stringify(Array.isArray(questionData.options) ? questionData.options : []),
            answer: String(questionData.answer ?? ''),
            answerIndex: questionData.answerIndex == null ? -1 : Number(questionData.answerIndex),
            chapter: '自定义题库',
          };
        } else if (String(questionId).startsWith('custom-')) {
          const cid = Number(String(questionId).replace(/^custom-/, ''));
          const cr = pdb.prepare('SELECT * FROM custom_questions WHERE id = ?').get(cid);
          if (cr) {
            customMaterial = String(cr.material || '').trim();
            q = {
              content: cr.prompt,
              contentHtml: cr.prompt + (customMaterial ? `<p>【材料】</p>${customMaterial}` : ''),
              options: cr.options || '[]',
              answer: cr.answer || '',
              answerIndex: cr.answer_index == null ? -1 : Number(cr.answer_index),
              chapter: '自定义题库',
            };
          }
        } else {
          q = qQuestionById.get(questionId);
        }
        if (!q) return err(res, 404, '题目不存在');
        // 缓存键：题 + 作答（selected/correct 归一化；同一题同一作答只调一次 LLM）
        const briefTag = brief ? 'brief|' : '';
        const selKey = briefTag + (selected == null ? 'none' : JSON.stringify((Array.isArray(selected) ? selected : [selected]).map(Number)));
        const corKey = correct == null ? 'none' : (correct ? 'true' : 'false');
        const hit = pdb.prepare('SELECT content, image_note, model FROM ai_explains WHERE question_id = ? AND selected = ? AND correct = ?')
          .get(questionId, selKey, corKey);
        // 兜底：同一题此前用别的作答条件解析过 → 直接复用（避免"每看一次都重新解析"）
        const any = hit ? null : pdb.prepare('SELECT content, image_note, model FROM ai_explains WHERE question_id = ? ORDER BY rowid DESC LIMIT 1').get(questionId);
        if (any) {
          return json(res, 200, {
            notice: '解析完成（复用该题上次解析）',
            content: any.content,
            imageNote: any.image_note,
            model: any.model,
            cached: true,
            reused: true,
          });
        }
        if (hit) {
          return json(res, 200, {
            notice: '解析完成（已缓存，秒回）',
            content: hit.content,
            imageNote: hit.image_note,
            model: hit.model,
            cached: true,
          });
        }
        const opts = JSON.parse(q.options || '[]');
        const LETTERS = 'ABCDEFGH';
        // 多选判定与 checkAnswer 对齐：JSON 数组（"[0,1,3]"）或逗号分隔数字（"0,1,3"）
        const _a = String(q.answer || '').trim();
        const isMulti = _a.startsWith('[') || (/^[\d,\s]+$/.test(_a) && _a.includes(','));
        // 图片 URL 归一化：粉笔题库大量使用协议相对地址（//host/...），需补 https: 才能下载
        const normImgUrl = (u) => (/^\/\//.test(u) ? 'https:' + u : u);
        // 材料补充：资料分析/片段阅读等材料题，把材料原文带进 prompt（数据在材料里，题干只是问题）
        // 同时提取材料里的图表图片 URL —— 图表数字是解题关键，交给识图转写
        let materialText = '';
        let materialImgUrls = [];
        let materialImgCount = 0;
        let materialImgOk = 0;
        try {
          const mm = pdb.prepare('SELECT material_id FROM q_material_map WHERE question_id = ? LIMIT 1').get(questionId);
          if (mm && mm.material_id != null) {
            const mt = pdb.prepare('SELECT content FROM q_materials WHERE material_id = ? LIMIT 1').get(mm.material_id);
            if (mt && mt.content) {
              materialImgCount = (mt.content.match(/<img/g) || []).length;
              const mimgRe = /<img[^>]+src=["']([^"']+)["']/g;
              let mim;
              while ((mim = mimgRe.exec(mt.content)) !== null) {
                const mu = normImgUrl(mim[1]);
                if (/^https?:\/\//i.test(mu)) materialImgUrls.push(mu);
              }
              materialText = mt.content
                .replace(/<br\s*\/?>/gi, '\n')
                .replace(/<[^>]+>/g, '')
                .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/&quot;/g, '"')
                .replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
              if (materialText.length > 6000) materialText = materialText.slice(0, 6000) + '\n…（材料过长已截断）';
            }
          }
        } catch {}
        // 自定义题库的材料直接带进 prompt（不落 tiku 材料表）
        if (customMaterial) {
          materialText = customMaterial.slice(0, 6000) + (customMaterial.length > 6000 ? '\n…（材料过长已截断）' : '');
        }
        const isJudgment = !opts.length && !isMulti; // 判断题（无选项）
        // 提取图片 URL（contentHtml 与选项中的 <img>）
        const imgUrls = [];
        const imgRe = /<img[^>]+src=["']([^"']+)["']/g;
        let im;
        while ((im = imgRe.exec(q.contentHtml || '')) !== null) imgUrls.push(normImgUrl(im[1]));
        for (const o of opts) {
          const om = String(o).match(/<img[^>]+src=["']([^"']+)["']/);
          if (om) imgUrls.push(normImgUrl(om[1]));
        }
        const hasImage = imgUrls.length > 0 || materialImgUrls.length > 0;
        // 含图题：先调「识图转写员」（多模态视觉模型，如 GLM-4.1V-Thinking-Flash）把图片转成文字
        let imageNote = '';
        if (hasImage) {
          const downloads = await Promise.all(imgUrls.slice(0, 4).map(async (u) => {
            try {
              if (!/^https?:\/\//i.test(u)) return null;
              const ctrl = new AbortController();
              const t = setTimeout(() => ctrl.abort(), 10000);
              const r = await fetch(u, { signal: ctrl.signal });
              clearTimeout(t);
              if (!r.ok) return null;
              const len = parseInt(r.headers.get('content-length') || '0', 10);
              if (len > 5 * 1024 * 1024) return null; // 预检超大图
              const buf = Buffer.from(await r.arrayBuffer());
              if (buf.length > 5 * 1024 * 1024) return null; // 单图 ≤ 5MB
              return { url: u, mime: r.headers.get('content-type') || 'image/jpeg', b64: buf.toString('base64'), size: buf.length };
            } catch { return null; }
          }));
          const matDownloads = await Promise.all(materialImgUrls.slice(0, 3).map(async (u) => {
            try {
              if (!/^https?:\/\//i.test(u)) return null;
              const ctrl = new AbortController();
              const t = setTimeout(() => ctrl.abort(), 10000);
              const r = await fetch(u, { signal: ctrl.signal });
              clearTimeout(t);
              if (!r.ok) return null;
              const len = parseInt(r.headers.get('content-length') || '0', 10);
              if (len > 5 * 1024 * 1024) return null; // 预检超大图
              const buf = Buffer.from(await r.arrayBuffer());
              if (buf.length > 5 * 1024 * 1024) return null; // 单图 ≤ 5MB
              return { url: u, mime: r.headers.get('content-type') || 'image/jpeg', b64: buf.toString('base64'), size: buf.length };
            } catch { return null; }
          }));
          materialImgOk = matDownloads.filter(Boolean).length;
          const imgs = [...downloads, ...matDownloads].filter(Boolean);
          if (imgs.length) {
            const imgAgent = getAgent('image-reader');
            const model = (imgAgent && imgAgent.model) || 'glm-4v-flash';
            const key = (imgAgent && imgAgent.api_key) || agent.api_key;
            const baseUrl = (imgAgent && imgAgent.base_url) || agent.base_url;
            const v = await callVision(key, baseUrl, model, imgs);
            imageNote = v.content
              ? `【图片转写（AI 识图）】\n${v.content}`
              : `【图片转写失败】${v.error || '未知错误'}。图片链接：${imgs.map((i) => i.url).join('、')}`;
          }
        }
        // 材料图表提示：根据识图转写结果决定是"已提供数据"还是"无法读取"
        if (materialImgCount) {
          const note = (materialImgOk > 0 && imageNote)
            ? `\n（本题材料含 ${materialImgCount} 张图表图片，其数据已由下方 AI 识图转写提供）`
            : `\n（本题材料含 ${materialImgCount} 张图表图片，图片数据无法直接读取，请结合题干与材料文字数据推理；若文字数据不足以解题，请如实说明，切勿编造数字）`;
          materialText += note;
        }
        // 正确答案文本（单选/多选/判断）
        let correctText = '';
        if (isJudgment) {
          const a = Number(q.answer);
          correctText = a === 1 ? '正确' : '错误';
        } else if (isMulti) {
          const correctArr = _a.startsWith('[') ? JSON.parse(_a).map(Number) : _a.split(',').map(Number);
          correctText = correctArr.map((i) => `${LETTERS[i]}、${opts[i]}`).join('  ');
        } else if (q.answerIndex != null && q.answerIndex >= 0) {
          correctText = `${LETTERS[q.answerIndex]}、${opts[q.answerIndex] || ''}`;
        } else {
          correctText = '（无标准答案）';
        }
        // 用户选择文本
        let selectedText = '未作答';
        if (selected != null) {
          const sel = Array.isArray(selected) ? selected.map(Number) : [Number(selected)];
          selectedText = isJudgment
            ? (sel[0] === 1 ? '正确' : '错误')
            : sel.map((i) => `${LETTERS[i]}、${opts[i] || ''}`).join('  ');
        }
        // （材料查询与图表图片提取已提前到图片处理之前）
        const prompt = `【所属模块】${q.chapter || '未分类'}\n【题型】${isJudgment ? '判断' : isMulti ? '多选' : '单选'}${hasImage ? '（含图片/图形）' : '（纯文字）'}${materialText ? '（材料题）' : ''}\n【题干】${q.content}\n${opts.length ? `【选项】\n${opts.map((o, i) => `${LETTERS[i]}、${o}`).join('\n')}\n` : ''}${materialText ? `【材料】\n${materialText}\n` : ''}【正确答案】${correctText}\n【用户选择】${selectedText}${correct != null ? `\n【用户回答${correct ? '正确' : '错误'}】` : ''}${imageNote ? `\n${imageNote}\n（以上是 AI 识图转写的图片内容，请基于它解答图形/图表部分）` : ''}${hasImage && !imageNote ? '\n【注意】本题含图片但识图失败，你无法查看图片。请如实说明并提示用户结合题目原图，切勿猜测图形内容。' : ''}\n\n请解析这道题，输出以下结构：\n1. 【考点】本题考察的核心知识点\n2. 【正确项解析】为什么选这个答案\n3. 【错误项排除】其他选项为什么错（判断题/材料题可省略）\n4. 【解题技巧】这类题目的通用解法与避坑提醒\n语言简洁，面向备考学生。`;
        const explainPrompt = withExplainMode(prompt, brief);
        // 流式分支：边生成边推送，长解析不必干等几十秒；出错前不写响应头，保留普通 JSON 兜底
        if (stream) {
          const sse = startSSE(res);
          const ac = new AbortController();
          res.on('close', () => { if (!res.writableEnded) ac.abort(); });
          const r = await callAgentStream(agent, explainPrompt, { feature: 'explain', signal: ac.signal }, (t) => sse.send('delta', { t }));
          if (r.error) {
            // 已流出部分内容后中断：保留半成品提示，避免用户白等
            sse.send('error', { notice: r.error });
            sse.end();
            return;
          }
          // 落库缓存：同一题同一作答下次秒回，不重复花钱
          try {
            pdb.prepare('INSERT OR REPLACE INTO ai_explains (question_id, selected, correct, content, image_note, model) VALUES (?, ?, ?, ?, ?, ?)')
              .run(questionId, selKey, corKey, r.content, imageNote || null, agent.model || '');
          } catch {}
          sse.send('done', { notice: '解析完成', content: r.content, imageNote: imageNote || null, cached: false });
          sse.end();
          return;
        }
        const r = await callAgent(agent, explainPrompt, { feature: 'explain' });
        if (r.error) return json(res, 200, { notice: r.error, content: null });
        // 落库缓存：同一题同一作答下次秒回，不重复花钱
        try {
          pdb.prepare('INSERT OR REPLACE INTO ai_explains (question_id, selected, correct, content, image_note, model) VALUES (?, ?, ?, ?, ?, ?)')
            .run(questionId, selKey, corKey, r.content, imageNote || null, agent.model || '');
        } catch {}
        return json(res, 200, { notice: '解析完成', content: r.content, imageNote: imageNote || null, cached: false });
      }
      // ---- 识图导入作答（OCR）：拍照/上传答案图片 → 视觉AI 识别成文字 ----
      if (pathname === '/api/ai/ocr' && req.method === 'POST') {
        let body = '';
        body = await readBody(req);
        const { image, subject } = JSON.parse(body || '{}'); // data:image/...;base64,xxx
        if (!image || !image.startsWith('data:image')) return err(res, 400, '缺少图片（data URL）');
        const m = image.match(/^data:(image\/[a-z+]+);base64,(.+)$/i);
        if (!m) return err(res, 400, '图片格式不正确');
        const buf = Buffer.from(m[2], 'base64');
        if (buf.length > 8 * 1024 * 1024) return err(res, 400, '图片过大（≤8MB）');
        // 2026-08-15：识图统一走合并后的「识图转写员」（image-reader），申论/综应手写作答与行测图形图表同用一模型
        const imgAgent = getAgent('image-reader');
        const agent = getAgent('xingce-explainer') || {};
        const model = (imgAgent && imgAgent.model) || 'glm-4v-flash';
        const key = (imgAgent && imgAgent.api_key) || agent.api_key;
        const baseUrl = (imgAgent && imgAgent.base_url) || agent.base_url;
        if (!key || !baseUrl) {
          return json(res, 200, { notice: '识图 AI 尚未配置 api_key，请到「AI 设置」页面填写后重试。', text: null });
        }
        const v = await callVision(key, baseUrl, model, [{
          mime: m[1],
          b64: m[2],
          url: '(上传图片)',
          size: buf.length,
        }], 'ocr');
        if (v.error) return json(res, 200, { notice: v.error, text: null });
        return json(res, 200, { notice: '识别完成', text: v.content });
      }
      // ---- 自定义题库：题目筛选整理（custom-question-parser） ----
      // 纯文本 → 文本模型结构化；带图片 → 视觉模型直接看图出结构化 JSON（AI 优先，失败自动降级 OCR→文本结构化）
      if (pathname === '/api/ai/structure' && req.method === 'POST') {
        let body = '';
        body = await readBody(req);
        const { text, image } = JSON.parse(body || '{}');
        const agent = getAgent('custom-question-parser');
        if (!agent) return json(res, 200, { notice: '题目解析员未启用，请到 AI 设置页配置', text: null });
        const hasImage = String(image || '').startsWith('data:image');
        if (!hasImage && !String(text || '').trim()) return err(res, 400, '缺少文本或图片');
        if (hasImage) {
          const m = String(image).match(/^data:(image\/[a-z+]+);base64,(.+)$/i);
          if (!m) return err(res, 400, '图片格式不正确');
          const buf = Buffer.from(m[2], 'base64');
          if (buf.length > 8 * 1024 * 1024) return err(res, 400, '图片过大（≤8MB）');
          if (!agent.api_key || !agent.base_url) {
            return json(res, 200, { notice: '解析 AI 尚未配置 api_key，请到「AI 设置」页面填写后重试。', text: null });
          }
          const img = { mime: m[1], b64: m[2], url: '(上传图片)', size: buf.length };
          // AI 优先：视觉模型直接看图理解整张图片
          const v = await callVision(agent.api_key, agent.base_url, agent.model, [img], 'structure');
          if (v.content) return json(res, 200, { notice: '解析完成', text: v.content });
          // 降级：OCR 转文字 → 文本模型结构化
          const ocr = await callVision(agent.api_key, agent.base_url, agent.model, [img], 'ocr');
          if (ocr.error) return json(res, 200, { notice: v.error || ocr.error, text: null });
          const r = await callAgent(agent, ocr.content, { feature: 'ocr' });
          if (r.error) return json(res, 200, { notice: r.error, text: null });
          return json(res, 200, { notice: '解析完成', text: r.content });
        }
        // 纯文本：空 key 快速失败（与图片分支一致；勿用空 key 调网关挂起 90s+）
        if (!agent.api_key || !agent.base_url) {
          return json(res, 200, { notice: '解析 AI 尚未配置 api_key，请到「AI 设置」页面填写后重试。', text: null });
        }
        const r = await callAgent(agent, String(text), { feature: 'structure' });
        if (r.error) return json(res, 200, { notice: r.error, text: null });
        return json(res, 200, { notice: '解析完成', text: r.content });
      }
      // ---- 申论材料：查缓存 / 懒提取（PDF → Chrome 渲染 → GLM OCR） ----
      const findPdfForPaper = (paperId) => {
        const p = db.prepare('SELECT subjectName, category, name FROM papers WHERE id = ?').get(paperId);
        if (!p) return null;
        const dir = path.join(outDir, p.subjectName, p.category || '');
        if (!fs.existsSync(dir)) return null;
        const clean = String(p.name ?? `paper-${paperId}`).replace(/[/\\:*?"<>|]/g, '_');
        const pdf = path.join(dir, clean + '.pdf');
        return fs.existsSync(pdf) ? pdf : null;
      };
      // 申论/综应随机抽一题（连给定材料一起返回）：供「申论写作工位」用。
      // 不走 /api/practice —— 那边会按材料组整组返回，容易变成固定两道题。
      // 考后报告 AI 建议：读本次各模块数据，给总评 + 补强方向 + 3 条建议（输出 ≤200 字，成本极低）
      if (pathname === '/api/ai/report' && req.method === 'POST') {
        let body = '';
        body = await readBody(req);
        let payload = {};
        try { payload = JSON.parse(body || '{}') || {}; } catch { return err(res, 400, '请求体不是合法 JSON'); }
        const mods = Array.isArray(payload.modules) ? payload.modules.slice(0, 8) : [];
        if (!mods.length) return json(res, 200, { ok: false, notice: '没有模块数据' });
        const agent = getAgent('xingce-explainer');
        if (!agent || !agent.api_key) return json(res, 200, { ok: false, notice: '未配置 AI api_key' });
        const lines2 = mods.map((m) => `- ${m.chapter}：${m.total} 题，对 ${m.correct}，均速 ${m.avgSec} 秒`).join('\n');
        const prompt = `你是行测教练。学员刚做完一套题，数据如下：\n${lines2}\n整体正确率 ${payload.rate || 0}%，总用时 ${payload.minutes || 0} 分钟。\n\n请用纯文本给一份简短报告（总长≤200字，不要 Markdown 标题、不要分点符号）：\n① 一句话总评；② 最该补的 1 个模块和理由（结合均速与正确率）；③ 3 条可执行建议（每条≤30字，用「1) 2) 3)」）；④ 最后一行写：建议下一步：【模块名】练 15 题。\n只基于给定数据，不要编造。`;
        try {
          if (payload.stream) {
            const sse = startSSE(res);
            const ac = new AbortController();
            res.on('close', () => { if (!res.writableEnded) ac.abort(); });
            const r = await callAgentStream(agent, prompt, { feature: 'report', signal: ac.signal }, (t) => sse.send('delta', { t }));
            if (r.error) sse.send('error', { ok: false, notice: r.error });
            else sse.send('done', { ok: true, content: String(r.content || '').trim() });
            sse.end();
            return;
          }
          const r = await callAgent(agent, prompt, { feature: 'report' });
          if (r.error) return json(res, 200, { ok: false, notice: r.error });
          return json(res, 200, { ok: true, content: String(r.content || '').trim() });
        } catch (e) {
          return json(res, 200, { ok: false, notice: e.message });
        }
      }
      // 学习时长估算：有 cost_ms 用真实耗时；老记录没记耗时则按每题 45 秒估算
      // 舒适区检测：最近 100 次作答里，是否过度集中在已掌握模块（0 token）
      if (pathname === '/api/records/comfort' && req.method === 'GET') {
        try {
          const rows = pdb.prepare(`
            SELECT chapter, is_correct FROM practice_records
            WHERE chapter IS NOT NULL AND chapter != '' AND is_correct IS NOT NULL
            ORDER BY id DESC LIMIT 100
          `).all();
          const by = new Map();
          for (const r of rows) {
            const e = by.get(r.chapter) || { n: 0, ok: 0 };
            e.n += 1;
            if (Number(r.is_correct) === 1) e.ok += 1;
            by.set(r.chapter, e);
          }
          const total = rows.length;
          let top = null;
          for (const [chapter, e] of by) {
            if (!top || e.n > top.n) top = { chapter, ...e };
          }
          if (!top || total < 25) return json(res, 200, { comfort: false, total, notice: '样本不足（≥25 次作答后可判断）' });
          const share = top.n / total;
          const rate = top.n ? top.ok / top.n : 0;
          const comfort = share >= 0.55 && rate >= 0.75;
          return json(res, 200, {
            comfort, total,
            module: top.chapter,
            share: Math.round(share * 100),
            rate: Math.round(rate * 100),
            suggestion: comfort
              ? `你最近 ${Math.round(share * 100)}% 的题都在「${top.chapter}」（正确率 ${Math.round(rate * 100)}%）——在舒适区里正确率涨不动。换到正确率最低的模块，或做一次交错练习。`
              : '',
          });
        } catch (e) {
          return json(res, 200, { comfort: false, notice: e.message });
        }
      }
      // 学习时长 / 打卡：按天统计做题耗时与题数（0 token）
      const studyMinutes = (row) => {
        const ms = Number(row.ms) || 0;
        const n2 = Number(row.n) || 0;
        if (!n2) return 0;
        const per = ms / n2;
        // 单题耗时合理区间（8 秒~10 分钟）才用真实值，否则按每题 45 秒估算
        if (per >= 8000 && per <= 600000) return Math.round(ms / 60000);
        return Math.round(n2 * 0.75);
      };
      if (pathname === '/api/records/study' && req.method === 'GET') {
        const days = Math.min(Math.max(Number(url.searchParams.get('days') || 7), 1), 60);
        const rows = pdb.prepare(`
          SELECT substr(created_at, 1, 10) AS day,
                 COUNT(*) n,
                 COALESCE(SUM(cost_ms), 0) ms,
                 SUM(CASE WHEN is_correct = 1 THEN 1 ELSE 0 END) ok
          FROM practice_records
          WHERE created_at IS NOT NULL AND created_at >= date('now', ?)
          GROUP BY day ORDER BY day DESC
        `).all('-' + days + ' days');
        const today = new Date().toISOString().slice(0, 10);
        const todayRow = rows.find((r) => r.day === today) || { n: 0, ms: 0, ok: 0 };
        // 连续打卡天数（从今天往前，允许今天还没做）
        const daySet = new Set(rows.map((r) => r.day));
        let streak = 0;
        const d = new Date();
        if (!daySet.has(today)) d.setDate(d.getDate() - 1);
        for (;;) {
          const key = d.toISOString().slice(0, 10);
          if (!daySet.has(key)) break;
          streak++;
          d.setDate(d.getDate() - 1);
          if (streak > 400) break;
        }
        return json(res, 200, {
          today: { date: today, count: Number(todayRow.n), minutes: studyMinutes(todayRow), correct: Number(todayRow.ok) },
          streak,
          days: rows.map((r) => ({ date: r.day, count: Number(r.n), minutes: studyMinutes(r), correct: Number(r.ok) })),
        });
      }
      // 能力画像（0 token）：按模块统计历史做题数与正确率
      if (pathname === '/api/records/radar' && req.method === 'GET') {
        const rows = pdb.prepare(`
          SELECT chapter, COUNT(*) n, SUM(CASE WHEN is_correct = 1 THEN 1 ELSE 0 END) ok,
                 AVG(cost_ms) avg_ms
          FROM practice_records
          WHERE chapter IS NOT NULL AND chapter != '' AND is_correct IS NOT NULL
            AND chapter NOT LIKE '%切块%' AND chapter NOT LIKE '%·%'
          GROUP BY chapter ORDER BY n DESC LIMIT 12
        `).all();
        return json(res, 200, {
          modules: rows.map((r) => ({
            chapter: r.chapter,
            total: Number(r.n),
            correct: Number(r.ok),
            rate: Number(r.n) ? Math.round((Number(r.ok) / Number(r.n)) * 100) : 0,
            avgSec: Math.round((Number(r.avg_ms) || 0) / 1000),
          })),
        });
      }
      // 只列式·AI 出新题：现场生成一道全新资料分析题（材料 + 4 个算式）
      if (pathname === '/api/ai/formula-generate' && req.method === 'POST') {
        let body = '';
        body = await readBody(req);
        let payload = {};
        try { payload = JSON.parse(body || '{}') || {}; } catch { return err(res, 400, '请求体不是合法 JSON'); }
        const agent = getAgent('xingce-explainer');
        if (!agent || !agent.api_key) return json(res, 200, { ok: false, notice: '未配置 AI api_key' });
        try {
          const r = await callAgent(agent, formulaGenPrompt({ topic: payload.topic || '任意统计公报风格', difficulty: payload.difficulty || '中等' }), { feature: 'formula-gen' });
          if (r.error) return json(res, 200, { ok: false, notice: r.error });
          const j = extractJsonLoose ? extractJsonLoose(r.content) : null;
          let obj = j;
          if (!obj) {
            const s = String(r.content || '');
            const i0 = s.indexOf('{');
            const i1 = s.lastIndexOf('}');
            if (i0 >= 0 && i1 > i0) { try { obj = JSON.parse(s.slice(i0, i1 + 1)); } catch { obj = null; } }
          }
          if (!obj || !Array.isArray(obj.options) || obj.options.length < 2) return json(res, 200, { ok: false, notice: '生成结果无法解析' });
          return json(res, 200, {
            ok: true,
            material: String(obj.material || ''),
            stem: String(obj.stem || ''),
            options: obj.options.slice(0, 4).map((o) => String(o).replace(/^[A-D][.、．]\s*/, '')),
            answer_index: Math.max(0, Math.min(3, Number(obj.answer_index) || 0)),
            note: String(obj.note || ''),
          });
        } catch (e) {
          return json(res, 200, { ok: false, notice: e.message });
        }
      }
      // 资料分析「只列式不算」：把选择题变成「选对算式」，练的是列式与找数，不是硬算（生成一次永久缓存）
      if (pathname === '/api/ai/formula-drill' && req.method === 'POST') {
        let body = '';
        body = await readBody(req);
        let payload = {};
        try { payload = JSON.parse(body || '{}') || {}; } catch { return err(res, 400, '请求体不是合法 JSON'); }
        const qid = String(payload.questionId || '').trim();
        const content = fixQuestionText(String(payload.content || '').trim().slice(0, 1600), payload.questionId);
        const material = inlineFormulaImages(String(payload.material || '').trim().slice(0, 3000), formulaLookup);
        const options = Array.isArray(payload.options) ? payload.options.map((o) => String(o)).slice(0, 6) : [];
        if (!content) return err(res, 400, '缺少题干');
        try {
          pdb.exec('CREATE TABLE IF NOT EXISTS formula_drills (key TEXT PRIMARY KEY, data TEXT, created_at TEXT)');
          if (qid) {
            const hit = pdb.prepare('SELECT data FROM formula_drills WHERE key = ?').get(qid);
            if (hit) { try { return json(res, 200, { ok: true, ...JSON.parse(hit.data), cached: true }); } catch { /* 缓存坏了重建 */ } }
          }
          const agent = getAgent('xingce-explainer');
          if (!agent || !agent.api_key) return json(res, 200, { ok: false, notice: '未配置 AI api_key' });
          const prompt = `你是资料分析命题人。下面是一道资料分析题。请把"算出答案"改造成"选出正确算式"：给出 4 个计算式选项，只有 1 个是正确列式（其余是典型错式：漏了基期、分子分母颠倒、增长率用错、单位/百分数混淆）。

【材料（节选）】
${material || '（见题干）'}

【题目】
${content}
${options.length ? `【原选项】\n${options.join(' / ')}` : ''}

只输出 JSON：
{"stem":"这道题要求计算什么（≤30字）","options":["(现期量)/(1+增长率)","...四个算式，不带 A/B 前缀"],"answer_index":0,"note":"关键：先算基期量，再..."} 
要求：算式用文字/符号混写（如 基期量=现期量÷(1+增长率)、1234÷(1+5.6%)），不要求算出数值；4 个选项必须互不相同。`;
          const r = await callAgent(agent, prompt, { feature: 'formula-drill' });
          if (r.error) return json(res, 200, { ok: false, notice: r.error });
          const s = String(r.content || '');
          const i0 = s.indexOf('{');
          const j0 = s.lastIndexOf('}');
          let j = null;
          if (i0 >= 0 && j0 > i0) { try { j = JSON.parse(s.slice(i0, j0 + 1)); } catch { j = null; } }
          if (!j || !Array.isArray(j.options) || j.options.length < 2) return json(res, 200, { ok: false, notice: '算式生成失败' });
          const data = {
            stem: String(j.stem || ''),
            options: j.options.slice(0, 4).map((o) => String(o).replace(/^[A-D][.、．]\s*/, '')),
            answer_index: Math.max(0, Math.min(3, Number(j.answer_index) || 0)),
            note: String(j.note || ''),
          };
          if (qid) { try { pdb.prepare("INSERT OR REPLACE INTO formula_drills (key, data, created_at) VALUES (?,?,datetime('now'))").run(qid, JSON.stringify(data)); } catch (e) { console.error('[formula-drills] 缓存写入失败:', e.message); } }
          return json(res, 200, { ok: true, ...data, cached: false });
        } catch (e) {
          return json(res, 200, { ok: false, notice: e.message });
        }
      }
      // 申论关键词微练：只让用户圈 5 个关键词，AI 对照材料/作答要求判命中与遗漏（短输入，便宜）
      if (pathname === '/api/ai/keyword-check' && req.method === 'POST') {
        let body = '';
        body = await readBody(req);
        let payload = {};
        try { payload = JSON.parse(body || '{}') || {}; } catch { return err(res, 400, '请求体不是合法 JSON'); }
        const keywords = (Array.isArray(payload.keywords) ? payload.keywords : []).map((k) => String(k || '').trim()).filter(Boolean).slice(0, 8);
        const question = fixQuestionText(String(payload.question || '').trim().slice(0, 800), payload.questionId);
        const material = inlineFormulaImages(String(payload.material || '').trim().slice(0, 4000), formulaLookup);
        if (!keywords.length) return err(res, 400, '请先写至少 1 个关键词');
        if (!question) return err(res, 400, '缺少作答要求');
        const agent = getAgent('shenlun-grader');
        if (!agent || !agent.api_key) return json(res, 200, { ok: false, notice: '申论批改 AI 未配置 api_key' });
        const prompt = `你是申论阅卷人。给定材料与作答要求，学员只提取了关键词（没写答案），请判断他抓得准不准。

【给定材料（节选）】
${material || '（无材料）'}

【作答要求】
${question}

【学员的关键词】
${keywords.map((k, i) => `${i + 1}. ${k}`).join('\n')}

只输出 JSON：
{"hit":["命中的关键词"],"miss":["应该抓但漏掉的关键词（给 2-4 个）"],"irrelevant":["与采分点无关的关键词"],"score":1到5的整数,"advice":"一句改进建议（≤40字）"}
判断标准：关键词必须能在材料中找到依据，且对应作答要求的任务（如"归纳问题"就抓问题表现，"提对策"就抓做法）。`;
        try {
          const r = await callAgent(agent, prompt, { feature: 'keyword-check' });
          if (r.error) return json(res, 200, { ok: false, notice: r.error });
          const s = String(r.content || '');
          const i0 = s.indexOf('{');
          const j0 = s.lastIndexOf('}');
          let j = null;
          if (i0 >= 0 && j0 > i0) { try { j = JSON.parse(s.slice(i0, j0 + 1)); } catch { j = null; } }
          if (!j) return json(res, 200, { ok: false, notice: '评审结果无法解析' });
          return json(res, 200, {
            ok: true,
            hit: Array.isArray(j.hit) ? j.hit.slice(0, 8) : [],
            miss: Array.isArray(j.miss) ? j.miss.slice(0, 6) : [],
            irrelevant: Array.isArray(j.irrelevant) ? j.irrelevant.slice(0, 6) : [],
            score: Number(j.score) || 0,
            advice: String(j.advice || ''),
          });
        } catch (e) {
          return json(res, 200, { ok: false, notice: e.message });
        }
      }
      // AI 追问式复盘：先出 3 个追问，再对用户的回答做判定（两次短调用）
      if (pathname === '/api/ai/socratic' && req.method === 'POST') {
        let body = '';
        body = await readBody(req);
        let payload = {};
        try { payload = JSON.parse(body || '{}') || {}; } catch { return err(res, 400, '请求体不是合法 JSON'); }
        const mode = String(payload.mode || 'questions');
        const question = String(payload.question || '').trim().slice(0, 900);
        const correct = String(payload.answer || '').trim().slice(0, 400);
        if (!question) return err(res, 400, '缺少题目内容');
        const agent = getAgent('xingce-explainer');
        if (!agent || !agent.api_key) return json(res, 200, { ok: false, notice: '未配置 AI api_key' });
        try {
          if (mode === 'questions') {
            const prompt = `你是行测教练。学员刚做完这道题（正确答案：${correct}），现在不要给解析，而是用 3 个递进的问题引导他自己想明白。

【题目】
${question}

要求：3 个问题由浅入深——①考什么 ②关键一步是什么 ③换个条件还会不会。每个问题≤30字，不给答案。
只输出 JSON：{"questions":["问题1","问题2","问题3"]}`;
            const r = await callAgent(agent, prompt, { feature: 'socratic' });
            if (r.error) return json(res, 200, { ok: false, notice: r.error });
            const s = String(r.content || '');
            const i0 = s.indexOf('{');
            const j0 = s.lastIndexOf('}');
            let j = null;
            if (i0 >= 0 && j0 > i0) { try { j = JSON.parse(s.slice(i0, j0 + 1)); } catch { j = null; } }
            const list = (j && Array.isArray(j.questions)) ? j.questions.slice(0, 3) : [];
            if (!list.length) return json(res, 200, { ok: false, notice: '追问生成失败' });
            return json(res, 200, { ok: true, questions: list });
          }
          // judge
          const answers = (Array.isArray(payload.answers) ? payload.answers : []).map((a) => String(a || '').slice(0, 300));
          const asked = (Array.isArray(payload.questions) ? payload.questions : []).map((q) => String(q || '').slice(0, 200));
          const prompt = `你是行测教练。学员对 3 个追问的回答如下，请判定他是否真的理解，并给一句关键纠正。

【题目】${question}
【正确方向】${correct}
【追问与回答】
${asked.map((q, i) => `${i + 1}) ${q}\n   答：${answers[i] || '（没答）'}`).join('\n')}

只输出 JSON：{"verdict":"理解为 掌握/半懂/没懂 之一","score":1到5,"correction":"一句话点出他漏掉的关键（≤50字）"}`;
          const r = await callAgent(agent, prompt, { feature: 'socratic' });
          if (r.error) return json(res, 200, { ok: false, notice: r.error });
          const s = String(r.content || '');
          const i0 = s.indexOf('{');
          const j0 = s.lastIndexOf('}');
          let j = null;
          if (i0 >= 0 && j0 > i0) { try { j = JSON.parse(s.slice(i0, j0 + 1)); } catch { j = null; } }
          if (!j) return json(res, 200, { ok: false, notice: '判定结果无法解析' });
          return json(res, 200, { ok: true, verdict: String(j.verdict || ''), score: Number(j.score) || 0, correction: String(j.correction || '') });
        } catch (e) {
          return json(res, 200, { ok: false, notice: e.message });
        }
      }
      // 反向出题：用户自己改/编一道变式题，AI 只判断「这题成立吗」（短输出，便宜）
      if (pathname === '/api/ai/reverse-check' && req.method === 'POST') {
        let body = '';
        body = await readBody(req);
        let payload = {};
        try { payload = JSON.parse(body || '{}') || {}; } catch { return err(res, 400, '请求体不是合法 JSON'); }
        const original = String(payload.original || '').slice(0, 800);
        const mine = String(payload.mine || '').slice(0, 1200);
        if (!mine.trim()) return err(res, 400, '缺少你出的题');
        const agent = getAgent('xingce-explainer');
        if (!agent || !agent.api_key) return json(res, 200, { ok: false, notice: '未配置 AI api_key' });
        const prompt = `你是行测命题审题人。学员照着原题自己改编了一道题，请判断这道题是否成立。

【原题】
${original}

【学员改编的题】
${mine}

请只输出 JSON（不要解释文字）：
{"pass": true/false,
 "issues": ["问题1","问题2"],           // 若不成立，指出具体问题（题干信息不足/答案不唯一/选项重复/单位矛盾等）
 "answer": "你认为的正确答案（字母）或空",
 "hint": "一句话改进建议（≤40字）"}
判断标准：①题干信息是否足以推出唯一答案；②选项是否互斥且有一个正确；③有没有照抄原题数字。`;
        try {
          const r = await callAgent(agent, prompt, { feature: 'reverse-check' });
          if (r.error) return json(res, 200, { ok: false, notice: r.error });
          const s = String(r.content || '');
          const i0 = s.indexOf('{');
          const j0 = s.lastIndexOf('}');
          let j = null;
          if (i0 >= 0 && j0 > i0) { try { j = JSON.parse(s.slice(i0, j0 + 1)); } catch { j = null; } }
          if (!j) return json(res, 200, { ok: false, notice: '评审结果无法解析，请重试' });
          return json(res, 200, { ok: true, pass: j.pass === true, issues: Array.isArray(j.issues) ? j.issues.slice(0, 5) : [], answer: String(j.answer || ''), hint: String(j.hint || '') });
        } catch (e) {
          return json(res, 200, { ok: false, notice: e.message });
        }
      }
      // 数据备份导出：做题记录 / 收藏 / 笔记 / 申论答案（不含自定义题库图片，体积可控）
      if (pathname === '/api/backup/export' && req.method === 'GET') {
        try {
          const safe = (sql) => { try { return pdb.prepare(sql).all(); } catch { return []; } };
          const light = url.searchParams.get('light') === '1';
          const data = {
            app: 'kaogong-quiz',
            version: 2,
            exportedAt: new Date().toISOString(),
            counts: {},
            records: safe('SELECT question_id, paper_id, subject, chapter, question_type, selected, is_correct, cost_ms, group_key, sub_key, reason, created_at FROM practice_records'),
            favorites: safe('SELECT question_id, subject, chapter, group_key, sub_key, created_at FROM favorites'),
            notes: safe('SELECT question_id, subject, chapter, note, created_at, updated_at FROM notes'),
            shenlun: safe('SELECT question_id, score_points, structure, keywords, pitfalls, outline, model, created_at FROM shenlun_answers'),
            customBatches: light ? [] : safe('SELECT * FROM custom_batches'),
            customQuestions: light ? [] : safe('SELECT * FROM custom_questions'),
            doubts: safe('SELECT * FROM doubts'),
            distills: safe('SELECT * FROM question_distill'),
            aiQuestions: safe('SELECT * FROM ai_point_questions'),
            aiDaily: safe('SELECT * FROM ai_daily'),
            aiCards: safe('SELECT * FROM ai_cards'),
            aiShenlun: safe('SELECT * FROM ai_shenlun_papers'),
          };
          if (light) data.light = true;
          data.counts = {
            records: data.records.length,
            favorites: data.favorites.length,
            notes: data.notes.length,
            shenlun: data.shenlun.length,
            customBatches: data.customBatches.length,
            customQuestions: data.customQuestions.length,
            doubts: data.doubts.length,
            distills: data.distills.length,
            aiQuestions: data.aiQuestions.length,
            aiDaily: data.aiDaily.length,
            aiCards: data.aiCards.length,
            aiShenlun: data.aiShenlun.length,
          };
          return json(res, 200, data);
        } catch (e) {
          return json(res, 200, { error: '导出失败：' + e.message });
        }
      }
      // 数据备份导入（合并去重，不覆盖已有数据）
      if (pathname === '/api/backup/import' && req.method === 'POST') {
        let body = '';
        body = await readBody(req);
        let data = null;
        try { data = JSON.parse(body || '{}'); } catch { return err(res, 400, '请求体不是合法 JSON'); }
        if (!data || data.app !== 'kaogong-quiz') return err(res, 400, '不是本 App 的备份文件');
        const result = { records: 0, favorites: 0, notes: 0, shenlun: 0, customBatches: 0, customQuestions: 0, doubts: 0, distills: 0, aiQuestions: 0, aiDaily: 0, aiCards: 0, aiShenlun: 0, skipped: 0 };
        const run = (fn) => { try { fn(); return true; } catch { return false; } };
        try {
          pdb.exec('BEGIN');
          for (const r of data.records || []) {
            const dup = pdb.prepare('SELECT 1 FROM practice_records WHERE question_id = ? AND created_at = ? LIMIT 1').get(r.question_id, r.created_at);
            if (dup) { result.skipped++; continue; }
            const ok = run(() => pdb.prepare(`INSERT INTO practice_records
              (question_id, paper_id, subject, chapter, question_type, selected, is_correct, cost_ms, group_key, sub_key, reason, created_at)
              VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(r.question_id, r.paper_id ?? null, r.subject ?? null, r.chapter ?? null,
              r.question_type ?? null, r.selected ?? null, r.is_correct ?? null, r.cost_ms ?? null, r.group_key ?? null,
              r.sub_key ?? null, r.reason ?? '', r.created_at || new Date().toISOString().slice(0, 19).replace('T', ' ')));
            if (ok) result.records++; else result.skipped++;
          }
          for (const f of data.favorites || []) {
            const ok = run(() => pdb.prepare('INSERT OR IGNORE INTO favorites (question_id, subject, chapter, group_key, sub_key, created_at) VALUES (?,?,?,?,?,?)')
              .run(f.question_id, f.subject ?? null, f.chapter ?? null, f.group_key ?? null, f.sub_key ?? null, f.created_at ?? null));
            if (ok) result.favorites++; else result.skipped++;
          }
          for (const n of data.notes || []) {
            const ok = run(() => pdb.prepare('INSERT OR IGNORE INTO notes (question_id, subject, chapter, note, created_at, updated_at) VALUES (?,?,?,?,?,?)')
              .run(n.question_id, n.subject ?? null, n.chapter ?? null, n.note ?? '', n.created_at ?? null, n.updated_at ?? null));
            if (ok) result.notes++; else result.skipped++;
          }
          for (const s of data.shenlun || []) {
            const ok = run(() => pdb.prepare(`INSERT OR REPLACE INTO shenlun_answers
              (question_id, score_points, structure, keywords, pitfalls, outline, model, created_at) VALUES (?,?,?,?,?,?,?,?)`)
              .run(s.question_id, s.score_points, s.structure ?? '', s.keywords ?? '[]', s.pitfalls ?? '[]', s.outline ?? '', s.model ?? 'import', s.created_at ?? null));
            if (ok) result.shenlun++; else result.skipped++;
          }
          // ---- 自定义题库 / 疑点 / 考点蒸馏：批次名判重 + id 重映射 ----
          const batchIdMap = new Map();
          for (const b of data.customBatches || []) {
            try {
              const ex2 = pdb.prepare('SELECT id FROM custom_batches WHERE name = ? LIMIT 1').get(String(b.name || ''));
              if (ex2) { batchIdMap.set(b.id, ex2.id); continue; }
              const info = pdb.prepare('INSERT INTO custom_batches (name, subject) VALUES (?, ?)').run(String(b.name || '导入批次'), String(b.subject || '自定义'));
              batchIdMap.set(b.id, Number(info.lastInsertRowid));
              result.customBatches++;
            } catch { result.skipped++; }
          }
          // App 备份里的 options/images 是数组（本地规范），DB 里存 JSON 文本 → 统一 JSON.stringify
          const jtxt = (v) => { if (Array.isArray(v)) return JSON.stringify(v); if (typeof v === 'string' && v.trim()) return v; return '[]'; };
          for (const q of data.customQuestions || []) {
            try {
              const nb = batchIdMap.get(q.batch_id);
              if (!nb) { result.skipped++; continue; }
              const dup = pdb.prepare('SELECT 1 FROM custom_questions WHERE batch_id = ? AND prompt = ? LIMIT 1').get(nb, String(q.prompt || ''));
              if (dup) { result.skipped++; continue; }
              pdb.prepare('INSERT INTO custom_questions (batch_id, prompt, material, options, answer, answer_index, analysis, images, material_id, category, sub) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
                .run(nb, String(q.prompt || ''), String(q.material || ''), jtxt(q.options), String(q.answer || ''), q.answer_index == null ? -1 : q.answer_index, String(q.analysis || ''), jtxt(q.images), String(q.material_id || ''), String(q.category || ''), String(q.sub || ''));
              result.customQuestions++;
            } catch { result.skipped++; }
          }
          for (const d of data.doubts || []) {
            try {
              pdb.prepare('INSERT OR REPLACE INTO doubts (question_id, subject, chapter, reason, created_at) VALUES (?,?,?,?,?)')
                .run(String(d.question_id), String(d.subject || ''), String(d.chapter || ''), String(d.reason || ''), d.created_at || null);
              result.doubts++;
            } catch { result.skipped++; }
          }
          for (const x of data.distills || []) {
            try {
              pdb.prepare('INSERT OR REPLACE INTO question_distill (question_id, subject, category, point_l1, point_l2, point_l3, detail, ask_model, reasoning, fast_method, traps, boundary, doubt, model, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
                .run(x.question_id, x.subject || '', x.category || '', x.point_l1 || '', x.point_l2 || '', x.point_l3 || '', x.detail || '', x.ask_model || '', x.reasoning || '', x.fast_method || '', x.traps || '', x.boundary || '', x.doubt || '', x.model || 'import', x.created_at || null);
              result.distills++;
            } catch { result.skipped++; }
          }
          // ---- AI 题池 / 时政 / 一页纸 / 申论 AI 卷（2026-12-16 补齐）----
          try { ensureAiQuestionCols(); } catch { /* ignore */ }
          for (const q of data.aiQuestions || []) {
            try {
              if (q.id != null && pdb.prepare('SELECT 1 FROM ai_point_questions WHERE id = ?').get(q.id)) { result.skipped++; continue; }
              pdb.prepare(`INSERT INTO ai_point_questions (id, batch_id, point, material, prompt, options, answer_index, analysis, source_title, source_url, created_at, kind, source, agent, verified) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
                .run(q.id ?? null, q.batch_id ?? null, q.point ?? '', q.material ?? '', q.prompt ?? '', q.options ?? '[]', q.answer_index ?? 0, q.analysis ?? '', q.source_title ?? '', q.source_url ?? '', q.created_at ?? null, q.kind || 'point', q.source || 'import', q.agent || '', q.verified ?? 1);
              result.aiQuestions++;
            } catch { result.skipped++; }
          }
          for (const d of data.aiDaily || []) {
            try {
              if (d.id != null && pdb.prepare('SELECT 1 FROM ai_daily WHERE id = ?').get(d.id)) { result.skipped++; continue; }
              pdb.prepare('INSERT INTO ai_daily (id, kind, title, tag, body, insight, quiz, created_at) VALUES (?,?,?,?,?,?,?,?)')
                .run(d.id ?? null, d.kind ?? '', d.title ?? '', d.tag ?? '', d.body ?? '', d.insight ?? '', d.quiz ?? '[]', d.created_at ?? null);
              result.aiDaily++;
            } catch { result.skipped++; }
          }
          for (const c of data.aiCards || []) {
            try {
              pdb.prepare('INSERT OR REPLACE INTO ai_cards (module, cards, created_at) VALUES (?,?,?)').run(c.module ?? '', c.cards ?? '[]', c.created_at ?? null);
              result.aiCards++;
            } catch { result.skipped++; }
          }
          for (const p2 of data.aiShenlun || []) {
            try {
              if (p2.id != null && pdb.prepare('SELECT 1 FROM ai_shenlun_papers WHERE id = ?').get(p2.id)) { result.skipped++; continue; }
              pdb.prepare('INSERT INTO ai_shenlun_papers (id, title, topic, materials, questions, created_at) VALUES (?,?,?,?,?,?)')
                .run(p2.id ?? null, p2.title ?? '', p2.topic ?? '', p2.materials ?? '[]', p2.questions ?? '[]', p2.created_at ?? null);
              result.aiShenlun++;
            } catch { result.skipped++; }
          }
          pdb.exec('COMMIT');
          return json(res, 200, { ok: true, ...result });
        } catch (e) {
          try { pdb.exec('ROLLBACK'); } catch { /* 忽略 */ }
          return json(res, 200, { ok: false, notice: '导入失败：' + e.message, ...result });
        }
      }
      // 变式训练：基于一道题生成 2-4 道同考点变式（改数字/条件/问法，不换方法），结果缓存
      if (pathname === '/api/ai/variant' && req.method === 'POST') {
        let body = '';
        body = await readBody(req);
        let payload = {};
        try { payload = JSON.parse(body || '{}') || {}; } catch { return err(res, 400, '请求体不是合法 JSON'); }
        const qid = String(payload.questionId || '').trim();
        const n = Math.min(Math.max(Number(payload.count || 3), 1), 4);
        const qd = payload.questionData || {};
        const content = String(qd.content || '').trim();
        if (!content) return err(res, 400, '缺少题面（questionData.content）');
        const cacheKey = `${qid}|${n}`;
        try {
          const hit = pdb.prepare('SELECT questions FROM variants WHERE key = ?').get(cacheKey);
          if (hit) { try { return json(res, 200, { ok: true, questions: JSON.parse(hit.questions), cached: true }); } catch { /* 缓存坏了重生成 */ } }
        } catch { /* 表可能还没建 */ }
        const agent = getAgent('xingce-explainer') || getAgent('custom-question-parser');
        if (!agent || !agent.api_key) return json(res, 200, { ok: false, notice: '未配置 AI api_key' });
        const optTxt = Array.isArray(qd.options) ? qd.options.map((o, i) => `${'ABCDEFGH'[i]}. ${String(o).replace(/^[A-H][.、．]\s*/, '')}`).join('\n') : '';
        const prompt = `你是行测命题人。请基于下面这道原题，出 ${n} 道「同考点变式题」：只改变数字、条件或问法，不改变考查方法与解题思路。

【原题】
${content.slice(0, 800)}
${optTxt ? `【原选项】\n${optTxt}` : ''}
【原答案】${String(qd.answer || '')}

【输出要求】严格输出 JSON 数组，不要解释文字：
[{"prompt":"变式题干","options":["A. xxx","B. xxx","C. xxx","D. xxx"],"answer":"B","answer_index":1,"analysis":"简析（≤80字，点出关键一步）"}]
硬性要求：①每题必须自己算一遍，答案与 answer_index 一致；②变式之间难度有梯度（易→难）；③不要照抄原题数字。`;
        const r = await callAgent(agent, prompt, { feature: 'variant' });
        if (r.error) return json(res, 200, { ok: false, notice: r.error });
        const s = String(r.content || '');
        const i0 = s.indexOf('[');
        const j0 = s.lastIndexOf(']');
        let list = null;
        if (i0 >= 0 && j0 > i0) { try { list = JSON.parse(s.slice(i0, j0 + 1)); } catch { list = null; } }
        if (!Array.isArray(list) || !list.length) return json(res, 200, { ok: false, notice: '生成结果无法解析，请重试' });
        const LETTERS2 = 'ABCDEFGH';
        let questions = list.slice(0, n).map((x) => {
          const options = Array.isArray(x.options) ? x.options.map((o) => String(o)) : [];
          let ai = Number.isFinite(Number(x.answer_index)) ? Number(x.answer_index) : -1;
          if (ai < 0 && x.answer) {
            const t = String(x.answer).trim().toUpperCase().replace(/[^A-H]/g, '');
            ai = t ? LETTERS2.indexOf(t[0]) : -1;
          }
          return {
            prompt: String(x.prompt || '').trim(),
            options,
            answer: String(x.answer || (ai >= 0 ? LETTERS2[ai] : '')),
            answer_index: ai,
            analysis: String(x.analysis || ''),
          };
        }).filter((q) => q.prompt && q.options.length);
        if (!questions.length) return json(res, 200, { ok: false, notice: '生成的题目不完整' });
        try {
          pdb.exec('CREATE TABLE IF NOT EXISTS variants (key TEXT PRIMARY KEY, questions TEXT, created_at TEXT)');
          pdb.prepare('INSERT OR REPLACE INTO variants (key, questions, created_at) VALUES (?,?,datetime(\'now\'))').run(cacheKey, JSON.stringify(questions));
        } catch { /* 缓存失败不影响返回 */ }
        return json(res, 200, { ok: true, questions, cached: false });
      }
      // 速度-正确率四象限（0 token，用已有做题记录算）
      if (pathname === '/api/records/quadrant' && req.method === 'GET') {
        const FAST_MS = 90000;
        const rows = pdb.prepare('SELECT is_correct, cost_ms FROM practice_records WHERE is_correct IS NOT NULL AND cost_ms IS NOT NULL').all();
        const q = { fastRight: 0, fastWrong: 0, slowRight: 0, slowWrong: 0 };
        for (const r of rows) {
          const fast = Number(r.cost_ms) < FAST_MS;
          const ok = Number(r.is_correct) === 1;
          if (fast && ok) q.fastRight++;
          else if (fast && !ok) q.fastWrong++;
          else if (!fast && ok) q.slowRight++;
          else q.slowWrong++;
        }
        const total = rows.length;
        const advice = q.fastWrong > q.fastRight
          ? '快而错偏多：先放慢节奏，重点核对题干条件与单位'
          : q.slowRight > q.fastRight
            ? '慢而准偏多：方法已会，缺速度——建议用「速算训练」限时刷'
            : q.slowWrong > q.slowRight
              ? '又慢又错：这类题先回到知识点，别硬刷'
              : '结构健康：保持节奏，逐步压缩单题时间';
        return json(res, 200, { fastMs: FAST_MS, total, ...q, advice });
      }
      // 置信度标记：确定 / 拿不准 / 蒙的（更新该题最近一条记录；用于校准 & 自动疑点）
      if (pathname === '/api/records/confidence' && req.method === 'POST') {
        let cb = '';
        cb = await readBody(req);
        let cp = {};
        try { cp = JSON.parse(cb || '{}') || {}; } catch { return err(res, 400, '请求体不是合法 JSON'); }
        const cq = String(cp.questionId || '').trim();
        const cval = ['sure', 'unsure', 'guess'].includes(String(cp.confidence)) ? String(cp.confidence) : '';
        if (!cq || !cval) return err(res, 400, '缺少 questionId 或 confidence');
        const upd = pdb.prepare('UPDATE practice_records SET confidence = ? WHERE id = (SELECT id FROM practice_records WHERE question_id = ? ORDER BY id DESC LIMIT 1)').run(cval, cq);
        return json(res, 200, { ok: true, updated: upd.changes, confidence: cval });
      }
      // 校准统计：置信度 × 正确率（确定/拿不准/蒙的 各自做对率）
      if (pathname === '/api/records/calibration' && req.method === 'GET') {
        const rows = pdb.prepare("SELECT confidence, COUNT(*) n, SUM(CASE WHEN is_correct = 1 THEN 1 ELSE 0 END) correct FROM practice_records WHERE confidence <> '' AND is_correct IS NOT NULL GROUP BY confidence").all();
        const map = {};
        for (const r of rows) map[r.confidence] = { n: Number(r.n), correct: Number(r.correct), rate: r.n ? Math.round(Number(r.correct) / Number(r.n) * 100) : 0 };
        return json(res, 200, { calibration: map });
      }
      // 错题归因标记：把某题最近一条记录标上原因（计算错/看错题/知识点不会/蒙的）
      if (pathname === '/api/records/reason' && req.method === 'POST') {
        let body = '';
        body = await readBody(req);
        let payload = {};
        try { payload = JSON.parse(body || '{}') || {}; } catch { return err(res, 400, '请求体不是合法 JSON'); }
        const qid = String(payload.questionId || '').trim();
        const reason = String(payload.reason || '').trim().slice(0, 20);
        if (!qid) return err(res, 400, '缺少 questionId');
        const r = pdb.prepare('UPDATE practice_records SET reason = ? WHERE question_id = ?').run(reason, qid);
        return json(res, 200, { ok: true, updated: r.changes, reason });
      }
      // 归因统计（错题本顶部用）：按 reason 分组计数
      if (pathname === '/api/records/reasons' && req.method === 'GET') {
        const rows = pdb.prepare(`
          SELECT COALESCE(NULLIF(reason, ''), '') AS reason, COUNT(*) n
          FROM practice_records WHERE is_correct = 0 GROUP BY reason ORDER BY n DESC
        `).all();
        const slow = pdb.prepare('SELECT COUNT(*) n FROM practice_records WHERE cost_ms >= 180000').get().n;
        return json(res, 200, { reasons: rows.map((r) => ({ reason: r.reason || '未标注', n: Number(r.n) })), slow: Number(slow) });
      }
      // PDF 题本导入（本机 Umi-OCR 坐标切题；不调用 AI，不花 token；仅网页/桌面端可用）
      if (pathname === '/api/pdf/bank' && req.method === 'POST') {
        try {
          const rawBody = await readBody(req);
          let p = {};
          try { p = JSON.parse(rawBody || '{}') || {}; } catch { return err(res, 400, '请求体不是合法 JSON'); }
          const b64 = String(p.dataBase64 || '').replace(/^data:[^,]+,/, '');
          if (!b64) return err(res, 400, '缺少 PDF 文件内容');
          const name = String(p.name || p.filename || 'PDF题本').replace(/\.pdf$/i, '').trim().slice(0, 60) || 'PDF题本';
          const buf = Buffer.from(b64, 'base64');
          if (!buf.length) return err(res, 400, 'PDF 内容为空');
          const upDir = path.join(__dirname, '.build-env', 'pdf-ocr', 'uploads');
          fs.mkdirSync(upDir, { recursive: true });
          const pdfPath = path.join(upDir, 'upload-' + Date.now() + '.pdf');
          fs.writeFileSync(pdfPath, buf);
          const { spawn } = await import('node:child_process');
          const out = await new Promise((resolve) => {
            const cp = spawn(process.execPath, ['tools/pdf-to-bank.mjs', pdfPath, '--name=' + name, '--import'], { cwd: __dirname, windowsHide: true });
            let log = ''; let done = false;
            const timer = setTimeout(() => { if (!done) { done = true; try { cp.kill(); } catch { /* ignore */ } resolve({ ok: false, notice: '处理超时（15 分钟），可换小一点的 PDF 重试', log }); } }, 15 * 60 * 1000);
            cp.stdout.on('data', (d) => { log += d.toString('utf8'); });
            cp.stderr.on('data', (d) => { log += d.toString('utf8'); });
            cp.on('close', (code) => {
              if (done) return; done = true; clearTimeout(timer);
              const m = log.match(/批次\s*(\d+)，\s*(\d+)\s*题/);
              resolve({ ok: code === 0, code, log: log.slice(-4000), batchId: m ? Number(m[1]) : null, count: m ? Number(m[2]) : null });
            });
            cp.on('error', (e) => { if (done) return; done = true; clearTimeout(timer); resolve({ ok: false, notice: e.message, log }); });
          });
          if (!out.ok) return json(res, 200, { ok: false, notice: out.notice || '识别/导入失败（请确认 Umi-OCR 已安装并运行）', log: out.log || '' });
          return json(res, 200, out);
        } catch (e) { return json(res, 200, { ok: false, notice: 'PDF 导入失败：' + e.message }); }
      }
      // 错因复盘：近 N 天错题归因分布 + 模块 × 错因交叉 + 未归因
      if (pathname === '/api/records/review-report' && req.method === 'GET') {
        try {
          const days = Math.min(Math.max(Number(url.searchParams.get('days') || 30), 1), 365);
          const since = '-' + days + ' days';
          const rows = pdb.prepare("SELECT reason, chapter, cost_ms FROM practice_records WHERE is_correct = 0 AND created_at >= date('now', ?)").all(since);
          const NORM = { '知识点不会': '知识盲点', '看错题': '审题错' };
          const reasons = new Map();
          const modules = new Map();
          const combos = new Map();
          let labeled = 0, slow = 0;
          for (const r of rows) {
            const raw = String(r.reason || '').trim();
            const reason = raw ? (NORM[raw] || raw) : '未标注';
            reasons.set(reason, (reasons.get(reason) || 0) + 1);
            if (raw) labeled++;
            const mod = String(r.chapter || '未分类').trim() || '未分类';
            modules.set(mod, (modules.get(mod) || 0) + 1);
            if (raw) {
              const k = mod + '|' + reason;
              combos.set(k, (combos.get(k) || 0) + 1);
            }
            if (Number(r.cost_ms || 0) >= 180000) slow++;
          }
          const totalWrong = rows.length;
          return json(res, 200, {
            days, totalWrong, labeled, unlabeled: totalWrong - labeled,
            coverage: totalWrong ? Math.round((labeled / totalWrong) * 100) : 0,
            slow,
            reasons: [...reasons.entries()].map(([reason, c]) => ({ reason, n: c, pct: totalWrong ? Math.round((c / totalWrong) * 100) : 0 })).sort((a, b) => b.n - a.n),
            modules: [...modules.entries()].map(([mod, c]) => ({ module: mod, n: c })).sort((a, b) => b.n - a.n).slice(0, 8),
            combos: [...combos.entries()].map(([k, c]) => { const i = k.indexOf('|'); return { module: k.slice(0, i), reason: k.slice(i + 1), n: c }; }).sort((a, b) => b.n - a.n).slice(0, 8),
          });
        } catch (e) { return json(res, 200, { notice: e.message, totalWrong: 0, reasons: [], modules: [], combos: [] }); }
      }
      // 卡点题：单题耗时超过阈值（默认 3 分钟）的记录
      if (pathname === '/api/records/slow' && req.method === 'GET') {
        const minMs = Math.max(30000, Number(url.searchParams.get('minMs') || 180000));
        const limit = Math.min(Math.max(Number(url.searchParams.get('limit') || 30), 1), 100);
        const rows = pdb.prepare(`
          SELECT question_id, subject, chapter, is_correct, cost_ms, created_at
          FROM practice_records WHERE cost_ms >= ? ORDER BY cost_ms DESC LIMIT ?
        `).all(minMs, limit);
        return json(res, 200, { minMs, list: rows.map((r) => ({ questionId: r.question_id, subject: r.subject, chapter: r.chapter, correct: r.is_correct, costMs: r.cost_ms, time: r.created_at })) });
      }
      // 申论参考答案：批量导入（人工整理/外部来源），写入后与按需生成共用同一张表
      // 协议：{ answers: [{ questionId, scorePoints:[], structure?, keywords?:[], pitfalls?:[], outline?, source? }] }
      if (pathname === '/api/shenlun/answers/import' && req.method === 'POST') {
        let body = '';
        body = await readBody(req);
        let payload = {};
        try { payload = JSON.parse(body || '{}') || {}; } catch { return err(res, 400, '请求体不是合法 JSON'); }
        const list = Array.isArray(payload.answers) ? payload.answers : (Array.isArray(payload) ? payload : null);
        if (!list) return err(res, 400, '缺少 answers 数组');
        const up = pdb.prepare(`INSERT OR REPLACE INTO shenlun_answers
          (question_id, score_points, structure, keywords, pitfalls, outline, model, created_at)
          VALUES (?,?,?,?,?,?,?,datetime('now'))`);
        let ok = 0;
        const failed = [];
        for (const a of list) {
          const qid = Number(a && a.questionId);
          const pts = Array.isArray(a && a.scorePoints) ? a.scorePoints.filter((x) => String(x || '').trim()) : [];
          if (!qid || !pts.length) { failed.push({ questionId: a && a.questionId, reason: '缺少 questionId 或 scorePoints 为空' }); continue; }
          try {
            up.run(qid, JSON.stringify(pts), String(a.structure || ''), JSON.stringify(a.keywords || []),
              JSON.stringify(a.pitfalls || []), String(a.outline || ''), String(a.source || 'import'));
            ok++;
          } catch (e) { failed.push({ questionId: qid, reason: e.message }); }
        }
        return json(res, 200, { ok: true, imported: ok, failed: failed.slice(0, 20), total: list.length });
      }
      // 申论参考答案要点：按需生成（用户点一次才花钱，约 ¥0.008/题），生成后永久缓存
      if (pathname === '/api/shenlun/answer' && req.method === 'POST') {
        let body = '';
        body = await readBody(req);
        let qid = 0;
        try { qid = Number((JSON.parse(body || '{}') || {}).questionId) || 0; } catch { qid = 0; }
        if (!qid) return err(res, 400, '缺少 questionId');
        if (!qid) return err(res, 400, '缺少 questionId');
        try {
          const cachedRow = pdb.prepare('SELECT * FROM shenlun_answers WHERE question_id = ?').get(qid);
          const parse0 = (s, d) => { try { return JSON.parse(s); } catch { return d; } };
          if (cachedRow) {
            return json(res, 200, {
              found: true, cached: true,
              scorePoints: parse0(cachedRow.score_points, []), structure: cachedRow.structure || '', logic: cachedRow.logic || '',
              keywords: parse0(cachedRow.keywords, []), pitfalls: parse0(cachedRow.pitfalls, []),
            });
          }
          const item = db.prepare("SELECT q.questionId, q.paperId, q.content FROM questions q WHERE q.questionId = ?").get(qid);
          if (!item) return json(res, 200, { found: false, notice: '题目不存在' });
          const blocks = mdb ? mdb.prepare('SELECT title, idx, text FROM materials WHERE paperId = ? ORDER BY idx').all(item.paperId) : [];
          const material = blocks.map((b) => `${b.title ? b.title + '\n' : ''}${b.text}`).join('\n\n').slice(0, 4500);
          if (!material.trim()) return json(res, 200, { found: false, notice: '该卷没有给定材料' });
          const agent = getAgent('shenlun-grader');
          if (!agent || !agent.api_key) return json(res, 200, { found: false, notice: '申论批改 AI 未配置 api_key' });
          const prompt = `你是申论阅卷组的教研员。请**【先梳理材料自身的行文逻辑，再据此组织答案】**——答案要点必须与材料的逻辑同构，而不是按"重要性"重新排序。

【给定材料】
${material}

【作答要求】
${String(item.content || '').slice(0, 1200)}

【工作步骤】
第一步 材料逻辑：判断材料怎么组织的（如「背景→问题→原因→对策」「总—分—总」「现象→影响→举措」「并列分述」「按主体分述」），并按段落顺序写出一条主线。
第二步 答案要点：**顺序必须与材料逻辑顺序一致**；每条要点标注来源段号，措辞尽量用材料原词（不改写成书面套话）。
第三步 自查：把要点按材料段落顺序重读一遍，是否呈现了材料自己的论证链条？有没有漏掉某一段的关键信息？

【输出要求】严格输出 JSON，不要任何解释文字：
{"logic":"材料逻辑主线（≤120字，如「背景→问题（设施/队伍/监管）→对策」）",
 "paragraphs":["第1段：一句话概括","第2段：…"],
 "scorePoints":["材料1：要点（≤40字，用原词）","材料2：…"],
 "structure":"答案结构说明（≤60字，说明为什么这样排）",
 "keywords":["阅卷必现关键词"],
 "pitfalls":["常见失分点"]}
硬性要求：①只使用材料中出现的事实与表述，不得编造数据或政策名称；②要点顺序 = 材料顺序；③4-8 条要点。`;
          const r = await callAgent(agent, prompt, { feature: 'shenlun-answer' });
          if (r.error) return json(res, 200, { found: false, notice: r.error });
          const s = String(r.content || '');
          const i0 = s.indexOf('{');
          const j0 = s.lastIndexOf('}');
          let ans = null;
          if (i0 >= 0 && j0 > i0) { try { ans = JSON.parse(s.slice(i0, j0 + 1)); } catch { ans = null; } }
          if (!ans || !Array.isArray(ans.scorePoints) || !ans.scorePoints.length) {
            return json(res, 200, { found: false, notice: '生成结果无法解析，请重试' });
          }
          const logicText = String(ans.logic || '') + (Array.isArray(ans.paragraphs) && ans.paragraphs.length ? '\n' + ans.paragraphs.join('\n') : '');
          pdb.prepare(`INSERT OR REPLACE INTO shenlun_answers (question_id, score_points, structure, keywords, pitfalls, outline, model, created_at, logic) VALUES (?,?,?,?,?,?,?,datetime('now'),?)`)
            .run(qid, JSON.stringify(ans.scorePoints), String(ans.structure || ''), JSON.stringify(ans.keywords || []), JSON.stringify(ans.pitfalls || []), String(ans.outline || ''), agent.model || '', logicText.trim());
          return json(res, 200, {
            found: true, cached: false,
            scorePoints: ans.scorePoints, structure: ans.structure || '',
            keywords: ans.keywords || [], pitfalls: ans.pitfalls || [],
            logic: String(ans.logic || ''), paragraphs: Array.isArray(ans.paragraphs) ? ans.paragraphs : [],
          });
        } catch (e) {
          return json(res, 200, { found: false, notice: '生成失败：' + e.message });
        }
      }
      // 申论参考答案要点（离线生成，存 practice.db.shenlun_answers）
      if (pathname === '/api/shenlun/answer' && req.method === 'GET') {
        const qid = Number(url.searchParams.get('questionId') || 0);
        if (!qid) return err(res, 400, '缺少 questionId');
        try {
          const r = pdb.prepare('SELECT * FROM shenlun_answers WHERE question_id = ?').get(qid);
          if (!r) return json(res, 200, { found: false });
          const parse = (s, d) => { try { return JSON.parse(s); } catch { return d; } };
          return json(res, 200, {
            found: true,
            scorePoints: parse(r.score_points, []),
            structure: r.structure || '',
            keywords: parse(r.keywords, []),
            pitfalls: parse(r.pitfalls, []),
            outline: r.outline || '',
            model: r.model || '',
          });
        } catch (e) {
          return json(res, 200, { found: false, notice: e.message });
        }
      }
      if (pathname === '/api/shenlun/random' && req.method === 'GET') {
        const subject = url.searchParams.get('subject') || '公务员·申论';
        const sub = url.searchParams.get('sub') || '';
        try {
          let ids = [];
          if (sub && sub !== '全部') {
            ids = pdb.prepare('SELECT qc.question_id AS id FROM question_categories qc WHERE qc.subject = ? AND qc.sub = ?')
              .all(subject, sub).map((r) => r.id);
          }
          let q = null;
          if (ids.length) {
            const pick = ids[Math.floor(Math.random() * ids.length)];
            q = db.prepare(`SELECT q.questionId, q.paperId, q.chapter, q.type, q.content, q.contentHtml
              FROM questions q WHERE q.questionId = ? LIMIT 1`).get(pick);
          } else {
            q = db.prepare(`SELECT q.questionId, q.paperId, q.chapter, q.type, q.content, q.contentHtml
              FROM questions q JOIN papers p ON p.id = q.paperId
              WHERE p.subjectName = ? ORDER BY RANDOM() LIMIT 1`).get(subject);
          }
          if (!q) return json(res, 200, { question: null, notice: '题库里没有符合条件的题目' });
          // 给定材料：materials.db 分块优先，其次 practice.db 整卷缓存
          let material = '';
          let blocks = [];
          if (mdb) {
            blocks = mdb.prepare('SELECT title, idx, text FROM materials WHERE paperId = ? ORDER BY idx').all(q.paperId);
            if (blocks.length) material = blocks.map((b) => `${b.title}\n${b.text}`).join('\n\n');
          }
          if (!material) {
            const cached = pdb.prepare('SELECT text FROM materials WHERE paper_id = ?').get(q.paperId);
            if (cached) material = cached.text;
          }
          const paper = db.prepare('SELECT name FROM papers WHERE id = ?').get(q.paperId);
          return json(res, 200, { question: { ...q, content: fixQuestionText(q.content, q.questionId) }, material: fixQuestionText(material, q.questionId), paperName: paper ? paper.name : '', materialBlocks: blocks.length });
        } catch (e) {
          return json(res, 200, { question: null, notice: '抽题失败：' + e.message });
        }
      }
      if (pathname === '/api/ai/material' && req.method === 'GET') {
        const paperId = Number(new URL(req.url, 'http://x').searchParams.get('paperId') || 0);
        if (!paperId) return err(res, 400, '缺少 paperId');
        // 新分块库优先（materials.db：材料1..N）
        if (mdb) {
          const blocks = mdb.prepare('SELECT title, idx, text FROM materials WHERE paperId = ? ORDER BY idx').all(paperId);
          if (blocks.length) {
            const text = blocks.map((b) => `${b.title}\n${b.text}`).join('\n\n');
            return json(res, 200, { text, blocks, cached: true, source: 'materials.db' });
          }
        }
        // 缓存命中（旧 practice.db 整卷）
        const cached = pdb.prepare('SELECT text, updated_at FROM materials WHERE paper_id = ?').get(paperId);
        if (cached) return json(res, 200, { text: cached.text, cached: true, updatedAt: cached.updated_at });
        // 未缓存 → 找 PDF 现场提取
        const pdf = findPdfForPaper(paperId);
        if (!pdf) return json(res, 200, { text: null, notice: '该试卷暂无 PDF（材料未采集），无法提取给定材料' });
        try {
          const text = await extractMaterialFromPdf(pdf);
          if (!text.trim()) return json(res, 200, { text: null, notice: '材料提取为空' });
          pdb.prepare('INSERT OR REPLACE INTO materials (paper_id, subject, name, text, pages) VALUES (?, ?, ?, ?, ?)')
            .run(paperId, db.prepare('SELECT subjectName FROM papers WHERE id = ?').get(paperId)?.subjectName || '', '', text, 0);
          return json(res, 200, { text, cached: false });
        } catch (e) {
          return json(res, 200, { text: null, notice: `材料提取失败：${e.message.slice(0, 80)}` });
        }
      }
      // 申论 AI 批改（真实调用申论批改 AI）
      // 数量关系 AI 命题：按题库真题风格生成新题（前端预览后决定是否存入自定义题库）
      if (pathname === '/api/ai/generate-quantity' && req.method === 'POST') {
        let body = '';
        body = await readBody(req);
        const { count = 5, difficulty = 'balanced', chapters = [] } = JSON.parse(body || '{}');
        const agent = getAgent('quantity-generator');
        if (!agent || !agent.api_key) {
          return json(res, 200, { notice: '数量关系命题 AI 未配置 api_key，请到「AI 设置」页填写后重试', questions: [] });
        }
        const n = Math.min(Math.max(Number(count) || 5, 1), 10);
        try {
          const samples = db.prepare(
            "SELECT q.content, q.options, q.answer FROM questions q JOIN papers p ON p.id = q.paperId " +
            "WHERE p.subjectName = '公务员·行测' AND q.chapter LIKE '%数量%' ORDER BY RANDOM() LIMIT 2"
          ).all();
          const r = await callAgent(agent, buildQuantityPrompt({ count: n, difficulty, chapters, samples }), { feature: 'quantity-gen' });
          if (r.error) return json(res, 200, { notice: r.error, questions: [] });
          const questions = parseGeneratedQuestions(r.content || '');
          if (!questions.length) return json(res, 200, { notice: 'AI 返回内容无法解析为题目，请重试或换个模型', questions: [] });
          return json(res, 200, { questions, model: agent.model, requested: n });
        } catch (e) {
          return json(res, 200, { notice: '生成失败：' + e.message, questions: [] });
        }
      }
      // 资料 → 技能：把上传的资料交给「资料总结员」整理成 SKILL.md
      if (pathname === '/api/ai/summarize-skill' && req.method === 'POST') {
        let body = '';
        body = await readBody(req);
        const { name = '', text = '', kind = 'skill' } = JSON.parse(body || '{}');
        if (!String(text).trim()) return json(res, 200, { notice: '资料正文为空', skill: null });
        const agent = getAgent('material-summarizer');
        if (!agent || !agent.api_key) {
          return json(res, 200, { notice: '资料总结员未配置 api_key，请到「AI 设置」页填写后重试', skill: null });
        }
        try {
          const r = await callAgent(agent, kind === 'shenlun-method' ? buildShenlunMethodPrompt({ name, text }) : buildSkillPrompt({ name, text }), { feature: 'skill-summarize' });
          if (r.error) return json(res, 200, { notice: r.error, skill: null });
          const skill = parseSkillOutput(r.content || '', name);
          if (!skill) return json(res, 200, { notice: 'AI 返回内容无法整理成技能文档', skill: null });
          return json(res, 200, { skill, model: agent.model });
        } catch (e) {
          return json(res, 200, { notice: '总结失败：' + e.message, skill: null });
        }
      }
      // 言语理解 AI 命题：以时政/人民日报文章为素材，按真题考法出题
      if (pathname === '/api/ai/generate-verbal' && req.method === 'POST') {
        let body = '';
        body = await readBody(req);
        const { count = 5, type = 'mixed', article = null, articles = null } = JSON.parse(body || '{}');
        const agent = getAgent('verbal-generator');
        if (!agent || !agent.api_key) {
          return json(res, 200, { notice: '言语理解命题 AI 未配置 api_key，请到「AI 设置」页填写后重试', questions: [] });
        }
        const n = Math.min(Math.max(Number(count) || 5, 1), 10);
        try {
          const r = await callAgent(agent, buildVerbalPrompt({ count: n, type, article, articles }), { feature: 'verbal-gen' });
          if (r.error) return json(res, 200, { notice: r.error, questions: [] });
          const questions = parseGeneratedQuestions(r.content || '');
          if (!questions.length) return json(res, 200, { notice: 'AI 返回内容无法解析为题目，请重试或换个模型', questions: [] });
          return json(res, 200, { questions, model: agent.model });
        } catch (e) {
          return json(res, 200, { notice: '生成失败：' + e.message, questions: [] });
        }
      }
      if (pathname === '/api/ai/grade' && req.method === 'POST') {
        let body = '';
        body = await readBody(req);
        const gp = JSON.parse(body || '{}') || {};
        const { questionId, content, material, question } = gp;
        const agent = getAgent('shenlun-grader');
        if (!agent || !agent.api_key) {
          return json(res, 200, {
            notice: '申论/综应批改 AI 尚未配置 api_key，请到「AI 设置」页面填写后重试。',
            score: null,
          });
        }
        const q = questionId ? qQuestionById.get(questionId) : null;
        // 从题干提取分值（如"（15分）"）
        const scoreMatch = (q?.content || '').match(/[（(]\s*(\d{1,2})\s*分\s*[）)]/);
        const fullScore = scoreMatch ? scoreMatch[1] : null;
        const qText = String(question || (q && q.content) || '').replace(/<[^>]+>/g, '').trim();
        // 自动关联给定材料（优先请求参数，其次查材料缓存）
        let materialText = material || '';
        let materialFrom = material ? 'request' : null;
        if (!materialText && q && q.paperId) {
          // 新分块库优先（按题干引用的"给定资料N"精确取块；否则全卷合并）
          if (mdb) {
            const blocks = mdb.prepare('SELECT title, idx, text FROM materials WHERE paperId = ? ORDER BY idx').all(q.paperId);
            if (blocks.length) {
              const refs = [...(q.content || '').matchAll(/给定资料\s*[一二三四五六七八九十\d]+/g)].map((m) => m[0]);
              const wanted = refs.length ? refs.map((r) => r.replace(/给定资料\s*/, '')) : null;
              const picked = wanted
                ? blocks.filter((b) => wanted.includes(b.title.replace(/材料/, '')))
                : blocks;
              materialText = (picked.length ? picked : blocks).map((b) => `${b.title}\n${b.text}`).join('\n\n');
              materialFrom = wanted ? 'materials.db:ref' : 'materials.db:all';
            }
          }
          if (!materialText) {
            const cached = pdb.prepare('SELECT text FROM materials WHERE paper_id = ?').get(q.paperId);
            if (cached) { materialText = cached.text; materialFrom = 'cache'; }
          }
          // 综应等主观题：材料可能走 practice.db 的 q_material_map → q_materials（申论 PDF 体系查不到时回退）
          if (!materialText) {
            try {
              const mm = pdb.prepare('SELECT material_id FROM q_material_map WHERE question_id = ? LIMIT 1').get(questionId);
              if (mm && mm.material_id != null) {
                const mt = pdb.prepare('SELECT content FROM q_materials WHERE material_id = ? LIMIT 1').get(mm.material_id);
                if (mt && mt.content) {
                  materialText = mt.content
                    .replace(/<br\s*\/?>/gi, '\n')
                    .replace(/<[^>]+>/g, '')
                    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/&quot;/g, '"')
                    .replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
                  materialFrom = 'q_materials';
                }
              }
            } catch {}
          }
        }
        const prompt = `你是一名严格的申论/综应阅卷官，请按要点采分制批改。\n【题目要求】${qText || '(未提供题目)'}${fullScore ? `\n【满分】${fullScore} 分` : ''}${materialText ? `\n【给定材料】\n${materialText.slice(0, 8000)}\n` : '\n【注意】本题给定材料暂未关联，请基于题目要求评卷，并在结论中说明这一点。'}【用户作答】${content || '(空)'}\n\n评分必须按【满分】口径（禁止按 100 分制），先定档再给分（小题一档顶格 90%、大作文一类文顶格 80%）；不得编造考试统计、考场数据或题目出处；无官方评分细则时不得声称"漏某点固定扣 X 分"。\n\n请严格按以下格式输出批改结果：\n【总分】X/${fullScore || '满分'} 分\n【评分明细】逐条列出得分点与失分点（结合给定材料核对要点）\n【优点】2-3 条\n【不足】2-3 条，指出与题目要求及材料要点的差距\n【修改建议】具体、可操作的改进意见（针对内容、结构、语言）\n【参考思路】简要给出本题的答题思路/要点方向\n语言专业、中肯，面向备考学生。`;
        if (gp.rubric) {
          let refPts = [];
          try { const rr0 = questionId ? pdb.prepare('SELECT score_points FROM shenlun_answers WHERE question_id = ?').get(questionId) : null; if (rr0 && rr0.score_points) { const j0 = JSON.parse(rr0.score_points); if (Array.isArray(j0)) refPts = j0.slice(0, 12); } } catch { /* ignore */ }
          const rubricPrompt = `你是申论阅卷官。请按「采分点」给下面这道题打分，**只输出严格 JSON**（不要解释、不要 markdown 代码块）：
{"fullScore": ${fullScore ? Number(fullScore) : 'null'}, "total": <得分数字>, "items": [{"point": "<采分点，≤30字>", "max": <满分>, "got": <得分>, "hit": "full|partial|miss", "note": "<≤40字，为什么>", "evidence": "<对应作答片段，≤30字>"}], "summary": "<≤60字总评>"}
规则：
1) 采分点 5–8 条，来自题干要求与给定材料；${refPts.length ? '下方提供了【参考答案要点】，优先按这些要点拆分采分点；' : ''}
2) 每条 max 之和 = 满分（${fullScore || '按题目分值'}）；got ≤ max；total = 各 got 之和；hit：写到得分点=full，写了一半/意思对但不完整=partial，没写到=miss；
3) 必须结合【用户作答】逐点判定，evidence 引用作答原文片段；
4) 严格按【满分】口径（不是 100 分制）；
5) 只输出 JSON。${refPts.length ? '\n【参考答案要点】\n' + refPts.map((x, i2) => (i2 + 1) + '. ' + x).join('\n') : ''}${qText ? '\n【题目要求】\n' + qText : ''}${materialText ? '\n【给定材料】\n' + materialText.slice(0, 8000) : ''}\n【用户作答】\n${content || '(空)'}`;
          const rr = await callAgent(agent, rubricPrompt, { feature: 'grade-rubric' });
          if (rr.error) return json(res, 200, { ok: false, notice: rr.error });
          const jo = extractJsonLoose(rr.content);
          if (!jo || !Array.isArray(jo.items) || !jo.items.length) return json(res, 200, { ok: false, notice: '打分表解析失败，请重试', result: rr.content });
          jo.fullScore = Number(jo.fullScore) || (fullScore ? Number(fullScore) : null);
          jo.items = jo.items.slice(0, 12).map((it) => ({ point: String(it.point || ''), max: Math.max(0, Number(it.max) || 0), got: Math.max(0, Number(it.got) || 0), hit: ['full', 'partial', 'miss'].includes(it.hit) ? it.hit : 'miss', note: String(it.note || ''), evidence: String(it.evidence || '') }));
          jo.total = Number(jo.total) || jo.items.reduce((s2, it) => s2 + it.got, 0);
          return json(res, 200, { ok: true, rubric: jo });
        }
        const r = await callAgent(agent, prompt, { feature: 'grade' });
        // 批改记录落库（主观题 is_correct=NULL，计入做题数但不计正确率）
        if (questionId && q) {
          try {
            const p = db.prepare('SELECT subjectName FROM papers WHERE id = ?').get(q.paperId);
            const cg = classifySource(questionId);
            pdb.prepare(`
              INSERT INTO practice_records (question_id, paper_id, subject, chapter, question_type, selected, is_correct, cost_ms, group_key, sub_key)
              VALUES (?, ?, ?, ?, ?, ?, NULL, 0, ?, ?)
            `).run(questionId, q.paperId, p?.subjectName || '', q.chapter || '', q.type, JSON.stringify({ answer: content }), cg.groupKey, cg.subKey);
          } catch { /* 落库失败不影响批改 */ }
        }
        if (r.error) return json(res, 200, { notice: r.error, score: null });
        return json(res, 200, { notice: '批改完成', score: null, result: r.content, fullScore });
      }
      // [恢复] /api/chapters

      // 考点标签：按学科返回标签与题量（question_tags 由 tools/build-tags.mjs 生成）
      // AI 用量：最近 N 天汇总（调用数 / token / 预估费用 / 按角色·模型 / 每日）

      // ---------- 疑点复核（做题时标"存疑"，之后专门重练） ----------
      if (pathname === '/api/doubts' && req.method === 'GET') {
        const rows = pdb.prepare('SELECT question_id, subject, chapter, reason, created_at FROM doubts ORDER BY created_at DESC').all();
        return json(res, 200, { total: rows.length, list: rows });
      }
      if (pathname === '/api/doubts' && req.method === 'POST') {
        let body = '';
        body = await readBody(req);
        let b = {};
        try { b = JSON.parse(body || '{}') || {}; } catch { return err(res, 400, '请求体不是合法 JSON'); }
        const qid = String(b.questionId || '').trim();
        if (!qid) return err(res, 400, '缺少 questionId');
        pdb.prepare(`INSERT INTO doubts (question_id, subject, chapter, reason, created_at)
          VALUES (?, ?, ?, ?, datetime('now','localtime'))
          ON CONFLICT(question_id) DO UPDATE SET reason = excluded.reason, subject = excluded.subject, chapter = excluded.chapter`)
          .run(qid, String(b.subject || ''), String(b.chapter || ''), String(b.reason || ''));
        return json(res, 200, { ok: true });
      }
      if (pathname === '/api/doubts' && req.method === 'DELETE') {
        const qid = url.searchParams.get('questionId') || '';
        pdb.prepare('DELETE FROM doubts WHERE question_id = ?').run(String(qid));
        return json(res, 200, { ok: true });
      }      if (pathname === '/api/ai/usage' && req.method === 'GET') {
        const days = Math.min(Math.max(Number(url.searchParams.get('days')) || 30, 1), 365);
        const since = '-' + days + ' days';
        const rows = pdb.prepare("SELECT ts, role, model, prompt_tokens pt, completion_tokens ct, total_tokens tt, ms, COALESCE(feature, '') feature FROM ai_usage WHERE ts >= datetime('now','localtime', ?)").all(since);
        const PRICE = { 'deepseek-chat': [2, 8], 'deepseek-flash': [0.5, 2], 'deepseek-reasoner': [4, 16] };
        const price = (model) => PRICE[String(model || '').toLowerCase()] || [2, 8];
        const cost = (r) => (r.pt * price(r.model)[0] + r.ct * price(r.model)[1]) / 1e6;
        const byRole = {}, byModel = {}, byFeature = {}, daily = {};
        let totalTokens = 0, totalCost = 0, totalMs = 0;
        for (const r of rows) {
          totalTokens += r.tt || 0;
          totalCost += cost(r);
          totalMs += r.ms || 0;
          const k1 = r.role || '未标注';
          byRole[k1] = byRole[k1] || { calls: 0, tokens: 0, cost: 0 };
          byRole[k1].calls++; byRole[k1].tokens += r.tt || 0; byRole[k1].cost += cost(r);
          const kf = r.feature || '未标注';
          byFeature[kf] = byFeature[kf] || { calls: 0, tokens: 0, cost: 0 };
          byFeature[kf].calls++; byFeature[kf].tokens += r.tt || 0; byFeature[kf].cost += cost(r);
          const k2 = r.model || '未标注';
          byModel[k2] = byModel[k2] || { calls: 0, tokens: 0, cost: 0 };
          byModel[k2].calls++; byModel[k2].tokens += r.tt || 0; byModel[k2].cost += cost(r);
          const d = String(r.ts || '').slice(0, 10);
          daily[d] = daily[d] || { calls: 0, tokens: 0, cost: 0 };
          daily[d].calls++; daily[d].tokens += r.tt || 0; daily[d].cost += cost(r);
        }
        return json(res, 200, {
          days, calls: rows.length, tokens: totalTokens,
          cost: Math.round(totalCost * 10000) / 10000,
          avgMs: rows.length ? Math.round(totalMs / rows.length) : 0,
          byRole: Object.entries(byRole).map(([k, v]) => ({ name: k, ...v })).sort((a, b) => b.tokens - a.tokens),
          byModel: Object.entries(byModel).map(([k, v]) => ({ name: k, ...v })).sort((a, b) => b.tokens - a.tokens),
          byFeature: Object.entries(byFeature).map(([k, v]) => ({ name: k, ...v })).sort((a, b) => b.tokens - a.tokens),
          daily: Object.entries(daily).map(([day, v]) => ({ day, ...v })).sort((a, b) => a.day.localeCompare(b.day)),
          priceUnit: '元/百万 token（估算）',
        });
      }
      // 考点练：按蒸馏考点抽题（蒸馏 question_id → /api/practice 同构题目）
      if (pathname === '/api/distill/practice' && req.method === 'GET') {
        try {
          const subject = url.searchParams.get('subject') || '公务员·行测';
          const point = String(url.searchParams.get('point') || '').trim();
          const n = Math.min(Math.max(Number(url.searchParams.get('n') || 15), 1), 30);
          if (!point) return err(res, 400, '缺少 point');
          const rowsD = pdb.prepare("SELECT question_id AS id, CASE WHEN TRIM(COALESCE(doubt,'')) = '' THEN 1 ELSE 0 END AS clean FROM question_distill WHERE subject = ? AND point_l3 = ?").all(subject, point);
          if (!rowsD.length) return json(res, 200, []);
          const cleanIds = rowsD.filter((r) => r.clean).map((r) => Number(r.id));
          const dirtyIds = rowsD.filter((r) => !r.clean).map((r) => Number(r.id));
          for (let i = dirtyIds.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [dirtyIds[i], dirtyIds[j]] = [dirtyIds[j], dirtyIds[i]]; }
          // 干净题优先（无蒸馏疑点）；干净题不足 n 时用有疑点的题补齐
          let ids = cleanIds.slice();
          if (ids.length < n) ids = ids.concat(dirtyIds.slice(0, n - ids.length));
          if (!ids.length) return json(res, 200, []);
          const list = localQuery.practice(subject, { ids, n, custom: true });
          return json(res, 200, fixPracticeText(list));
        } catch (e) { return json(res, 200, { error: e.message }); }
      }
      // 单题蒸馏数据（提示阶梯：考点 → 识别特征 → 列式 → 完整推理）
      if (pathname === '/api/distill/one' && req.method === 'GET') {
        const qid = Number(url.searchParams.get('questionId') || 0);
        if (!qid) return err(res, 400, '缺少 questionId');
        const row = pdb.prepare('SELECT question_id, point_l1, point_l2, point_l3, detail, ask_model, reasoning, fast_method, traps, boundary, doubt FROM question_distill WHERE question_id = ?').get(qid);
        if (!row) return json(res, 200, { ok: false });
        return json(res, 200, { ok: true, ...row });
      }
      // 考点热力图：蒸馏考点分布 + 我的正确率（按题关联）
      if (pathname === '/api/distill/stats' && req.method === 'GET') {
        try {
          const subject = url.searchParams.get('subject') || '公务员·行测';
          const pts = pdb.prepare(`SELECT point_l3 AS point, COUNT(*) AS n,
            SUM(CASE WHEN TRIM(COALESCE(doubt, '')) <> '' THEN 1 ELSE 0 END) AS doubt
            FROM question_distill WHERE subject = ? GROUP BY point_l3`).all(subject);
          const mine = pdb.prepare(`SELECT d.point_l3 AS point, COUNT(*) AS attempts,
            SUM(CASE WHEN r.is_correct = 1 THEN 1 ELSE 0 END) AS correct
            FROM practice_records r JOIN question_distill d ON d.question_id = r.question_id
            WHERE d.subject = ? GROUP BY d.point_l3`).all(subject);
          const mineMap = new Map(mine.map((m) => [m.point, m]));
          const points = pts.map((x) => {
            const m = mineMap.get(x.point) || {};
            const attempts = Number(m.attempts) || 0;
            const correct = Number(m.correct) || 0;
            return { point: x.point, n: x.n, doubt: x.doubt || 0, attempts, correct, rate: attempts ? Math.round((correct / attempts) * 100) : null };
          }).sort((a, b) => b.n - a.n);
          let total = 0;
          try { total = pdb.prepare("SELECT COUNT(*) AS c FROM question_categories WHERE subject = ? AND category = '资料分析'").get(subject).c; } catch { /* 忽略 */ }
          const distilled = points.reduce((a, x) => a + x.n, 0);
          const doubt = points.reduce((a, x) => a + x.doubt, 0);
          return json(res, 200, { subject, category: '资料分析', total, distilled, doubt, points });
        } catch (e) {
          return json(res, 200, { subject: '公务员·行测', category: '资料分析', total: 0, distilled: 0, doubt: 0, points: [], notice: e.message });
        }
      }
      if (pathname === '/api/tags' && req.method === 'GET') {
        const subject = url.searchParams.get('subject') || '';
        const rows = subject
          ? pdb.prepare('SELECT tag, COUNT(*) n FROM question_tags WHERE subject = ? GROUP BY tag ORDER BY n DESC').all(subject)
          : pdb.prepare('SELECT subject, tag, COUNT(*) n FROM question_tags GROUP BY subject, tag ORDER BY n DESC').all();
        return json(res, 200, rows);
      }

      if (pathname === '/api/chapters' && req.method === 'GET') {
        const __filterEmptyGroups = (gs) => (Array.isArray(gs) ? gs.filter((g) => (g.total || 0) > 0) : gs);
        const __gjSubject = url.searchParams.get('subject') || '';
        // 未知学科（如 事业编·公基）：用数据库中真实的 category/sub 生成章节树，避免显示成综应的固定树
        const __genericChapters = (subj) => {
          const rows = pdb.prepare('SELECT category, sub, COUNT(*) n FROM question_categories WHERE subject = ? GROUP BY category, sub ORDER BY n DESC').all(subj);
          const map = new Map();
          for (const r of rows) {
            const g = r.category || '未分类';
            if (!map.has(g)) map.set(g, { group: g, total: 0, done: 0, rate: null, chapters: [], subs: [{ name: '全部', total: 0, done: 0, rate: null, chapters: [], leaves: [] }] });
            const node = map.get(g);
            node.total += r.n;
            node.subs[0].total += r.n;
            if (r.sub && r.sub !== r.category) node.subs.push({ name: r.sub, total: r.n, done: 0, rate: null, chapters: [], leaves: [] });
          }
          return [...map.values()];
        };
        const subject = url.searchParams.get('subject');
        const mock = url.searchParams.get('mock');
        if (!subject) return err(res, 400, '缺少 subject');
        const cond = mockCond(mock);
        // 题库只读：章节题量统计缓存（key=subject|mock；做题记录变化只影响下方 done，不缓存）
        const totalsKey = `totals|${subject}|${mock ?? ''}`;
        if (!chapterCache.has(totalsKey)) {
          chapterCache.set(totalsKey, db.prepare(`
            SELECT q.chapter, COUNT(*) c FROM questions q JOIN papers p ON p.id = q.paperId
            WHERE p.subjectName = ? ${cond}${yearCond('10')} GROUP BY q.chapter ORDER BY c DESC
          `).all(subject));
        }
        const totals = chapterCache.get(totalsKey);
        const done = pdb.prepare(`
          SELECT chapter, COUNT(*) c, SUM(is_correct) ok FROM practice_records
          WHERE subject = ? AND is_correct IS NOT NULL GROUP BY chapter
        `).all(subject);
        const doneMap = new Map(done.map((d) => [d.chapter, d]));
        const list = totals.map((t) => {
          const d = doneMap.get(t.chapter);
          return {
            name: t.chapter,
            total: t.c,
            done: d?.c || 0,
            correct: d?.ok || 0,
            rate: d?.c ? Math.round((d.ok / d.c) * 100) : null,
          };
        });
        // ===== 粉笔树 1:1 复刻：把章节挂载到粉笔知识点树节点 =====
        // 行测/职测 用 FENBI_TREE；主观题题库（申论/综应/事业编公基）用 ESSAY_TREE
        const isXingce = subject === '公务员·行测' || subject === '事业编·职测';
        const essaySubjects = ['公务员·申论', '事业编·综应'];
        const nodeChapters = new Map(); // key = group|sub|leaf
        const otherChapters = []; // 无法匹配的章节（其他大模块）
        const objectiveChapters = []; // 事业编客观题章节（归"客观题"组）
        const objByType = new Map(); // 客观题题型 → 章节对象列表
        for (const c of list) {
          if (isXingce) {
            const node = mapChapterToNode(c.name);
            if (!node) { otherChapters.push(c); continue; }
            const key = node.leaf ? `${node.group}|${node.sub}|${node.leaf}` : `${node.group}|${node.sub}`;
            if (!nodeChapters.has(key)) nodeChapters.set(key, []);
            nodeChapters.get(key).push(c);
          } else if (essaySubjects.includes(subject)) {
            // 申论/综应：无章节，走分类索引（下方单独处理）
            otherChapters.push(c);
          } else {
            // 事业编：章节映射到 ESSAY_TREE 或客观题组
            const node = mapEssayChapterToNode(c.name);
            if (node) {
              const key = `${node.group}|${node.sub}`;
              if (!nodeChapters.has(key)) nodeChapters.set(key, []);
              nodeChapters.get(key).push(c);
            } else {
              objectiveChapters.push(c);
              const t = essayObjectiveGroup(c.name);
              if (!objByType.has(t)) objByType.set(t, []);
              objByType.get(t).push(c);
            }
          }
        }
        const sum = (arr) => ({
          total: arr.reduce((s, c) => s + c.total, 0),
          done: arr.reduce((s, c) => s + c.done, 0),
          rate: (() => { const w = arr.filter((c) => c.rate != null); return w.length ? Math.round(w.reduce((s, c) => s + c.rate, 0) / w.length) : null; })(),
        });
        // 组装树：行测用 FENBI_TREE；主观题题库用 ESSAY_TREE + 分类索引/客观题组
        let groups;
        if (isXingce) {
          // 行测：子模块题量 = 章节映射题（nodeChapters）+ 内容分类索引题（question_categories）
          // 只数库中真实存在的题（排除已删占位题的索引残留）
          const idxMap = new Map(); // `${category}|${sub}` -> 题数
          const idxKey = `idxmap|${subject}`;
          if (!chapterCache.has(idxKey)) {
            chapterCache.set(idxKey, pdb.prepare(`
              SELECT qc.category, qc.sub, COUNT(DISTINCT qc.question_id) c FROM question_categories qc
              JOIN tiku.questions q ON q.questionId = qc.question_id
              JOIN tiku.papers p ON p.id = q.paperId AND substr(p.name, 1, 4) BETWEEN '${YEAR_FROM}' AND '${YEAR_TO}'
              WHERE qc.subject = ?
              GROUP BY qc.category, qc.sub
            `).all(subject));
          }
          for (const r of chapterCache.get(idxKey)) {
            idxMap.set(`${r.category}|${r.sub}`, r.c);
          }
          // 已做 = 该分类索引下的做题记录数（与总题量同源：question_categories；动态数据，不缓存）
          const doneMap = new Map(); // `${category}|${sub}` -> {c, ok}
          for (const r of pdb.prepare(`
            SELECT qc.category, qc.sub, COUNT(*) c, COALESCE(SUM(r.is_correct), 0) ok
            FROM practice_records r JOIN question_categories qc ON qc.question_id = r.question_id AND qc.subject = ?
            GROUP BY qc.category, qc.sub
          `).all(subject)) {
            doneMap.set(`${r.category}|${r.sub}`, { c: r.c, ok: r.ok });
          }
          groups = FENBI_TREE.map((g) => {
            // 统一口径：唯一题数（跨卷重复题去重），纯索引
            const subs = g.subs.map((sub) => {
              const idxTotal = idxMap.get(`${g.group}|${sub.name}`) || 0;
              const d = doneMap.get(`${g.group}|${sub.name}`);
              return { name: sub.name, total: idxTotal, done: d?.c || 0, rate: null, chapters: [], leaves: [] };
            });
            const total = subs.reduce((s, x) => s + x.total, 0);
            return { group: g.group, total, done: subs.reduce((s, x) => s + x.done, 0), rate: null, chapters: [], subs };
          });
        } else {
          // ESSAY_TREE 题库：节点数据来自分类索引（综应/申论）或章节映射（事业编）
          const essayFromIndex = essaySubjects.includes(subject);
          // 一次批量统计所有分类节点（避免对 ESSAY_TREE 每节点逐条执行 EXISTS 全表扫描）
          // 注意：含做题统计(done)属动态数据，不缓存
          const nodeStatsMap = new Map();
          if (essayFromIndex) {
            for (const r of pdb.prepare(`
              SELECT qc.category, qc.sub, COUNT(DISTINCT qc.question_id) c,
                     COUNT(DISTINCT CASE WHEN r.is_correct = 1 THEN qc.question_id END) ok
              FROM question_categories qc
              JOIN tiku.questions q ON q.questionId = qc.question_id
              JOIN tiku.papers p ON p.id = q.paperId AND substr(p.name, 1, 4) BETWEEN '${YEAR_FROM}' AND '${YEAR_TO}'
              LEFT JOIN practice_records r ON r.question_id = qc.question_id
              WHERE qc.subject = ?
              GROUP BY qc.category, qc.sub
            `).all(subject)) {
              nodeStatsMap.set(`${r.category}|${r.sub}`, { total: Number(r.c) || 0, done: r.ok ?? null, rate: null });
            }
          }
          const nodeStats = (group, sub) => {
            if (essayFromIndex) {
              return nodeStatsMap.get(`${group}|${sub}`) || { total: 0, done: null, rate: null };
            }
            const cs = nodeChapters.get(`${group}|${sub}`) || [];
            return { ...sum(cs), chapters: cs.map((c) => c.name) };
          };
          // 主观题题库：申论用 SHENLUN_TREE（标准五题型），综应用 ZONGYING_TREE（A/B/C/D 类），事业编公基等其他用 ESSAY_TREE
          const tree = subject === '公务员·申论' ? SHENLUN_TREE : subject === '事业编·综应' ? ZONGYING_TREE : ESSAY_TREE;
          groups = tree.map((g) => {
            const subs = g.subs.map((sub) => {
              const st = nodeStats(g.group, sub.name);
              return { name: sub.name, ...st, chapters: st.chapters || [], leaves: [] };
            });
            // 大模块 total = 子模块之和
            const total = subs.reduce((s, x) => s + x.total, 0);
            return { group: g.group, total, done: subs.reduce((s, x) => s + (x.done || 0), 0), rate: null, chapters: [], subs };
          });
          // 事业编客观题组
          if (objectiveChapters.length) {
            const typeSubs = [...objByType.entries()].map(([t, cs]) => ({
              name: t === '其他' ? '其他题型' : `${t}选择题`,
              ...sum(cs),
              chapters: cs.map((c) => c.name),
              leaves: [],
            }));
            groups.push({ group: '客观题', ...sum(objectiveChapters), chapters: objectiveChapters.map((c) => c.name), subs: typeSubs });
          }
        }
        return json(res, 200, __filterEmptyGroups(groups));
      }

      // [恢复] /api/check
      if (pathname === '/api/check' && req.method === 'POST') {
        let body = '';
        body = await readBody(req);
        const { questionId, selected } = JSON.parse(body || '{}');
        if (questionId == null) return err(res, 400, '缺少 questionId');
        let q = null;
        if (String(questionId).startsWith('custom-')) {
          const cid = Number(String(questionId).replace(/^custom-/, ''));
          const r = pdb.prepare('SELECT * FROM custom_questions WHERE id = ?').get(cid);
          if (r) q = { content: r.prompt, material: r.material || '', options: r.options, answer: r.answer || '', answerIndex: r.answer_index == null ? -1 : Number(r.answer_index), analysis: r.analysis || '', type: 'custom' };
        } else {
          q = qQuestionById.get(questionId);
        }
        if (!q) return err(res, 404, '题目不存在');
        return json(res, 200, checkAnswer(q, selected));
      }

      // [恢复] /api/custom/batch
      if (pathname === '/api/custom/batch' && req.method === 'PUT') {
        let body = '';
        body = await readBody(req);
        const { id, name, subject } = JSON.parse(body || '{}');
        const nid = Number(id);
        if (!nid || !String(name || '').trim()) return err(res, 400, '缺少 id 或批次名');
        const s = String(subject ?? '').trim();
        if (s) {
          pdb.prepare("UPDATE custom_batches SET name = ?, subject = ?, updated_at = datetime('now','localtime') WHERE id = ?").run(String(name).trim(), s, nid);
        } else {
          pdb.prepare("UPDATE custom_batches SET name = ?, updated_at = datetime('now','localtime') WHERE id = ?").run(String(name).trim(), nid);
        }
        return json(res, 200, { ok: true });
      }

      // [恢复] /api/custom/batch/merge
      if (pathname === '/api/custom/batch/merge' && req.method === 'POST') {
        let body = '';
        body = await readBody(req);
        const { ids, name } = JSON.parse(body || '{}');
        const idList = (Array.isArray(ids) ? ids : []).map(Number).filter(Boolean);
        if (idList.length < 2) return err(res, 400, '至少选择两个批次');
        const target = Math.min(...idList);
        const others = idList.filter((x) => x !== target);
        withTx(() => {
          for (const o of others) {
            pdb.prepare('UPDATE custom_questions SET batch_id = ? WHERE batch_id = ?').run(target, o);
          }
          for (const o of others) {
            pdb.prepare('DELETE FROM custom_batches WHERE id = ?').run(o);
          }
        });
        if (name && String(name).trim()) {
          pdb.prepare("UPDATE custom_batches SET name = ? WHERE id = ?").run(String(name).trim(), target);
        }
        const cnt = pdb.prepare('SELECT COUNT(*) n FROM custom_questions WHERE batch_id = ?').get(target).n;
        return json(res, 200, { id: target, count: Number(cnt) });
      }

      // [恢复] /api/custom/batch/split
      if (pathname === '/api/custom/batch/split' && req.method === 'POST') {
        let body = '';
        body = await readBody(req);
        const { batch_id, question_ids, name } = JSON.parse(body || '{}');
        const bid = Number(batch_id);
        const qids = (Array.isArray(question_ids) ? question_ids : []).map(Number).filter(Boolean);
        if (!bid || qids.length === 0) return err(res, 400, '缺少批次或题目');
        const src = pdb.prepare('SELECT name, subject FROM custom_batches WHERE id = ?').get(bid);
        if (!src) return err(res, 404, '批次不存在');
        const splitN = pdb.prepare("SELECT COUNT(*) n FROM custom_batches WHERE name LIKE ?").get(src.name + '-拆分%').n;
        const newName = String(name || '').trim() || `${src.name}-拆分${splitN + 1}`;
        const tb = pdb.prepare('INSERT INTO custom_batches (name, subject) VALUES (?, ?)').run(newName, (src.subject || '自定义').trim() || '自定义');
        const nb = tb.lastInsertRowid;
        withTx(() => {
          for (const qid of qids) {
            pdb.prepare('UPDATE custom_questions SET batch_id = ? WHERE id = ? AND batch_id = ?').run(nb, qid, bid);
          }
        });
        const cnt = pdb.prepare('SELECT COUNT(*) n FROM custom_questions WHERE batch_id = ?').get(nb).n;
        return json(res, 200, { id: Number(nb), name: newName, count: Number(cnt) });
      }

      // [恢复] /api/custom/batches
      if (pathname === '/api/custom/batches' && req.method === 'GET') {
        const rows = pdb.prepare(`
          SELECT b.id, b.name, b.subject, b.created_at,
                 (SELECT COUNT(*) FROM custom_questions c WHERE c.batch_id = b.id) AS count
          FROM custom_batches b ORDER BY b.id DESC
        `).all();
        return json(res, 200, { batches: rows.map((r) => ({ ...r, count: Number(r.count) })) });
      }

      // [恢复] /api/custom/check
      if (pathname === '/api/custom/check' && req.method === 'POST') {
        let body = '';
        body = await readBody(req);
        const { questionId, selected, batchId, chapter } = JSON.parse(body || '{}');
        const cid = Number(String(questionId || '').replace(/^custom-/, ''));
        if (!cid) return err(res, 400, '缺少 questionId');
        const q = pdb.prepare('SELECT * FROM custom_questions WHERE id = ?').get(cid);
        if (!q) return err(res, 404, '题目不存在');
        const fq = {
          content: q.prompt,
          material: q.material || '',
          options: q.options,
          answer: q.answer || '',
          answerIndex: q.answer_index == null ? -1 : Number(q.answer_index),
          analysis: q.analysis || '',
          type: 'custom',
        };
        const result = checkAnswer(fq, selected);
        const bm = pdb.prepare('SELECT name, subject FROM custom_batches WHERE id = ?').get(Number(batchId || 0));
        const ch = chapter || (bm && bm.name) || '';
        const subj = (bm && (bm.subject || '').trim()) || '自定义';
        // 自定义题归档固定归「自定义题库」（不分子模块）
        // 注意：is_correct 用 result.ok（result.correct 是正确答案索引数组，恒 truthy，直接复用会把答错记成答对）
        pdb.prepare(`
          INSERT INTO practice_records (question_id, paper_id, subject, chapter, question_type, selected, is_correct, cost_ms, group_key, sub_key)
          VALUES (?, NULL, ?, ?, 0, ?, ?, 0, 'custom', '')
        `).run(questionId, subj, ch, JSON.stringify(selected ?? null), result.ok == null ? null : (result.ok ? 1 : 0));
        return json(res, 200, result);
      }

      // [恢复] /api/custom/import
      if (pathname === '/api/custom/import' && req.method === 'POST') {
        let body = '';
        body = await readBody(req);
        const { name, questions, subject } = JSON.parse(body || '{}');
        if (!name || !Array.isArray(questions) || questions.length === 0) return err(res, 400, '缺少批次名或题目');
        const subj = String(subject || '').trim() || '自定义';
        const ins = pdb.prepare('INSERT INTO custom_questions (batch_id, prompt, material, options, answer, answer_index, analysis, images, material_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
        let batchId;
        withTx(() => {
          const tb = pdb.prepare('INSERT INTO custom_batches (name, subject) VALUES (?, ?)').run(String(name).trim(), subj);
          batchId = tb.lastInsertRowid;
          for (const q of questions) {
            ins.run(
              batchId,
              String(q.prompt ?? '').trim(),
              String(q.material ?? ''),
              JSON.stringify(Array.isArray(q.options) ? q.options : []),
              String(q.answer ?? ''),
              q.answer_index == null ? -1 : Number(q.answer_index),
              String(q.analysis ?? ''),
              JSON.stringify(Array.isArray(q.images) ? q.images : []),
              String(q.material_id ?? ''),
            );
          }
        });
        return json(res, 200, { id: Number(batchId), name: String(name).trim(), subject: subj, count: questions.length });
      }

      // [恢复] /api/custom/practice
      if (pathname === '/api/custom/practice' && req.method === 'GET') {
        const bid = Number(url.searchParams.get('batch_id') || 0);
        if (!bid) return err(res, 400, '缺少 batch_id');
        const b = pdb.prepare('SELECT id, name, subject FROM custom_batches WHERE id = ?').get(bid);
        if (!b) return err(res, 404, '批次不存在');
        const bSubj = (b.subject || '自定义').trim() || '自定义';
        // 题量截断（0=全部，max 100）；保护材料组完整：若截断位置处于组中间，向后延伸到组末
        const count = Math.max(0, Math.min(Number(url.searchParams.get('count') || 0), 100));
        const rows = pdb.prepare('SELECT * FROM custom_questions WHERE batch_id = ? ORDER BY id ASC').all(bid);
        const questions = groupCustomPracticeRows(rows, (r) => {
          const { contentHtml, materialHtml } = customQuestionHtml({ ...r, images: parseImages(r.images) });
          return {
            id: `custom-${r.id}`,
            questionId: `custom-${r.id}`,
            content: r.prompt,
            contentHtml,
            material: r.material || '',
            materialHtml,
            options: JSON.parse(r.options || '[]'),
            answer: r.answer || '',
            answerIndex: r.answer_index == null ? -1 : Number(r.answer_index),
            analysis: r.analysis || '',
            type: 'custom',
            subjectName: bSubj,
            batchId: bid,
            chapter: b.name,
          };
        });
        // 自定义题库：单选 chip 直接控制题量时，保留材料组完整（不把一道「第 3/5 小问」单独丢出）
        let out = questions;
        if (count > 0 && questions.length > count) {
          const cut = questions[count - 1];
          let endIdx = count;
          if (cut.groupTotal && cut.groupIndex > 0 && cut.groupIndex < cut.groupTotal - 1) {
            const gid = cut.groupId;
            for (let i = count; i < questions.length; i++) {
              if (questions[i].groupId === gid && questions[i].groupIndex === cut.groupTotal - 1) { endIdx = i + 1; break; }
            }
          }
          out = questions.slice(0, endIdx);
        }
        return json(res, 200, { questions: out, batch: { id: bid, name: b.name, subject: bSubj } });
      }

      // [恢复] /api/custom/question
      if (pathname === '/api/custom/question' && req.method === 'PUT') {
        let raw = '';
        raw = await readBody(req);
        const parsed = JSON.parse(raw || '{}');
        const { id, prompt, material, options, answer, answer_index, analysis, images } = parsed;
        const qid = Number(id);
        if (!qid) return err(res, 400, '缺少 id');
        if (Object.prototype.hasOwnProperty.call(parsed, 'material_id')) {
          // 材料分组接口显式传 material_id：更新之（含清空 = ''）
          pdb.prepare(`
            UPDATE custom_questions SET prompt = ?, material = ?, options = ?, answer = ?, answer_index = ?, analysis = ?, images = ?, material_id = ?
            WHERE id = ?
          `).run(
            String(prompt ?? '').trim(),
            String(material ?? ''),
            JSON.stringify(Array.isArray(options) ? options : []),
            String(answer ?? ''),
            answer_index == null ? -1 : Number(answer_index),
            String(analysis ?? ''),
            JSON.stringify(Array.isArray(images) ? images : []),
            String(parsed.material_id ?? ''),
            qid,
          );
        } else {
          // 普通编辑弹窗未传 material_id：保留原分组
          pdb.prepare(`
            UPDATE custom_questions SET prompt = ?, material = ?, options = ?, answer = ?, answer_index = ?, analysis = ?, images = ?
            WHERE id = ?
          `).run(
            String(prompt ?? '').trim(),
            String(material ?? ''),
            JSON.stringify(Array.isArray(options) ? options : []),
            String(answer ?? ''),
            answer_index == null ? -1 : Number(answer_index),
            String(analysis ?? ''),
            JSON.stringify(Array.isArray(images) ? images : []),
            qid,
          );
        }
        return json(res, 200, { ok: true });
      }

      // [恢复] /api/custom/questions
      if (pathname === '/api/custom/questions' && req.method === 'GET') {
        const batchId = Number(url.searchParams.get('batch_id') || 0);
        if (!batchId) return err(res, 400, '缺少 batch_id');
        const rows = pdb.prepare('SELECT id, batch_id, prompt, material, options, answer, answer_index, analysis, images, material_id, category FROM custom_questions WHERE batch_id = ? ORDER BY id ASC').all(batchId);
        return json(res, 200, { questions: rows.map((r) => ({ ...r, images: parseImages(r.images), options: JSON.parse(r.options || '[]') })) });
      }

      // [恢复] /api/custom/questions/auto-group
      if (pathname === '/api/custom/questions/auto-group' && req.method === 'POST') {
        let body = '';
        body = await readBody(req);
        const { batch_id } = JSON.parse(body || '{}');
        const bid = Number(batch_id);
        if (!bid) return err(res, 400, '缺少 batch_id');
        const rows = pdb.prepare('SELECT id, material FROM custom_questions WHERE batch_id = ? ORDER BY id ASC').all(bid);
        // 归一化：去 HTML 标签、去空白（避免字距空格/换行干扰指纹）
        const norm = (s) => String(s || '').trim().replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
        const groups = new Map(); // norm -> [ids]
        for (const r of rows) {
          const key = norm(r.material);
          if (!key) continue;
          if (!groups.has(key)) groups.set(key, []);
          groups.get(key).push(Number(r.id));
        }
        let grouped = 0, groupCount = 0;
        const updates = [];
        for (const [, ids] of groups) {
          if (ids.length < 2) continue;
          const gid = 'g' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
          // 每组用独立 gid（避免同批并行时碰撞——极端小概率也兜底）
          updates.push({ ids, gid });
        }
        withTx(() => {
          for (const { ids, gid } of updates) {
            pdb.prepare(`UPDATE custom_questions SET material_id = ? WHERE id IN (${ids.map(() => '?').join(',')})`).run(gid, ...ids);
            grouped += ids.length;
            groupCount++;
          }
        });
        return json(res, 200, { ok: true, grouped, groupCount, total: rows.length });
      }

      // [恢复] /api/custom/questions/group
      if (pathname === '/api/custom/questions/group' && req.method === 'POST') {
        let body = '';
        body = await readBody(req);
        const { ids, action, groupId } = JSON.parse(body || '{}');
        const idList = (Array.isArray(ids) ? ids : []).map(Number).filter(Boolean);
        if (!idList.length) return err(res, 400, '请先勾选题目');
        const exists = pdb.prepare(`SELECT id FROM custom_questions WHERE id IN (${idList.map(() => '?').join(',')})`).all(...idList);
        if (exists.length !== idList.length) return err(res, 404, '部分题目不存在');
        if (action === 'ungroup') {
          pdb.prepare(`UPDATE custom_questions SET material_id = '' WHERE id IN (${idList.map(() => '?').join(',')})`).run(...idList);
          return json(res, 200, { ok: true, action: 'ungroup', count: exists.length });
        }
        const gid = String(groupId || '').trim() || ('g' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7));
        pdb.prepare(`UPDATE custom_questions SET material_id = ? WHERE id IN (${idList.map(() => '?').join(',')})`).run(gid, ...idList);
        return json(res, 200, { ok: true, action: 'group', groupId: gid, count: exists.length });
      }

      // [恢复] /api/favorites
      if (pathname === '/api/favorites' && req.method === 'GET') {
        const limit = Math.min(Math.max(Number(url.searchParams.get('limit') || 50), 1), 200);
        const offset = Math.max(Number(url.searchParams.get('offset') || 0), 0);
        const hasGroup = url.searchParams.has('group');
        const group = url.searchParams.get('group') ?? '';
        const sub = url.searchParams.get('sub') ?? '';
        const groupCond = hasGroup ? 'AND group_key = ?' : '';
        const subCond = sub !== '' ? 'AND sub_key = ?' : '';
        const params = hasGroup ? [group, ...(sub !== '' ? [sub] : []), limit, offset] : [limit, offset];
        const rows = pdb.prepare(`
          SELECT f.question_id, f.subject, f.chapter, f.created_at, f.group_key, f.sub_key, q.content, q.type
          FROM favorites f
          LEFT JOIN tiku.questions q ON q.questionId = f.question_id
          WHERE 1=1 ${groupCond} ${subCond}
          ORDER BY f.id DESC LIMIT ? OFFSET ?
        `).all(...params);
        const total = pdb.prepare(`SELECT COUNT(*) n FROM favorites WHERE 1=1 ${groupCond} ${subCond}`).get(...(hasGroup ? [group, ...(sub !== '' ? [sub] : [])] : [])).n;
        const list = rows.map((r) => {
          let content = null;
          let type = null;
          if (String(r.question_id).startsWith('custom-')) {
            const cid = Number(String(r.question_id).replace(/^custom-/, ''));
            const cr = pdb.prepare('SELECT prompt, images FROM custom_questions WHERE id = ?').get(cid);
            if (cr) { content = cr.prompt + (parseImages(cr.images).length ? ' [图]' : ''); type = 'custom'; }
          } else {
            const q = qQuestionById.get(r.question_id);
            if (q) { content = q.content; type = q.type; }
          }
          return {
            questionId: r.question_id,
            subject: r.subject,
            chapter: r.chapter,
            time: r.created_at,
            content: content ? content.slice(0, 80) : null,
            type,
          };
        });
        return json(res, 200, { list, total, offset, limit, hasMore: offset + list.length < total });
      }

      // [恢复] /api/notes
      if (pathname === '/api/notes' && req.method === 'GET') {
        // qid：单条笔记查询（弹层内容兜底：笔记超过预载 200 条时按需取，避免误判「添加笔记」覆盖旧笔记）
        const qid = url.searchParams.get('qid');
        if (qid) {
          const r = pdb.prepare('SELECT question_id, subject, chapter, note, created_at, updated_at FROM notes WHERE question_id = ?').get(String(qid));
          return json(res, 200, {
            list: r ? [{ questionId: r.question_id, subject: r.subject || '', chapter: r.chapter || '', note: r.note || '', time: r.updated_at || r.created_at, content: null, type: null }] : [],
            total: r ? 1 : 0, offset: 0, limit: 1, hasMore: false,
          });
        }
        const limit = Math.min(Math.max(Number(url.searchParams.get('limit') || 50), 1), 200);
        const offset = Math.max(Number(url.searchParams.get('offset') || 0), 0);
        const hasGroup = url.searchParams.has('group');
        const group = url.searchParams.get('group') ?? '';
        const sub = url.searchParams.get('sub') ?? '';
        const groupCond = hasGroup ? 'AND group_key = ?' : '';
        const subCond = sub !== '' ? 'AND sub_key = ?' : '';
        const params = hasGroup ? [group, ...(sub !== '' ? [sub] : []), limit, offset] : [limit, offset];
        const rows = pdb.prepare(`
          SELECT question_id, subject, chapter, note, created_at, updated_at
          FROM notes WHERE 1=1 ${groupCond} ${subCond}
          ORDER BY COALESCE(updated_at, created_at) DESC, id DESC LIMIT ? OFFSET ?
        `).all(...params);
        const total = pdb.prepare(`SELECT COUNT(*) n FROM notes WHERE 1=1 ${groupCond} ${subCond}`).get(...(hasGroup ? [group, ...(sub !== '' ? [sub] : [])] : [])).n;
        const list = rows.map((r) => {
          let content = null;
          let type = null;
          if (String(r.question_id).startsWith('custom-')) {
            const cid = Number(String(r.question_id).replace(/^custom-/, ''));
            const cr = pdb.prepare('SELECT prompt, images FROM custom_questions WHERE id = ?').get(cid);
            if (cr) { content = cr.prompt + (parseImages(cr.images).length ? ' [图]' : ''); type = 'custom'; }
          } else {
            const q = qQuestionById.get(r.question_id);
            if (q) { content = q.content; type = q.type; }
          }
          return {
            questionId: r.question_id,
            subject: r.subject,
            chapter: r.chapter,
            note: r.note || '',
            time: r.updated_at || r.created_at,
            content: content ? content.slice(0, 80) : null,
            type,
          };
        });
        return json(res, 200, { list, total, offset, limit, hasMore: offset + list.length < total });
      }

      // 考点一页纸：每个考点的「方法 + 陷阱」速览（来自考点蒸馏）
      if (pathname === '/api/distill/cards' && req.method === 'GET') {
        try {
          const subject = url.searchParams.get('subject') || '公务员·行测';
          const pts = pdb.prepare('SELECT point_l3 AS point, COUNT(*) AS n FROM question_distill WHERE subject = ? GROUP BY point_l3 ORDER BY n DESC').all(subject);
          const cards = [];
          for (const p of pts) {
            let rows = pdb.prepare("SELECT fast_method, traps, ask_model, boundary FROM question_distill WHERE subject = ? AND point_l3 = ? AND TRIM(COALESCE(doubt, '')) = '' AND TRIM(COALESCE(fast_method, '')) <> '' ORDER BY question_id DESC LIMIT 8").all(subject, p.point);
            if (!rows.length) rows = pdb.prepare("SELECT fast_method, traps, ask_model, boundary FROM question_distill WHERE subject = ? AND point_l3 = ? AND TRIM(COALESCE(fast_method, '')) <> '' ORDER BY question_id DESC LIMIT 8").all(subject, p.point);
            cards.push({ point: p.point, n: p.n, rows: rows.map((r) => ({ method: String(r.fast_method || '').slice(0, 160), trap: String(r.traps || '').slice(0, 160), ask: String(r.ask_model || '').slice(0, 160), boundary: String(r.boundary || '').slice(0, 120) })) });
          }
          return json(res, 200, { subject, cards });
        } catch (e) { return json(res, 200, { subject: '', cards: [], notice: e.message }); }
      }
      // 申论整卷模考：有材料块的申论试卷列表
      if (pathname === '/api/shenlun/papers' && req.method === 'GET') {
        try {
          const limit = Math.min(Math.max(Number(url.searchParams.get('limit') || 20), 1), 1000);
          let charsOf = __shenlunCharsOf;
          if (!charsOf) {
            charsOf = new Map();
            if (mdb) { try { for (const r of mdb.prepare('SELECT paperId AS id, COALESCE(SUM(LENGTH(text)), 0) AS c FROM materials GROUP BY paperId').all()) charsOf.set(Number(r.id), Number(r.c) || 0); } catch { /* ignore */ } }
            __shenlunCharsOf = charsOf;
          }
          const rows = db.prepare("SELECT id, name, category, questionCount FROM papers WHERE subjectName = '公务员·申论' ORDER BY id DESC").all();
          const out = [];
          for (const p of rows) {
            if (out.length >= limit) break;
            const chars = charsOf.get(Number(p.id));
            if (chars == null) continue;
            out.push({ id: p.id, name: p.name, category: p.category || '', questionCount: Number(p.questionCount || 0), materialChars: chars });
          }
          return json(res, 200, { papers: out, total: out.length });
        } catch (e) { return json(res, 200, { papers: [], notice: e.message }); }
      }
      // 申论整卷详情：试卷 + 材料 + 全部题目（含大作文）
      if (pathname === '/api/shenlun/paper' && req.method === 'GET') {
        try {
          const pid = Number(url.searchParams.get('id') || 0);
          if (!pid) return err(res, 400, '缺少 id');
          const paper = db.prepare('SELECT id, name, category, questionCount FROM papers WHERE id = ?').get(pid);
          if (!paper) return json(res, 200, { ok: false, notice: '试卷不存在' });
          const qs2 = db.prepare('SELECT questionId, paperId, chapter, type, content, contentHtml, analysis FROM questions WHERE paperId = ? ORDER BY questionId').all(pid);
          let blocks = [];
          if (mdb) { try { blocks = mdb.prepare('SELECT title, idx, text FROM materials WHERE paperId = ? ORDER BY idx').all(pid); } catch { blocks = []; } }
          let material = blocks.map((b) => (b.title ? b.title + '\n' : '') + b.text).join('\n\n');
          if (!material) { const c = pdb.prepare('SELECT text FROM materials WHERE paper_id = ?').get(pid); if (c && c.text) material = c.text; }
          const qsFixed = qs2.map((q) => ({ ...q, content: fixQuestionText(q.content, q.questionId), contentHtml: fixQuestionText(q.contentHtml, q.questionId), analysis: fixQuestionText(q.analysis, q.questionId) }));
          const __matTail = String(material || '').replace(/\s+/g, '');
          const materialIncomplete = !!__matTail && !/[。！？；”"）)】』」…\.!?]$/.test(__matTail);
          return json(res, 200, {
            ok: true,
            paper: { id: paper.id, name: paper.name, category: paper.category || '', questionCount: Number(paper.questionCount || qs2.length) },
            material,
            materialIncomplete,
            questions: qsFixed,
            durationMin: 180,
          });
        } catch (e) { return json(res, 200, { ok: false, notice: e.message }); }
      }
      // ===== AI 时政 / 常识（内容 + AI 见解 + 刷题） =====
      if (pathname === '/api/ai-daily' && req.method === 'GET') {
        try {
          pdb.exec("CREATE TABLE IF NOT EXISTS ai_daily (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT, title TEXT, tag TEXT, body TEXT, insight TEXT, quiz TEXT, created_at TEXT DEFAULT (datetime('now','localtime')))");
          const kind = url.searchParams.get('kind') || '';
          const rows2 = kind
            ? pdb.prepare('SELECT * FROM ai_daily WHERE kind = ? ORDER BY id DESC LIMIT 30').all(kind)
            : pdb.prepare('SELECT * FROM ai_daily ORDER BY id DESC LIMIT 60').all();
          return json(res, 200, { items: rows2.map((x) => { let qz = []; try { qz = JSON.parse(x.quiz || '[]'); } catch { /* ignore */ } return { id: x.id, kind: x.kind, title: x.title, tag: x.tag || '', body: x.body, insight: x.insight || '', quiz: qz, created_at: x.created_at }; }) });
        } catch (e) { return json(res, 200, { items: [], notice: e.message }); }
      }
      if (pathname === '/api/ai-daily/generate' && req.method === 'POST') {
        try {
          let gb = '';
          gb = await readBody(req);
          let p = {};
          try { p = JSON.parse(gb || '{}') || {}; } catch { return err(res, 400, '请求体不是合法 JSON'); }
          const kind = p.kind === 'changshi' ? 'changshi' : 'shizheng';
          const topic = String(p.topic || '').trim().slice(0, 40);
          const agent = getAgentOr('shizheng-editor');
          if (!agent || !agent.api_key) return json(res, 200, { ok: false, notice: '未配置 AI api_key' });
          const prompt = kind === 'shizheng'
            ? `请按 shizheng-ai 技能，生成一条「AI 时政」。${topic ? '主题：' + topic : '从近一年（优先 2026 年）高频时政热点里选一个最有考点的。'}`
            : `请按 shizheng-ai 技能，生成一条「AI 常识」。${topic ? '主题：' + topic : '从行测常识高频方向（法律/科技/人文/经济/地理/生活）里选一个。'}`;
          const r = await callAgent({ ...agent, skill: 'shizheng-ai', temperature: 0.7 }, prompt, { feature: 'ai-daily' });
          if (r.error) return json(res, 200, { ok: false, notice: r.error });
          const ss = String(r.content || '');
          let obj = null;
          try { const mm = ss.match(/\{[\s\S]*\}/); obj = mm ? JSON.parse(mm[0]) : null; } catch { obj = null; }
          if (!obj || !obj.title || !obj.body) return json(res, 200, { ok: false, notice: 'AI 返回格式无法解析，请重试' });
          const quiz = (Array.isArray(obj.quiz) ? obj.quiz : []).slice(0, 5).filter((x) => x && x.question && Array.isArray(x.options) && x.options.length >= 2).map((x) => ({ question: String(x.question), options: x.options.map(String), answerIndex: Number.isFinite(Number(x.answerIndex)) ? Number(x.answerIndex) : 0, analysis: String(x.analysis || '') }));
          pdb.exec("CREATE TABLE IF NOT EXISTS ai_daily (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT, title TEXT, tag TEXT, body TEXT, insight TEXT, quiz TEXT, created_at TEXT DEFAULT (datetime('now','localtime')))");
          const info = pdb.prepare('INSERT INTO ai_daily (kind, title, tag, body, insight, quiz) VALUES (?,?,?,?,?,?)').run(kind, String(obj.title).slice(0, 80), String(obj.tag || '').slice(0, 20), String(obj.body), String(obj.insight || ''), JSON.stringify(quiz));
          return json(res, 200, { ok: true, item: { id: Number(info.lastInsertRowid), kind, title: obj.title, tag: obj.tag || '', body: obj.body, insight: obj.insight || '', quiz } });
        } catch (e) { return json(res, 200, { ok: false, notice: '生成失败：' + e.message }); }
      }
      // ===== AI 针对错因出新题 =====
      if (pathname === '/api/ai/reason-drill' && req.method === 'POST') {
        try {
          let rb = '';
          rb = await readBody(req);
          let p = {};
          try { p = JSON.parse(rb || '{}') || {}; } catch { return err(res, 400, '请求体不是合法 JSON'); }
          const reason = String(p.reason || '审题错').trim().slice(0, 20);
          const n = Math.min(Math.max(Number(p.n || 3), 1), 5);
          const agent = getAgentOr('xingce-proposer');
          if (!agent || !agent.api_key) return json(res, 200, { ok: false, notice: '未配置 AI api_key' });
          const GUIDE = {
            '计算错': '资料分析计算题：给一段短材料+数据，问计算结果（增长率/比重/增长量等），数字要能巧算或估算，别出死算。',
            '审题错': '资料分析审题陷阱题：题干里设置「正确/不正确」「最大/最小」「同比/环比」「百分点/百分比」「合计/其中」等容易看漏的点。',
            '时间不够': '资料分析限时题：难度中等偏易，但每道都要能在 60 秒内拿下（直除/估算/读数）。',
            '知识盲点': '资料分析基础考点题：基期量、现期比重、增长率等基础公式的直接应用。',
            '方法不会': '资料分析技巧题：考查「先看选项→定方法」（截位直除/差分/化除为乘/百化分）。',
            '粗心': '资料分析易错题：选项数字相近、单位换算、小数点位置等容易粗心错的。',
          };
          ensureAiQuestionCols();
          let recentStems = [];
          try { recentStems = pdb.prepare("SELECT prompt FROM ai_point_questions WHERE kind='reason' AND point = ? ORDER BY id DESC LIMIT 8").all(reason).map((r) => String(r.prompt || '').slice(0, 50)); } catch { /* ignore */ }
          const prompt = `你是行测命题人。学员最近的错因统计里「${reason}」最多。请针对这个错因，出 ${n} 道行测单选题（资料分析为主，难度中等）。
【错因对应的题型要求】${GUIDE[reason] || '针对该错因设计能练到它的小题。'}
${recentStems.length ? '【最近已出过的题（不要重复，换情境/换数字）】\n' + recentStems.map((s2) => '· ' + s2).join('\n') + '\n' : ''}
【输出要求】严格只输出 JSON 数组（不要解释、不要 markdown 代码块）：
[{"prompt":"题干（可含简短数据）","options":["A. …","B. …","C. …","D. …"],"answer":"B","answer_index":1,"analysis":"解析（≤120字，点出关键一步与陷阱）"}]
硬性要求：每题的 answer_index 是 0 开始的索引，必须与 answer 一致；每题必须自己算一遍；不要出「以上都对」；不要照抄真题。`;
          const r = await callAgent(agent, prompt, { feature: 'reason-drill' });
          if (r.error) return json(res, 200, { ok: false, notice: r.error });
          const ss = String(r.content || '');
          const a0 = ss.indexOf('['), b0 = ss.lastIndexOf(']');
          let list = null;
          if (a0 >= 0 && b0 > a0) { try { list = JSON.parse(ss.slice(a0, b0 + 1)); } catch { list = null; } }
          if (!Array.isArray(list) || !list.length) return json(res, 200, { ok: false, notice: '生成结果无法解析，请重试' });
          const LETTERS8 = 'ABCDEFGH';
          const questions = list.slice(0, n).map((x) => {
            const options = Array.isArray(x.options) ? x.options.map(String) : [];
            let ai = Number.isFinite(Number(x.answer_index)) ? Number(x.answer_index) : -1;
            if (ai < 0 && x.answer) { const tt = String(x.answer).trim().toUpperCase().replace(/[^A-H]/g, ''); ai = tt ? LETTERS8.indexOf(tt[0]) : -1; }
            if (ai < 0 && x.answerIndex != null) ai = Number(x.answerIndex);
            return { prompt: String(x.prompt || '').trim(), options, answer: String(x.answer || (ai >= 0 ? LETTERS8[ai] : '')), answerIndex: ai, analysis: String(x.analysis || '') };
          }).filter((q) => q.prompt && q.options.length >= 2);
          if (!questions.length) return json(res, 200, { ok: false, notice: '生成结果为空，请重试' });
          // 审题复核（xingce-verifier）：不过的剔除
          let verifiedNote = '';
          { const vres = await verifyAiQuestions(questions); verifiedNote = vres.note; if (vres.passed.length && vres.passed.length < questions.length) questions = vres.passed; }
          if (!questions.length) return json(res, 200, { ok: false, notice: '二次校验未通过，请重试' });
          // 入统一 AI 题库（ai_point_questions，kind='reason'）→ 返回 aipt-<rowid> 稳定 qid
          const batchId = String(Date.now());
          try {
            const insR = pdb.prepare('INSERT INTO ai_point_questions (batch_id, point, material, prompt, options, answer_index, analysis, source_title, source_url, kind, source, agent, verified) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)');
            for (const q of questions) {
              const qinfo = insR.run(batchId, reason, '', q.prompt, JSON.stringify(q.options), q.answerIndex, q.analysis, '', '', 'reason', 'reason-drill', agent.role || '', 1);
              q.qid = 'aipt-' + Number(qinfo.lastInsertRowid);
            }
          } catch { /* 保存失败不影响出题 */ }
          return json(res, 200, { ok: true, reason, batchId, verified: true, verifiedNote, questions });
        } catch (e) { return json(res, 200, { ok: false, notice: '生成失败：' + e.message }); }
      }
      // AI 错题 → 同类题再练：按 AI 错题的考点/错因再出 N 道（命题官 + 审题官 + 统一题池）
      if (pathname === '/api/ai/similar-drill' && req.method === 'POST') {
        try {
          let sb = ''; sb = await readBody(req);
          let p = {}; try { p = JSON.parse(sb || '{}') || {}; } catch { return err(res, 400, '请求体不是合法 JSON'); }
          const rawIds = Array.isArray(p.ids) ? p.ids : [];
          const rowIds = rawIds.map((x) => Number(String(x).replace(/^aipt-/, ''))).filter((x) => Number.isFinite(x) && x > 0).slice(0, 8);
          if (!rowIds.length) return json(res, 200, { ok: false, notice: '没有可用的 AI 错题' });
          const n = Math.min(Math.max(Number(p.n || 3), 1), 5);
          ensureAiQuestionCols();
          const ph = rowIds.map(() => '?').join(',');
          let srcRows = [];
          try { srcRows = pdb.prepare(`SELECT id, point, kind, prompt, material FROM ai_point_questions WHERE id IN (${ph})`).all(...rowIds); } catch { srcRows = []; }
          if (!srcRows.length) return json(res, 200, { ok: false, notice: '这些 AI 错题已不在题池里（可能被删除）' });
          const points = [...new Set(srcRows.map((r) => String(r.point || '').trim()).filter(Boolean))].slice(0, 4);
          const stems = srcRows.slice(0, 8).map((r) => '· ' + String(r.prompt || '').replace(/\s+/g, ' ').slice(0, 70));
          const agent = getAgentOr('xingce-proposer');
          if (!agent || !agent.api_key) return json(res, 200, { ok: false, notice: '未配置 AI api_key' });
          const prompt = `你是行测资料分析命题人。学员刚做错了下面这些 AI 练习题，请针对【相同的考点/错因】再出 ${n} 道**新的**资料分析单选题，帮助他巩固。

【涉及考点】${points.join('、') || '资料分析'}
【做错的题干（不要重复，换情境/换数字）】
${stems.join('\n') || '（无）'}

【硬性要求】
1. 每题必须考【相同的考点/错因】（${points.join('、') || '资料分析'}），但题干情境、数据、问法都要换新，不得与上面错题重复；
2. 每题自带一段简短材料（100-220 字）；材料数据必须是真实公开统计（优先 2023-2025 年《国民经济和社会发展统计公报》等权威数据）；不确定的数字不要编；
3. 4 个选项只有 1 个正确；answer_index 是 0 开始的索引；必须自己算一遍，确保选项数值与 answer_index 一致；
4. analysis ≤120 字：写清列式/估算、得数，并点出陷阱；
5. 选项文本不要带「A.」等前缀；
6. 严格只输出 JSON 数组，不要解释、不要 markdown：
[{"material":"…","prompt":"…","options":["…","…","…","…"],"answer_index":0,"analysis":"…"}]`;
          const r = await callAgent(agent, prompt, { feature: 'similar-drill' });
          if (r.error) return json(res, 200, { ok: false, notice: r.error });
          const ss = String(r.content || '');
          const a0 = ss.indexOf('['), b0 = ss.lastIndexOf(']');
          let list = null; if (a0 >= 0 && b0 > a0) { try { list = JSON.parse(ss.slice(a0, b0 + 1)); } catch { list = null; } }
          if (!Array.isArray(list) || !list.length) return json(res, 200, { ok: false, notice: 'AI 返回格式无法解析，请重试' });
          const stripOpt = (o) => String(o ?? '').trim().replace(/^\s*[A-H]\s*[\.．、:：\)）]\s*/, '').trim();
          let questions = list.slice(0, n).map((x) => {
            const options = (Array.isArray(x.options) ? x.options : []).map(stripOpt).filter(Boolean).slice(0, 4);
            let ai = Number.isFinite(Number(x.answer_index)) ? Number(x.answer_index) : -1;
            return { material: String(x.material || '').trim(), prompt: String(x.prompt || '').trim(), options, answerIndex: ai, analysis: String(x.analysis || '').trim() };
          }).filter((q) => q.prompt && q.options.length >= 2 && q.answerIndex >= 0 && q.answerIndex < q.options.length);
          if (!questions.length) return json(res, 200, { ok: false, notice: '生成结果不完整，请重试' });
          let verifiedNote = '';
          { const vres = await verifyAiQuestions(questions); verifiedNote = vres.note; if (vres.passed.length && vres.passed.length < questions.length) questions = vres.passed; }
          if (!questions.length) return json(res, 200, { ok: false, notice: '二次校验未通过，请重试' });
          const batchId = String(Date.now());
          const pointLabel = points.join(' / ').slice(0, 40) || '同类题';
          try {
            const insS = pdb.prepare('INSERT INTO ai_point_questions (batch_id, point, material, prompt, options, answer_index, analysis, source_title, source_url, kind, source, agent, verified) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)');
            for (const q of questions) {
              const qinfo = insS.run(batchId, pointLabel, q.material, q.prompt, JSON.stringify(q.options), q.answerIndex, q.analysis, '', '', 'similar', 'similar-drill', agent.role || '', 1);
              q.qid = 'aipt-' + Number(qinfo.lastInsertRowid);
            }
          } catch { /* 保存失败不影响出题 */ }
          return json(res, 200, { ok: true, point: pointLabel, batchId, verified: true, verifiedNote, questions });
        } catch (e) { return json(res, 200, { ok: false, notice: '生成失败：' + e.message }); }
      }
      // ===== 申论整卷：AI 命题（材料 + 小题 + 大作文） =====
      if (pathname === '/api/shenlun/ai-paper' && req.method === 'POST') {
        try {
          let ab = '';
          ab = await readBody(req);
          let p = {};
          try { p = JSON.parse(ab || '{}') || {}; } catch { return err(res, 400, '请求体不是合法 JSON'); }
          const topic = String(p.topic || '').trim().slice(0, 40);
          const agent = getAgentOr('shenlun-proposer');
          if (!agent || !agent.api_key) return json(res, 200, { ok: false, notice: '申论批改 AI 未配置 api_key' });
          const prompt = `你是申论命题专家。请按近年公务员《申论》命题规律，原创一套模拟卷（${topic ? '主题：' + topic : '从基层治理、乡村振兴、数字经济、文化传承、生态文明、民生保障中选一个'}），供考生做 180 分钟整卷模考。
【要求】
- 材料 3-4 则（合计 1500-2500 字）：每则 300-700 字，题材不同但围绕同一主题，含案例/数据/观点（可合理虚构但需像真题）。
- 题目 3 道：第 1 题归纳概括（15-20 分，≤200 字）；第 2 题综合分析或提出对策或应用文（20-25 分，400-500 字）；第 3 题大作文（40 分，1000-1200 字）。题干要写清「根据给定资料X」「不超过 N 字」「（XX 分）」。
- 不许照抄真实真题。
【严格只输出一个 JSON 对象，不要解释文字】：
{"title":"2026 年申论模拟卷 · <主题>","topic":"<主题>","materials":[{"title":"给定资料1","text":"…"},{"title":"给定资料2","text":"…"},{"title":"给定资料3","text":"…"}],"questions":[{"type":"归纳概括","stem":"…（15分）…不超过200字","fullScore":15},{"type":"综合分析","stem":"…","fullScore":25},{"type":"大作文","stem":"…（40分）…1000-1200字","fullScore":40}]}
材料正文里用 \\n 换行（不要用 markdown）。`;
          const r = await callAgent(agent, prompt, { feature: 'shenlun-ai-paper' });
          if (r.error) return json(res, 200, { ok: false, notice: r.error });
          const ss = String(r.content || '');
          let obj = null;
          try { const mm = ss.match(/\{[\s\S]*\}/); obj = mm ? JSON.parse(mm[0]) : null; } catch { obj = null; }
          if (!obj || !Array.isArray(obj.materials) || !Array.isArray(obj.questions) || !obj.questions.length) return json(res, 200, { ok: false, notice: 'AI 返回格式无法解析，请重试' });
          const paper = { title: String(obj.title || 'AI 申论模拟卷'), topic: String(obj.topic || topic || ''), materials: obj.materials.map((m) => ({ title: String(m.title || ''), text: String(m.text || '') })), questions: obj.questions.map((q) => ({ type: String(q.type || '申论'), stem: String(q.stem || q.question || ''), fullScore: Number(q.fullScore || q.score || 0) || null })).filter((q) => q.stem) };
          if (!paper.questions.length) return json(res, 200, { ok: false, notice: 'AI 返回的题目为空，请重试' });
          pdb.exec("CREATE TABLE IF NOT EXISTS ai_shenlun_papers (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT, topic TEXT, materials TEXT, questions TEXT, created_at TEXT DEFAULT (datetime('now','localtime')))");
          const inf = pdb.prepare('INSERT INTO ai_shenlun_papers (title, topic, materials, questions) VALUES (?,?,?,?)').run(paper.title, paper.topic, JSON.stringify(paper.materials), JSON.stringify(paper.questions));
          return json(res, 200, { ok: true, paper: { id: Number(inf.lastInsertRowid), ...paper } });
        } catch (e) { return json(res, 200, { ok: false, notice: '生成失败：' + e.message }); }
      }
      // 我的 AI 申论卷：列表 / 详情 / 删除
      if (pathname === '/api/shenlun/ai-papers' && req.method === 'GET') {
        try {
          pdb.exec("CREATE TABLE IF NOT EXISTS ai_shenlun_papers (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT, topic TEXT, materials TEXT, questions TEXT, created_at TEXT DEFAULT (datetime('now','localtime')))");
          const rows = pdb.prepare('SELECT id, title, topic, materials, questions, created_at FROM ai_shenlun_papers ORDER BY id DESC LIMIT 100').all();
          return json(res, 200, { papers: rows.map((r) => { let qn = 0, mc = 0; try { qn = JSON.parse(r.questions || '[]').length; } catch { /* ignore */ } try { mc = JSON.parse(r.materials || '[]').reduce((s, m) => s + String(m.text || '').length, 0); } catch { /* ignore */ } return { id: r.id, title: r.title, topic: r.topic || '', questionCount: qn, materialChars: mc, created_at: r.created_at }; }) });
        } catch (e) { return json(res, 200, { papers: [], notice: e.message }); }
      }
      if (pathname === '/api/shenlun/ai-paper' && req.method === 'GET') {
        try {
          const pid = Number(url.searchParams.get('id') || 0);
          const row = pdb.prepare('SELECT * FROM ai_shenlun_papers WHERE id = ?').get(pid);
          if (!row) return json(res, 200, { ok: false, notice: '试卷不存在' });
          let materials = [], questions = [];
          try { materials = JSON.parse(row.materials || '[]'); } catch { /* ignore */ }
          try { questions = JSON.parse(row.questions || '[]'); } catch { /* ignore */ }
          return json(res, 200, { ok: true, paper: { id: row.id, title: row.title, topic: row.topic || '', materials, questions }, created_at: row.created_at });
        } catch (e) { return json(res, 200, { ok: false, notice: e.message }); }
      }
      if (pathname === '/api/shenlun/ai-paper' && req.method === 'DELETE') {
        try { const pid = Number(url.searchParams.get('id') || 0); pdb.prepare('DELETE FROM ai_shenlun_papers WHERE id = ?').run(pid); return json(res, 200, { ok: true }); } catch (e) { return json(res, 200, { ok: false, notice: e.message }); }
      }
      // ===== 考点一页纸（非资料分析）：AI 生成 / 读取 =====
      if (pathname === '/api/distill/ai-cards' && req.method === 'GET') {
        try {
          pdb.exec("CREATE TABLE IF NOT EXISTS ai_cards (module TEXT PRIMARY KEY, cards TEXT, created_at TEXT DEFAULT (datetime('now','localtime')))");
          const mod = String(url.searchParams.get('module') || '').trim();
          if (!mod) return json(res, 200, { cards: [] });
          const row = pdb.prepare('SELECT cards FROM ai_cards WHERE module = ?').get(mod);
          let cards = []; try { cards = row ? JSON.parse(row.cards || '[]') : []; } catch { cards = []; }
          return json(res, 200, { module: mod, cards });
        } catch (e) { return json(res, 200, { cards: [], notice: e.message }); }
      }
      if (pathname === '/api/distill/ai-cards' && req.method === 'POST') {
        try {
          let cb2 = ''; cb2 = await readBody(req);
          let p = {}; try { p = JSON.parse(cb2 || '{}') || {}; } catch { return err(res, 400, '请求体不是合法 JSON'); }
          const mod = String(p.module || '').trim().slice(0, 20);
          if (!mod) return err(res, 400, '缺少 module');
          const agent = mod.includes('申论') ? getAgentOr('shenlun-proposer') : getAgentOr('xingce-proposer');
          if (!agent || !agent.api_key) return json(res, 200, { ok: false, notice: '未配置 AI api_key' });
          const prompt = `你是公务员考试教研老师。请为「${mod}」整理一张考前「考点一页纸」：给出 6-8 个该模块最高频的考点 / 题型，每个一张卡：
- point：考点 / 题型名（≤12 字）
- method：怎么想 / 怎么做（≤60 字，一句可操作的方法或公式）
- trap：常见陷阱 / 易错点（≤50 字）
【严格只输出 JSON 数组，不要解释文字】
[{"point":"…","method":"…","trap":"…"}]`;
          const r = await callAgent(agent, prompt, { feature: 'ai-cards' });
          if (r.error) return json(res, 200, { ok: false, notice: r.error });
          const ss = String(r.content || '');
          const a0 = ss.indexOf('['), b0 = ss.lastIndexOf(']');
          let list = null; if (a0 >= 0 && b0 > a0) { try { list = JSON.parse(ss.slice(a0, b0 + 1)); } catch { list = null; } }
          if (!Array.isArray(list) || !list.length) return json(res, 200, { ok: false, notice: 'AI 返回格式无法解析，请重试' });
          const cards = list.slice(0, 10).map((x) => ({ point: String(x.point || '').trim(), method: String(x.method || '').trim(), trap: String(x.trap || '').trim() })).filter((x) => x.point && (x.method || x.trap));
          if (!cards.length) return json(res, 200, { ok: false, notice: '生成结果为空' });
          pdb.exec("CREATE TABLE IF NOT EXISTS ai_cards (module TEXT PRIMARY KEY, cards TEXT, created_at TEXT DEFAULT (datetime('now','localtime')))");
          pdb.prepare('INSERT OR REPLACE INTO ai_cards (module, cards) VALUES (?, ?)').run(mod, JSON.stringify(cards));
          return json(res, 200, { ok: true, module: mod, cards });
        } catch (e) { return json(res, 200, { ok: false, notice: '生成失败：' + e.message }); }
      }
      // 删除一条 AI 时政 / 常识
      if (pathname === '/api/ai-daily' && req.method === 'DELETE') {
        const id = Number(url.searchParams.get('id') || 0);
        if (!id) return err(res, 400, '缺少 id');
        try { pdb.prepare('DELETE FROM ai_daily WHERE id = ?').run(id); } catch { /* ignore */ }
        return json(res, 200, { ok: true });
      }
      // ★ 考点热力图 · AI 出题：先联网搜索最新统计数据 → 按考点命题
      if (pathname === '/api/distill/ai-practice' && req.method === 'POST') {
        try {
          let ab = ''; ab = await readBody(req);
          let p = {}; try { p = JSON.parse(ab || '{}') || {}; } catch { return err(res, 400, '请求体不是合法 JSON'); }
          const point = String(p.point || '').trim().slice(0, 20) || '综合分析';
          const n = Math.min(Math.max(Number(p.n || 3), 1), 5);
          const agent = getAgentOr('xingce-proposer');
          if (!agent || !agent.api_key) return json(res, 200, { ok: false, notice: '未配置 AI api_key' });
          // 1) 该考点的真题特征（干净蒸馏优先）
          let ctxRows = [];
          try { ctxRows = pdb.prepare("SELECT ask_model, fast_method, traps FROM question_distill WHERE subject = '公务员·行测' AND point_l3 = ? AND TRIM(COALESCE(doubt,'')) = '' AND TRIM(COALESCE(fast_method,'')) <> '' ORDER BY RANDOM() LIMIT 3").all(point); } catch { /* ignore */ }
          if (!ctxRows.length) { try { ctxRows = pdb.prepare("SELECT ask_model, fast_method, traps FROM question_distill WHERE subject = '公务员·行测' AND point_l3 = ? AND TRIM(COALESCE(fast_method,'')) <> '' ORDER BY RANDOM() LIMIT 3").all(point); } catch { /* ignore */ } }
          // 1.5) 去重 + 学员该考点学情（共享上下文）
          ensureAiQuestionCols();
          let recentStems = [];
          try { recentStems = pdb.prepare("SELECT prompt FROM ai_point_questions WHERE kind='point' AND point = ? ORDER BY id DESC LIMIT 8").all(point).map((r) => String(r.prompt || '').slice(0, 50)); } catch { /* ignore */ }
          let userRateText = '';
          try {
            const pr = pdb.prepare("SELECT COUNT(*) n, SUM(CASE WHEN r.is_correct = 1 THEN 1 ELSE 0 END) c FROM practice_records r JOIN question_distill d ON d.question_id = r.question_id WHERE d.subject = '公务员·行测' AND d.point_l3 = ?").get(point);
            if (pr && Number(pr.n) > 0) userRateText = '学员该考点历史作答 ' + pr.n + ' 次，正确率 ' + Math.round((Number(pr.c || 0) / Number(pr.n)) * 100) + '%（' + (Number(pr.c || 0) / Number(pr.n) < 0.6 ? '偏弱，可略偏基础/中等' : '尚可，可正常难度') + '）。';
          } catch { /* ignore */ }
          // 2) 联网搜索最新统计公报并抓取正文
          const y = new Date().getFullYear() - 1;
          let source = null;
          let snippetText = '';
          try {
            let results = await bingSearchSnippets(`${y}年 国民经济和社会发展统计公报 国家统计局`, 8);
            if (!results.length) { await new Promise((r2) => setTimeout(r2, 900)); results = await bingSearchSnippets(`${y}年 国民经济和社会发展统计公报 国家统计局`, 8); }
            const hit = results.find((x) => /统计公报/.test(x.title) && /stats\.gov\.cn/.test(x.url || '')) || results.find((x) => /统计公报/.test(x.title)) || null;
            if (hit) {
              source = { title: hit.title, url: hit.url || '', year: y };
              snippetText = results.slice(0, 6).map((x) => x.title + '：' + x.snippet).join('\n');
              if (hit.url) {
                try {
                  const pr = await fetch(hit.url, { headers: { 'User-Agent': SEARCH_UA }, signal: AbortSignal.timeout(20000) });
                  if (pr.ok) {
                    const plain = htmlToPlainText(await pr.text());
                    const ex = extractStatsExcerpt(plain);
                    if (ex && ex.length > 500) source.excerpt = ex;
                  }
                } catch { /* 抓取失败则用摘要 */ }
              }
            }
          } catch { /* ignore search error */ }
          let dataText = source && source.excerpt ? source.excerpt : snippetText;
          // 搜索失败 → 用上一次成功的统计公报缓存兜底
          try {
            pdb.exec("CREATE TABLE IF NOT EXISTS search_cache (key TEXT PRIMARY KEY, data TEXT, updated_at TEXT DEFAULT (datetime('now','localtime')))");
            if (!dataText) {
              const cc = pdb.prepare('SELECT data FROM search_cache WHERE key = ?').get('stats_' + y);
              if (cc && cc.data) { try { const cj = JSON.parse(cc.data); if (cj.dataText) { dataText = cj.dataText; if (!source) source = cj.source || null; } } catch { /* ignore */ } }
            } else if (source) {
              try { pdb.prepare('INSERT OR REPLACE INTO search_cache (key, data, updated_at) VALUES (?, ?, datetime(\'now\',\'localtime\'))').run('stats_' + y, JSON.stringify({ dataText, source: { title: source.title || '', url: source.url || '', year: source.year || y } })); } catch { /* ignore */ }
            }
          } catch { /* ignore cache */ }
          if (!dataText) return json(res, 200, { ok: false, notice: '联网搜索暂不可用（无结果），请稍后重试' });
          const ctxText = ctxRows.map((r) => `· 问法：${String(r.ask_model || '').slice(0, 70)}；快解：${String(r.fast_method || '').slice(0, 70)}；陷阱：${String(r.traps || '').slice(0, 70)}`).join('\n');
          const prompt = `你是行测资料分析命题人。请围绕考点「${point}」原创 ${n} 道资料分析单选题，用于考点专项练习。

【该考点的真题特征（来自真题蒸馏）】
${ctxText || '（暂无）'}
${userRateText ? '\n【学员情况】' + userRateText : ''}${recentStems.length ? '\n【近期已出过的题干（不要重复，换情境/换数字）】\n' + recentStems.map((s2) => '· ' + s2).join('\n') : ''}

【可用的最新公开统计数据（来自网络搜索：${(source && source.title) || ''}）】
${dataText}

【硬性要求】
1. 每题自带一段简短材料（100-220 字），材料中的数据、年份、单位必须来自上面的搜索内容，不得编造；不同题可以用不同数据。
2. 题目必须考「${point}」，题干写清问法；4 个选项只有 1 个正确。
3. answer_index 是 0 开始的索引（0=A,1=B,2=C,3=D）；必须自己算一遍，确保选项数值与 answer_index 完全一致。
4. analysis ≤120 字：写清列式/估算、得数，并点出陷阱。
5. 选项文本不要带「A.」这一类前缀（前端会自动加字母）。
6. 严格只输出 JSON 数组，不要解释、不要 markdown：
[{"material":"…","prompt":"…","options":["…","…","…","…"],"answer_index":0,"analysis":"…"}]`;
          const r = await callAgent(agent, prompt, { feature: 'ai-practice' });
          if (r.error) return json(res, 200, { ok: false, notice: r.error });
          const ss = String(r.content || '');
          const a0 = ss.indexOf('['), b0 = ss.lastIndexOf(']');
          let list = null; if (a0 >= 0 && b0 > a0) { try { list = JSON.parse(ss.slice(a0, b0 + 1)); } catch { list = null; } }
          if (!Array.isArray(list) || !list.length) return json(res, 200, { ok: false, notice: 'AI 返回格式无法解析，请重试' });
          const stripOpt = (o) => String(o ?? '').trim().replace(/^\s*[A-H]\s*[\.．、:：\)）]\s*/, '').trim();
          let questions = list.slice(0, n).map((x) => {
            const options = (Array.isArray(x.options) ? x.options : []).map(stripOpt).filter(Boolean).slice(0, 4);
            let ai = Number.isFinite(Number(x.answer_index)) ? Number(x.answer_index) : -1;
            if (ai < 0 && x.answer_index != null) ai = Number(x.answer_index);
            return { material: String(x.material || '').trim(), prompt: String(x.prompt || '').trim(), options, answerIndex: ai, analysis: String(x.analysis || '').trim() };
          }).filter((q) => q.prompt && q.options.length >= 2 && q.answerIndex >= 0 && q.answerIndex < q.options.length);
          if (!questions.length) return json(res, 200, { ok: false, notice: '生成结果不完整，请重试' });
          // 二次校验：走统一审题复核（xingce-verifier）逐题验算，不合格的题剔除
          let verifiedNote = '';
          { const vres = await verifyAiQuestions(questions); verifiedNote = vres.note; if (vres.passed.length && vres.passed.length < questions.length) questions = vres.passed; }
          if (!questions.length) return json(res, 200, { ok: false, notice: '二次校验未通过，请重试' });
          const batchId = String(Date.now());
          try {
            ensureAiQuestionCols();
            const insQ = pdb.prepare('INSERT INTO ai_point_questions (batch_id, point, material, prompt, options, answer_index, analysis, source_title, source_url, kind, source, agent, verified) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)');
            for (const q of questions) { const qinfo = insQ.run(batchId, point, q.material, q.prompt, JSON.stringify(q.options), q.answerIndex, q.analysis, (source && source.title) || '', (source && source.url) || '', 'point', 'ai-practice', agent.role || '', 1); q.qid = 'aipt-' + Number(qinfo.lastInsertRowid); }
          } catch { /* 保存失败不影响出题 */ }
          return json(res, 200, { ok: true, point, batchId, verified: true, verifiedNote, source: { title: (source && source.title) || '', url: (source && source.url) || '', year: (source && source.year) || y, chars: dataText.length, fromExcerpt: !!(source && source.excerpt) }, questions });
        } catch (e) { return json(res, 200, { ok: false, notice: '生成失败：' + e.message }); }
      }
      // 我的 AI 考点新题：列表 / 详情 / 删除
      if (pathname === '/api/distill/ai-practice/list' && req.method === 'GET') {
        try {
          pdb.exec("CREATE TABLE IF NOT EXISTS ai_point_questions (id INTEGER PRIMARY KEY AUTOINCREMENT, batch_id TEXT, point TEXT, material TEXT, prompt TEXT, options TEXT, answer_index INTEGER, analysis TEXT, source_title TEXT, source_url TEXT, created_at TEXT DEFAULT (datetime('now','localtime')))");
          ensureAiQuestionCols();
          const rows = pdb.prepare("SELECT batch_id, point, COUNT(*) n, MIN(created_at) created_at, MIN(source_title) source_title, MIN(COALESCE(kind, 'point')) kind FROM ai_point_questions GROUP BY batch_id ORDER BY batch_id DESC LIMIT 40").all();
          return json(res, 200, { batches: rows.map((r) => ({ batchId: String(r.batch_id), point: r.point || '', n: Number(r.n || 0), created_at: r.created_at || '', source_title: r.source_title || '', kind: r.kind || 'point' })) });
        } catch (e) { return json(res, 200, { batches: [], notice: e.message }); }
      }
      if (pathname === '/api/distill/ai-practice/batch' && req.method === 'GET') {
        try {
          const bid = String(url.searchParams.get('batchId') || '');
          if (!bid) return err(res, 400, '缺少 batchId');
          ensureAiQuestionCols();
          const rows = pdb.prepare('SELECT * FROM ai_point_questions WHERE batch_id = ? ORDER BY id').all(bid);
          if (!rows.length) return json(res, 200, { ok: false, notice: '这套题不存在' });
          const questions = rows.map((r) => { let opts = []; try { opts = JSON.parse(r.options || '[]'); } catch { /* ignore */ } return { qid: 'aipt-' + r.id, material: r.material || '', prompt: r.prompt || '', options: opts, answerIndex: Number(r.answer_index), analysis: r.analysis || '' }; });
          return json(res, 200, { ok: true, batchId: bid, point: rows[0].point || '', kind: rows[0].kind || 'point', created_at: rows[0].created_at || '', questions });
        } catch (e) { return json(res, 200, { ok: false, notice: e.message }); }
      }
      if (pathname === '/api/distill/ai-practice/batch' && req.method === 'DELETE') {
        try { const bid = String(url.searchParams.get('batchId') || ''); pdb.prepare('DELETE FROM ai_point_questions WHERE batch_id = ?').run(bid); return json(res, 200, { ok: true }); } catch (e) { return json(res, 200, { ok: false, notice: e.message }); }
      }
      // 搜题：题干关键词 LIKE（限 30 条）
      if (pathname === '/api/search' && req.method === 'GET') {
        const q = String(url.searchParams.get('q') || '').trim();
        const limit = Math.min(Math.max(Number(url.searchParams.get('limit') || 20), 1), 50);
        if (!q) return json(res, 200, { q, total: 0, list: [] });
        const scKey = q + '|' + limit;
        const scHit = searchCache.get(scKey);
        if (scHit && Date.now() - scHit.t < 300000) return json(res, 200, scHit.data);
        try {
          const like = '%' + q.replace(/[\\%_]/g, (m) => '\\' + m) + '%';
          const rows = db.prepare("SELECT q.questionId AS id, q.paperId, q.chapter, q.type, q.content, p.name AS paperName, p.subjectName AS subject FROM questions q JOIN papers p ON p.id = q.paperId WHERE q.content LIKE ? ESCAPE '\\' LIMIT ?").all(like, limit);
          const scPayload = { q, total: rows.length, list: rows };
          if (searchCache.size > 100) searchCache.clear();
          searchCache.set(scKey, { t: Date.now(), data: scPayload });
          return json(res, 200, scPayload);
        } catch (e) { return json(res, 200, { q, total: 0, list: [], notice: e.message }); }
      }
      // [恢复] /api/question
      if (pathname === '/api/question' && req.method === 'GET') {
        const raw = url.searchParams.get('id') || '';
        // 自定义题：custom- 前缀 → 从 custom_questions 取（错题/收藏重做入口）
        if (String(raw).startsWith('custom-')) {
          const cid = Number(String(raw).replace(/^custom-/, ''));
          const cr = pdb.prepare('SELECT * FROM custom_questions WHERE id = ?').get(cid);
          if (!cr) return err(res, 404, '题目不存在');
          const b = pdb.prepare('SELECT name, subject FROM custom_batches WHERE id = ?').get(cr.batch_id) || {};
          const { contentHtml, materialHtml } = customQuestionHtml({ ...cr, images: parseImages(cr.images) });
          return json(res, 200, {
            questionId: String(raw), id: String(raw), type: 'custom',
            content: cr.prompt, contentHtml, material: cr.material || '', materialHtml,
            options: JSON.parse(cr.options || '[]'), answer: cr.answer || '', answerIndex: cr.answer_index == null ? -1 : Number(cr.answer_index),
            analysis: cr.analysis || '',
            subject: (b.subject || '自定义').trim() || '自定义', chapter: b.name || '',
          });
        }
        // AI 时政/常识刷题：aid-<ai_daily.id>-<index>
        if (String(raw).startsWith('aid-')) {
          try {
            const mm = String(raw).match(/^aid-(\d+)-(\d+)$/);
            if (mm) {
              const it = pdb.prepare('SELECT * FROM ai_daily WHERE id = ?').get(Number(mm[1]));
              const z = it ? (JSON.parse(it.quiz || '[]') || [])[Number(mm[2])] : null;
              if (z) return json(res, 200, { questionId: String(raw), id: String(raw), type: 1, content: z.question, contentHtml: '', material: '', options: z.options || [], answer: 'ABCDEFGH'[Number(z.answerIndex) || 0] || '', answerIndex: Number(z.answerIndex) || 0, analysis: z.analysis || '', subject: '公务员·行测', chapter: 'AI ' + (it.kind === 'shizheng' ? '时政' : '常识') });
            }
          } catch { /* ignore */ }
          return err(res, 404, '题目不存在');
        }
        // AI 考点新题：aipt-<rowid> → ai_point_questions
        if (String(raw).startsWith('aipt-')) {
          try {
            const ar = pdb.prepare('SELECT * FROM ai_point_questions WHERE id = ?').get(Number(String(raw).replace(/^aipt-/, '')));
            if (ar) {
              const opts = JSON.parse(ar.options || '[]');
              const mat = ar.material || '';
              const matHtml = mat.split(/\n{2,}/).map((t) => '<p>' + String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/\n/g, '<br>') + '</p>').join('');
              return json(res, 200, { questionId: String(raw), id: String(raw), type: 1, content: ar.prompt, contentHtml: '', material: mat, materialHtml: matHtml, options: opts, answer: 'ABCDEFGH'[Number(ar.answer_index)] || '', answerIndex: Number(ar.answer_index), analysis: ar.analysis || '', subject: '公务员·行测', chapter: 'AI 考点新题 · ' + (ar.point || '') });
            }
          } catch { /* ignore */ }
          return err(res, 404, '题目不存在');
        }
        const id = Number(raw);
        if (!id) return err(res, 400, '缺少 id');
        const q = qQuestionById.get(id);
        if (!q) return err(res, 404, '题目不存在');
        const subject = pdb.prepare('SELECT subjectName FROM tiku.papers WHERE id = ?').get(q.paperId)?.subjectName ?? '';
        // 材料组信息（与 /api/practice 同构）：错题本/收藏夹单题重练也要显示给定材料
        const [enriched] = enrichGroups([q], subject, null);
        return json(res, 200, { ...(enriched || toQuestion(q)), subject });
      }

      // ---------- 自定义题库：批次进度 / 单题增删改 / 拆分合并 / 清图 / 补答案 / 设分类 ----------
      if (pathname === '/api/custom/batches/progress' && req.method === 'GET') {
        const only = Number(url.searchParams.get('batch_id') || 0);
        const rows = pdb.prepare(`
          SELECT c.batch_id AS bid,
                 COUNT(*) AS total,
                 SUM(CASE WHEN r.question_id IS NOT NULL THEN 1 ELSE 0 END) AS done,
                 SUM(CASE WHEN r.is_correct = 1 THEN 1 ELSE 0 END) AS correct
          FROM custom_questions c
          LEFT JOIN practice_records r ON r.question_id = 'custom-' || c.id
          GROUP BY c.batch_id
        `).all();
        const progress = rows.map((r) => ({ id: Number(r.bid), total: Number(r.total), done: Number(r.done), correct: Number(r.correct) }));
        if (only) {
          const p0 = progress.find((x) => x.id === only) || { id: only, total: 0, done: 0, correct: 0 };
          return json(res, 200, p0);
        }
        return json(res, 200, { progress });
      }
      if (pathname === '/api/custom/questions/split' && req.method === 'POST') {
        let body = '';
        body = await readBody(req);
        let p = {};
        try { p = JSON.parse(body || '{}') || {}; } catch { return err(res, 400, '请求体不是合法 JSON'); }
        const qid = Number(p.id || 0);
        if (!qid || !p.top || !p.bottom) return err(res, 400, '缺少 id / top / bottom');
        const row = pdb.prepare('SELECT * FROM custom_questions WHERE id = ?').get(qid);
        if (!row) return err(res, 404, '题目不存在');
        try {
          pdb.exec('BEGIN');
          pdb.prepare('UPDATE custom_questions SET images = ? WHERE id = ?').run(JSON.stringify([{ role: 'stem', dataUrl: p.top }]), qid);
          const ins = pdb.prepare(`INSERT INTO custom_questions
            (batch_id, prompt, material, options, answer, answer_index, analysis, images, material_id, category)
            VALUES (?,?,?,?,?,?,?,?,?,?)`).run(
            row.batch_id, String(p.prompt || row.prompt || '') + '（下半）', row.material || '',
            row.options || '[]', row.answer || '', Number.isFinite(Number(row.answer_index)) ? Number(row.answer_index) : -1,
            row.analysis || '', JSON.stringify([{ role: 'stem', dataUrl: p.bottom }]), row.material_id || '', row.category || '');
          pdb.exec('COMMIT');
          return json(res, 200, { ok: true, id: qid, newId: Number(ins.lastInsertRowid) });
        } catch (e) {
          try { pdb.exec('ROLLBACK'); } catch { /* 忽略 */ }
          return json(res, 200, { ok: false, notice: '拆分失败：' + e.message });
        }
      }
      if (pathname === '/api/custom/questions/update' && req.method === 'POST') {
        let body = '';
        body = await readBody(req);
        let p = {};
        try { p = JSON.parse(body || '{}') || {}; } catch { return err(res, 400, '请求体不是合法 JSON'); }
        const qid = Number(p.id || 0);
        if (!qid) return err(res, 400, '缺少 id');
        const row = pdb.prepare('SELECT * FROM custom_questions WHERE id = ?').get(qid);
        if (!row) return err(res, 404, '题目不存在');
        const ai = Number.isFinite(Number(p.answer_index)) ? Number(p.answer_index) : row.answer_index;
        pdb.prepare(`UPDATE custom_questions SET prompt = ?, options = ?, answer = ?, answer_index = ?, analysis = ?, category = ? WHERE id = ?`).run(
          String(p.prompt ?? row.prompt ?? ''), JSON.stringify(Array.isArray(p.options) ? p.options : JSON.parse(row.options || '[]')),
          String(p.answer ?? row.answer ?? ''), ai, String(p.analysis ?? row.analysis ?? ''),
          String(p.category ?? row.category ?? ''), qid);
        return json(res, 200, { ok: true, id: qid });
      }
      if (pathname === '/api/custom/questions/merge' && req.method === 'POST') {
        let body = '';
        body = await readBody(req);
        let p = {};
        try { p = JSON.parse(body || '{}') || {}; } catch { return err(res, 400, '请求体不是合法 JSON'); }
        const keep = Number(p.keepId || 0);
        const drops = (Array.isArray(p.dropIds) ? p.dropIds : []).map(Number).filter((x) => x > 0 && x !== keep);
        if (!keep || !p.image) return err(res, 400, '缺少 keepId 或 image');
        const row = pdb.prepare('SELECT * FROM custom_questions WHERE id = ?').get(keep);
        if (row) pdb.prepare('UPDATE custom_questions SET images = ? WHERE id = ?').run(JSON.stringify([{ role: 'stem', dataUrl: p.image }]), keep);
        for (const id of drops) { try { pdb.prepare('DELETE FROM custom_questions WHERE id = ?').run(id); } catch { /* 跳过 */ } }
        return json(res, 200, { ok: true, kept: keep, dropped: drops.length });
      }
      if (pathname === '/api/custom/questions/delete' && req.method === 'POST') {
        let body = '';
        body = await readBody(req);
        let p = {};
        try { p = JSON.parse(body || '{}') || {}; } catch { return err(res, 400, '请求体不是合法 JSON'); }
        const list = (Array.isArray(p.ids) ? p.ids : []).map(Number).filter((x) => x > 0);
        if (!list.length) return err(res, 400, '缺少 ids');
        const del = pdb.prepare('DELETE FROM custom_questions WHERE id = ?');
        let deleted = 0;
        withTx(() => { for (const id of list) deleted += del.run(id).changes; });
        return json(res, 200, { ok: true, deleted });
      }
      if (pathname === '/api/custom/batch/clear-images' && req.method === 'POST') {
        let body = '';
        body = await readBody(req);
        let p = {};
        try { p = JSON.parse(body || '{}') || {}; } catch { return err(res, 400, '请求体不是合法 JSON'); }
        const bid = Number(p.id || 0);
        if (!bid) return err(res, 400, '缺少 id');
        const r = pdb.prepare(`UPDATE custom_questions SET images = '[]' WHERE batch_id = ? AND images IS NOT NULL AND images != '[]'`).run(bid);
        return json(res, 200, { ok: true, cleared: r.changes });
      }
      if (pathname === '/api/custom/batch/fill-answers' && req.method === 'POST') {
        let body = '';
        body = await readBody(req);
        let p = {};
        try { p = JSON.parse(body || '{}') || {}; } catch { return err(res, 400, '请求体不是合法 JSON'); }
        const bid = Number(p.id || 0);
        if (!bid) return err(res, 400, '缺少 id');
        const rows = pdb.prepare('SELECT id, options FROM custom_questions WHERE batch_id = ? ORDER BY id ASC').all(bid);
        if (!rows.length) return json(res, 200, { ok: false, notice: '该批次没有题目' });
        const L = 'ABCDEFGH';
        const map = new Map();
        const raw = p.answers;
        if (Array.isArray(raw)) {
          raw.forEach((a, i) => { const t = String(a || '').toUpperCase().replace(/[^A-Z]/g, ''); if (t) map.set(i + 1, t[0]); });
        } else {
          const text = String(raw || '');
          for (const m of text.matchAll(/(\d{1,4})\s*[-~至]\s*(\d{1,4})\s*[:：]?\s*([A-Ha-h]+)/g)) {
            const from = Number(m[1]);
            const str = m[3].toUpperCase().replace(/[^A-H]/g, '');
            for (let k = 0; k < str.length; k++) map.set(from + k, str[k]);
          }
          for (const m of text.matchAll(/(\d{1,4})\s*[.、:：]?\s*([A-Ha-h])(?![A-Za-z])/g)) {
            const n = Number(m[1]);
            if (!map.has(n)) map.set(n, m[2].toUpperCase());
          }
        }
        if (!map.size) return json(res, 200, { ok: false, notice: '没解析出答案（支持 1-5 ABCCD / 1.A 2.B）' });
        const up = pdb.prepare('UPDATE custom_questions SET answer = ?, answer_index = ? WHERE id = ?');
        let filled = 0, skipped = 0;
        withTx(() => {
          rows.forEach((r, i) => {
            const a = map.get(i + 1);
            if (!a) { skipped++; return; }
            let opts = [];
            try { opts = JSON.parse(r.options || '[]'); } catch { opts = []; }
            if (!opts.length) { skipped++; return; }
            const idx = L.indexOf(a);
            if (idx < 0 || idx >= opts.length) { skipped++; return; }
            up.run(a, idx, r.id);
            filled++;
          });
        });
        return json(res, 200, { ok: true, filled, skipped, total: rows.length });
      }

      // 批量分类（按题号范围）：一次给"第 1-5 题"打上模块标签

      // 一键自动分组：把"同一段材料 + 连续小问"识别成一个材料组（只认相同 material，不动其它数据）
      if (pathname === '/api/custom/batch/auto-group' && req.method === 'POST') {
        let body = '';
        body = await readBody(req);
        let p = {};
        try { p = JSON.parse(body || '{}') || {}; } catch { return err(res, 400, '请求体不是合法 JSON'); }
        const bid = Number(p.batchId || 0);
        if (!bid) return err(res, 400, '缺少 batchId');
        const rows = pdb.prepare('SELECT id, material, material_id, prompt FROM custom_questions WHERE batch_id = ? ORDER BY id').all(bid);
        const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
        let groupNo = 0;
        let grouped = 0;
        let i = 0;
        const upd = pdb.prepare('UPDATE custom_questions SET material_id = ? WHERE id = ?');
        withTx(() => {
          while (i < rows.length) {
            const mat = norm(rows[i].material);
            if (mat.length < 60) { i++; continue; }
            let j = i + 1;
            while (j < rows.length && norm(rows[j].material) === mat) j++;
            const run = rows.slice(i, j);
            if (run.length >= 2) {
              groupNo++;
              const mid = 'auto-' + bid + '-' + groupNo;
              for (const r of run) { upd.run(mid, r.id); grouped++; }
            }
            i = j;
          }
        });
        return json(res, 200, { ok: true, groups: groupNo, grouped });
      }      if (pathname === '/api/custom/set-range' && req.method === 'POST') {
        let body = '';
        body = await readBody(req);
        let p = {};
        try { p = JSON.parse(body || '{}') || {}; } catch { return err(res, 400, '请求体不是合法 JSON'); }
        const bid = Number(p.batchId || 0);
        const from = Math.max(1, Number(p.from) || 0);
        const to = Math.max(from, Number(p.to) || 0);
        const category = String(p.category || '').trim().slice(0, 20);
        const sub = String(p.sub || '').trim().slice(0, 30);
        if (!bid || !from || !category) return err(res, 400, '缺少 batchId / from / category');
        const ids = pdb.prepare('SELECT id FROM custom_questions WHERE batch_id = ? ORDER BY id').all(bid).map((r) => r.id);
        const slice = ids.slice(from - 1, to);
        if (!slice.length) return err(res, 400, '题号范围超出本批次题量');
        const upd = pdb.prepare('UPDATE custom_questions SET category = ?, sub = ? WHERE id = ?');
        withTx(() => { for (const qid of slice) upd.run(category, sub, qid); });
        return json(res, 200, { ok: true, updated: slice.length, from, to, category, sub });
      }

      // 批次内已打标的分类统计
      if (pathname === '/api/custom/categories' && req.method === 'GET') {
        const bid = Number(url.searchParams.get('batchId') || 0);
        if (!bid) return err(res, 400, '缺少 batchId');
        const rows = pdb.prepare("SELECT COALESCE(NULLIF(category,''),'未分类') category, COUNT(*) n FROM custom_questions WHERE batch_id = ? GROUP BY category ORDER BY n DESC").all(bid);
        return json(res, 200, { list: rows });
      }      if (pathname === '/api/custom/batch/set-category' && req.method === 'POST') {
        let body = '';
        body = await readBody(req);
        let p = {};
        try { p = JSON.parse(body || '{}') || {}; } catch { return err(res, 400, '请求体不是合法 JSON'); }
        const bid = Number(p.id || 0);
        const category = String(p.category || '').trim().slice(0, 20);
        if (!bid || !category) return err(res, 400, '缺少 id 或 category');
        const r = pdb.prepare("UPDATE custom_questions SET category = ? WHERE batch_id = ? AND (category IS NULL OR category = '')").run(category, bid);
        return json(res, 200, { ok: true, updated: r.changes, category });
      }
      // ===== [恢复] 核心路由：练习 / 组卷 / 记录 / 统计 / 分组（误删后重建） =====
      if (pathname === '/api/practice' && req.method === 'GET') {
        const subject = url.searchParams.get('subject') || '';
        const opts = {
          chapter: url.searchParams.get('chapter') || undefined,
          chapters: url.searchParams.get('chapters') || undefined,
          group: url.searchParams.get('group') || undefined,
      tag: url.searchParams.get('tag') || undefined,
          sub: url.searchParams.get('sub') || undefined,
          mock: url.searchParams.get('mock') || '',
          n: url.searchParams.get('custom') === '1' ? Math.min(Number(url.searchParams.get('n') || 15), 50) : Number(url.searchParams.get('n') || 10),
          year: url.searchParams.get('year') || undefined,
          difficulty: url.searchParams.get('difficulty') || undefined,
          custom: url.searchParams.get('custom') === '1',
        };
        try {
          // 交错练习：跨模块各抽几题混排（训练题型切换）
          if (url.searchParams.get('interleave') === '1') {
            const IN_CATS = ['数量关系', '言语理解与表达', '判断推理', '资料分析', '常识判断', '政治理论'];
            const per = Math.max(1, Math.ceil(opts.n / IN_CATS.length));
            const out = [];
            const seen = new Set();
            for (const cat of IN_CATS) {
              try {
                const part = localQuery.practice(subject, { ...opts, group: cat, sub: '全部', n: per });
                for (const q of part) {
                  const k = String(q.questionId ?? q.id);
                  if (seen.has(k)) continue;
                  seen.add(k);
                  out.push(q);
                }
              } catch { /* 单模块失败跳过 */ }
            }
            for (let i = out.length - 1; i > 0; i--) {
              const j = Math.floor(Math.random() * (i + 1));
              const t = out[i]; out[i] = out[j]; out[j] = t;
            }
            return json(res, 200, fixPracticeText(out.slice(0, opts.n)));
          }
          let list = localQuery.practice(subject, opts);
          // 模块练习混入我的刷题本：按当前模块分类命中，从自定义题库补 1-2 道
          if (url.searchParams.get('withCustom') === '1' && opts.group) {
            try {
              const rows = pdb.prepare(`
                SELECT id, prompt, options, answer, answer_index, analysis, category
                FROM custom_questions
                WHERE category = ? AND options != '[]' AND options != '' AND answer != ''
                ORDER BY RANDOM() LIMIT 2
              `).all(String(opts.group));
              if (rows.length) {
                const injected = rows.map((c) => ({
                  questionId: 'custom-' + c.id, id: 'custom-' + c.id,
                  chapter: c.category || opts.group, type: 1,
                  content: c.prompt, contentHtml: '', material: '',
                  options: (() => { try { return JSON.parse(c.options || '[]'); } catch { return []; } })(),
                  answer: c.answer || '', answerIndex: Number(c.answer_index) >= 0 ? Number(c.answer_index) : -1,
                  analysis: c.analysis || '', fromCustom: true,
                }));
                list = [...injected, ...(Array.isArray(list) ? list : [])];
              }
            } catch { /* 混入失败不影响出题 */ }
          }
          return json(res, 200, fixPracticeText(list));
        } catch (e) {
          return err(res, 500, '出题失败：' + e.message);
        }
      }
      if (pathname === '/api/paper/generate' && req.method === 'POST') {
        let body = '';
        body = await readBody(req);
        let p = {};
        try { p = JSON.parse(body || '{}') || {}; } catch { return err(res, 400, '请求体不是合法 JSON'); }
        try {
          let r = localQuery.generatePaper(p || {});
          // 混入我的刷题本：按题目分类命中，从自定义题库补最多 2 道（组卷面板「混入」开关）
          if (p && p.withCustom) {
            try {
              const qs = r && Array.isArray(r.questions) ? r.questions : [];
              const cats = [...new Set(qs.map((q) => String(q.chapter || '')).filter(Boolean))];
              if (cats.length) {
                const ph = cats.map(() => '?').join(',');
                const rows = pdb.prepare(`
                  SELECT id, prompt, options, answer, answer_index, analysis, category
                  FROM custom_questions
                  WHERE category IN (${ph}) AND options != '[]' AND options != '' AND answer != ''
                  ORDER BY RANDOM() LIMIT 2
                `).all(...cats);
                if (rows.length) {
                  const injected = rows.map((c) => ({
                    questionId: 'custom-' + c.id,
                    id: 'custom-' + c.id,
                    chapter: c.category || '自定义',
                    type: 1,
                    content: c.prompt,
                    contentHtml: '',
                    material: '',
                    options: (() => { try { return JSON.parse(c.options || '[]'); } catch { return []; } })(),
                    answer: c.answer || '',
                    answerIndex: Number(c.answer_index) >= 0 ? Number(c.answer_index) : -1,
                    analysis: c.analysis || '',
                    fromCustom: true,
                  }));
                  r.questions = [...injected, ...qs].slice(0, qs.length);
                  r.customInjected = injected.length;
                }
              }
            } catch { /* 混入失败不影响组卷 */ }
          }
          return json(res, 200, r);
        } catch (e) {
          return err(res, 500, '组卷失败：' + e.message);
        }
      }
      // 做题记录写入（含「累计 3 个不同日期做对 → 自动移出错题本」）
      if (pathname === '/api/records' && req.method === 'POST') {
        let body = '';
        body = await readBody(req);
        let p = {};
        try { p = JSON.parse(body || '{}') || {}; } catch { return err(res, 400, '请求体不是合法 JSON'); }
        const { questionId, subject, chapter, type, selected, correct, costMs, paperId, confidence } = p;
        if (questionId == null) return err(res, 400, '缺少 questionId');
        const cls = classifySource(questionId);
        let removedCount = 0;
        const r = pdb.prepare(`
          INSERT INTO practice_records (question_id, paper_id, subject, chapter, question_type, selected, is_correct, cost_ms, group_key, sub_key, confidence)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          questionId, paperId ?? cls.paperId ?? null, subject || '', chapter || '', type ?? 0,
          JSON.stringify(selected ?? null), correct == null ? null : (correct ? 1 : 0), costMs ?? 0, cls.groupKey, cls.subKey, String(confidence || ''));
        if (correct === true) {
          const okDays = pdb.prepare('SELECT COUNT(DISTINCT date(created_at)) n FROM practice_records WHERE question_id = ? AND is_correct = 1').get(questionId).n;
          if (okDays >= 3) {
            removedCount = pdb.prepare('UPDATE practice_records SET archived = 1 WHERE question_id = ? AND is_correct = 0 AND archived = 0').run(questionId).changes;
          }
        }
        return json(res, 200, { ok: true, id: r.lastInsertRowid, removedFromWrong: removedCount > 0 });
      }
      // 统计：总数 / 正确率 / 按章节 / 近 7 天（错题本与首页都用）
      if (pathname === '/api/records/stats' && req.method === 'GET') {
        const subject = url.searchParams.get('subject') || '';
        const days = Number(url.searchParams.get('days') || 0);
        const from = url.searchParams.get('from') || '';
        const to = url.searchParams.get('to') || '';
        const conds = [];
        const args = [];
        if (days > 0) { conds.push("created_at >= date('now', ?)"); args.push('-' + days + ' days'); }
        if (from) { conds.push('created_at >= ?'); args.push(from); }
        if (to) { conds.push('created_at <= ?'); args.push(to + ' 23:59:59'); }
        const where = conds.length ? 'WHERE ' + conds.join(' AND ') : '';
        const rows = pdb.prepare(`SELECT question_id, subject, chapter, is_correct, created_at FROM practice_records ${where}`).all(...args);
        let graded = 0, correct = 0, wrong = 0;
        const byChapter = new Map();
        const byDay = new Map();
        for (const r of rows) {
          if (r.is_correct != null) {
            graded++;
            if (r.is_correct === 1) correct++; else wrong++;
          }
          if (r.chapter) {
            const e = byChapter.get(r.chapter) || { chapter: r.chapter, total: 0, correct: 0 };
            if (r.is_correct != null) { e.total++; if (r.is_correct === 1) e.correct++; }
            byChapter.set(r.chapter, e);
          }
          const day = String(r.created_at || '').slice(0, 10);
          if (day) {
            const d = byDay.get(day) || { day, total: 0, correct: 0 };
            if (r.is_correct != null) { d.total++; if (r.is_correct === 1) d.correct++; }
            byDay.set(day, d);
          }
        }
        // 仅统计指定科目：question_id 属于该科目的卷子
        let total = graded;
        if (subject && rows.length) {
          const ids = rows.map((r) => r.question_id).filter((x) => !String(x).startsWith('custom-'));
          if (ids.length) {
            const ph = ids.slice(0, 900).map(() => '?').join(',');
            const n = db.prepare(`SELECT COUNT(*) n FROM questions q JOIN papers p ON p.id = q.paperId WHERE p.subjectName = ? AND q.questionId IN (${ph})`).get(subject, ...ids.slice(0, 900)).n;
            total = n;
          }
        }
        const daily = [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day)).slice(-7);
        // 待订错题口径与错题本一致：排除已归档、按题去重
        try { wrong = pdb.prepare('SELECT COUNT(DISTINCT question_id) n FROM practice_records WHERE is_correct = 0 AND archived = 0').get().n; } catch { /* 忽略 */ }
        return json(res, 200, {
          total: graded, graded, correct, wrong,
          rate: graded ? Math.round((correct / graded) * 100) : 0,
          byChapter: [...byChapter.values()].sort((a, b) => b.total - a.total),
          last7: daily,
          daily,
        });
      }
      if (pathname === '/api/records/wrong/groups' && req.method === 'GET') {
        const rows = pdb.prepare(`
          SELECT group_key g, sub_key s, COUNT(DISTINCT question_id) c FROM practice_records
          WHERE is_correct = 0 AND archived = 0 GROUP BY group_key, sub_key
        `).all();
        return json(res, 200, buildSourceGroups(rows));
      }
      // 错题聚合概览（学习闭环诊断专用，替代前端拉多页错题列表统计）：只返回按科目/章节的错题计数，O(1) 级响应
      if (pathname === '/api/records/wrong/overview' && req.method === 'GET') {
        try {
          const bySubject = pdb.prepare(`
            SELECT subject, COUNT(*) n FROM practice_records
            WHERE is_correct = 0 AND archived = 0 GROUP BY subject ORDER BY n DESC
          `).all().map((r) => ({ subject: String(r.subject || ''), n: Number(r.n) || 0 }));
          const byChapter = pdb.prepare(`
            SELECT subject, chapter, COUNT(*) n FROM practice_records
            WHERE is_correct = 0 AND archived = 0 AND chapter IS NOT NULL AND chapter != ''
            GROUP BY subject, chapter ORDER BY n DESC
          `).all().map((r) => ({ subject: String(r.subject || ''), chapter: String(r.chapter || ''), n: Number(r.n) || 0 }));
          const total = pdb.prepare('SELECT COUNT(*) n FROM practice_records WHERE is_correct = 0 AND archived = 0').get().n;
          return json(res, 200, { total: Number(total) || 0, bySubject, byChapter });
        } catch (e) {
          return json(res, 200, { total: 0, bySubject: [], byChapter: [], notice: e.message });
        }
      }
      if (pathname === '/api/favorites/groups' && req.method === 'GET') {
        const rows = statCached('favGroups', 5000, () => pdb.prepare('SELECT group_key g, sub_key s, COUNT(*) c FROM favorites GROUP BY group_key, sub_key').all());
        return json(res, 200, buildSourceGroups(rows));
      }
      if (pathname === '/api/notes/groups' && req.method === 'GET') {
        const rows = statCached('noteGroups', 5000, () => pdb.prepare('SELECT group_key g, sub_key s, COUNT(*) c FROM notes GROUP BY group_key, sub_key').all());
        return json(res, 200, buildSourceGroups(rows));
      }
      // 错题列表（按题目去重：同一题多次做错只显示最新一条）
      if (pathname === '/api/records/wrong' && req.method === 'GET') {
        const limit = Math.min(Math.max(Number(url.searchParams.get('limit') || 50), 1), 200);
        const offset = Math.max(Number(url.searchParams.get('offset') || 0), 0);
        const hasGroup = url.searchParams.has('group');
        const group = url.searchParams.get('group') ?? '';
        const sub = url.searchParams.get('sub') ?? '';
        const sortByCount = url.searchParams.get('sort') === 'count';
        const groupCond = hasGroup ? 'AND group_key = ?' : '';
        const subCond = sub !== '' ? 'AND sub_key = ?' : '';
        const srcCond = url.searchParams.get('source') === 'ai' ? "AND (question_id LIKE 'aipt-%' OR question_id LIKE 'aid-%' OR question_id LIKE 'aip-%' OR question_id LIKE 'ai-%')" : '';
        const params = hasGroup ? [group, ...(sub !== '' ? [sub] : []), limit, offset] : [limit, offset];
        const rows = pdb.prepare(`
          SELECT r.id, r.question_id, r.subject, r.chapter, r.selected, r.created_at, t.cnt
          FROM practice_records r
          JOIN (
            SELECT question_id, MAX(id) AS mid, COUNT(*) AS cnt FROM practice_records
            WHERE is_correct = 0 AND archived = 0 ${groupCond} ${subCond} ${srcCond}
            GROUP BY question_id
          ) t ON r.id = t.mid
          ORDER BY ${sortByCount ? 't.cnt DESC, r.id DESC' : 'r.id DESC'} LIMIT ? OFFSET ?
        `).all(...params);
        // 批量查订正进度（不同日期做对天数），避免逐行 N+1 查询
        const okDaysMap = new Map();
        try {
          const qids = [...new Set(rows.map((r) => r.question_id))];
          if (qids.length) {
            const ph = qids.map(() => '?').join(',');
            const okRows = pdb.prepare(`SELECT question_id, COUNT(DISTINCT date(created_at)) n FROM practice_records WHERE question_id IN (${ph}) AND is_correct = 1 GROUP BY question_id`).all(...qids);
            for (const x of okRows) okDaysMap.set(String(x.question_id), Number(x.n) || 0);
          }
        } catch { /* 忽略：退化为 0 天 */ }
        const list = rows.map((r) => {
          let q = null;
          if (String(r.question_id).startsWith('custom-')) {
            const cid = Number(String(r.question_id).replace(/^custom-/, ''));
            const cr = pdb.prepare('SELECT prompt, images FROM custom_questions WHERE id = ?').get(cid);
            if (cr) q = { content: cr.prompt + (String(cr.images || '[]') !== '[]' ? ' [图]' : ''), type: 'custom' };
          } else if (String(r.question_id).startsWith('aipt-')) {
            try { const ar2 = pdb.prepare('SELECT prompt FROM ai_point_questions WHERE id = ?').get(Number(String(r.question_id).replace(/^aipt-/, ''))); if (ar2) q = { content: ar2.prompt || '', type: 1 }; } catch { /* ignore */ }
          } else if (String(r.question_id).startsWith('aid-')) {
            try { const mm2 = String(r.question_id).match(/^aid-(\d+)-(\d+)$/); if (mm2) { const it2 = pdb.prepare('SELECT quiz FROM ai_daily WHERE id = ?').get(Number(mm2[1])); const z2 = it2 ? (JSON.parse(it2.quiz || '[]') || [])[Number(mm2[2])] : null; if (z2) q = { content: z2.question || '', type: 1 }; } } catch { /* ignore */ }
          } else {
            q = qQuestionById.get(r.question_id);
          }
          // 订正进度：不同日期做对天数（≥3 天服务端会自动移出错题本）
          const okDays = okDaysMap.get(String(r.question_id)) || 0;
          let myAnswer = r.selected;
          try { const arr = JSON.parse(r.selected); if (Array.isArray(arr)) myAnswer = arr.slice().sort((a, b) => a - b).join(','); } catch { /* 保持原样 */ }
          return {
            id: r.id,
            questionId: r.question_id,
            available: !!q,
            subject: r.subject,
            chapter: r.chapter,
            myAnswer,
            time: r.created_at,
            content: q ? String(q.content).slice(0, 80) : null,
            type: q ? q.type : null,
            okDays,
            wrongCount: Number(r.cnt) || 1,
          };
        });
        const total = pdb.prepare(`SELECT COUNT(DISTINCT question_id) n FROM practice_records WHERE is_correct = 0 AND archived = 0 ${groupCond} ${subCond} ${srcCond}`)
          .get(...(hasGroup ? [group, ...(sub !== '' ? [sub] : [])] : [])).n;
        return json(res, 200, { list, total, offset, limit, hasMore: offset + list.length < total });
      }
      // 删除批次（连带题目）
      if (pathname === '/api/custom/batch' && req.method === 'DELETE') {
        let bid = Number(url.searchParams.get('id') || 0);
        if (!bid) {
          let body0 = '';
          body0 = await readBody(req);
          try { bid = Number((JSON.parse(body0 || '{}') || {}).id) || 0; } catch { bid = 0; }
        }
        if (!bid) return err(res, 400, '缺少 id');
        withTx(() => {
          pdb.prepare('DELETE FROM custom_questions WHERE batch_id = ?').run(bid);
          pdb.prepare('DELETE FROM custom_batches WHERE id = ?').run(bid);
        });
        return json(res, 200, { ok: true, deleted: bid });
      }
      // 例题卡蒸馏：一次调用把整份讲义抽成「决策卡 + 规则卡」（约 ¥0.01/份）
      if (pathname === '/api/ai/example-cards' && req.method === 'POST') {
        let body = '';
        body = await readBody(req);
        let p = {};
        try { p = JSON.parse(body || '{}') || {}; } catch { return err(res, 400, '请求体不是合法 JSON'); }
        const text = String(p.text || '').trim();
        if (text.length < 50) return err(res, 400, '讲义内容太短（至少 50 字）');
        const agent = getAgent('material-summarizer') || getAgent('xingce-explainer') || getAgent('shenlun-grader');
        if (!agent || !agent.api_key) return json(res, 200, { ok: false, notice: '未配置 AI api_key' });
        try {
          const prompt = exampleCardsPrompt({ name: p.name || '老师思路', text, maxCards: Math.min(Math.max(Number(p.maxCards) || 8, 1), 15) });
          const r = await callAgent(agent, prompt, { feature: 'example-cards' });
          if (r.error) return json(res, 200, { ok: false, notice: r.error });
          const j = extractJsonLoose(r.content);
          if (!j) return json(res, 200, { ok: false, notice: '蒸馏结果无法解析，请重试' });
          const cards = (Array.isArray(j.cards) ? j.cards : []).slice(0, 15).map((c) => ({
            title: String(c.title || ''), firstMove: String(c.firstMove || ''), signal: String(c.signal || ''),
            exclude: String(c.exclude || ''), keyStep: String(c.keyStep || ''), trap: String(c.trap || ''),
            whyFast: String(c.whyFast || ''), inferred: c.inferred === true,
          }));
          const rules = (Array.isArray(j.rules) ? j.rules : []).slice(0, 6).map((x) => ({ if: String(x.if || ''), then: String(x.then || ''), boundary: String(x.boundary || '') }));
          return json(res, 200, { ok: true, cards, rules, note: String(j.note || ''), markdown: cardsToMarkdown({ name: p.name || '老师思路', cards, rules, note: String(j.note || '') }) });
        } catch (e) {
          return json(res, 200, { ok: false, notice: e.message });
        }
      }
      // 图推工厂：AI 出配方 → 本地渲染 + 唯一性校验 → 只返回通过的题（零废题）
      if (pathname === '/api/ai/figure-generate' && req.method === 'POST') {
        let body = '';
        body = await readBody(req);
        let p = {};
        try { p = JSON.parse(body || '{}') || {}; } catch { return err(res, 400, '请求体不是合法 JSON'); }
        const want = Math.min(Math.max(Number(p.count) || 5, 1), 12);
        const agent = getAgent('xingce-explainer');
        if (!agent || !agent.api_key) return json(res, 200, { ok: false, notice: '未配置 AI api_key' });
        const out = [];
        const rejected = [];
        let rounds = 0;
        while (out.length < want && rounds < 3) {
          rounds++;
          try {
            const prompt = figureRecipePrompt({
              count: Math.min(want - out.length + 2, 8),
              tags: Array.isArray(p.tags) ? p.tags.slice(0, 4) : [],
              difficulty: p.difficulty || '中等',
              novel: p.novel !== false,
            });
            const r = await callAgent(agent, prompt, { feature: 'figure-gen' });
            if (r.error) { rejected.push(r.error); break; }
            const j = extractJsonLoose(r.content);
            const items = (j && Array.isArray(j.items)) ? j.items : [];
            for (const it of items) {
              if (out.length >= want) break;
              const q = buildQuestion(it);
              if (q.ok) {
                out.push({ tag: String(it.tag || ''), sequence: q.sequence, options: q.options, answerIndex: q.answerIndex, svg: q.svg, rule: it.rule, ruleText: q.ruleText });
              } else {
                rejected.push(q.reason);
              }
            }
          } catch (e) { rejected.push(e.message); break; }
        }
        if (!out.length) return json(res, 200, { ok: false, notice: '生成失败：' + (rejected.slice(0, 2).join('；') || '未知原因') });
        return json(res, 200, { ok: true, questions: out, rejected: rejected.slice(0, 5), rounds });
      }
      return err(res, 404, '接口不存在');
    } catch (e) {
      if (res.headersSent) { try { res.end(); } catch { /* ignore */ } return; }
      return err(res, e.status || 500, e.status ? e.message : `服务器错误: ${e.message}`);
    }
  }

  // ---- 静态文件 ----
  let file = path.join(PUBLIC_DIR, pathname === '/' ? 'index.html' : pathname);
  const __pubRoot = path.resolve(PUBLIC_DIR);
  const __pubFile = path.resolve(file);
  if (__pubFile !== __pubRoot && !__pubFile.startsWith(__pubRoot + path.sep)) return err(res, 403, '禁止访问');
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(PUBLIC_DIR, 'index.html');
  const ext = path.extname(file).toLowerCase();
  let st;
  try { st = fs.statSync(file); } catch { res.writeHead(404); return res.end(); }
  const etag = `W/"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
  if (req.headers['if-none-match'] === etag) { res.writeHead(304, { ETag: etag, 'Cache-Control': 'no-cache' }); return res.end(); }
  const isText = /\.(js|mjs|css|html|json|svg|txt|map)$/i.test(file);
  const isImg = /\.(png|jpe?g|webp|gif|ico|woff2?|ttf|otf)$/i.test(file);
  const headers = { 'Content-Type': MIME[ext] || 'application/octet-stream', ETag: etag, 'Cache-Control': isImg ? 'public, max-age=86400' : 'no-cache' };
  if (req.method === 'HEAD') { res.writeHead(200, headers); return res.end(); }
  if (isText && st.size > 1024 && /gzip/i.test(String(req.headers['accept-encoding'] || ''))) {
    const key = file + '|' + st.size + '|' + st.mtimeMs;
    let gz = staticGzCache.get(key);
    if (!gz) { try { gz = zlib.gzipSync(fs.readFileSync(file), { level: 6 }); staticGzCache.set(key, gz); if (staticGzCache.size > 30) staticGzCache.clear(); } catch { gz = null; } }
    if (gz) { headers['Content-Encoding'] = 'gzip'; headers['Vary'] = 'Accept-Encoding'; headers['Content-Length'] = gz.length; res.writeHead(200, headers); return res.end(gz); }
  }
  res.writeHead(200, headers);
  const __rs = fs.createReadStream(file);
  __rs.on('error', () => { try { res.destroy(); } catch { /* ignore */ } });
  __rs.pipe(res);
});

process.on('unhandledRejection', (e) => { console.error('[unhandledRejection]', (e && e.stack) || e); });
process.on('uncaughtException', (e) => { console.error('[uncaughtException]', (e && e.stack) || e); });
server.on('error', (e) => { console.error('[server error]', e.message); if (e.code === 'EADDRINUSE') process.exit(1); });
server.listen(PORT, HOST, () => {
  if (isLoopbackHost) {
    console.log(`✅ 考公刷题服务已启动: http://localhost:${PORT}`);
    console.log(`   题库: ${DB_FILE}`);
    console.log('   访问范围: 仅本机（如需手机局域网访问，设置 KAOGONG_HOST=0.0.0.0 后重启）');
    return;
  }
  const ips = [];
  try {
    for (const list of Object.values(os.networkInterfaces())) {
      for (const n of list || []) if (n.family === 'IPv4' && !n.internal) ips.push(n.address);
    }
  } catch { /* ignore */ }
  console.log(`✅ 考公刷题服务已启动（局域网模式）: http://localhost:${PORT}`);
  console.log(`   题库: ${DB_FILE}`);
  console.log(`   ⚠ 已监听 ${HOST} 并启用访问令牌${process.env.KAOGONG_TOKEN ? '（KAOGONG_TOKEN）' : '（本次随机生成，重启会变化）'}`);
  for (const ip of ips) console.log(`   手机/其他设备访问: http://${ip}:${PORT}/?token=${ACCESS_TOKEN}`);
});

