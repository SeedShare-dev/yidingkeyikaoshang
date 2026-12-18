/**
 * tools/import-gongkao-tiku.mjs — 导入 GitHub 公开题库（linfukai186-arch/gongkao-tiku）
 *
 * 特点：
 *   · 只导 2015 年及以后（按试卷名开头的年份过滤）
 *   · 按题干归一化去重（和现有题库比对，避免重复）
 *   · 新增学科：事业编·公基（原库没有）
 *   · 写入 tiku.db（papers/questions）+ practice.db（question_categories）
 *
 * 用法：
 *   node tools/import-gongkao-tiku.mjs --dry-run
 *   node tools/import-gongkao-tiku.mjs --apply
 *   node tools/import-gongkao-tiku.mjs --apply --only=gongji,zongying
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const ROOT = process.cwd();
const SRC = path.join(ROOT, '.build-env', 'gk', 'gongkao-tiku-main', 'data');
const APPLY = process.argv.includes('--apply');
const ONLY = (process.argv.find((a) => a.startsWith('--only='))?.split('=')[1] || '').split(',').filter(Boolean);
const MIN_YEAR = 2015;

const SUBJECTS = [
  { dir: 'shiyebian-gongji', subject: 'gongji', subjectName: '事业编·公基', category: '事业单位', key: 'gongji' },
  { dir: 'shiyebian-zongying', subject: 'zongying', subjectName: '事业编·综应', category: '事业单位', key: 'zongying' },
  { dir: 'guokao-xingce', subject: 'xingce', subjectName: '公务员·行测', category: '国考', key: 'guokao' },
  { dir: 'shengkao-xingce', subject: 'xingce', subjectName: '公务员·行测', category: '省考', key: 'shengkao' },
];

const PUNCT = /[\s\u3000，。；：、"'\u201c\u201d\u2018\u2019（）()【】\[\],.;:!?？!]/g;
const norm = (s) => String(s || '').replace(PUNCT, '').slice(0, 160);
const esc = (s) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const clean = (s) => String(s || '').replace(/\s*-\s*\d{1,3}\s*-\s*/g, ' ').replace(/第\s*\d+\s*页/g, ' ').replace(/\s{2,}/g, ' ').trim();
const toHtml = (text) => String(text || '').trim().split(/\n+/).filter(Boolean).map((p) => `<p>${esc(p)}</p>`).join('');

const tiku = new DatabaseSync(path.join(ROOT, 'tiku.db'));
const practice = new DatabaseSync(path.join(ROOT, 'practice.db'));

const seen = new Set();
for (const r of tiku.prepare('SELECT content FROM questions').iterate()) seen.add(norm(r.content));
// 公基单独一套去重集合（学科内），允许它与行测常识重复
const seenGongji = new Set();
for (const r of tiku.prepare(`SELECT q.content FROM questions q JOIN papers p ON p.id = q.paperId WHERE p.subjectName = '事业编·公基'`).iterate()) seenGongji.add(norm(r.content));
console.log('现有题量:', seen.size);

let paperId = (tiku.prepare('SELECT MAX(id) m FROM papers').get().m || 0) + 1;
let questionId = (tiku.prepare('SELECT MAX(questionId) m FROM questions').get().m || 0) + 1;

const stat = { papers: 0, questions: 0, dup: 0, old: 0, bySubject: {} };
const insPaper = tiku.prepare('INSERT INTO papers (id, subject, subjectName, category, name, questionCount, difficulty, chapters) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
const insQ = tiku.prepare('INSERT INTO questions (questionId, paperId, chapter, type, content, contentHtml, options, answer, answerIndex, difficulty, analysis) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
const insCat = practice.prepare(`INSERT INTO question_categories (question_id, subject, category, sub, updated_at) VALUES (?, ?, ?, ?, datetime('now'))`);

function scanFile(dir, file, s) {
  let obj;
  try {
    obj = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
  } catch {
    return;
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return;
  for (const [paperName, qs] of Object.entries(obj)) {
    if (!Array.isArray(qs) || !qs.length) continue;
    const ym = String(paperName).match(/^(20\d{2})/);
    const year = ym ? Number(ym[1]) : 0;
    if (!year || year < MIN_YEAR) {
      stat.old += qs.length;
      continue;
    }
    const rows = [];
    for (const q of qs) {
      const content = clean(q.q);
      if (content.length < 8) continue;
      const h = norm(content);
      const bag = s.subjectName === '事业编·公基' ? seenGongji : seen;
      if (bag.has(h)) {
        stat.dup++;
        continue;
      }
      const opts = Array.isArray(q.o) ? q.o.map((x) => String(x)) : [];
      if (opts.length < 2) continue;
      const letter = String(q.a ?? '').trim().toUpperCase();
      const idx = /^[A-H]$/.test(letter) ? letter.charCodeAt(0) - 65 : Number(q.a);
      if (!Number.isInteger(idx) || idx < 0 || idx >= opts.length) continue;
      bag.add(h);
      rows.push({ content, opts, idx, analysis: String(q.e || ''), t: String(q.t || '').trim(), s2: String(q.s || '').trim() });
    }
    if (!rows.length) continue;
    const pid = paperId++;
    stat.papers++;
    if (APPLY) insPaper.run(pid, s.subject, s.subjectName, s.category, String(paperName), rows.length, 3, '');
    for (const r of rows) {
      const qid = questionId++;
      if (APPLY) {
        insQ.run(qid, pid, r.t || '未分类', 1, r.content, toHtml(r.content), JSON.stringify(r.opts), String(r.idx), r.idx, 3, r.analysis);
        insCat.run(qid, s.subjectName, r.t || '未分类', r.s2 || '');
      }
      stat.questions++;
      stat.bySubject[s.subjectName] = (stat.bySubject[s.subjectName] || 0) + 1;
    }
  }
}

function run() {
  for (const s of SUBJECTS) {
    if (ONLY.length && !ONLY.includes(s.key)) continue;
    const dir = path.join(SRC, s.dir);
    if (!fs.existsSync(dir)) {
      console.log('跳过（无目录）:', s.dir);
      continue;
    }
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json') && f !== 'index.json').sort();
    for (const f of files) scanFile(dir, f, s);
    console.log(`  ${s.subjectName} (${s.dir}) 处理完`);
  }
}

if (APPLY) {
  tiku.exec('BEGIN');
  practice.exec('BEGIN');
  try {
    run();
    tiku.exec('COMMIT');
    practice.exec('COMMIT');
  } catch (e) {
    tiku.exec('ROLLBACK');
    practice.exec('ROLLBACK');
    console.error('导入失败，已回滚:', e.message);
    process.exit(1);
  }
} else {
  run();
}

console.log(`\n${APPLY ? '已导入' : '预演（未写入）'}：`);
console.log('  新增试卷:', stat.papers);
console.log('  新增题目:', stat.questions, JSON.stringify(stat.bySubject));
console.log('  跳过重复:', stat.dup, '| 跳过 2015 年前:', stat.old);
