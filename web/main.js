/* MusePi 官网交互：全部原生、零依赖、秒开。 */
(function () {
  "use strict";

  var REPO_API = "https://api.github.com/repos/MuseLinn/MusePi";
  var STATS_URL = "./data/repo-stats.json";
  var COMPANIONS_URL = "./data/companions.json";
  var STAR_CACHE_KEY = "musepi-star-cache-v1";
  var STAR_CACHE_TTL_MS = 30 * 60 * 1000;
  var reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var latestStats = null;
  var companionsData = null;
  var petState = "idle";
  var selectedCompanionKey = "sprite:musepi";
  var SPRITE_MUSEPI = {
    kind: "sprite",
    key: "sprite:musepi",
    id: "sprite:musepi",
    data: {
      nameZh: "MusePi",
      nameEn: "MusePi",
      tagZh: "重绘品牌雪碧图 · 8×9 帧 2048×2304 RGBA（支持全部桌面端状态）",
      tagEn: "Redesigned brand spritesheet · 8×9 grid 2048×2304 RGBA",
    },
  };

  function lang() {
    return window.MPI18N ? window.MPI18N.lang() : "zh";
  }
  function t(key, fallback) {
    return window.MPI18N ? window.MPI18N.t(key) : fallback || key;
  }
  function fmtNum(n) {
    return typeof n === "number" && isFinite(n) ? n.toLocaleString("en-US") : "—";
  }
  function fmtShortDate(iso) {
    if (!iso) return "";
    return iso.slice(5, 10);
  }
  function escapeHtml(text) {
    return String(text).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  /* ---------- 年份 ---------- */
  var yearEl = document.querySelector("[data-year]");
  if (yearEl) yearEl.textContent = String(new Date().getFullYear());

  /* ---------- 顶栏滚动态 ---------- */
  var topbar = document.getElementById("topbar");
  function onScroll() {
    if (topbar) topbar.classList.toggle("is-scrolled", window.scrollY > 8);
  }
  onScroll();
  window.addEventListener("scroll", onScroll, { passive: true });

  /* ---------- 移动端菜单 ---------- */
  var navToggle = document.getElementById("nav-toggle");
  var nav = document.getElementById("mp-nav");
  function closeMenu() {
    document.body.classList.remove("mp-menu-open");
    if (navToggle) navToggle.setAttribute("aria-expanded", "false");
  }
  if (navToggle && nav) {
    navToggle.addEventListener("click", function () {
      var open = document.body.classList.toggle("mp-menu-open");
      navToggle.setAttribute("aria-expanded", open ? "true" : "false");
    });
    nav.querySelectorAll(".mp-nav-link").forEach(function (a) {
      a.addEventListener("click", closeMenu);
    });
    window.addEventListener("resize", function () {
      if (window.innerWidth > 960) closeMenu();
    });
  }

  /* ---------- 通用复制 ---------- */
  function copyText(text, btn, tempLabel) {
    function flash() {
      btn.classList.add("is-done");
      var orig = btn.getAttribute("data-orig-label") || btn.textContent;
      if (tempLabel) {
        if (!btn.getAttribute("data-orig-label")) btn.setAttribute("data-orig-label", orig);
        btn.textContent = tempLabel;
      }
      window.setTimeout(function () {
        btn.classList.remove("is-done");
        if (tempLabel && btn.getAttribute("data-orig-label")) {
          btn.textContent = btn.getAttribute("data-orig-label");
        }
      }, 1600);
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(flash, function () {});
    } else {
      var ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand("copy");
        flash();
      } catch (e) {}
      ta.remove();
    }
  }

  /* ---------- 安装命令 ---------- */
  var termTabs = Array.prototype.slice.call(document.querySelectorAll(".mp-term-tab"));
  var termLines = {};
  document.querySelectorAll("[data-term-line]").forEach(function (el) {
    termLines[el.getAttribute("data-term-line")] = el;
  });
  var termKind = "sh";
  termTabs.forEach(function (tab) {
    tab.addEventListener("click", function () {
      termKind = tab.getAttribute("data-term");
      termTabs.forEach(function (candidate) {
        var on = candidate === tab;
        candidate.classList.toggle("is-active", on);
        candidate.setAttribute("aria-selected", on ? "true" : "false");
      });
      Object.keys(termLines).forEach(function (k) {
        termLines[k].hidden = k !== termKind;
      });
    });
  });

  var copyCmdBtn = document.querySelector("[data-copy-cmd]");
  if (copyCmdBtn) {
    copyCmdBtn.addEventListener("click", function () {
      var line = termLines[termKind];
      if (!line) return;
      var cmd = line.textContent.replace(/^[$>]\s*/, "").trim();
      copyText(cmd, copyCmdBtn);
    });
  }

  /* ---------- 邮箱复制 ---------- */
  var copyEmailBtn = document.getElementById("copy-email-btn");
  if (copyEmailBtn) {
    copyEmailBtn.addEventListener("click", function () {
      copyText(copyEmailBtn.getAttribute("data-copy-email"), copyEmailBtn, t("plan.copied", "已复制"));
    });
  }

  /* ---------- 平台下载菜单 ---------- */
  var dl = document.querySelector(".mp-dl");
  var dlCaret = document.getElementById("dl-caret");
  var dlMenu = document.getElementById("dl-menu");
  var dlMain = document.getElementById("dl-main");
  var ctaDlMain = document.getElementById("cta-dl-main");
  var dlItems = dlMenu ? Array.prototype.slice.call(dlMenu.querySelectorAll(".mp-dl-item")) : [];

  var ASSET_MATCHERS = {
    "mac-arm64": /-arm64\.dmg$/i,
    "win-x64": /MusePi-[\d.]+-setup\.exe$/i,
    "win-arm64": /-arm64-setup\.exe$/i,
    "linux-appimage": /-x86_64\.AppImage$/i,
    "linux-deb": /-amd64\.deb$/i,
  };

  function closeDl(restoreFocus) {
    if (!dl || !dlMenu || dlMenu.hidden) return;
    dlMenu.hidden = true;
    dl.classList.remove("is-open");
    dlCaret.setAttribute("aria-expanded", "false");
    if (restoreFocus) dlCaret.focus();
  }
  function openDl(index) {
    if (!dlMenu) return;
    dlMenu.hidden = false;
    dl.classList.add("is-open");
    dlCaret.setAttribute("aria-expanded", "true");
    if (dlItems.length) dlItems[Math.max(0, Math.min(index, dlItems.length - 1))].focus();
  }
  if (dl && dlCaret && dlMenu) {
    dlItems.forEach(function (a) {
      a.tabIndex = -1;
      a.addEventListener("click", function () { closeDl(false); });
    });
    dlCaret.addEventListener("click", function () {
      if (dlMenu.hidden) openDl(0);
      else closeDl(true);
    });
    dlCaret.addEventListener("keydown", function (e) {
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      e.preventDefault();
      openDl(e.key === "ArrowDown" ? 0 : dlItems.length - 1);
    });
    dlMenu.addEventListener("keydown", function (e) {
      var idx = dlItems.indexOf(document.activeElement);
      var next = idx;
      if (e.key === "ArrowDown") next = (idx + 1 + dlItems.length) % dlItems.length;
      else if (e.key === "ArrowUp") next = (idx - 1 + dlItems.length) % dlItems.length;
      else if (e.key === "Escape") { e.preventDefault(); closeDl(true); return; }
      else if (e.key === "Tab") { closeDl(false); return; }
      else return;
      e.preventDefault();
      if (dlItems[next]) dlItems[next].focus();
    });
    document.addEventListener("click", function (e) {
      if (!dl.contains(e.target)) closeDl(false);
    });
  }

  function detectOsKey() {
    var ua = navigator.userAgent;
    if (/Android/i.test(ua)) return Promise.resolve("android");
    if (/Mac/i.test(ua)) return Promise.resolve("mac-arm64");
    if (/Windows/i.test(ua)) {
      if (navigator.userAgentData && navigator.userAgentData.getHighEntropyValues) {
        return navigator.userAgentData
          .getHighEntropyValues(["architecture"])
          .then(function (h) { return h.architecture === "arm" ? "win-arm64" : "win-x64"; })
          .catch(function () { return /ARM64|A64/i.test(ua) ? "win-arm64" : "win-x64"; });
      }
      return Promise.resolve(/ARM64|A64/i.test(ua) ? "win-arm64" : "win-x64");
    }
    if (/Linux|x11/i.test(ua)) return Promise.resolve("linux-appimage");
    return Promise.resolve("");
  }

  var osKeyPromise = detectOsKey();
  osKeyPromise.then(function (key) {
    if (!key) return;
    dlItems.forEach(function (a) {
      var isRec = key === "android" ? a.hasAttribute("data-mobile-asset") : a.getAttribute("data-asset-key") === key;
      a.classList.toggle("is-rec", isRec);
    });
  });

  /* ---------- 轻量交互预览 ---------- */
  var pvTabs = Array.prototype.slice.call(document.querySelectorAll("[data-pv-tab]"));
  var pvPanels = Array.prototype.slice.call(document.querySelectorAll("[data-pv-panel]"));

  function activatePvTab(tab, moveFocus) {
    var key = tab.getAttribute("data-pv-tab");
    pvTabs.forEach(function (candidate) {
      var active = candidate === tab;
      candidate.classList.toggle("is-active", active);
      candidate.setAttribute("aria-selected", active ? "true" : "false");
      candidate.tabIndex = active ? 0 : -1;
    });
    pvPanels.forEach(function (panel) {
      panel.hidden = panel.getAttribute("data-pv-panel") !== key;
    });
    if (moveFocus) tab.focus();
    if (key === "tui") replayTui();
  }
  pvTabs.forEach(function (tab, index) {
    tab.addEventListener("click", function () { activatePvTab(tab, false); });
    tab.addEventListener("keydown", function (e) {
      var next = index;
      if (e.key === "ArrowRight" || e.key === "ArrowDown") next = (index + 1) % pvTabs.length;
      else if (e.key === "ArrowLeft" || e.key === "ArrowUp") next = (index - 1 + pvTabs.length) % pvTabs.length;
      else return;
      e.preventDefault();
      activatePvTab(pvTabs[next], true);
    });
  });

  /* 会话切换 */
  var SESSION_COPY = {
    sidebar: {
      zh: ["把会话列表按「今天 / 最近 7 天」分组，保持行组件不动。", "已完成外层分组封装并保留原有行组件。点击右侧可切换思考强度，或从上方节点随时分叉重试。"],
      en: ["Group the session list into Today / Last 7 days without touching the row component.", "Wrapped the list with date buckets while keeping the row component intact. Adjust thinking effort on the right or fork from any node."],
    },
    secret: {
      zh: ["构建脚本需要读取 GitHub Token，不要明文写进配置。", "已发起 request_secret：值仅通过 AES-256-GCM 加密存本机，并在 bash 中以 $MUSEPI_SECRET_GH 注入。"],
      en: ["The build script needs a GitHub token without storing it in plaintext.", "Requested via request_secret: encrypted locally with AES-256-GCM and injected into bash only as $MUSEPI_SECRET_GH."],
    },
    review: {
      zh: ["帮我看看 PR #48 里下载量统计有没有把更新清单混进去。", "已过滤 latest*.yml 与 update-manifest.json，只累计真实安装包与 CLI 二进制下载。"],
      en: ["Check whether PR #48 mixes updater manifests into download stats.", "Filtered out latest*.yml and update-manifest.json so only real installers and CLI binaries are counted."],
    },
  };
  var mockRows = Array.prototype.slice.call(document.querySelectorAll("[data-mock-session]"));
  var mockUserEl = document.querySelector(".mp-mock-msg.is-user span");
  var mockReplyEl = document.querySelector(".mp-mock-reply");
  var activeMockSession = "sidebar";
  function renderMockSession() {
    var entry = SESSION_COPY[activeMockSession];
    if (!entry) return;
    var pair = lang() === "en" ? entry.en : entry.zh;
    if (mockUserEl) mockUserEl.textContent = pair[0];
    if (mockReplyEl) mockReplyEl.textContent = pair[1];
  }
  mockRows.forEach(function (row) {
    row.addEventListener("click", function () {
      activeMockSession = row.getAttribute("data-mock-session");
      mockRows.forEach(function (r) { r.classList.toggle("is-active", r === row); });
      renderMockSession();
    });
  });

  /* 折叠思考/工具输出 */
  document.querySelectorAll("[data-toggle-fold]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      var target = document.getElementById(btn.getAttribute("data-toggle-fold"));
      if (!target) return;
      var open = btn.getAttribute("aria-expanded") !== "true";
      btn.setAttribute("aria-expanded", open ? "true" : "false");
      target.hidden = !open;
    });
  });

  /* 思考强度滑块 */
  var EFFORT_LABELS = ["low", "medium", "high", "max", "auto"];
  var effortRange = document.getElementById("mock-effort-range");
  var effortVal = document.getElementById("mock-effort-val");
  if (effortRange && effortVal) {
    effortRange.addEventListener("input", function () {
      var label = EFFORT_LABELS[Number(effortRange.value)] || "high";
      effortVal.textContent = label === "auto" ? "auto → high" : label;
    });
  }

  /* Bot DM 胶囊抽屉 */
  var dmBtn = document.getElementById("dm-capsule-btn");
  var dmDrawer = document.getElementById("dm-drawer");
  if (dmBtn && dmDrawer) {
    dmBtn.addEventListener("click", function () {
      var open = dmBtn.getAttribute("aria-expanded") !== "true";
      dmBtn.setAttribute("aria-expanded", open ? "true" : "false");
      dmDrawer.hidden = !open;
      var label = dmBtn.querySelector(".mp-dm-open");
      if (label) label.textContent = open ? t("mock.bots.closeDm", "收起") : t("mock.bots.openDm", "展开");
    });
  }

  /* 文件引用按钮 */
  var quoteBtn = document.getElementById("mock-quote-btn");
  var quoteToast = document.getElementById("mock-quote-toast");
  var quoteTimer = 0;
  if (quoteBtn && quoteToast) {
    quoteBtn.addEventListener("click", function () {
      quoteToast.hidden = false;
      window.clearTimeout(quoteTimer);
      quoteTimer = window.setTimeout(function () { quoteToast.hidden = true; }, 2200);
    });
  }

  /* 终端 TUI 重播 */
  var tuiLines = Array.prototype.slice.call(document.querySelectorAll("#tui-lines .mp-tui-ln"));
  var tuiTimers = [];
  function replayTui() {
    tuiTimers.forEach(function (id) { window.clearTimeout(id); });
    tuiTimers = [];
    if (reduceMotion || !tuiLines.length) return;
    tuiLines.forEach(function (ln) { ln.classList.add("is-hidden"); });
    tuiLines.forEach(function (ln, idx) {
      tuiTimers.push(window.setTimeout(function () {
        ln.classList.remove("is-hidden");
      }, 90 + idx * 210));
    });
  }
  var tuiReplayBtn = document.getElementById("tui-replay-btn");
  if (tuiReplayBtn) tuiReplayBtn.addEventListener("click", replayTui);

  /* ---------- 灵动伙伴舞台（真实像素精灵 + 矢量球体） ---------- */
  var petStage = document.getElementById("pet-stage");
  var petParade = document.getElementById("pet-parade");
  var petReadoutName = document.getElementById("pet-readout-name");
  var petReadoutId = document.getElementById("pet-readout-id");
  var petReadoutDesc = document.getElementById("pet-readout-desc");
  var petStateBtns = Array.prototype.slice.call(document.querySelectorAll("[data-pet-state]"));
  var uidCounter = 0;

  function renderPixelSvg(pet, state) {
    var paths = (pet.frames && (pet.frames[state] || pet.frames.idle)) || [];
    var body = paths.map(function (pair) {
      return '<path fill="' + escapeHtml(pair[0]) + '" d="' + pair[1] + '"/>';
    }).join("");
    return '<svg class="mp-pet-svg mp-pet-svg--pixel" viewBox="0 0 ' + pet.width + " " + pet.height + '" aria-hidden="true">' + body + "</svg>";
  }

  function renderVectorSvg(bodyDef, state) {
    var gid = "mp-vb-" + (++uidCounter);
    var c = bodyDef.colors || ["#f5d99c", "#d9a441", "#8d6319"];
    var isOrb = Boolean(bodyDef.ring);
    var cyFace = isOrb ? 56 : 50;
    var face = "";
    if (state === "sleep") {
      face = '<path d="M37 ' + (cyFace - 1) + 'q5 3.4 10 0M53 ' + (cyFace - 1) + 'q5 3.4 10 0" fill="none" stroke="#fffdf8" stroke-width="3.1" stroke-linecap="round"/>';
    } else if (state === "happy") {
      face = '<path d="M37 ' + (cyFace - 2) + 'q5-5.2 10 0M53 ' + (cyFace - 2) + 'q5-5.2 10 0" fill="none" stroke="#fffdf8" stroke-width="3.3" stroke-linecap="round"/>' +
        '<path d="M44 ' + (cyFace + 8.5) + 'q6 5.2 12 0" fill="none" stroke="#fffdf8" stroke-width="2.6" stroke-linecap="round"/>';
    } else if (state === "working") {
      face = '<rect x="38" y="' + (cyFace - 7) + '" width="7.2" height="12.5" rx="3.6" fill="#fffdf8"/>' +
        '<rect x="54.8" y="' + (cyFace - 7) + '" width="7.2" height="12.5" rx="3.6" fill="#fffdf8"/>' +
        '<circle cx="50" cy="' + (cyFace + 10.5) + '" r="2.6" fill="#fffdf8"/>';
    } else {
      face = '<rect x="37.6" y="' + (cyFace - 8) + '" width="7.6" height="15" rx="3.8" fill="#fffdf8"/>' +
        '<rect x="54.8" y="' + (cyFace - 8) + '" width="7.6" height="15" rx="3.8" fill="#fffdf8"/>' +
        '<path d="M45.2 ' + (cyFace + 11.2) + 'q4.8 3.4 9.6 0" fill="none" stroke="#fffdf8" stroke-width="2.5" stroke-linecap="round"/>';
    }

    if (isOrb) {
      var hbId = gid + "-hb";
      var cupId = gid + "-cup";
      var plateId = gid + "-plate";
      var padId = gid + "-pad";
      var shId = gid + "-sh";
      var ORB_R = 114.27;
      var k = (33.5 / ORB_R).toFixed(4);
      var bR = 132, pR = 125.5, cR = 127.5, hR = 135.9;
      var bDeg = 19, bRad = bDeg * Math.PI / 180;
      var bx = (bR * Math.cos(bRad)).toFixed(2), by = (-bR * Math.sin(bRad)).toFixed(2);
      var px = (pR * Math.cos(bRad)).toFixed(2), py = (-pR * Math.sin(bRad)).toFixed(2);
      var cx_ = (cR * Math.cos(bRad)).toFixed(2), cy_ = (-cR * Math.sin(bRad)).toFixed(2);
      var hx1 = (hR * Math.cos(148 * Math.PI / 180)).toFixed(2), hy1 = (-hR * Math.sin(148 * Math.PI / 180)).toFixed(2);
      var hx2 = (hR * Math.cos(62 * Math.PI / 180)).toFixed(2), hy2 = (-hR * Math.sin(62 * Math.PI / 180)).toFixed(2);
      var cupX = 118.5, cupY = 5;
      var yx1 = -Number(bx) - 14.5 * Math.sin(bRad), yy1 = Number(by) + 14.5 * Math.cos(bRad);
      function yokeMarkup(side) {
        var d = side === -1 ? 1 : -1;
        return '<g transform="scale(' + d + ' 1)">' +
          '<path d="M ' + (yx1 + 4.0).toFixed(2) + " " + (yy1 - 3).toFixed(2) +
          " C " + (yx1 + 3.2).toFixed(2) + " " + (yy1 + 6).toFixed(2) + ", " + (-cupX - 1.0).toFixed(2) + " " + (cupY - 35).toFixed(2) + ", " + (-cupX + 0.5).toFixed(2) + " " + (cupY - 26).toFixed(2) +
          " L " + (-cupX - 11.6).toFixed(2) + " " + (cupY - 25).toFixed(2) +
          " C " + (-cupX - 11.0).toFixed(2) + " " + (cupY - 34).toFixed(2) + ", " + (yx1 - 4.8).toFixed(2) + " " + (yy1 + 4).toFixed(2) + ", " + (yx1 - 4.4).toFixed(2) + " " + (yy1 - 4).toFixed(2) + ' Z" fill="url(#' + cupId + ')" stroke="rgba(92,74,52,0.34)" stroke-width="1.25" stroke-linejoin="round"/>' +
          '<g transform="translate(' + (-Number(bx)).toFixed(2) + " " + by + ") rotate(" + bDeg + ')">' +
            '<rect x="-8.4" y="-3" width="16.8" height="14.2" rx="3.2" fill="url(#' + hbId + ')" stroke="rgba(92,74,52,0.36)" stroke-width="1.3"/>' +
            '<line x1="-8" y1="1.2" x2="8" y2="1.2" stroke="rgba(92,74,52,0.28)" stroke-width="1.1"/>' +
            '<rect x="-6.6" y="10.4" width="13.2" height="4.4" rx="1.6" fill="#dcd3c3" stroke="rgba(92,74,52,0.32)" stroke-width="1.1"/>' +
          "</g></g>";
      }
      function cupMarkup(side) {
        var d = side === -1 ? 1 : -1;
        return '<g transform="scale(' + d + ' 1)">' +
          '<path d="M -11.5 -27.5 C -18 -27, -21 -16.5, -21 0 C -21 16.5, -18 27, -11.5 27.5 Z" fill="url(#' + plateId + ')" stroke="rgba(92,74,52,0.38)" stroke-width="1.2"/>' +
          '<path d="M 1.5 -34.5 C -7.5 -35, -14.8 -27.5, -15.6 0 C -14.8 27.5, -7.5 35, 1.5 34.5 C 4.2 22, 4.2 -22, 1.5 -34.5 Z" fill="url(#' + cupId + ')" stroke="rgba(92,74,52,0.36)" stroke-width="1.35"/>' +
          '<path d="M -10 -30 C -13.5 -23, -14.8 -12, -14.8 0 C -14.8 12, -13.5 23, -10 30" fill="none" stroke="rgba(92,74,52,0.28)" stroke-width="1.2" stroke-linecap="round"/>' +
          '<path d="M -3.5 -30.5 C -8.6 -27.5, -11.4 -18, -11.8 -4" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" opacity="0.72"/>' +
          '<path d="M 1.4 -33.6 C 3.8 -20, 3.8 20, 1.4 33.6" fill="none" stroke="rgba(78,60,38,0.42)" stroke-width="2.1" stroke-linecap="round"/>' +
          '<ellipse cx="6.2" cy="0" rx="8" ry="33.5" fill="url(#' + padId + ')" stroke="rgba(92,74,52,0.3)" stroke-width="1.25"/>' +
          '<path d="M 4.5 -26 C 2 -18, 1.8 -8, 2.2 -1" fill="none" stroke="rgba(255,253,248,0.65)" stroke-width="1.8" stroke-linecap="round"/>' +
        "</g>";
      }
      return '<svg class="mp-pet-svg mp-pet-svg--vector" viewBox="0 0 100 100" aria-hidden="true">' +
        '<defs>' +
          '<radialGradient id="' + gid + '" cx="38%" cy="32%" r="68%">' +
            '<stop offset="0%" stop-color="#f8e3ae"/>' +
            '<stop offset="46%" stop-color="#dfa744"/>' +
            '<stop offset="86%" stop-color="#a57224"/>' +
            '<stop offset="100%" stop-color="#764d14"/>' +
          '</radialGradient>' +
          '<linearGradient id="' + hbId + '" x1="0%" y1="0%" x2="0%" y2="100%">' +
            '<stop offset="0%" stop-color="#fffdf9"/>' +
            '<stop offset="52%" stop-color="#ebe3d6"/>' +
            '<stop offset="100%" stop-color="#c3b8a6"/>' +
          '</linearGradient>' +
          '<linearGradient id="' + cupId + '" x1="0%" y1="0%" x2="0%" y2="100%">' +
            '<stop offset="0%" stop-color="#faf6ee"/>' +
            '<stop offset="50%" stop-color="#e3daca"/>' +
            '<stop offset="100%" stop-color="#b4a895"/>' +
          '</linearGradient>' +
          '<linearGradient id="' + plateId + '" x1="0%" y1="0%" x2="0%" y2="100%">' +
            '<stop offset="0%" stop-color="#fffdf9"/>' +
            '<stop offset="65%" stop-color="#e6ddd0"/>' +
            '<stop offset="100%" stop-color="#c6bba8"/>' +
          '</linearGradient>' +
          '<linearGradient id="' + padId + '" x1="0%" y1="0%" x2="0%" y2="100%">' +
            '<stop offset="0%" stop-color="#ece5d9"/>' +
            '<stop offset="50%" stop-color="#d8cebe"/>' +
            '<stop offset="100%" stop-color="#a59a88"/>' +
          '</linearGradient>' +
          '<radialGradient id="' + shId + '" cx="50%" cy="50%" r="50%">' +
            '<stop offset="0%" stop-color="rgba(48,30,8,0.46)"/>' +
            '<stop offset="100%" stop-color="rgba(48,30,8,0)"/>' +
          '</radialGradient>' +
        '</defs>' +
        '<circle cx="50" cy="56" r="33.5" fill="url(#' + gid + ')" stroke="rgba(105,68,18,0.3)" stroke-width="0.8"/>' +
        '<ellipse cx="38" cy="34" rx="10.5" ry="5" transform="rotate(-24 38 34)" fill="rgba(255,250,234,0.28)"/>' +
        '<g transform="translate(50 56) scale(' + k + ')">' +
          '<ellipse cx="' + (-ORB_R + 6).toFixed(2) + '" cy="' + (cupY + 2) + '" rx="12" ry="34" transform="rotate(-5 ' + (-ORB_R + 6).toFixed(2) + " " + (cupY + 2) + ')" fill="url(#' + shId + ')"/>' +
          '<ellipse cx="' + (ORB_R - 6).toFixed(2) + '" cy="' + (cupY + 2) + '" rx="12" ry="34" transform="rotate(5 ' + (ORB_R - 6).toFixed(2) + " " + (cupY + 2) + ')" fill="url(#' + shId + ')"/>' +
          '<path d="M ' + (-Number(bx)).toFixed(2) + " " + by + " A " + bR + " " + bR + " 0 0 1 " + bx + " " + by + '" fill="none" stroke="rgba(92,74,52,0.36)" stroke-width="16.4" stroke-linecap="butt"/>' +
          '<path d="M ' + (-Number(bx)).toFixed(2) + " " + by + " A " + bR + " " + bR + " 0 0 1 " + bx + " " + by + '" fill="none" stroke="url(#' + hbId + ')" stroke-width="13.8" stroke-linecap="butt"/>' +
          '<path d="M ' + (-Number(px)).toFixed(2) + " " + py + " A " + pR + " " + pR + " 0 0 1 " + px + " " + py + '" fill="none" stroke="#aba08f" stroke-width="4.2" stroke-linecap="butt"/>' +
          '<path d="M ' + (-Number(cx_)).toFixed(2) + " " + cy_ + " A " + cR + " " + cR + " 0 0 1 " + cx_ + " " + cy_ + '" fill="none" stroke="rgba(80,64,44,0.32)" stroke-width="1" stroke-linecap="round"/>' +
          '<path d="M ' + hx1 + " " + hy1 + " A " + hR + " " + hR + " 0 0 1 " + hx2 + " " + hy2 + '" fill="none" stroke="rgba(255,255,255,0.88)" stroke-width="2.6" stroke-linecap="round"/>' +
          yokeMarkup(-1) +
          yokeMarkup(1) +
          '<g transform="translate(' + (-cupX) + " " + cupY + ') rotate(-5)">' + cupMarkup(-1) + "</g>" +
          '<g transform="translate(' + cupX + " " + cupY + ') rotate(5)">' + cupMarkup(1) + "</g>" +
        "</g>" +
        face +
      '</svg>';
    }

    return '<svg class="mp-pet-svg mp-pet-svg--vector" viewBox="0 0 100 100" aria-hidden="true">' +
      '<defs><radialGradient id="' + gid + '" cx="38%" cy="28%" r="68%">' +
      '<stop offset="0%" stop-color="' + escapeHtml(c[0]) + '"/>' +
      '<stop offset="56%" stop-color="' + escapeHtml(c[1]) + '"/>' +
      '<stop offset="100%" stop-color="' + escapeHtml(c[2]) + '"/>' +
      "</radialGradient></defs>" +
      '<path d="' + bodyDef.path + '" fill="url(#' + gid + ')"/>' +
      face +
      '<ellipse cx="38" cy="28" rx="9" ry="4" transform="rotate(-24 38 28)" fill="rgba(255,255,255,0.28)"/>' +
      "</svg>";
  }

  function findCompanion(key) {
    if (key === "sprite:musepi") return SPRITE_MUSEPI;
    if (!companionsData) return null;
    if (key.indexOf("vector:") === 0) {
      var vid = key.slice(7);
      var vb = companionsData.vectorBodies.filter(function (b) { return b.id === vid; })[0];
      return vb ? { kind: "vector", key: key, id: "vector:" + vb.id, data: vb } : null;
    }
    var pp = companionsData.pixelPets.filter(function (p) { return p.id === key; })[0];
    return pp ? { kind: "pixel", key: key, id: pp.id, data: pp } : null;
  }

  function updateCompanionReadout(item) {
    if (!item) return;
    var isEn = lang() === "en";
    if (petReadoutName) petReadoutName.textContent = isEn ? item.data.nameEn : item.data.nameZh;
    if (petReadoutId) petReadoutId.textContent = item.id;
    if (petReadoutDesc) petReadoutDesc.textContent = isEn ? item.data.tagEn : item.data.tagZh;
  }

  function hydrateCompanionSlots() {
    if (!companionsData) return;
    document.querySelectorAll("[data-companion-slot]").forEach(function (el) {
      var item = findCompanion(el.getAttribute("data-companion-slot"));
      if (!item) return;
      el.innerHTML = item.kind === "pixel" ? renderPixelSvg(item.data, "idle") : renderVectorSvg(item.data, "idle");
    });
  }

  function renderPetParade() {
    if (!petParade || !companionsData) return;
    var isEn = lang() === "en";
    var roster = [SPRITE_MUSEPI]
      .concat(companionsData.pixelPets.map(function (p) { return { kind: "pixel", key: p.id, id: p.id, data: p }; }))
      .concat(companionsData.vectorBodies.map(function (b) { return { kind: "vector", key: "vector:" + b.id, id: "vector:" + b.id, data: b }; }));

    if (petStage) petStage.setAttribute("data-state", petState);

    petParade.innerHTML = roster.map(function (item, idx) {
      var name = isEn ? item.data.nameEn : item.data.nameZh;
      var delay = (-0.37 * idx).toFixed(2) + "s";
      var dur = petState === "idle" ? (2.8 + (idx % 4) * 0.38).toFixed(2) + "s" : (0.76 + (idx % 3) * 0.1).toFixed(2) + "s";
      var glyph = item.id === "pixel:musepi" || item.id === "vector:sphere" || item.id === "sprite:musepi" ? "♪" : item.id === "pixel:deepy" ? "·" : "✦";
      var art = item.kind === "sprite"
        ? '<span class="mp-pet-sheet" aria-hidden="true"></span>'
        : item.kind === "pixel"
          ? renderPixelSvg(item.data, petState)
          : renderVectorSvg(item.data, petState);
      var sel = item.key === selectedCompanionKey ? " is-selected" : "";
      var spriteSkipNote = item.kind === "sprite" ? "" : '<span class="mp-pet-note" aria-hidden="true">' + glyph + '</span><span class="mp-pet-zzz" aria-hidden="true">zZ</span>';
      return '<button class="mp-pet-actor' + sel + '" type="button" data-actor-key="' + escapeHtml(item.key) + '" style="--delay:' + delay + ";--dur:" + dur + '">' +
        '<span class="mp-pet-shadow" aria-hidden="true"></span>' +
        '<span class="mp-pet-sprite-wrap">' +
          spriteSkipNote +
          art +
        "</span>" +
        '<span class="mp-pet-name">' + escapeHtml(name) + "</span>" +
        "</button>";
    }).join("");

    petParade.querySelectorAll("[data-actor-key]").forEach(function (btn) {
      function select(hop) {
        selectedCompanionKey = btn.getAttribute("data-actor-key");
        petParade.querySelectorAll("[data-actor-key]").forEach(function (b) {
          b.classList.toggle("is-selected", b === btn);
        });
        updateCompanionReadout(findCompanion(selectedCompanionKey));
        if (hop && !reduceMotion) {
          btn.classList.remove("is-hop");
          void btn.offsetWidth;
          btn.classList.add("is-hop");
          window.setTimeout(function () { btn.classList.remove("is-hop"); }, 320);
        }
      }
      btn.addEventListener("mouseenter", function () { select(false); });
      btn.addEventListener("focus", function () { select(false); });
      btn.addEventListener("click", function () { select(true); });
    });

    updateCompanionReadout(findCompanion(selectedCompanionKey) || roster[0]);
  }

  petStateBtns.forEach(function (btn) {
    btn.addEventListener("click", function () {
      petState = btn.getAttribute("data-pet-state") || "idle";
      petStateBtns.forEach(function (b) {
        var on = b === btn;
        b.classList.toggle("is-active", on);
        b.setAttribute("aria-selected", on ? "true" : "false");
      });
      renderPetParade();
    });
  });

  fetch(COMPANIONS_URL)
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (data) {
      if (!data) return;
      companionsData = data;
      hydrateCompanionSlots();
      renderPetParade();
    })
    .catch(function () {});

  /* ---------- 纯 SVG 数据趋势图 ---------- */
  function renderStarChart(points) {
    var box = document.getElementById("chart-stars");
    var readout = document.getElementById("chart-star-readout");
    if (!box) return;
    if (!points || points.length < 2) {
      box.innerHTML = '<div class="mp-chart-empty">' + escapeHtml(t("os.noData", "暂无趋势数据")) + "</div>";
      return;
    }

    var W = 520, H = 168, padL = 32, padR = 16, padT = 18, padB = 28;
    var plotW = W - padL - padR;
    var plotH = H - padT - padB;
    var maxVal = Math.max.apply(null, points.map(function (p) { return p.total; }));
    var yMax = Math.max(5, Math.ceil(maxVal * 1.15));
    var tMin = Date.parse(points[0].date);
    var tMax = Math.max(tMin + 86400000, Date.parse(points[points.length - 1].date));

    function sx(dateStr) {
      return padL + ((Date.parse(dateStr) - tMin) / (tMax - tMin)) * plotW;
    }
    function sy(v) {
      return padT + plotH - (v / yMax) * plotH;
    }

    var coords = points.map(function (p) { return { x: sx(p.date), y: sy(p.total), raw: p }; });
    var lineD = coords.map(function (c, i) { return (i ? "L" : "M") + c.x.toFixed(1) + " " + c.y.toFixed(1); }).join(" ");
    var areaD = lineD + " L" + coords[coords.length - 1].x.toFixed(1) + " " + (padT + plotH) + " L" + coords[0].x.toFixed(1) + " " + (padT + plotH) + " Z";

    var grid = [0, 0.5, 1].map(function (r) {
      var y = padT + plotH * (1 - r);
      var v = Math.round(yMax * r);
      return '<line x1="' + padL + '" y1="' + y.toFixed(1) + '" x2="' + (W - padR) + '" y2="' + y.toFixed(1) + '" stroke="rgba(255,255,255,0.06)" />' +
        '<text x="' + (padL - 8) + '" y="' + (y + 3.5).toFixed(1) + '" text-anchor="end" fill="#7c7c87" font-size="10" font-family="ui-monospace, monospace">' + v + "</text>";
    }).join("");

    var dots = coords.map(function (c) {
      return '<circle class="mp-chart-dot" tabindex="0" cx="' + c.x.toFixed(1) + '" cy="' + c.y.toFixed(1) + '" r="3.4" fill="#e0a94a" data-date="' + escapeHtml(c.raw.date) + '" data-val="' + c.raw.total + '"><title>' + escapeHtml(c.raw.date) + ": ★ " + c.raw.total + "</title></circle>";
    }).join("");

    var firstLbl = points[0].date.slice(0, 7);
    var lastLbl = points[points.length - 1].date.slice(0, 7);
    var midLbl = points[Math.floor(points.length / 2)].date.slice(0, 7);

    box.innerHTML =
      '<svg viewBox="0 0 ' + W + " " + H + '" aria-hidden="true">' +
      '<defs><linearGradient id="mpStarGrad" x1="0" y1="0" x2="0" y2="1">' +
      '<stop offset="0%" stop-color="#e0a94a" stop-opacity="0.32"/><stop offset="100%" stop-color="#e0a94a" stop-opacity="0"/>' +
      "</linearGradient></defs>" +
      grid +
      '<path d="' + areaD + '" fill="url(#mpStarGrad)" />' +
      '<path d="' + lineD + '" fill="none" stroke="#e0a94a" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" />' +
      dots +
      '<text x="' + padL + '" y="' + (H - 8) + '" fill="#7c7c87" font-size="10" font-family="ui-monospace, monospace">' + escapeHtml(firstLbl) + "</text>" +
      '<text x="' + (padL + plotW / 2) + '" y="' + (H - 8) + '" text-anchor="middle" fill="#7c7c87" font-size="10" font-family="ui-monospace, monospace">' + escapeHtml(midLbl) + "</text>" +
      '<text x="' + (W - padR) + '" y="' + (H - 8) + '" text-anchor="end" fill="#7c7c87" font-size="10" font-family="ui-monospace, monospace">' + escapeHtml(lastLbl) + "</text>" +
      "</svg>";

    var last = points[points.length - 1];
    if (readout) readout.textContent = "★ " + fmtNum(last.total);

    box.querySelectorAll(".mp-chart-dot").forEach(function (dot) {
      function show() {
        if (readout) readout.textContent = dot.getAttribute("data-date").slice(5) + " · ★ " + dot.getAttribute("data-val");
      }
      function reset() {
        if (readout) readout.textContent = "★ " + fmtNum(last.total);
      }
      dot.addEventListener("mouseenter", show);
      dot.addEventListener("focus", show);
      dot.addEventListener("mouseleave", reset);
      dot.addEventListener("blur", reset);
    });
  }

  function renderDownloadChart(downloads) {
    var box = document.getElementById("chart-downloads");
    var readout = document.getElementById("chart-dl-readout");
    var splitEl = document.getElementById("platform-split");
    if (!box) return;
    var months = (downloads && downloads.byMonth) || [];
    if (!months.length) {
      box.innerHTML = '<div class="mp-chart-empty">' + escapeHtml(t("os.noData", "暂无下载数据")) + "</div>";
      return;
    }

    var W = 520, H = 168, padL = 38, padR = 12, padT = 22, padB = 28;
    var plotW = W - padL - padR;
    var plotH = H - padT - padB;
    var maxVal = Math.max.apply(null, months.map(function (m) { return m.downloads; }));
    var yMax = Math.max(10, Math.ceil(maxVal * 1.18));
    var slot = plotW / months.length;
    var barW = Math.min(48, slot * 0.56);

    var grid = [0, 0.5, 1].map(function (r) {
      var y = padT + plotH * (1 - r);
      return '<line x1="' + padL + '" y1="' + y.toFixed(1) + '" x2="' + (W - padR) + '" y2="' + y.toFixed(1) + '" stroke="rgba(255,255,255,0.06)" />' +
        '<text x="' + (padL - 8) + '" y="' + (y + 3.5).toFixed(1) + '" text-anchor="end" fill="#7c7c87" font-size="10" font-family="ui-monospace, monospace">' + Math.round(yMax * r) + "</text>";
    }).join("");

    var bars = months.map(function (m, i) {
      var bh = Math.max(3, (m.downloads / yMax) * plotH);
      var x = padL + i * slot + (slot - barW) / 2;
      var y = padT + plotH - bh;
      var isPeak = m.downloads === maxVal;
      var fill = isPeak ? "#e0a94a" : "rgba(224,169,74,0.48)";
      return '<g>' +
        '<rect class="mp-chart-bar" tabindex="0" x="' + x.toFixed(1) + '" y="' + y.toFixed(1) + '" width="' + barW.toFixed(1) + '" height="' + bh.toFixed(1) + '" rx="5" fill="' + fill + '" data-month="' + escapeHtml(m.month) + '" data-val="' + m.downloads + '" data-rel="' + m.releases + '"><title>' + escapeHtml(m.month) + ": " + fmtNum(m.downloads) + "</title></rect>" +
        '<text x="' + (x + barW / 2).toFixed(1) + '" y="' + (y - 6).toFixed(1) + '" text-anchor="middle" fill="#a1a1ac" font-size="10" font-family="ui-monospace, monospace">' + fmtNum(m.downloads) + "</text>" +
        '<text x="' + (x + barW / 2).toFixed(1) + '" y="' + (H - 8) + '" text-anchor="middle" fill="#7c7c87" font-size="10" font-family="ui-monospace, monospace">' + escapeHtml(m.month.slice(2)) + "</text>" +
        "</g>";
    }).join("");

    box.innerHTML = '<svg viewBox="0 0 ' + W + " " + H + '" aria-hidden="true">' + grid + bars + "</svg>";
    if (readout) readout.textContent = fmtNum(downloads.total);

    box.querySelectorAll(".mp-chart-bar").forEach(function (bar) {
      function show() {
        var relSuffix = lang() === "en" ? " rel" : " 版";
        if (readout) readout.textContent = bar.getAttribute("data-month") + " · " + fmtNum(Number(bar.getAttribute("data-val"))) + " (" + bar.getAttribute("data-rel") + relSuffix + ")";
      }
      function reset() {
        if (readout) readout.textContent = fmtNum(downloads.total);
      }
      bar.addEventListener("mouseenter", show);
      bar.addEventListener("focus", show);
      bar.addEventListener("mouseleave", reset);
      bar.addEventListener("blur", reset);
    });

    if (splitEl && downloads.byPlatform) {
      var order = [
        { key: "cli", label: "CLI", color: "#e0a94a" },
        { key: "windows", label: "Windows", color: "#3ec5a8" },
        { key: "linux", label: "Linux", color: "#9b7bf7" },
        { key: "macos", label: "macOS", color: "#f3c875" },
        { key: "android", label: "Android", color: "#ee7b68" },
        { key: "other", label: t("os.other", "扩展/其他"), color: "#686876" },
      ];
      var total = Math.max(1, downloads.total);
      var barHtml = order.filter(function (o) { return downloads.byPlatform[o.key] > 0; }).map(function (o) {
        var pct = (downloads.byPlatform[o.key] / total) * 100;
        return '<span class="mp-split-seg" style="width:' + pct.toFixed(2) + "%;background:" + o.color + '" title="' + escapeHtml(o.label) + ": " + downloads.byPlatform[o.key] + '"></span>';
      }).join("");
      var legendHtml = order.filter(function (o) { return downloads.byPlatform[o.key] > 0; }).map(function (o) {
        return '<span><i style="background:' + o.color + '"></i>' + escapeHtml(o.label) + " " + fmtNum(downloads.byPlatform[o.key]) + "</span>";
      }).join("");
      splitEl.innerHTML = '<div class="mp-split-bar">' + barHtml + '</div><div class="mp-split-legend">' + legendHtml + "</div>";
    }
  }

  function renderRecentChanges(items) {
    var list = document.getElementById("repo-recent-list");
    if (!list || !items || !items.length) return;
    list.innerHTML = items.map(function (item) {
      return '<li><a href="' + escapeHtml(item.url) + '" target="_blank" rel="noopener">' +
        '<span class="mp-repo-dot" aria-hidden="true"></span>' +
        '<span class="mp-repo-title">' + escapeHtml(item.title) + "</span>" +
        (item.tag ? '<span class="mp-repo-tag">' + escapeHtml(item.tag) + "</span>" : "") +
        '<span class="mp-repo-date">' + escapeHtml(fmtShortDate(item.date)) + "</span>" +
        "</a></li>";
    }).join("");
  }

  function applyStats(stats) {
    latestStats = stats;
    document.querySelectorAll("[data-star-count], [data-stat-stars]").forEach(function (el) {
      el.textContent = fmtNum(stats.stars);
    });
    document.querySelectorAll("[data-stat-forks]").forEach(function (el) {
      el.textContent = fmtNum(stats.forks);
    });
    document.querySelectorAll("[data-stat-downloads]").forEach(function (el) {
      el.textContent = fmtNum(stats.downloads && stats.downloads.total);
    });
    document.querySelectorAll("[data-stat-releases]").forEach(function (el) {
      el.textContent = fmtNum(stats.releasesCount);
    });
    document.querySelectorAll("[data-stat-npm]").forEach(function (el) {
      el.textContent = stats.npm && stats.npm.lastMonth != null ? fmtNum(stats.npm.lastMonth) : "—";
    });
    if (stats.latestDesktop && stats.latestDesktop.tag) {
      document.querySelectorAll("[data-release-version]").forEach(function (el) {
        el.textContent = stats.latestDesktop.tag;
      });
      var assets = stats.latestDesktop.assets || [];
      dlItems.forEach(function (a) {
        var key = a.getAttribute("data-asset-key");
        if (!key || !ASSET_MATCHERS[key]) return;
        var hit = assets.filter(function (x) { return ASSET_MATCHERS[key].test(x.name); })[0];
        if (hit && hit.url) a.href = hit.url;
      });
      osKeyPromise.then(function (key) {
        var target = key === "android"
          ? (stats.latestMobile && stats.latestMobile.asset ? stats.latestMobile.asset.url : "")
          : (dlItems.filter(function (a) { return a.getAttribute("data-asset-key") === key; })[0] || {}).href;
        if (target) {
          if (dlMain) dlMain.href = target;
          if (ctaDlMain) ctaDlMain.href = target;
        }
      });
    }
    if (stats.latestMobile && stats.latestMobile.asset) {
      var mobLink = dlMenu && dlMenu.querySelector("[data-mobile-asset]");
      var mobLabel = dlMenu && dlMenu.querySelector("[data-mobile-label]");
      if (mobLink) mobLink.href = stats.latestMobile.asset.url;
      if (mobLabel) mobLabel.textContent = stats.latestMobile.tag + " · .apk";
    }
    var updatedEl = document.getElementById("stats-updated");
    if (updatedEl && stats.generatedAt) {
      var dateStr = stats.generatedAt.slice(0, 10);
      updatedEl.textContent = (lang() === "en" ? "Snapshot " : "数据快照 ") + dateStr;
    }

    renderStarChart(stats.starHistory);
    renderDownloadChart(stats.downloads);
    renderRecentChanges(stats.recentChanges);
  }

  /* 尝试单次带缓存刷新最新 Star 数，避免触发 GitHub 匿名限流 */
  function refreshLiveStars() {
    try {
      var cached = JSON.parse(localStorage.getItem(STAR_CACHE_KEY) || "null");
      if (cached && Date.now() - cached.at < STAR_CACHE_TTL_MS && typeof cached.stars === "number") {
        document.querySelectorAll("[data-star-count], [data-stat-stars]").forEach(function (el) {
          el.textContent = fmtNum(cached.stars);
        });
        return;
      }
    } catch (e) {}
    fetch(REPO_API, { headers: { Accept: "application/vnd.github+json" } })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (data) {
        if (!data || typeof data.stargazers_count !== "number") return;
        document.querySelectorAll("[data-star-count], [data-stat-stars]").forEach(function (el) {
          el.textContent = fmtNum(data.stargazers_count);
        });
        try {
          localStorage.setItem(STAR_CACHE_KEY, JSON.stringify({ at: Date.now(), stars: data.stargazers_count }));
        } catch (e) {}
      })
      .catch(function () {});
  }

  fetch(STATS_URL)
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (stats) { if (stats) applyStats(stats); })
    .catch(function () {})
    .finally(refreshLiveStars);

  document.addEventListener("mp:lang", function () {
    renderMockSession();
    if (companionsData) renderPetParade();
    if (latestStats) {
      renderStarChart(latestStats.starHistory);
      renderDownloadChart(latestStats.downloads);
      var updatedEl = document.getElementById("stats-updated");
      if (updatedEl && latestStats.generatedAt) {
        updatedEl.textContent = (lang() === "en" ? "Snapshot " : "数据快照 ") + latestStats.generatedAt.slice(0, 10);
      }
    }
    if (dmBtn) {
      var lbl = dmBtn.querySelector(".mp-dm-open");
      if (lbl) lbl.textContent = dmBtn.getAttribute("aria-expanded") === "true" ? t("mock.bots.closeDm", "收起") : t("mock.bots.openDm", "展开");
    }
  });

  /* ---------- Scroll-spy ---------- */
  var navLinks = Array.prototype.slice.call(document.querySelectorAll(".mp-nav-link"));
  var linkById = {};
  navLinks.forEach(function (a) {
    var href = a.getAttribute("href") || "";
    if (href.charAt(0) === "#") linkById[href.slice(1)] = a;
  });
  var spySections = ["preview", "capabilities", "opensource", "faq"]
    .map(function (id) { return document.getElementById(id); })
    .filter(Boolean);

  if ("IntersectionObserver" in window && spySections.length) {
    var spy = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) {
        if (!e.isIntersecting) return;
        navLinks.forEach(function (a) { a.classList.remove("is-active"); });
        if (linkById[e.target.id]) linkById[e.target.id].classList.add("is-active");
      });
    }, { rootMargin: "-42% 0px -50% 0px", threshold: 0 });
    spySections.forEach(function (s) { spy.observe(s); });
  }

  /* ---------- FAQ 折叠 ---------- */
  var faqButtons = Array.prototype.slice.call(document.querySelectorAll(".mp-faq-q"));
  faqButtons.forEach(function (btn) {
    btn.addEventListener("click", function () {
      var expanded = btn.getAttribute("aria-expanded") === "true";
      faqButtons.forEach(function (b) {
        b.setAttribute("aria-expanded", "false");
        var p = document.getElementById(b.getAttribute("aria-controls"));
        if (p) p.setAttribute("aria-hidden", "true");
      });
      if (!expanded) {
        btn.setAttribute("aria-expanded", "true");
        var panel = document.getElementById(btn.getAttribute("aria-controls"));
        if (panel) panel.removeAttribute("aria-hidden");
      }
    });
  });

  /* ---------- 滚动揭示 ---------- */
  var revealEls = Array.prototype.slice.call(document.querySelectorAll(".mp-reveal"));
  if (reduceMotion || !("IntersectionObserver" in window)) {
    revealEls.forEach(function (el) { el.classList.add("is-in"); });
  } else {
    var ro = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) {
        if (e.isIntersecting) { e.target.classList.add("is-in"); ro.unobserve(e.target); }
      });
    }, { rootMargin: "0px 0px -10% 0px", threshold: 0.06 });
    revealEls.forEach(function (el) { ro.observe(el); });
  }
})();
