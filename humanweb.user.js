// ==UserScript==
// @name         HumanWeb
// @namespace    https://zyb1313.github.io/HumanWeb/
// @version      1.0.0
// @description  在网页右下角放一个小小的 H 按钮，点一下就用 HumanWeb 整理当前网页：修复溢出、导航收进菜单、生成目录。
// @author       HumanWeb
// @match        *://*/*
// @grant        none
// @run-at       document-idle
// @noframes
// @homepageURL  https://zyb1313.github.io/HumanWeb/
// @downloadURL  https://zyb1313.github.io/HumanWeb/humanweb.user.js
// @updateURL    https://zyb1313.github.io/HumanWeb/humanweb.user.js
// ==/UserScript==

(function () {
  'use strict';
  if (window.top !== window.self || document.getElementById('hw-launcher')) return;

  var BOOT = ['https://zyb1313.github.io/HumanWeb/h.js', 'https://cdn.jsdelivr.net/gh/ZYB1313/HumanWeb@main/h.js'];

  var btn = document.createElement('button');
  btn.id = 'hw-launcher';
  btn.type = 'button';
  btn.setAttribute('aria-label', '用 HumanWeb 整理这个网页');
  btn.innerHTML =
    '<svg viewBox="0 0 32 32" width="26" height="26" aria-hidden="true"><path d="M10 9v14M22 9v14M10 16h12" stroke="#fff" stroke-width="3.2" stroke-linecap="round" fill="none"/><circle cx="16" cy="16" r="2.4" fill="#8fe3da"/></svg>';
  btn.style.cssText =
    'all:initial;position:fixed;z-index:2147483646;right:12px;bottom:calc(84px + env(safe-area-inset-bottom));' +
    'width:42px;height:42px;border-radius:14px;background:#0d7377;display:flex;align-items:center;justify-content:center;' +
    'box-shadow:0 4px 14px rgba(0,0,0,.28);cursor:pointer;opacity:.45;transition:opacity .2s,transform .15s;-webkit-tap-highlight-color:transparent';

  // 网页有横向溢出，或者根本没有为手机屏幕做适配时，按钮变得醒目
  function refresh() {
    var vp = document.querySelector('meta[name="viewport"]');
    var mobileReady = vp && /width\s*=\s*device-width/i.test(vp.content || '');
    var over = document.documentElement.scrollWidth - document.documentElement.clientWidth > 8;
    btn.style.opacity = over || !mobileReady ? '1' : '.45';
  }

  function run() {
    btn.remove();
    if (window.__humanweb) {
      window.__humanweb.toggle();
      return;
    }
    var i = 0;
    (function next() {
      var s = document.createElement('script');
      s.src = BOOT[i] + '?v=' + Date.now();
      s.onerror = function () {
        if (++i < BOOT.length) next();
        else alert('HumanWeb 加载失败：可能是网络问题，或者这个网页禁止加载外部脚本。');
      };
      (document.head || document.documentElement).appendChild(s);
    })();
  }

  btn.addEventListener('click', run);
  (document.body || document.documentElement).appendChild(btn);
  refresh();
  setTimeout(refresh, 2000);
  window.addEventListener('resize', refresh);
})();
