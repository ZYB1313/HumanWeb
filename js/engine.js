/*!
 * HumanWeb 适配引擎
 * 网页版和书签脚本共用。所有函数都接收要处理的 document 和 window，不依赖页面环境。
 */
(function (global) {
  'use strict';

  const VERSION = '1.0.0';
  const MAX_ELEMENTS = 12000;

  // ---------- 小工具 ----------

  const imp = (el, prop, val) => el.style.setProperty(prop, val, 'important');
  const text = (el) => (el && el.textContent ? el.textContent.replace(/\s+/g, ' ').trim() : '');
  const px = (v) => parseFloat(v) || 0;
  const isUi = (el) => !!(el.closest && el.closest('[data-hw-ui]'));
  const mark = (el, tag) => {
    const cur = el.getAttribute('data-hw-fix');
    if (!cur || !cur.split(' ').includes(tag)) el.setAttribute('data-hw-fix', cur ? cur + ' ' + tag : tag);
  };

  function labelOf(el) {
    return [el.id, typeof el.className === 'string' ? el.className : '', el.getAttribute('aria-label'), el.getAttribute('role')]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
  }

  function usableHref(a) {
    const raw = (a.getAttribute('href') || '').trim();
    if (!raw || raw === '#' || /^(javascript|vbscript|data):/i.test(raw)) return null;
    try {
      return new URL(raw, a.baseURI).href;
    } catch {
      return null;
    }
  }

  // ---------- 1. 解码与解析 ----------

  function charsetFrom(contentType) {
    const m = /charset\s*=\s*["']?([\w.:-]+)/i.exec(contentType || '');
    return m ? m[1].toLowerCase() : '';
  }

  /** 按网页声明的编码解码（支持 GBK、Big5 等），避免中文乱码。 */
  function decodeHtml(buffer, contentType) {
    const bytes = new Uint8Array(buffer);
    const bom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
    const head = new TextDecoder('windows-1252').decode(bytes.subarray(0, 4096));
    const m = /<meta[^>]+charset\s*=\s*["']?\s*([\w.:-]+)/i.exec(head);
    const metaCs = m ? m[1].toLowerCase() : '';
    const cs = bom ? 'utf-8' : charsetFrom(contentType) || metaCs || 'utf-8';
    const tryDecode = (label) => {
      try {
        return new TextDecoder(label).decode(bytes);
      } catch {
        return null;
      }
    };
    let out = tryDecode(cs) || tryDecode('utf-8');
    // 服务器声明了 UTF-8，但网页其实是 GBK 等编码：按网页自己声明的编码重新解码
    if (!bom && metaCs && metaCs !== cs && (out.match(/\uFFFD/g) || []).length > 8) {
      out = tryDecode(metaCs) || out;
    }
    return out;
  }

  function parse(html) {
    return new DOMParser().parseFromString(html, 'text/html');
  }

  // ---------- 2. 分析：空壳、框架页、内嵌数据 ----------

  function analyze(doc) {
    const result = { shell: false, textLength: 0, frameset: null, embedded: null };
    const frames = doc.querySelectorAll('frameset frame[src]');
    if (frames.length) {
      result.frameset = [...frames].map((f, i) => ({
        name: f.getAttribute('name') || f.getAttribute('title') || '框架 ' + (i + 1),
        href: new URL(f.getAttribute('src'), doc.baseURI).href,
      }));
      return result;
    }
    if (!doc.body) {
      result.shell = true;
      return result;
    }
    const clone = doc.body.cloneNode(true);
    clone.querySelectorAll('script,style,noscript,template,svg').forEach((e) => e.remove());
    const t = text(clone);
    result.textLength = t.length;
    const scripts = doc.querySelectorAll('script').length;
    const media = clone.querySelectorAll('img,video,picture').length;
    result.shell = t.length < 200 && media < 3 && scripts > 0;
    result.embedded = extractEmbedded(doc);
    return result;
  }

  /** 从 JSON-LD 等内嵌数据里找正文，给依赖脚本渲染的网页兜底。 */
  function extractEmbedded(doc) {
    let best = null;
    const visit = (node) => {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) return node.forEach(visit);
      if (node['@graph']) visit(node['@graph']);
      const body = node.articleBody || node.text;
      if (typeof body === 'string' && body.length > (best ? best.text.length : 80)) {
        best = {
          title: node.headline || node.name || '',
          byline: authorName(node.author),
          text: body,
        };
      }
    };
    doc.querySelectorAll('script[type="application/ld+json"]').forEach((s) => {
      try {
        visit(JSON.parse(s.textContent));
      } catch {
        /* 忽略格式不对的数据 */
      }
    });
    if (best) return best;
    const desc = doc.querySelector('meta[property="og:description"],meta[name="description"]');
    const title = doc.querySelector('meta[property="og:title"]');
    if (desc && desc.content && desc.content.length > 60) {
      return { title: (title && title.content) || doc.title || '', byline: '', text: desc.content, partial: true };
    }
    return null;
  }

  function authorName(a) {
    if (!a) return '';
    if (typeof a === 'string') return a;
    if (Array.isArray(a)) return a.map(authorName).filter(Boolean).join('、');
    return a.name || '';
  }

  // ---------- 3. 净化：去掉脚本，修复懒加载 ----------

  const LAZY_ATTRS = ['data-src', 'data-original', 'data-lazy-src', 'data-lazy', 'data-url', 'data-actualsrc', 'data-echo', 'data-hi-res-src', 'lazy-src', 'data-original-src'];
  const URL_ATTRS = ['href', 'src', 'action', 'formaction', 'xlink:href', 'poster', 'background', 'data', 'cite'];

  function isPlaceholder(src) {
    return !src || /^data:image\/(gif|png|svg)/i.test(src) || /(blank|spacer|placeholder|lazy|loading|grey|pixel)\.(gif|png|jpe?g|svg)/i.test(src);
  }

  /** 让靠脚本加载的图片直接显示出来。原网页和阅读模式都会用到。 */
  function fixLazyMedia(doc) {
    let count = 0;
    doc.querySelectorAll('img, source, iframe').forEach((el) => {
      const lazy = LAZY_ATTRS.map((a) => el.getAttribute(a)).find((v) => v && !/^data:/.test(v));
      const isSource = el.tagName === 'SOURCE';
      if (lazy && !isSource && isPlaceholder(el.getAttribute('src'))) {
        el.setAttribute('src', lazy);
        count++;
      }
      const lazySet = el.getAttribute('data-srcset') || el.getAttribute('data-lazy-srcset');
      if (lazySet && !el.getAttribute('srcset')) {
        el.setAttribute('srcset', lazySet);
        count++;
      }
      if (el.tagName === 'IMG') {
        el.removeAttribute('loading');
        if (el.classList.contains('lazyload') || el.classList.contains('lazy')) el.classList.add('lazyloaded', 'loaded');
      }
    });
    doc.querySelectorAll('[data-bg],[data-background-image],[data-background]').forEach((el) => {
      const bg = el.getAttribute('data-bg') || el.getAttribute('data-background-image') || el.getAttribute('data-background');
      if (bg && !el.style.backgroundImage) {
        el.style.backgroundImage = /^url\(/.test(bg) ? bg : 'url("' + bg.replace(/"/g, '%22') + '")';
        count++;
      }
    });
    // <noscript> 里的备用图片：去掉前面那张显示不出来的占位图
    doc.querySelectorAll('noscript').forEach((ns) => {
      if (!ns.querySelector('img')) return;
      const prev = ns.previousElementSibling;
      if (prev && prev.tagName === 'IMG' && isPlaceholder(prev.getAttribute('src'))) prev.remove();
    });
    return count;
  }

  /**
   * 去掉所有能执行代码的东西，并设置好基准地址。
   * 安全的关键是显示用的 iframe 不允许运行脚本，这里是第二道保险。
   */
  function sanitize(doc, finalUrl) {
    let base = finalUrl;
    const baseEl = doc.querySelector('base[href]');
    if (baseEl) {
      try {
        base = new URL(baseEl.getAttribute('href'), finalUrl).href;
      } catch {
        /* 保持原地址 */
      }
    }
    doc.querySelectorAll('base').forEach((b) => b.remove());

    // 常见的"异步加载样式"写法，脚本去掉后需要手动改成普通样式表
    doc.querySelectorAll('link[rel="preload"][as="style"]').forEach((l) => l.setAttribute('rel', 'stylesheet'));
    doc.querySelectorAll('link[rel="stylesheet"][media="print"][onload]').forEach((l) => l.setAttribute('media', 'all'));
    doc.querySelectorAll('link[disabled]').forEach((l) => l.removeAttribute('disabled'));

    doc.querySelectorAll('script, template, object, embed, applet, frame, frameset, portal').forEach((e) => e.remove());
    doc.querySelectorAll('meta[http-equiv], meta[name="viewport"], meta[charset], meta[name="referrer"]').forEach((e) => e.remove());
    doc.querySelectorAll('link').forEach((l) => {
      const rel = (l.getAttribute('rel') || '').toLowerCase();
      if (!/(^|\s)(stylesheet|icon|shortcut)(\s|$)/.test(rel)) l.remove();
    });

    // "请启用 JavaScript"之类的提示，在这里没有意义
    doc.querySelectorAll('noscript').forEach((ns) => {
      const t = text(ns);
      if (!ns.querySelector('img,picture,video') && /javascript|\bjs\b|脚本/i.test(t) && t.length < 400) ns.remove();
    });

    fixLazyMedia(doc);

    // 嵌入的视频、地图等在这里无法运行，换成一张可以点开的卡片
    doc.querySelectorAll('iframe').forEach((f) => {
      const src = f.getAttribute('src');
      let href = null;
      try {
        href = src ? new URL(src, base).href : null;
      } catch {
        href = null;
      }
      if (!href || !/^https?:/.test(href)) {
        f.remove();
        return;
      }
      const host = new URL(href).hostname.replace(/^www\./, '');
      const card = doc.createElement('a');
      card.className = 'hw-embed';
      card.href = href;
      card.setAttribute('data-hw-external', '1');
      const title = f.getAttribute('title') || (/youtube|youku|bilibili|vimeo|video/i.test(host) ? '嵌入视频' : '嵌入内容');
      card.innerHTML = '<span class="hw-embed-icon">▶</span><span class="hw-embed-text"><strong></strong><small></small></span>';
      card.querySelector('strong').textContent = title;
      card.querySelector('small').textContent = '在 ' + host + ' 打开';
      f.replaceWith(card);
    });

    for (const el of doc.getElementsByTagName('*')) {
      for (const attr of [...el.attributes]) {
        const name = attr.name.toLowerCase();
        if (name.startsWith('on') || name === 'srcdoc' || name === 'nonce' || name === 'integrity') {
          el.removeAttribute(attr.name);
        } else if (URL_ATTRS.includes(name) && /^\s*(javascript|vbscript|data:text\/html)/i.test(attr.value)) {
          el.removeAttribute(attr.name);
        }
      }
    }

    const head = doc.head || doc.documentElement.insertBefore(doc.createElement('head'), doc.body);
    const metas = [
      ['meta', { 'http-equiv': 'Content-Security-Policy', content: "script-src 'none'; object-src 'none'; frame-src 'none'; worker-src 'none'" }],
      ['meta', { name: 'viewport', content: 'width=device-width, initial-scale=1' }],
      ['meta', { name: 'referrer', content: 'no-referrer' }],
      ['base', { href: base }],
    ];
    metas.reverse().forEach(([tag, attrs]) => {
      const m = doc.createElement(tag);
      Object.entries(attrs).forEach(([k, v]) => m.setAttribute(k, v));
      head.insertBefore(m, head.firstChild);
    });
    return { base };
  }

  function serialize(doc) {
    return '<!DOCTYPE html>\n' + doc.documentElement.outerHTML;
  }

  // ---------- 4. 修复样式 ----------

  const REPAIR_CSS = `
html{-webkit-text-size-adjust:100%!important;text-size-adjust:100%!important;overflow-y:auto!important}
html,body{max-width:100%!important;min-width:0!important}
body{overflow-wrap:break-word;overflow-y:visible!important;opacity:1!important;visibility:visible!important}
img,video,canvas,picture,iframe,embed,object,input,select,textarea{max-width:100%!important}
img,video{height:auto!important}
svg{max-width:100%}
pre{white-space:pre-wrap!important;overflow-wrap:anywhere!important;max-width:100%!important}
table{max-width:100%}
.hw-table-scroll{display:block!important;max-width:100%!important;overflow-x:auto!important;-webkit-overflow-scrolling:touch;margin:0 0 1em}
.hw-table-scroll>table{max-width:none!important;margin:0!important}
table.hw-cards,table.hw-cards>*,table.hw-cards>*>tr,table.hw-cards td,table.hw-cards th{display:block!important;width:auto!important;max-width:100%!important;height:auto!important}
table.hw-cards>thead{display:none!important}
table.hw-cards tr{border:1px solid rgba(127,127,127,.3)!important;border-radius:10px!important;margin:0 0 12px!important;padding:6px 12px!important}
table.hw-cards td,table.hw-cards th{border:0!important;padding:6px 0!important;text-align:left!important}
table.hw-cards td[data-hw-label]{display:grid!important;grid-template-columns:minmax(72px,38%) minmax(0,1fr);gap:12px;align-items:baseline;white-space:normal!important}
table.hw-cards td[data-hw-label]::before{content:attr(data-hw-label);font-size:.85em;opacity:.6}
table.hw-cards tr>td:first-child{font-weight:600;border-bottom:1px solid rgba(127,127,127,.18)!important;margin-bottom:4px!important}
[data-hw-flat],[data-hw-flat]>tbody,[data-hw-flat]>thead,[data-hw-flat]>tfoot,[data-hw-flat]>*>tr,[data-hw-flat]>*>tr>td,[data-hw-flat]>*>tr>th{display:block!important;width:auto!important;max-width:100%!important;height:auto!important;box-sizing:border-box!important}
.hw-tab-heading{font-weight:700;font-size:1.05em;margin:1.2em 0 .5em;padding-bottom:.3em;border-bottom:2px solid rgba(127,127,127,.25)}
details.hw-acc,details.hw-fold{margin:.6em 0;border:1px solid rgba(127,127,127,.28);border-radius:10px;padding:0 12px}
details.hw-acc>summary,details.hw-fold>summary{cursor:pointer;padding:12px 0;font-weight:600;list-style-position:inside}
details.hw-acc[open]>summary,details.hw-fold[open]>summary{border-bottom:1px solid rgba(127,127,127,.2);margin-bottom:8px}
details.hw-fold{background:rgba(127,127,127,.06)}
a.hw-embed{display:flex!important;align-items:center;gap:12px;max-width:100%;margin:1em 0;padding:14px 16px;border:1px solid rgba(127,127,127,.3);border-radius:12px;text-decoration:none!important;color:inherit!important;background:rgba(127,127,127,.07);box-sizing:border-box}
.hw-embed-icon{display:inline-grid;place-items:center;width:40px;height:40px;flex:none;border-radius:50%;background:#0d7377;color:#fff;font-size:14px}
.hw-embed-text{display:flex;flex-direction:column;min-width:0}
.hw-embed-text small{opacity:.65}
`;

  function injectRepairCss(doc) {
    if (doc.getElementById('hw-repair-css')) return;
    const style = doc.createElement('style');
    style.id = 'hw-repair-css';
    style.textContent = REPAIR_CSS;
    (doc.head || doc.documentElement).appendChild(style);
  }

  // ---------- 5. 固定、吸顶、遮罩 ----------

  const OVERLAY_RE = /cookie|consent|gdpr|modal|popup|pop-up|overlay|newsletter|subscribe|paywall|interstitial|lightbox|advert|\bads?\b|app-banner|smart-?banner|download-?app|open-?in-?app|privacy-?banner|notice-?bar|backdrop|mask/;

  function handleFixed(doc, win, report) {
    const vw = doc.documentElement.clientWidth;
    const vh = win.innerHeight || doc.documentElement.clientHeight;
    const all = doc.body ? doc.body.getElementsByTagName('*') : [];
    const actions = [];
    for (let i = 0; i < all.length && i < MAX_ELEMENTS; i++) {
      const el = all[i];
      if (isUi(el)) continue;
      const cs = win.getComputedStyle(el);
      if (cs.position !== 'fixed' && cs.position !== 'sticky') continue;
      if (cs.display === 'none' || cs.visibility === 'hidden') continue;
      const r = el.getBoundingClientRect();
      const w = Math.max(0, Math.min(r.right, vw) - Math.max(r.left, 0));
      const h = Math.max(0, Math.min(r.bottom, vh) - Math.max(r.top, 0));
      const coverage = (w * h) / (vw * vh);
      if (coverage === 0) continue;
      const label = labelOf(el);
      const dialog = el.getAttribute('role') === 'dialog' || el.getAttribute('aria-modal') === 'true';
      const content = text(el).length > 300 || el.querySelectorAll('a[href]').length >= 6;
      if (cs.position === 'fixed' && (dialog || OVERLAY_RE.test(label) || coverage > 0.5)) {
        actions.push([el, coverage > 0.5 && content && !dialog && !OVERLAY_RE.test(label) ? 'static' : 'hide', r, cs.position]);
      } else if (r.height > (cs.position === 'fixed' ? Math.max(80, vh * 0.12) : vh * 0.25)) {
        actions.push([el, 'static', r, cs.position]);
      }
    }
    // 固定在顶部的横条改成普通元素后，原网页为它预留的上边距就多余了
    const topBars = actions.filter(([, act, r, pos]) => act === 'static' && pos === 'fixed' && r.top <= 2).map(([, , r]) => r.height);
    if (topBars.length && doc.body) {
      const h = Math.max(...topBars);
      const holders = [doc.documentElement, doc.body, ...[...doc.body.children].slice(0, 6)];
      for (const el of holders) {
        if (actions.some(([a]) => a === el)) continue;
        const ecs = win.getComputedStyle(el);
        if (Math.abs(px(ecs.paddingTop) - h) <= 8) imp(el, 'padding-top', '0');
        if (Math.abs(px(ecs.marginTop) - h) <= 8) imp(el, 'margin-top', '0');
      }
    }
    for (const [el, act] of actions) {
      if (act === 'hide') {
        imp(el, 'display', 'none');
        mark(el, 'overlay');
        report.overlays++;
      } else {
        imp(el, 'position', 'relative');
        imp(el, 'top', 'auto');
        imp(el, 'bottom', 'auto');
        imp(el, 'transform', 'none');
        mark(el, 'unfixed');
        report.unfixed++;
      }
    }
    // 弹窗常用来锁住滚动的写法
    const b = doc.body;
    if (b) {
      const bcs = win.getComputedStyle(b);
      if (bcs.position === 'fixed') {
        imp(b, 'position', 'static');
        imp(b, 'top', 'auto');
      }
      if (bcs.overflowY === 'hidden' || win.getComputedStyle(doc.documentElement).overflowY === 'hidden') {
        imp(b, 'overflow-y', 'visible');
        imp(doc.documentElement, 'overflow-y', 'auto');
      }
    }
  }

  // ---------- 6. 溢出修复 ----------

  function isDataTable(table) {
    if (table.querySelector('table')) return false;
    if (table.querySelector('th, thead, caption')) return true;
    const rows = table.rows;
    if (rows.length < 3) return false;
    const cols = rows[0].cells.length;
    if (cols < 2) return false;
    let uniform = 0;
    for (const row of rows) if (row.cells.length === cols) uniform++;
    return uniform / rows.length > 0.8 && text(table).length / (rows.length * cols) < 80;
  }

  function cardifyTable(table) {
    const rows = [...table.rows];
    let headers = [];
    const headRow = (table.tHead && table.tHead.rows[0]) || (rows[0] && [...rows[0].cells].every((c) => c.tagName === 'TH') ? rows[0] : null);
    if (headRow) headers = [...headRow.cells].map(text);
    if (headers.length < 2) return false;
    for (const row of rows) {
      if (row === headRow) {
        imp(row, 'display', 'none');
        continue;
      }
      [...row.cells].forEach((cell, i) => {
        if (headers[i] && cell.tagName === 'TD') cell.setAttribute('data-hw-label', headers[i]);
      });
    }
    table.classList.add('hw-cards');
    return true;
  }

  function wrapScroll(table) {
    if (table.parentElement && table.parentElement.classList.contains('hw-table-scroll')) return;
    const wrap = table.ownerDocument.createElement('div');
    wrap.className = 'hw-table-scroll';
    table.parentNode.insertBefore(wrap, table);
    wrap.appendChild(table);
  }

  function flattenLayoutTable(table) {
    table.setAttribute('data-hw-flat', '');
    for (const el of [table, ...table.querySelectorAll(':scope > * > tr > td, :scope > * > tr > th')]) {
      el.removeAttribute('width');
      el.removeAttribute('nowrap');
    }
  }

  /** 读一遍所有元素，找出超出屏幕的；然后统一修改。返回修改的数量。 */
  function fixOverflowPass(doc, win, report) {
    const vw = doc.documentElement.clientWidth;
    const sx = win.scrollX || 0;
    const all = doc.body ? doc.body.getElementsByTagName('*') : [];
    const skip = new Set();
    const found = [];
    for (let i = 0; i < all.length && i < MAX_ELEMENTS; i++) {
      const el = all[i];
      const parent = el.parentElement;
      if (parent && skip.has(parent)) {
        skip.add(el);
        continue;
      }
      if (isUi(el)) {
        skip.add(el);
        continue;
      }
      const cs = win.getComputedStyle(el);
      if (cs.display === 'none') {
        skip.add(el);
        continue;
      }
      const r = el.getBoundingClientRect();
      // 只有能自己横向滚动的容器才跳过；overflow:hidden 会把内容裁掉，必须修
      const ox = cs.overflowX;
      const clips = (ox === 'auto' || ox === 'scroll') && el !== doc.body && el !== doc.documentElement;
      if (cs.position === 'fixed' && (r.right <= 0 || r.left >= vw)) {
        skip.add(el); // 故意藏在屏幕外的菜单
        continue;
      }
      if ((r.width || r.height) && (r.right + sx > vw + 1 || r.left + sx < -1)) {
        const pcs = parent ? win.getComputedStyle(parent) : null;
        found.push({
          parent,
          parentFlexRow: !!pcs && /flex/.test(pcs.display) && pcs.flexDirection.startsWith('row') && pcs.flexWrap === 'nowrap',
          parentGrid: !!pcs && /grid/.test(pcs.display),
          el,
          tag: el.tagName,
          r,
          display: cs.display,
          position: cs.position,
          width: cs.width,
          float: cs.cssFloat || cs.float,
          flexDirection: cs.flexDirection,
          whiteSpace: cs.whiteSpace,
          marginLeft: px(cs.marginLeft),
          visibility: cs.visibility,
          opacity: cs.opacity,
        });
      }
      if (clips) skip.add(el); // 自带滚动或裁剪的容器，里面的内容不会撑宽页面
    }

    const narrow = vw < 640;
    let changed = 0;
    for (const f of found) {
      const { el, tag } = f;
      if (!el.isConnected) continue;
      changed++;
      if (!(el.getAttribute('data-hw-fix') || '').includes('overflow')) report.overflow++;
      mark(el, 'overflow');
      if (f.visibility === 'hidden' || f.opacity === '0') {
        if (f.position === 'absolute' || f.position === 'fixed') {
          imp(el, 'max-width', '100vw');
          imp(el, 'right', 'auto');
          imp(el, 'left', '0');
        }
        continue;
      }
      // 子元素本身不宽，是父容器不让它们换行
      if (f.parent && f.parent !== doc.body && !isUi(f.parent)) {
        if (f.parentFlexRow) {
          imp(f.parent, 'flex-wrap', 'wrap');
          report.columns++;
        } else if (f.parentGrid && f.r.width < vw) {
          imp(f.parent, 'grid-template-columns', 'repeat(auto-fit,minmax(min(100%,' + Math.round(Math.min(f.r.width, vw)) + 'px),1fr))');
          imp(f.parent, 'grid-template-areas', 'none');
          for (const c of f.parent.children) imp(c, 'grid-area', 'auto');
        }
      }
      if (/^(IMG|VIDEO|CANVAS|SVG|PICTURE|IFRAME|EMBED|OBJECT)$/i.test(tag)) {
        imp(el, 'max-width', '100%');
        if (tag !== 'svg' && tag !== 'CANVAS') imp(el, 'height', 'auto');
        continue;
      }
      if (tag === 'TABLE') {
        if (isDataTable(el)) {
          if (narrow && el.rows.length && el.rows[0].cells.length >= 3 && cardifyTable(el)) report.tables++;
          else {
            wrapScroll(el);
            report.tables++;
          }
        } else {
          flattenLayoutTable(el);
          report.columns++;
        }
        continue;
      }
      if (tag === 'PRE' || tag === 'CODE' || tag === 'TEXTAREA') {
        imp(el, 'white-space', 'pre-wrap');
        imp(el, 'overflow-wrap', 'anywhere');
        imp(el, 'max-width', '100%');
        continue;
      }
      if (/^(TD|TH|TR|TBODY|THEAD)$/.test(tag)) {
        const t = el.closest('table');
        if (t && !t.hasAttribute('data-hw-flat') && !isDataTable(t)) flattenLayoutTable(t);
        continue;
      }
      imp(el, 'max-width', '100%');
      imp(el, 'min-width', '0');
      imp(el, 'box-sizing', 'border-box');
      if (f.r.width > vw - 1) imp(el, 'width', 'auto');
      if (f.display === 'flex' || f.display === 'inline-flex') {
        if (f.flexDirection.startsWith('row')) imp(el, 'flex-wrap', 'wrap');
        report.columns++;
      } else if (f.display === 'grid' || f.display === 'inline-grid') {
        imp(el, 'grid-template-columns', 'minmax(0,1fr)');
        imp(el, 'grid-template-areas', 'none');
        for (const c of el.children) {
          imp(c, 'grid-column', 'auto');
          imp(c, 'grid-row', 'auto');
          imp(c, 'grid-area', 'auto');
        }
        report.columns++;
      } else if (/^inline/.test(f.display) || f.display === 'table-cell') {
        imp(el, 'display', 'block');
      }
      if (f.float && f.float !== 'none') {
        imp(el, 'float', 'none');
        report.columns++;
      }
      if (f.marginLeft > 20 && f.r.right > vw) imp(el, 'margin-left', '0');
      if (f.whiteSpace === 'nowrap' || f.whiteSpace === 'pre') imp(el, 'white-space', 'normal');
      imp(el, 'overflow-wrap', 'anywhere');
      if (f.position === 'absolute' && f.r.width < vw) {
        imp(el, 'left', '0');
        imp(el, 'right', 'auto');
      }
    }
    return changed;
  }

  /** 窄屏上，多列布局挤成一条条细长列时，改成上下排列。 */
  function fixSquish(doc, win, report) {
    const vw = doc.documentElement.clientWidth;
    if (vw >= 700) return;
    const all = doc.body ? doc.body.getElementsByTagName('*') : [];
    const todo = [];
    for (let i = 0; i < all.length && i < MAX_ELEMENTS; i++) {
      const el = all[i];
      if (el.children.length < 2 || isUi(el)) continue;
      const cs = win.getComputedStyle(el);
      const flexRow = (cs.display === 'flex' || cs.display === 'inline-flex') && cs.flexDirection.startsWith('row');
      const grid = cs.display === 'grid' || cs.display === 'inline-grid';
      if (!flexRow && !grid) continue;
      let narrowKids = 0;
      for (const c of el.children) {
        const w = c.getBoundingClientRect().width;
        if (w > 0 && w < Math.min(150, vw * 0.4) && text(c).length > 80) narrowKids++;
      }
      if (narrowKids) todo.push([el, flexRow]);
    }
    for (const [el, flexRow] of todo) {
      if (flexRow) {
        imp(el, 'flex-wrap', 'wrap');
        for (const c of el.children) {
          imp(c, 'flex', '1 1 100%');
          imp(c, 'max-width', '100%');
          imp(c, 'width', 'auto');
        }
      } else {
        imp(el, 'grid-template-columns', 'minmax(0,1fr)');
        imp(el, 'grid-template-areas', 'none');
        for (const c of el.children) imp(c, 'grid-area', 'auto');
      }
      mark(el, 'stacked');
      report.columns++;
    }
    // 并排浮动的窄栏
    for (const t of doc.querySelectorAll('table:not([data-hw-flat])')) {
      if (isDataTable(t) || isUi(t)) continue;
      const cells = t.querySelectorAll(':scope > * > tr > td');
      if (cells.length < 2) continue;
      const thin = [...cells].some((c) => c.getBoundingClientRect().width < 120 && text(c).length > 100);
      if (thin) {
        flattenLayoutTable(t);
        report.columns++;
      }
    }
  }

  // ---------- 7. 交互重建 ----------

  /** 去掉"展开全文"类的高度限制。 */
  function unclamp(doc, win, report) {
    const all = doc.body ? doc.body.getElementsByTagName('*') : [];
    const todo = [];
    for (let i = 0; i < all.length && i < MAX_ELEMENTS; i++) {
      const el = all[i];
      if (isUi(el) || el.hasAttribute('data-hw-clamp')) continue; // 精简模式自己的折叠，不要解除
      const cs = win.getComputedStyle(el);
      const clamp = cs.webkitLineClamp && cs.webkitLineClamp !== 'none';
      const capped = cs.maxHeight !== 'none' && cs.overflowY === 'hidden' && el.scrollHeight > el.clientHeight + 30;
      const len = clamp || capped ? text(el).length : 0;
      if ((clamp && len > 40) || (capped && len > 150)) todo.push([el, cs.display]);
    }
    const MORE_RE = /^(展开|展开全文|阅读全文|查看全文|显示全部|查看更多|展开更多|全文|read more|show more|continue reading|see more|more)\s*[>›»…\.]*$/i;
    for (const [el, display] of todo) {
      imp(el, '-webkit-line-clamp', 'unset');
      imp(el, 'line-clamp', 'unset');
      imp(el, 'max-height', 'none');
      imp(el, 'overflow', 'visible');
      if (display === '-webkit-box' || display === '-webkit-inline-box') imp(el, 'display', 'block');
      mark(el, 'unclamped');
      report.unclamped++;
      const sib = el.nextElementSibling;
      if (sib && MORE_RE.test(text(sib)) && !usableHref(sib.tagName === 'A' ? sib : sib.querySelector('a') || sib)) imp(sib, 'display', 'none');
    }
  }

  function showEl(el) {
    el.removeAttribute('hidden');
    el.removeAttribute('aria-hidden');
    imp(el, 'display', 'block');
    imp(el, 'visibility', 'visible');
    imp(el, 'opacity', '1');
    imp(el, 'height', 'auto');
    imp(el, 'max-height', 'none');
    imp(el, 'overflow', 'visible');
    imp(el, 'transform', 'none');
    imp(el, 'position', 'static');
  }

  function targetOf(trigger, doc) {
    let sel = trigger.getAttribute('aria-controls');
    if (sel) {
      const ids = sel.split(/\s+/);
      const el = doc.getElementById(ids[0]);
      if (el) return el;
    }
    sel = trigger.getAttribute('data-target') || trigger.getAttribute('data-bs-target') || trigger.getAttribute('href') || '';
    if (/^#[\w-]+$/.test(sel)) return doc.getElementById(sel.slice(1));
    return null;
  }

  /** 选项卡：把所有面板都显示出来，每个面板前加上它的标题。 */
  function rebuildTabs(doc, report) {
    const TAB_SEL = '[role="tab"],[data-toggle="tab"],[data-bs-toggle="tab"],[data-toggle="pill"],[data-bs-toggle="pill"]';
    const lists = new Set(doc.querySelectorAll('[role="tablist"]'));
    doc.querySelectorAll(TAB_SEL).forEach((t) => {
      if (!t.closest('[role="tablist"]')) {
        const l = t.closest('ul,ol') || t.parentElement;
        if (l) lists.add(l);
      }
    });
    for (const list of lists) {
      if (isUi(list) || list.hasAttribute('data-hw-tabs')) continue;
      const pairs = [];
      for (const tab of list.querySelectorAll(TAB_SEL)) {
        const panel = targetOf(tab, doc);
        if (panel && !panel.contains(list) && !pairs.some((p) => p.panel === panel)) pairs.push({ tab, panel });
      }
      if (pairs.length < 2) continue;
      list.setAttribute('data-hw-tabs', '');
      for (const { tab, panel } of pairs) {
        showEl(panel);
        const h = doc.createElement('div');
        h.className = 'hw-tab-heading';
        h.textContent = text(tab) || tab.getAttribute('aria-label') || '内容';
        panel.parentNode.insertBefore(h, panel);
      }
      imp(list, 'display', 'none');
      report.tabs++;
    }
  }

  /** 折叠面板：换成不需要脚本就能展开的原生折叠组件。 */
  function rebuildAccordions(doc, win, report) {
    const triggers = doc.querySelectorAll('[aria-controls][aria-expanded],[data-toggle="collapse"],[data-bs-toggle="collapse"]');
    const done = new Set();
    for (const t of triggers) {
      if (isUi(t) || t.closest('[role="tablist"],[data-hw-nav],header,[role="banner"],nav,[data-hw-tabs]')) continue;
      const target = targetOf(t, doc);
      if (!target || done.has(target) || target.contains(t) || t.contains(target) || target.closest('nav,[data-hw-nav]')) continue;
      if (target.tagName === 'DETAILS' || target.closest('details.hw-acc')) continue;
      done.add(target);
      const cs = win.getComputedStyle(target);
      const collapsed = target.hidden || cs.display === 'none' || target.getBoundingClientRect().height < 2 || t.getAttribute('aria-expanded') === 'false';
      const d = doc.createElement('details');
      d.className = 'hw-acc';
      if (!collapsed) d.open = true;
      const s = doc.createElement('summary');
      s.textContent = (text(t) || t.getAttribute('aria-label') || '展开').slice(0, 140);
      d.appendChild(s);
      target.parentNode.insertBefore(d, target);
      d.appendChild(target);
      showEl(target);
      const holder = t.parentElement;
      imp(t, 'display', 'none');
      if (holder && holder !== d.parentElement && /^H[1-6]$/.test(holder.tagName) && text(holder) === text(t)) imp(holder, 'display', 'none');
      report.accordions++;
    }
  }

  // ---------- 8. 导航提取（重组模式） ----------

  const NAV_SEL = [
    'nav', '[role="navigation"]', '[role="menubar"]', 'header', '[role="banner"]',
    '#nav', '#menu', '#navigation', '#navbar', '#main-menu', '#mainmenu', '#topnav', '#top-nav',
    '.nav', '.navbar', '.menu', '.main-menu', '.navigation', '.site-nav', '.site-navigation', '.primary-menu', '.topnav', '.top-nav', '.main-nav', '.global-nav',
  ].join(',');
  const TOGGLE_RE = /hamburger|burger|menu-?toggle|nav-?toggle|navbar-?toggler|toggle-?nav|toggle-?menu|mobile-?menu-?(btn|button|toggle|trigger)|menu-?(btn|button|trigger|icon)|offcanvas-?toggle/;

  function mainContent(doc) {
    const cands = [...doc.querySelectorAll('main,[role="main"],article,#content,#main,.content,.main,.post,.article,#article')];
    let best = null;
    let bestLen = 0;
    for (const c of cands) {
      if (c.closest('nav,header,footer,aside')) continue;
      const len = text(c).length;
      if (len > bestLen) {
        best = c;
        bestLen = len;
      }
    }
    return bestLen > 200 ? best : doc.body;
  }

  function topLists(root) {
    return [...root.querySelectorAll('ul,ol,[role="menu"],[role="menubar"]')].filter((l) => {
      const outer = l.parentElement && l.parentElement.closest('ul,ol,[role="menu"],[role="menubar"]');
      return !outer || !root.contains(outer) || outer === root;
    }).filter((l) => l !== root);
  }

  function itemLabel(li) {
    const nested = li.querySelector('ul,ol,[role="menu"]');
    const cands = li.querySelectorAll('a,button,[role="menuitem"],span,strong,b,h2,h3,h4,h5,div,p');
    for (const c of cands) {
      if (nested && nested.contains(c)) continue;
      const t = text(c) || (c.querySelector('img[alt]') ? c.querySelector('img[alt]').alt : '') || c.getAttribute('aria-label') || c.getAttribute('title');
      if (t && t.length <= 80) {
        const link = c.tagName === 'A' ? c : c.closest('a') || [...c.querySelectorAll('a')].find((a) => !nested || !nested.contains(a)) || null;
        return { label: t, link };
      }
    }
    const own = [...li.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join(' ').replace(/\s+/g, ' ').trim();
    return own ? { label: own.slice(0, 80), link: null } : null;
  }

  function itemsFromList(list, depth) {
    const items = [];
    const lis = [...list.children].filter((c) => c.tagName === 'LI' || c.getAttribute('role') === 'menuitem' || c.getAttribute('role') === 'none');
    for (const li of lis) {
      const info = itemLabel(li);
      const children = depth < 4 ? topLists(li).flatMap((l) => itemsFromList(l, depth + 1)) : [];
      if (!info && !children.length) continue;
      items.push({
        label: info ? info.label : '更多',
        href: info && info.link ? usableHref(info.link) : null,
        children,
      });
    }
    return items;
  }

  function flatLinks(root) {
    const seen = new Set();
    const out = [];
    for (const a of root.querySelectorAll('a[href]')) {
      const href = usableHref(a);
      const label = text(a) || a.getAttribute('aria-label') || a.getAttribute('title') || (a.querySelector('img[alt]') || {}).alt || '';
      if (!href || !label || label.length > 80) continue;
      const key = href + '|' + label;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ label, href, children: [] });
    }
    return out;
  }

  function countItems(items) {
    return items.reduce((n, i) => n + 1 + countItems(i.children), 0);
  }

  /**
   * 找出网站导航，整理成多级菜单数据。
   * 也会找到被汉堡按钮藏起来的菜单——内容其实已经在 HTML 里了。
   */
  function extractNav(doc) {
    const main = mainContent(doc);
    const cands = [...doc.querySelectorAll(NAV_SEL)].filter((el) => {
      if (isUi(el) || el.closest('footer,[role="contentinfo"]')) return false;
      if (main !== doc.body && (el.contains(main) || main.contains(el))) return false;
      const links = el.querySelectorAll('a[href]').length;
      if (links < 3) return false;
      const t = text(el).length;
      return t < 4000 && t / links < 60;
    });
    // 老式网站：正文前面一长串链接的列表
    for (const l of doc.querySelectorAll('body ul, body ol')) {
      if (cands.some((c) => c.contains(l)) || l.closest('footer,article,main,aside,[data-hw-ui]')) continue;
      const lis = [...l.children].filter((c) => c.tagName === 'LI');
      if (lis.length < 5 || !lis.every((li) => li.querySelector('a[href]') && text(li).length < 40)) continue;
      if (main !== doc.body && !(l.compareDocumentPosition(main) & 4)) continue;
      cands.push(l);
    }

    // 老式网站：一行用竖线隔开的链接栏，比如 <td>首页 | 新闻 | 关于</td>
    const bars = [];
    for (const el of doc.querySelectorAll('body td, body div, body p, body center')) {
      if (cands.some((c) => c.contains(el) || el.contains(c)) || el.closest('footer,article,main,[data-hw-ui]')) continue;
      if (el.querySelector('table,ul,ol,div,p,h1,h2,h3')) continue;
      const links = [...el.querySelectorAll('a[href]')];
      if (links.length < 4) continue;
      const bare = (s) => s.replace(/[\s|｜·•/\\\-–—,，、·]+/g, '').length;
      const all = bare(text(el));
      const inLinks = links.reduce((n, a) => n + bare(text(a)), 0);
      if (all > 400 || inLinks / Math.max(all, 1) < 0.6) continue;
      if (main !== doc.body && !(el.compareDocumentPosition(main) & 4)) continue;
      bars.push(el);
    }
    cands.push(...bars.slice(0, 2));

    cands.sort((a, b) => b.querySelectorAll('a[href]').length - a.querySelectorAll('a[href]').length);
    const chosen = [];
    for (const c of cands) {
      if (chosen.some((x) => x.contains(c) || c.contains(x))) continue;
      chosen.push(c);
      if (chosen.length >= 3) break;
    }
    chosen.sort((a, b) => (a.compareDocumentPosition(b) & 4 ? -1 : 1));

    const sections = [];
    const hide = [];
    const usedHrefs = new Set();
    chosen.forEach((region, idx) => {
      const lists = topLists(region);
      let items = lists.length ? lists.flatMap((l) => itemsFromList(l, 0)) : flatLinks(region);
      const dedupe = (arr) =>
        arr.filter((i) => {
          i.children = dedupe(i.children);
          if (!i.href) return i.children.length > 0 || false;
          if (usedHrefs.has(i.href) && !i.children.length) return false;
          usedHrefs.add(i.href);
          return true;
        });
      items = dedupe(items);
      if (countItems(items) < 3) return;
      const name = region.getAttribute('aria-label') || '';
      sections.push({ title: name || (idx === 0 ? '主导航' : '更多链接'), items });
      const hasForm = region.querySelector('form,input[type="search"],input[type="text"]');
      const isNavTag = region.tagName === 'NAV' || region.getAttribute('role') === 'navigation' || region.tagName === 'UL' || region.tagName === 'OL' || bars.includes(region);
      if (isNavTag && !hasForm) hide.push(region);
      else hide.push(...(lists.length ? lists : []));
      region.setAttribute('data-hw-nav', '');
    });

    const toggles = [];
    if (sections.length) {
      for (const b of doc.querySelectorAll('button,[role="button"],a,label,div,span')) {
        if (isUi(b)) continue;
        const label = labelOf(b);
        const target = targetOf(b, doc);
        const controlsNav = target && hide.some((h) => h === target || target.contains(h) || h.contains(target));
        if (controlsNav || (TOGGLE_RE.test(label) && text(b).length < 20 && !b.querySelector('ul'))) toggles.push(b);
      }
    }
    return { sections, hide, toggles, total: sections.reduce((n, s) => n + countItems(s.items), 0) };
  }

  /** 窄屏上把侧边栏收进折叠块，放在原位置。 */
  function foldSidebars(doc, report) {
    if (doc.documentElement.clientWidth >= 900) return;
    const main = mainContent(doc);
    const sel = 'aside,[role="complementary"],[id*="sidebar" i],[class*="sidebar" i],[id*="side-bar" i],[class*="side-bar" i]';
    for (const el of doc.querySelectorAll(sel)) {
      if (isUi(el) || el.closest('details.hw-fold,[data-hw-nav]') || el.hasAttribute('data-hw-nav')) continue;
      if (main !== doc.body && (el.contains(main) || main.contains(el))) continue;
      if (el.parentElement && el.parentElement.closest(sel)) continue;
      if (text(el).length < 20 || text(el).length > 8000) continue;
      const d = doc.createElement('details');
      d.className = 'hw-fold';
      const s = doc.createElement('summary');
      const h = el.querySelector('h2,h3,h4');
      s.textContent = '侧边栏' + (h && text(h).length < 30 ? '：' + text(h) : '');
      d.appendChild(s);
      el.parentNode.insertBefore(d, el);
      d.appendChild(el);
      report.sidebars++;
    }
  }

  // ---------- 9. 目录 ----------

  function buildToc(doc, win) {
    const root = mainContent(doc);
    const heads = [...root.querySelectorAll('h1,h2,h3,h4')].filter((h) => {
      if (isUi(h) || h.closest('nav,footer,[data-hw-nav],details.hw-fold')) return false;
      const t = text(h);
      if (!t || t.length > 120) return false;
      return win.getComputedStyle(h).display !== 'none' && h.getBoundingClientRect().height > 0;
    });
    if (heads.length < 3) return [];
    const minLevel = Math.min(...heads.map((h) => +h.tagName[1]));
    return heads.map((h, i) => {
      if (!h.id) h.id = 'hw-h-' + i;
      return { id: h.id, text: text(h), level: +h.tagName[1] - minLevel };
    });
  }

  // ---------- 10. 其他检测 ----------

  function detectCanvas(doc, win) {
    const vw = doc.documentElement.clientWidth;
    const vh = win.innerHeight;
    return [...doc.querySelectorAll('canvas')].some((c) => {
      const r = c.getBoundingClientRect();
      return r.width * r.height > vw * vh * 0.35;
    });
  }

  function overflowAmount(doc) {
    return Math.max(0, doc.documentElement.scrollWidth - doc.documentElement.clientWidth);
  }

  /** 兜底：整页按比例缩小到屏幕宽度。 */
  function fitToWidth(doc) {
    const root = doc.documentElement;
    root.style.removeProperty('zoom');
    const sw = root.scrollWidth;
    const vw = root.clientWidth;
    if (sw > vw + 1) root.style.setProperty('zoom', String(Math.max(0.25, vw / sw)));
    return sw > vw + 1 ? vw / sw : 1;
  }

  // ---------- 10.5 精简模式：少图、少字、保留交互 ----------

  const LITE_CSS = `
html.hw-lite [data-hw-lite~="hide"]{display:none!important}
html.hw-lite [data-hw-lite~="nobg"]{background-image:none!important;min-height:0!important}
html.hw-lite [data-hw-lite~="auto"]{height:auto!important;min-height:0!important;max-height:none!important}
html.hw-lite [data-hw-lite~="full"]{float:none!important;width:auto!important;max-width:100%!important;min-width:0!important;flex:1 1 100%!important;margin-left:0!important;margin-right:0!important;grid-column:1/-1!important}
html.hw-lite [data-hw-lite~="block"]{display:block!important}
html.hw-lite [data-hw-lite~="card"]{position:static!important;height:auto!important;min-height:0!important;max-height:none!important;padding:8px 2px!important;margin:0!important;border-bottom:1px solid rgba(128,128,128,.18)!important;background-image:none!important}
html.hw-lite [data-hw-lite~="title"]{position:static!important;display:block!important;line-height:1.45!important;margin:0!important;transform:none!important;white-space:normal!important}
html.hw-lite [data-hw-lite~="flow"]{position:static!important;inset:auto!important;transform:none!important;width:auto!important;height:auto!important;max-width:100%!important;margin:0!important}
html.hw-lite [data-hw-lite~="lh"]{line-height:1.5!important}
html.hw-lite [data-hw-lite~="nomy"]{margin-top:0!important;margin-bottom:0!important}
html.hw-lite [data-hw-lite~="nomx"]{margin-left:0!important;margin-right:0!important}
html.hw-lite [data-hw-lite~="pad"]{padding-left:8px!important;padding-right:8px!important}
html.hw-lite [data-hw-lite~="nofloat"]{float:none!important;width:auto!important;max-width:100%!important}
html.hw-lite [data-hw-lite~="fix"]{position:static!important;inset:auto!important;transform:none!important;height:auto!important;min-height:0!important;max-height:none!important;float:none!important;margin-top:0!important;margin-bottom:0!important;line-height:1.5!important}
html.hw-lite [data-hw-clamp]:not([data-hw-open]){display:-webkit-box!important;-webkit-box-orient:vertical!important;-webkit-line-clamp:2!important;line-clamp:2!important;overflow:hidden!important;max-height:none!important;height:auto!important}
.hw-more,.hw-alt{display:none!important}
html.hw-lite .hw-more{display:inline-flex!important;align-items:center;margin:2px 0 12px;padding:6px 14px;border:1px solid rgba(13,115,119,.45);border-radius:999px;background:transparent;color:#0d7377;font:600 13px/1.4 -apple-system,"PingFang SC","Microsoft YaHei",sans-serif;cursor:pointer}
html.hw-lite .hw-alt{display:inline!important;font-size:.92em;text-decoration:underline}
html.hw-lite a,html.hw-lite button,html.hw-lite [role="button"],html.hw-lite input,html.hw-lite select,html.hw-lite textarea,html.hw-lite summary{pointer-events:auto!important}
`;
  const JUNK_RE = /(^|[\s_-])(ads?|adv|advert\w*|sponsor\w*|promo\w*|banner\w*|share\w*|social|qr-?code|qrcode|erweima|download-?app|app-?download|open-?app|copyright|cookie\w*|consent|gdpr|newsletter|subscribe|recommend-?ad|float-?ad|backtop|back-?to-?top|gotop|go-?top)([\s_-]|$)/i;
  const INTERACTIVE = 'a[href],button,input,select,textarea,summary,label,[role="button"],[role="link"],[role="tab"],[role="menuitem"],[onclick],[tabindex]:not([tabindex="-1"])';
  // 真正的操作控件：精简时一律保留
  const CONTROLS = 'button,input:not([type="hidden"]),select,textarea,[role="button"],[role="switch"],[role="checkbox"],[contenteditable="true"]';
  // 简介、导语、摘要一类的区块
  const INTRO_RE = /(^|[\s_-])(intro\w*|summary|summ|desc|description|abstract|excerpt|lead|lede|brief|digest|teaser|subtitle|sub-?head\w*|standfirst|dek|synopsis|jianjie|zhaiyao|daoyu)([\s_-]|$)/i;
  const SIDE_SEL = 'aside,[role="complementary"],[id*="sidebar" i],[class*="sidebar" i],[id*="side-bar" i],[class*="side-bar" i],details.hw-fold';

  function liteMark(el, tag) {
    const cur = (el.getAttribute('data-hw-lite') || '').split(' ').filter(Boolean);
    if (cur.includes(tag)) return;
    cur.push(tag);
    el.setAttribute('data-hw-lite', cur.join(' '));
  }
  const liteHas = (el, tag) => (el.getAttribute('data-hw-lite') || '').split(' ').includes(tag);
  const liteHidden = (el) => !!el.closest('[data-hw-lite~="hide"]');
  const ownText = (el) => {
    for (const n of el.childNodes) if (n.nodeType === 3 && n.nodeValue.trim()) return true;
    return false;
  };

  /** 在 card 里只留下 keep（标题）和操作控件，其余全部隐藏 */
  function hideExcept(doc, card, keep) {
    for (const n of [...card.childNodes]) {
      if (n.nodeType === 3) {
        if (!n.nodeValue.trim()) continue;
        const span = doc.createElement('span');
        span.setAttribute('data-hw-lite', 'hide');
        n.parentNode.insertBefore(span, n);
        span.appendChild(n);
        continue;
      }
      if (n.nodeType !== 1 || n === keep) continue;
      if (n.contains(keep) || (n.querySelector && n.querySelector(CONTROLS))) hideExcept(doc, n, keep);
      else if (!n.matches(CONTROLS)) liteMark(n, 'hide');
    }
  }

  /** 两个元素的显示框是否明显重叠（行内元素按每一行分别算） */
  function boxesOverlap(ra, rb) {
    for (const a of ra) {
      for (const b of rb) {
        const ix = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const iy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (ix > 2 && iy > 3 && ix * iy > 0.15 * Math.min(a.width * a.height, b.width * b.height)) return true;
      }
    }
    return false;
  }

  /**
   * 精简：隐藏图片和装饰，删掉页脚和杂项，长段文字折叠成 3 行并加"展开"。
   * 只加标记和样式，不删除元素，去掉 html 上的 hw-lite 类即可完全还原。
   * 可以重复调用，只处理新出现的内容。
   */
  function simplify(doc, win) {
    const report = { images: 0, junk: 0, clamped: 0, sides: 0, titles: 0, intros: 0, overlaps: 0 };
    if (!doc.getElementById('hw-lite-css')) {
      const st = doc.createElement('style');
      st.id = 'hw-lite-css';
      st.textContent = LITE_CSS;
      (doc.head || doc.documentElement).appendChild(st);
    }
    doc.documentElement.classList.add('hw-lite');
    const body = doc.body;
    if (!body) return report;
    const main = mainContent(doc);
    const seen = (el) => el.hasAttribute('data-hw-lite-seen');
    const see = (el) => el.setAttribute('data-hw-lite-seen', '');
    const protectedEl = (el) => el === body || el === doc.documentElement || el === main || el.contains(main) || isUi(el);

    // 1. 页脚、广告、分享栏、二维码、版权等
    const junkSel = 'footer,[role="contentinfo"],#footer,.footer,#foot,.foot,.site-footer,.page-footer,#bottom,.bottom-bar,iframe,object,embed,marquee';
    for (const el of doc.querySelectorAll(junkSel)) {
      if (seen(el) || protectedEl(el)) continue;
      see(el);
      if (el.tagName === 'FOOTER' && el.closest('article') && el.closest('article') !== el && text(el).length < 200 && el.querySelector(INTERACTIVE)) continue;
      liteMark(el, 'hide');
      report.junk++;
    }
    for (const el of body.getElementsByTagName('*')) {
      if (seen(el) || protectedEl(el)) continue;
      const label = [el.id, typeof el.className === 'string' ? el.className : ''].join(' ');
      if (!label.trim() || !JUNK_RE.test(label)) continue;
      // 名字像广告、但其实装着大段正文或表单的，不能删
      if (text(el).length > 1500 || el.querySelector('form input:not([type="hidden"]),textarea')) continue;
      see(el);
      liteMark(el, 'hide');
      report.junk++;
    }

    // 2. 图片、视频、画布、大图标
    const media = body.querySelectorAll('img,picture,video,audio,canvas,svg,figure,[role="img"]');
    for (const el of media) {
      if (seen(el) || isUi(el) || el.closest('[data-hw-lite~="hide"]')) continue;
      if (el.tagName.toLowerCase() === 'svg' && el.parentElement && el.parentElement.closest('svg')) continue;
      see(el);
      const r = el.getBoundingClientRect();
      const host = el.closest('a,button,[role="button"],label,summary');
      const small = r.width <= 40 && r.height <= 40;
      if (small && (host || el.tagName.toLowerCase() === 'svg')) continue; // 按钮和链接里的小图标要留着
      if (el.tagName === 'FIGURE') {
        const caption = el.querySelector('figcaption');
        if (text(el).length - (caption ? text(caption).length : 0) > 40 || el.querySelector(INTERACTIVE)) continue;
      }
      liteMark(el, 'hide');
      report.images++;
      // 链接或按钮只有这张图：换成文字，保证还能点
      if (host && !text(host) && !host.querySelector('.hw-alt')) {
        const alt = el.getAttribute('alt') || el.getAttribute('aria-label') || el.getAttribute('title') || host.getAttribute('aria-label') || host.getAttribute('title') || '';
        const span = doc.createElement('span');
        span.className = 'hw-alt';
        span.textContent = alt.trim().slice(0, 40) || (host.tagName === 'A' ? '图片链接' : '按钮');
        host.appendChild(span);
      }
    }

    const vw = doc.documentElement.clientWidth || win.innerWidth;
    const all = body.getElementsByTagName('*');

    // 2a. 两侧残留：侧边栏、固定在两侧的窄条
    for (const el of doc.querySelectorAll(SIDE_SEL)) {
      if (protectedEl(el) || liteHidden(el) || el.querySelector('input:not([type="hidden"]):not([type="search"]),textarea,select')) continue;
      liteMark(el, 'hide');
      report.sides++;
    }
    for (let i = 0; i < all.length && i < MAX_ELEMENTS; i++) {
      const el = all[i];
      if (el.id === 'hw-launcher' || isUi(el) || protectedEl(el) || liteHidden(el)) continue;
      const cs = win.getComputedStyle(el);
      if (cs.position !== 'fixed' && cs.position !== 'sticky') continue;
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.width < vw * 0.5) {
        liteMark(el, 'hide');
        report.sides++;
      }
    }

    // 2b. 并排的窄栏：正文旁边的左右栏一律隐藏，正文占满宽度
    const rows = new Set();
    for (let i = 0; i < all.length && i < MAX_ELEMENTS; i++) {
      const p = all[i];
      if (p.children.length < 2 || isUi(p) || liteHidden(p)) continue;
      const pr = p.getBoundingClientRect();
      if (pr.width < 280) continue;
      const kids = [...p.children]
        .filter((k) => !isUi(k) && !liteHas(k, 'hide'))
        .map((k) => ({ el: k, r: k.getBoundingClientRect() }))
        .filter((k) => k.r.width > 0 && k.r.height > 0);
      const side = kids.filter((a) =>
        kids.some((b) => b !== a && (a.r.right <= b.r.left + 2 || b.r.right <= a.r.left + 2) && Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top) > 0.5 * Math.min(a.r.height, b.r.height)),
      );
      if (side.length < 2) continue;
      const withMain = side.find((k) => main !== body && k.el.contains(main));
      const primary = withMain || side.reduce((a, b) => (text(b.el).length > text(a.el).length ? b : a));
      const pLen = text(primary.el).length;
      if (primary.r.height < 120 || pLen < 80) continue;
      let hid = 0;
      for (const k of side) {
        if (k === primary || k.el.contains(main) || k.r.height < 120 || k.el.matches(INTERACTIVE)) continue;
        if (k.el.querySelector('input:not([type="hidden"]):not([type="search"]),textarea,select')) continue;
        if (!withMain && primary.r.width < k.r.width * 1.3) continue; // 宽度差不多的是卡片网格，不是侧栏
        if (text(k.el).length > pLen * 0.6) continue;
        liteMark(k.el, 'hide');
        hid++;
      }
      if (hid) {
        rows.add(p);
        liteMark(primary.el, 'full');
        const d = win.getComputedStyle(p).display;
        if (d.includes('flex') || d.includes('grid')) liteMark(p, 'block');
        report.sides += hid;
      }
    }

    // 2c. 列表和卡片：只留标题
    const titles = new Set();
    for (const h of body.querySelectorAll('h1,h2,h3,h4,h5,h6')) {
      if (isUi(h) || liteHidden(h)) continue;
      const len = text(h).length;
      if (len < 4 || len > 120) continue;
      const a = h.closest('a[href]');
      if (a || h.querySelector('a[href]')) titles.add(a || h);
    }
    for (const a of body.querySelectorAll('a[href]')) {
      if (titles.size > 400) break;
      if (isUi(a) || liteHidden(a) || a.closest('h1,h2,h3,h4,h5,h6,nav,[data-hw-nav],header,[role="navigation"]')) continue;
      const len = text(a).length;
      if (len < 8 || len > 120) continue;
      const cls = typeof a.className === 'string' ? a.className : '';
      const wrapper = a.parentElement;
      if (/title|headline|tit\b/i.test(cls) || (wrapper && text(wrapper).length <= len + 4)) titles.add(a);
    }
    const titleList = [...titles];
    const countTitles = (node) => {
      let n = 0;
      for (const t of titleList) if (node.contains(t) && ++n > 1) break;
      return n;
    };
    for (const t of titleList) {
      const tLen = text(t).length;
      let card = null;
      for (let node = t.parentElement; node && node !== body && node !== main && !rows.has(node); node = node.parentElement) {
        if (countTitles(node) > 1 || text(node).length > tLen + 800) break;
        card = node;
      }
      if (!card || liteHas(card, 'card') || text(card).length < tLen + 15) continue;
      if (card.querySelector('input:not([type="hidden"]):not([type="search"]),textarea,select')) continue;
      hideExcept(doc, card, t);
      liteMark(card, 'card');
      liteMark(t, 'title');
      report.titles++;
    }

    // 2d. 简介、导语、摘要
    for (let i = 0; i < all.length && i < MAX_ELEMENTS; i++) {
      const el = all[i];
      if (protectedEl(el) || liteHidden(el) || liteHas(el, 'card')) continue;
      const label = [el.id, typeof el.className === 'string' ? el.className : ''].join(' ');
      if (!label.trim() || !INTRO_RE.test(label)) continue;
      if (text(el).length > 500 || el.querySelector(CONTROLS + ',h1,h2,h3,h4,h5,h6') || titleList.some((t) => el.contains(t) || t.contains(el))) continue;
      liteMark(el, 'hide');
      report.intros++;
    }

    // 3. 背景大图，以及去掉图片后变空的大块区域
    const bgTodo = [];
    const emptyTodo = [];
    for (let i = 0; i < all.length && i < MAX_ELEMENTS; i++) {
      const el = all[i];
      if (isUi(el) || el.closest('[data-hw-lite~="hide"]')) continue;
      const cs = win.getComputedStyle(el);
      if (cs.display === 'none') continue;
      const r = el.getBoundingClientRect();
      if (cs.backgroundImage && cs.backgroundImage.includes('url(') && r.width * r.height > 120 * 80 && !el.matches(INTERACTIVE)) bgTodo.push(el);
      if (r.height > 80 && !protectedEl(el) && !text(el) && !el.querySelector(INTERACTIVE + ',iframe,video')) {
        const visibleMedia = [...el.querySelectorAll('img,svg,canvas,picture')].some((m) => !m.closest('[data-hw-lite~="hide"]'));
        if (!visibleMedia) emptyTodo.push(el);
      }
    }
    for (const el of bgTodo) {
      liteMark(el, 'nobg');
      if (!text(el)) liteMark(el, 'auto');
      report.images++;
    }
    for (const el of emptyTodo) {
      if (emptyTodo.some((o) => o !== el && o.contains(el))) continue;
      liteMark(el, 'hide');
    }

    // 4. 长段纯文字：折叠成 2 行
    const blocks = body.querySelectorAll('p,blockquote,dd,li,div,section,td');
    for (const el of blocks) {
      if (el.hasAttribute('data-hw-clamp') || isUi(el) || el.closest('[data-hw-lite~="hide"],[data-hw-lite~="title"],nav,[data-hw-nav],header,form,pre,code,[contenteditable]')) continue;
      // 只折叠"叶子"文字块：里面没有其他块级段落
      if (el.querySelector('p,div,section,blockquote,ul,ol,table,dl,h1,h2,h3,h4,h5,h6,pre')) continue;
      const t = text(el);
      if (t.length < 60) continue;
      // 按实际显示的行数判断：手机上超过 3 行才折叠
      const cs = win.getComputedStyle(el);
      const lh = Math.max(px(cs.lineHeight), px(cs.fontSize) * 1.3) || 24;
      if (el.getBoundingClientRect().height < lh * 3.5) continue;
      const links = [...el.querySelectorAll('a[href]')].reduce((n, a) => n + text(a).length, 0);
      if (links / t.length > 0.3 || el.querySelector('button,input,select,textarea,[role="button"]')) continue;
      el.setAttribute('data-hw-clamp', '');
      const more = doc.createElement('button');
      more.type = 'button';
      more.className = 'hw-more';
      more.setAttribute('data-hw-ui', '');
      more.textContent = '展开全文';
      el.insertAdjacentElement('afterend', more);
      report.clamped++;
    }

    // 5. 杜绝重叠
    // 5a. 先统一修正常见原因：绝对定位的文字、写死的高度、过小的行高、负边距、大缩进、浮动
    for (let i = 0; i < all.length && i < MAX_ELEMENTS; i++) {
      const el = all[i];
      if (el.id === 'hw-launcher' || isUi(el) || liteHidden(el) || el.hasAttribute('data-hw-clamp')) continue;
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      const cs = win.getComputedStyle(el);
      const hasText = !!text(el);
      if (!hasText) continue;
      if ((cs.position === 'absolute' || cs.position === 'fixed') && cs.visibility !== 'hidden' && +cs.opacity > 0.05) {
        const badge = r.width < 60 && r.height < 40 && el.parentElement && el.parentElement.closest('a,button,[role="button"]');
        const fullBar = cs.position === 'fixed' && r.width >= vw * 0.9;
        if (!badge && !fullBar) liteMark(el, 'flow');
      }
      if (cs.overflowY === 'visible' && el.scrollHeight > el.clientHeight + 4 && el.clientHeight > 0) liteMark(el, 'auto');
      if (ownText(el) && px(cs.lineHeight) && px(cs.lineHeight) < px(cs.fontSize) * 1.15) liteMark(el, 'lh');
      if (px(cs.marginTop) < -1 || px(cs.marginBottom) < -1) liteMark(el, 'nomy');
      if (px(cs.marginLeft) < -1 || px(cs.marginRight) < -1) liteMark(el, 'nomx');
      if ((px(cs.paddingLeft) > 60 || px(cs.paddingRight) > 60) && r.width < 600) liteMark(el, 'pad');
      if (cs.float !== 'none' && r.height > 60 && text(el).length > 30) liteMark(el, 'nofloat');
    }

    // 5b. 再逐个检查文字块，还有重叠的，把它们一路放回正常排版
    for (let round = 0; round < 3; round++) {
      const leaves = [];
      for (let i = 0; i < all.length && leaves.length < 2500; i++) {
        const el = all[i];
        if (!ownText(el) || isUi(el) || el.id === 'hw-launcher' || liteHidden(el)) continue;
        const cs = win.getComputedStyle(el);
        if (cs.visibility === 'hidden' || +cs.opacity < 0.05 || cs.position === 'fixed') continue;
        const rects = [...el.getClientRects()].filter((x) => x.width > 0 && x.height > 0).slice(0, 4);
        if (!rects.length) continue;
        leaves.push({ el, rects, top: Math.min(...rects.map((x) => x.top)), bottom: Math.max(...rects.map((x) => x.bottom)) });
      }
      leaves.sort((a, b) => a.top - b.top);
      const bad = new Set();
      for (let i = 0; i < leaves.length; i++) {
        const a = leaves[i];
        for (let j = i + 1; j < leaves.length && leaves[j].top < a.bottom - 1; j++) {
          const b = leaves[j];
          if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
          if (boxesOverlap(a.rects, b.rects)) {
            bad.add(a.el);
            bad.add(b.el);
          }
        }
      }
      if (!bad.size) break;
      for (const el of bad) {
        for (let node = el; node && node !== body; node = node.parentElement) {
          if (liteHas(node, 'fix')) break;
          liteMark(node, 'fix');
          if ([...bad].every((o) => node.contains(o))) break;
        }
      }
      report.overlaps += bad.size;
    }

    // "展开"按钮：用事件委托，只绑定一次
    if (!doc.documentElement.hasAttribute('data-hw-lite-bound')) {
      doc.documentElement.setAttribute('data-hw-lite-bound', '');
      doc.addEventListener(
        'click',
        (e) => {
          const btn = e.target.closest && e.target.closest('.hw-more');
          if (!btn) return;
          e.preventDefault();
          e.stopPropagation();
          const block = btn.previousElementSibling;
          if (!block) return;
          const open = block.hasAttribute('data-hw-open');
          if (open) block.removeAttribute('data-hw-open');
          else block.setAttribute('data-hw-open', '');
          btn.textContent = open ? '展开全文' : '收起';
        },
        true,
      );
    }
    return report;
  }

  function setLite(doc, on) {
    doc.documentElement.classList.toggle('hw-lite', !!on);
  }

  // ---------- 11. 总流程 ----------

  /**
   * 在已渲染好的文档上运行修复和重组。
   * mode: 'repair' | 'restructure'
   * 返回报告和导航、目录数据，供界面显示。
   */
  function adapt(doc, win, options) {
    const opts = Object.assign({ mode: 'restructure' }, options);
    const report = { overflow: 0, overlays: 0, unfixed: 0, tables: 0, columns: 0, unclamped: 0, tabs: 0, accordions: 0, sidebars: 0, clipped: false, remaining: 0 };
    const t0 = Date.now();
    injectRepairCss(doc);
    let nav = null;
    if (opts.mode === 'restructure') {
      nav = extractNav(doc);
      for (const el of nav.hide) {
        imp(el, 'display', 'none');
        mark(el, 'nav-moved');
      }
      for (const el of nav.toggles) imp(el, 'display', 'none');
      rebuildTabs(doc, report);
      rebuildAccordions(doc, win, report);
      foldSidebars(doc, report);
    }
    handleFixed(doc, win, report);
    for (let pass = 0; pass < 4; pass++) {
      if (!fixOverflowPass(doc, win, report) || !overflowAmount(doc)) break;
    }
    fixSquish(doc, win, report);
    unclamp(doc, win, report);
    if (overflowAmount(doc) > 2) {
      fixOverflowPass(doc, win, report);
    }
    report.remaining = overflowAmount(doc);
    if (report.remaining > 2) {
      // 最后手段：禁止横向拖动。被裁掉的内容可以用"整页缩放"查看。
      imp(doc.documentElement, 'overflow-x', 'hidden');
      imp(doc.body, 'overflow-x', 'hidden');
      report.clipped = true;
    }
    const toc = buildToc(doc, win);
    return {
      report,
      nav: nav && nav.sections.length ? nav.sections : [],
      toc,
      canvas: detectCanvas(doc, win),
      ms: Date.now() - t0,
    };
  }

  // ---------- 12. 阅读模式 ----------

  const READER_CSS = `
:root{--bg:#fbfaf7;--fg:#1f2328;--muted:#6b6f76;--link:#0d7377;--rule:#e6e3dc;--code:#f1efe9;--fs:18px;--lh:1.8;--w:40em;--font:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei","Noto Sans SC",sans-serif}
:root[data-theme="dark"]{--bg:#15181a;--fg:#e4e6e8;--muted:#9aa1a8;--link:#5cc6c9;--rule:#2b3134;--code:#1f2427}
:root[data-theme="sepia"]{--bg:#f4ecd8;--fg:#433422;--muted:#7a6a55;--link:#8a4b14;--rule:#e1d5b9;--code:#ebe0c6}
:root[data-font="serif"]{--font:"Songti SC","Noto Serif SC","Source Han Serif SC","STSong",Georgia,"Times New Roman",serif}
:root[data-width="narrow"]{--w:32em}:root[data-width="wide"]{--w:52em}
html{background:var(--bg);color:var(--fg);-webkit-text-size-adjust:100%;text-size-adjust:100%}
body{margin:0;font-family:var(--font);font-size:var(--fs);line-height:var(--lh);overflow-wrap:break-word;transition:background .2s,color .2s}
.hw-reader{max-width:var(--w);margin:0 auto;padding:28px 22px 96px}
.hw-site{font-size:.78em;color:var(--muted);letter-spacing:.02em;margin-bottom:10px;display:flex;align-items:center;gap:8px}
.hw-site img{width:16px;height:16px;border-radius:4px}
h1.hw-title{font-size:1.65em;line-height:1.3;margin:0 0 12px;letter-spacing:-.01em}
.hw-byline{color:var(--muted);font-size:.85em;margin-bottom:24px;padding-bottom:20px;border-bottom:1px solid var(--rule)}
.hw-byline-empty{padding-bottom:4px}
.hw-content h1,.hw-content h2,.hw-content h3,.hw-content h4{line-height:1.35;margin:1.6em 0 .6em}
.hw-content h2{font-size:1.35em}.hw-content h3{font-size:1.15em}
.hw-content p{margin:0 0 1.1em}
.hw-content a{color:var(--link);text-decoration-thickness:1px;text-underline-offset:3px}
.hw-content img,.hw-content video,.hw-content svg,.hw-content picture{max-width:100%!important;height:auto!important;border-radius:8px}
.hw-content figure{margin:1.4em 0}.hw-content figcaption{color:var(--muted);font-size:.82em;text-align:center;margin-top:6px}
.hw-content blockquote{margin:1.2em 0;padding:.2em 1em;border-left:3px solid var(--link);color:var(--muted)}
.hw-content pre{background:var(--code);padding:14px 16px;border-radius:10px;overflow-x:auto;font-size:.85em;line-height:1.6;white-space:pre-wrap;overflow-wrap:anywhere}
.hw-content code{background:var(--code);padding:.1em .35em;border-radius:5px;font-size:.88em}
.hw-content pre code{background:none;padding:0}
.hw-content table{display:block;overflow-x:auto;border-collapse:collapse;font-size:.88em;margin:1.2em 0}
.hw-content td,.hw-content th{border:1px solid var(--rule);padding:6px 10px}
.hw-content hr{border:0;border-top:1px solid var(--rule);margin:2em 0}
.hw-content ul,.hw-content ol{padding-left:1.4em}
.hw-content li{margin:.3em 0}
.hw-content *{max-width:100%;box-sizing:border-box}
a.hw-embed{display:flex;align-items:center;gap:12px;margin:1em 0;padding:14px 16px;border:1px solid var(--rule);border-radius:12px;text-decoration:none;color:inherit}
.hw-embed-icon{display:inline-grid;place-items:center;width:40px;height:40px;flex:none;border-radius:50%;background:var(--link);color:#fff;font-size:14px}
.hw-embed-text{display:flex;flex-direction:column}.hw-embed-text small{color:var(--muted)}
.hw-note{margin-top:2em;padding:12px 16px;border-radius:10px;background:var(--code);color:var(--muted);font-size:.85em}
`;

  function escapeHtml(s) {
    return String(s || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  /** 生成阅读模式页面。article 来自 Readability 或内嵌数据。 */
  function readerHtml(article, info) {
    const host = (() => {
      try {
        return new URL(info.url).hostname.replace(/^www\./, '');
      } catch {
        return '';
      }
    })();
    const content = article.content || (article.text ? article.text.split(/\n{1,}/).filter(Boolean).map((p) => '<p>' + escapeHtml(p) + '</p>').join('') : '');
    const p = info.prefs || {};
    return `<!DOCTYPE html><html lang="${escapeHtml(article.lang || 'zh-CN')}" data-theme="${escapeHtml(p.theme || 'light')}" data-font="${escapeHtml(p.font || 'sans')}" data-width="${escapeHtml(p.width || 'normal')}" style="--fs:${Number(p.fontSize) || 18}px">
<head><meta http-equiv="Content-Security-Policy" content="script-src 'none'; object-src 'none'; frame-src 'none'"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="referrer" content="no-referrer"><base href="${escapeHtml(info.base || info.url)}"><title>${escapeHtml(article.title)}</title><style>${READER_CSS}</style></head>
<body><main class="hw-reader">
<div class="hw-site">${escapeHtml(article.siteName || host)}</div>
<h1 class="hw-title">${escapeHtml(article.title || '')}</h1>
${article.byline ? `<div class="hw-byline">${escapeHtml(article.byline)}</div>` : '<div class="hw-byline hw-byline-empty"></div>'}
<div class="hw-content">${content}</div>
${article.partial ? '<div class="hw-note">这里只显示了网页提供的摘要。完整内容需要在原网页查看。</div>' : ''}
</main></body></html>`;
  }

  global.HumanWebEngine = {
    VERSION,
    decodeHtml,
    parse,
    analyze,
    extractEmbedded,
    fixLazyMedia,
    sanitize,
    serialize,
    injectRepairCss,
    adapt,
    simplify,
    setLite,
    extractNav,
    buildToc,
    fitToWidth,
    overflowAmount,
    detectCanvas,
    readerHtml,
    escapeHtml,
  };
})(typeof window !== 'undefined' ? window : globalThis);
