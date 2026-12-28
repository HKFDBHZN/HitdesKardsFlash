# newtab-desktop

把 `newtab`（Edge MV3 新标签页 · 服务器监控台）搬到 Windows 桌面。
**业务代码没重写**：`src/` 是原扩展的逐字源码（13 个 IIFE + 本轮新增的 `stack.js` / `desktop-layer.js`），
外壳只做四件事——开窗、把 `chrome.*` 垫起来、给数据桥补 CORS 头、把窗口摆到桌面底层。

## v1.8.3 修了什么（堆叠里快速滚轮，卡片会消失）

**现象**：卡片放进堆叠后，快速滚滚轮切卡，那一格会突然变空（卡片不见了），
慢一点滚就正常；堆叠里成员越少越容易撞出来。

**根因**：切换动画是「给旧卡加 `.stack-anim-out`，220ms 后由 `setTimeout` 去掉
`.stack-active` 并加上 `.stack-hidden`（CSS 是 `display:none !important`）」。
快速滚轮会在 220ms 内又切回同一张卡 —— `animateIn()` 把它重新上屏，
但**上面那个旧定时器照样到点执行**，把正在显示的卡片又藏了 ⇒ 那一格变空。
（滚得快时还会有连环效应：3 张卡的堆叠连滚 3 下，每个成员的定时器互相踩。）

**修法**（`src/js/stack.js`）：
- 每张卡身上记一个「动画版本号」`el.__stAnim`；`setVisible` / `animateIn` / `animateOut`
  每次动它就 +1，动画定时器醒来先比版本号，**对不上就什么都不做**（这一手等于自动取消旧定时器）。
- `activate()` 收尾再补一道保险：当前这张卡要是处于 `.stack-hidden`，立刻摆回可见。
- `setVisible()` 顺手把 `stack-anim-in/-out` 一起摘掉，避免残留动画让卡片停在 `opacity:0`。

**验证**：新增 `tools/probe-stack.js`（13 项），照人手极限速度打时序（每 20ms 一个滚轮事件、
外加「每 15ms 反向一次」的往返风暴），断言每次风暴之后「每个堆叠恰好 1 张可见、且就是 active 那张」。
- 修复前跑：6 项失败，`visible=0` —— 完全复现你说的「卡片消失」；
- 修复后跑：**STACK: PASS (13 项)**。

## v1.8.2 修了什么（`CARD-ENGINE-GAPS` 第 2 版：他们要的四项）

DriverHub 复跑过 1.8.1 后把剩下的排了序，这一版按序落地：

| 他们的编号 | 需求 | 现在的行为 |
|---|---|---|
| P4 | `optionsFrom` 只能取 `[[值,显示名]]`/`[{value,label}]`，业务对象数组没法用 | `optionsFrom` 也收对象：`{path, value:"slot", label:"name", suffix:" Hz"}` —— 字段映射后生成选项；纯数值数组也能用（`suffix` 拼单位）。字符串写法完全不变 |
| P8 | 按钮组只能写死，`polling_supported` 变了要重发包 | 新增 `actionsFrom`：`{id, path, label:"{value} Hz", method, url, body, …}` 按数据生成一组按钮，元素个数变了按钮就跟着变；`{value}` = 元素本身或其 `value` 字段，`{item.xxx}` = 元素字段 |
| P9 | `refresh` 只能整份重拉 overview | `refresh:{mode:"bridge", paths:["devicehub.active_device"]}` 会把分支作为 `?only=…` 传给后端（后端支持就只读那几个分支；不支持原样返回整份，功能不受影响）。`"soft"` 仍是「只重画」 |
| P10 | `params` 只有 `bool/text/select`，阈值、行数只能做成三档 | 新增 `type:"number"`（`min`/`max`/`step`/`suffix`），读出来就是数字；类型/范围/默认值/key 重复都会被校验拦 |

验证：
- `tools/probe-kit.js` **63 项 PASS**（新增 7 项：optionsFrom 映射出「默认/游戏」两个槽并断言请求体 `slot=2`、
  actionsFrom 按 `polling_supported` 生成 4 个按钮、点第三个发出 `hz=500`、`?only=devicehub.active_device` 真到了后端、
  `params` number 的四种错误写法都被拒）
- `--selftest` **46 项 PASS**（新增 5 项 1.8.2 冒烟）
- **DriverHub 外部回归：`validate.mjs` 143/143 PASS**（17 卡）、`cross-check.cjs` 17 卡 0 unresolved、
  `check-pack` 对他们 17 张卡全通过
- `skills/card-authoring/` 同步：新增 `actionsFrom` / `optionsFrom` 映射 / `refresh.paths` / `params` number 四节，
  新增示例 `examples/05-gaps2.json`

## v1.8.1 修了什么（DriverHub 提的 `CARD-ENGINE-GAPS`，P0–P7 全部落地）

需求书：`docs/CARD-ENGINE-GAPS.md`。**红线还是那七条，一条没松**。

| 级别 | 问题 | 现在的行为 |
|---|---|---|
| P0 | `disabledWhen` 的运行时闸门方向反了：渲染按「条件成立才可点」，执行却按「成立就拦」⇒ 看着能点、点下去什么都不发生 | 两处方向统一成「条件**不成立**才拦」；`skipped:"disabled"` 只在真该拦时出现。探针补了对称断言：**渲染成可点的行按钮点一次必须真的发 1 次请求** |
| P1 | `gte/lte` 把 `null` 当 0（没上报电量也被判成低电量） | 条件新增 `"null": "fail"(默认) / "zero"(旧行为) / "pass"`，写错被校验拒绝 |
| P2/P4 | 只有「藏起来」和「置灰」两个极端，没有「可点但当前就是它」 | 动作新增 `activeWhen`（别名 `tone`），命中就加 `is-active` 类（实心强调色），**仍然可点**；卡片按钮与行内按钮都支持 |
| P3 | `select` 的选项只能硬编码，改键/配置槽/报告率没法随设备变 | 控件新增 `optionsFrom: "数据路径"`，列表一变就重建下拉并尽量保留原选中值；`options` 也收 `[{value,label}]` |
| P5 | `refresh:"bridge"` 每次都重拉整份 overview（USB 全量读 700ms+，点一下整页闪） | `refresh:"soft"` → **只重画界面、不重拉数据**；`{mode:"soft"}` 仍保留「软刷新」语义 |
| P6 | `text` widget 没有空态 | 吃 `emptyText`（没数据时显示「暂时没有日志」这类文案） |
| P7 | 表格数字列没对齐、行内控件被行高裁掉 | `columns[].align` 已生效；行内控件压到 18px、行高 24px 自适应 |

验证：
- 我们自己的 `tools/probe-kit.js` **56 项 PASS**（新增 12 项：P0 双向闸门、P1 三种 null、P2/P4 is-active、
  P3 optionsFrom 动态重建、P5 soft 不重拉、P6 空态、P7 右对齐）。
- `SELFTEST` 追加 5 项冒烟（共 41 项）全 PASS。
- **DriverHub 那边的外部回归 `tools/check-pack.js`：134/134 PASS**
  （17 张真机卡 · 4 台设备 · 3 个音频输出，逐字比对 method/URL/body）。
- `skills/card-authoring/` 同步：新增 `activeWhen` / `optionsFrom` / `null` / `refresh:"soft"` 的说明与坑，
  新增 `examples/04-gaps.json`（5 张卡示范这套新能力，`check-pack` 通过）。

## v1.8.0 卡片引擎新增了什么

需求书：`D:\DriverHub-build\卡片引擎需要新增的能力.md`。**红线一条没松**：不 eval、不 new Function、
不加载外部脚本、只 http(s)、只同源、只 GET/POST、请求头只有 Content-Type/Accept、只有用户点击才发请求。
新字段全部「**有才生效**」，老 `/1`、`/2` 包行为完全不变。

| 需求 | 落地 |
|---|---|
| R1 列表每行按钮 | `view.rowActions[]`；动作里的 `{字段}` 就是该行字段（`id` / `item.id` 都认）；行按钮点击不冒泡；没配不留白 |
| R2 控件 | `view.controls[]`：`slider/number/select/color/switch`；`submitOn` 默认 `change`（拖动只更新数字、松手才发请求）；`{value}` = 本控件值，`{<控件id>}` = 别的控件值；`valueFrom` 回填但用户正在拖时不回填 |
| R3 忙态 | 不再全页互斥：按 `卡片类型:动作id:行key` 记账，最多 4 并发，同一键 500ms 去重（同卡其它按钮照常能点） |
| R4 结果取自响应体 | `okFrom` / `toastFrom` / `errorFrom`；非 2xx **或** `body.ok===false` 都算失败；`code` 一并进 toast；不把响应体写进卡片字段 |
| R5 多字段提交 | `view.form{fields, required, submit{method,url,body}}` |
| R6 表格 | `widget:"table"` + `view.columns[{key,label,width,format,align,control}]`，列里可带行内控件 |
| R7 条件 | 新增 `in` / `exists` / `not` / `and` / `or`；**修** `gte/lte` 遇 `null` 被 `Number(null)=0` 放过的误判 |
| R8 刷新与退避 | 动作 `refresh:{mode:"soft"}` + `minIntervalMs`；失败指数退避 1s→2s→4s…上限 30s |
| R9 选中高亮 | `view.selectedPath`（只读引用，只加 `is-sel` 类，不写数据） |
| R10 分区 | `sections[{widget,view,size}]` 竖排 |
| §2 小坑 | `text` widget 现在吃 `emptyText`；列表 `.dot` 给死 7×7（原来在产品 CSS 下被压成 0×0）；`params` 用在别的 widget 上给 warning 不拦 |

顺带修的一个真 bug：`fillBody()` 以前对**已经在引号里**的占位符还会再加一层引号，
`"deviceId":"{id}"` 会变成 `""d2""`（坏 JSON）—— 现在只做转义。

验证：`tools/probe-kit.js` **44 项 PASS**（行内按钮/忙态并发/退避/控件回填/表单/表格/条件/分区），
`tools/probe-actions.js` 43 项 PASS，`SELFTEST` 追加 9 项冒烟检查后仍 PASS。
`skills/card-authoring/` 同步更新，新增 `examples/03-advanced.json`。

## v1.7.2 修了什么

- **修：收纳模式里的快捷方式（.lnk / .url）没有图标**。原因很具体：`app.getFileIcon()` 对 `.lnk`
  返回的是系统那个**通用的白页快捷方式图标**——所以两个完全不同的快捷方式画出来字节一模一样
  （实测 EasyDesktop.lnk 与 UU远程.lnk 的图标 PNG 都是 960 字节、17 色、覆盖率 0.71）。
  现在先顺着快捷方式找目标（`.lnk` 用 `shell.readShortcutLink()` 取 `icon`/`target`，
  `.url` 读 `IconFile=` / `URL=`），用**目标程序自己的图标**，找不到才退回文件本身。
  实测：EasyDesktop → `D:\easydesktop\easyDesktop.exe` 的图标（9 色、覆盖率 0.99），
  UU远程 → `D:\uuyc\GameViewer\GameViewer.exe` 的图标（6 色、覆盖率 0.45），两者明显不同。
- 图标按 **48px** 取（面板里 36px 的盒子、屏幕又是 125% 缩放，取小了会糊），
  新加 `.dw-tile-ico img { width:100%; height:100%; object-fit:contain }`（原来没有这条，
  图片按原始尺寸塞进 36px 的 `overflow:hidden` 盒子里会被裁）。
- `--drawer-probe` 从 31 项加到 **34 项**：新增「磁贴上真的插了图标 `<img>`（`data:`）」
  「图标量出可见尺寸」「用的是目标程序的图标（不是通用白图标）」。
- 新增诊断工具 `tools/probe-fileicon.js`：`electron tools/probe-fileicon.js --no-sandbox --dump=目录 a.lnk`
  会列出 small/normal/large 三种尺寸的图标信息，并顺手把图标 PNG 落盘，方便看「到底给了什么图」。

## v1.7.1 修了什么

- **修：收纳模式里点「＋收纳页」「＋文件夹」「改名」都没反应**。根因是那几个入口用了
  `window.prompt()`，而 **Electron 根本不实现 prompt**（调用即抛 `prompt() is and will not be supported`，
  又被 `addEventListener` 里的错误吞掉），所以表现为「点了一点动静都没有」。
  现在换成收纳模式自带的输入框（`.dw-ask`，回车=确定、Esc=取消、点遮罩=取消）。
  `tools/check-extension.js` 也加了静态检查：`src/js` 里再出现 `window.prompt(` 直接 FAIL。
- **修：收纳面板首帧被背景截图拖住**。原来 `drawer:bootstrap` 里 `await` 了整屏截图 + JPEG，
  高分屏/机器忙的时候要几百毫秒到十几秒，按 `Alt+X` 像没反应。
  现在 bootstrap 立刻返回，截图改成 `dw:backdrop` 异步推送，面板先出来、磨砂背景随后糊上。
- `--drawer-probe` 从 29 项加到 **31 项**：新增「点按钮会弹输入框」「输入名字后真的建出收纳页」
  （也就是这次这个 bug 的回归测试），ready 等待放宽到 25s。

## v1.7.0 变了什么

- **新增：收纳模式** —— `Alt+X` 从屏幕下沿滑出的圆角半透明面板：按屏 / 按自建「收纳页」翻看卡片
  （`↑↓` / `W S` / 滚轮），还能直接把快捷方式、文件、文件夹拖进去（可建文件夹、可删到回收站、
  收纳目录可自定义到任何位置，等于替代桌面）。透明度 / 背景色 / 模糊 / 圆角 / 快捷键都能调。
  和桌面模式可以同时开。详见下面「收纳模式」。
- **删除：窗口模式**（托盘菜单里那个「窗口模式 ⇄ 桌面模式」的切换，以及 `启动-窗口模式.cmd`）。
  启动就是桌面模式。内部仍留 `--mode=window` 给自检 / 截图 / 探针。
- **探针**：`--drawer-probe`（29 项）、`--drawer-shot=xxx.png`。

## v1.6.0 变了什么

- **新增**：卡片包**动作能力** —— `widget: "actions"` / `view.actions: true`，点按钮向数据源发 GET/POST，
  声明式条件、确认框、pending 态、失败不清数据。兼容 `/1` 与 `/2`，老包不受影响。
  规范见 `skills/card-authoring/SKILL.md`，示例 `skills/card-authoring/examples/*.json`。
- **新增**：`tools/check-pack.js`（不开界面校验卡片包）、`tools/probe-actions.js`（42 项动作探针）。
- **移除**：「快捷图标」卡片（磁贴）、拖放磁贴（`js/pin-drop.js`）、托盘「固定快捷方式…」、
  托盘「抓一份现场」「测试打开浏览器」。详见下面「v1.6.0 移除的东西」。

## 两种模式

| 模式 | 外观 | 用途 |
|---|---|---|
| **桌面模式** | 无边框、**全透明、没有任何背景**，只有卡片浮在壁纸上；不占任务栏、不抢焦点、压在最底层 | 当桌面组件：卡片就摆在你桌面上，别的程序窗口会盖住它 |
| **收纳模式** | `Alt+X` 从屏幕下沿滑出来的面板：无边框、圆角、背景半透明 + 模糊（都可调），没有最小化/关闭/最大化那一行 | 当托盘/应用坞：卡片按屏分组翻看，同时把快捷方式、文件、文件夹收在一处 |

**窗口模式已经删掉了**（v1.7.0）。它只是当初开发时看的那个普通窗口；现在要「像网页那样看」就用收纳模式，
要「摆在桌面上」就用桌面模式。内部仍保留 `--mode=window` / `?mode=window` 给自检、截图、探针用，
但托盘菜单、启动器、文档里都不再出现它。

桌面模式下页面自己的底色、背景层、网格纹理、顶栏**全部不画**（`html[data-nt-mode="desktop"]` 那套 CSS），
窗口本身是透明的，所以看到的背景永远是你的壁纸本身。

```powershell
cd .
.\start.ps1                 # 桌面模式（卡片浮在壁纸上）+ 收纳模式（Alt+X）
.\start.ps1 -DevTools       # 带开发者工具
```

首次需要 `npm install`（已装好；换机时 `npm i` 前先设镜像：
`$env:ELECTRON_MIRROR='https://npmmirror.com/mirrors/electron/'`）。

## 桌面模式怎么用

- 顶栏默认收起（它会把壁纸挡掉）。**`Ctrl+Alt+E` 进 / 出编辑布局**。`Ctrl+Alt+R` 立即刷新数据。
  编辑时顶栏**不会一进来就挂着**：它藏在屏幕外，把鼠标贴到屏幕最上方（6px 内）才滑下来，
  移开又收回——这样它永远不压卡片，也**不需要为了它把网格往下挪**。
  早先试过「编辑时整体下移 56px」，结果编辑态和实际位置对不上（一退出编辑卡片就跳回原位），
  已经撤掉，现在进 / 出编辑卡片像素位置**一模一样**（`tools/probe-edit-ui.js` 断言 0px 位移）。
- **怎么往桌面上加卡片**：`Ctrl+Alt+E` → 鼠标贴屏幕最上方 → 顶栏出现「添加卡片」，点开选类型即可
  （新卡落在当前这块屏的第一个空位）；这块屏还一张卡都没有时，屏幕中间也会浮出
  「添加卡片 / 导入卡片包 / 看示例卡片包」三个按钮。想直接搬旧的卡片包：同一个界面里
  「导入卡片包」贴 JSON，或「备份 → 导入 .json」整份迁移。再按一次 `Ctrl+Alt+E` 退出编辑。
  加卡时带 `display`（本屏序号），所以副屏加的卡就留在副屏；齿轮里也能随时改「显示在哪块屏幕」。
- **卡片不会掉到屏幕外面**：桌面模式窗口不滚动，掉出去就既拖不回来、× 也点不到，所以
  拖 / 缩放 / 新建都按「可见行数」夹一遍（`GRID.maxRows()` + `fitRect`）；
  启动、进编辑、改分辨率时还会跑一次 `GRID.rescueOffscreen()` 把已经跑出去的卡片/堆叠
  拉回空位并提示「N 张卡片原本在屏幕外，已挪回可见区域」。
- **网格铺满屏幕**：行数由真实可用高度反推（`GRID.availableHeight()`），除不尽的零头摊进行间距（最多 +8px），
  并且用 `--rows` 显式声明行数——否则网格只到「有卡片的那一行」为止，最下面那一行永远落不进卡片。
  实测：可用高度与网格高度差 0px，最后一行 `nearestFree` 能返回 `y = rows-1`（`probe-edit-ui.js` 第 7 项）。
- 托盘图标右键是完整菜单：显示 / 隐藏、编辑布局、刷新、**收纳模式（Alt+X）**、
  **置底层 ⇄ 壁纸层**、打开数据目录、退出。桌面模式不占任务栏，托盘是唯一入口。
- 鼠标：默认**穿透**（点得到桌面图标、壁纸右键也正常），指针移到卡片上时自动恢复可交互
  （能点、能滚轮切堆叠），移开又变回穿透。编辑模式或弹窗打开时全程可交互。
  实现上有个坑：`setIgnoreMouseEvents(true, { forward: true })` 在这种窗上**并不会**把
  `mousemove` 送进页面（实测页面里事件计数恒为 0），所以判定不能靠事件——主进程按 50ms
  轮询 `screen.getCursorScreenPoint()`，把窗口内坐标推给页面，页面用 `elementFromPoint`
  做命中测试再回调 `win:mouse`。实测日志：指针在卡片上 `state=hit el=card-err`，
  挪到空白处 `state=ignore el=BODY`。
- 两种底层可选（托盘菜单切换，或启动参数 `--layer=bottom|wallpaper`）：
  - **置底层（默认）**：普通窗口压到最底 + `WS_EX_NOACTIVATE`。看得见、点得动、滚轮能切堆叠；
  - **壁纸层**：`SetParent` 到 Explorer 的 WorkerW（Rainmeter 那套）。图标之下、永远被盖住，
    但系统不会把鼠标事件给到它——只适合纯展示，滚轮切堆叠用不了。
    实测日志：`[desktop] 已钉到壁纸层 worker=143120`。

## 收纳模式（Alt+X 滑出的面板）

一块从**屏幕下沿滑出来**的面板，鼠标在哪块屏就出在哪块屏；窗口本身无边框、**没有最小化/关闭/最大化那一行**，
最外层是圆角，背景半透明 + 模糊（透明度 / 背景色 / 模糊程度 / 圆角全可调）。
它和桌面模式**可以同时开着**，平时当托盘/应用坞用。

- **开 / 收**：`Alt+X`（可在设置里改，例如 `Ctrl+Shift+D`）；**再按一次**或**窗口失焦**都会收回，`Esc` 也收回。
  面板第一次按 `Alt+X` 才创建窗口，平时不建窗、不轮询数据（零开销）。
- **翻页看哪块屏的卡片**：面板里按 `↑` / `↓`、`W` / `S`，或者**滚轮**，在页面之间切换；
  到两头会绕回去。页面 = 「屏幕 1 / 屏幕 2 …」+ 你自己建的**收纳页**。
  设置里「在这个模式显示」可以勾掉不想在这看的屏。
- **收纳页**：只在收纳模式出现的页面（桌面模式**不会加载**它）。
  它的卡片 `display` 写成屏外哨兵 `999`，所以永远不会出现在桌面上；`＋ 卡片` 给当前收纳页加卡片，
  右键卡片可以从这页移除。收纳页里的文件目录是 `<收纳根目录>\<页 id>`。
- **收纳文件 / 快捷方式 / 文件夹**（直接替代桌面）：
  - 把文件、快捷方式、文件夹**拖进面板**就收进来（默认**复制**，可在设置里改成**移动**）；
  - `＋ 文件夹`新建文件夹；**双击**打开；右键 = 打开 / 在资源管理器里看 / 重命名 / 删除（进回收站）；
  - 收纳文件的**实际位置可自定义**（设置里「收纳文件放在 → 选择…」），默认 `<数据目录>\drawer`，
    想真的替代桌面就直接选 `C:\Users\你\Desktop` 那种真实目录；
  - 每页一个子目录（屏幕页 = `screen-1`…，收纳页 = 页 id），所以不会互相串。
- **外观是怎么实现的**（Win10 上没有 DWM 圆角，所以一个 Win32 API 都没用）：
  唤出前先用 `desktopCapturer` 截一张**这块屏**的图（此时面板还没显示，所以截到的是干净的壁纸/窗口），
  传给页面当背景，页面里用 CSS `filter: blur(Npx)` 糊它，再叠一层「背景色 + 不透明度」。
  因此**模糊程度是真的可调 0~60px**，圆角是 CSS `border-radius`，窗口透明。
- **配置文件**：`<数据目录>\drawer.json`（快捷键、宽高比例、圆角、透明度、背景色、模糊、根目录、
  复制/移动、隐藏的屏、收纳页列表）。面板打不开时先看 `data\trace.log` 里的 `[drawer]` 行
  （例如「快捷键 Alt+X 被别的程序占用了」）。
- 自检：`electron.exe . --no-sandbox --drawer-probe --data=data\scratch-drawer` → `DRAWER: PASS (29 项)`；
  想单独看外观：`--drawer-shot=xxx.png`（截面板，带 alpha）。

## v1.6.0 移除的东西（快捷图标卡片 / 两个托盘诊断项）

- **「快捷图标」卡片**（`type: "links"`，磁贴网格）从内置卡片里删掉了，连带：
  「固定快捷方式…」托盘项、`js/pin-drop.js`（把 .lnk/.url/exe 拖进来钉成磁贴）、
  `tools/probe-pin.js`、`--launch-probe`。原因：磁贴要「点一下用你自己的 Edge 配置打开」
  这条路在受限实例里走不通（详见 `交接.md`），功能冻结后干脆不占位置。
  老配置里已经存在的 links 卡片数据**没有删**，只是不再注册类型、不再渲染；
  想恢复就把它当普通 JSON 拿出来。
- 托盘里的两个诊断项 **「抓一份现场」「测试打开浏览器」** 删掉了
  （`dumpScene` / `testLaunch` 一并摘除）。同样的信息现在看 `data/trace.log`：
  `[env]`（身份 / Edge 配置是否可写）、`[nav]`（页面内跳转被拦）、`[desktop]`（钉层结果）、
  `[launch]`（打开外部程序的路径与失败原因）。
- **`will-navigate` 守卫和多屏、堆叠、卡片包全都没动**，扩展形态照旧可用。

## 多屏

桌面模式**一块屏一个窗口**，不再是只在主屏铺一张。

- 屏的序号：主屏恒为 `0`，其它屏按 `(x, y)` 排序，序号写进页面 URL（`?display=N`）。
  副屏在主屏左边时坐标是负的（本机实测 `DISPLAY4 @ -1920,0`），位置一律照
  `display.bounds` 原样用，不要自己补偏移。
- 卡片带 `display` 字段（默认 `0`）：每个窗口只画属于自己这块屏的卡片，
  碰撞检测也按屏隔离（副屏的卡不会把主屏的布局挤开）。
- 怎么把卡片挪到另一块屏：卡片右上角齿轮 → **显示在哪块屏幕**（只有多屏时才出现）。
- 插拔显示器 / 改分辨率缩放会自动重建窗口（`display-added / -removed / -metrics-changed`，
  防抖 400ms）。
- 托盘 → **覆盖屏幕** 可以只挑其中几块屏铺卡片（默认全部）。
- 一个窗口改了配置，其它窗口会自己重载一次（`store:changed`），所以副屏加的卡片主屏立刻能看到。
- 调试参数 `--shot=名字.png` 在多屏时会按屏各存一张 `名字-d0.png`、`名字-d1.png`。

### 副屏发黑怎么办

壁纸层（WorkerW）是**整个虚拟桌面**的宿主，窗口被 `SetParent` 进去之后，Explorer 有可能
不再重绘主屏以外那块——表现就是「副屏黑的、主屏正常」。现在的版本已经做了三件事：

1. 退出 / 切模式 / 重建窗口前，先把窗口 `SetParent(hwnd, 0)` 摘回来；
2. 摘完立刻让 `Progman / WorkerW / SHELLDLL_DefView / SysListView32` 全部失效并重画
   （日志 `[desktop] 已请求桌面重绘，命中窗口数=20`）；
3. 托盘里加了 **「刷新桌面（副屏发黑时点我）」**，随时手动抢救；
   命令行等价物：`electron.exe . --no-sandbox --repaint`。

如果还是黑，按这个顺序试（从最轻到最重）：

1. `Win+Ctrl+Shift+B` —— 重置显示驱动，黑屏最常见的一招；
2. `Win+P` → 选「仅电脑屏幕」→ 再选「扩展」，强制重新枚举输出；
3. 重开资源管理器：`Stop-Process -Name explorer -Force`（会自动重启）；
4. 拔插一次副屏的线（HDMI/DP 握手失败也会黑，但系统里屏还是 active 的）。


> 桌面模式默认**覆盖所有屏幕**（一块屏一个窗口）。只想在某几块屏上铺卡片：托盘 → 覆盖屏幕。
> 卡片想放哪块屏：卡片齿轮 → 显示在哪块屏幕。

## 两个数据源（服务器 / 本机 PC）

一台机器上往往有两个 ProcWatch：跑在服务器上的（看服务器）和跑在本机的（看这台 PC）。
现在两套地址分开存，**每张卡片自己决定从哪套地址取数据**。

- 齿轮 → 设置里是两块独立配置：**服务器地址** 和 **本机 PC 地址**。每块都有
  一个「手动地址」输入框 + 一块候选地址列表（一行一个，可以填很多个备用地址），
  还有「测试这个源的候选地址」按钮。
- 卡片上的设置里多了一行 **数据来源**：`服务器` / `本机 PC`。默认是服务器。
  选项后面会带上当前已连上的实际地址，方便确认自己选的是哪台。
- 两路各自独立连通：一路挂了不会影响另一路，顶栏显示成
  `已连接 · 服务器 192.168.1.10:8600 · 1000ms ｜ 本机 PC 127.0.0.1:8600 · 5000ms`，
  只有两路全失败才出断线横幅。
- 老存档自动迁移：原来那套 `bridge.baseUrl / urls` 会整体搬进「服务器」源，
  「本机 PC」源默认填 `http://127.0.0.1:8600`。老备份文件导入时走同一套迁移逻辑，
  不会丢地址。
- 卡片里的相对地址（`{origin}` / `{host}` 占位符）按**这张卡片自己的数据源**展开，
  所以同一张 links 卡片里的链接可以一部分指服务器、一部分指本机。

配置文件里的形状：

```json
{ "bridge": { "sources": {
  "server": { "baseUrl": "http://10.0.0.5:8600", "urls": ["http://10.0.0.5:8600", "http://[fe80::1]:8600"] },
  "pc":     { "baseUrl": "http://127.0.0.1:8600", "urls": ["http://127.0.0.1:8600"] }
} } }
```

### 老出现「地址不可达」是什么原因

排查过两种，都已经改了：

1. **本机 PC 源被灌进了十几个不存在的候选地址。** 每个源连上之后会读接口返回的
   `endpoints`（"这台机器可以从这些地址访问"）存进自己的候选列表。对「服务器」源
   这有用，但「本机 PC」源本来就是 `127.0.0.1`，把对面那台机器的
   `192.168.x` / 一长串 IPv6 候选塞进来毫无意义 —— 而且每次刷新会十几个地址**并发**撞一遍，
   把本来 2 秒能回答的 ProcWatch 直接拖到超时，于是报「所有候选地址都不可达」。
   现在：回环源不再吸收对端上报的地址，候选上限 8 个。
2. **判超时太急。** 这台机器的 ProcWatch 单次 `/api/ext/overview` 要 2.5~5 秒
   （它自己要在采集端算一遍），而「探测候选地址」的超时原来是 3 秒 → 正常也会被判死。
   现在 `bridge.probeMs` 默认 6000，老存档里低于 4000 的会自动抬到 6000；
   并且竞速全部超时后会再用 8 秒给第一个地址一次补考（`raceOrSlow`），
   慢后端不会被误判成断线。

如果确实是网断了，等对端恢复后会自动重连，不用重启软件。

## 每张卡片的刷新节奏

齿轮 → 卡片设置 → **刷新方式**，三选一：

| 刷新方式 | 行为 |
|---|---|
| 跟随全局（默认） | 用设置里的「默认刷新间隔」（`bridge.pollMs`，默认 5000ms） |
| 固定间隔刷新 | 这张卡单独用一个间隔（500ms ~ 3600000ms），选中后出现「刷新间隔（毫秒）」输入框 |
| 鼠标移上去才刷新 | 不平白轮询；鼠标移到这张卡上时立刻拉一次，之后只要还在卡上就继续按间隔拉 |

实现要点：刷新节奏是**按卡片**算的，不是一个全局定时器。`NT.applyRefreshPlan()`
把本屏「定时型」卡片里最小的那个间隔交给 `BRIDGE.setDemand(源, ms)`；如果某个源
下面全是「移上去才刷新」的卡片，这个源的定时器直接不建（`ms = 0`），真的 0 轮询。
鼠标悬停走 `mouseover` 委托 → `NT.onHoverCard()` → `BRIDGE.ensureFresh(源)`。

验证：

```powershell
& .\node_modules\electron\dist\electron.exe tools\probe-sources.js --no-sandbox
# 自起两个假 ProcWatch（一台叫 SRV、一台叫 PC），18 项断言：老配置迁移、两源并存、
# 卡片各看各的源、定时型在刷 / 悬停型不动 / 移上去才发请求、全改悬停后 0 轮询

# 用你真实的 data\config.json 和真实的两台 ProcWatch 验一遍（7 项）
& .\node_modules\electron\dist\electron.exe tools\probe-live.js --no-sandbox
# 断言：服务器源连上且 hostname 不是本机、本机源连上且就是本机、
#       看服务器的卡片显示服务器 hostname、看本机的卡片显示本机 hostname
```

## 定时刷新只刷数据（编辑不被打断、不闪屏）

数据按上面说的节奏轮询，但刷新**只改卡片里的数值**，不会重建卡片、
不会重排布局。另外：

- **编辑布局 / 弹窗打开期间完全不写 DOM**：数据回调只置一个脏标记，退出编辑或关掉弹窗时
  补刷一次。所以拖卡片、改尺寸、填表单时后台不会插进来写文本（原先每 5 秒写一次会让拖拽顿一下）。
  实现在 `src/js/app.js`：`busyRefresh()` + `window.__NT_FLUSH_DATA`。
- **桌面模式卡片不画背景模糊**（`backdrop-filter: none`）：透明窗口每画一次模糊都要重新合成
  整块窗口，实机上就是「闪一下」。宁可少点磨砂，换编辑和拖动时不闪。编辑态下窗口模式也一样关模糊。
- 卡片内部本身是 Binder 声明式绑定：同一份数据第二次进来是 0 次 DOM 写入，
  只有真的变了的那几个数字会动。

验证（跑一遍就知道编辑态下到底有没有偷偷写 DOM）：

```powershell
& .\node_modules\electron\dist\electron.exe tools\probe-refresh.js --no-sandbox
# 编辑态连发 30 次数据更新 → DOM 变更 0 次
# 退出编辑补刷 → 17 次；非编辑态正常刷新 → 25 次
```

## 完全不闪：把「没必要的重绘」一个个掐掉

透明窗口上任何一次重绘都可能被看成一下闪，所以这里的原则是**空闲时一帧都不画**。
逐个根因与对应处理：

| 闪的根因 | 处理 |
|---|---|
| 时钟每秒无条件写 `#clock` / `#clockSub` | 改成只在**分钟真的变了**才写（`setTextIfChanged`） |
| 每次轮询都无条件写桥状态文字 / 圆点 class / 断线横幅 | 全部换成 `setTextIfChanged` / `setClassIfChanged`，值没变不碰 DOM |
| 卡片背景模糊 `backdrop-filter` | 桌面模式**关掉**（透明窗每画一次模糊都要重合成整窗）；编辑态窗口模式也关 |
| 一张卡里的数字变了，整窗跟着重绘 | 卡片加 `contain: layout paint`，重绘范围只限这张卡的盒子 |
| 窗口压在桌面最底层，Chromium 判它「被遮挡」→ 停画，数据一来又「重新可见」→ 重画 | 关掉遮挡/后台节流：`disable-features=CalculateNativeWinOcclusion`、`disable-backgrounding-occluded-windows`、`disable-renderer-backgrounding` |
| 驱动/合成器层面的白闪（透明窗 + 硬件合成偶发） | 托盘 → **渲染方式 → 软件合成**（等价 `--software`，改完自动重启） |
| 编辑时后台还在写 DOM | 见上一节：编辑/弹窗期间只置脏标记，退出再补刷 |
| 拖完松手那一下闪 | 拖动改成 `transform` 跟随（合成器搬运，不重算网格布局）；松手把 `transform` 归零和写 `--gx/--gy` 放进同一次任务，只提交一帧；期间临时 `transition:none`，别让 `.card` 自带的 `transform .18s` 补间出一串帧；卡片 `will-change:transform` 各占一条合成层 |
| 拖一下 → 另一块屏上的窗口整页重载 | 跨窗同步不再 `location.reload()`：比对本屏卡片集合（`id:type`），只变了坐标就**一次都不重绘**，真加了卡才重读配置 |

实测（`tools/probe-idle.js` 用 CDP `Page.startScreencast` 数合成器真正提交的帧）：

```powershell
& .\node_modules\electron\dist\electron.exe tools\probe-idle.js --no-sandbox --seconds=20
# 空闲 20 秒 = 2 帧（那两帧是启动稳定过程，跟时长无关；稳态 0 帧/秒）
# 故意改一次文字 = 1 帧（证明探针有效，0 不是没测到）
```

拖动的实测（`tools/probe-drag.js`，合成一次 pointerdown→3×pointermove→pointerup）：

```powershell
& .\node_modules\electron\dist\electron.exe tools\probe-drag.js --no-sandbox
# 拖动前空转 1.5s = 0 帧 / 拖动过程 = 2 帧（卡片真的在动）
# 松手后 500ms = 0 帧（没有补间动画）/ 静置 1.5s = 0 帧
# 且落到新格子：x=8、--gx=9、transform 已归零
```

## 堆叠卡片

同一块网格区域里可以摞多张卡片，只显示一张，**鼠标滚轮切换**，底部有指示圆点也能点。
实现在 `src/js/stack.js`，没有改布局引擎——卡片本来就是 CSS Grid 定位，
N 张卡只要共用一组 `--gx/--gy/--gw/--gh` 就天然重叠。

- 入口：卡片右上角齿轮 → **堆叠** 下拉框（不堆叠 / 加入已有堆叠 / ＋新建堆叠）。
- 数据存在 `CFG.data.stacks`：`{ id, name, x, y, w, h, active, members: [cardId] }`，
  成员卡片的 `x/y/w/h` 永远镜像堆叠矩形，所以网格、拖拽、碰撞、备份都不用知道堆叠的存在。
- 编辑模式下拖 / 缩成员卡 = 拖整组；碰撞检测把一组当一个矩形算。
- 备份（`newtab-backup/1`）带上 `stacks`，导入时清洗失效引用。

## 卡片包动作能力（点按钮发请求）

卡片包（JSON）现在可以描述**动作**：一排按钮，点一下向数据源发一个请求。
解释器在应用里（`src/js/cardpack.js` 的 `mountActions` / `runAction`），
**包里永远不执行代码** —— MV3 的 CSP 本来也禁 `eval`，这条路一开始就没打算走。

```json
{
  "type": "svc-control",
  "name": "服务控制",
  "widget": "actions",
  "source": { "path": "system" },
  "view": {
    "fields": [{ "label": "主机", "path": "hostname" }],
    "note": "只允许同源：请求会打到这张卡片选的数据源"
  },
  "actions": [
    { "id": "probe", "label": "探一下", "method": "GET", "url": "{origin}/api/ext/overview",
      "okText": "后端正常", "errText": "后端不通", "timeoutMs": 4000 },
    { "id": "restart", "label": "重启服务", "method": "POST", "url": "/api/ext/action",
      "body": "{\"cmd\":\"restart\"}", "confirm": "真的要重启吗？", "refresh": "bridge" },
    { "id": "only-busy", "label": "只在忙时出现", "url": "/api/ext/overview",
      "when": { "path": "load_avg_1", "gte": 8 } }
  ]
}
```

- **新 widget**：`widget: "actions"`；也可以给**任意**现有 widget 加 `view.actions: true`，
  按钮会追加在卡片底部（`{"widget":"kv","view":{"actions":true,"fields":[…]}}`）。
- **地址**：`{origin}` / `{host}` / 相对路径 `/x` / 绝对地址（必须是**已配置的数据源**，否则按跨域拒导入）。
  url 里的 `{字段}` 会 `encodeURIComponent`。
- **条件**：`when`（不满足就藏）、`disabledWhen`（不满足就变灰），只接受
  `{path, equals}` / `{path, gte}` / `{path, lte}` —— 写 `fn`/`expr` 直接校验失败。
- **状态机**：点击 → pending（同卡按钮全灰、显示 `pendingText`）→
  `okText` 绿 / 失败红（`errText + ": HTTP 404"`、超时、网络错的原文都带上）。
  失败**不清数据、不重挂载卡片**；全局同时只跑一个动作，同一动作 500ms 内不重复触发。
- **安全边界**（写在代码注释里，别松口）：不 eval；同源；只 http/https；只 GET/POST；
  请求头只 `Content-Type`/`Accept`；只有用户点击才会发请求。
- **`spec` 兼容**：`newtab-card-pack/1` 与 `/2` 都收，行为只看有没有 `actions`；
  导出统一输出 `/2`；老包（没 actions）行为完全不变。

写卡片包的完整规范（widget 速查、格式函数、颜色、条件、校验报错对照表、示例）在
**`skills/card-authoring/SKILL.md`**，可以直接让 AI 加载它来写包；
示例包 `skills/card-authoring/examples/*.json` 是「导入就能用」的成品参照。

只校验不导入：

```powershell
.\node_modules\electron\dist\electron.exe tools/check-pack.js --no-sandbox 我的卡片包.json
```

## 目录

```
electron/main.js       开窗 / 持久化 IPC / CORS / 托盘 / 自检 / 截图 / 光标轮询
electron/preload.js    window.chrome 垫片（storage.local · runtime）+ window.DESK
electron/desktop.js    压到最底层 / 钉壁纸层（Win32 + koffi，失败降级）
src/                   原扩展逐字源码 + stack.js（堆叠）+ desktop-layer.js（穿透切换）+ shell-mode.js
src/icons/             托盘 / 窗口图标（脚本生成）
skills/card-authoring/ 写卡片包的 skill（SKILL.md + examples/*.json）
tools/check-extension.js      扩展形态静态体检（manifest / MV3 CSP / 资源 / chrome.* 触点）
tools/load-as-extension.js    用 Chromium 扩展加载器真装一遍 src/ 并断言
tools/check-pack.js           只校验一张卡片包 JSON（不开界面）
tools/probe-actions.js        卡片包动作能力（假 ProcWatch，真点按钮，42 项）
data/config.json       配置（等价于原来的 chrome.storage.local）
data/window.json       窗口 / 桌面模式的层级与位置、显示在哪几块屏
data/drawer.json       收纳模式设置（快捷键、透明度、模糊、收纳目录、收纳页、隐藏的屏）
data/drawer/           收纳的文件实体（每页一个子目录，可改成任何位置）
data/userdata/         Electron 的 userData（缓存、GPU 缓存都在这，不写 C 盘）
```

## 和原扩展的差异

| 项 | 原扩展 | 桌面端 |
|---|---|---|
| 持久化 | `chrome.storage.local` | `data/config.json`（IPC，同 key `newtab.config.v1`，备份可直接搬） |
| 图标 | `chrome.favicon._favicon` | 自然降级到站点 `/favicon.ico` → 在线模板 → 首字母色块 |
| 跨源请求 | `host_permissions` | `webRequest` 补 `Access-Control-Allow-Origin` |
| 数据来源 | 不变：`GET http://127.0.0.1:8600/api/ext/overview` | 同 |
| 卡片包 | `PACKS.importText` | **同一套，逐字没改**；`newtab-card-pack/1` 直接导入 |

## 自检

三套证据，都是可复跑的脚本：

```powershell
# ① 桌面外壳：36 项断言（卡片包导入 / 堆叠 / 滚轮 / 落盘读回 / 备份含堆叠 / DOM / Binder / 两个数据源 / 刷新节奏 / 动作校验与导出）
& .\node_modules\electron\dist\electron.exe . --no-sandbox --selftest

# ② 扩展形态（静态体检）：manifest、MV3 CSP、资源齐全、chrome.* 没越界
node tools\check-extension.js

# ③ 扩展形态（真加载）：用 Chromium 的扩展加载器装 src/，跑 chrome-extension:// 页面
& .\node_modules\electron\dist\electron.exe tools\load-as-extension.js --no-sandbox

# ④ 定时刷新隔离：编辑态下 30 次数据更新必须 0 次 DOM 变更
& .\node_modules\electron\dist\electron.exe tools\probe-refresh.js --no-sandbox

# ⑤ 空闲重绘：数合成器帧，空闲时应该 0 帧/秒
& .\node_modules\electron\dist\electron.exe tools\probe-idle.js --no-sandbox --seconds=20

# ⑥ 拖动不闪：合成一次拖动，松手后不该再连着出帧
& .\node_modules\electron\dist\electron.exe tools\probe-drag.js --no-sandbox

# ⑦ 编辑模式不挪布局 / 顶栏不挡卡片 / 卡片不掉出屏幕 / 最后一行可落位（7 项）
& .\node_modules\electron\dist\electron.exe tools\probe-edit-ui.js --no-sandbox

# ⑧ 页面内跳转守卫：硬改 location.href 也不许把桌面窗口导航走（1 项）
& .\node_modules\electron\dist\electron.exe . --no-sandbox --nav-probe

# ⑨ 两个数据源 + 每张卡片的刷新节奏（18 项，自起两台假 ProcWatch，不碰你的真实配置）
& .\node_modules\electron\dist\electron.exe tools\probe-sources.js --no-sandbox

# ⑩ 真机双源连通（7 项，读你的真实配置、连真实的两台 ProcWatch）
& .\node_modules\electron\dist\electron.exe tools\probe-live.js --no-sandbox

# ⑪ 卡片包动作能力（43 项，自起两台假 ProcWatch，真点按钮；加 --shot=shot-actions.png 出图）
& .\node_modules\electron\dist\electron.exe tools\probe-actions.js --no-sandbox

# ⑪-b 卡片引擎新能力（44 项：行内按钮 / 忙态并发 / 退避 / 控件回填 / 表单 / 表格 / 条件 / 分区）
& .\node_modules\electron\dist\electron.exe tools\probe-kit.js --no-sandbox --shot=data\shot-kit.png

# ⑫ 只校验一张卡片包 JSON（写卡片包的时候用这个，不用开界面）
& .\node_modules\electron\dist\electron.exe tools\check-pack.js --no-sandbox 我的卡片包.json

# ⑬ 收纳模式（29 项：真开窗、真键盘翻页、真拖文件进收纳目录、设置落盘、收回）
#    用 --data 指到一份临时存档，别对着你的真实配置点删除
& .\node_modules\electron\dist\electron.exe . --no-sandbox --drawer-probe --data=data\scratch-drawer

# ⑭ 只看收纳面板长什么样（透明窗口，出的图带 alpha）
& .\node_modules\electron\dist\electron.exe . --no-sandbox --drawer-shot=shot-drawer.png

# ⑮ 诊断「这个文件到底能取到什么图标」（顺手把图标 PNG 落盘，看图更直观）
& .\node_modules\electron\dist\electron.exe tools\probe-fileicon.js --no-sandbox --dump=icon-dump "某个快捷方式.lnk"
```

① 会顺带截 `shot-selftest.png`。截桌面模式的样子（玻璃卡片垫在壁纸上）：

```powershell
& .\node_modules\electron\dist\electron.exe . --no-sandbox --mode=desktop `
    --shot=shot-desktop.png --shot-delay=5000 --demo-wall=C:\Windows\Web\Wallpaper\Windows\img0.jpg

# 壁纸层（WorkerW）那条路线
& .\node_modules\electron\dist\electron.exe . --no-sandbox --mode=desktop --layer=wallpaper `
    --shot=shot-wallpaper.png --shot-delay=4000 --demo-wall=C:\Windows\Web\Wallpaper\Windows\img0.jpg
```

实机验证穿透切换（会跑 12s，每 400ms 打一行状态，期间自己把鼠标移到卡片 / 空白处）：

```powershell
& .\node_modules\electron\dist\electron.exe . --no-sandbox --mode=desktop --probe-hover
```

## 已知环境坑

1. `ELECTRON_RUN_AS_NODE=1` 在部分终端里被预设，会让 electron 退化成 node 直接崩。`start.ps1` 已清掉。
2. 受限沙箱里 Chromium sandbox 起不来（退出码 `0x80000003`），`start.ps1` 会自动退回 `--no-sandbox`。
3. 别让 Electron 碰 `%APPDATA%`：`userData` 已经改到 `data/userdata`。
4. koffi 的坑：Electron 的 `getNativeWindowHandle()` 给的是 Buffer，
   **必须自己按小端读成 BigInt**（`koffi.address(buf)` 会读出垃圾地址），函数签名用 `intptr_t`。
   另外 `Add-Type` 编译 C# 在本机被拒（拒绝访问），所以 Win32 调用优先走 koffi，PowerShell 只做兜底。
5. koffi 这个版本**不支持内联函数指针原型**：`bool (*cb)(intptr_t, intptr_t)`
   （还有 `koffi.register(fn, "bool")`）都会报语法/类型错。正确写法：
   `koffi.proto("bool", ["intptr_t","intptr_t"])` → `koffi.register(fn, koffi.pointer(proto))`，
   函数签名里那个参数写 `void*`。
6. 壁纸层是**展示用**：`SetParent` 到 WorkerW 后父窗口的 DPI 上下文可能和屏幕不同，
   被钉的窗口会按 DPI 虚拟化缩放（实测 1920×1080 的副屏截出来是 2400×1300，卡片显小）。
   要精确布局就用默认的置底层。
7. **重复启动会弹「A JavaScript error occurred in the main process」**：单实例检查失败时
   `app.quit()` 在 `app.isReady()` 之前就触发 `will-quit`，里面 `globalShortcut.unregisterAll()`
   抛 `globalShortcut cannot be used before the app is ready`。
   现在改成 `app.exit(0)` + `will-quit` 里 `if (!app.isReady()) return;` 守卫。
   （现象就是：已经开着的时候再双击一次启动器 → 弹这个错。）
8. 探针窗口要**可见**（可以摆到屏幕外 `x:-4000`）：隐藏窗口里 CSS 过渡的时间轴不推进，
   `getComputedStyle` 永远读到过渡起始值，`opacity/transform` 这类断言会假失败。
9. **自检 / 探针绝不能跑在真实存档上**（踩过）：`--selftest` 的第一步就是「清空 cards 再摆
   7 张测试卡」，之前它直接用 `data/` 跑，把用户自己的 11 张卡覆盖了，而且没有可回滚的备份。
   现在 `resolveDataDir()` 里把 `--selftest` / `--nav-probe` 一律踢到
   `data/scratch`，除非你显式给了 `--data=`。手写探针同理，自己 `app.setPath("userData")` +
   独立配置，别去读用户的 `data/config.json`。
10. **「双击启动器没反应」不是坏了**：桌面组件是单实例的，已经有实例在跑时新进程会立刻退出
   （桌面模式还不占任务栏，所以屏幕上什么变化都没有）。现在这种情况会给运行中的窗口发
   `nt:dup-launch`，页面上浮一条「监控台已经在运行了」的提示。
   要换成新代码请用 `重启-桌面模式.cmd`（先按可执行文件路径杀掉旧实例再启动），
   或者托盘右键 → 退出，再双击普通启动器。

### 排查历史：磁贴「打不开浏览器」（功能已移除，留档备查）

> 「快捷图标」卡片和磁贴已经删掉了，这一节只为解释 `trace.log` 里那些老日志。

先看 `data\trace.log`：每次点击都会留 `[tile] 点击 …`，启动浏览器会留 `[launch] …`。

- `[launch] 秒退 code=21` + `process_singleton_win.cc:942 Lock file can not be created!
  Error code: 5` —— 表示**我们这个进程的身份拿不到 Edge 配置目录的写权限**。典型来源：
  这个实例是被低权限父进程（比如受限制的终端 / 沙箱）拉起来的。
  证据就在启动时写的那几行 `[env]`：`Mandatory Label\Low Mandatory Level` 和
  `Edge UserData: … → 不可写(EPERM)`。正常的 High/Medium 完整性级别启动时这里显示「可写」。

## 打包成发布版

```powershell
cd .
node tools\build-portable.js          # 或者双击 打包-发布版.cmd
```

产物在 `D:\HitdesKardsFlash-build`（可用第一个参数改输出目录）：

| 产物 | 说明 |
|---|---|
| `HitdesKardsFlash\` | 绿色版目录，双击 `HitdesKardsFlash.exe` 就能跑 |
| `HitdesKardsFlash-<版本>-win64.zip` | 同样内容的压缩包 |
| `HitdesKardsFlash-<版本>-portable.exe` | 7z 自解压单文件：双击解压并直接启动，配置存 `%LOCALAPPDATA%\HitdesKardsFlash\data` |
| `HitdesKardsFlash-<版本>-setup.exe` | 安装包：解压后跑包内 `安装.cmd`，装到 `%LOCALAPPDATA%\HitdesKardsFlash`，建桌面 / 开始菜单图标并启动（附 `卸载.cmd`） |

拼装方式（不用 electron-builder，避开它要现下 nsis/winCodeSign 的问题）：复制
`node_modules\electron\dist` → 把 `electron.exe` 改名 `HitdesKardsFlash.exe` → 删掉 `resources\default_app.asar`
→ 放 `resources\app\{package.json, electron, src}` → 只带运行期依赖 `koffi` 与
`@koromix/koffi-win32-x64`。两个单文件包都用 `7z.sfx` + `config.txt` 拼：便携版
`RunProgram="HitdesKardsFlash.exe"`，安装版 `RunProgram="安装.cmd"`。

打包后数据目录跟着 exe 走：`<exe 同级>\data`（`config.json` / `window.json` / `trace.log` / 缓存）。
从 `%TEMP%` 里跑的单文件版（7z 自解压会摊到临时目录、退出即删）自动改用
`%LOCALAPPDATA%\HitdesKardsFlash\data`，免得存档每次清零；被塞进 `Program Files` 这类不可写位置时同样退到那里。
`--selftest` / `--nav-probe` 仍然只写 `resources\app\data\scratch`，不碰用户存档。
