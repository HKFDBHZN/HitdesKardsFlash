/* endpoints.js —— 数据桥候选地址（可自行编辑，或在扩展「设置」里改）
 *
 * 顺序即尝试顺序：从上到下依次试，全部不可达再试回环。
 * 发布版只内置本机回环地址，不含任何人在自己网络里的真实地址。
 *
 * 想知道自己该填什么：你的 ProcWatch / 数据桥跑在哪台机器上，
 * 就把那台机器的「内网 IPv4 / 主机名 / IPv6」按下面格式填进来，例如
 *     "http://192.168.1.10:8600",
 *     "http://my-server:8600",
 *     "http://[fe80::1]:8600",
 * 也可以用「设置 → 手动指定地址」只填一个，留空则自动按本列表试探。
 *
 * 连上之后，服务端 /api/ext/overview 的 endpoints 字段还会把
 * 它自己知道的地址补进运行时候选，无需手工维护。
 */
window.NT_ENDPOINTS = [
  "http://127.0.0.1:8600",
  "http://localhost:8600"
];

window.NT_ENDPOINT_DETAIL = [
  { url: "http://127.0.0.1:8600", kind: "loopback", iface: "local" },
  { url: "http://localhost:8600", kind: "loopback", iface: "local" }
];
