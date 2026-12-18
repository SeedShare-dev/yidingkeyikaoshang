// build-graphics-db.mjs — 真题图形图片离线包（WebP 压缩）
// 输入: app-assets/tiku_app.db（题干 contentHtml 里的 CDN 图片 URL）
//       public/tarzan-img/（本地图片镜像，8,778 张）
// 输出: app-assets/graphics.db  表 graphic_images(key, mime, blob)
//       key = 图片文件名（如 1625c636934664b.png），App 端按 <img src> 的 basename 查询
// 用法: node build-graphics-db.mjs [--quality=82] [--max-side=1200]
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { DatabaseSync } from 'node:sqlite';

const ROOT = process.cwd();
const SRC_DB = path.join(ROOT, 'app-assets/tiku_app.db');
const IMG_DIR = path.join(ROOT, 'public/tarzan-img');
const OUT = path.join(ROOT, 'app-assets/graphics.db');
const quality = Number((process.argv.find((a) => a.startsWith('--quality=')) || '').split('=')[1] || 82);
const maxSide = Number((process.argv.find((a) => a.startsWith('--max-side=')) || '').split('=')[1] || 1200);

if (!fs.existsSync(SRC_DB)) { console.error('缺少 ' + SRC_DB); process.exit(1); }

console.log('① 收集题目引用的图片 URL …');
const db = new DatabaseSync(SRC_DB, { readOnly: true });
const rows = db.prepare("SELECT contentHtml FROM questions WHERE contentHtml LIKE '%<img%'").all();
const names = new Set();
let formulaN = 0;
for (const r of rows) {
  for (const m of (r.contentHtml || '').matchAll(/src="([^"]+)"/g)) {
    const u = m[1];
    if (/formulas\?latex=/.test(u)) { formulaN++; continue; }
    const base = u.split('?')[0].split('/').pop();
    if (base && /\.(png|jpe?g|gif|webp|bmp)$/i.test(base)) names.add(base);
  }
}
db.close();
console.log(`   含图题目 ${rows.length} 道 / 唯一图片 ${names.size} 张（公式图 ${formulaN} 次引用另已内置）`);

console.log('② 转 WebP 并写入 graphics.db …');
if (fs.existsSync(OUT)) fs.unlinkSync(OUT);
const out = new DatabaseSync(OUT);
out.exec('PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF;');
out.exec('CREATE TABLE graphic_images (key TEXT PRIMARY KEY, mime TEXT, blob BLOB, w INTEGER, h INTEGER);');
const ins = out.prepare('INSERT OR REPLACE INTO graphic_images (key, mime, blob, w, h) VALUES (?, ?, ?, ?, ?)');

let done = 0, missing = 0, srcBytes = 0, outBytes = 0;
const missingList = [];
const t0 = Date.now();
out.exec('BEGIN');
for (const name of names) {
  const p = path.join(IMG_DIR, name);
  if (!fs.existsSync(p)) { missing++; missingList.push(name); continue; }
  try {
    const buf = fs.readFileSync(p);
    srcBytes += buf.length;
    const img = sharp(buf).rotate();
    const meta = await img.metadata();
    // 超长边才缩放（图推多为 700px 以内，原样保留以保证线条锐利）
    const needResize = Math.max(meta.width || 0, meta.height || 0) > maxSide;
    const pipeline = needResize
      ? sharp(buf).rotate().resize({ width: maxSide, height: maxSide, fit: 'inside', withoutEnlargement: true })
      : sharp(buf).rotate();
    const webp = await pipeline.webp({ quality, effort: 4 }).toBuffer();
    const nm = await sharp(webp).metadata();
    ins.run(name, 'image/webp', webp, nm.width || null, nm.height || null);
    outBytes += webp.length;
    done++;
  } catch (e) {
    missing++;
    missingList.push(name + '（转码失败: ' + e.message.slice(0, 40) + '）');
  }
  if (done % 300 === 0 && done) {
    process.stdout.write(`\r   进度 ${done}/${names.size}  已输出 ${(outBytes / 1048576).toFixed(1)} MB`);
  }
}
out.exec('COMMIT');
out.exec('VACUUM;');
out.close();

fs.writeFileSync(path.join(ROOT, 'app-assets/graphics-report.json'), JSON.stringify({
  builtAt: new Date().toISOString(), quality, maxSide,
  uniqueImages: names.size, converted: done, missing: missingList.length,
  srcMb: +(srcBytes / 1048576).toFixed(1), outMb: +(outBytes / 1048576).toFixed(1),
  ratio: srcBytes ? +(outBytes / srcBytes).toFixed(3) : null,
  dbMb: +(fs.statSync(OUT).size / 1048576).toFixed(1),
  missingSample: missingList.slice(0, 30),
}, null, 2));

console.log(`\n\n════════ 图形库打包完成 ════════`);
console.log(`  唯一图片 ${names.size} 张 · 成功 ${done} · 缺失/失败 ${missing}`);
console.log(`  原始 ${(srcBytes / 1048576).toFixed(1)} MB → WebP ${(outBytes / 1048576).toFixed(1)} MB（${srcBytes ? ((outBytes / srcBytes) * 100).toFixed(0) : 0}%）`);
console.log(`  graphics.db ${(fs.statSync(OUT).size / 1048576).toFixed(1)} MB · 用时 ${((Date.now() - t0) / 1000).toFixed(0)}s`);