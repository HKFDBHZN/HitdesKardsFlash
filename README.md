# HitdesKardsFlash

把监控数据以**卡片**的形式贴在 Windows 桌面上（Electron 外壳 + 声明式卡片引擎）。

![桌面卡片](docs/screenshots/desktop.png)

- 卡片自由摆放、可缩放、可多屏
- 同一个格子可以摞多张卡（**堆叠**，滚轮切换）
- `Alt+X` 从屏幕下沿滑出**收纳模式**面板
- 卡片是数据驱动的：内置几种，更多用 **卡片包 JSON** 自己写（见 `desktop/skills/card-authoring/`）
- **开箱即用**：内置一个轻量数据源（CPU / 内存 / 主机信息），不装任何后端也能跑

> 完整的监控数据（磁盘、隧道、MCSM、硬件温度、健康数据…）由配套后端
> **[ProcWatch](https://github.com/HKFDBHZN/ProcWatch)** 提供 —— 独立仓库，可选安装。
> 没装时桌面卡片只显示基础指标，添加需要后端的卡片时会提示去下载。

## 下载（不用装 Node）

到 **[Releases](https://github.com/HKFDBHZN/HitdesKardsFlash/releases/latest)** 下载 Windows x64 版：

| 文件 | 怎么用 |
|---|---|
| `HitdesKardsFlash-1.8.3-win64.zip` | **绿色版**：解压到任意目录，双击 `HitdesKardsFlash.exe` |
| `HitdesKardsFlash-1.8.3-portable.exe` | **单文件便携版**：双击即用（每次解到临时目录，配置存 `%LOCALAPPDATA%`） |
| `HitdesKardsFlash-1.8.3-setup.exe` | **安装版**：装到 `%LOCALAPPDATA%\HitdesKardsFlash`，自动建桌面/开始菜单快捷方式 |

## 两个仓库

| 仓库 | 作用 |
|---|---|
| **HitdesKardsFlash**（本仓库） | 桌面外壳 + 卡片引擎 + 卡片包规范 |
| [ProcWatch](https://github.com/HKFDBHZN/ProcWatch) | 后台常驻的数据服务（HTTP JSON），插件式扩展 |

## 快速开始

```powershell
cd desktop
npm install                       # 只装 electron 一个依赖
.\启动-桌面模式.cmd                # 或者： npx electron . --no-sandbox
```

- 需要 Node.js 18+ / Windows 10 或 11 x64
- 首次启动后桌面是空的（框架定位，不预置任何卡片）
- 顶栏「添加卡片」→ 选类型 → 拖动 / 缩放（`Ctrl+Alt+E` 进入编辑模式）
- `Alt+X` 收纳模式 · `Ctrl+Alt+R` 立即刷新 · 托盘图标里有全部菜单

## 数据从哪来

```mermaid
flowchart LR
    card["卡片 (cardpack / cards.js)"] --> bridge["bridge.js 数据桥"]
    bridge --> lite["内置轻量源<br/>127.0.0.1:8610"]
    bridge --> pw["ProcWatch<br/>127.0.0.1:8600"]
    bridge --> remote["远程 ProcWatch<br/>http://主机:8600"]
    lite -. "本机有 ProcWatch 时自动转发" .-> pw
```

```
卡片  →  bridge（src/js/bridge.js）  →  数据源
                                        ├─ 本机 127.0.0.1:8610  内置轻量数据源（electron/lite.js）
                                        ├─ 本机 127.0.0.1:8600  ProcWatch（装了就有）
                                        └─ 远程 ProcWatch（设置里填地址）
```

- **内置轻量源**（`electron/lite.js`）：用 Node 的 `os` 模块算 CPU / 内存 / 主机信息 / 历史曲线，
  随 App 启动，**零依赖**。
- 如果本机 8600 上有 ProcWatch 在跑，8610 会**自动转发**过去，拿到完整数据 —— 地址不用改。
- 远程 ProcWatch：设置 → 数据源里填 `http://主机:8600`。

**哪些卡片需要 ProcWatch**：`mcsm`、`disks`、`tunnels`、`mc-ports`、以及所有卡片包里的
硬件 / 健康 / 磁盘 IO 卡片。添加时会提示，下载：[ProcWatch](https://github.com/HKFDBHZN/ProcWatch)。

## 卡片包（写自己的卡片）

不用改代码，写一份 JSON 即可（声明式：widget 类型 + 数据路径 + 格式化 + 可选的按钮动作）。

- 规范：`desktop/skills/card-authoring/SKILL.md`
- 示例：`desktop/skills/card-authoring/examples/*.json`
- 校验：`npx electron tools/check-pack.js 你的包.json`
- 导入：顶栏「添加卡片」→「导入卡片包」→ 粘贴 JSON

安全边界（设计如此，别绕）：卡片包**不执行任何代码**（无 eval / 无 new Function），
动作只能同源 http(s) GET/POST、只能用户点击触发。

## 目录

```
desktop/
  electron/     主进程（开窗、桌面层级、托盘、收纳模式、内置轻量数据源 lite.js）
  src/          渲染层：13 个 IIFE（卡片引擎 / 网格 / 堆叠 / 数据桥 / 主题…）
  tools/        自检与探针（--selftest、probe-*.js、check-pack.js…）
  skills/       卡片包编写规范 + 示例
  docs/         设计说明、审计清单
```

## 开发 / 回归

```powershell
cd desktop
npx electron . --no-sandbox --selftest          # 自检
node tools/check-extension.js                   # 静态检查
npx electron tools/probe-edit-ui.js --no-sandbox  # 编辑模式 / 拖拽 / 网格
npx electron tools/probe-stack.js --no-sandbox    # 堆叠切换
```

> `--no-sandbox` 在受限终端里必须带；探针窗口要可见（可放屏幕外）。

## 许可

MIT
