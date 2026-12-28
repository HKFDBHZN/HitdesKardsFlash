/* restart-explorer.js —— 重启资源管理器（修「窗口在、点不到」的合成残留）
 *
 * 为什么单独写个脚本，而不是在 .cmd 里直接 taskkill + start：
 *   1) 杀掉 explorer 之后外壳会自己尝试拉起，时序没留够会「抢」，结果可能没有任务栏；
 *   2) 从 cmd 里 `start explorer.exe` 有时会被这次抢拉打断；
 *   3) 用 node 可以直接轮询「explorer 到底回来了没有」，失败能重试。
 *
 * 用法：node tools/restart-explorer.js            真正重启
 *       node tools/restart-explorer.js --dry-run  只检查，不动手
 */
"use strict";

const { execSync, spawn } = require("node:child_process");

const DRY = process.argv.includes("--dry-run");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function probe() {
  try {
    const out = execSync('tasklist /FI "IMAGENAME eq explorer.exe" /NH', { encoding: "utf8" });
    const lines = out.split(/\r?\n/).filter((l) => /explorer\.exe/i.test(l));
    const pids = lines.map((l) => {
      const m = l.match(/explorer\.exe\s+(\d+)/i);
      return m ? Number(m[1]) : null;
    }).filter(Boolean);
    return { count: pids.length, pids };
  } catch (e) {
    return { count: -1, pids: [] };
  }
}

(async function main() {
  const before = probe();
  console.log("[*] 当前 explorer 进程：" + (before.count > 0 ? before.pids.join(", ") : "没有在跑"));

  if (DRY) {
    console.log("[dry-run] 到此为止（没动 explorer）");
    return;
  }

  console.log("[*] 结束 explorer ...");
  try { execSync("taskkill /f /im explorer.exe", { stdio: "ignore" }); } catch (e) { /* 可能本来就没跑 */ }

  /* 等够时间：外壳会把桌面/任务栏一起拆掉，急着拉起来会打架 */
  console.log("[*] 等待 3 秒让外壳收尾 ...");
  await sleep(3000);

  for (let attempt = 1; attempt <= 3; attempt++) {
    console.log("[*] 第 " + attempt + " 次拉起 explorer ...");
    try {
      const p = spawn("explorer.exe", [], { detached: true, stdio: "ignore" });
      p.unref();
    } catch (e) {
      console.log("    spawn 失败：" + e.message);
    }
    await sleep(2500);
    const now = probe();
    if (now.count > 0) {
      console.log("[ok] explorer 已恢复（pid " + now.pids.join(", ") + "），任务栏应该回来了");
      console.log("[ok] 现在去点一下那块死区，应该能点了");
      return;
    }
    console.log("    还没起来，重试 ...");
  }

  console.log("[!] explorer 连续 3 次没起来。手动恢复：Ctrl+Shift+Esc 打开任务管理器");
  console.log("    文件 → 运行新任务 → 输入 explorer.exe → 回车");
})();
