/* ===== 考公刷题 · 考场配速 / 全真选卷 / 申论整卷 / AI 时政 / 每日计划 / 诊断历史 =====
 * 2026-12-15 从 app.js 拆出的附加模块（在 app.js 之前加载；函数/变量均为全局，与 app.js 共享）
 */
/* ================= 考场配速 · 计时官（2026-12-15） ================= */
const XINGCE_PACE = [
  ['政治理论', 20, 10], ['常识判断', 15, 8], ['言语理解与表达', 30, 30],
  ['数量关系', 10, 12], ['判断推理', 35, 35], ['资料分析', 20, 25],
];

/** 计算当前配速状态：时间进度 vs 答题进度 + 本模块建议用时 + 本题用时 */
function paceInfo(s) {
  if (!s || !s.timing || !s.timing.limit) return null;
  const qs = s.questions || [];
  const total = qs.length;
  if (!total) return null;
  const limit = s.timing.limit;
  const elapsed = s.timing.elapsed || 0;
  const answered = (s.answers || []).filter((a) => a && a.selected != null).length;
  const cur = qs[s.idx] || {};
  const chap = String(cur.chapter || '').trim();
  const isOfficial = total === 130 && limit === 7200;
  const perQ = limit / total;
  const timeFrac = Math.min(1, elapsed / limit);
  const doneFrac = answered / total;
  let cls = 'pace-ok', status = `✓ 节奏正常：已用 ${Math.round(timeFrac * 100)}% 时间，已答 ${Math.round(doneFrac * 100)}% 题`;
  if (timeFrac - doneFrac > 0.12) { cls = 'pace-behind'; status = `⚠ 落后：已用 ${Math.round(timeFrac * 100)}% 时间，只答了 ${Math.round(doneFrac * 100)}% 题`; }
  else if (doneFrac - timeFrac > 0.12) { cls = 'pace-ahead'; status = `✅ 领先：已用 ${Math.round(timeFrac * 100)}% 时间，已答 ${Math.round(doneFrac * 100)}% 题`; }
  let modText = '';
  if (isOfficial && chap) {
    let before = 0;
    for (const [name, n, min] of XINGCE_PACE) {
      if (name === chap || chap.startsWith(name.slice(0, 2))) { modText = `本模块「${name}」建议 ${min} 分钟（${n} 题）`; break; }
      before += n;
    }
  }
  if (!modText && chap) {
    const modCount = qs.filter((q) => String(q.chapter || '').trim() === chap).length;
    if (modCount) modText = `本模块「${chap}」${modCount} 题 · 建议约 ${Math.max(1, Math.round(limit * modCount / total / 60))} 分钟（按题量比例）`;
  }
  let qTip = '';
  const t0 = cur._t0;
  if (t0) {
    const spent = Math.round((Date.now() - t0) / 1000);
    qTip = spent > perQ * 2.5 ? `⏰ 本题已 ${spent} 秒（平均预算 ${Math.round(perQ)} 秒）——该跳就跳` : `本题 ${spent} 秒 · 平均预算 ${Math.round(perQ)} 秒`;
  }
  return { cls, status, modText, qTip };
}

/** 更新考场配速条（无倒计时/非考试时隐藏） */
function renderPaceLine() {
  const el = $('#pace-line');
  if (!el) return;
  const info = paceInfo(store.state);
  if (!info) { el.style.display = 'none'; return; }
  el.style.display = 'flex';
  el.className = 'pace-line ' + info.cls;
  el.innerHTML = `<span class="pace-status">${esc(info.status)}</span>`
    + (info.modText ? `<span class="pace-mod">${esc(info.modText)}</span>` : '')
    + (info.qTip ? `<span class="pace-q">${esc(info.qTip)}</span>` : '');
}
/** 考点一页纸：每个考点的「怎么想 + 别踩坑」速览（考前扫一遍） */
const CARDS_MODULES = ['资料分析', '言语理解', '判断推理', '数量关系', '常识判断', '申论'];
let kcModule = '资料分析';
let kcAiCache = {};
async function renderKnowledgeCards(skipNav, mod) {
  if (mod) kcModule = mod;
  if (!skipNav) store.navStack.push({ name: 'cards' });
  setView('cards');
  $('#app-title').textContent = '考点一页纸';
  const view = $('#view');
  view.innerHTML = '<div class="spinner"></div>';
  try {
    const tabsHtml = '<div class="rv-tabs" style="flex-wrap:wrap;gap:6px;margin-bottom:8px">' + CARDS_MODULES.map((m) => `<button class="rv-tab ${m === kcModule ? 'active' : ''}" data-m="${esc(m)}">${esc(m)}</button>`).join('') + '</div>';
    let body = '';
    if (kcModule === '资料分析') {
      const d = await api('/api/distill/cards?subject=' + encodeURIComponent('公务员·行测'));
      const cards = (d && d.cards) || [];
      body = cards.length ? cards.map((c) => `
        <div class="card kcard">
          <div class="kcard-head"><b>${esc(c.point)}</b><span class="muted">${c.n} 题</span></div>
          ${(c.rows || []).slice(0, 3).map((r) => `<div class="kcard-row">
            ${r.method ? `<div class="kcard-m"><span class="kcard-tag">怎么想</span>${esc(r.method)}</div>` : ''}
            ${r.trap ? `<div class="kcard-t"><span class="kcard-tag trap">别踩坑</span>${esc(r.trap)}</div>` : ''}
          </div>`).join('')}
        </div>`).join('') : '<div class="empty">还没有资料分析考点数据（等蒸馏跑完或先导入备份）</div>';
    } else {
      let cards = kcAiCache[kcModule];
      if (!cards) { try { const d = await api('/api/distill/ai-cards?module=' + encodeURIComponent(kcModule)); cards = (d && d.cards) || []; } catch { cards = []; } if (cards.length) kcAiCache[kcModule] = cards; }
      if (cards.length) {
        body = cards.map((c) => `<div class="card kcard"><div class="kcard-head"><b>${esc(c.point)}</b></div>${c.method ? `<div class="kcard-row"><div class="kcard-m"><span class="kcard-tag">怎么想</span>${esc(c.method)}</div></div>` : ''}${c.trap ? `<div class="kcard-row"><div class="kcard-t"><span class="kcard-tag trap">别踩坑</span>${esc(c.trap)}</div></div>` : ''}</div>`).join('');
      } else {
        body = `<div class="card"><div class="card-sub">「${esc(kcModule)}」还没有一页纸。让 AI 按高频考点生成 6-8 张卡（方法 + 陷阱）。</div><div class="sl-row" style="margin-top:8px"><button class="btn btn-primary btn-sm" id="kc-gen">${ico('sparkles', 14)} AI 生成「${esc(kcModule)}」一页纸</button></div><div id="kc-gen-status" class="muted" style="font-size:12px;margin-top:6px"></div></div>`;
      }
    }
    view.innerHTML = `<div class="card"><h3>${ico('bookOpen', 16)} 考点一页纸</h3><div class="card-sub">资料分析来自考点蒸馏；其它模块由 AI 按高频考点生成「一句怎么想 + 一个别踩坑」。</div></div>${tabsHtml}${body}`;
    view.querySelectorAll('.rv-tab').forEach((b2) => { b2.onclick = () => renderKnowledgeCards(true, b2.dataset.m); });
    const gen = view.querySelector('#kc-gen');
    if (gen) gen.onclick = async () => {
      gen.disabled = true;
      const st2 = view.querySelector('#kc-gen-status'); if (st2) st2.textContent = 'AI 正在整理（约 30-60 秒）…';
      try {
        const r = await api('/api/distill/ai-cards', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ module: kcModule }) });
        if (r && r.ok) { kcAiCache[kcModule] = r.cards || []; renderKnowledgeCards(true, kcModule); }
        else { if (st2) st2.textContent = '生成失败：' + ((r && r.notice) || '未知'); gen.disabled = false; }
      } catch (e) { if (st2) st2.textContent = '生成失败：' + e.message; gen.disabled = false; }
    };
  } catch (e) { view.innerHTML = '<div class="empty">加载失败：' + esc(e.message) + '</div>'; }
}
/* ================= 全真模考 · 选卷（2026-12-15） ================= */
/** 给自定义题库批次自动打「划分标签」：整卷/模块/年份/题量 */
function batchTags(b) {
  const nm = String((b && b.name) || '');
  const sub = String((b && b.subject) || '');
  const tags = [];
  const all = nm + ' ' + sub;
  if (/模考|模拟卷/.test(nm)) tags.push('整卷');
  if (/行测/.test(all)) tags.push('行测');
  if (/申论/.test(all)) tags.push('申论');
  if (/公基/.test(all)) tags.push('公基');
  if (/职测/.test(all)) tags.push('职测');
  if (/言语/.test(all)) tags.push('言语');
  if (/判断/.test(all)) tags.push('判断');
  if (/数量/.test(all)) tags.push('数量');
  if (/资料/.test(all)) tags.push('资料');
  if (/常识|政治/.test(all)) tags.push('常识');
  const ym = nm.match(/20\d{2}/);
  if (ym) tags.push(ym[0]);
  if (Number(b && b.count) >= 100) tags.push('100+题');
  return [...new Set(tags)];
}

/** 全真模考选卷 sheet：官方卷型 / 自定义题库试卷（带标签筛选） */
async function openMockExamPicker() {
  const overlay = el('div', 'sheet-overlay');
  overlay.innerHTML = `
    <div class="sheet">
      <div class="sheet-head"><b>${ico('hourglass', 16)} 全真模考 · 选一套卷</b><button class="sheet-close">✕</button></div>
      <div class="card-sub">严格模式：不能暂停、不能看解析、倒计时到点自动交卷；答题页有配速条（时间进度 / 本模块建议用时 / 本题用时）。</div>
      <button class="btn btn-primary btn-block" id="mk-official">${ico('target', 15)} 官方卷型 · 行测 130 题 / 120 分钟</button>
      <div class="cfg-group" style="margin-top:12px">自定义题库试卷（<span id="mk-count">…</span> 套）</div>
      <div class="chip-row" id="mk-tags"></div>
      <div id="mk-list" style="max-height:46vh;overflow:auto"></div>
    </div>`;
  document.body.appendChild(overlay);
  const close = () => overlay.remove();
  overlay.querySelector('.sheet-close').onclick = close;
  overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
  overlay.querySelector('#mk-official').onclick = () => { close(); startMockExam(); };
  try {
    const d = await api('/api/custom/batches');
    const batches = (d && d.batches) || [];
    const cnt = overlay.querySelector('#mk-count'); if (cnt) cnt.textContent = String(batches.length);
    if (!batches.length) { overlay.querySelector('#mk-list').innerHTML = '<div class="muted" style="font-size:12.5px;padding:8px 0">自定义题库里还没有试卷。去「题库 → 自定义题库」导入 PDF / Excel / 刷题本后，这里就能选。</div>'; return; }
    const tagged = batches.map((b2) => ({ ...b2, tags: batchTags(b2) }));
    const allTags = [...new Set(tagged.flatMap((b2) => b2.tags))];
    let curTag = '全部';
    const tagsEl = overlay.querySelector('#mk-tags');
    const listEl = overlay.querySelector('#mk-list');
    const draw = () => {
      tagsEl.innerHTML = ['全部', ...allTags].map((t) => `<span class="chip ${t === curTag ? 'on' : ''}" data-tag="${esc(t)}">${esc(t)}</span>`).join('');
      tagsEl.querySelectorAll('.chip').forEach((c) => { c.onclick = () => { curTag = c.dataset.tag; draw(); }; });
      const list = tagged.filter((b2) => curTag === '全部' || b2.tags.includes(curTag));
      listEl.innerHTML = list.map((b2) => {
        const mins = Math.max(10, Math.round(Number(b2.count || 0) * 55 / 60));
        return `<div class="home-act mk-pick" data-id="${b2.id}" data-name="${esc(b2.name || '')}" style="align-items:flex-start">
          <div class="home-act-txt">
            <div class="home-act-title" style="font-size:13.5px;line-height:1.5">${esc(b2.name || '未命名')}</div>
            <div class="home-act-sub">${Number(b2.count || 0)} 题 · 约 ${mins} 分钟 · ${esc(b2.subject || '')}</div>
            <div class="mk-tagline">${b2.tags.map((t) => `<span class="mk-tag">${esc(t)}</span>`).join('')}</div>
          </div></div>`;
      }).join('') || '<div class="muted" style="font-size:12.5px;padding:8px 0">这个标签下没有试卷</div>';
      listEl.querySelectorAll('.mk-pick').forEach((row) => {
        row.onclick = () => { close(); startCustomExam(Number(row.dataset.id), row.dataset.name); };
      });
    };
    draw();
  } catch (e) {
    overlay.querySelector('#mk-list').innerHTML = '<div class="muted">加载自定义题库失败：' + esc(e.message) + '</div>';
  }
}

/** 自定义题库里的试卷 → 全真模考（倒计时 + 配速；题量按 55 秒/题估时） */
async function startCustomExam(batchId, name) {
  try {
    toast('正在准备试卷…');
    const r = await api('/api/custom/practice?batch_id=' + batchId);
    const qs = (r && r.questions) || [];
    if (!qs.length) { toast('该试卷暂无题目'); return; }
    const mins = Math.max(10, Math.round(qs.length * 55 / 60));
    const ok = window.confirm('全真模考：' + (name || '') + '\n\n共 ' + qs.length + ' 题 · 限时 ' + mins + ' 分钟。\n规则：不能暂停、不能看解析、退出即算弃考。\n\n现在开始？');
    if (!ok) return;
    QUIZ_STRICT = true;
    enterQuiz(qs, (r.batch && r.batch.subject) || '自定义', 'quiz', null, null, mins * 60);
  } catch (e) { toast('准备试卷失败：' + e.message); }
}
/* ================= 申论整卷模考（2026-12-15） ================= */
let slExamState = null;
let slExamTimer = null;

/* ============ 申论整卷 · 作答草稿 / 断点续做（2026-12-16） ============ */
const SLE_DRAFT_KEY = 'sle_draft_v2';
let sleDraftTimer = null;
function sleDraftGet() { try { const o = JSON.parse(localStorage.getItem(SLE_DRAFT_KEY) || 'null'); return o && o.v === 1 && Array.isArray(o.questions) && o.questions.length ? o : null; } catch { return null; } }
function sleDraftClear() { try { localStorage.removeItem(SLE_DRAFT_KEY); } catch { /* ignore */ } }
function sleDraftSave() { if (!slExamState || slExamState.submitted) return; try { localStorage.setItem(SLE_DRAFT_KEY, JSON.stringify({ v: 1, savedAt: Date.now(), paper: slExamState.paper, material: slExamState.material, questions: slExamState.questions, answers: slExamState.answers, idx: slExamState.idx, durationMin: slExamState.durationMin, deadline: slExamState.deadline, materialIncomplete: !!slExamState.materialIncomplete })); } catch { /* ignore */ } }
function sleDraftResume() { const d = sleDraftGet(); if (!d) return; slExamState = { paper: d.paper, material: d.material, questions: d.questions, durationMin: d.durationMin || 180, answers: d.answers || {}, idx: d.idx || 0, submitted: false, deadline: d.deadline || (Date.now() + 180 * 60000), materialIncomplete: !!d.materialIncomplete }; renderShenlunExamRoom(); toast('已恢复上次申论整卷作答'); }

function sleStopTimer() { if (slExamTimer) { clearInterval(slExamTimer); slExamTimer = null; } }

/** 申论整卷模考：选卷 → 整卷材料 + 全部题目（含大作文）→ 限时 180 分钟 → 交卷 → 逐题 AI 批改 */
async function renderShenlunExam(skipNav) {
  sleStopTimer();
  if (!skipNav) store.navStack.push({ name: 'shenlun-exam' });
  setView('shenlun-exam');
  $('#app-title').textContent = '申论整卷模考';
  const view = $('#view');
  view.innerHTML = '<div class="spinner"></div>';
  try {
    const d = await api('/api/shenlun/papers?limit=1000');
    const list = (d && d.papers) || [];
    if (!list.length) { view.innerHTML = '<div class="empty">暂无可用申论整卷</div>'; return; }
    view.innerHTML = `<div class="card"><h3>${ico('hourglass', 16)} 申论整卷模考</h3>
      <div class="card-sub">选一套申论真题：整卷材料 + 全部题目（含大作文）· 限时 180 分钟 · 交卷后逐题 AI 批改。题库里共 <b>${list.length}</b> 套申论卷。</div>
      <div class="sl-row" style="margin-top:8px"><button class="btn btn-ghost btn-sm" id="sle-ai">${ico('sparkles', 14)} AI 生成一套申论卷</button><button class="btn btn-ghost btn-sm" id="sle-grades">${ico('clipboard', 14)} 批改记录</button></div>
      <div style="display:flex;gap:8px;margin-top:8px">
        <input class="sl-input" id="sle-q" placeholder="🔍 筛选：年份 / 地区 / 卷名…" style="min-height:0;height:38px;flex:1">
      </div>
      <div class="muted" id="sle-count" style="font-size:12px;margin-top:6px">共 ${list.length} 套</div></div>
      <div id="sle-ai-head"></div>
      <div id="sle-custom-head"></div>
      <div id="sle-list"></div>`;
    try {
      const dr = sleDraftGet();
      if (dr) {
        const left = Math.max(0, Math.round((dr.deadline - Date.now()) / 1000));
        const answered = dr.questions.filter((_, i) => String(dr.answers[i] || '').trim()).length;
        const rc = el('div', 'card sle-resume');
        rc.innerHTML = `<h3>${ico('fileText', 15)} 继续上次申论整卷</h3><div class="li-sub">${esc((dr.paper && dr.paper.name) || '申论整卷')} · 已作答 ${answered}/${dr.questions.length} 题 · ${left > 0 ? '剩余 ' + fmtTime(left) : '已超时'}</div><div class="sl-row" style="margin-top:8px"><button class="btn btn-primary" id="sle-resume-go">继续作答</button><button class="btn btn-ghost" id="sle-resume-del">放弃</button></div>`;
        view.insertBefore(rc, view.firstChild);
        rc.querySelector('#sle-resume-go').onclick = () => sleDraftResume();
        rc.querySelector('#sle-resume-del').onclick = () => { sleDraftClear(); rc.remove(); toast('已放弃上次申论卷草稿'); };
      }
    } catch { /* ignore */ }
    const renderList = (ls) => {
      view.querySelector('#sle-list').innerHTML = ls.length ? ls.map((p) => `
      <div class="home-act sle-pick" data-id="${p.id}" style="align-items:flex-start">
        <div class="home-act-txt">
          <div class="home-act-title" style="font-size:13.5px;line-height:1.5">${esc(p.name)}</div>
          <div class="home-act-sub">${p.questionCount} 题 · 材料 ${p.materialChars} 字 · ${esc(p.category || '')}</div>
        </div>
      </div>`).join('') : '<div class="empty">没有匹配的试卷</div>';
      view.querySelectorAll('.sle-pick').forEach((n) => { n.onclick = () => sleStart(Number(n.dataset.id)); });
    };
    renderList(list);
    const qEl = view.querySelector('#sle-q');
    if (qEl) qEl.oninput = () => {
      const q = qEl.value.trim().toLowerCase();
      const ls = q ? list.filter((p) => ((p.name || '') + ' ' + (p.category || '')).toLowerCase().includes(q)) : list;
      view.querySelector('#sle-count').textContent = '共 ' + list.length + ' 套' + (q ? ' · 筛选出 ' + ls.length + ' 套' : '');
      renderList(ls);
    };
    const aiBtn = view.querySelector('#sle-ai');
    if (aiBtn) aiBtn.onclick = sleGenerateAiPaper;
    const grBtn = view.querySelector('#sle-grades');
    if (grBtn) grBtn.onclick = () => renderShenlunGrades();
    // 我的 AI 申论卷（已保存）
    try {
      const ap = await api('/api/shenlun/ai-papers');
      const aps = (ap && ap.papers) || [];
      if (aps.length) {
        const h2 = view.querySelector('#sle-ai-head');
        h2.innerHTML = `<div class="card"><h3>${ico('sparkles', 15)} 我的 AI 申论卷（${aps.length} 套）</h3>${aps.map((p) => `<div class="home-act sle-ai-pick" data-id="${p.id}" style="align-items:flex-start"><div class="home-act-txt"><div class="home-act-title" style="font-size:13.5px;line-height:1.5">${esc(p.title)}</div><div class="home-act-sub">${p.questionCount} 题 · 材料 ${p.materialChars} 字 · ${esc(p.created_at || '')}</div></div></div>`).join('')}</div>`;
        h2.querySelectorAll('.sle-ai-pick').forEach((x) => { x.onclick = () => sleOpenAiPaper(Number(x.dataset.id)); });
      }
    } catch { /* ignore */ }
    // 自定义题库 · 申论试卷
    try {
      const cb = await api('/api/custom/batches');
      const slBatches = ((cb && cb.batches) || []).filter((b2) => /申论/.test((b2.name || '') + ' ' + (b2.subject || '')));
      if (slBatches.length) {
        const h = view.querySelector('#sle-custom-head');
        h.innerHTML = `<div class="card"><h3>${ico('fileText', 15)} 自定义题库 · 申论试卷</h3>${slBatches.map((b2) => `<div class="home-act sle-custom-pick" data-id="${b2.id}" data-name="${esc(b2.name || '')}" style="align-items:flex-start"><div class="home-act-txt"><div class="home-act-title" style="font-size:13.5px">${esc(b2.name || '')}</div><div class="home-act-sub">${b2.count || 0} 题 · 自定义题库</div></div></div>`).join('')}</div>`;
        h.querySelectorAll('.sle-custom-pick').forEach((x) => { x.onclick = () => sleStartCustom(Number(x.dataset.id), x.dataset.name); });
      }
    } catch { /* 自定义题库不可用时忽略 */ }
  } catch (e) { view.innerHTML = '<div class="empty">加载失败：' + esc(e.message) + '</div>'; }
}

/** 打开已保存的 AI 申论卷 */
async function sleOpenAiPaper(id) {
  try {
    const r = await api('/api/shenlun/ai-paper?id=' + id);
    if (!r || !r.ok) { toast((r && r.notice) || '试卷不存在'); return; }
    const p = r.paper;
    if (p.id) toast('已保存到「我的 AI 申论卷」');
    const material = (p.materials || []).map((m) => (m.title ? m.title + '\n' : '') + m.text).join('\n\n');
    const qs2 = (p.questions || []).map((q) => ({ questionId: null, chapter: q.type || '申论', content: q.stem, contentHtml: '', analysis: '' }));
    if (!qs2.length) { toast('这套卷没有题目'); return; }
    const ok = window.confirm('AI 申论模拟卷：' + p.title + '\n\n' + qs2.length + ' 题 · 材料 ' + material.replace(/\s/g, '').length + ' 字 · 限时 180 分钟。\n现在开始？');
    if (!ok) return;
    slExamState = { paper: { id: 'ai-' + Date.now(), name: p.title }, material, questions: qs2, durationMin: 180, answers: {}, idx: 0, submitted: false, deadline: Date.now() + 180 * 60000, materialIncomplete: false };
    sleDraftSave();
    renderShenlunExamRoom();
  } catch (e) { toast('加载 AI 卷失败：' + e.message); }
}

async function sleStart(paperId) {
  try {
    toast('正在准备整卷…');
    const r = await api('/api/shenlun/paper?id=' + paperId);
    if (!r || !r.ok) { toast((r && r.notice) || '加载失败'); return; }
    const mins = r.durationMin || 180;
    const ok = window.confirm('申论整卷模考：' + r.paper.name + '\n\n' + r.questions.length + ' 题 · 限时 ' + mins + ' 分钟。\n交卷后可逐题 AI 批改；中途退出会自动保存草稿，可回来继续。\n\n现在开始？');
    if (!ok) return;
    slExamState = { paper: r.paper, material: r.material || '', questions: r.questions || [], durationMin: mins, answers: {}, idx: 0, submitted: false, deadline: Date.now() + mins * 60000, materialIncomplete: !!r.materialIncomplete };
    sleDraftSave();
    renderShenlunExamRoom();
  } catch (e) { toast('准备失败：' + e.message); }
}

function sleSaveAnswers() {
  const ta = document.querySelector('#sle-input');
  if (ta && slExamState) slExamState.answers[slExamState.idx] = ta.value;
  sleDraftSave();
}

function renderShenlunExamRoom() {
  const st = slExamState;
  if (!st) { renderShenlunExam(true); return; }
  const view = $('#view');
  $('#app-title').textContent = '申论整卷 · 答题中';
  view.innerHTML = '';
  view.appendChild(el('div', 'sle-bar', `<span class="timer-ico">${ico('hourglass', 15)}</span> <b id="sle-timer">--:--</b> <span class="muted">${esc(st.paper.name)} · 共 ${st.questions.length} 题</span>`));
  const matCard = el('div', 'card sle-matcard');
  matCard.innerHTML = `<h3>${ico('bookOpen', 16)} 给定材料 <span class="muted">${String(st.material || '').replace(/\s/g, '').length} 字</span></h3>
    <div class="sle-mat" id="sle-mat">${esc(st.material || '（本卷材料缺失）')}</div>
    ${st.materialIncomplete ? `<div class="sle-warn">⚠️ 本卷材料在题库源数据里到此截断（末尾不完整）；不影响作答，如需完整材料请对照原卷。</div>` : ''}`;
  view.appendChild(matCard);
  const qs2 = st.questions;
  const tabs = el('div', 'sle-tabs');
  tabs.innerHTML = qs2.map((q, i) => `<button class="sle-tab${i === st.idx ? ' on' : ''}" data-i="${i}">第 ${i + 1} 题</button>`).join('');
  view.appendChild(tabs);
  tabs.querySelectorAll('.sle-tab').forEach((b) => { b.onclick = () => { sleSaveAnswers(); st.idx = Number(b.dataset.i); renderShenlunExamRoom(); }; });
  const q = qs2[st.idx] || {};
  const qText = stripHtml(q.contentHtml || q.content || '');
  const reqM = qText.match(/(?:不超过|不多于|控制在|字数不超过)\s*(\d+)\s*字|(\d+)\s*字以内/);
  const reqN = reqM ? Number(reqM[1] || reqM[2]) : 0;
  const qCard = el('div', 'card');
  qCard.innerHTML = `<h3>${ico('fileText', 16)} 第 ${st.idx + 1} 题 <span class="muted">${esc(q.chapter || '')}</span></h3>
    <div class="sl-q" style="white-space:pre-wrap">${esc(stripHtml(q.contentHtml || q.content || ''))}</div>
    <textarea class="sl-input" id="sle-input" style="min-height:220px" placeholder="在这里作答…">${esc(st.answers[st.idx] || '')}</textarea>
    <div class="sl-foot"><span id="sle-count"></span><span class="muted">字${reqN ? ' · 要求 ≤ ' + reqN + ' 字' : ''}</span></div>`;
  view.appendChild(qCard);
  const ta = view.querySelector('#sle-input');
  const cnt = view.querySelector('#sle-count');
  const upd = () => { st.answers[st.idx] = ta.value; const n = ta.value.replace(/\s/g, '').length; if (cnt) { cnt.textContent = reqN ? (n + ' / ' + reqN) : String(n); cnt.style.color = reqN && n > reqN ? 'var(--red)' : ''; } clearTimeout(sleDraftTimer); sleDraftTimer = setTimeout(sleDraftSave, 500); };
  ta.oninput = upd; upd();
  const row = el('div', 'sl-row');
  row.innerHTML = '<button class="btn btn-ghost" id="sle-prev">← 上一题</button><button class="btn btn-ghost" id="sle-next">下一题 →</button><button class="btn btn-primary" id="sle-submit">交卷</button>';
  view.appendChild(row);
  view.querySelector('#sle-prev').onclick = () => { sleSaveAnswers(); if (st.idx > 0) { st.idx--; renderShenlunExamRoom(); } };
  view.querySelector('#sle-next').onclick = () => { sleSaveAnswers(); if (st.idx < qs2.length - 1) { st.idx++; renderShenlunExamRoom(); } else toast('已是最后一题，可交卷'); };
  view.querySelector('#sle-submit').onclick = () => sleSubmit();
  sleStopTimer();
  const tick = () => {
    const left = Math.max(0, Math.round((st.deadline - Date.now()) / 1000));
    const elT = document.querySelector('#sle-timer');
    if (elT) elT.textContent = fmtTime(left);
    if (left % 30 === 0) sleDraftSave();
    if (left <= 0) { sleStopTimer(); toast('时间到，自动交卷'); sleSubmit(true); }
  };
  slExamTimer = setInterval(tick, 1000);
  tick();
}

function sleSubmit(force) {
  const st = slExamState;
  if (!st || st.submitted) return;
  sleSaveAnswers();
  if (!force) {
    const un = st.questions.filter((_, i) => !String(st.answers[i] || '').trim()).length;
    if (!window.confirm(un ? ('还有 ' + un + ' 题未作答，确定交卷？') : '确定交卷？交卷后可逐题 AI 批改。')) return;
  }
  st.submitted = true;
  sleStopTimer();
  sleDraftClear();
  sleShowResult();
}

/* ================= 申论批改记录 / 进步曲线 / 参考答案（2026-12-16） ================= */
const SL_GRADE_HIST_KEY = 'shenlun_grade_history_v1';
function slGradeHistGet() { try { const a = JSON.parse(localStorage.getItem(SL_GRADE_HIST_KEY) || '[]'); return Array.isArray(a) ? a : []; } catch { return []; } }
function slGradeSave(rec) { try { const a = slGradeHistGet(); a.unshift(rec); localStorage.setItem(SL_GRADE_HIST_KEY, JSON.stringify(a.slice(0, 60))); } catch { /* ignore */ } }
function slParseScore(text, fullScore) {
  const t = String(text || '');
  let m = t.match(/【总分】\s*(\d+(?:\.\d+)?)\s*(?:\/\s*(\d+(?:\.\d+)?))?/);
  if (!m) m = t.match(/总分[：:]\s*(\d+(?:\.\d+)?)\s*(?:\/\s*(\d+(?:\.\d+)?))?/);
  if (!m) return { score: null, full: fullScore ? Number(fullScore) : null };
  const score = Number(m[1]);
  const full = m[2] ? Number(m[2]) : (fullScore ? Number(fullScore) : null);
  return { score: Number.isFinite(score) ? score : null, full: full || null };
}
function slRefHtml(r) {
  const pts = (r.scorePoints || []).map((x, i) => `<div style="margin:2px 0">${i + 1}. ${esc(x)}</div>`).join('');
  return `<div class="ab-title" style="margin-top:12px">${ico('bookOpen', 14)} 参考答案要点</div>
    ${r.logic ? `<div style="background:var(--bg-soft);border-radius:8px;padding:8px 10px;margin:6px 0;font-size:12.5px;line-height:1.8"><b>材料逻辑</b><br>${esc(r.logic).replace(/\n/g, '<br>')}</div>` : ''}
    <div style="font-size:13px;line-height:1.85">${pts || '<span class="muted">（无要点）</span>'}</div>
    ${r.structure ? `<div class="muted" style="margin-top:6px">结构：${esc(r.structure)}</div>` : ''}
    ${(r.keywords || []).length ? `<div class="muted" style="margin-top:4px">关键词：${r.keywords.map((k) => esc(k)).join(' / ')}</div>` : ''}
    ${(r.pitfalls || []).length ? `<div class="muted" style="margin-top:4px">常见失分：${r.pitfalls.map((k) => esc(k)).join('；')}</div>` : ''}`;
}
async function renderShenlunGrades(skipNav) {
  if (!skipNav) store.navStack.push({ name: 'shenlun-grades' });
  setView('shenlun-grades');
  $('#app-title').textContent = '申论批改记录';
  const view = $('#view'); view.innerHTML = '';
  const hist = slGradeHistGet();
  if (!hist.length) {
    view.innerHTML = `<div class="empty"><span class="empty-ico">${ico('note', 40)}</span>还没有批改记录<br>申论整卷交卷后点「AI 批改」，结果会自动记在这里</div>`;
    return;
  }
  const scored = hist.filter((h) => h.score != null && Number(h.full) > 0);
  const avgRate = scored.length ? Math.round(scored.reduce((s2, h) => s2 + (Number(h.score) / Number(h.full)) * 100, 0) / scored.length) : null;
  const last = hist[0];
  view.appendChild(el('div', 'hero', `
    <div class="hero-eyebrow">SHENLUN · 批改记录</div>
    <div class="hero-title">共 ${hist.length} 次批改</div>
    <div class="hero-stats">
      <div class="hero-stat"><div class="hs-num">${avgRate == null ? '—' : avgRate + '%'}</div><div class="hs-label">平均得分率</div></div>
      <div class="hero-stat"><div class="hs-num">${last.score != null ? last.score : '—'}${last.full ? '/' + last.full : ''}</div><div class="hs-label">最近一次</div></div>
      <div class="hero-stat"><div class="hs-num">${scored.length}</div><div class="hs-label">已出分</div></div>
    </div>`));
  if (scored.length >= 2) {
    const recent = scored.slice(0, 12).reverse();
    const mx = Math.max(...recent.map((h) => (h.score / h.full) * 100), 1);
    const bars = recent.map((h) => `<div class="wr-bar-wrap"><div class="wr-bar-n">${Math.round((h.score / h.full) * 100)}%</div><div class="wr-bar" style="height:${Math.max(4, Math.round(((h.score / h.full) * 100 / mx) * 70))}px"></div><div class="wr-bar-d">${new Date(h.ts).toISOString().slice(5, 10)}</div></div>`).join('');
    view.appendChild(el('div', 'card', `<h3>${ico('chart', 16)} 得分率趋势（最近 ${recent.length} 次）</h3><div class="wr-bars">${bars}</div>`));
  }
  const listCard = el('div', 'card');
  listCard.innerHTML = `<h3>${ico('clipboard', 16)} 全部批改记录</h3>` + hist.map((h, i) => `
    <div class="sg-item" data-i="${i}" style="border-bottom:1px dashed var(--border);padding:8px 0;cursor:pointer">
      <div style="display:flex;gap:8px;align-items:center"><b style="flex:1;font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(h.paper || '申论')}</b>
      ${h.score != null ? `<span class="badge" style="background:var(--primary-soft);color:var(--primary)">${h.score}${h.full ? '/' + h.full : ''}</span>` : '<span class="muted" style="font-size:11px">未出分</span>'}</div>
      <div class="li-sub">第 ${h.qIndex} 题 · ${h.chars} 字 · ${esc(new Date(h.ts).toLocaleString('zh-CN', { hour12: false }).slice(5, 16))}</div>
      <div class="sg-body" style="display:none;margin-top:6px;font-size:12.5px;white-space:pre-wrap;color:var(--text-2)">${esc(h.result || '')}</div>
    </div>`).join('') + `<button class="btn btn-ghost btn-block" id="sg-clear" style="margin-top:10px">${ico('trash', 14)} 清空批改记录</button>`;
  view.appendChild(listCard);
  listCard.querySelectorAll('.sg-item').forEach((it) => { it.onclick = () => { const b = it.querySelector('.sg-body'); if (b) b.style.display = b.style.display === 'none' ? 'block' : 'none'; }; });
  const clr = listCard.querySelector('#sg-clear');
  if (clr) clr.onclick = () => { if (!window.confirm('清空全部申论批改记录？')) return; try { localStorage.removeItem(SL_GRADE_HIST_KEY); } catch { /* ignore */ } toast('已清空'); renderShenlunGrades(true); };
}
/* ================= 申论「要点打分表」（2026-12-16） ================= */
function sleRubricHtml(rub) {
  const items = Array.isArray(rub.items) ? rub.items : [];
  const full = Number(rub.fullScore) || items.reduce((s2, it) => s2 + (Number(it.max) || 0), 0);
  const total = Number(rub.total) || items.reduce((s2, it) => s2 + (Number(it.got) || 0), 0);
  const rows = items.map((it, i) => {
    const hit = ['full', 'partial', 'miss'].includes(it.hit) ? it.hit : 'miss';
    const lab = hit === 'full' ? '✓ 命中' : hit === 'partial' ? '◐ 部分' : '✗ 未写';
    return `<tr class="rb-row" data-i="${i}" data-hit="${hit}" data-max="${Number(it.max) || 0}" data-got="${Number(it.got) || 0}">
      <td><div class="rb-point">${esc(it.point || '')}</div>${it.note ? `<div class="rb-note">${esc(it.note)}</div>` : ''}${it.evidence ? `<div class="rb-ev">作答：${esc(it.evidence)}</div>` : ''}</td>
      <td class="rb-num">${Number(it.max) || 0}</td>
      <td class="rb-hit rb-${hit}">${lab}</td>
      <td class="rb-num rb-got">${Number(it.got) || 0}</td>
    </tr>`;
  }).join('');
  return `<div class="rb-wrap">
    <div class="rb-head"><b>${ico('clipboard', 14)} 批改要点打分表</b><span class="rb-total">${total}/${full}</span></div>
    <table class="rb-table"><thead><tr><th>采分点</th><th>满分</th><th>判定</th><th>得分</th></tr></thead><tbody>${rows}</tbody>
    <tfoot><tr><td>合计</td><td class="rb-num">${full}</td><td></td><td class="rb-num rb-got-total">${total}</td></tr></tfoot></table>
    ${rub.summary ? `<div class="rb-sum">${esc(rub.summary)}</div>` : ''}
    <div class="muted" style="font-size:11px;margin-top:4px">点「判定」可改自评：✓ 命中 → ◐ 部分 → ✗ 未写（自评合计实时更新）</div>
  </div>`;
}
function sleRubricBind(box) {
  const recalc = () => { let s2 = 0; box.querySelectorAll('.rb-row').forEach((tr) => { s2 += Number(tr.dataset.got) || 0; }); const t = box.querySelector('.rb-got-total'); if (t) t.textContent = s2; const h = box.querySelector('.rb-total'); if (h) { const f = Number(String(h.textContent).split('/')[1]) || 0; h.textContent = s2 + '/' + f; } };
  box.querySelectorAll('.rb-hit').forEach((h) => {
    h.onclick = () => {
      const tr = h.closest('.rb-row'); if (!tr) return;
      const max = Number(tr.dataset.max) || 0;
      const order = ['full', 'partial', 'miss'];
      const next = order[(order.indexOf(tr.dataset.hit) + 1) % 3];
      tr.dataset.hit = next;
      const got = next === 'full' ? max : next === 'partial' ? Math.round(max / 2) : 0;
      tr.dataset.got = got;
      h.className = 'rb-hit rb-' + next;
      h.textContent = next === 'full' ? '✓ 命中' : next === 'partial' ? '◐ 部分' : '✗ 未写';
      const g = tr.querySelector('.rb-got'); if (g) g.textContent = got;
      recalc();
    };
  });
}
function sleShowResult() {
  const st = slExamState;
  if (!st) { renderShenlunExam(true); return; }
  const view = $('#view');
  $('#app-title').textContent = '申论整卷 · 交卷';
  view.innerHTML = '';
  view.appendChild(el('div', 'card', `<h3>${ico('checkCircle', 16)} 交卷完成 · ${esc(st.paper.name)}</h3><div class="card-sub">共 ${st.questions.length} 题。点每题「AI 批改」看采分点与修改建议（逐题单独计费）。</div>`));
  st.questions.forEach((q, i) => {
    const ans = String(st.answers[i] || '').trim();
    const card = el('div', 'card');
    card.innerHTML = `<h3 style="font-size:14px">第 ${i + 1} 题 <span class="muted">${esc(q.chapter || '')}</span></h3>
      <div class="muted" style="font-size:12px;margin:4px 0 8px">作答 ${ans.replace(/\s/g, '').length} 字</div>
      <div class="sle-ans">${esc(ans || '（未作答）')}</div>
      <div class="sl-row" style="margin-top:8px;flex-wrap:wrap"><button class="btn btn-primary btn-sm sle-grade" data-i="${i}">${ico('sparkles', 14)} AI 批改</button>${q.questionId ? `<button class="btn btn-ghost btn-sm sle-ref" data-i="${i}">${ico('bookOpen', 14)} 参考答案</button>` : ''}<button class="btn btn-ghost btn-sm sle-rubric" data-i="${i}">📊 要点打分表</button></div>
      <div class="sl-result-body" id="sle-grade-${i}"></div>
      <div class="sl-result-body" id="sle-ref-${i}"></div>
      <div id="sle-rubric-${i}"></div>`;
    view.appendChild(card);
  });
  view.querySelectorAll('.sle-grade').forEach((b) => {
    b.onclick = async () => {
      const i = Number(b.dataset.i);
      const box = view.querySelector('#sle-grade-' + i);
      const ans = String(st.answers[i] || '').trim();
      if (!ans) { toast('这题没作答，没法批改'); return; }
      b.disabled = true; b.textContent = '批改中…（最久约 3 分钟）';
      box.innerHTML = '<div class="spinner"></div>';
      try {
        const r = await api('/api/ai/grade', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content: ans, questionId: st.questions[i].questionId || undefined, question: st.questions[i].content, material: st.material }) });
        if (r.result) { box.innerHTML = '<div class="sl-result-body">' + esc(r.result) + '</div>'; try { const ps = slParseScore(r.result, r.fullScore || null); slGradeSave({ ts: Date.now(), paper: st.paper.name, qIndex: i + 1, questionId: st.questions[i].questionId || null, chapter: st.questions[i].chapter || '', chars: ans.replace(/\s/g, '').length, score: ps.score, full: ps.full, result: r.result }); toast('已存入申论批改记录'); } catch { /* ignore */ } }
        else box.innerHTML = '<div style="color:var(--red)">' + esc(r.notice || '批改失败') + '</div>';
      } catch (e) { box.innerHTML = '<div style="color:var(--red)">' + esc(e.message) + '</div>'; }
      b.disabled = false; b.innerHTML = ico('sparkles', 14) + ' 再批改一次';
    };
  });
  view.querySelectorAll('.sle-ref').forEach((b) => {
    b.onclick = async () => {
      const i = Number(b.dataset.i);
      const q = st.questions[i] || {};
      const box = view.querySelector('#sle-ref-' + i);
      if (!q.questionId) { toast('这道题没有题号，无法查参考答案'); return; }
      b.disabled = true;
      box.innerHTML = '<div class="spinner"></div>';
      try {
        const r = await api('/api/shenlun/answer?questionId=' + encodeURIComponent(q.questionId));
        if (r && r.found) box.innerHTML = slRefHtml(r);
        else {
          box.innerHTML = '<div class="muted" style="margin-top:8px">还没有这道题的参考答案。</div><button class="btn btn-ghost btn-sm" id="sle-ref-gen-' + i + '" style="margin-top:6px">' + ico('sparkles', 14) + ' 生成参考答案要点（约 ¥0.008，生成后永久缓存）</button>';
          const gb = box.querySelector('#sle-ref-gen-' + i);
          if (gb) gb.onclick = async () => {
            gb.disabled = true; gb.textContent = '生成中…（约 3-8 秒）';
            try {
              const rr = await api('/api/shenlun/answer', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ questionId: q.questionId }) });
              if (rr && rr.found) box.innerHTML = slRefHtml(rr);
              else { gb.disabled = false; gb.textContent = (rr && rr.notice) || '生成失败，重试'; }
            } catch (e) { gb.disabled = false; gb.textContent = '生成失败：' + e.message; }
          };
        }
      } catch (e) { box.innerHTML = '<div style="color:var(--red)">' + esc(e.message) + '</div>'; }
      b.disabled = false;
    };
  });
  view.querySelectorAll('.sle-rubric').forEach((b) => {
    b.onclick = async () => {
      const i = Number(b.dataset.i);
      const q = st.questions[i] || {};
      const ans = String(st.answers[i] || '').trim();
      const box = view.querySelector('#sle-rubric-' + i);
      if (!ans) { toast('这题没作答，没法打分'); return; }
      b.disabled = true; b.textContent = '评分中…（约 30-60 秒）';
      box.innerHTML = '<div class="spinner"></div>';
      try {
        const r = await api('/api/ai/grade', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content: ans, questionId: q.questionId || undefined, question: q.content, material: st.material, rubric: true }) });
        if (r && r.ok && r.rubric) { box.innerHTML = sleRubricHtml(r.rubric); sleRubricBind(box); }
        else box.innerHTML = '<div style="color:var(--red)">' + esc((r && r.notice) || '打分失败') + '</div>';
      } catch (e) { box.innerHTML = '<div style="color:var(--red)">' + esc(e.message) + '</div>'; }
      b.disabled = false; b.textContent = '📊 要点打分表';
    };
  });
  const back = el('button', 'btn btn-ghost btn-block', '返回申论整卷列表');
  back.onclick = () => { slExamState = null; renderShenlunExam(true); };
  view.appendChild(back);
}
/* ================= AI 时政 / 常识（2026-12-15） ================= */
let aiDailyQ = '';
async function renderAiDaily(kind, skipNav) {
  if (!kind) kind = 'shizheng';
  if (!skipNav) store.navStack.push({ name: 'ai-daily', kind });
  setView('ai-daily');
  $('#app-title').textContent = '时政常识库';
  const view = $('#view');
  view.innerHTML = '<div class="spinner"></div>';
  try {
    const d = await api('/api/ai-daily?kind=' + encodeURIComponent(kind));
    const allItems = (d && d.items) || [];
    const items = aiDailyQ ? allItems.filter((it) => ((it.title || '') + ' ' + (it.body || '') + ' ' + (it.insight || '')).includes(aiDailyQ)) : allItems;
    view.innerHTML = `
      <div class="card">
        <h3>${ico('sparkles', 16)} 时政常识库 <span class="muted" style="font-size:12px">共 ${allItems.length} 条</span></h3>
        <div class="card-sub">保存所有 AI 生成的时政 / 常识：<b>内容 + AI 见解 + 3 道刷题</b>。支持搜索、删除；「AI 时政」条目同时作为「言语理解 → 用 AI 时政素材出题」的素材。</div>
        <div style="display:flex;gap:8px;margin-top:8px">
          <input class="sl-input" id="aid-q" value="${esc(aiDailyQ)}" placeholder="🔍 搜索标题 / 正文 / 见解…" style="min-height:0;height:38px;flex:1">
          <button class="btn btn-ghost btn-sm" id="aid-search">搜索</button>
        </div>
        <div class="rv-tabs" style="margin-top:8px">
          <button class="rv-tab ${kind === 'shizheng' ? 'active' : ''}" id="aid-k-shizheng">AI 时政</button>
          <button class="rv-tab ${kind === 'changshi' ? 'active' : ''}" id="aid-k-changshi">AI 常识</button>
        </div>
        <div class="sl-row" style="margin-top:8px">
          <button class="btn btn-primary btn-sm" id="aid-gen">${ico('sparkles', 14)} 生成一条${kind === 'shizheng' ? '时政' : '常识'}</button>
          <button class="btn btn-ghost btn-sm" id="aid-topic">✏️ 指定主题生成</button>
          <button class="btn btn-ghost btn-sm" id="aid-quiz">${ico('play', 14)} 去刷题</button>
        </div>
        <div class="muted" id="aid-status" style="font-size:12px;margin-top:6px"></div>
      </div>
      ${items.length ? items.map((it) => `
        <div class="card aid-card">
          <div class="aid-head"><span class="aid-kind">${it.kind === 'shizheng' ? '时政' : '常识'}</span>${it.tag ? `<span class="mk-tag">${esc(it.tag)}</span>` : ''}<span class="muted" style="font-size:11px">${esc(String(it.created_at || '').slice(0, 16))}</span><button class="aid-del" data-id="${it.id}" title="删除" style="margin-left:auto;border:0;background:none;color:var(--text-3);cursor:pointer">🗑</button></div>
          <h3 style="font-size:15px;margin:4px 0 6px">${esc(it.title)}</h3>
          <div class="aid-body">${esc(it.body)}</div>
          ${it.insight ? `<div class="aid-insight"><b>${ico('sparkles', 13)} AI 见解</b><div>${esc(it.insight)}</div></div>` : ''}
          <div class="muted" style="font-size:12px;margin-top:6px">${(it.quiz || []).length} 道刷题</div>
        </div>`).join('') : '<div class="empty">还没有内容 —— 点上面的「生成一条」让 AI 写一条。</div>'}
    `;
    view.querySelector('#aid-k-shizheng').onclick = () => renderAiDaily('shizheng', true);
    view.querySelector('#aid-k-changshi').onclick = () => renderAiDaily('changshi', true);
    const st = view.querySelector('#aid-status');
    const doGen = async (topic) => {
      st.textContent = 'AI 正在生成（约 30-90 秒）…';
      try {
        const r = await api('/api/ai-daily/generate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind, topic: topic || '' }) });
        if (!r || !r.ok) { st.textContent = '生成失败：' + ((r && r.notice) || '未知'); return; }
        toast('已生成一条 AI ' + (kind === 'shizheng' ? '时政' : '常识'));
        renderAiDaily(kind, true);
      } catch (e) { st.textContent = '生成失败：' + e.message; }
    };
    view.querySelector('#aid-search').onclick = () => { aiDailyQ = ($('#aid-q').value || '').trim(); renderAiDaily(kind, true); };
    view.querySelector('#aid-q').onkeydown = (e) => { if (e.key === 'Enter') { aiDailyQ = ($('#aid-q').value || '').trim(); renderAiDaily(kind, true); } };
    view.querySelectorAll('.aid-del').forEach((db) => {
      db.onclick = async () => {
        if (!window.confirm('删除这条 AI 内容？')) return;
        try { await api('/api/ai-daily?id=' + db.dataset.id, { method: 'DELETE' }); toast('已删除'); renderAiDaily(kind, true); } catch (e) { toast('删除失败：' + e.message); }
      };
    });
    view.querySelector('#aid-gen').onclick = () => doGen('');
    view.querySelector('#aid-topic').onclick = () => { const t = window.prompt('想生成什么主题？（如：新质生产力 / 民法典）', ''); if (t !== null) doGen(t.trim()); };
    view.querySelector('#aid-quiz').onclick = () => renderAiDailyQuiz();
  } catch (e) { view.innerHTML = '<div class="empty">加载失败：' + esc(e.message) + '</div>'; }
}

/** AI 时政/常识 刷题：把已生成的 quiz 汇总成一套单选 */
async function renderAiDailyQuiz(skipNav) {
  if (!skipNav) store.navStack.push({ name: 'ai-quiz' });
  setView('ai-quiz');
  $('#app-title').textContent = '时政常识刷题';
  const view = $('#view');
  view.innerHTML = '<div class="spinner"></div>';
  try {
    const d = await api('/api/ai-daily');
    const items = (d && d.items) || [];
    const qs2 = [];
    for (const it of items) {
      (it.quiz || []).forEach((q, j) => {
        if (!q || !q.question || !Array.isArray(q.options) || q.options.length < 2) return;
        qs2.push({ id: 'aid-' + it.id + '-' + j, questionId: 'aid-' + it.id + '-' + j, type: 1, content: q.question, options: q.options, answer: String.fromCharCode(65 + Number(q.answerIndex || 0)), answerIndex: Number(q.answerIndex || 0), analysis: q.analysis || '', chapter: 'AI ' + (it.kind === 'shizheng' ? '时政' : '常识'), subject: '公务员·行测' });
      });
    }
    if (!qs2.length) { view.innerHTML = '<div class="empty">还没有可刷的题。<br><span class="muted">先去「AI 时政 · 常识」生成几条内容。</span></div><div class="sl-row" style="justify-content:center"><button class="btn btn-primary" id="aiq-go">去 AI 时政 · 常识</button></div>'; view.querySelector('#aiq-go').onclick = () => renderAiDaily('shizheng', true); return; }
    view.innerHTML = `<div class="card"><h3>${ico('sparkles', 16)} 时政常识刷题</h3>
      <div class="card-sub">来自 <b>${items.length}</b> 条 AI 时政 / 常识内容，共 <b>${qs2.length}</b> 道单选题。</div>
      <div class="sl-row" style="margin-top:8px"><button class="btn btn-primary" id="aiq-start">${ico('play', 15)} 开始刷题（${Math.min(qs2.length, 20)} 题）</button><button class="btn btn-ghost" id="aiq-manage">去 AI 时政 · 常识</button></div></div>`;
    view.querySelector('#aiq-start').onclick = () => { enterQuiz(qs2.slice(0, 20), '公务员·行测', 'chapter', '时政常识刷题', null, null, false); };
    view.querySelector('#aiq-manage').onclick = () => renderAiDaily('shizheng', true);
  } catch (e) { view.innerHTML = '<div class="empty">加载失败：' + esc(e.message) + '</div>'; }
}

/* ================= 申论整卷：AI 命题 / 自定义申论试卷 ================= */
async function sleGenerateAiPaper() {
  const topic = window.prompt('AI 申论模拟卷：想练什么主题？（可留空，AI 自选）', '');
  if (topic === null) return;
  toast('AI 正在命题（约 1–2 分钟）…');
  try {
    const r = await api('/api/shenlun/ai-paper', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ topic: topic || '' }) });
    if (!r || !r.ok) { toast((r && r.notice) || 'AI 命题失败'); return; }
    const p = r.paper;
    const material = (p.materials || []).map((m) => (m.title ? m.title + '\n' : '') + m.text).join('\n\n');
    const qs2 = (p.questions || []).map((q) => ({ questionId: null, chapter: q.type || '申论', content: q.stem, contentHtml: '', analysis: '' }));
    const ok = window.confirm('AI 申论模拟卷：' + p.title + '\n\n' + qs2.length + ' 题 · 材料 ' + material.replace(/\s/g, '').length + ' 字 · 限时 180 分钟。\n现在开始？');
    if (!ok) return;
    slExamState = { paper: { id: 'ai-' + Date.now(), name: p.title }, material, questions: qs2, durationMin: 180, answers: {}, idx: 0, submitted: false, deadline: Date.now() + 180 * 60000 };
    renderShenlunExamRoom();
  } catch (e) { toast('AI 命题失败：' + e.message); }
}

async function sleStartCustom(batchId, name) {
  try {
    toast('正在准备试卷…');
    const r = await api('/api/custom/practice?batch_id=' + batchId);
    const qs2 = (r.questions || []).map((q) => ({ questionId: q.questionId, chapter: q.chapter || '', content: q.content || '', contentHtml: q.contentHtml || '', analysis: q.analysis || '', material: q.material || '' }));
    if (!qs2.length) { toast('该试卷暂无题目'); return; }
    const material = [...new Set(qs2.map((x) => x.material).filter(Boolean))].join('\n\n');
    const ok = window.confirm('申论整卷模考：' + (name || '') + '\n\n共 ' + qs2.length + ' 题 · 限时 180 分钟。\n现在开始？');
    if (!ok) return;
    slExamState = { paper: { id: 'custom-' + batchId, name: name || '自定义申论卷' }, material, questions: qs2, durationMin: 180, answers: {}, idx: 0, submitted: false, deadline: Date.now() + 180 * 60000, materialIncomplete: false };
    sleDraftSave();
    renderShenlunExamRoom();
  } catch (e) { toast('准备试卷失败：' + e.message); }
}

/* ================= AI 考点新题：保存 / 重练（2026-12-15） ================= */
/** AI 考点新题 → 答题题目对象（材料按段落转 HTML） */
function aiPointToQuizQuestions(questions, point) {
  const stamp = Date.now();
  return (questions || []).map((q, i) => { const qid = q.qid || ('aip-' + stamp + '-' + i); return { id: qid, questionId: qid, type: 1, content: q.prompt, contentHtml: '', options: q.options, answer: 'ABCDEFGH'[q.answerIndex] || '', answerIndex: q.answerIndex, analysis: q.analysis || '', chapter: 'AI 考点新题 · ' + point, subject: '公务员·行测', material: q.material || '', materialHtml: String(q.material || '').split(/\n{2,}/).map((t) => '<p>' + esc(t).replace(/\n/g, '<br>') + '</p>').join('') }; });
}

/** 打开已保存的 AI 考点新题 */
async function startAiPointSaved(batchId) {
  try {
    toast('正在加载 AI 考点新题…');
    const r = await api('/api/distill/ai-practice/batch?batchId=' + encodeURIComponent(batchId));
    if (!r || !r.ok) { toast((r && r.notice) || '这套题不存在'); return; }
    const qs2 = aiPointToQuizQuestions(r.questions || [], r.point || '');
    if (!qs2.length) { toast('这套题没有题目'); return; }
    const kindLabel = r.kind === 'reason' ? 'AI 错因专练' : r.kind === 'similar' ? 'AI 同类题' : 'AI 考点新题';
    store.navStack.push({ name: 'heatmap' });
    enterQuiz(qs2, '公务员·行测', 'chapter', kindLabel + '：' + (r.point || ''), null, null, false);
    const tt = $('#app-title'); if (tt) tt.textContent = kindLabel + ' · ' + (r.point || '');
  } catch (e) { toast('加载失败：' + e.message); }
}


/* ================= 每日学习计划 + 打卡（2026-12-15） ================= */
function checkinDaysGet() { try { const a = JSON.parse(localStorage.getItem('checkin_days_v1') || '[]'); return Array.isArray(a) ? a : []; } catch { return []; } }
function checkinAddDay(day) { try { const a = new Set(checkinDaysGet()); a.add(day || todayStr()); localStorage.setItem('checkin_days_v1', JSON.stringify([...a].slice(-400))); } catch { /* ignore */ } }
function checkinStreak() {
  const set = new Set(checkinDaysGet());
  let n2 = 0; const d = new Date();
  for (;;) {
    const day = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
    if (set.has(day)) { n2++; d.setDate(d.getDate() - 1); } else break;
  }
  return n2;
}
function dailyTasksGet() { try { const j = JSON.parse(localStorage.getItem('daily_tasks_v1') || 'null'); if (j && j.date === todayStr()) return j; } catch { /* ignore */ } return { date: todayStr(), done: {} }; }
function dailyTasksSet(st) { try { localStorage.setItem('daily_tasks_v1', JSON.stringify(st)); } catch { /* ignore */ } }
function refreshHelloFire() {
  const hr = document.querySelector('.home-hello .hh-right');
  if (!hr) return;
  const s3 = checkinStreak();
  hr.innerHTML = s3 ? `<span class="hh-fire">🔥 连续 ${s3} 天</span>` : '<span class="hh-fire hh-off">今天还没打卡</span>';
}

/** 今日学习计划卡（首页）：错题复习 + 弱项考点 + 时政常识；任一步完成可打卡 */
function buildTodayPlanCard(stats, dstats, aiDaily) {
  const st = dailyTasksGet();
  const pts = (dstats && dstats.points) || [];
  const weak = pts.filter((p) => p.attempts >= 3 && p.rate != null).sort((a, b) => a.rate - b.rate)[0] || pts.slice().sort((a, b) => b.n - a.n)[0];
  const wrongN = (stats && stats.wrong) || 0;
  const quizN = ((aiDaily && aiDaily.items) || []).reduce((s2, it) => s2 + ((it.quiz || []).length), 0);
  const tasks = [
    { k: 'wrong', ic: 'book', cls: 'qg-red', title: '错题复习', sub: wrongN ? `${wrongN} 道错题待订正 · 建议 10 道` : '暂无错题 · 去刷几道题', go: () => renderWrong() },
    { k: 'weak', ic: 'target', cls: 'qg-violet', title: '弱项考点', sub: weak ? `「${weak.point}」${weak.rate != null ? ' · 正确率 ' + weak.rate + '%' : ''} · 15 题` : '去热力图看看考点', go: () => (weak ? startDistillPointPractice(weak.point) : renderDistillHeatmap()) },
    { k: 'daily', ic: 'sparkles', cls: 'qg-blue', title: '时政常识', sub: quizN ? `${quizN} 道 AI 题 · 刷 3 道` : '还没有 AI 时政 · 去生成一条', go: () => (quizN ? renderAiDailyQuiz() : renderAiDaily('shizheng')) },
  ];
  const card = el('div', 'card today-plan');
  const draw = () => {
    const doneN = tasks.filter((t) => st.done[t.k]).length;
    const streak = checkinStreak();
    const checkedToday = checkinDaysGet().includes(todayStr());
    card.innerHTML = `<div class="tp-head"><h3>${ico('flag', 16)} 今日学习计划</h3><span class="tp-count">${doneN} / ${tasks.length}</span></div>
      <div class="card-sub">每天三小步：错题 → 弱项 → 时政；完成任意一步都算坚持。</div>
      ${tasks.map((t) => `<div class="tp-task${st.done[t.k] ? ' done' : ''}">
          <button class="tp-check" data-k="${t.k}" aria-label="完成">${st.done[t.k] ? ico('check', 14) : ''}</button>
          <div class="tp-txt"><div class="tp-title">${esc(t.title)}</div><div class="tp-sub">${esc(t.sub)}</div></div>
          <button class="btn btn-ghost btn-sm tp-go" data-k="${t.k}">${st.done[t.k] ? '再来' : '开始'} ›</button>
        </div>`).join('')}
      <button class="btn ${checkedToday ? 'btn-ghost' : 'btn-primary'} btn-block" id="tp-checkin" style="margin-top:10px">${checkedToday ? `今日已打卡 · 连续 ${streak} 天 🔥` : '完成打卡'}</button>`;
    card.querySelectorAll('.tp-check').forEach((b) => { b.onclick = () => { const k = b.dataset.k; if (st.done[k]) delete st.done[k]; else st.done[k] = true; dailyTasksSet(st); draw(); }; });
    card.querySelectorAll('.tp-go').forEach((b) => { b.onclick = () => { const t = tasks.find((x) => x.k === b.dataset.k); st.done[t.k] = true; dailyTasksSet(st); if (tasks.every((x) => st.done[x.k])) { checkinAddDay(); refreshHelloFire(); } t.go(); }; });
    card.querySelector('#tp-checkin').onclick = () => { checkinAddDay(); toast('已打卡 🔥 连续 ' + checkinStreak() + ' 天'); draw(); refreshHelloFire(); };
  };
  draw();
  return card;
}

/** 错题卷导出 Word：当前模块/子模块的错题（含答案与解析），最多 100 题 */
async function exportWrongDocx(groupKey, subKey) {
  try {
    toast('正在整理错题卷…');
    const ids = [];
    let offset = 0;
    for (;;) {
      const q = `group=${encodeURIComponent(groupKey || '')}${subKey ? '&sub=' + encodeURIComponent(subKey) : ''}`;
      const data = await api(`/api/records/wrong?limit=100&offset=${offset}&${q}`);
      const list = Array.isArray(data) ? data : (data.list || []);
      for (const w of list) if (w.available !== false && w.questionId != null) ids.push(w.questionId);
      const total = Array.isArray(data) ? list.length : (data.total ?? list.length);
      offset += list.length;
      if (offset >= total || !list.length) break;
    }
    if (!ids.length) { toast('没有可导出的错题（已移除的题不会导出）'); return; }
    const pick = ids.slice(0, 100);
    const qs = [];
    for (const id of pick) {
      try { const q = await api('/api/question?id=' + encodeURIComponent(id)); if (q && q.id != null) qs.push({ prompt: q.content || '', options: q.options || [], answer: q.answer || '', analysis: q.analysis || '' }); } catch { /* 跳过 */ }
    }
    if (!qs.length) { toast('错题内容加载失败'); return; }
    const { buildDocx, questionsToParagraphs } = await import('./lib/docx-export.js');
    const label = moduleTabName(groupKey || '') + (subKey ? ' · ' + subKey : '');
    const bytes = buildDocx({ title: `错题卷 · ${label}`, paragraphs: questionsToParagraphs(qs, { withAnswer: true }) });
    const safe = ('错题卷-' + label).replace(/[\\/:*?"<>|]/g, '_').slice(0, 40);
    downloadBytes(bytes, `${safe}-${todayStr()}.docx`, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    toast(`已导出 ${qs.length} 题错题卷${ids.length > 100 ? '（超过 100 题只导前 100）' : ''}`);
  } catch (e) { toast('导出失败：' + e.message); }
}


/* ================= 搜索历史（2026-12-15） ================= */
function searchHistoryGet() { try { const a = JSON.parse(localStorage.getItem('search_history_v1') || '[]'); return Array.isArray(a) ? a : []; } catch { return []; } }
function searchHistoryAdd(q) { const s2 = String(q || '').trim(); if (!s2) return; try { const a = searchHistoryGet().filter((x) => x !== s2); a.unshift(s2); localStorage.setItem('search_history_v1', JSON.stringify(a.slice(0, 12))); } catch { /* ignore */ } }


/* ================= 整卷诊断：历史对比（2026-12-15） ================= */
function examHistoryGet() { try { const a = JSON.parse(localStorage.getItem('exam_history_v1') || '[]'); return Array.isArray(a) ? a : []; } catch { return []; } }
function totalQ(st) { return (st && st.questions && st.questions.length) || 0; }

