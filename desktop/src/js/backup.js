/* backup.js —— 个人页面整体导出 / 导入
   目的：把「这个人的新标签页」整份打包（布局 + 卡片 + 主题 + 卡片包 + 数据桥设置），
   换台电脑、换浏览器、重装扩展，导入这一份就能完全还原。

   设计约束：
   - 纯前端，只依赖 CFG（配置真身）与 THEME（主题补全），不碰 chrome API 之外的东西；
   - 导出内容里不放任何凭据（扩展本身也没存），只有地址与外观；
   - 导入走 CFG.merge 深合并，缺的字段由 DEFAULTS 补，不会因为旧备份少字段而炸；
   - 卡片包（packs）随备份一起走，否则自定义卡片在新机器上会变成「未知卡片」。
*/
(function () {
  "use strict";

  var SPEC = "newtab-backup/1";
  var APP_NAME = "服务器状态新标签页";

  function nowISO() {
    var d = new Date();
    var p = function (n) { return n < 10 ? "0" + n : "" + n; };
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) +
      "T" + p(d.getHours()) + ":" + p(d.getMinutes()) + ":" + p(d.getSeconds());
  }

  /* 导出时会带上版本号，方便导入时判断兼容性 */
  function extVersion() {
    try {
      if (window.chrome && chrome.runtime && chrome.runtime.getManifest) {
        return chrome.runtime.getManifest().version || "";
      }
    } catch (e) { /* 自检页没有 chrome.runtime */ }
    return "";
  }

  /* 只挑「属于个人页面」的字段，bridge.discovered 这类运行时缓存不带出去
     （它是上次连上的地址，换机器就是脏数据，让新机器自己探测）。 */
  function pick(conf) {
    var out = {};
    if (!conf) return out;
    if (conf.bridge) {
      var srcs = {};
      var keys = ["server", "pc"];
      var all = conf.bridge.sources || {};
      keys.forEach(function (k) {
        var s = all[k] || {};
        srcs[k] = {
          baseUrl: s.baseUrl || "",
          urls: Array.isArray(s.urls) ? s.urls.slice() : [],
          discovered: [],                 // 运行时缓存，不带出去
          resolvedUrl: ""                 // 换台机器就是脏数据，让新机器自己探测
        };
      });
      out.bridge = {
        sources: srcs,
        pollMs: conf.bridge.pollMs,
        timeoutMs: conf.bridge.timeoutMs,
        probeMs: conf.bridge.probeMs
      };
    }
    if (conf.grid) out.grid = JSON.parse(JSON.stringify(conf.grid));
    if (conf.editor) out.editor = { editing: false };
    if (conf.favicon) out.favicon = JSON.parse(JSON.stringify(conf.favicon));
    if (conf.theme) out.theme = JSON.parse(JSON.stringify(conf.theme));
    if (Array.isArray(conf.packs)) out.packs = JSON.parse(JSON.stringify(conf.packs));
    if (Array.isArray(conf.cards)) out.cards = JSON.parse(JSON.stringify(conf.cards));
    /* 堆叠组必须跟卡片一起走，否则导入后同一格里的卡片会全部摊开重叠 */
    if (Array.isArray(conf.stacks)) out.stacks = JSON.parse(JSON.stringify(conf.stacks));
    return out;
  }

  /* 统计信息：给弹窗显示「这份备份里有什么」 */
  function stats(conf) {
    conf = conf || (window.CFG && CFG.data) || {};
    var cards = conf.cards || [];
    var links = 0;
    cards.forEach(function (c) {
      if (c && c.type === "links" && c.config && Array.isArray(c.config.links)) links += c.config.links.length;
    });
    var packs = conf.packs || [];
    var packCards = 0;
    packs.forEach(function (p) { packCards += (p && p.cards ? p.cards.length : 0); });
    return {
      cards: cards.length,
      links: links,
      packs: packs.length,
      packCards: packCards,
      themeMode: (conf.theme && conf.theme.mode) || "dark",
      bridge: (conf.bridge && conf.bridge.baseUrl) || "自动"
    };
  }

  function build(opts) {
    opts = opts || {};
    var conf = (window.CFG && CFG.data) || {};
    var payload = {
      spec: SPEC,
      app: APP_NAME,
      version: extVersion(),
      exportedAt: nowISO(),
      schema: conf.version || 1,
      name: opts.name || "",
      note: opts.note || "",
      data: pick(conf)
    };
    return payload;
  }

  function toText(opts) {
    return JSON.stringify(build(opts), null, 2);
  }

  function fileName(name) {
    var stamp = nowISO().replace(/[:T]/g, "-");
    var base = (name || "my-newtab").replace(/[\\/:*?"<>|]/g, "_").slice(0, 40);
    return base + "-备份-" + stamp + ".json";
  }

  /* ---------- 导入 ---------- */
  /* 返回 { ok, replaced, added, cards, packs } ；失败抛错，由调用方 toast */
  function parse(text) {
    var obj;
    try { obj = JSON.parse(text); } catch (e) { throw new Error("不是合法 JSON"); }
    if (!obj || typeof obj !== "object") throw new Error("内容为空");

    /* 兼容两种写法：新格式 { spec, data:{...} }，或者直接是旧配置文件 {...} */
    var data = obj.data && typeof obj.data === "object" ? obj.data : obj;
    if (!data.cards && !data.theme && !data.bridge && !data.grid) {
      throw new Error("里面没有可识别的页面配置");
    }
    return { raw: obj, data: data };
  }

  function apply(parsed, opts) {
    opts = opts || {};
    if (!parsed || !parsed.data) throw new Error("没有可导入的内容");
    var data = parsed.data;
    if (!window.CFG || !CFG.data) {
      CFG.data = CFG.clone(CFG.DEFAULTS);
    }

    var beforeCards = (CFG.data.cards || []).length;
    var beforePacks = (CFG.data.packs || []).length;

    /* 逐块覆盖：只覆盖备份里真的有的字段 */
    if (data.bridge) {
      /* 老备份里只有一套 baseUrl/urls，CFG.upgrade 会把它拆成 server / pc */
      var upB = window.CFG && CFG.upgrade ? CFG.upgrade({ bridge: data.bridge }) : { bridge: data.bridge };
      CFG.data.bridge = CFG.merge(CFG.data.bridge, upB.bridge);
    }
    if (data.grid) CFG.data.grid = CFG.merge(CFG.data.grid, data.grid);
    if (data.favicon) CFG.data.favicon = CFG.merge(CFG.data.favicon, data.favicon);
    if (data.theme) CFG.data.theme = CFG.merge(window.THEME ? THEME.defaults() : CFG.data.theme, data.theme);
    if (Array.isArray(data.packs)) CFG.data.packs = JSON.parse(JSON.stringify(data.packs));
    if (Array.isArray(data.cards)) CFG.data.cards = JSON.parse(JSON.stringify(data.cards));
    if (Array.isArray(data.stacks)) CFG.data.stacks = JSON.parse(JSON.stringify(data.stacks));
    else if (!Array.isArray(CFG.data.stacks)) CFG.data.stacks = [];
    CFG.data.editor = { editing: false };

    /* 清洗堆叠引用：备份里的卡片可能还带 stack 指向已经不存在的组，
       这种半截数据会让卡片变成「永远隐藏」，必须清掉。 */
    (function () {
      var ids = {};
      (CFG.data.stacks || []).forEach(function (s) { if (s && s.id) ids[s.id] = 1; });
      (CFG.data.stacks || []).forEach(function (s) {
        if (!s) return;
        s.members = (s.members || []).filter(function (id) {
          return (CFG.data.cards || []).some(function (c) { return c.id === id; });
        });
      });
      CFG.data.stacks = (CFG.data.stacks || []).filter(function (s) { return s && s.members && s.members.length; });
      (CFG.data.cards || []).forEach(function (c) {
        if (!c) return;
        if (c.stack && !ids[c.stack]) delete c.stack;
      });
    })();

    /* 导入后卡片包必须重新注册，否则自定义卡片挂不上 */
    if (window.PACKS) {
      try { PACKS.restoreAll(); } catch (e) { /* 包坏了不该挡住整体导入 */ }
    }
    /* 备份里的卡片可能没有 source / refresh 字段（老版本导出的），补齐成合法值 */
    if (window.CFG && CFG.migrate) { try { CFG.migrate(); } catch (e) { /* 补齐失败也别挡住导入 */ } }
    if (window.THEME) { try { THEME.ensure(); THEME.apply(); } catch (e) {} }

    return {
      cards: (CFG.data.cards || []).length,
      addedCards: (CFG.data.cards || []).length - beforeCards,
      packs: (CFG.data.packs || []).length,
      addedPacks: (CFG.data.packs || []).length - beforePacks
    };
  }

  window.BACKUP = {
    SPEC: SPEC,
    build: build,
    toText: toText,
    fileName: fileName,
    stats: stats,
    parse: parse,
    apply: apply
  };
})();
