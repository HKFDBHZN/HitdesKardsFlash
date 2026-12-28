/* stack.js —— 堆叠：同一块网格区域里摞多张卡片，滚轮 / 指示点切换显示
   ==================================================================
   为什么能这么省事：卡片定位是纯 CSS Grid（grid-column: var(--gx) / span var(--gw)），
   所以 N 张卡只要拿同一组 --gx/--gy/--gw/--gh，天然就叠在同一格里，
   不需要新容器、不需要改布局引擎。

   数据形状（存在 CFG.data.stacks）：
     { id, name, x, y, w, h, active, members: [cardId, ...] }
   成员卡片的 x/y/w/h 永远镜像堆叠矩形（applyRect 负责同步），
   这样网格、拖拽、碰撞、备份都不用知道堆叠的存在。

   契约：
     · 一个堆叠任何时刻只有一张卡可见（其余 .stack-hidden，不可点）
     · 滚轮在卡片上 → 切换；指针在卡片外 → 页面正常滚动
     · 编辑模式下拖 / 缩当前卡 → 整组跟着走（见 grid.js onPointerUp）
   ================================================================== */
(function () {
  "use strict";

  const SWITCH_THRESHOLD = 40;   // 滚轮累计多少像素算一格（触控板要累加，鼠标一格是 100）
  const ANIM_MS = 220;

  const STACKS = { _acc: Object.create(null) };

  function conf() { return window.CFG && CFG.data ? CFG.data : null; }
  function gridEl() { return document.getElementById("grid"); }
  function elOf(id) {
    const g = gridEl();
    return g ? g.querySelector('[data-card-id="' + id + '"]') : null;
  }

  /* ---------- 查询 ---------- */
  STACKS.list = function () {
    const d = conf();
    if (!d) return [];
    if (!Array.isArray(d.stacks)) d.stacks = [];
    return d.stacks;
  };

  STACKS.get = function (id) {
    if (!id) return null;
    return STACKS.list().filter(function (s) { return s.id === id; })[0] || null;
  };

  STACKS.of = function (card) { return card ? STACKS.get(card.stack) : null; };

  /* 成员卡片对象，按 members 里记录的顺序；已被删掉的自动跳过 */
  STACKS.members = function (st) {
    if (!st) return [];
    const out = [];
    (st.members || []).forEach(function (id) {
      const c = CFG.card(id);
      if (c) out.push(c);
    });
    return out;
  };

  STACKS.count = function (st) { return STACKS.members(st).length; };

  /* ---------- 矩形同步 ---------- */
  /* 堆叠矩形 → 所有成员的 x/y/w/h → 各自 DOM */
  function applyRect(st) {
    STACKS.members(st).forEach(function (c) {
      c.x = st.x; c.y = st.y; c.w = st.w; c.h = st.h;
      const el = elOf(c.id);
      if (el) GRID.apply(c, el);
    });
  }
  STACKS.applyRect = applyRect;

  /* ---------- 显示 / 动画 ---------- */
  /* 每次动一张卡的可见性就把它身上的「动画版本号」加一，旧定时器醒来发现号变了就不干活。
     不加这个会撞出这种事故（用户报的「堆叠里快速滚轮，卡片消失」）：
       A 是当前卡 → 滚一下 → A 排了个「220ms 后隐藏」的定时器 → 220ms 内又滚回 A
       （A 重新上屏）；旧定时器到点照样执行 → 把正在显示的 A 藏了 → 卡片凭空消失。
     滚得越快、成员越少，越容易命中。 */
  function bump(el) {
    el.__stAnim = (el.__stAnim || 0) + 1;
    return el.__stAnim;
  }

  function setVisible(el, on) {
    bump(el);
    el.classList.remove("stack-anim-in", "stack-anim-out");
    el.classList.toggle("stack-hidden", !on);
    el.classList.toggle("stack-active", on);
    el.setAttribute("aria-hidden", on ? "false" : "true");
  }

  function animateIn(el, dir) {
    const token = bump(el);
    el.classList.remove("stack-hidden");
    el.classList.add("stack-active");
    el.style.setProperty("--st-dir", dir >= 0 ? "1" : "-1");
    el.classList.remove("stack-anim-out", "stack-anim-in");
    void el.offsetWidth;              // 强制回流，重启动画
    el.classList.add("stack-anim-in");
    setTimeout(function () {
      if (el.__stAnim !== token) return;
      el.classList.remove("stack-anim-in");
    }, ANIM_MS + 60);
  }

  function animateOut(el, dir) {
    const token = bump(el);
    el.style.setProperty("--st-dir", dir >= 0 ? "1" : "-1");
    el.classList.add("stack-anim-out");
    setTimeout(function () {
      /* 版本号变了 = 这期间它又被切回来/被 syncAll 重新摆过，收尾交给后来那一步 */
      if (el.__stAnim !== token) return;
      el.classList.remove("stack-anim-out");
      el.classList.remove("stack-active");
      el.classList.add("stack-hidden");
    }, ANIM_MS);
  }

  /* ---------- 指示点 ---------- */
  function decorate(el, st, mem) {
    let dots = el.querySelector(".stack-dots");
    if (mem.length < 2) {
      if (dots) dots.remove();
      return;
    }
    if (!dots) {
      dots = U.el("div", { class: "stack-dots" });
      el.appendChild(dots);
    }
    if (dots.dataset.n !== String(mem.length) || dots.dataset.active !== String(st.active)) {
      dots.dataset.n = String(mem.length);
      dots.dataset.active = String(st.active);
      U.clear(dots);
      mem.forEach(function (_c, i) {
        const b = U.el("button", {
          class: "stack-dot" + (i === st.active ? " on" : ""),
          title: (i + 1) + " / " + mem.length,
          type: "button"
        });
        b.addEventListener("pointerdown", function (e) { e.stopPropagation(); });
        b.addEventListener("click", function (e) {
          e.stopPropagation();
          if (i !== st.active) STACKS.activate(st.id, i, i > st.active ? 1 : -1);
        });
        dots.appendChild(b);
      });
    }
  }

  /* ---------- 切换 ---------- */
  STACKS.activate = function (stackId, index, dir) {
    const st = STACKS.get(stackId);
    if (!st) return false;
    const mem = STACKS.members(st);
    if (!mem.length) return false;
    const n = mem.length;
    let idx = ((index % n) + n) % n;
    const from = st.active == null ? 0 : st.active;
    if (idx === from && mem.length > 1) return false;
    const d = dir == null ? (idx > from ? 1 : -1) : (dir >= 0 ? 1 : -1);

    const prevEl = elOf(mem[from] && mem[from].id);
    const nextEl = elOf(mem[idx] && mem[idx].id);
    if (prevEl && prevEl !== nextEl) animateOut(prevEl, d);
    if (nextEl) animateIn(nextEl, d);

    st.active = idx;
    mem.forEach(function (c, i) {
      const el = elOf(c.id);
      if (el && i !== idx && el !== prevEl) setVisible(el, false);
    });
    /* 收尾保险：当前这张卡任何情况下都不许处于隐藏态
       （动画定时器各自带了版本号防护，这里是最后一道网） */
    if (nextEl && nextEl.classList.contains("stack-hidden")) setVisible(nextEl, true);
    // 指示点跟着换
    mem.forEach(function (c) {
      const el = elOf(c.id);
      if (!el) return;
      const dots = el.querySelector(".stack-dots");
      if (!dots) return;
      dots.dataset.active = "";
      decorate(el, st, mem);
    });

    CFG.saveSoon();
    return true;
  };

  STACKS.cycle = function (stackId, dir) {
    const st = STACKS.get(stackId);
    if (!st) return false;
    const n = STACKS.count(st);
    if (n < 2) return false;
    return STACKS.activate(st.id, (st.active || 0) + (dir >= 0 ? 1 : -1), dir);
  };

  STACKS.activeCard = function (st) {
    const mem = STACKS.members(st);
    return mem[st.active || 0] || null;
  };

  /* ---------- 增删 ---------- */
  STACKS.create = function (card) {
    const st = {
      id: CFG.newStackId(),
      name: "堆叠 " + (STACKS.list().length + 1),
      x: card.x, y: card.y, w: card.w, h: card.h,
      display: card.display || 0,      // 堆叠跟着屏幕走：多屏时成员不许跨屏
      active: 0,
      members: []
    };
    STACKS.list().push(st);
    STACKS.join(card, st.id);
    return st;
  };

  STACKS.join = function (card, stackId) {
    const st = STACKS.get(stackId);
    if (!st || !card) return false;
    STACKS.leave(card, true);                 // 先从原堆叠里摘出来（不落盘）
    st.members = st.members || [];
    if (st.members.indexOf(card.id) < 0) st.members.push(card.id);
    card.stack = st.id;
    if (st.members.length === 1) {
      // 只有自己一个人时，用卡片自己的矩形当堆叠矩形
      st.x = card.x; st.y = card.y; st.w = card.w; st.h = card.h;
      st.display = card.display || 0;
    } else {
      card.x = st.x; card.y = st.y; card.w = st.w; card.h = st.h;
      card.display = st.display || 0;   // 后来者跟组走，保证一堆卡片在同一块屏
    }
    st.active = st.members.indexOf(card.id);
    STACKS.syncAll();
    CFG.saveSoon();
    return true;
  };

  /* silent=true 时不动 DOM、不落盘（给 join 内部用） */
  STACKS.leave = function (card, silent) {
    if (!card || !card.stack) return false;
    const st = STACKS.get(card.stack);
    card.stack = null;
    if (st) {
      st.members = (st.members || []).filter(function (id) { return id !== card.id; });
      if (st.active >= st.members.length) st.active = 0;
      if (st.members.length === 1) {
        // 只剩一张就没必要留个堆叠壳子了
        const last = CFG.card(st.members[0]);
        if (last) {
          last.x = st.x; last.y = st.y; last.w = st.w; last.h = st.h;
          last.stack = null;
          const el = elOf(last.id);
          if (el && !silent) { GRID.apply(last, el); setVisible(el, true); }
        }
        CFG.data.stacks = STACKS.list().filter(function (s) { return s.id !== st.id; });
      } else if (st.members.length === 0) {
        CFG.data.stacks = STACKS.list().filter(function (s) { return s.id !== st.id; });
      }
    }
    if (!silent) { STACKS.syncAll(); CFG.saveSoon(); }
    return true;
  };

  STACKS.dissolve = function (stackId) {
    const st = STACKS.get(stackId);
    if (!st) return false;
    STACKS.members(st).forEach(function (c) {
      c.stack = null;
      const el = elOf(c.id);
      if (el) {
        setVisible(el, true);
        const dots = el.querySelector(".stack-dots");
        if (dots) dots.remove();
        el.classList.remove("stack-member");
      }
    });
    CFG.data.stacks = STACKS.list().filter(function (s) { return s.id !== stackId; });
    STACKS.syncAll();
    CFG.saveSoon();
    return true;
  };

  /* ---------- 全量同步（syncCards / 布局变化后调用） ---------- */
  STACKS.syncAll = function () {
    const list = STACKS.list().slice();
    const alive = {};
    list.forEach(function (st) {
      const mem = STACKS.members(st);
      if (mem.length === 0) {
        CFG.data.stacks = STACKS.list().filter(function (s) { return s.id !== st.id; });
        return;
      }
      if (st.active == null || st.active >= mem.length || st.active < 0) st.active = 0;
      applyRect(st);
      mem.forEach(function (c, i) {
        alive[c.id] = true;
        const el = elOf(c.id);
        if (!el) return;
        el.classList.add("stack-member");
        setVisible(el, i === st.active);
        decorate(el, st, mem);
      });
    });
    // 不在任何堆叠里的卡片：清掉残留样式
    const g = gridEl();
    if (g) {
      U.$$(".card", g).forEach(function (el) {
        const id = el.dataset.cardId;
        if (alive[id]) return;
        if (el.classList.contains("stack-hidden")) setVisible(el, true);
        el.classList.remove("stack-member", "stack-active", "stack-anim-in", "stack-anim-out");
        const dots = el.querySelector(".stack-dots");
        if (dots) dots.remove();
      });
    }
  };

  /* ---------- 滚轮 ---------- */
  STACKS.attach = function (card, el) {
    el.addEventListener("wheel", function (e) {
      const st = STACKS.of(card);
      if (!st) return;
      if (STACKS.count(st) < 2) return;
      if (e.ctrlKey || e.metaKey || e.shiftKey) return;   // 别抢页面缩放 / 横向滚动
      const d = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
      if (!d) return;
      // 拦掉页面滚动：只在「真的在堆叠上滚」时生效
      e.preventDefault();
      e.stopPropagation();
      const acc = (STACKS._acc[st.id] || 0) + d;
      if (Math.abs(acc) < SWITCH_THRESHOLD) { STACKS._acc[st.id] = acc; return; }
      STACKS._acc[st.id] = 0;
      STACKS.cycle(st.id, acc > 0 ? 1 : -1);
    }, { passive: false });

    // 触控板 / 鼠标离开时把累计清掉，避免下次一进来就跳
    el.addEventListener("mouseleave", function () {
      const st = STACKS.of(card);
      if (st) STACKS._acc[st.id] = 0;
    });
  };

  window.STACKS = STACKS;
})();
