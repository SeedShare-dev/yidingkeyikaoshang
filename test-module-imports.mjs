// test-module-imports.mjs — 防止「用了没导入」这类只在 App 本地模式才暴露的问题
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUB = path.join(ROOT, 'public');

test('ai-local 使用的 AIP.* 全部由 ai-prompts.mjs 导出', () => {
  const prompts = fs.readFileSync(path.join(PUB, 'lib/ai-prompts.mjs'), 'utf8');
  const exported = new Set([...prompts.matchAll(/export function (\w+)/g)].map((m) => m[1]));
  const ai = fs.readFileSync(path.join(PUB, 'ai-local.js'), 'utf8');
  const used = [...new Set([...ai.matchAll(/AIP\.(\w+)/g)].map((m) => m[1]))];
  assert.ok(used.length > 0, '应至少使用一个 AIP 方法');
  const missing = used.filter((u) => !exported.has(u));
  assert.deepEqual(missing, [], `ai-prompts 缺少导出：${missing.join(', ')}`);
});

test('ai-local 引入 AIP 命名空间', () => {
  const ai = fs.readFileSync(path.join(PUB, 'ai-local.js'), 'utf8');
  assert.match(ai, /import \* as AIP from '\.\/lib\/ai-prompts\.mjs';/, '必须 import * as AIP');
});

test('ai-local 用到的 AIP 方法不会在别的模块里裸用', () => {
  const files = fs.readdirSync(PUB).filter((f) => f.endsWith('.js'));
  for (const f of files) {
    if (f === 'ai-local.js') continue;
    const src = fs.readFileSync(path.join(PUB, f), 'utf8');
    assert.ok(!/AIP\./.test(src), `${f} 不应直接使用 AIP.*（应经 ai-local 封装）`);
  }
});