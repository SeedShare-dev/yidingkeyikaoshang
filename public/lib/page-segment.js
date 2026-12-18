// public/lib/page-segment.js — 扫描页「按题切块」：行投影 + 空白带检测（纯函数，无 canvas 依赖）
// 输入：ImageData 风格的 { data, width, height }；输出：纵向切块 [{y1,y2,lines}]，供上层裁图。

/** 行投影：返回每行墨点数量 */
export function rowInkCounts({ data, width, height }, inkThreshold = 200) {
  const rows = new Int32Array(height);
  for (let y = 0; y < height; y++) {
    let c = 0;
    const base = y * width * 4;
    for (let x = 0; x < width; x++) {
      const i = base + x * 4;
      const a = data[i + 3];
      if (a === 0) continue; // 透明视为白
      const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      if (lum < inkThreshold) c++;
    }
    rows[y] = c;
  }
  return rows;
}

const median = (arr) => {
  const a = arr.filter((v) => Number.isFinite(v)).sort((x, y) => x - y);
  return a.length ? a[Math.floor(a.length / 2)] : 0;
};
/** 低分位：题内行距是"最小的一批 gap"，用低分位才能拿到正确基准 */
const percentile = (arr, p) => {
  const a = arr.filter((v) => Number.isFinite(v) && v >= 0).sort((x, y) => x - y);
  if (!a.length) return 0;
  return a[Math.min(a.length - 1, Math.floor(a.length * p))];
};

/**
 * 按"题间空白带"把一页切成若干题块。
 * @param {{data,width,height}} img
 * @param {{inkThreshold?:number, minInkRatio?:number, minGap?:number, gapFactor?:number}} opts
 * @returns {{segments: Array<{y1:number,y2:number,lines:number}>, lineHeight:number, lineGap:number, gapThreshold:number}}
 */
export function segmentPageByRows(img, opts = {}) {
  const { width, height } = img;
  const inkThreshold = opts.inkThreshold ?? 200;
  const minInk = Math.max(2, Math.floor(width * (opts.minInkRatio ?? 0.002)));
  const rows = rowInkCounts(img, inkThreshold);

  // 1) 连续"有墨行"→ runs
  const runs = [];
  let s = -1;
  for (let y = 0; y < height; y++) {
    const on = rows[y] >= minInk;
    if (on && s < 0) s = y;
    if (!on && s >= 0) { runs.push({ y1: s, y2: y - 1 }); s = -1; }
  }
  if (s >= 0) runs.push({ y1: s, y2: height - 1 });
  if (!runs.length) return { segments: [], lineHeight: 0, lineGap: 0, gapThreshold: 0 };
  if (runs.length === 1) return { segments: [{ y1: runs[0].y1, y2: runs[0].y2, lines: 1 }], lineHeight: runs[0].y2 - runs[0].y1 + 1, lineGap: 0, gapThreshold: 0 };

  // 2) 行高与行间距基准
  const gaps = [];
  for (let i = 1; i < runs.length; i++) gaps.push(runs[i].y1 - runs[i - 1].y2 - 1);
  const lineGap = percentile(gaps, 0.35); // 题内行距取低分位（题间空白天生偏大，用中位数会把阈值抬飞）
  const lineHeight = median(runs.map((r) => r.y2 - r.y1 + 1));
  // 题间空白明显大于行间空白
  const gapThreshold = Math.max(
    opts.minGap ?? 10,
    lineHeight * (opts.gapFactor ?? 0.9),
    lineGap * 2.2,
  );

  // 3) 按 gap 分组合并
  const groups = [];
  let cur = { y1: runs[0].y1, y2: runs[0].y2, lines: 1 };
  for (let i = 1; i < runs.length; i++) {
    const gap = runs[i].y1 - runs[i - 1].y2 - 1;
    if (gap >= gapThreshold) {
      groups.push(cur);
      cur = { y1: runs[i].y1, y2: runs[i].y2, lines: 1 };
    } else {
      cur.y2 = runs[i].y2;
      cur.lines++;
    }
  }
  groups.push(cur);

  // 4) 去掉极矮噪声带，留一点上下留白
  const minSegH = Math.max(6, lineHeight * 0.7);
  const pad = Math.round(lineHeight * 0.45);
  const segments = groups
    .filter((g) => g.y2 - g.y1 + 1 >= minSegH)
    .map((g) => ({
      y1: Math.max(0, g.y1 - pad),
      y2: Math.min(height - 1, g.y2 + pad),
      lines: g.lines,
    }));
  return { segments, lineHeight, lineGap, gapThreshold };
}
/**
 * 列投影：在指定纵向范围内找「图块列簇」，用于图形推理的选项行（横向 4 个等宽图）识别。
 * @param {{data,width,height}} img
 * @param {number} yFrom 起始行（含）
 * @param {number} yTo 结束行（含）
 * @param {{inkThreshold?:number, minInkRatio?:number, maxClusters?:number}} opts
 * @returns {Array<{x1:number,x2:number,ink:number}>} 列簇（按 x 从左到右）
 */
export function detectOptionColumns(img, yFrom, yTo, opts = {}) {
  const { width, height } = img;
  const y1 = Math.max(0, Math.floor(yFrom));
  const y2 = Math.min(height - 1, Math.ceil(yTo));
  if (y2 - y1 < 8) return [];
  const inkThreshold = opts.inkThreshold ?? 200;
  const colInk = new Int32Array(width);
  for (let y = y1; y <= y2; y++) {
    const base = y * width * 4;
    for (let x = 0; x < width; x++) {
      const i = base + x * 4;
      if (img.data[i + 3] === 0) continue;
      const lum = 0.299 * img.data[i] + 0.587 * img.data[i + 1] + 0.114 * img.data[i + 2];
      if (lum < inkThreshold) colInk[x]++;
    }
  }
  const minInk = Math.max(2, Math.floor((y2 - y1 + 1) * (opts.minInkRatio ?? 0.02)));
  // 合并相邻有墨列 → 列簇，并允许小间隙（图形内部笔画断开）
  const gapTolerance = Math.max(6, Math.round(width * 0.012));
  const clusters = [];
  let start = -1;
  let lastInk = -1;
  for (let x = 0; x < width; x++) {
    const on = colInk[x] >= minInk;
    if (on) {
      if (start < 0) start = x;
      lastInk = x;
    } else if (start >= 0 && x - lastInk > gapTolerance) {
      clusters.push({ x1: start, x2: lastInk });
      start = -1;
    }
  }
  if (start >= 0) clusters.push({ x1: start, x2: lastInk });
  // 过滤太窄的簇（可能是文字/字母）
  const minW = Math.max(10, Math.round(width * 0.03));
  const out = clusters
    .filter((c) => c.x2 - c.x1 + 1 >= minW)
    .map((c) => ({ ...c, ink: 0 }));
  const max = opts.maxClusters ?? 6;
  return out.slice(0, max);
}

/** 判断这 4 个列簇是否像"选项行"：数量=4 且宽度相近 */
export function looksLikeOptionRow(cols, width) {
  if (!Array.isArray(cols) || cols.length !== 4) return false;
  const ws = cols.map((c) => c.x2 - c.x1 + 1);
  const avg = ws.reduce((s, w) => s + w, 0) / 4;
  if (avg <= 0) return false;
  const maxDev = Math.max(...ws.map((w) => Math.abs(w - avg) / avg));
  const gapsOk = cols.every((c, i) => (i === 0 ? c.x1 < width * 0.25 : c.x1 > cols[i - 1].x2));
  return maxDev <= 0.55 && gapsOk;
}