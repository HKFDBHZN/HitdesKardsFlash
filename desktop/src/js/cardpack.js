/* cardpack.js —— 卡片包：把"别人写的卡片"以 JSON 形式导入进来
   ==================================================================
   背景（重要）：
     MV3 扩展页面的 CSP 是 "script-src 'self'"，**不能** eval / new Function /
     加载外部脚本。所以"运行时执行别人写的 JS"是做不到的。
     解决办法是两层：
       · 声明式卡片包（本文件）：别人用 JSON 描述"取哪个字段、怎么显示"，
         由这里的通用渲染引擎解释执行 —— 页面内一键导入，立即生效，安全可控。
       · 编程式卡片（js 文件）：需要放进扩展目录并由 newtab.html 静态引入，
         适合复杂交互。见 docs/CARD-AUTHORING.md。

   卡片包格式（newtab-card-pack/1）：
   {
     "spec": "newtab-card-pack/1",
     "name": "我的卡片包",
     "author": "谁写的",
     "cards": [ { type, name, desc, emoji, size, minSize, config, params,
                  widget, source, view } ]
   }
   ================================================================== */
(function () {
  "use strict";

  const SPEC = "newtab-card-pack/1";
  /* v2 只是多了 cards[].actions（声明式动作）。两版**都收**：
     判断行为看有没有 actions，而不是看 spec —— 手写的人常常忘了改 spec。 */
  const SPEC_V2 = "newtab-card-pack/2";
  const TYPE_RE = /^[a-z][a-z0-9-]{1,31}$/;
  const RESERVED = ["cpu", "mem", "trend", "host", "links", "mcsm", "tunnel", "disks", "mcports"];

  /* ================================================================
     取值 / 格式化 / 颜色
     ================================================================ */
  function pick(obj, path) {
    if (obj == null || path == null || path === "") return obj;
    if (typeof path !== "string") return undefined;
    const parts = path.replace(/\[(\d+)\]/g, ".$1").split(".").filter(Boolean);
    let cur = obj;
    for (let i = 0; i < parts.length; i++) {
      if (cur == null) return undefined;
      cur = cur[parts[i]];
    }
    return cur;
  }

  function fill(tpl, item, data) {
    return String(tpl).replace(/\{([^}]+)\}/g, function (_, p) {
      const v = pick(item, p.trim());
      if (v === undefined || v === null) return "--";
      return String(v);
    });
  }

  const NUMFNS = {
    raw: function (v) { return v; },
    text: function (v) { return (v === undefined || v === null || v === "") ? "--" : String(v); },
    num: function (v, d) { return U.num(v, d === undefined ? 0 : d); },
    fixed: function (v, d) { return (v == null || isNaN(v)) ? "--" : Number(v).toFixed(d === undefined ? 1 : d); },
    pct: function (v, d) { return U.pct(v, d === undefined ? 1 : d); },
    mb: function (v) { return U.mb(v); },
    gb: function (v) { return U.gb(v); },
    dur: function (v) { return U.dur(v); },
    durShort: function (v) { return U.durShort(v); },
    hhmm: function (v) { return U.hhmm(v); },
    hhmmss: function (v) { return U.hhmmss(v); },
    ago: function (v) { return U.ago(v); },
    mmdd: function (v) { return U.mmdd(v); },
    onoff: function (v) { return v ? "已开启" : "未开启"; },
    yesno: function (v) { return v ? "是" : "否" },
    bool: function (v) { return v ? "正常" : "异常"; }
  };

  /* 把一个值按 fmt 规格转成显示字符串
     fmt 可以是字符串（函数名）或对象：
       { fn, decimals, prefix, suffix, template, nullText } */
  function fmtValue(v, fmt, item, data) {
    if (fmt && typeof fmt === "object" && fmt.template) return fill(fmt.template, item, data);
    let s;
    if (fmt == null) {
      s = (v === undefined || v === null) ? "--" : String(v);
    } else if (typeof fmt === "string") {
      const f = NUMFNS[fmt];
      s = f ? String(f(v)) : String(v);
    } else {
      const f = NUMFNS[fmt.fn || "text"] || NUMFNS.text;
      const args = [v];
      if (fmt.decimals !== undefined) args.push(fmt.decimals);
      s = String(f.apply(null, args));
      if (s === "--" && fmt.nullText !== undefined) s = String(fmt.nullText);
      if (fmt.prefix) s = fmt.prefix + s;
      if (fmt.suffix) s = s + fmt.suffix;
    }
    return s;
  }

  const COLORS = {
    ok: "var(--ok)", warn: "var(--warn)", bad: "var(--bad)",
    acc: "var(--acc)", acc2: "var(--acc-2)",
    txt: "var(--txt)", dim: "var(--txt-dim)", mute: "var(--txt-mute)"
  };

  /* canvas 不认 CSS 变量：`strokeStyle = "var(--acc-2)"` 会被静默忽略，于是曲线
     沿用上一次设置的颜色（网格线的 7% 白）——表现就是「曲线几乎看不见」。
     这里把 var(--x) 解析成真实颜色，再用于 canvas。 */
  const CSSVAR_RE = /^var\(\s*(--[\w-]+)\s*\)$/;
  function canvasColor(c) {
    if (!c) return "";
    const s = String(c).trim();
    const m = CSSVAR_RE.exec(s);
    if (!m) return s;
    try {
      const v = getComputedStyle(document.documentElement).getPropertyValue(m[1]).trim();
      return v || "#4f9cff";
    } catch (e) {
      return "#4f9cff";
    }
  }
  /** 把颜色变成带透明度的 rgba()，给曲线填充/发光用。 */
  function colorAlpha(c, a) {
    const s = canvasColor(c);
    let m = /^#([0-9a-f]{6})$/i.exec(s);
    if (m) {
      const n = parseInt(m[1], 16);
      return "rgba(" + ((n >> 16) & 255) + "," + ((n >> 8) & 255) + "," + (n & 255) + "," + a + ")";
    }
    m = /^#([0-9a-f]{3})$/i.exec(s);
    if (m) {
      const r = parseInt(m[1][0] + m[1][0], 16), g = parseInt(m[1][1] + m[1][1], 16), b = parseInt(m[1][2] + m[1][2], 16);
      return "rgba(" + r + "," + g + "," + b + "," + a + ")";
    }
    return s;
  }

  function resolveColor(spec, item) {
    if (!spec) return "";
    if (typeof spec === "string") return COLORS[spec] || spec;
    if (spec.const) return COLORS[spec.const] || spec.const;
    const by = spec.by;
    if (!by) return "";
    const v = pick(item, by);
    if (spec.mode === "load") return U.loadColor(Number(v));
    if (spec.map) {
      const k = String(v);
      const hit = spec.map[k];
      return hit ? (COLORS[hit] || hit) : "";
    }
    if (Array.isArray(spec.thresholds)) {
      // [{ "gte": 90, "color": "bad" }, { "gte": 70, "color": "warn" }]  从高到低匹配
      const n = Number(v);
      for (let i = 0; i < spec.thresholds.length; i++) {
        const t = spec.thresholds[i];
        if (t.gte !== undefined && n >= t.gte) return COLORS[t.color] || t.color;
        if (t.lte !== undefined && n <= t.lte) return COLORS[t.color] || t.color;
      }
    }
    return "";
  }

  /* 卡片数据的作用域：source.path 指向的子对象；没写就是根数据 */
  function scopeOf(d, def) {
    const p = def && def.source && def.source.path;
    if (!p) return d;
    const v = pick(d, p);
    return (v === undefined || v === null) ? {} : v;
  }

  /* 读一个字段，两种写法都支持：
       "percent"        → 当路径取值，再按 fmt 格式化
       "{percent} %"    → 当模板，直接拼字符串（不再套 fmt）
     取值失败统一交给 fmtValue 输出 "--" */
  function readField(item, spec, fmt, data) {
    if (spec === undefined || spec === null || spec === "") return undefined;
    if (typeof spec === "string" && spec.indexOf("{") >= 0) return fill(spec, item, data);
    return fmtValue(pick(item, spec), fmt, item, data);
  }

  /* 过滤：{ onlyActive: true } 表示 config.onlyActive 为真时按 items 的 activePath 过滤 */
  function applySource(def, data, config) {
    const src = def.source || {};
    let v = pick(data, src.path);
    const cfg = config || {};
    if (src.filterBy) {
      const on = !!cfg[src.filterBy.config || "onlyActive"];
      if (on) {
        const p = src.filterBy.path;
        v = (v || []).filter(function (it) { return !!pick(it, p); });
      }
    }
    if (src.onlyFields) {
      const keep = String(cfg[src.onlyFields.config] || "").split(",").map(function (s) { return s.trim().toUpperCase(); }).filter(Boolean);
      if (keep.length) {
        v = (v || []).filter(function (it) { return keep.indexOf(String(pick(it, src.onlyFields.path)).toUpperCase()) >= 0; });
      }
    }
    return v;
  }

  /* ================================================================
     各 widget 的渲染器（全部走 ctx.bind，值不变不写 DOM）
     ================================================================ */

  /* P10（1.8.2）：params 支持 type:"number"（min/max/step）+ bool + select */
  function schemaFromParams(params) {
    return (params || []).map(function (p) {
      const out = { key: p.key, label: p.label || p.key, type: p.type || "text", default: p.default };
      if (p.hint) out.hint = p.hint;
      if (p.type === "select" && p.options) out.options = p.options;
      if (p.type === "number") {
        if (p.min !== undefined) out.min = p.min;
        if (p.max !== undefined) out.max = p.max;
        if (p.step !== undefined) out.step = p.step;
        if (p.suffix) out.suffix = p.suffix;
      }
      return out;
    });
  }

  function defaultConfigOf(def) {
    const out = {};
    (def.params || []).forEach(function (p) { out[p.key] = p.default; });
    return Object.assign(out, def.config || {});
  }

  /* ---------- widget: value（单个大数字） ---------- */
  function mountValue(ctx, def) {
    const b = ctx.bind;
    const v = def.view || {};
    ctx.body.appendChild(U.frag(
      '<div class="pk-value">' +
        '<div class="v" data-role="v">--</div>' +
        '<div class="u" data-role="u"></div>' +
        '<div class="l" data-role="l"></div>' +
      '</div>'
    ));
    const vEl = U.q(ctx.body, '[data-role="v"]');
    const uEl = U.q(ctx.body, '[data-role="u"]');
    const lEl = U.q(ctx.body, '[data-role="l"]');

    b.text(vEl, function (d) {
      const s = readField(scopeOf(d, def), v.value, v.format, d);
      return (s === undefined || s === null) ? "--" : s;
    });
    b.style(vEl, "color", function (d) {
      return resolveColor(v.color, scopeOf(d, def)) || "";
    });
    b.text(uEl, function () { return v.unit || ""; });
    b.show(uEl, function () { return !!v.unit; });
    b.text(lEl, function (d) {
      return v.label ? fill(v.label, scopeOf(d, def), d) : "";
    });
    b.show(lEl, function () { return !!v.label; });
    b.text(ctx.badgeEl, function (d) {
      return v.badge ? fill(v.badge, scopeOf(d, def), d) : "";
    });
  }

  /* ---------- widget: gauge（环形仪表；圈和中间的大数字可以是两路不同的数据） ----------
     view 键：
       ring       环形占比的取值（字段路径，或 "{字段}" 模板）；按 ringMax 折算成 0~100
       ringMax    环形满量程，默认 100
       ringColor  环形颜色（同 list 的 color 规格）；不写就按负载上色
       value      中间大数字的取值；不写就显示 ring 那一路的原值
       format     中间数字的格式（同 value widget）
       unit       中间数字右侧的小字
       label      中间数字下面那行说明（支持模板）
       foot       底部说明数组；元素是模板字符串，或 {label, path, format} / {text}
       badge      卡片角标（模板）
       perItem    数据是一组时，一组画一个环（view.perItem: true，见 mountGaugePerItem）
       name       perItem 下每个环上面的名字，默认 "{name}"
       max        perItem 下最多画几个环，默认 12
     和内置 gauge 卡片共用同一套 .gauge CSS，外观完全一致，只是数据来源与服务端无关。 */
  /* perItem 用的小环：同样的 .gauge 结构，尺寸交给 CSS 的 .gauge-grid .gauge 压小 */
  function mountRingInto(host, b, def, v, scopeFn, wrapClass) {
    const R = 42, C = 2 * Math.PI * R;
    const box = U.el("div", { class: wrapClass || "gauge" });
    box.appendChild(U.frag(
      '<div class="gauge">' +
        '<svg viewBox="0 0 100 100" preserveAspectRatio="xMidYMid meet">' +
          '<circle class="trk" cx="50" cy="50" r="' + R + '" fill="none" stroke-width="8"></circle>' +
          '<circle class="val" cx="50" cy="50" r="' + R + '" fill="none" stroke-width="8" ' +
            'stroke-dasharray="' + C.toFixed(2) + '" stroke-dashoffset="' + C.toFixed(2) + '"></circle>' +
        '</svg>' +
        '<div class="gauge-txt">' +
          '<div class="gauge-num"><span data-role="n">--</span><small data-role="u"></small></div>' +
          '<div class="gauge-cap" data-role="c"></div>' +
        '</div>' +
      '</div>'
    ));
    host.appendChild(box);

    const valEl = U.q(box, ".val");
    const numEl = U.q(box, '[data-role="n"]');
    const unitEl = U.q(box, '[data-role="u"]');
    const capEl = U.q(box, '[data-role="c"]');
    const maxOf = function () {
      const m = Number(v.ringMax === undefined ? 100 : v.ringMax);
      return isFinite(m) && m > 0 ? m : 100;
    };
    const scopeAt = function (d) { return scopeFn(d) || {}; };

    function ringRaw(d) {
      const sc = scopeAt(d);
      if (v.ring === undefined || v.ring === null || v.ring === "") return undefined;
      if (typeof v.ring === "string" && v.ring.indexOf("{") >= 0) return fill(v.ring, sc, d);
      return pick(sc, v.ring);
    }
    function ringPct(d) {
      const raw = ringRaw(d);
      if (raw === undefined || raw === null || raw === "") return null;
      const n = Number(raw);
      if (!isFinite(n)) return null;
      return Math.max(0, Math.min(100, (n / maxOf()) * 100));
    }

    b.attr(valEl, "stroke-dashoffset", function (d) {
      const p = ringPct(d);
      return (C * (1 - (p == null ? 0 : p) / 100)).toFixed(2);
    });
    b.attr(valEl, "stroke", function (d) {
      const p = ringPct(d);
      if (p == null) return "#66748f";
      if (v.ringColor) return resolveColor(v.ringColor, scopeAt(d)) || U.loadColor(p);
      return U.loadColor(p);
    });
    b.text(numEl, function (d) {
      const sc = scopeAt(d);
      if (v.value === undefined || v.value === null || v.value === "") {
        const raw = ringRaw(d);
        if (raw === undefined || raw === null || raw === "") return "--";
        const n = Number(raw);
        return isFinite(n) ? U.num(n, v.ringDecimals === undefined ? 0 : v.ringDecimals) : String(raw);
      }
      const s = readField(sc, v.value, v.format, d);
      return (s === undefined || s === null) ? "--" : s;
    });
    b.text(unitEl, function () { return v.unit || ""; });
    b.show(unitEl, function () { return !!v.unit; });
    b.text(capEl, function (d) {
      return v.label ? fill(v.label, scopeAt(d), d) : "";
    });
    b.show(capEl, function () { return !!v.label; });
    return box;
  }

  /* gauge 的 perItem 形态：数据是一组（列表），一组画一个环
       view.perItem = true
       view.name   每个环上面的名字，默认 "{name}"（也可写别的模板）
       view.max    最多画几个环，默认 12
     其余键（ring/ringMax/ringColor/value/format/unit/label/foot/badge）在「每一项」的作用域里取，
     和单个环完全一致，所以同一套参数既能画合计、也能画分盘。 */
  function mountGaugePerItem(ctx, def) {
    const b = ctx.bind;
    const v = def.view || {};
    const maxN = Math.max(1, Math.min(24, Number(v.max) > 0 ? Number(v.max) : 12));
    const grid = U.el("div", { class: "gauge-grid" });
    ctx.body.appendChild(grid);

    const itemsOf = function (d) {
      const sc = scopeOf(d, def);
      return Array.isArray(sc) ? sc : [];
    };

    for (let i = 0; i < maxN; i++) {
      const cell = U.el("div", { class: "gauge-cell" });
      grid.appendChild(cell);
      const nameEl = U.el("div", { class: "gauge-name" });
      cell.appendChild(nameEl);
      mountRingInto(cell, b, def, v, function (d) { return itemsOf(d)[i] || {}; }, "gauge");
      b.text(nameEl, function (d) {
        const it = itemsOf(d)[i];
        if (!it) return "";
        return fill(v.name || "{name}", it, d);
      });
      b.show(cell, function (d) { return i < itemsOf(d).length; });
      if (Array.isArray(v.foot) && v.foot.length) {
        const foot = U.el("div", { class: "gauge-foot" });
        cell.appendChild(foot);
        v.foot.forEach(function (f) {
          const span = U.el("span");
          foot.appendChild(span);
          b.text(span, function (d) {
            const it = itemsOf(d)[i];
            if (!it) return "";
            if (typeof f === "string") return fill(f, it, d);
            if (f && typeof f === "object") {
              if (f.text) return fill(f.text, it, d);
              const s = readField(it, f.path, f.format, d);
              return (f.label ? f.label + " " : "") + (s === undefined || s === null ? "--" : s);
            }
            return "";
          });
        });
      }
    }

    const empty = U.el("div", { class: "empty", text: def.emptyText || "暂无数据" });
    ctx.body.appendChild(empty);
    b.show(empty, function (d) { return itemsOf(d).length === 0 && !!d; });
    b.show(grid, function (d) { return itemsOf(d).length > 0 || !d; });

    b.text(ctx.badgeEl, function (d) {
      const n = itemsOf(d).length;
      if (!v.badge) return n ? n + (v.badgeUnit || " 项") : "";
      const tpl = String(v.badge).replace(/{__count}/g, String(n));
      return fill(tpl, {}, d);
    });
    return { update: function () {} };
  }

  function mountGauge(ctx, def) {
    const b = ctx.bind;
    const v = def.view || {};
    if (v.perItem) return mountGaugePerItem(ctx, def);
    const R = 42, C = 2 * Math.PI * R;
    const maxOf = function () {
      const m = Number(v.ringMax === undefined ? 100 : v.ringMax);
      return isFinite(m) && m > 0 ? m : 100;
    };

    const wrap = U.el("div", { class: "gauge-wrap" });
    wrap.appendChild(U.frag(
      '<div class="gauge">' +
        '<svg viewBox="0 0 100 100" preserveAspectRatio="xMidYMid meet">' +
          '<circle class="trk" cx="50" cy="50" r="' + R + '" fill="none" stroke-width="8"></circle>' +
          '<circle class="val" cx="50" cy="50" r="' + R + '" fill="none" stroke-width="8" ' +
            'stroke-dasharray="' + C.toFixed(2) + '" stroke-dashoffset="' + C.toFixed(2) + '"></circle>' +
        '</svg>' +
        '<div class="gauge-txt">' +
          '<div class="gauge-num"><span data-role="n">--</span><small data-role="u"></small></div>' +
          '<div class="gauge-cap" data-role="c"></div>' +
        '</div>' +
      '</div>'
    ));
    ctx.body.appendChild(wrap);

    const secs = ctx.body;
    const valEl = U.q(wrap, ".val");
    const numEl = U.q(wrap, '[data-role="n"]');
    const unitEl = U.q(wrap, '[data-role="u"]');
    const capEl = U.q(wrap, '[data-role="c"]');

    /* ring 的原始值（用于中间文字兜底、底部说明） */
    function ringRaw(d) {
      const sc = scopeOf(d, def);
      if (v.ring === undefined || v.ring === null || v.ring === "") return undefined;
      if (typeof v.ring === "string" && v.ring.indexOf("{") >= 0) return fill(v.ring, sc, d);
      return pick(sc, v.ring);
    }
    /* 折算成 0~100 的百分比；取不到返回 null（环留空、数字显示 --） */
    function ringPct(d) {
      const raw = ringRaw(d);
      if (raw === undefined || raw === null || raw === "") return null;
      const n = Number(raw);
      if (!isFinite(n)) return null;
      return Math.max(0, Math.min(100, (n / maxOf()) * 100));
    }

    b.attr(valEl, "stroke-dashoffset", function (d) {
      const p = ringPct(d);
      return (C * (1 - (p == null ? 0 : p) / 100)).toFixed(2);
    });
    b.attr(valEl, "stroke", function (d) {
      const p = ringPct(d);
      /* 没数据时留一圈「暗环」，不要按 0 值上色 —— 否则空态会亮成告警红，误导人 */
      if (p == null) return "#66748f";
      if (v.ringColor) return resolveColor(v.ringColor, scopeOf(d, def)) || U.loadColor(p);
      return U.loadColor(p);
    });

    b.text(numEl, function (d) {
      const sc = scopeOf(d, def);
      if (v.value === undefined || v.value === null || v.value === "") {
        const raw = ringRaw(d);
        if (raw === undefined || raw === null || raw === "") return "--";
        const n = Number(raw);
        return isFinite(n) ? U.num(n, v.ringDecimals === undefined ? 0 : v.ringDecimals) : String(raw);
      }
      const s = readField(sc, v.value, v.format, d);
      return (s === undefined || s === null) ? "--" : s;
    });

    b.text(unitEl, function () { return v.unit || ""; });
    b.show(unitEl, function () { return !!v.unit; });

    b.text(capEl, function (d) {
      return v.label ? fill(v.label, scopeOf(d, def), d) : "";
    });
    b.show(capEl, function () { return !!v.label; });

    if (Array.isArray(v.foot) && v.foot.length) {
      const foot = U.el("div", { class: "trend-legend trend-foot" });
      ctx.body.appendChild(foot);
      v.foot.forEach(function (f) {
        const span = U.el("span");
        foot.appendChild(span);
        b.text(span, function (d) {
          const sc = scopeOf(d, def);
          if (typeof f === "string") return fill(f, sc, d);
          if (f && typeof f === "object") {
            if (f.text) return fill(f.text, sc, d);
            const s = readField(sc, f.path, f.format, d);
            return (f.label ? f.label + " " : "") + (s === undefined || s === null ? "--" : s);
          }
          return "";
        });
      });
    }

    if (v.badge) {
      b.text(ctx.badgeEl, function (d) {
        return fill(v.badge, scopeOf(d, def), d);
      });
    }
    return { update: function () { void secs; } };
  }

  /* ---------- widget: kv（键值网格） ---------- */
  function mountKv(ctx, def) {
    const b = ctx.bind;
    const fields = (def.view && def.view.fields) || [];
    const kv = U.el("div", { class: "kv" });
    ctx.body.appendChild(kv);
    const fromPath = (def.view && def.view.from) || (def.source && def.source.path) || "";
    fields.forEach(function (f) {
      const v = U.el("div", { class: "kv-v" });
      kv.appendChild(U.el("div", { class: "kv-item" },
        [U.el("div", { class: "kv-k", text: f.label || f.path }), v]));
      b.text(v, function (d) {
        const base = fromPath ? (pick(d, fromPath) || {}) : d;
        const s = readField(base, f.path, f.format, d);
        return (s === undefined || s === null) ? "--" : s;
      });
    });
    if (def.view && def.view.badge) {
      b.text(ctx.badgeEl, function (d) {
        return fill(def.view.badge, fromPath ? (pick(d, fromPath) || {}) : d, d);
      });
    }
  }

  /* ---------- widget: list / bars / status（同一实现，配置不同） ---------- */
  /* 这一行是不是「当前选中」的那一行（R9）。selectedPath 只是只读引用，纯用来高亮，
     绝不往数据里写任何东西。 */
  function rowSelected(view, rowItem, data) {
    if (!view || !view.selectedPath) return false;
    let want = pickIn(data, view.selectedPath);
    if (want === undefined || want === null) want = pickIn(rowItem, view.selectedPath);
    if (want === undefined || want === null) return false;
    const mine = view.key ? pickIn(rowItem, view.key) : undefined;
    if (mine === undefined || mine === null) return false;
    return String(want) === String(mine);
  }

  /* 一行里的一排小按钮（R1 view.rowActions）：动作的 item 就是这一行的元素，
     行按钮的点击不冒泡（外面那一行的点击/拖拽逻辑不会被带起来）。 */
  function buildRowActions(ctx, def, rb, list, rowState) {
    const st = { pending: "", pendingKey: "" };
    const box = U.el("div", { class: "pk-row-acts" });
    (list || []).forEach(function (a) {
      if (!a || !a.id || !a.label) return;
      const btn = U.el("button", { class: "pk-btn pk-btn-sm", type: "button", "data-action": a.id });
      if (a.desc) btn.title = String(a.desc);
      box.appendChild(btn);
      rb.text(btn, function (x) {
        if (st.pending === a.id) return String(a.pendingText || "处理中…");
        return fill(a.label, x, null);
      });
      rb.show(btn, function (x) { return condMet(a.when, x, ctx.data); });
      rb.prop(btn, "disabled", function (x) {
        if (st.pending) return true;
        return !condMet(a.disabledWhen, x, ctx.data);
      });
      /* P2/P4：当前选中/当前生效的那一行按钮亮起来（纯样式，仍然可点） */
      const actCond = (a.activeWhen !== undefined) ? a.activeWhen : a.tone;
      if (actCond !== undefined) {
        rb.cls(btn, "is-active", function (x) { return condMet(actCond, x, ctx.data); });
      }
      btn.addEventListener("click", function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        execAction(ctx, def, a, {
          item: rowState.item,
          rowKey: rowState.key,
          st: st
        });
      });
    });
    return { box: box, st: st };
  }

  function mountList(ctx, def) {
    const b = ctx.bind;
    const v = def.view || {};
    const wrap = U.el("div", { class: "pk-list" });
    ctx.body.appendChild(wrap);

    b.each(wrap, {
      name: "pk-row",
      items: function (d) { return applySource(def, d, ctx.card.config) || []; },
      key: function (it, i) { return v.key ? String(pick(it, v.key)) : String(i); },
      empty: function (d) {
        return U.el("div", { class: "empty", text: d ? (def.emptyText || "暂无数据") : "等待数据…" });
      },
      row: function (it, rb, k) {
        const dot = U.el("span", { class: "dot" });
        const main = U.el("span", { class: "pk-row-main" });
        const sub = U.el("span", { class: "pk-row-sub" });
        const val = U.el("span", { class: "pk-row-val" });
        const top = U.el("div", { class: "pk-row-top" }, [dot, main, sub, val]);
        const bar = U.el("i");
        const barWrap = U.el("div", { class: "bar" }, [bar]);
        const row = U.el("div", { class: "pk-row" }, [top, barWrap]);

        /* 行作用域：点行按钮时要拿到「此刻这一行的数据」，所以挂一条隐形绑定把最新值记下来 */
        const rowState = { item: it, key: k };
        const keep = U.el("span", { class: "pk-scope", hidden: true });
        rb.text(keep, function (x) { rowState.item = x; return ""; });
        top.appendChild(keep);

        if (v.selectedPath) {
          rb.cls(row, "is-sel", function (x, d) { return rowSelected(v, x, d); });
        }

        // 状态灯
        if (v.status) {
          rb.show(dot, function (x) {
            const raw = pick(x, v.status.path);
            const ok = (v.status.okWhen !== undefined) ? (raw === v.status.okWhen) : !!raw;
            return ok;
          });
          rb.cls(dot, "ok", function (x) {
            const raw = pick(x, v.status.path);
            return (v.status.okWhen !== undefined) ? (raw === v.status.okWhen) : !!raw;
          });
          rb.cls(dot, "bad", function (x) {
            const raw = pick(x, v.status.path);
            return !((v.status.okWhen !== undefined) ? (raw === v.status.okWhen) : !!raw);
          });
        } else {
          rb.show(dot, function () { return false; });
        }

        rb.text(main, function (x) { return v.primary ? fill(v.primary, x, null) : ""; });
        rb.text(sub, function (x) { return v.secondary ? fill(v.secondary, x, null) : ""; });
        rb.show(sub, function () { return !!v.secondary; });

        if (v.value) {
          rb.text(val, function (x) {
            const s = readField(x, v.value, v.format, null);
            return (s === undefined || s === null) ? "--" : s;
          });
          rb.style(val, "color", function (x) { return resolveColor(v.color, x) || ""; });
        } else {
          rb.show(val, function () { return false; });
        }

        // 进度条
        if (v.bar) {
          const max = v.bar.max === undefined ? 100 : v.bar.max;
          rb.raw(bar, function (el, x) {
            const raw = Number(pick(x, v.bar.value));
            const num = isNaN(raw) ? 0 : raw;
            const pct = Math.max(0, Math.min(100, max > 0 ? (num / max) * 100 : num));
            const key = pct.toFixed(1) + "|" + (v.bar.color ? "c" : "");
            if (el.dataset.k === key) return;
            el.dataset.k = key;
            el.style.width = Math.max(1.5, pct) + "%";
            const c = v.bar.color
              ? (resolveColor(v.bar.color, x) || U.loadColor(pct))
              : U.loadColor(pct);
            el.style.background = "linear-gradient(90deg," + c + "aa," + c + ")";
          });
        } else {
          rb.show(barWrap, function () { return false; });
        }

        // 次级标签
        if (v.tags) {
          const tags = U.el("div", { class: "pk-tags" });
          v.tags.forEach(function (t) {
            const chip = U.el("span", { class: "chip" });
            rb.text(chip, function (x) { return fill(t.text, x, null); });
            if (t.ok) {
              const okFn = function (x) {
                if (typeof t.ok === "string") return !!pick(x, t.ok);
                const raw = pick(x, t.ok.path);
                return t.ok.okWhen !== undefined ? raw === t.ok.okWhen : !!raw;
              };
              rb.cls(chip, "ok", okFn);
              rb.cls(chip, "bad", function (x) { return !okFn(x); });
            }
            tags.appendChild(chip);
          });
          row.appendChild(tags);
        }

        /* R1：每行后面挂这一行专属的按钮（没有配置就不加东西，不留白） */
        if (Array.isArray(v.rowActions) && v.rowActions.length) {
          const acts = buildRowActions(ctx, def, rb, v.rowActions, rowState);
          rb.show(acts.box, function (x) {
            return v.rowActions.some(function (a) { return a && a.id && condMet(a.when, x, ctx.data); });
          });
          top.appendChild(acts.box);
        }

        return row;
      }
    });

    // badge：支持 {__count}（条目数）与普通字段占位符
    b.text(ctx.badgeEl, function (d) {
      const items = applySource(def, d, ctx.card.config) || [];
      const scope = scopeOf(d, def);
      if (!v.badge) return items.length + (v.badgeUnit || " 项");
      const tpl = String(v.badge).replace(/{__count}/g, String(items.length));
      return fill(tpl, scope, d);
    });
  }

  /* ---------- widget: text（文本 / 日志块） ---------- */
  function mountText(ctx, def) {
    const b = ctx.bind;
    const v = def.view || {};
    const pre = U.el("pre", { class: "pk-text" });
    ctx.body.appendChild(pre);
    const st = { sig: "" };

    b.raw(pre, function (el, d) {
      let val = pick(d, v.lines || def.source && def.source.path);
      let lines = [];
      if (Array.isArray(val)) lines = val.map(function (x) { return String(x); });
      else if (val != null) lines = String(val).split("\n");
      const max = Number(v.max) || 30;
      lines = lines.slice(-max);
      /* §2-①：text 以前不吃 emptyText，没数据时是一片空白 */
      if (!lines.length || (lines.length === 1 && lines[0] === "")) {
        lines = [d ? (def.emptyText || "暂无内容") : "等待数据…"];
      }
      const sig = lines.join("\u0001");
      if (st.sig === sig) return;
      st.sig = sig;
      // 逐行重建：行内容用 key 复用意义不大（纯文本块），但只在内容变化时才动
      U.clear(el);
      lines.forEach(function (ln) { el.appendChild(document.createTextNode(ln + "\n")); });
      const atBottom = (el.scrollHeight - el.scrollTop - el.clientHeight) < 24;
      if (atBottom) el.scrollTop = el.scrollHeight;
    });

    if (v.badge) {
      b.text(ctx.badgeEl, function (d) { return fill(v.badge, scopeOf(d, def), d); });
    }
  }

  /* ---------- widget: trend（曲线，数据形如 [[t,v],...] 或 [{t,v}]） ---------- */
  function mountTrend(ctx, def) {
    const b = ctx.bind;
    const v = def.view || {};
    const wrap = U.el("div", { class: "pk-trend-wrap" });
    const canvas = document.createElement("canvas");
    wrap.appendChild(canvas);
    ctx.body.appendChild(wrap);

    const st = { pts: [], sig: "", need: true };
    CARDS.runtime.set(ctx.card.id, st);

    const ro = new ResizeObserver(function () { st.need = true; draw(); });
    ro.observe(wrap);
    ctx.onDestroy(function () { ro.disconnect(); CARDS.runtime.delete(ctx.card.id); });

    function series(d) {
      const raw = applySource(def, d, ctx.card.config) || [];
      const xi = v.x === undefined ? 0 : v.x;
      const yi = v.y === undefined ? 1 : v.y;
      const out = [];
      for (let i = 0; i < raw.length; i++) {
        const it = raw[i];
        let x, y;
        if (Array.isArray(it)) { x = it[xi]; y = it[yi]; }
        else { x = pick(it, v.xKey || "t"); y = pick(it, v.yKey || "v"); }
        x = Number(x); y = Number(y);
        if (!isNaN(x) && !isNaN(y)) out.push([x, y]);
      }
      return out;
    }

    function draw() {
      const r = wrap.getBoundingClientRect();
      const w = Math.max(40, Math.floor(r.width)), h = Math.max(30, Math.floor(r.height));
      const dpr = window.devicePixelRatio || 1;
      if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
        canvas.width = Math.floor(w * dpr); canvas.height = Math.floor(h * dpr);
      }
      const g = canvas.getContext("2d");
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, w, h);

      const pts = st.pts;
      const padL = 34, padR = 8, padT = 8, padB = 6;
      const iw = w - padL - padR, ih = h - padT - padB;

      const yMax = v.max === undefined ? 100 : Number(v.max);
      const yMin = v.min === undefined ? 0 : Number(v.min);
      const color = canvasColor(resolveColor(v.color, ctx.data)) || "#4f9cff";

      g.font = "10px 'Segoe UI', sans-serif";
      g.textBaseline = "middle";
      for (let i = 0; i <= 4; i++) {
        const y = padT + ih * (i / 4);
        g.strokeStyle = "rgba(255,255,255,.12)";
        g.lineWidth = 1;
        g.beginPath(); g.moveTo(padL, y + 0.5); g.lineTo(padL + iw, y + 0.5); g.stroke();
        g.fillStyle = "rgba(147,163,196,.9)";
        g.textAlign = "right";
        const lab = yMax - (yMax - yMin) * (i / 4);
        g.fillText(String(Math.round(lab)), padL - 6, y);
      }
      if (pts.length < 2) {
        g.fillStyle = "rgba(147,163,196,.85)";
        g.textAlign = "center";
        g.fillText("正在采集…", padL + iw / 2, padT + ih / 2);
        return;
      }
      const t0 = pts[0][0], t1 = pts[pts.length - 1][0];
      const span = Math.max(1e-6, t1 - t0);
      const X = function (t) { return padL + (t - t0) / span * iw; };
      const Y = function (val) { return padT + (1 - (val - yMin) / Math.max(1e-6, yMax - yMin)) * ih; };

      g.beginPath();
      for (let i = 0; i < pts.length; i++) {
        const x = X(pts[i][0]), y = Y(pts[i][1]);
        if (i === 0) g.moveTo(x, y); else g.lineTo(x, y);
      }
      g.strokeStyle = color; g.lineWidth = 2.4; g.lineJoin = "round"; g.lineCap = "round";
      g.shadowColor = colorAlpha(color, .5); g.shadowBlur = 10; g.stroke(); g.shadowBlur = 0;
      if (v.fill !== false) {
        g.lineTo(X(t1), padT + ih); g.lineTo(X(t0), padT + ih); g.closePath();
        const grad = g.createLinearGradient(0, padT, 0, padT + ih);
        grad.addColorStop(0, colorAlpha(color, .30));
        grad.addColorStop(1, colorAlpha(color, 0));
        g.fillStyle = grad; g.fill();
      }
      // 末点画个实心小圆：一眼看出「现在是多少」
      const lx = X(pts[pts.length - 1][0]), ly = Y(pts[pts.length - 1][1]);
      g.beginPath(); g.arc(lx, ly, 3.2, 0, Math.PI * 2);
      g.fillStyle = color; g.shadowColor = colorAlpha(color, .6); g.shadowBlur = 8; g.fill(); g.shadowBlur = 0;
      st.need = false;
    }

    b.text(ctx.badgeEl, function (d) {
      const p = series(d);
      return p.length ? (p.length + " 点" + (v.unit ? " · " + v.unit : "")) : "";
    });

    // update 钩子：数据签名变了才重画
    st.update = function (d) {
      const pts = series(d);
      const sig = pts.length + "|" + (pts.length ? pts[pts.length - 1][0] + ":" + pts[pts.length - 1][1] : "");
      if (st.sig !== sig) { st.sig = sig; st.pts = pts; draw(); }
    };
    st.update(ctx.data);
    draw();
  }

  /* ================================================================
     动作（actions）—— 卡片包用**声明式**方式描述「点按钮 → 发请求」
     ----------------------------------------------------------------
     硬边界（以后改这里的代码请别松口）：
       · 不 eval / 不 new Function / 不加载外部脚本 —— 包里只有数据，解释器在这里；
       · 只允许同源：展开后必须与卡片所在数据源同一个 origin（可以写相对路径 /...）；
       · 协议白名单 http/https（javascript: / data: / file: 一律拒绝）；
       · 方法只 GET / POST；
       · 请求头白名单只有 Content-Type / Accept（不许 Cookie / Authorization）；
       · 只有用户点击才会发请求，不做任何静默副作用。
     ================================================================ */
  const ACT_TIMEOUT_DEFAULT = 8000;
  const ACT_HEADERS_OK = { "content-type": 1, "accept": 1 };
  /* 忙态**不再**是「全页一个开关」（那样点一行按钮整张卡都点不动）：
     按 actionKey = 卡片类型:动作 id:行 key 记账，同一行同一动作同时只跑一个，
     不同行/不同动作互不阻塞，最多 4 个并发，同一 actionKey 500ms 内重复点击直接丢。 */
  const ACT = {
    busy: Object.create(null),    // actionKey -> 开始时间
    last: Object.create(null),    // actionKey -> 上次触发时间（去重）
    backoff: Object.create(null), // actionKey -> { n, until } 失败指数退避（R8）
    running: 0,
    MAX: 4
  };

  /* 已配置的数据源 origin 集合（校验动作地址时用）。
     绝对地址必须落在其中之一，否则一律当跨域拒绝 —— 卡片包不能把请求发到任意域名。
     包里想通用就写 {origin}/... 或 /...（相对路径），换机器也能跑。 */
  function knownOrigins() {
    const out = [];
    try {
      const srcs = (window.CFG && CFG.data && CFG.data.bridge && CFG.data.bridge.sources) || {};
      Object.keys(srcs).forEach(function (k) {
        const s = srcs[k] || {};
        const list = [s.baseUrl, s.resolvedUrl].concat(s.urls || [], s.discovered || []);
        list.forEach(function (u) {
          if (!u || typeof u !== "string") return;
          try {
            const o = new URL(u).origin;
            if (out.indexOf(o) < 0) out.push(o);
          } catch (e) { /* 不是合法地址就跳过 */ }
        });
      });
    } catch (e) { /* CFG 还没加载就这样 */ }
    return out;
  }

  /* 行作用域取值：行元素本身就是数组元素，所以 `id` 和 `item.id` 两种写法都认 */
  function pickIn(obj, path) {
    if (obj === undefined || obj === null || path === undefined || path === null) return undefined;
    const p = String(path);
    let v = pick(obj, p);
    if (v === undefined && p.indexOf("item.") === 0) v = pick(obj, p.slice(5));
    else if (v === undefined && p.indexOf("row.") === 0) v = pick(obj, p.slice(4));
    return v;
  }

  /* 模板里一个占位符取值：控件当前值 > 行元素字段 > 根数据字段 */
  function tplValue(key, item, values, root) {
    const k = String(key).trim();
    if (values && Object.prototype.hasOwnProperty.call(values, k)) return values[k];
    let v = pickIn(item, k);
    if (v === undefined && root !== undefined && root !== null && root !== item) v = pickIn(root, k);
    return v;
  }

  /* 条件里允许写 "{activeId}" 这种模板（值来自行元素 / 根数据），但**不做任何表达式求值** */
  function condValue(x, item, root) {
    if (typeof x !== "string") return x;
    const m = /^\{([^{}]+)\}$/.exec(x.trim());
    if (!m) return x;
    const v = tplValue(m[1], item, null, root);
    return v === undefined ? x : v;
  }

  /* 声明式条件：equals / in / exists / gte / lte / not / and / or。
     只有数据比较，没有表达式、没有函数 —— 这是卡片包的安全边界，别放开。 */
  function condMet(spec, item, root) {
    if (!spec || typeof spec !== "object") return true;

    const allList = Array.isArray(spec.all) ? spec.all : (Array.isArray(spec.and) ? spec.and : null);
    if (allList) {
      for (let i = 0; i < allList.length; i++) if (!condMet(allList[i], item, root)) return false;
      return true;
    }
    const anyList = Array.isArray(spec.any) ? spec.any : (Array.isArray(spec.or) ? spec.or : null);
    if (anyList) {
      if (!anyList.length) return true;
      for (let i = 0; i < anyList.length; i++) if (condMet(anyList[i], item, root)) return true;
      return false;
    }
    if (spec.not !== undefined) return !condMet(spec.not, item, root);

    if (spec.path === undefined || spec.path === "") return true;
    const v = pickIn(item, spec.path);

    if (spec.exists !== undefined) {
      const there = !(v === undefined || v === null || v === "");
      return spec.exists === false ? !there : there;
    }
    if (spec.equals !== undefined) {
      const want = condValue(spec.equals, item, root);
      if (v === want) return true;
      if (v === undefined || v === null) return false;
      return String(v) === String(want);
    }
    if (spec.in !== undefined) {
      const arr = Array.isArray(spec.in) ? spec.in : [spec.in];
      for (let i = 0; i < arr.length; i++) {
        const want = condValue(arr[i], item, root);
        if (v === want) return true;
        if (v !== undefined && v !== null && String(v) === String(want)) return true;
      }
      return false;
    }
    if (spec.gte !== undefined || spec.lte !== undefined) {
      /* null / undefined / 空串怎么算，由 `null` 选项决定（默认 "fail"）：
         · "fail"（默认）：不满足 —— 没上报电量时 `lte:20` 不该被当成「低电量」
         · "zero"：按 0 算（v1.8.0 以前的行为，老包写了它才回到旧语义）
         · "pass"：直接算满足 */
      const nullMode = spec["null"] === "zero" ? "zero" : (spec["null"] === "pass" ? "pass" : "fail");
      if (v === null || v === undefined || v === "") {
        if (nullMode === "pass") return true;
        if (nullMode === "zero") {
          if (spec.gte !== undefined && !(0 >= Number(spec.gte))) return false;
          if (spec.lte !== undefined && !(0 <= Number(spec.lte))) return false;
          return true;
        }
        return false;
      }
      const n = Number(v);
      if (isNaN(n)) return false;
      if (spec.gte !== undefined && !(n >= Number(spec.gte))) return false;
      if (spec.lte !== undefined && !(n <= Number(spec.lte))) return false;
      return true;
    }
    return true;
  }

  /* url 模板：{字段} 要 encodeURIComponent（不然中文/空格/& 会把地址弄坏），
     {origin} / {host} 留给 U.expandUrl 处理；
     values 是控件当前值（{value} / {控件id}），item 是行元素（行按钮时代入行数据） */
  function fillUrl(tpl, item, values, root) {
    return String(tpl).replace(/\{([^}]+)\}/g, function (_, p) {
      const key = p.trim();
      if (key === "origin" || key === "host") return "{" + key + "}";
      const v = tplValue(key, item, values, root);
      if (v === undefined || v === null) return "";
      return encodeURIComponent(String(v));
    });
  }

  /* POST body 的模板替换：**只**替换长得像数据路径的占位符（{xxx} / {a.b} / {list[0].name}）。
     不能直接套 fill()：body 本身就是 JSON，`{"a":1}` 里的花括号会被当成占位符吃掉。
     引号处理很关键：模板里写成 "deviceId":"{id}" 时占位符**已经在引号里了**，
     这时只能做转义、不能再加一层引号（否则会变成 ""d2"" 这种坏 JSON）。 */
  function fillBody(tpl, item, values, root) {
    const s = String(tpl);
    return s.replace(/\{([^{}]*)\}/g, function (whole, p, offset, str) {
      const key = p.trim();
      if (!/^[A-Za-z_][\w.\[\]]*$/.test(key)) return whole;
      const v = tplValue(key, item, values, root);
      if (v === undefined || v === null) return whole;
      if (typeof v === "object") return whole;
      if (typeof v === "boolean" || typeof v === "number") return String(v);
      const text = String(v);
      const quoted = str.charAt(offset - 1) === '"' && str.charAt(offset + whole.length) === '"';
      if (quoted) return text.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
      /* 没带引号：数字就原样塞，其它当字符串（补上引号） */
      if (/^-?\d+(\.\d+)?$/.test(text) || text === "true" || text === "false" || text === "null") return text;
      return JSON.stringify(text);
    });
  }

  /* 把动作 url 解析成绝对地址，并做同源 / 协议检查。返回 { url } 或 { err } */
  function resolveTarget(url, base) {
    if (!url) return { err: "动作地址是空的" };
    if (!base) return { err: "这个数据源还没配地址（齿轮 → 设置）" };
    let abs = String(url);
    if (abs.charAt(0) === "/") abs = base.replace(/\/+$/, "") + abs;
    let u = null, b = null;
    try { u = new URL(abs); } catch (e) { return { err: "动作地址不合法：" + abs }; }
    try { b = new URL(base); } catch (e) { return { err: "数据源地址不合法：" + base }; }
    if (u.protocol !== "http:" && u.protocol !== "https:") {
      return { err: "只允许 http/https（当前 " + u.protocol + "）" };
    }
    if (u.origin !== b.origin) {
      return { err: "只允许同源请求（数据源 " + b.origin + "，动作指到 " + u.origin + "）" };
    }
    return { url: u.toString() };
  }

  function actToast(msg, kind) {
    if (U.toast) U.toast(msg, kind || "info");
  }

  /* 一个动作的忙态/去重/退避键：同一张卡 + 同一动作 + 同一行（或控件）算一个 */
  function actKeyOf(ctx, a, rowKey) {
    const t = (ctx && ctx.card && ctx.card.type) || "?";
    const rk = (rowKey === undefined || rowKey === null || rowKey === "") ? "" : ":" + rowKey;
    return t + ":" + a.id + rk;
  }

  function actBackoffFail(key) {
    const cur = ACT.backoff[key] || { n: 0, until: 0 };
    cur.n += 1;
    /* 1s → 2s → 4s → … 上限 30s（R8：失败了别一直捶后端） */
    const wait = Math.min(30000, 1000 * Math.pow(2, Math.min(5, cur.n - 1)));
    cur.until = Date.now() + wait;
    ACT.backoff[key] = cur;
    return wait;
  }

  function actBackoffClear(key) {
    delete ACT.backoff[key];
  }

  /* 执行一个动作。卡片按钮、列表行按钮、控件提交、表单提交都走这里。
     opts: { item（作用域，行按钮时是行元素）, rowKey, values（{value}/{控件id}）, st, onFlush } */
  function execAction(ctx, def, a, opts) {
    opts = opts || {};
    const st = opts.st || { pending: "", pendingKey: "" };
    const rowKey = (opts.rowKey === undefined || opts.rowKey === null) ? "" : String(opts.rowKey);
    const key = actKeyOf(ctx, a, rowKey);
    const now = Date.now();

    const bo = ACT.backoff[key];
    if (bo && bo.until > now) {
      actToast((a.errText || "操作失败") + "：刚失败过，等 " + Math.ceil((bo.until - now) / 1000) + " 秒再试", "warn");
      return Promise.resolve({ ok: false, skipped: "backoff" });
    }
    if (ACT.last[key] && now - ACT.last[key] < 500) return Promise.resolve({ ok: false, skipped: "dedupe" });
    if (ACT.busy[key]) return Promise.resolve({ ok: false, skipped: "busy" });
    if (ACT.running >= ACT.MAX) {
      actToast("同时最多 " + ACT.MAX + " 个动作在跑（点太多下了）", "warn");
      return Promise.resolve({ ok: false, skipped: "limit" });
    }

    const item = opts.item !== undefined ? opts.item : scopeOf(ctx.data, def);
    const values = opts.values || null;
    if (!condMet(a.when, item, ctx.data)) return Promise.resolve({ ok: false, skipped: "when" });
    /* disabledWhen 只有**写了**才拦，而且方向是「条件不成立就拦」——
       和渲染那边 `disabled = !condMet(disabledWhen)` 一致（条件成立才可点）。
       这两处方向必须对称，否则会出现「按钮看着能点、点下去什么都不发生」。 */
    if (a.disabledWhen !== undefined && !condMet(a.disabledWhen, item, ctx.data)) {
      return Promise.resolve({ ok: false, skipped: "disabled" });
    }

    const sourceKey = ctx.card && ctx.card.source;
    const base = (window.BRIDGE && BRIDGE.originFor) ? (BRIDGE.originFor(sourceKey) || "") : "";
    const t = resolveTarget(U.expandUrl(fillUrl(a.url, item, values, ctx.data), sourceKey), base);
    if (t.err) {
      actToast((a.errText || "操作失败") + "：" + t.err, "bad");
      return Promise.resolve({ ok: false, error: t.err });
    }

    if (a.confirm) {
      const msg = typeof a.confirm === "string" ? a.confirm : ("确定要「" + a.label + "」吗？");
      if (!window.confirm(msg)) return Promise.resolve({ ok: false, skipped: "confirm" });
    }

    const method = String(a.method || "GET").toUpperCase() === "POST" ? "POST" : "GET";
    const headers = {};
    if (a.headers && typeof a.headers === "object") {
      Object.keys(a.headers).forEach(function (k) {
        if (ACT_HEADERS_OK[String(k).toLowerCase()]) headers[k] = String(a.headers[k]);
      });
    }
    let body = null;
    if (method === "POST" && a.body !== undefined && a.body !== null) {
      if (typeof a.body === "string") {
        body = fillBody(a.body, item, values, ctx.data);
      } else {
        body = fillBody(JSON.stringify(a.body), item, values, ctx.data);
      }
      if (!headers["Content-Type"] && !headers["content-type"]) headers["Content-Type"] = "application/json";
    }

    const ms = Math.max(1000, Math.min(60000, Number(a.timeoutMs) || ACT_TIMEOUT_DEFAULT));
    const ctrl = (typeof AbortController === "function") ? new AbortController() : null;
    const tid = setTimeout(function () { if (ctrl) ctrl.abort(); }, ms);

    ACT.last[key] = now;
    ACT.busy[key] = now;
    ACT.running += 1;
    st.pending = a.id;
    st.pendingKey = key;
    try { ctx.flush(); } catch (e) { /* 没 flush 也不影响发请求 */ }
    if (typeof opts.onFlush === "function") { try { opts.onFlush(); } catch (e) { /* 同上 */ } }

    function done() {
      clearTimeout(tid);
      ACT.running = Math.max(0, ACT.running - 1);
      delete ACT.busy[key];
      if (st.pendingKey === key) { st.pending = ""; st.pendingKey = ""; }
      if (st.pending === a.id) st.pending = "";
      try { ctx.flush(); } catch (e) { /* 同上 */ }
      if (typeof opts.onFlush === "function") { try { opts.onFlush(); } catch (e) { /* 同上 */ } }
    }

    /* R4：结果文案取自响应体；okFrom 只影响 toast 细节，不改变「算不算成功」的判定 */
    function bodyText(paths) {
      for (let i = 0; i < paths.length; i++) {
        const p = paths[i];
        if (!p) continue;
        const v = pick(st.lastJson, p);
        if (v === undefined || v === null) continue;
        if (typeof v === "object") continue;
        const s = String(v).trim();
        if (s) return s;
      }
      return "";
    }

    function refreshAfter() {
      const rf = a.refresh;
      if (rf === false) return;
      /* P5：只想让界面跟着已有数据重画一遍（不重拉后端）——DriverHub 那种 USB 全量读 700ms+ 的用这个 */
      const rerenderOnly = (rf === "soft" || rf === "rerender" || (rf && rf.mode === "rerender"));
      const minGap = Math.max(0, Number(a.minIntervalMs || (rf && rf.minIntervalMs) || 0));
      const rkey = "refresh:" + (sourceKey || "");
      const lastAt = ACT.last[rkey] || 0;
      if (minGap > 0 && Date.now() - lastAt < minGap) return;   // R8：别连着捶后端
      ACT.last[rkey] = Date.now();
      const soft = !!(rf && rf.mode === "soft");
      if (!window.BRIDGE) return;
      /* 动作成功 → 让这张卡别被自己的刷新间隔卡着，数据一到就画 */
      try { if (window.NT && NT.resetPaintGate) NT.resetPaintGate(sourceKey); } catch (e) { /* 没 NT 就算了 */ }
      if (rerenderOnly) {
        try { if (window.NT && NT.paintSource) NT.paintSource(sourceKey, true); } catch (e) { /* 同上 */ }
        return;
      }
      if (soft && BRIDGE.ensureFresh) { BRIDGE.ensureFresh(sourceKey); return; }
      /* P9：把 refresh.paths 透传给后端（?only=…）；后端不理它就等于整份重拉，不影响正确性 */
      const only = (rf && Array.isArray(rf.paths)) ? rf.paths : null;
      if (BRIDGE.refresh) BRIDGE.refresh(sourceKey, { force: true, only: only });
    }

    const optsFetch = { method: method, headers: headers, cache: "no-store" };
    if (body !== null) optsFetch.body = body;
    if (ctrl) optsFetch.signal = ctrl.signal;

    return fetch(t.url, optsFetch)
      .then(function (res) {
        return res.text().then(function (txt) {
          let json = null;
          try { json = JSON.parse(txt); } catch (e) { json = null; }
          return { status: res.status, ok: res.ok, json: json };
        });
      })
      .then(function (r) {
        done();
        st.lastJson = r.json;
        const errBase = a.errText || "操作失败";
        /* 非 2xx 一律算失败 */
        if (!r.ok) {
          const why = bodyText([a.errorFrom, "error", "msg", "message"]);
          const code = bodyText(["code"]);
          actBackoffFail(key);
          actToast(errBase + ": HTTP " + r.status + (why ? " · " + why : "") + (code ? "（" + code + "）" : ""), "bad");
          return { ok: false, status: r.status, json: r.json, error: why || ("HTTP " + r.status) };
        }
        /* 200 但 body.ok === false：后端普遍这么表示「控制被禁用」，必须当失败 */
        if (r.json && r.json.ok === false) {
          const why = bodyText([a.errorFrom, "error", "msg", "message"]) || "后端返回 ok=false";
          const code = bodyText(["code"]);
          actBackoffFail(key);
          actToast(errBase + "：" + why + (code ? "（" + code + "）" : ""), "bad");
          return { ok: false, status: r.status, json: r.json, error: why, code: code };
        }
        actBackoffClear(key);
        const msg = bodyText([a.toastFrom, a.okFrom]) || a.okText || "操作成功";
        actToast(msg);
        refreshAfter();
        return { ok: true, status: r.status, json: r.json };
      })
      .catch(function (e) {
        done();
        const why = (e && e.name === "AbortError") ? ("超时（" + ms + " ms）") : ((e && e.message) || "网络错误");
        actBackoffFail(key);
        actToast((a.errText || "操作失败") + "：" + why, "bad");
        return { ok: false, error: why };
      });
  }

  /* P8（1.8.2）：数据驱动的一组按钮（actionsFrom）。
     数据里是 [125,250,500,1000] 或 [{slot:1,name:"默认"}, …] —— 元素个数变了按钮就跟着变，
     包不用重发。元素是数字/字符串时 {value} = 元素本身；元素是对象时
     {value} = spec.value 映射的字段，{item.xxx} = 元素自己的字段。 */
  function actionsFromSpec(def) {
    const s = (def && def.actionsFrom) || (def && def.view && def.view.actionsFrom);
    if (!s || typeof s !== "object" || !s.path) return null;
    return s;
  }

  function actionsFromItems(def, data) {
    const spec = actionsFromSpec(def);
    if (!spec) return [];
    const arr = pick(data, spec.path);
    if (!Array.isArray(arr)) return [];
    return arr.map(function (el, i) {
      const isObj = !!(el && typeof el === "object");
      const value = (spec.value !== undefined && spec.value !== "")
        ? pickIn(el, spec.value)
        : (isObj ? (el.value !== undefined ? el.value : el.id) : el);
      const scope = isObj ? Object.assign({}, el, { value: value }) : { value: value };
      const a = {
        id: (spec.id ? String(spec.id) : "gen") + ":" + i + ":" + String(value),
        label: spec.label ? fill(spec.label, scope, data) : (String(value) + (spec.suffix ? String(spec.suffix) : "")),
        desc: spec.desc,
        method: spec.method || "POST",
        url: spec.url,
        body: spec.body,
        headers: spec.headers,
        confirm: spec.confirm,
        okText: spec.okText,
        errText: spec.errText,
        pendingText: spec.pendingText,
        timeoutMs: spec.timeoutMs,
        refresh: spec.refresh,
        when: spec.when,
        disabledWhen: spec.disabledWhen,
        activeWhen: spec.activeWhen
      };
      return { key: a.id, action: a, item: scope, value: value };
    });
  }

  /* 渲染一排动作按钮。container 默认 ctx.body（view.actions:true 时也能挂到别的 widget 底下）*/
  function mountActions(ctx, def, container) {
    const b = ctx.bind;
    const v = def.view || {};
    const host = container || ctx.body;
    const list = (def.actions || []).filter(function (a) { return a && a.id && a.label; });
    const st = { pending: "", pendingKey: "" };
    /* 供 registerCard 的 update 钩子用不到，挂到运行时里方便探针查 */
    ctx.card && (ctx.card.__actions = list.map(function (a) { return a.id; }));

    if (v.fields && v.fields.length) {
      const kvDef = { view: { fields: v.fields, from: v.from, badge: "" }, source: def.source };
      /* mountKv 自己往 ctx.body 上追加，这里临时把 body 指到 host */
      mountKv(Object.assign({}, ctx, { body: host }), kvDef);
    }

    const row = U.el("div", { class: "pk-actions" });
    host.appendChild(row);

    list.forEach(function (a) {
      const key = actKeyOf(ctx, a, "");
      const btn = U.el("button", { class: "pk-btn", type: "button", "data-action": a.id });
      if (a.desc) btn.title = String(a.desc);
      row.appendChild(btn);

      b.text(btn, function (d) {
        const it = scopeOf(d, def);
        if (st.pending === a.id) return String(a.pendingText || "处理中…");
        return fill(a.label, it, d);
      });
      b.show(btn, function (d) {
        return condMet(a.when, scopeOf(d, def), d);
      });
      b.prop(btn, "disabled", function (d) {
        if (ACT.busy[key]) return true;                    // 同一动作在跑就禁用它自己
        return !condMet(a.disabledWhen, scopeOf(d, def), d);
      });
      /* P2/P4：能点，但「当前就是这个状态」——只加样式，不拦执行（activeWhen 与 tone 同义） */
      const actCond = (a.activeWhen !== undefined) ? a.activeWhen : a.tone;
      if (actCond !== undefined) {
        b.cls(btn, "is-active", function (d) { return condMet(actCond, scopeOf(d, def), d); });
      }
      btn.addEventListener("click", function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        execAction(ctx, def, a, { st: st });
      });
    });

    /* P8：数据驱动按钮组（actionsFrom）——按数据重新生成，按钮个数跟着数据走 */
    if (actionsFromSpec(def)) {
      const dynBox = U.el("div", { class: "pk-actions pk-actions-dyn" });
      host.appendChild(dynBox);
      let entries = [];

      function syncDyn() {
        entries.forEach(function (e) {
          const a = e.action;
          const isPending = (st.pending === a.id);
          const txt = isPending ? String(a.pendingText || "处理中…") : a.label;
          if (e.btn.textContent !== txt) e.btn.textContent = txt;
          const dis = ACT.busy[actKeyOf(ctx, a, "")] ? true
            : ((st.pending && !isPending) ? true : !condMet(a.disabledWhen, e.item, ctx.data));
          if (e.btn.disabled !== dis) e.btn.disabled = dis;
          const on = (a.activeWhen !== undefined) ? condMet(a.activeWhen, e.item, ctx.data) : e.btn.classList.contains("is-active");
          if (on !== e.btn.classList.contains("is-active")) e.btn.classList.toggle("is-active", on);
        });
      }

      b.watch(dynBox, function (d) {
        return actionsFromItems(def, d).map(function (x) { return x.key + "|" + x.action.label; }).join(",");
      }, function (el, d) {
        const items = actionsFromItems(def, d);
        el.textContent = "";
        entries = items.map(function (x) {
          const btn = U.el("button", { class: "pk-btn", type: "button", "data-action": x.action.id });
          if (x.action.desc) btn.title = String(x.action.desc);
          btn.textContent = x.action.label;
          btn.addEventListener("click", function (ev) {
            ev.preventDefault();
            ev.stopPropagation();
            execAction(ctx, def, x.action, { item: x.item, values: { value: x.value }, st: st, onFlush: syncDyn });
          });
          el.appendChild(btn);
          return { action: x.action, btn: btn, item: x.item };
        });
        syncDyn();
      });
    }

    if (v.note) {
      const note = U.el("div", { class: "pk-note" });
      host.appendChild(note);
      b.text(note, function (d) { return fill(v.note, scopeOf(d, def), d); });
    }
    if (v.badge) {
      b.text(ctx.badgeEl, function (d) { return fill(v.badge, scopeOf(d, def), d); });
    }
    return st;
  }

  /* ================================================================
     控件（R2）：slider / number / select / color / switch
     ---------------------------------------------------------------
     · 拖动只更新界面上的数字，松手（change）才发请求（默认 submitOn:"change"）
     · body / url 里的 {value} = 当前控件值，{<控件id>} = 别的控件的值
     · valueFrom 变化会回填，但用户正在拖这个控件时不回填（不然手会被抢）
     · 写成功也不在本地记成「已生效」——值永远来自数据，后端拒绝时界面自己会退回真实值
     ================================================================ */
  const CTRL_TYPES = { slider: 1, number: 1, select: 1, color: 1, switch: 1 };

  /* 选项列表归一：[[值,显示名], …] / [{value,label}, …] / [值, …] 三种形状都收；
     m 是「字段映射」（optionsFrom 写成对象时）：{ value:"slot", label:"name", suffix:" Hz" } */
  function normOpts(list, m) {
    const out = [];
    if (!Array.isArray(list)) return out;
    const suf = (m && m.suffix) ? String(m.suffix) : "";
    function lab(v) {
      const s = (v === undefined || v === null) ? "" : String(v);
      return s + suf;
    }
    list.forEach(function (o) {
      if (Array.isArray(o)) out.push({ value: o[0], label: (o.length > 1 ? String(o[1]) : String(o[0])) + suf });
      else if (o && typeof o === "object") {
        const val = (m && m.value !== undefined) ? pickIn(o, m.value) : (o.value !== undefined ? o.value : o.id);
        const raw = (m && m.label !== undefined) ? pickIn(o, m.label) : (o.label !== undefined ? o.label : val);
        out.push({ value: val, label: lab(raw) });
      } else out.push({ value: o, label: lab(o) });
    });
    return out;
  }

  /* 选项来源：静态 options 优先；没写就用 optionsFrom 从数据里取（P3 / 1.8.1）——
     optionsFrom 可以是字符串（数据路径，值取元素自身），也可以是对象：
       { path, value:"slot", label:"name", suffix:" Hz" }（业务对象数组 / 数值数组都能映射） */
  function ctrlOptions(c, root, item) {
    if (Array.isArray(c.options) && c.options.length) return normOpts(c.options, c.optionsMap || null);
    const from = c.optionsFrom;
    if (from !== undefined && from !== null && from !== "") {
      const m = (typeof from === "string") ? { path: from } : from;
      if (!m || typeof m !== "object" || !m.path) return normOpts(c.options, null);
      let src = (item === undefined) ? undefined : pickIn(item, m.path);
      if (src === undefined && root !== undefined && root !== null) src = pick(root, m.path);
      return normOpts(src, m);
    }
    return normOpts(c.options, null);
  }

  /* 选项签名：用来判断「这批选项变了没有」，变了才重建 <select> 的 option */
  function optSig(c, root, item) {
    return ctrlOptions(c, root, item).map(function (o) {
      return String(o.value) + "\u0001" + o.label;
    }).join("\u0002");
  }

  function fillSelect(sel, c, root, item) {
    const opts = ctrlOptions(c, root, item);
    sel.textContent = "";
    opts.forEach(function (o) {
      const opt = U.el("option", { value: o.value });
      opt.textContent = o.label;
      sel.appendChild(opt);
    });
    if (!opts.length) {
      const opt = U.el("option", { value: "" });
      opt.textContent = "（没有可选项）";
      sel.appendChild(opt);
    }
    return opts;
  }

  function ctrlDefault(c) {
    if (c.type === "switch") return c.value === undefined ? false : !!c.value;
    if (c.type === "color") return /^#[0-9a-f]{6}$/i.test(String(c.value || "")) ? String(c.value).toLowerCase() : "#ffffff";
    if (c.type === "slider" || c.type === "number") {
      const n = Number(c.value);
      return isNaN(n) ? Number(c.min !== undefined ? c.min : 0) : n;
    }
    if (c.type === "select") {
      const opts = ctrlOptions(c);
      return c.value !== undefined ? c.value : (opts[0] ? opts[0].value : "");
    }
    return c.value;
  }

  function ctrlText(c, val) {
    if (c.type === "switch") return val ? "开" : "关";
    if (c.format) return fill(String(c.format), { value: val }, null);
    if (val === undefined || val === null || val === "") return "--";
    return String(val) + (c.suffix ? String(c.suffix) : "");
  }

  function mountControls(ctx, def, container) {
    const b = ctx.bind;
    const v = def.view || {};
    const list = Array.isArray(v.controls)
      ? v.controls.filter(function (c) { return c && c.id && CTRL_TYPES[c.type]; })
      : [];
    if (!list.length) return null;

    const host = container || ctx.body;
    const box = U.el("div", { class: "pk-controls" });
    host.appendChild(box);

    const st = {
      pending: "", pendingKey: "",
      vals: Object.create(null),    // 控件当前值（会作为 {value} / {<id>} 发出去）
      els: Object.create(null),
      valEls: Object.create(null),
      busy: Object.create(null),    // 用户正在拖/正在改的控件
      timers: Object.create(null)
    };

    list.forEach(function (c) {
      st.vals[c.id] = ctrlDefault(c);
      const wrap = U.el("div", { class: "pk-ctrl" });
      const lab = U.el("span", { class: "pk-ctrl-label" });
      lab.textContent = String(c.label || c.id);
      const valEl = U.el("span", { class: "pk-ctrl-val" });
      let input;
      if (c.type === "slider" || c.type === "number") {
        input = U.el("input", {
          type: c.type === "slider" ? "range" : "number",
          class: "pk-ctrl-input",
          min: c.min !== undefined ? c.min : (c.type === "slider" ? 0 : undefined),
          max: c.max !== undefined ? c.max : (c.type === "slider" ? 100 : undefined),
          step: c.step !== undefined ? c.step : (c.type === "slider" ? 1 : undefined)
        });
      } else if (c.type === "select") {
        input = U.el("select", { class: "pk-ctrl-input" });
        fillSelect(input, c, ctx.data);
        /* P3：选项来自数据（optionsFrom）时，数据一变就重建下拉，但保留用户当前的选中值 */
        if (c.optionsFrom !== undefined && c.optionsFrom !== null && c.optionsFrom !== "") {
          b.watch(input, function (d) { return optSig(c, d); }, function (el, d) {
            const keep = st.vals[c.id];
            const opts = fillSelect(el, c, d);
            let val = keep;
            let found = false;
            for (let i = 0; i < opts.length; i++) { if (String(opts[i].value) === String(keep)) { found = true; break; } }
            if (!found) val = opts[0] ? opts[0].value : "";
            st.vals[c.id] = val;
            writeEl(val);
          });
        }
      } else if (c.type === "color") {
        input = U.el("input", { type: "color", class: "pk-ctrl-input pk-ctrl-color" });
      } else {
        input = U.el("input", { type: "checkbox", class: "pk-ctrl-input pk-ctrl-switch" });
      }
      st.els[c.id] = input;
      st.valEls[c.id] = valEl;

      /* 把值写进控件（不回填时用；不派发事件，所以不会触发提交） */
      function writeEl(val) {
        if (c.type === "switch") {
          input.checked = !!val;
        } else if (c.type === "select") {
          /* 选项是动态的：当前值不在这一批选项里就退到第一个，避免下拉显示空 */
          let v = String(val === undefined || val === null ? "" : val);
          let hit = false;
          for (let i = 0; i < input.options.length; i++) {
            if (input.options[i].value === v) { hit = true; break; }
          }
          if (!hit && input.options.length) {
            v = input.options[0].value;
            st.vals[c.id] = v;
          }
          input.value = v;
          val = v;
        } else {
          input.value = String(val);
        }
        valEl.textContent = ctrlText(c, val);
      }
      writeEl(st.vals[c.id]);

      function readEl() {
        if (c.type === "switch") return input.checked;
        if (c.type === "color") return String(input.value || "").toLowerCase();
        if (c.type === "slider" || c.type === "number") {
          const n = Number(input.value);
          return isNaN(n) ? 0 : n;
        }
        return input.value;
      }

      function submitNow() {
        if (!c.action || !c.action.id || !c.action.url) return;
        const vals = Object.assign({}, st.vals);
        vals.value = st.vals[c.id];
        execAction(ctx, def, c.action, {
          item: scopeOf(ctx.data, def),
          values: vals,
          st: st,
          rowKey: c.id,
          onFlush: function () { /* 控件样式自己刷 */ }
        }).then(function () {
          /* 不管成功失败都不在本地改记成「已生效」：值始终以数据为准，
             下一次 valueFrom 回填会把界面拉回真实值（后端拒绝时就能退回去） */
        });
      }

      input.addEventListener("focus", function () { st.busy[c.id] = true; });
      input.addEventListener("blur", function () { delete st.busy[c.id]; });
      input.addEventListener("pointerdown", function () { st.busy[c.id] = true; });
      input.addEventListener("input", function () {
        st.vals[c.id] = readEl();
        valEl.textContent = ctrlText(c, st.vals[c.id]);
        if (String(c.submitOn || "change") === "input" && c.action) {
          clearTimeout(st.timers[c.id]);
          st.timers[c.id] = setTimeout(function () { submitNow(); }, 260);
        }
      });
      input.addEventListener("change", function () {
        st.vals[c.id] = readEl();
        valEl.textContent = ctrlText(c, st.vals[c.id]);
        delete st.busy[c.id];
        if (String(c.submitOn || "change") !== "never") submitNow();
      });
      input.addEventListener("pointerup", function () { delete st.busy[c.id]; });

      wrap.appendChild(lab);
      wrap.appendChild(input);
      wrap.appendChild(valEl);
      box.appendChild(wrap);

      /* valueFrom 回填：数据变了才动，用户正在拖这个控件时不动 */
      if (c.valueFrom) {
        b.watch(box, function (d) {
          const raw = pickIn(scopeOf(d, def), c.valueFrom);
          return raw === undefined || raw === null ? "" : String(raw);
        }, function (_el, d) {
          if (st.busy[c.id]) return;
          const raw = pickIn(scopeOf(d, def), c.valueFrom);
          if (raw === undefined || raw === null) return;
          let val = raw;
          if (c.type === "switch") val = !!raw;
          else if (c.type === "slider" || c.type === "number") {
            val = Number(raw);
            if (isNaN(val)) return;
          } else if (c.type === "color") {
            const s = resolveColor(raw, scopeOf(d, def)) || String(raw);
            if (!/^#[0-9a-f]{6}$/i.test(s)) return;
            val = s.toLowerCase();
          } else val = String(raw);
          st.vals[c.id] = val;
          writeEl(val);
        });
      }
    });

    /* R5：多字段一次提交 */
    if (v.form && Array.isArray(v.form.fields) && v.form.fields.length) {
      const f = v.form;
      const bar = U.el("div", { class: "pk-form" });
      const btn = U.el("button", { class: "pk-btn pk-form-submit", type: "button" });
      btn.textContent = String((f.submit && f.submit.label) || "提交");
      bar.appendChild(btn);
      box.appendChild(bar);
      b.prop(btn, "disabled", function () { return !!st.pending; });
      btn.addEventListener("click", function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        const sub = f.submit || {};
        if (!sub.url) return;
        const req = Array.isArray(f.required) ? f.required : [];
        for (let i = 0; i < req.length; i++) {
          const id = req[i];
          const val = st.vals[id];
          if (val === undefined || val === null || val === "" || val === false) {
            const c = list.filter(function (x) { return x.id === id; })[0];
            actToast("「" + ((c && c.label) || id) + "」还没填", "bad");
            return;
          }
        }
        const vals = {};
        f.fields.forEach(function (id) { if (st.vals[id] !== undefined) vals[id] = st.vals[id]; });
        if (vals.value === undefined && f.fields.length === 1) vals.value = st.vals[f.fields[0]];
        const a = {
          id: "form:" + (sub.url || ""),
          label: btn.textContent,
          method: sub.method || "POST",
          url: sub.url,
          body: sub.body,
          okText: sub.okText || f.okText,
          errText: sub.errText || f.errText,
          toastFrom: sub.toastFrom || f.toastFrom,
          errorFrom: sub.errorFrom || f.errorFrom,
          refresh: sub.refresh !== undefined ? sub.refresh : f.refresh,
          confirm: sub.confirm || f.confirm,
          timeoutMs: sub.timeoutMs || f.timeoutMs
        };
        execAction(ctx, def, a, { item: scopeOf(ctx.data, def), values: vals, st: st, rowKey: "form" });
      });
    }

    return st;
  }

  /* 行内控件（R6）：作用域是这一行，提交时的 {value} 是它自己的值，{item.xxx} 是行字段 */
  function buildRowControl(ctx, def, rb, col, rowState, cell) {
    const c = col.control;
    if (!c || !CTRL_TYPES[c.type]) return null;
    let input;
    if (c.type === "select") {
      input = U.el("select", { class: "pk-ctrl-input pk-ctrl-inline" });
      fillSelect(input, c, ctx.data, rowState.item);
      /* P3：选项来自数据时跟着数据重建（行内控件还能从「这一行」取，例如按设备类型变的功能表） */
      if (c.optionsFrom !== undefined && c.optionsFrom !== null && c.optionsFrom !== "") {
        rb.watch(input, function (x) { return optSig(c, ctx.data, x); }, function (el, x) {
          const keep = el.value;
          const opts = fillSelect(el, c, ctx.data, x);
          let hit = false;
          for (let i = 0; i < opts.length; i++) { if (String(opts[i].value) === String(keep)) { hit = true; break; } }
          el.value = hit ? String(keep) : (opts[0] ? String(opts[0].value) : "");
        });
      }
    } else if (c.type === "switch") {
      input = U.el("input", { type: "checkbox", class: "pk-ctrl-input pk-ctrl-inline" });
    } else if (c.type === "color") {
      input = U.el("input", { type: "color", class: "pk-ctrl-input pk-ctrl-inline" });
    } else {
      input = U.el("input", {
        type: c.type === "number" ? "number" : "range",
        class: "pk-ctrl-input pk-ctrl-inline",
        min: c.min !== undefined ? c.min : undefined,
        max: c.max !== undefined ? c.max : undefined,
        step: c.step !== undefined ? c.step : undefined
      });
    }
    cell.appendChild(input);

    const st = { pending: "", pendingKey: "" };
    const busy = { on: false };

    if (c.valueFrom) {
      rb.watch(cell, function (x) {
        const raw = pickIn(x, c.valueFrom);
        return (raw === undefined || raw === null) ? "" : String(raw);
      }, function (_el, x) {
        if (busy.on) return;
        const raw = pickIn(x, c.valueFrom);
        if (raw === undefined || raw === null) return;
        if (c.type === "switch") input.checked = !!raw;
        else input.value = String(raw);
      });
    }
    input.addEventListener("focus", function () { busy.on = true; });
    input.addEventListener("blur", function () { busy.on = false; });
    input.addEventListener("change", function () {
      busy.on = false;
      const a = c.action || col.action;
      if (!a || !a.id || !a.url) return;
      const raw = c.type === "switch" ? input.checked : (c.type === "number" ? Number(input.value) : input.value);
      const vals = {};
      vals.value = raw;
      execAction(ctx, def, a, {
        item: rowState.item,
        values: vals,
        st: st,
        rowKey: rowState.key + ":" + (c.id || col.key || "")
      });
    });
    return true;
  }

  /* ---------- widget: table（表格；列可以带行内控件，比如直接改档位） ---------- */
  function mountTable(ctx, def) {
    const b = ctx.bind;
    const v = def.view || {};
    const cols = Array.isArray(v.columns) ? v.columns.filter(function (c) { return c && c.key; }) : [];
    const wrap = U.el("div", { class: "pk-table" });
    ctx.body.appendChild(wrap);

    const head = U.el("div", { class: "pk-trow pk-thead" });
    cols.forEach(function (c) {
      const cell = U.el("span", { class: "pk-cell" });
      if (c.width) cell.style.flexBasis = Number(c.width) + "px";
      if (c.align) cell.style.textAlign = c.align;
      cell.textContent = String(c.label || c.key);
      head.appendChild(cell);
    });
    if (Array.isArray(v.rowActions) && v.rowActions.length) {
      const pad = U.el("span", { class: "pk-cell pk-cell-acts" });
      head.appendChild(pad);
    }
    wrap.appendChild(head);

    b.each(wrap, {
      name: "pk-trow",
      items: function (d) { return applySource(def, d, ctx.card.config) || []; },
      key: function (it, i) { return v.key ? String(pick(it, v.key)) : String(i); },
      empty: function (d) {
        return U.el("div", { class: "empty", text: d ? (def.emptyText || "暂无数据") : "等待数据…" });
      },
      row: function (it, rb, k) {
        const rowState = { item: it, key: k };
        const tr = U.el("div", { class: "pk-trow" });
        const keep = U.el("span", { class: "pk-scope", hidden: true });
        rb.text(keep, function (x) { rowState.item = x; return ""; });
        tr.appendChild(keep);
        if (v.selectedPath) rb.cls(tr, "is-sel", function (x, d) { return rowSelected(v, x, d); });

        cols.forEach(function (c) {
          const cell = U.el("span", { class: "pk-cell" });
          if (c.width) cell.style.flexBasis = Number(c.width) + "px";
          if (c.align) cell.style.textAlign = c.align;
          if (c.control && c.control.type) {
            buildRowControl(ctx, def, rb, c, rowState, cell);
          } else {
            rb.text(cell, function (x) {
              const s = readField(x, c.key, c.format, null);
              return (s === undefined || s === null) ? "--" : s;
            });
          }
          tr.appendChild(cell);
        });

        if (Array.isArray(v.rowActions) && v.rowActions.length) {
          const acts = buildRowActions(ctx, def, rb, v.rowActions, rowState);
          tr.appendChild(acts.box);
        }
        return tr;
      }
    });

    if (v.badge) {
      b.text(ctx.badgeEl, function (d) {
        const items = applySource(def, d, ctx.card.config) || [];
        const tpl = String(v.badge).replace(/{__count}/g, String(items.length));
        return fill(tpl, scopeOf(d, def), d);
      });
    }
  }

  const WIDGETS = {
    value: { mount: mountValue, size: [4, 2], min: [2, 1] },
    kv: { mount: mountKv, size: [8, 3], min: [3, 2] },
    list: { mount: mountList, size: [6, 3], min: [3, 2] },
    bars: { mount: mountList, size: [6, 3], min: [3, 2] },
    status: { mount: mountList, size: [6, 3], min: [3, 2] },
    text: { mount: mountText, size: [8, 3], min: [3, 2] },
    trend: { mount: mountTrend, size: [8, 4], min: [4, 3] },
    gauge: { mount: mountGauge, size: [4, 4], min: [2, 2] },
    table: { mount: mountTable, size: [8, 4], min: [4, 3] },
    actions: { mount: mountActions, size: [4, 2], min: [2, 2] }
  };

  /* ================================================================
     把一张卡片定义注册到 CARDS
     ================================================================ */
  function registerCard(cardDef, pack) {
    const w = WIDGETS[cardDef.widget] || WIDGETS.list;
    CARDS.register({
      type: cardDef.type,
      name: cardDef.name || cardDef.type,
      desc: cardDef.desc || ("来自卡片包「" + (pack.name || pack.id) + "」"),
      defaultSize: cardDef.size || w.size,
      minSize: cardDef.minSize || w.min,
      defaultConfig: defaultConfigOf(cardDef),
      schema: schemaFromParams(cardDef.params),
      isPackCard: true,
      packId: pack.id,
      emoji: cardDef.emoji || "",
      mount: function (ctx) {
        /* R10：sections —— 一张卡竖着分成几块，每块用自己的 widget */
        const secs = Array.isArray(cardDef.sections)
          ? cardDef.sections.filter(function (s) { return s && s.widget; })
          : null;
        if (secs && secs.length) {
          let last = null;
          secs.forEach(function (s) {
            const box = U.el("div", { class: "pk-section" });
            ctx.body.appendChild(box);
            const sdef = Object.assign({}, cardDef, s, { sections: null, view: Object.assign({}, cardDef.view, s.view) });
            const w2 = WIDGETS[sdef.widget] || WIDGETS.list;
            const sub = Object.assign({}, ctx, { body: box });
            const r = w2.mount(sub, sdef);
            if (r) last = r;
            if (sdef.view && Array.isArray(sdef.view.controls) && sdef.view.controls.length) {
              const cs = mountControls(sub, sdef, box);
              if (cs) last = cs;
            }
            if (sdef.widget !== "actions" && sdef.view && sdef.view.actions === true &&
                Array.isArray(sdef.actions) && sdef.actions.length) {
              mountActions(sub, sdef, box);
            }
          });
          if (last) CARDS.runtime.set(ctx.card.id, last);
          return;
        }
        w.mount(ctx, cardDef);
        /* R2：控件可以挂在任何 widget 底下（view.controls） */
        if (cardDef.view && Array.isArray(cardDef.view.controls) && cardDef.view.controls.length) {
          mountControls(ctx, cardDef);
        }
        /* view.actions: true —— 任意现有 widget 底下追加同一排按钮（widget 是 actions 时已经画过了） */
        if (cardDef.widget !== "actions" && cardDef.view && cardDef.view.actions === true &&
            Array.isArray(cardDef.actions) && cardDef.actions.length) {
          mountActions(ctx, cardDef);
        }
      },
      update: function (ctx) {
        const st = CARDS.runtime.get(ctx.card.id);
        if (st && st.update) st.update(ctx.data);
      }
    });
    return cardDef.type;
  }

  /* 条件校验（老写法 path+equals 与新的 in/exists/not/and/or 都收，但只允许数据比较） */
  function checkCond(label, cd, errs, depth) {
    if (cd === undefined) return;
    const d = depth || 0;
    if (!cd || typeof cd !== "object") {
      errs.push(label + " 必须是对象（{path, equals/in/gte/lte/exists} 或 {not/and/or}）");
      return;
    }
    if (cd.fn !== undefined || cd.expr !== undefined) {
      errs.push(label + " 不允许写表达式（fn/expr），只能用数据比较（equals/in/gte/lte/exists/not/and/or）");
    }
    if (d > 6) { errs.push(label + " 嵌套太深（最多 6 层）"); return; }

    const allList = Array.isArray(cd.and) ? cd.and : (Array.isArray(cd.all) ? cd.all : null);
    if (allList) {
      if (!allList.length) errs.push(label + " 的 and 里是空的");
      allList.forEach(function (x, i) { checkCond(label + " 的第 " + (i + 1) + " 个条件", x, errs, d + 1); });
      return;
    }
    const anyList = Array.isArray(cd.or) ? cd.or : (Array.isArray(cd.any) ? cd.any : null);
    if (anyList) {
      if (!anyList.length) errs.push(label + " 的 or 里是空的");
      anyList.forEach(function (x, i) { checkCond(label + " 的第 " + (i + 1) + " 个条件", x, errs, d + 1); });
      return;
    }
    if (cd.not !== undefined) { checkCond(label + " 的 not", cd.not, errs, d + 1); return; }

    if (!cd.path) errs.push(label + " 缺少 path");
    if (cd.equals === undefined && cd.in === undefined && cd.gte === undefined &&
        cd.lte === undefined && cd.exists === undefined) {
      errs.push(label + " 要写 equals / in / gte / lte / exists 其中一个");
    }
    if (cd.in !== undefined && !Array.isArray(cd.in)) errs.push(label + " 的 in 必须是数组");
    /* P1：null 选项（默认 fail） */
    if (cd["null"] !== undefined && ["fail", "zero", "pass"].indexOf(String(cd["null"])) < 0) {
      errs.push(label + " 的 null 只能是 fail / zero / pass");
    }
  }

  /* 一个动作对象校验（卡片动作 / 行内动作 / 控件动作共用；id 在同一张卡片里唯一） */
  function checkActionObj(a, label, errs, seen) {
    if (!a || typeof a !== "object") { errs.push(label + "：不是对象"); return; }
    if (!a.id) errs.push(label + "：缺少 id");
    else if (seen[a.id]) errs.push(label + "：id 重复（" + a.id + "），同一张卡片里不能重名");
    else seen[a.id] = 1;
    if (!a.label) errs.push(label + "：缺少 label");
    if (a.url === undefined || a.url === null || a.url === "") errs.push(label + "：缺少 url");
    else if (typeof a.url !== "string") errs.push(label + "：url 必须是字符串");
    else if (!/^(\{origin\}|\{host\}|\/|https?:\/\/)/i.test(a.url)) {
      errs.push(label + "：url 只能以 {origin}、{host}、/ 或 http(s):// 开头（跨域地址不允许）");
    } else if (/^https?:\/\//i.test(a.url)) {
      /* 绝对地址必须和某个已配置的数据源同源，否则就是跨域 —— 直接不让导入 */
      let o = "";
      try { o = new URL(a.url).origin; } catch (e) { o = ""; }
      if (!o || knownOrigins().indexOf(o) < 0) {
        errs.push(label + "：跨域地址不允许（" + (o || a.url) + " 不在已配置的数据源里），请改用 {origin}/... 或 /...");
      }
    }
    if (a.method !== undefined && !/^(GET|POST)$/i.test(String(a.method))) {
      errs.push(label + "：method 只支持 GET / POST（当前 " + a.method + "）");
    }
    checkCond(label + " 的 when", a.when, errs, 0);
    checkCond(label + " 的 disabledWhen", a.disabledWhen, errs, 0);
    /* P2/P4：activeWhen（别名 tone）纯样式，条件成立时给按钮加 is-active */
    checkCond(label + " 的 activeWhen", a.activeWhen, errs, 0);
    if (a.tone !== undefined) checkCond(label + " 的 tone", a.tone, errs, 0);
    if (a.headers && typeof a.headers === "object") {
      Object.keys(a.headers).forEach(function (k) {
        if (!ACT_HEADERS_OK[String(k).toLowerCase()]) {
          errs.push(label + "：headers 只允许 Content-Type / Accept（不许 " + k + "）");
        }
      });
    }
    if (a.refresh !== undefined && a.refresh !== false && a.refresh !== true &&
        typeof a.refresh !== "string" && (typeof a.refresh !== "object" || a.refresh === null)) {
      errs.push(label + "：refresh 只能是 false / \"bridge\" / \"soft\" / {mode:\"soft\",paths:[…]}");
    }
    if (a.refresh && typeof a.refresh === "object" && a.refresh.paths !== undefined) {
      if (!Array.isArray(a.refresh.paths) || a.refresh.paths.some(function (p) { return typeof p !== "string" || !p; })) {
        errs.push(label + "：refresh.paths 必须是「数据分支路径」字符串数组");
      }
    }
  }

  /* 卡片包校验 / 导入 / 导出
     ================================================================ */
  function validatePack(obj) {
    const errs = [];
    const warns = [];
    if (!obj || typeof obj !== "object") return { errs: ["不是合法的 JSON 对象"] };
    // 允许直接给单张卡片
    if (!obj.cards && obj.type) obj = { spec: SPEC, name: obj.name || obj.type, cards: [obj] };
    if (!Array.isArray(obj.cards) || !obj.cards.length) errs.push("缺少 cards 数组（至少要有一张卡片）");
    (obj.cards || []).forEach(function (c, i) {
      const at = "第 " + (i + 1) + " 张卡片";
      if (!c || typeof c !== "object") { errs.push(at + "：不是对象"); return; }
      if (!c.type) errs.push(at + "：缺少 type");
      else if (!TYPE_RE.test(c.type)) errs.push(at + "：type 只能是小写字母/数字/连字符，且≤32位（当前 " + c.type + "）");
      else if (RESERVED.indexOf(c.type) >= 0) errs.push(at + "：type " + c.type + " 与内置卡片冲突");
      if (!c.name) errs.push(at + "：缺少 name");
      if (!c.widget) errs.push(at + "：缺少 widget");
      else if (!WIDGETS[c.widget]) errs.push(at + "：widget 不支持（可用：" + Object.keys(WIDGETS).join("/") + "）");
      if (!c.source && c.widget !== "value" && c.widget !== "kv" && c.widget !== "actions") {
        if (!(c.view && (c.view.fields || c.view.value || c.view.lines))) {
          errs.push(at + "：缺少 source（数据来源）");
        }
      }
      if ((c.widget === "list" || c.widget === "bars" || c.widget === "status") && !(c.view && c.view.key)) {
        /* key 是行复用键，缺了列表每次刷新都会整排重建（会闪、丢滚动位置），所以是必填 */
        errs.push(at + "：缺少 view.key（行复用键，必填：写每行唯一且稳定的字段，比如 id / name / device）");
      }
      /* ---- 动作（可选；widget 为 actions 时必须有）---- */
      const seen = Object.create(null);
      const acts = c.actions;
      const hasFrom = !!(c.actionsFrom || (c.view && c.view.actionsFrom));
      if (acts === undefined || acts === null) {
        if (c.widget === "actions" && !hasFrom) errs.push(at + "：widget 为 actions 时至少要有一个动作（actions 数组或 actionsFrom）");
      } else if (!Array.isArray(acts)) {
        errs.push(at + "：actions 必须是数组");
      } else {
        if (c.widget === "actions" && !acts.length && !hasFrom) errs.push(at + "：widget 为 actions 时至少要有一个动作");
        acts.forEach(function (a, j) {
          checkActionObj(a, at + "：第 " + (j + 1) + " 个动作", errs, seen);
        });
      }

      /* ---- R1 行内按钮（list / bars / status / table 的行尾动作）---- */
      if (c.view && c.view.rowActions !== undefined) {
        if (!Array.isArray(c.view.rowActions)) errs.push(at + "：view.rowActions 必须是数组");
        else c.view.rowActions.forEach(function (a, j) {
          checkActionObj(a, at + "：第 " + (j + 1) + " 个行内动作（rowActions）", errs, seen);
        });
      }

      /* ---- P8 数据驱动按钮组（actionsFrom）---- */
      const af = c.actionsFrom || (c.view && c.view.actionsFrom);
      if (af !== undefined && af !== null) {
        if (typeof af !== "object" || !af.path) {
          errs.push(at + "：actionsFrom 必须是对象，且带 path（数据里那个数组的路径）");
        } else {
          if (typeof af.path !== "string") errs.push(at + "：actionsFrom.path 必须是字符串");
          checkActionObj({
            id: "actionsFrom", label: "x", method: af.method, url: af.url, body: af.body,
            headers: af.headers, when: af.when, disabledWhen: af.disabledWhen,
            activeWhen: af.activeWhen, refresh: af.refresh
          }, at + "：actionsFrom", errs, Object.create(null));
          if (af.label !== undefined && typeof af.label !== "string") errs.push(at + "：actionsFrom.label 必须是字符串");
          if (af.value !== undefined && typeof af.value !== "string") errs.push(at + "：actionsFrom.value 必须是字段名字符串");
        }
      }

      /* ---- R2 控件 ---- */
      const ctrlIds = Object.create(null);
      if (c.view && c.view.controls !== undefined && !Array.isArray(c.view.controls)) {
        errs.push(at + "：view.controls 必须是数组");
      }
      const ctrls = (c.view && Array.isArray(c.view.controls)) ? c.view.controls : [];
      ctrls.forEach(function (ct, j) {
        const at2 = at + "：第 " + (j + 1) + " 个控件";
        if (!ct || typeof ct !== "object") { errs.push(at2 + "：不是对象"); return; }
        if (!ct.id) errs.push(at2 + "：缺少 id");
        else if (ctrlIds[ct.id]) errs.push(at2 + "：id 重复（" + ct.id + "）");
        else ctrlIds[ct.id] = 1;
        if (!CTRL_TYPES[ct.type]) {
          errs.push(at2 + "：type 只能是 slider / number / select / color / switch（当前 " + ct.type + "）");
          return;
        }
        if (ct.type === "slider" || ct.type === "number") {
          if (ct.min !== undefined && ct.max !== undefined && !(Number(ct.min) < Number(ct.max))) {
            errs.push(at2 + "：min 必须小于 max");
          }
          if (ct.step !== undefined && !(Number(ct.step) > 0)) errs.push(at2 + "：step 必须大于 0");
        }
        if (ct.type === "select") {
          const hasList = Array.isArray(ct.options) && ct.options.length;
          const of = ct.optionsFrom;
          const hasFrom = (typeof of === "string" && of) || (of && typeof of === "object" && typeof of.path === "string" && of.path);
          if (!hasList && !hasFrom) errs.push(at2 + "：select 必须给 options（非空数组）或 optionsFrom（数据路径 / {path,value,label}）");
          if (of !== undefined && of !== null && of !== "") {
            if (typeof of === "string") { /* 老写法，OK */ }
            else if (typeof of !== "object" || !of.path || typeof of.path !== "string") {
              errs.push(at2 + "：optionsFrom 要么是数据路径字符串，要么是 {path,value?,label?,suffix?} 对象");
            } else {
              ["value", "label", "suffix"].forEach(function (k) {
                if (of[k] !== undefined && typeof of[k] !== "string") errs.push(at2 + "：optionsFrom." + k + " 必须是字符串");
              });
            }
          }
        }
        if (ct.type === "color" && ct.value !== undefined && !/^#[0-9a-f]{6}$/i.test(String(ct.value))) {
          errs.push(at2 + "：color 的默认值只能是 #rrggbb");
        }
        if (ct.submitOn !== undefined && ["change", "input", "never"].indexOf(String(ct.submitOn)) < 0) {
          errs.push(at2 + "：submitOn 只能是 change / input / never");
        }
        if (ct.action !== undefined) checkActionObj(ct.action, at2 + " 的动作", errs, seen);
      });

      /* ---- R5 表单（多字段一次提交）---- */
      if (c.view && c.view.form !== undefined) {
        const f = c.view.form;
        if (!f || typeof f !== "object") errs.push(at + "：view.form 必须是对象");
        else {
          if (!Array.isArray(f.fields) || !f.fields.length) errs.push(at + "：view.form.fields 必须是非空数组（控件 id）");
          else f.fields.forEach(function (idh) {
            if (!ctrlIds[idh]) errs.push(at + "：view.form.fields 里的 " + idh + " 不是已定义的控件");
          });
          if (!f.submit || typeof f.submit !== "object") errs.push(at + "：view.form.submit 必须有（{method,url,body}）");
          else {
            if (!f.submit.url) errs.push(at + "：view.form.submit 缺少 url");
            if (f.submit.method !== undefined && !/^(GET|POST)$/i.test(String(f.submit.method))) {
              errs.push(at + "：view.form.submit.method 只支持 GET / POST");
            }
          }
          if (Array.isArray(f.required)) f.required.forEach(function (idh) {
            if (!ctrlIds[idh]) errs.push(at + "：view.form.required 里的 " + idh + " 不是已定义的控件");
          });
        }
      }

      /* ---- R6 表格 ---- */
      if (c.widget === "table") {
        if (!c.view || !Array.isArray(c.view.columns) || !c.view.columns.length) {
          errs.push(at + "：widget 是 table 时必须有 view.columns（非空数组）");
        } else {
          c.view.columns.forEach(function (col, j) {
            const at2 = at + "：第 " + (j + 1) + " 列";
            if (!col || typeof col !== "object") { errs.push(at2 + "：不是对象"); return; }
            if (!col.key) errs.push(at2 + "：缺少 key");
            if (col.control && col.control.type && !CTRL_TYPES[col.control.type]) {
              errs.push(at2 + "：行内控件 type 只能是 slider / number / select / color / switch");
            }
            const ctl = col.control && (col.control.action || col.action);
            if (ctl) checkActionObj(ctl, at2 + " 的行内控件动作", errs, seen);
          });
        }
        if (!(c.view && c.view.key)) errs.push(at + "：widget 是 table 时必须有 view.key（行复用键）");
      }

      /* P10（1.8.2）：params 的 type 白名单与数值范围 */
      if (Array.isArray(c.params)) {
        const pseen = Object.create(null);
        c.params.forEach(function (p, j) {
          const at3 = at + "：第 " + (j + 1) + " 个参数";
          if (!p || typeof p !== "object" || !p.key) { errs.push(at3 + "：缺少 key"); return; }
          if (pseen[p.key]) errs.push(at3 + "：key 重复（" + p.key + "）");
          else pseen[p.key] = 1;
          const ty = p.type || "text";
          if (["text", "number", "select", "bool"].indexOf(ty) < 0) {
            errs.push(at3 + "：type 只能是 text / number / select / bool（当前 " + ty + "）");
            return;
          }
          if (ty === "number") {
            if (p.min !== undefined && isNaN(Number(p.min))) errs.push(at3 + "：min 必须是数字");
            if (p.max !== undefined && isNaN(Number(p.max))) errs.push(at3 + "：max 必须是数字");
            if (p.min !== undefined && p.max !== undefined && !(Number(p.min) < Number(p.max))) {
              errs.push(at3 + "：min 必须小于 max");
            }
            if (p.step !== undefined && !(Number(p.step) > 0)) errs.push(at3 + "：step 必须大于 0");
            if (p.default !== undefined && isNaN(Number(p.default))) errs.push(at3 + "：number 的 default 必须是数字");
          }
          if (ty === "select" && (!Array.isArray(p.options) || !p.options.length)) {
            errs.push(at3 + "：select 必须给 options（非空数组）");
          }
        });
      }

      /* §2-④：params 定义的是卡片设置表单，只有真的读 config 的 widget 才有意义（提醒，不拦） */
      if (Array.isArray(c.params) && c.params.length &&
          ["list", "bars", "status", "value", "text", "trend", "table", "actions", "kv"].indexOf(c.widget) < 0) {
        warns.push(at + "：params 是卡片设置表单，widget 是 " + c.widget + " 时不会被读取");
      }
      /* R9 提醒：selectedPath 只用来高亮，不会写数据 */
      if (c.view && c.view.selectedPath !== undefined && typeof c.view.selectedPath !== "string") {
        errs.push(at + "：view.selectedPath 必须是字符串（数据路径）");
      }
    });
    return { errs: errs, warns: warns, pack: obj };
  }

  function normalizePack(obj) {
    const pack = {
      id: "pack-" + Date.now().toString(36) + Math.floor(Math.random() * 1e4).toString(36),
      spec: obj.spec || SPEC,
      name: obj.name || "未命名卡片包",
      author: obj.author || "",
      importedAt: new Date().toISOString(),
      cards: obj.cards || []
    };
    return pack;
  }

  /* 注册一个包里所有卡片；同 type 覆盖（先注销旧的） */
  function registerPack(pack) {
    const types = [];
    (pack.cards || []).forEach(function (c) {
      if (CARDS.get(c.type)) CARDS.unregister(c.type);
      types.push(registerCard(c, pack));
    });
    pack.types = types;
    return types;
  }

  function unregisterPack(pack) {
    (pack.types || []).forEach(function (t) {
      // 只注销属于本包的（避免误删别人注册的同名 type）
      const def = CARDS.get(t);
      if (def && def.packId === pack.id) CARDS.unregister(t);
    });
  }

  const PACKS = {
    SPEC: SPEC,
    SPEC_V2: SPEC_V2,
    WIDGETS: Object.keys(WIDGETS),
    pick: pick,
    fill: fill,
    condMet: condMet,
    resolveTarget: resolveTarget,
    fmtValue: fmtValue,
    resolveColor: resolveColor,
    validate: validatePack,
    normalize: normalizePack,
    registerPack: registerPack,
    unregisterPack: unregisterPack,
    registerCard: registerCard,

    /* 从持久化配置里恢复所有卡片包 */
    restoreAll: function () {
      const packs = (CFG.data.packs || []);
      let n = 0;
      packs.forEach(function (p) { n += registerPack(p).length; });
      return n;
    },

    /* 导入：解析文本 → 校验 → 存盘 → 注册 */
    importText: function (text) {
      let obj;
      try {
        obj = JSON.parse(String(text));
      } catch (e) {
        return { ok: false, error: "JSON 解析失败：" + e.message };
      }
      const v = validatePack(obj);
      if (v.errs.length) return { ok: false, error: v.errs.join("\n") };
      const pack = normalizePack(v.pack);
      if (!Array.isArray(CFG.data.packs)) CFG.data.packs = [];
      CFG.data.packs.push(pack);
      const types = registerPack(pack);
      CFG.save();
      /* warns 只是提醒（比如 params 写了但这个 widget 不用），不拦导入 */
      return { ok: true, pack: pack, types: types, warns: v.warns || [] };
    },

    /* 删除一个卡片包：同时移除布局里用到的实例 */
    remove: function (packId) {
      const packs = CFG.data.packs || [];
      const pack = packs.filter(function (p) { return p.id === packId; })[0];
      if (!pack) return { ok: false, error: "找不到该卡片包" };
      unregisterPack(pack);
      const types = pack.types || [];
      const removed = [];
      (CFG.data.cards || []).slice().forEach(function (c) {
        if (types.indexOf(c.type) >= 0) { removed.push(c.id); }
      });
      CFG.data.cards = (CFG.data.cards || []).filter(function (c) { return types.indexOf(c.type) < 0; });
      CFG.data.packs = packs.filter(function (p) { return p.id !== packId; });
      CFG.save();
      return { ok: true, pack: pack, removedCards: removed };
    },

    /* 导出：把当前所有导入的卡片包拼成一个 JSON 字符串（统一输出 v2） */
    exportAll: function () {
      return JSON.stringify({
        spec: SPEC_V2,
        name: "导出的卡片包",
        cards: (CFG.data.packs || []).reduce(function (acc, p) { return acc.concat(p.cards || []); }, [])
      }, null, 2);
    },

    /* 一张"导入就能立刻看到效果"的示例卡片包（字段都是 NavBridge 真实字段） */
    exampleText: function () {
      return JSON.stringify({
        spec: SPEC,
        name: "示例卡片包",
        author: "卡片包示例",
        cards: [
          {
            type: "uptime-big",
            name: "运行时长",
            desc: "本机开机时长（大字卡片示例）",
            emoji: "⏱",
            size: [3, 3],
            widget: "value",
            source: { path: "system" },
            view: {
              value: "uptime_s",
              format: { fn: "dur" },
              label: "已连续运行",
              badge: "{hostname}"
            }
          },
          {
            type: "disk-usage",
            name: "磁盘占用条",
            desc: "各盘符用量（进度条列表示例）",
            emoji: "💾",
            size: [6, 3],
            widget: "bars",
            source: { path: "disks" },
            view: {
              key: "device",
              primary: "{device}",
              secondary: "{fstype}  {label}",
              value: "percent",
              format: { fn: "num", decimals: 1, suffix: "%" },
              bar: { value: "percent", max: 100 },
              color: { by: "percent", mode: "load" },
              badge: "{__count} 个卷",
              tags: [{ text: "余 {free_gb} GB" }]
            }
          },
          {
            type: "tunnel-status",
            name: "后台服务状态",
            desc: "隧道 / VPN 开关（状态灯列表示例）",
            emoji: "🔌",
            size: [6, 3],
            widget: "status",
            source: { path: "tunnels" },
            view: {
              key: "id",
              primary: "{name}",
              secondary: "{desc}",
              value: "process_count",
              format: { fn: "num", suffix: " 进程" },
              status: { path: "running", okWhen: true },
              color: { by: "running", map: { "true": "ok", "false": "bad" } },
              badge: "{__count} 项"
            }
          },
          {
            type: "mc-port-list",
            name: "MC 端口延迟",
            desc: "端口探测结果（带状态灯的列表示例）",
            emoji: "🎮",
            size: [8, 3],
            widget: "list",
            source: { path: "mc_ports" },
            view: {
              key: "name",
              primary: "{name}",
              secondary: "{host}:{port}",
              value: "latency_ms",
              format: { fn: "num", decimals: 1, suffix: " ms" },
              status: { path: "state", okWhen: "up" },
              tags: [{ text: "延迟 {latency_ms} ms" }]
            }
          },
          {
            type: "svc-actions-demo",
            name: "服务控制（动作示例）",
            desc: "点按钮直接发请求：GET / POST、确认、失败提示都在这里演示",
            emoji: "🎛",
            size: [4, 2],
            minSize: [3, 2],
            widget: "actions",
            source: { path: "system" },
            view: {
              fields: [
                { label: "主机", path: "hostname" },
                { label: "负载", path: "load_avg_1", format: { fn: "fixed", decimals: 2 } }
              ],
              note: "动作只允许同一个数据源下的地址",
              badge: "动作示例"
            },
            actions: [
              {
                id: "ping",
                label: "探一下",
                desc: "GET 一下总览接口，看后端还活着没",
                method: "GET",
                url: "{origin}/api/ext/overview",
                okText: "接口正常",
                errText: "接口不通",
                timeoutMs: 4000
              }
            ]
          }
        ]
      }, null, 2);
    },

    /* 生成一段符合 v2 契约的 JS 卡片骨架，方便"别人写卡片"时起手 */
    jsTemplate: function (type, name, size) {
      type = type || "my-card";
      name = name || "我的卡片";
      const s = size || [4, 2];
      return [
        "/* 把这段贴到 js/cards-custom.js，或另存为 js/cards-extra/" + type + ".js",
        "   并在 newtab.html 里加一行 <script src=\"js/cards-extra/" + type + ".js\"></script>",
        "   然后在 edge://extensions 点「重新加载」即可。",
        "   契约见 docs/CARD-AUTHORING.md（卡片规范 v2）。 */",
        "CARDS.register({",
        "  type: \"" + type + "\",",
        "  name: \"" + name + "\",",
        "  desc: \"一句话说明\",",
        "  defaultSize: [" + s[0] + ", " + s[1] + "],",
        "  minSize: [2, 1],",
        "  defaultConfig: { onlyActive: true },",
        "  schema: [",
        "    { key: \"onlyActive\", label: \"只显示活动的\", type: \"bool\", default: true }",
        "  ],",
        "",
        "  mount: function (ctx) {",
        "    const b = ctx.bind;",
        "    const wrap = U.el(\"div\", { class: \"pk-list\" });",
        "    ctx.body.appendChild(wrap);",
        "",
        "    b.each(wrap, {",
        "      name: \"row\",",
        "      items: function (d) { return (d && d.xxx) || []; },   // ← 换成真实字段",
        "      key: function (it) { return it.id; },                // ← 稳定键",
        "      empty: function (d) { return U.el(\"div\", { class: \"empty\", text: d ? \"暂无数据\" : \"等待数据…\" }); },",
        "      row: function (it, rb) {",
        "        const main = U.el(\"span\", { class: \"pk-row-main\" });",
        "        const val = U.el(\"span\", { class: \"pk-row-val\" });",
        "        rb.text(main, function (x) { return x.name; });",
        "        rb.text(val, function (x) { return U.num(x.value, 1); });",
        "        return U.el(\"div\", { class: \"pk-row-top\" }, [main, val]);",
        "      }",
        "    });",
        "",
        "    b.text(ctx.badgeEl, function (d) { return ((d && d.xxx) || []).length + \" 项\"; });",
        "  }",
        "});",
        ""
      ].join("\n");
    }
  };

  window.PACKS = PACKS;
})();
