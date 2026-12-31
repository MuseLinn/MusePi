import { closestCenter, DndContext, type DragEndEvent, PointerSensor, useSensor, useSensors } from "@dnd-kit/core";
import { SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { RpcClient } from "@musepi/client-core";
import { t } from "@musepi/client-core";
import { ModelBrandIcon } from "@musepi/client-core/src/components/model-brand-icon";
import { onDaemonEvent, onDaemonEvents } from "@musepi/client-core/src/lib/daemon-events-hub";
import { matchesModelQuery } from "@musepi/client-core/src/lib/fuzzy-model-match";
import { tapFeedback } from "@musepi/client-core/src/lib/haptic";
import { reportRequestFailure } from "@musepi/client-core/src/lib/report-request-failure";
import { setSessionModel } from "@musepi/client-core/src/lib/rpc-commands";
import { useSlidingThumb } from "@musepi/client-core/src/lib/use-sliding-thumb";
import { ThinkingSection } from "@musepi/client-ui-composer/src/composer/ThinkingSelector";
import { resolveOrchestratorRoleDisplay } from "@musepi/client-ui-composer/src/composer/use-mode-toggles";
import { Icon, Reveal, useFloatingMenu } from "@musepi/client-ui-primitives";
import { Switch, useScrollShadow } from "@musepi/client-ui-primitives/client";
import type { ThinkingLevel } from "@musepi/client-ui-settings-form";
import { type ModelRef, modelRef } from "@musepi/pi-catalog/identity/ref";
import { CirclePlus as CirclePlusIconData, Plus as PlusIconData } from "lucide";
import { MorphIcon } from "morphicons/react";
import type { ReactNode } from "react";
import { memo, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";

export interface WireModel {
	id: string;
	name: string;
	provider: string;
	contextWindow?: number | null;
	maxTokens?: number | null;
	reasoning?: boolean;
	vision?: boolean;
	video?: boolean;
	imageGen?: boolean;
	videoGen?: boolean;
	text?: boolean;
}

export interface AgentPresetOption {
	id: string;
	name: string;
	description?: string;
	source?: string;
	builtin?: boolean;
	default?: boolean;
}

export interface ModelSelectorAgentPicker {
	/** Active agent preset id (`null`, `""`, or `"work"` means default Main agent). */
	value?: string | null;
	/** Optional pre-fetched list from `agentPresets.list`; when omitted, fetched on open. */
	options?: readonly AgentPresetOption[];
	/** Workspace cwd forwarded to `agentPresets.list` for `.agents/agents/*.md` discovery. */
	cwd?: string | null;
	/** Invoked when the user selects an agent (`null` clears to Main agent). */
	onSelect(agentId: string | null, option?: AgentPresetOption | null): void;
	/** Non-null explains why switching is currently disabled (e.g. session already started). */
	disabledReason?: string | null;
}

/** True when `agentId` represents the default Main agent (no custom preset active). */
export function isDefaultAgentPreset(agentId: string | null | undefined): boolean {
	if (!agentId) return true;
	const trimmed = agentId.trim();
	return trimmed === "" || trimmed === "work";
}

function isMarkdownAgentOption(option: AgentPresetOption | undefined): boolean {
	if (!option?.source) return false;
	return option.source === "workspace" || option.source.startsWith("plugin:");
}

export function formatAgentSourceBadge(option: AgentPresetOption): string | null {
	if (option.source?.startsWith("plugin:")) {
		const pluginName = option.source.slice("plugin:".length).trim();
		return pluginName || null;
	}
	if (option.source === "workspace") return t("composer.agentSourceWorkspace");
	return null;
}

export function formatAgentTooltip(option: AgentPresetOption): string | undefined {
	let sourceLabel: string | null = null;
	if (option.source?.startsWith("plugin:")) {
		const pluginName = option.source.slice("plugin:".length).trim();
		if (pluginName) sourceLabel = t("composer.agentSourcePluginWithName", { name: pluginName });
	} else if (option.source === "workspace") {
		sourceLabel = t("composer.agentSourceWorkspace");
	} else if (option.builtin) {
		sourceLabel = t("composer.agentSourceBuiltin");
	}
	const parts = [sourceLabel, option.description?.trim() || null].filter((part): part is string => Boolean(part));
	return parts.length > 0 ? parts.join(" · ") : undefined;
}

const agentPresetsCache = new WeakMap<RpcClient, Map<string, AgentPresetOption[]>>();

/**
 * Subscribe to `agentPresets.list` for a composer surface, caching per
 * `(rpc, cwd)` and refreshing on `modes-changed` / `modes.changed` broadcasts
 * or whenever `refreshSeq` bumps.
 */
export function useAgentPresets(
	rpc: RpcClient | null | undefined,
	cwd?: string | null,
	enabled = true,
	refreshSeq = 0,
): AgentPresetOption[] {
	const cacheKey = cwd ?? "";
	const [presets, setPresets] = useState<AgentPresetOption[]>(() =>
		rpc ? (agentPresetsCache.get(rpc)?.get(cacheKey) ?? []) : [],
	);
	const [eventSeq, setEventSeq] = useState(0);

	useEffect(() => {
		if (!rpc || !enabled) return;
		return onDaemonEvents(rpc, ["modes-changed", "modes.changed"], () => {
			setEventSeq(s => s + 1);
		});
	}, [rpc, enabled]);

	useEffect(() => {
		if (!rpc || !enabled) return;
		const byCwd = agentPresetsCache.get(rpc);
		if (refreshSeq === 0 && eventSeq === 0) {
			const cached = byCwd?.get(cacheKey);
			if (cached) {
				setPresets(cached);
				return;
			}
		}
		let alive = true;
		void rpc
			.request<{ presets?: AgentPresetOption[] } | null>("agentPresets.list", cwd ? { cwd } : {})
			.then(res => {
				if (!alive) return;
				const raw = Array.isArray(res?.presets) ? res.presets : [];
				const seen = new Set<string>();
				const deduped: AgentPresetOption[] = [];
				for (const item of raw) {
					if (!item || typeof item.id !== "string" || !item.id || seen.has(item.id)) continue;
					seen.add(item.id);
					deduped.push({
						id: item.id,
						name: typeof item.name === "string" && item.name.trim() ? item.name.trim() : item.id,
						description: typeof item.description === "string" ? item.description : undefined,
						source: typeof item.source === "string" ? item.source : undefined,
						builtin: item.builtin === true,
						default: item.default === true,
					});
				}
				let nextByCwd = agentPresetsCache.get(rpc);
				if (!nextByCwd) {
					nextByCwd = new Map();
					agentPresetsCache.set(rpc, nextByCwd);
				}
				nextByCwd.set(cacheKey, deduped);
				setPresets(deduped);
			})
			.catch(() => {
				if (alive) setPresets([]);
			});
		return () => {
			alive = false;
		};
	}, [rpc, cwd, cacheKey, enabled, refreshSeq, eventSeq]);

	return presets;
}

/** Shared accessible radio-menu list of Main agent + discovered agent presets. */
export function AgentPresetMenuList({
	value,
	options,
	focusOnOpen = false,
	onMouseEnter,
	onMouseLeave,
	onSelect,
	onClose,
}: {
	value?: string | null;
	options: readonly AgentPresetOption[];
	focusOnOpen?: boolean;
	onMouseEnter?(): void;
	onMouseLeave?(): void;
	onSelect(agentId: string | null, option?: AgentPresetOption | null): void;
	onClose?(): void;
}): ReactNode {
	const menuRef = useRef<HTMLDivElement | null>(null);
	const isMain = isDefaultAgentPreset(value);
	const customOptions = useMemo(() => options.filter(opt => opt.id !== "work"), [options]);

	useEffect(() => {
		if (!focusOnOpen) return;
		const root = menuRef.current;
		if (!root) return;
		const items = root.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]');
		const checked = root.querySelector<HTMLButtonElement>('[role="menuitemradio"][aria-checked="true"]');
		(checked ?? items[0])?.focus();
	}, [focusOnOpen]);

	const handleKeyDown = useCallback(
		(e: React.KeyboardEvent<HTMLDivElement>): void => {
			const root = menuRef.current;
			if (!root) return;
			const items = [...root.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')];
			if (e.key === "Escape" || e.key === "ArrowLeft") {
				e.preventDefault();
				e.stopPropagation();
				onClose?.();
				return;
			}
			if (items.length === 0) return;
			const currentIdx = items.indexOf(document.activeElement as HTMLButtonElement);
			if (e.key === "ArrowDown") {
				e.preventDefault();
				e.stopPropagation();
				items[currentIdx < 0 ? 0 : (currentIdx + 1) % items.length]?.focus();
			} else if (e.key === "ArrowUp") {
				e.preventDefault();
				e.stopPropagation();
				items[currentIdx < 0 ? items.length - 1 : (currentIdx - 1 + items.length) % items.length]?.focus();
			} else if (e.key === "Home") {
				e.preventDefault();
				e.stopPropagation();
				items[0]?.focus();
			} else if (e.key === "End") {
				e.preventDefault();
				e.stopPropagation();
				items[items.length - 1]?.focus();
			}
		},
		[onClose],
	);

	return (
		<div
			ref={menuRef}
			role="menu"
			aria-label={t("composer.selectAgent")}
			data-agent-submenu=""
			onMouseEnter={onMouseEnter}
			onMouseLeave={onMouseLeave}
			onKeyDown={handleKeyDown}
			style={{ minWidth: "220px", maxWidth: "300px" }}
		>
			<button
				type="button"
				role="menuitemradio"
				aria-checked={isMain}
				data-agent-option=""
				data-agent-id=""
				title={t("composer.mainAgentDesc")}
				className={`gui-view-opt${isMain ? " gui-view-opt--active" : ""}`}
				style={{ borderRadius: "var(--radius-md)" }}
				onClick={() => onSelect(null, null)}
			>
				<Icon name="ai-agent" className="h-3.5 w-3.5 flex-shrink-0" />
				<span className="min-w-0 flex-1 truncate">{t("composer.mainAgent")}</span>
				{isMain && <Icon name="check" className="h-3 w-3 flex-shrink-0" />}
			</button>
			{customOptions.length > 0 && <div className="gui-proj-menu-sep" role="separator" />}
			{customOptions.map(agent => {
				const selected = value === agent.id;
				const badge = formatAgentSourceBadge(agent);
				const tooltip = formatAgentTooltip(agent);
				const iconName = isMarkdownAgentOption(agent) ? "file-code" : "ai-agent";
				return (
					<button
						key={agent.id}
						type="button"
						role="menuitemradio"
						aria-checked={selected}
						data-agent-option={agent.id}
						data-agent-id={agent.id}
						data-agent-source={agent.source ?? (agent.builtin ? "builtin" : "file")}
						title={tooltip}
						className={`gui-view-opt${selected ? " gui-view-opt--active" : ""}`}
						style={{ borderRadius: "var(--radius-md)" }}
						onClick={() => onSelect(agent.id, agent)}
					>
						<Icon name={iconName} className="h-3.5 w-3.5 flex-shrink-0" />
						<span className="min-w-0 flex-1 truncate">{agent.name}</span>
						{badge && (
							<span
								className="flex-shrink-0 px-1.5 py-0.5 text-[10px] text-[var(--color-text-faint)]"
								style={{
									borderRadius: "var(--radius-sm)",
									background: "color-mix(in oklab, var(--color-text) 7%, transparent)",
								}}
							>
								{badge}
							</span>
						)}
						{selected && <Icon name="check" className="h-3 w-3 flex-shrink-0" />}
					</button>
				);
			})}
		</div>
	);
}

/** Compact context-window label ("128K", "1M", "200K") for the row chip. */
/** Generation endpoints (image/video gen) are not chat models: rows are
 *  grayed, refuse selection, and explain why on hover. */
function isGenerationModel(m: WireModel): boolean {
	return m.imageGen === true || m.videoGen === true;
}

function formatContextWindow(n?: number | null): string | null {
	if (n == null || n <= 0) return null;
	if (n >= 1_000_000) {
		const m = n / 1_000_000;
		return `${Number.isInteger(m) ? m : m.toFixed(1).replace(/\.0$/, "")}M`;
	}
	if (n >= 1_000) {
		const k = n / 1_000;
		return `${Number.isInteger(k) ? k : k.toFixed(1).replace(/\.0$/, "")}K`;
	}
	return String(n);
}

// ── Progressive rows ─────────────────────────────────────────────────────
// A real catalog is hundreds of rows and the menu shows about a dozen. Mounting
// all of them is work nobody sees (measured 539ms to open 400 rows against
// ~100ms for a window). The list mounts a first window and grows as the reader
// reaches its end — no "show more" button, because scrolling IS the request for
// more, and a button in the middle of a list reads as a fold the reader has to
// operate. Favorites and recents are always full: they are user-pinned, usually
// few, and the favorites section owns drag ordering that must see its whole set.
export const MODEL_LIST_INITIAL_ROWS = 16;
const MODEL_LIST_GROWTH_ROWS = 24;
/** How close to the end (px) starts mounting the next window. */
const LIST_GROW_AT_PX = 160;

// ── Favorite models (GUI-local pins) ──────────────────────────────────────
// Stored per model id in localStorage; every ModelSelector instance shares
// the same set via useSyncExternalStore, so pinning in the composer is
// immediately reflected in the settings role tab (and vice versa). Pinned
// models sort to the top of the listing, in pin order.
const FAV_MODELS_KEY = "musepi-gui-fav-models";

// Module-level cache: useSyncExternalStore's getSnapshot must return a
// STABLE reference between renders (Object.is), so the parsed array is
// cached and only replaced when a toggle changes it.
let favModelsCache: string[] | null = null;

function readFavModels(): string[] {
	if (favModelsCache) return favModelsCache;
	try {
		const raw = localStorage.getItem(FAV_MODELS_KEY);
		const parsed = raw ? (JSON.parse(raw) as unknown) : [];
		favModelsCache = Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
	} catch {
		favModelsCache = [];
	}
	return favModelsCache;
}

const favListeners = new Set<() => void>();

function subscribeFavs(listener: () => void): () => void {
	favListeners.add(listener);
	return () => {
		favListeners.delete(listener);
	};
}

function toggleFavModel(id: string, provider: string): void {
	// Favorites are keyed by provider/id: the same model id served by two
	// providers must not cross-favorite. A legacy bare-id entry is removed
	// on the next toggle of that id.
	const key = modelRef(provider, id);
	const cur = readFavModels();
	const has = cur.includes(key) || cur.includes(id);
	const next = has ? cur.filter(x => x !== key && x !== id) : [...cur.filter(x => x !== id), key];
	try {
		localStorage.setItem(FAV_MODELS_KEY, JSON.stringify(next));
	} catch {
		/* storage unavailable — keep the in-memory flip for this session */
	}
	favModelsCache = next;
	for (const l of favListeners) l();
}

/** Reorder favorites (grip drag, openchamber parity): move `fromKey` to
 *  just before `toKey` in the pin order and persist. Both keys are
 *  provider/id composites; a missing target appends to the end (legacy
 *  bare-id entries reorder only once re-pinned). */
function moveFavModel(fromKey: string, toKey: string): void {
	if (fromKey === toKey) return;
	const cur = readFavModels();
	const from = cur.indexOf(fromKey);
	if (from < 0) return;
	const without = cur.filter((_, i) => i !== from);
	const to = without.indexOf(toKey);
	const at = to < 0 ? without.length : to;
	const next = [...without.slice(0, at), fromKey, ...without.slice(at)];
	try {
		localStorage.setItem(FAV_MODELS_KEY, JSON.stringify(next));
	} catch {
		/* storage unavailable — keep the in-memory order for this session */
	}
	favModelsCache = next;
	for (const l of favListeners) l();
}

// ── Recently used models (openchamber 最近 section) ───────────────────────
// provider/id keys, most-recent-first, capped. Same external-store shape as
// favorites; pushed on every real pick so the menu's 最近 section mirrors
// what the user actually runs.
const RECENT_MODELS_KEY = "musepi-gui-recent-models";
const RECENT_MODELS_CAP = 5;

let recentModelsCache: string[] | null = null;

function readRecentModels(): string[] {
	if (recentModelsCache) return recentModelsCache;
	try {
		const raw = localStorage.getItem(RECENT_MODELS_KEY);
		const parsed = raw ? (JSON.parse(raw) as unknown) : [];
		recentModelsCache = Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
	} catch {
		recentModelsCache = [];
	}
	return recentModelsCache;
}

const recentListeners = new Set<() => void>();

function subscribeRecentModels(listener: () => void): () => void {
	recentListeners.add(listener);
	return () => {
		recentListeners.delete(listener);
	};
}

function pushRecentModel(id: string, provider: string): void {
	const key = modelRef(provider, id);
	const next = [key, ...readRecentModels().filter(x => x !== key && x !== id)].slice(0, RECENT_MODELS_CAP);
	try {
		localStorage.setItem(RECENT_MODELS_KEY, JSON.stringify(next));
	} catch {
		/* storage unavailable */
	}
	recentModelsCache = next;
	for (const l of recentListeners) l();
}

/**
 * Catalog snapshot cache — keyed by the read a selector makes (the session's
 * `models.list` or the registry's `models.listAvailable`).
 *
 * A remounted catalogue rebuilt the list from an empty state: it painted no
 * rows until a full catalog round-trip answered. The remount is NOT a fold —
 * `Reveal` renders its children unconditionally and the panel's body stays
 * mounted while it folds, so folding and reopening the card keeps the same
 * instance (measured: 40 rows before and after, one `models.list`). The real
 * trigger is the catalogue being destroyed and re-created: switching to
 * another tab and back (`ContextPanel` swaps the body by `bodyView`), or a
 * full app remount. This cache is SEEDED only — the mount still re-reads, so
 * an external `models.yml` edit and a `models.changed` broadcast keep working
 * exactly as before; the difference is that a re-mount paints its rows on the
 * first frame instead of waiting.
 *
 * Two rules keep the seed honest:
 *  - a FAILED read deletes the key. Otherwise the stale rows outlive a real
 *    catalog change (a model removed from `models.yml` stayed listed and
 *    selectable while the re-read was rejecting), which is worse than one
 *    empty frame.
 *  - the map is bounded and least-recently-used, because nothing tells this
 *    module when a session closes — an unbounded per-session map would retain
 *    a model array for every session the window ever opened.
 */
const CATALOG_CACHE_LIMIT = 8;
const catalogCache = new Map<string, WireModel[]>();
const catalogRpcIds = new WeakMap<object, number>();
let nextCatalogRpcId = 1;

function rpcScopeToken(rpc: RpcClient | null | undefined): string {
	if (!rpc) return "none";
	let id = catalogRpcIds.get(rpc);
	if (id === undefined) {
		id = nextCatalogRpcId++;
		catalogRpcIds.set(rpc, id);
	}
	return `rpc${id}`;
}

function catalogCacheKey(rpc: RpcClient | null | undefined, sessionId: string | null | undefined): string {
	const scope = rpcScopeToken(rpc);
	return sessionId ? `${scope}:session:${sessionId}` : `${scope}:registry`;
}

function readCachedCatalog(key: string): WireModel[] | undefined {
	const hit = catalogCache.get(key);
	if (hit === undefined) return undefined;
	// Refresh the recency order: a re-mounted selector is the one being used.
	catalogCache.delete(key);
	catalogCache.set(key, hit);
	return hit;
}

function writeCachedCatalog(key: string, rows: WireModel[]): void {
	catalogCache.delete(key);
	catalogCache.set(key, rows);
	while (catalogCache.size > CATALOG_CACHE_LIMIT) {
		const oldest = catalogCache.keys().next();
		if (oldest.done) break;
		catalogCache.delete(oldest.value);
	}
}

/**
 * Live model selector — with a session it lists the session's available
 * models (daemon models.list) and switches ONLY that session via
 * session.setModel (TUI /switch parity — other sessions keep their own
 * models). Without one (welcome composer) it lists the registry catalog
 * (models.listAvailable) as a preselect-only picker; the parent applies
 * the choice once a session is created. onSelect receives that choice as
 * one provider/id.
 */
export function ModelSelector({
	rpc,
	sessionId,
	onSelect,
	presetId,
	maxLabelWidth = "150px",
	allowSetDefault = false,
	currentModelId = null,
	capsule = false,
	inline = false,
	active = false,
	onDismiss,
	onSwitchError,
	onAddProvider,
	allowNone = false,
	placeholder,
	thinking,
	orchestrator,
	agentPicker,
	trailing,
}: {
	rpc: RpcClient;
	sessionId: string | null;
	onSelect?(pick: ModelRef | null): void;
	/** Preferred initial id (e.g. welcome-composer preselect applied to the
	 *  new session); kept when present in the listing. */
	presetId?: string | null;
	/** Button label cap — tight rows (role presets) pass a wider value so
	 *  long names like "① Gemini 3.5 Flash" don't truncate. */
	maxLabelWidth?: string;
	/** Show the per-row "set as DEFAULT role" target (composer only): pins
	 *  the model as the default for NEW sessions (modelRoles.default, the
	 *  same key the settings 角色模型 DEFAULT row writes). */
	allowSetDefault?: boolean;
	/** Session's live model (daemon contextUsage.model) — the authoritative
	 *  seed in session mode, so a /switch or /mode-chosen model survives
	 *  re-entering the session instead of the selector snapping to the
	 *  list head (or to another session's stale preselect). */
	currentModelId?: string | null;
	/** Compact capsule presentation (ModelThinkingCapsule): switch the
	 *  container/button to the `.gui-model-capsule-seg(-btn)` classes, drop
	 *  the chevron, and anchor the menu on the button (ThinkingSelector
	 *  parity). */
	capsule?: boolean;
	/** Render the searchable list in place instead of behind a trigger — the
	 *  agent info tab shows the list itself, not a menu that has to be opened
	 *  first. Sections, favorites, recents and search are the same code. */
	inline?: boolean;
	/** An inline list can sit in a disclosure that is open right now. `true`
	 *  moves focus to the search field, so the keyboard reaches the list in
	 *  the same step that expanded it. */
	active?: boolean;
	/** Escape, or a re-click on the current model, asks the owner to fold the
	 *  disclosure. The owner keeps the selection and puts focus back on its
	 *  trigger. Picking a different model leaves the list open. */
	onDismiss?(): void;
	/** Run after a refused switch, before the optimistic label is undone. The
	 *  caller (the agent info tab) owns the message there — it can show it
	 *  beside the list instead of only as a toast. Without a callback the
	 *  selector reports the failure itself. Either way the highlight rolls
	 *  back to the model the daemon kept. */
	onSwitchError?(error: unknown): void;
	/** Top-menu action (openchamber 添加新提供商): opens the settings
	 *  providers page; omitted where no settings opener is reachable. */
	onAddProvider?(): void;
	/** Render the "settings.notSelected" clearing row (openchamber
	 *  includeNotSelected parity): a top action that reports the clear via
	 *  onSelect(null). Off by default — the live composer always has a
	 *  model; opt in where "no pick" is a real state (role pickers falling
	 *  back to auto selection). */
	allowNone?: boolean;
	/** Label shown in the trigger when no model is explicitly selected. */
	placeholder?: string;
	/** Extra marks rendered after the model label inside the trigger — the
	 *  composer's thinking-level readout. It is text, not a control: the level
	 *  is chosen in the menu the trigger opens. */
	trailing?: ReactNode;
	/** The current model's thinking ladder, seated at the foot of the menu.
	 *  One menu, one decision: the model rows choose what runs, the ladder
	 *  chooses how hard it thinks. Offering it as a SECOND trigger beside the
	 *  model button made the two halves of one choice look like two choices.
	 *  Omitted (or an empty `efforts`) renders no ladder at all. */
	thinking?: {
		/** Configured level: an effort, `auto`, or null for off. */
		value?: string | null;
		/** What `auto` classified the turn as — the secondary readout. */
		resolved?: string | null;
		/** The model's real ladder; empty means it has no controllable one. */
		efforts?: readonly string[] | null;
		/** Model's top supported rung. */
		ceiling?: string | null;
		onCommit?(level: ThinkingLevel | null): void;
	};
	/** Orchestrator / Prewalk handoff control: read-only planning on the active
	 *  model, explicit handoff tool to the @executor (fallback @smol) model,
	 *  and optional final review. */
	orchestrator?: {
		armed: boolean;
		targetLabel?: string | null;
		phase?: "planner" | "executor" | "review";
		readOnlyLocked?: boolean;
		disabledReason?: string | null;
		onToggle(next: boolean): void;
	};
	/** Cascading `Agent >` submenu seated at the foot of the model popover. */
	agentPicker?: ModelSelectorAgentPicker;
}): ReactNode {
	const [open, setOpen] = useState(false);
	const [agentSubOpen, setAgentSubOpen] = useState(false);
	const [agentRefreshSeq, setAgentRefreshSeq] = useState(0);
	const agentSubCloseTimer = useRef(0);
	const agentFocusOnOpenRef = useRef(false);
	const agentTriggerElRef = useRef<HTMLButtonElement | null>(null);
	const clearAgentSubTimer = useCallback((): void => {
		window.clearTimeout(agentSubCloseTimer.current);
	}, []);
	const scheduleCloseAgentSub = useCallback((): void => {
		window.clearTimeout(agentSubCloseTimer.current);
		agentSubCloseTimer.current = window.setTimeout(() => setAgentSubOpen(false), 140);
	}, []);
	useEffect(() => () => window.clearTimeout(agentSubCloseTimer.current), []);
	const handleOpenChange = useCallback(
		(next: boolean): void => {
			if (!next) {
				clearAgentSubTimer();
				setAgentSubOpen(false);
			}
			setOpen(next);
		},
		[clearAgentSubTimer],
	);
	// Seeded from the cache so a RE-CREATED selector (a tab switch away and
	// back, or an app remount — never a fold, which keeps this instance)
	// paints its rows immediately; the mount still re-reads.
	const [models, setModels] = useState<WireModel[]>(() =>
		rpc ? (readCachedCatalog(catalogCacheKey(rpc, sessionId)) ?? []) : [],
	);
	const [modelId, setModelId] = useState<string>("");
	// Searchable list: filter by id/name/provider.
	const [query, setQuery] = useState("");
	// The filter runs on the live `query`, not a deferred copy: the rows are
	// already windowed (MODEL_LIST_INITIAL_ROWS), so a keystroke costs one
	// filter pass over the catalog and at most a window of rows — measured
	// 7ms of input echo on a 400-model catalog. A deferred value would make
	// ↑↓/Enter read the PREVIOUS query's list, so typing and pressing Enter
	// quickly picked the top row of the unfiltered catalog.
	// The provider rows the list has mounted so far. A new query starts a new
	// result set at the initial budget; folding a section gives its rows back.
	const [rowBudget, setRowBudget] = useState(MODEL_LIST_INITIAL_ROWS);
	useEffect(() => {
		setRowBudget(MODEL_LIST_INITIAL_ROWS);
	}, [query]);
	const { anchorRef, renderMenu } = useFloatingMenu(open, handleOpenChange, { scroll: "inner" });
	const { anchorRef: agentAnchorRef, renderMenu: renderAgentSubmenu } = useFloatingMenu(
		agentSubOpen && open,
		setAgentSubOpen,
		{
			side: "right",
			nested: true,
			gap: 6,
			className: "gui-proj-menu",
		},
	);
	const setAgentTriggerNode = useCallback(
		(el: HTMLButtonElement | null): void => {
			agentTriggerElRef.current = el;
			agentAnchorRef(el);
		},
		[agentAnchorRef],
	);
	const fetchedAgentOptions = useAgentPresets(
		rpc,
		agentPicker?.cwd ?? null,
		Boolean(agentPicker && !agentPicker.options && !inline),
		agentRefreshSeq,
	);
	const resolvedAgentOptions = agentPicker?.options ?? fetchedAgentOptions;
	const activeAgentMatch = useMemo(() => {
		const selectedId = agentPicker?.value;
		if (isDefaultAgentPreset(selectedId)) return undefined;
		return resolvedAgentOptions.find(opt => opt.id === selectedId);
	}, [agentPicker?.value, resolvedAgentOptions]);
	const activeAgentLabel = isDefaultAgentPreset(agentPicker?.value)
		? t("composer.mainAgent")
		: (activeAgentMatch?.name ?? agentPicker?.value ?? t("composer.mainAgent"));
	const activeAgentTooltip = activeAgentMatch ? formatAgentTooltip(activeAgentMatch) : t("composer.mainAgentDesc");

	// First Escape peels only the cascading agent submenu before the parent
	// model popover's document-capture Escape handler closes the whole picker.
	useEffect(() => {
		if (!agentSubOpen || !open) return;
		const onWinKey = (e: KeyboardEvent): void => {
			if (e.key !== "Escape") return;
			e.preventDefault();
			e.stopPropagation();
			e.stopImmediatePropagation();
			setAgentSubOpen(false);
			agentTriggerElRef.current?.focus();
		};
		window.addEventListener("keydown", onWinKey, true);
		return () => window.removeEventListener("keydown", onWinKey, true);
	}, [agentSubOpen, open]);
	// Both scrollers feather their own content at the edges the shared recipe
	// masks (`.gui-fade-scroll` reads `data-top-scroll` / `data-bottom-scroll`).
	// The list is long enough to always scroll, and the rail overflows once a
	// catalog carries more providers than the menu has rows for — a hard cut at
	// either edge reads as a truncated list rather than one that continues.
	const railScrollRef = useRef<HTMLDivElement | null>(null);
	const listScrollRef = useRef<HTMLDivElement | null>(null);
	useScrollShadow(railScrollRef);
	useScrollShadow(listScrollRef);
	const listRef = useRef<HTMLDivElement | null>(null);
	// One ref object for the scroller (keyboard/scroll handlers) and one for the
	// feather hook: the node is the same element, but `useScrollShadow` needs it
	// assigned outside the render pass so it can subscribe on mount.
	const setList = useCallback((el: HTMLDivElement | null): void => {
		listRef.current = el;
		listScrollRef.current = el;
	}, []);
	// Reaching the end of the list mounts the next window (see the constants
	// above). Growing is idempotent: the handler only asks for more rows, and the
	// per-section caps stop at the data, so a wheel that overshoots does nothing.
	const onListScroll = useCallback((e: React.UIEvent<HTMLDivElement>): void => {
		const el = e.currentTarget;
		if (el.scrollTop + el.clientHeight < el.scrollHeight - LIST_GROW_AT_PX) return;
		setRowBudget(budget => budget + MODEL_LIST_GROWTH_ROWS);
	}, []);
	const [addProviderHovered, setAddProviderHovered] = useState(false);
	// The inline disclosure focuses this field on open, so the keyboard can
	// search and step the rows without a pointer detour.
	const searchRef = useRef<HTMLInputElement | null>(null);
	useEffect(() => {
		if (active) searchRef.current?.focus();
	}, [active]);
	// Only a real user pick (select()) wins over re-seeding. The daemon's
	// live model (currentModelId) and the DEFAULT-role model arrive
	// asynchronously AFTER models.list — a naive `prev ||` guard would let
	// the first list head freeze the selection and the correct default
	// could never correct it (new-task shows the list's first model
	// instead of the DEFAULT-configured model).
	const userPicked = useRef(false);
	// The lock is PER-SESSION: the composer stays mounted across session
	// switches (ChatView swaps the store in place), so without a reset a
	// pick made in session A would freeze the selector on A's model for
	// every later session (re-seeding blocked, wrong model displayed —
	// session B's own model never wins). Reset the lock (and re-seed) the
	// moment the target session changes.
	const lastSessionId = useRef(sessionId);
	const lastRpc = useRef(rpc);
	const lastPresetId = useRef(presetId);
	useEffect(() => {
		if (lastSessionId.current !== sessionId || lastRpc.current !== rpc) {
			lastSessionId.current = sessionId;
			lastRpc.current = rpc;
			lastPresetId.current = presetId;
			userPicked.current = false;
			return;
		}
		if (!sessionId && lastPresetId.current !== presetId) {
			lastPresetId.current = presetId;
			userPicked.current = false;
		}
	}, [rpc, sessionId, presetId]);
	// Current DEFAULT-role model (modelRoles.default) — the row shows a
	// filled target for it; clicking any row's target pins it there. Read
	// once on mount when the affordance is enabled. Declared before the
	// seeding effect: the DEFAULT role is the last fallback in the seed
	// chain (new-task shows it instead of the list head).
	const [defaultRoleModel, setDefaultRoleModel] = useState<string | null>(null);
	const [executorRoleModel, setExecutorRoleModel] = useState<string | null>(null);
	const [executorRoleChip, setExecutorRoleChip] = useState<"@executor">("@executor");
	const [executorFallbackFromSmol, setExecutorFallbackFromSmol] = useState(true);
	const [roleMetaSeq, setRoleMetaSeq] = useState(0);
	const needRoleMeta = allowSetDefault || Boolean(orchestrator);
	useEffect(() => {
		if (!rpc || !needRoleMeta) return;
		const bump = (): void => setRoleMetaSeq(s => s + 1);
		window.addEventListener("musepi-gui-model-roles-changed", bump);
		window.addEventListener("musepi-gui-default-model-changed", bump);
		return () => {
			window.removeEventListener("musepi-gui-model-roles-changed", bump);
			window.removeEventListener("musepi-gui-default-model-changed", bump);
		};
	}, [rpc, needRoleMeta]);
	useEffect(() => {
		if (open || active) {
			setRoleMetaSeq(s => s + 1);
		}
	}, [open, active]);
	useEffect(() => {
		if (!rpc || !needRoleMeta) {
			setDefaultRoleModel(null);
			setExecutorRoleModel(null);
			setExecutorRoleChip("@executor");
			setExecutorFallbackFromSmol(true);
			return;
		}
		let alive = true;
		void rpc
			.request<{
				modelRoles?: Record<string, string>;
				resolvedRoleModels?: Record<string, { id: string; name: string } | null>;
			}>("settings.get", { keys: ["modelRoles", "resolvedRoleModels"] })
			.then(res => {
				if (!alive) return;
				setDefaultRoleModel(res?.modelRoles?.default ?? null);
				const execDisplay = resolveOrchestratorRoleDisplay(res?.modelRoles, res?.resolvedRoleModels);
				setExecutorRoleChip(execDisplay.chip);
				setExecutorFallbackFromSmol(execDisplay.fallbackFromSmol);
				setExecutorRoleModel(execDisplay.targetLabel);
			})
			.catch((err: unknown) => {
				// Only the DEFAULT/EXECUTOR role markers are lost; the list still works.
				console.warn("[gui] settings.get modelRoles failed", err);
			});
		return () => {
			alive = false;
		};
	}, [rpc, needRoleMeta, roleMetaSeq]);

	// Registry mutations (models.add / models.remove) broadcast models.changed:
	// re-fetch so an ALREADY-MOUNTED selector picks up new/removed custom
	// providers without a session switch. The empty-state composer re-mounts
	// naturally and always looked fresh; the in-session one stays mounted and
	// used to keep its stale list until the user left and re-entered.
	const [catalogSeq, setCatalogSeq] = useState(0);
	useEffect(() => {
		if (!rpc) return;
		const bump = (): void => setCatalogSeq(s => s + 1);
		const offDaemon = onDaemonEvent(rpc, "models.changed", bump);
		window.addEventListener("musepi-gui-providers-changed", bump);
		return () => {
			offDaemon();
			window.removeEventListener("musepi-gui-providers-changed", bump);
		};
	}, [rpc]);

	// Opening the menu re-reads the catalog. models.yml can be rewritten outside
	// the app (a provider plugin reconnecting, a hand edit), which broadcasts
	// nothing; the daemon reloads it on the next models.list, and this pull is
	// what makes an already-mounted selector show the result.
	useEffect(() => {
		if (open) {
			setCatalogSeq(s => s + 1);
			setAgentRefreshSeq(s => s + 1);
		}
	}, [open]);

	// Refresh the catalog only (no seeding): session mode lists the session's
	// available models, welcome mode the shared registry catalog. The answer is
	// written back to the module cache so the NEXT mount of this same read
	// paints rows on its first frame (see catalogCache).
	const lastCatalogKeyRef = useRef<string | null>(rpc ? catalogCacheKey(rpc, sessionId) : null);
	useEffect(() => {
		if (!rpc) {
			lastCatalogKeyRef.current = null;
			setModels([]);
			setModelId("");
			return;
		}
		let alive = true;
		const method = sessionId ? "models.list" : "models.listAvailable";
		const params = sessionId ? { sessionId } : {};
		const key = catalogCacheKey(rpc, sessionId);
		if (lastCatalogKeyRef.current !== key) {
			lastCatalogKeyRef.current = key;
			setModels(readCachedCatalog(key) ?? []);
			setModelId("");
		}
		void rpc
			.request<WireModel[]>(method, params)
			.then(list => {
				writeCachedCatalog(key, list ?? []);
				if (!alive) return;
				setModels(list ?? []);
			})
			.catch((err: unknown) => {
				// The seed must not outlive a failed re-read: the rows on screen
				// would be the previous snapshot with no error state, so a model
				// the daemon no longer serves stays listed and selectable. Drop
				// both the cache entry and the stale rows.
				catalogCache.delete(key);
				if (alive) setModels([]);
				// An empty list here is indistinguishable from "no models", so
				// keep the reason traceable instead of swallowing it.
				console.error("[gui] model catalog request failed", method, err);
			});
		return () => {
			alive = false;
		};
	}, [rpc, sessionId, catalogSeq]);

	// Seeding chain: user pick → the session's live model (authoritative:
	// survives /switch, model_downshift, and a stale global preselect from
	// another session) → explicit preselect (welcome carry-in / history
	// header) → the DEFAULT-role model → first listed. presetId may be a bare
	// id (daemon snapshot) or a provider/id composite — normalize to the
	// composite so the check highlight never lights two providers of the same
	// id. Re-runs after a catalog refresh (models.changed may have added or
	// removed an entry) but the user-pick lock keeps a made selection intact.
	useEffect(() => {
		const items = models;
		if (!sessionId && allowNone) {
			setModelId(prev => {
				if (userPicked.current) return prev;
				if (!presetId) return "";
				const match = items.find(m => m.id === presetId || `${m.provider}/${m.id}` === presetId);
				return match ? `${match.provider}/${match.id}` : "";
			});
			return;
		}
		const candidate = sessionId ? currentModelId || presetId || defaultRoleModel : presetId || defaultRoleModel;
		setModelId(prev => {
			if (userPicked.current) return prev;
			const match = candidate
				? items.find(m => m.id === candidate || `${m.provider}/${m.id}` === candidate)
				: undefined;
			if (match) return `${match.provider}/${match.id}`;
			const first = items[0];
			return first ? `${first.provider}/${first.id}` : "";
		});
	}, [models, sessionId, allowNone, currentModelId, presetId, defaultRoleModel]);

	// Dismissal is unified in useFloatingMenu (outside mousedown + Escape).

	const setAsDefault = useCallback(
		(id: string, provider: string): void => {
			// The DEFAULT role stores provider/id. The daemon resolves that
			// exact form, so pinning opencode-go's deepseek-v4-flash never
			// spills onto opencode-zen's same-id model.
			const ref = modelRef(provider, id);
			void rpc
				.request<{ modelRoles?: Record<string, string> }>("settings.get", { keys: ["modelRoles"] })
				.then(res => {
					const roles = res?.modelRoles ?? {};
					return rpc.request("settings.set", { key: "modelRoles", value: { ...roles, default: ref } });
				})
				.then(() => {
					setDefaultRoleModel(ref);
					// Keep the app's welcome preselect (presetModelId, a boot-time
					// snapshot) in sync: without this, changing the DEFAULT role
					// while running still shows the OLD default on the next new
					// task (app.tsx listens and refreshes).
					window.dispatchEvent(new CustomEvent("musepi-gui-default-model-changed", { detail: ref }));
				})
				.catch((err: unknown) => {
					// The target did not fill: the next new task still starts on the
					// old default. Say so instead of leaving the click looking ignored.
					reportRequestFailure(t("general.setDefault"), err);
				});
		},
		// Stable identity: it is a row prop, and a fresh closure on every render
		// re-rendered every mounted row (memo can only skip props that match).
		[rpc],
	);

	const current = models.find(m => m.id === modelId || `${m.provider}/${m.id}` === modelId);
	const emptyLabel = placeholder ?? (allowNone ? t("settings.notSelected") : t("settings.model"));
	const label = current ? (current.name || current.id).replace(/^[^/]*\//, "") : emptyLabel;

	const favs = useSyncExternalStore(subscribeFavs, readFavModels);
	const recents = useSyncExternalStore(subscribeRecentModels, readRecentModels);

	// Pure generation endpoints (agnes-image-*, gpt-image-*, dall-e, flux,
	// / agnes-video-*, veo, sora, …) cannot run the agent's chat/messages
	// loop — they respond to /v1/images/generations or /v1/videos, so picking
	// one as the session model ends in a 400 ("… is an image model. Use
	// /v1/images/generations."). They stay VISIBLE in the list (discoverability
	// — the user sees the image/video generation capability) but are disabled:
	// the row is grayed out and select() refuses them. The generate_image /
	// agnes_video_gen tools still target them. This must NOT disable
	// multimodal *understanding* models (e.g. deepseek-v4-flash-vision-exp):
	// those carry vision/video input flags, not imageGen/videoGen.
	// All listing derivation lives in ONE memo: mousemove/keypress re-renders
	// must not re-run the filter + section sort + provider grouping (and the
	// old per-row flatRows.indexOf O(n²)). `recents`/`favs` are stable
	// snapshots from useSyncExternalStore (module-cached), so this only
	// recomputes on a real data change.
	const [secClosed, setSecClosed] = useState<Record<string, boolean>>({});
	// The rail filter: `all`, `fav`, or a provider id.
	const [filter, setFilter] = useState<string>("all");
	/**
	 * Whether a section's rows are showing.
	 *
	 * Selecting a provider IS a request to see that provider's models, so a fold
	 * recorded earlier must not intercept it: filtering to `alpha` used to show an
	 * empty list whose only control (the section header) was itself suppressed in
	 * the filtered view — the user was locked out of the group they had just
	 * chosen. A folded provider now opens when it becomes the filter; folding it
	 * again while it IS the filter is still honoured (that combination renders the
	 * header, so the fold has a visible control).
	 */
	const isSectionOpen = useCallback(
		(key: string): boolean => {
			if (key === `provider:${filter}`) return true;
			return secClosed[key] !== true;
		},
		[secClosed, filter],
	);
	useEffect(() => {
		setRowBudget(MODEL_LIST_INITIAL_ROWS);
	}, [filter]);
	const railRef = useRef<HTMLDivElement | null>(null);
	// Provider rows for the rail, from the UNFILTERED catalog and in catalog
	// order: the rail is navigation, not a report, so it needs one entry per
	// provider plus a sample model id to pick that provider's brand mark.
	const providers = useMemo(() => {
		const groups = new Map<string, { provider: string; sampleId: string }>();
		for (const m of models) {
			if (!groups.has(m.provider)) groups.set(m.provider, { provider: m.provider, sampleId: m.id });
		}
		return [...groups.values()];
	}, [models]);
	// A provider can vanish from the catalog (a removed custom provider, a
	// plugin that stopped serving one): the filter would then match nothing and
	// the rail would highlight a row that is gone.
	useEffect(() => {
		if (filter === "all" || filter === "fav") return;
		if (!providers.some(group => group.provider === filter)) setFilter("all");
	}, [providers, filter]);
	// Sliding highlight (magpie rail parity): ONE wash travels between rail rows
	// instead of a second row lighting up, so switching filters reads as a move.
	// The shared hook measures both axes and both sizes from the active row
	// itself — a hardcoded `left: 5px` was the bug behind "the highlight isn't
	// centred on the icon" (it assumed the row starts at the padding edge).
	// The popup portal mounts the menu in a later pass than this component's
	// layout effect, so the hook's ref callback re-measures the moment the
	// rail's rows exist (see useSlidingThumb.setRoot).
	const { setRoot: setThumbRoot, thumbRef, place: placeThumb, onScroll: placeThumbOnScroll } = useSlidingThumb(filter);
	const setRail = useCallback(
		(el: HTMLDivElement | null): void => {
			railRef.current = el;
			railScrollRef.current = el;
			setThumbRoot(el);
		},
		[setThumbRoot],
	);
	// Rail name tip: drawn BESIDE the icon rather than by the browser, because a
	// native tooltip lands under the pointer and covers the icon below it. The
	// first hover in a while waits 450ms, then moving to a neighbour is instant;
	// scrolling the rail hides it.
	const [railTip, setRailTip] = useState<{ text: string; left: number; top: number; flip: boolean } | null>(null);
	const railTipTimer = useRef(0);
	const railTipShownAt = useRef(0);
	const hideRailTip = useCallback((): void => {
		window.clearTimeout(railTipTimer.current);
		setRailTip(null);
		railTipShownAt.current = performance.now();
	}, []);
	// Focusing a rail row scrolls it into view AFTER the click placed the thumb,
	// so a correction measured at placement time would leave the wash behind by
	// exactly the distance scrolled. Re-place on every rail scroll, and hide the
	// tip (the rail moved under the pointer).
	const onRailScroll = useCallback((): void => {
		hideRailTip();
		placeThumb();
	}, [hideRailTip, placeThumb]);
	const showRailTip = useCallback((el: HTMLElement, immediate: boolean): void => {
		window.clearTimeout(railTipTimer.current);
		const warm = performance.now() - railTipShownAt.current < 400;
		const show = (): void => {
			if (!el.isConnected) return;
			const label = el.getAttribute("aria-label") ?? "";
			if (!label) return;
			const box = el.getBoundingClientRect();
			// Beside the rail when there is room, on its other side when not. The
			// flipped side is pinned by its own width in CSS, not measured here.
			const flip = box.right + 16 + 240 > window.innerWidth;
			setRailTip({ text: label, left: flip ? box.left - 8 : box.right + 8, top: box.top + box.height / 2, flip });
			railTipShownAt.current = performance.now();
		};
		if (immediate || warm) show();
		else railTipTimer.current = window.setTimeout(show, 450);
	}, []);
	useEffect(() => () => window.clearTimeout(railTipTimer.current), []);
	// The list crosses over when the filter changes: out in 75ms toward the side
	// the selection left, the rows swapped while it is transparent, then in from
	// the side it arrived from in 190ms. Motion off swaps the rows in place.
	const listAnimRef = useRef<Animation | null>(null);
	const switchFilter = useCallback(
		(next: string): void => {
			setFilter(prev => prev);
			const list = listRef.current;
			if (filter === next) return;
			const rail = railRef.current;
			const rows = [...(rail?.querySelectorAll<HTMLElement>("[data-rail-key]") ?? [])];
			const calm =
				!list ||
				document.documentElement.classList.contains("gui-motion-off") ||
				window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
			if (calm) {
				setFilter(next);
				searchRef.current?.focus();
				return;
			}
			const from = rows.findIndex(row => row.dataset.railKey === filter);
			const to = rows.findIndex(row => row.dataset.railKey === next);
			const direction = to >= from ? 1 : -1;
			listAnimRef.current?.cancel();
			const out = list.animate(
				[
					{ opacity: 1, transform: "translate3d(0, 0, 0)" },
					{ opacity: 0, transform: `translate3d(${-direction * 5}px, 0, 0)` },
				],
				{ duration: 75, easing: "cubic-bezier(.4, 0, 1, 1)", fill: "forwards" },
			);
			listAnimRef.current = out;
			setFilter(next);
			searchRef.current?.focus();
			out.finished
				.then(() => {
					out.cancel();
					if (listAnimRef.current !== out) return;
					const incoming = list.animate(
						[
							{ opacity: 0, transform: `translate3d(${direction * 7}px, 0, 0)` },
							{ opacity: 1, transform: "translate3d(0, 0, 0)" },
						],
						{ duration: 190, easing: "cubic-bezier(.22, 1, .36, 1)" },
					);
					listAnimRef.current = incoming;
				})
				.catch(() => {});
		},
		[filter],
	);
	// The rail owns ↑↓ while it holds focus: its rows are one axis, the model
	// list's highlight another, and the two must not move together.
	const onRailKeyDown = useCallback((e: React.KeyboardEvent): void => {
		if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
		const rail = railRef.current;
		if (!rail) return;
		const rows = [...rail.querySelectorAll<HTMLElement>("[data-rail-key]")];
		const idx = rows.indexOf(document.activeElement as HTMLElement);
		if (idx < 0) return;
		e.preventDefault();
		e.stopPropagation();
		const delta = e.key === "ArrowDown" ? 1 : -1;
		rows[(idx + delta + rows.length) % rows.length]?.focus();
	}, []);
	const { sections, flatRows, kbdIndexOf, isFav, favKeyOf, favRows, filtered } = useMemo(() => {
		const searched = query.trim() ? models.filter(m => matchesModelQuery(query, m.provider, m.id, m.name)) : models;
		const favKeyOf = (m: WireModel): string => `${m.provider}/${m.id}`;
		const isFav = (m: WireModel): boolean => favs.includes(favKeyOf(m)) || favs.includes(m.id);
		const onProvider = filter !== "all" && filter !== "fav";
		const inFilter = (m: WireModel): boolean =>
			filter === "all" ? true : filter === "fav" ? isFav(m) : m.provider === filter;
		const filtered = searched.filter(inFilter);
		// Favorites in PIN order (position in the favs store), not catalog
		// order — the grip-drag reorder below writes exactly that order.
		const favRank = new Map(favs.map((key, i) => [key, i] as const));
		// A favorite is listed under its provider TOO. Hiding it from the
		// provider group made the group look like it does not serve a model the
		// user can plainly see in the catalog; the pin-only section above is a
		// shortcut, not an exclusive view.
		const favRows = onProvider
			? []
			: filtered
					.filter(isFav)
					.sort(
						(a, b) =>
							(favRank.get(favKeyOf(a)) ?? favRank.get(a.id) ?? Number.MAX_SAFE_INTEGER) -
							(favRank.get(favKeyOf(b)) ?? favRank.get(b.id) ?? Number.MAX_SAFE_INTEGER),
					);
		const recentRank = new Map(recents.map((key, i) => [key, i] as const));
		const favSet = new Set(favRows);
		// Recents only exist in the unfiltered view: "recently used" spans every
		// provider, so it is not a group the rail can stand on.
		const recentRows =
			filter === "all"
				? filtered
						.filter(m => !favSet.has(m) && (recentRank.has(favKeyOf(m)) || recentRank.has(m.id)))
						.sort(
							(a, b) =>
								(recentRank.get(favKeyOf(a)) ?? recentRank.get(a.id) ?? 99) -
								(recentRank.get(favKeyOf(b)) ?? recentRank.get(b.id) ?? 99),
						)
				: [];
		// Favorites filter: the favorites section IS the list, so provider
		// groups are suppressed — grouping it again would list every pin twice
		// under a header the rail already states.
		// Recents are the one shortcut NOT repeated below: they are automatic
		// and volatile, so a second copy would move rows under the reader for
		// no curation they asked for. Favorites are explicit, and their provider
		// copy is the full listing of a model the user can plainly see.
		const recentSet = new Set(recentRows);
		const byProvider = new Map<string, WireModel[]>();
		for (const m of filter === "fav" ? [] : filtered) {
			if (filter === "all" && recentSet.has(m)) continue;
			let rows = byProvider.get(m.provider);
			if (!rows) {
				rows = [];
				byProvider.set(m.provider, rows);
			}
			rows.push(m);
		}
		const providerSections = [...byProvider.entries()].map(([provider, rows]) => ({ provider, rows }));
		// Collapsible sections (chevron per header, per-menu session state).
		// Label KEYS ride through the memo (t() resolves at render time so a
		// language switch relabels without a data change); the literal union
		// keeps the t() key-typing intact.
		const nextSections: Array<{
			key: string;
			labelKey: "settings.favoriteModels" | "settings.recentModels" | null;
			label: string;
			rows: WireModel[];
		}> = [];
		if (favRows.length > 0)
			nextSections.push({ key: "fav", labelKey: "settings.favoriteModels", label: "", rows: favRows });
		if (recentRows.length > 0)
			nextSections.push({ key: "settings.recent", labelKey: "settings.recentModels", label: "", rows: recentRows });
		for (const { provider, rows } of providerSections) {
			nextSections.push({ key: `provider:${provider}`, labelKey: null, label: provider, rows });
		}
		const nextFlat = nextSections.flatMap(s => (!isSectionOpen(s.key) ? [] : s.rows));
		const kbdIndexByKey = new Map<string, number>();
		nextFlat.forEach((m, i) => kbdIndexByKey.set(`${m.provider}/${m.id}`, i));
		return {
			sections: nextSections,
			flatRows: nextFlat,
			kbdIndexOf: (m: WireModel): number => kbdIndexByKey.get(`${m.provider}/${m.id}`) ?? -1,
			// Exposed for the row renderers (fav star state) and the drag/items
			// wiring (favKeyOf keys) plus the empty-state check.
			isFav,
			favKeyOf,
			favRows,
			filtered,
		};
	}, [models, query, favs, recents, secClosed, filter, isSectionOpen]);
	// Per-section row cap for the current budget. Only provider sections spend
	// the budget; favorites/recents render in full (see the constants above).
	//
	// A CLOSED section still gets its rows mounted. Zeroing its cap here unmounted
	// the content in the same render that started the fold, so `Reveal` had
	// nothing left to measure: `scrollHeight` read 0 before and after and the
	// height transition ran 0 → 0, which is why the fold snapped instead of
	// easing. Visibility belongs to `Reveal`; the budget only decides how many
	// rows a section mounts.
	const { rowCaps } = useMemo(() => {
		let remaining = rowBudget;
		const caps = new Map<string, number>();
		for (const sec of sections) {
			if (sec.key === "fav" || sec.key === "settings.recent") {
				caps.set(sec.key, sec.rows.length);
				continue;
			}
			const shown = Math.min(sec.rows.length, Math.max(0, remaining));
			caps.set(sec.key, shown);
			remaining -= shown;
		}
		return { rowCaps: caps };
	}, [sections, rowBudget]);
	const searching = query.trim().length > 0;
	// Favorite grip-drag (openchamber parity, @dnd-kit — same library every
	// openchamber drag site uses): drag from a small grip handle; the
	// PointerSensor 8px activation threshold keeps clicks from starting a
	// drag. Disabled while searching (openchamber keeps its sensors off over
	// a filtered set) and when there is nothing to swap against.
	const favDragEnabled = !searching && favRows.length > 1;
	const favSensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 8 } }));
	const onFavDragEnd = useCallback((e: DragEndEvent): void => {
		const from = String(e.active.id);
		const over = e.over;
		if (!over || from === String(over.id)) return;
		moveFavModel(from, String(over.id));
	}, []);
	const [kbd, setKbd] = useState(-1);
	// Latest select() without re-creating onMenuKeyDown every render (select
	// is declared below; the callback body resolves it at call time).
	const selectRef = useRef<(m: WireModel) => void>(() => {});
	// Hover-vs-keyboard split (openchamber handleMouseActivity parity, made
	// cheap): the POINTER highlight is pure CSS `:hover` — per-row mousemove
	// never sets highlight state. That was the open lag: every row crossing
	// re-rendered this whole multi-hundred-row list. ↑↓ OWNS the highlight
	// instead: while it does, the list carries data-kbd-nav (CSS suppresses
	// row :hover so a cursor parked over the list can't paint a second wash),
	// and the FIRST real pointer move yields ownership back (kbd → -1, one
	// render). Scroll-fueled mousemove at a stationary cursor (same
	// clientX/clientY while rows slide underneath) still can't steal the
	// highlight — the moved guard below (openchamber order).
	const [kbdOwner, setKbdOwner] = useState(false);
	const lastMouseRef = useRef<{ x: number; y: number } | null>(null);
	const onRowMouseMove = useCallback((e: React.MouseEvent): void => {
		const next = { x: e.clientX, y: e.clientY };
		const prev = lastMouseRef.current;
		const moved = !prev || prev.x !== next.x || prev.y !== next.y;
		// Track the position unconditionally — the moved guard decides
		// whether THIS event may take the highlight back (openchamber order).
		lastMouseRef.current = next;
		if (!moved) return;
		// Both setState calls bail out (same value) while the keyboard does
		// NOT own the highlight, so cruising the list costs zero renders.
		setKbd(-1);
		setKbdOwner(false);
	}, []);
	// Keep the keyboard-highlighted row in view: the
	// roving highlight scrolls with ↑↓ instead of running off-list.
	useEffect(() => {
		if (kbd < 0) return;
		const el = listRef.current?.querySelector<HTMLElement>(`[data-kbd-idx="${kbd}"]`);
		el?.scrollIntoView({ block: "nearest" });
	}, [kbd]);
	// Pre-highlight the first visible row on open and after every search
	// keystroke (openchamber selectionStore.set(0) parity — Enter without
	// ↑↓ picks the top row). An inline list is never "opened" — it is the
	// list — so it carries the same resting highlight. Closing clears the
	// highlight AND the mouse tracking so the next open starts fresh.
	useEffect(() => {
		setKbd(open || inline ? 0 : -1);
		if (!open && !inline) {
			lastMouseRef.current = null;
		}
	}, [open, inline, query]);
	const onMenuKeyDown = useCallback(
		(e: React.KeyboardEvent): void => {
			// An inline list lives inside a disclosure: Escape folds it back to
			// the row that opened it (the owner restores focus there).
			if (e.key === "Escape" && inline && onDismiss) {
				e.preventDefault();
				onDismiss();
				return;
			}
			if (e.key === "ArrowDown" || e.key === "ArrowUp") {
				e.preventDefault();
				if (flatRows.length === 0) return;
				// Keyboard takes ownership: subsequent scroll-driven mousemoves
				// must not steal the highlight back (openchamber moveSelection).
				setKbdOwner(true);
				lastMouseRef.current = null;
				setKbd(prev => {
					const delta = e.key === "ArrowDown" ? 1 : -1;
					// From the resting -1 (pointer yielded the highlight):
					// ↑ enters at the last row, ↓ at the first — the same
					// endpoints a wrap from index 0/len-1 would give.
					if (prev < 0) return delta > 0 ? 0 : flatRows.length - 1;
					return (prev + delta + flatRows.length) % flatRows.length;
				});
			} else if (e.key === "Enter") {
				const row = flatRows[kbd];
				if (row) {
					e.preventDefault();
					selectRef.current(row);
				}
			}
		},
		[flatRows, kbd, inline, onDismiss],
	);

	const select = useCallback(
		(m: WireModel): void => {
			// Generation endpoints can't be the session model — the row is disabled,
			// but guard here too (Enter/Space keys, future callers).
			if (isGenerationModel(m)) {
				tapFeedback(1);
				return;
			}
			// The clicked row IS the model — never re-resolve by bare id: two
			// providers serve the same id (opencode-go vs b-ai
			// deepseek-v4-flash-vision-exp) and a bare-id find would pick the
			// first favorite-ranked one, silently switching providers.
			const selected = m;
			tapFeedback(1);
			const pick = modelRef(selected.provider, selected.id);
			// Clicking the CURRENT model again is the close gesture (opencode
			// parity): the pick is already made, so this click only folds the
			// list. Picking a DIFFERENT model keeps the list open — the menu
			// also carries the thinking ladder, and folding on every pick made
			// "switch model, then adjust its level" a reopen-the-menu errand.
			// A session-less preselect still reports the pick so the parent
			// applies the row it seeded (first-listed fallback included).
			if (pick === modelId) {
				setOpen(false);
				if (inline) onDismiss?.();
				if (!sessionId) onSelect?.(pick);
				return;
			}
			// Lock the seeding chain: a real pick always wins from now on.
			userPicked.current = true;
			pushRecentModel(selected.id, selected.provider);
			// Selection state is the provider/id composite: two providers serving
			// the same bare id (opencode-go vs opencode-zen both offer
			// deepseek-v4-flash) must highlight only the picked row. The label
			// moves BEFORE the write (the pick must feel instant) and is rolled
			// back only if THIS write is refused — a later successful pick keeps
			// its own selection.
			const previous = modelId;
			setModelId(pick);
			if (sessionId) {
				// Notify AFTER the daemon switched the model — consumers re-fetch
				// per-model state (thinkingInfo ceiling/ladder) and would race the
				// in-flight setModel and read the OLD model's data. The provider
				// rides along so the daemon resolves the exact model, not the first
				// provider that happens to serve the same id.
				void setSessionModel(rpc, {
					sessionId,
					model: { id: selected.id, provider: selected.provider },
				})
					.then(() => onSelect?.(pick))
					.catch((err: unknown) => {
						// The daemon kept the old model: put the label back and say
						// why. Only our own optimistic label is undone — a later pick
						// that already succeeded keeps its selection. The agent tab
						// owns the message there; without one, the toast reports it.
						userPicked.current = false;
						setModelId(current => (current === pick ? previous : current));
						if (onSwitchError) onSwitchError(err);
						else reportRequestFailure(t("settings.switchModel"), err);
					});
			} else {
				onSelect?.(pick);
			}
		},
		[sessionId, onSelect, onSwitchError, modelId, inline, onDismiss],
	);
	// Published for onMenuKeyDown (declared above): Enter resolves the
	// highlighted row through the latest select.
	selectRef.current = select;

	const menu = (
		<div
			className={`gui-model-menu${inline ? " gui-model-menu--inline" : ""}`}
			/* Keep popup `.gui-model-menu` overflow visible so `useFloatingMenu`'s
			 * `menuRoom()` does not treat the model card itself as a horizontal
			 * clipping boundary and clamp the nested `Agent >` flyout back on top
			 * of its parent card (`.gui-menu-popup` + `.gui-model-list` already own
			 * clipping). */
			style={inline ? undefined : { overflow: "visible" }}
			onKeyDown={onMenuKeyDown}
		>
			<div className="gui-model-menu-top">
				<div className="gui-model-menu-search">
					<Icon name="search" className="h-3.5 w-3.5 flex-shrink-0 text-[var(--color-text-faint)]" />
					<input
						ref={searchRef}
						value={query}
						onChange={e => setQuery(e.target.value)}
						placeholder={t("settings.searchModels")}
						className="gui-model-menu-input"
						aria-label={t("settings.searchModels")}
						/* The popup focuses on open so ↑↓/Enter navigation works
						 * without a pointing-device detour. An inline list is focused
						 * by the disclosure that reveals it (`active`). */
						autoFocus={!inline}
					/>
				</div>
				{onAddProvider && (
					<button
						type="button"
						className="gui-model-add-btn"
						title={t("settings.addProvider")}
						aria-label={t("settings.addProvider")}
						onMouseEnter={() => setAddProviderHovered(true)}
						onMouseLeave={() => setAddProviderHovered(false)}
						onFocus={() => setAddProviderHovered(true)}
						onBlur={() => setAddProviderHovered(false)}
						onClick={onAddProvider}
					>
						<MorphIcon
							icon={addProviderHovered ? CirclePlusIconData : PlusIconData}
							size={14}
							spring="snappy"
							reducedMotion="user"
						/>
					</button>
				)}
			</div>
			{orchestrator &&
				(() => {
					const isLocalAcp = current?.provider === "local" || Boolean(modelId?.startsWith("local/"));
					const disabledReason =
						orchestrator.disabledReason ?? (isLocalAcp ? t("settings.orchestratorLocalAcpDisabled") : null);
					const isDisabled = Boolean(disabledReason);
					const isOn = !isDisabled && orchestrator.armed;
					const plannerName = current?.name || label || t("settings.orchestratorCurrentModel");
					const rawTarget = (orchestrator.targetLabel || executorRoleModel || "").trim();
					const hasConcreteExec = Boolean(rawTarget && rawTarget !== "@executor" && rawTarget !== "@smol");
					const execDisplay = hasConcreteExec
						? executorFallbackFromSmol
							? t("settings.orchestratorFallbackSmol", { chip: executorRoleChip, target: rawTarget })
							: `${executorRoleChip} · ${rawTarget}`
						: executorRoleChip;
					const routeTitle = isDisabled
						? disabledReason!
						: t("settings.orchestratorRouteTitle", { planner: plannerName, executor: execDisplay });
					return (
						<div
							className={`gui-model-menu-orchestrator${isOn ? " gui-model-menu-orchestrator--on" : ""}${isDisabled ? " gui-model-menu-orchestrator--disabled" : ""}`}
							data-orchestrator-toggle=""
							aria-disabled={isDisabled || undefined}
							title={routeTitle}
							onClick={() => {
								if (isDisabled) return;
								tapFeedback(1);
								orchestrator.onToggle(!orchestrator.armed);
							}}
						>
							<div className="gui-model-menu-orchestrator-info">
								<div className="gui-model-menu-orchestrator-title">
									<Icon name="git-branch" className="gui-model-menu-orchestrator-icon h-3.5 w-3.5" />
									<span>{t("settings.orchestratorMode")}</span>
									{isOn && (
										<span className="gui-model-menu-orchestrator-pill">
											<span className="gui-model-menu-orchestrator-dot" aria-hidden="true" />
											<span>{t("settings.orchestratorOn")}</span>
										</span>
									)}
								</div>
								{isDisabled ? (
									<div className="gui-model-menu-orchestrator-route gui-model-menu-orchestrator-route--muted">
										{disabledReason}
									</div>
								) : (
									<div className="gui-model-menu-orchestrator-route" title={routeTitle}>
										<span className="gui-model-menu-orchestrator-node">
											<span className="gui-model-menu-orchestrator-tag">
												{t("settings.orchestratorPlan")}
											</span>
											<span className="gui-model-menu-orchestrator-model">{plannerName}</span>
										</span>
										<span className="gui-model-menu-orchestrator-arrow" aria-hidden="true">
											→
										</span>
										<span className="gui-model-menu-orchestrator-node">
											<span className="gui-model-menu-orchestrator-tag">
												{t("settings.orchestratorExecute")}
											</span>
											<code className="gui-model-menu-orchestrator-role">{executorRoleChip}</code>
											{hasConcreteExec ? (
												<span className="gui-model-menu-orchestrator-model">· {rawTarget}</span>
											) : null}
										</span>
									</div>
								)}
							</div>
							<Switch
								size="sm"
								checked={isOn}
								disabled={isDisabled}
								ariaLabel={t("settings.orchestratorMode")}
								stopPropagation
								onChange={next => {
									if (isDisabled) return;
									tapFeedback(1);
									orchestrator.onToggle(next);
								}}
							/>
						</div>
					);
				})()}
			{railTip &&
				createPortal(
					<span
						role="tooltip"
						className="gui-model-rail-tip gui-model-rail-tip--on"
						data-flip={railTip.flip ? "" : undefined}
						style={{ left: railTip.left, top: railTip.top }}
					>
						{railTip.text}
					</span>,
					document.getElementById("root") ?? document.body,
				)}
			<div className="gui-model-body">
				{!inline && (
					<div
						className="gui-model-rail gui-fade-scroll"
						role="listbox"
						aria-label={t("settings.modelFilter")}
						ref={setRail}
						onKeyDown={onRailKeyDown}
						onScroll={onRailScroll}
					>
						{/* One thumb for the whole rail: it slides to the active row so
						 * the selection reads as a position, not a fresh highlight. */}
						<span className="gui-slide-thumb gui-model-rail-thumb" ref={thumbRef} aria-hidden="true" />
						<button
							type="button"
							role="option"
							aria-selected={filter === "all"}
							aria-label={t("settings.allModels")}
							data-rail-key="all"
							data-rail-active={filter === "all" ? "" : undefined}
							data-thumb-active={filter === "all" ? "" : undefined}
							className={`gui-model-rail-item${filter === "all" ? " gui-model-rail-item--on" : ""}`}
							onPointerEnter={e => showRailTip(e.currentTarget, false)}
							onPointerLeave={hideRailTip}
							onFocus={e => {
								if (e.currentTarget.matches(":focus-visible")) showRailTip(e.currentTarget, true);
							}}
							onBlur={hideRailTip}
							onClick={() => {
								tapFeedback(1);
								switchFilter("all");
							}}
						>
							<Icon name="apps-2-ai" className="h-4 w-4" />
						</button>
						<button
							type="button"
							role="option"
							aria-selected={filter === "fav"}
							aria-label={t("settings.favoriteModels")}
							data-rail-key="fav"
							data-rail-active={filter === "fav" ? "" : undefined}
							data-thumb-active={filter === "fav" ? "" : undefined}
							className={`gui-model-rail-item${filter === "fav" ? " gui-model-rail-item--on" : ""}`}
							onPointerEnter={e => showRailTip(e.currentTarget, false)}
							onPointerLeave={hideRailTip}
							onFocus={e => {
								if (e.currentTarget.matches(":focus-visible")) showRailTip(e.currentTarget, true);
							}}
							onBlur={hideRailTip}
							onClick={() => {
								tapFeedback(1);
								switchFilter("fav");
							}}
						>
							<Icon name="star" className="h-4 w-4" />
						</button>
						<span className="gui-model-rail-sep" role="separator" aria-hidden="true" />
						{providers.map(group => {
							const on = filter === group.provider;
							return (
								<button
									key={group.provider}
									type="button"
									role="option"
									aria-selected={on}
									aria-label={group.provider}
									data-rail-key={group.provider}
									data-rail-active={on ? "" : undefined}
									data-thumb-active={on ? "" : undefined}
									className={`gui-model-rail-item${on ? " gui-model-rail-item--on" : ""}`}
									onPointerEnter={e => showRailTip(e.currentTarget, false)}
									onPointerLeave={hideRailTip}
									onFocus={e => {
										if (e.currentTarget.matches(":focus-visible")) showRailTip(e.currentTarget, true);
									}}
									onBlur={hideRailTip}
									onClick={() => {
										tapFeedback(1);
										switchFilter(group.provider);
									}}
								>
									<ModelBrandIcon provider={group.provider} modelId={group.sampleId} size={16} />
								</button>
							);
						})}
					</div>
				)}
				<div
					className="gui-model-list gui-fade-scroll"
					ref={setList}
					data-kbd-nav={kbdOwner || undefined}
					onScroll={onListScroll}
				>
					{/* "settings.notSelected" clearing row (openchamber includeNotSelected
					 * parity): lives OUTSIDE the ↑↓/Enter flat list, exactly like
					 * the reference — it's an action, not a model row. */}
					{allowNone && (
						<>
							<button
								type="button"
								className="gui-model-none"
								onClick={() => {
									tapFeedback(1);
									userPicked.current = true;
									setModelId("");
									setOpen(false);
									onSelect?.(null);
								}}
							>
								<Icon name="close" className="h-3.5 w-3.5" />
								<span>{t("settings.notSelected")}</span>
								{!current && <Icon name="check" className="h-3.5 w-3.5" />}
							</button>
							<div className="gui-model-sep" aria-hidden="true" />
						</>
					)}
					{filtered.length === 0 && (
						<div className="gui-model-empty">
							{filter === "fav" && !searching ? t("settings.noFavoriteModels") : t("settings.noMatchingModels")}
						</div>
					)}
					{sections.map(sec => {
						const closed = !isSectionOpen(sec.key);
						// Favorites and recents always carry a header (they are shortcut
						// groups). A provider header repeats the rail selection, so it
						// normally only exists in the all-models list — EXCEPT when that
						// provider is folded: the header is the only way back open, and
						// filtering TO a collapsed provider used to render an empty list
						// with no control to unfold it.
						const showHead = sec.labelKey !== null || filter === "all" || (filter === sec.label && closed);
						const visibleRows = sec.rows.slice(0, rowCaps.get(sec.key) ?? 0);
						// A shortcut section (favorites, recents) mixes providers, so the row
						// has to say which one serves the model: two providers can ship the
						// same name AND the same brand mark (agnes / agnes-global), and the
						// mark alone cannot tell them apart. A provider group already says
						// it in its header (or in the rail), so those rows stay one line.
						const showProvider = sec.labelKey !== null;
						return (
							<div key={sec.key} className="gui-model-sec">
								{showHead && (
									<button
										type="button"
										className="gui-model-sec-head"
										aria-expanded={!closed}
										onClick={() => setSecClosed(prev => ({ ...prev, [sec.key]: !closed }))}
									>
										<Icon
											name="arrow-down-s"
											className={`h-3 w-3 transition-transform${closed ? " -rotate-90" : ""}`}
										/>
										<span>{sec.labelKey ? t(sec.labelKey) : sec.label}</span>
										<span className="gui-model-sec-count">{sec.rows.length}</span>
									</button>
								)}
								{/* Standard height-collapse (§3 motion): the section body
								 * eases instead of snapping — matches every other fold.
								 * Favorite rows are sortable (@dnd-kit, openchamber
								 * parity) — DndContext lives at the section level so the
								 * sensors only cover favorites. */}
								<Reveal open={!closed}>
									{favDragEnabled && sec.key === "fav" ? (
										<DndContext
											sensors={favSensors}
											collisionDetection={closestCenter}
											onDragEnd={onFavDragEnd}
										>
											<SortableContext
												items={visibleRows.map(m => favKeyOf(m))}
												strategy={verticalListSortingStrategy}
											>
												{visibleRows.map(m => (
													<SortableModelRow
														key={`${m.provider}/${m.id}`}
														m={m}
														fav={isFav(m)}
														sortable
														showProvider={showProvider}
														modelId={modelId}
														defaultRoleModel={defaultRoleModel}
														allowSetDefault={allowSetDefault}
														kbdIndex={kbdIndexOf(m)}
														highlighted={kbdIndexOf(m) >= 0 && kbdIndexOf(m) === kbd}
														onRowMouseMove={onRowMouseMove}
														onSelectRow={select}
														onToggleFav={toggleFavModel}
														onSetDefault={setAsDefault}
													/>
												))}
											</SortableContext>
										</DndContext>
									) : (
										visibleRows.map((m, rowIndex) => (
											<ModelRow
												key={rowIndex}
												m={m}
												fav={isFav(m)}
												showProvider={showProvider}
												modelId={modelId}
												defaultRoleModel={defaultRoleModel}
												allowSetDefault={allowSetDefault}
												kbdIndex={kbdIndexOf(m)}
												highlighted={kbdIndexOf(m) >= 0 && kbdIndexOf(m) === kbd}
												onRowMouseMove={onRowMouseMove}
												onSelectRow={select}
												onToggleFav={toggleFavModel}
												onSetDefault={setAsDefault}
											/>
										))
									)}
								</Reveal>
							</div>
						);
					})}
				</div>
			</div>
			{/* The ladder closes the menu: the rows choose WHAT runs, this chooses
			 * how hard. It sits before the keybind hint so the hint still owns
			 * the bottom edge, and it keeps its own row so the list's budget
			 * never eats it. Guarded on the ladder itself: an empty block would
			 * paint a separator over nothing (and hold the taller menu open). */}
			{thinking && (thinking.efforts?.length ?? 0) > 0 && (
				<div className="gui-model-menu-think">
					<ThinkingSection
						value={thinking.value}
						resolved={thinking.resolved ?? null}
						efforts={thinking.efforts}
						ceiling={thinking.ceiling ?? null}
						modelHint={currentModelId ?? presetId ?? null}
						onCommit={level => thinking.onCommit?.(level)}
					/>
				</div>
			)}
			{agentPicker && !inline && (
				<div
					className="gui-model-menu-agent"
					onMouseEnter={() => {
						if (agentPicker.disabledReason) return;
						clearAgentSubTimer();
						agentFocusOnOpenRef.current = false;
						setAgentSubOpen(true);
					}}
					onMouseLeave={scheduleCloseAgentSub}
				>
					<button
						type="button"
						ref={setAgentTriggerNode}
						data-agent-picker-trigger=""
						aria-haspopup="menu"
						aria-expanded={agentSubOpen}
						aria-disabled={Boolean(agentPicker.disabledReason) || undefined}
						title={agentPicker.disabledReason ?? activeAgentTooltip}
						className={`gui-view-opt gui-model-menu-agent-btn w-full${agentSubOpen ? " gui-view-opt--active" : ""}`}
						style={{
							opacity: agentPicker.disabledReason ? 0.58 : undefined,
							cursor: agentPicker.disabledReason ? "not-allowed" : "pointer",
						}}
						onClick={() => {
							if (agentPicker.disabledReason) return;
							tapFeedback(1);
							clearAgentSubTimer();
							agentFocusOnOpenRef.current = false;
							setAgentSubOpen(v => !v);
						}}
						onKeyDown={e => {
							if (agentPicker.disabledReason) return;
							if (e.key === "ArrowRight" || e.key === "Enter" || e.key === " ") {
								e.preventDefault();
								e.stopPropagation();
								clearAgentSubTimer();
								agentFocusOnOpenRef.current = true;
								setAgentSubOpen(true);
							} else if (e.key === "ArrowLeft" && agentSubOpen) {
								e.preventDefault();
								e.stopPropagation();
								setAgentSubOpen(false);
							}
						}}
					>
						<Icon name="ai-agent" className="h-3.5 w-3.5 flex-shrink-0" />
						<span className="min-w-0 flex-1 truncate text-left">{t("composer.agentSection")}</span>
						<span
							className="max-w-[130px] truncate text-[11px] text-[var(--color-text-muted)]"
							data-agent-picker-current=""
						>
							{activeAgentLabel}
						</span>
						<Icon name="arrow-right-s" className="h-3.5 w-3.5 flex-shrink-0 opacity-70" />
					</button>
					{renderAgentSubmenu(
						<AgentPresetMenuList
							value={agentPicker.value}
							options={resolvedAgentOptions}
							focusOnOpen={agentFocusOnOpenRef.current}
							onMouseEnter={clearAgentSubTimer}
							onMouseLeave={scheduleCloseAgentSub}
							onSelect={(nextId, option) => {
								tapFeedback(1);
								clearAgentSubTimer();
								setAgentSubOpen(false);
								setOpen(false);
								agentPicker.onSelect(nextId, option);
							}}
							onClose={() => {
								clearAgentSubTimer();
								setAgentSubOpen(false);
								agentTriggerElRef.current?.focus();
							}}
						/>,
					)}
				</div>
			)}
			<div className="gui-model-menu-foot">{t("settings.modelMenuHint")}</div>
		</div>
	);

	return (
		<div
			className={inline ? "gui-model gui-model--inline" : capsule ? "gui-model-capsule-seg" : "gui-model"}
			ref={inline || capsule ? undefined : anchorRef}
		>
			{!inline && (
				<button
					type="button"
					className={capsule ? "gui-model-capsule-seg-btn" : "gui-model-btn"}
					ref={capsule ? anchorRef : undefined}
					onClick={() => setOpen(v => !v)}
					title={current ? `${current.provider}/${current.id} · ${current.name}` : emptyLabel}
					aria-label={t("settings.selectModel")}
				>
					{current ? (
						<ModelBrandIcon provider={current.provider} modelId={current.id} size={14} />
					) : (
						<Icon name="ai-agent" className={`h-3.5 w-3.5${allowNone ? " opacity-60" : ""}`} />
					)}
					<span
						className={`gui-model-capsule-seg-text truncate${!current && allowNone ? " text-[var(--color-text-faint)]" : ""}`}
						style={{ maxWidth: maxLabelWidth }}
					>
						{label}
					</span>
					{trailing}
					{!capsule && <Icon name="arrow-down-s" className="h-3 w-3 opacity-60" />}
				</button>
			)}
			{inline ? menu : renderMenu(menu)}
		</div>
	);
}

interface ModelRowProps {
	m: WireModel;
	fav: boolean;
	sortable?: boolean;
	/** Draw the provider as a muted second line (shortcut sections only). */
	showProvider?: boolean;
	modelId?: string | null;
	defaultRoleModel?: string | null;
	allowSetDefault?: boolean;
	kbdIndex: number;
	highlighted: boolean;
	onRowMouseMove(e: React.MouseEvent): void;
	onSelectRow(m: WireModel): void;
	onToggleFav(id: string, provider: string): void;
	onSetDefault(id: string, provider: string): void;
}

/** Favorite row with @dnd-kit sortable wiring: the
 *  transform animates the row as it is dragged, and the grip is the sole
 *  drag activator so the row's own click/star/default buttons stay
 *  clickable. */
function SortableModelRow(props: ModelRowProps): ReactNode {
	const { m } = props;
	const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({
		id: `${m.provider}/${m.id}`,
	});
	return (
		<ModelRow
			{...props}
			rowRef={setNodeRef}
			rowStyle={transform ? { transform: CSS.Transform.toString(transform), transition } : undefined}
			dragging={isDragging}
			gripRef={setActivatorNodeRef}
			gripProps={{ ...attributes, ...listeners }}
		/>
	);
}

// memo'd so a keyboard ↑↓ only re-renders the two rows whose --kbd state
// changed (the highlight owner moved), not the whole multi-hundred-row
// list — with the CSS :hover handoff above this is what keeps the menu
// click-snappy on big catalogs.
const ModelRow = memo(function ModelRow({
	m,
	fav,
	sortable,
	showProvider,
	modelId,
	defaultRoleModel,
	allowSetDefault,
	kbdIndex,
	highlighted,
	onRowMouseMove,
	onSelectRow,
	onToggleFav,
	onSetDefault,
	rowRef,
	rowStyle,
	dragging,
	gripRef,
	gripProps,
}: ModelRowProps & {
	rowRef?(el: HTMLElement | null): void;
	rowStyle?: React.CSSProperties;
	dragging?: boolean;
	gripRef?(el: HTMLElement | null): void;
	gripProps?: Record<string, unknown>;
}): ReactNode {
	const isDefault = `${m.provider}/${m.id}` === defaultRoleModel || m.id === defaultRoleModel;
	const genModel = isGenerationModel(m);
	const capTitle = [
		m.text !== false ? t("general.textInput") : null,
		m.vision ? t("general.imageUnderstanding") : null,
		m.video ? t("general.videoUnderstanding") : null,
		m.imageGen ? t("general.imageGeneration") : null,
		m.videoGen ? t("general.videoGeneration") : null,
		m.reasoning ? t("general.reasoning") : null,
	]
		.filter((rowLabel): rowLabel is string => rowLabel !== null)
		.join(" · ");
	const genNote = genModel
		? m.imageGen
			? t("general.imageGenerationModelUse")
			: t("general.videoGenerationModelUse")
		: undefined;
	// One line per model: brand mark, name, capability icons, context size, then
	// the pin/star/check cluster. The provider reads as its brand mark here and
	// as the active rail row, so the line spends its width on the NAME instead
	// of a chip that repeats the section it sits under.
	const ctx = formatContextWindow(m.contextWindow);
	const selected = `${m.provider}/${m.id}` === modelId;
	return (
		// Row is a div (role=button) so the favorite star can be a real
		// <button> inside it — nested buttons are invalid HTML.
		<div
			ref={rowRef}
			role="button"
			tabIndex={genModel ? -1 : 0}
			aria-disabled={genModel || undefined}
			title={genNote}
			data-kbd-idx={kbdIndex}
			data-provider={m.provider}
			style={rowStyle}
			className={`gui-model-opt${selected ? " gui-model-opt--active" : ""}${genModel ? " gui-model-opt--gen" : ""}${highlighted ? " gui-model-opt--kbd" : ""}${dragging ? " gui-model-opt--dragging" : ""}`}
			onClick={() => onSelectRow(m)}
			onMouseMove={onRowMouseMove}
			onKeyDown={e => {
				if (e.key === "Enter" || e.key === " ") {
					e.preventDefault();
					onSelectRow(m);
				}
			}}
		>
			{sortable && (
				<button
					type="button"
					ref={gripRef}
					className="gui-model-grip"
					title={t("settings.dragReorderFavorites")}
					aria-label={t("settings.dragReorderFavorites")}
					onClick={e => e.stopPropagation()}
					{...(gripProps as Record<string, never>)}
				>
					<Icon name="draggable" className="h-3.5 w-3.5" />
				</button>
			)}
			{/* The provider IS the row's identity: its brand mark opens the line,
			 * the same way the rail and the capsule read. */}
			<ModelBrandIcon provider={m.provider} modelId={m.id} size={16} />
			<span className="gui-model-opt-text">
				<span className="gui-model-opt-name">{m.name || m.id}</span>
				{showProvider && <span className="gui-model-opt-provider">{m.provider}</span>}
			</span>
			<span className="gui-model-cap" title={capTitle || undefined} aria-label={capTitle || undefined}>
				{/* No "text input" glyph: every chat model has it, so it painted a mark on
				 * every row and said nothing. The capability strip only shows what is
				 * NOT the default — image, video, generation, reasoning. */}
				{m.vision && <Icon name="file-image" className="h-3 w-3" />}
				{m.video && <Icon name="file-video" className="h-3 w-3" />}
				{m.imageGen && <Icon name="palette" className="h-3 w-3" />}
				{m.videoGen && <Icon name="record-circle" className="h-3 w-3" />}
				{m.reasoning && <Icon name="brain-ai-3" className="h-3 w-3" />}
			</span>
			{ctx && <span className="gui-model-ctx">{ctx}</span>}
			<span className="gui-model-opt-actions">
				<button
					type="button"
					className={`gui-model-fav${fav ? " gui-model-fav--on" : ""}`}
					title={fav ? t("settings.unfavoriteModel") : t("settings.favoriteModel")}
					aria-label={fav ? t("settings.unfavoriteModel") : t("settings.favoriteModel")}
					onClick={e => {
						e.stopPropagation();
						onToggleFav(m.id, m.provider);
					}}
				>
					<Icon name={fav ? "star-fill" : "star"} className="h-3.5 w-3.5" />
				</button>
				{allowSetDefault && (
					<button
						type="button"
						className={`gui-model-fav${isDefault ? " gui-model-fav--on" : ""}`}
						title={isDefault ? t("settings.defaultModel") : t("settings.setDefaultModel")}
						aria-label={isDefault ? t("settings.defaultModel") : t("settings.setDefaultModel")}
						onClick={e => {
							e.stopPropagation();
							onSetDefault(m.id, m.provider);
						}}
					>
						<Icon name={isDefault ? "target-fill" : "target"} className="h-3.5 w-3.5" />
					</button>
				)}
				{selected && <Icon name="check" className="h-3.5 w-3.5 flex-shrink-0" />}
			</span>
		</div>
	);
});
