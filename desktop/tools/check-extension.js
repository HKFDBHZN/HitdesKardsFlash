/* check-extension.js —— 证明「同一套源码仍然能当 Edge/Chromium 扩展用」
 * ==================================================================
 * 桌面化改造（堆叠 stack.js、桌面层 desktop-layer.js、shell-mode.js）都是
 * 加在 src/ 里的，这个脚本静态体检 src/ 是否还满足 MV3 扩展的硬要求：
 *
 *   1. manifest.json 合法、manifest_version=3、版本号与 package.json 一致
 *   2. manifest 里声明的图标 / newtab 页面文件真实存在
 *   3. newtab.html 引用的本地 js、css 全部存在（新增的 stack.js 等没漏）
 *   4. newtab.html 里没有内联脚本、没有 on* 内联事件（MV3 CSP 会拦）
 *   5. src/js 里没有 eval / new Function（MV3 CSP 会拦）
 *   6. chrome.* 只用了原来那 5 个（storage.local、runtime.lastError /
 *      getManifest / getURL、favicon），桌面端垫片覆盖的就是这些
 *   7. 每个 js 都能被 node 解析（语法级）
 *
 * 用法：node tools/check-extension.js   → 打印 PASS/FAIL，失败退出码 1
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const ROOT = path.join(__dirname, "..");
const SRC = path.join(ROOT, "src");
const rows = [];

function check(name, ok, extra) {
  rows.push({ name, ok: !!ok, extra: extra === undefined ? "" : String(extra) });
}

function exists(p) { try { return fs.statSync(p).isFile(); } catch (e) { return false; } }

/* ---------- 1. manifest ---------- */
const manPath = path.join(SRC, "manifest.json");
let man = null;
try {
  man = JSON.parse(fs.readFileSync(manPath, "utf8"));
  check("manifest.json 合法", true);
} catch (e) {
  check("manifest.json 合法", false, e.message);
}

if (man) {
  check("manifest_version = 3", man.manifest_version === 3, man.manifest_version);
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  check("版本号与 package.json 一致", man.version === pkg.version, man.version + " / " + pkg.version);

  const nt = man.chrome_url_overrides && man.chrome_url_overrides.newtab;
  check("chrome_url_overrides.newtab 仍在", !!nt, nt);
  if (nt) check("新标签页文件存在", exists(path.join(SRC, nt)), nt);

  const icons = man.icons || {};
  const missing = Object.keys(icons).filter((k) => !exists(path.join(SRC, icons[k])));
  check("manifest 图标文件齐全", missing.length === 0, missing.length ? "缺 " + missing.join(",") : Object.keys(icons).length + " 个");
}

/* ---------- 2. newtab.html ---------- */
const htmlPath = path.join(SRC, "newtab.html");
const html = fs.readFileSync(htmlPath, "utf8");

const refs = [];
const refRe = /<(?:script|link)[^>]*?(?:src|href)\s*=\s*"([^"]+)"/gi;
let m;
while ((m = refRe.exec(html))) {
  const p = m[1];
  if (/^(https?:|data:|#|\/\/)/i.test(p)) continue;
  refs.push(p);
}
const missingRefs = refs.filter((p) => !exists(path.join(SRC, p.replace(/[?#].*$/, ""))));
check("html 引用的本地资源都存在", missingRefs.length === 0,
  missingRefs.length ? "缺 " + missingRefs.join(",") : refs.length + " 个");

/* 内联脚本：<script> 后面没有 src 的 */
const inlineScripts = (html.match(/<script(?![^>]*\bsrc=)[^>]*>[\s\S]*?<\/script>/gi) || []);
check("没有内联 <script>（MV3 CSP）", inlineScripts.length === 0, inlineScripts.length + " 处");

/* 内联事件处理器 */
const inlineHandlers = (html.match(/\son[a-z]+\s*=\s*"/gi) || []);
check("没有 on* 内联事件（MV3 CSP）", inlineHandlers.length === 0, inlineHandlers.length + " 处");

/* 新加的两个文件确实被页面加载了（否则桌面端特性/堆叠是死的） */
check("stack.js 已被页面加载", /js\/stack\.js/.test(html));
check("desktop-layer.js 已被页面加载", /js\/desktop-layer\.js/.test(html));

/* ---------- 3. js 静态体检 ---------- */
const jsDir = path.join(SRC, "js");
const jsFiles = fs.readdirSync(jsDir).filter((f) => f.endsWith(".js"));

let syntaxBad = [];
jsFiles.forEach((f) => {
  try {
    execFileSync(process.execPath, ["--check", path.join(jsDir, f)], { stdio: "pipe" });
  } catch (e) {
    syntaxBad.push(f);
  }
});
check("所有 js 语法可解析", syntaxBad.length === 0, syntaxBad.join(",") || jsFiles.length + " 个");

const allJs = jsFiles.map((f) => ({ f, code: fs.readFileSync(path.join(jsDir, f), "utf8") }));
const evel = allJs.filter((x) => /\beval\s*\(|new\s+Function\s*\(/.test(x.code)).map((x) => x.f);
check("没有 eval / new Function（MV3 CSP）", evel.length === 0, evel.join(","));

/* chrome.* 只允许原来那 5 个触点 */
const ALLOW = new Set([
  "chrome.storage.local", "chrome.storage", "chrome.runtime.lastError",
  "chrome.runtime.getManifest", "chrome.runtime.getURL", "chrome.favicon",
  "chrome.", "chrome.runtime", "chrome.storage.local.get", "chrome.storage.local.set"
]);
const used = new Set();
allJs.forEach((x) => {
  const re = /chrome\.[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*/g;
  let mm;
  while ((mm = re.exec(x.code))) used.add(mm[0]);
});
const outside = [...used].filter((u) => !ALLOW.has(u) && !Object.keys(ALLOW).some((a) => u.startsWith(a + ".")));
check("chrome.* 未超出原扩展触点", outside.length === 0, outside.join(",") || [...used].length + " 处");

/* 桌面专属 API 必须被 window.DESK 守卫，不能让扩展里直接报错 */
const guardOk = allJs.filter((x) => /window\.DESK/.test(x.code))
  .every((x) => /if\s*\(!?\s*window\.DESK/.test(x.code) || /window\.DESK\s*&&/.test(x.code));
check("window.DESK 用法都有存在性守卫", guardOk);

/* Electron 里没有 window.prompt（调用即抛 "prompt() is and will not be supported"），
   在界面上表现为「点了没反应」。要用收纳模式自带的 .dw-ask 输入框。 */
const prompts = allJs.filter((x) => /window\.prompt\s*\(/.test(x.code)).map((x) => x.f);
check("没有 window.prompt（Electron 不支持，点了等于没反应）", prompts.length === 0, prompts.join(","));

/* ---------- 输出 ---------- */
let bad = 0;
rows.forEach((r) => {
  if (!r.ok) bad++;
  console.log((r.ok ? "  PASS " : "  FAIL ") + r.name + (r.extra ? "  [" + r.extra + "]" : ""));
});
console.log(bad === 0 ? "EXTENSION: PASS (" + rows.length + " 项)" : "EXTENSION: FAIL (" + bad + "/" + rows.length + " 项不合格)");
process.exit(bad === 0 ? 0 : 1);
