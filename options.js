/**
 * options.js — 扩展主界面
 *
 * 两个标签页：检测与清理、收藏夹管理。
 * 所有增删改通过 chrome.bookmarks 直接写回，操作后重新读取浏览器数据渲染。
 */

'use strict';

/* ============================================================
   一、常量与全局状态
   ============================================================ */

const STORAGE_KEY = 'bookmarkScanV1';   // 上次检测结果缓存的存储键

/* 状态 → 中文名 + 颜色类，检测页和管理页共用 */
const STATUS_META = {
  pending:  { text: '待检测', cls: 'st-pending' },
  ok:       { text: '正常',   cls: 'st-ok' },
  redirect: { text: '可迁移', cls: 'st-redirect' },
  warn:     { text: '需确认', cls: 'st-warn' },
  dead:     { text: '失联',   cls: 'st-dead' },
  timeout:  { text: '超时',   cls: 'st-timeout' },
  skip:     { text: '不检测', cls: 'st-skip' },
};

/* 筛选按钮的固定文案：不读 DOM 文本，避免切换语言后拿英文当标签缓存 */
const FILTER_LABELS = {
  all: '全部',
  dead: '失联',
  timeout: '超时',
  redirect: '可迁移',
  warn: '需确认',
  ok: '正常',
  skip: '不检测',
};

const state = {
  /* ---- 检测页 ---- */
  items: [],              // [{ id, title, url, path, result }]
  rowEls: new Map(),      // id -> <tr>，用于单条结果到达后就地更新，避免整表重绘
  selected: new Set(),    // 勾选的收藏 id
  filter: 'all',          // 当前筛选
  keyword: '',            // 搜索关键词
  running: false,         // 是否正在检测
  port: null,             // 与后台的连接
  runId: null,            // 本轮检测的标识，用来丢弃上一轮的迟到结果
  runTotal: 0,
  runDone: 0,
  runItemIds: null,       // 本轮检测涉及的收藏 id 集合，用于结束后统计
  timeoutIds: [],         // 本轮判定为超时的 id，供"重测超时项"使用
  lastScanTime: 0,
  lastSignature: '',      // 上一次渲染表格时的数据指纹，用于跳过无意义的整表重绘
  checkDirty: false,      // 检测页隐藏时数据变了，切回来再画
  mutating: false,        // 正在批量写收藏夹，期间忽略浏览器自己发来的变更事件

  /* ---- 管理页 ---- */
  tree: new Map(),        // id -> 节点模型
  treeRootId: '0',
  selectedNodeId: null,
  expanded: new Set(),    // 展开的文件夹 id
};

let persistTimer = null;   // 结果写入 storage 的防抖句柄
let refreshTimer = null;   // 收藏夹变更后重绘的防抖句柄

/* ============================================================
   二、DOM 与通用工具
   ============================================================ */

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

function escapeHtml(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

let toastTimer = null;
function toast(message) {
  const el = $('#toast');
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 2200);
}

/* 截断长文本，用于批量更新弹窗里的"原地址"展示 */
function shortText(str, max) {
  const s = String(str || '');
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

/* ============================================================
   分类说明浮窗：鼠标悬停 / 键盘聚焦时显示
   ============================================================ */

/* 每个分类：判定依据 → 含义 → 建议动作，和检测引擎的判断逻辑保持一致 */
const CATEGORY_TIPS = {
  total: {
    title: '全部',
    dot: '#2f6feb',
    lines: [
      '本次从收藏夹里读到的全部书签数量，包含还没跑过检测的。',
      '点它会清空筛选，显示所有条目。',
    ],
  },
  dead: {
    title: '失联',
    dot: '#d93025',
    lines: [
      '判定：返回 404 / 410 / 400，或域名解析失败、连接被拒、服务器空响应、证书错误。',
      '含义：这些是服务器明确给出来的"没有这个页面"或"连不上"，链接本身大概率已经失效。',
      '建议：优先删除；如果是站点换了域名，点「更新」用检测到的新地址。',
    ],
  },
  timeout: {
    title: '超时',
    dot: '#2f6feb',
    lines: [
      '判定：规定时间内没有任何响应（超时），或本机网络层报错（断网、代理/VPN 失败、网络不可达）。',
      '含义：通常是本地网络到不了该站点，不代表收藏失效，常见于站点被拦截、代理未开启或网络不稳定。',
      '建议：不建议直接删除。若大量不同站点同时超时，先更换网络重新检测；也可点提示条上的按钮单独重测这批。',
    ],
  },
  redirect: {
    title: '可迁移',
    dot: '#6b46c1',
    lines: [
      '判定：能正常访问，但服务器跳转到了另一个地址（换域名、改路径、加 www 等）。',
      '含义：链接还能用，只是收藏的地址已经过时，每次打开都要多跳一次。',
      '跳到登录页 / 单点登录页的不算可迁移，会归到「需确认」，也不会给替换建议。',
      '建议：点「更新」换成跳转后的新地址；多条一起改可以用「更新选中」。',
    ],
  },
  warn: {
    title: '需确认',
    dot: '#a86700',
    lines: [
      '判定：返回 401 / 403 / 429 / 5xx，或站点拒绝跨站读取状态码。',
      '含义：多半是反爬、需要登录或服务器临时故障，手动打开通常仍可正常访问。',
      '建议：先手动打开几条确认，确实打不开再处理，也可用「重新检测选中」复检。',
    ],
  },
  ok: {
    title: '正常',
    dot: '#1a7f37',
    lines: [
      '判定：HTTP 2xx / 3xx，并且地址没有发生跳转。',
      '含义：收藏的地址本身可用，不需要处理。',
      '建议：保持原样即可。',
    ],
  },
  skip: {
    title: '不检测',
    dot: '#5c6470',
    lines: [
      '判定：chrome://、edge://、file://、javascript: 这类非网页地址，或格式无法解析。',
      '含义：不是能联网请求的网址，所以不参与探活，也不给判断结论。',
      '建议：保留即可，它们本来就不存在"打不开"的问题。',
    ],
  },
  pending: {
    title: '待检测',
    dot: '#6b7280',
    lines: [
      '还没跑过检测，或者上次检测中途被停止了。',
      '点「开始检测」或「重新检测选中」即可补上结论。',
    ],
  },
};

/* 单例浮窗：一个 DOM 元素复用，按锚点位置自动摆放在上方或下方 */
const Tooltip = (() => {
  let el = null;
  let current = null;
  let showTimer = null;
  let hideTimer = null;

  function ensureEl() {
    if (el) return el;
    el = document.createElement('div');
    el.className = 'tip';
    document.body.appendChild(el);
    return el;
  }

  function place(anchor) {
    const rect = anchor.getBoundingClientRect();
    const box = el.getBoundingClientRect();
    const gap = 10;

    // 默认放上方；上方放不下就翻到下方
    let top = rect.top - box.height - gap;
    if (top < 8) top = rect.bottom + gap;

    // 水平居中，并夹在视口内，避免贴边被裁
    let left = rect.left + rect.width / 2 - box.width / 2;
    left = Math.max(8, Math.min(left, window.innerWidth - box.width - 8));

    // 顶部放不下、底部也放不下时，退化为贴着视口上沿
    top = Math.max(8, Math.min(top, window.innerHeight - box.height - 8));

    el.style.top = `${Math.round(top)}px`;
    el.style.left = `${Math.round(left)}px`;
  }

  function render(key) {
    const data = CATEGORY_TIPS[key];
    if (!data) return false;

    el.innerHTML = `
      <div class="tip-title">
        <span class="tip-dot" style="background:${data.dot}"></span>${escapeHtml(data.title)}
      </div>
      ${data.lines.map((line) => `<p>${escapeHtml(line)}</p>`).join('')}`;
    return true;
  }

  function show(anchor) {
    const key = anchor.dataset.tip;
    ensureEl();
    if (!render(key)) return;

    el.style.display = 'block';
    el.classList.remove('show');
    void el.offsetWidth;        // 强制重排，让淡入过渡真正生效
    place(anchor);
    el.classList.add('show');
  }

  function hide() {
    if (!el || el.style.display === 'none') return;
    el.classList.remove('show');
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => { if (el) el.style.display = 'none'; }, 140);
  }

  function scheduleShow(anchor) {
    clearTimeout(showTimer);
    clearTimeout(hideTimer);
    showTimer = setTimeout(() => {
      if (current === anchor) show(anchor);
    }, 110);   // 轻微延迟，快速划过时不闪
  }

  /* 统计区被整体重绘后，原来的锚点元素已经不在 DOM 里，必须主动收起浮窗 */
  function reset() {
    current = null;
    clearTimeout(showTimer);
    hide();
  }

  function bind() {
    // 鼠标
    document.addEventListener('mouseover', (e) => {
      const anchor = e.target.closest && e.target.closest('[data-tip]');
      if (!anchor || anchor === current) return;
      current = anchor;
      scheduleShow(anchor);
    });

    document.addEventListener('mouseout', (e) => {
      const anchor = e.target.closest && e.target.closest('[data-tip]');
      if (!anchor) return;
      if (e.relatedTarget && anchor.contains(e.relatedTarget)) return;   // 还在元素内部移动
      if (anchor === current) {
        current = null;
        clearTimeout(showTimer);
        hide();
      }
    });

    // 键盘：Tab 聚焦也能看到说明
    document.addEventListener('focusin', (e) => {
      const anchor = e.target.closest && e.target.closest('[data-tip]');
      if (!anchor) return;
      current = anchor;
      show(anchor);
    });

    document.addEventListener('focusout', () => {
      current = null;
      hide();
    });

    // 滚动（表格内部滚动也算）、改窗口大小、点击时收起，避免浮窗"粘"在屏幕上
    window.addEventListener('scroll', () => { current = null; hide(); }, true);
    window.addEventListener('resize', () => { current = null; hide(); });
    document.addEventListener('click', () => { current = null; hide(); }, true);
  }

  return { bind, hide, reset };
})();

/* 通用弹窗：返回 Promise，确定时 resolve 字段值对象，取消时 resolve null */
function openDialog({ title, fields = [], submitText = '确定', danger = false, onSubmit }) {
  return new Promise((resolve) => {
    const mask = $('#dialog-mask');
    const box = mask.querySelector('.dialog');

    box.innerHTML = `
      <h3>${escapeHtml(title)}</h3>
      <form class="dialog-form" novalidate>
        ${fields.map((f) => {
          const common = `name="${escapeHtml(f.name)}"`;
          const fieldHtml = f.type === 'select'
            ? `<select ${common}>${(f.options || []).map((o) =>
                `<option value="${escapeHtml(o.value)}"${String(o.value) === String(f.value) ? ' selected' : ''}>${escapeHtml(o.label)}</option>`
              ).join('')}</select>`
            : `<input ${common} type="text" value="${escapeHtml(f.value || '')}" placeholder="${escapeHtml(f.placeholder || '')}">`;
          return `
            <label class="field">
              <span>${escapeHtml(f.label)}</span>
              ${fieldHtml}
              ${f.hint ? `<em class="hint">${escapeHtml(f.hint)}</em>` : ''}
            </label>`;
        }).join('')}
        <p class="dialog-error" hidden></p>
        <div class="dialog-actions">
          <button type="button" class="btn" data-act="cancel">取消</button>
          <button type="submit" class="btn ${danger ? 'danger' : 'primary'}">${escapeHtml(submitText)}</button>
        </div>
      </form>`;

    mask.hidden = false;

    const form = box.querySelector('form');
    const errEl = box.querySelector('.dialog-error');

    const close = (value) => {
      mask.hidden = true;
      mask.onclick = null;
      document.removeEventListener('keydown', onKey);
      resolve(value);
    };

    const onKey = (e) => { if (e.key === 'Escape') close(null); };
    document.addEventListener('keydown', onKey);

    mask.onclick = (e) => { if (e.target === mask) close(null); };
    form.querySelector('[data-act=cancel]').onclick = () => close(null);

    form.onsubmit = async (e) => {
      e.preventDefault();
      const values = {};
      new FormData(form).forEach((v, k) => { values[k] = String(v).trim(); });

      try {
        const res = await onSubmit(values);
        if (res === false) return;   // 校验未通过，保持弹窗打开
        close(values);
      } catch (err) {
        errEl.hidden = false;
        errEl.textContent = (err && err.message) || String(err);
      }
    };

    const first = form.querySelector('input, select');
    if (first) {
      first.focus();
      if (typeof first.select === 'function') first.select();
    }
  });
}

/* ============================================================
   三、收藏夹树模型（两个页面共用）
   ============================================================ */

/* 从浏览器读取整棵树，转成扁平 Map：id -> { id, parentId, title, url, children, index } */
async function loadTreeModel() {
  const roots = await chrome.bookmarks.getTree();
  const map = new Map();

  const walk = (node, parentId) => {
    map.set(node.id, {
      id: node.id,
      parentId,
      title: node.title || '',
      url: node.url || '',
      children: (node.children || []).map((c) => c.id),
      index: 0,
    });
    (node.children || []).forEach((child) => walk(child, node.id));
  };

  walk(roots[0], null);

  // 补上同级顺序，便于上移/下移和拖动时算位置
  map.forEach((node) => {
    node.children.forEach((cid, i) => {
      const child = map.get(cid);
      if (child) child.index = i;
    });
  });

  state.tree = map;
  computeFolderCounts();   // 每个文件夹的书签总数算一次，渲染时直接取，避免每次递归
  return map;
}

/* 自底向上统计每个文件夹下的书签总数，结果缓存在 node.count 上 */
function computeFolderCounts() {
  const memo = new Map();

  const count = (id) => {
    if (memo.has(id)) return memo.get(id);
    const node = state.tree.get(id);
    if (!node) return 0;

    let n = 0;
    node.children.forEach((cid) => {
      const child = state.tree.get(cid);
      if (!child) return;
      n += child.url ? 1 : count(cid);
    });

    memo.set(id, n);
    return n;
  };

  state.tree.forEach((node) => {
    if (!node.url) node.count = count(node.id);
  });
}

/* 把整棵树摊平成书签列表，带上"所在文件夹"路径 */
function flattenBookmarks() {
  const out = [];

  const walk = (id, pathArr) => {
    const node = state.tree.get(id);
    if (!node) return;

    node.children.forEach((cid) => {
      const child = state.tree.get(cid);
      if (!child) return;

      if (child.url) {
        out.push({
          id: child.id,
          title: child.title || '(无标题)',
          url: child.url,
          path: pathArr.join(' / ') || '收藏夹',
        });
      } else {
        walk(cid, pathArr.concat(child.title || '(未命名文件夹)'));
      }
    });
  };

  walk(state.treeRootId, []);
  return out;
}

/* 统计文件夹下的书签总数（优先用 loadTreeModel 预先算好的缓存） */
function countDescendants(node) {
  if (!node) return 0;
  if (typeof node.count === 'number') return node.count;

  let n = 0;
  (node.children || []).forEach((cid) => {
    const child = state.tree.get(cid);
    if (!child) return;
    if (child.url) n += 1;
    else n += countDescendants(child);
  });
  return n;
}

/* 判断 a 是否是 b 的祖先（防止把文件夹拖进自己的子孙里） */
function isAncestor(aId, bId) {
  let cur = state.tree.get(bId);
  while (cur && cur.parentId) {
    if (cur.parentId === aId) return true;
    cur = state.tree.get(cur.parentId);
  }
  return false;
}

/* ============================================================
   四、初始化
   ============================================================ */

document.addEventListener('DOMContentLoaded', init);

async function init() {
  bindTabs();
  bindCheckTab();
  bindManageTab();
  bindLanguage();              // 语言切换后重画带变量的文案
  Tooltip.bind();              // 分类说明浮窗

  await scanBookmarks();       // 读收藏夹 + 恢复上次检测结果
  renderTree();                // 管理页首屏

  bindBookmarkEvents();        // 监听其他途径（浏览器原生收藏夹、同步）带来的变化
}

/* 语言切换后，进度、统计、表格里的数字文案要按新语言重建一次 */
function bindLanguage() {
  document.addEventListener('i18n:change', () => {
    Tooltip.reset();
    updateProgress();
    updateStats();
    updateBatchBar();
    if (!state.items.length) $('#empty-tip').textContent = '收藏夹里还没有任何书签';
    if (state.items.length) renderCheckTable();
    if (state.tree.size) renderTree();
    if (!$('#run-hint').hidden) diagnoseTimeouts();
  });
}

function bindTabs() {
  $$('.tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      $$('.tab').forEach((b) => b.classList.toggle('active', b === btn));

      const isCheck = btn.dataset.tab === 'check';
      $('#panel-check').hidden = !isCheck;
      $('#panel-manage').hidden = isCheck;

      // 切到检测页：管理期间数据如果变过，这里补画一次
      if (isCheck) {
        if (state.checkDirty) {
          state.checkDirty = false;
          renderCheckTable();
          updateStats();
        }
        return;
      }

      // 切回管理页时重绘一次，保证是最新状态
      renderTree();
    });
  });
}

/* ============================================================
   五、检测与清理
   ============================================================ */

/* 读取收藏夹，并尽量复用上次的检测结果（只复用"地址没变"的条目） */
async function scanBookmarks() {
  const stored = await chrome.storage.local.get(STORAGE_KEY);
  const saved = (stored && stored[STORAGE_KEY]) || { time: 0, results: {} };
  const savedResults = saved.results || {};

  await loadTreeModel();

  const prev = new Map(state.items.map((it) => [it.id, it]));
  const flat = flattenBookmarks();

  state.items = flat.map((node) => {
    const old = prev.get(node.id);
    let result = null;

    if (old && old.url === node.url && old.result) result = old.result;
    if (!result) result = savedResults[`${node.id}|${node.url}`] || null;

    return Object.assign({}, node, { result: result || { status: 'pending' } });
  });

  state.lastScanTime = saved.time || 0;
  state.selected.clear();

  renderCheckTable();
  updateStats();
  updateBatchBar();
  updateProgress();

  if (state.lastScanTime) {
    $('#progress-text').textContent = I18N.t('上次检测：{time}', { time: I18N.fmtTime(state.lastScanTime) });
  }
}

/* 整表渲染 */
function renderCheckTable() {
  const tbody = $('#tbody');
  tbody.innerHTML = '';
  state.rowEls.clear();

  const frag = document.createDocumentFragment();
  for (const item of state.items) {
    const tr = buildRow(item);
    state.rowEls.set(item.id, tr);
    frag.appendChild(tr);
  }
  tbody.appendChild(frag);

  $('#empty-tip').hidden = state.items.length > 0;
  if (!state.items.length) {
    $('#empty-tip').textContent = '收藏夹里还没有任何书签';
  }

  state.lastSignature = itemsSignature(state.items);   // 记录本次渲染的数据指纹
  applyFilter();
}

/* 数据指纹：位置 / id / 地址 / 标题 / 文件夹任意一项变化都要重建表格（排序也会变） */
function itemsSignature(list) {
  let s = '';
  list.forEach((it, i) => {
    s += `${i}\u0001${it.id}\u0001${it.url}\u0001${it.title}\u0001${it.path}\n`;
  });
  return s;
}

/* 构造一行 */
function buildRow(item) {
  const tr = document.createElement('tr');
  tr.dataset.id = item.id;

  tr.innerHTML = `
    <td class="col-chk"><input type="checkbox" class="row-chk"></td>
    <td class="col-st"><span class="badge"></span><div class="reason"></div></td>
    <td class="col-title"><div class="title-text" data-no-i18n></div></td>
    <td class="col-url"><a class="url-link" data-no-i18n target="_blank" rel="noreferrer"></a></td>
    <td class="col-path"><span class="path-text"></span></td>
    <td class="col-ops">
      <button class="btn mini" data-act="open">打开</button>
      <button class="btn mini" data-act="update">更新</button>
      <button class="btn mini danger" data-act="delete">删除</button>
    </td>`;

  fillRow(tr, item);
  return tr;
}

/* 把一条数据写进行内元素（初次渲染和检测结果到达时都调用它） */
function fillRow(tr, item) {
  const status = (item.result && item.result.status) || 'pending';
  const meta = STATUS_META[status] || STATUS_META.pending;

  tr.className = `row-${status}`;

  const badge = tr.querySelector('.badge');
  badge.textContent = meta.text;
  badge.className = `badge ${meta.cls}`;

  tr.querySelector('.reason').textContent = (item.result && item.result.reason) || '';
  tr.querySelector('.title-text').textContent = item.title || '(无标题)';
  tr.querySelector('.path-text').textContent = item.path;

  const link = tr.querySelector('.url-link');
  link.href = item.url;
  link.textContent = item.url;
  link.title = item.url;

  // 失效 / 可迁移项把「更新」设为主按钮
  const upd = tr.querySelector('[data-act=update]');
  upd.classList.toggle('primary', status === 'dead' || status === 'redirect');
  upd.textContent = item.result && item.result.suggestion ? '更新地址' : '更新';

  tr.querySelector('.row-chk').checked = state.selected.has(item.id);
}

function updateRow(item) {
  const tr = state.rowEls.get(item.id);
  if (tr) fillRow(tr, item);
}

/* 该行是否命中当前筛选条件 */
function matchFilter(item) {
  const status = (item.result && item.result.status) || 'pending';

  if (state.filter !== 'all' && status !== state.filter) return false;

  if (state.keyword) {
    const k = state.keyword.toLowerCase();
    const hay = `${item.title} ${item.url} ${item.path}`.toLowerCase();
    if (!hay.includes(k)) return false;
  }
  return true;
}

function applyFilter() {
  for (const item of state.items) {
    const tr = state.rowEls.get(item.id);
    if (tr) tr.hidden = !matchFilter(item);
  }
}

function updateStats() {
  const counts = { pending: 0, ok: 0, redirect: 0, warn: 0, dead: 0, timeout: 0, skip: 0 };
  for (const item of state.items) {
    const s = (item.result && item.result.status) || 'pending';
    counts[s] = (counts[s] || 0) + 1;
  }

  const total = state.items.length;

  // 下面要整体重建统计区，先把可能存在的浮窗收起来，避免它挂在一个已被移除的元素上
  Tooltip.reset();

  // data-tip 对应 CATEGORY_TIPS 里的键，鼠标悬停 / Tab 聚焦时显示说明浮窗
  $('#stats').innerHTML = `
    <span class="stat" data-tip="total" tabindex="0">共 <b>${total}</b> 项</span>
    <span class="stat s-dead" data-tip="dead" tabindex="0">失联 <b>${counts.dead}</b></span>
    <span class="stat s-timeout" data-tip="timeout" tabindex="0">超时 <b>${counts.timeout}</b></span>
    <span class="stat s-redirect" data-tip="redirect" tabindex="0">可迁移 <b>${counts.redirect}</b></span>
    <span class="stat s-warn" data-tip="warn" tabindex="0">需确认 <b>${counts.warn}</b></span>
    <span class="stat s-ok" data-tip="ok" tabindex="0">正常 <b>${counts.ok}</b></span>
    <span class="stat s-skip" data-tip="skip" tabindex="0">不检测 <b>${counts.skip}</b></span>
    ${counts.pending ? `<span class="stat" data-tip="pending" tabindex="0">待检测 <b>${counts.pending}</b></span>` : ''}`;

  // 筛选按钮挂同一套说明（筛选值 all 对应"全部"）
  $$('#filters .chip').forEach((chip) => {
    const f = chip.dataset.filter;
    const n = f === 'all' ? total : (counts[f] || 0);
    const label = FILTER_LABELS[f] || chip.dataset.label || '';
    chip.dataset.label = label;
    chip.dataset.tip = f === 'all' ? 'total' : f;
    chip.innerHTML = `${escapeHtml(label)}<span class="cnt">${n}</span>`;
  });
}

function updateProgress() {
  const total = state.runTotal || 0;
  const done = state.runDone || 0;
  const pct = total ? Math.round((done / total) * 100) : 0;

  $('#progress-bar').style.width = `${pct}%`;

  if (state.running) {
    $('#progress-text').textContent = I18N.t('检测中… {done} / {total}（{pct}%）', { done, total, pct });
  } else if (total && done >= total) {
    $('#progress-text').textContent = I18N.t('检测完成：{done} / {total} 项', { done, total });
  } else if (state.lastScanTime) {
    $('#progress-text').textContent = I18N.t('上次检测：{time}', { time: I18N.fmtTime(state.lastScanTime) });
  }
}

function updateBatchBar() {
  $('#sel-count').textContent = I18N.t('已选 {n} 项', { n: state.selected.size });
  $('#btn-del').disabled = state.selected.size === 0;
  $('#btn-recheck').disabled = state.selected.size === 0;
  $('#btn-open').disabled = state.selected.size === 0;
  $('#btn-update-batch').disabled = state.selected.size === 0;

  // 全选框状态：当前可见行全被选中才算选中
  const visible = state.items.filter(matchFilter);
  const allChecked = visible.length > 0 && visible.every((it) => state.selected.has(it.id));
  $('#chk-all').checked = allChecked;
  $('#chk-all').indeterminate = !allChecked && visible.some((it) => state.selected.has(it.id));
}

function updateRunUI() {
  $('#btn-run').disabled = state.running;
  $('#btn-stop').disabled = !state.running;
  $('#btn-scan').disabled = state.running;
  $('#sel-concurrency').disabled = state.running;
  $('#sel-timeout').disabled = state.running;
}

/* 检测过程中频繁到达的结果，合并成一次界面刷新（节流 200ms），避免卡顿 */
let uiRefreshTimer = null;
function scheduleUiRefresh() {
  if (uiRefreshTimer) return;
  uiRefreshTimer = setTimeout(() => {
    uiRefreshTimer = null;
    updateProgress();
    updateStats();
    updateBatchBar();
  }, 200);
}

/* 事件绑定（委托到 tbody，708 行也只需要一个监听器） */
function bindCheckTab() {
  $('#btn-scan').addEventListener('click', async () => {
    await scanBookmarks();
    toast(I18N.t('已读取 {n} 个收藏', { n: state.items.length }));
  });

  $('#btn-run').addEventListener('click', () => {
    const { list, scope } = pickRunTargets();
    if (!list.length) { toast('当前范围内没有可检测的条目'); return; }
    if (startRun(list)) {
      toast(I18N.t('开始检测{scope}：{n} 项', { scope: I18N.tr(scope), n: list.length }));
    }
  });

  $('#btn-stop').addEventListener('click', () => {
    if (state.port) {
      try { state.port.postMessage({ type: 'stop' }); } catch (_) { /* 忽略 */ }
    }
    // 清掉 runId：这一轮剩下的迟到结果全部丢弃，避免和下一次检测混在一起
    state.runId = null;
    state.running = false;
    updateRunUI();
    updateProgress();
    toast('已停止检测');
  });

  $('#inp-keyword').addEventListener('input', (e) => {
    state.keyword = e.target.value.trim();
    applyFilter();
    updateBatchBar();
  });

  $('#filters').addEventListener('click', (e) => {
    const chip = e.target.closest('.chip');
    if (!chip) return;
    state.filter = chip.dataset.filter;
    $$('#filters .chip').forEach((c) => c.classList.toggle('active', c === chip));
    applyFilter();
    updateBatchBar();
  });

  $('#chk-all').addEventListener('change', (e) => {
    const visible = state.items.filter(matchFilter);
    if (e.target.checked) visible.forEach((it) => state.selected.add(it.id));
    else visible.forEach((it) => state.selected.delete(it.id));

    visible.forEach((it) => {
      const tr = state.rowEls.get(it.id);
      if (tr) tr.querySelector('.row-chk').checked = e.target.checked;
    });
    updateBatchBar();
  });

  $('#btn-del').addEventListener('click', async () => {
    const list = state.items.filter((it) => state.selected.has(it.id));
    await deleteItems(list);
  });

  $('#btn-recheck').addEventListener('click', () => {
    const list = state.items.filter((it) => state.selected.has(it.id));
    if (!list.length) { toast('请先勾选要重新检测的条目'); return; }
    startRun(list);
  });

  $('#btn-open').addEventListener('click', () => {
    const list = state.items.filter((it) => state.selected.has(it.id));
    if (!list.length) return;
    if (list.length > 8 && !confirm(I18N.t('将打开 {n} 个标签页，确定吗？', { n: list.length }))) return;
    list.forEach((it) => chrome.tabs.create({ url: it.url, active: false }));
  });

  $('#btn-update-batch').addEventListener('click', batchUpdateSelected);

  $('#btn-export').addEventListener('click', exportCsv);

  // 超时归因提示条上的"重测这批"
  $('#run-hint').addEventListener('click', (e) => {
    if (e.target.closest('button[data-act="recheck-timeout"]')) recheckTimeouts();
  });

  // 行内按钮
  $('#tbody').addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-act]');
    const tr = e.target.closest('tr[data-id]');
    if (!btn || !tr) return;

    const item = state.items.find((it) => it.id === tr.dataset.id);
    if (!item) return;

    const act = btn.dataset.act;
    if (act === 'open') chrome.tabs.create({ url: item.url });
    else if (act === 'update') await updateItem(item);
    else if (act === 'delete') await deleteItems([item]);
  });

  // 行内勾选
  $('#tbody').addEventListener('change', (e) => {
    if (!e.target.classList.contains('row-chk')) return;
    const id = e.target.closest('tr').dataset.id;
    if (e.target.checked) state.selected.add(id);
    else state.selected.delete(id);
    updateBatchBar();
  });

  updateRunUI();
}

/* 决定这次检测谁：有勾选就测勾选的；有筛选就测当前筛选结果；否则全量 */
function pickRunTargets() {
  const selected = state.items.filter((it) => state.selected.has(it.id));
  if (selected.length) return { list: selected, scope: '已选' };

  if (state.filter !== 'all' || state.keyword) {
    return { list: state.items.filter(matchFilter), scope: '当前筛选' };
  }

  return { list: state.items, scope: '全部收藏' };
}

/* 启动检测：建立与 Service Worker 的长连接 */
function startRun(items) {
  if (state.running) { toast('检测正在进行中，需要重新检测请先点停止'); return false; }

  items = items.filter((it) => it.url);
  if (!items.length) { toast('没有可检测的条目'); return false; }

  // 先把这批条目重置为待检测
  items.forEach((it) => {
    it.result = { status: 'pending' };
    updateRow(it);
  });

  state.runTotal = items.length;
  state.runDone = 0;
  state.runItemIds = new Set(items.map((it) => it.id));   // 记下本轮范围，结束后按它统计
  state.timeoutIds = [];
  $('#run-hint').hidden = true;    // 上一轮的提示条先收掉
  state.running = true;
  state.runId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  updateRunUI();
  updateStats();
  updateProgress();

  // 老连接先断掉，避免端口和旧任务堆积（后台会因为断开而中止旧任务）
  if (state.port) {
    try { state.port.disconnect(); } catch (_) { /* 忽略 */ }
    state.port = null;
  }

  const port = chrome.runtime.connect({ name: 'checker' });
  state.port = port;

  port.onMessage.addListener(onWorkerMessage);
  port.onDisconnect.addListener(() => {
    // 只处理"当前连接"的断开；被新一轮替换掉的旧连接断开时不要改状态
    if (state.port !== port) return;
    state.running = false;
    updateRunUI();
    updateProgress();
  });

  port.postMessage({
    type: 'start',
    runId: state.runId,
    items: items.map((it) => ({ id: it.id, url: it.url })),
    options: {
      concurrency: Number($('#sel-concurrency').value),
      timeout: Number($('#sel-timeout').value) * 1000,
    },
  });

  return true;
}

function onWorkerMessage(msg) {
  if (!msg || !msg.type) return;

  // 只认本轮的结果：停止后迟到的、或者被新一轮抢占的旧任务，一律忽略
  if (state.runId && msg.runId && msg.runId !== state.runId) return;
  if (!state.runId) return;

  if (msg.type === 'result') {
    const item = state.items.find((it) => it.id === msg.id);
    if (item) {
      item.result = msg.result;
      updateRow(item);
    }

    state.runDone = msg.done;

    // 结果可能让某些行"进入/离开"当前筛选，这里只重算这一行，避免整表重排
    if (item) {
      const tr = state.rowEls.get(item.id);
      if (tr) tr.hidden = !matchFilter(item);
    }

    // 统计条、进度条合并节流刷新，708 条结果也不会把界面卡住
    scheduleUiRefresh();
    persistSoon();
    return;
  }

  if (msg.type === 'done') {
    state.running = false;
    state.runDone = msg.done;
    state.runTotal = msg.total || state.runTotal;
    if (!msg.aborted) state.lastScanTime = Date.now();   // 中途停下的不算一次完整体检
    state.runId = null;
    updateRunUI();
    updateProgress();
    updateStats();
    persistSoon();

    const counts = state.items.reduce((acc, it) => {
      const s = (it.result && it.result.status) || 'pending';
      acc[s] = (acc[s] || 0) + 1;
      return acc;
    }, {});

    toast(msg.aborted
      ? I18N.t('已中止：完成 {done} / {total} 项', { done: msg.done, total: msg.total })
      : I18N.t('检测完成：失联 {dead} 项、超时 {timeout} 项、需确认 {warn} 项、可迁移 {redirect} 项', {
        dead: counts.dead || 0,
        timeout: counts.timeout || 0,
        warn: counts.warn || 0,
        redirect: counts.redirect || 0,
      }));

    // 结束后看一眼"超时"的分布，判断是本轮网络问题还是真失效
    if (!msg.aborted) diagnoseTimeouts();
    else $('#run-hint').hidden = true;
    return;
  }

  if (msg.type === 'error') {
    state.running = false;
    updateRunUI();
    toast(msg.message || '检测出错');
  }
}

/* ============================================================
   超时归因
   判据：超时项是否分散在大量不同域名上。分散视为网络问题，集中视为站点问题。
   ============================================================ */
const HINT_MIN_TIMEOUTS = 5;   // 少于该数量不提示
const HINT_MIN_HOSTS = 5;      // 至少涉及这么多个不同站点
const HINT_MIN_RATIO = 0.1;    // 且占本轮已测比例不低于 10%

function hostKeyOf(url) {
  try { return new URL(url).host.toLowerCase(); } catch (_) { return ''; }
}

/* 检测结束后调用：符合"网络问题"特征时显示提示条 */
function diagnoseTimeouts() {
  const bar = $('#run-hint');
  const ids = state.runItemIds;
  const runItems = ids ? state.items.filter((it) => ids.has(it.id)) : state.items;

  const timed = runItems.filter((it) => it.result && it.result.status === 'timeout');
  const hosts = new Set(timed.map((it) => hostKeyOf(it.url)).filter(Boolean));

  const looksLikeNetwork =
    timed.length >= HINT_MIN_TIMEOUTS
    && hosts.size >= HINT_MIN_HOSTS
    && timed.length / Math.max(1, runItems.length) >= HINT_MIN_RATIO;

  if (!looksLikeNetwork) {
    bar.hidden = true;
    return;
  }

  const pct = Math.round((timed.length / Math.max(1, runItems.length)) * 100);
  bar.innerHTML = `
    <span class="hint-text">${escapeHtml(I18N.t(
      '本次 {n} 条超时，分散在 {h} 个不同站点，占已测的 {p}%。这种分布更像本地网络 / 代理问题，而不是收藏失效。',
      { n: timed.length, h: hosts.size, p: pct },
    ))}</span>
    <button class="btn small" data-act="recheck-timeout">${escapeHtml(I18N.t('重测这 {n} 项（20 秒）', { n: timed.length }))}</button>`;
  bar.hidden = false;

  state.timeoutIds = timed.map((it) => it.id);
}

/* 提示条上的按钮：用更长的超时把超时项再跑一遍 */
function recheckTimeouts() {
  const ids = state.timeoutIds || [];
  const list = state.items.filter((it) => ids.includes(it.id));
  if (!list.length) { toast('没有需要重测的超时项'); return; }

  $('#sel-timeout').value = '20';   // 放宽超时，给慢站点一次机会
  $('#run-hint').hidden = true;
  startRun(list);
  toast(I18N.t('正在用 20 秒超时重测 {n} 项', { n: list.length }));
}

/* 更新地址（弹窗里可同时改标题和网址） */
async function updateItem(item) {
  // 弹窗打开期间数据可能被刷新过，按 id 取最新对象，避免改到旧引用
  item = state.items.find((it) => it.id === item.id) || item;

  const suggestion = (item.result && item.result.suggestion) || '';

  const values = await openDialog({
    title: '更新地址信息',
    submitText: '保存',
    fields: [
      { name: 'title', label: '标题', value: item.title, placeholder: '收藏显示的名称' },
      {
        name: 'url',
        label: '网址',
        value: suggestion || item.url,
        placeholder: 'https://',
        hint: suggestion ? I18N.t('检测到可用地址：{url}', { url: suggestion }) : '',
      },
    ],
    onSubmit: (v) => {
      if (!v.title) throw new Error('标题不能为空');
      if (!/^[a-z][a-z0-9+.-]*:/i.test(v.url)) throw new Error('网址需要带协议，例如 https://example.com');
    },
  });

  if (!values) return;

  state.mutating = true;
  try {
    await chrome.bookmarks.update(item.id, { title: values.title, url: values.url });
  } catch (err) {
    toast(`更新失败：${(err && err.message) || err}`);
    return;
  } finally {
    state.mutating = false;
  }

  const node = state.tree.get(item.id);
  if (node) {
    node.title = values.title;
    node.url = values.url;
  }

  item.title = values.title;
  item.url = values.url;
  item.result = { status: 'ok', reason: '地址已更新，建议重新检测确认' };
  updateRow(item);
  updateStats();
  applyFilter();
  persistSoon();
  toast('已更新收藏');
}

/* ---------------- 批量更新地址 ---------------- */

/* 入口：把勾选的条目送去弹窗，确认后逐条写回 */
async function batchUpdateSelected() {
  const list = state.items.filter((it) => state.selected.has(it.id));
  if (!list.length) { toast('请先勾选要更新的条目'); return; }

  // 有建议地址的默认勾选并填入；没有的预填原地址、默认不勾，让用户自己决定
  const rows = list.map((it) => {
    const sug = (it.result && it.result.suggestion) || '';
    return { item: it, sug, checked: Boolean(sug), value: sug || it.url };
  });

  const picked = await openBatchUpdateDialog(rows);
  if (!picked) return;

  await applyBatchUpdate(picked);
}

/* 批量更新弹窗：每行可勾选、可直接改新地址 */
function openBatchUpdateDialog(rows) {
  return new Promise((resolve) => {
    const mask = $('#dialog-mask');
    const box = mask.querySelector('.dialog');
    box.classList.add('wide');

    const sugCount = rows.filter((r) => r.sug).length;

    box.innerHTML = `
      <h3>批量更新地址信息</h3>
      <p class="dialog-note">
        ${escapeHtml(I18N.t('勾选需要更新的条目，右侧的新地址可以直接改。'))}<br>
        ${escapeHtml(I18N.t('本次共 {n} 项，其中 {m} 项检测到了新地址（已自动勾选并填入）。', { n: rows.length, m: sugCount }))}
      </p>
      <div class="batch-tools">
        <label class="chk"><input type="checkbox" id="batch-all"> 全选</label>
        <button type="button" class="btn mini" data-act="fill-sug">全部填入建议地址</button>
        <span class="muted" id="batch-count"></span>
      </div>
      <div class="batch-list" id="batch-list">
        ${rows.map((r, i) => `
          <div class="batch-row">
            <input type="checkbox" class="batch-chk" data-i="${i}" ${r.checked ? 'checked' : ''}>
            <div class="batch-main">
              <div class="batch-title">
                <span class="batch-name" data-no-i18n>${escapeHtml(r.item.title)}</span>
                ${r.sug ? '' : '<span class="batch-tag">无建议地址</span>'}
              </div>
              <div class="batch-urls">
                <span class="batch-old" data-no-i18n title="${escapeHtml(r.item.url)}">${escapeHtml(shortText(r.item.url, 56))}</span>
                <span class="batch-arrow">→</span>
                <input type="text" class="batch-new" data-i="${i}" value="${escapeHtml(r.value)}" placeholder="https://">
              </div>
            </div>
          </div>`).join('')}
      </div>
      <p class="dialog-error" hidden></p>
      <div class="dialog-actions">
        <button type="button" class="btn" data-act="cancel">取消</button>
        <button type="button" class="btn primary" data-act="apply">更新选中项</button>
      </div>`;

    mask.hidden = false;

    const errEl = box.querySelector('.dialog-error');
    const listEl = box.querySelector('#batch-list');
    const countEl = box.querySelector('#batch-count');
    const allChk = box.querySelector('#batch-all');

    const chks = () => Array.from(box.querySelectorAll('.batch-chk'));
    const inputs = () => Array.from(box.querySelectorAll('.batch-new'));

    const refreshCount = () => {
      const n = chks().filter((c) => c.checked).length;
      countEl.textContent = I18N.t('已勾选 {n} / {m} 项', { n, m: rows.length });
      allChk.checked = n > 0 && n === rows.length;
      allChk.indeterminate = n > 0 && n < rows.length;
    };

    const close = (value) => {
      mask.hidden = true;
      box.classList.remove('wide');
      mask.onclick = null;
      document.removeEventListener('keydown', onKey);
      resolve(value);
    };

    const onKey = (e) => { if (e.key === 'Escape') close(null); };
    document.addEventListener('keydown', onKey);
    mask.onclick = (e) => { if (e.target === mask) close(null); };

    // 点击行内空白 = 切换勾选；点输入框不切换
    listEl.addEventListener('click', (e) => {
      if (e.target.matches('input')) return;
      const row = e.target.closest('.batch-row');
      if (!row) return;
      const chk = row.querySelector('.batch-chk');
      chk.checked = !chk.checked;
      refreshCount();
    });

    listEl.addEventListener('change', (e) => {
      if (e.target.classList.contains('batch-chk')) refreshCount();
    });

    allChk.addEventListener('change', () => {
      chks().forEach((c) => { c.checked = allChk.checked; });
      refreshCount();
    });

    box.querySelector('[data-act=fill-sug]').addEventListener('click', () => {
      rows.forEach((r, i) => {
        if (!r.sug) return;
        inputs()[i].value = r.sug;
        chks()[i].checked = true;
      });
      refreshCount();
    });

    box.querySelector('[data-act=cancel]').addEventListener('click', () => close(null));

    box.querySelector('[data-act=apply]').addEventListener('click', () => {
      errEl.hidden = true;

      const picked = [];
      let invalid = false;

      chks().forEach((chk, i) => {
        if (!chk.checked) return;

        const url = inputs()[i].value.trim();
        if (!/^[a-z][a-z0-9+.-]*:/i.test(url)) {
          errEl.hidden = false;
          errEl.textContent = I18N.t('第 {n} 条的新地址格式不对，需要带 protocol（如 https://）', { n: i + 1 });
          invalid = true;
          return;
        }
        if (url === rows[i].item.url) return;   // 地址没变，不用写
        picked.push({ item: rows[i].item, url });
      });

      if (invalid) return;

      if (!picked.length) {
        errEl.hidden = false;
        errEl.textContent = '没有需要更新的条目（勾选项的地址和原来一样）';
        return;
      }

      close(picked);
    });

    refreshCount();
  });
}

/* 执行批量更新（单条失败不影响其它条目） */
async function applyBatchUpdate(picked) {
  let ok = 0;
  let fail = 0;
  const failNames = [];

  // 批量写期间先屏蔽浏览器自己抛来的变更事件，避免每写一条就整表重绘
  state.mutating = true;
  try {
    for (const entry of picked) {
      // 弹窗打开期间数据可能已被刷新，按 id 取当前对象后再写入
      const item = state.items.find((it) => it.id === entry.item.id) || entry.item;

      try {
        await chrome.bookmarks.update(item.id, { url: entry.url });

        const node = state.tree.get(item.id);
        if (node) node.url = entry.url;

        item.url = entry.url;
        item.result = { status: 'ok', reason: '地址已批量更新，建议再检测一次确认' };
        updateRow(item);
        ok += 1;
      } catch (err) {
        fail += 1;
        failNames.push(item.title);
      }
    }
  } finally {
    state.mutating = false;
  }

  updateStats();
  applyFilter();
  updateBatchBar();
  persistSoon();

  toast(fail
    ? I18N.t('已更新 {n} 项，{m} 项失败：{names}', {
      n: ok,
      m: fail,
      names: failNames.slice(0, 3).join(I18N.lang === 'en' ? ', ' : '、'),
    })
    : I18N.t('已更新 {n} 项地址', { n: ok }));
}

/* 删除（逐条调用 API，单条失败不影响其它） */
async function deleteItems(list) {
  list = (list || []).filter(Boolean);
  if (!list.length) return;

  const msg = I18N.t('确认删除 {n} 个收藏？\n\n此操作不可撤销，删除后只能靠浏览器同步历史或备份恢复。建议先点「导出 CSV」留一份报告。', { n: list.length });
  if (!confirm(msg)) return;

  let ok = 0;
  let fail = 0;

  state.mutating = true;
  try {
    for (const item of list) {
      try {
        await chrome.bookmarks.remove(item.id);
        ok += 1;
      } catch (_) {
        fail += 1;
      }
    }
  } finally {
    state.mutating = false;
  }

  // refreshAfterChange 会重读树、重建表格、清理选中的失效 id，这里不用再手动渲染一遍
  await refreshAfterChange();
  updateBatchBar();

  toast(fail
    ? I18N.t('已删除 {n} 个，{m} 个失败', { n: ok, m: fail })
    : I18N.t('已删除 {n} 个收藏', { n: ok }));
}

/* 导出 CSV 报告（带 BOM，Excel 打开不乱码） */
function exportCsv() {
  const header = ['状态', '说明', '标题', '地址', '所在文件夹', '建议地址', 'HTTP状态', '检测时间']
    .map((h) => I18N.tr(h));
  const timeText = state.lastScanTime ? I18N.fmtTime(state.lastScanTime) : '';

  const rows = [header];
  for (const it of state.items) {
    const s = (it.result && it.result.status) || 'pending';
    rows.push([
      I18N.tr(STATUS_META[s] ? STATUS_META[s].text : s),
      I18N.tr((it.result && it.result.reason) || ''),
      it.title,
      it.url,
      it.path,
      (it.result && it.result.suggestion) || '',
      it.result && it.result.httpStatus != null ? it.result.httpStatus : '',
      timeText,
    ]);
  }

  const csv = '\ufeff' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);

  const a = document.createElement('a');
  a.href = url;
  a.download = I18N.t('收藏夹检测报告_{date}.csv', { date: new Date().toISOString().slice(0, 10) });
  a.click();

  setTimeout(() => URL.revokeObjectURL(url), 5000);
  toast('报告已导出到下载目录');
}

function csvCell(v) {
  let s = String(v == null ? '' : v);
  // 防 CSV 公式注入：Excel 会把 = + - @ 开头的内容当公式执行，加个前导单引号废掉
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/* 结果写盘（防抖，检测过程中不频繁 IO） */
function persistSoon() {
  clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    const results = {};
    for (const it of state.items) {
      const s = it.result && it.result.status;
      if (!s || s === 'pending') continue;
      results[`${it.id}|${it.url}`] = it.result;
    }
    chrome.storage.local
      .set({ [STORAGE_KEY]: { time: state.lastScanTime, results } })
      .catch(() => {
        // 超出存储配额时清掉旧缓存，不要让未处理的 Promise 报错刷屏
        try { chrome.storage.local.remove(STORAGE_KEY); } catch (_) { /* 忽略 */ }
      });
  }, 600);
}

/* ============================================================
   六、收藏夹管理
   ============================================================ */

function renderTree() {
  const ul = $('#tree');
  ul.innerHTML = '';

  const root = state.tree.get(state.treeRootId);
  if (!root) return;

  // 首次进来默认展开三个根目录（收藏夹栏 / 其他收藏夹 / 移动设备书签）
  if (!state.expanded.size) {
    root.children.forEach((cid) => {
      const n = state.tree.get(cid);
      if (n && !n.url) state.expanded.add(cid);
    });
  }

  const frag = document.createDocumentFragment();
  root.children.forEach((cid) => {
    const node = state.tree.get(cid);
    if (node) frag.appendChild(renderNode(node));
  });
  ul.appendChild(frag);
}

function renderNode(node) {
  const li = document.createElement('li');
  li.className = 'tnode';
  li.dataset.id = node.id;

  const isFolder = !node.url;
  const expanded = state.expanded.has(node.id);

  const row = document.createElement('div');
  row.className = `trow ${isFolder ? 'is-folder' : 'is-bookmark'}`;
  row.draggable = true;
  if (state.selectedNodeId === node.id) row.classList.add('selected');

  const caret = document.createElement('span');
  caret.className = 'caret';
  caret.dataset.act = 'toggle';
  caret.textContent = isFolder && node.children.length ? (expanded ? '▾' : '▸') : '';
  row.appendChild(caret);

  const icon = document.createElement('span');
  icon.className = 'ico';
  icon.textContent = isFolder ? (expanded ? '📂' : '📁') : '🔗';
  row.appendChild(icon);

  const title = document.createElement('span');
  title.className = 'ttl';
  title.dataset.noI18n = '1';
  title.textContent = node.title || (isFolder ? '(未命名文件夹)' : '(无标题)');
  title.title = node.title || '';
  row.appendChild(title);

  if (isFolder) {
    const cnt = document.createElement('span');
    cnt.className = 'cnt';
    cnt.textContent = I18N.t('{n} 项', { n: countDescendants(node) });
    row.appendChild(cnt);
  } else {
    const u = document.createElement('span');
    u.className = 'u';
    u.dataset.noI18n = '1';
    u.textContent = node.url;
    u.title = node.url;
    row.appendChild(u);
  }

  li.appendChild(row);

  if (isFolder && node.children.length) {
    const sub = document.createElement('ul');
    sub.className = 'tsub';
    sub.hidden = !expanded;
    node.children.forEach((cid) => {
      const child = state.tree.get(cid);
      if (child) sub.appendChild(renderNode(child));
    });
    li.appendChild(sub);
  }

  return li;
}

/* 拖动用的临时变量 */
let dragId = null;
let dropMarkEl = null;   // 当前带高亮的那一行，dragover 每秒触发几十次，只动它

function bindManageTab() {
  const tree = $('#tree');

  /* ---- 选中 / 展开 ---- */
  tree.addEventListener('click', (e) => {
    const rowEl = e.target.closest('.trow');
    if (!rowEl) return;
    const id = rowEl.parentElement.dataset.id;

    if (e.target.dataset.act === 'toggle') {
      toggleExpand(id);
      return;
    }

    state.selectedNodeId = id;
    $$('#tree .trow.selected').forEach((el) => el.classList.remove('selected'));
    rowEl.classList.add('selected');
  });

  /* ---- 双击编辑 ---- */
  tree.addEventListener('dblclick', (e) => {
    const rowEl = e.target.closest('.trow');
    if (!rowEl) return;
    state.selectedNodeId = rowEl.parentElement.dataset.id;
    editSelected();
  });

  /* ---- 拖动排序 ---- */
  tree.addEventListener('dragstart', (e) => {
    const rowEl = e.target.closest('.trow');
    if (!rowEl) return;
    dragId = rowEl.parentElement.dataset.id;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', dragId);
    rowEl.classList.add('dragging');
  });

  tree.addEventListener('dragend', () => {
    dragId = null;
    clearDropMarks();
    $$('#tree .trow.dragging').forEach((el) => el.classList.remove('dragging'));
  });

  tree.addEventListener('dragover', (e) => {
    const rowEl = e.target.closest('.trow');
    if (!rowEl || !dragId) return;

    const targetId = rowEl.parentElement.dataset.id;
    if (targetId === dragId) return;
    if (isAncestor(dragId, targetId)) return;   // 不能拖进自己的子孙

    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';

    const target = state.tree.get(targetId);
    const rect = rowEl.getBoundingClientRect();
    const ratio = (e.clientY - rect.top) / rect.height;

    // 落在文件夹行的中间 40% → 移入该文件夹；否则按上下位置排序
    let mode;
    if (target && !target.url && ratio > 0.3 && ratio < 0.7) mode = 'inside';
    else mode = ratio < 0.5 ? 'before' : 'after';

    setDropMark(rowEl, mode);
  });

  tree.addEventListener('dragleave', (e) => {
    const rowEl = e.target.closest('.trow');
    if (rowEl && !rowEl.contains(e.relatedTarget)) {
      rowEl.classList.remove('drop-before', 'drop-after', 'drop-inside');
      if (dropMarkEl === rowEl) dropMarkEl = null;
    }
  });

  tree.addEventListener('drop', async (e) => {
    const rowEl = e.target.closest('.trow');
    const mark = rowEl && ['drop-before', 'drop-inside', 'drop-after'].find((c) => rowEl.classList.contains(c));
    if (!rowEl || !dragId || !mark) { clearDropMarks(); return; }

    e.preventDefault();

    const targetId = rowEl.parentElement.dataset.id;
    const mode = mark.replace('drop-', '');
    const movingId = dragId;

    clearDropMarks();
    dragId = null;

    if (targetId === movingId) return;
    if (isAncestor(movingId, targetId)) { toast('不能把文件夹移动到它自己的子目录里'); return; }

    if (mode === 'inside') {
      await moveNode(movingId, targetId, undefined);   // 不传 index = 追加到末尾
      state.expanded.add(targetId);
      renderTree();
      return;
    }

    const target = state.tree.get(targetId);
    if (!target) return;

    const parentId = target.parentId;
    const siblings = ((state.tree.get(parentId) || {}).children || []).filter((id) => id !== movingId);
    let pos = siblings.indexOf(targetId);
    if (pos < 0) return;
    if (mode === 'after') pos += 1;

    await moveNode(movingId, parentId, pos);
  });

  /* ---- 工具栏按钮 ---- */
  $('#m-add-bm').addEventListener('click', addBookmark);
  $('#m-add-folder').addEventListener('click', addFolder);
  $('#m-edit').addEventListener('click', editSelected);
  $('#m-delete').addEventListener('click', deleteSelectedNode);
  $('#m-up').addEventListener('click', () => moveSelected(-1));
  $('#m-down').addEventListener('click', () => moveSelected(1));

  $('#m-expand').addEventListener('click', () => {
    state.tree.forEach((n) => { if (!n.url) state.expanded.add(n.id); });
    renderTree();
  });

  $('#m-collapse').addEventListener('click', () => {
    state.expanded.clear();
    state.tree.forEach((n) => {
      if (n.id !== state.treeRootId && !n.url && n.parentId === state.treeRootId) state.expanded.add(n.id);
    });
    renderTree();
  });
}

/* 拖动高亮只维护"当前这一行"，避免每次 dragover 遍历整棵树 */
function setDropMark(el, mode) {
  const cls = `drop-${mode}`;
  if (dropMarkEl === el && el.classList.contains(cls)) return;   // 状态没变，什么都不做

  if (dropMarkEl && dropMarkEl !== el) {
    dropMarkEl.classList.remove('drop-before', 'drop-after', 'drop-inside');
  }
  dropMarkEl = el;
  el.classList.remove('drop-before', 'drop-after', 'drop-inside');
  el.classList.add(cls);
}

function clearDropMarks() {
  if (!dropMarkEl) return;
  dropMarkEl.classList.remove('drop-before', 'drop-after', 'drop-inside');
  dropMarkEl = null;
}

function toggleExpand(id) {
  const node = state.tree.get(id);
  if (!node || node.url) return;

  const willExpand = !state.expanded.has(id);
  if (willExpand) state.expanded.add(id);
  else state.expanded.delete(id);

  // 只改这一个节点：整棵树重绘在几百条收藏时会有明显顿感
  const li = document.querySelector(`#tree li.tnode[data-id="${CSS.escape(id)}"]`);
  const sub = li && li.querySelector(':scope > ul.tsub');
  const row = li && li.querySelector(':scope > .trow');

  // 找不到节点、或者子列表缺失（数据不同步）时，退回整树重绘保证正确
  if (!li || (node.children.length && !sub)) { renderTree(); return; }

  if (sub) sub.hidden = !willExpand;

  if (row) {
    const caret = row.querySelector('.caret');
    const icon = row.querySelector('.ico');
    if (caret) caret.textContent = node.children.length ? (willExpand ? '▾' : '▸') : '';
    if (icon) icon.textContent = willExpand ? '📂' : '📁';
  }
}

/* 真正执行移动；index 不传表示追加到目标文件夹末尾 */
async function moveNode(id, parentId, index) {
  try {
    if (typeof index === 'number') {
      await moveToIndex(id, parentId, index);
    } else {
      await chrome.bookmarks.move(id, { parentId });
    }
  } catch (err) {
    // 某些边界情况下 index 会越界，退化成"追加到末尾"，保证操作不白做
    if (typeof index === 'number') {
      try {
        await chrome.bookmarks.move(id, { parentId });
        toast('已移动到目标文件夹末尾');
      } catch (err2) {
        toast(`移动失败：${(err2 && err2.message) || err2}`);
        return;
      }
    } else {
      toast(`移动失败：${(err && err.message) || err}`);
      return;
    }
  }

  await refreshAfterChange();
  state.expanded.add(parentId);
  renderTree();
}

/**
 * 移到指定位置，并回读校验。
 * chrome.bookmarks.move 对"同父移动"的 index 语义在不同版本里略有差别（差一位），
 * 这里以最终真实顺序为准，最多补两次，保证落点和界面预期一致。
 */
async function moveToIndex(id, parentId, index) {
  await chrome.bookmarks.move(id, { parentId, index });

  for (let attempt = 0; attempt < 2; attempt += 1) {
    let kids = null;
    try {
      kids = await chrome.bookmarks.getChildren(parentId);
    } catch (_) {
      return;   // 读不到就相信浏览器，后面会按真实数据重绘
    }

    const actual = kids.findIndex((k) => k.id === id);
    if (actual === index) return;

    const rest = kids.filter((k) => k.id !== id);
    const target = Math.max(0, Math.min(index, rest.length));
    const bumped = Math.max(0, Math.min(rest.length, target + (index > actual ? 1 : -1)));

    try {
      await chrome.bookmarks.move(id, { parentId, index: bumped });
    } catch (_) {
      return;
    }
  }
}

/* 用上移/下移按钮调整同级顺序 */
async function moveSelected(delta) {
  const id = state.selectedNodeId;
  if (!id) { toast('请先在列表里选择要移动的条目'); return; }

  const node = state.tree.get(id);
  if (!node || !node.parentId) return;

  const parent = state.tree.get(node.parentId);
  if (!parent) return;

  const siblings = parent.children.slice();
  const cur = siblings.indexOf(id);
  const next = cur + delta;
  if (next < 0 || next >= siblings.length) {
    toast(delta < 0 ? '已经在最前面了' : '已经在最后面了');
    return;
  }

  // chrome.bookmarks.move 的 index 是"把自己拿出来之后"的插入位置
  const rest = siblings.filter((x) => x !== id);
  const neighbor = siblings[next];
  let pos = rest.indexOf(neighbor);
  if (pos < 0) return;
  if (delta > 0) pos += 1;

  await moveNode(id, parent.id, pos);
}

/* 可选父文件夹列表（带缩进） */
function folderOptions() {
  const opts = [];
  const walk = (id, depth) => {
    const node = state.tree.get(id);
    if (!node) return;
    if (id !== state.treeRootId) {
      opts.push({ value: id, label: '　'.repeat(Math.max(0, depth - 1)) + (node.title || '(未命名文件夹)') });
    }
    node.children.forEach((cid) => {
      const child = state.tree.get(cid);
      if (child && !child.url) walk(cid, depth + 1);
    });
  };
  walk(state.treeRootId, 0);
  return opts;
}

/* 新增时默认放在哪个文件夹 */
function defaultParentId() {
  const selId = state.selectedNodeId;
  if (selId) {
    const node = state.tree.get(selId);
    if (node) return node.url ? node.parentId : node.id;
  }
  const root = state.tree.get(state.treeRootId);
  const firstFolder = root && root.children.find((cid) => {
    const n = state.tree.get(cid);
    return n && !n.url;
  });
  return firstFolder || '1';
}

async function addBookmark() {
  const folders = folderOptions();

  const values = await openDialog({
    title: '新增收藏',
    submitText: '添加',
    fields: [
      { name: 'title', label: '标题', value: '', placeholder: '例如：国家电网统一流程平台' },
      { name: 'url', label: '网址', value: '', placeholder: 'https://' },
      { name: 'parentId', label: '放在哪个文件夹', type: 'select', value: defaultParentId(), options: folders },
    ],
    onSubmit: (v) => {
      if (!v.title) throw new Error('标题不能为空');
      if (!/^[a-z][a-z0-9+.-]*:/i.test(v.url)) throw new Error('网址需要带协议，例如 https://example.com');
    },
  });

  if (!values) return;

  try {
    const created = await chrome.bookmarks.create({
      parentId: values.parentId,
      title: values.title,
      url: values.url,
    });
    state.selectedNodeId = created.id;
    state.expanded.add(values.parentId);
  } catch (err) {
    toast(`新增失败：${(err && err.message) || err}`);
    return;
  }

  await refreshAfterChange();
  renderTree();
  toast('已新增收藏');
}

async function addFolder() {
  const folders = folderOptions();

  const values = await openDialog({
    title: '新建文件夹',
    submitText: '创建',
    fields: [
      { name: 'title', label: '文件夹名称', value: '', placeholder: '例如：工作 / 学习资料' },
      { name: 'parentId', label: '放在哪个文件夹下', type: 'select', value: defaultParentId(), options: folders },
    ],
    onSubmit: (v) => {
      if (!v.title) throw new Error('文件夹名称不能为空');
    },
  });

  if (!values) return;

  try {
    const created = await chrome.bookmarks.create({ parentId: values.parentId, title: values.title });
    state.selectedNodeId = created.id;
    state.expanded.add(values.parentId);
    state.expanded.add(created.id);
  } catch (err) {
    toast(`创建失败：${(err && err.message) || err}`);
    return;
  }

  await refreshAfterChange();
  renderTree();
  toast('已创建文件夹');
}

async function editSelected() {
  const id = state.selectedNodeId;
  if (!id) { toast('请先选择要编辑的条目'); return; }

  const node = state.tree.get(id);
  if (!node) return;

  const isFolder = !node.url;

  const fields = [{ name: 'title', label: isFolder ? '文件夹名称' : '标题', value: node.title, placeholder: '' }];
  if (!isFolder) {
    fields.push({ name: 'url', label: '网址', value: node.url, placeholder: 'https://' });
  }

  const values = await openDialog({
    title: isFolder ? '编辑文件夹' : '编辑收藏',
    submitText: '保存',
    fields,
    onSubmit: (v) => {
      if (!v.title) throw new Error('名称不能为空');
      if (!isFolder && !/^[a-z][a-z0-9+.-]*:/i.test(v.url)) throw new Error('网址需要带协议，例如 https://example.com');
    },
  });

  if (!values) return;

  const patch = { title: values.title };
  if (!isFolder) patch.url = values.url;

  try {
    await chrome.bookmarks.update(id, patch);
  } catch (err) {
    toast(`保存失败：${(err && err.message) || err}`);
    return;
  }

  await refreshAfterChange();
  renderTree();
  toast('已保存');
}

async function deleteSelectedNode() {
  const id = state.selectedNodeId;
  if (!id) { toast('请先选择要删除的条目'); return; }

  const node = state.tree.get(id);
  if (!node) return;

  const isFolder = !node.url;
  if (isFolder) {
    const count = countDescendants(node);
    const name = node.title || I18N.tr('(未命名)');
    if (!confirm(I18N.t('确认删除文件夹「{name}」及其中 {n} 个收藏？\n\n删除不可撤销。', { name, n: count }))) return;
  } else {
    const name = node.title || node.url;
    if (!confirm(I18N.t('确认删除「{name}」？\n\n删除不可撤销。', { name }))) return;
  }

  try {
    if (isFolder) await chrome.bookmarks.removeTree(id);
    else await chrome.bookmarks.remove(id);
  } catch (err) {
    toast(`删除失败：${(err && err.message) || err}`);
    return;
  }

  state.selectedNodeId = null;
  await refreshAfterChange();
  renderTree();
  toast('已删除');
}

/* 收藏夹发生变化后：重读树模型、同步检测列表（保留未变化的检测结果）、必要时重绘 */
async function refreshAfterChange() {
  await loadTreeModel();

  const prev = new Map(state.items.map((it) => [it.id, it]));
  const flat = flattenBookmarks();

  const nextItems = flat.map((node) => {
    const old = prev.get(node.id);
    const keep = old && old.url === node.url ? old.result : null;
    return Object.assign({}, node, { result: keep || { status: 'pending' } });
  });

  const sig = itemsSignature(nextItems);
  state.items = nextItems;

  // 清掉已经不存在的选中项
  const aliveIds = new Set(state.items.map((it) => it.id));
  state.selected.forEach((id) => { if (!aliveIds.has(id)) state.selected.delete(id); });

  persistSoon();

  // 内容没变（比如只是改动了一张标题以外的东西）就不重建 700 多行 DOM
  if (sig === state.lastSignature) {
    updateBatchBar();
    return;
  }

  // 检测页当前没显示，先记个脏标记，切回去再画，避免在隐藏状态白白渲染几百行
  if ($('#panel-check').hidden) {
    state.checkDirty = true;
    return;
  }

  renderCheckTable();
  updateStats();
  updateBatchBar();
}

/* 监听浏览器侧（原生收藏夹面板、账号同步）的变更，保持页面数据不过期 */
function bindBookmarkEvents() {
  const schedule = () => {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(async () => {
      // 自己正在批量写的时候先等一下，否则会在循环中途把 state.items 换掉
      if (state.mutating) { schedule(); return; }

      await refreshAfterChange();
      renderTree();
    }, state.mutating ? 800 : 400);
  };

  chrome.bookmarks.onCreated.addListener(schedule);
  chrome.bookmarks.onRemoved.addListener(schedule);
  chrome.bookmarks.onChanged.addListener(schedule);
  chrome.bookmarks.onMoved.addListener(schedule);
}