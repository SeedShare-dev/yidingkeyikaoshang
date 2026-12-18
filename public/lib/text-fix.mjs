// public/lib/text-fix.mjs — 题干/材料文本清洗（服务端与 App 共用）
// 1) 材料引用 [materialid]187366[/materialid] → 「给定资料3」（按该卷材料顺序编号）
// 2) LaTeX 公式图 <img flag="tex" src="..."> → OCR 出的文本（如 12.33%）

const MATERIAL_REF = /\[materialid\]\s*(\d+)\s*\[\/materialid\]/g;

/** 把 materialid 标记换成人类可读的「给定资料N」；map: materialId → 序号 */
export function humanizeMaterialRefs(text, map = new Map()) {
  const s = String(text || '');
  if (!s.includes('[materialid]')) return s;
  const num = (id) => map.get(String(id)) || '';
  // 1) 「给定资料[1]~[3]」或「资料[1]-[3]」 → 「给定资料1~3」
  let out = s.replace(
    /(给定资料|资料|材料)((?:<[^>]+>|\s)*)\[materialid\]\s*(\d+)\s*\[\/materialid\]\s*[~～—–-]\s*\[materialid\]\s*(\d+)\s*\[\/materialid\]/g,
    (m, pre, tags, a, b) => {
      const na = num(a);
      const nb = num(b);
      if (!na || !nb) return pre + tags;
      return `${pre}${na === nb ? na : `${na}~${nb}`}${tags}`;
    },
  );
  // 2) 「给定资料[3]」→「给定资料3」（前面已有「资料」字样时不重复）
  out = out.replace(
    /(给定资料|资料|材料)((?:<[^>]+>|\s)*)\[materialid\]\s*(\d+)\s*\[\/materialid\]/g,
    (m, pre, tags, id) => `${pre}${num(id)}${tags}`,
  );
  // 3) 裸区间 [1]~[3]
  out = out.replace(
    /\[materialid\]\s*(\d+)\s*\[\/materialid\]\s*[~～—–-]\s*\[materialid\]\s*(\d+)\s*\[\/materialid\]/g,
    (m, a, b) => {
      const na = num(a);
      const nb = num(b);
      if (!na || !nb) return '（见材料）';
      return na === nb ? `给定资料${na}` : `给定资料${na}~${nb}`;
    },
  );
  // 4) 其余单个标记
  out = out.replace(MATERIAL_REF, (m, id) => {
    const n2 = num(id);
    return n2 ? `给定资料${n2}` : '（见材料）';
  });
  return out;
}

/** 构造 materialId → 序号（1 起）映射；materials 为 [{id, idx}] 按 idx 升序 */
export function buildMaterialIndex(materials = []) {
  const sorted = [...materials].sort((a, b) => (Number(a.idx) || 0) - (Number(b.idx) || 0));
  const map = new Map();
  // 用 idx+1 作为序号（调用方可以传入间隔的 idx 来表达真实资料编号）
  sorted.forEach((m) => { if (m && m.id != null) map.set(String(m.id), (Number(m.idx) || 0) + 1); });
  return map;
}

const TEX_IMG = /<img[^>]*flag="tex"[^>]*>/g;
const SRC_RE = /src="([^"]+)"/;

/** 把公式图标签替换成文本；lookup(url) → 文本或空 */
export function inlineFormulaImages(text, lookup) {
  const s = String(text || '');
  if (!s.includes('flag="tex"')) return s;
  return s.replace(TEX_IMG, (tag) => {
    const m = tag.match(SRC_RE);
    const t = m ? lookup(m[1]) : '';
    return t ? ` ${t} ` : '（公式）';
  });
}

/** 从 HTML 里抽出所有公式图 URL */
export function extractFormulaUrls(text) {
  const out = [];
  for (const tag of String(text || '').match(TEX_IMG) || []) {
    const m = tag.match(SRC_RE);
    if (m) out.push(m[1]);
  }
  return out;
}