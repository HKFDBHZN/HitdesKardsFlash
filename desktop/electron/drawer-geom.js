"use strict";
/* 收纳模式的纯计算部分：不 require("electron")，node 直接能跑（探针用得到）。
   面板位置、页面表、翻页、文件名校验这些逻辑都在这里，好测。 */

function clamp(v, a, b) {
  const n = Number(v);
  if (!isFinite(n)) return a;
  return Math.max(a, Math.min(b, n));
}

/* 面板贴在屏幕下沿、水平居中。
   display.bounds 是 DIP 坐标（Electron 的 screen 模块口径），键盘/鼠标同口径。 */
function panelBounds(db, cfg) {
  const c = cfg || {};
  const wRatio = clamp(c.widthRatio == null ? 0.9 : c.widthRatio, 0.3, 1);
  const maxW = clamp(c.maxWidth == null ? 1680 : c.maxWidth, 360, 12000);
  const hRatio = clamp(c.heightRatio == null ? 0.62 : c.heightRatio, 0.2, 1);
  const width = Math.max(320, Math.min(Math.round(db.width * wRatio), maxW, db.width));
  const height = Math.max(180, Math.round(db.height * hRatio));
  return {
    x: db.x + Math.round((db.width - width) / 2),
    y: db.y + db.height - height,
    width: width,
    height: height
  };
}

/* 页面表：
   · 每块屏一页（`hideScreens` 里的序号跳过）——卡片来自 config.cards 里 display 匹配的那些
   · 再加用户自建的「收纳页」——常态不在桌面模式加载，只有这里能看见
   `folder` 是收纳根目录下的子目录名，避免中文/特殊字符出问题。 */
function pageList(displays, cfg) {
  const c = cfg || {};
  const hide = Array.isArray(c.hideScreens) ? c.hideScreens.map(Number) : [];
  const out = [];
  (displays || []).forEach(function (d, i) {
    if (hide.indexOf(i) >= 0) return;
    out.push({
      id: "screen-" + i,
      kind: "screen",
      display: i,
      name: "屏幕 " + (i + 1) + (i === 0 ? "（主屏）" : ""),
      folder: "screen-" + (i + 1),
      width: d && d.bounds ? d.bounds.width : 0,
      height: d && d.bounds ? d.bounds.height : 0
    });
  });
  (Array.isArray(c.pages) ? c.pages : []).forEach(function (p, i) {
    if (!p || !p.id) return;
    out.push({
      id: String(p.id),
      kind: "virtual",
      vpage: String(p.id),
      name: p.name || ("收纳页 " + (i + 1)),
      folder: p.folder || String(p.id)
    });
  });
  return out;
}

function pageById(pages, id) {
  const list = pages || [];
  for (let i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
  return list[0] || null;
}

/* dir = +1 下一页 / -1 上一页；到两头就绕回去（滚轮一直滚总能回到第一页） */
function stepPage(pages, id, dir) {
  const list = pages || [];
  if (!list.length) return null;
  let at = -1;
  for (let i = 0; i < list.length; i++) if (list[i].id === id) { at = i; break; }
  if (at < 0) return list[0];
  const n = list.length;
  return list[((at + (dir >= 0 ? 1 : -1)) % n + n) % n];
}

/* 重名就加 (2)(3)…；文件夹和文件都按「主名 + 扩展名」拆开加序号 */
function uniqueName(dir, name, isDir, exists) {
  const has = typeof exists === "function" ? exists : function () { return false; };
  const p = require("node:path");
  const ext = isDir ? "" : p.extname(name);
  const stem = ext ? name.slice(0, name.length - ext.length) : name;
  let candidate = name;
  let i = 2;
  while (has(p.join(dir, candidate))) {
    candidate = stem + " (" + i + ")" + ext;
    i++;
    if (i > 999) break;
  }
  return candidate;
}

/* 文件名合法性 + 去掉 Windows 上非法的字符 */
function safeName(name) {
  const s = String(name == null ? "" : name).replace(/[\\/:*?"<>|\u0000-\u001f]/g, "").trim();
  if (!s) return "";
  if (/^\.+$/.test(s)) return "";
  return s.slice(0, 120);
}

/* 卡片该出现在哪一页：屏幕页看 card.display，虚拟页看 card.vpage */
function cardsForPage(pages, cards, pageId) {
  const page = pageById(pages, pageId);
  if (!page) return [];
  return (cards || []).filter(function (c) {
    if (!c) return false;
    if (page.kind === "screen") return (c.display || 0) === page.display;
    return String(c.vpage || "") === String(page.vpage);
  });
}

module.exports = { panelBounds, pageList, pageById, stepPage, uniqueName, safeName, cardsForPage, clamp };
