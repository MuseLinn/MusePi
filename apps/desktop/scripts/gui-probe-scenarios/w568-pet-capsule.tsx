/**
 * W568 — desktop pet capsule: stable reserved quick-bar slot, shadow-safe
 * transparent window, and no hover lift of the pill.
 *
 * Drives the real pet-main.tsx through the real pet bridge in a window-sized
 * transparent root (the root is resized to the renderer-reported window size,
 * like the main process does) and captures RGBA PNGs with the page backdrop
 * transparent so border pixels can be checked for alpha=0.
 */
import type { CompanionActivity, CompanionArtDescriptor } from "@musepi/client-core/src/lib/companion";
import type { GuiScenario } from "../gui-probe-helpers";

interface ProbeRect {
	x: number;
	y: number;
	width: number;
	height: number;
}

interface PetSnap {
	window: ProbeRect;
	pill: ProbeRect | null;
	slot: ProbeRect | null;
	quickbar: ProbeRect | null;
	reported: { width: number; height: number } | null;
}

interface PetProbeStore {
	calls: {
		hitbox: Array<ProbeRect | null>;
		rect: Array<ProbeRect | null>;
		windowSize: Array<{ width: number; height: number } | null>;
		composerFocus: boolean[];
	};
	listeners: {
		activity?: (payload: CompanionActivity) => void;
		hover?: (hovering: boolean) => void;
		proximity?: (near: boolean) => void;
	};
	snapshots: PetSnap[];
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

function probeStore(): PetProbeStore {
	return (window as unknown as { __w568PetProbe: PetProbeStore }).__w568PetProbe;
}

function rectOf(el: Element | null | undefined): ProbeRect | null {
	if (!el) return null;
	const r = el.getBoundingClientRect();
	return { x: r.left, y: r.top, width: r.width, height: r.height };
}

function lastReported(store: PetProbeStore): { width: number; height: number } | null {
	for (let i = store.calls.windowSize.length - 1; i >= 0; i--) {
		const value = store.calls.windowSize[i];
		if (value) return value;
	}
	return null;
}

function snap(root: HTMLElement, store: PetProbeStore): PetSnap {
	return {
		window: rectOf(root)!,
		pill: rectOf(root.querySelector(".gui-pet-capsule")),
		slot: rectOf(root.querySelector(".pet-window__quickbar-slot")),
		quickbar: rectOf(root.querySelector(".pet-window__quickbar")),
		reported: lastReported(store),
	};
}

async function fitRoot(root: HTMLElement, store: PetProbeStore): Promise<void> {
	for (let i = 0; i < 7; i++) {
		await sleep(280);
		const reported = lastReported(store);
		if (!reported) continue;
		const rootRect = root.getBoundingClientRect();
		const matches =
			Math.abs(rootRect.width - reported.width) <= 1 &&
			Math.abs(rootRect.height - reported.height) <= 1 &&
			Math.abs(rootRect.width - Math.round(rootRect.width)) <= 1;
		if (matches && i > 0) {
			await sleep(320);
			return;
		}
		root.style.width = `${reported.width}px`;
		root.style.height = `${reported.height}px`;
		await sleep(460);
	}
}

async function waitFor(predicate: () => boolean, timeoutMs = 4000): Promise<boolean> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (predicate()) return true;
		await sleep(60);
	}
	return false;
}

function dropFiles(target: HTMLElement, count: number): void {
	const dt = new DataTransfer();
	for (let i = 0; i < count; i++) {
		dt.items.add(new File([`note ${i + 1}`], `note-${i + 1}.txt`, { type: "text/plain" }));
	}
	for (const type of ["dragenter", "dragover", "drop"]) {
		target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt }));
	}
}

type W568Opts = {
	expand?: "hover" | "composer";
	badgeCount?: number;
	menu?: boolean;
	attachments?: number;
	botName?: string;
};

async function renderPet(root: HTMLElement, opts: W568Opts): Promise<void> {
	document.documentElement.style.background = "transparent";
	document.body.style.margin = "0";
	document.body.style.padding = "0";
	document.body.style.background = "transparent";
	document.body.style.overflow = "hidden";
	root.style.background = "transparent";
	root.style.margin = "0";
	root.style.maxWidth = "none";
	root.style.width = "560px";
	root.style.height = "360px";
	root.style.position = "relative";
	const extra = document.createElement("style");
	extra.textContent =
		"#root .pet-window { width: 100%; height: 100%; } #root .pet-window__stage { min-width: 0; }";
	document.head.appendChild(extra);
	const desiredTheme = document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark";
	const store: PetProbeStore = {
		calls: { hitbox: [], rect: [], windowSize: [], composerFocus: [] },
		listeners: {},
		snapshots: [],
	};
	(window as unknown as { __w568PetProbe: PetProbeStore }).__w568PetProbe = store;
	const ok = Promise.resolve({ ok: true });
	(window as unknown as { electronAPI: Record<string, unknown> }).electronAPI = {
		onPetActivity(cb: (payload: CompanionActivity) => void) {
			store.listeners.activity = cb;
			return () => {};
		},
		onPetHover(cb: (hovering: boolean) => void) {
			store.listeners.hover = cb;
			return () => {};
		},
		onPetProximity(cb: (near: boolean) => void) {
			store.listeners.proximity = cb;
			return () => {};
		},
		onPetGaze() {
			return () => {};
		},
		onPetDock() {
			return () => {};
		},
		onPetShowing() {
			return () => {};
		},
		onPetAnimatingOut() {
			return () => {};
		},
		setPetHitbox(rect: ProbeRect | null) {
			store.calls.hitbox.push(rect);
			return ok;
		},
		setPetRect(rect: ProbeRect | null) {
			store.calls.rect.push(rect);
			return ok;
		},
		setPetWindowSize(size: { width: number; height: number } | null) {
			store.calls.windowSize.push(size);
			return ok;
		},
		movePetWindowByClient() {
			return ok;
		},
		petDragArm() {
			return ok;
		},
		petDragEnd() {
			return ok;
		},
		focusMainWindow() {
			return ok;
		},
		petContextMenu() {
			return ok;
		},
		petComposerFocus(focusable: boolean) {
			store.calls.composerFocus.push(focusable);
			return ok;
		},
		petQuickCommand() {
			return ok;
		},
		bubblesAdvanceMode() {
			return ok;
		},
		requestPetState() {
			return ok;
		},
		petQuickSend() {
			return ok;
		},
	};
	await import("../../src/pet-main");
	await sleep(350);
	const pet: CompanionArtDescriptor = {
		mode: "vector",
		kind: "builtin",
		id: "musepi-note-bot",
		renderer: "note",
	};
	store.listeners.activity?.({
		mood: "rest",
		theme: desiredTheme,
		locale: "zh-CN",
		scale: 1,
		capsuleStyle: "muse",
		bot: { id: "bot-hagen", name: opts.botName ?? "Hagen" },
		pet,
		bubbles: { mode: "stacked", count: opts.badgeCount ?? 0 },
	});
	await sleep(300);
	await fitRoot(root, store);
	store.snapshots.push(snap(root, store));
	if (opts.expand) {
		store.listeners.proximity?.(true);
		store.listeners.hover?.(true);
		await sleep(700);
		if (opts.expand === "composer") {
			const firstRowButton = root.querySelector<HTMLButtonElement>(
				".pet-window__quickbar-btn:not(.pet-window__quickbar-btn--lead):not(.pet-window__quickbar-btn--send)",
			);
			firstRowButton?.click();
			await waitFor(() => root.querySelector(".pet-window__quickbar--composing") !== null);
			await sleep(750);
			if (opts.menu) {
				root.querySelector<HTMLButtonElement>(".pet-window__quickbar-btn--lead")?.click();
				await waitFor(() => root.querySelector(".pet-window__quickbar-menu") !== null);
				await sleep(350);
			}
			if (opts.attachments) {
				const bar = root.querySelector<HTMLElement>(".pet-window__quickbar");
				if (bar) dropFiles(bar, opts.attachments);
				await waitFor(
					() =>
						(root.querySelectorAll(".pet-window__quickbar-attachment").length ?? 0) >=
						(opts.attachments ?? 0),
				);
				await sleep(900);
			}
		}
		await fitRoot(root, store);
		store.snapshots.push(snap(root, store));
	}
	await sleep(350);
}

function shadowExtents(boxShadow: string): { left: number; right: number; top: number; bottom: number } {
	const out = { left: 0, right: 0, top: 0, bottom: 0 };
	if (!boxShadow || boxShadow === "none") return out;
	for (const layer of boxShadow.split(/,(?![^(]*\))/)) {
		if (/\binset\b/.test(layer)) continue;
		const lengths = [...layer.matchAll(/(-?\d+(?:\.\d+)?)px/g)].map(match => Number(match[1]));
		if (lengths.length < 4) continue;
		const [offsetX, offsetY, blur, spread] = lengths.slice(-4) as [number, number, number, number];
		out.left = Math.max(out.left, Math.max(0, blur + spread - offsetX));
		out.right = Math.max(out.right, Math.max(0, blur + spread + offsetX));
		out.top = Math.max(out.top, Math.max(0, blur + spread - offsetY));
		out.bottom = Math.max(out.bottom, Math.max(0, blur + spread + offsetY));
	}
	return out;
}

function covers(outer: ProbeRect | null, inner: ProbeRect | null, slack = 1): boolean {
	if (!outer || !inner) return false;
	return (
		inner.x >= outer.x - slack &&
		inner.y >= outer.y - slack &&
		inner.x + inner.width <= outer.x + outer.width + slack &&
		inner.y + inner.height <= outer.y + outer.height + slack
	);
}

function anchorSnap(snapValue: PetSnap | undefined): {
	centerFromCenter: number;
	bottomFromBottom: number;
} | null {
	if (!snapValue?.pill || !snapValue.window) return null;
	return {
		centerFromCenter: snapValue.pill.x + snapValue.pill.width / 2 - (snapValue.window.x + snapValue.window.width / 2),
		bottomFromBottom: snapValue.window.y + snapValue.window.height - (snapValue.pill.y + snapValue.pill.height),
	};
}

function measurePet(): Record<string, unknown> {
	const store = probeStore();
	const root = document.querySelector<HTMLElement>("#root")!;
	const windowRect = rectOf(root)!;
	const pillEl = document.querySelector<HTMLElement>(".gui-pet-capsule");
	const pillBody = document.querySelector<HTMLElement>(".pet-window__capsule-pill");
	const quickbar = document.querySelector<HTMLElement>(".pet-window__quickbar");
	const slot = document.querySelector<HTMLElement>(".pet-window__quickbar-slot");
	const badge = document.querySelector<HTMLElement>(".pet-window__badge");
	const menu = document.querySelector<HTMLElement>(".pet-window__quickbar-menu");
	const composer = document.querySelector<HTMLElement>(".pet-window__quickbar-composer");
	const attachments = document.querySelector<HTMLElement>(".pet-window__quickbar-field");
	const quickbarStyle = quickbar ? getComputedStyle(quickbar) : null;
	const slotStyle = slot ? getComputedStyle(slot) : null;
	const quickbarVisible =
		quickbar !== null &&
		quickbarStyle !== null &&
		parseFloat(quickbarStyle.opacity) > 0.05 &&
		quickbarStyle.visibility !== "hidden";
	const pillBox = rectOf(pillEl);
	const bodyBox = pillBox ?? rectOf(pillBody);
	const quickbarBox = rectOf(quickbar);
	const slotBox = rectOf(slot);
	const badgeBox = rectOf(badge);
	const menuBox = rectOf(menu);
	const composerBox = rectOf(composer);
	const attachmentBox = rectOf(attachments);
	const hitbox = store.calls.hitbox[store.calls.hitbox.length - 1] ?? null;
	const reported = lastReported(store);
	const windowSize = { width: windowRect.width, height: windowRect.height };
	const visiblePaint: Array<{ el: HTMLElement | null; rect: ProbeRect | null }> = [
		{ el: pillEl, rect: pillBox },
		{ el: quickbarVisible ? quickbar : null, rect: quickbarVisible ? quickbarBox : null },
		{ el: badge, rect: badgeBox },
		{ el: menu, rect: menuBox },
		{ el: attachments, rect: attachmentBox },
	];
	let minShadowMargin = Infinity;
	let minContentMargin = Infinity;
	for (const { el, rect } of visiblePaint) {
		if (!el || !rect) continue;
		const style = getComputedStyle(el);
		const ext = shadowExtents(style.boxShadow);
		const margins = [
			rect.x - ext.left - windowRect.x,
			windowRect.x + windowRect.width - (rect.x + rect.width + ext.right),
			rect.y - ext.top - windowRect.y,
			windowRect.y + windowRect.height - (rect.y + rect.height + ext.bottom),
		];
		const contentMargins = [
			rect.x - windowRect.x,
			windowRect.x + windowRect.width - (rect.x + rect.width),
			rect.y - windowRect.y,
			windowRect.y + windowRect.height - (rect.y + rect.height),
		];
		minShadowMargin = Math.min(minShadowMargin, ...margins);
		minContentMargin = Math.min(minContentMargin, ...contentMargins);
	}
	const firstSnap = store.snapshots[0];
	const lastSnap = store.snapshots[store.snapshots.length - 1];
	const firstAnchor = anchorSnap(firstSnap);
	const lastAnchor = anchorSnap(lastSnap);
	const firstReport = firstSnap?.reported ?? null;
	const lastReport = lastSnap?.reported ?? reported;
	const quickbarButtons = quickbar ? [...quickbar.querySelectorAll<HTMLElement>(".pet-window__quickbar-btn")] : [];
	const quickbarComposerVisible = quickbar?.classList.contains("pet-window__quickbar--composing") ?? false;
	const menuVisible = menu !== null && (menuBox?.width ?? 0) > 0 && (menuBox?.height ?? 0) > 0;
	return {
		theme: document.documentElement.getAttribute("data-theme") ?? "",
		capsuleStyle: document.querySelector(".pet-window")?.getAttribute("data-pet-capsule-style") ?? "",
		capsuleState: document.querySelector("[data-pet-capsule-state]")?.getAttribute("data-pet-capsule-state") ?? "",
		hideVisible: root.querySelector("[data-capsule-hide]") !== null,
		composerVisible: quickbarComposerVisible,
		menuVisible,
		menuRowCount: root.querySelectorAll(".pet-window__quickbar-menu-row").length,
		attachmentCount: root.querySelectorAll(".pet-window__quickbar-attachment").length,
		attachmentNamesInField: root.querySelectorAll(
			".pet-window__quickbar-field .pet-window__quickbar-attachment-name",
		).length,
		attachmentsOutsideField:
			root.querySelectorAll(".pet-window__quickbar-attachment").length -
			root.querySelectorAll(".pet-window__quickbar-field .pet-window__quickbar-attachment").length,
		composerBox,
		menuBox,
		attachmentBox,
		pillBox,
		quickbarBox,
		slotBox,
		badgeBox,
		windowSize,
		reportedWindow: reported,
		windowMatchesReport:
			reported !== null &&
			Math.abs(windowSize.width - reported.width) <= 1 &&
			Math.abs(windowSize.height - reported.height) <= 1,
		slotReserved: slotBox !== null && slotBox.height >= 66.5,
		slotMinHeight: slotStyle?.minHeight ?? "",
		slotHeight: slotBox?.height ?? 0,
		slotInsideWindow: covers(windowRect, slotBox),
		pillInsideWindow: covers(windowRect, pillBox),
		quickbarInsideWindow: covers(windowRect, quickbarBox),
		badgeInsideWindow: covers(windowRect, badgeBox),
		menuInsideWindow: covers(windowRect, menuBox),
		quickbarVisible,
		quickbarOpacity: quickbarStyle?.opacity ?? "",
		quickbarVisibility: quickbarStyle?.visibility ?? "",
		quickbarPointerEvents: quickbarStyle?.pointerEvents ?? "",
		quickbarTransform: quickbarStyle?.transform ?? "",
		quickbarWidth: quickbarBox?.width ?? 0,
		quickbarHeight: quickbarBox?.height ?? 0,
		badgeVisible: badge !== null,
		pillWidth: pillBox?.width ?? 0,
		pillHeight: pillBox?.height ?? 0,
		pillCenterFromWindowCenter:
			pillBox !== null
				? Math.round((pillBox.x + pillBox.width / 2 - (windowRect.x + windowRect.width / 2)) * 10) / 10
				: null,
		pillBottomFromWindowBottom:
			pillBox !== null
				? Math.round((windowRect.y + windowRect.height - (pillBox.y + pillBox.height)) * 10) / 10
				: null,
		heightDeltaFromRest: firstReport && lastReport ? lastReport.height - firstReport.height : null,
		widthDeltaFromRest: firstReport && lastReport ? lastReport.width - firstReport.width : null,
		anchorBottomDelta:
			firstAnchor && lastAnchor
				? Math.round((lastAnchor.bottomFromBottom - firstAnchor.bottomFromBottom) * 10) / 10
				: null,
		anchorCenterDelta:
			firstAnchor && lastAnchor
				? Math.round((lastAnchor.centerFromCenter - firstAnchor.centerFromCenter) * 10) / 10
				: null,
		shadowInsideWindow: minShadowMargin >= -0.5,
		minShadowMargin: Number.isFinite(minShadowMargin) ? Math.round(minShadowMargin * 10) / 10 : -999,
		minContentMargin: Number.isFinite(minContentMargin) ? Math.round(minContentMargin * 10) / 10 : -999,
		hitbox,
		hitboxEqualsBodyOnly:
			hitbox !== null && bodyBox !== null
				? covers(hitbox, bodyBox) &&
					Math.abs(hitbox.x - bodyBox.x) <= 1 &&
					Math.abs(hitbox.y - bodyBox.y) <= 1 &&
					Math.abs(hitbox.width - bodyBox.width) <= 1 &&
					Math.abs(hitbox.height - bodyBox.height) <= 1
				: false,
		hitboxCoversBody: covers(hitbox, bodyBox),
		hitboxCoversQuickbar: quickbarVisible && covers(hitbox, quickbarBox),
		hitboxCoversBadge: covers(hitbox, badgeBox),
		hitboxArea: hitbox ? Math.round(hitbox.width * hitbox.height) : 0,
		quickbarButtonCount: quickbarButtons.length,
		composerFocusCalls: store.calls.composerFocus.length,
	};
}

function scenario(opts: W568Opts) {
	return {
		capture: "#root",
		transparent: true,
		render: (root: HTMLElement) => renderPet(root, opts),
		measure: measurePet,
	};
}

export default {
	"w568-pet-muse-rest": {
		...scenario({}),
		expect: {
			capsuleStyle: "muse",
			capsuleState: "rest",
			quickbarVisible: false,
			quickbarOpacity: "0",
			quickbarVisibility: "hidden",
			composerVisible: false,
			menuVisible: false,
			attachmentCount: 0,
			slotReserved: true,
			slotHeight: 200,
			slotInsideWindow: true,
			pillInsideWindow: true,
			hitboxEqualsBodyOnly: true,
			hitboxCoversQuickbar: false,
			windowMatchesReport: true,
			shadowInsideWindow: true,
			minShadowMargin: { min: 0 },
		},
	},
	"w568-pet-muse-hover": {
		...scenario({ expand: "hover", badgeCount: 3 }),
		expect: {
			capsuleState: "expanded",
			quickbarVisible: true,
			quickbarOpacity: "1",
			quickbarVisibility: "visible",
			composerVisible: false,
			menuVisible: false,
			badgeVisible: true,
			hideVisible: true,
			slotReserved: true,
			slotHeight: 200,
			slotInsideWindow: true,
			hitboxEqualsBodyOnly: false,
			hitboxCoversQuickbar: true,
			hitboxCoversBadge: true,
			hitboxCoversBody: true,
			badgeInsideWindow: true,
			windowMatchesReport: true,
			shadowInsideWindow: true,
			minShadowMargin: { min: 0 },
			heightDeltaFromRest: 0,
			anchorBottomDelta: { min: -0.5, max: 0.5 },
			anchorCenterDelta: { min: -0.5, max: 0.5 },
		},
	},
	"w568-pet-composer-open": {
		...scenario({ expand: "composer" }),
		expect: {
			capsuleState: "expanded",
			composerVisible: true,
			menuVisible: false,
			attachmentCount: 0,
			quickbarVisible: true,
			quickbarOpacity: "1",
			quickbarWidth: { min: 259, max: 263 },
			quickbarHeight: { min: 36, max: 38 },
			slotReserved: true,
			slotHeight: 200,
			hitboxCoversBody: true,
			hitboxCoversQuickbar: true,
			windowMatchesReport: true,
			shadowInsideWindow: true,
			minShadowMargin: { min: 0 },
			heightDeltaFromRest: 0,
			anchorBottomDelta: { min: -0.5, max: 0.5 },
			anchorCenterDelta: { min: -0.5, max: 0.5 },
		},
	},
	"w568-pet-menu-attachments-extreme": {
		...scenario({ expand: "composer", menu: true, attachments: 4 }),
		expect: {
			capsuleState: "expanded",
			composerVisible: true,
			menuVisible: true,
			menuRowCount: 5,
			attachmentCount: 4,
			attachmentNamesInField: 4,
			attachmentsOutsideField: 0,
			quickbarVisible: true,
			quickbarOpacity: "1",
			quickbarWidth: { min: 359, max: 363 },
			quickbarHeight: { min: 114, max: 122 },
			slotReserved: true,
			slotHeight: 200,
			hitboxCoversBody: true,
			hitboxCoversQuickbar: true,
			menuInsideWindow: true,
			windowMatchesReport: true,
			shadowInsideWindow: true,
			minShadowMargin: { min: 0 },
			anchorBottomDelta: { min: -0.5, max: 0.5 },
			anchorCenterDelta: { min: -0.5, max: 0.5 },
		},
	},
} satisfies Record<string, GuiScenario>;

