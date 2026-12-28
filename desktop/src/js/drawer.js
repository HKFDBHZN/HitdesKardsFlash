/* ==========================================================================
   收纳模式（drawer）页面逻辑
   ---------------------------------------------------------------
   · 一页 = 一块屏（可隐藏）或一个自建「收纳页」（只在收纳模式出现）
   · 每页两部分：真实的文件 / 快捷方式（落在磁盘上）+ 图表卡片（复用桌面的
     CARDS 渲染，卡片设置仍然只在桌面模式里改，避免这里点错删东西）
   · 键盘 ↑↓ / W S、滚轮换页；Esc 或 Alt+X 收回（Alt+X 由主进程全局快捷键管）
   · 透明度 / 背景色 / 模糊 / 圆角 都由设置面板实时改，存 data\drawer.json
   ========================================================================== */
(function () {
  "use strict";

  var D = window.DRAWER || null;

  var cfg = {};
  var pages = [];
  var active = "";
  var items = [];
  var cards = [];
  var mounted = new Map();
  var bridgeRunning = false;
  var booted = false;
  var wheelLock = 0;
  var ctxFor = null;      // 右键菜单当前作用的对象

  function $(id) { return document.getElementById(id); }

  function toast(msg, kind) {
    var t = $("toast");
    t.textContent = String(msg || "");
    t.className = "dw-toast" + (kind === "bad" ? " bad" : "");
    t.hidden = false;
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { t.hidden = true; }, 2200);
  }

  /* Electron 不支持 window.prompt（点了会抛错、等于什么都没发生），自己搓一个输入框。
     返回 Promise：确定 → 去掉首尾空格的字符串（可能是 ""）；取消/Esc/点遮罩 → null。 */
  function askText(title, value, hint) {
    return new Promise(function (resolve) {
      var wrap = U.el("div", { class: "dw-ask" });
      var box = U.el("div", { class: "dw-ask-box" });
      box.appendChild(U.el("div", { class: "dw-ask-title", text: title || "" }));
      var input = U.el("input", { class: "dw-input", type: "text" });
      input.value = value == null ? "" : String(value);
      box.appendChild(input);
      if (hint) box.appendChild(U.el("div", { class: "dw-ask-hint", text: hint }));
      var foot = U.el("div", { class: "dw-ask-foot" });
      var cancel = U.el("button", { class: "dw-btn", text: "取消" });
      var ok = U.el("button", { class: "dw-btn primary", text: "确定" });
      foot.appendChild(cancel);
      foot.appendChild(ok);
      box.appendChild(foot);
      wrap.appendChild(box);
      (document.body || document.documentElement).appendChild(wrap);

      var finished = false;
      function done(v) {
        if (finished) return;
        finished = true;
        document.removeEventListener("keydown", onKey, true);
        wrap.remove();
        resolve(v);
      }
      function onKey(e) {
        if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); done(null); return; }
        if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); done(String(input.value || "").trim()); }
      }
      document.addEventListener("keydown", onKey, true);
      ok.addEventListener("click", function () { done(String(input.value || "").trim()); });
      cancel.addEventListener("click", function () { done(null); });
      wrap.addEventListener("mousedown", function (e) { if (e.target === wrap) done(null); });
      setTimeout(function () { try { input.focus(); input.select(); } catch (e) { /* 忽略 */ } }, 0);
    });
  }

  /* ---------------- 外观 ---------------- */

  function applyVisual() {
    var root = document.documentElement.style;
    root.setProperty("--dw-radius", (cfg.radius == null ? 24 : cfg.radius) + "px");
    root.setProperty("--dw-bg", cfg.bgColor || "#0b1220");
    root.setProperty("--dw-opacity", String(cfg.opacity == null ? 0.86 : cfg.opacity));
    root.setProperty("--dw-blur", (cfg.blur || 0) + "px");
    var tip = $("hotkeyTip");
    if (tip) tip.textContent = cfg.hotkey || "Alt+X";
  }

  function applyBackdrop(url, panel, display) {
    var bg = $("bg");
    if (!url) {
      document.body.classList.remove("dw-has-bg");
      bg.style.backgroundImage = "";
      return;
    }
    var dw = (display && display.bounds ? display.bounds.width : 0);
    var dh = (display && display.bounds ? display.bounds.height : 0);
    bg.style.backgroundImage = 'url("' + url + '")';
    bg.style.backgroundSize = dw + "px " + dh + "px";
    bg.style.backgroundPosition = (-(panel ? panel.x : 0)) + "px " + (-(panel ? panel.y : 0)) + "px";
    document.body.classList.add("dw-has-bg");
  }

  /* ---------------- 卡片 ---------------- */

  function dataOf(card) {
    try {
      if (BRIDGE && BRIDGE.dataOf) return BRIDGE.dataOf(card.source);
    } catch (e) { /* 忽略 */ }
    return BRIDGE ? BRIDGE.data : null;
  }

  function statusOf(card) {
    try {
      if (BRIDGE && BRIDGE.statusOf) return BRIDGE.statusOf(card.source);
    } catch (e) { /* 忽略 */ }
    return BRIDGE ? BRIDGE.status : null;
  }

  function makeCardEl(card) {
    var def = CARDS.get(card.type);
    if (!def) return null;
    var size = card.size || def.size || [4, 3];
    var wrap = U.el("div", { class: "card", dataset: { cardId: card.id, cardType: card.type } });
    wrap.style.setProperty("--gx", "auto");
    wrap.style.setProperty("--gy", "auto");
    wrap.style.setProperty("--gw", String(Math.max(1, Math.min(12, Math.round(size[0] || 4)))));
    wrap.style.setProperty("--gh", String(Math.max(1, Math.min(10, Math.round(size[1] || 3)))));
    var title = U.el("div", { class: "card-title", text: def.name });
    var badge = U.el("div", { class: "card-badge" });
    var head = U.el("div", { class: "card-head" }, [title, badge]);
    var body = U.el("div", { class: "card-body" });
    wrap.appendChild(head);
    wrap.appendChild(body);
    return { wrap: wrap, title: title, badge: badge, body: body, def: def };
  }

  function mountCard(card) {
    var parts = makeCardEl(card);
    if (!parts) return null;
    var binder = new Binder("dw:" + card.type + ":" + card.id);
    var ctx = {
      card: card,
      el: parts.wrap,
      body: parts.body,
      titleEl: parts.title,
      badgeEl: parts.badge,
      bind: binder,
      data: dataOf(card),
      cfg: CFG.data,
      errorText: (statusOf(card) || {}).error || "",
      setTitle: function (t) {
        var s = t == null ? "" : String(t);
        if (parts.title.textContent !== s) parts.title.textContent = s;
      },
      setBadge: function (t) {
        var s = t == null ? "" : String(t);
        if (parts.badge.textContent !== s) parts.badge.textContent = s;
      },
      /* 抽屉里不给改卡片配置：卡片设置只在桌面模式里改，避免在这儿误删 */
      openCardConfig: function () { toast("卡片内容请到桌面模式下用齿轮改"); },
      onDestroy: function (fn) { binder.onDestroy(fn); },
      flush: function () { binder.flush(ctx.data, ctx.data, ctx); }
    };
    try {
      if (parts.def.mount) parts.def.mount(ctx);
      else if (parts.def.render) parts.def.render(ctx);
      if (parts.def.update) parts.def.update(ctx);
      binder.flush(ctx.data, ctx.data, ctx);
    } catch (e) {
      console.error("[drawer card " + card.type + "]", e);
      U.clear(parts.body).appendChild(U.el("div", { class: "card-err", text: "渲染失败：" + e.message }));
    }
    mounted.set(card.id, { binder: binder, ctx: ctx, def: parts.def, el: parts.wrap });
    return parts.wrap;
  }

  function destroyMounted() {
    mounted.forEach(function (m) {
      try { m.binder.destroy(); } catch (e) { /* 忽略 */ }
    });
    mounted.clear();
  }

  function updateCards() {
    mounted.forEach(function (m, id) {
      var card = null;
      for (var i = 0; i < cards.length; i++) if (cards[i].id === id) { card = cards[i]; break; }
      if (!card) return;
      m.ctx.data = dataOf(card);
      m.ctx.errorText = (statusOf(card) || {}).error || "";
      try {
        if (m.def.update) m.def.update(m.ctx);
        m.binder.flush(m.ctx.data, m.ctx.data, m.ctx);
      } catch (e) { /* 忽略 */ }
    });
  }

  /* ---------------- 渲染 ---------------- */

  function pageOf(id) {
    for (var i = 0; i < pages.length; i++) if (pages[i].id === id) return pages[i];
    return pages[0] || null;
  }

  function renderTabs() {
    var box = $("tabs");
    U.clear(box);
    pages.forEach(function (p, i) {
      var b = U.el("button", {
        class: "dw-tab" + (p.id === active ? " on" : "") + (p.kind === "virtual" ? " virtual" : ""),
        title: p.kind === "virtual" ? "收纳页（只在收纳模式出现）" : "屏幕 " + (p.display + 1) + " 上的卡片",
        text: p.name
      });
      b.addEventListener("click", function () { setPage(p.id); });
      box.appendChild(b);
    });
    var idx = 0;
    pages.forEach(function (p, i) { if (p.id === active) idx = i; });
    $("pageNum").textContent = pages.length ? (idx + 1) + " / " + pages.length : "";
  }

  function renderFiles(payload) {
    var grid = $("filesGrid");
    U.clear(grid);
    items = (payload && payload.items) || [];
    $("filesPath").textContent = (payload && payload.dir) || "";
    $("filesEmpty").hidden = items.length > 0;
    if (!cfg.showFiles) {
      $("filesEmpty").hidden = true;
      $("filesPath").textContent = "";
      return;
    }
    items.forEach(function (it) {
      var tile = U.el("div", { class: "dw-tile", title: it.name + (it.dir ? "（文件夹）" : "") });
      var ico = U.el("div", { class: "dw-tile-ico", text: it.dir ? "📁" : (fileEmoji(it.ext) || "📄") });
      var name = U.el("div", { class: "dw-tile-name", text: it.name });
      tile.appendChild(ico);
      tile.appendChild(name);
      tile.addEventListener("dblclick", function () { openItem(it); });
      tile.addEventListener("contextmenu", function (e) {
        e.preventDefault();
        showCtx(e, it);
      });
      grid.appendChild(tile);
      /* 系统图标异步补上（拿不到就保留 emoji） */
      if (D && D.icon) {
        D.icon(active, it.name).then(function (url) {
          if (!url) return;
          U.clear(ico);
          ico.appendChild(U.el("img", { src: url, alt: "" }));
        }, function () { /* 忽略 */ });
      }
    });
  }

  function fileEmoji(ext) {
    var map = {
      lnk: "🔗", url: "🌐", exe: "⚙️", bat: "🖤", cmd: "🖤",
      txt: "📝", md: "📝", json: "🧾", pdf: "📕", zip: "🗜️", rar: "🗜️", "7z": "🗜️",
      png: "🖼️", jpg: "🖼️", jpeg: "🖼️", gif: "🖼️", webp: "🖼️", ico: "🖼️",
      mp4: "🎬", mkv: "🎬", mp3: "🎵", wav: "🎵", doc: "📄", docx: "📄",
      xls: "📊", xlsx: "📊", ppt: "📽️", pptx: "📽️"
    };
    return map[String(ext || "").toLowerCase()] || "";
  }

  function renderCards() {
    var grid = $("cardsGrid");
    destroyMounted();
    U.clear(grid);
    cards = [];
    var page = pageOf(active);
    if (!page || !cfg.showCards) {
      $("cardsEmpty").hidden = !cfg.showCards;
      $("cardsTitle").textContent = "卡片";
      return;
    }
    var all = (CFG.data && CFG.data.cards) || [];
    cards = all.filter(function (c) {
      if (!c) return false;
      if (page.kind === "screen") return (c.display || 0) === page.display;
      return String(c.vpage || "") === String(page.vpage);
    });
    $("cardsTitle").textContent = "卡片（" + cards.length + "）" + (page.kind === "virtual" ? " · 收纳页" : " · " + page.name);
    if (!cards.length) {
      $("cardsEmpty").hidden = false;
      return;
    }
    $("cardsEmpty").hidden = true;
    cards.forEach(function (c) {
      var node = mountCard(c);
      if (!node) return;
      grid.appendChild(node);
      if (page.kind === "virtual") {
        node.addEventListener("contextmenu", function (e) {
          e.preventDefault();
          showCardCtx(e, c);
        });
      }
    });
  }

  function renderPage(payload) {
    renderTabs();
    renderFiles(payload);
    renderCards();
  }

  /* ---------------- 数据 ---------------- */

  function loadFiles() {
    if (!D) return Promise.resolve({ dir: "", items: [] });
    return D.list(active).then(function (payload) {
      renderFiles(payload);
      return payload;
    }, function () {
      renderFiles({ dir: "", items: [] });
      return { dir: "", items: [] };
    });
  }

  function setPage(id, opts) {
    if (!id || id === active) return;
    var from = active;
    active = id;
    if (D && D.setActive) D.setActive(id);
    var keepCards = !!(opts && opts.keepCards);
    renderTabs();
    if (!keepCards) renderCards();
    loadFiles();
    if (!from) renderPage();
  }

  function stepPage(dir) {
    if (!pages.length) return;
    var at = 0;
    pages.forEach(function (p, i) { if (p.id === active) at = i; });
    var n = pages.length;
    var next = pages[((at + (dir > 0 ? 1 : -1)) % n + n) % n];
    if (next) setPage(next.id);
  }

  /* ---------------- 收纳页加卡片 ---------------- */

  /* 只允许往「收纳页」里加卡片：屏幕页的卡片有网格坐标、要参与桌面布局，
     在抽屉里乱塞会把桌面布局搞乱，所以那种情况引导去桌面模式加。 */
  function openAddCard() {
    var page = pageOf(active);
    if (!page || page.kind !== "virtual") {
      toast("屏幕页的卡片请在桌面模式里添加；收纳页才在这里加");
      return;
    }
    var sheet = $("sheet");
    U.clear(sheet);
    sheet.appendChild(U.el("h3", { text: "给「" + page.name + "」加一张卡片" }));
    var grid = U.el("div", { class: "dw-grid" });
    CARDS.list().forEach(function (def) {
      var tile = U.el("div", { class: "dw-tile", title: def.name });
      tile.appendChild(U.el("div", { class: "dw-tile-ico", text: "▦" }));
      tile.appendChild(U.el("div", { class: "dw-tile-name", text: def.name }));
      tile.addEventListener("click", function () { addCardOfType(def, page); });
      grid.appendChild(tile);
    });
    sheet.appendChild(grid);
    sheet.appendChild(U.el("div", {
      class: "dw-hint",
      text: "这些卡片只属于这个收纳页：桌面模式不会加载它们，删也在收纳页里删（右键卡片）。"
    }));
    var foot = U.el("div", { class: "dw-sheet-foot" });
    var close = U.el("button", { class: "dw-btn", text: "关闭" });
    close.addEventListener("click", function () { $("modal").hidden = true; });
    foot.appendChild(close);
    sheet.appendChild(foot);
    $("modal").hidden = false;
  }

  function addCardOfType(def, page) {
    /* display 写成一个永不存在的屏序号：桌面模式按 display 过滤，所以这些卡片
       「常态不被加载」，只有在收纳模式的这个收纳页里才出现。 */
    var VPAGE_DISPLAY = 999;
    var size = def.defaultSize || [4, 4];
    var c = CFG.addCard({
      type: def.type, x: 0, y: 0, w: size[0], h: size[1], display: VPAGE_DISPLAY,
      config: CFG.clone(def.defaultConfig || {})
    });
    c.vpage = page.id;      // 关键：只在收纳模式的这个页面出现
    CFG.save();
    $("modal").hidden = true;
    renderCards();
    toast("已加「" + def.name + "」到「" + page.name + "」");
  }

  function removeCardFromPage(card) {
    if (!card) return;
    if (!window.confirm("从这一页移除卡片「" + card.type + "」？（卡片配置里的内容会一起删掉）")) return;
    destroyMounted();
    CFG.removeCard(card.id);
    CFG.save();
    renderCards();
    toast("已移除");
  }

  /* ---------------- 右键菜单 ---------------- */

  function hideCtx() {
    var c = $("ctx");
    c.hidden = true;
    U.clear(c);
    ctxFor = null;
  }

  function placeCtx(c, e) {
    c.hidden = false;
    var w = c.offsetWidth;
    var h = c.offsetHeight;
    c.style.left = Math.min(e.clientX, window.innerWidth - w - 8) + "px";
    c.style.top = Math.min(e.clientY, window.innerHeight - h - 8) + "px";
  }

  function showCardCtx(e, card) {
    var c = $("ctx");
    U.clear(c);
    var b = U.el("div", { class: "dw-ctx-item danger", text: "从这一页移除" });
    b.addEventListener("click", function () { hideCtx(); removeCardFromPage(card); });
    c.appendChild(b);
    placeCtx(c, e);
  }

  function showCtx(e, item) {
    var c = $("ctx");
    U.clear(c);
    ctxFor = item;
    var add = function (label, fn, danger) {
      var b = U.el("div", { class: "dw-ctx-item" + (danger ? " danger" : ""), text: label });
      b.addEventListener("click", function () { hideCtx(); fn(); });
      c.appendChild(b);
    };
    add("打开", function () { openItem(item); });
    add("在资源管理器里看", function () { if (D) D.reveal(active, item.name); });
    add("重命名…", function () { renameItem(item); });
    c.appendChild(U.el("div", { class: "dw-ctx-sep" }));
    add("删除（进回收站）", function () { trashItem(item); }, true);
    placeCtx(c, e);
  }

  function openItem(item) {
    if (!D) return;
    D.open(active, item.name).then(function (err) {
      if (err) toast("打不开：" + err, "bad");
    }, function (e) { toast("打不开：" + (e && e.message), "bad"); });
  }

  function renameItem(item) {
    askText("重命名为（含扩展名）：", item.name).then(function (next) {
      if (!next || next === item.name) return;
      D.rename(active, item.name, next).then(function (r) {
        if (!r || !r.ok) return toast("重命名失败：" + ((r && r.error) || ""), "bad");
        loadFiles();
      });
    });
  }

  function trashItem(item) {
    if (!window.confirm("删除「" + item.name + "」？（会进回收站）")) return;
    D.trash(active, item.name).then(function (r) {
      if (!r || !r.ok) return toast("删除失败：" + ((r && r.error) || ""), "bad");
      loadFiles();
    });
  }

  function newFolder() {
    askText("新建文件夹的名字：", "新建文件夹").then(function (name) {
      if (name == null) return;
      D.mkdir(active, name || "新建文件夹").then(function (r) {
        if (!r || !r.ok) return toast("建文件夹失败：" + ((r && r.error) || ""), "bad");
        toast("已建好「" + r.name + "」");
        loadFiles();
      });
    });
  }

  /* ---------------- 拖入收纳 ---------------- */

  function setupDrop() {
    var hint = $("dropHint");
    var dragDepth = 0;
    var isFiles = function (e) {
      var dt = e.dataTransfer;
      if (!dt) return false;
      var types = dt.types || [];
      for (var i = 0; i < types.length; i++) if (types[i] === "Files") return true;
      return false;
    };
    window.addEventListener("dragenter", function (e) {
      if (!isFiles(e)) return;
      e.preventDefault();
      dragDepth++;
      hint.hidden = false;
    });
    window.addEventListener("dragover", function (e) {
      if (!isFiles(e)) return;
      e.preventDefault();
      try { e.dataTransfer.dropEffect = "copy"; } catch (err) { /* 忽略 */ }
    });
    window.addEventListener("dragleave", function (e) {
      if (!isFiles(e)) return;
      dragDepth = Math.max(0, dragDepth - 1);
      if (!dragDepth) hint.hidden = true;
    });
    window.addEventListener("drop", function (e) {
      if (!isFiles(e)) return;
      e.preventDefault();
      dragDepth = 0;
      hint.hidden = true;
      var files = Array.prototype.slice.call((e.dataTransfer && e.dataTransfer.files) || []);
      var paths = [];
      files.forEach(function (f) {
        var p = D && D.pathOf ? D.pathOf(f) : "";
        if (p) paths.push(p);
      });
      if (!paths.length) return toast("没认出拖进来的文件路径", "bad");
      D.addPaths(active, paths).then(function (r) {
        if (r && r.added && r.added.length) toast("已收纳 " + r.added.length + " 项");
        if (r && r.failed && r.failed.length) toast("有 " + r.failed.length + " 项没收进来：" + r.failed[0], "bad");
        loadFiles();
      }, function (err) { toast("收纳失败：" + (err && err.message), "bad"); });
    });
  }

  /* ---------------- 设置面板 ---------------- */

  function row(label, node, right) {
    var r = U.el("div", { class: "dw-row" });
    r.appendChild(U.el("label", { text: label }));
    var box = U.el("div", { class: "dw-inline" }, [node]);
    if (right) box.appendChild(right);
    r.appendChild(box);
    return r;
  }

  function slider(key, min, max, stepv, fmt) {
    var input = U.el("input", { type: "range", min: String(min), max: String(max), step: String(stepv || 1) });
    input.value = String(cfg[key] == null ? min : cfg[key]);
    var val = U.el("span", { class: "dw-val", text: (fmt ? fmt(cfg[key]) : String(cfg[key])) });
    input.addEventListener("input", function () {
      val.textContent = fmt ? fmt(parseFloat(input.value)) : input.value;
    });
    input.addEventListener("change", function () {
      var patch = {};
      patch[key] = parseFloat(input.value);
      D.config(patch).then(function (c) { cfg = c; applyVisual(); });
    });
    return row(labelFor(key), input, val);
  }

  function labelFor(key) {
    var m = {
      widthRatio: "宽度（占屏幕比例）", heightRatio: "高度（占屏幕比例）", maxWidth: "最大宽度（px）",
      radius: "外层圆角（px）", opacity: "背景不透明度", blur: "背景模糊（px）"
    };
    return m[key] || key;
  }

  function openSettings() {
    var sheet = $("sheet");
    U.clear(sheet);
    sheet.appendChild(U.el("h3", { text: "收纳模式设置" }));

    /* 快捷键 */
    var hk = U.el("input", { type: "text" });
    hk.value = cfg.hotkey || "Alt+X";
    hk.addEventListener("change", function () {
      D.config({ hotkey: hk.value.trim() || "Alt+X" }).then(function (c) {
        cfg = c;
        applyVisual();
        toast("快捷键改好了：" + c.hotkey);
      });
    });
    sheet.appendChild(row("唤出快捷键", hk, U.el("span", { class: "dw-val", text: "例：Alt+X" })));

    sheet.appendChild(slider("widthRatio", 0.3, 1, 0.02, function (v) { return Math.round((v || 0) * 100) + "%"; }));
    sheet.appendChild(slider("maxWidth", 600, 4000, 20, function (v) { return Math.round(v || 0) + "px"; }));
    sheet.appendChild(slider("heightRatio", 0.2, 1, 0.02, function (v) { return Math.round((v || 0) * 100) + "%"; }));
    sheet.appendChild(slider("radius", 0, 40, 1, function (v) { return Math.round(v || 0) + "px"; }));
    sheet.appendChild(slider("opacity", 0.2, 1, 0.02, function (v) { return Math.round((v || 0) * 100) + "%"; }));
    sheet.appendChild(slider("blur", 0, 60, 1, function (v) { return Math.round(v || 0) + "px"; }));

    /* 背景色 */
    var color = U.el("input", { type: "color" });
    color.value = cfg.bgColor || "#0b1220";
    color.addEventListener("change", function () {
      D.config({ bgColor: color.value }).then(function (c) { cfg = c; applyVisual(); });
    });
    sheet.appendChild(row("背景颜色", color));

    /* 收纳目录 */
    var dirBox = U.el("div", { class: "dw-inline" });
    var dirText = U.el("input", { type: "text", class: "grow" });
    dirText.value = cfg.resolvedRoot || "";
    dirText.readOnly = true;
    var pick = U.el("button", { class: "dw-btn", text: "选择…" });
    pick.addEventListener("click", function () {
      if (D.keep) D.keep(true);
      D.pickRoot().then(function (c) {
        cfg = c;
        dirText.value = c.resolvedRoot || "";
        if (D.keep) D.keep(false);
        loadFiles();
      }, function () { if (D.keep) D.keep(false); });
    });
    var openDir = U.el("button", { class: "dw-btn", text: "打开" });
    openDir.addEventListener("click", function () { D.openRoot(); });
    dirBox.appendChild(dirText);
    dirBox.appendChild(pick);
    dirBox.appendChild(openDir);
    sheet.appendChild(row("收纳文件放在", dirBox));

    var copyBox = U.el("div", { class: "dw-checks" });
    [["复制（推荐，原件不动）", false], ["移动（从原位置搬走）", true]].forEach(function (pair) {
      var lab = U.el("label", { class: "dw-chk" });
      var radio = U.el("input", { type: "radio", name: "dw-move" });
      radio.checked = !!cfg.moveInsteadOfCopy === !!pair[1];
      radio.addEventListener("change", function () {
        if (!radio.checked) return;
        D.config({ moveInsteadOfCopy: !!pair[1] }).then(function (c) { cfg = c; });
      });
      lab.appendChild(radio);
      lab.appendChild(document.createTextNode(pair[0]));
      copyBox.appendChild(lab);
    });
    sheet.appendChild(row("拖进来时", copyBox));

    /* 不显示的屏幕 */
    var screenBox = U.el("div", { class: "dw-checks" });
    var screenCount = (pages || []).filter(function (p) { return p.kind === "screen"; }).length;
    var total = Math.max(screenCount, (window.NT_DISPLAY_COUNT || 1));
    for (var i = 0; i < total; i++) {
      (function (idx) {
        var lab = U.el("label", { class: "dw-chk" });
        var chk = U.el("input", { type: "checkbox" });
        chk.checked = (cfg.hideScreens || []).indexOf(idx) < 0;
        chk.addEventListener("change", function () {
          var hide = (cfg.hideScreens || []).filter(function (x) { return x !== idx; });
          if (!chk.checked) hide.push(idx);
          D.config({ hideScreens: hide }).then(function (c) {
            cfg = c;
            refreshPages(true);
          });
        });
        lab.appendChild(chk);
        lab.appendChild(document.createTextNode("屏幕 " + (idx + 1)));
        screenBox.appendChild(lab);
      })(i);
    }
    sheet.appendChild(row("在这个模式显示", screenBox));

    /* 收纳页管理 */
    var pageBox = U.el("div", { class: "dw-pages" });
    var virt = (cfg.pages || []);
    if (!virt.length) {
      pageBox.appendChild(U.el("div", { class: "dw-hint", text: "还没有收纳页。收纳页只在收纳模式出现，桌面模式不会加载它。" }));
    }
    virt.forEach(function (p) {
      var r = U.el("div", { class: "dw-page-row" });
      r.appendChild(U.el("span", { class: "grow", text: p.name || p.id }));
      var rn = U.el("button", { class: "dw-btn", text: "改名" });
      rn.addEventListener("click", function () {
        askText("收纳页名字：", p.name || "").then(function (name) {
          if (!name) return;
          D.pageRename(p.id, name).then(function (res) {
            pages = res.pages;
            cfg.pages = (res.pages || []).filter(function (x) { return x.kind === "virtual"; }).map(function (x) { return { id: x.id, name: x.name }; });
            renderTabs();
            openSettings();
          });
        });
      });
      var rm = U.el("button", { class: "dw-btn", text: "删除" });
      rm.addEventListener("click", function () {
        if (!window.confirm("删掉收纳页「" + (p.name || p.id) + "」？（里面的文件不会删）")) return;
        D.pageRemove(p.id).then(function (res) {
          pages = res.pages;
          if (!pages.some(function (x) { return x.id === active; })) active = pages[0] ? pages[0].id : "";
          refreshPages(true);
          openSettings();
        });
      });
      r.appendChild(rn);
      r.appendChild(rm);
      pageBox.appendChild(r);
    });
    var addPage = U.el("button", { class: "dw-btn", text: "＋ 新建收纳页" });
    addPage.addEventListener("click", function () {
      askText("新收纳页的名字：", "收纳页 " + ((cfg.pages || []).length + 1)).then(function (name) {
        if (name == null) return;
        D.pageAdd(name).then(function (res) {
          pages = res.pages;
          cfg.pages = (res.pages || []).filter(function (x) { return x.kind === "virtual"; }).map(function (x) { return { id: x.id, name: x.name }; });
          active = res.active || active;
          refreshPages(true);
          openSettings();
        });
      });
    });
    pageBox.appendChild(addPage);
    sheet.appendChild(row("收纳页", pageBox));

    /* 显示开关 */
    var showBox = U.el("div", { class: "dw-checks" });
    [["showFiles", "显示文件区"], ["showCards", "显示卡片区"], ["hideOnBlur", "失焦自动收回"]].forEach(function (pair) {
      var lab = U.el("label", { class: "dw-chk" });
      var chk = U.el("input", { type: "checkbox" });
      chk.checked = cfg[pair[0]] !== false;
      chk.addEventListener("change", function () {
        var patch = {};
        patch[pair[0]] = chk.checked;
        D.config(patch).then(function (c) { cfg = c; renderCards(); loadFiles(); });
      });
      lab.appendChild(chk);
      lab.appendChild(document.createTextNode(pair[1]));
      showBox.appendChild(lab);
    });
    sheet.appendChild(row("显示", showBox));

    sheet.appendChild(U.el("div", {
      class: "dw-hint",
      text: "提示：收纳模式与桌面模式互不影响，可以同时开着。面板里双击文件就是打开它，右键可以改名 / 删到回收站。"
    }));

    var foot = U.el("div", { class: "dw-sheet-foot" });
    var done = U.el("button", { class: "dw-btn", text: "完成" });
    done.addEventListener("click", function () { $("modal").hidden = true; });
    foot.appendChild(done);
    sheet.appendChild(foot);

    $("modal").hidden = false;
  }

  /* ---------------- 页面表刷新 ---------------- */

  function refreshPages(keepActive) {
    return D.pages().then(function (res) {
      pages = res.pages || [];
      if (!keepActive || !pages.some(function (p) { return p.id === active; })) {
        active = pages[0] ? pages[0].id : "";
      }
      renderPage();
    });
  }

  /* ---------------- 键盘 / 滚轮 ---------------- */

  function setupKeys() {
    window.addEventListener("keydown", function (e) {
      var tag = (e.target && e.target.tagName) || "";
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(tag)) return;
      if (e.key === "Escape") {
        if (!$("modal").hidden) { $("modal").hidden = true; return; }
        if (!$("ctx").hidden) { hideCtx(); return; }
        e.preventDefault();
        D.hide();
        return;
      }
      if (e.key === "ArrowUp" || e.key === "w" || e.key === "W") {
        e.preventDefault();
        stepPage(-1);
      } else if (e.key === "ArrowDown" || e.key === "s" || e.key === "S") {
        e.preventDefault();
        stepPage(1);
      }
    });
  }

  function setupWheel() {
    var body = $("body");
    body.addEventListener("wheel", function (e) {
      /* 文件区自己还能滚就先让它滚，滚到头了才翻页 */
      if (e.target && e.target.closest && e.target.closest(".dw-grid,.dw-cards-grid")) {
        var canScroll = body.scrollHeight > body.clientHeight + 2;
        if (canScroll) return;
      }
      e.preventDefault();
      var now = Date.now();
      if (now - wheelLock < 260) return;
      wheelLock = now;
      stepPage(e.deltaY > 0 ? 1 : -1);
    }, { passive: false });
  }

  /* ---------------- 数据桥 ---------------- */

  function startBridge() {
    if (bridgeRunning || !BRIDGE) return;
    bridgeRunning = true;
    try {
      if (BRIDGE.start) BRIDGE.start();
      if (BRIDGE.setDemand) {
        BRIDGE.setDemand("server", 5000);
        BRIDGE.setDemand("pc", 5000);
      }
      if (BRIDGE.refreshAll) BRIDGE.refreshAll();
    } catch (e) { console.error("[drawer] 数据桥启动失败", e); }
  }

  function stopBridge() {
    if (!bridgeRunning || !BRIDGE) return;
    bridgeRunning = false;
    try { if (BRIDGE.stop) BRIDGE.stop(); } catch (e) { /* 忽略 */ }
  }

  /* ---------------- 开 / 收 ---------------- */

  function onShow(payload) {
    document.body.classList.add("dw-open");
    startBridge();
    if (payload && payload.tab === "settings") {
      openSettings();
      return;
    }
    /* 每次唤出都重读一遍文件和卡片（外面可能刚拖了东西 / 改了配置） */
    refreshPages(true).then(function () { loadFiles(); });
    renderCards();
    updateCards();
  }

  function onHide() {
    document.body.classList.remove("dw-open");
    hideCtx();
    $("modal").hidden = true;
    stopBridge();
  }

  /* ---------------- 启动 ---------------- */

  function boot() {
    if (!D) {
      document.body.textContent = "这个页面要在 HitdesKardsFlash 里打开（缺少 DRAWER 桥）";
      return;
    }
    D.bootstrap().then(function (b) {
      booted = true;
      cfg = b.cfg || {};
      pages = b.pages || [];
      active = b.active || (pages[0] ? pages[0].id : "");
      applyVisual();
      applyBackdrop(b.backdrop, b.panel, b.display);
      /* 模糊背景的那张截图由主进程异步推过来（截整屏慢，不能卡首帧） */
      if (D.onBackdrop) {
        D.onBackdrop(function (m) {
          if (m && m.backdrop) applyBackdrop(m.backdrop, m.panel, m.display);
        });
      }
      renderTabs();

      CFG.load().then(function () {
        try { THEME.ensure && THEME.ensure(); THEME.apply && THEME.apply(); } catch (e) { /* 忽略 */ }
        try {
          var n = PACKS.restoreAll();
          if (n) console.log("[drawer] 已恢复 " + n + " 张卡片包卡片");
        } catch (e) { console.error("[drawer] 卡片包恢复失败", e); }
        renderPage();
        loadFiles();
        if (BRIDGE && BRIDGE.onData) {
          BRIDGE.onData(function (ev) {
            updateCards();
            var dot = $("dot");
            if (dot) dot.classList.add("on");
          });
        }
        if (BRIDGE && BRIDGE.onStatus) {
          BRIDGE.onStatus(function (st) {
            var dot = $("dot");
            if (!dot) return;
            dot.classList.toggle("on", !!(st && st.ok));
          });
        }
        D.ready();
      });

      /* 主进程发来的开关信号 */
      D.onShow(onShow);
      D.onHide(onHide);
      D.onConfig(function (c) {
        cfg = c || cfg;
        applyVisual();
      });
      D.onPages(function (res) {
        pages = (res && res.pages) || pages;
        if (res && res.active) active = res.active;
        renderPage();
        loadFiles();
      });

      setupKeys();
      setupWheel();
      setupDrop();

      $("btnClose").addEventListener("click", function () { D.hide(); });
      $("btnSettings").addEventListener("click", function () { openSettings(); });
      $("btnNewFolder").addEventListener("click", newFolder);
      $("btnAddCard").addEventListener("click", openAddCard);
      $("btnAddPage").addEventListener("click", function () {
        askText("新收纳页的名字：", "收纳页 " + ((cfg.pages || []).length + 1)).then(function (name) {
          if (name == null) return;
          D.pageAdd(name).then(function (res) {
            pages = res.pages || pages;
            cfg.pages = pages.filter(function (x) { return x.kind === "virtual"; }).map(function (x) { return { id: x.id, name: x.name }; });
            active = res.active || active;
            renderPage();
            loadFiles();
          });
        });
      });
      $("modal").addEventListener("mousedown", function (e) {
        if (e.target === $("modal")) $("modal").hidden = true;
      });
      window.addEventListener("mousedown", function (e) {
        if (!$("ctx").hidden && !e.target.closest(".dw-ctx")) hideCtx();
      });
      window.addEventListener("blur", function () { hideCtx(); });

      /* 探针用的入口（正式使用用不到） */
      window.__DW = {
        state: function () {
          return {
            booted: booted, active: active, pages: pages.map(function (p) { return { id: p.id, kind: p.kind, name: p.name }; }),
            items: items.map(function (i) { return i.name; }), cards: cards.map(function (c) { return c.id; }),
            cfg: cfg, mounted: Array.from(mounted.keys())
          };
        },
        setPage: setPage,
        stepPage: stepPage,
        loadFiles: loadFiles,
        renderPage: renderPage,
        addCardByType: function (type) {
          var page = pageOf(active);
          var def = CARDS.list().filter(function (d) { return d.type === type; })[0];
          if (!page || !def) return false;
          addCardOfType(def, page);
          return true;
        },
        cfg: function () { return cfg; },
        toast: toast
      };
    }, function (err) {
      document.body.textContent = "收纳模式启动失败：" + (err && err.message);
    });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
