/* cards.js —— 卡片注册表与全部内置卡片渲染器
   ==================================================================
   v2 契约（与 v1 的关键区别）：
     · mount(ctx)  —— 只在创建 / 配置变化时调用一次，负责搭好静态 DOM 并**声明绑定**
     · update(ctx) —— 每次数据刷新前调用（可选），用于画布重绘、选中项解析等命令式逻辑
     · 数据写入一律通过 ctx.bind.*（Binder），只有值真的变了才碰 DOM
       → 数据只是"被引用"，不会整块重建，不闪烁、不丢滚动位置/悬停/焦点
   新增卡片见 docs/CARD-SPEC.md
   ================================================================== */
(function () {
  "use strict";

  const REG = new Map();
  const ORDER = [];

  const CARDS = {
    register: function (def) {
      if (!def || !def.type) throw new Error("card.type required");
      REG.set(def.type, def);
      if (ORDER.indexOf(def.type) < 0) ORDER.push(def.type);
      return def;
    },
    get: function (type) { return REG.get(type) || null; },
    list: function () { return ORDER.map(function (t) { return REG.get(t); }); },
    /* 注销卡片类型（卡片包被删除时用）。会一并清掉它的运行态。 */
    unregister: function (type) {
      if (!REG.has(type)) return false;
      REG.delete(type);
      const i = ORDER.indexOf(type);
      if (i >= 0) ORDER.splice(i, 1);
      CARDS.runtime.forEach(function (v, k) {
        if (String(k).indexOf(type + ":") === 0) CARDS.runtime.delete(k);
      });
      return true;
    },
    runtime: new Map()
  };

  /* ---------------- 公共小工具 ---------------- */
  function runtimeOf(ctx) { return CARDS.runtime.get(ctx.card.id) || null; }

  function emptyNode(text) { return U.el("div", { class: "empty", text: text || "暂无数据" }); }

  /* 当整包数据缺失时显示的兜底块；mainEl 会在有数据时才显示 */
  function withErrorState(ctx, mainEl) {
    const err = U.el("div", { class: "card-err" }, [
      U.el("b", { text: "数据不可用" }),
      U.el("span", { class: "msg" })
    ]);
    ctx.bind.text(U.q(err, ".msg"), function () { return ctx.errorText || "本地监控桥未连接"; });
    ctx.bind.show(err, function (d) { return !d; });
    if (mainEl) ctx.bind.show(mainEl, function (d) { return !!d; });
    ctx.body.appendChild(err);
    return err;
  }

  /* ================================================================
     1) gauge —— 环形仪表（CPU / 内存）
     ================================================================ */
  CARDS.register({
    type: "gauge",
    name: "占用仪表",
    desc: "CPU 或内存的实时占用环形仪表",
    defaultSize: [4, 4],
    minSize: [2, 2],
    defaultConfig: { metric: "cpu" },
    schema: [
      { key: "metric", label: "监控指标", type: "select",
        options: [["cpu", "CPU 占用"], ["mem", "内存占用"]], default: "cpu" }
    ],
    mount: function (ctx) {
      const b = ctx.bind;
      const isMem = function () { return ctx.card.config.metric === "mem"; };
      const R = 42, C = 2 * Math.PI * R;

      const wrap = U.el("div", { class: "gauge-wrap" });
      wrap.appendChild(U.frag(
        '<div class="gauge">' +
          '<svg viewBox="0 0 100 100" preserveAspectRatio="xMidYMid meet">' +
            '<circle class="trk" cx="50" cy="50" r="' + R + '" fill="none" stroke-width="8"></circle>' +
            '<circle class="val" cx="50" cy="50" r="' + R + '" fill="none" stroke-width="8" ' +
              'stroke-dasharray="' + C.toFixed(2) + '" stroke-dashoffset="' + C.toFixed(2) + '"></circle>' +
          '</svg>' +
          '<div class="gauge-txt">' +
            '<div class="gauge-num"><span data-role="n">--</span><small>%</small></div>' +
            '<div class="gauge-cap"></div>' +
          '</div>' +
        '</div>'
      ));
      const foot = U.el("div", { class: "trend-legend trend-foot" },
        [U.el("span", { dataset: { role: "f1" } }), U.el("span", { dataset: { role: "f2" } })]);
      ctx.body.appendChild(wrap);
      ctx.body.appendChild(foot);

      const val = U.q(ctx.body, ".val");
      const num = U.q(ctx.body, '[data-role="n"]');
      const cap = U.q(ctx.body, ".gauge-cap");
      const f1 = U.q(ctx.body, '[data-role="f1"]');
      const f2 = U.q(ctx.body, '[data-role="f2"]');

      function metric(d) {
        const s = d && d.system;
        if (!s) return null;
        return isMem() ? s.mem_pct : s.cpu_pct;
      }

      b.text(ctx.titleEl, function () { return isMem() ? "内存占用" : "CPU 占用"; });
      b.text(ctx.badgeEl, function (d) {
        const s = d && d.system;
        if (!s) return "--";
        return isMem() ? U.mb(s.mem_total_mb) : (s.cpu_cores + " 核");
      });
      b.attr(val, "stroke-dashoffset", function (d) {
        const p = Math.max(0, Math.min(100, metric(d) || 0));
        return (C * (1 - p / 100)).toFixed(2);
      });
      b.attr(val, "stroke", function (d) { return U.loadColor(metric(d)); });
      b.text(num, function (d) { const p = metric(d); return p == null ? "--" : U.num(p, 1); });
      b.text(cap, function () { return isMem() ? "物理内存" : "全核平均"; });
      b.text(f1, function (d) {
        const s = d && d.system;
        if (!s) return "等待数据…";
        return isMem()
          ? (U.mb(s.mem_used_mb) + " / " + U.mb(s.mem_total_mb))
          : (s.proc_count + " 个进程 · 开机 " + U.dur(s.uptime_s));
      });
      b.text(f2, function (d) {
        const h = d && d.history;
        if (!h || !h.peak || !h.avg) return "";
        const k = isMem() ? "mem" : "cpu";
        return "峰值 " + U.pct(h.peak[k]) + " · 均值 " + U.pct(h.avg[k]);
      });
      b.show(f2, function (d) { return !!(d && d.history && d.history.peak); });

      withErrorState(ctx, wrap);
    }
  });

  /* ================================================================
     2) trend —— CPU/内存 时间轴曲线
     ================================================================ */
  CARDS.register({
    type: "trend",
    name: "占用时间轴",
    desc: "CPU / 内存 占用率随时间变化的折线图",
    defaultSize: [8, 4],
    minSize: [4, 3],
    defaultConfig: { minutes: 60, points: 220, showCpu: true, showMem: true },
    schema: [
      { key: "minutes", label: "时间窗口（分钟）", type: "number", default: 60,
        hint: "改这里只影响卡片自己的显示；服务端窗口在 ProcWatch 的 nav.history_minutes" },
      { key: "points", label: "最大采样点", type: "number", default: 220 },
      { key: "showCpu", label: "显示 CPU", type: "bool", default: true },
      { key: "showMem", label: "显示内存", type: "bool", default: true }
    ],
    mount: function (ctx) {
      const b = ctx.bind;
      ctx.body.appendChild(U.frag(
        '<div class="trend">' +
          '<div class="trend-legend">' +
            '<span><i style="background:#4f9cff"></i>CPU <b data-role="lcv">--</b>' +
              ' · 峰 <span data-role="lcp">--</span> · 均 <span data-role="lca">--</span></span>' +
            '<span><i style="background:#3ddc97"></i>内存 <b data-role="lmv">--</b>' +
              ' · 峰 <span data-role="lmp">--</span> · 均 <span data-role="lma">--</span></span>' +
            '<span data-role="lw" style="margin-left:auto;color:#66748f"></span>' +
          '</div>' +
          '<div class="trend-canvas-wrap"><canvas></canvas><div class="trend-tip" style="display:none"></div></div>' +
          '<div class="trend-ticks"><span data-role="t1"></span><span data-role="t2"></span><span data-role="t3"></span></div>' +
        '</div>'
      ));
      const wrap = U.q(ctx.body, ".trend-canvas-wrap");
      const canvas = U.q(ctx.body, "canvas");
      const tip = U.q(ctx.body, ".trend-tip");

      const st = { pts: [], hover: -1, box: null, sig: "", need: true };
      CARDS.runtime.set(ctx.card.id, st);

      const ro = new ResizeObserver(function () { st.need = true; draw(ctx, st, wrap, canvas, tip); });
      ro.observe(wrap);
      ctx.onDestroy(function () {
        ro.disconnect();
        wrap.removeEventListener("pointermove", onMove);
        wrap.removeEventListener("pointerleave", onLeave);
        CARDS.runtime.delete(ctx.card.id);
      });

      function seriesOn(d, which) {
        const cfg = ctx.card.config;
        if (which === "cpu" && cfg.showCpu === false) return false;
        if (which === "mem" && cfg.showMem === false) return false;
        return true;
      }
      st.seriesOn = seriesOn;

      function onMove(e) {
        const box = st.box;
        if (!box || st.pts.length < 2) return;
        const r = wrap.getBoundingClientRect();
        const ratio = Math.max(0, Math.min(1, ((e.clientX - r.left) - box.padL) / box.iw));
        st.hover = Math.round(ratio * (st.pts.length - 1));
        const p = st.pts[st.hover];
        tip.style.display = "block";
        tip.style.left = Math.max(52, Math.min(r.width - 52, box.padL + ratio * box.iw)) + "px";
        tip.style.top = Math.max(30, Math.min(r.height, r.height * (1 - p[1] / 100))) + "px";
        tip.innerHTML = '<div class="t">' + U.hhmmss(p[0]) + '</div>' +
          '<div><i style="display:inline-block;width:8px;height:8px;border-radius:2px;background:#4f9cff;margin-right:6px"></i>CPU <b>' + U.pct(p[1]) + '</b></div>' +
          '<div><i style="display:inline-block;width:8px;height:8px;border-radius:2px;background:#3ddc97;margin-right:6px"></i>内存 <b>' + U.pct(p[2]) + '</b></div>';
        draw(ctx, st, wrap, canvas, tip);
      }
      function onLeave() { st.hover = -1; tip.style.display = "none"; draw(ctx, st, wrap, canvas, tip); }
      wrap.addEventListener("pointermove", onMove);
      wrap.addEventListener("pointerleave", onLeave);

      b.text(ctx.badgeEl, function (d) {
        const h = d && d.history;
        return ((h && h.minutes) || ctx.card.config.minutes || 60) + " min";
      });
      /* 图例拆成独立文本绑定：任何一次刷新都只改文字，节点结构永远不变 */
      function lastVal(d, idx) {
        const p = d && d.history && d.history.points;
        return p && p.length ? p[p.length - 1][idx] : null;
      }
      [["lcv", "cpu", 1, lastVal], ["lcp", "cpu", 1, function (d) { return d && d.history && d.history.peak ? d.history.peak.cpu : null; }],
       ["lca", "cpu", 1, function (d) { return d && d.history && d.history.avg ? d.history.avg.cpu : null; }],
       ["lmv", "mem", 2, lastVal], ["lmp", "mem", 2, function (d) { return d && d.history && d.history.peak ? d.history.peak.mem : null; }],
       ["lma", "mem", 2, function (d) { return d && d.history && d.history.avg ? d.history.avg.mem : null; }]
      ].forEach(function (spec) {
        const el = U.q(ctx.body, '[data-role="' + spec[0] + '"]');
        const idx = spec[2];
        b.text(el, function (d) { return U.pct(spec[3](d, idx)); });
      });
      b.text(U.q(ctx.body, '[data-role="lw"]'), function (d) {
        const h = d && d.history, p = (h && h.points) || [];
        if (!p.length) return "正在采集…";
        return ((h.minutes || 60) + " 分钟窗口 · " + p.length + " 点");
      });
      b.text(U.q(ctx.body, '[data-role="t1"]'), function (d) {
        const p = ((d && d.history && d.history.points) || []);
        return p.length > 1 ? U.hhmm(p[0][0]) : "";
      });
      b.text(U.q(ctx.body, '[data-role="t2"]'), function (d) {
        const p = ((d && d.history && d.history.points) || []);
        return p.length > 1 ? U.hhmm(Math.round((p[0][0] + p[p.length - 1][0]) / 2)) : "";
      });
      b.text(U.q(ctx.body, '[data-role="t3"]'), function (d) {
        const p = ((d && d.history && d.history.points) || []);
        return p.length > 1 ? U.hhmm(p[p.length - 1][0]) : "";
      });
      // 悬停竖线依赖 hover 状态，用 raw 让它在每次 flush 后重绘（只重绘画布，不动 DOM）
      b.raw(canvas, function () { if (st.hover >= 0) draw(ctx, st, wrap, canvas, tip); });

      withErrorState(ctx, wrap.parentNode);
      draw(ctx, st, wrap, canvas, tip);
    },
    update: function (ctx) {
      const st = runtimeOf(ctx);
      if (!st) return;
      const h = ctx.data && ctx.data.history;
      const pts = (h && h.points) || [];
      const sig = pts.length + "|" + (pts.length ? pts[pts.length - 1][0] : 0);
      st.pts = pts;
      if (st.sig !== sig) { st.sig = sig; st.need = true; }
    }
  });

  function draw(ctx, st, wrap, canvas, tip) {
    const r = wrap.getBoundingClientRect();
    const w = Math.max(40, Math.floor(r.width));
    const h = Math.max(30, Math.floor(r.height));
    const dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
    }
    const g = canvas.getContext("2d");
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);

    const pts = st.pts;
    const padL = 30, padR = 8, padT = 8, padB = 6;
    const iw = w - padL - padR, ih = h - padT - padB;

    g.font = "10px 'Segoe UI', sans-serif";
    g.textBaseline = "middle";
    for (let i = 0; i <= 4; i++) {
      const y = padT + ih * (i / 4);
      g.strokeStyle = "rgba(255,255,255,.12)";
      g.lineWidth = 1;
      g.beginPath(); g.moveTo(padL, y + 0.5); g.lineTo(padL + iw, y + 0.5); g.stroke();
      g.fillStyle = "rgba(147,163,196,.9)";
      g.textAlign = "right";
      g.fillText(String(100 - i * 25), padL - 6, y);
    }
    if (pts.length < 2) {
      g.fillStyle = "rgba(147,163,196,.85)";
      g.textAlign = "center";
      g.fillText("正在采集…", padL + iw / 2, padT + ih / 2);
      st.need = false;
      return;
    }

    const t0 = pts[0][0], t1 = pts[pts.length - 1][0];
    const span = Math.max(1, t1 - t0);
    const X = function (ts) { return padL + (ts - t0) / span * iw; };
    const Y = function (v) { return padT + (1 - Math.max(0, Math.min(100, v)) / 100) * ih; };

    function hexA(hex, a) {
      const m = /^#([0-9a-f]{6})$/i.exec(hex || "");
      if (!m) return hex;
      const n = parseInt(m[1], 16);
      return "rgba(" + ((n >> 16) & 255) + "," + ((n >> 8) & 255) + "," + (n & 255) + "," + a + ")";
    }

    function series(idx, color, fill) {
      g.beginPath();
      for (let i = 0; i < pts.length; i++) {
        const x = X(pts[i][0]), y = Y(pts[i][idx]);
        if (i === 0) g.moveTo(x, y); else g.lineTo(x, y);
      }
      g.strokeStyle = color; g.lineWidth = 2.4; g.lineJoin = "round"; g.lineCap = "round";
      g.shadowColor = hexA(color, .5); g.shadowBlur = 10;
      g.stroke();
      g.shadowBlur = 0;
      if (fill) {
        g.lineTo(X(t1), padT + ih);
        g.lineTo(X(t0), padT + ih);
        g.closePath();
        const grad = g.createLinearGradient(0, padT, 0, padT + ih);
        grad.addColorStop(0, fill); grad.addColorStop(1, "rgba(0,0,0,0)");
        g.fillStyle = grad; g.fill();
      }
      // 末点实心圆
      const lx = X(pts[pts.length - 1][0]), ly = Y(pts[pts.length - 1][idx]);
      g.beginPath(); g.arc(lx, ly, 3.2, 0, Math.PI * 2);
      g.fillStyle = color; g.shadowColor = hexA(color, .6); g.shadowBlur = 8; g.fill(); g.shadowBlur = 0;
    }
    if (st.seriesOn ? st.seriesOn(ctx.data, "cpu") : true) series(1, "#4f9cff", "rgba(79,156,255,.28)");
    if (st.seriesOn ? st.seriesOn(ctx.data, "mem") : true) series(2, "#3ddc97", "rgba(61,220,151,.20)");

    if (st.hover >= 0 && st.hover < pts.length) {
      const x = X(pts[st.hover][0]);
      g.strokeStyle = "rgba(255,255,255,.28)";
      g.setLineDash([3, 3]);
      g.beginPath(); g.moveTo(x, padT); g.lineTo(x, padT + ih); g.stroke();
      g.setLineDash([]);
      [1, 2].forEach(function (idx) {
        if (st.seriesOn && !st.seriesOn(ctx.data, idx === 1 ? "cpu" : "mem")) return;
        g.beginPath();
        g.arc(x, Y(pts[st.hover][idx]), 3, 0, Math.PI * 2);
        g.fillStyle = idx === 1 ? "#4f9cff" : "#3ddc97";
        g.fill();
      });
    }
    st.box = { padL: padL, iw: iw, t0: t0, span: span, w: w, h: h };
    st.need = false;
  }

  /* ================================================================
     3) host —— 主机信息
     ================================================================ */
  const HOST_FIELDS = {
    hostname: ["主机名", function (s) { return s.hostname || "--"; }],
    os: ["操作系统", function (s) { return s.os || "--"; }],
    cpu: ["处理器", function (s) { return s.cpu_cores + " 逻辑核 / " + s.cpu_cores_physical + " 物理核"; }],
    mem: ["物理内存", function (s) { return U.mb(s.mem_total_mb); }],
    uptime: ["运行时长", function (s) { return U.dur(s.uptime_s); }],
    boot: ["开机时间", function (s) { return s.boot_time ? new Date(s.boot_time * 1000).toLocaleString("zh-CN") : "--"; }],
    proc: ["进程数", function (s) { return String(s.proc_count); }],
    sample: ["采样", function (s) { return (s.sample_interval_s || 2) + " 秒 / 次"; }],
    source: ["数据源", function (s, _d, c) { const k = c && c.card ? BRIDGE.sourceOf(c.card) : null; return (BRIDGE.labelOf(k) || "数据源") + " · " + (BRIDGE.originFor(k) || "未配置"); }]
  };

  CARDS.register({
    type: "host",
    name: "主机信息",
    desc: "主机名、系统、运行时长、进程数等",
    defaultSize: [8, 3],
    minSize: [3, 2],
    defaultConfig: { fields: "hostname,os,cpu,mem,uptime,proc,sample,source" },
    schema: [
      { key: "fields", label: "显示字段（逗号分隔）", type: "text",
        default: "hostname,os,cpu,mem,uptime,proc,sample,source",
        hint: "可选：hostname / os / cpu / mem / uptime / proc / sample / source / boot" }
    ],
    mount: function (ctx) {
      const b = ctx.bind;
      const kv = U.el("div", { class: "kv" });
      ctx.body.appendChild(kv);

      const keys = String(ctx.card.config.fields || "").split(",")
        .map(function (s) { return s.trim(); }).filter(Boolean);

      keys.forEach(function (k) {
        const spec = HOST_FIELDS[k];
        if (!spec) return;
        const v = U.el("div", { class: "kv-v" });
        kv.appendChild(U.el("div", { class: "kv-item" },
          [U.el("div", { class: "kv-k", text: spec[0] }), v]));
        b.text(v, function (d, _d, c) {
          const s = d && d.system;
          if (!s) return "--";
          return spec[1](s, d, c);
        });
      });

      b.text(ctx.badgeEl, function (d) {
        const s = d && d.system;
        return s ? U.dur(s.uptime_s) : "--";
      });
      withErrorState(ctx, kv);
    }
  });

  /* ================================================================
     5) mcsm —— MCSM 实例状态 + 日志
     ================================================================ */
  CARDS.register({
    type: "mcsm",
    name: "MCSM 实例与日志",
    desc: "MCSManager 面板实例运行状态、在线人数与最近日志",
    defaultSize: [10, 6],
    minSize: [4, 3],
    defaultConfig: { uuid: "", logLines: 10 },
    schema: [
      { key: "uuid", label: "固定实例（留空=自动，可点标签切换）", type: "text", default: "" },
      { key: "logLines", label: "显示日志行数", type: "number", default: 10 }
    ],
    mount: function (ctx) {
      const b = ctx.bind;
      ctx.body.appendChild(U.frag(
        '<div class="tabs" data-role="tabs"></div>' +
        '<div class="inst-meta" data-role="meta"></div>' +
        '<pre class="log" data-role="log"></pre>'
      ));
      const tabsEl = U.q(ctx.body, '[data-role="tabs"]');
      const metaEl = U.q(ctx.body, '[data-role="meta"]');
      const logEl = U.q(ctx.body, '[data-role="log"]');

      const st = { active: ctx.card.config.uuid || "", logSig: "" };
      CARDS.runtime.set(ctx.card.id, st);
      ctx.onDestroy(function () { CARDS.runtime.delete(ctx.card.id); });

      st.instances = function (d) { return ((d && d.mcsm && d.mcsm.instances) || []); };
      st.current = function (d) {
        const list = st.instances(d);
        let t = list.filter(function (i) { return i.uuid === st.active || i.name === st.active; })[0];
        if (!t) {
          t = list.filter(function (i) { return i.running; })[0] || list[0];
          if (t) st.active = t.uuid;
        }
        return t;
      };

      /* --- 实例标签 --- */
      b.each(tabsEl, {
        name: "tab",
        items: st.instances,
        key: function (i) { return i.uuid; },
        row: function (i, rb) {
          const dot = U.el("span", { class: "dot" });
          const nm = U.el("span");
          const btn = U.el("button", { class: "tab" }, [dot, nm]);
          rb.text(nm, function (it) { return it.name; });
          rb.cls(dot, "ok", function (it) { return !!it.running; });
          rb.cls(dot, "bad", function (it) { return !it.running; });
          rb.cls(btn, "on", function (it) { return it.uuid === st.active; });
          btn.addEventListener("click", function () {
            st.active = i.uuid;
            ctx.card.config.uuid = i.uuid;
            CFG.saveSoon();
            ctx.flush();
          });
          return btn;
        }
      });

      /* --- 关键指标 --- */
      function metaItems(d) {
        const m = d && d.mcsm;
        if (!m || !m.online) return [];
        const t = st.current(d);
        if (!t) return [];
        const out = [{ key: "status", k: "状态", v: t.running ? "运行中" : "已停止" }];
        if (t.version) out.push({ key: "ver", k: "版本", v: t.version });
        if (t.players != null) out.push({ key: "players", k: "在线", v: t.players + (t.max_players ? " / " + t.max_players : "") });
        if (t.latency != null) out.push({ key: "lat", k: "延迟", v: t.latency + " ms" });
        out.push({ key: "panel", k: "面板", v: m.version || "--" });
        return out;
      }
      b.each(metaEl, {
        name: "meta",
        items: metaItems,
        key: function (x) { return x.key; },
        row: function (x, rb) {
          const kEl = U.el("span", { class: "mk" });
          const vEl = U.el("b", { class: "mv" });
          const span = U.el("span", {}, [kEl, document.createTextNode(" "), vEl]);
          rb.text(kEl, function (it) { return it.k; });
          rb.text(vEl, function (it) { return it.v; });
          return span;
        }
      });

      /* --- 日志 --- */
      function logLines(d) {
        const m = d && d.mcsm;
        if (!m || !m.online) return [];
        const t = st.current(d);
        if (!t) return [];
        const logs = ((m.logs || {})[t.uuid]) || [];
        const n = Math.max(1, Number(ctx.card.config.logLines) || 10);
        return logs.slice(-n).map(function (line) { return { text: line }; });
      }
      b.each(logEl, {
        name: "logline",
        items: logLines,
        key: function (l) { return l.text; },
        row: function (l, rb) {
          const span = U.el("span", { class: "l" });
          rb.text(span, function (it) { return it.text; });
          rb.cls(span, "err", function (it) { return /ERROR|Exception|Caused by|FAILED/i.test(it.text); });
          rb.cls(span, "warn", function (it) {
            return !/ERROR|Exception|Caused by|FAILED/i.test(it.text) && /WARN/i.test(it.text);
          });
          rb.cls(span, "ok", function (it) { return /Done \(|Server started|启动完成/i.test(it.text); });
          return span;
        }
      });
      // 日志变化时贴底（用户手动往上翻则不打扰）
      b.raw(logEl, function (el, d) {
        const lines = logLines(d);
        const sig = lines.length + "|" + (lines.length ? lines[lines.length - 1].text : "");
        if (st.logSig === sig) return;
        const first = st.logSig === "";
        st.logSig = sig;
        const atBottom = (el.scrollHeight - el.scrollTop - el.clientHeight) < 28;
        if (first || atBottom) el.scrollTop = el.scrollHeight;
      });

      b.text(ctx.badgeEl, function (d) {
        const m = d && d.mcsm;
        if (!m) return "--";
        if (!m.enabled) return "未启用";
        if (!m.online) return "离线";
        const list = m.instances || [];
        return list.filter(function (i) { return i.running; }).length + "/" + list.length + " 运行中";
      });

      /* --- 离线说明 --- */
      const note = U.el("div", { class: "card-err" }, [U.el("b"), U.el("span", { class: "msg" })]);
      b.text(U.q(note, "b"), function (d) {
        const m = d && d.mcsm;
        if (!m || m.online || m.enabled === false) return "";
        return "无法连接 MCSM 面板";
      });
      b.text(U.q(note, ".msg"), function (d) {
        const m = d && d.mcsm;
        if (!m) return "本地监控桥未连接";
        if (m.enabled === false) return "MCSM 集成未启用（可在 ProcWatch 配置里打开 nav.mcsm.enabled）";
        if (m.online) return "";
        return (m.error || "未知错误") + " —— 请检查 ProcWatch 的 nav.mcsm 配置";
      });
      b.show(note, function (d) {
        const m = d && d.mcsm;
        return !!(m && (m.enabled === false || !m.online));
      });
      ctx.body.appendChild(note);
    },
    update: function (ctx) {
      const st = runtimeOf(ctx);
      if (st && st.current) st.current(ctx.data);   // 先定好当前实例，绑定再算，避免多余的一次写入
    }
  });

  /* ================================================================
     6) tunnels —— 后台穿透 / VPN 状态
     ================================================================ */
  CARDS.register({
    type: "tunnels",
    name: "穿透与 VPN",
    desc: "隧道 / VPN 等后台程序是否开启",
    defaultSize: [6, 3],
    minSize: [3, 2],
    defaultConfig: { only: "" },
    schema: [
      { key: "only", label: "只显示指定 ID（逗号分隔，留空=全部）", type: "text", default: "",
        hint: "ID 见 ProcWatch config.json 的 nav.tunnels，例如 frp-main,openvpn" }
    ],
    mount: function (ctx) {
      const b = ctx.bind;
      const wrap = U.el("div", { class: "tun" });
      ctx.body.appendChild(wrap);

      function pick(d) {
        const all = (d && d.tunnels) || [];
        const only = String(ctx.card.config.only || "").split(",")
          .map(function (s) { return s.trim(); }).filter(Boolean);
        return only.length ? all.filter(function (t) { return only.indexOf(t.id) >= 0; }) : all;
      }

      b.each(wrap, {
        name: "tun",
        items: pick,
        key: function (t) { return t.id; },
        empty: function (d) { return emptyNode(d ? "没有配置隧道监控项" : "等待数据…"); },
        row: function (t, rb) {
          const icon = U.el("div", { class: "tun-ico", text: t.kind === "frp" ? "\u21C4" : "\u26E8" });
          const nm = U.el("span");
          const pill = U.el("span", { class: "pill" });
          const sub = U.el("div", { class: "tun-sub" });
          const chips = U.el("div", { class: "chips" });
          const row = U.el("div", { class: "tun-row" }, [
            icon,
            U.el("div", { class: "tun-main" }, [U.el("div", { class: "tun-name" }, [nm, pill]), sub, chips])
          ]);

          rb.text(nm, function (it) { return it.name; });
          rb.text(pill, function (it) { return it.running ? "已开启" : "未开启"; });
          rb.cls(pill, "ok", function (it) { return !!it.running; });
          rb.cls(pill, "bad", function (it) { return !it.running; });
          rb.text(sub, function (it) {
            let s = it.desc || "";
            if (it.process_count) s += " · " + it.process_count + " 进程";
            if (it.uptime_ms) s += " · " + U.durShort(it.uptime_ms);
            return s;
          });
          rb.each(chips, {
            name: "chip",
            items: function (it) { return it.items || []; },
            key: function (c) { return c.label; },
            row: function (c, rb2) {
              const el = U.el("span", { class: "chip" });
              rb2.text(el, function (x) {
                return x.label + (x.extra ? " " + x.extra : (x.count > 1 ? " ×" + x.count : ""));
              });
              rb2.cls(el, "ok", function (x) { return !!x.ok; });
              rb2.cls(el, "bad", function (x) { return !x.ok; });
              return el;
            }
          });
          return row;
        }
      });

      b.text(ctx.badgeEl, function (d) {
        const rows = pick(d);
        return rows.filter(function (t) { return t.running; }).length + "/" + rows.length + " 已开启";
      });
    }
  });

  /* ================================================================
     7) disks —— 磁盘占用
     ================================================================ */
  CARDS.register({
    type: "disks",
    name: "磁盘占用",
    desc: "各盘符容量与占用比例",
    defaultSize: [6, 3],
    minSize: [3, 2],
    defaultConfig: { only: "" },
    schema: [
      { key: "only", label: "只显示盘符（逗号分隔，留空=全部）", type: "text", default: "",
        hint: "例如 C:,F:" }
    ],
    mount: function (ctx) {
      const b = ctx.bind;
      const wrap = U.el("div", { class: "disk" });
      ctx.body.appendChild(wrap);

      function pick(d) {
        const all = (d && d.disks) || [];
        const only = String(ctx.card.config.only || "").split(",")
          .map(function (s) { return s.trim().toUpperCase(); }).filter(Boolean);
        return only.length
          ? all.filter(function (x) { return only.indexOf(String(x.device).toUpperCase()) >= 0; })
          : all;
      }

      b.each(wrap, {
        name: "disk",
        items: pick,
        key: function (x) { return x.device; },
        empty: function (d) { return emptyNode(d ? "未发现磁盘" : "等待数据…"); },
        row: function (x, rb) {
          const dev = U.el("span", { class: "disk-dev" });
          const lbl = U.el("span", { class: "disk-lbl" });
          const pctEl = U.el("b");
          const restEl = U.el("span");
          const num = U.el("span", { class: "disk-num" }, [pctEl, restEl]);
          const bar = U.el("i");
          const row = U.el("div", { class: "disk-row" }, [
            U.el("div", { class: "disk-top" }, [dev, lbl, num]),
            U.el("div", { class: "bar" }, [bar])
          ]);

          rb.text(dev, function (it) { return it.device; });
          rb.text(lbl, function (it) { return it.label || it.fstype || ""; });
          rb.text(pctEl, function (it) { return U.num(it.percent, 1) + "%"; });
          rb.text(restEl, function (it) {
            return " · " + U.gb(it.used_gb) + " / " + U.gb(it.total_gb) + " · 余 " + U.gb(it.free_gb);
          });
          rb.raw(bar, function (el, it) {
            const pct = Math.max(1.5, it.percent);
            if (el.dataset.p === String(it.percent)) return;
            el.dataset.p = String(it.percent);
            const c = U.loadColor(it.percent);
            el.style.width = pct + "%";
            el.style.background = "linear-gradient(90deg," + c + "aa," + c + ")";
          });
          return row;
        }
      });

      b.text(ctx.badgeEl, function (d) { return pick(d).length + " 个卷"; });
    }
  });

  /* ================================================================
     8) mcports —— ProcWatch 端口探测
     ================================================================ */
  CARDS.register({
    type: "mcports",
    name: "MC 端口探测",
    desc: "ProcWatch 对 MC 服务器端口的连通性探测",
    defaultSize: [8, 3],
    minSize: [3, 2],
    defaultConfig: { onlyUp: false },
    schema: [{ key: "onlyUp", label: "只显示在线的", type: "bool", default: false }],
    mount: function (ctx) {
      const b = ctx.bind;
      const wrap = U.el("div", { class: "probe" });
      ctx.body.appendChild(wrap);

      function pick(d) {
        const all = (d && d.mc_ports) || [];
        return ctx.card.config.onlyUp
          ? all.filter(function (s) { return s.state === "up"; })
          : all;
      }

      b.each(wrap, {
        name: "probe",
        items: pick,
        key: function (s) { return s.name + "|" + s.host + ":" + s.port; },
        empty: function (d) {
          return emptyNode(d ? "没有端口探测项，可在 ProcWatch 仪表盘添加" : "等待数据…");
        },
        row: function (s, rb) {
          const dot = U.el("span", { class: "dot" });
          const nm = U.el("span", { class: "probe-name" });
          const addr = U.el("span", { class: "probe-addr" });
          const pill = U.el("span", { class: "pill" });
          const lat = U.el("span", { class: "probe-lat" });
          const row = U.el("div", { class: "probe-row" }, [dot, nm, addr, pill, lat]);

          rb.text(nm, function (it) { return it.name; });
          rb.text(addr, function (it) { return it.host + ":" + it.port; });
          rb.cls(dot, "ok", function (it) { return it.state === "up"; });
          rb.cls(dot, "bad", function (it) { return it.state !== "up"; });
          rb.text(pill, function (it) { return it.state === "up" ? "在线" : "离线"; });
          rb.cls(pill, "ok", function (it) { return it.state === "up"; });
          rb.cls(pill, "bad", function (it) { return it.state !== "up"; });
          rb.text(lat, function (it) {
            return it.state === "up"
              ? U.num(it.latency_ms, 1) + " ms"
              : (it.fails ? it.fails + " 次失败" : "--");
          });
          return row;
        }
      });

      b.text(ctx.badgeEl, function (d) {
        const all = (d && d.mc_ports) || [];
        return all.filter(function (s) { return s.state === "up"; }).length + "/" + all.length + " 在线";
      });
    }
  });

  window.CARDS = CARDS;
})();
