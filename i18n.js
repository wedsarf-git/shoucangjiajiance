/**
 * i18n.js — 界面中英文切换
 *
 * 渲染层仍然输出中文，切换语言时统一翻译页面上的文本与 placeholder / title。
 * 新增文案时，把中文原文补进 DICT 或 RULES 即可。
 */

'use strict';

(function () {
  const LANG_KEY = 'ui.lang';
  const HAN = /[\u4e00-\u9fa5]/;

  /* ---------------- 词条：中文原文 → 英文 ---------------- */

  const DICT = {
    /* ---- 顶栏与导航 ---- */
    '收藏夹体检': 'Bookmark Checkup',
    '收藏夹体检 · 失效链接检测与整理': 'Bookmark Checkup · Dead link scan & cleanup',
    '失效链接检测 · 收藏夹整理': 'Dead link scan · Bookmark cleanup',
    '① 检测与清理': '① Scan & clean',
    '② 收藏夹管理': '② Bookmarks',

    /* ---- 检测页工具栏 ---- */
    '读取收藏夹': 'Reload',
    '开始检测': 'Start scan',
    '停止': 'Stop',
    '并发': 'Workers',
    '超时': 'Timeout',
    '8 秒': '8s',
    '12 秒': '12s',
    '20 秒': '20s',
    '30 秒': '30s',
    '按标题 / 网址 / 文件夹筛选': 'Filter by title / URL / folder',
    '导出 CSV': 'Export CSV',
    '还没有开始检测': 'No scan yet',

    /* ---- 状态名 ---- */
    '全部': 'All',
    '失联': 'Dead',
    '可迁移': 'Redirect',
    '需确认': 'Review',
    '正常': 'OK',
    '不检测': 'Skipped',
    '待检测': 'Pending',

    /* ---- 统计区与筛选 ---- */
    '共': 'Total',
    '项': 'items',

    /* ---- 批量操作栏 ---- */
    '全选当前列表': 'Select all visible',
    '全选': 'Select all',
    '已选 0 项': '0 selected',
    '重新检测选中': 'Recheck',
    '打开选中': 'Open',
    '更新选中': 'Update selected',
    '删除选中': 'Delete selected',

    /* ---- 表格 ---- */
    '状态': 'Status',
    '标题': 'Title',
    '地址': 'URL',
    '所在文件夹': 'Folder',
    '操作': 'Actions',
    '打开': 'Open',
    '更新': 'Update',
    '更新地址': 'Update URL',
    '删除': 'Delete',
    '正在读取收藏夹…': 'Loading bookmarks…',
    '收藏夹里还没有任何书签': 'No bookmarks yet',

    /* ---- 管理页 ---- */
    '＋ 新增收藏': '+ New bookmark',
    '＋ 新建文件夹': '+ New folder',
    '编辑': 'Edit',
    '↑ 上移': '↑ Up',
    '↓ 下移': '↓ Down',
    '展开全部': 'Expand all',
    '收起全部': 'Collapse all',
    '拖动条目可以调整顺序；把条目拖到文件夹上，可以移进该文件夹；双击条目可快速编辑。改动会立即写回浏览器收藏夹。':
      'Drag a row to reorder; drop it on a folder to move it inside; double-click to edit. Changes are written to the browser immediately.',

    /* ---- 分类说明浮窗：判定 / 含义 / 建议 ---- */
    '本次从收藏夹里读到的全部书签数量，包含还没跑过检测的。':
      'Every bookmark read from the browser, including those not scanned yet.',
    '点它会清空筛选，显示所有条目。': 'Click to clear filters and show all rows.',

    '判定：返回 404 / 410 / 400，或域名解析失败、连接被拒、服务器空响应、证书错误。':
      'Rule: HTTP 404 / 410 / 400, DNS failure, connection refused, empty response, or certificate error.',
    '含义：这些是服务器明确给出来的"没有这个页面"或"连不上"，链接本身大概率已经失效。':
      'Meaning: the server itself said the page is missing or unreachable, so the link is most likely dead.',
    '建议：优先删除；如果是站点换了域名，点「更新」用检测到的新地址。':
      'Action: usually safe to delete. If the site moved, use Update to apply the detected address.',

    '判定：规定时间内没有任何响应（超时），或本机网络层报错（断网、代理/VPN 失败、网络不可达）。':
      'Rule: no response within the time limit, or a local network failure (offline, proxy/VPN down, host unreachable).',
    '含义：通常是本地网络到不了该站点，不代表收藏失效，常见于站点被拦截、代理未开启或网络不稳定。':
      'Meaning: the site was usually unreachable from this network; the bookmark is not necessarily dead. Common with blocked sites, a disabled proxy, or an unstable connection.',
    '建议：不建议直接删除。若大量不同站点同时超时，先更换网络重新检测；也可点提示条上的按钮单独重测这批。':
      'Action: do not delete on this alone. If many different sites timed out, switch networks and rescan, or recheck this batch from the banner.',

    '判定：能正常访问，但服务器跳转到了另一个地址（换域名、改路径、加 www 等）。':
      'Rule: reachable, but the server redirects to another address (new domain, new path, added www).',
    '含义：链接还能用，只是收藏的地址已经过时，每次打开都要多跳一次。':
      'Meaning: the link still works, but the saved address is outdated and costs an extra hop every time.',
    '跳到登录页 / 单点登录页的不算可迁移，会归到「需确认」，也不会给替换建议。':
      'Redirects to a login or SSO page are not counted here: they land in Review and get no replacement suggestion.',
    '建议：点「更新」换成跳转后的新地址；多条一起改可以用「更新选中」。':
      'Action: click Update to adopt the new address; use Update selected to change several at once.',

    '判定：返回 401 / 403 / 429 / 5xx，或站点拒绝跨站读取状态码。':
      'Rule: HTTP 401 / 403 / 429 / 5xx, or the site refuses cross-origin status reads.',
    '含义：多半是反爬、需要登录或服务器临时故障，手动打开通常仍可正常访问。':
      'Meaning: usually anti-bot protection, a sign-in wall, or a temporary server fault; opening manually normally works.',
    '建议：先手动打开几条确认，确实打不开再处理，也可用「重新检测选中」复检。':
      'Action: open a few manually first, then act on the ones that really fail; Recheck can re-test them.',

    '判定：HTTP 2xx / 3xx，并且地址没有发生跳转。':
      'Rule: HTTP 2xx / 3xx with no redirect.',
    '含义：收藏的地址本身可用，不需要处理。': 'Meaning: the saved address works; nothing to do.',
    '建议：保持原样即可。': 'Action: leave it as is.',

    '判定：chrome://、edge://、file://、javascript: 这类非网页地址，或格式无法解析。':
      'Rule: non-web addresses such as chrome://, edge://, file://, javascript:, or unparsable formats.',
    '含义：不是能联网请求的网址，所以不参与探活，也不给判断结论。':
      'Meaning: not a web address, so it is never probed and gets no verdict.',
    '建议：保留即可，它们本来就不存在"打不开"的问题。':
      'Action: keep them; they cannot go dead in the first place.',

    '还没跑过检测，或者上次检测中途被停止了。':
      'Not scanned yet, or the last scan was stopped halfway.',
    '点「开始检测」或「重新检测选中」即可补上结论。':
      'Click Start scan or Recheck to get a verdict.',

    /* ---- 管理页弹窗 ---- */
    '保存': 'Save',
    '确定': 'OK',
    '取消': 'Cancel',
    '添加': 'Add',
    '创建': 'Create',
    '网址': 'URL',
    '更新地址信息': 'Update bookmark',
    '收藏显示的名称': 'Name shown in bookmarks',
    '新增收藏': 'New bookmark',
    '新建文件夹': 'New folder',
    '文件夹名称': 'Folder name',
    '放在哪个文件夹': 'Parent folder',
    '放在哪个文件夹下': 'Parent folder',
    '编辑收藏': 'Edit bookmark',
    '编辑文件夹': 'Edit folder',
    '例如：国家电网统一流程平台': 'e.g. Company portal',
    '例如：工作 / 学习资料': 'e.g. Work / Study',
    '标题不能为空': 'Title is required',
    '名称不能为空': 'Name is required',
    '文件夹名称不能为空': 'Folder name is required',
    '网址需要带协议，例如 https://example.com': 'URL must include a protocol, e.g. https://example.com',
    '(无标题)': '(untitled)',
    '(未命名文件夹)': '(unnamed folder)',
    '(未命名)': '(unnamed)',
    '收藏夹': 'Bookmarks',

    /* ---- 批量更新弹窗 ---- */
    '批量更新地址信息': 'Update URLs in bulk',
    '勾选需要更新的条目，右侧的新地址可以直接改。':
      'Tick the rows to update; the new address on the right can be edited.',
    '全部填入建议地址': 'Fill all suggestions',
    '无建议地址': 'No suggestion',
    '更新选中项': 'Update selected',
    '没有需要更新的条目（勾选项的地址和原来一样）':
      'Nothing to update: the selected rows already use those addresses.',
    '请先勾选要更新的条目': 'Select the rows you want to update',
    '请先勾选要重新检测的条目': 'Select the rows you want to recheck',
    '请先选择要编辑的条目': 'Select a row to edit',
    '请先选择要删除的条目': 'Select a row to delete',
    '请先在列表里选择要移动的条目': 'Select a row to move',

    /* ---- 检测过程中的提示 ---- */
    '当前范围内没有可检测的条目': 'Nothing to scan in the current range',
    '没有可检测的条目': 'Nothing to scan',
    '检测正在进行中，需要重新检测请先点停止': 'A scan is running. Stop it before starting another.',
    '已停止检测': 'Scan stopped',
    '没有需要重测的超时项': 'No timed-out items to recheck',
    '报告已导出到下载目录': 'Report saved to Downloads',
    '检测出错': 'Scan failed',
    '已更新收藏': 'Bookmark updated',
    '已删除': 'Deleted',
    '已保存': 'Saved',
    '已新增收藏': 'Bookmark added',
    '已创建文件夹': 'Folder created',
    '已移动到目标文件夹末尾': 'Moved to the end of the target folder',
    '不能把文件夹移动到它自己的子目录里': 'A folder cannot be moved into its own subfolder',
    '已经在最前面了': 'Already at the top',
    '已经在最后面了': 'Already at the bottom',

    /* ---- 检测引擎返回的说明 ---- */
    '正常访问': 'Reachable',
    '地址已更新，建议重新检测确认': 'Address updated. Recheck to confirm.',
    '地址已批量更新，建议再检测一次确认': 'Addresses updated in bulk. Run another scan to confirm.',
    '网络可达，但站点拒绝跨站读取状态码（很可能正常，建议手动打开确认）':
      'Reachable, but the site blocks cross-origin status reads (likely fine; open it to confirm).',
    '无法连接，且本机拿不到细分原因（可能是网络/代理问题，也可能站点已关闭），建议手动打开确认':
      'Connection failed without a specific cause (network/proxy issue, or the site is gone); open it to confirm.',
    '连接超时，可能是站点响应慢或被网络拦截': 'Connection timed out; the site may be slow or blocked.',
    '连接被拒绝，服务器可能已经下线': 'Connection refused; the server may be offline.',
    '域名解析失败，网站可能已经关闭或换了域名': 'DNS lookup failed; the site may be gone or moved.',
    '服务器没有返回任何内容': 'The server returned an empty response.',
    '证书错误或 HTTPS 握手失败': 'Certificate error or HTTPS handshake failure.',
    '重定向次数过多，地址可能已失效': 'Too many redirects; the address may be dead.',
    '网络不可达，可能是断网、切换网络或代理配置问题':
      'Network unreachable; check the connection or the proxy settings.',
    '代理 / VPN 连接失败，不是链接本身的问题': 'Proxy or VPN connection failed; the link itself is fine.',
    '本机网络已断开，请检查网络后重新检测': 'No network connection. Check it and scan again.',
    '不是有效的网址，无法联网检测': 'Not a valid URL; it cannot be checked online.',
    '原 http 地址已失效，但 https 版本可以访问': 'The http address failed, but the https version works.',

    /* ---- 带变量的模板（t() 使用，{n} 等为占位符） ---- */
    '本次共 {n} 项，其中 {m} 项检测到了新地址（已自动勾选并填入）。':
      '{n} rows in total, {m} with a detected new address (ticked and filled in).',
    '已勾选 {n} / {m} 项': '{n} of {m} selected',
    '已选 {n} 项': '{n} selected',
    '已选': 'selected',
    '当前筛选': 'filtered',
    '全部收藏': 'all bookmarks',
    '已读取 {n} 个收藏': 'Loaded {n} bookmarks',
    '开始检测{scope}：{n} 项': 'Scanning {scope}: {n} items',
    '检测中… {done} / {total}（{pct}%）': 'Scanning… {done} / {total} ({pct}%)',
    '检测完成：{done} / {total} 项': 'Scan finished: {done} / {total}',
    '上次检测：{time}': 'Last scan: {time}',
    '本次 {n} 条超时，分散在 {h} 个不同站点，占已测的 {p}%。这种分布更像本地网络 / 代理问题，而不是收藏失效。':
      '{n} items timed out across {h} different sites, {p}% of the scanned set. That pattern points at the local network or proxy rather than dead bookmarks.',
    '重测这 {n} 项（20 秒）': 'Recheck these {n} (20s)',
    '正在用 20 秒超时重测 {n} 项': 'Rechecking {n} items with a 20s timeout',
    '已中止：完成 {done} / {total} 项': 'Stopped: {done} / {total} done',
    '检测完成：失联 {dead} 项、超时 {timeout} 项、需确认 {warn} 项、可迁移 {redirect} 项':
      'Scan finished: {dead} dead, {timeout} timed out, {warn} to review, {redirect} to migrate',
    '检测到可用地址：{url}': 'Detected address: {url}',
    '第 {n} 条的新地址格式不对，需要带 protocol（如 https://）':
      'Row {n} has an invalid address; a protocol is required (e.g. https://).',
    '已更新 {n} 项地址': 'Updated {n} addresses',
    '已更新 {n} 项，{m} 项失败：{names}': 'Updated {n}, {m} failed: {names}',
    '已删除 {n} 个收藏': 'Deleted {n} bookmarks',
    '已删除 {n} 个，{m} 个失败': 'Deleted {n}, {m} failed',
    '{n} 项': '{n} items',
    '将打开 {n} 个标签页，确定吗？': 'This will open {n} tabs. Continue?',
    '确认删除 {n} 个收藏？\n\n此操作不可撤销，删除后只能靠浏览器同步历史或备份恢复。建议先点「导出 CSV」留一份报告。':
      'Delete {n} bookmarks?\n\nThis cannot be undone; recovery depends on sync history or a backup. Export a CSV report first if unsure.',
    '确认删除文件夹「{name}」及其中 {n} 个收藏？\n\n删除不可撤销。':
      'Delete folder "{name}" and its {n} bookmarks?\n\nThis cannot be undone.',
    '确认删除「{name}」？\n\n删除不可撤销。': 'Delete "{name}"?\n\nThis cannot be undone.',

    /* ---- CSV ---- */
    '说明': 'Details',
    '建议地址': 'Suggested address',
    'HTTP状态': 'HTTP status',
    '检测时间': 'Scan time',
    '收藏夹检测报告_{date}.csv': 'bookmark-report_{date}.csv',
  };

  /* 检测引擎返回的说明带变量，单独用规则匹配 */
  const RULES = [
    [/^HTTP (\d{3})：页面不存在或已被删除$/, 'HTTP $1: page not found or removed'],
    [/^HTTP (\d{3})：站点拒绝非浏览器访问或需要登录，一般手动打开是正常的$/,
      'HTTP $1: site blocks non-browser requests or needs sign-in; usually fine when opened manually'],
    [/^HTTP (\d{3})：请求被服务器拒绝，地址可能已失效$/, 'HTTP $1: request refused by the server; the address may be dead'],
    [/^HTTP (\d{3})：服务器错误，可能是临时故障，建议稍后复检$/, 'HTTP $1: server error, likely temporary; check again later'],
    [/^HTTP (\d{3})：无法确认页面是否正常$/, 'HTTP $1: cannot confirm whether the page is healthy'],
    [/^请求超时（超过 (\d+) 秒无响应），.*$/, 'Timed out: no response in $1s; the site may be slow, rate-limited, or unreachable from here'],
    [/^已?跳转到同站点的新地址：(.+)$/, 'Redirected to a new address on the same site: $1'],
    [/^已?跳转到其它站点：(.+)，确认无误再替换$/, 'Redirects to another site ($1); verify before replacing'],
    [/^跳转到了?登录 \/ 验证页（(.+)），原地址本身可用，不建议替换$/, 'Lands on a login or verification page ($1); the original address works, replacement not advised'],
  ];

  /* ---------------- 语言状态 ---------------- */

  let lang = 'zh';

  // 没有手动选过语言时，跟随浏览器界面语言
  const navLang = String((typeof navigator !== 'undefined' && navigator.language) || 'zh').toLowerCase();
  if (!navLang.startsWith('zh')) lang = 'en';

  try {
    const saved = localStorage.getItem(LANG_KEY);
    if (saved === 'en' || saved === 'zh') lang = saved;
  } catch (_) { /* 隐私模式下读不到，用默认值 */ }

  const origText = new Map();   // Text 节点 → 原文，切回中文时还原
  const origAttr = new Map();   // Element → { attr: 原文 }

  /* ---------------- 翻译 ---------------- */

  /* 已插值的字符串，按整句查词条和规则 */
  function tr(input) {
    const s = String(input == null ? '' : input);
    if (lang !== 'en') return s;

    const key = s.trim();
    if (!key) return s;

    if (Object.prototype.hasOwnProperty.call(DICT, key)) {
      return s.replace(key, () => DICT[key]);
    }
    for (let i = 0; i < RULES.length; i += 1) {
      if (RULES[i][0].test(key)) {
        return s.replace(key, () => key.replace(RULES[i][0], RULES[i][1]));
      }
    }
    return s;
  }

  /* 带占位符的模板：t('已选 {n} 项', { n: 3 }) */
  function t(template, vars) {
    const zh = String(template);
    const out = lang === 'en' && Object.prototype.hasOwnProperty.call(DICT, zh) ? DICT[zh] : zh;
    if (!vars) return out;
    return out.replace(/\{(\w+)\}/g, (whole, name) =>
      Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : whole);
  }

  /* ---------------- DOM 处理 ---------------- */

  function ignorable(node) {
    const el = node.parentElement;
    return Boolean(el && el.closest('[data-no-i18n]'));
  }

  function doTextNode(node) {
    const raw = node.nodeValue;
    if (!raw || !HAN.test(raw) || ignorable(node)) return;

    if (lang === 'zh') {
      if (origText.has(node)) node.nodeValue = origText.get(node);
      return;
    }

    const out = tr(raw);
    if (out === raw) return;
    if (!origText.has(node)) origText.set(node, raw);
    node.nodeValue = out;
  }

  const ATTRS = ['placeholder', 'title', 'aria-label'];

  function doAttrs(el) {
    if (!el.hasAttribute) return;
    if (el.closest('[data-no-i18n]')) return;

    for (const attr of ATTRS) {
      const raw = el.getAttribute(attr);
      if (!raw || !HAN.test(raw)) continue;

      if (lang === 'zh') {
        const saved = origAttr.get(el);
        if (saved && Object.prototype.hasOwnProperty.call(saved, attr)) el.setAttribute(attr, saved[attr]);
        continue;
      }

      const out = tr(raw);
      if (out === raw) continue;
      const saved = origAttr.get(el) || {};
      if (!Object.prototype.hasOwnProperty.call(saved, attr)) saved[attr] = raw;
      origAttr.set(el, saved);
      el.setAttribute(attr, out);
    }
  }

  function walk(root) {
    if (!root) return;

    if (root.nodeType === 3) { doTextNode(root); return; }
    if (root.nodeType !== 1 && root.nodeType !== 9) return;

    if (root.nodeType === 1) doAttrs(root);

    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    let n = walker.nextNode();
    while (n) {
      if (n.nodeType === 3) doTextNode(n);
      else doAttrs(n);
      n = walker.nextNode();
    }
  }

  /* 渲染层每分钟都会新增节点，观察增量并就地翻译，避免整页重绘 */
  let applying = false;

  function startObserver() {
    const mo = new MutationObserver((records) => {
      if (applying || lang !== 'en') return;

      const targets = new Set();
      for (const r of records) {
        if (r.type === 'characterData') targets.add(r.target);
        else r.addedNodes.forEach((n) => targets.add(n));
      }
      if (!targets.size) return;

      applying = true;
      try {
        targets.forEach((n) => { if (n.isConnected) walk(n); });
      } finally {
        applying = false;
      }
    });

    mo.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
  }

  /* ---------------- 切换 ---------------- */

  function syncSwitch() {
    const box = document.getElementById('lang-switch');
    if (!box) return;
    Array.from(box.querySelectorAll('button')).forEach((b) => {
      b.classList.toggle('on', b.dataset.lang === lang);
    });
  }

  function setLang(next) {
    if (next !== 'en' && next !== 'zh') return;
    if (next === lang) return;

    lang = next;
    try { localStorage.setItem(LANG_KEY, lang); } catch (_) { /* 存不了也不影响当前会话 */ }

    document.documentElement.lang = lang === 'en' ? 'en' : 'zh-CN';

    // 先让页面把带变量的文案按新语言重画一遍，再由下面统一处理其余静态文本
    document.dispatchEvent(new CustomEvent('i18n:change', { detail: { lang } }));

    // 切回中文：直接还原原文，比重新渲染更彻底
    if (lang === 'zh') {
      origText.forEach((text, node) => { if (node.isConnected) node.nodeValue = text; });
      origText.clear();
      origAttr.forEach((attrs, el) => {
        if (!el.isConnected) return;
        Object.keys(attrs).forEach((attr) => el.setAttribute(attr, attrs[attr]));
      });
      origAttr.clear();
    } else {
      walk(document.documentElement);
    }

    syncSwitch();
  }

  function bindSwitch() {
    const box = document.getElementById('lang-switch');
    if (!box) return;
    box.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-lang]');
      if (btn) setLang(btn.dataset.lang);
    });
  }

  function boot() {
    document.documentElement.lang = lang === 'en' ? 'en' : 'zh-CN';
    if (lang === 'en') walk(document.documentElement);
    bindSwitch();
    syncSwitch();
    startObserver();
  }

  window.I18N = {
    t,
    tr,
    setLang,
    fmtTime(stamp) {
      const d = new Date(stamp);
      return d.toLocaleString(lang === 'en' ? 'en-US' : 'zh-CN');
    },
    get lang() { return lang; },
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();