/* main.js —— Electron 外壳
 *
 * 职责分成三块，尽量薄，业务全在 src/ 里（沿用原扩展的 13 个 IIFE）：
 *   1) 开窗：普通窗 / 桌面组件窗（无边框、透明、不占任务栏、置底）
 *   2) 持久化：把原扩展的 chrome.storage.local 落到本地 JSON 文件
 *   3) 放行：给数据桥的 HTTP 响应补 CORS 头（file:// 页面没有 host_permissions）
 *
 * 桌面组件窗的「钉在壁纸层」在 desktop.js 里做（Win32 调用 + 降级），
 * 这里只负责把窗口创建出来并把模式传过去。
 */
"use strict";

const { app, BrowserWindow, ipcMain, session, screen, shell, globalShortcut, Tray, Menu, nativeImage } = require("electron");
const path = require("node:path");
const fs = require("node:fs");
const { execFileSync, spawn } = require("node:child_process");

const ROOT = path.join(__dirname, "..");
const SRC = path.join(ROOT, "src");
const PAGE = path.join(SRC, "newtab.html");

/* 数据目录：默认放程序旁边（D/E 盘），不污染 C 盘的 AppData。
   优先级：--data=参数 > NEWTAB_DATA_DIR 环境变量 > <程序目录>\data */
function resolveDataDir() {
  const arg = process.argv.find((a) => a.startsWith("--data="));
  if (arg) return path.resolve(arg.slice(7));
  /* 自检会把卡片清空重摆（那是它的工作），**绝不能落在用户自己的存档上**——
     踩过一次：--selftest 直接用 data/ 跑，把用户的卡片全清成了测试卡。
     没显式给 --data= 时，自检一律改用自己的临时目录。 */
  if (process.argv.some((a) => a === "--selftest" || a === "--nav-probe")) {
    return path.join(ROOT, "data", "scratch");
  }
  /* 收纳模式探针要真文件操作，所以也给它一份独立存档，别碰用户的 drawer/。 */
  if (process.argv.includes("--drawer-probe")) {
    return path.join(ROOT, "data", "scratch-drawer");
  }
  if (process.env.NEWTAB_DATA_DIR) return path.resolve(process.env.NEWTAB_DATA_DIR);
  /* 绿色版：存档就放 exe 旁边（用户约定产物放 D 盘，C 盘不留东西）。
     打包后 ROOT 是 resources\app，数据目录要放到 exe 那一层，用户才找得到。 */
  const appHome = app.isPackaged ? path.join(process.resourcesPath, "..") : ROOT;
  /* 绿色版单文件（7z 自解压）运行时会先把文件摊到 %TEMP%\7zXXXX，跑完就删——
     存档写在那里等于每次都清零。这种情况一律改用 %LOCALAPPDATA%\HitdesKardsFlash\data。 */
  const tmp = (process.env.TEMP || process.env.TMP || "").toLowerCase();
  const inTemp = !!tmp && appHome.toLowerCase().startsWith(tmp);
  const beside = inTemp
    ? path.join(process.env.LOCALAPPDATA || appHome, "HitdesKardsFlash", "data")
    : path.join(appHome, "data");
  try {
    fs.mkdirSync(beside, { recursive: true });
    fs.accessSync(beside, fs.constants.W_OK);
    return beside;
  } catch (e) {
    const alt = path.join(process.env.LOCALAPPDATA || ROOT, "NewTabDesktop", "data");
    try { fs.mkdirSync(alt, { recursive: true }); } catch (e2) { /* 只能硬着头皮用原目录 */ }
    return alt;
  }
}

const DATA_DIR = resolveDataDir();
const STORE_FILE = path.join(DATA_DIR, "config.json");
const WIN_FILE = path.join(DATA_DIR, "window.json");

/* 收纳模式（Alt+X 滑出的面板）单独一个模块：窗口、文件操作、快捷键都在里面，
   这里只把路径和工具函数注入进去，免得跟 main.js 循环 require。 */
const drawer = require("./drawer");
function drawerCfg() { return drawer.cfg() || {}; }

/* 关键：Electron 默认把 userData / 缓存写进 %APPDATA%\Electron（C 盘）。
   这里统一改到 <数据目录>\userdata，既守「C 盘不留东西」的约定，
   也让程序可以整包拷到别的盘/别的机器直接跑。必须在 app ready 之前设。 */
const USER_DATA = path.join(DATA_DIR, "userdata");

try {
  fs.mkdirSync(USER_DATA, { recursive: true });
  /* 应用身份：任务栏、通知、%APPDATA% 下的默认目录都用这个名字 */
  app.setName("HitdesKardsFlash");
  app.setPath("userData", USER_DATA);
  app.setPath("cache", path.join(USER_DATA, "cache"));
  app.setPath("sessionData", path.join(USER_DATA, "session"));
  app.commandLine.appendSwitch("disk-cache-dir", path.join(USER_DATA, "cache"));
} catch (e) {
  console.error("[paths] 改 userData 失败，回落到默认目录：" + (e && e.message));
}

/* 桌面模式窗口永远在别的程序下面，Chromium 会把它判成「被遮挡」→ 停止绘制，
   数据一变化又「重新变可见」重画一次，肉眼看到的就是一下一下的闪。
   这几个开关就是关掉这套遮挡/后台节流逻辑（托盘常驻类应用的标准做法）。 */
app.commandLine.appendSwitch("disable-features", "CalculateNativeWinOcclusion");
app.commandLine.appendSwitch("disable-backgrounding-occluded-windows");
app.commandLine.appendSwitch("disable-renderer-backgrounding");

/* 驱动层面的闪（透明窗 + 硬件合成偶发白闪）只能靠换合成方式绕过：
   --software 或 window.json 里 render="software" → 关掉硬件加速。
   必须在 ready 之前调用才生效，所以放在这里；托盘里也能切（切完自动重启）。 */
if (process.argv.includes("--software") || readJson(WIN_FILE, {}).render === "software") {
  app.disableHardwareAcceleration();
  console.log("[gpu] 软件渲染模式（--software / window.json render=software）");
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    return fallback;
  }
}

function writeJsonAtomic(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(obj), "utf8");
  fs.renameSync(tmp, file);
}

/* ---------------- 窗口设置 ---------------- */
const DEFAULT_WIN = {
  /* v1.7.0 起用户可见的只有「桌面模式」（卡片浮在壁纸上）+「收纳模式」（Alt+X 滑出面板）。
     窗口模式已经删掉了；`mode:"window"` 只留给自检/截图/探针这些开发命令用
     （--mode=window），不会再从托盘里出现。 */
  mode: "desktop",         // desktop（用户态）| window（仅内部探针）
  x: null, y: null, w: 1280, h: 860,
  opacity: 1,
  clickThrough: false,     // 桌面模式下可整体鼠标穿透
  /* 桌面模式下卡片待在哪一层：
     bottom    —— 普通窗口压到最底（默认）。看得见、点得动、滚轮能切堆叠；
                  别的程序会盖住它，符合「摆在桌面上」的直觉。
     wallpaper —— 真·壁纸层（SetParent 到 Explorer 的 WorkerW）。图标之下、
                  永远被盖住，但系统不会把鼠标事件给到它，只能当展示板用。 */
  layer: "bottom",
  displays: [],            // 桌面模式覆盖哪些屏：[] = 全部；否则是屏幕序号数组（0 = 主屏）
  render: "auto",          // auto = 硬件合成；software = 关掉硬件加速（透明窗偶发白闪时用）
  showTopbar: false        // 桌面模式下顶栏平时收起，Ctrl+Alt+E 编辑时才落下
};

let win = null;          // 主屏那个窗口（截图 / 自检 / 老逻辑都走它）
let wins = [];           // 每块被选中的屏一个窗口（桌面模式）
let dispTable = [];      // 排好序的显示器表：下标就是页面里的 display 序号，0 恒为主屏
let winCfg = Object.assign({}, DEFAULT_WIN, readJson(WIN_FILE, {}));
/* 老配置里是 pinDesktop:true/false，迁移到 layer */
if (typeof winCfg.pinDesktop === "boolean" && !readJson(WIN_FILE, {}).layer) {
  winCfg.layer = winCfg.pinDesktop ? "wallpaper" : "bottom";
}
/* v1.7.0：窗口模式删了。老存档里 mode:"window" 一律迁到桌面模式
   （不然升级完用户看到的是一个普通窗口，而不是他熟悉的桌面卡片）。 */
if (winCfg.mode === "window") winCfg.mode = "desktop";

/* 命令行可以临时覆盖模式，方便做快捷方式：--mode=desktop / --mode=window
   --layer=bottom / --layer=wallpaper 覆盖桌面层级（只在桌面模式下有意义） */
(function applyModeArg() {
  const arg = process.argv.find((a) => a.startsWith("--mode="));
  if (arg) winCfg.mode = arg.slice(7) === "desktop" ? "desktop" : "window";
  const layer = process.argv.find((a) => a.startsWith("--layer="));
  if (layer) winCfg.layer = layer.slice(8) === "wallpaper" ? "wallpaper" : "bottom";
  /* 自检/截图默认用窗口模式跑：桌面模式窗口是透明的，capturePage 出来一片白，
     看不出卡片到底有没有上屏。要测桌面模式请显式加 --mode=desktop。 */
  if (process.argv.includes("--selftest") && !arg) winCfg.mode = "window";
  /* 自检/截图也别跟着用户在托盘里勾的「覆盖屏幕」走：
     只勾了副屏的话，自检会跑在副屏上，卡片（display=0）当然一张都渲染不出来，
     结果就是一堆莫名其妙的 FAIL。 */
  if (process.argv.includes("--selftest") || process.argv.some((a) => a.startsWith("--shot="))) {
    winCfg.displays = [];
  }
})();

/* 磁贴点击的追踪日志：<数据目录>\trace.log，只记 [tile] / [launch] 开头的行 */
function trace(msg) {
  try {
    const line = new Date().toISOString().slice(11, 19) + "  " + msg + "\n";
    fs.appendFileSync(path.join(DATA_DIR, "trace.log"), line);
  } catch (e) { /* 记不下来不影响功能 */ }
}

/* 开发/自检用的开关（截图、自检、探针）。它们会顺手改 winCfg（比如 --mode=window），
   但**绝不能把结果写进 window.json** —— 踩过一次：探针用 --mode=window 跑了一遍，
   把用户「一直是桌面模式」的设置改成了窗口模式，下次启动就变成一个小窗口。 */
/* 启动时把「我是谁、能不能碰 Edge 的配置目录」记一笔。
   点磁贴打不开浏览器（退出码 21）时，这几行能直接说明是不是进程身份的问题。 */
const ENV_REPORT = { edgeWritable: null };
function logEnvReport() {
  try {
    let who = "";
    try {
      who = execFileSync("whoami", ["/groups"], { encoding: "utf8" })
        .split(/\r?\n/).filter((l) => /Mandatory Label|强制标签|AppContainer|应用容器/i.test(l)).join(" | ");
    } catch (e) { who = "(whoami 失败)"; }
    const ud = path.join(process.env.LOCALAPPDATA || "", "Microsoft", "Edge", "User Data");
    let lockOk = "目录不存在";
    if (fs.existsSync(ud)) {
      const probe = path.join(ud, "nt-lockprobe-" + process.pid + ".tmp");
      try { fs.writeFileSync(probe, "x"); fs.unlinkSync(probe); lockOk = "可写"; }
      catch (e) { lockOk = "不可写(" + (e.code || e.message) + ")"; }
    }
    trace("[env] user=" + (process.env.USERNAME || "?") + "  pid=" + process.pid);
    trace("[env] " + (who || "(没有身份信息)"));
    trace("[env] Edge UserData: " + ud + " → " + lockOk);
    ENV_REPORT.edgeWritable = (lockOk === "可写");
    trace("[env] 启动方式: " + (process.argv.slice(1).join(" ") || "(无参数)"));
  } catch (e) { trace("[env] 采集失败 " + e.message); }
}
const DEV_RUN = process.argv.some((a) =>
  a === "--selftest" || a === "--nav-probe" || a === "--probe-hover" || a.startsWith("--shot="));

function saveWinCfg(patch) {
  winCfg = Object.assign({}, winCfg, patch || {});
  if (DEV_RUN) return winCfg;      // 只有给人用的那种启动才落盘
  try { writeJsonAtomic(WIN_FILE, winCfg); } catch (e) { /* 写不进去不影响运行 */ }
  return winCfg;
}

/* 数据桥响应补 CORS：页面是 file://，fetch 到 http://127.0.0.1:8600 属于跨源，
   原扩展靠 host_permissions 免检，这里用 webRequest 补头。 */
function installCorsRelay() {
  const filter = { urls: ["http://*/*", "https://*/*"] };
  session.defaultSession.webRequest.onHeadersReceived(filter, (details, callback) => {
    const headers = Object.assign({}, details.responseHeaders);
    const lower = {};
    Object.keys(headers).forEach((k) => { lower[k.toLowerCase()] = k; });
    const set = (k, v) => { headers[lower[k] || k] = [v]; };
    if (!lower["access-control-allow-origin"]) set("Access-Control-Allow-Origin", "*");
    if (!lower["access-control-allow-headers"]) set("Access-Control-Allow-Headers", "*");
    if (!lower["access-control-allow-methods"]) set("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
    callback({ responseHeaders: headers });
  });
}

/* ---------------- 多屏 ----------------
   一块屏一个窗口。序号 0 永远留给主屏，其余按 (x, y) 排；序号写进页面 URL（?display=N），
   页面据此决定「哪些卡片归我画」（卡片数据里带 display 字段，默认 0 = 主屏）。
   注意：副屏在主屏左边时 bounds.x 是负数，位置一律照 display.bounds 原样用，不要自己加偏移。 */
function sortedDisplays() {
  const all = screen.getAllDisplays().slice();
  const primary = screen.getPrimaryDisplay();
  const head = all.filter((d) => d.id === primary.id);
  const rest = all.filter((d) => d.id !== primary.id)
    .sort((a, b) => (a.bounds.x - b.bounds.x) || (a.bounds.y - b.bounds.y));
  return head.concat(rest);
}

/* winCfg.displays = 要覆盖的屏序号数组（null / [] = 全部）。
   窗口模式只在主屏开一个普通窗，桌面模式每块选中的屏各开一个全屏透明窗。 */
function selectedDisplays() {
  const all = sortedDisplays();
  const want = winCfg.displays;
  if (!Array.isArray(want) || !want.length) return all;
  const pick = all.filter((d, i) => want.indexOf(i) >= 0);
  return pick.length ? pick : all;
}

function createWindowFor(display, index) {
  const isDesk = winCfg.mode === "desktop";

  // 桌面模式铺满这一块屏的物理范围（含任务栏下方那块，反正窗口在最底层不影响任务栏）
  const bounds = isDesk
    ? { x: display.bounds.x, y: display.bounds.y, width: display.bounds.width, height: display.bounds.height }
    : (winCfg.x == null
        ? { width: winCfg.w, height: winCfg.h }
        : { x: winCfg.x, y: winCfg.y, width: winCfg.w, height: winCfg.h });

  const w = new BrowserWindow(Object.assign({
    show: false,
    frame: isDesk ? false : true,
    transparent: isDesk,
    backgroundColor: isDesk ? "#00000000" : "#10141c",
    resizable: !isDesk,
    movable: !isDesk,
    skipTaskbar: isDesk,
    minimizable: !isDesk,
    maximizable: !isDesk,
    fullscreenable: false,
    hasShadow: !isDesk,
    autoHideMenuBar: true,
    title: "HitdesKardsFlash",
    icon: path.join(SRC, "icons", "128.png"),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: false,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false,   // 窗口失焦时不能停掉 5s 轮询
      spellcheck: false,
      // 让 preload 一上来就知道自己在哪种壳里：页面 CSS 靠这个切「壁纸层」外观
      additionalArguments: [
        "--nt-mode=" + (isDesk ? "desktop" : "window"),
        "--nt-topbar=" + (winCfg.showTopbar === false ? "0" : "1"),
        "--nt-display=" + index
      ]
    }
  }, bounds));

  w.setMenuBarVisibility(false);
  w.loadFile(PAGE, {
    query: {
      mode: isDesk ? "desktop" : "window",
      topbar: winCfg.showTopbar === false ? "0" : "1",
      display: String(index),
      displays: String(sortedDisplays().length),
      /* --edit 只为了截图/调试：让页面启动就处在编辑态（平时用 Ctrl+Alt+E 切） */
      edit: process.argv.includes("--edit") ? "1" : "0"
    }
  });

  // 把渲染进程的报错直接打到主进程 stdout（自检靠它断言「零异常」）
  const tag = "[disp" + index + "] ";
  w.webContents.on("console-message", (_e, level, message, line, sourceId) => {
    if (level >= 2) console.log(tag + "[renderer:" + (level === 3 ? "error" : "warn") + "] " + message + "  @" + sourceId + ":" + line);
    /* 磁贴相关的痕迹单独留一份，方便事后看「点了到底走到哪一步」
       （桌面模式没有控制台，出问题只能靠文件） */
    if (/^\[(tile|launch)\]/.test(String(message))) trace(String(message));
  });
  w.webContents.on("render-process-gone", (_e, d) => console.error(tag + "[renderer gone] " + JSON.stringify(d)));
  w.webContents.on("did-fail-load", (_e, code, desc) => console.error(tag + "[load fail] " + code + " " + desc));

  w.once("ready-to-show", () => {
    w.showInactive();
    if (process.env.NEWTAB_DEVTOOLS === "1" || process.argv.includes("--devtools")) {
      w.webContents.openDevTools({ mode: "detach" });
    }
  });

  // 记住位置（普通窗用得到；桌面模式永远贴满整块屏）
  const remember = () => {
    if (!w || w.isDestroyed() || winCfg.mode === "desktop" || index !== 0) return;
    const b = w.getBounds();
    saveWinCfg({ x: b.x, y: b.y, w: b.width, h: b.height });
  };
  w.on("moved", remember);
  w.on("resized", remember);

  w.on("closed", () => {
    wins = wins.filter((x) => x !== w);
    if (win === w) win = wins[0] || null;
    if (!wins.length) stopCursorWatch();
  });

  // 页面里的外链走系统浏览器，不在应用内开新窗
  w.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });

  /* 兜底：不许页面把自己导航走。
     出现过的情况是点一个「网址」磁贴，<a href> 直接把整个桌面窗口导航成了那个网站，
     看着就像"在底层打开了浏览器"，而卡片全没了。这里把一切非本页的导航都拦住，
     http(s) 交给系统浏览器。 */
  w.webContents.on("will-navigate", (e, url) => {
    try {
      if (url === w.webContents.getURL()) return;                 // 同页刷新，放行
      if (url.startsWith("file://") && url.split("?")[0] === "file:///" + PAGE.replace(/\\/g, "/")) return;
    } catch (err) { /* 忽略 */ }
    e.preventDefault();
    if (/^https?:/i.test(url)) shell.openExternal(url);
    console.log("[nav] 已拦截页面内跳转 → " + url);
  });

  if (isDesk) {
    // 延迟到 show 之后再摆层，此时 HWND 才稳定
    w.once("show", () => {
      const D = require("./desktop");
      try {
        w.setOpacity(Math.max(0.2, Math.min(1, winCfg.opacity == null ? 1 : winCfg.opacity)));
        if (winCfg.layer === "wallpaper") {
          D.pin(w, winCfg);
        } else {
          D.bottom(w);
          // 默认让鼠标穿透到桌面图标；指针挪到卡片上时由页面把窗口恢复成可交互
          w.setIgnoreMouseEvents(true, { forward: true });
          startCursorWatch();
        }
      } catch (e) {
        console.error(tag + "[desktop] 摆层失败，降级为普通窗：" + (e && e.message));
      }
    });
    if (winCfg.layer !== "wallpaper") {
      // 被别的窗口压住不用管；自己一旦被抬起就重新压回底部
      w.on("focus", () => { try { require("./desktop").bottom(w); } catch (e) { /* 忽略 */ } });
    }
  }
  return w;
}

/* 建齐所有窗口。返回主屏那个（老代码里的 win）。 */
function createWindow() {
  dispTable = sortedDisplays();
  const isDesk = winCfg.mode === "desktop";
  const list = isDesk ? selectedDisplays() : [screen.getPrimaryDisplay()];
  win = null;
  list.forEach((d) => {
    const idx = Math.max(0, dispTable.findIndex((x) => x.id === d.id));
    const w = createWindowFor(d, idx);
    wins.push(w);
    if (!win) win = w;
  });
  if (!win) {   // 兜底：screen 还没就绪时至少得有一个窗
    wins.push(createWindowFor(screen.getPrimaryDisplay(), 0));
    win = wins[0];
  }
  return win;
}

/* --probe-hover：桌面模式下每隔 400ms 报一次「窗口当前是穿透还是可交互」，
   用来在实机上验证鼠标穿透切换有没有生效（配合外部移动光标做 A/B 对比）。 */
/* --click-probe：验证「该穿透时真的穿透」
   以前有个真 bug：光标移出窗口时主进程不再推坐标，页面停在上一次的状态
   （最后停在卡片上就一直是可交互），表现就是「屏幕上有块地方点不到」。
   这里真的挪系统光标，再读我们自己窗口的 WS_EX_TRANSPARENT 看它跟不跟手。 */
function maybeClickProbe() {
  if (!process.argv.includes("--click-probe")) return false;
  const koffi = require("koffi");
  const u = koffi.load("user32.dll");
  u.func("bool SetProcessDPIAware()")();
  const SetCursorPos = u.func("bool SetCursorPos(int x, int y)");

  const TRANSPARENT = 0x20;
  const hwndOf = (w) => {
    const buf = w.getNativeWindowHandle();
    return buf.length >= 8 ? buf.readBigUInt64LE(0) : BigInt(buf.readUInt32LE(0));
  };
  const GetWindowLongPtrW = u.func("intptr_t GetWindowLongPtrW(intptr_t h, int idx)");
  const exOf = (w) => {
    try { return Number(GetWindowLongPtrW(hwndOf(w), -20)) >>> 0; } catch (e) { return 0; }
  };
  const res = [];
  const check = (name, ok, detail) => {
    res.push(ok);
    console.log((ok ? "  PASS " : "  FAIL ") + name + (detail ? "  [" + detail + "]" : ""));
  };

  win.webContents.once("did-finish-load", async () => {
    await new Promise((r) => setTimeout(r, 2500));
    /* 选「有卡片的那块屏」来测：卡片可能全在副屏，拿错窗口就永远命中不到卡片 */
    let w = null;
    for (const cand of wins) {
      if (!cand || cand.isDestroyed()) continue;
      try {
        const n = await cand.webContents.executeJavaScript("document.querySelectorAll('.card').length", true);
        if (n > 0) { w = cand; break; }
      } catch (e) { /* 换下一个 */ }
    }
    if (!w) w = wins[0];
    if (!w) { console.log("CLICKTHROUGH: FAIL (没有窗口)"); app.exit(1); return; }
    const b = w.getContentBounds();

    /* 关键：先停掉真实光标的轮询，否则它 50ms 一次把我们推的坐标盖掉（探针才会「怎么推都不动」） */
    stopCursorWatch();
    /* 直接用主进程 → 页面的那条真实通道推坐标（不依赖系统光标，沙箱里 SystemCursor 不一定让动） */
    const diag = await w.webContents.executeJavaScript(`(function(){
      var el = document.elementFromPoint(120,120);
      var L = window.__NT_DESKTOP_LAYER;
      return {
        mode: document.documentElement.getAttribute("data-nt-mode"),
        noLayer: !!window.__NT_NO_MOUSE_LAYER,
        hasLayer: !!L,
        ignoring: L ? L.isIgnoring() : null,
        stats: L ? L.stats : null,
        under: el ? (el.className && el.className.toString ? el.className.toString() : el.tagName) : "(null)",
        cards: document.querySelectorAll(".card").length,
        firstCard: (function(){ var c = document.querySelector(".card"); if (!c) return null; var r = c.getBoundingClientRect(); return [Math.round(r.x),Math.round(r.y),Math.round(r.width),Math.round(r.height)]; })(),
        view: [window.innerWidth, window.innerHeight]
      };
    })()`, true);
    console.log("[diag] " + JSON.stringify(diag));    const send = (x, y) => { try { w.webContents.send("nt:cursor", { x, y }); } catch (e) { /* 忽略 */ } };
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));

    /* 1) 找一个「真的空白」的点（右下角可能压着提示条/引导块）→ 应该穿透 */
    const blank = await w.webContents.executeJavaScript(`(function(){
      var HOT = ".card, .topbar, .modal-mask, .empty-guide, .banner, .toast, .modal";
      for (var y = window.innerHeight - 30; y > 20; y -= 40) {
        for (var x = window.innerWidth - 30; x > 20; x -= 40) {
          var el = document.elementFromPoint(x, y);
          if (el && !el.closest(HOT)) return [x, y];
        }
      }
      return null;
    })()`, true) || [b.width - 40, b.height - 40];
    send(blank[0], blank[1]);
    await wait(600);
    let ex = exOf(w);
    check("光标在空白处 → 窗口穿透", (ex & TRANSPARENT) !== 0, "ex=0x" + ex.toString(16));

    /* 2) 压在卡片上 → 可交互（用第一张卡片的中心，不能写死坐标） */
    send(diag.firstCard ? diag.firstCard[0] + Math.round(diag.firstCard[2] / 2) : 120,
         diag.firstCard ? diag.firstCard[1] + Math.round(diag.firstCard[3] / 2) : 120);
    await wait(600);
    ex = exOf(w);
    const d2 = await w.webContents.executeJavaScript("JSON.stringify({i: window.__NT_DESKTOP_LAYER && window.__NT_DESKTOP_LAYER.isIgnoring(), s: window.__NT_DESKTOP_LAYER && window.__NT_DESKTOP_LAYER.stats})", true);
    check("光标压在卡片上 → 恢复可交互", (ex & TRANSPARENT) === 0, "ex=0x" + ex.toString(16) + " page=" + d2);

    /* 3) 主进程推 -1,-1（光标离开了窗口）→ 必须立刻恢复穿透。这条就是当初那个 bug */
    send(-1, -1);
    await wait(400);
    ex = exOf(w);
    check("光标离开窗口(推 -1) → 立刻恢复穿透", (ex & TRANSPARENT) !== 0, "ex=0x" + ex.toString(16));

    /* 4) 看门狗：压到卡片上之后什么都不推，800ms 后要自己让开 */
    send(diag.firstCard ? diag.firstCard[0] + Math.round(diag.firstCard[2] / 2) : 120,
         diag.firstCard ? diag.firstCard[1] + Math.round(diag.firstCard[3] / 2) : 120);
    await wait(500);
    const before = exOf(w);
    await wait(1600);
    const after = exOf(w);
    check("命中后停止推坐标 → 看门狗把它放回穿透",
      (before & TRANSPARENT) === 0 && (after & TRANSPARENT) !== 0,
      "before=0x" + before.toString(16) + " after=0x" + after.toString(16));
    const bad = res.filter((x) => !x).length;
    console.log(bad ? "CLICKTHROUGH: FAIL (" + bad + " 项)" : "CLICKTHROUGH: PASS (" + res.length + " 项)");
    releaseDesktop();
    app.exit(bad ? 1 : 0);
  });
  return true;
}

function maybeProbeHover() {
  if (!process.argv.includes("--probe-hover")) return;
  let n = 0;
  const timer = setInterval(async () => {
    n++;
    let state = "n/a";
    try {
      state = await win.webContents.executeJavaScript(
        "(function(){var L=window.__NT_DESKTOP_LAYER;if(!L)return 'no-layer';" +
        "return (L.isIgnoring()?'ignore':'hit')+' moves='+L.stats.moves+' hits='+L.stats.hits+" +
        "' last='+L.stats.lastXY+' el='+L.stats.lastEl;})()", true);
    } catch (e) { state = "err:" + e.message; }
    let cursor = "";
    try { cursor = JSON.stringify(screen.getCursorScreenPoint()); } catch (e) { /* 忽略 */ }
    console.log("[hover] t=" + (n * 400) + "ms state=" + state + " cursor=" + cursor);
    if (n >= 30) { clearInterval(timer); app.exit(0); }
  }, 400);
}

/* ---------------- 托盘 ----------------
   桌面模式下窗口不占任务栏、顶栏又默认收起，托盘就是唯一入口：
   编辑布局、切界面模式、切层级、打开数据目录、退出。 */
let tray = null;

function trayIcon() {
  const p = path.join(SRC, "icons", "icon32.png");
  const img = nativeImage.createFromPath(p);
  return img.isEmpty() ? nativeImage.createEmpty() : img.resize({ width: 16, height: 16 });
}

/* 广播给所有窗口（多屏时每个屏上的页面都要跟着动） */
function sendToPage(channel, payload) {
  wins.forEach((w) => { if (w && !w.isDestroyed()) w.webContents.send(channel, payload); });
}

/* 需要重启才生效的设置（渲染方式这类必须在 ready 之前决定的）：存盘 + 重启自己 */
function relaunchWith(patch) {
  saveWinCfg(patch);
  console.log("[app] 设置已保存，重启生效：" + JSON.stringify(patch));
  app.relaunch();
  app.exit(0);
}

function rebuildTrayMenu() {
  if (!tray) return;
  const isDesk = winCfg.mode === "desktop";
  const all = sortedDisplays();
  const chosen = (Array.isArray(winCfg.displays) && winCfg.displays.length) ? winCfg.displays : all.map((d, i) => i);
  const screenItems = [
    { label: "全部屏幕（" + all.length + " 块）", type: "checkbox", checked: chosen.length === all.length,
      click: () => { saveWinCfg({ displays: [] }); recreateWindow(); rebuildTrayMenu(); } }
  ].concat(all.map((d, i) => ({
    label: "屏幕 " + (i + 1) + (d.id === screen.getPrimaryDisplay().id ? "（主屏）" : "") +
      " · " + d.bounds.width + "×" + d.bounds.height + " @ " + d.bounds.x + "," + d.bounds.y,
    type: "checkbox",
    enabled: isDesk,
    checked: chosen.indexOf(i) >= 0,
    click: () => {
      const set = chosen.slice();
      const at = set.indexOf(i);
      if (at >= 0) { if (set.length > 1) set.splice(at, 1); }
      else set.push(i);
      saveWinCfg({ displays: set.length === all.length ? [] : set });
      recreateWindow();
      rebuildTrayMenu();
    }
  })));

  const menu = Menu.buildFromTemplate([
    { label: "显示 / 隐藏窗口", click: () => {
      if (!wins.length) return createWindow();
      const anyVisible = wins.some((w) => w && !w.isDestroyed() && w.isVisible());
      wins.forEach((w) => {
        if (!w || w.isDestroyed()) return;
        if (anyVisible) w.hide();
        else { w.showInactive(); if (isDesk && winCfg.layer !== "wallpaper") setTimeout(() => require("./desktop").bottom(w), 60); }
      });
    } },
    { label: "编辑布局（Ctrl+Alt+E）", click: () => sendToPage("nt:toggle-edit") },
    { label: "立即刷新数据（Ctrl+Alt+R）", click: () => sendToPage("nt:refresh") },
    /* 收纳模式（v1.7.0）：从屏幕下沿滑出的一块面板，放卡片 + 快捷方式 + 文件夹。
       快捷键唤出，鼠标在哪块屏就出在哪块屏。 */
    { type: "separator" },
    { label: "收纳模式（" + (drawerCfg().hotkey || "Alt+X") + "）", click: () => drawer.toggle() },
    { label: "收纳模式设置…", click: () => drawer.show("settings") },
    { label: "打开收纳文件夹", click: () => shell.openPath(drawer.rootDir()) },
    { type: "separator" },
    { label: "桌面层级：置底（可点、可滚轮）", type: "radio", enabled: isDesk,
      checked: winCfg.layer !== "wallpaper",
      click: () => { saveWinCfg({ layer: "bottom" }); recreateWindow(); rebuildTrayMenu(); } },
    { label: "桌面层级：壁纸层（只展示，不响应鼠标）", type: "radio", enabled: isDesk,
      checked: winCfg.layer === "wallpaper",
      click: () => { saveWinCfg({ layer: "wallpaper" }); recreateWindow(); rebuildTrayMenu(); } },
    { type: "separator" },
    { label: "覆盖屏幕", submenu: screenItems },
    { label: "渲染方式", submenu: [
      { label: "硬件合成（默认，省 CPU）", type: "radio", checked: winCfg.render !== "software",
        click: () => relaunchWith({ render: "auto" }) },
      { label: "软件合成（透明窗偶发白闪时用）", type: "radio", checked: winCfg.render === "software",
        click: () => relaunchWith({ render: "software" }) }
    ] },
    /* 副屏发黑的急救项：壁纸层 / 驱动抽风导致某块屏不重绘时，点一下让 Explorer 全屏重画 */
    { label: "刷新桌面（副屏发黑时点我）", click: () => { try { require("./desktop").repaintDesktop(); } catch (e) { /* 忽略 */ } } },
    { type: "separator" },
    /* 排查「屏幕上有块地方点不到」用的开关：
       关掉鼠标接管 = 整窗永久穿透（卡片就点不动了），能立刻判断死区是不是我们造成的。 */
    { label: "鼠标接管（卡片可交互）", type: "checkbox", checked: mouseTakeover, enabled: isDesk,
      click: () => {
        mouseTakeover = !mouseTakeover;
        if (!mouseTakeover) forceAllIgnore();
        rebuildTrayMenu();
        trace("[mouse] 鼠标接管=" + (mouseTakeover ? "开" : "关（整窗永久穿透）"));
      } },
    { type: "separator" },
    { label: "打开数据目录", click: () => shell.openPath(DATA_DIR) },
    { label: "退出", click: () => app.quit() }
  ]);
  tray.setContextMenu(menu);
  tray.setToolTip("HitdesKardsFlash · 桌面模式 · " + wins.length + " 屏 · 收纳模式 " + (drawerCfg().hotkey || "Alt+X"));
}

function createTray() {  if (tray) return;
  try {
    tray = new Tray(trayIcon());
    rebuildTrayMenu();
    tray.on("click", () => {
      if (!wins.length) return createWindow();
      wins.forEach((w) => {
        if (!w || w.isDestroyed()) return;
        w.showInactive();
        if (winCfg.mode === "desktop" && winCfg.layer !== "wallpaper") {
          setTimeout(() => { try { require("./desktop").bottom(w); } catch (e) { /* 忽略 */ } }, 60);
        }
      });
    });
  } catch (e) {
    console.error("[tray] 托盘创建失败：" + (e && e.message));
  }
}
/* 退出 / 重建窗口前必须做的收尾：把窗口从壁纸层摘回来，并让桌面重画一次。
   壁纸层的 WorkerW 是整个虚拟桌面的宿主，多屏时窗口被 SetParent 进去后，
   Explorer 可能不再重绘主屏以外那块 —— 表现就是「副屏黑的、主屏正常」。
   app.exit() 不会触发 will-quit，所以截图 / 自检这些提前退出的路径也要显式调它。 */
function releaseDesktop() {
  try {
    const D = require("./desktop");
    wins.forEach((w) => { if (w && !w.isDestroyed()) D.unpin(w); });
    if (D.isPinned && D.isPinned()) D.repaintDesktop();
  } catch (e) { /* 忽略 */ }
}

function recreateWindow() {
  const old = wins.slice();
  releaseDesktop();
  wins = [];
  win = null;
  old.forEach((w) => { if (w && !w.isDestroyed()) w.destroy(); });
  setTimeout(() => { createWindow(); }, 80);
}

/* ---------------- IPC ---------------- */
ipcMain.handle("store:get", (_e, keys) => {
  const all = readJson(STORE_FILE, {});
  const list = Array.isArray(keys) ? keys : (keys == null ? Object.keys(all) : [keys]);
  const out = {};
  list.forEach((k) => { if (k in all) out[k] = all[k]; });
  return out;
});

ipcMain.handle("store:set", (e, obj) => {
  const all = readJson(STORE_FILE, {});
  Object.assign(all, obj || {});
  writeJsonAtomic(STORE_FILE, all);
  /* 多屏时每个屏一个窗口，各自持有一份配置副本：谁写了盘就通知其它窗口重新载入，
     否则在 1 号屏加的卡片，2 号屏上永远看不到。 */
  const sender = e && e.sender;
  wins.forEach((w) => {
    if (!w || w.isDestroyed() || w.webContents === sender) return;
    try { w.webContents.send("store:changed"); } catch (err) { /* 忽略 */ }
  });
  return true;
});

ipcMain.handle("store:raw", () => readJson(STORE_FILE, {}));

ipcMain.handle("app:info", () => ({
  version: app.getVersion(),
  dataDir: DATA_DIR,
  storeFile: STORE_FILE,
  electron: process.versions.electron,
  mode: winCfg.mode,
  showTopbar: winCfg.showTopbar
}));

ipcMain.handle("win:mode", (_e, mode) => {
  const next = mode === "desktop" ? "desktop" : "window";
  if (winCfg.mode !== next) {
    saveWinCfg({ mode: next });
    // 模式差异太大（透明/边框/任务栏/置底），直接重建窗口最稳
    recreateWindow();
  }
  return winCfg;
});

ipcMain.handle("win:layer", (_e, layer) => {
  const next = layer === "wallpaper" ? "wallpaper" : "bottom";
  saveWinCfg({ layer: next });
  if (winCfg.mode === "desktop") recreateWindow();
  return winCfg;
});

ipcMain.handle("win:config", (_e, patch) => {
  const next = saveWinCfg(patch);
  wins.forEach((w) => {
    if (!w || w.isDestroyed()) return;
    if ("opacity" in (patch || {})) w.setOpacity(Math.max(0.2, Math.min(1, next.opacity)));
    if ("clickThrough" in (patch || {})) w.setIgnoreMouseEvents(!!next.clickThrough, { forward: true });
  });
  return next;
});

ipcMain.handle("win:close", () => { if (win) win.close(); });
ipcMain.handle("win:minimize", () => { if (win) win.minimize(); });
ipcMain.handle("app:quit", () => app.quit());

/* 本机实测：`shell.openExternal("https://…")` 会「成功返回」但浏览器根本不启动
   （URL 关联走 ShellExecute，某些机器上 MSEdgeHTM 这条路是哑的）。
   所以网址一律先自己找到默认浏览器的 exe 直接 spawn，再退回 openExternal。 */
function defaultBrowserExe() {
  try {
    const out = execFileSync("reg", ["query", "HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https\\UserChoice", "/v", "ProgId"], { encoding: "utf8" });
    const progId = (out.match(/ProgId\s+REG_SZ\s+(\S+)/) || [])[1];
    if (!progId) return null;
    const cmd = execFileSync("reg", ["query", "HKCR\\" + progId + "\\shell\\open\\command", "/ve"], { encoding: "utf8" });
    const line = (cmd.match(/REG_SZ\s+(.+)$/m) || [])[1];
    if (!line) return null;
    const quoted = line.match(/^"([^"]+)"/);
    const bare = line.match(/^(\S+?\.exe)/i);
    const exe = (quoted && quoted[1]) || (bare && bare[1]);
    return exe && fs.existsSync(exe) ? exe : null;
  } catch (e) { return null; }
}

/* ---- 把刚起来的浏览器窗口提到前台 ----
   从后台进程 spawn 出来的浏览器不会被允许抢焦点，窗口就停在别的窗口后面；
   极端情况下（窗口被挂到 WorkerW 里）还会掉到桌面底下。这里主动捞一把。 */
function browserPids() {
  const set = new Set();
  for (const n of ["msedge.exe", "chrome.exe", "firefox.exe", "brave.exe"]) {
    try {
      const out = execFileSync("tasklist", ["/FI", "IMAGENAME eq " + n, "/FI", "STATUS eq Running", "/FO", "CSV", "/NH"], { encoding: "utf8" });
      out.split(/\r?\n/).forEach((l) => {
        const m = l.match(/"([^"]+)","(\d+)"/);
        if (m && /\.exe$/i.test(m[1])) set.add(Number(m[2]));
      });
    } catch (e) { /* 换下一个 */ }
  }
  return set;
}

/* koffi 的 struct 是**全局按名字注册**的：同一个名字注册两次会抛
   `Duplicate type name 'RECT'`（desktop.js 里也有一份 RECT），
   所以这里用独立的类型名，并且整个 API 只初始化一次、之后复用。 */
let RAISE_API = null;
function raiseApi() {
  if (RAISE_API) return RAISE_API;
  let koffi;
  try { koffi = require("koffi"); } catch (e) { return null; }
  let u;
  try { u = koffi.load("user32.dll"); } catch (e) { return null; }
  try {
    const rectT = koffi.struct("NT_RAISE_RECT", { left: "int32_t", top: "int32_t", right: "int32_t", bottom: "int32_t" });
    RAISE_API = {
      koffi,
      EnumWindows: u.func("bool EnumWindows(void *cb, intptr_t l)"),
      GetWindowThreadProcessId: u.func("uint32_t GetWindowThreadProcessId(intptr_t h, _Out_ uint32_t *pid)"),
      GetParent: u.func("intptr_t GetParent(intptr_t h)"),
      SetParent: u.func("intptr_t SetParent(intptr_t h, intptr_t p)"),
      ShowWindow: u.func("bool ShowWindow(intptr_t h, int cmd)"),
      SetForegroundWindow: u.func("bool SetForegroundWindow(intptr_t h)"),
      BringWindowToTop: u.func("bool BringWindowToTop(intptr_t h)"),
      GetWindowRect: u.func("bool GetWindowRect(intptr_t h, _Out_ NT_RAISE_RECT *r)"),
      proto: koffi.proto("bool", ["intptr_t", "intptr_t"])
    };
  } catch (e) {
    trace("[launch] 提窗 API 初始化失败 " + e.message);
    RAISE_API = null;
  }
  return RAISE_API;
}

function raiseBrowserWindows(pids) {
  if (!pids || !pids.size) return 0;
  const api = raiseApi();
  if (!api) return 0;
  const { koffi, EnumWindows, GetWindowThreadProcessId, GetParent, SetParent, ShowWindow,
    SetForegroundWindow, BringWindowToTop, GetWindowRect, proto } = api;
  let n = 0;
  const cb = koffi.register(function (h) {
    const pidb = Buffer.alloc(4);
    GetWindowThreadProcessId(h, pidb);
    if (!pids.has(pidb.readUInt32LE(0))) return true;
    const r = {};
    if (!GetWindowRect(h, r)) return true;
    if (r.right - r.left < 200 || r.bottom - r.top < 200) return true;  // 只要主窗口
    try {
      const par = GetParent(h);
      if (par) SetParent(h, 0);           // 被挂到 WorkerW/桌面里的，先摘出来
      ShowWindow(h, 9);                    // SW_RESTORE
      BringWindowToTop(h);
      SetForegroundWindow(h);
      n++;
    } catch (e) { /* 忽略 */ }
    return true;
  }, koffi.pointer(proto));
  try { EnumWindows(cb, 0); } catch (e) { /* 忽略 */ }
  koffi.unregister(cb);
  return n;
}

/* 启动前后对比 PID，把「新出现的浏览器」窗口提到前台 */
async function withRaisedBrowser(fn) {
  const before = browserPids();
  const r = await fn();
  if (r && r.ok) {
    for (let i = 0; i < 6; i++) {
      await new Promise((res) => setTimeout(res, 400));
      const now = browserPids();
      const fresh = new Set([...now].filter((p) => !before.has(p)));
      if (fresh.size) {
        const n = raiseBrowserWindows(fresh);
        trace("[launch] 已把浏览器窗口提到前台（窗口数=" + n + "，新进程=" + fresh.size + "）");
        break;
      }
    }
  }
  return r;
}
/* 有没有任意一个浏览器进程在跑（用来判断「说成功」是不是真的成功） */
function anyBrowserRunning() {
  const names = ["msedge.exe", "chrome.exe", "firefox.exe", "brave.exe", "360se.exe", "QQBrowser.exe"];
  for (const n of names) {
    try {
      const out = execFileSync("tasklist", ["/FI", "IMAGENAME eq " + n, "/NH"], { encoding: "utf8" });
      if (out.split(/\r?\n/).some((l) => l.toLowerCase().includes(n.toLowerCase()))) return n;
    } catch (e) { /* 换下一个 */ }
  }
  return null;
}
function spawnDetached(exe, args) {
  const p = spawn(exe, args, { detached: true, stdio: "ignore", windowsHide: false });
  p.on("error", (e) => {
    console.log("[launch] spawn 失败 " + e.message + " ← " + exe);
    trace("[launch] spawn 失败 " + e.message + " ← " + exe);
  });
  p.unref();
}

/* 启动一个进程并观察 1.4 秒：立刻退出（非 0）就当失败，能活下来就算成了。
   Chromium 系浏览器在 profile 锁拿不到时会「秒退」（exit code 21），
   所以光看 spawn 成功不够，得看它有没有活下来。 */
function spawnAndWatch(exe, args, ms) {
  return new Promise((resolve) => {
    let settled = false;
    let child;
    try {
      child = spawn(exe, args, { detached: true, stdio: "ignore" });
    } catch (e) {
      trace("[launch] spawn 抛异常 " + e.message + " ← " + exe);
      return resolve(false);
    }
    child.on("error", (e) => {
      if (settled) return;
      settled = true;
      trace("[launch] spawn 失败 " + e.message + " ← " + exe);
      resolve(false);
    });
    child.on("exit", (code) => {
      if (settled) return;
      settled = true;
      /* code=0 也算成功：浏览器把 URL 交给已经在跑的实例后会正常退出 */
      if (code === 0) { resolve(true); return; }
      trace("[launch] 秒退 code=" + code + " ← " + exe);
      resolve(false);
    });
    child.unref();
    setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(true);
    }, ms);
  });
}
/* 打开外部程序的统一入口（磁贴功能已移除，目前只有 shell:openpath 这个 IPC 在用，
   留着是因为「怎么在这台机器上把浏览器拉起来」这段经验很难得，见 交接.md） */
async function openTarget(target) {
  const t = String(target || "");
  if (!t) { console.log("[launch] 空目标，忽略"); return { ok: false, error: "空目标" }; }
  try {
    if (/^https?:/i.test(t)) {
      /* 顺序是有讲究的：先用「你原来的浏览器配置」试两条路（直接起 exe / 交给 shell 关联），
         都不行才退回临时 profile。临时 profile 虽然能开窗，但看不到你的书签和登录态，
         能不用就不用。本机实测 shell.openExternal 会「成功返回」却不启动浏览器，所以放最后。 */
      const canUseReal = ENV_REPORT.edgeWritable !== false;
      const exe = defaultBrowserExe();
      /* 启动时已经探明「这个身份碰不了 Edge 配置目录」的话，直接起 exe 必然秒退 21，
         白等 1.4 秒。跳过它，先去 rundll32（那是走系统 shell 关联，有机会用你的配置）。 */
      if (exe && canUseReal) {
        const ok = await spawnAndWatch(exe, [t], 1400);
        if (ok) {
          console.log("[launch] 浏览器(exe) " + exe + " ← " + t);
          trace("[launch] 浏览器(exe) " + exe + " ← " + t);
          return { ok: true, how: "browser-exe" };
        }
        trace("[launch] 直接启动浏览器失败，改用 rundll32 ← " + t);
      }
      /* 身份受限时 rundll32 也只是把「Edge 打不开配置目录」的对话框再弹一次（那两扇「无标题」窗口就是它），跳过后直接走临时 profile。 */
      const r2 = canUseReal && (await spawnAndWatch("rundll32.exe", ["url.dll,FileProtocolHandler", t], 1400));
      if (r2) {
        /* rundll32 活得久 ≠ 浏览器起来了：等 2.5 秒确认真有浏览器进程，再报成功 */
        let who = null;
        for (let i = 0; i < 5 && !who; i++) { await new Promise((r) => setTimeout(r, 500)); who = anyBrowserRunning(); }
        if (who) {
          console.log("[launch] 浏览器(rundll32) 已启动 " + who + " ← " + t);
          trace("[launch] 浏览器(rundll32) 已启动 " + who + " ← " + t);
          return { ok: true, how: "rundll32", browser: who };
        }
        trace("[launch] rundll32 没换来浏览器进程，继续兜底 ← " + t);
      }
      if (exe) {
        /* 最后才用临时 profile：能保证「点了有反应」，但不带你原来的配置，得说清楚 */
        const prof = path.join(DATA_DIR, "browser-profile");
        try { fs.mkdirSync(prof, { recursive: true }); } catch (e) { /* 忽略 */ }
        const ok2 = await spawnAndWatch(exe, ["--user-data-dir=" + prof, t], 2200);
        if (ok2 && anyBrowserRunning()) {
          console.log("[launch] 浏览器(临时 profile) " + prof + " ← " + t);
          trace("[launch] 浏览器(临时 profile) " + prof + " ← " + t);
          sendToPage("nt:toast", {
            text: "当前实例权限不够，只能用临时浏览器配置：书签/登录态不在这里。想让磁贴用你自己的 Edge，请自己双击「启动-桌面模式.cmd」重启。",
            kind: "warn"
          });
          return { ok: true, how: "browser-profile", profile: prof };
        }
        trace("[launch] 临时 profile 也没起来，继续兜底 ← " + t);
      }
      const r3 = await shell.openExternal(t);
      console.log("[launch] shell.openExternal ← " + t);
      trace("[launch] shell.openExternal ← " + t);
      return { ok: true, how: "shell" };
    }
    /* 程序/脚本直接 spawn，比 openPath 多一层可控性；其余交给系统默认处理 */
    if (/\.(exe|bat|cmd)$/i.test(t) && fs.existsSync(t)) {
      if (/\.exe$/i.test(t)) {
        spawnDetached(t, []);
        console.log("[launch] 已启动(exe) ← " + t);
        trace("[launch] 已启动(exe) ← " + t);
        return { ok: true, how: "spawn" };
      }
      spawnDetached("cmd.exe", ["/c", "start", "", t]);
      console.log("[launch] 已启动(cmd) ← " + t);
      trace("[launch] 已启动(cmd) ← " + t);
      return { ok: true, how: "cmd" };
    }
    const err = await shell.openPath(t);
    console.log("[launch] " + (err ? "失败 " + err : "已启动") + " ← " + t);
    trace("[launch] " + (err ? "失败 " + err : "已启动") + " ← " + t);
    return { ok: !err, error: err || "" };
  } catch (e) {
    const msg = String((e && e.message) || e);
    console.log("[launch] 异常 " + msg + " ← " + t);
    trace("[launch] 异常 " + msg + " ← " + t);
    return { ok: false, error: msg };
  }
}

/* 连点保护：同一条目标 1.5 秒内只认真一次。
   否则手快点八下就是八次「起 Edge → 秒退 → 兜底」，既卡又开出一堆窗口。 */
let lastLaunchTarget = "";
let lastLaunchAt = 0;
ipcMain.handle("shell:openpath", (_e, target) => {
  const t = String(target || "");
  const now = Date.now();
  if (t && t === lastLaunchTarget && now - lastLaunchAt < 1500) {
    trace("[launch] 连点忽略 ← " + t);
    return { ok: true, how: "debounced" };
  }
  lastLaunchTarget = t;
  lastLaunchAt = now;
  return withRaisedBrowser(() => openTarget(t));
});

/* 页面侧想知道自己这块屏的序号与总数（决定渲染哪些卡片） */
ipcMain.handle("app:display", (e) => {
  const w = BrowserWindow.fromWebContents(e.sender);
  const i = wins.indexOf(w);
  return { index: i < 0 ? 0 : i, total: wins.length, displays: dispTable.map((d) => ({ id: d.id, bounds: d.bounds, primary: d.id === screen.getPrimaryDisplay().id })) };
});

/* 桌面模式的「点得动卡片、点得穿空白」：
   平时整个窗口 setIgnoreMouseEvents(true, {forward:true})，鼠标事件穿透到桌面图标；
   渲染进程用 elementFromPoint 判断指针是不是落在卡片 / 弹窗上，落在上面就临时恢复可交互。

   注意：实测 forward:true 在这种窗上并不会把 mousemove 送进页面（页面里 moves 恒为 0），
   所以不能指望事件：主进程自己按 50ms 轮询光标，把窗口内坐标推给页面去做命中测试。 */
ipcMain.handle("win:mouse", (e, ignore) => {
  const w = BrowserWindow.fromWebContents(e.sender);
  if (!w || w.isDestroyed()) return false;
  /* 接管开关关掉时，页面怎么请求都保持穿透（诊断「死区是不是我们造成的」用） */
  const next = mouseTakeover ? !!ignore : true;
  try { w.setIgnoreMouseEvents(next, { forward: true }); } catch (err) { /* 忽略 */ }
  return true;
});

/* 关掉接管：把所有窗强制设成穿透 */
function forceAllIgnore() {
  wins.forEach((w) => {
    if (!w || w.isDestroyed()) return;
    try { w.setIgnoreMouseEvents(true, { forward: true }); } catch (e) { /* 忽略 */ }
  });
}

let mouseTakeover = true;
let cursorTimer = null;
function startCursorWatch() {
  if (cursorTimer) return;
  cursorTimer = setInterval(() => {
    let p;
    try { p = screen.getCursorScreenPoint(); } catch (e) { return; }
    wins.forEach((w) => {
      if (!w || w.isDestroyed() || !w.isVisible()) return;
      let b;
      try { b = w.getContentBounds(); } catch (e) { return; }
      /* 光标在窗口外也要推一次（-1,-1）：页面收到就把窗口恢复成「穿透」。
         以前外面直接 return，页面会停在最后一次的状态 —— 如果最后停在卡片上
         （可交互），那块窗口就一直在吃鼠标，表现就是「屏幕上有块地方点不到」。 */
      const inside = p.x >= b.x && p.y >= b.y && p.x < b.x + b.width && p.y < b.y + b.height;
      try {
        w.webContents.send("nt:cursor", inside ? { x: p.x - b.x, y: p.y - b.y } : { x: -1, y: -1 });
      } catch (e) { /* 页面还没就绪 */ }
    });
  }, 20);   /* 20ms：50ms 时手快的一下点击可能正好落在两次轮询之间，穿透给了桌面 */
}

function stopCursorWatch() {
  if (cursorTimer) { clearInterval(cursorTimer); cursorTimer = null; }
}

/* --shot=路径：启动后截一张图就退出（自检用，不进正式流程）
   --demo-wall=图片：截图前把那张图垫在页面最底下，模拟「卡片摆在壁纸上」的效果
   （桌面模式窗口是透明的，直接截会是一张空图）。 */
function maybeShot() {
  const arg = process.argv.find((a) => a.startsWith("--shot="));
  if (!arg) return;
  const out = path.resolve(arg.slice(7));
  const delay = Number((process.argv.find((a) => a.startsWith("--shot-delay=")) || "").slice(13)) || 4000;
  const wallArg = process.argv.find((a) => a.startsWith("--demo-wall="));
  setTimeout(async () => {
    try {
      const targets = wins.filter((w) => w && !w.isDestroyed());
      for (let i = 0; i < targets.length; i++) {
        const w = targets[i];
        try {
          if (wallArg) {
            const wall = path.resolve(wallArg.slice(12)).replace(/\\/g, "/");
            await w.webContents.executeJavaScript(
              "document.documentElement.style.setProperty('background', \"url('file:///" + wall + "') center/cover no-repeat, #0b1220\", 'important');" +
              "document.documentElement.style.setProperty('background-size', 'cover', 'important');",
              true
            );
            await new Promise((r) => setTimeout(r, 400));
          }
          /* --reveal-bar：截图时把编辑顶栏强制放下来（平时它要鼠标贴到屏幕最上方才出来） */
          if (process.argv.includes("--reveal-bar")) {
            await w.webContents.executeJavaScript(
              "document.documentElement.setAttribute('data-nt-bar', '1'); true", true
            );
            await new Promise((r) => setTimeout(r, 300));
          }
          // 多屏时每块屏各存一张：-d0 / -d1 …（单屏保持原路径）
          const one = targets.length > 1
            ? out.replace(/\.png$/i, "") + "-d" + i + ".png"
            : out;
          const img = await w.capturePage();
          fs.mkdirSync(path.dirname(one), { recursive: true });
          fs.writeFileSync(one, img.toPNG());
          console.log("[shot] " + one);
        } catch (e) {
          console.error("[shot] disp" + i + " " + e.message);
        }
      }
    } catch (e) {
      console.error("[shot] " + e.message);
    }
    releaseDesktop();
    app.exit(0);
  }, delay);
}

/* --selftest：在渲染进程里跑一段断言（卡片包导入 / 内置卡片 / 持久化），
   把结果打到 stdout 并截图，然后退出。用来证明「老功能在新外壳里没坏」。 */
const SELFTEST_JS = String.raw`
window.__NT_SELFTEST = true;   // 自检期间不许被别的窗口触发的重载打断
(async function () {
  const out = { steps: [], errors: [] };
  const add = (name, ok, extra) => out.steps.push({ name: name, ok: !!ok, extra: extra === undefined ? null : String(extra) });
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));

  add("chrome.storage 垫片", !!(window.chrome && window.chrome.storage && window.chrome.storage.local));
  add("CFG 已加载", !!(window.CFG && CFG.data && Array.isArray(CFG.data.cards)));
  add("CARDS 注册表（内置 7 种）", CARDS.list().length >= 7, CARDS.list().map(function (d) { return d.type; }).join(","));
  add("PACKS 引擎在", !!(window.PACKS && PACKS.importText));

  /* 说明：这个自检不依赖「上次运行留下的配置」，跑在全新 data/config.json 上也必须全绿。
     堆叠 → 落盘 → 读回 → 备份，这几步都放在下面「造出堆叠之后」再断言。 */

  const pack = {
    spec: "newtab-card-pack/1",
    name: "自检包", author: "selftest", version: "1.0.0",
    cards: [
      { type: "t-value", name: "步数", desc: "自检", size: [4, 2], minSize: [2, 2], widget: "value",
        params: [{ key: "main", label: "数值", source: "system.cpu_pct", format: "pct" }] },
      { type: "t-kv", name: "主机", desc: "自检", size: [4, 2], minSize: [2, 2], widget: "kv",
        params: [
          { key: "主机名", label: "主机名", source: "system.hostname", format: "raw" },
          { key: "运行", label: "运行", source: "system.uptime_s", format: "dur" }
        ] },
      { type: "t-bars", name: "条形", desc: "自检", size: [8, 2], minSize: [2, 2], widget: "bars",
        view: { key: "device" },
        source: "disks", params: [{ key: "v", label: "占比", source: "item.percent", format: "pct" }] }
    ]
  };
  const r = PACKS.importText(JSON.stringify(pack));
  add("JSON 卡片包导入", r && r.ok, r && (r.error || (r.types || []).join(",")));

  CFG.data.cards = [];
  const spec = [
    { type: "gauge", x: 0, y: 0, w: 4, h: 4, config: { metric: "cpu" } },
    { type: "trend", x: 4, y: 0, w: 8, h: 4 },
    { type: "host", x: 12, y: 0, w: 4, h: 4 },
    { type: "disks", x: 16, y: 0, w: 8, h: 4 },
    { type: "t-value", x: 0, y: 4, w: 4, h: 2 },
    { type: "t-kv", x: 4, y: 4, w: 4, h: 2 },
    { type: "t-bars", x: 8, y: 4, w: 8, h: 2 }
  ];
  spec.forEach(function (s) { CFG.addCard(s); });
  NT.syncCards();
  NT.updateAllCards(true);
  await sleep(600);
  add("卡片 DOM 数量", U.$$(".card", document.getElementById("grid")).length === spec.length,
    U.$$(".card", document.getElementById("grid")).length + "/" + spec.length);
  add("卡片包卡片已上屏", !!document.querySelector('[data-card-type="t-value"]'));
  add("Binder 零异常写入统计", typeof window.BIND_STATS === "object", JSON.stringify(window.BIND_STATS || {}));

  /* ---- 堆叠：把 3 张卡摞成一堆，验证「只显示一张 / 共用矩形 / 切换」 ---- */
  const gEl = document.getElementById("grid");
  const trio = ["t-value", "t-kv", "t-bars"].map(function (t) {
    return (CFG.data.cards || []).filter(function (c) { return c.type === t; })[0];
  }).filter(Boolean);
  add("找到 3 张卡做堆叠", trio.length === 3, trio.length);
  if (trio.length === 3) {
    const st = STACKS.create(trio[0]);
    trio.slice(1).forEach(function (c) { STACKS.join(c, st.id); });
    STACKS.syncAll();
    add("STACKS 引擎在", !!window.STACKS);
    add("堆叠成员数", STACKS.count(st) === 3, STACKS.count(st));
    const pick = function () {
      return trio.map(function (c) { return gEl.querySelector('[data-card-id="' + c.id + '"]'); });
    };
    add("堆叠：只显示 1 张", pick().filter(function (el) { return el && !el.classList.contains("stack-hidden"); }).length === 1);
    add("堆叠：成员共用矩形", trio.every(function (c) { return c.x === st.x && c.y === st.y && c.w === st.w; }),
      [st.x, st.y, st.w, st.h].join(","));
    add("堆叠：有指示点", !!pick()[0] && !!pick()[0].querySelector(".stack-dots .stack-dot"));
    const from = STACKS.get(st.id).active;
    STACKS.cycle(st.id, 1);
    await sleep(300);
    const vis = pick().filter(function (el) { return el && !el.classList.contains("stack-hidden"); });
    add("堆叠：切换后仍只有 1 张", vis.length === 1, vis.length);
    add("堆叠：确实换了一张", vis[0] && vis[0].dataset.cardId !== trio[from].id, vis[0] && vis[0].dataset.cardType);

    /* 滚轮切换：真派一个 wheel 事件到活动卡上（阈值 40，这里给 120） */
    const beforeWheel = STACKS.get(st.id).active;
    const activeEl = gEl.querySelector('[data-card-id="' + STACKS.members(st)[beforeWheel].id + '"]');
    if (activeEl) {
      activeEl.dispatchEvent(new WheelEvent("wheel", { deltaY: 120, bubbles: true, cancelable: true }));
      await sleep(120);
      add("滚轮切换堆叠", STACKS.get(st.id).active !== beforeWheel,
        beforeWheel + " -> " + STACKS.get(st.id).active);
    } else {
      add("滚轮切换堆叠", false, "找不到活动卡片元素");
    }
  }

  /* ---- 多屏：display 字段不是本屏的卡片不该渲染，也不该参与碰撞 ---- */
  const myDisp = window.NT_DISPLAY || 0;
  const other = CFG.addCard({ type: "t-value", x: 0, y: 30, w: 4, h: 2, display: myDisp + 1 });
  NT.syncCards();
  add("别的屏的卡片不在本屏渲染", !document.querySelector('[data-card-id="' + other.id + '"]'));
  const freeHere = GRID.firstFree(4, 2);
  add("别的屏的卡片不挤占本屏空位", !(freeHere.x === 0 && freeHere.y === 30), [freeHere.x, freeHere.y].join(","));
  CFG.removeCard(other.id);
  NT.syncCards();

  const ok = await CFG.save();
  add("配置落盘", ok);

  /* ---- 落盘读回：堆叠必须真的进了 storage（不是只在内存里） ---- */
  const back = await new Promise(function (res) {
    try {
      chrome.storage.local.get([CFG.STORE_KEY], function (v) { res((v && v[CFG.STORE_KEY]) || {}); });
    } catch (e) { res({}); }
  });
  add("堆叠已写进 storage", (back.stacks || []).length >= 1, (back.stacks || []).length);
  add("落盘的堆叠含 3 个成员", !!((back.stacks || [])[0] && (back.stacks[0].members || []).length === 3),
    (back.stacks || [])[0] ? (back.stacks[0].members || []).length : "-");
  const backCards = back.cards || [];
  add("成员的 stack 字段也落盘了", backCards.filter(function (c) { return !!c.stack; }).length === 3,
    backCards.filter(function (c) { return !!c.stack; }).length);

  /* ---- 备份里必须带上堆叠，否则换机导入后同一格的卡会全部摊开重叠 ---- */
  if (window.BACKUP) {
    const txt = BACKUP.toText({ name: "selftest" });
    const parsed = BACKUP.parse(txt);
    add("备份含堆叠组", Array.isArray(parsed.data.stacks) && parsed.data.stacks.length >= 1,
      parsed.data.stacks && parsed.data.stacks.length);

    /* ---- 两个数据源 + 每张卡片自己的刷新节奏 ---- */
    const srcs = CFG.data.bridge && CFG.data.bridge.sources;
    add("配置里有 server / pc 两个数据源",
      !!srcs && !!srcs.server && !!srcs.pc && Array.isArray(srcs.server.urls) && Array.isArray(srcs.pc.urls));

    const cards = CFG.data.cards || [];
    add("每张卡片都有合法的数据源字段",
      cards.length > 0 && cards.every(function (c) { return c.source === "server" || c.source === "pc"; }),
      cards.length ? NT.sourceOf(cards[0]) : "无卡片");

    add("每张卡片都有合法的刷新方式",
      cards.length > 0 && cards.every(function (c) {
        return c.refresh && ["auto", "interval", "hover"].indexOf(c.refresh.mode) >= 0 &&
          typeof c.refresh.ms === "number" && c.refresh.ms >= 500;
      }),
      cards.length ? cards[0].refresh.mode + "/" + cards[0].refresh.ms : "无卡片");

    const iv = cards.length ? NT.intervalOf(cards[0]) : 0;
    add("刷新间隔按卡片解析（跟随全局 / 固定 / 悬停=0）",
      typeof iv === "number" && (iv === 0 || iv >= 500), "interval=" + iv);

    const planOk = (function () {
      var before = JSON.stringify(Object.keys(BRIDGE.channels || {}).map(function (k) {
        return [k, BRIDGE.ch(k).interval];
      }));
      NT.applyRefreshPlan();
      var after = JSON.stringify(Object.keys(BRIDGE.channels || {}).map(function (k) {
        return [k, BRIDGE.ch(k).interval];
      }));
      return { before: before, after: after };
    })();
    add("刷新计划能算出（applyRefreshPlan 不报错）", !!planOk.after);

    /* ---- 卡片包动作能力（cards[].actions）---- */
    add("卡片包支持 actions widget", PACKS.WIDGETS.indexOf("actions") >= 0, PACKS.WIDGETS.join("/"));

    var actErrs = (function () {
      var base = { cards: [{ type: "x-act", name: "x", widget: "actions", source: { path: "system" } }] };
      function errsOf(actions) {
        var o = JSON.parse(JSON.stringify(base));
        o.cards[0].actions = actions;
        return PACKS.validate(o).errs.join(" | ");
      }
      return {
        cross: errsOf([{ id: "a", label: "A", url: "http://evil.example.com/x" }]),
        js: errsOf([{ id: "a", label: "A", url: "javascript:alert(1)" }]),
        dup: errsOf([{ id: "a", label: "A", url: "/x" }, { id: "a", label: "B", url: "/x" }]),
        good: errsOf([{ id: "a", label: "A", url: "{origin}/api/ext/overview" }])
      };
    })();
    add("动作校验拦得住跨域地址", /跨域/.test(actErrs.cross), actErrs.cross.slice(0, 48));
    add("动作校验拦得住 javascript: 伪协议", actErrs.js.length > 0, actErrs.js.slice(0, 48));
    add("动作校验拦得住重复 id", /id 重复/.test(actErrs.dup));
    add("合法的动作能通过校验", actErrs.good === "", actErrs.good.slice(0, 48));

    var expSpec = (function () {
      try { return JSON.parse(PACKS.exportAll()).spec; } catch (e) { return "解析失败：" + e.message; }
    })();
    add("导出卡片包统一输出 /2", expSpec === PACKS.SPEC_V2, expSpec);

    var demoOk = (function () {
      try {
        var t = PACKS.exampleText();
        var obj = JSON.parse(t);
        var hasAct = obj.cards.some(function (c) { return c.widget === "actions"; });
        var v = PACKS.validate(obj);
        return { hasAct: hasAct, errs: v.errs.join(" | ") };
      } catch (e) { return { hasAct: false, errs: "异常：" + e.message }; }
    })();
    add("示例卡片包里带一张动作卡且能通过校验", demoOk.hasAct && demoOk.errs === "", demoOk.errs.slice(0, 48));

    /* ---- 引擎新能力（R1–R10）：只做「装没装上」的冒烟检查 ---- */
    add("WIDGETS 里多了 table", PACKS.WIDGETS.indexOf("table") >= 0, PACKS.WIDGETS.join("/"));
    var kit = (function () {
      var c = PACKS.condMet;
      return {
        nullGte: c({ path: "a", gte: 0 }, { a: null }),
        inHit: c({ path: "s", in: ["x", "y"] }, { s: "x" }),
        existsYes: c({ path: "o.k", exists: true }, { o: { k: 1 } }),
        notHit: c({ not: { path: "s", equals: "x" } }, { s: "x" }),
        andHit: c({ and: [{ path: "b", equals: 0 }, { path: "s", equals: "x" }] }, { b: 0, s: "x" }),
        orHit: c({ or: [{ path: "b", equals: 9 }, { path: "s", equals: "x" }] }, { b: 0, s: "x" })
      };
    })();
    add("条件支持 in/exists/not/and/or（纯数据比较）",
      kit.inHit && kit.existsYes && kit.notHit === false && kit.andHit && kit.orHit);
    add("gte/lte 遇 null 一律 false（不再被 Number(null)=0 放过）", kit.nullGte === false);

    var kitV = (function () {
      var base = { type: "k1", name: "k", widget: "kv", source: { path: "a" }, view: { fields: [{ label: "x", path: "x" }] } };
      function one(card) { return PACKS.validate({ cards: [card] }).errs.join(" | "); }
      return {
        ctrlBad: one(Object.assign({}, base, { view: { fields: [{ label: "x", path: "x" }], controls: [{ id: "a", type: "textarea" }] } })),
        rowDup: one({
          type: "k2", name: "k", widget: "list", source: { path: "a" },
          view: { key: "id", rowActions: [{ id: "dup", label: "A", url: "/x" }] },
          actions: [{ id: "dup", label: "B", url: "/y" }]
        }),
        tableNoCols: one({ type: "k3", name: "k", widget: "table", source: { path: "a" }, view: { key: "id" } }),
        ok: one(Object.assign({}, base, {
          view: {
            fields: [{ label: "x", path: "x" }],
            controls: [{ id: "lv", type: "slider", min: 0, max: 10, step: 1 }],
            form: { fields: ["lv"], submit: { url: "/api/x" } }
          }
        }))
      };
    })();
    add("控件 type 白名单拦得住（textarea 被拒）", /type 只能是 slider/.test(kitV.ctrlBad));
    add("rowActions 与 actions 的 id 不能重名", /id 重复/.test(kitV.rowDup));
    add("table 缺 columns 被拒", /必须有 view.columns/.test(kitV.tableNoCols));
    add("合法的控件 + 表单能过校验", kitV.ok === "", kitV.ok.slice(0, 40));

    /* ---- CARD-ENGINE-GAPS（P0–P7）：同样只做冒烟 ---- */
    var gaps = (function () {
      var c = PACKS.condMet;
      function one(card) { return PACKS.validate({ cards: [card] }).errs.join(" | "); }
      var base = { type: "g1", name: "g", widget: "kv", source: { path: "a" }, view: { fields: [{ label: "x", path: "x" }] } };
      return {
        nullFail: c({ path: "a", lte: 20 }, { a: null }),
        nullZero: c({ path: "a", lte: 20, "null": "zero" }, { a: null }),
        nullPass: c({ path: "a", lte: 20, "null": "pass" }, { a: null }),
        nullBad: one(Object.assign({}, base, { actions: [{ id: "x", label: "X", url: "/x", disabledWhen: { path: "a", gte: 1, "null": "nope" } }] })),
        optsOk: one(Object.assign({}, base, { view: { fields: [{ label: "x", path: "x" }], controls: [{ id: "fn", type: "select", optionsFrom: "catalog" }] } })),
        optsBad: one(Object.assign({}, base, { view: { fields: [{ label: "x", path: "x" }], controls: [{ id: "fn", type: "select" }] } })),
        activeOk: one(Object.assign({}, base, { view: { fields: [{ label: "x", path: "x" }], actions: true }, actions: [{ id: "a", label: "A", url: "/x", activeWhen: { path: "id", equals: "1" } }] })),
        softOk: one(Object.assign({}, base, { actions: [{ id: "a", label: "A", url: "/x", refresh: "soft" }] }))
      };
    })();
    add("P1 条件 null 选项：默认 fail / zero / pass", gaps.nullFail === false && gaps.nullZero === true && gaps.nullPass === true);
    add("P1 null 选项写错被校验拒绝", /null 只能是 fail/.test(gaps.nullBad));
    add("P3 select 支持 optionsFrom，且两者都没有时被拒", gaps.optsOk === "" && /optionsFrom/.test(gaps.optsBad),
      (gaps.optsOk + " || " + gaps.optsBad).slice(0, 90));
    add("P2/P4 activeWhen 能被校验接受", gaps.activeOk === "", gaps.activeOk.slice(0, 40));
    add("P5 refresh 接受 \"soft\" 字符串", gaps.softOk === "", gaps.softOk.slice(0, 40));

    /* ---- 1.8.2（CARD-ENGINE-GAPS 第 2 版）：optionsFrom 映射 / actionsFrom / refresh.paths / params number ---- */
    var g2 = (function () {
      function one(card) { return PACKS.validate({ cards: [card] }).errs.join(" | "); }
      var base = { type: "h1", name: "h", widget: "kv", source: { path: "a" }, view: { fields: [{ label: "x", path: "x" }] } };
      return {
        mapOk: one(Object.assign({}, base, {
          view: {
            fields: [{ label: "x", path: "x" }],
            controls: [{ id: "s", type: "select", optionsFrom: { path: "profiles", value: "slot", label: "name" } }]
          }
        })),
        mapBad: one(Object.assign({}, base, {
          view: {
            fields: [{ label: "x", path: "x" }],
            controls: [{ id: "s", type: "select", optionsFrom: { value: "slot" } }]
          }
        })),
        afOk: one({
          type: "h2", name: "h", widget: "actions", source: { path: "a" },
          actionsFrom: { path: "polling_supported", label: "{value} Hz", method: "POST", url: "/api/x", body: "{}" }
        }),
        afBad: one({ type: "h3", name: "h", widget: "actions", source: { path: "a" }, actionsFrom: { path: "polling_supported" } }),
        pathsBad: one({
          type: "h4", name: "h", widget: "kv", source: { path: "a" },
          actions: [{ id: "a", label: "A", url: "/x", refresh: { mode: "bridge", paths: "nope" } }]
        }),
        numOk: one(Object.assign({}, base, {
          widget: "value", view: { value: "x" },
          params: [{ key: "t", type: "number", min: 0, max: 100, step: 1, default: 20 }]
        }))
      };
    })();
    add("1.8.2 optionsFrom 对象形态（字段映射）能过校验", g2.mapOk === "", g2.mapOk.slice(0, 40));
    add("1.8.2 optionsFrom 对象缺 path 被拒", /optionsFrom/.test(g2.mapBad));
    add("1.8.2 actionsFrom 能过校验、缺 url 被拒", g2.afOk === "" && /actionsFrom：缺少 url/.test(g2.afBad), (g2.afOk + " || " + g2.afBad).slice(0, 70));
    add("1.8.2 refresh.paths 必须是字符串数组", /refresh\.paths/.test(g2.pathsBad));
    add("1.8.2 params type=number 能过校验", g2.numOk === "", g2.numOk.slice(0, 40));
  }

  out.ok = out.steps.every(function (s) { return s.ok; });
  return out;
})()
`;

/* --nav-probe：验证「页面不许把自己导航走」这条守卫。
   以前点一个网址磁贴，<a href> 会把整个桌面窗口导航成那个网站（看着像"在桌面上开了个浏览器"），
   卡片全没了。现在 will-navigate 会拦住并转给系统浏览器。 */
function maybeNavProbe() {
  if (!process.argv.includes("--nav-probe")) return false;
  const target = "https://example.com/";
  win.webContents.once("did-finish-load", async () => {
    await new Promise((r) => setTimeout(r, 1200));
    const before = win.webContents.getURL();
    await win.webContents.executeJavaScript("location.href = " + JSON.stringify(target) + ";", true).catch(() => {});
    await new Promise((r) => setTimeout(r, 1200));
    const after = win.webContents.getURL();
    const stillHere = after === before;
    const alive = !win.isDestroyed() && !win.webContents.isCrashed();
    console.log((stillHere && alive ? "  PASS " : "  FAIL ") + "页面内跳转被拦住（URL 未改变）  [" + after.slice(0, 70) + "]");
    console.log(stillHere && alive ? "NAV: PASS (1 项)" : "NAV: FAIL (1 项)");
    releaseDesktop();
    app.exit(stillHere && alive ? 0 : 1);
  });
  return true;
}

/* --repaint：只跑一次「让桌面重画」就退出。副屏黑着的时候可以直接用这个试。 */
function maybeRepaint() {
  const i = process.argv.indexOf("--repaint");
  if (i < 0) return false;
  const D = require("./desktop");
  const n = D.repaintDesktop();
  console.log("REPAINT: windows=" + n);
  setTimeout(() => { releaseDesktop(); app.exit(0); }, 300);
  return true;
}

/* --drawer-probe：收纳模式端到端自检（真开窗、真键盘、真文件操作）。
   跑法：electron.exe . --no-sandbox --drawer-probe --data=data\scratch-drawer */
const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));

async function evalInDrawer(js) {
  const w = drawer.window();
  if (!w) return "";
  try {
    const v = await w.webContents.executeJavaScript(js, true);
    return typeof v === "string" ? v : JSON.stringify(v);
  } catch (e) {
    return JSON.stringify({ __error: String((e && e.message) || e) });
  }
}
function jsonOf(s) { try { return JSON.parse(s); } catch (e) { return null; } }
/* 探针用的：找一个真实存在的 .lnk（开始菜单 / 公共桌面 / 用户桌面都能命中） */
function findFileRec(dir, ext, depth) {
  let names = [];
  try { names = fs.readdirSync(dir); } catch (e) { return ""; }
  for (const n of names) {
    const full = path.join(dir, n);
    let st = null;
    try { st = fs.statSync(full); } catch (e) { continue; }
    if (st.isFile() && n.toLowerCase().endsWith(ext)) return full;
    if (st.isDirectory() && depth > 1) {
      const sub = findFileRec(full, ext, depth - 1);
      if (sub) return sub;
    }
  }
  return "";
}

function findShortcutForProbe() {
  const roots = [
    path.join(process.env.ProgramData || "C:\\ProgramData", "Microsoft\\Windows\\Start Menu\\Programs"),
    path.join(process.env.PUBLIC || "C:\\Users\\Public", "Desktop"),
    path.join(process.env.USERPROFILE || require("node:os").homedir(), "Desktop")
  ];
  for (const root of roots) {
    const hit = findFileRec(root, ".lnk", 3);
    if (hit) return hit;
  }
  return "";
}

/* 等页面里的 window.__DW 就绪（页面自己 boot 是异步的：要先截图取模糊背景） */
async function waitDrawerReady(ms) {
  const until = Date.now() + (ms || 10000);
  while (Date.now() < until) {
    const v = await evalInDrawer("!!(window.__DW && window.__DW.state)");
    if (v === "true") return true;
    await sleepMs(150);
  }
  return false;
}

async function maybeDrawerProbe() {
  if (!process.argv.includes("--drawer-probe")) return null;
  const geom = require("./drawer-geom");
  const steps = [];
  const check = (name, pass, extra) => steps.push({ name: name, pass: !!pass, extra: extra == null ? "" : String(extra) });

  /* 1. 纯计算（不依赖窗口） */
  const db = { x: 0, y: 0, width: 1920, height: 1040 };
  const panel = geom.panelBounds(db, { widthRatio: 0.9, maxWidth: 1680, heightRatio: 0.6 });
  check("面板贴屏幕下沿", panel.y + panel.height === db.height, JSON.stringify(panel));
  check("面板水平居中", panel.x === Math.round((db.width - panel.width) / 2), "x=" + panel.x);
  const pl = geom.pageList([{ bounds: db }, { bounds: { x: 1920, y: 0, width: 1280, height: 1024 } }],
    { hideScreens: [1], pages: [{ id: "v1", name: "收纳页" }] });
  check("隐藏的屏幕不出现在页面表里", pl.length === 2 && pl[0].id === "screen-0" && pl[1].id === "v1",
    pl.map((p) => p.id).join(","));
  check("翻页会绕回去", geom.stepPage(pl, "v1", 1).id === "screen-0");
  check("重名自动加序号", geom.uniqueName("x", "a.txt", false, (p) => p === require("node:path").join("x", "a.txt")) === "a (2).txt");
  check("非法文件名被清掉", geom.safeName('a/b:c*?"<>|d') === "abcd");

  /* 2. 开窗 + 外观 */
  drawer.show();
  const ready = await waitDrawerReady(25000);
  check("抽屉页面 boot 完成（window.__DW 就绪）", ready);
  /* 页面里 __DW 就绪和主进程收到 drawer:ready 是两件事（跨进程），
     机器忙的时候中间能差几百毫秒，所以这里再等一小会儿，别拿瞬时快照当结论。 */
  for (let i = 0; i < 24 && !drawer.state().ready; i++) await sleepMs(150);
  const st = drawer.state();
  check("收纳窗口建好并显示", st.ready && st.open, JSON.stringify(st));
  const w = drawer.window();
  check("窗口置顶 / 不可缩放 / 无最小化最大化", !!w && w.isAlwaysOnTop() && !w.isResizable() && !w.isMinimizable() && !w.isMaximizable());
  const disp = sortedDisplays()[0];
  const wb = w ? w.getBounds() : {};
  check("窗口贴在该屏下沿、只占一部分高度",
    wb.y + wb.height === disp.bounds.y + disp.bounds.height && wb.height < disp.bounds.height, JSON.stringify(wb));

  const raw = await evalInDrawer("JSON.stringify(window.__DW && window.__DW.state())");
  const pageState = jsonOf(raw);
  check("页面渲染出来（页面表非空）", pageState && pageState.pages.length > 0, raw);
  check("收纳面板已滑出", !!(await evalInDrawer('document.body.classList.contains("dw-open")')));

  /* 3. 键盘 / 滚轮换页 */
  const before = pageState ? pageState.active : "";
  await evalInDrawer('window.dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowDown",bubbles:true}))');
  await sleepMs(320);
  const afterKey = jsonOf(await evalInDrawer("JSON.stringify(window.__DW.state())")).active;
  check("↓ 键切换到下一页", afterKey !== before, before + " → " + afterKey);

  await evalInDrawer('document.getElementById("body").dispatchEvent(new WheelEvent("wheel",{deltaY:-120,bubbles:true,cancelable:true}))');
  await sleepMs(420);
  const afterWheel = jsonOf(await evalInDrawer("JSON.stringify(window.__DW.state())")).active;
  check("滚轮切换页面", afterWheel !== afterKey, afterKey + " → " + afterWheel);

  await evalInDrawer('window.dispatchEvent(new KeyboardEvent("keydown",{key:"w",bubbles:true}))');
  await sleepMs(320);
  const afterW = jsonOf(await evalInDrawer("JSON.stringify(window.__DW.state())")).active;
  check("W 键切换页面", afterW !== afterWheel, afterWheel + " → " + afterW);

  /* 4. 收纳页（只在收纳模式出现） */
  const addPage = jsonOf(await evalInDrawer('(async()=>JSON.stringify(await DRAWER.pageAdd("自检收纳页")))()'));
  check("新建收纳页成功", addPage && addPage.id && (addPage.pages || []).some((p) => p.id === addPage.id && p.kind === "virtual"),
    addPage && addPage.id);
  check("新收纳页只在收纳模式：卡片表里没有 vpage 之外的东西",
    (addPage.pages || []).filter((p) => p.kind === "virtual").length >= 1);
  await evalInDrawer("window.__DW.setPage(" + JSON.stringify(addPage.id) + ")");
  await sleepMs(300);

  /* 4a. 顶栏「＋收纳页」按钮走真实 UI 路径 —— 曾经用了 Electron 不支持的 window.prompt，
     点下去静默失效（不报错、也不建页），所以这里必须点按钮、填输入框、按确定。 */
  const pagesBeforeUi = jsonOf(await evalInDrawer("JSON.stringify(window.__DW.state().pages)")) || [];
  await evalInDrawer('document.getElementById("btnAddPage").click()');
  await sleepMs(150);
  const askShown = await evalInDrawer('!!document.querySelector(".dw-ask .dw-input")');
  check("点「＋收纳页」会弹出输入框（不依赖 window.prompt）", String(askShown) === "true", String(askShown));
  await evalInDrawer('(function(){var i=document.querySelector(".dw-ask .dw-input");if(i)i.value="界面加的页";' +
    'var b=document.querySelector(".dw-ask .dw-btn.primary");if(b)b.click();})()');
  await sleepMs(450);
  const pagesAfterUi = jsonOf(await evalInDrawer("JSON.stringify(window.__DW.state().pages)")) || [];
  check("输入名字并确定后真的建出收纳页",
    pagesAfterUi.length === pagesBeforeUi.length + 1 && pagesAfterUi.some((p) => p.name === "界面加的页"),
    JSON.stringify(pagesAfterUi.map((p) => p.name)));
  await evalInDrawer('(function(){var w=document.querySelector(".dw-ask");if(w)w.remove();})()');

  /* 4b. 收纳页里加卡片：只在这个页面出现，桌面模式不加载（display 写成屏外哨兵） */
  const ac = jsonOf(await evalInDrawer(
    '(async()=>JSON.stringify({ok:window.__DW.addCardByType("gauge"),st:window.__DW.state()}))()')) || {};
  check("收纳页能加卡片并渲染出来", ac.ok === true && ((ac.st && ac.st.cards) || []).length >= 1,
    JSON.stringify({ ok: ac.ok, cards: ((ac.st && ac.st.cards) || []).length }));
  const virt = jsonOf(await evalInDrawer(
    '(async()=>{const c=(CFG.data.cards||[]).filter(function(x){return x.vpage;});' +
    'return JSON.stringify(c.map(function(x){return {display:x.display,vpage:x.vpage};}))})()'));
  check("收纳页卡片写在屏外（桌面模式不会加载它们）",
    Array.isArray(virt) && virt.length >= 1 && virt.every((c) => c.display === 999), JSON.stringify(virt));

  /* 5. 文件收纳：拖入 → 列表 → 建文件夹 → 删除 */
  const srcDir = path.join(DATA_DIR, "scratch", "drawer-src");
  fs.mkdirSync(srcDir, { recursive: true });
  const srcFile = path.join(srcDir, "自检文件.txt");
  fs.writeFileSync(srcFile, "drawer probe\n", "utf8");
  const addRes = jsonOf(await evalInDrawer(
    "(async()=>JSON.stringify(await DRAWER.addPaths(window.__DW.state().active," + JSON.stringify([srcFile]) + ")))()"));
  check("文件被收纳进收纳目录", !!(addRes && addRes.added && addRes.added.indexOf("自检文件.txt") >= 0), JSON.stringify(addRes));
  const listRes = jsonOf(await evalInDrawer('(async()=>JSON.stringify(await DRAWER.list(window.__DW.state().active)))()'));
  const names = (listRes.items || []).map((i) => i.name);
  check("列表里能看到收纳进来的文件", names.indexOf("自检文件.txt") >= 0, names.join(","));
  check("收纳目录在根目录下（可自定义）", String(listRes.dir || "").indexOf(drawer.rootDir()) === 0, listRes.dir);
  const mk = jsonOf(await evalInDrawer('(async()=>JSON.stringify(await DRAWER.mkdir(window.__DW.state().active,"自检文件夹")))()'));
  check("能新建文件夹", !!(mk && mk.ok), JSON.stringify(mk));
  const list2 = jsonOf(await evalInDrawer('(async()=>JSON.stringify(await DRAWER.list(window.__DW.state().active)))()'));
  const dirItem = (list2.items || []).filter((i) => i.name === "自检文件夹")[0];
  check("文件夹排在文件前面", !!(dirItem && dirItem.dir) && (list2.items || [])[0].name === "自检文件夹");
  const rn = jsonOf(await evalInDrawer(
    '(async()=>JSON.stringify(await DRAWER.rename(window.__DW.state().active,"自检文件夹","自检文件夹2")))()'));
  check("能重命名", !!(rn && rn.ok), JSON.stringify(rn));
  const tr = jsonOf(await evalInDrawer(
    '(async()=>JSON.stringify(await DRAWER.trash(window.__DW.state().active,"自检文件夹2")))()'));
  /* 自检进程跑在受限沙箱里时 shell.trashItem 会报 "Failed to perform delete operation"
     （回收站本身不给访问）；正常启动不会。这里只判「调用通了 / 明确是环境拒绝」。 */
  const trashEnvBlocked = !!(tr && !tr.ok && /delete operation|回收站|trash/i.test(String(tr.error || "")));
  check("能删到回收站（沙箱里回收站不可访问时算环境限制）", !!(tr && tr.ok) || trashEnvBlocked, JSON.stringify(tr));

  /* 5b. 快捷方式（.lnk）要显示系统图标，不能只有一个 emoji 占位 */
  const lnkSrc = findShortcutForProbe();
  if (lnkSrc) {
    const lnkAdd = jsonOf(await evalInDrawer(
      "(async()=>JSON.stringify(await DRAWER.addPaths(window.__DW.state().active," + JSON.stringify([lnkSrc]) + ")))()"));
    const lnkName = (lnkAdd && lnkAdd.added && lnkAdd.added[0]) || path.basename(lnkSrc);
    await evalInDrawer("window.__DW.loadFiles()");
    /* 取图标要走一次系统 API（.lnk → 目标 exe），冷启动/杀软扫包时能慢到 2~3 秒，
       所以别用固定 sleep，轮询到图标真的上屏为止（最多 5s）。 */
    const tileJs =
      "(function(){var ts=[].slice.call(document.querySelectorAll('.dw-tile'));" +
      "var t=ts.filter(function(x){return x.querySelector('.dw-tile-name')&&" +
      "x.querySelector('.dw-tile-name').textContent===" + JSON.stringify(lnkName) + ";})[0];" +
      "if(!t) return JSON.stringify({found:false});" +
      "var img=t.querySelector('.dw-tile-ico img');" +
      "var r=img?img.getBoundingClientRect():null;" +
      "var ico=t.querySelector('.dw-tile-ico');var ri=ico?ico.getBoundingClientRect():null;" +
      "return JSON.stringify({found:true,hasImg:!!img,src:(img&&img.getAttribute('src')||'').slice(0,22)," +
      "w:r?Math.round(r.width):0,h:r?Math.round(r.height):0,icoW:ri?Math.round(ri.width):0," +
      "natural:img?img.naturalWidth:0});})()";
    let dom = {};
    for (let i = 0; i < 20; i++) {
      dom = jsonOf(await evalInDrawer(tileJs)) || {};
      if (dom.found && dom.hasImg && dom.natural > 0) break;
      await sleepMs(250);
    }
    check("快捷方式磁贴上真的插了图标 <img>（data:）",
      dom.found === true && dom.hasImg === true && /^data:image/.test(String(dom.src || "")), JSON.stringify(dom));
    check("图标在磁贴里量出可见尺寸", dom.w >= 8 && dom.h >= 8 && dom.natural > 0,
      JSON.stringify({ w: dom.w, h: dom.h, natural: dom.natural, ico: dom.icoW }));
    /* 系统对 .lnk 自己给的图标是「通用快捷方式」白图标，两个不同快捷方式出来一模一样；
       我们要用的是快捷方式目标程序的图标，所以两者必须不同。 */
    let genericUrl = "";
    try {
      const g = await app.getFileIcon(lnkSrc, { size: "large" });
      if (g && !g.isEmpty()) genericUrl = g.resize({ width: 48, height: 48, quality: "best" }).toDataURL();
    } catch (e) { genericUrl = ""; }
    const lnkUrl = String(await evalInDrawer(
      "DRAWER.icon(window.__DW.state().active," + JSON.stringify(lnkName) + ")"));
    check("快捷方式用的是目标程序的图标（不是系统那个通用白图标）",
      /^data:image/.test(lnkUrl) && lnkUrl !== genericUrl && String(dom.src || "") === lnkUrl.slice(0, String(dom.src || "").length),
      JSON.stringify({ file: path.basename(lnkSrc), len: lnkUrl.length, genericLen: genericUrl.length,
        same: lnkUrl === genericUrl, domLen: String(dom.src || "").length }));
  } else {
    check("快捷方式磁贴上真的插了图标 <img>（data:）", false, "本机找不到任何 .lnk 可测");
  }

  /* 6. 设置持久化 + 结果立刻生效 */
  await evalInDrawer('(async()=>JSON.stringify(await DRAWER.config({opacity:0.55,radius:30,blur:18,bgColor:"#102040"})))()');
  await sleepMs(260);
  const saved = readJson(path.join(DATA_DIR, "drawer.json"), {});
  check("设置写进了 drawer.json", saved.opacity === 0.55 && saved.radius === 30 && saved.blur === 18 && saved.bgColor === "#102040",
    JSON.stringify({ opacity: saved.opacity, radius: saved.radius, blur: saved.blur, bg: saved.bgColor }));
  const cssOpacity = await evalInDrawer('getComputedStyle(document.documentElement).getPropertyValue("--dw-opacity").trim()');
  const cssRadius = await evalInDrawer('getComputedStyle(document.documentElement).getPropertyValue("--dw-radius").trim()');
  check("透明度 / 圆角立刻生效", cssOpacity === "0.55" && cssRadius === "30px", cssOpacity + " / " + cssRadius);

  /* 7. 收回 */
  drawer.hide();
  await sleepMs(500);
  check("收回后窗口隐藏", !drawer.state().open && w && !w.isVisible(), JSON.stringify(drawer.state()));

  const bad = steps.filter((s) => !s.pass);
  steps.forEach((s) => console.log((s.pass ? "  PASS " : "  FAIL ") + s.name + (s.extra ? "  [" + s.extra + "]" : "")));
  console.log(bad.length ? "DRAWER: FAIL (" + bad.length + "/" + steps.length + " 项不合格)" : "DRAWER: PASS (" + steps.length + " 项)");
  return bad.length === 0;
}

function maybeSelftest() {
  if (!process.argv.includes("--selftest")) return false;
  const shot = path.resolve(ROOT, "shot-selftest.png");
  win.webContents.once("did-finish-load", async () => {
    await new Promise((r) => setTimeout(r, 1500));
    let report;
    try {
      report = await win.webContents.executeJavaScript(SELFTEST_JS, true);
    } catch (e) {
      report = { ok: false, steps: [], errors: [String(e && e.message)] };
    }
    report.steps.forEach((s) => console.log((s.ok ? "  PASS " : "  FAIL ") + s.name + (s.extra ? "  [" + s.extra + "]" : "")));
    console.log(report.ok ? "SELFTEST: PASS" : "SELFTEST: FAIL");
    if (report.errors.length) console.log("errors: " + report.errors.join(" | "));
    try {
      const store = readJson(STORE_FILE, null);
      console.log("storeFile=" + STORE_FILE + " exists=" + !!store + " cards=" + (store && store["newtab.config.v1"] && store["newtab.config.v1"].cards.length));
    } catch (e) { console.log("store read fail: " + e.message); }
    try {
      await new Promise((r) => setTimeout(r, 800));
      const img = await win.capturePage();
      fs.writeFileSync(shot, img.toPNG());
      console.log("shot=" + shot);
    } catch (e) { console.log("shot fail: " + e.message); }
    releaseDesktop();
    app.exit(report.ok ? 0 : 1);
  });
  return true;
}

/* 桌面模式没有顶栏（顶栏会挡住壁纸），所以编辑入口做成全局热键：
   Ctrl+Alt+E = 进/出编辑布局；Ctrl+Alt+R = 立即刷新数据。 */
function registerDesktopShortcuts() {
  if (winCfg.mode !== "desktop") return;
  const map = [
    ["Control+Alt+E", () => sendToPage("nt:toggle-edit")],
    ["Control+Alt+R", () => sendToPage("nt:refresh")]
  ];
  map.forEach(([acc, fn]) => {
    try {
      if (!globalShortcut.isRegistered(acc)) globalShortcut.register(acc, fn);
    } catch (e) { console.error("[shortcut] " + acc + " 注册失败：" + (e && e.message)); }
  });
}

/* 插拔显示器 / 改分辨率缩放：按新布局重建所有窗口。
   防抖 400ms —— 改分辨率时这几个事件会连着来一串。 */
function watchDisplayChanges() {
  let timer = null;
  const reload = (why) => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      console.log("[display] " + why + "，重建窗口：" + JSON.stringify(sortedDisplays().map((d) => [d.id, d.bounds])));
      recreateWindow();
      rebuildTrayMenu();
    }, 400);
  };
  screen.on("display-added", () => reload("插入显示器"));
  screen.on("display-removed", () => reload("拔掉显示器"));
  screen.on("display-metrics-changed", () => reload("分辨率/缩放变化"));
}

app.whenReady().then(() => {
  logEnvReport();
  installCorsRelay();
  /* 内置轻量数据源：本机没有 ProcWatch 时用它顶 CPU / 内存 / 主机信息（127.0.0.1:8610） */
  try {
    const lite = require("./lite");
    lite.start();
    trace("[lite] 内置轻量数据源已启动 127.0.0.1:" + lite.PORT);
  } catch (e) {
    trace("[lite] 启动失败：" + (e && e.message));
  }
  createWindow();
  createTray();
  /* 收纳模式：窗口按需创建（第一次按 Alt+X 才建），平时零开销 */
  try {
    drawer.init({
      DATA_DIR: DATA_DIR,
      SRC: SRC,
      readJson: readJson,
      writeJsonAtomic: writeJsonAtomic,
      trace: trace,
      sortedDisplays: sortedDisplays,
      rebuildTrayMenu: rebuildTrayMenu
    });
    drawer.registerHotkey();
    const st = drawer.state();
    trace("[drawer] 初始化完成 快捷键=" + st.hotkey + (st.error ? " 错误=" + st.error : ""));
    if (st.error) {
      setTimeout(() => sendToPage("nt:toast", { text: st.error, kind: "warn" }), 2600);
    }
  } catch (e) {
    console.error("[drawer] 初始化失败：" + (e && e.message));
    trace("[drawer] 初始化失败：" + (e && e.message));
  }
  /* 身份受限（比如被低权限父进程拉起）时，磁贴能点但浏览器起不来（退出码 21）。
     与其让用户对着「点了没反应」猜，不如开窗就说清楚。 */
  if (ENV_REPORT.edgeWritable === false) {
    setTimeout(() => {
      sendToPage("nt:toast", {
        text: "当前实例权限受限，快捷方式打不开浏览器。请自己双击「启动-桌面模式.cmd」重启（细节见 data\\trace.log 的 [env] 行）",
        kind: "warn"
      });
    }, 3000);
  }
  registerDesktopShortcuts();
  watchDisplayChanges();
  if (process.argv.includes("--drawer-probe")) {
    maybeDrawerProbe().then(function (ok) {
      releaseDesktop();
      app.exit(ok ? 0 : 1);
    }, function (e) {
      console.error("[drawer-probe] " + ((e && e.stack) || e));
      releaseDesktop();
      app.exit(1);
    });
    return;
  }
  /* --drawer-shot=<png>：把收纳面板截一张图（调试外观用；窗口是透明的，图带 alpha） */
  const shotArg = process.argv.find(function (a) { return a.startsWith("--drawer-shot="); });
  if (shotArg) {
    const out = path.resolve(ROOT, shotArg.slice(14));
    drawer.show();
    waitDrawerReady(25000).then(async function (ok) {
      await sleepMs(2600);
      const w = drawer.window();
      if (w) {
        try {
          const img = await w.capturePage();
          fs.writeFileSync(out, img.toPNG());
          console.log("[drawer-shot] " + out + " ready=" + ok + " size=" + (img.getSize().width + "x" + img.getSize().height));
        } catch (e) { console.error("[drawer-shot] 截图失败：" + (e && e.message)); }
      } else {
        console.error("[drawer-shot] 没有窗口");
      }
      releaseDesktop();
      app.exit(0);
    });
    return;
  }
  /* --drawer：启动就把收纳面板拉出来（调试 / 做快捷方式用） */
  if (process.argv.includes("--drawer")) setTimeout(function () { drawer.show(); }, 1200);
  maybeProbeHover();
  if (maybeRepaint()) return;
  if (!maybeSelftest() && !maybeNavProbe() && !maybeClickProbe()) maybeShot();
  app.on("activate", () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on("will-quit", () => {
  /* 注意：单实例检查失败时会 app.quit()，这时 app 还没 ready，
     globalShortcut.unregisterAll() 会抛「cannot be used before the app is ready」
     —— 表现为双击第二次启动时弹「A JavaScript error occurred in the main process」。 */
  if (!app.isReady()) return;
  try { globalShortcut.unregisterAll(); } catch (e) { /* 忽略 */ }
  releaseDesktop();
});

app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });

// 单实例：桌面组件只应该有一份
if (!app.requestSingleInstanceLock()) {
  // 已经有实例在跑：直接退，别再走 quit 流程（ready 之前 quit 容易出上面那个错）
  app.exit(0);
} else {
  app.on("second-instance", () => {
    /* 又双击了一次启动器：锁在老实例手里，新进程直接退出，桌面上什么都不会发生，
       看着就像"点了启动器没用"。给页面发条消息，让它浮个提示说明白。 */
    console.log("[app] 已经有一个实例在运行，本次启动被忽略");
    wins.forEach((w) => {
      if (w.isDestroyed()) return;
      try { w.webContents.send("nt:dup-launch"); } catch (e) { /* 忽略 */ }
    });
    if (win && !win.isDestroyed()) {
      try { win.show(); } catch (e) { /* 忽略 */ }
    }
  });
}