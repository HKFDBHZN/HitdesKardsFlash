---
name: card-authoring
description: 给 HitdesKardsFlash（原 Edge 新标签页监控台）写「卡片包」JSON —— 声明式卡片与声明式动作（点按钮发请求）。加载它在需要新建/修改卡片包、给卡片加按钮动作、排查「导入被拒」的报错、或想知道某个 widget / 字段 / 格式函数怎么写的时候。默认不使用 eval、不执行包里的代码。
---

# 写卡片包（newtab-card-pack/2）

卡片包是一个 **JSON 文件**，导入后立刻变成可用卡片。整个引擎在应用里
（`src/js/cardpack.js`），包里**只有数据**：不执行 JS、不加载脚本、不做任何静默副作用。

两条不可退让的红线：

1. **包不是代码**。别想在包里写 `fn` / `expr` / `eval` / `new Function`，校验会直接拒。
2. **只允许同源**。动作地址展开后必须和卡片所在数据源（服务器 / 本机 PC）同一个 origin；
   写绝对地址时它必须已经配在设置里，否则按「跨域」拒绝导入。

---

## 0. 最短的一张卡片

```json
{
  "spec": "newtab-card-pack/2",
  "name": "我的卡片包",
  "cards": [
    {
      "type": "my-uptime",          // 必填，小写字母/数字/连字符，≤32 位，不能和内置卡重名
      "name": "运行时长",            // 必填，显示在「添加卡片」列表里
      "desc": "一句话说明",          // 可选
      "emoji": "⏱",                 // 可选
      "size": [3, 3],               // 默认尺寸（网格单位，24 列）
      "minSize": [2, 2],            // 最小尺寸
      "widget": "value",            // 必填，见下表
      "source": { "path": "system" },// 数据从哪取（除 value / kv / actions 外基本都要）
      "view": { "value": "uptime_s", "format": { "fn": "dur" }, "label": "已连续运行" }
    }
  ]
}
```

也可以直接给**一张卡片**（没有外层 `cards`，直接 `{type, name, widget, ...}`），引擎会自动包一层。

---

## 1. widget 速查

| widget | 干什么 | 主要 view 键 | 默认尺寸 |
|---|---|---|---|
| `value` | 一个大数字 + 单位 + 说明 | `value` `format` `unit` `label` `badge` | 4×2 |
| `kv` | 键值网格 | `fields[{label,path,format}]` `from` `badge` | 8×3 |
| `list` | 一行一条的列表 | `key` `primary` `secondary` `value` `format` `status` `color` `tags` `badge` | 6×3 |
| `bars` | 带进度条的列表 | 同 `list`，外加 `bar{value,max,color}` | 6×3 |
| `status` | 带状态灯的列表 | 同 `list`，通常配 `status{path,okWhen}` | 6×3 |
| `text` | 纯文本 / 日志块 | `lines`（路径）`max` `badge` | 8×3 |
| `trend` | 曲线 | `source.path` 里的 `[[t,v],…]`；`x` `y` 或 `xKey` `yKey`；`max` `min` `color` | 8×4 |
| `gauge` | **环形仪表**（圈和中间的数字可以取两路不同数据；加 `perItem` 可一组数据画一组环） | `ring` `ringMax` `ringColor` `ringDecimals` `value` `format` `unit` `label` `foot` `badge` `perItem` `name` `max` | 4×4 |
| `actions` | **一排按钮** | `fields` `note` `badge` + `actions[]` | 4×2 |
| `table` | **表格**（列可带行内控件） | `key` `columns[{key,label,width,format,align,control}]` `rowActions` `badge` | 8×4 |

通用可选项（任何 widget 都能加，有才生效）：

| 键 | 作用 |
|---|---|
| `view.actions: true` | 卡片底部追加 `actions[]` 那一排按钮 |
| `view.rowActions[]` | `list` / `bars` / `status` / `table` 的**每一行**加按钮 |
| `view.controls[]` | 卡片里加滑杆/数字/下拉/取色/开关，拖完松手才发请求 |
| `view.form` | 多个控件一次提交（带 `required` 校验） |
| `view.selectedPath` | 只读引用，命中的那一行高亮 |
| `sections[]` | 一张卡竖着切成几块，每块 `{widget, view, size}` 各自渲染 |

```json
{ "widget": "kv", "sections": [
  { "widget": "list", "source": { "path": "health.checks" }, "view": { "key": "name", "primary": "{name}" } },
  { "widget": "actions", "actions": [ { "id": "again", "label": "再查一次", "url": "{origin}/api/ext/health" } ] }
] }
```

---

### gauge（环形仪表，圈和数字可以取两路数据）

内置卡 `gauge` 是"CPU 占用"那种环。卡片包里的 `gauge` **复用同一套 CSS**（外观一致），
但两组数据分开取：**`ring` 决定环画到多少，`value` 决定中间那个大数字**，
所以能做"环=硬盘活动时间、中间=读取速度"这种。

| view 键 | 说明 |
|---|---|
| `ring` | 环形占比的取值（字段路径，或 `"{字段}"` 模板）。按 `ringMax` 折算成 0~100 |
| `ringMax` | 环的满量程，默认 100（`ring` 已经是百分比就不写） |
| `ringColor` | 环的颜色，写法同 `color`；不写按负载上色（绿→黄→红） |
| `ringDecimals` | 只在**没写 `value`** 时用：中间直接显示 `ring` 原值，保留几位小数 |
| `value` | 中间大数字的取值；不写就显示 `ring` 那一项的原值 |
| `format` | 中间数字的格式（同 `value` widget） |
| `unit` | 中间数字右侧的小字（`MB/s`、`%`…） |
| `label` | 中间数字下面那行说明，支持模板 |
| `foot[]` | 底部一行说明；元素是模板字符串，或 `{label,path,format}` / `{text}` |
| `badge` | 卡片角标（模板） |
| `perItem` | **一组数据画一组环**：`true` 时 `source` 指向的数组每一项画一个小环（见下） |
| `name` | `perItem` 下每个环上面的名字，默认 `"{name}"`，可换别的模板 |
| `max` | `perItem` 下最多画几个环，默认 12（多的不画，`{__count}` 仍显示真实条数） |

```json
{
  "type": "disk-io-ring", "name": "硬盘读写", "widget": "gauge",
  "source": { "path": "diskio" },
  "view": {
    "ring": "total.active_pct", "ringMax": 100,
    "ringColor": { "by": "total.active_pct", "mode": "load" },
    "value": "total.read_mbps", "format": { "fn": "num", "decimals": 1 },
    "unit": "MB/s", "label": "读取速度",
    "foot": ["写 {total.write_mbps} MB/s", "活动 {total.active_pct}%"],
    "badge": "{host}"
  }
}
```

无数据时：环留空（暗灰 `#66748f`，**不会**亮成告警红）、中间与底部显示 `--`。

**一组数据画一组环（`perItem`）**：`source.path` 指向数组时，加 `"perItem": true`，每一项画一个小环
（自动排成网格，CSS 是 `.gauge-grid` / `.gauge-cell`；`ring`/`value`/`format`/`unit`/`label`/`foot`
全部在「这一项」的作用域里取，写法不变）。适合"每块硬盘一个环"、"每张网卡一个环"：

```json
{
  "type": "disk-io-ring-per-disk", "name": "硬盘读写（分盘环形）", "widget": "gauge",
  "size": [6, 4], "minSize": [4, 3],
  "source": { "path": "diskio.disks" },
  "view": {
    "perItem": true, "name": "{name}", "max": 6,
    "ring": "active_pct", "ringMax": 100,
    "ringColor": { "by": "active_pct", "mode": "load" },
    "value": "read_mbps", "format": { "fn": "num", "decimals": 1 },
    "unit": "MB/s", "label": "读", "foot": ["写 {write_mbps}"],
    "badge": "{__count} 块盘"
  }
}
```

`perItem` 下数组为空时显示 `emptyText`（默认「暂无数据」）。

---

## 2. 取值与模板

三层，按顺序展开：

1. `{origin}` / `{host}` —— 当前数据源的原点与主机名（`U.expandUrl`）。换数据源时自动跟着变。
2. `{字段路径}` —— 从卡片作用域里取值（`PACKS.fill`）。路径写法 `system.hostname`、`disks[0].percent`。
   - 缺值显示 `--`（**url 里例外**：缺值给空串，不塞 `--`）。
3. `format` —— 数值格式化函数（只对"单个值"生效；写成模板串 `"{x} %"` 时不再套 format）。

字段路径的根 = `source.path` 指向的那个对象（没写就是整份数据）。
`list` 里的 `primary/secondary/tags` 是相对**每一条**来说的。

### 格式函数（`format: "名字"` 或 `{fn, decimals, prefix, suffix, template, nullText}`）

`raw` `text` `num` `fixed` `pct` `mb` `gb` `dur` `durShort` `hhmm` `hhmmss` `ago` `mmdd`
`onoff` `yesno` `bool`

```json
"format": { "fn": "num", "decimals": 1, "suffix": "%" }
"format": { "template": "{used_gb} / {total_gb} GB" }
"format": "dur"
```

### 颜色（`color`）

```json
"color": "ok"                                        // ok/warn/bad/acc/acc2/txt/dim/mute
"color": { "by": "percent", "mode": "load" }         // 按负载上色（绿→黄→红）
"color": { "by": "state", "map": { "up": "ok", "down": "bad" } }
"color": { "by": "percent", "thresholds": [{ "gte": 90, "color": "bad" }, { "gte": 70, "color": "warn" }] }
```

---

## 3. 动作（`actions`）—— 点按钮发请求

```json
{
  "widget": "actions",
  "source": { "path": "system" },
  "view": { "fields": [{ "label": "主机", "path": "hostname" }], "note": "只允许同源" },
  "actions": [
    {
      "id": "restart",                  // 必填，包内唯一
      "label": "重启服务",               // 必填，支持 {字段} 模板
      "desc": "会断 3 秒",               // 可选，鼠标悬停提示
      "method": "POST",                 // GET（默认）/ POST
      "url": "/api/ext/action",         // 必填，见下面「地址怎么写」
      "body": "{\"cmd\":\"restart\"}",   // POST 用；对象也行（自动 JSON.stringify）
      "headers": { "Content-Type": "application/json" }, // 只允许 Content-Type / Accept
      "confirm": "真的要重启吗？",        // true 或文案，弹确认框
      "okText": "重启已下发",            // 成功 toast
      "errText": "重启失败",             // 失败 toast 前缀
      "pendingText": "下发中…",          // 进行中的按钮文字
      "when": { "path": "load_avg_1", "gte": 8 },        // 不满足就藏起来
      "disabledWhen": { "path": "load_avg_1", "lte": 2 },// 不满足就变灰 **并且** 点了不发请求
      "activeWhen": { "path": "slot", "equals": 1 },     // 命中就给按钮加 is-active（当前生效/已选）
      "refresh": "bridge",              // false / "bridge" / "soft"（只重画）/ {mode:"soft"} / {mode:"bridge",paths:[…]}
      "timeoutMs": 8000                 // 默认 8000，1~60 秒
    }
  ]
}
```

### 地址怎么写

| 写法 | 展开成 |
|---|---|
| `{origin}/api/ext/action` | `http://数据源:8600/api/ext/action`（推荐，换机器/换源都不用改） |
| `{host}/x` | `数据源主机名/x` |
| `/api/ext/action` | 数据源原点 + 绝对路径 |
| `http://10.0.0.5:8600/x` | 原样；**但必须已经配在设置的数据源里**，否则导入被拒 |
| `javascript:` `data:` `file:` | 一律拒 |

`{字段}` 出现在 url 里会被 `encodeURIComponent`（中文/空格/`&` 不会弄坏地址）；
出现在 `body` 里按 JSON 值替换：**模板里已经带引号的（`"id":"{id}"`）只做转义、不再加引号**，
没带引号的数字原样塞、其它补引号。

### 状态机（写包的人只要知道结果）

```
点击 → pending（正在跑的那个按钮禁用 + 显示 pendingText，其它按钮照常点）
     → 2xx 且 body.ok !== false  → okText / toastFrom（绿）
     → 2xx 但 body.ok === false  → errText + 后端 error（红）  ← 后端常用这个表示"被禁用"
     → 非 2xx                    → errText + ": HTTP 404 · 后端原因（code）"（红）
     → 超时/网络错                → errText + 可读原因（红）
```

失败**不会**清掉卡片数据、不会重挂载卡片。忙态按「卡片:动作:行」记账（最多 4 个并发），
同一个动作同一行 500ms 内不重复触发；**失败后会自动退避**（1s→2s→4s…上限 30 秒），
退避期间再点会提示「等 N 秒再试」，不会去打后端。

### 结果文案取自响应体

```json
{ "okFrom": "message", "toastFrom": "data.msg", "errorFrom": "error" }
```

`toastFrom` 优先于 `okFrom`；`errorFrom` 取不到（空/对象）就退回 `errText`。响应体里的
`code`（例如 `write-disabled`）会自动跟在后端原因后面。**不要把响应体写进卡片字段**，只用于提示。

### 条件（`when` / `disabledWhen`）

只接受声明式，五种 + 三种组合：

```json
{ "path": "running", "equals": true }
{ "path": "load_avg_1", "gte": 8 }
{ "path": "free_gb", "lte": 5 }
{ "path": "kind", "in": ["keyboard", "mouse"] }
{ "path": "battery_pct", "exists": true }
{ "not": { "path": "online", "equals": false } }
{ "and": [ { "path": "online", "equals": true }, { "path": "kind", "in": ["keyboard"] } ] }
{ "or":  [ { "path": "battery_pct", "lte": 10 }, { "path": "charging", "equals": false } ] }
```

`when` = **条件成立才显示**；`disabledWhen` = **条件成立才可点**（不成立就变灰，
而且点了**不会**发请求 —— 渲染和执行用的是同一个方向，v1.8.1 修的就是这两处方向反了）。
`gte/lte` 遇到 `null`/空串默认算不成立（不会因为 `Number(null)===0` 误判）；
要旧行为就写 `"null": "zero"`，想让它直接算满足就写 `"null": "pass"`：

```json
{ "path": "battery_pct", "lte": 20 }                    // 没上报电量 → 不成立（默认）
{ "path": "battery_pct", "lte": 20, "null": "zero" }    // 没上报电量当 0 → 成立（旧行为）
{ "path": "battery_pct", "lte": 20, "null": "pass" }    // 没上报电量也当成成立
```

`equals` 可以写 `"{activeId}"` 这种模板去和别的字段比。写 `fn` / `expr` 会被校验拒绝 —— 这是故意的。

### 按钮的「当前生效」高亮：`activeWhen`（别名 `tone`）

只需要样式，不要拦执行时用它 —— 命中就加 `is-active` 类，按钮**还是能点**：

```json
{ "id": "dpi-1200", "label": "1200", "url": "...", "activeWhen": { "path": "dpi", "equals": 1200 } }
{ "id": "use", "label": "设为当前", "url": "...", "tone": { "path": "id", "equals": "{activeId}" } }
```

卡片按钮（`actions[]`）和行内按钮（`view.rowActions[]`）都支持。`is-active` 的样式是
「实心强调色 + 深色字」，本身就是当前状态的良好表达。

### 列表每一行都带按钮：`view.rowActions`

```json
{
  "widget": "list",
  "source": { "path": "devicehub.devices" },
  "view": {
    "key": "id",
    "primary": "{name}",
    "rowActions": [
      { "id": "use", "label": "选用", "method": "POST",
        "url": "{origin}/api/ext/devicehub/active", "body": "{\"deviceId\":\"{id}\"}" }
    ]
  }
}
```

行按钮的 `{字段}` **就是这一行的字段**（`id` 与 `item.id` 两种写法都行），点行按钮不会冒泡到行上；
`rowActions[].id` 在同一张卡里唯一（和 `actions` 共用 id 空间）。没配就不留白。

### 按钮跟着数据增减：`actionsFrom`（v1.8.2）

按钮组也能数据驱动 —— 报告率档位、槽位、宏槽这类「数量随设备/固件变」的，别写死在包里：

```json
{
  "widget": "actions",
  "source": { "path": "devicehub.active_device" },
  "actionsFrom": {
    "id": "hz",
    "path": "devicehub.active_device.polling_supported",   // 数据里的数组：[125,250,500,1000]
    "label": "{value} Hz",
    "method": "POST",
    "url": "{origin}/api/ext/devicehub/cmd",
    "body": "{\"cmd\":\"set.polling\",\"args\":{\"hz\":{value}}}",
    "refresh": { "mode": "bridge", "paths": ["devicehub.active_device"] }
  }
}
```

- 数组元素是**数字/字符串**时 `{value}` = 元素本身；是**对象**时 `{value}` = `actionsFrom.value` 映射的字段，
  元素自己的字段用 `{item.xxx}` 取（例如 `"body": "{\"slot\":{value},\"name\":\"{item.name}\"}"`）。
- `label` 不写就用 `值 + 后缀`，写了就用模板（`{value}`）。
- 数组变了按钮就重建，个数跟着数据走；`id` 自动按「前缀:序号:值」生成，忙态/去重互不影响。
- 可用的字段和普通动作一致：`method`（默认 POST）/`url`（必填）/`body`/`headers`/`confirm`/
  `okText`/`errText`/`pendingText`/`timeoutMs`/`refresh`/`when`/`disabledWhen`/`activeWhen`/`desc`。
- 写了 `actionsFrom` 就不再强制要 `actions`（`widget:"actions"` 也可以只靠它）。
- `actionsFrom` 可以写在卡片顶层，也可以写在 `view.actionsFrom`。

### 控件：拖一下、松手才发请求（`view.controls`）

```json
"view": {
  "controls": [
    { "id": "brightness", "type": "slider", "label": "亮度", "min": 0, "max": 100, "step": 1,
      "suffix": "%", "valueFrom": "brightness",
      "action": { "id": "setB", "label": "亮度", "method": "POST",
                  "url": "{origin}/api/ext/devicehub/cmd",
                  "body": "{\"cmd\":\"rgb-brightness\",\"params\":{\"value\":{value}}}" } },
    { "id": "note", "type": "select", "label": "备注", "options": [["a","甲"],["b","乙"]], "submitOn": "never" }
  ]
}
```

| 字段 | 说明 |
|---|---|
| `type` | `slider` / `number` / `select` / `color`（只收 `#rrggbb`）/ `switch` |
| `valueFrom` | 从数据里取当前值回填（用户正在拖这个控件时不回填，不抢手） |
| `submitOn` | `change`（默认，松手才发）/ `input`（边拖边发，260ms 去抖）/ `never`（只显示） |
| `options` | 静态选项：`[[值, 显示名], …]` 或 `[{value,label}, …]` |
| `optionsFrom` | **选项来自数据**的数据路径（下拉随设备/固件变时用这个，别写死） |
| `action` | 和普通动作完全一样的对象；`{value}` = 这个控件当前值，`{<控件id>}` = 别的控件值 |

选项随数据变的写法（改键功能表、配置槽、报告率这类）：

```json
{ "id": "fn", "type": "select", "label": "功能",
  "optionsFrom": "devicehub.active_device.key_fn_catalog",   // 数据里 [[值,显示名], …] 或 [{value,label}, …]
  "action": { "id": "setFn", "label": "功能", "method": "POST",
              "url": "{origin}/api/ext/devicehub/cmd",
              "body": "{\"cmd\":\"keymap\",\"params\":{\"fn\":\"{value}\"}}" } }
```

`optionsFrom` 取到的列表一变（比如换了一台设备），下拉会自动重建，并**尽量保留用户原来的选中值**
（值不在新列表里才退回第一项）。`options` 和 `optionsFrom` 都没有的 `select` 会被校验拒绝。

数据是**业务对象数组**、或者要加单位时，`optionsFrom` 可以写成对象做字段映射（v1.8.2）：

```json
// 数据：profiles = [ {slot:1,name:"默认",dpi:1200}, {slot:2,name:"游戏"} ]
"optionsFrom": { "path": "devicehub.active_device.profiles", "value": "slot", "label": "name" }

// 数据：polling_supported = [125,250,500,1000]（纯数字数组）→ 选项显示「125 Hz」
"optionsFrom": { "path": "devicehub.active_device.polling_supported", "suffix": " Hz" }
```

`value` / `label` 是元素里的字段名（不写 `value` 时优先用元素的 `value`/`id`，再退回元素本身）；
`suffix` 会拼在所有显示名后面。

界面上的值**永远以数据为准**：写成功也不在本地记成「已生效」，后端拒绝时下一次回填就退回真实值。

### 多字段一次提交：`view.form`

```json
"form": {
  "fields": ["brightness", "note"],
  "required": ["brightness"],
  "submit": { "label": "一起应用", "method": "POST", "url": "{origin}/api/ext/devicehub/cmd",
              "body": "{\"cmd\":\"apply\",\"params\":{\"brightness\":{brightness},\"color\":\"{note}\"}}" }
}
```

`fields` 里的控件 id 必须都在 `controls` 里定义；`required` 的控件为空时点提交会提示、不发请求。

### 表格 + 行内控件：`widget: "table"`

```json
{
  "widget": "table",
  "source": { "path": "devicehub.devices" },
  "view": {
    "key": "id",
    "columns": [
      { "key": "name", "label": "设备", "width": 110 },
      { "key": "battery_pct", "label": "电量", "width": 56, "format": { "suffix": "%" }, "align": "right" },
      { "key": "profile_slot", "label": "档位", "width": 96,
        "control": { "id": "slot", "type": "select", "valueFrom": "profile_slot",
                     "options": [[1,"档1"],[2,"档2"]],
                     "action": { "id": "setSlot", "label": "档位", "method": "POST",
                                 "url": "{origin}/api/ext/devicehub/cmd",
                                 "body": "{\"cmd\":\"profile\",\"deviceId\":\"{id}\",\"params\":{\"slot\":{value}}}" } } }
    ],
    "rowActions": [ { "id": "use", "label": "选中", "method": "POST", "url": "/api/ext/devicehub/active", "body": "{\"deviceId\":\"{id}\"}" } ]
  }
}
```

行内控件的 `{字段}` 是这一行的字段，`{value}` 是它自己的值。`table` 必须写 `view.key`。

### 只读高亮：`view.selectedPath`

```json
"view": { "key": "id", "selectedPath": "devicehub.activeId" }
```

命中 `view.key` 的那一行会加高亮（`is-sel`）。**它只是只读引用**，不会往数据里写任何东西。

---

## 4. 卡片设置里的可调项（`params`）

```json
"params": [
  { "key": "onlyBig", "label": "只看大文件", "type": "bool", "default": false },
  { "key": "fields", "label": "显示字段", "type": "text", "default": "hostname,os",
    "hint": "逗号分隔" },
  { "key": "mode", "label": "模式", "type": "select", "default": "a",
    "options": [["a", "模式 A"], ["b", "模式 B"]] },
  { "key": "threshold", "label": "低电量阈值", "type": "number",
    "min": 0, "max": 100, "step": 5, "default": 20, "suffix": "%" }
]
```

> `options` 是 **`[值, 显示名]` 数组的数组**，不是对象。

`type` 只有 `text` / `number`（v1.8.2 新增，带 `min`/`max`/`step`/`suffix`）/ `select` / `bool`
四种，其它的会被校验拒绝。`number` 在读出来时是**数字**（`config.threshold`），不是字符串，
所以 `source.filterBy: {"path":"battery_pct","lte":"{config.threshold}"}` 这类比较能直接用。
`key` 在同一张卡里不能重复。

卡片设置里就能改；`source.filterBy` / `source.onlyFields` 用 `config.<key>` 读它们。
每张卡片还会自动带「数据来源（服务器/本机 PC）」和「刷新方式（跟随全局/固定间隔/鼠标移上去）」两个选项。

---

## 5. 校验会拦住什么（报错 → 怎么改）

| 报错 | 原因 | 改法 |
|---|---|---|
| `缺少 cards 数组` | 顶层没有 `cards` | 补 `"cards": [ … ]` |
| `type 只能是小写字母/数字/连字符` | 用了大写/下划线 | `my-card` 而不是 `My_Card` |
| `type xxx 与内置卡片冲突` | 撞了 gauge/trend/host/mcsm/tunnels/disks/mcports | 换个名字 |
| `widget 不支持` | 拼错或用了没实现的 widget | 见 §1 表 |
| `缺少 source（数据来源）` | 除了 value/kv/actions 都要 `source.path` | 补 `"source": { "path": "system" }` |
| `缺少 view.key（行复用键…）` | list/bars/status 没写 `key` | 补 `"key": "id"` —— 每行唯一且稳定的字段（这条会阻断导入） |
| `actions 必须是数组` | 写成了对象/字符串 | `"actions": [ … ]` |
| `id 重复` / `缺少 id` / `缺少 label` | 动作缺字段 | 补齐 |
| `跨域地址不允许（…不在已配置的数据源里）` | url 是绝对地址且不是已配的源 | 改成 `{origin}/...` 或 `/...` |
| `url 只能以 {origin}、{host}、/ 或 http(s):// 开头` | 写了别的协议/裸域名 | 同上 |
| `method 只支持 GET / POST` | 写了 PUT/DELETE | 别用；后端加一个 POST 中转 |
| `headers 只允许 Content-Type / Accept` | 想带 Cookie/Authorization | 不允许（安全边界） |
| `不允许写表达式（fn/expr）` | 条件里塞了代码 | 用 `path` + `equals/in/gte/lte/exists/not/and/or` |
| `widget 为 actions 时至少要有一个动作` | 只有 widget 没有 `actions` | 补动作或换 widget |
| `type 只能是 slider / number / select / color / switch` | 控件类型拼错 | 见 §3 控件表 |
| `min 必须小于 max` / `step 必须大于 0` | 滑杆范围写反了 | 改过来 |
| `select 必须给 options（非空数组）或 optionsFrom（数据里的路径）` | 下拉没有选项来源 | 补 `[[值, 显示名], …]` 或写 `optionsFrom` |
| `color 的默认值只能是 #rrggbb` | 写了颜色名 | 用 `#33aaff` |
| `submitOn 只能是 change / input / never` | 拼错 | 三选一 |
| `view.form.fields 里的 xxx 不是已定义的控件` | 表单引用了没定义的控件 id | 先写 `controls` |
| `view.form.submit 缺少 url` | 表单没写提交地址 | 补 `submit.url` |
| `widget 是 table 时必须有 view.columns（非空数组）` | 表格没列 | 补 `columns[{key,label}]` |
| `widget 是 table 时必须有 view.key` | 表格没行键 | 补每一行唯一的字段 |
| `view.rowActions 必须是数组` | 写成对象了 | `[{id,label,url}]` |
| `null 只能是 fail / zero / pass` | 条件里 `null` 拼错 | 三选一，见 §「条件」 |
| `optionsFrom 要么是数据路径字符串，要么是 {path,value?,label?,suffix?} 对象` | 映射写成了别的形状 | 补 `path`，字段名用字符串 |
| `actionsFrom 必须是对象，且带 path` | 写成数组/字符串了 | `{path,label,url,…}` |
| `refresh.paths 必须是「数据分支路径」字符串数组` | 写成了字符串 | `["a.b","c"]` |
| `type 只能是 text / number / select / bool` | `params` 类型拼错 | 四选一 |
| `min 必须小于 max` / `number 的 default 必须是数字` | 数值参数写错 | 改数字 |

---

## 6. 写完怎么自己验

```powershell
# 1) 只校验 JSON（不开界面，最快）
.\node_modules\electron\dist\electron.exe tools\check-pack.js --no-sandbox 我的卡片包.json

# 2) 在应用里导入：顶栏「导入卡片包」或托盘菜单 → 粘贴/选文件
#    导入成功后 → 编辑模式 → 添加卡片 → 就有你的卡片了

# 3) 想连动作一起验（会自起两台假 ProcWatch，不碰你的真实配置）
.\node_modules\electron\dist\electron.exe tools\probe-actions.js --no-sandbox

# 4) 想验行内按钮/控件/表单/表格这套新能力（44 项）
.\node_modules\electron\dist\electron.exe tools\probe-kit.js --no-sandbox
```

仓库里自带这几份可直接导入的示例（也就是本 skill 的成品参照）：

- `skills/card-authoring/examples/01-basic.json` —— value / kv / bars / status
- `skills/card-authoring/examples/02-actions.json` —— actions 卡 + `view.actions:true`
- `skills/card-authoring/examples/03-advanced.json` —— 行内按钮 / 控件 / 表单 / 表格 / 分区
- `skills/card-authoring/examples/04-gauge.json` —— gauge：环取一路、中间数字取另一路
- `skills/card-authoring/examples/05-gauge-per-item.json` —— gauge + `perItem`：一组数据画一组环

---

## 7. 兼容性与持久化

- `spec` 写 `newtab-card-pack/1` 或 `/2` **都收**：行为只看有没有 `actions`；
  新字段（`rowActions`/`controls`/`form`/`columns`/`sections`/`selectedPath`）都是**有才生效**。
  `PACKS.exportAll()`（导出）统一输出 `/2`。
- 导入后存在 `CFG.data.packs`（`newtab.config.v1`），刷新/重启都在；备份文件里也带着。
- 老包（没有 `actions`）行为完全不变。
- `SCHEMA_VERSION` 与 `STORE_KEY` 是硬契约，别为了新功能去改它们。

---

## 8. 常见坑

- **别拿 `fill()` 处理 JSON body**：`{"a":1}` 的花括号会被当成占位符。引擎内部用 `fillBody()`
  只替换像数据路径的占位符；写包时也请只写 `{字段}`，别写别的花括号。
- **body 里引号别写两层**：模板写成 `"deviceId":"{id}"` 就好，引擎会只做转义。
  写成 `"deviceId":""{id}""` 会得到坏 JSON。
- **url 里的字段永远要编码**：`/api/x?name={hostname}` —— 引擎会编码，但别自己预先编码（会双重编码）。
- **4×2 的卡片高度约 70px**：按钮会 `flex-wrap`，动作超过 4 个就把 `size` 调成 `[6,3]` 或 `[8,3]`。
  带控件的卡片建议给到 `[6,5]` 以上（每个控件一行，约 26px）。
- **同源是硬限制**：想调另一台机器的接口，就把那台机器配成一个数据源，然后卡片的
  `source` 选它 —— 不要试图在 url 里写死别的域名。
- **`view.actions:true` 会让按钮出现在卡片底部**：`list/bars` 这类会滚动的卡片，按钮在滚动区之外，
  不会被内容挤走。
- **控件的值是「数据」不是「本地状态」**：不做本地乐观更新。想立刻看到变化，就让后端把值回吐，
  或者给这张卡的 `refresh` 设 `{mode:"soft"}`（只重画界面、不重拉数据，慢后端很省时间）。
- **`refresh` 的几种粒度**：`"bridge"`（成功后重拉一次数据，默认）/ `"soft"`（只重画，不重拉）/
  `false`（什么都不做）/ `{mode:"bridge", paths:["a.b"]}`（把分支作为 `?only=a.b` 传给后端，
  后端支持就只读那几个分支；不支持会原样返回整份，功能不受影响）。
  慢接口（USB 全量读 700ms+）用 `"soft"`，别让点一下就整页数据闪一下。
- **要「能点但暗一点」用 `activeWhen`，别用 `when`**：`when` 不满足会把按钮藏掉，
  `disabledWhen` 不满足会置灰并且拦执行；只有 `activeWhen` 是纯样式。
- **行内按钮的 id 和卡片按钮共用一个命名空间**（同一张卡里不能重名）。
- **`params` 定义的是卡片设置表单**：`value/list/bars/status/text/trend/table/actions/kv` 这些会读 `config`，
  别的 widget 写了只会拿到提示（不拦）。
- **不要指望卡片包做定时副作用**：动作只能由用户点击（或松手/切换控件）触发。
