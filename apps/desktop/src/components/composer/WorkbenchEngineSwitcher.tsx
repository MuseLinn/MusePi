/**
 * Workbench ACP & third-party runtime switcher.
 *
 * Lives right beside the Workbench composer's model/thinking slot so a user
 * can switch any Workbench session between MusePi Native and any detected or
 * custom ACP / Codex / Claude runtime (including named-account profiles) via
 * `session.getEngine` / `session.setEngine`.
 *
 * Also exports the shared `LocalAgentProbeResult` / `LocalAgentCapabilities`
 * contracts and `ProbeResultStrip` readout reused by Local Agents settings and
 * Bot ACP settings parity so all three surfaces speak one wire shape.
 */
import type { RpcClient } from "@musepi/client-core";
import { t } from "@musepi/client-core";
import { pushActionToast } from "@musepi/client-core/src/lib/action-toast";
import { BotEngineBadge } from "@musepi/client-ui-agents/src/client/bot-engine-badge";
import { localEngineRouteParts, openLocalAgentSettings } from "@musepi/client-ui-agents/src/client/model-picker";
import { useFloatingMenu } from "@musepi/client-ui-primitives";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import "../../styles/gui-acp-switcher.css";

export type LocalAgentKind = "acp" | "codex" | "claude";

export interface LocalAgentCapabilities {
	streaming: boolean;
	tools: boolean;
	mcp: boolean;
	models: boolean;
	modes: boolean;
	effort: boolean;
	loadSession?: boolean;
	mcpHttp?: boolean;
	mcpSse?: boolean;
	promptImage?: boolean;
	promptAudio?: boolean;
	embeddedContext?: boolean;
	raw?: Record<string, unknown>;
}

export interface LocalAgentProbeResult {
	ok: boolean;
	engineId: string;
	profileId?: string;
	kind: LocalAgentKind;
	protocolVersion?: number | string;
	agentInfo?: { name?: string; title?: string; version?: string } | null;
	capabilities?: LocalAgentCapabilities;
	models?: Array<{ id: string; label: string }>;
	modes?: Array<{ id: string; label: string; description?: string }>;
	efforts?: string[];
	latencyMs: number;
	error?: string;
}

export interface SessionLocalAgentInfo {
	route: string;
	engineId: string;
	bindingId: string;
	name: string;
	kind: LocalAgentKind;
	driver: "acp" | "native";
	profileId?: string;
	profileName?: string;
	modelId?: string;
	effort?: string;
	capabilities: {
		streaming: boolean;
		tools: boolean;
		mcp: boolean;
		models: boolean;
		modes: boolean;
		effort: boolean;
	};
	currentModelId?: string;
	currentModeId?: string;
	availableModels?: Array<{ id: string; label: string }>;
	availableModes?: Array<{ id: string; label: string; description?: string }>;
	effortLevels?: string[];
	connected: boolean;
}

export interface SessionEngineResponse {
	ok: true;
	sessionId: string;
	engine: "native" | string;
	localAgent: SessionLocalAgentInfo | null;
	persisted?: boolean;
}

interface SwitcherEngineRow {
	id: string;
	name: string;
	kind: string;
	command?: string;
	version?: string;
	detected: boolean;
	signedIn: boolean | null;
	drivable: boolean;
	driver?: string;
	custom?: boolean;
	profileId?: string;
	profileName?: string;
	accountLabel?: string;
	models?: Array<string | { id: string; label?: string }>;
}

interface RawEngineRow {
	id: string;
	name: string;
	kind: string;
	command?: string;
	version?: string;
	detected?: boolean;
	signedIn?: boolean | null;
	loginState?: boolean | null;
	drivable?: boolean;
	driver?: string;
	custom?: boolean;
	profileId?: string;
	profileName?: string;
	accountLabel?: string;
	models?: Array<string | { id: string; label?: string }>;
}

function normalizeEngineRow(row: RawEngineRow): SwitcherEngineRow {
	const detected = row.detected ?? Boolean(row.command);
	const signedIn = row.signedIn !== undefined ? row.signedIn : (row.loginState ?? null);
	const drivable =
		row.drivable ?? (row.driver !== "none" && (row.kind === "acp" || row.kind === "codex" || row.kind === "claude"));
	return {
		id: row.id,
		name: row.name,
		kind: row.kind,
		command: row.command,
		version: row.version,
		detected,
		signedIn,
		drivable,
		driver: row.driver,
		custom: row.custom,
		profileId: row.profileId,
		profileName: row.profileName,
		accountLabel: row.accountLabel,
		models: row.models,
	};
}

export function runtimeKindLabel(kind: string): string {
	if (kind === "codex") return t("agents.workbenchEngineKindCodex");
	if (kind === "claude") return t("agents.workbenchEngineKindClaude");
	return t("agents.workbenchEngineKindAcp");
}

export function inferCapabilitiesForRow(row: Pick<SwitcherEngineRow, "kind" | "models">): {
	tools: boolean;
	mcp: boolean;
	models: boolean;
	streaming: boolean;
} {
	const isAcp = row.kind === "acp";
	return {
		tools: true,
		mcp: isAcp,
		models: (row.models?.length ?? 0) > 0 || isAcp || row.kind === "codex" || row.kind === "claude",
		streaming: true,
	};
}

function unavailableReasonFor(row: SwitcherEngineRow): string | null {
	if (!row.detected) return t("agents.workbenchEngineUnavailableNotInstalled");
	if (!row.drivable) return t("agents.workbenchEngineUnavailableNoDriver");
	if (row.signedIn === false) return t("agents.workbenchEngineUnavailableSignIn");
	return null;
}

function rowDotState(row: SwitcherEngineRow): "ok" | "warn" | "off" {
	if (!row.detected || !row.drivable) return "off";
	if (row.signedIn === true) return "ok";
	if (row.signedIn === false) return "warn";
	return "ok";
}

function rowStatusLabel(row: SwitcherEngineRow): string {
	if (!row.detected) return t("agents.botEngineNotDetected");
	if (!row.drivable) return t("agents.botEngineNoDriver");
	if (row.signedIn === true) return t("agents.botEngineSignedIn");
	if (row.signedIn === false) return t("agents.botEngineSignInNeeded");
	return t("agents.botEngineLoginUnknown");
}

/** Shared compact diagnostics strip for `localAgents.probe` results. */
export function ProbeResultStrip({
	probe,
	dataAttrId,
}: {
	probe: LocalAgentProbeResult;
	dataAttrId?: string;
}): ReactNode {
	const caps = probe.capabilities;
	const advertised: string[] = [];
	if (caps?.streaming) advertised.push(t("agents.acpCapStreaming"));
	if (caps?.tools) advertised.push(t("agents.acpCapTools"));
	if (caps?.mcp) advertised.push(t("agents.acpCapMcp"));
	if (caps?.models) advertised.push(t("agents.acpCapModels"));
	if (caps?.modes) advertised.push(t("agents.acpCapModes"));
	if (caps?.effort) advertised.push(t("agents.acpCapEffort"));
	if (caps?.loadSession) advertised.push(t("agents.acpCapLoadSession"));

	return (
		<div
			className="local-agent-probe-result"
			data-ok={probe.ok ? "true" : "false"}
			data-local-agent-probe-result={dataAttrId ?? probe.engineId}
			role="status"
		>
			<span className="local-agent-probe-status">
				<span className="gui-acp-status-dot" data-state={probe.ok ? "ok" : "error"} aria-hidden="true" />
				{probe.ok ? t("agents.localAgentsProbeOk") : t("agents.localAgentsProbeFailed")}
			</span>
			<span className="local-agent-probe-latency" data-probe-latency="">
				{t("agents.localAgentsProbeLatency", { ms: Math.max(0, Math.round(probe.latencyMs)) })}
			</span>
			{probe.ok && probe.protocolVersion !== undefined ? (
				<span className="gui-acp-cap-chip" data-tone="accent" data-probe-protocol="">
					{t("agents.localAgentsProbeProtocol", { version: String(probe.protocolVersion) })}
				</span>
			) : null}
			{probe.ok && probe.agentInfo?.version ? (
				<span className="gui-acp-cap-chip">
					{[probe.agentInfo.title ?? probe.agentInfo.name, probe.agentInfo.version].filter(Boolean).join(" ")}
				</span>
			) : null}
			{probe.ok && advertised.length > 0 ? (
				<span className="gui-acp-cap-row" data-probe-capabilities="">
					{advertised.map(cap => (
						<span key={cap} className="gui-acp-cap-chip" data-tone="active">
							{cap}
						</span>
					))}
				</span>
			) : null}
			{!probe.ok && probe.error ? (
				<span className="local-agent-probe-error" data-probe-error="">
					{probe.error}
				</span>
			) : null}
		</div>
	);
}

function ChevronSvg(): ReactNode {
	return (
		<svg viewBox="0 0 16 16" className="gui-acp-chev" aria-hidden="true">
			<path
				d="M4.5 6.5 8 10l3.5-3.5"
				fill="none"
				stroke="currentColor"
				strokeWidth="1.6"
				strokeLinecap="round"
				strokeLinejoin="round"
			/>
		</svg>
	);
}

function CheckSvg(): ReactNode {
	return (
		<svg viewBox="0 0 16 16" className="gui-acp-option-check" aria-hidden="true">
			<path
				d="m3.5 8.5 3 3 6-7"
				fill="none"
				stroke="currentColor"
				strokeWidth="1.8"
				strokeLinecap="round"
				strokeLinejoin="round"
			/>
		</svg>
	);
}

function LockSvg(): ReactNode {
	return (
		<svg viewBox="0 0 16 16" className="gui-acp-lock" aria-hidden="true">
			<rect x="3.5" y="7" width="9" height="6.5" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.4" />
			<path
				d="M5.5 7V5.25a2.5 2.5 0 0 1 5 0V7"
				fill="none"
				stroke="currentColor"
				strokeWidth="1.4"
				strokeLinecap="round"
			/>
		</svg>
	);
}

export interface WorkbenchEngineSwitcherProps {
	rpc: RpcClient;
	sessionId: string | null;
	/** Optional controlled engine route (`"native"` or `"local:<id>"`). */
	engine?: string | null;
	/** True once the conversation has at least one message — locks the runtime
	 *  pill to read-only so in-progress sessions never mutate engines mid-stream. */
	hasMessages?: boolean;
	/** Explicit read-only lock override (same behavior as `hasMessages`). */
	locked?: boolean;
	/** Called after a switch commits (or immediately when `sessionId` is null). */
	onEngineChange?: (next: { engine: string; localAgent: SessionLocalAgentInfo | null }) => void;
	/** Invoked from the locked popover to open a fresh empty session (optionally
	 *  pre-selected to `engine`). */
	onStartNewSession?: (engine?: string) => void;
	/** Optional override for navigating to Settings → Local Agents (tests). */
	onOpenLocalSettings?: () => void;
	compact?: boolean;
}

const ENGINE_ROWS_STORAGE_KEY = "musepi-gui-local-agents-cache-v1";
const ENGINE_ROWS_STORAGE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const rowsCacheByRpc = new WeakMap<RpcClient, SwitcherEngineRow[]>();

function readPersistedEngineRows(): SwitcherEngineRow[] | null {
	if (typeof window === "undefined") return null;
	try {
		const raw = window.localStorage.getItem(ENGINE_ROWS_STORAGE_KEY);
		if (!raw) return null;
		const parsed = JSON.parse(raw) as { at?: unknown; rows?: unknown };
		if (
			typeof parsed?.at !== "number" ||
			Date.now() - parsed.at > ENGINE_ROWS_STORAGE_MAX_AGE_MS ||
			!Array.isArray(parsed.rows) ||
			parsed.rows.length === 0
		) {
			return null;
		}
		return parsed.rows.map(row => normalizeEngineRow(row as RawEngineRow));
	} catch {
		return null;
	}
}

function writePersistedEngineRows(rows: SwitcherEngineRow[]): void {
	if (typeof window === "undefined") return;
	try {
		if (rows.length === 0) {
			window.localStorage.removeItem(ENGINE_ROWS_STORAGE_KEY);
		} else {
			window.localStorage.setItem(ENGINE_ROWS_STORAGE_KEY, JSON.stringify({ at: Date.now(), rows }));
		}
	} catch {
		// Ignore quota / storage-disabled environments.
	}
}

function readInitialEngineRows(rpc: RpcClient): { rows: SwitcherEngineRow[]; fromRpc: boolean } {
	const cached = rowsCacheByRpc.get(rpc);
	if (cached) return { rows: cached, fromRpc: true };
	const persisted = readPersistedEngineRows();
	if (persisted) return { rows: persisted, fromRpc: false };
	return { rows: [], fromRpc: false };
}

export function WorkbenchEngineSwitcher({
	rpc,
	sessionId,
	engine: controlledEngine,
	hasMessages = false,
	locked = false,
	onEngineChange,
	onStartNewSession,
	onOpenLocalSettings,
	compact = false,
}: WorkbenchEngineSwitcherProps): ReactNode {
	const isLocked = Boolean(locked || hasMessages);
	const [open, setOpen] = useState(false);
	const [busy, setBusy] = useState(false);
	const [refreshing, setRefreshing] = useState(false);
	const [internalEngine, setInternalEngine] = useState<string>(() => controlledEngine || "native");
	const [localAgent, setLocalAgent] = useState<SessionLocalAgentInfo | null>(null);
	const [initialSnapshot] = useState(() => readInitialEngineRows(rpc));
	const [rows, setRows] = useState<SwitcherEngineRow[]>(initialSnapshot.rows);
	const [loadedRows, setLoadedRows] = useState<boolean>(initialSnapshot.fromRpc);
	const [loadingRows, setLoadingRows] = useState(false);
	const triggerRef = useRef<HTMLButtonElement | null>(null);
	const lastRpcRef = useRef<RpcClient>(rpc);
	const loadSeqRef = useRef(0);
	const inflightListRef = useRef<Promise<void> | null>(null);

	const activeEngine = controlledEngine !== undefined ? controlledEngine || "native" : internalEngine;
	const isLocal = activeEngine.startsWith("local:");
	const activeParts = useMemo(
		() => localEngineRouteParts(isLocal ? activeEngine : undefined),
		[activeEngine, isLocal],
	);

	const { anchorRef, renderMenu } = useFloatingMenu(open, setOpen, {
		className: "gui-acp-popover",
		flipMode: "overflow",
		material: false,
		scroll: "inner",
	});

	const attachTrigger = (node: HTMLButtonElement | null): void => {
		triggerRef.current = node;
		anchorRef(node);
	};

	useEffect(() => {
		if (lastRpcRef.current === rpc) return;
		lastRpcRef.current = rpc;
		inflightListRef.current = null;
		loadSeqRef.current += 1;
		const next = readInitialEngineRows(rpc);
		setRows(next.rows);
		setLoadedRows(next.fromRpc);
		setLoadingRows(false);
	}, [rpc]);

	const loadRows = useCallback(
		async (refresh = false): Promise<void> => {
			if (!refresh && inflightListRef.current) return inflightListRef.current;
			const seq = ++loadSeqRef.current;
			if (refresh) setRefreshing(true);
			else setLoadingRows(true);
			let run: Promise<void> | undefined;
			run = (async () => {
				try {
					const list = await rpc.request<RawEngineRow[]>(refresh ? "localAgents.refresh" : "localAgents.list", {});
					if (seq !== loadSeqRef.current) return;
					if (Array.isArray(list)) {
						const next = list.map(normalizeEngineRow);
						rowsCacheByRpc.set(rpc, next);
						writePersistedEngineRows(next);
						setRows(next);
						setLoadedRows(true);
					}
				} catch {
					// Older daemon or test stub without localAgents.list: degrade silently.
					if (seq === loadSeqRef.current) setLoadedRows(true);
				} finally {
					if (seq === loadSeqRef.current) {
						if (refresh) setRefreshing(false);
						else setLoadingRows(false);
					}
					if (!refresh && inflightListRef.current === run) {
						inflightListRef.current = null;
					}
				}
			})();
			if (!refresh) inflightListRef.current = run;
			return run;
		},
		[rpc],
	);

	// Sync current session engine on mount / session switch.
	useEffect(() => {
		if (!sessionId) return;
		let alive = true;
		void rpc
			.request<SessionEngineResponse>("session.getEngine", { sessionId })
			.then(res => {
				if (!alive || !res || typeof res.engine !== "string") return;
				setInternalEngine(res.engine || "native");
				setLocalAgent(res.localAgent ?? null);
			})
			.catch(() => {
				// Older daemon without session.getEngine stays on MusePi Native.
			});
		return () => {
			alive = false;
		};
	}, [rpc, sessionId]);

	// Listen for live `session-engine` stream updates emitted on session.setEngine.
	useEffect(() => {
		if (!sessionId || typeof rpc.addEventListener !== "function") return;
		return rpc.addEventListener(event => {
			const envelope = event as {
				kind?: string;
				type?: string;
				payload?: {
					kind?: string;
					sessionId?: string;
					engine?: string;
					localAgent?: SessionLocalAgentInfo | null;
					payload?: {
						sessionId?: string;
						engine?: string;
						localAgent?: SessionLocalAgentInfo | null;
					};
				};
			};
			const inner =
				envelope.kind === "session-engine"
					? envelope.payload
					: envelope.payload?.kind === "session-engine"
						? (envelope.payload.payload ?? envelope.payload)
						: null;
			if (!inner || inner.sessionId !== sessionId) return;
			if (typeof inner.engine === "string") setInternalEngine(inner.engine || "native");
			if ("localAgent" in inner) setLocalAgent(inner.localAgent ?? null);
		});
	}, [rpc, sessionId]);

	// Load local runtime catalog when popover opens or when already bound to a local engine.
	useEffect(() => {
		if (!open && !(isLocal && !loadedRows)) return;
		void loadRows(false);
	}, [open, isLocal, loadedRows, loadRows]);

	// Group rows by base engine id so named profiles nest right under their parent runtime.
	const groupedRuntimes = useMemo(() => {
		const groups = new Map<string, { base?: SwitcherEngineRow; profiles: SwitcherEngineRow[] }>();
		for (const row of rows) {
			const baseId = row.id.split("@")[0] ?? row.id;
			const bucket = groups.get(baseId) ?? { profiles: [] };
			if (row.profileId) bucket.profiles.push(row);
			else bucket.base = row;
			groups.set(baseId, bucket);
		}
		const ordered: Array<{ base: SwitcherEngineRow; profiles: SwitcherEngineRow[] }> = [];
		for (const bucket of groups.values()) {
			if (bucket.base) ordered.push({ base: bucket.base, profiles: bucket.profiles });
			else if (bucket.profiles.length > 0) {
				const [first, ...rest] = bucket.profiles;
				if (first) ordered.push({ base: first, profiles: rest });
			}
		}
		// Surface ready/available runtimes first, then unavailable ones so the user
		// sees actionable engines immediately without scrolling past uninstalled CLIs.
		ordered.sort((a, b) => {
			const aReady = unavailableReasonFor(a.base) === null ? 0 : 1;
			const bReady = unavailableReasonFor(b.base) === null ? 0 : 1;
			return aReady - bReady;
		});
		return ordered;
	}, [rows]);

	const activeRow = useMemo(
		() => (activeParts ? rows.find(row => row.id === activeParts.engineId) : undefined),
		[activeParts, rows],
	);

	const triggerLabel = useMemo(() => {
		if (!isLocal) return t("agents.workbenchEngineNativeShort");
		if (localAgent?.name) return localAgent.name;
		if (activeRow) {
			return activeRow.profileId
				? `${activeRow.name} (${activeRow.profileName ?? activeRow.profileId})`
				: activeRow.name;
		}
		return activeParts?.engineId ?? t("agents.workbenchEngineNativeShort");
	}, [isLocal, localAgent, activeRow, activeParts]);

	const triggerKind = isLocal ? runtimeKindLabel(localAgent?.kind ?? activeRow?.kind ?? "acp") : null;
	const triggerDotState: "ok" | "warn" | "off" = !isLocal
		? "ok"
		: localAgent?.connected === true
			? "ok"
			: activeRow
				? rowDotState(activeRow)
				: "warn";

	const handleOpenSettings = useCallback((): void => {
		setOpen(false);
		if (onOpenLocalSettings) onOpenLocalSettings();
		else openLocalAgentSettings();
	}, [onOpenLocalSettings]);

	const selectEngine = useCallback(
		async (nextRoute: string, targetRow?: SwitcherEngineRow): Promise<void> => {
			if (busy) return;
			if (isLocked) {
				setOpen(false);
				if (nextRoute !== activeEngine) {
					onStartNewSession?.(nextRoute);
				}
				return;
			}
			if (nextRoute === activeEngine) {
				setOpen(false);
				return;
			}
			if (!sessionId) {
				setInternalEngine(nextRoute);
				const synth: SessionLocalAgentInfo | null =
					nextRoute === "native" || !targetRow
						? null
						: {
								route: nextRoute,
								engineId: targetRow.id.split("@")[0] ?? targetRow.id,
								bindingId: targetRow.id,
								name: targetRow.profileId
									? `${targetRow.name} (${targetRow.profileName ?? targetRow.profileId})`
									: targetRow.name,
								kind: (targetRow.kind === "codex" || targetRow.kind === "claude"
									? targetRow.kind
									: "acp") as LocalAgentKind,
								driver: targetRow.kind === "acp" ? "acp" : "native",
								...(targetRow.profileId ? { profileId: targetRow.profileId } : {}),
								...(targetRow.profileName ? { profileName: targetRow.profileName } : {}),
								capabilities: {
									...inferCapabilitiesForRow(targetRow),
									modes: targetRow.kind === "acp",
									effort: targetRow.kind === "acp",
								},
								connected: targetRow.detected && targetRow.signedIn !== false,
							};
				setLocalAgent(synth);
				onEngineChange?.({ engine: nextRoute, localAgent: synth });
				setOpen(false);
				triggerRef.current?.focus();
				return;
			}

			setBusy(true);
			try {
				const res = await rpc.request<SessionEngineResponse>("session.setEngine", {
					sessionId,
					engine: nextRoute,
				});
				const resolvedEngine = typeof res?.engine === "string" ? res.engine : nextRoute;
				const resolvedAgent = res?.localAgent ?? null;
				setInternalEngine(resolvedEngine);
				setLocalAgent(resolvedAgent);
				onEngineChange?.({ engine: resolvedEngine, localAgent: resolvedAgent });
				setOpen(false);
				triggerRef.current?.focus();
			} catch (error) {
				pushActionToast({
					kind: "error",
					message: t("agents.workbenchEngineSwitchFailed"),
					details: error instanceof Error ? error.message : String(error),
				});
			} finally {
				setBusy(false);
			}
		},
		[busy, isLocked, activeEngine, sessionId, rpc, onEngineChange, onStartNewSession],
	);

	return (
		<div className="gui-acp-switcher" data-workbench-engine-switcher="" data-locked={isLocked ? "true" : "false"}>
			<button
				ref={attachTrigger}
				type="button"
				className={`gui-acp-trigger${isLocked ? " gui-acp-trigger--locked" : ""}`}
				data-workbench-engine-trigger=""
				data-runtime={isLocal ? "local" : "native"}
				data-engine={activeEngine}
				data-locked={isLocked ? "true" : "false"}
				data-open={open ? "true" : "false"}
				aria-haspopup="listbox"
				aria-expanded={open}
				aria-readonly={isLocked || undefined}
				aria-label={
					isLocked
						? `${t("agents.workbenchEngineLabel")}: ${triggerLabel} (${t("sessions.runtimeLockedBadge")})`
						: `${t("agents.workbenchEngineLabel")}: ${triggerLabel}`
				}
				title={
					isLocked
						? `${t("agents.workbenchEngineLabel")}: ${triggerLabel} — ${t("sessions.runtimeLockedHint")}`
						: `${t("agents.workbenchEngineLabel")}: ${triggerLabel}`
				}
				disabled={busy}
				onPointerEnter={() => {
					if (!loadedRows) void loadRows(false);
				}}
				onFocus={() => {
					if (!loadedRows) void loadRows(false);
				}}
				onClick={() => setOpen(prev => !prev)}
			>
				{isLocal ? (
					<>
						<BotEngineBadge engine={activeEngine} />
						<span
							className="gui-acp-status-dot"
							data-state={triggerDotState}
							data-workbench-engine-dot={triggerDotState}
							aria-hidden="true"
						/>
					</>
				) : (
					<span className="gui-acp-native-mark" aria-hidden="true">
						π
					</span>
				)}
				{!compact ? <span className="gui-acp-trigger-label">{triggerLabel}</span> : null}
				{!compact && triggerKind ? <span className="gui-acp-trigger-kind">{triggerKind}</span> : null}
				{isLocked ? <LockSvg /> : <ChevronSvg />}
			</button>

			{renderMenu(
				<div
					className="gui-picker-body gui-acp-popover-body"
					role="listbox"
					aria-label={t("agents.workbenchEngineLabel")}
					data-workbench-engine-popover=""
					data-locked={isLocked ? "true" : "false"}
				>
					<div className="gui-acp-popover-head">
						<span className="gui-acp-popover-title">
							{t("agents.workbenchEngineLabel")}
							{isLocked ? (
								<span className="gui-acp-locked-tag" data-workbench-engine-locked-badge="">
									{t("sessions.runtimeLockedBadge")}
								</span>
							) : null}
						</span>
						{!isLocked ? (
							<button
								type="button"
								className="gui-acp-popover-refresh"
								data-workbench-engine-refresh=""
								disabled={refreshing || busy}
								onClick={() => void loadRows(true)}
							>
								{refreshing || (loadingRows && rows.length > 0)
									? t("agents.localAgentsLoading")
									: t("agents.workbenchEngineRefresh")}
							</button>
						) : null}
					</div>

					{isLocked ? (
						<div className="gui-acp-locked-banner" data-workbench-engine-locked="true" role="note">
							<p className="gui-acp-locked-hint">{t("sessions.runtimeLockedHint")}</p>
							{onStartNewSession ? (
								<button
									type="button"
									className="gui-acp-start-new-btn"
									data-workbench-engine-start-new=""
									onClick={() => {
										setOpen(false);
										onStartNewSession();
									}}
								>
									{t("sessions.startNewWithOtherRuntime")} →
								</button>
							) : null}
						</div>
					) : null}

					<div className="gui-picker-list gui-acp-popover-list">
						{/* MusePi Native option */}
						<div className="gui-acp-option-card" data-selected={!isLocal ? "true" : "false"}>
							<button
								type="button"
								role="option"
								aria-selected={!isLocal}
								className="gui-acp-option-btn"
								data-workbench-engine-option="native"
								disabled={busy}
								onClick={() => void selectEngine("native")}
							>
								<span className="gui-acp-option-icon" aria-hidden="true">
									<span className="gui-acp-native-mark">π</span>
								</span>
								<span className="gui-acp-option-body">
									<span className="gui-acp-option-top">
										<span className="gui-acp-option-name">{t("agents.workbenchEngineNative")}</span>
										<span className="gui-acp-option-state" data-state="ok">
											<span className="gui-acp-status-dot" data-state="ok" aria-hidden="true" />
											{t("agents.workbenchEngineConnected")}
										</span>
									</span>
									<span className="gui-acp-option-desc">{t("agents.workbenchEngineNativeDesc")}</span>
									<span className="gui-acp-cap-row" data-workbench-engine-caps="native">
										<span className="gui-acp-cap-chip" data-tone="active">
											{t("agents.acpCapTools")}
										</span>
										<span className="gui-acp-cap-chip" data-tone="active">
											{t("agents.acpCapMcp")}
										</span>
										<span className="gui-acp-cap-chip" data-tone="active">
											{t("agents.acpCapModels")}
										</span>
										<span className="gui-acp-cap-chip" data-tone="active">
											{t("agents.acpCapStreaming")}
										</span>
									</span>
								</span>
								{!isLocal ? <CheckSvg /> : null}
							</button>
						</div>

						<div className="gui-acp-popover-section">{t("agents.workbenchEngineLocalSection")}</div>

						{groupedRuntimes.length === 0 ? (
							!loadedRows ? (
								<div
									className="gui-acp-popover-empty gui-acp-popover-loading"
									data-workbench-engine-loading=""
									aria-live="polite"
								>
									<span className="gui-acp-loading-dot" aria-hidden="true" />
									<span>{t("agents.workbenchEngineDetecting")}</span>
								</div>
							) : (
								<div className="gui-acp-popover-empty" data-workbench-engine-empty="">
									{t("agents.workbenchEngineEmpty")}
								</div>
							)
						) : (
							groupedRuntimes.map(({ base, profiles }) => {
								const baseRoute = `local:${base.id}`;
								const unavailableReason = unavailableReasonFor(base);
								const baseDisabled = unavailableReason !== null;
								const baseSelected = activeParts?.engineId === base.id;
								const profileSelected = profiles.some(p => activeParts?.engineId === p.id);
								const cardSelected = baseSelected || profileSelected;
								const caps = inferCapabilitiesForRow(base);
								const dotState = rowDotState(base);
								const kindTag = runtimeKindLabel(base.kind);

								return (
									<div
										key={base.id}
										className="gui-acp-option-card"
										data-selected={cardSelected ? "true" : "false"}
										data-disabled={baseDisabled ? "true" : "false"}
										data-workbench-engine-card={base.id}
									>
										<button
											type="button"
											role="option"
											aria-selected={baseSelected}
											aria-disabled={baseDisabled || undefined}
											disabled={busy || baseDisabled}
											className="gui-acp-option-btn"
											data-workbench-engine-option={baseRoute}
											onClick={() => void selectEngine(baseRoute, base)}
										>
											<span className="gui-acp-option-icon" aria-hidden="true">
												<BotEngineBadge engine={baseRoute} />
											</span>
											<span className="gui-acp-option-body">
												<span className="gui-acp-option-top">
													<span className="gui-acp-option-name">{base.name}</span>
													<span className="gui-acp-trigger-kind">{kindTag}</span>
													<span className="gui-acp-option-state" data-state={dotState}>
														<span
															className="gui-acp-status-dot"
															data-state={dotState}
															aria-hidden="true"
														/>
														{rowStatusLabel(base)}
													</span>
												</span>
												<span className="gui-acp-cap-row" data-workbench-engine-caps={base.id}>
													<span
														className="gui-acp-cap-chip"
														data-tone={caps.tools && !baseDisabled ? "active" : "muted"}
													>
														{t("agents.acpCapTools")}
													</span>
													<span
														className="gui-acp-cap-chip"
														data-tone={caps.mcp && !baseDisabled ? "active" : "muted"}
													>
														{t("agents.acpCapMcp")}
													</span>
													<span
														className="gui-acp-cap-chip"
														data-tone={caps.models && !baseDisabled ? "active" : "muted"}
													>
														{t("agents.acpCapModels")}
													</span>
													<span
														className="gui-acp-cap-chip"
														data-tone={caps.streaming && !baseDisabled ? "active" : "muted"}
													>
														{t("agents.acpCapStreaming")}
													</span>
												</span>
											</span>
											{baseSelected ? <CheckSvg /> : null}
										</button>

										{profiles.length > 0 ? (
											<div
												className="gui-acp-profiles"
												role="group"
												aria-label={t("agents.workbenchEngineProfilesLabel")}
												data-workbench-engine-profiles={base.id}
											>
												<button
													type="button"
													className="gui-acp-profile-pill"
													data-active={baseSelected ? "true" : "false"}
													data-workbench-engine-profile={base.id}
													disabled={busy || baseDisabled}
													onClick={() => void selectEngine(baseRoute, base)}
												>
													<span className="gui-acp-status-dot" data-state={dotState} aria-hidden="true" />
													{t("agents.workbenchEngineDefaultProfile")}
												</button>
												{profiles.map(profile => {
													const profileRoute = `local:${profile.id}`;
													const pDisabled = unavailableReasonFor(profile) !== null;
													const pSelected = activeParts?.engineId === profile.id;
													const pDot = rowDotState(profile);
													return (
														<button
															key={profile.id}
															type="button"
															className="gui-acp-profile-pill"
															data-active={pSelected ? "true" : "false"}
															data-workbench-engine-profile={profile.id}
															disabled={busy || pDisabled}
															onClick={() => void selectEngine(profileRoute, profile)}
														>
															<span
																className="gui-acp-status-dot"
																data-state={pDot}
																aria-hidden="true"
															/>
															{profile.profileName ?? profile.profileId}
														</button>
													);
												})}
											</div>
										) : null}

										{unavailableReason ? (
											<div className="gui-acp-unavailable-bar" data-workbench-engine-unavailable={base.id}>
												<span>{unavailableReason}</span>
												<button
													type="button"
													className="gui-acp-settings-link"
													data-workbench-engine-open-settings={base.id}
													onClick={handleOpenSettings}
												>
													{t("agents.workbenchEngineOpenSettings")} →
												</button>
											</div>
										) : null}
									</div>
								);
							})
						)}
					</div>

					<div className="gui-acp-popover-foot">
						<button
							type="button"
							className="gui-acp-popover-manage"
							data-workbench-engine-manage=""
							onClick={handleOpenSettings}
						>
							<span>{t("agents.workbenchEngineManage")}</span>
							<span aria-hidden="true">→</span>
						</button>
					</div>
				</div>,
			)}
		</div>
	);
}
