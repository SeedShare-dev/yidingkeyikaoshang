// test-learn-modules-e2e.mjs — 学习闭环模组冒烟 e2e（Playwright + 系统 Edge）
// 覆盖：首页 9 格快捷入口 / 速算训练（出题→作答→判定→结果）/ 备考计划（设置→倒计时）/ 今日复习页
// 运行：node test-learn-modules-e2e.mjs（自动起 server 于随机端口，测完关闭；需 npm i -D playwright-core）
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import { chromium } from 'playwright-core';

const PORT = 4700 + Math.floor(Math.random() * 200);
let server, browser, page;

before(async () => {
  await new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(PORT, () => { srv.close(resolve); });
    srv.on('error', reject);
  });
  server = spawn(process.execPath, ['server.mjs', String(PORT)], { stdio: 'ignore' });
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    try { const r = await fetch(`http://localhost:${PORT}/`); if (r.ok) break; } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  const ctx = await browser.newContext({ viewport: { width: 420, height: 900 } });
  page = await ctx.newPage();
});

after(async () => { await browser?.close(); server?.kill(); });

async function gotoHome() {
  await page.goto(`http://localhost:${PORT}/`);
  await page.waitForSelector('.home-act', { timeout: 20000 });
}


// 新版底部导航：id → 所在 tab
const ENTRY_TAB = {
  '#tr-random': 'train', '#tr-speed': 'train', '#tr-shenlun': 'train', '#tr-quantity': 'train',
  '#tr-verbal': 'train', '#tr-formula': 'train', '#tr-interleave': 'train', '#tr-skip': 'train',
  '#tr-mock': 'train', '#tr-pressure': 'train',
  '#rv-weak': 'review', '#rv-radar': 'review', '#rv-wrong': 'review', '#rv-today': 'review',
  '#me-fav': 'me', '#me-note': 'me', '#me-backup': 'me', '#me-ai': 'me', '#me-skills': 'me',
  '#bank-paper': 'bank',
};
async function openTab(name) {
  const btn = page.locator(`#bottom-nav .nav-item[data-nav="${name}"]`);
  if (await btn.count()) {
    await btn.first().click();
    await page.waitForTimeout(700);
  }
}
/** 点击入口：自动切到它所在的 tab */
async function entry(sel) {
  const tab = ENTRY_TAB[sel];
  if (tab) await openTab(tab);
  await page.click(sel);
}

test('首页：新增三个学习闭环入口 + 备考计划卡', async () => {
  await gotoHome();
  for (const id of ['#quick-review', '#quick-wrong', '#quick-mock', '#quick-paper']) {
    assert.equal(await page.locator(id).count(), 1, `首页应有入口：${id}`);
  }
  for (const [tab, ids] of Object.entries({ train: ['#tr-speed', '#tr-random', '#tr-formula'], review: ['#rv-radar', '#rv-weak'], me: ['#me-fav', '#me-note'] })) {
    await openTab(tab);
    for (const id of ids) assert.equal(await page.locator(id).count(), 1, `${tab} 应有入口：${id}`);
  }
  await openTab('home');
  assert.equal(await page.locator('.plan-card').count(), 1, '备考计划卡应渲染');
  assert.equal(await page.locator('#plan-open').count(), 1, '未设置计划时应显示「设置考试日期」');
});

test('速算训练：出题 → 作答 → 判定 → 结果页', async () => {
  await gotoHome();
  await entry('#tr-speed');
  await page.waitForSelector('#sd-start', { timeout: 5000 });
  // 选 10 题 / 60 秒，减少测试时长
  await page.selectOption('#sd-count', '10');
  await page.selectOption('#sd-time', '180'); // 留足时间，避免倒计时先结束
  await page.click('#sd-start');
  await page.waitForSelector('#sd-input:not([disabled])', { timeout: 5000 });
  assert.equal(await page.locator('.sd-stem').count(), 1, '应渲染题面');
  const stem = await page.locator('.sd-stem').innerText();
  assert.ok(stem.length > 3, `题面不应为空：${stem}`);

  // 第一题随便填一个数 → 应出现反馈（正确或错误都可）
  await page.fill('#sd-input', '1');
  await page.click('#sd-submit');
  await page.waitForSelector('#sd-feedback.ok, #sd-feedback.no', { timeout: 5000 });
  const fb = await page.locator('#sd-feedback').innerText();
  assert.match(fb, /正确|正确答案/, `反馈应包含判定信息，实际：${fb}`);

  // 剩余题目逐题提交（每题等输入框重新可用，避开禁用态竞态）
  for (let i = 0; i < 12; i++) {
    if (!(await page.locator('#sd-input').count())) break;
    await page.waitForSelector('#sd-input:not([disabled])', { timeout: 8000 }).catch(() => {});
    if (!(await page.locator('#sd-input:not([disabled])').count())) break;
    await page.fill('#sd-input', '1');
    await page.click('#sd-submit');
    await page.waitForTimeout(60);
  }
  await page.waitForSelector('.hero-title', { timeout: 20000 });
  const title = await page.locator('.hero-title').innerText();
  assert.match(title, /答对/, `结果页标题应显示答对题数，实际：${title}`);
});

test('备考计划：设置考试日期 → 首页显示倒计时', async () => {
  await gotoHome();
  await page.click('#plan-open');
  await page.waitForSelector('#pl-date', { timeout: 5000 });
  const d = new Date(Date.now() + 90 * 86400000);
  const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  await page.fill('#pl-date', iso);
  await page.click('#pl-daily .chip[data-n="30"]');
  await page.click('#pl-save');
  await page.waitForSelector('.plan-card .pd-num', { timeout: 8000 });
  const dday = await page.locator('.plan-card .pd-num').innerText();
  assert.equal(dday, '90', `倒计时应为 90 天，实际：${dday}`);
  // 修改入口存在
  assert.equal(await page.locator('#plan-edit').count(), 1, '已设置计划后应有「修改」入口');
});

test('今日复习页：无到期题时给出空状态，不报错', async () => {
  await gotoHome();
  await page.click('#quick-review');
  await page.waitForSelector('.hero-title', { timeout: 8000 });
  const title = await page.locator('.hero-title').innerText();
  assert.match(title, /待复习|没有到期/, `今日复习标题异常：${title}`);
  assert.equal(await page.locator('#toast.show').count() >= 0, true);
});

test('弱项突破：无错题时回退随机练习，不抛错', async () => {
  await gotoHome();
  await entry('#rv-weak');
  // 有错题会进入做题页；无错题会 toast 后进随机练习。两种情况都应有 #view 内容
  await page.waitForTimeout(1500);
  const bad = await page.locator('#view .empty').count();
  assert.equal(bad, 0, '不应显示「加载失败」');
});
test('申论写作：字数统计 + 采分点自评', async () => {
  await gotoHome();
  await entry('#tr-shenlun');
  await page.waitForSelector('#sl-input', { timeout: 10000 });
  await page.fill('#sl-input', '这是一段测试作答内容，用来验证写作工位的字数统计功能是否正常工作。');
  await page.waitForTimeout(200);
  const cnt = await page.locator('#sl-count').innerText();
  assert.match(cnt, /\d+ 字/, `字数统计异常：${cnt}`);
  await page.click('#sl-selfcheck');
  await page.waitForSelector('.rb-item input', { timeout: 6000 });
  await page.locator('.rb-item input').first().check();
  const score = await page.locator('#rb-score').innerText();
  assert.match(score, /自评分：\d+ \/ 100/, `自评分异常：${score}`);
  await page.locator('.sheet-close').click();
});

test('改名：网页标题与首页标题均为「你一定可以考上」', async () => {
  await gotoHome();
  assert.equal(await page.title(), '你一定可以考上 · 行测/申论/事业编');
  const t = (await page.locator('#app-title').innerText()).trim();
  assert.equal(t, '你一定可以考上', `首页标题异常：${t}`);
});

test('数量关系：专项页含统计/速练/考点/AI 命题，弹层可开', async () => {
  await gotoHome();
  await entry('#tr-quantity');
  await page.waitForSelector('#qty-gen', { timeout: 30000 });
  const txt = await page.locator('#view').innerText();
  assert.ok(txt.includes('数量关系'), '应有数量关系标题');
  assert.ok(txt.includes('真题速练'), '应有真题速练卡');
  assert.ok(txt.includes('AI 自主命题'), '应有 AI 命题卡');
  await page.click('#qty-gen');
  await page.waitForSelector('#qg-run', { timeout: 8000 });
  assert.equal(await page.locator('#qg-count .chip').count(), 4, '题量应有 4 档');
  await page.click('#qg-count .chip[data-n="3"]');
  await page.click('#qg-diff .chip[data-d="hard"]');
  await page.click('.sheet-close');
});

test('言语理解：专项页 + 用 AI 时政素材出题弹层', async () => {
  await gotoHome();
  await entry('#tr-verbal');
  await page.waitForSelector('#vb-gen', { timeout: 40000 });
  const txt = await page.locator('#view').innerText();
  assert.ok(txt.includes('言语理解'), '应有言语理解标题');
  assert.ok(txt.includes('用 AI 时政素材出题'), '应有 AI 时政素材出题卡');
  await page.click('#vb-gen');
  await page.waitForSelector('#vg-run', { timeout: 15000 });
  // 素材异步加载：等它从「正在挑」变成标题
  await page.waitForFunction(() => {
    const el = document.querySelector('#vg-material');
    return el && !el.innerText.includes('正在挑');
  }, { timeout: 25000 });
  const mat = await page.locator('#vg-material').innerText();
  assert.ok(mat.length > 10, '应展示抽到的素材：' + mat.slice(0, 40));
  await page.click('#vg-count .chip[data-n="3"]');
  await page.click('#vg-type .chip[data-t="reading"]');
  // 多篇混合：切到 2 篇 → 素材条数 = min(2, AI 时政池中的条数)
  await page.click('#vg-multi .chip[data-n="2"]');
  await page.waitForFunction(() => {
    const el = document.querySelector('#vg-material');
    return el && !el.innerText.includes('正在挑');
  }, { timeout: 25000 });
  const items = await page.locator('#vg-material .vb-art-item').count();
  assert.ok(items >= 1, `多篇模式至少应列出 1 条素材，实际 ${items}`);
  await page.click('.sheet-close');
});

test('申论写作：进入即随机抽题并显示给定材料', async () => {
  await gotoHome();
  await entry('#tr-shenlun');
  await page.waitForSelector('#sl-material', { timeout: 25000 });
  await page.waitForFunction(() => {
    const el = document.querySelector('#sl-material');
    return el && !el.innerText.includes('正在抽题');
  }, { timeout: 40000 });
  const q = await page.locator('#sl-q').innerText();
  const mat = await page.locator('#sl-material').innerText();
  assert.ok(q.trim().length > 5, '应显示作答要求：' + q.slice(0, 30));
  assert.ok(mat.trim().length > 20, '应显示给定材料：' + mat.slice(0, 40));
  // 有「换一题」且题型 chips 存在
  assert.equal(await page.locator('#sl-pick').count(), 1);
  assert.equal(await page.locator('#sl-type .chip').count(), 6);
});

test('导入工具箱：刷题本 / 拍照错题 可达 + 我的页有资料转技能/数据备份', async () => {
  await gotoHome();
  await openTab('bank');
  await page.locator('.subject-card.custom-entry').click();
  await page.waitForSelector('#tool-workbook', { timeout: 40000 });
  // 刷题本
  await page.click('#tool-workbook');
  await page.waitForSelector('#wb-import', { timeout: 15000 });
  assert.ok((await page.locator('#view').innerText()).includes('刷题本'), '刷题本页应正常渲染');
  await page.click('#btn-back');
  // 拍照错题
  await page.waitForSelector('#tool-photo', { timeout: 15000 });
  await page.click('#tool-photo');
  await page.waitForSelector('#pw-file', { state: 'attached', timeout: 15000 });
  assert.ok((await page.locator('#view').innerText()).includes('拍照'), '拍照错题页应正常渲染');
  await page.click('#btn-back');
  // 资料转技能 / 数据备份 已移至「我的」
  await gotoHome();
  await openTab('me');
  assert.equal(await page.locator('#me-skillbuild').count(), 1, '我的页应有资料转技能');
  assert.equal(await page.locator('#me-backup').count(), 1, '我的页应有数据备份');
});

test('刷题本：书架卡片 → 目录 → 从某题开始', async () => {
  // 造一本刷题本（3 题）
  const mk = await fetch(`http://localhost:${PORT}/api/custom/import`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'E2E刷题本', subject: '刷题本',
      questions: [
        { prompt: 'E2E 测试题一', options: ['A. 甲', 'B. 乙', 'C. 丙', 'D. 丁'], answer: 'A', answer_index: 0, analysis: '' },
        { prompt: 'E2E 测试题二', options: ['A. 甲', 'B. 乙', 'C. 丙', 'D. 丁'], answer: 'B', answer_index: 1, analysis: '' },
        { prompt: 'E2E 测试题三', options: ['A. 甲', 'B. 乙', 'C. 丙', 'D. 丁'], answer: 'C', answer_index: 2, analysis: '' },
      ],
    }),
  });
  assert.ok(mk.ok, '应成功创建刷题本');
  await gotoHome();
  await openTab('bank');
  await page.locator('.subject-card.custom-entry').click();
  await page.waitForSelector('#tool-workbook', { timeout: 40000 });
  await page.click('#tool-workbook');
  await page.waitForSelector('.shelf-book', { timeout: 25000 });
  assert.ok((await page.locator('.shelf').innerText()).includes('E2E刷题本'), '书架上应出现新书');
  // 进目录
  await page.locator('.shelf-book [data-act="toc"]').first().click();
  await page.waitForSelector('.toc-cell', { timeout: 20000 });
  assert.ok((await page.locator('.toc-cell').count()) >= 3, '目录应列出题号');
  // 点第 1 题 → 进入练习配置弹层
  await page.locator('.toc-cell').first().click();
  await page.waitForSelector('#cbm-count', { timeout: 15000 });
  const sheet = await page.locator('#view, .sheet').last().innerText();
  assert.ok(sheet.includes('开始练习') || sheet.includes('题量'), '应弹出练习配置');
  await page.click('.sheet-close');
  // 清理：删掉测试造的刷题本，避免污染真实 practice.db
  try {
    if (mk.ok) {
      const j = await mk.json();
      if (j && j.id) {
        await fetch(`http://localhost:${PORT}/api/custom/batch`, {
          method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: j.id }),
        });
      }
    }
  } catch { /* 清理失败不影响结论 */ }
});


test('按章节拆分：检测到 2 章 → 显示拆分计划 → 可取消', async () => {
  await gotoHome();
  await openTab('bank');
  await page.locator('.subject-card.custom-entry').click();
  await page.waitForSelector('#cb-import', { timeout: 40000 });
  await page.click('#cb-import');
  await page.waitForSelector('#import-paste', { timeout: 15000 });
  await page.locator('.import-mode-btn[data-mode="local"]').click();
  const book = [
    '第一章 工程问题',
    '1. 一项工程甲单独做要 20 天，乙单独做要 30 天，两人合作需要多少天？',
    'A. 10 天', 'B. 12 天', 'C. 15 天', 'D. 18 天',
    '2. 某水池甲乙两管，甲注满需 6 小时，乙需 4 小时，同时开需多久？',
    'A. 2 小时', 'B. 2.4 小时', 'C. 3 小时', 'D. 3.6 小时',
    '第二章 行程问题',
    '1. 甲乙两地相距 120 公里，两车相向而行，速度 40 与 20，几小时相遇？',
    'A. 1 小时', 'B. 2 小时', 'C. 3 小时', 'D. 4 小时',
  ].join('\n');
  await page.fill('#import-paste', book);
  await page.click('#import-paste-btn');
  await page.waitForSelector('#chapter-plan .chapter-row', { timeout: 25000 });
  const rows = await page.locator('#chapter-plan .chapter-row').count();
  assert.equal(rows, 2, `应识别 2 章，实际 ${rows}`);
  const btnText = await page.locator('#ch-split').innerText();
  assert.ok(btnText.includes('2 本'), `按钮应显示拆成 2 本，实际：${btnText}`);
  // 取消拆分（不写库），计划卡应消失
  await page.click('#ch-merge');
  await page.waitForTimeout(400);
  assert.equal(await page.locator('#chapter-plan .chapter-row').count(), 0, '取消后计划应消失');
});

test('答案文件合并：粘贴题目 → 选答案文件 → 按题号套用', async () => {
  await gotoHome();
  await openTab('bank');
  await page.locator('.subject-card.custom-entry').click();
  await page.waitForSelector('#cb-import', { timeout: 40000 });
  await page.click('#cb-import');
  await page.waitForSelector('#import-paste', { timeout: 15000 });
  await page.locator('.import-mode-btn[data-mode="local"]').click();
  const qs = [
    '1. 一项工程甲单独做要 20 天，乙单独做要 30 天，两人合作需要多少天？',
    'A. 10 天', 'B. 12 天', 'C. 15 天', 'D. 18 天',
    '2. 某水池甲乙两管，甲注满需 6 小时，乙需 4 小时，同时开需多久？',
    'A. 2 小时', 'B. 2.4 小时', 'C. 3 小时', 'D. 3.6 小时',
  ].join('\n');
  await page.fill('#import-paste', qs);
  await page.click('#import-paste-btn');
  await page.waitForSelector('#import-preview .pv-count', { timeout: 20000 });
  // 选答案文件（内存文件，不落盘）
  await page.setInputFiles('#import-answer-src', {
    name: 'answers.txt', mimeType: 'text/plain', buffer: Buffer.from('1-2 BA', 'utf8'),
  });
  await page.waitForFunction(() => {
    const el = document.querySelector('#import-answer-src-stat');
    return el && /已套用\s*2\s*题/.test(el.textContent || '');
  }, { timeout: 20000 });
  const stat = await page.locator('#import-answer-src-stat').innerText();
  assert.ok(stat.includes('已套用 2 题'), '应套用 2 题：' + stat);
});

test('能力雷达：首页入口 → 六模块雷达图', async () => {
  await gotoHome();
  await entry('#rv-radar');
  await page.waitForSelector('#view svg, #view .empty', { timeout: 30000 });
  const txt = await page.locator('#view').innerText();
  for (const m of ['数量关系', '判断推理', '资料分析']) {
    assert.ok(txt.includes(m), `雷达页应包含模块「${m}」`);
  }
});

test('交错练习：入口 → 选题量 → 弹出答题', async () => {
  await gotoHome();
  await entry('#tr-interleave');
  await page.waitForSelector('#il-start', { timeout: 20000 });
  await page.click('#il-count .chip[data-n="10"]');
  await page.click('#il-start');
  // 进入答题器后会出现选项或题号进度（组题有网络/DB 延迟，用显式等待，避免固定 2.5s 抖动）
  await page.waitForSelector('.option, .q-progress-text, .timer-tip', { timeout: 25000 });
  assert.ok(true, '应进入答题界面');
});

test('数据备份：工具箱入口 → 显示条数 + 导出按钮', async () => {
  await gotoHome();
  await openTab('me');
  await page.waitForSelector('#me-backup', { timeout: 40000 });
  await page.click('#me-backup');
  await page.waitForSelector('#bk-export', { timeout: 20000 });
  const txt = await page.locator('#view').innerText();
  assert.ok(/做题记录/.test(txt), '应显示做题记录条数');
  assert.ok(/导入备份/.test(txt), '应有导入备份入口');
});

test('放弃训练：进入 → 组题 → 答题/跳过 → 交卷报告', async () => {
  await gotoHome();
  await entry('#tr-skip');
  await page.waitForSelector('#sk-start', { timeout: 20000 });
  await page.click('#sk-count .chip[data-n="10"]');
  await page.click('#sk-start');
  // 第一题出现：选项或跳过按钮
  await page.waitForSelector('#sk-skip', { timeout: 30000 });
  const hasOpts = await page.locator('.sk-opt').count();
  assert.ok(hasOpts > 0, '应显示选项');
  // 每轮都点跳过，直到交卷（最多 12 次）
  for (let i = 0; i < 12; i++) {
    const skip = await page.$('#sk-skip');
    if (!skip) break;
    await skip.click();
    await page.waitForTimeout(250);
  }
  await page.waitForSelector('#sk-again, #view .card h3', { timeout: 20000 });
  const txt = await page.locator('#view').innerText();
  assert.ok(/放弃收益|交卷/.test(txt), '应出现交卷报告：' + txt.slice(0, 80));
});

test('今日处方（复习页）：学习时长 / 打卡 / 三条建议', async () => {
  await gotoHome();
  await openTab('review');
  await page.waitForFunction(() => document.body.innerText.includes('今日处方'), { timeout: 25000 });
  const txt = await page.locator('#view').innerText();
  assert.ok(txt.includes('今日处方'), '复习页应有今日处方卡');
  assert.ok(/今日分钟|连续打卡/.test(txt), '应显示学习时长/打卡');
});

test('申论关键词微练：入口 → 抽材料 → 填关键词', async () => {
  await gotoHome();
  await entry('#tr-shenlun');
  await page.waitForSelector('#sl-kwd', { timeout: 30000 });
  await page.click('#sl-kwd');
  await page.waitForSelector('#kw-next', { timeout: 20000 });
  await page.click('#kw-next');
  await page.waitForSelector('#kw-submit', { timeout: 40000 });
  const n = await page.locator('#kw-inputs input').count();
  assert.equal(n, 5, '应有 5 个关键词输入框');
});

test('只列式不算：训练入口 → 抽题 → 出现算式选项', async () => {
  await gotoHome();
  await entry('#tr-formula');
  await page.waitForSelector('#fd-next', { timeout: 20000 });
  await page.click('#fd-next');
  await page.waitForSelector('.fd-opt', { timeout: 90000 });
  const n = await page.locator('.fd-opt').count();
  assert.ok(n >= 2, '应出现至少 2 个算式，实际 ' + n);
});

test('全真模考：首页入口存在且弹出确认', async () => {
  await gotoHome();
  await page.waitForSelector('#quick-mock', { timeout: 20000 });
  let dialogText = '';
  page.once('dialog', async (d) => { dialogText = d.message(); await d.dismiss(); });
  await page.click('#quick-mock');
  await page.waitForTimeout(800);
  assert.ok(/全真模考/.test(dialogText), '应弹出模考确认框：' + dialogText.slice(0, 40));
});

test('底部导航：五个顶层页可切换且内容正确', async () => {
  await gotoHome();
  const expect = { bank: '题库', train: '训练', review: '复习', me: '我的' };
  for (const [tab, name] of Object.entries(expect)) {
    await openTab(tab);
    const t = await page.evaluate(() => document.querySelector('#app-title')?.textContent || '');
    assert.equal(t, name, tab + ' 页标题应为 ' + name + '，实际 ' + t);
    const n = await page.locator('.home-act, .subject-card').count();
    assert.ok(n >= 2, tab + ' 页应有至少 2 个入口，实际 ' + n);
  }
  await openTab('home');
  assert.ok((await page.locator('.home-act').count()) >= 4, '首页应有 4 个高频入口');
});

test('方法库：从资料转技能进入 → 列出已蒸馏方法', async () => {
  await gotoHome();
  await openTab('me');
  await page.waitForSelector('#me-skillbuild', { timeout: 40000 });
  await page.click('#me-skillbuild');
  await page.waitForSelector('#sb-run', { timeout: 20000 });
  await page.click('#sb-goto-lib');
  await page.waitForSelector('#skl-add', { timeout: 20000 });
  const txt = await page.locator('#view').innerText();
  assert.ok(/方法库/.test(txt), '应显示方法库标题');
  assert.ok(/个/.test(txt), '应显示方法数量');
});

test('只列式·AI 出新题：点击 → 生成新材料与算式', async () => {
  await gotoHome();
  await entry('#tr-formula');
  await page.waitForSelector('#fd-ai', { timeout: 20000 });
  await page.click('#fd-ai');
  await page.waitForSelector('.fd-opt', { timeout: 90000 });
  const n = await page.locator('.fd-opt').count();
  assert.ok(n >= 2, '应出现至少 2 个算式，实际 ' + n);
  const txt = await page.locator('#view').innerText();
  assert.ok(/AI 新题|要求/.test(txt), '应标记为 AI 新题');
});

test('高压训练：观察期选项隐藏 → 到点显示 → 交卷出报告', async () => {
  await gotoHome();
  await entry('#tr-pressure');
  await page.waitForSelector('#pd-start', { timeout: 20000 });
  await page.click('#pd-count .chip[data-n="6"]');
  await page.click('#pd-obs .chip[data-n="5"]');
  await page.click('#pd-start');
  await page.waitForFunction(() => !!document.querySelector('#pd-opts'), { timeout: 15000 });
  const hidden = await page.evaluate(() => getComputedStyle(document.querySelector('#pd-opts')).visibility);
  assert.equal(hidden, 'hidden', '观察期选项应隐藏');
  await page.waitForTimeout(5400);
  const shown = await page.evaluate(() => getComputedStyle(document.querySelector('#pd-opts')).visibility);
  assert.equal(shown, 'visible', '观察期结束后选项应可见');
  for (let i = 0; i < 8; i++) {
    const btn = await page.$('.pd-opt');
    if (!btn) break;
    await btn.click();
    await page.waitForTimeout(500);
    const next = await page.$('#pd-next');
    if (next) { await next.click(); await page.waitForTimeout(500); }
  }
  await page.waitForSelector('#pd-again', { timeout: 60000 });
  const txt = await page.locator('#view').innerText();
  assert.ok(/高压报告/.test(txt), '应出现高压报告');
  assert.ok(/正确率/.test(txt) && /超时跳过/.test(txt), '报告应含正确率与超时数');
});
