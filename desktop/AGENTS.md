# HitdesKardsFlash（newtab-desktop）—— 给后续 AI/人的改造须知

这是「Edge 新标签页监控台」的**桌面外壳版**：同一套 `src/` 源码既能当 MV3 扩展用，
也能被 `electron/` 外壳装成桌面组件（卡片贴桌面、多屏、堆叠、滚轮切换）。

## 改之前先看

| 想看什么 | 去哪 |
|---|---|
| 怎么启动 / 怎么打包 / 已知环境坑 | `README.md`（很长，但坑都在里面） |
| 已经冻结、别重开的功能（磁贴调浏览器） | `交接.md` |
| **写卡片包（JSON）的完整规范** | `skills/card-authoring/SKILL.md` |
| 卡片包示例 | `skills/card-authoring/examples/*.json` |
| 旧文档里提的 `docs/CARD-SPEC.md` / `docs/CARD-AUTHORING.md` | 本工程没有，规范就是上面那个 skill |

## 硬约束（改了就是破坏老用户数据，别动）

- `src/js/config.js` 的 `SCHEMA_VERSION = 1`、`STORE_KEY = "newtab.config.v1"`。
- `src/js/cardpack.js` 的 `SPEC = "newtab-card-pack/1"`（v2 是 `newtab-card-pack/2`，**两版都收**）。
- `src/js/backup.js` 的 `SPEC = "newtab-backup/1"`。
- 卡片包**不执行任何代码**：不许 eval / new Function / 动态 script；动作只允许同源 http(s)、
  只 GET/POST、请求头只 Content-Type/Accept、只由用户点击触发。这条边界写在
  `src/js/cardpack.js` 的 actions 段注释里，别放开。
- 老配置、老备份、老 `/1` 卡片包必须继续能读（`CFG.upgrade` / `CFG.migrate` 负责迁移）。
- **卡片引擎新能力**（`rowActions` / `controls` / `form` / `table` / `sections` / `selectedPath`）：
  - 一律「**有才生效**」：没写这些字段的包，行为必须和 v1.7.x 完全一致。
  - 忙态按 `卡片类型:动作id:行key` 记账（`ACT.busy` Map，最多 4 并发），**不要**退回「全页一个 busy」。
  - `disabledWhen` 只有**写了**才拦，方向是「条件**不成立**就拦」——必须和渲染那边
    `disabled = !condMet(disabledWhen)` 严格对称（v1.8.0 两处方向反了，表现为「按钮能点、点了什么都不发生」）。
  - `fillBody()` 对「已经在引号里」的占位符只做转义、不再加引号（否则 `""d2""` 是坏 JSON）。
  - 控件值永远以数据为准，**不做本地乐观更新**；用户正在拖控件时 `valueFrom` 不回填。
  - 动作成功后要 `NT.resetPaintGate(source)`，否则界面要等到这张卡自己的刷新间隔（最长 5s）才跟得上。
  - 1.8.2 的四项：`optionsFrom` 收对象（`{path,value,label,suffix}` 字段映射）、`actionsFrom` 数据驱动按钮组
    （`{value}` = 元素/其 value 字段，`{item.xxx}` = 元素字段，id 自动生成）、`refresh:{mode:"bridge",paths}`
    透传成 `?only=`（**后端可以忽略，绝不能依赖它返回部分数据**）、`params.type:"number"` 读出来必须是数字。
- **堆叠切换动画**（`src/js/stack.js`）：任何「延时把卡片藏起来」的地方都必须带版本号防护
  （`el.__stAnim`，`setVisible`/`animateIn`/`animateOut` 各自 +1，定时器醒来先比号）。
  不这么写就会出现「快速滚滚轮，卡片消失」——旧的 `animateOut` 定时器会把已经切回来的当前卡藏掉
  （v1.8.3 修的就是这个）。回归用 `tools/probe-stack.js`（13 项，含反向往返风暴）。
- **收纳模式**（`electron/drawer.js` + `src/js/drawer.js` + `src/css/drawer.css`）：
  - 收纳页里的卡片用 `card.vpage = <页 id>` + `card.display = 999`（屏外哨兵）标记，
    **别把 999 改回真实屏号**——那就是「常态不被加载、只在收纳模式可见」的全部实现。
  - 收纳文件落在 `drawer.json` 的 `rootDir`（默认 `<数据目录>\drawer`），每页一个子目录；
    `fullPath()` 里那道「路径必须在收纳目录内」的检查不许去掉（防 `../` 跑出去）。
  - 面板窗口是**按需创建**的：只有按 `Alt+X` 才建窗、才 `BRIDGE.start()`，收起时 `BRIDGE.stop()`；
    别改成常驻轮询，那是它「平时零开销」的前提。
  - 不支持 Win32 亚克力：模糊是「唤出前 `desktopCapturer` 截该屏 → 页面 CSS blur」，
    圆角是 CSS `border-radius`（Win10 没有 DWM 圆角）。换实现前先看 README 的说明。
  - **界面上不要用 `window.prompt`**：Electron 不实现它（调用即抛，被监听器吞掉 = 点了没反应）。
    要输名字就用收纳模式的 `askText()`（`.dw-ask` 弹层）；`tools/check-extension.js` 会拦这个。
  - 背景截图必须**异步推**（`dw:backdrop`）：`drawer:bootstrap` 里 `await` 截图会把面板首帧拖死。
  - 文件图标走 `iconFor()`：`.lnk` / `.url` **必须**先顺着快捷方式取目标程序的图标
    （`app.getFileIcon(lnk)` 只给系统那个通用白图标，两个不同快捷方式出来字节完全一样）。
    图标按 48px 取、CSS 里 `object-fit: contain` 缩进 36px 的盒子。

## 改完必须跑的回归（全绿的基线）

```powershell
# 自检（含卡片包 / 数据源 / 刷新计划 / 动作校验）
.\node_modules\electron\dist\electron.exe . --no-sandbox --selftest
# 扩展形态：html+js 引用完整、15 个 js 语法可解析
node tools\check-extension.js
.\node_modules\electron\dist\electron.exe tools\load-as-extension.js --no-sandbox
# 卡片包引擎（假 ProcWatch，真点按钮）
.\node_modules\electron\dist\electron.exe tools\probe-actions.js --no-sandbox
.\node_modules\electron\dist\electron.exe tools\probe-actions.js --no-sandbox --shot=shot-actions.png
# 引擎新能力：行内按钮 / 忙态并发 / 退避 / 控件回填 / 表单 / 表格 / 条件 / 分区（44 项）
.\node_modules\electron\dist\electron.exe tools\probe-kit.js --no-sandbox --shot=data\shot-kit.png
# 只校验一个卡片包 JSON
.\node_modules\electron\dist\electron.exe tools\check-pack.js --no-sandbox 我的包.json
# 双数据源 / 真实两台 ProcWatch
.\node_modules\electron\dist\electron.exe tools\probe-sources.js --no-sandbox
.\node_modules\electron\dist\electron.exe tools\probe-live.js --no-sandbox
# 布局 / 拖动 / 不闪
.\node_modules\electron\dist\electron.exe tools\probe-edit-ui.js --no-sandbox
.\node_modules\electron\dist\electron.exe tools\probe-drag.js --no-sandbox
# 堆叠：快速滚轮不出「卡片消失」（13 项，含反向风暴）
.\node_modules\electron\dist\electron.exe tools\probe-stack.js --no-sandbox
# 收纳模式（真开窗、真键盘翻页、真文件操作、真点顶栏按钮、真取快捷方式图标，34 项）
.\node_modules\electron\dist\electron.exe . --no-sandbox --drawer-probe --data=data\scratch-drawer
```

- **`--no-sandbox` 是必须的**：在受限终端/沙箱里 Chromium 起不来，退出码 `0x80000003`。
- 探针窗口要**可见**（可以摆到屏幕外），隐藏窗口里 CSS 过渡不推进，断言会假失败。
- 自检/探针别跑在真实存档上（`--selftest` 会清空 cards），`resolveDataDir()` 已经把
  `--selftest`/`--nav-probe` 指到 `data/scratch`。
- 打包：`打包-发布版.cmd`（或 `node tools/build-portable.js`），产物在 `D:\HitdesKardsFlash-build`；
  打包前先杀掉正在跑的 `HitdesKardsFlash.exe`，否则目录删不掉（EPERM）；打完记得把
  `data/config.json` 与 `data/window.json` 写回 build 目录（打包会清空 data/）。
