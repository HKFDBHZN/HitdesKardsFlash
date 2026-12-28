/* favicon.js —— 图标解析链：
   1) 自定义 icon 字段   2) 浏览器图标缓存 _favicon   3) 在线图标服务   4) 首字母色块 */
(function () {
  "use strict";

  const ICON = { _cache: new Map() };

  function testLoad(src) {
    return new Promise(function (resolve) {
      const img = new Image();
      let done = false;
      const finish = function (ok) { if (!done) { done = true; resolve(ok ? src : null); } };
      img.onload = function () { finish(img.naturalWidth > 0); };
      img.onerror = function () { finish(false); };
      setTimeout(function () { finish(false); }, 6000);
      img.src = src;
    });
  }

  function browserFavicon(url, size) {
    try {
      if (!chrome.runtime || !chrome.runtime.getURL) return Promise.resolve(null);
      const u = chrome.runtime.getURL("/_favicon/?pageUrl=" + encodeURIComponent(url) + "&size=" + (size || 64));
      return testLoad(u);
    } catch (e) { return Promise.resolve(null); }
  }

  function siteFavicon(url) {
    try {
      const u = new URL(url);
      if (u.protocol !== "http:" && u.protocol !== "https:") return Promise.resolve(null);
      return testLoad(u.origin + "/favicon.ico");
    } catch (e) { return Promise.resolve(null); }
  }

  function networkFavicon(url) {
    const tpl = CFG.data.favicon.networkTemplate || "";
    if (!tpl) return Promise.resolve(null);
    return testLoad(tpl.replace("{url}", encodeURIComponent(url)).replace("{domain}", U.hostOf(url)));
  }

  /* 返回 { src, letter }，src 为 null 时由调用方画首字母块 */
  ICON.resolve = function (link) {
    const real = U.expandUrl(link.url, link.__src);
    const key = (link.icon || "") + "|" + real;
    if (ICON._cache.has(key)) return Promise.resolve(ICON._cache.get(key));
    const size = CFG.data.favicon.size || 64;
    const chain = [];
    if (link.icon) chain.push(function () { return testLoad(U.expandUrl(link.icon, link.__src)); });
    if (CFG.data.favicon.useBrowserCache) chain.push(function () { return browserFavicon(real, size); });
    chain.push(function () { return siteFavicon(real); });
    if (CFG.data.favicon.networkFallback) chain.push(function () { return networkFavicon(real); });

    let p = Promise.resolve(null);
    chain.forEach(function (step) {
      p = p.then(function (got) {
        if (got) return got;
        return step().catch(function () { return null; });
      });
    });
    return p.then(function (got) {
      const out = { src: got || null, letter: U.initials(link.title || U.hostOf(real)) };
      ICON._cache.set(key, out);
      return out;
    });
  };

  ICON.clear = function () { ICON._cache.clear(); };

  window.ICON = ICON;
})();
