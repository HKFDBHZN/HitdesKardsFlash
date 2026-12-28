/* probe-launch.js —— 真调一次 DESK.launch，看主进程到底返啥（不 stub）
 *
 * 用法：electron tools/probe-launch.js --no-sandbox
 * 会真的打开一次默认浏览器（example.com）和配置里的第一个程序磁贴，
 * 用来区分「点击没接上」和「接上了但 openExternal/openPath 失败」。
 */
"use strict";

const { app, BrowserWindow, ipcMain, shell } = require("electron");
const path = require("node:path");
const fs = require("node:fs");

const ROOT = path.join(__dirname, "..");
const PAGE = path.join(ROOT, "src", "newtab.html");
const MEM = {};

ipcMain.handle("app:info", () => ({ isDesktop: true, display: 0, displays: 1, mode: "window", layer: "bottom" }));
ipcMain.handle("app:display", () => ({ index: 0, total: 1, displays: [] }));
ipcMain.handle("store:get", (_e, keys) => {
  const out = {};
  (Array.isArray(keys) ? keys : [keys]).forEach((k) => { if (k in MEM) out[k] = MEM[k]; });
  return out;
});
ipcMain.handle("store:set", (_e, o) => { Object.assign(MEM, o || {}); return true; });
ipcMain.handle("win:mouse", () => true);
ipcMain.handle("win:config", () => true);
ipcMain.handle("shell:openpath", async (_e, target) => {
  const t = String(target || "");
  if (!t) return { ok: false, error: "empty target" };
  try {
    if (/^https?:/i.test(t)) { await shell.openExternal(t); return { ok: true }; }
    const err = await shell.openPath(t);
    return { ok: !err, error: err || "" };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
});

app.setPath("userData", path.join(ROOT, "data", "userdata-launch"));

app.whenReady().then(async () => {
  const cfgPath = path.join(ROOT, "data", "config.json");
  if (fs.existsSync(cfgPath)) Object.assign(MEM, JSON.parse(fs.readFileSync(cfgPath, "utf8")));

  const win = new BrowserWindow({
    show: true, x: -4000, y: 0, width: 1200, height: 800,
    webPreferences: { preload: path.join(ROOT, "electron", "preload.js"), contextIsolation: false, sandbox: false, backgroundThrottling: false }
  });
  await new Promise((r) => { win.webContents.once("did-finish-load", () => r()); win.loadFile(PAGE, { query: { mode: "window", topbar: "1", display: "0" } }); });
  await new Promise((r) => setTimeout(r, 2000));

  const out = await win.webContents.executeJavaScript(`(async function () {
    const res = { hasDesk: !!(window.DESK && window.DESK.launch) };
    res.url = await window.DESK.launch("https://example.com/");
    // 配置里第一条 kind=app 的磁贴，真启动它（跟用户点磁贴走的是同一条 IPC）
    const cards = (CFG.data.cards || []).filter(function (c) { return c.type === "links"; });
    let app4 = null;
    cards.forEach(function (c) {
      ((c.config && c.config.links) || []).forEach(function (l) {
        if (!app4 && l.kind && l.kind !== "url") app4 = l;
      });
    });
    res.appTile = app4 ? { title: app4.title, target: app4.target || app4.url } : null;
    res.app = app4 ? await window.DESK.launch(app4.target || app4.url) : null;
    return res;
  })()`, true);

  console.log("LAUNCH-RESULT " + JSON.stringify(out));
  app.exit(0);
});
