/**
 * W573 — desktop pet capsule: idle/hover/composer stability + multiline
 * quick-bar composer (textarea autosize, Shift+Enter, attachments, menu).
 *
 * Drives the real pet-main.tsx and CSS inside a virtual main-process window:
 * `pet-set-window-size` resizes a bottom-center anchored virtual window
 * (W550), the root is resized like the real Electron viewport, a 120ms cursor
 * poll delivers real hitbox hover and 40/56px proximity, and every frame
 * samples the pill's SCREEN position to prove zero vertical jitter.
 */
import type { CompanionActivity, CompanionArtDescriptor } from "@musepi/client-core/src/lib/companion";
import type { GuiScenario } from "../gui-probe-helpers";

interface ProbeRect {
	x: number;
	y: number;
	width: number;
	height: number;
}
interface Bounds {
	x: number;
	y: number;
	width: number;
	height: number;
}
interface Sample {
	t: number;
	win: Bounds;
	pill: ProbeRect | null;
	slot: ProbeRect | null;
	quickbar: ProbeRect | null;
	composer: ProbeRect | null;
	field: ProbeRect | null;
	textarea: ProbeRect | null;
	reports: number;
	hover: boolean;
	near: boolean;
}
interface Store {
	bounds: Bounds;
	anchor: { centerX: number; bottom: number } | null;
	workArea: Bounds;
	reports: Array<{ t: number; width: number; height: number }>;
	hitboxes: Array<ProbeRect | null>;
	petRects: Array<ProbeRect | null>;
	hover: boolean;
	near: boolean;
	cursor: { x: number; y: number };
	hoverSends: number;
	nearSends: number;
	sends: Array<{ text: string; images: number | undefined; files: number | undefined }>;
	shiftState?: { sends: number; composerOpen: boolean; value: string };
	imeState?: { sends: number; composerOpen: boolean };
	samples: Sample[];
	listeners: {
		activity?: (payload: CompanionActivity) => void;
		hover?: (hovering: boolean) => void;
		proximity?: (near: boolean) => void;
	};
}
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

function probeStore(): Store {
	return (window as unknown as { __w573Store: Store }).__w573Store;
}

function rectOf(el: Element | null | undefined): ProbeRect | null {
	if (!el) return null;
	const r = el.getBoundingClientRect();
	return { x: r.left, y: r.top, width: r.width, height: r.height };
}

function localRect(rect: ProbeRect | null | undefined, rootRect: DOMRect): ProbeRect | null {
	if (!rect) return null;
	return {
		x: rect.x - rootRect.left,
		y: rect.y - rootRect.top,
		width: rect.width,
		height: rect.height,
	};
}

function reportSize(store: Store, size: { width: number; height: number } | null): void {
	if (!size) return;
	if (!store.anchor) {
		store.anchor = {
			centerX: store.bounds.x + store.bounds.width / 2,
			bottom: store.bounds.y + store.bounds.height,
		};
	}
	const width = Math.max(1, Math.min(Math.round(size.width), store.workArea.width));
	const height = Math.max(1, Math.min(Math.round(size.height), store.workArea.height));
	let x = Math.round(store.anchor.centerX - width / 2);
	let y = Math.round(store.anchor.bottom - height);
	x = Math.min(Math.max(x, store.workArea.x), store.workArea.x + store.workArea.width - width);
	y = Math.min(Math.max(y, store.workArea.y), store.workArea.y + store.workArea.height - height);
	const root = document.getElementById("root")!;
	root.style.width = `${width}px`;
	root.style.height = `${height}px`;
	store.bounds = { x, y, width, height };
	store.reports.push({ t: performance.now(), width, height });
}

function sample(store: Store, root: HTMLElement): Sample {
	const rootRect = root.getBoundingClientRect();
	const q = (sel: string) => root.querySelector<HTMLElement>(sel);
	const local = (sel: string) => localRect(rectOf(q(sel)), rootRect);
	const s: Sample = {
		t: performance.now(),
		win: { ...store.bounds },
		pill: local(".gui-pet-capsule"),
		slot: local(".pet-window__quickbar-slot"),
		quickbar: local(".pet-window__quickbar"),
		composer: local(".pet-window__quickbar-composer"),
		field: local(".pet-window__quickbar-field"),
		textarea: local(".pet-window__quickbar-input"),
		reports: store.reports.length,
		hover: store.hover,
		near: store.near,
	};
	return s;
}

function setTextareaValue(el: HTMLTextAreaElement, value: string): void {
	const proto = Object.getPrototypeOf(el);
	const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
	setter?.call(el, value);
	el.dispatchEvent(new Event("input", { bubbles: true }));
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

async function waitFor(predicate: () => boolean, timeoutMs = 5000): Promise<boolean> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (predicate()) return true;
		await sleep(60);
	}
	return false;
}

async function boot(root: HTMLElement): Promise<{
	store: Store;
	sampleFor: (ms: number) => Promise<Sample[]>;
	openComposer: () => Promise<void>;
	setCursorOnPill: (where: "center" | "edge" | "near" | "far") => Promise<void>;
}> {
	document.documentElement.style.background = "transparent";
	document.body.style.margin = "0";
	document.body.style.padding = "0";
	document.body.style.background = "transparent";
	document.body.style.overflow = "hidden";
	root.style.background = "transparent";
	root.style.margin = "0";
	root.style.maxWidth = "none";
	root.style.width = "320px";
	root.style.height = "290px";
	root.style.position = "relative";
	const extra = document.createElement("style");
	extra.textContent =
		"#root .pet-window { width: 100%; height: 100%; } #root .pet-window__stage { min-width: 0; }";
	document.head.appendChild(extra);
	const desiredTheme = document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark";
	const store: Store = {
		bounds: { x: 900, y: 650, width: 320, height: 290 },
		anchor: null,
		workArea: { x: 0, y: 0, width: 1920, height: 1040 },
		reports: [],
		hitboxes: [],
		petRects: [],
		hover: false,
		near: false,
		cursor: { x: -999, y: -999 },
		hoverSends: 0,
		nearSends: 0,
		sends: [],
		samples: [],
		listeners: {},
	};
	(window as unknown as { __w573Store: Store }).__w573Store = store;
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
			store.hitboxes.push(rect);
			return ok;
		},
		setPetRect(rect: ProbeRect | null) {
			store.petRects.push(rect);
			return ok;
		},
		setPetWindowSize(size: { width: number; height: number } | null) {
			reportSize(store, size);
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
		petComposerFocus() {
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
		petQuickSend(text: string, images?: unknown, files?: unknown) {
			store.sends.push({
				text,
				images: Array.isArray(images) ? images.length : undefined,
				files: Array.isArray(files) ? files.length : undefined,
			});
			return ok;
		},
	};
	await import("../../src/pet-main");
	await waitFor(
		() =>
			typeof store.listeners.activity === "function" &&
			typeof store.listeners.hover === "function" &&
			typeof store.listeners.proximity === "function",
		3000,
	);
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
		bot: { id: "bot-hagen", name: "Hagen" },
		pet,
		bubbles: { mode: "stacked", count: 0 },
	});
	// Main-process cursor poll: hover from hitbox; proximity from the sprite
	// rect with 40px enter / 56px leave hysteresis.
	window.setInterval(() => {
		const rootRect = document.getElementById("root")!.getBoundingClientRect();
		const hit = localRect(store.hitboxes[store.hitboxes.length - 1] ?? null, rootRect);
		if (hit) {
			const hx = store.bounds.x + hit.x;
			const hy = store.bounds.y + hit.y;
			const hovering =
				store.cursor.x >= hx &&
				store.cursor.x <= hx + hit.width &&
				store.cursor.y >= hy &&
				store.cursor.y <= hy + hit.height;
			if (hovering !== store.hover) {
				store.hover = hovering;
				store.hoverSends++;
				store.listeners.hover?.(hovering);
			}
		}
		const petRect = localRect(store.petRects[store.petRects.length - 1] ?? null, rootRect);
		let near = false;
		if (petRect) {
			const left = store.bounds.x + petRect.x;
			const top = store.bounds.y + petRect.y;
			const dx = Math.max(left - store.cursor.x, 0, store.cursor.x - (left + petRect.width));
			const dy = Math.max(top - store.cursor.y, 0, store.cursor.y - (top + petRect.height));
			const threshold = store.near ? 56 : 40;
			near = dx * dx + dy * dy <= threshold * threshold;
		}
		if (near !== store.near) {
			store.near = near;
			store.nearSends++;
			store.listeners.proximity?.(near);
		}
	}, 120);
	// Initial reported size → root; wait until the first report and layout settle.
	await waitFor(() => store.reports.length >= 1, 4000);
	await sleep(500);

	const setCursorOnPill = async (where: "center" | "edge" | "near" | "far"): Promise<void> => {
		const rootRect = root.getBoundingClientRect();
		const pill = rectOf(root.querySelector(".gui-pet-capsule"));
		const local = localRect(pill, rootRect);
		if (!local || where === "far") {
			store.cursor = { x: 0, y: 0 };
			return;
		}
		const cx = store.bounds.x + local.x;
		const cy = store.bounds.y + local.y;
		store.cursor =
			where === "center"
				? { x: cx + local.width / 2, y: cy + local.height / 2 }
				: where === "edge"
					? { x: cx + local.width - 1, y: cy + local.height - 1 }
					: { x: cx + local.width + 24, y: cy + local.height / 2 };
	};

	const sampleFor = async (ms: number): Promise<Sample[]> => {
		const rows: Sample[] = [];
		const loop = window.setInterval(() => rows.push(sample(store, root)), 16);
		await sleep(ms);
		window.clearInterval(loop);
		store.samples.push(...rows);
		return rows;
	};

	const openComposer = async (): Promise<void> => {
		await setCursorOnPill("center");
		await waitFor(() => root.querySelector(".pet-window__quickbar--expanded") !== null, 2500);
		await sleep(400);
		root
			.querySelector<HTMLButtonElement>(
				".pet-window__quickbar-btn:not(.pet-window__quickbar-btn--lead):not(.pet-window__quickbar-btn--send)",
			)
			?.click();
		await waitFor(() => root.querySelector(".pet-window__quickbar--composing") !== null, 2500);
		await sleep(700);
	};

	return { store, sampleFor, openComposer, setCursorOnPill };
}

function summarize(store: Store, root: HTMLElement) {
	const rootRect = root.getBoundingClientRect();
	const q = (sel: string) => root.querySelector<HTMLElement>(sel);
	const local = (sel: string) => localRect(rectOf(q(sel)), rootRect);
	const pill = local(".gui-pet-capsule");
	const slot = local(".pet-window__quickbar-slot");
	const quickbar = local(".pet-window__quickbar");
	const composer = local(".pet-window__quickbar-composer");
	const field = local(".pet-window__quickbar-field");
	const textareaEl = root.querySelector<HTMLTextAreaElement>(".pet-window__quickbar-input");
	const textarea = local(".pet-window__quickbar-input");
	const badge = local(".pet-window__badge");
	const menu = local(".pet-window__quickbar-menu");
	const attachmentsEl = root.querySelector<HTMLElement>(".pet-window__quickbar-attachments");
	const attachments = local(".pet-window__quickbar-attachments");
	const textareaStyle = textareaEl ? getComputedStyle(textareaEl) : null;
	const quickbarStyle = q(".pet-window__quickbar") ? getComputedStyle(q(".pet-window__quickbar")!) : null;
	const ps = store.samples;
	const screenTops = ps.map(s => (s.pill ? Math.round((s.win.y + s.pill.y) * 10) / 10 : null));
	const screenBottoms = ps.map(s =>
		s.pill ? Math.round((s.win.y + s.pill.y + s.pill.height) * 10) / 10 : null,
	);
	const distinctTops = [...new Set(screenTops)];
	const distinctBottoms = [...new Set(screenBottoms)];
	let maxStep = 0;
	for (let i = 1; i < screenTops.length; i++) {
		const a = screenTops[i - 1];
		const b = screenTops[i];
		if (a !== null && b !== null) maxStep = Math.max(maxStep, Math.abs(b - a));
	}
	const reportHeights = [...new Set(store.reports.map(r => r.height))];
	const reportWidths = [...new Set(store.reports.map(r => r.width))];
	const winHeights = [...new Set(ps.map(s => s.win.height))];
	const reportsDuringSampling =
		ps.length >= 2 ? (ps[ps.length - 1]!.reports - ps[0]!.reports) : 0;
	const first = ps[0];
	const last = ps[ps.length - 1];
	const anchorBottomDelta =
		first?.pill && last?.pill
			? Math.round((last.win.y + last.pill.y - (first.win.y + first.pill.y)) * 10) / 10
			: 0;
	const visibleArea = quickbarStyle !== null && parseFloat(quickbarStyle.opacity) > 0.05;
	// Paint/overflow coverage: every visible box must lie inside the window.
	const boxes: Array<[string, ProbeRect | null, boolean]> = [
		["pill", pill, true],
		["quickbar", quickbar, visibleArea],
		["composer", composer, visibleArea && composer !== null],
		["field", field, visibleArea && field !== null],
		["textarea", textarea, textarea !== null],
		["attachments", attachments, attachmentsEl !== null && visibleArea],
		["badge", badge, badge !== null],
		["menu", menu, menu !== null],
	];
	const insideWindow = Object.fromEntries(
		boxes.map(([name, box, visible]) => [
			name,
			!visible || box === null
				? true
				: box.x >= -1 &&
					box.y >= -1 &&
					box.x + box.width <= rootRect.width + 1 &&
					box.y + box.height <= rootRect.height + 1,
		]),
	);
	const fieldBox = field;
	const chips = [...root.querySelectorAll<HTMLElement>(".pet-window__quickbar-attachment")];
	const chipsInsideField =
		fieldBox !== null &&
		chips.every(chip => {
			const box = rectOf(chip);
			if (!box) return false;
			const left = box.x - rootRect.left;
			const top = box.y - rootRect.top;
			return (
				left >= fieldBox.x - 1 &&
				top >= fieldBox.y - 1 &&
				left + box.width <= fieldBox.x + fieldBox.width + 1 &&
				top + box.height <= fieldBox.y + fieldBox.height + 1
			);
		});
	const text = textareaEl?.value ?? "";
	const quickbarEl = q(".pet-window__quickbar");
	const lead = local(".pet-window__quickbar-btn--lead");
	const send = local(".pet-window__quickbar-btn--send");
	const leadBelowText =
		lead !== null && textarea !== null ? lead.y >= textarea.y + textarea.height - 0.5 : false;
	return {
		reports: store.reports.length,
		reportsDuringSampling,
		reportHeights,
		reportWidths,
		winHeights,
		pillScreenTops: distinctTops,
		pillScreenBottoms: distinctBottoms,
		distinctPillTopCount: distinctTops.length,
		distinctPillBottomCount: distinctBottoms.length,
		maxPillStep: Math.round(maxStep * 10) / 10,
		anchorBottomDelta,
		samples: ps.length,
		bounds: store.bounds,
		windowMatchesReport:
			Math.abs(rootRect.width - store.bounds.width) <= 1 &&
			Math.abs(rootRect.height - store.bounds.height) <= 1,
		windowWidth: Math.round(rootRect.width),
		windowHeight: Math.round(rootRect.height),
		hoverSends: store.hoverSends,
		nearSends: store.nearSends,
		hover: store.hover,
		near: store.near,
		capsuleState: q("[data-pet-capsule-state]")?.getAttribute("data-pet-capsule-state") ?? "",
		pill,
		slot,
		slotHeight: slot ? Math.round(slot.height * 10) / 10 : 0,
		quickbar,
		quickbarHeight: quickbar ? Math.round(quickbar.height * 10) / 10 : 0,
		quickbarWidth: quickbar ? Math.round(quickbar.width * 10) / 10 : 0,
		quickbarOpacity: quickbarStyle?.opacity ?? "",
		quickbarVisibility: quickbarStyle?.visibility ?? "",
		quickbarRadius: quickbarStyle?.borderRadius ?? "",
		composerRect: quickbarEl?.classList.contains("pet-window__quickbar--composer-rect") ?? false,
		leadBelowText,
		composer,
		composerHeight: composer ? Math.round(composer.height * 10) / 10 : 0,
		field,
		textarea,
		textareaHeight: textarea ? Math.round(textarea.height * 10) / 10 : 0,
		textareaScrollHeight: textareaEl?.scrollHeight ?? 0,
		textareaOverflowY: textareaStyle?.overflowY ?? "",
		textareaLineHeight: textareaStyle?.lineHeight ?? "",
		textareaValue: text,
		textareaLineCount: text === "" ? 0 : text.split("\n").length,
		attachmentCount: chips.length,
		chipsInsideField: chips.length === 0 ? true : chipsInsideField,
		attachments,
		menu,
		menuRows: root.querySelectorAll(".pet-window__quickbar-menu-row").length,
		insideWindow,
		quickbarInsideWindow: insideWindow.quickbar !== false && insideWindow.composer !== false,
		fieldInsideWindow: insideWindow.field !== false && insideWindow.textarea !== false,
		menuInsideWindow: insideWindow.menu !== false,
		contentFitsSlot: quickbar !== null && slot !== null ? quickbar.height <= slot.height + 0.5 : true,
		sends: store.sends.map(s => s.text),
		sendCount: store.sends.length,
		lastSendText: store.sends.at(-1)?.text ?? "",
		afterShiftSends: store.shiftState?.sends ?? -1,
		afterShiftComposerOpen: store.shiftState?.composerOpen ?? false,
		afterShiftValue: store.shiftState?.value ?? "",
		afterImeSends: store.imeState?.sends ?? -1,
		afterImeComposerOpen: store.imeState?.composerOpen ?? false,
		composerOpen: q(".pet-window__quickbar--composing") !== null,
	};
}

type RunOpts =
	| { kind: "idle" }
	| { kind: "hover" }
	| { kind: "single" }
	| { kind: "multiline"; lines: number }
	| { kind: "extreme"; lines: number; attachments: number; menu: boolean }
	| { kind: "keys" };

async function scenarioRun(root: HTMLElement, opts: RunOpts): Promise<void> {
	const { store, sampleFor, openComposer, setCursorOnPill } = await boot(root);
	if (opts.kind === "idle") {
		await setCursorOnPill("far");
		await sleep(350);
		await sampleFor(1600);
		return;
	}
	if (opts.kind === "hover") {
		await setCursorOnPill("center");
		await sleep(650);
		await sampleFor(1400);
		return;
	}
	if (opts.kind === "single") {
		await openComposer();
		const ta = root.querySelector<HTMLTextAreaElement>(".pet-window__quickbar-input");
		if (ta) setTextareaValue(ta, "单行输入内容");
		await sleep(500);
		await sampleFor(1100);
		return;
	}
	if (opts.kind === "multiline" || opts.kind === "extreme") {
		await openComposer();
		const ta = root.querySelector<HTMLTextAreaElement>(".pet-window__quickbar-input");
		if (ta) setTextareaValue(ta, Array.from({ length: opts.lines }, (_, i) => `第${i + 1}行输入内容`).join("\n"));
		await sleep(700);
		if (opts.kind === "extreme") {
			const bar = root.querySelector<HTMLElement>(".pet-window__quickbar");
			if (bar) dropFiles(bar, opts.attachments);
			await waitFor(() => (root.querySelectorAll(".pet-window__quickbar-attachment").length ?? 0) >= opts.attachments);
			await sleep(500);
			if (opts.menu) {
				root.querySelector<HTMLButtonElement>(".pet-window__quickbar-btn--lead")?.click();
				await waitFor(() => root.querySelector(".pet-window__quickbar-menu") !== null);
				await sleep(500);
			}
		}
		await sleep(400);
		await sampleFor(1200);
		return;
	}
	// keys: Shift+Enter does not send, composing Enter does not send, plain Enter sends.
	await openComposer();
	const ta = root.querySelector<HTMLTextAreaElement>(".pet-window__quickbar-input");
	if (ta) setTextareaValue(ta, "第一行\n第二行");
	await sleep(300);
	ta?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", shiftKey: true, bubbles: true, cancelable: true }));
	await sleep(180);
	store.shiftState = {
		sends: store.sends.length,
		composerOpen: root.querySelector(".pet-window__quickbar--composing") !== null,
		value: ta?.value ?? "",
	};
	ta?.dispatchEvent(
		new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true, cancelable: true }),
	);
	await sleep(180);
	store.imeState = {
		sends: store.sends.length,
		composerOpen: root.querySelector(".pet-window__quickbar--composing") !== null,
	};
	ta?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
	await sleep(400);
	store.samples.push(sample(store, root));
}

function scenario(opts: RunOpts) {
	return {
		capture: "#root",
		transparent: true,
		async render(root: HTMLElement) {
			await scenarioRun(root, opts);
		},
		measure() {
			const root = document.getElementById("root")!;
			return summarize(probeStore(), root);
		},
	};
}

const STATIC_SAMPLE = {
	reportsDuringSampling: 0,
	winHeights: [332],
	slotHeight: 200,
	windowHeight: 332,
	maxPillStep: 0,
	anchorBottomDelta: 0,
	windowMatchesReport: true,
	distinctPillTopCount: 1,
	distinctPillBottomCount: 1,
	quickbarInsideWindow: true,
	fieldInsideWindow: true,
};

export default {
	"w573-idle-stable": {
		...scenario({ kind: "idle" }),
		expect: {
			...STATIC_SAMPLE,
			reports: 1,
			reportsDuringSampling: 0,
			windowWidth: 183,
			capsuleState: "rest",
			quickbarVisibility: "hidden",
		},
	},
	"w573-hover-expanded": {
		...scenario({ kind: "hover" }),
		expect: {
			...STATIC_SAMPLE,
			reportsDuringSampling: 0,
			maxPillStep: 0,
			anchorBottomDelta: 0,
			windowWidth: 198,
			winHeights: [332],
			capsuleState: "expanded",
			quickbarOpacity: "1",
			quickbarVisibility: "visible",
			quickbarHeight: 24,
			quickbarWidth: 94,
			quickbarRadius: "9999px",
			composerRect: false,
			hover: true,
			near: true,
		},
	},
	"w573-composer-single-pill": {
		...scenario({ kind: "single" }),
		expect: {
			...STATIC_SAMPLE,
			windowWidth: 333,
			reports: { max: 22 },
			capsuleState: "expanded",
			composerOpen: true,
			composerRect: false,
			quickbarRadius: "9999px",
			leadBelowText: false,
			textareaLineCount: 1,
			textareaHeight: { min: 20, max: 24 },
			quickbarHeight: { min: 36, max: 40 },
			contentFitsSlot: true,
			fieldInsideWindow: true,
			quickbarInsideWindow: true,
		},
	},
	"w573-composer-multiline": {
		...scenario({ kind: "multiline", lines: 5 }),
		expect: {
			...STATIC_SAMPLE,
			windowWidth: 333,
			reports: { max: 24 },
			capsuleState: "expanded",
			composerOpen: true,
			composerRect: true,
			quickbarRadius: "16px",
			leadBelowText: true,
			quickbarHeight: { min: 134, max: 142 },
			textareaLineCount: 5,
			textareaHeight: { min: 90, max: 96 },
			contentFitsSlot: true,
			fieldInsideWindow: true,
			quickbarInsideWindow: true,
		},
	},
	"w573-composer-8-lines-scroll": {
		...scenario({ kind: "multiline", lines: 8 }),
		expect: {
			...STATIC_SAMPLE,
			windowWidth: 333,
			reports: { max: 24 },
			composerOpen: true,
			composerRect: true,
			quickbarRadius: "16px",
			leadBelowText: true,
			textareaLineCount: 8,
			textareaHeight: { min: 90, max: 96 },
			textareaOverflowY: "auto",
			textareaScrollHeight: { min: 130 },
			contentFitsSlot: true,
		},
	},
	"w573-composer-attachments-menu-extreme": {
		...scenario({ kind: "extreme", lines: 5, attachments: 4, menu: true }),
		expect: {
			anchorBottomDelta: 0,
			maxPillStep: 0,
			distinctPillTopCount: 1,
			distinctPillBottomCount: 1,
			slotHeight: 200,
			reports: { max: 26 },
			windowMatchesReport: true,
			composerOpen: true,
			composerRect: true,
			quickbarRadius: "16px",
			leadBelowText: true,
			quickbarHeight: { min: 180, max: 200 },
			attachmentCount: 4,
			chipsInsideField: true,
			menuRows: 5,
			menuInsideWindow: true,
			contentFitsSlot: true,
			fieldInsideWindow: true,
			quickbarInsideWindow: true,
			textareaLineCount: 5,
			textareaHeight: { min: 90, max: 96 },
			windowHeight: { min: 332 },
		},
	},
	"w573-composer-enter-guards": {
		...scenario({ kind: "keys" }),
		expect: {
			slotHeight: 200,
			reports: { max: 22 },
			afterShiftSends: 0,
			afterShiftComposerOpen: true,
			afterShiftValue: "第一行\n第二行",
			afterImeSends: 0,
			afterImeComposerOpen: true,
			sendCount: 1,
			lastSendText: "第一行\n第二行",
			composerOpen: false,
			distinctPillTopCount: 1,
			anchorBottomDelta: 0,
		},
	},
} satisfies Record<string, GuiScenario>;
