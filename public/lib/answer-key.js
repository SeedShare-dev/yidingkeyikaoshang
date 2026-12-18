// public/lib/answer-key.js — 答案串解析与套用（导入整卷时批量补答案）
// 支持："1-5 ABCCD"、"1.A 2.B"、"1 A 2 B"、每行一组、全角字符

function normalize(s) {
  return String(s || '')
    .replace(/[\u2E80-\u2FDF]/g, (c) => c.normalize('NFKC'))
    .replace(/[\uFF01-\uFF5E]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
    .replace(/\u3000/g, ' ')
    .toUpperCase();
}

/** 答案串 → Map<题号, 字母> */
export function parseAnswerKey(text) {
  const map = new Map();
  const s = normalize(text);
  let m;
  // 1) 区间 "1-5 ABCCD"
  const reRange = /(\d{1,3})\s*[-–—~至]\s*(\d{1,3})\s*[.、．：:]?\s*([A-D](?:[\s,，、]*[A-D])*)/g;
  while ((m = reRange.exec(s))) {
    const from = Number(m[1]);
    const letters = m[3].replace(/[^A-D]/g, '');
    for (let i = 0; i < letters.length; i++) map.set(from + i, letters[i]);
  }
  // 2) "1.A 2.B" / "1 A"
  const rePair = /(\d{1,3})\s*[.、．：:]?\s*([A-D])(?![A-D])/g;
  while ((m = rePair.exec(s))) {
    const n = Number(m[1]);
    if (!map.has(n)) map.set(n, m[2]);
  }
  return map;
}

/** 从题目 prompt 里取题号（"12.xxx" → 12） */
export function questionNumberOf(q, fallback) {
  const m = String((q && q.prompt) || '').match(/^\s*(?:第\s*)?(\d{1,3})\s*[.、．)）]/);
  return m ? Number(m[1]) : fallback;
}

/** 套答案：按题号匹配，无题号按顺序；返回套用条数 */
export function applyAnswers(questions, answerMap) {
  const letters = 'ABCD';
  let applied = 0;
  (questions || []).forEach((q, i) => {
    const num = questionNumberOf(q, i + 1);
    const letter = answerMap.get(num) || answerMap.get(i + 1);
    if (!letter) return;
    const idx = letters.indexOf(letter);
    if (idx < 0) return;
    q.answer = letter;
    q.answer_index = idx;
    applied++;
  });
  return applied;
}

/** 判断题补选项：prompt 含「判断题」且无选项 → 正确/错误 */
export function addJudgeOptions(q) {
  if (!q) return q;
  const hasOpts = Array.isArray(q.options) && q.options.filter((o) => String(o).replace(/^[A-D][.、．]\s*/, '').trim()).length >= 2;
  if (hasOpts) return q;
  const isJudge = /[（(]\s*判断题\s*[)）]|判断正误|判断题/.test(String(q.prompt || ''));
  if (!isJudge) return q;
  q.options = ['A. 正确', 'B. 错误'];
  if (q.answer === '对' || q.answer === '正确') { q.answer = 'A'; q.answer_index = 0; }
  if (q.answer === '错' || q.answer === '错误') { q.answer = 'B'; q.answer_index = 1; }
  return q;
}