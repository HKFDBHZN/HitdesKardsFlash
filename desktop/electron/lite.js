/* lite.js —— 内置轻量数据源（不需要 ProcWatch 也能跑）
 *
 * 监听 127.0.0.1:8610，提供和 ProcWatch 同形的 HTTP 接口：
 *   GET /health
 *   GET /api/ext/overview[?only=…]
 *   GET /api/ext/detail
 *
 * 两种模式自动切换：
 *   1) 本机 127.0.0.1:8600 上有 ProcWatch 在跑 → 原样转发（拿到完整数据）
 *   2) 没有 → 用 Node 的 os 模块自己算 CPU / 内存 / 主机信息 / 历史曲线
 *
 * 这样「装了 ProcWatch 的用户」和「没装的用户」用同一个地址，界面不用改。
 * 只给得出 system / history 两个分支；disks / tunnels / mcsm / 插件分支返回空，
 * 需要那些数据的卡片会显示占位（README 里说明要装 ProcWatch）。
 */
"use strict";

const http = require("node:http");
const os = require("node:os");

const PORT = 8610;
const HOST = "127.0.0.1";
const PROCWATCH = "http://127.0.0.1:8600";
const TICK_MS = 2000;
const HISTORY_MAX = 240;        // 2s 一个点 → 约 8 分钟

let server = null;
let timer = null;
let history = [];               // [[ts, cpuPct, memPct], …]
let cpuPct = 0;
let memPct = 0;
let prevCpu = null;

/* ---------- 采样 ---------- */
function cpuTimes() {
  let idle = 0, total = 0;
  for (const c of os.cpus()) {
    for (const k in c.times) total += c.times[k];
    idle += c.times.idle;
  }
  return { idle, total };
}

function tick() {
  const cur = cpuTimes();
  if (prevCpu) {
    const dTotal = cur.total - prevCpu.total;
    const dIdle = cur.idle - prevCpu.idle;
    if (dTotal > 0) cpuPct = Math.max(0, Math.min(100, (1 - dIdle / dTotal) * 100));
  }
  prevCpu = cur;

  const total = os.totalmem(), free = os.freemem();
  memPct = total > 0 ? ((total - free) / total) * 100 : 0;

  const now = Math.floor(Date.now() / 1000);
  history.push([now, Math.round(cpuPct * 10) / 10, Math.round(memPct * 10) / 10]);
  if (history.length > HISTORY_MAX) history.shift();
}

function systemInfo() {
  const total = os.totalmem(), free = os.freemem();
  const up = Math.floor(os.uptime());
  let user = "";
  try { user = os.userInfo().username; } catch (e) { /* 忽略 */ }
  const cpus = os.cpus();
  return {
    hostname: os.hostname(),
    user: user,
    cpu_cores: cpus.length,
    cpu_cores_physical: cpus.length,
    cpu_pct: Math.round(cpuPct * 10) / 10,
    mem_pct: Math.round(memPct * 10) / 10,
    mem_total_mb: Math.round(total / 1048576),
    mem_used_mb: Math.round((total - free) / 1048576),
    mem_free_mb: Math.round(free / 1048576),
    swap_pct: 0,
    boot_time: Math.floor(Date.now() / 1000) - up,
    uptime_s: up,
    proc_count: 0,
    os: (os.type() + " " + os.release()),
    sample_interval_s: TICK_MS / 1000,
    lite: true
  };
}

function historyPayload() {
  const pts = history.slice();
  if (!pts.length) return { points: [], peak: { cpu: 0, mem: 0 }, avg: { cpu: 0, mem: 0 } };
  let peakC = 0, peakM = 0, sumC = 0, sumM = 0;
  for (const p of pts) {
    if (p[1] > peakC) peakC = p[1];
    if (p[2] > peakM) peakM = p[2];
    sumC += p[1]; sumM += p[2];
  }
  return {
    points: pts,
    peak: { cpu: peakC, mem: peakM },
    avg: { cpu: Math.round((sumC / pts.length) * 10) / 10, mem: Math.round((sumM / pts.length) * 10) / 10 }
  };
}

/* ---------- 转发到本机 ProcWatch（如果有） ---------- */
function tryProcWatch(path, timeoutMs) {
  return new Promise(function (resolve) {
    const req = http.get(PROCWATCH + path, { timeout: timeoutMs }, function (res) {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", function (c) { body += c; });
      res.on("end", function () {
        if (res.statusCode === 200) resolve({ ok: true, body: body });
        else resolve({ ok: false });
      });
    });
    req.on("timeout", function () { req.destroy(); resolve({ ok: false }); });
    req.on("error", function () { resolve({ ok: false }); });
  });
}

function overview(only) {
  const payload = {
    now: Date.now() / 1000,
    now_str: new Date().toLocaleString("zh-CN"),
    source: "hitdeskards-lite",
    schema: 2,
    system: systemInfo(),
    history: historyPayload(),
    mc_ports: [],
    disks: [],
    tunnels: [],
    mcsm: { enabled: false, online: false, error: "未安装 ProcWatch", instances: [], detail: "/api/ext/detail" },
    stale: {}
  };
  if (only) {
    const want = String(only).split(",").map(function (s) { return s.trim(); }).filter(Boolean);
    if (want.length) {
      const keep = { now: 1, now_str: 1, source: 1, schema: 1, stale: 1 };
      const out = {};
      for (const k of Object.keys(payload)) if (keep[k] || want.indexOf(k) >= 0) out[k] = payload[k];
      return out;
    }
  }
  return payload;
}

function detail() {
  return {
    now: Date.now() / 1000,
    now_str: new Date().toLocaleString("zh-CN"),
    source: "hitdeskards-lite",
    schema: 2,
    disks: [],
    tunnels: [],
    mcsm: { enabled: false, online: false, error: "未安装 ProcWatch", instances: [], logs: {} },
    stale: {}
  };
}

function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Cache-Control": "no-store"
  });
  res.end(body);
}

async function handle(req, res) {
  const u = new URL(req.url, "http://127.0.0.1");
  const p = u.pathname;

  if (p === "/health") return json(res, 200, { ok: true, version: "lite", port: PORT });

  // 有 ProcWatch 就转发，没有就用内置数据
  if (p === "/api/ext/overview" || p === "/api/ext/detail") {
    const fwd = await tryProcWatch(req.url, 1200);
    if (fwd.ok) {
      res.writeHead(200, {
        "Content-Type": "application/json; charset=utf-8",
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": "no-store"
      });
      res.end(fwd.body);
      return;
    }
    if (p === "/api/ext/overview") return json(res, 200, overview(u.searchParams.get("only")));
    return json(res, 200, detail());
  }

  json(res, 404, { ok: false, error: "not found" });
}

/* ---------- 生命周期 ---------- */
function start() {
  if (server) return PORT;
  tick();
  timer = setInterval(tick, TICK_MS);
  if (timer.unref) timer.unref();

  server = http.createServer(function (req, res) {
    handle(req, res).catch(function (e) {
      try { json(res, 500, { ok: false, error: String(e && e.message || e) }); } catch (e2) { /* 忽略 */ }
    });
  });
  server.on("error", function () { /* 端口被占：说明已经有一个实例在跑，忽略 */ });
  server.listen(PORT, HOST);
  return PORT;
}

function stop() {
  if (timer) { clearInterval(timer); timer = null; }
  if (server) { try { server.close(); } catch (e) { /* 忽略 */ } server = null; }
}

module.exports = { start, stop, PORT };
