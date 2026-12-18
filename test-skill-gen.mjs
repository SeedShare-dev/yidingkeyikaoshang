// test-skill-gen.mjs — 资料转技能：提示词构造与 SKILL.md 解析
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSkillPrompt, parseSkillOutput } from './public/lib/skill-gen.js';

test('提示词：包含技能名、资料正文与结构要求', () => {
  const p = buildSkillPrompt({ name: 'shuliang-tiku', text: '工程问题：总量=效率×时间。' });
  assert.ok(p.includes('shuliang-tiku'), '应包含技能名');
  assert.ok(p.includes('工程问题：总量=效率×时间。'), '应包含资料正文');
  assert.ok(p.includes('## 一、何时触发'), '应给出结构要求');
  assert.ok(p.includes('只使用资料里出现的内容'), '应有防编造约束');
});

test('解析：带 frontmatter 的代码块输出', () => {
  const raw = '这是总结：\n```markdown\n---\nname: my-skill\ndescription: 一句话说明\n---\n\n# 标题\n\n## 一、何时触发\n- x\n```\n以上。';
  const s = parseSkillOutput(raw, 'fallback');
  assert.ok(s, '应解析成功');
  assert.equal(s.name, 'my-skill');
  assert.equal(s.description, '一句话说明');
  assert.ok(s.text.startsWith('---'), '应保留 frontmatter');
  assert.ok(!s.text.includes('```'), '应去掉代码块围栏');
});

test('解析：无 frontmatter 时自动补，并从 H1 取描述', () => {
  const s = parseSkillOutput('# 数量关系速算\n\n## 一、何时触发\n- 遇到工程问题', 'my-pack');
  assert.ok(s);
  assert.equal(s.name, 'my-pack');
  assert.equal(s.description, '数量关系速算');
  assert.ok(s.text.startsWith('---\nname: my-pack'), '应补 frontmatter');
});

test('解析：中文技能名被规范化为英文连字符', () => {
  const s = parseSkillOutput('---\nname: 数量关系\ndescription: 说明\n---\n# 标题', 'fallback');
  assert.ok(s);
  assert.match(s.name, /^[a-z0-9-]+$/);
  assert.ok(s.text.includes(`name: ${s.name}`));
});

test('解析：空输入返回 null', () => {
  assert.equal(parseSkillOutput(''), null);
  assert.equal(parseSkillOutput('   '), null);
  assert.equal(parseSkillOutput(null), null);
});
test('申论方法蒸馏：提示词包含材料逻辑与六段结构', async () => {
  const { buildShenlunMethodPrompt } = await import('./public/lib/skill-gen.js');
  const p = buildShenlunMethodPrompt({ name: 'guina', text: '归纳概括要先审题，再按材料段落号标注要点。' });
  for (const key of ['## 二、审题动作', '## 三、材料处理流程', '材料自身的行文逻辑', '## 六、自检清单']) {
    assert.ok(p.includes(key), `提示词应包含「${key}」`);
  }
  assert.ok(p.includes('归纳概括要先审题'), '应包含讲义正文');
  assert.ok(p.includes('不要补充你自己的通用经验'), '应有防编造约束');
});
