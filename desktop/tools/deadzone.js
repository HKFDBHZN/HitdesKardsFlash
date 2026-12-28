/* deadzone.js —— 「屏幕上有一块地方点不到」的现场取证
 *
 * 用法（双击 诊断-点不到.cmd 即可，会自动打开结果）：
 *   1. 把鼠标停在那块点不到的地方（别动）
 *   2. 3 秒后脚本读取光标坐标，列出**覆盖这个点的所有顶层窗口**（按 z 序）
 *   3. 结果写进 deadzone.txt 并用记事本打开
 *
 * 关键字段：
 *   cloaked  非 0 = 被 DWM 隐藏（cloaked=1 应用自己藏起，cloaked=2 系统藏起）。
 *            这类窗口肉眼看不见，但仍然可能参与命中测试 —— "看不见的窗口吃鼠标"的经典来源。
 *   ex       WS_EX_TRANSPARENT(0x20) = 点穿；WS_EX_LAYERED(0x80000) = 分层窗。
 *   列表里第一个就是**真正接住你点击的那个窗口**。
 */
"use strict";

const koffi = require("koffi");
const fs = require("node:fs");
const path = require("node:path");
const { execSync } = require("node:child_process");

const ROOT = path.join(__dirname, "..");
const OUT = path.join(ROOT, "deadzone.txt");

const u = koffi.load("user32.dll");
const dwm = koffi.load("dwmapi.dll");
u.func("bool SetProcessDPIAware()")();

const POINT = koffi.struct("POINT", { x: "int32_t", y: "int32_t" });
const RECT = koffi.struct("RECT", { left: "int32_t", top: "int32_t", right: "int32_t", bottom: "int32_t" });
const GetCursorPos = u.func("bool GetCursorPos(_Out_ POINT *p)");
const WindowFromPoint = u.func("intptr_t WindowFromPoint(POINT pt)");
const GetClassNameW = u.func("int GetClassNameW(intptr_t h, void *b, int n)");
const GetWindowTextW = u.func("int GetWindowTextW(intptr_t h, void *b, int n)");
const GetWindowRect = u.func("bool GetWindowRect(intptr_t h, _Out_ RECT *r)");
const GetWindowLongW = u.func("int32_t GetWindowLongW(intptr_t h, int idx)");
const GetWindowThreadProcessId = u.func("uint32_t GetWindowThreadProcessId(intptr_t h, _Out_ uint32_t *pid)");
const IsWindowVisible = u.func("bool IsWindowVisible(intptr_t h)");
const IsIconic = u.func("bool IsIconic(intptr_t h)");
const EnumWindows = u.func("bool EnumWindows(void *cb, intptr_t l)");
const DwmGetWindowAttribute = dwm.func("int DwmGetWindowAttribute(intptr_t h, uint32_t attr, void *val, uint32_t sz)");

const dec = (b) => { const s = b.toString("utf16le"); const i = s.indexOf("\u0000"); return i < 0 ? s : s.slice(0, i); };

let names = new Map();
try {
  const raw = execSync('powershell -NoProfile -Command "Get-Process | Select-Object Id,ProcessName | ConvertTo-Json -Compress"', { encoding: "utf8" });
  names = new Map(JSON.parse(raw).map((x) => [x.Id, x.ProcessName]));
} catch (e) { /* 拿不到名字就显示 pid */ }

const out = [];
const log = (s) => { out.push(s); };

log("==== 死区取证 " + new Date().toLocaleString() + " ====");
log("请把鼠标停在那块点不到的地方后再跑一次（这次的位置只是当前光标处）");

const p = {};
GetCursorPos(p);
log("光标位置（物理像素）：" + p.x + ", " + p.y);

const top = WindowFromPoint({ x: p.x, y: p.y });
log("WindowFromPoint 命中的窗口：" + (top ? "hwnd=" + top : "（空，说明点落在桌面本体上）"));

log("");
log("== 覆盖这个点的所有可见顶层窗口（按 z 序，第 1 个就是接住点击的那个）==");

const proto = koffi.proto("bool", ["intptr_t", "intptr_t"]);
const rows = [];
const cb = koffi.register(function (h) {
  if (!IsWindowVisible(h) || IsIconic(h)) return true;
  const r = {};
  if (!GetWindowRect(h, r)) return true;
  if (p.x < r.left || p.x > r.right || p.y < r.top || p.y > r.bottom) return true;
  const cnb = Buffer.alloc(512); GetClassNameW(h, cnb, 255);
  const ttb = Buffer.alloc(512); GetWindowTextW(h, ttb, 255);
  const pid = Buffer.alloc(4); GetWindowThreadProcessId(h, pid);
  const ck = Buffer.alloc(4); DwmGetWindowAttribute(h, 14, ck, 4);
  const ex = GetWindowLongW(h, -20) >>> 0;
  rows.push({
    hwnd: Number(h), cls: dec(cnb), title: dec(ttb), pid: pid.readUInt32LE(0),
    ex, cloaked: ck.readInt32LE(0), rect: [r.left, r.top, r.right - r.left, r.bottom - r.top],
    isTop: Number(h) === Number(top)
  });
  return true;
}, koffi.pointer(proto));
EnumWindows(cb, 0);
koffi.unregister(cb);

const flags = (ex) => {
  const f = [];
  if (ex & 0x20) f.push("TRANSPARENT(点穿)");
  if (ex & 0x80000) f.push("LAYERED");
  if (ex & 0x8000000) f.push("NOACTIVATE");
  if (ex & 0x80) f.push("TOOLWINDOW");
  if (ex & 0x40000) f.push("APPWINDOW");
  return f.length ? f.join("|") : "-";
};

if (!rows.length) log("（没有窗口覆盖这个点：那就是桌面本体，点不到属于 Explorer/显卡层的问题）");
rows.forEach((w, i) => {
  log((i + 1) + ". " + (names.get(w.pid) || "pid " + w.pid) + "  [" + w.cls + "]"
    + (w.isTop ? "   <== WindowFromPoint 命中" : ""));
  log("     标题：" + (w.title || "(无)"));
  log("     位置：" + w.rect.join(",") + "   cloaked=" + w.cloaked + "  ex=0x" + w.ex.toString(16) + "  " + flags(w.ex));
});

log("");
log("怎么读：");
log("  · cloaked=1/2 的窗口肉眼看不见，但仍可能吃鼠标 —— 这类通常是 UWP/壳层残留（如「设置语音识别」SpeechUXWiz）。");
log("  · 第 1 个窗口就是接住你点击的那个。如果它是一个你根本没在用的程序/残留窗口，把它关掉就好。");
log("  · 如果第 1 个是我们的监控台（electron.exe）而它应该是穿透的，那是穿透层的 bug，把这份文件发我。");

const text = out.join("\r\n");
fs.writeFileSync(OUT, text, "utf8");
console.log(text);
try { require("node:child_process").spawn("notepad.exe", [OUT], { detached: true, stdio: "ignore" }).unref(); } catch (e) { /* 打不开就算了 */ }
process.exitCode = 0;
