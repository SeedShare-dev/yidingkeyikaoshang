#!/usr/bin/env node
// tools/tiku-convert.mjs — PC 端「题本 → 题库 JSON」零 token 转换器
//
// 用途：把题本转成 App 能直接导入的 JSON（导入时不再调 AI，0 token、秒级）
//   · 带文本层的 PDF  → 直接抽文本 → 规则切题
//   · 任何 OCR 出来的 txt/md（Umi-OCR / PaddleOCR / Adobe / 微信截图识别…）→ 规则切题
//   · 扫描版 PDF（无文本层）→ 会提示你先 OCR，不会瞎猜
//
// 用法：
//   node tools/tiku-convert.mjs 题本.pdf
//   node tools/tiku-convert.mjs 题本.pdf --name "四海数量关系" --subject 刷题本
//   node tools/tiku-convert.mjs ocr结果.txt --answers 答案.txt --out 题本.json
//
// 参数：
//   --name      题库名（默认取文件名）
//   --subject   科目（默认 刷题本）
//   --answers   答案文件（支持 "1-5 ABCCD" / "1.A 2.B" / "1 A" 三种写法）
//   --out       输出路径（默认 <输入名>.json）
//   --min-opts  至少几个选项才算合格题（默认 2）
import fs from 'node:fs';
import path from 'node:path';
import { parseTxt, detectChapters } from '../public/lib/custom-parser.js';
import { parseAnswerKey, applyAnswers } from '../public/lib/answer-key.js';

const args = process.argv.slice(2);
const opts = { minOpts: 2 };
const files = [];
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--name') opts.name = args[++i];
  else if (a === '--subject') opts.subject = args[++i];
  else if (a === '--answers') opts.answers = args[++i];
  else if (a === '--out') opts.out = args[++i];
  else if (a === '--min-opts') opts.minOpts = Number(args[++i]) || 2;
  else if (a === '--split-chapter') opts.splitChapter = true;
  else if (a.startsWith('--')) { console.error('未知参数：' + a); process.exit(1); }
  else files.push(a);
}
const input = files[0];
if (!input) {
  console.log('用法：node tools/tiku-convert.mjs <题本.pdf|txt> [--name 名称] [--subject 刷题本] [--answers 答案.txt] [--out out.json]');
  process.exit(1);
}
if (!fs.existsSync(input)) { console.error('文件不存在：' + input); process.exit(1); }

// 只修康熙部首与全角空格；**保留全角标点**（题本里的，。：；是正常中文，不要转成半角）
const clean = (s) => String(s || '')
  .replace(/[\u2E80-\u2FDF]/g, (c) => c.normalize('NFKC'))
  .replace(/\u3000/g, ' ');

/** 按 Y 坐标重建行（与 App 内 pageTextByY 同思路：hasEOL 不可靠） */
function pageTextByY(items) {
  const rows = [];
  for (const it of items) {
    if (!it.str) continue;
    const y = Math.round(it.transform[5]);
    let row = rows.find((r) => Math.abs(r.y - y) <= 2);
    if (!row) { row = { y, items: [] }; rows.push(row); }
    row.items.push({ x: it.transform[4], s: it.str });
  }
  rows.sort((a, b) => b.y - a.y);
  return rows.map((r) => r.items.sort((a, b) => a.x - b.x).map((i) => i.s).join('')).join('\n');
}

async function pdfText(file) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const data = new Uint8Array(fs.readFileSync(file));
  const doc = await pdfjs.getDocument({ data, useSystemFonts: true, isEvalSupported: false }).promise;
  const pages = [];
  let chars = 0;
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const tc = await page.getTextContent();
    const txt = pageTextByY(tc.items);
    chars += txt.replace(/\s/g, '').length;
    pages.push(txt);
  }
  return { text: pages.join('\n\n'), pages: doc.numPages, chars };
}

function finalize(questions) {
  return questions
    .map((q) => ({
      prompt: String(q.prompt || '').replace(/\s+/g, ' ').trim(),
      options: (q.options || []).map((o) => String(o).trim()),
      answer: String(q.answer || '').trim(),
      analysis: String(q.analysis || '').trim(),
    }))
    .filter((q) => q.prompt);
}

(async () => {
  const ext = path.extname(input).toLowerCase();
  let text = '';
  let pageInfo = '';
  if (ext === '.pdf') {
    const r = await pdfText(input);
    pageInfo = `${r.pages} 页 / 文本层 ${r.chars} 字`;
    if (r.chars < 50) {
      console.error('\n✗ 这份 PDF 没有文本层（纯扫描件）：', pageInfo);
      console.error('  请先用 OCR 工具转成 txt，再运行：');
      console.error('    · Umi-OCR（免费、离线、支持批量）https://github.com/hiroi-sora/Umi-OCR');
      console.error('    · PaddleOCR（准确率高，适合题本）');
      console.error('    · Adobe Acrobat「识别文字」后另存为 txt');
      console.error('  然后：node tools/tiku-convert.mjs 识别结果.txt --name "书名"\n');
      process.exit(2);
    }
    text = clean(r.text);
  } else {
    text = clean(fs.readFileSync(input, 'utf8'));
    pageInfo = `文本 ${text.replace(/\s/g, '').length} 字`;
  }

  console.log(`· 读取 ${path.basename(input)}（${pageInfo}）`);
  let questions = parseTxt(text);
  // 章节拆分：一本书 → 每章一份 JSON（章节名进文件名，App 导入后书架目录就是章节）
  if (opts.splitChapter) {
    const chs = detectChapters(text);
    if (chs.length < 2) {
      console.log('· 章节识别：未检测到可靠章节结构，按单文件处理');
    } else {
      const base = opts.name || path.basename(input).replace(/\.[^.]+$/, '');
      const dir = path.join(path.dirname(input), base.replace(/[\\/:*?"<>|]/g, '_') + '-chapters');
      fs.mkdirSync(dir, { recursive: true });
      let sumQ = 0;
      const index = [];
      chs.forEach((c, i) => {
        const qs = finalize(parseTxt(c.body)).filter((q) => q.options.length >= opts.minOpts || q.answer);
        if (!qs.length) return;
        const safe = c.title.replace(/[\\/:*?"<>|]/g, '_').slice(0, 40);
        const file = path.join(dir, `${String(i + 1).padStart(2, '0')}-${safe}.json`);
        fs.writeFileSync(file, JSON.stringify({
          name: `${base}·${c.title}`.slice(0, 60),
          subject: opts.subject || '刷题本',
          source: path.basename(input),
          chapter: c.title,
          count: qs.length,
          generatedAt: new Date().toISOString(),
          questions: qs,
        }, null, 1));
        sumQ += qs.length;
        index.push(`  ${path.basename(file)}  ${qs.length} 题`);
      });
      console.log(`\n✓ 按章节拆成 ${index.length} 份（共 ${sumQ} 题）：${dir}`);
      index.forEach((l) => console.log(l));
      console.log('  下一步：整批传到手机，逐个导入（JSON 不调 AI，0 token）\n');
      return;
    }
  }
  console.log(`· 规则切题：${questions.length} 题（其中 ${questions.filter((q) => (q.options || []).length >= 2).length} 题带选项）`);

  // 答案合并
  if (opts.answers) {
    if (!fs.existsSync(opts.answers)) { console.error('答案文件不存在：' + opts.answers); process.exit(1); }
    const keyText = fs.readFileSync(opts.answers, 'utf8');
    const map = parseAnswerKey(keyText);
    const n = (map instanceof Map) ? map.size : Object.keys(map || {}).length;
    const applied = applyAnswers(questions, map);
    console.log(`· 答案合并：解析到 ${n} 个答案，套用 ${applied} 题`);
  }

  questions = finalize(questions).filter((q) => q.options.length >= opts.minOpts || q.answer);
  if (!questions.length) {
    console.error('\n✗ 没有切出题目：检查文本是否包含「1. 题干 / A. 选项」这类结构\n');
    process.exit(3);
  }

  const withOpts = questions.filter((q) => q.options.length >= 2).length;
  const withAns = questions.filter((q) => q.answer).length;
  const out = {
    name: opts.name || path.basename(input).replace(/\.[^.]+$/, ''),
    subject: opts.subject || '刷题本',
    source: path.basename(input),
    count: questions.length,
    generatedAt: new Date().toISOString(),
    questions,
  };
  const outPath = opts.out || path.join(path.dirname(input), path.basename(input).replace(/\.[^.]+$/, '') + '.json');
  fs.writeFileSync(outPath, JSON.stringify(out, null, 1));
  const size = fs.statSync(outPath).size;
  console.log(`\n✓ 输出：${outPath}`);
  console.log(`  ${questions.length} 题（带选项 ${withOpts} · 有答案 ${withAns}）· ${(size / 1024).toFixed(0)} KB · 0 token`);
  console.log('  下一步：把 JSON 传到手机 → 首页「自定义题库」→ 导入题目 → 选这个 .json 文件\n');
})();
