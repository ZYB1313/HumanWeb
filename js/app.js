/* HumanWeb 网页版界面逻辑 */
(function () {
  'use strict';

  const E = window.HumanWebEngine;
  const CFG = window.HW_CONFIG || {};
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];

  const MODES = {
    repair: { name: '修复', desc: '保留原网页的样子，只修好溢出和左右拖动。' },
    restructure: { name: '重组', desc: '在修复的基础上，把导航收进菜单，恢复二级菜单、选项卡和折叠面板，并生成目录。' },
    reader: { name: '阅读', desc: '只保留正文，排版干净，字号、字体和主题随你调。' },
  };
  const READER_BG = { light: '#fbfaf7', sepia: '#f4ecd8', dark: '#15181a' };
  const FILE_RE = /\.(pdf|zip|rar|7z|gz|tgz|tar|exe|dmg|apk|msi|docx?|xlsx?|pptx?|mp3|mp4|m4a|mov|avi|mkv|webm|jpe?g|png|gif|webp|svg|csv|txt)(\?|#|$)/i;

  // ---------- 存储 ----------

  const store = {
    get(k, d) {
      try {
        const v = localStorage.getItem('hw.' + k);
        return v ? JSON.parse(v) : d;
      } catch {
        return d;
      }
    },
    set(k, v) {
      try {
        localStorage.setItem('hw.' + k, JSON.stringify(v));
      } catch {
        /* 隐私模式下可能无法写入 */
      }
    },
  };
  const prefs = Object.assign(
    { mode: 'restructure', theme: 'light', fontSize: 18, font: 'sans', width: 'normal', remember: true, appTheme: 'auto' },
    store.get('prefs', {}),
  );
  if (!MODES[prefs.mode]) prefs.mode = 'restructure';
  const savePrefs = () => store.set('prefs', prefs);
  const siteModes = store.get('sites', {});

  // ---------- 工具 ----------

  const isLocal = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);

  function proxyBase() {
    // 本机开发时用开发服务器自带的中转站（线上 Worker 只允许正式网站调用）
    if (isLocal) return location.origin + '/proxy';
    return CFG.proxyUrl ? CFG.proxyUrl.replace(/\/+$/, '') : '';
  }

  function hostOf(url) {
    try {
      return new URL(url).hostname.replace(/^www\./, '');
    } catch {
      return '';
    }
  }

  function stripHash(url) {
    return String(url || '').split('#')[0];
  }

  function hue(str) {
    let h = 0;
    for (const c of str) h = (h * 31 + c.charCodeAt(0)) >>> 0;
    return h % 360;
  }

  function paintAvatar(el, host) {
    const letter = (host || '?').replace(/^www\./, '').charAt(0) || '?';
    el.textContent = letter;
    el.style.background = `hsl(${hue(host || '?')} 42% 42%)`;
  }

  function appUrl(target) {
    return location.pathname + '?url=' + encodeURIComponent(target);
  }

  function hwErr(code, message, extra) {
    return Object.assign(new Error(message || code), { hw: true, code }, extra);
  }

  /** 把用户输入的文字整理成网址。支持从一段分享文字里找出链接。 */
  function normalizeInput(raw) {
    raw = (raw || '').trim();
    if (!raw) return null;
    const m = raw.match(/https?:\/\/[^\s<>"'，。、；！？）)】」]+/i);
    if (m) raw = m[0];
    else if (/\s/.test(raw)) {
      const w = raw.split(/\s+/).find((s) => /^[\w-]+(\.[\w-]+)+/.test(s));
      if (!w) return null;
      raw = w;
    }
    if (!/^[a-z][\w+.-]*:/i.test(raw)) {
      if (/^[\w.-]+\.[a-z]{2,}([/:?#]|$)/i.test(raw) || /^(localhost|\d+\.\d+\.\d+\.\d+)([/:?#]|$)/.test(raw)) raw = 'https://' + raw;
      else return null;
    }
    try {
      const u = new URL(raw);
      return /^https?:$/.test(u.protocol) ? u.href : null;
    } catch {
      return null;
    }
  }

  function resolveParam(p) {
    try {
      const u = new URL(p, location.href);
      return /^https?:$/.test(u.protocol) ? u.href : null;
    } catch {
      return null;
    }
  }

  function timeAgo(t) {
    const s = (Date.now() - t) / 1000;
    if (s < 60) return '刚刚';
    if (s < 3600) return Math.floor(s / 60) + ' 分钟前';
    if (s < 86400) return Math.floor(s / 3600) + ' 小时前';
    if (s < 86400 * 7) return Math.floor(s / 86400) + ' 天前';
    const d = new Date(t);
    return d.getMonth() + 1 + ' 月 ' + d.getDate() + ' 日';
  }

  function icon(name) {
    return `<svg aria-hidden="true"><use href="#i-${name}"/></svg>`;
  }

  // ---------- 元素 ----------

  const home = $('#home');
  const viewer = $('#viewer');
  const frameWrap = $('#frame-wrap');
  const loading = $('#loading');
  const notice = $('#notice');
  const banner = $('#banner');
  const scrim = $('#scrim');
  const sheet = $('#sheet');
  const navBody = $('#nav-body');
  const tocBody = $('#toc-body');

  // ---------- 状态 ----------

  const S = {
    url: null,
    entry: null,
    mode: prefs.mode,
    prevMode: 'restructure',
    fit: false,
    iframe: null,
    token: 0,
    abort: null,
    timedOut: false,
    result: null,
    tocEls: [],
    tocLinks: [],
    lastY: 0,
    renderWidth: 0,
    ticking: false,
  };
  const cache = new Map();

  // ---------- 轻提示 ----------

  function toast(message, action, ms) {
    const host = $('#toasts');
    const el = document.createElement('div');
    el.className = 'toast';
    el.innerHTML = icon('check') + '<span></span>';
    el.querySelector('span').textContent = message;
    if (action) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = action.label;
      b.onclick = () => {
        action.run();
        dismiss();
      };
      el.appendChild(b);
    }
    host.appendChild(el);
    while (host.children.length > 2) host.firstChild.remove();
    let gone = false;
    function dismiss() {
      if (gone) return;
      gone = true;
      el.classList.add('out');
      setTimeout(() => el.remove(), 250);
    }
    setTimeout(dismiss, ms || 3200);
  }

  // ===================== 首页 =====================

  function showHome(hint) {
    cancelLoad();
    removeFrame();
    closeAll();
    viewer.hidden = true;
    home.hidden = false;
    document.title = 'HumanWeb · 让每个网页都适合你的屏幕';
    S.url = null;
    S.entry = null;
    $('#form-hint').textContent = hint || '';
    renderRecent();
    renderModePick();
  }

  function renderModePick() {
    $$('.mode-pick button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.mode === prefs.mode)));
    $('#mode-desc').textContent = MODES[prefs.mode].desc;
  }

  function renderRecent() {
    const list = store.get('history', []);
    const box = $('#recent');
    const ul = $('#recent-list');
    box.hidden = !list.length;
    ul.innerHTML = '';
    for (const item of list.slice(0, 8)) {
      const li = document.createElement('li');
      const a = document.createElement('a');
      a.className = 'recent-item';
      a.href = appUrl(item.url);
      a.innerHTML = '<span class="avatar"></span><span class="recent-text"><div class="recent-title"></div><div class="recent-host"></div></span><span class="recent-time"></span>';
      paintAvatar(a.querySelector('.avatar'), item.host);
      a.querySelector('.recent-title').textContent = item.title || item.host;
      a.querySelector('.recent-host').textContent = item.url.replace(/^https?:\/\/(www\.)?/, '');
      a.querySelector('.recent-time').textContent = timeAgo(item.t);
      a.addEventListener('click', (e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button) return;
        e.preventDefault();
        navigate(item.url);
      });
      li.appendChild(a);
      ul.appendChild(li);
    }
  }

  function addHistory(entry) {
    if (entry.url.startsWith(location.origin + location.pathname.replace(/[^/]*$/, '') + 'test/')) return;
    const list = store.get('history', []).filter((i) => i.url !== entry.url);
    list.unshift({ url: entry.url, title: entry.title, host: hostOf(entry.finalUrl), t: Date.now() });
    store.set('history', list.slice(0, 30));
  }

  function applyAppTheme() {
    const t = prefs.appTheme;
    if (t === 'auto') document.documentElement.removeAttribute('data-theme');
    else document.documentElement.setAttribute('data-theme', t);
    const names = { auto: ['auto', '外观：跟随系统'], light: ['sun', '外观：浅色'], dark: ['moon', '外观：深色'] };
    const btn = $('#theme-toggle');
    btn.innerHTML = icon(names[t][0]);
    btn.setAttribute('aria-label', names[t][1]);
    btn.title = names[t][1];
  }

  function initHome() {
    $('#open-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const url = normalizeInput($('#url-input').value);
      if (!url) {
        $('#form-hint').textContent = '请输入有效的网址，例如 example.com';
        $('#url-input').focus();
        return;
      }
      $('#form-hint').textContent = '';
      navigate(url);
    });
    $('#url-input').addEventListener('input', () => ($('#form-hint').textContent = ''));

    const paste = $('#paste-btn');
    if (!(navigator.clipboard && navigator.clipboard.readText)) paste.hidden = true;
    paste.addEventListener('click', async () => {
      try {
        const t = await navigator.clipboard.readText();
        const url = normalizeInput(t);
        $('#url-input').value = url || t.trim();
        if (url) navigate(url);
        else $('#form-hint').textContent = '剪贴板里没有找到网址';
      } catch {
        $('#form-hint').textContent = '无法读取剪贴板，请长按输入框手动粘贴';
        $('#url-input').focus();
      }
    });

    $$('.mode-pick button').forEach((b) =>
      b.addEventListener('click', () => {
        prefs.mode = b.dataset.mode;
        savePrefs();
        renderModePick();
      }),
    );

    $('#clear-history').addEventListener('click', () => {
      store.set('history', []);
      renderRecent();
      toast('浏览记录已清除');
    });

    $('#theme-toggle').addEventListener('click', () => {
      prefs.appTheme = { auto: 'light', light: 'dark', dark: 'auto' }[prefs.appTheme] || 'auto';
      savePrefs();
      applyAppTheme();
    });

    $$('[data-example]').forEach((a) =>
      a.addEventListener('click', (e) => {
        e.preventDefault();
        navigate(resolveParam(new URL(a.href).searchParams.get('url')));
      }),
    );

    $('#setup-banner').hidden = !!proxyBase();

    document.addEventListener('keydown', (e) => {
      if (e.key === '/' && !home.hidden && document.activeElement.tagName !== 'INPUT') {
        e.preventDefault();
        $('#url-input').focus();
      }
    });
  }

  // ===================== 路由 =====================

  function route() {
    const q = new URLSearchParams(location.search);
    if (!q.get('url') && (q.get('text') || q.get('title'))) {
      // 安卓"分享到 HumanWeb"
      const u = normalizeInput((q.get('text') || '') + ' ' + (q.get('title') || ''));
      if (u) {
        history.replaceState(null, '', appUrl(u));
        return route();
      }
    }
    const p = q.get('url');
    if (!p) return showHome();
    const target = resolveParam(p);
    if (!target) return showHome('网址格式不正确');
    openViewer(target, q.get('mode'));
  }

  function navigate(url, mode) {
    if (!url) return;
    // 同一页面内的锚点：直接滚动，不重新加载
    const hash = url.split('#')[1];
    if (hash && S.entry && S.iframe && !viewer.hidden && stripHash(url) === stripHash(S.entry.finalUrl)) {
      history.pushState(null, '', appUrl(url));
      S.url = url;
      scrollToId(S.iframe.contentDocument, hash);
      return;
    }
    history.pushState(null, '', appUrl(url));
    openViewer(url, mode);
  }

  function scrollToHash() {
    const hash = (S.url || '').split('#')[1];
    if (hash && S.iframe) scrollToId(S.iframe.contentDocument, hash);
  }

  // ===================== 查看页 =====================

  function siteMode(host) {
    return prefs.remember && MODES[siteModes[host]] ? siteModes[host] : null;
  }

  function openViewer(url, modeParam) {
    S.restoreRatio = null;
    home.hidden = true;
    viewer.hidden = false;
    closeAll();
    const host = hostOf(url);
    S.url = url;
    S.mode = MODES[modeParam] ? modeParam : siteMode(host) || prefs.mode;
    S.fit = false;
    setMeta(host, host);
    setOriginal(url);
    renderNav([]);
    renderToc([]);
    syncModeUi();
    load(url);
  }

  function setMeta(title, host) {
    $('#page-title').textContent = title || host;
    $('#page-host').textContent = host;
    paintAvatar($('#page-avatar'), host);
    document.title = (title || host) + ' · HumanWeb';
  }

  function setOriginal(url) {
    for (const id of ['#btn-original', '#loading-original', '#sheet-original']) $(id).href = url;
  }

  // ---------- 加载 ----------

  function cancelLoad() {
    S.token++;
    if (S.abort) S.abort.abort();
    S.abort = null;
  }

  function showLoading(step) {
    loading.hidden = false;
    $('#loading-step').textContent = step;
  }

  function hideLoading() {
    loading.hidden = true;
  }

  async function load(url, force) {
    cancelLoad();
    const token = S.token;
    hideNotice();
    hideBanner();
    showLoading('正在获取网页…');
    try {
      const key = stripHash(url);
      let entry = !force && cache.get(key);
      if (!entry) {
        const ac = new AbortController();
        S.abort = ac;
        S.timedOut = false;
        const timer = setTimeout(() => {
          S.timedOut = true;
          ac.abort();
        }, 25000);
        S.relayDown = false;
        let settled = false;
        const viaRelay = new URL(url).origin !== location.origin;
        // 等了 7 秒还没结果：顺便检查中转站本身能不能连上，区分"原网站慢"和"连不上中转站"
        const slow = setTimeout(async () => {
          if (token !== S.token || settled) return;
          showLoading(viaRelay ? '有点慢，正在检查网络…' : '原网站响应有点慢，还在等待…');
          if (!viaRelay) return;
          const ok = await probeRelay();
          if (token !== S.token || settled) return;
          if (!ok) {
            S.relayDown = true;
            ac.abort();
          } else {
            showLoading('网络正常，原网站响应有点慢，还在等待…');
          }
        }, 7000);
        let fetched;
        try {
          fetched = await fetchPage(url, ac.signal);
        } finally {
          settled = true;
          clearTimeout(timer);
          clearTimeout(slow);
        }
        if (token !== S.token) return;
        showLoading('正在整理排版…');
        entry = prepareEntry(fetched, key);
        cache.set(key, entry);
        if (cache.size > 12) cache.delete(cache.keys().next().value);
      }
      S.entry = entry;
      setMeta(entry.title, hostOf(entry.finalUrl));
      setOriginal(entry.finalUrl);
      addHistory(entry);
      await render(token);
    } catch (err) {
      if (token !== S.token) return;
      console.error(err);
      hideLoading();
      removeFrame();
      if (err.hw) showNotice(err.code, err);
      else showNotice('error', { message: err.message });
    }
  }

  async function fetchPage(url, signal) {
    const u = new URL(url);
    let res;
    let finalUrl = url;
    let status = 200;
    try {
      if (u.origin === location.origin) {
        res = await fetch(url, { signal, credentials: 'same-origin' });
        finalUrl = res.url || url;
        status = res.status;
      } else {
        const base = proxyBase();
        if (!base) throw hwErr('no_proxy');
        const p = new URL(base);
        p.searchParams.set('url', url);
        res = await fetch(p.href, { signal, credentials: 'omit' });
        if (!res.ok) {
          let j = null;
          try {
            j = await res.json();
          } catch {
            /* 不是中转站返回的格式 */
          }
          throw hwErr((j && j.error) || 'proxy_error', j && j.message, {
            finalUrl: j && j.finalUrl,
            contentType: j && j.contentType,
            status: res.status,
          });
        }
        finalUrl = res.headers.get('X-HumanWeb-Final-URL') || url;
        status = Number(res.headers.get('X-HumanWeb-Status')) || 200;
      }
    } catch (e) {
      if (e.hw) throw e;
      if (signal.aborted) {
        if (S.relayDown) throw hwErr('relay_unreachable');
        if (S.timedOut) throw hwErr(u.origin !== location.origin && !(await probeRelay()) ? 'relay_unreachable' : 'timeout');
        throw e;
      }
      if (u.origin !== location.origin && !(await probeRelay())) throw hwErr('relay_unreachable');
      throw hwErr('network');
    }
    const type = res.headers.get('Content-Type') || '';
    if (type && !/html|xml|text\/plain/i.test(type)) throw hwErr('not_html', null, { finalUrl, contentType: type });
    const buf = await res.arrayBuffer();
    let html = E.decodeHtml(buf, type);
    if (/text\/plain/i.test(type)) {
      html = '<!DOCTYPE html><title>' + E.escapeHtml(hostOf(finalUrl)) + '</title><pre style="white-space:pre-wrap;font:15px/1.7 ui-monospace,monospace;padding:16px">' + E.escapeHtml(html) + '</pre>';
    }
    return { html, finalUrl, status, type };
  }

  /**
   * 检查中转站能不能连上：让它抓一个很快的小网页。
   * 只要中转站有回应（哪怕是拒绝），就说明网络是通的。结果缓存 1 分钟。
   */
  let probeCache = null;
  async function probeRelay() {
    const base = proxyBase();
    if (!base) return false;
    if (probeCache && Date.now() - probeCache.t < 60000) return probeCache.ok;
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 8000);
    let ok = false;
    try {
      const p = new URL(base);
      p.searchParams.set('url', 'https://example.com/');
      const res = await fetch(p.href, { signal: ac.signal, credentials: 'omit', cache: 'no-store' });
      ok = res.status > 0;
    } catch {
      ok = false;
    } finally {
      clearTimeout(timer);
    }
    probeCache = { ok, t: Date.now() };
    return ok;
  }

  const CHALLENGE_RE = /cf-browser-verification|challenge-platform|cf_chl_opt|<title>\s*(just a moment|attention required)|captcha-delivery|px-captcha|_incapsula_|安全验证|人机验证|请完成验证/i;

  function prepareEntry({ html, finalUrl, status }, url) {
    const doc = E.parse(html);
    const head = doc.head || doc.documentElement;
    const b = doc.querySelector('base[href]');
    if (b) {
      try {
        b.setAttribute('href', new URL(b.getAttribute('href'), finalUrl).href);
      } catch {
        b.remove();
      }
    }
    if (!doc.querySelector('base[href]')) {
      const nb = doc.createElement('base');
      nb.setAttribute('href', finalUrl);
      head.insertBefore(nb, head.firstChild);
    }
    const og = doc.querySelector('meta[property="og:title"]');
    const title = (doc.title || '').trim() || (og && og.content) || hostOf(finalUrl);
    const analysis = E.analyze(doc);
    const challenge = analysis.textLength < 1500 && CHALLENGE_RE.test(html.slice(0, 30000));
    const lang = doc.documentElement.getAttribute('lang') || '';
    // 预判有没有导航和目录，让两侧面板在排版前就占好位置
    let navGuess = false;
    try {
      navGuess = E.extractNav(doc.cloneNode(true)).total > 0;
    } catch {
      navGuess = false;
    }
    const tocGuess = doc.querySelectorAll('h1,h2,h3,h4').length >= 3;
    E.sanitize(doc, finalUrl);
    return { url, finalUrl, status, title, analysis, challenge, lang, navGuess, tocGuess, html: E.serialize(doc), forceView: false };
  }

  // ---------- 渲染 ----------

  function removeFrame() {
    if (S.iframe) S.iframe.remove();
    S.iframe = null;
    S.tocEls = [];
  }

  function makeFrame() {
    removeFrame();
    const f = document.createElement('iframe');
    // 不加 allow-scripts：网页里的任何脚本都不会运行
    f.setAttribute('sandbox', 'allow-same-origin allow-forms');
    f.setAttribute('referrerpolicy', 'no-referrer');
    f.setAttribute('title', '网页内容');
    f.className = 'is-hidden';
    frameWrap.insertBefore(f, frameWrap.firstChild);
    S.iframe = f;
    return f;
  }

  /** 等到样式表都加载完（或超时），这时排版才是准确的。 */
  function waitReady(f) {
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearInterval(poll);
        clearTimeout(timer);
        resolve();
      };
      f.addEventListener('load', finish, { once: true });
      const timer = setTimeout(finish, 6000);
      const poll = setInterval(() => {
        const d = f.contentDocument;
        if (!d || d.URL !== 'about:srcdoc' || d.readyState === 'loading') return;
        const links = [...d.querySelectorAll('link[rel~="stylesheet"]')];
        if (links.every((l) => l.sheet)) finish();
      }, 80);
    });
  }

  async function render(token) {
    if (token === undefined) {
      cancelLoad();
      token = S.token;
    }
    const entry = S.entry;
    if (!entry) return;
    hideNotice();
    hideBanner();
    syncModeUi();
    if (entry.challenge && !entry.forceView) return stop('challenge');
    if (entry.status >= 400 && !entry.forceView) return stop('upstream_status', { status: entry.status });
    if (entry.analysis.frameset) return stop('frameset', { frames: entry.analysis.frameset });
    if (entry.analysis.shell && S.mode !== 'reader' && !entry.forceView) return stop('shell');
    if (S.mode === 'reader') return renderReader(token);
    return renderPage(token);
  }

  function stop(kind, extra) {
    hideLoading();
    removeFrame();
    renderNav([]);
    renderToc([]);
    showNotice(kind, extra);
  }

  async function renderPage(token) {
    showLoading('正在整理排版…');
    viewer.classList.toggle('has-nav', S.mode === 'restructure' && !S.fit && S.entry.navGuess);
    viewer.classList.toggle('has-toc', S.entry.tocGuess);
    const f = makeFrame();
    f.srcdoc = S.entry.html;
    let loaded = false;
    f.addEventListener('load', () => (loaded = true), { once: true });
    await waitReady(f);
    if (token !== S.token) return;
    const d = f.contentDocument;
    const w = f.contentWindow;
    let result;
    try {
      if (S.fit) {
        E.fitToWidth(d);
        result = { nav: [], toc: E.buildToc(d, w), report: null, canvas: false };
      } else {
        result = E.adapt(d, w, { mode: S.mode });
      }
    } catch (e) {
      console.error('HumanWeb 整理失败', e);
      result = { nav: [], toc: [], report: null, failed: true };
    }
    S.result = result;
    S.renderWidth = frameWrap.clientWidth;
    bindFrame(f);
    renderNav(result.nav);
    renderToc(result.toc);
    f.classList.remove('is-hidden');
    hideLoading();
    summarize(result, S.quiet);
    S.quiet = false;
    if (S.restoreRatio != null) restoreScroll();
    else scrollToHash();
    if (!loaded) {
      // 图片等资源加载完后，再检查一次有没有新的溢出
      f.addEventListener(
        'load',
        () => {
          if (token !== S.token || !f.isConnected) return;
          try {
            if (S.fit) E.fitToWidth(d);
            else E.adapt(d, w, { mode: 'repair' });
          } catch (e) {
            console.error(e);
          }
        },
        { once: true },
      );
    }
  }

  let readabilityPromise = null;
  function loadReadability() {
    if (window.Readability) return Promise.resolve();
    if (!readabilityPromise) {
      readabilityPromise = new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = CFG.readabilityUrl;
        s.crossOrigin = 'anonymous';
        s.onload = () => (window.Readability ? resolve() : reject(new Error('Readability 加载失败')));
        s.onerror = () => {
          readabilityPromise = null;
          reject(new Error('Readability 加载失败'));
        };
        document.head.appendChild(s);
        setTimeout(() => reject(new Error('Readability 加载超时')), 12000);
      });
    }
    return readabilityPromise;
  }

  async function renderReader(token) {
    showLoading('正在提取正文…');
    const entry = S.entry;
    let article = null;
    let nav = [];
    try {
      nav = E.extractNav(E.parse(entry.html)).sections;
    } catch {
      nav = [];
    }
    try {
      await loadReadability();
      if (token !== S.token) return;
      const d = E.parse(entry.html);
      article = new window.Readability(d, { charThreshold: 250 }).parse();
      if (article && (article.textContent || '').trim().length < 120) article = null;
    } catch (e) {
      console.warn(e);
    }
    if (token !== S.token) return;
    if (!article && entry.analysis.embedded) article = Object.assign({ siteName: '' }, entry.analysis.embedded);
    if (!article) return stop('no_article');
    if (!article.title) article.title = entry.title;
    if (!article.lang) article.lang = entry.lang;
    // 正文开头就是大标题时，用它当标题，避免标题出现两次
    if (article.content) {
      const tpl = document.createElement('template');
      tpl.innerHTML = article.content;
      const first = tpl.content.querySelector('h1, h2');
      const before = first ? (tpl.content.textContent.indexOf(first.textContent) || 0) : -1;
      if (first && before >= 0 && before < 40 && first.textContent.trim().length > 3) {
        article.title = first.textContent.trim();
        first.remove();
        article.content = tpl.innerHTML;
      }
    }

    const f = makeFrame();
    f.srcdoc = E.readerHtml(article, { url: entry.finalUrl, base: entry.finalUrl, prefs });
    await waitReady(f);
    if (token !== S.token) return;
    const d = f.contentDocument;
    const w = f.contentWindow;
    S.result = { nav, toc: E.buildToc(d, w) };
    S.renderWidth = frameWrap.clientWidth;
    bindFrame(f);
    renderNav(nav);
    renderToc(S.result.toc);
    f.classList.remove('is-hidden');
    hideLoading();
    if (S.restoreRatio != null) restoreScroll();
    else scrollToHash();
  }

  function summarize(result, quiet) {
    if (result.failed) {
      showBanner('整理这个网页时出错了，现在显示的是只做了基础处理的版本。', [{ label: '打开原网页', href: S.entry.finalUrl }]);
      return;
    }
    if (result.canvas) {
      showBanner('<strong>这个网页主要是画布绘制的</strong>，内容无法重新排版。', [
        { label: '整页缩放', run: () => setFit(true) },
        { label: '打开原网页', href: S.entry.finalUrl },
      ]);
    } else if (result.report && result.report.clipped && !S.fit) {
      showBanner('还有少量内容超出屏幕，已经禁止左右拖动。看不全时可以用整页缩放。', [{ label: '整页缩放', run: () => setFit(true) }]);
    }
    const r = result.report;
    if (!r || quiet) return;
    const parts = [];
    if (r.overflow) parts.push('修复 ' + r.overflow + ' 处溢出');
    if (r.overlays) parts.push('移除 ' + r.overlays + ' 个弹窗');
    const navCount = result.nav.reduce((n, s) => n + countItems(s.items), 0);
    if (navCount) parts.push('整理 ' + navCount + ' 个导航项');
    if (r.tabs + r.accordions) parts.push('恢复 ' + (r.tabs + r.accordions) + ' 个折叠内容');
    if (parts.length) toast(parts.slice(0, 3).join(' · '));
  }

  function countItems(items) {
    return items.reduce((n, i) => n + 1 + countItems(i.children), 0);
  }

  // ---------- iframe 内的交互 ----------

  function bindFrame(f) {
    const d = f.contentDocument;
    const w = f.contentWindow;
    S.lastY = 0;
    d.addEventListener('click', onFrameClick, true);
    d.addEventListener('auxclick', onFrameClick, true);
    d.addEventListener('submit', onFrameSubmit, true);
    d.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') closeAll();
    });
    w.addEventListener('scroll', onFrameScroll, { passive: true });
  }

  function onFrameClick(e) {
    const a = e.target.closest && e.target.closest('a[href]');
    if (!a) return;
    const raw = (a.getAttribute('href') || '').trim();
    e.preventDefault();
    const d = a.ownerDocument;
    if (raw.startsWith('#')) {
      scrollToId(d, raw.slice(1));
      return;
    }
    let href;
    try {
      href = new URL(raw, d.baseURI).href;
    } catch {
      return;
    }
    if (/^(javascript|vbscript|data):/i.test(href)) return;
    if (S.entry && stripHash(href) === stripHash(S.entry.finalUrl) && href.includes('#')) {
      scrollToId(d, href.split('#')[1]);
      return;
    }
    if (!/^https?:/i.test(href)) {
      window.location.href = href; // 邮件、电话等
      return;
    }
    if (a.hasAttribute('data-hw-external') || a.hasAttribute('download') || FILE_RE.test(new URL(href).pathname)) {
      window.open(href, '_blank', 'noopener');
      return;
    }
    if (e.type === 'auxclick' || e.metaKey || e.ctrlKey || e.shiftKey) {
      window.open(appUrl(href), '_blank', 'noopener');
      return;
    }
    navigate(href);
  }

  function scrollToId(d, id) {
    let decoded = id;
    try {
      decoded = decodeURIComponent(id);
    } catch {
      /* 保持原样 */
    }
    const t = d.getElementById(decoded) || d.getElementsByName(decoded)[0];
    if (t) t.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function onFrameSubmit(e) {
    e.preventDefault();
    const form = e.target;
    const method = (form.getAttribute('method') || 'get').toLowerCase();
    if (method !== 'get') {
      toast('这个表单需要在原网页提交', { label: '打开原网页', run: () => window.open(S.entry.finalUrl, '_blank', 'noopener') }, 5000);
      return;
    }
    let action;
    try {
      action = new URL(form.getAttribute('action') || S.entry.finalUrl, form.ownerDocument.baseURI);
    } catch {
      return;
    }
    let data;
    try {
      data = new FormData(form, e.submitter);
    } catch {
      data = new FormData(form);
    }
    const params = new URLSearchParams();
    for (const [k, v] of data) if (typeof v === 'string') params.append(k, v);
    action.search = params.toString();
    action.hash = '';
    navigate(action.href);
  }

  function onFrameScroll() {
    if (S.ticking) return;
    S.ticking = true;
    requestAnimationFrame(() => {
      S.ticking = false;
      const f = S.iframe;
      if (!f || !f.contentWindow) return;
      const y = f.contentWindow.scrollY;
      const dy = y - S.lastY;
      if (y < 60) viewer.classList.remove('bar-hidden');
      else if (dy > 10) viewer.classList.add('bar-hidden');
      else if (dy < -10) viewer.classList.remove('bar-hidden');
      if (Math.abs(dy) > 10 || y < 60) S.lastY = y;
      spyToc();
    });
  }

  // ---------- 导航菜单 ----------

  function renderNav(sections) {
    navBody.innerHTML = '';
    const has = sections.length > 0;
    viewer.classList.toggle('has-nav', has);
    $('#fab-nav').disabled = !has;
    $('#btn-nav-top').disabled = !has;
    $('#nav-search-wrap').hidden = true;
    $('#nav-search').value = '';
    if (!has) {
      navBody.innerHTML = '<div class="panel-empty">这个网页没有找到导航菜单</div>';
      return;
    }
    const current = S.entry ? stripHash(S.entry.finalUrl) : '';
    let total = 0;
    const build = (items, depth) => {
      const ul = document.createElement('ul');
      if (depth === 0) ul.className = 'tree';
      for (const item of items) {
        total++;
        const li = document.createElement('li');
        const row = document.createElement('div');
        row.className = 'tree-row';
        let main;
        if (item.href) {
          main = document.createElement('a');
          main.href = appUrl(item.href);
          main.dataset.target = item.href;
          if (!item.href.includes('#') && stripHash(item.href) === current) row.classList.add('active');
        } else {
          main = document.createElement('button');
          main.type = 'button';
          main.className = 'tree-label';
        }
        main.textContent = item.label;
        row.appendChild(main);
        if (item.children.length) {
          const t = document.createElement('button');
          t.type = 'button';
          t.className = 'tree-toggle';
          t.setAttribute('aria-label', '展开 ' + item.label);
          t.setAttribute('aria-expanded', 'false');
          t.innerHTML = icon('chevron');
          row.appendChild(t);
          li.appendChild(row);
          li.appendChild(build(item.children, depth + 1));
        } else {
          li.appendChild(row);
        }
        ul.appendChild(li);
      }
      return ul;
    };
    for (const s of sections) {
      if (sections.length > 1 || s.title !== '主导航') {
        const h = document.createElement('div');
        h.className = 'nav-section-title';
        h.textContent = s.title;
        navBody.appendChild(h);
      }
      navBody.appendChild(build(s.items, 0));
    }
    // 展开当前页面所在的分支
    $$('.tree-row.active', navBody).forEach((row) => {
      let li = row.parentElement.parentElement.closest('li');
      while (li) {
        setOpen(li, true);
        li = li.parentElement.closest('li');
      }
    });
    $('#nav-search-wrap').hidden = total < 12;
  }

  function setOpen(li, open) {
    li.classList.toggle('open', open);
    const t = li.querySelector(':scope > .tree-row .tree-toggle');
    if (t) t.setAttribute('aria-expanded', String(open));
  }

  navBody.addEventListener('click', (e) => {
    const toggle = e.target.closest('.tree-toggle, .tree-label');
    if (toggle) {
      const li = toggle.closest('li');
      setOpen(li, !li.classList.contains('open'));
      return;
    }
    const a = e.target.closest('a[data-target]');
    if (a && !(e.metaKey || e.ctrlKey || e.shiftKey)) {
      e.preventDefault();
      closeAll();
      navigate(a.dataset.target);
    }
  });

  $('#nav-search').addEventListener('input', (e) => {
    const q = e.target.value.trim().toLowerCase();
    const lis = $$('li', navBody);
    if (!q) {
      lis.forEach((li) => {
        li.hidden = false;
        setOpen(li, false);
        const label = li.querySelector(':scope > .tree-row > a, :scope > .tree-row > .tree-label');
        if (label) label.textContent = label.textContent;
      });
      $$('.nav-section-title', navBody).forEach((h) => (h.hidden = false));
      return;
    }
    // 从最深的一层往上判断
    for (const li of lis.reverse()) {
      const label = li.querySelector(':scope > .tree-row > a, :scope > .tree-row > .tree-label');
      const t = label ? label.textContent : '';
      const self = t.toLowerCase().includes(q);
      const child = [...li.querySelectorAll(':scope > ul > li')].some((c) => !c.hidden);
      li.hidden = !self && !child;
      setOpen(li, child);
      if (label) {
        label.textContent = t;
        if (self) {
          const i = t.toLowerCase().indexOf(q);
          label.innerHTML = '';
          label.append(t.slice(0, i));
          const m = document.createElement('mark');
          m.textContent = t.slice(i, i + q.length);
          label.append(m, t.slice(i + q.length));
        }
      }
    }
  });

  // ---------- 目录 ----------

  function renderToc(toc) {
    tocBody.innerHTML = '';
    const has = toc.length > 0;
    viewer.classList.toggle('has-toc', has);
    $('#fab-toc').disabled = !has;
    $('#btn-toc-top').disabled = !has;
    S.tocLinks = [];
    S.tocEls = [];
    if (!has) {
      tocBody.innerHTML = '<div class="panel-empty">这个网页没有足够的标题来生成目录</div>';
      return;
    }
    const ul = document.createElement('ul');
    ul.className = 'toc';
    const d = S.iframe && S.iframe.contentDocument;
    for (const item of toc) {
      const li = document.createElement('li');
      const a = document.createElement('a');
      a.href = '#' + item.id;
      a.className = 'lv' + Math.min(item.level, 3);
      a.textContent = item.text;
      a.addEventListener('click', (e) => {
        e.preventDefault();
        const el = S.iframe && S.iframe.contentDocument.getElementById(item.id);
        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
        if (window.innerWidth < 900) closeAll();
      });
      li.appendChild(a);
      ul.appendChild(li);
      S.tocLinks.push(a);
      S.tocEls.push(d ? d.getElementById(item.id) : null);
    }
    tocBody.appendChild(ul);
    spyToc();
  }

  function spyToc() {
    if (!S.tocEls.length) return;
    let active = 0;
    for (let i = 0; i < S.tocEls.length; i++) {
      const el = S.tocEls[i];
      if (el && el.getBoundingClientRect().top <= 100) active = i;
    }
    S.tocLinks.forEach((a, i) => a.classList.toggle('active', i === active));
    const a = S.tocLinks[active];
    if (a && window.innerWidth >= 900) {
      const box = tocBody.getBoundingClientRect();
      const r = a.getBoundingClientRect();
      if (r.top < box.top || r.bottom > box.bottom) a.scrollIntoView({ block: 'nearest' });
    }
  }

  // ---------- 面板 ----------

  function openLayer(name) {
    closeAll();
    viewer.classList.remove('bar-hidden');
    if (name === 'sheet') {
      sheet.hidden = false;
      syncSheet();
    } else {
      viewer.classList.add(name + '-open');
    }
    scrim.hidden = false;
    scrim.style.background = name === 'sheet' && window.innerWidth >= 700 ? 'transparent' : '';
    $(name === 'nav' ? '#fab-nav' : name === 'toc' ? '#fab-toc' : '#fab-settings').setAttribute('aria-pressed', 'true');
  }

  function closeAll() {
    viewer.classList.remove('nav-open', 'toc-open');
    sheet.hidden = true;
    scrim.hidden = true;
    $$('.fab-bar button').forEach((b) => b.removeAttribute('aria-pressed'));
  }

  function togglePanel(name) {
    const pinnedAt = name === 'nav' ? 1200 : 900;
    if (window.innerWidth >= pinnedAt) {
      viewer.classList.toggle(name + '-collapsed');
      return;
    }
    if (viewer.classList.contains(name + '-open')) closeAll();
    else openLayer(name);
  }

  // ---------- 模式与设置 ----------

  function syncModeUi() {
    for (const seg of ['#mode-seg', '#mode-seg-sheet']) {
      $$(seg + ' button').forEach((b) => b.setAttribute('aria-checked', String(!S.fit && b.dataset.mode === S.mode)));
    }
    viewer.classList.toggle('mode-reader', S.mode === 'reader');
    const fr = $('#fab-reader');
    fr.setAttribute('aria-pressed', String(S.mode === 'reader'));
    fr.querySelector('span').textContent = S.mode === 'reader' ? '原排版' : '阅读';
    $('#mode-help').textContent = S.fit ? '整页缩放已开启：页面按比例缩小到屏幕宽度。' : MODES[S.mode].desc;
    frameWrap.style.setProperty('--reader-bg', READER_BG[prefs.theme] || READER_BG.light);
  }

  function setMode(mode) {
    if (!MODES[mode] || (mode === S.mode && !S.fit)) return;
    if (S.mode !== 'reader') S.prevMode = S.mode;
    S.mode = mode;
    S.fit = false;
    const host = hostOf(S.url);
    if (prefs.remember && host) {
      siteModes[host] = mode;
      store.set('sites', siteModes);
    }
    syncModeUi();
    syncSheet();
    rerender();
  }

  function setFit(on) {
    S.fit = on;
    if (on && S.mode === 'reader') S.mode = S.prevMode || 'restructure';
    syncModeUi();
    syncSheet();
    rerender();
  }

  function rerender() {
    if (!S.entry) return;
    viewer.classList.remove('bar-hidden');
    const w = S.iframe && S.iframe.contentWindow;
    if (w && w.document && w.document.documentElement) {
      const max = w.document.documentElement.scrollHeight - w.innerHeight;
      S.restoreRatio = max > 0 ? w.scrollY / max : 0;
    }
    render();
  }

  function restoreScroll() {
    if (S.restoreRatio == null || !S.iframe) return;
    const w = S.iframe.contentWindow;
    const max = w.document.documentElement.scrollHeight - w.innerHeight;
    if (max > 0 && S.restoreRatio > 0) w.scrollTo(0, Math.round(max * S.restoreRatio));
    S.restoreRatio = null;
  }

  function syncSheet() {
    $('#reader-settings').classList.toggle('is-disabled', S.mode !== 'reader');
    $$('#theme-swatches button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.theme === prefs.theme)));
    $$('#font-seg button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.font === prefs.font)));
    $$('#width-seg button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.width === prefs.width)));
    $('#font-size').value = prefs.fontSize;
    $('#font-size-out').textContent = prefs.fontSize;
    $('#fit-toggle').checked = S.fit;
    $('#remember-toggle').checked = prefs.remember;
  }

  function applyReaderPrefs() {
    savePrefs();
    syncSheet();
    syncModeUi();
    const d = S.mode === 'reader' && S.iframe && S.iframe.contentDocument;
    if (!d) return;
    const root = d.documentElement;
    root.setAttribute('data-theme', prefs.theme);
    root.setAttribute('data-font', prefs.font);
    root.setAttribute('data-width', prefs.width);
    root.style.setProperty('--fs', prefs.fontSize + 'px');
  }

  function initViewer() {
    $('#btn-home').addEventListener('click', () => {
      history.pushState(null, '', location.pathname);
      showHome();
    });
    $$('#mode-seg button, #mode-seg-sheet button').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode)));
    $('#fab-nav').addEventListener('click', () => togglePanel('nav'));
    $('#fab-toc').addEventListener('click', () => togglePanel('toc'));
    $('#btn-nav-top').addEventListener('click', () => togglePanel('nav'));
    $('#btn-toc-top').addEventListener('click', () => togglePanel('toc'));
    $('#fab-reader').addEventListener('click', () => setMode(S.mode === 'reader' ? S.prevMode || 'restructure' : 'reader'));
    const openSheet = () => (sheet.hidden ? openLayer('sheet') : closeAll());
    $('#fab-settings').addEventListener('click', openSheet);
    $('#btn-settings').addEventListener('click', openSheet);
    scrim.addEventListener('click', closeAll);
    $$('[data-close]').forEach((b) =>
      b.addEventListener('click', () => {
        const panel = b.closest('.panel');
        if (panel && !viewer.classList.contains('nav-open') && !viewer.classList.contains('toc-open')) {
          viewer.classList.add(panel.id === 'panel-nav' ? 'nav-collapsed' : 'toc-collapsed');
        }
        closeAll();
      }),
    );
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') closeAll();
    });
    $('#cancel-load').addEventListener('click', () => {
      history.pushState(null, '', location.pathname);
      showHome();
    });

    $$('#theme-swatches button').forEach((b) =>
      b.addEventListener('click', () => {
        prefs.theme = b.dataset.theme;
        applyReaderPrefs();
      }),
    );
    $$('#font-seg button').forEach((b) =>
      b.addEventListener('click', () => {
        prefs.font = b.dataset.font;
        applyReaderPrefs();
      }),
    );
    $$('#width-seg button').forEach((b) =>
      b.addEventListener('click', () => {
        prefs.width = b.dataset.width;
        applyReaderPrefs();
      }),
    );
    $('#font-size').addEventListener('input', (e) => {
      prefs.fontSize = Number(e.target.value);
      applyReaderPrefs();
    });
    $('#fit-toggle').addEventListener('change', (e) => setFit(e.target.checked));
    $('#remember-toggle').addEventListener('change', (e) => {
      prefs.remember = e.target.checked;
      savePrefs();
      const host = hostOf(S.url);
      if (prefs.remember && host) siteModes[host] = S.mode;
      else delete siteModes[host];
      store.set('sites', siteModes);
    });
    $('#btn-reload').addEventListener('click', () => {
      closeAll();
      cache.delete(stripHash(S.url));
      load(S.url, true);
    });

    // 网页区域宽度变化（旋转屏幕、调整窗口、侧栏展开收起）时重新排版
    let resizeTimer = 0;
    const onResize = () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        if (window.innerWidth >= 1200) viewer.classList.remove('nav-open');
        if (window.innerWidth >= 900) viewer.classList.remove('toc-open');
        if (viewer.hidden || !S.entry || !S.iframe || S.mode === 'reader' || !loading.hidden) return;
        if (!S.renderWidth || Math.abs(frameWrap.clientWidth - S.renderWidth) < 30) return;
        S.quiet = true;
        rerender();
      }, 300);
    };
    if (window.ResizeObserver) new ResizeObserver(onResize).observe(frameWrap);
    else window.addEventListener('resize', onResize);
  }

  // ---------- 提示页 ----------

  function noticeSpec(kind, x) {
    const msg = x && x.message && x.message !== kind ? x.message : '';
    const embedded = S.entry && S.entry.analysis && S.entry.analysis.embedded;
    const specs = {
      no_proxy: ['alert', '还没有配置中转站', '现在只能打开示例页面。部署 Cloudflare Worker 并填写 js/config.js 后，就能打开任意网页。', ['original', 'home']],
      invalid_url: ['alert', '网址格式不正确', '请检查网址是否完整，例如 https://example.com。', ['home', 'original']],
      blocked_host: ['alert', '不能打开这个地址', '出于安全考虑，HumanWeb 不能访问内网或本机地址。', ['original', 'home']],
      forbidden_origin: ['alert', '中转站拒绝了请求', '中转站只允许指定的网站使用。请检查 Worker 里允许的网站地址是否包含当前网站。', ['original', 'retry']],
      method_not_allowed: ['alert', '请求方式不对', msg || '中转站只支持读取网页。', ['original', 'retry']],
      timeout: ['alert', '原网站响应太慢', '等了很久也没有返回内容。可以重试，或者直接打开原网页。', ['original', 'retry']],
      upstream_unreachable: ['alert', '连不上原网站', '网址可能写错了，或者原网站暂时无法访问。', ['original', 'retry', 'home']],
      network: ['alert', '网络出错了', '请检查网络连接后重试。', ['retry', 'original']],
      relay_unreachable: [
        'alert',
        '连不上 HumanWeb 中转站',
        '你现在的网络访问不了中转站（Cloudflare 的 workers.dev 地址），所以没法替你获取网页。这在中国大陆网络下很常见。可以直接打开原网页，或者改用书签版——它不需要中转站。',
        ['original', 'bookmarklet', 'retry'],
      ],
      proxy_error: ['alert', '中转站出错了', msg || '中转站返回了意外的结果。', ['retry', 'original']],
      too_large: ['alert', '网页太大了', '这个网页超过 5 MB，HumanWeb 处理不了。', ['original', 'home']],
      too_many_redirects: ['alert', '网页跳转次数太多', '原网站一直在重定向，可能需要登录或有其他限制。', ['original', 'bookmarklet']],
      not_html: ['info', '这不是一个网页', '这个链接指向的是文件、图片或视频，请直接打开原链接。', ['original', 'home']],
      challenge: ['alert', '原网站开启了人机验证', '这个网站要求在浏览器里完成验证，HumanWeb 无法替你通过。请直接打开原网页，或者使用书签版。', ['original', 'bookmarklet', 'force']],
      upstream_status: ['alert', '原网站返回了错误' + (x && x.status ? '（' + x.status + '）' : ''), '网页可能不存在、需要登录，或者原网站拒绝了访问。', ['original', 'force', 'retry']],
      shell: [
        'info',
        '这个网页需要运行脚本才能显示',
        embedded
          ? '网页内容是由脚本生成的，HumanWeb 出于安全考虑不运行网页脚本。不过网页里带有正文数据，可以用阅读模式查看。'
          : '网页内容是由脚本生成的，HumanWeb 出于安全考虑不运行网页脚本。请打开原网页，或者用书签版在原网页上直接整理。',
        embedded ? ['reader', 'original', 'bookmarklet', 'force'] : ['original', 'bookmarklet', 'force'],
      ],
      no_article: ['info', '没有找到正文', '这个网页可能不是文章页。可以换成重组模式查看，或者打开原网页。', ['restructure', 'original']],
      frameset: ['info', '这是一个框架网页', '它由几个独立的网页拼在一起。选择要查看的部分：', ['original']],
      error: ['alert', '出了点问题', msg || '处理这个网页时发生了意外错误。', ['retry', 'original']],
    };
    return specs[kind] || specs.error;
  }

  function showNotice(kind, extra) {
    const [ic, title, text, actions] = noticeSpec(kind, extra);
    const original = (extra && extra.finalUrl) || (S.entry && S.entry.finalUrl) || S.url;
    notice.innerHTML = '';
    const card = document.createElement('div');
    card.className = 'notice-card';
    card.innerHTML = `<div class="notice-icon ${ic === 'info' ? 'info' : ''}">${icon(ic)}</div><h2></h2><p></p>`;
    card.querySelector('h2').textContent = title;
    card.querySelector('p').textContent = text;

    if (kind === 'frameset' && extra && extra.frames) {
      const ul = document.createElement('ul');
      ul.className = 'frame-list';
      for (const fr of extra.frames) {
        const li = document.createElement('li');
        const a = document.createElement('a');
        a.href = appUrl(fr.href);
        a.innerHTML = '<span></span><small></small>';
        a.querySelector('span').textContent = fr.name;
        a.querySelector('small').textContent = hostOf(fr.href);
        a.addEventListener('click', (e) => {
          e.preventDefault();
          navigate(fr.href);
        });
        li.appendChild(a);
        ul.appendChild(li);
      }
      card.appendChild(ul);
    }

    const box = document.createElement('div');
    box.className = 'notice-actions';
    const labels = {
      original: ['打开原网页', 'external'],
      retry: ['重试', 'refresh'],
      home: ['返回首页', 'back'],
      force: ['仍然查看', 'expand'],
      reader: ['用阅读模式查看', 'book'],
      restructure: ['换成重组模式', 'layers'],
      bookmarklet: ['了解书签版', 'bookmark'],
    };
    actions.forEach((act, i) => {
      if (act === 'original' && !original) return;
      const [label, ic2] = labels[act];
      const el = document.createElement(act === 'original' || act === 'bookmarklet' ? 'a' : 'button');
      el.className = i === 0 ? 'primary-btn' : 'ghost-wide';
      el.innerHTML = icon(ic2) + '<span></span>';
      el.querySelector('span').textContent = label;
      if (act === 'original') {
        el.href = original;
        el.target = '_blank';
        el.rel = 'noopener noreferrer';
      } else if (act === 'bookmarklet') {
        el.href = 'bookmarklet.html';
      } else {
        el.type = 'button';
        el.addEventListener('click', () => {
          if (act === 'retry') {
            probeCache = null;
            cache.delete(stripHash(S.url));
            load(S.url, true);
          } else if (act === 'home') {
            history.pushState(null, '', location.pathname);
            showHome();
          } else if (act === 'force') {
            S.entry.forceView = true;
            rerender();
          } else if (act === 'reader') setMode('reader');
          else if (act === 'restructure') {
            S.mode = 'reader';
            setMode('restructure');
          }
        });
      }
      box.appendChild(el);
    });
    card.appendChild(box);
    if (original) {
      const det = document.createElement('div');
      det.className = 'notice-detail';
      det.textContent = original;
      card.appendChild(det);
    }
    notice.appendChild(card);
    notice.hidden = false;
  }

  function hideNotice() {
    notice.hidden = true;
    notice.innerHTML = '';
  }

  function showBanner(html, actions) {
    banner.innerHTML = icon('alert') + '<div class="banner-text"></div><div class="banner-actions"></div>';
    banner.querySelector('.banner-text').innerHTML = html;
    const box = banner.querySelector('.banner-actions');
    for (const a of actions) {
      const el = document.createElement(a.href ? 'a' : 'button');
      el.className = 'text-btn';
      el.textContent = a.label;
      if (a.href) {
        el.href = a.href;
        el.target = '_blank';
        el.rel = 'noopener noreferrer';
      } else {
        el.type = 'button';
        el.addEventListener('click', () => {
          hideBanner();
          a.run();
        });
      }
      box.appendChild(el);
    }
    const x = document.createElement('button');
    x.className = 'icon-btn sm';
    x.type = 'button';
    x.setAttribute('aria-label', '关闭提示');
    x.innerHTML = icon('x');
    x.addEventListener('click', hideBanner);
    box.appendChild(x);
    banner.hidden = false;
  }

  function hideBanner() {
    banner.hidden = true;
  }

  // ===================== 启动 =====================

  applyAppTheme();
  initHome();
  initViewer();
  window.addEventListener('popstate', route);
  route();

  if ('serviceWorker' in navigator && (location.protocol === 'https:' || isLocal)) {
    window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
  }
})();
