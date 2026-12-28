/* probe-idle.js —— 量「空闲时到底有没有在重绘」
 * ==================================================================
 * 用户要求「完全不闪」。闪的本质是**窗口在重绘**，所以这里不靠肉眼，直接数帧：
 * 用 CDP 的 Page.startScreencast 抓合成器真正提交的帧数。
 *
 *   ① 空闲 8 秒（ProcWatch 没跑、没人操作）→ 帧数应该接近 0
 *      （时钟只在分钟变化时写 DOM，数据轮询在编辑态/弹窗态不写 DOM）
 *   ② 故意改一次文字 → 必须抓到帧，证明 ① 的 0 不是「探针根本没工作」
 *
 * 用法：electron tools/probe-idle.js --no-sandbox [--seconds=8]
 */
"use strict";

const { app, BrowserWindow } = require("electron");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const PAGE = path.join(ROOT, "src", "newtab.html");
const secArg = process.argv.find((a) => a.startsWith("--seconds="));
const SECONDS = secArg ? Number(secArg.slice(10)) || 8 : 8;

app.commandLine.appendSwitch("disable-gpu-sandbox");
app.commandLine.appendSwitch("disable-features", "CalculateNativeWinOcclusion");
app.commandLine.appendSwitch("disable-backgrounding-occluded-windows");
app.commandLine.appendSwitch("disable-renderer-backgrounding");
app.setPath("userData", path.join(ROOT, "data", "userdata-idle"));

const rows = [];
const check = (name, ok, extra) => rows.push({ name, ok: !!ok, extra: extra === undefined ? "" : String(extra) });

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1400, height: 900, show: false,
    webPreferences: {
      preload: path.join(ROOT, "electron", "preload.js"),
      contextIsolation: false,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false,
      additionalArguments: ["--nt-mode=desktop", "--nt-topbar=0", "--nt-display=0"]
    }
  });

  const loadErr = await new Promise((resolve) => {
    win.webContents.once("did-fail-load", (_e, code, desc) => resolve(code + " " + desc));
    win.webContents.once("did-finish-load", () => resolve(null));
    win.loadFile(PAGE, { query: { mode: "desktop", topbar: "0", display: "0" } }).catch((e) => resolve(e.message));
  });
  check("页面加载（桌面模式外观）", !loadErr, loadErr);
  await new Promise((r) => setTimeout(r, 2000));

  /* 摆两张卡，让页面里有内容（空闲帧数才有意义） */
  await win.webContents.executeJavaScript(`(function () {
    CFG.data.cards = [];
    CFG.addCard({ type: "gauge", x: 0, y: 0, w: 4, h: 4, config: { metric: "cpu" } });
    CFG.addCard({ type: "host", x: 4, y: 0, w: 4, h: 4 });
    NT.syncCards();
    return true;
  })()`, true);
  await new Promise((r) => setTimeout(r, 800));

  const dbg = win.webContents.debugger;
  dbg.attach("1.3");
  let frames = 0;
  dbg.on("message", (_e, method) => { if (method === "Page.screencastFrame") frames++; });
  await dbg.sendCommand("Page.enable");
  await dbg.sendCommand("Page.startScreencast", { format: "jpeg", quality: 20, everyNthFrame: 1 });

  /* ① 空闲：只挂着，什么都不做 */
  frames = 0;
  await new Promise((r) => setTimeout(r, SECONDS * 1000));
  const idleFrames = frames;

  /* ② 对照：真改一次文字，必须能抓到帧 */
  frames = 0;
  await win.webContents.executeJavaScript(`(function () {
    document.querySelector(".card-body").appendChild(document.createTextNode(" x"));
    document.getElementById("clockSub").textContent = "probe-" + Date.now();
    return true;
  })()`, true);
  await new Promise((r) => setTimeout(r, 1500));
  const forcedFrames = frames;

  await dbg.sendCommand("Page.stopScreencast");
  dbg.detach();

  const perMinute = Math.round((idleFrames / SECONDS) * 60);
  check("空闲时几乎不重绘（< 1 帧/秒）", idleFrames / SECONDS < 1, "frames=" + idleFrames + " in " + SECONDS + "s（≈" + perMinute + " 帧/分）");
  check("探针本身有效（改文字能抓到帧）", forcedFrames > 0, "frames=" + forcedFrames);

  let bad = 0;
  rows.forEach((r) => { if (!r.ok) bad++; });
  rows.forEach((r) => console.log((r.ok ? "  PASS " : "  FAIL ") + r.name + (r.extra ? "  [" + r.extra + "]" : "")));
  console.log(bad ? "IDLE: FAIL (" + bad + "/" + rows.length + ")" : "IDLE: PASS (" + rows.length + " 项)");
  app.exit(bad ? 1 : 0);
});
