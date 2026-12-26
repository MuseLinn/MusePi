import "./happy-dom-shim";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { setPluginThemes, setWallpapersEnabled, ThemeWallpaperLayer, useUiThemePreferences } from "@musepi/client-core";
import { setNativeColorMode } from "@musepi/client-core/src/lib/theme";
import {
	parseWallpaperSpec,
	RESERVED_THEME_IDS,
	type ThemeWallpaperInteraction,
} from "@musepi/pi-utils/ui-theme-schema";
import { act, type ReactNode, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";

const SVG_DATA_URL = `data:image/svg+xml;base64,${Buffer.from(
	`<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600" viewBox="0 0 800 600"><rect width="800" height="600" fill="#18181b"/></svg>`,
).toString("base64")}`;

const roots = new Set<Root>();

async function mountReact(node: ReactNode): Promise<HTMLDivElement> {
	const host = document.createElement("div");
	host.getBoundingClientRect = () => ({
		left: 0,
		top: 0,
		right: 800,
		bottom: 600,
		width: 800,
		height: 600,
		x: 0,
		y: 0,
		toJSON: () => ({}),
	});
	document.body.appendChild(host);
	const root = createRoot(host);
	roots.add(root);
	await act(async () => {
		root.render(node);
	});
	return host;
}

function registerThemeWithInteraction(
	interaction?: ThemeWallpaperInteraction,
	surface: "home" | "chat" = "home",
): void {
	setNativeColorMode("dark");
	setPluginThemes([
		{
			id: "user:interact-test",
			rawId: "interact-test",
			label: "Interact Test",
			mode: "dark",
			source: "user",
			pluginId: "test",
			pluginName: "Test",
			seeds: { background: "#141418", foreground: "#ececf0", primary: "#7aa2f7" },
			swatches: { bg: "#141418", card: "#1e1e24", fg: "#ececf0", accent: "#7aa2f7" },
			wallpapers: {
				[surface]: {
					dataUrl: SVG_DATA_URL,
					rendering: "auto",
					opacity: 0.9,
					kind: "svg",
					...(interaction ? { interaction } : {}),
				},
			},
		},
	]);
}

function dispatchPointer(
	target: EventTarget,
	type: "pointermove" | "pointerleave" | "pointerdown",
	clientX = 0,
	clientY = 0,
): void {
	const EventCtor = typeof PointerEvent === "function" ? PointerEvent : MouseEvent;
	target.dispatchEvent(new EventCtor(type, { bubbles: true, cancelable: true, clientX, clientY }));
}

function Harness({ surface = "home" }: { surface?: "home" | "chat" }) {
	const { setDarkTheme } = useUiThemePreferences();
	useEffect(() => {
		setDarkTheme("user:interact-test");
		return () => setDarkTheme("default");
	}, [setDarkTheme]);
	return (
		<>
			<ThemeWallpaperLayer surface={surface} />
			<button type="button" className="test-btn">
				Action
			</button>
			<div className="gui-composer-shell">
				<textarea aria-label="Composer" />
			</div>
		</>
	);
}

async function resetUiThemeState(): Promise<void> {
	let prefs!: ReturnType<typeof useUiThemePreferences>;
	function Resetter() {
		prefs = useUiThemePreferences();
		return null;
	}
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	await act(async () => {
		root.render(<Resetter />);
	});
	await act(async () => {
		prefs.setUnifiedMode(false);
		prefs.setUnifiedTheme("default");
		prefs.setLightTheme("default");
		prefs.setDarkTheme("default");
	});
	await act(async () => {
		root.unmount();
	});
	host.remove();
}

beforeEach(async () => {
	await resetUiThemeState();
	setWallpapersEnabled(true);
	document.documentElement.classList.remove("gui-motion-off");
});

afterEach(async () => {
	await resetUiThemeState();
	for (const root of roots) {
		await act(async () => root.unmount());
	}
	roots.clear();
	document.body.innerHTML = "";
	document.documentElement.classList.remove("gui-motion-off");
	setPluginThemes([], []);
	setNativeColorMode(null);
	localStorage.clear();
});

describe("parseWallpaperSpec interaction validation", () => {
	it("reserves default-animated against plugin theme collisions", () => {
		expect(RESERVED_THEME_IDS.has("default-animated")).toBe(true);
	});

	it("clamps parallax, keeps strict true booleans, and omits invalid/empty interaction", () => {
		expect(
			parseWallpaperSpec({
				src: "assets/home.svg",
				interaction: { parallax: 99, spotlight: true, asciiField: true, rippleOnClick: true },
			})?.interaction,
		).toEqual({
			parallax: 24,
			spotlight: true,
			asciiField: true,
			rippleOnClick: true,
		});

		expect(
			parseWallpaperSpec({
				src: "assets/home.svg",
				interaction: { parallax: 8.5, spotlight: false, asciiField: "yes", rippleOnClick: 1 },
			})?.interaction,
		).toEqual({ parallax: 8.5 });

		expect(
			parseWallpaperSpec({
				src: "assets/home.svg",
				interaction: { parallax: 0, spotlight: false, asciiField: false, rippleOnClick: false },
			})?.interaction,
		).toBeUndefined();

		expect(
			parseWallpaperSpec({
				src: "assets/home.svg",
				interaction: { parallax: Number.NaN },
			})?.interaction,
		).toBeUndefined();

		expect(
			parseWallpaperSpec({
				src: "assets/home.svg",
				interaction: ["bad"],
			})?.interaction,
		).toBeUndefined();
	});
});

describe("ThemeWallpaperLayer interaction engine", () => {
	it("updates parallax and spotlight vars on pointermove and resets on pointerleave", async () => {
		registerThemeWithInteraction({ parallax: 12, spotlight: true });
		const host = await mountReact(<Harness />);
		const root = host.querySelector<HTMLElement>(".gui-theme-wallpaper--home");
		const spot = host.querySelector<HTMLElement>(".gui-theme-wallpaper-spotlight");
		expect(root !== null).toBe(true);
		expect(spot !== null).toBe(true);
		expect(root?.dataset.wpParallax).toBe("1");
		expect(root?.style.getPropertyValue("--wp-parallax")).toBe("12px");

		await act(async () => {
			dispatchPointer(host, "pointermove", 600, 150);
		});
		expect(root?.style.getPropertyValue("--wp-px")).toBe("0.5000");
		expect(root?.style.getPropertyValue("--wp-py")).toBe("-0.5000");
		expect(root?.style.getPropertyValue("--wp-mx")).toBe("600px");
		expect(root?.style.getPropertyValue("--wp-my")).toBe("150px");
		expect(root?.dataset.wpHover).toBe("1");

		await act(async () => {
			dispatchPointer(host, "pointerleave");
		});
		expect(root?.style.getPropertyValue("--wp-px")).toBe("0");
		expect(root?.style.getPropertyValue("--wp-py")).toBe("0");
		expect(root?.dataset.wpHover).toBeUndefined();
	});

	it("spawns bounded (<= 14) 16px grid-snapped ASCII sparks on throttled pointermove", async () => {
		const originalNow = Date.now;
		let clock = 1_000;
		Date.now = () => clock;
		try {
			registerThemeWithInteraction({ asciiField: true });
			const host = await mountReact(<Harness />);

			await act(async () => {
				dispatchPointer(host, "pointermove", 103, 219);
			});
			// Immediate move within 48ms must be throttled.
			await act(async () => {
				clock += 10;
				dispatchPointer(host, "pointermove", 200, 220);
			});
			expect(host.querySelectorAll(".gui-theme-wallpaper-spark").length).toBe(1);

			const firstSpark = host.querySelector<HTMLElement>(".gui-theme-wallpaper-spark");
			expect(firstSpark !== null).toBe(true);
			expect(Number.parseInt(firstSpark?.style.left ?? "-1", 10) % 16).toBe(0);
			expect(Number.parseInt(firstSpark?.style.top ?? "-1", 10) % 16).toBe(0);

			// Spawn many sparks past the cap to verify bounded ring <= 14.
			for (let i = 1; i <= 20; i++) {
				await act(async () => {
					clock += 60;
					dispatchPointer(host, "pointermove", 50 + i * 25, 100 + (i % 5) * 30);
				});
			}
			const sparks = Array.from(host.querySelectorAll<HTMLElement>(".gui-theme-wallpaper-spark"));
			expect(sparks.length).toBe(14);
			for (const spark of sparks) {
				expect(Number.parseInt(spark.style.left, 10) % 16).toBe(0);
				expect(Number.parseInt(spark.style.top, 10) % 16).toBe(0);
			}
		} finally {
			Date.now = originalNow;
		}
	});

	it("spawns bounded (<= 4) ripples on open background clicks and ignores interactive targets", async () => {
		registerThemeWithInteraction({ rippleOnClick: true });
		const host = await mountReact(<Harness />);
		const button = host.querySelector<HTMLButtonElement>(".test-btn");
		const composer = host.querySelector<HTMLTextAreaElement>(".gui-composer-shell textarea");
		expect(button !== null).toBe(true);
		expect(composer !== null).toBe(true);

		await act(async () => {
			if (button) dispatchPointer(button, "pointerdown", 120, 120);
			if (composer) dispatchPointer(composer, "pointerdown", 240, 240);
		});
		expect(host.querySelectorAll(".gui-theme-wallpaper-ripple").length).toBe(0);

		for (let i = 0; i < 6; i++) {
			await act(async () => {
				dispatchPointer(host, "pointerdown", 100 + i * 40, 200);
			});
		}
		expect(host.querySelectorAll(".gui-theme-wallpaper-ripple").length).toBe(4);
	});

	it("suppresses interaction when .gui-motion-off is active", async () => {
		document.documentElement.classList.add("gui-motion-off");
		registerThemeWithInteraction({ parallax: 10, spotlight: true, asciiField: true, rippleOnClick: true });
		const host = await mountReact(<Harness />);
		const root = host.querySelector<HTMLElement>(".gui-theme-wallpaper--home");
		expect(root !== null).toBe(true);

		await act(async () => {
			dispatchPointer(host, "pointermove", 400, 300);
			dispatchPointer(host, "pointerdown", 400, 300);
		});
		expect(root?.style.getPropertyValue("--wp-px")).toBe("");
		expect(root?.style.getPropertyValue("--wp-mx")).toBe("");
		expect(root?.dataset.wpHover).toBeUndefined();
		expect(host.querySelectorAll(".gui-theme-wallpaper-spark").length).toBe(0);
		expect(host.querySelectorAll(".gui-theme-wallpaper-ripple").length).toBe(0);
	});

	it("does not attach interaction listeners on chat surface", async () => {
		registerThemeWithInteraction({ parallax: 10, spotlight: true, asciiField: true, rippleOnClick: true }, "chat");
		const host = await mountReact(<Harness surface="chat" />);
		const root = host.querySelector<HTMLElement>(".gui-theme-wallpaper--chat");
		expect(root !== null).toBe(true);

		await act(async () => {
			dispatchPointer(host, "pointermove", 400, 300);
			dispatchPointer(host, "pointerdown", 400, 300);
		});
		expect(host.querySelectorAll(".gui-theme-wallpaper-spotlight").length).toBe(0);
		expect(host.querySelectorAll(".gui-theme-wallpaper-spark").length).toBe(0);
		expect(host.querySelectorAll(".gui-theme-wallpaper-ripple").length).toBe(0);
	});
});
