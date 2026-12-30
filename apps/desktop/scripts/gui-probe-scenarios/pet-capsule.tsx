import { getLocaleSnapshot, setLocale, t } from "@musepi/client-core";
import type { CompanionActivity, CompanionArtDescriptor } from "@musepi/client-core/src/lib/companion";
import { HeroComposer } from "@musepi/client-ui-composer/src/composer/HeroComposer";
import { GuiHeader } from "@musepi/client-ui-layout/src/client/GuiHeader";
/**
 * W480 — 「迷你界面和伙伴」设置页 + 桌宠胶囊样式探针。
 *
 * 真实组件 + 真实样式表：
 *  - settings-*：真实 SettingsView（含导航、页标题）+ 真实 ui-companion 页面；
 *  - pet-*：动态加载真实 pet-main.tsx（自动挂载到 #root），通过假 electronAPI
 *    桥喂真实形状的 pet:activity / hover / proximity 事件，读取真实 hitbox
 *    上报与胶囊几何。
 */
import * as React from "react";
import { useEffect } from "react";
import { SettingsView } from "../../src/plugins/settings-shell/SettingsView";
import * as companionPlugin from "../../src/plugins/ui-companion/index";
import PetSettingsPage from "../../src/plugins/ui-companion/page";
import type { GuiScenario } from "../gui-probe-helpers";
import { countAll, mount, sleep } from "../gui-probe-helpers";

const SECTION_PAGES: Array<{ id: string; label: string; icon: string }> = [
	{ id: "overview", label: t("settings.overview"), icon: "eye" },
	{ id: "general", label: t("settings.general2"), icon: "settings-3" },
	{ id: "appearance", label: t("settings.appearance"), icon: "palette" },
	{ id: "notifications", label: t("settings.notificationsSound"), icon: "notification-3" },
	{ id: "pet", label: "pet", icon: "robot-2" },
	{ id: "session-memory", label: t("settings.sessionMemory"), icon: "brain" },
	{ id: "git", label: t("general.gitSettings"), icon: "git-branch" },
	{ id: "shortcuts", label: t("general.shortcuts"), icon: "command" },
	{ id: "model", label: t("settings.modelSettings"), icon: "ai-agent" },
	{ id: "interaction", label: t("settings.interaction"), icon: "shuffle" },
	{ id: "voice", label: t("voice settings"), icon: "mic" },
	{ id: "context", label: t("settings.context"), icon: "stack" },
	{ id: "shell", label: t("settings.shell"), icon: "terminal-window" },
	{ id: "tools", label: t("settings.tools"), icon: "plug-2" },
	{ id: "media", label: t("settings.imageVideoGeneration"), icon: "image-download" },
	{ id: "files", label: t("general.filesLsp"), icon: "file-text" },
	{ id: "skills", label: t("tools.extensionsPlugins"), icon: "sparkling" },
	{ id: "subagents", label: t("settings.tasksSubagents"), icon: "user" },
	{ id: "bots", label: t("settings.botManagement"), icon: "robot" },
	{ id: "connectors", label: t("settings.connectors"), icon: "plug" },
	{ id: "secrets", label: t("settings.secrets"), icon: "key" },
	{ id: "commands", label: t("settings.commands"), icon: "terminal-box" },
	{ id: "hooks", label: t("settings.hooks"), icon: "node-tree" },
	{ id: "modes", label: t("settings.modesTitle"), icon: "stack" },
	{ id: "browser", label: t("settings.browser"), icon: "compass-3" },
	{ id: "indexes", label: t("settings.indexLibrary"), icon: "book" },
	{ id: "usage", label: t("settings.usageStatistics"), icon: "star" },
	{ id: "migration", label: t("settings.dataMigration"), icon: "download" },
];

/** The real ui-companion plugin registration (label/icon/keywords/order). */
function petRegistration(): { id: string; label: string; icon?: string; order?: number; keywords?: readonly string[] } {
	let reg: { id: string; label: string; icon?: string; order?: number; keywords?: readonly string[] } | null = null;
	companionPlugin.apply({
		slots: {
			register(component: {
				id: string;
				label: string;
				icon?: string;
				order?: number;
				keywords?: readonly string[];
			}) {
				reg = component;
			},
		},
	} as never);
	return reg ?? { id: "pet", label: "伙伴", icon: "robot-2" };
}

function placeholderCode(label: string): string {
	return [
		"const React = window.MusePiReact;",
		"export default function ProbePlaceholder() {",
		`  return React.createElement("p", { style: { color: "var(--color-text-muted)", fontSize: 12 } }, ${JSON.stringify(label)});`,
		"}",
	].join("\n");
}

function petPageCode(): string {
	return [
		"const React = window.MusePiReact;",
		"export default function ProbePetPage(props) {",
		"  const Comp = window.__W480PetPage;",
		"  return React.createElement(Comp, props);",
		"}",
	].join("\n");
}

function makeRpc() {
	const pet = petRegistration();
	const components = SECTION_PAGES.map(section => ({
		slot: "settings.section",
		extensionId: `w480-${section.id}`,
		id: section.id,
		label: section.id === "pet" ? pet.label : section.label,
		icon: section.icon,
		...(section.id === "pet" ? { order: pet.order } : {}),
		...(section.id === "pet" && pet.keywords ? { keywords: [...pet.keywords] } : {}),
		code: section.id === "pet" ? petPageCode() : placeholderCode(section.label),
	}));
	const extensions = {
		extensions: [],
		tabs: [],
		providers: [],
		components,
		toolViews: [],
		widgets: [],
		statusBarSegments: [],
		slots: { exact: [], prefixes: [] },
	};
	const rpc = {
		request: async (method: string) => {
			if (method === "extensions.list") return extensions;
			if (method === "settings.schema") return {};
			if (method === "system.meta") {
				return { version: "0.8.3", musepiVersion: "0.8.3", engineVersion: "0.7.7" };
			}
			return {};
		},
		addEventListener: () => () => {},
	};
	return rpc as never;
}

function installPetSettingsGlobals(): void {
	const win = window as unknown as Record<string, unknown>;
	win.MusePiReact = React;
	win.__W480PetPage = PetSettingsPage;
}

function Host({ section, rpc }: { section: string; rpc: never }): React.ReactNode {
	useEffect(() => undefined, []);
	return (
		<div
			data-w480-settings
			style={{
				width: "100%",
				height: "100%",
				padding: 20,
				boxSizing: "border-box",
				display: "flex",
				flexDirection: "column",
				overflow: "hidden",
				background: "var(--color-background)",
				color: "var(--color-text)",
			}}
		>
			<GuiHeader
				store={null}
				rpc={rpc}
				sideCollapsed={false}
				settingsActive
				onNewSession={() => {}}
				onOpenSettings={() => {}}
				onOpenSearch={() => {}}
				onGoBack={() => {}}
				onGoForward={() => {}}
				canGoBack={false}
				canGoForward={false}
				terminalOpen={false}
				onToggleTerminal={() => {}}
				project={null}
				onAddProject={() => {}}
				sessions={[]}
				onSelectSession={() => {}}
				onRenameSession={() => {}}
				onOpenCollab={() => {}}
				onDeleteSession={async () => true}
				onTogglePause={() => {}}
			/>
			<div style={{ display: "flex", flex: 1, minHeight: 0 }}>
				<div id="gui-settings-nav-slot" className="gui-settings-nav-slot" style={{ width: 248, height: "100%" }} />
				<div style={{ display: "flex", flex: 1, minWidth: 0, flexDirection: "column", minHeight: 0 }}>
					<SettingsView
						rpc={rpc}
						sessionId={null}
						settingsShell={{ providerEvent: null, onBack: () => {}, initialSection: section }}
					/>
				</div>
			</div>
		</div>
	);
}

const PREFS = {
	enabled: "musepi-gui-pet",
	mode: "musepi-gui-pet-mode",
	id: "musepi-gui-pet-id",
	scale: "musepi-gui-pet-scale",
	dock: "musepi-gui-pet-dock",
	capsule: "musepi-gui-pet-capsule-style",
} as const;

function resetPetPrefs(): void {
	localStorage.removeItem(PREFS.enabled);
	localStorage.removeItem(PREFS.mode);
	localStorage.removeItem(PREFS.id);
	localStorage.removeItem(PREFS.scale);
	localStorage.removeItem(PREFS.dock);
	localStorage.removeItem(PREFS.capsule);
	localStorage.removeItem("musepi-gui-petdex");
	localStorage.removeItem("musepi-gui-pet-vector-id");
	localStorage.removeItem("musepi-gui-pet-sprite-id");
	localStorage.setItem(PREFS.enabled, "1");
	localStorage.setItem(PREFS.mode, "desktop");
	localStorage.setItem(PREFS.id, "musepi-note-bot");
}

type SettingsOpts = {
	/** Pre-select a capsule style before mount (absent = default classic). */
	capsule?: "classic" | "pure" | "muse";
	/** Click this segmented option label after mount. */
	click?: string;
	mode?: "desktop" | "input" | "both";
	/** Open the display-position dropdown so all three options are visible. */
	openMode?: boolean;
};

async function renderSettings(root: HTMLElement, opts: SettingsOpts = {}): Promise<void> {
	resetPetPrefs();
	if (opts.mode) localStorage.setItem(PREFS.mode, opts.mode);
	if (opts.capsule) localStorage.setItem(PREFS.capsule, opts.capsule);
	// The probe's body is a flex container with 20px padding; measurements
	// and frames use the full --width × --height stage like the app window.
	const maxWidth = getComputedStyle(root).maxWidth;
	document.body.style.margin = "0";
	document.body.style.padding = "0";
	root.style.width = maxWidth;
	root.style.maxWidth = "none";
	root.style.height = "100vh";
	installPetSettingsGlobals();
	const rpc = makeRpc();
	await mount(<Host section="pet" rpc={rpc} />, root);
	await sleep(600);
	if (opts.click) {
		const target = [...root.querySelectorAll<HTMLElement>("[data-pet-capsule-setting] button")].find(
			button => button.textContent?.trim() === opts.click,
		);
		target?.click();
		await sleep(260);
	}
	if (opts.openMode) {
		root.querySelector<HTMLButtonElement>(".gui-pet-mode-select")?.click();
		await sleep(220);
	}
}

function textOf(node: ParentNode | null | undefined, selector: string): string {
	return node?.querySelector(selector)?.textContent?.trim() ?? "";
}

function measureSettings(body: ParentNode) {
	const root = body.querySelector<HTMLElement>("[data-w480-settings]");
	const content = root?.querySelector<HTMLElement>(".gui-settings-content");
	const pageTitle = root?.querySelector<HTMLElement>(".gui-settings-page-title");
	const rows = root ? [...root.querySelectorAll<HTMLElement>(".gui-settings-row")] : [];
	const capsuleRow = rows.find(row => row.hasAttribute("data-pet-capsule-setting"));
	const segmented = capsuleRow?.querySelector<HTMLElement>("[role='radiogroup']");
	const segments = segmented ? [...segmented.querySelectorAll<HTMLElement>("button")] : [];
	const selected = segments.find(button => button.getAttribute("aria-checked") === "true");
	const preview = root?.querySelector<HTMLElement>("[data-pet-capsule-preview]");
	const previewPill = preview?.querySelector<HTMLElement>(".gui-pet-capsule");
	const previewPillStyle = previewPill ? getComputedStyle(previewPill) : null;
	const modeTrigger = root?.querySelector<HTMLButtonElement>(".gui-pet-mode-select");
	const modeOptions = [...document.querySelectorAll<HTMLButtonElement>(".gui-select-opt")].map(button =>
		(button.textContent ?? "").trim(),
	);
	const modeRow = rows.find(row => row.querySelector(".gui-pet-mode-select"));
	const displayDescription = modeRow?.querySelector<HTMLElement>(".gui-settings-row-desc")?.textContent?.trim() ?? "";
	const contentRect = content?.getBoundingClientRect();
	const overflowingRows: string[] = [];
	if (root) {
		for (const row of rows) {
			const r = row.getBoundingClientRect();
			if (contentRect && (r.right > contentRect.right + 1 || r.left < contentRect.left - 1)) {
				overflowingRows.push((row.textContent ?? "").trim().slice(0, 24));
			}
		}
	}
	return {
		pageTitle: pageTitle?.textContent?.trim() ?? "",
		navLabel: textOf(root, ".gui-settings-nav--active .gui-settings-nav-label"),
		sectionTitles: root
			? [...root.querySelectorAll<HTMLElement>(".gui-settings-section-title")].map(n => n.textContent?.trim() ?? "")
			: [],
		rowLabels: rows.map(row => textOf(row, ".gui-settings-row-label")),
		rowCount: rows.length,
		modeTriggerText: modeTrigger?.textContent?.trim() ?? "",
		modeOptions,
		displayDescription,
		hasDockRow: rows.some(row => (row.textContent ?? "").includes(t("settings.dockScreenEdge"))),
		capsuleRowCount: root ? countAll(root, "[data-pet-capsule-setting]") : 0,
		segmentLabels: segments.map(button => button.textContent?.trim() ?? ""),
		selectedSegment: selected?.textContent?.trim() ?? "",
		capsulePref: localStorage.getItem(PREFS.capsule) ?? "",
		previewStyle: previewPill?.getAttribute("data-capsule-style") ?? "",
		previewName: textOf(preview, ".gui-pet-capsule__name"),
		previewHasAvatar: preview ? preview.querySelector(".gui-pet-capsule__avatar") !== null : false,
		previewHeight: previewPillStyle ? Math.round(Number.parseFloat(previewPillStyle.height)) : 0,
		previewRadius: previewPillStyle ? previewPillStyle.borderTopLeftRadius : "",
		previewFits:
			preview && contentRect
				? preview.getBoundingClientRect().right <= contentRect.right + 1 &&
					preview.getBoundingClientRect().left >= contentRect.left - 1
				: false,
		overflowingRows,
		noHorizontalOverflow: root && content ? content.scrollWidth <= content.clientWidth + 1 : false,
		bodyText: content?.textContent?.replace(/\s+/g, " ").trim().slice(0, 240) ?? "",
	};
}

/* ── W551: composer companion under the both placement ──────────────────── */

const COMPOSER_RPC = {
	request: async (method: string, params?: unknown) => {
		if (method === "models.listAvailable") {
			return [{ id: "alpha", name: "Alpha", provider: "mock", providerLabel: "Mock", efforts: ["low", "high"] }];
		}
		if (method === "models.detail") {
			const id = (params as { id?: string } | undefined)?.id ?? "";
			return { id, efforts: ["low", "high", "max"], defaultLevel: "high" };
		}
		if (method === "models.list") return [];
		if (method === "git.branches") return { error: "not a repository" };
		return null;
	},
	addEventListener: () => () => {},
} as never;

async function renderComposer(root: HTMLElement, mode: "both" | "input" | "desktop"): Promise<void> {
	resetPetPrefs();
	localStorage.setItem(PREFS.mode, mode);
	// Electron-like bridge so `both` stays both in the effective placement.
	(window as unknown as { electronAPI: Record<string, unknown> }).electronAPI = {
		setPetVisible: () => Promise.resolve({ ok: true }),
	};
	document.body.style.margin = "0";
	document.body.style.padding = "0";
	const maxWidth = getComputedStyle(root).maxWidth;
	root.style.width = maxWidth;
	root.style.maxWidth = "none";
	root.style.height = "100vh";
	await mount(
		<div style={{ width: "100%", maxWidth: 1000, height: 620, background: "var(--color-surface)" }}>
			<HeroComposer onSubmit={() => {}} rpc={COMPOSER_RPC} presetModelId="mock/alpha" />
		</div>,
		root,
	);
	await sleep(420);
}

function measureComposer(body: ParentNode) {
	const welcome = body.querySelector<HTMLElement>(".gui-welcome");
	const frame = body.querySelector<HTMLElement>(".gui-composer-frame");
	const pet = body.querySelector<HTMLElement>(".gui-composer-pet");
	const petBox = pet?.getBoundingClientRect();
	const svg = pet?.querySelector("svg");
	const svgBox = svg?.getBoundingClientRect();
	const petStyle = pet ? getComputedStyle(pet) : null;
	const welcomeStyle = welcome ? getComputedStyle(welcome) : null;
	const frameStyle = frame ? getComputedStyle(frame) : null;
	const welcomeBox = welcome?.getBoundingClientRect();
	const petInsideWelcome =
		petBox !== undefined && welcomeBox !== undefined
			? petBox.top >= welcomeBox.top &&
				petBox.bottom <= welcomeBox.bottom &&
				petBox.left >= welcomeBox.left &&
				petBox.right <= welcomeBox.right
			: false;
	return {
		modePref: localStorage.getItem(PREFS.mode) ?? "",
		hasWelcome: welcome !== null,
		hasInputFrame: frame !== null,
		hasComposerPet: pet !== null,
		hasComposerPetArt: pet?.querySelector(".gui-pet") !== null,
		hasComposerPetSvg: svg !== null,
		petInsideWelcome,
		frameOverflow: frameStyle?.overflow ?? "",
		petWidth: Math.round(petBox?.width ?? 0),
		petHeight: Math.round(petBox?.height ?? 0),
		petRect: petBox
			? {
					x: Math.round(petBox.x),
					y: Math.round(petBox.y),
					width: Math.round(petBox.width),
					height: Math.round(petBox.height),
				}
			: null,
		petSvgRect: svgBox
			? {
					x: Math.round(svgBox.x),
					y: Math.round(svgBox.y),
					width: Math.round(svgBox.width),
					height: Math.round(svgBox.height),
				}
			: null,
		petOpacity: petStyle?.opacity ?? "",
		petDisplay: petStyle?.display ?? "",
		petZIndex: petStyle?.zIndex ?? "",
		petParentClass: pet?.parentElement?.className ?? "",
		welcomeOverflow: welcomeStyle ? `${welcomeStyle.overflowX}/${welcomeStyle.overflowY}` : "",
		welcomeWidth: Math.round(welcome?.getBoundingClientRect().width ?? 0),
	};
}

/* ── Pet window scenarios (real pet-main.tsx + real bridge shape) ───────── */

interface ProbeRect {
	x: number;
	y: number;
	width: number;
	height: number;
}

interface PetProbeStore {
	calls: {
		hitbox: Array<ProbeRect | null>;
		rect: Array<ProbeRect | null>;
		windowSize: Array<{ width: number; height: number } | null>;
		quickCommands: string[];
		composerFocus: boolean[];
		focusedMain: number;
		bubblesAdvance: number;
	};
	listeners: {
		activity?: (payload: CompanionActivity) => void;
		hover?: (hovering: boolean) => void;
		proximity?: (near: boolean) => void;
	};
	morph?: { midWidth: number; endWidth: number };
}

function probeStore(): PetProbeStore {
	const win = window as unknown as { __w480PetProbe: PetProbeStore };
	return win.__w480PetProbe;
}

type PetWindowOpts = {
	style: "classic" | "pure" | "muse";
	expand?: "hover" | "focus" | "composer";
	bot?: { id: string; name: string } | null;
	sessions?: Array<{
		sessionId: string;
		title: string;
		phase: "working";
		statusText: string;
		bot?: { id: string; name: string };
	}>;
	pet?: CompanionArtDescriptor;
	badgeCount?: number;
	locale?: "zh-CN" | "en-US";
	/** Simulate the OS window: resize the probe root to the last reported
	 *  capsule window size so blank space inside the window is measurable. */
	fitWindow?: boolean;
};

async function renderPetWindow(root: HTMLElement, opts: PetWindowOpts): Promise<void> {
	// The probe page paints an app backdrop; the pet window is transparent over
	// the desktop. Use one calm wallpaper wash for both themes so the pill's
	// light/dark treatment is compared against the same backdrop.
	document.body.style.margin = "0";
	document.body.style.padding = "0";
	document.body.style.background = "linear-gradient(140deg, #d8d3c8 0%, #c5ced2 46%, #95a3af 100%)";
	document.documentElement.style.background = "transparent";
	const maxWidth = getComputedStyle(root).maxWidth;
	root.style.width = maxWidth;
	root.style.maxWidth = "none";
	root.style.height = "100vh";
	root.style.margin = "0 auto";
	const petCss = document.createElement("style");
	petCss.textContent = "#root .pet-window { width: 100%; height: 100%; } #root .pet-window__stage { min-width: 0; }";
	document.head.appendChild(petCss);
	const desiredTheme = document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark";

	const store: PetProbeStore = {
		calls: {
			hitbox: [],
			rect: [],
			windowSize: [],
			quickCommands: [],
			composerFocus: [],
			focusedMain: 0,
			bubblesAdvance: 0,
		},
		listeners: {},
	};
	(window as unknown as { __w480PetProbe: PetProbeStore }).__w480PetProbe = store;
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
			store.calls.focusedMain += 1;
			return ok;
		},
		petContextMenu() {
			return ok;
		},
		petComposerFocus(focusable: boolean) {
			store.calls.composerFocus.push(focusable);
			return ok;
		},
		petQuickCommand(type: string) {
			store.calls.quickCommands.push(type);
			return ok;
		},
		bubblesAdvanceMode() {
			store.calls.bubblesAdvance += 1;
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
	const pet: CompanionArtDescriptor = opts.pet ?? {
		mode: "vector",
		kind: "builtin",
		id: "musepi-note-bot",
		renderer: "note",
	};
	store.listeners.activity?.({
		mood: "rest",
		theme: desiredTheme,
		locale: opts.locale ?? "zh-CN",
		scale: 1,
		capsuleStyle: opts.style,
		bot: opts.bot === undefined ? { id: "bot-hagen", name: "Hagen" } : opts.bot,
		pet,
		bubbles: { mode: "stacked", count: opts.badgeCount ?? 0 },
		...(opts.sessions ? { sessions: opts.sessions as never } : {}),
	});
	await sleep(260);
	if (opts.expand === "hover") {
		store.listeners.proximity?.(true);
		store.listeners.hover?.(true);
		const pillWidth = (): number =>
			Math.round(root.querySelector<HTMLElement>(".gui-pet-capsule")?.getBoundingClientRect().width ?? 0);
		await sleep(40);
		const midWidth = pillWidth();
		await sleep(580);
		store.morph = { midWidth, endWidth: pillWidth() };
	} else if (opts.expand === "focus") {
		window.dispatchEvent(new Event("focus"));
		await sleep(480);
	}
	await sleep(200);
	if (opts.fitWindow) {
		const reported = store.calls.windowSize[store.calls.windowSize.length - 1];
		if (reported) {
			root.style.width = `${reported.width}px`;
			root.style.height = `${reported.height}px`;
			root.style.margin = "0 auto";
			root.style.maxWidth = "none";
			await sleep(360);
		}
	}
}

function rectOf(el: Element | null | undefined): ProbeRect | null {
	if (!el) return null;
	const r = el.getBoundingClientRect();
	return { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) };
}

function covers(outer: ProbeRect | null | undefined, inner: ProbeRect | null | undefined, slack = 1): boolean {
	if (!outer || !inner) return false;
	return (
		inner.x >= outer.x - slack &&
		inner.y >= outer.y - slack &&
		inner.x + inner.width <= outer.x + outer.width + slack &&
		inner.y + inner.height <= outer.y + outer.height + slack
	);
}

function measurePetWindow() {
	const store = probeStore();
	const rootEl = document.querySelector<HTMLElement>(".pet-window");
	const pill = document.querySelector<HTMLElement>(".gui-pet-capsule");
	const nameEl = pill?.querySelector<HTMLElement>("[data-capsule-name]") ?? null;
	const hide = document.querySelector<HTMLElement>("[data-capsule-hide]");
	const quickbar = document.querySelector<HTMLElement>(".pet-window__quickbar");
	const classicBody = document.querySelector<HTMLElement>(".pet-window__pet");
	const badge = document.querySelector<HTMLElement>(".pet-window__badge");
	const pillStyle = pill ? getComputedStyle(pill) : null;
	const nameStyle = nameEl ? getComputedStyle(nameEl) : null;
	const quickbarStyle = quickbar ? getComputedStyle(quickbar) : null;
	const capsule = document.querySelector<HTMLElement>("[data-pet-capsule-state]");
	const pillBox = rectOf(pill);
	const hideBox = rectOf(hide);
	const quickbarBox = rectOf(quickbar);
	const badgeBox = rectOf(badge);
	const classicBox = rectOf(classicBody);
	const calls = store.calls;
	const lastHitbox = calls.hitbox[calls.hitbox.length - 1] ?? null;
	const lastRect = calls.rect[calls.rect.length - 1] ?? null;
	const reportedWindow = calls.windowSize[calls.windowSize.length - 1] ?? null;
	const bodyBox = capsule ? pillBox : classicBox;
	const visibleArea = parseFloat(quickbarStyle?.opacity ?? "1") > 0.05 && quickbarStyle?.visibility !== "hidden";
	const windowRect = rootEl?.getBoundingClientRect();
	const windowSize = {
		width: Math.round(windowRect?.width ?? window.innerWidth),
		height: Math.round(windowRect?.height ?? window.innerHeight),
	};
	const insideWindow = (box: ProbeRect | null): boolean =>
		box !== null && windowRect
			? box.x >= windowRect.left - 1 &&
				box.y >= windowRect.top - 1 &&
				box.x + box.width <= windowRect.right + 1 &&
				box.y + box.height <= windowRect.bottom + 1
			: true;
	return {
		theme: document.documentElement.getAttribute("data-theme") ?? "",
		locale: getLocaleSnapshot(),
		capsuleStyle: rootEl?.getAttribute("data-pet-capsule-style") ?? "",
		capsuleState: capsule?.getAttribute("data-pet-capsule-state") ?? "",
		capsuleKind: pill?.getAttribute("data-capsule-style") ?? "",
		hasPill: pill !== null,
		hasAvatar: pill?.querySelector(".gui-pet-capsule__avatar") !== null,
		hasName: nameEl !== null,
		name: nameEl?.textContent?.trim() ?? "",
		nameTitle: nameEl?.getAttribute("title") ?? "",
		nameTruncated: nameEl ? nameEl.scrollWidth > nameEl.clientWidth + 1 : false,
		nameEllipsis: nameStyle?.textOverflow ?? "",
		nameWhiteSpace: nameStyle?.whiteSpace ?? "",
		hideVisible: hide !== null,
		hideBox,
		hideInsidePill: covers(pillBox, hideBox),
		pillBox,
		pillHeight: pillBox?.height ?? 0,
		pillWidth: pillBox?.width ?? 0,
		pillRadius: pillStyle?.borderTopLeftRadius ?? "",
		pillBackground: pillStyle?.backgroundColor ?? "",
		pillColor: pillStyle?.color ?? "",
		quickbarVisible: visibleArea,
		quickbarOpacity: quickbarStyle?.opacity ?? "",
		quickbarVisibility: quickbarStyle?.visibility ?? "",
		quickbarBox,
		classicBodyBox: classicBox,
		badgeVisible: badge !== null,
		badgeBox,
		hitbox: lastHitbox,
		bodyRect: lastRect,
		hitboxCoversBody: covers(lastHitbox, bodyBox),
		hitboxEqualsBodyOnly:
			lastHitbox !== null && bodyBox !== null
				? covers(lastHitbox, bodyBox) &&
					Math.abs(lastHitbox.x - bodyBox.x) <= 1 &&
					Math.abs(lastHitbox.y - bodyBox.y) <= 1 &&
					Math.abs(lastHitbox.width - bodyBox.width) <= 1 &&
					Math.abs(lastHitbox.height - bodyBox.height) <= 1
				: false,
		hitboxCoversQuickbar:
			lastHitbox !== null && quickbarBox !== null && visibleArea ? covers(lastHitbox, quickbarBox) : false,
		hitboxCoversBadge: lastHitbox !== null && badgeBox !== null ? covers(lastHitbox, badgeBox) : false,
		hitboxArea: lastHitbox ? lastHitbox.width * lastHitbox.height : 0,
		windowArea: windowSize.width * windowSize.height,
		hitboxRatio: lastHitbox
			? +((lastHitbox.width * lastHitbox.height) / (windowSize.width * windowSize.height)).toFixed(4)
			: 0,
		windowSizeReport: reportedWindow,
		morphMidWidth: store.morph?.midWidth ?? null,
		morphEndWidth: store.morph?.endWidth ?? null,
		morphAnimated: store.morph !== undefined && Math.abs(store.morph.midWidth - store.morph.endWidth) >= 2,
		quickbarComputedHeight: quickbar ? getComputedStyle(quickbar).height : null,
		quickbarInlineHeight: quickbar?.style.height ?? null,
		quickbarClass: quickbar?.className ?? null,
		windowMatchesReport:
			reportedWindow !== null &&
			windowSize.width === reportedWindow.width &&
			windowSize.height === reportedWindow.height,
		reportedWindowFitsSmall: reportedWindow !== null && reportedWindow.width <= 260 && reportedWindow.height <= 210,
		reportedWindowExpandedHeight: reportedWindow?.height ?? null,
		topBlankPx: pillBox && windowRect ? Math.round(pillBox.y - windowRect.top) : null,
		bottomGapPx: windowRect
			? Math.round(
					windowRect.bottom -
						Math.max(
							pillBox ? pillBox.y + pillBox.height : -Infinity,
							visibleArea && quickbarBox ? quickbarBox.y + quickbarBox.height : -Infinity,
						),
				)
			: null,
		bodyEqualsPill:
			pillBox !== null && lastRect !== null ? JSON.stringify(pillBox) === JSON.stringify(lastRect) : false,
		windowSize,
		quickCommands: calls.quickCommands.slice(),
		composerFocus: calls.composerFocus.slice(),
		pillInsideViewport: insideWindow(pillBox),
		quickbarInsideViewport: insideWindow(quickbarBox),
		badgeInsideViewport: insideWindow(badgeBox),
		hideInsideViewport: insideWindow(hideBox),
		// The real pet window is a fixed 320×290 transparent box. Centred
		// pill + right-side badge must fit: half of 320 minus 12px slack.
		pillFitsFixedWindow: (pillBox?.width ?? 0) <= 248,
		quickbarFitsFixedWindow: (quickbarBox?.width ?? 0) <= 320,
		quickbarBottomMargin:
			quickbarBox && windowRect ? Math.round(windowRect.bottom - (quickbarBox.y + quickbarBox.height)) : null,
	};
}

function petScenario(style: "classic" | "pure" | "muse", opts: Omit<PetWindowOpts, "style"> = {}) {
	return {
		capture: "#root",
		render: (root: HTMLElement) => renderPetWindow(root, { style, ...opts }),
		measure: measurePetWindow,
	};
}

export default {
	"w551-settings-three-options": {
		capture: "viewport",
		render: (root: HTMLElement) => renderSettings(root, { openMode: true }),
		measure: measureSettings,
		expect: {
			pageTitle: "迷你界面和伙伴",
			modeTriggerText: "悬浮桌面宠物",
			modeOptions: ["输入框上方右上角", "悬浮桌面宠物", "同时显示"],
			displayDescription: "输入框上方、悬浮桌面，或同时显示",
			overflowingRows: [],
			noHorizontalOverflow: true,
		},
	},
	"w551-settings-both": {
		capture: "[data-w480-settings]",
		render: (root: HTMLElement) => renderSettings(root, { mode: "both", capsule: "muse" }),
		measure: measureSettings,
		expect: {
			modeTriggerText: "同时显示",
			capsuleRowCount: 1,
			hasDockRow: true,
			selectedSegment: "Muse 胶囊",
			previewStyle: "muse",
			previewName: "MusePi 音符机器人",
			previewHasAvatar: true,
			previewFits: true,
			overflowingRows: [],
			noHorizontalOverflow: true,
		},
	},
	"w551-composer-both": {
		capture: ".gui-welcome",
		render: (root: HTMLElement) => renderComposer(root, "both"),
		measure: measureComposer,
		expect: {
			modePref: "both",
			hasWelcome: true,
			hasInputFrame: true,
			hasComposerPet: true,
			hasComposerPetArt: true,
			hasComposerPetSvg: true,
			petInsideWelcome: true,
			frameOverflow: "visible",
			petWidth: { min: 20 },
		},
	},
	"w480-settings-default": {
		capture: "[data-w480-settings]",
		rootClasses: [],
		render: (root: HTMLElement) => renderSettings(root, {}),
		measure: measureSettings,
		expect: {
			pageTitle: "迷你界面和伙伴",
			navLabel: "迷你界面和伙伴",
			sectionTitles: ["显示", "形象"],
			capsuleRowCount: 1,
			segmentLabels: ["经典", "纯胶囊", "Muse 胶囊"],
			selectedSegment: "经典",
			previewStyle: "",
			overflowingRows: [],
			noHorizontalOverflow: true,
		},
	},
	"w480-settings-pure": {
		capture: "[data-w480-settings]",
		render: (root: HTMLElement) => renderSettings(root, { capsule: "pure" }),
		measure: measureSettings,
		expect: {
			selectedSegment: "纯胶囊",
			capsulePref: "pure",
			previewStyle: "pure",
			previewHeight: 44,
			previewHasAvatar: true,
			previewFits: true,
			noHorizontalOverflow: true,
		},
	},
	"w480-settings-muse": {
		capture: "[data-w480-settings]",
		render: (root: HTMLElement) => renderSettings(root, { click: "Muse 胶囊" }),
		measure: measureSettings,
		expect: {
			selectedSegment: "Muse 胶囊",
			capsulePref: "muse",
			previewStyle: "muse",
			previewName: "MusePi 音符机器人",
			previewHeight: 48,
			previewHasAvatar: true,
			previewFits: true,
			noHorizontalOverflow: true,
		},
	},
	"w480-settings-input-mode": {
		capture: "[data-w480-settings]",
		render: (root: HTMLElement) => renderSettings(root, { mode: "input" }),
		measure: measureSettings,
		expect: {
			capsuleRowCount: 0,
			previewStyle: "",
			previewFits: false,
			overflowingRows: [],
			noHorizontalOverflow: true,
		},
	},
	"w480-pet-muse-rest": {
		...petScenario("muse"),
		expect: {
			capsuleStyle: "muse",
			capsuleState: "rest",
			hasName: true,
			name: "Hagen",
			hideVisible: false,
			quickbarVisible: false,
			badgeVisible: false,
			hitboxEqualsBodyOnly: true,
			hitboxCoversQuickbar: false,
			bodyEqualsPill: true,
			pillFitsFixedWindow: true,
			pillHeight: 48,
			pillRadius: "9999px",
		},
	},
	"w480-pet-muse-hover": {
		...petScenario("muse", { expand: "hover" }),
		expect: {
			capsuleState: "expanded",
			hasName: true,
			name: "Hagen",
			hideVisible: true,
			hideInsidePill: true,
			quickbarVisible: true,
			hitboxCoversQuickbar: true,
			hitboxCoversBody: true,
			hitboxEqualsBodyOnly: false,
			pillFitsFixedWindow: true,
			quickbarFitsFixedWindow: true,
			quickbarInsideViewport: true,
			quickbarBottomMargin: { min: 4 },
		},
	},
	"w480-pet-muse-cn": {
		...petScenario("muse", { bot: { id: "bot-whale", name: "鲸娘主理人" } }),
		expect: {
			capsuleState: "rest",
			name: "鲸娘主理人",
			hideVisible: false,
			hitboxEqualsBodyOnly: true,
			pillFitsFixedWindow: true,
		},
	},
	"w480-pet-muse-long": {
		...petScenario("muse", {
			bot: { id: "bot-long", name: "A very long companion bot name that must ellipsize cleanly" },
			expand: "hover",
		}),
		expect: {
			capsuleState: "expanded",
			name: "A very long companion bot name that must ellipsize cleanly",
			nameTruncated: true,
			nameEllipsis: "ellipsis",
			hideVisible: true,
			quickbarVisible: true,
			hitboxCoversQuickbar: true,
			pillFitsFixedWindow: true,
			hideInsideViewport: true,
		},
	},
	"w480-pet-muse-fallback": {
		...petScenario("muse", { bot: null, pet: { mode: "vector", kind: "builtin", id: "blank-preset" } }),
		expect: {
			capsuleState: "rest",
			hasName: true,
			name: "伙伴",
			hideVisible: false,
			hitboxEqualsBodyOnly: true,
		},
	},
	"w480-pet-pure-rest": {
		...petScenario("pure"),
		expect: {
			capsuleStyle: "pure",
			capsuleState: "rest",
			hasName: false,
			hasAvatar: true,
			hideVisible: false,
			quickbarVisible: false,
			badgeVisible: false,
			hitboxEqualsBodyOnly: true,
			pillHeight: 44,
			pillFitsFixedWindow: true,
		},
	},
	"w480-pet-pure-hover": {
		...petScenario("pure", { expand: "hover", badgeCount: 3 }),
		expect: {
			capsuleState: "expanded",
			hasName: false,
			hideVisible: true,
			quickbarVisible: true,
			badgeVisible: true,
			hitboxCoversQuickbar: true,
			hitboxCoversBadge: true,
			hitboxEqualsBodyOnly: false,
			badgeInsideViewport: true,
			pillFitsFixedWindow: true,
		},
	},
	"w480-pet-pure-focus": {
		...petScenario("pure", { expand: "focus" }),
		expect: {
			capsuleState: "expanded",
			hasName: false,
			hideVisible: true,
			quickbarVisible: true,
			hitboxCoversQuickbar: true,
			hitboxCoversBody: true,
		},
	},
	// W526: the capsule window shrink-wraps to the reported content size
	// (the probe resizes its root to that report, simulating the OS window).
	"w526-pet-muse-window-rest": {
		...petScenario("muse", { fitWindow: true }),
		expect: {
			capsuleStyle: "muse",
			capsuleState: "rest",
			hasPill: true,
			hideVisible: false,
			quickbarVisible: false,
			reportedWindowFitsSmall: true,
			windowMatchesReport: true,
			topBlankPx: { min: 28, max: 36 },
			bottomGapPx: { min: 110, max: 128 },
			hitboxEqualsBodyOnly: true,
		},
	},
	"w526-pet-muse-window-hover": {
		...petScenario("muse", { expand: "hover", badgeCount: 3, fitWindow: true }),
		expect: {
			capsuleStyle: "muse",
			capsuleState: "expanded",
			hideVisible: true,
			quickbarVisible: true,
			badgeVisible: true,
			reportedWindowFitsSmall: false,
			reportedWindowExpandedHeight: { min: 180, max: 220 },
			windowMatchesReport: true,
			topBlankPx: { min: 28, max: 36 },
			bottomGapPx: { min: 80, max: 96 },
			quickbarInsideViewport: true,
			badgeInsideViewport: true,
			hitboxCoversQuickbar: true,
			hitboxCoversBadge: true,
		},
	},
	// W526: the pill width travels with the avatar-island spring instead of
	// snapping when the hide button joins. Mid-flight sample at ~40ms.
	"w526-pet-morph-midflight": {
		...petScenario("muse", { expand: "hover", fitWindow: true }),
		expect: {
			capsuleState: "expanded",
			hideVisible: true,
			morphAnimated: true,
			morphEndWidth: { min: 118, max: 150 },
			windowMatchesReport: true,
			topBlankPx: { min: 28, max: 36 },
			bottomGapPx: { min: 80, max: 96 },
		},
	},
	"w526-pet-pure-window-rest": {
		...petScenario("pure", { fitWindow: true }),
		expect: {
			capsuleStyle: "pure",
			capsuleState: "rest",
			reportedWindowFitsSmall: true,
			windowMatchesReport: true,
			topBlankPx: { min: 28, max: 36 },
			bottomGapPx: { min: 110, max: 128 },
		},
	},
	"w480-pet-classic": {
		...petScenario("classic", { bot: null }),
		expect: {
			capsuleStyle: "classic",
			hasPill: false,
			quickbarVisible: true,
			hitboxCoversQuickbar: true,
			hitboxCoversBody: true,
		},
	},
} satisfies Record<string, GuiScenario>;

// Keep helper imports referenced for scenarios that set locale explicitly.
void setLocale;
void t;
