// test-page-segment.mjs — 扫描页按题切块（行投影）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { segmentPageByRows, detectOptionColumns, looksLikeOptionRow } from './public/lib/page-segment.js';

/** 造一页：白底，按行范围画黑条 */
function makePage(width, height, inkRows) {
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  for (const [y1, y2] of inkRows) {
    for (let y = y1; y <= y2; y++) {
      for (let x = 10; x < width - 10; x++) {
        const i = (y * width + x) * 4;
        data[i] = 0; data[i + 1] = 0; data[i + 2] = 0; data[i + 3] = 255;
      }
    }
  }
  return { data, width, height };
}

test('三题一页：按题间空白切成 3 块', () => {
  // 每题 3 行文字（行高 12，行距 4），题间空 40
  const rows = [];
  let y = 40;
  for (let q = 0; q < 3; q++) {
    for (let l = 0; l < 3; l++) { rows.push([y, y + 11]); y += 16; }
    y += 40; // 题间空白
  }
  const r = segmentPageByRows(makePage(600, y + 60, rows));
  assert.equal(r.segments.length, 3, `应切出 3 块，实际 ${r.segments.length}`);
  assert.ok(r.segments[0].y1 < r.segments[1].y1);
});

test('一题多行：行间小空白不会拆开', () => {
  const rows = [];
  let y = 30;
  for (let l = 0; l < 6; l++) { rows.push([y, y + 11]); y += 15; }
  const r = segmentPageByRows(makePage(600, y + 40, rows));
  assert.equal(r.segments.length, 1, '同一题内的行应合成 1 块');
  assert.equal(r.segments[0].lines, 6);
});

test('空白页：返回空数组', () => {
  const r = segmentPageByRows(makePage(400, 800, []));
  assert.deepEqual(r.segments, []);
});

test('噪声小点会被过滤掉', () => {
  const rows = [[50, 61], [80, 91], [200, 205], [400, 411], [430, 441]];
  const r = segmentPageByRows(makePage(600, 600, rows));
  assert.ok(r.segments.length >= 2);
  assert.ok(r.segments.every((s) => s.y2 - s.y1 >= 6));
});
test('列投影：识别 4 个等宽选项图块', () => {
  const w = 800, h = 400;
  const data = new Uint8ClampedArray(w * h * 4).fill(255);
  const drawRect = (x1, y1, x2, y2) => {
    for (let y = y1; y <= y2; y++) for (let x = x1; x <= x2; x++) {
      const i = (y * w + x) * 4; data[i] = 0; data[i + 1] = 0; data[i + 2] = 0; data[i + 3] = 255;
    }
  };
  // 4 个 120x150 的图块，等距
  for (let k = 0; k < 4; k++) drawRect(40 + k * 190, 60, 160 + k * 190, 210);
  const cols = detectOptionColumns({ data, width: w, height: h }, 40, 260);
  assert.equal(cols.length, 4, `应找到 4 个列簇，实际 ${cols.length}`);
  assert.ok(looksLikeOptionRow(cols, w), '应判定为选项行');
});

test('列投影：只有 2 个图块时不算选项行', () => {
  const w = 600, h = 300;
  const data = new Uint8ClampedArray(w * h * 4).fill(255);
  for (let y = 50; y <= 150; y++) for (let x = 50; x <= 150; x++) { const i = (y * w + x) * 4; data[i] = 0; data[i + 3] = 255; }
  for (let y = 50; y <= 150; y++) for (let x = 300; x <= 400; x++) { const i = (y * w + x) * 4; data[i] = 0; data[i + 3] = 255; }
  const cols = detectOptionColumns({ data, width: w, height: h }, 40, 200);
  assert.equal(looksLikeOptionRow(cols, w), false, '2 块不应判定为选项行');
});