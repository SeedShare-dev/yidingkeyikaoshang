// test-route-parity.mjs — 服务端路由 vs App 本地 handler 路由一致性（回归：5 次「本地模式未实现」事故）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const server = fs.readFileSync('server.mjs', 'utf8');
const local = fs.readFileSync('public/local-handler.js', 'utf8');

function serverRoutes() {
  const out = new Set();
  const re = /pathname === '(\/api\/[^']+)'[^)]*?\&\&\s*req\.method === '([A-Z]+)'/g;
  let m;
  while ((m = re.exec(server))) out.add(m[2] + ' ' + m[1].replace('/api', ''));
  return out;
}
function localRoutes() {
  return new Set([...local.matchAll(/route === '([A-Z]+) \/([^']+)'/g)].map((x) => x[1] + ' /' + x[2]));
}

test('路由一致性：服务端每个 /api 路由在 App 本地 handler 都有实现', () => {
  const s = serverRoutes();
  const l = localRoutes();
  assert.ok(s.size >= 80, '服务端路由数异常：' + s.size);
  const missing = [...s].filter((r) => !l.has(r)).sort();
  assert.deepEqual(missing, [], '本地模式未实现的路由：\n' + missing.join('\n'));
});

test('本地 handler 的路由格式覆盖所有 HTTP 方法', () => {
  const l = localRoutes();
  const methods = new Set([...l].map((r) => r.split(' ')[0]));
  assert.ok(methods.has('GET') && methods.has('POST') && methods.has('DELETE'));
});