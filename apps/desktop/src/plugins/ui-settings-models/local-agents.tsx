/**
 * Local agents settings hub (Settings → Models → Local agents tab).
 *
 * Three focused views driven by a top Segmented switcher:
 * - Installed: compact grouped list with LobeHub brand logos, nested named
 *   account sub-rows, at most one contextual primary action per row, and a
 *   `···` overflow menu for diagnostics/account/uninstall actions.
 * - Explore: searchable 2-column install card grid (managed one-click install
 *   or terminal command copy + docs link, zero dead probe buttons).
 * - Custom: custom ACP/Codex/Claude entries + quick presets.
 *
 * Both Add Account and Add/Edit Custom Agent forms open inside centered
 * `DialogFrame` modals matching the sibling Custom Providers tab.
 */
import { type RpcClient, Segmented, t } from "@musepi/client-core";
import { pushActionToast } from "@musepi/client-core/src/lib/action-toast";
import {
	type CliUpdateRowView,
	getLocalAgentUpdatesController,
	type LocalAgentUpdatesSnapshot,
} from "@musepi/client-core/src/lib/local-agent-updates-store";
import {
	type LocalAgentRow as DetectedRow,
	getLocalAgentsController,
	type LocalAgentsSnapshot,
} from "@musepi/client-core/src/lib/local-agents-store";
import { getUsageQuotaController, type UsageQuotaSnapshot } from "@musepi/client-core/src/lib/usage-quota-store";
import { LocalEngineIcon } from "@musepi/client-ui-agents/src/client/bot-engine-badge";
import { GuidedLoginPanel, useLocalAgentLogin } from "@musepi/client-ui-agents/src/client/model-picker";
import { LocalAgentQuotaPopoverCard } from "@musepi/client-ui-composer/src/composer/QuotaDisplay";
import {
	Button,
	DialogFrame,
	Disclosure,
	GuiSelect,
	HeightMorph,
	Icon,
	MenuPopup,
	SearchField,
	useFloatingMenu,
} from "@musepi/client-ui-primitives";
import { Download as DownloadIconData, Plug as PlugIconData } from "lucide";
import {
	Check,
	ChevronRight,
	Copy,
	ExternalLink,
	LogIn,
	LogOut,
	MoreHorizontal,
	Pencil,
	Plug,
	Plus,
	RefreshCw,
	Terminal,
	Trash2,
	UserPlus,
} from "lucide-react";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { type LocalAgentProbeResult, ProbeResultStrip } from "../../components/composer/WorkbenchEngineSwitcher";
import { FeedbackActionButton } from "../../components/FeedbackActionButton";
import "../../styles/gui-acp-switcher.css";

export type LocalAgentsView = "installed" | "explore" | "custom";

const EMPTY_CATALOG_SNAPSHOT: LocalAgentsSnapshot = {
	rows: [],
	loaded: false,
	loading: false,
	refreshing: false,
	error: null,
	fromPersistence: false,
};

const NOOP_SUBSCRIBE = (): (() => void) => () => {};

const EMPTY_QUOTA_SNAPSHOT: UsageQuotaSnapshot = {
	data: null,
	routeQuotas: {},
	routeLoading: {},
	loading: false,
	refreshing: false,
	error: null,
	fromPersistence: false,
};

const EMPTY_UPDATES_SNAPSHOT: LocalAgentUpdatesSnapshot = {
	rows: [],
	loaded: false,
	checking: false,
	error: null,
	dismissed: {},
	hidden: {},
};

const PROFILE_ENGINE_IDS = ["claude", "codex", "devin", "cursor", "grok", "antigravity"] as const;

function baseEngineIdOf(id: string): string {
	const at = id.indexOf("@");
	return at > 0 ? id.slice(0, at) : id;
}

function copyText(text: string): void {
	void navigator.clipboard?.writeText(text).catch(() => {});
}

function LocalAgentQuotaRow({
	rpc,
	row,
	children,
}: {
	rpc: RpcClient | null;
	row: DetectedRow;
	children: ReactNode;
}): ReactNode {
	const controller = rpc ? getUsageQuotaController(rpc) : null;
	const subscribe = useCallback(
		(listener: () => void) => (controller ? controller.subscribe(listener) : NOOP_SUBSCRIBE()),
		[controller],
	);
	const getSnap = useCallback(() => (controller ? controller.getSnapshot() : EMPTY_QUOTA_SNAPSHOT), [controller]);
	const snap = useSyncExternalStore(subscribe, getSnap, getSnap);
	const canQuota = Boolean(row.command) && row.supportsQuota === true && row.signedIn !== false;
	const paths = [row.command].filter((p): p is string => Boolean(p));
	const [open, setOpen] = useState(false);
	const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const clearTimer = useCallback((): void => {
		if (timerRef.current !== null) {
			clearTimeout(timerRef.current);
			timerRef.current = null;
		}
	}, []);
	useEffect(() => () => clearTimer(), [clearTimer]);
	const { anchorRef, renderMenu } = useFloatingMenu(open, next => {
		if (!next) {
			clearTimer();
			setOpen(false);
		}
	});
	useEffect(() => {
		if (!open || !canQuota || !controller) return;
		void controller.loadRoute(row.id);
	}, [open, canQuota, controller, row.id]);

	if (!canQuota && paths.length === 0) return children;
	const quota = canQuota ? (snap.routeQuotas[row.id] ?? null) : null;
	const loading = canQuota ? snap.routeLoading[row.id] === true : false;
	return (
		<>
			<div
				ref={anchorRef}
				className="local-agent-quota-anchor"
				onMouseEnter={() => {
					clearTimer();
					if (open) return;
					timerRef.current = setTimeout(() => {
						timerRef.current = null;
						setOpen(true);
					}, 260);
				}}
				onMouseLeave={() => {
					clearTimer();
					timerRef.current = setTimeout(() => {
						timerRef.current = null;
						setOpen(false);
					}, 200);
				}}
			>
				{children}
			</div>
			{renderMenu(
				<div
					onMouseEnter={() => clearTimer()}
					onMouseLeave={() => {
						clearTimer();
						timerRef.current = setTimeout(() => {
							timerRef.current = null;
							setOpen(false);
						}, 200);
					}}
				>
					<LocalAgentQuotaPopoverCard
						name={row.profileId ? `${row.name} (${row.profileName ?? row.profileId})` : row.name}
						quota={quota}
						loading={loading}
						onRefresh={
							canQuota && controller ? () => void controller.loadRoute(row.id, { refresh: true }) : undefined
						}
						paths={paths}
					/>
				</div>,
			)}
		</>
	);
}

interface CustomEntry {
	id: string;
	name: string;
	command: string;
	args: string[];
	kind: string;
	env?: Record<string, string>;
}

const KIND_OPTIONS = [
	{ value: "acp", labelKey: "agents.localAgentsKindAcp" },
	{ value: "codex", labelKey: "agents.localAgentsKindCodex" },
	{ value: "claude", labelKey: "agents.localAgentsKindClaude" },
] as const;

export interface AcpQuickPreset {
	id: string;
	name: string;
	command: string;
	args: readonly string[];
	kind: "acp" | "codex" | "claude";
}

/** Curated one-click ACP CLI templates for quick custom registration. */
export const ACP_QUICK_PRESETS: readonly AcpQuickPreset[] = [
	{ id: "goose", name: "Goose", command: "goose", args: ["acp"], kind: "acp" },
	{ id: "qwen", name: "Qwen Code", command: "qwen", args: ["--acp"], kind: "acp" },
	{ id: "omp", name: "Oh My Pi", command: "omp", args: ["acp"], kind: "acp" },
	{ id: "kiro", name: "Kiro CLI", command: "kiro-cli", args: ["acp"], kind: "acp" },
	{ id: "opencode", name: "OpenCode", command: "opencode", args: ["acp"], kind: "acp" },
	{ id: "custom-acp", name: "Generic ACP CLI", command: "acp-agent", args: ["--acp"], kind: "acp" },
];

function signInLabel(row: DetectedRow): string {
	if (row.signedIn === true) return t("agents.localAgentsSignedIn");
	if (row.signedIn === false) return t("agents.localAgentsSignedOut");
	return t("agents.localAgentsSignInUnknown");
}

function rowState(row: DetectedRow): "ok" | "warn" | "off" {
	if (!row.command) return "off";
	if (row.drivable === false) return "warn";
	if (row.signedIn === true) return "ok";
	if (row.signedIn === false) return "warn";
	return "off";
}

function formatVersion(row: DetectedRow): string {
	if (!row.version) return t("agents.localAgentsVersionUnknown");
	return row.version.startsWith("v") ? row.version : `v${row.version}`;
}

function kindShortLabel(kind: string): string {
	if (kind === "codex") return t("agents.workbenchEngineKindCodex");
	if (kind === "claude") return t("agents.workbenchEngineKindClaude");
	return t("agents.workbenchEngineKindAcp");
}

interface FormState {
	id?: string;
	name: string;
	command: string;
	argsText: string;
	kind: string;
}

interface ProfileFormState {
	engineId: string;
	lockedEngine: boolean;
	name: string;
	configDir: string;
}

interface TerminalLoginState {
	id: string;
	name: string;
	command: string;
}

interface InstalledEngineGroup {
	base: DetectedRow;
	profiles: DetectedRow[];
	isOrphan?: boolean;
}

export function LocalAgentsPane({
	rpc,
	initialView = "installed",
}: {
	rpc: RpcClient | null;
	initialView?: LocalAgentsView;
}): ReactNode {
	const guidedLogin = useLocalAgentLogin(rpc);
	const catalog = rpc ? getLocalAgentsController(rpc) : null;
	const subscribeCatalog = useCallback(
		(listener: () => void) => (catalog ? catalog.subscribe(listener) : NOOP_SUBSCRIBE()),
		[catalog],
	);
	const getCatalogSnapshot = useCallback(() => (catalog ? catalog.getSnapshot() : EMPTY_CATALOG_SNAPSHOT), [catalog]);
	const catalogSnap = useSyncExternalStore(subscribeCatalog, getCatalogSnapshot, getCatalogSnapshot);
	const updatesCtrl = rpc ? getLocalAgentUpdatesController(rpc) : null;
	const subscribeUpdates = useCallback(
		(listener: () => void) => (updatesCtrl ? updatesCtrl.subscribe(listener) : NOOP_SUBSCRIBE()),
		[updatesCtrl],
	);
	const getUpdatesSnapshot = useCallback(
		() => (updatesCtrl ? updatesCtrl.getSnapshot() : EMPTY_UPDATES_SNAPSHOT),
		[updatesCtrl],
	);
	const updatesSnap = useSyncExternalStore(subscribeUpdates, getUpdatesSnapshot, getUpdatesSnapshot);
	const rows = catalogSnap.loaded || catalogSnap.rows.length > 0 ? catalogSnap.rows : null;

	const [activeView, setActiveView] = useState<LocalAgentsView>(initialView);
	const [exploreQuery, setExploreQuery] = useState("");
	const [custom, setCustom] = useState<CustomEntry[]>([]);
	const [busy, setBusy] = useState(false);
	const [form, setForm] = useState<FormState | null>(null);
	const [loadError, setLoadError] = useState<string | null>(null);
	const [profileForm, setProfileForm] = useState<ProfileFormState | null>(null);
	const [profileAdvancedOpen, setProfileAdvancedOpen] = useState(false);
	const [terminalLogin, setTerminalLogin] = useState<TerminalLoginState | null>(null);
	const [copiedKey, setCopiedKey] = useState<string | null>(null);
	const [armedProfile, setArmedProfile] = useState<string | null>(null);
	const [probeResults, setProbeResults] = useState<Record<string, LocalAgentProbeResult>>({});
	const [openMenuId, setOpenMenuId] = useState<string | null>(null);
	const menuAnchorsRef = useRef(new Map<string, HTMLElement>());
	const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const aliveRef = useRef(true);

	useEffect(() => {
		aliveRef.current = true;
		return () => {
			aliveRef.current = false;
			if (copyTimerRef.current !== null) {
				clearTimeout(copyTimerRef.current);
				copyTimerRef.current = null;
			}
		};
	}, []);

	const copyWithFeedback = useCallback((text: string, key: string, opts?: { silent?: boolean }): void => {
		copyText(text);
		setCopiedKey(key);
		if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
		copyTimerRef.current = setTimeout(() => {
			copyTimerRef.current = null;
			setCopiedKey(prev => (prev === key ? null : prev));
		}, 2_000);
		if (!opts?.silent) {
			pushActionToast({ kind: "success", message: t("agents.localAgentsCommandCopiedToast") });
		}
	}, []);

	const openTerminalLogin = useCallback(
		(row: DetectedRow): void => {
			if (!row.signIn) return;
			copyWithFeedback(row.signIn, `signin:${row.id}`, { silent: true });
			setTerminalLogin({
				id: row.id,
				name: row.profileId ? `${row.name} (${row.profileName ?? row.profileId})` : row.name,
				command: row.signIn,
			});
		},
		[copyWithFeedback],
	);

	const closeMenu = useCallback((): void => {
		setOpenMenuId(null);
		setArmedProfile(null);
	}, []);

	const runHandshakeProbe = useCallback(
		async (row: DetectedRow): Promise<{ ok: boolean; message?: string }> => {
			if (!rpc) return { ok: false, message: t("agents.localAgentsLoadFailed") };
			const started = Date.now();
			try {
				const res = await rpc.request<LocalAgentProbeResult>("localAgents.probe", {
					id: row.id,
					...(row.profileId ? { profileId: row.profileId } : {}),
				});
				const normalized: LocalAgentProbeResult = {
					...res,
					engineId: res?.engineId ?? row.id,
					kind: res?.kind ?? (row.kind === "codex" || row.kind === "claude" ? row.kind : "acp"),
					latencyMs: typeof res?.latencyMs === "number" ? res.latencyMs : Date.now() - started,
					ok: res?.ok === true,
				};
				setProbeResults(prev => ({ ...prev, [row.id]: normalized }));
				return { ok: normalized.ok, message: normalized.error };
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				setProbeResults(prev => ({
					...prev,
					[row.id]: {
						ok: false,
						engineId: row.id,
						...(row.profileId ? { profileId: row.profileId } : {}),
						kind: row.kind === "codex" || row.kind === "claude" ? row.kind : "acp",
						latencyMs: Date.now() - started,
						error: message,
					},
				}));
				return { ok: false, message };
			}
		},
		[rpc],
	);

	const applyPreset = useCallback((preset: AcpQuickPreset): void => {
		setForm({
			name: preset.name,
			command: preset.command,
			argsText: preset.args.join(" "),
			kind: preset.kind,
		});
	}, []);

	const load = useCallback(
		async (refresh = false): Promise<DetectedRow[] | null> => {
			if (!rpc || !catalog) return null;
			setBusy(true);
			setLoadError(null);
			try {
				const nextCatalog = await catalog.load({ refresh });
				if (nextCatalog.error) {
					setLoadError(nextCatalog.error);
					pushActionToast({ kind: "error", message: t("agents.localAgentsLoadFailed") });
					return null;
				}
				const stored = await rpc.request<CustomEntry[]>("localAgents.customList", {});
				setCustom(Array.isArray(stored) ? stored : []);
				return nextCatalog.rows;
			} catch (error) {
				setLoadError(error instanceof Error ? error.message : String(error));
				pushActionToast({ kind: "error", message: t("agents.localAgentsLoadFailed") });
				return null;
			} finally {
				setBusy(false);
			}
		},
		[rpc, catalog],
	);

	useEffect(() => {
		void load(false);
		if (updatesCtrl) void updatesCtrl.load({ fresh: false });
	}, [load, updatesCtrl]);

	const refreshAll = useCallback(async (): Promise<void> => {
		await Promise.all([load(true), updatesCtrl ? updatesCtrl.load({ fresh: true }) : Promise.resolve([])]);
	}, [load, updatesCtrl]);

	const runCliUpdate = useCallback(
		async (key: string): Promise<{ ok: boolean; message?: string }> => {
			if (!updatesCtrl) return { ok: false };
			const res = await updatesCtrl.start(key);
			if (res.status === "started") return { ok: true };
			if (res.status === "manual") return { ok: false, message: t("update.cliManualHint") };
			return { ok: false, message: t("agents.localAgentsUpdateFailed") };
		},
		[updatesCtrl],
	);

	const installAgent = useCallback(
		async (engineId: string): Promise<{ ok: boolean; message?: string }> => {
			if (!rpc) return { ok: false, message: t("agents.localAgentsInstallFailed") };
			try {
				let st = await rpc.request<{ state?: string; error?: string }>("localAgents.install", { engineId });
				let attempts = 0;
				while (st?.state === "installing" && attempts < 180) {
					await new Promise(resolve => setTimeout(resolve, 1_000));
					if (!aliveRef.current) return { ok: false };
					attempts += 1;
					st = await rpc.request<{ state?: string; error?: string }>("localAgents.installStatus", { engineId });
				}
				if (st?.state === "installed") {
					await load(true);
					return { ok: true };
				}
				const message = st?.error ?? t("agents.localAgentsInstallFailed");
				pushActionToast({ kind: "error", message: t("agents.localAgentsInstallFailed"), details: message });
				return { ok: false, message };
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				pushActionToast({ kind: "error", message: t("agents.localAgentsInstallFailed"), details: message });
				return { ok: false, message };
			}
		},
		[rpc, load],
	);

	const uninstallAgent = useCallback(
		async (engineId: string): Promise<void> => {
			if (!rpc) return;
			closeMenu();
			setBusy(true);
			try {
				const res = await rpc.request<{ ok?: boolean; error?: string }>("localAgents.uninstallManaged", {
					engineId,
				});
				if (res?.ok) {
					await load(true);
				} else {
					pushActionToast({ kind: "error", message: t("agents.localAgentsSaveFailed"), details: res?.error });
				}
			} catch (error) {
				pushActionToast({
					kind: "error",
					message: t("agents.localAgentsSaveFailed"),
					details: error instanceof Error ? error.message : String(error),
				});
			} finally {
				setBusy(false);
			}
		},
		[rpc, load, closeMenu],
	);

	const saveCustom = useCallback(async (): Promise<void> => {
		if (!rpc || !form) return;
		setBusy(true);
		try {
			const args = form.argsText.split(/\s+/).filter(Boolean);
			const result = await rpc.request<{ entry: CustomEntry; list: CustomEntry[] }>("localAgents.customUpsert", {
				entry: {
					...(form.id ? { id: form.id } : {}),
					name: form.name.trim(),
					command: form.command.trim(),
					args,
					kind: form.kind,
				},
			});
			setCustom(result.list);
			setForm(null);
			await load(false);
		} catch (error) {
			pushActionToast({
				kind: "error",
				message: t("agents.localAgentsSaveFailed"),
				details: error instanceof Error ? error.message : String(error),
			});
		} finally {
			setBusy(false);
		}
	}, [rpc, form, load]);

	const removeCustom = useCallback(
		async (id: string): Promise<void> => {
			if (!rpc) return;
			setBusy(true);
			try {
				const result = await rpc.request<{ list: CustomEntry[] }>("localAgents.customRemove", { id });
				setCustom(result.list);
				await load(false);
			} catch (error) {
				pushActionToast({
					kind: "error",
					message: t("agents.localAgentsSaveFailed"),
					details: error instanceof Error ? error.message : String(error),
				});
			} finally {
				setBusy(false);
			}
		},
		[rpc, load],
	);

	const saveProfile = useCallback(async (): Promise<void> => {
		if (!rpc || !profileForm) return;
		setBusy(true);
		try {
			const result = await rpc.request<{
				entry?: { id?: string; engineId?: string; name?: string };
			}>("localAgents.profileUpsert", {
				entry: {
					engineId: profileForm.engineId,
					name: profileForm.name.trim(),
					...(profileForm.configDir.trim() ? { configDir: profileForm.configDir.trim() } : {}),
				},
			});
			const targetEngine = result?.entry?.engineId ?? profileForm.engineId;
			const createdProfileId = result?.entry?.id;
			const displayName = result?.entry?.name ?? profileForm.name.trim();
			setProfileForm(null);
			setProfileAdvancedOpen(false);
			const refreshedRows = await load(true);
			if (createdProfileId) {
				const newRowId = `${targetEngine}@${createdProfileId}`;
				const newRow = refreshedRows?.find(candidate => candidate.id === newRowId);
				const baseRow = refreshedRows?.find(candidate => candidate.id === targetEngine && !candidate.profileId);
				if (newRow?.loginFlow || baseRow?.loginFlow) {
					guidedLogin.begin(newRowId);
				} else if (newRow?.signIn) {
					copyWithFeedback(newRow.signIn, `signin:${newRowId}`, { silent: true });
					setTerminalLogin({
						id: newRowId,
						name: `${newRow.name} (${displayName})`,
						command: newRow.signIn,
					});
				}
			}
		} catch (error) {
			pushActionToast({
				kind: "error",
				message: t("agents.localAgentsSaveFailed"),
				details: error instanceof Error ? error.message : String(error),
			});
		} finally {
			setBusy(false);
		}
	}, [rpc, profileForm, load, guidedLogin, copyWithFeedback]);

	const removeProfile = useCallback(
		async (engineId: string, profileId: string): Promise<void> => {
			if (!rpc) return;
			closeMenu();
			setBusy(true);
			try {
				await rpc.request("localAgents.profileRemove", { engineId, profileId });
				setArmedProfile(null);
				await load(false);
			} catch (error) {
				pushActionToast({
					kind: "error",
					message: t("agents.localAgentsSaveFailed"),
					details: error instanceof Error ? error.message : String(error),
				});
			} finally {
				setBusy(false);
			}
		},
		[rpc, load, closeMenu],
	);

	const builtinRows = useMemo(() => (rows ?? []).filter(row => row.custom !== true), [rows]);
	const customRows = useMemo(() => (rows ?? []).filter(row => row.custom === true), [rows]);

	const { installedGroups, exploreBuiltinRows, profileEngines } = useMemo(() => {
		const baseInstalled: DetectedRow[] = [];
		const profilesByBase = new Map<string, DetectedRow[]>();
		const explore: DetectedRow[] = [];
		for (const row of builtinRows) {
			if (row.profileId) {
				const parentId = baseEngineIdOf(row.id);
				const list = profilesByBase.get(parentId) ?? [];
				list.push(row);
				profilesByBase.set(parentId, list);
			} else if (row.command) {
				baseInstalled.push(row);
			} else {
				explore.push(row);
			}
		}
		const groups: InstalledEngineGroup[] = baseInstalled.map(base => ({
			base,
			profiles: profilesByBase.get(base.id) ?? [],
		}));
		const attached = new Set(baseInstalled.map(b => b.id));
		for (const [parentId, profiles] of profilesByBase) {
			if (attached.has(parentId) || profiles.length === 0) continue;
			groups.push({ base: profiles[0]!, profiles: profiles.slice(1), isOrphan: true });
		}
		const canProfile = PROFILE_ENGINE_IDS.filter(id => baseInstalled.some(row => row.id === id));
		return { installedGroups: groups, exploreBuiltinRows: explore, profileEngines: canProfile };
	}, [builtinRows]);

	const filteredExploreRows = useMemo(() => {
		const q = exploreQuery.trim().toLowerCase();
		if (!q) return exploreBuiltinRows;
		return exploreBuiltinRows.filter(
			row =>
				row.name.toLowerCase().includes(q) ||
				row.id.toLowerCase().includes(q) ||
				(row.installSpec?.command?.toLowerCase().includes(q) ?? false) ||
				(row.installSpec?.unixCommand?.toLowerCase().includes(q) ?? false),
		);
	}, [exploreBuiltinRows, exploreQuery]);

	const updateByEngine = useMemo(() => {
		const map = new Map<string, CliUpdateRowView>();
		for (const item of updatesSnap.rows) map.set(item.engineId, item);
		return map;
	}, [updatesSnap.rows]);

	const runnableUpdates = useMemo(
		() => updatesSnap.rows.filter(r => !r.manual && r.state === "available"),
		[updatesSnap.rows],
	);

	if (rows === null) {
		return (
			<div className="gui-settings-group-card gui-schema-card local-agents-pane" data-local-agents="">
				<div className="local-agents-loading" role="status">
					<span className="local-agent-dot" data-state="off" aria-hidden="true" />
					<span>{loadError ?? t("agents.localAgentsLoading")}</span>
				</div>
			</div>
		);
	}

	const openProfileModal = (engineId?: string): void => {
		closeMenu();
		const target = engineId ?? profileEngines[0] ?? "claude";
		setProfileAdvancedOpen(false);
		setProfileForm({
			engineId: target,
			lockedEngine: Boolean(engineId),
			name: "",
			configDir: "",
		});
	};

	const renderMoreMenu = (row: DetectedRow, opts: { isProfile: boolean; canAddProfile: boolean }): ReactNode => {
		const isOpen = openMenuId === row.id;
		const canProbe = Boolean(row.command) && row.drivable !== false;
		const probeDisabledReason = !row.command
			? t("agents.localAgentsProbeNoBinary")
			: row.drivable === false
				? t("agents.localAgentsProbeNoDriver")
				: undefined;
		return (
			<>
				<Button
					variant="ghost"
					size="icon"
					className="local-agent-more-btn"
					ref={el => {
						if (el) menuAnchorsRef.current.set(row.id, el);
						else menuAnchorsRef.current.delete(row.id);
					}}
					aria-label={t("agents.localAgentsMoreActions")}
					aria-expanded={isOpen}
					data-local-agent-more={row.id}
					onClick={() => setOpenMenuId(prev => (prev === row.id ? null : row.id))}
				>
					<MoreHorizontal size={15} aria-hidden="true" />
				</Button>
				<MenuPopup
					open={isOpen}
					className="local-agent-more-menu"
					anchor={menuAnchorsRef.current.get(row.id) ?? null}
					portal
					align="right"
					onOpenChange={open => {
						if (!open && openMenuId === row.id) closeMenu();
					}}
				>
					<button
						type="button"
						className="local-agent-menu-item"
						disabled={busy || !canProbe}
						title={probeDisabledReason ?? t("agents.localAgentsProbeTest")}
						data-local-agent-probe={row.id}
						onClick={() => {
							closeMenu();
							void runHandshakeProbe(row);
						}}
					>
						<Plug size={13} aria-hidden="true" />
						<span>{t("agents.localAgentsProbeTest")}</span>
					</button>
					{opts.canAddProfile ? (
						<button
							type="button"
							className="local-agent-menu-item"
							disabled={busy}
							data-local-agent-add-profile-for={row.id}
							onClick={() => openProfileModal(row.id)}
						>
							<UserPlus size={13} aria-hidden="true" />
							<span>{t("agents.localAgentAddProfile")}</span>
						</button>
					) : null}
					{row.signedIn === true && row.loginFlow ? (
						<button
							type="button"
							className="local-agent-menu-item"
							disabled={busy}
							data-local-agent-guided-relogin={row.id}
							onClick={() => {
								closeMenu();
								guidedLogin.begin(row.id);
							}}
						>
							<LogIn size={13} aria-hidden="true" />
							<span>{t("agents.localLoginAgain")}</span>
						</button>
					) : null}
					{row.signedIn === true && row.logoutGuided ? (
						<button
							type="button"
							className="local-agent-menu-item"
							disabled={busy}
							data-local-agent-guided-logout={row.id}
							onClick={() => {
								closeMenu();
								void guidedLogin.logout(row.id).then(ok => {
									if (ok) void load(true);
								});
							}}
						>
							<LogOut size={13} aria-hidden="true" />
							<span>{t("agents.localLoginLogout")}</span>
						</button>
					) : null}
					{row.installOrigin === "managed" && !opts.isProfile ? (
						<>
							<div className="local-agent-menu-sep" role="separator" />
							<button
								type="button"
								className="local-agent-menu-item is-danger"
								disabled={busy}
								data-local-agent-uninstall={row.id}
								onClick={() => void uninstallAgent(row.id)}
							>
								<Trash2 size={13} aria-hidden="true" />
								<span>{t("agents.localAgentsUninstall")}</span>
							</button>
						</>
					) : null}
					{opts.isProfile && row.profileId ? (
						<>
							<div className="local-agent-menu-sep" role="separator" />
							<button
								type="button"
								className="local-agent-menu-item is-danger"
								disabled={busy}
								data-local-agent-profile-remove={row.id}
								onClick={() => {
									if (armedProfile === row.id) {
										void removeProfile(baseEngineIdOf(row.id), row.profileId as string);
									} else {
										setArmedProfile(row.id);
									}
								}}
							>
								<Trash2 size={13} aria-hidden="true" />
								<span>
									{armedProfile === row.id
										? t("agents.localAgentProfileDeleteArmed")
										: t("agents.localAgentProfileDelete")}
								</span>
							</button>
						</>
					) : null}
				</MenuPopup>
			</>
		);
	};

	const activeLoginTargetId = guidedLogin.state
		? guidedLogin.state.profileId && !guidedLogin.state.engineId.includes("@")
			? `${guidedLogin.state.engineId}@${guidedLogin.state.profileId}`
			: guidedLogin.state.engineId
		: null;

	const renderPrimaryCta = (row: DetectedRow, cliUpdate?: CliUpdateRowView): ReactNode => {
		if (cliUpdate && cliUpdate.state !== "updated") {
			const updateCopied = copiedKey === `update:${row.id}`;
			return cliUpdate.manual ? (
				<Button
					size="xs"
					variant="secondary"
					data-local-agent-update-copy={row.id}
					onClick={() => copyWithFeedback(cliUpdate.command, `update:${row.id}`)}
				>
					{updateCopied ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
					<span>{updateCopied ? t("agents.localAgentsCommandCopied") : t("agents.localAgentsCopyUpdateCmd")}</span>
				</Button>
			) : (
				<FeedbackActionButton
					size="xs"
					variant="primary"
					idleLabel={t("agents.localAgentsUpdateTo", { version: cliUpdate.latest })}
					loadingLabel={
						cliUpdate.state === "waiting" ? t("agents.localAgentsWaitingTurn") : t("agents.localAgentsUpdating")
					}
					successLabel={t("agents.localAgentsUpdatedTo", { version: cliUpdate.latest })}
					errorLabel={t("agents.localAgentsUpdateFailed")}
					idleIcon={DownloadIconData}
					disabled={busy || cliUpdate.state === "updating" || cliUpdate.state === "waiting"}
					dataAttrs={{ "data-local-agent-update": row.id }}
					onAction={() => runCliUpdate(cliUpdate.key)}
				/>
			);
		}
		if (row.signedIn === false) {
			if (row.loginFlow) {
				return (
					<Button
						size="xs"
						variant="primary"
						data-local-agent-guided-signin={row.id}
						disabled={busy}
						onClick={() => guidedLogin.begin(row.id)}
					>
						{t("agents.localLoginGuided")}
					</Button>
				);
			}
			if (row.signIn) {
				return (
					<Button
						size="xs"
						variant="primary"
						data-local-agent-signin-copy={row.id}
						onClick={() => openTerminalLogin(row)}
					>
						{t("agents.botEngineSignIn")}
					</Button>
				);
			}
		}
		if (row.signedIn === null) {
			if (row.loginFlow) {
				return (
					<Button
						size="xs"
						variant="secondary"
						data-local-agent-guided-signin={row.id}
						disabled={busy}
						onClick={() => guidedLogin.begin(row.id)}
					>
						{t("agents.localLoginGuided")}
					</Button>
				);
			}
			if (row.signIn) {
				return (
					<Button
						size="xs"
						variant="secondary"
						data-local-agent-signin-copy={row.id}
						onClick={() => openTerminalLogin(row)}
					>
						{t("agents.botEngineSignIn")}
					</Button>
				);
			}
		}
		return null;
	};

	const renderInstalledRow = (row: DetectedRow, opts: { isProfile: boolean }): ReactNode => {
		const isProfile = opts.isProfile;
		const cliUpdate = !isProfile ? updateByEngine.get(row.id) : undefined;
		const probe = probeResults[row.id];
		const models = row.models?.length ?? 0;
		const canAddProfile =
			!isProfile && (PROFILE_ENGINE_IDS as readonly string[]).includes(row.id) && Boolean(row.command);
		const displayName = isProfile ? (row.profileName ?? row.profileId ?? row.name) : row.name;
		const loginActive = activeLoginTargetId === row.id;

		return (
			<div
				key={row.id}
				className={isProfile ? "local-agent-subrow-wrap" : "local-agent-row-wrap"}
				data-local-agent-row={row.id}
				data-state={rowState(row)}
			>
				<LocalAgentQuotaRow rpc={rpc} row={row}>
					<div className={`local-agent-row-inner${isProfile ? " local-agent-subrow" : ""}`}>
						{isProfile ? (
							<span className="local-agent-sub-connector" aria-hidden="true" />
						) : (
							<span className="local-agent-logo-tile" aria-hidden="true">
								<LocalEngineIcon engineId={row.id} name={row.name} size={18} />
							</span>
						)}
						<div className="local-agent-main">
							<span className="local-agent-name">
								<span>{displayName}</span>
								{!isProfile && row.installOrigin === "managed" ? (
									<span className="local-agent-origin-badge" data-local-agent-origin="managed">
										{t("agents.localAgentsOriginManaged")}
									</span>
								) : null}
								{cliUpdate && cliUpdate.state !== "updated" ? (
									<span
										className="local-agent-update-badge"
										data-local-agent-update-badge={row.id}
										data-state={cliUpdate.state}
									>
										{t("tools.localAgentUpdateArrow", { version: cliUpdate.latest })}
									</span>
								) : null}
								{cliUpdate?.state === "updated" ? (
									<span className="local-agent-update-badge" data-state="updated">
										{t("agents.localAgentsUpdatedTo", { version: cliUpdate.version ?? cliUpdate.latest })}
									</span>
								) : null}
							</span>
							<span className="local-agent-meta">
								{!isProfile ? <span className="tabular-nums">{formatVersion(row)}</span> : null}
								{models > 0 ? <span>{t("agents.localAgentsModels", { count: models })}</span> : null}
								{row.accountLabel ? <span className="local-agent-account">{row.accountLabel}</span> : null}
								{row.drivable === false ? (
									<span className="is-muted">{t("agents.botEngineNoDriver")}</span>
								) : null}
							</span>
							{probe ? <ProbeResultStrip probe={probe} dataAttrId={row.id} /> : null}
						</div>
						<div className="local-agent-side">
							<span className="local-agent-status-pill" data-state={rowState(row)}>
								<span className="local-agent-dot" data-state={rowState(row)} aria-hidden="true" />
								{signInLabel(row)}
							</span>
							<div className="local-agent-actions">
								{renderPrimaryCta(row, cliUpdate)}
								{renderMoreMenu(row, { isProfile, canAddProfile })}
							</div>
						</div>
					</div>
				</LocalAgentQuotaRow>
				{loginActive && guidedLogin.state ? (
					<div className="local-agent-inline-login">
						<GuidedLoginPanel
							state={guidedLogin.state}
							onSubmit={value => guidedLogin.submit(value)}
							onCancel={() => guidedLogin.cancel()}
							onRetry={() => guidedLogin.begin(row.id)}
							onDismiss={() => {
								const completed = guidedLogin.state?.phase === "complete";
								guidedLogin.dismiss();
								if (completed) void load(true);
							}}
						/>
					</div>
				) : null}
			</div>
		);
	};

	const renderCustomRow = (entry: CustomEntry): ReactNode => {
		const row: DetectedRow = customRows.find(candidate => candidate.id === entry.id) ?? {
			id: entry.id,
			name: entry.name,
			kind: entry.kind,
			detected: false,
			signedIn: null,
			loginState: null,
			drivable: false,
			custom: true,
		};
		const cmdLine = [entry.command, ...entry.args].join(" ").trim();
		const probe = probeResults[entry.id];
		const canProbe = Boolean(row.command) && row.drivable !== false;
		return (
			<li
				key={entry.id}
				className="local-agent-group"
				data-local-agent-row={entry.id}
				data-state={rowState(row)}
				data-custom="true"
			>
				<div className="local-agent-row-inner">
					<span className="local-agent-logo-tile" aria-hidden="true">
						<LocalEngineIcon engineId={entry.id} name={entry.name} size={18} />
					</span>
					<div className="local-agent-main">
						<span className="local-agent-name">
							<span>{entry.name}</span>
							<span className="local-agent-origin-badge">{kindShortLabel(entry.kind)}</span>
						</span>
						<span className="local-agent-meta">
							<code className="local-agent-cmd-mono">{cmdLine}</code>
							{row.command ? <span className="tabular-nums">{formatVersion(row)}</span> : null}
						</span>
						{probe ? <ProbeResultStrip probe={probe} dataAttrId={entry.id} /> : null}
					</div>
					<div className="local-agent-side">
						<div className="local-agent-actions">
							{canProbe ? (
								<FeedbackActionButton
									size="xs"
									variant="ghost"
									idleLabel={t("agents.localAgentsProbeTest")}
									loadingLabel={t("agents.localAgentsProbeTesting")}
									successLabel={t("agents.localAgentsProbeOk")}
									errorLabel={t("agents.localAgentsProbeFailed")}
									idleIcon={PlugIconData}
									disabled={busy}
									dataAttrs={{ "data-local-agent-probe": entry.id }}
									onAction={() => runHandshakeProbe(row)}
								/>
							) : null}
							<Button
								size="xs"
								variant="ghost"
								disabled={busy}
								onClick={() =>
									setForm({
										id: entry.id,
										name: entry.name,
										command: entry.command,
										argsText: entry.args.join(" "),
										kind: entry.kind,
									})
								}
								data-local-agent-edit={entry.id}
							>
								<Pencil size={12} aria-hidden="true" />
								<span>{t("agents.localAgentsEdit")}</span>
							</Button>
							<Button
								size="xs"
								variant="ghost"
								disabled={busy}
								onClick={() => void removeCustom(entry.id)}
								data-local-agent-delete={entry.id}
							>
								<Trash2 size={12} aria-hidden="true" />
								<span>{t("agents.localAgentsDelete")}</span>
							</Button>
						</div>
					</div>
				</div>
			</li>
		);
	};

	const lockedEngineRow = profileForm
		? builtinRows.find(candidate => candidate.id === profileForm.engineId && !candidate.profileId)
		: undefined;
	const selectedProfileEngineRow = profileForm
		? builtinRows.find(candidate => candidate.id === profileForm.engineId && !candidate.profileId)
		: undefined;

	return (
		<div className="gui-settings-group-card gui-schema-card local-agents-pane" data-local-agents="">
			<div className="local-agents-header">
				<Segmented<LocalAgentsView>
					className="gui-seg--compact"
					ariaLabel={t("agents.localAgentsTabsLabel")}
					value={activeView}
					onChange={setActiveView}
					data-local-agents-tabs=""
					options={[
						{
							value: "installed",
							label: t("agents.localAgentsViewInstalled", { count: installedGroups.length }),
						},
						{ value: "explore", label: t("agents.localAgentsViewExplore", { count: exploreBuiltinRows.length }) },
						{ value: "custom", label: t("agents.localAgentsViewCustom", { count: custom.length }) },
					]}
				/>
				<div className="local-agents-header-actions">
					{runnableUpdates.length > 0 && updatesCtrl ? (
						<Button
							size="xs"
							variant="primary"
							disabled={busy || updatesSnap.checking}
							onClick={() => void updatesCtrl.startAll()}
							data-local-agent-update-all=""
						>
							{t("agents.localAgentsUpdateAll", { count: runnableUpdates.length })}
						</Button>
					) : null}
					<Button
						variant="ghost"
						size="xs"
						disabled={busy || updatesSnap.checking}
						onClick={() => void refreshAll()}
						data-local-agent-refresh=""
					>
						<RefreshCw
							size={12}
							className={busy || updatesSnap.checking ? "gui-spin" : undefined}
							aria-hidden="true"
						/>
						<span>{t("agents.localAgentsRefreshAll")}</span>
					</Button>
				</div>
			</div>

			<HeightMorph
				morphKey={`${activeView}:${installedGroups.length}:${filteredExploreRows.length}:${custom.length}`}
			>
				{activeView === "installed" ? (
					installedGroups.length > 0 ? (
						<ul className="local-agent-groups" data-local-agent-rows="">
							{installedGroups.map(group => (
								<li key={group.base.id} className="local-agent-group">
									{renderInstalledRow(group.base, { isProfile: Boolean(group.isOrphan) })}
									{group.profiles.length > 0 ? (
										<div className="local-agent-sublist" data-local-agent-sublist={group.base.id}>
											{group.profiles.map(profileRow => renderInstalledRow(profileRow, { isProfile: true }))}
										</div>
									) : null}
								</li>
							))}
						</ul>
					) : (
						<div className="local-agents-empty local-agents-empty--action" data-local-agent-empty="">
							<span>{t("agents.localAgentsNoneInstalled")}</span>
							<Button
								size="xs"
								variant="primary"
								data-local-agent-go-explore=""
								onClick={() => setActiveView("explore")}
							>
								{t("agents.localAgentsEmptyExploreCta")}
							</Button>
						</div>
					)
				) : null}

				{activeView === "explore" ? (
					<div className="local-agents-explore-view" data-local-agent-explore-view="">
						<div className="local-agent-explore-toolbar">
							<SearchField
								value={exploreQuery}
								onChange={setExploreQuery}
								placeholder={t("agents.localAgentsSearchPlaceholder")}
								className="local-agents-search"
								size="compact"
							/>
							<span className="local-agent-explore-count tabular-nums">
								{filteredExploreRows.length} / {exploreBuiltinRows.length}
							</span>
						</div>
						{filteredExploreRows.length > 0 ? (
							<div className="local-agent-explore-grid" data-local-agent-explore-rows="">
								{filteredExploreRows.map(row => {
									const displayCmd = row.installSpec?.command ?? row.installSpec?.unixCommand;
									const copyId = `explore:${row.id}`;
									const isCopied = copiedKey === copyId;
									const subtitle = row.installSpec?.canManagedInstall
										? t("agents.localAgentsManagedInstallHint")
										: row.installSpec?.command
											? t("agents.localAgentsManualInstallHint")
											: row.installSpec?.unixCommand
												? t("agents.localAgentsUnixOnlyHint")
												: t("agents.localAgentsDocsOnlyHint");
									return (
										<article key={row.id} className="local-agent-explore-card" data-local-agent-row={row.id}>
											<div className="local-agent-explore-card-head">
												<span
													className="local-agent-logo-tile local-agent-logo-tile--lg"
													aria-hidden="true"
												>
													<LocalEngineIcon engineId={row.id} name={row.name} size={20} />
												</span>
												<div className="local-agent-explore-id">
													<div className="local-agent-name">{row.name}</div>
													<div className="local-agent-explore-hint">{subtitle}</div>
												</div>
											</div>
											{displayCmd ? (
												<div className="local-agent-cmd-strip" data-local-agent-cmd-strip={row.id}>
													<code className="local-agent-cmd-code" title={displayCmd}>
														{displayCmd}
													</code>
													<button
														type="button"
														className="local-agent-cmd-copy"
														title={
															isCopied
																? t("agents.localAgentsCommandCopied")
																: t("agents.localAgentsCopyCommand")
														}
														aria-label={t("agents.localAgentsCopyCommand")}
														data-local-agent-cmd-copy={row.id}
														onClick={() => copyWithFeedback(displayCmd, copyId)}
													>
														{isCopied ? (
															<Check size={12} aria-hidden="true" />
														) : (
															<Copy size={12} aria-hidden="true" />
														)}
													</button>
												</div>
											) : null}
											<div className="local-agent-explore-card-foot">
												{row.installSpec?.canManagedInstall ? (
													<FeedbackActionButton
														size="xs"
														variant="primary"
														idleLabel={t("agents.localAgentsInstall")}
														loadingLabel={t("agents.localAgentsInstalling")}
														successLabel={t("agents.localAgentsInstalled")}
														errorLabel={t("agents.localAgentsInstallFailed")}
														idleIcon={DownloadIconData}
														disabled={busy}
														dataAttrs={{ "data-local-agent-install": row.id }}
														onAction={() => installAgent(row.id)}
													/>
												) : displayCmd ? (
													<Button
														size="xs"
														variant="secondary"
														data-local-agent-install-copy={row.id}
														onClick={() => copyWithFeedback(displayCmd, copyId)}
													>
														{isCopied ? (
															<Check size={12} aria-hidden="true" />
														) : (
															<Copy size={12} aria-hidden="true" />
														)}
														<span>
															{isCopied
																? t("agents.localAgentsCommandCopied")
																: t("agents.localAgentsCopyInstallCmd")}
														</span>
													</Button>
												) : null}
												{row.installSpec?.docsUrl ? (
													<a
														className={`gui-btn gui-btn--xs ${displayCmd ? "gui-btn--ghost" : "gui-btn--secondary"} local-agent-docs-link`}
														href={row.installSpec.docsUrl}
														target="_blank"
														rel="noopener noreferrer"
														data-local-agent-docs={row.id}
													>
														<span>
															{displayCmd
																? t("agents.localAgentsOpenDocs")
																: t("agents.localAgentsOpenInstallGuide")}
														</span>
														<ExternalLink size={11} aria-hidden="true" />
													</a>
												) : null}
											</div>
										</article>
									);
								})}
							</div>
						) : (
							<div className="local-agents-empty">{t("agents.localAgentsSearchEmpty")}</div>
						)}
					</div>
				) : null}

				{activeView === "custom" ? (
					<div className="local-agents-custom-view" data-local-agent-custom-view="">
						<div className="local-agents-custom-head">
							<span className="local-agents-section-title">{t("agents.localAgentsCustomSection")}</span>
							<Button
								size="xs"
								variant="primary"
								disabled={busy}
								onClick={() => setForm({ name: "", command: "", argsText: "", kind: "acp" })}
								data-local-agent-add=""
							>
								<Plus size={12} aria-hidden="true" />
								<span>{t("agents.localAgentsAddCustom")}</span>
							</Button>
						</div>

						{custom.length > 0 ? (
							<ul className="local-agent-groups" data-local-agent-custom-rows="">
								{custom.map(entry => renderCustomRow(entry))}
							</ul>
						) : (
							<div className="local-agents-empty">{t("agents.localAgentsCustomEmpty")}</div>
						)}

						<div className="local-agent-presets" data-local-agent-presets="">
							<div className="local-agent-presets-head">
								<span className="local-agent-presets-title">{t("agents.localAgentsPresetsTitle")}</span>
								<span className="local-agent-presets-hint">{t("agents.localAgentsPresetsHint")}</span>
							</div>
							<div className="local-agent-presets-list">
								{ACP_QUICK_PRESETS.map(preset => (
									<button
										key={preset.id}
										type="button"
										className="local-agent-preset-chip"
										disabled={busy}
										data-local-agent-preset={preset.id}
										onClick={() => applyPreset(preset)}
									>
										<span>{preset.name}</span>
										<span className="local-agent-preset-chip-cmd">
											{[preset.command, ...preset.args].join(" ")}
										</span>
									</button>
								))}
							</div>
						</div>
					</div>
				) : null}
			</HeightMorph>

			<DialogFrame
				open={profileForm !== null}
				onClose={() => {
					setProfileForm(null);
					setProfileAdvancedOpen(false);
				}}
				className="gui-dialog--local-agent"
				label={
					profileForm?.lockedEngine && lockedEngineRow
						? t("agents.localAgentsAddProfileFor", { name: lockedEngineRow.name })
						: t("agents.localAgentAddProfile")
				}
			>
				<div className="gui-dialog-head">
					<div className="text-[14px] font-medium">
						{profileForm?.lockedEngine && lockedEngineRow
							? t("agents.localAgentsAddProfileFor", { name: lockedEngineRow.name })
							: t("agents.localAgentAddProfile")}
					</div>
					<Button
						variant="ghost"
						size="icon"
						aria-label={t("settings.close")}
						onClick={() => {
							setProfileForm(null);
							setProfileAdvancedOpen(false);
						}}
					>
						<Icon name="close" className="h-3.5 w-3.5" />
					</Button>
				</div>
				{profileForm ? (
					<form
						className="local-agent-dialog-form"
						data-local-agent-profile-form=""
						onSubmit={event => {
							event.preventDefault();
							void saveProfile();
						}}
					>
						<div className="local-agent-dialog-body">
							{profileForm.lockedEngine && lockedEngineRow ? (
								<div className="local-agent-dialog-engine">
									<span className="local-agent-logo-tile" aria-hidden="true">
										<LocalEngineIcon engineId={lockedEngineRow.id} name={lockedEngineRow.name} size={18} />
									</span>
									<span className="local-agent-name">{lockedEngineRow.name}</span>
								</div>
							) : (
								<label className="local-agent-field">
									<span>{t("agents.localAgentsKind")}</span>
									<div data-local-agent-profile-form-engine="">
										<GuiSelect
											ariaLabel={t("agents.localAgentsKind")}
											value={profileForm.engineId}
											onChange={engineId => setProfileForm({ ...profileForm, engineId })}
											options={profileEngines.map(id => ({
												value: id,
												label: builtinRows.find(row => row.id === id)?.name ?? id,
											}))}
										/>
									</div>
								</label>
							)}
							<p className="local-agent-dialog-desc">
								{selectedProfileEngineRow?.loginFlow
									? t("agents.localAgentsProfileOAuthDesc")
									: t("agents.localAgentsProfileManualDesc")}
							</p>
							<label className="local-agent-field">
								<span>{t("agents.localAgentProfileName")}</span>
								<input
									className="gui-input"
									autoFocus
									value={profileForm.name}
									placeholder={t("agents.localAgentsProfileNamePlaceholder")}
									onChange={event => setProfileForm({ ...profileForm, name: event.target.value })}
									data-local-agent-profile-form-name=""
								/>
							</label>
							<Disclosure
								className="local-agent-advanced-disclosure"
								summaryClassName="local-agent-advanced-summary"
								open={profileAdvancedOpen}
								onOpenChange={setProfileAdvancedOpen}
								summary={
									<>
										<ChevronRight size={13} className="local-agent-disclosure-chev" aria-hidden="true" />
										<span>{t("agents.localAgentsProfileAdvancedDir")}</span>
									</>
								}
							>
								<label className="local-agent-field local-agent-advanced-body">
									<span>{t("agents.localAgentProfileDir")}</span>
									<input
										className="gui-input"
										value={profileForm.configDir}
										onChange={event => setProfileForm({ ...profileForm, configDir: event.target.value })}
										placeholder={t("agents.localAgentProfileDirAuto")}
										data-local-agent-profile-form-dir=""
									/>
								</label>
							</Disclosure>
						</div>
						<div className="local-agent-dialog-foot">
							<Button
								size="xs"
								variant="ghost"
								disabled={busy}
								onClick={() => {
									setProfileForm(null);
									setProfileAdvancedOpen(false);
								}}
								data-local-agent-profile-form-cancel=""
							>
								{t("agents.localAgentsCancel")}
							</Button>
							<Button
								type="submit"
								variant="primary"
								size="xs"
								disabled={busy || !profileForm.name.trim()}
								data-local-agent-profile-form-save=""
							>
								{t("agents.localAgentsCreateAndSignIn")}
							</Button>
						</div>
					</form>
				) : null}
			</DialogFrame>

			<DialogFrame
				open={terminalLogin !== null}
				onClose={() => setTerminalLogin(null)}
				className="gui-dialog--local-agent"
				label={terminalLogin ? t("agents.localAgentsTerminalLoginTitle", { name: terminalLogin.name }) : ""}
			>
				<div className="gui-dialog-head">
					<div className="local-agent-dialog-title-row">
						<Terminal size={15} aria-hidden="true" />
						<span className="text-[14px] font-medium">
							{terminalLogin ? t("agents.localAgentsTerminalLoginTitle", { name: terminalLogin.name }) : ""}
						</span>
					</div>
					<Button
						variant="ghost"
						size="icon"
						aria-label={t("settings.close")}
						onClick={() => setTerminalLogin(null)}
					>
						<Icon name="close" className="h-3.5 w-3.5" />
					</Button>
				</div>
				{terminalLogin ? (
					<div className="local-agent-dialog-form" data-local-agent-terminal-login-dialog="">
						<div className="local-agent-dialog-body">
							<p className="local-agent-dialog-desc">{t("agents.localAgentsTerminalLoginDesc")}</p>
							<div className="local-agent-cmd-strip local-agent-cmd-strip--modal">
								<code className="local-agent-cmd-code" data-local-agent-terminal-login-cmd="">
									{terminalLogin.command}
								</code>
								<button
									type="button"
									className="local-agent-cmd-copy"
									title={
										copiedKey === `signin:${terminalLogin.id}`
											? t("agents.localAgentsCommandCopied")
											: t("agents.localAgentsCopyCommand")
									}
									aria-label={t("agents.localAgentsCopyCommand")}
									data-local-agent-terminal-login-copy=""
									onClick={() => copyWithFeedback(terminalLogin.command, `signin:${terminalLogin.id}`)}
								>
									{copiedKey === `signin:${terminalLogin.id}` ? (
										<Check size={12} aria-hidden="true" />
									) : (
										<Copy size={12} aria-hidden="true" />
									)}
								</button>
							</div>
						</div>
						<div className="local-agent-dialog-foot">
							<Button
								size="xs"
								variant="ghost"
								onClick={() => copyWithFeedback(terminalLogin.command, `signin:${terminalLogin.id}`)}
							>
								{copiedKey === `signin:${terminalLogin.id}` ? (
									<Check size={12} aria-hidden="true" />
								) : (
									<Copy size={12} aria-hidden="true" />
								)}
								<span>
									{copiedKey === `signin:${terminalLogin.id}`
										? t("agents.localAgentsCommandCopied")
										: t("agents.localAgentsCopyCommand")}
								</span>
							</Button>
							<Button
								size="xs"
								variant="primary"
								data-local-agent-terminal-login-done=""
								onClick={() => {
									setTerminalLogin(null);
									void load(true);
								}}
							>
								{t("agents.localAgentsTerminalLoginDone")}
							</Button>
						</div>
					</div>
				) : null}
			</DialogFrame>

			<DialogFrame
				open={form !== null}
				onClose={() => setForm(null)}
				className="gui-dialog--local-agent"
				label={form?.id ? t("agents.localAgentsEditCustom") : t("agents.localAgentsAddCustom")}
			>
				<div className="gui-dialog-head">
					<div className="text-[14px] font-medium">
						{form?.id ? t("agents.localAgentsEditCustom") : t("agents.localAgentsAddCustom")}
					</div>
					<Button variant="ghost" size="icon" aria-label={t("settings.close")} onClick={() => setForm(null)}>
						<Icon name="close" className="h-3.5 w-3.5" />
					</Button>
				</div>
				{form ? (
					<form
						className="local-agent-dialog-form"
						data-local-agent-form=""
						onSubmit={event => {
							event.preventDefault();
							void saveCustom();
						}}
					>
						<div className="local-agent-dialog-body">
							{!form.id ? (
								<div className="local-agent-presets-list local-agent-presets-list--compact">
									{ACP_QUICK_PRESETS.map(preset => (
										<button
											key={preset.id}
											type="button"
											className="local-agent-preset-chip"
											disabled={busy}
											data-local-agent-preset-dialog={preset.id}
											onClick={() => applyPreset(preset)}
										>
											<span>{preset.name}</span>
										</button>
									))}
								</div>
							) : null}
							<div className="local-agent-form-grid">
								<label className="local-agent-field">
									<span>{t("agents.localAgentsName")}</span>
									<input
										className="gui-input"
										autoFocus
										value={form.name}
										placeholder={t("agents.localAgentsNamePlaceholder")}
										onChange={event => setForm({ ...form, name: event.target.value })}
										data-local-agent-form-name=""
									/>
								</label>
								<label className="local-agent-field">
									<span>{t("agents.localAgentsCommand")}</span>
									<input
										className="gui-input"
										value={form.command}
										placeholder={t("agents.localAgentsCommandPlaceholder")}
										onChange={event => setForm({ ...form, command: event.target.value })}
										data-local-agent-form-command=""
									/>
								</label>
								<label className="local-agent-field">
									<span>{t("agents.localAgentsArgs")}</span>
									<input
										className="gui-input"
										value={form.argsText}
										onChange={event => setForm({ ...form, argsText: event.target.value })}
										placeholder={t("agents.localAgentsArgsPlaceholder")}
										data-local-agent-form-args=""
									/>
								</label>
								<label className="local-agent-field">
									<span>{t("agents.localAgentsKind")}</span>
									<div data-local-agent-form-kind="">
										<GuiSelect
											ariaLabel={t("agents.localAgentsKind")}
											value={form.kind}
											onChange={kind => setForm({ ...form, kind })}
											options={KIND_OPTIONS.map(option => ({
												value: option.value,
												label: t(option.labelKey as never),
											}))}
										/>
									</div>
								</label>
							</div>
						</div>
						<div className="local-agent-dialog-foot">
							<Button
								size="xs"
								variant="ghost"
								disabled={busy}
								onClick={() => setForm(null)}
								data-local-agent-form-cancel=""
							>
								{t("agents.localAgentsCancel")}
							</Button>
							<Button
								type="submit"
								variant="primary"
								size="xs"
								disabled={busy || !form.name.trim() || !form.command.trim()}
								data-local-agent-form-save=""
							>
								{t("agents.localAgentsSave")}
							</Button>
						</div>
					</form>
				) : null}
			</DialogFrame>
		</div>
	);
}
