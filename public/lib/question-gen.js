// public/lib/question-gen.js — 数量关系 AI 命题：提示词构造 + 结果解析（Node 与浏览器通用）

/** 构造命题提示词 */
export function buildQuantityPrompt({ count = 5, difficulty = '中等', chapters = [], samples = [] } = {}) {
  const diffs = { easy: '简单', balanced: '中等', hard: '偏难' };
  const diff = diffs[difficulty] || difficulty || '中等';
  const parts = [];
  parts.push('【题量】' + count + ' 道');
  parts.push('【难度】' + diff);
  if (chapters && chapters.length) parts.push('【考点】' + chapters.join('、'));
  if (samples && samples.length) {
    parts.push('\n【参考真题（仅用于对齐题型与数据风格，禁止照抄）】');
    samples.forEach((s, i) => {
      const opts = Array.isArray(s.options) ? s.options.join(' ') : String(s.options || '');
      parts.push(`${i + 1}. ${s.content}\n   ${opts}\n   答案：${s.answer || ''}`);
    });
  }
  parts.push('\n请直接输出 JSON 数组。');
  return parts.join('\n');
}

/**
 * 言语理解命题提示词：以「时政/人民日报」文章为素材，按真题考法出题。
 * @param {object} opts { count, type: 'logic-fill'|'reading'|'sentence'|'mixed', article: {title, text} }
 */
/**
 * 言语理解命题提示词：以「时政/人民日报」文章为素材，按真题考法出题。
 * 支持单篇与多篇混合：多篇时要求每题锁定一篇为主素材，避免把不同文章的事实拼成一句。
 * @param {object} opts { count, type, article?, articles?: [{title,text}] }
 */
export function buildVerbalPrompt({ count = 5, type = 'mixed', article = null, articles = null } = {}) {
  const typeDesc = {
    'logic-fill': '逻辑填空（从素材原句里挖掉 1-2 个实词或成语，四个选项考辨析）',
    reading: '片段阅读（主旨概括 / 意图判断 / 细节理解 / 词句理解）',
    sentence: '语句表达（语句排序 / 语句衔接 / 病句辨析）',
    mixed: '混合（逻辑填空、片段阅读、语句表达都要有）',
  }[type] || '混合';
  const multi = Array.isArray(articles) ? articles.filter((a) => a && String(a.text || '').trim()) : [];
  const list = multi.length ? multi : (article && String(article.text || '').trim() ? [article] : []);
  const parts = [];
  if (!list.length) {
    parts.push('【素材】（缺失：调用方未提供素材正文）');
  } else if (list.length === 1) {
    parts.push('【素材】');
    if (list[0].title) parts.push('标题：' + String(list[0].title).trim());
    parts.push(String(list[0].text).replace(/\s+/g, ' ').trim().slice(0, 2600));
  } else {
    parts.push(`【素材】共 ${list.length} 篇（可跨篇取材，但要逐题锁定来源）`);
    list.forEach((a, i) => {
      parts.push('');
      parts.push(`—— 素材 ${i + 1}${a.title ? '：' + String(a.title).trim() : ''} ——`);
      parts.push(String(a.text || '').replace(/\s+/g, ' ').trim().slice(0, 1600));
    });
  }
  parts.push('');
  parts.push('【任务】以上面' + (list.length > 1 ? `${list.length} 篇` : '的') + '时政/评论文章为素材，按公务员考试行测「言语理解与表达」的真题考法原创 ' + count + ' 道题。');
  parts.push('【题型】' + typeDesc);
  parts.push('');
  parts.push('【硬性要求】');
  parts.push('1. 素材是唯一来源：题干、选项、正确答案都必须能从上文找到依据，不得引入素材之外的背景知识。');
  parts.push('2. 保持时政语感：不要改写成小学生作文，尽量保留原文的书面语风格与政治表述习惯。');
  parts.push('3. 逻辑填空：挖空处必须是原文中真实出现的词；四个选项词性一致、语义相近但用法有别；解析要说明"为什么只有这个搭配成立"。');
  parts.push('4. 片段阅读：题干要问出真题的典型问法（"这段文字意在说明""主要观点是""可以推出"），错误选项要有典型错因（偷换概念/无中生有/以偏概全/因果倒置）。');
  parts.push('5. 语句表达：排序题的 5 个分句必须来自原文并可重排；衔接题要给出上下文线索。');
  parts.push('6. 选项必须四个、互不相同、有且只有一个正确；不要出现"以上都对"这类选项。');
  parts.push('7. 每题必须有解析，写清定位句 + 判定理由 + 错误选项错因。');
  if (list.length > 1) {
    parts.push('8. 多篇混合规则：每道题必须锁定其中**一篇**作为主素材，解析首句注明"据素材 N"；严禁把两篇的不同事实拼进同一句；若题量 ≥ 篇数，则每篇至少出 1 题，尽量均衡分布。');
  }
  parts.push('');
  parts.push('【输出格式】严格 JSON 数组，除 JSON 外不要输出任何文字或 Markdown 代码块：');
  parts.push('[{"content":"题干（挖空处用（ ）表示；片段阅读请把原文段落完整放进题干）","options":["A. ...","B. ...","C. ...","D. ..."],"answer":"B","analysis":"解析：定位句（据素材N）/判定理由/错项错因"}]');
  return parts.join('\n');
}
/** 从模型输出中提取 JSON 数组（容忍 ```json 围栏与前后废话） */
export function extractJsonArray(text) {
  let s = String(text || '').trim();
  if (!s) return null;
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) s = fence[1].trim();
  const start = s.indexOf('[');
  if (start < 0) return null;
  // 从第一个 [ 开始做括号配对（跳过字符串内的括号）
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < s.length; i++) {
    const ch = s[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') { inStr = true; continue; }
    if (ch === '[' || ch === '{') depth++;
    else if (ch === ']' || ch === '}') {
      depth--;
      if (depth === 0 && ch === ']') {
        try { return JSON.parse(s.slice(start, i + 1)); } catch { return null; }
      }
    }
  }
  return null;
}

const LETTERS = 'ABCDEFGH';

/** 把一道 AI 生成的题规范化为自定义题库格式；无法修复的返回 null */
export function normalizeGenerated(q) {
  if (!q || typeof q !== 'object') return null;
  let content = String(q.content || q.prompt || q.question || '').trim();
  if (!content) return null;
  // 去掉题干里可能混入的选项
  content = content.replace(/\s*[A-D][.、．]\s*[^\n]*/g, '').trim();
  let opts = Array.isArray(q.options) ? q.options.map((x) => String(x || '').trim()).filter(Boolean) : [];
  opts = opts.slice(0, 4);
  if (opts.length < 4) return null;
  // 统一成 "A. xxx"
  opts = opts.map((o, i) => {
    const cleaned = o.replace(/^[A-Da-d][.、．:：]\s*/, '').trim();
    return `${LETTERS[i]}. ${cleaned}`;
  });
  const rawAns = String(q.answer ?? q.answer_index ?? '').trim();
  let idx = -1;
  const letter = rawAns.toUpperCase().match(/[A-D]/);
  if (letter) idx = LETTERS.indexOf(letter[0]);
  else if (/^\d+$/.test(rawAns)) {
    const n = Number(rawAns);
    idx = n >= 1 && n <= 4 ? n - 1 : (n >= 0 && n <= 3 ? n : -1);
  }
  if (idx < 0) return null;
  return {
    prompt: content,
    material: String(q.material || ''),
    options: opts,
    answer: LETTERS[idx],
    answer_index: idx,
    analysis: String(q.analysis || q.explain || '').trim(),
    images: [],
    material_id: '',
  };
}

/** 解析模型输出 → 规范化题目数组（自动丢弃不合格项） */
export function parseGeneratedQuestions(text) {
  const arr = extractJsonArray(text);
  if (!Array.isArray(arr)) return [];
  const out = [];
  const seen = new Set();
  for (const item of arr) {
    const q = normalizeGenerated(item);
    if (!q) continue;
    const key = q.prompt.slice(0, 60);
    if (seen.has(key)) continue; // 去重：同一题干只留一道
    seen.add(key);
    out.push(q);
  }
  return out;
}
