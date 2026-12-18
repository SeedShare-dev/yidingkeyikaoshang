// tools/build-formula-table.mjs — 把题库里的 LaTeX 公式图批量 OCR 成文本，写入 practice.db.formula_text
// 依赖：本机 Umi-OCR 已启动并开启 HTTP 服务（默认 127.0.0.1:1224）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DB = path.join(ROOT, 'practice.db');
const CACHE = path.join(ROOT, '.build-env', 'formulas');
const UMI = 'http://127.0.0.1:1224/api/ocr';
const CONCURRENCY = Number(process.argv.find((a) => a.startsWith('--concurrency='))?.split('=')[1] || 6);
const LIMIT = Number(process.argv.find((a) => a.startsWith('--limit='))?.split('=')[1] || 0);

fs.mkdirSync(CACHE, { recursive: true });
const db = new DatabaseSync(DB);
db.exec('CREATE TABLE IF NOT EXISTS formula_text (url TEXT PRIMARY KEY, text TEXT, score REAL, updated_at TEXT)');

// 收集唯一 URL
const rows = db.prepare("SELECT content FROM q_materials WHERE content LIKE '%flag=\"tex\"%'").all();
const uniq = new Set();
for (const r of rows) for (const t of String(r.content || '').match(/<img[^>]*flag="tex"[^>]*>/g) || []) {
  const u = (t.match(/src="([^"]+)"/) || [])[1];
  if (u) uniq.add(u);
}
let urls = [...uniq];
// 断点续跑：跳过已识别出非空文本的 URL
const doneSet = new Set(db.prepare("SELECT url FROM formula_text WHERE text != ''").all().map((r) => r.url));
const before = urls.length;
urls = urls.filter((u) => !doneSet.has(u));
if (before !== urls.length) console.log(`• 跳过已完成 ${before - urls.length} 个`);
if (LIMIT) urls = urls.slice(0, LIMIT);
console.log(`• 唯一公式图 ${urls.length} 个，并发 ${CONCURRENCY}`);

const keyOf = (u) => {
  const m = String(u).match(/latex=([^&]+)/);
  return (m ? m[1] : Buffer.from(u).toString('base64url').slice(0, 32)).replace(/[^A-Za-z0-9_-]/g, '');
};
const fix = (s) => String(s || '')
  .replace(/[．]/g, '.').replace(/[，]/g, ',').replace(/[－—]/g, '-')
  .replace(/[‰]/g, '%').replace(/[％]/g, '%')
  .replace(/\s+/g, '')
  .replace(/^[.:;!|]+/, '')
  .trim();

async function download(u, file) {
  if (fs.existsSync(file) && fs.statSync(file).size > 100) return true;
  const r = await fetch(u, { headers: { 'User-Agent': 'Mozilla/5.0' } });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const buf = Buffer.from(await r.arrayBuffer());
  fs.writeFileSync(file, buf);
  return true;
}

async function ocrFile(file) {
  const b64 = fs.readFileSync(file).toString('base64');
  const r = await fetch(UMI, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ base64: b64 }) });
  if (!r.ok) throw new Error('UMI HTTP ' + r.status);
  const j = await r.json();
  if (!j || j.code !== 100 || !Array.isArray(j.data)) return { text: '', score: 0 };
  const text = fix(j.data.map((d) => d.text).join(''));
  const score = j.data.reduce((s, d) => Math.max(s, Number(d.score) || 0), 0);
  return { text, score };
}

const up = db.prepare('INSERT OR REPLACE INTO formula_text (url, text, score, updated_at) VALUES (?,?,?,datetime(\'now\'))');
let done = 0, ok = 0, empty = 0, fail = 0;
const t0 = Date.now();

async function worker(queue) {
  for (;;) {
    const u = queue.shift();
    if (!u) return;
    const file = path.join(CACHE, keyOf(u) + '.png');
    try {
      await download(u, file);
      const { text, score } = await ocrFile(file);
      up.run(u, text, score);
      if (text) ok++; else empty++;
    } catch (e) {
      fail++;
      up.run(u, '', 0);
    }
    done++;
    if (done % 100 === 0) {
      const sec = ((Date.now() - t0) / 1000).toFixed(0);
      console.log(`  ${done}/${urls.length}  成功 ${ok} 空 ${empty} 失败 ${fail}  ${sec}s`);
    }
  }
}

const queue = [...urls];
await Promise.all(Array.from({ length: CONCURRENCY }, () => worker(queue)));
const total = db.prepare('SELECT COUNT(*) n FROM formula_text WHERE text != \'\'').get().n;
console.log(`✓ 完成：识别成功 ${ok}，空 ${empty}，失败 ${fail}，耗时 ${((Date.now() - t0) / 1000).toFixed(0)}s`);
console.log(`  表内可用公式文本：${total} 条`);
const sample = db.prepare('SELECT text FROM formula_text WHERE text != \'\' ORDER BY RANDOM() LIMIT 12').all().map((r) => r.text);
console.log('  随机样例:', sample.join(' | '));