/* probe-stack.js —— 堆叠里快速滚轮，卡片不许消失
 * ==================================================================
 * 用户报的现象：卡片在堆叠里，快速滚滚轮，卡片会消失（那一格变空）。
 *
 * 根因（v1.8.2 及以前）：`animateOut()` 排了个「220ms 后隐藏」的定时器就完事。
 * 快速滚轮时会在 220ms 内又切回同一张卡 —— 那张卡被 `animateIn()` 重新上屏，
 * 但上面那个旧定时器到点照样执行，把正在显示的卡片加上 `.stack-hidden`
 * （CSS 是 `display:none !important`）⇒ 当前卡凭空消失。
 *
 * 这个探针就照那个时序打：模拟每 20ms 一个滚轮事件（人手连滚远快于此），
 * 然后断言「任何时刻、风暴结束之后，每堆恰好只有 1 张卡可见，而且就是 active 那张」。
 *
 * 用法：electron tools/probe-stack.js --no-sandbox [--shot=data\shot-stack.png]
 */
"use strict";

const { app, BrowserWindow, ipcMain } = require("electron");
const path = require("node:path");
const fs = require("node:fs");

const ROOT = path.join(__dirname, "..");
const PAGE = path.join(ROOT, "src", "newtab.html");
const SHOT = (process.argv.find((a) => a.startsWith("--shot=")) || "").slice(7);

const MEM = {};
ipcMain.handle("app:info", () => ({ version: "1.9.0", isDesktop: true, display: 0, displays: 1, mode: "desktop", layer: "bottom" }));
ipcMain.handle("app:display", () => ({ index: 0, total: 1, displays: [] }));
ipcMain.handle("store:get", (_e, keys) => {
  const out = {};
  (Array.isArray(keys) ? keys : [keys]).forEach((k) => { if (k in MEM) out[k] = MEM[k]; });
  return out;
});
ipcMain.handle("store:set", (_e, obj) => { Object.assign(MEM, obj || {}); return true; });
ipcMain.handle("store:remove", (_e, keys) => {
  (Array.isArray(keys) ? keys : [keys]).forEach((k) => { delete MEM[k]; });
  return true;
});
ipcMain.handle("win:mouse", () => true);
ipcMain.handle("win:config", () => true);
ipcMain.handle("shell:openpath", () => true);
ipcMain.handle("shortcut:resolve", (_e, p) => ({ ok: true, path: p }));
ipcMain.handle("shortcut:pick", () => ({ ok: true, paths: [] }));
ipcMain.on("win:close", () => {});
ipcMain.on("win:minimize", () => {});
ipcMain.on("app:quit", () => {});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

app.commandLine.appendSwitch("disable-features", "CalculateNativeWinOcclusion");
app.commandLine.appendSwitch("disable-backgrounding-occluded-windows");
app.commandLine.appendSwitch("disable-renderer-backgrounding");
app.setPath("userData", path.join(ROOT, "data", "userdata-stack"));

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1500, height: 950, show: true,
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

  /* 摆两个堆叠：A 三张（gauge/host/disks），B 两张（gauge/trend） */
  const setup = await win.webContents.executeJavaScript(`(function () {
    CFG.data.cards = [];
    CFG.data.stacks = [];
    const a = CFG.addCard({ type: "gauge", x: 0, y: 0, w: 4, h: 4, config: { metric: "cpu" } });
    const b = CFG.addCard({ type: "host", x: 0, y: 0, w: 4, h: 4 });
    const c = CFG.addCard({ type: "disks", x: 0, y: 0, w: 4, h: 4 });
    const d = CFG.addCard({ type: "gauge", x: 6, y: 0, w: 4, h: 4, config: { metric: "mem" } });
    const e = CFG.addCard({ type: "trend", x: 6, y: 0, w: 4, h: 4 });
    [a, b, c, d, e].forEach(function (cd) { cd.display = 0; });
    const s1 = STACKS.create(a);
    STACKS.join(b, s1.id);
    STACKS.join(c, s1.id);
    const s2 = STACKS.create(d);
    STACKS.join(e, s2.id);
    NT.syncCards();
    return {
      stacks: CFG.data.stacks.map(function (s) { return { id: s.id, n: s.members.length, active: s.active }; }),
      cards: CFG.data.cards.length
    };
  })()`, true);
  await sleep(900);

  /* 页面里的工具：数「某个堆叠当前有几张可见」+ 可见的是不是 active */
  const HELP = `
    window.__stk = (function () {
      function members(st) { return STACKS.members(st).map(function (c) { return c.id; }); }
      function visOf(st) {
        const ids = members(st);
        const vis = ids.filter(function (id) {
          const el = document.querySelector('[data-card-id="' + id + '"]');
          return el && !el.classList.contains("stack-hidden");
        });
        const activeId = (STACKS.members(st)[st.active] || {}).id || null;
        return { vis: vis, active: activeId, n: ids.length };
      }
      function domCount() { return document.querySelectorAll("#grid .card").length; }
      function animOut() { return document.querySelectorAll("#grid .card.stack-anim-out").length; }
      function fire(stackId, deltaY, times, gap) {
        return (async function () {
          const st = STACKS.get(stackId);
          for (let i = 0; i < times; i++) {
            const cur = visOf(st);
            const id = cur.vis[0] || cur.active;
            const el = document.querySelector('[data-card-id="' + id + '"]');
            if (el) el.dispatchEvent(new WheelEvent("wheel", { deltaY: deltaY, bubbles: true, cancelable: true }));
            await new Promise(function (r) { setTimeout(r, gap); });
          }
          return true;
        })();
      }
      return { visOf: visOf, domCount: domCount, animOut: animOut, fire: fire };
    })();
    true;
  `;
  await win.webContents.executeJavaScript(HELP, true);

  const js = (code) => win.webContents.executeJavaScript(code, true);
  const rows = [];
  const add = (name, ok, extra) => rows.push({ name, ok, extra });

  const s1 = setup.stacks[0].id;
  const s2 = setup.stacks[1].id;

  /* ① 初始状态 */
  const base = await js(`(function(){ var a=__stk.visOf(STACKS.get(${JSON.stringify(s1)})), b=__stk.visOf(STACKS.get(${JSON.stringify(s2)})); return { a:a, b:b, dom:__stk.domCount() }; })()`);
  add("三张卡的堆叠初始只有 1 张可见且就是 active 那张",
    base.a.vis.length === 1 && base.a.vis[0] === base.a.active && base.a.n === 3,
    "visible=" + base.a.vis.length + " active=" + (base.a.active || "").slice(-4) + " n=" + base.a.n);
  add("两张卡的堆叠初始也只有 1 张可见",
    base.b.vis.length === 1 && base.b.vis[0] === base.b.active,
    "visible=" + base.b.vis.length);
  add("DOM 里 5 张卡都在", base.dom === 5, "dom=" + base.dom);

  /* ② 快速向下滚 8 格（20ms 间隔 = 人手连滚的极限速度） */
  await js(`__stk.fire(${JSON.stringify(s1)}, 120, 8, 20)`);
  await sleep(600);
  const down = await js(`(function(){ var a=__stk.visOf(STACKS.get(${JSON.stringify(s1)})); return { a:a, dom:__stk.domCount(), out:__stk.animOut() }; })()`);
  add("快速下滚后：DOM 里卡片一张没少", down.dom === 5, "dom=" + down.dom);
  add("快速下滚后：仍恰好 1 张可见，且是 active 那张",
    down.a.vis.length === 1 && down.a.vis[0] === down.a.active,
    "visible=" + down.a.vis.length + " active=" + (down.a.active || "").slice(-4));
  add("快速下滚后：没有卡还挂着出场动画", down.out === 0, "anim-out=" + down.out);

  /* ③ 快速向上滚 8 格 */
  await js(`__stk.fire(${JSON.stringify(s1)}, -120, 8, 20)`);
  await sleep(600);
  const up = await js(`(function(){ var a=__stk.visOf(STACKS.get(${JSON.stringify(s1)})); return { a:a, out:__stk.animOut() }; })()`);
  add("快速上滚后：仍恰好 1 张可见，且是 active 那张",
    up.a.vis.length === 1 && up.a.vis[0] === up.a.active,
    "visible=" + up.a.vis.length);
  add("快速上滚后：没有卡还挂着出场动画", up.out === 0, "anim-out=" + up.out);

  /* ④ 最恶心的时序：往返回滚（每 15ms 换一次方向），专门命中原 bug */
  await js(`(async function(){
    var st = STACKS.get(${JSON.stringify(s1)});
    for (var i = 0; i < 12; i++) {
      var cur = __stk.visOf(st);
      var el = document.querySelector('[data-card-id="' + (cur.vis[0] || cur.active) + '"]');
      if (el) el.dispatchEvent(new WheelEvent("wheel", { deltaY: (i % 2 ? -120 : 120), bubbles: true, cancelable: true }));
      await new Promise(function (r) { setTimeout(r, 15); });
    }
    return true;
  })()`);
  await sleep(700);
  const storm = await js(`(function(){ var a=__stk.visOf(STACKS.get(${JSON.stringify(s1)})); return { a:a, dom:__stk.domCount(), out:__stk.animOut() }; })()`);
  add("往返回滚 12 次后：恰好 1 张可见，且是 active 那张（原 bug 就死在这）",
    storm.a.vis.length === 1 && storm.a.vis[0] === storm.a.active,
    "visible=" + storm.a.vis.length + " active=" + (storm.a.active || "").slice(-4));
  add("往返回滚后：DOM 里还是一张没少", storm.dom === 5, "dom=" + storm.dom);

  /* ⑤ 两张卡的堆叠也来一遍（成员越少越容易撞回自己） */
  await js(`__stk.fire(${JSON.stringify(s2)}, 120, 10, 15)`);
  await sleep(600);
  const two = await js(`(function(){ var b=__stk.visOf(STACKS.get(${JSON.stringify(s2)})); return { b:b }; })()`);
  add("两张卡的堆叠快速滚 10 次：恰好 1 张可见且是 active",
    two.b.vis.length === 1 && two.b.vis[0] === two.b.active,
    "visible=" + two.b.vis.length);

  /* ⑥ 再等一会儿（旧的出场定时器早已到点），不许有东西被藏掉 */
  await sleep(900);
  const after = await js(`(function(){
    var s1=__stk.visOf(STACKS.get(${JSON.stringify(s1)}));
    var s2=__stk.visOf(STACKS.get(${JSON.stringify(s2)}));
    return { s1:s1, s2:s2, dom:__stk.domCount(), out:__stk.animOut() };
  })()`);
  add("静置 900ms 后：两个堆叠各 1 张可见（旧定时器不再捣乱）",
    after.s1.vis.length === 1 && after.s2.vis.length === 1 && after.out === 0,
    "s1=" + after.s1.vis.length + " s2=" + after.s2.vis.length + " anim-out=" + after.out);

  /* ⑦ 落盘后重新同步一遍，可见性也得对（syncAll 不该把 active 藏了） */
  const resync = await js(`(function(){
    NT.updateAllCards(true);
    setTimeout(function(){}, 0);
    var s1=__stk.visOf(STACKS.get(${JSON.stringify(s1)}));
    return { vis: s1.vis, active: s1.active };
  })()`);
  add("强制重绘后：active 那张依然可见",
    resync.vis.length === 1 && resync.vis[0] === resync.active,
    "visible=" + resync.vis.length);

  if (SHOT) {
    const img = await win.webContents.capturePage();
    fs.mkdirSync(path.dirname(path.resolve(SHOT)), { recursive: true });
    fs.writeFileSync(path.resolve(SHOT), img.toPNG());
    console.log("[shot] " + path.resolve(SHOT));
  }

  const bad = rows.filter((r) => !r.ok).length;
  rows.forEach((r) => console.log((r.ok ? "  PASS " : "  FAIL ") + r.name + "  [" + r.extra + "]"));
  console.log(bad ? "STACK: FAIL (" + bad + "/" + rows.length + ")" : "STACK: PASS (" + rows.length + " 项)");
  app.exit(bad ? 1 : 0);
});
