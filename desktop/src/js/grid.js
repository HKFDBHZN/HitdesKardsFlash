/* grid.js —— 单元格网格：尺寸计算、卡片定位、拖动移动、拖动缩放、碰撞避让 */
(function () {
  "use strict";

  const GRID = {
    el: null,
    ghost: null,
    cell: 64,
    _drag: null,
    _hooks: {}
  };

  GRID.init = function (gridEl, hooks) {
    GRID.el = gridEl;
    GRID._hooks = hooks || {};
    GRID.ghost = U.el("div", { class: "drop-ghost", style: { display: "none" } });
    GRID.el.appendChild(GRID.ghost);

    window.addEventListener("resize", U.debounce(function () {
      GRID.layoutAll();
      // 分辨率 / 缩放变了，可见行数跟着变：可能又有卡片露到屏幕外面了
      if (GRID.rescueOffscreen) GRID.rescueOffscreen();
      if (GRID._hooks.onResize) GRID._hooks.onResize();
    }, 120));

    document.addEventListener("pointerdown", function (e) {
      if (!GRID._drag) return;
      if (e.target && GRID.el.contains(e.target)) return;
      GRID._cancel();
    });
    window.addEventListener("blur", function () { if (GRID._drag) GRID._cancel(); });
  };

  /* ---------------- 尺寸计算 ---------------- */
  /* 真实可用宽度：取 .grid-wrap 的内容盒宽度（已排除滚动条与内边距），
     比 window.innerWidth 精确，避免多算一个滚动条的宽度导致网格溢出。 */
  GRID.availableWidth = function () {
    const wrap = GRID.el && GRID.el.parentElement;
    if (!wrap) return window.innerWidth - (CFG.data.grid.padX || 22) * 2;
    const cs = getComputedStyle(wrap);
    const inner = wrap.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0);
    return inner > 80 ? inner : Math.max(80, window.innerWidth - (CFG.data.grid.padX || 22) * 2);
  };

  /* 真实可用高度：视口高度减去网格容器上方的偏移和上下内边距。
     和 GRID.maxRows() 用同一套口径 —— 之前一个用配置里的 padY、一个用视口，
     两边算出不同的行数，结果最下面永远空一格、卡片还塞不进去。 */
  GRID.availableHeight = function () {
    const wrap = GRID.el && GRID.el.parentElement;
    if (!wrap) return Math.max(120, window.innerHeight - 118);
    const cs = getComputedStyle(wrap);
    const top = Math.max(0, wrap.getBoundingClientRect().top);
    const padT = parseFloat(cs.paddingTop) || 0;
    const padB = parseFloat(cs.paddingBottom) || 0;
    const h = window.innerHeight - top - padT - padB;
    return h > 120 ? h : Math.max(120, window.innerHeight - 118);
  };

  GRID.computeCell = function () {
    const g = CFG.data.grid;
    const cols = g.cols || 24;
    const gap = g.gap || 12;
    const availW = GRID.availableWidth();
    const byW = Math.floor((availW - (cols - 1) * gap) / cols);

    /* 高度这边不再用「假定 11 行」的老公式，而是拿真实可用高度反推：
       先按宽度算出的格子估个行数，再把高度均分给这几行。
       这样最后一行能真正用上，不会在屏幕最下面留一条空带。 */
    const availH = GRID.availableHeight();
    const guess = Math.max(g.minCell || 42, Math.min(byW, g.maxCell || 86));
    const rows = Math.max(3, Math.round(availH / (guess + gap)));
    const byH = Math.floor((availH - (rows - 1) * gap) / rows);

    let cell = Math.min(byW, byH);
    cell = Math.max(g.minCell || 42, Math.min(cell, g.maxCell || 86));

    /* 剩下的零头（除不尽的那几十像素）摊到行间距里，最多每个间距加 8px。
       不摊的话屏幕最下面永远空着一条，看着就像"少了一行"。 */
    let gapEff = gap;
    const used = rows * cell + (rows - 1) * gap;
    const slack = availH - used;
    if (rows > 1 && slack > 2) gapEff = gap + Math.min(8, Math.floor(slack / (rows - 1)));

    GRID.cell = cell;
    GRID.gap = gapEff;
    GRID.rows = rows;
    GRID.el.style.setProperty("--cell", cell + "px");
    GRID.el.style.setProperty("--cols", String(cols));
    GRID.el.style.setProperty("--gap", gapEff + "px");
    /* 显式告诉网格"一共要几行"：不写的话网格高度只到有卡片的那一行为止，
       最后那一行就永远不是可落位的区域。 */
    GRID.el.style.setProperty("--rows", String(rows));
    return cell;
  };

  GRID.layoutAll = function () {
    GRID.computeCell();
    const cards = CFG.data.cards || [];
    for (let i = 0; i < cards.length; i++) {
      const el = GRID.el.querySelector('[data-card-id="' + cards[i].id + '"]');
      if (el) GRID.apply(cards[i], el);
    }
  };

  GRID.apply = function (card, el) {
    el.style.setProperty("--gx", String(Math.max(0, card.x) + 1));
    el.style.setProperty("--gy", String(Math.max(0, card.y) + 1));
    el.style.setProperty("--gw", String(Math.max(1, card.w)));
    el.style.setProperty("--gh", String(Math.max(1, card.h)));
  };

  /* ---------------- 坐标换算 ----------------
     间距不只是配置里的 gap：为了让网格正好铺满可用高度（不在屏幕最下面留一条空带），
     computeCell 会算出「实际间距」放到 GRID.gap 里，所有坐标换算都用它。 */
  GRID.gap = 12;
  GRID.rows = 0;
  function step() { return GRID.cell + (GRID.gap || 12); }

  /* 轨道原点：正常情况下等于网格元素的 padding-box 左上角。
     这里再做一次防御性校正 —— 万一将来 CSS 又给列加了居中/额外偏移，
     仍能算对，不至于再次出现鼠标错位。 */
  GRID.origin = function () {
    const r = GRID.el.getBoundingClientRect();
    const cs = getComputedStyle(GRID.el);
    const padL = parseFloat(cs.paddingLeft) || 0;
    const padT = parseFloat(cs.paddingTop) || 0;
    const contentW = r.width - padL - (parseFloat(cs.paddingRight) || 0);
    const tracksW = (CFG.data.grid.cols || 24) * GRID.cell + ((CFG.data.grid.cols || 24) - 1) * (GRID.gap || 12);
    const leftover = contentW - tracksW;
    let shiftX = 0;
    const jc = cs.justifyContent;
    if (leftover > 0.5 && (jc === "center" || jc === "end" || jc === "right")) {
      shiftX = jc === "center" ? leftover / 2 : leftover;
    }
    return { left: r.left + padL + shiftX, top: r.top + padT };
  };

  GRID.clientToCell = function (clientX, clientY) {
    const o = GRID.origin();
    const s = step();
    return {
      x: Math.floor((clientX - o.left) / s),
      y: Math.floor((clientY - o.top) / s)
    };
  };

  GRID.isDragging = function () { return !!GRID._drag; };

  /* 目标格 → 网格元素内的像素矩形。
     网格元素宽度已收紧为轨道总宽，所以 left/top 可以直接当作相对 padding-box 的偏移。 */
  function cellToPx(x, y, w, h) {
    const s = step();
    const gap = GRID.gap || 12;
    const cs = getComputedStyle(GRID.el);
    return {
      left: (parseFloat(cs.paddingLeft) || 0) + x * s,
      top: (parseFloat(cs.paddingTop) || 0) + y * s,
      width: w * GRID.cell + (w - 1) * gap,
      height: h * GRID.cell + (h - 1) * gap
    };
  }

  function showGhost(x, y, w, h) {
    const p = cellToPx(x, y, w, h);
    const st = GRID.ghost.style;
    st.display = "block";
    st.left = p.left + "px";
    st.top = p.top + "px";
    st.width = p.width + "px";
    st.height = p.height + "px";
  }
  function hideGhost() { GRID.ghost.style.display = "none"; }

  /* ---------------- 碰撞 ---------------- */
  function overlaps(a, b) {
    return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  }

  /* 多屏：每个窗口只管自己这块屏的卡片（卡片带 display 字段，默认 0 = 主屏）。
     碰撞检测按屏隔离，副屏的卡片不会把主屏的布局挤开。 */
  function onMyDisplay(c) {
    return (c.display || 0) === (window.NT_DISPLAY || 0);
  }
  GRID.onMyDisplay = onMyDisplay;

  GRID.collides = function (ignoreId, x, y, w, h) {
    const probe = { x: x, y: y, w: w, h: h };
    const cards = CFG.data.cards || [];
    // 堆叠：同一组的成员本来就重叠，组内不算碰撞；对别的组只按一个矩形算一次
    const ignored = CFG.card(ignoreId);
    const ignoreStack = ignored && ignored.stack;
    const seenStack = {};
    for (let i = 0; i < cards.length; i++) {
      const c = cards[i];
      if (c.id === ignoreId) continue;
      if (!onMyDisplay(c)) continue;
      if (c.stack) {
        if (c.stack === ignoreStack) continue;
        if (seenStack[c.stack]) continue;
        seenStack[c.stack] = 1;
      }
      if (overlaps(probe, { x: c.x, y: c.y, w: c.w, h: c.h })) return true;
    }
    return false;
  };

  /* ---------------- 可见区域（防止卡片/堆叠掉到屏幕外面够不着） ----------------
     桌面模式里 body 是 overflow:hidden 的，卡片一旦被放到可见区域以外就再也拖不回来、
     连标题栏上的 × 都点不到。所以这里算一下屏幕内最多能放几行，
     所有落位都按它夹一遍；窗口模式可以滚动，不做这个限制。 */
  GRID.onScreenOnly = function () {
    try {
      return getComputedStyle(document.body).overflowY === "hidden";
    } catch (e) {
      return false;
    }
  };

  GRID.maxRows = function () {
    const gap = GRID.gap || 12;
    const avail = GRID.availableHeight();
    const s = GRID.cell + gap;
    let rows = Math.max(1, Math.floor((avail + gap) / s));
    // floor 可能因为浮点/取整多算一行，再按像素验一次，宁少不多
    while (rows > 1 && rows * GRID.cell + (rows - 1) * gap > avail + 0.5) rows--;
    return rows;
  };

  /* 把矩形夹进可见网格（原地修改，返回是否改动过） */
  function fitRect(o) {
    const cols = CFG.data.grid.cols || 24;
    const rows = GRID.onScreenOnly() ? GRID.maxRows() : 999;
    let changed = false;
    const lim = (k, max) => {
      if (o[k] > max) { o[k] = max; changed = true; }
      if (o[k] < 1 && k === "h") { o[k] = 1; changed = true; }
      if (o[k] < 1 && k === "w") { o[k] = 1; changed = true; }
    };
    lim("w", cols);
    lim("h", rows);
    if (o.x < 0) { o.x = 0; changed = true; }
    if (o.y < 0) { o.y = 0; changed = true; }
    if (o.x + o.w > cols) { o.x = Math.max(0, cols - o.w); changed = true; }
    if (o.y + o.h > rows) { o.y = Math.max(0, rows - o.h); changed = true; }
    return changed;
  }

  /* 启动 / 换分辨率 / 进编辑时扫一遍，把跑到屏幕外的卡片和堆叠拉回来。
     返回被修正的个数（调用方可以顺便弹个提示）。 */
  GRID.rescueOffscreen = function () {
    if (!GRID.onScreenOnly()) return 0;
    let fixed = 0;
    /* 只夹坐标还不够：把一个卡片往下压回来可能正好压在别的卡上。
       所以夹完之后再交给 nearestFree 找个真正空着的位置。 */
    function place(o, ignoreId) {
      if (!fitRect(o)) return false;
      const free = GRID.nearestFree(ignoreId, o.x, o.y, o.w, o.h);
      if (free) { o.x = free.x; o.y = free.y; }
      return true;
    }
    (CFG.data.cards || []).forEach(function (c) {
      if (onMyDisplay(c) && place(c, c.id)) fixed++;
    });
    (CFG.data.stacks || []).forEach(function (s) {
      if ((s.display || 0) !== (window.NT_DISPLAY || 0)) return;
      const members = window.STACKS ? STACKS.members(s) : [];
      const ignoreId = members.length ? members[0].id : null;
      if (place(s, ignoreId)) fixed++;
    });
    if (fixed) {
      CFG.saveSoon();
      GRID.layoutAll();
      if (window.STACKS) { STACKS.syncAll(); STACKS.applyRectAll && STACKS.applyRectAll(); }
    }
    return fixed;
  };

  /* 从期望位置向外螺旋寻找最近的空位 */
  GRID.nearestFree = function (ignoreId, x, y, w, h) {
    x = Math.max(0, x); y = Math.max(0, y);
    const rows = GRID.onScreenOnly() ? GRID.maxRows() : 999;
    const cols = CFG.data.grid.cols || 24;
    if (!GRID.collides(ignoreId, x, y, w, h)) return { x: x, y: y };
    for (let r = 1; r <= 60; r++) {
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
          const nx = Math.max(0, x + dx), ny = Math.max(0, y + dy);
          if (nx + w > cols) continue;
          if (ny + h > rows) continue;        // 别把卡片塞到屏幕外面
          if (!GRID.collides(ignoreId, nx, ny, w, h)) return { x: nx, y: ny };
        }
      }
    }
    return null;
  };

  /* 新卡片找第一个空位（逐行扫描，限制在可见区域里） */
  GRID.firstFree = function (w, h) {
    const rows = GRID.onScreenOnly() ? GRID.maxRows() : 60;
    const cols = CFG.data.grid.cols || 24;
    for (let y = 0; y + h <= rows && y < 60; y++) {
      for (let x = 0; x + w <= cols; x++) {
        if (!GRID.collides(null, x, y, w, h)) return { x: x, y: y };
      }
    }
    return { x: 0, y: 0 };
  };

  /* ---------------- 交互绑定 ---------------- */
  GRID.attach = function (card, el) {
    ["se", "sw", "e", "s"].forEach(function (k) {
      const h = U.el("div", { class: "rz rz-" + k });
      h.dataset.handle = k;
      el.appendChild(h);
    });
    el.addEventListener("pointerdown", onPointerDown);
  };

  function isInteractive(t) {
    if (!t) return false;
    const tag = (t.tagName || "").toLowerCase();
    if (tag === "button" || tag === "input" || tag === "select" || tag === "textarea") return true;
    if (t.closest && (t.closest("button") || t.closest(".card-tools"))) return true;
    return false;
  }

  function onPointerDown(e) {
    if (!document.body.classList.contains("editing")) return;
    if (e.button !== 0) return;
    const el = e.currentTarget;
    const id = el.dataset.cardId;
    const card = CFG.card(id);
    if (!card) return;

    const handle = e.target.dataset && e.target.dataset.handle;
    const start = GRID.clientToCell(e.clientX, e.clientY);

    if (isInteractive(e.target) && !handle) return;

    GRID._drag = {
      id: id, mode: handle ? "resize" : "move", handle: handle || null,
      startCell: start, orig: { x: card.x, y: card.y, w: card.w, h: card.h },
      moved: false, el: el
    };
    el.classList.add("is-dragging");
    el.classList.add("is-active");
    /* 拖动期间让卡片自己跟着光标走：用 transform（合成器搬运，浏览器不重新算网格布局），
       松手时才写 --gx/--gy。两者最终落在同一像素位置，所以松手不会“跳”一下，
       也就不会因为整张网格重新流式布局而重绘整个窗口。 */
    el.style.transform = "translate(0px, 0px)";
    // 监听挂在 window 上：指针移出卡片、移出窗口都不会丢失后续事件，
    // 避免拖到一半断开导致卡片停在错误位置（鼠标错位的另一来源）。
    try { el.setPointerCapture(e.pointerId); } catch (err) {}
    window.addEventListener("pointermove", onPointerMove, true);
    window.addEventListener("pointerup", onPointerUp, true);
    window.addEventListener("pointercancel", onPointerUp, true);
    window.addEventListener("blur", onPointerUp, true);
    document.body.classList.add("is-dragging");
    e.preventDefault();
    e.stopPropagation();
  }

  function computeTarget(d) {
    const cur = GRID.clientToCell(d._lastX, d._lastY);
    const dx = cur.x - d.startCell.x;
    const dy = cur.y - d.startCell.y;
    const o = d.orig;
    let nx = o.x, ny = o.y, nw = o.w, nh = o.h;
    const cols = CFG.data.grid.cols || 24;
    const rows = GRID.onScreenOnly() ? GRID.maxRows() : 999;
    if (d.mode === "move") {
      nx = Math.max(0, o.x + dx);
      ny = Math.max(0, o.y + dy);
      // 不许拖出可见区域：否则松手后卡片就沉到屏幕外面，再也点不到
      nx = Math.min(nx, Math.max(0, cols - o.w));
      ny = Math.min(ny, Math.max(0, rows - o.h));
    } else {
      const h = d.handle;
      if (h === "se") { nw = o.w + dx; nh = o.h + dy; }
      else if (h === "e") { nw = o.w + dx; }
      else if (h === "s") { nh = o.h + dy; }
      else if (h === "sw") { nw = o.w - dx; nh = o.h + dy; nx = o.x + dx; }
      nw = Math.max(1, nw); nh = Math.max(1, nh);
      nx = Math.max(0, nx);
      if (nx + nw > cols) nw = cols - nx;
      // 高度同样不许拉出可见区域
      if (GRID.onScreenOnly() && ny + nh > rows) nh = Math.max(1, rows - ny);
    }
    return { x: nx, y: ny, w: Math.max(1, nw), h: Math.max(1, nh) };
  }

  function onPointerMove(e) {
    const d = GRID._drag;
    if (!d) return;
    d._lastX = e.clientX; d._lastY = e.clientY;
    const t = computeTarget(d);
    d.preview = t;
    d.moved = true;
    showGhost(t.x, t.y, t.w, t.h);
    if (d.mode === "move") {
      // 整格对齐：卡片跟着光标挪整格，松手写的格子和这里填的像素是同一个位置
      const s = step();
      d.el.style.transform = "translate(" + ((t.x - d.orig.x) * s) + "px, " + ((t.y - d.orig.y) * s) + "px)";
    }
    e.preventDefault();
  }

  function detach() {
    window.removeEventListener("pointermove", onPointerMove, true);
    window.removeEventListener("pointerup", onPointerUp, true);
    window.removeEventListener("pointercancel", onPointerUp, true);
    window.removeEventListener("blur", onPointerUp, true);
  }

  function onPointerUp(e) {
    const d = GRID._drag;
    if (!d) return;
    const el = d.el;
    detach();
    el.classList.remove("is-dragging");
    el.classList.remove("is-active");
    el.style.transition = "none";
    el.style.transform = "";
    requestAnimationFrame(function () { el.style.transition = ""; });
    document.body.classList.remove("is-dragging");
    hideGhost();
    GRID._drag = null;

    if (!d.moved) {
      if (GRID._hooks.onCardClick) GRID._hooks.onCardClick(d.id);
      return;
    }
    const t = d.preview || d.orig;
    const free = GRID.nearestFree(d.id, t.x, t.y, t.w, t.h);
    if (!free) {
      U.toast("没有足够的空间放下这张卡片", "bad");
      GRID.apply(CFG.card(d.id), el);
      return;
    }
    const card = CFG.card(d.id);
    // 落位再夹一次：螺旋搜索可能把位子找到可视区域边上，尺寸也得跟着收
    const rect = { x: free.x, y: free.y, w: t.w, h: t.h };
    fitRect(rect);
    // 堆叠成员：拖的其实是整组，写回堆叠矩形再镜像给所有成员
    const st = window.STACKS ? STACKS.of(card) : null;
    if (st) {
      st.x = rect.x; st.y = rect.y; st.w = rect.w; st.h = rect.h;
      STACKS.applyRect(st);
      CFG.saveSoon();
      if (GRID._hooks.onCommit) GRID._hooks.onCommit(card, d.orig);
      return;
    }
    card.x = rect.x; card.y = rect.y; card.w = rect.w; card.h = rect.h;
    GRID.apply(card, el);
    CFG.saveSoon();
    if (GRID._hooks.onCommit) GRID._hooks.onCommit(card, d.orig);
  }

  GRID._cancel = function () {
    const d = GRID._drag;
    if (!d) return;
    const el = d.el;
    detach();
    el.classList.remove("is-dragging");
    el.classList.remove("is-active");
    el.style.transition = "none";
    el.style.transform = "";
    requestAnimationFrame(function () { el.style.transition = ""; });
    document.body.classList.remove("is-dragging");
    hideGhost();
    GRID._drag = null;
    const card = CFG.card(d.id);
    if (card) GRID.apply(card, el);
  };

  window.GRID = GRID;
})();
