/* load-as-extension.js —— 用真正的 Chromium 扩展加载器跑一遍 src/
 * ==================================================================
 * 目的：证明「同一套源码仍然能当扩展用」，而不是只靠静态检查。
 * 做法：Electron 里 session.loadExtension(src) 把 src/ 当成 unpacked MV3 扩展装进
 *      一个真实的 Chromium 配置，然后打开 chrome-extension://<id>/newtab.html，
 *      断言：
 *        · 扩展被装上了，拿到真实 extension id
 *        · 页面跑在扩展源上（location.protocol === chrome-extension:）
 *        · chrome.storage.local 是浏览器原生实现（不是桌面端的 IPC 垫片）
 *        · window.DESK 不存在（说明桌面层代码全部走了守卫，没污染扩展环境）
 *        · html 上没有 data-nt-mode（扩展里没有 ?mode= 查询串 → 还是原来那张新标签页）
 *        · 卡片引擎、堆叠引擎都起来了，配置能写进真 storage
 *
 * 用法：electron tools/load-as-extension.js --no-sandbox [--shot=路径]
 */
"use strict";

const { app, BrowserWindow, session } = require("electron");
const path = require("node:path");
const fs = require("node:fs");

const ROOT = path.join(__dirname, "..");
const SRC = path.join(ROOT, "src");
const shotArg = process.argv.find((a) => a.startsWith("--shot="));
const SHOT = shotArg ? path.resolve(shotArg.slice(7)) : path.join(ROOT, "shot-extension.png");

app.commandLine.appendSwitch("disable-gpu-sandbox");
app.setPath("userData", path.join(ROOT, "data", "userdata-ext"));

const rows = [];
const check = (name, ok, extra) => rows.push({ name, ok: !!ok, extra: extra === undefined ? "" : String(extra) });

app.whenReady().then(async () => {
  let ext = null;
  try {
    ext = await session.defaultSession.loadExtension(SRC, { allowFileAccess: true });
    check("扩展加载成功（unpacked MV3）", !!ext && !!ext.id, ext && ext.id);
  } catch (e) {
    check("扩展加载成功（unpacked MV3）", false, e.message);
  }

  if (!ext) return finish();

  const pageUrl = "chrome-extension://" + ext.id + "/newtab.html";
  const win = new BrowserWindow({
    width: 1440, height: 900, show: false,
    webPreferences: { sandbox: false, contextIsolation: false, backgroundThrottling: false }
    // 注意：不挂 preload —— 这里要的正是「没有桌面外壳垫片」的纯扩展环境
  });

  const loadErr = await new Promise((resolve) => {
    win.webContents.once("did-fail-load", (_e, code, desc) => resolve(code + " " + desc));
    win.webContents.once("did-finish-load", () => resolve(null));
    win.loadURL(pageUrl).catch((e) => resolve(e.message));
  });
  check("页面加载成功", !loadErr, loadErr);
  await new Promise((r) => setTimeout(r, 1800));

  const probe = await win.webContents.executeJavaScript(`(function(){
    const out = {};
    out.protocol = location.protocol;
    out.origin = location.origin;
    out.hasChrome = !!(window.chrome && chrome.runtime);
    out.hasRealRuntimeId = !!(window.chrome && chrome.runtime && chrome.runtime.id);
    out.hasStorage = !!(window.chrome && chrome.storage && chrome.storage.local && chrome.storage.local.get);
    out.hasDesk = !!window.DESK;
    out.ntMode = document.documentElement.getAttribute("data-nt-mode");
    out.cardsEngine = !!(window.CARDS && CARDS.list && CARDS.list().length >= 7);
    out.stacksEngine = !!window.STACKS;
    out.configLoaded = !!(window.CFG && CFG.data);
    out.cardCount = (window.CFG && CFG.data && CFG.data.cards || []).length;
    out.stacks = (window.CFG && CFG.data && CFG.data.stacks || []).length;
    out.domCards = document.querySelectorAll("#grid .card").length;
    out.bgLayerVisible = (function(){
      const el = document.getElementById("bgLayer");
      if (!el) return false;
      return getComputedStyle(el).display !== "none";
    })();
    out.topbarVisible = (function(){
      const el = document.getElementById("topbar");
      return el ? getComputedStyle(el).display !== "none" : false;
    })();
    out.emptyGuide = (function(){
      const el = document.getElementById("emptyGuide");
      return el ? !el.hidden : false;
    })();
    return out;
  })()`, true).catch((e) => ({ error: e.message }));

  if (probe.error) {
    check("页面内探测", false, probe.error);
  } else {
    check("页面跑在 chrome-extension:// 源上", probe.protocol === "chrome-extension:", probe.origin);
    check("chrome.runtime / storage 是浏览器原生实现", probe.hasChrome && probe.hasRealRuntimeId && probe.hasStorage, probe.hasRealRuntimeId ? "runtime.id 在" : "无 runtime.id");
    check("没有桌面外壳垫片（window.DESK 不存在）", probe.hasDesk === false);
    check("html 上没有 data-nt-mode（仍是原来那张新标签页）", probe.ntMode === null, String(probe.ntMode));
    check("背景层 + 顶栏正常显示", probe.bgLayerVisible && probe.topbarVisible);
    check("卡片引擎 7 种就在", probe.cardsEngine);
    check("堆叠引擎随扩展一起加载", probe.stacksEngine);
    /* 框架扩展本来就是 0 卡片（DEFAULT_LAYOUT = []），所以这里只断言「配置对象在」，
       顺便看空页面引导是不是出来了 —— 那才是原扩展首次安装的样子。 */
    check("配置对象已加载（框架扩展 0 卡片是设计如此）", probe.configLoaded, "cards=" + probe.cardCount + " stacks=" + probe.stacks);
    check("空页面引导出现（原扩展首次安装的样子）", probe.emptyGuide === true, String(probe.emptyGuide));
    check("卡片数量与 DOM 一致", probe.domCards === probe.cardCount, probe.domCards + "/" + probe.cardCount);

    /* 真 storage 往返 + 走 app 自己的 CFG.save()：证明持久化链路没被改造弄坏 */
    const io = await win.webContents.executeJavaScript(`(async function(){
      const r = { steps: {} };
      r.steps.set = await new Promise(function(res){
        let done = false;
        try {
          chrome.storage.local.set({ "__probe__": 42 }, function(){
            done = true;
            res({ fired: true, err: (chrome.runtime.lastError && chrome.runtime.lastError.message) || null });
          });
        } catch (e) { res({ fired: false, err: e.message }); return; }
        setTimeout(function(){ if (!done) res({ fired: false, err: "timeout" }); }, 2000);
      });
      r.steps.get = await new Promise(function(res){
        try {
          chrome.storage.local.get(["__probe__"], function(v){ res(v && v.__probe__); });
        } catch (e) { res("throw:" + e.message); }
        setTimeout(function(){ res("timeout"); }, 2000);
      });
      try { r.steps.cfgSave = await CFG.save(); } catch (e) { r.steps.cfgSave = "throw:" + e.message; }
      return r;
    })()`, true).catch((e) => ({ error: e.message }));

    if (io.error) {
      check("storage 往返", false, io.error);
    } else {
      check("storage 写入回调触发", io.steps.set && io.steps.set.fired === true, io.steps.set && io.steps.set.err);
      check("storage 读回写入的值", io.steps.get === 42, String(io.steps.get));
      check("CFG.save() 走真 storage 成功", io.steps.cfgSave === true, String(io.steps.cfgSave));
    }
  }

  try {
    const img = await win.webContents.capturePage();
    fs.writeFileSync(SHOT, img.toPNG());
    console.log("shot=" + SHOT);
  } catch (e) {
    console.log("[shot] " + e.message);
  }

  finish();

  function finish() {
    const bad = rows.filter((r) => !r.ok).length;
    rows.forEach((r) => console.log((r.ok ? "  PASS " : "  FAIL ") + r.name + (r.extra ? "  [" + r.extra + "]" : "")));
    console.log(bad === 0 ? "EXTENSION-LOAD: PASS (" + rows.length + " 项)" : "EXTENSION-LOAD: FAIL (" + bad + "/" + rows.length + " 项不合格)");
    app.exit(bad === 0 ? 0 : 1);
  }
});
