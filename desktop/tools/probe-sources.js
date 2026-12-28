/* probe-sources.js —— 验证「两个数据源 + 每张卡片各自的刷新节奏」
 * ==================================================================
 * 用户需求：
 *   1) 监控现在只有一个地址，要能配两个（服务器 / 本机 PC），各自可以填一堆备用地址；
 *      每张卡片自己选看哪个源。
 *   2) 卡片刷新方式可调：定时刷（多少 ms 一次）或鼠标移上去才刷。
 *
 * 这个探针自己起两个本地 HTTP 服务冒充两台机器（返回不同的 hostname），
 * 分别当 server 源和 pc 源，然后检查：
 *   ① 两个源各自连上，host 不同
 *   ② 看 server 的卡片拿到 SRV 的数据，看 pc 的卡片拿到 PC 的数据（互不串台）
 *   ③ hover 型卡片平时不发请求：等 2.5s，pc 的请求数不变
 *   ④ 鼠标移上去（onHoverCard）→ pc 立刻多一次请求，卡片内容跟着更新
 *   ⑤ 定时型卡片按自己的间隔刷：等 2.5s，server 的请求数增加
 *   ⑥ 全部改成 hover 之后，server 的定时器被撤掉（interval=0），不再空转请求
 *   ⑦ 老配置迁移：只有一套 baseUrl/urls 的 bridge 会被拆成 server（历史那套）+ pc（本机回环）
 *
 * 用法：electron tools/probe-sources.js --no-sandbox
 */
"use strict";

const { app, BrowserWindow, ipcMain } = require("electron");
const path = require("node:path");
const http = require("node:http");

const ROOT = path.join(__dirname, "..");
const PAGE = path.join(ROOT, "src", "newtab.html");

/* ---------------- 两个假 ProcWatch ---------------- */
const fake = { names: {}, hits: {} };

function startFake(key, name) {
  fake.names[key] = name;
  fake.hits[key] = 0;
  const srv = http.createServer((req, res) => {
    const u = req.url || "";
    if (u.indexOf("/api/ext/overview") === 0) {
      fake.hits[key]++;
      const body = JSON.stringify({
        system: {
          hostname: fake.names[key], os: "ProbeOS", cpu_cores: 8, cpu_cores_physical: 4,
          mem_total_mb: 16384, uptime_s: 12345, boot_time: 1700000000, proc_count: 123,
          sample_interval_s: 2
        },
        endpoints: []
      });
      res.writeHead(200, {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": "no-store"
      });
      res.end(body);
      return;
    }
    if (u.indexOf("/api/ext/endpoints") === 0) {
      res.writeHead(200, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" });
      res.end("[]");
      return;
    }
    res.writeHead(404, { "Access-Control-Allow-Origin": "*" });
    res.end("");
  });
  return new Promise((resolve) => srv.listen(0, "127.0.0.1", () => resolve(srv)));
}

/* ---------------- 独立跑探针时必须自己应答的 IPC ---------------- */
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

let results = [];
function check(name, ok, info) {
  results.push({ name, ok });
  console.log((ok ? "  PASS " : "  FAIL ") + name + (info !== undefined ? "  [" + info + "]" : ""));
}

async function js(win, code) {
  return win.webContents.executeJavaScript(code, true);
}

/* 等到 fn() 为真，或超时 */
async function until(win, expr, ms) {
  const t0 = Date.now();
  while (Date.now() - t0 < (ms || 4000)) {
    try { if (await js(win, expr)) return true; } catch (e) { /* 页面还没好 */ }
    await sleep(120);
  }
  return false;
}

async function run() {
  const srvA = await startFake("server", "SRV");
  const srvB = await startFake("pc", "PC");
  const portA = srvA.address().port;
  const portB = srvB.address().port;
  console.log("[probe] server 源 → 127.0.0.1:" + portA + "，pc 源 → 127.0.0.1:" + portB);

  const win = new BrowserWindow({
    show: true, width: 1280, height: 860, x: 40, y: 40,
    webPreferences: {
      preload: path.join(ROOT, "electron", "preload.js"),
      contextIsolation: false, nodeIntegration: false,
      backgroundThrottling: false
    }
  });
  await win.loadFile(PAGE, { query: { mode: "window", topbar: "1", display: "0", displays: "1" } });
  await until(win, "!!(window.NT && window.BRIDGE && window.CFG && window.CFG.data)", 8000);

  /* ---------- ⑦ 老配置迁移（纯逻辑，先测） ---------- */
  const mig = await js(win, `(function(){
    var up = CFG.upgrade({ bridge: { baseUrl: "http://10.0.0.9:8600", urls: ["http://10.0.0.5:8600","http://[fe80::1]:8600"],
                                   discovered: ["http://10.0.0.7:8600"], resolvedUrl: "http://10.0.0.5:8600" },
                           cards: [{ id: "old", type: "host" }] });
    return { server: up.bridge.sources.server, pc: up.bridge.sources.pc,
             legacyLeft: ["baseUrl","urls","discovered","resolvedUrl"].filter(function(k){ return k in up.bridge; }) };
  })()`);
  check("老配置迁移：那套地址落到 server 源",
    mig.server.baseUrl === "http://10.0.0.9:8600" && mig.server.urls.length === 2 &&
    mig.server.resolvedUrl === "http://10.0.0.5:8600", JSON.stringify(mig.server.urls));
  check("老配置迁移：pc 源拿到本机默认地址",
    mig.pc.urls.length === 1 && /127\.0\.0\.1/.test(mig.pc.urls[0]), mig.pc.urls[0]);
  check("老配置迁移：bridge 顶层旧字段已清掉", mig.legacyLeft.length === 0, mig.legacyLeft.join(","));

  /* ---------- 配好两个源 + 两张卡片 ---------- */
  const setup = await js(win, `(function(){
    CFG.data.bridge.sources.server = { baseUrl: "http://127.0.0.1:${portA}", urls: [], discovered: [], resolvedUrl: "" };
    CFG.data.bridge.sources.pc     = { baseUrl: "http://127.0.0.1:${portB}", urls: [], discovered: [], resolvedUrl: "" };
    CFG.data.cards = [];
    CFG.data.stacks = [];
    var a = CFG.addCard({ type: "host", x: 0, y: 0, w: 10, h: 3, display: 0,
                          source: "server", refresh: { mode: "interval", ms: 1000 },
                          config: { fields: "hostname,os" } });
    var b = CFG.addCard({ type: "host", x: 11, y: 0, w: 10, h: 3, display: 0,
                          source: "pc", refresh: { mode: "hover", ms: 5000 },
                          config: { fields: "hostname,os" } });
    NT.syncCards();
    BRIDGE.restart();
    NT.applyRefreshPlan();
    return { a: a.id, b: b.id, srvInterval: BRIDGE.ch("server").interval, pcInterval: BRIDGE.ch("pc").interval };
  })()`);
  console.log("[probe] 卡片 " + setup.a + "（server/1s）、" + setup.b + "（pc/hover）");
  await sleep(1500);
  check("刷新计划：server 源按 1s 定时刷", setup.srvInterval === 1000, "interval=" + setup.srvInterval);
  check("刷新计划：pc 源没有定时器（只有 hover 卡片）", setup.pcInterval === 0, "interval=" + setup.pcInterval);

  const bothOk = await until(win,
    `BRIDGE.statusOf("server").ok && BRIDGE.statusOf("pc").ok`, 8000);
  check("两个源都连上了", bothOk,
    await js(win, `JSON.stringify([BRIDGE.statusOf("server").host, BRIDGE.statusOf("pc").host])`));

  /* ---------- ② 各看各的源，不串台 ---------- */
  const routed = await js(win, `(function(){
    function hostOf(id){
      var el = document.querySelector('[data-card-id="' + id + '"]');
      return el ? el.textContent : "";
    }
    return { a: hostOf(${JSON.stringify(setup.a)}), b: hostOf(${JSON.stringify(setup.b)}),
             sa: NT.sourceOf(CFG.card(${JSON.stringify(setup.a)})),
             sb: NT.sourceOf(CFG.card(${JSON.stringify(setup.b)})) };
  })()`);
  check("A 卡看 server 源、显示 SRV", routed.sa === "server" && routed.a.indexOf("SRV") >= 0);
  check("B 卡看 pc 源、显示 PC", routed.sb === "pc" && routed.b.indexOf("PC") >= 0);

  /* ---------- ③ 定时 vs 悬停 ---------- */
  const before = { server: fake.hits.server, pc: fake.hits.pc };
  await sleep(2600);
  const after = { server: fake.hits.server, pc: fake.hits.pc };
  check("定时型卡片在刷：server 请求数增长",
    after.server - before.server >= 2, before.server + " → " + after.server);
  check("悬停型卡片不刷：pc 请求数不动",
    after.pc === before.pc, before.pc + " → " + after.pc);

  /* ---------- ④ 悬停立刻拉一次，内容跟着变 ---------- */
  fake.names.pc = "PC-2";
  const pcBefore = fake.hits.pc;
  await js(win, `NT.hoverCardById(${JSON.stringify(setup.b)})`);
  const changed = await until(win,
    `(function(){ var el = document.querySelector('[data-card-id="${setup.b}"]'); return !!el && el.textContent.indexOf("PC-2") >= 0; })()`, 5000);
  check("鼠标移上去 → pc 真的发了一次请求", fake.hits.pc > pcBefore, pcBefore + " → " + fake.hits.pc);
  check("移上去之后卡片内容更新为 PC-2", changed);

  /* ---------- ⑥ 全部 hover → 定时器撤掉 ---------- */
  const idle = await js(win, `(function(){
    CFG.data.cards.forEach(function(c){ c.refresh = { mode: "hover", ms: 5000 }; });
    NT.applyRefreshPlan();
    return { srv: BRIDGE.ch("server").interval, pc: BRIDGE.ch("pc").interval };
  })()`);
  check("全部改成 hover 后没有定时器", idle.srv === 0 && idle.pc === 0, JSON.stringify(idle));
  const q0 = fake.hits.server;
  await sleep(1500);
  check("没有定时器时 server 不再被轮询", fake.hits.server === q0, q0 + " → " + fake.hits.server);

  /* ---------- 未配置的源要给人话 ---------- */
  const errText = await js(win, `(function(){
    CFG.data.bridge.sources.pc = { baseUrl: "", urls: [], discovered: [], resolvedUrl: "" };
    BRIDGE.restart();
    var c = CFG.card(${JSON.stringify(setup.b)});
    return NT.errorTextOf(c);
  })()`);
  check("源没配地址时卡片给出明确提示", /没配地址|还没配/.test(errText || ""), errText);

  /* ---------- 界面上真有这两项 ---------- */
  await js(win, `(function(){
    var el = document.querySelector('[data-card-id="${setup.b}"] .card-tools button');
    if (el) el.click();
    return true;
  })()`);
  await sleep(500);
  const cardDlg = await js(win, `(function(){
    var body = document.getElementById("modalBody");
    var txt = body ? body.textContent : "";
    var sels = Array.prototype.map.call(body ? body.querySelectorAll("select") : [], function(s){
      return Array.prototype.map.call(s.options, function(o){ return o.textContent; }).join(" / ");
    });
    return { txt: txt, sels: sels };
  })()`);
  check("卡片设置里有「数据来源」且能选服务器 / PC",
    cardDlg.txt.indexOf("数据来源") >= 0 &&
    cardDlg.sels.some(function (s) { return s.indexOf("服务器") >= 0 && s.indexOf("本机 PC") >= 0; }),
    cardDlg.sels.join(" | ").slice(0, 120));
  check("卡片设置里有「刷新方式」（跟随全局 / 固定间隔 / 移上去才刷）",
    cardDlg.txt.indexOf("刷新方式") >= 0 &&
    cardDlg.sels.some(function (s) { return s.indexOf("鼠标移上去才刷新") >= 0 && s.indexOf("跟随全局") >= 0; }));

  /* ---------- 截图（给人看的两张） ---------- */
  try {
    const fs = require("node:fs");
    /* ① 卡片设置里的「数据来源 / 刷新方式」 */
    await js(win, `(function(){
      var el = document.querySelector('[data-card-id="${setup.b}"] .card-tools button');
      if (el) el.click();
      return true;
    })()`);
    await sleep(700);
    const buf1 = await win.capturePage();
    fs.writeFileSync(path.join(ROOT, "shot-sources-card.png"), buf1.toPNG());
    console.log("shot=" + path.join(ROOT, "shot-sources-card.png"));

    /* ② 设置里的两个数据源区块 */
    await js(win, `(function(){ document.getElementById("modalClose").click(); return true; })()`);
    await sleep(300);
    await js(win, `(function(){ NT.openSettings(); return true; })()`);
    await sleep(900);
    const setDlg = await js(win, `(function(){
      var body = document.getElementById("modalBody");
      return { txt: body ? body.textContent : "",
               areas: body ? body.querySelectorAll("textarea").length : 0 };
    })()`);
    check("设置里有服务器 / 本机 PC 两块地址（各带候选列表）",
      setDlg.txt.indexOf("服务器地址") >= 0 && setDlg.txt.indexOf("本机 PC地址") >= 0 && setDlg.areas >= 2,
      "textarea=" + setDlg.areas);
    const buf2 = await win.capturePage();
    fs.writeFileSync(path.join(ROOT, "shot-sources-settings.png"), buf2.toPNG());
    console.log("shot=" + path.join(ROOT, "shot-sources-settings.png"));
  } catch (e) {
    console.log("[shot] 截图失败：" + (e && e.message || e));
  }

  /* 收尾 */
  const pass = results.filter((r) => r.ok).length;
  const fail = results.length - pass;
  console.log("\nSOURCES: " + (fail ? "FAIL" : "PASS") + " (" + pass + " 项，失败 " + fail + ")");
  try { win.destroy(); } catch (e) {}
  srvA.close(); srvB.close();
  app.exit(fail ? 1 : 0);
}

app.whenReady().then(() => {
  run().catch((e) => {
    console.log("PROBE ERROR: " + (e && e.stack || e));
    app.exit(2);
  });
});
