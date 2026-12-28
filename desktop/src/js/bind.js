/* bind.js —— 声明式数据绑定层
   ------------------------------------------------------------------
   核心约定：**DOM 只建一次，之后只写"真正变了"的值**。
   卡片在 mount() 里声明绑定；数据刷新时框架调用 flush()，
   绑定自己比较新旧值，相同则一次 DOM 写入都不做（不重建、不闪烁、不丢焦点/悬停/滚动位置）。

   用法：
     const b = ctx.bind;                       // Binder 实例
     b.text(el, d => d.system.cpu_pct + "%");  // 文本
     b.attr(el, "href", d => d.url);           // 属性（null/false 会移除属性）
     b.prop(el, "value", d => d.v);            // DOM 属性
     b.style(el, "width", d => d.p + "%");     // 内联样式
     b.cls(el, "on", d => d.active);           // 类名开关
     b.show(el, d => !!d.system);              // 显示/隐藏（hidden 属性）
     b.html(el, d => "<b>" + d.n + "</b>");    // innerHTML（同样只在变化时写）
     b.each(container, {                       // 键控列表：按 key 复用 DOM 行
       items: d => d.disks || [],
       key: it => it.device,
       row: (it, rb) => { rb.text(...); return el; },
       empty: (it, d) => U.el(...)
     });
   绑定函数签名统一为 (item, data, ctx)：
     顶层绑定的 item === data；each 里的行绑定的 item 是该行的元素。
   ------------------------------------------------------------------ */
(function () {
  "use strict";

  const NONE = { __none: true };          // "还没算过"的哨兵
  const STATS = { checks: 0, writes: 0, flushes: 0, binds: 0, rowsCreated: 0, rowsReused: 0 };
  const TRACE = [];
  window.BIND_STATS = STATS;
  window.BIND_TRACE = TRACE;
  window.BIND_TRACE_ON = false;           // 排查用：打开后记录每次 DOM 写入

  function trace(rec, v, extra) {
    if (!window.BIND_TRACE_ON || TRACE.length > 400) return;
    TRACE.push({
      k: rec.k,
      cls: (rec.el && rec.el.className) ? String(rec.el.className) : "",
      name: rec.name || rec.prop || "",
      card: (rec.el && rec.el.closest) ? ((rec.el.closest(".card") || {}).dataset || {}).cardId : "",
      v: String(v).slice(0, 48),
      extra: extra || ""
    });
  }

  function sameValue(a, b) {
    if (a === b) return true;
    if (a === null || b === null || a === undefined || b === undefined) return false;
    if (typeof a !== typeof b) return false;
    if (typeof a === "object") {
      if (Array.isArray(a) && Array.isArray(b)) {
        if (a.length !== b.length) return false;
        for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
        return true;
      }
    }
    return false;
  }

  function Binder(label) {
    this.label = label || "";
    this.recs = [];
    this.children = [];      // each 行级 Binder，销毁时统一清理
    this.teardowns = [];
  }

  Binder.prototype._push = function (rec) { this.recs.push(rec); STATS.binds++; return rec; };

  Binder.prototype.text = function (el, fn) {
    return this._push({ k: "text", el: el, fn: fn, last: NONE });
  };
  Binder.prototype.html = function (el, fn) {
    return this._push({ k: "html", el: el, fn: fn, last: NONE });
  };
  Binder.prototype.attr = function (el, name, fn) {
    return this._push({ k: "attr", el: el, name: name, fn: fn, last: NONE });
  };
  Binder.prototype.prop = function (el, name, fn) {
    return this._push({ k: "prop", el: el, name: name, fn: fn, last: NONE });
  };
  Binder.prototype.style = function (el, prop, fn) {
    return this._push({ k: "style", el: el, prop: prop, fn: fn, last: NONE });
  };
  Binder.prototype.cls = function (el, name, fn) {
    return this._push({ k: "cls", el: el, name: name, fn: fn, last: NONE });
  };
  Binder.prototype.show = function (el, fn) {
    return this._push({ k: "show", el: el, fn: fn, last: NONE });
  };
  /* 自定义：fn(el, item, data, ctx) —— 完全由调用方决定怎么写/是否写（自行 diff） */
  Binder.prototype.raw = function (el, fn) {
    return this._push({ k: "raw", el: el, fn: fn, last: NONE });
  };
  /* 副作用绑定：keyFn 的结果变化时才执行一次 fn（典型用途：异步加载图标、重建第三方控件） */
  Binder.prototype.watch = function (el, keyFn, fn) {
    return this._push({ k: "watch", el: el, keyFn: keyFn, fn: fn, last: NONE });
  };
  Binder.prototype.onDestroy = function (fn) { this.teardowns.push(fn); };

  /* ---------------- 键控列表 ---------------- */
  Binder.prototype.each = function (container, spec) {
    return this._push({
      k: "each", container: container, spec: spec, last: NONE,
      rows: [],             // 复用的 DOM 行：{ key, el, binder }
      children: [],         // 行级 Binder（销毁时统一清理）
      emptyEl: null, lastKeys: null
    });
  };

  /* ---------------- 应用单条绑定 ---------------- */
  function applyRec(rec, item, data, ctx) {
    STATS.checks++;
    if (rec.k === "each") return applyEach(rec, item, data, ctx);
    if (rec.k === "raw") { rec.fn(rec.el, item, data, ctx); return; }
    if (rec.k === "watch") {
      const kv = rec.keyFn(item, data, ctx);
      if (sameValue(kv, rec.last)) return;
      rec.last = kv;
      STATS.writes++;
      rec.fn(rec.el, item, data, ctx, kv);
      return;
    }

    const v = rec.fn(item, data, ctx);
    if (sameValue(v, rec.last)) return;        // ← 值没变：一次 DOM 都不碰
    rec.last = v;
    STATS.writes++;
    trace(rec, v);

    switch (rec.k) {
      case "text": {
        const s = (v === null || v === undefined) ? "" : String(v);
        if (rec.el.textContent !== s) rec.el.textContent = s;
        break;
      }
      case "html": {
        const s = (v === null || v === undefined) ? "" : String(v);
        if (rec.el.innerHTML !== s) rec.el.innerHTML = s;
        break;
      }
      case "attr":
        if (v === null || v === undefined || v === false) rec.el.removeAttribute(rec.name);
        else rec.el.setAttribute(rec.name, v === true ? "" : String(v));
        break;
      case "prop":
        try { rec.el[rec.name] = v; } catch (e) { /* 只读属性忽略 */ }
        break;
      case "style":
        rec.el.style.setProperty(rec.prop, (v === null || v === undefined) ? "" : String(v));
        break;
      case "cls":
        rec.el.classList.toggle(rec.name, !!v);
        break;
      case "show":
        rec.el.hidden = !v;
        break;

    }
  }

  function makeKeys(items, keyFn) {
    const seen = Object.create(null);
    const out = [];
    for (let i = 0; i < items.length; i++) {
      let k = String(keyFn ? keyFn(items[i], i) : i);
      if (seen[k] !== undefined) { seen[k]++; k = k + "\u0001" + seen[k]; }
      else seen[k] = 0;
      out.push(k);
    }
    return out;
  }

  function applyEach(rec, item, data, ctx) {
    const spec = rec.spec;
    const items = (spec.items ? spec.items(item, data, ctx) : []) || [];
    const keys = makeKeys(items, spec.key);
    const sig = keys.join("\u0002") + "\u0003" + items.length;

    const byKey = Object.create(null);
    rec.rows.forEach(function (r) { byKey[r.key] = r; });

    const next = [];
    let structural = false;

    for (let i = 0; i < items.length; i++) {
      const k = keys[i], it = items[i];
      let row = byKey[k];
      if (row) {
        STATS.rowsReused++;
        delete byKey[k];
      } else {
        const rb = new Binder((rec.spec.name || "row") + ":" + k);
        const el = spec.row(it, rb, k, ctx);
        row = { key: k, el: el, binder: rb };
        rec.children.push(rb);
        STATS.rowsCreated++;
        structural = true;
      }
      next.push(row);
    }
    // 多余的删掉
    Object.keys(byKey).forEach(function (k) {
      const r = byKey[k];
      if (r.el.parentNode) r.el.parentNode.removeChild(r.el);
      structural = true;
    });

    // 顺序校正（只在真的乱序时才动 DOM）
    let ref = rec.container.firstChild;
    if (rec.emptyEl && ref === rec.emptyEl) ref = ref.nextSibling;
    for (let i = 0; i < next.length; i++) {
      const el = next[i].el;
      if (el === ref) { ref = ref.nextSibling; }
      else { rec.container.insertBefore(el, ref); structural = true; }
    }

    // 空态
    if (spec.empty) {
      const needEmpty = items.length === 0;
      if (needEmpty && !rec.emptyEl) {
        rec.emptyEl = spec.empty(item, data, ctx);
        if (rec.emptyEl) { rec.container.appendChild(rec.emptyEl); structural = true; }
      } else if (!needEmpty && rec.emptyEl) {
        if (rec.emptyEl.parentNode) rec.emptyEl.parentNode.removeChild(rec.emptyEl);
        rec.emptyEl = null;
        structural = true;
      }
    }

    rec.rows = next;
    rec.lastKeys = keys;
    if (structural) { STATS.writes++; trace(rec, keys.length, "structural"); }
    // 行内绑定：逐行应用（值没变的行不会写 DOM）
    for (let i = 0; i < next.length; i++) {
      next[i].binder.flush(items[i], data, ctx);
    }
  }

  /* ---------------- flush ---------------- */
  Binder.prototype.flush = function (item, data, ctx) {
    STATS.flushes++;
    const recs = this.recs;
    for (let i = 0; i < recs.length; i++) applyRec(recs[i], item, data, ctx);
    return this;
  };

  Binder.prototype.reset = function () {
    // 让下一次 flush 强制重算（用于配置变化后重建之前先清状态）
    this.recs.forEach(function (r) { r.last = NONE; });
    return this;
  };

  Binder.prototype.destroy = function () {
    this.recs.forEach(function (r) {
      if (r.k === "each" && r.children) {
        r.children.forEach(function (c) { try { c.destroy(); } catch (e) {} });
        r.children.length = 0;
      }
    });
    this.teardowns.forEach(function (f) { try { f(); } catch (e) {} });
    this.children.length = 0;
    this.teardowns.length = 0;
    this.recs.length = 0;
  };

  window.Binder = Binder;
})();
