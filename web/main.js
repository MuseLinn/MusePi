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

  /* ---------- 真实表情引擎（单源同步 companion-face.ts / companion-sphere.ts） ---------- */
  var FALLBACK_OPEN = {
    eyes: [
      [85.3,99.3,88.3,99.4,91.2,100.3,93.9,101.8,96,103.9,97.7,106.4,98.7,109.3,99.3,112.2,99.7,115.2,100.2,118.2,100.7,121.2,101.2,124.2,101.8,127.2,102.4,130.1,103,133.1,103.6,136.1,104.3,139,105,142,105.7,144.9,105.9,147.9,105.2,150.9,103.5,153.4,101.2,155.3,98.4,156.5,95.4,157,92.4,156.8,89.5,155.9,86.8,154.5,84.5,152.6,82.7,150.2,81.5,147.4,80.8,144.5,80.2,141.5,79.5,138.6,78.9,135.6,78.3,132.6,77.7,129.6,77.1,126.7,76.6,123.7,76.1,120.7,75.6,117.7,75.1,114.7,74.7,111.7,74.9,108.7,75.8,105.8,77.4,103.3,79.6,101.2,82.4,99.9],
      [146.4,87.4,149.4,87.6,152.2,88.7,154.7,90.4,156.6,92.8,157.9,95.5,158.7,98.4,159.4,101.4,160.1,104.3,160.7,107.3,161.3,110.3,161.9,113.2,162.5,116.2,163,119.2,163.6,122.2,164.1,125.2,164.6,128.2,165,131.2,164.9,134.2,164.2,137.1,162.7,139.8,160.8,142.1,158.4,144,155.7,145.3,152.7,146,149.7,145.9,146.8,145,144.4,143.3,142.6,140.8,141.7,137.9,141.3,135,140.8,132,140.3,129,139.8,126,139.2,123,138.6,120,138,117.1,137.4,114.1,136.8,111.1,136.1,108.2,135.4,105.2,134.8,102.3,134.6,99.3,135.2,96.3,136.5,93.5,138.4,91.2,140.7,89.2,143.4,87.9]
    ],
    mouth: [13, 1, 20, 0]
  };
  var DEFAULT_SPACE = { SPHERE_C: 114.2705, SPHERE_R: 105, box: 228.541, mouthStroke: 7.5 };
  var SCENE_STATE_MAP = {
    fork: "thinking",
    squad: "working",
    quote: "searching",
    sync: "listening",
    vault: "proud",
    pets: "celebrate"
  };
  var PARADE_SHAPE_MAP = {
    idle: "open",
    working: "tense",
    happy: "happy",
    sleep: "closed"
  };
  var MORPH_MS = 420;
  var BLINK_DOWN_MS = 90;
  var BLINK_UP_MS = 150;
  var DRIFT_MAX = 0.18;
  var faceEngine = null;
  var decodedShapes = {};

  function unpackRing(flat) {
    var out = [];
    for (var i = 0; i < flat.length; i += 2) out.push([flat[i], flat[i + 1]]);
    return out;
  }
  function getSpace() {
    if (!faceEngine) return DEFAULT_SPACE;
    return {
      SPHERE_C: faceEngine.sphereC,
      SPHERE_R: faceEngine.sphereR,
      box: faceEngine.box,
      mouthStroke: faceEngine.mouthStroke
    };
  }
  function getShape(name) {
    if (!faceEngine || !faceEngine.shapes[name]) {
      if (!decodedShapes.__fallback) {
        decodedShapes.__fallback = {
          eyes: [unpackRing(FALLBACK_OPEN.eyes[0]), unpackRing(FALLBACK_OPEN.eyes[1])],
          mouth: FALLBACK_OPEN.mouth.slice()
        };
      }
      return decodedShapes.__fallback;
    }
    if (!decodedShapes[name]) {
      var raw = faceEngine.shapes[name];
      decodedShapes[name] = {
        eyes: [unpackRing(raw.eyes[0]), unpackRing(raw.eyes[1])],
        mouth: raw.mouth.slice()
      };
    }
    return decodedShapes[name];
  }
  function ringCentre(ring) {
    var x = 0, y = 0;
    for (var i = 0; i < ring.length; i++) { x += ring[i][0]; y += ring[i][1]; }
    return [x / ring.length, y / ring.length];
  }
  function lerpFace(a, b, t) {
    if (t <= 0) return a;
    if (t >= 1) return b;
    function mix(r0, r1) {
      var out = new Array(r0.length);
      for (var i = 0; i < r0.length; i++) {
        var p = r0[i], q = r1[i] || p;
        out[i] = [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
      }
      return out;
    }
    return [mix(a[0], b[0]), mix(a[1], b[1])];
  }
  function mixSpec(a, b, t) {
    if (t <= 0) return a;
    if (t >= 1) return b;
    return [
      a[0] + (b[0] - a[0]) * t,
      a[1] + (b[1] - a[1]) * t,
      a[2] + (b[2] - a[2]) * t,
      a[3] + (b[3] - a[3]) * t
    ];
  }
  function springStep(t, spring) {
    if (t >= 1) return 1;
    if (t <= 0) return 0;
    var k = 3 + (spring == null ? 7 : spring) * 1.6;
    return 1 - Math.exp(-k * t) * Math.cos(t * Math.PI * 1.35);
  }
  function mouthFrame(rings, spec) {
    var c0 = ringCentre(rings[0]), c1 = ringCentre(rings[1]);
    var theta = Math.atan2(c1[1] - c0[1], c1[0] - c0[0]);
    var halfH = 0;
    for (var r = 0; r < 2; r++) {
      var ring = rings[r], y0 = Infinity, y1 = -Infinity;
      for (var i = 0; i < ring.length; i++) {
        if (ring[i][1] < y0) y0 = ring[i][1];
        if (ring[i][1] > y1) y1 = ring[i][1];
      }
      if ((y1 - y0) / 2 > halfH) halfH = (y1 - y0) / 2;
    }
    var drop = halfH + spec[2];
    return {
      x: (c0[0] + c1[0]) / 2 - Math.sin(theta) * drop,
      y: (c0[1] + c1[1]) / 2 + Math.cos(theta) * drop,
      angle: theta + (spec[3] * Math.PI) / 180
    };
  }
  function mouthQuadPoints(frame, spec, samples) {
    var n = Math.max(3, samples || 17);
    var ca = Math.cos(frame.angle), sa = Math.sin(frame.angle);
    function at(lx, ly) { return [frame.x + lx * ca - ly * sa, frame.y + lx * sa + ly * ca]; }
    var a = at(-spec[0], 0), c = at(0, spec[1]), b = at(spec[0], 0);
    var pts = [];
    for (var i = 0; i < n; i++) {
      var t = i / (n - 1), u = 1 - t;
      pts.push([u * u * a[0] + 2 * u * t * c[0] + t * t * b[0], u * u * a[1] + 2 * u * t * c[1] + t * t * b[1]]);
    }
    return pts;
  }
  function eulerMatrix(pitch, yaw, roll) {
    var cp = Math.cos(pitch), sp = Math.sin(pitch);
    var cy = Math.cos(yaw), sy = Math.sin(yaw);
    var cr = Math.cos(roll), sr = Math.sin(roll);
    var m00 = cy, m01 = sy * sp, m02 = sy * cp;
    var m10 = 0, m11 = cp, m12 = -sp;
    var m20 = -sy, m21 = cy * sp, m22 = cy * cp;
    return [
      m00 * cr + m01 * sr, m00 * -sr + m01 * cr, m02,
      m10 * cr + m11 * sr, m10 * -sr + m11 * cr, m12,
      m20 * cr + m21 * sr, m20 * -sr + m21 * cr, m22
    ];
  }
  function projectOnSphere(fx, fy, mat, space) {
    var x = (fx - space.SPHERE_C) / space.SPHERE_R;
    var y = (fy - space.SPHERE_C) / space.SPHERE_R;
    var v = Math.hypot(x, y);
    var sinc = v > 1e-12 ? Math.sin(v) / v : 1;
    var px = sinc * x, py = sinc * y, pz = Math.cos(v);
    var nx = mat[0] * px + mat[1] * py + mat[2] * pz;
    var ny = mat[3] * px + mat[4] * py + mat[5] * pz;
    var nz = mat[6] * px + mat[7] * py + mat[8] * pz;
    return {
      x: space.SPHERE_C + nx * space.SPHERE_R,
      y: space.SPHERE_C + ny * space.SPHERE_R,
      z: nz,
      r: Math.hypot(nx, ny, nz)
    };
  }
  function projectRing(pts, mat, space) {
    var out = [];
    for (var i = 0; i < pts.length; i++) {
      var pr = projectOnSphere(pts[i][0], pts[i][1], mat, space);
      if (pr.z > 0 || pr.r > 1.02) out.push([pr.x, pr.y]);
    }
    return out.length >= 3 ? out : pts;
  }
  function projectOpen(pts, mat, space) {
    var out = [];
    for (var i = 0; i < pts.length; i++) {
      var pr = projectOnSphere(pts[i][0], pts[i][1], mat, space);
      if (pr.z > 0 || pr.r > 1.02) out.push([pr.x, pr.y]);
    }
    return out;
  }
  function toClosedPath(pts) {
    var s = "";
    for (var i = 0; i < pts.length; i++) s += (i ? "L" : "M") + pts[i][0].toFixed(2) + " " + pts[i][1].toFixed(2);
    return s + "Z";
  }
  function toOpenPath(pts) {
    var s = "";
    for (var i = 0; i < pts.length; i++) s += (i ? "L" : "M") + pts[i][0].toFixed(2) + " " + pts[i][1].toFixed(2);
    return s;
  }
  function gazeDrift(elapsed, base) {
    var t = elapsed / 1000;
    var wander = Math.sin(t * 0.52) * 0.55 + Math.sin(t * 0.23 + 1.7) * 0.3;
    var dart = Math.max(0, Math.sin((elapsed / 9000) * Math.PI * 2));
    var x = base + wander * 0.22 + (dart > 0.96 ? 0.3 : 0);
    var y = Math.sin(t * 0.37 + 0.9) * 0.24;
    return { x: Math.max(-1, Math.min(1, x)), y: Math.max(-1, Math.min(1, y)) };
  }
  function nextBlinkDelay(cadenceMs) {
    return Math.round(cadenceMs * (0.72 + Math.random() * 0.56));
  }
  function easeOutBack(t) {
    var c = 1.7, u = t - 1;
    return 1 + (c + 1) * u * u * u + c * u * u;
  }
  function heroMotionTransform(motion, elapsed, entryElapsed, box) {
    if (!motion) return "";
    var c = box / 2, g = box, dx = 0, dy = 0, rot = motion.tilt || 0, scale = 1, sx = 1, sy = 1;
    function wave(period) { return Math.sin((elapsed / period) * Math.PI * 2); }
    if (motion.bob) {
      var p = wave(motion.bob[1]);
      dy -= motion.bob[0] * p;
      if (motion.squash) {
        var amt = motion.squash * Math.max(0, -p);
        sy = 1 - amt * 0.42;
        sx = 1 + amt * 0.42;
      }
    }
    if (motion.sway) rot += motion.sway[0] * wave(motion.sway[1]);
    if (motion.pulse) scale *= 1 + motion.pulse[0] * wave(motion.pulse[1]);
    if (motion.enter) {
      var et = entryElapsed / motion.enter[1];
      scale *= et >= 1 ? 1 : motion.enter[0] + (1 - motion.enter[0]) * easeOutBack(Math.max(0, et));
    }
    if (motion.scale && motion.scale >= 0.9) scale *= motion.scale;
    var parts = [];
    if (dx || dy) parts.push("translate(" + dx.toFixed(2) + " " + dy.toFixed(2) + ")");
    if (rot) parts.push("rotate(" + rot.toFixed(2) + " " + c.toFixed(2) + " " + c.toFixed(2) + ")");
    if (scale !== 1) parts.push("translate(" + c.toFixed(2) + " " + c.toFixed(2) + ") scale(" + scale.toFixed(4) + ") translate(" + (-c).toFixed(2) + " " + (-c).toFixed(2) + ")");
    if (sx !== 1 || sy !== 1) parts.push("translate(" + c.toFixed(2) + " " + g.toFixed(2) + ") scale(" + sx.toFixed(4) + " " + sy.toFixed(4) + ") translate(" + (-c).toFixed(2) + " " + (-g).toFixed(2) + ")");
    return parts.join(" ");
  }

  /* ---------- 中央活体 MusePi 主角（同步 icon.png / BrandMark 几何 + 真实表情引擎） ---------- */
  function buildMascotShellSvg() {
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
        '<g id="mp-mascot-rig">' +
          '<circle cx="114.27" cy="114.27" r="114.27" fill="url(#mpHeroShell)"/>' +
          '<ellipse cx="80" cy="57" rx="31" ry="14" transform="rotate(-22 80 57)" fill="rgba(255,250,234,0.24)"/>' +
          '<g class="mp-mascot-face">' +
            '<path class="mp-mascot-eye" id="mp-hero-eye0"/>' +
            '<path class="mp-mascot-eye" id="mp-hero-eye1"/>' +
            '<path class="mp-mascot-mouth" id="mp-hero-mouth"/>' +
          "</g>" +
          '<g id="mp-hero-hp" transform="translate(114.27 114.27)">' +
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
  var orbitStage = document.getElementById("mp-orbit-stage");
  var sparkEl = document.getElementById("mp-spark-fly");
  var playBtn = document.getElementById("mp-play-toggle");
  var sceneBtns = Array.prototype.slice.call(document.querySelectorAll("[data-scene-btn]"));
  var sceneLayers = Array.prototype.slice.call(document.querySelectorAll("[data-layer]"));

  var heroEye0 = null, heroEye1 = null, heroMouth = null, heroRig = null, heroHp = null;
  if (mascotBody) {
    mascotBody.innerHTML = buildMascotShellSvg();
    heroEye0 = document.getElementById("mp-hero-eye0");
    heroEye1 = document.getElementById("mp-hero-eye1");
    heroMouth = document.getElementById("mp-hero-mouth");
    heroRig = document.getElementById("mp-mascot-rig");
    heroHp = document.getElementById("mp-hero-hp");
  }

  /* ── 鼠标眼神跟随参数（同步 companion-gaze.ts & companion-gaze-follow.ts） ── */
  var GAZE_RANGE_PX = 240;
  var GAZE_IDLE_MS = 3000;
  var GAZE_DEAD_ZONE = 0.06;
  var GAZE_ATTACK_MS = 220;
  var GAZE_RELEASE_MS = 380;
  var GAZE_EYE_GLIDE_MS = 120;
  var GAZE_HEAD_GLIDE_MS = 240;
  var GAZE_HOLD = 0.55;
  var GAZE_YAW_RAD = (18 * GAZE_HOLD * Math.PI) / 180;
  var GAZE_PITCH_RAD = (14 * GAZE_HOLD * Math.PI) / 180;
  var GAZE_ROLL_DEG = 4;
  var HP_TX = 6;
  var HP_TY = 8;

  var pointerTarget = null;
  var gazeState = { eyeX: 0, eyeY: 0, headX: 0, headY: 0, attention: 0 };

  function resolvePointerGaze(now) {
    if (!pointerTarget) return null;
    if (now - pointerTarget.at >= GAZE_IDLE_MS) return { x: 0, y: 0 };
    var len = Math.hypot(pointerTarget.x, pointerTarget.y);
    if (len <= GAZE_DEAD_ZONE) return { x: 0, y: 0 };
    var clamped = Math.min(1, len);
    var scale = (clamped - GAZE_DEAD_ZONE) / (1 - GAZE_DEAD_ZONE) / len;
    return { x: pointerTarget.x * scale, y: pointerTarget.y * scale };
  }
  function approach(cur, target, dt, tc) {
    return cur + (target - cur) * (1 - Math.exp(-dt / tc));
  }
  function advanceGaze(dt, now) {
    var resolved = resolvePointerGaze(now);
    if (resolved) {
      gazeState.eyeX = approach(gazeState.eyeX, resolved.x, dt, GAZE_EYE_GLIDE_MS);
      gazeState.eyeY = approach(gazeState.eyeY, resolved.y, dt, GAZE_EYE_GLIDE_MS);
      gazeState.headX = approach(gazeState.headX, resolved.x, dt, GAZE_HEAD_GLIDE_MS);
      gazeState.headY = approach(gazeState.headY, resolved.y, dt, GAZE_HEAD_GLIDE_MS);
      gazeState.attention = Math.min(1, gazeState.attention + dt / GAZE_ATTACK_MS);
    } else {
      gazeState.attention = Math.max(0, gazeState.attention - dt / GAZE_RELEASE_MS);
    }
    return gazeState;
  }
  if (mascotBtn && !reduceMotion) {
    window.addEventListener("pointermove", function (e) {
      var r = mascotBtn.getBoundingClientRect();
      if (r.width <= 0) return;
      var gx = (e.clientX - (r.left + r.width / 2)) / GAZE_RANGE_PX;
      var gy = (e.clientY - (r.top + r.height / 2)) / GAZE_RANGE_PX;
      var len = Math.hypot(gx, gy);
      if (len > 1) { gx /= len; gy /= len; }
      pointerTarget = { x: gx, y: gy, at: performance.now() };
    }, { passive: true });
    document.addEventListener("pointerleave", function () { pointerTarget = null; });
    window.addEventListener("blur", function () { pointerTarget = null; });
  }

  /* ── 围绕主角的行星伙伴轨道（随场景切换队形、半径、倾角、速度与表情） ── */
  var MOON_POOL = [
    "pixel:musepi",
    "pixel:deepy",
    "pixel:crab",
    "pixel:cat",
    "pixel:fox",
    "pixel:slime",
    "vector:capsule",
    "vector:cloud",
    "vector:clover",
    "vector:bean"
  ];
  var ORBIT_SCENES = {
    fork:  { rx: 136, ry: 44, tilt: -12, speed: 0.42, state: "idle",    active: ["vector:capsule", "vector:cloud", "pixel:musepi"] },
    squad: { rx: 122, ry: 42, tilt:   8, speed: 0.88, state: "working", active: ["pixel:musepi", "pixel:deepy", "pixel:cat", "vector:clover"] },
    quote: { rx: 132, ry: 36, tilt: -16, speed: 0.56, state: "working", active: ["pixel:deepy", "vector:cloud", "vector:bean"] },
    sync:  { rx: 142, ry: 32, tilt:   0, speed: 0.62, state: "idle",    active: ["vector:capsule", "vector:clover", "vector:bean"] },
    vault: { rx: 120, ry: 52, tilt:  14, speed: 0.46, state: "idle",    active: ["pixel:musepi", "vector:clover", "vector:capsule"] },
    pets:  { rx: 162, ry: 60, tilt:  -6, speed: 0.78, state: "happy",   active: ["pixel:musepi", "pixel:deepy", "pixel:crab", "pixel:cat", "pixel:fox", "pixel:slime"] }
  };
  var moonEls = {};
  var moonWeights = {};
  var orbitCur = { rx: 136, ry: 44, tilt: -12, speed: 0.42, angle: 0.35 };
  var lastOrbitState = "";

  function renderMoonArt(key, state) {
    var item = findCompanion(key);
    if (!item) return "";
    return item.kind === "pixel" ? renderPixelSvg(item.data, state) : renderVectorSvg(item.data, state);
  }
  function hydrateOrbitMoons() {
    if (!orbitStage || !companionsData) return;
    var activeScene = SCENES[sceneIdx] || "fork";
    var cfg = ORBIT_SCENES[activeScene] || ORBIT_SCENES.fork;
    lastOrbitState = cfg.state;
    orbitStage.innerHTML = "";
    moonEls = {};
    MOON_POOL.forEach(function (key) {
      var el = document.createElement("span");
      el.className = "mp-moon";
      el.setAttribute("data-moon", key);
      el.innerHTML = renderMoonArt(key, cfg.state);
      orbitStage.appendChild(el);
      moonEls[key] = el;
      if (moonWeights[key] == null) moonWeights[key] = cfg.active.indexOf(key) >= 0 ? 1 : 0;
    });
    paintOrbitMoons(0, cfg, true);
  }
  function syncMoonExpressions(sceneName) {
    var cfg = ORBIT_SCENES[sceneName] || ORBIT_SCENES.fork;
    if (cfg.state === lastOrbitState || !companionsData) return;
    lastOrbitState = cfg.state;
    MOON_POOL.forEach(function (key) {
      if (moonEls[key]) moonEls[key].innerHTML = renderMoonArt(key, cfg.state);
    });
  }
  function paintOrbitMoons(dt, cfg, instant) {
    if (!orbitStage || !companionsData) return;
    var k = instant ? 1 : (1 - Math.exp(-dt / 320));
    orbitCur.rx += (cfg.rx - orbitCur.rx) * k;
    orbitCur.ry += (cfg.ry - orbitCur.ry) * k;
    orbitCur.tilt += (cfg.tilt - orbitCur.tilt) * k;
    orbitCur.speed += (cfg.speed - orbitCur.speed) * k;
    if (!instant && playing && !reduceMotion) {
      orbitCur.angle += orbitCur.speed * (dt / 1000);
    }
    var mobScale = window.innerWidth <= 780 ? 0.72 : 1;
    var rx = orbitCur.rx * mobScale;
    var ry = orbitCur.ry * mobScale;
    var tiltRad = (orbitCur.tilt * Math.PI) / 180;
    var ct = Math.cos(tiltRad), st = Math.sin(tiltRad);
    var activeList = cfg.active;
    var count = activeList.length || 1;
    MOON_POOL.forEach(function (key, poolIdx) {
      var el = moonEls[key];
      if (!el) return;
      var slot = activeList.indexOf(key);
      var targetW = slot >= 0 ? 1 : 0;
      moonWeights[key] = instant ? targetW : moonWeights[key] + (targetW - moonWeights[key]) * k;
      var w = moonWeights[key];
      if (w < 0.01) {
        el.style.opacity = "0";
        return;
      }
      var offset = slot >= 0 ? (slot / count) * Math.PI * 2 : (poolIdx / MOON_POOL.length) * Math.PI * 2;
      var a = orbitCur.angle + offset;
      var lx = Math.cos(a) * rx;
      var ly = Math.sin(a) * ry;
      var depth = Math.sin(a);
      var tx = lx * ct - ly * st;
      var ty = lx * st + ly * ct;
      var front = (depth + 1) * 0.5;
      var sc = (0.72 + 0.36 * front) * (0.45 + 0.55 * w);
      var op = w * (0.46 + 0.54 * front);
      el.style.transform = "translate3d(" + tx.toFixed(1) + "px," + ty.toFixed(1) + "px,0) scale(" + sc.toFixed(3) + ")";
      el.style.opacity = op.toFixed(3);
      el.style.zIndex = depth >= 0 ? "7" : "3";
    });
  }

  var heroAnim = {
    stateName: "thinking",
    fromFace: null,
    fromSpec: null,
    lastFace: null,
    lastSpec: null,
    morphT: 1,
    phase: 0,
    entry: 0,
    blinkT: 1,
    nextBlink: performance.now() + 1400,
    lookCur: 0,
    lastNow: performance.now(),
    raf: 0
  };

  function getStateConfig(stateName) {
    var dir = faceEngine && faceEngine.states[stateName];
    if (!dir) return { base: getShape("open"), drift: getShape("open"), lash: getShape("closed"), blinkMs: 5200, look: 0.18, driftMs: 4200, motion: null };
    return {
      base: getShape(dir.eyes),
      drift: getShape(dir.drift || dir.eyes),
      lash: getShape("closed"),
      blinkMs: dir.blinkMs,
      look: dir.look,
      driftMs: dir.driftMs || faceEngine.defaultDriftMs || 3400,
      motion: faceEngine.stateMotion[stateName] || null
    };
  }

  function paintHeroFace(rings, spec, lookX, lookY, yaw, pitch, motion, headRollDeg, hpTx, hpTy) {
    if (!heroEye0 || !heroEye1 || !heroMouth) return;
    var space = getSpace();
    var mapped = [
      rings[0].map(function (p) { return [p[0] + lookX, p[1] + lookY]; }),
      rings[1].map(function (p) { return [p[0] + lookX, p[1] + lookY]; })
    ];
    var mat = eulerMatrix(pitch, yaw, 0);
    heroEye0.setAttribute("d", toClosedPath(projectRing(mapped[0], mat, space)));
    heroEye1.setAttribute("d", toClosedPath(projectRing(mapped[1], mat, space)));
    var mf = mouthFrame(mapped, spec);
    var mPts = projectOpen(mouthQuadPoints(mf, spec, 17), mat, space);
    heroMouth.setAttribute("d", toOpenPath(mPts));
    heroMouth.setAttribute("stroke-width", (space.mouthStroke * (1 + Math.abs(spec[1]) * 0.045)).toFixed(2));
    if (heroRig) {
      var tr = heroMotionTransform(motion, heroAnim.phase, heroAnim.entry, space.box);
      var c = (space.box / 2).toFixed(2);
      var roll = headRollDeg ? (" rotate(" + headRollDeg.toFixed(2) + " " + c + " " + c + ")") : "";
      heroRig.setAttribute("transform", (tr + roll).trim());
    }
    if (heroHp) {
      var ox = (114.27 + (hpTx || 0)).toFixed(2);
      var oy = (114.27 + (hpTy || 0)).toFixed(2);
      heroHp.setAttribute("transform", "translate(" + ox + " " + oy + ")");
    }
  }

  function setHeroExpression(stateName, instant) {
    heroAnim.stateName = stateName;
    var cfg = getStateConfig(stateName);
    if (instant || reduceMotion || !heroAnim.lastFace) {
      heroAnim.fromFace = cfg.base.eyes;
      heroAnim.fromSpec = cfg.base.mouth;
      heroAnim.lastFace = cfg.base.eyes;
      heroAnim.lastSpec = cfg.base.mouth;
      heroAnim.morphT = 1;
      heroAnim.lookCur = cfg.look;
      paintHeroFace(cfg.base.eyes, cfg.base.mouth, cfg.look * 14, 0, cfg.look * 0.14, 0, null, 0, 0, 0);
    } else {
      heroAnim.fromFace = heroAnim.lastFace;
      heroAnim.fromSpec = heroAnim.lastSpec;
      heroAnim.morphT = 0;
      heroAnim.entry = 0;
    }
  }

  var heroInView = true;
  function heroTick(now) {
    if (reduceMotion || !heroInView) { heroAnim.raf = 0; return; }
    var dt = Math.min(Math.max(now - heroAnim.lastNow, 0), 64);
    heroAnim.lastNow = now;
    if (!document.hidden) {
      var cfg = getStateConfig(heroAnim.stateName);
      heroAnim.phase += dt;
      heroAnim.entry += dt;
      if (cfg.blinkMs > 0 && heroAnim.blinkT >= 1 && now >= heroAnim.nextBlink) {
        heroAnim.blinkT = 0;
        heroAnim.nextBlink = now + nextBlinkDelay(cfg.blinkMs);
      }
      if (heroAnim.blinkT < 1) {
        heroAnim.blinkT = Math.min(1, heroAnim.blinkT + dt / (heroAnim.blinkT < 0.5 ? BLINK_DOWN_MS : BLINK_UP_MS));
      }
      if (heroAnim.morphT < 1) heroAnim.morphT = Math.min(1, heroAnim.morphT + dt / MORPH_MS);
      var eased = springStep(heroAnim.morphT, 7);
      var base = lerpFace(heroAnim.fromFace || cfg.base.eyes, cfg.base.eyes, eased);
      var driftT = heroAnim.morphT >= 1 ? (Math.sin(heroAnim.phase / cfg.driftMs) * 0.5 + 0.5) * DRIFT_MAX : 0;
      var rings = lerpFace(base, cfg.drift.eyes, driftT);
      var spec = mixSpec(
        mixSpec(heroAnim.fromSpec || cfg.base.mouth, cfg.base.mouth, eased),
        cfg.drift.mouth,
        heroAnim.morphT >= 1 ? driftT / DRIFT_MAX : 0
      );
      if (heroAnim.blinkT < 1) {
        var bw = heroAnim.blinkT < 0.5 ? heroAnim.blinkT * 2 : (1 - heroAnim.blinkT) * 2;
        rings = lerpFace(rings, cfg.lash.eyes, bw * 0.96);
        spec = mixSpec(spec, cfg.base.mouth, bw * 0.6);
      }
      heroAnim.lastFace = rings;
      heroAnim.lastSpec = spec;
      heroAnim.lookCur += (cfg.look - heroAnim.lookCur) * (1 - Math.exp(-dt / 260));
      var g = gazeDrift(heroAnim.phase, heroAnim.lookCur);
      var gs = advanceGaze(dt, now);
      var att = gs.attention;
      var lx = g.x * 16 * (1 - att) + gs.eyeX * 14 * att;
      var ly = g.y * 10 * (1 - att) + gs.eyeY * 11 * att;
      var yaw = g.x * 0.14 * (1 - att) + gs.headX * att * GAZE_YAW_RAD;
      var pitch = -g.y * 0.06 * (1 - att) - gs.headY * att * GAZE_PITCH_RAD;
      paintHeroFace(rings, spec, lx, ly, yaw, pitch, cfg.motion, gs.headX * att * GAZE_ROLL_DEG, gs.headX * att * HP_TX, gs.headY * att * HP_TY);
      var scName = SCENES[sceneIdx] || "fork";
      paintOrbitMoons(dt, ORBIT_SCENES[scName] || ORBIT_SCENES.fork, false);
    }
    heroAnim.raf = window.requestAnimationFrame(heroTick);
  }
  function startHeroLoop() {
    if (reduceMotion || !heroInView || heroAnim.raf || !heroEye0) return;
    heroAnim.lastNow = performance.now();
    heroAnim.raf = window.requestAnimationFrame(heroTick);
  }
  function stopHeroLoop() {
    if (heroAnim.raf) {
      window.cancelAnimationFrame(heroAnim.raf);
      heroAnim.raf = 0;
    }
  }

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
    setHeroExpression(SCENE_STATE_MAP[active] || "idle", false);
    syncMoonExpressions(active);
    if (reduceMotion) paintOrbitMoons(0, ORBIT_SCENES[active] || ORBIT_SCENES.fork, true);

    sceneLayers.forEach(function (layer) {
      var on = layer.getAttribute("data-layer") === active;
      layer.classList.toggle("is-active", on);
      layer.setAttribute("aria-hidden", on ? "false" : "true");
    });
    sceneBtns.forEach(function (btn) {
      var on = btn.getAttribute("data-scene-btn") === active;
      btn.classList.toggle("is-active", on);
      btn.setAttribute("aria-selected", on ? "true" : "false");
      btn.setAttribute("tabindex", on ? "0" : "-1");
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
    if (sceneTimer) { window.clearTimeout(sceneTimer); sceneTimer = null; }
    if (!playing || !heroInView || document.hidden) return;
    sceneTimer = window.setTimeout(function () {
      if (!document.hidden && playing && heroInView) {
        showScene(SCENES[(sceneIdx + 1) % SCENES.length], false);
      }
      scheduleNext();
    }, 4600);
  }

  function setPlaying(next) {
    playing = Boolean(next);
    if (theatre) theatre.setAttribute("data-playing", playing ? "true" : "false");
    if (playBtn) {
      playBtn.setAttribute("data-paused", playing ? "false" : "true");
      playBtn.setAttribute("aria-label", t(playing ? "stage.pauseAria" : "reel.playAria", playing ? "Pause" : "Play"));
    }
    scheduleNext();
  }

  function wireTablistKeyboard(buttons, onActivate) {
    if (!buttons || !buttons.length) return;
    buttons.forEach(function (btn, idx) {
      btn.addEventListener("keydown", function (ev) {
        var next = -1;
        if (ev.key === "ArrowRight") next = (idx + 1) % buttons.length;
        else if (ev.key === "ArrowLeft") next = (idx - 1 + buttons.length) % buttons.length;
        else if (ev.key === "Home") next = 0;
        else if (ev.key === "End") next = buttons.length - 1;
        if (next < 0) return;
        ev.preventDefault();
        buttons[next].focus();
        onActivate(buttons[next]);
      });
    });
  }

  sceneBtns.forEach(function (btn) {
    btn.addEventListener("click", function () {
      showScene(btn.getAttribute("data-scene-btn"), true);
    });
  });
  wireTablistKeyboard(sceneBtns, function (btn) {
    showScene(btn.getAttribute("data-scene-btn"), true);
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
  startHeroLoop();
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
      zh: ["下载 Android 签名版", "内置 PRoot Linux · 雷达推送配对 · Live Updates"],
      en: ["Download Android APK", "Built-in PRoot Linux · radar push pairing · Live Updates"],
      cmd: "局域网近场雷达发现主机 → 桌面弹窗一键放行（E2EE）",
      cmdEn: "LAN proximity radar → desktop push-to-approve pairing (E2EE)",
      assetKey: "android",
    },
    harmony: {
      zh: ["HarmonyOS 原生壳", "ArkTS NEXT · 内置 Linux 运行时 · 实况窗呼吸岛"],
      en: ["HarmonyOS Native Shell", "ArkTS NEXT · built-in Linux runtime · Live View island"],
      cmd: "git clone https://github.com/MuseLinn/MusePi.git && cd MusePi/apps/harmony",
      assetKey: "harmony",
    },
    cli: {
      zh: ["终端 TUI / CLI", "Bun 1.5 原生加速 · 独立二进制瘦身 18.4%"],
      en: ["Terminal TUI / CLI", "Bun 1.5 native · 18.4% smaller standalone binary"],
      cmd: "bun install -g @musepi/pi-coding-agent",
      assetKey: "npm",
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
  var dlMainLabel = document.getElementById("dl-main-label");

  function positionOsThumb(tab) {
    if (!osThumb || !tab) return;
    osThumb.style.width = tab.offsetWidth + "px";
    osThumb.style.transform = "translateX(" + (tab.offsetLeft - 3) + "px)";
  }

  function resolveAssetUrl(osKey) {
    if (osKey === "cli") {
      return "https://www.npmjs.com/package/@musepi/pi-coding-agent";
    }
    var fallback = "https://github.com/MuseLinn/MusePi/releases/latest";
    if (!latestStats) return fallback;
    if (osKey === "android") {
      return (latestStats.latestMobile && latestStats.latestMobile.asset && latestStats.latestMobile.asset.url) ||
        "https://github.com/MuseLinn/MusePi/releases?q=mobile-v";
    }
    if (osKey === "harmony") {
      return "https://github.com/MuseLinn/MusePi/releases?q=harmony-v";
    }
    var assets = (latestStats.latestDesktop && latestStats.latestDesktop.assets) || [];
    var re = ASSET_MATCHERS[OS_CFG[osKey].assetKey];
    var hit = re ? assets.filter(function (a) { return re.test(a.name); })[0] : null;
    return (hit && hit.url) || fallback;
  }

  function selectOs(key, shouldScroll) {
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
      instCmd.textContent = key === "android"
        ? (lang() === "en" ? cfg.cmdEn : cfg.cmd)
        : cfg.cmd;
    }
    if (dlMain) dlMain.href = resolveAssetUrl(key);
    if (dlMainLabel) {
      dlMainLabel.textContent = key === "cli" ? t("inst.npm", "npm ↗") : t("inst.get", "下载");
    }
    var activeTab = null;
    osTabs.forEach(function (btn) {
      var on = btn.getAttribute("data-os") === key;
      btn.classList.toggle("is-active", on);
      btn.setAttribute("aria-selected", on ? "true" : "false");
      btn.setAttribute("tabindex", on ? "0" : "-1");
      if (on) activeTab = btn;
    });
    positionOsThumb(activeTab);
    if (shouldScroll && activeTab && activeTab.scrollIntoView) {
      activeTab.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }

  osTabs.forEach(function (btn) {
    btn.addEventListener("click", function () { selectOs(btn.getAttribute("data-os"), true); });
  });
  wireTablistKeyboard(osTabs, function (btn) {
    selectOs(btn.getAttribute("data-os"), true);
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

  function renderRealVectorFace(state, isOrb) {
    var shapeName = PARADE_SHAPE_MAP[state] || "open";
    var sh = getShape(shapeName);
    var space = getSpace();
    var scale = isOrb ? (67 / space.box) : (60 / space.box);
    var cx = isOrb ? 50 : 50;
    var cy = isOrb ? 56 : 50;
    var yaw = state === "working" ? 0.14 : (state === "happy" ? 0.08 : 0.06);
    var mat = eulerMatrix(0, yaw, 0);
    var e0 = projectRing(sh.eyes[0], mat, space);
    var e1 = projectRing(sh.eyes[1], mat, space);
    var mf = mouthFrame(sh.eyes, sh.mouth);
    var mp = projectOpen(mouthQuadPoints(mf, sh.mouth, 17), mat, space);
    var sw = space.mouthStroke * (1 + Math.abs(sh.mouth[1]) * 0.045);
    var tx = (cx - space.SPHERE_C * scale).toFixed(2);
    var ty = (cy - space.SPHERE_C * scale).toFixed(2);
    return '<g transform="translate(' + tx + " " + ty + ") scale(" + scale.toFixed(4) + ')">' +
      '<path fill="#f4f6f9" d="' + toClosedPath(e0) + '"/>' +
      '<path fill="#f4f6f9" d="' + toClosedPath(e1) + '"/>' +
      '<path fill="none" stroke="#f4f6f9" stroke-width="' + sw.toFixed(2) + '" stroke-linecap="round" d="' + toOpenPath(mp) + '"/>' +
      "</g>";
  }

  function renderVectorSvg(bodyDef, state) {
    var gid = "mp-vb-" + (++uidCounter);
    var c = bodyDef.colors || ["#f5d99c", "#d9a441", "#8d6319"];
    var isOrb = Boolean(bodyDef.ring);
    var face = renderRealVectorFace(state, isOrb);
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

  function activatePetState(btn) {
    petState = btn.getAttribute("data-pet-state") || "idle";
    petStateBtns.forEach(function (b) {
      var on = b === btn;
      b.classList.toggle("is-active", on);
      b.setAttribute("aria-selected", on ? "true" : "false");
      b.setAttribute("tabindex", on ? "0" : "-1");
    });
    renderPetParade();
  }
  petStateBtns.forEach(function (btn) {
    btn.addEventListener("click", function () { activatePetState(btn); });
  });
  wireTablistKeyboard(petStateBtns, activatePetState);

  fetch(COMPANIONS_URL)
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (data) {
      if (!data) return;
      companionsData = data;
      if (data.faceEngine) {
        faceEngine = data.faceEngine;
        decodedShapes = {};
        var activeScene = SCENES[sceneIdx] || "fork";
        setHeroExpression(SCENE_STATE_MAP[activeScene] || "idle", reduceMotion);
      }
      hydrateCompanionSlots();
      hydrateOrbitMoons();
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

  /* ---------- 顶栏滚动 & Scroll Progress Fallback & 移动菜单 & Reveal ---------- */
  var topbar = document.getElementById("topbar");
  var scrollProgress = document.getElementById("mp-scroll-progress");
  var supportsScrollTimeline = typeof CSS !== "undefined" && CSS.supports && CSS.supports("animation-timeline", "scroll()");
  window.addEventListener("scroll", function () {
    if (topbar) topbar.classList.toggle("is-scrolled", window.scrollY > 12);
    if (scrollProgress && !supportsScrollTimeline && !reduceMotion) {
      var scrollable = document.documentElement.scrollHeight - window.innerHeight;
      var pct = scrollable > 0 ? Math.max(0, Math.min(1, window.scrollY / scrollable)) : 0;
      scrollProgress.style.transform = "scaleX(" + pct.toFixed(4) + ")";
    }
  }, { passive: true });

  /* ---------- Code-to-Video 三幕原理片（#reel） ---------- */
  var reelFrame = document.getElementById("mp-reel");
  var reelToggle = document.getElementById("mp-reel-toggle");
  var reelLabel = document.getElementById("mp-reel-label");
  var reelClock = document.getElementById("mp-reel-clock");
  var reelBtns = Array.prototype.slice.call(document.querySelectorAll("[data-reel-btn]"));
  var reelScenes = Array.prototype.slice.call(document.querySelectorAll("[data-reel-scene]"));
  var reelProgs = Array.prototype.slice.call(document.querySelectorAll("[data-reel-prog]"));
  var REEL_LABELS = ["ACT 01 / MULTI-HOST", "ACT 02 / SANDBOX & VOICE", "ACT 03 / GATEWAY & SCALE"];
  var REEL_ACT_MS = 6000;
  var reelAct = 0;
  var reelPlaying = !reduceMotion;
  var reelInView = true;
  var reelTimer = null;

  function renderReel(idx) {
    reelAct = ((idx % 3) + 3) % 3;
    if (reelFrame) {
      reelFrame.setAttribute("data-act", String(reelAct));
      reelFrame.setAttribute("data-playing", reelPlaying && reelInView ? "true" : "false");
    }
    if (reelLabel) reelLabel.textContent = REEL_LABELS[reelAct];
    if (reelClock) reelClock.textContent = "00:" + String(reelAct * 6).padStart(2, "0");
    reelBtns.forEach(function (btn, i) {
      var active = i === reelAct;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-selected", active ? "true" : "false");
      btn.setAttribute("tabindex", active ? "0" : "-1");
    });
    reelScenes.forEach(function (scene, i) {
      var active = i === reelAct;
      scene.classList.toggle("is-active", active);
      scene.setAttribute("aria-hidden", active ? "false" : "true");
    });
    reelProgs.forEach(function (bar, i) {
      bar.classList.toggle("is-done", i < reelAct);
      bar.classList.remove("is-active");
      void bar.offsetWidth;
      if (i === reelAct) bar.classList.add("is-active");
    });
  }
  function scheduleReel() {
    if (reelTimer) { clearTimeout(reelTimer); reelTimer = null; }
    if (!reelPlaying || !reelInView || document.hidden || !reelFrame) return;
    reelTimer = setTimeout(function () {
      renderReel(reelAct + 1);
      scheduleReel();
    }, REEL_ACT_MS);
  }
  if (reelFrame) {
    reelBtns.forEach(function (btn) {
      btn.addEventListener("click", function () {
        renderReel(Number(btn.getAttribute("data-reel-btn")) || 0);
        scheduleReel();
      });
    });
    wireTablistKeyboard(reelBtns, function (btn) {
      renderReel(Number(btn.getAttribute("data-reel-btn")) || 0);
      scheduleReel();
    });
    if (reelToggle) {
      reelToggle.setAttribute("data-paused", reelPlaying ? "false" : "true");
      reelToggle.addEventListener("click", function () {
        reelPlaying = !reelPlaying;
        reelToggle.setAttribute("data-paused", reelPlaying ? "false" : "true");
        reelToggle.setAttribute("aria-label", t(reelPlaying ? "reel.pauseAria" : "reel.playAria", reelPlaying ? "Pause reel" : "Play reel"));
        renderReel(reelAct);
        scheduleReel();
      });
    }
    renderReel(0);
    scheduleReel();
  }

  /* 离屏与标签页隐藏时暂停首屏 RAF 与定时器，节约资源 */
  var homeSection = document.getElementById("home");
  var reelSection = document.getElementById("reel");
  if ("IntersectionObserver" in window) {
    if (homeSection) {
      new IntersectionObserver(function (entries) {
        var visible = entries[0] ? entries[0].isIntersecting : true;
        heroInView = visible;
        if (visible && !document.hidden) {
          startHeroLoop();
          scheduleNext();
        } else {
          stopHeroLoop();
          if (sceneTimer) { window.clearTimeout(sceneTimer); sceneTimer = null; }
        }
      }, { rootMargin: "200px" }).observe(homeSection);
    }
    if (reelSection && reelFrame) {
      new IntersectionObserver(function (entries) {
        reelInView = entries[0] ? entries[0].isIntersecting : true;
        reelFrame.setAttribute("data-playing", reelPlaying && reelInView ? "true" : "false");
        scheduleReel();
      }, { rootMargin: "120px" }).observe(reelSection);
    }
  }
  document.addEventListener("visibilitychange", function () {
    if (document.hidden) {
      stopHeroLoop();
      if (sceneTimer) { window.clearTimeout(sceneTimer); sceneTimer = null; }
      if (reelTimer) { clearTimeout(reelTimer); reelTimer = null; }
    } else {
      startHeroLoop();
      scheduleNext();
      scheduleReel();
    }
  });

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
