/* probe-drag.js —— 量「编辑模式下拖完一张卡之后会不会闪」
 * ==================================================================
 * 用户反馈：编辑模式里拖一下卡片，松手后闪一下。
 * 闪 = 连着重绘好几帧，所以这里用 CDP 数合成器帧：
 *
 *   ① 拖动前空转 1.5s            → 期望 0 帧
 *   ② 按住 + 移动（不松手）       → 帧继续（位置在动，属正常）
 *   ③ 松手后 500ms               → 期望 ≤ 2 帧（只提交最终一帧）
 *   ④ 再空转 1.5s                → 期望 0 帧
 *
 * ③ 是重点：卡片带 `transition: transform .18s`，如果松手时还走过渡，
 * 这 180ms 会补间出一串帧 —— 肉眼就是「闪一下」。所以这一步卡得很紧。
 *
 * 用法：electron tools/probe-drag.js --no-sandbox
 */
"use strict";

const { app, BrowserWindow, ipcMain } = require("electron");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const PAGE = path.join(ROOT, "src", "newtab.html");

/* preload 会调这几个通道，独立跑探针时必须自己应答，
   否则页面一启动就满屏 "No handler registered"，量出来的帧全是错误引起的 */
const MEM = {};
ipcMain.handle("app:info", () => ({ version: "1.5.3", isDesktop: true, display: 0, displays: 1, mode: "desktop", layer: "bottom" }));
ipcMain.handle("app:display", () => ({ index: 0, total: 1, displays: [] }));
ipcMain.handle("store:get", (_e, keys) => {
  const out = {};
  (Array.isArray(keys) ? keys : [keys]).forEach((k) => { if (k in MEM) out[k] = MEM[k]; });
  return out;
});
ipcMain.handle("store:set", (_e, obj) => { Object.assign(MEM, obj || {}); return true; });
ipcMain.handle("win:mouse", () => true);
ipcMain.handle("win:config", () => true);
ipcMain.on("win:close", () => {});
ipcMain.on("win:minimize", () => {});
ipcMain.on("app:quit", () => {});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

app.commandLine.appendSwitch("disable-features", "CalculateNativeWinOcclusion");
app.commandLine.appendSwitch("disable-backgrounding-occluded-windows");
app.commandLine.appendSwitch("disable-renderer-backgrounding");
app.setPath("userData", path.join(ROOT, "data", "userdata-drag"));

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

  await new Promise((resolve) => {
    win.webContents.once("did-finish-load", () => resolve(null));
    win.loadFile(PAGE, { query: { mode: "desktop", topbar: "0", display: "0" } });
  });
  await sleep(2000);

  /* 摆两张卡并进入编辑模式 */
  await win.webContents.executeJavaScript(`(function () {
    CFG.data.cards = [];
    CFG.addCard({ type: "gauge", x: 0, y: 0, w: 4, h: 4, config: { metric: "cpu" } });
    CFG.addCard({ type: "host", x: 4, y: 0, w: 4, h: 4 });
    NT.syncCards();
    NT.setEditing(true);
    return true;
  })()`, true);
  await sleep(900);

  /* 拖动手势的三段：按下 / 移动 / 松开，分开执行，好把计帧窗口卡在松手那一刻 */
  const GRAB = `(function () {
    const el = document.querySelector("#grid .card");
    const r = el.getBoundingClientRect();
    const cx = Math.round(r.left + r.width / 2), cy = Math.round(r.top + r.height / 2);
    window.__ntPT = { x: cx, y: cy };
    const mk = (t, x, y, buttons) => new PointerEvent(t, {
      clientX: x, clientY: y, bubbles: true, cancelable: true, pointerId: 1, button: 0, buttons: buttons
    });
    el.dispatchEvent(mk("pointerdown", cx, cy, 1));
    return true;
  })()`;

  const MOVE = `(async function () {
    const p = window.__ntPT;
    const mk = (t, x, y) => new PointerEvent(t, {
      clientX: x, clientY: y, bubbles: true, cancelable: true, pointerId: 1, button: 0, buttons: 1
    });
    for (let i = 1; i <= 3; i++) {
      window.dispatchEvent(mk("pointermove", p.x + i * 90, p.y));
      await new Promise(r => setTimeout(r, 30));
    }
    return true;
  })()`;

  const DROP = `(function () {
    const p = window.__ntPT;
    window.dispatchEvent(new PointerEvent("pointerup", {
      clientX: p.x + 270, clientY: p.y, bubbles: true, cancelable: true, pointerId: 1, button: 0, buttons: 0
    }));
    return true;
  })()`;

  const dbg = win.webContents.debugger;
  dbg.attach("1.3");
  let frames = 0;
  dbg.on("message", (_e, method) => { if (method === "Page.screencastFrame") frames++; });
  await dbg.sendCommand("Page.enable");
  await dbg.sendCommand("Page.startScreencast", { format: "jpeg", quality: 20, everyNthFrame: 1 });

  /* 预热：screencast 启动时会立刻吐一帧全图，先把这段抖掉再计基线 */
  await sleep(1200);

  /* ① 拖动前空转 */
  frames = 0;
  await sleep(1500);
  const idleBefore = frames;

  /* ② 按下 + 移动 */
  await win.webContents.executeJavaScript(GRAB, true);
  frames = 0;
  await win.webContents.executeJavaScript(MOVE, true);
  const duringDrag = frames;

  /* ③ 松手瞬后的 500ms —— 有过渡的话这里会是一串帧 */
  frames = 0;
  await win.webContents.executeJavaScript(DROP, true);
  await sleep(500);
  const afterDrop = frames;

  /* ④ 再空转 */
  await sleep(600);
  frames = 0;
  await sleep(1500);
  const idleAfter = frames;

  /* ⑤ 拖完得真的落到实处：配置里的 x 变了、DOM 的 --gx 跟着变、transform 已归零 */
  const landed = await win.webContents.executeJavaScript(`(function () {
    const el = document.querySelector("#grid .card");
    const card = CFG.card(el.dataset.cardId);
    return {
      x: card.x,
      gx: el.style.getPropertyValue("--gx"),
      tf: el.style.transform || "",
      moved: card.x > 0
    };
  })()`, true);

  await dbg.sendCommand("Page.stopScreencast");
  dbg.detach();

  const rows = [
    { name: "拖动前空转不重绘", ok: idleBefore === 0, extra: "frames=" + idleBefore },
    { name: "拖动过程确实在重绘（卡片跟着走）", ok: duringDrag > 0, extra: "frames=" + duringDrag },
    { name: "松手后不补间、不再连着重绘", ok: afterDrop <= 2, extra: "frames=" + afterDrop },
    { name: "松手静置后回到 0 帧", ok: idleAfter === 0, extra: "frames=" + idleAfter },
    {
      name: "拖完真的落到了新格子（transform 已归零）",
      ok: landed.moved && landed.gx === String(landed.x + 1) && landed.tf === "",
      extra: "x=" + landed.x + " --gx=" + landed.gx + " transform='" + landed.tf + "'"
    }
  ];

  const bad = rows.filter((r) => !r.ok).length;
  rows.forEach((r) => console.log((r.ok ? "  PASS " : "  FAIL ") + r.name + "  [" + r.extra + "]"));
  console.log(bad ? "DRAG: FAIL (" + bad + "/" + rows.length + ")" : "DRAG: PASS (" + rows.length + " 项)");
  app.exit(bad ? 1 : 0);
});
