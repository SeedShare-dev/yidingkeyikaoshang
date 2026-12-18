// public/lib/math-format.js — 把 AI 吐出的 LaTeX/伪公式整理成可读文本
// 目标：像 DeepSeek 客户端那样"方正"——分数、乘除、上下标、根号都变成正常符号，而不是 \frac{}{} 满天飞。
const GREEK = {
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', theta: 'θ', lambda: 'λ',
  mu: 'μ', pi: 'π', rho: 'ρ', sigma: 'σ', phi: 'φ', omega: 'ω',
  Delta: 'Δ', Sigma: 'Σ', Omega: 'Ω',
};
const SUP = { 0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹', n: 'ⁿ' };
const SUB = { 0: '₀', 1: '₁', 2: '₂', 3: '₃', 4: '₄', 5: '₅', 6: '₆', 7: '₇', 8: '₈', 9: '₉' };

function stripBraces(s) {
  s = String(s || '').trim();
  if (s.startsWith('{') && s.endsWith('}')) return s.slice(1, -1);
  return s;
}

/** 主函数：LaTeX → 可读文本 */
export function normalizeMathText(input) {
  let s = String(input ?? '');
  if (!s) return s;
  // 1) 代码块围栏与行内美元符（保留 $ 外的中文）
  s = s.replace(/```(?:latex|math|tex)?\s*/gi, '').replace(/```/g, '');
  s = s.replace(/\$\$([\s\S]*?)\$\$/g, (_, m) => ` ${m.trim()} `);
  s = s.replace(/\$([^$\n]{1,200})\$/g, (_, m) => ` ${m.trim()} `);
  // 2) 常用命令
  s = s.replace(/\\times/g, '×').replace(/\\div/g, '÷').replace(/\\cdot/g, '·')
       .replace(/\\pm/g, '±').replace(/\\mp/g, '∓')
       .replace(/\\leq?|\\le\b/g, '≤').replace(/\\geq?|\\ge\b/g, '≥')
       .replace(/\\neq?|\\ne\b/g, '≠').replace(/\\approx/g, '≈')
       .replace(/\\infty/g, '∞').replace(/\\degree|\\circ/g, '°')
       .replace(/\\angle/g, '∠').replace(/\\triangle/g, '△').replace(/\\parallel/g, '∥')
       .replace(/\\perp/g, '⊥').replace(/\\in\b/g, '∈').replace(/\\cup/g, '∪').replace(/\\cap/g, '∩')
       .replace(/\\%|\\percent/g, '%').replace(/\\left|\\right/g, '');
  s = s.replace(/\\(alpha|beta|gamma|delta|epsilon|theta|lambda|mu|pi|rho|sigma|phi|omega|Delta|Sigma|Omega)\b/g, (_, k) => GREEK[k] || k);
  // 3) 分数：\frac{a}{b} / \dfrac / \tfrac → (a)/(b)，纯数字时直接 a/b
  for (let i = 0; i < 4; i++) {
    s = s.replace(/\\[dt]?frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, (_, a, b) => {
      const x = stripBraces(a), y = stripBraces(b);
      return /^[\d.]+$/.test(x) && /^[\d.]+$/.test(y) ? `${x}/${y}` : `(${x})/(${y})`;
    });
  }
  // 4) 根号
  s = s.replace(/\\sqrt\s*\{([^{}]*)\}/g, (_, a) => `√(${stripBraces(a)})`);
  s = s.replace(/\\sqrt\s*(\d)/g, (_, a) => `√${a}`);
  // 5) 上下标：^{2} → ²，_{1} → ₁
  s = s.replace(/\^\{([^{}]*)\}/g, (_, e) => {
    const t = stripBraces(e);
    return /\d/.test(t) ? t.replace(/[\dn]/g, (c) => SUP[c] || c) : `^${t}`;
  });
  s = s.replace(/\^(\d)/g, (_, d) => SUP[d] || d);
  s = s.replace(/_\{([^{}]*)\}/g, (_, e) => {
    const t = stripBraces(e);
    return /\d/.test(t) ? t.replace(/\d/g, (c) => SUB[c] || c) : `_${t}`;
  });
  // 6) 文本包装与残留命令
  s = s.replace(/\\(?:text|mathrm|mathbf|mathit|operatorname)\s*\{([^{}]*)\}/g, (_, a) => stripBraces(a));
  s = s.replace(/\\(?:left|right|big|Big|displaystyle|quad|qquad|,|;|:|!)/g, ' ');
  s = s.replace(/\\([a-zA-Z]+)/g, '$1');
  // 7) 收尾：多余空格、成对括号里的单符号
  s = s.replace(/[ \t]{2,}/g, ' ').replace(/\(\s*([\d.]+)\s*\)\s*\/\s*\(\s*([\d.]+)\s*\)/g, '($1)/($2)');
  s = s.replace(/√\(([^()]*)\)/g, (m, a) => `√${a}`);
  return s.trim();
}

/** 题干/解析统一过一遍（不动换行结构） */
export function normalizeMathBlock(text) {
  return String(text ?? '').split('\n').map((line) => normalizeMathText(line)).join('\n');
}