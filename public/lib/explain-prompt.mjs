// lib/explain-prompt.mjs — AI 解析的「简版/详细版」提示词拼接（可单测，不碰长模板）
export const EXPLAIN_BRIEF_RULE =
  '\n\n【简版要求（优先于上方结构）】只输出三段，总长不超过 300 字：\n' +
  '①【考点】一句话说清考什么；\n' +
  '②【关键一步】正确项的决定性一步（有数字就给关键算式，不写完整推导）；\n' +
  '③【你错在哪】我选的项为什么错（未作答则省略本段）。\n' +
  '不要长篇推导、不要重复题干、不要罗列每个选项。';

/**
 * 给基础提示词按模式追加要求。
 * @param {string} basePrompt 现有完整版提示词
 * @param {boolean} brief true=简版（追加简版要求），false=详细版（原样）
 */
export function withExplainMode(basePrompt, brief) {
  const base = String(basePrompt || '');
  return brief ? base + EXPLAIN_BRIEF_RULE : base;
}