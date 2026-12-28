/* ================================================================
   theme.js —— 主题引擎（日/夜切换 + 分别配色 + 背景 + 磨砂 + 液态玻璃）
   设计要点：
   1. 所有外观都是变量：写在 <html> 的 style 上，body 加 data-theme 做选择器分流。
   2. dark / light 是两个独立 profile，字段完全一样，互不干扰（③④⑤⑥⑦⑧ 一次吃完）。
   3. 液态玻璃 = 纯 CSS（多层 backdrop-filter + inset 高光 + 折射伪元素），
      JS 只负责开关 + 强度，不注入任何外部代码（MV3 CSP 安全）。
   ================================================================ */
(function () {
  "use strict";

  /* ---------- 单个 profile 的默认值 ---------- */
  function profile(dark) {
    return dark
      ? {
          accent: "#4f9cff",
          accent2: "#7c6cff",
          bg0: "#070b16",
          bg1: "#0d1428",
          bg2: "#131c36",
          cardBg: "rgba(255,255,255,0.045)",
          cardBgHi: "rgba(255,255,255,0.075)",
          cardBd: "rgba(255,255,255,0.09)",
          txt: "#e8eefc",
          txtDim: "#93a3c4",
          txtMute: "#66748f",
          surface: "rgba(19,28,54,0.92)",
          surface2: "rgba(255,255,255,0.04)",
          blur: 0,
          bgImage: "",
          bgFit: "cover",
          bgDim: 0,
          bgFrost: 0
        }
      : {
          accent: "#1f6ff0",
          accent2: "#5b53d6",
          bg0: "#eef3fb",
          bg1: "#dde8f8",
          bg2: "#cfe0f6",
          cardBg: "rgba(255,255,255,0.62)",
          cardBgHi: "rgba(255,255,255,0.80)",
          cardBd: "rgba(24,44,80,0.12)",
          txt: "#101a2c",
          txtDim: "#4a5c78",
          txtMute: "#7a8aa6",
          surface: "rgba(255,255,255,0.94)",
          surface2: "rgba(16,26,44,0.04)",
          blur: 0,
          bgImage: "",
          bgFit: "cover",
          bgDim: 0,
          bgFrost: 0
        };
  }

  function defaults() {
    return {
      mode: "dark",              /* dark | light | auto */
      dark: profile(true),
      light: profile(false),
      liquid: { enabled: false, strength: 60, refract: 40 },
      glass: { dark: 0, light: 0 }   /* 磨砂强度：0-100，日夜分开 */
    };
  }

  /* ---------- 变量映射表 ---------- */
  var VAR_MAP = {
    accent: "--acc",
    accent2: "--acc-2",
    bg0: "--bg-0",
    bg1: "--bg-1",
    bg2: "--bg-2",
    cardBg: "--card-bg",
    cardBgHi: "--card-bg-hi",
    cardBd: "--card-bd",
    txt: "--txt",
    txtDim: "--txt-dim",
    txtMute: "--txt-mute",
    surface: "--surface",
    surface2: "--surface-2"
  };

  /* config.js 的 data 是异步载入的（CFG.load），首帧之前可能还是 null。
     这里统一兜底成默认主题，避免任何早期调用（自检、内联脚本）直接把 DOM 顶崩。 */
  function tcfg() {
    var d = (typeof CFG !== "undefined" && CFG && CFG.data) ? CFG.data : null;
    return (d && d.theme) || defaults();
  }

  /* 写操作要落在真配置上：CFG.data 还没载入就先建一份默认骨架 */
  function cfgd() {
    if (typeof CFG === "undefined" || !CFG) return { theme: defaults() };
    if (!CFG.data) CFG.data = CFG.clone(CFG.DEFAULTS);
    if (!CFG.data.theme || typeof CFG.data.theme !== "object") CFG.data.theme = defaults();
    else CFG.data.theme = CFG.merge(defaults(), CFG.data.theme);
    return CFG.data;
  }

  var THEME = {
    _subs: [],
    _mq: null,
    _autoTimer: null,

    defaults: defaults,
    cfg: tcfg,

    /* 取当前实际生效的 mode（auto 会跟随系统） */
    effective: function (cfg) {
      cfg = cfg || tcfg();
      var m = cfg.mode || "dark";
      if (m !== "auto") return m;
      try {
        if (window.matchMedia && window.matchMedia("(prefers-color-scheme: light)").matches) return "light";
      } catch (e) { /* 某些环境没有 matchMedia */ }
      return "dark";
    },

    prof: function (cfg) {
      cfg = cfg || tcfg();
      return cfg[THEME.effective(cfg)] || profile(true);
    },

    /* ---------- 把主题写进 DOM ---------- */
    apply: function () {
      var cfg = tcfg();
      var mode = THEME.effective(cfg);
      var p = THEME.prof(cfg);
      var root = document.documentElement;
      var st = root.style;

      for (var k in VAR_MAP) {
        if (p[k] != null && p[k] !== "") st.setProperty(VAR_MAP[k], p[k]);
      }

      /* 背景：图片优先，没有图就是三色渐变 */
      var layer = document.getElementById("bgLayer");
      if (layer) {
        if (p.bgImage) {
          st.setProperty("--bg-image", 'url("' + p.bgImage + '")');
          st.setProperty("--bg-fit", p.bgFit || "cover");
          layer.classList.add("has-image");
        } else {
          st.removeProperty("--bg-image");
          layer.classList.remove("has-image");
        }
        st.setProperty("--bg-dim", String((Number(p.bgDim) || 0) / 100));
      }

      /* 背景图磨砂：只对自定义背景图生效（没有背景图时 CSS 里不会用到它）。
         0-100 → 0-30px，日夜各自独立，跟着 bgFrost 走。 */
      var frost = Math.max(0, Math.min(100, Number(p.bgFrost) || 0));
      st.setProperty("--bg-blur", (frost * 0.3).toFixed(1) + "px");
      st.setProperty("--bg-frost", (frost / 100).toFixed(3));
      /* 模糊会把图片边缘糊出透明缝隙，按等级轻微放大补住 */
      st.setProperty("--bg-scale", (1 + frost * 0.0012).toFixed(4));

      /* 磨砂强度：日夜分开，取当前 mode 那份。作用于卡片 / 顶栏 / 弹窗 /
         快捷图标（即玻璃面板），0 时完全保持原样。 */
      var g = (cfg.glass || {});
      var blurPx = (Number(g[mode]) || 0) * 0.3;   /* 0-100 → 0-30px */
      st.setProperty("--glass-blur", blurPx.toFixed(1) + "px");
      st.setProperty("--glass-on", blurPx > 0.1 ? "1" : "0");

      /* 液态玻璃 */
      var liq = cfg.liquid || {};
      var on = !!liq.enabled;
      var s = Math.max(0, Math.min(100, Number(liq.strength) || 60));
      var rf = Math.max(0, Math.min(100, Number(liq.refract) || 40));
      document.body.classList.toggle("liquid", on);
      document.body.classList.toggle("glass-on", blurPx > 0.1);
      st.setProperty("--liquid-k", (s / 100).toFixed(3));
      st.setProperty("--liquid-refract", (rf / 100).toFixed(3));
      st.setProperty("--liquid-blur", (on ? (6 + s * 0.26) : 0).toFixed(1) + "px");
      st.setProperty("--liquid-sat", (on ? (120 + s * 1.6) : 100).toFixed(0) + "%");

      document.body.setAttribute("data-theme", mode);
      root.setAttribute("data-theme", mode);

      THEME._subs.forEach(function (fn) { try { fn(mode); } catch (e) {} });
      return mode;
    },

    onChange: function (fn) { THEME._subs.push(fn); },

    /* ---------- 修改并保存 ---------- */
    set: function (path, value, opts) {
      var cur = cfgd().theme;
      var parts = path.split(".");
      var o = cur;
      for (var i = 0; i < parts.length - 1; i++) {
        if (!o[parts[i]] || typeof o[parts[i]] !== "object") o[parts[i]] = {};
        o = o[parts[i]];
      }
      o[parts[parts.length - 1]] = value;
      THEME.apply();
      if (!opts || opts.save !== false) CFG.saveSoon();
      return value;
    },

    /* 批量改当前 profile（日夜分别：传 mode 就能改指定那一份） */
    setProfile: function (mode, patch, opts) {
      var key = mode === "light" ? "light" : "dark";
      var conf = cfgd();
      var p = conf.theme[key] || profile(key === "dark");
      for (var k in patch) p[k] = patch[k];
      conf.theme[key] = p;
      THEME.apply();
      if (!opts || opts.save !== false) CFG.saveSoon();
    },

    setMode: function (mode) {
      var conf = cfgd();
      conf.theme.mode = (mode === "light" || mode === "auto") ? mode : "dark";
      THEME.apply();
      CFG.saveSoon();
      THEME.watchAuto();
      return cfgd().theme.mode;
    },

    toggle: function () {
      var next = THEME.effective() === "dark" ? "light" : "dark";
      return THEME.setMode(next);
    },

    /* auto 模式跟随系统：注册一次即可 */
    watchAuto: function () {
      if (THEME._mq) return;
      try {
        THEME._mq = window.matchMedia("(prefers-color-scheme: light)");
        var h = function () {
          if (tcfg().mode === "auto") THEME.apply();
        };
        if (THEME._mq.addEventListener) THEME._mq.addEventListener("change", h);
        else if (THEME._mq.addListener) THEME._mq.addListener(h);
      } catch (e) {}
    },

    /* 保证 CFG.data.theme 结构完整（老配置 / 首次加载） */
    ensure: function () {
      if (!CFG.data) CFG.data = CFG.clone(CFG.DEFAULTS);
      return cfgd().theme;
    },

    /* 导出 / 导入：整个 theme 对象 */
    exportTheme: function () { return CFG.clone(tcfg()); },
    importTheme: function (obj) {
      if (!obj || typeof obj !== "object") return false;
      cfgd().theme = CFG.merge(defaults(), obj);
      THEME.apply();
      CFG.save();
      return true;
    },

    reset: function () {
      cfgd().theme = defaults();
      THEME.apply();
      CFG.saveSoon();
    }
  };

  window.THEME = THEME;
})();
