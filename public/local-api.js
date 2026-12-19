/**
 * public/local-api.js — App 版离线数据层（阶段 2 交付）
 *
 * 在浏览器/WebView 中提供与 server.mjs 等价的查询/记录接口：
 *   查询面  —— 复用 lib/local-queries.mjs（SQL 与 server 逐字段对齐，本文件仅注入引擎适配器）
 *   记录面  —— 收藏/做题记录/错题本/统计（存储适配器；IndexedDB 实现在阶段 3，本文件定义接口 + 纯函数聚合）
 *   图片    —— images.db 公式图查询 + 真图形缓存接口
 *
 * 引擎适配器（调用方按运行环境注入其一）：
 *   - node：node:sqlite（开发/测试，见 test-local-api.mjs）
 *   - App：CapacitorSQLite 插件（阶段 5）
 *   - 浏览器调试：sql.js + gz 资源
 * 记录存储适配器（阶段 3 提供 IndexedDB 实现）：
 *   store.getAll(kind) / store.put(kind, row) / store.deleteBy(kind, key, value)
 *   kind ∈ 'records' | 'favorites'
 */

import { createLocalApi, classifySource, SOURCE_GROUPS, sourceGroupName } from './lib/local-queries.js';
import { createIdbStore } from './idb-store.js';

// ---------- 展示工具 ----------
/** App 端时间戳 → 'YYYY-MM-DD HH:mm'（与 server 端 SQLite datetime 字符串展示一致；非时间戳原样返回） */
function fmtDT(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  if (isNaN(d.getTime())) return String(ts);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

// ---------- 来源归档（与 server classifySource 同构，双端同步维护） ----------
/** 题目来源分类：内置题查 tiku（questions JOIN papers），custom- 前缀题直接归「自定义题库」 */
function classifyLocal(store, tiku, questionId) {
  return classifySource(questionId, {
    question(id) {
      return tiku.get(
        'SELECT q.paperId, q.chapter, p.subjectName FROM questions q JOIN papers p ON p.id = q.paperId WHERE q.questionId = ? LIMIT 1',
        id
      ) || null;
    },
  });
}

/** 分组总览组装（与 server buildSourceGroups 同构）：固定 5 大模块 + 未分类（仅 >0 时） */
const isWrongRec = (r) => r.is_correct === 0 || r.is_correct === false || r.is_correct === '0';
function recGroupKey(r) {
  if (r.group_key) return r.group_key;
  const s = String(r.subject || '');
  return SOURCE_GROUPS.some((g) => g.key !== '' && g.key !== 'custom' && g.key === s) ? s : '';
}
function buildLocalGroups(rows) {
  const totals = new Map();
  const subs = new Map();
  for (const r of rows) {
    const g = recGroupKey(r);
    const s = r.sub_key || '';
    totals.set(g, (totals.get(g) || 0) + 1);
    if (!subs.has(g)) subs.set(g, new Map());
    subs.get(g).set(s, (subs.get(g).get(s) || 0) + 1);
  }
  const list = SOURCE_GROUPS.filter((g) => g.key !== '').map(({ key, name }) => {
    const sm = subs.get(key) || new Map();
    return {
      key, name, count: totals.get(key) || 0,
      subs: [...sm.entries()].map(([k, c]) => ({ key: k, name: k || '未分类', count: c })).sort((a, b) => b.count - a.count),
    };
  });
  const unclassified = totals.get('') || 0;
  if (unclassified > 0) list.push({ key: '', name: '未分类', count: unclassified, subs: [] });
  return list;
}

// ---------- 统计聚合（纯函数，可单测） ----------
/**
 * 由本地做题记录聚合统计。
 * @param {Array} records [{ question_id, subject, chapter, is_correct }]
 * @param {object} tiku 题库引擎（聚合申论/综应索引子项 done 时需查 question_categories）
 * @returns {{ doneBySubject: Map, chapterStats: Map, subStats: Map, catStats: Map }}
 */
export function aggregateStats(records, tiku) {
  const doneBySubject = new Map();
  const chapterStats = new Map();
  const subStats = new Map();
  const catStats = new Map();
  const seenCorrect = new Set();
  for (const r of records) {
    if (!r.subject) continue;
    if (r.is_correct) {
      const k = `${r.subject}|${r.question_id}`;
      if (!seenCorrect.has(k)) { seenCorrect.add(k); doneBySubject.set(r.subject, (doneBySubject.get(r.subject) || 0) + 1); }
    }
    if (r.chapter) {
      if (!chapterStats.has(r.subject)) chapterStats.set(r.subject, new Map());
      const cs = chapterStats.get(r.subject);
      const cur = cs.get(r.chapter) || { c: 0, ok: 0 };
      cur.c += 1;
      if (r.is_correct) cur.ok += 1;
      cs.set(r.chapter, cur);
    }
  }
  // 索引子项统计（question_categories 一次批量查询，同时喂两个口径）：
  //   subStats —— 答对记录数（申论/综应树 done；原口径：按题去重）
  //   catStats —— 全部记录数/答对数 {c, ok}（行测/职测树 done，与 chapterStats 同口径）
  if (tiku && records.length) {
    const correctIds = records.filter((r) => r.is_correct && r.question_id != null).map((r) => r.question_id);
    const subjOf = new Map(records.filter((r) => r.is_correct).map((r) => [r.question_id, r.subject]));
    const recsById = new Map();
    for (const r of records) {
      if (r.question_id == null || !r.subject) continue;
      if (!recsById.has(r.question_id)) recsById.set(r.question_id, []);
      recsById.get(r.question_id).push(r);
    }
    const ids = [...new Set([...correctIds, ...recsById.keys()])];
    for (let i = 0; i < ids.length; i += 500) {
      const chunk = ids.slice(i, i + 500);
      const rows = tiku.all(
        `SELECT question_id, subject, category, sub FROM question_categories WHERE question_id IN (${chunk.map(() => '?').join(',')})`,
        ...chunk
      );
      for (const qc of rows) {
        if (subjOf.has(qc.question_id)) {
          const subject = subjOf.get(qc.question_id);
          if (!subject) continue;
          if (!subStats.has(subject)) subStats.set(subject, new Map());
          const m = subStats.get(subject);
          m.set(`${qc.category}|${qc.sub}`, (m.get(`${qc.category}|${qc.sub}`) || 0) + 1);
        }
        for (const rec of recsById.get(qc.question_id) || []) {
          if (!catStats.has(rec.subject)) catStats.set(rec.subject, new Map());
          const m = catStats.get(rec.subject);
          const key = `${qc.category}|${qc.sub}`;
          const cur = m.get(key) || { c: 0, ok: 0 };
          cur.c += 1;
          if (rec.is_correct === 1) cur.ok += 1;
          m.set(key, cur);
        }
      }
    }
  }
  return { doneBySubject, chapterStats, subStats, catStats };
}

// ---------- 记录层（存储适配器接口） ----------
export function createRecordsApi(store, tiku, onChanged) {
  return {
    /** 收藏列表（与 /api/favorites GET 同构：{list,total,offset,limit,hasMore}；group/sub 按来源归档过滤） */
    async favorites({ limit = 50, offset = 0, group, sub } = {}) {
      let rows = await store.getAll('favorites');
      if (group !== undefined) rows = rows.filter((r) => recGroupKey(r) === group);
      if (sub) rows = rows.filter((r) => (r.sub_key || '') === sub);
      rows.sort((a, b) => (b.created_at || 0) - (a.created_at || 0));
      const total = rows.length;
      const page = rows.slice(offset, offset + limit);
      const list = [];
      for (const r of page) {
        // 自定义题：题面从 IndexedDB 取
        let content = null; let type = null;
        if (String(r.question_id).startsWith('custom-')) {
          const all = await store.getAll('custom_questions');
          const cr = all.find((x) => Number(x.id) === Number(String(r.question_id).replace(/^custom-/, '')));
          if (cr) { content = cr.prompt + ((cr.images || []).length ? ' [图]' : ''); type = 'custom'; }
        } else {
          const q = tiku.get('SELECT content, contentHtml, type FROM questions WHERE questionId = ? LIMIT 1', r.question_id);
          content = q?.content ? q.content.slice(0, 80) : (q?.contentHtml ? '（图片题）' : null);
          type = q?.type ?? null;
        }
        list.push({
          questionId: r.question_id,
          subject: r.subject || '',
          chapter: r.chapter || '',
          time: fmtDT(r.created_at),
          content: content ? String(content).slice(0, 80) : null,
          type,
        });
      }
      return { list, total, offset, limit, hasMore: offset + list.length < total };
    },
    /** 收藏添加/取消（与 /api/favorites POST/DELETE 同构；添加时即归档来源） */
    async toggleFavorite(questionId, { subject = '', chapter = '' } = {}) {
      if (questionId == null) throw new Error('缺少 questionId');
      const existing = await store.getAll('favorites');
      const found = existing.some((f) => f.question_id === questionId);
      if (found) await store.deleteBy('favorites', 'question_id', questionId);
      else {
        const cls = classifyLocal(store, tiku, questionId);
        await store.put('favorites', { question_id: questionId, subject, chapter, group_key: cls.groupKey, sub_key: cls.subKey, created_at: Date.now() });
      }
      return { ok: true };
    },
    /** 收藏状态（App 启动时批量预载） */
    async favoriteIds() {
      const rows = await store.getAll('favorites');
      return new Set(rows.map((r) => r.question_id));
    },
    /** 笔记列表（与 /api/notes GET 同构：{list,total,offset,limit,hasMore}；按更新/创建时间倒序；qid 指定时查单条；group/sub 按来源归档过滤） */
    async notes({ limit = 50, offset = 0, qid, group, sub } = {}) {
      let rows = await store.getAll('notes');
      if (qid != null) rows = rows.filter((r) => String(r.question_id) === String(qid));
      if (group !== undefined) rows = rows.filter((r) => recGroupKey(r) === group);
      if (sub) rows = rows.filter((r) => (r.sub_key || '') === sub);
      rows.sort((a, b) => (b.updated_at || b.created_at || 0) - (a.updated_at || a.created_at || 0));
      const total = rows.length;
      const page = rows.slice(offset, offset + limit);
      const list = [];
      for (const r of page) {
        let content = null; let type = null;
        if (String(r.question_id).startsWith('custom-')) {
          const all = await store.getAll('custom_questions');
          const cr = all.find((x) => Number(x.id) === Number(String(r.question_id).replace(/^custom-/, '')));
          if (cr) { content = cr.prompt + ((cr.images || []).length ? ' [图]' : ''); type = 'custom'; }
        } else {
          const q = tiku.get('SELECT content, contentHtml, type FROM questions WHERE questionId = ? LIMIT 1', r.question_id);
          content = q?.content ? q.content.slice(0, 80) : (q?.contentHtml ? '（图片题）' : null);
          type = q?.type ?? null;
        }
        list.push({
          questionId: r.question_id,
          subject: r.subject || '',
          chapter: r.chapter || '',
          note: r.note || '',
          time: fmtDT(r.updated_at || r.created_at),
          content: content ? String(content).slice(0, 80) : null,
          type,
        });
      }
      return { list, total, offset, limit, hasMore: offset + list.length < total };
    },
    /** 笔记添加/修改（与 /api/notes POST 同构；一题一笔记：已存在则更新 note+updated_at；新笔记即归档来源） */
    async upsertNote(questionId, { subject = '', chapter = '', note = '' } = {}) {
      if (questionId == null) throw new Error('缺少 questionId');
      note = String(note || '').trim().slice(0, 500);
      if (!note) throw new Error('笔记内容不能为空');
      const existing = await store.getAll('notes');
      const found = existing.find((f) => String(f.question_id) === String(questionId));
      const now = Date.now();
      if (found) {
        await store.put('notes', { ...found, note, subject, chapter, updated_at: now });
      } else {
        const cls = classifyLocal(store, tiku, questionId);
        await store.put('notes', { question_id: questionId, subject, chapter, note, group_key: cls.groupKey, sub_key: cls.subKey, created_at: now, updated_at: now });
      }
      return { ok: true };
    },
    /** 笔记删除（与 /api/notes DELETE 同构） */
    async deleteNote(questionId) {
      if (questionId == null) throw new Error('缺少 questionId');
      await store.deleteBy('notes', 'question_id', questionId);
      return { ok: true };
    },
    /** 笔记题 id 集合（App 启动时批量预载，供做题页「查看笔记/添加笔记」状态切换） */
    async noteIds() {
      const rows = await store.getAll('notes');
      return new Set(rows.map((r) => String(r.question_id)));
    },
    /** 提交做题记录（与 /api/records POST 同构；同卷同题同日去重，重复则更新；写入即按题目真实来源归档） */
    async addRecord({ questionId, subject, chapter, type, selected, correct, costMs, paperId, confidence }) {
      if (questionId == null) throw new Error('缺少 questionId');
      const now = Date.now();
      // 按本地时区（中国 UTC+8）取当天零点：UTC 零点会在上午 8 点前把记录归到前一天，
      // 导致“每天去重”失效与每日统计错位。
      const d = new Date(now);
      const dayStart = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
      // 同日去重只针对非错题记录（正确/主观题记录）；错题记录不参与去重——错题保护：
      // 当天做对不覆盖错题记录（需累计 3 个日期做对才自动移除），做错记录始终保留
      const existing = (await store.getAll('records')).filter(
        (r) => r.question_id === questionId && r.paper_id === (paperId ?? null) && r.created_at >= dayStart && !isWrongRec(r)
      );
      // 主观题（申论/综应，correct=null）is_correct 存 NULL（与 server 同构）：不计入错题本
      const cls = classifyLocal(store, tiku, questionId);
      const row = { question_id: questionId, paper_id: paperId ?? cls.paperId ?? null, subject: subject || '', chapter: chapter || '', question_type: type ?? null, selected: selected ?? null, is_correct: correct == null ? null : (correct ? 1 : 0), cost_ms: costMs ?? null, group_key: cls.groupKey, sub_key: cls.subKey, confidence: String(confidence || ''), created_at: now };
      if (existing.length) await store.deleteBy('records', 'id', existing[0].id);
      await store.put('records', row);
      // 错题自动移除：客观题累计做对 3 次（按不同日期计，与 server 口径一致）→ 删除该题错题记录，正确记录与统计保留
      // 只针对行测/职测客观题（错题本收录范围）；主观题（correct=null）不参与
      if (correct === true) {
        const all = await store.getAll('records');
        const okDays = new Set(
          all.filter((r) => r.question_id === questionId && (r.is_correct === 1 || r.is_correct === true))
            .map((r) => new Date(r.created_at).toDateString())
        );
        if (okDays.size >= 3) {
          for (const r of all) {
            if (r.question_id === questionId && isWrongRec(r)) await store.deleteBy('records', 'id', r.id);
          }
        }
      }
      // 提交后刷新统计快照，使首页/章节完成度立即反映本次作答（无需重启 App）
      if (onChanged) await onChanged();
      return { ok: true };
    },
    /** 统计（与 /api/records/stats 同构，聚合本地记录） */
    async stats() {
      const records = await store.getAll('records');
      const agg = aggregateStats(records, tiku);
      const total = records.length;
      const done = new Set(records.filter((r) => r.is_correct).map((r) => `${r.subject}|${r.question_id}`)).size;
      // 错题 = 严格答错（is_correct=0）；主观题（申论/综应 is_correct=null）不计入错题
      const wrong = records.filter(isWrongRec).length;
      return { total, done, wrong };
    },
    /** 错题本（与 /api/records/wrong 同构：答错题去重 + 分页；只收 is_correct=0 的题；group/sub 按来源归档过滤） */
    async wrong({ limit = 50, offset = 0, group, sub, sort, source } = {}) {
      const allRecords = await store.getAll('records');
      let rows = allRecords.filter(isWrongRec);
      // 主观题（申论/综应 is_correct=null）不计入错题本；按来源归档过滤（group='' 表示未分类，undefined=全部）
      if (group !== undefined) rows = rows.filter((r) => recGroupKey(r) === group);
      if (sub) rows = rows.filter((r) => (r.sub_key || '') === sub);
      if (source === 'ai') rows = rows.filter((r) => /^(aipt-|aid-|aip-|ai-)/.test(String(r.question_id || '')));
      rows.sort((a, b) => (b.created_at || 0) - (a.created_at || 0));
      const seen = new Set();
      const uniq = rows.filter((r) => (seen.has(r.question_id) ? false : (seen.add(r.question_id), true)));
      const cntMap = new Map();
      for (const r of rows) cntMap.set(String(r.question_id), (cntMap.get(String(r.question_id)) || 0) + 1);
      if (sort === 'count') uniq.sort((a, b) => (cntMap.get(String(b.question_id)) || 0) - (cntMap.get(String(a.question_id)) || 0) || (b.created_at || 0) - (a.created_at || 0));
      const total = uniq.length;
      const page = uniq.slice(offset, offset + limit);
      // 自定义题内容从 IndexedDB 取（custom- 前缀）
      const customRows = (await store.getAll('custom_questions')).filter((x) => x.prompt);
      const customOf = new Map(customRows.map((x) => [Number(x.id), x]));
      // 性能：题库题批量查（原来每题一次 tiku.get，50 条 = 50 次 WASM 查询，手机上明显卡顿）
      const tikuIds = page.filter((r) => !String(r.question_id).startsWith('custom-')).map((r) => r.question_id);
      const qMap = new Map();
      if (tikuIds.length) {
        try {
          const ph = tikuIds.map(() => '?').join(',');
          const rows2 = tiku.all(`SELECT questionId, content, contentHtml, type FROM questions WHERE questionId IN (${ph})`, ...tikuIds) || [];
          for (const q of rows2) qMap.set(String(q.questionId), q);
        } catch { /* 批量失败则退化为空，不影响列表 */ }
        // 兜底：批量没取到（测试桩只有 get）时逐题查，保持旧行为一致
        if (!qMap.size) {
          for (const id of tikuIds) {
            try {
              const q1 = tiku.get('SELECT content, contentHtml, type FROM questions WHERE questionId = ? LIMIT 1', id);
              if (q1) qMap.set(String(id), q1);
            } catch { /* 跳过 */ }
          }
        }
      }
      // 订正进度：一次扫描全部记录算 okDays（避免逐题过滤）
      const okDaysMap = new Map();
      {
        const days = new Map();
        for (const r of allRecords) {
          if (r.is_correct !== 1) continue;
          const key = String(r.question_id);
          if (!days.has(key)) days.set(key, new Set());
          days.get(key).add(new Date(r.created_at).toDateString());
        }
        for (const [k, s] of days) okDaysMap.set(k, s.size);
      }
      const list = [];
      for (const r of page) {
        let q = null;
        if (String(r.question_id).startsWith('custom-')) {
          const cr = customOf.get(Number(String(r.question_id).replace(/^custom-/, '')));
          if (cr) q = { content: cr.prompt + ((cr.images || []).length ? ' [图]' : ''), type: 'custom' };
        } else if (String(r.question_id).startsWith('aipt-')) {
          try { const bl = (typeof localStorage !== 'undefined' ? JSON.parse(localStorage.getItem('ai_point_batches_v1') || '[]') : []) || []; let hit = null; for (const bb of bl) for (const qq of (bb.questions || [])) if (qq.qid === String(r.question_id)) hit = qq; if (hit) q = { content: hit.prompt || '', type: 1 }; } catch { /* ignore */ }
        } else if (String(r.question_id).startsWith('aid-')) {
          try { const mm = String(r.question_id).match(/^aid-(\d+)-(\d+)$/); if (mm && typeof localStorage !== 'undefined') { const its = JSON.parse(localStorage.getItem('ai_daily_v1') || '[]') || []; const it = its.find((x) => Number(x.id) === Number(mm[1])); const z = it ? (it.quiz || [])[Number(mm[2])] : null; if (z) q = { content: z.question || '', type: 1 }; } } catch { /* ignore */ }
        } else {
          q = qMap.get(String(r.question_id)) || null;
        }
        list.push({
          wrongCount: cntMap.get(String(r.question_id)) || 1,
          id: r.question_id,
          questionId: r.question_id,
          content: q?.content ? q.content.slice(0, 60) : (q?.contentHtml ? '（图片题）' : ''),
          available: !!q,
          answer: Array.isArray(r.selected) ? r.selected.slice().sort((a, b) => a - b).join(',') : (r.selected ?? ''),
          myAnswer: Array.isArray(r.selected) ? r.selected.slice().sort((a, b) => a - b).join(',') : '',
          subject: r.subject || '',
          chapter: r.chapter || '',
          time: fmtDT(r.created_at),
          type: q?.type ?? null,
          okDays: okDaysMap.get(String(r.question_id)) || 0,
        });
      }
      return { list, total, offset, limit, hasMore: offset + list.length < total };
    },
    /** 最近记录（与 /api/records/recent 同构） */
    async recent({ limit = 20 } = {}) {
      const rows = (await store.getAll('records')).sort((a, b) => (b.created_at || 0) - (a.created_at || 0)).slice(0, limit);
      const list = [];
      for (const r of rows) {
        const q = tiku.get('SELECT content, contentHtml, type FROM questions WHERE questionId = ? LIMIT 1', r.question_id);
        list.push({
          questionId: r.question_id,
          subject: r.subject || '',
          chapter: r.chapter || '',
          content: q?.content ? q.content.slice(0, 60) : (q?.contentHtml ? '（图片题）' : null),
          type: q?.type ?? null,
          correct: !!r.is_correct,
          time: fmtDT(r.created_at),
          costMs: r.cost_ms,
        });
      }
      return list;
    },
    /** 来源分组总览（与 /api/records/wrong/groups、/api/favorites/groups、/api/notes/groups 同构）：
     *  target='wrong'|'favorites'|'notes' → [{key,name,count,subs:[...]}] */
    async groups(target) {
      const rows = target === 'wrong'
        ? (await store.getAll('records')).filter(isWrongRec)
        : await store.getAll(target);
      return buildLocalGroups(rows);
    },
    /** 一键整理（与 /api/organize 同构，幂等可重复）：按题目真实来源重算归档列，历史未分类题自动归类 */
    async organize(target) {
      const kind = target === 'wrong' ? 'records' : target;
      if (!['records', 'favorites', 'notes'].includes(kind)) throw new Error('target 应为 wrong / favorites / notes');
      const rows = await store.getAll(kind);
      const groupCount = new Map();
      const updates = [];
      let total = 0;
      for (const r of rows) {
        if (target === 'wrong' && !isWrongRec(r)) continue; // 只整理错题记录
        total++;
        const cls = classifyLocal(store, tiku, r.question_id);
        const gk = cls.groupKey ?? '';
        const sk = cls.subKey ?? '';
        groupCount.set(gk, (groupCount.get(gk) || 0) + 1);
        if (gk !== (r.group_key || '') || sk !== (r.sub_key || '')) {
          updates.push({ ...r, group_key: gk, sub_key: sk });
        }
      }
      for (const u of updates) await store.put(kind, u);
      const groups = [...groupCount.entries()]
        .map(([key, count]) => ({ key, name: sourceGroupName(key), count }))
        .sort((a, b) => SOURCE_GROUPS.findIndex((g) => g.key === a.key) - SOURCE_GROUPS.findIndex((g) => g.key === b.key));
      return { ok: true, target, total, fixed: updates.length, groups };
    },
  };
}

// ---------- 图片层 ----------
/** 公式图查询 + 真图形缓存（images 引擎适配器） */
export function createImagesApi(images) {
  return {
    /** 公式图：按 latex key 取 blob（未命中返回 null） */
    formula(key) {
      if (!key) return null;
      const r = images.get('SELECT mime, blob FROM images WHERE key = ?', key);
      return r ? { mime: r.mime, blob: r.blob } : null;
    },
    /** 题目内图片 URL 改写：contentHtml 中的 formulas URL → /formula/<key>（同源相对路径，SW 可拦截；Capacitor/浏览器通用） */
    rewriteHtml(html) {
      if (!html || !html.includes('<img')) return html;
      return html.replace(/src="https?:\/\/[^"]*formulas\?latex=([^&"]+)(?:&[^"]*)?"/g, (m, key) => `src="/formula/${encodeURIComponent(decodeURIComponent(key))}"`);
    },
  };
}

// ---------- 总入口 ----------
/**
 * 记录读取合并（本地模式性能优化，single-flight）：
 * 进入复习页会同一时刻并发触发 stats / study / reasons / comfort / quadrant / wrong/overview 等只读路由，
 * 原先每个路由都各自 store.getAll('records') 完整翻一遍 IndexedDB，记录一多就明显卡顿。
 * 这里把「同一时刻仍在读取中的 records 请求」合并成一次 IndexedDB 读取，读取结束后立即释放，
 * 不做长期缓存（写入后不可能读到旧数据），并对每次返回做浅拷贝，
 * 避免调用方原地排序影响共享结果（如 recent() 的 .sort()）。
 */
function withRecordsCache(base) {
  let inflight = null;
  const wrapped = Object.create(base);
  wrapped.getAll = (kind) => {
    if (kind !== 'records') return base.getAll(kind);
    if (!inflight) {
      inflight = Promise.resolve().then(() => base.getAll('records'));
      const clear = () => { inflight = null; };
      inflight.then(clear, clear);
    }
    return inflight.then((rows) => rows.slice());
  };
  return wrapped;
}

/**
 * @param {object} opts
 *   opts.tiku     — 题库引擎适配器 {get, all}
 *   opts.practice — q_material_map/q_materials 引擎适配器（可同 tiku）
 *   opts.images   — 图片库引擎适配器（可省略）
 *   opts.store    — 记录存储适配器（阶段 3 提供 IndexedDB 实现）
 * @returns {{ query, records, images, stats }}
 */
export async function initLocalApi(opts) {
  const { tiku, practice = tiku, images = null, store: rawStore } = opts;
  if (!tiku || !rawStore) throw new Error('initLocalApi 需要 tiku 与 store 适配器');
  const store = withRecordsCache(rawStore);
  const records = await store.getAll('records');
  const stats = aggregateStats(records, tiku);
  // 统计快照刷新：答题记录提交后调用（见 records.addRecord 的 onChanged 回调），
  // 原地替换 stats 的三个 Map 属性——local-queries 每次查询都动态读取，无需重启 App 即可刷新完成度。
  async function refreshStats() {
    const fresh = aggregateStats(await store.getAll('records'), tiku);
    stats.doneBySubject = fresh.doneBySubject;
    stats.chapterStats = fresh.chapterStats;
    stats.subStats = fresh.subStats;
    stats.catStats = fresh.catStats;
    return stats;
  }
  const query = createLocalApi(tiku, practice, stats);
  const recordsApi = createRecordsApi(store, tiku, refreshStats);
  const imagesApi = images ? createImagesApi(images) : null;
  return { query, records: recordsApi, images: imagesApi, stats, store };
}

/**
 * 浏览器端入口（阶段 3）：自动使用 IndexedDB 记录存储。
 * 题库引擎需调用方注入（阶段 4 双模式切换时由 app.js 传入 sql.js/CapacitorSQLite 引擎）。
 * @param {object} [opts] 同 initLocalApi，store 可省略（默认 createIdbStore()）
 */
export async function initLocalApiBrowser(opts = {}) {
  const store = opts.store || createIdbStore(opts.storeOpts || {});
  return initLocalApi({ ...opts, store });
}
