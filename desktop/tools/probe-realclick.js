/* probe-realclick.js —— 用真实鼠标事件验证桌面模式下的「点磁贴」
 *
 * 为什么要这个：`probe-pin` / `--launch-probe` 都是 `dispatchEvent` 合成点击，
 * 绕过了「窗口在鼠标穿透 / 可交互之间切换」这一层。用户报「点了没用」，
 * 最可能的断点就在那一层：窗口一直处于 ignore 状态，点击直接穿透到桌面。
 *
 * 这个探针做真事：搬真实光标 → 看页面有没有把窗口切成可交互 → 真的按一次左键
 * → 查 trace.log 里有没有 [tile] / [launch] 记录。
 *
 * 用法：electron tools/probe-realclick.js --no-sandbox
 */
"use strict";

const { app, BrowserWindow, ipcMain, screen } = require("electron");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const PAGE = path.join(ROOT, "src", "newtab.html");
const DATA = path.join(ROOT, "data", "scratch-real");
const TRACE = path.join(DATA, "trace.log");

app.setPath("userData", path.join(DATA, "userdata"));
app.commandLine.appendSwitch("disable-features", "CalculateNativeWinOcclusion");

const MEM = {};
ipcMain.handle("app:info", () => ({ isDesktop: true, display: 0, displays: 1, mode: "desktop", layer: "bottom" }));
ipcMain.handle("app:display", () => ({ index: 0, total: 1, displays: [] }));
ipcMain.handle("store:get", (_e, keys) => {
  const out = {};
  (Array.isArray(keys) ? keys : [keys]).forEach((k) => { if (k in MEM) out[k] = MEM[k]; });
  return out;
});
ipcMain.handle("store:set", (_e, o) => { Object.assign(MEM, o || {}); return true; });
let mainWin = null;
ipcMain.handle("win:mouse", (_e, ignore) => {
  lastIgnore = !!ignore;
  /* 关键：这里必须真的调 setIgnoreMouseEvents，否则窗口一直处于穿透状态，
     点击全被桌面吃掉 —— 第一版探针就是漏了这句，结果自己骗自己。 */
  try { if (mainWin && !mainWin.isDestroyed()) mainWin.setIgnoreMouseEvents(!!ignore, { forward: true }); } catch (err) { /* 忽略 */ }
  return true;
});
ipcMain.handle("win:config", () => true);
ipcMain.handle("shell:openpath", async (_e, t) => {
  fs.appendFileSync(TRACE, "[launch] probe 收到启动请求 ← " + t + "\n");
  return { ok: true };
});

let lastIgnore = null;

function koffiUser32() {
  const koffi = require(path.join(ROOT, "node_modules", "koffi"));
  const u = koffi.load("user32.dll");
  return {
    SetCursorPos: u.func("bool SetCursorPos(int x, int y)"),
    mouse_event: u.func("void mouse_event(uint32_t flags, int32_t dx, int32_t dy, uint32_t data, uintptr_t extra)")
  };
}

app.whenReady().then(async () => {
  /* 准备独立存档：把用户真实配置复制过来，并把 links 卡改到主屏，方便在 0 号屏上点 */
  fs.mkdirSync(DATA, { recursive: true });
  const src = path.join(ROOT, "data", "config.json");
  const dst = path.join(DATA, "config.json");
  fs.copyFileSync(src, dst);
  const raw = JSON.parse(fs.readFileSync(dst, "utf8"));
  const cfg = raw["newtab.config.v1"] || raw;
  (cfg.cards || []).forEach((c) => { c.display = 0; });
  raw["newtab.config.v1"] = cfg;
  fs.writeFileSync(dst, JSON.stringify(raw));
  Object.assign(MEM, raw);
  fs.writeFileSync(TRACE, "");

  const d = screen.getPrimaryDisplay();
  const win = new BrowserWindow({
    x: d.bounds.x, y: d.bounds.y, width: d.bounds.width, height: d.bounds.height,
    show: true, frame: false, transparent: true, skipTaskbar: true, resizable: false,
    alwaysOnTop: false, hasShadow: false,
    webPreferences: {
      preload: path.join(ROOT, "electron", "preload.js"),
      contextIsolation: false, sandbox: false, backgroundThrottling: false,
      additionalArguments: ["--nt-mode=desktop", "--nt-topbar=0", "--nt-display=0"]
    }
  });
  mainWin = win;
  win.setIgnoreMouseEvents(true, { forward: true });
  win.webContents.on("console-message", (_e, _lvl, msg) => {
    if (/^\[(tile|launch)\]/.test(String(msg))) fs.appendFileSync(TRACE, String(msg) + "\n");
  });

  /* 和主进程一样的 50ms 光标轮询：页面靠它做命中测试，再回调 win:mouse */
  let timer = null;
  const startWatch = () => {
    timer = setInterval(() => {
      if (win.isDestroyed()) return;
      const p = screen.getCursorScreenPoint();
      const b = win.getContentBounds();
      const x = p.x - b.x, y = p.y - b.y;
      if (x < 0 || y < 0 || x > b.width || y > b.height) return;
      win.webContents.send("nt:cursor", { x, y });
    }, 50);
  };

  await new Promise((r) => { win.webContents.once("did-finish-load", () => r()); win.loadFile(PAGE, { query: { mode: "desktop", topbar: "0", display: "0", displays: "1" } }); });
  await new Promise((r) => setTimeout(r, 2500));
  startWatch();

  const u = koffiUser32();
  const before = screen.getCursorScreenPoint();

  /* ① 光标挪到磁贴上 → 窗口应该切成「可交互」 */
  const info = await win.webContents.executeJavaScript(`(function () {
    const tiles = Array.prototype.slice.call(document.querySelectorAll('.card[data-card-type="links"] a.link'));
    const t = tiles.find(function (a) { const n = a.querySelector(".link-name"); return n && n.textContent !== "编辑"; });
    if (!t) return null;
    const r = t.getBoundingClientRect();
    return { name: (t.querySelector(".link-name") || {}).textContent, cx: r.left + r.width / 2, cy: r.top + r.height / 2 };
  })()`, true);

  if (!info) {
    console.log("  FAIL 页面上找不到可点的磁贴");
    console.log("REALCLICK: FAIL (0/1)");
    app.exit(1);
    return;
  }

  const d1 = win.getContentBounds();
  const dip = { x: d1.x + info.cx, y: d1.y + info.cy };
  const phys = screen.dipToScreenPoint(dip);
  u.SetCursorPos(Math.round(phys.x), Math.round(phys.y));
  await new Promise((r) => setTimeout(r, 400));

  const statsOnCard = await win.webContents.executeJavaScript("JSON.stringify(window.__NT_DESKTOP_LAYER ? window.__NT_DESKTOP_LAYER.stats : null)", true);
  const ignoringOnCard = lastIgnore;

  /* ② 真按一次左键 */
  u.mouse_event(0x0002, 0, 0, 0, 0);   // LEFTDOWN
  await new Promise((r) => setTimeout(r, 60));
  u.mouse_event(0x0004, 0, 0, 0, 0);   // LEFTUP
  await new Promise((r) => setTimeout(r, 800));

  const trace = fs.existsSync(TRACE) ? fs.readFileSync(TRACE, "utf8") : "";
  const sawTile = /\[tile\]/.test(trace);
  const sawLaunch = /\[launch\]/.test(trace);

  /* ③ 光标挪到空白处 → 应该变回穿透 */
  const empty = await win.webContents.executeJavaScript(`(function () {
    for (let y = 40; y < innerHeight - 40; y += 40) {
      for (let x = innerWidth - 80; x > 200; x -= 60) {
        const el = document.elementFromPoint(x, y);
        if (el && !el.closest(".card, .topbar, .empty-guide, .banner")) return { x: x, y: y };
      }
    }
    return { x: innerWidth - 60, y: innerHeight - 60 };
  })()`, true);
  const emptyPhys = screen.dipToScreenPoint({ x: d1.x + empty.x, y: d1.y + empty.y });
  u.SetCursorPos(Math.round(emptyPhys.x), Math.round(emptyPhys.y));
  await new Promise((r) => setTimeout(r, 400));
  const ignoringEmpty = lastIgnore;

  try { u.SetCursorPos(before.x, before.y); } catch (e) { /* 还原光标 */ }
  if (timer) clearInterval(timer);

  const rows = [
    { ok: ignoringOnCard === false, name: "光标移到磁贴上时窗口变成可交互（不再穿透）", extra: "ignore=" + ignoringOnCard },
    { ok: sawTile, name: "真实左键点击被页面接住（trace 里有 [tile]）", extra: "stats=" + String(statsOnCard).slice(0, 80) },
    { ok: sawLaunch, name: "点击走到了主进程（trace 里有 [launch]）", extra: "" },
    { ok: ignoringEmpty === true, name: "光标移开后恢复穿透", extra: "ignore=" + ignoringEmpty }
  ];
  let bad = 0;
  rows.forEach((r) => { if (!r.ok) bad++; console.log((r.ok ? "  PASS " : "  FAIL ") + r.name + "  [" + r.extra + "]"); });
  console.log("--- trace.log ---");
  console.log(trace.trim() || "(空)");
  console.log(bad ? "REALCLICK: FAIL (" + bad + "/" + rows.length + ")" : "REALCLICK: PASS (" + rows.length + " 项)");
  app.exit(bad ? 1 : 0);
});
