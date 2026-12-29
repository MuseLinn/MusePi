/**
 * 设置 → 外观 opens on the session itself: a hero card that carries the real
 * island / transcript rows / composer, so the page answers "what will this
 * look like" before it lists the switches that change it. The theme rows come
 * first under it, and the separate 效果预览 section is gone — a second copy of
 * the same sample below the fold was the page's largest redundancy.
 */
import "./happy-dom-shim";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { setLocale, t } from "@musepi/client-core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import AppearanceSettingsPage from "../src/plugins/ui-settings-appearance/page";

let root: Root | null = null;
let host: HTMLDivElement | null = null;

beforeEach(() => {
	localStorage.clear();
});

afterEach(() => {
	if (root) act(() => root?.unmount());
	root = null;
	host?.remove();
	host = null;
	localStorage.clear();
	setLocale("en-US");
});

function mount(locale: "zh-CN" | "en-US" = "zh-CN"): HTMLDivElement {
	setLocale(locale);
	const el = document.createElement("div");
	document.body.appendChild(el);
	root = createRoot(el);
	act(() => {
		root?.render(<AppearanceSettingsPage showAvatars onToggleAvatars={() => {}} rpc={null} />);
	});
	host = el;
	return el;
}

describe("appearance hero", () => {
	it("renders the session card inside the app shell", () => {
		const scope = mount();
		const hero = scope.querySelector(".gui-appearance-hero .gui-effect-preview--session");
		if (!hero) throw new Error("hero session card missing");
		expect(hero.querySelector(".gui-agent-island") !== null).toBe(true);
		expect(hero.querySelector(".gui-effect-preview-composer") !== null).toBe(true);
		expect(hero.querySelectorAll(".tr-row").length).toBeGreaterThan(0);

		// The shell is the real app chrome: left rail + chat card + right rail,
		// inert so the preview cannot be clicked or tabbed into.
		const shell = scope.querySelector(".gui-appearance-hero-window");
		expect(shell?.hasAttribute("inert")).toBe(true);
		expect(shell?.querySelector(".gui-rail") !== null).toBe(true);
		expect(shell?.querySelector(".gui-right-rail") !== null).toBe(true);

		const firstSection = scope.querySelector(".gui-settings-section");
		expect(hero.compareDocumentPosition(firstSection!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
	});

	it("starts the settings at the theme and drops the duplicate preview", () => {
		const scope = mount();
		const titles = [...scope.querySelectorAll(".gui-settings-section-title")].map(n => n.textContent);
		expect(titles[0]).toBe(t("settings.theme"));
		expect(titles).not.toContain(t("general.effectsPreview"));
		// The separate 效果预览 settings section is gone: only the hero session
		// preview is visible on mount (the zero-height sticky overlay dock stays
		// mounted hidden/inert until the hero scrolls out of view).
		expect(scope.querySelectorAll(".gui-settings-section .gui-effect-preview--session")).toHaveLength(0);
		expect(scope.querySelectorAll(".gui-appearance-hero .gui-effect-preview--session")).toHaveLength(1);
		const visiblePreviews = [...scope.querySelectorAll(".gui-effect-preview--session")].filter(
			el => el.closest('[aria-hidden="true"]') === null,
		);
		expect(visiblePreviews).toHaveLength(1);
	});

	it("shows the resting activity fold when leaving the welcome prompt scene", () => {
		const scope = mount();
		const hero = scope.querySelector(".gui-effect-preview--session");
		expect(hero === null).toBe(false);
		// The hero opens on the prompt welcome beat; selecting the finished reply
		// tab renders the resting collapsed activity fold without expanding rows.
		const replyTab = [...scope.querySelectorAll<HTMLButtonElement>('.gui-appearance-hero-scenes [role="tab"]')].at(
			-1,
		);
		expect(replyTab !== undefined).toBe(true);
		act(() => replyTab?.click());
		expect(hero?.querySelector(".tr-round-fold") !== null).toBe(true);
		expect(hero?.querySelector(".tr-activity-preview-rows") === null).toBe(true);
	});

	it("aligns the preview fold row with the reply column (no reserved avatar rail) — W525", () => {
		const scope = mount();
		const hero = scope.querySelector(".gui-effect-preview--session");
		if (!hero) throw new Error("hero missing");
		const replyTab = [...scope.querySelectorAll<HTMLButtonElement>('.gui-appearance-hero-scenes [role="tab"]')].at(
			-1,
		);
		act(() => replyTab?.click());
		const fold = hero.querySelector(".tr-round-fold");
		const foldRow = fold?.closest(".tr-row");
		const replyRow = [...hero.querySelectorAll<HTMLElement>(".tr-row--assistant")].at(-1);
		expect(foldRow != null).toBe(true);
		expect(replyRow !== undefined).toBe(true);
		// The preview has no per-row orb rail: any row carrying `tr-row--railed`
		// reserves an empty 40/64px gutter column and shifts the fold header right
		// while the reply stays flush-left. Both rows share empty-gutter columns.
		expect(foldRow?.classList.contains("tr-row--assistant")).toBe(true);
		expect(foldRow?.classList.contains("tr-row--railed")).toBe(false);
		expect(hero.querySelectorAll(".tr-row--railed")).toHaveLength(0);
		expect(foldRow?.querySelector(":scope > .tr-gutter")?.childNodes.length).toBe(0);
		expect(replyRow?.querySelector(":scope > .tr-gutter")?.childNodes.length).toBe(0);
	});
});
