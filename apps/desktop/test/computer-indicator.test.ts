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

function makeHarness() {
	const windows: Array<Record<string, unknown>> = [];
	const handlers = new Map<string, (event: unknown, ...args: unknown[]) => void>();
	class FakeWindow {
		opts: Record<string, unknown>;
		webContents: Record<string, unknown>;
		protection = 0;
		closed = false;
		loads = 0;
		constructor(opts: Record<string, unknown>) {
			this.opts = opts;
			this.webContents = {
				executeJavaScript: async () => 320,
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
		setBounds() {}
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
