// public/lib/ai-prompts.mjs — App 本地模式用到的 AI 提示词（与服务端口径一致）
export function variantPrompt({ content, options = [], answer = '', count = 3 }) {
  const optTxt = options.length ? options.map((o, i) => `${'ABCDEFGH'[i]}. ${String(o).replace(/^[A-H][.、．]\s*/, '')}`).join('\n') : '';
  return `你是行测命题人。请基于下面这道原题，出 ${count} 道「同考点变式题」：只改变数字、条件或问法，不改变考查方法与解题思路。

【原题】
${String(content).slice(0, 800)}
${optTxt ? `【原选项】\n${optTxt}` : ''}
【原答案】${answer}

【输出要求】严格输出 JSON 数组，不要解释文字：
[{"prompt":"变式题干","options":["A. xxx","B. xxx","C. xxx","D. xxx"],"answer":"B","answer_index":1,"analysis":"简析（≤80字，点出关键一步）"}]
硬性要求：①每题必须自己算一遍，答案与 answer_index 一致；②变式之间难度有梯度；③不要照抄原题数字。`;
}

export function reverseCheckPrompt({ original = '', mine = '' }) {
  return `你是行测命题审题人。学员照着原题自己改编了一道题，请判断这道题是否成立。

【原题】
${String(original).slice(0, 800)}

【学员改编的题】
${String(mine).slice(0, 1200)}

只输出 JSON：{"pass":true或false,"issues":["问题"],"answer":"你认为的正确答案","hint":"一句话改进建议（≤40字）"}
判断标准：①题干信息是否足以推出唯一答案；②选项是否互斥且有一个正确；③有没有照抄原题数字。`;
}

export function socraticQuestionsPrompt({ question = '', answer = '' }) {
  return `你是行测教练。学员刚做完这道题（正确答案：${answer}），现在不要给解析，而是用 3 个递进的问题引导他自己想明白。

【题目】
${String(question).slice(0, 900)}

要求：3 个问题由浅入深——①考什么 ②关键一步是什么 ③换个条件还会不会。每个问题≤30字，不给答案。
只输出 JSON：{"questions":["问题1","问题2","问题3"]}`;
}

export function socraticJudgePrompt({ question = '', answer = '', questions = [], answers = [] }) {
  return `你是行测教练。学员对 3 个追问的回答如下，请判定他是否真的理解，并给一句关键纠正。

【题目】${String(question).slice(0, 900)}
【正确方向】${answer}
【追问与回答】
${questions.map((q, i) => `${i + 1}) ${q}\n   答：${answers[i] || '（没答）'}`).join('\n')}

只输出 JSON：{"verdict":"掌握/半懂/没懂","score":1到5,"correction":"一句话点出他漏掉的关键（≤50字）"}`;
}

export function keywordCheckPrompt({ question = '', material = '', keywords = [] }) {
  return `你是申论阅卷人。给定材料与作答要求，学员只提取了关键词（没写答案），请判断他抓得准不准。

【给定材料（节选）】
${String(material).slice(0, 4000) || '（无材料）'}

【作答要求】
${String(question).slice(0, 800)}

【学员的关键词】
${keywords.map((k, i) => `${i + 1}. ${k}`).join('\n')}

只输出 JSON：{"hit":["命中的"],"miss":["应抓但漏的"],"irrelevant":["无关的"],"score":1到5,"advice":"一句建议（≤40字）"}
判断标准：关键词必须能在材料中找到依据，且对应作答要求的任务。`;
}

export function formulaDrillPrompt({ content = '', material = '', options = [] }) {
  return `你是资料分析命题人。把"算出答案"改造成"选出正确算式"：给 4 个计算式选项，只有 1 个正确，其余是典型错式（漏基期、分子分母颠倒、增长率用错、百分数混淆）。

【材料】
${String(material).slice(0, 3000) || '（见题干）'}

【题目】
${String(content).slice(0, 1200)}
${options.length ? `【原选项】\n${options.join(' / ')}` : ''}

只输出 JSON：{"stem":"要求计算什么（≤30字）","options":["正确算式","错式2","错式3","错式4"],"answer_index":0,"note":"关键：先算…"}
要求：算式用文字/符号混写，不要求算出数值；4 个选项互不相同。`;
}

export function examReportPrompt({ modules = [], rate = 0, minutes = 0 }) {
  const lines = modules.map((m) => `- ${m.chapter}：${m.total} 题，对 ${m.correct}，均速 ${m.avgSec} 秒`).join('\n');
  return `你是行测教练。学员刚做完一套题：
${lines}
整体正确率 ${rate}%，总用时 ${minutes} 分钟。

用纯文本给一份简短报告（≤200字，不要 Markdown 标题、不要分点符号）：
① 一句话总评；② 最该补的 1 个模块和理由；③ 3 条可执行建议（每条≤30字，用「1) 2) 3)」）；④ 最后一行写：建议下一步：【模块名】练 15 题。只基于给定数据，不要编造。`;
}

export function shenlunAnswerPrompt({ material = '', question = '' }) {
  return `你是申论阅卷组的教研员。请**【先梳理材料自身的行文逻辑，再据此组织答案】**——答案要点必须与材料的逻辑同构，而不是按"重要性"重新排序。

【给定材料】
${String(material).slice(0, 4500)}

【作答要求】
${String(question).slice(0, 1200)}

【工作步骤】
第一步 材料逻辑：判断材料怎么组织的（如「背景→问题→原因→对策」「总—分—总」「现象→影响→举措」「并列分述」），按段落顺序写主线。
第二步 答案要点：顺序必须与材料逻辑顺序一致；每条标注来源段号，措辞用材料原词。
第三步 自查：按段落顺序重读，是否呈现材料自己的论证链条。

【输出要求】严格输出 JSON：
{"logic":"材料逻辑主线（≤120字）","paragraphs":["第1段：一句话","第2段：…"],"scorePoints":["材料1：要点（≤40字）"],"structure":"答案结构说明（≤60字）","keywords":["关键词"],"pitfalls":["失分点"]}
硬性要求：①只用材料中的事实与表述，不得编造；②要点顺序=材料顺序；③4-8 条。`;
}

/** 从模型输出里抠出 JSON 对象/数组 */
export function extractJsonLoose(text) {
  const s = String(text || '');
  const arrStart = s.indexOf('[');
  const objStart = s.indexOf('{');
  const isArray = arrStart >= 0 && (objStart < 0 || arrStart < objStart);
  const start = isArray ? arrStart : objStart;
  const end = isArray ? s.lastIndexOf(']') : s.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try { return JSON.parse(s.slice(start, end + 1)); } catch { return null; }
}
/** 只列式：AI 现场生成一道全新资料分析题（材料 + 4 个算式） */
export function formulaGenPrompt({ topic = '任意统计公报风格', difficulty = '中等' } = {}) {
  return `你是资料分析命题人。请原创一道资料分析题，只考「列式」不考「精算」。

【素材主题】${topic}
【难度】${difficulty}

【要求】
1. 材料 120-250 字，含 3-5 个具体数据（带单位），风格像统计公报（如"2023年某市GDP为X亿元，同比增长Y%"）
2. 问法要能落到 1 个算式上（如求基期量、求比重、求增长量、求平均数、求倍数）
3. 4 个算式选项：1 个正确，其余是典型错式（漏基期、分子分母颠倒、增长率用错、百分数当数值）
4. 数据自洽：你算一遍，确保正确选项对应唯一答案

只输出 JSON，不要解释：
{"material":"材料正文","stem":"这道题要求计算什么（≤30字）","options":["算式1","算式2","算式3","算式4"],"answer_index":0,"note":"关键：先…再…（≤50字）"}
算式用文字/符号混写，不要求算出数值。`;
}
/** 例题卡蒸馏：从老师的讲题记录里抽出「决策过程」，而不是知识点总结 */
export function exampleCardsPrompt({ name = '', text = '', maxCards = 8, maxChars = 9000 } = {}) {
  const body = String(text || '').replace(/\s+/g, ' ').trim().slice(0, maxChars);
  return `你是「学习方法工程师」。下面是某位老师讲题/讲义的原文。请抽取**他的解题决策过程**，不要写知识点总结、不要写四字箴言。

【老师原文】
${body}

【抽取目标】一题一张卡，最多 ${maxCards} 张。每张卡必须能让人照着重做一遍：
- 首步动作：他看到题后**第一个动作**是什么（看问法？圈数字？先估量级？）
- 判断依据：题目里出现什么信号，让他决定用这个方法（原文里的说法优先）
- 排除过程：他怎么排除错误选项（哪一步、什么理由）
- 关键一步：真正决定对错的那一步
- 陷阱：他自己强调过要小心的地方
- 为什么快：他省掉了什么（不算精确值？不列方程？）

【规则卡】把卡里的共性提炼成 2-4 条「触发条件 → 动作」规则，每条必须带 BOUNDARY（什么时候这条规则不适用）。没有 BOUNDARY 的规则不要写。

【硬性要求】
1. 只能用原文里出现的方法与表述；原文没讲的过程，标 "inferred": true，不要编造。
2. "首步动作" 必须是可执行动作（如"先看问法判断是求比重还是求增长量"），不能是"仔细审题"。
3. 如果原文没有讲题过程（只有知识点罗列），cards 返回空数组，并在 note 里说明。

只输出 JSON，不要解释：
{"cards":[{"title":"这题考什么（≤12字）","firstMove":"","signal":"","exclude":"","keyStep":"","trap":"","whyFast":"","inferred":false}],"rules":[{"if":"","then":"","boundary":""}],"note":""}`;
}

/** 把例题卡/规则卡渲染成 Markdown（存进方法库用） */
export function cardsToMarkdown({ name = '老师思路', cards = [], rules = [], note = '' } = {}) {
  const lines = ['---', `name: ${name}`, `description: 从讲义蒸馏的解题决策卡（${cards.length} 张卡 / ${rules.length} 条规则）`, '---', '', `# ${name} · 解题决策卡`, ''];
  if (note) lines.push(`> ${note}`, '');
  if (rules.length) {
    lines.push('## 一、规则卡（触发条件 → 动作 → 边界）', '');
    rules.forEach((r, i) => {
      lines.push(`### R${i + 1}`, `- **IF** ${r.if || ''}`, `- **THEN** ${r.then || ''}`, `- **BOUNDARY** ${r.boundary || '（原文未说明）'}`, '');
    });
  }
  lines.push('## 二、例题卡', '');
  cards.forEach((c, i) => {
    lines.push(`### 卡 ${i + 1}：${c.title || ''}${c.inferred ? '（含推断）' : ''}`, '');
    if (c.firstMove) lines.push(`- **首步动作**：${c.firstMove}`);
    if (c.signal) lines.push(`- **判断依据**：${c.signal}`);
    if (c.exclude) lines.push(`- **排除过程**：${c.exclude}`);
    if (c.keyStep) lines.push(`- **关键一步**：${c.keyStep}`);
    if (c.trap) lines.push(`- **陷阱**：${c.trap}`);
    if (c.whyFast) lines.push(`- **为什么快**：${c.whyFast}`);
    lines.push('');
  });
  lines.push('## 三、自检', '', '- 用一张没讲过的真题，只看本卡能否复现老师步骤；复现不了的那条规则需要回补边界。', '');
  return lines.join('\n');
}
/** 图推配方：AI 只输出「规律 + 起始图形 + 干扰项建议」，答案由本地推导校验 */
export function figureRecipePrompt({ count = 5, tags = [], difficulty = '中等', novel = true } = {}) {
  return `你是行测图形推理命题人。请输出 ${count} 道题的「图形配方」——**只给规律和参数，不要画图，不要给答案**。

【本题库支持的图形字段】
shape: circle/square/triangle/diamond/pentagon/hexagon/star/arrow/line
count: 1-4（个数）  rotation: 0/45/90/135/180/225/270/315
fill: true(实心)/false(空心)  size: 0.6-1.4  layout: row/col/grid/diag

【支持的规律类型】
- count_increment {step:1-2}  数量递增
- count_mirror                数量成对（1,1,2,2…）
- rotation_step {deg:45/90/135} 整体旋转
- rotation_alternate {deg:45/90} 顺逆交替
- fill_alternate              黑白交替
- size_step {ratio:1.1-1.4}   大小递增
- shape_cycle {list:[...]}     形状循环
- layout_cycle {positions:[...]} 排列方式循环
- combo {parts:[规则1,规则2]}  **两条规则叠加（用于不常规题）**

【近年新题型清单】${novel ? `优先从下面挑：
1) 两条规律叠加（形状循环 + 数量递增 / 旋转 + 大小变化）
2) 数量成对出现（1,1,2,2）或波浪式（1,2,1,2）
3) 旋转方向交替（顺 90° → 逆 90° → 顺 90°）
4) 排列方式循环（横排 → 竖排 → 斜排）
5) 形状替换 + 数量不变（只换形状不换个数，容易看漏）
注意：一条规律只能改动一个可变量维度，且必须能从 3 个已给图形里一眼看出来；不要出"只有细微差别"的题。` : '可以出常规规律（数量递增 / 旋转 / 黑白交替）。'}
${tags.length ? `【考点偏好】${tags.join('、')}` : ''}
【难度】${difficulty}

【输出格式】严格 JSON：
{"items":[{"rule":{"type":"count_increment","params":{"step":1}},
  "base":{"shape":"circle","count":1,"rotation":0,"fill":true,"size":1,"layout":"row"},
  "distractors":[{"shape":"circle","count":3},{"shape":"circle","count":2},{"shape":"circle","count":1,"rotation":45}],
  "tag":"数量类"}]}

硬性要求：
1. 规律必须在 3 个连续图形上**肉眼可辨**（数量差≥1、旋转≥45°、大小差≥0.2、颜色或排列方式变化）。
2. distractors 给 3 个"看起来像但不成立"的图形（常见错法：差一个数、旋转方向反、只改一处）。
3. 不要输出答案索引，不要输出图形 SVG。`;
}