import { describe, expect, test } from "bun:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
	POINT_SHORTCUT_PRESETS,
	DEFAULT_POINT_SHORTCUT,
	isPointShortcutPreset,
	normalizePointShortcutConfig,
	hitTestPointWindow,
	clipWindowToDisplayLocal,
	computeCropPhysicalRect,
	clampPointPillAnchor,
} = require("../electron/point-chat.cjs") as {
	POINT_SHORTCUT_PRESETS: readonly string[];
	DEFAULT_POINT_SHORTCUT: string;
	isPointShortcutPreset(value: unknown): boolean;
	normalizePointShortcutConfig(raw: unknown): { enabled: boolean; accelerator: string };
	hitTestPointWindow(
		windows: Array<{ id: string; title: string; rect: { x: number; y: number; width: number; height: number } }>,
		x: number,
		y: number,
	): { id: string; title: string } | null;
	clipWindowToDisplayLocal(
		rect: { x: number; y: number; width: number; height: number },
		displayBounds: { x: number; y: number; width: number; height: number },
	): { x: number; y: number; width: number; height: number } | null;
	computeCropPhysicalRect(
		localRect: { x: number; y: number; width: number; height: number },
		displaySize: { width: number; height: number },
		snapshotSize: { width: number; height: number },
	): { x: number; y: number; width: number; height: number } | null;
	clampPointPillAnchor(
		pos: { x: number; y: number },
		pillSize: { width: number; height: number },
		workAreaLocal: { x: number; y: number; width: number; height: number },
		margin?: number,
	): { x: number; y: number };
};

const { filterVisibleWindows } = require("../electron/win32-native.cjs") as {
	filterVisibleWindows(
		entries: Array<Record<string, unknown>>,
		options?: { excludeHwnds?: string[]; minWidth?: number; minHeight?: number },
	): Array<{
		hwnd: string;
		title: string;
		className: string;
		pid: number;
		rect: { x: number; y: number; width: number; height: number };
	}>;
};

describe("point-chat pure helpers", () => {
	test("shortcut preset validation and normalization", () => {
		expect(DEFAULT_POINT_SHORTCUT).toBe("Alt+Space");
		expect(POINT_SHORTCUT_PRESETS).toContain("Alt+Space");
		expect(isPointShortcutPreset("Alt+Space")).toBe(true);
		expect(isPointShortcutPreset("Control+Alt+Space")).toBe(true);
		expect(isPointShortcutPreset("Cmd+Q")).toBe(false);
		expect(normalizePointShortcutConfig({ enabled: false, accelerator: "BadKey" })).toEqual({
			enabled: false,
			accelerator: "Alt+Space",
		});
		expect(normalizePointShortcutConfig({ accelerator: "Alt+Shift+Space" })).toEqual({
			enabled: true,
			accelerator: "Alt+Shift+Space",
		});
	});

	test("hitTestPointWindow respects Z-order (topmost first)", () => {
		const windows = [
			{ id: "top", title: "Top", rect: { x: 100, y: 100, width: 300, height: 200 } },
			{ id: "back", title: "Back", rect: { x: 0, y: 0, width: 800, height: 600 } },
		];
		expect(hitTestPointWindow(windows, 150, 150)?.id).toBe("top");
		expect(hitTestPointWindow(windows, 20, 20)?.id).toBe("back");
		expect(hitTestPointWindow(windows, 900, 900)).toBeNull();
	});

	test("clipWindowToDisplayLocal translates across negative secondary displays and drops tiny slivers", () => {
		const leftDisplay = { x: -1920, y: 0, width: 1920, height: 1080 };
		expect(clipWindowToDisplayLocal({ x: -1500, y: 100, width: 600, height: 400 }, leftDisplay)).toEqual({
			x: 420,
			y: 100,
			width: 600,
			height: 400,
		});
		expect(clipWindowToDisplayLocal({ x: -20, y: 100, width: 100, height: 200 }, leftDisplay)).toBeNull();
	});

	test("computeCropPhysicalRect scales DPI coordinates and clamps inside snapshot bounds", () => {
		expect(
			computeCropPhysicalRect(
				{ x: 100, y: 50, width: 400, height: 300 },
				{ width: 1920, height: 1080 },
				{ width: 2880, height: 1620 },
			),
		).toEqual({ x: 150, y: 75, width: 600, height: 450 });
		expect(
			computeCropPhysicalRect(
				{ x: -10, y: 1000, width: 3000, height: 500 },
				{ width: 1920, height: 1080 },
				{ width: 1920, height: 1080 },
			),
		).toEqual({ x: 0, y: 1000, width: 1920, height: 80 });
	});

	test("clampPointPillAnchor keeps floating bar inside work area", () => {
		const wa = { x: 0, y: 0, width: 1280, height: 720 };
		expect(clampPointPillAnchor({ x: -50, y: 900 }, { width: 560, height: 148 }, wa, 16)).toEqual({
			x: 16,
			y: 556,
		});
		expect(clampPointPillAnchor({ x: 1100, y: -20 }, { width: 560, height: 148 }, wa, 16)).toEqual({
			x: 704,
			y: 16,
		});
	});
});

describe("win32-native filterVisibleWindows", () => {
	test("drops cloaked, minimized, shell, tool, untitled, tiny, and excluded windows while keeping Z-order", () => {
		const res = filterVisibleWindows(
			[
				{
					hwnd: "0x1",
					title: "Overlay",
					className: "Chrome_WidgetWin_1",
					visible: true,
					minimized: false,
					cloaked: 0,
					exStyle: 0,
					rect: { x: 0, y: 0, width: 1920, height: 1080 },
				},
				{
					hwnd: "0x2",
					title: "VS Code",
					className: "Chrome_WidgetWin_1",
					pid: 10,
					visible: true,
					minimized: false,
					cloaked: 0,
					exStyle: 0,
					rect: { x: 10, y: 10, width: 900, height: 700 },
				},
				{
					hwnd: "0x3",
					title: "Cloaked",
					className: "App",
					visible: true,
					minimized: false,
					cloaked: 2,
					exStyle: 0,
					rect: { x: 0, y: 0, width: 400, height: 400 },
				},
				{
					hwnd: "0x4",
					title: "Minimized",
					className: "App",
					visible: true,
					minimized: true,
					cloaked: 0,
					exStyle: 0,
					rect: { x: 0, y: 0, width: 400, height: 400 },
				},
				{
					hwnd: "0x5",
					title: "Taskbar",
					className: "Shell_TrayWnd",
					visible: true,
					minimized: false,
					cloaked: 0,
					exStyle: 0,
					rect: { x: 0, y: 1040, width: 1920, height: 40 },
				},
				{
					hwnd: "0x6",
					title: "ToolWin",
					className: "App",
					visible: true,
					minimized: false,
					cloaked: 0,
					exStyle: 0x80,
					rect: { x: 0, y: 0, width: 300, height: 300 },
				},
				{
					hwnd: "0x7",
					title: "   ",
					className: "App",
					visible: true,
					minimized: false,
					cloaked: 0,
					exStyle: 0,
					rect: { x: 0, y: 0, width: 300, height: 300 },
				},
				{
					hwnd: "0x8",
					title: "Tiny",
					className: "App",
					visible: true,
					minimized: false,
					cloaked: 0,
					exStyle: 0,
					rect: { x: 0, y: 0, width: 20, height: 20 },
				},
				{
					hwnd: "0x9",
					title: "Terminal",
					className: "CASCADIA_HOSTING_WINDOW_CLASS",
					pid: 22,
					visible: true,
					minimized: false,
					cloaked: 0,
					exStyle: 0,
					rect: { x: 100, y: 100, width: 800, height: 600 },
				},
			],
			{ excludeHwnds: ["0x1"] },
		);
		expect(res.map(w => w.hwnd)).toEqual(["0x2", "0x9"]);
		expect(res[0]?.title).toBe("VS Code");
	});
});
