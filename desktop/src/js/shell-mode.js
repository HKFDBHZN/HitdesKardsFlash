/* shell-mode.js —— 判断自己跑在哪种壳里，给 <html> 打标记
   ==================================================================
   Electron 外壳用 ?mode=desktop&topbar=0 把模式传进来；浏览器扩展没有这个查询串，
   什么都不做，页面就还是原来那张新标签页。

   为什么单独一个文件、而且必须在 <head> 里、body 之前加载：
   CSS 靠 html[data-nt-mode] 决定「画整页背景」还是「透明只留卡片」，
   晚一步就会先闪一下整页背景。MV3 扩展页的 CSP 禁止内联脚本，
   所以这段逻辑不能写在 newtab.html 里，必须是外部文件。
   ================================================================== */
(function () {
  "use strict";
  try {
    var q = new URLSearchParams(location.search);
    var m = q.get("mode");
    if (m) document.documentElement.setAttribute("data-nt-mode", m);
    var t = q.get("topbar");
    if (t !== null && t !== "") document.documentElement.setAttribute("data-nt-topbar", t);

    /* 多屏：桌面模式一块屏一个窗口，每个窗口用 ?display=N 认领自己的卡片。
       没有这个参数（浏览器扩展 / 窗口模式）就是 0 = 主屏。 */
    var d = parseInt(q.get("display"), 10);
    if (!isFinite(d) || d < 0) d = 0;
    window.NT_DISPLAY = d;
    var n = parseInt(q.get("displays"), 10);
    window.NT_DISPLAY_COUNT = (isFinite(n) && n > 0) ? n : 1;
  } catch (e) {
    /* 老内核没有 URLSearchParams：按窗口模式兜底 */
    window.NT_DISPLAY = 0;
    window.NT_DISPLAY_COUNT = 1;
  }
})();
