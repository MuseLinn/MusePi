/**
 * W480 — desktop capsule styles: preference helpers, name precedence, hitbox
 * union, the shared capsule pill, the pet capsule view (rest / expanded /
 * hide button), and focus/blur expansion through the real hook.
 */
import "./happy-dom-shim";
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getLocaleSnapshot, setLocale, t } from "@musepi/client-core";
import {
	COMPANION_CAPSULE_STYLE_KEY,
	type CompanionArtDescriptor,
	companionCapsuleName,
	companionCapsuleStyle,
	type CompanionSessionCard,
	setCompanionCapsuleStyle,
} from "@musepi/client-core/src/lib/companion";
import {
	CompanionCapsule,
	companionCapsuleDisplayName,
	companionCapsuleExpanded,
	companionCapsuleKindOf,
	CompanionCapsuleWindow,
	companionPresetDisplayName,
	unionCompanionCapsuleRects,
	useCompanionWindowFocus,
} from "@musepi/client-ui-composer/src/composer/CompanionCapsule";
import { act, createElement, type ReactNode, useState } from "react";
import { createRoot, type Root } from "react-dom/client";

const previousLocale = getLocaleSnapshot();
setLocale("zh-CN");

const roots: Root[] = [];

afterEach(() => {
	while (roots.length > 0) {
		const root = roots.pop();
		if (root) act(() => root.unmount());
	}
	document.body.innerHTML = "";
});

afterAll(() => setLocale(previousLocale));

beforeEach(() => {
	localStorage.removeItem(COMPANION_CAPSULE_STYLE_KEY);
});

function mount(element: ReactNode): HTMLDivElement {
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	roots.push(root);
	act(() => {
		root.render(element);
	});
	return container;
}

const art: CompanionArtDescriptor = { mode: "vector", kind: "builtin", id: "musepi-note-bot", renderer: "note" };

const noopHandlers = {
	onPointerDown: () => {},
	onPointerMove: () => {},
	onPointerUp: () => {},
	onPointerCancel: () => {},
	onLostPointerCapture: () => {},
	onContextMenu: () => {},
};

describe("capsule preference helper", () => {
	test("defaults to classic for an absent or malformed stored value", () => {
		expect(companionCapsuleStyle()).toBe("classic");
		localStorage.setItem(COMPANION_CAPSULE_STYLE_KEY, "pill");
		expect(companionCapsuleStyle()).toBe("classic");
		localStorage.setItem(COMPANION_CAPSULE_STYLE_KEY, "MUSE");
		expect(companionCapsuleStyle()).toBe("classic");
	});

	test("persists pure and muse and reads them back", () => {
		setCompanionCapsuleStyle("pure");
		expect(localStorage.getItem(COMPANION_CAPSULE_STYLE_KEY)).toBe("pure");
		expect(companionCapsuleStyle()).toBe("pure");
		setCompanionCapsuleStyle("muse");
		expect(companionCapsuleStyle()).toBe("muse");
		setCompanionCapsuleStyle("classic");
		expect(companionCapsuleStyle()).toBe("classic");
	});

	test("capsule kind only exists for pure / muse (classic stays the full body)", () => {
		expect(companionCapsuleKindOf("classic") === null).toBe(true);
		expect(companionCapsuleKindOf("pure")).toBe("pure");
		expect(companionCapsuleKindOf("muse")).toBe("muse");
		expect(companionCapsuleKindOf("") === null).toBe(true);
		expect(companionCapsuleKindOf(undefined) === null).toBe(true);
	});
});

describe("capsule name precedence", () => {
	test("companionCapsuleName: bot name → preset name → generic, trimming blanks", () => {
		expect(companionCapsuleName(" Hagen ", "MusePi", "伙伴")).toBe("Hagen");
		expect(companionCapsuleName("   ", "MusePi", "伙伴")).toBe("MusePi");
		expect(companionCapsuleName(null, "  ", "伙伴")).toBe("伙伴");
		expect(companionCapsuleName(undefined, undefined, "Companion")).toBe("Companion");
	});

	test("the pushed selected-bot name wins over card bots, bubble, approval, preset and generic", () => {
		const sessions: CompanionSessionCard[] = [
			{ sessionId: "s1", title: "A", phase: "working", statusText: "", bot: { id: "b1", name: "Card Bot" } },
			{ sessionId: "s2", title: "B", phase: "done", statusText: "", bot: { id: "b2", name: "Second Bot" } },
		];
		expect(
			companionCapsuleDisplayName({
				pushedBotName: "Hagen",
				bubbleBotName: "Bubble Bot",
				approvalBotName: "Approval Bot",
				sessions,
				presetName: "MusePi",
				genericName: "伙伴",
			}),
		).toBe("Hagen");
		// A blank pushed name never shadows the fallbacks.
		expect(
			companionCapsuleDisplayName({
				pushedBotName: "  ",
				bubbleBotName: "Bubble Bot",
				sessions,
				presetName: "MusePi",
				genericName: "伙伴",
			}),
		).toBe("Bubble Bot");
		expect(companionCapsuleDisplayName({ sessions, presetName: "MusePi", genericName: "伙伴" })).toBe("Card Bot");
		expect(companionCapsuleDisplayName({ presetName: "MusePi", genericName: "伙伴" })).toBe("MusePi");
		expect(companionCapsuleDisplayName({ presetName: "  ", genericName: "伙伴" })).toBe("伙伴");
	});

	test("preset display name resolves builtin, Aora, petdex and returns null for an unknown id", () => {
		expect(companionPresetDisplayName(art)).toBe(t("settings.builtinPet"));
		expect(companionPresetDisplayName({ mode: "vector", kind: "builtin", id: "musepi-aora", renderer: "aora" })).toBe(
			t("settings.aoraPet"),
		);
		expect(
			companionPresetDisplayName({
				mode: "sprite",
				kind: "petdex",
				pkg: {
					id: "boxcat",
					displayName: "Boxcat",
					spritesheet: "x.webp",
					width: 768,
					height: 936,
					importedAt: 0,
				},
			}),
		).toBe("Boxcat");
		expect(companionPresetDisplayName({ mode: "vector", kind: "builtin", id: "blank-preset" }) === null).toBe(true);
	});
});

describe("capsule expansion and hitbox union", () => {
	test("rest is collapsed; hover, proximity, composer, focus and drag each expand", () => {
		const base = { hovering: false, near: false, composerOpen: false, windowFocused: false, dragging: false };
		expect(companionCapsuleExpanded(base)).toBe(false);
		expect(companionCapsuleExpanded({ ...base, hovering: true })).toBe(true);
		expect(companionCapsuleExpanded({ ...base, near: true })).toBe(true);
		expect(companionCapsuleExpanded({ ...base, composerOpen: true })).toBe(true);
		expect(companionCapsuleExpanded({ ...base, windowFocused: true })).toBe(true);
		expect(companionCapsuleExpanded({ ...base, dragging: true })).toBe(true);
	});

	test("unionCompanionCapsuleRects: empty → null, zero-size ignored, rounded union", () => {
		expect(unionCompanionCapsuleRects([]) === null).toBe(true);
		expect(unionCompanionCapsuleRects([{ left: 10, top: 10, right: 10, bottom: 30 }]) === null).toBe(true);
		expect(
			unionCompanionCapsuleRects([
				{ left: 100.4, top: 180.6, right: 156.2, bottom: 228.4 },
				{ left: 65, top: 240, right: 200, bottom: 264 },
			]),
		).toEqual({ x: 65, y: 181, width: 135, height: 83 });
	});

	test("pet-main reports only the pill at rest and adds quick bar + badge only when expanded", () => {
		const src = readFileSync(join(import.meta.dir, "../src/pet-main.tsx"), "utf8");
		expect(src).toContain('capsuleMode ? ".pet-window__capsule-pill" : ".pet-window__pet"');
		expect(src).toContain("[petEl, ...(capsuleExpanded ? [badge, quickbar] : [])]");
		expect(src).toContain("unionCompanionCapsuleRects(rects)");
		// The capsule X routes through the existing pet-quick-command seam; the
		// main window owns the persisted switch-off.
		expect(src).toContain('bridge?.petQuickCommand?.("hide-pet")');
		const mainSrc = readFileSync(join(import.meta.dir, "../electron/main.cjs"), "utf8");
		expect(mainSrc).toContain('type === "hide-pet"');
		expect(mainSrc).toContain('mainWindow.webContents.send("pet:command", { type: "hide-pet" })');
		const appSrc = readFileSync(join(import.meta.dir, "../src/app.tsx"), "utf8");
		expect(appSrc).toContain('cmd.type === "hide-pet"');
		expect(appSrc).toContain('localStorage.setItem("musepi-gui-pet", "0")');
		expect(appSrc).toContain("capsuleStyle: companionCapsuleStyle()");
		expect(appSrc).toContain("bot: currentPetBot()");
	});
});

describe("shared CompanionCapsule pill", () => {
	test("pure shows only the avatar; muse adds the name; action chrome marks the pill", () => {
		const pure = mount(createElement(CompanionCapsule, { kind: "pure", art }));
		expect(pure.querySelector(".gui-pet-capsule--pure") !== null).toBe(true);
		expect(pure.querySelector(".gui-pet-capsule__avatar") !== null).toBe(true);
		expect(pure.querySelector("[data-capsule-name]") === null).toBe(true);
		expect(pure.querySelector(".gui-pet-capsule")?.getAttribute("data-has-action") ?? null).toBe(null);

		const muse = mount(
			createElement(CompanionCapsule, { kind: "muse", art, name: "Hagen" }, createElement("span", null, "x")),
		);
		expect(muse.querySelector(".gui-pet-capsule--muse") !== null).toBe(true);
		expect(muse.querySelector("[data-capsule-name]")?.textContent).toBe("Hagen");
		expect(muse.querySelector(".gui-pet-capsule")?.getAttribute("data-has-action")).toBe("");
	});
});

describe("CompanionCapsuleWindow view", () => {
	test("pure rest has no name, no hide button and no badge; expanded reveals hide + badge", () => {
		const container = mount(
			createElement(CompanionCapsuleWindow, {
				...noopHandlers,
				kind: "pure",
				art,
				name: "Hagen",
				expanded: false,
				hideLabel: "隐藏桌宠",
				onHide: () => {},
				badge: { count: 3, mode: "stacked", title: "收起", onAdvance: () => {} },
			}),
		);
		expect(container.querySelector("[data-pet-capsule-state]")?.getAttribute("data-pet-capsule-state")).toBe("rest");
		expect(container.querySelector("[data-capsule-name]") === null).toBe(true);
		expect(container.querySelector("[data-capsule-hide]") === null).toBe(true);
		expect(container.querySelector(".pet-window__badge") === null).toBe(true);

		const root = roots[roots.length - 1]!;
		act(() => {
			root.render(
				createElement(CompanionCapsuleWindow, {
					...noopHandlers,
					kind: "pure",
					art,
					name: "Hagen",
					expanded: true,
					hideLabel: "隐藏桌宠",
					onHide: () => {},
					badge: { count: 3, mode: "stacked", title: "收起", onAdvance: () => {} },
				}),
			);
		});
		expect(container.querySelector("[data-pet-capsule-state]")?.getAttribute("data-pet-capsule-state")).toBe(
			"expanded",
		);
		const hide = container.querySelector<HTMLButtonElement>("[data-capsule-hide]");
		expect(hide === null).toBe(false);
		expect(hide?.getAttribute("aria-label")).toBe("隐藏桌宠");
		expect(container.querySelector(".pet-window__badge")?.textContent).toBe("⌃");
		// Pure never grows a name, expanded or not.
		expect(container.querySelector("[data-capsule-name]") === null).toBe(true);
	});

	test("muse rest shows the bot name; hide button stops the drag gesture and fires onHide", () => {
		let hides = 0;
		let pillDowns = 0;
		const container = mount(
			createElement(CompanionCapsuleWindow, {
				...noopHandlers,
				onPointerDown: () => {
					pillDowns += 1;
				},
				kind: "muse",
				art,
				name: "  ",
				expanded: true,
				hideLabel: "隐藏桌宠",
				onHide: () => {
					hides += 1;
				},
			}),
		);
		// The view renders whatever name it is given; resolution happens before.
		const hide = container.querySelector<HTMLButtonElement>("[data-capsule-hide]");
		expect(hide === null).toBe(false);
		act(() => {
			hide?.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
			hide?.click();
		});
		expect(hides).toBe(1);
		expect(pillDowns).toBe(0);
	});

	test("muse long name keeps the full text as title (CSS ellipsizes it in the pill)", () => {
		const longName = "A very long companion bot name that must ellipsize cleanly";
		const container = mount(
			createElement(CompanionCapsuleWindow, {
				...noopHandlers,
				kind: "muse",
				art,
				name: longName,
				expanded: false,
				hideLabel: "隐藏桌宠",
				onHide: () => {},
			}),
		);
		const name = container.querySelector<HTMLElement>("[data-capsule-name]");
		expect(name?.textContent).toBe(longName);
		expect(name?.getAttribute("title")).toBe(longName);
	});
});

describe("capsule CSS contract", () => {
	const petCss = readFileSync(join(import.meta.dir, "../src/styles/pet-window.css"), "utf8");
	const pillCss = readFileSync(join(import.meta.dir, "../src/styles/gui-pet.css"), "utf8");

	test("dark and light tokens both exist (the Muse pill is ink-glass in dark, near-white in light)", () => {
		expect(petCss).toMatch(/--pet-capsule-bg:\s*oklch\(0\.235[^;]*;/);
		expect(petCss).toMatch(/\[data-theme="light"\][^{]*\{[^}]*--pet-capsule-bg:\s*oklch\(0\.995/);
		expect(petCss).toMatch(/\[data-theme="light"\][^{]*\{[^}]*--pet-capsule-fg:\s*oklch\(0\.25/);
	});

	test("reduced motion disables the capsule transitions and animations", () => {
		const reduced = petCss.slice(petCss.indexOf("@media (prefers-reduced-motion: reduce)"));
		expect(reduced).toContain(".pet-window__capsule-pill");
		expect(reduced).toContain(".pet-window__capsule-hide");
		expect(reduced).toMatch(/transition:\s*none\s*!important/);
		expect(reduced).toMatch(/animation:\s*none\s*!important/);
	});

	test("rest quick bar is out of paint and pointer-inert; long names ellipsize inside the pill", () => {
		const rest = petCss.match(/\.pet-window--capsule \.pet-window__quickbar--capsule-rest\s*\{([^}]*)\}/)?.[1] ?? "";
		expect(rest).toMatch(/opacity:\s*0/);
		expect(rest).toMatch(/visibility:\s*hidden/);
		expect(rest).toMatch(/pointer-events:\s*none/);
		const name = pillCss.match(/\.gui-pet-capsule__name\s*\{([^}]*)\}/)?.[1] ?? "";
		expect(name).toMatch(/max-width:\s*150px/);
		expect(name).toMatch(/text-overflow:\s*ellipsis/);
		expect(name).toMatch(/white-space:\s*nowrap/);
		const pill = pillCss.match(/\.gui-pet-capsule\s*\{([^}]*)\}/)?.[1] ?? "";
		expect(pill).toContain("var(--radius-full");
	});

	test("W568/W573 quick bar uses a fixed reserved slot and animates only opacity/transform", () => {
		const slot = petCss.match(/\.pet-window--capsule \.pet-window__quickbar-slot\s*\{([^}]*)\}/)?.[1] ?? "";
		expect(slot).toContain("display: flex");
		expect(slot).toMatch(/height:\s*var\(--pet-quickbar-slot-height, 200px\)/);
		expect(slot).toMatch(/min-height:\s*0/);
		expect(slot).toMatch(/margin-top:\s*8px/);
		expect(slot).toMatch(/pointer-events:\s*none/);
		const base = petCss.match(/\.pet-window--capsule \.pet-window__quickbar\s*\{([^}]*)\}/)?.[1] ?? "";
		expect(base).toMatch(/opacity:\s*0/);
		expect(base).toMatch(/visibility:\s*hidden/);
		expect(base).toMatch(/pointer-events:\s*none/);
		expect(base).not.toContain("\n\theight: 0;");
		expect(base).not.toMatch(/transition:[^;]*(?:height|margin-top)/);
		expect(base).toMatch(/opacity var/);
		expect(base).toMatch(/transform var/);
		const expanded =
			petCss.match(
				/\.pet-window--capsule \.pet-window__quickbar--expanded,\s*\.pet-window--capsule \.pet-window__quickbar--composing\s*\{([^}]*)\}/,
			)?.[1] ?? "";
		expect(expanded).toMatch(/opacity:\s*1/);
		expect(expanded).toMatch(/visibility:\s*visible/);
		expect(expanded).toMatch(/transform:\s*translateY\(0\)\s*scale\(1\)/);
		expect(expanded).not.toMatch(/(?:height|margin-top):/);
		// The classic wrapper stays layout-transparent.
		expect(petCss).toMatch(/\.pet-window__quickbar-slot\s*\{[^}]*display:\s*contents/);
	});

	test("W573 pet-main sizes the capsule from the reserved slot + popover, and hitbox still excludes rest quick bar", () => {
		const src = readFileSync(join(import.meta.dir, "../src/pet-main.tsx"), "utf8");
		expect(src).toContain('className="pet-window__quickbar-slot"');
		expect(src).toContain("const slotBox = toBox((quickbarSlot ?? quickbar)?.getBoundingClientRect());");
		expect(src).toContain("const left = slotBox.left + quickbarMenu.offsetLeft;");
		expect(src).toContain("const bottom = slotBox.top - 6;");
		expect(src).toContain("[petEl, ...(capsuleExpanded ? [badge, quickbar] : [])]");
		expect(src).toContain(".pet-window__quickbar-slot, .pet-window__quickbar, .pet-window__quickbar-menu");
	});

	test("W573 composer is a multiline textarea with autosize, a fixed slot and enter guards", () => {
		const src = readFileSync(join(import.meta.dir, "../src/pet-main.tsx"), "utf8");
		expect(src).toContain("const QUICKBAR_MAX_LINES = 5;");
		expect(src).toContain("const QUICKBAR_MAX_TEXT_HEIGHT = QUICKBAR_MAX_LINES * QUICKBAR_LINE_HEIGHT + 4;");
		expect(src).toContain("<textarea");
		expect(src).toContain('className="pet-window__quickbar-input"');
		expect(src).toContain("rows={1}");
		expect(src).toContain("autoSizeComposer");
		expect(src).toContain("el.style.overflowY = contentHeight > QUICKBAR_MAX_TEXT_HEIGHT");
		expect(src).toContain("if (e.shiftKey) return;");
		expect(src).toContain("e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229");
		expect(src).toContain("composerSizingWidth");
		const css = petCss;
		const input = css.match(/\.pet-window__quickbar-input\s*\{([^}]*)\}/)?.[1] ?? "";
		expect(input).toContain("line-height: 18px");
		expect(input).toContain("padding: 2px 0");
		expect(input).toContain("resize: none");
		expect(input).toContain("overflow-y: hidden");
		expect(css).toContain("--pet-quickbar-slot-height: 32px;");
		expect(css).toContain(".pet-window__quickbar--composing {\n\tpadding: 0;\n\talign-items: flex-start;\n}");
		const flowComposer =
			[...css.matchAll(/\.pet-window__quickbar--composing \.pet-window__quickbar-composer\s*\{([^}]*)\}/g)]
				.map(match => match[1] ?? "")
				.find(block => block.includes("position: relative")) ?? "";
		expect(flowComposer).toContain("position: relative");
		expect(flowComposer).toContain("inset: auto");
		expect(flowComposer).toContain("min-height: 35px");
		expect(flowComposer).toContain("padding: 6px");
	});

	test("W580 a wrapped or attachment-carrying composer becomes a rounded rectangle with bottom controls and body-flow chips", () => {
		const src = readFileSync(join(import.meta.dir, "../src/pet-main.tsx"), "utf8");
		expect(src).toContain("const QUICKBAR_PILL_TEXT_WIDTH = 182;");
		expect(src).toContain("measureQuickbarTextWidth(el, text) > QUICKBAR_PILL_TEXT_WIDTH");
		expect(src).toContain('text.includes("\\n")');
		expect(src).not.toContain("setComposerWrapped(contentHeight >");
		expect(src).toContain("pet-window__quickbar--composer-rect");
		expect(src).toContain("composerOpen && (composerWrapped || attachments.length > 0)");
		const rect =
			petCss.match(/\.pet-window__quickbar--composing\.pet-window__quickbar--composer-rect\s*\{([^}]*)\}/)?.[1] ??
			"";
		expect(rect).toContain("border-radius: var(--radius-2xl)");
		const grid =
			petCss.match(/\.pet-window__quickbar--composer-rect \.pet-window__quickbar-composer\s*\{([^}]*)\}/)?.[1] ?? "";
		expect(grid).toContain("display: grid");
		expect(grid).toContain('"body body body"');
		expect(grid).toContain('"lead . send"');
		expect(grid).toContain("grid-template-columns: 24px minmax(0, 1fr) 24px");
		const field =
			petCss.match(/\.pet-window__quickbar--composer-rect \.pet-window__quickbar-field\s*\{([^}]*)\}/)?.[1] ?? "";
		expect(field).toContain("grid-area: body");
		expect(field).toContain("flex-direction: column");
		const chips =
			petCss.match(/\.pet-window__quickbar--composer-rect \.pet-window__quickbar-attachments\s*\{([^}]*)\}/)?.[1] ??
			"";
		expect(chips).toContain("display: flex");
		expect(chips).toContain("flex-wrap: wrap");
		const lead =
			petCss.match(/\.pet-window__quickbar--composer-rect \.pet-window__quickbar-btn--lead\s*\{([^}]*)\}/)?.[1] ??
			"";
		expect(lead).toContain("grid-area: lead");
		expect(lead).toContain("justify-self: start");
		const send =
			petCss.match(/\.pet-window__quickbar--composer-rect \.pet-window__quickbar-btn--send\s*\{([^}]*)\}/)?.[1] ??
			"";
		expect(send).toContain("grid-area: send");
		expect(send).toContain("justify-self: end");
	});
});

describe("focus / blur expands and collapses the capsule", () => {
	function Harness() {
		const focused = useCompanionWindowFocus();
		const [hovering, setHovering] = useState(false);
		const expanded = companionCapsuleExpanded({
			hovering,
			near: false,
			composerOpen: false,
			windowFocused: focused,
			dragging: false,
		});
		return createElement(
			"div",
			null,
			createElement(CompanionCapsuleWindow, {
				...noopHandlers,
				kind: "muse",
				art,
				name: "Hagen",
				expanded,
				hideLabel: "隐藏桌宠",
				onHide: () => {},
			}),
			createElement("button", { id: "hover-toggle", onClick: () => setHovering(value => !value) }, "hover"),
		);
	}

	test("window focus shows controls; blur hides them; hover holds the expanded state", () => {
		const container = mount(createElement(Harness));
		expect(container.querySelector("[data-pet-capsule-state]")?.getAttribute("data-pet-capsule-state")).toBe("rest");
		expect(container.querySelector("[data-capsule-hide]") === null).toBe(true);

		act(() => {
			window.dispatchEvent(new Event("focus"));
		});
		expect(container.querySelector("[data-pet-capsule-state]")?.getAttribute("data-pet-capsule-state")).toBe(
			"expanded",
		);
		expect(container.querySelector("[data-capsule-hide]") !== null).toBe(true);

		act(() => {
			window.dispatchEvent(new Event("blur"));
		});
		expect(container.querySelector("[data-pet-capsule-state]")?.getAttribute("data-pet-capsule-state")).toBe("rest");
		expect(container.querySelector("[data-capsule-hide]") === null).toBe(true);

		// Hover alone expands; blur must not collapse while the pointer holds it.
		act(() => {
			container.querySelector<HTMLButtonElement>("#hover-toggle")!.click();
		});
		expect(container.querySelector("[data-pet-capsule-state]")?.getAttribute("data-pet-capsule-state")).toBe(
			"expanded",
		);
		act(() => {
			window.dispatchEvent(new Event("focus"));
			window.dispatchEvent(new Event("blur"));
		});
		expect(container.querySelector("[data-pet-capsule-state]")?.getAttribute("data-pet-capsule-state")).toBe(
			"expanded",
		);
		act(() => {
			container.querySelector<HTMLButtonElement>("#hover-toggle")!.click();
		});
		expect(container.querySelector("[data-pet-capsule-state]")?.getAttribute("data-pet-capsule-state")).toBe("rest");
	});
});
