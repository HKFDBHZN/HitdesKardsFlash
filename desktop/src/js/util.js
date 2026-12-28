/* util.js —— 通用工具：DOM、格式化、颜色、Toast */
(function () {
  "use strict";
  const U = {};

  /* ---------- DOM ---------- */
  U.el = function (tag, attrs, children) {
    const node = document.createElement(tag);
    if (attrs) {
      for (const k in attrs) {
        const v = attrs[k];
        if (v === null || v === undefined || v === false) continue;
        if (k === "class") node.className = v;
        else if (k === "text") node.textContent = v;
        else if (k === "html") node.innerHTML = v;
        else if (k === "style" && typeof v === "object") Object.assign(node.style, v);
        else if (k.startsWith("on") && typeof v === "function") node.addEventListener(k.slice(2), v);
        else if (k === "dataset" && typeof v === "object") Object.assign(node.dataset, v);
        else node.setAttribute(k, v === true ? "" : String(v));
      }
    }
    if (children != null) {
      (Array.isArray(children) ? children : [children]).forEach(function (c) {
        if (c === null || c === undefined || c === false) return;
        node.appendChild(typeof c === "string" || typeof c === "number"
          ? document.createTextNode(String(c)) : c);
      });
    }
    return node;
  };
  U.$ = function (sel, root) { return (root || document).querySelector(sel); };
  U.$$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };
  U.clear = function (node) { while (node && node.firstChild) node.removeChild(node.firstChild); return node; };
  /* 把 HTML 字符串解析成 DocumentFragment（SVG 也能正确解析成 SVG 节点）。
     卡片用它一次性搭好静态骨架，再用绑定填数据。 */
  U.frag = function (html) {
    const t = document.createElement("template");
    t.innerHTML = String(html).trim();
    return t.content;
  };
  /* 在片段/子树里取节点 */
  U.q = function (root, sel) { return root.querySelector(sel); };

  /* ---------- 数值格式化 ---------- */
  U.pct = function (v, d) {
    if (v === null || v === undefined || isNaN(v)) return "--";
    return Number(v).toFixed(d === undefined ? 1 : d) + "%";
  };
  U.num = function (v, d) {
    if (v === null || v === undefined || isNaN(v)) return "--";
    return Number(v).toFixed(d === undefined ? 0 : d);
  };
  U.mb = function (mb) {
    if (mb === null || mb === undefined || isNaN(mb)) return "--";
    if (mb >= 1024) return (mb / 1024).toFixed(2) + " GB";
    return Math.round(mb) + " MB";
  };
  U.gb = function (gb) {
    if (gb === null || gb === undefined || isNaN(gb)) return "--";
    return (gb >= 100 ? gb.toFixed(0) : gb.toFixed(1)) + " GB";
  };
  U.dur = function (sec) {
    sec = Math.max(0, Math.floor(sec || 0));
    const d = Math.floor(sec / 86400);
    const h = Math.floor((sec % 86400) / 3600);
    const m = Math.floor((sec % 3600) / 60);
    if (d > 0) return d + " 天 " + h + " 小时";
    if (h > 0) return h + " 小时 " + m + " 分";
    if (m > 0) return m + " 分 " + (sec % 60) + " 秒";
    return sec + " 秒";
  };
  U.durShort = function (ms) {
    const s = Math.floor((ms || 0) / 1000);
    const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
    if (d > 0) return d + "d" + h + "h";
    if (h > 0) return h + "h" + m + "m";
    return m + "m";
  };
  U.hhmm = function (ts) {
    const d = new Date(ts * 1000);
    return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
  };
  U.hhmmss = function (ts) {
    const d = new Date(ts * 1000);
    return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0") + ":" + String(d.getSeconds()).padStart(2, "0");
  };
  U.mmdd = function (ts) {
    const d = new Date(ts * 1000);
    return (d.getMonth() + 1) + "/" + d.getDate();
  };
  U.ago = function (ts) {
    if (!ts) return "--";
    const s = Math.max(0, Math.floor(Date.now() / 1000 - ts));
    if (s < 60) return s + " 秒前";
    if (s < 3600) return Math.floor(s / 60) + " 分钟前";
    if (s < 86400) return Math.floor(s / 3600) + " 小时前";
    return Math.floor(s / 86400) + " 天前";
  };

  /* ---------- 颜色 ---------- */
  U.loadColor = function (p) {
    // 0 -> 绿, 60 -> 黄, 85 -> 红
    if (p == null) return "#66748f";
    if (p < 55) return "#3ddc97";
    if (p < 75) return "#8fd94f";
    if (p < 88) return "#ffb45c";
    return "#ff6b81";
  };
  U.hashColor = function (str, sat, light) {
    let h = 0;
    for (let i = 0; i < String(str).length; i++) h = (h * 31 + String(str).charCodeAt(i)) >>> 0;
    const hue = h % 360;
    return "hsl(" + hue + ", " + (sat || 52) + "%, " + (light || 46) + "%)";
  };

  /* ---------- 链接占位符 ---------- */
  /* {origin} -> 数据桥完整源（如 http://10.0.0.5:8600）
     {host}   -> 数据桥主机名/IP（如 10.0.0.5）
     第二个参数是数据源（server / pc）：卡片各有各的源，占位符要跟着卡片走；
     不传就按「主源」算，保持老调用可用。 */
  U.expandUrl = function (url, sourceKey) {
    if (!url) return "";
    const base = ((window.BRIDGE && BRIDGE.originFor && BRIDGE.originFor(sourceKey)) || "").replace(/\/+$/, "");
    let host = "";
    try { host = new URL(base).hostname; } catch (e) { host = ""; }
    return String(url)
      .replace(/{origin}/g, base)
      .replace(/{host}/g, host);
  };

  /* ---------- 安全取值 ---------- */
  /* U.pick(data, "mcsm.instances[0].name") —— 任一层缺失都返回 undefined，不抛错 */
  U.pick = function (obj, path) {
    if (obj == null || path == null || path === "") return obj;
    if (typeof path !== "string") return undefined;
    const parts = path.replace(/\[(\d+)\]/g, ".$1").split(".").filter(Boolean);
    let cur = obj;
    for (let i = 0; i < parts.length; i++) {
      if (cur == null) return undefined;
      cur = cur[parts[i]];
    }
    return cur;
  };

  /* ---------- 文本 ---------- */
  U.hostOf = function (url) {
    try { return new URL(url).hostname; } catch (e) { return String(url || ""); }
  };
  U.initials = function (str) {
    const s = String(str || "?").trim();
    if (!s) return "?";
    const m = s.match(/[\u4e00-\u9fa5]/);
    if (m) return s.slice(0, 2);
    const parts = s.replace(/^https?:\/\//, "").replace(/^www\./, "").split(/[.\-_/]/).filter(Boolean);
    if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
    return s.slice(0, 2).toUpperCase();
  };
  U.escapeHtml = function (s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  };

  /* ---------- Toast ---------- */
  U.toast = function (msg, kind) {
    const wrap = document.getElementById("toastWrap");
    if (!wrap) return;
    const t = U.el("div", { class: "toast" + (kind === "bad" ? " bad" : ""), text: msg });
    wrap.appendChild(t);
    setTimeout(function () {
      t.style.transition = "opacity .3s, transform .3s";
      t.style.opacity = "0";
      t.style.transform = "translateY(6px)";
      setTimeout(function () { t.remove(); }, 320);
    }, 2600);
  };

  U.debounce = function (fn, wait) {
    let timer = null;
    return function () {
      const args = arguments, self = this;
      clearTimeout(timer);
      timer = setTimeout(function () { fn.apply(self, args); }, wait || 120);
    };
  };

  window.U = U;
})();
