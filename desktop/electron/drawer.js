"use strict";
/* 收纳模式（抽屉 / 应用坞）
   ---------------------------------------------------------------
   一个「从屏幕下沿滑出来」的面板：Alt+X 唤出，失焦或再按一次收回，
   出现在鼠标所在那块屏。面板本身是透明无边框窗，圆角/透明度/背景色/模糊
   全在页面里画（模糊 = 唤出前先截一张那块屏的图，页面里 CSS 再糊它，
   所以锯齿边缘、Win10 没有 DWM 圆角这些问题都不用管）。

   面板里能放两类东西：
     · 卡片：直接复用桌面那套卡片（屏幕页看 card.display，收纳页看 card.vpage）
     · 文件 / 快捷方式 / 文件夹：真真正正落在磁盘上（收纳根目录可自定义），
       双击就能开。默认根目录 <数据目录>\drawer，也可以直接指到真实桌面。
   收纳模式与桌面模式互不影响，可以同时开。
   ---------------------------------------------------------------
   宿主依赖（main.js 注入，避免和 main.js 循环 require）：
     DATA_DIR / SRC / readJson / writeJsonAtomic / trace /
     sortedDisplays() / rebuildTrayMenu()
*/

const path = require("node:path");
const fs = require("node:fs");
const { BrowserWindow, ipcMain, screen, shell, dialog, desktopCapturer, app, globalShortcut } = require("electron");
const geom = require("./drawer-geom");

const HOST = {
  DATA_DIR: "",
  SRC: "",
  readJson: (f, d) => d,
  writeJsonAtomic: () => {},
  trace: () => {},
  sortedDisplays: () => screen.getAllDisplays(),
  rebuildTrayMenu: () => {}
};

const DEFAULTS = {
  enabled: true,
  hotkey: "Alt+X",
  widthRatio: 0.9,
  maxWidth: 1680,
  heightRatio: 0.62,
  radius: 24,
  opacity: 0.86,
  bgColor: "#0b1220",
  blur: 26,
  rootDir: "",
  moveInsteadOfCopy: false,
  hideScreens: [],
  pages: [],
  activePage: "",
  showCards: true,
  showFiles: true,
  hideOnBlur: true
};

let cfg = null;
let winRef = null;        // { win, idx, displayId, ready }
let shown = false;
let pendingShow = false;
let hideTimer = null;
let backdropCache = { key: "", url: "" };
const iconCache = new Map();
let lastError = "";

/* ---------------- 配置 ---------------- */

function cfgFile() {
  return path.join(HOST.DATA_DIR, "drawer.json");
}

function normalize(next) {
  if (next) cfg = next;
  cfg.widthRatio = geom.clamp(cfg.widthRatio, 0.3, 1);
  cfg.heightRatio = geom.clamp(cfg.heightRatio, 0.2, 1);
  cfg.maxWidth = geom.clamp(cfg.maxWidth, 360, 12000);
  cfg.radius = geom.clamp(cfg.radius, 0, 60);
  cfg.opacity = geom.clamp(cfg.opacity, 0.05, 1);
  cfg.blur = geom.clamp(cfg.blur, 0, 80);
  if (!/^#[0-9a-fA-F]{6}$/.test(String(cfg.bgColor))) cfg.bgColor = DEFAULTS.bgColor;
  if (!Array.isArray(cfg.hideScreens)) cfg.hideScreens = [];
  if (!Array.isArray(cfg.pages)) cfg.pages = [];
  if (typeof cfg.hotkey !== "string" || !cfg.hotkey.trim()) cfg.hotkey = DEFAULTS.hotkey;
  cfg.showCards = cfg.showCards !== false;
  cfg.showFiles = cfg.showFiles !== false;
  cfg.hideOnBlur = cfg.hideOnBlur !== false;
  cfg.moveInsteadOfCopy = cfg.moveInsteadOfCopy === true;
  cfg.enabled = cfg.enabled !== false;
  return cfg;
}

function load() {
  const saved = HOST.readJson(cfgFile(), {});
  cfg = Object.assign({}, DEFAULTS, saved);
  const out = normalize();
  // 第一次运行：把默认值落盘，用户才知道有这个文件可以改
  if (!saved || Object.keys(saved).length === 0) {
    try { HOST.writeJsonAtomic(cfgFile(), out); } catch (e) { HOST.trace("[drawer] 默认配置写不进去：" + e.message); }
  }
  return out;
}

function save(patch) {
  cfg = normalize(Object.assign({}, cfg, patch || {}));
  try { HOST.writeJsonAtomic(cfgFile(), cfg); } catch (e) { HOST.trace("[drawer] 配置写不进去：" + e.message); }
  return cfg;
}

function rootDir() {
  const custom = String(cfg.rootDir || "").trim();
  return custom ? path.resolve(custom) : path.join(HOST.DATA_DIR, "drawer");
}

function ensureDir(p) {
  try { fs.mkdirSync(p, { recursive: true }); } catch (e) { /* 权限问题下面读写会自己报 */ }
  return p;
}

function publicCfg() {
  return Object.assign({}, cfg, { resolvedRoot: rootDir() });
}

/* ---------------- 页面 ---------------- */

function displays() {
  try { return HOST.sortedDisplays(); } catch (e) { return screen.getAllDisplays(); }
}

function pages() {
  return geom.pageList(displays(), cfg);
}

function pageOf(id) {
  const list = pages();
  return geom.pageById(list, id) || list[0] || null;
}

function pageDir(page) {
  return ensureDir(path.join(rootDir(), page.folder));
}

/* ---------------- 文件 ---------------- */

function existsIn(dir, name) {
  try { fs.accessSync(path.join(dir, name)); return true; } catch (e) { return false; }
}

function listItems(page) {
  const dir = pageDir(page);
  let names = [];
  try { names = fs.readdirSync(dir); } catch (e) { return { dir: dir, items: [], error: String(e.message) }; }
  const items = [];
  names.forEach(function (name) {
    if (name.charAt(0) === ".") return;
    const full = path.join(dir, name);
    let st = null;
    try { st = fs.statSync(full); } catch (e) { return; }
    items.push({
      name: name,
      dir: st.isDirectory(),
      size: st.size,
      mtime: st.mtimeMs,
      ext: st.isDirectory() ? "" : path.extname(name).replace(/^\./, "").toLowerCase()
    });
  });
  items.sort(function (a, b) {
    if (a.dir !== b.dir) return a.dir ? -1 : 1;
    return a.name.localeCompare(b.name, "zh");
  });
  return { dir: dir, items: items };
}

function fullPath(page, name) {
  const safe = geom.safeName(name);
  if (!safe) throw new Error("名字不合法");
  const dir = pageDir(page);
  const full = path.join(dir, safe);
  /* 防止 ../ 之类跑出收纳目录 */
  if (path.dirname(path.resolve(full)) !== path.resolve(dir)) throw new Error("路径越界");
  return full;
}

/* 取一个文件的系统图标，缩到 size×size 的 data URL（拿不到返回 ""） */
async function iconDataUrl(p, size) {
  try {
    const img = await app.getFileIcon(p, { size: "large" });
    if (!img || img.isEmpty()) return "";
    return img.resize({ width: size, height: size, quality: "best" }).toDataURL();
  } catch (e) {
    return "";
  }
}

/* .lnk / .url 直接取到的是系统那个「通用快捷方式」白图标（两个不同的快捷方式出来一模一样），
   所以先顺着快捷方式找到它指向的图标文件 / 目标程序，用目标自己的图标。 */
function shortcutIconSource(p) {
  const ext = path.extname(p).toLowerCase();
  if (ext === ".lnk") {
    try {
      const link = shell.readShortcutLink(p);
      if (link && link.icon) return link.icon;
      if (link && link.target) return link.target;
    } catch (e) { /* 坏快捷方式 / 目标是 UWP，忽略 */ }
    return "";
  }
  if (ext === ".url") {
    try {
      const txt = fs.readFileSync(p, "utf8");
      const icon = /^\s*IconFile\s*=\s*(.+)$/im.exec(txt);
      if (icon) return icon[1].trim().replace(/^"|"$/g, "");
      const url = /^\s*URL\s*=\s*(.+)$/im.exec(txt);
      if (url) return url[1].trim();
    } catch (e) { /* 读不了就当没有 */ }
  }
  return "";
}

async function iconFor(full) {
  const key = String(full);
  const hit = iconCache.get(key);
  if (hit && Date.now() - hit.at < 120000) return hit.url;
  let url = "";
  const viaTarget = shortcutIconSource(full);
  if (viaTarget) url = await iconDataUrl(viaTarget, 48);
  if (!url) url = await iconDataUrl(full, 48);
  iconCache.set(key, { url: url, at: Date.now() });
  return url;
}

async function addPaths(page, paths) {
  const dir = pageDir(page);
  const added = [];
  const failed = [];
  for (const raw of paths || []) {
    const src = String(raw || "");
    if (!src) continue;
    try {
      if (!fs.existsSync(src)) throw new Error("源文件不存在");
      const isDir = fs.statSync(src).isDirectory();
      const name = geom.uniqueName(dir, path.basename(src), isDir, function (p) { return fs.existsSync(p); });
      const dest = path.join(dir, name);
      if (cfg.moveInsteadOfCopy) {
        try {
          fs.renameSync(src, dest);            // 同盘：秒搬
        } catch (e) {
          await fs.promises.cp(src, dest, { recursive: true });   // 跨盘：复制
          try { await fs.promises.rm(src, { recursive: true, force: true }); } catch (e2) { /* 删不掉就留着 */ }
        }
      } else {
        await fs.promises.cp(src, dest, { recursive: true });
      }
      added.push(name);
    } catch (e) {
      failed.push(path.basename(src) + "：" + String((e && e.message) || e));
    }
  }
  return { dir: dir, added: added, failed: failed };
}

/* ---------------- 背景截图（模糊的来源） ---------------- */

async function backdropFor(display, panel) {
  const key = [display.id, display.bounds.width, display.bounds.height, display.scaleFactor, panel.width, panel.height].join(":");
  if (backdropCache.key === key && backdropCache.url) return backdropCache.url;
  try {
    const scale = display.scaleFactor || 1;
    const size = {
      width: Math.max(1, Math.round(display.bounds.width * scale)),
      height: Math.max(1, Math.round(display.bounds.height * scale))
    };
    const sources = await desktopCapturer.getSources({ types: ["screen"], thumbnailSize: size });
    const src = sources.filter(function (s) { return String(s.display_id) === String(display.id); })[0] || sources[0];
    if (!src || !src.thumbnail || src.thumbnail.isEmpty()) return "";
    const url = "data:image/jpeg;base64," + src.thumbnail.toJPEG(84).toString("base64");
    backdropCache = { key: key, url: url };
    return url;
  } catch (e) {
    HOST.trace("[drawer] 背景截图失败：" + String((e && e.message) || e));
    return "";
  }
}

/* ---------------- 窗口 ---------------- */

function send(channel, payload) {
  const r = winRef;
  if (!r || !r.win || r.win.isDestroyed()) return;
  try { r.win.webContents.send(channel, payload); } catch (e) { /* 忽略 */ }
}

function displayUnderMouse() {
  try {
    const pt = screen.getCursorScreenPoint();
    return screen.getDisplayNearestPoint(pt) || screen.getPrimaryDisplay();
  } catch (e) {
    return screen.getPrimaryDisplay();
  }
}

function ensureWindow(display) {
  const list = displays();
  let idx = list.findIndex(function (d) { return d.id === display.id; });
  if (idx < 0) idx = 0;
  if (winRef && !winRef.win.isDestroyed()) {
    if (winRef.idx === idx) return winRef;
    const old = winRef.win;
    winRef = null;
    try { old.destroy(); } catch (e) { /* 忽略 */ }
  }
  const b = geom.panelBounds(display.bounds, cfg);
  const w = new BrowserWindow({
    x: b.x, y: b.y, width: b.width, height: b.height,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: "#00000000",
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    thickFrame: false,
    roundedCorners: false,
    autoHideMenuBar: true,
    title: "HitdesKardsFlash 收纳模式",
    icon: path.join(HOST.SRC, "icons", "128.png"),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: false,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false,
      spellcheck: false,
      additionalArguments: ["--nt-mode=drawer", "--nt-topbar=0", "--nt-display=" + idx]
    }
  });
  try { w.setAlwaysOnTop(true, "screen-saver"); } catch (e) { /* 忽略 */ }
  try { w.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true }); } catch (e) { /* 忽略 */ }
  w.setMenuBarVisibility(false);
  w.loadFile(path.join(HOST.SRC, "drawer.html"), {
    query: { mode: "drawer", display: String(idx), displays: String(list.length), scale: String(display.scaleFactor || 1) }
  });
  w.webContents.on("console-message", function (_e, level, message, line, sid) {
    if (level >= 2) console.log("[drawer:" + (level === 3 ? "error" : "warn") + "] " + message + "  @" + sid + ":" + line);
  });
  w.webContents.on("render-process-gone", function (_e, d) { console.error("[drawer] 渲染进程没了 " + JSON.stringify(d)); });
  w.webContents.on("did-fail-load", function (_e, code, desc) { console.error("[drawer] 加载失败 " + code + " " + desc); });
  /* 面板里不该发生导航；万一有，拦下并交给系统浏览器 */
  w.webContents.on("will-navigate", function (e, url) {
    e.preventDefault();
    if (/^https?:/i.test(url)) shell.openExternal(url);
    console.log("[drawer] 已拦截页面内跳转 → " + url);
  });
  w.webContents.setWindowOpenHandler(function (p) {
    if (/^https?:/i.test(p.url)) shell.openExternal(p.url);
    return { action: "deny" };
  });
  w.on("blur", function () {
    if (!cfg.hideOnBlur) return;
    /* 设置面板/右键菜单可能是系统对话框抢焦点，那种情况不收回 —— 页面会先发 dw:keep */
    if (keepCount > 0) return;
    setTimeout(function () {
      if (keepCount > 0) return;
      if (!winRef || winRef.win !== w) return;
      if (w.isFocused()) return;
      hide();
    }, 120);
  });
  w.on("closed", function () {
    if (winRef && winRef.win === w) winRef = null;
    shown = false;
    pendingShow = false;
  });
  winRef = { win: w, idx: idx, displayId: display.id, ready: false };
  return winRef;
}

let keepCount = 0;

/* 页面加载好了要的第一批数据。
   注意：**不能**在这里等背景截图（截整屏 + JPEG 在高分屏上要几百毫秒到十几秒），
   否则面板首帧被拖住、按下快捷键像没反应。截图走 pushBackdrop() 异步补。 */
async function bootstrap() {
  const display = (winRef ? displays()[winRef.idx] : null) || displayUnderMouse();
  const b = winRef && !winRef.win.isDestroyed() ? winRef.win.getBounds() : geom.panelBounds(display.bounds, cfg);
  const list = pages();
  return {
    cfg: publicCfg(),
    pages: list,
    active: geom.pageById(list, cfg.activePage) ? cfg.activePage : (list[0] ? list[0].id : ""),
    display: { id: display.id, bounds: display.bounds, scale: display.scaleFactor || 1 },
    panel: { x: b.x - display.bounds.x, y: b.y - display.bounds.y, width: b.width, height: b.height },
    backdrop: "",
    root: rootDir()
  };
}

/* 背景（模糊用的那块屏截图）：拿到就推给页面，拿不到就保持透明玻璃 */
function pushBackdrop(display, panel) {
  const b = panel || (winRef && !winRef.win.isDestroyed() ? winRef.win.getBounds() : null);
  if (!b) return;
  backdropFor(display, b).then(function (url) {
    if (!url) return;
    send("dw:backdrop", {
      backdrop: url,
      display: { id: display.id, bounds: display.bounds, scale: display.scaleFactor || 1 },
      panel: { x: b.x - display.bounds.x, y: b.y - display.bounds.y, width: b.width, height: b.height }
    });
  }, function () { /* 截图失败就当没有背景 */ });
}

async function show(tab) {
  clearTimeout(hideTimer);
  if (!cfg.enabled) { HOST.trace("[drawer] 已禁用，忽略唤出"); return false; }
  const display = displayUnderMouse();
  let r;
  try {
    r = ensureWindow(display);
  } catch (e) {
    lastError = String((e && e.message) || e);
    HOST.trace("[drawer] 开窗失败：" + lastError);
    return false;
  }
  const b = geom.panelBounds(display.bounds, cfg);
  try { r.win.setBounds(b); } catch (e) { /* 忽略 */ }
  shown = true;
  HOST.trace("[drawer] 唤出 屏幕" + (r.idx + 1) + " " + JSON.stringify(b) + (tab ? " tab=" + tab : ""));
  /* 背景截图异步补，别挡住首帧 */
  pushBackdrop(display, b);
  if (!r.ready) { pendingShow = true; return true; }
  try {
    r.win.show();
    r.win.focus();
  } catch (e) { /* 忽略 */ }
  send("dw:show", { tab: tab || "", panel: { x: b.x - display.bounds.x, y: b.y - display.bounds.y, width: b.width, height: b.height } });
  return true;
}

function hide() {
  shown = false;
  pendingShow = false;
  if (!winRef || winRef.win.isDestroyed()) return;
  const w = winRef.win;
  send("dw:hide", {});
  clearTimeout(hideTimer);
  hideTimer = setTimeout(function () {
    if (!w.isDestroyed()) w.hide();
  }, 170);
}

function toggle() {
  if (shown) { hide(); return false; }
  show();
  return true;
}

function isOpen() {
  return shown;
}

/* ---------------- 快捷键 ---------------- */

function registerHotkey() {
  const acc = cfg.hotkey || DEFAULTS.hotkey;
  try {
    if (globalShortcut.isRegistered(acc)) globalShortcut.unregister(acc);
  } catch (e) { /* 忽略 */ }
  let ok = false;
  try {
    ok = globalShortcut.register(acc, function () { toggle(); });
  } catch (e) {
    lastError = "快捷键注册失败：" + String((e && e.message) || e);
    HOST.trace("[drawer] " + lastError);
    return false;
  }
  if (!ok) {
    lastError = "快捷键 " + acc + " 被别的程序占用了";
    HOST.trace("[drawer] " + lastError);
  } else {
    lastError = "";
  }
  return ok;
}

/* ---------------- IPC ---------------- */

function init(host) {
  Object.assign(HOST, host || {});
  load();

  ipcMain.handle("drawer:bootstrap", function () { return bootstrap(); });
  ipcMain.handle("drawer:ready", function () {
    if (winRef) winRef.ready = true;
    if (pendingShow && winRef && !winRef.win.isDestroyed()) {
      pendingShow = false;
      try { winRef.win.show(); winRef.win.focus(); } catch (e) { /* 忽略 */ }
      send("dw:show", { tab: "", panel: null });
    }
    return true;
  });
  ipcMain.handle("drawer:hide", function () { hide(); return true; });
  ipcMain.handle("drawer:toggle", function () { return toggle(); });
  ipcMain.handle("drawer:isOpen", function () { return shown; });
  ipcMain.handle("drawer:keep", function (_e, on) {
    keepCount = Math.max(0, keepCount + (on ? 1 : -1));
    return keepCount;
  });
  ipcMain.handle("drawer:config", function (_e, patch) {
    if (!patch || typeof patch !== "object") return publicCfg();
    const before = cfg.hotkey;
    save(patch);
    if (cfg.hotkey !== before) registerHotkey();
    applyBounds();
    try { HOST.rebuildTrayMenu(); } catch (e) { /* 忽略 */ }
    send("dw:config", publicCfg());
    return publicCfg();
  });
  ipcMain.handle("drawer:pickRoot", async function (_e) {
    const r = await dialog.showOpenDialog({
      title: "选择收纳文件的实际存放目录",
      properties: ["openDirectory", "createDirectory"]
    });
    if (r.canceled || !r.filePaths.length) return publicCfg();
    save({ rootDir: r.filePaths[0] });
    return publicCfg();
  });
  ipcMain.handle("drawer:openRoot", function () { return shell.openPath(rootDir()); });
  ipcMain.handle("drawer:pages", function () { return { pages: pages(), active: cfg.activePage }; });
  ipcMain.handle("drawer:pageAdd", function (_e, name) {
    const list = cfg.pages.slice();
    const id = "v" + Date.now().toString(36) + Math.floor(Math.random() * 900 + 100).toString(36);
    list.push({ id: id, name: geom.safeName(name) || ("收纳页 " + (list.length + 1)) });
    save({ pages: list, activePage: id });
    send("dw:pages", { pages: pages(), active: id });
    return { pages: pages(), active: id, id: id };
  });
  ipcMain.handle("drawer:pageRename", function (_e, payload) {
    const id = payload && payload.id;
    const name = geom.safeName(payload && payload.name);
    if (!id || !name) return { pages: pages(), active: cfg.activePage };
    const list = cfg.pages.map(function (p) { return p.id === id ? Object.assign({}, p, { name: name }) : p; });
    save({ pages: list });
    send("dw:pages", { pages: pages(), active: cfg.activePage });
    return { pages: pages(), active: cfg.activePage };
  });
  ipcMain.handle("drawer:pageRemove", function (_e, id) {
    const list = cfg.pages.filter(function (p) { return p.id !== id; });
    save({ pages: list, activePage: "" });
    send("dw:pages", { pages: pages(), active: cfg.activePage });
    return { pages: pages(), active: cfg.activePage };
  });
  ipcMain.handle("drawer:setActive", function (_e, id) {
    save({ activePage: String(id || "") });
    return true;
  });
  ipcMain.handle("drawer:list", function (_e, pageId) {
    const page = pageOf(pageId);
    if (!page) return { dir: "", items: [] };
    return Object.assign({ page: page }, listItems(page));
  });
  ipcMain.handle("drawer:icon", function (_e, payload) {
    const page = pageOf(payload && payload.page);
    if (!page) return "";
    try { return iconFor(fullPath(page, payload && payload.name)); } catch (e) { return ""; }
  });
  ipcMain.handle("drawer:open", function (_e, payload) {
    const page = pageOf(payload && payload.page);
    if (!page) return "没有这一页";
    try {
      const full = fullPath(page, payload.name);
      return shell.openPath(full);
    } catch (e) { return String((e && e.message) || e); }
  });
  ipcMain.handle("drawer:reveal", function (_e, payload) {
    const page = pageOf(payload && payload.page);
    if (!page) return false;
    try { shell.showItemInFolder(fullPath(page, payload.name)); return true; } catch (e) { return false; }
  });
  ipcMain.handle("drawer:mkdir", function (_e, payload) {
    const page = pageOf(payload && payload.page);
    if (!page) return { ok: false, error: "没有这一页" };
    const dir = pageDir(page);
    const name = geom.uniqueName(dir, geom.safeName(payload.name) || "新建文件夹", true, function (p) { return fs.existsSync(p); });
    try {
      fs.mkdirSync(path.join(dir, name));
      iconCache.clear();
      return { ok: true, name: name };
    } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  });
  ipcMain.handle("drawer:rename", function (_e, payload) {
    const page = pageOf(payload && payload.page);
    if (!page) return { ok: false, error: "没有这一页" };
    try {
      const from = fullPath(page, payload.name);
      const to = path.join(pageDir(page), geom.safeName(payload.next));
      if (!payload.next) return { ok: false, error: "名字不合法" };
      if (fs.existsSync(to) && to !== from) return { ok: false, error: "已经有同名的了" };
      fs.renameSync(from, to);
      iconCache.clear();
      return { ok: true, name: path.basename(to) };
    } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  });
  ipcMain.handle("drawer:trash", async function (_e, payload) {
    const page = pageOf(payload && payload.page);
    if (!page) return { ok: false, error: "没有这一页" };
    try {
      const full = fullPath(page, payload.name);
      await shell.trashItem(full);
      iconCache.clear();
      return { ok: true };
    } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  });
  ipcMain.handle("drawer:addPaths", async function (_e, payload) {
    const page = pageOf(payload && payload.page);
    if (!page) return { dir: "", added: [], failed: ["没有这一页"] };
    const out = await addPaths(page, (payload && payload.paths) || []);
    iconCache.clear();
    return out;
  });
  return cfg;
}

/* 改配置后按新比例把面板挪一下（正开着的话立刻见效） */
function applyBounds() {
  if (!winRef || winRef.win.isDestroyed()) return;
  const display = displays()[winRef.idx];
  if (!display) return;
  try { winRef.win.setBounds(geom.panelBounds(display.bounds, cfg)); } catch (e) { /* 忽略 */ }
}

function state() {
  return { enabled: cfg.enabled, hotkey: cfg.hotkey, open: shown, root: rootDir(), error: lastError, ready: !!(winRef && winRef.ready) };
}

module.exports = {
  init, attach: function (h) { Object.assign(HOST, h || {}); },
  load, save, registerHotkey, show, hide, toggle, isOpen, state,
  publicCfg: function () { return publicCfg(); },
  rootDir: function () { return rootDir(); },
  pages: pages, pageOf: pageOf, cfg: function () { return cfg; },
  window: function () { return winRef && !winRef.win.isDestroyed() ? winRef.win : null; },
  DEFAULTS: DEFAULTS
};
