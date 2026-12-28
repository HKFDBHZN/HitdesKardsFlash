/* cards-custom.js —— 自定义（编程式）卡片放这里
   ==================================================================
   为什么要有这个文件：
     MV3 扩展页面的 CSP 不能 eval 外部代码，所以"页面内导入 JS 卡片"做不到。
     别人写的 JS 卡片，统一粘贴/保存到本文件（或新建 js/cards-extra/xxx.js
     并在 newtab.html 里加一行 <script>），然后在 edge://extensions 点「重新加载」。

   最简单的写法（照抄改名即可）：
   --------------------------------------------------------------
   CARDS.register({
     type: "hello",                  // 小写英文唯一键，不能和内置卡片重名
     name: "示例卡片",
     defaultSize: [4, 2],
     minSize: [2, 1],
     defaultConfig: {},
     schema: [],
     mount: function (ctx) {
       const b = ctx.bind;
       const el = U.el("div", { class: "pk-value" }, [
         U.el("div", { class: "v" }), U.el("div", { class: "l", text: "来自自定义卡片" })
       ]);
       ctx.body.appendChild(el);
       b.text(el.querySelector(".v"), function (d) {
         return d && d.system ? U.num(d.system.cpu_pct, 1) + "%" : "--";
       });
     }
   });
   --------------------------------------------------------------

   完整契约（绑定 API、键控列表、节点稳定性要求、自检命令）见：
     docs/CARD-AUTHORING.md
     docs/CARD-SPEC.md（卡片标准格式 v2.0）
   ================================================================== */

/* ↓↓↓ 在这行下面写你的卡片 ↓↓↓ */
