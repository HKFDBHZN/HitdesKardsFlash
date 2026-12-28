/* app.js —— 引导：装配网格、卡片生命周期、顶栏、模态框、编辑模式 */
(function () {
  "use strict";

  const mounted = new Map();   // cardId -> { destroys:[], ctx, def, el }
  let gridEl = null;

  /* ================================================================
     卡片同步
     ================================================================ */
  function makeCardElement(card) {
    const def = CARDS.get(card.type);
    if (!def) return null;
    const el = U.el("div", { class: "card", dataset: { cardId: card.id, cardType: card.type } });
    const title = U.el("div", { class: "card-title", text: def.name });
    const badge = U.el("div", { class: "card-badge" });
    const cfgBtn = U.el("button", { title: "卡片设置", html: "&#9881;" });
    const delBtn = U.el("button", { title: "删除卡片", html: "&#10005;" });
    cfgBtn.addEventListener("click", function (e) { e.stopPropagation(); openCardConfig(card.id); });
    delBtn.addEventListener("click", function (e) {
      e.stopPropagation();
      if (!confirm("删除卡片「" + def.name + "」？")) return;
      destroyCard(card.id);
      CFG.removeCard(card.id);
      CFG.save();
      syncCards();
    });
    const head = U.el("div", { class: "card-head" }, [title, badge, U.el("div", { class: "card-tools" }, [cfgBtn, delBtn])]);
    const body = U.el("div", { class: "card-body" });
    el.appendChild(head);
    el.appendChild(body);
    return { el: el, title: title, badge: badge, body: body };
  }

  function destroyCard(id) {
    const m = mounted.get(id);
    if (m) {
      if (m.binder) { try { m.binder.destroy(); } catch (e) {} }
      mounted.delete(id);
    }
  }

  /* 只重建这一张卡片（保留 DOM 节点，只重挂内部内容）。
     拖动 / 改尺寸松手后用它代替「整屏重刷」，重绘范围就只剩这张卡的盒子。
     canvas 类卡片（趋势图）尺寸变了也必须走这条路，否则画布分辨率还是旧的。 */
  function remountCard(id) {
    const card = CFG.card(id);
    const el = gridEl && gridEl.querySelector('[data-card-id="' + id + '"]');
    if (!card || !el) return false;
    destroyCard(card.id);
    GRID.apply(card, el);
    mountCard(card, {
      el: el,
      title: el.querySelector(".card-title"),
      badge: el.querySelector(".card-badge"),
      body: el.querySelector(".card-body")
    });
    return true;
  }

  function mountCard(card, parts) {
    const def = CARDS.get(card.type);
    const binder = new Binder(card.type + ":" + card.id);
    const destroys = [];
    const ctx = {
      card: card, el: parts.el, body: parts.body,
      titleEl: parts.title, badgeEl: parts.badge,
      bind: binder,
      data: dataOf(card), cfg: CFG.data,
      errorText: errorTextOf(card),
      /* 只在真的变了才写（绑定之外的小工具，保持幂等） */
      setTitle: function (t) {
        const s = t == null ? "" : String(t);
        if (parts.title.textContent !== s) parts.title.textContent = s;
      },
      setBadge: function (t) {
        const s = t == null ? "" : String(t);
        if (parts.badge.textContent !== s) parts.badge.textContent = s;
      },
      openCardConfig: function () { openCardConfig(card.id); },
      onDestroy: function (fn) { destroys.push(fn); binder.onDestroy(fn); },
      /* 卡片内部状态变化（如切换实例）时主动刷新自己的绑定 */
      flush: function () { binder.flush(ctx.data, ctx.data, ctx); }
    };

    const rec = { binder: binder, ctx: ctx, def: def, el: parts.el, legacy: false };
    mounted.set(card.id, rec);

    // 关键：remount 前必须清空 body。destroyCard() 只解绑不删 DOM，
    // 保存配置后重挂载会往同一 body 里再 append 一整套容器（表现为「两行一样」）。
    U.clear(parts.body);

    try {
      if (def.mount) def.mount(ctx);
      else if (def.render) {
        // v1 兼容：只会被调用一次，之后不再重建（避免每次刷新都重画整张卡片）
        rec.legacy = true;
        console.warn("[card " + card.type + "] 使用旧版 render()，每次数据刷新都会整体重建；建议迁移到 mount()+绑定");
        def.render(ctx);
      }
      if (def.update) def.update(ctx);
      binder.flush(ctx.data, ctx.data, ctx);
    } catch (e) {
      console.error("[card " + card.type + "]", e);
      U.clear(parts.body).appendChild(U.el("div", { class: "card-err", text: "渲染失败：" + e.message }));
    }

    /* 挂载时已经用当前数据画过一次了：有数据就记为「已画」，避免下一份数据
       到来时把这张卡当成首刷立刻重画；没数据则留待第一份数据到达时补画。 */
    const pr = paintRec(card.id);
    pr.last = Date.now();
    pr.hover = false;
    pr.painted = !!ctx.data;
  }

  function updateCard(card) {
    const m = mounted.get(card.id);
    if (!m) return;
    m.ctx.data = dataOf(card);
    m.ctx.errorText = errorTextOf(card);
    try {
      if (m.def.update) m.def.update(m.ctx);     // 命令式部分（画布重绘 / 选中项解析）
      if (m.legacy) { if (m.def.render) m.def.render(m.ctx); return; }
      m.binder.flush(m.ctx.data, m.ctx.data, m.ctx);   // 声明式部分：只写变化的值
    } catch (e) {
      console.error("[card update " + card.type + "]", e);
    }
  }

  /* ================================================================
     数据源 & 刷新节奏（每张卡片各选各的）

     每个源（server / pc）在 bridge.js 里是一个独立通道，有自己的候选地址和状态。
     卡片只认自己那个源的数据；刷新方式三档：
       auto     跟随全局（设置里的「默认刷新间隔」）
       interval 固定 ms 刷一次
       hover    只有鼠标移上去才拉一次（平时完全不请求）
     一个源上所有定时型卡片里最小的间隔，就是这个源的轮询间隔；
     如果这个源上只有 hover 卡片，那就干脆不起定时器，只在悬停时按需拉。
     ================================================================ */
  function sourceOf(card) { return (card && card.source === "pc") ? "pc" : "server"; }
  function dataOf(card) { return BRIDGE.dataOf(sourceOf(card)); }
  function statusOf(card) { return BRIDGE.statusOf(sourceOf(card)); }

  function errorTextOf(card) {
    const src = sourceOf(card), label = BRIDGE.labelOf(src), st = BRIDGE.statusOf(src);
    if (st && st.ok) return "";
    const ch = BRIDGE.ch(src);
    if (!ch.candidates.length) return label + "数据源还没配地址（齿轮 → 设置 → " + label + "地址）";
    return (st && st.error) || (label + "数据接不上");
  }

  /* 0 = 不按时间刷（hover 型）；否则是毫秒间隔 */
  function intervalOf(card) {
    const r = (card && card.refresh) || {};
    if (r.mode === "hover") return 0;
    if (r.mode === "interval") return Math.max(500, Math.min(3600000, Number(r.ms) || 5000));
    return Math.max(1000, Number((CFG.data.bridge || {}).pollMs) || 5000);
  }

  /* 每张卡的上次绘制时间 / 是否已经画过 / 是否刚被悬停唤醒。
     放 Map 里而不是卡片对象上：卡片对象会被写进存档，运行时状态不该落盘。 */
  const paintState = new Map();
  function paintRec(id) {
    let r = paintState.get(id);
    if (!r) { r = { last: 0, painted: false, hover: false }; paintState.set(id, r); }
    return r;
  }

  /* 按这张卡自己的节奏决定要不要真的去写 DOM。force = 忽略节奏。 */
  function paintCard(card, force) {
    if (!card || !mounted.has(card.id)) return false;
    const rec = paintRec(card.id);
    const iv = intervalOf(card);
    if (!force) {
      if (iv === 0) {
        /* 悬停型：没被悬停过就只画第一份数据，之后靠 hover 触发 */
        if (rec.painted && !rec.hover) return false;
      } else if (rec.painted && Date.now() - rec.last < iv * 0.9) {
        return false;                 // 这个源刷得比卡片要的快，这张卡先不重画
      }
    }
    rec.last = Date.now();
    rec.painted = true;
    rec.hover = false;
    updateCard(card);
    return true;
  }

  /* 本屏每张卡片各要多久刷一次 → 告诉 bridge 每个源该起多大的定时器 */
  function applyRefreshPlan() {
    const demand = {}, used = {};
    myCards().forEach(function (c) {
      const k = sourceOf(c);
      used[k] = true;
      const iv = intervalOf(c);
      if (iv > 0) demand[k] = demand[k] ? Math.min(demand[k], iv) : iv;
    });
    (BRIDGE.SOURCES || []).forEach(function (s) {
      const k = s.key;
      BRIDGE.setDemand(k, demand[k] || 0);
      /* 这个源上只有 hover 卡片：也要先拉一次，不然卡片一直是空的 */
      if (!demand[k] && used[k]) BRIDGE.ensureFresh(k);
    });
  }

  /* 鼠标移到卡片上：hover 型立刻去拉一次；其它型顺手用现有数据刷一下 */
  function onHoverCard(card) {
    if (!card) return;
    const rec = paintRec(card.id);
    rec.hover = true;
    if (intervalOf(card) === 0) BRIDGE.refresh(sourceOf(card));
    else paintCard(card, true);
  }

  /* ================================================================
     多屏：每个窗口只画属于自己这块屏的卡片
     （卡片上的 display 字段由主进程传进来的 ?display=N 决定，默认 0 = 主屏）
     ================================================================ */
  function onMyDisplay(c) {
    if (!c) return false;
    if (window.GRID && window.GRID.onMyDisplay) return window.GRID.onMyDisplay(c);
    return (c.display || 0) === (window.NT_DISPLAY || 0);
  }
  function myCards() { return (CFG.data.cards || []).filter(onMyDisplay); }

  let flushPending = false;
  function updateAllCards(force) {
    // 拖拽 / 缩放手柄操作期间不打扰卡片，等松手再补一次
    if (!force && GRID.isDragging && GRID.isDragging()) { flushPending = true; return; }
    flushPending = false;
    myCards().forEach(function (c) { paintCard(c, force); });
  }
  function flushIfPending() { if (flushPending) updateAllCards(true); }

  /* 某个源来新数据了：只刷「看这个源」的卡片，而且各按各的节奏 */
  function paintSource(key, force) {
    myCards().forEach(function (c) {
      if (sourceOf(c) === key) paintCard(c, force);
    });
  }

  /* 动作成功 → 立刻想让界面跟上数据：把这个源上卡片的重画节流闸门清零，
     下一次数据到位就画（不然要等到这张卡自己的刷新间隔，最长 5 秒） */
  function resetPaintGate(key) {
    myCards().forEach(function (c) {
      if (sourceOf(c) !== key) return;
      const rec = paintRec(c.id);
      rec.last = 0;
    });
  }

  function syncCards() {
    if (!gridEl) return;
    const cards = CFG.data.cards || [];
    // 移除已删除 / 已挪到别的屏的卡片
    U.$$(".card", gridEl).forEach(function (el) {
      const id = el.dataset.cardId;
      const still = cards.some(function (c) { return c.id === id && onMyDisplay(c); });
      if (!still) { destroyCard(id); el.remove(); }
    });
    // 新增 / 复用（只处理本屏的）
    cards.filter(onMyDisplay).forEach(function (card) {
      let el = gridEl.querySelector('[data-card-id="' + card.id + '"]');
      const def = CARDS.get(card.type);
      if (!def) return;
      // 补齐默认配置（布局里 config 为空时也能拿到 schema 默认值）
      if (def.defaultConfig) card.config = CFG.merge(CFG.clone(def.defaultConfig), card.config || {});
      const typeMatch = el && el.dataset.cardType === card.type;
      if (el && !typeMatch) { destroyCard(card.id); el.remove(); el = null; }
      if (!el) {
        const built = makeCardElement(card);
        if (!built) return;
        gridEl.appendChild(built.el);
        GRID.attach(card, built.el);
        if (window.STACKS) STACKS.attach(card, built.el);
        GRID.apply(card, built.el);
        mountCard(card, built);
      } else {
        const m = mounted.get(card.id);
        if (!m) {
          const parts = {
            el: el,
            title: el.querySelector(".card-title"),
            badge: el.querySelector(".card-badge"),
            body: el.querySelector(".card-body")
          };
          mountCard(card, parts);
        }
        GRID.apply(card, el);
      }
    });
    GRID.layoutAll();
    if (window.STACKS) STACKS.syncAll();
    refreshEmptyGuide();
    /* 卡片集合变了 → 每个源该多久刷一次也跟着变（例如全删光就不再定时请求） */
    if (window.BRIDGE && BRIDGE.setDemand) applyRefreshPlan();
  }

  /* ================================================================
     多屏：别的屏的窗口改了盘怎么办
     ================================================================
     以前是直接 location.reload() —— 整页重载，屏幕上会白闪一下。
     现在先比对「本屏卡片集合」（id:type），一样就什么都不做：
       · 在别的屏上拖位置 / 改尺寸 → 集合不变 → 本屏 0 次重绘（这是关键）
       · 真的加了卡 / 删了卡 / 卡片被挪到本屏 → 才重读配置并重建 */
  function cardsSignature(list) {
    return (list || []).filter(onMyDisplay)
      .map(function (c) { return c.id + ":" + c.type; })
      .sort().join("|");
  }

  function syncFromStore() {
    try {
      chrome.storage.local.get([CFG.STORE_KEY], function (res) {
        const saved = res && res[CFG.STORE_KEY];
        if (!saved) return;
        if (cardsSignature(saved.cards) === cardsSignature(CFG.data.cards)) return;   // 只是坐标变了，不关我事
        CFG.load().then(function () {
          try { if (window.PACKS) PACKS.restoreAll(); } catch (e) { /* 卡片包坏了不至于整页崩 */ }
          GRID.computeCell();
          syncCards();
          (CFG.data.cards || []).filter(onMyDisplay).forEach(function (c) { remountCard(c.id); });
          updateAllCards(true);
        });
      });
    } catch (e) { /* 读不到就等下次 */ }
  }

  /* 页面一张卡片都没有时给出引导（框架默认就是空的） */
  function refreshEmptyGuide() {
    var g = document.getElementById("emptyGuide");
    if (!g) return;
    var n = myCards().length;
    /* 本屏一张卡都没有就露出来（显示模式差异交给 CSS：
       桌面模式平时不画，只在编辑时当遮罩出现）。以前这里还要求「非编辑」，
       结果空桌面上永远看不到「添加卡片 / 导入卡片包」这两个入口。 */
    g.hidden = n > 0;
  }

  /* ================================================================
     模态框
     ================================================================ */
  const mask = document.getElementById("modalMask");
  const modalTitle = document.getElementById("modalTitle");
  const modalBody = document.getElementById("modalBody");
  const modalFoot = document.getElementById("modalFoot");

  let modalOnClose = null;
  function openModal(title, bodyNode, footNodes, onClose) {
    if (modalOnClose) { try { modalOnClose(); } catch (e) {} modalOnClose = null; }
    modalOnClose = typeof onClose === "function" ? onClose : null;
    modalTitle.textContent = title;
    U.clear(modalBody).appendChild(bodyNode);
    U.clear(modalFoot);
    (footNodes || []).forEach(function (n) { modalFoot.appendChild(n); });
    mask.hidden = false;
  }
  function closeModal() {
    mask.hidden = true;
    if (modalOnClose) { try { modalOnClose(); } catch (e) { console.error(e); } modalOnClose = null; }
    // 弹窗期间挂起的数据刷新在这里补上（见 boot 里的 busyRefresh）
    if (typeof window.__NT_FLUSH_DATA === "function") window.__NT_FLUSH_DATA();
  }
  document.getElementById("modalClose").addEventListener("click", closeModal);
  mask.addEventListener("click", function (e) { if (e.target === mask) closeModal(); });
  document.addEventListener("keydown", function (e) { if (e.key === "Escape" && !mask.hidden) closeModal(); });

  function btn(text, cls, fn) {
    return U.el("button", { class: "tb-btn " + (cls || ""), text: text, onclick: fn });
  }
  function field(label, node, hint) {
    return U.el("div", { class: "field" }, [
      U.el("label", { text: label }), node,
      hint ? U.el("div", { class: "hint", text: hint }) : null
    ]);
  }
  function input(type, value) {
    return U.el("input", { type: type, value: value == null ? "" : String(value) });
  }

  /* ---------------- 卡片设置 ---------------- */
  function openCardConfig(cardId) {
    const card = CFG.card(cardId);
    if (!card) return;
    const def = CARDS.get(card.type);
    if (!def) return;
    if (def.defaultConfig) card.config = CFG.merge(CFG.clone(def.defaultConfig), card.config || {});
    const form = U.el("div");
    const getters = [];

    (def.schema || []).forEach(function (f) {
      const val = card.config[f.key] !== undefined ? card.config[f.key] : f.default;
      if (f.type === "links") {
        form.appendChild(field(f.label || "链接列表", buildLinksEditor(card, getters), "支持拖动浏览器地址栏图标到页面；图标留空则自动获取"));
        return;
      }
      if (f.type === "bool") {
        const cb = U.el("input", { type: "checkbox" });
        cb.checked = !!val;
        getters.push(function () { return cb.checked; });
        form.appendChild(U.el("div", { class: "field" }, [
          U.el("label", { style: { display: "flex", gap: "8px", alignItems: "center", marginBottom: "0" } }, [cb, document.createTextNode(f.label)])
        ]));
        return;
      }
      if (f.type === "select") {
        const sel = U.el("select");
        (f.options || []).forEach(function (o) {
          const op = U.el("option", { value: o[0], text: o[1] });
          if (String(o[0]) === String(val)) op.selected = true;
          sel.appendChild(op);
        });
        getters.push(function () { return sel.value; });
        form.appendChild(field(f.label, sel, f.hint));
        return;
      }
      /* P10：params 的 number 支持 min/max/step（卡片包里写 type:"number" 就能用） */
      const isNum = f.type === "number";
      const inp = input(isNum ? "number" : "text", val);
      if (isNum) {
        if (f.min !== undefined) inp.min = String(f.min);
        if (f.max !== undefined) inp.max = String(f.max);
        if (f.step !== undefined) inp.step = String(f.step);
      }
      getters.push(function () {
        if (!isNum) return inp.value;
        const n = Number(inp.value);
        return isNaN(n) ? (Number(f.default) || 0) : n;
      });
      form.appendChild(field(f.suffix ? (f.label + "（" + f.suffix + "）") : f.label, inp, f.hint));
    });

    /* ---------- 数据源 & 刷新节奏（框架级设置，所有卡片都有） ---------- */
    let chosenSource = sourceOf(card);
    const srcSel = U.el("select");
    (BRIDGE.SOURCES || []).forEach(function (s) {
      const st = BRIDGE.statusOf(s.key);
      const bad = st && !st.ok;
      srcSel.appendChild(U.el("option", {
        value: s.key,
        text: s.label + (st && st.ok ? "（已连接 " + (st.host || "?") + "）" : (bad && st && st.error ? "（未连接）" : ""))
      }));
    });
    srcSel.value = chosenSource;
    srcSel.addEventListener("change", function () { chosenSource = srcSel.value; });
    form.appendChild(field("数据来源", srcSel,
      "这张卡片从哪台机器读数据：服务器 / 本机 PC。每个源各自的地址在「设置」里填"));

    let refreshMode = ((card.refresh && card.refresh.mode) || "auto");
    let refreshMs = Math.max(500, Number(card.refresh && card.refresh.ms) || 5000);
    const refreshSel = U.el("select");
    [
      ["auto", "跟随全局（当前 " + Math.max(1000, Number(CFG.data.bridge.pollMs) || 5000) + " ms）"],
      ["interval", "固定间隔刷新"],
      ["hover", "鼠标移上去才刷新"]
    ].forEach(function (o) {
      const op = U.el("option", { value: o[0], text: o[1] });
      if (o[0] === refreshMode) op.selected = true;
      refreshSel.appendChild(op);
    });
    refreshSel.addEventListener("change", function () { refreshMode = refreshSel.value; syncMsRow(); });
    form.appendChild(field("刷新方式", refreshSel,
      "「鼠标移上去才刷新」的卡片平时完全不发请求，鼠标进入卡片时才拉一次"));

    const msInp = input("number", refreshMs);
    const msRow = field("刷新间隔（毫秒）", msInp, "只在「固定间隔刷新」时生效，建议 1000 ~ 60000");
    function syncMsRow() {
      msRow.style.display = refreshMode === "interval" ? "" : "none";
    }
    syncMsRow();
    form.appendChild(msRow);

    /* 标准尺寸 */
    const sizeWrap = U.el("div", { class: "size-grid" });
    let size = { w: card.w, h: card.h };
    CFG.SIZES.forEach(function (s) {
      const b = U.el("button", { class: "size-opt" + (s.w === card.w && s.h === card.h ? " on" : ""), text: s.w + "×" + s.h + "  (" + s.ratio + ")" });
      b.addEventListener("click", function () {
        U.$$(".size-opt", sizeWrap).forEach(function (x) { x.classList.remove("on"); });
        b.classList.add("on");
        size = { w: s.w, h: s.h };
      });
      sizeWrap.appendChild(b);
    });
    form.appendChild(field("标准尺寸（1 格 = 正方形）", sizeWrap, "也可以直接拖动卡片右下角手柄自由缩放"));

    const wh = U.el("div", { class: "row2" }, [
      field("宽（格）", (function () { const i = input("number", card.w); i.dataset.k = "w"; return i; })()),
      field("高（格）", (function () { const i = input("number", card.h); i.dataset.k = "h"; return i; })())
    ]);
    form.appendChild(wh);

    /* 堆叠：同组的卡片摞在同一格里，滚轮 / 指示点切换 */
    let chosenStack = card.stack || "";
    const stackSel = U.el("select");
    stackSel.appendChild(U.el("option", { value: "", text: "不堆叠（独立摆放）" }));
    (window.STACKS ? STACKS.list() : []).forEach(function (s) {
      stackSel.appendChild(U.el("option", {
        value: s.id,
        text: s.name + "（" + STACKS.count(s) + " 张）"
      }));
    });
    stackSel.appendChild(U.el("option", { value: "__new__", text: "＋ 新建堆叠（把这张放进去）" }));
    stackSel.value = chosenStack;
    stackSel.addEventListener("change", function () { chosenStack = stackSel.value; });
    form.appendChild(field("堆叠", stackSel, "同一堆叠共用位置和尺寸；鼠标在卡片上滚轮切换，底部圆点也能点。编辑模式下拖动会带着整组走"));

    /* 多屏：只有真的有多块屏（桌面模式下）才显示这一项，用来把卡片挪到另一块屏。
       改了屏幕归属 = 这张卡从本屏消失、在那块屏上出现，所以保存后要整页同步。 */
    let chosenDisplay = card.display || 0;
    const dispCount = window.NT_DISPLAY_COUNT || 1;
    if (dispCount > 1) {
      const dispSel = U.el("select");
      for (let i = 0; i < dispCount; i++) {
        dispSel.appendChild(U.el("option", {
          value: String(i),
          text: "屏幕 " + (i + 1) + (i === (window.NT_DISPLAY || 0) ? "（当前）" : "")
        }));
      }
      dispSel.value = String(chosenDisplay);
      dispSel.addEventListener("change", function () { chosenDisplay = Number(dispSel.value) || 0; });
      form.appendChild(field("显示在哪块屏幕", dispSel, "选别的屏幕后，这张卡片会从当前屏幕挪过去（多屏时每块屏各占一个窗口）"));
    }

    openModal("卡片设置 · " + def.name, form, [
      btn("取消", "", closeModal),
      btn("保存", "tb-btn-primary", function () {
        const cfg = {};
        (def.schema || []).forEach(function (f, i) { cfg[f.key] = getters[i] ? getters[i]() : f.default; });
        card.config = CFG.merge(card.config || {}, cfg);
        /* 数据源 / 刷新节奏 */
        card.source = chosenSource === "pc" ? "pc" : "server";
        card.refresh = {
          mode: (refreshMode === "interval" || refreshMode === "hover") ? refreshMode : "auto",
          ms: Math.max(500, Math.min(3600000, Number(msInp.value) || 5000))
        };
        paintState.delete(card.id);
        const wIn = wh.querySelector('input[data-k="w"]');
        const hIn = wh.querySelector('input[data-k="h"]');
        let w = Number(wIn.value) || size.w, h = Number(hIn.value) || size.h;
        w = Math.max(def.minSize ? def.minSize[0] : 1, Math.min(w, CFG.data.grid.cols));
        h = Math.max(def.minSize ? def.minSize[1] : 1, h);

        // 先落屏幕归属（进堆叠的话下面会跟着组走）
        if (dispCount > 1) card.display = chosenDisplay;

        // 先处理堆叠归属：进了组就要用组的矩形去找空位，不能拿自己的
        if (window.STACKS && chosenStack !== (card.stack || "")) {
          if (!chosenStack) STACKS.leave(card);
          else if (chosenStack === "__new__") { STACKS.leave(card); STACKS.create(card); }
          else STACKS.join(card, chosenStack);
        }
        const st = window.STACKS ? STACKS.of(card) : null;
        const at = st ? { x: st.x, y: st.y } : { x: card.x, y: card.y };
        const free = GRID.nearestFree(card.id, at.x, at.y, w, h);
        if (!free) { U.toast("没有足够的空间调整到该尺寸", "bad"); return; }
        if (st) {
          st.x = free.x; st.y = free.y; st.w = w; st.h = h;
          STACKS.syncAll();
        } else {
          card.x = free.x; card.y = free.y; card.w = w; card.h = h;
        }
        CFG.save();
        // 重新挂载（配置变了）
        destroyCard(card.id);
        // 换了屏幕：本屏不再画它，交给那块屏的窗口去画
        if ((card.display || 0) !== (window.NT_DISPLAY || 0)) {
          const gone = gridEl.querySelector('[data-card-id="' + card.id + '"]');
          if (gone) gone.remove();
          if (window.STACKS) STACKS.syncAll();
          refreshEmptyGuide();
          closeModal();
          U.toast("已挪到屏幕 " + (chosenDisplay + 1));
          return;
        }
        const el = gridEl.querySelector('[data-card-id="' + card.id + '"]');
        if (el) { GRID.apply(card, el); mountCard(card, { el: el, title: el.querySelector(".card-title"), badge: el.querySelector(".card-badge"), body: el.querySelector(".card-body") }); }
        if (window.STACKS) STACKS.syncAll();
        ICON.clear();
        updateCard(card);
        /* 换了数据源 / 刷新方式：重新算每个源的轮询间隔，新源没数据就先拉一次 */
        applyRefreshPlan();
        BRIDGE.ensureFresh(card.source);
        closeModal();
        U.toast("已保存");
      })
    ]);
  }

  function buildLinksEditor(card, getters) {
    const box = U.el("div", { class: "list-editor" });
    const state = { links: CFG.clone(card.config.links || []) };
    getters.push(function () { return readRows(); });
    let rows = [];

    function readRows() {
      return rows.map(function (r) {
        return { title: r.title.value.trim(), url: r.url.value.trim(), icon: r.icon.value.trim() };
      }).filter(function (l) { return l.url; });
    }
    function addRow(link) {
      link = link || { title: "", url: "", icon: "" };
      const idx = U.el("div", { class: "idx", text: String(rows.length + 1) });
      const title = U.el("input", { type: "text", placeholder: "名称", value: link.title || "" });
      const url = U.el("input", { type: "text", placeholder: "https://…", value: link.url || "" });
      const icon = U.el("input", { type: "text", placeholder: "自定义图标（可留空）", value: link.icon || "" });
      const del = U.el("button", { html: "&#10005;", title: "删除" });
      const row = U.el("div", { class: "list-item" }, [idx, title, url, icon, del]);
      row.style.gridTemplateColumns = "26px 1fr 1.5fr 1fr 28px";
      const rec = { el: row, title: title, url: url, icon: icon };
      del.addEventListener("click", function () {
        rows = rows.filter(function (r) { return r !== rec; });
        row.remove();
        rows.forEach(function (r, i) { r.el.querySelector(".idx").textContent = String(i + 1); });
      });
      rows.push(rec);
      box.appendChild(row);
    }
    state.links.forEach(addRow);

    const addBtn = U.el("button", { class: "tb-btn tb-btn-sm", text: "+ 添加链接", style: { alignSelf: "flex-start" } });
    addBtn.addEventListener("click", function () { if (rows.length < 30) addRow(); });
    const wrap = U.el("div", {}, [box, U.el("div", { style: { marginTop: "8px" } }, [addBtn])]);
    return wrap;
  }


  /* ================================================================
     外观设置（日夜 / 配色 / 背景 / 磨砂 / 液态玻璃）
     ================================================================ */
  var COLOR_FIELDS = [
    ["accent",  "强调色（主）"],
    ["accent2", "强调色（次）"],
    ["bg0",     "背景 · 内层"],
    ["bg1",     "背景 · 中层"],
    ["bg2",     "背景 · 外层"],
    ["txt",     "正文文字"],
    ["txtDim",  "次要文字"],
    ["txtMute", "弱化文字"]
  ];

  function openAppearance() {
    var cfg = CFG.data.theme;
    var form = U.el("div");
    var mode0 = cfg.mode || "dark";
    var editing = (mode0 === "auto") ? THEME.effective() : mode0;

    /* ---------- 1. 模式 ---------- */
    var modeSel = U.el("select");
    [["dark", "夜间（深色）"], ["light", "日间（浅色）"], ["auto", "跟随系统"]].forEach(function (o) {
      var opt = U.el("option", { value: o[0], text: o[1] });
      if (o[0] === mode0) opt.selected = true;
      modeSel.appendChild(opt);
    });
    modeSel.addEventListener("change", function () { THEME.setMode(modeSel.value); });

    var modeRow = U.el("div", { style: { display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" } }, [
      modeSel,
      U.el("button", {
        class: "tb-btn tb-btn-sm", text: "预览另一套",
        onclick: function () {
          THEME.setMode(THEME.effective() === "dark" ? "light" : "dark");
          modeSel.value = CFG.data.theme.mode;
        }
      })
    ]);
    form.appendChild(field("日夜模式", modeRow, "点顶栏的 ☾ / ☀ 也能快速切换；右键图标回到这里"));

    /* ---------- 2. 分别配色 ---------- */
    var profSel = U.el("select");
    [["dark", "夜间配色"], ["light", "日间配色"]].forEach(function (o) {
      var opt = U.el("option", { value: o[0], text: o[1] });
      if (o[0] === editing) opt.selected = true;
      profSel.appendChild(opt);
    });
    var colorBox = U.el("div");
    var preview = U.el("div", {
      style: {
        display: "flex", gap: "10px", marginTop: "10px", padding: "10px",
        borderRadius: "10px", border: "1px solid var(--card-bd)"
      }
    });

    function renderPreview() {
      var p = CFG.data.theme[editing] || {};
      U.clear(preview);
      preview.style.background = "linear-gradient(160deg," + (p.bg0 || "#111") + "," + (p.bg1 || "#222") + "," + (p.bg2 || "#333") + ")";
      var demo = U.el("div", {
        style: {
          flex: "1", padding: "12px", borderRadius: "10px",
          background: p.cardBg || "rgba(255,255,255,.05)",
          border: "1px solid " + (p.cardBd || "rgba(255,255,255,.1)"),
          color: p.txt || "#fff", fontSize: "12px"
        }
      }, [
        U.el("div", { style: { fontWeight: "600", marginBottom: "4px" }, text: "卡片预览" }),
        U.el("div", { style: { color: p.txtDim || "#999" }, text: "次要文字 · 说明" }),
        U.el("div", { style: { color: p.txtMute || "#777", marginTop: "2px" }, text: "弱化文字 · 单位" }),
        U.el("div", {
          style: {
            marginTop: "8px", display: "inline-block", padding: "3px 10px", borderRadius: "999px",
            background: p.accent || "#4f9cff", color: "#fff", fontSize: "11px"
          }, text: "强调色"
        })
      ]);
      preview.appendChild(demo);
    }

    function buildColors() {
      U.clear(colorBox);
      var p = CFG.data.theme[editing] || {};
      COLOR_FIELDS.forEach(function (f) {
        var isColor = /^#/.test(String(p[f[0]] || ""));
        var inp = U.el("input", { type: isColor ? "color" : "text", value: p[f[0]] || "#000000" });
        inp.addEventListener("input", function () {
          var patch = {}; patch[f[0]] = inp.value;
          THEME.setProfile(editing, patch);
          if (editing === THEME.effective()) renderPreview();
        });
        colorBox.appendChild(U.el("div", { style: { display: "flex", alignItems: "center", gap: "8px", marginBottom: "6px" } }, [
          U.el("span", { style: { width: "130px", fontSize: "12px", color: "var(--txt-dim)" }, text: f[1] }),
          inp,
          U.el("span", { style: { fontSize: "11px", color: "var(--txt-mute)" }, text: String(p[f[0]] || "") })
        ]));
      });
      renderPreview();
    }

    profSel.addEventListener("change", function () { editing = profSel.value; buildColors(); });
    buildColors();

    form.appendChild(field("分别定制配色", profSel, "日夜两套配色互不影响，改哪套选哪套"));
    form.appendChild(colorBox);
    form.appendChild(preview);
    form.appendChild(U.el("div", { style: { marginTop: "8px" } }, [
      U.el("button", {
        class: "tb-btn tb-btn-sm", text: "这套恢复默认",
        onclick: function () {
          var d = THEME.defaults();
          CFG.data.theme[editing] = d[editing];
          THEME.apply(); CFG.saveSoon(); buildColors();
          U.toast((editing === "dark" ? "夜间" : "日间") + "配色已恢复默认");
        }
      })
    ]));

    /* ---------- 3. 背景图 ---------- */
    var fitSel = U.el("select");
    [["cover", "铺满（裁切）"], ["contain", "完整显示"], ["auto", "原始尺寸"]].forEach(function (o) {
      var opt = U.el("option", { value: o[0], text: o[1] });
      if ((CFG.data.theme[editing] || {}).bgFit === o[0]) opt.selected = true;
      fitSel.appendChild(opt);
    });
    fitSel.addEventListener("change", function () { var pt = {}; pt.bgFit = fitSel.value; THEME.setProfile(editing, pt); });

    var dimRange = U.el("input", { type: "range", min: "0", max: "90", value: String((CFG.data.theme[editing] || {}).bgDim || 0) });
    var dimLabel = U.el("span", { style: { fontSize: "11px", color: "var(--txt-mute)" }, text: ((CFG.data.theme[editing] || {}).bgDim || 0) + "%" });
    dimRange.addEventListener("input", function () {
      var pt = {}; pt.bgDim = Number(dimRange.value);
      THEME.setProfile(editing, pt);
      dimLabel.textContent = dimRange.value + "%";
    });

    var fileIn = U.el("input", { type: "file", accept: "image/*", style: { display: "none" } });
    fileIn.addEventListener("change", function () {
      var f0 = fileIn.files && fileIn.files[0];
      if (!f0) return;
      if (f0.size > 4 * 1024 * 1024) { U.toast("图片超过 4MB，压缩后再试", "bad"); return; }
      var fr = new FileReader();
      fr.onload = function () {
        var pt = {}; pt.bgImage = String(fr.result);
        THEME.setProfile(editing, pt, { save: false });
        CFG.save().then(function (ok) {
          if (ok) {
            U.toast("背景已应用到" + (editing === "dark" ? "夜间" : "日间"));
          } else {
            U.toast("背景保存失败：存储空间不足，请换用较小的图片", "bad");
          }
          openAppearance();
        });
      };
      fr.readAsDataURL(f0);
    });

    var bgRow = U.el("div", { style: { display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" } }, [
      U.el("button", { class: "tb-btn tb-btn-sm", text: "选择图片…", onclick: function () { fileIn.click(); } }),
      U.el("button", {
        class: "tb-btn tb-btn-sm", text: "清除背景",
        onclick: function () {
          var pt = {}; pt.bgImage = "";
          THEME.setProfile(editing, pt, { save: false });
          CFG.save();
          U.toast("背景已清除"); openAppearance();
        }
      }),
      fitSel, dimLabel, dimRange, fileIn
    ]);
    var urlIn = input("text", "");
    urlIn.placeholder = "或粘贴图片 URL（https://…）";
    var urlBtn = U.el("button", {
      class: "tb-btn tb-btn-sm", text: "使用",
      onclick: function () {
        var u = urlIn.value.trim();
        if (!/^https?:\/\//i.test(u)) { U.toast("请填 http(s) 开头的图片地址", "bad"); return; }
        var pt = {}; pt.bgImage = u;
        THEME.setProfile(editing, pt, { save: false });
        CFG.save();
        U.toast("背景已应用"); openAppearance();
      }
    });
    form.appendChild(field("自定义背景（" + (editing === "dark" ? "夜间" : "日间") + "）", bgRow,
      "每套配色各存一张背景图，切换日夜时自动跟着换；建议 2560×1440 以内"));
    form.appendChild(U.el("div", { style: { display: "flex", gap: "8px", marginTop: "6px" } }, [urlIn, urlBtn]));

    /* ---------- 4. 自定义背景的磨砂等级 ---------- */
    // 「磨砂」分两种，别搞混：
    //   A. 背景磨砂（bgFrost）—— 只模糊你自己选的那张背景图，卡片和网格保持清晰
    //   B. 玻璃面板磨砂（glass）—— 模糊卡片、顶栏、弹窗背后的内容
    var frostDark = U.el("input", { type: "range", min: "0", max: "100", value: String((CFG.data.theme.dark || {}).bgFrost || 0) });
    var frostLight = U.el("input", { type: "range", min: "0", max: "100", value: String((CFG.data.theme.light || {}).bgFrost || 0) });
    var fDarkLbl = U.el("span", { style: { fontSize: "11px", color: "var(--txt-mute)" }, text: ((CFG.data.theme.dark || {}).bgFrost || 0) + "%" });
    var fLightLbl = U.el("span", { style: { fontSize: "11px", color: "var(--txt-mute)" }, text: ((CFG.data.theme.light || {}).bgFrost || 0) + "%" });

    function bindFrost(inp, lbl, mode) {
      inp.addEventListener("input", function () {
        var pt = {}; pt.bgFrost = Number(inp.value);
        THEME.setProfile(mode, pt);
        lbl.textContent = inp.value + "%";
      });
    }
    bindFrost(frostDark, fDarkLbl, "dark");
    bindFrost(frostLight, fLightLbl, "light");

    form.appendChild(field("夜间背景磨砂等级",
      U.el("div", { style: { display: "flex", gap: "10px", alignItems: "center" } }, [frostDark, fDarkLbl]),
      "只模糊自定义背景图本身，卡片和网格保持清晰。0 = 原图，100 = 最强（30px）"));
    form.appendChild(field("日间背景磨砂等级",
      U.el("div", { style: { display: "flex", gap: "10px", alignItems: "center" } }, [frostLight, fLightLbl]),
      "日夜各自独立，切到哪套用哪套；没选背景图时此项无效果"));

    /* ---------- 4b. 玻璃面板磨砂（卡片 / 顶栏 / 弹窗） ---------- */
    var glassDark = U.el("input", { type: "range", min: "0", max: "100", value: String((cfg.glass || {}).dark || 0) });
    var glassLight = U.el("input", { type: "range", min: "0", max: "100", value: String((cfg.glass || {}).light || 0) });
    var gDarkLbl = U.el("span", { style: { fontSize: "11px", color: "var(--txt-mute)" }, text: ((cfg.glass || {}).dark || 0) + "%" });
    var gLightLbl = U.el("span", { style: { fontSize: "11px", color: "var(--txt-mute)" }, text: ((cfg.glass || {}).light || 0) + "%" });

    function bindGlass(inp, lbl, key) {
      inp.addEventListener("input", function () {
        var gl = CFG.data.theme.glass || (CFG.data.theme.glass = { dark: 0, light: 0 });
        gl[key] = Number(inp.value);
        lbl.textContent = inp.value + "%";
        THEME.apply(); CFG.saveSoon();
      });
    }
    bindGlass(glassDark, gDarkLbl, "dark");
    bindGlass(glassLight, gLightLbl, "light");

    form.appendChild(field("夜间面板磨砂强度", U.el("div", { style: { display: "flex", gap: "10px", alignItems: "center" } }, [glassDark, gDarkLbl]),
      "卡片 / 顶栏 / 弹窗的玻璃磨砂。0 = 关闭（保持原样），100 = 最强（30px）"));
    form.appendChild(field("日间面板磨砂强度", U.el("div", { style: { display: "flex", gap: "10px", alignItems: "center" } }, [glassLight, gLightLbl]),
      "日夜各自独立，切到哪套用哪套"));

    /* ---------- 5. 液态玻璃 ---------- */
    var lq0 = cfg.liquid || { enabled: false, strength: 60, refract: 40 };
    var liqOn = U.el("input", { type: "checkbox" });
    liqOn.checked = !!lq0.enabled;
    var liqStrength = U.el("input", { type: "range", min: "0", max: "100", value: String(lq0.strength == null ? 60 : lq0.strength) });
    var liqRefract = U.el("input", { type: "range", min: "0", max: "100", value: String(lq0.refract == null ? 40 : lq0.refract) });
    var lkLbl = U.el("span", { style: { fontSize: "11px", color: "var(--txt-mute)" }, text: (lq0.strength == null ? 60 : lq0.strength) + "%" });
    var rfLbl = U.el("span", { style: { fontSize: "11px", color: "var(--txt-mute)" }, text: (lq0.refract == null ? 40 : lq0.refract) + "%" });

    function liquidCfg() {
      return CFG.data.theme.liquid || (CFG.data.theme.liquid = { enabled: false, strength: 60, refract: 40 });
    }
    liqOn.addEventListener("change", function () {
      liquidCfg().enabled = liqOn.checked;
      THEME.apply(); CFG.saveSoon();
      U.toast(liqOn.checked ? "液态玻璃已开启" : "液态玻璃已关闭");
    });
    liqStrength.addEventListener("input", function () {
      liquidCfg().strength = Number(liqStrength.value);
      lkLbl.textContent = liqStrength.value + "%";
      THEME.apply(); CFG.saveSoon();
    });
    liqRefract.addEventListener("input", function () {
      liquidCfg().refract = Number(liqRefract.value);
      rfLbl.textContent = liqRefract.value + "%";
      THEME.apply(); CFG.saveSoon();
    });

    form.appendChild(U.el("div", { class: "field" }, [
      U.el("label", { style: { display: "flex", gap: "8px", alignItems: "center", marginBottom: "0" } },
        [liqOn, document.createTextNode("启用液态玻璃（Liquid Glass）")]),
      U.el("div", { class: "hint", text: "多层 backdrop-filter + 内嵌高光 + 折射伪元素，模拟 iOS 26 / macOS Tahoe 的玻璃质感。" })
    ]));
    form.appendChild(field("玻璃厚度 / 光感强度", U.el("div", { style: { display: "flex", gap: "10px", alignItems: "center" } }, [liqStrength, lkLbl]), "越大越厚、边缘高光越亮"));
    form.appendChild(field("折射 / 反光强度", U.el("div", { style: { display: "flex", gap: "10px", alignItems: "center" } }, [liqRefract, rfLbl]), "控制斜向高光与暗角，过大会显得油"));

    /* ---------- 6. 导入导出 ---------- */
    var out = U.el("textarea", { rows: "4", spellcheck: "false", style: { width: "100%", fontFamily: "var(--mono)", fontSize: "11px" } });
    out.value = JSON.stringify(THEME.exportTheme());
    var inArea = U.el("textarea", { rows: "4", spellcheck: "false", style: { width: "100%", fontFamily: "var(--mono)", fontSize: "11px" } });
    inArea.placeholder = "粘贴主题 JSON 后点「导入」";

    form.appendChild(U.el("div", { class: "field" }, [
      U.el("label", { text: "导出 / 导入主题" }),
      out,
      U.el("div", { style: { display: "flex", gap: "8px", marginTop: "6px", flexWrap: "wrap" } }, [
        U.el("button", {
          class: "tb-btn tb-btn-sm", text: "复制主题",
          onclick: function () {
            var txt = JSON.stringify(THEME.exportTheme(), null, 2);
            if (navigator.clipboard && navigator.clipboard.writeText) {
              navigator.clipboard.writeText(txt).then(function () { U.toast("主题 JSON 已复制"); },
                function () { U.toast("复制失败，请手动选中", "bad"); });
            } else { out.select(); document.execCommand("copy"); U.toast("主题 JSON 已复制"); }
          }
        }),
        U.el("button", {
          class: "tb-btn tb-btn-sm", text: "下载 .json",
          onclick: function () {
            var blob = new Blob([JSON.stringify(THEME.exportTheme(), null, 2)], { type: "application/json" });
            var a = document.createElement("a");
            a.href = URL.createObjectURL(blob);
            a.download = "newtab-theme.json";
            a.click();
            setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000);
          }
        }),
        U.el("button", {
          class: "tb-btn tb-btn-sm", text: "全部恢复默认",
          onclick: function () {
            if (!confirm("把外观全部恢复默认？配色、背景、磨砂、液态玻璃都会重置。")) return;
            THEME.reset(); openAppearance(); U.toast("外观已重置");
          }
        })
      ]),
      inArea,
      U.el("div", { style: { marginTop: "6px" } }, [
        U.el("button", {
          class: "tb-btn tb-btn-sm", text: "导入",
          onclick: function () {
            try {
              var obj = JSON.parse(inArea.value);
              if (!THEME.importTheme(obj)) throw new Error("格式不对");
              openAppearance(); U.toast("主题已导入");
            } catch (e) { U.toast("导入失败：" + e.message, "bad"); }
          }
        })
      ])
    ]));

    openModal("外观设置", form, [
      btn("完成", "tb-btn-primary", function () {
        THEME.apply(); CFG.save(); closeModal();
      })
    ]);
  }

  /* ---------------- 设置 ---------------- */
  function openSettings() {
    const b = CFG.data.bridge, f = CFG.data.favicon, g = CFG.data.grid;
    const form = U.el("div");
    const pollMs = input("number", b.pollMs);
    const gap = input("number", g.gap);
    const minCell = input("number", g.minCell);
    const maxCell = input("number", g.maxCell);
    const rowsTarget = input("number", g.rowsTarget);

    /* ---------- 每个数据源一块：手动地址 + 候选列表 + 状态 + 测试 ---------- */
    const srcEditors = (BRIDGE.SOURCES || []).map(function (s) { return buildSourceEditor(s); });

    function buildSourceEditor(s) {
      const c = b.sources[s.key] || (b.sources[s.key] = { baseUrl: "", urls: [], discovered: [], resolvedUrl: "" });
      const baseUrl = input("text", c.baseUrl);
      const urlsArea = U.el("textarea", { rows: "4", spellcheck: "false" });
      urlsArea.value = (c.urls || []).join("\n");
      const statusBox = U.el("div", { class: "hint" });
      const probeBox = U.el("div", { class: "hint", style: { marginTop: "6px" } });

      function renderStatus() {
        const st = BRIDGE.statusOf(s.key);
        const ch = BRIDGE.ch(s.key);
        const live = ch.candidates || [];
        U.clear(statusBox);
        statusBox.appendChild(U.el("div", {
          style: { color: st && st.ok ? "#8ef0c2" : "#ff9fae" },
          text: st && st.ok
            ? "已连接 " + (st.activeUrl || "-") + " · " + st.latency + " ms · 候选 " + live.length + " 个"
            : (live.length ? "未连接（" + ((st && st.error) || "尚未请求") + "）" : "还没配地址")
        }));
        live.forEach(function (u, i) {
          const tried = st && st.tried && st.tried.some(function (t) { return t.url === u; });
          statusBox.appendChild(U.el("div", {
            style: { paddingLeft: "12px", color: u === (st && st.activeUrl) ? "#8ef0c2" : (tried ? "#ff9fae" : "#66748f") },
            text: (i + 1) + ". " + u + (u === (st && st.activeUrl) ? "  ← 正在用" : "")
          }));
        });
        if ((c.discovered || []).length) {
          statusBox.appendChild(U.el("div", { text: "服务端上报：" + c.discovered.length + " 个（已并入候选）" }));
        }
      }
      renderStatus();

      const testBtn = U.el("button", { class: "tb-btn tb-btn-sm", text: "测试这个源的候选地址", style: { marginTop: "8px" } });
      testBtn.addEventListener("click", function () {
        testBtn.disabled = true;
        testBtn.textContent = "测试中…";
        U.clear(probeBox);
        BRIDGE.probeAll(s.key).then(function (rows) {
          U.clear(probeBox);
          if (!rows.length) probeBox.appendChild(U.el("div", { text: "没有候选地址可测" }));
          rows.forEach(function (r) {
            probeBox.appendChild(U.el("div", {
              style: { color: r.ok ? "#8ef0c2" : "#ff9fae" },
              text: (r.ok ? "✔ " : "✘ ") + r.url + "  " + r.ms + " ms" + (r.ok ? "" : "  " + (r.error || ""))
            }));
          });
          const ok = rows.filter(function (r) { return r.ok; }).length;
          probeBox.appendChild(U.el("div", { style: { marginTop: "4px", color: "#93a3c4" }, text: "可用 " + ok + " / " + rows.length }));
          testBtn.disabled = false;
          testBtn.textContent = "测试这个源的候选地址";
        });
      });

      form.appendChild(U.el("div", { class: "field" }, [
        U.el("label", { text: s.label + "地址", style: { fontSize: "14px", color: "#e8eefc" } })
      ]));
      form.appendChild(field("手动指定（留空 = 自动选择）", baseUrl,
        "例如 http://10.0.0.5:8600；填了就排在最前面先试"));
      form.appendChild(field("候选地址（每行一个，内网 IPv4 在前、IPv6 兜底）", urlsArea,
        "掉线时会并发竞速这些地址，谁先答应用谁；连上后还会用服务端上报的地址自动补充"));
      form.appendChild(U.el("div", { class: "field" }, [
        U.el("label", { text: "连接状态" }), statusBox, probeBox, testBtn
      ]));

      return {
        key: s.key,
        read: function () {
          c.baseUrl = baseUrl.value.trim();
          c.urls = urlsArea.value.split(/\r?\n/).map(function (x) { return x.trim(); }).filter(Boolean);
        },
        render: renderStatus
      };
    }

    const useCache = U.el("input", { type: "checkbox" }); useCache.checked = !!f.useBrowserCache;
    const netFallback = U.el("input", { type: "checkbox" }); netFallback.checked = !!f.networkFallback;
    const netTpl = input("text", f.networkTemplate);

    form.appendChild(field("默认刷新间隔（毫秒）", pollMs,
      "卡片刷新方式选「跟随全局」时用这个值。单张卡片可以在它的齿轮里改成固定间隔或「鼠标移上去才刷新」"));
    form.appendChild(U.el("div", { class: "row2" }, [field("网格间隙 px", gap), field("目标行数", rowsTarget)]));
    form.appendChild(U.el("div", { class: "row2" }, [field("最小格 px", minCell), field("最大格 px", maxCell)]));
    form.appendChild(U.el("div", { class: "field" }, [
      U.el("label", { style: { display: "flex", gap: "8px", alignItems: "center", marginBottom: "0" } }, [useCache, document.createTextNode("优先使用浏览器图标缓存（_favicon）")])
    ]));
    form.appendChild(U.el("div", { class: "field" }, [
      U.el("label", { style: { display: "flex", gap: "8px", alignItems: "center", marginBottom: "0" } }, [netFallback, document.createTextNode("缓存未命中时联网获取图标")])
    ]));
    form.appendChild(field("联网图标模板", netTpl, "{url} 会被替换成编码后的网址，{domain} 替换成域名"));

    /* 弹窗开着的时候连接状态要自己跟着变（每 800ms 刷一次就够，别为它加订阅泄漏） */
    const statusTimer = setInterval(function () {
      if (mask.hidden) return;
      srcEditors.forEach(function (e) { e.render(); });
    }, 800);

    openModal("设置", form, [
      btn("外观设置…", "", function () { openAppearance(); }),
      btn("清空所有卡片", "", function () {
        if (!confirm("清空页面上所有卡片并恢复默认网格？（建议先备份）")) return;
        CFG.reset().then(function () { location.reload(); });
      }),
      btn("取消", "", closeModal),
      btn("保存", "tb-btn-primary", function () {
        srcEditors.forEach(function (e) { e.read(); });
        CFG.data.bridge.pollMs = Math.max(1000, Number(pollMs.value) || 5000);
        CFG.data.grid.gap = Math.max(0, Number(gap.value) || 12);
        CFG.data.grid.minCell = Math.max(24, Number(minCell.value) || 42);
        CFG.data.grid.maxCell = Math.max(CFG.data.grid.minCell, Number(maxCell.value) || 86);
        CFG.data.grid.rowsTarget = Math.max(4, Number(rowsTarget.value) || 11);
        CFG.data.favicon.useBrowserCache = useCache.checked;
        CFG.data.favicon.networkFallback = netFallback.checked;
        CFG.data.favicon.networkTemplate = netTpl.value.trim();
        CFG.save().then(function () {
          applyGridVars();
          ICON.clear();
          BRIDGE.restart();
          updateAllCards(true);
          applyRefreshPlan();
          closeModal();
          U.toast("设置已保存");
        });
      })
    ], function () { clearInterval(statusTimer); });
  }

  /* ---------------- 添加卡片 / 卡片包 ---------------- */
  /* 内置轻量数据源（electron/lite.js）只能出 system / history 两个分支；
     其余卡片（磁盘、隧道、MCSM、硬件监控、健康…）要装 ProcWatch 后端才有数据。 */
  const LITE_OK_TYPES = { gauge: 1, trend: 1, host: 1 };
  const PROCWATCH_REPO = "https://github.com/HKFDBHZN/ProcWatch";

  function isLiteOnly() {
    const d = BRIDGE.dataOf(BRIDGE.primaryKey());
    return !!(d && d.source === "hitdeskards-lite");
  }

  function addCardOfType(def) {
    const size = def.defaultSize || [4, 4];
    const free = GRID.firstFree(size[0], size[1]);
    CFG.addCard({
      type: def.type, x: free.x, y: free.y, w: size[0], h: size[1],
      display: window.NT_DISPLAY || 0,
      config: CFG.clone(def.defaultConfig || {})
    });
    CFG.save();
    syncCards();
    closeModal();
    U.toast("已添加「" + def.name + "」");
    // 需要 ProcWatch 才有数据的卡片：现在只有内置轻量源，提醒去装后端
    if (!LITE_OK_TYPES[def.type] && isLiteOnly()) {
      setTimeout(function () {
        U.toast("「" + def.name + "」需要 ProcWatch 后端才有数据，下载见 " + PROCWATCH_REPO, "warn");
      }, 900);
    }
  }

  function openAddCard() {
    const body = U.el("div");
    const all = CARDS.list();
    const builtin = all.filter(function (d) { return !d.isPackCard; });
    const fromPacks = all.filter(function (d) { return d.isPackCard; });

    function group(title, defs, fromPack) {
      if (!defs.length) return;
      body.appendChild(U.el("div", { class: "pick-group-title" }, [
        document.createTextNode(title),
        U.el("span", { class: "pick-group-sub", text: defs.length + " 个" })
      ]));
      const list = U.el("div", { class: "cardpick" });
      defs.forEach(function (def) {
        const size = def.defaultSize || [4, 4];
        const b = U.el("button", { class: "cardpick-item" + (fromPack ? " from-pack" : "") }, [
          U.el("b", { text: (def.emoji ? def.emoji + " " : "") + def.name }),
          U.el("span", { text: (def.desc || "") + " · 默认 " + size[0] + "×" + size[1] })
        ]);
        b.addEventListener("click", function () { addCardOfType(def); });
        list.appendChild(b);
      });
      body.appendChild(list);
    }

    group("内置卡片", builtin, false);
    group("来自卡片包", fromPacks, true);
    if (!fromPacks.length) {
      body.appendChild(U.el("div", { class: "pick-hint",
        text: "还没有导入卡片包。别人写好的卡片可以是 JSON（点下面「导入卡片包」直接粘贴，立即生效），" +
              "也可以是 JS（放进 js/cards-custom.js 后到 edge://extensions 重新加载）。写法见 docs/CARD-AUTHORING.md。" }));
    }

    const nPacks = (CFG.data.packs || []).length;
    openModal("添加卡片", body, [
      btn("管理卡片包" + (nPacks ? "（" + nPacks + "）" : ""), "", function () { openManagePacks(); }),
      btn("导入卡片包", "tb-btn-primary", function () { openImportPack(); }),
      btn("关闭", "", closeModal)
    ]);
  }

  function downloadText(name, text) {
    const blob = new Blob([text], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    document.body.appendChild(link);
    link.click();
    setTimeout(function () { URL.revokeObjectURL(url); link.remove(); }, 1200);
  }

  /* ---------------- 个人页面备份 / 迁移 ---------------- */
  function openBackup(optTab) {
    var st = BACKUP.stats();
    var form = U.el("div");

    /* ---------- 1. 这份页面里有什么 ---------- */
    var sum = U.el("div", { class: "hint", style: { lineHeight: "1.7" } });
    sum.textContent = "卡片 " + st.cards + " 张（含快捷链接 " + st.links + " 条）" +
      " · 卡片包 " + st.packs + " 个（共 " + st.packCards + " 张自定义卡片）" +
      " · 外观 " + (st.themeMode === "light" ? "日间" : st.themeMode === "auto" ? "跟随系统" : "夜间") +
      " · 数据桥 " + st.bridge;
    form.appendChild(U.el("div", { class: "field" }, [
      U.el("label", { text: "当前页面内容" }),
      sum,
      U.el("div", { class: "hint", text: "备份包含：卡片布局与配置、快捷链接、卡片包、配色 / 背景 / 磨砂 / 液态玻璃、数据桥地址。" })
    ]));

    /* ---------- 2. 导出 ---------- */
    var nameIn = input("text", "");
    nameIn.placeholder = "my-newtab（留空用默认名）";
    var prev = U.el("textarea", { rows: "5", spellcheck: "false",
      style: { width: "100%", fontFamily: "var(--mono)", fontSize: "11px" } });
    var nameVal = function () { return (nameIn.value || "").trim(); };
    var refreshPrev = function () { prev.value = BACKUP.toText({ name: nameVal() }); };
    refreshPrev();
    nameIn.addEventListener("input", refreshPrev);

    form.appendChild(U.el("div", { class: "field" }, [
      U.el("label", { text: "导出个人页面" }),
      nameIn,
      U.el("div", { style: { display: "flex", gap: "8px", marginTop: "8px", flexWrap: "wrap" } }, [
        U.el("button", {
          class: "tb-btn tb-btn-primary tb-btn-sm", text: "下载 .json",
          onclick: function () {
            downloadText(BACKUP.fileName(nameVal()), BACKUP.toText({ name: nameVal() }));
            U.toast("已导出备份");
          }
        }),
        U.el("button", {
          class: "tb-btn tb-btn-sm", text: "复制 JSON",
          onclick: function () {
            if (navigator.clipboard && navigator.clipboard.writeText) {
              navigator.clipboard.writeText(BACKUP.toText({ name: nameVal() })).then(
                function () { U.toast("备份 JSON 已复制"); },
                function () { U.toast("复制失败，请手动选中", "bad"); });
            } else { prev.select(); document.execCommand("copy"); U.toast("备份 JSON 已复制"); }
          }
        }),
        U.el("button", {
          class: "tb-btn tb-btn-sm", text: "预览",
          onclick: function () { refreshPrev(); U.toast("已刷新预览"); }
        })
      ]),
      prev
    ]));

    /* ---------- 3. 导入 ---------- */
    var inArea = U.el("textarea", { rows: "5", spellcheck: "false",
      placeholder: "把备份 JSON 粘贴到这里，或者用下面的「从文件导入」",
      style: { width: "100%", fontFamily: "var(--mono)", fontSize: "11px" } });
    var fileIn = U.el("input", { type: "file", accept: ".json,application/json" });
    var msg = U.el("div", { class: "hint" });

    fileIn.addEventListener("change", function () {
      var f = fileIn.files && fileIn.files[0];
      if (!f) return;
      var fr = new FileReader();
      fr.onload = function () { inArea.value = String(fr.result || ""); msg.textContent = "已读入 " + f.name + "，点「导入」应用。"; };
      fr.onerror = function () { U.toast("读取文件失败", "bad"); };
      fr.readAsText(f);
    });

    function doImport(text) {
      var parsed;
      try { parsed = BACKUP.parse(text); }
      catch (e) { U.toast("导入失败：" + e.message, "bad"); return; }
      if (!confirm("导入会覆盖当前的布局、卡片、快捷链接和外观，确定？")) return;
      try {
        var res = BACKUP.apply(parsed);
        CFG.save();
        closeModal();
        U.toast("已导入：" + res.cards + " 张卡片 / " + res.packs + " 个卡片包");
        location.reload();
      } catch (e) { U.toast("导入失败：" + e.message, "bad"); }
    }

    form.appendChild(U.el("div", { class: "field" }, [
      U.el("label", { text: "导入个人页面" }),
      inArea,
      fileIn,
      U.el("div", { style: { display: "flex", gap: "8px", marginTop: "8px", flexWrap: "wrap" } }, [
        U.el("button", {
          class: "tb-btn tb-btn-primary tb-btn-sm", text: "导入",
          onclick: function () { doImport(inArea.value); }
        }),
        U.el("button", {
          class: "tb-btn tb-btn-sm", text: "清空",
          onclick: function () { inArea.value = ""; msg.textContent = ""; }
        })
      ]),
      msg
    ]));

    openModal("个人页面备份 / 迁移", form, [
      btn("关闭", "", closeModal)
    ]);
  }

  /* ---------------- 导入卡片包 ---------------- */
  function openImportPack() {
    const form = U.el("div");
    const ta = U.el("textarea", { rows: "11", spellcheck: "false",
      placeholder: '粘贴卡片包 JSON，例如：\n{\n  "spec": "newtab-card-pack/1",\n  "name": "我的卡片包",\n  "cards": [ { "type": "my-card", "name": "我的卡片", "widget": "value", ... } ]\n}' });
    const file = U.el("input", { type: "file", accept: ".json,application/json" });
    const msg = U.el("div", { class: "hint" });

    file.addEventListener("change", function () {
      const f = file.files && file.files[0];
      if (!f) return;
      const fr = new FileReader();
      fr.onload = function () {
        ta.value = String(fr.result || "");
        msg.style.color = "";
        msg.textContent = "已读入文件：" + f.name + "（" + f.size + " 字节）";
      };
      fr.readAsText(f, "utf-8");
    });

    form.appendChild(field("从文件导入（.json）", file));
    form.appendChild(field("或直接粘贴 JSON", ta, "支持完整卡片包，也支持单张卡片对象"));
    form.appendChild(msg);

    openModal("导入卡片包", form, [
      btn("填入示例", "", function () {
        ta.value = PACKS.exampleText();
        msg.style.color = "";
        msg.textContent = "已填入示例卡片包，点「导入」试试（里面 4 张卡片用的都是本机真实数据）。";
      }),
      btn("取消", "", closeModal),
      btn("导入", "tb-btn-primary", function () {
        const text = ta.value.trim();
        if (!text) { msg.style.color = "#ff9fae"; msg.textContent = "请先粘贴 JSON 或选择文件"; return; }
        const res = PACKS.importText(text);
        if (!res.ok) {
          msg.style.color = "#ff9fae";
          msg.textContent = res.error;
          return;
        }
        U.toast("已导入卡片包「" + res.pack.name + "」，共 " + res.types.length + " 张卡片");
        if (res.warns && res.warns.length) {
          /* 只是提醒（比如 params 写了但 widget 不用），不拦导入 */
          U.toast("提示：" + res.warns[0] + (res.warns.length > 1 ? " 等 " + res.warns.length + " 条" : ""), "warn");
        }
        openAddCard();
      })
    ]);
  }

  /* ---------------- 管理卡片包 ---------------- */
  function openManagePacks() {
    const body = U.el("div");
    const packs = CFG.data.packs || [];

    if (!packs.length) {
      body.appendChild(U.el("div", { class: "pick-hint", text: "还没有导入任何卡片包。" }));
    } else {
      const listEl = U.el("div", { class: "pack-list" });
      packs.forEach(function (p) {
        const types = p.types || [];
        const names = (p.cards || []).map(function (c) { return c.name || c.type; }).join("、");
        const used = (CFG.data.cards || []).filter(function (c) { return types.indexOf(c.type) >= 0; }).length;
        const del = U.el("button", { class: "tb-btn tb-btn-sm", text: "删除" });
        del.addEventListener("click", function () {
          if (!confirm("删除卡片包「" + p.name + "」？\n页面上正在使用它的 " + used + " 张卡片会一并移除。")) return;
          const res = PACKS.remove(p.id);
          if (!res.ok) { U.toast(res.error, "bad"); return; }
          syncCards();
          updateAllCards(true);
          U.toast("已删除卡片包「" + p.name + "」");
          openManagePacks();
        });
        listEl.appendChild(U.el("div", { class: "pack-item" }, [
          U.el("div", { class: "pack-main" }, [
            U.el("b", { text: p.name }),
            U.el("span", { text: (p.author ? "by " + p.author + " · " : "") + (p.cards || []).length +
              " 张卡片 · 页面上用了 " + used + " 张 · " + (p.importedAt || "").slice(0, 10) }),
            U.el("div", { class: "pack-cards", text: names })
          ]),
          del
        ]));
      });
      body.appendChild(listEl);
    }

    const tools = U.el("div", { class: "pack-tools" });
    const exp = U.el("button", { class: "tb-btn tb-btn-sm", text: "导出全部卡片包（JSON）" });
    exp.addEventListener("click", function () {
      if (!(CFG.data.packs || []).length) { U.toast("还没有卡片包可导出", "bad"); return; }
      downloadText("newtab-卡片包导出.json", PACKS.exportAll());
      U.toast("已导出");
    });
    const tpl = U.el("button", { class: "tb-btn tb-btn-sm", text: "生成 JS 卡片骨架" });
    tpl.addEventListener("click", function () {
      downloadText("my-card.js", PACKS.jsTemplate("my-card", "我的卡片", [4, 2]));
      U.toast("已生成骨架，放到 js/cards-custom.js 即可");
    });
    const jsdoc = U.el("button", { class: "tb-btn tb-btn-sm", text: "打开编写文档" });
    jsdoc.addEventListener("click", function () {
      window.open(chrome.runtime.getURL("docs/CARD-AUTHORING.md"), "_blank");
    });
    [exp, tpl, jsdoc].forEach(function (b) { tools.appendChild(b); });
    body.appendChild(tools);

    openModal("管理卡片包", body, [
      btn("导入卡片包", "tb-btn-primary", function () { openImportPack(); }),
      btn("返回添加卡片", "", function () { openAddCard(); }),
      btn("关闭", "", closeModal)
    ]);
  }

  /* ================================================================
     编辑模式 / 顶栏
     ================================================================ */
  function setEditing(on) {
    CFG.data.editor.editing = !!on;
    document.body.classList.toggle("editing", !!on);
    document.getElementById("editHint").hidden = !on;
    document.getElementById("btnEdit").classList.toggle("on", !!on);
    CFG.saveSoon();
    refreshEmptyGuide();
    /* 进编辑时把跑到屏幕外的卡片 / 堆叠拉回可见区域：
       桌面模式窗口是不滚动的，落在外面就既拖不动、标题栏的 × 也点不到。 */
    if (window.DESK && on && !window.__NT_SELFTEST && GRID.rescueOffscreen) {
      const n = GRID.rescueOffscreen();
      if (n) U.toast(n + " 张卡片原本在屏幕外，已挪回可见区域");
    }
    // 编辑态只影响个别绑定（如快捷图标的"编辑"入口），刷一遍绑定即可，不重建 DOM
    updateAllCards(true);
    // 编辑期间攒下的数据刷新在这里补上（见 boot 里的 busyRefresh）
    if (!on && typeof window.__NT_FLUSH_DATA === "function") window.__NT_FLUSH_DATA();
  }

  function applyGridVars() {
    const g = CFG.data.grid;
    document.documentElement.style.setProperty("--pad-x", (g.padX || 22) + "px");
    document.documentElement.style.setProperty("--pad-y", (g.padY || 74) + "px");
    document.documentElement.style.setProperty("--gap", (g.gap || 12) + "px");
  }

  /* 时钟每秒跑一次，但只有「分钟变了」才真去写 DOM。
     原先不管变没变每秒都写 textContent —— 透明窗口上这就是每秒一次重绘，
     肉眼看到的一下一下的闪，很大一部分来自这里。 */
  function tickClock() {
    const d = new Date();
    const pad = function (n) { return String(n).padStart(2, "0"); };
    setTextIfChanged(document.getElementById("clock"), pad(d.getHours()) + ":" + pad(d.getMinutes()));
    const wd = ["星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六"][d.getDay()];
    setTextIfChanged(document.getElementById("clockSub"), (d.getMonth() + 1) + " 月 " + d.getDate() + " 日 · " + wd);
  }

  /* 只有真的变了才写：文本 / class 的无效写入同样会触发重绘 */
  function setTextIfChanged(el, text) {
    if (el && el.textContent !== text) el.textContent = text;
  }

  let lastActiveUrl = "";

  /* 顶栏状态：两个源各报一句（只有真的在用的源才显示名号，免得空着也占一行） */
  function renderStatus(st) {
    const dot = document.getElementById("bridgeDot");
    const txt = document.getElementById("bridgeState");
    const banner = document.getElementById("banner");
    const chans = st.channels || {};
    const keys = st.keys && st.keys.length ? st.keys : ["server"];
    const parts = [], tips = [];
    let anyOk = false, anyFail = null;

    keys.forEach(function (k) {
      const c = chans[k] || {};
      const label = c.label || BRIDGE.labelOf(k);
      const cands = c.candidates || [];
      if (c.ok) {
        anyOk = true;
        const kind = /\[/.test(c.activeUrl || "") ? "IPv6" : "IPv4";
        parts.push(label + " " + (c.host || "?") + " · " + c.latency + " ms（" + kind + "）");
        tips.push(label + "：" + (c.activeUrl || ""));
      } else if (cands.length > 0) {
        parts.push(label + " 未连接");
        if (!anyFail && (c.failures || 0) >= 2) anyFail = { label: label, ch: c };
        tips.push(label + " 候选 " + cands.length + " 个，均不可达");
      } else {
        parts.push(label + " 未配置");
        tips.push(label + "：还没填地址");
      }
      cands.forEach(function (u) { tips.push("　" + u); });
    });

    const activeJoined = keys.map(function (k) { return (chans[k] || {}).activeUrl || ""; }).join("|");

    if (anyOk) {
      setClassIfChanged(dot, "brand-dot ok");
      setTextIfChanged(txt, "已连接 · " + parts.join("　|　"));
      if (!banner.hidden) banner.hidden = true;
      if (lastActiveUrl && lastActiveUrl !== activeJoined) remountStaticCards();
    } else if (anyFail) {
      setClassIfChanged(dot, "brand-dot bad");
      setTextIfChanged(txt, parts.join("　|　") + "　· " + (anyFail.ch.error || "接不上"));
      if (banner.hidden) banner.hidden = false;
      const tried = (anyFail.ch.tried || []).map(function (t) { return t.url + " → " + t.error; }).join("\n");
      setTextIfChanged(document.getElementById("bannerText"),
        "连不上" + anyFail.label + "上的 ProcWatch（" + ((anyFail.ch.candidates || [])[0] || "未配置地址") + " 等 " +
        (anyFail.ch.candidates || []).length + " 个候选地址都试过了）。" +
        (tried ? "尝试记录：" + tried + "。" : "") +
        "请确认那台机器上的 ProcWatch 正在运行，并在「设置 → " + anyFail.label + "地址」里填对地址（形如 http://那台机器:8600）。");
    } else {
      setClassIfChanged(dot, "brand-dot");
      setTextIfChanged(txt, parts.join("　|　"));
      if (!banner.hidden) banner.hidden = true;
    }

    const tip = tips.join("\n");
    if (txt.title !== tip) txt.title = tip;
    lastActiveUrl = activeJoined;
  }

  function setClassIfChanged(el, cls) {
    if (el && el.className !== cls) el.className = cls;
  }

  /* 快捷图标里的 {host} / {origin} 依赖当前桥地址：地址一变，刷一遍绑定即可 */
  function remountStaticCards() { updateAllCards(true); }

  /* ================================================================
     启动
     ================================================================ */
  function boot() {
    gridEl = document.getElementById("grid");
    GRID.init(gridEl, {
      /* 拖动 / 缩放手柄松手后：
         · 只是挪了位置  → 只刷这张卡的数据，**不重建 DOM**（重建会让它空一帧，看着像闪）
         · 尺寸真的变了  → 才重建这一张（趋势图这类画布要按新尺寸重新开画）
         以前是 updateAllCards(true)：整屏卡片全部重刷，等于整窗重绘一次。 */
      onCommit: function (card, orig) {
        if (!card || !card.id) return updateAllCards(true);
        const resized = !orig || orig.w !== card.w || orig.h !== card.h;
        if (resized) remountCard(card.id);
        else updateCard(card);
      },
      onResize: function () { updateAllCards(true); },
      onCardClick: function () { flushIfPending(); }
    });

    CFG.load().then(function () {
      /* 主题要在首帧之前落地：先补全结构再 apply，避免先画成深色再跳浅色 */
      THEME.ensure();
      THEME.apply();
      THEME.watchAuto();

      /* 存储写入失败（超配额等）统一上报，避免"已保存"假象 */
      CFG.onSaveFail(function () {
        U.toast("保存失败：存储空间不足，请压缩图片或精简数据", "bad");
      });

      applyGridVars();
      /* 桌面模式启动时一律回到「非编辑」：编辑态会让整窗吃鼠标（桌面图标点不动），
         上次退出时正好在编辑里的话不该把这个状态带到下次开机。
         --edit / ?edit=1 是截图调试用的强制入口。 */
      if (window.DESK) {
        CFG.data.editor.editing = /[?&]edit=1/.test(location.search);
      }
      document.body.classList.toggle("editing", !!CFG.data.editor.editing);
      document.getElementById("editHint").hidden = !CFG.data.editor.editing;
      document.getElementById("btnEdit").classList.toggle("on", !!CFG.data.editor.editing);

      // 先把导入的卡片包注册进卡片表，syncCards 才能挂载它们
      try {
        const n = PACKS.restoreAll();
        if (n) console.log("[cardpack] 已恢复 " + n + " 张卡片包卡片");
      } catch (e) {
        console.error("[cardpack] 恢复失败", e);
      }

      GRID.computeCell();
      syncCards();
      /* 启动时把跑到可见区域外的卡片/堆叠拉回来（换过分辨率、或早先版本留下的脏布局） */
      if (window.DESK && !window.__NT_SELFTEST && GRID.rescueOffscreen) GRID.rescueOffscreen();

      /* 定时轮询只「刷数据」，并且**编辑中 / 弹窗打开时一律不碰 DOM**：
         后台每 5 秒往卡片里写一次文本，会让正在拖的卡片顿一下、透明窗口闪一下
         （透明窗 + 背景模糊，每次内容变化都要重新合成整窗）。这期间只记脏标记，
         退出编辑再补刷一次。 */
      function busyRefresh() {
        return document.body.classList.contains("editing") || (mask && !mask.hidden);
      }
      var dataDirty = false;
      BRIDGE.onStatus(function (st) {
        if (busyRefresh()) { dataDirty = true; return; }
        renderStatus(st);
      });
      /* 某个源来了新数据 → 只刷看这个源的卡片，而且各按各的节奏（见 paintCard） */
      BRIDGE.onData(function (ev) {
        if (busyRefresh()) { dataDirty = true; return; }
        paintSource(ev && ev.key ? ev.key : BRIDGE.primaryKey());
      });
      window.__NT_FLUSH_DATA = function () {
        if (!dataDirty) return;
        dataDirty = false;
        var st = BRIDGE.aggregate ? BRIDGE.aggregate() : BRIDGE.status;
        if (st) renderStatus(st);
        updateAllCards(true);
      };
      BRIDGE.start();
      /* 卡片自己决定刷新节奏：算一遍每个源该多久刷一次（全删光就不再定时请求） */
      applyRefreshPlan();

      /* 鼠标扫到卡片上：hover 型卡片在这里才去拉数据。
         用事件委托，不给每张卡单独挂监听（卡片是动态增删的）。 */
      (function () {
        var hoveredId = "";
        gridEl.addEventListener("mouseover", function (ev) {
          var el = ev.target && ev.target.closest ? ev.target.closest(".card[data-card-id]") : null;
          var id = el ? el.dataset.cardId : "";
          if (id === hoveredId) return;
          hoveredId = id;
          if (!id) return;
          var card = CFG.card(id);
          if (card) onHoverCard(card);
        });
        gridEl.addEventListener("mouseleave", function () { hoveredId = ""; });
      })();

      /* 别的屏改了盘：只在「本屏卡片集合真的变了」时才重建（syncFromStore 内部比签名），
         以前这里是 location.reload()，拖一下就整屏白闪。 */
      if (window.DESK && window.DESK.onStoreChanged) {
        var reloadTimer = null;
        window.DESK.onStoreChanged(function () {
          if (window.__NT_SELFTEST) return;         // 自检期间不理
          clearTimeout(reloadTimer);
          reloadTimer = setTimeout(syncFromStore, 250);
        });
      }

      /* 又双击了一次启动器：单实例把新进程挡了，这里浮个提示说明「它已经在跑了」 */
      if (window.DESK && window.DESK.onDupLaunch) {
        window.DESK.onDupLaunch(function () {
          U.toast("监控台已经在运行了（托盘图标里找它）", "warn");
        });
      }

      /* 主进程的气泡：托盘诊断项（例如「测试打开浏览器」）、启动失败原因都走这里 */
      if (window.DESK && window.DESK.onToast) {
        window.DESK.onToast(function (m) {
          if (m && m.text) U.toast(m.text, m.kind || "info");
        });
      }

      tickClock();
      setInterval(tickClock, 1000);

      /* ---- 日/夜切换：左键切，右键开外观设置 ---- */
      var btnTheme = document.getElementById("btnTheme");
      var themeIco = document.getElementById("themeIco");
      function syncThemeIco(mode) {
        if (!themeIco) return;
        // 内联 SVG（不用 emoji）：夜间月亮 / 日间太阳
        themeIco.innerHTML = mode === "dark"
          ? '<path d="M20.5 14.2A8.6 8.6 0 0 1 9.8 3.5a8.6 8.6 0 1 0 10.7 10.7Z"/>'
          : '<circle cx="12" cy="12" r="4.1"/><path d="M12 2.6v2.2M12 19.2v2.2M2.6 12h2.2M19.2 12h2.2M5.4 5.4l1.6 1.6M17 17l1.6 1.6M18.6 5.4L17 7M7 17l-1.6 1.6"/>';
        if (btnTheme) btnTheme.title = (mode === "dark" ? "当前：夜间（点击切到日间）" : "当前：日间（点击切到夜间）") + "　右键：外观设置";
      }
      syncThemeIco(THEME.effective());
      THEME.onChange(syncThemeIco);
      if (btnTheme) {
        btnTheme.addEventListener("click", function (ev) {
          ev.preventDefault();
          THEME.toggle();
          U.toast(THEME.effective() === "light" ? "已切换到日间" : "已切换到夜间");
        });
        btnTheme.addEventListener("contextmenu", function (ev) {
          ev.preventDefault();
          openAppearance();
        });
      }
      var btnAppearance = document.getElementById("btnAppearance");
      if (btnAppearance) btnAppearance.addEventListener("click", function () { openAppearance(); });

      document.getElementById("btnRefresh").addEventListener("click", function () {
        BRIDGE.refreshAll().then(function () { updateAllCards(true); U.toast("已刷新"); });
      });
      document.getElementById("btnAdd").addEventListener("click", openAddCard);
      var elBackup = document.getElementById("btnBackup");
      if (elBackup) elBackup.addEventListener("click", function () { openBackup(); });
      document.getElementById("btnSettings").addEventListener("click", openSettings);
      document.getElementById("btnEdit").addEventListener("click", function () {
        setEditing(!document.body.classList.contains("editing"));
      });
      document.getElementById("btnDone").addEventListener("click", function () { setEditing(false); });
      document.getElementById("btnReset").addEventListener("click", function () {
        if (!confirm("清空页面上所有卡片并恢复默认网格？（建议先备份）")) return;
        CFG.reset().then(function () { location.reload(); });
      });

      var gAdd = document.getElementById("guideAdd");
      if (gAdd) gAdd.addEventListener("click", openAddCard);
      var gPack = document.getElementById("guidePack");
      if (gPack) gPack.addEventListener("click", openImportPack);
      var gSample = document.getElementById("guideSample");
      if (gSample) gSample.addEventListener("click", function () {
        openImportPack();
        var ta = document.querySelector("#modalBody textarea");
        if (ta) { ta.value = PACKS.exampleText(); ta.focus(); U.toast("示例卡片包已填入，点「导入」即可"); }
      });
      document.getElementById("bannerRetry").addEventListener("click", function () {
        BRIDGE.refreshAll().then(function (st) {
          updateAllCards(true);
          if (st && st.ok) U.toast("连接成功");
          else {
            const bad = (st && st.keys || []).map(function (k) {
              const c = (st.channels || {})[k] || {};
              return c.ok ? "" : (c.label || k) + "：" + (c.error || "未知错误");
            }).filter(Boolean);
            U.toast("仍然无法连接：" + (bad.join("；") || "未知错误"), "bad");
          }
        });
      });

      window.addEventListener("beforeunload", function () { CFG.save(); });

      /* 调试 / 自动化测试接口（也方便在控制台里手动操作） */
      window.NT = {
        syncCards: syncCards,
        updateAllCards: updateAllCards,
        addCardOfType: addCardOfType,
        openAddCard: openAddCard,
        openImportPack: openImportPack,
        openManagePacks: openManagePacks,
        openSettings: openSettings,
        setEditing: setEditing,
        openAppearance: openAppearance,
        openBackup: openBackup,
        BACKUP: BACKUP,
        THEME: THEME,
        /* 数据源 / 刷新节奏：给自检和排查用 */
        sourceOf: sourceOf,
        intervalOf: intervalOf,
        errorTextOf: errorTextOf,
        applyRefreshPlan: applyRefreshPlan,
        paintCard: paintCard,
        paintSource: paintSource,
        resetPaintGate: resetPaintGate,
        onHoverCard: onHoverCard,
        hoverCardById: function (id) { var c = CFG.card(id); if (c) onHoverCard(c); },
        dataOfCard: function (id) { var c = CFG.card(id); return c ? dataOf(c) : null; },
        /* 给回归测试用：完整复刻「保存卡片设置」的重挂载路径 */
        remountCardById: function (id) {
          var card = CFG.card(id);
          if (!card) return false;
          destroyCard(id);
          var el = gridEl.querySelector('[data-card-id="' + id + '"]');
          if (!el) return false;
          GRID.apply(card, el);
          mountCard(card, { el: el, title: el.querySelector(".card-title"), badge: el.querySelector(".card-badge"), body: el.querySelector(".card-body") });
          ICON.clear();
          updateCard(card);
          return true;
        },
        destroyCard: destroyCard,
        version: (function () { try { return chrome.runtime.getManifest().version; } catch (e) { return "dev"; } })()
      };
    });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
