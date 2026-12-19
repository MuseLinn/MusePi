import { describe, expect, test } from "bun:test";
import { createRequire } from "node:module";

/**
 * Computer-use identity indicator (#W326): the floating holders bar is an
 * Electron main-process module (computer-indicator.cjs) fed by injected
 * BrowserWindow/screen/ipcMain — driven here with fakes, mirroring the
 * dsbot reference test's approach. Pins: empty hides (no window), the
 * window opts (transparent/always-on-top/unfocusable), content
 * protection, entry sanitization (markup never reaches the page raw),
 * signature dedupe, and Stop forwarding pinned to the current window.
 */

interface ComputerIndicatorModule {
	createComputerIndicator(options: Record<string, unknown>): {
		update(rows: unknown): void;
		dispose(): void;
	};
	indicatorHtml(entries: unknown[], labels: Record<string, string>): string;
	sanitizeEntry(entry: unknown): Record<string, unknown> | null;
}
const { createComputerIndicator, indicatorHtml, sanitizeEntry } = createRequire(import.meta.url)(
	"../electron/computer-indicator.cjs",
) as ComputerIndicatorModule;

function makeHarness(options: { metrics?: unknown; executeJavaScript?: (script: string) => Promise<unknown> } = {}) {
	const windows: Array<Record<string, unknown>> = [];
	const handlers = new Map<string, (event: unknown, ...args: unknown[]) => void>();
	class FakeWindow {
		opts: Record<string, unknown>;
		webContents: Record<string, unknown>;
		protection = 0;
		closed = false;
		loads = 0;
		scripts: string[] = [];
		boundsCalls: Array<Record<string, number>> = [];
		constructor(opts: Record<string, unknown>) {
			this.opts = opts;
			this.webContents = {
				executeJavaScript: async (script: string) => {
					this.scripts.push(String(script));
					if (options.executeJavaScript) return options.executeJavaScript(String(script));
					return options.metrics ?? 320;
				},
				loadURL: async () => {
					this.loads++;
				},
				once: () => {},
				on: () => {},
			};
			windows.push(this as unknown as Record<string, unknown>);
		}
		loadURL() {
			this.loads++;
			return Promise.resolve();
		}
		setContentProtection() {
			this.protection++;
		}
		setVisibleOnAllWorkspaces() {}
		setBounds(bounds: Record<string, number>) {
			this.boundsCalls.push(bounds);
		}
		once() {}
		on() {}
		showInactive() {}
		close() {
			this.closed = true;
		}
	}
	const screen = {
		getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0 }, workAreaSize: { width: 1920, height: 1040 } }),
	};
	const ipcMain = {
		on: (channel: string, fn: (event: unknown, ...args: unknown[]) => void) => handlers.set(channel, fn),
	};
	const actions: Array<[string, string | null]> = [];
	const indicator = createComputerIndicator({
		BrowserWindow: FakeWindow as never,
		screen: screen as never,
		platform: "win32",
		ipcMain: ipcMain as never,
		preload: "fake-preload.cjs",
		onAction: (action: string, botId: string | null) => actions.push([action, botId]),
		log: { warn: () => {} },
	});
	return { windows, handlers, actions, indicator };
}

const entry = {
	botId: "bot-1",
	name: "鲸娘",
	appKey: "chrome",
	appName: "Chrome",
	sinceTs: 1_700_000_000_000,
	level: "holding",
};
const AVATAR_PNG =
	"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=";

describe("computer indicator window lifecycle", () => {
	test("empty entries never open a window", () => {
		const h = makeHarness();
		h.indicator.update([]);
		h.indicator.update([]);
		expect(h.windows).toHaveLength(0);
	});

	test("holders open a transparent unfocusable content-protected window", async () => {
		const h = makeHarness();
		h.indicator.update([entry]);
		expect(h.windows).toHaveLength(1);
		const win = h.windows[0] as unknown as { opts: Record<string, unknown>; protection: number };
		expect(win.opts.transparent).toBe(true);
		expect(win.opts.alwaysOnTop).toBe(true);
		expect(win.opts.focusable).toBe(false);
		expect(win.opts.frame).toBe(false);
		expect(win.opts.height).toBe(88);
		expect(win.protection).toBe(1);
		// Identical snapshot re-renders nothing (signature dedupe).
		h.indicator.update([entry]);
		await Bun.sleep(10);
		expect(h.windows).toHaveLength(1);
	});
});

describe("computer indicator actions", () => {
	test("Stop clicks forward only from the indicator window itself", () => {
		const h = makeHarness();
		h.indicator.update([entry]);
		const act = h.handlers.get("cua:indicator-act");
		const sender = (h.windows[0] as unknown as { webContents: unknown }).webContents;
		act?.({ sender: {} }, "stop", "bot-1");
		expect(h.actions).toEqual([]);
		act?.({ sender }, "stop", "bot-1");
		act?.({ sender }, "stopall", null);
		expect(h.actions).toEqual([
			["stop", "bot-1"],
			["stopall", null],
		]);
	});
});

describe("sanitizeEntry + indicatorHtml", () => {
	test("keeps only the holders shape fields", () => {
		expect(sanitizeEntry({ ...entry, evil: "<script>", color: "red" })).toEqual({
			botId: "bot-1",
			name: "鲸娘",
			appKey: "chrome",
			appName: "Chrome",
			level: "holding",
			sinceTs: entry.sinceTs,
		});
		expect(sanitizeEntry(null)).toBeNull();
		expect(sanitizeEntry({})).toBeNull();
	});

	test("the page names the holder, its app, duration and Stop, escaped", () => {
		const html = indicatorHtml([sanitizeEntry({ ...entry, name: "<b>x</b>" }) as never], {});
		expect(html).toContain("&lt;b&gt;x&lt;/b&gt;");
		expect(html).not.toContain("<b>x</b>");
		expect(html).toContain("Chrome");
		expect(html).toContain('data-since="1700000000000"');
		expect(html).toContain('data-act="stop:bot-1"');
		// W546: the capsule is also the one OS status surface.
		expect(html).toContain("AI is operating the desktop");
		expect(html).toContain('role="group"');
		expect(html).toContain('aria-label="AI is operating the desktop · &lt;b&gt;x&lt;/b&gt; · Chrome"');
		expect(html).toContain('aria-label="Stop &lt;b&gt;x&lt;/b&gt;"');
	});

	test("two holders get Stop all; a waiting holder gets Let it continue", () => {
		const two = indicatorHtml([entry, { ...entry, botId: "bot-2", name: "砥柱" }].map(sanitizeEntry) as never[], {});
		expect(two).toContain('data-act="stopall:"');
		expect(two).toContain("AI is operating the desktop");
		const waiting = indicatorHtml([sanitizeEntry({ ...entry, level: "waiting" }) as never], {});
		expect(waiting).toContain('data-act="letgo:bot-1"');
		expect(waiting).toContain("AI is waiting");
	});

	test("localized state/waiting labels and holder color drive the capsule", () => {
		const labels = { state: "AI 正在操作桌面", waiting: "AI 正在等待", stop: "停止" };
		const running = indicatorHtml(
			[sanitizeEntry({ ...entry, color: "#4f7cff", task: "整理发布说明" }) as never],
			labels,
		);
		expect(running).toContain("AI 正在操作桌面");
		expect(running).toContain("整理发布说明");
		expect(running).toContain("--live:#4f7cff");
		expect(running).toContain('aria-label="停止 鲸娘"');
		const waiting = indicatorHtml([sanitizeEntry({ ...entry, level: "waiting", color: "#4f7cff" }) as never], labels);
		expect(waiting).toContain("AI 正在等待");
		expect(waiting).not.toContain('class="hang"');
		const mixed = indicatorHtml(
			[sanitizeEntry(entry) as never, sanitizeEntry({ ...entry, botId: "bot-2", level: "waiting" }) as never],
			labels,
		);
		expect(mixed).toContain("AI 正在操作桌面");
		expect(mixed).toContain('data-act="letgo:bot-2"');
	});

	// #W384 single-holder capsule form: hanging disc + status + task slot; the
	// multi-holder and waiting rows above keep their row form.
	test("single holder hangs the disc and shows the status plus task line", () => {
		const html = indicatorHtml([sanitizeEntry({ ...entry, task: "整理发布说明" }) as never], {});
		expect(html).toContain("bar--solo");
		expect(html).toContain('class="hang"');
		expect(html).toContain("整理发布说明");
		expect(html).toContain("AI is operating the desktop");
		expect(html).toContain('class="live"');
		expect(html).toContain('data-act="stop:bot-1"');
		// The row format (avatar + name) is gone in solo form.
		expect(html).not.toContain('class="entry"');
	});

	test("single holder without a task falls back to the app name", () => {
		const html = indicatorHtml([sanitizeEntry(entry) as never], {});
		expect(html).toContain("bar--solo");
		expect(html).toContain("Chrome");
	});

	test("sanitizeEntry keeps a task string and still drops unknown fields", () => {
		expect(sanitizeEntry({ ...entry, task: "写周报", evil: 1 })).toMatchObject({ task: "写周报" });
		expect((sanitizeEntry({ ...entry, task: "写周报" }) as Record<string, unknown>).evil).toBeUndefined();
	});

	test("keeps only validated avatar image data URLs, state and preset metadata", () => {
		expect(
			sanitizeEntry({
				...entry,
				avatarDataUrl: AVATAR_PNG,
				avatarState: "waiting",
				avatarPreset: "aora",
				avatar: "aora/pig",
				activity: { working: true },
				botKnown: true,
			}),
		).toEqual({
			botId: "bot-1",
			name: "鲸娘",
			appKey: "chrome",
			appName: "Chrome",
			level: "holding",
			sinceTs: entry.sinceTs,
			avatarDataUrl: AVATAR_PNG,
			avatarState: "waiting",
			avatarPreset: "aora",
		});
		for (const bad of [
			"https://example.com/a.png",
			"javascript:alert(1)",
			"data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
			"data:text/html;base64,PGgxPmhpPC9oMT4=",
			"data:image/png;base64,<script>",
			'data:image/png;base64,AAAA"><script>',
			`data:image/png;base64,${"A".repeat(160 * 1024 + 1)}`,
		]) {
			expect(
				(sanitizeEntry({ ...entry, avatarDataUrl: bad }) as Record<string, unknown>).avatarDataUrl,
			).toBeUndefined();
		}
		// Unknown state/preset labels are dropped even with a valid image.
		expect(sanitizeEntry({ ...entry, avatarDataUrl: AVATAR_PNG, avatarState: "evil", avatarPreset: "svg" })).toEqual({
			botId: "bot-1",
			name: "鲸娘",
			appKey: "chrome",
			appName: "Chrome",
			level: "holding",
			sinceTs: entry.sinceTs,
			avatarDataUrl: AVATAR_PNG,
		});
	});

	test("renders validated avatars as escaped img in solo capsule and multi rows, monogram only as fallback", () => {
		const solo = indicatorHtml(
			[
				sanitizeEntry({
					...entry,
					avatarDataUrl: AVATAR_PNG,
					avatarState: "working",
					avatarPreset: "orbs",
				}) as never,
			],
			{},
		);
		expect(solo).toContain('class="hang hang--image"');
		expect(solo).toContain('data-avatar-image="true"');
		expect(solo).toContain('data-avatar-state="working"');
		expect(solo).toContain('data-avatar-preset="orbs"');
		expect(solo).toContain(`<img class="ava-img" src="${AVATAR_PNG}" alt="" draggable="false">`);
		expect(solo).not.toContain('class="hang" style=');
		expect(solo).toContain(
			"content=\"default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'\"",
		);

		const multi = indicatorHtml(
			[
				sanitizeEntry({ ...entry, avatarDataUrl: AVATAR_PNG, avatarState: "waiting" }) as never,
				sanitizeEntry({ ...entry, botId: "bot-2", name: "砥柱", color: "#3fa577" }) as never,
			],
			{},
		);
		expect(multi).toContain('class="ava ava--image"');
		expect(multi).toContain('data-avatar-image="true"');
		expect(multi).toContain(`<img class="ava-img" src="${AVATAR_PNG}"`);
		// The row without a verified image keeps the coloured initial fallback.
		expect(multi).toContain('class="ava" style="background:#3fa577" aria-hidden="true">砥</span>');

		const fallback = indicatorHtml([sanitizeEntry({ ...entry, color: "#4f7cff" }) as never], {});
		expect(fallback).toContain('class="hang" style="background:#4f7cff"');
		expect(fallback).not.toContain("<img");
		expect(fallback).toContain(">鲸</span>");
	});

	test("solo hanging image drops the ring/crop and leaves the text band clear (#W562)", () => {
		const html = indicatorHtml(
			[
				sanitizeEntry({
					...entry,
					task: "整理发布说明、核对版本号和下载链接，并检查更新日志",
					avatarDataUrl: AVATAR_PNG,
					avatarState: "working",
					avatarPreset: "orbs",
				}) as never,
			],
			{},
		);
		const style = html.slice(html.indexOf("<style>") + 7, html.indexOf("</style>"));
		const rule = (selector: string): string => {
			const start = style.indexOf(`${selector}{`);
			if (start < 0) return "";
			return style.slice(start + selector.length + 1, style.indexOf("}", start));
		};
		const solo = rule(".bar--solo");
		const image = rule(".hang--image");
		const imageAvatar = rule(".hang--image .ava-img");
		const fallbackHang = rule(".hang");
		expect(image).toContain("border:0");
		expect(image).toContain("border-radius:0");
		expect(image).toContain("box-shadow:none");
		expect(image).toContain("overflow:visible");
		expect(image).toContain("background:transparent");
		expect(image).toContain("width:40px");
		expect(image).toContain("height:40px");
		expect(imageAvatar).toContain("border-radius:0");
		expect(imageAvatar).not.toContain("50%");
		expect(imageAvatar).toContain("object-fit:contain");
		// The monogram fallback keeps its own coloured disc, not the image form.
		expect(fallbackHang).toContain("border-radius:50%");
		expect(fallbackHang).toContain("border:2px solid");
		expect(fallbackHang).toContain("box-shadow:");
		// Geometry: solo pill sits at margin-top 44, the 40px face at top -33;
		// the face clears the window top by ~11px and dips 7px over the pill's
		// top edge so it reads as floating on the capsule, while stopping
		// above the ~10px text inset band so status/task/timer stay uncovered.
		const marginTop = Number(/margin-top:(\d+)px/.exec(solo)?.[1]);
		const top = Number(/top:(-?\d+)px/.exec(image)?.[1]);
		const height = Number(/height:(\d+)px/.exec(image)?.[1]);
		expect(marginTop).toBe(44);
		expect(marginTop + top).toBeGreaterThanOrEqual(4);
		expect(top + height).toBeGreaterThanOrEqual(6);
		expect(top + height).toBeLessThanOrEqual(8);
		expect(top + height).toBeLessThan(10);
		// The multi-row waiting avatar keeps its 18px numbered row form.
		const multi = rule(".ava");
		expect(multi).toContain("width:18px");
		expect(multi).toContain("height:18px");
		expect(multi).toContain("border-radius:50%");
	});

	test("fit measures the hanging avatar extent so the enlarged solo face is not cropped", async () => {
		const h = makeHarness({
			metrics: { width: 320, height: 36, top: 6, bottom: 80, marginBottom: 4, hangTop: 6, hangBottom: 46 },
		});
		h.indicator.update([entry]);
		await Bun.sleep(20);
		const win = h.windows[0] as unknown as {
			scripts: string[];
			boundsCalls: Array<Record<string, number>>;
		};
		expect(win.scripts.length).toBeGreaterThan(0);
		const script = win.scripts.at(-1) ?? "";
		expect(script).toContain(".hang");
		expect(script).toContain("getBoundingClientRect");
		expect(script).toContain("hangBottom");
		expect(script).toContain("marginBottom");
		const bounds = win.boundsCalls.at(-1)!;
		expect(bounds.width).toBe(344);
		expect(bounds.height).toBeGreaterThanOrEqual(88);
		expect(bounds.height).toBeGreaterThanOrEqual(46 + 4);
		expect(bounds.y).toBe(8);

		// A waiting/multi-row bar keeps its independent row height rule.
		const multi = makeHarness({
			metrics: { width: 300, height: 36, top: 4, bottom: 40, marginBottom: 0 },
		});
		multi.indicator.update([{ ...entry, level: "waiting" }]);
		await Bun.sleep(20);
		const multiWin = multi.windows[0] as unknown as { boundsCalls: Array<Record<string, number>> };
		expect(multiWin.boundsCalls.at(-1)?.height).toBe(48);
	});

	test("an avatar state or image update reloads the capsule, identical snapshots do not", async () => {
		const h = makeHarness();
		const withAvatar = sanitizeEntry({
			...entry,
			avatarDataUrl: AVATAR_PNG,
			avatarState: "working",
			avatarPreset: "orbs",
		}) as never;
		h.indicator.update([withAvatar]);
		await Bun.sleep(15);
		const win = h.windows[0] as unknown as { loads: number };
		const first = win.loads;
		h.indicator.update([withAvatar]);
		await Bun.sleep(15);
		expect(win.loads).toBe(first);
		h.indicator.update([{ ...(withAvatar as object), avatarState: "waiting" } as never]);
		await Bun.sleep(15);
		expect(win.loads).toBeGreaterThan(first);
	});
});
