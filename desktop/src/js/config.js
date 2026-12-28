/* config.js —— 默认设置、默认布局、卡片实例工厂、持久化 */
(function () {
  "use strict";

  const SCHEMA_VERSION = 1;
  const STORE_KEY = "newtab.config.v" + SCHEMA_VERSION;

  /* ---------------------------------------------------------------
     标准卡片尺寸（单位：格）。
     1 格 = 正方形，因此 w:h 即为卡片边长比。
     --------------------------------------------------------------- */
  const SIZES = [
    { id: "1x1", w: 1, h: 1, ratio: "1:1" },
    { id: "2x1", w: 2, h: 1, ratio: "2:1" },
    { id: "1x2", w: 1, h: 2, ratio: "1:2" },
    { id: "2x2", w: 2, h: 2, ratio: "1:1" },
    { id: "3x3", w: 3, h: 3, ratio: "1:1" },
    { id: "4x2", w: 4, h: 2, ratio: "2:1" },
    { id: "4x3", w: 4, h: 3, ratio: "4:3" },
    { id: "4x4", w: 4, h: 4, ratio: "1:1" },
    { id: "6x3", w: 6, h: 3, ratio: "2:1" },
    { id: "8x3", w: 8, h: 3, ratio: "8:3" },
    { id: "8x4", w: 8, h: 4, ratio: "2:1" },
    { id: "8x5", w: 8, h: 5, ratio: "8:5" },
    { id: "10x6", w: 10, h: 6, ratio: "5:3" },
    { id: "16x5", w: 16, h: 5, ratio: "16:5" }
  ];

  /* 快捷链接支持两个占位符：
       {host}   数据桥所在主机（不含端口）
       {origin} 数据桥完整源
     例如桥地址是 http://10.0.0.5:8600 时：
       {host}   -> 10.0.0.5
       {origin} -> http://10.0.0.5:8600
     这样服务器换 IP 后，快捷图标会自动跟着走。

     发布版不预置任何链接条目（那属于个人内容），全部由用户自己添加，
     或从自己导出的备份 / 卡片包里恢复。 */
  const DEFAULT_LINKS = [];

  /* ---------------------------------------------------------------
     默认布局：空的。

     这个扩展的定位是「框架」——只提供网格、卡片类型和设置面板，
     页面上一张卡片都不预置，避免把作者自己的使用习惯塞给使用者。
     想要现成的样子：顶栏「添加卡片」手动加，或者在
     「添加卡片 → 导入卡片包」里粘贴 cards/ 目录下的示例卡片包 JSON。
     --------------------------------------------------------------- */
  const DEFAULT_LAYOUT = [];

  const DEFAULTS = {
    version: SCHEMA_VERSION,
    bridge: {
      /* 两套数据源，各有一组候选地址，互不影响：
           server —— 服务器上的 ProcWatch（历史上唯一的那套，老配置都迁到这里）
           pc     —— 本机 / 另一台 PC 上的 ProcWatch
         卡片用 card.source 选择看哪个源（缺省 server），见 js/bridge.js。 */
      sources: {
        server: {
          // 手动指定地址（留空 = 自动，按 urls → discovered → 回环 依次尝试）
          baseUrl: "",
          // 内置候选：见 js/endpoints.js（发布版只有本机回环地址，可自行增删）
          urls: (window.NT_ENDPOINTS || ["http://127.0.0.1:8600"]).slice(),
          // 连上后由服务端 /api/ext/overview 的 endpoints 字段自动刷新
          discovered: [],
          // 上次成功连接的地址（启动时优先重试）
          resolvedUrl: ""
        },
        pc: {
          baseUrl: "",
          /* 8610 = 内置轻量数据源（electron/lite.js，不需要 ProcWatch 也能出 CPU/内存/主机信息；
             如果本机 8600 上有 ProcWatch，它会自动转发过去拿完整数据） */
          urls: ["http://127.0.0.1:8610", "http://127.0.0.1:8600"],
          discovered: [],
          resolvedUrl: ""
        }
      },
      /* 下面这三个是「默认值」：卡片刷新方式选「跟随全局」时用的间隔，
         以及所有源共用的超时。老配置里没有 sources 时由 CFG.migrate() 迁移。 */
      pollMs: 5000,
      // 已知可用地址的单次请求超时
      timeoutMs: 8000,
      // 并发竞速 / 切换候选地址时的超时（要短，避免卡在不可达地址上）
      probeMs: 6000
    },
    grid: { cols: 24, gap: 12, padX: 22, padY: 74, minCell: 42, maxCell: 86, rowsTarget: 11 },
    editor: { editing: false },
    // 导入的卡片包（别人用 JSON 写的卡片），见 js/cardpack.js 与 docs/CARD-AUTHORING.md
    packs: [],
    favicon: {
      useBrowserCache: true,
      networkFallback: true,
      networkTemplate: "https://www.google.com/s2/favicons?sz=64&domain_url={url}",
      size: 64
    },
    // 外观（主题）。js/theme.js 负责解释，这里给出结构默认值，
    // 保证老配置文件升级后 theme 字段存在。
    theme: {
      mode: "dark",          // dark | light | auto
      dark: {},              // 由 THEME.defaults() 补全
      light: {},
      liquid: { enabled: false, strength: 60, refract: 40 },
      glass: { dark: 0, light: 0 }
    },
    cards: DEFAULT_LAYOUT.map(function (c) { return JSON.parse(JSON.stringify(c)); }),
    /* 堆叠组：同一块网格区域里摞多张卡片，滚轮切换。
       见 js/stack.js。成员卡片的 x/y/w/h 由堆叠矩形镜像而来，所以这个数组
       是「唯一真相」，卡片自己那四个字段只是缓存（方便网格/备份沿用原逻辑）。 */
    stacks: []
  };

  const CFG = {
    SCHEMA_VERSION: SCHEMA_VERSION,
    STORE_KEY: STORE_KEY,
    SIZES: SIZES,
    DEFAULT_LINKS: DEFAULT_LINKS,
    DEFAULT_LAYOUT: DEFAULT_LAYOUT,
    DEFAULTS: DEFAULTS,
    data: null,
    _subs: [],

    clone: function (o) { return JSON.parse(JSON.stringify(o)); },

    merge: function (base, patch) {
      const out = Array.isArray(base) ? base.slice() : Object.assign({}, base);
      for (const k in patch) {
        const v = patch[k];
        if (v && typeof v === "object" && !Array.isArray(v) && base[k] && typeof base[k] === "object" && !Array.isArray(base[k])) {
          out[k] = CFG.merge(base[k], v);
        } else {
          out[k] = v;
        }
      }
      return out;
    },

    /* 老存档升级：把「只有一套地址」的 bridge 拆成 server / pc 两个源。
       历史版本（<=1.5.3 与早期的桌面版）只有一份 baseUrl/urls/discovered/resolvedUrl，
       那套地址就是「服务器那台跑 ProcWatch 的机器」，所以整体迁到 server；
       pc 源留一份本机回环地址当默认值，用户要用再改。
       迁移在 merge 之前做，这样 merge 能正确把缺的字段补成默认值。 */
    upgrade: function (saved) {
      const out = CFG.clone(saved);
      const b = out && out.bridge;
      if (b && typeof b === "object" && (!b.sources || typeof b.sources !== "object")) {
        const legacy = {
          baseUrl: typeof b.baseUrl === "string" ? b.baseUrl : "",
          urls: Array.isArray(b.urls) ? b.urls.slice() : [],
          discovered: Array.isArray(b.discovered) ? b.discovered.slice() : [],
          resolvedUrl: typeof b.resolvedUrl === "string" ? b.resolvedUrl : ""
        };
        const hasLegacy = legacy.baseUrl || legacy.urls.length || legacy.resolvedUrl;
        b.sources = {
          server: hasLegacy ? legacy : CFG.clone(DEFAULTS.bridge.sources.server),
          pc: CFG.clone(DEFAULTS.bridge.sources.pc)
        };
      }
      if (b && typeof b === "object") {
        /* 顶层的旧字段已经搬进 sources，删掉免得以后两处打架 */
        delete b.baseUrl; delete b.urls; delete b.discovered; delete b.resolvedUrl;
      }
      return out;
    },

    load: function () {
      return new Promise(function (resolve) {
        try {
          chrome.storage.local.get([STORE_KEY], function (res) {
            const saved = res && res[STORE_KEY];
            const up = saved ? CFG.upgrade(saved) : null;
            CFG.data = up ? CFG.merge(CFG.clone(DEFAULTS), up) : CFG.clone(DEFAULTS);
            // 注意：这里不再「卡片为空就塞回默认布局」——空页面是合法状态
            // （框架默认就是空的，用户也可能主动删光）。旧备份恢复时也不会被覆盖。
            if (!Array.isArray(CFG.data.cards)) CFG.data.cards = CFG.clone(DEFAULT_LAYOUT);
            CFG.migrate();
            resolve(CFG.data);
          });
        } catch (e) {
          CFG.data = CFG.clone(DEFAULTS);
          resolve(CFG.data);
        }
      });
    },

    save: function () {
      return new Promise(function (resolve) {
        try {
          const payload = {};
          payload[STORE_KEY] = CFG.data;
          chrome.storage.local.set(payload, function () {
            // 写入失败（配额超限、磁盘异常等）时 Chrome 会设置 runtime.lastError；
            // 不检查会导致 toast 报"已保存"但实际没写进去，刷新即丢。
            var err = chrome.runtime && chrome.runtime.lastError;
            resolve(!err);
          });
        } catch (e) { resolve(false); }
      });
    },

    saveSoon: (function () {
      let t = null;
      return function () {
        clearTimeout(t);
        t = setTimeout(function () {
          CFG.save().then(function (ok) {
            if (!ok && CFG._onSaveFail) CFG._onSaveFail();
          });
        }, 250);
      };
    })(),

    /* 注册保存失败回调（配额超限等）。返回 Promise<boolean> 的 save() 之外，
       异步 saveSoon 也统一走这里上报，UI 层只注册一次。 */
    onSaveFail: function (fn) { CFG._onSaveFail = fn; },

    /* 老版本把 127.0.0.1 写死进链接里，换到内网其他电脑就点不开了。
       这里把这两个固定链接改写成占位符形式（只改默认的两条，用户自建的不动）。 */
    migrate: function () {
      /* 1) 两套地址一定存在（备份导入 / 手改配置都可能缺） */
      const b = CFG.data.bridge;
      if (b && typeof b === "object") {
        if (!b.sources || typeof b.sources !== "object") b.sources = {};
        ["server", "pc"].forEach(function (k) {
          b.sources[k] = CFG.merge(CFG.clone(DEFAULTS.bridge.sources[k]), b.sources[k] || {});
        });
        /* 老存档里 probeMs=3000：采集端要算 4~5 秒的机器会被误判成「地址不可达」。
           低于 4 秒的一律抬到 6 秒，用户自己配得更大的不动。 */
        if (!(Number(b.probeMs) >= 4000)) b.probeMs = DEFAULTS.bridge.probeMs;
      }
      /* 2) 每张卡片的「看哪个源 / 怎么刷」补齐成合法值 */
      (CFG.data.cards || []).forEach(function (c) {
        if (!c) return;
        if (c.source !== "server" && c.source !== "pc") c.source = "server";
        const r = (c.refresh && typeof c.refresh === "object") ? c.refresh : null;
        const mode = r && (r.mode === "interval" || r.mode === "hover") ? r.mode : "auto";
        c.refresh = { mode: mode, ms: Math.max(500, Math.min(3600000, Number(r && r.ms) || 5000)) };
      });

      const cards = CFG.data.cards || [];
      cards.forEach(function (c) {
        if (c.type !== "links" || !c.config || !Array.isArray(c.config.links)) return;
        c.config.links.forEach(function (l) {
          if (!l || typeof l.url !== "string") return;
          if (l.url === "http://127.0.0.1:23333/" || l.url === "http://127.0.0.1:23333") { l.url = "http://{host}:23333/"; l.title = l.title || "MCSManager"; }
          else if (l.url === "http://127.0.0.1:8600/" || l.url === "http://127.0.0.1:8600") { l.url = "{origin}/"; l.title = l.title || "ProcWatch"; }
        });
      });
    },

    /* 恢复默认 = 清空所有卡片并回到默认网格（框架本身没有预置卡片） */
    reset: function () {
      CFG.data.cards = CFG.clone(DEFAULT_LAYOUT);
      CFG.data.grid = CFG.clone(DEFAULTS.grid);
      return CFG.save();
    },

    onChange: function (fn) { CFG._subs.push(fn); },
    emit: function (what) { CFG._subs.forEach(function (f) { f(what); }); },

    /* ---------- 卡片实例 ---------- */
    card: function (id) {
      return (CFG.data.cards || []).filter(function (c) { return c.id === id; })[0] || null;
    },
    newId: function (type) {
      return type + "-" + Date.now().toString(36) + Math.floor(Math.random() * 1000).toString(36);
    },
    addCard: function (spec) {
      const c = {
        id: CFG.newId(spec.type),
        type: spec.type,
        x: spec.x || 0, y: spec.y || 0,
        w: spec.w || 4, h: spec.h || 4,
        display: typeof spec.display === "number" ? spec.display : 0,
        /* 这个数据来自哪个源（server / pc），以及刷新节奏（auto 跟随全局 / interval / hover） */
        source: spec.source === "server" ? "server" : "pc",
        refresh: {
          mode: (spec.refresh && spec.refresh.mode) || "auto",
          ms: Math.max(500, Math.min(3600000, Number(spec.refresh && spec.refresh.ms) || 5000))
        },
        config: CFG.clone(spec.config || {})
      };
      if (spec.stack) c.stack = spec.stack;
      CFG.data.cards.push(c);
      return c;
    },
    removeCard: function (id) {
      CFG.data.cards = CFG.data.cards.filter(function (c) { return c.id !== id; });
      // 顺手把它从堆叠里摘掉，别留下指向空气的 id
      if (window.STACKS) {
        const st = (CFG.data.stacks || []).filter(function (s) {
          return (s.members || []).indexOf(id) >= 0;
        })[0];
        const card = { id: id, stack: st ? st.id : null };
        if (st) STACKS.leave(card);
      }
    },
    /* ---------- 堆叠 ---------- */
    stack: function (id) {
      if (!id) return null;
      return (CFG.data.stacks || []).filter(function (s) { return s.id === id; })[0] || null;
    },
    newStackId: function () {
      return "st-" + Date.now().toString(36) + Math.floor(Math.random() * 1000).toString(36);
    },
    sizeOptions: function () { return SIZES; }
  };

  window.CFG = CFG;
})();
