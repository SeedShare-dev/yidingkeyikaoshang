// local-handler.mjs — App 本地模式（无服务器）的 API 路由
// 把 app.js 里 api('/api/...', opts) 的调用全部路由到本地能力：
//   query（题库查询） / records（做题记录·IndexedDB） / ai（AI 直调） / stats（聚合统计）
// 返回结构与 server.mjs 完全对齐，app.js 零改动。

import { checkAnswer } from './lib/local-queries.js';
import { customQuestionHtml, parseImages } from './lib/custom-parser.js';
import { humanizeMaterialRefs, buildMaterialIndex, inlineFormulaImages } from './lib/text-fix.mjs';

/**
 * 自定义题材料分组组装（与 server.mjs groupCustomPracticeRows 同构，双端同步维护）：
 * 同一 material_id 的题归为一组（组内按 id 升序、整组连续），组内共用第一份材料，标记 groupId/groupIndex/groupTotal。
 */
function groupCustomPracticeRows(rows, mapper) {
  const byId = new Map(rows.map((r) => [String(r.id), r]));
  const groups = new Map();
  const order = [];
  for (const r of rows) {
    const gid = String(r.material_id || '').trim();
    if (!gid) { order.push('q:' + r.id); continue; }
    if (!groups.has(gid)) { groups.set(gid, []); order.push('g:' + gid); }
    groups.get(gid).push(r);
  }
  const out = [];
  for (const key of order) {
    if (key.startsWith('q:')) {
      const r = byId.get(key.slice(2));
      if (r) out.push(mapper(r));
      continue;
    }
    const gid = key.slice(2);
    const members = groups.get(gid);
    const holder = members.find((m) => String(m.material || '').trim()) || members[0];
    const holderMatImgs = parseImages(holder.images).filter((im) => im.role === 'material');
    const holderHtml = customQuestionHtml({ ...holder, images: holderMatImgs }).materialHtml;
    members.forEach((m, i) => {
      const q = mapper(m);
      q.material = String(holder.material || '').trim();
      q.materialHtml = holderHtml;
      q.groupId = gid;
      q.groupIndex = i;
      q.groupTotal = members.length;
      out.push(q);
    });
  }
  return out;
}

export function createLocalHandler({ query, records, store, ai, request, tiku }) {
  /** 聚合统计（与 server /api/records/stats 同构：total/correct/wrong/rate/byChapter/last7/daily） */
  async function statsWithParams({ subject, days, from, to } = {}) {
    let rows = await store.getAll('records');
    if (subject) rows = rows.filter((r) => r.subject === subject);
    if (days) {
      const cutoff = Date.now() - Number(days) * 86400000;
      rows = rows.filter((r) => r.created_at >= cutoff);
    }
    if (from || to) {
      const f = from ? new Date(from).getTime() : 0;
      const t = to ? new Date(to).getTime() + 86400000 : Infinity;
      rows = rows.filter((r) => r.created_at >= f && r.created_at < t);
    }
    const total = rows.length;
    const correct = rows.filter((r) => r.is_correct === 1).length;
    const graded = rows.filter((r) => r.is_correct === 1 || r.is_correct === 0).length;
    // 错题 = 严格答错（is_correct=0），与 server /api/records/stats 同构；主观题（NULL）不计入错题
    const wrong = rows.filter((r) => r.is_correct === 0 || r.is_correct === false).length;

    // byChapter：按章节聚合（与 server 同构：{chapter, c, ok}）
    const byChapterMap = new Map();
    for (const r of rows) {
      const key = r.chapter || '未分类';
      const e = byChapterMap.get(key) || { chapter: key, c: 0, ok: 0 };
      e.c += 1;
      if (r.is_correct) e.ok += 1;
      byChapterMap.set(key, e);
    }
    const byChapter = [...byChapterMap.values()];

    // last7：最近 7 天做题数（与 server 同构：{d:'MM-DD', c:n}，含今天）
    const fmt = (ts) => {
      const d = new Date(ts);
      return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    };
    const last7 = [];
    for (let i = 6; i >= 0; i--) {
      const key = fmt(Date.now() - i * 86400000);
      const c = rows.filter((r) => fmt(r.created_at) === key).length;
      last7.push({ d: key, c });
    }

    // daily：按天聚合（按做题日期倒序）
    const dailyMap = new Map();
    for (const r of rows) {
      const key = fmt(r.created_at);
      const e = dailyMap.get(key) || { d: key, c: 0, ok: 0 };
      e.c += 1;
      if (r.is_correct) e.ok += 1;
      dailyMap.set(key, e);
    }
    const daily = [...dailyMap.values()].sort((a, b) => (a.d < b.d ? 1 : -1));

    return { total, correct, wrong, rate: graded ? Math.round((correct / graded) * 100) : 0, byChapter, last7, daily };
  }

  /**
   * 本地 API 入口：与 app.js 的 api(path, opts) 同签名。
   */
  return async function localApi(path, opts = {}) {
    const method = (opts.method || 'GET').toUpperCase();
    const seg = String(path).split('?')[0].split('/').filter(Boolean); // ['api','subjects']
    const qs = String(path).includes('?') ? new URLSearchParams(String(path).split('?')[1]) : new URLSearchParams();
    let body = null;
    if (opts.body) {
      try {
        body = JSON.parse(opts.body);
      } catch {
        body = opts.body;
      }
    }
    if (seg[0] !== 'api') throw new Error(`本地模式不支持的路径：${path}`);

    const rest = seg.slice(1).join('/'); // 'subjects' | 'ai/agents/3/test'
    const route = `${method} /${rest}`;

    // ---------- 题库查询 ----------
    // ---------- 公式图 → 文本（打包在 assets 里的 OCR 表） ----------
    let __formulaMap = null;
    const formulaLookupLocal = (url) => {
      if (!__formulaMap) {
        __formulaMap = {};
        try {
          const raw = globalThis.__FORMULA_TEXT__ || (typeof window !== 'undefined' ? window.__FORMULA_TEXT__ : null);
          if (raw && typeof raw === 'object') __formulaMap = raw;
        } catch { __formulaMap = {}; }
      }
      const m = String(url || '').match(/latex=([^&]+)/);
      const key = m ? m[1] : String(url || '');
      return __formulaMap[key] || '';
    };
    const fixLocalText = (text, map) => {
      let out = String(text || '');
      if (!out) return out;
      if (out.includes('[materialid]')) out = humanizeMaterialRefs(out, map || new Map());
      if (out.includes('flag="tex"')) out = inlineFormulaImages(out, formulaLookupLocal);
      return out;
    };

    /** App 本地模式：某题的「给定资料」编号表（tiku_app.db 里算，与服务端同构） */
    const materialIndexLocal = (questionId) => {
      try {
        if (!tiku || !questionId) return new Map();
        const row = tiku.get('SELECT paperId FROM questions WHERE questionId = ?', [String(questionId)]);
        if (!row) return new Map();
        const sibs = tiku.all('SELECT content FROM questions WHERE paperId = ?', [row.paperId]) || [];
        const seen = new Set();
        for (const s of sibs) for (const m of String(s.content || '').matchAll(/\[materialid\]\s*(\d+)/g)) seen.add(Number(m[1]));
        const sorted = [...seen].sort((a, b) => a - b);
        if (!sorted.length) return new Map();
        if (sorted[sorted.length - 1] - sorted[0] > 50) {
          const order = [];
          for (const s2 of sibs) for (const m of String(s2.content || '').matchAll(/\[materialid\]\s*(\d+)/g)) { const idn = Number(m[1]); if (!order.includes(idn)) order.push(idn); }
          if (order.length) return buildMaterialIndex(order.map((idn, i) => ({ id: String(idn), idx: i })));
        }
        const minId = sorted[0];
        return buildMaterialIndex(sorted.map((id) => ({ id: String(id), idx: id - minId })));
      } catch { return new Map(); }
    };

    /** 批量清洗练习题（题干/材料里的公式图与材料引用） */
    const fixLocalPractice = (list) => {
      if (!Array.isArray(list)) return list;
      return list.map((q) => {
        if (!q) return q;
        const map = String(q.material || q.content || '').includes('[materialid]') ? materialIndexLocal(q.questionId ?? q.id) : null;
        const out = { ...q };
        if (out.content) out.content = fixLocalText(out.content, map);
        if (out.contentHtml) out.contentHtml = fixLocalText(out.contentHtml, map);
        if (out.material) out.material = fixLocalText(out.material, map);
        if (out.materialHtml) out.materialHtml = fixLocalText(out.materialHtml, map);
        return out;
      });
    };
    if (route === 'GET /subjects') return query.subjects();
    if (route === 'GET /categories') return query.categories(qs.get('subject') || '');
    if (route === 'GET /chapters') return query.chapters(qs.get('subject') || '', qs.get('mock') || '');
    if (route === 'GET /papers') return query.papers(qs.get('subject') || '', qs.get('category') || '', Number(qs.get('limit') || 50));
    const paperM = route.match(/^GET \/papers\/(\d+)$/);
    if (paperM) return query.paperById(Number(paperM[1]));
    if (route === 'GET /practice') {
      return fixLocalPractice(await query.practice(qs.get('subject') || '', {
        chapter: qs.get('chapter') || undefined,
        chapters: qs.get('chapters') ? qs.get('chapters').split(',') : undefined,
        group: qs.get('group') || undefined,
        sub: qs.get('sub') || undefined,
        mock: qs.get('mock') || '',
        n: Number(qs.get('n') || 10),
        year: qs.get('year') || undefined, // 自定义刷题：'all'|'3'|'5'|'10'；缺省近十年
        difficulty: qs.get('difficulty') || undefined, // 自定义刷题：'easy'|'balanced'|'hard'|'random'
        custom: qs.get('custom') === '1', // 自定义刷题：题量由面板控制
      }));
    }
    if (route === 'GET /question') {
      // 自定义题：custom- 前缀 → 从 IndexedDB 取（错题/收藏重做入口）
      const raw = String(qs.get('id') || '');
      if (raw.startsWith('custom-')) {
        const cid = Number(raw.replace(/^custom-/, ''));
        const all = await store.getAll('custom_questions');
        const cr = all.find((x) => Number(x.id) === cid);
        if (!cr) throw new Error('题目不存在');
        const batches = await store.getAll('custom_batches');
        const b = batches.find((x) => Number(x.id) === Number(cr.batch_id)) || {};
        const { contentHtml, materialHtml } = customQuestionHtml({ ...cr, images: parseImages(cr.images) });
        return { questionId: raw, id: raw, type: 'custom', content: cr.prompt, contentHtml, material: cr.material || '', materialHtml, options: cr.options || [], answer: cr.answer || '', answerIndex: cr.answer_index ?? -1, analysis: cr.analysis || '', subject: String(b.subject || '').trim() || '自定义', chapter: b.name || '' };
      }
      if (raw.startsWith('aid-')) {
        try {
          const mm = raw.match(/^aid-(\d+)-(\d+)$/);
          let items = []; try { items = JSON.parse(localStorage.getItem('ai_daily_v1') || '[]') || []; } catch { items = []; }
          const it = mm ? items.find((x) => Number(x.id) === Number(mm[1])) : null;
          const z = it ? (it.quiz || [])[Number(mm[2])] : null;
          if (z) return { questionId: raw, id: raw, type: 1, content: z.question, contentHtml: '', material: '', options: z.options || [], answer: 'ABCDEFGH'[Number(z.answerIndex) || 0] || '', answerIndex: Number(z.answerIndex) || 0, analysis: z.analysis || '', subject: '公务员·行测', chapter: 'AI ' + (it.kind === 'shizheng' ? '时政' : '常识') };
        } catch { /* ignore */ }
        throw new Error('题目不存在');
      }
      if (raw.startsWith('aipt-')) {
        let list = []; try { list = JSON.parse(localStorage.getItem('ai_point_batches_v1') || '[]') || []; } catch { list = []; }
        let hit = null;
        for (const b of list) for (const qq of (b.questions || [])) if (qq.qid === raw) hit = { b, q: qq };
        if (!hit) throw new Error('题目不存在');
        const q = hit.q; const mat = q.material || '';
        const matHtml = mat.split(/\n{2,}/).map((t) => '<p>' + String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/\n/g, '<br>') + '</p>').join('');
        return { questionId: raw, id: raw, type: 1, content: q.prompt, contentHtml: '', material: mat, materialHtml: matHtml, options: q.options || [], answer: 'ABCDEFGH'[q.answerIndex] || '', answerIndex: q.answerIndex, analysis: q.analysis || '', subject: '公务员·行测', chapter: 'AI 考点新题 · ' + (hit.b.point || '') };
      }
      return query.questionById(qs.get('id'));
    }
    if (route === 'GET /materials') return query.paperMaterials(qs.get('paperId'));

    // ---------- 智能组卷 ----------
    if (route === 'POST /paper/generate') return query.generatePaper(body || {});

    // ---------- 判分 ----------
    if (route === 'POST /check') {
      // 自定义题（custom- 前缀）从 IndexedDB 查，粉笔题从题库查
      let q = null;
      if (String(body.questionId || '').startsWith('custom-')) {
        const cid = Number(String(body.questionId).replace(/^custom-/, ''));
        const all = await store.getAll('custom_questions');
        const r = all.find((x) => Number(x.id) === cid);
        if (r) q = { content: r.prompt, material: r.material || '', options: r.options || [], answer: r.answer || '', answerIndex: r.answer_index ?? -1, analysis: r.analysis || '', type: 'custom' };
      } else {
        q = query.questionById(body.questionId);
      }
      if (!q) throw new Error('未找到该题');
      return checkAnswer(q, body.selected);
    }

    // ---------- 自定义批次：补答案 / 设分类 ----------
    if (route === 'POST /custom/batch/fill-answers') {
      const bid = Number(body.id || 0);
      if (!bid) return { ok: false, notice: '缺少 id' };
      const rows = (await store.getAll('custom_questions')).filter((q) => Number(q.batch_id) === bid).sort((a, b) => Number(a.id) - Number(b.id));
      if (!rows.length) return { ok: false, notice: '该批次没有题目' };
      const LETTERS = 'ABCDEFGH';
      const map = new Map();
      const raw = body.answers;
      if (Array.isArray(raw)) {
        raw.forEach((a, i) => { const t = String(a || '').toUpperCase().replace(/[^A-Z]/g, ''); if (t) map.set(i + 1, t[0]); });
      } else {
        const text = String(raw || '');
        for (const m of text.matchAll(/(\d{1,4})\s*[-~至]\s*(\d{1,4})\s*[:：]?\s*([A-Ha-h]+)/g)) {
          const from = Number(m[1]);
          const str = m[3].toUpperCase().replace(/[^A-H]/g, '');
          for (let k = 0; k < str.length; k++) map.set(from + k, str[k]);
        }
        for (const m of text.matchAll(/(\d{1,4})\s*[.、:：]?\s*([A-Ha-h])(?![A-Za-z])/g)) {
          const n2 = Number(m[1]);
          if (!map.has(n2)) map.set(n2, m[2].toUpperCase());
        }
      }
      if (!map.size) return { ok: false, notice: '没解析出答案（支持 1-5 ABCCD / 1.A 2.B / 1 A）' };
      let filled = 0;
      let skipped = 0;
      for (let i = 0; i < rows.length; i++) {
        const a = map.get(i + 1);
        if (!a) { skipped++; continue; }
        let opts = [];
        try { opts = JSON.parse(rows[i].options || '[]'); if (!Array.isArray(opts)) opts = []; } catch { opts = []; }
        if (!opts.length) { skipped++; continue; }
        const idx = LETTERS.indexOf(a);
        if (idx < 0 || idx >= opts.length) { skipped++; continue; }
        rows[i].answer = a;
        rows[i].answer_index = idx;
        await store.put('custom_questions', rows[i]);
        filled++;
      }
      return { ok: true, filled, skipped, total: rows.length };
    }
    if (route === 'POST /custom/batch/set-category') {
      const bid = Number(body.id || 0);
      const category = String(body.category || '').trim().slice(0, 20);
      if (!bid || !category) return { ok: false, notice: '缺少 id 或 category' };
      const rows = (await store.getAll('custom_questions')).filter((q) => Number(q.batch_id) === bid && !String(q.category || '').trim());
      for (const q of rows) { q.category = category; await store.put('custom_questions', q); }
      return { ok: true, updated: rows.length, category };
    }
    // ---------- 数据备份 ----------
    if (route === 'GET /backup/export') {
      const light = qs.get('light') === '1';
      const safe = async (k) => { try { return await store.getAll(k); } catch { return []; } };
      const [recs, favs, nts, sls, cbs, cqs, dbs, dst] = await Promise.all([
        safe('records'), safe('favorites'), safe('notes'), safe('shenlun_answers'),
        light ? Promise.resolve([]) : safe('custom_batches'), light ? Promise.resolve([]) : safe('custom_questions'), safe('doubts'), light ? Promise.resolve([]) : safe('question_distill'),
      ]);
      return {
        app: 'kaogong-quiz', version: 2, exportedAt: new Date().toISOString(), light: light || undefined,
        counts: { records: recs.length, favorites: favs.length, notes: nts.length, shenlun: sls.length, customBatches: cbs.length, customQuestions: cqs.length, doubts: dbs.length, distills: dst.length },
        records: recs, favorites: favs, notes: nts, shenlun: sls,
        customBatches: cbs, customQuestions: cqs, doubts: dbs, distills: dst,
      };
    }
    if (route === 'POST /backup/import') {
      const data = body || {};
      if (data.app !== 'kaogong-quiz') return { ok: false, notice: '不是本 App 的备份文件' };
      const res = { ok: true, records: 0, favorites: 0, notes: 0, shenlun: 0, customBatches: 0, customQuestions: 0, doubts: 0, distills: 0, repaired: 0, skipped: 0 };
      const merge = async (kind, list, keyOf) => {
        if (!Array.isArray(list)) return;
        const exist = new Set((await store.getAll(kind)).map((x) => keyOf(x)));
        for (const item of list) {
          const k = keyOf(item);
          if (exist.has(k)) { res.skipped++; continue; }
          await store.put(kind, item);
          exist.add(k);
          res[kind === 'shenlun_answers' ? 'shenlun' : kind]++;
        }
      };
      await merge('records', data.records, (r) => `${r.question_id}|${String(r.created_at || '').slice(0, 19)}`);
      await merge('favorites', data.favorites, (f) => String(f.question_id));
      await merge('notes', data.notes, (n) => String(n.question_id));
      await merge('shenlun_answers', data.shenlun, (s) => String(s.question_id));
      // ---- 自定义题库：批次名判重 + 新 id 重映射 ----
      const existBatches = await store.getAll('custom_batches');
      const nameToId = new Map(existBatches.map((b) => [String(b.name || ''), Number(b.id)]));
      const idMap = new Map();
      for (const b of data.customBatches || []) {
        const nm = String(b.name || '导入批次');
        if (nameToId.has(nm)) { idMap.set(Number(b.id), nameToId.get(nm)); continue; }
        const nid = await store.nextId('custom_batches');
        await store.put('custom_batches', { id: nid, name: nm, subject: String(b.subject || '自定义'), created_at: b.created_at || new Date().toISOString().slice(0, 19).replace('T', ' '), updated_at: b.updated_at || b.created_at || new Date().toISOString().slice(0, 19).replace('T', ' ') });
        idMap.set(Number(b.id), nid); nameToId.set(nm, nid); res.customBatches++;
      }
      const allCq = await store.getAll('custom_questions');
      let nextQid = allCq.reduce((m, q) => Math.max(m, Number(q.id) || 0), 0) + 1;
      // 旧版跨端备份导入会把数组 String() 成 "[object Object]" / 逗号串 → 统一还原成数组，坏行用备份数据修回来
      const arrOf = (v) => { if (Array.isArray(v)) return v; if (typeof v === 'string') { try { const a = JSON.parse(v); if (Array.isArray(a)) return a; } catch { /* ignore */ } } return []; };
      const qKey = (batchId, prompt) => String(batchId) + '|' + String(prompt || '').slice(0, 80);
      const byKey = new Map(allCq.map((q) => [qKey(q.batch_id, q.prompt), q]));
      for (const q of data.customQuestions || []) {
        const nb = idMap.get(Number(q.batch_id));
        if (!nb) { res.skipped++; continue; }
        const key = qKey(nb, q.prompt);
        const fields = { prompt: String(q.prompt || ''), material: String(q.material || ''), options: arrOf(q.options), answer: String(q.answer || ''), answer_index: q.answer_index == null ? -1 : q.answer_index, analysis: String(q.analysis || ''), images: arrOf(q.images), material_id: String(q.material_id || ''), category: String(q.category || ''), sub: String(q.sub || '') };
        const old = byKey.get(key);
        if (old) {
          const broken = !Array.isArray(old.options) || !Array.isArray(old.images);
          if (broken && (fields.options.length || fields.images.length || fields.prompt.trim())) { await store.put('custom_questions', { ...old, ...fields }); res.repaired = (res.repaired || 0) + 1; }
          else res.skipped++;
          continue;
        }
        const row = { id: nextQid++, batch_id: nb, ...fields };
        byKey.set(key, row);
        await store.put('custom_questions', row);
        res.customQuestions++;
      }
      for (const d of data.doubts || []) {
        await store.put('doubts', { question_id: String(d.question_id), subject: String(d.subject || ''), chapter: String(d.chapter || ''), reason: String(d.reason || ''), created_at: d.created_at || new Date().toISOString().slice(0, 19).replace('T', ' ') });
        res.doubts++;
      }
      for (const x of data.distills || []) {
        await store.put('question_distill', { ...x, question_id: x.question_id });
        res.distills++;
      }
      return res;
    }
    // ---------- 申论参考答案（读 + 导入；生成请在网页版或联网时用） ----------
    if (route === 'POST /ai/figure-generate') return { ok: false, notice: '本地模式不支持图推生成（该功能已下线）' };
    if (route === 'GET /shenlun/answer' || route === 'POST /shenlun/answer') {
      const qid = Number(qs.get('questionId') || 0);
      const all = await store.getAll('shenlun_answers').catch(() => []);
      const row = all.find((r) => Number(r.question_id) === qid);
      if (!row) return { found: false };
      return {
        found: true, cached: true,
        scorePoints: JSON.parse(row.score_points || '[]'),
        structure: row.structure || '', keywords: JSON.parse(row.keywords || '[]'),
        pitfalls: JSON.parse(row.pitfalls || '[]'), logic: row.logic || '',
      };
    }
    if (route === 'POST /shenlun/answers/import') {
      const list = Array.isArray(body.answers) ? body.answers : [];
      if (!list.length) return { ok: false, notice: '没有要导入的答案' };
      let n2 = 0;
      for (const a of list) {
        const qid = Number(a.questionId || a.question_id || 0);
        if (!qid) continue;
        await store.put('shenlun_answers', {
          question_id: qid,
          score_points: JSON.stringify(a.scorePoints || []),
          structure: String(a.structure || ''),
          keywords: JSON.stringify(a.keywords || []),
          pitfalls: JSON.stringify(a.pitfalls || []),
          logic: String(a.logic || ''),
          model: String(a.source || 'import'),
          created_at: new Date().toISOString().slice(0, 19).replace('T', ' '),
        });
        n2++;
      }
      return { ok: true, imported: n2 };
    }
    // ---------- AI 能力（本地直调） ----------
    // 模型列表代理（App 内跨域受限，走本地 request 转发）
    if (route === 'POST /ai/models-proxy') {
      let base = String(body.baseUrl || '').trim().replace(/\/+$/, '').replace(/\/chat\/completions$/, '');
      if (!base) return { error: '请先填写 Base URL' };
      const cands = [base + '/models'];
      if (!/\/v1$/.test(base)) cands.push(base + '/v1/models');
      let lastErr = '';
      for (const u of cands) {
        try {
          const r = await request(u, { method: 'GET', headers: body.apiKey ? { Authorization: 'Bearer ' + body.apiKey } : {} });
          if (r && r.ok) {
            let j = {};
            try { j = JSON.parse(r.text || '{}'); } catch { j = {}; }
            const list = Array.isArray(j.data) ? j.data.map((m) => m.id).filter(Boolean) : (Array.isArray(j.models) ? j.models.map((m) => m.name || m.id).filter(Boolean) : []);
            if (list.length) return { ok: true, models: list.sort() };
            lastErr = '返回结果里没有模型列表';
          } else if (r && r.status) {
            lastErr = 'HTTP ' + r.status;
          }
        } catch (e) { lastErr = e.message; }
      }
      return { ok: false, notice: '获取模型列表失败：' + lastErr };
    }
    if (route === 'POST /ai/variant') return ai.variant(body);
    if (route === 'POST /ai/reverse-check') return ai.reverseCheck(body);
    if (route === 'POST /ai/socratic') return ai.socratic(body);
    if (route === 'POST /ai/keyword-check') return ai.keywordCheck({ ...body, question: fixLocalText(body.question), material: inlineFormulaImages(String(body.material || ''), formulaLookupLocal) });
    if (route === 'POST /ai/example-cards') return ai.exampleCards(body || {});
    if (route === 'POST /ai/formula-generate') return ai.formulaGenerate(body || {});
    if (route === 'POST /ai/formula-drill') {
      // 优先用打包好的预置算式题（离线可用、0 成本）
      try {
        const pre = globalThis.__FORMULA_DRILLS__ || (typeof window !== 'undefined' ? window.__FORMULA_DRILLS__ : null);
        const hit = pre && body.questionId != null ? pre[String(body.questionId)] : null;
        if (hit && Array.isArray(hit.options) && hit.options.length >= 2) return { ok: true, ...hit, cached: true };
      } catch { /* 回落 AI */ }
      const r = await ai.formulaDrill({ ...body, content: fixLocalText(body.content), material: inlineFormulaImages(String(body.material || ''), formulaLookupLocal) });
      if (r && r.ok) {
        try {
          const pre = (typeof window !== 'undefined' ? window.__FORMULA_DRILLS__ : null) || {};
          if (body.questionId != null) pre[String(body.questionId)] = { stem: r.stem, options: r.options, answer_index: r.answer_index, note: r.note };
        } catch { /* 忽略 */ }
      }
      return r;
    }
    if (route === 'POST /ai/report') return ai.examReport(body);
    // ---------- 记录 / 收藏 ----------
    if (route === 'POST /records') return records.addRecord(body);
    if (route === 'GET /records/stats') {
      return statsWithParams({
        subject: qs.get('subject') || undefined,
        days: qs.get('days') ? Number(qs.get('days')) : undefined,
        from: qs.get('from') || undefined,
        to: qs.get('to') || undefined,
      });
    }
    if (route === 'GET /records/recent') return records.recent({ limit: Number(qs.get('limit') || 20) });
    // 来源分组总览（5 大模块 + 未分类）
    if (route === 'GET /records/wrong/groups') return records.groups('wrong');
    // 错题聚合概览（与 server /api/records/wrong/overview 同构：只返回按科目/章节的错题计数，供学习闭环诊断使用）
    if (route === 'GET /records/wrong/overview') {
      const all = await store.getAll('records');
      const subj = new Map();
      const chap = new Map();
      let total = 0;
      for (const r of all) {
        if (!(r.is_correct === 0 || r.is_correct === false || r.is_correct === '0')) continue;
        if (r.archived) continue;
        total++;
        const s = String(r.subject || '').trim();
        if (s) subj.set(s, (subj.get(s) || 0) + 1);
        const c = String(r.chapter || '').trim();
        if (c) {
          const k = s + '\u0001' + c;
          const e = chap.get(k) || { subject: s, chapter: c, n: 0 };
          e.n++;
          chap.set(k, e);
        }
      }
      return {
        total,
        bySubject: [...subj.entries()].map(([subject, n]) => ({ subject, n })).sort((a, b) => b.n - a.n),
        byChapter: [...chap.values()].sort((a, b) => b.n - a.n),
      };
    }
    if (route === 'GET /favorites/groups') return records.groups('favorites');
    if (route === 'GET /notes/groups') return records.groups('notes');
    // 一键整理：历史未分类题按真实来源自动归类（幂等，可重复执行）
    if (route === 'POST /organize') return records.organize((body || {}).target);
    // ---------- 卡点归因 / 四象限 / 能力雷达 / 学习时长（与服务端同构） ----------
    if (route === 'GET /records/reasons') {
      const all = (await store.getAll('records')).filter((r) => r.is_correct === 0 || r.is_correct === false);
      const by = new Map();
      for (const r of all) {
        const k = String(r.reason || '').trim() || '未标注';
        by.set(k, (by.get(k) || 0) + 1);
      }
      const reasons = [...by.entries()].map(([reason, n]) => ({ reason, n })).sort((a, b) => b.n - a.n);
      const slow = all.filter((r) => Number(r.cost_ms) >= 150000).length;
      return { reasons, slow, total: all.length };
    }
    if (route === 'POST /records/confidence') {
      const qid = String(body.questionId || '').trim();
      const cval = String(body.confidence || '');
      if (!qid || !['sure', 'unsure', 'guess'].includes(cval)) throw new Error('缺少 questionId 或 confidence');
      const all = (await store.getAll('records')).filter((r) => String(r.question_id) === qid).sort((a, b) => Number(b.id) - Number(a.id));
      if (!all.length) return { ok: false, pending: true, notice: '尚无该题记录（交卷后再标）' };
      all[0].confidence = cval;
      await store.put('records', all[0]);
      return { ok: true, confidence: cval };
    }
    if (route === 'GET /records/calibration') {
      const all = await store.getAll('records');
      const map = {};
      for (const r of all) {
        const c = String(r.confidence || '');
        if (!c || r.is_correct == null) continue;
        const m = map[c] || (map[c] = { n: 0, correct: 0 });
        m.n++; if (r.is_correct === 1 || r.is_correct === true) m.correct++;
      }
      for (const k of Object.keys(map)) map[k].rate = Math.round(map[k].correct / map[k].n * 100);
      return { calibration: map };
    }
    if (route === 'POST /records/reason') {
      const qid = Number(body.questionId);
      const reason = String(body.reason || '').trim();
      if (!qid || !reason) return { error: '缺少 questionId 或 reason' };
      const all = (await store.getAll('records')).filter((r) => Number(r.question_id) === qid).sort((a, b) => Number(b.id) - Number(a.id));
      if (!all.length) return { ok: false, notice: '没有该题记录' };
      all[0].reason = reason;
      await store.put('records', all[0]);
      return { ok: true };
    }
    if (route === 'GET /records/review-report') {
      const days = Math.min(Math.max(Number(qs.get('days') || 30), 1), 365);
      const since = Date.now() - days * 86400000;
      const all = await store.getAll('records');
      const NORM = { '知识点不会': '知识盲点', '看错题': '审题错' };
      const rows = all.filter((r) => (r.is_correct === 0 || r.is_correct === false) && new Date(r.created_at).getTime() >= since);
      const reasons = new Map(); const modules = new Map(); const combos = new Map();
      let labeled = 0, slow = 0;
      for (const r of rows) {
        const raw = String(r.reason || '').trim();
        const reason = raw ? (NORM[raw] || raw) : '未标注';
        reasons.set(reason, (reasons.get(reason) || 0) + 1);
        if (raw) labeled++;
        const mod = String(r.chapter || '未分类').trim() || '未分类';
        modules.set(mod, (modules.get(mod) || 0) + 1);
        if (raw) { const k = mod + '|' + reason; combos.set(k, (combos.get(k) || 0) + 1); }
        if (Number(r.cost_ms || 0) >= 180000) slow++;
      }
      const totalWrong = rows.length;
      return {
        days, totalWrong, labeled, unlabeled: totalWrong - labeled,
        coverage: totalWrong ? Math.round((labeled / totalWrong) * 100) : 0, slow,
        reasons: [...reasons.entries()].map(([reason, c]) => ({ reason, n: c, pct: totalWrong ? Math.round((c / totalWrong) * 100) : 0 })).sort((a, b) => b.n - a.n),
        modules: [...modules.entries()].map(([module, c]) => ({ module, n: c })).sort((a, b) => b.n - a.n).slice(0, 8),
        combos: [...combos.entries()].map(([k, c]) => { const i = k.indexOf('|'); return { module: k.slice(0, i), reason: k.slice(i + 1), n: c }; }).sort((a, b) => b.n - a.n).slice(0, 8),
      };
    }
    if (route === 'GET /records/slow') {
      const all = (await store.getAll('records')).filter((r) => Number(r.cost_ms) > 0);
      const list = all.filter((r) => Number(r.cost_ms) >= 120000)
        .sort((a, b) => Number(b.cost_ms) - Number(a.cost_ms)).slice(0, 30)
        .map((r) => ({ questionId: r.question_id, chapter: r.chapter, costMs: r.cost_ms, isCorrect: r.is_correct }));
      return { list, total: all.length };
    }
    if (route === 'GET /records/quadrant') {
      const all = (await store.getAll('records')).filter((r) => Number(r.cost_ms) > 0);
      const fast = 60000;
      let fastRight = 0, fastWrong = 0, slowRight = 0, slowWrong = 0;
      for (const r of all) {
        const ok = r.is_correct === 1 || r.is_correct === true;
        const quick = Number(r.cost_ms) < fast;
        if (quick && ok) fastRight++;
        else if (quick && !ok) fastWrong++;
        else if (!quick && ok) slowRight++;
        else slowWrong++;
      }
      const total = all.length;
      let advice = '样本还不够（≥20 题后可给建议）';
      if (total >= 20) {
        if (fastWrong > fastRight) advice = '快而错偏多：放慢一点，先核对条件和单位';
        else if (slowRight > fastRight) advice = '会但慢：用速算训练把单题压到 60 秒内';
        else if (slowWrong > 0) advice = '又慢又错：这类题先看解析，别硬刷';
        else advice = '节奏不错，保持';
      }
      return { fastRight, fastWrong, slowRight, slowWrong, total, advice };
    }
    if (route === 'GET /records/radar') {
      const all = (await store.getAll('records')).filter((r) => String(r.chapter || '').trim());
      const by = new Map();
      for (const r of all) {
        const k = String(r.chapter);
        const e = by.get(k) || { chapter: k, total: 0, correct: 0, sec: 0, n: 0 };
        e.total += 1;
        if (r.is_correct === 1 || r.is_correct === true) e.correct += 1;
        if (Number(r.cost_ms) > 0) { e.sec += Number(r.cost_ms) / 1000; e.n += 1; }
        by.set(k, e);
      }
      const modules = [...by.values()].map((e) => ({
        chapter: e.chapter, total: e.total, correct: e.correct,
        rate: e.total ? Math.round((e.correct / e.total) * 100) : 0,
        avgSec: e.n ? Math.round(e.sec / e.n) : 0,
      })).sort((a, b) => b.total - a.total);
      return { modules };
    }
    if (route === 'GET /records/study') {
      const days = Math.min(Math.max(Number(qs.get('days') || 7), 1), 60);
      const all = (await store.getAll('records')).filter((r) => r.created_at);
      const by = new Map();
      for (const r of all) {
        const day = String(r.created_at).slice(0, 10);
        const e = by.get(day) || { date: day, count: 0, ms: 0, correct: 0 };
        e.count += 1;
        e.ms += Number(r.cost_ms) || 0;
        if (r.is_correct === 1 || r.is_correct === true) e.correct += 1;
        by.set(day, e);
      }
      const mins = (e) => {
        if (!e.count) return 0;
        const per = e.ms / e.count;
        return per >= 8000 && per <= 600000 ? Math.round(e.ms / 60000) : Math.round(e.count * 0.75);
      };
      const rows = [...by.values()].sort((a, b) => b.date.localeCompare(a.date)).slice(0, days)
        .map((e) => ({ date: e.date, count: e.count, minutes: mins(e), correct: e.correct }));
      const today = new Date().toISOString().slice(0, 10);
      const t = rows.find((r) => r.date === today) || { date: today, count: 0, minutes: 0, correct: 0 };
      const set = new Set(rows.map((r) => r.date));
      let streak = 0;
      const d = new Date();
      if (!set.has(today)) d.setDate(d.getDate() - 1);
      for (;;) {
        const key = d.toISOString().slice(0, 10);
        if (!set.has(key)) break;
        streak++;
        d.setDate(d.getDate() - 1);
        if (streak > 400) break;
      }
      return { today: t, streak, days: rows };
    }
    if (route === 'GET /records/comfort') {
      const all = (await store.getAll('records')).filter((r) => String(r.chapter || '').trim() && r.is_correct != null).slice(0, 100);
      const by = new Map();
      for (const r of all) {
        const e = by.get(r.chapter) || { n: 0, ok: 0 };
        e.n++;
        if (r.is_correct === 1 || r.is_correct === true) e.ok++;
        by.set(r.chapter, e);
      }
      const total = all.length;
      if (total < 25) return { comfort: false, total, notice: '样本不足（≥25 次作答后可判断）' };
      let top = null;
      for (const [chapter, e] of by) if (!top || e.n > top.n) top = { chapter, ...e };
      const share = top.n / total;
      const rate = top.n ? top.ok / top.n : 0;
      const comfort = share >= 0.55 && rate >= 0.75;
      return {
        comfort, total, module: top.chapter,
        share: Math.round(share * 100), rate: Math.round(rate * 100),
        suggestion: comfort ? `你最近 ${Math.round(share * 100)}% 的题都在「${top.chapter}」（正确率 ${Math.round(rate * 100)}%）——在舒适区里正确率涨不动。换到正确率最低的模块，或做一次交错练习。` : '',
      };
    }
    if (route === 'GET /records/wrong') return records.wrong({ limit: Number(qs.get('limit') || 50), offset: Number(qs.get('offset') || 0), group: qs.has('group') ? (qs.get('group') || '') : undefined, sub: qs.get('sub') || undefined, sort: qs.get('sort') || '', source: qs.get('source') || '' });
    if (route === 'DELETE /records/wrong') {
      // 与 server 同构：body.id 存在时只删单条；body.questionId 按题删；body.group 指定时只清该大模块；body.subject 兼容旧调用；否则清空错题本
      // 注意：只删除错题记录（is_correct = 0），保留正确题记录与学习统计
      if (body && body.id != null) {
        await store.deleteBy('records', 'id', body.id);
        return { ok: true };
      }
      const all = await store.getAll('records');
      for (const r of all) {
        if (!r.is_correct && (!body?.questionId || r.question_id === body.questionId)
          && (body?.group == null || (r.group_key || '') === body.group)
          && (!body?.subject || r.subject === body.subject)) await store.deleteBy('records', 'id', r.id);
      }
      return { ok: true };
    }
    if (route === 'GET /favorites') return records.favorites({ limit: Number(qs.get('limit') || 50), offset: Number(qs.get('offset') || 0), group: qs.has('group') ? (qs.get('group') || '') : undefined, sub: qs.get('sub') || undefined });
    if (route === 'POST /favorites') return records.toggleFavorite(body.questionId, { subject: body.subject, chapter: body.chapter });
    if (route === 'DELETE /favorites') return records.toggleFavorite(body.questionId);
    // 笔记（与 server.mjs /api/notes 同构）
    if (route === 'GET /notes') return records.notes({ limit: Number(qs.get('limit') || 50), offset: Number(qs.get('offset') || 0), qid: qs.get('qid'), group: qs.has('group') ? (qs.get('group') || '') : undefined, sub: qs.get('sub') || undefined });
    if (route === 'POST /notes') return records.upsertNote(body.questionId, { subject: body.subject, chapter: body.chapter, note: body.note });
    if (route === 'DELETE /notes') return records.deleteNote(body.questionId);

    // ---------- AI ----------
    // 申论/综应随机抽一题（连材料一起返回），与 server /api/shenlun/random 同构
    if (route === 'GET /shenlun/random') {
      const subject = qs.get('subject') || '公务员·申论';
      const sub = qs.get('sub') || '';
      try {
        let pick = null;
        if (sub && sub !== '全部') {
          const rows = tiku.all('SELECT question_id AS id FROM question_categories WHERE subject = ? AND sub = ?', subject, sub);
          if (rows.length) {
            const id = rows[Math.floor(Math.random() * rows.length)].id;
            pick = tiku.get('SELECT questionId, paperId, chapter, type, content, contentHtml FROM questions WHERE questionId = ? LIMIT 1', id);
          }
        }
        if (!pick) {
          pick = tiku.get('SELECT q.questionId, q.paperId, q.chapter, q.type, q.content, q.contentHtml FROM questions q JOIN papers p ON p.id = q.paperId WHERE p.subjectName = ? ORDER BY RANDOM() LIMIT 1', subject);
        }
        if (!pick) return { question: null, notice: '题库里没有符合条件的题目' };
        let material = '';
        try {
          const mats = query && typeof query.paperMaterials === 'function' ? query.paperMaterials(pick.paperId) : [];
          material = (mats || []).map((b) => (b.title ? b.title + '\n' : '') + (b.text || '')).join('\n\n');
        } catch { material = ''; }
        const paper = tiku.get('SELECT name FROM papers WHERE id = ?', pick.paperId);
        const __map = materialIndexLocal(pick.questionId);
        return { question: { ...pick, content: fixLocalText(pick.content, __map) }, material: fixLocalText(material, __map), paperName: paper ? paper.name : '' };
      } catch (e) {
        return { question: null, notice: '抽题失败：' + e.message };
      }
    }
    if (route === 'GET /ai/material') return ai.material(qs.get('paperId'));
    // 与 server.mjs 同构：ocr/grade 响应字段转换为 {notice, text} / {notice, result}（前端 app.js 按此读取）
    if (route === 'POST /ai/ocr') {
      const r = await ai.ocr(body);
      if (r.error) return { notice: r.error, text: null };
      return { notice: '识别完成', text: r.content };
    }
    if (route === 'POST /ai/grade') {
      if (body.rubric) {
        if (!ai || typeof ai._ask !== 'function') return { ok: false, notice: 'AI 未就绪' };
        const qstr = String(body.question || '');
        const full = (qstr.match(/[（(]\s*(\d{1,2})\s*分\s*[）)]/) || [])[1] || null;
        const prompt = `你是申论阅卷官。请按「采分点」给下面这道题打分，**只输出严格 JSON**（不要解释、不要 markdown 代码块）：
{"fullScore": ${full ? Number(full) : 'null'}, "total": <得分数字>, "items": [{"point": "<采分点，≤30字>", "max": <满分>, "got": <得分>, "hit": "full|partial|miss", "note": "<≤40字，为什么>", "evidence": "<对应作答片段，≤30字>"}], "summary": "<≤60字总评>"}
规则：
1) 采分点 5–8 条，来自题干要求与给定材料；
2) 每条 max 之和 = 满分（${full || '按题目分值'}）；got ≤ max；total = 各 got 之和；hit：写到得分点=full，写了一半/意思对但不完整=partial，没写到=miss；
3) 必须结合【用户作答】逐点判定，evidence 引用作答原文片段；
4) 严格按【满分】口径（不是 100 分制）；
5) 只输出 JSON。
【题目要求】${qstr}
【给定材料】${String(body.material || '').slice(0, 8000)}
【用户作答】${body.content || '(空)'}`;
        const rr = await ai._ask('shenlun-grader', prompt);
        if (rr && rr.error) return { ok: false, notice: rr.error };
        const txt = String((rr && rr.content) || '');
        const a0 = txt.indexOf('{'), b0 = txt.lastIndexOf('}');
        let jo = null; if (a0 >= 0 && b0 > a0) { try { jo = JSON.parse(txt.slice(a0, b0 + 1)); } catch { jo = null; } }
        if (!jo || !Array.isArray(jo.items) || !jo.items.length) return { ok: false, notice: '打分表解析失败，请重试' };
        jo.fullScore = Number(jo.fullScore) || (full ? Number(full) : null);
        jo.items = jo.items.slice(0, 12).map((it) => ({ point: String(it.point || ''), max: Math.max(0, Number(it.max) || 0), got: Math.max(0, Number(it.got) || 0), hit: ['full', 'partial', 'miss'].includes(it.hit) ? it.hit : 'miss', note: String(it.note || ''), evidence: String(it.evidence || '') }));
        jo.total = Number(jo.total) || jo.items.reduce((s2, it) => s2 + it.got, 0);
        return { ok: true, rubric: jo };
      }
      // 前端传 {questionId, content}，ai.grade 读 answer → 转换参数
      const r = await ai.grade({ ...body, answer: body.content });
      if (r.error) return { notice: r.error, score: null };
      return { notice: '批改完成', score: null, result: r.content, fullScore: r.fullScore || null };
    }
    if (route === 'POST /ai/explain') {
      const r = await ai.explain(body);
      if (r.error) return { notice: r.error, content: null };
      return r;
    }
    // 数量关系 AI 命题（App 端：取样题后交给命题 AI 生成）
    if (route === 'POST /ai/generate-quantity') {
      const count = Math.min(Math.max(Number(body.count) || 5, 1), 10);
      let samples = [];
      try {
        samples = tiku
          ? tiku.all("SELECT q.content, q.options, q.answer FROM questions q JOIN papers p ON p.id = q.paperId WHERE p.subjectName = '公务员·行测' AND q.chapter LIKE '%数量%' ORDER BY RANDOM() LIMIT 2")
          : [];
      } catch { samples = []; }
      return ai.generateQuantity({ count, difficulty: body.difficulty || 'balanced', chapters: body.chapters || [], samples });
    }
    if (route === 'POST /ai/summarize-skill') {
      return ai.summarizeSkill({ name: body.name || '', text: body.text || '', kind: body.kind || 'skill' });
    }
    if (route === 'POST /ai/generate-verbal') {
      const count = Math.min(Math.max(Number(body.count) || 5, 1), 10);
      return ai.generateVerbal({ count, type: body.type || 'mixed', article: body.article || null, articles: body.articles || null });
    }
    if (route === 'GET /ai/agents') return ai.agents();
    if (route === 'DELETE /ai/explain-cache') return ai.clearExplainCache();
    if (route === 'POST /ai/structure') {
      const r = await ai.structure(body);
      if (r.error) return { notice: r.error, text: null };
      return { notice: '解析完成', text: r.content };
    }

    // 动态 id：/ai/agents/:id[/test|/history]
    const m = route.match(/^(GET|POST|PUT) \/ai\/agents\/(\d+)(?:\/(test|history))?$/);
    if (m) {
      const [, verb, id, sub] = m;
      if (verb === 'GET' && !sub) return ai.getAgent(id);
      if (verb === 'GET' && sub === 'history') return { list: [] };
      if (verb === 'PUT' && !sub) return ai.updateAgent(id, body);
      if (verb === 'POST' && sub === 'test') return ai.test(id, body.content);
    }

    // ---------- 技能库（App 端 IndexedDB；与 server /api/skills 同构） ----------
    if (route === 'GET /skills') return ai.skills();
    if (route === 'POST /skills') {
      const r = await ai.addSkill(body || {});
      if (r.error) throw new Error(r.error);
      return r;
    }
    if (route === 'POST /skills/fetch') {
      const r = await ai.fetchSkillUrl((body || {}).url);
      if (r.error) throw new Error(r.error);
      return r;
    }
    const skillDel = route.match(/^DELETE \/skills\/(.+)$/);
    if (skillDel) return ai.deleteSkill(decodeURIComponent(skillDel[1]));

    // ---------- 自定义题库（2026-08-15，IndexedDB：custom_batches / custom_questions） ----------
    // 导入：建批次 + 批量插题。本地 IndexedDB 逐题串行写，大题库慢：
    // 预分配自增 id（只扫一次全表，逐题 nextId 是 O(N²)），按批回调进度并让出事件循环，进度条才能重绘。
    if (route === 'POST /custom/import') {
      if (!body.name || !Array.isArray(body.questions) || body.questions.length === 0) throw new Error('缺少批次名或题目');
      const bid = await store.nextId('custom_batches');
      const subject = String(body.subject || '').trim() || '自定义';
      await store.put('custom_batches', { id: bid, name: String(body.name).trim(), subject, created_at: new Date().toLocaleString('zh-CN', { hour12: false }).replace(/\//g, '-'), updated_at: '' });
      const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : null;
      const qs = body.questions;
      let qid = await store.nextId('custom_questions'); // 顺序自增与逐题 nextId 结果一致
      const CHUNK = 40;
      for (let i = 0; i < qs.length; i++) {
        await store.put('custom_questions', {
          id: qid++, batch_id: bid,
          prompt: String(qs[i].prompt ?? '').trim(),
          material: String(qs[i].material ?? ''),
          options: Array.isArray(qs[i].options) ? qs[i].options : [],
          answer: String(qs[i].answer ?? ''),
          answer_index: qs[i].answer_index == null ? -1 : Number(qs[i].answer_index),
          analysis: String(qs[i].analysis ?? ''),
          category: String(qs[i].category ?? '').trim(),
          images: Array.isArray(qs[i].images) ? qs[i].images : [],
          material_id: String(qs[i].material_id ?? ''),
          category: String(qs[i].category ?? ''),
        });
        if (onProgress && ((i + 1) % CHUNK === 0 || i === qs.length - 1)) {
          await new Promise((r) => setTimeout(r, 0)); // 让出事件循环，界面进度条才能重绘
          onProgress(i + 1, qs.length);
        }
      }
      return { id: bid, name: String(body.name).trim(), subject, count: qs.length };
    }
    // 批次列表（含题数）
    // 批次进度（与 server /api/custom/batches/progress 同构）
    if (route === 'GET /custom/batches/progress') {
      const only = Number(qs.get('batch_id') || 0);
      const questions = await store.getAll('custom_questions');
      const records = await store.getAll('records');
      const doneSet = new Set();
      const okSet = new Set();
      for (const r of records) {
        const qid = String(r.question_id || '');
        if (!qid.startsWith('custom-')) continue;
        doneSet.add(qid);
        if (r.is_correct === 1) okSet.add(qid);
      }
      const byBatch = new Map();
      for (const q of questions) {
        const bid = Number(q.batch_id);
        if (only && bid !== only) continue;
        const e = byBatch.get(bid) || { id: bid, total: 0, done: 0, correct: 0 };
        e.total += 1;
        if (doneSet.has(`custom-${q.id}`)) e.done += 1;
        if (okSet.has(`custom-${q.id}`)) e.correct += 1;
        byBatch.set(bid, e);
      }
      if (only) {
        const p0 = byBatch.get(only) || { id: only, total: 0, done: 0, correct: 0 };
        const ids = [...doneSet];
        const oks = [...okSet];
        return { ...p0, doneIds: ids, correctIds: oks };
      }
      return { progress: [...byBatch.values()] };
    }
    if (route === 'GET /custom/batches') {
      const batches = await store.getAll('custom_batches');
      const questions = await store.getAll('custom_questions');
      const list = batches.map((b) => ({ ...b, count: questions.filter((q) => Number(q.batch_id) === Number(b.id)).length }));
      list.sort((a, b) => Number(b.id) - Number(a.id));
      return { batches: list };
    }
    // 批次内题目列表
    if (route === 'POST /custom/questions/split') {
      const qid = Number(body.id || 0);
      if (!qid || !body.top || !body.bottom) return { ok: false, notice: '缺少 id / top / bottom' };
      try {
        const src = await store.get('custom_questions', qid);
        if (!src) return { ok: false, notice: '题目不存在' };
        src.images = [{ role: 'stem', dataUrl: body.top }];
        await store.put('custom_questions', src);
        const all = await store.getAll('custom_questions');
        const maxId = all.reduce((m, q) => Math.max(m, Number(q.id) || 0), 0);
        const newId = maxId + 1;
        await store.put('custom_questions', {
          ...src,
          id: newId,
          prompt: String(body.prompt || src.prompt || '') + '（下半）',
          images: [{ role: 'stem', dataUrl: body.bottom }],
        });
        return { ok: true, id: qid, newId };
      } catch (e) { return { ok: false, notice: e.message }; }
    }
    if (route === 'POST /custom/questions/update') {
      const qid = Number(body.id || 0);
      if (!qid) return { ok: false, notice: '缺少 id' };
      try {
        const rec = await store.get('custom_questions', qid);
        if (!rec) return { ok: false, notice: '题目不存在' };
        rec.prompt = String(body.prompt || '');
        rec.options = Array.isArray(body.options) ? body.options : [];
        rec.answer = String(body.answer || '');
        rec.answer_index = Number.isFinite(Number(body.answer_index)) ? Number(body.answer_index) : -1;
        rec.analysis = String(body.analysis || '');
        rec.category = String(body.category || rec.category || '');
        await store.put('custom_questions', rec);
        return { ok: true, id: qid };
      } catch (e) { return { ok: false, notice: e.message }; }
    }
    if (route === 'POST /custom/questions/merge') {
      const keep = Number(body.keepId || 0);
      const drops = (Array.isArray(body.dropIds) ? body.dropIds : []).map(Number).filter((x) => x > 0 && x !== keep);
      if (!keep || !body.image) return { ok: false, notice: '缺少 keepId 或 image' };
      try {
        const rec = await store.get('custom_questions', keep);
        if (rec) { rec.images = [{ role: 'stem', dataUrl: body.image }]; await store.put('custom_questions', rec); }
        for (const id of drops) { try { await store.delete('custom_questions', id); } catch { /* 跳过 */ } }
        return { ok: true, kept: keep, dropped: drops.length };
      } catch (e) { return { ok: false, notice: e.message }; }
    }
    if (route === 'POST /custom/questions/delete') {
      const list = (Array.isArray(body.ids) ? body.ids : []).map(Number).filter((x) => x > 0);
      let deleted = 0;
      for (const id of list) {
        try { await store.delete('custom_questions', id); deleted++; } catch { /* 单条失败跳过 */ }
      }
      return { ok: true, deleted };
    }
    if (route === 'POST /custom/batch/clear-images') {
      const bid = Number(body.id || 0);
      if (!bid) return { ok: false, notice: '缺少 id' };
      const all = await store.getAll('custom_questions');
      let cleared = 0;
      for (const q of all) {
        if (Number(q.batch_id) !== bid) continue;
        const has = Array.isArray(q.images) ? q.images.length : (typeof q.images === 'string' && q.images !== '[]');
        if (!has) continue;
        q.images = [];
        await store.put('custom_questions', q);
        cleared++;
      }
      return { ok: true, cleared };
    }
    if (route === 'GET /custom/questions') {
      const bid = Number(qs.get('batch_id') || 0);
      const all = await store.getAll('custom_questions');
      const list = all.filter((q) => Number(q.batch_id) === bid).sort((a, b) => Number(a.id) - Number(b.id));
      return { questions: list };
    }
    // 批改名（可同时改科目）
    if (route === 'PUT /custom/batch') {
      const bid = Number(body.id);
      if (!bid || !String(body.name || '').trim()) throw new Error('缺少 id 或批次名');
      const batches = await store.getAll('custom_batches');
      const b = batches.find((x) => Number(x.id) === bid);
      if (!b) throw new Error('批次不存在');
      const subject = String(body.subject || '').trim();
      await store.put('custom_batches', { ...b, name: String(body.name).trim(), ...(subject ? { subject } : {}) });
      return { ok: true };
    }
    // 合并批次：题目并入最小 id 批次，删其余
    if (route === 'POST /custom/batch/merge') {
      const idList = (Array.isArray(body.ids) ? body.ids : []).map(Number).filter(Boolean);
      if (idList.length < 2) throw new Error('至少选择两个批次');
      const target = Math.min(...idList);
      const others = idList.filter((x) => x !== target);
      const batches = await store.getAll('custom_batches');
      const questions = await store.getAll('custom_questions');
      for (const q of questions) {
        if (others.includes(Number(q.batch_id))) await store.put('custom_questions', { ...q, batch_id: target });
      }
      const tb = batches.find((x) => Number(x.id) === target);
      if (body.name && String(body.name).trim() && tb) await store.put('custom_batches', { ...tb, name: String(body.name).trim() });
      for (const o of others) {
        const ob = batches.find((x) => Number(x.id) === o);
        if (ob) await store.deleteBy('custom_batches', 'id', Number(ob.id));
      }
      const after = await store.getAll('custom_questions');
      const cnt = after.filter((q) => Number(q.batch_id) === target).length;
      return { id: target, count: cnt };
    }
    // 拆分批次：勾选题目移入新批次
    if (route === 'POST /custom/batch/split') {
      const bid = Number(body.batch_id);
      const qids = (Array.isArray(body.question_ids) ? body.question_ids : []).map(Number).filter(Boolean);
      if (!bid || qids.length === 0) throw new Error('缺少批次或题目');
      const batches = await store.getAll('custom_batches');
      const src = batches.find((x) => Number(x.id) === bid);
      if (!src) throw new Error('批次不存在');
      const splitN = batches.filter((x) => String(x.name || '').startsWith(String(src.name || '') + '-拆分')).length;
      const newName = String(body.name || '').trim() || `${src.name}-拆分${splitN + 1}`;
      const nb = await store.nextId('custom_batches');
      await store.put('custom_batches', { id: nb, name: newName, subject: String(src.subject || '').trim() || '自定义', created_at: new Date().toLocaleString('zh-CN', { hour12: false }).replace(/\//g, '-'), updated_at: '' });
      const questions = await store.getAll('custom_questions');
      let cnt = 0;
      for (const q of questions) {
        if (qids.includes(Number(q.id)) && Number(q.batch_id) === bid) { await store.put('custom_questions', { ...q, batch_id: nb }); cnt++; }
      }
      return { id: nb, name: newName, count: cnt };
    }
    // 删批次（级联删题）
    if (route === 'DELETE /custom/batch') {
      const bid = Number(qs.get('id') || 0);
      if (!bid) throw new Error('缺少 id');
      const questions = await store.getAll('custom_questions');
      for (const q of questions) if (Number(q.batch_id) === bid) await store.deleteBy('custom_questions', 'id', Number(q.id));
      await store.deleteBy('custom_batches', 'id', bid);
      return { ok: true };
    }
    // 改单题
    if (route === 'PUT /custom/question') {
      const qid = Number(body.id);
      if (!qid) throw new Error('缺少 id');
      const all = await store.getAll('custom_questions');
      const q = all.find((x) => Number(x.id) === qid);
      if (!q) throw new Error('题目不存在');
      await store.put('custom_questions', {
        ...q,
        prompt: String(body.prompt ?? '').trim(),
        material: String(body.material ?? ''),
        options: Array.isArray(body.options) ? body.options : [],
        answer: String(body.answer ?? ''),
        answer_index: body.answer_index == null ? -1 : Number(body.answer_index),
        analysis: String(body.analysis ?? ''),
        category: String(body.category ?? '').trim(),
        images: Array.isArray(body.images) ? body.images : (q.images || []),
        ...(Object.prototype.hasOwnProperty.call(body, 'material_id') ? { material_id: String(body.material_id ?? '') } : {}),
      });
      return { ok: true };
    }
    // 删单题
    if (route === 'DELETE /custom/question') {
      const qid = Number(qs.get('id') || 0);
      if (!qid) throw new Error('缺少 id');
      await store.deleteBy('custom_questions', 'id', qid);
      return { ok: true };
    }
    // 材料分组/取消分组：同一 material_id 的题刷题时共用一份材料（显示 第 n/m 小问）
    if (route === 'POST /custom/questions/group') {
      const ids = (Array.isArray(body.ids) ? body.ids : []).map(Number).filter(Boolean);
      if (!ids.length) throw new Error('请先勾选题目');
      const all = await store.getAll('custom_questions');
      const hits = all.filter((x) => ids.includes(Number(x.id)));
      if (hits.length !== ids.length) throw new Error('部分题目不存在');
      if (body.action === 'ungroup') {
        for (const q of hits) await store.put('custom_questions', { ...q, material_id: '' });
        return { ok: true, action: 'ungroup', count: hits.length };
      }
      const gid = String(body.groupId || '').trim() || ('g' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7));
      for (const q of hits) await store.put('custom_questions', { ...q, material_id: gid });
      return { ok: true, action: 'group', groupId: gid, count: hits.length };
    }
    // 按材料内容自动分组：相同材料文本归为一组（≥2 题才分组；空材料不参与）
    if (route === 'POST /custom/questions/auto-group') {
      const bid = Number(body.batch_id);
      if (!bid) throw new Error('缺少 batch_id');
      const all = await store.getAll('custom_questions');
      const start = Math.max(0, Number(qs.get('start') || 0));
      const rowsAll = all.filter((q) => Number(q.batch_id) === bid).sort((a, b) => Number(a.id) - Number(b.id));
      const rows = start ? rowsAll.slice(start) : rowsAll;
      const norm = (s) => String(s || '').trim().replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      const groups = new Map();
      for (const r of rows) {
        const key = norm(r.material);
        if (!key) continue;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(Number(r.id));
      }
      let grouped = 0, groupCount = 0;
      for (const [, ids] of groups) {
        if (ids.length < 2) continue;
        const gid = 'g' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
        for (const id of ids) {
          const q = rows.find((x) => Number(x.id) === id);
          if (q) await store.put('custom_questions', { ...q, material_id: gid });
        }
        grouped += ids.length;
        groupCount++;
      }
      return { ok: true, grouped, groupCount, total: rows.length };
    }
    // 出题（刷题）：字段映射成粉笔结构
    if (route === 'GET /custom/practice') {
      const bid = Number(qs.get('batch_id') || 0);
      if (!bid) throw new Error('缺少 batch_id');
      const batches = await store.getAll('custom_batches');
      const b = batches.find((x) => Number(x.id) === bid);
      if (!b) throw new Error('批次不存在');
      const bSubj = String(b.subject || '').trim() || '自定义';
      const all = await store.getAll('custom_questions');
      const start = Math.max(0, Number(qs.get('start') || 0));
      const rowsAll = all.filter((q) => Number(q.batch_id) === bid).sort((a, b) => Number(a.id) - Number(b.id));
      const rows = start ? rowsAll.slice(start) : rowsAll;
      const count = Math.max(0, Math.min(Number(qs.get('count') || 0), 500));
      const questions = groupCustomPracticeRows(rows, (r) => {
        const { contentHtml, materialHtml } = customQuestionHtml({ ...r, images: parseImages(r.images) });
        return {
          id: `custom-${r.id}`,
          questionId: `custom-${r.id}`,
          content: r.prompt,
          contentHtml,
          material: r.material || '',
          materialHtml,
          options: r.options || [],
          answer: r.answer || '',
          answerIndex: r.answer_index ?? -1,
          analysis: r.analysis || '',
          type: 'custom',
          subjectName: bSubj,
          batchId: bid,
          chapter: b.name,
        };
      });
      let out = questions;
      if (count > 0 && questions.length > count) {
        const cut = questions[count - 1];
        let endIdx = count;
        if (cut.groupTotal && cut.groupIndex > 0 && cut.groupIndex < cut.groupTotal - 1) {
          const gid = cut.groupId;
          for (let i = count; i < questions.length; i++) {
            if (questions[i].groupId === gid && questions[i].groupIndex === cut.groupTotal - 1) { endIdx = i + 1; break; }
          }
        }
        out = questions.slice(0, endIdx);
      }
      return { questions: out, batch: { id: bid, name: b.name, subject: bSubj } };
    }
    // 考点标签：从离线题库的 question_tags 统计（与 /api/tags 同构）
    // AI 用量（本地 IndexedDB 统计）
    // 批次分类统计（本地）
    if (route === 'GET /custom/categories') {
      const bid = Number(qs.get('batchId') || 0);
      if (!bid) throw new Error('缺少 batchId');
      const rows = (await store.getAll('custom_questions')).filter((q) => Number(q.batch_id) === bid);
      const map = new Map();
      for (const r of rows) {
        const c = String(r.category || '').trim() || '未分类';
        const sb = String(r.sub || '').trim();
        const key = c + '|' + sb;
        map.set(key, (map.get(key) || 0) + 1);
      }
      const list = [...map.entries()].map(([k, cnt]) => {
        const [category, sub] = k.split('|');
        return { category, sub, n: cnt };
      }).sort((a, b) => b.n - a.n);
      return { list };
    }

    // 批量分类（按题号范围）：给第 from-to 题统一打模块/二级标签
    if (route === 'POST /custom/set-range') {
      const bid = Number(body.batchId || 0);
      const from = Math.max(1, Number(body.from) || 0);
      const to = Math.max(from, Number(body.to) || 0);
      const category = String(body.category || '').trim().slice(0, 20);
      const sub = String(body.sub || '').trim().slice(0, 30);
      if (!bid || !from || !category) throw new Error('缺少 batchId / from / category');
      const rows = (await store.getAll('custom_questions')).filter((q) => Number(q.batch_id) === bid);
      const slice = rows.slice(from - 1, to);
      if (!slice.length) throw new Error('题号范围超出本批次题量');
      for (const row of slice) {
        row.category = category;
        row.sub = sub;
        await store.put('custom_questions', row);
      }
      return { ok: true, updated: slice.length, from, to, category, sub };
    }

    // 自动分组（本地）：相同 material 的连续题合并为一个材料组
    if (route === 'POST /custom/batch/auto-group') {
      const bid = Number(body.batchId || 0);
      if (!bid) throw new Error('缺少 batchId');
      const all = (await store.getAll('custom_questions')).filter((q) => Number(q.batch_id) === bid);
      const norm = (x) => String(x || '').replace(/\s+/g, ' ').trim();
      let groupNo = 0, grouped = 0;
      const touched = [];
      let i = 0;
      while (i < all.length) {
        const mat = norm(all[i].material);
        if (mat.length < 60) { i++; continue; }
        let j = i + 1;
        while (j < all.length && norm(all[j].material) === mat) j++;
        if (j - i >= 2) {
          groupNo++;
          const mid = 'auto-' + bid + '-' + groupNo;
          for (let k = i; k < j; k++) { all[k].material_id = mid; touched.push(all[k]); }
          grouped += j - i;
        }
        i = j;
      }
      for (const row of touched) await store.put('custom_questions', row);
      return { ok: true, groups: groupNo, grouped };
    }

    // 疑点复核（本地 IndexedDB store: doubts）
    if (route === 'GET /doubts') {
      const list = (await store.getAll('doubts')).sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
      return { total: list.length, list };
    }
    if (route === 'POST /doubts') {
      const qid = String(body.questionId || '').trim();
      if (!qid) throw new Error('缺少 questionId');
      await store.put('doubts', { question_id: qid, subject: String(body.subject || ''), chapter: String(body.chapter || ''), reason: String(body.reason || ''), created_at: new Date().toISOString().slice(0, 19).replace('T', ' ') });
      return { ok: true };
    }
    if (route === 'DELETE /doubts') {
      const qid = String(qs.get('questionId') || '');
      await store.deleteBy('doubts', 'question_id', qid);
      return { ok: true };
    }

    if (route === 'GET /ai/usage') {
      if (ai && typeof ai.getUsage === 'function') return ai.getUsage(Number(qs.get('days')) || 30);
      return { days: 30, calls: 0, tokens: 0, cost: 0, byRole: [], byModel: [], daily: [] };
    }

    // 考点练（本地）：从 IndexedDB 蒸馏 / 逐题快照中取该考点题号，再走本地 practice 出题
    if (route === 'GET /distill/practice') {
      const subject = String(qs.get('subject') || '公务员·行测');
      const point = String(qs.get('point') || '').trim();
      const n = Math.min(Math.max(Number(qs.get('n') || 15), 1), 30);
      if (!point) throw new Error('缺少 point');
      let ids = [], cleanIds = [];
      try {
        const rows = await store.getAll('question_distill');
        const mine = rows.filter((x) => x.point_l3 === point);
        ids = mine.map((x) => Number(x.question_id));
        cleanIds = mine.filter((x) => !String(x.doubt || '').trim()).map((x) => Number(x.question_id));
      } catch { /* ignore */ }
      if (!ids.length) {
        try {
          const snap = await fetch('app-assets/distill-question-map.json', { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : null));
          if (snap) {
            const keys = Object.keys(snap).filter((k) => snap[k] && snap[k].point_l3 === point);
            ids = keys.map(Number);
            cleanIds = keys.filter((k) => !String(snap[k].doubt || '').trim()).map(Number);
          }
        } catch { /* ignore */ }
      }
      if (!ids.length) return [];
      let useIds = cleanIds.slice();
      if (useIds.length < n) { const rest = ids.filter((x) => !cleanIds.includes(x)); useIds = useIds.concat(rest.slice(0, n - useIds.length)); }
      return fixLocalPractice(await query.practice(subject, { ids: useIds, n, custom: true }));
    }

    // 单题蒸馏（提示阶梯）：本地从 IndexedDB question_distill 读；空则回落到快照里的逐题表（若有）
    if (route === 'GET /distill/one') {
      const qid = String(qs.get('questionId') || '').trim();
      if (!qid) throw new Error('缺少 questionId');
      let rows = [];
      try { rows = await store.getAll('question_distill'); } catch { rows = []; }
      let hit = rows.find((x) => String(x.question_id) === qid);
      if (!hit) {
        try {
          const snap = await fetch('app-assets/distill-question-map.json', { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : null));
          if (snap && snap[qid]) hit = { question_id: qid, ...snap[qid] };
        } catch { /* 无逐题快照 */ }
      }
      if (!hit) return { ok: false };
      return { ok: true, question_id: hit.question_id, point_l1: hit.point_l1 || '', point_l2: hit.point_l2 || '', point_l3: hit.point_l3 || '', detail: hit.detail || '', ask_model: hit.ask_model || '', reasoning: hit.reasoning || '', fast_method: hit.fast_method || '', traps: hit.traps || '', boundary: hit.boundary || '', doubt: hit.doubt || '' };
    }

    if (route === 'POST /pdf/bank') return { ok: false, notice: 'App 端不支持 PDF 题本导入（需要电脑本机的 Umi-OCR），请在电脑网页版使用' };
    // 考点一页纸（本地）：IndexedDB 蒸馏或打包快照聚合
    if (route === 'GET /distill/cards') {
      const subject = String(qs.get('subject') || '公务员·行测');
      let rows = [];
      try { rows = await store.getAll('question_distill'); } catch { rows = []; }
      if (!rows.length) {
        try {
          const snap = await fetch('app-assets/distill-question-map.json', { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : null));
          if (snap) rows = Object.keys(snap).map((k) => ({ question_id: Number(k), ...snap[k] }));
        } catch { /* ignore */ }
      }
      rows.sort((a, b) => Number(b.question_id) - Number(a.question_id)); // 新题优先，避免永远取到最早的 8 条
      const mkRow = (r) => ({ method: String(r.fast_method || '').slice(0, 160), trap: String(r.traps || '').slice(0, 160), ask: String(r.ask_model || '').slice(0, 160), boundary: String(r.boundary || '').slice(0, 120) });
      const map = new Map();
      for (const r of rows) {
        if (r.subject && r.subject !== subject) continue;
        const pt = String(r.point_l3 || '').trim();
        if (!pt) continue;
        if (!map.has(pt)) map.set(pt, { point: pt, n: 0, rows: [] });
        const o = map.get(pt); o.n++;
        // 一页纸优先用「无蒸馏疑点」的题（否则方法里可能写「材料缺失，无法展示」）
        if (o.rows.length < 8 && String(r.fast_method || '').trim() && !String(r.doubt || '').trim()) o.rows.push(mkRow(r));
      }
      // 回退：某考点一条干净行都没有 → 用带疑点的行补齐
      const fallbackPts = new Set([...map.values()].filter((o) => !o.rows.length).map((o) => o.point));
      if (fallbackPts.size) {
        for (const r of rows) {
          if (r.subject && r.subject !== subject) continue;
          const pt = String(r.point_l3 || '').trim();
          if (!fallbackPts.has(pt)) continue;
          const o = map.get(pt);
          if (o.rows.length < 8 && String(r.fast_method || '').trim()) o.rows.push(mkRow(r));
        }
      }
      return { subject, cards: [...map.values()].sort((a, b) => b.n - a.n) };
    }
    // 申论整卷模考（本地）：有材料的申论试卷
    if (route === 'GET /shenlun/papers') {
      const limit = Math.min(Math.max(Number(qs.get('limit') || 20), 1), 1000);
      const rows = tiku.all("SELECT id, name, category, questionCount FROM papers WHERE subjectName = '公务员·申论' ORDER BY id DESC");
      const matMap = new Map();
      try { for (const m of tiku.all('SELECT paperId AS id, COALESCE(SUM(LENGTH(text)), 0) AS c FROM materials GROUP BY paperId')) matMap.set(Number(m.id), Number(m.c) || 0); } catch { /* ignore */ }
      const out = [];
      for (const p of rows) {
        if (out.length >= limit) break;
        const chars = matMap.get(Number(p.id));
        if (chars == null) continue;
        out.push({ id: p.id, name: p.name, category: p.category || '', questionCount: Number(p.questionCount || 0), materialChars: chars });
      }
      return { papers: out, total: out.length };
    }
    if (route === 'GET /shenlun/paper') {
      const pid = Number(qs.get('id') || 0);
      if (!pid) throw new Error('缺少 id');
      const paper = tiku.get('SELECT id, name, category, questionCount FROM papers WHERE id = ?', pid);
      if (!paper) return { ok: false, notice: '试卷不存在' };
      const qs2 = tiku.all('SELECT questionId, paperId, chapter, type, content, contentHtml, analysis FROM questions WHERE paperId = ? ORDER BY questionId', pid);
      let blocks = [];
      try { blocks = query.paperMaterials(pid) || []; } catch { blocks = []; }
      const material = blocks.map((b2) => (b2.title ? b2.title + '\n' : '') + (b2.text || '')).join('\n\n');
      const fq = qs2.map((q) => {
        const qmap = (String(q.content || '') + String(q.contentHtml || '') + String(q.analysis || '')).includes('[materialid]') ? materialIndexLocal(q.questionId) : new Map();
        return { ...q, content: fixLocalText(q.content, qmap), contentHtml: fixLocalText(q.contentHtml, qmap), analysis: fixLocalText(q.analysis, qmap) };
      });
      const __matTail = String(material || '').replace(/\s+/g, '');
      const materialIncomplete = !!__matTail && !/[。！？；”"）)】』」…\.!?]$/.test(__matTail);
      return { ok: true, paper: { id: paper.id, name: paper.name, category: paper.category || '', questionCount: Number(paper.questionCount || qs2.length) }, material, materialIncomplete, questions: fq, durationMin: 180 };
    }
    // ===== AI 时政/常识、AI 错因出新题、AI 申论命题（App 本地 AI 直调，localStorage 存 AI 时政） =====
    if (route === 'GET /ai-daily') {
      let items = [];
      try { items = JSON.parse(localStorage.getItem('ai_daily_v1') || '[]') || []; } catch { items = []; }
      const kind = qs.get('kind') || '';
      return { items: kind ? items.filter((x) => x.kind === kind) : items };
    }
    if (route === 'POST /ai-daily/generate') {
      if (!ai || typeof ai.aiDaily !== 'function') return { ok: false, notice: 'AI 未就绪' };
      const r = await ai.aiDaily({ kind: body.kind, topic: body.topic || '' });
      if (!r || !r.ok) return r || { ok: false, notice: '生成失败' };
      let items = [];
      try { items = JSON.parse(localStorage.getItem('ai_daily_v1') || '[]') || []; } catch { items = []; }
      const it = { id: Date.now(), ...r.item, created_at: new Date().toISOString().slice(0, 16).replace('T', ' ') };
      items.unshift(it);
      try { localStorage.setItem('ai_daily_v1', JSON.stringify(items.slice(0, 60))); } catch { /* ignore */ }
      return { ok: true, item: it };
    }
    if (route === 'POST /ai/reason-drill') {
      if (!ai || typeof ai.reasonDrill !== 'function') return { ok: false, notice: 'AI 未就绪' };
      const r = await ai.reasonDrill({ reason: body.reason || '审题错', n: Number(body.n || 3) });
      if (!r || !r.ok) return r || { ok: false, notice: '生成失败' };
      const batchId = String(Date.now());
      const reason = r.reason || body.reason || '审题错';
      const qsWithId = (r.questions || []).map((q, i) => ({ ...q, qid: 'aipt-' + batchId + '-' + i }));
      const rec = { batchId, point: reason, kind: 'reason', created_at: new Date().toISOString().slice(0, 16).replace('T', ' '), questions: qsWithId };
      let list = []; try { list = JSON.parse(localStorage.getItem('ai_point_batches_v1') || '[]') || []; } catch { list = []; }
      list.unshift(rec);
      try { localStorage.setItem('ai_point_batches_v1', JSON.stringify(list.slice(0, 30))); } catch { /* ignore */ }
      return { ok: true, reason, batchId, questions: qsWithId };
    }
    if (route === 'POST /ai/similar-drill') {
      if (!ai || typeof ai._ask !== 'function') return { ok: false, notice: 'AI 未就绪' };
      const ids = (Array.isArray(body.ids) ? body.ids : []).map(String);
      const n = Math.min(Math.max(Number(body.n || 3), 1), 5);
      let listB = []; try { listB = JSON.parse(localStorage.getItem('ai_point_batches_v1') || '[]') || []; } catch { listB = []; }
      const src = [];
      for (const b2 of listB) for (const q of (b2.questions || [])) if (ids.includes(String(q.qid))) src.push({ ...q, point: b2.point || '' });
      if (!src.length) return { ok: false, notice: '这些 AI 错题已不在题池里（可能被删除）' };
      const points = [...new Set(src.map((x) => String(x.point || '').trim()).filter(Boolean))].slice(0, 4);
      const stems = src.slice(0, 8).map((x) => '· ' + String(x.prompt || '').replace(/\s+/g, ' ').slice(0, 70));
      const prompt = `你是行测资料分析命题人。学员刚做错了下面这些 AI 练习题，请针对【相同的考点/错因】再出 ${n} 道**新的**资料分析单选题，帮助他巩固。

【涉及考点】${points.join('、') || '资料分析'}
【做错的题干（不要重复，换情境/换数字）】
${stems.join('\n') || '（无）'}

【硬性要求】
1. 每题必须考【相同的考点/错因】（${points.join('、') || '资料分析'}），但题干情境、数据、问法都要换新，不得与上面错题重复；
2. 每题自带一段简短材料（100-220 字）；材料数据必须是真实公开统计（优先 2023-2025 年《国民经济和社会发展统计公报》等权威数据）；不确定的数字不要编；
3. 4 个选项只有 1 个正确；answer_index 是 0 开始的索引；必须自己算一遍，确保选项数值与 answer_index 一致；
4. analysis ≤120 字：写清列式/估算、得数，并点出陷阱；
5. 选项文本不要带「A.」等前缀；
6. 严格只输出 JSON 数组，不要解释、不要 markdown：
[{"material":"…","prompt":"…","options":["…","…","…","…"],"answer_index":0,"analysis":"…"}]`;
      const r = await ai._ask('xingce-proposer', prompt);
      if (r && r.error) return { ok: false, notice: r.error };
      const ss = String((r && r.content) || '');
      const a0 = ss.indexOf('['), b0 = ss.lastIndexOf(']');
      let list = null; if (a0 >= 0 && b0 > a0) { try { list = JSON.parse(ss.slice(a0, b0 + 1)); } catch { list = null; } }
      if (!Array.isArray(list) || !list.length) return { ok: false, notice: 'AI 返回格式无法解析，请重试' };
      const stripOpt = (o) => String(o ?? '').trim().replace(/^\s*[A-H]\s*[\.．、:：\)）]\s*/, '').trim();
      const questions = list.slice(0, n).map((x) => {
        const options = (Array.isArray(x.options) ? x.options : []).map(stripOpt).filter(Boolean).slice(0, 4);
        let ai2 = Number.isFinite(Number(x.answer_index)) ? Number(x.answer_index) : -1;
        return { material: String(x.material || '').trim(), prompt: String(x.prompt || '').trim(), options, answerIndex: ai2, analysis: String(x.analysis || '').trim() };
      }).filter((q) => q.prompt && q.options.length >= 2 && q.answerIndex >= 0 && q.answerIndex < q.options.length);
      if (!questions.length) return { ok: false, notice: '生成结果不完整，请重试' };
      const batchId = String(Date.now());
      const pointLabel = points.join(' / ').slice(0, 40) || '同类题';
      const qsWithId = questions.map((q, i) => ({ ...q, qid: 'aipt-' + batchId + '-' + i }));
      const rec = { batchId, point: pointLabel, kind: 'similar', created_at: new Date().toISOString().slice(0, 16).replace('T', ' '), questions: qsWithId };
      listB.unshift(rec);
      try { localStorage.setItem('ai_point_batches_v1', JSON.stringify(listB.slice(0, 30))); } catch { /* ignore */ }
      return { ok: true, point: pointLabel, batchId, questions: qsWithId };
    }
    if (route === 'POST /shenlun/ai-paper') {
      if (!ai || typeof ai.shenlunAiPaper !== 'function') return { ok: false, notice: 'AI 未就绪' };
      const r = await ai.shenlunAiPaper({ topic: body.topic || '' });
      if (r && r.ok && r.paper) {
        let list = []; try { list = JSON.parse(localStorage.getItem('ai_shenlun_papers_v1') || '[]') || []; } catch { list = []; }
        const id = Date.now();
        list.unshift({ id, ...r.paper, created_at: new Date().toISOString().slice(0, 16).replace('T', ' ') });
        try { localStorage.setItem('ai_shenlun_papers_v1', JSON.stringify(list.slice(0, 60))); } catch { /* ignore */ }
        return { ok: true, paper: { id, ...r.paper } };
      }
      return r || { ok: false, notice: '生成失败' };
    }
    if (route === 'GET /shenlun/ai-papers') {
      let list = []; try { list = JSON.parse(localStorage.getItem('ai_shenlun_papers_v1') || '[]') || []; } catch { list = []; }
      return { papers: list.map((p2) => ({ id: p2.id, title: p2.title, topic: p2.topic || '', questionCount: (p2.questions || []).length, materialChars: (p2.materials || []).reduce((s, m) => s + String(m.text || '').length, 0), created_at: p2.created_at || '' })) };
    }
    if (route === 'GET /shenlun/ai-paper') {
      let list = []; try { list = JSON.parse(localStorage.getItem('ai_shenlun_papers_v1') || '[]') || []; } catch { list = []; }
      const id = Number(qs.get('id') || 0);
      const p2 = list.find((x) => Number(x.id) === id);
      if (!p2) return { ok: false, notice: '试卷不存在' };
      return { ok: true, paper: p2 };
    }
    if (route === 'DELETE /shenlun/ai-paper') {
      let list = []; try { list = JSON.parse(localStorage.getItem('ai_shenlun_papers_v1') || '[]') || []; } catch { list = []; }
      const id = Number(qs.get('id') || 0);
      try { localStorage.setItem('ai_shenlun_papers_v1', JSON.stringify(list.filter((x) => Number(x.id) !== id))); } catch { /* ignore */ }
      return { ok: true };
    }
    // 考点热力图 · AI 出题（App 本地 AI，不联网搜索）；生成后存 localStorage（我的 AI 考点新题）
    if (route === 'POST /distill/ai-practice') {
      if (!ai || typeof ai.pointPractice !== 'function') return { ok: false, notice: 'AI 未就绪' };
      const r = await ai.pointPractice({ point: body.point || '综合分析', n: Number(body.n || 3) });
      if (!r || !r.ok) return r || { ok: false, notice: '生成失败' };
      const batchId = String(Date.now());
      const qsWithId = (r.questions || []).map((q, i) => ({ ...q, qid: 'aipt-' + batchId + '-' + i }));
      const rec = { batchId, point: r.point || body.point || '', kind: 'point', created_at: new Date().toISOString().slice(0, 16).replace('T', ' '), source_title: (r.source && r.source.title) || '', questions: qsWithId };
      let list = []; try { list = JSON.parse(localStorage.getItem('ai_point_batches_v1') || '[]') || []; } catch { list = []; }
      list.unshift(rec);
      try { localStorage.setItem('ai_point_batches_v1', JSON.stringify(list.slice(0, 30))); } catch { /* ignore */ }
      return { ok: true, point: rec.point, batchId, source: r.source, questions: qsWithId };
    }
    if (route === 'GET /distill/ai-practice/list') {
      let list = []; try { list = JSON.parse(localStorage.getItem('ai_point_batches_v1') || '[]') || []; } catch { list = []; }
      return { batches: list.map((b2) => ({ batchId: b2.batchId, point: b2.point || '', kind: b2.kind || 'point', n: (b2.questions || []).length, created_at: b2.created_at || '', source_title: b2.source_title || '' })) };
    }
    if (route === 'GET /distill/ai-practice/batch') {
      let list = []; try { list = JSON.parse(localStorage.getItem('ai_point_batches_v1') || '[]') || []; } catch { list = []; }
      const b2 = list.find((x) => String(x.batchId) === String(qs.get('batchId') || ''));
      if (!b2) return { ok: false, notice: '这套题不存在' };
      return { ok: true, batchId: b2.batchId, point: b2.point || '', kind: b2.kind || 'point', questions: b2.questions || [] };
    }
    if (route === 'DELETE /distill/ai-practice/batch') {
      let list = []; try { list = JSON.parse(localStorage.getItem('ai_point_batches_v1') || '[]') || []; } catch { list = []; }
      try { localStorage.setItem('ai_point_batches_v1', JSON.stringify(list.filter((x) => String(x.batchId) !== String(qs.get('batchId') || '')))); } catch { /* ignore */ }
      return { ok: true };
    }

    // ===== 考点一页纸（非资料分析，AI 生成）：存 localStorage =====
    if (route === 'DELETE /ai-daily') {
      const id = Number(qs.get('id') || 0);
      let items = []; try { items = JSON.parse(localStorage.getItem('ai_daily_v1') || '[]') || []; } catch { items = []; }
      try { localStorage.setItem('ai_daily_v1', JSON.stringify(items.filter((x) => Number(x.id) !== id))); } catch { /* ignore */ }
      return { ok: true };
    }
    if (route === 'GET /distill/ai-cards') {
      const mod = String(qs.get('module') || '').trim();
      let map = {}; try { map = JSON.parse(localStorage.getItem('ai_cards_v1') || '{}') || {}; } catch { map = {}; }
      return { module: mod, cards: map[mod] || [] };
    }
    if (route === 'POST /distill/ai-cards') {
      if (!ai || typeof ai.onePage !== 'function') return { ok: false, notice: 'AI 未就绪' };
      const r = await ai.onePage({ module: body.module });
      if (!r || !r.ok) return r || { ok: false, notice: '生成失败' };
      let map = {}; try { map = JSON.parse(localStorage.getItem('ai_cards_v1') || '{}') || {}; } catch { map = {}; }
      map[body.module] = r.cards;
      try { localStorage.setItem('ai_cards_v1', JSON.stringify(map)); } catch { /* ignore */ }
      return r;
    }
    // 搜题（本地）：题干 LIKE（tiku 适配器）
    if (route === 'GET /search') {
      const q = String(qs.get('q') || '').trim();
      if (!q) return { q: '', total: 0, list: [] };
      const like = '%' + q.replace(/[\\%_]/g, (m) => '\\' + m) + '%';
      const rows = tiku.all("SELECT q.questionId AS id, q.paperId, q.chapter, q.type, q.content, p.name AS paperName, p.subjectName AS subject FROM questions q JOIN papers p ON p.id = q.paperId WHERE q.content LIKE ? ESCAPE '\\' LIMIT 30", like);
      return { q, total: rows.length, list: rows };
    }
    // 考点热力图（本地）：优先 IndexedDB 蒸馏结果；空则读打包快照 app-assets/distill-stats.json
    if (route === 'GET /distill/stats') {
      const subject = String(qs.get('subject') || '公务员·行测');
      let rows = [];
      try { rows = await store.getAll('question_distill'); } catch { rows = []; }
      if (!rows.length) {
        try {
          const snap = await fetch('app-assets/distill-stats.json', { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : null));
          if (snap && Array.isArray(snap.points) && snap.points.length) return { ...snap, source: 'snapshot' };
        } catch { /* 快照不存在时继续返回空 */ }
        return { subject, category: '资料分析', total: 0, distilled: 0, doubt: 0, points: [], notice: '暂无考点数据：请先完成全量蒸馏或导入备份' };
      }
      const mine = new Map();
      try {
        const recs = await store.getAll('records');
        const byId = new Map(rows.map((x) => [String(x.question_id), x.point_l3]));
        for (const r of recs) {
          const pt = byId.get(String(r.question_id));
          if (!pt) continue;
          const m = mine.get(pt) || { attempts: 0, correct: 0 };
          m.attempts++;
          if (r.is_correct === 1 || r.is_correct === true || r.correct === true) m.correct++;
          mine.set(pt, m);
        }
      } catch { /* 忽略 */ }
      const map = new Map();
      for (const x of rows) {
        if (x.subject && x.subject !== subject) continue;
        const pt = String(x.point_l3 || '').trim();
        if (!pt) continue;
        const m = map.get(pt) || { point: pt, n: 0, doubt: 0 };
        m.n++;
        if (String(x.doubt || '').trim()) m.doubt++;
        map.set(pt, m);
      }
      const points = [...map.values()].map((x) => {
        const m = mine.get(x.point) || { attempts: 0, correct: 0 };
        return { ...x, attempts: m.attempts, correct: m.correct, rate: m.attempts ? Math.round((m.correct / m.attempts) * 100) : null };
      }).sort((a, b) => b.n - a.n);
      const distilled = points.reduce((a, x) => a + x.n, 0);
      return { subject, category: '资料分析', total: 0, distilled, doubt: points.reduce((a, x) => a + x.doubt, 0), points, source: 'idb' };
    }

    if (route === 'GET /tags') {
      // 旧版题库（无 question_tags 表）时优雅降级：返回空数组，前端据此提示更新
      try {
        const subject = String(qs.get('subject') || '').trim();
        const rows = subject
          ? await tiku.all('SELECT tag, COUNT(*) n FROM question_tags WHERE question_id IN (SELECT q.questionId FROM questions q JOIN papers p ON p.id = q.paperId WHERE p.subjectName = ?) GROUP BY tag ORDER BY n DESC', subject)
          : await tiku.all('SELECT tag, COUNT(*) n FROM question_tags GROUP BY tag ORDER BY n DESC');
        return rows.map((r) => ({ tag: r.tag, n: r.n }));
      } catch { return []; }
    }

    // 判分（自定义）：复用 checkAnswer，写 records（subject=自定义，chapter=批次名）
    if (route === 'POST /custom/check') {
      const cid = Number(String(body.questionId || '').replace(/^custom-/, ''));
      if (!cid) throw new Error('缺少 questionId');
      const all = await store.getAll('custom_questions');
      const r = all.find((x) => Number(x.id) === cid);
      if (!r) throw new Error('题目不存在');
      const fq = { content: r.prompt, material: r.material || '', options: r.options || [], answer: r.answer || '', answerIndex: r.answer_index ?? -1, analysis: r.analysis || '', type: 'custom' };
      const result = checkAnswer(fq, body.selected);
      const batches = await store.getAll('custom_batches');
      const bb = batches.find((x) => Number(x.id) === Number(body.batchId || 0));
      const subject = (bb && String(bb.subject || '').trim()) || '自定义';
      await records.addRecord({ questionId: body.questionId, subject, chapter: body.chapter || '', type: 'custom', selected: Array.isArray(body.selected) ? body.selected : (body.selected == null ? [] : [body.selected]), correct: result.ok, costMs: 0 });
      return result;
    }

    throw new Error(`本地模式未实现：${method} /${rest}`);
  };
}
