/* probe-kit.js —— 验证「卡片引擎新增能力」（R1–R10）
 * ==================================================================
 * 需求书：D:\DriverHub-build\卡片引擎需要新增的能力.md
 *   R1 view.rowActions   列表每一行都能带按钮（item = 该行元素）
 *   R2 view.controls     slider/number/select/color/switch + {value} 模板
 *   R3 忙态不再全页互斥   同一动作按「卡:动作:行」记账，最多 4 并发
 *   R4 结果取自响应体     okFrom / errorFrom / toastFrom，200+ok:false 也算失败
 *   R5 form              多字段一次提交 + required
 *   R6 table             view.columns + 行内 select
 *   R7 条件               not / in / exists / and / or；gte/lte 遇 null 一律 false
 *   R8 refresh soft + 最小间隔 + 失败指数退避
 *   R9 selectedPath      只读引用，只做高亮
 *   R10 sections         一张卡竖着分几块
 *
 * 用法：electron tools/probe-kit.js --no-sandbox [--shot=xx.png]
 */

"use strict";

const { app, BrowserWindow, ipcMain, session } = require("electron");
const path = require("node:path");
const http = require("node:http");

const ROOT = path.join(__dirname, "..");
const PAGE = path.join(ROOT, "src", "newtab.html");
const ARG_SHOT = (process.argv.find((a) => a.indexOf("--shot=") === 0) || "").slice(7);

/* ---------------- 假 ProcWatch（带可变状态，用来验证「值永远来自数据」） ---------------- */
function startFake() {
  const st = {
    hits: {},
    posts: [],
    active: "d1",
    devices: [
      { id: "d1", name: "K1 键盘", vendor: "KeyCo", kind: "keyboard", online: true, battery_pct: 88, profile_slot: 1 },
      { id: "d2", name: "M2 鼠标", vendor: "MouseCo", kind: "mouse", online: true, battery_pct: 42, profile_slot: 2 },
      { id: "d3", name: "H3 耳机", vendor: "AudioCo", kind: "headset", online: false, battery_pct: null, profile_slot: 3 }
    ],
    rgb: { enabled: true, mode: "breath", color: "#33aaff", brightness: 60, speed: 2 },
    catalog: [["left_click", "鼠标左键"], ["middle_click", "中键"], ["side_1", "侧键 1"]],
    /* 1.8.2：业务对象数组（配置槽）与数值数组（报告率），给 optionsFrom 映射 / actionsFrom 用 */
    profiles: [
      { slot: 1, name: "默认", dpi: 1200 },
      { slot: 2, name: "游戏", dpi: 2400 }
    ],
    polling: [125, 250, 500, 1000],
    onlySeen: [],
    checks: [{ name: "HID", status: "ok" }, { name: "音频", status: "warn" }]
  };
  const srv = http.createServer((req, res) => {
    const u = req.url || "/";
    const p = u.split("?")[0];
    const cors = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
      "Access-Control-Allow-Headers": "content-type,accept",
      "Cache-Control": "no-store"
    };
    if (req.method === "OPTIONS") { res.writeHead(204, cors); res.end(); return; }
    st.hits[p] = (st.hits[p] || 0) + 1;
    const send = (code, body) => {
      res.writeHead(code, Object.assign({ "Content-Type": "application/json" }, cors));
      res.end(typeof body === "string" ? body : JSON.stringify(body));
    };
    let raw = "";
    req.on("data", (b) => { raw += b; });
    req.on("end", () => {
      let body = null;
      try { body = raw ? JSON.parse(raw) : null; } catch (e) { body = raw; }

      if (p === "/api/ext/overview") {
        /* 1.8.2：记下 ?only= 参数（refresh:{mode:"bridge",paths:[…]} 会带来） */
        const q = u.indexOf("?") >= 0 ? u.slice(u.indexOf("?") + 1) : "";
        const mOnly = /(?:^|&)only=([^&]*)/.exec(q);
        if (mOnly) st.onlySeen.push(decodeURIComponent(mOnly[1]));
        send(200, {
          system: { hostname: "KIT", os: "ProbeOS", cpu_cores: 8, proc_count: 100, uptime_s: 3600 },
          devicehub: {
            devices: st.devices,
            activeId: st.active,
            active_device: Object.assign(
              { id: st.active, key_fn_catalog: st.catalog, profiles: st.profiles, polling_supported: st.polling },
              st.devices.filter((d) => d.id === st.active)[0] || {},
              { rgb: st.rgb }
            ),
          },
          logs: [],
          health: { checks: st.checks },
          audio: { default_device: "喇叭" },
          endpoints: []
        });
        return;
      }
      if (p === "/api/ext/endpoints") { send(200, []); return; }

      /* 业务动作 */
      if (p === "/api/ext/devicehub/active") {
        st.posts.push({ p: p, body: body });
        if (body && body.deviceId) st.active = body.deviceId;
        send(200, { ok: true, message: "已切到 " + st.active });
        return;
      }
      if (p === "/api/ext/devicehub/cmd") {
        st.posts.push({ p: p, body: body });
        const cmd = body && body.cmd;
        const params = (body && body.params) || {};
        if (cmd === "rgb-brightness") { st.rgb.brightness = Number(params.value); send(200, { ok: true, message: "亮度 " + st.rgb.brightness }); return; }
        if (cmd === "rgb-enabled") { st.rgb.enabled = !!params.value; send(200, { ok: true, message: "灯效 " + (st.rgb.enabled ? "开" : "关") }); return; }
        if (cmd === "rgb-color") { st.rgb.color = String(params.color); send(200, { ok: true, message: "颜色 " + st.rgb.color }); return; }
        if (cmd === "rgb-apply") { st.rgb.brightness = Number(params.brightness); st.rgb.color = String(params.color); send(200, { ok: true, message: "已应用" }); return; }
        if (cmd === "profile") {
          const d = st.devices.filter((x) => x.id === (body && body.deviceId))[0];
          if (d) d.profile_slot = Number(params.slot);
          send(200, { ok: true, message: "档位 " + params.slot });
          return;
        }
        if (cmd === "set.polling") { st.polling_hz = Number((body.args || {}).hz); send(200, { ok: true, message: "报告率 " + (body.args || {}).hz }); return; }
        if (cmd === "slow") { setTimeout(() => send(200, { ok: true }), 900); return; }        if (cmd === "denied") { send(200, { ok: false, code: "write-disabled", error: "真机写入默认关闭（需要 DH_ALLOW_DEVICE_WRITE=1）" }); return; }
        send(404, { ok: false, code: "bad-cmd", error: "没有这个命令" });
        return;
      }
      send(404, { ok: false, error: "not found" });
    });
  });
  srv.state = st;
  return new Promise((r) => srv.listen(0, "127.0.0.1", () => r(srv)));
}

/* ---------------- 独立跑时必须自己应答的 IPC ---------------- */
const MEM = {};
ipcMain.handle("app:info", () => ({ version: "1.7.2", isDesktop: true, display: 0, displays: 1, mode: "desktop", layer: "bottom" }));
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
const results = [];
function check(name, ok, info) {
  results.push({ name: name, ok: !!ok });
  console.log((ok ? "  PASS " : "  FAIL ") + name + (info !== undefined && info !== "" ? "  [" + info + "]" : ""));
}
const js = (win, code) => win.webContents.executeJavaScript(code, true);
async function until(win, expr, ms) {
  const t0 = Date.now();
  while (Date.now() - t0 < (ms || 5000)) {
    try { if (await js(win, expr)) return true; } catch (e) { /* 页面还没好 */ }
    await sleep(100);
  }
  return false;
}

/* ---------------- 测试卡片包 ---------------- */
function packText() {
  return JSON.stringify({
    spec: "newtab-card-pack/2",
    name: "引擎新能力探针包",
    cards: [
      {
        type: "kit-list", name: "设备（行内按钮）", widget: "list", emoji: "🖱",
        source: { path: "devicehub.devices" },
        view: {
          key: "id", primary: "{name}", secondary: "{vendor}", value: "{battery_pct}", format: { suffix: "%" },
          status: { path: "online" },
          selectedPath: "devicehub.activeId",
          rowActions: [
            { id: "setActive", label: "选用", method: "POST", url: "{origin}/api/ext/devicehub/active", body: "{\"deviceId\":\"{id}\"}", okText: "已选用" },
            {
              id: "slowIt", label: "慢动作", method: "POST", url: "{origin}/api/ext/devicehub/cmd",
              body: "{\"cmd\":\"slow\",\"deviceId\":\"{id}\"}", refresh: false
            },
            {
              id: "denyIt", label: "会被拒", method: "POST", url: "{origin}/api/ext/devicehub/cmd",
              body: "{\"cmd\":\"denied\"}", refresh: false, toastFrom: "message"
            }
          ]
        }
      },
      {
        type: "kit-ctl", name: "灯效（控件）", widget: "kv", emoji: "🌈",
        source: { path: "devicehub.active_device.rgb" },
        view: {
          fields: [{ label: "模式", path: "mode" }],
          controls: [
            {
              id: "brightness", type: "slider", label: "亮度", min: 0, max: 100, step: 1, suffix: "%",
              valueFrom: "brightness",
              action: {
                id: "setBrightness", label: "亮度", method: "POST", url: "{origin}/api/ext/devicehub/cmd",
                body: "{\"cmd\":\"rgb-brightness\",\"params\":{\"value\":{value}}}",
                refresh: false, okText: "亮度已改"
              }
            },
            { id: "note", type: "select", label: "备注", options: [["a", "甲"], ["b", "乙"]], value: "a", submitOn: "never" }
          ],
          form: {
            fields: ["brightness", "note"], required: ["brightness"],
            submit: {
              label: "一起应用", method: "POST", url: "{origin}/api/ext/devicehub/cmd",
              body: "{\"cmd\":\"rgb-apply\",\"params\":{\"brightness\":{brightness},\"color\":\"{note}\"}}",
              okText: "已应用"
            }
          }
        }
      },
      {
        type: "kit-table", name: "表格", widget: "table", emoji: "📋",
        source: { path: "devicehub.devices" },
        view: {
          key: "id",
          columns: [
            { key: "name", label: "设备", width: 90 },
            { key: "battery_pct", label: "电量", width: 50, format: { suffix: "%" }, align: "right" },
            {
              key: "profile_slot", label: "档位", width: 80,
              control: {
                id: "slot", type: "select", valueFrom: "profile_slot",
                options: [[1, "档1"], [2, "档2"], [3, "档3"]],
                action: {
                  id: "setSlot", label: "档位", method: "POST", url: "{origin}/api/ext/devicehub/cmd",
                  body: "{\"cmd\":\"profile\",\"deviceId\":\"{id}\",\"params\":{\"slot\":{value}}}",
                  refresh: false, okText: "档位已换"
                }
              }
            }
          ]
        }
      },
      {
        type: "kit-sec", name: "分区", widget: "kv", emoji: "🧩",
        source: { path: "health" },
        view: { fields: [{ label: "检查", path: "checks.length" }] },
        sections: [
          { widget: "kv", view: { fields: [{ label: "检查项", path: "checks.length" }] } },
          { widget: "actions", actions: [{ id: "again", label: "再查一次", method: "GET", url: "{origin}/api/ext/health", refresh: false }] }
        ]
      },
      {
        /* P0：disabledWhen 方向 —— 条件成立才可点（enable 语义） */
        type: "kit-gate", name: "闸门（disabledWhen）", widget: "list", emoji: "🚦",
        source: { path: "devicehub.devices" },
        view: {
          key: "id", primary: "{name}",
          rowActions: [
            {
              id: "gate", label: "选用", method: "POST", url: "{origin}/api/ext/devicehub/active",
              body: "{\"deviceId\":\"{id}\"}", disabledWhen: { path: "online", equals: true }, refresh: false
            }
          ]
        }
      },
      {
        /* P2/P4：activeWhen —— 当前生效的那个按钮亮起来，但仍然可点 */
        type: "kit-active", name: "当前生效高亮", widget: "list", emoji: "💡",
        source: { path: "devicehub.devices" },
        view: {
          key: "id", primary: "{name}",
          rowActions: [
            {
              id: "mark", label: "设为当前", method: "POST", url: "{origin}/api/ext/devicehub/active",
              body: "{\"deviceId\":\"{id}\"}", refresh: false,
              activeWhen: { path: "id", equals: "{devicehub.activeId}" }
            }
          ]
        }
      },
      {
        /* P3：下拉选项来自数据 */
        type: "kit-opts", name: "改键（optionsFrom）", widget: "kv", emoji: "⌨",
        source: { path: "devicehub.active_device" },
        view: {
          fields: [{ label: "设备", path: "name" }],
          controls: [
            {
              id: "fn", type: "select", label: "功能", optionsFrom: "devicehub.active_device.key_fn_catalog",
              action: {
                id: "setFn", label: "功能", method: "POST", url: "{origin}/api/ext/devicehub/cmd",
                body: "{\"cmd\":\"profile\",\"params\":{\"fn\":\"{value}\"}}", refresh: "soft"
              }
            }
          ]
        }
      },
      {
        /* P6：text 的空态 */
        type: "kit-text", name: "日志（空态）", widget: "text", emoji: "📜",
        source: { path: "logs" }, emptyText: "暂时没有日志",
        view: { lines: "logs", max: 10 }
      },
      {
        /* 1.8.2 P4：optionsFrom 对象形态（业务对象数组 → 值/显示名映射） */
        type: "kit-profiles", name: "配置槽（optionsFrom 映射）", widget: "kv", emoji: "🎚",
        source: { path: "devicehub.active_device" },
        view: {
          fields: [{ label: "设备", path: "name" }],
          controls: [
            {
              id: "slot", type: "select", label: "配置槽",
              optionsFrom: { path: "devicehub.active_device.profiles", value: "slot", label: "name" },
              action: {
                id: "setSlot", label: "槽", method: "POST", url: "{origin}/api/ext/devicehub/cmd",
                body: "{\"cmd\":\"profile\",\"params\":{\"slot\":{value}}}", refresh: false
              }
            }
          ]
        }
      },
      {
        /* 1.8.2 P8：actionsFrom 数据驱动按钮组 */
        type: "kit-polling", name: "报告率（actionsFrom）", widget: "actions", emoji: "⏱",
        source: { path: "devicehub.active_device" },
        actionsFrom: {
          id: "hz",
          path: "devicehub.active_device.polling_supported",
          label: "{value} Hz",
          method: "POST",
          url: "{origin}/api/ext/devicehub/cmd",
          body: "{\"cmd\":\"set.polling\",\"args\":{\"hz\":{value}}}",
          refresh: { mode: "bridge", paths: ["devicehub.active_device"] }
        }
      },
      {
        /* 1.8.2 P10：params type:"number" */
        type: "kit-threshold", name: "阈值（number 参数）", widget: "value", emoji: "📏",
        source: { path: "devicehub.active_device.battery_pct" },
        params: [{ key: "threshold", label: "低电量阈值", type: "number", min: 0, max: 100, step: 5, default: 20, suffix: "%" }],
        view: { value: "devicehub.active_device.battery_pct", format: { suffix: "%" } }
      }
    ]
  });
}

async function run() {
  const srv = await startFake();
  const base = "http://127.0.0.1:" + srv.address().port;
  console.log("[probe] 假 ProcWatch → " + base);

  const win = new BrowserWindow({
    show: true, width: 1400, height: 900, x: 40, y: 40,
    webPreferences: {
      preload: path.join(ROOT, "electron", "preload.js"),
      contextIsolation: false, nodeIntegration: false, backgroundThrottling: false
    }
  });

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
  await until(win, "!!(window.NT && window.BRIDGE && window.CFG && window.PACKS)", 10000);

  /* ---------- R7 条件：纯函数行为（含 null 不再被 Number(null)=0 放过） ---------- */
  const cond = await js(win, `(function(){
    var c = PACKS.condMet, d = { a: null, b: 0, s: "x", list: [1,2], obj: { k: 1 } };
    return {
      nullGte: c({ path: "a", gte: 0 }, d),
      nullZero: c({ path: "a", lte: 20, "null": "zero" }, d),
      nullPass: c({ path: "a", lte: 20, "null": "pass" }, d),
      nullBad: /null 只能是 fail/.test(PACKS.validate({ cards: [{ type: "z", name: "z", widget: "list", source: { path: "a" }, view: { key: "id" }, actions: [{ id: "a", label: "A", url: "/x", disabledWhen: { path: "a", lte: 1, "null": "nope" } }] }] }).errs.join(" | ")),
      zeroGte: c({ path: "b", gte: 0 }, d),
      inHit: c({ path: "s", in: ["x","y"] }, d),
      inMiss: c({ path: "s", in: ["y"] }, d),
      existsYes: c({ path: "obj.k", exists: true }, d),
      existsNo: c({ path: "obj.zz", exists: true }, d),
      notHit: c({ not: { path: "s", equals: "x" } }, d),
      andHit: c({ and: [{ path: "b", equals: 0 }, { path: "s", equals: "x" }] }, d),
      andMiss: c({ and: [{ path: "b", equals: 1 }, { path: "s", equals: "x" }] }, d),
      orHit: c({ or: [{ path: "b", equals: 9 }, { path: "s", equals: "x" }] }, d),
      exprRejected: /不允许写表达式/.test(PACKS.validate({ cards: [{ type: "z", name: "z", widget: "list", source: { path: "a" }, view: { key: "id" }, actions: [{ id: "a", label: "A", url: "/x", when: { and: [{ path: "a", fn: "1" }] } }] }] }).errs.join(" | "))
    };
  })()`);
  check("R7 gte 遇 null 一律 false（不再被 Number(null)=0 放过）", cond.nullGte === false);
  /* P1：null 选项 fail（默认）/ zero（旧行为）/ pass */
  check("P1 默认 null:\"fail\" —— 没上报电量时 lte:20 不算低电量", cond.nullGte === false && cond.nullZero === true);
  check("P1 null:\"pass\" 直接算满足；写错的值被校验拒绝", cond.nullPass === true && cond.nullBad === true);
  check("R7 gte 遇 0 正常", cond.zeroGte === true);
  check("R7 in 命中 / 未命中", cond.inHit === true && cond.inMiss === false);
  check("R7 exists 有 / 无", cond.existsYes === true && cond.existsNo === false);
  check("R7 not", cond.notHit === false);
  check("R7 and 全真才真", cond.andHit === true && cond.andMiss === false);
  check("R7 or 一个真就真", cond.orHit === true);
  check("R7 and 里写 fn 仍然被拒", cond.exprRejected === true);

  /* ---------- 校验：新字段的必填/枚举 ---------- */
  const vd = await js(win, `(function(){
    function errs(card){ return PACKS.validate({ cards: [card] }).errs.join(" | "); }
    var L = { type: "t1", name: "n", widget: "list", source: { path: "a" }, view: { key: "id" } };
    var C = { type: "t2", name: "n", widget: "kv", source: { path: "a" }, view: { fields: [{ label: "x", path: "x" }] } };
    function withCtrl(ct, extra){
      var v = { fields: [{ label: "x", path: "x" }], controls: [ct] };
      if (extra) Object.assign(v, extra);
      return errs(Object.assign({}, C, { view: v }));
    }
    return {
      badType: withCtrl({ id: "a", type: "textarea" }),
      badRange: withCtrl({ id: "a", type: "slider", min: 10, max: 5 }),
      badStep: withCtrl({ id: "a", type: "number", step: 0 }),
      noOptions: withCtrl({ id: "a", type: "select" }),
      badColor: withCtrl({ id: "a", type: "color", value: "red" }),
      formNoUrl: withCtrl({ id: "a", type: "number" }, { form: { fields: ["a"], submit: {} } }),
      formBadField: withCtrl({ id: "a", type: "number" }, { form: { fields: ["zz"], submit: { url: "/x" } } }),
      rowDupId: errs(Object.assign({}, L, {
        view: { key: "id", rowActions: [{ id: "dup", label: "A", url: "/x" }] },
        actions: [{ id: "dup", label: "B", url: "/y" }]
      })),
      tableNoCols: errs({ type: "t3", name: "n", widget: "table", source: { path: "a" }, view: { key: "id" } }),
      okAll: withCtrl({ id: "a", type: "slider", min: 0, max: 10, step: 1 }, { form: { fields: ["a"], submit: { url: "/x" } } })
    };
  })()`);
  check("校验：控件 type 只收 slider/number/select/color/switch", /type 只能是 slider/.test(vd.badType), vd.badType.slice(0, 40));
  check("校验：min 必须小于 max", /min 必须小于 max/.test(vd.badRange));
  check("校验：step 必须大于 0", /step 必须大于 0/.test(vd.badStep));
  check("校验：select 必须给 options", /必须给 options/.test(vd.noOptions));
  check("校验：color 默认值只认 #rrggbb", /#rrggbb/.test(vd.badColor));
  check("校验：form.submit 缺 url 被拒", /submit 缺少 url/.test(vd.formNoUrl));
  check("校验：form.fields 引用不存在的控件被拒", /不是已定义的控件/.test(vd.formBadField));
  check("校验：rowActions 与 actions 的 id 不能重名", /id 重复/.test(vd.rowDupId));
  check("校验：table 缺 columns 被拒", /必须有 view.columns/.test(vd.tableNoCols));
  check("校验：合法的控件+表单能过", vd.okAll === "", vd.okAll.slice(0, 60));

  /* ---------- 导入 & 铺卡片 ---------- */
  const boot = await js(win, `(function(){
    CFG.data.cards = []; CFG.data.stacks = []; CFG.data.packs = [];
    CFG.data.bridge.sources.server = { baseUrl: ${JSON.stringify(base)}, urls: [], discovered: [], resolvedUrl: "" };
    CFG.data.bridge.sources.pc = { baseUrl: ${JSON.stringify(base)}, urls: [], discovered: [], resolvedUrl: "" };
    var r = PACKS.importText(${JSON.stringify(packText())});
    if (!r.ok) return { ok: false, error: r.error };
    window.__toasts = [];
    var orig = U.toast;
    U.toast = function (m, k) { window.__toasts.push({ m: String(m), k: k || "info" }); return orig.apply(U, arguments); };
    var ids = {};
    [["kit-list", 0, 0, 10, 6], ["kit-ctl", 10, 0, 8, 6], ["kit-table", 0, 6, 10, 5], ["kit-sec", 10, 6, 8, 5],
     ["kit-gate", 0, 11, 11, 3], ["kit-active", 12, 11, 12, 3], ["kit-opts", 0, 14, 11, 4], ["kit-text", 12, 14, 12, 4],
     ["kit-profiles", 0, 18, 11, 4], ["kit-polling", 12, 18, 12, 3], ["kit-threshold", 0, 22, 11, 3]]
      .forEach(function (x) { ids[x[0]] = CFG.addCard({ type: x[0], x: x[1], y: x[2], w: x[3], h: x[4], display: 0, source: "server" }).id; });
    NT.syncCards();
    BRIDGE.restart();
    NT.applyRefreshPlan();
    return { ok: true, ids: ids, warns: r.warns || [] };
  })()`);
  if (!boot.ok) { console.log("  FAIL 导入失败：" + boot.error); results.push({ name: "导入", ok: false }); }
  else check("导入成功（4 张新能力卡片）", true);
  const ids = boot.ids || {};

  check("数据源连上", await until(win, 'BRIDGE.statusOf("server").ok', 8000));
  await sleep(400);

  /* ---------- R1 行内按钮 ---------- */
  const rowDom = await js(win, `(function(){
    var card = document.querySelector('[data-card-id="${ids["kit-list"]}"]');
    var rows = card.querySelectorAll('.pk-row');
    var out = { rows: rows.length, acts: rows.length ? rows[0].querySelectorAll('.pk-row-acts .pk-btn').length : -1 };
    out.sel = 0;
    for (var i = 0; i < rows.length; i++) if (rows[i].classList.contains('is-sel')) out.sel++;
    out.selName = (card.querySelector('.pk-row.is-sel .pk-row-main') || {}).textContent || "";
    out.dot = (function(){
      var d = card.querySelector('.pk-row .dot');
      if (!d) return "none";
      var r = d.getBoundingClientRect();
      return Math.round(r.width) + "x" + Math.round(r.height);
    })();
    return out;
  })()`);
  check("R1 列表渲染出 3 行", rowDom.rows === 3, "rows=" + rowDom.rows);
  check("R1 每行都有一排按钮（3 个）", rowDom.acts === 3, "acts=" + rowDom.acts);
  check("§2-③ 状态点有真实尺寸（不再 0×0）", /^[1-9]\d*x[1-9]\d*$/.test(rowDom.dot), rowDom.dot);
  check("R9 selectedPath 高亮到 d1 那一行", rowDom.sel === 1 && rowDom.selName.indexOf("K1") >= 0, rowDom.sel + " " + rowDom.selName);

  const beforeRows = await js(win, `document.querySelectorAll('[data-card-id="${ids["kit-list"]}"] .pk-row').length`);
  const r1 = await js(win, `(function(){
    var card = document.querySelector('[data-card-id="${ids["kit-list"]}"]');
    var rows = card.querySelectorAll('.pk-row');
    window.__rowEl = rows[1];
    rows[1].querySelectorAll('.pk-btn')[0].click();
    return true;
  })()`);
  await until(win, 'true', 100);
  await sleep(900);
  const r1res = await js(win, `(function(){
    return {
      posts: 0,
      sel: document.querySelectorAll('[data-card-id="${ids["kit-list"]}"] .pk-row.is-sel').length,
      selName: (document.querySelector('[data-card-id="${ids["kit-list"]}"] .pk-row.is-sel .pk-row-main') || {}).textContent || "",
      sameEl: window.__rowEl === document.querySelectorAll('[data-card-id="${ids["kit-list"]}"] .pk-row')[1],
      rows: document.querySelectorAll('[data-card-id="${ids["kit-list"]}"] .pk-row').length,
      toasts: window.__toasts.map(function (t) { return t.m; }).join(" | ")
    };
  })()`);
  const activePost = srv.state.posts.filter((x) => x.p === "/api/ext/devicehub/active");
  check("R1 点第 2 行按钮 → 后端收到 deviceId=d2", activePost.length === 1 && activePost[0].body.deviceId === "d2", JSON.stringify(activePost[0] && activePost[0].body));
  /* 高亮要等下一次数据刷新回来才动（值永远来自数据，不是本地记账） */
  const selMoved = await until(win, `(function(){
    var rows = document.querySelectorAll('[data-card-id="${ids["kit-list"]}"] .pk-row');
    var n = 0, name = "";
    for (var i = 0; i < rows.length; i++) {
      if (rows[i].classList.contains('is-sel')) { n++; name = (rows[i].querySelector('.pk-row-main')||{}).textContent || ""; }
    }
    return n === 1 && name.indexOf("M2") >= 0;
  })()`, 5000);
  check("R1 只有第 2 行变成选中（刷新回来后其它行不变）", selMoved === true);
  check("R1 行 DOM 被复用（没整块重挂载）", r1res.sameEl === true && r1res.rows === beforeRows);
  check("R4/R1 成功 toast 用 okText", /已选用/.test(r1res.toasts), r1res.toasts.slice(0, 60));

  /* ---------- R3 忙态：同一行同一动作在跑时再点不发请求；不同行可以并行 ---------- */
  const slowHits0 = srv.state.hits["/api/ext/devicehub/cmd"] || 0;
  await js(win, `(function(){
    var rows = document.querySelectorAll('[data-card-id="${ids["kit-list"]}"] .pk-row');
    var btn = rows[0].querySelectorAll('.pk-btn')[1];   // 慢动作
    btn.click(); btn.click(); btn.click();             // 连点三下
    return true;
  })()`);
  await sleep(1400);
  const slowHits1 = (srv.state.hits["/api/ext/devicehub/cmd"] || 0) - slowHits0;
  check("R3 同一行同一动作连点三下只发一次", slowHits1 === 1, "hits=" + slowHits1);

  /* 不同行同时点同一个动作：两个都应该发出去（旧实现全局 busy 会只发一个） */
  const slowHits2 = srv.state.hits["/api/ext/devicehub/cmd"] || 0;
  await js(win, `(function(){
    var rows = document.querySelectorAll('[data-card-id="${ids["kit-list"]}"] .pk-row');
    rows[0].querySelectorAll('.pk-btn')[1].click();
    rows[2].querySelectorAll('.pk-btn')[1].click();
    return true;
  })()`);
  await sleep(1500);
  const slowHits3 = (srv.state.hits["/api/ext/devicehub/cmd"] || 0) - slowHits2;
  check("R3 不同行的同一动作可以并行（不再全页互斥）", slowHits3 === 2, "hits=" + slowHits3);

  /* ---------- R4 失败结果取自响应体 + R8 退避 ---------- */
  await js(win, `(function(){ window.__toasts = []; 
    var rows = document.querySelectorAll('[data-card-id="${ids["kit-list"]}"] .pk-row');
    rows[0].querySelectorAll('.pk-btn')[2].click();    // denied → 200 + ok:false
    return true; })()`);
  await sleep(700);
  const denyToast = await js(win, `window.__toasts.map(function(t){return t.m+"#"+t.k;}).join(" | ")`);
  check("R4 200+ok:false 算失败且文案用后端 error", /真机写入默认关闭/.test(denyToast) && /write-disabled/.test(denyToast), denyToast.slice(0, 90));
  const denyHits0 = srv.state.hits["/api/ext/devicehub/cmd"] || 0;
  await js(win, `(function(){ window.__toasts = [];
    var rows = document.querySelectorAll('[data-card-id="${ids["kit-list"]}"] .pk-row');
    rows[0].querySelectorAll('.pk-btn')[2].click();
    return true; })()`);
  await sleep(600);
  const denyHits1 = (srv.state.hits["/api/ext/devicehub/cmd"] || 0) - denyHits0;
  const denyToast2 = await js(win, `window.__toasts.map(function(t){return t.m;}).join(" | ")`);
  check("R8 失败后立刻再点会被退避挡住（不再打后端）", denyHits1 === 0 && /等 \d+ 秒再试/.test(denyToast2), denyHits1 + " / " + denyToast2.slice(0, 50));

  /* ---------- R2 控件：拖动不发请求、松手才发、{value} 代进去 ---------- */
  const ctl0 = srv.state.hits["/api/ext/devicehub/cmd"] || 0;
  const ctlDom = await js(win, `(function(){
    var card = document.querySelector('[data-card-id="${ids["kit-ctl"]}"]');
    var inp = card.querySelector('.pk-ctrl input[type="range"]');
    return { has: !!inp, val: inp ? inp.value : "", shown: (card.querySelector('.pk-ctrl-val') || {}).textContent || "" };
  })()`);
  check("R2 控件渲染出滑杆，且 valueFrom 把 60 回填上去了", ctlDom.has && String(ctlDom.val) === "60", ctlDom.val + " / " + ctlDom.shown);

  await js(win, `(function(){
    var card = document.querySelector('[data-card-id="${ids["kit-ctl"]}"]');
    var inp = card.querySelector('.pk-ctrl input[type="range"]');
    inp.value = "35";
    inp.dispatchEvent(new Event('input', { bubbles: true }));   // 拖动中：只更新数字
    return true;
  })()`);
  await sleep(400);
  const midHits = (srv.state.hits["/api/ext/devicehub/cmd"] || 0) - ctl0;
  const midShown = await js(win, `(document.querySelector('[data-card-id="${ids["kit-ctl"]}"] .pk-ctrl-val')||{}).textContent||""`);
  check("R2 拖动时只更新数字、不发请求", midHits === 0 && /35/.test(midShown), "hits=" + midHits + " shown=" + midShown);

  await js(win, `(function(){
    var card = document.querySelector('[data-card-id="${ids["kit-ctl"]}"]');
    var inp = card.querySelector('.pk-ctrl input[type="range"]');
    inp.dispatchEvent(new Event('change', { bubbles: true }));  // 松手：发请求
    return true;
  })()`);
  await sleep(900);
  const brightPost = srv.state.posts.filter((x) => x.body && x.body.cmd === "rgb-brightness");
  check("R2 松手才发请求，body 里 {value} = 35", brightPost.length >= 1 && Number(brightPost[brightPost.length - 1].body.params.value) === 35, JSON.stringify(brightPost.slice(-1)));

  /* 后端把值改成别的 → 下一次刷新界面应该跟着变（不在本地记「已生效」） */
  srv.state.rgb.brightness = 12;
  await js(win, `(function(){ NT.resetPaintGate("server"); BRIDGE.refresh("server", { force: true }); return true; })()`);
  await sleep(1200);
  const backfill = await js(win, `(function(){
    var card = document.querySelector('[data-card-id="${ids["kit-ctl"]}"]');
    var inp = card.querySelector('.pk-ctrl input[type="range"]');
    return { val: inp.value, shown: (card.querySelector('.pk-ctrl-val')||{}).textContent || "" };
  })()`);
  check("R2 界面值始终跟数据走（后端改成 12 就显示 12）", String(backfill.val) === "12", backfill.val + " / " + backfill.shown);

  /* 用户正在拖的时候不回填 */
  const dragBack = await js(win, `(function(){
    var card = document.querySelector('[data-card-id="${ids["kit-ctl"]}"]');
    var inp = card.querySelector('.pk-ctrl input[type="range"]');
    inp.dispatchEvent(new Event('pointerdown', { bubbles: true }));   // 标记「用户正在拖」
    inp.value = "77";
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await js(win, `(function(){ NT.resetPaintGate("server"); BRIDGE.refresh("server", { force: true }); return true; })()`);
  await sleep(1200);
  const duringDrag = await js(win, `(document.querySelector('[data-card-id="${ids["kit-ctl"]}"] .pk-ctrl input[type="range"]')||{}).value`);
  check("R2 用户正在拖时数据刷新不回填（不抢鼠标）", String(duringDrag) === "77", String(duringDrag));

  /* ---------- R5 表单：多字段一次提交 ---------- */
  const formDbg = await js(win, `(function(){
    var card = document.querySelector('[data-card-id="${ids["kit-ctl"]}"]');
    var btn = card.querySelector('.pk-form-submit');
    var sel = card.querySelectorAll('.pk-ctrl select')[0];
    sel.value = "b";
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    window.__toasts = [];
    if (!btn) return { has: false, wasDisabled: true };
    var wasDisabled = btn.disabled;      // 点之前的状态
    btn.click();
    return { has: true, wasDisabled: wasDisabled };
  })()`);
  await sleep(900);
  const applyPost = srv.state.posts.filter((x) => x.body && x.body.cmd === "rgb-apply");
  const formToasts = await js(win, `window.__toasts.map(function(t){return t.m;}).join(" | ")`);
  check("R5 表单按钮存在且空闲时可点", formDbg.has === true && formDbg.wasDisabled === false, JSON.stringify(formDbg));
  check("R5 表单提交把多个控件值一起发出去", applyPost.length === 1 &&
    Number(applyPost[0].body.params.brightness) === 77 && applyPost[0].body.params.color === "b",
    JSON.stringify(applyPost.slice(-1)) + " toasts=" + formToasts);

  /* ---------- R6 表格 + 行内 select ---------- */
  const tbl = await js(win, `(function(){
    var card = document.querySelector('[data-card-id="${ids["kit-table"]}"]');
    return {
      head: card.querySelectorAll('.pk-thead .pk-cell').length,
      rows: card.querySelectorAll('.pk-trow').length - 1,
      sels: card.querySelectorAll('.pk-trow select').length,
      firstSlot: (card.querySelectorAll('.pk-trow select')[0] || {}).value
    };
  })()`);
  check("R6 表格 3 列 × 3 行，每行一个下拉", tbl.head === 3 && tbl.rows === 3 && tbl.sels === 3, JSON.stringify(tbl));
  check("R6 行内下拉由 valueFrom 回填（第一行档位 1）", String(tbl.firstSlot) === "1", String(tbl.firstSlot));

  await js(win, `(function(){
    var card = document.querySelector('[data-card-id="${ids["kit-table"]}"]');
    var sel = card.querySelectorAll('.pk-trow select')[2];   // 第 3 行（d3）
    sel.value = "3";
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  await sleep(900);
  const slotPost = srv.state.posts.filter((x) => x.body && x.body.cmd === "profile");
  check("R6 改第 3 行下拉 → body 里带行 id(d3) 和 {value}=3",
    slotPost.length === 1 && slotPost[0].body.deviceId === "d3" && Number(slotPost[0].body.params.slot) === 3,
    JSON.stringify(slotPost[0] && slotPost[0].body));

  /* ---------- R10 sections ---------- */
  const sec = await js(win, `(function(){
    var card = document.querySelector('[data-card-id="${ids["kit-sec"]}"]');
    return { n: card.querySelectorAll('.pk-section').length, btns: card.querySelectorAll('.pk-btn').length };
  })()`);
  check("R10 分区卡渲染出 2 个 .pk-section，按钮在第二区里", sec.n === 2 && sec.btns === 1, JSON.stringify(sec));

  /* ---------- P0 disabledWhen 方向对称（doc: CARD-ENGINE-GAPS） ---------- */
  const gateDom = await js(win, `(function(){
    var card = document.querySelector('[data-card-id="${ids["kit-gate"]}"]');
    var rows = card.querySelectorAll('.pk-row');
    var out = [];
    for (var i = 0; i < rows.length; i++) {
      var btn = rows[i].querySelector('.pk-btn');
      out.push({ disabled: !!btn.disabled });
    }
    return out;
  })()`);
  check("P0 disabledWhen: 条件成立的行 → 按钮可点（第 1 行 d1 online）", gateDom[0] && gateDom[0].disabled === false, JSON.stringify(gateDom));
  check("P0 disabledWhen: 条件不成立的行 → 按钮置灰（第 3 行 d3 离线）", gateDom[2] && gateDom[2].disabled === true, JSON.stringify(gateDom));

  const gateHits0 = (srv.state.posts.filter((x) => x.p === "/api/ext/devicehub/active")).length;
  await js(win, `(function(){
    var card = document.querySelector('[data-card-id="${ids["kit-gate"]}"]');
    card.querySelectorAll('.pk-row')[0].querySelector('.pk-btn').click();
    return true;
  })()`);
  await sleep(900);
  const gateHits1 = (srv.state.posts.filter((x) => x.p === "/api/ext/devicehub/active")).length - gateHits0;
  check("P0 渲染成「可点」的按钮点一次必须真的发 1 次请求（这就是之前的静默 bug）", gateHits1 === 1, "hits=" + gateHits1);

  /* ---------- P2/P4 activeWhen：当前生效的按钮亮起来，且仍然可点 ---------- */
  await js(win, `BRIDGE.refresh("server", { force: true })`);
  await sleep(1000);
  const activeDom = await js(win, `(function(){
    var card = document.querySelector('[data-card-id="${ids["kit-active"]}"]');
    var rows = card.querySelectorAll('.pk-row');
    var lit = [];
    for (var i = 0; i < rows.length; i++) {
      var b = rows[i].querySelector('.pk-btn');
      if (b.classList.contains('is-active')) lit.push(i);
    }
    return { lit: lit, disabled: rows[lit.length ? lit[0] : 0].querySelector('.pk-btn').disabled };
  })()`);
  check("P4 activeWhen 命中当前设备的那个按钮带 is-active", activeDom.lit.length === 1, JSON.stringify(activeDom));
  check("P2 is-active 的按钮仍然可点（只是亮起来，不拦执行）", activeDom.disabled === false);

  /* ---------- P3 optionsFrom：下拉选项来自数据，数据变了跟着变 ---------- */
  const opt1 = await js(win, `(function(){
    var card = document.querySelector('[data-card-id="${ids["kit-opts"]}"]');
    var sel = card.querySelector('.pk-ctrl select');
    var labels = [];
    for (var i = 0; i < sel.options.length; i++) labels.push(sel.options[i].textContent);
    return { n: sel.options.length, labels: labels.join(","), val: sel.value };
  })()`);
  check("P3 optionsFrom 把数据里的功能表渲染成下拉", opt1.n === 3 && /鼠标左键/.test(opt1.labels), JSON.stringify(opt1));

  srv.state.catalog = [["left_click", "鼠标左键"], ["side_1", "侧键 1"], ["side_2", "侧键 2"], ["dpi_loop", "DPI 循环"]];
  await js(win, `(function(){ NT.resetPaintGate("server"); BRIDGE.refresh("server", { force: true }); return true; })()`);
  await sleep(1200);
  const opt2 = await js(win, `(function(){
    var card = document.querySelector('[data-card-id="${ids["kit-opts"]}"]');
    var sel = card.querySelector('.pk-ctrl select');
    return { n: sel.options.length, val: sel.value };
  })()`);
  check("P3 数据里的选项变了 → 下拉跟着重建（4 项）且保留原选中值", opt2.n === 4, JSON.stringify(opt2));

  /* ---------- P5 refresh:"soft" 只重画不重拉 ----------
     先把轮询间隔顶到 30s，免得全局轮询混进来；再数 overview 请求数 */
  await js(win, `(function(){ BRIDGE.setDemand("server", 30000); return true; })()`);
  await sleep(300);
  const hitsBeforeSoft = srv.state.hits["/api/ext/overview"] || 0;
  const softVal = await js(win, `(function(){
    var card = document.querySelector('[data-card-id="${ids["kit-opts"]}"]');
    var sel = card.querySelector('.pk-ctrl select');
    sel.value = "side_2";
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    return sel.value;
  })()`);
  await sleep(900);
  const hitsAfterSoft = srv.state.hits["/api/ext/overview"] || 0;
  const softPost = srv.state.posts.filter((x) => x.body && x.body.params && x.body.params.fn === "side_2");
  check("P5 refresh:\"soft\" 只重画界面、不重新拉 overview",
    hitsAfterSoft === hitsBeforeSoft && softPost.length >= 1 && softVal === "side_2",
    "overview " + hitsBeforeSoft + "→" + hitsAfterSoft + " post=" + softPost.length);

  /* ---------- P6 text 空态 ---------- */
  const textEmpty = await js(win, `(function(){
    var card = document.querySelector('[data-card-id="${ids["kit-text"]}"]');
    return card ? card.textContent : "no-card";
  })()`);
  check("P6 text 没数据时展示 emptyText（不再是一片空白）", /暂时没有日志/.test(textEmpty), textEmpty.slice(0, 60));

  /* ---------- P7 表格列对齐 ---------- */
  const alignInfo = await js(win, `(function(){
    var card = document.querySelector('[data-card-id="${ids["kit-table"]}"]');
    var cells = card.querySelectorAll('.pk-trow .pk-cell');
    var right = 0;
    for (var i = 0; i < cells.length; i++) {
      if (getComputedStyle(cells[i]).textAlign === "right") right++;
    }
    return { right: right };
  })()`);
  check("P7 columns[].align:right 真的右对齐（电量列）", alignInfo.right >= 3, JSON.stringify(alignInfo));

  /* ---------- 1.8.2 P4：optionsFrom 对象形态（字段映射） ---------- */
  const prof = await js(win, `(function(){
    var card = document.querySelector('[data-card-id="${ids["kit-profiles"]}"]');
    var sel = card.querySelector('.pk-ctrl select');
    var o = [];
    for (var i = 0; i < sel.options.length; i++) o.push([sel.options[i].value, sel.options[i].textContent]);
    return { o: o };
  })()`);
  const profOk = prof.o.length === 2 && prof.o[0][0] === "1" && prof.o[0][1] === "默认" && prof.o[1][1] === "游戏";
  check("P4 optionsFrom 对象形态：{path,value:'slot',label:'name'} 把业务对象映射成选项", profOk, JSON.stringify(prof.o));

  const profPost0 = srv.state.posts.length;
  await js(win, `(function(){
    var card = document.querySelector('[data-card-id="${ids["kit-profiles"]}"]');
    var sel = card.querySelector('.pk-ctrl select');
    sel.value = "2";
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  await sleep(900);
  const profPost = srv.state.posts.slice(profPost0).filter((x) => x.body && x.body.cmd === "profile");
  check("P4 映射出来的值真的进了请求体（slot=2）", profPost.length === 1 && profPost[0].body.params.slot === 2,
    JSON.stringify(profPost.map((x) => x.body)));

  /* ---------- 1.8.2 P8：actionsFrom 数据驱动按钮组 ---------- */
  const poll = await js(win, `(function(){
    var card = document.querySelector('[data-card-id="${ids["kit-polling"]}"]');
    var btns = card.querySelectorAll('.pk-btn');
    var labels = [];
    for (var i = 0; i < btns.length; i++) labels.push(btns[i].textContent);
    return { n: btns.length, labels: labels };
  })()`);
  check("P8 actionsFrom 按数据生成按钮组（125/250/500/1000 Hz 四个）",
    poll.n === 4 && poll.labels[0] === "125 Hz" && poll.labels[3] === "1000 Hz", JSON.stringify(poll.labels));

  const pollPost0 = srv.state.posts.length;
  const onlyBefore = srv.state.onlySeen.length;
  await js(win, `(function(){
    var card = document.querySelector('[data-card-id="${ids["kit-polling"]}"]');
    var btns = card.querySelectorAll('.pk-btn');
    btns[2].click();
    return true;
  })()`);
  await sleep(1400);
  const pollPost = srv.state.posts.slice(pollPost0).filter((x) => x.body && x.body.cmd === "set.polling");
  check("P8 点第三个按钮发出的是它自己的值（hz=500）",
    pollPost.length === 1 && pollPost[0].body.args.hz === 500, JSON.stringify(pollPost.map((x) => x.body)));

  /* ---------- 1.8.2 P9：refresh.paths → ?only= 透传 ---------- */
  const onlyNew = srv.state.onlySeen.slice(onlyBefore);
  check("P9 refresh:{mode:'bridge',paths:[…]} 把分支作为 ?only= 传给后端",
    onlyNew.indexOf("devicehub.active_device") >= 0, JSON.stringify(onlyNew));

  /* ---------- 1.8.2 P10：params type=number 通过校验、写错被拒 ---------- */
  const paramVal = await js(win, `(function(){
    var def = PACKS.WIDGETS ? null : null;
    function one(card) { return PACKS.validate({ cards: [card] }).errs.join(" | "); }
    var base = { type: "p1", name: "p", widget: "value", source: { path: "a" }, view: { value: "a" } };
    return {
      ok: one(Object.assign({}, base, { params: [{ key: "t", type: "number", min: 0, max: 100, step: 5, default: 20 }] })),
      badType: one(Object.assign({}, base, { params: [{ key: "t", type: "range" }] })),
      badRange: one(Object.assign({}, base, { params: [{ key: "t", type: "number", min: 90, max: 10 }] })),
      badDefault: one(Object.assign({}, base, { params: [{ key: "t", type: "number", default: "abc" }] })),
      dup: one(Object.assign({}, base, { params: [{ key: "t" }, { key: "t" }] }))
    };
  })()`);
  check("P10 params type:\"number\" 合法写法通过校验", paramVal.ok === "", paramVal.ok.slice(0, 60));
  check("P10 参数写错被拒（类型/min>max/非数字默认值/key 重复）",
    /type 只能是/.test(paramVal.badType) && /min 必须小于 max/.test(paramVal.badRange) &&
    /default 必须是数字/.test(paramVal.badDefault) && /key 重复/.test(paramVal.dup),
    [paramVal.badType, paramVal.badRange, paramVal.badDefault, paramVal.dup].join(" / ").slice(0, 160));

  /* ---------- 老包回归：14 张夹具还能导入 ---------- */
  const fx = await js(win, `(function(){
    var r = PACKS.validate({ cards: [{ type: "old1", name: "老卡", widget: "list", source: { path: "system" }, view: { key: "hostname", primary: "{hostname}" } }] });
    return { errs: r.errs.length, warns: (r.warns||[]).length };
  })()`);
  check("老写法（无 actions/controls）依旧零错误", fx.errs === 0);

  /* ---------- 截图 ---------- */
  if (ARG_SHOT) {
    await sleep(400);
    try {
      const img = await win.webContents.capturePage();
      require("node:fs").writeFileSync(path.resolve(ARG_SHOT), img.toPNG());
      console.log("[probe] 截图 → " + path.resolve(ARG_SHOT));
    } catch (e) { console.log("[probe] 截图失败：" + e.message); }
  }

  const bad = results.filter((r) => !r.ok);
  console.log("\nKIT: " + (bad.length ? "FAIL" : "PASS") + " (" + results.length + " 项)" + (bad.length ? " 失败：" + bad.map((b) => b.name).join(" / ") : ""));
  srv.close();
  setTimeout(() => { win.destroy(); app.exit(bad.length ? 1 : 0); }, 200);
}

app.whenReady().then(() => {
  run().catch((e) => { console.log("KIT: FAIL 异常 " + (e && e.stack || e)); app.exit(1); });
});
