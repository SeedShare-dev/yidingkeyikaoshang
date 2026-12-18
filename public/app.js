/* ===== 考公刷题 - 前端逻辑（原生 JS SPA） ===== */
'use strict';
// 资料分析问法分类器（规则版，0 token）
let __DATA_CLASSIFY__ = null;
async function getDataClassifier() {
  if (!__DATA_CLASSIFY__) __DATA_CLASSIFY__ = await import('./lib/dataclass.js');
  return __DATA_CLASSIFY__;
}

/* ===== 图片离线兜底（SW 不可用环境：Capacitor WebView） =====
 * Capacitor WebView 中 Service Worker 无法注册（虚拟 https://localhost 不走 SW 网络栈），
 * 而公式图/真图形的离线显示原本依赖 SW 拦截。这里做前端兜底：
 * img 加载失败（error 事件）时，从 IndexedDB 取打包的公式图（kaogong_images_db，
 * 由 sqljs-engine 启动时从 images.db 导入）或已缓存真图形（kaogong_imgcache_db）。
 * 在线场景不受影响（CDN 正常加载不触发 error）；PC 浏览器 SW 可用，兜底不干扰。
 */
(function () {
  if (typeof indexedDB === 'undefined') return;
  const IMG_DB = 'kaogong_images_db';
  const IMG_STORE = 'images';
  const CACHE_DB = 'kaogong_imgcache_db';
  const CACHE_STORE = 'imgs';
  const PLACEHOLDER = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="120"><rect width="100%" height="100%" fill="#f2f2f7"/><text x="50%" y="50%" font-size="14" fill="#999" text-anchor="middle" dominant-baseline="middle">图片需联网查看</text></svg>');

  function idbGet(dbName, storeName, key) {
    return new Promise((resolve) => {
      let req;
      try { req = indexedDB.open(dbName, 1); } catch { resolve(null); return; }
      req.onupgradeneeded = () => {
        const d = req.result;
        if (!d.objectStoreNames.contains(storeName)) d.createObjectStore(storeName);
      };
      req.onsuccess = () => {
        const d = req.result;
        try {
          const tx = d.transaction(storeName, 'readonly');
          const r = tx.objectStore(storeName).get(key);
          r.onsuccess = () => resolve(r.result || null);
          r.onerror = () => resolve(null);
        } catch { resolve(null); }
      };
      req.onerror = () => resolve(null);
    });
  }

  async function fallback(img, src) {
    try {
      if (!src || img.dataset.offlineFb) return;
      img.dataset.offlineFb = '1';
      // 公式图：/formula/<key>（本地改写路径）或 CDN formulas?latex=<key>
      // 注意 src 可能是绝对 URL（currentSrc）也可能是相对路径（getAttribute）→ 两者都兼容
      let key = null;
      const fm = src.match(/^(?:https?:\/\/[^/]*)?\/formula\/(.+)$/);
      if (fm) key = decodeURIComponent(fm[1]);
      else {
        const lm = src.match(/[?&]latex=([^&"]+)/);
        if (lm) key = decodeURIComponent(lm[1]);
      }
      if (key) {
        const hit = await idbGet(IMG_DB, IMG_STORE, key);
        if (hit && hit.blob) { img.src = URL.createObjectURL(hit.blob); return; }
        img.src = PLACEHOLDER;
        return;
      }
      // 真图形：tarzan CDN URL → ①内置图形库 graphics.db（WebP，离线） ②IndexedDB 缓存 ③占位
      if (/\/tarzan\/images\//i.test(src)) {
        if (window.NativeDB) {
          try {
            const base = String(src).split('?')[0].split('/').pop();
            if (base) {
              const raw = window.NativeDB.get(
                'SELECT mime, blob FROM graphic_images WHERE key = ?', JSON.stringify([base])
              );
              if (raw && raw !== 'null') {
                const row = JSON.parse(raw);
                const b64 = row.blob && row.blob.__b64;
                if (b64) {
                  const bin = atob(b64);
                  const bytes = new Uint8Array(bin.length);
                  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
                  img.src = URL.createObjectURL(new Blob([bytes], { type: row.mime || 'image/webp' }));
                  return;
                }
              }
            }
          } catch { /* 内置图形库不可用 → 继续走 IndexedDB 缓存/占位 */ }
        }
        const c = await idbGet(CACHE_DB, CACHE_STORE, src);
        if (c && c.blob) { img.src = URL.createObjectURL(c.blob); return; }
        img.src = PLACEHOLDER;
      }
    } catch { /* 兜底失败保持原样 */ }
  }

  // 捕获阶段拦截所有 <img> error（动态渲染的图片同样覆盖）
  document.addEventListener('error', (e) => {
    const t = e.target;
    if (!(t instanceof HTMLImageElement)) return;
    // 优先原始 src（getAttribute），currentSrc 会被解析成绝对 URL 导致相对路径匹配失败
    fallback(t, t.getAttribute('src') || t.currentSrc || '');
  }, true);
})();

const $ = (sel) => document.querySelector(sel);
const el = (tag, cls, html) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html != null) e.innerHTML = html;
  return e;
};

// ---------- 全局错误横幅：把偶发报错连同「文件:行号」显示出来，便于定位（可关闭） ----------
(function initErrorBanner() {
  if (window.__ERR_BANNER_READY__) return;
  window.__ERR_BANNER_READY__ = true;
  const show = (msg, where) => {
    try {
      let box = document.getElementById('err-banner');
      if (!box) {
        box = document.createElement('div');
        box.id = 'err-banner';
        box.style.cssText = 'position:fixed;left:0;right:0;bottom:0;z-index:99999;background:#b3261e;color:#fff;font-size:12px;line-height:1.5;padding:8px 34px 8px 10px;font-family:ui-monospace,Menlo,monospace;word-break:break-all';
        const close = document.createElement('button');
        close.textContent = '✕';
        close.style.cssText = 'position:absolute;right:6px;top:4px;background:transparent;border:0;color:#fff;font-size:15px';
        close.onclick = () => box.remove();
        box.appendChild(close);
        document.body.appendChild(box);
      }
      const line = document.createElement('div');
      line.textContent = `[${new Date().toTimeString().slice(0, 8)}] ${msg}${where ? ' @ ' + where : ''}`;
      box.appendChild(line);
      // 只保留最近 5 条
      while (box.childNodes.length > 6) box.removeChild(box.childNodes[1]);
      // 便于复制：存到 localStorage
      try {
        const log = JSON.parse(localStorage.getItem('err_log_v1') || '[]');
        log.push({ t: Date.now(), msg, where });
        localStorage.setItem('err_log_v1', JSON.stringify(log.slice(-20)));
      } catch { /* 忽略 */ }
    } catch { /* 忽略 */ }
  };
  window.addEventListener('error', (e) => {
    const f = String(e.filename || '').split('/').pop();
    show(e.message || '脚本错误', f ? `${f}:${e.lineno}` : '');
  });
  window.addEventListener('unhandledrejection', (e) => {
    const r = e && e.reason;
    const msg = r && (r.message || String(r));
    show(msg || 'Promise 未捕获异常', '');
  });
})();
/* 注意：这里用 function 声明而不是 const —— 函数声明会提升，避免个别入口在初始化前调用 api 时报「api is not defined」 */
async function api(path, opts) {
  // 本地模式（无服务器）：window.__LOCAL_API_PROMISE__ 由 local-bootstrap.js 设置，
  // 就绪后所有请求走本地路由（IndexedDB + sql.js 题库 + AI 直调）
  if (window.__LOCAL_API_PROMISE__) {
    const handler = await window.__LOCAL_API_PROMISE__;
    return handler(path, opts);
  }
  const res = await fetch(path, opts);
  if (!res.ok) {
    let msg = `请求失败 (${res.status})`;
    try { msg = (await res.json()).error || msg; } catch {}
    throw new Error(msg);
  }
  return res.json();
}
window.api = api; // 兼容内联事件/其它脚本对 api 的早期调用
/* AI 流式请求：自动附加 stream:true；服务端返回 SSE 时逐段回调 onDelta(全文, 增量)；
   缓存命中 / 未配置 / 本地 App 模式会直接返回 JSON，结构与 api() 一致 */
async function apiStream(path, body, onDelta) {
  if (window.__LOCAL_API_PROMISE__) {
    return api(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  }
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    body: JSON.stringify({ ...body, stream: true }),
  });
  if (!res.ok) {
    let msg = `请求失败 (${res.status})`;
    try { msg = (await res.json()).error || msg; } catch {}
    throw new Error(msg);
  }
  const ct = String(res.headers.get('content-type') || '');
  if (!ct.includes('text/event-stream') || !res.body) return res.json();
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  let acc = '';
  let done = null;
  const handleBlock = (block) => {
    let event = 'message';
    const dataLines = [];
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
    }
    if (!dataLines.length) return;
    let data;
    try { data = JSON.parse(dataLines.join('\n')); } catch { return; }
    if (event === 'delta') {
      const t = data.t || '';
      if (t) {
        acc += t;
        try { if (onDelta) onDelta(acc, t); } catch { /* 忽略渲染异常 */ }
      }
    } else if (event === 'done') {
      done = data;
    } else if (event === 'error') {
      done = { notice: data.notice || '生成失败', content: null };
    }
  };
  while (true) {
    const { value, done: eof } = await reader.read();
    if (eof) break;
    buf += decoder.decode(value, { stream: true });
    let m;
    while ((m = buf.match(/\r?\n\r?\n/))) {
      const idx = m.index;
      handleBlock(buf.slice(0, idx));
      buf = buf.slice(idx + m[0].length);
    }
  }
  if (buf.trim()) handleBlock(buf);
  if (done) return done;
  if (acc) return { content: acc, notice: '解析完成（连接提前结束，内容可能不完整）', cached: false };
  return { notice: '连接已中断，请重试', content: null };
}
window.apiStream = apiStream;

const SUBJECT_ICONS = {
  '事业编·公基': '📘',
  '公务员·行测': '<svg viewBox="0 0 24 24" width="30" height="30" fill="currentColor"><path fill-rule="evenodd" d="M2.8 18.4 12 4.8l9.2 13.6H2.8ZM9 15.4h6L12 10.6l-3 4.8Z"/></svg>',
  '公务员·申论': '<svg viewBox="0 0 24 24" width="30" height="30" fill="currentColor"><path d="M16.1 4.3 19.7 7.9 7.9 19.7l-4 .5.5-4L16.1 4.3Zm2-2.5a2.1 2.1 0 0 1 2.9 0l.6.6a2.1 2.1 0 0 1 0 2.9l-.5.5-3.5-3.5.5-.5Z"/></svg>',
  '事业编·综应': '<svg viewBox="0 0 24 24" width="30" height="30" fill="currentColor"><path fill-rule="evenodd" d="M7 2h10a5 5 0 0 1 5 5v10a5 5 0 0 1-5 5H7a5 5 0 0 1-5-5V7a5 5 0 0 1 5-5Zm4 2v16h2V4h-2Z"/></svg>',
  '事业编·职测': '<svg viewBox="0 0 24 24" width="30" height="30" fill="currentColor"><path d="M4.4 9.2h3.2v9.6H4.4zM10.4 4.4h3.2v14.4h-3.2zM16.4 7h3.2v11.8h-3.2z"/></svg>',
};
const SUBJECT_DESC = {
  '事业编·公基': '常识 · 政治 · 法律 · 公文 · 时政',
  '公务员·行测': '言语·判断·资料·数量·常识',
  '公务员·申论': '归纳概括·综合分析·大作文',
  '事业编·综应': '归纳概括·综合分析·大作文',
  '事业编·职测': '言语·判断·资料·数量·常识',
};

/* 统一线性图标库：与快捷入口/科目卡同风格的白色描边 SVG（stroke=currentColor 随父级颜色） */
const ICO = {
  book: '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20V2H6.5A2.5 2.5 0 0 0 4 4.5Z"/><path d="M4 19.5A2.5 2.5 0 0 0 6.5 22H20v-5"/>',
  bookOpen: '<path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2Z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7Z"/>',
  bookX: '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20V2H6.5A2.5 2.5 0 0 0 4 4.5Z"/><path d="M4 19.5A2.5 2.5 0 0 0 6.5 22H20v-5"/><path d="m9.5 8 5 5M14.5 8l-5 5"/>',
  file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6"/>',
  fileText: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6"/><path d="M16 13H8M16 17H8"/>',
  folder: '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
  folderTree: '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/><path d="M8 14h3M12 14h8"/>',
  target: '<circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/>',
  zap: '<path d="M13 2 3 14h9l-1 8 10-12h-9l1-8Z"/>',
  dice: '<rect x="3" y="3" width="18" height="18" rx="5"/><path d="M8 8h.01M16 16h.01M8 16h.01M16 8h.01"/>',
  play: '<path d="M5 3l14 9-14 9V3Z"/>',
  pause: '<rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/>',
  star: '<path d="m12 2 3.1 6.3 6.9 1-5 4.9 1.2 6.8L12 17.8 5.8 21l1.2-6.8-5-4.9 6.9-1Z"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  camera: '<path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3Z"/><circle cx="12" cy="13" r="3"/>',
  refresh: '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M3 21v-5h5"/>',
  checkCircle: '<path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><path d="m9 11 3 3L22 4"/>',
  alert: '<path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
  xCircle: '<circle cx="12" cy="12" r="10"/><path d="m15 9-6 6M9 9l6 6"/>',
  pen: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
  sparkles: '<path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9Z"/><path d="M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9Z"/>',
  chart: '<path d="M3 3v18h18"/><path d="M7 16v-3M12 16V8M17 16v-6"/>',
  trophy: '<path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6"/><path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18"/><path d="M4 22h16"/><path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22"/><path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22"/><path d="M18 2H6v7a6 6 0 0 0 12 0V2Z"/>',
  repeat: '<path d="m17 2 4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="m7 22-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/>',
  shuffle: '<path d="M16 3h5v5"/><path d="M4 20 21 3"/><path d="M21 16v5h-5"/><path d="m15 15 6 6"/><path d="m4 4 5 5"/>',
  home: '<path d="M3 9.5 12 3l9 6.5V20a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/><path d="M9 22v-8h6v8"/>',
  trash: '<path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M10 11v6M14 11v6"/>',
  lightbulb: '<path d="M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5"/><path d="M9 18h6"/><path d="M10 22h4"/>',
  trendingUp: '<path d="M3 17l6-6 4 4 8-8"/><path d="M14 7h7v7"/>',
  save: '<path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2Z"/><path d="M17 21v-8H7v8"/><path d="M7 3v5h8"/>',
  sliders: '<path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3"/><path d="M1 14h6M9 8h6M17 16h6"/>',
  flask: '<path d="M10 2v7.527a2 2 0 0 1-.211.896L4.72 20.55a1 1 0 0 0 .9 1.45h12.76a1 1 0 0 0 .9-1.45l-5.069-10.127A2 2 0 0 1 14 9.527V2"/><path d="M8.5 2h7"/><path d="M7 16h10"/>',
  history: '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l4 2"/>',
  clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
  hourglass: '<path d="M5 22h14"/><path d="M5 2h14"/><path d="M17 22v-4.172a2 2 0 0 0-.586-1.414L12 12l-4.414 4.414A2 2 0 0 0 7 17.828V22"/><path d="M7 2v4.172a2 2 0 0 0 .586 1.414L12 12l4.414-4.414A2 2 0 0 0 17 6.172V2"/>',
  flag: '<path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1Z"/><path d="M4 22v-7"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  expand: '<path d="M15 3h6v6"/><path d="M9 21H3v-6"/><path d="M21 3l-7 7"/><path d="M3 21l7-7"/>',
  move: '<path d="M9 3 12 6l3-3"/><path d="M12 6V2"/><path d="M9 21l3-3 3 3"/><path d="M12 18v4"/><path d="M3 9l3 3-3 3"/><path d="M6 12H2"/><path d="M21 9l-3 3 3 3"/><path d="M18 12h4"/>',
  upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m17 8-5-5-5 5"/><path d="M12 3v12"/>',
  clipboard: '<rect x="8" y="2" width="8" height="4" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/>',
  database: '<ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5v14a9 3 0 0 0 18 0V5"/><path d="M3 12a9 3 0 0 0 18 0"/>',
  merge: '<circle cx="6" cy="18" r="3"/><circle cx="18" cy="6" r="3"/><path d="M6 21V9a9 9 0 0 0 9 9"/>',
  scissors: '<circle cx="6" cy="6" r="3"/><path d="M8.12 8.12 12 12"/><path d="M20 4 8.12 15.88"/><circle cx="6" cy="18" r="3"/><path d="M14.8 14.8 20 20"/>',
  package: '<path d="M11 21.73a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73Z"/><path d="M12 22V12"/><path d="m3.3 7 7.7 4.42a2 2 0 0 0 2 0L20.7 7"/>',
  layers: '<path d="m12 2 10 5.5-10 5.5L2 7.5 12 2Z"/><path d="m2 12.5 10 5.5 10-5.5"/><path d="m2 17.5 10 5.5 10-5.5"/>',
  /* 笔记（便笺纸 + 横线，跟 fileText 同语言但更稀疏，暗示手写笔记） */
  note: '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6"/><path d="M8 13h8M8 16h4"/>',
  chevronLeft: '<path d="m15 18-6-6 6-6"/>',
  chevronRight: '<path d="m9 18 6-6-6-6"/>',
};
const ico = (name, size = 18, sw = 2.25) =>
  `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round">${ICO[name] || ''}</svg>`;

/* 实心图形库（SF Symbols 风格：色块/选中态内用实心白图形，更接近 iOS 应用图标） */
const FILL = {
  star: '<path d="M12 2.2 15.1 8.4l6.9 1-5 4.9 1.2 6.8-6.2-3.2-6.2 3.2 1.2-6.8-5-4.9 6.9-1L12 2.2Z"/>',
  target: '<path fill-rule="evenodd" d="M12 22a10 10 0 1 1 0-20 10 10 0 0 1 0 20Zm0-5a5 5 0 1 0 0-10 5 5 0 0 0 0 10Zm0-2.8a2.2 2.2 0 1 1 0-4.4 2.2 2.2 0 0 1 0 4.4Z"/>',
  book: '<path fill-rule="evenodd" d="M7 2h10a5 5 0 0 1 5 5v10a5 5 0 0 1-5 5H7a5 5 0 0 1-5-5V7a5 5 0 0 1 5-5Zm4 2v16h2V4h-2Z"/>',
  dice: '<path fill-rule="evenodd" d="M7.2 3h9.6A4.8 4.8 0 0 1 21.6 7.8v8.4a4.8 4.8 0 0 1-4.8 4.8H7.2a4.8 4.8 0 0 1-4.8-4.8V7.8A4.8 4.8 0 0 1 7.2 3ZM8 8.2h1.6v1.6H8V8.2Zm6.4 0h1.6v1.6h-1.6V8.2ZM8 14.2h1.6v1.6H8v-1.6Zm6.4 0h1.6v1.6h-1.6v-1.6ZM12 11.2h1.6v1.6H12v-1.6Z"/>',
  sparkles: '<path d="M12 2.6l1.9 5.5 5.5 1.9-5.5 1.9-1.9 5.5-1.9-5.5L4.6 10l5.5-1.9L12 2.6Zm6.9 13.4 1.1 3.3 3.3 1.1-3.3 1.1-1.1 3.3-1.1-3.3-3.3-1.1 3.3-1.1 1.1-3.3Z"/>',
  database: '<path fill-rule="evenodd" d="M3 5a9 3 0 0 1 18 0v14a9 3 0 0 1-18 0V5ZM4.4 12.2c0-1.1 3.4-2 7.6-2s7.6.9 7.6 2-3.4 2-7.6 2-7.6-.9-7.6-2Zm0 7.2c0-1.1 3.4-2 7.6-2s7.6.9 7.6 2-3.4 2-7.6 2-7.6-.9-7.6-2Z"/>',
  note: '<path fill-rule="evenodd" d="M13.5 2H6.5A2.5 2.5 0 0 0 4 4.5v15A2.5 2.5 0 0 0 6.5 22h11a2.5 2.5 0 0 0 2.5-2.5V8.5L13.5 2Zm1 2.1L18.9 8.5H14.5V4.1ZM8 11h8v2H8v-2Zm0 4h5v2H8v-2Z"/>',
  /* 学习闭环模组（速算/复习）用的实心图标，与其它 quick-item 保持同一视觉语言 */
  repeat: '<path fill-rule="evenodd" d="M17 2l4 4-4 4V6.5h-3A4.5 4.5 0 0 0 9.5 11v1h-2v-1A6.5 6.5 0 0 1 14 4.5h3V2ZM7 22l-4-4 4-4v3.5h3A4.5 4.5 0 0 0 14.5 13v-1h2v1A6.5 6.5 0 0 1 10 19.5H7V22Z"/>',
  zap: '<path d="M13.5 1.5 3 14.2h7.4L9.6 22.5 21 9.6h-7.6l.1-8.1Z"/>',
};
// 实心图标表只有 9 个常用图标（hourglass / chart / folder / grid 等不在其中）；
// 以前直接返回空 SVG 会导致图标块只剩纯色方块，这里回退到描边图标库，保证永远有图形
const fico = (name, size = 24) => {
  if (FILL[name]) return `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="currentColor">${FILL[name]}</svg>`;
  if (ICO[name]) return ico(name, size, 2.15);
  return ico('sparkles', size, 2.15);
};

/* 模块/章节图标多彩平涂色板：轮换用苹果系统色，去掉紫罗兰（旧紫色方案的视觉遗留） */
const MOD_TINTS = ['tint-blue', 'tint-green', 'tint-orange', 'tint-cyan', 'tint-red'];
const modTint = (i) => MOD_TINTS[Math.abs(i) % MOD_TINTS.length];

const store = {
  subjects: [],
  state: { view: 'home', subject: null, chapter: null, mode: null, questions: [], idx: 0, results: [], answers: [], timing: null },
  wrong: JSON.parse(localStorage.getItem('wrong_questions') || '[]'), // [{id, content, answer, myAnswer, subject, chapter, time}]
  fav: new Set(), // 收藏题 id（服务端跨设备同步）
  notes: new Set(), // 笔记题 id（服务端跨设备同步；做题页「查看笔记/添加笔记」状态切换）
  noteMap: new Map(), // 笔记题 id → 笔记内容（弹层预填用，预载时与 notes 一起填充）
  navStack: [], // 导航栈：{name, subject, category, paperId, chapter, mock}，goBack 时逐级回退
  // 自定义刷题筛选（2026-08）：面板保存后，专项练习模块刷题按此出题；mode=practice|recite，year=all|3|5|10，difficulty=easy|balanced|hard|random
  customConfig: Object.assign({ mode: 'practice', year: '10', difficulty: 'random', count: 15 }, JSON.parse(localStorage.getItem('custom_practice_cfg') || '{}')),
};

// ---------- 答题辅助 ----------
const LETTERS = 'ABCDEFGH';
/** 前端判分（客观题）：返回 { ok, correct:number[], valid }；valid=false 表示无标准答案 */
function judge(q, sel) {
  const selected = (Array.isArray(sel) ? sel : [sel]).map(Number);
  const ans = String(q.answer ?? '').trim();
  // 多选：JSON 数组 或 逗号分隔数字（"0,1,2"）；兼容双层 JSON（如 "[[2,3]]"，JSON.parse 后取第一层）
  if (ans.startsWith('[')) {
    let parsed = JSON.parse(ans);
    if (Array.isArray(parsed) && parsed.length && Array.isArray(parsed[0])) parsed = parsed[0];
    const correct = parsed.map(Number);
    return { ok: correct.length === selected.length && correct.every((v) => selected.includes(v)), correct, valid: true };
  }
  if (ans && /^[\d,\s]+$/.test(ans) && ans.includes(',')) {
    const correct = ans.split(',').map(Number);
    return { ok: correct.length === selected.length && correct.every((v) => selected.includes(v)), correct, valid: true };
  }
  // 判断/无选项题
  if (!(q.options || []).length) {
    if (!ans) return { ok: false, correct: [], valid: false };
    const a = Number(ans);
    return { ok: selected[0] === a, correct: [a], valid: true };
  }
  // 单选：answerIndex 优先，其次单数字 answer
  if (q.answerIndex != null && q.answerIndex >= 0) {
    return { ok: selected[0] === q.answerIndex, correct: [q.answerIndex], valid: true };
  }
  if (ans && /^\d+$/.test(ans)) {
    const a = Number(ans);
    return { ok: selected[0] === a, correct: [a], valid: true };
  }
  return { ok: false, correct: [], valid: false }; // 真正无答案
}
function fmtTime(sec) {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}
function startTimer(limitSec, resume) {
  const s = store.state;
  if (s.timing && s.timing.timerId) clearInterval(s.timing.timerId);
  // limitSec > 0 → 考试倒计时模式（组卷）：剩余时间递减，到 0 自动交卷；否则为正计时（普通练习）
  if (resume && typeof resume === 'object') {
    s.timing = { elapsed: Number(resume.elapsed) || 0, running: true, timerId: null, limit: limitSec > 0 ? limitSec : null, remaining: limitSec > 0 ? Math.max(0, Number(resume.remaining) || 0) : 0 };
  } else {
    s.timing = { elapsed: 0, running: true, timerId: null, limit: limitSec > 0 ? limitSec : null, remaining: limitSec > 0 ? limitSec : 0 };
  }
  const tick = () => {
    const t = s.timing;
    if (!t || !t.running) return;
    t.elapsed++;
    if (t.elapsed % 30 === 0) { try { quizSnapSave(true); } catch { /* ignore */ } }
    if (t.limit) {
      t.remaining--;
      if (t.remaining === 600 && !t.warn10) {
        t.warn10 = true;
        const un = (s.questions || []).filter((_, i) => !s.answers[i] || s.answers[i].selected == null).length;
        if (un > 0) toast('⏰ 还剩 10 分钟，还有 ' + un + ' 题未答');
      }
      if (t.remaining === 300 && !t.warn5) {
        t.warn5 = true;
        const un2 = (s.questions || []).filter((_, i) => !s.answers[i] || s.answers[i].selected == null).length;
        toast('⏰ 还剩 5 分钟' + (un2 ? '，还有 ' + un2 + ' 题未答' : '，抓紧检查'));
      }
      const cq = s.questions && s.questions[s.idx];
      const spent = cq && cq._t0 ? Math.round((Date.now() - cq._t0) / 1000) : 0;
      const perQ = t.limit / ((s.questions || []).length || 1);
      if (spent > Math.max(90, perQ * 2.2) && t._qWarn !== s.idx) { t._qWarn = s.idx; toast('⏰ 这题已 ' + spent + ' 秒，该跳就跳'); }
      if (t.remaining <= 0) {
        t.remaining = 0;
        t.running = false;
        clearInterval(t.timerId);
        t.timerId = null;
        renderTimerText();
        toast('考试时间到，已自动交卷');
        submitExam(true);
        return;
      }
    }
    renderTimerText();
  };
  s.timing.timerId = setInterval(tick, 1000);
  renderTimerText();
}
/** 计时条文本：倒计时模式显示剩余时间，正计时模式显示已用时间 */
function renderTimerText() {
  const s = store.state;
  const el = $('#timer-text');
  if (!el || !s.timing) return;
  el.textContent = s.timing.limit ? fmtTime(s.timing.remaining) : fmtTime(s.timing.elapsed);
  renderPaceLine();
}
function pauseToggle() {
  if (QUIZ_STRICT) { toast('全真模考不允许暂停'); return; }
  const s = store.state;
  if (!s.timing) return;
  s.timing.running = !s.timing.running;
  const btn = $('#btn-pause');
  if (btn) btn.innerHTML = s.timing.running ? ico('pause', 14) : ico('play', 14);
  renderTimerText();
}
/** 是否处于暂停状态（暂停期间题目完全冻结：不能作答/排除/翻题/看解析/交卷） */
function paused() {
  const t = store.state.timing;
  return !!(t && !t.running);
}
/** 上一题（按钮与滑动共用；暂停时冻结） */
function prevQuestion() {
  const s = store.state;
  if (paused()) { toast('已暂停，先点继续再操作'); return; }
  confirmPendingMulti();   // 多选已选未确认 → 切题时自动判分（不点确认也算已作答）
  stampCost(s.idx);
  if (s.idx > 0) { s.idx--; renderQuestion(); } else toast('已是第一题');
}
/** 下一题（按钮与滑动共用；暂停时冻结） */
function nextQuestion() {
  const s = store.state;
  if (paused()) { toast('已暂停，先点继续再操作'); return; }
  confirmPendingMulti();
  stampCost(s.idx);
  const total = s.questions.length;
  if (s.idx < total - 1) { s.idx++; renderQuestion(); } else toast('已是最后一题，可交卷');
}
/** 多选已选未确认时自动判分（滑动切题 = 隐含确认；单选本就在 recordAnswer 判分，此处只处理多选） */
function confirmPendingMulti() {
  const s = store.state;
  const i = s.idx;
  const q = s.questions[i];
  if (!q) return;
  const ans = String(q.answer ?? '').trim();
  const isMulti = ans.startsWith('[') || (/^[\d,\s]+$/.test(ans) && ans.includes(','));
  const a = s.answers[i];
  if (!isMulti || !a || a.selected == null || a.selected.length === 0) return;
  if (a.correct != null) return; // 已确认过
  const j = judge(q, a.selected);
  a.correct = j.valid ? j.ok : null;
}
function stopTimer() {
  const s = store.state;
  if (s.timing && s.timing.timerId) clearInterval(s.timing.timerId);
}
/** 累计当前题用时 */
function stampCost(idx) {
  const s = store.state;
  const q = s.questions[idx];
  if (!q || !q._t0) return;
  const cost = Date.now() - q._t0;
  if (!s.answers[idx]) s.answers[idx] = { selected: null, correct: null, costMs: 0 };
  s.answers[idx].costMs = (s.answers[idx].costMs || 0) + cost;
  delete q._t0;
}
/** 记录答案并（客观题）自动下一题；背题模式（backMode）判分展示反馈后不跳题 */
function recordAnswer(q, sel) {
  const s = store.state;
  stampCost(s.idx);
  const j = judge(q, sel);
  if (!s.answers[s.idx]) s.answers[s.idx] = { selected: null, correct: null, costMs: 0 };
  s.answers[s.idx].selected = (Array.isArray(sel) ? sel : [sel]).map(Number).sort((a, b) => a - b);
  s.answers[s.idx].correct = j.valid ? j.ok : null; // 无答案题 correct=null
  // 间隔重复排期：答对升档、答错回 1 天（主观题 valid=false 不参与）
  if (j.valid) {
    srsOnAnswer(q.id, j.ok, j.costMs);
    s._srsDone = s._srsDone || new Set();
    s._srsDone.add(String(q.id));
  }
  try { quizSnapSave(true); } catch { /* ignore */ }
  // 背题模式：展示对错 + 解析，选项锁定，不自动跳题、不自动交卷
  if (s.backMode) {
    showAnswerFeedback(q, j, s.answers[s.idx].selected);
    return;
  }
  // 最后一题：无漏答自动交卷
  if (s.idx >= s.questions.length - 1) {
    const unanswered = s.questions.map((_, i) => i).filter((i) => !s.answers[i] || s.answers[i].selected == null);
    if (!unanswered.length) submitExam();
    else toast(`已答完，还有 ${unanswered.length} 题未答，可交卷或继续检查`);
    return;
  }
  s.idx++;
  renderQuestion();
}

/** 背题模式判分反馈：对错横幅 + 答案对照 + 解析 + 选项锁定 + 「下一题」按钮（不自动跳转） */
/**
 * 相关方法：把当前题目的章节/题干关键词映射到方法库技能（技能地图分级 → 答题时可用）
 * 命中后显示技能名 + 一句说明，点击跳到方法库。
 */
function pickRelatedSkills(q, skills) {
  if (!Array.isArray(skills) || !skills.length) return [];
  const text = String((q && (q.chapter || '') + ' ' + (q.content || '')) || '');
  const RULES = [
    ['资料', ['资料分析', '增长', '比重', '平均数', '倍数', '资料']],
    ['数量', ['数量关系', '工程', '行程', '概率', '排列组合', '浓度', '几何', '牛吃草']],
    ['判断', ['判断推理', '图形推理', '定义判断', '类比推理', '逻辑判断', '削强', '削弱', '加强']],
    ['言语', ['言语理解', '片段阅读', '逻辑填空', '语句', '主旨', '成语']],
    ['申论', ['申论', '归纳概括', '综合分析', '大作文', '文章写作', '提出对策']],
    ['常识', ['常识判断', '政治理论', '法律', '时政', '人文', '科技']],
  ];
  const hitGroups = new Set();
  for (const [key, words] of RULES) if (words.some((w) => text.includes(w))) hitGroups.add(key);
  const scored = [];
  for (const sk of skills) {
    const blob = String((sk.name || '') + ' ' + (sk.description || '')).trim();
    let score = 0;
    for (const g of hitGroups) {
      const words = (RULES.find((r) => r[0] === g) || [])[1] || [];
      for (const w of words) if (blob.includes(w)) score += 2;
    }
    if (score > 0) scored.push({ sk, score });
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, 2).map((x) => x.sk);
}

/** 拉取技能列表（进程内缓存一次，答题时不重复请求） */
async function loadSkillsForExplain() {
  if (loadSkillsForExplain._c) return loadSkillsForExplain._c;
  try {
    const d = await api('/api/skills');
    loadSkillsForExplain._c = Array.isArray(d) ? d : (d.skills || []);
  } catch { loadSkillsForExplain._c = []; }
  return loadSkillsForExplain._c;
}

/** 在答题反馈里插入「相关方法」区块 */
async function appendRelatedSkills(q, box) {
  try {
    const skills = await loadSkillsForExplain();
    const matched = pickRelatedSkills(q, skills);
    if (!matched.length) return;
    const wrap = el('div', 'rel-skills');
    wrap.innerHTML = '<div class="rel-title">' + ico('folder', 14) + ' 相关方法（来自方法库）</div>'
      + matched.map((sk) => '<div class="rel-item" data-id="' + esc(String(sk.id || '')) + '"><b>' + esc(sk.name || '') + '</b>'
        + '<div class="muted">' + esc(String(sk.description || '').slice(0, 90)) + '</div></div>').join('');
    const btn = el('button', 'btn btn-ghost btn-sm', '查看全部方法 →');
    btn.style.marginTop = '6px';
    btn.onclick = () => renderSkillLibrary();
    wrap.appendChild(btn);
    wrap.querySelectorAll('.rel-item').forEach((row) => { row.onclick = () => renderSkillLibrary(); });
    const anchor = box.querySelector('.action-row');
    if (anchor) box.insertBefore(wrap, anchor);
    else box.appendChild(wrap);
  } catch { /* 忽略 */ }
}
function showAnswerFeedback(q, j, selected) {
  const s = store.state;
  const view = $('#view');
  // 选项锁定 + 对错着色（正确项绿、误选项红）
  view.querySelectorAll('.option').forEach((b, i) => {
    b.classList.add('locked');
    if (j.correct.includes(i)) b.classList.add('correct');
    else if (selected.includes(i)) b.classList.add('wrong');
  });
  const cf = $('#btn-confirm');
  if (cf) cf.disabled = true;
  const old = $('#answer-feedback');
  if (old) old.remove();
  const box = el('div', 'answer-box');
  box.id = 'answer-feedback';
  const okTxt = j.valid ? (j.ok ? '回答正确' : '回答错误') : '本题无标准答案';
  const fbqid = q.questionId ?? q.id;
  box.innerHTML = `
    <div class="ab-title ${j.valid ? (j.ok ? 'ok' : 'no') : ''}">${ico(j.valid ? (j.ok ? 'checkCircle' : 'xCircle') : 'alert', 16)} ${okTxt}</div>
    <div class="answer-cmp" style="margin:0 0 10px">
      <span class="cmp-item"><i class="cmp-dot mine"></i>我的答案 <b>${selected.map((x) => LETTERS[x]).join('') || '—'}</b></span>
      <span class="cmp-item"><i class="cmp-dot right"></i>正确答案 <b>${j.correct.map((x) => LETTERS[x]).join('') || '见解析'}</b></span>
    </div>
    ${(!j.ok && j.valid) ? `<div class="reason-row" id="reason-row" style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin:0 0 10px;font-size:12px">
      <span class="muted">为什么错？</span>
      ${REASON_OPTIONS.map((r) => `<span class="chip" data-reason="${r}">${r}</span>`).join('')}
      <span class="muted" id="reason-done"></span>
    </div>` : ''}
    ${q.analysis ? `<div class="ab-body" style="margin:0 0 10px">${esc(q.analysis)}</div>` : ''}
    <div class="conf-row" data-conf-row>
      <span class="muted">这题的把握：</span>
      <span class="chip conf-chip" data-conf="sure">确定</span>
      <span class="chip conf-chip" data-conf="unsure">拿不准</span>
      <span class="chip conf-chip" data-conf="guess">蒙的</span>
      <span class="muted conf-note"></span>
    </div>
    <div class="action-row" style="margin-bottom:6px">
      <button class="btn btn-ghost ${store.notes.has(String(fbqid)) ? 'on' : ''}" data-note-btn="${String(fbqid)}" id="btn-note-fb">${ico('pen', 14)} ${noteBtnLabel(fbqid)}</button>
      <button class="btn btn-ghost" id="btn-doubt">${ico("alert", 15)} 存疑（之后复查）</button>
      <button class="btn btn-ghost" id="btn-ai-explain-fb">${ico('sparkles', 15)} AI 讲本题（简版 · 省 token）</button>
      <button class="btn btn-ghost" id="btn-ai-explain-full">${ico('bookOpen', 15)} 详细版</button>
      <button class="btn btn-ghost" id="btn-variant">${ico('flask', 15)} 变式训练（同考点 3 题）</button>
      <button class="btn btn-ghost" id="btn-reverse">${ico('pen', 15)} 反向出题（我来改编）</button>
      <button class="btn btn-ghost" id="btn-socratic">${ico('sparkles', 15)} AI 追问我（不给解析）</button>
    </div>
    <div id="ai-explain-result-fb" style="display:none"></div>
    <button class="btn btn-primary btn-block" id="btn-fb-next">下一题</button>
  `;
  view.appendChild(box);
  wireConfidence(box, q);
  appendRelatedSkills(q, box);
  box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  $('#btn-note-fb').onclick = () => openNoteSheet(q);
  const reasonRow = box.querySelector('#reason-row');
  if (reasonRow) {
    reasonRow.querySelectorAll('.chip').forEach((chip) => {
      chip.onclick = async () => {
        const reason = chip.dataset.reason;
        reasonRow.querySelectorAll('.chip').forEach((c) => c.classList.toggle('on', c === chip));
        try {
          await api('/api/records/reason', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ questionId: String(fbqid), reason }) });
          const d = box.querySelector('#reason-done');
          if (d) d.textContent = '已记录：' + reason;
        } catch (e) { toast('标记失败：' + e.message); }
      };
    });
  }
  $('#btn-ai-explain-fb').onclick = () => explainQuestion(q, selected, j.correct, box, { brief: true });
  $('#btn-ai-explain-full').onclick = () => explainQuestion(q, selected, j.correct, box, { brief: false });
  const doubtBtn = document.getElementById('btn-doubt');
  if (doubtBtn) {
    doubtBtn.onclick = async () => {
      try {
        await api('/api/doubts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ questionId: String(q.questionId ?? q.id), subject: q.subjectName || '', chapter: q.chapter || '', reason: '做题存疑' }) });
        doubtBtn.textContent = '已存疑 ✓';
        doubtBtn.disabled = true;
      } catch (e) { toast('标记失败：' + e.message); }
    };
  }
  $('#btn-variant').onclick = () => variantTrain(q);
  $('#btn-reverse').onclick = () => openReverseSheet(q);
  $('#btn-socratic').onclick = () => openSocraticSheet(q, j.correct);
  $('#btn-fb-next').onclick = () => { box.remove(); nextQuestion(); };
  if (s.idx >= s.questions.length - 1) toast('已是最后一题，点「交卷」结束');
}

function saveWrong() {
  localStorage.setItem('wrong_questions', JSON.stringify(store.wrong.slice(0, 500)));
}

// ---------- 视图切换 ----------
// 底部 Dock 活动滑块：跟随选中项平移（弹性过渡，DawnUI 标签栏思路）
let __navPillReady = false;
function syncNavPill() {
  const nav = document.getElementById('bottom-nav');
  const pill = nav && nav.querySelector('.nav-pill');
  const active = nav && nav.querySelector('.nav-item.active');
  if (!pill || !active || !nav.offsetWidth) return;
  const w = Math.max(0, active.offsetWidth - 10);
  if (!w) return;
  const x = active.offsetLeft + 5;
  if (!__navPillReady) {
    pill.style.transition = 'none';
    pill.style.width = w + 'px';
    pill.style.transform = `translateX(${x}px)`;
    requestAnimationFrame(() => { __navPillReady = true; pill.style.transition = ''; });
  } else {
    pill.style.width = w + 'px';
    pill.style.transform = `translateX(${x}px)`;
  }
}
window.addEventListener('resize', () => { try { syncNavPill(); } catch { /* ignore */ } });

function setView(name) {
  // 离开做题页：停掉旧计时器（否则后台空跑，每 30s 会拿旧题覆盖断点快照/到点误交卷）
  try { if (store.state.timing && store.state.timing.timerId) stopTimer(); } catch { /* ignore */ }
  cropSession++;          // 任何页面切换：使未完成的裁剪会话失效
  closeCropEditor();      // 清理可能残留的裁剪器 overlay
  if (name !== 'speed') sdStopTimer(); // 离开速算训练页：停掉倒计时，避免后台空跑
  store.state.view = name;
  const navBtns = document.querySelectorAll('#bottom-nav .nav-item');
  navBtns.forEach((b) => b.classList.toggle('active', b.dataset.nav === name));
  const showNav = ['home', 'bank', 'train', 'review', 'me'].includes(name);
  $('#bottom-nav').style.display = showNav ? 'flex' : 'none';
  $('#view').classList.toggle('no-bottom', !showNav);
  $('#view').removeAttribute('data-exam'); // 离开做题页：滑动切题/长按排除失效
  $('#btn-back').style.visibility = (name === 'home') ? 'hidden' : 'visible';
  try { syncNavPill(); } catch { /* ignore */ }
}

function goBack() {
  // 离开申论整卷考场：必须停掉 180 分钟倒计时（否则后台 interval 到期会把当前页顶成「交卷」结果）
  if (store.state.view === 'shenlun-exam') { try { sleStopTimer(); slExamState = null; } catch { /* ignore */ } }
  const stack = store.navStack;
  stack.pop(); // 移除当前页
  const top = stack[stack.length - 1];
  if (!top) { renderHome(); return; }
  if (top.name === 'subject') renderSubject(top.subject, true);
  else if (top.name === 'category') renderCategory(top.subject, top.category, true);
  else if (top.name === 'paper-detail') renderPaperDetail(top.subject, top.paperId, true);
  else if (top.name === 'practice') renderPractice(top.subject, top.chapter || null, null, top.mock ?? '0', true);
  else if (top.name === 'wrong') { wState.tab = DEFAULT_MODULE_TAB; renderWrong(); } // 重置 tab，避免退回时又落回「自定义题库」把返回键吃掉
  else if (top.name === 'wrong-list') renderWrongList(top.groupKey, top.subKey, top.subName, true);
  else if (top.name === 'fav') renderFavorites(true);
  else if (top.name === 'fav-list') renderFavList(top.groupKey, top.subKey, top.subName, true);
  else if (top.name === 'notes') renderNotes(true);
  else if (top.name === 'notes-list') renderNotesList(top.groupKey, top.subKey, top.subName, true);
  else if (top.name === 'review-plan') renderTodayReview(true);
  else if (top.name === 'custom-bank') renderCustomBank(true);
  else if (top.name === 'workbooks') renderWorkbooks(true);
  else if (top.name === 'workbook-detail') renderWorkbookDetail(top.batchId, top.wbName, true);
  else if (top.name === 'photo-wrong') renderPhotoWrong(true);
  else if (top.name === 'skill-builder') renderSkillBuilder(true);
  else if (top.name === 'pdf-to-bank') renderPdfToBank(true);
  else if (top.name === 'pdf-segment') renderPdfSegment(true);
  else if (top.name === 'sl-answer-import') renderShenlunAnswerImport(true);
  else if (top.name === 'radar') renderRadar(true);
  else if (top.name === 'interleave') renderInterleave(true);
  else if (top.name === 'skip-training') renderSkipTraining(true);
  else if (top.name === 'keyword-drill') renderKeywordDrill(true);
  else if (top.name === 'skill-library') renderSkillLibrary(true);
  else if (top.name === 'formula-drill') renderFormulaDrill(true);
  else if (top.name === 'backup') renderBackup(true);
  else if (top.name === 'quantity') renderQuantity(true);
  else if (top.name === 'ai') renderAiSettings(true);
  else if (top.name === 'ai-usage') renderAiUsage(true);
  else if (top.name === 'doubts') renderDoubtReview(true);
  else if (top.name === 'heatmap') renderDistillHeatmap(true);
  else if (top.name === 'report') renderReviewReport(true);
  else if (top.name === 'cards') renderKnowledgeCards(true);
  else if (top.name === 'shenlun-exam') renderShenlunExam(true);
  else if (top.name === 'shenlun-grades') renderShenlunGrades(true);
  else if (top.name === 'ai-daily') renderAiDaily(top.kind || 'shizheng', true);
  else if (top.name === 'ai-quiz') renderAiDailyQuiz(true);
  else if (top.name === 'pdfocr') renderPdfOcrImport(true);
  else if (top.name === 'search') renderSearch(top.q || '', true);
  else if (top.name === 'speed') renderSpeedDrill(true);
  else if (top.name === 'pressure') renderPressureDrill(true);
  else if (top.name === 'ask-drill') renderAskDrill(true);
  else if (top.name === 'topic-drill') renderTopicDrill(true);
  else if (top.name === 'gongji') renderGongjiStudio(true);
  else if (top.name === 'trend') renderStudyTrend(true);
  else if (top.name === 'weekly') renderWeeklyReport(true);
  else if (top.name === 'shenlun') renderShenlunStudio(true);
  else if (top.name === 'verbal') renderVerbal(true);
  else if (top.name === 'custom-import') renderImport(true);
  else if (top.name === 'notes-random') renderNotesRandom(true);
  else if (top.name === 'paper-preview') renderHome();
  else if (top.name === 'bank') renderBankTab(true);
  else if (top.name === 'train') renderTrainTab(true);
  else if (top.name === 'review') renderReviewTab(true);
  else if (top.name === 'me') renderMeTab(true);
  else if (top.name === 'workbook-review') renderWorkbookReview(top.batchId, top.wbName, true);
  else if (top.name === 'custom-batch') renderCustomBatch(top.batchId, true);
  else if (top.name === 'skill-import') renderAiSettings(true);
  else renderHome();
}

/** 退出单题重练：弹出 single 与来源层（wrong/fav）两层，避免残留污染后续导航 */
function exitSingle() {
  const stack = store.navStack;
  const src = stack[stack.length - 2]; // single 之下的来源层
  stack.pop(); // single
  stack.pop(); // 来源层
  if (src && src.name === 'wrong-list') renderWrongList(src.groupKey, src.subKey, src.subName, true);
  else if (src && src.name === 'fav') renderFavorites();
  else if (src && src.name === 'fav-list') renderFavList(src.groupKey, src.subKey, src.subName, true);
  else if (src && src.name === 'wrong') renderWrong();
  else if (src && src.name === 'notes') renderNotes();
  else if (src && src.name === 'notes-list') renderNotesList(src.groupKey, src.subKey, src.subName, true);
  else renderHome();
}

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(t._timer);
  t._timer = setTimeout(() => t.classList.remove('show'), 1800);
}

// ---------- 返回手势处理（标准方案：系统返回事件，非手写 touch 监听） ----------
// Android 的系统手势导航（左缘右滑/右缘左滑/底部上滑）与硬件返回键统一触发 backButton 事件
// （Capacitor App 插件，官方文档推荐做法）——比自监听 touch 可靠：不与系统手势抢事件、不受边缘像素判定影响。
// 层级处理：裁剪器 → 弹层 → 页面返回（goBack）→ 首页退出 App。
// 纯浏览器（联调）：无系统手势，保留轻量 touch 边缘监听作降级。
(function initBackHandler() {
  const App = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.App;
  if (App) {
    App.addListener('backButton', () => {
      const crop = document.querySelector('.crop-overlay');
      if (crop) { closeCropEditor(); return; }          // 裁剪器优先关闭
      const sheet = document.querySelector('.sheet-overlay');
      if (sheet) { sheet.remove(); return; }            // 弹层优先关闭
      const back = $('#btn-back');
      if (back && back.style.visibility !== 'hidden') { goBack(); return; } // 页面返回
      // 首页/无上级页面：不直接退出，2 秒内再按一次才退出（避免误滑直接退 App）
      const now = Date.now();
      if (window.__lastBackTs && now - window.__lastBackTs < 2000) {
        window.__lastBackTs = 0;
        App.exitApp();
        return;
      }
      window.__lastBackTs = now;
      toast('再按一次返回键退出 App');
    });
    return; // native：不注册 touch 监听（避免与系统手势冲突/双重返回）
  }
  if (!('ontouchstart' in window)) return;
  // 浏览器联调降级：左缘右滑 / 右缘左滑 → 返回
  const EDGE = 35, THRESHOLD = 60;
  let edge = null, sx = 0, sy = 0;
  document.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1) return;
    if (document.querySelector('.crop-overlay, .sheet-overlay')) return;
    const x = e.touches[0].clientX;
    if (x <= EDGE) edge = 'left';
    else if (x >= window.innerWidth - EDGE) edge = 'right';
    else edge = null;
    if (edge) { sx = e.touches[0].clientX; sy = e.touches[0].clientY; }
  }, { passive: true });
  document.addEventListener('touchmove', (e) => {
    if (!edge || e.touches.length !== 1) return;
    const dx = e.touches[0].clientX - sx, dy = e.touches[0].clientY - sy;
    const ok = edge === 'left' ? dx > THRESHOLD : dx < -THRESHOLD;
    if (ok && Math.abs(dx) > Math.abs(dy) * 1.4) {
      edge = null;
      const back = $('#btn-back');
      if (back && back.style.visibility !== 'hidden') goBack();
    }
  }, { passive: true });
  document.addEventListener('touchend', () => { edge = null; });
  document.addEventListener('touchcancel', () => { edge = null; });
})();

// ---------- 题目区滑动切题（左滑=下一题、右滑=上一题；仅做题态、仅屏幕中部，不与边缘返回手势冲突） ----------
(function initSwipeNav() {
  if (!('ontouchstart' in window)) return;
  const EDGE = 35, THRESHOLD = 70; // 边缘留给返回手势（native 走系统 backButton，浏览器联调走左/右缘滑动）
  let sx = 0, sy = 0, tracking = false;
  document.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1) return;
    if (!document.querySelector('#view[data-exam]')) return; // 非做题态
    if (paused()) return;                                    // 暂停冻结
    if (document.querySelector('.sheet-overlay, .crop-overlay')) return;
    const x = e.touches[0].clientX;
    if (x <= EDGE || x >= window.innerWidth - EDGE) return;  // 边缘不抢返回手势
    tracking = true;
    sx = e.touches[0].clientX;
    sy = e.touches[0].clientY;
  }, { passive: true });
  document.addEventListener('touchmove', (e) => {
    if (!tracking || e.touches.length !== 1) return;
    const dx = e.touches[0].clientX - sx, dy = e.touches[0].clientY - sy;
    // 横向位移优先且超阈值才翻题（避免与页面纵向滚动冲突）
    if (Math.abs(dx) > Math.abs(dy) * 1.4 && Math.abs(dx) > THRESHOLD) {
      tracking = false;
      if (dx < 0) nextQuestion(); else prevQuestion();
    }
  }, { passive: true });
  document.addEventListener('touchend', () => { tracking = false; });
  document.addEventListener('touchcancel', () => { tracking = false; });
})();

// ---------- 登录 / 个人中心 ----------
// ---------- 首页 ----------
/** 底部导航·题库：模块入口 + 组卷 */
async function renderBankTab(skipNav) {
  if (!skipNav) store.navStack.push({ name: 'bank' });
  setView('bank');
  $('#app-title').textContent = '题库';
  const view = $('#view');
  view.innerHTML = '<div class="spinner"></div>';
  try {
    const subjects = await api('/api/subjects');
    store.subjects = subjects;
    view.innerHTML = '';
    // 搜题入口
    const searchCard = el('div', 'card');
    searchCard.style.padding = '10px 12px';
    searchCard.innerHTML = '<div style="display:flex;gap:8px"><input class="sl-input" id="bank-search-input" placeholder="🔍 搜题：输入题干关键词…" style="min-height:0;height:40px;flex:1"><button class="btn btn-primary btn-sm" id="bank-search-btn">搜索</button></div>';
    view.appendChild(searchCard);
    $('#bank-search-btn').onclick = () => { const q = ($('#bank-search-input').value || '').trim(); if (q) renderSearch(q); };
    $('#bank-search-input').onkeydown = (e) => { if (e.key === 'Enter') { const q = ($('#bank-search-input').value || '').trim(); if (q) renderSearch(q); } };
    const grid = el('div', 'subject-grid');
    grid.style.paddingBottom = '96px';
    const customCard = el('div', 'subject-card custom-entry', `
      <span class="emoji tint-cyan">${fico('database', 30)}</span>
      <div class="name">自定义题库</div>
      <div class="desc">导入 PDF / Excel / Word，自由刷题</div>
      <div class="stat-line"><span id="bank-custom-count">加载中…</span></div>`);
    customCard.onclick = () => renderCustomBank();
    grid.appendChild(customCard);
    api('/api/custom/batches').then((d) => {
      const e0 = $('#bank-custom-count');
      if (e0) e0.innerHTML = d.batches.length ? `<b>${d.batches.length}</b> 个批次 · <b>${d.batches.reduce((s, b) => s + b.count, 0)}</b> 题` : '暂无批次，点击导入';
    }).catch(() => { const e0 = $('#bank-custom-count'); if (e0) e0.textContent = '点击导入'; });
    const tints = { '公务员·行测': 'tint-orange', '公务员·申论': 'tint-green', '事业编·综应': 'tint-violet', '事业编·职测': 'tint-blue' };
    for (const s of subjects) {
      const card = el('div', 'subject-card', `
        <span class="emoji ${tints[s.subjectName] || ''}">${SUBJECT_ICONS[s.subjectName] || ''}</span>
        <div class="name">${esc(s.subjectName)}</div>
        <div class="desc">${esc(SUBJECT_DESC[s.subjectName] || '')}</div>
        <div class="stat-line"><span><b>${s.papers}</b> 套</span><span><b>${s.done || 0}/${s.questions}</b> 题</span></div>`);
      card.onclick = () => renderSubject(s.subjectName);
      grid.appendChild(card);
    }
    view.appendChild(grid);
    const paperWrap = el('div', 'card');
    paperWrap.style.marginTop = '10px';
    paperWrap.innerHTML = `
      <div class="home-act" id="bank-paper"><span class="qi-ico qg-violet">${fico('target', 22)}</span>
        <div class="home-act-txt"><div class="home-act-title">智能组卷</div><div class="home-act-sub">按考纲自动配一套卷</div></div><span class="li-arrow">›</span></div>`;
    view.appendChild(paperWrap);
    $('#bank-paper').onclick = () => openPaperConfig();
  } catch (e) {
    view.innerHTML = `<div class="empty">加载失败：${esc(e.message)}</div>`;
  }
}

/** 底部导航·训练：各种练习模式 */
function renderTrainTab(skipNav) {
  if (!skipNav) store.navStack.push({ name: 'train' });
  setView('train');
  $('#app-title').textContent = '训练';
  const view = $('#view');
  view.innerHTML = '';
  const renderGroup = (title, sub, items) => {
    const card = el('div', 'card');
    card.innerHTML = `<div class="quick-head"><h3>${esc(title)}</h3><span class="muted">${esc(sub)}</span></div>` +
      items.map(([id, ic, cls, t, s2]) => `
        <div class="home-act" id="${id}"><span class="qi-ico ${cls}">${fico(ic, 22)}</span>
          <div class="home-act-txt"><div class="home-act-title">${esc(t)}</div><div class="home-act-sub">${esc(s2)}</div></div>
          <span class="li-arrow">›</span></div>`).join('');
    view.appendChild(card);
    for (const [id, , , , , fn] of items) { const n = document.getElementById(id); if (n) n.onclick = fn; }
  };
  renderGroup('练习模式', '整卷/节奏类训练', [
    ['tr-mock', 'hourglass', 'qg-orange', '全真模考', '官方卷型 / 自定义试卷 · 严格计时 · 配速条', () => openMockExamPicker()],
    ['tr-pressure', 'zap', 'qg-red', '高压训练', '观察先行 + 到点就跳（图推 30 秒）', () => renderPressureDrill()],
    ['tr-interleave', 'shuffle', 'qg-blue', '交错练习', '跨模块混排，练题型切换', () => renderInterleave()],
    ['tr-skip', 'target', 'qg-coral', '放弃训练', '限时逐题，练"该跳就跳"', () => renderSkipTraining()],
    ['tr-random', 'dice', 'qg-violet', '随机练习', '从当前题库随机抽题', () => { if (store.subjects[0]) renderPractice(store.subjects[0].subjectName, null, null, '0'); }],
  ]);
  renderGroup('专项练习 · 行测', '按模块/考点集中突破', [
    ['tr-quantity', 'dice', 'qg-amber', '数量关系', '统计 / 速练 / 考点 / AI 命题', () => renderQuantity()],
    ['tr-verbal', 'book', 'qg-blue', '言语理解', '片段阅读 / 逻辑填空 / AI 时政出题', () => renderVerbal()],
    ['tr-formula', 'chart', 'qg-violet', '只列式不算', '资料分析：选对算式不用算', () => renderFormulaDrill()],
    ['tr-ask', 'target', 'qg-amber', '四问识别', '只判断求什么量，不算数（资料分析审题）', () => renderAskDrill()],
    ['tr-topic', 'target', 'qg-green', '按考点练', '资料分析：ABRX/比重/盐水/比较/平均倍数', () => renderTopicDrill()],
    ['tr-speed', 'zap', 'qg-blue', '速算训练', '估算法、截位直除专项', () => renderSpeedDrill()],
  ]);
  renderGroup('专项练习 · 申论与公基', '主观题与常识积累', [
    ['tr-shenlun', 'note', 'qg-violet', '申论写作', '真题 + 给定材料勾画 + 采分点自评', () => renderShenlunStudio()],
    ['tr-shenlun-exam', 'hourglass', 'qg-green', '申论整卷模考', '整卷材料 + 全部题目 + 大作文 · 限时 180 分钟 · AI 批改', () => renderShenlunExam()],
    ['tr-ai-quiz', 'sparkles', 'qg-blue', '时政常识刷题', 'AI 时政 / 常识内容 → 3 题一组', () => renderAiDailyQuiz()],
    ['tr-gongji', 'book', 'qg-amber', '公基专项', '法律/政治/经济/公文/科技 按考点刷', () => renderGongjiStudio()],
  ]);
}


/** 底部导航·复习：错题/复习/诊断 */
async function renderReviewTab(skipNav) {
  if (!skipNav) store.navStack.push({ name: 'review' });
  setView('review');
  $('#app-title').textContent = '复习';
  const view = $('#view');
  view.innerHTML = '';
  const sections = [
    { title: '每日必做', sub: '先做题，再复盘', items: [
      ['rv-today', 'repeat', 'qg-coral', '今日复习', '按 FSRS 记忆曲线到期', () => renderTodayReview()],
      ['rv-wrong', 'book', 'qg-red', '错题本', '按模块查看 / 重做', () => renderWrong()],
      ['rv-weak', 'target', 'qg-green', '弱项突破', '按科目找最薄弱章节', () => openWeakSubjectSheet()],
    ] },
    { title: '诊断 · 复盘', sub: '看清哪里丢分', items: [
      ['rv-radar', 'target', 'qg-orange', '能力雷达', '六模块掌握度对比', () => renderRadar()],
      ['rv-report', 'chart', 'qg-green', '错因复盘', '近 30 天错题归因 · 哪类错最多 / 怎么补', () => renderReviewReport()],
      ['rv-trend', 'chart', 'qg-blue', '学情趋势', '近 7 天 vs 前 7 天：题量/正确率/速度', () => renderStudyTrend()],
      ['rv-weekly', 'clipboard', 'qg-violet', '学习周报', '本周 vs 上周：题量 / 正确率 / 薄弱章节 / 下周建议', () => renderWeeklyReport()],
      ['rv-doubts', 'alert', 'qg-amber', '疑点复核', '蒙对/半懂的题单独重练', () => renderDoubtReview()],
    ] },
    { title: '考点资料', sub: '考前扫一遍', items: [
      ['rv-heat', 'grid', 'qg-violet', '考点热力图', '资料分析 16 考点 · 题量 / 疑点 / 我的正确率', () => renderDistillHeatmap()],
      ['rv-cards', 'bookOpen', 'qg-blue', '考点一页纸', '资料分析 16 考点 · 方法/陷阱速览', () => renderKnowledgeCards()],
    ] },
  ];
  const allItems = [];
  for (const sec of sections) {
    const card = el('div', 'card rev-group');
    card.innerHTML = `<div class="rev-group-head"><b>${esc(sec.title)}</b><span>${esc(sec.sub)}</span></div>` +
      sec.items.map(([id, ic, cls, title, sub]) => `
        <div class="home-act" id="${id}"><span class="qi-ico ${cls}">${fico(ic, 22)}</span>
          <div class="home-act-txt"><div class="home-act-title">${esc(title)}</div><div class="home-act-sub">${esc(sub)}</div></div>
          <span class="li-arrow">›</span></div>`).join('');
    view.appendChild(card);
    for (const it of sec.items) allItems.push(it);
  }
  for (const [id, , , , , fn] of allItems) { const n = document.getElementById(id); if (n) n.onclick = fn; }
  api('/api/records/stats').then((s) => {
    const sub = document.querySelector('#rv-wrong .home-act-sub');
    if (sub) sub.textContent = s.wrong ? `待订正 ${s.wrong} 题` : '暂无错题';
  }).catch(() => {});
  try { const c = await buildTodayPrescription(); if (c) view.appendChild(c); } catch { /* 忽略 */ }
}

/** 底部导航·我的 */
function renderMeTab(skipNav) {
  // 版本信息（便于确认手机上是否装了最新包）
  (async () => {
    try {
      // version.json 是随包静态文件：直接 fetch，避免 App 本地模式下 api() 没有这条路由导致永远「加载中」
      const vRes = await fetch('version.json', { cache: 'no-store' });
      const v = vRes.ok ? await vRes.json() : {};
      const tags = await api('/api/tags?subject=' + encodeURIComponent('事业编·公基')).catch(() => []);
      const box = document.getElementById('me-version');
      if (box) box.innerHTML = 'App v' + (v.version || '?') + '（' + (v.code || '?') + '）· 题库标签 ' + ((Array.isArray(tags) ? tags : []).reduce((a, x) => a + (x.n || 0), 0) || 0) + ' 条';
    } catch { /* 忽略 */ }
  })();
  if (!skipNav) store.navStack.push({ name: 'me' });
  setView('me');
  $('#app-title').textContent = '我的';
  const view = $('#view');
  view.innerHTML = '';
  const items = [
    ['me-fav', 'star', 'qg-amber', '收藏', '收藏的题目', () => renderFavorites()],
    ['me-note', 'note', 'qg-green', '笔记', '做题时记的笔记', () => renderNotes()],
  ['me-ai-lib', 'folder', 'qg-violet', '时政常识库', 'AI 时政 / 常识 · 内容 + 见解 + 刷题', () => renderAiDaily('shizheng')],
    ['me-skillbuild', 'sparkles', 'qg-blue', '资料转技能', '上传讲义 → 蒸馏答题方法', () => renderSkillBuilder()],
    ['me-backup', 'database', 'qg-blue', '数据备份', '导出 / 导入学习数据', () => renderBackup()],
    ['me-skills', 'folder', 'qg-green', '方法库', '老师思路 / 答题方法', () => renderSkillLibrary()],
    ['me-usage', 'chart', 'qg-violet', 'AI 用量', '调用次数 / token / 预估费用', () => renderAiUsage()],
    ['me-ai', 'sparkles', 'qg-blue', 'AI 设置', '模型、提示词、技能绑定', () => renderAiSettings()],
  ];
  const card = el('div', 'card');
  card.innerHTML = items.map(([id, ic, cls, title, sub]) => `
    <div class="home-act" id="${id}"><span class="qi-ico ${cls}">${fico(ic, 22)}</span>
      <div class="home-act-txt"><div class="home-act-title">${esc(title)}</div><div class="home-act-sub">${esc(sub)}</div></div>
      <span class="li-arrow">›</span></div>`).join('');
  view.appendChild(card);
  for (const [id, , , , , fn] of items) { const n = document.getElementById(id); if (n) n.onclick = fn; }
  // 收藏 / 笔记数量 + 空状态引导
  Promise.all([api('/api/favorites/groups').catch(() => []), api('/api/notes/groups').catch(() => [])]).then(([fg, ng]) => {
    const sum = (arr) => (Array.isArray(arr) ? arr : []).reduce((s2, g) => s2 + (Number(g.count) || 0), 0);
    const f = sum(fg), nn = sum(ng);
    const fsub = document.querySelector('#me-fav .home-act-sub'); if (fsub) fsub.textContent = f ? `收藏 ${f} 题` : '还没有收藏 · 答题页右上角 ☆ 可收藏';
    const nsub = document.querySelector('#me-note .home-act-sub'); if (nsub) nsub.textContent = nn ? `笔记 ${nn} 条` : '还没有笔记 · 答题页底部「添加笔记」';
  }).catch(() => {});
  view.appendChild(el('div', 'muted', '<span id="me-version" style="font-size:11.5px">版本信息加载中…</span>')).style.marginTop = '14px';
}

async function renderHome() {
  if (store.navStack.length > 1) store.navStack.length = 0;
  QUIZ_STRICT = false; // 回到首页即退出模考严格模式
  closeImageOverlays(); // 回到首页时关闭任何残留的全屏层
  setView('home');
  $('#app-title').textContent = '你一定可以考上';
  const view = $('#view');
  view.innerHTML = '<div class="spinner"></div>';
  try {
    const [subjects, stats, dstats, aiDaily] = await Promise.all([
      api('/api/subjects'),
      api('/api/records/stats').catch(() => null),
      api('/api/distill/stats?subject=' + encodeURIComponent('公务员·行测')).catch(() => null),
      api('/api/ai-daily').catch(() => null),
    ]);
    store.subjects = subjects;
    view.innerHTML = '';

    // 顶部问候条：日期 + 连续打卡
    const dd = new Date();
    const wk = ['日', '一', '二', '三', '四', '五', '六'][dd.getDay()];
    const streak = checkinStreak();
    const hello = el('div', 'home-hello');
    hello.innerHTML = `<div class="hh-left"><b>${dd.getMonth() + 1} 月 ${dd.getDate()} 日</b><span>周${wk}</span></div>
      <div class="hh-right">${streak ? `<span class="hh-fire">🔥 连续 ${streak} 天</span>` : '<span class="hh-fire hh-off">今天还没打卡</span>'}</div>`;
    view.appendChild(hello);

    // Hero：学习档案
    const hasData = stats && stats.total > 0;
    const hero = el('div', 'hero', `
      <div class="hero-eyebrow">EXAM ARCHIVE · ${hasData ? '你的学习档案' : '新档案'}</div>
      <div class="hero-title">${hasData ? '继续保持，坚持就是上岸' : '开始刷第一道题'}</div>
      <div class="hero-stats">
        <div class="hero-stat"><div class="hs-num">${hasData ? stats.total : 0}</div><div class="hs-label">累计做题</div></div>
        <div class="hero-stat"><div class="hs-num">${hasData ? stats.rate + '%' : '—'}</div><div class="hs-label">正确率</div></div>
        <div class="hero-stat"><div class="hs-num">${hasData ? stats.wrong : 0}</div><div class="hs-label">待订错题</div></div>
      </div>
      <button class="hero-cta" id="hero-cta">${ico('play', 15)} 继续学习</button>
    `);
    view.appendChild(hero);
    $('#hero-cta').onclick = () => { if (store.subjects[0]) renderPractice(store.subjects[0].subjectName, null, null, '0'); };
    try { appendResumeCard(view); } catch { /* ignore */ }

    // 记忆提醒：FSRS 到期 / 逾期
    try {
      const ssz = srsStats();
      if (ssz.due > 0) {
        const all = srsLoad(); const now = Date.now(); let overdueN = 0;
        for (const k of Object.keys(all)) { if (!all[k].due || all[k].due <= now) { const inf = srsDueInfo(k); if (inf && inf.overdue > 0) overdueN++; } }
        const dueCard = el('div', 'card due-banner');
        dueCard.innerHTML = `<div class="due-ico">🔔</div><div class="due-txt"><div class="due-title">记忆提醒：${ssz.due} 题到期${overdueN ? `（${overdueN} 题已逾期）` : ''}</div><div class="due-sub">按遗忘曲线，今天该复习这些错题了</div></div><button class="btn btn-primary btn-sm" id="due-go">去复习</button>`;
        view.appendChild(dueCard);
        dueCard.querySelector('#due-go').onclick = () => renderTodayReview();
      }
    } catch { /* ignore */ }

    // 今日学习计划（错题 → 弱项 → 时政）
    view.appendChild(buildTodayPlanCard(stats, dstats, aiDaily));

    // 高频四宫格
    const actCard = (id, ic, cls, title, sub) => `
      <div class="home-act" id="${id}">
        <span class="qi-ico ${cls}">${fico(ic, 22)}</span>
        <div class="home-act-txt"><div class="home-act-title">${esc(title)}</div><div class="home-act-sub">${esc(sub)}</div></div>
        <span class="li-arrow">›</span>
      </div>`;
    const quick = el('div', 'card home-quick', `
      <div class="home-row">
        ${actCard('quick-review', 'repeat', 'qg-coral', '今日复习', '按记忆曲线排的到期题')}
        ${actCard('quick-wrong', 'book', 'qg-red', '错题回炉', '只练做错过的题')}
      </div>
      <div class="home-row">
        ${actCard('quick-mock', 'hourglass', 'qg-orange', '全真模考', '严格计时 · 不可暂停')}
        ${actCard('quick-paper', 'target', 'qg-violet', '智能组卷', '按考纲自动配卷')}
      </div>
    `);
    view.appendChild(quick);
    $('#quick-review').onclick = () => renderTodayReview();
    $('#quick-wrong').onclick = () => renderWrong();
    $('#quick-mock').onclick = () => openMockExamPicker();
    $('#quick-paper').onclick = () => openPaperConfig();
    try {
      const ss = srsStats();
      const sub = document.querySelector('#quick-review .home-act-sub');
      if (sub && ss.due) sub.textContent = '到期 ' + ss.due + ' 题';
    } catch { /* ignore */ }
    if (stats) {
      const sub = document.querySelector('#quick-wrong .home-act-sub');
      if (sub) sub.textContent = stats.wrong ? ('待订正 ' + stats.wrong + ' 题') : '暂无错题';
    }

    // 备考计划（倒计时 / 今日题数）
    let todayN = 0;
    try {
      const recent = await api('/api/records/recent?limit=200');
      const arr = Array.isArray(recent) ? recent : (recent.list || []);
      const today = todayStr();
      todayN = arr.filter((r) => String(r.time || '').startsWith(today)).length;
    } catch { /* ignore */ }
    view.appendChild(buildPlanCard(todayN));
    maybeAutoBackup(stats);
  } catch (e) {
    view.innerHTML = `<div class="empty">加载失败：${e.message}</div>`;
  }
}

// ================= 自定义题库（2026-08-15：文件导入 → 批次管理 → 刷题判分） =================
let customMergeMode = false;   // 合并模式（批次页勾选）
let customSplitMode = false;   // 拆分模式（批次内勾选题目）
let customGroupMode = false;   // 材料分组模式（批次内勾选题目 → 归为同一材料组）
const customSel = new Set();   // 勾选集合（合并=批次id，拆分=题目id）

function customSheet(html, wide) {
  const o = el('div', 'sheet-overlay');
  o.innerHTML = `<div class="sheet${wide ? ' sheet-wide' : ''}">${html}</div>`;
  document.body.appendChild(o);
  const sheet = o.firstElementChild;

  // —— Android WebView 弹窗定位（不再依赖 position:fixed）——
  // 历史坑：部分 WebView 会把 fixed 退化成 absolute（相对文档），弹窗随滚动深度漂移——
  // 顶部题目点编辑正常、越往下弹窗越偏（可见 1/3），深处点编辑弹窗完全移出屏幕（用户实测第 1/3/10 题）。
  // 这里锁定滚动后，overlay 与 sheet 统一用 absolute + 文档坐标（overlay 是 positioned 祖先，
  // 相对坐标恒等于「视口内位置」，与滚动深度无关）；先限高再测量，避免内容超高时 top 按未受限
  // 高度算出贴顶值、底部「保存/取消」被挤出屏幕（用户实测按钮只显示一半）。
  const lockScroll = () => {
    document.body.style.overflow = 'hidden';
    document.documentElement.style.overflow = 'hidden';
  };
  const unlockScroll = () => {
    document.body.style.overflow = '';
    document.documentElement.style.overflow = '';
  };
  const scrollTop = () => window.scrollY || document.documentElement.scrollTop || document.body.scrollTop || 0;
  const scrollLeft = () => window.scrollX || document.documentElement.scrollLeft || document.body.scrollLeft || 0;
  const viewport = () => {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const vv = window.visualViewport;
    // 软键盘弹出时 visualViewport 缩小且 offsetTop 上移：用它钉住可见区，弹窗自动避开键盘
    if (vv && typeof vv.width === 'number' && vv.width > 0 && vv.width < vw) {
      return { w: vv.width, h: vv.height, top: vv.offsetTop || 0 };
    }
    return { w: vw, h: vh, top: 0 };
  };
  const place = () => {
    const sy = scrollTop();
    const sx = scrollLeft();
    const vp = viewport();
    o.style.position = 'absolute';
    o.style.top = (sy + vp.top) + 'px';
    o.style.left = sx + 'px';
    o.style.width = vp.w + 'px';
    o.style.height = vp.h + 'px';
    // 先限高再测量（顺序不能反：内容超高时 offsetHeight 是被 maxHeight 压后的可视高度，top 才能居中）
    sheet.style.maxHeight = (vp.h - 16) + 'px';
    const sh = sheet.offsetHeight;
    const top = Math.max(8, (vp.h - sh) / 2);
    sheet.style.position = 'absolute';
    sheet.style.top = top + 'px';          // 相对 overlay（positioned 祖先）→ 文档坐标 = sy + top，恰好钉在视口内
    // 水平居中用 left 像素定位，不用 transform:translateX(-50%)：`.sheet` 的开场动画 sheetUp
    // 从 transform 过渡到 none，动画期间会覆盖 inline transform——若居中依赖 transform，
    // 弹窗会先停在 left:50%（右半出屏），动画结束才跳回居中（用户实测「先偏右再居中」）
    sheet.style.left = Math.max(4, (vp.w - sheet.offsetWidth) / 2) + 'px';
    sheet.style.maxHeight = (vp.h - 16) + 'px';
  };
  lockScroll();
  place();
  // 软键盘弹出/收起、旋转都会触发 resize；rAF 合并同一帧的连续 resize，
  // 避免大列表页（几百题）上每次 resize 都同步重排整页（此前点开编辑后界面卡死的复现路径之一）
  let resizeRaf = 0;
  const onResize = () => {
    if (resizeRaf) return;
    resizeRaf = requestAnimationFrame(() => { resizeRaf = 0; place(); });
  };
  window.addEventListener('resize', onResize);
  const origRemove = o.remove.bind(o);
  o.remove = () => {
    window.removeEventListener('resize', onResize);
    if (resizeRaf) cancelAnimationFrame(resizeRaf);
    unlockScroll();
    origRemove();
  };
  o.addEventListener('click', (e) => { if (e.target === o) o.remove(); });
  return o;
}

/** 批次列表页：导入 / 合并 / 刷新 / 批次卡（刷题·拆分·改名·删除） */
async function renderCustomBank(skipNav) {
  setView('custom-bank');
  $('#app-title').textContent = '自定义题库';
  if (!skipNav) store.navStack.push({ name: 'custom-bank' });
  const view = $('#view');
  view.innerHTML = '<div class="spinner"></div>';
  try {
    const { batches } = await api('/api/custom/batches');
    view.innerHTML = '';
    const head = el('div', 'custom-head', `
      <button class="btn btn-primary" id="cb-import" style="flex:0 0 auto">${ico('plus', 15)} 导入题目</button>
      ${batches.length > 1 ? `<button class="btn btn-ghost" id="cb-merge" style="flex:0 0 auto">${ico('merge', 15)} 合并批次</button>` : ''}
      <button class="btn btn-ghost" id="cb-refresh" style="flex:0 0 auto">${ico('refresh', 15)} 刷新</button>
    `);
    view.appendChild(head);
    view.appendChild(el('div', 'custom-hint', '⚠️ 自定义题库导入资料分析、图形推理等题目时，发挥非常不理想，请谨慎使用。'));
    $('#cb-import').onclick = renderImport;
    view.appendChild(el('div', 'card', `
      <h3>${ico('package', 16)} 导入工具箱</h3>
      <div class="quick-grid">
        <div class="quick-item" id="tool-workbook"><span class="qi-ico qg-orange">${fico('book', 22)}</span><span class="qi-label">刷题本</span></div>
        <div class="quick-item" id="tool-photo"><span class="qi-ico qg-coral">${fico('book', 22)}</span><span class="qi-label">拍照错题</span></div>
        <div class="quick-item" id="tool-slans"><span class="qi-ico qg-green">${fico('checkCircle', 22)}</span><span class="qi-label">导入申论答案</span></div>
        ${window.__LOCAL_API_PROMISE__ ? '' : '<div class="quick-item" id="tool-pdfocr"><span class="qi-ico qg-blue">' + fico('fileText', 22) + '</span><span class="qi-label">PDF 题本</span></div>'}
      </div>
    `));
    $('#tool-workbook').onclick = () => renderWorkbooks();
    $('#tool-photo').onclick = () => renderPhotoWrong();
    $('#tool-slans').onclick = () => renderShenlunAnswerImport();
    const poBtn = $('#tool-pdfocr'); if (poBtn) poBtn.onclick = () => renderPdfOcrImport();
    const mb = $('#cb-merge');
    if (mb) mb.onclick = () => { customMergeMode = true; customSel.clear(); renderCustomBank(true); };
    $('#cb-refresh').onclick = () => { customMergeMode = false; renderCustomBank(true); };
    if (customMergeMode) {
      const bar = el('div', 'custom-toolbar', `
        <div class="custom-hint">勾选要合并的批次（至少 2 个）→ 执行合并（题目并入最先勾选的批次，其余删除）</div>
        <div class="custom-toolbar-btns">
          <button class="btn btn-primary" id="cb-do-merge" disabled style="flex:0 0 auto">${ico('merge', 15)} 执行合并</button>
          <button class="btn btn-ghost" id="cb-cancel-merge" style="flex:0 0 auto">取消</button>
        </div>
      `);
      view.appendChild(bar);
      $('#cb-cancel-merge').onclick = () => { customMergeMode = false; renderCustomBank(true); };
      $('#cb-do-merge').onclick = async () => {
        const ids = [...customSel].map(Number);
        if (ids.length < 2) { toast('至少勾选两个批次'); return; }
        try {
          const r = await api('/api/custom/batch/merge', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids }) });
          toast(`合并完成：${r.count} 题`);
          customMergeMode = false; customSel.clear();
          renderCustomBank(true);
        } catch (e) { toast('合并失败：' + e.message); }
      };
    }
    if (batches.length === 0) {
      view.appendChild(el('div', 'empty', '<span class="empty-ico">' + ico('database', 36) + '</span>还没有批次，点「导入题目」上传 PDF / Excel / Word / TXT 开始。'));
      return;
    }
    const list = el('div', 'custom-list');
    const CB_TINTS = ['tint-violet', 'tint-green', 'tint-orange', 'tint-blue'];
    for (const b of batches) {
      const card = el('div', 'custom-batch', `
        <div class="cb-top" data-go="${b.id}">
          ${customMergeMode ? `<label class="cb-check-wrap"><input type="checkbox" class="cb-check" data-id="${b.id}"><span></span></label>` : ''}
          <span class="cb-ico ${CB_TINTS[b.id % 4]}">${ico('folderTree', 24)}</span>
          <div class="cb-main">
            <div class="cb-name">${esc(b.name)}${(b.subject && b.subject !== '自定义') ? `<span class="cb-subject">${esc(b.subject)}</span>` : ''}</div>
            <div class="cb-meta">${b.count} 题 · ${esc(b.created_at || '')}</div>
          </div>
        </div>
        <div class="cb-actions">
          <button class="mini primary" data-act="practice">${ico('play', 13)} 刷题</button>
          <button class="mini" data-act="split">${ico('scissors', 13)} 拆分</button>
          <button class="mini" data-act="rename">${ico('pen', 13)} 改名</button>
          <button class="mini danger" data-act="del">${ico('trash', 13)} 删除</button>
        </div>
      `);
      const check = card.querySelector('.cb-check');
      if (check) {
        const wrap = check.closest('.cb-check-wrap');
        if (wrap) wrap.onclick = (e) => e.stopPropagation();
        check.onchange = () => {
          if (check.checked) customSel.add(Number(check.dataset.id)); else customSel.delete(Number(check.dataset.id));
          const btn = $('#cb-do-merge');
          if (btn) btn.disabled = customSel.size < 2;
        };
      }
      card.querySelector('[data-go]').onclick = () => renderCustomBatch(b.id);
      card.querySelector('[data-act="practice"]').onclick = (e) => { e.stopPropagation(); customPractice(b.id, b.name); };
      card.querySelector('[data-act="split"]').onclick = (e) => { e.stopPropagation(); customSplitMode = true; customSel.clear(); renderCustomBatch(b.id, true); };
      card.querySelector('[data-act="rename"]').onclick = (e) => { e.stopPropagation(); customRenameBatch(b); };
      card.querySelector('[data-act="del"]').onclick = (e) => { e.stopPropagation(); customDeleteBatch(b); };
      list.appendChild(card);
    }
    view.appendChild(list);
  } catch (e) {
    view.innerHTML = `<div class="empty">加载失败：${e.message}</div>`;
  }
}

/** 批次内题目列表：刷题 / 拆分勾选 / 单题编辑删除 */
async function renderCustomBatch(id, skipNav) {
  setView('custom-batch');
  $('#app-title').textContent = '批次题目';
  if (!skipNav) store.navStack.push({ name: 'custom-batch', batchId: id });
  const view = $('#view');
  view.innerHTML = '<div class="spinner"></div>';
  try {
    const [{ batches }, { questions }] = await Promise.all([
      api('/api/custom/batches'),
      api('/api/custom/questions?batch_id=' + id),
    ]);
    const batch = batches.find((b) => b.id === id) || { id, name: '批次' };
    view.innerHTML = '';
    const head = el('div', 'custom-head', `
      <div class="cb-title-row">
        <div class="cb-name big">${esc(batch.name)} <span class="cb-meta">${questions.length} 题</span></div>
      </div>
      <div class="custom-toolbar-btns">
        <button class="btn btn-primary" id="cbq-practice" style="flex:0 0 auto">${ico('play', 15)} 开始刷题</button>
        ${questions.length > 1 ? `<button class="btn btn-ghost" id="cbq-split" style="flex:0 0 auto">${ico('scissors', 15)} 拆分题目</button>` : ''}
        ${questions.length > 1 ? `<button class="btn btn-ghost" id="cbq-range" style="flex:0 0 auto">${ico('target', 15)} 批量分类</button>` : ''}
        ${questions.length > 1 ? `<button class="btn btn-ghost" id="cbq-autogroup" style="flex:0 0 auto">${ico('layers', 15)} 自动分组</button>` : ''}
        ${questions.length > 1 ? `<button class="btn btn-ghost" id="cbq-group" style="flex:0 0 auto">${ico('layers', 15)} 材料分组</button>` : ''}
      </div>
    `);
    view.appendChild(head);
    $('#cbq-practice').onclick = () => customPractice(batch.id, batch.name);
    const splitBtn = $('#cbq-split');
    if (splitBtn) splitBtn.onclick = () => { customSplitMode = true; customSel.clear(); renderCustomBatch(id, true); };
    const __SUB_TAGS = { '言语理解': ['片段阅读','逻辑填空','语句表达'], '数量关系': ['工程问题','行程问题','概率问题','排列组合','几何问题','利润问题'], '判断推理': ['图形推理','定义判断','类比推理','逻辑判断'], '资料分析': ['增长','比重','平均数','倍数','综合分析'], '常识判断': ['时政','法律','人文','科技'], '政治理论': [], '申论': [] };
    const autoBtn = $('#cbq-autogroup');
    if (autoBtn) autoBtn.onclick = async () => {
      autoBtn.disabled = true;
      autoBtn.textContent = '分组中…';
      try {
        const r = await api('/api/custom/batch/auto-group', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ batchId: batch.id }) });
        toast('识别到 ' + r.groups + ' 个材料组，共 ' + r.grouped + ' 题' + (r.groups ? '' : '（未发现相同材料的连续小问）'));
      } catch (e) { toast('分组失败：' + e.message); }
      autoBtn.disabled = false;
      autoBtn.textContent = '自动分组';
    };
    const rangeBtn = $('#cbq-range');
    if (rangeBtn) rangeBtn.onclick = () => {
      const TAGS = ['言语理解', '数量关系', '判断推理', '资料分析', '常识判断', '政治理论', '申论'];
      const sheet = customSheet(`
        <h3>批量分类</h3>
        <div class="muted" style="font-size:12px;margin-bottom:8px">给一段题号统一打上模块标签，之后可按模块筛题、参与智能组卷</div>
        <label>题号范围（共 ${questions.length} 题）</label>
        <div class="sl-row" style="gap:8px">
          <input type="number" class="field-input" id="rg-from" value="1" min="1" max="${questions.length}" style="flex:1">
          <span style="align-self:center">至</span>
          <input type="number" class="field-input" id="rg-to" value="${questions.length}" min="1" max="${questions.length}" style="flex:1">
        </div>
        <label style="margin-top:10px;display:block">模块</label>
        <div class="chip-row" id="rg-cat">${TAGS.map((t, i) => `<span class="chip ${i === 0 ? 'on' : ''}" data-t="${t}">${t}</span>`).join('')}</div>
        <div id="rg-sub-wrap" style="margin-top:8px"></div>
        <div class="sheet-actions">
          <button class="btn btn-primary" id="rg-ok" style="flex:0 0 auto">确认分类</button>
          <button class="btn btn-ghost" id="rg-cancel" style="flex:0 0 auto">取消</button>
        </div>`);
      const renderSubChips = (cat) => {
        const wrap = sheet.querySelector('#rg-sub-wrap');
        if (!wrap) return;
        const subs = __SUB_TAGS[cat] || [];
        wrap.innerHTML = subs.length
          ? '<div class="muted" style="font-size:12px;margin:4px 0">二级考点（可不选）</div><div class="chip-row" id="rg-sub">' + subs.map((x) => '<span class="chip" data-s="' + x + '">' + x + '</span>').join('') + '</div>'
          : '';
        wrap.querySelectorAll('#rg-sub .chip').forEach((c2) => {
          c2.onclick = () => wrap.querySelectorAll('#rg-sub .chip').forEach((y) => y.classList.toggle('on', y === c2));
        });
      };
      renderSubChips(sheet.querySelector('#rg-cat .chip.on')?.dataset.t || '');
      sheet.querySelectorAll('#rg-cat .chip').forEach((c) => {
        c.onclick = () => { sheet.querySelectorAll('#rg-cat .chip').forEach((x) => x.classList.toggle('on', x === c)); renderSubChips(c.dataset.t); };
      });
      sheet.querySelector('#rg-cancel').onclick = () => sheet.remove();
      sheet.querySelector('#rg-ok').onclick = async () => {
        const from = Number(sheet.querySelector('#rg-from').value) || 1;
        const to = Number(sheet.querySelector('#rg-to').value) || from;
        const cat = sheet.querySelector('#rg-cat .chip.on')?.dataset.t || '未分类';
        const subT = sheet.querySelector('#rg-sub .chip.on')?.dataset.s || '';
        try {
          const r = await api('/api/custom/set-range', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ batchId: batch.id, from, to, category: cat, sub: subT }) });
          sheet.remove();
          toast(`第 ${from}-${to} 题已标为「${cat}」（${r.updated} 题）`);
          renderCustomBatch(id, true);
        } catch (e) { toast('分类失败：' + e.message); }
      };
    };
    const groupBtn = $('#cbq-group');
    if (groupBtn) groupBtn.onclick = () => { customGroupMode = true; customSel.clear(); renderCustomBatch(id, true); };
    if (customSplitMode) {
      const bar = el('div', 'custom-toolbar', `
        <div class="custom-hint">勾选要拆出的题目 → 拆分为新批次（其余留在原批次）</div>
        <div class="custom-toolbar-btns">
          <button class="btn btn-primary" id="cbq-do-split" disabled style="flex:0 0 auto">${ico('scissors', 15)} 拆出为新批次</button>
          <button class="btn btn-ghost" id="cbq-cancel-split" style="flex:0 0 auto">取消</button>
        </div>
      `);
      view.appendChild(bar);
      $('#cbq-cancel-split').onclick = () => { customSplitMode = false; renderCustomBatch(id, true); };
      $('#cbq-do-split').onclick = async () => {
        const qids = [...customSel].map(Number);
        if (!qids.length) { toast('请先勾选题目'); return; }
        const sheet = customSheet(`
          <h3>拆分为新批次</h3>
          <label>新批次名称</label>
          <input type="text" class="field-input" id="split-name" value="${esc(batch.name)}-拆分1" placeholder="${esc(batch.name)}-拆分N">
          <div class="sheet-actions">
            <button class="btn btn-primary" id="split-ok" style="flex:0 0 auto">${ico('scissors', 15)} 确认拆分</button>
            <button class="btn btn-ghost" id="split-cancel" style="flex:0 0 auto">取消</button>
          </div>
        `);
        $('#split-cancel').onclick = () => sheet.remove();
        $('#split-ok').onclick = async () => {
          const nm = $('#split-name').value.trim();
          try {
            const r = await api('/api/custom/batch/split', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ batch_id: id, question_ids: qids, name: nm || undefined }) });
            sheet.remove();
            toast(`已拆出「${r.name}」${r.count} 题`);
            customSplitMode = false; customSel.clear();
            renderCustomBatch(id, true);
          } catch (e) { toast('拆分失败：' + e.message); }
        };
      };
    }
    if (customGroupMode) {
      const bar = el('div', 'custom-toolbar', `
        <div class="custom-hint">勾选同属一个材料的题目（可多选，通常先勾题号连续的一组）→ 归为一组；刷题时这组题共用一份材料，显示「第 n/m 小问」。材料内容取自组内第一个有材料的题（可先用「编辑」补齐）。<br>也可用「<b>按材料内容自动分组</b>」：相同材料文本自动归组（≥2 题生效）。</div>
        <div class="custom-toolbar-btns">
          <button class="btn btn-primary" id="cbq-do-group" disabled style="flex:0 0 auto">${ico('layers', 15)} 归为一组</button>
          <button class="btn btn-ghost" id="cbq-auto-group" style="flex:0 0 auto">${ico('zap', 15)} 按材料内容自动分组</button>
          <button class="btn btn-ghost" id="cbq-cancel-group" style="flex:0 0 auto">取消</button>
        </div>
      `);
      view.appendChild(bar);
      $('#cbq-cancel-group').onclick = () => { customGroupMode = false; renderCustomBatch(id, true); };
      $('#cbq-do-group').onclick = async () => {
        const qids = [...customSel].map(Number);
        if (!qids.length) { toast('请先勾选题目'); return; }
        try {
          const r = await api('/api/custom/questions/group', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: qids, action: 'group' }) });
          toast(`已归为一组（${r.count} 题）`);
          customGroupMode = false; customSel.clear();
          renderCustomBatch(id, true);
        } catch (e) { toast('分组失败：' + e.message); }
      };
      $('#cbq-auto-group').onclick = async () => {
        try {
          const r = await api('/api/custom/questions/auto-group', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ batch_id: id }) });
          if (r.groupCount === 0) { toast('没有发现相同材料的题目（≥2 题才分组）'); }
          else { toast(`已自动归组 ${r.groupCount} 组（${r.grouped} 题，共 ${r.total} 题扫描）`); }
          customGroupMode = false; customSel.clear();
          renderCustomBatch(id, true);
        } catch (e) { toast('自动分组失败：' + e.message); }
      };
    }
    if (questions.length === 0) {
      view.appendChild(el('div', 'empty', '<span class="empty-ico">' + ico('fileText', 36) + '</span>该批次暂无题目。'));
      return;
    }
    const list = el('div', 'custom-qlist');
    const groupCounts = new Map(); // material_id -> 组内题数（用于标签提示）
    questions.forEach((q) => { if (q.material_id) groupCounts.set(q.material_id, (groupCounts.get(q.material_id) || 0) + 1); });
    questions.forEach((q, i) => {
      const row = el('div', 'custom-q', `
        <div class="cq-body" data-go="detail">
          ${(customSplitMode || customGroupMode) ? `<label class="cb-check-wrap"><input type="checkbox" class="cq-check" data-id="${q.id}"><span></span></label>` : ''}
          <div class="cq-no">${i + 1}</div>
          <div class="cq-main">
            <div class="cq-prompt">${esc(q.prompt || '（空题干）')}${asImageList(q.images).length ? ' <span class="tag">图</span>' : ''}</div>
            <div class="cq-meta">
              ${q.material ? '<span class="tag">材料</span>' : ''}
              ${q.material_id ? `<span class="tag tag-chapter">材料组 · ${groupCounts.get(q.material_id) || 1} 题</span>` : ''}
              ${q.category ? `<span class="tag" style="color:var(--violet);background:var(--violet-soft,rgba(120,80,250,.12));border-color:var(--violet-soft,rgba(120,80,250,.15))">${esc(q.category)}</span>` : ''}
              <span class="tag">${asOptionList(q.options).length ? asOptionList(q.options).length + ' 选项' : '无选项'}</span>
              <span class="tag ${q.answer ? 'ok' : ''}">${q.answer ? '答案 ' + customAnswerDisplay(q.answer, q.options) : '无答案'}</span>
              <span class="tag ${q.analysis ? 'ok' : ''}">${q.analysis ? '有解析' : '无解析'}</span>
            </div>
          </div>
        </div>
        <div class="cq-actions">
          ${q.material_id && !customSplitMode && !customGroupMode ? `<button class="mini" data-a="ungroup" title="取消该题的材料分组">${ico('layers', 13)} 移出组</button>` : ''}
          <button class="mini" data-a="edit">${ico('pen', 13)} 编辑</button>
          <button class="mini danger" data-a="del">${ico('trash', 13)} 删除</button>
        </div>
      `);
      const check = row.querySelector('.cq-check');
      if (check) {
        const wrap = check.closest('.cb-check-wrap');
        if (wrap) wrap.onclick = (e) => e.stopPropagation();
        check.onchange = () => {
          if (check.checked) customSel.add(Number(check.dataset.id)); else customSel.delete(Number(check.dataset.id));
          const b = customGroupMode ? $('#cbq-do-group') : $('#cbq-do-split');
          if (b) b.disabled = customSel.size === 0;
        };
      }
      row.querySelector('[data-go="detail"]').onclick = () => customQuestionDetail(q, batch.name);
      row.querySelector('[data-a="edit"]').onclick = () => customEditQuestion(q, batch.name);
      row.querySelector('[data-a="del"]').onclick = () => customDeleteQuestion(q);
      const ug = row.querySelector('[data-a="ungroup"]');
      if (ug) ug.onclick = async (e) => {
        e.stopPropagation();
        try {
          await api('/api/custom/questions/group', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: [q.id], action: 'ungroup' }) });
          toast('已移出材料组');
          renderCustomBatch(id, true);
        } catch (err) { toast('操作失败：' + err.message); }
      };
      list.appendChild(row);
    });
    view.appendChild(list);
  } catch (e) {
    view.innerHTML = `<div class="empty">加载失败：${e.message}</div>`;
  }
}

/** 答案显示：JSON 索引数组 → 字母 */
function customAnswerDisplay(answer, options) {
  if (/^\[/.test(answer)) {
    try { return JSON.parse(answer).map((i) => String.fromCharCode(65 + i)).join(''); } catch { return answer; }
  }
  return answer;
}

/** 刷题入口：先选模式（刷题/背题）+ 题量，记住该批次上次选择，再进入做题流程 */
async function customPractice(batchId, name, startAt = 0) {
  const lastMode = localStorage.getItem('custom_bank_mode:' + batchId) || 'practice';
  // 该批次上次题量（0 表示全部）
  const lastCount = Math.max(0, Math.min(100, Number(localStorage.getItem('custom_bank_count:' + batchId) || 0)));
  // 拉 batch 题数（用于默认填充）
  let batchTotal = 0;
  try {
    const { batches } = await api('/api/custom/batches');
    const b = (batches || []).find((x) => Number(x.id) === Number(batchId));
    batchTotal = b ? Number(b.count) || 0 : 0;
  } catch {}
  const defaultCount = lastCount || batchTotal || 15;
  const overlay = el('div', 'sheet-overlay');
  overlay.innerHTML = `
    <div class="sheet">
      <div class="sheet-head"><b class="sheet-title-1line">${ico('play', 16)} 开始练习 · ${esc(name || '')}</b><button class="sheet-close">✕</button></div>
      <div class="cfg-group">做题模式 <span class="cfg-note">（分刷题/背题）</span></div>
      <div class="cfg-row">
        <div class="chip-row" id="cbm-mode">
          <span class="chip" data-mode="practice">刷题模式</span>
          <span class="chip" data-mode="recite">背题模式</span>
        </div>
      </div>
      <div class="cfg-group">题量 <span class="cfg-note">（1-${batchTotal || '全部'}，填 0 = 全部）</span></div>
      <div class="cfg-row">
        <input type="number" id="cbm-count" class="field-input" min="0" max="${batchTotal || 100}" step="1" value="${defaultCount}" style="width:120px">
      </div>
      <div class="cfg-tip">${ico('info', 13)} 刷题：作答后自动下一题 · 背题：点选即看答案解析</div>
      <button class="btn btn-primary btn-block" id="btn-cbm-start" style="margin-top:16px">${ico('play', 15)} 开始</button>
    </div>
  `;
  document.body.appendChild(overlay);
  try { const cb = overlay.querySelector('#cfg-custom'); if (cb) cb.checked = localStorage.getItem('paper_with_custom') === '1'; } catch { /* 忽略 */ }
  overlay.querySelector('.sheet-close').onclick = () => overlay.remove();
  overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });
  // chips 单选（回显该批次上次选择）
  overlay.querySelectorAll('#cbm-mode .chip').forEach((chip) => {
    chip.classList.toggle('on', chip.dataset.mode === lastMode);
    chip.onclick = () => overlay.querySelectorAll('#cbm-mode .chip').forEach((c) => c.classList.toggle('on', c === chip));
  });
  $('#btn-cbm-start').onclick = async () => {
    const mode = overlay.querySelector('#cbm-mode .chip.on')?.dataset.mode || 'practice';
    const rawCount = Math.round(Number($('#cbm-count').value) || 0);
    // 0 = 全部（不传 count 给后端，让其返回所有题）；其它：限制 1-100（允许小批次少量练习）
    const count = rawCount === 0 ? 0 : Math.max(1, Math.min(500, rawCount));
    localStorage.setItem('custom_bank_mode:' + batchId, mode);
    if (count > 0) localStorage.setItem('custom_bank_count:' + batchId, String(count));
    overlay.remove();
    try {
      const url = '/api/custom/practice?batch_id=' + batchId + (count > 0 ? '&count=' + count : '') + (startAt > 0 ? '&start=' + startAt : '');
      const r = await api(url);
      if (!r.questions || r.questions.length === 0) { toast('该批次暂无题目'); return; }
      enterQuiz(r.questions, (r.batch && r.batch.subject) || '自定义', 'custom', null, null, null, mode === 'recite');
    } catch (e) { toast('加载失败：' + e.message); }
  };
}

/** 导入页：文件选择 → 解析 → 预览 → 确认导入 */
async function renderImport() {
  setView('custom-import');
  $('#app-title').textContent = '导入题目';
  store.navStack.push({ name: 'custom-import' });
  const view = $('#view');
  view.innerHTML = `
    <div class="card">
      <div class="import-head">
        <span class="import-ico tint-blue">${ico('upload', 22)}</span>
        <div>
          <h3>选择文件（可多选）</h3>
          <p class="muted">支持 PDF（扫描版自动识图）、Excel（.xlsx/.xls）、Word（.docx）、TXT、JSON（外部 AI 预处理的题库文件）、图片。一次导入 = 一个模块。</p>
          <p class="muted" style="margin-top:6px;color:var(--text-3)">扫描件已优化：自动跳过空白页、裁边省约 24% 像素、双并发识别；同一文件第二次导入走缓存（0 token 秒回）。建议按章节拆成 10~20 页一次导入。</p>
        </div>
      </div>
      <div class="import-mode-bar">
        <span class="import-mode-label">解析方式：</span>
        <button class="import-mode-btn active" data-mode="ai" title="AI 智能识别题目并自动分类（言语理解/判断推理/数量关系等）">AI 智能导入</button>
        <button class="import-mode-btn" data-mode="local" title="纯本地规则解析，不消耗 AI 额度">本地规则导入</button>
      </div>
      <label class="import-dropzone" id="import-drop" for="import-file">
        <b>${ico('upload', 26)} 点击选择或拖拽文件到此处</b>
        <span>可多选；图片/扫描版 PDF 由 AI 识图解析，约 5~20 秒/张</span>
      </label>
      <input type="file" id="import-file" class="import-file-input" accept=".pdf,.xlsx,.xls,.txt,.docx,.json,.jpg,.jpeg,.png,.webp,.bmp,.gif" multiple>
      <div id="import-progress" class="import-progress"></div>
    </div>
    <div class="card" style="margin-top:12px">
      <div class="import-head">
        <span class="import-ico tint-violet">${ico('clipboard', 22)}</span>
        <div>
          <h3>或直接粘贴文字</h3>
          <p class="muted">粘贴题目文本（含题干/选项/答案/解析，可多题），点「解析文字」自动拆分。已配置 AI 用 AI 识别；未配置则用本地规则（支持粉笔背题/练习截图转出的文字，含「正确答案：」「你的答案：」等）。</p>
        </div>
      </div>
      <textarea id="import-paste" class="field-area" rows="6" placeholder="示例：&#10;1. 我国现行宪法是哪一年颁布的？&#10;A. 1949年  B. 1954年  C. 1978年  D. 1982年&#10;答案：D&#10;解析：现行宪法是1982年颁布的。"></textarea>
      <div class="import-actions"><button class="btn btn-primary" id="import-paste-btn" style="flex:0 0 auto">${ico('zap', 15)} 解析文字</button></div>
    </div>
    <div class="card" style="margin-top:12px">
      <div class="import-head">
        <span class="import-ico tint-green">${ico('checkCircle', 22)}</span>
        <div>
          <h3>选答案文件（可选）</h3>
          <p class="muted">题本通常不带答案：另选一个答案 PDF / txt / docx，按题号自动套到上面解析出的题目上（支持「1-5 ABCCD」「1.A 2.B」「1 A」三种写法）。</p>
        </div>
      </div>
      <div class="import-actions">
        <label class="btn btn-ghost" for="import-answer-src" style="flex:0 0 auto;cursor:pointer">${ico('upload', 15)} 选择答案文件</label>
        <input type="file" id="import-answer-src" accept=".pdf,.txt,.docx" hidden>
        <span class="muted" id="import-answer-src-stat">先解析题目，再选答案文件</span>
      </div>
    </div>
    <div id="chapter-plan"></div>
    <div id="import-preview"></div>
  `;
  function importMode() {
    const active = document.querySelector('.import-mode-btn.active');
    return active ? active.dataset.mode : 'ai';
  }
  // 模式切换
  document.querySelectorAll('.import-mode-btn').forEach((btn) => {
    btn.onclick = () => {
      document.querySelectorAll('.import-mode-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
    };
  });
  $('#import-paste-btn').onclick = async () => {
    const text = $('#import-paste').value.trim();
    if (!text) { toast('请先粘贴题目文字'); return; }
    const mode = importMode();
    const progress = $('#import-progress');
    progress.innerHTML = '<div class="spinner"></div><div class="muted">解析粘贴文字…</div>';
    try {
      const r = await customParsePasted(text, mode);
      progress.innerHTML = '';
      customRenderPreview(r.questions || r, '粘贴文字');
      maybeShowChapterPlan('粘贴文字', [text]);
    } catch (e) { progress.innerHTML = ''; toast('解析失败：' + e.message); }
  };
  $('#import-answer-src').onchange = async () => {
    const f = $('#import-answer-src').files && $('#import-answer-src').files[0];
    if (!f) return;
    const stat = $('#import-answer-src-stat');
    if (!lastImportQs.length) { if (stat) stat.textContent = '请先解析题目，再选答案文件'; return; }
    if (stat) stat.textContent = '读取答案中…（PDF 只取文本层）';
    try {
      let text = '';
      if (/\.pdf$/i.test(f.name)) text = await extractPdfText(f);
      else if (/\.docx$/i.test(f.name)) { const { docxToText } = await import('./lib/custom-parser.js'); text = await docxToText(f); }
      else text = await f.text();
      if (!String(text || '').trim()) { if (stat) stat.textContent = '这个文件没有文字（扫描件），请换 txt 或先 OCR'; return; }
      const { parseAnswerKey, applyAnswers } = await import('./lib/answer-key.js');
      const map = parseAnswerKey(text);
      const n = map instanceof Map ? map.size : Object.keys(map || {}).length;
      if (!n) { if (stat) stat.textContent = '没识别出答案，检查格式（如「1-5 ABCCD」或「1.A 2.B」）'; return; }
      const applied = applyAnswers(lastImportQs, map);
      if (stat) stat.textContent = `✓ 识别 ${n} 个答案，已套用 ${applied} 题（预览已刷新）`;
      customRenderPreview(lastImportQs, lastImportName);
      toast(`已按题号套用 ${applied} 题答案`);
    } catch (e) {
      if (stat) stat.textContent = '读取失败：' + e.message;
    }
  };
  $('#import-file').onchange = async () => {
    const files = [...$('#import-file').files];
    if (!files.length) return;
    const mode = importMode();
    const progress = $('#import-progress');
    const hint = mode === 'local' ? '解析中…' : '解析中（扫描版 PDF / 图片需识图，约 5~20 秒/张）…';
    progress.innerHTML = `<div class="spinner"></div><div class="muted">${hint}</div>`;
    const all = [];
    const raws = [];   // 各文件的原始文本，用于章节识别
    let jsonName = ''; // JSON 顶层 name（协议：外部 AI 预填的模块名），优先于文件名
    for (let i = 0; i < files.length; i++) {
      progress.innerHTML = `<div class="muted">解析 ${files[i].name}（${i + 1}/${files.length}）…</div>`;
      try {
        const r = await customParseFile(files[i], mode);
        if (r && r.name && !jsonName) jsonName = r.name;
        if (r && typeof r.raw === 'string' && r.raw.trim()) raws.push(r.raw);
        all.push(...(Array.isArray(r) ? r : (r.questions || [])));
      } catch (e) {
        all.push({ prompt: `【解析失败】${files[i].name}：${e.message}`, material: '', options: [], answer: '', answer_index: -1, analysis: '', failed: true });
      }
    }
    progress.innerHTML = '';
    const baseName = jsonName || files.map((f) => f.name.replace(/\.[^.]+$/, '')).join('+') || '未命名批次';
    customRenderPreview(all, baseName);
    maybeShowChapterPlan(baseName, raws);
  };
  const drop = $('#import-drop');
  if (drop) {
    ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('drag'); }));
    ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('drag'); }));
    drop.addEventListener('drop', (e) => {
      const files = e.dataTransfer && e.dataTransfer.files;
      if (!files || !files.length) return;
      const input = $('#import-file');
      try { input.files = files; } catch (_) { return; }
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
  }
}

/** 图片压缩（存储用）：最长边超 maxSide 时 canvas 等比缩放为 JPEG 0.85；失败/无需压缩返回原样 */
async function downscaleImageDataUrl(dataUrl, maxSide = 1600) {
  try {
    const img = new Image();
    img.src = dataUrl;
    await new Promise((res, rej) => { img.onload = res; img.onerror = rej; });
    const max = Math.max(img.naturalWidth, img.naturalHeight);
    if (!max || max <= maxSide) return dataUrl;
    const scale = maxSide / max;
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.85);
  } catch { return dataUrl; }
}

/** 自定义题图片 → <img> 标签（与 custom-parser.js customImagesHtml 同语义；同步渲染用） */
function customImagesHtml(images, role) {
  return (Array.isArray(images) ? images : [])
    .filter((im) => im && im.role === role && im.dataUrl)
    .map((im) => `<img src="${im.dataUrl}" alt="题目图片">`)
    .join('');
}

/** 自定义题选项显示文本：图形选项（AI 无法转写只剩字母）→ 占位文案，避免用户以为选项丢了 */
function customOptionDisplayText(text) {
  const t = String(text || '').trim();
  return (!t || /^(?:图形)?[A-Ha-h]$/.test(t)) ? '（图形选项，见题干图）' : t;
}

async function customParseFile(file, mode = 'ai') {
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  const P = () => import('./lib/custom-parser.js');
  if (ext === 'txt') { const text = await file.text(); return customAiStructureText(text, mode); }
  if (ext === 'docx') { const { docxToText } = await P(); const text = await docxToText(file); return customAiStructureText(text, mode); }
  if (ext === 'doc') throw new Error('旧版 .doc 请用 Word 另存为 .docx 或 TXT 后再导入');
  if (ext === 'xlsx' || ext === 'xls') {
    const { parseExcel, parseTxt } = await P();
    const XLSX = window.XLSX;
    if (!XLSX) throw new Error('Excel 解析库未加载，请刷新页面重试');
    const wb = XLSX.read(await file.arrayBuffer());
    const ws = wb.Sheets[wb.SheetNames[0]];
    const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' });
    const r = parseExcel(rows);
    // 有表头：按列确定性映射，无需 AI
    if (r.fixedCols && r.questions.length && r.questions.some((q) => q.prompt)) {
      return { questions: r.questions, raw: rows.map((rr) => rr.filter(Boolean).join(' | ')).filter(Boolean).join('\n'), source: 'excel' };
    }
    // 自由格式
    const freeText = r.freeText || rows.map((rr) => rr.filter(Boolean).join(' | ')).filter(Boolean).join('\n');
    if (String(freeText).trim().length <= 20) return { questions: r.questions, raw: freeText };
    if (mode === 'local') {
      const qs = parseTxt(freeText);
      return { questions: qs, raw: freeText, source: 'local' };
    }
    return customAiStructureText(freeText, mode);
  }
  if (ext === 'pdf') return customParsePdf(file, mode);
  // JSON：外部 AI 预处理的题库文件（协议：{name?, source?, count?, questions:[{prompt, material, options, answer, analysis, category?, images?, failed?, image_missing?}]}）
  if (ext === 'json') return customParseJson(file);
  // 图片（jpg/png/webp/bmp/gif）
  if (['jpg', 'jpeg', 'png', 'webp', 'bmp', 'gif'].includes(ext)) return customParseImage(file, mode);
  throw new Error('不支持的格式：' + (ext || '未知'));
}

/** JSON 题库导入：整文件确定性解析，无需 AI
 * 规范化（与 run-import-protocol.mjs 同一协议）：
 *  - options 逐项做同行多选项拆分兜底（「A. x B. y」挤一个元素）、无前缀补字母、占位「A.」→「A. A」
 *  - answer 过 normalizeAnswer（单选/多选/判断/带前缀字样全覆盖），重算 answer_index
 *  - images 只保留 {role: stem|material, dataUrl: data:image…}，每题最多 6 张防超大文件
 *  - 无答案/不可判分 → failed（预览标红待人工修正）；图形题占位选项且无图 → image_missing（预览黄色提示）
 */
async function customParseJson(file) {
  const { normalizeAnswer, splitInlineOptions } = await import('./lib/custom-parser.js');
  let parsed;
  try { parsed = JSON.parse(await file.text()); }
  catch (e) { throw new Error(`JSON 解析失败（${file.name}）：${e.message}`); }
  const list = Array.isArray(parsed) ? parsed : (parsed && Array.isArray(parsed.questions) ? parsed.questions : null);
  if (!list) throw new Error(`JSON 中未找到 questions 数组（${file.name}），请检查文件是否符合题库格式`);
  if (!list.length) throw new Error(`JSON 的 questions 为空（${file.name}）`);
  const questions = [];
  for (const raw of list) {
    const q = (raw && typeof raw === 'object') ? raw : {};
    const prompt = String(q.prompt ?? '').trim();
    // 选项：拆分成规范「A. xxx」（复用 Excel 同款拆分；外部分号分隔也兼容）
    const rawOpts = (Array.isArray(q.options) ? q.options : []).map((o) => String(o ?? '').trim()).filter(Boolean);
    let options = [];
    for (const o of rawOpts) {
      const spl = splitInlineOptions(o);
      if (spl && spl.parts.length >= 2) {
        // 行首 lead 不是选项文本（如带题号的「1. A. x B. y」）才需处理：lead 并入首个选项正文
        const lead = String(spl.lead || '').trim();
        for (let i = 0; i < spl.parts.length; i++) {
          let body = spl.parts[i].text;
          if (i === 0 && lead) body = (body ? lead + ' ' + body : lead);
          options.push(`${spl.parts[i].letter}. ${body}`);
        }
      } else {
        const m = o.match(/^[（(]?([A-Ha-h])[)）]?[.、．:：]\s*(.*)$/);
        if (m) {
          const L = m[1].toUpperCase();
          const body = m[2].trim();
          options.push(`${L}. ${body || L}`); // 占位「A.」→「A. A」（图形题）
        } else if (/^[A-Ha-h]$/.test(o)) {
          options.push(`${o.toUpperCase()}. ${o.toUpperCase()}`); // 纯字母「A」→「A. A」
        } else {
          options.push(`${OPT_LETTERS[options.length]}. ${o}`); // 无前缀选项文本 → 按序补字母
        }
      }
    }
    const norm = normalizeAnswer(q.answer, options);
    options = norm.options; // 判断题会补「正确/错误」选项，需回流
    const answerStr = String(norm.answer ?? '').trim();
    const answerOk = answerStr && (norm.answer_index >= 0 || /^\[[\d,\s]+\]$/.test(answerStr) || answerStr === '正确' || answerStr === '错误');
    // 图形题：选项全是字母占位 → 缺题图标记（协议文本版：无 images 的图推题）
    const isFigureQ = options.length > 0 && options.every((o) => /^[A-H]\.\s*[A-H]?\s*$/.test(String(o).trim()));
    // 图片白名单：只收 data:image 的 stem/material 图
    const images = (Array.isArray(q.images) ? q.images : []).filter((im) => im && /^data:image\//i.test(String(im.dataUrl || '')) && (im.role === 'stem' || im.role === 'material')).slice(0, 6);
    questions.push({
      prompt,
      material: String(q.material ?? '').trim(),
      options,
      answer: answerStr,
      answer_index: norm.answer_index,
      analysis: String(q.analysis ?? '').trim(),
      category: String(q.category ?? '').trim(),
      images,
      failed: !!(q.failed || !answerOk),                     // 无法判分 → 红（需人工修正）
      image_missing: !!(q.image_missing || (isFigureQ && !images.length)) && answerOk, // 图形题无图 → 黄提示
    });
  }
  const validN = questions.filter((q) => q.prompt || q.options.length).length;
  if (!validN) throw new Error(`JSON 中未解析出有效题目（${file.name}）`);
  return { questions, source: 'json', name: String((parsed && parsed.name) || '').trim() || undefined };
}

/** 图片导入：读 dataURL → 压缩出存储版 → AI 直接看图出题（能理解整张图的布局与内容） */
async function customParseImage(file, mode = 'ai') {
  const dataUrl = await new Promise((res, rej) => {
    const fr = new FileReader();
    fr.onload = () => res(fr.result);
    fr.onerror = () => rej(new Error('读取图片失败'));
    fr.readAsDataURL(file);
  });
  // 存储版：超 1600px 压缩成 JPEG，防手机原图（数 MB）撑爆 IndexedDB/SQLite；AI 识别仍用原图保细节
  const storeUrl = await downscaleImageDataUrl(dataUrl, 1600);
  return customAiStructureImage(dataUrl, storeUrl, mode);
}

/** 图片 AI 结构化：视觉模型直接看图 → JSON；失败降级 OCR→文本 AI→本地规则。
 * 解析成功后把原图附加到每题（角色：有材料文本→材料图，否则题干图；纯图形空题干补占位）
 * mode='local' 时跳过 AI 视觉结构化，直接 OCR→本地规则 */
async function customAiStructureImage(dataUrl, storeUrl, mode = 'ai') {
  const sUrl = storeUrl || (await downscaleImageDataUrl(dataUrl, 1600)) || dataUrl;
  // 按需附图：一页解析出的多道文字题不再各自挂一张整页原图（否则题本导入后满屏 PDF 截图）。
  // 只有图形题（无文字选项 / 题干含"如图/表格"等 / AI 标记 needsImage）才附这一页的图。
  const { needsFigureImage } = await import('./lib/custom-parser.js');
  const attach = (qs) => (Array.isArray(qs) ? qs : []).map((q) => {
    const base = { ...q, prompt: String(q?.prompt ?? '').trim() || '（图形见题）' };
    if (!needsFigureImage(q)) return { ...base, images: [] };
    return { ...base, images: [{ role: String(q?.material ?? '').trim() ? 'material' : 'stem', dataUrl: sUrl }] };
  });
  let jsonText = '';
  let notice = '';
  // AI 模式：视觉模型直接看图结构化
  if (mode === 'ai') {
    try {
      const res = await api('/api/ai/structure', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ image: dataUrl }) });
      if (res.text) jsonText = res.text; else notice = res.notice || '';
    } catch (e) { notice = e.message; }
    if (jsonText) {
      // keepEmptyPrompt：纯图形题 AI 转写不出题干文字时，保留有选项/答案的题（附加图片后由 attach 补「（图形见题）」）
      const qs = await customAiJsonToQuestions(jsonText, true);
      if (qs.length) return { questions: attach(qs), raw: '', source: 'ai-image' };
    }
  }
  // 降级 / 本地模式：OCR 转文字 → 文本解析
  let ocrText = '';
  try {
    const r = await api('/api/ai/ocr', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ image: dataUrl, subject: '自定义' }) });
    if (r.text) ocrText = r.text; else notice = notice || r.notice || 'OCR 识别失败';
  } catch (e) { notice = notice || e.message; }
  if (ocrText) {
    const t = await customAiStructureText(ocrText, mode);
    const src = mode === 'local' ? 'ocr-local' : 'ocr-' + (t.source === 'ai' ? 'ai' : 'local');
    if (t.questions.length) return { questions: attach(t.questions), raw: ocrText, source: src };
  }
  return { questions: attach([{ prompt: `（图片解析失败：${notice || '未知错误'}）`, material: '', options: [], answer: '', answer_index: -1, analysis: '', failed: true }]), raw: '', source: 'failed' };
}

/** 文本 AI 结构化（AI 优先）：分批 ≤10 段调题目解析员；AI 未配置/失败/无结果 → 回退本地规则
 * mode='local' 时跳过 AI，直接使用本地规则解析 */
async function customAiStructureText(text, mode = 'ai') {
  const P = await import('./lib/custom-parser.js');
  const { aiStructure, parseTxt } = P;
  // 本地模式：直接走规则
  if (mode === 'local') {
    const qs = parseTxt(text);
    return { questions: qs, raw: text, source: 'local' };
  }
  const chunks = String(text).split(/\n{2,}/).map((s) => s.trim()).filter(Boolean);
  let ai = [];
  let aiFailed = false;
  if (chunks.length) {
    try {
      ai = await aiStructure(chunks, async (input) => {
        const res = await api('/api/ai/structure', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: input }) });
        if (!res.text) throw new Error(res.notice || '解析失败');
        return res.text;
      });
    } catch (e) { aiFailed = true; }
  }
  const usable = ai.filter((q) => (q.prompt || '').trim() && !q.failed);
  if (!aiFailed && usable.length) return { questions: ai, raw: text, source: 'ai' };
  // AI 失败/无结果 → 回退本地规则（未配置 key / 网络失败 / 模型输出无效时保证可用）
  const qs = parseTxt(text);
  if (qs.length) return { questions: qs, raw: text, source: 'local' };
  return { questions: aiFailed ? ai : [], raw: text };
}

/** 把 AI 返回的题目 JSON 文本解析为题目数组（提取 + 规范化答案）
 * keepEmptyPrompt：图片解析用——纯图形题 AI 可能转写不出题干文字，保留有选项/答案的题，由调用方补「（图形见题）」占位 */
async function customAiJsonToQuestions(jsonText, keepEmptyPrompt = false) {
  const { extractJson, normalizeAnswer } = await import('./lib/custom-parser.js');
  const data = extractJson(jsonText);
  const list = data && typeof data === 'object'
    ? (Array.isArray(data) ? data : (Array.isArray(data.questions) ? data.questions : []))
    : [];
  return list.map((q) => {
    const { answer, answer_index, options } = normalizeAnswer(q?.answer, Array.isArray(q?.options) ? q.options : []);
    return {
      prompt: String(q?.prompt ?? '').trim() || '',
      material: String(q?.material ?? '').trim() || '',
      options,
      answer,
      answer_index,
      // 剥「解析：」前缀（AI 忠实原文时可能带上，展示会与「解析」标签重复；与规则解析器行为一致）
      analysis: String(q?.analysis ?? '').trim().replace(/^(?:【?\s*解析\s*】?\s*[:：]?\s*)/, '') || '',
      category: String(q?.category ?? '').trim() || '',
      failed: false,
    };
  }).filter((q) => q.prompt || (keepEmptyPrompt && (q.options.length || q.answer)));
}

/** 粘贴文字解析：AI 优先，回退本地规则 */
async function customParsePasted(text, mode = 'ai') {
  return customAiStructureText(text, mode);
}

/** 题目区页面 → 按 y 带裁剪每题图（判断推理图形题、立体题、分类题等大图题干）
 * 原理：computeFigureCrops 用「题干行与选项块之间的大段空白」定位图形区（不依赖选项文案，
 * 分类题等文字选项也能命中）；整页渲染后按空白两侧基线裁剪。
 * 返回：该页每个题干行一个条目 { dataUrl|null }（与解析出的题目按文档顺序 1:1 对齐）；
 * 无「题干+选项」结构的页面（解析区/目录页）返回 [] */
async function extractQuestionPageImages(page, pdfjs, tc) {
  if (!tc || !tc.items || !tc.items.length) return [];
  const { computeFigureCrops } = await import('./lib/custom-parser.js');
  // 1. 按 y 分行（pdf.js transform [a,b,c,d,e,f] 中 f=y，向上；相邻行 y 差 > 4 视为不同行）
  const rows = [];
  for (const it of tc.items) {
    if (!it.transform) continue;
    const y = it.transform[5];
    const t = String(it.str || '');
    if (!t.trim()) continue;
    // 找最后一行（同 y 或 y 差 < 4）
    const last = rows[rows.length - 1];
    if (last && Math.abs(last.y - y) < 4) {
      last.text += (it.hasEOL ? '\n' : '') + t;
    } else {
      rows.push({ y, text: t });
    }
  }
  if (rows.length < 2) return [];
  // 2. 纯文本行即可定位图区（无需先渲染）：每题干行一条 {crop}
  const marks = computeFigureCrops(rows);
  if (!marks.length) return []; // 解析区/目录页：无选项块
  // 3. 有图区才渲染整页裁剪
  const SCALE = 1.5;
  const PAD = 8; // PDF 单位留白，防裁到字形边缘
  let canvas = null;
  let pageH = 0;
  if (marks.some((m) => m.crop)) {
    const vp = page.getViewport({ scale: SCALE });
    canvas = document.createElement('canvas');
    canvas.width = Math.min(Math.ceil(vp.width), 2000);
    canvas.height = Math.min(Math.ceil(vp.height), 3000);
    await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
    pageH = vp.height;
  }
  // pdf.js PDF y 向上 → 像素 y 向下：yPx = (pageH - yPdf) * scale
  return marks.map((m) => {
    if (!m.crop || !canvas) return { dataUrl: null, num: m.num ?? null };
    const yTopPx = Math.max(0, Math.floor((pageH - m.crop.yTop - PAD) * SCALE));
    const yBotPx = Math.min(canvas.height, Math.ceil((pageH - m.crop.yBottom + PAD) * SCALE));
    const h = yBotPx - yTopPx;
    if (h <= 10) return { dataUrl: null, num: m.num ?? null };
    const crop = document.createElement('canvas');
    crop.width = canvas.width;
    crop.height = h;
    crop.getContext('2d').drawImage(canvas, 0, yTopPx, canvas.width, h, 0, 0, canvas.width, h);
    return { dataUrl: crop.toDataURL('image/jpeg', 0.82), num: m.num ?? null };
  });
}

/** 提取 PDF 页面的材料图（资料分析类：材料表格是图片对象，文本层提取不到）
 * 触发：页面文本含「材料」标记 + 有图片对象 → 渲染整页 → 裁剪上部 55%（材料区）为材料图
 * 守卫：题干内联「[材料] xxx」的分析推理页（材料已是文字、图是无关插图）不算材料表格页，
 *   资料分析 PDF 的材料区是独立标签行（「材料一」「【材料一】」）+ 大图，不受影响
 * 说明：pdf.js 该版本 objs 不提供图片像素数据，只能整页渲染裁剪 */
async function extractPdfPageImages(page, pdfjs, pageText) {
  const pt = String(pageText || '');
  if (!/材料/.test(pt)) return []; // 非资料分析页（无材料标记）跳过
  if (/[\[【]\s*材料\s*[\]】]\s*\S/.test(deChineseSpace(pt))) return []; // 内联[材料]题干页：非材料表格页
  let opList;
  try { opList = await page.getOperatorList(); } catch { return []; }
  let imgCount = 0;
  for (let i = 0; i < opList.fnArray.length; i++) {
    if (opList.fnArray[i] === pdfjs.OPS.paintImageXObject) imgCount++;
  }
  if (!imgCount) return [];
  const vp = page.getViewport({ scale: 1.3 });
  const canvas = document.createElement('canvas');
  canvas.width = Math.min(Math.ceil(vp.width), 2000);
  canvas.height = Math.min(Math.ceil(vp.height), 2600);
  await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
  // 裁剪上部 55%（材料标题+表格区域；题目在下方）
  const cropH = Math.floor(canvas.height * 0.55);
  const crop = document.createElement('canvas');
  crop.width = canvas.width;
  crop.height = cropH;
  crop.getContext('2d').drawImage(canvas, 0, 0, canvas.width, cropH, 0, 0, canvas.width, cropH);
  return [{ dataUrl: crop.toDataURL('image/jpeg', 0.8), yRatio: 0.2 }];
}

/** PDF：文本层 → AI 优先；扫描页逐页转图 → 图片 AI 结构化（失败页降级）
 * 文本层拼接用 hasEOL 保留换行（pdf.js items 是字符级片段，join(' ') 会丢换行导致整页成一行）
 * 中文逐字排版处理：deChineseSpace 去中文字距空格（答 案 → 答案），丢页眉年份标题行
 * 页面图片对象（材料表格截图/图形题图）→ 渲染提取，上部图作为材料图附加到 material 缺失的题 */
/** 题干图附加：按 (季,题号) 合并匹配，确保每个裁剪精确挂到它自己的题（不错位、缺页自然跳过）
 * questionStems 与题目两端均按文档序、题号每季重置（回退=换季）；stems 是题目的有编号子序列
 * （选项折行/异常页面整页不产出 → 该题无图，其余仍正确对齐）。构造「季键」后双指针合并匹配。 */
function attachStemImages(withOpts, stems) {
  if (!withOpts.length || !stems.length) return;
  const hasAnyNum = stems.some((s) => s && s.num != null);
  if (!hasAnyNum) return; // 结构无法给出题号（如扫描件）→ 不冒险附加，保持旧行为
  const annotate = (arr, key) => {
    let season = 0, prev = 0;
    return arr.map((x) => {
      const n = key(x);
      if (n != null && prev > 0 && n <= prev) season++; // 题号回退 → 换季
      if (n != null) prev = n;
      return { x, season, num: n };
    });
  };
  const qk = annotate(withOpts, (q) => (q.num == null ? null : Number(q.num)));
  const sk = annotate(stems, (s) => (s.num == null ? null : Number(s.num)));
  let s = 0;
  for (const que of qk) {
    if (que.num == null) continue; // 无题号的题不参与
    while (s < sk.length) {
      const stem = sk[s];
      if (stem.num == null) { s++; continue; }
      if (stem.season < que.season || (stem.season === que.season && stem.num < que.num)) { s++; continue; } // 陈旧的裁剪（此前有题未检出）跳过
      if (stem.season > que.season || stem.num > que.num) break; // 该题无对应裁剪
      // 命中：题干行题号 == 本题题号 → 挂到本题（错不开位）
      if (stem.x && stem.x.dataUrl) que.x.images = [{ role: 'stem', dataUrl: stem.x.dataUrl }];
      s++;
      break;
    }
  }
}

/** PDF 文本层 → 按 Y 坐标聚类成行（hasEOL 不可靠，实测会把选项与下一题题干拼成一行） */
function pageTextByY(items) {
  const rows = [];
  for (const it of items) {
    const s = it && it.str;
    if (!s) continue;
    const tr = (it.transform && it.transform.length >= 6) ? it.transform : [1, 0, 0, 1, 0, 0];
    const y = tr[5];
    const x = tr[4];
    let row = rows.find((r) => Math.abs(r.y - y) <= 2.5);
    if (!row) { row = { y, items: [] }; rows.push(row); }
    row.items.push({ x, s });
  }
  rows.sort((a, b) => b.y - a.y); // PDF 的 y 轴向上
  return rows.map((r) => r.items.sort((a, b) => a.x - b.x).map((i) => i.s).join('')).join('\n');
}

/** 精准字符归一：康熙部首（⼀⾏⽤）与全角 ASCII 转常规；保留 ①②③④ 等序号 */
function normalizePdfChars(s) {
  return String(s || '')
    .replace(/[\u2E80-\u2FDF]/g, (c) => c.normalize('NFKC'))
    .replace(/[\uFF01-\uFF5E]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
    .replace(/\u3000/g, ' ');
}

/** 文件指纹（秒级）：名称+大小+首 512KB，做导入缓存 key */
async function quickFileHash(file) {
  try {
    const buf = new Uint8Array(await file.slice(0, 512 * 1024).arrayBuffer());
    let h = 2166136261;
    for (let i = 0; i < buf.length; i += 7) { h ^= buf[i]; h = Math.imul(h, 16777619); }
    return `${file.size}-${(h >>> 0).toString(36)}`;
  } catch {
    return `${file.size}-${file.name}`;
  }
}

/** 扫描页解析缓存（按 文件指纹 + 页号）：同一份题本重传时 0 token 秒回 */
function pdfCacheDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('kaogong_pdf_import', 1);
    req.onupgradeneeded = () => {
      const d = req.result;
      if (!d.objectStoreNames.contains('pages')) d.createObjectStore('pages');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function pdfCacheGet(key) {
  try {
    const db = await pdfCacheDb();
    return await new Promise((resolve) => {
      const r = db.transaction('pages', 'readonly').objectStore('pages').get(key);
      r.onsuccess = () => resolve(r.result || null);
      r.onerror = () => resolve(null);
    });
  } catch { return null; }
}
async function pdfCachePut(key, value) {
  try {
    const db = await pdfCacheDb();
    await new Promise((resolve) => {
      const tx = db.transaction('pages', 'readwrite');
      tx.objectStore('pages').put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch { /* 缓存失败不影响导入 */ }
}

/**
 * 扫描页智能渲染：省 token 的关键
 *  ① 空白页/近空白页 → 直接跳过（不发图）
 *  ② 只裁内容区（去掉四周留白）→ 像素更少 → 视觉 token 更少
 *  ③ 长边压到 ~1400px（视觉模型内部也会缩，发太大纯浪费）
 *  ④ 同一页重复（页眉页脚版式相同导致）→ 跳过
 * 返回 { blank, dataUrl, cropRatio }
 */
async function renderScannedPage(page, targetLongEdge = 1200) {
  const base = page.getViewport({ scale: 1 });
  const scale = Math.min(2, Math.max(1, targetLongEdge / Math.max(base.width, base.height)));
  const vp = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(vp.width);
  canvas.height = Math.ceil(vp.height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  await page.render({ canvasContext: ctx, viewport: vp }).promise;

  // 内容 bbox（亮度 < 235 视为有内容）
  const { data, width, height } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  let minX = width, minY = height, maxX = -1, maxY = -1, ink = 0, sampled = 0;
  const STEP = 2; // 隔 2 像素抽样：bbox 精度足够，速度快 4 倍
  for (let y = 0; y < height; y += STEP) {
    const row = y * width * 4;
    for (let x = 0; x < width; x += STEP) {
      const i = row + x * 4;
      const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      sampled++;
      if (lum < 235) {
        ink++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  const inkRatio = ink / Math.max(1, sampled);
  if (maxX < 0 || inkRatio < 0.004) return { blank: true, inkRatio };
  const pad = 10;
  const sx = Math.max(0, minX - pad);
  const sy = Math.max(0, minY - pad);
  const sw = Math.min(width - sx, maxX - minX + pad * 2 + 1);
  const sh = Math.min(height - sy, maxY - minY + pad * 2 + 1);
  const crop = document.createElement('canvas');
  crop.width = sw;
  crop.height = sh;
  crop.getContext('2d').drawImage(canvas, sx, sy, sw, sh, 0, 0, sw, sh);
  return {
    blank: false,
    dataUrl: crop.toDataURL('image/jpeg', 0.85),
    cropRatio: (sw * sh) / (width * height),
    inkRatio,
  };
}

async function customParsePdf(file, mode = 'ai') {
  const { dedupeQuestions, deChineseSpace, parseTxt, attachMaterialImages } = await import('./lib/custom-parser.js');
  const { addJudgeOptions } = await import('./lib/answer-key.js');
  const pdfjs = await import('./vendor/pdfjs/pdf.min.js');
  pdfjs.GlobalWorkerOptions.workerSrc = './vendor/pdfjs/pdf.worker.min.js';
  const doc = await pdfjs.getDocument({ data: await file.arrayBuffer() }).promise;
  const texts = [];
  const pendingImgs = [];   // [{ pageNo, dataUrl }]
  const all = [];           // 提前声明：缓存命中的页可以直接进结果
  const fileHash = await quickFileHash(file);
  const stats = { pages: doc.numPages, textPages: 0, scanPages: 0, blankSkipped: 0, cacheHits: 0, dupSkipped: 0, cropSaved: 0 };
  const seenPageSig = new Set();
  const materialImgs = [];
  const questionStems = []; // 题目区页每题干行一个条目 {dataUrl|null}，按 PDF 顺序扁平化（与解析题目 1:1 对齐）
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const tc = await page.getTextContent();
    // hasEOL=true 的行尾补换行，其余补空格（保留 PDF 行结构）
    // 按 Y 坐标重建行：pdf.js 的 hasEOL 不可靠（实测「选项 D」会与下一题题干拼成一行），
    // 行坐标聚类才能还原真实行结构；字符归一保留 ①②③（整体 NFKC 会把 ① 变成 1）。
    const pageText = normalizePdfChars(pageTextByY(tc.items)).replace(/[ \t]{2,}/g, ' ').trim();
    const pt = deChineseSpace(pageText);
    // 页面图片对象（材料表格截图）→ 渲染提取上部材料区，作材料图候选（资料分析类；用去空格后的文本判断「材料」标记）
    try {
      const imgs = await extractPdfPageImages(page, pdfjs, pt);
      if (imgs.length) materialImgs.push(imgs[0].dataUrl);
    } catch { /* 图片提取失败不影响文本解析 */ }
    // 题目区页面：按题干行定位图区裁剪（图形题/立体题/分类题等大图题干，与材料图独立）
    if (pt.length > 20) {
      try {
        const stems = await extractQuestionPageImages(page, pdfjs, tc);
        for (const s of stems) questionStems.push(s);
      } catch { /* 题图提取失败不影响文本解析 */ }
      texts.push(pt);
      stats.textPages++;
      continue;
    }
    // 纯图片页（扫描件）：先查缓存 → 再智能渲染（跳过空白/裁掉留白/压分辨率）
    const cacheKey = `p|${fileHash}|${p}`;
    const cachedQs = await pdfCacheGet(cacheKey);
    if (cachedQs) {
      all.push(...cachedQs);
      stats.cacheHits++;
      continue;
    }
    const tRender = performance.now();
    const rendered = await renderScannedPage(page);
    console.log(`[pdf] p${p} render ${Math.round(performance.now() - tRender)}ms blank=${rendered.blank} crop=${(rendered.cropRatio || 0).toFixed(2)}`);
    if (rendered.blank) { stats.blankSkipped++; continue; }
    const sig = `${rendered.dataUrl.length}|${rendered.dataUrl.slice(200, 260)}`;
    if (seenPageSig.has(sig)) { stats.dupSkipped++; continue; }
    seenPageSig.add(sig);
    stats.cropSaved += 1 - (rendered.cropRatio || 1);
    pendingImgs.push({ pageNo: p, dataUrl: rendered.dataUrl });
    stats.scanPages++;
  }
  // 文本页
  if (texts.length) {
    const cleaned = texts.join('\n\n').split('\n').filter((l) => !/^\s*\d{4}\s*年.*(?:国考|联考|行政执法).*(?:卷|资料分析)/.test(l)).join('\n');
    if (mode === 'local') {
      // 本地模式：只用规则解析，不调用 AI
      const local = parseTxt(cleaned);
      attachStemImages(local.filter((q) => q.options.length), questionStems);
      attachMaterialImages(local, materialImgs);
      all.push(...local);
    } else {
      // AI 模式：本地规则优先（PDF 文本层结构完整时规则解析质量高且秒出；AI 处理整卷易超时/截断，仅兜底）
      const local = parseTxt(cleaned);
      const localOk = local.filter((q) => q.options.length || q.answer).length >= 5;
      if (localOk) {
        const withOpts = local.filter((q) => q.options.length);
        attachStemImages(withOpts, questionStems);
        attachMaterialImages(local, materialImgs);
        all.push(...local);
      } else {
        const r = await customAiStructureText(cleaned, mode);
        all.push(...r.questions);
      }
    }
  }
  // 页数多时提醒"先 OCR 再导入"这条更省的路（0 token）
  if (pendingImgs.length >= 20) {
    toast(`本文件 ${pendingImgs.length} 页扫描件，全程识图约 ${Math.max(1, Math.round(pendingImgs.length * 6 / 60))} 分钟。建议先用电脑 OCR 转成 txt，再跑 tools/tiku-convert.mjs 生成 JSON 导入（0 token、几秒）`);
  }
  // 前置守卫：扫描件且识图 AI 未配置 key → 直接跳过识图，避免白等几分钟（0 token）
  if (pendingImgs.length && mode !== 'local') {
    try {
      const agents = await api('/api/ai/agents');
      const vision = (Array.isArray(agents) ? agents : (agents.agents || [])).find((a) => a.role === 'image-reader');
      if (!vision || !vision.api_key_masked) {
        toast(`检测到 ${pendingImgs.length} 页扫描件，但「识图转写员」未配置 api_key，已跳过识图（省 token）`);
        for (const item of pendingImgs) {
          all.push({
            prompt: `【第 ${item.pageNo} 页扫描件：未配置识图 AI，暂未识别】`,
            material: '', options: [], answer: '', answer_index: -1, analysis: '',
            images: [{ role: 'stem', dataUrl: item.dataUrl }],
            failed: true,
          });
        }
        pendingImgs.length = 0;
      }
    } catch { /* 检查失败就按原流程走 */ }
  }
  // 扫描页（只对「非空白 + 非缓存命中」的页调 AI）；并发 2，总耗时约减半
  const CONCURRENCY = 2;
  const pageResults = new Array(pendingImgs.length);
  let cursor = 0;
  const stEl = () => document.querySelector('#import-status') || document.querySelector('.import-progress-text');
  const worker = async () => {
    while (cursor < pendingImgs.length) {
      const i = cursor++;
      const item = pendingImgs[i];
      const s = stEl();
      if (s) s.textContent = `识别扫描页 ${i + 1}/${pendingImgs.length}…`;
      try {
        const tAi = performance.now();
        const r = await customAiStructureImage(item.dataUrl, null, mode);
        pageResults[i] = r.questions || [];
        console.log(`[pdf] p${item.pageNo} ai ${Math.round(performance.now() - tAi)}ms ok=${pageResults[i].length}`);
        if (pageResults[i].length) await pdfCachePut(`p|${fileHash}|${item.pageNo}`, pageResults[i]);
      } catch (e) {
        console.log(`[pdf] p${item.pageNo} ai fail: ${e.message}`);
        pageResults[i] = [{ prompt: `【第 ${item.pageNo} 页扫描件解析失败：${e.message}】`, material: '', options: [], answer: '', answer_index: -1, analysis: '', failed: true }];
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, Math.max(1, pendingImgs.length)) }, () => worker()));
  for (const arr of pageResults) if (arr && arr.length) all.push(...arr);
  // 过滤封面/页眉等无题结构的块（无选项且无答案且无解析），保留真正题目与失败项
  // 判断题先补「正确/错误」选项：题本里判断题没有 A-D 选项，必须先补，否则会被下方"无选项"过滤丢弃
  for (const q of all) addJudgeOptions(q);
  const qs = dedupeQuestions(all.filter((q) => (q.prompt || '').trim())).filter((q) => q.failed || q.options.length || q.answer || q.analysis);
  stats.cropSaved = Math.round(stats.cropSaved * 10) / 10;
  // 把"省了多少"告诉用户（省 token 的关键指标）
  try {
    if (stats.scanPages || stats.blankSkipped || stats.cacheHits || stats.dupSkipped) {
      const bits = [];
      if (stats.cacheHits) bits.push(`复用缓存 ${stats.cacheHits} 页（0 token）`);
      if (stats.blankSkipped) bits.push(`跳过空白 ${stats.blankSkipped} 页`);
      if (stats.dupSkipped) bits.push(`跳过重复 ${stats.dupSkipped} 页`);
      if (stats.scanPages) bits.push(`需识别 ${stats.scanPages} 页`);
      if (stats.cropSaved > 0) bits.push(`裁边省 ${Math.round(stats.cropSaved * 100)}% 像素`);
      toast(bits.join(' · '));
    }
  } catch { /* 提示失败不影响导入 */ }
  return { questions: qs, raw: texts.join('\n\n'), stats };
}

/** 导入预览（卡片列表，导入前可逐题编辑/删除）+ 确认导入 */
/** 批量填答案弹层：粘贴答案串 → 按题号套用（题本类 PDF 没有答案，这是必经一步） */
async function openAnswerSheet(qs) {
  const { parseAnswerKey, applyAnswers } = await import('./lib/answer-key.js');
  const overlay = el('div', 'sheet-overlay');
  overlay.innerHTML = `
    <div class="sheet sheet-wide">
      <div class="sheet-head"><b>${ico('clipboard', 16)} 批量填答案</b><button class="sheet-close">✕</button></div>
      <div class="card-sub">支持这些写法：<b>1-5 ABCCD</b>（区间+一串）、<b>1.A 2.B 3.C</b>、<b>1 A 2 B</b>；也可以直接从答案页复制多行。</div>
      <textarea class="sl-input" id="ans-input" style="min-height:150px" placeholder="1-5 ABCCD&#10;6-10 DABCC&#10;11.A 12.B 13.C"></textarea>
      <div class="action-row" style="margin-top:12px">
        <button class="btn btn-ghost" id="ans-cancel">取消</button>
        <button class="btn btn-primary" id="ans-apply">套用答案</button>
      </div>
    </div>`;
  document.body.appendChild(overlay);
  try { const cb = overlay.querySelector('#cfg-custom'); if (cb) cb.checked = localStorage.getItem('paper_with_custom') === '1'; } catch { /* 忽略 */ }
  overlay.querySelector('.sheet-close').onclick = () => overlay.remove();
  overlay.querySelector('#ans-cancel').onclick = () => overlay.remove();
  overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });
  overlay.querySelector('#ans-apply').onclick = () => {
    const text = overlay.querySelector('#ans-input').value || '';
    const map = parseAnswerKey(text);
    if (!map.size) { toast('没识别到答案，检查格式（如 1-5 ABCCD）'); return; }
    const applied = applyAnswers(qs, map);
    overlay.remove();
    toast(`已套用 ${applied} 题答案（识别 ${map.size} 条）`);
    customRenderPreview(qs, ($('#import-name') && $('#import-name').value) || '');
  };
}

let lastImportQs = [];
let lastImportName = '';

function customRenderPreview(qs, defaultName) {
  lastImportQs = Array.isArray(qs) ? qs : [];
  lastImportName = defaultName || '';
  const box = $('#import-preview');
  if (!box) return;
  if (!qs.length) { box.innerHTML = '<div class="card"><h3>解析结果</h3><div class="empty">未解析出题目，请检查文件内容或格式。</div></div>'; return; }
  const failedCount = qs.filter((q) => q.failed).length;
  const nameNow = ((($('#import-name') || {}).value || '').trim()) || defaultName || '';
  box.innerHTML = `
    <div class="card">
      <div class="pv-head">
        <div class="pv-title">解析结果 <span class="pv-count">${qs.length} 题</span>${failedCount ? `<span class="tag warn">${failedCount} 题待人工修正</span>` : ''}</div>
        <p class="muted pv-hint">${failedCount ? '标记「待人工修正」的题目解析不完整，建议先点「编辑」检查后再导入。' : '每道题都可以在导入前点「编辑」微调内容。'}</p>
      </div>
      <div class="pv-confirm">
        <div class="pv-name-row">
          <label class="pv-name-label" for="import-name">模块名称</label>
          <input type="text" class="field-input" id="import-name" value="${esc(nameNow)}" placeholder="给这批题起个名字，如：言语理解 第 3 章">
          <p class="muted">一次导入 = 一个模块，导入后也可以随时改名。</p>
        </div>
        <div class="pv-answer-row">
          <button class="btn btn-ghost" id="import-answer">${ico('clipboard', 14)} 批量填答案</button>
          <span class="muted" id="import-answer-stat">已填 0/${qs.length}</span>
          <span class="muted">题本类 PDF 通常没有答案，可粘贴「1-5 ABCCD…」一次补齐</span>
        </div>
        <div class="pv-meta-row">
          <select id="import-subject" title="这批题属于哪个科目（影响刷题统计与错题本归属）">
            <option value="">科目：不限（归入「自定义」）</option>
            <option value="行测">行测</option>
            <option value="职测">职测</option>
            <option value="综应">综应</option>
            <option value="申论">申论</option>
            <option value="刷题本">刷题本（导入后进「刷题本」入口）</option>
          </select>
          <button class="btn btn-primary" id="import-ok" style="flex:0 0 auto">${ico('checkCircle', 15)} 确认导入 ${qs.length} 题</button>
        </div>
        <div class="import-ok-progress" id="import-ok-progress" hidden>
          <div class="import-ok-bar"><div class="fill" id="import-ok-fill"></div></div>
          <span class="import-ok-status" id="import-ok-status"></span>
        </div>
      </div>
      <div class="pv-list">
        ${qs.map((q, i) => previewCardHtml(q, i)).join('')}
      </div>
    </div>
  `;
  const ansBtn = $('#import-answer');
  if (ansBtn) ansBtn.onclick = () => openAnswerSheet(qs);
  const ansStat = $('#import-answer-stat');
  if (ansStat) {
    const filled = qs.filter((q) => q.answer && String(q.answer).trim()).length;
    ansStat.textContent = `已填 ${filled}/${qs.length}`;
  }
  $('#import-ok').onclick = async () => {
    // 大题库写入可能耗时数秒：进 handler 前立刻禁用按钮，防止重复点击误导入多个相同题库
    const btn = $('#import-ok');
    if (btn.disabled) return;
    const name = $('#import-name').value.trim() || '未命名批次';
    // 本地（App）模式逐题写 IndexedDB 慢，走 handler 分批回调显示真实进度；服务器模式单事务很快，按钮 spinner 即足够
    const local = !!window.__LOCAL_API_PROMISE__;
    const pr = $('#import-ok-progress');
    const fill = $('#import-ok-fill');
    const status = $('#import-ok-status');
    const setProgress = (done, total) => {
      if (!fill) return;
      fill.style.width = total ? `${Math.min(100, Math.round((done / total) * 100))}%` : '0%';
      if (status) status.textContent = `正在写入… ${done}/${total} 题`;
    };
    btn.disabled = true;
    btn.innerHTML = '<span class="btn-spinner"></span>正在导入…';
    if (local && pr) pr.hidden = false;
    try {
      const r = await api('/api/custom/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name,
          subject: $('#import-subject').value,
          questions: qs.map((q) => ({ prompt: q.prompt || '', material: q.material || '', options: q.options || [], answer: q.answer || '', answer_index: q.answer_index == null ? -1 : q.answer_index, analysis: q.analysis || '', category: q.category || '', images: q.images || [] })),
        }),
        onProgress: setProgress,
      });
      toast(`已导入「${r.name}」${r.count} 题`);
      renderCustomBank();
    } catch (e) {
      toast('导入失败：' + e.message);
    } finally {
      btn.disabled = false;
      btn.innerHTML = `${ico('checkCircle', 15)} 确认导入 ${qs.length} 题`;
      if (fill) fill.style.width = '0%';
      if (pr) pr.hidden = true;
    }
  };
  box.querySelectorAll('.pv-card').forEach((card, i) => {
    card.querySelector('[data-pv="edit"]').onclick = () => customPreviewEditQuestion(qs, i);
    card.querySelector('[data-pv="del"]').onclick = () => {
      qs.splice(i, 1);
      customRenderPreview(qs, defaultName);
    };
  });
}

const OPT_LETTERS = 'ABCDEFGH';

/** 选项拆分为 字母+文本（兼容已带 "A. " 前缀的选项） */
function customOptionParts(o, i) {
  const s = String(o ?? '');
  const m = s.match(/^[（(]?([A-Ha-h])[)）]?[.、．:：]\s*(.*)$/);
  return m ? { letter: m[1].toUpperCase(), text: m[2] } : { letter: OPT_LETTERS[i] || '', text: s };
}

/** 答案 → 字母集合（单选/多选/判断，用于选项高亮） */
function customAnswerLetters(q) {
  const set = new Set();
  const a = String(q?.answer || '').trim();
  const idx = Number(q?.answer_index ?? -1);
  if (idx >= 0 && idx < OPT_LETTERS.length) set.add(OPT_LETTERS[idx]);
  if (/^\[/.test(a)) {
    try { JSON.parse(a).forEach((i) => set.add(String.fromCharCode(65 + Number(i)))); } catch {}
  } else {
    String(a).toUpperCase().replace(/[^A-H]/g, '').split('').forEach((c) => set.add(c));
  }
  return set;
}

/** 导入预览单题卡片 */
function previewCardHtml(q, i) {
  const opts = asOptionList(q.options);
  const ansText = q.answer ? customAnswerDisplay(q.answer, opts) : '';
  const ansLetters = customAnswerLetters(q);
  return `
    <div class="pv-card${q.failed ? ' fail' : ''}">
      ${q.failed ? `<div class="pv-fail-banner">${ico('alert', 13)} AI 未能完整解析此题，已按原文保留，建议先点「编辑」修正</div>` : ''}
      ${q.image_missing ? `<span class="tag warn pv-img-missing">${ico('image', 12)} 缺题图（图形题图片未随文件提供）</span>` : ''}
      <div class="pv-card-head">
        <span class="pv-no">${i + 1}</span>
        ${q.category ? `<span class="pv-category">${esc(q.category)}</span>` : ''}
        <span class="pv-answer${q.answer ? ' ok' : ''}">${q.answer ? '答案 ' + esc(ansText) : '无答案'}</span>
        <span class="pv-actions">
          <button class="mini" data-pv="edit">${ico('pen', 13)} 编辑</button>
          <button class="mini danger" data-pv="del">${ico('trash', 13)} 删除</button>
        </span>
      </div>
      <div class="pv-prompt">${esc(q.prompt || '（空题干）')}</div>
      ${asImageList(q.images).length ? `<div class="pv-imgs">${asImageList(q.images).map((im) => `<div class="pv-img"><img src="${im.dataUrl}" alt="题目图片"><span class="pv-img-role">${im.role === 'material' ? '材料图' : '题干图'}</span></div>`).join('')}</div>` : ''}
      ${q.material ? `<details class="pv-details"><summary>材料</summary><div class="pv-fold">${esc(q.material)}</div></details>` : ''}
      ${opts.length ? `<div class="pv-opts">${opts.map((o, oi) => {
        const p = customOptionParts(o, oi);
        return `<div class="pv-opt${ansLetters.has(p.letter) ? ' ok' : ''}"><span class="pv-opt-letter">${p.letter || '•'}</span><span>${esc(customOptionDisplayText(p.text))}</span></div>`;
      }).join('')}</div>` : ''}
      ${q.analysis ? `<details class="pv-details"><summary>解析</summary><div class="pv-fold">${esc(q.analysis)}</div></details>` : '<div class="pv-no-fold">无解析</div>'}
    </div>`;
}

/** 编辑弹窗字段（题干/材料/选项/答案/解析 分区，两个编辑弹窗共用） */
function editQuestionFieldsHtml(q, ansDisplay) {
  return `
    <div class="eq-section">
      <div class="eq-section-title">题干</div>
      <textarea id="eq-prompt" class="field-area" rows="3">${esc(q.prompt || '')}</textarea>
    </div>
    <div class="eq-section">
      <div class="eq-section-title">材料 <span class="muted">（材料题才有；没有留空）</span></div>
      <textarea id="eq-material" class="field-area" rows="2">${esc(q.material || '')}</textarea>
    </div>
    <div class="eq-section">
      <div class="eq-section-title">选项 <span class="muted">（每行一个，如 A. 选项内容；无选项留空）</span></div>
      <textarea id="eq-options" class="field-area" rows="${Math.max(2, (q.options || []).length)}">${esc((q.options || []).join('\n'))}</textarea>
    </div>
    <div class="eq-section">
      <div class="eq-section-title">答案 <span class="muted">（A / AB / 正确 / 错误；留空 = 无答案不判分）</span></div>
      <input type="text" class="field-input" id="eq-answer" value="${esc(ansDisplay)}" placeholder="如 B 或 AB">
    </div>
<div class="eq-section">
	      <div class="eq-section-title">解析 <span class="muted">（没有留空）</span></div>
	      <textarea id="eq-analysis" class="field-area" rows="2">${esc(q.analysis || '')}</textarea>
	    </div>
	    <div class="eq-section">
	      <div class="eq-section-title">分类 <span class="muted">（行测子科目；AI 自动识别，也可手动修改）</span></div>
	      <select id="eq-category" class="field-input" style="padding:9px 10px">
	        <option value="">未分类</option>
	        <option value="言语理解"${q.category === '言语理解' ? ' selected' : ''}>言语理解</option>
	        <option value="判断推理"${q.category === '判断推理' ? ' selected' : ''}>判断推理</option>
	        <option value="数量关系"${q.category === '数量关系' ? ' selected' : ''}>数量关系</option>
	        <option value="资料分析"${q.category === '资料分析' ? ' selected' : ''}>资料分析</option>
	        <option value="常识判断"${q.category === '常识判断' ? ' selected' : ''}>常识判断</option>
	        <option value="申论"${q.category === '申论' ? ' selected' : ''}>申论</option>
	        <option value="综应"${q.category === '综应' ? ' selected' : ''}>综应</option>
	      </select>
	    </div>
	    <div class="eq-section">
      <div class="eq-section-title">图片 <span class="muted">（题干图随题干显示；材料图随材料显示）</span></div>
      <div class="eq-images" id="eq-images"></div>
      <label class="btn btn-ghost eq-img-add"><input type="file" accept="image/*" hidden id="eq-img-file">＋ 添加图片</label>
    </div>`;
}

/** 编辑弹窗图片区渲染：缩略图 + 角色切换 + 删除；imgs 为可变数组，变更后重渲染 */
function renderEqImages(imgs) {
  const box = $('#eq-images');
  if (!box) return;
  box.innerHTML = imgs.map((im, i) => `
    <div class="eq-img">
      <img src="${im.dataUrl}" alt="题目图片">
      <select data-role="${i}" title="图片位置">
        <option value="stem"${im.role === 'stem' ? ' selected' : ''}>题干图</option>
        <option value="material"${im.role === 'material' ? ' selected' : ''}>材料图</option>
      </select>
      <button type="button" class="mini danger" data-del="${i}">${ico('trash', 12)} 删除</button>
    </div>`).join('') || '<div class="muted">无图片</div>';
  box.querySelectorAll('select[data-role]').forEach((sel) => {
    sel.onchange = () => { imgs[Number(sel.dataset.role)].role = sel.value; };
  });
  box.querySelectorAll('[data-del]').forEach((btn) => {
    btn.onclick = () => { imgs.splice(Number(btn.dataset.del), 1); renderEqImages(imgs); };
  });
}

/** 编辑弹窗添加图片：文件 → 压缩 → 默认题干图 → 重渲染 */
function wireEqImageAdd(imgs) {
  const input = $('#eq-img-file');
  if (!input) return;
  input.onchange = async () => {
    const f = input.files && input.files[0];
    input.value = '';
    if (!f) return;
    try {
      const dataUrl = await new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = () => rej(new Error('读取图片失败')); fr.readAsDataURL(f); });
      imgs.push({ role: 'stem', dataUrl: await downscaleImageDataUrl(dataUrl, 1600) });
      renderEqImages(imgs);
    } catch (e) { toast('添加图片失败：' + e.message); }
  };
}

/** 单题编辑弹窗（保存时自动重算 answer_index） */
function customEditQuestion(q, batchName) {
  const ansDisplay = /^\[/.test(q.answer || '') ? customAnswerDisplay(q.answer, q.options) : q.answer || '';
  const imgs = asImageList(q.images).map((im) => ({ ...im }));
  const sheet = customSheet(`
    <h3>编辑题目 <span class="muted">（${esc(batchName || '')}）</span></h3>
    ${q.material_id ? `<div class="cfg-tip" style="margin-bottom:8px">${ico('layers', 13)} 该题属于材料组：刷题时同组题共用一份材料，显示「第 n/m 小问」；材料内容以组内第一个有材料的题为准</div>` : ''}
    ${editQuestionFieldsHtml(q, ansDisplay)}
    <div class="sheet-actions">
      <button class="btn btn-primary" id="eq-save" style="flex:0 0 auto">${ico('save', 15)} 保存</button>
      <button class="btn btn-ghost" id="eq-cancel" style="flex:0 0 auto">取消</button>
    </div>
  `, true);
  renderEqImages(imgs);
  wireEqImageAdd(imgs);
  $('#eq-cancel').onclick = () => sheet.remove();
  $('#eq-save').onclick = async () => {
    const options = $('#eq-options').value.split('\n').map((s) => s.trim()).filter(Boolean);
    const { normalizeAnswer } = await import('./lib/custom-parser.js');
    const norm = normalizeAnswer($('#eq-answer').value.trim(), options);
    try {
await api('/api/custom/question?id=' + q.id, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
	        id: q.id,
	        prompt: $('#eq-prompt').value.trim(),
	        material: $('#eq-material').value.trim(),
	        options: norm.options,
	        answer: norm.answer,
	        answer_index: norm.answer_index,
	        analysis: $('#eq-analysis').value.trim(),
	        category: $('#eq-category').value,
	        images: imgs,
	      }) });
      sheet.remove();
      toast('已保存');
      renderCustomBatch(q.batch_id, true);
    } catch (e) { toast('保存失败：' + e.message); }
  };
}

/** 导入预览中的单题编辑（保存后更新预览数据并重渲染） */
function customPreviewEditQuestion(qs, i) {
  const q = qs[i];
  const ansDisplay = /^\[/.test(q.answer || '') ? customAnswerDisplay(q.answer, q.options) : q.answer || '';
  const imgs = asImageList(q.images).map((im) => ({ ...im }));
  const sheet = customSheet(`
    <h3>编辑第 ${i + 1} 题 <span class="muted">（导入前修正）</span></h3>
    ${editQuestionFieldsHtml(q, ansDisplay)}
    <div class="sheet-actions">
      <button class="btn btn-primary" id="pq-save" style="flex:0 0 auto">${ico('save', 15)} 保存</button>
      <button class="btn btn-ghost" id="pq-cancel" style="flex:0 0 auto">取消</button>
    </div>
  `, true);
  renderEqImages(imgs);
  wireEqImageAdd(imgs);
  $('#pq-cancel').onclick = () => sheet.remove();
  $('#pq-save').onclick = async () => {
    const options = $('#eq-options').value.split('\n').map((s) => s.trim()).filter(Boolean);
    const { normalizeAnswer } = await import('./lib/custom-parser.js');
    const norm = normalizeAnswer($('#eq-answer').value.trim(), options);
qs[i] = {
	      ...q,
	      prompt: $('#eq-prompt').value.trim(),
	      material: $('#eq-material').value.trim(),
	      options: norm.options,
	      answer: norm.answer,
	      answer_index: norm.answer_index,
	      analysis: $('#eq-analysis').value.trim(),
	      category: $('#eq-category').value,
	      images: imgs,
	      failed: false,
	    };
	    sheet.remove();
	    toast('已保存');
	    customRenderPreview(qs, '');
	  };
	}

function customRenameBatch(b) {
  const sheet = customSheet(`
    <h3>模块改名</h3>
    <label>名称</label>
    <input type="text" class="field-input" id="rn-name" value="${esc(b.name)}">
    <label>科目 <span class="muted">（影响刷题统计与错题本归属）</span></label>
    <select id="rn-subject" class="field-input">
      <option value="">科目：不限（归入「自定义」）</option>
      <option value="行测"${b.subject === '行测' ? ' selected' : ''}>行测</option>
      <option value="职测"${b.subject === '职测' ? ' selected' : ''}>职测</option>
      <option value="综应"${b.subject === '综应' ? ' selected' : ''}>综应</option>
      <option value="申论"${b.subject === '申论' ? ' selected' : ''}>申论</option>
    </select>
    <div class="sheet-actions">
      <button class="btn btn-primary" id="rn-ok" style="flex:0 0 auto">${ico('save', 15)} 保存</button>
      <button class="btn btn-ghost" id="rn-cancel" style="flex:0 0 auto">取消</button>
    </div>
  `);
  $('#rn-cancel').onclick = () => sheet.remove();
  $('#rn-ok').onclick = async () => {
    const name = $('#rn-name').value.trim();
    if (!name) { toast('名称不能为空'); return; }
    try {
      await api('/api/custom/batch?id=' + b.id, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: b.id, name, subject: $('#rn-subject').value }) });
      sheet.remove();
      toast('已保存');
      renderCustomBank(true);
    } catch (e) { toast('保存失败：' + e.message); }
  };
}

/** 题目详情弹窗：完整展示题干/材料/选项/答案/解析 + 编辑/删除入口 */
function asImageList(v) { if (Array.isArray(v)) return v; if (typeof v === 'string' && v.trim()) { try { const a = JSON.parse(v); if (Array.isArray(a)) return a; } catch { /* 旧版导入可能坏了 */ } } return []; }
function asOptionList(v) { if (Array.isArray(v)) return v; if (typeof v === 'string' && v.trim()) { try { const a = JSON.parse(v); if (Array.isArray(a)) return a; } catch { /* ignore */ } } return []; }
function customQuestionDetail(q, batchName) {
  const opts = Array.isArray(q.options) ? q.options : [];
  const ansText = q.answer ? customAnswerDisplay(q.answer, opts) : '';
  const ansLetters = customAnswerLetters(q);
  const sheet = customSheet(`
    <h3>题目详情 <span class="muted">（${esc(batchName || '')}）</span></h3>
    ${q.material_id ? `<div class="cfg-tip" style="margin-bottom:8px">${ico('layers', 13)} 该题属于材料组：刷题时同组题共用一份材料，显示「第 n/m 小问」</div>` : ''}
    <div class="qd-block">
      <div class="qd-label">题干</div>
      <div class="qd-content">${esc(q.prompt || '（空题干）')}</div>
    </div>
    ${asImageList(q.images).length ? `<div class="qd-block"><div class="qd-label">图片</div><div class="qd-content">${asImageList(q.images).map((im) => `<img src="${im.dataUrl}" alt="题目图片" style="max-width:100%;border-radius:8px;margin:4px 0;display:block"><span class="muted" style="font-size:12px">${im.role === 'material' ? '材料图' : '题干图'}</span>`).join('')}</div></div>` : ''}
    ${q.material ? `<div class="qd-block"><div class="qd-label">材料</div><div class="qd-content">${esc(q.material)}</div></div>` : ''}
    ${opts.length ? `<div class="qd-block"><div class="qd-label">选项</div><div class="qd-opts">${opts.map((o, oi) => {
      const p = customOptionParts(o, oi);
      return `<div class="qd-opt${ansLetters.has(p.letter) ? ' ok' : ''}"><span class="qd-opt-letter">${p.letter || '•'}</span><span>${esc(customOptionDisplayText(p.text))}</span></div>`;
    }).join('')}</div></div>` : ''}
    <div class="qd-block">
      <div class="qd-label">答案</div>
      <div class="qd-content">${q.answer ? `<b>${esc(ansText)}</b>` : '<span class="muted">无标准答案（不判分）</span>'}</div>
    </div>
    <div class="qd-block">
      <div class="qd-label">解析</div>
      <div class="qd-content">${q.analysis ? esc(q.analysis) : '<span class="muted">无解析</span>'}</div>
    </div>
    <div class="sheet-actions">
      <button class="btn btn-primary" id="qd-edit" style="flex:0 0 auto">${ico('pen', 15)} 编辑</button>
      <button class="btn btn-danger" id="qd-del" style="flex:0 0 auto">${ico('trash', 15)} 删除</button>
      <button class="btn btn-ghost" id="qd-close" style="flex:0 0 auto">关闭</button>
    </div>
  `, true);
  $('#qd-close').onclick = () => sheet.remove();
  $('#qd-edit').onclick = () => { sheet.remove(); customEditQuestion(q, batchName); };
  $('#qd-del').onclick = () => { sheet.remove(); customDeleteQuestion(q); };
}

function customDeleteBatch(b) {
  const sheet = customSheet(`
    <h3><span class="danger-ico">${ico('xCircle', 22)}</span>删除批次「${esc(b.name)}」？</h3>
    <p class="muted">将同时删除该批次的 ${b.count} 道题（做题记录保留）。此操作不可恢复。</p>
    <div class="sheet-actions">
      <button class="btn btn-danger" id="del-ok" style="flex:0 0 auto">${ico('trash', 15)} 确认删除</button>
      <button class="btn btn-ghost" id="del-cancel" style="flex:0 0 auto">取消</button>
    </div>
  `);
  $('#del-cancel').onclick = () => sheet.remove();
  $('#del-ok').onclick = async () => {
    try {
      await api('/api/custom/batch?id=' + b.id, { method: 'DELETE' });
      sheet.remove();
      toast('已删除');
      renderCustomBank(true);
    } catch (e) { toast('删除失败：' + e.message); }
  };
}

function customDeleteQuestion(q) {
  const sheet = customSheet(`
    <h3><span class="danger-ico">${ico('xCircle', 22)}</span>删除这道题？</h3>
    <p class="muted">${esc((q.prompt || '').slice(0, 50))}</p>
    <div class="sheet-actions">
      <button class="btn btn-danger" id="dq-ok" style="flex:0 0 auto">${ico('trash', 15)} 确认删除</button>
      <button class="btn btn-ghost" id="dq-cancel" style="flex:0 0 auto">取消</button>
    </div>
  `);
  $('#dq-cancel').onclick = () => sheet.remove();
  $('#dq-ok').onclick = async () => {
    try {
      await api('/api/custom/question?id=' + q.id, { method: 'DELETE' });
      sheet.remove();
      toast('已删除');
      renderCustomBatch(q.batch_id, true);
    } catch (e) { toast('删除失败：' + e.message); }
  };
}

// ---------- 科目页（粉笔风格：统计条 + 模块列表 + 分类试卷） ----------
async function renderSubject(subject, skipNav) {
  setView('category');
  store.state.subject = subject;
  if (!skipNav) store.navStack.push({ name: 'subject', subject });
  $('#app-title').textContent = subject;
  const view = $('#view');
  view.innerHTML = '<div class="spinner"></div>';
  try {
    const [categories, chapters] = await Promise.all([
      api(`/api/categories?subject=${encodeURIComponent(subject)}`),
      api(`/api/chapters?subject=${encodeURIComponent(subject)}&mock=0`),
    ]);
    view.innerHTML = '';

    // 顶部统计条
    const statBar = el('div', 'stat-row');
    view.appendChild(statBar);
    // 与题库首页同口径（subjects 统计），避免外面/里面数字不一致
    const subjStat = (store.subjects || []).find((x) => x.subjectName === subject);
    const totalQ = (subjStat && subjStat.questions) || chapters.reduce((s, c) => s + c.total, 0);
    const doneQ = chapters.reduce((s, c) => s + c.done, 0);
    const doneWithRate = chapters.filter((c) => c.rate != null);
    const avgRate = doneWithRate.length ? Math.round(doneWithRate.reduce((s, c) => s + c.rate, 0) / doneWithRate.length) : null;
    statBar.innerHTML = `
      <div class="stat-card"><div class="num">${totalQ}</div><div class="label">总题量</div></div>
      <div class="stat-card"><div class="num">${doneQ}</div><div class="label">已做题</div></div>
      <div class="stat-card"><div class="num">${avgRate != null ? avgRate + '%' : '—'}</div><div class="label">平均正确率</div></div>
    `;

    // 专项练习（粉笔 1:1 三级树：大模块 → 子模块 → 知识点）
    // 自定义刷题入口：仅行测/职测（用户 2026-08 要求，专项练习标题行最右侧）
    const isCustomOk = subject === '公务员·行测' || subject === '事业编·职测';
    const chapCard = el('div', 'card', `
      <h3 class="card-title-row">专项练习
        ${isCustomOk ? `<button class="btn btn-primary btn-sm" id="btn-custom-practice">${ico('sliders', 14)} 自定义刷题</button>` : ''}
      </h3>
      <div class="card-sub">${isCustomOk ? customCfgHint() : '与粉笔同步的知识点目录，逐级展开开始刷题'}</div>`);
    const chapList = el('div');
    chapCard.appendChild(chapList);
    view.appendChild(chapCard);
    if (isCustomOk) $('#btn-custom-practice').onclick = () => openCustomPractice(subject);
    if (!chapters.length) {
      chapList.innerHTML = '<div class="empty">该题库暂无模块分类</div>';
    } else {
      for (const [gi, g] of chapters.entries()) {
        const group = el('div', 'mod-group');
        const head = el('div', 'mod-group-head', `
          <span class="mg-ico ${modTint(gi)}">${ico('book', 17)}</span>
          <span class="mg-name">${esc(g.group)}</span>
          <span class="mg-stat">${g.total} 题 · 已做 ${g.done}${g.rate != null ? ` · ${g.rate}%` : ''}</span>
          <span class="mg-arrow">▾</span>
        `);
        const body = el('div', 'mod-group-body');
        body.style.display = 'none';
        // 第一个子项：全部（该大模块全部题）
        const allNames = [];
        for (const sub of g.subs || []) {
          for (const cn of sub.chapters || []) allNames.push(cn);
          for (const lf of sub.leaves || []) for (const cn of lf.chapters || []) allNames.push(cn);
        }
        const allItem = el('div', 'mod-sub', `
          <div class="mod-sub-head" data-all>
            <span class="ms-ico tint-blue">${ico('fileText', 15)}</span>
            <span class="ms-name">全部</span>
            <span class="ms-stat">${g.total} 题</span>
            <span class="mg-arrow">▶</span>
          </div>
        `);
        allItem.querySelector('[data-all]').onclick = () => {
          if (allNames.length) renderPractice(subject, allNames, null, '0');
          else renderPractice(subject, null, null, '0', false, g.group, '全部');
        };
        body.appendChild(allItem);
        // 子模块
        for (const sub of g.subs || []) {
          const subGroup = el('div', 'mod-sub');
          const subHead = el('div', 'mod-sub-head', `
            <span class="ms-ico tint-green">${ico('folder', 15)}</span>
            <span class="ms-name">${esc(sub.name)}</span>
            <span class="ms-stat">${sub.total} 题${sub.rate != null ? ` · ${sub.rate}%` : ''}</span>
            <span class="mg-arrow">${sub.leaves && sub.leaves.length ? '▾' : '▶'}</span>
          `);
          const subBody = el('div', 'mod-sub-body');
          subBody.style.display = 'none';
          // 知识点叶子：点击刷题（叶子无专属章节时出该子模块全部题）
          for (const lf of sub.leaves || []) {
            const leafChapters = (lf.chapters && lf.chapters.length) ? lf.chapters : (sub.chapters || []);
            const item = el('div', 'list-item', `
              <span class="li-icon tint-orange">${ico('target', 18)}</span>
              <div class="li-main">
                <div class="li-title">${esc(lf.name)}</div>
                <div class="li-sub">${lf.total > 0 ? `${lf.total} 题` : `含于「${esc(sub.name)}」`}</div>
              </div>
              <button class="btn btn-primary btn-sm" data-start>开始</button>
            `);
            item.querySelector('[data-start]').onclick = (e) => { e.stopPropagation(); renderPractice(subject, leafChapters, null, '0'); };
            item.onclick = () => renderPractice(subject, leafChapters, null, '0');
            subBody.appendChild(item);
          }
          // 子模块：有叶子则展开知识点；无叶子（ESSAY_TREE 题型）直接按节点刷题
          if (sub.leaves && sub.leaves.length) {
            subHead.onclick = () => {
              const open = subBody.style.display !== 'none';
              subBody.style.display = open ? 'none' : 'block';
              subHead.querySelector('.mg-arrow').textContent = open ? '▾' : '▴';
              subHead.classList.toggle('open', !open);
            };
          } else {
            // 无叶子：行测（有章节）用章节出题；主观题库用 group/sub 节点出题
            subHead.onclick = () => {
              if (sub.chapters && sub.chapters.length) renderPractice(subject, sub.chapters, null, '0');
              else renderPractice(subject, null, null, '0', false, g.group, sub.name);
            };
          }
          subGroup.appendChild(subHead);
          subGroup.appendChild(subBody);
          body.appendChild(subGroup);
        }
        head.onclick = () => {
          const open = body.style.display !== 'none';
          body.style.display = open ? 'none' : 'block';
          head.querySelector('.mg-arrow').textContent = open ? '▾' : '▴';
          head.classList.toggle('open', !open);
        };
        group.appendChild(head);
        group.appendChild(body);
        chapList.appendChild(group);
      }
    }

    // 分类试卷列表（折叠）
    const catCard = el('div', 'card');
    const catHead = el('div');
    catHead.innerHTML = `<h3 style="display:flex;justify-content:space-between;align-items:center">${ico('folderTree', 17)} 按分类刷试卷 <span id="cat-toggle" class="cat-toggle">展开 ▾</span></h3>`;
    catCard.appendChild(catHead);
    const catBody = el('div');
    catBody.id = 'cat-body';
    catBody.style.display = 'none';
    for (const c of categories) {
      const item = el('div', 'list-item', `
        <span class="li-icon tint-blue">${ico('folder', 18)}</span>
        <div class="li-main">
          <div class="li-title">${c.category}</div>
          <div class="li-sub">${c.papers} 套 · ${(c.questions / 10000).toFixed(1)}w 题</div>
        </div>
        <span class="li-arrow">›</span>
      `);
      item.onclick = () => renderCategory(subject, c.category);
      catBody.appendChild(item);
    }
    catCard.appendChild(catBody);
    view.appendChild(catCard);
    $('#cat-toggle').onclick = () => {
      const open = catBody.style.display !== 'none';
      catBody.style.display = open ? 'none' : 'block';
      $('#cat-toggle').textContent = open ? '展开 ▾' : '收起 ▴';
    };
    view.appendChild(catCard);
  } catch (e) {
    view.innerHTML = `<div class="empty">加载失败：${e.message}</div>`;
  }
}

// ---------- 分类 → 试卷列表 ----------
async function renderCategory(subject, category, skipNav) {
  setView('papers');
  store.state.subject = subject;
  store.state.category = category;
  store.state.mode = 'category';
  if (!skipNav) store.navStack.push({ name: 'category', subject, category });
  $('#app-title').textContent = `${subject} · ${category}`;
  [...document.querySelectorAll('#topbar-right > *:not(#btn-theme)')].forEach(n => n.remove());
  const view = $('#view');
  view.innerHTML = '<div class="spinner"></div>';
  try {
    const papers = await api(`/api/papers?subject=${encodeURIComponent(subject)}&category=${encodeURIComponent(category)}&limit=300`);
    view.innerHTML = '';
    if (!papers.length) { view.innerHTML = '<div class="empty">该分类暂无试卷</div>'; return; }
    // 一键整套练习
    const all = el('div', 'card', `<h3>${ico('zap', 17)} 整套练习（${papers.length} 套）</h3>
      <button class="btn btn-primary btn-block" id="btn-practice-all">${ico('dice', 15)} 随机抽 ${practiceCount(subject)} 题</button>`);
    view.appendChild(all);
    $('#btn-practice-all').onclick = () => renderPractice(subject, null, papers[0].id);

    const list = el('div');
    for (const p of papers) {
      const item = el('div', 'list-item', `
        <span class="li-icon tint-green">${ico('fileText', 18)}</span>
        <div class="li-main">
          <div class="li-title">${p.name}</div>
          <div class="li-sub">${p.questionCount} 题${p.difficulty != null ? ' · 难度 ' + p.difficulty : ''}</div>
        </div>
        <span class="li-arrow">›</span>
      `);
      item.onclick = () => renderPaperDetail(subject, p.id);
      list.appendChild(item);
    }
    view.appendChild(list);
  } catch (e) {
    view.innerHTML = `<div class="empty">加载失败：${e.message}</div>`;
  }
}

// ---------- 试卷详情 ----------
async function renderPaperDetail(subject, paperId, skipNav) {
  setView('paper-detail');
  store.state.subject = subject;
  if (!skipNav) store.navStack.push({ name: 'paper-detail', subject, paperId });
  const view = $('#view');
  view.innerHTML = '<div class="spinner"></div>';
  try {
    const p = await api(`/api/papers/${paperId}`);
    $('#app-title').textContent = p.name;
    view.innerHTML = '';
    const card = el('div', 'card', `
      <h3>${p.name}</h3>
      <div class="li-sub">${p.subjectName} · ${p.category} · ${p.questionCount} 题 · 难度 ${p.difficulty ?? '-'}</div>
    `);
    view.appendChild(card);

    if (p.chapters && p.chapters.length) {
      const chapCard = el('div', 'card');
      chapCard.appendChild(el('h3', null, `${ico('book', 17)} 章节结构`));
      for (const [ci, ch] of p.chapters.entries()) {
        chapCard.appendChild(el('div', 'list-item', `
          <span class="li-icon ${modTint(ci)}">${ico('file', 18)}</span>
          <div class="li-main"><div class="li-title">${ch.name}</div><div class="li-sub">${ch.questionCount} 题</div></div>
          <span class="li-arrow">›</span>
        `));
      }
      view.appendChild(chapCard);
    }

    view.appendChild(el('div', 'card', `
      <button class="btn btn-primary btn-block" id="btn-start">${ico('play', 15)} 开始做这套卷（${p.questionCount} 题）</button>
    `));
    $('#btn-start').onclick = () => {
      store.state.questions = p.questions;
      store.state.idx = 0;
      store.state.results = [];
      store.state.mode = 'paper';
      store.state.subject = p.subjectName;
      store.navStack.push({ name: 'practice', subject: p.subjectName, chapter: null, mock: '0' });
      renderQuestion();
    };
  } catch (e) {
    view.innerHTML = `<div class="empty">加载失败：${e.message}</div>`;
  }
}

// ---------- 刷题 ----------
/** 随机练习题量（2026-08 用户要求）：行测/职测固定 15 题；申论/综应（主观题难）固定 2 题 */
function practiceCount(subject) {
  return (subject === '公务员·申论' || subject === '事业编·综应') ? 2 : 15;
}
async function renderPractice(subject, chapter, paperId, mock, skipNav, group, sub, tag) {
  setView('practice');
  if (!skipNav) store.navStack.push({ name: 'practice', subject, chapter: Array.isArray(chapter) ? chapter[0] : (chapter || null), mock: mock ?? '0' });
  // chapter 可为字符串或数组（多章节混刷）；group/sub 为树节点出题（ESSAY_TREE）
  const chName = group ? `${group} · ${sub}` : (Array.isArray(chapter) ? chapter.join('、') : chapter);
  const mockTag = mock === '1' ? ' · 模拟题' : (mock === '0' ? ' · 真题' : '');
  $('#app-title').textContent = chName ? `${subject} · ${chName}${mockTag}` : `${subject} · 随机练习`;
  const view = $('#view');
  view.innerHTML = '<div class="spinner"></div>';
  try {
    let chParam = '';
    if (group) chParam = `&group=${encodeURIComponent(group)}&sub=${encodeURIComponent(sub || '全部')}`;
    else chParam = Array.isArray(chapter) ? `&chapters=${encodeURIComponent(chapter.join(','))}` : (chapter ? `&chapter=${encodeURIComponent(chapter)}` : '');
    // 自定义题量：customConfig.count 设置后，URL 带 custom=1 + n=count 让服务端走「题量由面板控制」分支
    const cCount = store.customConfig.count;
    const useCustom = cCount && cCount !== 15;
    const nParam = useCustom ? cCount : practiceCount(subject);
    const customParam = useCustom ? '&custom=1' : '';
    // 混入我的刷题本（组卷面板里的同一个开关）
    let withCustomParam = '';
    try { if (localStorage.getItem('paper_with_custom') === '1' && group) withCustomParam = '&withCustom=1'; } catch { /* 忽略 */ }
    const url = `/api/practice?subject=${encodeURIComponent(subject)}${chParam}${mock != null ? `&mock=${mock}` : ''}&n=${nParam}&year=${store.customConfig.year}&difficulty=${store.customConfig.difficulty}${customParam}${withCustomParam}${tag ? `&tag=${encodeURIComponent(tag)}` : ''}`;
    const questions = await api(url);
    if (!questions.length) { view.innerHTML = '<div class="empty">暂无题目</div>'; return; }
    enterQuiz(questions, subject, (chapter || group) ? 'chapter' : 'random', Array.isArray(chapter) ? chapter[0] : chapter, mock, null, store.customConfig.mode === 'recite');
  } catch (e) {
    view.innerHTML = `<div class="empty">加载失败：${e.message}</div>`;
  }
}

/** 进入刷题状态（随机/章节/组卷/自定义共用）：写入 store、开计时、渲染首题；backMode=背题模式 */
/* ================= 断点续做（2026-12-16）：答题进度本地存档 ================= */
const QUIZ_SNAP_KEY = 'quiz_snapshot_v1';
let __quizSnapSavedAt = 0;
function quizSnapGet() {
  try {
    const o = JSON.parse(localStorage.getItem(QUIZ_SNAP_KEY) || 'null');
    if (!o || o.v !== 1 || !Array.isArray(o.questions) || !o.questions.length) return null;
    // 旧版计时器泄漏可能把「申论整卷/作答中」写进答题快照 → 视为脏数据清掉
    if (o.view === 'shenlun-exam' || /申论整卷/.test(String(o.title || ''))) { try { localStorage.removeItem(QUIZ_SNAP_KEY); } catch { /* ignore */ } return null; }
    return o;
  } catch { return null; }
}
function quizSnapClear() { try { localStorage.removeItem(QUIZ_SNAP_KEY); } catch { /* ignore */ } }
/** 仅保存「进行中」的客观题练习/模考（≥2 题）：题目、答案、当前题号、用时/剩余、模式、标题 */
function quizSnapSave(force) {
  const s = store.state;
  if (!s || !Array.isArray(s.questions) || s.questions.length < 2 || !s.timing) return;
  const now = Date.now();
  if (!force && now - __quizSnapSavedAt < 3000) return;
  try {
    const snap = {
      v: 1, savedAt: now, questions: s.questions, answers: s.answers || [], results: s.results || [],
      idx: s.idx || 0, mode: s.mode || '', subject: s.subject || '', chapter: s.chapter ?? null,
      mock: s.mock ?? null, backMode: !!s.backMode, _sid: s._sid || '', strict: !!QUIZ_STRICT,
      _srsDone: s._srsDone ? [...s._srsDone] : [],
      timing: { elapsed: s.timing.elapsed || 0, limit: s.timing.limit || null, remaining: s.timing.remaining || 0 },
      title: ($('#app-title') && $('#app-title').textContent) || '',
      view: store.state.view || '',
    };
    const text = JSON.stringify(snap);
    if (text.length > 4.5 * 1024 * 1024) return; // 超 localStorage 容量就不存（不冒险）
    localStorage.setItem(QUIZ_SNAP_KEY, text);
    __quizSnapSavedAt = now;
  } catch { /* 配额满/序列化失败就跳过，不影响答题 */ }
}
function appendResumeCard(view) {
  const snap = quizSnapGet();
  if (!snap) return;
  const done = (snap.answers || []).filter((a) => a && a.selected != null).length;
  const total = snap.questions.length;
  const when = new Date(snap.savedAt || 0).toLocaleString('zh-CN', { hour12: false }).slice(5, 16);
  const card = el('div', 'card resume-card');
  card.innerHTML = `<div style="display:flex;align-items:center;gap:8px"><div style="flex:1"><h3 style="margin:0">${ico('play', 15)} 继续上次练习</h3><div class="li-sub">${esc(snap.title || '未命名练习')} · 已答 ${done}/${total} 题 · 第 ${(snap.idx || 0) + 1} 题 · ${esc(when)}</div></div></div>
    <div class="sl-row" style="margin-top:8px"><button class="btn btn-primary" id="resume-go">继续作答</button><button class="btn btn-ghost" id="resume-del">放弃</button></div>`;
  view.appendChild(card);
  card.querySelector('#resume-go').onclick = () => resumeQuizFromSnap();
  card.querySelector('#resume-del').onclick = () => { quizSnapClear(); card.remove(); toast('已放弃上次进度'); };
}
/** 恢复上次未完成的练习 */
function resumeQuizFromSnap() {
  const snap = quizSnapGet();
  if (!snap) { toast('没有可恢复的进度'); return; }
  const s = store.state;
  s.questions = snap.questions;
  s.idx = Math.min(Math.max(Number(snap.idx) || 0, 0), snap.questions.length - 1);
  s.answers = Array.isArray(snap.answers) ? snap.answers : [];
  s.results = Array.isArray(snap.results) ? snap.results : [];
  s.mode = snap.mode || 'random';
  s.subject = snap.subject || '';
  s.chapter = snap.chapter ?? null;
  s.mock = snap.mock ?? null;
  s.backMode = !!snap.backMode;
  s._sid = snap._sid || (Date.now() + '-r');
  s._srsDone = new Set(snap._srsDone || []);
  s.view = snap.view || 'practice';
  QUIZ_STRICT = !!snap.strict;
  for (const q of s.questions) { if (q && q._t0) delete q._t0; }
  store.navStack = [{ name: 'home' }];
  s.timing = null;
  startTimer((snap.timing && snap.timing.limit) || 0, snap.timing || undefined);
  renderQuestion();
  const tt = $('#app-title'); if (tt) tt.textContent = snap.title || '继续练习';
  const bn = $('#bottom-nav'); if (bn) bn.style.display = 'none';
  const v = $('#view'); if (v) v.classList.add('no-bottom');
  const bb = $('#btn-back'); if (bb) bb.style.visibility = 'visible';
  toast('已恢复上次进度：第 ' + (s.idx + 1) + ' / ' + s.questions.length + ' 题');
}
function enterQuiz(questions, subject, mode, chapter, mock, limitSec, backMode) {
  closeImageOverlays(); // 新开一套题，清理可能残留的全屏层
  store.state.questions = questions;
  store.state.idx = 0;
  store.state.results = [];
  store.state.answers = [];
  store.state._srsDone = new Set(); // 本套题已做过 SRS 排期的题，交卷时避免重复推进
  store.state.mode = mode || 'random';
  store.state.subject = subject;
  store.state.chapter = chapter ?? null;
  store.state.mock = mock ?? null;
  store.state.backMode = !!backMode;
  store.state._sid = Date.now() + '-' + Math.random().toString(36).slice(2, 7);
  stopTimer();
  startTimer(limitSec); // 组卷（mode='quiz'）传 durationMinutes×60 → 倒计时；其余正计时
  renderQuestion();
  try { __quizSnapSavedAt = 0; quizSnapSave(true); } catch { /* ignore */ }
}

// ============ 智能组卷（行测 + 职测）============
// 官方模块序与主题色（与后端模板一致）；考情：行测市地/执法 130 题 120 分钟；职测 A/B/C/山东 90 分钟 150 分
const XINGCE_MODULES = [
  { name: '政治理论', tint: 'tint-red' },
  { name: '常识判断', tint: 'tint-amber' },
  { name: '言语理解与表达', tint: 'tint-blue' },
  { name: '数量关系', tint: 'tint-orange' },
  { name: '判断推理', tint: 'tint-violet' },
  { name: '资料分析', tint: 'tint-green' },
];
const XINGCE_TOTAL = 130;      // 官方卷型题量（市地/执法基准）
const XINGCE_MINUTES = 120;    // 官方考试时长（分钟）
// 职测模块（含 B/C 类特有模块）与卷型类别
const ZHI_CE_MODULES = [
  { name: '常识判断', tint: 'tint-amber' },
  { name: '言语理解与表达', tint: 'tint-blue' },
  { name: '数量分析', tint: 'tint-orange' },
  { name: '数量关系', tint: 'tint-orange' },
  { name: '判断推理', tint: 'tint-violet' },
  { name: '综合分析', tint: 'tint-red' },
  { name: '资料分析', tint: 'tint-green' },
];
const ZHI_CE_CATEGORIES = [
  { name: '联考A类', total: 100 },
  { name: '联考B类', total: 100 },
  { name: '联考C类', total: 100 },
  { name: '山东', total: 90 },
];
const ZHI_CE_MINUTES = 90;     // 职测官方考试时长（分钟）
const XINGCE_DIFFS = [
  { key: 'easy', label: '简单', tip: '难度 1-3' },
  { key: 'balanced', label: '适中', tip: '难度 3-6' },
  { key: 'hard', label: '偏难', tip: '难度 5-9' },
  { key: 'random', label: '随机', tip: '不限难度' },
];

/** 打开智能组卷配置 sheet：官方卷型固定（题量/时长/全模块/全单选按科目），科目、职测类别、难度、智能加权可调 */
function openPaperConfig() {
  const overlay = el('div', 'sheet-overlay');
  overlay.innerHTML = `
    <div class="sheet">
      <div class="sheet-head"><b>${ico('target', 16)} 智能组卷</b><button class="sheet-close">✕</button></div>
      <div class="cfg-group">科目</div>
      <div class="cfg-row">
        <div class="chip-row" id="cfg-subject">
          <span class="chip on" data-sub="公务员·行测">公务员·行测</span>
          <span class="chip" data-sub="事业编·职测">事业编·职测</span>
        </div>
      </div>
      <div class="cfg-row" id="cfg-cat-row" style="display:none">
        <div class="cfg-group" style="margin-bottom:8px">卷型类别 <span class="cfg-note">各卷型模块构成不同，按官方大纲出题</span></div>
        <div class="chip-row" id="cfg-category">
          ${ZHI_CE_CATEGORIES.map((c) => `<span class="chip ${c.name === '联考A类' ? 'on' : ''}" data-cat="${c.name}">${c.name} · ${c.total} 题</span>`).join('')}
        </div>
      </div>
      <div class="cfg-banner" id="cfg-banner">${ico('chart', 14)} 公务员·行测 · 官方卷型：${XINGCE_TOTAL} 题 / ${XINGCE_MINUTES} 分钟 · 全单选</div>
      <div class="cfg-group">难度</div>
      <div class="cfg-row">
        <div class="chip-row" id="cfg-diff">
          ${XINGCE_DIFFS.map((d) => `<span class="chip ${d.key === 'balanced' ? 'on' : ''}" data-diff="${d.key}" title="${d.tip}">${d.label}</span>`).join('')}
        </div>
      </div>
      <div class="cfg-row cfg-switch-row">
        <label class="switch"><input type="checkbox" id="cfg-weak" checked><span class="switch-slider"></span></label>
        <div>
          <div class="cfg-row-title">智能加权</div>
          <div class="cfg-row-sub">优先未做过的题，向错题率高的模块倾斜（检测自你的学习记录）</div>
        </div>
      </div>
      <div class="cfg-row cfg-switch-row">
        <label class="switch"><input type="checkbox" id="cfg-custom"><span class="switch-slider"></span></label>
        <div>
          <div class="cfg-row-title">混入我的刷题本</div>
          <div class="cfg-row-sub">把自定义题库里已识别文字、带分类的题混进对应模块（总题量不变）</div>
        </div>
      </div>
      <button class="btn btn-primary btn-block" id="btn-gen-paper" style="margin-top:16px">${ico('zap', 15)} 智能生成</button>
    </div>
  `;
  document.body.appendChild(overlay);
  try { const cb = overlay.querySelector('#cfg-custom'); if (cb) cb.checked = localStorage.getItem('paper_with_custom') === '1'; } catch { /* 忽略 */ }
  overlay.querySelector('.sheet-close').onclick = () => overlay.remove();
  overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });
  const banner = $('#cfg-banner');
  const catRow = $('#cfg-cat-row');
  // 科目：行测 / 职测 可切换；职测显示卷型类别区，banner 联动
  const updateBanner = (subject, catName) => {
    if (subject === '事业编·职测') {
      const cat = ZHI_CE_CATEGORIES.find((c) => c.name === catName) || ZHI_CE_CATEGORIES[0];
      banner.innerHTML = `${ico('chart', 14)} 事业编·职测 · ${cat.name}：${cat.total} 题 / ${ZHI_CE_MINUTES} 分钟 · 全单选`;
    } else {
      banner.innerHTML = `${ico('chart', 14)} 公务员·行测 · 官方卷型：${XINGCE_TOTAL} 题 / ${XINGCE_MINUTES} 分钟 · 全单选`;
    }
  };
  overlay.querySelectorAll('#cfg-subject .chip').forEach((chip) => {
    chip.onclick = () => {
      overlay.querySelectorAll('#cfg-subject .chip').forEach((c) => c.classList.toggle('on', c === chip));
      const isZc = chip.dataset.sub === '事业编·职测';
      catRow.style.display = isZc ? 'block' : 'none';
      updateBanner(chip.dataset.sub, overlay.querySelector('#cfg-category .chip.on')?.dataset.cat || '联考A类');
    };
  });
  // 职测类别：单选
  overlay.querySelectorAll('#cfg-category .chip').forEach((chip) => {
    chip.onclick = () => {
      overlay.querySelectorAll('#cfg-category .chip').forEach((c) => c.classList.toggle('on', c === chip));
      updateBanner('事业编·职测', chip.dataset.cat);
    };
  });
  // 难度：单选
  overlay.querySelectorAll('#cfg-diff .chip').forEach((chip) => {
    chip.onclick = () => {
      const row = chip.parentElement;
      row.querySelectorAll('.chip').forEach((c) => c.classList.toggle('on', c === chip));
    };
  });
  // 生成
  $('#btn-gen-paper').onclick = () => generatePaper(overlay);
}

// ============ 自定义刷题（仅行测/职测，专项练习标题行入口）============
/** 打开自定义刷题筛选 sheet：出题模式（做题/背题）+ 年份（不限/近3/近5/近10）+ 难度 + 题量；保存后专项练习模块刷题按此出题 */
function openCustomPractice(subject) {
  const overlay = el('div', 'sheet-overlay');
  overlay.innerHTML = `
    <div class="sheet">
      <div class="sheet-head"><b>${ico('sliders', 16)} 自定义刷题</b><button class="sheet-close">✕</button></div>
      <div class="cfg-group">做题模式 <span class="cfg-note">（分刷题/背题：刷题=作答自动下一题；背题=点选即看答案不跳题）</span></div>
      <div class="cfg-row">
        <div class="chip-row" id="cp-mode">
          <span class="chip" data-mode="practice">刷题模式</span>
          <span class="chip" data-mode="recite">背题模式</span>
        </div>
      </div>
      <div class="cfg-group">题量 <span class="cfg-note">（本次刷题题数，5-50）</span></div>
      <div class="cfg-row">
        <input type="number" id="cp-count" class="field-input" min="5" max="50" step="5" value="15" style="width:120px">
      </div>
      <div class="cfg-group">出题年份</div>
      <div class="cfg-row">
        <div class="chip-row" id="cp-year">
          <span class="chip" data-year="all">不限</span>
          <span class="chip" data-year="3">近3年</span>
          <span class="chip" data-year="5">近5年</span>
          <span class="chip" data-year="10">近10年</span>
        </div>
      </div>
      <div class="cfg-group">出题难度</div>
      <div class="cfg-row">
        <div class="chip-row" id="cp-diff">
          ${XINGCE_DIFFS.map((d) => `<span class="chip" data-diff="${d.key}" title="${d.tip}">${d.label}</span>`).join('')}
        </div>
      </div>
      <div class="cfg-tip">${ico('info', 13)} 保存后，专项练习下方各模块刷题将按以上筛选出题；页面上点模块应用</div>
      <button class="btn btn-primary btn-block" id="btn-cp-save" style="margin-top:16px">${ico('check', 15)} 确定</button>
    </div>
  `;
  document.body.appendChild(overlay);
  try { const cb = overlay.querySelector('#cfg-custom'); if (cb) cb.checked = localStorage.getItem('paper_with_custom') === '1'; } catch { /* 忽略 */ }
  overlay.querySelector('.sheet-close').onclick = () => overlay.remove();
  overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });
  // chips 单选（回显当前已保存的筛选）
  const bindChips = (id, key) => overlay.querySelectorAll(`#${id} .chip`).forEach((chip) => {
    chip.classList.toggle('on', chip.dataset[key] === store.customConfig[key]);
    chip.onclick = () => overlay.querySelectorAll(`#${id} .chip`).forEach((c) => c.classList.toggle('on', c === chip));
  });
  bindChips('cp-mode', 'mode'); bindChips('cp-year', 'year'); bindChips('cp-diff', 'diff');
  $('#cp-count').value = String(store.customConfig.count || 15);
  // 确定：保存筛选 → 关闭 → 回到专项练习页（刷新筛选提示）
  $('#btn-cp-save').onclick = () => {
    const rawCount = Math.round(Number($('#cp-count').value) || 15);
    store.customConfig = {
      mode: overlay.querySelector('#cp-mode .chip.on')?.dataset.mode || 'practice',
      year: overlay.querySelector('#cp-year .chip.on')?.dataset.year || '10',
      difficulty: overlay.querySelector('#cp-diff .chip.on')?.dataset.diff || 'random',
      count: Math.max(5, Math.min(50, rawCount)),
    };
    localStorage.setItem('custom_practice_cfg', JSON.stringify(store.customConfig));
    overlay.remove();
    toast('已应用：' + fmtCustomCfg(store.customConfig));
    if (store.state.view === 'category' && store.state.subject === subject) renderSubject(subject, true);
  };
}

/** 把筛选配置格式化成中文提示 */
function fmtCustomCfg(c) {
  const y = { all: '不限年份', 3: '近3年', 5: '近5年', 10: '近10年' }[c.year] || c.year;
  const d = (XINGCE_DIFFS.find((x) => x.key === c.difficulty) || {}).label || '随机难度';
  const m = c.mode === 'recite' ? '背题模式' : '刷题模式';
  const n = (c.count && c.count !== 15) ? ` · ${c.count} 题` : '';
  return `${y} · ${d} · ${m}${n}`;
}

/** 专项练习卡片副标题：显示当前自定义刷题筛选状态（默认配置时给引导文案） */
function customCfgHint() {
  const c = store.customConfig;
  const isDefault = c.mode === 'practice' && c.year === '10' && c.difficulty === 'random' && (!c.count || c.count === 15);
  return isDefault
    ? '可自定义刷题筛选（年份/难度/题量/背题模式），点下方模块刷题生效'
    : `当前筛选：${fmtCustomCfg(c)}（点「自定义刷题」修改）`;
}


/** 调后端组卷接口；成功 → 预览页；失败/降级 → toast 提示 */
async function generatePaper(overlay) {
  const btn = $('#btn-gen-paper');
  if (btn.disabled) return;
  const subject = overlay.querySelector('#cfg-subject .chip.on')?.dataset.sub || '公务员·行测';
  const difficulty = overlay.querySelector('#cfg-diff .chip.on')?.dataset.diff || 'balanced';
  const weak = overlay.querySelector('#cfg-weak').checked;
  btn.disabled = true;
  btn.innerHTML = '<span class="btn-spinner"></span> 正在从 4 个题库组卷…';
  try {
    // 官方卷型固定：行测 130 题全模块；职测按所选卷型类别（后端 ZHI_CE_TEMPLATES）
    const payload = { subject, difficulty };
    if (subject === '公务员·行测') payload.count = XINGCE_TOTAL;
    else payload.category = overlay.querySelector('#cfg-category .chip.on')?.dataset.cat || '联考A类';
    if (weak) {
      // 智能检测弱项模块：正确率最低（且做过 ≥5 题）的模块（按科目匹配模板模块名）
      try {
        const stats = await api('/api/records/stats');
        // byChapter 为数组 [{ chapter, c, ok }]（本地与 server 端同构）；c = 做题数，ok = 正确数
        const byChapter = Array.isArray(stats.byChapter) ? stats.byChapter : [];
        const modList = subject === '事业编·职测' ? ZHI_CE_MODULES : XINGCE_MODULES;
        let best = null;
        for (const v of byChapter) {
          const rate = v.c ? v.ok / v.c : 0;
          if (v.c >= 5 && modList.some((m) => m.name === v.chapter)) {
            if (!best || rate < (best.rate ?? 1)) best = { name: v.chapter, rate };
          }
        }
        if (best) payload.weak = [best.name];
      } catch { /* 统计不可用时跳过弱项加权 */ }
    }
    const cbCustom = document.querySelector('#cfg-custom');
    try { localStorage.setItem('paper_with_custom', cbCustom && cbCustom.checked ? '1' : '0'); } catch { /* 忽略 */ }
    if (cbCustom && cbCustom.checked) payload.withCustom = true;
    const res = await api('/api/paper/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) { toast(res.error || '组卷失败'); return; }
    if (res.notice) toast(res.notice);
    overlay.remove();
    // 组卷成功直接开始做题（跳过预览页），带考试倒计时；renderPaperPreview 保留作试卷详情查看
    enterQuiz(res.questions, res.subject, 'quiz', null, null, res.durationMinutes * 60); // 分钟→秒（startTimer 以秒递减）
  } catch (e) {
    toast(`组卷失败：${e.message}`);
  } finally {
    btn.disabled = false;
    btn.innerHTML = `${ico('zap', 15)} 智能生成`;
  }
}

/** 题干去标签 → 纯文本（预览列表用） */
function stripHtml(h) {
  return String(h || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

/** 预览页：模块分布条 + 按模块分组的题目列表 + 重新生成/开始做题 */
function renderPaperPreview(res) {
  store.paperPreview = res;
  setView('paper-preview');
  store.navStack.push({ name: 'paper-preview' });
  $('#app-title').textContent = res.title;
  const view = $('#view');
  const byModule = {};
  for (const q of res.questions) (byModule[q.module || '未分类'] ||= []).push(q);
  // 模块 tint 映射：行测 + 职测模块表合并（重复名取先定义者，避免重名模块渲染两次）
  const MODULE_TINTS = [...new Map([...XINGCE_MODULES, ...ZHI_CE_MODULES].map((m) => [m.name, m])).values()];
  const mods = MODULE_TINTS.filter((m) => byModule[m.name]).map((m) => ({ ...m, qs: byModule[m.name] }));
  // 题源覆盖 = 实际出题的非零源数（职测仅主源卷型出题时显示 1）
  const srcCount = Object.values(res.sourceCounts || {}).filter((n) => n > 0).length;
  view.innerHTML = `
    <div class="stat-row">
      <div class="stat-card"><div class="num">${res.total}</div><div class="label">题量</div></div>
      <div class="stat-card"><div class="num">${res.durationMinutes}′</div><div class="label">预估时长</div></div>
      <div class="stat-card"><div class="num">${srcCount}</div><div class="label">题源覆盖</div></div>
    </div>
    <div class="card">
      <h3>${ico('chart', 16)} 模块分布</h3>
      <div class="pp-mod-list">
        ${mods.map((m) => `
          <div class="pp-mod-row">
            <span class="pp-mod-dot ${m.tint}"></span>
            <span class="pp-mod-name">${m.name}</span>
            <span class="pp-mod-bar"><span class="fill ${m.tint}" style="width:${Math.round((m.qs.length / res.total) * 100)}%"></span></span>
            <span class="pp-mod-num">${m.qs.length} 题</span>
          </div>`).join('')}
      </div>
      <div class="li-tip" style="margin-top:10px">${ico('info', 13)} 按官方模块序连排，资料分析为整组材料；${res.difficulty?.min ?? 3}~${res.difficulty?.max ?? 6} 难度区间</div>
    </div>
    <div class="card">
      <h3>${ico('fileText', 16)} 试卷预览 <span class="cfg-note">点击题目查看完整题干</span></h3>
      <div class="pp-q-list">
        ${res.questions.map((q, i) => `
          <div class="pp-q-item" data-i="${i}">
            <span class="pp-q-num">${i + 1}</span>
            <span class="pp-q-text">${esc(stripHtml(q.contentHtml || q.content || ''))}</span>
            <span class="pp-q-tags">
              ${q.groupTotal > 1 ? `<span class="tag tag-chapter">材料 ${q.groupIndex + 1}/${q.groupTotal}</span>` : ''}
              <span class="tag tag-chapter">${esc(q.module || q.chapter || '')}</span>
              ${q.difficulty != null ? `<span class="tag tag-difficulty">难度 ${q.difficulty}</span>` : ''}
            </span>
          </div>`).join('')}
      </div>
    </div>
    <div class="action-row">
      <button class="btn btn-ghost" id="btn-regen" style="flex:1">${ico('dice', 15)} 重新生成</button>
      <button class="btn btn-primary" id="btn-start" style="flex:2">${ico('play', 15)} 开始做题（${res.total} 题）</button>
    </div>
  `;
  view.querySelectorAll('.pp-q-item').forEach((row) => {
    row.onclick = () => paperQSheet(res.questions[Number(row.dataset.i)]);
  });
  $('#btn-regen').onclick = () => { store.navStack.pop(); openPaperConfig(); };
  $('#btn-start').onclick = () => enterQuiz(res.questions, res.subject, 'quiz');
}

/** 预览题详情 sheet：完整题干 + 选项 + 参考答案 */
function paperQSheet(q) {
  const overlay = el('div', 'sheet-overlay');
  const ans = String(q.answer || '').trim();
  const isMulti = ans.startsWith('[') || (/^[\d,\s]+$/.test(ans) && ans.includes(','));
  const opts = (q.options && q.options.length) ? q.options : [];
  const sel = new Set(ans.split(',').map((s) => s.trim()).filter(Boolean).map((s) => parseInt(s, 10)));
  const optHtml = opts.map((o, oi) => {
    const ohtml = sanitizeHtml(o);
    const hasHtml = /<[a-z][^>]*>/i.test(ohtml);
    return `<div class="opt-row ${sel.has(oi + 1) ? 'on' : ''}"><span class="opt-key">${LETTERS[oi] || oi + 1}</span><span class="opt-body">${hasHtml ? fixImgLoading(ohtml) : esc(o.replace(/<[^>]+>/g, '').trim())}</span></div>`;
  }).join('');
  overlay.innerHTML = `
    <div class="sheet">
      <div class="sheet-head"><b>题目预览</b><button class="sheet-close">✕</button></div>
      <div style="font-size:13px;line-height:1.9;max-height:70vh;overflow:auto">
        <div class="q-content">${sanitizeHtml(q.contentHtml) || esc(q.content || '')}</div>
        ${q.material ? `<div class="material-box"><div class="mat-body" style="display:block">${fixImgLoading(sanitizeHtml(q.material))}</div></div>` : ''}
        ${opts.length ? `<div style="margin-top:12px">${optHtml}</div>` : ''}
        <div class="ab-title" style="margin-top:14px">${ico('checkCircle', 14)} 参考答案</div>
        <div style="font-size:13.5px;line-height:1.8">${isMulti ? '多选' : '单选'}：${sel.size ? [...sel].map((s) => LETTERS[s - 1]).join('、') : esc(ans)}${q.answerDetail ? `<div style="margin-top:8px;color:var(--text-2)">${sanitizeHtml(q.answerDetail)}</div>` : ''}</div>
        <div id="sl-answer-extra"></div>
      </div>
    </div>
  `;
  overlay.querySelector('.sheet-close').onclick = () => overlay.remove();
  overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });
  markWideImages(overlay);
  document.body.appendChild(overlay);
  // 申论题：拉取离线生成的参考答案要点（有则展示）
  if (!opts.length && q.questionId) {
    api(`/api/shenlun/answer?questionId=${q.questionId}`).then((r) => {
      const slot = overlay.querySelector('#sl-answer-extra');
      if (!slot) return;
      if (!r || !r.found) {
        // 没生成过：给一个按需生成按钮（点一次才花钱，约 ¥0.008）
        slot.innerHTML = `<div style="margin-top:12px"><button class="btn btn-ghost btn-block" id="sl-gen-answer">✨ 生成参考答案要点（约 ¥0.008，生成后永久缓存）</button></div>`;
        const gb = slot.querySelector('#sl-gen-answer');
        if (gb) gb.onclick = async () => {
          gb.disabled = true;
          gb.textContent = '生成中…（约 3-8 秒）';
          try {
            const rr = await api('/api/shenlun/answer', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ questionId: q.questionId }) });
            if (!rr || !rr.found) { gb.disabled = false; gb.textContent = (rr && rr.notice) || '生成失败，重试'; return; }
            const pts = (rr.scorePoints || []).map((x, i) => `<div style="margin:2px 0">${i + 1}. ${esc(x)}</div>`).join('');
            slot.innerHTML = `
              <div class="ab-title" style="margin-top:12px">${ico('sparkles', 14)} 参考答案要点（按材料逻辑组织）</div>
              ${rr.logic ? `<div style="background:var(--bg-soft);border-radius:8px;padding:8px 10px;margin:6px 0;font-size:12.5px;line-height:1.8"><b>材料逻辑</b><br>${esc(rr.logic).replace(/\n/g, '<br>')}</div>` : ''}
              <div style="font-size:13px;line-height:1.85">${pts}</div>
              ${rr.structure ? `<div class="muted" style="margin-top:6px">结构：${esc(rr.structure)}</div>` : ''}
              ${(rr.keywords || []).length ? `<div class="muted" style="margin-top:4px">关键词：${rr.keywords.map((k) => esc(k)).join(' / ')}</div>` : ''}
              ${(rr.pitfalls || []).length ? `<div class="muted" style="margin-top:4px">常见失分：${rr.pitfalls.map((k) => esc(k)).join('；')}</div>` : ''}`;
          } catch (e) {
            gb.disabled = false;
            gb.textContent = '生成失败：' + e.message;
          }
        };
        return;
      }
      const pts = (r.scorePoints || []).map((x, i) => `<div style="margin:2px 0">${i + 1}. ${esc(x)}</div>`).join('');
      slot.innerHTML = `
        <div class="ab-title" style="margin-top:12px">${ico('sparkles', 14)} 参考答案要点（按材料逻辑组织）</div>
        ${r.logic ? `<div style="background:var(--bg-soft);border-radius:8px;padding:8px 10px;margin:6px 0;font-size:12.5px;line-height:1.8"><b>材料逻辑</b><br>${esc(r.logic).replace(/\n/g, '<br>')}</div>` : ''}
        <div style="font-size:13px;line-height:1.85">${pts}</div>
        ${r.structure ? `<div class="muted" style="margin-top:6px">结构：${esc(r.structure)}</div>` : ''}
        ${(r.keywords || []).length ? `<div class="muted" style="margin-top:4px">关键词：${r.keywords.map((k) => esc(k)).join(' / ')}</div>` : ''}
        ${(r.pitfalls || []).length ? `<div class="muted" style="margin-top:4px">常见失分：${r.pitfalls.map((k) => esc(k)).join('；')}</div>` : ''}`;
    }).catch(() => { /* 无要点时静默 */ });
  }
  try { const cb = overlay.querySelector('#cfg-custom'); if (cb) cb.checked = localStorage.getItem('paper_with_custom') === '1'; } catch { /* 忽略 */ }
}

const TYPE_NAME = { 1: '单选', 2: '多选', 3: '判断', 5: '判断', 21: '申论', 24: '综合', 25: '综合', 26: '综合' };

// ---------- HTML 净化：仅放行常用标签，防注入 ----------
function sanitizeHtml(h) {
  if (!h) return '';
  let s = String(h)
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<iframe[\s\S]*?<\/iframe>/gi, '')
    .replace(/\son\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  // 实体解码后局部删除危险协议（防 java&#x73;cript: 绕过；不整段清空，避免误伤正常题干）
  const decoded = s.replace(/&#x([0-9a-f]+);/gi, (m, hx) => String.fromCharCode(parseInt(hx, 16)))
                   .replace(/&#(\d+);/g, (m, d) => String.fromCharCode(parseInt(d, 10)));
  return decoded.replace(/javascript:|vbscript:|data:text\/html/gi, '');
}
// 渲染题目内容：优先 contentHtml（含图片/公式），否则纯文本
function renderContent(el, q) {
  const html = sanitizeHtml(q.contentHtml);
  if (html && /<[a-z][^>]*>/i.test(html)) {
    el.innerHTML = fixImgLoading(html);
  } else {
    el.textContent = q.content || '';
  }
  markWideImages(el); // 宽表格图加可放大角标（markWideImages 幂等）
}
// 图片防盗链修复：粉笔图片带 Referer 会 403/裂图 → 加 no-referrer + 补全 https 协议
function fixImgLoading(html) {
  return String(html || '')
    .replace(/<img\s/gi, '<img referrerpolicy="no-referrer" ')
    .replace(/src=["']\/\//gi, 'src="https://');
}

// ========== 图片放大查看器（材料/题干宽表格图、公式图点开可捏合缩放） ==========
// 解决资料分析"材料太大看不清"：宽表格图不再靠横向滚动，点开全屏后双指缩放/拖动读数字。
let _ivOverlay = null;       // 全屏图片查看器节点（挂 document.body）
let _ivFullOverlay = null;   // 全屏材料页节点（其内图片点开后再叠加查看器）
const IV_MAX = 8;            // 最大缩放（相对原像素），最小回到"整图可见"的适配倍率

function closeImageViewer() { if (_ivOverlay) { _ivOverlay.remove(); _ivOverlay = null; } }
function closeMaterialFull() { if (_ivFullOverlay) { _ivFullOverlay.remove(); _ivFullOverlay = null; } }
function closeImageOverlays() { closeImageViewer(); closeMaterialFull(); }
// 切题/离开做题页时清理可能残留的全屏层（与 cropSession 清理同理）
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeImageOverlays(); });

// 给容器里的宽表格图（≥350px 或粉笔 tarzan 整表图）外套一层角标，提示"可点开放大"；不改数据源 HTML
function markWideImages(root) {
  if (!root || !root.querySelectorAll) return;
  root.querySelectorAll('img').forEach((img) => {
    if (img.closest('.mat-img-wrap')) return;
    const w = parseInt(img.getAttribute('width') || '', 10);
    const src = img.getAttribute('src') || '';
    const wide = (Number.isFinite(w) && w >= 350) || /\/tarzan\/images\//i.test(src) || (img.naturalWidth || 0) >= 350;
    if (!wide) return;
    const wrap = el('span', 'mat-img-wrap');
    wrap.appendChild(img.cloneNode(true));
    img.replaceWith(wrap);
  });
}

/** 全屏图片查看器：黑底原尺寸渲染 + 单指拖拽 + 双指捏合 + 双击放大/还原 + 滚轮缩放 + 工具栏 */
function openImageViewer(src, alt) {
  closeImageViewer();
  const title = String(alt || '题目图片');
  const overlay = el('div', 'iv-overlay');
  overlay.setAttribute('role', 'dialog');
  overlay.innerHTML = `
    <div class="iv-stage"></div>
    <div class="iv-tip">${ico('move', 14)} 单指拖动 · 双指缩放 · 双击放大/还原</div>
    <div class="iv-toolbar">
      <button type="button" class="iv-btn" data-a="out" title="缩小">${ico('minus', 18, 2.6)}</button>
      <span class="iv-pct" data-iv="pct">100%</span>
      <button type="button" class="iv-btn" data-a="in" title="放大">${ico('plus', 18, 2.6)}</button>
      <button type="button" class="iv-btn" data-a="fit" title="还原适配">${ico('refresh', 16, 2.4)}</button>
      <button type="button" class="iv-btn iv-close" data-a="close" title="关闭">✕</button>
    </div>`;
  document.body.appendChild(overlay);
  try { const cb = overlay.querySelector('#cfg-custom'); if (cb) cb.checked = localStorage.getItem('paper_with_custom') === '1'; } catch { /* 忽略 */ }
  _ivOverlay = overlay;

  const stage = overlay.querySelector('.iv-stage');
  const pctEl = overlay.querySelector('[data-iv="pct"]');
  const img = el('img', 'iv-img');
  img.referrerPolicy = 'no-referrer';
  img.alt = title;
  stage.appendChild(img);

  const v = { s: 1, tx: 0, ty: 0, fit: 1 };
  const viewSize = () => ({ w: stage.clientWidth || window.innerWidth, h: stage.clientHeight || window.innerHeight });
  const apply = () => {
    img.style.transform = `translate(calc(-50% + ${v.tx}px), calc(-50% + ${v.ty}px)) scale(${v.s})`;
    if (pctEl) pctEl.textContent = `${Math.round(v.s * 100)}%`;
  };
  const fitScale = () => {
    const { w, h } = viewSize();
    const nw = img.naturalWidth || w, nh = img.naturalHeight || h;
    return Math.max(0.05, Math.min(1, w / nw, h / nh));
  };
  const clampS = (s) => {
    const min = Math.max(0.05, Math.min(v.fit, 1));
    return Math.min(IV_MAX, Math.max(min, s));
  };
  const clampTranslate = () => {
    const { w, h } = viewSize();
    const nw = (img.naturalWidth || w) * v.s, nh = (img.naturalHeight || h) * v.s;
    const mx = Math.max(0, (nw - w) / 2) + 40, my = Math.max(0, (nh - h) / 2) + 40;
    v.tx = Math.min(mx, Math.max(-mx, v.tx));
    v.ty = Math.min(my, Math.max(-my, v.ty));
  };
  // 以屏幕锚点 (ax,ay) 缩放（null=画面中心），保持锚点下的内容不位移
  const zoomTo = (targetS, ax, ay) => {
    const { w, h } = viewSize();
    const cx = w / 2 + v.tx, cy = h / 2 + v.ty;
    const Px = ax == null ? w / 2 : ax, Py = ay == null ? h / 2 : ay;
    const k = targetS / v.s;
    v.tx = Px - (Px - cx) * k - w / 2;
    v.ty = Py - (Py - cy) * k - h / 2;
    v.s = targetS;
    clampTranslate();
    apply();
  };

  img.onload = () => { v.fit = fitScale(); v.s = v.fit; v.tx = 0; v.ty = 0; apply(); };
  img.onerror = () => { v.fit = 1; v.s = 1; v.tx = 0; v.ty = 0; apply(); };
  img.src = src;
  if (img.complete && img.naturalWidth) { v.fit = fitScale(); v.s = v.fit; v.tx = 0; v.ty = 0; apply(); }
  else { window.setTimeout(() => { if (img.naturalWidth) { v.fit = fitScale(); if (v.s === 1) { v.s = v.fit; apply(); } } }, 60); }

  // ---- 手势(pointer events)：拖拽 + 捏合 + 双击 ----
  stage.style.touchAction = 'none';
  const pointers = new Map();
  const pinch = { d0: 1, s0: v.fit };
  let lastTap = 0;

  stage.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      pinch.d0 = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      pinch.s0 = v.s;
    } else if (pointers.size === 1) {
      const now = Date.now();
      if (now - lastTap < 320) {
        lastTap = 0; // 双击：读放大倍率 ↔ 整图适配
        const toFit = v.s > v.fit * 1.35;
        zoomTo(toFit ? v.fit : clampS(v.fit * 3), e.clientX, e.clientY);
      } else {
        lastTap = now;
      }
    }
  });
  stage.addEventListener('pointermove', (e) => {
    if (!pointers.has(e.pointerId)) return;
    e.preventDefault();
    const prev = pointers.get(e.pointerId);
    const dx = e.clientX - prev.x, dy = e.clientY - prev.y;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      zoomTo(clampS(pinch.s0 * (d / pinch.d0)), (a.x + b.x) / 2, (a.y + b.y) / 2);
    } else if (pointers.size === 1) {
      v.tx += dx; v.ty += dy;
      clampTranslate();
      apply();
    }
  });
  const rmPointer = (e) => pointers.delete(e.pointerId);
  stage.addEventListener('pointerup', rmPointer);
  stage.addEventListener('pointercancel', rmPointer);
  stage.addEventListener('pointerleave', rmPointer);

  stage.addEventListener('wheel', (e) => {
    e.preventDefault();
    const k = Math.exp(-e.deltaY * 0.0022);
    zoomTo(clampS(v.s * k), e.clientX, e.clientY);
  }, { passive: false });

  overlay.addEventListener('click', (e) => {
    if (e.target.closest('.iv-toolbar')) {
      const btn = e.target.closest('.iv-btn');
      if (btn) {
        if (btn.dataset.a === 'out') zoomTo(clampS(v.s / 1.4));
        else if (btn.dataset.a === 'in') zoomTo(clampS(v.s * 1.4));
        else if (btn.dataset.a === 'fit') zoomTo(v.fit);
        else if (btn.dataset.a === 'close') closeImageViewer();
      }
      e.stopPropagation();
      return;
    }
    if (e.target === overlay && !pointers.size) closeImageViewer();
  });

  return overlay;
}

/** 全屏查看材料全文（材料太大一屏放不下/做题时参考用）：sheet 大页面 + 内图可点开放大 */
function openMaterialFull(html, title) {
  closeMaterialFull();
  const overlay = el('div', 'sheet-overlay iv-material');
  overlay.innerHTML = `
    <div class="sheet sheet-wide iv-material-sheet">
      <div class="sheet-head"><b>${ico('fileText', 16)} ${esc(title || '材料全文')}</b><button class="sheet-close">✕</button></div>
      <div class="iv-html">${fixImgLoading(sanitizeHtml(html))}</div>
      <div class="iv-material-foot">${ico('move', 13)} 点击材料中的图片可放大查看</div>
    </div>`;
  document.body.appendChild(overlay);
  try { const cb = overlay.querySelector('#cfg-custom'); if (cb) cb.checked = localStorage.getItem('paper_with_custom') === '1'; } catch { /* 忽略 */ }
  _ivFullOverlay = overlay;
  markWideImages(overlay.querySelector('.iv-html'));
  overlay.querySelector('.sheet-close').onclick = () => closeMaterialFull();
  overlay.addEventListener('click', (e) => { if (e.target === overlay) closeMaterialFull(); });
}

// 全局委托：点击材料/题干/选项/预览/解析里的图片 → 打开全屏查看器
document.addEventListener('click', (e) => {
  const t = e.target;
  if (!(t instanceof Element)) return;
  const hit = t.closest('img, .mat-img-wrap');
  if (!hit) return;
  const img = hit instanceof HTMLImageElement ? hit : hit.querySelector('img');
  if (!img || !img.src) return;
  // 限定内容容器，避免与其它交互（答题卡、裁剪器等）冲突；选项图保留"点选"语义不弹查看器
  if (!img.closest('.mat-body, .q-content, .pv-fold, .qd-content, .iv-html')) return;
  if (img.closest('.option, .opt-body')) return;
  if (img.closest('.iv-overlay')) return; // 查看器内部不再嵌套
  closeImageViewer();
  openImageViewer(img.getAttribute('src') || img.currentSrc || img.src, img.alt || '题目图片');
});

function renderQuestion() {
  cropSession++;          // 视图切换：使未完成的裁剪会话失效
  closeCropEditor();      // 清理可能残留的裁剪器 overlay
  closeImageOverlays();   // 切题时关闭全屏查看器/全屏材料页，避免残留
  const s = store.state;
  const q = s.questions[s.idx];
  if (!q) { renderResult(); return; }
  const view = $('#view');
  view.dataset.exam = '1'; // 做题态标记：滑动切题/长按排除在此生效
  const isEssay = q.type === 21 || q.type >= 20;
  const total = s.questions.length;
  // 多选判定与 judge() 对齐：JSON 数组（"[0,1,3]"）或逗号分隔数字（"0,1,3"，type=2/3 共 918 题）
  const _ans = String(q.answer || '').trim();
  const isMulti = _ans.startsWith('[') || (/^[\d,\s]+$/.test(_ans) && _ans.includes(','));
  // 判断题（type 3/5）部分题 options 为空，前端补“正确/错误”两个选项（与粉笔 App 一致）
  const opts = (q.options && q.options.length)
    ? q.options
    : ((q.type === 3 || q.type === 5) ? ['正确', '错误'] : []);

  view.innerHTML = '';
  // 计时条（客观题模式显示）+ 答题进度条
  if (!isEssay) {
    view.appendChild(el('div', 'timer-bar', `
      <span class="timer-ico">${s.timing?.limit ? ico('hourglass', 15) : ico('clock', 15)}</span>
      <span id="timer-text">${s.timing?.limit ? fmtTime(s.timing.remaining) : fmtTime(s.timing?.elapsed ?? 0)}</span>
      <button class="btn btn-ghost btn-sm" id="btn-pause" title="${s.timing?.running === false ? '继续' : '暂停'}">${s.timing?.running === false ? ico('play', 14) : ico('pause', 14)}</button>
      <span class="timer-tip">${s.backMode ? '背题模式：点选即看答案，不自动跳题' : (s.timing?.limit ? '倒计时结束自动交卷' : '交卷后查看解析与成绩')}</span>
    `));
    $('#btn-pause').onclick = pauseToggle;
    if (QUIZ_STRICT) { const pb = $('#btn-pause'); if (pb) pb.remove(); }
  }
  // 答题进度条
  view.appendChild(el('div', 'q-progress-bar', `<div class="fill" style="width:${total ? Math.round(((s.idx) / total) * 100) : 0}%"></div>`));
  const paceEl = el('div', 'pace-line'); paceEl.id = 'pace-line'; paceEl.style.display = 'none'; view.appendChild(paceEl);
  renderPaceLine();
  const meta = el('div', 'q-meta', `
    ${q.chapter ? `<span class="tag tag-chapter">${q.chapter}</span>` : ''}
    <span class="tag tag-type">${TYPE_NAME[q.type] || '题'}</span>
    ${q.difficulty != null ? `<span class="tag tag-difficulty">难度 ${q.difficulty}</span>` : ''}
    <span class="q-actions">
      <button class="q-fav" id="q-fav" title="收藏">${store.fav.has(q.id) ? `<svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${ICO.star}</svg>` : ico('star', 15)}</button>
      <button class="q-card-btn" id="q-card" title="答题卡">${ico('grid', 15)}</button>
    </span>
    <span class="q-progress-text">${q.groupTotal > 1 ? `第 ${q.groupIndex + 1}/${q.groupTotal} 小问 · ` : ''}${s.idx + 1} / ${total}</span>
  `);
  view.appendChild(meta);
  // 收藏切换（服务端跨设备同步）
  $('#q-fav').onclick = async () => {
    const fav = store.fav.has(q.id);
    await api('/api/favorites', {
      method: fav ? 'DELETE' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ questionId: q.id, subject: s.subject, chapter: q.chapter }),
    }).catch(() => {});
    if (fav) store.fav.delete(q.id); else store.fav.add(q.id);
    $('#q-fav').innerHTML = fav ? `<svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${ICO.star}</svg>` : ico('star', 15);
    $('#q-fav').classList.toggle('on', !fav);
  };
  // 答题卡弹层（粉笔风格：题号网格 + 已答标记 + 跳题）
  $('#q-card').onclick = () => {
    const overlay = el('div', 'sheet-overlay');
    overlay.innerHTML = `
      <div class="sheet">
        <div class="sheet-head">
          <b>答题卡</b>
          <span style="color:var(--text-3);font-size:12px">${s.results.filter(Boolean).length} / ${total} 已答</span>
          <button class="sheet-close">✕</button>
        </div>
        <div class="sheet-grid">
          ${s.questions.map((_, i) => {
            const answered = s.answers[i] && s.answers[i].selected != null;
            const st = answered ? 'ok' : '';
            return `<div class="sheet-cell ${i === s.idx ? 'cur' : ''} ${st}">${i + 1}</div>`;
          }).join('')}
        </div>
        <div class="sheet-legend">
          <span><i class="dot ok"></i>已答</span><span><i class="dot"></i>未答</span>
        </div>
      </div>`;
    overlay.querySelector('.sheet-close').onclick = () => overlay.remove();
    overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });
    overlay.querySelectorAll('.sheet-cell').forEach((cell, i) => {
      cell.onclick = () => { s.idx = i; overlay.remove(); renderQuestion(); };
    });
    view.appendChild(overlay);
  };

  const content = el('div', 'q-content');
  renderContent(content, q);
  view.appendChild(content);

  // 材料题组：显示材料（material HTML）+ 小问标记
  // 默认展开（材料题需边看边算），状态栏显示字数/图片数，头部可收起，支持全屏查看 + 点图放大
  if (q.material || q.materialHtml) {
    const matHtml = fixImgLoading(sanitizeHtml(q.materialHtml || q.material));
    const textLen = stripHtml(q.material).replace(/\s+/g, '').length;
    const imgCount = (matHtml.match(/<img\b/gi) || []).length;
    // 纯图表材料（文字很少）直接标"图表材料"，避免出现"0 字"这种奇怪的文案
    const matLabel = textLen >= 20 ? `${textLen} 字` : '图表材料';
    const matBox = el('div', 'material-box open');
    matBox.innerHTML = `
      <div class="mat-head">
        ${ico('fileText', 14)} 给定材料
        <span class="mat-chev" aria-hidden="true"></span>
        <span class="mat-status">${matLabel}${imgCount ? ` · ${imgCount} 图` : ''}</span>
        <button type="button" class="mat-full" title="全屏查看材料">${ico('expand', 14)} 全屏查看</button>
      </div>
      <div class="mat-body">${matHtml}</div>`;
    view.insertBefore(matBox, content.nextSibling);
    const body = matBox.querySelector('.mat-body');
    matBox.querySelector('.mat-head').onclick = (e) => {
      if (e.target.closest('.mat-full')) return; // 全屏按钮不触发展开/收起
      const open = body.style.display !== 'none';
      body.style.display = open ? 'none' : 'block';
      matBox.classList.toggle('open', !open);
    };
    matBox.querySelector('.mat-full').onclick = (e) => {
      e.stopPropagation();
      openMaterialFull(q.materialHtml || q.material, `${s.subject || ''} · 材料`.trim());
    };
    markWideImages(matBox);
  } else if (isEssay) {
    // 申论/综应：加载给定材料（题干带 [materialid] 或整卷材料）并展示
    const matBox = el('div', 'material-box');
    matBox.innerHTML = `<div class="mat-head">${ico('fileText', 14)} 给定材料 <span class="mat-status">加载中…</span></div><div class="mat-body" style="display:none;white-space:pre-wrap;max-height:320px"></div>`;
    view.insertBefore(matBox, content.nextSibling);
    const status = matBox.querySelector('.mat-status');
    const body = matBox.querySelector('.mat-body');
    matBox.querySelector('.mat-head').onclick = () => { body.style.display = body.style.display === 'none' ? 'block' : 'none'; };
    api(`/api/ai/material?paperId=${q.paperId || ''}`).then((m) => {
      if (m.text) {
        status.textContent = `（点击展开 · ${m.text.length} 字）`;
        body.textContent = m.text;
      } else {
        status.textContent = '（暂无材料）';
        body.textContent = m.notice || '材料未提取';
      }
    }).catch((e) => { status.textContent = '（加载失败）'; body.textContent = e.message; });
  }

  if (isEssay) {
    // 申论/主观题：AI 批改入口（拍照/相册双入口 + 裁剪旋转 + 多图队列 + 逐张识别拼接）
    // 队列绑定当前题目：切题后旧题图片不再显示，避免跨题答案污染
    if (ocrQueueQid !== q.id) { ocrQueue = []; ocrQueueQid = q.id; }
    const essayCard = el('div', 'card', `
      <h3>${ico('pen', 16)} ${s.subject && s.subject.includes('综应') ? '综应' : '申论'} AI 批改</h3>
      <div class="li-sub" style="margin-bottom:10px">写下作答，或拍照/上传答案图片让 AI 识别后批改。</div>
      <div style="display:flex;gap:8px;margin-bottom:6px;flex-wrap:wrap;align-items:center">
        <button class="btn btn-ghost" id="btn-ocr-cam" type="button">${ico('camera', 15)} 拍照</button>
        <button class="btn btn-ghost" id="btn-ocr-pick" type="button">${ico('folder', 15)} 相册/上传照片</button>
        <input type="file" id="ocr-file-cam" accept="image/*" capture="environment" style="display:none">
        <input type="file" id="ocr-file-pick" accept="image/*" style="display:none">
      </div>
      <div id="ocr-queue" class="ocr-queue"></div>
      <div id="ocr-status" class="ocr-status"></div>
      <textarea id="essay-input" placeholder="在此粘贴或输入你的答案…"></textarea>
    `);
    view.appendChild(essayCard);
    // ---- 识图导入作答：双入口 → 裁剪/旋转 → 图片队列 → 逐张识别按页拼接 ----
    // 拍照（Capacitor 原生相机 / 浏览器 input capture 降级）
    const openOcrCamera = async () => {
      const isCapacitor = !!(window.Capacitor && window.Capacitor.Plugins);
      if (isCapacitor) {
        // Capacitor 环境：必须走原生相机插件；不可用时明确提示，绝不静默退回相册选择器
        const Camera = window.Capacitor.Plugins.Camera;
        if (!Camera) {
          $('#ocr-status').innerHTML = `${ico('xCircle', 14)} 相机插件不可用：请确认安装的是最新版 App；也可先用「相册/上传」`;
          return;
        }
        try {
          const res = await Camera.getPhoto({ source: 'CAMERA', resultType: 'dataUrl', quality: 90, width: 2048 });
          if (res && res.dataUrl) await handleOcrImage(res.dataUrl, $('#ocr-file-cam'), openOcrCamera);
          else $('#ocr-status').innerHTML = `${ico('xCircle', 14)} 未获取到照片，请重试`;
        } catch (err) {
          $('#ocr-status').innerHTML = `${ico('xCircle', 14)} 相机打开失败：${esc(err.message)}`;
        }
        return;
      }
      $('#ocr-file-cam').click(); // 纯浏览器联调：input capture
    };
    // 统一处理一张图片（拍照/相册/原生相机共用）：进裁剪器 → 确认后入队
    const handleOcrImage = async (src, input, onRetake) => {
      const status = $('#ocr-status');
      status.innerHTML = `${ico('refresh', 14)} 读取图片…`;
      try {
        openCropEditor(src, {
          host: $('#essay-input'), // 会话校验锚点：题卡片离开 DOM 则丢弃
          retakeInput: input, // 「重拍/重选」时重新触发本次入口（input 降级路径）
          onRetake: onRetake, // 「重拍/重选」时优先走自定义行为（如原生相机）
          onCancel: () => { status.innerHTML = ''; }, // 取消裁剪：清掉「读取图片…」
          onDone: (dataUrl) => {
            ocrQueue.push({ dataUrl });
            renderOcrQueue();
            status.innerHTML = ''; // 入队成功：缩略图+加号即视觉反馈，不再弹提示
          },
        });
      } catch (err) {
        status.innerHTML = `${ico('xCircle', 14)} ${esc(err.message)}`;
      }
    };
    for (const id of ['ocr-file-cam', 'ocr-file-pick']) {
      document.getElementById(id).onchange = async (e) => {
        const input = e.target;
        const file = input.files && input.files[0];
        input.value = ''; // 允许重新选择同一文件
        if (!file) return;
        try {
          const src = await fileToDataUrl(file); // 原图进裁剪器（先裁后压，保留细节）
          await handleOcrImage(src, input);
        } catch (err) {
          $('#ocr-status').innerHTML = `${ico('xCircle', 14)} ${esc(err.message)}`;
        }
      };
    }
    $('#btn-ocr-cam').onclick = openOcrCamera;
    $('#btn-ocr-pick').onclick = () => $('#ocr-file-pick').click();
    renderOcrQueue(); // 切题后恢复队列缩略图
    const actions = el('div', 'action-row');
    const gradeBtn = el('button', 'btn btn-primary', `${ico('sparkles', 15)} AI 批改`);
    const resultBox = el('div', 'answer-box');
    resultBox.style.display = 'none';
    view.appendChild(resultBox);
    gradeBtn.onclick = async () => {
      let text = $('#essay-input').value.trim();
      // 有图片先识别合并进文本框再批改（识别失败但已有手输内容时，用手输内容继续批改）
      if (ocrQueue.length) {
        gradeBtn.disabled = true;
        gradeBtn.innerHTML = `${ico('pen', 15)} 识别图片并批改中…（最久约 3 分钟，超时会自动提示）`;
        try {
          const ocr = await runOcrAll(s.subjectName);
          text = $('#essay-input').value.trim();
          if (!ocr.ok && !text) {
            toast(ocr.failed || '图片识别失败，请重试');
            gradeBtn.disabled = false;
            gradeBtn.innerHTML = `${ico('sparkles', 15)} AI 批改`;
            return;
          }
        } catch (err) {
          // 防御：任何意外异常都不允许按钮永久卡在「识别中」
          toast(`图片识别异常：${err.message}`);
          gradeBtn.disabled = false;
          gradeBtn.innerHTML = `${ico('sparkles', 15)} AI 批改`;
          return;
        }
      }
      if (!text) { toast('请先输入答案或拍照上传'); return; }
      gradeBtn.disabled = true;
      gradeBtn.innerHTML = `${ico('pen', 15)} AI 批改中…（最久约 3 分钟，超时会自动提示）`;
      resultBox.style.display = 'block';
      resultBox.innerHTML = '<div class="spinner"></div>';
      try {
        const r = await api('/api/ai/grade', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ questionId: q.id, content: text }),
        });
        if (r.result) {
          resultBox.innerHTML = `<div class="ab-title">${ico('sparkles', 15)} AI 批改结果</div>${r.fullScore ? `<div style="font-size:13px;color:#8a8f98;margin:4px 0 8px">本题满分 ${esc(r.fullScore)} 分 · 批改分数请以此口径核对</div>` : ''}<div style="white-space:pre-wrap;font-size:14px;line-height:1.9">${esc(r.result)}</div>`;
        } else {
          resultBox.innerHTML = `<div class="ab-title" style="color:var(--red)">${ico('alert', 15)} ${esc(r.notice || '批改失败')}</div>`;
        }
      } catch (e) {
        resultBox.innerHTML = `<div class="ab-title" style="color:var(--red)">${ico('xCircle', 15)} ${esc(e.message)}</div>`;
      }
      gradeBtn.disabled = false;
      gradeBtn.innerHTML = `${ico('sparkles', 15)} AI 批改`;
    };
    actions.appendChild(gradeBtn);
    view.appendChild(actions);
    // 主观题底部操作条：上一题 | 下一题 | 添加笔记（/查看笔记）| 查看解析 | 交卷（上一题/下一题仅桌面端显示，与客观题一致）
    const multiQ = s.questions.length > 1;
    const subActions = el('div', 'action-row tri' + (multiQ ? ' with-nav' : ''));
    if (multiQ) {
      const subPrev = el('button', 'btn btn-ghost nav-pc', `${ico('chevronLeft', 15)} 上一题`);
      subPrev.onclick = () => prevQuestion();
      const subNext = el('button', 'btn btn-ghost nav-pc', `下一题 ${ico('chevronRight', 15)}`);
      subNext.onclick = () => nextQuestion();
      subActions.appendChild(subPrev);
      subActions.appendChild(subNext);
    }
    const sqid = q.questionId ?? q.id;
    const subNote = el('button', 'btn btn-ghost' + (store.notes.has(String(sqid)) ? ' on' : ''), `${ico('pen', 15)} ${noteBtnLabel(sqid)}`);
    subNote.dataset.noteBtn = String(sqid);
    subNote.title = noteBtnLabel(sqid);
    subNote.onclick = () => { if (paused()) { toast('已暂停，先点继续再操作'); return; } openNoteSheet(q); };
    const subExplain = el('button', 'btn btn-ghost', `${ico('book', 15)} 查看解析`);
    subExplain.onclick = () => {
      if (paused()) { toast('已暂停，先点继续再操作'); return; }
      const existing = $('#inline-explain');
      if (existing) { existing.remove(); return; }
      const box = el('div', 'answer-box');
      box.id = 'inline-explain';
      box.innerHTML = `
        <div class="ab-title">${ico('book', 16)} 解析</div>
        ${q.analysis ? `<div class="ab-body" style="margin:0 0 10px">${esc(q.analysis)}</div>` : '<div class="ab-body" style="margin:0 0 10px;color:var(--muted)">本题暂无官方解析，可用上方「AI 批改」获取评分与讲解。</div>'}
        <button class="btn btn-ghost btn-block" style="margin-bottom:6px" id="btn-ai-explain">${ico('sparkles', 15)} AI 解析本题（解析考点/错项/技巧）</button>
        <div id="ai-explain-result" style="display:none"></div>
      `;
      view.appendChild(box);
      $('#btn-ai-explain').onclick = () => explainQuestion(q, s.answers[s.idx]?.selected, s.answers[s.idx]?.correct ?? null, box);
    };
    const subSubmit = el('button', 'btn btn-primary', '交卷');
    subSubmit.onclick = () => { if (paused()) { toast('已暂停，先点继续再交卷'); return; } submitExam(); };
    subActions.appendChild(subNote);
    subActions.appendChild(subExplain);
    subActions.appendChild(subSubmit);
    view.appendChild(subActions);
    return;
  }

  // 客观题：点选即记、自动下一题；顶部计时 + 底部操作条
  q._t0 = q._t0 || Date.now(); // 进入本题时间（累计用时用）
  const prevAnswer = s.answers[s.idx]?.selected || null; // 已答回看
  const optWrap = el('div');
  opts.forEach((opt, i) => {
    const b = el('button', 'option');
    const optHtml = sanitizeHtml(opt);
    const rawText = opt.replace(/<[^>]+>/g, '').trim();
    // 自定义题：图形选项（AI 无法转写只剩字母）显示占位，避免与真实单字母选项混淆
    const optText = q.type === 'custom' ? customOptionDisplayText(rawText) : rawText;
    const hasHtml = /<[a-z][^>]*>/i.test(optHtml);
    b.innerHTML = `<span class="opt-key">${LETTERS[i] || i + 1}</span><span class="opt-body">${hasHtml ? fixImgLoading(optHtml) : esc(optText)}</span>`;
    if (prevAnswer && prevAnswer.includes(i)) b.classList.add('selected');
    if ((s.answers[s.idx]?.excluded || []).includes(i)) b.classList.add('excluded');
    b.onclick = () => {
      if (b._lpFired) { b._lpFired = false; return; } // 长按触发的随后 click 吞掉
      if (b.classList.contains('locked')) return; // 背题模式已判分：选项锁定
      if (paused()) { toast('已暂停，先点继续再作答'); return; }
      if (b.classList.contains('excluded')) { toast(`选项 ${LETTERS[i] || i + 1} 已被排除，长按可恢复`); return; }
      if (isMulti) {
        const cur = [...(s.answers[s.idx]?.selected || [])];
        const idx = cur.indexOf(i);
        if (idx >= 0) { cur.splice(idx, 1); b.classList.remove('selected'); }
        else { cur.push(i); b.classList.add('selected'); }
        cur.sort((a, b) => a - b); // 始终按字母序存储，成绩页/错题本显示一致
        if (cur.length) s.answers[s.idx] = { ...(s.answers[s.idx] || {}), selected: cur };
        else delete s.answers[s.idx]?.selected;
        const confirm = $('#btn-confirm');
        if (confirm) confirm.textContent = `确认选择（已选 ${cur.length}）`;
      } else {
        recordAnswer(q, i);
      }
    };
    // 长按 500ms 排除选项（排除法：置灰划线不可选；再长按恢复）。暂停期间不响应。
    let lpTimer = null, lpStart = { x: 0, y: 0 };
    const lpClear = () => { if (lpTimer) { clearTimeout(lpTimer); lpTimer = null; } };
    b.addEventListener('pointerdown', (e) => {
      if (paused()) return;
      if (b.classList.contains('locked')) return; // 背题模式已判分：长按排除也失效
      lpStart = { x: e.clientX, y: e.clientY };
      lpTimer = setTimeout(() => {
        lpTimer = null;
        b._lpFired = true; // 吞掉随后的 click，避免长按后误选
        const rec = (s.answers[s.idx] = s.answers[s.idx] || {});
        const ex = Array.isArray(rec.excluded) ? rec.excluded : (rec.excluded = []);
        const k = ex.indexOf(i);
        if (k >= 0) {
          ex.splice(k, 1);
          b.classList.remove('excluded');
        } else {
          ex.push(i);
          b.classList.add('excluded');
          // 该选项若处于选中态（多选进行中/回看单选）→ 自动取消选中
          const cur = Array.isArray(rec.selected) ? [...rec.selected] : [];
          const sk = cur.indexOf(i);
          if (sk >= 0) {
            cur.splice(sk, 1);
            b.classList.remove('selected');
            rec.selected = cur.length ? cur : undefined;
            if (isMulti) { const cf = $('#btn-confirm'); if (cf) cf.textContent = `确认选择（已选 ${cur.length}）`; }
          }
        }
      }, 500);
    });
    b.addEventListener('pointermove', (e) => {
      if (!lpTimer) return;
      if (Math.abs(e.clientX - lpStart.x) > 10 || Math.abs(e.clientY - lpStart.y) > 10) lpClear();
    });
    b.addEventListener('pointerup', lpClear);
    b.addEventListener('pointerleave', lpClear);
    b.addEventListener('pointercancel', lpClear);
    optWrap.appendChild(b);
  });
  view.appendChild(optWrap);
  if (!opts.length) {
    view.appendChild(el('div', 'empty-opt-tip', `${ico('info', 14)} 本题无选项（无标准答案的主观题），可直接下一题；交卷后按「无答案」统计`));
  }

  // 多选确认
  if (isMulti) {
    const confirmRow = el('div', 'action-row');
    const confirmBtn = el('button', 'btn btn-primary btn-block', `确认选择（已选 ${prevAnswer?.length ?? 0}）`);
    confirmBtn.id = 'btn-confirm';
    confirmBtn.onclick = () => {
      if (paused()) { toast('已暂停，先点继续再作答'); return; }
      const sel = s.answers[s.idx]?.selected;
      if (!sel || !sel.length) { toast('请先选择答案'); return; }
      recordAnswer(q, sel);
    };
    confirmRow.appendChild(confirmBtn);
    view.appendChild(confirmRow);
  }

  // 底部操作条：上一题 | 下一题 | 添加笔记（/查看笔记）| 查看解析 | 交卷
  // （上一题/下一题仅桌面端显示：手机端走滑动切题+答题卡，<720px 由 CSS 隐藏；单题重练不显示导航）
  const multiQ = s.questions.length > 1;
  const actions = el('div', 'action-row tri' + (multiQ ? ' with-nav' : ''));
  if (multiQ) {
    const prevBtn = el('button', 'btn btn-ghost nav-pc', `${ico('chevronLeft', 15)} 上一题`);
    prevBtn.onclick = () => prevQuestion();
    const nextBtn = el('button', 'btn btn-ghost nav-pc', `下一题 ${ico('chevronRight', 15)}`);
    nextBtn.onclick = () => nextQuestion();
    actions.appendChild(prevBtn);
    actions.appendChild(nextBtn);
  }
  const qidNow = q.questionId ?? q.id;
  const noteBtn = el('button', 'btn btn-ghost' + (store.notes.has(String(qidNow)) ? ' on' : ''), `${ico('pen', 15)} ${noteBtnLabel(qidNow)}`);
  noteBtn.dataset.noteBtn = String(qidNow);
  noteBtn.title = noteBtnLabel(qidNow);
  noteBtn.onclick = () => { if (paused()) { toast('已暂停，先点继续再操作'); return; } openNoteSheet(q); };
  const explainBtn = el('button', 'btn btn-ghost', `${ico('book', 15)} 查看解析`);
  explainBtn.id = 'btn-explain';
  explainBtn.onclick = () => {
    if (paused()) { toast('已暂停，先点继续再操作'); return; }
    stampCost(s.idx);
    // 当前题展开解析（不自动判分，仅展示答案对照 + AI 解析入口）
    const existing = $('#inline-explain');
    if (existing) { existing.remove(); return; }
    const j = s.answers[s.idx] ? judge(q, s.answers[s.idx].selected) : null;
    const rightSel = j ? j.correct.map((x) => LETTERS[x]).join('') : '见解析';
    const mySel = [...(s.answers[s.idx]?.selected || [])].sort((x, y) => x - y).map((x) => LETTERS[x]).join('') || '未答';
    const box = el('div', 'answer-box');
    box.id = 'inline-explain';
    box.innerHTML = `
      <div class="ab-title">${ico('book', 16)} 解析</div>
      <div class="answer-cmp" style="margin:0 0 10px">
        <span class="cmp-item"><i class="cmp-dot mine"></i>我的答案 <b>${mySel || '—'}</b></span>
        <span class="cmp-item"><i class="cmp-dot right"></i>正确答案 <b>${rightSel}</b></span>
      </div>
      ${(!j.ok && j.valid) ? `<div class="reason-row" id="reason-row" style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin:0 0 10px;font-size:12px">
      <span class="muted">为什么错？</span>
      ${REASON_OPTIONS.map((r) => `<span class="chip" data-reason="${r}">${r}</span>`).join('')}
      <span class="muted" id="reason-done"></span>
    </div>` : ''}
    ${q.analysis ? `<div class="ab-body" style="margin:0 0 10px">${esc(q.analysis)}</div>` : ''}
    <div class="conf-row" data-conf-row>
      <span class="muted">这题的把握：</span>
      <span class="chip conf-chip" data-conf="sure">确定</span>
      <span class="chip conf-chip" data-conf="unsure">拿不准</span>
      <span class="chip conf-chip" data-conf="guess">蒙的</span>
      <span class="muted conf-note"></span>
    </div>
      <button class="btn btn-ghost btn-block" style="margin-bottom:6px" id="btn-hint-inline">${ico('zap', 15)} 先看提示（考点 → 方法 → 列式 → 解析）</button>
      <button class="btn btn-ghost btn-block" style="margin-bottom:6px" id="btn-ai-explain">${ico('sparkles', 15)} AI 解析本题（考点/错项/技巧）</button>
      <div id="ai-explain-result" style="display:none"></div>
    `;
    view.appendChild(box);
    wireConfidence(box, q);
    $('#btn-hint-inline').onclick = () => openHintLadder(q);
    $('#btn-ai-explain').onclick = () => explainQuestion(q, s.answers[s.idx]?.selected, s.answers[s.idx]?.correct ?? null, box);
  };
  const submitBtn = el('button', 'btn btn-primary', '交卷');
  submitBtn.onclick = () => { if (paused()) { toast('已暂停，先点继续再交卷'); return; } submitExam(); };
  actions.appendChild(noteBtn);
  const hintBtn = el('button', 'btn btn-ghost', `${ico('zap', 15)} 提示`);
  hintBtn.id = 'btn-hint';
  hintBtn.onclick = () => { if (paused()) { toast('已暂停，先点继续再操作'); return; } openHintLadder(q); };
  actions.appendChild(hintBtn);
  actions.appendChild(explainBtn);
  actions.appendChild(submitBtn);
  // 单题重练错题时：提供「移出错题本」按钮（直接删除该题错题记录，重练完成页不再出现）
  const navStack = store.navStack || [];
  const fromWrong = store.state.mode === 'single' && navStack[navStack.length - 2]?.name === 'wrong';
  if (fromWrong && q.id != null) {
    const rmBtn = el('button', 'btn btn-ghost', `${ico('trash', 14)} 移出错题本`);
    rmBtn.onclick = async () => {
      if (paused()) { toast('已暂停，先点继续再操作'); return; }
      const qid = q.questionId ?? q.id; // 删除接口按粉笔 questionId（两端 records 一致）
      await api('/api/records/wrong', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ questionId: qid }),
      }).catch(() => {});
      store.wrong = store.wrong.filter((x) => x.id !== q.id && x.id !== qid);
      saveWrong();
      toast('已移出错题本');
      exitSingle();
    };
    actions.appendChild(rmBtn);
  }
  view.appendChild(actions);
  maybeSplitMaterial(view);
  try { quizSnapSave(false); } catch { /* ignore */ }
}

/** 桌面/平板宽屏（≥980px）：材料题改为左右分屏——材料固定左侧滚动、题干+选项右侧，边看边算；手机端布局不变 */
function maybeSplitMaterial(view) {
  if (window.innerWidth < 980) return;
  const box = view.querySelector('.material-box');
  if (!box) return;
  const left = el('div', 'quiz-split-left');
  const right = el('div', 'quiz-split-right');
  let node = box.nextSibling; // 材料盒之后的选项/操作条等移入右栏，材料盒保留在左栏
  while (node) {
    const next = node.nextSibling;
    right.appendChild(node);
    node = next;
  }
  left.appendChild(box);
  const row = el('div', 'quiz-split-row');
  row.appendChild(left);
  row.appendChild(right);
  view.appendChild(row);
}

function submitAnswer(q, selected, optWrap, opts, isMulti) {
  api('/api/check', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ questionId: q.id, selected }),
  }).then((r) => {
    optWrap._locked = true;
    const correctSet = new Set((r.correct || []).map(Number));
    const graded = r.ok !== null; // null = 无标准答案，不判分
    optWrap.querySelectorAll('.option').forEach((o, i) => {
      if (correctSet.has(i)) o.classList.add('correct');
      else if (graded && (Array.isArray(r.selected) ? r.selected : [r.selected]).includes(i)) o.classList.add('wrong');
      o.style.pointerEvents = 'none';
    });
    const banner = el('div', `result-banner ${graded ? (r.ok ? 'ok' : 'no') : 'none'}`, graded ? (r.ok ? `${ico('checkCircle', 16)} 回答正确！` : `${ico('xCircle', 16)} 回答错误`) : `${ico('ban', 16)} 无标准答案（本题不判分）`);
    // 答案对照行（粉笔风格：我的答案 / 正确答案；多选按字母序显示）
    const mySel = [...(r.selected || [])].sort((a, b) => a - b).map((i) => 'ABCDEFGH'[i]).join('');
    const rightSel = [...(r.correct || [])].sort((a, b) => a - b).map((i) => 'ABCDEFGH'[i]).join('');
    const cmp = el('div', 'answer-cmp', `
      <span class="cmp-item"><i class="cmp-dot mine"></i>我的答案 <b>${mySel || '—'}</b></span>
      <span class="cmp-item"><i class="cmp-dot right"></i>正确答案 <b>${rightSel || '见解析'}</b></span>
    `);
    // 插入到选项后
    const view = $('#view');
    const actions = view.querySelector('.action-row');
    view.insertBefore(cmp, actions);
    view.insertBefore(banner, actions);
    // 解析框：答案对照 + AI 解析按钮
    const box = el('div', 'answer-box');
    box.innerHTML = `<div class="ab-title">${ico('book', 16)} 解析</div>${q.analysis ? `<div class="ab-body" style="margin:8px 0">${esc(q.analysis)}</div>` : ''}${r.correctText?.length ? '正确答案内容：' + r.correctText.map((t) => esc(t)).join(' | ') : ''}
      <button class="btn btn-ghost btn-block" style="margin-top:10px" id="btn-ai-explain">${ico('sparkles', 15)} AI 解析本题（解析考点/错项/技巧）</button>
      <div id="ai-explain-result" style="margin-top:8px;display:none"></div>`;
    view.insertBefore(box, actions);
    $('#btn-ai-explain').onclick = () => explainQuestion(q, selected, r.ok, box);
    // 服务端做题记录落库（判分后自动上报，供进度 AI 与跨设备同步）
    api('/api/records', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        questionId: q.id,
        subject: store.state.subject,
        chapter: q.chapter,
        type: q.type,
        selected: Array.isArray(selected) ? selected : [selected],
        correct: r.ok,
        costMs: (Date.now() - (q._t0 || Date.now())),
        confidence: (store.state.answers[store.state.idx]?.confidence || ''),
      }),
    }).catch(() => {});
    if (r.ok === false) {
      store.wrong.unshift({ id: q.id, content: q.content.slice(0, 60), answer: (r.correct || []).join(','), myAnswer: (r.selected || []).join(','), subject: store.state.subject, chapter: q.chapter, time: Date.now() });
      saveWrong();
    }
  }).catch((e) => toast(e.message));
}

// ---------- 交卷：漏答提示 + 批量落库 + 解析界面 ----------
async function submitExam(force) {
  const s = store.state;
  stampCost(s.idx);
  stopTimer();
  const unanswered = s.questions.map((_, i) => i).filter((i) => !s.answers[i] || s.answers[i].selected == null);
  if (unanswered.length && !force) { showUnanswered(unanswered); return; }
  quizSnapClear(); // 已交卷：清掉断点存档
  // 强制交卷：未答的题按错误处理
  for (const i of unanswered) {
    if (!s.answers[i]) s.answers[i] = { selected: null, correct: false, costMs: 0 };
    else s.answers[i].selected = null, s.answers[i].correct = false;
  }
  // 批量落库 + 错题本
  for (let i = 0; i < s.questions.length; i++) {
    const q = s.questions[i];
    const a = s.answers[i];
    const j = judge(q, a.selected);
    // 多选已选但从未点「确认选择」的题：交卷时兜底判分，避免成绩页出现「无标准答案」
    const finalCorrect = a.correct != null ? a.correct : (j.valid ? j.ok : null);
    // SRS 兜底：作答时未经过 recordAnswer 的题（如强制交卷的未答题）在此补一次排期
    if (finalCorrect != null && !(s._srsDone && s._srsDone.has(String(q.id)))) srsOnAnswer(q.id, finalCorrect, a && a.costMs);
    const selSorted = a.selected ? [...a.selected].sort((x, y) => x - y) : a.selected;
    api('/api/records', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        questionId: q.id, subject: q.subject || s.subject, chapter: q.chapter, type: q.type,
        selected: selSorted || [], correct: finalCorrect, costMs: a.costMs, confidence: a.confidence || '',
      }),
    }).catch(() => {});
    if (finalCorrect === false) {
      store.wrong.unshift({ id: q.id, content: q.content.slice(0, 60), answer: j.correct.join(','), myAnswer: a.selected ? [...a.selected].sort((x, y) => x - y).join(',') : '未答', subject: q.subject || s.subject, chapter: q.chapter, time: Date.now() });
      saveWrong();
    }
  }
  renderReview();
}
/** 漏答提示弹层：未答题号 + 继续作答 / 直接交卷 */
function showUnanswered(list) {
  const view = $('#view');
  const overlay = el('div', 'sheet-overlay');
  overlay.innerHTML = `
    <div class="sheet">
      <div class="sheet-head"><b>${ico('alert', 14)} 还有 ${list.length} 题未作答</b><button class="sheet-close">✕</button></div>
      <div class="sheet-grid">${list.map((i) => `<div class="sheet-cell no" data-i="${i}">${i + 1}</div>`).join('')}</div>
      <div class="sheet-legend"><span>点击题号跳转作答</span></div>
      <div class="action-row" style="margin-top:14px">
        <button class="btn btn-ghost" id="btn-skip-close">继续作答</button>
        <button class="btn btn-primary" id="btn-force-submit">直接交卷</button>
      </div>
    </div>`;
  overlay.querySelector('.sheet-close').onclick = () => overlay.remove();
  overlay.querySelector('#btn-skip-close').onclick = () => overlay.remove();
  overlay.querySelector('#btn-force-submit').onclick = () => { overlay.remove(); submitExam(true); };
  overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });
  overlay.querySelectorAll('.sheet-cell').forEach((cell) => {
    cell.onclick = () => {
      const i = Number(cell.dataset.i);
      store.state.idx = i;
      overlay.remove();
      renderQuestion();
    };
  });
  view.appendChild(overlay);
}
/** 考后报告：模块画像（条形）+ AI 建议 + 针对性训练推荐（AI 一次短调用，约 0.002 元） */
function buildExamReport(s) {
  const mods = new Map();
  s.questions.forEach((q, i) => {
    const ch = q.chapter || q.module || '未分类';
    const a = s.answers[i];
    const e = mods.get(ch) || { chapter: ch, total: 0, correct: 0, ms: 0, scored: 0 };
    e.total++;
    if (a && a.correct != null) { e.scored++; if (a.correct) e.correct++; }
    e.ms += Number(a && a.costMs) || 0;
    mods.set(ch, e);
  });
  const list = [...mods.values()].filter((m) => m.scored > 0);
  if (list.length < 1) return null;
  list.sort((x, y) => (x.correct / Math.max(1, x.scored)) - (y.correct / Math.max(1, y.scored)));
  const scored = s.answers.filter((a) => a && a.correct != null).length;
  const correctN = s.answers.filter((a) => a && a.correct).length;
  const rate = scored ? Math.round((correctN / scored) * 100) : 0;
  const minutes = Math.round((s.timing?.elapsed || 0) / 60);
  const hist = examHistoryGet();
  const prev = hist.filter((h) => h.subject === (s.subject || '') && h.sid !== s._sid).slice(-1)[0];
  const isExamLike = s.mode === 'quiz' || totalQ(s) >= 10;
  const card = el('div', 'card');
  const bars = list.map((m) => {
    const r = Math.round((m.correct / Math.max(1, m.scored)) * 100);
    const color = r >= 70 ? 'var(--green)' : r >= 50 ? '#d98b00' : 'var(--red)';
    return `<div style="margin:6px 0">
      <div style="display:flex;justify-content:space-between;font-size:12.5px"><span>${esc(m.chapter)}</span><span>${r}% · 均速 ${Math.round(m.ms / Math.max(1, m.total) / 1000)}s</span></div>
      <div class="book-bar" style="margin-top:3px"><i style="width:${r}%;background:${color}"></i></div>
    </div>`;
  }).join('');
  const cmpLine = prev
    ? `<div class="rep-cmp">${rate > prev.rate ? `↑ 比上次 +<b>${rate - prev.rate}%</b>` : rate < prev.rate ? `↓ 比上次 <b>${rate - prev.rate}%</b>` : '= 与上次持平'} <span class="muted">（上次 ${prev.rate}% · ${prev.elapsed} 分钟）</span></div>`
    : (isExamLike ? '<div class="muted" style="font-size:12px">首次整卷记录 · 下次会显示与上次对比</div>' : '');
  card.innerHTML = `<h3>${ico('chart', 16)} 考后报告</h3>
    <div class="card-sub">模块正确率（本次）· 用时 ${minutes} 分钟 · 整体 ${rate}%</div>
    ${cmpLine}
    <div style="margin-top:8px">${bars}</div>
    <div id="exam-ai-advice" class="muted" style="margin-top:10px;font-size:12.5px;line-height:1.8">正在生成 AI 建议…</div>
    <div class="sl-row" id="exam-train-row" style="margin-top:10px"></div>`;
  // 针对性训练推荐（弱模块优先）
  const row = card.querySelector('#exam-train-row');
  list.slice(0, 3).forEach((m) => {
    const b = el('button', 'btn btn-ghost btn-sm', `${ico('target', 13)} 练 ${m.chapter}`);
    b.onclick = () => {
      const subj = s.subject || '公务员·行测';
      const isGroup = ['数量关系', '言语理解与表达', '判断推理', '资料分析', '常识判断', '政治理论'].includes(m.chapter);
      if (isGroup) renderPractice(subj, null, null, '0', false, m.chapter, '全部');
      else renderPractice(subj);
    };
    row.appendChild(b);
  });
  // AI 建议（异步流式：先出字，不干等）
  {
    const box = card.querySelector('#exam-ai-advice');
    apiStream('/api/ai/report', {
      rate,
      minutes,
      modules: list.map((m) => ({ chapter: m.chapter, total: m.total, correct: m.correct, avgSec: Math.round(m.ms / Math.max(1, m.total) / 1000) })),
    }, (acc) => {
      if (!box || !box.isConnected) return;
      box.innerHTML = `<b style="color:var(--text)">AI 建议</b><br>${esc(acc).replace(/\n/g, '<br>')}`;
    }).then((r) => {
      if (!box || !box.isConnected) return;
      if (r && r.ok && r.content) box.innerHTML = `<b style="color:var(--text)">AI 建议</b><br>${esc(r.content).replace(/\n/g, '<br>')}`;
      else box.textContent = (r && r.notice) || 'AI 建议暂不可用（可在 AI 设置里配置解析 AI）';
    }).catch(() => {
      if (box && box.isConnected) box.textContent = 'AI 建议加载失败';
    });
  }
  try {
    if (isExamLike && s._sid && !hist.some((h) => h.sid === s._sid)) {
      hist.push({ sid: s._sid, subject: s.subject || '', rate, correct: correctN, scored, elapsed: minutes, at: Date.now(), weak: list[0] ? list[0].chapter : '' });
      localStorage.setItem('exam_history_v1', JSON.stringify(hist.slice(-30)));
    }
  } catch { /* ignore */ }
  return card;
}

/** 交卷后解析界面：分数 / 每题解析 / 用时 / AI 解析（筛选 + 答题卡跳转 + 全部解析） */
function renderReview(skipNav) {
  QUIZ_STRICT = false;
  const s = store.state;
  if (!skipNav) store.navStack.push({ name: 'review' });
  setView('review');
  $('#app-title').innerHTML = `${ico('chart', 19)} 成绩与解析`;
  const view = $('#view');
  const total = s.questions.length;
  const scored = s.answers.filter((a) => a && a.correct != null); // 有标准答案可判分的题
  const correctN = scored.filter((a) => a.correct).length;
  const rate = scored.length ? Math.round((correctN / scored.length) * 100) : 0;
  const noAns = total - scored.length;
  const wrongN = scored.length - correctN;
  const elapsed = s.timing?.elapsed ?? 0;
  view.innerHTML = '';
  view.appendChild(el('div', 'hero', `
    <div class="hero-eyebrow">EXAM ARCHIVE · 本次成绩</div>
    <div class="hero-title">答对 ${correctN} / ${scored.length} 题</div>
    <div class="hero-stats">
      <div class="hero-stat"><div class="hs-num">${rate}%</div><div class="hs-label">正确率</div></div>
      <div class="hero-stat"><div class="hs-num">${fmtTime(elapsed)}</div><div class="hs-label">总用时</div></div>
      <div class="hero-stat"><div class="hs-num">${wrongN}${noAns ? ` +${noAns}` : ''}</div><div class="hs-label">错题${noAns ? '/无答案' : ''}</div></div>
    </div>
  `));
  // 模块用时复盘（题量 ≥2 且跨模块时才显示）
  const modCard = buildModuleSummary(s);
  if (modCard) view.appendChild(modCard);
  try { const rep = buildExamReport(s); if (rep) view.appendChild(rep); } catch { /* 报告失败不影响解析 */ }
  /* ---- 工具条：筛选 tab + 答题卡 + 全部解析 ---- */
  const cards = [];
  const toolbar = el('div', 'review-toolbar');
  const tabs = el('div', 'rv-tabs');
  const mkTab = (key, label, cnt) => {
    const t = el('button', 'rv-tab' + (key === 'all' ? ' active' : ''), `${label}<b>${cnt}</b>`);
    t.dataset.f = key;
    t.onclick = () => {
      tabs.querySelectorAll('.rv-tab').forEach((x) => x.classList.toggle('active', x === t));
      applyReviewFilter(key, cards);
    };
    tabs.appendChild(t);
  };
  mkTab('all', '全部', total);
  mkTab('wrong', '错题', wrongN);
  mkTab('none', '无答案', noAns);
  toolbar.appendChild(tabs);
  const btnCard = el('button', 'btn btn-ghost btn-sm rv-act', `${ico('grid', 15)} 答题卡`);
  btnCard.onclick = () => showReviewSheet(cards);
  toolbar.appendChild(btnCard);
  const btnAll = el('button', 'btn btn-ghost btn-sm rv-act', `${ico('sparkles', 15)} 全部解析`);
  btnAll.onclick = () => explainAllReview(cards, btnAll);
  toolbar.appendChild(btnAll);
  view.appendChild(toolbar);
  // 悬浮答题卡入口（fixed 右下角，长卷滚动时始终可见；点开答题卡可跳任意题）
  const fab = el('button', 'review-fab', `${ico('grid', 16)} 答题卡`);
  fab.onclick = () => showReviewSheet(cards);
  view.appendChild(fab);
  s.questions.forEach((q, i) => {
    const a = s.answers[i] || { selected: null, correct: null, costMs: 0 };
    const j = judge(q, a.selected);
    const mySel = [...(a.selected || [])].sort((x, y) => x - y).map((x) => LETTERS[x]).join('') || '未答';
    const rightSel = j.valid ? j.correct.map((x) => LETTERS[x]).join('') : '';
    // 多选未点确认的题：显示时兜底判分（与 submitExam 落库一致）
    const ok = a.correct != null ? a.correct : (j.valid ? j.ok : null);
    const badge = ok == null ? 'badge-amber' : (ok ? 'badge-green' : 'badge-red');
    const badgeText = ok == null ? '◇ 无标准答案' : (ok ? '✓ 答对' : '✗ 答错');
    const card = el('div', 'card review-card');
    card.dataset.i = String(i);
    card.innerHTML = `
      <div class="review-head">
        <span class="badge ${badge}">${badgeText} · 第${i + 1}题</span>
        <span class="review-time">⏱ ${((a.costMs || 0) / 1000).toFixed(1)}s</span>
      </div>
      <div class="answer-cmp" style="margin:10px 0">
        <span class="cmp-item"><i class="cmp-dot mine"></i>我的答案 <b>${mySel || '—'}</b></span>
        <span class="cmp-item"><i class="cmp-dot right"></i>正确答案 <b>${rightSel || (j.valid ? '见解析' : '—')}</b></span>
      </div>`;
    const content = el('div', 'q-content');
    renderContent(content, q);
    card.appendChild(content);
    if ((q.options || []).length && j.valid) {
      const ow = el('div');
      const correctSet = new Set(j.correct);
      q.options.forEach((opt, oi) => {
        const b = el('div', 'option');
        const optHtml = sanitizeHtml(opt);
        const rawTxt = opt.replace(/<[^>]+>/g, '').trim();
        // 自定义题：图形选项（AI 无法转写只剩字母）显示占位
        const txt = q.type === 'custom' ? customOptionDisplayText(rawTxt) : rawTxt;
        const hasHtml = /<[a-z][^>]*>/i.test(optHtml);
        b.innerHTML = `<span class="opt-key">${LETTERS[oi]}</span><span class="opt-body">${hasHtml ? fixImgLoading(optHtml) : esc(txt)}</span>`;
        if (correctSet.has(oi)) b.classList.add('correct');
        else if (a.selected && a.selected.includes(oi)) b.classList.add('wrong');
        b.style.pointerEvents = 'none';
        b.style.cursor = 'default';
        ow.appendChild(b);
      });
      card.appendChild(ow);
    }
    if (q.analysis) {
      const oa = el('div', 'answer-box');
      oa.style.marginTop = '10px';
      oa.innerHTML = `<div class="ab-title">${ico('book', 16)} 解析</div><div class="ab-body">${esc(q.analysis)}</div>`;
      card.appendChild(oa);
    }
    const rowBtns = el('div', 'action-row');
    const nid = q.questionId ?? q.id;
    if (ok === false) {
      const rrow = el('div', 'reason-row');
      rrow.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin:10px 0 0;font-size:12px';
      rrow.innerHTML = '<span class="muted">这题错在哪？</span>' + REASON_OPTIONS.map((r) => `<span class="chip" data-reason="${r}">${r}</span>`).join('') + '<span class="muted reason-done"></span>';
      card.appendChild(rrow);
      rrow.querySelectorAll('.chip').forEach((chip) => {
        chip.onclick = async () => {
          const reason = chip.dataset.reason;
          rrow.querySelectorAll('.chip').forEach((c) => c.classList.toggle('on', c === chip));
          try {
            await api('/api/records/reason', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ questionId: String(nid), reason }) });
            const dd = rrow.querySelector('.reason-done'); if (dd) dd.textContent = '已记录：' + reason;
          } catch { /* 忽略 */ }
        };
      });
    }
    const noteBtn2 = el('button', 'btn btn-ghost' + (store.notes.has(String(nid)) ? ' on' : ''), `${ico('pen', 15)} ${noteBtnLabel(nid)}`);
    noteBtn2.dataset.noteBtn = String(nid);
    noteBtn2.title = noteBtnLabel(nid);
    noteBtn2.onclick = () => openNoteSheet(q);
    noteBtn2.style.marginTop = '10px';
    rowBtns.appendChild(noteBtn2);
    const btn = el('button', 'btn btn-ghost', `${ico('sparkles', 15)} AI 解析本题`);
    btn.style.marginTop = '10px';
    const rbox = el('div', 'answer-box');
    rbox.style.display = 'none';
    btn.onclick = () => explainReview(q, a.selected, ok, rbox, btn);
    rowBtns.appendChild(btn);
    card.appendChild(rowBtns);
    card.appendChild(rbox);
    cards.push(card);
    view.appendChild(card);
  });
  const back = el('button', 'btn btn-primary btn-block', '完成，返回');
  back.style.marginTop = '6px';
  back.onclick = () => (store.state.mode === 'single' ? exitSingle() : goBack());
  view.appendChild(back);
}

/** 结果页筛选：all=全部 / wrong=错题 / none=无标准答案 */
function applyReviewFilter(key, cards) {
  const s = store.state;
  cards.forEach((card, i) => {
    const ok = s.answers[i]?.correct;
    const show = key === 'all' || (key === 'wrong' && ok === false) || (key === 'none' && ok == null);
    card.style.display = show ? '' : 'none';
  });
}

/** 答题卡悬浮框：题号网格（绿=答对 红=答错 灰=无答案），点击跳转到对应题目 */
function showReviewSheet(cards) {
  const s = store.state;
  const overlay = el('div', 'sheet-overlay');
  const cells = s.questions.map((_, i) => {
    const ok = s.answers[i]?.correct;
    const cls = ok == null ? '' : (ok ? 'ok' : 'no');
    return `<div class="sheet-cell ${cls}" data-i="${i}">${i + 1}</div>`;
  }).join('');
  overlay.innerHTML = `
    <div class="sheet">
      <div class="sheet-head"><b>${ico('grid', 16)} 答题卡</b><span class="sheet-count">${s.questions.length} 题</span><button class="sheet-close">✕</button></div>
      <div class="sheet-grid">${cells}</div>
      <div class="sheet-legend">
        <span><i class="dot ok"></i>答对</span>
        <span><i class="dot no"></i>答错</span>
        <span><i class="dot"></i>无答案</span>
        <span class="sheet-hint">点击题号跳转</span>
      </div>
    </div>`;
  const close = () => overlay.remove();
  overlay.querySelector('.sheet-close').onclick = close;
  overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
  overlay.querySelectorAll('.sheet-cell').forEach((cell) => {
    cell.onclick = () => {
      const i = Number(cell.dataset.i);
      close();
      jumpToReviewCard(cards, i);
    };
  });
  $('#view').appendChild(overlay);
}

/** 跳转到结果页第 i 题卡片并高亮闪烁（若被筛选隐藏则先切回“全部”） */
function jumpToReviewCard(cards, i) {
  const card = cards[i];
  if (!card) return;
  if (card.style.display === 'none') {
    const t = document.querySelector('.rv-tab[data-f="all"]');
    if (t) t.click();
  }
  card.scrollIntoView({ behavior: 'smooth', block: 'start' });
  card.classList.remove('flash');
  void card.offsetWidth; // 重启动画
  card.classList.add('flash');
  setTimeout(() => card.classList.remove('flash'), 1600);
}

/** 全部解析：对当前可见题目批量加载 AI 解析（并发 2 + 进度；再次点击收起） */
async function explainAllReview(cards, btn) {
  const s = store.state;
  const visible = cards.map((c, i) => ({ card: c, i })).filter((t) => t.card.style.display !== 'none');
  if (!visible.length) return;
  if (btn.dataset.mode === 'collapse') { // 收起模式
    visible.forEach(({ card }) => {
      const box = card.querySelector('.answer-box');
      if (box && box.innerHTML) box.style.display = 'none';
    });
    btn.dataset.mode = '';
    btn.innerHTML = `${ico('sparkles', 15)} 全部解析`;
    return;
  }
  visible.forEach(({ card }) => {
    const box = card.querySelector('.answer-box');
    if (box.innerHTML) box.style.display = 'block'; // 已有解析的直接展开
  });
  const need = visible.filter(({ card }) => {
    const box = card.querySelector('.answer-box');
    return !box.innerHTML;
  });
  if (!need.length) {
    btn.dataset.mode = 'collapse';
    btn.innerHTML = `${ico('sparkles', 15)} 收起解析`;
    toast('解析已全部加载');
    return;
  }
  btn.disabled = true;
  let done = 0;
  const total = need.length;
  const upd = () => { btn.innerHTML = `${ico('sparkles', 15)} 解析中 ${done}/${total}`; };
  upd();
  const CONC = 3; // 并发解析数：兼顾速度与 LLM 限流
  let next = 0;
  const worker = async () => {
    while (next < need.length) {
      const { card, i } = need[next++];
      const q = s.questions[i];
      const a = s.answers[i] || {};
      const box = card.querySelector('.answer-box');
      box.style.display = 'block';
      box.innerHTML = '<div class="spinner"></div>';
      const r = await api('/api/ai/explain', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ questionId: q.id, selected: a.selected, correct: a.correct }),
      }).catch((e) => ({ notice: e.message }));
      if (r.content) {
        box.innerHTML = `<div class="ab-title">${ico('sparkles', 15)} AI 解析${r.cached ? '<span class="ab-cache">（缓存）</span>' : ''}</div><div class="ab-body">${esc(mtx(r.content))}</div>`;
      } else {
        box.innerHTML = `<div class="ab-title ab-err">${ico('alert', 15)} ${esc(r.notice || '解析失败')}</div>`;
      }
      done++;
      upd();
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONC, need.length) }, () => worker()));
  btn.disabled = false;
  btn.dataset.mode = 'collapse';
  btn.innerHTML = `${ico('sparkles', 15)} 收起解析`;
}
/** 解析界面的 AI 解析（每题独立容器） */
async function explainReview(q, selected, correct, box, btn) {
  if (box.style.display === 'none' || !box.innerHTML) {
    btn.disabled = true;
    btn.innerHTML = `${ico('sparkles', 15)} AI 解析中…`;
    box.style.display = 'block';
    box.innerHTML = '<div class="spinner"></div>';
    let sbox = null;
    // 流式：边生成边显示，最后再统一套用排版格式
    const r = await apiStream('/api/ai/explain', {
      questionId: q.id, selected, correct, brief,
      ...(q.type === 'custom' && (q.id || '').startsWith('custom-') ? {
        questionData: {
          content: q.content || q.prompt || '',
          material: q.material || '',
          options: q.options || [],
          answer: q.answer || '',
          answerIndex: q.answerIndex != null ? q.answerIndex : -1,
        },
      } : {}),
    }, (acc) => {
      if (!box.isConnected) return;
      if (!sbox) {
        box.innerHTML = `<div class="ab-title">${ico('sparkles', 15)} AI 解析 <span style="color:var(--muted);font-size:11px">（生成中…）</span></div><div class="ab-stream" style="white-space:pre-wrap;font-size:13.5px;line-height:1.8"></div>`;
        sbox = box.querySelector('.ab-stream');
      }
      if (sbox) sbox.textContent = acc;
    }).catch((e) => ({ notice: e.message }));
    if (r.content) box.innerHTML = `<div class="ab-title">${ico('sparkles', 15)} AI 解析${r.cached ? ' <span style="color:var(--muted);font-size:11px">（缓存）</span>' : ''}</div><div style="white-space:pre-wrap;font-size:13.5px;line-height:1.8">${esc(mtx(r.content))}</div>`;
    else box.innerHTML = `<div class="ab-title" style="color:var(--red)">${ico('alert', 15)} ${esc(r.notice || r.error || '解析失败')}</div>`;
    btn.disabled = false;
    btn.innerHTML = `${ico('sparkles', 15)} AI 解析本题`;
  } else {
    box.style.display = box.style.display === 'none' ? 'block' : 'none';
  }
}

// ---------- 图片处理（OCR 拍照/上传） ----------
const OCR_MAX_W = CropMath.OCR_MAX_W; // 1600：手写识别需要足够分辨率，先裁后压

/** 读取文件为 data URL（原图，供裁剪器使用） */
function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('图片读取失败'));
    reader.readAsDataURL(file);
  });
}

// ---------- 多页答案图片队列 ----------
let ocrQueue = [];   // [{ dataUrl }]：裁剪/旋转确认后加入，逐张识别后按页拼接
let ocrQueueQid = null; // 队列所属题目 id（切题后清空，避免跨题答案污染）
let cropSession = 0;    // 裁剪会话代次：视图切换后使未完成的裁剪会话失效
let cropInstance = null; // 单例：{ overlay, ro }，同时只开一个裁剪器

function renderOcrQueue() {
  const q = $('#ocr-queue');
  if (!q) return;
  // 缩略图 + 「＋」添加框（半透明、带边框）；已有图才显示加号，点击继续拍照连拍
  q.innerHTML = ocrQueue.map((item, i) => `
    <div class="ocr-thumb" data-i="${i}" title="点击重新裁剪">
      <img src="${item.dataUrl}" alt="第${i + 1}页">
      <span class="ocr-thumb-page">${i + 1}</span>
      <button class="ocr-thumb-del" data-i="${i}" title="移除">×</button>
    </div>`).join('')
    + (ocrQueue.length ? `<div class="ocr-add" title="继续添加图片">＋</div>` : '');
  q.querySelectorAll('.ocr-thumb').forEach((t) => {
    const i = Number(t.dataset.i);
    t.querySelector('img').onclick = () => {
      openCropEditor(ocrQueue[i].dataUrl, {
        host: $('#essay-input'), // 会话校验锚点
        onDone: (dataUrl) => { ocrQueue[i] = { dataUrl }; renderOcrQueue(); },
      });
    };
    t.querySelector('.ocr-thumb-del').onclick = (e) => {
      e.stopPropagation();
      ocrQueue.splice(i, 1);
      renderOcrQueue();
    };
  });
  const add = q.querySelector('.ocr-add');
  if (add) add.onclick = () => { const b = $('#btn-ocr-cam'); if (b) b.click(); }; // 继续拍照
}

/** 逐张串行识别，多页按「【第N页】」拼接填入文本框；某页失败立即中断并提示。
 *  @returns {Promise<{ok:boolean, text?:string, failed?:string}>} 供「AI 批改」一键识别+批改流程使用 */
async function runOcrAll(subject) {
  if (!ocrQueue.length) { toast('请先拍照或上传照片'); return { ok: false, failed: '请先拍照或上传照片' }; }
  const ta0 = $('#essay-input'); // 识别期间视图可能切换，写入前校验节点身份
  const parts = [];
  let failed = null;
  for (let i = 0; i < ocrQueue.length; i++) {
    const status = $('#ocr-status');
    if (!status) { failed = '视图已切换，识别中止'; break; } // 识别中切题：安全退出
    status.innerHTML = `${ico('refresh', 14)} AI 识别第 ${i + 1}/${ocrQueue.length} 页…（约 5~20 秒）`;
    try {
      const r = await api('/api/ai/ocr', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ image: ocrQueue[i].dataUrl, subject }),
      });
      if (r.text) parts.push(r.text.trim());
      else { failed = `第 ${i + 1} 页：${r.notice || '识别失败'}`; break; }
    } catch (err) { failed = `第 ${i + 1} 页：${err.message}`; break; }
  }
  if (parts.length && ta0 && ta0.isConnected) { // 视图已切换则丢弃，防止跨题污染
    const joined = parts.length > 1
      ? parts.map((t, i) => `【第${i + 1}页】\n${t}`).join('\n\n')
      : parts[0];
    const existing = ta0.value.trim();
    ta0.value = existing ? `${existing}\n\n${joined}` : joined; // 手输+图片识别内容合并
  }
  const status = $('#ocr-status');
  if (status) {
    if (failed) {
      status.innerHTML = `${ico('alert', 14)} ${esc(failed)}${parts.length ? `（已识别前 ${parts.length} 页，可修改后批改）` : ''}`;
    } else {
      status.innerHTML = `${ico('checkCircle', 14)} 已识别，可修改后批改`;
      toast('识别完成');
    }
  }
  return failed ? { ok: false, failed } : { ok: true, text: ta0 && ta0.isConnected ? ta0.value : '' };
}

// ---------- 图片裁剪器（拍照/上传后先裁剪旋转，确认再入队） ----------
function openCropEditor(srcDataUrl, opts = {}) {
  const session = cropSession; // 记录当前会话代次
  const img = new Image();
  img.onload = () => {
    if (session !== cropSession) return;                    // 视图已切换则丢弃
    if (opts.host && !opts.host.isConnected) return;        // 宿主题卡片已离开 DOM 则丢弃
    // 超大图先缩放到最长边 ≤2048：Android WebView canvas 有尺寸/内存限制，
    // 相机原图（4000×3000+）直接建 canvas 会分配失败 → 裁剪框空白（透出背后页面）
    if (Math.max(img.naturalWidth, img.naturalHeight) > 2048) {
      const scale = 2048 / Math.max(img.naturalWidth, img.naturalHeight);
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(img.naturalWidth * scale));
      c.height = Math.max(1, Math.round(img.naturalHeight * scale));
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      const small = new Image();
      small.onload = () => { if (session === cropSession) buildCropEditor(small, opts); };
      small.onerror = () => toast('图片处理失败，请重试');
      small.src = c.toDataURL('image/jpeg', 0.9);
      return;
    }
    buildCropEditor(img, opts);
  };
  img.onerror = () => toast('图片无法解码（可能是 HEIC 格式），请转成 JPG/PNG 或截图后重试');
  img.src = srcDataUrl;
}

function closeCropEditor() {
  if (cropInstance) {
    const { overlay, ro } = cropInstance;
    if (ro) ro.disconnect();
    overlay.remove();
    cropInstance = null;
  }
}

function buildCropEditor(img, opts) {
  closeCropEditor(); // 清理旧实例
  const overlay = el('div', 'crop-overlay');
  overlay.innerHTML = `
    <div class="crop-head">
      <span class="crop-title">${ico('camera', 16)} 裁剪 / 旋转图片</span>
      <button id="crop-rot" type="button">${ico('refresh', 15)} 旋转 90°</button>
      <button id="crop-close" type="button" style="font-size:16px;padding:6px 11px" aria-label="关闭">✕</button>
    </div>
    <div class="crop-stage"><canvas id="crop-canvas"></canvas></div>
    <div class="crop-foot">
      <button class="crop-retake" id="crop-retake" type="button">${ico('camera', 15)} 重拍/重选</button>
      <button class="crop-cancel" id="crop-cancel" type="button">取消</button>
      <button class="crop-ok" id="crop-ok" type="button">${ico('checkCircle', 15)} 确认</button>
    </div>`;
  document.body.appendChild(overlay);
  try { const cb = overlay.querySelector('#cfg-custom'); if (cb) cb.checked = localStorage.getItem('paper_with_custom') === '1'; } catch { /* 忽略 */ }

  const canvas = overlay.querySelector('#crop-canvas');
  const ctx = canvas.getContext('2d');
  const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
  let rot = 0;          // 0/1/2/3（90° 步进）
  let rotCanvas = null; // 旋转后的原图画布（源坐标系，供输出裁剪）
  let crop = null;      // {x,y,w,h} 显示坐标
  let drag = null;      // {mode, dx/dy 或 anchorX/anchorY}
  let view = { x: 0, y: 0, w: 0, h: 0 }; // 图片在画布中的显示区域

  function renderRotated() {
    const swap = rot % 2 === 1;
    const w = swap ? img.height : img.width;
    const h = swap ? img.width : img.height;
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const g = c.getContext('2d');
    g.translate(w / 2, h / 2);
    g.rotate((rot % 4) * Math.PI / 2);
    g.drawImage(img, -img.width / 2, -img.height / 2);
    rotCanvas = c;
  }

  function layout() {
    const rect = canvas.parentElement.getBoundingClientRect();
    canvas.width = Math.max(10, Math.round(rect.width * dpr));
    canvas.height = Math.max(10, Math.round(rect.height * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const W = rect.width, H = rect.height;
    const scale = Math.min(W / rotCanvas.width, H / rotCanvas.height);
    const dispW = rotCanvas.width * scale, dispH = rotCanvas.height * scale;
    view = { x: (W - dispW) / 2, y: (H - dispH) / 2, w: dispW, h: dispH };
  }

  function resetCrop() {
    // 默认框四周内缩，让四角手柄离开屏幕边缘，方便手指操作
    const m = Math.min(40, Math.floor(view.w / 6), Math.floor(view.h / 6));
    crop = { x: view.x + m, y: view.y + m, w: Math.max(1, view.w - m * 2), h: Math.max(1, view.h - m * 2) };
  }

  function draw() {
    const W = canvas.width / dpr, H = canvas.height / dpr; // 逻辑尺寸（避免与 setTransform 混用物理像素）
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = '#0a0c12';
    ctx.fillRect(0, 0, W, H);
    try {
      ctx.drawImage(rotCanvas, view.x, view.y, view.w, view.h);
    } catch (err) {
      // 图片绘制失败（内存不足等）：保持深色底，绝不让裁剪框透出页面
      console.error('[crop] drawImage 失败:', err);
      ctx.fillStyle = '#3a3f4a';
      ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = '#fff';
      ctx.font = '14px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('图片加载失败，请重试', W / 2, H / 2);
    }
    // 裁剪框外遮罩：evenodd 路径填充——全屏矩形 + 裁剪区矩形，只填充裁剪区外；
    // 裁剪区保留照片（不能用 clearRect 挖空，否则会透出 overlay 背后的页面）
    ctx.fillStyle = 'rgba(0,0,0,.28)';
    ctx.beginPath();
    ctx.rect(0, 0, W, H);
    ctx.rect(crop.x, crop.y, crop.w, crop.h);
    ctx.fill('evenodd');
    // 边框 + 九宫格参考线
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(crop.x, crop.y, crop.w, crop.h);
    ctx.globalAlpha = 0.5;
    ctx.beginPath();
    for (let i = 1; i <= 2; i++) {
      const gx = crop.x + (crop.w * i) / 3;
      const gy = crop.y + (crop.h * i) / 3;
      ctx.moveTo(gx, crop.y); ctx.lineTo(gx, crop.y + crop.h);
      ctx.moveTo(crop.x, gy); ctx.lineTo(crop.x + crop.w, gy);
    }
    ctx.stroke();
    ctx.globalAlpha = 1;
    // 四角手柄（加大 + 深色描边，浅色图片上也清晰）
    ctx.fillStyle = '#fff';
    ctx.strokeStyle = 'rgba(0,0,0,.45)';
    ctx.lineWidth = 2;
    for (const [hx, hy] of [[crop.x, crop.y], [crop.x + crop.w, crop.y], [crop.x, crop.y + crop.h], [crop.x + crop.w, crop.y + crop.h]]) {
      ctx.beginPath();
      ctx.arc(hx, hy, 10, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
  }

  function hitTest(px, py) {
    const m = 20;
    const { x, y, w, h } = crop;
    if (px >= x - m && px <= x + m && py >= y - m && py <= y + m) return 'nw';
    if (px >= x + w - m && px <= x + w + m && py >= y - m && py <= y + m) return 'ne';
    if (px >= x - m && px <= x + m && py >= y + h - m && py <= y + h + m) return 'sw';
    if (px >= x + w - m && px <= x + w + m && py >= y + h - m && py <= y + h + m) return 'se';
    if (px >= x && px <= x + w && py >= y && py <= y + h) return 'move';
    return 'new';
  }

  function onPointerDown(e) {
    const rect = canvas.getBoundingClientRect();
    const px = e.clientX - rect.left, py = e.clientY - rect.top;
    const mode = hitTest(px, py);
    if (mode === 'new') {
      // 框外按下：以按下点为起点拉新框
      crop = { x: px, y: py, w: 0, h: 0 };
      drag = { mode: 'se', anchorX: px, anchorY: py };
    } else if (mode === 'move') {
      drag = { mode: 'move', dx: crop.x - px, dy: crop.y - py };
    } else {
      const anchorX = mode.includes('w') ? crop.x + crop.w : crop.x;
      const anchorY = mode.includes('n') ? crop.y + crop.h : crop.y;
      drag = { mode, anchorX, anchorY };
    }
    canvas.setPointerCapture(e.pointerId);
    e.preventDefault();
  }

  function onPointerMove(e) {
    if (!drag) return;
    const rect = canvas.getBoundingClientRect();
    const px = e.clientX - rect.left, py = e.clientY - rect.top;
    if (drag.mode === 'move') {
      const r = CropMath.moveRect(px + drag.dx, py + drag.dy, crop, view);
      crop.x = r.x; crop.y = r.y;
    } else {
      crop = CropMath.resizeRect(px, py, drag.anchorX, drag.anchorY, view);
    }
    draw();
  }

  function onPointerUp() { drag = null; }

  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('pointercancel', onPointerUp);

  // 旋转 90°：重建旋转画布并重置裁剪框为全图
  overlay.querySelector('#crop-rot').onclick = () => {
    rot = (rot + 1) % 4;
    renderRotated();
    layout();
    resetCrop();
    draw();
  };
  // 重拍/重选：关闭裁剪器并重新触发本次图片入口（拍照或相册）
  overlay.querySelector('#crop-retake').onclick = () => {
    closeCropEditor();
    if (opts.onRetake) { opts.onRetake(); return; } // 自定义重拍（如 Capacitor 原生相机）
    if (opts.retakeInput && opts.retakeInput.isConnected) opts.retakeInput.click();
  };
  overlay.querySelector('#crop-cancel').onclick = () => { closeCropEditor(); if (opts.onCancel) opts.onCancel(); };
  overlay.querySelector('#crop-close').onclick = () => { closeCropEditor(); if (opts.onCancel) opts.onCancel(); };
  // 确认：显示坐标换算回原图坐标，先裁后压输出 ≤1600px JPEG
  overlay.querySelector('#crop-ok').onclick = () => {
    const o = CropMath.calcCropOutput(rotCanvas.width, rotCanvas.height, crop, view);
    const out = document.createElement('canvas');
    out.width = o.outW; out.height = o.outH;
    out.getContext('2d').drawImage(rotCanvas, o.sx, o.sy, o.sw, o.sh, 0, 0, o.outW, o.outH);
    const dataUrl = out.toDataURL('image/jpeg', 0.85);
    closeCropEditor();
    if (opts.onDone) opts.onDone(dataUrl);
  };

  // 初始化渲染：任何一步失败（超大图 canvas 内存不足等）都关闭裁剪器并提示，
  // 绝不能留下半透明 overlay 透出背后页面（用户曾反馈“裁剪框内是手机屏幕内容”即此现象）
  try {
    renderRotated();
    layout();
    resetCrop();
    draw();
  } catch (err) {
    console.error('[crop] 初始化渲染失败:', err);
    overlay.remove(); // 直接移除 overlay：此时 cropInstance 可能尚未赋值，closeCropEditor 无法清理
    closeCropEditor(); // 兜底清理已注册实例（ResizeObserver 等）
    toast('图片过大，无法裁剪，请重试或换一张图');
    if (opts.onCancel) opts.onCancel();
    return;
  }

  // 容器尺寸变化（地址栏收展/旋转屏幕）：重算布局并按相对位置保持裁剪框
  const ro = new ResizeObserver(() => {
    if (!overlay.isConnected) return;
    const oldView = view;
    layout();
    if (crop && oldView.w > 0 && oldView.h > 0) {
      const rx = (crop.x - oldView.x) / oldView.w;
      const ry = (crop.y - oldView.y) / oldView.h;
      const rw = crop.w / oldView.w;
      const rh = crop.h / oldView.h;
      crop = { x: view.x + rx * view.w, y: view.y + ry * view.h, w: rw * view.w, h: rh * view.h };
    } else resetCrop();
    draw();
  });
  ro.observe(canvas.parentElement);
  cropInstance = { overlay, ro };
}

// ---------- AI 解析本题 ----------
/** 变式训练：同考点改数字/条件出 3 题，直接进答题器 */
async function variantTrain(q) {
  const qid = String(q.id || q.questionId || '');
  toast('正在生成变式（约 5-15 秒）…');
  try {
    const r = await api('/api/ai/variant', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        questionId: qid,
        count: 3,
        questionData: {
          content: q.content || q.prompt || '',
          options: q.options || [],
          answer: q.answer || '',
          chapter: q.chapter || '',
        },
      }),
    });
    if (!r || !r.ok || !(r.questions || []).length) { toast((r && r.notice) || '生成失败'); return; }
    const st = Date.now();
    const qs = r.questions.map((x, i) => ({
      id: `v-${st}-${i}`,
      questionId: `v-${st}-${i}`,
      content: x.prompt,
      options: x.options,
      answer: x.answer,
      answerIndex: x.answer_index,
      analysis: x.analysis,
      chapter: q.chapter || '变式训练',
      type: 1,
    }));
    toast(r.cached ? '已用缓存变式题' : `已生成 ${qs.length} 道变式题`);
    enterQuiz(qs, q.subject || '公务员·行测', 'chapter', q.chapter || '变式训练', null, null, false);
  } catch (e) {
    toast('变式生成失败：' + e.message);
  }
}

async function explainQuestion(q, selected, correct, box, opts = {}) {
  if (QUIZ_STRICT) { toast('全真模考中不能看解析，交卷后再复盘'); return; }
  const brief = opts.brief === true;
  const btn = $('#btn-ai-explain-fb') || $('#btn-ai-explain') || (box && box.querySelector('[id^="btn-ai-explain"]'));
  const result = box.querySelector('#ai-explain-result');
  if (!btn) return;
  btn.disabled = true;
  btn.innerHTML = `${ico('sparkles', 15)} AI 解析中…（约 5~15 秒）`;
  result.style.display = 'block';
  result.innerHTML = '<div class="spinner" style="width:20px;height:20px"></div>';
  try {
    let sbox = null;
    const r = await apiStream('/api/ai/explain', (() => {
      const b = { questionId: q.id, selected, correct, brief };
      if (q.type === 'custom' && (q.id || '').startsWith('custom-')) {
        b.questionData = {
          content: q.content || q.prompt || '',
          material: q.material || '',
          options: q.options || [],
          answer: q.answer || '',
          answerIndex: q.answerIndex != null ? q.answerIndex : -1,
        };
      }
      return b;
    })(), (acc) => {
      if (!result.isConnected) return;
      if (!sbox) {
        result.innerHTML = `<div class="ab-title">${ico('sparkles', 15)} AI 解析 <span style="color:var(--muted);font-size:11px">（生成中…）</span></div><div class="ab-stream" style="white-space:pre-wrap;font-size:14px;line-height:1.8"></div>`;
        sbox = result.querySelector('.ab-stream');
      }
      if (sbox) sbox.textContent = acc;
    });
    if (r.content) {
      let html = `<div class="ab-title">${ico('sparkles', 15)} AI 解析${r.cached ? ' <span style="color:var(--muted);font-size:11px">（缓存）</span>' : ''}</div>`;
      if (r.imageNote) {
        html += `<details style="margin-bottom:8px"><summary style="font-size:13px;color:var(--muted);cursor:pointer">${ico('camera', 13)} 查看 AI 识图转写（含图题）</summary><div style="white-space:pre-wrap;font-size:12.5px;line-height:1.7;color:var(--muted);margin-top:6px;background:var(--bg);padding:8px;border-radius:8px">${esc(r.imageNote.replace(/^【图片转写（AI 识图）】\s*/, ''))}</div></details>`;
      }
      html += `<div style="white-space:pre-wrap;font-size:14px;line-height:1.8">${esc(mtx(r.content))}</div>`;
      if (brief && box) {
        const resBox = box.querySelector('#ai-explain-result-fb') || result;
        try {
          const more = document.createElement('button');
          more.className = 'btn btn-ghost btn-block';
          more.style.marginTop = '8px';
          more.textContent = '看详细版（更长，消耗更多 token）';
          more.onclick = () => explainQuestion(q, selected, correct, box, { brief: false });
          resBox.appendChild(more);
        } catch { /* 忽略 */ }
      }      result.innerHTML = html;
    } else {
      result.innerHTML = `<div class="ab-title" style="color:var(--red)">${ico('alert', 15)} ${esc(r.notice || r.error || '解析失败')}</div>`;
    }
  } catch (e) {
    result.innerHTML = `<div class="ab-title" style="color:var(--red)">${ico('xCircle', 15)} ${esc(e.message)}</div>`;
  }
  btn.disabled = false;
  btn.innerHTML = `${ico('sparkles', 15)} AI 解析本题（解析考点/错项/技巧）`;
}

// ---------- 结果页 ----------
function renderResult() {
  closeImageOverlays(); // 交卷进结果页时关闭全屏查看器/材料页
  if (store.state.mode === 'single') {
    // 单题重练完成：清掉导航栈里的 single + 来源层（wrong/fav），避免残留污染后续导航
    const stack = store.navStack;
    stack.pop();
    stack.pop();
  }
  setView('practice');
  $('#app-title').innerHTML = `练习完成 ${ico('trophy', 20)}`;
  const view = $('#view');
  const done = store.wrong.filter((w) => w.time > (Date.now() - 3600 * 1000 * 24)).length;
  view.innerHTML = `
    <div class="card" style="text-align:center;padding:30px 16px">
      <div style="font-size:44px;margin-bottom:10px">${ico('trophy', 44)}</div>
      <h2>练习完成！</h2>
      <div class="li-sub" style="margin-top:6px">共 ${store.state.questions.length} 题</div>
      <div style="margin-top:16px">
        <button class="btn btn-primary btn-block" id="again">${ico('repeat', 15)} 再来一组</button>
        <button class="btn btn-ghost btn-block" style="margin-top:10px" id="home">${ico('home', 15)} 返回首页</button>
        <button class="btn btn-ghost btn-block" style="margin-top:10px" id="wrong">${ico('bookX', 15)} 查看错题本</button>
      </div>
    </div>`;
  $('#again').onclick = () => renderPractice(store.state.subject, store.state.chapter, null, store.state.mock);
  $('#home').onclick = () => renderHome();
  $('#wrong').onclick = () => renderWrong();
}

// ---------- 错题本（服务端同步，跨设备） ----------
// 错题本分页状态
const WRONG_PAGE = 50;
// 错题本/收藏/笔记 共用：5 大模块 tab（默认行测）；子模块 = 章节树大模块；自定义题库不分子模块直接列题
const MODULE_TABS = [
  { key: '公务员·行测', name: '行测' },
  { key: '事业编·职测', name: '职测' },
  { key: '公务员·申论', name: '申论' },
  { key: '事业编·综应', name: '综应' },
  { key: 'custom', name: '自定义题库' },
];
const DEFAULT_MODULE_TAB = '公务员·行测';
const moduleTabName = (key) => (MODULE_TABS.find((t) => t.key === key) || {}).name || '未分类';
let wState = { total: 0, offset: 0, tab: DEFAULT_MODULE_TAB };
let wrongSort = 'latest';
let wrongSource = 'all'; // 'all' | 'ai'（错题来源筛选）

/** 三模块共用：大模块 tab 栏（点击切换，inline 重渲染当前视图） */
function moduleTabsEl(activeKey, onPick) {
  const tabs = el('div', 'mock-tabs');
  for (const t of MODULE_TABS) {
    const btn = el('button', `mock-tab${t.key === activeKey ? ' active' : ''}`, t.name);
    btn.onclick = () => onPick(t.key);
    tabs.appendChild(btn);
  }
  return tabs;
}

/** 三模块共用：子模块列表（首行「全部」+ 各子模块行，点击回调接收 {key,name}） */
function moduleSubsEl(group, onPick) {
  const listEl = el('div');
  const mk = (key, name, count, tint, ic) => {
    const item = el('div', 'list-item', `
      <span class="li-icon ${tint}">${ico(ic, 18)}</span>
      <div class="li-main">
        <div class="li-title">${esc(name)}</div>
        <div class="li-sub">${count} 题</div>
      </div>
      <span class="li-arrow">›</span>`);
    item.onclick = () => onPick(key, name);
    listEl.appendChild(item);
  };
  if (group.count > 0) mk('', '全部', group.count, 'tint-blue', 'layers');
  for (const s of group.subs || []) mk(s.key, s.name, s.count, 'tint-green', 'folder');
  return listEl;
}

/** 三模块共用：一键整理（确认 → 调 /api/organize → 结果明细 → 刷新） */
function organizeModule(target, refresh) {
  const overlay = customSheet(`
    <div class="sheet-head">
      <b>${ico('folderTree', 15)} 一键整理</b>
      <span style="color:var(--text-3);font-size:12px">历史未分类题目自动归类</span>
      <button class="sheet-close">✕</button>
    </div>
    <div style="padding:14px 16px 0;font-size:14px;line-height:1.8;color:var(--text-2)">
      系统将按题目的<b>真实来源</b>重新归类：行测 / 职测 / 申论 / 综应 / 自定义题库，并按章节自动归入对应子模块。<br>
      题库中已移除、无法识别的题目保留在「未分类」。
      <span style="color:var(--text-3);font-size:12px">可重复执行，不会删除任何记录。</span>
    </div>
    <div class="action-row">
      <button class="btn btn-ghost" id="org-cancel">取消</button>
      <button class="btn btn-primary" id="org-go">${ico('sliders', 14)} 开始整理</button>
    </div>`);
  overlay.querySelector('.sheet-close').onclick = () => overlay.remove();
  overlay.querySelector('#org-cancel').onclick = () => overlay.remove();
  overlay.querySelector('#org-go').onclick = async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = '整理中…';
    try {
      const data = await api('/api/organize', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ target }) });
      const groups = Array.isArray(data.groups) ? data.groups : [];
      const lines = groups.map((g) => `<div style="display:flex;justify-content:space-between;padding:6px 0;border-bottom:1px dashed var(--line,#e3e8ef)"><span>${esc(g.name)}</span><b>${g.count} 条</b></div>`).join('');
      overlay.innerHTML = `<div class="sheet">
        <div class="sheet-head"><b>${ico('checkCircle', 18)} 整理完成</b><button class="sheet-close">✕</button></div>
        <div style="padding:14px 16px">
          <div style="margin-bottom:10px">共 ${data.total ?? 0} 条，本次重新归类 <b>${data.fixed ?? 0}</b> 条：</div>
          ${lines || '<div class="li-tip">没有可整理的题目</div>'}
        </div>
        <div class="action-row"><button class="btn btn-primary btn-block" id="org-done">完成</button></div>
      </div>`;
      overlay.querySelector('.sheet-close').onclick = () => overlay.remove();
      overlay.querySelector('#org-done').onclick = () => { overlay.remove(); if (refresh) refresh(); };
    } catch (err) {
      btn.disabled = false;
      btn.innerHTML = `${ico('sliders', 14)} 开始整理`;
      toast('整理失败：' + err.message);
    }
  };
}

async function renderWrong() {
  // 压一层到导航栈：自定义题库 tab / 子模块列表返回时能回到错题本（否则直接跳首页）
  if (!store.navStack.length || store.navStack[store.navStack.length - 1].name !== 'wrong') store.navStack.push({ name: 'wrong' });
  setView('wrong');
  $('#app-title').textContent = '错题本';
  [...document.querySelectorAll('#topbar-right > *:not(#btn-theme)')].forEach(n => n.remove());
  const view = $('#view');
  view.innerHTML = '<div class="spinner"></div>';
  wState.tab = wState.tab || DEFAULT_MODULE_TAB;
  await renderWrongTab(view);
}

/** 错题本 tab 页：大模块统计卡 + 子模块列表（custom tab 直接列题） */
async function renderWrongTab(view) {
  const tab = wState.tab;
  view.innerHTML = '';
  view.appendChild(moduleTabsEl(tab, (key) => { wState.tab = key; renderWrongTab(view); }));
  // 自定义题库 tab：先压一层「错题本」到导航栈，否则返回键会直接跳首页（退不出来）
  if (tab === 'custom') {
    store.navStack.push({ name: 'wrong' });
    await renderWrongList('custom', '', '自定义题库', true);
    return;
  }
  // 并行预取：四象限 + 错因（串行会多等一轮 RTT）
  const [__qd, __rs] = await Promise.all([
    api('/api/records/quadrant').catch(() => null),
    api('/api/records/reasons').catch(() => null),
  ]);
  try {
    const qd = __qd;
    if (qd && qd.total > 0) {
      const card = el('div', 'card');
      const cell = (label, val, hint, cls) => `<div style="flex:1 1 45%;background:var(--bg-soft);border-radius:8px;padding:8px 10px">
        <div style="font-size:20px;font-weight:800;color:${cls}">${val}</div>
        <div style="font-size:12px">${label}</div>
        <div class="muted" style="font-size:11px">${hint}</div></div>`;
      card.innerHTML = `<h3>${ico('target', 15)} 速度 · 正确率（${qd.total} 次作答，快 = 90 秒内）</h3>
        <div style="display:flex;flex-wrap:wrap;gap:8px;margin:8px 0">
          ${cell('快 · 对', qd.fastRight, '状态最好', 'var(--green)')}
          ${cell('快 · 错', qd.fastWrong, '粗心/看错题', 'var(--red)')}
          ${cell('慢 · 对', qd.slowRight, '会但慢，缺速度', '#d98b00')}
          ${cell('慢 · 错', qd.slowWrong, '方法不熟，先补知识点', 'var(--red)')}
        </div>
        <div class="muted" style="font-size:12.5px">${esc(qd.advice || '')}</div>`;
      view.appendChild(card);
    }
  } catch { /* 四象限失败不影响列表 */ }
  // 归因统计（计算错/看错题/不会/蒙的）+ 卡点入口
  try {
    const rs = __rs;
    const list = (rs && rs.reasons) || [];
    const total = list.reduce((s, x) => s + x.n, 0);
    if (total) {
      const card = el('div', 'card');
      card.innerHTML = `<h3>${ico('chart', 15)} 错因分布（${total} 条错题）</h3>
        <div style="display:flex;flex-wrap:wrap;gap:8px;margin:8px 0">
          ${list.map((x) => `<span class="chip">${esc(x.reason)}<b class="qty-n">${x.n}</b></span>`).join('')}
        </div>
        <div class="muted" style="font-size:12px">答错时会让你选原因：知识盲点 / 方法不会 / 审题错 / 计算错 / 时间不够 / 粗心。标得越多，错因复盘越准。</div>
        <div class="sl-row" style="margin-top:8px">
          <button class="btn btn-ghost btn-sm" id="wrong-slow">${ico('clock', 14)} 卡点题（单题超 3 分钟：${rs.slow || 0} 条）</button>
        </div>`;
      view.appendChild(card);
      const sb = card.querySelector('#wrong-slow');
      if (sb) sb.onclick = async () => {
        try {
          const r = await api('/api/records/slow?minMs=180000&limit=30');
          const rows = (r && r.list) || [];
          if (!rows.length) { toast('还没有超过 3 分钟的卡点记录（后面做题会累积）'); return; }
          const sheet = el('div', 'sheet-overlay');
          sheet.innerHTML = `<div class="sheet"><div class="sheet-head"><b>卡点题 Top ${rows.length}</b><button class="sheet-close">✕</button></div>
            <div style="max-height:60vh;overflow:auto;font-size:12.5px;line-height:1.9">
              ${rows.map((x) => `<div style="border-bottom:1px solid var(--border);padding:6px 0">
                <b>${esc(String(x.chapter || '未分类'))}</b> · ${Math.round(x.costMs / 1000)} 秒 · ${x.correct ? '对' : '错'}<br>
                <span class="muted">${esc(String(x.questionId))}</span>
              </div>`).join('')}
            </div></div>`;
          document.body.appendChild(sheet);
          sheet.querySelector('.sheet-close').onclick = () => sheet.remove();
          sheet.addEventListener('click', (e) => { if (e.target === sheet) sheet.remove(); });
        } catch (e) { toast('加载失败：' + e.message); }
      };
    }
  } catch { /* 统计失败不影响列表 */ }
  let groups = [];
  try {
    const data = await api('/api/records/wrong/groups');
    groups = Array.isArray(data) ? data : (data.list || []);
  } catch (e) {
    view.innerHTML = `<div class="empty">加载失败：${esc(e.message)}</div>`;
    return;
  }
  // 未分类错题入口：把「未分类」也做成可点 tab（AI 新题 / 历史遗留），否则这些错题看不到
  const __unc = groups.find((x) => x.key === '' && x.count > 0);
  const __tabBar = view.querySelector('.mock-tabs');
  if (__unc && __tabBar) {
    const __ub = el('button', 'mock-tab' + (tab === '' ? ' active' : ''), `未分类 ${__unc.count}`);
    __ub.onclick = () => { wState.tab = ''; renderWrongTab(view); };
    __tabBar.appendChild(__ub);
  }
  const name = moduleTabName(tab);
  const g = groups.find((x) => x.key === tab) || { key: tab, name, count: 0, subs: [] };
  const card = el('div', 'card', `<h3>${esc(name)}错题共 ${g.count} 条</h3>
    <button class="btn btn-primary btn-block" id="wrong-random">${ico('play', 15)} 随机练习（从${esc(name)}错题抽 10-15 题）</button>
    <button class="btn btn-ghost btn-block" id="wrong-export">${ico('fileText', 15)} 导出错题卷 Word（含答案与解析）</button>
    <button class="btn btn-ghost btn-block" id="wrong-organize">${ico('folderTree', 15)} 一键整理（自动归类历史未分类错题）</button>
    <button class="btn btn-danger btn-block" id="clear-wrong">${ico('trash', 15)} 清空${esc(name)}错题</button>
    <div class="li-tip">${ico('lightbulb', 13)} 点击子模块查看对应错题，点击错题可直接重做</div>`);
  view.appendChild(card);
  $('#wrong-random').onclick = () => startWrongRandom(tab, '');
  $('#wrong-export').onclick = () => exportWrongDocx(tab, '');
  $('#wrong-organize').onclick = () => organizeModule('wrong', () => renderWrongTab(view));
  $('#clear-wrong').onclick = () => clearWrongGroup(tab, name, () => renderWrongTab(view));
  if (!g.subs.length && g.count === 0) {
    view.appendChild(el('div', 'empty', `<span class="empty-ico">${ico('bookX', 40)}</span>暂无${esc(name)}错题<br>刷题做错的题目会自动收录到这里`));
    return;
  }
  view.appendChild(moduleSubsEl(g, (subKey, subName) => renderWrongList(tab, subKey, subName, false)));
}

/** 清空某大模块错题（确认弹窗） */
function clearWrongGroup(groupKey, name, after) {
  const overlay = customSheet(`
    <div class="sheet-head"><b>${ico('xCircle', 16)} 清空${esc(name)}错题？</b><button class="sheet-close">✕</button></div>
    <div style="padding:14px 16px;font-size:14px;line-height:1.8;color:var(--text-2)">将从错题本移除「${esc(name)}」的全部错题记录（不影响做题历史与统计）。</div>
    <div class="action-row">
      <button class="btn btn-ghost" id="cw-cancel">取消</button>
      <button class="btn btn-danger" id="cw-go">${ico('trash', 14)} 确认清空</button>
    </div>`);
  overlay.querySelector('.sheet-close').onclick = () => overlay.remove();
  overlay.querySelector('#cw-cancel').onclick = () => overlay.remove();
  overlay.querySelector('#cw-go').onclick = async () => {
    await api('/api/records/wrong', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ group: groupKey }) }).catch(() => {});
    store.wrong = []; saveWrong();
    overlay.remove();
    if (after) after();
  };
}

/** 错题子模块题目列表页（group/sub 过滤 + 分页；skipNav 时 inline 渲染不压导航栈） */
async function renderWrongList(groupKey, subKey, subName, skipNav) {
  if (!skipNav) {
    if (!store.navStack.length || store.navStack[store.navStack.length - 1].name !== 'wrong') store.navStack.push({ name: 'wrong' });
    store.navStack.push({ name: 'wrong-list', groupKey, subKey, subName });
  }
  $('#app-title').textContent = `错题本 · ${subName}`;
  const view = $('#view');
  view.innerHTML = '<div class="spinner"></div>';
  wState = { total: 0, offset: 0, tab: wState.tab || DEFAULT_MODULE_TAB };
  const q = `group=${encodeURIComponent(groupKey)}&sub=${encodeURIComponent(subKey)}`;
  const loadPage = async (offset) => api(`/api/records/wrong?limit=${WRONG_PAGE}&offset=${offset}&${q}&sort=${wrongSort}&source=${wrongSource}`);
  try {
    const data = await loadPage(0);
    const list = Array.isArray(data) ? data : (data.list || []);
    wState.total = Array.isArray(data) ? list.length : (data.total ?? list.length);
    wState.offset = list.length;
    if (wrongSort === 'due') {
      const dk = (w) => { try { const di = srsDueInfo(w.questionId); if (!di.due) return 100 + (Number(di.days) || 0); return di.overdue > 0 ? -di.overdue : 0; } catch { return 999; } };
      list.sort((a, b) => dk(a) - dk(b));
    }
    if (!list.length) {
      view.innerHTML = `<div class="empty"><span class="empty-ico">${ico('bookX', 40)}</span>${wrongSource === 'ai' ? '该子模块暂无 AI 题错题' : '该子模块暂无错题'}</div>`;
      return;
    }
    view.innerHTML = '';
    const card = el('div', 'card');
    card.innerHTML = `<div class="wrong-head"><h3 style="margin:0">${esc(subName)} · 错题 ${wState.total} 条</h3><button class="btn btn-ghost btn-sm" id="wrong-sort">${wrongSort === 'count' ? '按错次 ↓' : wrongSort === 'due' ? '按到期 ↑' : '按最新 ↓'}</button></div>
      <button class="btn btn-primary btn-block" id="wrong-random">${ico('play', 15)} 随机练习（从错题抽 10-15 题）</button>
      <button class="btn btn-ghost btn-block" id="wrong-export">${ico('fileText', 15)} 导出错题卷 Word（含答案与解析）</button>
      ${wrongSource === 'ai' ? `<button class="btn btn-primary btn-block" id="wrong-ai-similar">${ico('sparkles', 15)} 针对这些 AI 错题再出同类题</button>` : ''}
      <div style="display:flex;gap:8px;margin-top:8px">
        <button class="btn btn-sm ${wrongSource === 'all' ? 'btn-primary' : 'btn-ghost'}" id="wrong-src-all" style="flex:1">全部错题</button>
        <button class="btn btn-sm ${wrongSource === 'ai' ? 'btn-primary' : 'btn-ghost'}" id="wrong-src-ai" style="flex:1">仅 AI 题</button>
      </div>
      <div class="li-tip">${ico('lightbulb', 13)} 点击任意错题可直接重做该题${wrongSort === 'count' ? ' · 当前按错误次数排序' : wrongSort === 'due' ? ' · 按 FSRS 到期排序（逾期久的在前）' : ''}${wrongSource === 'ai' ? ' · 仅看 AI 题' : ''}</div>`;
    view.appendChild(card);
    $('#wrong-random').onclick = () => startWrongRandom(groupKey, subKey);
    const wx = $('#wrong-export'); if (wx) wx.onclick = () => exportWrongDocx(groupKey, subKey);
    const wsort = $('#wrong-sort'); if (wsort) wsort.onclick = () => { wrongSort = wrongSort === 'latest' ? 'count' : wrongSort === 'count' ? 'due' : 'latest'; renderWrongList(groupKey, subKey, subName, true); };
    const wsa = $('#wrong-src-all'); if (wsa) wsa.onclick = () => { wrongSource = 'all'; renderWrongList(groupKey, subKey, subName, true); };
    const wsi = $('#wrong-src-ai'); if (wsi) wsi.onclick = () => { wrongSource = 'ai'; renderWrongList(groupKey, subKey, subName, true); };
    const wsim = $('#wrong-ai-similar');
    if (wsim) wsim.onclick = async () => {
      const ids = (list || []).map((w2) => String(w2.questionId || '')).filter((x) => x.startsWith('aipt-')).slice(0, 8);
      if (!ids.length) { toast('当前列表没有可用的 AI 错题（aipt- 题）'); return; }
      wsim.disabled = true; const oldHtml = wsim.innerHTML; wsim.textContent = 'AI 正在出同类题…（约 30-60 秒）';
      try {
        const rr = await api('/api/ai/similar-drill', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids, n: 3 }) });
        if (!rr || !rr.ok) { toast((rr && rr.notice) || 'AI 出题失败'); wsim.disabled = false; wsim.innerHTML = oldHtml; return; }
        const qs2 = aiPointToQuizQuestions(rr.questions || [], rr.point || '');
        if (!qs2.length) { toast('AI 返回的题目为空'); wsim.disabled = false; wsim.innerHTML = oldHtml; return; }
        store.navStack.push({ name: 'wrong-list', groupKey, subKey, subName });
        enterQuiz(qs2, '公务员·行测', 'chapter', 'AI 同类题：' + (rr.point || ''), null, null, false);
        const tt = $('#app-title'); if (tt) tt.textContent = 'AI 同类题 · ' + (rr.point || '');
        toast('已出 ' + qs2.length + ' 道同类题 · 已存入「我的 AI 题」');
      } catch (e) { toast('AI 出题失败：' + e.message); wsim.disabled = false; wsim.innerHTML = oldHtml; }
    };
    const listEl = el('div');
    for (const w of list) {
      listEl.appendChild(wrongItemEl(w, () => openQuestionBatch('wrong', w.questionId, groupKey, subKey, subName), async (w2) => {
        // 单条移出错题本（两端都按 questionId 删除错题记录）
        await api('/api/records/wrong', {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ questionId: w2.questionId }),
        }).catch(() => {});
        store.wrong = store.wrong.filter((x) => x.id !== w2.questionId && x.id !== w2.id);
        saveWrong();
        toast('已移出错题本');
        renderWrongList(groupKey, subKey, subName, true);
      }));
    }
    view.appendChild(listEl);
    appendWrongMore(view, listEl, loadPage, 'wrong', groupKey, subKey, subName);
  } catch (e) {
    view.innerHTML = `<div class="empty">加载失败：${esc(e.message)}</div>`;
  }
}

function wrongItemEl(w, onClick, onRemove) {
  let dueTxt = '';
  try { const di = srsDueInfo(w.questionId); dueTxt = di.due ? (di.fresh ? ' · 待复习' : (di.overdue > 0 ? ' · 已逾期 ' + di.overdue + ' 天' : ' · 今日到期')) : (' · ' + di.days + ' 天后复习'); } catch { /* ignore */ }
  const item = el('div', `list-item${w.available === false ? ' is-disabled' : ''}`, `
    <span class="li-icon tint-red">${ico('xCircle', 18)}</span>
    <div class="li-main">
      <div class="li-title">${w.available === false ? `${esc(w.content || '（题目已移除）')} <span class="li-badge">已移除</span>` : esc(w.content || '（无题干）')}${/^(aipt-|aid-)/.test(String(w.questionId || '')) ? ' <span class="li-badge" style="background:var(--primary-soft);color:var(--primary)">AI 题</span>' : ''}</div>
      <div class="li-sub">${(w.wrongCount || 1) > 1 ? `错 ${w.wrongCount} 次 · ` : ''}你的答案 ${esc(w.myAnswer || '-')} · ${esc(w.subject || '')} ${esc(w.chapter || '')}${w.okDays ? ` · 已订正 ${w.okDays}/3 次` : ''}${dueTxt}</div>
    </div>
    <span class="li-del" title="移出错题本">${ico('trash', 15)}</span>
    <span class="li-arrow">›</span>
  `);
  const delBtn = item.querySelector('.li-del');
  delBtn.onclick = (e) => {
    e.stopPropagation();
    if (onRemove) onRemove(w);
  };
  if (w.available === false) {
    // 历史遗留：题库中已不存在的题不可重做（点击提示），但仍可移除
    item.classList.add('li-disabled');
    item.onclick = () => toast('该题已从题库移除，无法重做');
  } else {
    item.onclick = onClick;
  }
  return item;
}

// "加载更多"按钮：分页拉取后续错题（loadPage 由调用方闭包携带 group/sub 过滤参数）
function appendWrongMore(view, listEl, loadPage, batchType, groupKey, subKey, subName) {
  if (wState.offset >= wState.total) return;
  const more = el('button', 'btn btn-ghost btn-block', `加载更多（已显示 ${wState.offset} / ${wState.total} 条）`);
  more.onclick = async () => {
    more.disabled = true;
    more.textContent = '加载中…';
    try {
      const data = await loadPage(wState.offset);
      const moreList = Array.isArray(data) ? data : (data.list || []);
      wState.total = Array.isArray(data) ? moreList.length : (data.total ?? wState.total);
      wState.offset += moreList.length;
      for (const w of moreList) listEl.appendChild(wrongItemEl(w, () => openQuestionBatch(batchType, w.questionId, groupKey, subKey, subName), async (w2) => {
        await api('/api/records/wrong', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ questionId: w2.questionId }) }).catch(() => {});
        toast('已移出错题本');
        renderWrongList(groupKey, subKey, subName, true);
      }));
      if (wState.offset >= wState.total) more.remove();
      else { more.disabled = false; more.textContent = `加载更多（已显示 ${wState.offset} / ${wState.total} 条）`; }
    } catch (e) {
      more.disabled = false;
      more.textContent = `加载失败，点此重试`;
    }
  };
  view.appendChild(more);
}

// ---------- 错题随机练习：从当前模块错题随机抽 10-15 题组一套练习 ----------
async function startWrongRandom(groupKey, subKey) {
  const toastBtn = $('#wrong-random');
  const toastBtnHtml = toastBtn ? toastBtn.innerHTML : '';
  if (toastBtn) { toastBtn.disabled = true; toastBtn.textContent = '抽取中…'; }
  try {
    // 分页拉全当前大模块/子模块错题 id（available 题）
    const ids = [];
    let offset = 0;
    for (;;) {
      const q = `group=${encodeURIComponent(groupKey || '')}&sub=${encodeURIComponent(subKey || '')}`;
      const data = await api(`/api/records/wrong?limit=${WRONG_PAGE}&offset=${offset}&${q}`);
      const list = Array.isArray(data) ? data : (data.list || []);
      for (const w of list) if (w.available !== false && w.questionId != null) ids.push(w.questionId);
      const total = Array.isArray(data) ? list.length : (data.total ?? list.length);
      offset += list.length;
      if (offset >= total || !list.length) break;
    }
    if (!ids.length) { toast('当前模块暂无错题可练'); return; }
    // 随机抽 10-15 道（不足则全量）
    const n = Math.min(10 + Math.floor(Math.random() * 6), ids.length);
    const picked = [...ids].sort(() => Math.random() - 0.5).slice(0, n);
    const questions = [];
    for (const id of picked) {
      try {
        const q = await api('/api/question?id=' + encodeURIComponent(id));
        if (q && q.id != null) questions.push(q);
      } catch { /* 单题加载失败跳过 */ }
    }
    if (!questions.length) { toast('题目加载失败，请重试'); return; }
    // 入栈来源层（当前所在页：子模块列表页保留其层数据，返回时回到原视图）：交卷返回时先 pop 做题层，再 pop 来源层
    const topLayer = store.navStack[store.navStack.length - 1];
    store.navStack.push((topLayer && (topLayer.name === 'wrong-list' || topLayer.name === 'wrong')) ? { ...topLayer } : { name: 'wrong' });
    enterQuiz(questions, groupKey || questions[0].subject || '公务员·行测', 'wrong-random', null, '0');
  } catch (e) {
    toast('随机练习失败：' + e.message);
  } finally {
    if (toastBtn) { toastBtn.disabled = false; toastBtn.innerHTML = toastBtnHtml || `${ico('play', 15)} 随机练习（从错题抽 10-15 题）`; }
  }
}

// ---------- 单题重练（错题本/收藏夹点进：重做 → 判分 → 看解析） ----------
async function openQuestionById(questionId, from) {
  try {
    const q = await api('/api/question?id=' + encodeURIComponent(questionId));
    // 记录来源（wrong/fav）与当前单题页：goBack 时 pop 单题页回到来源列表
    // 列表页来源需要保留 groupKey/subKey/subName 供返回时正确渲染（否则标题显示 undefined）
    const listNames = ['wrong-list', 'fav-list', 'notes-list'];
    let layer;
    if (listNames.includes(from)) {
      const existing = [...store.navStack].reverse().find((l) => l.name === from);
      layer = existing ? { ...existing } : { name: from };
    } else {
      layer = { name: from || 'wrong' };
    }
    store.navStack.push(layer);
    store.navStack.push({ name: 'single' });
    const s = store.state;
    s.questions = [q];
    s.idx = 0;
    s.results = [];
    s.answers = [];
    s.mode = 'single';
    s.subject = q.subject || store.state.subject || '';
    s.chapter = q.chapter || null;
    s.mock = '0';
    stopTimer();
    startTimer();
    renderQuestion();
  } catch (e) {
    toast('加载题目失败：' + e.message);
  }
}

/** 在错题本/收藏/笔记 列表页点击某题：从该题位置起取连续 30 题进入批量刷题模式 */
const BATCH_SIZE = 30;
const BATCH_PATHS = {
  wrong: { list: '/api/records/wrong', idField: 'questionId' },
  favorites: { list: '/api/favorites', idField: 'questionId' },
  notes: { list: '/api/notes', idField: 'questionId' },
};
async function openQuestionBatch(type, questionId, groupKey, subKey, subName) {
  const cfg = BATCH_PATHS[type];
  if (!cfg) { toast('类型错误'); return; }
  const ids = [];
  let offset = 0;
  const PAGE = 50;
  for (;;) {
    const q = `group=${encodeURIComponent(groupKey || '')}&sub=${encodeURIComponent(subKey || '')}`;
    const data = await api(`${cfg.list}?limit=${PAGE}&offset=${offset}&${q}`);
    const list = Array.isArray(data) ? data : (data.list || []);
    for (const item of list) if (item[cfg.idField] != null) ids.push(item[cfg.idField]);
    const total = Array.isArray(data) ? list.length : (data.total ?? list.length);
    offset += list.length;
    if (offset >= total || !list.length) break;
  }
  const idx = ids.indexOf(questionId);
  if (idx === -1) { toast('题目未找到'); return; }
  const picked = ids.slice(idx, idx + BATCH_SIZE);
  const questions = [];
  for (const id of picked) {
    try {
      const q = await api('/api/question?id=' + encodeURIComponent(id));
      if (q && q.id != null) questions.push(q);
    } catch { /* 单题加载失败跳过 */ }
  }
  if (!questions.length) { toast('题目加载失败'); return; }
  // 入栈来源层：返回时回到正确的列表页
  const layerName = type === 'wrong' ? 'wrong-list' : type === 'favorites' ? 'fav-list' : 'notes-list';
  store.navStack.push({ name: layerName, groupKey, subKey, subName });
  const subject = groupKey || questions[0].subject || '公务员·行测';
  enterQuiz(questions, subject, 'batch', null, '0');
}

// ---------- 我的收藏（5 大模块 tab + 子模块；点击重练 + 移除） ----------
const FAV_PAGE = 50;
let fState = { total: 0, offset: 0, tab: DEFAULT_MODULE_TAB };

async function renderFavorites(skipNav) {
  if (!skipNav) store.navStack.push({ name: 'fav' });
  setView('fav');
  $('#app-title').textContent = '我的收藏';
  [...document.querySelectorAll('#topbar-right > *:not(#btn-theme)')].forEach(n => n.remove());
  const view = $('#view');
  view.innerHTML = '<div class="spinner"></div>';
  fState.tab = fState.tab || DEFAULT_MODULE_TAB;
  await renderFavTab(view);
}

/** 收藏 tab 页：大模块统计卡 + 子模块列表（custom tab 直接列题） */
async function renderFavTab(view) {
  const tab = fState.tab;
  view.innerHTML = '';
  view.appendChild(moduleTabsEl(tab, (key) => { fState.tab = key; renderFavTab(view); }));
  if (tab === 'custom') { await renderFavList('custom', '', '自定义题库', true); return; }
  let groups = [];
  try {
    const data = await api('/api/favorites/groups');
    groups = Array.isArray(data) ? data : (data.list || []);
  } catch (e) {
    view.innerHTML = `<div class="empty">加载失败：${esc(e.message)}</div>`;
    return;
  }
  const name = moduleTabName(tab);
  const g = groups.find((x) => x.key === tab) || { key: tab, name, count: 0, subs: [] };
  const card = el('div', 'card', `<h3>${esc(name)}收藏共 ${g.count} 条</h3>
    <button class="btn btn-ghost btn-block" id="fav-organize">${ico('folderTree', 15)} 一键整理（自动归类历史未分类收藏）</button>
    <div class="li-tip">${ico('lightbulb', 13)} 点击子模块查看对应收藏，点击收藏可直接重做该题</div>`);
  view.appendChild(card);
  $('#fav-organize').onclick = () => organizeModule('favorites', () => renderFavTab(view));
  if (!g.subs.length && g.count === 0) {
    view.appendChild(el('div', 'empty', `<span class="empty-ico">${ico('star', 40)}</span>暂无${esc(name)}收藏<br>刷题时点题目右上角星标即可收藏<div style="margin-top:12px"><button class="btn btn-primary btn-sm" id="fav-go">去刷题 →</button></div>`));
    { const fg = view.querySelector('#fav-go'); if (fg) fg.onclick = () => { if (store.subjects[0]) renderPractice(store.subjects[0].subjectName, null, null, '0'); }; }
    return;
  }
  view.appendChild(moduleSubsEl(g, (subKey, subName) => renderFavList(tab, subKey, subName, false)));
}

/** 收藏子模块题目列表页（group/sub 过滤 + 分页；skipNav 时 inline 渲染不压导航栈） */
async function renderFavList(groupKey, subKey, subName, skipNav) {
  if (!skipNav) store.navStack.push({ name: 'fav-list', groupKey, subKey, subName });
  $('#app-title').textContent = `我的收藏 · ${subName}`;
  const view = $('#view');
  view.innerHTML = '<div class="spinner"></div>';
  fState = { total: 0, offset: 0, tab: fState.tab || DEFAULT_MODULE_TAB };
  const q = `group=${encodeURIComponent(groupKey)}&sub=${encodeURIComponent(subKey)}`;
  const loadPage = async (offset) => api(`/api/favorites?limit=${FAV_PAGE}&offset=${offset}&${q}`);
  try {
    const data = await loadPage(0);
    const list = Array.isArray(data) ? data : (data.list || []);
    fState.total = Array.isArray(data) ? list.length : (data.total ?? list.length);
    fState.offset = list.length;
    if (!list.length) {
      view.innerHTML = `<div class="empty"><span class="empty-ico">${ico('star', 40)}</span>该子模块暂无收藏<br>刷题时点题目右上角星标即可收藏<div style="margin-top:12px"><button class="btn btn-primary btn-sm" id="fav-go2">去刷题 →</button></div></div>`;
      { const fg2 = view.querySelector('#fav-go2'); if (fg2) fg2.onclick = () => { if (store.subjects[0]) renderPractice(store.subjects[0].subjectName, null, null, '0'); }; }
      return;
    }
    view.innerHTML = '';
    const card = el('div', 'card', `<h3>${esc(subName)} · 收藏 ${fState.total} 条</h3>
      <div class="li-tip">${ico('lightbulb', 13)} 点击收藏可直接重做该题</div>`);
    view.appendChild(card);
    const listEl = el('div');
    for (const f of list) listEl.appendChild(favItemEl(f, listEl, view, 'favorites', groupKey, subKey, subName));
    view.appendChild(listEl);
    appendFavMore(view, listEl, loadPage, 'favorites', groupKey, subKey, subName);
  } catch (e) {
    view.innerHTML = `<div class="empty">加载失败：${esc(e.message)}</div>`;
  }
}

function favItemEl(f, listEl, view, batchType, groupKey, subKey, subName) {
  const item = el('div', 'list-item', `
    <span class="li-icon tint-amber">${ico('star', 18)}</span>
    <div class="li-main">
      <div class="li-title">${esc(f.content || '（无题干）')}</div>
      <div class="li-sub">${esc(f.subject || '')} ${esc(f.chapter || '')} · ${esc(f.time || '')}</div>
    </div>
    <span class="li-arrow">›</span>
  `);
  item.onclick = () => openQuestionBatch(batchType || 'favorites', f.questionId, groupKey || '', subKey || '', subName || '');
  // 长按/右键移除的替代：提供独立小按钮更直观；移除后整页重渲染同步子模块计数与空态
  const del = el('button', 'btn btn-ghost', '移除');
  del.style.cssText = 'padding:4px 8px;font-size:12px;margin-left:8px;flex-shrink:0;';
  del.onclick = async (ev) => {
    ev.stopPropagation();
    await api('/api/favorites', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ questionId: f.questionId }) }).catch(() => {});
    store.fav.delete(f.questionId);
    const top = store.navStack[store.navStack.length - 1];
    if (top && top.name === 'fav-list') renderFavList(top.groupKey, top.subKey, top.subName, true);
    else renderFavTab(document.querySelector('#view'));
  };
  item.querySelector('.li-arrow').before(del);
  return item;
}

function appendFavMore(view, listEl, loadPage, batchType, groupKey, subKey, subName) {
  if (fState.offset >= fState.total) return;
  const more = el('button', 'btn btn-ghost btn-block', `加载更多（已显示 ${fState.offset} / ${fState.total} 条）`);
  more.onclick = async () => {
    more.disabled = true;
    more.textContent = '加载中…';
    try {
      const data = await loadPage(fState.offset);
      const moreList = Array.isArray(data) ? data : (data.list || []);
      fState.total = Array.isArray(data) ? moreList.length : (data.total ?? fState.total);
      fState.offset += moreList.length;
      for (const f of moreList) listEl.appendChild(favItemEl(f, listEl, view, batchType, groupKey, subKey, subName));
      if (fState.offset >= fState.total) more.remove();
      else { more.disabled = false; more.textContent = `加载更多（已显示 ${fState.offset} / ${fState.total} 条）`; }
    } catch (e) {
      more.disabled = false;
      more.textContent = `加载失败，点此重试`;
    }
  };
  view.appendChild(more);
}

// ---------- 笔记（2026-08-20：快捷入口 + 做题/成绩/背题均可添加；一题一笔记可修改） ----------
const NOTE_MAX = 500; // 笔记内容上限（字）
const NOTE_PAGE = 20;

/** 笔记按钮文案：已有笔记显示「查看笔记」，否则「添加笔记」 */
function noteBtnLabel(qid) {
  return store.notes.has(String(qid)) ? '查看笔记' : '添加笔记';
}

/** 刷新当前视图内所有笔记按钮（保存/删除笔记后调用，保持文案与高亮同步） */
function refreshNoteButtons() {
  document.querySelectorAll('[data-note-btn]').forEach((b) => {
    const qid = b.dataset.noteBtn;
    const has = store.notes.has(String(qid));
    b.innerHTML = `${ico('pen', 14)} ${has ? '查看笔记' : '添加笔记'}`;
    b.classList.toggle('on', has);
    b.title = has ? '查看/编辑笔记' : '添加笔记';
  });
}

/** 笔记弹层：添加/查看/编辑（一题一笔记；内容预填；可删除） */
function openNoteSheet(q, { btn } = {}) {
  const s = store.state;
  const qid = q.questionId ?? q.id;
  const key = String(qid);
  const has = store.notes.has(key);
  const overlay = el('div', 'sheet-overlay');
  overlay.innerHTML = `
    <div class="sheet">
      <div class="sheet-head">
        <b>${ico('note', 15)} ${has ? '查看笔记' : '添加笔记'}</b>
        <span style="color:var(--text-3);font-size:12px">记下考点、易错点或解题思路</span>
        <button class="sheet-close">✕</button>
      </div>
      <textarea id="note-input" class="note-input" placeholder="记下考点、易错点或解题思路…（最多 ${NOTE_MAX} 字）" maxlength="${NOTE_MAX}">${esc(store.noteMap.get(key) || '')}</textarea>
      <div class="note-count"><span id="note-count">${(store.noteMap.get(key) || '').length}</span>/${NOTE_MAX}</div>
      <div class="action-row">
        ${has ? `<button class="btn btn-ghost" id="note-del">${ico('trash', 14)} 删除笔记</button>` : ''}
        <button class="btn btn-primary" id="note-save">${ico('save', 14)} 保存笔记</button>
      </div>
    </div>`;
  overlay.querySelector('.sheet-close').onclick = () => overlay.remove();
  overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });
  const input = overlay.querySelector('#note-input');
  overlay.querySelector('#note-count') && (input.oninput = () => { overlay.querySelector('#note-count').textContent = input.value.length; });
  // 删除（定义在前：兜底补查命中时升级弹层也会复用；笔记列表页删除时同步列表）
  const onDelete = async () => {
    try {
      await api('/api/notes', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ questionId: qid }),
      });
      store.notes.delete(key);
      store.noteMap.delete(key);
      toast('笔记已删除');
      refreshNoteButtons();
      overlay.remove();
      // 笔记页删除后整页重渲染（同步子模块计数与空态；其余页面无需刷新列表）
      if (store.state.view === 'notes') {
        const top = store.navStack[store.navStack.length - 1];
        if (top && top.name === 'notes-list') renderNotesList(top.groupKey, top.subKey, top.subName, true);
        else renderNotesTab(document.querySelector('#view'));
      }
    } catch (e) { toast('删除失败：' + e.message); }
  };
  // 兜底：预载缓存未命中（笔记超过 200 条时）按 qid 权威补查；查到则把弹层升级为「查看笔记」并预填，
  // 避免误判「添加笔记」导致用户覆盖旧笔记
  if (!store.noteMap.has(key)) {
    api('/api/notes?qid=' + encodeURIComponent(key)).then((data) => {
      const list = Array.isArray(data) ? data : (data.list || []);
      const hit = list[0];
      if (!hit) return;
      store.notes.add(key);
      store.noteMap.set(key, hit.note || '');
      input.value = hit.note || '';
      const c = overlay.querySelector('#note-count');
      if (c) c.textContent = input.value.length;
      const head = overlay.querySelector('.sheet-head b');
      if (head) head.innerHTML = `${ico('note', 15)} 查看笔记`;
      const row = overlay.querySelector('.action-row');
      if (row && !row.querySelector('#note-del')) {
        const d = el('button', 'btn btn-ghost', `${ico('trash', 14)} 删除笔记`);
        d.id = 'note-del';
        d.onclick = onDelete;
        row.insertBefore(d, row.firstChild);
      }
      refreshNoteButtons();
    }).catch(() => {});
  }
  // 保存（一题一笔记，重复保存 = 更新；笔记列表页编辑时同步列表预览）
  overlay.querySelector('#note-save').onclick = async () => {
    const text = input.value.trim();
    if (!text) { toast('笔记内容不能为空'); return; }
    try {
      await api('/api/notes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ questionId: qid, subject: s.subject || '', chapter: q.chapter || '', note: text }),
      });
      store.notes.add(key);
      store.noteMap.set(key, text);
      toast('笔记已保存');
      refreshNoteButtons();
      if (store.state.view === 'notes') refreshNoteListItem(key, text);
      overlay.remove();
    } catch (e) { toast('保存失败：' + e.message); }
  };
  const del = overlay.querySelector('#note-del');
  if (del) del.onclick = onDelete;
  $('#view').appendChild(overlay);
}

/** 笔记列表页：更新某条目的笔记预览（编辑保存后同步，不整体重渲染以免丢滚动位置） */
function refreshNoteListItem(key, noteText) {
  const item = document.querySelector(`[data-note-item="${CSS.escape(key)}"]`);
  if (!item) return;
  let preview = item.querySelector('.li-note');
  if (noteText) {
    if (!preview) {
      preview = el('div', 'li-note');
      item.querySelector('.li-main').appendChild(preview);
    }
    preview.textContent = noteText;
  } else if (preview) preview.remove();
}

/** 笔记列表页：删除条目并同步计数与「加载更多」文案（清空时显示空态） */
function removeNoteFromList(key) {
  const item = document.querySelector(`[data-note-item="${CSS.escape(key)}"]`);
  if (!item) return;
  const listEl = item.parentElement;
  item.remove();
  noteState.total = Math.max(noteState.total - 1, 0);
  noteState.offset = Math.max(noteState.offset - 1, 0);
  const more = document.querySelector('#view .btn-block');
  if (more && !more.disabled) more.textContent = `加载更多（已显示 ${noteState.offset} / ${noteState.total} 条）`;
  if (listEl && !listEl.children.length) {
    document.querySelector('#view').innerHTML = `<div class="empty"><span class="empty-ico">${ico('note', 40)}</span>还没有笔记<br>做题时点下方「添加笔记」即可记录考点</div>`;
  }
}

// ---------- 笔记模块页（快捷入口进入；5 大模块 tab + 子模块） ----------
let noteState = { total: 0, offset: 0, tab: DEFAULT_MODULE_TAB };

async function renderNotes(skipNav) {
  if (!skipNav) store.navStack.push({ name: 'notes' });
  setView('notes');
  $('#app-title').innerHTML = `${ico('note', 19)} 我的笔记`;
  [...document.querySelectorAll('#topbar-right > *:not(#btn-theme)')].forEach(n => n.remove());
  const view = $('#view');
  view.innerHTML = '<div class="spinner"></div>';
  noteState.tab = noteState.tab || DEFAULT_MODULE_TAB;
  await renderNotesTab(view);
}

/** 笔记 tab 页：大模块统计卡 + 子模块列表（custom tab 直接列题） */
async function renderNotesTab(view) {
  const tab = noteState.tab;
  view.innerHTML = '';
  view.appendChild(moduleTabsEl(tab, (key) => { noteState.tab = key; renderNotesTab(view); }));
  if (tab === 'custom') { await renderNotesList('custom', '', '自定义题库', true); return; }
  let groups = [];
  try {
    const data = await api('/api/notes/groups');
    groups = Array.isArray(data) ? data : (data.list || []);
  } catch (e) {
    view.innerHTML = `<div class="empty">加载失败：${esc(e.message)}</div>`;
    return;
  }
  const name = moduleTabName(tab);
  const g = groups.find((x) => x.key === tab) || { key: tab, name, count: 0, subs: [] };
  const card = el('div', 'card', `<h3>${esc(name)}笔记共 ${g.count} 条</h3>
    <div style="margin-top:10px">
      <button class="btn" id="note-random">${ico('play', 15)} 随机练习（从笔记抽 10-15 题）</button>
      <button class="btn btn-ghost btn-block" id="note-organize" style="margin-top:8px">${ico('folderTree', 15)} 一键整理（自动归类历史未分类笔记）</button>
    </div>
    <div class="li-tip">${ico('lightbulb', 13)} 点击子模块查看对应笔记，点击笔记可重做该题，做题/成绩页可随时修改</div>`);
  view.appendChild(card);
  $('#note-random').onclick = () => startNotesRandom(tab, '');
  $('#note-organize').onclick = () => organizeModule('notes', () => renderNotesTab(view));
  if (!g.subs.length && g.count === 0) {
    view.appendChild(el('div', 'empty', `<span class="empty-ico">${ico('note', 40)}</span>暂无${esc(name)}笔记<br>做题时点下方「添加笔记」即可记录考点<div style="margin-top:12px"><button class="btn btn-primary btn-sm" id="note-go">去刷题 →</button></div>`));
    { const ng = view.querySelector('#note-go'); if (ng) ng.onclick = () => { if (store.subjects[0]) renderPractice(store.subjects[0].subjectName, null, null, '0'); }; }
    return;
  }
  view.appendChild(moduleSubsEl(g, (subKey, subName) => renderNotesList(tab, subKey, subName, false)));
}

/** 笔记子模块题目列表页（group/sub 过滤 + 分页；skipNav 时 inline 渲染不压导航栈） */
async function renderNotesList(groupKey, subKey, subName, skipNav) {
  if (!skipNav) store.navStack.push({ name: 'notes-list', groupKey, subKey, subName });
  $('#app-title').textContent = `我的笔记 · ${subName}`;
  const view = $('#view');
  view.innerHTML = '<div class="spinner"></div>';
  noteState = { total: 0, offset: 0, tab: noteState.tab || DEFAULT_MODULE_TAB };
  const q = `group=${encodeURIComponent(groupKey)}&sub=${encodeURIComponent(subKey)}`;
  const loadPage = async (offset) => api(`/api/notes?limit=${NOTE_PAGE}&offset=${offset}&${q}`);
  try {
    const data = await loadPage(0);
    const list = Array.isArray(data) ? data : (data.list || []);
    noteState.total = Array.isArray(data) ? list.length : (data.total ?? list.length);
    noteState.offset = list.length;
    if (!list.length) {
      view.innerHTML = `<div class="empty"><span class="empty-ico">${ico('note', 40)}</span>该子模块暂无笔记<br>做题时点下方「添加笔记」即可记录考点<div style="margin-top:12px"><button class="btn btn-primary btn-sm" id="note-go2">去刷题 →</button></div></div>`;
      { const ng2 = view.querySelector('#note-go2'); if (ng2) ng2.onclick = () => { if (store.subjects[0]) renderPractice(store.subjects[0].subjectName, null, null, '0'); }; }
      return;
    }
    view.innerHTML = '';
    const card = el('div', 'card', `<h3>${esc(subName)} · 笔记 ${noteState.total} 条</h3>
      <div style="margin-top:10px"><button class="btn" id="note-random">${ico('play', 15)} 随机练习（从笔记抽 10-15 题）</button></div>
      <div class="li-tip">${ico('lightbulb', 13)} 点击笔记可重做该题，做题中或成绩页点「查看笔记」可随时修改</div>`);
    view.appendChild(card);
    $('#note-random').onclick = () => startNotesRandom(groupKey, subKey);
    const listEl = el('div');
    for (const n of list) listEl.appendChild(noteItemEl(n, listEl, view, 'notes', groupKey, subKey, subName));
    view.appendChild(listEl);
    appendNotesMore(view, listEl, loadPage, 'notes', groupKey, subKey, subName);
  } catch (e) {
    view.innerHTML = `<div class="empty">加载失败：${esc(e.message)}</div>`;
  }
}

function noteItemEl(n, listEl, view, batchType, groupKey, subKey, subName) {
  const item = el('div', 'list-item note-item');
  item.innerHTML = `
    <span class="li-icon tint-green">${ico('note', 18)}</span>
    <div class="li-main">
      <div class="li-title">${esc(n.content || '（无题干）')}</div>
      ${n.note ? `<div class="li-note">${esc(n.note)}</div>` : ''}
      <div class="li-foot">
        <span class="li-sub">${esc(n.subject || '')}${n.chapter ? ' · ' + esc(n.chapter) : ''} · ${esc(n.time || '')}</span>
        <span class="li-actions">
          <button class="li-icon-btn" data-act="edit" title="编辑笔记">${ico('pen', 14)}</button>
          <button class="li-icon-btn li-icon-btn-danger" data-act="del" title="删除笔记">${ico('trash', 14)}</button>
        </span>
      </div>
    </div>
    <span class="li-arrow">›</span>
  `;
  item.onclick = () => openQuestionBatch(batchType || 'notes', n.questionId, groupKey || '', subKey || '', subName || '');
  item.dataset.noteItem = String(n.questionId); // 编辑/删除后定向刷新列表条目用
  // 编辑按钮
  const edit = item.querySelector('[data-act="edit"]');
  edit.onclick = async (ev) => {
    ev.stopPropagation();
    // 以当前笔记内容预填弹层
    const q = await api('/api/question?id=' + encodeURIComponent(n.questionId)).catch(() => null);
    if (!q) { toast('题目加载失败，无法编辑'); return; }
    store.noteMap.set(String(n.questionId), n.note || '');
    openNoteSheet({ ...q, questionId: n.questionId });
  };
  // 删除按钮（删除后整页重渲染，同步子模块计数与空态）
  const del = item.querySelector('[data-act="del"]');
  del.onclick = async (ev) => {
    ev.stopPropagation();
    await api('/api/notes', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ questionId: n.questionId }) }).catch(() => {});
    store.notes.delete(String(n.questionId));
    store.noteMap.delete(String(n.questionId));
    const top = store.navStack[store.navStack.length - 1];
    if (top && top.name === 'notes-list') renderNotesList(top.groupKey, top.subKey, top.subName, true);
    else renderNotesTab(document.querySelector('#view'));
  };
  return item;
}

function appendNotesMore(view, listEl, loadPage, batchType, groupKey, subKey, subName) {
  if (noteState.offset >= noteState.total) return;
  const more = el('button', 'btn btn-ghost btn-block', `加载更多（已显示 ${noteState.offset} / ${noteState.total} 条）`);
  more.onclick = async () => {
    more.disabled = true;
    more.textContent = '加载中…';
    try {
      const data = await loadPage(noteState.offset);
      const moreList = Array.isArray(data) ? data : (data.list || []);
      noteState.total = Array.isArray(data) ? moreList.length : (data.total ?? noteState.total);
      noteState.offset += moreList.length;
      for (const n of moreList) listEl.appendChild(noteItemEl(n, listEl, view, batchType, groupKey, subKey, subName));
      if (noteState.offset >= noteState.total) more.remove();
      else { more.disabled = false; more.textContent = `加载更多（已显示 ${noteState.offset} / ${noteState.total} 条）`; }
    } catch (e) {
      more.disabled = false;
      more.textContent = `加载失败，点此重试`;
    }
  };
  view.appendChild(more);
}

/** 笔记随机练习：分页拉全当前大模块/子模块笔记题 id → 随机抽 10-15 道 → 逐题拉 → 进入做题 */
async function startNotesRandom(groupKey, subKey) {
  const toastBtn = $('#note-random');
  const toastBtnHtml = toastBtn ? toastBtn.innerHTML : '';
  if (toastBtn) { toastBtn.disabled = true; toastBtn.textContent = '抽取中…'; }
  try {
    const ids = [];
    let offset = 0;
    for (;;) {
      const q = `group=${encodeURIComponent(groupKey || '')}&sub=${encodeURIComponent(subKey || '')}`;
      const data = await api(`/api/notes?limit=${NOTE_PAGE}&offset=${offset}&${q}`);
      const list = Array.isArray(data) ? data : (data.list || []);
      for (const n of list) if (n.questionId != null) ids.push(n.questionId);
      const total = Array.isArray(data) ? list.length : (data.total ?? list.length);
      offset += list.length;
      if (offset >= total || !list.length) break;
    }
    if (!ids.length) { toast('当前模块没有笔记可练'); return; }
    const n = Math.min(10 + Math.floor(Math.random() * 6), ids.length);
    const picked = [...ids].sort(() => Math.random() - 0.5).slice(0, n);
    const questions = [];
    for (const id of picked) {
      try {
        const q = await api('/api/question?id=' + encodeURIComponent(id));
        if (q && q.id != null) questions.push(q);
      } catch { /* 单题加载失败跳过 */ }
    }
    if (!questions.length) { toast('题目加载失败，请重试'); return; }
    // 入栈来源层（当前所在页：笔记列表页保留其层数据，返回时回到原视图）
    const topLayer = store.navStack[store.navStack.length - 1];
    if (topLayer && (topLayer.name === 'notes-list' || topLayer.name === 'notes')) store.navStack.push({ ...topLayer });
    else store.navStack.push({ name: 'notes' });
    store.navStack.push({ name: 'notes-random' });
    enterQuiz(questions, groupKey || questions[0].subject || '公务员·行测', 'notes-random', null, '0');
  } catch (e) {
    toast('随机练习失败：' + e.message);
  } finally {
    if (toastBtn) { toastBtn.disabled = false; toastBtn.innerHTML = toastBtnHtml || `${ico('play', 15)} 随机练习（从笔记抽 10-15 题）`; }
  }
}

// ---------- AI 设置 ----------
async function renderAiSettings(skipNav) {
  if (!skipNav) {
    const st = store.navStack;
    // 防重复入栈：栈顶已是 ai 时不再压入，避免页内刷新把「AI 设置」叠很多层（返回键要按多次）
    if (!st.length || st[st.length - 1].name !== 'ai') st.push({ name: 'ai' });
  }
  setView('ai');
  $('#app-title').textContent = 'AI 设置';
  [...document.querySelectorAll('#topbar-right > *:not(#btn-theme)')].forEach(n => n.remove());
  const view = $('#view');
  view.innerHTML = '<div class="spinner"></div>';
  let agents, skills = [], skillsErr = false;
  try {
    [agents, skills] = await Promise.all([
      api('/api/ai/agents'),
      api('/api/skills').catch((e) => { skillsErr = true; return []; }),
    ]);
  } catch (e) {
    view.innerHTML = `<div class="empty">加载失败：${e.message}</div>`;
    return;
  }
  view.innerHTML = '';
  view.appendChild(el('div', 'card', `
    <h3>${ico('sparkles', 17)} AI 智能体（独立配置）</h3>
    <div class="li-sub">每个 AI 可独立修改 prompt、skill、API Key、URL、模型。<br>修改后<b>立即生效</b>，无需重启；prompt/skill 变更自动保存历史版本，并<b>自动清空题目解析缓存</b>（否则已解析过的题会直接返回旧结果）。</div>
    <div style="margin-top:10px">
      <button class="btn" data-clear-explain-cache>${ico('trash', 14)} 清除解析缓存（重新解析所有已缓存题目）</button>
    </div>
  `));
  view.querySelector('[data-clear-explain-cache]').onclick = async () => {
    const r = await api('/api/ai/explain-cache', { method: 'DELETE' });
    toast(r.cleared > 0 ? `已清除 ${r.cleared} 条解析缓存` : '缓存本来就是空的');
  };

  // ---- 技能库（用户导入技能包，可挂到行测解析 / 申论批改的 Skill 字段） ----
  const skillCard = el('div', 'card', `
    <h3>${ico('package', 17)} 技能库（${skills.length}）</h3>
    <div class="li-sub">导入自定义技能包（SKILL.md / zip / URL），在「行测解析」「申论批改」的 Skill 字段填入技能名即可自动注入。<b>同名导入会覆盖旧版本</b>。</div>
    <div id="skill-list" style="margin-top:6px">
      ${skills.map((s) => `
        <div class="skill-item">
          <div style="flex:1;min-width:0">
            <b>${esc(s.name)}</b>
            ${s.inUse.length ? `<span class="badge" style="margin-left:6px">被 ${esc(s.inUse.join('、'))} 使用</span>` : ''}
          </div>
          <button class="btn btn-ghost" style="flex:0 0 auto;padding:6px 10px" data-skill-del="${esc(s.name)}">${ico('trash', 13)} 删除</button>
        </div>`).join('') || '<div class="empty" style="padding:8px 0">还没有导入技能</div>'}
    </div>
    <div style="display:flex;gap:8px;margin-top:10px">
      <button class="btn" data-skill-import>${ico('upload', 14)} 导入技能</button>
      <button class="btn btn-ghost" data-skill-builtin>${ico('package', 14)} 导入内置技能</button>
    </div>
  `);
  view.appendChild(skillCard);
  skillCard.querySelector('[data-skill-import]').onclick = () => renderSkillImport();
  // 导入打包内置的默认技能（gongkao-huasheng13 / shenlun-master）进技能库：
  // 导入后双端统一走 user_skills 注入（Web 端内置目录缺失时原本只是纯文本回退），下拉不再显示「不在技能库」
  skillCard.querySelector('[data-skill-builtin]').onclick = async () => {
    const bundles = ['skill-gongkao-huasheng13.json', 'skill-shenlun-master.json'];
    const imported = [];
    for (const f of bundles) {
      try {
        const r = await fetch('app-assets/' + f, { cache: 'no-cache' });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const b = await r.json();
        const paths = [...String(b.text || '').matchAll(/----- ([^\n]+) -----/g)].map((m) => ({ path: m[1], size: 0 }));
        const files = [{ path: 'SKILL.md', size: 0 }, ...paths];
        const res = await api('/api/skills', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: b.name, description: '', text: b.text, files }),
        });
        if (res.error) throw new Error(res.error);
        imported.push(`${b.name}${res.replaced ? '（覆盖）' : ''}`);
      } catch (e) {
        toast(`导入内置技能 ${f} 失败：${e.message}`);
      }
    }
    if (imported.length) {
      toast('已导入内置技能：' + imported.join('、'));
      renderAiSettings(true);
    }
  };
  skillCard.querySelectorAll('[data-skill-del]').forEach((btn) => {
    btn.onclick = async () => {
      const name = btn.dataset.skillDel;
      if (!confirm(`删除技能「${name}」？\n若已有智能体引用它，其 Skill 字段会保留但按纯文本处理。`)) return;
      try {
        const r = await api('/api/skills/' + encodeURIComponent(name), { method: 'DELETE' });
        toast(r.ok ? `已删除「${name}」` : '删除失败');
      } catch (e) { toast('删除失败：' + e.message); }
      renderAiSettings(true);
    };
  });

  for (const a of agents) {
    const card = el('div', 'card');
    card.innerHTML = `
      <div style="display:flex;align-items:center;gap:10px;margin-bottom:10px">
        <div style="flex:1">
          <h3 style="margin:0">${a.name} <span class="badge">${a.enabled ? '已启用' : '未启用'}</span></h3>
          <div class="li-sub">${a.description || ''}</div>
        </div>
        <button class="btn btn-ghost" style="flex:0 0 auto;padding:8px 14px" data-ai-toggle>${a.enabled ? '停用' : '启用'}</button>
      </div>
      ${[1, 2].includes(a.id) ? `
      <label class="field-label">Base URL（从常用网关选择）</label>
      <select class="field" data-f="base_url" data-base-pick>
        ${!String(a.base_url || '').trim() ? '<option value="">请选择网关…</option>' : ''}
        ${AI_GATEWAYS.some((g) => g.url === String(a.base_url || '').trim()) ? '' : (String(a.base_url || '').trim() ? `<option value="${esc(a.base_url)}" selected>当前：${esc(a.base_url)}</option>` : '')}
        ${AI_GATEWAYS.map((g) => `<option value="${esc(g.url)}" ${String(a.base_url || '').trim() === g.url ? 'selected' : ''}>${esc(g.label)}：${esc(g.url)}</option>`).join('')}
        <option value="__custom__">自定义…</option>
      </select>
      <input class="field" data-f="base_url-custom" style="display:none;margin-top:8px" placeholder="https://api.deepseek.com/v1" value="${esc(a.base_url)}">
      ` : `
      <label class="field-label">Base URL（OpenAI 兼容）</label>
      <input class="field" data-f="base_url" value="${esc(a.base_url)}" placeholder="https://api.deepseek.com/v1">
      `}
      <label class="field-label">API Key</label>
      <input class="field" data-f="api_key" type="password" value="${esc(a.api_key)}" placeholder="${a.api_key_masked || '未配置'}">
      <label class="field-label">模型</label>
      <input class="field" data-f="model" value="${esc(a.model)}" placeholder="deepseek-chat">
      <button class="btn btn-ghost" data-ai-models style="margin-top:8px">${ico('list', 14)} 获取该 URL 的全部模型</button>
      <div class="ai-models-box" style="display:none;margin-top:8px;font-size:13px"></div>
      <div style="display:flex;gap:10px">
        <div style="flex:1">
          <label class="field-label">温度 (0~1)</label>
          <input class="field" data-f="temperature" type="number" step="0.1" min="0" max="1" value="${a.temperature ?? 0.5}">
        </div>
        <div style="flex:1">
          <label class="field-label">最大 tokens</label>
          <input class="field" data-f="max_tokens" type="number" step="100" min="100" value="${a.max_tokens ?? 1500}">
        </div>
      </div>
      ${a.skill_loaded ? `<div class="li-sub" style="color:#2e7d32">✓ 已自动加载 skill：<b>${esc(a.skill_loaded.name)}</b>（${a.skill_loaded.files} 个文件：SKILL.md + references${a.skill_loaded.source === 'user' ? '，用户导入' : ''}）</div>` : ''}
      ${[1, 2].includes(a.id) && !skillsErr ? `
      <label class="field-label">Skill（从技能库选择）</label>
      <select class="field" data-f="skill" data-skill-pick>
        ${!String(a.skill || '').trim() ? '<option value="">请选择技能…</option>' : ''}
        ${skills.some((s) => s.name === String(a.skill || '').trim()) ? '' : (String(a.skill || '').trim() ? `<option value="${esc(a.skill)}" selected>当前：${esc(a.skill)}（不在技能库）</option>` : '')}
        ${skills.map((s) => `<option value="${esc(s.name)}" ${String(a.skill || '').trim() === s.name ? 'selected' : ''}>${esc(s.name)}${s.inUse.length ? '（使用中）' : ''}</option>`).join('')}
        <option value="__custom__">自定义文本…</option>
      </select>
      <textarea class="field" data-f="skill-text" rows="2" style="display:none;margin-top:8px" placeholder="直接写附加能力说明（不加载技能包）">${esc(a.skill || '')}</textarea>
      ` : `
      ${skillsErr && [1, 2].includes(a.id) ? '<div class="li-sub" style="color:#c62828">技能库加载失败，下拉不可用，请手动填写：</div>' : ''}
      <label class="field-label">Skill（能力说明）</label>
      <textarea class="field" data-f="skill" rows="2" placeholder="填 skill 名称自动加载本地文件夹（如 gongkao-huasheng13）；或直接写附加能力说明">${esc(a.skill || '')}</textarea>
      `}
      <label class="field-label">System Prompt（角色设定）</label>
      <textarea class="field" data-f="system_prompt" rows="8">${esc(a.system_prompt || '')}</textarea>
      <div class="action-row" style="margin-top:10px">
        <button class="btn btn-primary" data-ai-save>${ico('save', 15)} 保存</button>
        <button class="btn btn-ghost" data-ai-test>${ico('flask', 15)} 测试</button>
        <button class="btn btn-ghost" data-ai-history>${ico('history', 15)} 历史</button>
      </div>
      <div class="ai-test-result" style="display:none"></div>
    `;
    const agentId = a.id;
    const skillPick = card.querySelector('[data-skill-pick]');
    const skillTextEl = card.querySelector('[data-f="skill-text"]');
    if (skillPick && skillTextEl) {
      // 下拉为主：选「自定义文本…」才显示文本框，其余情况隐藏
      const syncSkillText = () => { skillTextEl.style.display = skillPick.value === '__custom__' ? 'block' : 'none'; };
      skillPick.onchange = syncSkillText;
      syncSkillText();
    }
    const basePick = card.querySelector('[data-base-pick]');
    const baseCustomEl = card.querySelector('[data-f="base_url-custom"]');
    if (basePick && baseCustomEl) {
      // 常用网关下拉：选「自定义…」才显示手动输入框；切换网关提示核对 API Key
      const syncBaseCustom = () => { baseCustomEl.style.display = basePick.value === '__custom__' ? 'block' : 'none'; };
      basePick.onchange = () => {
        syncBaseCustom();
        if (basePick.value && basePick.value !== '__custom__') toast('已选择网关，请确认下方 API Key 与所选网关匹配（或留空）后再保存');
      };
      syncBaseCustom();
    }
    // 收集字段：下拉模式选了「自定义…」时，用对应自定义输入框的值作为最终值
    const collectFields = () => {
      const fields = {};
      card.querySelectorAll('[data-f]').forEach((input) => {
        const key = input.dataset.f;
        let val = input.value;
        if (key === 'temperature') val = Number(val);
        if (key === 'max_tokens') val = Number(val);
        fields[key] = val;
      });
      if (fields.skill === '__custom__') fields.skill = fields['skill-text'] || '';
      delete fields['skill-text'];
      if (fields.base_url === '__custom__') fields.base_url = fields['base_url-custom'] || '';
      delete fields['base_url-custom'];
      return fields;
    };
    card.querySelector('[data-ai-toggle]').onclick = async () => {
      const y = window.scrollY;
      await saveAgent(agentId, { enabled: a.enabled ? 0 : 1 });
      await renderAiSettings(true);
      window.scrollTo(0, y);
    };
    card.querySelector('[data-ai-save]').onclick = async () => {
      const btn = card.querySelector('[data-ai-save]');
      if (btn && btn.disabled) return;            // 防连点：重复提交会反复重渲染整页
      if (btn) btn.disabled = true;
      const fields = collectFields();
      const y = window.scrollY;
      try {
        const r = await saveAgent(agentId, fields);
        toast(r && r.promptChanged ? '已保存：prompt/skill 有变化，解析缓存已清空，重新解析将使用新配置' : '已保存（立即生效）');
        await renderAiSettings(true);             // 原地刷新，不压栈
        window.scrollTo(0, y);                    // 保持滚动位置，避免保存后闪回顶部
      } catch { /* saveAgent 已 toast 错误 */ } finally {
        const again = card.querySelector('[data-ai-save]');
        if (again && document.body.contains(again)) again.disabled = false;
      }
    };
    card.querySelector('[data-ai-test]').onclick = async () => {
      const box = card.querySelector('.ai-test-result');
      const fields = collectFields();
      // 先保存当前填写内容，再测试
      await saveAgent(agentId, fields);
      box.style.display = 'block';
      box.innerHTML = `${ico('hourglass', 14)} 调用 AI 中…`;
      try {
        const r = await api(`/api/ai/agents/${agentId}/test`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ content: `（测试）请用一句话介绍你的职责，并说明你准备好了。` }),
        });
        if (r && r.content) {
          box.innerHTML = `<div class="ab-title">${ico('checkCircle', 15)} 调用成功：</div><pre style="white-space:pre-wrap;font-size:13px;line-height:1.6">${esc(mtx(r.content))}</pre>`;
        } else {
          box.innerHTML = `<div class="ab-title" style="color:var(--red)">${ico('xCircle', 15)} ${esc(r.error || '调用失败')}</div>`;
        }
      } catch (e) {
        box.innerHTML = `<div class="ab-title" style="color:var(--red)">${ico('xCircle', 15)} ${esc(e.message)}</div>`;
      }
    };
    card.querySelector('[data-ai-models]').onclick = async () => {
      const box = card.querySelector('.ai-models-box');
      // Base URL：下拉模式（id 1/2）下若选了「自定义…」则读手动输入框
      const baseEl = card.querySelector('[data-f="base_url"]');
      const baseUrl = ((baseEl && baseEl.value === '__custom__')
        ? (card.querySelector('[data-f="base_url-custom"]') || { value: '' }).value
        : (baseEl ? baseEl.value : '')).trim();
      const apiKey = card.querySelector('[data-f="api_key"]').value.trim();
      const modelInput = card.querySelector('[data-f="model"]');
      box.style.display = 'block';
      box.innerHTML = `${ico('hourglass', 14)} 正在获取模型列表…`;
      const r = await fetchModelList(baseUrl, apiKey);
      if (r.error) {
        box.innerHTML = `<div style="color:var(--red)">${ico('xCircle', 15)} ${esc(r.error)}</div>`;
        return;
      }
      const current = (modelInput.value || '').trim();
      box.innerHTML = `<div style="margin-bottom:6px;opacity:.7">共 ${r.models.length} 个模型，点击选择（记得点保存）：</div><div style="display:flex;flex-wrap:wrap;gap:6px">` +
        r.models.map((m) => `<button class="btn btn-ghost ai-model-chip" style="padding:4px 10px;font-size:12px${m === current ? ';outline:2px solid var(--accent)' : ''}" data-model="${esc(m)}">${esc(m)}</button>`).join('') +
        '</div>';
      box.querySelectorAll('.ai-model-chip').forEach((btn) => {
        btn.onclick = () => {
          modelInput.value = btn.dataset.model;
          box.querySelectorAll('.ai-model-chip').forEach((b) => (b.style.outline = b === btn ? '2px solid var(--accent)' : ''));
          toast(`已选择模型：${btn.dataset.model}（记得点保存）`);
        };
      });
    };
    card.querySelector('[data-ai-history]').onclick = async () => {
      const box = card.querySelector('.ai-test-result');
      box.style.display = 'block';
      const h = await api(`/api/ai/agents/${agentId}/history`);
      if (!h.length) { box.textContent = '暂无历史版本'; return; }
      box.innerHTML = h.map((x) => `
        <div class="ab-title">${ico('history', 15)} ${x.saved_at} · ${esc(x.note || '')}</div>
        <pre style="white-space:pre-wrap;font-size:12px;line-height:1.5;max-height:120px;overflow:auto;background:var(--bg);padding:8px;border-radius:8px">${esc((x.system_prompt || '').slice(0, 300))}</pre>
      `).join('');
    };
    view.appendChild(card);
  }
}

// 常用 AI 网关（行测/申论 Base URL 下拉快捷切换；增删这里即可）
const AI_GATEWAYS = [
  { label: 'open code', url: 'https://opencode.ai/zen/v1' },
  { label: '商汤 SenseNova', url: 'https://token.sensenova.cn/v1' },
  { label: '智谱 BigModel', url: 'https://open.bigmodel.cn/api/paas/v4' },
];

/** 从 OpenAI 兼容网关拉取模型列表（GET {base}/models） */
async function fetchModelList(baseUrl, apiKey) {
  let base = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!base) return { error: '请先填写 Base URL' };
  base = base.replace(/\/chat\/completions$/, '');
  const headers = { Accept: 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  // App 原生通道（CapacitorHttp）绕 CORS；浏览器环境回退 fetch
  const nativeHttp = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.CapacitorHttp;
  const doGet = async (u) => {
    if (nativeHttp) {
      const r = await nativeHttp.request({ url: u, method: 'GET', headers, connectTimeout: 15000, readTimeout: 30000 });
      return { ok: r.status >= 200 && r.status < 300, status: r.status, json: async () => r.data, text: async () => (typeof r.data === 'string' ? r.data : JSON.stringify(r.data ?? '')) };
    }
    // Web 模式：优先走服务端代理（浏览器直连第三方网关会被 CORS 拦截）。
    // 传原始 base 而非候选 URL——代理内部会尝试 {base}/models 与 {base}/v1/models
    const proxied = await api('/api/ai/models-proxy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ baseUrl: base, apiKey }),
    }).catch(() => null);
    if (proxied && !proxied.error) {
      return { ok: true, status: 200, json: async () => proxied, text: async () => '' };
    }
    if (proxied && proxied.error) {
      return { ok: false, status: proxied.status || 400, json: async () => ({}), text: async () => proxied.error };
    }
    // 无服务端（?local=1 浏览器联调）→ 直连兜底
    return fetch(u, { headers });
  };
  const cands = [`${base}/models`];
  if (!/\/v1$/.test(base)) cands.push(`${base}/v1/models`);
  let lastErr = '';
  for (const u of cands) {
    try {
      const res = await doGet(u);
      if (res.ok) {
        const data = await res.json();
        const models = (Array.isArray(data.data) ? data.data : []).map((m) => m && m.id).filter(Boolean);
        if (models.length) {
          // 智谱 /models 接口不返回视觉模型，但 GLM-4V 系列可直接调用——追加常用视觉模型
          if (/open\.bigmodel\.cn/i.test(base)) {
            const extra = ['GLM-4.1V-Thinking-Flash', 'GLM-4V-Plus', 'GLM-4V-Flash'];
            for (const m of extra) if (!models.includes(m)) models.push(m);
          }
          return { models };
        }
        lastErr = '接口返回了空模型列表';
      } else {
        const t = await res.text().catch(() => '');
        if (res.status === 401 || res.status === 403) return { error: `HTTP ${res.status}：请先填写正确的 API Key` };
        lastErr = `HTTP ${res.status}${t ? '：' + t.slice(0, 150) : ''}`;
      }
    } catch (e) {
      lastErr = '网络错误：' + e.message;
    }
  }
  return { error: lastErr || '获取模型列表失败' };
}

// ---------- 技能库导入（AI 设置页 → 导入技能；三段式：文件/粘贴/URL → 预览 → 确认） ----------

async function renderSkillImport() {
  setView('skill-import');
  $('#app-title').textContent = '导入技能';
  store.navStack.push({ name: 'skill-import' });
  const view = $('#view');
  const existing = await api('/api/skills').catch(() => []);
  const existingNames = new Set((existing || []).map((s) => s.name));
  view.innerHTML = `
    <div class="card">
      <div class="import-head">
        <span class="import-ico tint-blue">${ico('package', 22)}</span>
        <div>
          <h3>选择技能包文件</h3>
          <p class="muted">支持 SKILL.md（含 YAML 头 name/description）或 zip 压缩包（SKILL.md + references/ 子文件，Claude/OpenClaw 风格技能包）。</p>
        </div>
      </div>
      <label class="import-dropzone" id="skill-drop" for="skill-file">
        <b>${ico('upload', 26)} 点击选择或拖拽文件到此处</b>
        <span>.md / .zip</span>
      </label>
      <input type="file" id="skill-file" class="import-file-input" accept=".md,.markdown,.zip,.txt">
      <div id="skill-progress" class="import-progress"></div>
    </div>
    <div class="card" style="margin-top:12px">
      <div class="import-head">
        <span class="import-ico tint-violet">${ico('clipboard', 22)}</span>
        <div>
          <h3>或粘贴 / 填 URL / 填安装指令</h3>
          <p class="muted">粘贴 SKILL.md 全文，或填技能包直链（zip 或 .md），或填 RedSkill 安装指令（如「安装 shenlun-review-pro 技能」）。App 会自动识别内容类型。</p>
        </div>
      </div>
      <textarea id="skill-paste" class="field-area" rows="4" placeholder="支持三种输入：&#10;1. SKILL.md 全文（---name: ...---）&#10;2. 技能包 URL（https://...zip 或 .md）&#10;3. 安装指令：安装 xxx 技能 / install xxx"></textarea>
      <div class="import-actions">
        <button class="btn btn-primary" id="skill-paste-btn" style="flex:0 0 auto">${ico('zap', 15)} 自动识别并导入</button>
      </div>
    </div>
    <div id="skill-preview"></div>
  `;

  let SI = null;
  const getSI = async () => (SI ||= await import('./lib/skill-importer.js'));

  const skillProgress = (msg) => {
    const p = $('#skill-progress');
    if (p) p.innerHTML = msg ? `<div class="spinner"></div><div class="muted">${msg}</div>` : '';
  };

  const showSkillPreview = async (parsed, sourceName) => {
    const box = $('#skill-preview');
    const P = await getSI();
    const v = P.validateSkill(parsed);
    const conflict = existingNames.has(parsed.name);
    box.innerHTML = `
      <div class="card" style="margin-top:12px">
        <div class="import-head">
          <span class="import-ico ${conflict ? 'tint-red' : 'tint-green'}">${ico(conflict ? 'alert' : 'check', 20)}</span>
          <div>
            <h3>技能预览（来自：${esc(sourceName)}）</h3>
            <p class="muted">${conflict ? '<b style="color:#c62828">技能库中已有同名技能「' + esc(parsed.name) + '」，确认导入将覆盖旧版本。</b>' : '新技能，可直接导入。'}</p>
          </div>
        </div>
        <label class="field-label">技能名（引用时在智能体的 Skill 字段填这个名字）</label>
        <input class="field" id="skill-name" value="${esc(parsed.name)}" ${v.ok ? '' : 'disabled'}>
        <label class="field-label">描述（可选）</label>
        <input class="field" id="skill-desc" value="${esc(parsed.description || '')}" placeholder="技能用途说明">
        <label class="field-label">包含文件（${(parsed.files || []).length} 个）</label>
        <div class="muted" style="font-size:12px;word-break:break-all">${esc((parsed.files || []).map((f) => f.path).join('、') || '仅 SKILL.md 正文')}</div>
        <div style="margin-top:10px">
          <button class="btn btn-primary" id="skill-confirm" ${v.ok ? '' : 'disabled'}>${ico('save', 15)} 确认导入</button>
          <button class="btn btn-ghost" id="skill-cancel">取消</button>
        </div>
      </div>`;
    $('#skill-cancel').onclick = () => { box.innerHTML = ''; };
    $('#skill-confirm').onclick = async () => {
      const finalName = $('#skill-name').value.trim();
      const finalDesc = $('#skill-desc').value.trim();
      const finalText = finalName === parsed.name ? parsed.text : P.composeSkillText(finalName, parsed.body || '', parsed.refs || []);
      const check = P.validateSkill({ name: finalName, text: finalText });
      if (!check.ok) { toast(check.error); return; }
      try {
        const r = await api('/api/skills', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: finalName, description: finalDesc, text: finalText, files: parsed.files || [] }),
        });
        if (r.error) { toast(r.error); return; }
        toast(`已导入技能「${r.name}」${r.replaced ? '（覆盖旧版本）' : ''}${r.referenced ? '，被引用智能体已生效' : ''}`);
        // 从「导入技能」子页返回 AI 设置：弹出子页栈帧并原地刷新，避免再叠一层 ai
        const st = store.navStack;
        if (st.length && st[st.length - 1].name === 'skill-import') st.pop();
        renderAiSettings(true);
      } catch (e) { toast('导入失败：' + e.message); }
    };
  };

  const handleParsed = async (parsed, sourceName) => {
    skillProgress('');
    if (!parsed || parsed.error) { toast(parsed && parsed.error ? parsed.error : '解析失败'); return; }
    await showSkillPreview(parsed, sourceName);
  };

  // 文件
  const parseFile = async (file) => {
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    if (ext === 'zip') {
      const P = await import('./lib/skill-importer.js');
      const buf = new Uint8Array(await file.arrayBuffer());
      return P.parseSkillZip(buf);
    }
    const text = await file.text();
    const P = await import('./lib/skill-importer.js');
    return P.parseSkillText(text, file.name.replace(/\.(md|markdown|txt)$/i, ''));
  };
  $('#skill-file').onchange = async () => {
    const files = [...$('#skill-file').files];
    if (!files.length) return;
    for (let i = 0; i < files.length; i++) {
      skillProgress(`解析 ${files[i].name}（${i + 1}/${files.length}）…`);
      try {
        handleParsed(await parseFile(files[i]), files[i].name);
      } catch (e) {
        skillProgress('');
        toast('解析失败：' + e.message);
      }
    }
  };
  const drop = $('#skill-drop');
  if (drop) {
    ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('drag'); }));
    ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('drag'); }));
    drop.addEventListener('drop', (e) => {
      const files = e.dataTransfer && e.dataTransfer.files;
      if (!files || !files.length) return;
      const input = $('#skill-file');
      try { input.files = files; } catch (_) { return; }
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
  }

  // 粘贴 / URL / 安装指令 — 自动识别
  $('#skill-paste-btn').onclick = async () => {
    const raw = $('#skill-paste').value.trim();
    if (!raw) { toast('请先粘贴内容'); return; }
    const P = await getSI();

    // 1) 安装指令识别（RedSkill）：支持长段落（含 install.md / RedSkill 字样）与无空格写法（安装xxx技能）
    const hasRedSkillHint = /install\.md|redskill\.xiaohongshu\.net|RedSkill/i.test(raw);
    const idMatches = raw.match(/(?:安装|install)\s*([A-Za-z0-9][A-Za-z0-9._-]*)/gi) || [];
    const identifiers = idMatches
      .map((m) => (m.match(/(?:安装|install)\s*([A-Za-z0-9][A-Za-z0-9._-]*)/i) || [])[1])
      .filter((id) => !/^(redskill|skill|skills|cli|store)$/i.test(id));
    // SKILL.md frontmatter（--- 开头）优先按全文处理，避免误判
    if (!/^\uFEFF?---\s*\r?\n/i.test(raw) && identifiers.length && (hasRedSkillHint || raw.length < 300)) {
      const identifier = identifiers[identifiers.length - 1]; // 取最后提到的技能
      skillProgress(`从 RedSkill 拉取「${identifier}」…`);
      try {
        const parsed = await fetchSkillFromUrl(`https://edith.xiaohongshu.com/api/sns/v1/creator/red_skill/get_skill_bundle?identifier=${encodeURIComponent(identifier)}`, P);
        handleParsed(parsed, `RedSkill: ${identifier}`);
      } catch (e) { skillProgress(''); toast('拉取失败：' + e.message); }
      return;
    }

    // 2) URL：任意直链（zip / SKILL.md / RedSkill API 等），按内容自动判定类型
    if (/^https?:\/\//i.test(raw)) {
      skillProgress('从 URL 拉取…');
      try {
        handleParsed(await fetchSkillFromUrl(raw, P), raw);
      } catch (e) { skillProgress(''); toast('拉取失败：' + e.message); }
      return;
    }

    // 3) SKILL.md 文本
    skillProgress('解析粘贴内容…');
    try {
      handleParsed(P.parseSkillText(raw), '粘贴');
    } catch (e) { skillProgress(''); toast('解析失败：' + e.message); }
  };
}

// 从任意 URL 拉取技能包：按内容自动判定（zip / RedSkill JSON manifest→二次下载 / SKILL.md 文本）
async function fetchSkillFromUrl(url, P) {
  const r = await api('/api/skills/fetch', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url }),
  });
  if (r.error) throw new Error(r.error);
  if (r.kind === 'zip') return P.parseSkillZip(P.base64ToBytes(r.data));
  if (r.kind === 'json') {
    let manifest;
    try { manifest = JSON.parse(r.data); } catch { throw new Error('URL 返回的 JSON 无法解析'); }
    const inner = manifest && manifest.data ? manifest.data : manifest;
    const zipUrl = inner && inner.zip_url;
    if (!zipUrl) throw new Error('URL 返回 JSON 但不是技能包（无 zip_url 字段）');
    const r2 = await api('/api/skills/fetch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: zipUrl }),
    });
    if (r2.error) throw new Error(r2.error);
    if (r2.kind !== 'zip') throw new Error('技能包二次下载未返回 zip');
    return P.parseSkillZip(P.base64ToBytes(r2.data));
  }
  return P.parseSkillText(r.data, String(r.filename || url).replace(/\.(md|markdown|txt)$/i, ''));
}

async function saveAgent(id, fields) {
  try {
    return await api(`/api/ai/agents/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(fields),
    });
  } catch (e) { toast(e.message); throw e; }
}

function esc(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// ============================================================================
// 学习闭环模组（2026-12 新增）
//   ① 模块用时复盘   —— 交卷后按模块拆用时/均速/正确率（行测的胜负手是时间分配）
//   ② 间隔重复(SRS)  —— 错题按 1/3/7/15/30 天排期，今日复习页一键开练
//   ③ 速算训练器     —— 资料分析五大高频算式本地生成，限时作答
//   ④ 备考计划       —— 考试倒计时 + 每日目标 + 今日进度
//   ⑤ 弱项突破       —— 按错题分布定向组卷
// 设计约束：只依赖既有 api() 接口，server 模式与 App 本地模式行为完全一致；
//          新增状态一律落在 localStorage（与 theme / custom_practice_cfg 同风格）。
// ============================================================================

const DAY_MS = 86400000;
const pad2 = (n) => String(n).padStart(2, '0');
const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; };
const dayStartMs = (ts) => { const d = new Date(ts); d.setHours(0, 0, 0, 0); return d.getTime(); };
const fmtCost = (ms) => {
  const s = Math.round((ms || 0) / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m${pad2(s % 60)}s`;
};

// ---------- 模块判定（组卷按官方模块出题，练习按章节名归属） ----------
const ALL_MODULE_NAMES = ['政治理论', '常识判断', '言语理解与表达', '数量关系', '数量分析', '判断推理', '资料分析', '综合分析'];
const MODULE_ORDER = ['政治理论', '常识判断', '言语理解与表达', '数量关系', '数量分析', '判断推理', '资料分析', '综合分析'];
function moduleOf(q) {
  if (!q) return '其他';
  if (q.module) return q.module;
  const raw = String(q.category || q.chapter || '');
  if (!raw) return '其他';
  for (const m of ALL_MODULE_NAMES) if (raw.includes(m)) return m;
  return raw.split(/[-－·•/|]/)[0].trim() || '其他';
}

/** 交卷后按模块汇总：题数 / 用时 / 均速 / 正确率 → 卡片元素（模块 <2 时返回 null，单题/小练习不显示） */
function buildModuleSummary(state) {
  const stats = new Map();
  state.questions.forEach((q, i) => {
    const a = state.answers[i] || {};
    const m = moduleOf(q);
    const r = stats.get(m) || { n: 0, ms: 0, ok: 0, scored: 0 };
    r.n += 1;
    r.ms += a.costMs || 0;
    if (a.correct != null) { r.scored += 1; if (a.correct) r.ok += 1; }
    stats.set(m, r);
  });
  if (stats.size < 2) return null;
  const rows = [...stats.entries()].map(([name, r]) => ({
    name, ...r,
    rate: r.scored ? Math.round((r.ok / r.scored) * 100) : null,
    avg: r.n ? r.ms / r.n : 0,
  }));
  rows.sort((a, b) => {
    const ia = MODULE_ORDER.indexOf(a.name), ib = MODULE_ORDER.indexOf(b.name);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
  });
  const totalMs = rows.reduce((s, r) => s + r.ms, 0) || 1;
  const totalN = rows.reduce((s, r) => s + r.n, 0) || 1;
  const maxAvg = Math.max(...rows.map((r) => r.avg)) || 1;
  const card = el('div', 'card mod-summary');
  card.innerHTML = `
    <h3>${ico('clock', 16)} 模块用时复盘</h3>
    <div class="card-sub">行测的胜负手是时间分配：看每模块的「均速」和「正确率」，找出该提速或该放掉的模块。</div>
    <div class="ms-list">
      ${rows.map((r) => {
        const timePct = Math.round((r.ms / totalMs) * 100);
        const nPct = Math.round((r.n / totalN) * 100);
        // 用时占比明显高于题量占比 → 该模块偏慢（>1.3 倍）
        const slow = r.n >= 3 && timePct > nPct * 1.3 + 3;
        return `
        <div class="ms-row${slow ? ' ms-slow' : ''}">
          <div class="ms-head">
            <span class="ms-name">${esc(r.name)}${slow ? '<i class="ms-flag">偏慢</i>' : ''}</span>
            <span class="ms-num">${r.n} 题 · ${fmtCost(r.ms)} · 均速 ${r.avg ? (r.avg / 1000).toFixed(1) + 's' : '—'}</span>
          </div>
          <div class="ms-bar"><i style="width:${Math.max(3, Math.round((r.avg / maxAvg) * 100))}%"></i></div>
          <div class="ms-foot">
            <span>用时占比 ${timePct}%（题量占比 ${nPct}%）</span>
            <span class="${r.rate == null ? '' : r.rate >= 70 ? 'ms-ok' : r.rate >= 50 ? 'ms-mid' : 'ms-bad'}">正确率 ${r.rate == null ? '—' : r.rate + '%'}</span>
          </div>
        </div>`;
      }).join('')}
    </div>`;
  return card;
}

// ---------- 间隔重复（SRS）：错题按遗忘曲线排期 ----------
// 状态：{ [questionId]: { i: 档位, reps: 连续答对次数, due: 下次到期时间戳, last: 最近作答 } }
const SRS_KEY = 'srs_state_v1';
const SRS_STEPS = [1, 3, 7, 15, 30]; // 天
function srsLoad() {
  try { return JSON.parse(localStorage.getItem(SRS_KEY) || '{}') || {}; } catch { return {}; }
}
function srsSave(all) {
  try { localStorage.setItem(SRS_KEY, JSON.stringify(all)); } catch { /* 隐私模式忽略 */ }
}
/** 一次作答后的排期推进（FSRS）：答对升稳定性、答错回退；主观题 ok=null 不参与
 *  评分映射：答错=1（忘了）；答对且快=4（很熟）；答对但慢=2（勉强）；其余=3（记得） */
let _fsrsMod = null;
async function loadFsrs() {
  if (!_fsrsMod) _fsrsMod = await import('./lib/fsrs.js');
  return _fsrsMod;
}
async function srsOnAnswer(qid, ok, costMs) {
  if (qid == null || ok == null) return;
  const key = String(qid);
  const all = srsLoad();
  try {
    const F = await loadFsrs();
    const prev = all[key] ? F.migrateLegacy(all[key]) : null;
    // 「假会」检测：同一题 30 分钟内又答对（很可能是刚看完解析），不算真掌握 → 按"勉强"处理
    const gapMin = prev && prev.last ? (Date.now() - prev.last) / 60000 : Infinity;
    let grade = 3;
    if (!ok) grade = 1;
    else if (gapMin < 30) grade = 2;
    else if (Number.isFinite(Number(costMs))) {
      const sec = Number(costMs) / 1000;
      if (sec <= 45) grade = 4;
      else if (sec >= 150) grade = 2;
    }
    all[key] = F.review(prev, grade, Date.now());
    srsSave(all);
  } catch {
    // 极端情况下退回旧逻辑，保证排期不丢
    const cur = all[key] || { i: 0, reps: 0, due: 0, last: 0 };
    if (ok) { cur.reps = (cur.reps || 0) + 1; cur.i = Math.min((cur.i || 0) + 1, SRS_STEPS.length - 1); }
    else { cur.reps = 0; cur.i = 0; }
    const now = Date.now();
    cur.due = dayStartMs(now) + SRS_STEPS[cur.i] * DAY_MS;
    cur.last = now;
    all[key] = cur;
    srsSave(all);
  }
}
/** 到期判断：没排期 = 立即复习；已逾期 = 逾期天数 */
function srsDueInfo(qid) {
  const rec = srsLoad()[String(qid)];
  const now = Date.now();
  if (!rec || !rec.due) return { due: true, overdue: 0, fresh: true };
  if (rec.due <= now) return { due: true, overdue: Math.floor((dayStartMs(now) - dayStartMs(rec.due)) / DAY_MS), fresh: false };
  return { due: false, days: Math.ceil((rec.due - now) / DAY_MS), fresh: false };
}
function srsStats() {
  const all = srsLoad();
  const now = Date.now();
  let due = 0, scheduled = 0;
  for (const k of Object.keys(all)) {
    scheduled += 1;
    if (!all[k].due || all[k].due <= now) due += 1;
  }
  return { due, scheduled, total: Object.keys(all).length };
}

/** 分页拉全错题本（供今日复习 / 弱项统计用；最多 limit 条） */
async function fetchWrongAll(limit = 300) {
  const out = [];
  let offset = 0;
  for (;;) {
    const data = await api(`/api/records/wrong?limit=${WRONG_PAGE}&offset=${offset}`);
    const list = Array.isArray(data) ? data : (data.list || []);
    for (const w of list) if (w.available !== false && w.questionId != null) out.push(w);
    const total = Array.isArray(data) ? list.length : (data.total ?? list.length);
    offset += list.length;
    if (!list.length || offset >= total || out.length >= limit) break;
  }
  return out.slice(0, limit);
}

// ---------- 速算训练器：资料分析高频算式本地生成 ----------
const SD_KEY = 'speed_drill_best_v1';
const SD_KINDS = [
  { key: 'div', name: '截位直除', desc: 'A÷B，两位小数' },
  { key: 'growth', name: '增长率', desc: '(现-基)/基×100%' },
  { key: 'base', name: '基期量', desc: '现期÷(1+r)' },
  { key: 'weight', name: '比重', desc: '部分÷整体×100%' },
  { key: 'incr', name: '增长量', desc: '现期×r÷(1+r)' },
  { key: 'avg', name: '平均数', desc: '总量÷份数' },
];
const sdRandInt = (a, b) => a + Math.floor(Math.random() * (b - a + 1));
const sdRound = (x, d = 2) => { const p = Math.pow(10, d); return Math.round(x * p) / p; };
const SD_GEN = {
  div() {
    const b = sdRandInt(1100, 9800);
    const a = sdRandInt(2400, 96000);
    const ans = sdRound(a / b, 2);
    return { stem: `计算 ${a} ÷ ${b}`, unit: '', ans, tol: 0.01, tip: `截位直除：${String(a).slice(0, 3)}÷${String(b).slice(0, 2)}≈${ans}（只保留两位有效数字估算）` };
  },
  growth() {
    const base = sdRandInt(1200, 90000);
    const r = sdRandInt(-80, 380) / 10; // -8% ~ 38%
    const now = Math.round(base * (1 + r / 100));
    const ans = sdRound(((now - base) / base) * 100, 1);
    return { stem: `基期 ${base}，现期 ${now}，求增长率`, unit: '%', ans, tol: 0.01, tip: `增长率=(现期-基期)/基期×100%=${ans}%` };
  },
  base() {
    const base = sdRandInt(2000, 80000);
    const r = sdRandInt(15, 320) / 10;
    const now = Math.round(base * (1 + r / 100));
    const ans = sdRound(now / (1 + r / 100), 1);
    return { stem: `现期 ${now}，同比增长 ${r}%，求基期量`, unit: '', ans, tol: 0.01, tip: `基期=现期/(1+增长率)=${now}/(1+${r}%)=${ans}` };
  },
  weight() {
    const whole = sdRandInt(3000, 120000);
    const part = Math.round(whole * sdRandInt(50, 850) / 1000);
    const ans = sdRound((part / whole) * 100, 1);
    return { stem: `部分 ${part}，整体 ${whole}，求比重`, unit: '%', ans, tol: 0.01, tip: `比重=部分/整体×100%=${ans}%` };
  },
  incr() {
    const base = sdRandInt(3000, 90000);
    const r = sdRandInt(20, 260) / 10;
    const now = Math.round(base * (1 + r / 100));
    const ans = Math.round(now * r / (100 + r));
    return { stem: `现期 ${now}，增长率 ${r}%，求增长量`, unit: '', ans, tol: 0.02, tip: `增长量=现期×r/(1+r)=${now}×${r}%/(1+${r}%)≈${ans}` };
  },
  avg() {
    const n = sdRandInt(3, 24);
    const avg = sdRandInt(1200, 9800);
    const total = n * avg + sdRandInt(-40, 40);
    const ans = sdRound(total / n, 1);
    return { stem: `总量 ${total}，份数 ${n}，求平均数`, unit: '', ans, tol: 0.01, tip: `平均数=总量/份数=${ans}` };
  },
};
function sdMakeQuestion(kinds) {
  const pick = kinds[sdRandInt(0, kinds.length - 1)];
  const q = SD_GEN[pick]();
  return { ...q, kindName: SD_KINDS.find((k) => k.key === pick).name };
}
function sdBestGet() { try { return JSON.parse(localStorage.getItem(SD_KEY) || '{}') || {}; } catch { return {}; } }
function sdBestPut(o) { try { localStorage.setItem(SD_KEY, JSON.stringify(o)); } catch { /* ignore */ } }

let sdState = null;
function sdStopTimer() {
  if (sdState && sdState.timer) { clearInterval(sdState.timer); sdState.timer = null; }
}

/** 速算训练首页：选题型/题量/限时 */
function renderSpeedDrill(skipNav) {
  if (!skipNav) store.navStack.push({ name: 'speed' });
  sdStopTimer();
  setView('speed');
  $('#app-title').textContent = '速算训练';
  const view = $('#view');
  const best = sdBestGet();
  const picked = new Set(SD_KINDS.map((k) => k.key));
  view.innerHTML = '';
  const card = el('div', 'card', `
    <h3>${ico('zap', 16)} 资料分析速算</h3>
    <div class="card-sub">题目本地随机生成，不耗流量、不用联网。目标：把「增长/比重/基期」这类式子在 15 秒内算出前两位。</div>
    <div class="sd-kinds" id="sd-kinds">
      ${SD_KINDS.map((k) => `<span class="chip on" data-k="${k.key}" title="${k.desc}">${k.name}</span>`).join('')}
    </div>
    <div class="sd-cfg">
      <label class="sd-field"><span>题量</span>
        <select id="sd-count"><option>10</option><option selected>20</option><option>30</option></select>
      </label>
      <label class="sd-field"><span>限时</span>
        <select id="sd-time"><option value="60">60 秒</option><option value="90" selected>90 秒</option><option value="120">120 秒</option><option value="180">180 秒</option></select>
      </label>
    </div>
    <button class="btn btn-primary btn-block" id="sd-start">${ico('play', 15)} 开始训练</button>
    ${best.acc ? `<div class="sd-best">历史最佳：正确率 ${best.acc}%（${best.count} 题 / ${best.sec}s 内）</div>` : '<div class="sd-best">还没有记录，先来一组试试</div>'}
  `);
  view.appendChild(card);
  const tipCard = el('div', 'card', `
    <h3>${ico('lightbulb', 16)} 速算要点</h3>
    <ul class="sd-tips">
      <li><b>截位直除</b>：只保留被除数前 3 位、除数前 2 位，商的第一位最值钱。</li>
      <li><b>增长率</b>：(现期-基期)/基期，先减后除，别直接除现期。</li>
      <li><b>基期量</b>：现期/(1+r)，r 小于 20% 时可用「现期×(1-r)」近似。</li>
      <li><b>比重</b>：判断选项差距，只需要算到能区分选项的精度。</li>
      <li><b>增长量</b>：现期×r/(1+r)，r 接近常见分数时直接用分数替换。</li>
    </ul>
  `);
  view.appendChild(tipCard);
  view.querySelectorAll('#sd-kinds .chip').forEach((chip) => {
    chip.onclick = () => {
      if (picked.has(chip.dataset.k)) {
        if (picked.size === 1) { toast('至少保留一种题型'); return; }
        picked.delete(chip.dataset.k);
        chip.classList.remove('on');
      } else { picked.add(chip.dataset.k); chip.classList.add('on'); }
    };
  });
  $('#sd-start').onclick = () => {
    const count = Number($('#sd-count').value);
    const seconds = Number($('#sd-time').value);
    sdBegin([...picked], count, seconds);
  };
}

/** 开始一轮训练 */
function sdBegin(kinds, count, seconds) {
  const list = Array.from({ length: count }, () => sdMakeQuestion(kinds));
  sdState = { list, idx: 0, answers: [], ok: 0, remain: seconds, limit: seconds, timer: null, t0: Date.now() };
  setView('speed');
  sdRenderQuestion();
  sdState.timer = setInterval(() => {
    if (!sdState) return;
    sdState.remain -= 1;
    const t = $('#sd-timer');
    if (t) t.textContent = `${sdState.remain}s`;
    if (sdState.remain <= 0) { toast('时间到'); sdFinish(); }
  }, 1000);
}

function sdRenderQuestion() {
  const st = sdState;
  if (!st) return;
  const q = st.list[st.idx];
  const view = $('#view');
  view.innerHTML = '';
  const top = el('div', 'sd-top', `
    <div class="sd-progress"><i style="width:${Math.round((st.idx / st.list.length) * 100)}%"></i></div>
    <div class="sd-meta">
      <span>第 <b>${st.idx + 1}</b>/${st.list.length} 题</span>
      <span id="sd-timer">${st.remain}s</span>
      <span>答对 <b>${st.ok}</b></span>
    </div>`);
  view.appendChild(top);
  const card = el('div', 'card sd-q', `
    <div class="sd-kind">${esc(q.kindName)}</div>
    <div class="sd-stem">${esc(q.stem)}<span class="sd-unit">${q.unit ? '（' + q.unit + '）' : ''}</span></div>
    <div class="sd-answer">
      <input id="sd-input" class="sd-input" type="number" step="any" inputmode="decimal" autocomplete="off" placeholder="输入答案">
      <button class="btn btn-primary" id="sd-submit">提交</button>
    </div>
    <div class="sd-feedback" id="sd-feedback"></div>
    <div class="sd-hint" id="sd-hint"></div>
  `);
  view.appendChild(card);
  const input = $('#sd-input');
  input.focus();
  const submit = () => sdCheck();
  $('#sd-submit').onclick = submit;
  input.onkeydown = (e) => { if (e.key === 'Enter') submit(); };
}

/** 判定当前题并进入下一题 */
function sdCheck() {
  const st = sdState;
  if (!st) return;
  const input = $('#sd-input');
  if (!input) return;
  const raw = String(input.value || '').trim();
  if (!raw) { toast('先输入答案'); return; }
  const q = st.list[st.idx];
  const val = Number(raw);
  const tolAbs = Math.max(Math.abs(q.ans) * q.tol, q.unit === '%' ? 0.05 : 0.05);
  const ok = Number.isFinite(val) && Math.abs(val - q.ans) <= tolAbs;
  if (ok) st.ok += 1;
  st.answers.push({ ...q, mine: raw, ok });
  input.disabled = true;
  const fb = $('#sd-feedback');
  if (fb) {
    fb.className = 'sd-feedback ' + (ok ? 'ok' : 'no');
    fb.innerHTML = ok
      ? `${ico('checkCircle', 16)} 正确，答案 ${q.ans}${q.unit}`
      : `${ico('xCircle', 16)} 正确答案 ${q.ans}${q.unit}，你填的是 ${esc(raw)}`;
  }
  const hint = $('#sd-hint');
  if (hint) hint.textContent = q.tip;
  setTimeout(() => {
    if (!sdState) return;
    sdState.idx += 1;
    if (sdState.idx >= sdState.list.length) sdFinish();
    else sdRenderQuestion();
  }, ok ? 420 : 1100);
}

/** 训练结果 */
function sdFinish() {
  const st = sdState;
  if (!st) return;
  sdStopTimer();
  const used = Math.min(st.limit, Math.round((Date.now() - st.t0) / 1000));
  const done = st.answers.length;
  const acc = done ? Math.round((st.ok / done) * 100) : 0;
  const avg = done ? (used / done) : 0;
  const best = sdBestGet();
  if (!best.acc || acc > best.acc) sdBestPut({ acc, count: done, sec: used, at: Date.now() });
  setView('speed');
  $('#app-title').textContent = '训练结果';
  const view = $('#view');
  view.innerHTML = '';
  view.appendChild(el('div', 'hero', `
    <div class="hero-eyebrow">SPEED DRILL · 本轮结果</div>
    <div class="hero-title">答对 ${st.ok} / ${done || st.list.length} 题</div>
    <div class="hero-stats">
      <div class="hero-stat"><div class="hs-num">${acc}%</div><div class="hs-label">正确率</div></div>
      <div class="hero-stat"><div class="hs-num">${used}s</div><div class="hs-label">总用时</div></div>
      <div class="hero-stat"><div class="hs-num">${avg ? avg.toFixed(1) + 's' : '—'}</div><div class="hs-label">平均每题</div></div>
    </div>
  `));
  if (done) {
    const card = el('div', 'card');
    card.innerHTML = `<h3>${ico('book', 16)} 逐题回看</h3><div class="sd-review">${st.answers.map((a, i) => `
      <div class="sd-review-row ${a.ok ? 'ok' : 'no'}">
        <div class="sd-rv-head"><b>${i + 1}.</b> ${esc(a.stem)}${a.unit ? '（' + a.unit + '）' : ''}</div>
        <div class="sd-rv-line">我填 <b>${esc(a.mine)}</b> · 正确 <b>${a.ans}${a.unit}</b></div>
        <div class="sd-rv-tip">${esc(a.tip)}</div>
      </div>`).join('')}</div>`;
    view.appendChild(card);
  }
  const again = el('button', 'btn btn-primary btn-block', `${ico('refresh', 15)} 再来一组`);
  again.style.marginTop = '12px';
  again.onclick = () => renderSpeedDrill();
  view.appendChild(again);
  const back = el('button', 'btn btn-ghost btn-block', '返回首页');
  back.style.marginTop = '8px';
  back.onclick = () => renderHome();
  view.appendChild(back);
  sdState = null;
}

// ============================================================================
// 今日复习（SRS 到期队列）
// ============================================================================
async function renderTodayReview(skipNav) {
  if (!skipNav) store.navStack.push({ name: 'review-plan' });
  setView('review-plan');
  $('#app-title').textContent = '今日复习';
  const view = $('#view');
  view.innerHTML = '<div class="spinner"></div>';
  let wrongs = [];
  try { wrongs = await fetchWrongAll(400); } catch (e) { wrongs = []; }
  const st = srsStats();
  const due = [];
  for (const w of wrongs) {
    const info = srsDueInfo(w.questionId);
    if (info.due) due.push({ ...w, overdue: info.overdue || 0 });
  }
  // 逾期久的排前面（遗忘最多），其次按最近错题时间
  due.sort((a, b) => (b.overdue - a.overdue) || (String(b.time || '').localeCompare(String(a.time || ''))));
  const overdueN = due.filter((x) => x.overdue > 0).length;
  view.innerHTML = '';
  view.appendChild(el('div', 'hero', `
    <div class="hero-eyebrow">REVIEW QUEUE · 今日复习</div>
    <div class="hero-title">${due.length ? `待复习 ${due.length} 题` : '今天没有到期错题'}</div>
    <div class="hero-stats">
      <div class="hero-stat"><div class="hs-num">${overdueN}</div><div class="hs-label">已逾期</div></div>
      <div class="hero-stat"><div class="hs-num">${st.scheduled}</div><div class="hs-label">已排期</div></div>
      <div class="hero-stat"><div class="hs-num">${wrongs.length}</div><div class="hs-label">错题总数</div></div>
    </div>
  `));
  if (!due.length) {
    const empty = el('div', 'card', `
      <h3>${ico('checkCircle', 16)} 今日已清空</h3>
      <div class="card-sub">间隔重复的节奏是 1 → 3 → 7 → 15 → 30 天。答对的题会自动延后，答错立刻回到第 1 档。</div>
      <button class="btn btn-ghost btn-block" id="tr-goto-wrong" style="margin-top:10px">去错题本看看</button>
    `);
    view.appendChild(empty);
    $('#tr-goto-wrong').onclick = () => renderWrong();
    return;
  }
  const tip = el('div', 'card', `
    <h3>${ico('repeat', 16)} 今天复习什么</h3>
    <div class="card-sub">按遗忘曲线抽出到期错题：<b>逾期越久排越前</b>。做对会自动延后到下一档，做错回到 1 天后。</div>
    <button class="btn btn-primary btn-block" id="tr-start" style="margin-top:10px">${ico('play', 15)} 开始复习（${Math.min(due.length, 12)} 题）</button>
  `);
  view.appendChild(tip);
  const listCard = el('div', 'card');
  listCard.innerHTML = `<h3>${ico('book', 16)} 到期清单</h3><div class="tr-list">${due.slice(0, 25).map((d, i) => `
    <div class="tr-item">
      <div class="tr-idx">${i + 1}</div>
      <div class="tr-main">
        <div class="tr-content">${esc(d.content || '（图片题）')}</div>
        <div class="tr-meta">${esc(d.chapter || d.subject || '未分类')} · 最近错于 ${esc(d.time || '—')}</div>
      </div>
      ${d.overdue > 0 ? `<span class="tr-badge">逾期 ${d.overdue} 天</span>` : '<span class="tr-badge tr-new">新到期</span>'}
    </div>`).join('')}</div>
    ${due.length > 25 ? `<div class="card-sub" style="margin-top:8px">仅显示前 25 条，共 ${due.length} 条</div>` : ''}`;
  view.appendChild(listCard);
  $('#tr-start').onclick = () => startSrsReview(due.slice(0, 12));
}

/** 开始复习：按 id 拉题目详情后进入做题（复用做题/交卷/解析全流程） */
async function startSrsReview(items) {
  if (!items || !items.length) { toast('没有待复习的题'); return; }
  toast('正在加载题目…');
  const questions = [];
  for (const it of items) {
    try {
      const q = await api('/api/question?id=' + encodeURIComponent(it.questionId));
      if (q && q.id != null) questions.push(q);
    } catch { /* 单题失败跳过 */ }
  }
  if (!questions.length) { toast('题目加载失败，请重试'); return; }
  store.navStack.push({ name: 'review-plan' });
  enterQuiz(questions, questions[0].subject || '公务员·行测', 'review', null, '0');
}

// ============================================================================
// 备考计划（考试倒计时 + 每日目标）
// ============================================================================
const PLAN_KEY = 'exam_plan_v1';
function planGet() {
  try { return JSON.parse(localStorage.getItem(PLAN_KEY) || 'null'); } catch { return null; }
}
function planSet(o) {
  try { localStorage.setItem(PLAN_KEY, JSON.stringify(o)); } catch { /* ignore */ }
}
/** 距考试天数（负=已过） */
function planDDay(dateStr) {
  if (!dateStr) return null;
  const d = new Date(dateStr + 'T00:00:00');
  if (isNaN(d.getTime())) return null;
  return Math.round((dayStartMs(d.getTime()) - dayStartMs(Date.now())) / DAY_MS);
}

function planSheet() {
  const plan = planGet() || {};
  const overlay = el('div', 'sheet-overlay');
  overlay.innerHTML = `
    <div class="sheet">
      <div class="sheet-head"><b>${ico('flag', 16)} 备考计划</b><button class="sheet-close">✕</button></div>
      <div class="cfg-group">考试日期</div>
      <div class="cfg-row"><input type="date" id="pl-date" class="field-input" value="${esc(plan.date || '')}" style="width:100%"></div>
      <div class="cfg-group" style="margin-top:14px">每日目标（题）</div>
      <div class="cfg-row">
        <div class="chip-row" id="pl-daily">
          ${[10, 20, 30, 50].map((n) => `<span class="chip ${(plan.daily || 20) === n ? 'on' : ''}" data-n="${n}">${n} 题</span>`).join('')}
        </div>
      </div>
      <div class="cfg-note" style="margin-top:10px">倒计时与今日进度只存在本机，不上传。目标题量按「唯一题」计，和首页累计做题口径一致。</div>
      <button class="btn btn-primary btn-block" id="pl-save" style="margin-top:16px">保存计划</button>
      ${plan.date ? '<button class="btn btn-ghost btn-block" id="pl-clear" style="margin-top:8px">清除计划</button>' : ''}
    </div>`;
  document.body.appendChild(overlay);
  try { const cb = overlay.querySelector('#cfg-custom'); if (cb) cb.checked = localStorage.getItem('paper_with_custom') === '1'; } catch { /* 忽略 */ }
  overlay.querySelector('.sheet-close').onclick = () => overlay.remove();
  overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });
  overlay.querySelectorAll('#pl-daily .chip').forEach((chip) => {
    chip.onclick = () => overlay.querySelectorAll('#pl-daily .chip').forEach((c) => c.classList.toggle('on', c === chip));
  });
  $('#pl-save').onclick = () => {
    const date = $('#pl-date').value;
    const daily = Number(overlay.querySelector('#pl-daily .chip.on')?.dataset.n || 20);
    if (!date) { toast('请选择考试日期'); return; }
    planSet({ date, daily });
    overlay.remove();
    toast('计划已保存');
    renderHome();
  };
  if (plan.date) {
    $('#pl-clear').onclick = () => { try { localStorage.removeItem(PLAN_KEY); } catch {} overlay.remove(); renderHome(); };
  }
}

/** 首页备考计划卡：倒计时 + 今日进度（todayN 由 renderHome 预先查好） */
function buildPlanCard(todayN) {
  const plan = planGet();
  const card = el('div', 'card plan-card');
  if (!plan || !plan.date) {
    card.innerHTML = `
      <h3>${ico('flag', 16)} 备考计划</h3>
      <div class="card-sub">设定考试日期和每日目标，首页会显示倒计时与今日进度。</div>
      <button class="btn btn-ghost btn-block" id="plan-open" style="margin-top:10px">${ico('plus', 15)} 设置考试日期</button>`;
    card.querySelector('#plan-open').onclick = () => planSheet();
    return card;
  }
  const dday = planDDay(plan.date);
  const daily = plan.daily || 20;
  const pct = Math.min(100, Math.round((todayN / daily) * 100));
  const doneDay = todayN >= daily;
  card.innerHTML = `
    <h3>${ico('flag', 16)} 备考计划</h3>
    <div class="plan-dday">
      <div class="pd-num">${dday == null ? '—' : (dday >= 0 ? dday : 0)}</div>
      <div class="pd-label">${dday == null ? '未设置' : dday > 0 ? '天后考试' : dday === 0 ? '就是今天，加油' : '考试已过'}</div>
      <div class="pd-date">${esc(plan.date)}</div>
    </div>
    <div class="plan-bar"><i style="width:${pct}%;${doneDay ? 'background:var(--green)' : ''}"></i></div>
    <div class="plan-foot">
      <span>今日 <b>${todayN}</b> / ${daily} 题${doneDay ? ' · 已达标 ✓' : ''}</span>
      <span class="plan-edit" id="plan-edit">修改</span>
    </div>`;
  card.querySelector('#plan-edit').onclick = () => planSheet();
  return card;
}

// ============================================================================
// 弱项突破：按错题分布定向组卷
// ============================================================================
/** 弱项突破：先选科目（避免默认落到错题最多的非行测科目） */
async function openWeakSubjectSheet() {
  let wrongs = [];
  toast('正在统计各科错题…');
  try { wrongs = await fetchWrongAll(600); } catch { wrongs = []; }
  const cnt = new Map();
  for (const w of wrongs) {
    const s = String(w.subject || '').trim() || '未分类';
    cnt.set(s, (cnt.get(s) || 0) + 1);
  }
  const SUBJECTS = ['公务员·行测', '公务员·申论', '事业编·职测', '事业编·综应'];
  const rows = SUBJECTS.map((s) => ({ name: s, n: cnt.get(s) || 0 }));
  for (const [s, n] of cnt) if (!SUBJECTS.includes(s)) rows.push({ name: s, n });
  const total = rows.reduce((sum, r) => sum + r.n, 0);
  const overlay = el('div', 'sheet-overlay');
  overlay.innerHTML = `<div class="sheet">
    <div class="sheet-head"><b>${ico('target', 16)} 弱项突破 · 选科目</b><button class="sheet-close">✕</button></div>
    <div class="card-sub">按该科错题最多的章节定向出题（错得越多权重越高）。当前共 ${total} 道错题。</div>
    <div style="margin-top:10px">
      ${rows.map((r) => `<div class="list-item" data-sub="${esc(r.name)}" style="cursor:pointer">
        <span class="li-icon tint-green">${ico('target', 18)}</span>
        <div class="li-main"><div class="li-title">${esc(r.name)}</div>
        <div class="li-sub">${r.n ? '错题 ' + r.n + ' 道' : '暂无错题（会随机练该科真题）'}</div></div>
        <span class="li-arrow">›</span></div>`).join('')}
    </div></div>`;
  document.body.appendChild(overlay);
  overlay.querySelector('.sheet-close').onclick = () => overlay.remove();
  overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });
  overlay.querySelectorAll('[data-sub]').forEach((row) => {
    row.onclick = () => { overlay.remove(); startWeakPractice(row.dataset.sub); };
  });
}

async function startWeakPractice(subject) {
  const subj = subject || '公务员·行测';
  toast('正在分析你的薄弱章节…');
  let wrongs = [];
  try { wrongs = await fetchWrongAll(400); } catch { wrongs = []; }
  const cnt = new Map();
  for (const w of wrongs) {
    // 只统计当前科目的错题：错题本是全科目混排的，跨科目章节名混进 chapters 参数会筛出 0 题
    if (w.subject && w.subject !== subj) continue;
    const ch = String(w.chapter || '').trim();
    if (!ch) continue;
    cnt.set(ch, (cnt.get(ch) || 0) + 1);
  }
  const picks = [...cnt.entries()].filter(([, n]) => n >= 2).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([ch]) => ch);
  if (!picks.length) {
    toast(`${subj} 的错题还不够，先随机刷一组真题吧`);
    renderPractice(subj, null, null, '0');
    return;
  }
  toast(`弱项定向：${picks.slice(0, 3).join('、')}${picks.length > 3 ? ' 等' : ''}`);
  renderPractice(subj, picks, null, '0');
}

// ============================================================================
// 申论写作工位 + 采分点自评
//   采分点体系：按题型给出「要点分 / 结构分 / 语言分 / 格式分」四维评分框架与常见扣分项。
//   说明：这是按公开的申论阅卷通用规则（要点采分制、先定档后给分）自建的评分框架，
//        用于写前自检与写后对照；不含任何机构付费课程内容。AI 批改复用现有 /api/ai/grade。
// ============================================================================
const SHENLUN_RUBRIC = [
  {
    key: '归纳概括',
    name: '归纳概括题',
    fullHint: '通常 10–20 分',
    dims: [
      { name: '要点覆盖', weight: 60, tip: '得分点全部来自给定材料；完整覆盖/等义表达给满分，部分覆盖按一半，未提及 0 分' },
      { name: '分类归纳', weight: 20, tip: '同义合并、异义分立；按"主体/领域/维度"分组，避免同类要点拆成多条' },
      { name: '语言提炼', weight: 15, tip: '用短句与动宾结构（"健全…机制""压实…责任"），不整段抄材料' },
      { name: '格式字数', weight: 5, tip: '分条书写、序号清楚，字数不超题干上限' },
    ],
    deductions: ['大段照抄原文，未提炼', '要点重复堆砌（同一意思写两三条）', '漏答"问题/原因/对策"中的某一类', '超出字数上限'],
    template: '要点一：……（做法/问题/原因）\n要点二：……\n要点三：……',
  },
  {
    key: '综合分析',
    name: '综合分析题',
    fullHint: '通常 15–25 分',
    dims: [
      { name: '观点定性', weight: 25, tip: '开篇明确表态：正确/错误/辩证看待，一句话点出本质' },
      { name: '分析论证', weight: 40, tip: '从材料中提炼原因、影响、依据；按"是什么—为什么—怎么办"或"现象—本质—危害"展开' },
      { name: '对策落点', weight: 20, tip: '结尾给出与材料一致的对策方向，不喊空口号' },
      { name: '语言与结构', weight: 15, tip: '分条清楚、逻辑词明确（首先/其次/再次），字数符合要求' },
    ],
    deductions: ['没有明确表态，只罗列材料', '分析脱离材料、主观发挥', '只有分析没有结论', '把综合分析写成归纳概括'],
    template: '表明态度（定性+本质）→ 分析原因/影响（2–3 条）→ 对策建议（1–2 条）',
  },
  {
    key: '提出对策',
    name: '提出对策题',
    fullHint: '通常 15–25 分',
    dims: [
      { name: '问题对应', weight: 35, tip: '每条对策必须对应材料里的一个具体问题，不能答非所问' },
      { name: '对策可行性', weight: 35, tip: '有主体、有手段、有内容（"谁 + 用什么办法 + 做什么"），可落地' },
      { name: '分类分层', weight: 15, tip: '按主体（政府/企业/社会）或层面（制度/监管/宣传）分类，避免同质化' },
      { name: '语言规范', weight: 15, tip: '动宾句式，不出现"应该加强"这类无主语空话' },
    ],
    deductions: ['对策与问题不对应', '只写"加强""重视"等空泛表述', '对策互相重复', '遗漏题干要求的身份/角度限制'],
    template: '主体+手段+内容。如："由市场监管部门建立…清单，按季度公开…"',
  },
  {
    key: '贯彻执行',
    name: '贯彻执行题',
    fullHint: '通常 20–25 分',
    dims: [
      { name: '格式规范', weight: 30, tip: '按文种要求：标题、称谓、正文、落款、日期；讲话稿/倡议书/简报格式各不相同' },
      { name: '内容要点', weight: 45, tip: '把材料要点按文种逻辑重组（汇报=情况+问题+建议；倡议=意义+做法+号召）' },
      { name: '语言风格', weight: 15, tip: '符合发文主体身份与对象（给群众要通俗，给上级要规范）' },
      { name: '字数与要素', weight: 10, tip: '不遗漏题干要求的要素（如"提出三条建议""注明落款单位"）' },
    ],
    deductions: ['文种格式错误（把倡议书写成通知）', '缺标题/称谓/落款', '不分段、一逗到底', '照抄材料不做转换'],
    template: '标题 → 称谓 → 开头（背景/目的）→ 主体（分条要点）→ 结尾（号召/落款）',
  },
  {
    key: '文章写作',
    name: '文章写作题',
    fullHint: '通常 35–40 分',
    dims: [
      { name: '论点立意', weight: 30, tip: '总论点紧扣题干与材料，不跑题、不偏题；分论点之间不交叉重复' },
      { name: '论证质量', weight: 35, tip: '每个分论点有道理/事例/政策支撑，避免通篇空喊与堆砌' },
      { name: '结构层次', weight: 20, tip: '五段左右：开头引题立意—三个分论点—结尾升华；段首句即分论点' },
      { name: '语言文风', weight: 15, tip: '规范书面语，多用排比/对仗增强气势；不口语化、不网络化' },
    ],
    deductions: ['标题偏题或缺失', '三个分论点互相重复', '通篇举例无数理分析', '字数不足或明显超限', '卷面涂改严重（手写）'],
    template: '标题（对仗/提炼观点）→ 开头（引题+亮明总论点）→ 分论点1/2/3（段首句+论证+回扣）→ 结尾（升华+呼应）',
  },
];

function rubricOf(kind) {
  return SHENLUN_RUBRIC.find((r) => r.key === kind) || SHENLUN_RUBRIC[0];
}

/** 公式整理（同步精简版，与 lib/math-format.js 同规则）：AI 解析里的 \frac{1}{2} 之类变成 1/2 */
function mtx(s) {
  let x = String(s ?? '');
  if (!x) return x;
  x = x.replace(/```(?:latex|math|tex)?/gi, '').replace(/```/g, '');
  // \( ... \) 行内、\[ ... \] 独立公式：去掉 LaTeX 定界符
  x = x.replace(/\\\[([\s\S]*?)\\\]/g, '\n$1\n').replace(/\\\(([\s\S]*?)\\\)/g, '$1');
  x = x.replace(/\*\*/g, '');
  // 无花括号的分数：\frac A3 → A/3
  for (let i = 0; i < 3; i++) x = x.replace(/\\[dt]?frac\s*([A-Za-z0-9])\s*([A-Za-z0-9])/g, '$1/$2');
  x = x.replace(/\\Rightarrow|\\implies/g, '⇒').replace(/\\Leftrightarrow/g, '⇔')
       .replace(/\\quad|\\qquad/g, ' ').replace(/\\cdots|\\ldots/g, '…');
  x = x.replace(/\$\$([\s\S]*?)\$\$/g, (_, m) => ' ' + m.trim() + ' ').replace(/\$([^$\n]{1,200})\$/g, (_, m) => ' ' + m.trim() + ' ');
  x = x.replace(/\\times/g, '×').replace(/\\div/g, '÷').replace(/\\cdot/g, '·').replace(/\\pm/g, '±')
    .replace(/\\le(q)?/g, '≤').replace(/\\ge(q)?/g, '≥').replace(/\\ne(q)?/g, '≠').replace(/\\approx/g, '≈')
    .replace(/\\infty/g, '∞').replace(/\\circ|\\degree/g, '°').replace(/\\%|\\percent/g, '%')
    .replace(/\\angle/g, '∠').replace(/\\triangle/g, '△').replace(/\\left|\\right/g, '');
  for (let i = 0; i < 4; i++) {
    x = x.replace(/\\[dt]?frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, (_, a, b) => {
      const A = a.trim(), B = b.trim();
      return /^[\d.]+$/.test(A) && /^[\d.]+$/.test(B) ? A + '/' + B : '(' + A + ')/(' + B + ')';
    });
  }
  x = x.replace(/\\sqrt\s*\{([^{}]*)\}/g, (_, a) => '√(' + a.trim() + ')').replace(/\\sqrt\s*(\d)/g, '√$1');
  x = x.replace(/\^\{([^{}]*)\}/g, (_, e) => {
    const m = { 0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹' };
    const s2 = e.trim();
    return /^\d+$/.test(s2) ? s2.replace(/\d/g, (c) => m[c]) : '^' + s2;
  }).replace(/\^(\d)/g, (_, d) => ({ 0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹' })[d]);
  x = x.replace(/\\(?:text|mathrm|mathbf|operatorname)\s*\{([^{}]*)\}/g, '$1').replace(/\\([a-zA-Z]+)/g, '$1');
  x = x.replace(/√\(([^()]*)\)/g, '√$1').replace(/[ \t]{2,}/g, ' ');
  return x.trim();
}
let slState = null;

const SL_SUBJECT = '公务员·申论';
const SL_TYPES = ['全部', '归纳概括', '综合分析', '提出对策', '贯彻执行', '文章写作'];

async function renderShenlunStudio(skipNav) {
  // 材料引用人性化：把 [materialid]5590285[/materialid] 转成「给定资料1/2…」
  const humanizeQ = (txt) => {
    const map = new Map();
    return String(txt || '').replace(/给定资料\s*\[materialid\](\d+)\[\/materialid\]/g, (m, id) => {
      if (!map.has('p' + id)) map.set('p' + id, map.size + 1);
      return '给定资料' + map.get('p' + id);
    }).replace(/\[materialid\](\d+)\[\/materialid\]/g, (m, id) => {
      if (!map.has(id)) map.set(id, map.size + 1);
      return '给定资料' + map.get(id);
    }).replace(/\[materialid\]([^\[]*)\[\/materialid\]/g, (m, x) => x);
  };
  if (!skipNav) store.navStack.push({ name: 'shenlun' });
  setView('shenlun');
  // 悬浮摘录条（手机写作时全程可见）
  const floatEx = el('div', '');
  floatEx.id = 'sl-float-ex';
  floatEx.style.display = 'none';
  floatEx.innerHTML = '<button id="sl-float-toggle">摘录 <b id="sl-float-n">0</b> 条</button><div id="sl-float-drawer"></div>';
  document.body.appendChild(floatEx);
  const renderFloatEx = () => {
    const data = loadMarks();
    const ex = data.ex || [];
    const nEl = floatEx.querySelector('#sl-float-n');
    if (nEl) nEl.textContent = ex.length;
    floatEx.style.display = ex.length ? 'block' : 'none';
    const drawer = floatEx.querySelector('#sl-float-drawer');
    if (!drawer) return;
    drawer.innerHTML = ex.map((e, i) => '<div class="sl-float-item" data-i="' + i + '">' + esc(e.text) + '</div>').join('') || '<div class="muted" style="font-size:12px;padding:8px">还没有摘录</div>';
    drawer.querySelectorAll('.sl-float-item').forEach((row) => {
      row.onclick = () => {
        const e = ex[Number(row.dataset.i)];
        const para = document.querySelector('#sl-material p[data-p="' + e.p + '"]');
        if (para) { para.scrollIntoView({ behavior: 'smooth', block: 'center' }); para.classList.add('sl-flash'); setTimeout(() => para.classList.remove('sl-flash'), 1200); }
        drawer.classList.remove('open');
      };
    });
  };
  if (!document.getElementById('sl-float-ex')) document.body.appendChild(floatEx);
  floatEx.querySelector('#sl-float-toggle').onclick = () => {
    const drawer = floatEx.querySelector('#sl-float-drawer');
    if (drawer) drawer.classList.toggle('open');
  };
  $('#app-title').textContent = '申论写作';
  const view = $('#view');
  view.innerHTML = '';
  const draft = slLoadDraft();
  slState = {
    type: draft.type || '全部',
    q: draft.q || '',
    qid: draft.qid || null,
    paperId: draft.paperId || null,
    paperName: draft.paperName || '',
    material: draft.material || '',
    answer: draft.answer || '',
    t0: Date.now(),
    timer: null,
    loading: false,
  };
  const st = slState;

  view.appendChild(el('div', 'card', `
    <h3>${ico('pen', 16)} 申论写作工位</h3>
    <div class="card-sub">按题型随机抽一道申论题（连给定材料一起带出），限时写作、实时字数，写完对照采分点自评，再交给 AI 批改。</div>
    <div class="sd-kinds" id="sl-type">
      ${SL_TYPES.map((t) => `<span class="chip ${t === st.type ? 'on' : ''}" data-t="${esc(t)}">${esc(t)}</span>`).join('')}
    </div>
    <div class="sl-row">
      <button class="btn btn-primary" id="sl-pick">${ico('refresh', 15)} 换一题（随机）</button>
      <button class="btn btn-ghost" id="sl-kwd">${ico('target', 15)} 关键词微练</button>
      <button class="btn btn-ghost" id="sl-rubric">${ico('clipboard', 15)} 看采分点</button>
    </div>
  `));

  // 材料区（申论的核心，必须显示）
  const matCard = el('div', 'card');
  matCard.innerHTML = `<h3>${ico('bookOpen', 16)} 给定材料 <span class="muted" id="sl-mat-meta"></span></h3>
    <div class="sl-readbar"><button class="btn btn-ghost btn-sm" id="sl-mat-reader">⛶ 全屏读材料</button><span class="muted" style="font-size:11.5px">手机上看材料：大字整屏 · 上下滑动</span></div>
    <div class="sl-material" id="sl-material"><span class="muted">正在抽题…</span></div>
    <div class="sl-ex" id="sl-excerpts"></div>
    <button class="btn btn-ghost btn-sm" id="sl-mat-toggle" style="margin-top:8px;display:none">展开全部材料</button>`;
  const splitWrap = el('div', 'sl-split');
  view.appendChild(splitWrap);
  const splitLeft = el('div', 'sl-left');
  splitWrap.appendChild(splitLeft);
  splitLeft.appendChild(matCard);

  const qCard = el('div', 'card');
  qCard.innerHTML = `<h3>${ico('fileText', 16)} 作答要求</h3>
    <div class="sl-q" id="sl-q">${st.q ? esc(humanizeQ(st.q)) : '<span class="sl-ph">点「换一题」抽一道申论题；也可以直接在这里粘贴题目</span>'}</div>`;
  splitLeft.appendChild(qCard);
  const splitRight = el('div', 'sl-right');
  splitWrap.appendChild(splitRight);

  const writeCard = el('div', 'card');
  writeCard.innerHTML = `
    <h3>${ico('note', 16)} 写作区</h3>
    <textarea class="sl-input" id="sl-input" placeholder="在这里写作…（自动保存草稿）">${esc(st.answer || '')}</textarea>
    <div class="sl-foot">
      <span id="sl-count">0 字</span>
      <span id="sl-limit"></span>
      <span id="sl-timer">00:00</span>
    </div>
    <div class="sl-row">
      <button class="btn btn-primary" id="sl-grade">${ico('sparkles', 15)} 提交 AI 批改</button>
      <button class="btn btn-ghost" id="sl-selfcheck">${ico('checkCircle', 15)} 采分点自评</button>
    </div>`;
  splitRight.appendChild(writeCard);

  const resultBox = el('div', 'card');
  resultBox.id = 'sl-result';
  resultBox.style.display = 'none';
  view.appendChild(resultBox);

  // ---------- 材料区：分段 + 划词标注（高亮/下划线/摘录）+ 摘录板 ----------
  const markKey = () => 'sl-marks-' + ((st.paperId || '') + '|' + String(st.q || '').slice(0, 24));
  const loadMarks = () => { try { return JSON.parse(localStorage.getItem(markKey()) || '{"marks":[],"ex":[]}'); } catch { return { marks: [], ex: [] }; } };
  const saveMarks = (m) => { try { localStorage.setItem(markKey(), JSON.stringify(m)); } catch { /* 忽略 */ } };

  const renderExcerpts = () => {
    const panel = $('#sl-excerpts');
    if (!panel) return;
    const data = loadMarks();
    const ex = data.ex || [];
    if (!ex.length) { panel.innerHTML = '<div class="muted" style="font-size:12px">选中材料里的句子 → 点「摘录」，关键句会汇总到这里，写的时候不用来回翻。</div>'; return; }
    panel.innerHTML = '<div class="sl-ex-title">摘录（' + ex.length + '）<button class="btn btn-ghost btn-sm" id="sl-ex-clear" style="margin-left:8px;padding:2px 8px">清空</button></div>' +
      ex.map((e, i) => '<div class="sl-ex-item" data-i="' + i + '"><span class="sl-ex-idx">' + (i + 1) + '</span><span class="sl-ex-txt">' + esc(e.text) + '</span><button class="sl-ex-del" data-i="' + i + '" title="删除">✕</button></div>').join('');
    const clr = $('#sl-ex-clear');
    if (clr) clr.onclick = () => { const d = loadMarks(); d.ex = []; saveMarks(d); renderMaterial(); };
    panel.querySelectorAll('.sl-ex-del').forEach((b) => {
      b.onclick = (ev) => { ev.stopPropagation(); const d = loadMarks(); d.ex.splice(Number(b.dataset.i), 1); saveMarks(d); renderMaterial(); };
    });
    panel.querySelectorAll('.sl-ex-item').forEach((row) => {
      row.onclick = () => {
        const e = ex[Number(row.dataset.i)];
        const para = document.querySelector('#sl-material p[data-p="' + e.p + '"]');
        if (para) { para.scrollIntoView({ behavior: 'smooth', block: 'center' }); para.classList.add('sl-flash'); setTimeout(() => para.classList.remove('sl-flash'), 1200); }
    renderFloatEx();
      };
    });
  };

  const renderMaterial = () => {
    const box = $('#sl-material');
    const meta = $('#sl-mat-meta');
    const toggle = $('#sl-mat-toggle');
    if (!box) return;
    if (!st.material) {
      box.innerHTML = '<span class="muted">此题暂未采集到给定材料（题库材料库缺失该卷），可自己粘贴材料，或换一题。</span>';
      if (meta) meta.textContent = st.paperName ? '· ' + st.paperName : '';
      if (toggle) toggle.style.display = 'none';
      return;
    }
    const data = loadMarks();
    const paras = String(st.material).split(/\n{2,}/).filter((x) => x.trim());
    const renderPara = (txt, pi) => {
      const marks = (data.marks || []).filter((m) => m.p === pi).sort((a, b) => a.s - b.s);
      if (!marks.length) return esc(txt);
      let out = ''; let cur = 0;
      for (const m of marks) {
        const a = Math.max(0, Math.min(txt.length, m.s));
        const b = Math.max(a, Math.min(txt.length, m.e));
        if (a > cur) out += esc(txt.slice(cur, a));
        const seg = esc(txt.slice(a, b));
        out += m.t === 'ul' ? '<span class="sl-ul">' + seg + '</span>' : '<mark class="sl-hl">' + seg + '</mark>';
        cur = b;
      }
      if (cur < txt.length) out += esc(txt.slice(cur));
      return out;
    };
    box.innerHTML = paras.map((t, i) => '<p data-p="' + i + '">' + renderPara(t.trim(), i) + '</p>').join('');
    if (meta) {
      const nMark = (data.marks || []).length + (data.ex || []).length;
      meta.textContent = '· ' + st.material.replace(/\s/g, '').length + ' 字' + (st.paperName ? ' · ' + st.paperName : '') + (nMark ? ' · 已标注 ' + nMark + ' 处' : '');
    }
    const longText = false; // 不再自动折叠：材料一律展开，靠容器滚动
    if (toggle) {
      toggle.style.display = longText ? 'inline-flex' : 'none';
      box.classList.toggle('collapsed', longText);
      toggle.textContent = box.classList.contains('collapsed') ? '展开全部材料' : '收起材料';
      toggle.onclick = () => {
        box.classList.toggle('collapsed');
        toggle.textContent = box.classList.contains('collapsed') ? '展开全部材料' : '收起材料';
      };
    }
    renderExcerpts();
    renderFloatEx();
    // 兜底：题干里若还有 [materialid] 标记，统一换成「给定资料N」
    const slq = document.getElementById('sl-q');
    if (slq && /\[materialid\]/.test(slq.textContent || '')) {
      const __cleanSlQ = humanizeQ(slq.textContent || '');
      slq.textContent = __cleanSlQ;
    }
  };

  // 划词工具条
  const markBar = el('div', '');
  markBar.id = 'sl-markbar';
  markBar.style.display = 'none';
  markBar.innerHTML = '<button data-act="hl">高亮</button><button data-act="ul">下划线</button><button data-act="ex">摘录</button><button data-act="del">取消标注</button>';
  document.body.appendChild(markBar);
  let pendingSel = null;
  const hideBar = () => { markBar.style.display = 'none'; pendingSel = null; };
  const applyMark = (act) => {
    if (!pendingSel) return;
    const pi = pendingSel.pi, text = pendingSel.text, stx = pendingSel.s, en = pendingSel.e;
    const d = loadMarks();
    if (act === 'ex') {
      d.ex = d.ex || [];
      if (!d.ex.some((x) => x.text === text)) d.ex.push({ p: pi, text });
    } else if (act === 'del') {
      d.marks = (d.marks || []).filter((m) => !(m.p === pi && m.s < en && m.e > stx));
    } else {
      d.marks = d.marks || [];
      d.marks.push({ p: pi, s: stx, e: en, t: act });
      d.marks.sort((a, b) => (a.p - b.p) || (a.s - b.s));
    }
    saveMarks(d);
    hideBar();
    try { window.getSelection()?.removeAllRanges(); } catch { /* 忽略 */ }
    renderMaterial();
  };
  markBar.querySelectorAll('button').forEach((b) => { b.onclick = () => applyMark(b.dataset.act); });
  document.addEventListener('mouseup', () => {
    setTimeout(() => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed) return;
      const range = sel.getRangeAt(0);
      const node = range.commonAncestorContainer;
      const host = node.nodeType === 1 ? node : node.parentElement;
      const para = host && host.closest ? (host.closest('#sl-material p') || host.closest('.kw-mat-body p')) : null;
      if (!para) return;
      const pi = Number(para.dataset.p);
      const pre = document.createRange();
      pre.selectNodeContents(para);
      try { pre.setEnd(range.startContainer, range.startOffset); } catch { return; }
      const sIdx = pre.toString().length;
      const text = sel.toString().trim();
      if (!text) return;
      pendingSel = { pi, text, s: sIdx, e: sIdx + sel.toString().length };
      const rect = range.getBoundingClientRect();
      markBar.style.display = 'flex';
      markBar.style.top = Math.max(8, rect.top - 44 + window.scrollY) + 'px';
      markBar.style.left = Math.min(window.innerWidth - 300, Math.max(8, rect.left)) + 'px';
    }, 10);
  });
  const input = $('#sl-input');
  const refreshCount = () => {
    const n = (input.value || '').replace(/\s/g, '').length;
    const cnt = $('#sl-count');
    if (cnt) cnt.textContent = `${n} 字`;
    const lim = String(st.q).match(/(?:不超过|不多于|限定|字数)\s*(\d{2,4})\s*字/);
    const limEl = $('#sl-limit');
    if (limEl) {
      if (lim) {
        limEl.textContent = `（上限 ${lim[1]} 字${n > Number(lim[1]) ? ' · 已超' : ''}）`;
        limEl.style.color = n > Number(lim[1]) ? 'var(--red)' : 'var(--text-3)';
      } else { limEl.textContent = ''; }
    }
  };
  input.oninput = () => { st.answer = input.value; refreshCount(); slSaveDraft(st); };
  refreshCount();
  renderMaterial();

  // 计时
  if (st.timer) clearInterval(st.timer);
  st.timer = setInterval(() => {
    if (store.state.view !== 'shenlun') { clearInterval(st.timer); return; }
    const s = Math.floor((Date.now() - st.t0) / 1000);
    const t = $('#sl-timer');
    if (t) t.textContent = `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  }, 1000);

  // ---------- 抽题 ----------
  const pick = async () => {
    if (st.loading) return;
    st.loading = true;
    const btn = $('#sl-pick');
    if (btn) { btn.disabled = true; btn.innerHTML = `${ico('refresh', 15)} 抽题中…`; }
    const box = $('#sl-material');
    if (box) box.innerHTML = '<span class="muted">正在抽题…</span>';
    try {
      const sub = st.type === '全部' ? '' : st.type;
      const r = await api(`/api/shenlun/random?subject=${encodeURIComponent(SL_SUBJECT)}&sub=${encodeURIComponent(sub)}`);
      if (!r || !r.question) { toast((r && r.notice) || '没抽到题目'); return; }
      const q = r.question;
      st.qid = q.questionId ?? q.id;
      st.paperId = q.paperId ?? null;
      st.paperName = r.paperName || '';
      st.q = stripHtml(q.contentHtml || q.content || '');
      st.material = r.material || '';
      st.answer = '';
      const qBox = $('#sl-q');
      if (qBox) qBox.textContent = st.q || '（本题题干为空）';
      if (input) input.value = '';
      refreshCount();
      renderMaterial();
      slSaveDraft(st);
      toast('已换一题');
    } catch (e) {
      toast('抽题失败：' + e.message);
      if (box) box.innerHTML = `<span class="muted">抽题失败：${esc(e.message)}</span>`;
    } finally {
      st.loading = false;
      if (btn) { btn.disabled = false; btn.innerHTML = `${ico('refresh', 15)} 换一题（随机）`; }
    }
  };

  view.querySelectorAll('#sl-type .chip').forEach((chip) => {
    chip.onclick = () => {
      view.querySelectorAll('#sl-type .chip').forEach((c) => c.classList.toggle('on', c === chip));
      st.type = chip.dataset.t;
      slSaveDraft(st);
      pick();
    };
  });
  $('#sl-pick').onclick = pick;
  if ($('#sl-kwd')) $('#sl-kwd').onclick = () => renderKeywordDrill();
  $('#sl-rubric').onclick = () => openRubricSheet(st.type === '全部' ? '归纳概括' : st.type);
  $('#sl-selfcheck').onclick = () => openRubricSheet(st.type === '全部' ? '归纳概括' : st.type, true);

  // ---------- AI 批改 + 改写复评循环（对比 → 改写 → 复评） ----------
  const revKey = () => 'sl_revs_v1::' + (st.qid || String(st.q || '').slice(0, 30));
  const loadRevs = () => { try { return JSON.parse(localStorage.getItem(revKey()) || 'null') || { versions: [] }; } catch { return { versions: [] }; } };
  const saveRevs = (d) => { try { localStorage.setItem(revKey(), JSON.stringify(d)); } catch { /* 忽略 */ } };
  const parseScore = (t) => {
    const m = String(t || '').match(/【总分】\s*(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)/);
    return m ? { score: Number(m[1]), full: Number(m[2]) } : null;
  };
  const splitSent = (t) => String(t || '').replace(/\s+/g, ' ').split(/(?<=[。！？!?；;])|\n+/).map((x) => x.trim()).filter(Boolean);
  const diffSent = (a, b) => {
    const A = splitSent(a), B = splitSent(b);
    const dp = Array.from({ length: A.length + 1 }, () => new Array(B.length + 1).fill(0));
    for (let i = A.length - 1; i >= 0; i--) for (let j = B.length - 1; j >= 0; j--) dp[i][j] = A[i] === B[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    const out = []; let i = 0, j = 0;
    while (i < A.length && j < B.length) {
      if (A[i] === B[j]) { out.push({ t: 'same', v: A[i] }); i++; j++; }
      else if (dp[i + 1][j] >= dp[i][j + 1]) { out.push({ t: 'del', v: A[i] }); i++; }
      else { out.push({ t: 'add', v: B[j] }); j++; }
    }
    while (i < A.length) out.push({ t: 'del', v: A[i++] });
    while (j < B.length) out.push({ t: 'add', v: B[j++] });
    return out;
  };
  const revBox = el('div'); revBox.id = 'sl-rev'; revBox.style.display = 'none'; view.appendChild(revBox);

  const showRevCompare = (versions) => {
    const a = versions[versions.length - 2], b = versions[versions.length - 1];
    const ds = diffSent(a.text, b.text);
    const adds = ds.filter((x) => x.t === 'add').length, dels = ds.filter((x) => x.t === 'del').length;
    const dScore = (a.score != null && b.score != null) ? (b.score - a.score) : null;
    const dChar = [...b.text].length - [...a.text].length;
    revBox.style.display = 'block';
    revBox.innerHTML = `
      <h3>${ico('chart', 16)} 第 ${versions.length - 1} 版 → 第 ${versions.length} 版 对比</h3>
      <div style="display:flex;flex-wrap:wrap;gap:8px;margin:6px 0 10px">
        <span class="chip">得分 ${a.score != null ? a.score : '—'} → ${b.score != null ? b.score : '—'}${dScore != null ? ` <b style="color:${dScore > 0 ? 'var(--green)' : (dScore < 0 ? 'var(--red)' : 'var(--text-2)')}">${dScore > 0 ? '+' : ''}${dScore}</b>` : ''}</span>
        <span class="chip">字数 ${[...a.text].length} → ${[...b.text].length} <b>${dChar >= 0 ? '+' : ''}${dChar}</b></span>
        <span class="chip">新增 ${adds} 句 · 删除 ${dels} 句</span>
      </div>
      <div class="rev-diff">
        ${ds.map((x) => `<div class="rev-line ${x.t}">${x.t === 'add' ? '+' : x.t === 'del' ? '−' : '·'} ${esc(x.v)}</div>`).join('')}
      </div>
      <details style="margin-top:8px"><summary class="muted" style="font-size:12px;cursor:pointer">看第 ${versions.length - 1} 版的批改意见</summary><div class="sl-result-body">${esc(a.result || '')}</div></details>
    `;
    revBox.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  };

  $('#sl-grade').onclick = async () => {
    const text = (input.value || '').trim();
    if (!text) { toast('先写点内容再提交'); return; }
    const btn = $('#sl-grade');
    btn.disabled = true;
    btn.innerHTML = `${ico('pen', 15)} 批改中…（最久约 3 分钟）`;
    resultBox.style.display = 'block';
    resultBox.innerHTML = '<div class="spinner"></div>';
    revBox.style.display = 'none';
    try {
      const body = { content: text };
      if (st.qid) body.questionId = st.qid;
      if (st.material) body.material = st.material;   // 给定材料（此前误传了题干）
      const r = await api('/api/ai/grade', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      if (r.result) {
        const parsed = parseScore(r.result);
        const revs = loadRevs();
        const prev = revs.versions[revs.versions.length - 1] || null;
        revs.versions.push({ text, at: Date.now(), score: parsed ? parsed.score : null, full: parsed ? parsed.full : (r.fullScore ? Number(r.fullScore) : null), result: r.result });
        saveRevs(revs);
        const n = revs.versions.length;
        const delta = (prev && prev.score != null && parsed) ? (parsed.score - prev.score) : null;
        resultBox.innerHTML = `
          <h3>${ico('sparkles', 16)} AI 批改结果 <span class="muted" style="font-size:12px">第 ${n} 版${parsed ? ` · 得分 ${parsed.score}/${parsed.full}` : ''}${delta != null ? `（较上一版 ${delta > 0 ? '+' : ''}${delta}）` : ''}</span></h3>
          ${r.fullScore ? `<div class="card-sub">本题满分 ${esc(r.fullScore)} 分</div>` : ''}
          <div class="sl-result-body">${esc(r.result)}</div>
          <div class="sl-row" style="margin-top:10px">
            <button class="btn btn-primary btn-sm" id="sl-rewrite">${ico('pen', 14)} 按建议改下一版</button>
            ${prev ? `<button class="btn btn-ghost btn-sm" id="sl-cmp">${ico('chart', 14)} 与上一版对比</button>` : ''}
          </div>`;
        const rw = resultBox.querySelector('#sl-rewrite');
        if (rw) rw.onclick = () => {
          input.value = text;
          input.focus();
          input.scrollIntoView({ behavior: 'smooth', block: 'center' });
          revBox.style.display = 'block';
          revBox.innerHTML = '<div class="card-sub" style="margin:0 0 6px">✏️ 改写模式：在原文基础上按「修改建议」改，改完再点「提交 AI 批改」→ 自动与上一版对比。</div>';
        };
        const cm = resultBox.querySelector('#sl-cmp');
        if (cm) cm.onclick = () => showRevCompare(revs.versions);
        if (n >= 2) showRevCompare(revs.versions);
      } else {
        resultBox.innerHTML = `<h3 style="color:var(--red)">${ico('alert', 16)} ${esc(r.notice || '批改失败')}</h3>`;
      }
    } catch (e) {
      resultBox.innerHTML = `<h3 style="color:var(--red)">${ico('xCircle', 16)} ${esc(e.message)}</h3>`;
    }
    btn.disabled = false;
    btn.innerHTML = `${ico('sparkles', 15)} 提交 AI 批改`;
  };
  // 全屏读材料（手机端友好：大字、整屏滑动、不遮挡写作）
  const openMaterialReader = () => {
    if (!st.material) { toast('这道题还没有给定材料'); return; }
    const src = $('#sl-material');
    if (!src) return;
    const ov = el('div', 'sl-reader');
    ov.id = 'sl-reader';
    ov.innerHTML = '<div class="sl-reader-bar"><b>给定材料</b><span class="muted">' + st.material.replace(/\s/g, '').length + ' 字 · 上下滑动阅读</span><button class="btn btn-ghost btn-sm" id="sl-reader-rate">1x</button><button class="btn btn-ghost btn-sm" id="sl-reader-tts">🔊 朗读</button><button class="btn btn-primary btn-sm" id="sl-reader-close">返回写作</button></div><div class="sl-reader-body">' + src.innerHTML + '</div>';
    document.body.appendChild(ov);
    document.body.style.overflow = 'hidden';
    // 语音朗读（Web Speech API；1x → 1.25x → 1.5x → 2x）
    const synth = ('speechSynthesis' in window) ? window.speechSynthesis : null;
    let ttsRate = 1, ttsChunks = [], ttsIdx = 0, ttsOn = false;
    const ttsBtn = ov.querySelector('#sl-reader-tts');
    const rateBtn = ov.querySelector('#sl-reader-rate');
    const stopTts = () => { ttsOn = false; try { if (synth) synth.cancel(); } catch { /* ignore */ } if (ttsBtn) ttsBtn.textContent = '🔊 朗读'; };
    const speakNext = () => {
      if (!ttsOn || !synth) return;
      if (ttsIdx >= ttsChunks.length) { ttsOn = false; ttsBtn.textContent = '🔊 朗读'; return; }
      const u = new SpeechSynthesisUtterance(ttsChunks[ttsIdx++]);
      u.lang = 'zh-CN';
      u.rate = ttsRate;
      u.onend = () => { if (ttsOn) speakNext(); };
      u.onerror = () => { stopTts(); };
      synth.speak(u);
    };
    if (ttsBtn) ttsBtn.onclick = () => {
      if (!synth) { toast('当前环境不支持语音朗读（App WebView 可能未提供）'); return; }
      if (ttsOn) { stopTts(); return; }
      const txt = String(st.material || '').replace(/\s+/g, ' ').trim();
      if (!txt) return;
      ttsChunks = [];
      for (let i = 0; i < txt.length; i += 160) ttsChunks.push(txt.slice(i, i + 160));
      ttsIdx = 0; ttsOn = true; ttsBtn.textContent = '⏹ 停止朗读';
      try { synth.cancel(); } catch { /* ignore */ }
      speakNext();
    };
    if (rateBtn) rateBtn.onclick = () => {
      ttsRate = ttsRate === 1 ? 1.25 : ttsRate === 1.25 ? 1.5 : ttsRate === 1.5 ? 2 : 1;
      rateBtn.textContent = ttsRate + 'x';
    };
    const close = () => { stopTts(); ov.remove(); document.body.style.overflow = ''; };
    ov.querySelector('#sl-reader-close').onclick = close;
  };
  const mr = $('#sl-mat-reader');
  if (mr) mr.onclick = openMaterialReader;

  // 首屏：没题目就自动抽一道，保证材料立即可见
  if (!st.q || !st.material) pick();
}

function slLoadDraft() {
  try { return JSON.parse(localStorage.getItem('sl_draft_v1') || '{}') || {}; } catch { return {}; }
}
function slSaveDraft(st) {
  try {
    localStorage.setItem('sl_draft_v1', JSON.stringify({
      type: st.type || '全部',
      kind: st.type || '全部',
      q: st.q || '',
      qid: st.qid || null,
      paperId: st.paperId || null,
      paperName: st.paperName || '',
      material: st.material || '',
      answer: st.answer || '',
      savedAt: Date.now(),
    }));
  } catch { /* 隐私模式忽略 */ }
}

/** 采分点弹层：selfCheck=true 时带勾选自评 */
function openRubricSheet(kind, selfCheck) {
  const r = rubricOf(kind);
  const overlay = el('div', 'sheet-overlay');
  const totalW = r.dims.reduce((s, d) => s + d.weight, 0);
  overlay.innerHTML = `
    <div class="sheet sheet-wide">
      <div class="sheet-head"><b>${ico('clipboard', 16)} ${esc(r.name)} · 采分点</b><button class="sheet-close">✕</button></div>
      <div class="card-sub">${esc(r.fullHint)}。按「要点分 → 结构分 → 语言分 → 格式分」的顺序先定档再给分，${selfCheck ? '勾选你已经写到的项，估算自评分' : '写作时逐项对照'}。</div>
      <div class="rb-list" id="rb-list">
        ${r.dims.map((d, i) => `
          <label class="rb-item">
            <input type="checkbox" data-w="${d.weight}" data-i="${i}" ${selfCheck ? '' : 'disabled'}>
            <span class="rb-main">
              <span class="rb-name">${esc(d.name)} <i class="rb-w">${d.weight}%</i></span>
              <span class="rb-tip">${esc(d.tip)}</span>
            </span>
          </label>`).join('')}
      </div>
      ${selfCheck ? '<div class="rb-score" id="rb-score">自评分：0 / 100</div>' : ''}
      <div class="rb-group">常见扣分项</div>
      <ul class="sd-tips">${r.deductions.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>
      <div class="rb-group">结构模板</div>
      <pre class="rb-tpl">${esc(r.template)}</pre>
    </div>`;
  document.body.appendChild(overlay);
  try { const cb = overlay.querySelector('#cfg-custom'); if (cb) cb.checked = localStorage.getItem('paper_with_custom') === '1'; } catch { /* 忽略 */ }
  overlay.querySelector('.sheet-close').onclick = () => overlay.remove();
  overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });
  if (selfCheck) {
    const scoreEl = overlay.querySelector('#rb-score');
    const calc = () => {
      let got = 0;
      overlay.querySelectorAll('#rb-list input:checked').forEach((cb) => { got += Number(cb.dataset.w); });
      scoreEl.textContent = `自评分：${Math.round((got / totalW) * 100)} / 100`;
      scoreEl.style.color = got / totalW >= 0.8 ? 'var(--green)' : got / totalW >= 0.6 ? 'var(--amber)' : 'var(--red)';
    };
    overlay.querySelectorAll('#rb-list input').forEach((cb) => { cb.onchange = calc; });
  }
}

// ============================================================================
// 数量关系专项（2026-12）：真题速练 / 考点专练 / AI 自主命题
//   AI 命题复用「数量关系命题 AI」（可在 AI 设置页单独配置 base_url / api_key / model / prompt），
//   生成结果经规范化后存入自定义题库（custom_batches），因此判分、错题本、收藏、笔记全部复用既有能力。
// ============================================================================
const QTY_SUBJECT = '公务员·行测';
const QTY_GROUP = '数量关系';
const GEN_BATCH_PREFIX = 'AI数量关系';

async function renderQuantity(skipNav) {
  if (!skipNav) store.navStack.push({ name: 'quantity' });
  closeImageOverlays();
  setView('quantity');
  $('#app-title').textContent = '数量关系';
  const view = $('#view');
  view.innerHTML = '<div class="spinner"></div>';
  let chapters = [];
  let batches = [];
  try {
    const [c, b] = await Promise.all([
      api(`/api/chapters?subject=${encodeURIComponent(QTY_SUBJECT)}&mock=0`).catch(() => []),
      api('/api/custom/batches').then((d) => (d.batches || [])).catch(() => []),
    ]);
    chapters = c || [];
    batches = b || [];
  } catch { /* 忽略：按空处理 */ }

  const group = (chapters || []).find((g) => g.group === QTY_GROUP || g.name === QTY_GROUP);
  const totalQ = group ? group.total : 0;
  const doneQ = group ? group.done : 0;
  const subs = (group && group.subs) || [];
  const genBatches = (batches || []).filter((b) => String(b.name || '').startsWith(GEN_BATCH_PREFIX));

  view.innerHTML = '';
  view.appendChild(el('div', 'hero', `
    <div class="hero-eyebrow">QUANTITATIVE · 数量关系</div>
    <div class="hero-title">${totalQ ? `共 ${totalQ} 题` : '开始数量专项'}</div>
    <div class="hero-stats">
      <div class="hero-stat"><div class="hs-num">${doneQ}</div><div class="hs-label">已做</div></div>
      <div class="hero-stat"><div class="hs-num">${totalQ ? Math.round((doneQ / totalQ) * 100) : 0}%</div><div class="hs-label">完成度</div></div>
      <div class="hero-stat"><div class="hs-num">${genBatches.length}</div><div class="hs-label">AI 生成批次</div></div>
    </div>
  `));

  const quickCard = el('div', 'card', `
    <h3>${ico('zap', 16)} 真题速练</h3>
    <div class="card-sub">数量关系是行测的分水岭：会做的题 1 分钟拿分，不会的题要敢于放弃。先用真题练节奏。</div>
    <div class="sl-row">
      <button class="btn btn-primary" id="qty-15">${ico('play', 15)} 练 15 题</button>
      <button class="btn btn-ghost" id="qty-10">${ico('clock', 15)} 10 题 · 限时 15 分钟</button>
    </div>
  `);
  view.appendChild(quickCard);
  $('#qty-15').onclick = () => renderPractice(QTY_SUBJECT, null, null, '0', false, QTY_GROUP, '全部');
  $('#qty-10').onclick = () => startQuantityTimed(10, 15);

  if (subs.length) {
    const subCard = el('div', 'card', `
      <h3>${ico('grid', 16)} 考点专练</h3>
      <div class="card-sub">按考点单独突破：同一类题共用一种解法模型，练 10-15 题最容易形成肌肉记忆。</div>
      <div class="sd-kinds" id="qty-subs">
        ${subs.map((s) => `<span class="chip" data-sub="${esc(s.name)}">${esc(s.name)}<b class="qty-n">${s.total}</b></span>`).join('')}
      </div>
    `);
    view.appendChild(subCard);
    view.querySelectorAll('#qty-subs .chip').forEach((chip) => {
      chip.onclick = () => renderPractice(QTY_SUBJECT, null, null, '0', false, QTY_GROUP, chip.dataset.sub);
    });
  }

  const aiCard = el('div', 'card', `
    <h3>${ico('sparkles', 16)} AI 自主命题</h3>
    <div class="card-sub">让「数量关系命题 AI」按题库真题风格原创新题（不重复真题、数据真实、选项带干扰），生成后直接入库练习，判分与错题本完全复用。</div>
    <div class="sl-row">
      <button class="btn btn-primary" id="qty-gen">${ico('flask', 15)} 生成新题</button>
      <button class="btn btn-ghost" id="qty-ai-config">${ico('sliders', 15)} 配置命题 AI</button>
    </div>
    <div class="qty-tip">提示：生成需要联网，并先在「AI 设置」给「数量关系命题 AI」填 api_key；temperature 建议 0.8-1.0 以保证新颖度。</div>
  `);
  view.appendChild(aiCard);
  $('#qty-gen').onclick = () => openQuantityGenSheet();
  $('#qty-ai-config').onclick = () => renderAiSettings();

  if (genBatches.length) {
    const listCard = el('div', 'card');
    listCard.innerHTML = `<h3>${ico('database', 16)} 我生成的题</h3>
      <div class="daily-arts">${genBatches.map((b) => `
        <div class="daily-art" data-id="${b.id}" data-name="${esc(b.name)}">
          <span class="da-idx">${b.count}</span>
          <span class="da-title">${esc(b.name)}</span>
          <span class="da-len">${esc(b.subject || '')}</span>
        </div>`).join('')}</div>`;
    listCard.querySelectorAll('.daily-art').forEach((row) => {
      row.onclick = () => customPractice(Number(row.dataset.id), row.dataset.name);
    });
    view.appendChild(listCard);
  }
}

/** 限时练习：进入做题页并开启倒计时 */
async function startQuantityTimed(n, minutes) {
  try {
    const qs = await api(`/api/practice?subject=${encodeURIComponent(QTY_SUBJECT)}&group=${encodeURIComponent(QTY_GROUP)}&sub=${encodeURIComponent('全部')}&n=${n}&mock=0`);
    if (!qs || !qs.length) { toast('没取到题目'); return; }
    if (!skipNav) store.navStack.push({ name: 'quantity' });
    enterQuiz(qs, QTY_SUBJECT, 'chapter', QTY_GROUP, '0', minutes * 60);
  } catch (e) { toast('取题失败：' + e.message); }
}

/** AI 命题参数弹层 */
function openQuantityGenSheet() {
  const overlay = el('div', 'sheet-overlay');
  overlay.innerHTML = `
    <div class="sheet">
      <div class="sheet-head"><b>${ico('flask', 16)} AI 生成数量关系题</b><button class="sheet-close">✕</button></div>
      <div class="cfg-group">题量</div>
      <div class="cfg-row"><div class="chip-row" id="qg-count">
        ${[3, 5, 8, 10].map((n) => `<span class="chip ${n === 5 ? 'on' : ''}" data-n="${n}">${n} 题</span>`).join('')}
      </div></div>
      <div class="cfg-group" style="margin-top:14px">难度</div>
      <div class="cfg-row"><div class="chip-row" id="qg-diff">
        <span class="chip" data-d="easy">简单</span>
        <span class="chip on" data-d="balanced">中等</span>
        <span class="chip" data-d="hard">偏难</span>
      </div></div>
      <div class="cfg-note" style="margin-top:12px">生成的是原创题，不保证与真题同源；不满意可再生成一批（每次结果不同）。</div>
      <button class="btn btn-primary btn-block" id="qg-run" style="margin-top:16px">${ico('sparkles', 15)} 开始生成</button>
    </div>`;
  document.body.appendChild(overlay);
  try { const cb = overlay.querySelector('#cfg-custom'); if (cb) cb.checked = localStorage.getItem('paper_with_custom') === '1'; } catch { /* 忽略 */ }
  overlay.querySelector('.sheet-close').onclick = () => overlay.remove();
  overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });
  overlay.querySelectorAll('#qg-count .chip').forEach((c) => {
    c.onclick = () => overlay.querySelectorAll('#qg-count .chip').forEach((x) => x.classList.toggle('on', x === c));
  });
  overlay.querySelectorAll('#qg-diff .chip').forEach((c) => {
    c.onclick = () => overlay.querySelectorAll('#qg-diff .chip').forEach((x) => x.classList.toggle('on', x === c));
  });
  $('#qg-run').onclick = () => {
    const count = Number(overlay.querySelector('#qg-count .chip.on')?.dataset.n || 5);
    const difficulty = overlay.querySelector('#qg-diff .chip.on')?.dataset.d || 'balanced';
    overlay.remove();
    runQuantityGen(count, difficulty);
  };
}

/** 调用 AI 生成 → 预览 */
async function runQuantityGen(count, difficulty) {
  setView('quantity-gen');
  $('#app-title').textContent = 'AI 命题中';
  const view = $('#view');
  view.innerHTML = `<div class="spinner"></div><div style="text-align:center;font-size:12px;color:var(--text-3);margin-top:8px">正在让 AI 按真题风格命题…（约 10-40 秒）</div>`;
  try {
    const r = await api('/api/ai/generate-quantity', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ count, difficulty, chapters: [] }),
    });
    const qs = (r && r.questions) || [];
    if (!qs.length) {
      view.innerHTML = `<div class="empty">${esc((r && r.notice) || '没有生成出题目')}</div>`;
      return;
    }
    renderGenPreview(qs, r.model, { batchPrefix: GEN_BATCH_PREFIX, subject: '数量关系', retry: openQuantityGenSheet });
  } catch (e) {
    view.innerHTML = `<div class="empty">生成失败：${esc(e.message)}</div>`;
  }
}

/** 生成结果预览 */
function renderGenPreview(qs, model, opts) {
  const o = opts || {};
  const batchPrefix = o.batchPrefix || GEN_BATCH_PREFIX;
  const batchSubject = o.subject || '数量关系';
  setView('quantity-gen');
  $('#app-title').textContent = 'AI 生成结果';
  const view = $('#view');
  view.innerHTML = '';
  view.appendChild(el('div', 'card', `
    <h3>${ico('sparkles', 16)} 本次生成 ${qs.length} 题</h3>
    <div class="card-sub">模型：${esc(model || '未知')}。可直接入库练习；入库后也可在「自定义题库」里长期使用。</div>
    <div class="sl-row">
      <button class="btn btn-primary" id="qg-save">${ico('save', 15)} 全部存入题库并练习</button>
      <button class="btn btn-ghost" id="qg-retry">${ico('refresh', 15)} 再生成一批</button>
    </div>
  `));
  const list = el('div', 'card');
  list.innerHTML = `<div class="qty-preview">${qs.map((q, i) => `
    <div class="qp-item">
      <div class="qp-head"><b>${i + 1}.</b> ${esc(q.prompt)}</div>
      <div class="qp-opts">${(q.options || []).map((o) => `<div>${esc(o)}</div>`).join('')}</div>
      <div class="qp-ans">答案：<b>${esc(q.answer)}</b></div>
      ${q.analysis ? `<details class="qp-ana"><summary>看解析</summary><div>${esc(q.analysis)}</div></details>` : ''}
    </div>`).join('')}</div>`;
  view.appendChild(list);
  $('#qg-save').onclick = () => saveGeneratedBatch(qs, batchPrefix, batchSubject);
  $('#qg-retry').onclick = () => (o.retry ? o.retry() : openQuantityGenSheet());
}

/** 存入自定义题库并开始练习 */
async function saveGeneratedBatch(qs, batchPrefix, batchSubject) {
  const now = new Date();
  const p = (n) => String(n).padStart(2, '0');
  const name = `${batchPrefix}·${now.getMonth() + 1}/${now.getDate()} ${p(now.getHours())}:${p(now.getMinutes())}`;
  try {
    const r = await api('/api/custom/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, subject: batchSubject, questions: qs }),
    });
    if (!r || r.id == null) { toast('入库失败'); return; }
    toast(`已存入题库：${qs.length} 题`);
    customPractice(Number(r.id), r.name || name);
  } catch (e) { toast('入库失败：' + e.message); }
}

// ============================================================================
// 言语理解专项（2026-12）：真题速练 / 考点专练 / 用 AI 时政常识库出题
//   素材改为「时政常识库」里的「AI 时政」条目（标题 + 正文），
//   按行测真题考法（逻辑填空 / 片段阅读 / 语句表达）出题，生成后存自定义题库。
// ============================================================================
const VERBAL_SUBJECT = '公务员·行测';
const VERBAL_GROUP = '言语理解与表达';
const VERBAL_BATCH_PREFIX = 'AI言语';

/** AI 时政常识库 → 言语出题素材池（仅 kind=shizheng；标题 + 正文 + AI 见解） */
function verbalArticlePool(items) {
  return (Array.isArray(items) ? items : [])
    .filter((it) => it && String(it.kind || '') === 'shizheng' && String(it.title || '').trim() && String(it.body || '').trim())
    .map((it) => ({
      id: it.id,
      title: String(it.title || '').trim(),
      paras: [String(it.body || '').trim()],
      date: String(it.created_at || '').slice(0, 10),
      kind: 'AI 时政',
      insight: String(it.insight || ''),
      tag: String(it.tag || ''),
    }));
}

/** 随机抽 n 条不重复的 AI 时政素材 */
async function pickAiShizhengForVerbal(n = 1) {
  let d = null;
  try { d = await api('/api/ai-daily?kind=shizheng'); } catch { d = null; }
  const pool = verbalArticlePool((d && d.items) || []);
  if (!pool.length) return [];
  const want = Math.max(1, Math.min(Number(n) || 1, pool.length));
  const copy = pool.slice();
  const picked = [];
  while (picked.length < want && copy.length) {
    const i = Math.floor(Math.random() * copy.length);
    picked.push(copy.splice(i, 1)[0]);
  }
  return picked;
}

async function renderVerbal(skipNav) {
  if (!skipNav) store.navStack.push({ name: 'verbal' });
  closeImageOverlays();
  setView('verbal');
  $('#app-title').textContent = '言语理解';
  const view = $('#view');
  view.innerHTML = '<div class="spinner"></div>';
  let chapters = [];
  let batches = [];
  try {
    const [c, b] = await Promise.all([
      api(`/api/chapters?subject=${encodeURIComponent(VERBAL_SUBJECT)}&mock=0`).catch(() => []),
      api('/api/custom/batches').then((d) => (d.batches || [])).catch(() => []),
    ]);
    chapters = c || [];
    batches = b || [];
  } catch { /* 按空处理 */ }
  const group = (chapters || []).find((g) => g.group === VERBAL_GROUP || g.name === VERBAL_GROUP);
  const totalQ = group ? group.total : 0;
  const doneQ = group ? group.done : 0;
  const subs = (group && group.subs) || [];
  const genBatches = (batches || []).filter((b) => String(b.name || '').startsWith(VERBAL_BATCH_PREFIX));

  view.innerHTML = '';
  view.appendChild(el('div', 'hero', `
    <div class="hero-eyebrow">VERBAL · 言语理解与表达</div>
    <div class="hero-title">${totalQ ? `共 ${totalQ} 题` : '开始言语专项'}</div>
    <div class="hero-stats">
      <div class="hero-stat"><div class="hs-num">${doneQ}</div><div class="hs-label">已做</div></div>
      <div class="hero-stat"><div class="hs-num">${totalQ ? Math.round((doneQ / totalQ) * 100) : 0}%</div><div class="hs-label">完成度</div></div>
      <div class="hero-stat"><div class="hs-num">${genBatches.length}</div><div class="hs-label">AI 生成批次</div></div>
    </div>
  `));

  view.appendChild(el('div', 'card', `
    <h3>${ico('zap', 16)} 真题速练</h3>
    <div class="card-sub">言语是行测分值最高的模块之一，也最容易被"语感"带偏——练的时候要能说出错项到底错在哪。</div>
    <div class="sl-row">
      <button class="btn btn-primary" id="vb-15">${ico('play', 15)} 练 15 题</button>
      <button class="btn btn-ghost" id="vb-10">${ico('clock', 15)} 10 题 · 限时 12 分钟</button>
    </div>
  `));
  $('#vb-15').onclick = () => renderPractice(VERBAL_SUBJECT, null, null, '0', false, VERBAL_GROUP, '全部');
  $('#vb-10').onclick = () => startVerbalTimed(10, 12);

  if (subs.length) {
    const subCard = el('div', 'card', `
      <h3>${ico('grid', 16)} 考点专练</h3>
      <div class="card-sub">逻辑填空靠辨析积累、片段阅读靠结构分析、语句表达靠语序规则——分开练更有效。</div>
      <div class="sd-kinds" id="vb-subs">
        ${subs.map((s) => `<span class="chip" data-sub="${esc(s.name)}">${esc(s.name)}<b class="qty-n">${s.total}</b></span>`).join('')}
      </div>
    `);
    view.appendChild(subCard);
    view.querySelectorAll('#vb-subs .chip').forEach((chip) => {
      chip.onclick = () => renderPractice(VERBAL_SUBJECT, null, null, '0', false, VERBAL_GROUP, chip.dataset.sub);
    });
  }

  view.appendChild(el('div', 'card', `
    <h3>${ico('sparkles', 16)} 用 AI 时政素材出题</h3>
    <div class="card-sub">从「时政常识库」的 AI 时政条目里随机取一条（标题 + 正文），交给 AI 按真题考法出言语题：
      逻辑填空（挖原文的词）、片段阅读（主旨/意图/细节）、语句表达（排序/衔接）。素材真实，语感就是考场那个味。</div>
    <div class="sl-row">
      <button class="btn btn-primary" id="vb-gen">${ico('flask', 15)} 选素材并出题</button>
      <button class="btn btn-ghost" id="vb-ai-config">${ico('sliders', 15)} 配置命题 AI</button>
    </div>
    <div class="qty-tip">需要联网，并在「AI 设置 → 言语理解命题 AI」填好 api_key。没有素材时，先去「我的 → 时政常识库 → AI 时政」生成一条。</div>
  `));
  $('#vb-gen').onclick = () => openVerbalGenSheet();
  $('#vb-ai-config').onclick = () => renderAiSettings();

  if (genBatches.length) {
    const listCard = el('div', 'card');
    listCard.innerHTML = `<h3>${ico('database', 16)} 我生成的题</h3>
      <div class="daily-arts">${genBatches.map((b) => `
        <div class="daily-art" data-id="${b.id}" data-name="${esc(b.name)}">
          <span class="da-idx">${b.count}</span>
          <span class="da-title">${esc(b.name)}</span>
          <span class="da-len">${esc(b.subject || '')}</span>
        </div>`).join('')}</div>`;
    listCard.querySelectorAll('.daily-art').forEach((row) => {
      row.onclick = () => customPractice(Number(row.dataset.id), row.dataset.name);
    });
    view.appendChild(listCard);
  }
}

async function startVerbalTimed(n, minutes) {
  try {
    const qs = await api(`/api/practice?subject=${encodeURIComponent(VERBAL_SUBJECT)}&group=${encodeURIComponent(VERBAL_GROUP)}&sub=${encodeURIComponent('全部')}&n=${n}&mock=0`);
    if (!qs || !qs.length) { toast('没取到题目'); return; }
    if (!skipNav) store.navStack.push({ name: 'verbal' });
    enterQuiz(qs, VERBAL_SUBJECT, 'chapter', VERBAL_GROUP, '0', minutes * 60);
  } catch (e) { toast('取题失败：' + e.message); }
}

/** 出题参数弹层：题型 / 题量 / 素材（可换一篇） */
/** 出题参数弹层：题型 / 题量 / 素材篇数（1/2/3 篇混合） */
async function openVerbalGenSheet() {
  const overlay = el('div', 'sheet-overlay');
  overlay.innerHTML = `
    <div class="sheet sheet-wide">
      <div class="sheet-head"><b>${ico('flask', 16)} 用 AI 时政素材出言语题</b><button class="sheet-close">✕</button></div>
      <div class="cfg-group">题型</div>
      <div class="cfg-row"><div class="chip-row" id="vg-type">
        <span class="chip on" data-t="mixed">混合</span>
        <span class="chip" data-t="logic-fill">逻辑填空</span>
        <span class="chip" data-t="reading">片段阅读</span>
        <span class="chip" data-t="sentence">语句表达</span>
      </div></div>
      <div class="cfg-group" style="margin-top:14px">题量</div>
      <div class="cfg-row"><div class="chip-row" id="vg-count">
        ${[3, 5, 8].map((n) => `<span class="chip ${n === 5 ? 'on' : ''}" data-n="${n}">${n} 题</span>`).join('')}
      </div></div>
      <div class="cfg-group" style="margin-top:14px">素材篇数 <span class="cfg-note">多篇混合时每题锁定其中一篇，避免事实串台</span></div>
      <div class="cfg-row"><div class="chip-row" id="vg-multi">
        <span class="chip on" data-n="1">1 篇</span>
        <span class="chip" data-n="2">2 篇混合</span>
        <span class="chip" data-n="3">3 篇混合</span>
      </div></div>
      <div class="cfg-group" style="margin-top:14px">素材</div>
      <div class="vb-material" id="vg-material"><span class="muted">正在挑…</span></div>
      <div class="sl-row">
        <button class="btn btn-ghost" id="vg-shuffle">${ico('refresh', 14)} 换一批</button>
        <button class="btn btn-primary" id="vg-run">${ico('sparkles', 15)} 开始出题</button>
      </div>
    </div>`;
  document.body.appendChild(overlay);
  try { const cb = overlay.querySelector('#cfg-custom'); if (cb) cb.checked = localStorage.getItem('paper_with_custom') === '1'; } catch { /* 忽略 */ }
  overlay.querySelector('.sheet-close').onclick = () => overlay.remove();
  overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });
  overlay.querySelectorAll('#vg-type .chip').forEach((c) => {
    c.onclick = () => overlay.querySelectorAll('#vg-type .chip').forEach((x) => x.classList.toggle('on', x === c));
  });
  overlay.querySelectorAll('#vg-count .chip').forEach((c) => {
    c.onclick = () => overlay.querySelectorAll('#vg-count .chip').forEach((x) => x.classList.toggle('on', x === c));
  });
  let articles = [];
  const currentN = () => Number(overlay.querySelector('#vg-multi .chip.on')?.dataset.n || 1);
  const load = async () => {
    const box = overlay.querySelector('#vg-material');
    if (box) box.innerHTML = '<span class="muted">正在挑素材…</span>';
    try { articles = await pickAiShizhengForVerbal(currentN()); } catch { articles = []; }
    if (!box) return;
    if (!articles.length) {
      box.innerHTML = '<span class="muted">没有可用的 AI 时政素材：先去「我的 → 时政常识库 → AI 时政」生成一条。</span>';
      return;
    }
    box.innerHTML = `<div class="vb-art-title">本次素材 ${articles.length} 篇${articles.length > 1 ? '（混合）' : ''}</div>` +
      articles.map((a, i) => `<div class="vb-art-item">
        <div class="vb-art-title">${i + 1}. ${esc(a.kind)} · ${esc(a.date)}</div>
        <div class="vb-art-body">${esc(a.title)}</div>
        <div class="muted">${(a.paras || []).join('').length} 字</div>
      </div>`).join('');
  };
  await load();
  overlay.querySelectorAll('#vg-multi .chip').forEach((c) => {
    c.onclick = () => {
      overlay.querySelectorAll('#vg-multi .chip').forEach((x) => x.classList.toggle('on', x === c));
      load();
    };
  });
  overlay.querySelector('#vg-shuffle').onclick = () => load();
  overlay.querySelector('#vg-run').onclick = () => {
    if (!articles.length) { toast('没有可用素材'); return; }
    const type = overlay.querySelector('#vg-type .chip.on')?.dataset.t || 'mixed';
    const count = Number(overlay.querySelector('#vg-count .chip.on')?.dataset.n || 5);
    overlay.remove();
    runVerbalGen(type, count, articles);
  };
}

async function runVerbalGen(type, count, articles) {
  setView('verbal-gen');
  $('#app-title').textContent = 'AI 出题中';
  const view = $('#view');
  const list = Array.isArray(articles) ? articles : [];
  const tip = list.length > 1 ? `${list.length} 篇混合素材` : '单篇素材';
  view.innerHTML = `<div class="spinner"></div><div style="text-align:center;font-size:12px;color:var(--text-3);margin-top:8px">正在用${tip}出题（约 15-40 秒）</div>`;
  try {
    const payload = { count, type };
    if (list.length === 1) payload.article = { title: list[0].title, text: (list[0].paras || []).join('') };
    else payload.articles = list.map((a) => ({ title: a.title, text: (a.paras || []).join('') }));
    const r = await api('/api/ai/generate-verbal', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const qs = (r && r.questions) || [];
    if (!qs.length) { view.innerHTML = `<div class="empty">${esc((r && r.notice) || '没有生成出题目')}</div>`; return; }
    renderGenPreview(qs, r.model, {
      batchPrefix: VERBAL_BATCH_PREFIX,
      subject: '言语理解',
      retry: () => openVerbalGenSheet(),
    });
  } catch (e) {
    view.innerHTML = `<div class="empty">生成失败：${esc(e.message)}</div>`;
  }
}

// ============================================================================
// 导入增强（2026-12）：资料→技能 / 刷题册→刷题本 / 拍照→错题本
// ============================================================================
const WORKBOOK_SUBJECT = '刷题本';
const PHOTO_WRONG_SUBJECT = '拍照错题';

/** 只提取 PDF 文本（不解析题目），供「资料转技能」用 */
async function extractPdfText(file) {
  const pdfjs = await import('./vendor/pdfjs/pdf.min.js');
  pdfjs.GlobalWorkerOptions.workerSrc = './vendor/pdfjs/pdf.worker.min.js';
  const doc = await pdfjs.getDocument({ data: await file.arrayBuffer() }).promise;
  const pages = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const tc = await page.getTextContent();
    pages.push(normalizePdfChars(pageTextByY(tc.items)));
  }
  return pages.join('\n\n');
}

/** 资料 → 技能：上传 PDF/TXT/MD，AI 总结成 SKILL.md 存进技能库 */
/** 渲染例题卡蒸馏结果（卡片 + 规则卡）+ 一键存进方法库 */
function renderExampleCards(r, sourceText) {
  const host = document.querySelector('#sb-result') || (() => {
    const d = el('div', 'card');
    d.id = 'sb-result';
    document.querySelector('#view').appendChild(d);
    return d;
  })();
  const card = (c, i) => `<div style="border:1px solid var(--border);border-radius:10px;padding:10px;margin:8px 0">
    <div style="font-weight:700;font-size:13.5px">卡 ${i + 1} · ${esc(c.title || '')}${c.inferred ? ' <span class="li-badge">含推断</span>' : ''}</div>
    <div style="font-size:12.5px;line-height:1.85;margin-top:6px">
      ${c.firstMove ? `<div><b>首步动作：</b>${esc(c.firstMove)}</div>` : ''}
      ${c.signal ? `<div><b>判断依据：</b>${esc(c.signal)}</div>` : ''}
      ${c.exclude ? `<div><b>排除过程：</b>${esc(c.exclude)}</div>` : ''}
      ${c.keyStep ? `<div><b>关键一步：</b>${esc(c.keyStep)}</div>` : ''}
      ${c.trap ? `<div><b>陷阱：</b>${esc(c.trap)}</div>` : ''}
      ${c.whyFast ? `<div><b>为什么快：</b>${esc(c.whyFast)}</div>` : ''}
    </div></div>`;
  const rules = (r.rules || []).map((x, i) => `<div style="border-left:3px solid var(--primary);padding:6px 10px;margin:6px 0;font-size:12.5px;line-height:1.8">
    <b>R${i + 1}</b><br>IF ${esc(x.if || '')}<br>THEN ${esc(x.then || '')}<br><span class="muted">BOUNDARY ${esc(x.boundary || '（原文未说明）')}</span></div>`).join('');
  host.innerHTML = `<h3>${ico('target', 16)} 蒸馏结果</h3>
    <div class="card-sub">${(r.cards || []).length} 张决策卡 · ${(r.rules || []).length} 条规则卡${r.note ? ` · ${esc(r.note)}` : ''}</div>
    ${rules ? `<div style="margin-top:8px"><b style="font-size:13px">规则卡</b>${rules}</div>` : ''}
    <div style="margin-top:10px"><b style="font-size:13px">例题卡</b>${(r.cards || []).map(card).join('') || '<div class="muted">原文里没有讲题过程，建议换一份「讲题」的转写稿</div>'}</div>
    <div class="sl-row" style="margin-top:10px">
      <button class="btn btn-primary" id="ec-save">${ico('save', 15)} 存进方法库</button>
      <button class="btn btn-ghost" id="ec-copy">${ico('fileText', 15)} 复制 Markdown</button>
    </div>`;
  host.querySelector('#ec-save').onclick = async () => {
    const name = (document.querySelector('#sb-name')?.value || '').trim() || 'teacher-cards';
    const safe = name.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, '') || 'teacher-cards';
    try {
      const res = await api('/api/skills', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: safe, description: `例题卡蒸馏（${(r.cards || []).length} 卡 / ${(r.rules || []).length} 规则）`, text: r.markdown, files: ['SKILL.md'] }),
      });
      toast(res && res.replaced ? `已覆盖：${safe}` : `已存入方法库：${safe}`);
    } catch (e) { toast('存入失败：' + e.message); }
  };
  host.querySelector('#ec-copy').onclick = async () => {
    try { await navigator.clipboard.writeText(r.markdown); toast('Markdown 已复制'); } catch { toast('复制失败，请手动选择'); }
  };
  host.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

async function renderSkillBuilder(skipNav) {
  if (!skipNav) store.navStack.push({ name: 'skill-builder' });
  setView('skill-builder');
  $('#app-title').textContent = '资料转技能';
  const view = $('#view');
  view.innerHTML = '';
  const st = { name: '', text: '', skill: null };

  view.appendChild(el('div', 'card', `
    <h3>${ico('flask', 16)} 把资料变成技能</h3>
    <div class="card-sub">上传讲义/笔记/教材（PDF、TXT、MD），交给「资料总结员」压缩成一份 SKILL.md，存进技能库后就能给任意 AI 注入。</div>
    <div class="sl-row">
      <label class="btn btn-primary" for="sb-file" style="cursor:pointer">${ico('upload', 15)} 选择文件</label>
      <input type="file" id="sb-file" accept=".pdf,.txt,.md,.markdown" hidden>
      <button class="btn btn-ghost" id="sb-clear" disabled>${ico('trash', 15)} 清空</button>
    </div>
    <div class="muted" id="sb-status">支持 PDF / TXT / Markdown，PDF 建议是文字版（扫描件请用拍照错题里的识图）。</div>
    <div class="cfg-group" style="margin-top:14px">蒸馏类型</div>
    <div class="chip-row" id="sb-kind">
      <span class="chip on" data-k="skill">通用技能</span>
      <span class="chip" data-k="shenlun-method">申论答题方法</span>
      <span class="chip" data-k="example-cards">例题卡（老师思路）</span>
    </div>
    <div class="muted" id="sb-kind-tip">通用技能：什么资料都能整理；申论答题方法：按"题型→审题→材料处理→要点组织→表达模板→易错点"蒸馏；<b>例题卡（老师思路）</b>：从讲题记录里抽「首步动作/判断依据/排除过程/关键一步/陷阱」，一次调用出一整套决策卡 + 带边界的规则卡（约 ¥0.01/份）。</div>
    <div class="cfg-group" style="margin-top:14px">技能名（英文小写连字符）</div>
    <input type="text" class="field-input" id="sb-name" placeholder="如 shuliang-tiku" style="width:100%;box-sizing:border-box">
    <div class="cfg-group" style="margin-top:14px">资料正文（可编辑）</div>
    <textarea class="sl-input" id="sb-text" style="min-height:180px" placeholder="上图选择文件，或直接粘贴资料正文…"></textarea>
    <div class="sl-row">
      <button class="btn btn-primary" id="sb-run">${ico('sparkles', 15)} AI 整理成技能</button>
    </div>
  `));

  const out = el('div', 'card');
  out.innerHTML = `<h3>${ico('fileText', 16)} 生成的 SKILL.md</h3>
    <div class="card-sub">可以直接改，改完再存。存进技能库后，到「AI 设置」把对应 AI 的 skill 填成这个名字即可生效。</div>
    <textarea class="sl-input" id="sb-skill" style="min-height:300px" placeholder="AI 整理结果会出现在这里"></textarea>
    <div class="sl-row">
      <button class="btn btn-primary" id="sb-save" disabled>${ico('save', 15)} 存入技能库</button>
      <button class="btn btn-ghost" id="sb-goto-ai">${ico('sliders', 15)} 去 AI 设置</button>
      <button class="btn btn-ghost" id="sb-goto-lib">${ico('folder', 15)} 方法库</button>
    </div>`;
  view.appendChild(out);

  const status = $('#sb-status');
  const setStatus = (t) => { if (status) status.textContent = t; };

  $('#sb-file').onchange = async (e) => {
    const f = e.target.files && e.target.files[0];
    if (!f) return;
    setStatus(`正在读取 ${f.name}…`);
    try {
      let text = '';
      if (/\.pdf$/i.test(f.name)) text = await extractPdfText(f);
      else text = await f.text();
      st.text = String(text || '').trim();
      st.name = (f.name.replace(/\.[^.]+$/, '') || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24) || 'custom-skill';
      $('#sb-text').value = st.text;
      $('#sb-name').value = st.name;
      setStatus(`已读取 ${f.name}：${st.text.replace(/\s/g, '').length} 字`);
    } catch (err) {
      setStatus('读取失败：' + err.message);
      toast('读取失败：' + err.message);
    }
  };
  document.querySelectorAll('#sb-kind .chip').forEach((c) => {
    c.onclick = () => document.querySelectorAll('#sb-kind .chip').forEach((x) => x.classList.toggle('on', x === c));
  });
  $('#sb-text').oninput = () => { st.text = $('#sb-text').value; };
  $('#sb-name').oninput = () => { st.name = $('#sb-name').value.trim(); };
  $('#sb-clear').onclick = () => {
    st.text = ''; st.skill = null;
    $('#sb-text').value = ''; $('#sb-name').value = ''; $('#sb-skill').value = '';
    $('#sb-save').disabled = true;
    setStatus('已清空');
  };
  $('#sb-run').onclick = async () => {
    const text = ($('#sb-text').value || '').trim();
    const btn = $('#sb-run');
    const kindSel = (document.querySelector('#sb-kind .chip.on')?.dataset.k || 'skill');
    // 例题卡：走专用接口，产出结构化卡片（可预览）→ 同时给出 Markdown 便于存库
    if (kindSel === 'example-cards') {
      btn.disabled = true;
      setStatus('AI 正在抽取决策卡（约 10-30 秒）…');
      try {
        const r = await api('/api/ai/example-cards', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: ($('#sb-name').value || '').trim() || '老师思路', text }),
        });
        if (!r || !r.ok) { setStatus((r && r.notice) || '蒸馏失败'); btn.disabled = false; return; }
        renderExampleCards(r, text);
        btn.disabled = false;
      } catch (e) {
        setStatus('蒸馏失败：' + e.message);
        btn.disabled = false;
      }
      return;
    }
    if (text.length < 50) { toast('资料太短，至少 50 字'); return; }
    btn.disabled = true;
    setStatus('AI 正在整理（长资料约 30-90 秒）…');
    try {
      const r = await api('/api/ai/summarize-skill', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: ($('#sb-name').value || '').trim(), text, kind: (document.querySelector('#sb-kind .chip.on')?.dataset.k || 'skill') }),
      });
      if (!r || !r.skill) { setStatus((r && r.notice) || '整理失败'); toast((r && r.notice) || '整理失败'); return; }
      st.skill = r.skill;
      $('#sb-skill').value = r.skill.text;
      $('#sb-save').disabled = false;
      $('#sb-clear').disabled = false;
      setStatus(`整理完成：技能名 ${r.skill.name}，约 ${r.skill.text.length} 字。请检查后存入技能库。`);
    } catch (e) {
      setStatus('整理失败：' + e.message);
    } finally {
      btn.disabled = false;
    }
  };
  $('#sb-save').onclick = async () => {
    const text = ($('#sb-skill').value || '').trim();
    if (!text) { toast('SKILL.md 内容为空'); return; }
    const name = (st.skill && st.skill.name) || ($('#sb-name').value || '').trim() || 'custom-skill';
    try {
      const r = await api('/api/skills', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, description: (st.skill && st.skill.description) || '', text, files: ['SKILL.md'] }),
      });
      toast(r && r.replaced ? `已覆盖同名技能：${name}` : `已存入技能库：${name}`);
      setStatus(`已存入技能库：${name}。去「AI 设置」把某个 AI 的 skill 填成这个名字即可注入。`);
    } catch (e) { toast('保存失败：' + e.message); }
  };
  $('#sb-goto-ai').onclick = () => renderAiSettings();
  if ($('#sb-goto-lib')) $('#sb-goto-lib').onclick = () => renderSkillLibrary();
}

/** 刷题本：以「刷题本」为科目的自定义题库批次 */
/** 书架：每本刷题本一张卡片（封面 + 进度 + 继续/目录） */
async function renderWorkbooks(skipNav) {
  if (!skipNav) store.navStack.push({ name: 'workbooks' });
  setView('workbooks');
  $('#app-title').textContent = '刷题本';
  const view = $('#view');
  view.innerHTML = '<div class="spinner"></div>';
  let batches = [];
  let progress = [];
  try {
    const [b, p] = await Promise.all([
      api('/api/custom/batches').then((d) => d.batches || []).catch(() => []),
      api('/api/custom/batches/progress').then((d) => d.progress || []).catch(() => []),
    ]);
    batches = b; progress = p;
  } catch { /* 忽略 */ }
  const pg = new Map(progress.map((x) => [Number(x.id), x]));
  const books = batches.filter((b) => String(b.subject || '') === WORKBOOK_SUBJECT);
  view.innerHTML = '';

  view.appendChild(el('div', 'card', `
    <h3>${ico('book', 16)} 我的书架</h3>
    <div class="card-sub">把电子版刷题册按「导入题目 → 科目选「刷题本」」导入，就会出现在书架上；点封面进目录，可以按章节跳着刷。</div>
    <div class="sl-row">
      <button class="btn btn-primary" id="wb-import">${ico('upload', 15)} 导入刷题册</button>
      <button class="btn btn-ghost" id="wb-manage">${ico('database', 15)} 题库管理</button>
    </div>
  `));
  $('#wb-import').onclick = () => renderImport();
  $('#wb-manage').onclick = () => renderCustomBank();

  if (!books.length) {
    view.appendChild(el('div', 'empty', '书架还是空的。点「导入刷题册」上传 PDF/Excel/Word，导入时科目选「刷题本」。'));
    return;
  }

  const grid = el('div', 'shelf');
  books.forEach((b, i) => {
    const p = pg.get(Number(b.id)) || { total: Number(b.count) || 0, done: 0, correct: 0 };
    const total = p.total || Number(b.count) || 0;
    const pct = total ? Math.min(100, Math.round((p.done / total) * 100)) : 0;
    const hue = (Number(b.id) * 47 + i * 23) % 360;
    const card = el('div', 'shelf-book');
    card.innerHTML = `
      <div class="book-cover" style="background:linear-gradient(150deg,hsl(${hue} 62% 52%),hsl(${(hue + 38) % 360} 68% 38%))">
        <div class="book-title">${esc(String(b.name || '未命名').slice(0, 12))}</div>
        <div class="book-count">${total} 题</div>
      </div>
      <div class="book-meta">
        <div class="book-name" title="${esc(b.name)}">${esc(b.name)}</div>
        <div class="book-bar"><i style="width:${pct}%"></i></div>
        <div class="book-foot"><span>已做 ${p.done}/${total}</span><span>正确 ${p.correct}</span></div>
      </div>
      <div class="book-actions">
        <button class="btn btn-primary btn-sm" data-act="go">${ico('play', 13)} ${p.done ? '继续' : '开始'}</button>
        <button class="btn btn-ghost btn-sm" data-act="toc">${ico('grid', 13)} 目录</button>
      </div>`;
    card.querySelector('[data-act="go"]').onclick = (e) => {
      e.stopPropagation();
      customPractice(Number(b.id), b.name);
    };
    card.querySelector('[data-act="toc"]').onclick = (e) => {
      e.stopPropagation();
      renderWorkbookDetail(Number(b.id), b.name);
    };
    card.querySelector('.book-cover').onclick = () => renderWorkbookDetail(Number(b.id), b.name);
    grid.appendChild(card);
  });
  view.appendChild(grid);
}

/** 目录页：按 20 题一节分段，可整节开始，也可点单题从该题开始 */
async function renderWorkbookDetail(batchId, name, skipNav) {
  if (!skipNav) store.navStack.push({ name: 'workbook-detail', batchId, wbName: name });
  setView('workbook-detail');
  const __shortName = String(name || '').length > 14 ? String(name).slice(0, 14) + '…' : String(name || '');
  $('#app-title').textContent = __shortName;
  const view = $('#view');
  view.innerHTML = '<div class="spinner"></div>';
  let questions = [];
  let p = { total: 0, done: 0, correct: 0, doneIds: [], correctIds: [] };
  try {
    const [q, pr] = await Promise.all([
      api(`/api/custom/questions?batch_id=${batchId}`).then((d) => d.questions || []).catch(() => []),
      api(`/api/custom/batches/progress?batch_id=${batchId}`).catch(() => null),
    ]);
    questions = q || [];
    if (pr) p = pr;
  } catch { /* 忽略 */ }
  const doneSet = new Set(p.doneIds || []);
  const okSet = new Set(p.correctIds || []);
  const total = questions.length;
  const pct = total ? Math.min(100, Math.round((p.done / total) * 100)) : 0;

  view.innerHTML = '';
  view.appendChild(el('div', 'card', `
    <h3>${ico('bookOpen', 16)} ${esc(name || '')}</h3>
    <div class="card-sub">共 ${total} 题 · 已做 ${p.done} · 答对 ${p.correct}</div>
    <div class="book-bar" style="margin:10px 0"><i style="width:${pct}%"></i></div>
    <div class="sl-row">
      <button class="btn btn-primary" id="wd-start">${ico('play', 15)} 从头开始</button>
      <button class="btn btn-ghost" id="wd-continue">${ico('target', 15)} 从上次未做处继续</button>
    </div>
    <div class="sl-row">
      <button class="btn btn-ghost" id="wd-docx-q">${ico('fileText', 15)} 导出题目本 Word</button>
      <button class="btn btn-ghost" id="wd-docx-a">${ico('checkCircle', 15)} 导出解析本 Word</button>
    </div>
    <div class="sl-row">
      <button class="btn btn-ghost" id="wd-review">${ico('grid', 15)} 逐题校对</button>
      <button class="btn btn-ghost" id="wd-fill-ans">${ico('checkCircle', 15)} 补答案</button>
      <button class="btn btn-ghost" id="wd-set-cat">${ico('tag', 15)} 设置分类</button>
      <button class="btn btn-ghost" id="wd-del">${ico('trash', 15)} 删除本批</button>
      <button class="btn btn-ghost" id="wd-clear-img">${ico('trash', 15)} 清除本批图片</button>
      <span class="muted" id="wd-img-stat">题本导入常把整页图挂到每题，这里可一键清掉</span>
    </div>
  `));
  const firstUndone = questions.findIndex((q) => !doneSet.has(`custom-${q.id}`));
  $('#wd-start').onclick = () => customPractice(batchId, name);
  $('#wd-continue').onclick = () => {
    if (firstUndone < 0) { toast('这本已经全做过了，从头再刷一遍吧'); customPractice(batchId, name); return; }
    customPractice(batchId, name, firstUndone);
  };
  $('#wd-fill-ans').onclick = async () => {
    const text = prompt('按题号顺序粘贴答案（支持 "1-5 ABCCD" 或 "1.A 2.B"）：');
    if (!text) return;
    try {
      const r = await api('/api/custom/batch/fill-answers', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: batchId, answers: text }) });
      toast(r && r.ok ? `已补 ${r.filled} 题答案${r.skipped ? `，跳过 ${r.skipped}` : ''}` : ((r && r.notice) || '补答案失败'));
    } catch (e) { toast('补答案失败：' + e.message); }
  };
  $('#wd-set-cat').onclick = async () => {
    const cat = prompt('这本书属于哪个模块？\n（数量关系 / 言语理解与表达 / 判断推理 / 资料分析 / 常识判断 / 政治理论）');
    if (!cat) return;
    try {
      const r = await api('/api/custom/batch/set-category', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: batchId, category: cat.trim() }) });
      toast(r && r.ok ? `已给 ${r.updated} 题打上「${r.category}」` : ((r && r.notice) || '设置失败'));
    } catch (e) { toast('设置失败：' + e.message); }
  };
  $('#wd-del').onclick = async () => {
    if (!confirm(`删除《${name}》整本？题目和图片都会删掉，不可恢复。`)) return;
    try {
      await api(`/api/custom/batch?id=${batchId}`, { method: 'DELETE' });
      toast('已删除');
      renderWorkbooks();
    } catch (e) { toast('删除失败：' + e.message); }
  };
  $('#wd-docx-q').onclick = () => exportBatchDocx(batchId, name, false);
  $('#wd-docx-a').onclick = () => exportBatchDocx(batchId, name, true);
  $('#wd-review').onclick = () => renderWorkbookReview(batchId, name);
  $('#wd-clear-img').onclick = async () => {
    if (!confirm('清除这本所有题目的图片？题干文字不受影响。')) return;
    try {
      const r = await api('/api/custom/batch/clear-images', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: batchId }) });
      const stat = $('#wd-img-stat');
      if (stat) stat.textContent = r && r.cleared ? `已清除 ${r.cleared} 道题的图片` : '这本没有需要清除的图片';
      toast(r && r.cleared ? `已清除 ${r.cleared} 题图片` : '没有需要清除的图片');
    } catch (e) { toast('清除失败：' + e.message); }
  };

  const SECTION = 20;
  const toc = el('div', 'card');
  const sections = [];
  for (let i = 0; i < total; i += SECTION) sections.push({ start: i, items: questions.slice(i, i + SECTION) });
  toc.innerHTML = `<h3>${ico('grid', 16)} 目录（每 ${SECTION} 题一节）</h3>
    <div class="toc-list">${sections.map((s, si) => {
      const doneN = s.items.filter((q) => doneSet.has(`custom-${q.id}`)).length;
      const okN = s.items.filter((q) => okSet.has(`custom-${q.id}`)).length;
      return `<div class="toc-sec">
        <div class="toc-head">
          <span class="toc-name">第 ${s.start + 1}-${s.start + s.items.length} 题</span>
          <span class="muted">已做 ${doneN}/${s.items.length}${okN ? ' · 对 ' + okN : ''}</span>
          <button class="btn btn-ghost btn-sm" data-sec="${si}">从本节开始</button>
        </div>
        <div class="toc-grid">${s.items.map((q) => {
          const idx = questions.indexOf(q);
          const isDone = doneSet.has(`custom-${q.id}`);
          const isOk = okSet.has(`custom-${q.id}`);
          return `<span class="toc-cell${isDone ? ' done' : ''}${isOk ? ' ok' : ''}" data-idx="${idx}" title="${esc(String(q.prompt || '').slice(0, 40))}">${idx + 1}</span>`;
        }).join('')}</div>
      </div>`;
    }).join('')}</div>`;
  toc.querySelectorAll('[data-sec]').forEach((btn) => {
    btn.onclick = () => customPractice(batchId, name, Number(btn.dataset.sec) * SECTION);
  });
  toc.querySelectorAll('.toc-cell').forEach((cell) => {
    cell.onclick = () => customPractice(batchId, name, Number(cell.dataset.idx));
  });
  view.appendChild(toc);
}

/** 拍照错题：识图 → 结构化 → 入库 → 写一条错题记录 */
async function renderPhotoWrong(skipNav) {
  if (!skipNav) store.navStack.push({ name: 'photo-wrong' });
  setView('photo-wrong');
  $('#app-title').textContent = '拍照错题';
  const view = $('#view');
  view.innerHTML = '';
  const st = { file: null, questions: [] };
  view.appendChild(el('div', 'card', `
    <h3>${ico('camera', 16)} 拍照记错题</h3>
    <div class="card-sub">拍一张错题照片（或从相册选），AI 识图转成结构化题目后直接写入错题本——之后在错题本里能重做、能看解析。</div>
    <div class="sl-row">
      <label class="btn btn-primary" for="pw-file" style="cursor:pointer">${ico('camera', 15)} 拍照 / 选图</label>
      <input type="file" id="pw-file" accept="image/*" capture="environment" hidden>
    </div>
    <div id="pw-preview"></div>
    <div class="muted" id="pw-status">支持一次一张；手写也能识别，字迹潦草会提示。</div>
  `));
  const result = el('div', 'card');
  result.id = 'pw-result';
  result.style.display = 'none';
  view.appendChild(result);

  const status = $('#pw-status');
  const setStatus = (t) => { if (status) status.textContent = t; };

  $('#pw-file').onchange = async (e) => {
    const f = e.target.files && e.target.files[0];
    if (!f) return;
    st.file = f;
    st.questions = [];
    const url = URL.createObjectURL(f);
    $('#pw-preview').innerHTML = `<img src="${url}" style="width:100%;border-radius:12px;margin-top:10px">`;
    result.style.display = 'none';
    setStatus('正在识别（约 20-60 秒，依赖识图模型）…');
    try {
      const r = await customParseImage(f, 'ai');
      const qs = (r && r.questions) || [];
      if (!qs.length) { setStatus('没识别出题目，换张清晰点的图再试'); return; }
      st.questions = qs;
      setStatus(`识别到 ${qs.length} 道题，确认后加入错题本`);
      renderPwPreview(qs);
    } catch (err) {
      setStatus('识别失败：' + err.message);
    }
  };

  function renderPwPreview(qs) {
    result.style.display = 'block';
    result.innerHTML = `<h3>${ico('checkCircle', 16)} 识别结果（${qs.length} 题）</h3>
      <div class="qty-preview">${qs.map((q, i) => `
        <div class="qp-item">
          <div class="qp-head"><b>${i + 1}.</b> ${esc(String(q.prompt || '').slice(0, 160))}</div>
          <div class="qp-opts">${(q.options || []).map((o) => `<div>${esc(o)}</div>`).join('')}</div>
          <div class="qp-ans">答案：<b>${esc(q.answer || '未识别')}</b></div>
        </div>`).join('')}</div>
      <div class="sl-row">
        <button class="btn btn-primary" id="pw-save">${ico('bookX', 15)} 加入错题本</button>
      </div>`;
    $('#pw-save').onclick = () => savePhotoWrong(qs);
  }

  async function savePhotoWrong(qs) {
    const btn = $('#pw-save');
    if (btn) { btn.disabled = true; btn.textContent = '正在写入…'; }
    try {
      const now = new Date();
      const p2 = (n) => String(n).padStart(2, '0');
      const name = `拍照错题·${now.getMonth() + 1}/${now.getDate()} ${p2(now.getHours())}:${p2(now.getMinutes())}`;
      const imp = await api('/api/custom/import', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, subject: PHOTO_WRONG_SUBJECT, questions: qs }),
      });
      if (!imp || imp.id == null) throw new Error('入库失败');
      const got = await api(`/api/custom/questions?batch_id=${imp.id}`);
      const rows = (got && got.questions) || [];
      let n = 0;
      for (const row of rows) {
        try {
          await api('/api/records', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              questionId: `custom-${row.id}`,
              subject: PHOTO_WRONG_SUBJECT,
              chapter: PHOTO_WRONG_SUBJECT,
              type: 'custom',
              selected: [],
              correct: false,
              costMs: 0,
            }),
          });
          n++;
        } catch { /* 单题失败跳过 */ }
      }
      setStatus(`已加入错题本 ${n} 题`);
      toast(`已加入错题本 ${n} 题`);
      if (btn) { btn.disabled = false; btn.textContent = '再加入一次'; }
    } catch (e) {
      toast('写入失败：' + e.message);
      if (btn) { btn.disabled = false; btn.textContent = '加入错题本'; }
    }
  }
}

/** PDF → 文本 → 题本：全程本地，0 token */
async function renderPdfToBank(skipNav) {
  if (!skipNav) store.navStack.push({ name: 'pdf-to-bank' });
  setView('pdf-to-bank');
  $('#app-title').textContent = 'PDF 转题本';
  const view = $('#view');
  view.innerHTML = '';
  const st = { text: '', name: '' };
  view.appendChild(el('div', 'card', `
    <h3>${ico('fileText', 16)} PDF → 文本 → 题本</h3>
    <div class="card-sub">本地提取 PDF 文字（不调 AI、不花 token），确认无误后直接切成题本。带文本层的 PDF 效果最好；扫描件请先用电脑 OCR 转 txt 再粘贴进来。</div>
    <div class="sl-row">
      <label class="btn btn-primary" for="pb-file" style="cursor:pointer">${ico('upload', 15)} 选择 PDF</label>
      <input type="file" id="pb-file" accept=".pdf" hidden>
      <button class="btn btn-ghost" id="pb-clear" disabled>${ico('trash', 15)} 清空</button>
    </div>
    <div class="muted" id="pb-status">支持文字版 PDF；扫描件会提示改用 OCR。</div>
    <div class="cfg-group" style="margin-top:14px">模块名称</div>
    <input type="text" class="field-input" id="pb-name" placeholder="如 四海数量关系·工程问题" style="width:100%;box-sizing:border-box">
    <div class="cfg-group" style="margin-top:14px">提取的文本（可编辑，切题前先修一下 OCR 错字）</div>
    <textarea class="sl-input" id="pb-text" style="min-height:200px" placeholder="选择 PDF 后这里会出现文字；也可以直接粘贴 txt 内容"></textarea>
    <div class="sl-row">
      <button class="btn btn-primary" id="pb-parse">${ico('sparkles', 15)} 解析成题本</button>
      <button class="btn btn-ghost" id="pb-txt">${ico('save', 15)} 导出 TXT</button>
      <button class="btn btn-ghost" id="pb-copy">${ico('clipboard', 15)} 复制全文</button>
    </div>
    <div class="muted" id="pb-hint"></div>
  `));
  const plan = el('div', '');
  plan.id = 'chapter-plan';
  view.appendChild(plan);
  const preview = el('div', '');
  preview.id = 'import-preview';
  view.appendChild(preview);

  const status = $('#pb-status');
  const setStatus = (t) => { if (status) status.textContent = t; };

  $('#pb-file').onchange = async (e) => {
    const f = e.target.files && e.target.files[0];
    if (!f) return;
    setStatus('正在本地提取文字…');
    try {
      const text = await extractPdfText(f);
      st.text = String(text || '').trim();
      st.name = (f.name.replace(/\.[^.]+$/, '') || '').slice(0, 40);
      $('#pb-text').value = st.text;
      $('#pb-name').value = st.name;
      $('#pb-clear').disabled = false;
      const chars = st.text.replace(/\s/g, '').length;
      if (chars < 50) {
        setStatus(`⚠️ 只提取到 ${chars} 字：这份 PDF 没有文本层（扫描件）。请用电脑 OCR（Umi-OCR / PaddleOCR）转成 txt，再把内容粘贴到上面。`);
        $('#pb-hint').innerHTML = '扫描件的两条路：① 电脑 OCR → 粘贴文本（0 token）；② 回「导入题目」用识图（每页约 5-20 秒，有 token）。';
      } else {
        setStatus(`✓ 提取到 ${chars} 字（0 token）。检查一下再点「解析成题本」。`);
        $('#pb-hint').textContent = '';
      }
    } catch (err) {
      setStatus('提取失败：' + err.message);
    }
  };
  $('#pb-text').oninput = () => { st.text = $('#pb-text').value; };
  $('#pb-clear').onclick = () => {
    st.text = ''; $('#pb-text').value = ''; $('#pb-name').value = ''; $('#pb-clear').disabled = true;
    $('#import-preview').innerHTML = '';
    setStatus('已清空');
  };
  $('#pb-parse').onclick = async () => {
    const text = ($('#pb-text').value || '').trim();
    if (text.length < 30) { toast('文本太短，先提取或粘贴题目内容'); return; }
    const { parseTxt } = await import('./lib/custom-parser.js');
    const qs = parseTxt(text);
    if (!qs.length) { toast('没切出题目：检查是否有「1. 题干 / A. 选项」结构'); return; }
    const withOpts = qs.filter((q) => (q.options || []).length >= 2).length;
    toast(`切出 ${qs.length} 题（带选项 ${withOpts}）`);
    const baseName = ($('#pb-name').value || '').trim() || st.name || 'PDF 题本';
    customRenderPreview(qs, baseName);
    maybeShowChapterPlan(baseName, [text]);
    const box = $('#import-preview');
    if (box && box.scrollIntoView) box.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  $('#pb-txt').onclick = () => {
    const text = ($('#pb-text').value || '').trim();
    if (!text) { toast('没有可导出的文本'); return; }
    const name = (($('#pb-name').value || '').trim() || 'pdf-text').replace(/[\\/:*?"<>|]/g, '_');
    try {
      const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = name + '.txt';
      document.body.appendChild(a);
      a.click();
      setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
      toast('已导出 TXT（若浏览器拦住，改用「复制全文」）');
    } catch {
      toast('导出失败，请用「复制全文」');
    }
  };
  $('#pb-copy').onclick = async () => {
    const text = ($('#pb-text').value || '').trim();
    if (!text) { toast('没有可复制的文本'); return; }
    try { await navigator.clipboard.writeText(text); toast('已复制全文，可粘贴到 Word 或微信'); }
    catch { toast('复制失败，可长按选择'); }
  };
}

/** 章节拆分建议卡片：检测到 2 个以上章节时，让用户选「拆成 N 本」或「合并一本」 */
async function maybeShowChapterPlan(baseName, raws) {
  const box = document.querySelector('#chapter-plan');
  if (!box) return;
  box.innerHTML = '';
  const text = (raws || []).filter(Boolean).join('\n\n');
  if (!text || text.replace(/\s/g, '').length < 120) return;
  let chapters = [];
  try {
    const { detectChapters } = await import('./lib/custom-parser.js');
    chapters = detectChapters(text);
  } catch { chapters = []; }
  if (chapters.length < 2) return;
  const total = chapters.reduce((s, c) => s + c.questions, 0);
  box.innerHTML = `<div class="card chapter-plan">
    <h3>${ico('grid', 16)} 检测到 ${chapters.length} 个章节（共 ${total} 题）</h3>
    <div class="card-sub">按章节拆分导入后，每章是一本独立刷题本，书架目录直接就是章节名；也可以合并成一本。</div>
    <div class="chapter-list">${chapters.map((c, i) => `
      <div class="chapter-row">
        <span class="ch-idx">${i + 1}</span>
        <span class="ch-name">${esc(c.title)}</span>
        <span class="muted">${c.questions} 题</span>
      </div>`).join('')}</div>
    <div class="sl-row">
      <button class="btn btn-primary" id="ch-split">${ico('book', 15)} 按章节拆成 ${chapters.length} 本</button>
      <button class="btn btn-ghost" id="ch-merge">${ico('merge', 15)} 合并成一本</button>
    </div>
    <div class="muted" id="ch-progress"></div>
  </div>`;
  $('#ch-split').onclick = () => runChapterImport(baseName, chapters);
  $('#ch-merge').onclick = () => { box.innerHTML = ''; toast('已取消拆分，按一本导入'); };
}

/** 按章节逐本导入（每章一本，科目=刷题本） */
async function runChapterImport(baseName, chapters) {
  const { parseTxt } = await import('./lib/custom-parser.js');
  const prog = document.querySelector('#ch-progress') || document.querySelector('#import-progress');
  let ok = 0;
  let sum = 0;
  for (let i = 0; i < chapters.length; i++) {
    const c = chapters[i];
    if (prog) prog.innerHTML = `<div class="muted">导入 ${i + 1}/${chapters.length}：${esc(c.title)}…</div>`;
    try {
      const qs = parseTxt(c.body);
      if (!qs.length) continue;
      const name = `${baseName}·${c.title}`.slice(0, 60);
      await api('/api/custom/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, subject: '刷题本', questions: qs }),
      });
      ok++;
      sum += qs.length;
    } catch (e) {
      if (prog) prog.innerHTML = `<div class="muted">第 ${i + 1} 章失败：${esc(e.message)}</div>`;
    }
  }
  if (prog) prog.innerHTML = `<div class="muted">完成：${ok} 本 / ${sum} 题</div>`;
  if (ok) {
    toast(`已按章节导入 ${ok} 本（共 ${sum} 题）`);
    renderWorkbooks();
  } else {
    toast('章节导入失败');
  }
}

/** 触发浏览器下载（App WebView 若拦截会返回 true 但无文件，提示用户改用复制） */
function downloadBytes(bytes, filename, mime) {
  try {
    const blob = new Blob([bytes], { type: mime });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 3000);
    return true;
  } catch {
    return false;
  }
}

/** 导出批次为 Word：题目本（无答案）或解析本（答案+解析），零依赖生成 .docx */
async function exportBatchDocx(batchId, name, withAnswer) {
  try {
    const { buildDocx, questionsToParagraphs } = await import('./lib/docx-export.js');
    const got = await api(`/api/custom/questions?batch_id=${batchId}`);
    const raw = (got && got.questions) || [];
    if (!raw.length) { toast('这本还没有题目'); return; }
    const qs = raw.map((q) => {
      let opts = [];
      if (Array.isArray(q.options)) opts = q.options;
      else { try { opts = JSON.parse(q.options || '[]'); } catch { opts = []; } }
      return { prompt: q.prompt || '', options: opts, answer: q.answer || '', analysis: q.analysis || '' };
    });
    const bytes = buildDocx({
      title: `${name}${withAnswer ? '（解析本）' : '（题目本）'}`,
      paragraphs: questionsToParagraphs(qs, { withAnswer }),
    });
    const safe = String(name || '题库').replace(/[\\/:*?"<>|]/g, '_').slice(0, 40);
    downloadBytes(bytes, `${safe}${withAnswer ? '-解析本' : '-题目本'}.docx`, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    toast(`已导出 ${qs.length} 题的 Word${withAnswer ? '（含答案与解析）' : ''}`);
  } catch (e) {
    toast('导出失败：' + e.message);
  }
}

/** 扫描题本切块预览：本地版面分析，0 token，先看前 3 页切得准不准 */
async function renderPdfSegment(skipNav) {
  if (!skipNav) store.navStack.push({ name: 'pdf-segment' });
  setView('pdf-segment');
  $('#app-title').textContent = '题本切块预览';
  const view = $('#view');
  view.innerHTML = '';
  view.appendChild(el('div', 'card', `
    <h3>${ico('grid', 16)} 扫描题本 · 按题切块</h3>
    <div class="card-sub">本地版面分析（0 token）：按「题间空白带」把每页切成若干题块，红色虚线就是切分位置。先跑前 3 页确认，再决定要不要跑全本。</div>
    <div class="sl-row">
      <label class="btn btn-primary" for="ps-file" style="cursor:pointer">${ico('upload', 15)} 选择 PDF</label>
      <input type="file" id="ps-file" accept=".pdf" hidden>
      <button class="btn btn-ghost" id="ps-run" disabled>${ico('grid', 15)} 预览前 3 页</button>
      <button class="btn btn-primary" id="ps-full" disabled>${ico('book', 15)} 跑全本并导入</button>
      <span class="muted" style="display:flex;align-items:center;gap:6px;font-size:12px">切分力度
        <input type="range" id="ps-gap" min="50" max="160" value="90" style="width:90px">
        <b id="ps-gap-v">0.90</b>
      </span>
    </div>
    <div class="muted" id="ps-status">选择文件后点「预览前 3 页」</div>
  `));
  const out = el('div', '');
  out.id = 'ps-out';
  view.appendChild(out);

  let file = null;
  $('#ps-file').onchange = (e) => {
    file = e.target.files && e.target.files[0];
    if (file) { $('#ps-run').disabled = false; const fb = $('#ps-full'); if (fb) fb.disabled = false; $('#ps-status').textContent = '已选择 ' + file.name; }
  };
  $('#ps-full').onclick = async () => {
    if (!file) return;
    const st = $('#ps-status');
    const btn = $('#ps-full');
    btn.disabled = true;
    try {
      const pdfjs = await import('./vendor/pdfjs/pdf.min.js');
      pdfjs.GlobalWorkerOptions.workerSrc = './vendor/pdfjs/pdf.worker.min.js';
      const doc = await pdfjs.getDocument({ data: await file.arrayBuffer() }).promise;
      const { segmentPageByRows, detectOptionColumns, looksLikeOptionRow } = await import('./lib/page-segment.js');
      const qs = [];
      for (let p = 1; p <= doc.numPages; p++) {
        st.textContent = `切第 ${p}/${doc.numPages} 页…（已切 ${qs.length} 题）`;
        const page = await doc.getPage(p);
        const vp = page.getViewport({ scale: 1.6 });
        const cv = document.createElement('canvas');
        cv.width = Math.ceil(vp.width);
        cv.height = Math.ceil(vp.height);
        const ctx = cv.getContext('2d', { willReadFrequently: true });
        await page.render({ canvasContext: ctx, viewport: vp }).promise;
        const ct = Math.round(cv.height * 0.025);
        const cb = Math.round(cv.height * 0.02);
        const bodyCv = document.createElement('canvas');
        bodyCv.width = cv.width;
        bodyCv.height = Math.max(50, cv.height - ct - cb);
        bodyCv.getContext('2d').drawImage(cv, 0, -ct);
        const r = segmentPageByRows(bodyCv.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, bodyCv.width, bodyCv.height), { gapFactor: psGap() });
        r.segments.forEach((s, i) => {
          const h = s.y2 - s.y1 + 1;
          if (h < 20) return;
          const c = document.createElement('canvas');
          c.width = bodyCv.width;
          c.height = h;
          const cctx = c.getContext('2d', { willReadFrequently: true });
          cctx.drawImage(bodyCv, 0, s.y1, bodyCv.width, h, 0, 0, bodyCv.width, h);
          // 图形推理识别：块的下半部分若有 4 个等宽图块 → 拆成「题干图 + 选项带图」
          try {
            const imgData = cctx.getImageData(0, 0, c.width, h);
            const bandFrom = Math.round(h * 0.38);
            const cols = detectOptionColumns(imgData, bandFrom, h - 1);
            if (looksLikeOptionRow(cols, c.width)) {
              const cutY = bandFrom;
              const stemC = document.createElement('canvas');
              stemC.width = c.width;
              stemC.height = Math.max(1, cutY);
              stemC.getContext('2d').drawImage(c, 0, 0, c.width, cutY, 0, 0, c.width, cutY);
              const optC = document.createElement('canvas');
              optC.width = c.width;
              optC.height = Math.max(1, h - cutY);
              optC.getContext('2d').drawImage(c, 0, cutY, c.width, h - cutY, 0, 0, c.width, h - cutY);
              qs.push({
                prompt: `第 ${p} 页 · 第 ${i + 1} 题（图形题：看图选 A/B/C/D）`,
                options: ['（看图）', '（看图）', '（看图）', '（看图）'],
                answer: '',
                analysis: '',
                images: [
                  { role: 'stem', dataUrl: stemC.toDataURL('image/jpeg', 0.8) },
                  { role: 'options', dataUrl: optC.toDataURL('image/jpeg', 0.8) },
                ],
              });
              return;
            }
          } catch { /* 检测失败按普通题处理 */ }
          qs.push({
            prompt: `第 ${p} 页 · 第 ${i + 1} 题（图片题）`,
            options: [],
            answer: '',
            analysis: '',
            images: [{ role: 'stem', dataUrl: c.toDataURL('image/jpeg', 0.8) }],
          });
        });
      }
      if (!qs.length) { st.textContent = '没切出题目'; btn.disabled = false; return; }
      st.textContent = `切完 ${qs.length} 题，正在入库…`;
      const name = (file.name.replace(/\.pdf$/i, '') + '·切块').slice(0, 40);
      await api('/api/custom/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, subject: '刷题本', questions: qs }),
      });
      st.textContent = `完成：${qs.length} 题已入库（${name}）`;
      toast(`已导入 ${qs.length} 题`);
      renderWorkbooks();
    } catch (e) {
      st.textContent = '失败：' + e.message;
      btn.disabled = false;
    }
  };
  const psGap = () => Number(($('#ps-gap') || {}).value || 90) / 100;
  if ($('#ps-gap')) {
    $('#ps-gap').oninput = () => { $('#ps-gap-v').textContent = psGap().toFixed(2); };
  }
  $('#ps-run').onclick = async () => {
    if (!file) return;
    const st = $('#ps-status');
    const btn = $('#ps-run');
    btn.disabled = true;
    out.innerHTML = '';
    try {
      const pdfjs = await import('./vendor/pdfjs/pdf.min.js');
      pdfjs.GlobalWorkerOptions.workerSrc = './vendor/pdfjs/pdf.worker.min.js';
      const doc = await pdfjs.getDocument({ data: await file.arrayBuffer() }).promise;
      const { segmentPageByRows, detectOptionColumns, looksLikeOptionRow } = await import('./lib/page-segment.js');
      const n = Math.min(3, doc.numPages);
      for (let p = 1; p <= n; p++) {
        st.textContent = `分析第 ${p}/${n} 页…`;
        const page = await doc.getPage(p);
        const vp = page.getViewport({ scale: 1.25 });
        const canvas = document.createElement('canvas');
        canvas.width = Math.ceil(vp.width);
        canvas.height = Math.ceil(vp.height);
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        await page.render({ canvasContext: ctx, viewport: vp }).promise;
        const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const r = segmentPageByRows(img, { gapFactor: psGap() });
        ctx.strokeStyle = '#ff3b30';
        ctx.lineWidth = 2;
        ctx.setLineDash([8, 6]);
        for (const s of r.segments) {
          ctx.beginPath();
          ctx.moveTo(0, s.y1);
          ctx.lineTo(canvas.width, s.y1);
          ctx.stroke();
        }
        ctx.setLineDash([]);
        const url = canvas.toDataURL('image/jpeg', 0.82);
        out.appendChild(el('div', 'card', `
          <h3>第 ${p} 页 · 切成 ${r.segments.length} 块</h3>
          <div class="card-sub">行高 ${Math.round(r.lineHeight)}px · 行距基准 ${Math.round(r.lineGap)}px · 切分阈值 ${Math.round(r.gapThreshold)}px</div>
          <img src="${url}" style="width:100%;border-radius:10px;display:block">
        `));
      }
      st.textContent = `预览完成（前 ${n} 页）。如果虚线位置不对，把截图发我，我调阈值参数。`;
    } catch (e) {
      st.textContent = '失败：' + e.message;
    }
    btn.disabled = false;
  };
}

/** 校对页：逐题看切块图，标记对/错、删除多余块 */
async function renderWorkbookReview(batchId, name, skipNav) {
  if (!skipNav) store.navStack.push({ name: 'workbook-review', batchId, wbName: name });
  setView('workbook-review');
  $('#app-title').textContent = '逐题校对';
  const view = $('#view');
  view.innerHTML = '<div class="spinner"></div>';
  let qs = [];
  try { qs = ((await api(`/api/custom/questions?batch_id=${batchId}`)) || {}).questions || []; } catch { qs = []; }
  view.innerHTML = '';
  view.appendChild(el('div', 'card', `
    <h3>${ico('grid', 16)} ${esc(name || '')} · 共 ${qs.length} 块</h3>
    <div class="card-sub">逐块看：切多的点「删」，做得对/错点✓/✗（会进统计与错题本）。图片题的题目就是这张图，看着图做题即可。</div>
    <div class="sl-row">
      <button class="btn btn-primary" id="rv-batch">${ico('sparkles', 15)} 识文全部</button>
      <span class="muted" id="rv-batch-tip">对还没有文字的切块逐题识别（约 200-400 token/题）</span>
    </div>
    <div class="muted" id="rv-stat">已标记 0 题</div>
  `));
  const list = el('div', 'card');
  list.style.padding = '8px';
  view.appendChild(list);
  let marked = 0;
  const picOf = (x) => {
    try {
      const a = Array.isArray(x.images) ? x.images : JSON.parse(x.images || '[]');
      return (a && a[0] && a[0].dataUrl) || '';
    } catch { return ''; }
  };
  // 批量识文：并发 2，逐题调视觉模型 → 写回题干/选项/答案/分类
  $('#rv-batch').onclick = async () => {
    const btn = $('#rv-batch');
    const tip = $('#rv-batch-tip');
    const targets = qs.filter((q) => {
      const opts = Array.isArray(q.options) ? q.options : (() => { try { return JSON.parse(q.options || '[]'); } catch { return []; } })();
      return !opts.length && picOf(q);
    });
    if (!targets.length) { toast('没有需要识别的题（都已有文字）'); return; }
    btn.disabled = true;
    let cursor = 0;
    let ok = 0;
    let fail = 0;
    const total = targets.length;
    const worker = async () => {
      while (cursor < targets.length) {
        const q = targets[cursor++];
        const card = list.querySelector(`[data-qid="${q.id}"]`);
        if (card) card.style.opacity = '0.5';
        try {
          const r = await api('/api/ai/structure', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ image: picOf(q) }),
          });
          const parsed = r && r.text ? await customAiJsonToQuestions(r.text, true) : [];
          const first = parsed[0];
          if (!first) { fail++; }
          else {
            await api('/api/custom/questions/update', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                id: q.id,
                prompt: first.prompt || q.prompt,
                options: first.options || [],
                answer: first.answer || '',
                answer_index: first.answer_index == null ? -1 : first.answer_index,
                analysis: first.analysis || '',
                category: first.category || '',
              }),
            });
            q.prompt = first.prompt || q.prompt;
            q.options = first.options || [];
            q.answer = first.answer || '';
            ok++;
            if (card) {
              card.style.opacity = '1';
              const b = card.querySelector('b');
              if (b) b.textContent = String(q.prompt).slice(0, 44);
              const old = card.querySelector('.rv-ocr-tip');
              if (old) old.remove();
              const line = document.createElement('div');
              line.className = 'muted rv-ocr-tip';
              line.style.cssText = 'font-size:11px;margin:4px 0;color:var(--green)';
              line.textContent = '✓ ' + String(q.prompt).slice(0, 60) + (q.options.length ? ' | ' + q.options.join(' ') : '') + (q.answer ? ' | 答案 ' + q.answer : '') + (first.category ? ' | 分类 ' + first.category : '');
              card.insertBefore(line, card.children[1] || null);
            }
          }
        } catch { fail++; }
        const st = $('#rv-stat');
        if (st) st.textContent = `识文 ${ok + fail}/${total}（成功 ${ok}，失败 ${fail}）`;
        if (tip) tip.textContent = `已处理 ${ok + fail}/${total}`;
      }
    };
    await Promise.all([worker(), worker()]);
    btn.disabled = false;
    toast(`识文完成：成功 ${ok}，失败 ${fail}`);
  };
  qs.forEach((q, i) => {
    let img = '';
    try {
      const arr = Array.isArray(q.images) ? q.images : JSON.parse(q.images || '[]');
      img = (arr && arr[0] && arr[0].dataUrl) || '';
    } catch { img = ''; }
    const card = el('div', 'rv-item');
    card.dataset.qid = String(q.id);
    card.style.cssText = 'border-bottom:1px solid var(--border);padding:10px 0';
    card.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px">
        <b style="font-size:12.5px">${i + 1}. ${esc(String(q.prompt || '').slice(0, 40))}</b>
        <span style="display:flex;gap:6px;flex:0 0 auto">
          <button class="btn btn-ghost btn-sm" data-act="ok">✓ 对</button>
          <button class="btn btn-ghost btn-sm" data-act="no">✗ 错</button>
          <button class="btn btn-ghost btn-sm" data-act="ocr">识文</button>
          <button class="btn btn-ghost btn-sm" data-act="split">拆</button>
          <button class="btn btn-ghost btn-sm" data-act="merge">合↓</button>          <button class="btn btn-ghost btn-sm" data-act="del">删</button>
        </span>
      </div>
      ${img ? `<img src="${img}" style="width:100%;border-radius:8px;display:block;background:#fff">` : '<div class="muted">（无图）</div>'}`;
    const mark = (correct) => {
      api('/api/records', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ questionId: `custom-${q.id}`, subject: '刷题本', chapter: name || '刷题本', type: 'custom', selected: [], correct, costMs: 0 }),
      }).then(() => {
        marked++;
        const st = $('#rv-stat'); if (st) st.textContent = `已标记 ${marked} 题`;
        card.style.opacity = '0.55';
        toast(correct ? '记对' : '记错，已进错题本');
      }).catch((e) => toast('记录失败：' + e.message));
    };
    card.querySelector('[data-act="ok"]').onclick = () => mark(true);
    card.querySelector('[data-act="no"]').onclick = () => mark(false);
    card.querySelector('[data-act="ocr"]').onclick = async () => {
      const btn = card.querySelector('[data-act="ocr"]');
      const src = imgOf(q);
      if (!src) { toast('无图'); return; }
      btn.disabled = true;
      btn.textContent = '识别中…';
      try {
        const r = await api('/api/ai/structure', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ image: src }) });
        const parsed = (r && r.text) ? await customAiJsonToQuestions(r.text, true) : [];
        const first = parsed[0] || null;
        if (!first) { toast((r && r.notice) || '没识别出文字'); btn.disabled = false; btn.textContent = '识文'; return; }
        await api('/api/custom/questions/update', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            id: q.id,
            prompt: first.prompt || q.prompt,
            options: Array.isArray(first.options) ? first.options : [],
            answer: first.answer || '',
            answer_index: Number.isFinite(Number(first.answer_index)) ? Number(first.answer_index) : -1,
            analysis: first.analysis || '',
            category: first.category || '',
          }),
        });
        q.prompt = first.prompt || q.prompt;
        q.options = first.options || [];
        q.answer = first.answer || '';
        const b = card.querySelector('b');
        if (b) b.textContent = (i + 1) + '. ' + String(q.prompt).slice(0, 40);
        const tip = document.createElement('div');
        tip.className = 'muted';
        tip.style.cssText = 'font-size:11px;margin:4px 0';
        tip.textContent = '文字：' + String(q.prompt).slice(0, 60) + (q.options.length ? ' | ' + q.options.join(' ') : '') + (q.answer ? ' | 答案 ' + q.answer : '');
        card.insertBefore(tip, card.children[1] || null);
        toast('已写入文字，这道题现在可判分');
        btn.textContent = '识文';
        btn.disabled = false;
      } catch (e) { toast('识别失败：' + e.message); btn.disabled = false; btn.textContent = '识文'; }
    };
    const imgOf = (x) => {
      try {
        const arr = Array.isArray(x.images) ? x.images : JSON.parse(x.images || '[]');
        return (arr && arr[0] && arr[0].dataUrl) || '';
      } catch { return ''; }
    };
    card.querySelector('[data-act="split"]').onclick = () => openSplitSheet(q, card);
    card.querySelector('[data-act="merge"]').onclick = async () => {
      const next = qs[i + 1];
      if (!next) { toast('没有下一块'); return; }
      const a = imgOf(q); const b = imgOf(next);
      if (!a || !b) { toast('缺图，无法合并'); return; }
      try {
        const load = (src) => new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = rej; im.src = src; });
        const pair = await Promise.all([load(a), load(b)]);
        const w = Math.max(pair[0].width, pair[1].width);
        const h = pair[0].height + pair[1].height;
        const cv2 = document.createElement('canvas');
        cv2.width = w; cv2.height = h;
        const c2 = cv2.getContext('2d');
        c2.fillStyle = '#fff'; c2.fillRect(0, 0, w, h);
        c2.drawImage(pair[0], 0, 0);
        c2.drawImage(pair[1], 0, pair[0].height);
        const merged = cv2.toDataURL('image/jpeg', 0.8);
        await api('/api/custom/questions/merge', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ keepId: q.id, dropIds: [next.id], image: merged }) });
        const im = card.querySelector('img');
        if (im) im.src = merged;
        const nc = list.children[i + 1];
        if (nc) nc.remove();
        toast('已合并下一块');
      } catch (e) { toast('合并失败：' + e.message); }
    };
    card.querySelector('[data-act="del"]').onclick = async () => {
      try {
        await api('/api/custom/questions/delete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: [q.id] }) });
        card.remove();
        toast('已删除');
      } catch (e) { toast('删除失败：' + e.message); }
    };
    list.appendChild(card);
  });
}

/** 申论参考答案导入：支持 JSON 数组/对象 与简单 TXT（题号|要点1；要点2；…） */
async function renderShenlunAnswerImport(skipNav) {
  if (!skipNav) store.navStack.push({ name: 'sl-answer-import' });
  setView('sl-answer-import');
  $('#app-title').textContent = '导入参考答案';
  const view = $('#view');
  view.innerHTML = '';
  view.appendChild(el('div', 'card', `
    <h3>${ico('upload', 16)} 导入申论参考答案</h3>
    <div class="card-sub">把你整理/收集的参考答案导进来，和 AI 按需生成的结果共用一张表；导入的会标记为「导入」，优先展示。</div>
    <div class="cfg-group" style="margin-top:12px">支持两种格式</div>
    <pre style="font-size:11.5px;line-height:1.7;background:var(--bg-soft);padding:10px;border-radius:8px;overflow:auto">// ① JSON
{"answers":[{"questionId":1234,
  "scorePoints":["要点1","要点2"],
  "structure":"总分总","keywords":["关键词"],
  "pitfalls":["失分点"],"outline":"提纲"}]}

// ② TXT（一行一题）
1234|要点1；要点2；要点3</pre>
    <div class="sl-row">
      <label class="btn btn-primary" for="slai-file" style="cursor:pointer">${ico('upload', 15)} 选择文件</label>
      <input type="file" id="slai-file" accept=".json,.txt" hidden>
      <button class="btn btn-ghost" id="slai-paste">${ico('clipboard', 15)} 粘贴导入</button>
    </div>
    <div class="muted" id="slai-status">选择 .json 或 .txt 文件</div>
  `));

  const parseText = (text) => {
    const t = String(text || '').trim();
    if (!t) return { answers: [] };
    if (t.startsWith('{') || t.startsWith('[')) {
      try {
        const j = JSON.parse(t);
        if (Array.isArray(j)) return { answers: j };
        if (j && Array.isArray(j.answers)) return { answers: j.answers };
        return { answers: [], error: 'JSON 里没有 answers 数组' };
      } catch (e) { return { answers: [], error: 'JSON 解析失败：' + e.message }; }
    }
    const answers = [];
    for (const line of t.split(/\r?\n/)) {
      const s = line.trim();
      if (!s) continue;
      const m = s.match(/^(\d{2,8})\s*[|\t,，]\s*(.+)$/);
      if (!m) continue;
      const pts = m[2].split(/[；;]/).map((x) => x.trim()).filter(Boolean);
      if (pts.length) answers.push({ questionId: Number(m[1]), scorePoints: pts, source: 'import-txt' });
    }
    return { answers };
  };

  const doImport = async (text, label) => {
    const st = $('#slai-status');
    const { answers, error } = parseText(text);
    if (error) { if (st) st.textContent = error; toast(error); return; }
    if (!answers.length) { if (st) st.textContent = '没解析出条目（检查格式）'; toast('没解析出条目'); return; }
    if (st) st.textContent = `正在导入 ${answers.length} 条…`;
    try {
      const r = await api('/api/shenlun/answers/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ answers }),
      });
      const msg = `导入成功 ${r.imported}/${r.total} 条${r.failed && r.failed.length ? `，失败 ${r.failed.length} 条` : ''}`;
      if (st) st.textContent = msg + (label ? `（${label}）` : '');
      toast(msg);
    } catch (e) {
      if (st) st.textContent = '导入失败：' + e.message;
      toast('导入失败：' + e.message);
    }
  };

  $('#slai-file').onchange = async (e) => {
    const f = e.target.files && e.target.files[0];
    if (!f) return;
    try { doImport(await f.text(), f.name); } catch (err) { toast('读取失败：' + err.message); }
  };
  $('#slai-paste').onclick = () => {
    const overlay = el('div', 'sheet-overlay');
    overlay.innerHTML = `
      <div class="sheet">
        <div class="sheet-head"><b>粘贴参考答案</b><button class="sheet-close">✕</button></div>
        <textarea class="sl-input" id="slai-text" style="min-height:220px" placeholder="1234|要点1；要点2&#10;1235|要点1；要点2；要点3"></textarea>
        <button class="btn btn-primary btn-block" id="slai-go" style="margin-top:10px">导入</button>
      </div>`;
    document.body.appendChild(overlay);
    overlay.querySelector('.sheet-close').onclick = () => overlay.remove();
    overlay.querySelector('#slai-go').onclick = async () => {
      const text = overlay.querySelector('#slai-text').value;
      overlay.remove();
      await doImport(text, '粘贴');
    };
  };
}

/** 能力雷达：把历史做题记录按 6 大模块画成雷达图（0 token） */
const RADAR_MODULES = ['数量关系', '言语理解与表达', '判断推理', '资料分析', '常识判断', '政治理论'];

function radarSvg(items, size = 280) {
  const n = items.length;
  if (!n) return '';
  const cx = size / 2;
  const cy = size / 2;
  const R = size / 2 - 38;
  const pt = (i, r) => {
    const a = -Math.PI / 2 + (i * 2 * Math.PI) / n;
    return [cx + Math.cos(a) * r, cy + Math.sin(a) * r];
  };
  let rings = '';
  for (let k = 1; k <= 4; k++) {
    const rr = (R * k) / 4;
    const pts = Array.from({ length: n }, (_, i) => pt(i, rr).map((v) => v.toFixed(1)).join(',')).join(' ');
    rings += `<polygon points="${pts}" fill="none" stroke="var(--border)" stroke-width="1"/>`;
  }
  let axes = '';
  let labels = '';
  for (let i = 0; i < n; i++) {
    const [x, y] = pt(i, R);
    axes += `<line x1="${cx}" y1="${cy}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}" stroke="var(--border)" stroke-width="1"/>`;
    const [lx, ly] = pt(i, R + 20);
    labels += `<text x="${lx.toFixed(1)}" y="${ly.toFixed(1)}" font-size="10" fill="var(--text-3)" text-anchor="${lx > cx + 6 ? 'start' : lx < cx - 6 ? 'end' : 'middle'}" dominant-baseline="middle">${esc(items[i].label)}</text>`;
  }
  const poly = items.map((it, i) => pt(i, (R * Math.max(0, Math.min(100, it.value))) / 100).map((v) => v.toFixed(1)).join(',')).join(' ');
  const dots = items.map((it, i) => {
    const [x, y] = pt(i, (R * Math.max(0, Math.min(100, it.value))) / 100);
    return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3" fill="var(--primary)"/>`;
  }).join('');
  return `<svg viewBox="0 0 ${size} ${size}" style="width:100%;max-width:${size}px;display:block;margin:0 auto">
    ${rings}${axes}
    <polygon points="${poly}" fill="var(--primary)" fill-opacity="0.18" stroke="var(--primary)" stroke-width="2"/>
    ${dots}${labels}
  </svg>`;
}

async function renderRadar(skipNav) {
  if (!skipNav) store.navStack.push({ name: 'radar' });
  setView('radar');
  $('#app-title').textContent = '能力雷达';
  const view = $('#view');
  view.innerHTML = '<div class="spinner"></div>';
  let mods = [];
  try { mods = ((await api('/api/records/radar')) || {}).modules || []; } catch { mods = []; }
  const map = new Map(mods.map((m) => [m.chapter, m]));
  const items = RADAR_MODULES.map((label) => {
    const m = map.get(label);
    return { label, value: m ? m.rate : 0, total: m ? m.total : 0, avgSec: m ? m.avgSec : 0 };
  });
  view.innerHTML = '';
  const total = items.reduce((s, x) => s + x.total, 0);
  const card = el('div', 'card');
  card.innerHTML = `<h3>${ico('target', 16)} 能力雷达（历史 ${total} 次作答）</h3>
    <div class="card-sub">外圈是 100%，越靠外越强。只统计各模块的真题作答记录。</div>
    ${total ? radarSvg(items) : '<div class="empty">还没有足够的做题记录</div>'}
    <div style="margin-top:10px">
      ${items.map((it) => {
        const color = it.value >= 70 ? 'var(--green)' : it.value >= 50 ? '#d98b00' : 'var(--red)';
        return `<div style="margin:7px 0">
          <div style="display:flex;justify-content:space-between;font-size:12.5px">
            <span>${esc(it.label)}</span>
            <span class="muted">${it.total ? `${it.value}% · ${it.total} 题 · 均速 ${it.avgSec}s` : '未练过'}</span>
          </div>
          <div class="book-bar" style="margin-top:3px"><i style="width:${it.value}%;background:${color}"></i></div>
        </div>`;
      }).join('')}
    </div>`;
  view.appendChild(card);
  // 最弱模块 → 直接练
  const weak = items.filter((x) => x.total > 0).sort((a, b) => a.value - b.value)[0];
  if (weak) {
    const c2 = el('div', 'card', `
      <h3>${ico('zap', 16)} 最该补：${esc(weak.label)}</h3>
      <div class="card-sub">正确率 ${weak.value}%，共练过 ${weak.total} 题，均速 ${weak.avgSec} 秒。</div>
      <div class="sl-row"><button class="btn btn-primary" id="radar-train">${ico('target', 15)} 去练 15 题</button></div>
    `);
    view.appendChild(c2);
    $('#radar-train').onclick = () => renderPractice('公务员·行测', null, null, '0', false, weak.label, '全部');
  }
}

/** 交错练习：跨模块混排出题（训练题型切换能力） */
async function renderInterleave(skipNav) {
  if (!skipNav) store.navStack.push({ name: 'interleave' });
  setView('interleave');
  $('#app-title').textContent = '交错练习';
  const view = $('#view');
  view.innerHTML = `
    <div class="card">
      <h3>${ico('shuffle', 16)} 交错练习</h3>
      <div class="card-sub">把数量关系、言语、判断、资料、常识五个模块的题混在一起出。研究显示：混合练习比连续同类型更能训练"看到题就知道用什么方法"的切换能力。</div>
    <div class="cfg-group" style="margin-top:12px">题量</div>
      <div class="chip-row" id="il-count">
        ${[10, 15, 20].map((n) => `<span class="chip ${n === 15 ? 'on' : ''}" data-n="${n}">${n} 题</span>`).join('')}
      </div>
      <div class="sl-row" style="margin-top:14px">
        <button class="btn btn-primary" id="il-start">${ico('play', 15)} 开始交错练习</button>
      </div>
      <div class="muted" id="il-status"></div>
    </div>`;
  view.querySelectorAll('#il-count .chip').forEach((c) => {
    c.onclick = () => view.querySelectorAll('#il-count .chip').forEach((x) => x.classList.toggle('on', x === c));
  });
  $('#il-start').onclick = async () => {
    const n = Number(view.querySelector('#il-count .chip.on')?.dataset.n || 15);
    const st = $('#il-status');
    if (st) st.textContent = '正在组题…';
    try {
      const qs = await api(`/api/practice?subject=${encodeURIComponent('公务员·行测')}&interleave=1&n=${n}`);
      if (!qs || !qs.length) { if (st) st.textContent = '没有取到题目'; return; }
      const mods = [...new Set(qs.map((q) => q.chapter || '未分类'))];
      if (st) st.textContent = `已组 ${qs.length} 题，覆盖 ${mods.length} 个模块`;
      enterQuiz(qs, '公务员·行测', 'chapter', '交错练习', null, null, false);
    } catch (e) {
      if (st) st.textContent = '取题失败：' + e.message;
    }
  };
}

/** 反向出题：让学员自己改编一道题，AI 判断是否成立（深度加工，学习效果最强） */
function openReverseSheet(q) {
  const overlay = el('div', 'sheet-overlay');
  const orig = String(q.content || q.prompt || '').trim();
  const opts = (q.options || []).map((o) => String(o)).join(' / ');
  overlay.innerHTML = `
    <div class="sheet">
      <div class="sheet-head"><b>${ico('pen', 16)} 反向出题</b><button class="sheet-close">✕</button></div>
      <div class="card-sub">照着原题改一道：换数字、换条件、换问法都行。改完让 AI 判断「这题成立吗」——能把题改对，说明你真的懂了。</div>
      <div style="background:var(--bg-soft);border-radius:8px;padding:10px;margin:8px 0;font-size:12.5px;line-height:1.7;max-height:150px;overflow:auto">
        <b>原题</b><br>${esc(orig.slice(0, 400))}${opts ? `<br><span class="muted">${esc(opts)}</span>` : ''}
      </div>
      <textarea class="sl-input" id="rv-text" style="min-height:150px" placeholder="写出你改编后的题（题干 + 四个选项 + 你认为的答案）"></textarea>
      <button class="btn btn-primary btn-block" id="rv-check" style="margin-top:10px">让 AI 判断这题成立吗</button>
      <div id="rv-result" style="margin-top:10px"></div>
    </div>`;
  document.body.appendChild(overlay);
  overlay.querySelector('.sheet-close').onclick = () => overlay.remove();
  overlay.querySelector('#rv-check').onclick = async () => {
    const mine = overlay.querySelector('#rv-text').value.trim();
    if (mine.length < 10) { toast('先写一道题（至少 10 个字）'); return; }
    const btn = overlay.querySelector('#rv-check');
    const box = overlay.querySelector('#rv-result');
    btn.disabled = true;
    btn.textContent = '评审中…（约 3-8 秒）';
    box.innerHTML = '<div class="spinner" style="width:20px;height:20px"></div>';
    try {
      const r = await api('/api/ai/reverse-check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ original: orig, mine }),
      });
      if (!r || !r.ok) { box.innerHTML = `<div class="muted">${esc((r && r.notice) || '评审失败')}</div>`; }
      else {
        const issues = (r.issues || []).map((x) => `<div style="margin:2px 0">· ${esc(x)}</div>`).join('');
        box.innerHTML = `<div class="card" style="padding:10px">
          <div style="font-size:14px;font-weight:700;color:${r.pass ? 'var(--green)' : 'var(--red)'}">
            ${r.pass ? '✓ 这题成立' : '✗ 这题还有问题'}
          </div>
          ${issues ? `<div style="font-size:12.5px;line-height:1.8;margin-top:6px">${issues}</div>` : ''}
          ${r.answer ? `<div class="muted" style="margin-top:6px">AI 认为正确答案：${esc(r.answer)}</div>` : ''}
          ${r.hint ? `<div class="muted" style="margin-top:4px">改进建议：${esc(r.hint)}</div>` : ''}
        </div>`;
      }
    } catch (e) {
      box.innerHTML = `<div class="muted">评审失败：${esc(e.message)}</div>`;
    }
    btn.disabled = false;
    btn.textContent = '再评审一次';
  };
}

/** 数据备份：导出/导入做题记录、收藏、笔记、申论答案 + 本地 SRS 状态 */
/* ================= 数据备份 v2（2026-12-16）：补齐客户端状态 + 轻量自动备份 ================= */
const BK_META_KEY = 'backup_meta_v1';
const CLIENT_BK_KEYS = ['srs_state_v1', 'plan_v1', 'exam_history_v1', 'checkin_days_v1', 'daily_tasks_v1', 'search_history_v1', 'daily_font', 'sl_draft_v1', 'ai_point_batches_v1', 'ai_daily_v1', 'ai_cards_v1', 'ai_shenlun_papers_v1', 'wrong_questions', 'custom_practice_cfg'];
function backupMetaGet() { try { return JSON.parse(localStorage.getItem(BK_META_KEY) || '{}') || {}; } catch { return {}; } }
function backupMetaSet(meta) { try { localStorage.setItem(BK_META_KEY, JSON.stringify(meta)); } catch { /* ignore */ } }
function collectClientBackup() {
  const out = {};
  for (const k of CLIENT_BK_KEYS) { try { const v = localStorage.getItem(k); if (v != null) out[k] = JSON.parse(v); } catch { /* skip */ } }
  return out;
}
/** 把备份里的客户端状态（localStorage）合并回本机：并集/较新优先，不覆盖本地更新 */
function mergeClientBackup(c) {
  if (!c || typeof c !== 'object') return 0;
  let n = 0;
  const setJ = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); n++; } catch { /* ignore */ } };
  const getJ = (k, d) => { try { const v = JSON.parse(localStorage.getItem(k) || 'null'); return v == null ? d : v; } catch { return d; } };
  const arrUnion = (key) => {
    const inc = Array.isArray(c[key]) ? c[key] : null; if (!inc) return;
    const cur = Array.isArray(getJ(key, [])) ? getJ(key, []) : [];
    const seen = new Set(cur.map((x) => JSON.stringify(x)));
    const add = inc.filter((x) => !seen.has(JSON.stringify(x)));
    if (add.length) setJ(key, cur.concat(add).slice(-800));
  };
  if (c.srs_state_v1 && typeof c.srs_state_v1 === 'object') setJ('srs_state_v1', { ...getJ('srs_state_v1', {}), ...c.srs_state_v1 });
  if (c.plan_v1) setJ('plan_v1', c.plan_v1);
  if (c.daily_tasks_v1 && typeof c.daily_tasks_v1 === 'object') { const cur = getJ('daily_tasks_v1', {}); if (String(c.daily_tasks_v1.date || '') >= String(cur.date || '')) setJ('daily_tasks_v1', c.daily_tasks_v1); }
  if (c.daily_font && !localStorage.getItem('daily_font')) setJ('daily_font', c.daily_font);
  if (c.sl_draft_v1 && !localStorage.getItem('sl_draft_v1')) setJ('sl_draft_v1', c.sl_draft_v1);
  if (c.wrong_questions && !localStorage.getItem('wrong_questions')) setJ('wrong_questions', c.wrong_questions);
  if (c.custom_practice_cfg && !localStorage.getItem('custom_practice_cfg')) setJ('custom_practice_cfg', c.custom_practice_cfg);
  arrUnion('exam_history_v1'); arrUnion('checkin_days_v1'); arrUnion('search_history_v1');
  for (const key of ['ai_point_batches_v1', 'ai_daily_v1', 'ai_shenlun_papers_v1']) {
    const inc = Array.isArray(c[key]) ? c[key] : null; if (!inc) continue;
    const cur = Array.isArray(getJ(key, [])) ? getJ(key, []) : [];
    const idf = key === 'ai_point_batches_v1' ? 'batchId' : 'id';
    const seen = new Set(cur.map((x) => String(x[idf])));
    const add = inc.filter((x) => !seen.has(String(x[idf])));
    if (add.length) setJ(key, add.concat(cur).slice(0, 60));
  }
  if (c.ai_cards_v1 && typeof c.ai_cards_v1 === 'object') setJ('ai_cards_v1', { ...getJ('ai_cards_v1', {}), ...c.ai_cards_v1 });
  return n;
}
/** 组装备份 JSON：服务端数据 + 客户端 localStorage 状态 */
async function buildBackupPayload(light) {
  const data = await api('/api/backup/export' + (light ? '?light=1' : ''));
  if (data && data.error) throw new Error(data.error);
  data.client = collectClientBackup();
  try { data.srs = JSON.parse(localStorage.getItem('srs_state_v1') || '{}'); } catch { data.srs = {}; }
  try { data.plans = JSON.parse(localStorage.getItem('plan_v1') || 'null'); } catch { data.plans = null; }
  return data;
}
let __autoBkRunning = false;
/** 每周首次打开首页：自动导出一份轻量备份（不含自定义题库）并提示 */
async function maybeAutoBackup(stats) {
  if (__autoBkRunning) return;
  try {
    const meta = backupMetaGet();
    const last = Number(meta.lastAt) || 0;
    if (last && Date.now() - last < 7 * 86400000) return;
    __autoBkRunning = true;
    const data = await buildBackupPayload(true);
    const cc = data.counts || {};
    if (!((cc.records || 0) + (cc.favorites || 0) + (cc.notes || 0) + (cc.shenlun || 0) + (cc.doubts || 0) + (cc.aiQuestions || 0))) return;
    const text = JSON.stringify(data);
    const name = 'kaogong-backup-light-' + new Date().toISOString().slice(0, 10) + '.json';
    let ok = false;
    try { if (window.NativeDB && typeof window.NativeDB.saveText === 'function') { const res = window.NativeDB.saveText(name, text); if (res && !String(res).startsWith('error')) ok = true; } } catch { /* ignore */ }
    if (!ok) ok = downloadBytes(new TextEncoder().encode(text), name, 'application/json');
    if (ok) { backupMetaSet({ lastAt: Date.now(), lastKind: 'auto' }); toast('已自动备份本周数据（轻量，' + Math.round(text.length / 1024) + ' KB）'); }
    __autoBkRunning = false;
  } catch { __autoBkRunning = false; }
}
async function renderBackup(skipNav) {
  if (!skipNav) store.navStack.push({ name: 'backup' });
  setView('backup');
  $('#app-title').textContent = '数据备份';
  const view = $('#view');
  view.innerHTML = '';
  let counts = {};
  try { counts = ((await api('/api/backup/export?light=1')).counts) || {}; } catch { counts = {}; }
  const bmeta = backupMetaGet();
  const lastTxt = bmeta.lastAt ? ('上次备份：' + new Date(bmeta.lastAt).toLocaleString('zh-CN', { hour12: false }).slice(0, 16) + '（' + (bmeta.lastKind === 'auto' ? '自动' : '手动') + '）') : '还没有备份过';
  view.appendChild(el('div', 'card', `
    <h3>${ico('database', 16)} 数据备份</h3>
    <div class="card-sub">把学习数据导出成一个 JSON 文件；换手机或重装后导入即可恢复。导入是「合并去重」，不会覆盖现有数据。</div>
    <div style="margin:10px 0;font-size:12.5px;line-height:1.9">
      做题记录 <b>${counts.records ?? '-'}</b> 条 · 收藏 <b>${counts.favorites ?? '-'}</b> 条 ·
      笔记 <b>${counts.notes ?? '-'}</b> 条 · 申论答案 <b>${counts.shenlun ?? '-'}</b> 条<br>
      自定义题库 <b>${counts.customBatches ?? 0}</b> 批 / <b>${counts.customQuestions ?? 0}</b> 题 · 疑点 <b>${counts.doubts ?? 0}</b> 条 · 考点蒸馏 <b>${counts.distills ?? 0}</b> 条<br>
      AI 题池 <b>${counts.aiQuestions ?? 0}</b> 题 · 时政 <b>${counts.aiDaily ?? 0}</b> 条 · 一页纸 <b>${counts.aiCards ?? 0}</b> · AI 申论卷 <b>${counts.aiShenlun ?? 0}</b> 套
    </div>
    <div class="muted" id="bk-meta" style="margin-bottom:8px">${lastTxt} · 每周首次打开首页会自动做一次「轻量备份」（不含自定义题库）</div>
    <div class="sl-row">
      <button class="btn btn-primary" id="bk-export">${ico('upload', 15)} 导出完整备份</button>
      <button class="btn btn-ghost" id="bk-copy">${ico('copy', 15)} 复制备份文本</button>
      <label class="btn btn-ghost" for="bk-file" style="cursor:pointer">${ico('save', 15)} 导入备份</label>
      <input type="file" id="bk-file" accept=".json" hidden>
    </div>
    <div class="muted" id="bk-status">备份内容：做题记录、错题归因、收藏、笔记、申论答案、自定义题库、疑点、考点蒸馏、AI 题池/时政/一页纸、复习排期（SRS/FSRS）、备考计划、打卡、考试历史、搜索历史、AI 题池等</div>
  `));

  const st = $('#bk-status');
  const setSt = (t) => { if (st) st.textContent = t; };
  const bkCopy = $('#bk-copy');
  if (bkCopy) bkCopy.onclick = async () => {
    setSt('正在生成备份文本…');
    try {
      const data = await buildBackupPayload(false);
      const text = JSON.stringify(data);
      await navigator.clipboard.writeText(text);
      setSt('已复制到剪贴板（' + (text.length / 1024).toFixed(0) + ' KB）：粘贴到备忘录/微信收藏即可备份');
    } catch (e) { setSt('复制失败：' + e.message); }
  };
  $('#bk-export').onclick = async () => {
    setSt('正在导出…');
    try {
      const data = await buildBackupPayload(false);
      if (data && data.error) { setSt(data.error); return; }
      const text = JSON.stringify(data);
      const name = `kaogong-backup-${new Date().toISOString().slice(0, 10)}.json`;
      let ok = false; let savedPath = '';
      try {
        if (window.NativeDB && typeof window.NativeDB.saveText === 'function') {
          const res = window.NativeDB.saveText(name, text);
          if (res && !String(res).startsWith('error')) { ok = true; savedPath = String(res); }
        }
      } catch { /* 回退到浏览器下载 */ }
      if (!ok) ok = downloadBytes(new TextEncoder().encode(text), name, 'application/json');
      if (ok) backupMetaSet({ lastAt: Date.now(), lastKind: 'manual' });
      setSt(ok ? ('已导出：' + name + '（' + (text.length / 1024).toFixed(0) + ' KB）' + (savedPath ? (' → ' + savedPath + '（文件管理器 → 下载 可见）') : (window.NativeDB ? ' · 请到「下载」目录查找' : ' · 已保存到浏览器「下载」目录'))) : '导出失败，请用浏览器打开后重试');
      if (ok) { const mt = $('#bk-meta'); if (mt) mt.textContent = '上次备份：刚刚（手动） · 每周首次打开首页会自动做一次「轻量备份」（不含自定义题库）'; }
    } catch (e) { setSt('导出失败：' + e.message); }
  };
  $('#bk-file').onchange = async (e) => {
    const f = e.target.files && e.target.files[0];
    if (!f) return;
    setSt('正在导入…');
    try {
      const text = await f.text();
      const data = JSON.parse(text);
      const r = await api('/api/backup/import', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
      if (!r || !r.ok) { setSt((r && r.notice) || '导入失败'); return; }
      // 恢复客户端状态（localStorage）：SRS 排期 / 备考计划 / 打卡 / 考试历史 / 搜索历史 / AI 题池等
      let cn = 0;
      try {
        if (data.client && typeof data.client === 'object') cn = mergeClientBackup(data.client);
        else {
          // 兼容旧备份：只有 srs / plans 两个字段
          if (data.srs && typeof data.srs === 'object') { const local = JSON.parse(localStorage.getItem('srs_state_v1') || '{}'); localStorage.setItem('srs_state_v1', JSON.stringify({ ...local, ...data.srs })); cn++; }
          if (data.plans) { localStorage.setItem('plan_v1', JSON.stringify(data.plans)); cn++; }
        }
      } catch { /* 本地状态恢复失败不影响主体 */ }
      setSt('导入完成：记录 ' + r.records + ' · 收藏 ' + r.favorites + ' · 笔记 ' + r.notes + ' · 申论答案 ' + r.shenlun + ' · 自定义题库 ' + (r.customBatches || 0) + ' 批/' + (r.customQuestions || 0) + ' 题 · AI 题池 ' + (r.aiQuestions || 0) + ' · 时政 ' + (r.aiDaily || 0) + ' · 一页纸 ' + (r.aiCards || 0) + ' · 客户端状态 ' + cn + ' 项' + (r.repaired ? ' · 修复旧版坏数据 ' + r.repaired + ' 条' : '') + '（跳过重复 ' + (r.skipped || 0) + '）');
      toast('导入完成');
    } catch (err) {
      setSt('导入失败：' + err.message);
    }
  };
}

/** 拆分一块：拖动分割线，把切大的块切成两题（上→原题，下→新题） */
function openSplitSheet(q, card) {
  let src = '';
  try {
    const arr = Array.isArray(q.images) ? q.images : JSON.parse(q.images || '[]');
    src = (arr && arr[0] && arr[0].dataUrl) || '';
  } catch { src = ''; }
  if (!src) { toast('这块没有图片，无法拆分'); return; }
  const overlay = el('div', 'sheet-overlay');
  overlay.innerHTML = `
    <div class="sheet">
      <div class="sheet-head"><b>${ico('scissors', 16)} 拆分这一块</b><button class="sheet-close">✕</button></div>
      <div class="card-sub">上下拖动分割线，把这一块切成两道题。上半保留原题，下半新建一题。</div>
      <div style="position:relative;margin:10px 0">
        <img id="sp-img" src="${src}" style="width:100%;border-radius:8px;display:block;background:#fff">
        <div id="sp-line" style="position:absolute;left:0;right:0;height:2px;background:#ff3b30;top:50%;pointer-events:none"></div>
      </div>
      <input type="range" id="sp-pos" min="10" max="90" value="50" style="width:100%">
      <div class="muted" id="sp-pct" style="text-align:center">分割位置：50%</div>
      <div class="sl-row">
        <button class="btn btn-primary" id="sp-ok">确认拆分</button>
      </div>
    </div>`;
  document.body.appendChild(overlay);
  overlay.querySelector('.sheet-close').onclick = () => overlay.remove();
  const line = overlay.querySelector('#sp-line');
  const pct = overlay.querySelector('#sp-pct');
  const slider = overlay.querySelector('#sp-pos');
  const sync = () => {
    const v = Number(slider.value);
    line.style.top = v + '%';
    pct.textContent = `分割位置：${v}%`;
  };
  slider.oninput = sync;
  sync();
  overlay.querySelector('#sp-ok').onclick = async () => {
    const ratio = Number(slider.value) / 100;
    const btn = overlay.querySelector('#sp-ok');
    btn.disabled = true;
    btn.textContent = '处理中…';
    try {
      const img = await new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = rej; im.src = src; });
      const cut = Math.max(1, Math.round(img.height * ratio));
      const mk = (y, h) => {
        const cv = document.createElement('canvas');
        cv.width = img.width;
        cv.height = Math.max(1, h);
        cv.getContext('2d').drawImage(img, 0, y, img.width, h, 0, 0, img.width, h);
        return cv.toDataURL('image/jpeg', 0.85);
      };
      const top = mk(0, cut);
      const bottom = mk(cut, img.height - cut);
      const r = await api('/api/custom/questions/split', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: q.id, top, bottom, prompt: q.prompt }),
      });
      if (!r || !r.ok) { toast((r && r.notice) || '拆分失败'); btn.disabled = false; btn.textContent = '确认拆分'; return; }
      overlay.remove();
      // 更新原卡片图片 + 在下方插入新卡片（简单提示，重新进入校对页可看到两题）
      const im = card.querySelector('img');
      if (im) im.src = top;
      const tip = document.createElement('div');
      tip.className = 'muted';
      tip.style.cssText = 'font-size:11px;margin:4px 0;color:var(--green)';
      tip.textContent = `✓ 已拆成两题（新题 id ${r.newId}），重新进入本页可见`;
      card.insertBefore(tip, card.children[1] || null);
      toast('已拆分，返回再进可看到两道题');
    } catch (e) {
      toast('拆分失败：' + e.message);
      btn.disabled = false;
      btn.textContent = '确认拆分';
    }
  };
}

/** 战略放弃训练：限时逐题，允许"跳过/蒙"，交卷后算"放弃收益" */
async function renderSkipTraining(skipNav) {
  if (!skipNav) store.navStack.push({ name: 'skip-training' });
  setView('skip-training');
  $('#app-title').textContent = '放弃训练';
  const view = $('#view');
  const st = { running: false, qs: [], idx: 0, sec: 55, left: 55, timer: null, log: [], radar: new Map() };
  view.innerHTML = '';
  view.appendChild(el('div', 'card', `
    <h3>${ico('target', 16)} 战略放弃训练</h3>
    <div class="card-sub">行测真正的胜负手是「知道哪题该扔」。每题限时 55 秒：会做就选，不会就点「跳过·蒙一个」。
      交卷后我会算：你跳过的题如果硬做，按你在该模块的历史正确率，到底是赚还是亏。</div>
    <div class="cfg-group" style="margin-top:12px">题量</div>
    <div class="chip-row" id="sk-count">
      ${[10, 15, 20].map((n) => `<span class="chip ${n === 15 ? 'on' : ''}" data-n="${n}">${n} 题</span>`).join('')}
    </div>
    <div class="cfg-group" style="margin-top:10px">每题秒数</div>
    <div class="chip-row" id="sk-sec">
      ${[45, 55, 70].map((n) => `<span class="chip ${n === 55 ? 'on' : ''}" data-n="${n}">${n} 秒</span>`).join('')}
    </div>
    <div class="sl-row" style="margin-top:14px">
      <button class="btn btn-primary" id="sk-start">${ico('play', 15)} 开始</button>
    </div>
    <div class="muted" id="sk-status"></div>
  `));
  const stage = el('div', '');
  view.appendChild(stage);
  view.querySelectorAll('#sk-count .chip').forEach((c) => { c.onclick = () => view.querySelectorAll('#sk-count .chip').forEach((x) => x.classList.toggle('on', x === c)); });
  view.querySelectorAll('#sk-sec .chip').forEach((c) => { c.onclick = () => view.querySelectorAll('#sk-sec .chip').forEach((x) => x.classList.toggle('on', x === c)); });

  const stopTimer = () => { if (st.timer) { clearInterval(st.timer); st.timer = null; } };

  const renderOne = () => {
    const q = st.qs[st.idx];
    if (!q) { finish(); return; }
    st.left = st.sec;
    stage.innerHTML = '';
    const card = el('div', 'card');
    const opts = (q.options || []).map((o, i) => `<button class="btn btn-ghost btn-block sk-opt" data-i="${i}" style="margin:6px 0;text-align:left">${LETTERS[i]}. ${esc(String(o).replace(/^[A-H][.、．]\s*/, ''))}</button>`).join('');
    card.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;font-size:12px" class="muted">
        <span>第 ${st.idx + 1}/${st.qs.length} 题 · ${esc(q.chapter || '')}</span>
        <b id="sk-left" style="color:var(--primary)">${st.left}s</b>
      </div>
      <div class="book-bar" style="margin:6px 0"><i id="sk-bar" style="width:100%;background:var(--primary)"></i></div>
      <div class="q-content" style="margin:10px 0">${sanitizeHtml(q.contentHtml) || esc(q.content || '')}</div>
      <div id="sk-opts">${opts}</div>
      <div class="sl-row" style="margin-top:12px">
        <button class="btn btn-ghost" id="sk-skip">跳过 · 蒙一个（不扣分）</button>
      </div>`;
    stage.appendChild(card);
    card.querySelectorAll('.sk-opt').forEach((b) => {
      b.onclick = () => answer(Number(b.dataset.i));
    });
    card.querySelector('#sk-skip').onclick = () => { record(null); next(); };
    stopTimer();
    st.timer = setInterval(() => {
      st.left -= 1;
      const el1 = document.getElementById('sk-left');
      const bar = document.getElementById('sk-bar');
      if (el1) el1.textContent = st.left + 's';
      if (bar) bar.style.width = Math.max(0, (st.left / st.sec) * 100) + '%';
      if (st.left <= 0) { stopTimer(); record(null); next(); }
    }, 1000);
  };

  const record = (picked) => {
    const q = st.qs[st.idx];
    const ans = q.answerIndex;
    const ok = picked != null && ans != null && Number(picked) === Number(ans);
    st.log.push({ chapter: q.chapter || '未分类', picked, ok, answered: picked != null, sec: st.sec - st.left });
    if (picked != null) {
      api('/api/records', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ questionId: q.questionId ?? q.id, subject: '公务员·行测', chapter: q.chapter || '未分类', type: 1, selected: [picked], correct: ok, costMs: (st.sec - st.left) * 1000 }),
      }).catch(() => {});
    }
  };

  const answer = (i) => { stopTimer(); record(i); next(); };

  const next = () => {
    st.idx += 1;
    if (st.idx >= st.qs.length) { finish(); return; }
    renderOne();
  };

  const finish = () => {
    stopTimer();
    const answered = st.log.filter((x) => x.answered);
    const skipped = st.log.filter((x) => !x.answered);
    const right = answered.filter((x) => x.ok).length;
    // 跳过收益：按模块历史正确率估算"硬做能拿几分"
    let expect = 0;
    const rows = skipped.map((x) => {
      const r = st.radar.get(x.chapter);
      const rate = r ? r.rate : 50;
      expect += rate / 100;
      return { chapter: x.chapter, rate };
    });
    const worthSkip = rows.filter((r) => r.rate < 45).length;
    const notWorth = rows.filter((r) => r.rate >= 60).length;
    const total = st.log.length;
    const score = right + expect;
    stage.innerHTML = '';
    const card = el('div', 'card');
    card.innerHTML = `
      <h3>${ico('chart', 16)} 交卷 · ${right}/${answered.length} 答对</h3>
      <div class="card-sub">共 ${total} 题，跳过 ${skipped.length} 题</div>
      <div style="margin-top:10px;font-size:13px;line-height:2">
        <div>放弃收益：按你各模块历史正确率估算，跳过 ${skipped.length} 题里
          <b style="color:var(--green)">${worthSkip} 题跳得对</b>（正确率 &lt;45%），
          <b style="color:var(--red)">${notWorth} 题不该跳</b>（正确率 ≥60%）。</div>
        <div class="muted">期望得分 ≈ ${score.toFixed(1)} / ${total}</div>
      </div>
      ${rows.length ? `<div style="margin-top:10px;font-size:12.5px;line-height:1.9">
        ${rows.map((r) => `<div>· ${esc(r.chapter)}（历史 ${r.rate}%）</div>`).join('')}
      </div>` : ''}
      <div class="card-sub" style="margin-top:10px">${worthSkip >= skipped.length * 0.6 ? '你的放弃判断不错，继续保持。' : notWorth > 0 ? '有该做却没做的题——先判断"这题我见过没"，再决定跳。' : '继续积累，跳过的题会按你的历史正确率自动评估。'}</div>
      <div class="sl-row"><button class="btn btn-primary" id="sk-again">再来一轮</button></div>`;
    stage.appendChild(card);
    const again = card.querySelector('#sk-again');
    if (again) again.onclick = () => renderSkipTraining(true);
  };

  $('#sk-start').onclick = async () => {
    const n = Number(view.querySelector('#sk-count .chip.on')?.dataset.n || 15);
    st.sec = Number(view.querySelector('#sk-sec .chip.on')?.dataset.n || 55);
    const stEl = $('#sk-status');
    if (stEl) stEl.textContent = '正在组题…';
    try {
      const [qs, radar] = await Promise.all([
        api(`/api/practice?subject=${encodeURIComponent('公务员·行测')}&interleave=1&n=${n}`),
        api('/api/records/radar').catch(() => ({ modules: [] })),
      ]);
      if (!qs || !qs.length) { if (stEl) stEl.textContent = '没取到题目'; return; }
      st.radar = new Map(((radar && radar.modules) || []).map((m) => [m.chapter, m]));
      st.qs = qs; st.idx = 0; st.log = [];
      if (stEl) stEl.textContent = '';
      renderOne();
    } catch (e) {
      if (stEl) stEl.textContent = '取题失败：' + e.message;
    }
  };
}

/** 今日处方：学习时长/打卡 + 按错因与四象限给出今天的 3 件事（0 token） */
async function buildTodayPrescription() {
  const card = el('div', 'card');
  card.innerHTML = `<h3>${ico('clipboard', 16)} 今日处方</h3><div class="muted" id="rx-body">正在诊断…</div>`;
  try {
    const [study, reasons, quad] = await Promise.all([
      api('/api/records/study?days=7').catch(() => null),
      api('/api/records/reasons').catch(() => null),
      api('/api/records/quadrant').catch(() => null),
    ]);
    const st = study || { today: { minutes: 0, count: 0 }, streak: 0, days: [] };
    const rs = (reasons && reasons.reasons) || [];
    const labeled = rs.filter((x) => x.reason !== '未标注');
    const top = labeled.sort((a, b) => b.n - a.n)[0];
    const tasks = [];
    if (top) {
      const map = {
        计算错: `说明正确率高但落笔出错，今天做 10 组速算（速算训练）`,
        看错题: `今天做「审题训练」：只圈题干关键词，不做题，10 题一组`,
        知识点不会: `回到考点：把最近错题按模块看一遍解析，再做 15 题同模块`,
        蒙的: `今天练「二选一决策」：排除两个后必须给出选择理由`,
      };
      tasks.push(map[top.reason] || `错因「${top.reason}」最多，针对性练 15 题`);
    }
    try {
      const cf = await api('/api/records/comfort').catch(() => null);
      if (cf && cf.comfort) tasks.unshift('⚠ ' + cf.suggestion);
    } catch { /* 忽略 */ }
    if (quad && quad.total > 0) {
      if (quad.fastWrong > quad.fastRight) tasks.push('快而错偏多：放慢 10 秒，做完题先核对条件和单位');
      else if (quad.slowRight > quad.fastRight) tasks.push('会但慢：用「速算训练」限时，把单题压到 60 秒内');
      else if (quad.slowWrong > 0) tasks.push('又慢又错：这类题先看解析，别硬刷');
    }
    const due = srsStats();
    if (due.due > 0) tasks.push(`今日待复习 ${due.due} 题（FSRS 排期），先清掉再练新题`);
    if (!tasks.length) tasks.push('暂无足够数据：先做 15 题交错练习，让系统认识你');
    const minutes = st.today.minutes || 0;
    card.innerHTML = `
      <h3>${ico('clipboard', 16)} 今日处方</h3>
      <div style="display:flex;gap:10px;margin:10px 0">
        <div style="flex:1;background:var(--bg-soft);border-radius:8px;padding:8px 10px">
          <div style="font-size:18px;font-weight:800">${minutes}</div>
          <div class="muted" style="font-size:11px">今日分钟</div>
        </div>
        <div style="flex:1;background:var(--bg-soft);border-radius:8px;padding:8px 10px">
          <div style="font-size:18px;font-weight:800">${st.today.count || 0}</div>
          <div class="muted" style="font-size:11px">今日题数</div>
        </div>
        <div style="flex:1;background:var(--bg-soft);border-radius:8px;padding:8px 10px">
          <div style="font-size:18px;font-weight:800">${st.streak || 0}</div>
          <div class="muted" style="font-size:11px">连续打卡</div>
        </div>
      </div>
      <div style="font-size:13px;line-height:1.9">${tasks.slice(0, 3).map((t, i) => `<div>${i + 1}. ${esc(t)}</div>`).join('')}</div>`;
  } catch (e) {
    card.querySelector('#rx-body').textContent = '诊断失败：' + e.message;
  }
  return card;
}

/** 申论关键词微练：只圈关键词，不做整篇（一天能练十几段） */
async function renderKeywordDrill(skipNav) {
  if (!skipNav) store.navStack.push({ name: 'keyword-drill' });
  setView('keyword-drill');
  $('#app-title').textContent = '关键词微练';
  const view = $('#view');
  const st = { q: null, n: 0, ok: 0 };
  const stage = el('div', '');
  view.innerHTML = '';
  const card = el('div', 'card', `
    <h3>${ico('target', 16)} 申论关键词微练</h3>
    <div class="card-sub">申论提分慢是因为每次都练整篇。这里只让你<b>抓 5 个关键词</b>——2 分钟一段，一天能练十几段。
      提交后 AI 只看：抓到哪些、漏了哪些、哪些无关。</div>
    <div class="sl-row" style="margin-top:10px">
      <button class="btn btn-primary" id="kw-next">${ico('refresh', 15)} 抽一段材料</button>
      <span class="muted" id="kw-stat">已练 0 段</span>
    </div>
  `);
  view.appendChild(card);
  view.appendChild(stage);

  const renderQuestion = () => {
    // 材料引用人性化：把「给定资料2097393」这类长 id 按出现顺序编号为 给定资料1/2…
    const humanizeMaterial = (txt) => {
      const map = new Map();
      return String(txt || "").replace(/给定资料\s*(\d{4,})/g, (m, id) => {
        if (!map.has(id)) map.set(id, map.size + 1);
        return "给定资料" + map.get(id);
      });
    };
    // 材料排版：按「材料N」/换行切段，段落间距 + 首行缩进，避免一大坨文字
    const __nfkc = (x) => { try { return String(x || "").normalize("NFKC"); } catch { return String(x || ""); } };
    const buildMaterialHtml = (txt) => {
      const raw = humanizeMaterial(__nfkc(txt));
      const parts = raw.split(/\n+/).map((x) => x.trim()).filter(Boolean);
      const paras = [];
      for (const part of parts) {
        const segs = part.split(/(?=材料\s*\d+)/).filter((x) => x.trim());
        paras.push(...segs);
      }
      return paras.map((x) => `<p>${esc(x)}</p>`).join("");
    };
    const q = st.q;
    if (!q) { stage.innerHTML = '<div class="empty">没有抽到申论题（题库需要申论材料）</div>'; return; }
    const materialHtml = buildMaterialHtml(q.material);
    stage.innerHTML = '';
    const c = el('div', 'card');
    c.innerHTML = `
      <div class="muted" style="font-size:12px">${esc(q.paperName || '')}</div>
      <div class="kw-req">
        <div class="kw-label">作答要求</div>
        <div class="kw-req-body">${esc(humanizeMaterial(String(q.content || "").slice(0, 600)))}</div>
      </div>
      <details class="kw-mat" open>
        <summary>给定材料（共 ${String(q.material || "").replace(/\s/g, "").length} 字，可滚动阅读）</summary>
        <div class="kw-mat-body" style="max-height:48vh">${materialHtml}</div>
      </details>
      <div id="kw-inputs" style="display:flex;flex-direction:column;gap:6px">
        ${[1, 2, 3, 4, 5].map((i) => `<input type="text" class="field-input" id="kw-${i}" placeholder="关键词 ${i}" maxlength="20">`).join('')}
      </div>
      <button class="btn btn-primary btn-block" id="kw-submit" style="margin-top:10px">交给我判</button>
      <div id="kw-result" style="margin-top:10px"></div>`;
    stage.appendChild(c);
    c.querySelector('#kw-submit').onclick = async () => {
      const kws = [1, 2, 3, 4, 5].map((i) => (c.querySelector(`#kw-${i}`).value || '').trim()).filter(Boolean);
      if (!kws.length) { toast('先写至少 1 个关键词'); return; }
      const box = c.querySelector('#kw-result');
      const btn = c.querySelector('#kw-submit');
      btn.disabled = true;
      btn.textContent = '判定中…';
      box.innerHTML = '<div class="spinner" style="width:20px;height:20px"></div>';
      try {
        const r = await api('/api/ai/keyword-check', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ question: q.content, material: q.material, keywords: kws }),
        });
        if (!r || !r.ok) { box.innerHTML = `<div class="muted">${esc((r && r.notice) || '判定失败')}</div>`; }
        else {
          st.n += 1;
          const stat = document.getElementById('kw-stat');
          if (stat) stat.textContent = `已练 ${st.n} 段`;
          box.innerHTML = `<div class="card" style="padding:10px">
            <div style="font-size:14px;font-weight:700">得分 ${'★'.repeat(Math.max(0, Math.min(5, r.score))) || '—'} ${r.score}/5</div>
            ${(r.hit || []).length ? `<div style="margin-top:6px;font-size:12.5px;color:var(--green)">✓ 抓到了：${r.hit.map(esc).join(' / ')}</div>` : ''}
            ${(r.miss || []).length ? `<div style="margin-top:4px;font-size:12.5px;color:var(--red)">✗ 漏掉了：${r.miss.map(esc).join(' / ')}</div>` : ''}
            ${(r.irrelevant || []).length ? `<div style="margin-top:4px;font-size:12.5px;color:var(--muted)">· 无关：${r.irrelevant.map(esc).join(' / ')}</div>` : ''}
            ${r.advice ? `<div class="muted" style="margin-top:6px">${esc(r.advice)}</div>` : ''}
          </div>`;
        }
      } catch (e) { box.innerHTML = `<div class="muted">判定失败：${esc(e.message)}</div>`; }
      btn.disabled = false;
      btn.textContent = '再判一次';
    };
  };

  $('#kw-next').onclick = async () => {
    const stEl = $('#kw-stat');
    if (stEl) stEl.textContent = '抽题中…';
    try {
      const r = await api(`/api/shenlun/random?subject=${encodeURIComponent('公务员·申论')}`);
      if (!r || !r.question) { if (stEl) stEl.textContent = (r && r.notice) || '没抽到题'; return; }
      st.q = { content: r.question.content, paperName: r.paperName, material: r.material || '' };
      if (stEl) stEl.textContent = `已练 ${st.n} 段`;
      renderQuestion();
    } catch (e) { if (stEl) stEl.textContent = '抽题失败：' + e.message; }
  };
}

/** AI 追问式复盘：先 3 问，再判定（比直接看解析更有效） */
function openSocraticSheet(q, correct) {
  const overlay = el('div', 'sheet-overlay');
  overlay.innerHTML = `
    <div class="sheet">
      <div class="sheet-head"><b>${ico('sparkles', 16)} AI 追问我</b><button class="sheet-close">✕</button></div>
      <div class="card-sub">先不给解析：我用 3 个问题带你过一遍。答不上来才说明没真懂。</div>
      <div id="sc-body" style="margin-top:10px"><div class="spinner" style="width:20px;height:20px"></div></div>
    </div>`;
  document.body.appendChild(overlay);
  overlay.querySelector('.sheet-close').onclick = () => overlay.remove();
  const body = overlay.querySelector('#sc-body');
  (async () => {
    try {
      const r = await api('/api/ai/socratic', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'questions', question: String(q.content || q.prompt || '').slice(0, 900), answer: String(correct || q.answer || '') }),
      });
      if (!r || !r.ok) { body.innerHTML = `<div class="muted">${esc((r && r.notice) || '生成失败')}</div>`; return; }
      const qs = r.questions || [];
      body.innerHTML = `
        ${qs.map((x, i) => `<div style="margin:10px 0">
          <div style="font-size:13px;font-weight:600">${i + 1}. ${esc(x)}</div>
          <textarea class="sl-input" id="sc-a-${i}" style="min-height:54px;margin-top:4px" placeholder="用自己的话说，一两句就行"></textarea>
        </div>`).join('')}
        <button class="btn btn-primary btn-block" id="sc-judge">看看我懂没懂</button>
        <div id="sc-out" style="margin-top:10px"></div>`;
      body.querySelector('#sc-judge').onclick = async () => {
        const answers = qs.map((_, i) => (body.querySelector(`#sc-a-${i}`).value || '').trim());
        const out = body.querySelector('#sc-out');
        const btn = body.querySelector('#sc-judge');
        btn.disabled = true;
        btn.textContent = '判定中…';
        out.innerHTML = '<div class="spinner" style="width:20px;height:20px"></div>';
        try {
          const rr = await api('/api/ai/socratic', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ mode: 'judge', question: String(q.content || q.prompt || '').slice(0, 900), answer: String(correct || q.answer || ''), questions: qs, answers }),
          });
          if (!rr || !rr.ok) { out.innerHTML = `<div class="muted">${esc((rr && rr.notice) || '判定失败')}</div>`; }
          else {
            out.innerHTML = `<div class="card" style="padding:10px">
              <div style="font-size:14px;font-weight:700">${esc(rr.verdict || '已判定')} · ${rr.score || 0}/5</div>
              ${rr.correction ? `<div style="margin-top:6px;font-size:12.5px;line-height:1.8">${esc(rr.correction)}</div>` : ''}
            </div>`;
          }
        } catch (e) { out.innerHTML = `<div class="muted">判定失败：${esc(e.message)}</div>`; }
        btn.disabled = false;
        btn.textContent = '再判一次';
      };
    } catch (e) { body.innerHTML = `<div class="muted">生成失败：${esc(e.message)}</div>`; }
  })();
}

/** 资料分析「只列式不算」：抽一道资料分析题，选对算式即可（生成一次永久缓存） */
async function renderFormulaDrill(skipNav) {
  if (!skipNav) store.navStack.push({ name: 'formula-drill' });
  setView('formula-drill');
  $('#app-title').textContent = '只列式不算';
  const view = $('#view');
  const st = { q: null, n: 0, ok: 0 };
  view.innerHTML = '';
  view.appendChild(el('div', 'card', `
    <h3>${ico('target', 16)} 资料分析 · 只列式不算</h3>
    <div class="card-sub">资料分析失分多半不是算错，而是<b>列错式/找错数</b>。这里只让你选正确的算式，不用算出结果——练的是"看到问法就知道怎么列"。</div>
    <div class="sl-row" style="margin-top:10px">
      <button class="btn btn-primary" id="fd-next">${ico('refresh', 15)} 抽一题</button>
      <button class="btn btn-ghost" id="fd-ai">${ico('sparkles', 15)} AI 出新题</button>
      <span class="muted" id="fd-stat">已练 0 题</span>
    </div>
  `));
  const stage = el('div', '');
  view.appendChild(stage);

  const render = (d) => {
    stage.innerHTML = '';
    const card = el('div', 'card');
    card.innerHTML = `
      <div class="muted" style="font-size:12px">${esc(st.q.chapter || '资料分析')}</div>
      <div class="q-content" style="margin:8px 0;font-size:13px;line-height:1.8">${sanitizeHtml(st.q.contentHtml) ? fixImgLoading(sanitizeHtml(st.q.contentHtml)) : esc(st.q.content || '')}</div>
      ${st.q.material ? `<details style="margin:8px 0" open><summary style="cursor:pointer;font-size:12.5px;color:var(--muted)">给定材料（点击图片可放大）</summary>
        <div class="mat-body fd-mat" style="font-size:12.5px;line-height:1.85;max-height:340px;overflow:auto;background:var(--bg-soft);border-radius:8px;padding:10px;margin-top:6px">${(function(){const m=String(st.q.material||"");const isHtml=/<(p|div|table|img|br)\b/i.test(m);return isHtml?fixImgLoading(sanitizeHtml(m)):esc(m).replace(/\n/g,"<br>");})()}</div></details>` : ""}
      <div style="margin-top:8px;font-size:12.5px;color:var(--text-2)">要求：${esc(d.stem || '选出正确算式')}</div>
      <div id="fd-opts" style="margin-top:10px">
        ${(d.options || []).map((o, i) => `<button class="btn btn-ghost btn-block fd-opt" data-i="${i}" style="margin:6px 0;text-align:left;font-family:ui-monospace,Menlo,monospace">${LETTERS[i]}. ${esc(o)}</button>`).join('')}
      </div>
      <div id="fd-fb" style="margin-top:10px"></div>`;
    stage.appendChild(card);
    // 材料/题干里的图片点击放大（资料分析宽表格看不清）
    card.querySelectorAll('.fd-mat img, .q-content img').forEach((img) => {
      img.style.cursor = 'zoom-in';
      img.onclick = (e) => { e.stopPropagation(); openImageViewer(img.getAttribute('src') || img.src, img.alt || '材料图片'); };
    });
    card.querySelectorAll('.fd-opt').forEach((b) => {
      b.onclick = () => {
        const pick = Number(b.dataset.i);
        const right = pick === Number(d.answer_index);
        card.querySelectorAll('.fd-opt').forEach((x) => { x.disabled = true; });
        b.style.borderColor = right ? 'var(--green)' : 'var(--red)';
        if (!right) {
          const okBtn = card.querySelector(`.fd-opt[data-i="${d.answer_index}"]`);
          if (okBtn) okBtn.style.borderColor = 'var(--green)';
        }
        st.n += 1;
        if (right) st.ok += 1;
        const stat = document.getElementById('fd-stat');
        if (stat) stat.textContent = `已练 ${st.n} 题 · 对 ${st.ok}`;
        const fb = card.querySelector('#fd-fb');
        fb.innerHTML = `<div class="card" style="padding:10px">
          <div style="font-weight:700;color:${right ? 'var(--green)' : 'var(--red)'}">${right ? '✓ 列式正确' : '✗ 列式不对'}</div>
          ${d.note ? `<div class="muted" style="margin-top:4px;font-size:12.5px">${esc(d.note)}</div>` : ''}
        </div>`;
        if (st.q.questionId || st.q.id) {
          api('/api/records', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ questionId: st.q.questionId ?? st.q.id, subject: '公务员·行测', chapter: st.q.chapter || '资料分析', type: 1, selected: [pick], correct: right, costMs: 0 }),
          }).catch(() => {});
        }
      };
    });
  };

  $('#fd-ai').onclick = async () => {
    const stEl = $('#fd-stat');
    if (stEl) stEl.textContent = 'AI 正在出一道新题…（约 4 秒）';
    try {
      const d = await api('/api/ai/formula-generate', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ topic: '任意统计公报风格', difficulty: '中等' }),
      });
      if (!d || !d.ok) { if (stEl) stEl.textContent = (d && d.notice) || 'AI 出新题失败'; return; }
      st.q = { chapter: '资料分析 · AI 新题', content: d.stem || '选出正确算式', material: d.material || '', questionId: null };
      if (stEl) stEl.textContent = `已练 ${st.n} 题 · 对 ${st.ok}`;
      render(d);
    } catch (e) {
      if (stEl) stEl.textContent = 'AI 出新题失败：' + e.message;
    }
  };
  $('#fd-next').onclick = async () => {
    const stEl = $('#fd-stat');
    if (stEl) stEl.textContent = '抽题中…';
    try {
      const qs = await api(`/api/practice?subject=${encodeURIComponent('公务员·行测')}&group=${encodeURIComponent('资料分析')}&sub=${encodeURIComponent('全部')}&n=1`);
      const q = (qs || [])[0];
      if (!q) { if (stEl) stEl.textContent = '没抽到资料分析题'; return; }
      st.q = q;
      if (stEl) stEl.textContent = '生成算式中…';
      const d = await api('/api/ai/formula-drill', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ questionId: q.questionId ?? q.id, content: q.content || '', material: q.material || '', options: q.options || [] }),
      });
      if (!d || !d.ok) { if (stEl) stEl.textContent = (d && d.notice) || '生成失败'; return; }
      if (stEl) stEl.textContent = `已练 ${st.n} 题 · 对 ${st.ok}`;
      render(d);
    } catch (e) { if (stEl) stEl.textContent = '失败：' + e.message; }
  };
}

// 全真模考开关：true 时禁止暂停/看解析（交卷后自动复位）
let QUIZ_STRICT = false;

/** 全真模考：严格模式（不可暂停/不可看解析/倒计时到点自动交卷） */
async function startMockExam() {
  const ok = window.confirm('全真模考：公务员·行测官方卷型，限时 120 分钟。\n\n规则：不能暂停、不能看解析、退出即算弃考。\n\n现在开始？');
  if (!ok) return;
  toast('正在组卷…');
  try {
    const r = await api('/api/paper/generate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subject: '公务员·行测', count: 130, types: [1] }) });
    if (!r || !r.ok) { toast((r && r.error) || '组卷失败'); return; }
    QUIZ_STRICT = true;
    enterQuiz(r.questions, r.subject || '公务员·行测', 'quiz', null, null, (r.durationMinutes || 120) * 60);
  } catch (e) {
    toast('组卷失败：' + e.message);
  }
}

/** 方法库：管理从名师讲义蒸馏出来的申论答题方法（查看/绑定 AI/删除） */
async function renderSkillLibrary(skipNav) {
  if (!skipNav) store.navStack.push({ name: 'skill-library' });
  setView('skill-library');
  $('#app-title').textContent = '方法库';
  const view = $('#view');
  view.innerHTML = '<div class="spinner"></div>';
  let skills = [];
  let agents = [];
  try {
    const [s, a] = await Promise.all([
      api('/api/skills').catch(() => []),
      api('/api/ai/agents').then((d) => d.agents || d || []).catch(() => []),
    ]);
    skills = Array.isArray(s) ? s : (s.skills || []);
    agents = Array.isArray(a) ? a : [];
  } catch { /* 忽略 */ }
  view.innerHTML = '';
  // ---------- 掌握度（本地存储，按技能 id） ----------
  const MASTERY = [
    ['mastered', '熟练', '#16a34a'],
    ['usable', '会用', '#2563eb'],
    ['known', '了解', '#d97706'],
    ['unclear', '不清楚', '#dc2626'],
    ['review', '待复习', '#7c3aed'],
  ];
  const mkKey = 'skill_mastery_v1';
  const loadM = () => { try { return JSON.parse(localStorage.getItem(mkKey) || '{}'); } catch { return {}; } };
  const saveM = (m) => { try { localStorage.setItem(mkKey, JSON.stringify(m)); } catch { /* 忽略 */ } };
  const masteryOf = (id) => (loadM()[String(id)] || '');
  const masteryName = (k) => (MASTERY.find((x) => x[0] === k) || [])[1] || '';
  const masteryColor = (k) => (MASTERY.find((x) => x[0] === k) || [null, null, 'var(--muted)'])[2];
  let sklFilter = 'all';

  const renderMasteryBar = (wrap, id) => {
    const cur = masteryOf(id);
    wrap.innerHTML = MASTERY.map(([k, name, color]) =>
      `<span class="mk-chip ${cur === k ? 'on' : ''}" data-k="${k}" style="${cur === k ? 'background:' + color + ';border-color:' + color : ''}">${name}</span>`).join('');
    wrap.querySelectorAll('.mk-chip').forEach((c) => {
      c.onclick = (ev) => {
        ev.stopPropagation();
        const m = loadM();
        const k = c.dataset.k;
        if (m[String(id)] === k) delete m[String(id)]; else m[String(id)] = k;
        saveM(m);
        renderMasteryBar(wrap, id);
        updateStats();
      };
    });
  };

  const updateStats = () => {
    const m = loadM();
    const box = document.getElementById('skl-stats');
    if (box) {
      box.innerHTML = MASTERY.map(([k, name, color]) => {
        const n = skills.filter((s) => m[String(s.id)] === k).length;
        return `<span class="mk-stat" data-k="${k}"><i style="background:${color}"></i>${name} <b>${n}</b></span>`;
      }).join('');
    }
    // 筛选生效
    document.querySelectorAll('.skl-card').forEach((card) => {
      const id = card.dataset.id;
      const k = m[String(id)] || '';
      const show = sklFilter === 'all' || (sklFilter === 'none' ? !k : k === sklFilter);
      card.style.display = show ? '' : 'none';
    });
  };
  view.appendChild(el('div', 'card', `
    <h3>${ico('folder', 16)} 方法库（${skills.length} 个）</h3>
    <div class="card-sub">这些是你从讲义/笔记蒸馏出来的答题方法。绑定给「申论批改 AI」后，生成参考答案与批改都会按该方法组织。</div>
    <div class="sl-row">
      <button class="btn btn-primary" id="skl-add">${ico('plus', 15)} 再蒸馏一个</button>
    </div>
  `));
  $('#skl-add').onclick = () => renderSkillBuilder();
  const statCard = el('div', 'card');
  statCard.innerHTML = '<div class="muted" style="font-size:12px;margin-bottom:6px">掌握度（点一下即存，只存在本机）</div><div id="skl-stats" class="mk-stats"></div>'
    + '<div class="chip-row" id="skl-filter" style="margin-top:8px"><span class="chip on" data-k="all">全部</span><span class="chip" data-k="review">待复习</span><span class="chip" data-k="unclear">不清楚</span><span class="chip" data-k="none">未标注</span></div>';
  view.appendChild(statCard);
  statCard.querySelectorAll('#skl-filter .chip').forEach((c) => {
    c.onclick = () => {
      statCard.querySelectorAll('#skl-filter .chip').forEach((x) => x.classList.toggle('on', x === c));
      sklFilter = c.dataset.k;
      updateStats();
    };
  });

  if (!skills.length) {
    view.appendChild(el('div', 'empty', '方法库还是空的。去「资料转技能」上传讲义，蒸馏类型选「申论答题方法」。'));
    return;
  }

  for (const sk of skills) {
    const files = Array.isArray(sk.files) ? sk.files : [];
    const inUse = Array.isArray(sk.inUse) ? sk.inUse.filter(Boolean) : [];
    const card = el('div', 'card skl-card');
    card.dataset.id = String(sk.id);
    card.innerHTML = `
      <div style="display:flex;justify-content:space-between;gap:8px;align-items:flex-start">
        <div style="min-width:0">
          <h3 style="margin:0 0 4px">${ico('sparkles', 15)} ${esc(sk.name)}</h3>
          <div class="muted" style="font-size:12px;line-height:1.7">${esc(String(sk.description || '').slice(0, 160) || '（无说明）')}</div>
        </div>
      </div>
      <div class="muted" style="font-size:11.5px;margin-top:6px">${files.length} 个文件 · 创建于 ${esc(String(sk.created_at || '').slice(0, 10))}</div>
      ${inUse.length ? `<div style="font-size:12px;margin-top:6px;color:var(--green)">已绑定：${inUse.map(esc).join('、')}</div>` : '<div class="muted" style="font-size:12px;margin-top:6px">未绑定任何 AI</div>'}
      <div class="sl-row" style="margin-top:8px">
        <button class="btn btn-ghost btn-sm" data-act="bind">${ico('sliders', 13)} 绑定给 AI</button>
        <button class="btn btn-ghost btn-sm" data-act="del">${ico('trash', 13)} 删除</button>
      </div>`;
    card.querySelector('[data-act="bind"]').onclick = () => {
      const overlay = el('div', 'sheet-overlay');
      overlay.innerHTML = `<div class="sheet">
        <div class="sheet-head"><b>把「${esc(sk.name)}」绑定给哪个 AI？</b><button class="sheet-close">✕</button></div>
        <div class="muted" style="font-size:12px;margin-bottom:8px">绑定后该 AI 的每次调用都会带上这份方法。</div>
        ${agents.map((a) => `<button class="btn btn-ghost btn-block" data-aid="${a.id}" style="margin:6px 0;text-align:left">${esc(a.name)} <span class="muted" style="font-size:11px">${esc(a.role || '')}</span></button>`).join('')}
      </div>`;
      document.body.appendChild(overlay);
      overlay.querySelector('.sheet-close').onclick = () => overlay.remove();
      overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });
      overlay.querySelectorAll('[data-aid]').forEach((b) => {
        b.onclick = async () => {
          const aid = Number(b.dataset.aid);
          b.disabled = true;
          try {
            await api(`/api/ai/agents/${aid}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ skill: sk.name }) });
            toast(`已绑定给「${agents.find((a) => a.id === aid)?.name || aid}」`);
            overlay.remove();
            renderSkillLibrary(true);
          } catch (e) { toast('绑定失败：' + e.message); b.disabled = false; }
        };
      });
    };
    card.querySelector('[data-act="del"]').onclick = async () => {
      if (!confirm(`删除方法「${sk.name}」？已绑定的 AI 会退回无技能状态。`)) return;
      try {
        await api(`/api/skills/${encodeURIComponent(sk.name)}`, { method: 'DELETE' });
        toast('已删除');
        renderSkillLibrary(true);
      } catch (e) { toast('删除失败：' + e.message); }
    };
    const mkBar = el('div', 'mk-bar');
    card.appendChild(mkBar);
    renderMasteryBar(mkBar, sk.id);
    view.appendChild(card);
  }
}

/**
 * 高压训练：图推/资料/数量 限时作答，练「观察先行 + 到点就跳」
 * 两段式：① 观察期（选项隐藏，只能看题干）② 作答期（倒计时，超时自动跳过）
 */
async function renderPressureDrill(skipNav) {
  if (!skipNav) store.navStack.push({ name: 'pressure' });
  setView('pressure');
  $('#app-title').textContent = '高压训练';
  const view = $('#view');
  const st = { qs: [], idx: 0, log: [], sec: 35, obs: 3, timers: [], showExp: true, mode: '图推' };
  const MODES = [
    { k: '图推', group: '判断推理', sub: '图形推理', sec: 30, desc: '图形推理真题 · 30 秒/题' },
    { k: '资料', group: '资料分析', sub: '全部', sec: 70, desc: '资料分析 · 70 秒/题' },
    { k: '数量', group: '数量关系', sub: '全部', sec: 60, desc: '数量关系 · 60 秒/题' },
    { k: '混合', group: '', sub: '', sec: 45, desc: '交错混合 · 45 秒/题' },
  ];
  const clearTimers = () => { st.timers.forEach((t) => clearInterval(t)); st.timers.forEach((t) => clearTimeout(t)); st.timers = []; };

  view.innerHTML = '';
  const cfg = el('div', 'card');
  cfg.innerHTML = `<h3>${ico('zap', 16)} 高压训练</h3>
    <div class="card-sub">用<b>题库真题</b>限时作答：先观察 3 秒（选项隐藏），再倒计时；到点自动跳过。答完可立即看题库原解析（规律怎么找）。</div>
    <div class="cfg-group" style="margin-top:12px">练什么</div>
    <div class="chip-row" id="pd-mode">${MODES.map((m) => `<span class="chip ${m.k === '图推' ? 'on' : ''}" data-k="${m.k}">${m.k}</span>`).join('')}</div>
    <div class="muted" id="pd-hint" style="font-size:12px;margin-top:6px">${MODES[0].desc}</div>
    <div class="cfg-group" style="margin-top:10px">题量</div>
    <div class="chip-row" id="pd-count">${[6, 10, 15].map((n) => `<span class="chip ${n === 10 ? 'on' : ''}" data-n="${n}">${n} 题</span>`).join('')}</div>
    <div class="cfg-group" style="margin-top:10px">观察期</div>
    <div class="chip-row" id="pd-obs">${[[0, '不看'], [3, '3 秒'], [5, '5 秒']].map(([n, t]) => `<span class="chip ${n === 3 ? 'on' : ''}" data-n="${n}">${t}</span>`).join('')}</div>
    <div class="cfg-group" style="margin-top:10px">答后立即看解析</div>
    <div class="chip-row" id="pd-exp">${[['1', '看解析'], ['0', '不看，直接下一题']].map(([n, t]) => `<span class="chip ${n === '1' ? 'on' : ''}" data-n="${n}">${t}</span>`).join('')}</div>
    <div class="sl-row" style="margin-top:14px"><button class="btn btn-primary" id="pd-start">${ico('play', 15)} 开始</button><span class="muted" id="pd-status"></span></div>`;
  view.appendChild(cfg);
  const stage = el('div', '');
  view.appendChild(stage);
  const pick = (sel) => cfg.querySelector(`${sel} .chip.on`)?.dataset;
  cfg.querySelectorAll('#pd-mode .chip').forEach((c) => {
    c.onclick = () => {
      cfg.querySelectorAll('#pd-mode .chip').forEach((x) => x.classList.toggle('on', x === c));
      const m = MODES.find((x) => x.k === c.dataset.k);
      const h = cfg.querySelector('#pd-hint');
      if (h && m) h.textContent = m.desc;
    };
  });
  ['#pd-count', '#pd-obs', '#pd-exp'].forEach((sel) => cfg.querySelectorAll(`${sel} .chip`).forEach((c) => {
    c.onclick = () => cfg.querySelectorAll(`${sel} .chip`).forEach((x) => x.classList.toggle('on', x === c));
  }));

  const finish = () => {
    clearTimers();
    const answered = st.log.filter((x) => x && x.answered);
    const right = answered.filter((x) => x.ok).length;
    const timeouts = st.log.filter((x) => x && !x.answered).length;
    const total = st.log.length;
    const avg = total ? Math.round(st.log.reduce((s, x) => s + (x ? x.used : 0), 0) / total) : 0;
    const rate = answered.length ? Math.round((right / answered.length) * 100) : 0;
    const bars = st.log.map((x, i) => {
      if (!x) return '';
      const h = Math.max(6, Math.round((x.used / st.sec) * 60));
      const color = x.answered ? (x.ok ? 'var(--green)' : 'var(--red)') : 'var(--muted)';
      return `<div style="display:flex;flex-direction:column;align-items:center;gap:3px;flex:1">
        <div style="width:100%;height:${h}px;background:${color};border-radius:3px;opacity:.85"></div>
        <span style="font-size:9px;color:var(--muted)">${i + 1}</span></div>`;
    }).join('');
    let advice = '';
    if (timeouts >= total * 0.4) advice = '超时率偏高：说明你在"逐个试规则"。图推的正确顺序是：先看组成（相同/不同）→ 再定方向（位置/样式/数量/属性）→ 最后验证选项。';
    else if (timeouts > 0 && rate >= 70) advice = '会做但来不及：缺的是决断力。30 秒没思路就跳，把时间留给有把握的题。';
    else if (rate < 50) advice = '正确率偏低：先慢下来做 10 题不计时的，把解析里的规律类型记住（数量/位置/样式/属性/立体），再加限时。';
    else advice = '节奏不错：可以把题量加到 15 题，或换「混合」模式练题型切换。';
    const wrongList = st.log.map((x, i) => ({ x, q: st.qs[i] })).filter((o) => o.x && !o.x.ok && o.q);
    stage.innerHTML = '';
    const card = el('div', 'card');
    card.innerHTML = `<h3>${ico('chart', 16)} 高压报告</h3>
      <div style="display:flex;gap:8px;margin:10px 0;flex-wrap:wrap">
        <div style="flex:1;min-width:80px;background:var(--bg-soft);border-radius:8px;padding:8px 10px"><div style="font-size:20px;font-weight:800">${rate}%</div><div class="muted" style="font-size:11px">正确率</div></div>
        <div style="flex:1;min-width:80px;background:var(--bg-soft);border-radius:8px;padding:8px 10px"><div style="font-size:20px;font-weight:800;color:${timeouts ? 'var(--red)' : 'var(--green)'}">${timeouts}</div><div class="muted" style="font-size:11px">超时跳过</div></div>
        <div style="flex:1;min-width:80px;background:var(--bg-soft);border-radius:8px;padding:8px 10px"><div style="font-size:20px;font-weight:800">${avg}s</div><div class="muted" style="font-size:11px">平均用时</div></div>
      </div>
      <div class="muted" style="font-size:12px">每题用时（限时 ${st.sec}s）</div>
      <div style="display:flex;align-items:flex-end;gap:3px;height:70px;margin:6px 0 12px">${bars}</div>
      <div class="card-sub">${esc(advice)}</div>
      ${wrongList.length ? `<div style="margin-top:10px"><b style="font-size:13px">错题解析（${wrongList.length} 道）</b>
        ${wrongList.map(({ x, q }, i) => `<div style="border-top:1px solid var(--border);padding:8px 0;font-size:12.5px;line-height:1.8">
          <div><b>第 ${q._i + 1} 题</b> · 你选 ${x.picked != null ? 'ABCD'[x.picked] : '（超时）'} · 正确答案 ${'ABCD'[q.answerIndex] || '?'}</div>
          <div class="muted">${esc(String(q.analysis || '（本题无解析）').slice(0, 260))}</div>
        </div>`).join('')}</div>` : ''}
      <div class="sl-row" style="margin-top:10px"><button class="btn btn-primary" id="pd-again">再来一轮</button></div>`;
    stage.appendChild(card);
    const again = card.querySelector('#pd-again');
    if (again) again.onclick = () => renderPressureDrill(true);
  };

  const nextQ = () => { st.idx += 1; if (st.idx >= st.qs.length) { finish(); return; } renderOne(); };

  const renderOne = () => {
    const q = st.qs[st.idx];
    if (!q) { finish(); return; }
    q._i = st.idx;
    st.log[st.idx] = st.log[st.idx] || { answered: false, ok: false, used: st.sec, picked: null };
    let left = st.sec;
    const opts = (q.options || []).map((o, i) => `<button class="btn btn-ghost btn-block pd-opt" data-i="${i}" style="margin:6px 0;text-align:left">${LETTERS[i]}. ${esc(String(o).replace(/^[A-H][.、．]\s*/, ''))}</button>`).join('');
    stage.innerHTML = '';
    const card = el('div', 'card');
    card.innerHTML = `<div style="display:flex;justify-content:space-between;font-size:12px" class="muted"><span>第 ${st.idx + 1}/${st.qs.length} 题 · ${esc(q.chapter || '')}</span><b id="pd-left" style="color:var(--primary)">${left}s</b></div>
      <div class="book-bar" style="margin:6px 0"><i id="pd-bar" style="width:100%;background:var(--primary)"></i></div>
      <div class="q-content" style="margin:10px 0">${sanitizeHtml(q.contentHtml) || esc(q.content || '')}</div>
      ${q.material ? `<details style="margin:6px 0"><summary style="font-size:12px;color:var(--muted);cursor:pointer">材料</summary><div class="mat-body" style="font-size:12px;max-height:180px;overflow:auto">${fixImgLoading(sanitizeHtml(q.material))}</div></details>` : ''}
      <div id="pd-opts" style="visibility:hidden">${opts}</div>
      <div id="pd-obs-tip" class="muted" style="font-size:12px;text-align:center;margin-top:8px">观察期：先别急着选，看清图形/材料…</div>
      <div id="pd-fb" style="margin-top:10px"></div>`;
    stage.appendChild(card);
    card.querySelectorAll('.q-content img, .mat-body img').forEach((img) => {
      img.style.cursor = 'zoom-in';
      img.onclick = (e) => { e.stopPropagation(); openImageViewer(img.getAttribute('src') || img.src, img.alt || '题目图片'); };
    });
    card.querySelectorAll('.pd-opt').forEach((b) => {
      b.onclick = () => take(Number(b.dataset.i));
    });
    const startTimer = () => {
      const tip = card.querySelector('#pd-obs-tip');
      if (tip) tip.textContent = '';
      card.querySelector('#pd-opts').style.visibility = 'visible';
      const t = setInterval(() => {
        left -= 1;
        const el1 = document.getElementById('pd-left');
        const bar = document.getElementById('pd-bar');
        if (el1) el1.textContent = left + 's';
        if (bar) bar.style.width = Math.max(0, (left / st.sec) * 100) + '%';
        if (left <= 0) { clearInterval(t); take(null); }
      }, 1000);
      st.timers.push(t);
    };
    if (st.obs > 0) {
      let obsLeft = st.obs;
      const tip = card.querySelector('#pd-obs-tip');
      tip.textContent = `观察期 ${obsLeft}s：先看清楚再作答（选项已隐藏）`;
      const t2 = setInterval(() => {
        obsLeft -= 1;
        if (obsLeft > 0) tip.textContent = `观察期 ${obsLeft}s：先看清楚再作答（选项已隐藏）`;
        else { clearInterval(t2); startTimer(); }
      }, 1000);
      st.timers.push(t2);
    } else startTimer();
  };

  const take = (picked) => {
    clearTimers();
    const q = st.qs[st.idx];
    const ans = q.answerIndex;
    const ok = picked != null && ans != null && Number(picked) === Number(ans);
    const left = Number((document.getElementById('pd-left')?.textContent || '').replace('s', '')) || 0;
    const used = Math.max(1, st.sec - left);
    st.log[st.idx] = { answered: picked != null, ok, used, picked };
    if (picked != null) {
      api('/api/records', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ questionId: q.questionId ?? q.id, subject: '公务员·行测', chapter: q.chapter || '未分类', type: 1, selected: [picked], correct: ok, costMs: used * 1000 }),
      }).catch(() => {});
    }
    const card = stage.querySelector('.card');
    if (!card) { nextQ(); return; }
    // 标记选项
    card.querySelectorAll('.pd-opt').forEach((b) => {
      b.disabled = true;
      const i = Number(b.dataset.i);
      if (i === Number(ans)) b.style.borderColor = 'var(--green)';
      else if (i === picked) b.style.borderColor = 'var(--red)';
    });
    const fb = card.querySelector('#pd-fb');
    if (st.showExp) {
      fb.innerHTML = `<div class="card" style="padding:8px 10px">
        <b style="color:${ok ? 'var(--green)' : 'var(--red)'}">${picked == null ? '⏱ 超时' : ok ? '✓ 正确' : '✗ 不对'}</b>
        <span class="muted" style="font-size:12px"> · 正确答案 ${'ABCD'[ans] || '?'}</span>
        <div class="muted" style="font-size:12.5px;line-height:1.75;margin-top:6px">${esc(String(q.analysis || '（本题无解析）').slice(0, 300))}</div>
      </div>
      <div class="sl-row" style="margin-top:8px"><button class="btn btn-primary" id="pd-next">下一题</button></div>`;
      card.querySelector('#pd-next').onclick = () => nextQ();
    } else {
      nextQ();
    }
  };

  cfg.querySelector('#pd-start').onclick = async () => {
    const mode = MODES.find((m) => m.k === (pick('#pd-mode')?.k || '图推')) || MODES[0];
    const n = Number(pick('#pd-count')?.n || 10);
    st.sec = mode.sec;
    st.obs = Number(pick('#pd-obs')?.n ?? 3);
    st.showExp = (pick('#pd-exp')?.n ?? '1') === '1';
    st.mode = mode.k;
    const sta = cfg.querySelector('#pd-status');
    if (sta) sta.textContent = '组题中…';
    try {
      const url = mode.k === '混合'
        ? `/api/practice?subject=${encodeURIComponent('公务员·行测')}&interleave=1&n=${n}`
        : `/api/practice?subject=${encodeURIComponent('公务员·行测')}&group=${encodeURIComponent(mode.group)}&sub=${encodeURIComponent(mode.sub)}&n=${n}`;
      const qs = await api(url);
      if (!qs || !qs.length) { if (sta) sta.textContent = '没取到题目'; return; }
      st.qs = qs.slice(0, n); st.idx = 0; st.log = [];
      if (sta) sta.textContent = '';
      cfg.style.display = 'none';
      renderOne();
    } catch (e) {
      if (sta) sta.textContent = '取题失败：' + e.message;
    }
  };
}


/** 四问识别：只判断"这题求什么量"，不计算（资料分析审题定式训练） */
async function renderAskDrill(skipNav) {
  const DC = await getDataClassifier();
  const ASKS = DC.ASKS;
  const classifyDataQuestion = DC.classifyDataQuestion;
  if (!skipNav) store.navStack.push({ name: 'ask-drill' });
  setView('ask-drill');
  $('#app-title').textContent = '四问识别';
  const view = $('#view');
  const st = { qs: [], idx: 0, right: 0, answered: 0, t0: 0, log: [] };
  view.innerHTML = '';
  const cfg = el('div', 'card');
  cfg.innerHTML = `<h3>${ico('target', 16)} 四问识别</h3>
    <div class="card-sub">资料分析丢分，一半是"看错问法"。这里<b>不算数</b>，只判断这题求的是哪个量：现期 / 基期 / 增长量 / 增长率 / 比重 / 平均数 / 倍数 / 比较。</div>
    <div class="cfg-group" style="margin-top:12px">题量</div>
    <div class="chip-row" id="ad-count">${[10, 15, 20].map((n) => `<span class="chip ${n === 15 ? 'on' : ''}" data-n="${n}">${n} 题</span>`).join('')}</div>
    <div class="cfg-group" style="margin-top:10px">练哪个考点</div>
    <div class="chip-row" id="ad-topic">${[['all', '全部'], ['abrx', 'ABRX'], ['bizhong', '比重'], ['yanshui', '盐水'], ['bijiao', '比较'], ['beishu', '平均倍数']].map(([k, t], i) => `<span class="chip ${i === 0 ? 'on' : ''}" data-k="${k}">${t}</span>`).join('')}</div>
    <div class="sl-row" style="margin-top:14px"><button class="btn btn-primary" id="ad-start">${ico('play', 15)} 开始</button><span class="muted" id="ad-status"></span></div>`;
  view.appendChild(cfg);
  const stage = el('div', '');
  view.appendChild(stage);
  cfg.querySelectorAll('#ad-count .chip').forEach((c) => {
    c.onclick = () => cfg.querySelectorAll('#ad-count .chip').forEach((x) => x.classList.toggle('on', x === c));
  });
  cfg.querySelectorAll('#ad-topic .chip').forEach((c) => {
    c.onclick = () => cfg.querySelectorAll('#ad-topic .chip').forEach((x) => x.classList.toggle('on', x === c));
  });

  const finish = () => {
    const rate = st.answered ? Math.round((st.right / st.answered) * 100) : 0;
    const avg = st.log.length ? (st.log.reduce((s, x) => s + x.sec, 0) / st.log.length).toFixed(1) : '0';
    const wrong = st.log.filter((x) => !x.ok);
    stage.innerHTML = '';
    const card = el('div', 'card');
    card.innerHTML = `<h3>${ico('chart', 16)} 识别报告</h3>
      <div style="display:flex;gap:8px;margin:10px 0;flex-wrap:wrap">
        <div style="flex:1;min-width:80px;background:var(--bg-soft);border-radius:8px;padding:8px 10px"><div style="font-size:20px;font-weight:800">${rate}%</div><div class="muted" style="font-size:11px">识别正确率</div></div>
        <div style="flex:1;min-width:80px;background:var(--bg-soft);border-radius:8px;padding:8px 10px"><div style="font-size:20px;font-weight:800">${avg}s</div><div class="muted" style="font-size:11px">平均秒数</div></div>
        <div style="flex:1;min-width:80px;background:var(--bg-soft);border-radius:8px;padding:8px 10px"><div style="font-size:20px;font-weight:800">${st.answered - st.right}</div><div class="muted" style="font-size:11px">看错问法</div></div>
      </div>
      ${wrong.length ? `<div style="margin-top:6px"><b style="font-size:13px">看错的问法</b>${wrong.map((x) => `<div style="border-top:1px solid var(--border);padding:7px 0;font-size:12.5px;line-height:1.75"><div>你选 <b>${esc(x.pickedName)}</b> · 实际求 <b style="color:var(--green)">${esc(x.rightName)}</b></div><div class="muted">问法关键词：「${esc(x.keyword || '—')}」${esc(x.why || '')}</div></div>`).join('')}</div>` : '<div class="card-sub">全部识别正确——审题定式已经稳了。</div>'}
      <div class="sl-row" style="margin-top:10px"><button class="btn btn-primary" id="ad-again">再来一轮</button></div>`;
    stage.appendChild(card);
    card.querySelector('#ad-again').onclick = () => renderAskDrill(true);
  };

  const renderOne = () => {
    const item = st.qs[st.idx];
    if (!item) { finish(); return; }
    st.t0 = Date.now();
    stage.innerHTML = '';
    const card = el('div', 'card');
    const chips = Object.values(ASKS).map((a) => `<span class="chip ad-ask" data-k="${a.key}" style="margin:4px 4px 0 0">${a.name}</span>`).join('');
    card.innerHTML = `<div class="muted" style="font-size:12px">第 ${st.idx + 1}/${st.qs.length} 题 · 只判断求什么，不用算</div>
      <div class="q-content" style="margin:8px 0;font-size:13.5px;line-height:1.8">${esc(String(item.q.content || ''))}</div>
      <div class="cfg-group" style="margin-top:10px">这题求什么？</div>
      <div id="ad-opts">${chips}</div>
      <div id="ad-fb" style="margin-top:10px"></div>`;
    stage.appendChild(card);
    card.querySelectorAll('.ad-ask').forEach((b) => {
      b.onclick = () => {
        const sec = Math.max(1, Math.round((Date.now() - st.t0) / 1000));
        const picked = b.dataset.k;
        const ok = picked === item.c.ask;
        st.answered += 1;
        if (ok) st.right += 1;
        st.log.push({ ok, sec, pickedName: ASKS[picked].name, rightName: item.c.askName, keyword: item.c.keyword, why: item.c.why });
        card.querySelectorAll('.ad-ask').forEach((x) => { x.disabled = true; });
        b.style.borderColor = ok ? 'var(--green)' : 'var(--red)';
        const rightChip = card.querySelector(`.ad-ask[data-k="${item.c.ask}"]`);
        if (rightChip) rightChip.style.borderColor = 'var(--green)';
        card.querySelector('#ad-fb').innerHTML = `<div class="card" style="padding:8px 10px"><b style="color:${ok ? 'var(--green)' : 'var(--red)'}">${ok ? '✓ 识别正确' : '✗ 看错问法'}</b><span class="muted" style="font-size:12px"> · 这题求 ${esc(item.c.askName)}（${sec}s）</span><div class="muted" style="font-size:12.5px;margin-top:5px">依据：「${esc(item.c.keyword || '未命中关键词')}」${esc(item.c.why || '')}</div></div><div class="sl-row" style="margin-top:8px"><button class="btn btn-primary" id="ad-next">下一题</button></div>`;
        card.querySelector('#ad-next').onclick = () => { st.idx += 1; renderOne(); };
      };
    });
  };

  cfg.querySelector('#ad-start').onclick = async () => {
    const n = Number(cfg.querySelector('#ad-count .chip.on')?.dataset.n || 15);
    const wantTopic = cfg.querySelector('#ad-topic .chip.on')?.dataset.k || 'all';
    const sta = cfg.querySelector('#ad-status');
    if (sta) sta.textContent = '取题中…';
    try {
      const qs = await api(`/api/practice?subject=${encodeURIComponent('公务员·行测')}&group=${encodeURIComponent('资料分析')}&sub=${encodeURIComponent('全部')}&n=${Math.min(n * 6, 120)}`);
      const items = [];
      for (const q of qs || []) {
        const c = classifyDataQuestion({ content: q.content, options: q.options });
        if (!c.keyword) continue;
        if (c.confidence < 0.7) continue;
        if (c.ask === 'S') continue;
        if (wantTopic !== 'all' && c.topic !== wantTopic) continue;
        items.push({ q, c });
        if (items.length >= n) break;
      }
      if (!items.length) { if (sta) sta.textContent = '没取到合适的题（可再试一次）'; return; }
      st.qs = items; st.idx = 0; st.right = 0; st.answered = 0; st.log = [];
      if (sta) sta.textContent = '';
      cfg.style.display = 'none';
      renderOne();
    } catch (e) {
      if (sta) sta.textContent = '取题失败：' + e.message;
    }
  };
}

/** 按考点练资料分析：用问法分类器筛题后进入正式练习（0 token） */
async function renderTopicDrill(skipNav) {
  if (!skipNav) store.navStack.push({ name: 'topic-drill' });
  setView('topic-drill');
  $('#app-title').textContent = '按考点练';
  const DC = await getDataClassifier();
  const view = $('#view');
  view.innerHTML = '';
  const st = { topic: 'abrx', n: 10 };
  const TOPICS = [
    ['abrx', 'ABRX 类', '基期/现期/增长量/增长率'],
    ['bizhong', '比重类', '现期比重 / 基期比重'],
    ['yanshui', '盐水类', '混合增长率、十字交叉'],
    ['bijiao', '比较类', '比值大小比较'],
    ['beishu', '平均倍数', '平均数 / 倍数'],
  ];
  const card = el('div', 'card');
  card.innerHTML = `<h3>${ico('target', 16)} 按考点练资料分析</h3>
    <div class="card-sub">按花生笔记的七章体系筛题：选一个考点，系统从题库里挑出<b>问法属于该考点</b>的真题直接开练。</div>
    <div class="cfg-group" style="margin-top:12px">考点</div>
    <div class="chip-row" id="td-topic">${TOPICS.map(([k, name], i) => `<span class="chip ${i === 0 ? 'on' : ''}" data-k="${k}">${name}</span>`).join('')}</div>
    <div class="muted" id="td-desc" style="font-size:12px;margin-top:6px">${TOPICS[0][2]}</div>
    <div class="cfg-group" style="margin-top:10px">题量</div>
    <div class="chip-row" id="td-count">${[5, 10, 15].map((n) => `<span class="chip ${n === 10 ? 'on' : ''}" data-n="${n}">${n} 题</span>`).join('')}</div>
    <div class="sl-row" style="margin-top:14px"><button class="btn btn-primary" id="td-start">${ico('play', 15)} 开始</button><span class="muted" id="td-status"></span></div>`;
  view.appendChild(card);
  card.querySelectorAll('#td-topic .chip').forEach((c) => {
    c.onclick = () => {
      card.querySelectorAll('#td-topic .chip').forEach((x) => x.classList.toggle('on', x === c));
      st.topic = c.dataset.k;
      const t = TOPICS.find((x) => x[0] === st.topic);
      const d = card.querySelector('#td-desc');
      if (d && t) d.textContent = t[2];
    };
  });
  card.querySelectorAll('#td-count .chip').forEach((c) => {
    c.onclick = () => {
      card.querySelectorAll('#td-count .chip').forEach((x) => x.classList.toggle('on', x === c));
      st.n = Number(c.dataset.n);
    };
  });
  card.querySelector('#td-start').onclick = async () => {
    const sta = card.querySelector('#td-status');
    const TAG = { abrx: '资料·ABRX', bizhong: '资料·比重', yanshui: '资料·盐水', bijiao: '资料·比较', beishu: '资料·平均倍数' };
    const tag = TAG[st.topic];
    if (!tag) { if (sta) sta.textContent = '未知考点'; return; }
    try {
      const tags = await api('/api/tags?subject=' + encodeURIComponent('公务员·行测'));
      const hit = (tags || []).find((t) => t.tag === tag);
      if (!(tags || []).length) { if (sta) sta.textContent = '当前题库版本不含考点标签，请安装最新 APK（v2.18 及以上）'; return; }
      if (!hit || hit.n < 3) { if (sta) sta.textContent = '该考点题目不足（' + (hit ? hit.n : 0) + ' 道）'; return; }
      if (sta) sta.textContent = '';
      store.customConfig.count = st.n;
      renderPractice('公务员·行测', null, null, '0', false, '资料分析', '全部', tag);
    } catch (e) {
      if (sta) sta.textContent = '筛题失败：' + e.message;
    }
  };
}

/** 公基专项：按细粒度考点刷题（法律/政治/经济/公文/科技/人文/地理/时政…） */
async function renderGongjiStudio(skipNav) {
  if (!skipNav) store.navStack.push({ name: 'gongji' });
  setView('gongji');
  $('#app-title').textContent = '公基专项';
  const view = $('#view');
  view.innerHTML = '<div class="spinner"></div>';
  const SUBJ = '事业编·公基';
  try {
    let tags = [];
    try { tags = await api(`/api/tags?subject=${encodeURIComponent(SUBJ)}`); } catch { tags = []; }
    const total = Array.isArray(tags) ? tags.reduce((s, t) => s + t.n, 0) : 0;
    view.innerHTML = '';
    const head = el('div', 'card');
    head.innerHTML = `<h3>${ico('book', 16)} 公基专项</h3>
      <div class="card-sub">按细粒度考点刷题，每个标签都是"题干里真的出现"的考点词，不是粗分类。</div>
      <div class="muted" style="font-size:12px;margin-top:6px">共 ${total} 个标签 · 题库 ${Math.round(total)} 条标注</div>`;
    view.appendChild(head);
    const card = el('div', 'card');
    card.innerHTML = `<div class="quick-head"><h3>按考点刷</h3><span class="muted">点一下直接开练</span></div>
      ${(tags || []).filter((t) => t.tag !== '其他' && t.n >= 10).sort((a, b) => b.n - a.n).map((t) => `
        <div class="home-act gj-tag" data-tag="${esc(t.tag)}"><span class="qi-ico qg-blue">${fico('target', 20)}</span>
          <div class="home-act-txt"><div class="home-act-title">${esc(t.tag)}</div><div class="home-act-sub">${t.n} 题</div></div>
          <span class="li-arrow">›</span></div>`).join('')}`;
    view.appendChild(card);
    card.querySelectorAll('.gj-tag').forEach((row) => {
      row.onclick = () => renderPractice(SUBJ, null, null, '0', false, null, null, row.dataset.tag);
    });
    // 快捷入口
    const quick = el('div', 'card');
    quick.innerHTML = `<div class="home-act" id="gj-all"><span class="qi-ico qg-violet">${fico('database', 20)}</span>
        <div class="home-act-txt"><div class="home-act-title">随机刷公基</div><div class="home-act-sub">从全部公基题里抽</div></div><span class="li-arrow">›</span></div>
      <div class="home-act" id="gj-wrong"><span class="qi-ico qg-red">${fico('book', 20)}</span>
        <div class="home-act-txt"><div class="home-act-title">公基错题</div><div class="home-act-sub">只复盘做错的</div></div><span class="li-arrow">›</span></div>`;
    view.appendChild(quick);
    const allBtn = document.getElementById('gj-all');
    if (allBtn) allBtn.onclick = () => renderPractice(SUBJ, null, null, '0');
    const wrongBtn = document.getElementById('gj-wrong');
    if (wrongBtn) wrongBtn.onclick = () => renderWrong();
  } catch (e) {
    view.innerHTML = `<div class="empty">加载失败：${esc(e.message)}</div>`;
  }
}

/** 学情趋势：近 7 天 vs 前 7 天（纯本地统计，0 token） */
async function renderStudyTrend(skipNav) {
  if (!skipNav) store.navStack.push({ name: 'trend' });
  setView('trend');
  $('#app-title').textContent = '学情趋势';
  const view = $('#view');
  view.innerHTML = '<div class="spinner"></div>';
  const dayKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  try {
    let rows = [];
    try { rows = await api('/api/records/recent?limit=2000'); } catch { rows = []; }
    if (!Array.isArray(rows)) rows = rows.list || [];
    // 按天聚合（最近 14 天）
    const today = new Date();
    const days = [];
    for (let i = 13; i >= 0; i--) {
      const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i);
      days.push({ key: dayKey(d), total: 0, correct: 0, ms: 0 });
    }
    const map = new Map(days.map((d) => [d.key, d]));
    for (const r of rows) {
      const k = String(r.created_at || r.time || '').slice(0, 10);
      const b = map.get(k);
      if (!b) continue;
      b.total += 1;
      const ok = r.is_correct === 1 || r.is_correct === true || r.correct === true;
      if (ok) b.correct += 1;
      b.ms += Number(r.cost_ms || r.costMs || 0);
    }
    const sum = (arr) => arr.reduce((a, b) => ({ total: a.total + b.total, correct: a.correct + b.correct, ms: a.ms + b.ms }), { total: 0, correct: 0, ms: 0 });
    const cur = sum(days.slice(7));
    const prev = sum(days.slice(0, 7));
    const rate = (x) => (x.total ? Math.round((x.correct / x.total) * 100) : 0);
    const avgSec = (x) => (x.total ? Math.round(x.ms / x.total / 1000) : 0);
    const activeDays = (arr) => arr.filter((d) => d.total > 0).length;
    const delta = (a, b, unit = '') => {
      if (!b) return a ? `新增 ${a}${unit}` : '—';
      const d = a - b;
      if (!d) return '持平';
      const pct = Math.round((d / b) * 100);
      return `${d > 0 ? '↑' : '↓'} ${Math.abs(d)}${unit}（${d > 0 ? '+' : ''}${pct}%）`;
    };
    const curRate = rate(cur); const prevRate = rate(prev);
    const bar = days.map((d) => {
      const h = Math.max(4, Math.round((d.total / Math.max(1, Math.max(...days.map((x) => x.total)))) * 80));
      const color = d.total ? (d.correct / d.total >= 0.6 ? 'var(--green)' : 'var(--amber)') : 'var(--border)';
      return `<div style="display:flex;flex-direction:column;align-items:center;gap:3px;flex:1">
        <div style="font-size:9px;color:var(--muted)">${d.total || ''}</div>
        <div style="width:100%;height:${h}px;background:${color};border-radius:3px;opacity:.85"></div>
        <span style="font-size:8px;color:var(--muted)">${d.key.slice(5)}</span></div>`;
    }).join('');
    let advice = '';
    if (!cur.total) advice = '最近 7 天没有做题记录。先做一组 10 题找找手感。';
    else if (curRate > prevRate + 5) advice = `正确率在涨（+${curRate - prevRate}%），保持这个节奏，可以加一点题量。`;
    else if (curRate < prevRate - 5) advice = `正确率掉了 ${prevRate - curRate}%：先别加题量，回去把错题本里最近 3 天错的题重做一遍。`;
    else if (cur.total < prev.total * 0.6) advice = '题量明显减少，正确率没掉——可能在做更难的题，也可能是断更了，注意保持。';
    else advice = '题量和正确率都稳，接下来练"限时的准确率"（高压训练）。';
    view.innerHTML = '';
    const card = el('div', 'card');
    card.innerHTML = `<h3>${ico('chart', 16)} 近 7 天 vs 前 7 天</h3>
      <div style="display:flex;gap:8px;margin:10px 0;flex-wrap:wrap">
        <div style="flex:1;min-width:90px;background:var(--bg-soft);border-radius:8px;padding:8px 10px">
          <div style="font-size:20px;font-weight:800">${cur.total}</div><div class="muted" style="font-size:11px">近 7 天题量</div>
          <div class="muted" style="font-size:10px;margin-top:2px">${delta(cur.total, prev.total)}</div></div>
        <div style="flex:1;min-width:90px;background:var(--bg-soft);border-radius:8px;padding:8px 10px">
          <div style="font-size:20px;font-weight:800">${curRate}%</div><div class="muted" style="font-size:11px">正确率</div>
          <div class="muted" style="font-size:10px;margin-top:2px">${prev.total ? delta(curRate, prevRate, '%') : '—'}</div></div>
        <div style="flex:1;min-width:90px;background:var(--bg-soft);border-radius:8px;padding:8px 10px">
          <div style="font-size:20px;font-weight:800">${avgSec(cur)}s</div><div class="muted" style="font-size:11px">平均每题</div>
          <div class="muted" style="font-size:10px;margin-top:2px">${prev.total ? delta(avgSec(cur), avgSec(prev), 's') : '—'}</div></div>
      </div>
      <div class="muted" style="font-size:12px">最近 14 天（柱高=题量，绿色=正确率≥60%）</div>
      <div style="display:flex;align-items:flex-end;gap:3px;height:100px;margin:6px 0 10px">${bar}</div>
      <div style="display:flex;gap:8px;margin-bottom:8px">
        <div style="flex:1" class="muted">学习天数：<b>${activeDays(days.slice(7))}</b> / 7 天（前 7 天 ${activeDays(days.slice(0, 7))} 天）</div>
      </div>
      <div class="card-sub">${esc(advice)}</div>`;
    view.appendChild(card);
    // 学习日历热力图（近 12 周，按做题记录）
    try {
      const dayMap = new Map();
      for (const r of rows) {
        const k = String(r.created_at || '').slice(0, 10);
        if (k) dayMap.set(k, (dayMap.get(k) || 0) + 1);
      }
      const fmtD = (d) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
      const WEEKS = 12;
      const endD = new Date(); endD.setHours(0, 0, 0, 0);
      const startD = new Date(endD); startD.setDate(startD.getDate() - (WEEKS * 7 - 1));
      let cells = '', activeN = 0, maxN = 0;
      for (let i = 0; i < WEEKS * 7; i++) {
        const d = new Date(startD); d.setDate(startD.getDate() + i);
        const k = fmtD(d); const n = dayMap.get(k) || 0;
        if (n > 0) activeN++;
        if (n > maxN) maxN = n;
        const lv = n <= 0 ? 0 : n <= 2 ? 1 : n <= 5 ? 2 : n <= 9 ? 3 : 4;
        cells += '<div class="cal-cell l' + lv + '" title="' + k + '：' + n + ' 题"></div>';
      }
      const cal = el('div', 'card');
      cal.innerHTML = `<h3>${ico('chart', 15)} 学习日历（近 12 周）</h3>
        <div class="cal-grid">${cells}</div>
        <div class="cal-legend">少 <span class="cal-cell l0"></span><span class="cal-cell l1"></span><span class="cal-cell l2"></span><span class="cal-cell l3"></span><span class="cal-cell l4"></span> 多</div>
        <div class="card-sub">近 12 周学习 <b>${activeN}</b> 天 · 最忙一天 <b>${maxN}</b> 题 · 共 <b>${rows.length}</b> 条记录</div>`;
      view.appendChild(cal);
    } catch { /* 日历失败不影响趋势 */ }
  } catch (e) {
    view.innerHTML = `<div class="empty">加载失败：${esc(e.message)}</div>`;
  }
}

/** AI 用量：调用次数 / token / 预估费用（成本统计） */
async function renderAiUsage(skipNav) {
  if (!skipNav) store.navStack.push({ name: 'ai-usage' });
  setView('ai-usage');
  $('#app-title').textContent = 'AI 用量';
  const view = $('#view');
  view.innerHTML = '<div class="spinner"></div>';
  try {
    const u = await api('/api/ai/usage?days=30');
    view.innerHTML = '';
    const card = el('div', 'card');
    const days = (u.daily || []);
    const __td = days.find((d) => String(d.day || '').slice(0, 10) === todayStr()) || null;
    const maxT = Math.max(1, ...days.map((d) => d.tokens));
    const bars = days.slice(-14).map((d) => {
      const h = Math.max(4, Math.round((d.tokens / maxT) * 70));
      return '<div style="display:flex;flex-direction:column;align-items:center;gap:3px;flex:1">'
        + '<div style="font-size:8px;color:var(--muted)">' + (d.tokens > 999 ? Math.round(d.tokens / 1000) + 'k' : d.tokens) + '</div>'
        + '<div style="width:100%;height:' + h + 'px;background:var(--primary);border-radius:3px;opacity:.8"></div>'
        + '<span style="font-size:8px;color:var(--muted)">' + String(d.day || '').slice(5) + '</span></div>';
    }).join('');
    const FEAT_NAMES = { 'reason-drill': '错因专练', 'ai-practice': '考点新题', verify: '审题复核', 'ai-daily': '时政常识', 'shenlun-ai-paper': '申论命题', explain: 'AI 解析', report: '考后建议', variant: '变式训练', 'formula-gen': '公式题', 'formula-drill': '只列式', socratic: '苏格拉底', 'reverse-check': '反向检查', 'figure-gen': '图推工厂', 'ai-cards': '一页纸', 'keyword-check': '关键词', grade: '申论批改', 'shenlun-answer': '申论作答', ocr: '识图', structure: '题目结构化', 'skill-summarize': '技能总结', 'example-cards': '例题卡', 'quantity-gen': '数量命题', 'verbal-gen': '言语命题', test: '测试' };
    const featRows = (u.byFeature || []).filter((r) => r.name && r.name !== '未标注').slice(0, 8).map((r) => '<div class="us-row"><span>' + esc(FEAT_NAMES[r.name] || r.name) + '</span><span>' + r.calls + ' 次 · ' + (r.tokens || 0) + ' token</span><span>¥' + (r.cost || 0).toFixed(3) + '</span></div>').join('');
    const roleRows = (u.byRole || []).slice(0, 6).map((r) => '<div class="us-row"><span>' + esc(r.name) + '</span><span>' + r.calls + ' 次 · ' + (r.tokens || 0) + ' token</span><span>¥' + (r.cost || 0).toFixed(3) + '</span></div>').join('') || '<div class="muted" style="font-size:12px">暂无调用记录</div>';
    const modelRows = (u.byModel || []).slice(0, 4).map((r) => '<div class="us-row"><span>' + esc(r.name) + '</span><span>' + r.calls + ' 次</span><span>¥' + (r.cost || 0).toFixed(3) + '</span></div>').join('');
    card.innerHTML = '<h3>' + ico('chart', 16) + ' 近 30 天 AI 用量</h3>'
      + '<div class="muted" style="font-size:12px;margin-top:2px">' + (__td ? ('今日 ' + (__td.calls || 0) + ' 次 · ' + (__td.tokens || 0) + ' token · ¥' + Number(__td.cost || 0).toFixed(3)) : '今日还没有 AI 调用') + ' · 30 天合计 ¥' + Number(u.cost || 0).toFixed(3) + '</div>'
      + '<div style="display:flex;gap:8px;margin:10px 0;flex-wrap:wrap">'
      + '<div style="flex:1;min-width:80px;background:var(--bg-soft);border-radius:8px;padding:8px 10px"><div style="font-size:20px;font-weight:800">' + (u.calls || 0) + '</div><div class="muted" style="font-size:11px">调用次数</div></div>'
      + '<div style="flex:1;min-width:80px;background:var(--bg-soft);border-radius:8px;padding:8px 10px"><div style="font-size:20px;font-weight:800">' + (u.tokens || 0) + '</div><div class="muted" style="font-size:11px">总 token</div></div>'
      + '<div style="flex:1;min-width:80px;background:var(--bg-soft);border-radius:8px;padding:8px 10px"><div style="font-size:20px;font-weight:800">¥' + (u.cost || 0).toFixed(3) + '</div><div class="muted" style="font-size:11px">预估费用</div></div>'
      + '</div>'
      + (days.length ? '<div class="muted" style="font-size:12px">每日 token（近 14 天）</div><div style="display:flex;align-items:flex-end;gap:3px;height:90px;margin:6px 0 12px">' + bars + '</div>' : '')
      + '<div class="muted" style="font-size:12px;margin-bottom:4px">按角色</div>' + roleRows
      + (featRows ? '<div class="muted" style="font-size:12px;margin:10px 0 4px">按功能</div>' + featRows : '')
      + (modelRows ? '<div class="muted" style="font-size:12px;margin:10px 0 4px">按模型</div>' + modelRows : '')
      + '<div class="card-sub" style="margin-top:10px">' + esc(u.priceUnit || '') + '；token 数优先取网关返回，缺失时按字符数估算。</div>';
    view.appendChild(card);
  } catch (e) {
    view.innerHTML = '<div class="empty">加载失败：' + esc(e.message) + '</div>';
  }
}
/** 疑点复核：做题时标"存疑"的题，单独排队重练 */
async function renderDoubtReview(skipNav) {
  if (!skipNav) store.navStack.push({ name: 'doubts' });
  setView('doubts');
  $('#app-title').textContent = '疑点复核';
  const view = $('#view');
  view.innerHTML = '<div class="spinner"></div>';
  try {
    const d = await api('/api/doubts');
    const list = (d && d.list) || [];
    view.innerHTML = '';
    const card = el('div', 'card');
    card.innerHTML = '<h3>' + ico('alert', 16) + ' 疑点复核（' + list.length + '）</h3>'
      + '<div class="card-sub">这些是你做题时标了"存疑"的题——蒙对、半懂、拿不准的都算。单独练一遍，搞明白再移出去。</div>'
      + (list.length ? '<div class="sl-row" style="margin-top:10px"><button class="btn btn-primary" id="dt-start">' + ico('play', 15) + ' 重练这些题（' + Math.min(list.length, 20) + '）</button></div>' : '');
    view.appendChild(card);
    if (!list.length) return;
    const startBtn = card.querySelector('#dt-start');
    if (startBtn) {
      startBtn.onclick = async () => {
        try {
          const ids = list.slice(0, 20).map((x) => String(x.question_id));
          const qs = [];
          for (const id of ids) {
            try { const q = await api('/api/question?id=' + encodeURIComponent(id)); if (q && q.content) qs.push(q); } catch { /* 跳过已删除题 */ }
          }
          if (!qs.length) { toast('这些题已不在题库中'); return; }
          enterQuiz(qs, qs[0].subjectName || '公务员·行测', 'chapter', '疑点复核', '0');
        } catch (e) { toast('加载失败：' + e.message); }
      };
    }
    for (const it of list) {
      const row = el('div', 'card');
      row.style.padding = '10px 12px';
      row.innerHTML = '<div style="display:flex;justify-content:space-between;gap:8px;align-items:flex-start">'
        + '<div style="min-width:0"><div class="muted" style="font-size:12px">' + esc(it.subject || '') + ' · ' + esc(it.chapter || '') + '</div>'
        + '<div style="font-size:13px;line-height:1.6;margin-top:3px">' + esc(String(it.reason || '存疑')) + '</div></div>'
        + '<button class="btn btn-ghost btn-sm" data-del="' + esc(String(it.question_id)) + '">移出</button></div>';
      view.appendChild(row);
      row.querySelector('[data-del]').onclick = async () => {
        try { await api('/api/doubts?questionId=' + encodeURIComponent(String(it.question_id)), { method: 'DELETE' }); row.remove(); toast('已移出'); } catch (e) { toast('移出失败：' + e.message); }
      };
    }
  } catch (e) {
    view.innerHTML = '<div class="empty">加载失败：' + esc(e.message) + '</div>';
  }
}
// ---------- 导航 ----------
document.addEventListener('click', (e) => {
  const nav = e.target.closest('#bottom-nav .nav-item');
  if (!nav) return;
  const name = nav.dataset.nav;
  // 点底部导航 = 回到该顶层，导航栈清空（避免层层叠加后返回错乱）
  store.navStack.length = 0;
  if (name === 'home') renderHome();
  else if (name === 'bank') renderBankTab();
  else if (name === 'train') renderTrainTab();
  else if (name === 'review') renderReviewTab();
  else if (name === 'me') renderMeTab();



});

$('#btn-back').onclick = goBack;

// ---------- 主题切换（墨蓝行政风 · 深浅双模式） ----------
function currentTheme() {
  const manual = document.documentElement.getAttribute('data-theme');
  if (manual) return manual;
  return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}
function syncThemeBtn() {
  const btn = $('#btn-theme');
  if (!btn) return;
  const dark = currentTheme() === 'dark';
  btn.innerHTML = dark
    ? '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>'
    : '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z"/></svg>';
}
$('#btn-theme').onclick = () => {
  const next = currentTheme() === 'dark' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', next);
  localStorage.setItem('theme', next);
  syncThemeBtn();
};
// 跟随系统模式下，系统主题变化自动刷新按钮图标
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', (e) => {
  if (localStorage.getItem('theme')) return;
  document.documentElement.setAttribute('data-theme', e.matches ? 'dark' : 'light');
  syncThemeBtn();
});
syncThemeBtn();

// 启动（支持 ?view=ai 直接打开 AI 设置页，便于访问与测试）
const initialView = new URLSearchParams(location.search).get('view');
// 预加载收藏集合（不阻塞首屏；兼容旧纯数组结构）
api('/api/favorites').then((data) => {
  const list = Array.isArray(data) ? data : (data.list || []);
  store.fav = new Set(list.map((f) => f.questionId));
  // 若在刷题页则刷新星标状态
  const btn = $('#q-fav');
  if (btn && store.state.questions.length) {
    const q = store.state.questions[store.state.idx];
    if (q) btn.innerHTML = store.fav.has(q.id) ? `<svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${ICO.star}</svg>` : ico('star', 15);
  }
}).catch(() => {});
// 预加载笔记集合（不阻塞首屏；含内容缓存，供弹层预填；limit 拉满 200 覆盖常见量级）
api('/api/notes?limit=200&offset=0').then((data) => {
  const list = Array.isArray(data) ? data : (data.list || []);
  store.notes = new Set(list.map((f) => String(f.questionId)));
  store.noteMap = new Map(list.map((f) => [String(f.questionId), f.note || '']));
  refreshNoteButtons(); // 若在刷题页则刷新「添加笔记/查看笔记」按钮状态
}).catch(() => {});
if (initialView === 'ai') renderAiSettings();
else renderHome();

// ---------- 3D 玻璃模块图标（生图资产 public/assets/icons/*.jpg）----------
// 核心模块用独立 3D 图标图块替换纯色 SVG 块；其余彩色小方块由 CSS 统一叠 tile-tech 纹理。
const QI_ART = {
  'quick-review': 'icon-review', 'rv-today': 'icon-review',
  'quick-wrong': 'icon-wrong', 'rv-wrong': 'icon-wrong', 'gj-wrong': 'icon-wrong',
  'quick-mock': 'icon-mock', 'tr-mock': 'icon-mock',
  'quick-paper': 'icon-paper', 'bank-paper': 'icon-paper',
  'me-ai': 'icon-ai', 'me-ai-lib': 'icon-ai', 'me-skillbuild': 'icon-ai', 'tr-ai-quiz': 'icon-ai',
  'me-backup': 'icon-data', 'gj-all': 'icon-data',
  'me-skills': 'icon-skill',
  'me-usage': 'icon-stats', 'rv-report': 'icon-stats', 'rv-trend': 'icon-stats', 'rv-weekly': 'icon-stats',
};
function paintQiArt() {
  document.querySelectorAll('.qi-ico').forEach((tile) => {
    const host = tile.closest('.home-act[id], .quick-item[id]');
    const art = host && QI_ART[host.id];
    if (!art || tile.dataset.art === art) return;
    tile.dataset.art = art;
    tile.classList.add('qi-art');
    tile.innerHTML = `<img src="assets/icons/${art}.jpg" alt="" draggable="false">`;
  });
  const customEmoji = document.querySelector('.subject-card.custom-entry .emoji:not(.qi-art)');
  if (customEmoji) {
    customEmoji.classList.add('qi-art');
    customEmoji.innerHTML = '<img src="assets/icons/icon-data.jpg" alt="" draggable="false">';
  }
}
(function initQiArt() {
  const view = document.getElementById('view');
  if (!view) return;
  let scheduled = 0;
  const schedule = () => {
    if (scheduled) return;
    scheduled = 1;
    // 用微任务而非 rAF：页面在后台/切屏时 rAF 会被节流，图块会延迟出现
    queueMicrotask(() => { scheduled = 0; try { paintQiArt(); } catch { /* ignore */ } });
  };
  new MutationObserver(schedule).observe(view, { childList: true, subtree: true });
  schedule();
})();

// 卡片指针跟随柔光（Magic Card / DawnUI 亚克力卡片思路）：只更新 CSS 变量 --mx/--my
(function initCardSpotlight() {
  const view = document.getElementById('view');
  if (!view || !window.matchMedia || !matchMedia('(hover: hover) and (pointer: fine)').matches) return;
  let raf = 0;
  let last = null;
  view.addEventListener('pointermove', (e) => {
    const target = e.target;
    if (!target || !target.closest) return;
    const el = target.closest('.card, .subject-card, .home-act, .quick-item');
    if (!el) return;
    last = { el, x: e.clientX, y: e.clientY };
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      if (!last) return;
      const r = last.el.getBoundingClientRect();
      last.el.style.setProperty('--mx', Math.round(last.x - r.left) + 'px');
      last.el.style.setProperty('--my', Math.round(last.y - r.top) + 'px');
    });
  }, { passive: true });
})();

// ============ App 端自测钩子（调试用，正常使用不会触发）============
// MainActivity 在页面加载后可调用 window.runSelfTest()，结果经 console.log 输出
// （Capacitor 会转发到 logcat 的 Capacitor/Console 标签）。验证：设置筛选 →
// 专项练习模块刷题按筛选出题 → 背题模式交互。跑完自动恢复默认配置。
async function runSelfTest() {
  const out = [];
  try {
    const origApi = window.api;
    window.__urls = [];
    window.api = (path, opts) => { window.__urls.push(String(path)); return origApi(path, opts); };
    // 1. 打开面板并设置：背题模式 + 近5年 + 偏难 → 确定
    openCustomPractice('公务员·行测');
    const clickChip = (id, key, val) => {
      const c = [...document.querySelectorAll(`#${id} .chip`)].find((x) => x.dataset[key] === val);
      if (c) c.click();
    };
    clickChip('cp-mode', 'mode', 'recite');
    clickChip('cp-year', 'year', '5');
    clickChip('cp-diff', 'diff', 'hard');
    document.querySelector('#btn-cp-save').click();
    out.push('cfg=' + JSON.stringify(store.customConfig));
    // 2. 专项练习页应显示当前筛选
    await renderSubject('公务员·行测');
    out.push('card=' + (document.querySelector('.card-sub')?.textContent || '').trim());
    // 3. 点「判断推理 → 全部」进入模块刷题
    await renderPractice('公务员·行测', null, null, 0, true, '判断推理', '全部');
    out.push('tip=' + (document.querySelector('.timer-tip')?.textContent || '').trim());
    out.push('req=' + window.__urls.filter((u) => u.includes('/api/practice')).join(' | '));
    // 3.5 离线本地 API 直调：验证 year/difficulty 参数被正确透传并返回题目（App 离线库）
    if (window.__LOCAL_API_PROMISE__) {
      const handler = await window.__LOCAL_API_PROMISE__;
      const subj = encodeURIComponent('公务员·行测'), g = encodeURIComponent('判断推理'), s = encodeURIComponent('全部');
      const r5 = await handler(`/api/practice?subject=${subj}&group=${g}&sub=${s}&mock=0&n=15&year=5&difficulty=hard`);
      const r0 = await handler(`/api/practice?subject=${subj}&group=${g}&sub=${s}&mock=0&n=15&year=all&difficulty=random`);
      out.push('local5=' + (Array.isArray(r5) ? r5.length : '非数组') + ' localAll=' + (Array.isArray(r0) ? r0.length : '非数组'));
    } else out.push('local5=none');
    // 4. 背题交互：点选判分、不跳题、锁定
    document.querySelector('.option')?.click();
    await new Promise((r) => setTimeout(r, 800));
    out.push('fb=' + (document.querySelector('#answer-feedback .ab-title')?.textContent || 'none').trim());
    out.push('locked=' + document.querySelectorAll('.option.locked').length + '/' + document.querySelectorAll('.option').length);
    out.push('prog=' + (document.querySelector('.q-progress-text')?.textContent || '').trim());
    // 5. 恢复默认筛选
    store.customConfig = { mode: 'practice', year: '10', difficulty: 'random' };
    localStorage.removeItem('custom_practice_cfg');
  } catch (e) { out.push('ERR=' + ((e && e.message) || e)); }
  console.log('[AUTOTEST] ' + out.join(' | '));
}


/** 考点热力图：资料分析蒸馏考点分布 + 我的正确率（薄弱点高亮） */
async function renderDistillHeatmap(skipNav) {
  if (!skipNav) store.navStack.push({ name: 'heatmap' });
  setView('heatmap');
  $('#app-title').textContent = '考点热力图';
  const view = $('#view');
  view.innerHTML = '<div class="spinner"></div>';
  try {
    const d = await api('/api/distill/stats?subject=' + encodeURIComponent('公务员·行测'));
    const pts = (d && d.points) || [];
    const total = Number(d.total) || 0;
    const done = Number(d.distilled) || 0;
    const pct = total ? Math.round((done / total) * 100) : 0;
    if (!pts.length) {
      view.innerHTML = '<div class="empty">考点数据还在生成中…<br><span class="muted">全量蒸馏完成后（或在网页版做完后导入备份）再来看</span></div>';
      return;
    }
    const cellStyle = (p) => {
      if (p.attempts >= 3 && p.rate != null) {
        if (p.rate < 60) return 'background:#fde8e8;border-color:#f3b4b4';
        if (p.rate < 80) return 'background:#fff4e0;border-color:#f2cf8a';
        return 'background:#e8f7ee;border-color:#a9dfbd';
      }
      return 'background:var(--bg-soft);border-color:var(--line)';
    };
    const rated = pts.filter((p) => p.attempts >= 3 && p.rate != null).sort((a, b) => a.rate - b.rate);
    const weak = rated.slice(0, 3);
    view.innerHTML = `
      <div class="card">
        <h3>${ico('grid', 16)} 资料分析 · 考点热力图</h3>
        <div class="card-sub">全量考点蒸馏：${done} / ${total} 题（${pct}%）· ${pts.length} 个考点 · 疑点 ${d.doubt || 0} 条</div>
        <div class="heat-grid">
          ${pts.map((p) => `
            <div class="heat-cell" data-point="${esc(p.point)}" role="button" style="${cellStyle(p)}">
              <div class="heat-name">${esc(p.point)}</div>
              <div class="heat-n">${p.n} 题${p.doubt ? ' · 疑点 ' + p.doubt : ''}</div>
              <div class="heat-rate">${p.attempts >= 3 && p.rate != null ? '我的正确率 ' + p.rate + '%（' + p.correct + '/' + p.attempts + '）' : (p.attempts ? '已做 ' + p.attempts + ' 题' : '未练')}</div>
              <div class="heat-go">练这个考点 →</div>
            </div>`).join('')}
        </div>
      </div>
      ${weak.length ? `<div class="card"><h3>${ico('target', 15)} 优先补的考点</h3>${weak.map((p) => `
        <div class="home-act" data-point="${esc(p.point)}" role="button"><div class="home-act-txt"><div class="home-act-title">${esc(p.point)}</div>
        <div class="home-act-sub">正确率 ${p.rate}%（${p.correct}/${p.attempts}）· 共 ${p.n} 题 · 点这里去练 →</div></div></div>`).join('')}</div>` : ''}
      <div class="card-sub" style="padding:0 4px">绿色=掌握较好 · 橙色=一般 · 红色=薄弱 · 灰色=还没练过。点任意考点 → 直接练该考点（15 题）。数据来源：考点蒸馏 × 你的做题记录。</div>
    `;
    view.querySelectorAll('.heat-cell[data-point]').forEach((c) => { c.onclick = () => startDistillPointPractice(c.dataset.point); });
    view.querySelectorAll('.home-act[data-point]').forEach((c) => { c.onclick = () => startDistillPointPractice(c.dataset.point); });
    // 🤖 AI 按考点出新题（联网搜索最新数据 → 按考点命题）
    const aiCard = el('div', 'card');
    aiCard.innerHTML = `<h3>${ico('sparkles', 16)} AI 按考点出新题</h3>
      <div class="card-sub">${window.__LOCAL_API_PROMISE__ ? '离线模式：AI 用其掌握的公开统计数据命题（不联网搜索）。' : '先联网搜索最新数据（国家统计局统计公报）→ 再按所选考点命题 · 3 题约 1–2 分钟。'}</div>
      <div class="chip-row" id="aipt-chips">${pts.map((p) => `<span class="chip" data-point="${esc(p.point)}">${esc(p.point)}</span>`).join('')}</div>
      <div class="sl-row" style="margin-top:8px"><button class="btn btn-primary btn-sm" id="aipt-gen">${ico('sparkles', 14)} 生成 3 道题</button></div>
      <div class="muted" id="aipt-status" style="font-size:12px;margin-top:6px"></div>`;
    view.appendChild(aiCard);
    let aiptPoint = (weak[0] && weak[0].point) || (pts[0] && pts[0].point) || '';
    const aiptChips = aiCard.querySelector('#aipt-chips');
    const paintAipt = () => aiptChips.querySelectorAll('.chip').forEach((c) => c.classList.toggle('on', c.dataset.point === aiptPoint));
    aiptChips.querySelectorAll('.chip').forEach((c) => { c.onclick = () => { aiptPoint = c.dataset.point; paintAipt(); }; });
    paintAipt();
    const aiptBtn = aiCard.querySelector('#aipt-gen');
    const aiptSt = aiCard.querySelector('#aipt-status');
    aiptBtn.onclick = async () => {
      if (!aiptPoint) { toast('先选一个考点'); return; }
      aiptBtn.disabled = true; aiptBtn.textContent = '正在联网搜索 + 命题…（约 1–2 分钟）';
      aiptSt.textContent = '① 搜索最新统计数据 → ② AI 按考点命题…';
      try {
        const r = await api('/api/distill/ai-practice', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ point: aiptPoint, n: 3 }) });
        if (!r || !r.ok) { aiptSt.textContent = '生成失败：' + ((r && r.notice) || '未知'); aiptBtn.disabled = false; aiptBtn.innerHTML = ico('sparkles', 14) + ' 生成 3 道题'; return; }
        const qs2 = aiPointToQuizQuestions(r.questions || [], aiptPoint);
        store.navStack.push({ name: 'heatmap' });
        enterQuiz(qs2, '公务员·行测', 'chapter', 'AI 考点新题：' + aiptPoint, null, null, false);
        const tt = $('#app-title'); if (tt) tt.textContent = 'AI 考点新题 · ' + aiptPoint;
        toast('已按「' + aiptPoint + '」出 ' + qs2.length + ' 题 · 已保存到「我的 AI 考点新题」');
      } catch (e) { aiptSt.textContent = '生成失败：' + e.message; aiptBtn.disabled = false; aiptBtn.innerHTML = ico('sparkles', 14) + ' 生成 3 道题'; }
    };
    // 我的 AI 考点新题（已保存）
    try {
      const sl = await api('/api/distill/ai-practice/list');
      const bs = (sl && sl.batches) || [];
      if (bs.length) {
        const sw = el('div', 'card');
        sw.innerHTML = `<h3>${ico('sparkles', 15)} 我的 AI 题（${bs.length} 套）</h3>${bs.map((b2) => `<div class="home-act aipt-batch" data-id="${esc(b2.batchId)}" style="align-items:flex-start"><div class="home-act-txt"><div class="home-act-title" style="font-size:13.5px">${b2.kind === 'reason' ? 'AI 错因专练' : b2.kind === 'similar' ? 'AI 同类题' : 'AI 考点新题'} · ${esc(b2.point)}</div><div class="home-act-sub">${b2.n} 题 · ${esc(String(b2.created_at || '').slice(0, 16))}${b2.source_title ? ' · ' + esc(String(b2.source_title).slice(0, 22)) : ''}</div></div><span class="aipt-del" data-id="${esc(b2.batchId)}" title="删除这套题" style="align-self:center;flex:0 0 auto;padding:6px 8px;color:var(--muted)">${ico('trash', 15)}</span></div>`).join('')}<button class="btn btn-ghost btn-block" id="aipt-clear" style="margin-top:8px">${ico('trash', 14)} 清空我的 AI 题</button>`;
        view.appendChild(sw);
        sw.querySelectorAll('.aipt-batch').forEach((x) => { x.onclick = () => startAiPointSaved(x.dataset.id); });
        sw.querySelectorAll('.aipt-del').forEach((x) => { x.onclick = async (e) => { e.stopPropagation(); if (!window.confirm('删除这套 AI 题？')) return; try { await api('/api/distill/ai-practice/batch?batchId=' + encodeURIComponent(x.dataset.id), { method: 'DELETE' }); toast('已删除'); renderDistillHeatmap(true); } catch (err) { toast('删除失败：' + err.message); } }; });
        const clr = sw.querySelector('#aipt-clear'); if (clr) clr.onclick = async () => { if (!window.confirm('清空全部 AI 题（' + bs.length + ' 套）？')) return; for (const b2 of bs) { try { await api('/api/distill/ai-practice/batch?batchId=' + encodeURIComponent(b2.batchId), { method: 'DELETE' }); } catch { /* ignore */ } } toast('已清空'); renderDistillHeatmap(true); };
      }
    } catch { /* ignore */ }
  } catch (e) {
    view.innerHTML = '<div class="empty">加载失败：' + esc(e.message) + '</div>';
  }
}

/* ================= 置信度 & 提示阶梯（2026-12-14） ================= */

/** 置信度：确定 / 拿不准 / 蒙的。写入最近一条记录；拿不准与蒙的自动加入疑点复核 */
async function markConfidence(q, conf, holder) {
  const s = store.state;
  const a = (s.answers && s.answers[s.idx]) || {};
  a.confidence = conf;
  if (s.answers) s.answers[s.idx] = a;
  holder.querySelectorAll('.conf-chip').forEach((c) => c.classList.toggle('on', c.dataset.conf === conf));
  const note = holder.querySelector('.conf-note');
  const lab = { sure: '确定', unsure: '拿不准', guess: '蒙的' }[conf] || conf;
  const qid = String(q.questionId ?? q.id);
  try {
    await api('/api/records/confidence', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ questionId: qid, confidence: conf }) });
  } catch { /* 忽略：交卷时会随记录一起带上 */ }
  if (note) note.textContent = '已记录：' + lab;
  if (conf === 'unsure' || conf === 'guess') {
    try {
      await api('/api/doubts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ questionId: qid, subject: q.subject || s.subject || '', chapter: q.chapter || '', reason: '置信度：' + lab }) });
      if (note) note.textContent = '已记录：' + lab + ' · 已加入疑点复核';
    } catch { /* 忽略 */ }
  }
}

/** 给容器里的置信度 chip 绑定点击 + 回填已选 */
function wireConfidence(holder, q) {
  holder.querySelectorAll('.conf-chip').forEach((c) => {
    c.onclick = () => { markConfidence(q, c.dataset.conf, holder); };
  });
  const cur = store.state.answers && store.state.answers[store.state.idx] && store.state.answers[store.state.idx].confidence;
  if (cur) holder.querySelectorAll('.conf-chip').forEach((c) => c.classList.toggle('on', c.dataset.conf === cur));
}

/** 提示阶梯：考点 → 识别特征 → 列式/第一步 → 陷阱边界 → 完整推理（逐级解锁，不直接甩解析） */
async function openHintLadder(q) {
  const qid = String(q.questionId ?? q.id);
  let d = null;
  try { d = await api('/api/distill/one?questionId=' + encodeURIComponent(qid)); } catch { d = null; }
  if (!d || d.ok === false) { toast('这道题暂无提示数据（考点蒸馏未覆盖）'); return; }
  const steps = [
    { k: '① 考点', v: [d.point_l3 ? '考点：' + d.point_l3 : '', d.detail || ''].filter(Boolean).join('\n') },
    { k: '② 看到什么 → 想到什么', v: d.ask_model || '' },
    { k: '③ 怎么列式 / 第一步', v: d.fast_method || '' },
    { k: '④ 陷阱与边界', v: [d.traps ? '易错：' + d.traps : '', d.boundary ? '边界：' + d.boundary : ''].filter(Boolean).join('\n') },
    { k: '⑤ 完整推理', v: d.reasoning || '' },
  ].filter((x) => x.v);
  if (!steps.length) { toast('这道题暂无提示数据'); return; }
  const overlay = el('div', 'sheet-overlay');
  overlay.innerHTML = `
    <div class="sheet">
      <div class="sheet-head"><b>${ico('zap', 16)} 提示阶梯 · 一步一点</b><button class="sheet-close">✕</button></div>
      <div class="card-sub">先自己想一想，再点「下一级提示」。直接看答案记不住，多想一步才记得牢。</div>
      ${d.doubt ? `<div class="card-sub" style="color:#b45309;background:#fff7e6;border-radius:8px;padding:6px 8px">⚠ 本题蒸馏标注了疑点：${esc(d.doubt)}（提示仅供参考）</div>` : ''}
      <div id="hl-steps"></div>
      <button class="btn btn-primary btn-block" id="hl-next" style="margin-top:10px">看下一级提示</button>
      <div class="muted" id="hl-hint" style="margin-top:6px"></div>
    </div>`;
  document.body.appendChild(overlay);
  const close = () => overlay.remove();
  overlay.querySelector('.sheet-close').onclick = close;
  overlay.onclick = (e) => { if (e.target === overlay) close(); };
  const stepsEl = overlay.querySelector('#hl-steps');
  const nextBtn = overlay.querySelector('#hl-next');
  const hintEl = overlay.querySelector('#hl-hint');
  let shown = 0;
  const showNext = () => {
    if (shown >= steps.length) return;
    const st = steps[shown];
    const div = el('div', 'hl-step');
    div.innerHTML = `<div class="hl-step-k">${esc(st.k)}</div><div class="hl-step-v">${esc(st.v)}</div>`;
    stepsEl.appendChild(div);
    shown++;
    hintEl.textContent = '第 ' + shown + ' / ' + steps.length + ' 级';
    if (shown >= steps.length) {
      nextBtn.textContent = '看完整解析';
      nextBtn.onclick = () => { close(); const b = document.querySelector('#btn-explain'); if (b) b.click(); };
    }
  };
  nextBtn.onclick = showNext;
  showNext();
}

// 调试/e2e 用：暴露 store（只读使用）
try { window.__store = store; } catch { /* 忽略 */ }

/** 考点练：按蒸馏考点组 15 题进入答题（热力图格子 / 优先补考点 点击触发） */
async function startDistillPointPractice(point) {
  if (!point) return;
  toast('正在按考点组题：' + point);
  try {
    const qs = await api('/api/distill/practice?subject=' + encodeURIComponent('公务员·行测') + '&point=' + encodeURIComponent(point) + '&n=15');
    if (!Array.isArray(qs) || !qs.length) { toast('该考点暂时没有可用题目（可能还没蒸馏到）'); return; }
    store.navStack.push({ name: 'heatmap' }); // 答完/返回时回到热力图
    enterQuiz(qs, '公务员·行测', 'chapter', '考点练：' + point, null, null, false);
    const tt = $('#app-title'); if (tt) tt.textContent = '考点练 · ' + point;
    toast('已组 ' + qs.length + ' 题 · ' + point);
  } catch (e) { toast('组题失败：' + e.message); }
}

/* ================= 错因复盘（2026-12-15） ================= */
/** 统一错因（历史标签 看错题→审题错、知识点不会→知识盲点 在统计时归一） */
const REASON_OPTIONS = ['知识盲点', '方法不会', '审题错', '计算错', '时间不够', '粗心'];

/** 错因复盘：近 30 天错题归因分布 + 模块×错因 + 行动建议 */
async function renderReviewReport(skipNav) {
  if (!skipNav) store.navStack.push({ name: 'report' });
  setView('report');
  $('#app-title').textContent = '错因复盘';
  const view = $('#view');
  view.innerHTML = '<div class="spinner"></div>';
  try {
    const d = await api('/api/records/review-report?days=30');
    const total = Number(d.totalWrong) || 0;
    if (!total) {
      view.innerHTML = '<div class="empty">近 30 天还没有错题记录。<br><span class="muted">去做一套题，错题会自动出现在这里。</span></div>';
      return;
    }
    const ADVICE = {
      '知识盲点': '回到「按考点练」把该考点的基础方法过一遍，再做 3 道变式题确认。',
      '方法不会': '先看「提示阶梯」的第②③级（识别特征 → 怎么列式），别直接看完整解析。',
      '审题错': '做题时先圈出「问的是正确还是不正确 / 主体是谁」；用「四问识别」训练审题。',
      '计算错': '每天 5 分钟「速算训练」；列式后先看单位与量级再动笔。',
      '时间不够': '用「高压训练」练节奏；数量关系里卡住超过 1 分钟就果断放弃。',
      '粗心': '选完别急着下一题，先默念一遍自己选的是哪个字母。',
      '蒙的': '答完在置信度里标「拿不准 / 蒙的」，系统会自动放进「疑点复核」。',
    };
    const TRAIN_LINK = {
      '知识盲点': { label: '去按考点练', fn: () => renderTopicDrill() },
      '方法不会': { label: '看方法库', fn: () => renderSkillLibrary() },
      '审题错': { label: '去四问识别', fn: () => renderAskDrill() },
      '计算错': { label: '去速算训练', fn: () => renderSpeedDrill() },
      '时间不够': { label: '去高压训练', fn: () => renderPressureDrill() },
      '粗心': { label: '去四问识别', fn: () => renderAskDrill() },
      '蒙的': { label: '去疑点复核', fn: () => renderDoubtReview() },
    };
    const top = d.reasons.find((x) => x.reason !== '未标注') || d.reasons[0];
    const advice = ADVICE[top.reason] || '';
    view.innerHTML = `
      <div class="card">
        <h3>${ico('chart', 16)} 近 ${d.days} 天错因复盘</h3>
        <div class="card-sub">错题 <b>${total}</b> 条 · 已归因 <b>${d.labeled}</b> 条（覆盖率 ${d.coverage}%）· 卡点题（&gt;3 分钟）${d.slow || 0} 条</div>
        <div class="reason-bars">
          ${d.reasons.map((x) => `
            <div class="reason-bar-row">
              <span class="reason-bar-label">${esc(x.reason)}</span>
              <span class="reason-bar-track"><span class="reason-bar-fill${x.reason === '未标注' ? ' muted-fill' : ''}" style="width:${Math.max(x.pct, x.n ? 3 : 0)}%"></span></span>
              <span class="reason-bar-n">${x.n} · ${x.pct}%</span>
            </div>`).join('')}
        </div>
        ${d.reasons.filter((x) => x.reason !== '未标注' && TRAIN_LINK[x.reason]).length ? `<div class="sl-row" style="margin-top:10px">
          ${d.reasons.filter((x) => x.reason !== '未标注' && TRAIN_LINK[x.reason]).slice(0, 4).map((x) => `<button class="btn btn-ghost btn-sm rr-go" data-reason="${esc(x.reason)}">${ico('zap', 13)} ${esc(TRAIN_LINK[x.reason].label)}</button>`).join('')}
        </div>` : ''}
        ${(() => { const topR = d.reasons.find((x) => x.reason !== '未标注'); return topR ? `<button class="btn btn-ghost btn-sm" id="rr-ai" data-reason="${esc(topR.reason)}" style="margin-top:8px">🤖 AI 针对「${esc(topR.reason)}」出 3 题</button>` : ''; })()}
        ${d.unlabeled ? `<div class="muted" style="font-size:12px;margin-top:8px">还有 ${d.unlabeled} 条错题没标错因 → <a href="#" id="rr-wrong" style="color:var(--primary)"><b>去错题本标注</b></a>（点开错题 → 选「为什么错」）</div>` : ''}
      </div>
      ${advice && d.coverage >= 20 ? `<div class="card"><h3>${ico('target', 15)} 最该补的一块</h3>
        <div style="font-size:13px;line-height:1.9"><b>${esc(top.reason)}</b> 占 ${top.pct}%</div>
        <div style="font-size:13px;line-height:1.9;margin-top:4px">${esc(advice)}</div>
        ${TRAIN_LINK[top.reason] ? `<button class="btn btn-primary btn-sm rr-go" data-reason="${esc(top.reason)}" style="margin-top:10px">${ico('zap', 13)} ${esc(TRAIN_LINK[top.reason].label)}</button>` : ''}
      </div>` : `<div class="card"><h3>${ico('target', 15)} 先给错题标错因</h3><div class="card-sub">目前只有 ${d.labeled} / ${total} 条错题标了错因（覆盖率 ${d.coverage}%）。去「错题本」点开错题 → 选「为什么错」，标够 20 条后这里会自动给出最该补的短板。</div></div>`}
      ${d.combos.length ? `<div class="card"><h3>${ico('grid', 15)} 高频组合（模块 × 错因）</h3>
        ${d.combos.map((x) => `<div class="combo-row"><span>${esc(x.module)}</span><span class="muted">× ${esc(x.reason)}</span><b>${x.n}</b></div>`).join('')}
      </div>` : ''}
      <div class="sl-row">
        <button class="btn btn-primary" id="rr-heat">${ico('grid', 15)} 去考点热力图</button>
        <button class="btn btn-ghost" id="rr-wrong2">${ico('book', 15)} 去错题本</button>
      </div>
    `;
    const wo = view.querySelector('#rr-wrong');
    if (wo) wo.onclick = (e) => { e.preventDefault(); renderWrong(); };
    view.querySelectorAll('.rr-go').forEach((b) => { b.onclick = () => { const l = TRAIN_LINK[b.dataset.reason]; if (l) l.fn(); }; });
    const rrAi = view.querySelector('#rr-ai');
    if (rrAi) rrAi.onclick = async () => {
      const reason = rrAi.dataset.reason || '审题错';
      rrAi.disabled = true; rrAi.textContent = 'AI 正在出题…（约 30-60 秒）';
      try {
        const rr = await api('/api/ai/reason-drill', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reason, n: 3 }) });
        if (!rr || !rr.ok) { toast((rr && rr.notice) || 'AI 出题失败'); rrAi.disabled = false; rrAi.textContent = '🤖 AI 针对「' + reason + '」出 3 题'; return; }
        const stamp = Date.now();
        const qs2 = (rr.questions || []).map((q, i) => { const qid = q.qid || ('ai-' + stamp + '-' + i); return { id: qid, questionId: qid, type: 1, content: q.prompt, options: q.options, answer: q.answer, answerIndex: q.answerIndex, analysis: q.analysis || '', chapter: 'AI 错因专练 · ' + reason, subject: '公务员·行测' }; });
        store.navStack.push({ name: 'report' });
        enterQuiz(qs2, '公务员·行测', 'chapter', 'AI 错因专练：' + reason, null, null, false);
        const tt = $('#app-title'); if (tt) tt.textContent = 'AI 错因专练 · ' + reason;
      } catch (e) { toast('AI 出题失败：' + e.message); rrAi.disabled = false; rrAi.textContent = '🤖 AI 针对「' + reason + '」出 3 题'; }
    };
    view.querySelector('#rr-wrong2').onclick = () => renderWrong();
    view.querySelector('#rr-heat').onclick = () => renderDistillHeatmap();
  } catch (e) {
    view.innerHTML = '<div class="empty">加载失败：' + esc(e.message) + '</div>';
  }
}

/* ================= PDF 题本 · 本机 OCR（2026-12-15） ================= */
/** 电脑网页端：选 PDF → 后端调 tools/pdf-to-bank.mjs（Umi-OCR 坐标切题）→ 导入自定义题库（0 AI 费用） */
async function renderPdfOcrImport(skipNav) {
  if (!skipNav) store.navStack.push({ name: 'pdfocr' });
  setView('pdfocr');
  $('#app-title').textContent = 'PDF 题本 · 本机 OCR';
  const view = $('#view');
  view.innerHTML = '';
  view.appendChild(el('div', 'card', `
    <h3>${ico('fileText', 16)} PDF 题本（本机 OCR）</h3>
    <div class="card-sub">在<strong>电脑网页版</strong>使用：自动调用本机 Umi-OCR 识别扫描件 → 按题号坐标切题 → 导入自定义题库。全程本地 OCR、<strong>不花 AI 费用</strong>。</div>
    <div class="card-sub">需要电脑已安装 Umi-OCR（会自动启动；约 1–3 分钟/本）。手机 App 里不可用。</div>
    <input type="file" id="po-file" accept=".pdf,application/pdf" style="margin:10px 0;display:block">
    <input class="sl-input" id="po-name" placeholder="题本名称（默认 = 文件名）" style="min-height:0;height:44px">
    <div class="sl-row" style="margin-top:10px">
      <button class="btn btn-primary" id="po-run">${ico('play', 15)} 开始识别并导入</button>
      <button class="btn btn-ghost" id="po-back">${ico('book', 15)} 去自定义题库</button>
    </div>
    <div class="muted" id="po-status" style="margin-top:8px;font-size:12.5px;line-height:1.8"></div>
    <pre id="po-log" style="display:none;max-height:240px;overflow:auto;font-size:11.5px;background:var(--bg-soft);padding:8px;border-radius:8px;white-space:pre-wrap"></pre>
  `));
  $('#po-back').onclick = () => renderCustomBank(true);
  $('#po-run').onclick = async () => {
    const f = ($('#po-file').files || [])[0];
    const st = $('#po-status');
    const logEl = $('#po-log');
    if (!f) { toast('先选择一个 PDF 文件'); return; }
    if (f.size > 120 * 1024 * 1024) { st.textContent = '文件太大（>120MB），请拆分后再试'; return; }
    const name = ($('#po-name').value || '').trim() || f.name.replace(/\.pdf$/i, '');
    const btn = $('#po-run');
    btn.disabled = true;
    st.textContent = '正在上传并识别（约 1–3 分钟，期间可继续看别的页面）…';
    logEl.style.display = 'none';
    try {
      const b64 = await new Promise((resolve, reject) => {
        const fr = new FileReader();
        fr.onload = () => resolve(String(fr.result || '').split(',')[1] || '');
        fr.onerror = () => reject(new Error('读取文件失败'));
        fr.readAsDataURL(f);
      });
      const r = await api('/api/pdf/bank', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, filename: f.name, dataBase64: b64 }) });
      if (r && r.ok) {
        st.textContent = '✅ 导入完成：' + (r.count || '?') + ' 题 → 已建批次「' + name + '·坐标切题」' + (r.batchId ? '（批次 ' + r.batchId + '）' : '') + '，去自定义题库查看';
        toast('PDF 题本已导入');
        if (r.log) { logEl.style.display = 'block'; logEl.textContent = r.log; }
      } else {
        st.textContent = '❌ ' + ((r && r.notice) || '识别/导入失败');
        if (r && r.log) { logEl.style.display = 'block'; logEl.textContent = r.log; }
      }
    } catch (e) {
      st.textContent = '❌ 失败：' + e.message;
    }
    btn.disabled = false;
  };
}

/** 搜题：题干关键词 LIKE 搜索 → 点结果直接做这道题 */
async function renderSearch(q, skipNav) {
  if (!skipNav) store.navStack.push({ name: 'search', q });
  setView('search');
  $('#app-title').textContent = '搜题';
  const view = $('#view');
  view.innerHTML = '<div class="spinner"></div>';
  try {
    const d = await api('/api/search?q=' + encodeURIComponent(q) + '&limit=30');
    const list = (d && d.list) || [];
    searchHistoryAdd(q);
    const hist = searchHistoryGet();
    view.innerHTML = `
      <div class="card" style="padding:10px 12px">
        <div style="display:flex;gap:8px">
          <input class="sl-input" id="sq-input" value="${esc(q)}" placeholder="输入题干关键词…" style="min-height:0;height:40px;flex:1">
          <button class="btn btn-primary btn-sm" id="sq-btn">搜索</button>
        </div>
        <div class="muted" style="font-size:12px;margin-top:6px">找到 ${list.length} 条${list.length >= 30 ? '（只显示前 30 条，可加更具体的关键词）' : ''} · 点结果直接做这道题</div>
      </div>
      ${hist.length ? `<div class="card" style="padding:10px 12px"><div class="muted" style="font-size:12px;margin-bottom:6px">最近搜索 <span id="sq-clear" style="float:right;color:var(--primary);cursor:pointer">清空</span></div><div class="chip-row">${hist.map((h2) => `<span class="chip sq-hist" data-q="${esc(h2)}">${esc(h2)}</span>`).join('')}</div></div>` : ''}
      ${list.length ? list.map((x) => `
        <div class="home-act search-hit" data-id="${x.id}" style="align-items:flex-start">
          <div class="home-act-txt">
            <div class="home-act-title" style="font-size:13.5px;line-height:1.6">${snippet(String(x.content || ''), q)}</div>
            <div class="home-act-sub">${esc(String(x.subject || ''))} · ${esc(String(x.chapter || ''))} · ${esc(String(x.paperName || '').slice(0, 26))}</div>
          </div>
        </div>`).join('') : '<div class="empty">没搜到。换个关键词（如「比重变化」「循环论证」）试试。</div>'}
    `;
    const go = () => { const nq = ($('#sq-input').value || '').trim(); if (nq) renderSearch(nq, true); };
    $('#sq-btn').onclick = go;
    $('#sq-input').onkeydown = (e) => { if (e.key === 'Enter') go(); };
    view.querySelectorAll('.sq-hist').forEach((c) => { c.onclick = () => renderSearch(c.dataset.q, true); });
    const sqc = $('#sq-clear'); if (sqc) sqc.onclick = () => { try { localStorage.removeItem('search_history_v1'); } catch { /* ignore */ } const hc = sqc.closest('.card'); if (hc) hc.remove(); };
    view.querySelectorAll('.search-hit').forEach((n) => {
      n.onclick = async () => {
        try {
          const qd = await api('/api/question?id=' + encodeURIComponent(n.dataset.id));
          if (!qd || (qd.id == null && qd.questionId == null)) { toast('题目加载失败'); return; }
          store.navStack.push({ name: 'search', q });
          enterQuiz([qd], qd.subject || '公务员·行测', 'single', '搜题', null, null, false);
          const tt = $('#app-title'); if (tt) tt.textContent = '搜题 · 做这道题';
        } catch (e) { toast('加载题目失败：' + e.message); }
      };
    });
  } catch (e) { view.innerHTML = '<div class="empty">搜索失败：' + esc(e.message) + '</div>'; }
}

/** 搜索结果摘要：把关键词高亮（转义后替换） */
function snippet(text, q) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  const kw = String(q || '').trim();
  const max = 90;
  if (!kw) return esc(s.slice(0, max));
  const idx = s.toLowerCase().indexOf(kw.toLowerCase());
  if (idx < 0) return esc(s.slice(0, max));
  const from = Math.max(0, idx - 25);
  const part = (from > 0 ? '…' : '') + s.slice(from, from + max);
  return esc(part).split(esc(kw)).join('<mark>' + esc(kw) + '</mark>');
}

/* ================= 学习周报（2026-12-16） ================= */
function weeklyDateStr(d) { return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; }
function weekRange(offsetWeeks) {
  const now = new Date();
  const day = (now.getDay() + 6) % 7;
  const mon = new Date(now.getFullYear(), now.getMonth(), now.getDate() - day + offsetWeeks * 7);
  const sun = new Date(mon.getFullYear(), mon.getMonth(), mon.getDate() + 6);
  return { from: weeklyDateStr(mon), to: weeklyDateStr(sun), label: `${mon.getMonth() + 1}.${mon.getDate()}–${sun.getMonth() + 1}.${sun.getDate()}` };
}
function normWeekStats(d) {
  const z = { graded: 0, correct: 0, wrong: 0, rate: 0, byChapter: [], daily: [], days: 0 };
  if (!d) return z;
  const graded = d.graded != null ? Number(d.graded) : Number(d.total || 0);
  const correct = Number(d.correct || 0);
  const byChapter = (d.byChapter || []).map((c) => ({ name: c.chapter || c.name || '未分类', total: Number(c.total != null ? c.total : c.c || 0), ok: Number(c.correct != null ? c.correct : c.ok || 0) }));
  const daily = (d.daily || d.last7 || []).map((x) => ({ d: x.day || x.d || '', total: Number(x.total != null ? x.total : x.c || 0), ok: Number(x.correct != null ? x.correct : x.ok || 0) }));
  return { graded, correct, wrong: Number(d.wrong || 0), rate: d.rate != null ? Number(d.rate) : (graded ? Math.round(correct / graded * 100) : 0), byChapter, daily, days: daily.filter((x) => x.total > 0).length };
}
async function renderWeeklyReport(skipNav) {
  if (!skipNav) store.navStack.push({ name: 'weekly' });
  setView('weekly');
  $('#app-title').textContent = '学习周报';
  const view = $('#view'); view.innerHTML = '<div class="spinner"></div>';
  try {
    const w = weekRange(0), p = weekRange(-1);
    const [dThis, dLast, rr] = await Promise.all([
      api(`/api/records/stats?from=${w.from}&to=${w.to}`).catch(() => null),
      api(`/api/records/stats?from=${p.from}&to=${p.to}`).catch(() => null),
      api('/api/records/review-report?days=7').catch(() => null),
    ]);
    const cur = normWeekStats(dThis), prev = normWeekStats(dLast);
    let wk = 0; try { wk = (checkinDaysGet() || []).filter((x) => x >= w.from && x <= w.to).length; } catch { /* ignore */ }
    let exams = []; try { exams = (examHistoryGet() || []).filter((h) => { const ds = weeklyDateStr(new Date(Number(h.at) || 0)); return ds >= w.from && ds <= w.to; }); } catch { /* ignore */ }
    const chapters = cur.byChapter.filter((c) => c.total >= 3).map((c) => ({ ...c, rate: Math.round((c.ok / Math.max(1, c.total)) * 100) })).sort((a, b) => a.rate - b.rate);
    const weak = chapters.slice(0, 3);
    const rs = ((rr && rr.reasons) || []).filter((x) => x && x.reason && x.reason !== '未标注').slice(0, 4);
    const qDelta = prev.graded ? cur.graded - prev.graded : null;
    const rateDelta = cur.graded && prev.graded ? cur.rate - prev.rate : null;
    const fmtDelta = (v, unit) => v == null ? '—' : (v > 0 ? '↑ +' + v + unit : v < 0 ? '↓ ' + v + unit : '持平');
    const cls = (v) => v == null ? '' : v > 0 ? 'up' : v < 0 ? 'down' : '';
    view.innerHTML = '';
    view.appendChild(el('div', 'hero', `
      <div class="hero-eyebrow">WEEKLY REPORT · ${esc(w.label)}</div>
      <div class="hero-title">${cur.graded ? (cur.rate >= 80 ? '这周状态在线，继续保持' : '这周有进步空间，稳住节奏') : '本周还没开始刷题'}</div>
      <div class="hero-stats">
        <div class="hero-stat"><div class="hs-num">${cur.graded}</div><div class="hs-label">本周做题</div></div>
        <div class="hero-stat"><div class="hs-num">${cur.graded ? cur.rate + '%' : '—'}</div><div class="hs-label">正确率</div></div>
        <div class="hero-stat"><div class="hs-num">${cur.wrong}</div><div class="hs-label">本周答错</div></div>
      </div>`));
    view.appendChild(el('div', 'card', `<h3>${ico('chart', 16)} 和上周比一比</h3>
      <div class="wr-row"><span>做题</span><b>${cur.graded}</b><span class="wr-delta ${cls(qDelta)}">${qDelta == null ? '上周无数据' : fmtDelta(qDelta, ' 题') + '（上周 ' + prev.graded + '）'}</span></div>
      <div class="wr-row"><span>正确率</span><b>${cur.graded ? cur.rate + '%' : '—'}</b><span class="wr-delta ${cls(rateDelta)}">${rateDelta == null ? '上周无数据' : fmtDelta(rateDelta, ' 个百分点') + '（上周 ' + prev.rate + '%）'}</span></div>
      <div class="wr-row"><span>答错</span><b>${cur.wrong}</b><span>上周 ${prev.wrong}</span></div>
      <div class="wr-row"><span>活跃天数</span><b>${cur.days} 天</b><span>上周 ${prev.days} 天</span></div>`));
    const daysArr = cur.daily.filter((x) => x.d >= w.from && x.d <= w.to).sort((a, b) => a.d.localeCompare(b.d));
    if (daysArr.length) {
      const mx = Math.max(1, ...daysArr.map((x) => x.total));
      const bars = daysArr.map((x) => `<div class="wr-bar-wrap"><div class="wr-bar-n">${x.total || ''}</div><div class="wr-bar" style="height:${Math.max(3, Math.round((x.total / mx) * 70))}px;opacity:${x.total ? .85 : .25}"></div><div class="wr-bar-d">${esc(String(x.d).slice(5))}</div></div>`).join('');
      view.appendChild(el('div', 'card', `<h3>${ico('clipboard', 16)} 每日题量</h3><div class="wr-bars">${bars}</div>`));
    }
    if (weak.length) {
      const rows = weak.map((c) => `<div class="wr-row"><span>${esc(c.name.slice(0, 16))}</span><b>${c.rate}%</b><span>${c.ok}/${c.total} 题</span></div>`).join('');
      view.appendChild(el('div', 'card', `<h3>${ico('target', 16)} 本周薄弱章节 Top ${weak.length}</h3>${rows}<div class="card-sub">正确率最低的章节（至少 3 题）——下周优先刷它们。</div>`));
    }
    if (rs.length) {
      const rows = rs.map((x) => `<div class="wr-row"><span>${esc(x.reason)}</span><b>${x.n} 次</b><span>${x.pct != null ? x.pct + '%' : ''}</span></div>`).join('');
      view.appendChild(el('div', 'card', `<h3>${ico('lightbulb', 16)} 近 7 天错因 Top</h3>${rows}<div class="card-sub">做错题时先标错因 →「错因复盘」里可以 AI 针对错因出题。</div>`));
    }
    view.appendChild(el('div', 'card', `<h3>${ico('repeat', 16)} 打卡与模考</h3>
      <div class="wr-row"><span>本周打卡</span><b>${wk} 天</b><span>${wk >= 3 ? '节奏不错' : '每天 20 分钟，先动起来'}</span></div>
      <div class="wr-row"><span>全真模考</span><b>${exams.length} 次</b><span>${exams.length ? '平均正确率 ' + Math.round(exams.reduce((s2, h) => s2 + Number(h.rate || 0), 0) / exams.length) + '%' : '本周没模考，抽空来一套'}</span></div>`));
    const tips = [];
    if (!cur.graded) tips.push('本周还没做题：先来 1 组 15 题随机练习热身。');
    else {
      tips.push(`本周做 ${cur.graded} 题、正确率 ${cur.rate}%${rateDelta == null ? '' : rateDelta > 0 ? '，比上周提升 ' + rateDelta + ' 个百分点' : rateDelta < 0 ? '，比上周下降 ' + Math.abs(rateDelta) + ' 个百分点' : ''}。`);
      if (weak.length) tips.push(`最薄弱章节：${weak[0].name}（${weak[0].rate}%，${weak[0].total} 题）→ 下周先刷它 10–15 题，再回错题本清一遍。`);
      if (rs.length) tips.push(`错因 Top：${rs[0].reason}（${rs[0].n} 次）→ 用「错因复盘 → AI 针对错因出题」练一组。`);
      if (wk < 3) tips.push(`本周只打卡 ${wk} 天：把每日 3 件小事（错题 → 弱项 → 时政）做完就算打卡。`);
      if (exams.length) tips.push(`本周模考 ${exams.length} 次：交卷后先看「错因复盘」，再针对性刷薄弱章节。`);
    }
    view.appendChild(el('div', 'card', `<h3>${ico('sparkles', 16)} 下周建议</h3>${tips.map((t) => `<div class="wr-tip">· ${esc(t)}</div>`).join('')}`));
    const share = el('button', 'btn btn-ghost btn-block', `${ico('copy', 15)} 复制周报文本`);
    share.onclick = async () => {
      const text = `【学习周报 ${w.label}】做题 ${cur.graded} 题 · 正确率 ${cur.rate}% · 答错 ${cur.wrong} · 打卡 ${wk} 天` + (weak.length ? `\n薄弱章节：${weak.map((c) => c.name + ' ' + c.rate + '%').join('、')}` : '') + `\n${tips.join('\n')}`;
      try { await navigator.clipboard.writeText(text); toast('已复制周报文本'); } catch { toast('复制失败'); }
    };
    view.appendChild(share);
  } catch (e) {
    view.innerHTML = `<div class="empty">加载失败：${esc(e.message)}</div>`;
  }
}