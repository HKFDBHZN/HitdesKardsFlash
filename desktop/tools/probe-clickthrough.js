/* probe-clickthrough.js —— 验证「桌面模式窗口该穿透的时候真的穿透」
 *
 * 这条链路以前出过一个真 bug：光标移出窗口时主进程不再推坐标，页面就停在
 * 上一次的状态 —— 如果最后停在卡片上（可交互），那块窗口会一直吃鼠标，
 * 表现是「屏幕上有块地方点不到」。
 *
 * 做法：真的启动一次桌面模式 → 用 SetCursorPos 把系统光标挪来挪去 →
 *       每挪一次就去读我们自己窗口的 WS_EX_TRANSPARENT，
 *       看它是不是跟着「有没有压在卡片上」正确切换。
 *
 * 用法：node tools/probe-clickthrough.js
 * 输出：PASS/FAIL 若干项
 */
"use strict";

const koffi = require("koffi");
const path = require("node:path");
const { spawn, execSync } = require("node:child_process");
const { app } = require("electron");

const ROOT = path.join(__dirname, "..");
const EXE = path.join(ROOT, "node_modules", "electron", "dist", "electron.exe");

const u = koffi.load("user32.dll");
u.func("bool SetProcessDPIAware()")();
const SetCursorPos = u.func("bool SetCursorPos(int x, int y)");
const GetCursorPos = u.func("bool GetCursorPos(_Out_ int32_t *p)");
const RECT = koffi.struct("RECT", { left: "int32_t", top: "int32_t", right: "int32_t", bottom: "int32_t" });
const GetWindowRect = u.func("bool GetWindowRect(intptr_t h, _Out_ RECT *r)");
const GetWindowLongW = u.func("int32_t GetWindowLongW(intptr_t h, int i)");
const IsWindowVisible = u.func("bool IsWindowVisible(intptr_t h)");
const GetWindowThreadProcessId = u.func("uint32_t GetWindowThreadProcessId(intptr_t h, _Out_ uint32_t *pid)");
const EnumWindows = u.func("bool EnumWindows(void *cb, intptr_t l)");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function ourWindows(pidList) {
  const out = [];
  const proto = koffi.proto("bool", ["intptr_t", "intptr_t"]);
  const cb = koffi.register(function (h) {
    const pidb = Buffer.alloc(4);
    GetWindowThreadProcessId(h, pidb);
    if (!pidList.has(pidb.readUInt32LE(0))) return true;
    if (!IsWindowVisible(h)) return true;
    const r = {};
    if (!GetWindowRect(h, r)) return true;
    const w = r.right - r.left, hh = r.bottom - r.top;
    if (w < 200 || hh < 200) return true;      // 只看覆盖一块屏的大窗
    out.push({
      hwnd: Number(h),
      rect: [r.left, r.top, w, hh],
      ex: GetWindowLongW(h, -20) >>> 0
    });
    return true;
  }, koffi.pointer(proto));
  EnumWindows(cb, 0);
  koffi.unregister(cb);
  return out;
}

const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok, detail });
  console.log((ok ? "  PASS " : "  FAIL ") + name + (detail ? "  [" + detail + "]" : ""));
};

app.whenReady().then(async () => {
  console.log("[*] 启动桌面模式 ...");
  const child = spawn(EXE, [".", "--mode=desktop", "--no-sandbox"], {
    cwd: ROOT, detached: false, stdio: "ignore",
    env: Object.assign({}, process.env, { ELECTRON_RUN_AS_NODE: "" })
  });

  await sleep(7000);
  const pids = new Set();
  try {
    const out = execSync('tasklist /FI "IMAGENAME eq electron.exe" /NH', { encoding: "utf8" });
    out.split(/\r?\n/).forEach((l) => {
      const m = l.match(/electron\.exe\s+(\d+)/i);
      if (m) pids.add(Number(m[1]));
    });
  } catch (e) { /* 忽略 */ }

  const wins = ourWindows(pids);
  check("桌面模式窗口已出现", wins.length >= 1, wins.map((w) => w.rect.join(",")).join(" | "));
  if (!wins.length) { try { child.kill(); } catch (e) {} app.exit(1); return; }

  const target = wins[0];
  const T = 0x20; // WS_EX_TRANSPARENT
  /* 多屏下一屏一个窗口：断言必须打在「光标所在那块屏的窗口」上，
     否则读到的是另一块屏的窗口状态，结论正好反过来。 */
  const pick = (x, y) => ourWindows(pids).find((w) =>
    x >= w.rect[0] && x < w.rect[0] + w.rect[2] &&
    y >= w.rect[1] && y < w.rect[1] + w.rect[3]) || null;
  const exOf = (w) => "ex=0x" + (w ? w.ex.toString(16) : "?");

  /* 1) 光标挪到空白处（右下角，远离卡片）→ 应该穿透 */
  const mid = [target.rect[0] + target.rect[2] - 40, target.rect[1] + target.rect[3] - 40];
  SetCursorPos(mid[0], mid[1]);
  await sleep(700);
  let now = pick(mid[0], mid[1]);
  check("光标在空白处 → 窗口穿透", !!(now && (now.ex & T)), exOf(now));

  /* 2) 光标挪到左上角第一张卡片上 → 应该恢复可交互 */
  const card = [target.rect[0] + 120, target.rect[1] + 120];
  SetCursorPos(card[0], card[1]);
  await sleep(700);
  now = pick(card[0], card[1]);
  const hovered = now && !(now.ex & T);
  check("光标压在卡片上 → 恢复可交互（不穿透）", hovered, exOf(now));

  /* 3) 再挪回空白处 → 必须恢复穿透（这条就是之前那个 bug） */
  SetCursorPos(mid[0], mid[1]);
  await sleep(900);
  now = pick(mid[0], mid[1]);
  check("离开卡片 → 又变回穿透（关键回归）", !!(now && (now.ex & T)), exOf(now));

  /* 4) 光标挪到「窗口外面」（另一块屏的最边上），同样要穿透 */
  const far = [target.rect[0] - 1900, 5];
  SetCursorPos(far[0], far[1]);
  await sleep(900);
  now = pick(far[0], far[1]);
  check("光标在别的屏 → 本窗仍是穿透", !!(now && (now.ex & T)), exOf(now));

  try { child.kill(); } catch (e) { /* 忽略 */ }
  await sleep(800);

  const bad = results.filter((r) => !r.ok).length;
  console.log(bad ? "CLICKTHROUGH: FAIL (" + bad + " 项)" : "CLICKTHROUGH: PASS (" + results.length + " 项)");
  app.exit(bad ? 1 : 0);
});
