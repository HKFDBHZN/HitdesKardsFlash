/* hitmap.js —— 把屏幕按网格采样一遍，看每个格子「被哪个窗口接管」
 *
 * 用途：定位「屏幕上有一块地方点不到」。死区在图上会显示成一块异常的窗口名。
 *
 * 用法：node tools/hitmap.js         （采样整个主屏，输出 hitmap.txt 并打印）
 *
 * 说明：WindowFromPoint 用的是**物理像素**；先 SetProcessDPIAware 才不会因为
 * 缩放 125% 而整体偏移。cloaked 非 0 = 被 DWM 隐藏（看不见但仍可能参与命中测试）。
 */
"use strict";

const koffi = require("koffi");
const fs = require("node:fs");
const path = require("node:path");
const { execSync } = require("node:child_process");

const ROOT = path.join(__dirname, "..");
const OUT = path.join(ROOT, "hitmap.txt");

const u = koffi.load("user32.dll");
const dwm = koffi.load("dwmapi.dll");
u.func("bool SetProcessDPIAware()")();

const POINT = koffi.struct("POINT", { x: "int32_t", y: "int32_t" });
const RECT = koffi.struct("RECT", { left: "int32_t", top: "int32_t", right: "int32_t", bottom: "int32_t" });
const GetSystemMetrics = u.func("int GetSystemMetrics(int i)");
const WindowFromPoint = u.func("intptr_t WindowFromPoint(POINT pt)");
const GetClassNameW = u.func("int GetClassNameW(intptr_t h, void *b, int n)");
const GetWindowTextW = u.func("int GetWindowTextW(intptr_t h, void *b, int n)");
const GetWindowRect = u.func("bool GetWindowRect(intptr_t h, _Out_ RECT *r)");
const GetWindowThreadProcessId = u.func("uint32_t GetWindowThreadProcessId(intptr_t h, _Out_ uint32_t *pid)");
const IsWindowVisible = u.func("bool IsWindowVisible(intptr_t h)");
const IsIconic = u.func("bool IsIconic(intptr_t h)");
const DwmGetWindowAttribute = dwm.func("int DwmGetWindowAttribute(intptr_t h, uint32_t attr, void *val, uint32_t sz)");

const dec = (b) => { const s = b.toString("utf16le"); const i = s.indexOf("\u0000"); return i < 0 ? s : s.slice(0, i); };

let procNames = new Map();
try {
  const raw = execSync('powershell -NoProfile -Command "Get-Process | Select-Object Id,ProcessName | ConvertTo-Json -Compress"', { encoding: "utf8" });
  procNames = new Map(JSON.parse(raw).map((x) => [x.Id, x.ProcessName]));
} catch (e) { /* 拿不到就用 pid */ }

const SW = GetSystemMetrics(0);
const SH = GetSystemMetrics(1);

const infoCache = new Map();
function infoOf(h) {
  if (!h) return { name: "桌面本体", cls: "—", title: "", cloaked: 0, rect: null, pid: 0 };
  const key = Number(h);
  if (infoCache.has(key)) return infoCache.get(key);
  const cnb = Buffer.alloc(512); GetClassNameW(h, cnb, 255);
  const ttb = Buffer.alloc(512); GetWindowTextW(h, ttb, 255);
  const r = {}; GetWindowRect(h, r);
  const pid = Buffer.alloc(4); GetWindowThreadProcessId(h, pid);
  const ck = Buffer.alloc(4); DwmGetWindowAttribute(h, 14, ck, 4);
  const o = {
    hwnd: key, cls: dec(cnb), title: dec(ttb), pid: pid.readUInt32LE(0),
    name: procNames.get(pid.readUInt32LE(0)) || "pid" + pid.readUInt32LE(0),
    cloaked: ck.readInt32LE(0), visible: !!IsWindowVisible(h), iconic: !!IsIconic(h),
    rect: [r.left, r.top, r.right - r.left, r.bottom - r.top]
  };
  infoCache.set(key, o);
  return o;
}

/* 采样：64 像素一格的粗网格，太密会慢 */
const STEP = 64;
const cols = Math.ceil(SW / STEP);
const rows = Math.ceil(SH / STEP);
const grid = [];
const legend = new Map();
for (let ry = 0; ry < rows; ry++) {
  const line = [];
  for (let cx = 0; cx < cols; cx++) {
    const x = Math.min(SW - 1, cx * STEP + STEP / 2);
    const y = Math.min(SH - 1, ry * STEP + STEP / 2);
    const h = WindowFromPoint({ x: Math.round(x), y: Math.round(y) });
    const o = infoOf(h);
    const label = (o.name + " " + o.cls).slice(0, 28);
    if (!legend.has(label)) legend.set(label, { ch: String.fromCharCode(65 + legend.size), ...o });
    line.push(legend.get(label).ch);
  }
  grid.push(line.join(""));
}

const out = [];
const log = (s) => out.push(s);

log("==== 屏幕命中图 " + new Date().toLocaleString() + " ====");
log("主屏（物理像素）：" + SW + " x " + SH + "，每格 " + STEP + "px");
log("");
log("图例（字母 → 窗口）：");
[...legend.entries()].forEach(([label, v]) => {
  log("  " + v.ch + "  " + label
    + "   rect=" + (v.rect ? v.rect.join(",") : "—")
    + "  cloaked=" + v.cloaked
    + (v.iconic ? "  [最小化]" : "")
    + (v.hwnd ? "  hwnd=" + v.hwnd : ""));
});
log("");
log("命中图（每行一条，代表从上到下）：");
grid.forEach((line, i) => log("  " + String(i * STEP).padStart(4) + " | " + line));
log("");
log("怎么读：正常情况下整张图应该几乎全是同一个字母（当前最前面的那个程序）。");
log("         如果中间出现一块「别的字母」，那块就是接管点击的窗口 —— 也就是点不到的地方。");

const text = out.join("\r\n");
fs.writeFileSync(OUT, text, "utf8");
console.log(text);
