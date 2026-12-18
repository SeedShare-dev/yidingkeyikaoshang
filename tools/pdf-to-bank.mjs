// tools/pdf-to-bank.mjs — 扫描 PDF → 坐标切题（文字 + 裁图）→ 导入刷题本
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { pdfToPages, splitPageByQuestionNumbers, cropQuestion, pageLines } from './pdf-ocr-parse.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** 从一页的文本框里取 [yStart,yEnd) 区间的文本 */
function textInRange(page, yStart, yEnd) {
  const items = page.items.filter((it) => it.y >= yStart - 4 && it.y < yEnd);
  return pageLines(items).map((l) => l.text);
}

/** 行文本 → {prompt, options[]} */
/** 整段文本 → {prompt, options}：按 A/B/C/D 标记切分（兼容横向排布与全角标点） */
function textToQuestion(raw) {
  // 去掉页眉页脚噪声
  let text = String(raw || '')
    .replace(/第\s*\d+\s*页\s*共\s*\d+\s*页/g, ' ')
    .replace(/[ \t\u3000]+/g, ' ')
    .replace(/\n+/g, ' ')
    // OCR 常把中文词按行拆开并留空格：两个汉字之间的空格去掉
    .replace(/([\u4e00-\u9fa5])\s+(?=[\u4e00-\u9fa5])/g, (m, c) => c)
    // 去掉残留题号
    .replace(/^\s*\d{1,3}\s*[.、．]\s*/, '')
    .trim();
  const L = 'ABCD';
  const marks = [];
  let expect = 0;
  // 标记：A. A．A、A, A，A: 后接内容；必须按 A→B→C→D 顺序出现，避免正文误判
  const re = /([ABCD])\s*(?:[.．、,，:：]\s*|(?=[\u4e00-\u9fa5(（]))/g;
  for (const m of text.matchAll(re)) {
    if (m[1] !== L[expect]) continue;
    marks.push({ start: m.index, end: m.index + m[0].length });
    expect += 1;
    if (expect === 4) break;
  }
  if (!marks.length) {
    // 没有选项标记：可能是「①②③④ 择项」题，题干保留全文
    if (/填入问号处|最合适的一个|呈现.定的规律/.test(text)) return { prompt: text, options: ['A（见图）', 'B（见图）', 'C（见图）', 'D（见图）'] };
    return { prompt: text, options: [] };
  }
  const prompt = text.slice(0, marks[0].start).trim();
  const options = marks.map((mk, i) => text.slice(mk.end, i + 1 < marks.length ? marks[i + 1].start : text.length).trim());
  // 清掉选项尾巴上的残留题号（下一题混进来）
  const cleaned = options.map((o) => o.replace(/\s*\d{1,3}\s*[.、．]\s*$/, '').trim());
  return { prompt, options: cleaned };
}

/** 兼容旧调用：行数组 → 整段 */
function linesToQuestion(lines) {
  return textToQuestion((lines || []).join('\n'));
}

if (process.argv[1] && process.argv[1].endsWith('pdf-to-bank.mjs')) {
  const pdf = process.argv[2];
  const name = process.argv.find((a) => a.startsWith('--name='))?.split('=')[1] || path.basename(String(pdf), '.pdf');
  const doImport = process.argv.includes('--import');
  const limit = Number(process.argv.find((a) => a.startsWith('--limit='))?.split('=')[1] || 0);
  if (!pdf) { console.log('用法: node tools/pdf-to-bank.mjs <pdf> [--name=卷名] [--import] [--limit=N]'); process.exit(1); }

  const t0 = Date.now();
  const pages = await pdfToPages(pdf, { limit });
  const byPage = new Map(pages.map((p) => [p.page, p]));
  const segs = pages.flatMap((p) => splitPageByQuestionNumbers(p));
  console.log(`✓ ${pages.length} 页 → ${segs.length} 题（坐标切分）`);

  const questions = [];
  for (const seg of segs) {
    const page = byPage.get(seg.page);
    const lines = textInRange(page, seg.yStart, seg.yEnd);
    let { prompt, options } = linesToQuestion(lines);
    // 选项不足 4 个：可能跨页，把下一页开头（到第一个题号前）补进来
    if (options.length < 4) {
      const nx = byPage.get(seg.page + 1);
      if (nx) {
        const nxLines = pageLines(nx.items);
        let extra = '';
        for (const l of nxLines) {
          if (/^\s*\d{1,3}\s*[.、．]/.test(l.text)) break;
          extra += l.text + '\n';
        }
        if (extra.trim()) {
          const merged = textToQuestion([...lines, extra].join('\n'));
          prompt = merged.prompt || prompt;
          options = merged.options;
        }
      }
    }
    if (!prompt || prompt.length < 5) continue;
    let image = '';
    try { image = await cropQuestion(seg); } catch { image = ''; }
    questions.push({ n: seg.n, page: seg.page, prompt, options, image, answer: '', analysis: '' });
    if (questions.length % 20 === 0) console.log(`  已处理 ${questions.length} 题`);
  }
  const withOpts = questions.filter((q) => q.options.length >= 2).length;
  console.log(`✓ 生成 ${questions.length} 题（有选项 ${withOpts}，每题带裁图）耗时 ${((Date.now() - t0) / 1000).toFixed(0)}s`);
  const outJson = path.join(ROOT, '.build-env', 'pdf-ocr', 'bank.json');
  fs.writeFileSync(outJson, JSON.stringify(questions.map((q) => ({ n: q.n, page: q.page, prompt: q.prompt, options: q.options })), null, 1));
  console.log('  文本已存:', outJson);

  if (doImport) {
    const pdb = new DatabaseSync(path.join(ROOT, 'practice.db'));
    pdb.exec('PRAGMA busy_timeout = 30000');
    const bid = Number(pdb.prepare("INSERT INTO custom_batches (name, subject, created_at, updated_at) VALUES (?,?,datetime('now'),datetime('now'))").run(name + '·坐标切题', '刷题本').lastInsertRowid);
    const ins = pdb.prepare('INSERT INTO custom_questions (batch_id, prompt, material, options, answer, answer_index, analysis, images, material_id, category) VALUES (?,?,?,?,?,?,?,?,?,?)');
    for (const q of questions) {
      ins.run(bid, q.prompt.slice(0, 2000), '', JSON.stringify(q.options), '', -1, '', JSON.stringify([{ role: 'stem', dataUrl: q.image }]), '', '');
    }
    console.log(`✓ 已导入刷题本「${name}·坐标切题」（批次 ${bid}，${questions.length} 题，含原题裁图）`);
    // 自动导出手机版 JSON 到 docs/（可直接在 App「导入题目」里使用）
    const docsDir = path.join(ROOT, 'docs');
    fs.mkdirSync(docsDir, { recursive: true });
    const safeName = String(name).replace(/[\\/:*?"<>|]/g, '_');
    const outFile = path.join(docsDir, `${safeName}-坐标切题-${questions.length}题.json`);
    const payload = {
      app: 'kaogong-import',
      version: 1,
      name: `${name}·坐标切题`,
      subject: '刷题本',
      count: questions.length,
      questions: questions.map((q) => ({
        prompt: q.prompt,
        material: '',
        options: q.options,
        answer: '',
        analysis: '',
        images: q.image ? [{ role: 'stem', dataUrl: q.image }] : [],
      })),
    };
    fs.writeFileSync(outFile, JSON.stringify(payload));
    console.log(`✓ 手机版 JSON：${outFile}（${(fs.statSync(outFile).size / 1024 / 1024).toFixed(1)} MB）`);
  }
}
