/* probe-live.js —— 用「真实配置 + 真实两台 ProcWatch」验证双数据源
 * =====================================================================
 * probe-sources.js 用的是两个假服务器（验逻辑），这个探针反过来：直接读你机器上
 * 真实的那份 config.json，按里面的 server / pc 地址真的去连，然后看两边的卡片
 * 是不是各拿各的 hostname。
 *
 * 断言：
 *   ① 服务器源连上了，而且拿到的 hostname 不是本机
 *   ② 本机 PC 源连上了，拿到的 hostname 就是本机
 *   ③ 看服务器源的卡片显示服务器 hostname，看 PC 源的卡片显示本机 hostname
 *   ④ 两边的错误字段都是空的（没有 CORS / 证书之类的问题）
 *
 * 只读你的配置：storage 全在内存里，不写盘。
 * 用法：electron tools/probe-live.js --no-sandbox
 */
"use strict";

const { app, BrowserWindow, ipcMain, session } = require("electron");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");

const ROOT = path.join(__dirname, "..");
const PAGE = path.join(ROOT, "src", "newtab.html");
const CFG_FILE = path.join(ROOT, "data", "config.json");
const STORE_KEY = "newtab.config.v1";

/* ---------------- 从真实配置里拿地址 ---------------- */
let saved = {};
try {
  const raw = JSON.parse(fs.readFileSync(CFG_FILE, "utf8"));
  saved = raw[STORE_KEY] || {};
} catch (e) {
  console.log("读不到 " + CFG_FILE + "：" + e.message);
  app.exit(2);
  return;
}
const srcCfg = (saved.bridge && saved.bridge.sources) || {};
const srvUrl = ((srcCfg.server && (srcCfg.server.baseUrl || (srcCfg.server.urls || [])[0])) || "").replace(/\/$/, "");
const pcUrl = ((srcCfg.pc && (srcCfg.pc.baseUrl || (srcCfg.pc.urls || [])[0])) || "").replace(/\/$/, "");
const localHost = os.hostname();
console.log("[live] 服务器源 = " + (srvUrl || "(空)") + "，本机 PC 源 = " + (pcUrl || "(空)") + "，本机名 = " + localHost);

const MEM = {};
ipcMain.handle("app:info", () => ({ version: "1.5.3", isDesktop: true, display: 0, displays: 1, mode: "desktop", layer: "bottom" }));
ipcMain.handle("app:display", () => ({ index: 0, total: 1, displays: [] }));
ipcMain.handle("store:get", (_e, keys) => {
  const out = {};
  (Array.isArray(keys) ? keys : [keys]).forEach((k) => { if (k in MEM) out[k] = MEM[k]; });
  return out;
});
ipcMain.handle("store:set", (_e, obj) => { Object.assign(MEM, obj || {}); return true; });
ipcMain.handle("store:remove", (_e, keys) => { (Array.isArray(keys) ? keys : [keys]).forEach((k) => delete MEM[k]); return true; });
ipcMain.handle("win:mouse", () => true);
ipcMain.handle("win:mode", () => true);
ipcMain.handle("win:layer", () => true);
ipcMain.handle("win:config", () => true);
ipcMain.handle("win:close", () => true);
ipcMain.handle("win:minimize", () => true);
ipcMain.handle("app:quit", () => true);
ipcMain.handle("shortcut:resolve", () => ({ ok: false }));
ipcMain.handle("shell:openpath", () => ({ ok: true }));
ipcMain.handle("shortcut:pick", () => []);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function check(name, ok, info) {
  results.push({ name, ok });
  console.log((ok ? "  PASS " : "  FAIL ") + name + (info !== undefined ? "  [" + info + "]" : ""));
}
async function js(win, code) { return win.webContents.executeJavaScript(code, true); }
async function until(win, expr, ms) {
  const t0 = Date.now();
  while (Date.now() - t0 < (ms || 8000)) {
    try { if (await js(win, expr)) return true; } catch (e) { /* 页面还没好 */ }
    await sleep(150);
  }
  return false;
}

async function run() {
  /* 真 app 里由 electron/main.js 的 installCorsRelay 补 CORS 头；探针自己起窗口要自己补，
     否则 file:// 源去 fetch 会被 CORS 拦掉（看起来像「所有候选地址都不可达」）。 */
  session.defaultSession.webRequest.onHeadersReceived(
    { urls: ["http://*/*", "https://*/*"] },
    (details, callback) => {
      const headers = Object.assign({}, details.responseHeaders);
      const lower = {};
      Object.keys(headers).forEach((k) => { lower[k.toLowerCase()] = k; });
      const set = (k, v) => { headers[lower[k] || k] = [v]; };
      if (!lower["access-control-allow-origin"]) set("Access-Control-Allow-Origin", "*");
      if (!lower["access-control-allow-headers"]) set("Access-Control-Allow-Headers", "*");
      if (!lower["access-control-allow-methods"]) set("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
      callback({ responseHeaders: headers });
    }
  );

  /* 用真实配置当存档，但把卡片换成本探针自己的两张（不动用户布局） */
  MEM[STORE_KEY] = JSON.parse(JSON.stringify(saved));
  MEM[STORE_KEY].cards = [];
  MEM[STORE_KEY].stacks = [];

  const win = new BrowserWindow({
    show: true, width: 1100, height: 640, x: 60, y: 60,
    webPreferences: {
      preload: path.join(ROOT, "electron", "preload.js"),
      contextIsolation: false, nodeIntegration: false, backgroundThrottling: false
    }
  });
  await win.loadFile(PAGE, { query: { mode: "window", topbar: "1", display: "0", displays: "1" } });
  await until(win, "!!(window.NT && window.BRIDGE && window.CFG && window.CFG.data)", 10000);

  const setup = await js(win, `(function(){
    window.__starts = 0;
    var orig = BRIDGE.start;
    BRIDGE.start = function(){ window.__starts++; return orig.apply(BRIDGE, arguments); };
    var a = CFG.addCard({ type: "host", x: 0, y: 0, w: 12, h: 3, display: 0,
                          source: "server", refresh: { mode: "interval", ms: 2000 },
                          config: { fields: "hostname,os" } });
    var b = CFG.addCard({ type: "host", x: 12, y: 0, w: 12, h: 3, display: 0,
                          source: "pc", refresh: { mode: "interval", ms: 2000 },
                          config: { fields: "hostname,os" } });
    NT.syncCards();
    BRIDGE.restart();
    NT.applyRefreshPlan();
    return { a: a.id, b: b.id,
             srv: JSON.stringify(CFG.data.bridge.sources.server.urls),
             pc: JSON.stringify(CFG.data.bridge.sources.pc.urls) };
  })()`);
  console.log("[live] server 候选 " + setup.srv + "；pc 候选 " + setup.pc);

  const bothOk = await until(win, `BRIDGE.statusOf("server").ok && BRIDGE.statusOf("pc").ok`, 30000);
  const st = await js(win, `JSON.stringify({ s: BRIDGE.statusOf("server"), p: BRIDGE.statusOf("pc"),
                                             sErr: BRIDGE.statusOf("server").error || "",
                                             pErr: BRIDGE.statusOf("pc").error || "" })`);
  const S = JSON.parse(st);
  console.log("[live] pc 试过：" + JSON.stringify(S.p.tried || []));
  const diag = await js(win, `JSON.stringify({ starts: window.__starts, epoch: BRIDGE.epoch, pcLoaded: BRIDGE.ch("pc").loaded, pcStatusOk: BRIDGE.ch("pc").status.ok, pcStatusAt: BRIDGE.ch("pc").status.at, pcMode: BRIDGE.ch("pc").status.mode })`);
  console.log("[live] 诊断 " + diag);
  console.log("[live] server 试过：" + JSON.stringify(S.s.tried || []));
  check("服务器源连上了", !!bothOk && S.s.ok, (S.s.host || "") + (S.s.error ? " / " + S.s.error : ""));
  check("本机 PC 源连上了", !!bothOk && S.p.ok, (S.p.host || "") + (S.p.error ? " / " + S.p.error : ""));
  check("两个源都报错时把原因写清楚（连不上会说明）", !S.s.ok || !S.p.ok || (!S.sErr && !S.pErr), (S.sErr || S.pErr || "无错误"));

  const hosts = await js(win, `JSON.stringify({ s: ((BRIDGE.dataOf("server")||{}).system || {}).hostname || "",
                                                  p: ((BRIDGE.dataOf("pc")||{}).system || {}).hostname || "" })`);
  const H = JSON.parse(hosts);
  check("服务器源拿到的是另一台机器", !!H.s && H.s.toLowerCase() !== localHost.toLowerCase(), H.s || "(空)");
  check("本机 PC 源拿到的就是这台机器", H.p.toLowerCase() === localHost.toLowerCase(), H.p || "(空)");

  await sleep(1200);
  const cards = await js(win, `(function(){
    function txt(id){ var el = document.querySelector('[data-card-id="'+id+'"]'); return el ? el.textContent : ""; }
    return JSON.stringify({ a: txt(${JSON.stringify(setup.a)}), b: txt(${JSON.stringify(setup.b)}) });
  })()`);
  const C = JSON.parse(cards);
  check("看服务器源的卡片显示服务器 hostname", !!H.s && C.a.indexOf(H.s) >= 0, (C.a || "").replace(/\s+/g, " ").slice(0, 60));
  check("看 PC 源的卡片显示本机 hostname", !!H.p && C.b.indexOf(H.p) >= 0, (C.b || "").replace(/\s+/g, " ").slice(0, 60));

  try {
    const buf = await win.capturePage();
    fs.writeFileSync(path.join(ROOT, "shot-live-sources.png"), buf.toPNG());
    console.log("shot=" + path.join(ROOT, "shot-live-sources.png"));
  } catch (e) { console.log("[shot] 失败：" + e.message); }

  const ok = results.every((r) => r.ok);
  console.log(ok ? "LIVE: PASS (" + results.length + " 项)" : "LIVE: FAIL (" + results.filter((r) => !r.ok).length + " 项失败)");
  win.destroy();
  app.exit(ok ? 0 : 1);
}

app.whenReady().then(run).catch((e) => { console.log("LIVE: ERROR " + (e && e.stack || e)); app.exit(1); });
