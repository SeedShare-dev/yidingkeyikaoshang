// public/lib/figure-gen.js — 图推「配方」生成：AI 只给规律与参数，本地渲染 + 校验唯一答案
// 设计原则：答案由本地根据规则推导，AI 的选项必须通过校验；不合规就丢弃/修正 → 保证零废题

export const SHAPES = ['circle', 'square', 'triangle', 'diamond', 'pentagon', 'hexagon', 'star', 'arrow', 'line'];
export const LAYOUTS = ['row', 'col', 'grid', 'diag'];

/** 规则类型（每种都可参数化；combo 支持组合 → 用于"不常规"题） */
export const RULES = {
  count_increment: { desc: '数量递增/递减', params: ['step'] },
  rotation_step: { desc: '整体旋转固定角度', params: ['deg'] },
  fill_alternate: { desc: '填充/空心交替', params: [] },
  size_step: { desc: '大小递增/递减', params: ['ratio'] },
  shape_cycle: { desc: '形状循环替换', params: ['list'] },
  layout_cycle: { desc: '排列方式循环（横排/竖排/斜排）', params: ['positions'] },
  count_mirror: { desc: '数量成对出现（1,1,2,2…）', params: [] },
  rotation_alternate: { desc: '旋转方向交替（顺/逆）', params: ['deg'] },
  combo: { desc: '两条规则叠加', params: ['parts'] },
};

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const normShape = (s) => (SHAPES.includes(String(s)) ? String(s) : 'circle');
const normRotation = (r) => ((Math.round(Number(r) / 45) * 45) % 360 + 360) % 360;

export function normalizeSpec(spec = {}) {
  return {
    shape: normShape(spec.shape),
    count: clamp(Math.round(Number(spec.count) || 1), 1, 4),
    rotation: normRotation(spec.rotation || 0),
    fill: spec.fill !== false,
    size: Math.round(clamp(Number(spec.size) || 1, 0.6, 1.4) * 10) / 10,
    layout: LAYOUTS.includes(String(spec.layout)) ? String(spec.layout) : 'row',
  };
}

/** 应用规则得到第 i 个图形（i 从 0 开始） */
/** 规律 → 中文描述（前端展示用，避免直接显示 JSON） */
export function ruleLabel(rule) {
  const t = String((rule && rule.type) || '');
  const p = (rule && rule.params) || {};
  if (t === 'count_increment') return '数量类：图形个数每次' + (Number(p.step) > 0 ? '增加' : '减少') + ' ' + Math.abs(Number(p.step) || 1);
  if (t === 'count_mirror') return '数量类：图形个数成对出现（1,1,2,2…）';
  if (t === 'rotation_step') return '位置类：整体每次旋转 ' + (Number(p.deg) || 45) + '°';
  if (t === 'rotation_alternate') return '位置类：旋转方向交替（正转/回转 ' + (Number(p.deg) || 45) + '°）';
  if (t === 'fill_alternate') return '样式类：实心/空心交替';
  if (t === 'size_step') return '样式类：图形大小按 ' + (Number(p.ratio) || 1.2) + ' 倍递增';
  if (t === 'shape_cycle') return '样式类：形状循环（' + (Array.isArray(p.list) ? p.list : []).join('→') + '）';
  if (t === 'layout_cycle') return '位置类：排列方式循环（横排/竖排/斜排）';
  if (t === 'combo') {
    const parts = Array.isArray(p.parts) ? p.parts : [];
    return '组合规律：' + parts.map((x) => ruleLabel(x).replace(/^[^：]+：/, '')).join(' ＋ ');
  }
  return t || '规律';
}

export function applyRule(base, i, rule = {}) {
  const b = normalizeSpec(base);
  const type = String(rule.type || 'count_increment');
  const p = rule.params || {};
  if (type === 'combo') {
    const parts = Array.isArray(p.parts) ? p.parts : [];
    let cur = b;
    for (const part of parts) cur = applyRule(cur, i, part);
    return normalizeSpec(cur);
  }
  if (type === 'count_increment') {
    const step = clamp(Math.round(Number(p.step) || 1), -2, 2) || 1;
    return normalizeSpec({ ...b, count: clamp(b.count + i * step, 1, 4) });
  }
  if (type === 'count_mirror') {
    // 1,1,2,2,3,3 …
    return normalizeSpec({ ...b, count: clamp(b.count + Math.floor(i / 2), 1, 4) });
  }
  if (type === 'rotation_step') {
    const deg = clamp(Math.round(Number(p.deg) || 45), -180, 180);
    return normalizeSpec({ ...b, rotation: normRotation(b.rotation + i * deg) });
  }
  if (type === 'rotation_alternate') {
    const deg = clamp(Math.round(Number(p.deg) || 45), 45, 180);
    const seq = [0, deg, 0, deg];
    return normalizeSpec({ ...b, rotation: normRotation(b.rotation + seq[i % 4]) });
  }
  if (type === 'fill_alternate') {
    return normalizeSpec({ ...b, fill: i % 2 === 0 ? b.fill : !b.fill });
  }
  if (type === 'size_step') {
    const ratio = clamp(Number(p.ratio) || 1.2, 1.1, 1.4);
    const size = Math.round(clamp(b.size * Math.pow(ratio, i), 0.6, 1.4) * 10) / 10;
    return normalizeSpec({ ...b, size });
  }
  if (type === 'shape_cycle') {
    const list = (Array.isArray(p.list) && p.list.length ? p.list : ['circle', 'square', 'triangle']).map(normShape);
    return normalizeSpec({ ...b, shape: list[i % list.length] });
  }
  if (type === 'layout_cycle') {
    const ps = (Array.isArray(p.positions) && p.positions.length ? p.positions : ['row', 'col', 'diag']).filter((x) => LAYOUTS.includes(x));
    return normalizeSpec({ ...b, layout: (ps.length ? ps : LAYOUTS)[i % (ps.length || LAYOUTS.length)] });
  }
  return b;
}

/** 两图形是否"看起来相同"（用于判定选项重复/正确答案唯一） */
export function sameSpec(a, b) {
  const x = normalizeSpec(a);
  const y = normalizeSpec(b);
  return x.shape === y.shape && x.count === y.count && x.rotation === y.rotation
    && x.fill === y.fill && x.size === y.size && x.layout === y.layout;
}

const SHAPE_PATH = {
  circle: (r) => `<circle cx="0" cy="0" r="${r}"/>`,
  square: (r) => `<rect x="${-r}" y="${-r}" width="${r * 2}" height="${r * 2}" rx="${r * 0.12}"/>`,
  triangle: (r) => `<polygon points="0,${-r} ${r * 0.92},${r * 0.7} ${-r * 0.92},${r * 0.7}"/>`,
  diamond: (r) => `<polygon points="0,${-r} ${r},0 0,${r} ${-r},0"/>`,
  pentagon: (r) => `<polygon points="${[0, 1, 2, 3, 4].map((k) => { const a = -Math.PI / 2 + (k * 2 * Math.PI) / 5; return `${(r * Math.cos(a)).toFixed(2)},${(r * Math.sin(a)).toFixed(2)}`; }).join(' ')}"/>`,
  hexagon: (r) => `<polygon points="${[0, 1, 2, 3, 4, 5].map((k) => { const a = (k * 2 * Math.PI) / 6; return `${(r * Math.cos(a)).toFixed(2)},${(r * Math.sin(a)).toFixed(2)}`; }).join(' ')}"/>`,
  star: (r) => `<polygon points="${[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((k) => { const rr = k % 2 === 0 ? r : r * 0.45; const a = -Math.PI / 2 + (k * Math.PI) / 5; return `${(rr * Math.cos(a)).toFixed(2)},${(rr * Math.sin(a)).toFixed(2)}`; }).join(' ')}"/>`,
  arrow: (r) => `<polygon points="0,${-r} ${r},0 ${r * 0.35},0 ${r * 0.35},${r} ${-r * 0.35},${r} ${-r * 0.35},0 ${-r},0"/>`,
  line: (r) => `<rect x="${-r}" y="${-r * 0.12}" width="${r * 2}" height="${r * 0.24}" rx="${r * 0.1}"/>`,
};

/** 单个图形 → SVG 片段（cx, cy 为中心，cell 为格子尺寸） */
export function figureSvg(spec, { cx = 50, cy = 50, cell = 100 } = {}) {
  const s = normalizeSpec(spec);
  const n = s.count;
  // 可用绘图区（留 12% 边距），所有图元必须落在这个范围内
  const box = cell * 0.76;
  const half = box / 2;
  let positions = [];
  let radius = cell * 0.17;
  if (s.layout === 'col') {
    radius = Math.min(cell * 0.17, n > 1 ? (box / (n - 1)) * 0.4 : cell * 0.17);
    for (let k = 0; k < n; k++) positions.push({ x: 0, y: n > 1 ? -half + (box * k) / (n - 1) : 0 });
  } else if (s.layout === 'grid') {
    const cols = 2;
    const rows = Math.ceil(n / cols);
    radius = Math.min(cell * 0.16, (box / cols) * 0.38, (box / Math.max(rows, 1)) * 0.38);
    for (let k = 0; k < n; k++) {
      const r0 = Math.floor(k / cols);
      const c0 = k % cols;
      const x = -half + (cols > 1 ? (box * c0) / (cols - 1) : 0);
      const y = rows > 1 ? -half + (box * r0) / (rows - 1) : 0;
      positions.push({ x, y });
    }
  } else if (s.layout === 'diag') {
    radius = Math.min(cell * 0.16, n > 1 ? (box / (n - 1)) * 0.38 : cell * 0.17);
    for (let k = 0; k < n; k++) {
      const t = n > 1 ? k / (n - 1) : 0.5;
      positions.push({ x: -half + box * t, y: half - box * t });
    }
  } else {
    // row
    radius = Math.min(cell * 0.17, n > 1 ? (box / (n - 1)) * 0.4 : cell * 0.17);
    for (let k = 0; k < n; k++) positions.push({ x: n > 1 ? -half + (box * k) / (n - 1) : 0, y: 0 });
  }
  radius = Math.max(cell * 0.07, radius * s.size);
  const fill = s.fill ? 'var(--fig-fill, #2b4a7d)' : 'none';
  const stroke = 'var(--fig-stroke, #2b4a7d)';
  return positions.map((pos) => `<g transform="translate(${(cx + pos.x).toFixed(2)},${(cy + pos.y).toFixed(2)}) rotate(${s.rotation})" fill="${fill}" stroke="${stroke}" stroke-width="2">${(SHAPE_PATH[s.shape] || SHAPE_PATH.circle)(radius)}</g>`).join('');
}

/** 一题完整 SVG：3 帧序列 + 问号 + 4 个选项（A-D），可选显示选项标签 */
export function questionSvg(sequence = [], options = [], { w = 360, h = 260 } = {}) {
  const frameW = w / 4;
  const seqH = h * 0.44;
  const optTop = seqH + 16;
  const optH = h - optTop - 6;
  const cells = sequence.slice(0, 3).map((spec, i) => `
    <g transform="translate(${i * frameW + frameW / 2},${seqH / 2})">
      <rect x="${-frameW / 2 + 8}" y="${-seqH / 2 + 8}" width="${frameW - 16}" height="${seqH - 16}" rx="10" fill="none" stroke="#d8dee9" stroke-width="1.5"/>
      ${figureSvg(spec, { cx: 0, cy: 0, cell: frameW - 20 })}
    </g>`).join('');
  const qMark = `<g transform="translate(${3 * frameW + frameW / 2},${seqH / 2})">
      <rect x="${-frameW / 2 + 8}" y="${-seqH / 2 + 8}" width="${frameW - 16}" height="${seqH - 16}" rx="10" fill="none" stroke="#d8dee9" stroke-width="1.5" stroke-dasharray="6 5"/>
      <text x="0" y="8" text-anchor="middle" font-size="26" fill="#8b98ab" font-family="system-ui">?</text>
    </g>`;
  const optW = w / 4;
  const optCells = options.slice(0, 4).map((spec, i) => `
    <g transform="translate(${i * optW + optW / 2},${optTop + optH / 2})">
      <rect x="${-optW / 2 + 6}" y="${-optH / 2 + 4}" width="${optW - 12}" height="${optH - 8}" rx="10" fill="none" stroke="#c9d2e0" stroke-width="1.5"/>
      ${figureSvg(spec, { cx: 0, cy: -4, cell: optW - 18 })}
      <text x="0" y="${optH / 2 - 10}" text-anchor="middle" font-size="13" fill="#6b7a8f" font-family="system-ui">${'ABCD'[i]}</text>
    </g>`).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="100%" style="max-width:${w}px;background:#fff;border-radius:12px">${cells}${qMark}${optCells}</svg>`;
}

/** 校验：序列 + 选项是否构成一道成立的题（恰好 1 个选项符合规律） */
/** 规律是否"肉眼可见"：参数必须有实质变化 */
export function ruleVisible(base, rule) {
  const b = normalizeSpec(base);
  const t = String((rule && rule.type) || '');
  const p = (rule && rule.params) || {};
  if (t === 'count_increment') {
    const step = Math.round(Number(p.step) || 0);
    if (step === 0) return '数量步长为 0，图形没有变化';
    if (b.count + step < 1 || b.count + step > 4) return '数量超出 1-4 范围，第二帧就撞顶';
  } else if (t === 'count_mirror') {
    if (b.count >= 4) return '起始数量已到 4，成对规律不可见';
  } else if (t === 'rotation_step') {
    if (Math.abs(Math.round(Number(p.deg) || 0)) === 0) return '旋转角度为 0';
  } else if (t === 'rotation_alternate') {
    if (Math.abs(Math.round(Number(p.deg) || 0)) === 0) return '交替旋转角度为 0';
  } else if (t === 'size_step') {
    if ((Number(p.ratio) || 0) <= 1.05) return '大小变化太小（<5%）看不出来';
  } else if (t === 'shape_cycle') {
    const list = (Array.isArray(p.list) ? p.list : []).map(normShape);
    if ([...new Set(list)].length < 2) return '形状循环列表少于 2 种，形状不变';
  } else if (t === 'layout_cycle') {
    if (b.count < 2) return '只有 1 个图形时，排列方式变化肉眼不可见';
    const ps = (Array.isArray(p.positions) ? p.positions : []).filter((x) => LAYOUTS.includes(x));
    if ([...new Set(ps)].length < 2) return '排列方式少于 2 种';
  } else if (t === 'fill_alternate') {
    // 黑白交替本身可见
  } else if (t === 'combo') {
    const parts = Array.isArray(p.parts) ? p.parts : [];
    if (parts.length < 2) return '组合规律至少要有 2 条子规则';
    for (const part of parts) {
      const r = ruleVisible(b, part);
      if (r) return '组合中的「' + part.type + '」不可见：' + r;
    }
  } else {
    return '未知规律类型：' + t;
  }
  return '';
}

/** 自动修补常见问题（尽量让 AI 的配方可用） */
export function repairRecipe(item = {}) {
  const base = normalizeSpec(item.base || {});
  let rule = item.rule || { type: 'count_increment', params: { step: 1 } };
  if (rule.type === 'layout_cycle' && base.count < 2) base.count = 2 + Math.floor(Math.random() * 2);
  if (rule.type === 'shape_cycle') {
    const list = (Array.isArray(rule.params && rule.params.list) ? rule.params.list : []).map(normShape);
    if ([...new Set(list)].length < 2) rule = { type: 'count_increment', params: { step: 1 } };
  }
  if (rule.type === 'combo') {
    const parts = (Array.isArray(rule.params && rule.params.parts) ? rule.params.parts : []).filter((x) => x && x.type);
    if (parts.length < 2) rule = { type: 'count_increment', params: { step: 1 } };
    else {
      const fixed = parts.map((x) => {
        if (x.type === 'layout_cycle' && base.count < 2) base.count = 2;
        if (x.type === 'rotation_step' && Math.abs(Number(x.params && x.params.deg) || 0) < 45) return { ...x, params: { ...(x.params || {}), deg: 90 } };
        if (x.type === 'count_increment' && Math.round(Number(x.params && x.params.step) || 0) === 0) return { ...x, params: { ...(x.params || {}), step: 1 } };
        return x;
      });
      rule = { ...rule, params: { ...(rule.params || {}), parts: fixed } };
    }
  }
  return { base, rule };
}

/** 规律涉及的"有效维度"：选项必须在这些维度上违反规律，否则会一题多解 */
export function ruleFields(rule) {
  const t = String((rule && rule.type) || '');
  if (t === 'combo') {
    const parts = Array.isArray(rule.params && rule.params.parts) ? rule.params.parts : [];
    const set = new Set();
    for (const part of parts) for (const f of ruleFields(part)) set.add(f);
    return [...set];
  }
  if (t === 'count_increment' || t === 'count_mirror') return ['count'];
  if (t === 'rotation_step' || t === 'rotation_alternate') return ['rotation'];
  if (t === 'fill_alternate') return ['fill'];
  if (t === 'size_step') return ['size'];
  if (t === 'shape_cycle') return ['shape'];
  if (t === 'layout_cycle') return ['layout'];
  return ['shape', 'count', 'rotation', 'fill', 'size', 'layout'];
}

/** 只在"有效维度"上比较（用于判断是否一题多解） */
export function sameOnFields(a, b, fields = []) {
  const x = normalizeSpec(a);
  const y = normalizeSpec(b);
  return fields.every((f) => x[f] === y[f]);
}

/** 生成"违反规律"的干扰项候选：只动有效维度 */
export function distractorSeeds(expected, rule) {
  const e = normalizeSpec(expected);
  const fields = ruleFields(rule);
  const out = [];
  const push = (spec) => {
    const s = normalizeSpec(spec);
    if (!out.some((o) => sameOnFields(o, s, fields)) && !sameOnFields(s, e, fields)) out.push(s);
  };
  if (fields.includes('count')) {
    for (const c of [1, 2, 3, 4]) if (c !== e.count) push({ ...e, count: c });
  }
  if (fields.includes('shape')) {
    for (const sh of SHAPES) if (sh !== e.shape) push({ ...e, shape: sh });
  }
  if (fields.includes('rotation')) {
    for (const d of [45, 90, 135, 180, 270]) push({ ...e, rotation: normRotation(e.rotation + d) });
  }
  if (fields.includes('fill')) push({ ...e, fill: !e.fill });
  if (fields.includes('size')) {
    for (const d of [0.2, -0.2, 0.4]) push({ ...e, size: Math.round(clamp(e.size + d, 0.6, 1.4) * 10) / 10 });
  }
  if (fields.includes('layout')) {
    for (const l of LAYOUTS) if (l !== e.layout) push({ ...e, layout: l });
  }
  return out;
}

export function validateQuestion({ base, rule, distractors, seqLen = 3 } = {}) {
  if (!base || !rule) return { ok: false, reason: '缺少 base/rule' };
  // 先修补（位置类只有 1 个图形 → 提到 2 个等），再校验规律是否肉眼可见
  const fixed = repairRecipe({ base, rule });
  base = fixed.base;
  rule = fixed.rule;
  const invisible = ruleVisible(base, rule);
  if (invisible) return { ok: false, reason: invisible };
  const fields = ruleFields(rule);
  const seq = [];
  for (let i = 0; i < seqLen; i++) seq.push(applyRule(base, i, rule));
  // 相邻帧在"有效维度"上必须不同，否则题面看不出规律
  for (let i = 1; i < seqLen; i++) {
    if (sameOnFields(seq[i - 1], seq[i], fields)) return { ok: false, reason: '相邻图形在规律维度上完全相同，规律不可见' };
  }
  const expected = applyRule(base, seqLen, rule);
  // 选项构造：正确答案 1 个 + 3 个"在规律维度上违反规律"的干扰项
  const seeds = distractorSeeds(expected, rule);
  // AI 给的干扰项若确实在规律维度上不成立，优先采纳（更自然）
  const fromAi = [];
  for (const d of (Array.isArray(distractors) ? distractors : [])) {
    const s = normalizeSpec(d);
    if (sameOnFields(s, expected, fields)) continue; // 与正确答案在规律上等价 → 会一题多解，丢弃
    if (fromAi.some((x) => sameSpec(x, s))) continue;
    fromAi.push(s);
  }
  const picked = [];
  for (const s of [...fromAi, ...seeds]) {
    if (picked.length >= 3) break;
    if (sameOnFields(s, expected, fields)) continue;
    if (picked.some((x) => sameSpec(x, s))) continue;
    if (picked.some((x) => sameOnFields(x, s, fields))) continue; // 干扰项彼此也要在规律维度上不同
    picked.push(s);
  }
  if (picked.length < 3) return { ok: false, reason: `可用干扰项不足（${picked.length}/3）` };
  // 打乱：正确答案位置随机
  const arr = [expected, ...picked];
  for (let i = arr.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [arr[i], arr[j]] = [arr[j], arr[i]]; }
  const answerIndex = arr.findIndex((u) => sameSpec(u, expected));
  // 终检：在规律维度上，只有 1 个选项等于正确答案
  const hits = arr.filter((u) => sameOnFields(u, expected, fields)).length;
  if (hits !== 1) return { ok: false, reason: `规律维度上正确答案出现 ${hits} 次` };
  return { ok: true, sequence: seq, expected, options: arr, answerIndex, fields, ruleText: ruleLabel(rule), svg: questionSvg(seq, arr) };
}

/** 生成一道题（本地变异兜底：distractors 无效也能出题） */
export function buildQuestion(item = {}) {
  const base = normalizeSpec(item.base || { shape: 'circle', count: 1 });
  const rule = item.rule || { type: 'count_increment', params: { step: 1 } };
  return validateQuestion({ base, rule, distractors: item.distractors || [], seqLen: 3 });
}
