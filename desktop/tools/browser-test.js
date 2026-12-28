/* browser-test.js —— 「点磁贴不打开浏览器」的现场体检
 *
 * 它做四件事，全部只读 + 一次真实启动尝试：
 *   ① 打印当前进程的完整性级别 / 是否在 AppContainer 里（这两样会直接导致
 *      「Edge 建不了 profile 锁 → 退出码 21 → 浏览器根本不出现」）
 *   ② 试一下能不能往 Edge 的 User Data 目录写文件
 *   ③ 用和程序里完全相同的方式起一次 msedge（带 URL），报告退出码
 *   ④ 数一下 msedge 进程数
 *
 * 用法：双击 诊断-浏览器.cmd（或 node tools/browser-test.js）
 * 结果写到 browser-test.txt 并自动打开。
 */
"use strict";

const { spawn, execSync, execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const OUT = path.join(ROOT, "browser-test.txt");
const EXE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const URL = "https://www.bilibili.com/";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const out = [];
const log = (s) => { out.push(s); console.log(s); };

function ps(cmd) {
  try { return execFileSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", cmd], { encoding: "utf8" }).trim(); }
  catch (e) { return "(失败: " + e.message + ")"; }
}

function countEdge() {
  try {
    return execSync('tasklist /FI "IMAGENAME eq msedge.exe" /NH', { encoding: "utf8" })
      .split(/\r?\n/).filter((l) => /msedge/i.test(l)).length;
  } catch (e) { return -1; }
}

(async function main() {
  log("==== 浏览器启动体检 " + new Date().toLocaleString() + " ====");

  log("");
  log("① 当前进程身份");
  const il = ps("(whoami /groups | Select-String -Pattern 'Mandatory Label|强制标签').ToString().Trim()");
  log("   完整性级别：" + (il || "(读不到)"));
  const appc = ps("(whoami /groups | Select-String -Pattern 'AppContainer|应用容器').ToString().Trim()");
  log("   AppContainer：" + (appc || "不在 AppContainer 里（正常）"));

  log("");
  log("② 能不能写 Edge 的 User Data 目录");
  const ud = path.join(process.env.LOCALAPPDATA || "", "Microsoft", "Edge", "User Data");
  log("   目录：" + ud + "  存在=" + fs.existsSync(ud));
  let writeOk = "否";
  try {
    const probe = path.join(ud, "nt-probe-" + Date.now() + ".tmp");
    fs.writeFileSync(probe, "x");
    fs.unlinkSync(probe);
    writeOk = "是";
  } catch (e) { writeOk = "否（" + e.code + " " + e.message + "）"; }
  log("   可写：" + writeOk);
  const lock = path.join(ud, "lockfile");
  log("   lockfile 存在=" + fs.existsSync(lock));

  log("");
  log("③ 用程序里同样的方式启动一次 msedge");
  const before = countEdge();
  log("   启动前 msedge 进程数：" + before);
  let exitCode = null;
  let stderr = "";
  try {
    const p = spawn(EXE, [URL], { stdio: ["ignore", "ignore", "pipe"] });
    if (p.stderr) p.stderr.on("data", (d) => { stderr += String(d); });
    p.on("exit", (c) => { exitCode = c; });
    await sleep(7000);
  } catch (e) {
    log("   spawn 抛异常：" + e.message);
  }
  const after = countEdge();
  log("   启动后 msedge 进程数：" + after);
  log("   子进程退出码：" + (exitCode === null ? "(还活着 = 正常)" : exitCode));
  const key = stderr.split(/\r?\n/).filter((l) => /singleton|Lock file|profile|ERROR/i.test(l)).slice(0, 3);
  if (key.length) { log("   关键报错："); key.forEach((l) => log("     " + l.trim())); }

  log("");
  log("④ 结论");
  if (exitCode === 21) {
    log("   Edge 退出码 21 = 建不了 profile 锁。原因通常是：");
    log("     · 当前进程降权 / 在 AppContainer 里（上面 ① 会显示）");
    log("     · 已经有 Edge 在跑但属于别的用户或已卡死（下面列一下进程）");
    log("     · User Data 目录被 ACL 拒绝（上面 ② 显示不可写）");
  } else if (after > 0) {
    log("   浏览器正常起来了 → 这条路径没问题，问题在程序里（把 trace.log 一起发我）");
  } else {
    log("   进程数没涨、退出码也不是 21 → 再跑一次看是否偶发");
  }
  log("");
  log("   当前 msedge 进程：");
  log(ps("(Get-Process msedge -ErrorAction SilentlyContinue | Select-Object Id,StartTime,MainWindowTitle | Format-Table -AutoSize | Out-String).Trim()") || "   (没有)");

  fs.writeFileSync(OUT, out.join("\r\n"), "utf8");
  try { require("node:child_process").spawn("notepad.exe", [OUT], { detached: true, stdio: "ignore" }).unref(); } catch (e) { /* 忽略 */ }
  process.exitCode = 0;
})();
