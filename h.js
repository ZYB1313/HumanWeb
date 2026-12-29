/*!
 * HumanWeb 启动文件：用户脚本的 H 按钮通过它在当前网页上启动书签版。
 *
 * 作用：立刻显示"正在加载"，从 GitHub 加载书签版；10 秒没反应或失败就改从 jsDelivr 加载。
 */
(function () {
  var w = window;
  var d = document;
  if (w.__humanweb) {
    w.__humanweb.toggle();
    return;
  }
  if (d.getElementById('hw-boot')) return;

  var A = 'https://zyb1313.github.io/HumanWeb/';
  var B = 'https://cdn.jsdelivr.net/gh/ZYB1313/HumanWeb@main/';
  var n = 0;

  var b = d.createElement('div');
  b.id = 'hw-boot';
  b.textContent = 'HumanWeb 正在加载…';
  b.style.cssText =
    'position:fixed;z-index:2147483647;left:0;right:0;bottom:24px;margin:auto;width:max-content;max-width:90vw;' +
    'background:#0d7377;color:#fff;font:15px/1.4 sans-serif;padding:10px 18px;border-radius:12px;box-shadow:0 6px 24px rgba(0,0,0,.3)';
  (d.body || d.documentElement).appendChild(b);

  function load(base) {
    var s = d.createElement('script');
    s.src = base + 'js/inpage.js?v=' + Date.now();
    s.onerror = fail;
    (d.head || d.documentElement).appendChild(s);
  }

  function fail() {
    if (w.__humanweb) return;
    if (++n < 2) {
      b.textContent = '换一条线路加载…';
      load(B);
      return;
    }
    b.remove();
    if (confirm('HumanWeb 加载失败：可能是网络问题，或者这个网页禁止加载外部脚本。要改用网页版打开吗？')) {
      location.href = A + '?url=' + encodeURIComponent(location.href);
    }
  }

  load(A);
  setTimeout(function () {
    if (!w.__humanweb && n < 1) {
      n = 1;
      b.textContent = '网络较慢，换一条线路加载…';
      load(B);
    }
  }, 10000);
  setTimeout(function () {
    var e = d.getElementById('hw-boot');
    if (w.__humanweb) {
      if (e) e.remove();
      return;
    }
    if (e) {
      n = 1;
      fail();
    }
  }, 30000);
})();
