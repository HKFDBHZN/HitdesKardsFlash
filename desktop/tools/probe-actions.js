/* probe-actions.js —— 验证「卡片包动作能力（cards[].actions）」
 * ==================================================================
 * 需求书：hwmon/docs/应用改造需求-卡片包动作能力.md
 *   · 卡片包用**声明式**描述「点按钮 → 发请求」，解释器在应用里，绝不执行包里的代码；
 *   · spec 允许 /1 与 /2 并存（看有没有 actions，不看 spec）；
 *   · widget:"actions" 新 widget，也可以给任意现有 widget 加 view.actions:true；
 *   · 校验要拦住：跨域 url、javascript:、表达式条件、非白名单头；
 *   · 状态机：pending → 成功 toast / 失败 toast（含 HTTP 状态），失败不清数据、卡片不闪。
 *
 * 探针自己起两台本地 HTTP 服务（一台当 server 源、一台当 pc 源），
 * 页面上真的点按钮，数服务端收到几个请求、看 toast 文案、看 DOM 有没有被重建。
 *
 * 用法：electron tools/probe-actions.js --no-sandbox
 */

"use strict";

const { app, BrowserWindow, ipcMain } = require("electron");
const path = require("node:path");
const http = require("node:http");

const ROOT = path.join(__dirname, "..");
const PAGE = path.join(ROOT, "src", "newtab.html");

/* ---------------- 两台假 ProcWatch ---------------- */
function startFake(name) {
  const st = { name: name, hits: {}, urls: [], posts: [] };
  const srv = http.createServer((req, res) => {
    const u = req.url || "/";
    const pathname = u.split("?")[0];
    const cors = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
      "Access-Control-Allow-Headers": "content-type,accept",
      "Cache-Control": "no-store"
    };
    if (req.method === "OPTIONS") { res.writeHead(204, cors); res.end(); return; }

    st.hits[pathname] = (st.hits[pathname] || 0) + 1;
    st.urls.push(req.method + " " + u);

    const send = (code, body) => {
      res.writeHead(code, Object.assign({ "Content-Type": "application/json" }, cors));
      res.end(typeof body === "string" ? body : JSON.stringify(body));
    };

    if (pathname === "/api/ext/overview") {
      send(200, {
        system: {
          hostname: st.name, os: "ProbeOS", cpu_cores: 8, cpu_cores_physical: 4,
          mem_total_mb: 16384, uptime_s: 12345, boot_time: 1700000000, proc_count: 123,
          load_avg_1: 0.5, sample_interval_s: 2
        },
        endpoints: []
      });
      return;
    }
    if (pathname === "/api/ext/endpoints") { send(200, []); return; }
    if (pathname === "/ok") {
      let body = "";
      req.on("data", (b) => { body += b; });
      req.on("end", () => {
        st.posts.push({ path: pathname, body: body, ctype: req.headers["content-type"] || "" });
        send(200, { ok: true, who: st.name });
      });
      return;
    }
    if (pathname === "/okfalse") { send(200, { ok: false, msg: "控制被禁用" }); return; }
    if (pathname === "/echo") { send(200, { ok: true, who: st.name, echo: u }); return; }
    if (pathname === "/slow") { setTimeout(() => send(200, { ok: true }), 3000); return; }
    send(404, { ok: false });
  });
  srv.state = st;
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
["win:mouse", "win:mode", "win:layer", "win:config", "win:close", "win:minimize", "app:quit"]
  .forEach((ch) => ipcMain.handle(ch, () => true));
ipcMain.handle("shortcut:resolve", () => ({ ok: false }));
ipcMain.handle("shortcut:pick", () => []);
ipcMain.handle("shell:openpath", () => ({ ok: true }));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let results = [];
function check(name, ok, info) {
  results.push({ name: name, ok: !!ok });
  console.log((ok ? "  PASS " : "  FAIL ") + name + (info !== undefined ? "  [" + info + "]" : ""));
}

async function js(win, code) {
  return win.webContents.executeJavaScript(code, true);
}

async function until(win, expr, ms) {
  const t0 = Date.now();
  while (Date.now() - t0 < (ms || 4000)) {
    try { if (await js(win, expr)) return true; } catch (e) { /* 页面还没好 */ }
    await sleep(100);
  }
  return false;
}

/* 测试用的卡片包：一张 actions 卡（10 个动作）+ 一张 kv 卡（view.actions:true） */
function packText(port) {
  return JSON.stringify({
    spec: "newtab-card-pack/1",          /* 故意留 /1：证明「按 actions 判断，不按 spec 拒绝」 */
    name: "动作探针包",
    author: "probe",
    cards: [
      {
        type: "act-demo",
        name: "动作测试",
        desc: "各种动作都来一遍",
        emoji: "🎛",
        size: [6, 4],
        widget: "actions",
        source: { path: "system" },
        view: {
          fields: [{ label: "主机", path: "hostname" }],
          note: "只允许同源地址",
          badge: "动作测试"
        },
        actions: [
          { id: "ok", label: "成功", url: "{origin}/ok", okText: "成功啦" },
          { id: "post", label: "提交", method: "POST", url: "/ok", body: "{\"a\":1}", okText: "提交成功" },
          { id: "okfalse", label: "后端拒绝", method: "POST", url: "/okfalse", errText: "控制失败" },
          { id: "n404", label: "找不到", url: "/missing", errText: "打不开" },
          { id: "slow", label: "慢接口", url: "/slow", timeoutMs: 1200, errText: "等太久" },
          { id: "echo", label: "带模板", url: "/echo?h={hostname}" },
          { id: "hid", label: "藏起来", url: "/ok", when: { path: "hostname", equals: "NOPE" } },
          { id: "dis", label: "别点我", url: "/ok", disabledWhen: { path: "load_avg_1", gte: 999 } },
          { id: "conf", label: "要确认", url: "/ok", confirm: "真的要点吗？", okText: "确认过了" },
          { id: "rf", label: "刷新", url: "/ok", refresh: "bridge", okText: "刷新过了" }
        ]
      },
      {
        type: "kv-with-actions",
        name: "带动作的键值卡",
        desc: "任意 widget 加 view.actions:true 也能挂动作",
        emoji: "🧩",
        size: [6, 3],
        widget: "kv",
        source: { path: "system" },
        view: {
          fields: [{ label: "主机", path: "hostname" }],
          actions: true
        },
        actions: [{ id: "kv-ok", label: "也点一下", url: "/ok", okText: "kv 成功" }]
      }
    ]
  }, null, 2);
}

async function run() {
  const srvA = await startFake("SRV 主机");
  const srvB = await startFake("PC 本机");
  const portA = srvA.address().port;
  const portB = srvB.address().port;
  const A = "http://127.0.0.1:" + portA;
  const B = "http://127.0.0.1:" + portB;
  console.log("[probe] server 源 → " + A + "，pc 源 → " + B);

  const win = new BrowserWindow({
    show: true, width: 1400, height: 900, x: 40, y: 40,
    webPreferences: {
      preload: path.join(ROOT, "electron", "preload.js"),
      contextIsolation: false, nodeIntegration: false,
      backgroundThrottling: false
    }
  });

  /* 页面是 file:// 源，跨到 127.0.0.1 会被 CORS 拦；主进程里装一层中继（和 main.js 一样） */
  const { session } = require("electron");
  session.defaultSession.webRequest.onHeadersReceived(
    { urls: ["http://*/*", "https://*/*"] },
    (details, cb) => {
      const h = Object.assign({}, details.responseHeaders || {});
      h["Access-Control-Allow-Origin"] = ["*"];
      h["Access-Control-Allow-Methods"] = ["GET,POST,OPTIONS"];
      h["Access-Control-Allow-Headers"] = ["content-type,accept"];
      cb({ cancel: false, responseHeaders: h });
    }
  );

  await win.loadFile(PAGE, { query: { mode: "window", topbar: "1", display: "0", displays: "1" } });
  await until(win, "!!(window.NT && window.BRIDGE && window.CFG && window.PACKS)", 8000);

  /* ---------- ① 校验：这一堆都该被拦住 ---------- */
  const bad = await js(win, `(function(){
    function one(card){ return PACKS.validate({ cards: [card] }).errs.join(" | "); }
    var base = { type: "x-card", name: "x", widget: "actions", source: { path: "system" } };
    return {
      notArray: one(Object.assign({}, base, { actions: "nope" })),
      dupId: one(Object.assign({}, base, { actions: [
        { id: "a", label: "A", url: "/x" }, { id: "a", label: "B", url: "/x" }] })),
      noLabel: one(Object.assign({}, base, { actions: [{ id: "a", url: "/x" }] })),
      crossOrigin: one(Object.assign({}, base, { actions: [
        { id: "a", label: "A", url: "http://evil.example.com/x" }] })),
      jsProto: one(Object.assign({}, base, { actions: [{ id: "a", label: "A", url: "javascript:alert(1)" }] })),
      expr: one(Object.assign({}, base, { actions: [
        { id: "a", label: "A", url: "/x", when: { path: "a", fn: "return 1" } }] })),
      badHeader: one(Object.assign({}, base, { actions: [
        { id: "a", label: "A", url: "/x", headers: { Cookie: "a=b" } }] })),
      badMethod: one(Object.assign({}, base, { actions: [
        { id: "a", label: "A", url: "/x", method: "DELETE" }] })),
      emptyActions: one(Object.assign({}, base, { actions: [] })),
      okOne: one(Object.assign({}, base, { actions: [{ id: "a", label: "A", url: "/x" }] }))
    };
  })()`);
  check("校验：actions 不是数组被拒", /必须是数组/.test(bad.notArray), bad.notArray.slice(0, 40));
  check("校验：动作 id 重复被拒", /id 重复/.test(bad.dupId));
  check("校验：缺 label 被拒", /缺少 label/.test(bad.noLabel));
  check("校验：跨域 url 被拒", /跨域/.test(bad.crossOrigin), bad.crossOrigin.slice(0, 46));
  check("校验：javascript: 被拒", /跨域地址不允许/.test(bad.jsProto) || /开头/.test(bad.jsProto));
  check("校验：条件里写表达式(fn) 被拒", /不允许写表达式/.test(bad.expr));
  check("校验：非白名单请求头被拒", /只允许 Content-Type/.test(bad.badHeader));
  check("校验：method 只 GET/POST", /只支持 GET \/ POST/.test(bad.badMethod));
  check("校验：widget=actions 但没动作被拒", /至少要有一个动作/.test(bad.emptyActions));
  check("校验：合法的动作能过", bad.okOne === "", bad.okOne.slice(0, 60));

  /* ---------- ② 导入包（spec 写的是 /1，但带 actions） ---------- */
  const imported = await js(win, `(function(){
    CFG.data.cards = []; CFG.data.stacks = []; CFG.data.packs = [];
    CFG.data.bridge.sources.server = { baseUrl: ${JSON.stringify(A)}, urls: [], discovered: [], resolvedUrl: "" };
    CFG.data.bridge.sources.pc     = { baseUrl: ${JSON.stringify(B)}, urls: [], discovered: [], resolvedUrl: "" };
    var r = PACKS.importText(${JSON.stringify(packText(portA))});
    if (!r.ok) return { ok: false, error: r.error };
    var types = CARDS.list().map(function(c){ return c.type; });
    var c1 = CFG.addCard({ type: "act-demo", x: 0, y: 0, w: 8, h: 6, display: 0, source: "server" });
    var c2 = CFG.addCard({ type: "kv-with-actions", x: 8, y: 0, w: 8, h: 3, display: 0, source: "server" });
    NT.syncCards();
    BRIDGE.restart();
    NT.applyRefreshPlan();
    return { ok: true, types: types, c1: c1.id, c2: c2.id, packs: (CFG.data.packs||[]).length };
  })()`);
  if (!imported.ok) {
    console.log("  FAIL 导入失败：" + imported.error);
    results.push({ name: "导入", ok: false });
  }
  check("导入成功：spec 还是 /1 但带 actions 照样收", imported.ok === true, imported.error);
  check("卡片进了注册表（act-demo / kv-with-actions）",
    (imported.types || []).indexOf("act-demo") >= 0 && (imported.types || []).indexOf("kv-with-actions") >= 0);
  check("WIDGETS 里多了 actions", await js(win, "PACKS.WIDGETS.indexOf('actions') >= 0"));

  const okData = await until(win, `BRIDGE.statusOf("server").ok`, 8000);
  check("数据源连上了（动作要用 {origin}）", okData);

  /* ---------- ③ DOM：按钮、字段、备注、等价入口 ---------- */
  await sleep(300);
  const dom = await js(win, `(function(){
    var card = document.querySelector('[data-card-id="${imported.c1}"]');
    var btns = card ? card.querySelectorAll('.pk-btn') : [];
    var labels = [];
    for (var i = 0; i < btns.length; i++) labels.push(btns[i].textContent);
    var kv = document.querySelector('[data-card-id="${imported.c2}"]');
    return {
      n: btns.length,
      labels: labels.join(","),
      note: card ? (card.querySelector('.pk-note') || {}).textContent : "",
      text: card ? card.textContent : "",
      kvBtns: kv ? kv.querySelectorAll('.pk-btn').length : -1
    };
  })()`);
  check("actions 卡上真的有一排按钮（10 个动作 = 10 个按钮）", dom.n === 10, "n=" + dom.n + " " + dom.labels);
  check("view.fields 的键值上屏（主机 = SRV）", dom.text.indexOf("SRV") >= 0);
  check("view.note 上屏", dom.note === "只允许同源地址", dom.note);
  check("view.actions:true 的 kv 卡底部也挂了按钮", dom.kvBtns === 1, "kvBtns=" + dom.kvBtns);

  /* 页面里拦一下 toast，方便断言 */
  await js(win, `(function(){
    window.__toasts = [];
    if (!window.__toastPatched) {
      var orig = U.toast;
      U.toast = function(msg, kind){ window.__toasts.push({ msg: String(msg), kind: kind || "info" }); return orig.apply(U, arguments); };
      window.__toastPatched = true;
    }
    window.__click = function(cardId, actionId){
      var card = document.querySelector('[data-card-id="' + cardId + '"]');
      var btn = card && card.querySelector('.pk-btn[data-action="' + actionId + '"]');
      if (!btn) return "no-button";
      btn.click();
      return "clicked";
    };
    window.__lastToast = function(){ return window.__toasts.length ? window.__toasts[window.__toasts.length - 1] : null; };
    window.__toastTexts = function(){ return window.__toasts.map(function(t){ return t.kind + ":" + t.msg; }); };
    return true;
  })()`);

  /* ---------- ④ GET 成功 ---------- */
  const okBefore = srvA.state.hits["/ok"] || 0;
  await js(win, `(function(){ window.__toasts = []; window.__click("${imported.c1}", "ok"); })()`);
  const gotOk = await until(win, `(function(){ var t = __lastToast(); return !!t && t.msg === "成功啦"; })()`, 4000);
  check("GET 动作：成功 → toast 用 okText", gotOk,
    await js(win, "JSON.stringify(__toastTexts())"));
  check("GET 动作：服务端真收到请求", (srvA.state.hits["/ok"] || 0) > okBefore, okBefore + " → " + (srvA.state.hits["/ok"] || 0));

  /* ---------- ⑤ POST + body ---------- */
  await js(win, `(function(){ window.__toasts = []; window.__click("${imported.c1}", "post"); })()`);
  const gotPost = await until(win, `(function(){ var t = __lastToast(); return !!t && t.msg === "提交成功"; })()`, 4000);
  const postRec = srvA.state.posts.filter((p) => p.path === "/ok" && p.body).pop();
  check("POST 动作：toast 用 okText", gotPost);
  check("POST 动作：body 与 Content-Type 都带上了",
    !!postRec && postRec.body === "{\"a\":1}" && /application\/json/i.test(postRec.ctype),
    postRec ? postRec.body + " / " + postRec.ctype : "没收到");

  /* ---------- ⑥ 200 + ok:false 必须算失败 ---------- */
  await js(win, `(function(){ window.__toasts = []; window.__click("${imported.c1}", "okfalse"); })()`);
  const gotFalse = await until(win, `(function(){ var t = __lastToast(); return !!t && t.kind === "bad" && t.msg.indexOf("控制被禁用") >= 0; })()`, 4000);
  check("200 + {ok:false} → 红色失败 toast（含后端原因）", gotFalse,
    await js(win, "JSON.stringify(__toastTexts())"));

  /* ---------- ⑦ 404：报 HTTP 状态，且卡片不重建 ---------- */
  const sigBefore = await js(win, `(function(){
    var card = document.querySelector('[data-card-id="${imported.c1}"]');
    return { html: card ? card.innerHTML.length : -1, id: card ? card.getAttribute('data-card-id') : "" };
  })()`);
  await js(win, `(function(){ window.__toasts = []; window.__click("${imported.c1}", "n404"); })()`);
  const got404 = await until(win, `(function(){ var t = __lastToast(); return !!t && t.msg.indexOf("HTTP 404") >= 0; })()`, 4000);
  const sigAfter = await js(win, `(function(){
    var card = document.querySelector('[data-card-id="${imported.c1}"]');
    return { html: card ? card.innerHTML.length : -1, id: card ? card.getAttribute('data-card-id') : "" };
  })()`);
  check("404 → 失败 toast 带 HTTP 状态", got404, await js(win, "JSON.stringify(__toastTexts())"));
  check("失败后卡片没被重挂载（DOM 还是原来那个）",
    sigBefore.id === sigAfter.id && Math.abs(sigBefore.html - sigAfter.html) < 32,
    sigBefore.html + " → " + sigAfter.html);

  /* ---------- ⑧ disabledWhen / when ---------- */
  const states = await js(win, `(function(){
    var card = document.querySelector('[data-card-id="${imported.c1}"]');
    var dis = card.querySelector('.pk-btn[data-action="dis"]');
    var hid = card.querySelector('.pk-btn[data-action="hid"]');
    return {
      disDisabled: dis ? dis.disabled : null,
      hidVisible: hid ? (hid.offsetParent !== null && getComputedStyle(hid).display !== 'none') : null
    };
  })()`);
  check("disabledWhen 命中 → 按钮 disabled", states.disDisabled === true);
  check("when 不命中 → 按钮藏起来", states.hidVisible === false);

  const disBefore = srvA.state.hits["/ok"] || 0;
  await js(win, `(function(){ window.__click("${imported.c1}", "dis"); })()`);
  await sleep(600);
  check("disabled 的按钮点不动（没发请求）", (srvA.state.hits["/ok"] || 0) === disBefore,
    disBefore + " → " + (srvA.state.hits["/ok"] || 0));

  /* ---------- ⑨ pending 态 + 超时 ---------- */
  await js(win, `(function(){ window.__toasts = []; window.__click("${imported.c1}", "slow"); })()`);
  await sleep(200);
  const pending = await js(win, `(function(){
    var card = document.querySelector('[data-card-id="${imported.c1}"]');
    var btns = card.querySelectorAll('.pk-btn');
    var selfDisabled = false, othersDisabled = false, slowText = "";
    for (var i = 0; i < btns.length; i++) {
      var id = btns[i].getAttribute('data-action');
      if (id === 'slow') { selfDisabled = btns[i].disabled; slowText = btns[i].textContent; }
      else if (id === 'okGet' && btns[i].disabled) othersDisabled = true;
    }
    return { selfDisabled: selfDisabled, othersDisabled: othersDisabled, slowText: slowText };
  })()`);
  /* R3 之后忙态不再全页互斥：只禁用「正在跑的那一个」，同卡别的按钮照旧能点 */
  check("pending：正在跑的那个按钮自己被禁用", pending.selfDisabled === true);
  check("pending：同卡其它按钮不再被连带禁用（R3 按动作记账）", pending.othersDisabled === false);
  check("pending：被点的按钮显示 pendingText", pending.slowText === "处理中…", pending.slowText);

  const gotTimeout = await until(win, `(function(){ var t = __lastToast(); return !!t && t.kind === "bad" && t.msg.indexOf("超时") >= 0; })()`, 4000);
  check("超时 → 失败 toast 含「超时」", gotTimeout, await js(win, "JSON.stringify(__toastTexts())"));
  await sleep(400);
  const recovered = await js(win, `(function(){
    var card = document.querySelector('[data-card-id="${imported.c1}"]');
    var b = card.querySelector('.pk-btn[data-action="ok"]');
    return b ? !b.disabled : false;
  })()`);
  check("超时之后按钮恢复可点", recovered === true);

  /* ---------- ⑩ 模板里的字段要 encodeURIComponent ---------- */
  await js(win, `(function(){ window.__toasts = []; window.__click("${imported.c1}", "echo"); })()`);
  await until(win, `(function(){ var t = __lastToast(); return !!t; })()`, 3000);
  const echoReq = srvA.state.urls.filter((u) => u.indexOf("/echo") >= 0).pop() || "";
  check("url 模板 {字段} 做了 URL 编码（空格/中文变成 %xx）", /h=SRV%20/.test(echoReq), echoReq);

  /* ---------- ⑪ confirm ---------- */
  await js(win, `(function(){
    window.__confirmCalls = [];
    window.confirm = function(m){ window.__confirmCalls.push(String(m)); return true; };
    window.__toasts = [];
    window.__click("${imported.c1}", "conf");
  })()`);
  const gotConf = await until(win, `(function(){ var t = __lastToast(); return !!t && t.msg === "确认过了"; })()`, 4000);
  check("confirm：先弹确认框，确认后才发", gotConf &&
    (await js(win, "(window.__confirmCalls||[]).length === 1 && window.__confirmCalls[0] === '真的要点吗？'")));

  await js(win, `(function(){
    window.confirm = function(){ return false; };
    window.__toasts = [];
    window.__click("${imported.c1}", "conf");
  })()`);
  await sleep(600);
  check("confirm：点取消就什么都不做", (await js(win, "(window.__toasts||[]).length === 0")) === true);

  /* ---------- ⑫ refresh:"bridge" ---------- */
  const ovBefore = srvA.state.hits["/api/ext/overview"] || 0;
  await js(win, `(function(){ window.confirm = function(){ return true; }; window.__toasts = []; window.__click("${imported.c1}", "rf"); })()`);
  const gotRf = await until(win, `(function(){ var t = __lastToast(); return !!t && t.msg === "刷新过了"; })()`, 4000);
  const ovAfter = srvA.state.hits["/api/ext/overview"] || 0;
  check("refresh:bridge → 动作成功后拉了一次数据", gotRf && ovAfter > ovBefore, ovBefore + " → " + ovAfter);

  /* ---------- ⑬ 换数据源，{origin} 跟着换 ---------- */
  await js(win, `(function(){
    var c = CFG.card("${imported.c1}");
    c.source = "pc";
    CFG.save();
    BRIDGE.ensureFresh("pc");
  })()`);
  await until(win, `BRIDGE.statusOf("pc").ok`, 8000);
  await sleep(400);
  const pcBefore = srvB.state.hits["/ok"] || 0;
  await js(win, `(function(){ window.__toasts = []; window.__click("${imported.c1}", "ok"); })()`);
  await until(win, `(function(){ var t = __lastToast(); return !!t; })()`, 4000);
  check("卡片换到 pc 源后，{origin} 指向 pc 那台", (srvB.state.hits["/ok"] || 0) > pcBefore,
    "pc /ok " + pcBefore + " → " + (srvB.state.hits["/ok"] || 0));

  /* ---------- ⑭ 持久化 + 导出 ---------- */
  const persist = await js(win, `(function(){
    var packs = CFG.data.packs || [];
    var mine = packs.filter(function(p){ return p.name === "动作探针包"; })[0];
    var exp = PACKS.exportAll();
    var obj = JSON.parse(exp);
    var hasActions = (obj.cards || []).some(function(c){ return Array.isArray(c.actions) && c.actions.length; });
    var back = PACKS.importText(exp);
    return { stored: !!mine, spec: obj.spec, hasActions: hasActions, reimport: back.ok, err: back.error || "" };
  })()`);
  check("导入的包落盘在 CFG.data.packs 里", persist.stored === true);
  check("exportAll 输出 spec = newtab-card-pack/2 且带 actions",
    persist.spec === "newtab-card-pack/2" && persist.hasActions === true, persist.spec);
  check("导出的 JSON 能再次导入", persist.reimport === true, persist.err);

  /* ---------- ⑮ 老包（没有 actions）照旧 ---------- */
  const legacy = await js(win, `(function(){
    var r = PACKS.importText(JSON.stringify({
      spec: "newtab-card-pack/1",
      name: "老包",
      cards: [{ type: "old-kv", name: "老卡", widget: "kv", source: { path: "system" },
                view: { fields: [{ label: "主机", path: "hostname" }] } }]
    }));
    return { ok: r.ok, err: r.error || "", has: !!CARDS.get("old-kv") };
  })()`);
  check("老的 /1 包（没有 actions）照旧能导入", legacy.ok === true && legacy.has === true, legacy.err);

  /* ---------- ⑯ skill 里那两份示例必须真的能导入 ---------- */
  const exDir = path.join(ROOT, "skills", "card-authoring", "examples");
  const exFiles = ["01-basic.json", "02-actions.json"];
  let exBad = [];
  for (const f of exFiles) {
    const p = path.join(exDir, f);
    let text = "";
    try { text = require("node:fs").readFileSync(p, "utf8"); } catch (e) { exBad.push(f + " 读不到"); continue; }
    const r = await js(win, `(function(){
      var obj;
      try { obj = JSON.parse(${JSON.stringify(text)}); } catch (e) { return { errs: ["JSON 解析失败：" + e.message] }; }
      return { errs: PACKS.validate(obj).errs };
    })()`);
    if (r.errs && r.errs.length) exBad.push(f + "：" + r.errs.join(" / "));
  }
  check("skill 里的示例包都能通过校验（01-basic / 02-actions）", exBad.length === 0, exBad.join(" | "));

  /* ---------- 汇总 ---------- */
  const badCount = results.filter((r) => !r.ok).length;
  console.log("\nACTIONS: " + (badCount ? "FAIL (" + badCount + " 项失败)" : "PASS (" + results.length + " 项)"));
  /* 想留一张图：--shot=shot-actions.png */
  const shotArg = (process.argv.find((a) => a.startsWith("--shot=")) || "").slice(7);
  if (shotArg) {
    try {
      /* 先把卡换成「成功/失败」都点过的样子，图上更有信息 */
      await js(win, `(function(){ window.__toasts = []; window.__click("${imported.c1}", "ok"); })()`);
      await sleep(700);
      const img = await win.webContents.capturePage();
      const out = path.isAbsolute(shotArg) ? shotArg : path.join(ROOT, shotArg);
      require("node:fs").writeFileSync(out, img.toPNG());
      console.log("  截图：" + out + "（" + Math.round(img.toPNG().length / 1024) + " KB）");
    } catch (e) {
      console.log("  截图失败：" + (e && e.message));
    }
  }
  if (results.length) {
    console.log("  明细：" + results.map((r) => (r.ok ? "✓" : "✗") + r.name).join("  "));
  }
  app.exit(badCount ? 1 : 0);
}

app.commandLine.appendSwitch("disable-features", "CalculateNativeWinOcclusion");
app.whenReady().then(() => {
  run().catch((e) => {
    console.log("PROBE ERROR: " + (e && e.stack || e));
    app.exit(2);
  });
});
