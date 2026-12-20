// The floating computer-use identity bar (#W326): a small always-on-top,
// transparent, unfocusable pill at the top-center of the primary display
// naming who currently holds a computer lease (bot face initial + name +
// app + held-for duration) with Stop / Stop all buttons. `focusable:
// false` so it never steals the cursor, `setContentProtection(true)` so
// it never appears inside a Bot's own screenshot. Mirrors the dsbot
// computer-indicator shape, adapted to the holders payload
// ({botId,name,appKey,appName,sinceTs,level}): sanitize on the way in,
// render a single-row pill (overflow ellipsizes), hide when empty.
/* eslint-disable @typescript-eslint/no-require-imports -- plain main-process CJS */
"use strict";

function escapeHtml(value) {
	return String(value ?? "")
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;");
}

// Verified avatar snapshots only: a strict PNG/JPEG/WebP base64 data URL,
// bounded in size. No SVG (script-capable), remote URL or raw markup ever
// reaches the indicator page; the renderer inserts it only as an escaped
// <img src>. Must match apps/desktop/src/lib/cua-avatar.ts.
const MAX_AVATAR_DATA_URL = 160 * 1024;
const AVATAR_DATA_URL = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/;
const AVATAR_PRESETS = new Set(["orbs", "pet", "pixel", "hex", "spark", "punk", "aora", "photo"]);
const AVATAR_STATES = new Set([
	"listening",
	"working",
	"searching",
	"solving",
	"composing",
	"shaping",
	"waiting",
]);

function sanitizeAvatarDataUrl(value) {
	if (typeof value !== "string" || value.length === 0 || value.length > MAX_AVATAR_DATA_URL) return undefined;
	return AVATAR_DATA_URL.test(value) ? value : undefined;
}

/**
 * What the bar may put on a row: ids and text from the holders payload,
 * an optional hex color, timestamps as numbers. Anything else is dropped
 * before it reaches the page (the page is a data URL with a preload
 * bridge, so untrusted strings never become markup).
 */
function sanitizeEntry(entry) {
	if (entry === null || typeof entry !== "object") return null;
	const clean = {};
	for (const key of ["botId", "name", "appKey", "appName", "task", "level"]) {
		if (entry[key] !== undefined && entry[key] !== null) clean[key] = String(entry[key]);
	}
	if (!clean.botId && !clean.name && !clean.appName) return null;
	if (typeof entry.sinceTs === "number" && Number.isFinite(entry.sinceTs)) clean.sinceTs = entry.sinceTs;
	if (typeof entry.color === "string" && /^#[0-9a-fA-F]{3,8}$/.test(entry.color)) clean.color = entry.color;
	if (clean.level === "waiting") clean.waiting = true;
	const avatarDataUrl = sanitizeAvatarDataUrl(entry.avatarDataUrl);
	if (avatarDataUrl) {
		clean.avatarDataUrl = avatarDataUrl;
		if (typeof entry.avatarState === "string" && AVATAR_STATES.has(entry.avatarState)) {
			clean.avatarState = entry.avatarState;
		}
		if (typeof entry.avatarPreset === "string" && AVATAR_PRESETS.has(entry.avatarPreset)) {
			clean.avatarPreset = entry.avatarPreset;
		}
	}
	return clean;
}

function indicatorHtml(entries, labels = {}) {
	const stop = labels.stop ?? "Stop";
	const stopAll = labels.stopAll ?? "Stop all";
	const letGo = labels.letGo ?? "Let it continue";
	const operating = labels.state ?? "AI is operating the desktop";
	const waiting = labels.waiting ?? "AI is waiting";
	const status = entries.length > 0 && entries.every(item => item.waiting) ? waiting : operating;
	const liveColor = entries.find(item => item.color)?.color ?? "#4c8dff";
	const hasAvatarImage = entry => typeof entry.avatarDataUrl === "string";
	const avatarAttrs = entry =>
		`${hasAvatarImage(entry) ? ' data-avatar-image="true"' : ""}${
			entry.avatarState ? ` data-avatar-state="${escapeHtml(entry.avatarState)}"` : ""
		}${entry.avatarPreset ? ` data-avatar-preset="${escapeHtml(entry.avatarPreset)}"` : ""}`;
	const avatarInner = entry =>
		hasAvatarImage(entry)
			? `<img class="ava-img" src="${escapeHtml(entry.avatarDataUrl)}" alt="" draggable="false">`
			: escapeHtml(String(entry.name ?? entry.botId ?? "?").slice(0, 1));
	const avatar = entry =>
		`<span class="ava${hasAvatarImage(entry) ? " ava--image" : ""}"${avatarAttrs(entry)} style="background:${
			hasAvatarImage(entry) ? "transparent" : escapeHtml(entry.color ?? "#8a8f98")
		}" aria-hidden="true">${avatarInner(entry)}</span>`;
	const duration = entry =>
		typeof entry.sinceTs === "number" ? `<span class="dur" data-since="${entry.sinceTs}">0:00</span>` : "";
	const row = entry => {
		const name = entry.name ?? entry.botId ?? "";
		const action = entry.waiting
			? `<button class="go" data-act="letgo:${escapeHtml(entry.botId ?? "")}" aria-label="${escapeHtml(letGo)} ${escapeHtml(name)}">${escapeHtml(letGo)}</button>`
			: `<button class="stop" data-act="stop:${escapeHtml(entry.botId ?? "")}" aria-label="${escapeHtml(stop)} ${escapeHtml(name)}" title="${escapeHtml(stop)}"><span class="sq"></span></button>`;
		return `
    <span class="entry">${avatar(entry)}<span class="text"><b>${escapeHtml(name)}</b>${entry.appName ? `<i>${escapeHtml(entry.appName)}</i>` : ""}</span>${duration(entry)}${action}</span>`;
	};
	const rows = entries.map((entry, index) => `${index > 0 ? '<span class="sep" aria-hidden="true"></span>' : ""}${row(entry)}`).join("");
	const stopAllBtn =
		entries.filter(entry => !entry.waiting).length > 1
			? `<button class="all" data-act="stopall:" aria-label="${escapeHtml(stopAll)}">${escapeHtml(stopAll)}</button>`
			: "";
	// Single-holder capsule form (#W384/#W562): the bot's real face hangs
	// centred above the capsule as a 40px transparent PNG with no ring/crop,
	// clear of the text band (#W562); the fallback monogram keeps the small
	// coloured disc. The pill carries the single status sentence
	// ("AI is operating the desktop"), the holder's task (app name when no
	// task), the timer, and Stop. Waiting rows use the multi-row layout.
	const solo = entries.length === 1 && !entries[0].waiting ? entries[0] : null;
	const soloName = solo ? solo.name ?? solo.botId ?? "" : "";
	const soloText = solo ? solo.task || solo.appName || "" : "";
	const barLabel = solo
		? [status, soloName, soloText].filter(Boolean).join(" · ")
		: `${status}${entries.length > 1 ? ` · ${entries.length}` : ""}`;
	const statusChip = `<span class="status">${escapeHtml(status)}</span>`;
	const soloInner = solo
		? `<span class="hang${hasAvatarImage(solo) ? " hang--image" : ""}"${avatarAttrs(solo)} style="background:${
				hasAvatarImage(solo) ? "transparent" : escapeHtml(solo.color ?? "#8a8f98")
			}" title="${escapeHtml(soloName)}" aria-hidden="true">${avatarInner(solo)}</span><span class="live" aria-hidden="true"></span>${statusChip}${
				soloText
					? `<span class="sep" aria-hidden="true"></span><span class="text-main" title="${escapeHtml(soloText)}">${escapeHtml(soloText)}</span>`
					: ""
			}${duration(solo)}<button class="stop" data-act="stop:${escapeHtml(solo.botId ?? "")}" aria-label="${escapeHtml(stop)} ${escapeHtml(soloName)}" title="${escapeHtml(stop)}"><span class="sq"></span></button>`
		: "";
	return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'"><style>
:root{color-scheme:light dark}
body{margin:0;background:transparent;overflow:hidden;font:12.5px -apple-system,"PingFang SC","Microsoft YaHei",sans-serif;-webkit-app-region:no-drag;user-select:none}
.bar{box-sizing:border-box;display:inline-flex;flex-wrap:wrap;align-items:center;gap:6px 8px;min-height:36px;white-space:normal;padding:4px 12px;margin:4px 12px;border-radius:18px;position:relative;--bar-bg:rgba(255,255,255,.92);backdrop-filter:blur(14px) saturate(1.6);-webkit-backdrop-filter:blur(14px) saturate(1.6);font-size:12.5px;max-width:calc(100vw - 26px)}
.bar--solo{flex-wrap:nowrap;white-space:nowrap;height:36px;padding:0 12px;border-radius:999px;margin-top:44px}
.hang{position:absolute;top:-28px;left:50%;transform:translateX(-50%);width:28px;height:28px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;color:#fff;font-size:12px;font-weight:700;border:2px solid var(--bar-bg);box-shadow:0 2px 8px rgba(0,0,0,.25);z-index:1}
.hang--image{top:-33px;width:40px;height:40px;display:block;border:0;border-radius:0;box-shadow:none;background:transparent!important;overflow:visible;color:transparent;font-size:0;line-height:0}
.hang--image .ava-img{width:100%;height:100%;border-radius:0;object-fit:contain}
.ava--image{background:transparent!important;overflow:hidden}
.ava-img{display:block;width:100%;height:100%;border-radius:50%;object-fit:cover;pointer-events:none}
.text-main{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:200px;font-weight:500;font-size:12px;opacity:.82}
.status{flex:none;max-width:190px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600;font-size:12px;letter-spacing:-.005em}
@media (prefers-color-scheme:light){.bar{--bar-bg:rgba(255,255,255,.92);background:rgba(255,255,255,.92);border:1px solid rgba(0,0,0,.3);box-shadow:inset 0 1px 0 rgba(255,255,255,.6),0 6px 24px rgba(0,0,0,.14);color:#1c1c1e}.bar i,.go{color:#555}.dur{color:#555}}
@media (prefers-color-scheme:dark){.bar{--bar-bg:rgba(30,30,32,.88);background:rgba(30,30,32,.88);border:1px solid rgba(255,255,255,.22);box-shadow:inset 0 1px 0 rgba(255,255,255,.14),0 6px 24px rgba(0,0,0,.4);color:#f2f2f7}.bar i{color:#aaa}.dur{color:#aaa}.go{color:#0a84ff}}
@media (prefers-reduced-transparency:reduce){.bar{backdrop-filter:none;-webkit-backdrop-filter:none}}
.live{flex:none;width:7px;height:7px;border-radius:50%;background:var(--live,#4c8dff);box-shadow:0 0 0 3px color-mix(in srgb,var(--live,#4c8dff) 24%,transparent)}
.sep{flex:none;width:1px;height:14px;background:currentColor;opacity:.2}
.entry{display:flex;flex:0 1 auto;align-items:center;gap:6px;min-width:0}
.ava{flex:none;width:18px;height:18px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;color:#fff;font-size:9px;font-weight:700}
.text{display:flex;align-items:baseline;gap:5px;min-width:0;overflow:hidden}
.text b{font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.text i{font-style:normal;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:110px;opacity:.8}
.dur{flex:none;font-variant-numeric:tabular-nums;opacity:.8;font-size:11.5px}
.stop{flex:none;width:22px;height:22px;border:0;border-radius:50%;background:rgba(128,128,128,.2);color:inherit;cursor:pointer;display:inline-flex;align-items:center;justify-content:center}
.sq{width:8px;height:8px;border-radius:2px;background:currentColor}
.stop:hover{background:#ff453a;color:#fff}
.go,.all{flex:none;border-radius:999px;padding:3px 10px;font:inherit;font-size:12px;cursor:pointer;white-space:nowrap;border:1px solid transparent}
.go{background:rgba(10,132,255,.16);border-color:rgba(10,132,255,.32);color:#0a84ff}
.all{background:rgba(255,69,58,.12);border-color:rgba(255,69,58,.3);color:#ff453a}
</style></head><body onclick="const a=event.target.closest('[data-act]')?.dataset?.act;if(a&&window.computerIndicator){const i=a.indexOf(':');computerIndicator.act(a.slice(0,i),a.slice(i+1)||null)}"><div class="bar${solo ? " bar--solo" : ""}" role="group" aria-label="${escapeHtml(barLabel)}" style="--live:${escapeHtml(liveColor)}">${solo ? soloInner : `<span class="live" aria-hidden="true"></span>${statusChip}<span class="sep" aria-hidden="true"></span>${rows}${stopAllBtn}`}</div><script>
function fmt(s){s=Math.max(0,Math.floor(s));var h=Math.floor(s/3600),m=Math.floor(s%3600/60),x=s%60;return h>0?h+':'+String(m).padStart(2,'0')+':'+String(x).padStart(2,'0'):m+':'+String(x).padStart(2,'0')}
function tick(){var n=Date.now();document.querySelectorAll('[data-since]').forEach(function(el){el.textContent=fmt((n-Number(el.dataset.since))/1000)})}
tick();setInterval(tick,1000);
</script></body></html>`;
}

/**
 * @param {{
 *   BrowserWindow: new (options: object) => object,
 *   screen: { getPrimaryDisplay: () => { workAreaSize: { width: number, height: number }, workArea: { x: number, y: number } } },
 *   platform?: NodeJS.Platform,
 *   ipcMain?: { on: (channel: string, listener: (event: { sender: object }, ...args: any[]) => void) => void },
 *   preload?: string,
 *   onAction?: (action: string, botId: string | null) => void,
 *   log?: Pick<Console, 'warn'>,
 * }} options
 */
function createComputerIndicator({
	BrowserWindow,
	screen,
	platform = process.platform,
	ipcMain,
	preload,
	onAction = () => {},
	log = console,
}) {
	let win = null;
	// One listener for the indicator's whole life: a listener per open()
	// would multiply each click on reopen. The sender check pins it to
	// the current window.
	ipcMain?.on?.("cua:indicator-act", (event, action, botId) => {
		if (event?.sender !== win?.webContents) return;
		onAction(String(action ?? ""), botId === "" || botId === undefined || botId === null ? null : String(botId));
	});
	let entries = [];
	let labels = {};
	let lastSignature = null;
	// Fit the transparent window to the pill: only the pill is painted, so
	// the window shrinks to its width and stays centered on the primary
	// work area (single-row ellipsis when it would outgrow the screen).
	const fit = async () => {
		try {
			const metrics = await win?.webContents?.executeJavaScript(
				"(() => { const b = document.querySelector('.bar'); if (!b) return null; const h = b.querySelector('.hang'); const br = b.getBoundingClientRect(); const hr = h ? h.getBoundingClientRect() : null; const cs = getComputedStyle(b); const left = Math.min(br.left, hr ? hr.left : br.left); const right = Math.max(br.right, hr ? hr.right : br.right); const top = Math.min(br.top, hr ? hr.top : br.top); const bottom = Math.max(br.bottom, hr ? hr.bottom : br.bottom); return { width: Math.ceil(right - left), height: Math.ceil(br.height), top: Math.floor(top), bottom: Math.ceil(bottom), marginBottom: parseFloat(cs.marginBottom) || 0, hangTop: hr ? Math.floor(hr.top) : null, hangBottom: hr ? Math.ceil(hr.bottom) : null }; })()",
			);
			const info = metrics && typeof metrics === "object" ? metrics : null;
			const measured = typeof metrics === "number" ? metrics : info && typeof info.width === "number" ? info.width : 0;
			if (win === null || measured <= 0) return;
			const area = screen.getPrimaryDisplay();
			const full = Math.min(measured + 24, area.workAreaSize.width - 16);
			const solo = entries.length === 1 && !entries[0].waiting;
			const measuredHeight = info && typeof info.height === "number" ? info.height : 36;
			const contentBottom = info && typeof info.bottom === "number" ? info.bottom : measuredHeight;
			const marginBottom = info && typeof info.marginBottom === "number" ? info.marginBottom : 4;
			const height = solo ? Math.max(62, Math.ceil(contentBottom + marginBottom + 4)) : Math.max(48, Math.ceil(measuredHeight) + 12);
			win.setBounds({
				width: full,
				height,
				x: Math.round(area.workArea.x + (area.workAreaSize.width - full) / 2),
				y: area.workArea.y + 8,
			});
		} catch {}
	};
	const open = () => {
		if (win !== null) return;
		const area = screen.getPrimaryDisplay();
		const width = area.workAreaSize.width - 64;
		win = new BrowserWindow({
			width,
			// 88px accommodates the enlarged 40px solo hanging face above the
			// 44px-top capsule; fit() then measures the live DOM for rows/waiting.
			height: 88,
			x: Math.round(area.workArea.x + (area.workAreaSize.width - width) / 2),
			y: area.workArea.y + 8,
			frame: false,
			transparent: true,
			alwaysOnTop: true,
			focusable: false,
			resizable: false,
			movable: false,
			skipTaskbar: true,
			hasShadow: false,
			show: false,
			...(platform === "darwin" ? { type: "panel" } : {}),
			webPreferences: { sandbox: true, preload },
		});
		// The bar must never appear inside a screenshot a Bot receives.
		try {
			win.setContentProtection(true);
		} catch (error) {
			log.warn(
				`MusePi: the computer indicator could not hide from screenshots: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
		// A macOS panel can join fullscreen spaces while the app keeps its Dock icon.
		try {
			win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
		} catch {}
		win.once("ready-to-show", () => {
			win?.showInactive();
		});
		win.on("closed", () => {
			win = null;
			lastSignature = null;
		});
		const page = indicatorHtml(entries, labels);
		const openingSignature = lastSignature;
		win
			.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(page)}`)
			.then(fit)
			.catch(error => {
				if (lastSignature === openingSignature) lastSignature = null;
				log.warn(
					`MusePi: the computer indicator did not load: ${error instanceof Error ? error.message : String(error)}`,
				);
			});
	};
	const close = () => {
		lastSignature = null;
		if (win === null) return;
		const closing = win;
		win = null;
		try {
			closing.close();
		} catch (error) {
			log.warn(
				`MusePi: the computer indicator did not close: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
	};
	return {
		/** Re-render the bar; empty entries hide the window, entries show it. */
		update(next, nextLabels) {
			entries = (Array.isArray(next?.rows) ? next.rows : Array.isArray(next) ? next : [])
				.map(sanitizeEntry)
				.filter(Boolean);
			labels = nextLabels ?? next?.labels ?? {};
			if (entries.length === 0) {
				close();
				return;
			}
			const signature = JSON.stringify({ entries, labels });
			if (win !== null && signature === lastSignature) return;
			lastSignature = signature;
			if (win === null) {
				open();
				return;
			}
			try {
				Promise.resolve(
					win.webContents?.loadURL(
						`data:text/html;charset=utf-8,${encodeURIComponent(indicatorHtml(entries, labels))}`,
					),
				)
					.then(fit)
					.catch(error => {
						if (lastSignature === signature) lastSignature = null;
						log.warn(
							`MusePi: the computer indicator did not update: ${error instanceof Error ? error.message : String(error)}`,
						);
					});
			} catch (error) {
				if (lastSignature === signature) lastSignature = null;
				log.warn(
					`MusePi: the computer indicator did not update: ${error instanceof Error ? error.message : String(error)}`,
				);
			}
		},
		dispose() {
			entries = [];
			close();
		},
	};
}

module.exports = { createComputerIndicator, indicatorHtml, sanitizeEntry };
