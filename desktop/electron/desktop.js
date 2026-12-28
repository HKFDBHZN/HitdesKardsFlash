/* desktop.js —— 把窗口钉到 Windows 壁纸层（WorkerW）
 *
 * 原理（Rainmeter 一样的路子）：
 *   Progman → 发 0x052C 让 Explorer 生成 WorkerW → 枚举顶层窗找到挂着
 *   SHELLDLL_DefView 的那个 WorkerW 的兄弟 → SetParent(我们的 HWND, WorkerW)
 * 钉上之后窗口在图标之下、被任何程序遮挡，Alt+Tab 也看不到。
 *
 * Win32 调用用两种方式尝试，都失败就老实降级（窗口仍然无边框/透明/不占任务栏）：
 *   1) koffi（npm 预编译，无需编译工具链）
 *   2) 没有 koffi 时用 PowerShell + Add-Type 编译一小段 C#（系统自带 .NET，零依赖）
 *
 * 注意：SetParent 之后窗口坐标会变成相对父窗，需要重新定位到 (0,0)。
 */
"use strict";

const { execFile } = require("node:child_process");

/* 多屏时一块屏一个窗口，每块都要单独钉，所以按 HWND 记账，不能只用一个布尔 */
let pinned = false;
const pinnedSet = new Set();
let saved = null;

/* ---------------- HWND 取值 ----------------
   Electron 的 getNativeWindowHandle() 给的是 8 字节 Buffer，里面就是 HWND 本体。
   实测：koffi.address(buf) 会读出垃圾值（拿到的不是句柄），必须自己按小端读成 BigInt，
   并且 koffi 的函数签名用 intptr_t 才收得住 64 位句柄。 */
function hwndOf(win) {
  const buf = win.getNativeWindowHandle();
  return buf.length >= 8 ? buf.readBigUInt64LE(0) : BigInt(buf.readUInt32LE(0));
}

/* ---------------- 方式 1：koffi ---------------- */
function tryKoffi(win) {
  let koffi;
  try { koffi = require("koffi"); } catch (e) { return false; }

  const user32 = koffi.load("user32.dll");
  const FindWindowW = user32.func("intptr_t FindWindowW(str16 cls, str16 title)");
  const FindWindowExW = user32.func("intptr_t FindWindowExW(intptr_t parent, intptr_t after, str16 cls, str16 title)");
  const SendMessageTimeoutW = user32.func("intptr_t SendMessageTimeoutW(intptr_t hwnd, uint32 msg, intptr_t wparam, intptr_t lparam, uint32 flags, uint32 timeout, void* result)");
  const SetParent = user32.func("intptr_t SetParent(intptr_t child, intptr_t parent)");
  const SetWindowPos = user32.func("bool SetWindowPos(intptr_t hwnd, intptr_t after, int x, int y, int cx, int cy, uint32 flags)");
  const GetWindowLongPtrW = user32.func("intptr_t GetWindowLongPtrW(intptr_t hwnd, int idx)");
  const SetWindowLongPtrW = user32.func("intptr_t SetWindowLongPtrW(intptr_t hwnd, int idx, intptr_t val)");

  const hwnd = hwndOf(win);
  const progman = BigInt(FindWindowW("Progman", null));

  // 0x052C：让 Progman 在壁纸后面生成一个 WorkerW（这是未公开但极稳定的消息）
  SendMessageTimeoutW(progman, 0x052C, 0n, 0n, 0, 1000, null);

  let worker = 0n;
  let child = BigInt(FindWindowExW(0n, 0n, "WorkerW", null));
  while (child !== 0n) {
    const defView = BigInt(FindWindowExW(child, 0n, "SHELLDLL_DefView", null));
    if (defView !== 0n) {
      worker = BigInt(FindWindowExW(0n, child, "WorkerW", null));  // 紧跟其后的那个才是壁纸层
      break;
    }
    child = BigInt(FindWindowExW(0n, child, "WorkerW", null));
  }
  if (worker === 0n) worker = progman;

  const GWL_EXSTYLE = -20;
  const WS_EX_NOACTIVATE = 0x08000000;
  const WS_EX_TOOLWINDOW = 0x00000080;
  SetWindowLongPtrW(hwnd, GWL_EXSTYLE,
    GetWindowLongPtrW(hwnd, GWL_EXSTYLE) | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW);

  SetParent(hwnd, worker);
  const SWP_NOZORDER = 0x0004, SWP_NOACTIVATE = 0x0010, SWP_SHOWWINDOW = 0x0040;
  SetWindowPos(hwnd, 0n, 0, 0, 0, 0, SWP_NOZORDER | SWP_NOACTIVATE | SWP_SHOWWINDOW);
  console.log("[desktop] 已钉到壁纸层 worker=" + worker);
  return true;
}

/* ---------------- 方式 2：PowerShell + Add-Type ---------------- */
const PS_PIN = `
param([string]$title)
$src = @'
using System;
using System.Runtime.InteropServices;
public class DeskPin {
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindow(string c, string t);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindowEx(IntPtr p, IntPtr a, string c, string t);
  [DllImport("user32.dll")] public static extern IntPtr SendMessageTimeout(IntPtr h, uint m, IntPtr w, IntPtr l, uint f, uint t, out IntPtr r);
  [DllImport("user32.dll")] public static extern IntPtr SetParent(IntPtr c, IntPtr p);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr a, int x, int y, int cx, int cy, uint f);
  [DllImport("user32.dll")] public static extern IntPtr GetWindowLongPtr(IntPtr h, int i);
  [DllImport("user32.dll")] public static extern IntPtr SetWindowLongPtr(IntPtr h, int i, IntPtr v);
  public static void NoActivate(IntPtr hwnd) {
    const int GWL_EXSTYLE = -20;
    const long WS_EX_NOACTIVATE = 0x08000000;
    const long WS_EX_TOOLWINDOW = 0x00000080;
    long ex = (long)GetWindowLongPtr(hwnd, GWL_EXSTYLE);
    SetWindowLongPtr(hwnd, GWL_EXSTYLE, (IntPtr)(ex | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW));
  }
  public static bool Pin(IntPtr hwnd) {
    IntPtr progman = FindWindow("Progman", null);
    IntPtr res;
    SendMessageTimeout(progman, 0x052C, IntPtr.Zero, IntPtr.Zero, 0, 1000, out res);
    IntPtr worker = IntPtr.Zero;
    IntPtr child = FindWindowEx(IntPtr.Zero, IntPtr.Zero, "WorkerW", null);
    while (child != IntPtr.Zero) {
      if (FindWindowEx(child, IntPtr.Zero, "SHELLDLL_DefView", null) != IntPtr.Zero) {
        worker = FindWindowEx(IntPtr.Zero, child, "WorkerW", null);
        break;
      }
      child = FindWindowEx(IntPtr.Zero, child, "WorkerW", null);
    }
    if (worker == IntPtr.Zero) worker = progman;
    NoActivate(hwnd);
    SetParent(hwnd, worker);
    SetWindowPos(hwnd, IntPtr.Zero, 0, 0, 0, 0, 0x0004 | 0x0010 | 0x0040);
    return true;
  }
  /* 普通窗口压到最底：不动位置尺寸、不激活，只把 Z 序打到 HWND_BOTTOM */
  public static void ToBottom(IntPtr hwnd) {
    NoActivate(hwnd);
    SetWindowPos(hwnd, (IntPtr)1, 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0004 | 0x0010);
  }
}
'@
Add-Type -TypeDefinition $src -Language CSharp | Out-Null
$p = Get-Process | Where-Object { $_.MainWindowTitle -eq $title } | Select-Object -First 1
if (-not $p) { throw 'window not found' }
if ('__ACTION__' -eq 'pin') { [DeskPin]::Pin($p.MainWindowHandle) | Out-Null }
else { [DeskPin]::ToBottom($p.MainWindowHandle) }
`;

function runPs(title, action) {
  const script = PS_PIN.replace("'__ACTION__'", "'" + action + "'");
  return new Promise((resolve) => {
    execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script],
      { timeout: 25000, windowsHide: true },
      (err, stdout, stderr) => {
        const bad = !!err || /Exception|throw/i.test(stdout + stderr);
        if (bad) console.error("[desktop] PowerShell 路线失败：" + String(stderr || stdout || (err && err.message)).slice(0, 400));
        resolve(!bad);
      });
  });
}

const tryPowerShell = (win) => runPs(win.getTitle() || "HitdesKardsFlash", "pin");

/* koffi 路线：拿到 HWND 后直接 setWindowPos 压底，最轻 */
function tryKoffiBottom(win) {
  let koffi;
  try { koffi = require("koffi"); } catch (e) {
    console.log("[desktop] koffi 不可用：" + e.message);
    return false;
  }
  try {
    const user32 = koffi.load("user32.dll");
    const SetWindowPos = user32.func("bool SetWindowPos(intptr_t hwnd, intptr_t after, int x, int y, int cx, int cy, uint32 flags)");
    const GetWindowLongPtrW = user32.func("intptr_t GetWindowLongPtrW(intptr_t hwnd, int idx)");
    const SetWindowLongPtrW = user32.func("intptr_t SetWindowLongPtrW(intptr_t hwnd, int idx, intptr_t val)");
    const hwnd = hwndOf(win);
    const GWL_EXSTYLE = -20;
    const ex0 = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
    SetWindowLongPtrW(hwnd, GWL_EXSTYLE, ex0 | 0x08000000 | 0x00000080);
    // HWND_BOTTOM = 1；NOSIZE|NOMOVE|NOACTIVATE，改 Z 序所以不传 NOZORDER
    const ok = SetWindowPos(hwnd, 1n, 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0010);
    console.log("[desktop] bottom hwnd=" + hwnd + " ex0=" + ex0 + " ok=" + ok);
    return !!ok;
  } catch (e) {
    console.log("[desktop] koffi 压底失败：" + e.message);
    return false;
  }
}

/* ---------------- 对外的三个函数 ---------------- */
exports.pin = function (win, cfg) {
  if (process.platform !== "win32") return false;
  try {
    saved = win.getBounds();
  } catch (e) { saved = null; }
  try {
    if (tryKoffi(win)) { pinnedSet.add(String(hwndOf(win))); pinned = true; return true; }
  } catch (e) {
    console.error("[desktop] koffi 路线失败：" + (e && e.message));
  }
  tryPowerShell(win).then((ok) => {
    if (ok) { pinnedSet.add(String(hwndOf(win))); pinned = true; }
    else console.warn("[desktop] 未能钉到壁纸层，保持普通置底窗");
  });
  return false;
};

/* 桌面模式的默认层：普通窗口压到最底 + 不抢焦点。
   和 WorkerW 的区别是它仍然收鼠标事件，滚轮切堆叠才用得起来。 */
exports.bottom = function (win) {
  if (process.platform !== "win32" || !win || win.isDestroyed()) return false;
  try {
    if (tryKoffiBottom(win)) return true;
  } catch (e) {
    console.error("[desktop] koffi 压底失败：" + (e && e.message));
  }
  runPs(win.getTitle() || "HitdesKardsFlash", "bottom").then((ok) => {
    if (!ok) console.warn("[desktop] 压底失败，按普通窗显示");
  });
  return false;
};

exports.unpin = function (win) {
  /* 把窗口从壁纸层摘回来。不摘的后果很实际：WorkerW 是**整个虚拟桌面**的宿主
     （多屏时它横跨所有显示器），窗口被 SetParent 进去后，Explorer 那边可能不再重绘
     主屏以外的那块，副屏就黑在那里 —— 所以退出 / 切回置底层必须先摘干净。 */
  if (process.platform !== "win32" || !win || (win.isDestroyed && win.isDestroyed())) { pinned = false; return false; }
  try {
    const koffi = require("koffi");
    const user32 = koffi.load("user32.dll");
    const SetParent = user32.func("intptr_t SetParent(intptr_t child, intptr_t parent)");
    const hwnd = hwndOf(win);
    SetParent(hwnd, 0n);
    pinnedSet.delete(String(hwnd));
    pinned = pinnedSet.size > 0;
    console.log("[desktop] 已从壁纸层摘回");
    return true;
  } catch (e) {
    console.log("[desktop] 摘回壁纸层失败：" + (e && e.message));
    return false;
  }
};

/* ---------------- 让桌面重绘（副屏发黑的急救） ----------------
   多屏时壁纸层由 Explorer 的 Progman / WorkerW 负责绘制，一旦那块被我们踩脏，
   表现就是「副屏黑的、主屏正常」。这里把所有 WorkerW / Progman 标脏并立刻重画。 */
function tryKoffiRepaint() {
  const koffi = require("koffi");
  const user32 = koffi.load("user32.dll");
  /* 这个 koffi 版本不支持内联函数指针原型（`bool (*cb)(...)` 会报语法错），
     要用 koffi.proto(...) + koffi.pointer(proto) 注册回调，函数签名里写 void*。 */
  const proto = koffi.proto("bool", ["intptr_t", "intptr_t"]);
  const EnumWindows = user32.func("bool EnumWindows(void* cb, intptr_t l)");
  const GetClassNameW = user32.func("int GetClassNameW(intptr_t h, void* buf, int n)");
  const InvalidateRect = user32.func("bool InvalidateRect(intptr_t h, void* r, bool erase)");
  const RedrawWindow = user32.func("bool RedrawWindow(intptr_t h, void* r, void* hrgn, uint32 flags)");
  const RDW = 0x0001 | 0x0080 | 0x0100; // INVALIDATE | ALLCHILDREN | UPDATENOW
  const buf = Buffer.alloc(512);
  let count = 0;
  const target = { WorkerW: 1, Progman: 1, "SHELLDLL_DefView": 1, SysListView32: 1 };
  const cb = koffi.register(function (hwnd) {
    try {
      const n = GetClassNameW(hwnd, buf, 200);
      if (n > 0) {
        const cls = buf.toString("ucs2", 0, n * 2);
        if (target[cls]) {
          InvalidateRect(hwnd, null, true);
          RedrawWindow(hwnd, null, null, RDW);
          count++;
        }
      }
    } catch (e) { /* 单个窗口失败不影响其它 */ }
    return true;
  }, koffi.pointer(proto));
  try {
    EnumWindows(cb, 0n);
  } finally {
    try { koffi.unregister(cb); } catch (e) { /* 忽略 */ }
  }
  return count;
}

exports.repaintDesktop = function () {
  if (process.platform !== "win32") return 0;
  let n = 0;
  try {
    n = tryKoffiRepaint();
  } catch (e) {
    console.log("[desktop] 重绘桌面失败：" + (e && e.message));
  }
  console.log("[desktop] 已请求桌面重绘，命中窗口数=" + n);
  return n;
};

exports.isPinned = () => pinnedSet.size > 0;
