/* bridge.js —— 与 ProcWatch NavBridge 通信（多数据源 + 多地址自动切换）

   两个数据源（key 固定为 server / pc）：
     server —— 跑在服务器上的 ProcWatch
     pc     —— 跑在本机（或另一台 PC）上的 ProcWatch
   每个数据源各自有一组候选地址（手动指定 / 上次成功 / 内置列表 / 服务端上报），
   互不影响；每张卡片自己选看哪个源（card.source），刷新节奏也可以各调各的。

   单个源内部的连接策略（和以前一样）：
   1) 已连上 → 只轮询当前地址（一次请求，最省资源）
   2) 当前地址掉线 → 立刻对所有候选地址**并发竞速**，谁先答应用谁（相当于 Happy Eyeballs）
   3) 冷启动（首次打开 / 没有已知可用地址）→ 直接并发竞速
   连上后会用服务端上报的 endpoints 列表刷新候选，服务器换 IP 也能自动跟上。

   定时器不再有一个全局的：谁需要刷新由页面决定 —— 页面把「本屏卡片里最小的定时
   刷新间隔」交给 setDemand()，没卡片要定时刷就干脆不发请求（只在悬停时按需拉）。
*/
(function () {
  "use strict";

  /* 数据源清单：label 会出现在设置面板 / 卡片设置里 */
  const SOURCES = [
    { key: "server", label: "服务器" },
    { key: "pc", label: "本机 PC" }
  ];
  const DEFAULT_SOURCE = "pc";

  function norm(u) { return String(u || "").trim().replace(/\/+$/, ""); }
  function hostOf(u) { try { return new URL(u).host; } catch (e) { return String(u || ""); } }

  function labelOf(key) {
    const s = SOURCES.filter(function (x) { return x.key === key; })[0];
    return s ? s.label : String(key || "");
  }
  function normSource(key) {
    const k = String(key || "");
    return SOURCES.some(function (s) { return s.key === k; }) ? k : DEFAULT_SOURCE;
  }

  function getJson(url, path, timeoutMs) {
    const ctrl = (typeof AbortController !== "undefined") ? new AbortController() : null;
    const to = ctrl ? setTimeout(function () { try { ctrl.abort(); } catch (e) {} }, timeoutMs) : null;
    return fetch(url + path, { cache: "no-store", signal: ctrl ? ctrl.signal : undefined })
      .then(function (r) {
        if (!r.ok) { const e = new Error("HTTP " + r.status); e.httpStatus = r.status; throw e; }
        return r.json();
      })
      .then(function (j) { if (to) clearTimeout(to); return j; })
      .catch(function (e) {
        if (to) clearTimeout(to);
        if (e && e.name === "AbortError") { const n = new Error("请求超时"); n.timeout = true; throw n; }
        throw e;
      });
  }

  /* 并发竞速：第一个成功的地址胜出；全部失败则报错。
     分级起跑（RFC 8305 Happy Eyeballs 思路）保证优先级：
       内网 IPv4 / 主机名   → 立即发（0 ms）
       内网 IPv6            → 延迟 250 ms 再发（IPv6 兜底）
       回环 127.0.0.1/localhost/[::1] → 延迟 600 ms 再发（只在其他地址都不可达时才用）
     这样既满足「内网 IPv4 优先、IPv6 兜底」，又不会让本机的 localhost 抢跑。 */
  const V6_HEADSTART = 250;
  const LOOPBACK_HEADSTART = 600;
  const LOOPBACK_RE = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:|\/|$)/i;

  function isV6(url) { return url.indexOf("[") >= 0; }
  function isLoopback(url) { return LOOPBACK_RE.test(String(url)); }

  function delayFor(url) {
    if (isLoopback(url)) return LOOPBACK_HEADSTART;
    if (isV6(url)) return V6_HEADSTART;
    return 0;
  }

  function race(urls, path, timeoutMs, tried) {
    return new Promise(function (resolve, reject) {
      if (!urls.length) { reject(new Error("没有可用的候选地址")); return; }
      let pending = urls.length, settled = false;
      const errors = [];

      const finishFail = function () {
        if (settled || pending > 0) return;
        const httpOnes = errors.filter(function (x) { return x && x.httpStatus; });
        if (errors.length && httpOnes.length === errors.length) { reject(httpOnes[0]); return; }
        const err = new Error("所有候选地址都不可达（已试 " + tried.length + " 个）");
        err.allFailed = true;
        reject(err);
      };

      urls.forEach(function (url) {
        const start = function () {
          if (settled) { pending--; finishFail(); return; }
          getJson(url, path, timeoutMs).then(function (json) {
            if (settled) return;
            settled = true;
            resolve({ url: url, json: json });
          }).catch(function (e) {
            errors.push(e);
            tried.push({ url: url, error: String((e && e.message) || e), v6: isV6(url) });
            pending--;
            finishFail();
          });
        };
        const d = delayFor(url);
        if (d > 0) setTimeout(start, d);
        else start();
      });
    });
  }

  /* 竞速优先（谁先答应就用谁），但如果所有候选都「超时」而不是「被拒绝」，
     说明可能只是后端慢（有的采集端要算 4~5 秒），不是地址死了。
     这种情况给第一个候选一次长超时的补考机会，别把慢后端误判成断线。 */
  function raceOrSlow(cands, path, probeTimeout, activeTimeout, tried) {
    return race(cands, path, probeTimeout, tried).catch(function (err) {
      if (err && err.httpStatus) throw err;           // 服务在线但不正常：不换地址也不补考
      if (!cands.length) throw err;
      return getJson(cands[0], path, activeTimeout)
        .then(function (json) { return { url: cands[0], json: json, mode: "slow" }; })
        .catch(function () { throw err; });
    });
  }

  /* ---------- 配置读写（每个源一组） ---------- */
  function bridgeCfg() {
    if (!CFG.data.bridge || typeof CFG.data.bridge !== "object") CFG.data.bridge = {};
    if (!CFG.data.bridge.sources || typeof CFG.data.bridge.sources !== "object") CFG.data.bridge.sources = {};
    return CFG.data.bridge;
  }
  function srcCfg(key) {
    const b = bridgeCfg();
    const k = normSource(key);
    if (!b.sources[k] || typeof b.sources[k] !== "object") {
      b.sources[k] = { baseUrl: "", urls: [], discovered: [], resolvedUrl: "" };
    }
    const c = b.sources[k];
    if (!Array.isArray(c.urls)) c.urls = [];
    if (!Array.isArray(c.discovered)) c.discovered = [];
    if (typeof c.baseUrl !== "string") c.baseUrl = "";
    if (typeof c.resolvedUrl !== "string") c.resolvedUrl = "";
    return c;
  }

  function emptyStatus(key) {
    return {
      key: key, label: labelOf(key), ok: false, at: 0, error: "", latency: 0, failures: 0,
      activeUrl: "", host: "", candidates: [], tried: [], switched: false, mode: "", configured: false
    };
  }

  const BRIDGE = {
    SOURCES: SOURCES,
    DEFAULT_SOURCE: DEFAULT_SOURCE,
    channels: {},
    status: { ok: false, at: 0, error: "", candidates: [], tried: [], channels: {} },
    _dataSubs: [],
    _statusSubs: [],

    sourceOf: function (card) { return normSource(card && card.source); },
    labelOf: labelOf,
    normalizeSource: normSource,
    srcCfg: srcCfg,
    cfg: bridgeCfg,

    /* ---------- 通道 ---------- */
    ch: function (key) {
      const k = normSource(key);
      let c = BRIDGE.channels[k];
      if (!c) {
        c = BRIDGE.channels[k] = {
          key: k, label: labelOf(k), data: null, status: emptyStatus(k),
          candidates: [], activeUrl: "", remembered: "",
          timer: null, interval: 0, inflight: null, loaded: false, lastFetchAt: 0, pendingAgain: false
        };
      }
      return c;
    },
    dataOf: function (key) { return BRIDGE.ch(key).data; },
    statusOf: function (key) { return BRIDGE.ch(key).status; },
    isLoaded: function (key) { return !!BRIDGE.ch(key).loaded; },

    /* 兼容旧代码：data / origin() 默认指「主源」（有数据的那个，否则 server） */
    primaryKey: function () {
      const ok = SOURCES.filter(function (s) { return BRIDGE.ch(s.key).status.ok; })[0];
      if (ok) return ok.key;
      const used = SOURCES.filter(function (s) { return BRIDGE.ch(s.key).candidates.length; })[0];
      return used ? used.key : DEFAULT_SOURCE;
    },

    /* ---------- 候选地址 ---------- */
    rebuild: function (key) {
      const c = srcCfg(key), ch = BRIDGE.ch(key);
      const list = [];
      const add = function (u) { u = norm(u); if (u && list.indexOf(u) < 0) list.push(u); };
      add(c.baseUrl);                                    // 1) 手动指定（最优先）
      add(ch.remembered);                                // 2) 上次成功
      (c.urls || []).forEach(add);                       // 3) 内置列表（v4 → v6）
      (c.discovered || []).forEach(add);                 // 4) 服务端上报
      ch.candidates = list;
      if (ch.activeUrl && list.indexOf(ch.activeUrl) < 0) ch.activeUrl = "";
      ch.status.candidates = list.slice();
      ch.status.configured = list.length > 0;
      return list;
    },

    originFor: function (key) {
      const c = srcCfg(key), ch = BRIDGE.ch(key);
      return ch.activeUrl || norm(c.baseUrl) || (ch.candidates[0] || "");
    },
    hostFor: function (key) { try { return new URL(BRIDGE.originFor(key)).hostname; } catch (e) { return ""; } },
    /* 兼容：默认主源 */
    origin: function () { return BRIDGE.originFor(BRIDGE.primaryKey()); },
    host: function () { return BRIDGE.hostFor(BRIDGE.primaryKey()); },

    /* 订阅数据 / 状态；返回值是取消订阅的函数（弹窗里临时订阅时必须调它，
       否则每开一次设置就多挂一个回调，越用越慢） */
    onData: function (fn) {
      BRIDGE._dataSubs.push(fn);
      return function () { const i = BRIDGE._dataSubs.indexOf(fn); if (i >= 0) BRIDGE._dataSubs.splice(i, 1); };
    },
    onStatus: function (fn) {
      BRIDGE._statusSubs.push(fn);
      return function () { const i = BRIDGE._statusSubs.indexOf(fn); if (i >= 0) BRIDGE._statusSubs.splice(i, 1); };
    },

    _emitStatus: function () {
      BRIDGE.status = BRIDGE.aggregate();
      const st = BRIDGE.status;
      BRIDGE._statusSubs.forEach(function (f) { try { f(st); } catch (e) { console.error(e); } });
    },
    _emitData: function (key) {
      const ch = BRIDGE.ch(key);
      const ev = { key: ch.key, label: ch.label, data: ch.data, status: ch.status };
      BRIDGE._dataSubs.forEach(function (f) { try { f(ev); } catch (e) { console.error(e); } });
    },

    /* 汇总状态：既给顶栏显示，也保留旧字段（activeUrl / candidates …）给老代码用 */
    aggregate: function () {
      const per = {};
      SOURCES.forEach(function (s) { per[s.key] = BRIDGE.ch(s.key).status; });
      const used = SOURCES.map(function (s) { return BRIDGE.ch(s.key); })
        .filter(function (c) { return c.candidates.length || c.loaded; });
      const primaryCh = used.filter(function (c) { return c.status.ok; })[0] || used[0] || BRIDGE.ch(DEFAULT_SOURCE);
      return {
        ok: used.some(function (c) { return c.status.ok; }),
        at: primaryCh.status.at || 0,
        error: primaryCh.status.error || "",
        latency: primaryCh.status.latency || 0,
        failures: primaryCh.status.failures || 0,
        activeUrl: primaryCh.activeUrl || "",
        host: primaryCh.status.host || "",
        candidates: primaryCh.candidates.slice(),
        tried: (primaryCh.status.tried || []).slice(),
        mode: primaryCh.status.mode || "",
        primary: primaryCh.key,
        keys: used.map(function (c) { return c.key; }),
        channels: per
      };
    },

    /* ---------- 生命周期 ---------- */
    /* 「代数」：每次 start() 加一。升级/重启时还挂在旧候选地址上的请求
       回来时发现自己已经过期，就别再改状态了 —— 否则旧地址的超时结果会
       覆盖掉新配置的连接状态（表现为「改了地址还显示连不上」）。 */
    epoch: 0,

    start: function () {
      BRIDGE.stop();
      BRIDGE.epoch++;
      SOURCES.forEach(function (s) {
        const ch = BRIDGE.ch(s.key), c = srcCfg(s.key);
        ch.inflight = null;
        ch.remembered = norm(c.resolvedUrl);
        BRIDGE.rebuild(s.key);
        ch.status = emptyStatus(s.key);
        ch.status.candidates = ch.candidates.slice();
        ch.status.configured = ch.candidates.length > 0;
      });
      BRIDGE._emitStatus();
      /* 没有定时需求的源也要先拉一次，卡片才有内容可显示 */
      SOURCES.forEach(function (s) {
        if (BRIDGE.ch(s.key).candidates.length) BRIDGE.refresh(s.key);
      });
    },
    stop: function () {
      SOURCES.forEach(function (s) {
        const ch = BRIDGE.ch(s.key);
        if (ch.timer) { clearInterval(ch.timer); ch.timer = null; }
        /* 间隔也要清掉：否则 restart() 之后页面再用同样的间隔调 setDemand，
           会因为「值没变」直接返回、定时器再也不建 —— 表现就是不刷了。 */
        ch.interval = 0;
      });
    },
    restart: function () {
      Object.keys(BRIDGE.channels).forEach(function (k) { BRIDGE.channels[k].loaded = false; });
      BRIDGE.start();
    },

    /* 页面告诉我们「某个源最快需要多久刷一次」。
       ms <= 0 / null → 不按时间刷（这个源上只有「鼠标移上去才刷」的卡片）。
       传 null 只是关掉定时器，不会清掉已有数据。 */
    setDemand: function (key, ms) {
      const ch = BRIDGE.ch(key);
      const next = Math.max(0, Math.min(3600000, Math.round(Number(ms) || 0)));
      if (next > 0 && next < 1000) return BRIDGE.setDemand(key, 1000);
      /* 间隔没变**且定时器还活着**才算没事可做（stop() 之后定时器没了、间隔也清了） */
      if (ch.interval === next && (next === 0 ? !ch.timer : !!ch.timer)) return;
      ch.interval = next;
      if (ch.timer) { clearInterval(ch.timer); ch.timer = null; }
      if (next > 0) {
        ch.timer = setInterval(function () { BRIDGE.refresh(key); }, next);
        const age = Date.now() - (ch.status.at || 0);
        if (!ch.loaded || age >= next) BRIDGE.refresh(key);
      }
    },

    /* 还没数据就拉一次（悬停型卡片靠它拿到第一份数据） */
    ensureFresh: function (key) {
      const ch = BRIDGE.ch(key);
      if (!ch.loaded) return BRIDGE.refresh(key);
      return Promise.resolve(ch.status);
    },

    /* ---------- 主请求（单个源） ---------- */
    refresh: function (key, opts) {
      opts = opts || {};
      const k = normSource(key);
      const ch = BRIDGE.ch(k);
      if (ch.inflight) {
        /* 悬停可能连着触发；正在飞就等它，且不重复排队 */
        return ch.inflight;
      }
      /* 800ms 内的重复请求直接复用结果，避免鼠标扫过一排卡片打出一串请求 */
      if (!opts.force && ch.loaded && Date.now() - ch.lastFetchAt < 800) {
        return Promise.resolve(ch.status);
      }
      ch.lastFetchAt = Date.now();
      if (!ch.candidates.length) BRIDGE.rebuild(k);

      const b = CFG.data.bridge || {};
      const cands = ch.candidates.length ? ch.candidates : [];
      if (!cands.length) {
        ch.status = {
          key: k, label: ch.label, ok: false, at: ch.status.at, error: ch.label + "没有配置地址",
          latency: 0, failures: (ch.status.failures || 0) + 1,
          activeUrl: "", host: "", candidates: [], tried: [], configured: false, mode: "unconfigured"
        };
        BRIDGE._emitStatus();
        return Promise.resolve(ch.status);
      }

      const tried = [];
      const t0 = performance.now();
      const ep = BRIDGE.epoch;
      const activeTimeout = Math.max(2000, Number(b.timeoutMs) || 8000);
      const probeTimeout = Math.max(800, Number(b.probeMs) || 6000);
      /* P9（1.8.2）：refresh:{mode:"bridge",paths:[…]} 会把 paths 作为 ?only= 传给后端，
         后端支持就只读那几个分支（真机 USB 全量读 700ms+），不支持就原样返回整份，不影响功能 */
      const onlyList = (opts && Array.isArray(opts.only)) ? opts.only.filter(Boolean) : [];
      const only = onlyList.length ? ("?only=" + encodeURIComponent(onlyList.join(","))) : "";
      const path = "/api/ext/overview" + only;
      const primary = (ch.status.ok && ch.activeUrl && cands.indexOf(ch.activeUrl) >= 0) ? ch.activeUrl : "";

      let work;
      if (primary) {
        // 已知可用：单发请求；一旦掉线立刻改为并发竞速，避免长时间卡在死地址上
        work = getJson(primary, path, activeTimeout)
          .then(function (json) { return { url: primary, json: json, mode: ch.status.mode === "poll" ? "poll" : "poll" }; })
          .catch(function (err) {
            if (err && err.httpStatus) throw err;      // 服务在线但不正常，不换地址
            tried.push({ url: primary, error: String((err && err.message) || err) });
            return raceOrSlow(cands, path, probeTimeout, activeTimeout, tried)
              .then(function (r) { r.mode = "failover"; return r; });
          });
      } else {
        work = raceOrSlow(cands, path, probeTimeout, activeTimeout, tried)
          .then(function (r) { r.mode = r.mode === "slow" ? "slow" : "race"; return r; });
      }

      const inflight = work
        .then(function (res) {
          if (ep !== BRIDGE.epoch) return ch.status;      // 这一发属于上一代配置，丢掉
          const switched = !!ch.activeUrl && res.url !== ch.activeUrl;
          ch.activeUrl = res.url;
          ch.remembered = res.url;
          const c = srcCfg(k);
          if (c.resolvedUrl !== res.url) { c.resolvedUrl = res.url; CFG.saveSoon(); }
          ch.data = res.json;
          ch.loaded = true;
          ch.status = {
            key: k, label: ch.label, ok: true, at: Date.now(), error: "",
            latency: Math.round(performance.now() - t0), failures: 0,
            activeUrl: res.url, host: hostOf(res.url), mode: res.mode,
            candidates: cands.slice(), tried: tried, switched: switched, configured: true
          };
          BRIDGE._absorbEndpoints(k, res.json);
          BRIDGE._emitStatus();
          BRIDGE._emitData(k);
          if (switched || res.mode === "failover") U.toast(ch.label + "数据桥已切换到 " + hostOf(res.url));
          return ch.status;
        })
        .catch(function (err) {
          if (ep !== BRIDGE.epoch) return ch.status;      // 同上：过期的失败不算数
          ch.status = {
            key: k, label: ch.label, ok: false, at: ch.status.at,
            error: String((err && err.message) || err),
            latency: Math.round(performance.now() - t0),
            failures: (ch.status.failures || 0) + 1,
            activeUrl: ch.activeUrl, host: "", candidates: cands.slice(), tried: tried,
            reachable: !!(err && err.httpStatus), allFailed: !!(err && err.allFailed),
            configured: true, mode: "failed"
          };
          BRIDGE._emitStatus();
          return ch.status;
        })
        .then(function (st) { if (ch.inflight === inflight) ch.inflight = null; return st; },
              function (st) { if (ch.inflight === inflight) ch.inflight = null; return st; });

      ch.inflight = inflight;
      return inflight;
    },

    /* 兼容旧名：刷新所有源 */
    fetchOnce: function () {
      const jobs = SOURCES.map(function (s) { return BRIDGE.refresh(s.key); });
      return Promise.all(jobs).then(function () { return BRIDGE.status; });
    },
    refreshAll: function () {
      const jobs = SOURCES.map(function (s) { return BRIDGE.refresh(s.key, { force: true }); });
      return Promise.all(jobs).then(function () { return BRIDGE.status; });
    },

    /* 服务端上报的地址列表 → 更新该源的候选并持久化
       注意两件事：
       ① 本机回环源（127.0.0.1 / localhost）不要吃对端上报的地址 —— 那些是
          「对面的机器可以从哪些地址访问」，对本机自己毫无意义。以前 PC 源会被
          塞进十几个根本不存在的候选（192.168.x / IPv6），每次刷新并发撞一遍，
          把本来 2 秒能拿到数据的 ProcWatch 直接拖到超时，表现就是「地址不可达」。
       ② 候选不要无限长，最多留 8 个，免得一次刷新打出十几路请求。 */
    _absorbEndpoints: function (key, json) {
      const ch = BRIDGE.ch(key);
      const here = ch.activeUrl || ch.status.activeUrl || "";
      if (/\/\/(127\.0\.0\.1|localhost|\[::1\])(:|\/|$)/i.test(here)) return;
      const eps = (json && json.endpoints) || null;
      if (!eps || !eps.length) return;
      const urls = [];
      eps.forEach(function (e) { const u = norm(e && e.url); if (u && urls.indexOf(u) < 0 && urls.length < 8) urls.push(u); });
      const c = srcCfg(key);
      const old = c.discovered || [];
      if (urls.join("|") === old.join("|")) return;
      c.discovered = urls;
      CFG.saveSoon();
      BRIDGE.rebuild(key);
    },

    fetchLogs: function (uuid, lines, key) {
      const q = "/api/ext/mcsm/logs?uuid=" + encodeURIComponent(uuid) + "&lines=" + (lines || 12);
      return getJson(BRIDGE.originFor(key), q, 8000)
        .then(function (j) { return j.lines || []; })
        .catch(function () { return []; });
    },

    /* 逐个探测某个源的候选地址（设置页诊断用） */
    probeAll: function (key) {
      const k = normSource(key);
      const ch = BRIDGE.ch(k);
      if (!ch.candidates.length) BRIDGE.rebuild(k);
      const list = ch.candidates.length ? ch.candidates : [];
      if (!list.length) return Promise.resolve([]);
      const timeout = Math.max(800, Number((CFG.data.bridge || {}).probeMs) || 6000);
      return Promise.all(list.map(function (url) {
        const t = performance.now();
        return getJson(url, "/api/ext/endpoints", timeout)
          .then(function () { return { url: url, ok: true, ms: Math.round(performance.now() - t) }; })
          .catch(function (e) { return { url: url, ok: false, ms: Math.round(performance.now() - t), error: String((e && e.message) || e) }; });
      }));
    }
  };

  /* 兼容旧代码读的 BRIDGE.data / BRIDGE.activeUrl / BRIDGE.candidates：做成取值器 */
  Object.defineProperty(BRIDGE, "data", { get: function () { return BRIDGE.dataOf(BRIDGE.primaryKey()); }, configurable: true });
  Object.defineProperty(BRIDGE, "activeUrl", { get: function () { return BRIDGE.ch(BRIDGE.primaryKey()).activeUrl; }, configurable: true });
  Object.defineProperty(BRIDGE, "candidates", { get: function () { return BRIDGE.ch(BRIDGE.primaryKey()).candidates; }, configurable: true });

  window.BRIDGE = BRIDGE;
})();
