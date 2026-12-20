/* MusePi 官网交互引擎：开放式动态剧场、Hex 式安装卡、真实伙伴与开源统计。 */
(function () {
  var dict = window.MP_I18N || { zh: {}, en: {} };
  var currentLang = "zh";
  var reduceMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var STATS_URL = "./data/repo-stats.json";
  var COMPANIONS_URL = "./data/companions.json";
  var latestStats = null;
  var companionsData = null;

  try {
    var qs = new URLSearchParams(location.search).get("lang");
    var saved = localStorage.getItem("mp-lang");
    if (qs === "en" || qs === "zh") currentLang = qs;
    else if (saved === "en" || saved === "zh") currentLang = saved;
    else if (navigator.language && !/^zh/i.test(navigator.language)) currentLang = "en";
  } catch (_) {}

  function lang() { return currentLang; }
  function t(key, fallback) {
    var table = dict[currentLang] || dict.zh || {};
    return table[key] != null ? table[key] : (fallback != null ? fallback : key);
  }
  function escapeHtml(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function fmtNum(n) {
    var v = Number(n);
    return Number.isFinite(v) ? v.toLocaleString("en-US") : "—";
  }
  function fmtShortDate(iso) {
    if (!iso) return "";
    return String(iso).slice(5, 10);
  }

  /* ---------- 中央活体 MusePi 主角（同步 icon.png / BrandMark 几何） ---------- */
  function buildMascotSvg(faceMode) {
    var ORB_R = 114.27;
    var bR = 132, pR = 125.5, cR = 127.5, hR = 135.9;
    var bDeg = 19, bRad = bDeg * Math.PI / 180;
    var bx = (bR * Math.cos(bRad)).toFixed(2), by = (-bR * Math.sin(bRad)).toFixed(2);
    var px = (pR * Math.cos(bRad)).toFixed(2), py = (-pR * Math.sin(bRad)).toFixed(2);
    var cx_ = (cR * Math.cos(bRad)).toFixed(2), cy_ = (-cR * Math.sin(bRad)).toFixed(2);
    var hx1 = (hR * Math.cos(148 * Math.PI / 180)).toFixed(2), hy1 = (-hR * Math.sin(148 * Math.PI / 180)).toFixed(2);
    var hx2 = (hR * Math.cos(62 * Math.PI / 180)).toFixed(2), hy2 = (-hR * Math.sin(62 * Math.PI / 180)).toFixed(2);
    var cupX = 118.5, cupY = 5;
    var yx1 = -Number(bx) - 14.5 * Math.sin(bRad), yy1 = Number(by) + 14.5 * Math.cos(bRad);

    function yoke(side) {
      var d = side === -1 ? 1 : -1;
      return '<g transform="scale(' + d + ' 1)">' +
        '<path d="M ' + (yx1 + 4).toFixed(2) + " " + (yy1 - 3).toFixed(2) +
        " C " + (yx1 + 3.2).toFixed(2) + " " + (yy1 + 6).toFixed(2) + ", " + (-cupX - 1).toFixed(2) + " " + (cupY - 35).toFixed(2) + ", " + (-cupX + 0.5).toFixed(2) + " " + (cupY - 26).toFixed(2) +
        " L " + (-cupX - 11.6).toFixed(2) + " " + (cupY - 25).toFixed(2) +
        " C " + (-cupX - 11).toFixed(2) + " " + (cupY - 34).toFixed(2) + ", " + (yx1 - 4.8).toFixed(2) + " " + (yy1 + 4).toFixed(2) + ", " + (yx1 - 4.4).toFixed(2) + " " + (yy1 - 4).toFixed(2) + ' Z" fill="url(#mpHeroWear)" stroke="rgba(92,74,52,0.34)" stroke-width="1.25" stroke-linejoin="round"/>' +
        '<g transform="translate(' + (-Number(bx)).toFixed(2) + " " + by + ") rotate(" + bDeg + ')">' +
          '<rect x="-8.4" y="-3" width="16.8" height="14.2" rx="3.2" fill="url(#mpHeroWear)" stroke="rgba(92,74,52,0.36)" stroke-width="1.3"/>' +
          '<line x1="-8" y1="1.2" x2="8" y2="1.2" stroke="rgba(92,74,52,0.28)" stroke-width="1.1"/>' +
          '<rect x="-6.6" y="10.4" width="13.2" height="4.4" rx="1.6" fill="#dcd3c3" stroke="rgba(92,74,52,0.32)" stroke-width="1.1"/>' +
        "</g></g>";
    }
    function cup(side) {
      var d = side === -1 ? 1 : -1;
      return '<g transform="scale(' + d + ' 1)">' +
        '<path d="M -11.5 -27.5 C -18 -27, -21 -16.5, -21 0 C -21 16.5, -18 27, -11.5 27.5 Z" fill="url(#mpHeroPlate)" stroke="rgba(92,74,52,0.38)" stroke-width="1.2"/>' +
        '<path d="M 1.5 -34.5 C -7.5 -35, -14.8 -27.5, -15.6 0 C -14.8 27.5, -7.5 35, 1.5 34.5 C 4.2 22, 4.2 -22, 1.5 -34.5 Z" fill="url(#mpHeroWear)" stroke="rgba(92,74,52,0.36)" stroke-width="1.35"/>' +
        '<path d="M -10 -30 C -13.5 -23, -14.8 -12, -14.8 0 C -14.8 12, -13.5 23, -10 30" fill="none" stroke="rgba(92,74,52,0.28)" stroke-width="1.2" stroke-linecap="round"/>' +
        '<path d="M -3.5 -30.5 C -8.6 -27.5, -11.4 -18, -11.8 -4" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" opacity="0.72"/>' +
        '<path d="M 1.4 -33.6 C 3.8 -20, 3.8 20, 1.4 33.6" fill="none" stroke="rgba(78,60,38,0.42)" stroke-width="2.1" stroke-linecap="round"/>' +
        '<ellipse cx="6.2" cy="0" rx="8" ry="33.5" fill="url(#mpHeroPad)" stroke="rgba(92,74,52,0.3)" stroke-width="1.25"/>' +
        '<path d="M 4.5 -26 C 2 -18, 1.8 -8, 2.2 -1" fill="none" stroke="rgba(255,253,248,0.65)" stroke-width="1.8" stroke-linecap="round"/>' +
      "</g>";
    }

    var face = '<g class="mp-mascot-eyes" fill="#ffffff">' +
      '<rect x="74" y="82" width="26" height="58" rx="13"/>' +
      '<rect x="128" y="82" width="26" height="58" rx="13"/>' +
      "</g>" +
      '<path d="M94 166 Q114 182 134 166" fill="none" stroke="#ffffff" stroke-width="9" stroke-linecap="round"/>';
    if (faceMode === "pets" || faceMode === "happy") {
      face = '<g class="mp-mascot-eyes" fill="none" stroke="#ffffff" stroke-width="12" stroke-linecap="round">' +
        '<path d="M68 118 Q87 88 106 118"/>' +
        '<path d="M122 118 Q141 88 160 118"/>' +
        "</g>" +
        '<path d="M90 162 Q114 184 138 162" fill="none" stroke="#ffffff" stroke-width="9.5" stroke-linecap="round"/>';
    } else if (faceMode === "quote" || faceMode === "fork") {
      face = '<g class="mp-mascot-eyes" fill="#ffffff">' +
        '<rect x="70" y="84" width="26" height="54" rx="13"/>' +
        '<rect x="124" y="84" width="26" height="54" rx="13"/>' +
        "</g>" +
        '<path d="M92 164 Q112 178 130 166" fill="none" stroke="#ffffff" stroke-width="9" stroke-linecap="round"/>';
    } else if (faceMode === "squad" || faceMode === "sync") {
      face = '<g class="mp-mascot-eyes" fill="#ffffff">' +
        '<rect x="78" y="84" width="26" height="54" rx="13"/>' +
        '<rect x="132" y="84" width="26" height="54" rx="13"/>' +
        "</g>" +
        '<path d="M98 164 Q116 179 136 164" fill="none" stroke="#ffffff" stroke-width="9" stroke-linecap="round"/>';
    } else if (faceMode === "vault") {
      face = '<g class="mp-mascot-eyes" fill="#ffffff">' +
        '<rect x="74" y="88" width="26" height="48" rx="13"/>' +
        '<path d="M124 114 Q140 94 156 114" fill="none" stroke="#ffffff" stroke-width="11" stroke-linecap="round"/>' +
        "</g>" +
        '<path d="M95 164 Q114 178 133 164" fill="none" stroke="#ffffff" stroke-width="9" stroke-linecap="round"/>';
    }

    return '<svg viewBox="0 0 293 289" aria-hidden="true">' +
      "<defs>" +
        '<radialGradient id="mpHeroShell" cx="0.34" cy="0.26" r="0.92">' +
          '<stop offset="0" stop-color="#f8e3ae"/>' +
          '<stop offset="0.5" stop-color="#dfa744"/>' +
          '<stop offset="1" stop-color="#764d14"/>' +
        "</radialGradient>" +
        '<linearGradient id="mpHeroWear" x1="0" y1="0" x2="0" y2="1">' +
          '<stop offset="0" stop-color="#fffdf9"/><stop offset="0.52" stop-color="#ebe3d6"/><stop offset="1" stop-color="#c3b8a6"/>' +
        "</linearGradient>" +
        '<linearGradient id="mpHeroPlate" x1="0" y1="0" x2="0" y2="1">' +
          '<stop offset="0" stop-color="#fffdf9"/><stop offset="0.65" stop-color="#e6ddd0"/><stop offset="1" stop-color="#c6bba8"/>' +
        "</linearGradient>" +
        '<linearGradient id="mpHeroPad" x1="0" y1="0" x2="0" y2="1">' +
          '<stop offset="0" stop-color="#ece5d9"/><stop offset="0.5" stop-color="#d8cebe"/><stop offset="1" stop-color="#a59a88"/>' +
        "</linearGradient>" +
        '<radialGradient id="mpHeroSh" cx="0.5" cy="0.5" r="0.5">' +
          '<stop offset="0" stop-color="rgba(48,30,8,0.46)"/><stop offset="1" stop-color="rgba(48,30,8,0)"/>' +
        "</radialGradient>" +
      "</defs>" +
      '<g transform="translate(32 36)">' +
        '<circle cx="114.27" cy="114.27" r="114.27" fill="url(#mpHeroShell)"/>' +
        '<ellipse cx="80" cy="57" rx="31" ry="14" transform="rotate(-22 80 57)" fill="rgba(255,250,234,0.24)"/>' +
        face +
        '<g transform="translate(114.27 114.27)">' +
          '<ellipse cx="' + (-ORB_R + 6).toFixed(2) + '" cy="' + (cupY + 2) + '" rx="12" ry="34" transform="rotate(-5 ' + (-ORB_R + 6).toFixed(2) + " " + (cupY + 2) + ')" fill="url(#mpHeroSh)"/>' +
          '<ellipse cx="' + (ORB_R - 6).toFixed(2) + '" cy="' + (cupY + 2) + '" rx="12" ry="34" transform="rotate(5 ' + (ORB_R - 6).toFixed(2) + " " + (cupY + 2) + ')" fill="url(#mpHeroSh)"/>' +
          '<path d="M ' + (-Number(bx)).toFixed(2) + " " + by + " A " + bR + " " + bR + " 0 0 1 " + bx + " " + by + '" fill="none" stroke="rgba(92,74,52,0.36)" stroke-width="16.4" stroke-linecap="butt"/>' +
          '<path d="M ' + (-Number(bx)).toFixed(2) + " " + by + " A " + bR + " " + bR + " 0 0 1 " + bx + " " + by + '" fill="none" stroke="url(#mpHeroWear)" stroke-width="13.8" stroke-linecap="butt"/>' +
          '<path d="M ' + (-Number(px)).toFixed(2) + " " + py + " A " + pR + " " + pR + " 0 0 1 " + px + " " + py + '" fill="none" stroke="#aba08f" stroke-width="4.2" stroke-linecap="butt"/>' +
          '<path d="M ' + (-Number(cx_)).toFixed(2) + " " + cy_ + " A " + cR + " " + cR + " 0 0 1 " + cx_ + " " + cy_ + '" fill="none" stroke="rgba(80,64,44,0.32)" stroke-width="1" stroke-linecap="round"/>' +
          '<path d="M ' + hx1 + " " + hy1 + " A " + hR + " " + hR + " 0 0 1 " + hx2 + " " + hy2 + '" fill="none" stroke="rgba(255,255,255,0.88)" stroke-width="2.6" stroke-linecap="round"/>' +
          yoke(-1) + yoke(1) +
          '<g transform="translate(' + (-cupX) + " " + cupY + ') rotate(-5)">' + cup(-1) + "</g>" +
          '<g transform="translate(' + cupX + " " + cupY + ') rotate(5)">' + cup(1) + "</g>" +
        "</g>" +
      "</g>" +
    "</svg>";
  }

  /* ---------- 首屏 6 场景动态剧场控制器 ---------- */
  var SCENES = ["fork", "squad", "quote", "sync", "vault", "pets"];
  var SPARK_TARGETS = {
    fork: [[-190, -70], [200, -70]],
    squad: [[-195, -65], [195, -65]],
    quote: [[-190, -70], [195, -70]],
    sync: [[-195, -70], [195, -70]],
    vault: [[-190, -70], [190, 75]],
    pets: [[0, -100]],
  };
  var sceneIdx = 0;
  var playing = !reduceMotion;
  var sceneTimer = 0;
  var theatre = document.getElementById("mp-theatre");
  var mascotBody = document.getElementById("mp-mascot-body");
  var mascotBtn = document.getElementById("mp-mascot-btn");
  var sparkEl = document.getElementById("mp-spark-fly");
  var playBtn = document.getElementById("mp-play-toggle");
  var sceneBtns = Array.prototype.slice.call(document.querySelectorAll("[data-scene-btn]"));
  var sceneLayers = Array.prototype.slice.call(document.querySelectorAll("[data-layer]"));

  function fireSpark(scene) {
    if (!sparkEl || reduceMotion) return;
    var pair = (SPARK_TARGETS[scene] || [[-180, -70]])[0];
    sparkEl.style.setProperty("--sx", pair[0] + "px");
    sparkEl.style.setProperty("--sy", pair[1] + "px");
    sparkEl.classList.remove("is-fire");
    void sparkEl.offsetWidth;
    sparkEl.classList.add("is-fire");
  }

  function showScene(name, manual) {
    var idx = SCENES.indexOf(name);
    if (idx < 0) idx = 0;
    sceneIdx = idx;
    var active = SCENES[idx];
    if (theatre) theatre.setAttribute("data-scene", active);
    if (mascotBody) mascotBody.innerHTML = buildMascotSvg(active);

    sceneLayers.forEach(function (layer) {
      var on = layer.getAttribute("data-layer") === active;
      layer.classList.toggle("is-active", on);
      layer.setAttribute("aria-hidden", on ? "false" : "true");
    });
    sceneBtns.forEach(function (btn) {
      var on = btn.getAttribute("data-scene-btn") === active;
      btn.classList.toggle("is-active", on);
      btn.setAttribute("aria-selected", on ? "true" : "false");
      var bar = btn.querySelector("i");
      if (bar && on) {
        bar.style.animation = "none";
        void bar.offsetWidth;
        bar.style.animation = "";
      }
    });
    fireSpark(active);
    if (manual) scheduleNext();
  }

  function scheduleNext() {
    if (sceneTimer) window.clearTimeout(sceneTimer);
    if (!playing) return;
    sceneTimer = window.setTimeout(function () {
      if (!document.hidden && playing) {
        showScene(SCENES[(sceneIdx + 1) % SCENES.length], false);
      }
      scheduleNext();
    }, 4600);
  }

  function setPlaying(next) {
    playing = Boolean(next);
    if (theatre) theatre.setAttribute("data-playing", playing ? "true" : "false");
    if (playBtn) playBtn.setAttribute("aria-pressed", playing ? "false" : "true");
    scheduleNext();
  }

  sceneBtns.forEach(function (btn) {
    btn.addEventListener("click", function () {
      showScene(btn.getAttribute("data-scene-btn"), true);
    });
  });

  if (mascotBtn) {
    mascotBtn.addEventListener("click", function () {
      mascotBtn.classList.remove("is-hop", "is-burst");
      void mascotBtn.offsetWidth;
      mascotBtn.classList.add("is-hop", "is-burst");
      showScene(SCENES[(sceneIdx + 1) % SCENES.length], true);
      window.setTimeout(function () {
        mascotBtn.classList.remove("is-hop", "is-burst");
      }, 650);
    });
  }
  if (playBtn) {
    playBtn.addEventListener("click", function () { setPlaying(!playing); });
  }
  showScene("fork", false);
  setPlaying(!reduceMotion);

  /* ---------- Hex 式分平台安装卡 ---------- */
  var OS_CFG = {
    mac: {
      zh: ["下载 macOS 桌面版", "Apple Silicon · .dmg"],
      en: ["Download for macOS", "Apple Silicon · .dmg"],
      cmd: "curl -fsSL https://raw.githubusercontent.com/MuseLinn/MusePi/main/scripts/install.sh | sh",
      assetKey: "mac-arm64",
    },
    win: {
      zh: ["下载 Windows 安装包", "x64 · .exe（支持 ARM64）"],
      en: ["Download for Windows", "x64 · .exe (ARM64 available)"],
      cmd: "irm https://raw.githubusercontent.com/MuseLinn/MusePi/main/scripts/install.ps1 | iex",
      assetKey: "win-x64",
    },
    linux: {
      zh: ["下载 Linux 桌面版", "x64 · .AppImage"],
      en: ["Download for Linux", "x64 · .AppImage"],
      cmd: "curl -fsSL https://raw.githubusercontent.com/MuseLinn/MusePi/main/scripts/install.sh | sh",
      assetKey: "linux-appimage",
    },
    android: {
      zh: ["下载 Android 测试版", "arm64 · .apk"],
      en: ["Download Android Beta", "arm64 · .apk"],
      cmd: "MusePi Android pairs over LAN QR with your desktop daemon (E2EE)",
      assetKey: "android",
    },
    cli: {
      zh: ["终端 TUI / CLI", "npm 全局安装 · 免桌面依赖"],
      en: ["Terminal TUI / CLI", "Global npm install"],
      cmd: "npm install -g @musepi/pi-coding-agent",
      assetKey: "mac-arm64",
    },
  };
  var ASSET_MATCHERS = {
    "mac-arm64": /-arm64\.dmg$/i,
    "win-x64": /MusePi-[\d.]+-setup\.exe$/i,
    "linux-appimage": /-x86_64\.AppImage$/i,
  };
  var activeOs = "mac";
  var osTabs = Array.prototype.slice.call(document.querySelectorAll("[data-os]"));
  var osThumb = document.getElementById("mp-os-thumb");
  var instTitle = document.getElementById("install-dl-title");
  var instDesc = document.getElementById("install-dl-desc");
  var instCmd = document.getElementById("install-cmd");
  var dlMain = document.getElementById("dl-main");

  function positionOsThumb(tab) {
    if (!osThumb || !tab) return;
    osThumb.style.width = tab.offsetWidth + "px";
    osThumb.style.transform = "translateX(" + (tab.offsetLeft - 3) + "px)";
  }

  function resolveAssetUrl(osKey) {
    var fallback = "https://github.com/MuseLinn/MusePi/releases/latest";
    if (!latestStats) return fallback;
    if (osKey === "android") {
      return (latestStats.latestMobile && latestStats.latestMobile.asset && latestStats.latestMobile.asset.url) ||
        "https://github.com/MuseLinn/MusePi/releases/tag/mobile-v0.8.2";
    }
    var assets = (latestStats.latestDesktop && latestStats.latestDesktop.assets) || [];
    var re = ASSET_MATCHERS[OS_CFG[osKey].assetKey];
    var hit = re ? assets.filter(function (a) { return re.test(a.name); })[0] : null;
    return (hit && hit.url) || fallback;
  }

  function selectOs(key) {
    if (!OS_CFG[key]) key = "mac";
    activeOs = key;
    var cfg = OS_CFG[key];
    var pair = lang() === "en" ? cfg.en : cfg.zh;
    if (instTitle) instTitle.textContent = pair[0];
    if (instDesc) {
      instDesc.textContent = key === "android" && latestStats && latestStats.latestMobile
        ? latestStats.latestMobile.tag + " · .apk"
        : pair[1];
    }
    if (instCmd) {
      instCmd.textContent = key === "android" && lang() === "zh"
        ? "局域网扫码连接桌面后台，全程端到端加密"
        : cfg.cmd;
    }
    if (dlMain) dlMain.href = resolveAssetUrl(key);
    var activeTab = null;
    osTabs.forEach(function (btn) {
      var on = btn.getAttribute("data-os") === key;
      btn.classList.toggle("is-active", on);
      btn.setAttribute("aria-selected", on ? "true" : "false");
      if (on) activeTab = btn;
    });
    positionOsThumb(activeTab);
  }

  osTabs.forEach(function (btn) {
    btn.addEventListener("click", function () { selectOs(btn.getAttribute("data-os")); });
  });
  window.addEventListener("resize", function () {
    positionOsThumb(osTabs.filter(function (b) { return b.getAttribute("data-os") === activeOs; })[0]);
  });

  var ua = navigator.userAgent || "";
  var detectedOs = /Android/i.test(ua) ? "android" : /Windows/i.test(ua) ? "win" : /Linux|x11/i.test(ua) ? "linux" : "mac";
  selectOs(detectedOs);

  /* ---------- 复制按钮 ---------- */
  function copyText(text, btn) {
    function markDone() {
      btn.classList.add("is-done");
      var orig = btn.textContent;
      if (btn.id === "copy-email-btn") btn.textContent = t("plan.copied", "已复制");
      window.setTimeout(function () {
        btn.classList.remove("is-done");
        if (btn.id === "copy-email-btn") btn.textContent = orig;
      }, 1500);
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(markDone).catch(markDone);
    } else {
      markDone();
    }
  }
  var copyCmdBtn = document.getElementById("install-copy-btn");
  if (copyCmdBtn) {
    copyCmdBtn.addEventListener("click", function () {
      if (instCmd) copyText(instCmd.textContent, copyCmdBtn);
    });
  }
  var copyEmailBtn = document.getElementById("copy-email-btn");
  if (copyEmailBtn) {
    copyEmailBtn.addEventListener("click", function () {
      copyText(copyEmailBtn.getAttribute("data-copy-email") || "universe_yuan@icloud.com", copyEmailBtn);
    });
  }

  /* ---------- 真实伙伴渲染（雪碧图 + 像素精灵 + 升级版矢量球体） ---------- */
  var SPRITE_MUSEPI = {
    kind: "sprite",
    key: "sprite:musepi",
    id: "sprite:musepi",
    data: {
      nameZh: "MusePi",
      nameEn: "MusePi",
      tagZh: "全新重绘品牌雪碧图 · 四态帧动画",
      tagEn: "Redesigned brand spritesheet · 4-state animation",
    },
  };
  var petState = "idle";
  var selectedCompanionKey = "sprite:musepi";
  var petParade = document.getElementById("pet-parade");
  var petStage = document.getElementById("pet-stage");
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
      var hbId = gid + "-hb", cupId = gid + "-cup", plateId = gid + "-plate", padId = gid + "-pad", shId = gid + "-sh";
      var ORB_R = 114.27, k = (33.5 / ORB_R).toFixed(4);
      var bR = 132, pR = 125.5, cR = 127.5, hR = 135.9, bDeg = 19, bRad = bDeg * Math.PI / 180;
      var bx = (bR * Math.cos(bRad)).toFixed(2), by = (-bR * Math.sin(bRad)).toFixed(2);
      var px = (pR * Math.cos(bRad)).toFixed(2), py = (-pR * Math.sin(bRad)).toFixed(2);
      var cx_ = (cR * Math.cos(bRad)).toFixed(2), cy_ = (-cR * Math.sin(bRad)).toFixed(2);
      var hx1 = (hR * Math.cos(148 * Math.PI / 180)).toFixed(2), hy1 = (-hR * Math.sin(148 * Math.PI / 180)).toFixed(2);
      var hx2 = (hR * Math.cos(62 * Math.PI / 180)).toFixed(2), hy2 = (-hR * Math.sin(62 * Math.PI / 180)).toFixed(2);
      var cupX = 118.5, cupY = 5, yx1 = -Number(bx) - 14.5 * Math.sin(bRad), yy1 = Number(by) + 14.5 * Math.cos(bRad);
      function yk(side) {
        var d = side === -1 ? 1 : -1;
        return '<g transform="scale(' + d + ' 1)"><path d="M ' + (yx1 + 4).toFixed(2) + " " + (yy1 - 3).toFixed(2) + " C " + (yx1 + 3.2).toFixed(2) + " " + (yy1 + 6).toFixed(2) + ", " + (-cupX - 1).toFixed(2) + " " + (cupY - 35).toFixed(2) + ", " + (-cupX + 0.5).toFixed(2) + " " + (cupY - 26).toFixed(2) + " L " + (-cupX - 11.6).toFixed(2) + " " + (cupY - 25).toFixed(2) + " C " + (-cupX - 11).toFixed(2) + " " + (cupY - 34).toFixed(2) + ", " + (yx1 - 4.8).toFixed(2) + " " + (yy1 + 4).toFixed(2) + ", " + (yx1 - 4.4).toFixed(2) + " " + (yy1 - 4).toFixed(2) + ' Z" fill="url(#' + cupId + ')" stroke="rgba(92,74,52,0.34)" stroke-width="1.25" stroke-linejoin="round"/><g transform="translate(' + (-Number(bx)).toFixed(2) + " " + by + ") rotate(" + bDeg + ')"><rect x="-8.4" y="-3" width="16.8" height="14.2" rx="3.2" fill="url(#' + hbId + ')" stroke="rgba(92,74,52,0.36)" stroke-width="1.3"/><line x1="-8" y1="1.2" x2="8" y2="1.2" stroke="rgba(92,74,52,0.28)" stroke-width="1.1"/><rect x="-6.6" y="10.4" width="13.2" height="4.4" rx="1.6" fill="#dcd3c3" stroke="rgba(92,74,52,0.32)" stroke-width="1.1"/></g></g>';
      }
      function cp(side) {
        var d = side === -1 ? 1 : -1;
        return '<g transform="scale(' + d + ' 1)"><path d="M -11.5 -27.5 C -18 -27, -21 -16.5, -21 0 C -21 16.5, -18 27, -11.5 27.5 Z" fill="url(#' + plateId + ')" stroke="rgba(92,74,52,0.38)" stroke-width="1.2"/><path d="M 1.5 -34.5 C -7.5 -35, -14.8 -27.5, -15.6 0 C -14.8 27.5, -7.5 35, 1.5 34.5 C 4.2 22, 4.2 -22, 1.5 -34.5 Z" fill="url(#' + cupId + ')" stroke="rgba(92,74,52,0.36)" stroke-width="1.35"/><path d="M -10 -30 C -13.5 -23, -14.8 -12, -14.8 0 C -14.8 12, -13.5 23, -10 30" fill="none" stroke="rgba(92,74,52,0.28)" stroke-width="1.2" stroke-linecap="round"/><path d="M -3.5 -30.5 C -8.6 -27.5, -11.4 -18, -11.8 -4" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" opacity="0.72"/><path d="M 1.4 -33.6 C 3.8 -20, 3.8 20, 1.4 33.6" fill="none" stroke="rgba(78,60,38,0.42)" stroke-width="2.1" stroke-linecap="round"/><ellipse cx="6.2" cy="0" rx="8" ry="33.5" fill="url(#' + padId + ')" stroke="rgba(92,74,52,0.3)" stroke-width="1.25"/></g>';
      }
      return '<svg class="mp-pet-svg mp-pet-svg--vector" viewBox="0 0 100 100" aria-hidden="true"><defs>' +
        '<radialGradient id="' + gid + '" cx="38%" cy="32%" r="68%"><stop offset="0%" stop-color="#f8e3ae"/><stop offset="46%" stop-color="#dfa744"/><stop offset="100%" stop-color="#764d14"/></radialGradient>' +
        '<linearGradient id="' + hbId + '" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fffdf9"/><stop offset="0.52" stop-color="#ebe3d6"/><stop offset="1" stop-color="#c3b8a6"/></linearGradient>' +
        '<linearGradient id="' + cupId + '" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#faf6ee"/><stop offset="0.5" stop-color="#e3daca"/><stop offset="1" stop-color="#b4a895"/></linearGradient>' +
        '<linearGradient id="' + plateId + '" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fffdf9"/><stop offset="0.65" stop-color="#e6ddd0"/><stop offset="1" stop-color="#c6bba8"/></linearGradient>' +
        '<linearGradient id="' + padId + '" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ece5d9"/><stop offset="0.5" stop-color="#d8cebe"/><stop offset="1" stop-color="#a59a88"/></linearGradient>' +
        '<radialGradient id="' + shId + '" cx="0.5" cy="0.5" r="0.5"><stop offset="0" stop-color="rgba(48,30,8,0.46)"/><stop offset="1" stop-color="rgba(48,30,8,0)"/></radialGradient>' +
      '</defs><circle cx="50" cy="56" r="33.5" fill="url(#' + gid + ')" stroke="rgba(105,68,18,0.3)" stroke-width="0.8"/>' +
      '<ellipse cx="38" cy="34" rx="10.5" ry="5" transform="rotate(-24 38 34)" fill="rgba(255,250,234,0.28)"/>' +
      '<g transform="translate(50 56) scale(' + k + ')"><ellipse cx="' + (-ORB_R + 6).toFixed(2) + '" cy="' + (cupY + 2) + '" rx="12" ry="34" transform="rotate(-5 ' + (-ORB_R + 6).toFixed(2) + " " + (cupY + 2) + ')" fill="url(#' + shId + ')"/><ellipse cx="' + (ORB_R - 6).toFixed(2) + '" cy="' + (cupY + 2) + '" rx="12" ry="34" transform="rotate(5 ' + (ORB_R - 6).toFixed(2) + " " + (cupY + 2) + ')" fill="url(#' + shId + ')"/>' +
      '<path d="M ' + (-Number(bx)).toFixed(2) + " " + by + " A " + bR + " " + bR + " 0 0 1 " + bx + " " + by + '" fill="none" stroke="rgba(92,74,52,0.36)" stroke-width="16.4"/>' +
      '<path d="M ' + (-Number(bx)).toFixed(2) + " " + by + " A " + bR + " " + bR + " 0 0 1 " + bx + " " + by + '" fill="none" stroke="url(#' + hbId + ')" stroke-width="13.8"/>' +
      '<path d="M ' + (-Number(px)).toFixed(2) + " " + py + " A " + pR + " " + pR + " 0 0 1 " + px + " " + py + '" fill="none" stroke="#aba08f" stroke-width="4.2"/>' +
      '<path d="M ' + (-Number(cx_)).toFixed(2) + " " + cy_ + " A " + cR + " " + cR + " 0 0 1 " + cx_ + " " + cy_ + '" fill="none" stroke="rgba(80,64,44,0.32)" stroke-width="1" stroke-linecap="round"/>' +
      '<path d="M ' + hx1 + " " + hy1 + " A " + hR + " " + hR + " 0 0 1 " + hx2 + " " + hy2 + '" fill="none" stroke="rgba(255,255,255,0.88)" stroke-width="2.6" stroke-linecap="round"/>' +
      yk(-1) + yk(1) + '<g transform="translate(' + (-cupX) + " " + cupY + ') rotate(-5)">' + cp(-1) + '</g><g transform="translate(' + cupX + " " + cupY + ') rotate(5)">' + cp(1) + "</g></g>" + face + "</svg>";
    }
    return '<svg class="mp-pet-svg mp-pet-svg--vector" viewBox="0 0 100 100" aria-hidden="true">' +
      '<defs><radialGradient id="' + gid + '" cx="38%" cy="28%" r="68%">' +
      '<stop offset="0%" stop-color="' + escapeHtml(c[0]) + '"/><stop offset="56%" stop-color="' + escapeHtml(c[1]) + '"/><stop offset="100%" stop-color="' + escapeHtml(c[2]) + '"/></radialGradient></defs>' +
      '<path d="' + bodyDef.path + '" fill="url(#' + gid + ')"/>' + face +
      '<ellipse cx="38" cy="28" rx="9" ry="4" transform="rotate(-24 38 28)" fill="rgba(255,255,255,0.28)"/></svg>';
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

  function updateReadout(item) {
    if (!item) return;
    var isEn = lang() === "en";
    var nameEl = document.getElementById("pet-readout-name");
    var idEl = document.getElementById("pet-readout-id");
    var descEl = document.getElementById("pet-readout-desc");
    if (nameEl) nameEl.textContent = isEn ? item.data.nameEn : item.data.nameZh;
    if (idEl) idEl.textContent = item.id;
    if (descEl) descEl.textContent = isEn ? item.data.tagEn : item.data.tagZh;
  }

  function hydrateCompanionSlots() {
    if (!companionsData) return;
    document.querySelectorAll("[data-companion-slot]").forEach(function (el) {
      var item = findCompanion(el.getAttribute("data-companion-slot"));
      if (!item) return;
      el.innerHTML = item.kind === "pixel" ? renderPixelSvg(item.data, "happy") : renderVectorSvg(item.data, "idle");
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
      var dur = petState === "idle" ? (2.8 + (idx % 4) * 0.35).toFixed(2) + "s" : (0.76 + (idx % 3) * 0.1).toFixed(2) + "s";
      var art = item.kind === "sprite"
        ? '<span class="mp-pet-sheet" aria-hidden="true"></span>'
        : item.kind === "pixel"
          ? renderPixelSvg(item.data, petState)
          : renderVectorSvg(item.data, petState);
      var note = item.kind === "sprite" ? "" : '<span class="mp-pet-note" aria-hidden="true">♪</span><span class="mp-pet-zzz" aria-hidden="true">zZ</span>';
      return '<button class="mp-pet-actor' + (item.key === selectedCompanionKey ? " is-selected" : "") + '" type="button" data-actor-key="' + escapeHtml(item.key) + '" style="--delay:' + delay + ";--dur:" + dur + '">' +
        '<span class="mp-pet-shadow" aria-hidden="true"></span>' +
        '<span class="mp-pet-sprite-wrap">' + note + art + "</span>" +
        '<span class="mp-pet-name">' + escapeHtml(name) + "</span></button>";
    }).join("");

    petParade.querySelectorAll("[data-actor-key]").forEach(function (btn) {
      function select(hop) {
        selectedCompanionKey = btn.getAttribute("data-actor-key");
        petParade.querySelectorAll("[data-actor-key]").forEach(function (b) { b.classList.toggle("is-selected", b === btn); });
        updateReadout(findCompanion(selectedCompanionKey));
        if (hop && !reduceMotion) {
          btn.classList.remove("is-hop");
          void btn.offsetWidth;
          btn.classList.add("is-hop");
          window.setTimeout(function () { btn.classList.remove("is-hop"); }, 320);
        }
      }
      btn.addEventListener("mouseenter", function () { select(false); });
      btn.addEventListener("click", function () { select(true); });
    });
    updateReadout(findCompanion(selectedCompanionKey) || roster[0]);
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

  /* ---------- 开源数据趋势图 ---------- */
  function renderStarChart(points) {
    var box = document.getElementById("chart-stars");
    var readout = document.getElementById("chart-star-readout");
    if (!box) return;
    if (!points || points.length < 2) {
      box.innerHTML = '<div class="mp-chart-empty">' + escapeHtml(t("os.noData", "暂无数据")) + "</div>";
      return;
    }
    var W = 520, H = 156, padL = 32, padR = 16, padT = 16, padB = 26;
    var plotW = W - padL - padR, plotH = H - padT - padB;
    var maxVal = Math.max.apply(null, points.map(function (p) { return p.total; }));
    var yMax = Math.max(5, Math.ceil(maxVal * 1.15));
    var tMin = Date.parse(points[0].date);
    var tMax = Math.max(tMin + 86400000, Date.parse(points[points.length - 1].date));
    function sx(d) { return padL + ((Date.parse(d) - tMin) / (tMax - tMin)) * plotW; }
    function sy(v) { return padT + plotH - (v / yMax) * plotH; }
    var coords = points.map(function (p) { return { x: sx(p.date), y: sy(p.total), raw: p }; });
    var lineD = coords.map(function (c, i) { return (i ? "L" : "M") + c.x.toFixed(1) + " " + c.y.toFixed(1); }).join(" ");
    var areaD = lineD + " L" + coords[coords.length - 1].x.toFixed(1) + " " + (padT + plotH) + " L" + coords[0].x.toFixed(1) + " " + (padT + plotH) + " Z";
    var grid = [0, 0.5, 1].map(function (r) {
      var y = padT + plotH * (1 - r);
      return '<line x1="' + padL + '" y1="' + y.toFixed(1) + '" x2="' + (W - padR) + '" y2="' + y.toFixed(1) + '" stroke="rgba(255,255,255,0.06)"/>' +
        '<text x="' + (padL - 8) + '" y="' + (y + 3.5).toFixed(1) + '" text-anchor="end" fill="#6c6c77" font-size="10" font-family="ui-monospace, monospace">' + Math.round(yMax * r) + "</text>";
    }).join("");
    var dots = coords.map(function (c) {
      return '<circle class="mp-chart-dot" tabindex="0" cx="' + c.x.toFixed(1) + '" cy="' + c.y.toFixed(1) + '" r="3.4" fill="#e0a94a" data-date="' + escapeHtml(c.raw.date) + '" data-val="' + c.raw.total + '"><title>' + escapeHtml(c.raw.date) + ": ★ " + c.raw.total + "</title></circle>";
    }).join("");
    box.innerHTML = '<svg viewBox="0 0 ' + W + " " + H + '" aria-hidden="true">' +
      '<defs><linearGradient id="mpStarGrad" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#e0a94a" stop-opacity="0.3"/><stop offset="100%" stop-color="#e0a94a" stop-opacity="0"/></linearGradient></defs>' +
      grid + '<path d="' + areaD + '" fill="url(#mpStarGrad)"/>' +
      '<path class="mp-chart-line" d="' + lineD + '" fill="none" stroke="#e0a94a" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round"/>' +
      dots +
      '<text x="' + padL + '" y="' + (H - 8) + '" fill="#6c6c77" font-size="10" font-family="ui-monospace, monospace">' + escapeHtml(points[0].date.slice(0, 7)) + "</text>" +
      '<text x="' + (W - padR) + '" y="' + (H - 8) + '" text-anchor="end" fill="#6c6c77" font-size="10" font-family="ui-monospace, monospace">' + escapeHtml(points[points.length - 1].date.slice(0, 7)) + "</text></svg>";
    var last = points[points.length - 1];
    if (readout) readout.textContent = "★ " + fmtNum(last.total);
    box.querySelectorAll(".mp-chart-dot").forEach(function (dot) {
      function show() { if (readout) readout.textContent = dot.getAttribute("data-date").slice(5) + " · ★ " + dot.getAttribute("data-val"); }
      function reset() { if (readout) readout.textContent = "★ " + fmtNum(last.total); }
      dot.addEventListener("mouseenter", show); dot.addEventListener("focus", show);
      dot.addEventListener("mouseleave", reset); dot.addEventListener("blur", reset);
    });
  }

  function renderDownloadChart(downloads) {
    var box = document.getElementById("chart-downloads");
    var readout = document.getElementById("chart-dl-readout");
    var splitEl = document.getElementById("platform-split");
    if (!box) return;
    var months = (downloads && downloads.byMonth) || [];
    if (!months.length) {
      box.innerHTML = '<div class="mp-chart-empty">' + escapeHtml(t("os.noData", "暂无数据")) + "</div>";
      return;
    }
    var W = 520, H = 156, padL = 38, padR = 12, padT = 20, padB = 26;
    var plotW = W - padL - padR, plotH = H - padT - padB;
    var maxVal = Math.max.apply(null, months.map(function (m) { return m.downloads; }));
    var yMax = Math.max(10, Math.ceil(maxVal * 1.18));
    var slot = plotW / months.length, barW = Math.min(48, slot * 0.56);
    var grid = [0, 0.5, 1].map(function (r) {
      var y = padT + plotH * (1 - r);
      return '<line x1="' + padL + '" y1="' + y.toFixed(1) + '" x2="' + (W - padR) + '" y2="' + y.toFixed(1) + '" stroke="rgba(255,255,255,0.06)"/>' +
        '<text x="' + (padL - 8) + '" y="' + (y + 3.5).toFixed(1) + '" text-anchor="end" fill="#6c6c77" font-size="10" font-family="ui-monospace, monospace">' + Math.round(yMax * r) + "</text>";
    }).join("");
    var bars = months.map(function (m, i) {
      var bh = Math.max(3, (m.downloads / yMax) * plotH);
      var x = padL + i * slot + (slot - barW) / 2;
      var y = padT + plotH - bh;
      var fill = m.downloads === maxVal ? "#e0a94a" : "rgba(224,169,74,0.45)";
      return "<g><rect class=\"mp-chart-bar\" tabindex=\"0\" x=\"" + x.toFixed(1) + "\" y=\"" + y.toFixed(1) + "\" width=\"" + barW.toFixed(1) + "\" height=\"" + bh.toFixed(1) + "\" rx=\"5\" fill=\"" + fill + "\" data-month=\"" + escapeHtml(m.month) + "\" data-val=\"" + m.downloads + "\" data-rel=\"" + m.releases + "\"><title>" + escapeHtml(m.month) + ": " + fmtNum(m.downloads) + "</title></rect>" +
        '<text x="' + (x + barW / 2).toFixed(1) + '" y="' + (y - 6).toFixed(1) + '" text-anchor="middle" fill="#9b9ba6" font-size="10" font-family="ui-monospace, monospace">' + fmtNum(m.downloads) + "</text>" +
        '<text x="' + (x + barW / 2).toFixed(1) + '" y="' + (H - 8) + '" text-anchor="middle" fill="#6c6c77" font-size="10" font-family="ui-monospace, monospace">' + escapeHtml(m.month.slice(2)) + "</text></g>";
    }).join("");
    box.innerHTML = '<svg viewBox="0 0 ' + W + " " + H + '" aria-hidden="true">' + grid + bars + "</svg>";
    if (readout) readout.textContent = fmtNum(downloads.total);
    box.querySelectorAll(".mp-chart-bar").forEach(function (bar) {
      function show() {
        var relSuffix = lang() === "en" ? " rel" : " 版";
        if (readout) readout.textContent = bar.getAttribute("data-month") + " · " + fmtNum(Number(bar.getAttribute("data-val"))) + " (" + bar.getAttribute("data-rel") + relSuffix + ")";
      }
      function reset() { if (readout) readout.textContent = fmtNum(downloads.total); }
      bar.addEventListener("mouseenter", show); bar.addEventListener("focus", show);
      bar.addEventListener("mouseleave", reset); bar.addEventListener("blur", reset);
    });
    if (splitEl && downloads.byPlatform) {
      var order = [
        { key: "cli", label: "CLI", color: "#e0a94a" },
        { key: "windows", label: "Windows", color: "#3ec5a8" },
        { key: "linux", label: "Linux", color: "#a284ff" },
        { key: "macos", label: "macOS", color: "#f5cd7e" },
        { key: "android", label: "Android", color: "#ee7b68" },
        { key: "other", label: t("os.other", "扩展/其他"), color: "#686876" },
      ];
      var total = Math.max(1, downloads.total);
      var barHtml = order.filter(function (o) { return downloads.byPlatform[o.key] > 0; }).map(function (o) {
        return '<span class="mp-split-seg" style="width:' + ((downloads.byPlatform[o.key] / total) * 100).toFixed(2) + "%;background:" + o.color + '"></span>';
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
        '<span class="mp-repo-date">' + escapeHtml(fmtShortDate(item.date)) + "</span></a></li>";
    }).join("");
  }

  function applyStats(stats) {
    latestStats = stats;
    document.querySelectorAll("[data-star-count], [data-stat-stars]").forEach(function (el) { el.textContent = fmtNum(stats.stars); });
    document.querySelectorAll("[data-stat-forks]").forEach(function (el) { el.textContent = fmtNum(stats.forks); });
    document.querySelectorAll("[data-stat-downloads]").forEach(function (el) { el.textContent = fmtNum(stats.downloads && stats.downloads.total); });
    document.querySelectorAll("[data-stat-releases]").forEach(function (el) { el.textContent = fmtNum(stats.releasesCount); });
    document.querySelectorAll("[data-stat-npm]").forEach(function (el) { el.textContent = stats.npm && stats.npm.lastMonth != null ? fmtNum(stats.npm.lastMonth) : "—"; });
    if (stats.latestDesktop && stats.latestDesktop.tag) {
      document.querySelectorAll("[data-release-version]").forEach(function (el) { el.textContent = stats.latestDesktop.tag; });
    }
    var updatedEl = document.getElementById("stats-updated");
    if (updatedEl && stats.generatedAt) {
      updatedEl.textContent = (lang() === "en" ? "Synced " : "更新于 ") + String(stats.generatedAt).slice(0, 10);
    }
    selectOs(activeOs);
    renderStarChart(stats.starHistory);
    renderDownloadChart(stats.downloads);
    renderRecentChanges(stats.recentChanges);
  }

  fetch(STATS_URL)
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (data) { if (data) applyStats(data); })
    .catch(function () {});

  /* ---------- FAQ 手风琴 (+ -> ×) ---------- */
  document.querySelectorAll(".mp-faq-q").forEach(function (btn) {
    btn.addEventListener("click", function () {
      var panel = document.getElementById(btn.getAttribute("aria-controls"));
      var open = btn.getAttribute("aria-expanded") !== "true";
      btn.setAttribute("aria-expanded", open ? "true" : "false");
      if (panel) {
        panel.classList.toggle("is-open", open);
        panel.setAttribute("aria-hidden", open ? "false" : "true");
      }
    });
  });

  /* ---------- 顶栏滚动 & 移动菜单 & Reveal ---------- */
  var topbar = document.getElementById("topbar");
  window.addEventListener("scroll", function () {
    if (topbar) topbar.classList.toggle("is-scrolled", window.scrollY > 12);
  }, { passive: true });

  var navToggle = document.getElementById("nav-toggle");
  var nav = document.getElementById("mp-nav");
  if (navToggle && nav) {
    navToggle.addEventListener("click", function () {
      var open = !nav.classList.contains("is-open");
      nav.classList.toggle("is-open", open);
      navToggle.setAttribute("aria-expanded", open ? "true" : "false");
    });
    nav.querySelectorAll("a").forEach(function (a) {
      a.addEventListener("click", function () {
        nav.classList.remove("is-open");
        navToggle.setAttribute("aria-expanded", "false");
      });
    });
  }

  if ("IntersectionObserver" in window && !reduceMotion) {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (entry.isIntersecting) {
          entry.target.classList.add("is-in");
          io.unobserve(entry.target);
        }
      });
    }, { threshold: 0.14 });
    document.querySelectorAll(".mp-reveal").forEach(function (el) { io.observe(el); });
  } else {
    document.querySelectorAll(".mp-reveal").forEach(function (el) { el.classList.add("is-in"); });
  }

  /* ---------- 双语切换 ---------- */
  function applyLang(next) {
    currentLang = next === "en" ? "en" : "zh";
    document.documentElement.lang = currentLang === "en" ? "en" : "zh-CN";
    document.title = t("meta.title", document.title);
    document.querySelectorAll("[data-i18n]").forEach(function (el) {
      var key = el.getAttribute("data-i18n");
      var val = t(key, null);
      if (val != null) el.innerHTML = val;
    });
    document.querySelectorAll("[data-i18n-aria]").forEach(function (el) {
      var key = el.getAttribute("data-i18n-aria");
      var val = t(key, null);
      if (val != null) el.setAttribute("aria-label", val);
    });
    document.querySelectorAll("[data-lang]").forEach(function (btn) {
      var on = btn.getAttribute("data-lang") === currentLang;
      btn.classList.toggle("is-active", on);
      btn.setAttribute("aria-pressed", on ? "true" : "false");
    });
    selectOs(activeOs);
    if (companionsData) renderPetParade();
    if (latestStats) {
      renderDownloadChart(latestStats.downloads);
      var updatedEl = document.getElementById("stats-updated");
      if (updatedEl && latestStats.generatedAt) {
        updatedEl.textContent = (lang() === "en" ? "Synced " : "更新于 ") + String(latestStats.generatedAt).slice(0, 10);
      }
    }
    try { localStorage.setItem("mp-lang", currentLang); } catch (_) {}
  }

  document.querySelectorAll("[data-lang]").forEach(function (btn) {
    btn.addEventListener("click", function () { applyLang(btn.getAttribute("data-lang")); });
  });
  applyLang(currentLang);
})();
