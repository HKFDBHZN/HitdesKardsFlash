/* check-pack.js —— 不打开界面，直接校验卡片包 JSON 是否合法
 * ==================================================================
 * 为什么需要它：卡片包的规则（widget 白名单、动作同源、条件语法……）全都在页面里
 * 的 PACKS.validate 里。写卡的人不想每次都开主程序点「导入」试错，用这个就行：
 *
 *   语法：electron tools/check-pack.js <文件.json> [更多文件...]
 *         electron tools/check-pack.js --stdin        （从剪贴板/管道读）
 *
 *   退出码 0 = 全部通过；1 = 有错；2 = 参数/文件问题。
 *
 * 它起一个不显示的窗口加载真实的 src/newtab.html（真 preload、真 PACKS），
 * 逐个跑 PACKS.validate，把错误原文按「第 N 张卡片：…」打印出来。
 */

"use strict";

const { app, BrowserWindow, ipcMain } = require("electron");
const path = require("node:path");
const fs = require("node:fs");

const ROOT = path.join(__dirname, "..");
const PAGE = path.join(ROOT, "src", "newtab.html");

/* 页面需要的最小 IPC 应答（真 preload 会用到） */
const MEM = {};
ipcMain.handle("app:info", () => ({ version: "1.5.3", isDesktop: true, display: 0, displays: 1, mode: "window", layer: "bottom" }));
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

function readInputs() {
  const args = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  if (process.argv.includes("--stdin")) {
    try {
      const t = fs.readFileSync(0, "utf8");
      return [{ name: "<stdin>", text: t }];
    } catch (e) {
      console.error("读不到标准输入：" + e.message);
      return [];
    }
  }
  const out = [];
  args.forEach((p) => {
    const abs = path.isAbsolute(p) ? p : path.resolve(process.cwd(), p);
    try {
      out.push({ name: abs, text: fs.readFileSync(abs, "utf8") });
    } catch (e) {
      console.error("读不到文件：" + abs + "（" + e.message + "）");
    }
  });
  return out;
}

app.whenReady().then(async () => {
  const inputs = readInputs();
  if (!inputs.length) {
    console.log("用法：electron tools/check-pack.js <卡片包.json> [更多...]");
    console.log("      electron tools/check-pack.js --stdin < 包.json");
    app.exit(2);
    return;
  }

  const win = new BrowserWindow({
    show: false, width: 900, height: 700,
    webPreferences: {
      preload: path.join(ROOT, "electron", "preload.js"),
      contextIsolation: false, nodeIntegration: false, backgroundThrottling: false
    }
  });
  await win.loadFile(PAGE, { query: { mode: "window", topbar: "0", display: "0", displays: "1" } });

  const t0 = Date.now();
  while (Date.now() - t0 < 8000) {
    const ready = await win.webContents.executeJavaScript("!!(window.PACKS && window.CFG)", true).catch(() => false);
    if (ready) break;
    await new Promise((r) => setTimeout(r, 150));
  }

  let bad = 0;
  for (const input of inputs) {
    const r = await win.webContents.executeJavaScript(`(function(){
      var obj;
      try { obj = JSON.parse(${JSON.stringify(input.text)}); }
      catch (e) { return { ok: false, errs: ["JSON 解析失败：" + e.message], cards: 0 }; }
      var v = PACKS.validate(obj);
      var cards = (obj && obj.cards) ? obj.cards.length : 0;
      var widgets = {};
      ((obj && obj.cards) || []).forEach(function (c) { widgets[c.widget || "?"] = 1; });
      return { ok: v.errs.length === 0, errs: v.errs, cards: cards, widgets: Object.keys(widgets), spec: obj.spec || "(没写)" };
    })()`, true);

    const name = input.name === "<stdin>" ? "stdin" : path.basename(input.name);
    if (r.ok) {
      console.log("✓ " + name + "  " + r.cards + " 张卡片 · spec=" + r.spec + " · widget=" + (r.widgets || []).join("/"));
    } else {
      bad++;
      console.log("✗ " + name);
      (r.errs || []).forEach((e) => console.log("    · " + e));
    }
  }

  console.log(bad ? "\n结果：" + bad + " 个文件有错" : "\n结果：全部通过");
  app.exit(bad ? 1 : 0);
});
