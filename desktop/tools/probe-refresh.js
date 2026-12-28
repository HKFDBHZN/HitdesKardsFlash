/* probe-refresh.js —— 验证「定时刷新只刷数据、不打断编辑」
 * ==================================================================
 * 用户反馈：后台每 5 秒拉一次数据，编辑卡片时会被打断，窗口还闪一下。
 * 现在的做法（src/js/app.js 的 boot）：
 *   · 进编辑 / 打开弹窗时，数据回调只置脏标记，**不碰 DOM**；
 *   · 退出编辑 / 关弹窗时补刷一次（window.__NT_FLUSH_DATA）。
 *
 * 这个脚本用 BRIDGE._emitData()（内部事件，正是轮询走的那条路）在编辑态下
 * 连发 30 次数据更新，数 #grid 里的 DOM 变更：
 *   编辑态下必须 = 0；退出编辑后必须 > 0（证明这条观察链路是通的，而不是观察器没挂上）。
 *
 * 用法：electron tools/probe-refresh.js --no-sandbox
 */
"use strict";

const { app, BrowserWindow } = require("electron");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const PAGE = path.join(ROOT, "src", "newtab.html");

app.commandLine.appendSwitch("disable-gpu-sandbox");
app.setPath("userData", path.join(ROOT, "data", "userdata-probe"));

const rows = [];
const check = (name, ok, extra) => rows.push({ name, ok: !!ok, extra: extra === undefined ? "" : String(extra) });

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1400, height: 900, show: false,
    webPreferences: {
      preload: path.join(ROOT, "electron", "preload.js"),
      contextIsolation: false,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false,
      additionalArguments: ["--nt-mode=window", "--nt-topbar=1", "--nt-display=0"]
    }
  });

  const loadErr = await new Promise((resolve) => {
    win.webContents.once("did-fail-load", (_e, code, desc) => resolve(code + " " + desc));
    win.webContents.once("did-finish-load", () => resolve(null));
    win.loadFile(PAGE, { query: { mode: "window", topbar: "1", display: "0" } }).catch((e) => resolve(e.message));
  });
  check("页面加载", !loadErr, loadErr);
  await new Promise((r) => setTimeout(r, 1800));

  const res = await win.webContents.executeJavaScript(`(async function () {
    const sleep = (ms) => new Promise(r => setTimeout(r, ms));

    /* 造两张卡，保证 #grid 里确实有内容可以被写 */
    CFG.data.cards = [];
    CFG.addCard({ type: "gauge", x: 0, y: 0, w: 4, h: 4, config: { metric: "cpu" } });
    CFG.addCard({ type: "host", x: 4, y: 0, w: 4, h: 4 });
    NT.syncCards();
    await sleep(300);

    const grid = document.getElementById("grid");
    let mutations = 0;
    const obs = new MutationObserver((list) => { mutations += list.length; });
    obs.observe(grid, { subtree: true, childList: true, characterData: true, attributes: true });

    /* 造一份「值一直在变」的数据。字段名跟 ProcWatch 的 overview 对不上也无所谓：
       这里只要证明「明明有数据变化，编辑态下却一次都没写进 DOM」。 */
    /* 双数据源之后 BRIDGE.data 是「主源的 getter」，直接赋值不会生效 ——
       要往通道自己身上写，再用 _emitData(key) 触发（这正是轮询走的那条路）。 */
    const key = BRIDGE.primaryKey ? BRIDGE.primaryKey() : "server";
    let tick = 0;
    const push = () => {
      tick++;
      const payload = {
        ok: true, ts: Date.now(),
        system: { cpu_pct: 10 + tick, mem_pct: 20 + tick, hostname: "probe-host", os: "Windows", uptime_s: 1000 + tick },
        disks: [], ports: []
      };
      const ch = BRIDGE.ch ? BRIDGE.ch(key) : null;
      if (ch) { ch.data = payload; ch.loaded = true; } else { BRIDGE.data = payload; }
      BRIDGE._emitData(key);
    };

    /* ① 编辑态：30 次数据更新，DOM 变更必须是 0 */
    NT.setEditing(true);
    await sleep(100);
    mutations = 0;
    for (let i = 0; i < 30; i++) { push(); await sleep(10); }
    await sleep(200);
    const inEdit = mutations;

    /* ② 退出编辑：补刷的那一次应该真的写进去 */
    mutations = 0;
    NT.setEditing(false);
    await sleep(400);
    const afterExit = mutations;

    /* ③ 非编辑态：数据更新要能正常写进 DOM。
       注意每张卡片现在有自己的刷新节奏（auto 默认跟随全局 5000ms），连发几次不会立刻重绘，
       所以先把节奏调成 500ms，等一个周期再数。 */
    CFG.data.cards.forEach(function (c) { c.refresh = { mode: "interval", ms: 500 }; });
    NT.applyRefreshPlan();
    mutations = 0;
    for (let i = 0; i < 3; i++) { push(); await sleep(60); }
    await sleep(900);
    const normal = mutations;

    obs.disconnect();
    return { inEdit: inEdit, afterExit: afterExit, normal: normal, cards: document.querySelectorAll("#grid .card").length };
  })()`, true);

  check("编辑态下数据刷新不写 DOM（0 次变更）", res.inEdit === 0, "mutations=" + res.inEdit);
  check("退出编辑时补刷一次（有 DOM 变更）", res.afterExit > 0, "mutations=" + res.afterExit);
  check("非编辑态数据刷新照常生效", res.normal > 0, "mutations=" + res.normal);
  check("卡片确实在页面上", res.cards === 2, "cards=" + res.cards);

  finish();
});

function finish() {
  let bad = 0;
  rows.forEach((r) => {
    if (!r.ok) bad++;
    console.log((r.ok ? "  PASS " : "  FAIL ") + r.name + (r.extra ? "  [" + r.extra + "]" : ""));
  });
  console.log(bad ? "REFRESH: FAIL (" + bad + "/" + rows.length + ")" : "REFRESH: PASS (" + rows.length + " 项)");
  app.exit(bad ? 1 : 0);
}
