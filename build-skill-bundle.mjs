// 一次性脚本：把本地 skill 打包为 public/app-assets/skill-<name>.json
// 供本地模式（浏览器/手机，无文件系统）自动注入 skill 内容使用
// 用法：node build-skill-bundle.mjs [skill名...]（默认打包全部已配置 skill）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SKILLS_ROOT = path.resolve(__dirname, '../.reasonix/skills');
const OUT_DIR = path.join(__dirname, 'public/app-assets');
const ALL = ['gongkao-huasheng13', 'shenlun-master', 'quantity-master', 'shizheng-ai', 'xingce-proposer', 'xingce-verifier', 'shenlun-proposer'];
const targets = process.argv.slice(2).length ? process.argv.slice(2) : ALL;

// 仓库内可用的技能上游副本（MIT 授权，可随 App 分发自用）
// 原实现只认 ../.reasonix/skills（作者本机的技能库），新环境里该目录不存在 → 自动回退到仓库内副本，
// 让 `node build-skill-bundle.mjs` 开箱可用，同时修复 test-local-ai 的技能包断言。
const BUNDLED_FALLBACK = {
  'gongkao-huasheng13': ['ref-skills/huasheng13-skill-master'],
  'shenlun-master': ['ref-skills/Shenlun.skill-master', 'skills/shenlun-review-pro/shenlun-review-skill'],
  'quantity-master': ['skills/quantity-master'], // 本项目自建：数量关系题型模型 + 命题规范
  'shizheng-ai': ['skills/shizheng-ai'], // 本项目自建：AI 时政 / 常识 内容官
  'xingce-proposer': ['skills/xingce-proposer'],
  'xingce-verifier': ['skills/xingce-verifier'],
  'shenlun-proposer': ['skills/shenlun-proposer'],
};

function resolveSkillDir(name) {
  const candidates = [
    path.join(SKILLS_ROOT, name),
    ...(BUNDLED_FALLBACK[name] || []).map((p) => path.join(__dirname, p)),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'SKILL.md'))) return dir;
  }
  return null;
}

for (const name of targets) {
  const skillDir = resolveSkillDir(name);
  if (!skillDir) {
    console.error(`✗ skill 不存在: ${name}（已尝试 ${[path.join(SKILLS_ROOT, name), ...(BUNDLED_FALLBACK[name] || []).map((p) => path.join(__dirname, p))].join(' / ')}）`);
    continue;
  }
  console.log(`· ${name} ← ${path.relative(__dirname, skillDir)}`);
  const parts = [`===== Skill: ${name}（自动注入） =====`];
  parts.push('[SKILL.md]\n' + fs.readFileSync(path.join(skillDir, 'SKILL.md'), 'utf8'));
  let files = 1;
  const refsDir = path.join(skillDir, 'references');
  if (fs.existsSync(refsDir)) {
    for (const f of fs.readdirSync(refsDir).filter((x) => x.endsWith('.md')).sort()) {
      parts.push(`\n----- references/${f} -----\n` + fs.readFileSync(path.join(refsDir, f), 'utf8'));
      files++;
    }
  }
  parts.push('===== Skill 结束 =====');
  const text = parts.join('\n');
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const outFile = path.join(OUT_DIR, `skill-${name}.json`);
  fs.writeFileSync(outFile, JSON.stringify({ name, files, text }));
  console.log(`✓ ${outFile} (${(fs.statSync(outFile).size / 1024).toFixed(1)} KB, ${files} files)`);
}
