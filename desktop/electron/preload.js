/* preload.js —— 在原扩展源码之前注入 chrome.* 兼容层
 *
 * 原工程只用到 5 个浏览器 API（实测统计）：
 *   chrome.storage.local.get / set、chrome.runtime.lastError / getManifest / getURL、chrome.favicon
 * 前四个在这里用 IPC 到位；chrome.favicon 故意不提供，让 favicon.js 自然降级到
 * 站点 /favicon.ico → 在线模板 → 首字母色块。
 *
 * contextIsolation 关闭，所以这里定义的 window.chrome 就是页面世界里的对象，
 * 13 个 IIFE 一个字都不用改。
 */
"use strict";

const { ipcRenderer } = require("electron");

/* 先把「我在哪种壳里」告诉页面：CSS 靠 html[data-nt-mode] 决定
   是画整页渐变（窗口模式）还是不画底色、只留卡片（桌面壁纸层模式）。
   preload 跑在首次绘制之前，所以不会闪一下背景。 */
(function markShell() {
  try {
    const argv = (process.argv || []).join(" ");
    const m = /--nt-mode=([a-z]+)/.exec(argv);
    const tb = /--nt-topbar=([01])/.exec(argv);
    const root = document.documentElement;
    root.setAttribute("data-nt-mode", m ? m[1] : "window");
    if (tb) root.setAttribute("data-nt-topbar", tb[1]);
  } catch (e) { /* 拿不到 argv 就按窗口模式兜底 */ }
})();

const MANIFEST = (() => {
  try {
    return require("node:path").join(__dirname, "..", "src", "manifest.json");
  } catch (e) { return null; }
})();

let lastError = undefined;

function manifestVersion() {
  try {
    return JSON.parse(require("node:fs").readFileSync(MANIFEST, "utf8")).version || "0.0.0";
  } catch (e) { return "0.0.0"; }
}

const storageArea = {
  get(keys, cb) {
    Promise.resolve(ipcRenderer.invoke("store:get", keys)).then(
      (res) => { lastError = undefined; if (cb) cb(res || {}); },
      (err) => { lastError = { message: String(err && err.message || err) }; if (cb) cb({}); }
    );
  },
  set(obj, cb) {
    Promise.resolve(ipcRenderer.invoke("store:set", obj)).then(
      () => { lastError = undefined; if (cb) cb(); },
      (err) => { lastError = { message: String(err && err.message || err) }; if (cb) cb(); }
    );
  },
  remove(keys, cb) {
    Promise.resolve(ipcRenderer.invoke("store:remove", keys)).then(
      () => { if (cb) cb(); }, () => { if (cb) cb(); }
    );
  },
  clear(cb) { if (cb) cb(); }
};

const chromeShim = window.chrome || {};
chromeShim.storage = { local: storageArea, sync: storageArea, onChanged: { addListener() {} } };
chromeShim.runtime = {
  id: "newtab-desktop",
  getManifest() { return { manifest_version: 3, version: manifestVersion(), name: "HitdesKardsFlash" }; },
  getURL(p) {
    const rel = String(p || "").replace(/^\/+/, "");
    return "file:///" + require("node:path").join(__dirname, "..", "src", rel).replace(/\\/g, "/");
  },
  sendMessage() { /* 扩展里没有用到，留个空实现防崩 */ },
  onMessage: { addListener() {} }
};
// chrome.runtime.lastError 在真实扩展里是「本次回调有没有错」的瞬时值，
// 这里用 getter 还原同样的语义：读一次就清空。
Object.defineProperty(chromeShim.runtime, "lastError", {
  get() { const v = lastError; lastError = undefined; return v; },
  configurable: true
});
window.chrome = chromeShim;

/* 桌面外壳自己的 API，业务代码不依赖它，只在检测到时启用桌面特性。
   contextIsolation 是关的（必须关，否则改不动页面世界里的 chrome），
   所以这里直接挂 window，不能用 contextBridge。 */
window.DESK = {
  isDesktop: true,
  info: () => ipcRenderer.invoke("app:info"),
  setMode: (m) => ipcRenderer.invoke("win:mode", m),
  setLayer: (l) => ipcRenderer.invoke("win:layer", l),
  config: (patch) => ipcRenderer.invoke("win:config", patch),
  /* true = 鼠标穿透（点到桌面图标），false = 窗口自己吃鼠标事件 */
  mouse: (ignore) => ipcRenderer.invoke("win:mouse", ignore),
  /* 主进程按 50ms 轮询光标位置推过来（窗口穿透时页面收不到 mousemove，
     只能靠这条通道判断指针有没有挪到卡片上） */
  onCursor: (cb) => ipcRenderer.on("nt:cursor", (_e, p) => { try { cb(p); } catch (err) { /* 业务异常不影响通道 */ } }),
  /* 别的屏上的窗口改了配置（加卡片 / 拖动 / 删卡片），主进程通知我们重新载入 */
  onStoreChanged: (cb) => ipcRenderer.on("store:changed", () => { try { cb(); } catch (err) { /* 忽略 */ } }),
  display: () => ipcRenderer.invoke("app:display"),
  /* 打开外部程序 / 文档 / 网址（磁贴功能已移除，页面暂时没有调用者，
     但主进程那条「怎么把浏览器拉起来」的经验留着，见 交接.md） */
  launch: (target) => ipcRenderer.invoke("shell:openpath", target),
  /* 又双击了一次启动器（单实例把新进程挡掉了），页面负责浮个提示 */
  onDupLaunch: (cb) => ipcRenderer.on("nt:dup-launch", () => { try { cb(); } catch (err) { /* 忽略 */ } }),
  /* 主进程发来的气泡（托盘里的诊断项、启动失败等） */
  onToast: (cb) => ipcRenderer.on("nt:toast", (_e, m) => { try { cb(m || {}); } catch (err) { /* 忽略 */ } }),
  close: () => ipcRenderer.invoke("win:close"),
  minimize: () => ipcRenderer.invoke("win:minimize"),
  quit: () => ipcRenderer.invoke("app:quit")
};

/* 收纳模式（Alt+X 滑出的面板）自己的 API。窗口里只有 src/drawer.html 用它。 */
window.DRAWER = {
  bootstrap: () => ipcRenderer.invoke("drawer:bootstrap"),
  ready: () => ipcRenderer.invoke("drawer:ready"),
  hide: () => ipcRenderer.invoke("drawer:hide"),
  toggle: () => ipcRenderer.invoke("drawer:toggle"),
  isOpen: () => ipcRenderer.invoke("drawer:isOpen"),
  /* 暂时别因为失焦收回（开着系统对话框 / 文件选择器时用） */
  keep: (on) => ipcRenderer.invoke("drawer:keep", !!on),
  config: (patch) => ipcRenderer.invoke("drawer:config", patch || null),
  pickRoot: () => ipcRenderer.invoke("drawer:pickRoot"),
  openRoot: () => ipcRenderer.invoke("drawer:openRoot"),
  pages: () => ipcRenderer.invoke("drawer:pages"),
  pageAdd: (name) => ipcRenderer.invoke("drawer:pageAdd", name),
  pageRename: (id, name) => ipcRenderer.invoke("drawer:pageRename", { id: id, name: name }),
  pageRemove: (id) => ipcRenderer.invoke("drawer:pageRemove", id),
  setActive: (id) => ipcRenderer.invoke("drawer:setActive", id),
  list: (page) => ipcRenderer.invoke("drawer:list", page),
  icon: (page, name) => ipcRenderer.invoke("drawer:icon", { page: page, name: name }),
  open: (page, name) => ipcRenderer.invoke("drawer:open", { page: page, name: name }),
  reveal: (page, name) => ipcRenderer.invoke("drawer:reveal", { page: page, name: name }),
  mkdir: (page, name) => ipcRenderer.invoke("drawer:mkdir", { page: page, name: name }),
  rename: (page, name, next) => ipcRenderer.invoke("drawer:rename", { page: page, name: name, next: next }),
  trash: (page, name) => ipcRenderer.invoke("drawer:trash", { page: page, name: name }),
  addPaths: (page, paths) => ipcRenderer.invoke("drawer:addPaths", { page: page, paths: paths }),
  /* 拖进来的文件在磁盘上的真实路径。Electron 32 之后 File.path 被移除了，只能用 webUtils。 */
  pathOf: (file) => {
    try { return require("electron").webUtils.getPathForFile(file) || ""; }
    catch (e) { return (file && file.path) || ""; }
  },
  onShow: (cb) => ipcRenderer.on("dw:show", (_e, m) => { try { cb(m || {}); } catch (e) { /* 忽略 */ } }),
  onHide: (cb) => ipcRenderer.on("dw:hide", () => { try { cb(); } catch (e) { /* 忽略 */ } }),
  onConfig: (cb) => ipcRenderer.on("dw:config", (_e, m) => { try { cb(m || {}); } catch (e) { /* 忽略 */ } }),
  onPages: (cb) => ipcRenderer.on("dw:pages", (_e, m) => { try { cb(m || {}); } catch (e) { /* 忽略 */ } }),
  /* 背景截图是慢活（截整屏 + JPEG），走单独的推送，别卡住面板首帧 */
  onBackdrop: (cb) => ipcRenderer.on("dw:backdrop", (_e, m) => { try { cb(m || {}); } catch (e) { /* 忽略 */ } })
};

/* 桌面模式没顶栏，编辑 / 刷新靠 main 里的全局热键转发过来。
   等 NT 起来再调，所以用 window.NT 的惰性判断。 */
ipcRenderer.on("nt:toggle-edit", () => {
  if (!window.NT || !NT.setEditing) return;
  NT.setEditing(!document.body.classList.contains("editing"));
});
ipcRenderer.on("nt:set-edit", (_e, on) => {
  if (window.NT && NT.setEditing) NT.setEditing(!!on);
});
ipcRenderer.on("nt:refresh", () => {
  const btn = document.getElementById("btnRefresh");
  if (btn) btn.click();
});
