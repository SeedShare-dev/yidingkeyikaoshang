// tools/pdf-ocr-parse.mjs — 扫描 PDF → 逐页 OCR（带坐标）+ 按题号坐标裁题
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(ROOT, '.build-env', 'pdf-ocr');
fs.mkdirSync(OUT_DIR, { recursive: true });

/** 调 Umi-OCR，返回带坐标的文本框 */
export async function umiOcrBoxes(pngPath) {
  const b64 = fs.readFileSync(pngPath).toString('base64');
  const r = await fetch('http://127.0.0.1:1224/api/ocr', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ base64: b64 }),
  });
  const j = await r.json();
  if (!j || j.code !== 100) return [];
  return (j.data || []).map((d) => ({
    text: d.text,
    x: d.box[0][0], y: d.box[0][1],
    x2: d.box[2][0], y2: d.box[2][1],
    h: Math.max(1, d.box[2][1] - d.box[0][1]),
  }));
}

/** 把一页的文本框还原成按行排列的文本 */
export function boxesToText(items) {
  const sorted = [...items].sort((a, b) => (Math.abs(a.y - b.y) > 4 ? a.y - b.y : a.x - b.x));
  let out = '';
  let lastY = null;
  let lastH = 0;
  for (const it of sorted) {
    if (lastY !== null && Math.abs(it.y - lastY) > Math.max(6, lastH * 0.6)) { out += '\n'; lastY = it.y; lastH = it.h; }
    else if (lastY === null) { lastY = it.y; lastH = it.h; }
    out += it.text;
  }
  return out;
}

/** 确保 Umi-OCR 的 HTTP 服务在跑（没跑就自动启动，约 3 秒就绪） */
export async function ensureOcr() {
  const probe = async () => {
    try { const r = await fetch('http://127.0.0.1:1224/api/ocr/get_options', { signal: AbortSignal.timeout(2500) }); return r.ok; } catch { return false; }
  };
  if (await probe()) return true;
  // Umi-OCR 可执行文件路径：优先取环境变量 UMI_OCR_EXE，否则用默认安装位置
  const exe = process.env.UMI_OCR_EXE || 'C:\\Program Files\\Umi-OCR\\Umi-OCR.exe';
  try {
    const { spawn } = await import('node:child_process');
    spawn(exe, ['--hide'], { detached: true, stdio: 'ignore', cwd: path.dirname(exe) }).unref();
  } catch { return false; }
  for (let i = 0; i < 70; i++) {
    await new Promise((r) => setTimeout(r, 900));
    if (await probe()) { console.log('  Umi-OCR 已自动启动'); return true; }
  }
  return false;
}

export async function pdfToPages(pdfPath, { scale = 2.2, limit = 0, onPage } = {}) {
  if (!(await ensureOcr())) throw new Error('Umi-OCR 未能启动，请手动打开 Umi-OCR 后重试');
  const data = new Uint8Array(fs.readFileSync(pdfPath));
  const doc = await pdfjs.getDocument({ data, useSystemFonts: true }).promise;
  const total = limit ? Math.min(limit, doc.numPages) : doc.numPages;
  const pages = [];
  for (let pn = 1; pn <= total; pn++) {
    const page = await doc.getPage(pn);
    const vp = page.getViewport({ scale });
    const canvas = createCanvas(Math.round(vp.width), Math.round(vp.height));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport: vp }).promise;
    const png = path.join(OUT_DIR, `p${String(pn).padStart(3, '0')}.png`);
    fs.writeFileSync(png, canvas.toBuffer('image/png'));
    const items = await umiOcrBoxes(png);
    const text = boxesToText(items);
    pages.push({ page: pn, png, text, items, width: canvas.width, height: canvas.height });
    if (onPage) onPage(pages[pages.length - 1]);
  }
  return pages;
}

/** 用「题号」的 y 坐标当切点：返回每题 {n, page, yStart, yEnd, text} */
/** 把一页的文本框按 y 聚成「行」，返回 [{y, text, items}] */
export function pageLines(items) {
  const sorted = [...items].sort((a, b) => (Math.abs(a.y - b.y) > 6 ? a.y - b.y : a.x - b.x));
  const lines = [];
  for (const it of sorted) {
    const last = lines[lines.length - 1];
    if (last && Math.abs(it.y - last.y) <= 10) {
      last.items.push(it);
      last.text += it.text;
      last.y = Math.min(last.y, it.y);
    } else {
      lines.push({ y: it.y, text: it.text, items: [it] });
    }
  }
  for (const l of lines) l.items.sort((a, b) => a.x - b.x);
  return lines;
}

/** 用「行首题号」的 y 坐标当切点：返回每题 {n, page, yStart, yEnd, png} */
export function splitPageByQuestionNumbers(page) {
  const Q = /^\s*(\d{1,3})\s*[.、．]/;
  const lines = pageLines(page.items);
  const marks = [];
  for (const l of lines) {
    const m = String(l.text).match(Q);
    if (!m) continue;
    const n = Number(m[1]);
    if (!Number.isFinite(n) || n < 1 || n > 200) continue;
    marks.push({ n, y: l.y });
  }
  const out = [];
  let last = 0;
  for (let i = 0; i < marks.length; i++) {
    const m = marks[i];
    // 只接受「比上一题大」的题号（跨页延续也不回退）
    if (m.n <= last) continue;
    // 每页独立判断：只要页内题号递增即可（不做全局首题限制）
    const next = marks.slice(i + 1).find((x) => x.n > m.n);
    out.push({ n: m.n, page: page.page, yStart: Math.max(0, m.y - 10), yEnd: next ? next.y - 10 : page.height, png: page.png });
    last = m.n;
  }
  return out;
}

/** 按坐标裁出单题图像（JPEG dataUrl） */
export async function cropQuestion(seg, { padTop = 0, padBottom = 10 } = {}) {
  const img = await loadImage(seg.png);
  const y = Math.max(0, Math.round(seg.yStart - padTop));
  const h = Math.max(20, Math.round(Math.min(seg.yEnd + padBottom, img.height) - y));
  const canvas = createCanvas(img.width, h);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, h);
  ctx.drawImage(img, 0, y, img.width, h, 0, 0, img.width, h);
  return 'data:image/jpeg;base64,' + canvas.toBuffer('image/jpeg', 0.82).toString('base64');
}

if (process.argv[1] && process.argv[1].endsWith('pdf-ocr-parse.mjs')) {
  const pdf = process.argv[2];
  if (!pdf) { console.log('用法: node tools/pdf-ocr-parse.mjs <pdf> [--limit=N]'); process.exit(1); }
  const limit = Number(process.argv.find((a) => a.startsWith('--limit='))?.split('=')[1] || 0);
  const t0 = Date.now();
  const pages = await pdfToPages(pdf, { limit, onPage: (p) => console.log(`  第 ${p.page} 页 ${p.items.length} 个文本框`) });
  const segs = pages.flatMap((p) => splitPageByQuestionNumbers(p));
  console.log(`✓ ${pages.length} 页 → ${segs.length} 个题号切点，耗时 ${((Date.now() - t0) / 1000).toFixed(0)}s`);
  console.log('  题号序列:', segs.map((s) => s.n).join(','));
}
