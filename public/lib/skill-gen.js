// public/lib/skill-gen.js — 把上传的资料（PDF/TXT/MD 文本）交给 AI 总结成可注入的 SKILL.md
// 产物结构对齐 skills/<name>/SKILL.md：frontmatter(name/description) + 触发条件 + 核心方法 + 例题 + 易错点

/** 构造「资料 → 技能」提示词 */
export function buildSkillPrompt({ name = '', text = '', maxChars = 12000 } = {}) {
  const body = String(text || '').replace(/\s+/g, ' ').trim().slice(0, maxChars);
  const parts = [];
  parts.push('【任务】把下面这份备考资料，整理成一份可以直接注入给 AI 的「技能包」文档（SKILL.md）。');
  parts.push(`【目标技能名】${name || '（自拟，用英文小写连字符，如 shuliang-tiku）'}`);
  parts.push('');
  parts.push('【输出要求】只输出 Markdown 正文，不要代码块围栏、不要解释。结构必须如下：');
  parts.push('---');
  parts.push('name: <英文小写连字符，≤24 字符>');
  parts.push('description: <一句话说明这个技能解决什么问题、什么时候触发，≤120 字>');
  parts.push('---');
  parts.push('');
  parts.push('# <中文标题：这个技能叫什么>');
  parts.push('');
  parts.push('## 一、何时触发');
  parts.push('- 列出 5-8 个强触发信号（用户会怎么问、出现哪些关键词）');
  parts.push('');
  parts.push('## 二、核心方法');
  parts.push('- 按「分类 → 判定标志 → 方法 → 步骤」组织，能落地的步骤要编号');
  parts.push('- 公式、判定条件、口诀必须保留原文中的精确表述，不要模糊化');
  parts.push('');
  parts.push('## 三、典型例题');
  parts.push('- 从资料里挑 2-3 个最能说明方法的例子，保留原题与解法要点');
  parts.push('');
  parts.push('## 四、易错点');
  parts.push('- 列出资料中提到的陷阱、反例、常见误用');
  parts.push('');
  parts.push('## 五、边界');
  parts.push('- 说明这个技能不覆盖什么，避免 AI 越界硬答');
  parts.push('');
  parts.push('【硬性要求】');
  parts.push('1. 只使用资料里出现的内容；资料没写的不要编造，宁可留空并在「边界」里说明。');
  parts.push('2. 保留资料里的数字、公式、专有名词原样，不做同义改写。');
  parts.push('3. 总长度控制在 3000-6000 字；宁可精炼，不要注水。');
  parts.push('4. 不要出现"本文档由 AI 生成"之类的元信息。');
  parts.push('');
  parts.push('【资料正文】');
  parts.push(body);
  return parts.join('\n');
}

/** 从 AI 输出里剥出 SKILL.md（去掉代码块围栏与前后废话） */
export function parseSkillOutput(raw, fallbackName = '') {
  let s = String(raw || '').trim();
  const fence = s.match(/```(?:markdown|md)?\s*([\s\S]*?)```/i);
  if (fence) s = fence[1].trim();
  // 去掉模型可能加的前言（从 frontmatter 或第一个 # 标题开始）
  const fmIdx = s.indexOf('---');
  const hIdx = s.indexOf('\n# ');
  if (fmIdx === 0 || (fmIdx > 0 && (hIdx < 0 || fmIdx < hIdx))) s = s.slice(fmIdx);
  else if (hIdx >= 0) s = s.slice(hIdx + 1);
  s = s.trim();
  if (!s) return null;
  // 解析 frontmatter
  let name = fallbackName;
  let description = '';
  const fm = s.match(/^---\s*\n([\s\S]*?)\n---/);
  if (fm) {
    const body = fm[1];
    const nm = body.match(/^name:\s*(.+)$/m);
    const ds = body.match(/^description:\s*(.+)$/m);
    if (nm) name = nm[1].trim().replace(/^["']|["']$/g, '');
    if (ds) description = ds[1].trim().replace(/^["']|["']$/g, '');
  } else {
    const h1 = s.match(/^#\s+(.+)$/m);
    if (h1) description = h1[1].trim();
    // 没有 frontmatter 就补一个，保证能被技能库识别
    s = `---\nname: ${name || 'custom-skill'}\ndescription: ${description || '用户资料整理而成的技能'}\n---\n\n${s}`;
  }
  // 技能名规范化：英文小写连字符
  const safe = String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24);
  name = safe || `custom-skill-${Date.now().toString(36)}`;
  if (!new RegExp(`^name:\\s*${name}`, 'm').test(s)) {
    s = s.replace(/^---\s*\n[\s\S]*?\n---/, `---\nname: ${name}\ndescription: ${description || '用户资料整理而成的技能'}\n---`);
  }
  return { name, description, text: s };
}
/**
 * 申论答题方法蒸馏：把名师讲义/笔记 → 可注入的「方法卡」skill
 * 与通用技能不同，输出必须围绕「题型 → 审题动作 → 材料处理 → 要点组织 → 表达模板 → 易错点」
 */
export function buildShenlunMethodPrompt({ name = '', text = '', maxChars = 12000 } = {}) {
  const body = String(text || '').replace(/\s+/g, ' ').trim().slice(0, maxChars);
  return [
    '【任务】把下面这份申论教学讲义/笔记，蒸馏成一份可直接注入 AI 的「申论答题方法」技能文档（SKILL.md）。',
    '【目标技能名】' + (name || '（自拟，英文小写连字符，如 shenlun-guina）'),
    '',
    '【输出要求】只输出 Markdown 正文（含 frontmatter），不要代码块围栏、不要解释。结构必须严格如下：',
    '---',
    'name: <英文小写连字符>',
    'description: <一句话：这份方法解决哪类申论题，≤120 字>',
    '---',
    '',
    '# <方法名：如"归纳概括：按材料逻辑摘要点">',
    '',
    '## 一、适用题型',
    '- 用一句话写出这类题的典型问法（原样保留讲义里的问法）',
    '',
    '## 二、审题动作',
    '- 拆解题干：作答对象 / 范围（哪几则材料）/ 字数 / 特殊要求，逐条列出要圈的关键词',
    '',
    '## 三、材料处理流程（最重要）',
    '- 讲义里要求怎么读材料：先看什么、再标什么、段落怎么编号',
    '- **要点顺序必须来自材料自身的行文逻辑**（如"背景→问题→原因→对策"或"按段落顺序"），写出判断方法',
    '- 如果讲义给了"按主体分""按维度分"这类替代逻辑，也列出并说明什么时候用',
    '',
    '## 四、要点组织与表达',
    '- 每条要点的写法模板（动词开头/主谓结构/字数控制），给 2 个讲义中的原例',
    '',
    '## 五、常见失分',
    '- 讲义指出的典型错误（脱离材料、堆砌套话、逻辑乱序、要点交叉……）',
    '',
    '## 六、自检清单',
    '- 交卷前逐条自查的 5 项',
    '',
    '【硬性要求】',
    '1. 只提炼讲义里真实出现的方法与表述，不要补充你自己的通用经验。',
    '2. 保留讲义原文的关键词、口诀、模板句式，不要改成书面套话。',
    '3. 如果讲义只覆盖某一题型，就只写这一题型，并在「适用题型」里写清边界。',
    '4. 全文 2000-4000 字，宁精不滥。',
    '',
    '【讲义正文】',
    body,
  ].join('\n');
}