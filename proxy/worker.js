/**
 * HumanWeb 中转站（Cloudflare Worker）
 *
 * 只做一件事：替浏览器抓取网页的原始 HTML，并加上允许跨域的响应头。
 * 解析、重组、净化全部在用户浏览器里完成，所以这里几乎不耗资源。
 *
 * 部署：把整个文件粘贴到 Cloudflare Worker 的编辑器里，点"部署"。
 * 如有需要，可在 Worker 的"设置 → 变量"里添加 ALLOWED_ORIGINS（逗号分隔）覆盖下面的默认值。
 */

// 允许调用本中转站的网站。只有这些网站的网页能用它。
const DEFAULT_ALLOWED_ORIGINS = [
  'https://zyb1313.github.io',
];

const MAX_BYTES = 5 * 1024 * 1024; // 单个网页最大 5 MB
const TIMEOUT_MS = 15000; // 抓取超时
const MAX_REDIRECTS = 5;

const DEFAULT_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36';

const HTML_TYPES = ['text/html', 'application/xhtml+xml', 'text/plain'];

export default {
  async fetch(request, env = {}) {
    const origin = request.headers.get('Origin');
    const allowed = allowedOrigins(env);
    const dev = env.DEV === '1';
    const originOk = origin ? allowed.includes(origin) : dev;
    const cors = corsHeaders(originOk && origin ? origin : null);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: originOk ? 204 : 403, headers: cors });
    }
    if (request.method !== 'GET') {
      return fail(405, 'method_not_allowed', '只支持 GET 请求', cors);
    }
    if (!originOk) {
      return fail(403, 'forbidden_origin', '这个中转站只允许 HumanWeb 网站使用', cors);
    }

    const target = new URL(request.url).searchParams.get('url');
    let url;
    try {
      url = new URL(target || '');
    } catch {
      return fail(400, 'invalid_url', '网址格式不正确', cors);
    }

    const forwardHeaders = {
      'User-Agent': request.headers.get('User-Agent') || DEFAULT_UA,
      Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
      'Accept-Language': request.headers.get('Accept-Language') || 'zh-CN,zh;q=0.9,en;q=0.8',
    };

    // 手动跟随重定向，每一跳都检查目标地址，防止被重定向到内网。
    let res;
    try {
      for (let hop = 0; ; hop++) {
        const blocked = checkTarget(url, dev);
        if (blocked) return fail(400, 'blocked_host', blocked, cors, url.href);

        res = await fetch(url.href, {
          headers: forwardHeaders,
          redirect: 'manual',
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });

        const loc = res.headers.get('Location');
        if (res.status >= 300 && res.status < 400 && loc) {
          if (hop >= MAX_REDIRECTS) return fail(508, 'too_many_redirects', '网页重定向次数过多', cors, url.href);
          url = new URL(loc, url);
          continue;
        }
        break;
      }
    } catch (err) {
      const timeout = err && (err.name === 'TimeoutError' || err.name === 'AbortError');
      return fail(
        504,
        timeout ? 'timeout' : 'upstream_unreachable',
        timeout ? '原网站响应太慢，已超时' : '无法连接到原网站',
        cors,
        url.href,
      );
    }

    const type = (res.headers.get('Content-Type') || '').toLowerCase();
    if (type && !HTML_TYPES.some((t) => type.includes(t))) {
      return fail(415, 'not_html', '这个链接不是网页（可能是文件、图片或视频）', cors, url.href, { contentType: type });
    }

    const declared = Number(res.headers.get('Content-Length') || 0);
    if (declared > MAX_BYTES) {
      return fail(413, 'too_large', '网页太大，超过 5 MB', cors, url.href);
    }

    // 边读边计数，超过上限就停止。
    const reader = res.body ? res.body.getReader() : null;
    const chunks = [];
    let size = 0;
    if (reader) {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_BYTES) {
          reader.cancel();
          return fail(413, 'too_large', '网页太大，超过 5 MB', cors, url.href);
        }
        chunks.push(value);
      }
    }
    const body = new Uint8Array(size);
    let offset = 0;
    for (const c of chunks) {
      body.set(c, offset);
      offset += c.byteLength;
    }

    return new Response(body, {
      status: 200,
      headers: {
        ...cors,
        'Content-Type': type || 'text/html',
        'Cache-Control': 'no-store',
        'X-HumanWeb-Final-URL': url.href,
        'X-HumanWeb-Status': String(res.status),
      },
    });
  },
};

function allowedOrigins(env) {
  if (env.ALLOWED_ORIGINS) {
    return env.ALLOWED_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean);
  }
  return DEFAULT_ALLOWED_ORIGINS;
}

function corsHeaders(origin) {
  const h = {
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Expose-Headers': 'X-HumanWeb-Final-URL, X-HumanWeb-Status, Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
  if (origin) h['Access-Control-Allow-Origin'] = origin;
  return h;
}

function fail(status, code, message, cors, finalUrl, extra) {
  return new Response(JSON.stringify({ error: code, message, finalUrl: finalUrl || null, ...extra }), {
    status,
    headers: { ...cors, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

/** 返回拒绝原因；地址可以访问时返回空字符串。 */
function checkTarget(url, dev) {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return '只支持 http 和 https 网址';
  if (url.username || url.password) return '网址里不能包含账号密码';
  if (url.port && !['80', '443', '8080', '8443'].includes(url.port) && !dev) return '不支持这个端口';
  if (dev) return '';

  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.lan') ||
    host.endsWith('.home.arpa') ||
    !host.includes('.') && !host.includes(':')
  ) {
    return '不能访问内网或本机地址';
  }
  if (isPrivateIPv4(host) || isPrivateIPv6(host)) return '不能访问内网或本机地址';
  return '';
}

function isPrivateIPv4(host) {
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) {
    // 拦截 0x7f.1、2130706433 这类非标准写法
    return /^(0x[0-9a-f]+|\d+)(\.(0x[0-9a-f]+|\d+)){0,3}$/i.test(host);
  }
  const [a, b] = [Number(m[1]), Number(m[2])];
  return (
    a === 0 || a === 10 || a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

function isPrivateIPv6(host) {
  if (!host.includes(':')) return false;
  const h = host.toLowerCase();
  if (h === '::' || h === '::1') return true;
  if (/^f[cd]/.test(h) || /^fe[89ab]/.test(h)) return true; // 唯一本地、链路本地
  const mapped = h.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isPrivateIPv4(mapped[1]);
  return h.startsWith('::ffff:');
}
