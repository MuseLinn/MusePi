/* MusePi 官网双语层：中 / EN。
 * 中文直接来自 HTML；首次加载时快照，切回中文即还原；英文来自 EN 表。 */
(function () {
  "use strict";

  var EN = {
    "a11y.skip": "Skip to main content",
    "brand.aria": "MusePi",
    "nav.aria": "Main navigation",
    "nav.preview": "Preview",
    "nav.capabilities": "Capabilities",
    "nav.opensource": "Open source",
    "nav.docs": "Docs",
    "nav.faq": "FAQ",
    "nav.cta": "Download",
    "nav.gh.aria": "GitHub repository",
    "lang.aria": "Language",
    "menu.aria": "Menu",

    "hero.phase": "Free open beta",
    "hero.title": 'Your <span class="mp-accent">AI partner</span>,<br />built past chat',
    "hero.sub":
      "Desktop, terminal and Android share one daemon and the same sessions: write code, run commands, browse, coordinate a bot team, and hot-reload plugins. Local-first, bring your own keys.",
    "hero.cta.dl": "Download desktop",
    "hero.cta.gh": "GitHub",
    "hero.cta.look": "Preview UI",
    "hero.term.aria": "Install commands",
    "hero.term.tabs": "Choose install method",
    "hero.term.copy": "Copy command",
    "dl.aria": "Choose another platform",
    "dl.group.desktop": "Desktop",
    "dl.group.mobile": "Mobile & terminal",
    "dl.mac.arch": "Apple Silicon · .dmg",
    "dl.tui.os": "Terminal TUI",
    "dl.tui.arch": "script / npm CLI",
    "dl.all.os": "All releases",
    "dl.all.arch": "incl. ARM64 · GitHub",
    "hero.strip.aria": "Platforms and highlights",
    "strip.android": "Android (Beta)",
    "strip.tui": "Terminal TUI",
    "strip.providers": "60+ providers",
    "strip.local": "Local-first",

    "demo.tabs.aria": "Preview scenes",
    "demo.tab.chat": "Workspace",
    "demo.tab.bots": "Bot team",
    "demo.tab.files": "Review & diff",
    "demo.tab.tui": "Terminal TUI",
    "demo.action.sandbox": "Open full sandbox",
    "demo.badge": "Interactive mock",
    "demo.caption":
      "Instant lightweight preview on desktop and mobile. Open the full sandbox link in the corner to drive the real renderer with local fixture data.",

    "mock.chat.sessions": "Sessions",
    "mock.chat.s1": "Group sidebar by date",
    "mock.chat.s2": "Wire GitHub stats",
    "mock.chat.s3": "Review PR #48 diff",
    "mock.chat.branch": "Branch",
    "mock.chat.user": "Group the session list into Today / Last 7 days without touching the row component.",
    "mock.chat.thinkLabel": "Thinking · 1.2s",
    "mock.chat.thinkBody": "Bucket sessions outside SessionRow so search results and unread indicators keep their contract.",
    "mock.chat.reply":
      "Wrapped the list with date buckets while keeping the row component intact. Adjust thinking effort on the right or fork from any node.",
    "mock.chat.input": "Ask a follow-up, quote files, or type / for skills…",
    "mock.chat.mem": "Memory on",
    "mock.chat.effort": "Effort",
    "mock.chat.ctx": "Context",
    "mock.chat.secret": "$MUSEPI_SECRET_GH",

    "mock.bots.roster": "Bot team · 4",
    "mock.bots.r1": "Coordinator",
    "mock.bots.r2": "Builder & tests",
    "mock.bots.r3": "Review & edge cases",
    "mock.bots.r4": "Research & notes",
    "mock.bots.relay": "Group relay · standing lane policy",
    "mock.bots.m1": "<code>@Coder</code> wire dynamic mobile links; <code>@Review</code> verify offline snapshot fallback.",
    "mock.bots.m2": "Split out <code>latestMobile</code> and preserved the committed snapshot on offline builds.",
    "mock.bots.capsule": "Coder ↔ Review · 2 DMs",
    "mock.bots.openDm": "Open",
    "mock.bots.dm1": "Manifest <code>.yml</code> files are excluded — only real installers are counted.",
    "mock.bots.dm2": "Confirmed. <code>.apk</code> builds roll up cleanly under Android.",
    "mock.bots.policy": "Tool calling mode",
    "mock.bots.policyHint": "Everyday tools stay direct; MCP runs inside scripts.",
    "mock.bots.faces": "Built-in faces",
    "mock.bots.facesHint": "Per-bot model, persona and computer permissions.",

    "mock.files.tree": "Workspace",
    "mock.files.quote": "Quote lines 20–21 to chat",
    "mock.files.quoted": "Quoted into composer",
    "mock.tui.replay": "Replay",
    "mock.tui.prompt": "Deploy now, or hop back to the desktop window to review?",

    "pet.kicker": "Companions · 3 systems",
    "pet.h2": "Spritesheet, pixel sprites & vector orbs — all built in",
    "pet.desc":
      "One complete companion system across three styles: the redesigned MusePi brand spritesheet, 6 crisp pixel sprites and accent-tinted vector contours, plus custom import and an in-app pixel editor.",
    "pet.states.aria": "Companion mood",
    "pet.state.idle": "Idle",
    "pet.state.working": "Working",
    "pet.state.happy": "Happy",
    "pet.state.sleep": "Sleep",
    "pet.stage.aria": "Animated MusePi companion stage",
    "pet.readoutHint": "Hover or click any companion; switch moods above to preview all three systems.",

    "cap.kicker": "Capabilities",
    "cap.h2": "Assembled for real workflows, not just a chat box",
    "cap.desc":
      "Every capability below is already shipped: branching sessions, a bot team, code and Office review, local encrypted secrets, and hot-reloaded plugins.",
    "cap.c1.title": "Sessions are a tree, not a log",
    "cap.c1.body":
      "Every message carries a parent node — fork, rewind or retry from anywhere with live context cost and normal / incognito / temporary memory modes.",
    "cap.c2.title": "Built-in bot team",
    "cap.c2.body":
      "82 built-in faces with independent models, personas and permissions; group relays stay tidy with collapsible bot-to-bot DM capsules.",
    "cap.c3.title": "Code, docs & Office quotes",
    "cap.c3.body":
      "One tab set for code, PR diffs, Markdown, PDF, and Word/Excel/PPT text — quotes jump straight back to the exact paragraph or cell.",
    "cap.c4.title": "Desktop, terminal, phone — one brain",
    "cap.c4.body":
      "Same sessions, settings and live jobs across every surface. Start a run on desktop, follow it in SSH TUI or LAN QR-paired Android (E2EE).",
    "cap.c5.title": "Code mode & watch routines",
    "cap.c5.body":
      "Four calling-style tiers (lane limits always hold), plus schedule and file/web watch triggers in one task that fires only on real change.",
    "cap.c6.title": "Hot-reload engine & local vault",
    "cap.c6.body":
      "Plugins, skills and external subagents share one lifecycle with live reload. Secrets stay encrypted locally and enter bash only as env vars.",
    "cap.eco": "Works with",

    "os.kicker": "Open source",
    "os.h2": "Shipping in the open, measured honestly",
    "os.desc":
      "Repo metrics are snapshotted at build time via GitHub Actions so visitors never hit rate limits. Download totals count real installers and binaries only — updater manifests are excluded.",
    "os.stat.dl": "Real downloads",
    "os.stat.rel": "Releases",
    "os.stat.npm": "npm last 30d",
    "os.chart.stars": "Star growth",
    "os.chart.starsSub": "Cumulative from stargazers timestamps",
    "os.chart.starsAria": "GitHub star growth chart",
    "os.chart.dl": "Monthly downloads",
    "os.chart.dlSub": "Installers & CLI binaries only (no manifests)",
    "os.chart.dlAria": "Monthly download chart",
    "os.platformAria": "Downloads by platform",
    "os.link.repo": "Source repo ↗",
    "os.link.releases": "Releases ↗",
    "os.link.issues": "Issues ↗",
    "os.link.docs": "Docs",
    "os.link.changelog": "Changelog",
    "os.recent": "Recent commits",
    "os.updated": "Updated on every build",
    "os.fullLog": "Full changelog",

    "plan.kicker": "Open source · Custom",
    "plan.h2": "Free & open source now; commercial plans TBD",
    "plan.desc":
      "MusePi is actively evolving under Apache-2.0 — free to use with your own API keys and local data. Hosted or advanced plans may come later, with scope and pricing <strong>still TBD</strong>. Already-free features stay free.",
    "plan.customTitle": "Custom work & deployment",
    "plan.customSub": "Need workflow customization, plugin integration or private deployment? Reach out directly by email.",
    "plan.copy": "Copy email",
    "plan.send": "Email me",

    "faq.kicker": "FAQ",
    "faq.h2": "Common questions",
    "faq.q1": "Is MusePi free? Do you take custom work?",
    "faq.a1":
      "All core capabilities are free and open source under Apache-2.0 right now; future commercial offerings are TBD. For custom builds, integrations or private deployment, email <code>universe_yuan@icloud.com</code>.",
    "faq.q2": "Which platforms are supported? What if Linux AppImage fails to start?",
    "faq.a2":
      "Desktop ships for macOS (Apple Silicon), Windows 10/11 (x64 / ARM64) and Linux (.AppImage / .deb, x64 / ARM64); Android arm64 APKs ship under <code>mobile-v*</code> (beta); HarmonyOS NEXT is still in progress. AppImage needs <code>libfuse.so.2</code> — on FUSE 3-only systems use <code>APPIMAGE_EXTRACT_AND_RUN=1</code> or install the <code>.deb</code>.",
    "faq.q3": "Do I need my own API keys? Is my data local?",
    "faq.a3":
      "Yes — 60+ providers plus local models, billed straight to your provider with zero markup. Sessions and settings live locally by default, Android pairs over LAN QR with E2EE, and <code>MUSEPI_NO_AUTO_UPDATE=1</code> disables update checks.",
    "faq.q4": "What is the fastest way to try MusePi?",
    "faq.a4":
      "Grab a desktop installer from the top menu, or install the terminal CLI via <code>install.sh</code>, <code>install.ps1</code> or <code>npm install -g @musepi/pi-coding-agent</code> (prebuilt binaries need no runtime; source builds need Bun 1.5.0+).",
    "faq.q5": "Why is the download count lower than raw GitHub API totals?",
    "faq.a5":
      "The desktop auto-updater frequently polls <code>latest*.yml</code>, <code>update-manifest.json</code> and checksum files. Those metadata hits aren't real downloads, so we exclude them and only count installers, APKs, extension zips and CLI binaries.",

    "cta.h2": "Run it on the machines you already use",
    "cta.sub": "macOS, Windows, Linux, Android (beta) and terminal TUI.",
    "cta.dl": "Download latest",
    "cta.gh": "View on GitHub",

    "footer.tag": "A local-first open-source AI workspace: desktop, terminal and Android sharing one brain.",
    "footer.aria": "Footer navigation",
    "footer.colProduct": "Product",
    "footer.sandbox": "Full sandbox",
    "footer.custom": "Open source & custom",
    "footer.colRes": "Resources",
    "footer.changelog": "Changelog",
    "footer.contrib": "Contributing",
    "footer.colStart": "Support",
    "footer.email": "Email",
    "footer.fine": "Upstream MIT notice retained · Name and logo excluded from Apache-2.0 grant.",
  };

  var HEAD_EN = {
    title: "MusePi — Your AI partner, built past chat",
    description:
      "Local-first, Apache-2.0 open-source AI workspace: desktop, terminal TUI and Android companion (beta) share one daemon, built-in bot team and hot-reloading Cordis engine.",
  };

  var JS = {
    "plan.copied": { zh: "已复制", en: "Copied" },
    "mock.bots.openDm": { zh: "展开", en: "Open" },
    "mock.bots.closeDm": { zh: "收起", en: "Hide" },
    "os.noData": { zh: "暂无趋势数据", en: "No data yet" },
    "os.other": { zh: "扩展/其他", en: "Other" },
  };

  var nodes = [];
  document.querySelectorAll("[data-i18n]").forEach(function (el) {
    nodes.push({ el: el, key: el.getAttribute("data-i18n"), kind: "html", zh: el.innerHTML });
  });
  document.querySelectorAll("[data-i18n-aria]").forEach(function (el) {
    nodes.push({ el: el, key: el.getAttribute("data-i18n-aria"), kind: "aria", zh: el.getAttribute("aria-label") || "" });
  });

  var metaDesc = document.querySelector('meta[name="description"]');
  var metaOgTitle = document.querySelector('meta[property="og:title"]');
  var metaOgDesc = document.querySelector('meta[property="og:description"]');
  var headZh = {
    title: document.title,
    description: metaDesc ? metaDesc.getAttribute("content") || "" : "",
    ogTitle: metaOgTitle ? metaOgTitle.getAttribute("content") || "" : "",
    ogDescription: metaOgDesc ? metaOgDesc.getAttribute("content") || "" : "",
  };

  var current = "zh";
  function apply(lang) {
    current = lang === "en" ? "en" : "zh";
    var useEn = current === "en";
    nodes.forEach(function (n) {
      var val = useEn ? EN[n.key] : n.zh;
      if (n.kind === "html") n.el.innerHTML = val != null ? val : n.zh;
      else n.el.setAttribute("aria-label", val != null ? val : n.zh);
    });
    document.documentElement.lang = useEn ? "en" : "zh-CN";
    document.title = useEn ? HEAD_EN.title : headZh.title;
    if (metaDesc) metaDesc.setAttribute("content", useEn ? HEAD_EN.description : headZh.description);
    if (metaOgTitle) metaOgTitle.setAttribute("content", useEn ? HEAD_EN.title : headZh.ogTitle);
    if (metaOgDesc) metaOgDesc.setAttribute("content", useEn ? HEAD_EN.description : headZh.ogDescription);
    document.querySelectorAll(".mp-lang-opt").forEach(function (b) {
      var active = b.getAttribute("data-lang") === current;
      b.classList.toggle("is-active", active);
      b.setAttribute("aria-pressed", active ? "true" : "false");
    });
  }

  window.MPI18N = {
    lang: function () { return current; },
    t: function (key) {
      var entry = JS[key];
      if (!entry) return key;
      return current === "en" ? entry.en : entry.zh;
    },
  };

  document.querySelectorAll(".mp-lang-opt").forEach(function (b) {
    b.addEventListener("click", function () {
      var lang = b.getAttribute("data-lang") === "en" ? "en" : "zh";
      apply(lang);
      try { localStorage.setItem("musepi-lang", lang); } catch (e) {}
      document.dispatchEvent(new CustomEvent("mp:lang", { detail: { lang: lang } }));
    });
  });

  var initial = "zh";
  try {
    var q = new URLSearchParams(location.search).get("lang");
    var saved = localStorage.getItem("musepi-lang");
    if (q === "en" || q === "zh") initial = q;
    else if (saved === "en" || saved === "zh") initial = saved;
  } catch (e) {}
  apply(initial);
})();
