/*!
 * HumanWeb 书签版
 * 由书签脚本加载，直接在当前网页上运行：保留登录状态和网页原有功能。
 * 再次点击书签会打开或关闭 HumanWeb 面板。
 */
(function () {
  'use strict';
  // 书签代码可能从两条线路各加载一次，只运行先到的那一份
  if (window.__humanweb) return;

  const me = document.currentScript;
  const SITE = new URL('../', (me && me.src) || location.href).href;
  // 从 jsDelivr 备用线路加载时，"在网页版打开"仍然指向正式网站
  const WEB = /cdn\.jsdelivr\.net/.test(SITE) ? 'https://zyb1313.github.io/HumanWeb/' : SITE;
  const boot = document.getElementById('hw-boot');
  if (boot) boot.textContent = 'HumanWeb 正在整理网页…';
  const READABILITY = 'https://cdn.jsdelivr.net/npm/@mozilla/readability@0.5.0/Readability.js';

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.onload = resolve;
      s.onerror = () => reject(new Error('无法加载 ' + src));
      (document.head || document.documentElement).appendChild(s);
    });
  }

  const api = { toggle() {} };
  window.__humanweb = api;

  (window.HumanWebEngine ? Promise.resolve() : loadScript(SITE + 'js/engine.js'))
    .then(() => {
      if (boot) boot.remove();
      start();
    })
    .catch((e) => {
      if (boot) boot.remove();
      delete window.__humanweb;
      if (confirm('HumanWeb 书签版无法在这个网页上运行：' + e.message + '\n\n要改用 HumanWeb 网页版打开它吗？')) {
        location.href = WEB + '?url=' + encodeURIComponent(location.href);
      }
    });

  function start() {
    const E = window.HumanWebEngine;

    // 让网页按手机屏幕宽度排版
    let vp = document.querySelector('meta[name="viewport"]');
    if (!vp) {
      vp = document.createElement('meta');
      vp.name = 'viewport';
      (document.head || document.documentElement).appendChild(vp);
    }
    vp.content = 'width=device-width, initial-scale=1';

    E.fixLazyMedia(document);
    const result = E.adapt(document, window, { mode: 'restructure' });

    // 精简模式（默认开启）：少图、少字、去掉页脚杂项，保留交互
    let lite = true;
    try {
      lite = localStorage.getItem('hw.lite') !== '0';
    } catch {
      lite = true;
    }
    let liteReport = lite ? E.simplify(document, window) : null;
    if (lite) E.adapt(document, window, { mode: 'repair' }); // 隐藏内容后再检查一次溢出

    // ---------- 界面（放在 Shadow DOM 里，不受网页样式影响） ----------

    const host = document.createElement('div');
    host.setAttribute('data-hw-ui', '');
    host.style.cssText = 'all:initial;position:fixed;z-index:2147483647;inset:auto 0 0 auto;';
    const root = host.attachShadow({ mode: 'open' });
    const css = CSS_TEXT;
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(css);
      root.adoptedStyleSheets = [sheet];
    } catch {
      const st = document.createElement('style');
      st.textContent = css;
      root.appendChild(st);
    }
    root.innerHTML += `
      <button class="fab" part="fab" aria-label="打开 HumanWeb">${LOGO}</button>
      <div class="scrim" hidden></div>
      <section class="panel" role="dialog" aria-label="HumanWeb" hidden>
        <header>
          <div class="brand">${LOGO}<span>HumanWeb</span></div>
          <button class="x" aria-label="关闭">${X}</button>
        </header>
        <div class="tabs" role="tablist">
          <button role="tab" data-tab="nav" aria-selected="true">导航</button>
          <button role="tab" data-tab="toc" aria-selected="false">目录</button>
        </div>
        <div class="body"></div>
        <footer>
          <button data-act="lite" class="wide"></button>
          <button data-act="reader">阅读模式</button>
          <button data-act="fit">整页缩放</button>
          <button data-act="web">在网页版打开</button>
          <button data-act="reset">恢复原样</button>
        </footer>
      </section>
      <div class="toast" hidden></div>
      <div class="reader" hidden></div>`;
    (document.body || document.documentElement).appendChild(host);

    const $ = (s) => root.querySelector(s);
    const panel = $('.panel');
    const scrim = $('.scrim');
    const body = $('.body');
    let tab = result.nav.length ? 'nav' : 'toc';

    function syncLiteButton() {
      $('[data-act="lite"]').textContent = lite ? '显示图片和全文' : '精简：隐藏图片、折叠长文字';
    }
    syncLiteButton();

    function open() {
      panel.hidden = false;
      scrim.hidden = false;
      renderBody();
    }
    function close() {
      panel.hidden = true;
      scrim.hidden = true;
    }
    api.toggle = () => (panel.hidden ? open() : close());
    $('.fab').addEventListener('click', api.toggle);
    $('.x').addEventListener('click', close);
    scrim.addEventListener('click', close);
    root.querySelectorAll('[data-tab]').forEach((b) =>
      b.addEventListener('click', () => {
        tab = b.dataset.tab;
        renderBody();
      }),
    );

    function renderBody() {
      root.querySelectorAll('[data-tab]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === tab)));
      body.innerHTML = '';
      if (tab === 'nav') {
        if (!result.nav.length) return empty('这个网页没有找到导航菜单');
        for (const s of result.nav) {
          if (result.nav.length > 1) {
            const h = document.createElement('div');
            h.className = 'sec';
            h.textContent = s.title;
            body.appendChild(h);
          }
          body.appendChild(tree(s.items));
        }
      } else {
        if (!result.toc.length) return empty('这个网页没有足够的标题来生成目录');
        const ul = document.createElement('ul');
        ul.className = 'toc';
        for (const t of result.toc) {
          const li = document.createElement('li');
          const a = document.createElement('a');
          a.href = '#' + t.id;
          a.textContent = t.text;
          a.style.paddingLeft = 12 + Math.min(t.level, 3) * 12 + 'px';
          a.addEventListener('click', (e) => {
            e.preventDefault();
            const el = document.getElementById(t.id);
            if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
            close();
          });
          li.appendChild(a);
          ul.appendChild(li);
        }
        body.appendChild(ul);
      }
    }

    function empty(t) {
      const d = document.createElement('div');
      d.className = 'empty';
      d.textContent = t;
      body.appendChild(d);
    }

    function tree(items) {
      const ul = document.createElement('ul');
      ul.className = 'tree';
      for (const it of items) {
        const li = document.createElement('li');
        const row = document.createElement('div');
        row.className = 'row';
        const main = document.createElement(it.href ? 'a' : 'button');
        if (it.href) main.href = it.href;
        main.textContent = it.label;
        row.appendChild(main);
        li.appendChild(row);
        if (it.children.length) {
          const t = document.createElement('button');
          t.className = 'tg';
          t.setAttribute('aria-label', '展开');
          t.innerHTML = CHEVRON;
          const sub = tree(it.children);
          const flip = () => li.classList.toggle('open');
          t.addEventListener('click', flip);
          if (!it.href) main.addEventListener('click', flip);
          row.appendChild(t);
          li.appendChild(sub);
        }
        ul.appendChild(li);
      }
      return ul;
    }

    function toast(msg) {
      const t = $('.toast');
      t.textContent = msg;
      t.hidden = false;
      clearTimeout(toast.timer);
      toast.timer = setTimeout(() => (t.hidden = true), 3000);
    }

    // ---------- 操作 ----------

    root.querySelector('footer').addEventListener('click', (e) => {
      const act = e.target.closest('[data-act]');
      if (!act) return;
      const a = act.dataset.act;
      if (a === 'lite') {
        lite = !lite;
        try {
          localStorage.setItem('hw.lite', lite ? '1' : '0');
        } catch {
          /* 有的网页禁止写入，不影响本次使用 */
        }
        if (lite) liteReport = E.simplify(document, window);
        else E.setLite(document, false);
        E.adapt(document, window, { mode: 'repair' });
        syncLiteButton();
        toast(lite ? '已精简：图片已隐藏，长文字已折叠' : '已显示全部图片和文字');
        close();
      } else if (a === 'reset') location.reload();
      else if (a === 'web') location.href = WEB + '?url=' + encodeURIComponent(location.href);
      else if (a === 'fit') {
        const z = E.fitToWidth(document);
        toast(z < 1 ? '已按屏幕宽度缩放到 ' + Math.round(z * 100) + '%' : '页面已经适合屏幕宽度');
        close();
      } else if (a === 'reader') openReader();
    });

    async function openReader() {
      close();
      try {
        if (!window.Readability) await loadScript(READABILITY);
      } catch {
        toast('这个网页禁止加载阅读模式组件');
        return;
      }
      const clone = document.cloneNode(true);
      clone.querySelectorAll('[data-hw-ui]').forEach((n) => n.remove());
      E.fixLazyMedia(clone);
      const art = new window.Readability(clone).parse();
      if (!art) {
        toast('没有找到正文');
        return;
      }
      const box = $('.reader');
      const tpl = document.createElement('template');
      tpl.innerHTML = art.content;
      tpl.content.querySelectorAll('script,iframe,object,embed,style,link').forEach((n) => n.remove());
      tpl.content.querySelectorAll('*').forEach((el) => {
        for (const at of [...el.attributes]) if (/^on/i.test(at.name) || /^\s*javascript:/i.test(at.value)) el.removeAttribute(at.name);
      });
      box.innerHTML = `<div class="r-bar"><span>阅读模式</span><button class="r-x" aria-label="退出阅读模式">${X}</button></div><article><h1></h1><div class="by"></div><div class="content"></div></article>`;
      box.querySelector('h1').textContent = art.title || document.title;
      box.querySelector('.by').textContent = art.byline || location.hostname;
      box.querySelector('.content').appendChild(tpl.content);
      box.hidden = false;
      document.documentElement.style.setProperty('overflow', 'hidden', 'important');
      box.querySelector('.r-x').addEventListener('click', () => {
        box.hidden = true;
        document.documentElement.style.removeProperty('overflow');
      });
    }

    // ---------- 网页内容变化时重新修复 ----------

    let timer = 0;
    let runs = 0;
    const rerun = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (runs++ > 30) return;
        try {
          if (lite) E.simplify(document, window);
          E.adapt(document, window, { mode: 'repair' });
        } catch (e) {
          console.warn('HumanWeb', e);
        }
      }, 800);
    };
    new MutationObserver((list) => {
      if (list.some((m) => !host.contains(m.target) && m.addedNodes.length)) rerun();
    }).observe(document.body || document.documentElement, { childList: true, subtree: true });
    let lastW = window.innerWidth;
    window.addEventListener('resize', () => {
      if (Math.abs(window.innerWidth - lastW) > 30) {
        lastW = window.innerWidth;
        rerun();
      }
    });

    const r = result.report;
    const parts = [];
    if (liteReport) {
      if (liteReport.titles) parts.push(liteReport.titles + ' 条内容只留标题');
      if (liteReport.images) parts.push('隐藏 ' + liteReport.images + ' 张图片');
      if (liteReport.sides) parts.push('去掉 ' + liteReport.sides + ' 处两侧栏');
      if (liteReport.clamped) parts.push('折叠 ' + liteReport.clamped + ' 段长文字');
      if (liteReport.junk + liteReport.intros) parts.push('删除 ' + (liteReport.junk + liteReport.intros) + ' 处简介和杂项');
      if (liteReport.overlaps) parts.push('修正 ' + liteReport.overlaps + ' 处重叠');
    }
    if (r.overflow) parts.push('修复 ' + r.overflow + ' 处溢出');
    if (result.nav.length) parts.push('导航在右下角');
    toast(parts.length ? 'HumanWeb：' + parts.join('，') : 'HumanWeb 已启用，点右下角按钮查看导航和目录');
  }

  const LOGO = '<svg viewBox="0 0 32 32" aria-hidden="true"><rect x="1" y="1" width="30" height="30" rx="9" fill="#0d7377"/><path d="M10 9v14M22 9v14M10 16h12" stroke="#fff" stroke-width="3" stroke-linecap="round" fill="none"/><circle cx="16" cy="16" r="2.2" fill="#8fe3da"/></svg>';
  const X = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
  const CHEVRON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

  const CSS_TEXT = `
:host{--bg:#fff;--bg2:#f1efe9;--ink:#1a1d20;--ink2:#4a5056;--muted:#868b91;--line:rgba(0,0,0,.09);--accent:#0d7377;--soft:#e0efee;font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei","Noto Sans SC",sans-serif;color:var(--ink)}
@media (prefers-color-scheme:dark){:host{--bg:#1a1e20;--bg2:#24292c;--ink:#eceeef;--ink2:#b8bec3;--muted:#838a90;--line:rgba(255,255,255,.08);--accent:#4fb6b2;--soft:rgba(79,182,178,.15)}}
*{box-sizing:border-box}[hidden]{display:none!important}
.panel,.toast,.reader,.fab{font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei","Noto Sans SC",sans-serif;color:var(--ink);letter-spacing:normal;text-align:left}
.toast{color:var(--bg)}
button{font:inherit;color:inherit;cursor:pointer;border:0;background:none}
svg{width:20px;height:20px;display:block}
.fab{position:fixed;right:16px;bottom:calc(16px + env(safe-area-inset-bottom));width:54px;height:54px;border-radius:18px;display:grid;place-items:center;background:var(--bg);box-shadow:0 10px 30px rgba(0,0,0,.22),0 0 0 1px var(--line);transition:transform .15s}
.fab:active{transform:scale(.94)}.fab svg{width:32px;height:32px}
.scrim{position:fixed;inset:0;background:rgba(0,0,0,.32)}
.panel{position:fixed;display:flex;flex-direction:column;background:var(--bg);color:var(--ink);box-shadow:0 20px 60px rgba(0,0,0,.3);overflow:hidden}
@media (max-width:699px){.panel{left:0;right:0;bottom:0;max-height:80vh;border-radius:22px 22px 0 0;padding-bottom:env(safe-area-inset-bottom)}}
@media (min-width:700px){.panel{right:16px;bottom:84px;width:360px;max-height:calc(100vh - 110px);border-radius:20px}}
header{display:flex;align-items:center;justify-content:space-between;padding:14px 12px 8px 18px}
.brand{display:flex;align-items:center;gap:8px;font-weight:700}.brand svg{width:24px;height:24px}
.x,.r-x{width:36px;height:36px;border-radius:10px;display:grid;place-items:center;color:var(--ink2)}.x:hover,.r-x:hover{background:var(--bg2)}
.tabs{display:flex;gap:2px;margin:0 14px 6px;padding:3px;border-radius:12px;background:var(--bg2)}
.tabs button{flex:1;height:34px;border-radius:9px;color:var(--ink2)}
.tabs button[aria-selected="true"]{background:var(--bg);color:var(--ink);font-weight:600;box-shadow:0 1px 3px rgba(0,0,0,.12)}
.body{flex:1;overflow-y:auto;padding:4px 8px 12px;overscroll-behavior:contain;min-height:120px}
.empty{padding:28px 12px;text-align:center;color:var(--muted)}
.sec{padding:12px 12px 4px;font-size:12px;font-weight:600;color:var(--muted)}
ul{list-style:none;margin:0;padding:0}
.tree ul{display:none;margin:0 0 4px 16px;padding-left:8px;border-left:1.5px solid var(--line)}
.tree li.open>ul{display:block}
.row{display:flex;align-items:center;border-radius:10px;min-height:42px}.row:hover{background:var(--bg2)}
.row a,.row>button:first-child{flex:1;min-width:0;padding:9px 12px;text-align:left;color:var(--ink);text-decoration:none;overflow-wrap:anywhere}
.tg{width:38px;height:38px;border-radius:9px;display:grid;place-items:center;color:var(--muted)}
.tg svg{width:16px;height:16px;transition:transform .2s}.tree li.open>.row .tg svg{transform:rotate(90deg)}
.toc a{display:block;padding:8px 12px;border-radius:9px;color:var(--ink2);text-decoration:none;font-size:14px}.toc a:hover{background:var(--bg2);color:var(--ink)}
footer{display:grid;grid-template-columns:1fr 1fr;gap:8px;padding:10px 14px 14px;border-top:1px solid var(--line)}
footer button{height:42px;border-radius:12px;background:var(--bg2);font-size:14px}footer button:hover{background:var(--soft);color:var(--accent)}
footer button.wide{grid-column:1/-1;background:var(--soft);color:var(--accent);font-weight:600}
.toast{position:fixed;left:50%;transform:translateX(-50%);bottom:calc(84px + env(safe-area-inset-bottom));max-width:calc(100vw - 32px);padding:11px 16px;border-radius:14px;background:var(--ink);color:var(--bg);font-size:14px;box-shadow:0 10px 30px rgba(0,0,0,.25)}
.reader{position:fixed;inset:0;overflow-y:auto;background:#fbfaf7;color:#1f2328}
@media (prefers-color-scheme:dark){.reader{background:#15181a;color:#e4e6e8}}
.r-bar{position:sticky;top:0;display:flex;align-items:center;justify-content:space-between;padding:8px 12px 8px 20px;background:inherit;border-bottom:1px solid var(--line);font-size:14px;color:var(--muted)}
article{max-width:40em;margin:0 auto;padding:24px 22px 80px;font-size:18px;line-height:1.8}
article h1{font-size:1.6em;line-height:1.3;margin:0 0 10px}.by{color:var(--muted);font-size:.85em;margin-bottom:24px}
.content img,.content video,.content svg{max-width:100%;height:auto;border-radius:8px}
.content a{color:var(--accent)}.content pre{white-space:pre-wrap;background:var(--bg2);padding:12px;border-radius:10px;font-size:.85em}
.content table{display:block;overflow-x:auto}.content *{max-width:100%}
`;
})();
