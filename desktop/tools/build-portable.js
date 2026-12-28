/* build-portable.js —— 组装 HitdesKardsFlash 的发布包
 *
 * 不用 electron-builder（它要现下 nsis / winCodeSign，国内经常挂），直接拼装：
 *   electron 运行时（改名成 HitdesKardsFlash.exe）+ resources\app（我们的代码）+ koffi。
 *
 * 产物（默认 D:\HitdesKardsFlash-build）：
 *   HitdesKardsFlash\                          ← 绿色版目录，双击 HitdesKardsFlash.exe
 *   HitdesKardsFlash-<ver>-win64.zip           ← 绿色版压缩包
 *   HitdesKardsFlash-<ver>-portable.exe        ← 单文件便携版（解到临时目录直接跑，配置存 %LOCALAPPDATA%）
 *   HitdesKardsFlash-<ver>-setup.exe           ← 安装版（解压后装到 %LOCALAPPDATA%\HitdesKardsFlash，建快捷方式并启动）
 *
 * 用法：node tools\build-portable.js [输出目录]
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const NAME = "HitdesKardsFlash";
const ROOT = path.join(__dirname, "..");
const OUT = process.argv[2] ? path.resolve(process.argv[2]) : "D:\\HitdesKardsFlash-build";
const STAGE = path.join(OUT, NAME);
const APP = path.join(STAGE, "resources", "app");
const SEVEN_ZIP = "C:\\Program Files\\7-Zip\\7z.exe";
const SFX = "C:\\Program Files\\7-Zip\\7z.sfx";

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
const VERSION = pkg.version || "0.0.0";
const EXE_NAME = NAME + ".exe";

const say = (m) => console.log("[build] " + m);
const rmrf = (p) => { if (fs.existsSync(p)) fs.rmSync(p, { recursive: true, force: true }); };
const copy = (s, d) => fs.cpSync(s, d, { recursive: true, dereference: true });
function write(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, "utf8");
}

/* ---------- 1) 运行时 ---------- */
say("输出目录 " + OUT);
rmrf(STAGE);
fs.mkdirSync(STAGE, { recursive: true });
const dist = path.join(ROOT, "node_modules", "electron", "dist");
if (!fs.existsSync(path.join(dist, "electron.exe"))) {
  console.error("[build] 找不到 node_modules\\electron\\dist\\electron.exe，先 npm i electron");
  process.exit(1);
}
copy(dist, STAGE);
fs.renameSync(path.join(STAGE, "electron.exe"), path.join(STAGE, EXE_NAME));
say("运行时就位，exe 名 = " + EXE_NAME);

const defaultApp = path.join(STAGE, "resources", "default_app.asar");
if (fs.existsSync(defaultApp)) fs.rmSync(defaultApp, { force: true });

/* ---------- 2) 应用代码 ---------- */
fs.mkdirSync(APP, { recursive: true });
write(
  path.join(APP, "package.json"),
  JSON.stringify({
    name: "hitdeskardsflash",
    productName: NAME,
    version: VERSION,
    description: pkg.description,
    main: "electron/main.js",
    private: true,
    dependencies: { koffi: (pkg.dependencies && pkg.dependencies.koffi) || "^3.3.5" }
  }, null, 2) + "\n"
);
copy(path.join(ROOT, "electron"), path.join(APP, "electron"));
copy(path.join(ROOT, "src"), path.join(APP, "src"));
for (const seg of [["koffi"], ["@koromix", "koffi-win32-x64"]]) {
  const from = path.join(ROOT, "node_modules", ...seg);
  if (!fs.existsSync(from)) {
    console.error("[build] 缺少运行期依赖 node_modules\\" + seg.join("\\"));
    process.exit(1);
  }
  copy(from, path.join(APP, "node_modules", ...seg));
}
say("应用代码 + 运行期依赖（koffi）已复制");

/* ---------- 3) 说明与安装/卸载脚本 ---------- */
write(path.join(STAGE, "使用说明.txt"), [
  NAME + " " + VERSION,
  "",
  "双击 " + EXE_NAME + " 启动。第一次运行会自动在程序旁边建 data\\ 目录存配置，",
  "什么都不用设置就能用；所有数据都在这个文件夹里，整个拷走 = 换机器接着用。",
  "",
  "【两种用法】",
  "  1) 绿色版（免安装）：把整个文件夹放到任意位置，双击 " + EXE_NAME + "。",
  "  2) 想要桌面和开始菜单里都有图标：运行 安装.cmd（或直接用 setup 版安装包）。",
  "     卸载运行 卸载.cmd。",
  "",
  "【快捷键】",
  "  Alt+X       唤出 / 收回「收纳模式」面板（默认从屏幕下沿滑出，鼠标在哪块屏就出在哪块屏）",
  "  Ctrl+Alt+E  进 / 出编辑布局（顶栏会从屏幕顶部滑出）",
  "  Ctrl+Alt+R  立即刷新数据",
  "  托盘图标右键：显示/隐藏、收纳模式、收纳模式设置、置底层/壁纸层、覆盖哪几块屏、退出",
  "",
  "【怎么用】",
  "  · 启动就是桌面模式：卡片直接摆在壁纸上，鼠标平时穿透（桌面图标照常点），指到卡片上才接管。",
  "  · 收纳模式（Alt+X）：一块圆角半透明面板，↑↓ / W S / 滚轮 换页面（每块屏一页 + 自建收纳页），",
  "    还能把快捷方式 / 文件 / 文件夹直接拖进去（默认复制），双击打开、右键改名或删到回收站、",
  "    可以新建文件夹，收纳文件的实际位置在「收纳模式设置」里能指到任何目录（包括真实桌面）。",
  "    透明度 / 背景色 / 模糊程度 / 圆角 / 快捷键都在那里调。",
  "  · 加卡片：Ctrl+Alt+E → 顶栏「添加卡片」；或「导入卡片包」贴 JSON；",
  "    或用「备份 → 导入 .json」把旧电脑的整份配置搬过来。",
  "  · 拖动卡片换位置、右下角手柄缩放、齿轮里改内容 / 堆叠 / 显示在哪块屏。",
  "  · 堆叠卡片上滚轮滚动 = 切换这一叠显示哪张。",
  "  · 两个数据源：设置里分别填「服务器地址」和「本机 PC 地址」（各能填一堆备用地址）；",
  "    每张卡片的齿轮里有「数据来源」，选它看服务器还是看本机。",
  "  · 刷新节奏：每张卡片齿轮里能选「跟随全局 / 固定间隔（自己填毫秒）/ 鼠标移上去才刷新」。",
  "  · 卡片包可以带按钮动作（点一下就向数据源发请求）：导入后卡片上会直接出现一排按钮；",
  "    写卡片包的规范在 skills\\card-authoring\\SKILL.md（工程目录里，不在发布包里）。",
  "",
  "【文件都在 data\\ 里】",
  "  config.json   全部卡片与设置（可以手动备份/迁移）",
  "  window.json   窗口位置、层级、覆盖哪几块屏",
  "  drawer.json   收纳模式：快捷键、透明度/模糊/圆角、收纳目录、隐藏的屏、收纳页列表",
  "  drawer\       收纳的文件/快捷方式/文件夹（每页一个子目录；可在设置里改位置）",
  "  trace.log     诊断日志（[env] 身份 / [nav] 跳转拦截 / [desktop] 钉层结果）",
  "",
  "需要联网访问本机或内网的监控数据桥：设置里填 http://<服务器>:8600 即可。"
].join("\r\n") + "\r\n");

/* 安装 / 卸载脚本：纯 ASCII（cmd 在中文系统上按 GBK 解析，中文字面量容易出岔子） */
write(path.join(STAGE, "安装.cmd"), [
  "@echo off",
  "setlocal",
  "set \"SRC=%~dp0\"",
  "set \"DEST=%LOCALAPPDATA%\\" + NAME + "\"",
  "echo Installing " + NAME + " to %DEST% ...",
  "if not exist \"%DEST%\" mkdir \"%DEST%\"",
  "robocopy \"%SRC%.\" \"%DEST%\" /E /NFL /NDL /NJH /NJS /NP >nul",
  "if errorlevel 8 (echo [ERROR] copy failed & pause & exit /b 1)",
  "powershell -NoProfile -ExecutionPolicy Bypass -Command \"$d='%DEST%'; $e=Join-Path $d '" + EXE_NAME + "'; $ws=New-Object -ComObject WScript.Shell; foreach($p in @([Environment]::GetFolderPath('Desktop'), (Join-Path $env:APPDATA 'Microsoft\\Windows\\Start Menu\\Programs'))){ $l=$ws.CreateShortcut((Join-Path $p '" + NAME + ".lnk')); $l.TargetPath=$e; $l.WorkingDirectory=$d; $l.IconLocation=($e + ',0'); $l.Save() }\"",
  "echo Done. Shortcuts created on Desktop and Start Menu.",
  "start \"\" \"%DEST%\\" + EXE_NAME + "\"",
  "exit /b 0"
].join("\r\n") + "\r\n");

write(path.join(STAGE, "卸载.cmd"), [
  "@echo off",
  "setlocal",
  "set \"DEST=%LOCALAPPDATA%\\" + NAME + "\"",
  "echo Removing " + NAME + " ...",
  "taskkill /IM " + EXE_NAME + " /F >nul 2>nul",
  "powershell -NoProfile -ExecutionPolicy Bypass -Command \"$ws=New-Object -ComObject WScript.Shell; foreach($p in @([Environment]::GetFolderPath('Desktop'), (Join-Path $env:APPDATA 'Microsoft\\Windows\\Start Menu\\Programs'))){ Remove-Item (Join-Path $p '" + NAME + ".lnk') -Force -ErrorAction SilentlyContinue }\"",
  "set \"T=%TEMP%\\" + NAME + "-uninst.cmd\"",
  "> \"%T%\" echo @echo off",
  ">> \"%T%\" echo timeout /t 2 /nobreak ^>nul",
  ">> \"%T%\" echo rd /s /q \"%DEST%\"",
  ">> \"%T%\" echo del /f /q \"%T%\"",
  "start \"\" /min cmd /c \"%T%\"",
  "echo Uninstalled (files under %DEST% will be gone in a couple of seconds).",
  "echo Your data folder is removed together with the program; back up data\\ first if you need it.",
  "exit /b 0"
].join("\r\n") + "\r\n");
say("使用说明 + 安装/卸载脚本 已写入");

/* ---------- 4) 打包 ---------- */
const zip = path.join(OUT, NAME + "-" + VERSION + "-win64.zip");
rmrf(zip);
if (!fs.existsSync(SEVEN_ZIP)) {
  say("没找到 7-Zip，跳过所有压缩包（目录本身可以直接用）");
  summary();
  return;
}
execFileSync(SEVEN_ZIP, ["a", "-tzip", "-mx=7", zip, STAGE + "\\*"], { stdio: "inherit" });
say("绿色版 zip：" + zip);

/* 7z.sfx 的 config.txt 写法：先把文件名换成 GBK 之外的纯 ASCII 路径，避免 SFX 标题乱码 */
function makeSfx(runProgram, prompt, outFile) {
  const tmp = path.join(OUT, "_sfx-" + path.basename(runProgram, ".exe"));
  rmrf(tmp);
  fs.mkdirSync(tmp, { recursive: true });
  const inner = path.join(tmp, "payload.7z");
  execFileSync(SEVEN_ZIP, ["a", "-t7z", "-mx=7", inner, STAGE + "\\*"], { stdio: "inherit" });
  write(path.join(tmp, "config.txt"), [
    ";!@Install@!UTF-8!",
    "Title=" + NAME + " " + VERSION,
    "BeginPrompt=" + prompt,
    runProgram ? "RunProgram=\"" + runProgram + "\"" : "",
    ";!@InstallEnd@!"
  ].filter(Boolean).join("\r\n") + "\r\n");
  const out = fs.createWriteStream(outFile);
  for (const part of [SFX, path.join(tmp, "config.txt"), inner]) out.write(fs.readFileSync(part));
  out.end();
  return new Promise((resolve) => out.on("close", () => { rmrf(tmp); resolve(outFile); }));
}

(async () => {
  const portable = path.join(OUT, NAME + "-" + VERSION + "-portable.exe");
  await makeSfx(EXE_NAME, "解开并运行 " + NAME + "？", portable);
  say("便携版单文件：" + portable);

  const setup = path.join(OUT, NAME + "-" + VERSION + "-setup.exe");
  await makeSfx("安装.cmd", "安装 " + NAME + "？（装到 %LOCALAPPDATA%\\" + NAME + "，并创建桌面/开始菜单图标）", setup);
  say("安装包：" + setup);

  summary();
})();

function summary() {
  const mb = (p) => (fs.existsSync(p) ? (fs.statSync(p).size / 1024 / 1024).toFixed(1) + " MB" : "-");
  say("----------------------------------------");
  say("绿色版目录 " + STAGE);
  say("zip      " + mb(path.join(OUT, NAME + "-" + VERSION + "-win64.zip")));
  say("便携版   " + mb(path.join(OUT, NAME + "-" + VERSION + "-portable.exe")));
  say("安装包   " + mb(path.join(OUT, NAME + "-" + VERSION + "-setup.exe")));
}
