import { HeroComposer } from "@musepi/client-ui-composer/src/composer/HeroComposer";
/**
 * Branch-chip menu scroll jitter (workbench empty state).
 *
 * Report: with many branches, scrolling the open branch list makes the menu
 * position flicker up/down. This probe opens the branch menu over 60
 * branches, drives the inner scroller programmatically, and records the
 * menu's own rect + the list's scrollTop each frame. The defect signature
 * is the menu rect moving while only its inner list scrolls; the fixed
 * signature is a stable rect with a monotonically advancing scrollTop.
 */
import { act } from "react";
import { type GuiScenario, mount, sleep } from "../gui-probe-helpers";

const BRANCHES = Array.from({ length: 60 }, (_, i) => `feature/branch-${String(i).padStart(2, "0")}`);

const rpc = {
	request: async (method: string) => {
		if (method === "models.listAvailable") {
			return [{ id: "alpha", name: "Alpha", provider: "mock", providerLabel: "Mock", efforts: ["low", "high"] }];
		}
		if (method === "models.detail") return { id: "mock/alpha", efforts: ["low", "high"], defaultLevel: "low" };
		if (method === "models.list") return [];
		if (method === "git.branches") return { current: "main", branches: ["main", ...BRANCHES] };
		return null;
	},
	addEventListener: () => () => {},
} as never;

interface FrameReading {
	top: number;
	left: number;
	height: number;
	anchorTop: number;
	anchorBottom: number;
	maxHeight: string;
	bottom: string;
	transform: string;
	animationName: string;
	scrollTop: number;
	scrollHeight: number;
	clientHeight: number;
}

const frames: FrameReading[] = [];
const mutationLog: string[] = [];
let openedAtMs = 0;
let animationStartMs = -1;

async function sample(): Promise<void> {
	const menu = document.querySelector<HTMLElement>(".gui-menu-popup");
	const list = menu?.querySelector<HTMLElement>(".gui-menu-scroll");
	if (!menu || !list) return;
	const r = menu.getBoundingClientRect();
	const chipEl = [...document.querySelectorAll<HTMLButtonElement>("button.gui-project-chip")].find(b =>
		b.textContent?.includes("main"),
	);
	const ar = chipEl?.getBoundingClientRect();
	frames.push({
		top: Math.round(r.top * 10) / 10,
		left: Math.round(r.left * 10) / 10,
		height: Math.round(r.height),
		anchorTop: ar ? Math.round(ar.top * 10) / 10 : -1,
		anchorBottom: ar ? Math.round(ar.bottom * 10) / 10 : -1,
		maxHeight: menu.style.maxHeight,
		bottom: menu.style.bottom,
		transform: getComputedStyle(menu).transform,
		animationName: getComputedStyle(menu).animationName,
		scrollTop: Math.round(list.scrollTop),
		scrollHeight: list.scrollHeight,
		clientHeight: list.clientHeight,
	});
}

const scenario: GuiScenario = {
	// Capture the menu element itself: it opens upward from the chip at the
	// viewport top, outside the welcome element.
	capture: ".gui-menu-popup",
	// GIF replay (screencast, no resize): reopen via the branch chip's text,
	// then drag inside the list. The still PNG will miss the menu (the
	// screenshot's own resize closes it) — the frames are the visual proof.
	steps: [
		{ waitMs: 300 },
		{ click: 'button.gui-project-chip[aria-label="Git 分支"]', waitMs: 900 },
		{ drag: ".gui-menu-scroll", dragDy: -120, waitMs: 500 },
	],
	async render(root) {
		await mount(
			<div style={{ width: 1000, height: 620, background: "var(--color-surface)" }}>
				<HeroComposer
					onSubmit={() => {}}
					rpc={rpc}
					project="D:/repo"
					onProject={() => {}}
					presetModelId="mock/alpha"
				/>
			</div>,
			root,
		);
		await sleep(420);
		// Open the branch menu (the git-branch chip in the project row).
		const chip = [...document.querySelectorAll<HTMLButtonElement>("button.gui-project-chip")].find(b =>
			b.textContent?.includes("main"),
		);
		if (!chip) {
			const seen = [...document.querySelectorAll<HTMLElement>("button.gui-project-chip")].map(b =>
				JSON.stringify(b.textContent),
			);
			throw new Error(
				`branch chip not found; project chips: ${seen.join(" | ")} | all buttons: ${[
					...document.querySelectorAll("button"),
				]
					.slice(0, 8)
					.map(b => b.textContent)
					.join(" | ")}`,
			);
		}
		await act(async () => {
			openedAtMs = performance.now();
			chip.click();
			await sleep(80);
		});
		const list = () => document.querySelector<HTMLElement>(".gui-menu-popup .gui-menu-scroll");
		if (!list()) throw new Error("branch menu did not open");
		const mo = new MutationObserver(records => {
			for (const r of records) {
				if (r.type === "attributes") {
					mutationLog.push(`attr ${r.attributeName}: ${(r.target as HTMLElement).className.slice(0, 90)}`);
				} else {
					mutationLog.push(`childList +${r.addedNodes.length} -${r.removedNodes.length}`);
				}
			}
		});
		mo.observe(document.body, { attributes: true, childList: true, subtree: true, attributeFilter: ["class"] });
		document.addEventListener("animationstart", event => {
			const el = event.target as HTMLElement;
			if (el.classList?.contains("gui-menu-popup")) {
				mutationLog.push(`animationstart ${event.animationName} class=${el.className.slice(0, 80)}`);
				if (event.animationName === "gui-menu-in" && animationStartMs < 0) {
					animationStartMs = Math.round(event.timeStamp - openedAtMs);
				}
			}
		});
		// Let the two-phase enter finish before sampling the scroll sequence:
		// samples taken during the 130ms scale-in legitimately move. The
		// defect is motion AFTER it settles (a late-started enter replaying
		// mid-scroll), so the baseline sample comes after the wait.
		await sleep(420);
		await sample();
		// Drive the inner list down in steps, sampling after each settle.
		for (const top of [60, 140, 260, 420, 320, 180, 260]) {
			const el = list();
			if (!el) break;
			await act(async () => {
				el.scrollTop = top;
				el.dispatchEvent(new Event("scroll", { bubbles: true }));
				await sleep(50);
			});
			await sample();
		}
		// Close the menu: the GIF steps reopen it with a real pointer click
		// after the screencast starts (starting screencast resizes the
		// headless viewport, and the menu's resize listener closes it).
		await act(async () => {
			chip.click();
			await sleep(200);
		});
	},
	measure() {
		const tops = frames.map(f => f.top);
		const variance = tops.length ? Math.max(...tops) - Math.min(...tops) : 0;
		return {
			frames,
			mutations: mutationLog.slice(-30),
			menuPresentAtMeasure: document.querySelector(".gui-menu-popup") !== null,
			animationStartDelayMs: animationStartMs,
			rectSpread: Math.round(variance * 10) / 10,
			menuTopRange: tops.length ? `${Math.min(...tops)}..${Math.max(...tops)}` : "none",
		};
	},
	expect: {
		// Fixed behaviour: the menu box does not move while its inner list
		// scrolls (spread well under the flip distance, which is the menu
		// height). Before the fix this is the menu height itself.
		rectSpread: { max: 1 },
	},
};

export default {
	"branch-chip-scroll": scenario,
};
