/* desktop-layer.js —— 桌面模式下的「鼠标穿透 / 可交互」切换
   ==================================================================
   问题：桌面模式的窗口是铺满整个工作区的透明窗。如果它一直吃鼠标事件，
        桌面图标、壁纸右键全都被挡住；如果一直不吃，卡片又点不动。

   做法（Windows 上最常见的一套）：
     · 主进程默认 win.setIgnoreMouseEvents(true, { forward: true })
       —— 窗口不吃事件，但鼠标移动仍然转发进来；
     · 这里收 mousemove，用 elementFromPoint 看指针落在哪：
       落在卡片 / 顶栏 / 弹窗 / 引导块上 → 恢复可交互（卡片能点、能滚轮切堆叠）
       落在空白处 → 立刻恢复穿透（桌面图标照常点）
     · 编辑模式或弹窗打开时一律可交互，省得拖一半突然穿透。

   只在 Electron 桌面模式下生效，浏览器扩展里这段直接 return。
   ================================================================== */
(function () {
  "use strict";

  const root = document.documentElement;
  if (!window.DESK || !window.DESK.mouse) return;
  if (root.getAttribute("data-nt-mode") !== "desktop") return;

  /* 壁纸层模式（SetParent 到 WorkerW）本来就收不到鼠标事件，
     强行切可交互没意义，这里不接管。 */
  if (window.DESK.info) {
    window.DESK.info().then(function (info) {
      if (info && info.layer === "wallpaper") window.__NT_NO_MOUSE_LAYER = true;
    }).catch(function () { /* 拿不到就当置底层处理 */ });
  }

  const HOT = ".card, .topbar, .modal-mask, .empty-guide, .banner, .toast, .modal";
  let ignoring = true;
  let last = 0;
  let lastHitAt = 0;      // 最后一次「指针确实在卡片/顶栏上」的时刻
  let hitStreakStart = 0;
  const stats = { moves: 0, hits: 0, lastEl: "", lastXY: "", forcedBack: 0 };

  function setIgnore(next) {
    if (next === ignoring) return;
    ignoring = next;
    try { window.DESK.mouse(next); } catch (e) { /* 主进程不在也不该影响页面 */ }
  }

  /* ---- 顶栏：只在指针贴到屏幕顶边时滑下来 ----
     这样它既不会压住第一排卡片，也不需要为了它把整张网格往下挪
     （挪过一次，编辑态和实际位置对不上，撤了）。 */
  const topbarEl = document.getElementById("topbar");
  function barShown() {
    return document.documentElement.getAttribute("data-nt-bar") === "1";
  }
  function syncBar(y) {
    const on = barShown();
    // 已经亮着的时候给一段滞回区，不然光标往下一挪它又收回去，按钮就点不到了
    const reach = on ? (topbarEl ? topbarEl.offsetHeight + 14 : 70) : 6;
    const show = y <= reach;
    if (show !== on) document.documentElement.setAttribute("data-nt-bar", show ? "1" : "0");
  }

  function overInteractive(x, y) {
    const el = document.elementFromPoint(x, y);
    if (!el) return false;
    return !!el.closest(HOT);
  }

  window.addEventListener("mousemove", function (e) {
    if (window.__NT_NO_MOUSE_LAYER) return;
    stats.moves++;
    // 编辑中 / 有弹窗：全程可交互，避免拖拽到一半丢事件
    if (document.body.classList.contains("editing")) { setIgnore(false); syncBar(e.clientY); return; }
    const mask = document.getElementById("modalMask");
    if (mask && !mask.hidden) { setIgnore(false); return; }
    const now = Date.now();
    if (now - last < 16) return;          // 60fps 上限，别把 IPC 打爆
    last = now;
    applyPoint(e.clientX, e.clientY);
  }, true);

  /* 窗口穿透时页面收不到 mousemove（实测），所以真正的判定走主进程推过来的光标坐标 */
  function applyPoint(x, y) {
    const on = overInteractive(x, y);
    stats.hits += on ? 1 : 0;
    if (on) lastHitAt = Date.now();
    else hitStreakStart = 0;
    stats.lastXY = Math.round(x) + "," + Math.round(y);
    const el = document.elementFromPoint(x, y);
    stats.lastEl = el ? (el.className && el.className.toString ? el.className.toString().slice(0, 40) : el.tagName) : "(null)";
    setIgnore(!on);
  }

  if (window.DESK.onCursor) {
    window.DESK.onCursor(function (p) {
      if (window.__NT_NO_MOUSE_LAYER || !p) return;
      /* 光标跑到窗口外面去了（主进程会推 x/y = -1）：立刻恢复穿透，
         别让窗口保持上一次的「可交互」状态把桌面吃掉。 */
      if (p.x < 0 || p.y < 0) { setIgnore(true); return; }
      stats.moves++;
      if (document.body.classList.contains("editing")) { setIgnore(false); syncBar(p.y); return; }
      const mask = document.getElementById("modalMask");
      if (mask && !mask.hidden) { setIgnore(false); return; }
      applyPoint(p.x, p.y);
    });
  }

  // 鼠标离开页面（比如移到别的窗口）时恢复穿透，别让窗口一直占着事件
  window.addEventListener("mouseout", function (e) {
    if (window.__NT_NO_MOUSE_LAYER) return;
    if (!e.relatedTarget && !document.querySelector(".modal-mask:not([hidden])")) setIgnore(true);
  }, true);

  // 滚轮：卡片上要能切堆叠，所以指针在卡片上时必须是可交互的；
  // 这里再兜一层，防止 mousemove 被节流漏掉导致滚轮滚了页面。
  window.addEventListener("wheel", function (e) {
    if (window.__NT_NO_MOUSE_LAYER) return;
    if (e.target && e.target.closest && e.target.closest(".card")) setIgnore(false);
  }, { capture: true, passive: true });

  // 进编辑模式立刻可交互（托盘 / 热键切进来时鼠标可能一动没动）；
  // 退出编辑顺手把顶栏收回去，下次进来重新从"藏起来"开始
  const obs = new MutationObserver(function () {
    if (document.body.classList.contains("editing")) setIgnore(false);
    else if (barShown()) document.documentElement.setAttribute("data-nt-bar", "0");
  });
  obs.observe(document.body, { attributes: true, attributeFilter: ["class"] });

  /* 看门狗：窗口只要是「可交互」状态，就必须在 800ms 内有过真实的命中。
     否则一律恢复穿透。这样任何一次漏推光标 / 计时器停摆 / 页面被卡住，
     最多 0.8 秒后窗口就自己让开了 —— 「屏幕上有块地方点不到」不会留到下一次。 */
  setInterval(function () {
    if (window.__NT_NO_MOUSE_LAYER) return;
    if (ignoring) return;
    if (document.body.classList.contains("editing")) return;
    const mask = document.getElementById("modalMask");
    if (mask && !mask.hidden) return;
    if (Date.now() - lastHitAt > 800) {
      stats.forcedBack++;
      setIgnore(true);
    }
  }, 400);

  window.__NT_DESKTOP_LAYER = { setIgnore: setIgnore, isIgnoring: () => ignoring, stats: stats };
})();
