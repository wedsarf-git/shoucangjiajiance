/**
 * background.js — 收藏夹链接检测（MV3 Service Worker）
 *
 * 页面通过 port 下发任务，这里按固定并发抓取并逐条回传结果。
 * 请求只读取响应头，不携带 Cookie。
 */

'use strict';

/* ---------------- 可调参数 ---------------- */
const DEFAULT_TIMEOUT_MS = 12000;   // 单条链接默认超时（毫秒）
const MIN_TIMEOUT_MS = 3000;        // 超时下限，防止页面传个 0 把检测搞崩
const MAX_TIMEOUT_MS = 60000;       // 超时上限
const MAX_CONCURRENCY = 20;         // 并发上限，太高容易被网站限流

chrome.action.onClicked.addListener(() => {
  chrome.runtime.openOptionsPage();
});

/* ---------------- 端口：一次检测会话 ---------------- */
/**
 * 一个 port 可以连续跑多个任务。新任务抢占旧任务后，旧任务仍在途的
 * 请求结果会继续回传，页面按 runId 过滤。
 */
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'checker') return;

  const session = { closed: false, current: null };

  port.onDisconnect.addListener(() => {
    session.closed = true;
    if (session.current) session.current.aborted = true;
  });

  port.onMessage.addListener((msg) => {
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'stop') {
      if (session.current) session.current.aborted = true;
      return;
    }

    if (msg.type !== 'start') return;

    // 抢占：旧任务停止派发新请求
    if (session.current) session.current.aborted = true;

    const run = {
      runId: msg.runId || String(Date.now()),
      aborted: false,
    };
    session.current = run;

    const items = Array.isArray(msg.items) ? msg.items : [];
    const options = msg.options || {};

    runCheck(port, session, run, items, options).catch((err) => {
      post(port, {
        type: 'error',
        runId: run.runId,
        message: err && err.message ? err.message : String(err),
      });
    });
  });
});

/* 页面关闭后 postMessage 会抛错，忽略 */
function post(port, msg) {
  try {
    port.postMessage(msg);
  } catch (_) {
    /* 端口已关闭 */
  }
}

/* ---------------- 任务调度：并发 worker + 去重 ---------------- */
async function runCheck(port, session, run, items, options) {
  const timeout = clamp(Number(options.timeout) || DEFAULT_TIMEOUT_MS, MIN_TIMEOUT_MS, MAX_TIMEOUT_MS);
  const concurrency = clamp(Number(options.concurrency) || 8, 1, MAX_CONCURRENCY);

  const queue = items.slice();
  const total = queue.length;
  let done = 0;

  /**
   * 同一网址可能被多个文件夹重复收藏，按 URL 缓存结果避免重复请求。
   */
  const cache = new Map();

  if (total === 0) {
    post(port, { type: 'done', runId: run.runId, done: 0, total: 0, aborted: false });
    return;
  }

  const stopped = () => run.aborted || session.closed;

  const worker = async () => {
    while (queue.length > 0 && !stopped()) {
      const item = queue.shift();
      if (!item || !item.url) continue;

      let result;
      if (cache.has(item.url)) {
        result = Object.assign({}, cache.get(item.url), { cached: true });
      } else {
        result = await checkUrl(item.url, timeout);
        cache.set(item.url, result);
      }

      // 任务已被抢占则不再回传
      if (stopped()) continue;

      done += 1;
      post(port, { type: 'result', runId: run.runId, id: item.id, url: item.url, result, done, total });
    }
  };

  const workerCount = Math.min(concurrency, total);
  const workers = [];
  for (let i = 0; i < workerCount; i += 1) workers.push(worker());
  await Promise.all(workers);

  post(port, { type: 'done', runId: run.runId, done, total, aborted: run.aborted });
}

function clamp(v, min, max) {
  if (!Number.isFinite(v)) return min;
  return Math.min(max, Math.max(min, v));
}

/* ---------------- 单条链接检测主流程 ---------------- */
/**
 * 返回结果结构：
 *   {
 *     status: 'ok' | 'redirect' | 'warn' | 'dead' | 'timeout' | 'skip',
 *     reason: '给用户看的中文说明',
 *     httpStatus?: number,      // 拿到的 HTTP 状态码
 *     finalUrl?: string,        // 跳转后的最终地址
 *     suggestion?: string,      // 建议替换成的新地址（可用于「更新地址」）
 *     ms?: number               // 耗时
 *   }
 */
async function checkUrl(rawUrl, timeout) {
  const startedAt = Date.now();

  // 1) 先判断协议：chrome:// edge:// file:// javascript: 这类地址没法联网检测
  const parsed = parseHttpUrl(rawUrl);
  if (!parsed) {
    return { status: 'skip', reason: '不是有效的网址，无法联网检测' };
  }

  // 2) 正常发起请求
  const first = await probe(rawUrl, timeout);
  const ms = Date.now() - startedAt;

  if (first.kind === 'http') {
    const judged = judgeHttp(rawUrl, first, ms);
    if (judged.status !== 'dead') return judged;

    // http 地址返回失效时尝试 https 版本，可用则给出替换地址
    const upgraded = await tryHttpsUpgrade(parsed, timeout);
    return upgraded || judged;
  }

  // 3) 请求直接抛错：超时单独归类为 timeout（多半是网络/站点太慢，不等于链接已死）
  if (first.name === 'AbortError') {
    return {
      status: 'timeout',
      reason: `请求超时（超过 ${Math.round(timeout / 1000)} 秒无响应），可能是站点太慢、被限流，或当前网络到不了`,
      ms: Date.now() - startedAt,
    };
  }

  // 4) 兜底：用 no-cors 再探一次，用来区分「站点拒绝跨站读取」和「真的连不上」
  const opaque = await probeOpaque(rawUrl, timeout);
  if (opaque.kind === 'opaque') {
    return {
      status: 'warn',
      reason: '网络可达，但站点拒绝跨站读取状态码（很可能正常，建议手动打开确认）',
      ms: Date.now() - startedAt,
    };
  }

  // 5) 连不上：再细分为「网络层问题(timeout)」和「确认失效(dead)」两类
  return Object.assign(classifyNetworkError(first, opaque), { ms: Date.now() - startedAt });
}

/* 按状态码判定 */
function judgeHttp(rawUrl, res, ms) {
  const { status, finalUrl, redirected } = res;
  const base = { httpStatus: status, finalUrl, redirected, ms };

  // 2xx / 3xx（3xx 已被 fetch 自动跟随）都算能访问
  if (status >= 200 && status < 400) {
    if (finalUrl && normalizeUrl(finalUrl) !== normalizeUrl(rawUrl)) {
      return Object.assign({}, base, describeRedirect(rawUrl, finalUrl));
    }
    return Object.assign({}, base, { status: 'ok', reason: '正常访问' });
  }

  // 明确失效
  if (status === 404 || status === 410) {
    return Object.assign({}, base, {
      status: 'dead',
      reason: `HTTP ${status}：页面不存在或已被删除`,
    });
  }

  // 反爬 / 需要登录 / 限流：链接本身通常还是好的，交给人工判断
  if ([401, 403, 405, 406, 429, 451].includes(status)) {
    return Object.assign({}, base, {
      status: 'warn',
      reason: `HTTP ${status}：站点拒绝非浏览器访问或需要登录，一般手动打开是正常的`,
    });
  }

  // 地址本身有问题
  if (status === 400 || status === 414) {
    return Object.assign({}, base, {
      status: 'dead',
      reason: `HTTP ${status}：请求被服务器拒绝，地址可能已失效`,
    });
  }

  // 5xx 多为临时故障
  if (status >= 500) {
    return Object.assign({}, base, {
      status: 'warn',
      reason: `HTTP ${status}：服务器错误，可能是临时故障，建议稍后复检`,
    });
  }

  return Object.assign({}, base, {
    status: 'warn',
    reason: `HTTP ${status}：无法确认页面是否正常`,
  });
}

/**
 * 判断跳转后的地址是否可以作为替换建议。
 * 目标为登录页或人机验证页时不给出建议，避免收藏被改成登录入口。
 */
function describeRedirect(rawUrl, finalUrl) {
  const targetHost = hostOf(finalUrl) || finalUrl;

  if (isLoginLike(finalUrl)) {
    return {
      status: 'warn',
      reason: `跳转到了登录 / 验证页（${targetHost}），原地址本身可用，不建议替换`,
    };
  }

  const sameHost = hostOf(rawUrl) === hostOf(finalUrl);
  return {
    status: 'redirect',
    reason: sameHost
      ? `已跳转到同站点的新地址：${targetHost}`
      : `跳转到其它站点：${targetHost}，确认无误再替换`,
    suggestion: finalUrl,
  };
}

/* 登录 / 鉴权 / 人机验证类页面识别：命中就不给"替换地址"的建议 */
function isLoginLike(url) {
  try {
    const u = new URL(url);
    const text = `${u.hostname}${u.pathname}`.toLowerCase();
    return /(^|[./_-])(login|logon|signin|sign-in|sign_in|passport|sso|cas|oauth|authorize|auth|captcha|unhuman|antispider)([./?=_#-]|$|\d)/.test(text);
  } catch (_) {
    return false;
  }
}

/* 探测：GET 只读响应头 */
async function probe(url, timeout) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      cache: 'no-store',
      credentials: 'omit',            // 不带 Cookie，避免影响登录态
      referrerPolicy: 'no-referrer',  // 不暴露来源
      signal: ctrl.signal,
    });

    // 只要响应头，正文立刻取消下载
    if (res.body && typeof res.body.cancel === 'function') {
      try {
        await res.body.cancel();
      } catch (_) {
        /* 某些响应无法取消，忽略 */
      }
    }

    return {
      kind: 'http',
      status: res.status,
      finalUrl: res.url,
      redirected: res.redirected,
    };
  } catch (err) {
    return { kind: 'error', name: err && err.name, message: (err && err.message) || String(err) };
  } finally {
    clearTimeout(timer);
  }
}

/* no-cors 复探，只判断可达性 */
async function probeOpaque(url, timeout) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), Math.max(4000, timeout / 2));
  try {
    await fetch(url, {
      method: 'GET',
      mode: 'no-cors',
      redirect: 'follow',
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal: ctrl.signal,
    });
    return { kind: 'opaque' };
  } catch (err) {
    return { kind: 'error', name: err && err.name, message: (err && err.message) || String(err) };
  } finally {
    clearTimeout(timer);
  }
}

/* http 死链 → 试探 https 版本 */
async function tryHttpsUpgrade(parsed, timeout) {
  if (parsed.protocol !== 'http:') return null;
  // 本地地址、纯 IP 不做升级尝试（大多没有 https）
  if (parsed.hostname === 'localhost' || /^[\d.]+$/.test(parsed.hostname)) return null;

  const alt = new URL(parsed.href);
  alt.protocol = 'https:';

  const r = await probe(alt.href, timeout);
  if (r.kind === 'http' && r.status >= 200 && r.status < 400) {
    return {
      status: 'dead',
      reason: '原 http 地址已失效，但 https 版本可以访问',
      suggestion: alt.href,
      httpStatus: r.status,
    };
  }
  return null;
}

/* ---------------- 小工具 ---------------- */
function parseHttpUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u;
  } catch (_) {
    return null;
  }
}

/* 归一化：忽略锚点和末尾斜杠，避免 https 跳转仅差一个 / 被误报为"可迁移" */
function normalizeUrl(url) {
  try {
    const u = new URL(url);
    u.hash = '';
    return u.href.replace(/\/+$/, '');
  } catch (_) {
    return String(url || '');
  }
}

function hostOf(url) {
  try {
    return new URL(url).host;
  } catch (_) {
    return '';
  }
}

/* 错误信息归类 */
function classifyNetworkError(first, opaque) {
  const text = `${(first && first.message) || ''} ${(opaque && opaque.message) || ''}`;

  // 域名本身不存在 → 确认失效
  if (/ERR_NAME_NOT_RESOLVED|ERR_NAME_RESOLUTION_FAILED/i.test(text)) {
    return { status: 'dead', reason: '域名解析失败，网站可能已经关闭或换了域名' };
  }
  // 服务器明确拒绝 → 确认失效
  if (/ERR_CONNECTION_REFUSED/i.test(text)) {
    return { status: 'dead', reason: '连接被拒绝，服务器可能已经下线' };
  }
  if (/ERR_CONNECTION_CLOSED|ERR_EMPTY_RESPONSE/i.test(text)) {
    return { status: 'dead', reason: '服务器没有返回任何内容' };
  }
  if (/ERR_CERT|ERR_SSL|SSL_ERROR|TLS/i.test(text)) {
    return { status: 'dead', reason: '证书错误或 HTTPS 握手失败' };
  }
  if (/ERR_TOO_MANY_REDIRECTS/i.test(text)) {
    return { status: 'dead', reason: '重定向次数过多，地址可能已失效' };
  }

  // 下面这些是"本机到不了"，跟链接本身好不好没关系 → 归到超时/网络类
  if (/ERR_INTERNET_DISCONNECTED/i.test(text)) {
    return { status: 'timeout', reason: '本机网络已断开，请检查网络后重新检测' };
  }
  if (/ERR_ADDRESS_UNREACHABLE|ERR_NETWORK_CHANGED|ERR_NETWORK_ACCESS_DENIED/i.test(text)) {
    return { status: 'timeout', reason: '网络不可达，可能是断网、切换网络或代理配置问题' };
  }
  if (/ERR_PROXY_CONNECTION_FAILED|ERR_TUNNEL_CONNECTION_FAILED/i.test(text)) {
    return { status: 'timeout', reason: '代理 / VPN 连接失败，不是链接本身的问题' };
  }
  if (/ERR_CONNECTION_TIMED_OUT|ERR_TIMED_OUT/i.test(text)) {
    return { status: 'timeout', reason: '连接超时，可能是站点响应慢或被网络拦截' };
  }

  // Chrome 跨站请求失败时通常只返回 "Failed to fetch"，拿不到细分原因。
  // 这类情况按网络问题处理，避免被误判为死链后批量删除。
  return {
    status: 'timeout',
    reason: '无法连接，且本机拿不到细分原因（可能是网络/代理问题，也可能站点已关闭），建议手动打开确认',
  };
}