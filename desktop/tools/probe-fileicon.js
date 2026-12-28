/* 看一看 app.getFileIcon 对某个文件到底给了什么（收纳模式取图标的诊断工具）
   用法：electron tools/probe-fileicon.js --no-sandbox "C:\path\a.lnk" "C:\path\b.exe"
*/
const { app, shell } = require("electron");
const path = require("path");
const fs = require("fs");

const targets = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const dumpArg = process.argv.find((a) => a.startsWith("--dump="));
const dumpDir = dumpArg ? dumpArg.slice(7) : "";
if (dumpDir) fs.mkdirSync(dumpDir, { recursive: true });

function dump(img, tag) {
  if (!dumpDir || !img || img.isEmpty()) return;
  try { fs.writeFileSync(path.join(dumpDir, tag + ".png"), img.toPNG()); } catch (e) { /* 忽略 */ }
}

function describe(img) {
  if (!img) return { ok: false, why: "null" };
  const empty = img.isEmpty();
  const size = empty ? { width: 0, height: 0 } : img.getSize();
  const url = empty ? "" : img.toDataURL();
  return { ok: !empty, width: size.width, height: size.height, dataUrlLen: url.length };
}

async function tryOne(p) {
  const out = { file: p, exists: require("fs").existsSync(p), kind: path.extname(p).toLowerCase() };
  for (const size of ["small", "normal", "large"]) {
    try {
      const img = await app.getFileIcon(p, { size });
      out[size] = describe(img);
      dump(img, path.basename(p, path.extname(p)) + "-" + size);
    } catch (e) {
      out[size] = { ok: false, why: String((e && e.message) || e) };
    }
  }
  if (out.kind === ".lnk") {
    try {
      const link = shell.readShortcutLink(p);
      out.link = { target: link.target, args: link.args, icon: link.icon, iconIndex: link.iconIndex };
      if (link.target) {
        try {
          const img = await app.getFileIcon(link.target, { size: "normal" });
          out.targetIcon = describe(img);
          dump(img, path.basename(p, path.extname(p)) + "-target");
        } catch (e) {
          out.targetIcon = { ok: false, why: String((e && e.message) || e) };
        }
      }
      if (link.icon) {
        try {
          out.linkIconFile = describe(await app.getFileIcon(link.icon, { size: "normal" }));
        } catch (e) {
          out.linkIconFile = { ok: false, why: String((e && e.message) || e) };
        }
      }
    } catch (e) {
      out.link = { error: String((e && e.message) || e) };
    }
  }
  return out;
}

app.commandLine.appendSwitch("no-sandbox");
app.whenReady().then(async () => {
  const results = [];
  for (const t of targets) results.push(await tryOne(t));
  console.log("FILEICON " + JSON.stringify(results, null, 2));
  app.exit(0);
});
