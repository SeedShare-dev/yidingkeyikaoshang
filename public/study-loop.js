/* ============================================================================
 * 学习闭环（2026-12-18，v2.89）
 * 把原先分散的「诊断 → 今日计划 → 训练 → 复盘」串成一条可完成、可打卡的流程：
 *   1. 诊断：读取近 7 天学习量 / 错题分布 / 错因 / 四象限 / FSRS 到期
 *   2. 计划：按「错题最集中章节」或「首次摸底」生成今日 10 题计划
 *   3. 训练：一键用现有 /api/practice 出题并进入既有答题流程（不另造一套判分）
 *   4. 复盘：交卷后由 renderResult 钩子追加复盘卡，给结果、建议、打卡
 * 独立成模块，避免继续把新功能塞进 app.js；依赖 app.js / app-plus.js 暴露的全局函数，
 * 因此必须在 app.js 之后加载（见 index.html）。
 * ========================================================================== */
(function () {
  'use strict';
  const KEY = 'study_loop_v1';
  const SUBJECTS = ['公务员·行测', '事业编·职测'];
  const DEFAULT_SUBJECT = '公务员·行测';

  function todayStr() {
    const d = new Date();
    const p = (n) => (n < 10 ? '0' + n : '' + n);
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  }
  function load() {
    try {
      const o = JSON.parse(localStorage.getItem(KEY) || 'null');
      if (o && o.date === todayStr()) return o;
    } catch { /* ignore */ }
    return { date: todayStr(), stage: 'planned', plan: null, qids: [], result: null };
  }
  function save(s) {
    try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* ignore */ }
  }
  function num(v) { const n = Number(v); return Number.isFinite(n) ? n : 0; }
  function grade(rate) {
    if (rate >= 85) return '掌握得不错：明天换下一个薄弱章节，保持手感即可。';
    if (rate >= 70) return '基本过关：把本次错题看懂解析，明天复习时优先清掉。';
    if (rate >= 50) return '还有漏洞：先别急着刷新题，用「查看错题本」重做本次错题，再练一组。';
    return '本节较弱：建议先看 2~3 道错题解析，再按同一计划重练一遍，别直接换模块。';
  }

  /** 诊断：只读已有统计接口（服务端与 App 本地路由都有同构实现）
   *  prefetch 可传入复习页已并发取到的同批数据，避免进入页面时重复请求；
   *  错题分布改用轻量聚合接口 /api/records/wrong/overview，不再分页拉取 200 条错题列表（原先会拖慢进入复习页）。 */
  async function diagnose(prefetch) {
    const p = prefetch || {};
    const safe = (x) => Promise.resolve(x).catch(() => null);
    const pick = (key, path) => (p[key] !== undefined ? safe(p[key]) : safe(api(path)));
    const [stats, study, reasons, wrongOverview, comfort] = await Promise.all([
      pick('stats', '/api/records/stats'),
      pick('study', '/api/records/study?days=7'),
      pick('reasons', '/api/records/reasons'),
      pick('wrongOverview', '/api/records/wrong/overview'),
      pick('comfort', '/api/records/comfort'),
    ]);
    const ov = wrongOverview && typeof wrongOverview === 'object' ? wrongOverview : {};
    let srs = { due: 0, scheduled: 0 };
    try { srs = srsStats() || srs; } catch { /* ignore */ }

    const todayCount = num(study && study.today && study.today.count);
    const minutes = num(study && study.today && study.today.minutes);
    const streak = num(study && study.streak);
    const totalRecords = num(stats && stats.total);

    // 选主攻科目：优先错题更集中的行测/职测；错题全在申论等主观科目时回退行测
    const subjCount = new Map();
    for (const x of (Array.isArray(ov.bySubject) ? ov.bySubject : [])) {
      const raw = String(x.subject || '').trim();
      const subj = SUBJECTS.includes(raw) ? raw : (raw ? '' : DEFAULT_SUBJECT);
      if (!subj) continue;
      subjCount.set(subj, (subjCount.get(subj) || 0) + num(x.n));
    }
    let subject = DEFAULT_SUBJECT;
    let bestN = 0;
    for (const [s, n] of subjCount) { if (n > bestN) { bestN = n; subject = s; } }

    // 选主攻章节：该科目错题最多的 1~2 个章节（与原「弱项突破」同一口径）
    const chCount = new Map();
    for (const x of (Array.isArray(ov.byChapter) ? ov.byChapter : [])) {
      const rawSubj = String(x.subject || '').trim();
      if (rawSubj && rawSubj !== subject) continue;
      const ch = String(x.chapter || '').trim();
      if (!ch) continue;
      chCount.set(ch, (chCount.get(ch) || 0) + num(x.n));
    }
    const chapters = [...chCount.entries()].filter(([, n]) => n >= 1).sort((a, b) => b[1] - a[1]).slice(0, 2).map(([ch]) => ch);
    const weakLabel = chapters.length ? chapters[0] : '—';

    const rs = (reasons && Array.isArray(reasons.reasons)) ? reasons.reasons : (Array.isArray(reasons) ? reasons : []);
    const labeled = rs.filter((x) => x && x.reason && x.reason !== '未标注' && num(x.n) > 0).sort((a, b) => num(b.n) - num(a.n));
    const topReason = labeled[0] || null;
    const due = num(srs.due);
    const wrongTotal = num(ov.total);

    // 今日计划：首次使用 → 摸底；有错题 → 弱项专练；否则 → 交错巩固
    const n = 10;
    const plan = { subject, chapters: [], n, label: '', reason: '', topReason: topReason ? { reason: topReason.reason, n: num(topReason.n) } : null };
    if (!totalRecords && !wrongTotal) {
      plan.label = '入门摸底';
      plan.reason = '暂无做题记录：先做 10 题摸底，系统会据此找出薄弱章节';
    } else if (chapters.length) {
      plan.label = '弱项专练 · ' + chapters[0];
      plan.chapters = chapters;
      plan.reason = `错题最集中的章节：${chapters.map((c) => `${c}（${chCount.get(c)} 题）`).join('、')}`;
    } else {
      plan.label = '交错巩固';
      plan.reason = '当前科目暂无集中错题：用真题 10 题保持手感';
    }
    if (due > 0) plan.reason += `；另有 ${due} 题到期复习，闭环训练后建议顺手清掉`;

    const comfortTip = comfort && comfort.comfort && comfort.suggestion ? comfort.suggestion : '';
    return { plan, due, todayCount, minutes, streak, weakLabel, topReason, comfortTip };
  }

  /** 组题并按今日计划进入答题 */
  async function startPlan(state, card, diag, btn) {
    const plan = state.plan || (diag && diag.plan);
    if (!plan) { toast('计划还没生成，请稍后重试'); return; }
    const old = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = '正在按今日计划组题…';
    const restore = () => { btn.disabled = false; btn.innerHTML = old; };
    try {
      const cc = (typeof store !== 'undefined' && store.customConfig) || {};
      const year = cc.year || '10';
      const difficulty = cc.difficulty || 'random';
      const base = `subject=${encodeURIComponent(plan.subject)}&mock=0&n=${plan.n}&year=${encodeURIComponent(year)}&difficulty=${encodeURIComponent(difficulty)}&custom=1`;
      const load = (u) => api(u).catch(() => []);
      let qs = [];
      if (plan.chapters && plan.chapters.length) qs = await load(`/api/practice?${base}&chapters=${encodeURIComponent(plan.chapters.join(','))}`);
      if (!Array.isArray(qs) || !qs.length) qs = await load(`/api/practice?${base}`);
      if (!Array.isArray(qs) || !qs.length) qs = await load(`/api/practice?subject=${encodeURIComponent(DEFAULT_SUBJECT)}&mock=0&n=${plan.n}&custom=1`);
      if (!Array.isArray(qs) || !qs.length) {
        toast('暂时没抽到题，请稍后再试');
        restore();
        return;
      }
      state.plan = plan;
      state.stage = 'training';
      state.qids = qs.slice(0, 5).map((q) => String(q.id != null ? q.id : q.questionId));
      state.startedAt = Date.now();
      save(state);
      const at = document.getElementById('app-title');
      if (at) at.textContent = '今日闭环 · ' + plan.label;
      enterQuiz(qs, plan.subject, (plan.chapters && plan.chapters.length) ? 'chapter' : 'random', plan.chapters && plan.chapters[0], '0', null, false);
    } catch (e) {
      toast('组题失败：' + e.message);
      restore();
    }
  }

  function resultHtml(state) {
    const r = state.result;
    if (!r) return '';
    const done = state.stage === 'done';
    return `
      <div class="loop-result">
        <div class="loop-res-head ${done ? 'loop-done' : ''}">${done ? '✓ 今日闭环已完成' : '本次训练结果'}</div>
        <div class="loop-res-nums">
          <span><b>${r.rate}%</b>正确率</span>
          <span><b>${r.ok}/${r.total}</b>答对</span>
          <span><b>${r.done}</b>已作答</span>
        </div>
        <div class="loop-res-tip">${esc(grade(r.rate))}</div>
      </div>`;
  }

  /** 渲染/重绘闭环卡片（复习页用） */
  function paintCard(card, diag, state) {
    const plan = state.plan || diag.plan;
    const finished = state.stage === 'done';
    const hasResult = state.result && (state.stage === 'review' || state.stage === 'done');
    const weak = diag.weakLabel || '—';
    const reasonTxt = plan.topReason ? ` · 主错因「${esc(plan.topReason.reason)}」${plan.topReason.n} 次` : '';
    card.innerHTML = `
      <div class="loop-head">
        <h3>${ico('repeat', 16)} 今日学习闭环</h3>
        <span class="loop-tag">诊断 → 计划 → 训练 → 复盘</span>
      </div>
      <div class="loop-grid">
        <div class="loop-kv"><b>${diag.todayCount}</b><span>今日已练</span></div>
        <div class="loop-kv"><b>${diag.due}</b><span>到期复习</span></div>
        <div class="loop-kv"><b title="${esc(weak)}">${esc(weak)}</b><span>当前弱项</span></div>
      </div>
      <div class="loop-plan">
        <div class="loop-plan-title">${ico('target', 14)} 今日计划：${esc(plan.label)} · ${plan.n} 题</div>
        <div class="loop-plan-sub">${esc(plan.reason)}${reasonTxt}${diag.comfortTip ? '<br>⚠ ' + esc(diag.comfortTip) : ''}</div>
      </div>
      ${resultHtml(state)}
      <div class="loop-actions">
        ${!hasResult ? `<button class="btn btn-primary btn-block" id="loop-start"${state.stage === 'training' ? '' : ''}>${ico('play', 15)} ${state.stage === 'training' ? '重新开始今日闭环训练' : '开始今日闭环训练'}（${plan.n} 题）</button>` : ''}
        ${hasResult && !finished ? `<button class="btn btn-primary btn-block" id="loop-finish">${ico('checkCircle', 15)} 完成今日打卡</button>` : ''}
        ${finished ? `<button class="btn btn-ghost btn-block" id="loop-again">${ico('repeat', 15)} 再练一组薄弱项</button>` : ''}
        ${diag.due > 0 ? `<button class="btn btn-ghost btn-block" id="loop-due">${ico('repeat', 15)} 先清到期复习（${diag.due} 题）</button>` : ''}
        ${hasResult ? `<button class="btn btn-ghost btn-block" id="loop-report">${ico('chart', 15)} 看错因复盘</button>` : ''}
      </div>`;
    const startBtn = card.querySelector('#loop-start');
    if (startBtn) startBtn.onclick = () => startPlan(state, card, diag, startBtn);
    const againBtn = card.querySelector('#loop-again');
    if (againBtn) {
      againBtn.onclick = () => {
        state.stage = 'planned'; state.result = null; state.qids = [];
        save(state);
        paintCard(card, diag, state);
      };
    }
    const dueBtn = card.querySelector('#loop-due');
    if (dueBtn) dueBtn.onclick = () => { if (typeof renderTodayReview === 'function') renderTodayReview(); };
    const reportBtn = card.querySelector('#loop-report');
    if (reportBtn) reportBtn.onclick = () => { if (typeof renderReviewReport === 'function') renderReviewReport(); };
    const finishBtn = card.querySelector('#loop-finish');
    if (finishBtn) {
      finishBtn.onclick = () => {
        state.stage = 'done';
        state.doneAt = Date.now();
        save(state);
        paintCard(card, diag, state);
        toast('今日学习闭环已完成，明天继续保持');
      };
    }
  }

  /** 复习页入口：构建闭环卡片（prefetch 可传入复习页已取到的一批接口数据） */
  async function buildCard(prefetch) {
    const diag = await diagnose(prefetch);
    const state = load();
    if (state.stage === 'training') state.stage = 'planned'; // 未交卷回到复习页 → 允许按最新诊断重新开始
    state.plan = diag.plan;
    save(state);
    const card = el('div', 'card loop-card');
    card.id = 'study-loop-card';
    paintCard(card, diag, state);
    return card;
  }

  /** 交卷结果页：把闭环复盘卡追加到练习完成卡片下方 */
  function onResult() {
    try {
      const state = load();
      if (state.stage !== 'training' || !state.plan) return;
      const s = (typeof store !== 'undefined' && store.state) || {};
      const qs = Array.isArray(s.questions) ? s.questions : [];
      const ans = Array.isArray(s.answers) ? s.answers : [];
      if (!qs.length || !state.qids || !state.qids.length) return;
      const curIds = qs.slice(0, 5).map((q) => String(q.id != null ? q.id : q.questionId));
      // 只认本次闭环组出来的那套题，避免用户中途去刷别的题被误记成闭环结果
      if (state.qids.some((id, i) => id !== curIds[i])) return;
      let done = 0, ok = 0;
      qs.forEach((q, i) => {
        const a = ans[i];
        if (a && a.selected != null) { done++; if (a.correct === true) ok++; }
      });
      const rate = done ? Math.round((ok / done) * 100) : 0;
      state.result = {
        at: Date.now(), total: qs.length, done, ok, rate,
        planLabel: state.plan.label, planReason: state.plan.reason,
      };
      state.stage = 'review';
      save(state);
      const view = document.getElementById('view');
      if (!view) return;
      let card = document.getElementById('loop-result-card');
      if (!card) {
        card = el('div', 'card loop-card');
        card.id = 'loop-result-card';
        // 成绩与解析页：放在 Hero 之后，避免沉在 10 道解析卡片底部
        const hero = view.querySelector('.hero');
        if (hero && view.contains(hero)) view.insertBefore(card, hero.nextSibling);
        else view.appendChild(card);
      }
      paintResult(card, state);
    } catch { /* 不影响正常交卷结果页 */ }
  }

  /** 结果页上的闭环复盘卡（带完成打卡/下一步） */
  function paintResult(card, state) {
    const r = state.result || { rate: 0, ok: 0, total: 0, done: 0 };
    const done = state.stage === 'done';
    card.innerHTML = `
      <div class="loop-head">
        <h3>${ico('clipboard', 16)} 今日闭环 · 复盘</h3>
        <span class="loop-tag">${done ? '已完成' : '第 4 步'}</span>
      </div>
      <div class="loop-plan">
        <div class="loop-plan-title">${esc(r.planLabel || '今日计划')}</div>
        <div class="loop-plan-sub">${esc(r.planReason || '')}</div>
      </div>
      ${resultHtml(state)}
      <div class="loop-actions">
        ${done
          ? `<button class="btn btn-primary btn-block" id="loop-back-review">${ico('repeat', 15)} 回到复习页</button>`
          : `<button class="btn btn-primary btn-block" id="loop-finish-result">${ico('checkCircle', 15)} 完成今日打卡</button>`}
        <button class="btn btn-ghost btn-block" id="loop-result-wrong">${ico('bookX', 15)} 看本次错题（错题本）</button>
        <button class="btn btn-ghost btn-block" id="loop-result-report">${ico('chart', 15)} 看错因复盘</button>
      </div>`;
    const finish = card.querySelector('#loop-finish-result');
    if (finish) finish.onclick = () => {
      state.stage = 'done';
      state.doneAt = Date.now();
      save(state);
      paintResult(card, state);
      toast('今日学习闭环已完成 ✓');
    };
    const back = card.querySelector('#loop-back-review');
    if (back) back.onclick = () => { if (typeof renderReviewTab === 'function') renderReviewTab(); };
    const wrongBtn = card.querySelector('#loop-result-wrong');
    if (wrongBtn) wrongBtn.onclick = () => { if (typeof renderWrong === 'function') renderWrong(); };
    const reportBtn = card.querySelector('#loop-result-report');
    if (reportBtn) reportBtn.onclick = () => { if (typeof renderReviewReport === 'function') renderReviewReport(); };
  }

  window.StudyLoop = { buildCard, onResult, diagnose, _load: load };
})();
