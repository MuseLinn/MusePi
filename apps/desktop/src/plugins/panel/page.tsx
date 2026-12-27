import { t } from "@musepi/client-core";
import { type ArtifactRow, sessionArtifactFiles, useArtifactScan } from "@musepi/client-core/src/lib/artifact-index";
import {
	deleteBtwThread,
	dockBtwToPanel,
	selectBtwThread,
	useBtwSessionState,
} from "@musepi/client-core/src/lib/btw-store";
import { onStreamKind } from "@musepi/client-core/src/lib/daemon-events-hub";
import type { PanelShellProps } from "@musepi/client-core/src/lib/panel-shell";
import { selectLaunchablePanelTabs } from "@musepi/client-core/src/lib/slot-core";
import {
	type AuxPaneMcpApp,
	ContextPanel,
	selectAuxPaneMcpApps,
} from "@musepi/client-ui-panel/src/client/ContextPanel";
import { useFloatingMenu } from "@musepi/client-ui-primitives";
import {
	Bot,
	Check,
	Clock,
	FileCode2,
	FileSearch,
	FolderOpen,
	GitBranch,
	Globe,
	Layers,
	MessageSquarePlus,
	MoreVertical,
	Plug,
	Search,
	Terminal,
	Trash2,
	X,
} from "lucide-react";
import {
	type FormEvent,
	type ReactNode,
	useCallback,
	useEffect,
	useId,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { createPortal } from "react-dom";
import type { SlotComponentProps } from "../../lib/slot-host";
import { PORTAL_OVERLAY_EVENT } from "../browser-ui/ManagedBrowserHost";
import { requestArtifactPreview } from "../panel-artifacts/panel";

/** Persisted section toggles for the right-panel empty home (`⋮ 自定义分区`). */
export const RIGHT_PANEL_SECTIONS_KEY = "musepi-gui-right-panel-home-sections";

export interface RightPanelSectionVisibility {
	quickLaunch: boolean;
	artifacts: boolean;
	subagents: boolean;
	tasks: boolean;
}

export const DEFAULT_RIGHT_PANEL_SECTIONS: RightPanelSectionVisibility = {
	quickLaunch: true,
	artifacts: true,
	subagents: true,
	tasks: true,
};

export function readRightPanelSections(): RightPanelSectionVisibility {
	try {
		const raw = window.localStorage.getItem(RIGHT_PANEL_SECTIONS_KEY);
		if (!raw) return { ...DEFAULT_RIGHT_PANEL_SECTIONS };
		const parsed = JSON.parse(raw) as Partial<RightPanelSectionVisibility> | null;
		if (!parsed || typeof parsed !== "object") return { ...DEFAULT_RIGHT_PANEL_SECTIONS };
		return {
			quickLaunch: parsed.quickLaunch !== false,
			artifacts: parsed.artifacts !== false,
			subagents: parsed.subagents !== false,
			tasks: parsed.tasks !== false,
		};
	} catch {
		return { ...DEFAULT_RIGHT_PANEL_SECTIONS };
	}
}

export function writeRightPanelSections(next: RightPanelSectionVisibility): void {
	try {
		window.localStorage.setItem(RIGHT_PANEL_SECTIONS_KEY, JSON.stringify(next));
	} catch {
		// Storage unavailable — current session still keeps React state.
	}
}

const EXPLICIT_SCHEME_RE = /^(?:https?|musepi-file):\/\//i;
const LOCALHOST_RE = /^(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?::\d{1,5})?(?:\/.*)?$/i;
const BARE_DOMAIN_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}(?::\d{1,5})?(?:[/?#].*)?$/i;

/** Recognize explicit URLs, localhost ports, and bare domains typed into the
 *  right-panel quick search bar; returns a normalized URL or null. */
export function parseQuickUrlInput(raw: string): string | null {
	const value = raw.trim();
	if (!value || /\s/.test(value)) return null;
	if (EXPLICIT_SCHEME_RE.test(value)) return value;
	if (LOCALHOST_RE.test(value)) return `http://${value}`;
	if (BARE_DOMAIN_RE.test(value)) return `https://${value}`;
	return null;
}

interface BackgroundJobSummary {
	id: string;
	type: string;
	status: string;
	label: string;
	startTime: number | string;
}

function baseName(filePath: string): string {
	const idx = Math.max(filePath.lastIndexOf("/"), filePath.lastIndexOf("\\"));
	return idx >= 0 ? filePath.slice(idx + 1) : filePath;
}

function dispatchOpenBrowserUrl(url: string): void {
	window.dispatchEvent(new CustomEvent("musepi-open-url", { detail: { url } }));
}

function dispatchToggleTerminal(): void {
	window.dispatchEvent(new CustomEvent("musepi-toggle-terminal"));
	const isMac = typeof navigator !== "undefined" && /mac/i.test(navigator.platform);
	document.dispatchEvent(
		new KeyboardEvent("keydown", {
			key: "j",
			ctrlKey: !isMac,
			metaKey: isMac,
			bubbles: true,
			cancelable: true,
		}),
	);
}

// ── Portal Anti-Clip Tooltip Geometry & Host ──────────────────────────

export interface PortalTooltipRect {
	left: number;
	top: number;
	right: number;
	bottom: number;
	width: number;
	height: number;
}

export interface PortalTooltipPlacement {
	left: number;
	top: number;
	side: "left" | "bottom" | "top";
}

const TOOLTIP_GAP = 6;
const TOOLTIP_EDGE_PAD = 8;
const TOOLTIP_DEFAULT_W = 240;
const TOOLTIP_DEFAULT_H = 44;

/**
 * Gate right-panel portal tooltips so rows whose visible label is already 100%
 * shown with no extra detail (e.g. "打开文件", "终端", "浏览器", "插件") never
 * pop a redundant duplicate box.
 */
export function shouldShowPortalTooltip(el: HTMLElement, text: string, detail?: string): boolean {
	const trimmedText = text.trim();
	if (!trimmedText) return false;
	if (detail && detail.trim().length > 0) return true;
	const labelEl = el.querySelector<HTMLElement>(".gui-rp-row-label") ?? el;
	const visibleLabel = (labelEl.textContent ?? "").trim();
	if (trimmedText !== visibleLabel) return true;
	return labelEl.clientWidth > 0 && labelEl.scrollWidth > labelEl.clientWidth + 1;
}

/**
 * Pure placement helper for right-panel anti-clip portal tooltips:
 * anchors tightly below (or above near the viewport bottom) the hovered row
 * aligned with the row/panel left edge and clamped strictly inside the viewport
 * so tips never drift across into the main chat surface.
 */
export function computeLeftPortalTooltipPosition({
	anchorRect,
	panelRect,
	viewportWidth,
	viewportHeight,
	tipWidth = TOOLTIP_DEFAULT_W,
	tipHeight = TOOLTIP_DEFAULT_H,
	gap = TOOLTIP_GAP,
}: {
	anchorRect: PortalTooltipRect;
	panelRect?: PortalTooltipRect | null;
	viewportWidth: number;
	viewportHeight: number;
	tipWidth?: number;
	tipHeight?: number;
	gap?: number;
}): PortalTooltipPlacement {
	const clampX = (x: number): number =>
		Math.max(TOOLTIP_EDGE_PAD, Math.min(x, Math.max(TOOLTIP_EDGE_PAD, viewportWidth - tipWidth - TOOLTIP_EDGE_PAD)));
	const clampY = (y: number): number =>
		Math.max(
			TOOLTIP_EDGE_PAD,
			Math.min(y, Math.max(TOOLTIP_EDGE_PAD, viewportHeight - tipHeight - TOOLTIP_EDGE_PAD)),
		);

	const anchorLeft = panelRect ? Math.max(panelRect.left + TOOLTIP_EDGE_PAD, anchorRect.left) : anchorRect.left;
	const left = clampX(anchorLeft);
	const belowTop = anchorRect.bottom + gap;
	if (belowTop + tipHeight <= viewportHeight - TOOLTIP_EDGE_PAD) {
		return { left, top: clampY(belowTop), side: "bottom" };
	}
	return { left, top: clampY(anchorRect.top - gap - tipHeight), side: "top" };
}

interface ActivePortalTooltip {
	text: string;
	detail?: string;
	left: number;
	top: number;
	side: "left" | "bottom" | "top";
}

function readTooltipPayload(target: HTMLElement): { el: HTMLElement; text: string; detail?: string } | null {
	const explicit = target.closest<HTMLElement>("[data-rp-tip]");
	if (explicit) {
		const text = explicit.dataset.rpTip?.trim();
		if (!text) return null;
		const detail = explicit.dataset.rpTipDetail?.trim() || undefined;
		if (!shouldShowPortalTooltip(explicit, text, detail)) return null;
		return { el: explicit, text, detail };
	}
	// Fallback for long right-panel items (artifact rows, job rows, pane actions)
	// that carry a native title or truncated label.
	const row = target.closest<HTMLElement>(".gui-art-session-row, .gui-art-card, .gui-job-row, .gui-pane-action");
	if (!row) return null;
	const titleHost = row.hasAttribute("title") ? row : row.querySelector<HTMLElement>("[title]");
	const text = (titleHost?.getAttribute("title") ?? row.textContent ?? "").trim();
	if (text.length < 22 || !shouldShowPortalTooltip(row, text)) return null;
	return { el: row, text };
}

function isFocusVisibleMatch(el: HTMLElement): boolean {
	try {
		return el.matches(":focus-visible");
	} catch {
		return true;
	}
}

/**
 * Top-level `createPortal(..., document.body)` floating tooltip for any item
 * inside a right-panel container (`aside`). Zero rAF, hover + `:focus-visible`,
 * suppressed when the visible label is already complete with no extra detail,
 * and tightly anchored directly below/above the hovered row.
 */
export function RightPanelPortalTooltip({ container }: { container: HTMLElement | null }): ReactNode {
	const [tip, setTip] = useState<ActivePortalTooltip | null>(null);
	const activeElRef = useRef<HTMLElement | null>(null);
	const tipRef = useRef<HTMLDivElement | null>(null);

	useEffect(() => {
		if (typeof window === "undefined") return;
		window.dispatchEvent(new CustomEvent(PORTAL_OVERLAY_EVENT, { detail: { open: tip !== null } }));
	}, [tip !== null]);

	useEffect(() => {
		return () => {
			if (typeof window !== "undefined") {
				window.dispatchEvent(new CustomEvent(PORTAL_OVERLAY_EVENT, { detail: { open: false } }));
			}
		};
	}, []);

	useLayoutEffect(() => {
		if (!tip || !tipRef.current || !activeElRef.current || !container) return;
		const measured = tipRef.current.getBoundingClientRect();
		if (measured.width <= 0 || measured.height <= 0) return;
		const anchorRect = activeElRef.current.getBoundingClientRect();
		const panelRect = container.getBoundingClientRect();
		const placed = computeLeftPortalTooltipPosition({
			anchorRect,
			panelRect: panelRect.width > 0 ? panelRect : null,
			viewportWidth: window.innerWidth || 1280,
			viewportHeight: window.innerHeight || 800,
			tipWidth: measured.width,
			tipHeight: measured.height,
		});
		if (
			Math.round(placed.left) !== Math.round(tip.left) ||
			Math.round(placed.top) !== Math.round(tip.top) ||
			placed.side !== tip.side
		) {
			setTip(prev => (prev ? { ...prev, ...placed } : prev));
		}
	}, [tip, container]);

	useEffect(() => {
		if (!container) return;

		const hide = (): void => {
			activeElRef.current = null;
			setTip(null);
		};

		const showFor = (el: HTMLElement, text: string, detail?: string): void => {
			if (document.documentElement.dataset.guiModalOpen === "true") {
				hide();
				return;
			}
			activeElRef.current = el;
			const anchorRect = el.getBoundingClientRect();
			const panelRect = container.getBoundingClientRect();
			const estWidth = Math.min(320, Math.max(120, Math.max(text.length, detail?.length ?? 0) * 7 + 24));
			const estHeight = detail ? 52 : 32;
			const placed = computeLeftPortalTooltipPosition({
				anchorRect,
				panelRect: panelRect.width > 0 ? panelRect : null,
				viewportWidth: window.innerWidth || 1280,
				viewportHeight: window.innerHeight || 800,
				tipWidth: estWidth,
				tipHeight: estHeight,
			});
			setTip({ text, detail, ...placed });
		};

		const onMouseOver = (event: MouseEvent): void => {
			const node = event.target;
			if (!(node instanceof HTMLElement)) return;
			const payload = readTooltipPayload(node);
			if (!payload) {
				if (activeElRef.current) hide();
				return;
			}
			if (activeElRef.current === payload.el) return;
			showFor(payload.el, payload.text, payload.detail);
		};

		const onMouseLeave = (): void => hide();

		const onFocusIn = (event: FocusEvent): void => {
			const node = event.target;
			if (!(node instanceof HTMLElement)) return;
			if (!isFocusVisibleMatch(node)) return;
			const payload = readTooltipPayload(node);
			if (!payload) {
				hide();
				return;
			}
			showFor(payload.el, payload.text, payload.detail);
		};

		const onFocusOut = (): void => hide();
		const onKeyDown = (event: KeyboardEvent): void => {
			if (event.key === "Escape") hide();
		};
		const onScrollOrPress = (): void => {
			if (activeElRef.current) hide();
		};

		container.addEventListener("mouseover", onMouseOver);
		container.addEventListener("mouseleave", onMouseLeave);
		container.addEventListener("focusin", onFocusIn);
		container.addEventListener("focusout", onFocusOut);
		container.addEventListener("pointerdown", onScrollOrPress, true);
		container.addEventListener("scroll", onScrollOrPress, true);
		window.addEventListener("keydown", onKeyDown);
		return () => {
			container.removeEventListener("mouseover", onMouseOver);
			container.removeEventListener("mouseleave", onMouseLeave);
			container.removeEventListener("focusin", onFocusIn);
			container.removeEventListener("focusout", onFocusOut);
			container.removeEventListener("pointerdown", onScrollOrPress, true);
			container.removeEventListener("scroll", onScrollOrPress, true);
			window.removeEventListener("keydown", onKeyDown);
		};
	}, [container]);

	if (!tip || typeof document === "undefined") return null;

	return createPortal(
		<div
			ref={tipRef}
			role="tooltip"
			className="gui-rp-portal-tip gui-liquid-glass"
			data-rp-portal-tip=""
			data-side={tip.side}
			style={{
				position: "fixed",
				left: `${Math.round(tip.left)}px`,
				top: `${Math.round(tip.top)}px`,
				zIndex: "var(--z-tooltip)",
			}}
		>
			<div className="gui-rp-portal-tip-main">{tip.text}</div>
			{tip.detail ? <div className="gui-rp-portal-tip-detail">{tip.detail}</div> : null}
		</div>,
		document.body,
	);
}

// ── Right Panel Empty Home ────────────────────────────────────────────

interface QuickActionEntry {
	id: string;
	label: string;
	hint?: string;
	icon: ReactNode;
	disabled?: boolean;
	keywords: string;
	onSelect(): void;
}

export function RightPanelEmptyHome({
	panelShell,
	column,
}: {
	panelShell: PanelShellProps;
	column?: 0 | 1;
}): ReactNode {
	const { snap, rpc, panelTabs, onViewChange, onAgentSelect, onOpenFileInPanel, open = true } = panelShell;
	const cwd = snap?.state?.cwd || panelShell.cwd || "";
	const sessionId = snap?.sessionId ?? null;

	const [query, setQuery] = useState("");
	const [sections, setSections] = useState<RightPanelSectionVisibility>(() => readRightPanelSections());
	const [customizeOpen, setCustomizeOpen] = useState(false);
	const { anchorRef: customizeRef, renderMenu: renderCustomizeMenu } = useFloatingMenu(
		customizeOpen,
		setCustomizeOpen,
		{ align: "right", className: "gui-rp-customize-menu" },
	);
	const [pluginsMenuOpen, setPluginsMenuOpen] = useState(false);
	const { anchorRef: pluginsMenuRef, renderMenu: renderPluginsMenu } = useFloatingMenu(
		pluginsMenuOpen,
		setPluginsMenuOpen,
		{ align: "left", className: "gui-rp-customize-menu gui-rp-plugins-menu" },
	);
	const pluginExtTabs = useMemo(
		() => selectLaunchablePanelTabs(panelShell.extTabs ?? []).filter(item => item.slot !== "panel.tab.side-question"),
		[panelShell.extTabs],
	);
	const [liveMcpApps, setLiveMcpApps] = useState<readonly AuxPaneMcpApp[]>([]);
	useEffect(() => {
		if (!open || !rpc) {
			setLiveMcpApps([]);
			return;
		}
		let cancelled = false;
		const refresh = (): void => {
			void rpc
				.request<{ apps?: Parameters<typeof selectAuxPaneMcpApps>[0] }>("mcp.apps.list", {
					...(sessionId ? { sessionId } : {}),
					...(cwd ? { cwd } : {}),
				})
				.then(res => {
					if (cancelled) return;
					const apps = Array.isArray(res?.apps) ? res.apps : [];
					setLiveMcpApps(selectAuxPaneMcpApps(apps));
				})
				.catch(() => {
					if (!cancelled) setLiveMcpApps([]);
				});
		};
		refresh();
		if (typeof window === "undefined") {
			return () => {
				cancelled = true;
			};
		}
		window.addEventListener("focus", refresh);
		window.addEventListener("musepi-mcp-servers-changed", refresh);
		return () => {
			cancelled = true;
			window.removeEventListener("focus", refresh);
			window.removeEventListener("musepi-mcp-servers-changed", refresh);
		};
	}, [open, rpc, sessionId, cwd]);

	const toggleSection = useCallback((key: keyof RightPanelSectionVisibility): void => {
		setSections(prev => {
			const next = { ...prev, [key]: !prev[key] };
			writeRightPanelSections(next);
			return next;
		});
	}, []);

	// Live artifacts: session produced files + workspace manifest artifacts.
	const sessionFiles = useMemo(
		() => sessionArtifactFiles(snap?.entries ?? []),
		// eslint-disable-next-line react-hooks/exhaustive-deps
		[snap?.structureRev, snap?.working],
	);
	const { scan } = useArtifactScan(open && sections.artifacts ? rpc : null, cwd || undefined);
	const workspaceArtifacts = useMemo(() => (scan?.artifacts ?? []).filter(a => !a.errors), [scan]);

	// Live subagents from session snapshot.
	const subagents = snap?.agents ?? [];

	// Live multi-thread side questions for the current session.
	const btwState = useBtwSessionState(sessionId);
	const sideQuestions = btwState.threads;

	// Live background tasks from `session.jobs` (fetched when visible; updated on
	// agent-lifecycle events, zero polling loop).
	const [jobs, setJobs] = useState<readonly BackgroundJobSummary[]>([]);
	useEffect(() => {
		if (!open || !sections.tasks || !sessionId || !rpc) {
			setJobs([]);
			return;
		}
		let alive = true;
		const load = (): void => {
			void rpc
				.request<{ running?: BackgroundJobSummary[]; recent?: BackgroundJobSummary[] }>("session.jobs", {
					sessionId,
					recentLimit: 8,
				})
				.then(res => {
					if (!alive) return;
					const combined = [...(res?.running ?? []), ...(res?.recent ?? [])];
					setJobs(combined.slice(0, 8));
				})
				.catch(() => {
					if (alive) setJobs([]);
				});
		};
		load();
		const off = onStreamKind(rpc, "agent-lifecycle", event => {
			if (event.sessionId !== undefined && event.sessionId !== sessionId) return;
			load();
		});
		return () => {
			alive = false;
			off?.();
		};
	}, [open, sections.tasks, sessionId, rpc]);

	const openSurface = useCallback(
		(surface: string, label: string): void => {
			if (column !== undefined) {
				panelTabs.open({ surface, label }, { column });
			} else {
				onViewChange(surface);
			}
		},
		[column, onViewChange, panelTabs],
	);

	const openFileItem = useCallback(
		(filePath: string): void => {
			if (onOpenFileInPanel) {
				onOpenFileInPanel(filePath);
				return;
			}
			panelTabs.open(
				{ surface: "files", target: filePath, label: baseName(filePath) },
				column !== undefined ? { column } : undefined,
			);
		},
		[column, onOpenFileInPanel, panelTabs],
	);

	const openArtifactItem = useCallback(
		(artifact: ArtifactRow): void => {
			requestArtifactPreview(artifact.dir);
			panelTabs.open(
				{ surface: "artifacts", label: artifact.title || t("tools.artifacts") },
				column !== undefined ? { column } : undefined,
			);
		},
		[column, panelTabs],
	);

	const quickActions = useMemo<QuickActionEntry[]>(() => {
		const hasSession = Boolean(sessionId);
		const reviewLabel = t("settings.rightPanelActionReview");
		const filesLabel = t("settings.rightPanelActionOpenFile");
		const terminalLabel = t("settings.rightPanelActionTerminal");
		const browserLabel = t("settings.rightPanelActionBrowser");
		const sideQLabel = t("settings.rightPanelActionSideQuestion");
		const pluginsLabel = t("settings.rightPanelActionPlugins");
		return [
			{
				id: "review",
				label: reviewLabel,
				hint: hasSession ? undefined : t("general.sessionRequired"),
				disabled: !hasSession,
				icon: <FileSearch size={14} />,
				keywords: `${reviewLabel} review diff changes 审查 变更`,
				onSelect: () => openSurface("review", reviewLabel),
			},
			{
				id: "files",
				label: filesLabel,
				icon: <FolderOpen size={14} />,
				keywords: `${filesLabel} files open code 打开文件 工作区`,
				onSelect: () => openSurface("files", filesLabel),
			},
			{
				id: "terminal",
				label: terminalLabel,
				icon: <Terminal size={14} />,
				keywords: `${terminalLabel} terminal shell bash 终端`,
				onSelect: () => dispatchToggleTerminal(),
			},
			{
				id: "browser",
				label: browserLabel,
				icon: <Globe size={14} />,
				keywords: `${browserLabel} browser web url 浏览器 网页`,
				onSelect: () => openSurface("browser", browserLabel),
			},
			{
				id: "side-question",
				label: sideQLabel,
				hint: hasSession ? undefined : t("general.sessionRequired"),
				disabled: !hasSession,
				icon: <MessageSquarePlus size={14} />,
				keywords: `${sideQLabel} side question fork branch 分支提问 旁白`,
				onSelect: () => openSurface("ext:panel.tab.side-question", sideQLabel),
			},
			{
				id: "plugins",
				label: pluginsLabel,
				hint:
					pluginExtTabs.length + liveMcpApps.length > 0
						? String(pluginExtTabs.length + liveMcpApps.length)
						: undefined,
				icon: <Plug size={14} />,
				keywords: [
					pluginsLabel,
					"plugins extensions mcp 插件 扩展",
					...pluginExtTabs.map(item => `${item.label ?? ""} ${item.slot}`),
					...liveMcpApps.map(app => `${app.serverName} ${app.label}`),
				].join(" "),
				onSelect: () => setPluginsMenuOpen(v => !v),
			},
		];
	}, [sessionId, openSurface, pluginExtTabs, liveMcpApps]);

	const trimmed = query.trim();
	const needle = trimmed.toLowerCase();
	const detectedUrl = useMemo(() => parseQuickUrlInput(trimmed), [trimmed]);

	const filteredActions = useMemo(
		() => (needle ? quickActions.filter(a => a.keywords.toLowerCase().includes(needle)) : quickActions),
		[quickActions, needle],
	);
	const filteredSessionFiles = useMemo(
		() => (needle ? sessionFiles.filter(f => f.path.toLowerCase().includes(needle)) : sessionFiles),
		[sessionFiles, needle],
	);
	const filteredArtifacts = useMemo(
		() =>
			needle
				? workspaceArtifacts.filter(a =>
						`${a.title} ${a.dir} ${a.kind} ${a.renderer}`.toLowerCase().includes(needle),
					)
				: workspaceArtifacts,
		[workspaceArtifacts, needle],
	);
	const filteredSubagents = useMemo(
		() =>
			needle
				? subagents.filter(a =>
						`${a.displayName} ${a.agentName ?? ""} ${a.activity ?? ""}`.toLowerCase().includes(needle),
					)
				: subagents,
		[subagents, needle],
	);
	const filteredSideQuestions = useMemo(
		() =>
			needle
				? sideQuestions.filter(th =>
						`${th.title} ${th.originAnchor?.promptPreview ?? ""} ${th.turns.map(turn => turn.question).join(" ")}`
							.toLowerCase()
							.includes(needle),
					)
				: sideQuestions,
		[sideQuestions, needle],
	);
	const filteredJobs = useMemo(
		() => (needle ? jobs.filter(j => `${j.label} ${j.status} ${j.type}`.toLowerCase().includes(needle)) : jobs),
		[jobs, needle],
	);

	const totalArtifacts = filteredSessionFiles.length + filteredArtifacts.length;
	const hasAnyMatch =
		filteredActions.length > 0 ||
		totalArtifacts > 0 ||
		filteredSubagents.length > 0 ||
		filteredSideQuestions.length > 0 ||
		filteredJobs.length > 0;

	const openSideQuestionThread = useCallback(
		(threadId: string, title: string): void => {
			if (!sessionId) return;
			selectBtwThread(sessionId, threadId);
			dockBtwToPanel(sessionId);
			openSurface("ext:panel.tab.side-question", `${t("transcript.btwTabPrefix")}: ${title}`);
		},
		[sessionId, openSurface],
	);

	const openUrlDirect = useCallback(
		(url: string): void => {
			dispatchOpenBrowserUrl(url);
			openSurface("browser", t("settings.rightPanelActionBrowser"));
			setQuery("");
		},
		[openSurface],
	);

	const handleSubmit = (event: FormEvent): void => {
		event.preventDefault();
		if (detectedUrl) {
			openUrlDirect(detectedUrl);
			return;
		}
		if (!needle) return;
		const firstAction = filteredActions.find(a => !a.disabled);
		if (firstAction) {
			firstAction.onSelect();
			return;
		}
		if (filteredSessionFiles[0]) {
			openFileItem(filteredSessionFiles[0].path);
			return;
		}
		if (filteredArtifacts[0]) {
			openArtifactItem(filteredArtifacts[0]);
			return;
		}
		if (filteredSubagents[0]) {
			onAgentSelect(filteredSubagents[0].id);
			return;
		}
		if (filteredSideQuestions[0]) {
			openSideQuestionThread(filteredSideQuestions[0].id, filteredSideQuestions[0].title);
			return;
		}
		if (filteredJobs[0]) {
			openSurface("jobs", t("settings.rightPanelSectionTasks"));
		}
	};

	const sectionMenuItems: ReadonlyArray<{ key: keyof RightPanelSectionVisibility; label: string }> = [
		{ key: "quickLaunch", label: t("settings.rightPanelSectionQuick") },
		{ key: "artifacts", label: t("settings.rightPanelSectionArtifacts") },
		{ key: "subagents", label: t("settings.rightPanelSectionSubagents") },
		{ key: "tasks", label: t("settings.rightPanelSectionTasks") },
	];

	return (
		<div className="gui-rp-home" data-right-panel-home="">
			<div className="gui-rp-home-top">
				<form className="gui-rp-search-form" onSubmit={handleSubmit}>
					<Search size={13} className="gui-rp-search-icon" aria-hidden="true" />
					<input
						type="search"
						className="gui-rp-search-input"
						value={query}
						placeholder={t("settings.rightPanelSearchPlaceholder")}
						aria-label={t("settings.rightPanelSearchPlaceholder")}
						onChange={e => setQuery(e.target.value)}
						onKeyDown={e => {
							if (e.key === "Escape" && query) {
								e.preventDefault();
								setQuery("");
							}
						}}
					/>
					{query ? (
						<button
							type="button"
							className="gui-rp-search-clear"
							aria-label={t("settings.close")}
							onClick={() => setQuery("")}
						>
							<X size={12} />
						</button>
					) : null}
				</form>
				<button
					ref={customizeRef}
					type="button"
					className="gui-rp-customize-btn"
					aria-label={t("settings.rightPanelCustomizeSections")}
					title={t("settings.rightPanelCustomizeSections")}
					aria-haspopup="menu"
					aria-expanded={customizeOpen}
					onClick={() => setCustomizeOpen(v => !v)}
				>
					<MoreVertical size={14} />
				</button>
				{renderCustomizeMenu(
					<div role="menu" aria-label={t("settings.rightPanelCustomizeSections")}>
						<div className="gui-rp-customize-title">{t("settings.rightPanelCustomizeSections")}</div>
						{sectionMenuItems.map(item => {
							const checked = sections[item.key];
							return (
								<button
									key={item.key}
									type="button"
									role="menuitemcheckbox"
									aria-checked={checked}
									className="gui-rp-customize-item"
									onClick={() => toggleSection(item.key)}
								>
									<span className="gui-rp-customize-check" aria-hidden="true">
										{checked ? <Check size={12} /> : null}
									</span>
									<span>{item.label}</span>
								</button>
							);
						})}
					</div>,
				)}
			</div>

			{detectedUrl ? (
				<button
					type="button"
					className="gui-rp-url-banner"
					data-rp-tip={detectedUrl}
					data-rp-tip-detail={t("settings.rightPanelOpenUrlHint")}
					onClick={() => openUrlDirect(detectedUrl)}
				>
					<Globe size={13} />
					<span className="gui-rp-row-label">{detectedUrl}</span>
					<span className="gui-rp-url-hint">{t("settings.rightPanelOpenUrlHint")}</span>
				</button>
			) : null}

			<div className="gui-rp-home-scroll">
				{needle && !detectedUrl && !hasAnyMatch ? (
					<div className="gui-rp-empty-note">{t("settings.rightPanelNoMatches")}</div>
				) : null}

				{sections.quickLaunch && filteredActions.length > 0 ? (
					<section
						className="gui-rp-section"
						data-rp-section="quickLaunch"
						aria-label={t("settings.rightPanelQuickActions")}
					>
						<div className="gui-rp-section-head">
							<span className="gui-rp-section-title">{t("settings.rightPanelQuickActions")}</span>
						</div>
						<ul className="gui-rp-list">
							{filteredActions.map(item => (
								<li key={item.id}>
									<button
										ref={item.id === "plugins" ? pluginsMenuRef : undefined}
										type="button"
										className="gui-rp-row"
										disabled={item.disabled}
										data-rp-action={item.id}
										data-rp-tip={item.label}
										data-rp-tip-detail={item.hint}
										aria-haspopup={item.id === "plugins" ? "menu" : undefined}
										aria-expanded={item.id === "plugins" ? pluginsMenuOpen : undefined}
										onClick={item.onSelect}
									>
										<span className="gui-rp-row-icon" aria-hidden="true">
											{item.icon}
										</span>
										<span className="gui-rp-row-label">{item.label}</span>
										{item.hint ? <span className="gui-rp-row-meta">{item.hint}</span> : null}
									</button>
								</li>
							))}
						</ul>
						{renderPluginsMenu(
							<div role="menu" aria-label={t("settings.rightPanelActionPlugins")}>
								{pluginExtTabs.length === 0 && liveMcpApps.length === 0 ? (
									<div className="gui-rp-menu-empty">{t("settings.rightPanelNoPluginPanels")}</div>
								) : (
									<>
										{pluginExtTabs.map(item => {
											const surfaceId = `ext:${item.slot}`;
											const label = item.label ?? item.slot;
											return (
												<button
													key={surfaceId}
													type="button"
													role="menuitem"
													className="gui-rp-customize-item"
													onClick={() => {
														setPluginsMenuOpen(false);
														openSurface(surfaceId, label);
													}}
												>
													<Plug size={13} className="gui-rp-row-icon" aria-hidden="true" />
													<span className="gui-rp-row-label">{label}</span>
												</button>
											);
										})}
										{liveMcpApps.map(app => {
											const surfaceId = `mcp-app:${app.appKey}`;
											return (
												<button
													key={surfaceId}
													type="button"
													role="menuitem"
													className="gui-rp-customize-item"
													onClick={() => {
														setPluginsMenuOpen(false);
														openSurface(surfaceId, app.label);
													}}
												>
													<Plug size={13} className="gui-rp-row-icon" aria-hidden="true" />
													<span className="gui-rp-row-label">{app.label}</span>
													<span className="gui-rp-row-meta">{app.serverName}</span>
												</button>
											);
										})}
									</>
								)}
								<div className="gui-rp-menu-divider" role="separator" />
								<button
									type="button"
									role="menuitem"
									className="gui-rp-customize-item"
									onClick={() => {
										setPluginsMenuOpen(false);
										window.dispatchEvent(
											new CustomEvent("musepi-open-capability", { detail: { tab: "plugins" } }),
										);
									}}
								>
									<span className="gui-rp-row-label">{t("settings.rightPanelManagePlugins")}</span>
								</button>
							</div>,
						)}
					</section>
				) : null}

				{sections.artifacts ? (
					<section
						className="gui-rp-section"
						data-rp-section="artifacts"
						aria-label={t("settings.rightPanelSectionArtifacts")}
					>
						<div className="gui-rp-section-head">
							<span className="gui-rp-section-title">{t("settings.rightPanelSectionArtifacts")}</span>
							{totalArtifacts > 0 ? <span className="gui-rp-section-count">{totalArtifacts}</span> : null}
							{workspaceArtifacts.length > 0 ? (
								<button
									type="button"
									className="gui-rp-section-link"
									onClick={() => window.dispatchEvent(new CustomEvent("musepi-open-artifacts-page"))}
								>
									{t("settings.rightPanelBrowseAll")}
								</button>
							) : null}
						</div>
						{totalArtifacts === 0 ? (
							<div className="gui-rp-section-empty">{t("settings.rightPanelEmptyArtifacts")}</div>
						) : (
							<ul className="gui-rp-list">
								{filteredSessionFiles.map(file => (
									<li key={`sf:${file.path}`}>
										<button
											type="button"
											className="gui-rp-row"
											data-rp-tip={file.path}
											data-rp-tip-detail={file.hasDiff ? `+${file.added} / −${file.removed}` : undefined}
											onClick={() => openFileItem(file.path)}
										>
											<span className="gui-rp-row-icon" aria-hidden="true">
												<FileCode2 size={14} />
											</span>
											<span className="gui-rp-row-label">{baseName(file.path)}</span>
											{file.hasDiff && (file.added > 0 || file.removed > 0) ? (
												<span className="gui-rp-row-meta tabular-nums">
													{file.added > 0 ? `+${file.added}` : ""}
													{file.removed > 0 ? ` −${file.removed}` : ""}
												</span>
											) : null}
										</button>
									</li>
								))}
								{filteredArtifacts.map(art => (
									<li key={`wa:${art.dir}`}>
										<button
											type="button"
											className="gui-rp-row"
											data-rp-artifact={art.dir}
											data-rp-tip={art.title}
											data-rp-tip-detail={`${art.dir} · ${art.renderer}`}
											onClick={() => openArtifactItem(art)}
										>
											<span className="gui-rp-row-icon" aria-hidden="true">
												<Layers size={14} />
											</span>
											<span className="gui-rp-row-label">{art.title}</span>
											<span className="gui-rp-row-badge">{art.kind || art.renderer}</span>
										</button>
									</li>
								))}
							</ul>
						)}
					</section>
				) : null}

				{sections.subagents ? (
					<section
						className="gui-rp-section"
						data-rp-section="subagents"
						aria-label={t("settings.rightPanelSectionSubagents")}
					>
						<div className="gui-rp-section-head">
							<span className="gui-rp-section-title">{t("settings.rightPanelSectionSubagents")}</span>
							{filteredSubagents.length > 0 ? (
								<span className="gui-rp-section-count">{filteredSubagents.length}</span>
							) : null}
						</div>
						{filteredSubagents.length === 0 ? (
							<div className="gui-rp-section-empty">{t("settings.rightPanelEmptySubagents")}</div>
						) : (
							<ul className="gui-rp-list">
								{filteredSubagents.map(agent => (
									<li key={agent.id}>
										<button
											type="button"
											className="gui-rp-row"
											data-rp-tip={agent.displayName}
											data-rp-tip-detail={agent.activity || agent.status}
											onClick={() => onAgentSelect(agent.id)}
										>
											<span className="gui-rp-row-icon" aria-hidden="true">
												<Bot size={14} />
											</span>
											<span className="gui-rp-row-label">{agent.displayName}</span>
											<span
												className={`gui-rp-status-dot gui-rp-status-dot--${agent.status}`}
												aria-hidden="true"
											/>
										</button>
									</li>
								))}
							</ul>
						)}
					</section>
				) : null}

				<section
					className="gui-rp-section"
					data-rp-section="sideQuestions"
					aria-label={t("transcript.btwSectionTitle")}
				>
					<div className="gui-rp-section-head">
						<span className="gui-rp-section-title">{t("transcript.btwSectionTitle")}</span>
						<span className="gui-rp-section-count">({filteredSideQuestions.length})</span>
					</div>
					{filteredSideQuestions.length === 0 ? (
						<div className="gui-rp-section-empty">{t("transcript.btwSectionEmpty")}</div>
					) : (
						<ul className="gui-rp-list">
							{filteredSideQuestions.map(thread => (
								<li key={thread.id} className="gui-rp-row-wrap">
									<button
										type="button"
										className="gui-rp-row"
										data-rp-side-question={thread.id}
										data-rp-tip={thread.title}
										data-rp-tip-detail={thread.originAnchor?.promptPreview ?? thread.turns[0]?.question}
										onClick={() => openSideQuestionThread(thread.id, thread.title)}
									>
										<span className="gui-rp-row-icon" aria-hidden="true">
											<GitBranch size={14} />
										</span>
										<span className="gui-rp-row-label">{thread.title}</span>
										{thread.turns.length > 0 ? (
											<span className="gui-rp-row-meta tabular-nums">{thread.turns.length}</span>
										) : null}
									</button>
									{sessionId ? (
										<button
											type="button"
											className="gui-rp-row-delete"
											data-rp-side-question-delete={thread.id}
											aria-label={t("transcript.btwDeleteThread")}
											title={t("transcript.btwDeleteThread")}
											onClick={event => {
												event.stopPropagation();
												deleteBtwThread(sessionId, thread.id);
											}}
										>
											<Trash2 size={12} />
										</button>
									) : null}
								</li>
							))}
						</ul>
					)}
				</section>

				{sections.tasks ? (
					<section
						className="gui-rp-section"
						data-rp-section="tasks"
						aria-label={t("settings.rightPanelSectionTasks")}
					>
						<div className="gui-rp-section-head">
							<span className="gui-rp-section-title">{t("settings.rightPanelSectionTasks")}</span>
							{filteredJobs.length > 0 ? (
								<span className="gui-rp-section-count">{filteredJobs.length}</span>
							) : null}
						</div>
						{filteredJobs.length === 0 ? (
							<div className="gui-rp-section-empty">{t("settings.rightPanelEmptyTasks")}</div>
						) : (
							<ul className="gui-rp-list">
								{filteredJobs.map(job => (
									<li key={job.id}>
										<button
											type="button"
											className="gui-rp-row"
											data-rp-tip={job.label}
											data-rp-tip-detail={`${job.type} · ${job.status}`}
											onClick={() => openSurface("jobs", t("settings.rightPanelSectionTasks"))}
										>
											<span className="gui-rp-row-icon" aria-hidden="true">
												<Clock size={14} />
											</span>
											<span className="gui-rp-row-label">{job.label}</span>
											<span className="gui-rp-row-badge">{job.status}</span>
										</button>
									</li>
								))}
							</ul>
						)}
					</section>
				) : null}
			</div>
		</div>
	);
}

interface EmptySlotTarget {
	el: HTMLElement;
	column?: 0 | 1;
	blankTabId?: string;
}

/**
 * Cordis right-panel shell page: renders `<ContextPanel>` without adding any
 * extra flex wrapper around `<aside>`, upgrades empty panel slots into the
 * live searchable RightPanelEmptyHome, and attaches top-level anti-clip Portal
 * tooltips across the right panel.
 */
export default function RightPanelPage({ panelShell }: SlotComponentProps): ReactNode {
	const rawId = useId();
	const instClass = useMemo(() => `gui-rp-inst-${rawId.replace(/[^a-zA-Z0-9_-]/g, "")}`, [rawId]);
	const [asideEl, setAsideEl] = useState<HTMLElement | null>(null);
	const [emptyTargets, setEmptyTargets] = useState<EmptySlotTarget[]>([]);

	useLayoutEffect(() => {
		if (!panelShell || typeof document === "undefined") {
			setAsideEl(null);
			setEmptyTargets([]);
			return;
		}
		const aside = document.querySelector<HTMLElement>(`aside.${instClass}`);
		setAsideEl(aside);
		if (!aside) {
			setEmptyTargets([]);
			return;
		}
		const syncTargets = (): void => {
			const nodes = [...aside.querySelectorAll<HTMLElement>(".gui-panel-empty")];
			const next: EmptySlotTarget[] = nodes.map(el => {
				const col = el.closest(".gui-pane-col");
				const column: 0 | 1 | undefined = col
					? col.classList.contains("gui-pane-col--second")
						? 1
						: 0
					: undefined;
				const blankTabId = el.closest<HTMLElement>("[data-blank-panel-tab]")?.dataset.blankPanelTab;
				return { el, column, blankTabId };
			});
			setEmptyTargets(prev =>
				prev.length === next.length &&
				prev.every(
					(item, idx) =>
						item.el === next[idx]?.el &&
						item.column === next[idx]?.column &&
						item.blankTabId === next[idx]?.blankTabId,
				)
					? prev
					: next,
			);
		};
		syncTargets();
		const observer = new MutationObserver(syncTargets);
		observer.observe(aside, { childList: true, subtree: true });
		return () => observer.disconnect();
	}, [
		instClass,
		panelShell,
		panelShell?.panelTabs.tabs,
		panelShell?.panelTabs.activeId,
		panelShell?.panelTabs.split,
		panelShell?.open,
	]);

	if (!panelShell) return null;

	const enhancedClass = `${panelShell.className ?? ""} gui-rp-enhanced ${instClass}`.trim();

	return (
		<>
			<ContextPanel {...panelShell} className={enhancedClass} />
			{emptyTargets.map(({ el, column, blankTabId }, idx) =>
				createPortal(
					<RightPanelEmptyHome panelShell={panelShell} column={column} />,
					el,
					`rp-home-${blankTabId ?? column ?? idx}`,
				),
			)}
			<RightPanelPortalTooltip container={asideEl} />
		</>
	);
}
