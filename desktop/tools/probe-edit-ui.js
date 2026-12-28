/* probe-edit-ui.js —— 编辑模式的「顶栏不挡卡片、布局不跳、卡片不掉出屏幕」
 * ==================================================================
 * 用户反馈两件事：
 *   ① 编辑时为了给顶栏让位，网格整体往下移了 —— 编辑态跟实际位置对不上；
 *   ② 卡片堆叠在屏幕下方时容易跑到屏幕外面，既拖不回来也点不到 ×。
 *
 * 这里分别量：
 *   A. 进 / 出编辑，卡片像素位置必须**完全一样**（0px 位移）
 *   B. 编辑态下顶栏默认是藏着的（不挡第一排卡片）
 *   C. 指针贴到屏幕最上方时顶栏才滑下来，移开又收回
 *   D. 一张被塞到屏幕外面的卡片，`GRID.rescueOffscreen()` 要把它拉回可见区域
 *   E. 拖到屏幕下边缘之外，落位也必须被夹在可见范围内
 *
 * 用法：electron tools/probe-edit-ui.js --no-sandbox
 */
"use strict";

const { app, BrowserWindow, ipcMain } = require("electron");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const PAGE = path.join(ROOT, "src", "newtab.html");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const MEM = {};
ipcMain.handle("app:info", () => ({ isDesktop: true, display: 0, displays: 1, mode: "desktop", layer: "bottom" }));
ipcMain.handle("app:display", () => ({ index: 0, total: 1, displays: [] }));
ipcMain.handle("store:get", (_e, keys) => {
  const out = {};
  (Array.isArray(keys) ? keys : [keys]).forEach((k) => { if (k in MEM) out[k] = MEM[k]; });
  return out;
});
ipcMain.handle("store:set", (_e, o) => { Object.assign(MEM, o || {}); return true; });
ipcMain.handle("win:mouse", () => true);
ipcMain.handle("win:config", () => true);
ipcMain.on("win:close", () => {});
ipcMain.on("win:minimize", () => {});
ipcMain.on("app:quit", () => {});

app.commandLine.appendSwitch("disable-features", "CalculateNativeWinOcclusion");
app.commandLine.appendSwitch("disable-backgrounding-occluded-windows");
app.commandLine.appendSwitch("disable-renderer-backgrounding");
app.setPath("userData", path.join(ROOT, "data", "userdata-ui"));

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    /* 必须是「可见」的窗口：隐藏窗口里 CSS 过渡的时间轴不推进，
       量 opacity/transform 永远读到起始值。放到屏幕外就是不挡人。 */
    width: 1400, height: 900, show: true, x: -4000, y: -4000,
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
    win.loadFile(PAGE, { query: { mode: "desktop", topbar: "0", display: "0", displays: "1", edit: "0" } });
  });
  await sleep(1800);

  /* 摆两张卡（一张贴顶、一张垫底）*/
  await win.webContents.executeJavaScript(`(function () {
    CFG.data.cards = [];
    CFG.data.stacks = [];
    CFG.addCard({ type: "gauge", x: 0, y: 0, w: 4, h: 4, config: { metric: "cpu" } });
    CFG.addCard({ type: "host", x: 8, y: 0, w: 4, h: 3 });
    NT.syncCards();
    return true;
  })()`, true);
  await sleep(600);

  const js = (code) => win.webContents.executeJavaScript(code, true);

  const rectsOf = `(function () {
    return Array.prototype.map.call(document.querySelectorAll("#grid .card"), function (el) {
      const r = el.getBoundingClientRect();
      return Math.round(r.left) + "," + Math.round(r.top) + "," + Math.round(r.width) + "," + Math.round(r.height);
    });
  })()`;

  /* ---- A. 进编辑前后，卡片位置必须一模一样 ---- */
  const before = await js(rectsOf);
  await js(`NT.setEditing(true); true`);
  await sleep(500);
  const after = await js(rectsOf);
  const sameLayout = JSON.stringify(before) === JSON.stringify(after);

  /* ---- F. 网格铺满可用高度、最后一行真的能落位（不再"最下面空一格"） ---- */
  const fill = await js(`(function () {
    const used = GRID.rows * GRID.cell + (GRID.rows - 1) * GRID.gap;
    const avail = GRID.availableHeight();
    const rows = GRID.maxRows();
    const spot = GRID.nearestFree(null, 0, rows - 1, 2, 1);
    return { err: Math.round(avail - used), rows: rows, spotY: spot ? spot.y : -1 };
  })()`);
  /* ---- B. 编辑态下顶栏默认藏着 ---- */
  const hidden = await js(`(function () {
    const bar = document.getElementById("topbar");
    const cs = getComputedStyle(bar);
    return { bar: document.documentElement.getAttribute("data-nt-bar"), opacity: cs.opacity, pe: cs.pointerEvents, transform: cs.transform };
  })()`);
  const barHidden = hidden.bar !== "1" && Number(hidden.opacity) === 0 && hidden.pe === "none";

  /* ---- C. 指针贴顶 → 顶栏下来；移开 → 收回 ---- */
  const top = await js(`(async function () {
    const ev = (y) => new MouseEvent("mousemove", { clientY: y, clientX: 400, bubbles: true });
    window.dispatchEvent(ev(3));
    await new Promise(r => setTimeout(r, 260));
    const on = { bar: document.documentElement.getAttribute("data-nt-bar"), opacity: getComputedStyle(document.getElementById("topbar")).opacity };
    window.dispatchEvent(ev(500));
    await new Promise(r => setTimeout(r, 300));
    const off = { bar: document.documentElement.getAttribute("data-nt-bar"), opacity: getComputedStyle(document.getElementById("topbar")).opacity };
    return { on: on, off: off };
  })()`, true);
  const barReveal = top.on.bar === "1" && Number(top.on.opacity) === 1;
  const barRetract = top.off.bar !== "1" && Number(top.off.opacity) === 0;

  /* ---- D. 屏幕外的卡片被拉回来 ---- */
  const rescued = await js(`(function () {
    const card = CFG.data.cards[0];
    card.y = 400;                 // 故意塞到远在屏幕下面
    GRID.layoutAll();
    const rows = GRID.maxRows();
    const n = GRID.rescueOffscreen();
    const maxY = rows - card.h;
    return { n: n, rows: rows, y: card.y, fits: card.y + card.h <= rows, expectY: Math.max(0, maxY) };
  })()`);

  /* ---- E. 拖到屏幕外，落位夹回可见范围 ---- */
  const clamped = await js(`(async function () {
    const sleep = (ms) => new Promise(r => setTimeout(r, ms));
    const el = document.querySelector("#grid .card");
    const r = el.getBoundingClientRect();
    const cx = Math.round(r.left + r.width / 2), cy = Math.round(r.top + r.height / 2);
    const mk = (t, x, y, b) => new PointerEvent(t, { clientX: x, clientY: y, bubbles: true, cancelable: true, pointerId: 1, button: 0, buttons: b });
    el.dispatchEvent(mk("pointerdown", cx, cy, 1));
    window.dispatchEvent(mk("pointermove", cx, cy + 6000, 1));   // 往下拖到屏幕外
    await sleep(60);
    window.dispatchEvent(mk("pointerup", cx, cy + 6000, 0));
    await sleep(200);
    const card = CFG.card(el.dataset.cardId);
    return { y: card.y, h: card.h, rows: GRID.maxRows(), fits: card.y + card.h <= GRID.maxRows() };
  })()`, true);


  const rows = [
    { name: "进/出编辑，卡片像素位置不变", ok: sameLayout, extra: before.join(" | ") + " vs " + after.join(" | ") },
    { name: "编辑态顶栏默认藏着（不挡卡片）", ok: barHidden, extra: "opacity=" + hidden.opacity + " pe=" + hidden.pe },
    { name: "指针贴顶时顶栏落下", ok: barReveal, extra: "bar=" + top.on.bar + " opacity=" + top.on.opacity },
    { name: "指针移开后顶栏收回", ok: barRetract, extra: "bar=" + top.off.bar + " opacity=" + top.off.opacity },
    { name: "屏幕外的卡片能被拉回可见区域", ok: rescued.n >= 1 && rescued.fits, extra: "rows=" + rescued.rows + " y=" + rescued.y + "(期望 " + rescued.expectY + ")" },
    { name: "拖到屏幕外，落位被夹回可见范围", ok: clamped.fits, extra: "y=" + clamped.y + " h=" + clamped.h + " rows=" + clamped.rows },
    {
      name: "网格铺满可用高度（最下面不留空带）并留出可落位的最后一行",
      ok: Math.abs(fill.err) <= 8 && fill.spotY === fill.rows - 1,
      extra: "行数=" + fill.rows + " 高度差=" + fill.err + "px 最后一行落点y=" + fill.spotY
    }
  ];

  const bad = rows.filter((r) => !r.ok).length;
  rows.forEach((r) => console.log((r.ok ? "  PASS " : "  FAIL ") + r.name + "  [" + r.extra + "]"));
  console.log(bad ? "EDIT-UI: FAIL (" + bad + "/" + rows.length + ")" : "EDIT-UI: PASS (" + rows.length + " 项)");
  app.exit(bad ? 1 : 0);
});
