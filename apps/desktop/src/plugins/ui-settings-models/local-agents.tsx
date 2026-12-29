/**
 * Local agents pane (Settings → Models → Local agents tab).
 *
 * Detection, sign-in, named-account profiles and custom ACP/Codex/Claude
 * entries. Rows are compact: status dot, monogram, name/account and a short
 * meta line (version, driver, model count); actions stay on the row's right
 * side. The daemon owns probing and login flows; this pane only renders the
 * rows and sends `localAgents.*` RPCs.
 */
import type { RpcClient } from "@musepi/client-core";
import { t } from "@musepi/client-core";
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
import { GuidedLoginPanel, useLocalAgentLogin } from "@musepi/client-ui-agents/src/client/model-picker";
import { LocalAgentQuotaPopoverCard } from "@musepi/client-ui-composer/src/composer/QuotaDisplay";
import { Button, Disclosure, GuiSelect, useFloatingMenu } from "@musepi/client-ui-primitives";
import { Download as DownloadIconData, Plug as PlugIconData, Trash2 as TrashIconData } from "lucide";
import { type ReactNode, useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { type LocalAgentProbeResult, ProbeResultStrip } from "../../components/composer/WorkbenchEngineSwitcher";
import { FeedbackActionButton } from "../../components/FeedbackActionButton";
import "../../styles/gui-acp-switcher.css";

const EMPTY_CATALOG_SNAPSHOT: LocalAgentsSnapshot = {
	rows: [],
	loaded: false,
	loading: false,
	refreshing: false,
	error: null,
	fromPersistence: false,
};

const NOOP_CATALOG_SUBSCRIBE = (): (() => void) => () => {};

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
};

const PROFILE_ENGINE_IDS = ["claude", "codex", "devin", "cursor", "grok", "antigravity"] as const;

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
		(listener: () => void) => (controller ? controller.subscribe(listener) : NOOP_CATALOG_SUBSCRIBE()),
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

function BadgeChip({ badge }: { badge?: { glyph: string; ink: string } }): ReactNode {
	if (!badge) return null;
	return (
		<span className="local-agent-badge" data-ink={badge.ink} data-local-agent-badge={badge.glyph} aria-hidden="true">
			{badge.glyph}
		</span>
	);
}

function kindLabel(kind: string): string {
	if (kind === "codex") return t("agents.localAgentsKindCodex");
	if (kind === "claude") return t("agents.localAgentsKindClaude");
	return t("agents.localAgentsKindAcp");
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

function modelCount(row: DetectedRow | undefined): number {
	return row?.models?.length ?? 0;
}

interface FormState {
	id?: string;
	name: string;
	command: string;
	argsText: string;
	kind: string;
}

export function LocalAgentsPane({ rpc }: { rpc: RpcClient | null }): ReactNode {
	const guidedLogin = useLocalAgentLogin(rpc);
	const catalog = rpc ? getLocalAgentsController(rpc) : null;
	const subscribeCatalog = useCallback(
		(listener: () => void) => (catalog ? catalog.subscribe(listener) : NOOP_CATALOG_SUBSCRIBE()),
		[catalog],
	);
	const getCatalogSnapshot = useCallback(() => (catalog ? catalog.getSnapshot() : EMPTY_CATALOG_SNAPSHOT), [catalog]);
	const catalogSnap = useSyncExternalStore(subscribeCatalog, getCatalogSnapshot, getCatalogSnapshot);
	const updatesCtrl = rpc ? getLocalAgentUpdatesController(rpc) : null;
	const subscribeUpdates = useCallback(
		(listener: () => void) => (updatesCtrl ? updatesCtrl.subscribe(listener) : NOOP_CATALOG_SUBSCRIBE()),
		[updatesCtrl],
	);
	const getUpdatesSnapshot = useCallback(
		() => (updatesCtrl ? updatesCtrl.getSnapshot() : EMPTY_UPDATES_SNAPSHOT),
		[updatesCtrl],
	);
	const updatesSnap = useSyncExternalStore(subscribeUpdates, getUpdatesSnapshot, getUpdatesSnapshot);
	const rows = catalogSnap.loaded || catalogSnap.rows.length > 0 ? catalogSnap.rows : null;
	const [custom, setCustom] = useState<CustomEntry[]>([]);
	const [busy, setBusy] = useState(false);
	const [form, setForm] = useState<FormState | null>(null);
	const [loadError, setLoadError] = useState<string | null>(null);
	const [profileForm, setProfileForm] = useState<{ engineId: string; name: string; configDir: string } | null>(null);
	const [armedProfile, setArmedProfile] = useState<string | null>(null);
	const [probeResults, setProbeResults] = useState<Record<string, LocalAgentProbeResult>>({});
	const [exploreOverride, setExploreOverride] = useState<boolean | null>(null);
	const aliveRef = useRef(true);
	useEffect(() => {
		aliveRef.current = true;
		return () => {
			aliveRef.current = false;
		};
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
		async (refresh = false): Promise<void> => {
			if (!rpc || !catalog) return;
			setBusy(true);
			setLoadError(null);
			try {
				const nextCatalog = await catalog.load({ refresh });
				if (nextCatalog.error) {
					setLoadError(nextCatalog.error);
					pushActionToast({ kind: "error", message: t("agents.localAgentsLoadFailed") });
					return;
				}
				const stored = await rpc.request<CustomEntry[]>("localAgents.customList", {});
				setCustom(Array.isArray(stored) ? stored : []);
			} catch (error) {
				setLoadError(error instanceof Error ? error.message : String(error));
				pushActionToast({ kind: "error", message: t("agents.localAgentsLoadFailed") });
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

	const checkUpdates = useCallback(async (): Promise<void> => {
		if (!updatesCtrl) return;
		const found = await updatesCtrl.load({ fresh: true });
		if (found.length === 0) {
			pushActionToast({ kind: "info", message: t("agents.localAgentsUpToDate") });
		}
	}, [updatesCtrl]);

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
		async (engineId: string): Promise<{ ok: boolean; message?: string }> => {
			if (!rpc) return { ok: false };
			try {
				const res = await rpc.request<{ ok?: boolean; error?: string }>("localAgents.uninstallManaged", {
					engineId,
				});
				if (res?.ok) {
					await load(true);
					return { ok: true };
				}
				return { ok: false, message: res?.error };
			} catch (error) {
				return { ok: false, message: error instanceof Error ? error.message : String(error) };
			}
		},
		[rpc, load],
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
			await rpc.request("localAgents.profileUpsert", {
				entry: {
					engineId: profileForm.engineId,
					name: profileForm.name.trim(),
					...(profileForm.configDir.trim() ? { configDir: profileForm.configDir.trim() } : {}),
				},
			});
			setProfileForm(null);
			await load(true);
		} catch (error) {
			pushActionToast({
				kind: "error",
				message: t("agents.localAgentsSaveFailed"),
				details: error instanceof Error ? error.message : String(error),
			});
		} finally {
			setBusy(false);
		}
	}, [rpc, profileForm, load]);

	const removeProfile = useCallback(
		async (engineId: string, profileId: string): Promise<void> => {
			if (!rpc) return;
			setBusy(true);
			try {
				await rpc.request("localAgents.profileRemove", { engineId, profileId });
				setArmedProfile(null);
				await load(false);
			} catch (error) {
				// Bound-bot refusal lands here by design (the error names the bot).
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

	const builtinRows = rows.filter(row => row.custom !== true);
	const installedBuiltinRows = builtinRows.filter(row => Boolean(row.command));
	const exploreBuiltinRows = builtinRows.filter(row => !row.command);
	const customRows = rows.filter(row => row.custom === true);
	const profileEngines = PROFILE_ENGINE_IDS.filter(id => builtinRows.some(row => row.id === id));
	const updateByEngine = new Map<string, CliUpdateRowView>();
	for (const item of updatesSnap.rows) updateByEngine.set(item.engineId, item);
	const runnableUpdates = updatesSnap.rows.filter(r => !r.manual && r.state === "available");

	const openProfileForm = (): void => {
		setProfileForm({
			engineId: profileEngines[0] ?? "claude",
			name: "",
			configDir: "",
		});
	};

	const renderRow = (row: DetectedRow, customEntry?: CustomEntry): ReactNode => {
		const isCustom = customEntry !== undefined || row.custom === true;
		const name = row.profileId ? `${row.name} (${row.profileName ?? row.profileId})` : row.name;
		const version = row.command
			? (row.version ?? t("agents.localAgentsVersionUnknown"))
			: t("agents.localAgentsNotFound");
		const models = modelCount(row);
		const probe = probeResults[row.id];
		const cliUpdate = !isCustom && !row.profileId ? updateByEngine.get(row.id) : undefined;
		const canProbe = Boolean(row.command) && row.drivable !== false;
		const probeDisabledReason = !row.command
			? t("agents.localAgentsProbeNoBinary")
			: row.drivable === false
				? t("agents.localAgentsProbeNoDriver")
				: undefined;
		return (
			<li
				key={row.id}
				className="local-agent-row"
				data-local-agent-row={row.id}
				data-state={rowState(row)}
				data-custom={isCustom ? "true" : undefined}
			>
				<LocalAgentQuotaRow rpc={rpc} row={row}>
					<div className="local-agent-row-inner">
						<span className="local-agent-dot" data-state={rowState(row)} aria-hidden="true" />
						<BadgeChip badge={row.badge} />
						<div className="local-agent-main">
							<span className="local-agent-name">
								{name}
								{row.installOrigin === "managed" ? (
									<span className="local-agent-origin-badge" data-local-agent-origin="managed">
										{t("agents.localAgentsOriginManaged")}
									</span>
								) : null}
							</span>
							<span className="local-agent-meta">
								<span>{kindLabel(row.kind)}</span>
								<span>{version}</span>
								{cliUpdate && cliUpdate.state !== "updated" ? (
									<span
										className="local-agent-update-badge"
										data-local-agent-update-badge={row.id}
										data-state={cliUpdate.state}
									>
										→ v{cliUpdate.latest}
									</span>
								) : null}
								{cliUpdate?.state === "updated" ? (
									<span className="local-agent-update-badge" data-state="updated">
										{t("agents.localAgentsUpdatedTo", { version: cliUpdate.version ?? cliUpdate.latest })}
									</span>
								) : null}
								<span className={row.drivable === false ? "is-muted" : undefined}>
									{row.drivable === false ? t("agents.botEngineNoDriver") : t("agents.localAgentsDrivable")}
								</span>
								{models > 0 ? <span>{t("agents.localAgentsModels", { count: models })}</span> : null}
								{row.accountLabel ? <span className="local-agent-account">{row.accountLabel}</span> : null}
							</span>
							{probe ? <ProbeResultStrip probe={probe} dataAttrId={row.id} /> : null}
						</div>
						<div className="local-agent-side">
							<span className="local-agent-state" data-state={rowState(row)}>
								<span className="local-agent-dot" data-state={rowState(row)} aria-hidden="true" />
								{signInLabel(row)}
							</span>
							<div className="local-agent-actions">
								{cliUpdate && cliUpdate.state !== "updated" ? (
									cliUpdate.manual ? (
										<Button
											size="xs"
											variant="secondary"
											data-local-agent-update-copy={row.id}
											onClick={() => {
												void navigator.clipboard?.writeText(cliUpdate.command).catch(() => {});
											}}
										>
											{t("agents.localAgentsCopyUpdateCmd")}
										</Button>
									) : (
										<FeedbackActionButton
											size="xs"
											variant="primary"
											idleLabel={t("agents.localAgentsUpdateTo", { version: cliUpdate.latest })}
											loadingLabel={
												cliUpdate.state === "waiting"
													? t("agents.localAgentsWaitingTurn")
													: t("agents.localAgentsUpdating")
											}
											successLabel={t("agents.localAgentsUpdatedTo", { version: cliUpdate.latest })}
											errorLabel={t("agents.localAgentsUpdateFailed")}
											idleIcon={DownloadIconData}
											disabled={busy || cliUpdate.state === "updating" || cliUpdate.state === "waiting"}
											dataAttrs={{ "data-local-agent-update": row.id }}
											onAction={() => runCliUpdate(cliUpdate.key)}
										/>
									)
								) : null}
								<FeedbackActionButton
									size="xs"
									variant="secondary"
									idleLabel={t("agents.localAgentsProbeTest")}
									loadingLabel={t("agents.localAgentsProbeTesting")}
									successLabel={t("agents.localAgentsProbeOk")}
									errorLabel={t("agents.localAgentsProbeFailed")}
									idleIcon={PlugIconData}
									disabled={busy || !canProbe}
									title={probeDisabledReason ?? t("agents.localAgentsProbeTest")}
									dataAttrs={{ "data-local-agent-probe": row.id }}
									onAction={() => runHandshakeProbe(row)}
								/>
								{!row.command && !isCustom && row.installSpec?.canManagedInstall ? (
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
								) : null}
								{!row.command && !isCustom && row.installSpec?.command ? (
									<Button
										size="xs"
										variant="secondary"
										data-local-agent-install-copy={row.id}
										onClick={() => {
											if (row.installSpec?.command) {
												void navigator.clipboard?.writeText(row.installSpec.command).catch(() => {});
											}
										}}
									>
										{t("agents.localAgentsCopyInstallCmd")}
									</Button>
								) : null}
								{!row.command && !isCustom && row.installSpec?.docsUrl ? (
									<a
										className="gui-btn gui-btn--xs gui-btn--ghost"
										href={row.installSpec.docsUrl}
										target="_blank"
										rel="noopener noreferrer"
										data-local-agent-docs={row.id}
									>
										{t("agents.localAgentsOpenDocs")}
									</a>
								) : null}
								{row.installOrigin === "managed" && !isCustom && !row.profileId ? (
									<FeedbackActionButton
										size="xs"
										variant="ghost"
										idleLabel={t("agents.localAgentsUninstall")}
										loadingLabel={t("agents.localAgentsUninstalling")}
										successLabel={t("agents.localAgentsUninstall")}
										errorLabel={t("agents.localAgentsSaveFailed")}
										idleIcon={TrashIconData}
										disabled={busy}
										dataAttrs={{ "data-local-agent-uninstall": row.id }}
										onAction={() => uninstallAgent(row.id)}
									/>
								) : null}
								{row.signedIn === true && row.loginFlow ? (
									<Button
										size="xs"
										data-local-agent-guided-relogin={row.id}
										disabled={busy}
										onClick={() => guidedLogin.begin(row.id)}
									>
										{t("agents.localLoginAgain")}
									</Button>
								) : null}
								{row.signedIn !== true && row.loginFlow ? (
									<Button
										size="xs"
										data-local-agent-guided-signin={row.id}
										disabled={busy}
										onClick={() => guidedLogin.begin(row.id)}
									>
										{t("agents.localLoginGuided")}
									</Button>
								) : null}
								{row.signedIn === true && row.logoutGuided ? (
									<Button
										size="xs"
										data-local-agent-guided-logout={row.id}
										disabled={busy}
										onClick={() =>
											void guidedLogin.logout(row.id).then(ok => {
												if (ok) void load(true);
											})
										}
									>
										{t("agents.localLoginLogout")}
									</Button>
								) : null}
								{row.signedIn !== true && row.signIn ? (
									<Button
										size="xs"
										data-local-agent-signin-copy={row.id}
										onClick={() => {
											if (row.signIn) void navigator.clipboard?.writeText(row.signIn).catch(() => {});
										}}
									>
										{t("agents.botEngineSignIn")}
									</Button>
								) : null}
								{row.profileId ? (
									<Button
										size="xs"
										variant={armedProfile === row.id ? "danger" : "secondary"}
										data-local-agent-profile-remove={row.id}
										disabled={busy}
										onClick={() => {
											if (armedProfile === row.id) {
												void removeProfile(row.id.split("@")[0] ?? row.id, row.profileId as string);
											} else {
												setArmedProfile(row.id);
											}
										}}
									>
										{armedProfile === row.id
											? t("agents.localAgentProfileDeleteArmed")
											: t("agents.localAgentProfileDelete")}
									</Button>
								) : null}
								{customEntry ? (
									<>
										<Button
											size="xs"
											disabled={busy}
											onClick={() =>
												setForm({
													id: customEntry.id,
													name: customEntry.name,
													command: customEntry.command,
													argsText: customEntry.args.join(" "),
													kind: customEntry.kind,
												})
											}
											data-local-agent-edit={customEntry.id}
										>
											{t("agents.localAgentsEdit")}
										</Button>
										<Button
											size="xs"
											disabled={busy}
											onClick={() => void removeCustom(customEntry.id)}
											data-local-agent-delete={customEntry.id}
										>
											{t("agents.localAgentsDelete")}
										</Button>
									</>
								) : null}
							</div>
						</div>
					</div>
				</LocalAgentQuotaRow>
			</li>
		);
	};

	return (
		<div className="gui-settings-group-card gui-schema-card local-agents-pane" data-local-agents="">
			<div className="local-agents-toolbar">
				<div className="local-agents-toolbar-actions">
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
						size="xs"
						variant="secondary"
						disabled={busy || updatesSnap.checking || !updatesCtrl}
						onClick={() => void checkUpdates()}
						data-local-agent-check-updates=""
					>
						{updatesSnap.checking ? t("agents.localAgentsCheckingUpdates") : t("agents.localAgentsCheckUpdates")}
					</Button>
					<Button
						size="xs"
						disabled={busy || profileEngines.length === 0}
						onClick={openProfileForm}
						data-local-agent-add-profile=""
					>
						{t("agents.localAgentAddProfile")}
					</Button>
					<Button
						size="xs"
						disabled={busy}
						onClick={() => setForm({ name: "", command: "", argsText: "", kind: "acp" })}
						data-local-agent-add=""
					>
						{t("agents.localAgentsAddCustom")}
					</Button>
					<Button
						variant="ghost"
						size="xs"
						disabled={busy}
						onClick={() => void load(true)}
						data-local-agent-refresh=""
					>
						{t("agents.localAgentsRefresh")}
					</Button>
				</div>
			</div>

			<div className="local-agents-section-head">
				<h3 className="local-agents-section-title">
					{t("agents.localAgentsSectionInstalled", { count: installedBuiltinRows.length })}
				</h3>
			</div>
			{installedBuiltinRows.length > 0 ? (
				<ul className="local-agent-list" data-local-agent-rows="">
					{installedBuiltinRows.map(row => renderRow(row))}
				</ul>
			) : (
				<div className="local-agents-empty" data-local-agent-empty="">
					{t("agents.localAgentsNoneInstalled")}
				</div>
			)}

			{exploreBuiltinRows.length > 0 ? (
				<Disclosure
					className="local-agents-explore"
					summaryClassName="local-agents-explore-summary"
					open={exploreOverride ?? installedBuiltinRows.length === 0}
					onOpenChange={setExploreOverride}
					summary={<span>{t("agents.localAgentsSectionExplore", { count: exploreBuiltinRows.length })}</span>}
				>
					<ul className="local-agent-list" data-local-agent-explore-rows="">
						{exploreBuiltinRows.map(row => renderRow(row))}
					</ul>
				</Disclosure>
			) : null}

			{profileForm ? (
				<form
					className="local-agent-form"
					data-local-agent-profile-form=""
					onSubmit={event => {
						event.preventDefault();
						void saveProfile();
					}}
				>
					<div className="local-agent-form-grid">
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
						<label className="local-agent-field">
							<span>{t("agents.localAgentProfileName")}</span>
							<input
								className="gui-input"
								value={profileForm.name}
								onChange={event => setProfileForm({ ...profileForm, name: event.target.value })}
								data-local-agent-profile-form-name=""
							/>
						</label>
						<label className="local-agent-field local-agent-field--wide">
							<span>{t("agents.localAgentProfileDir")}</span>
							<input
								className="gui-input"
								value={profileForm.configDir}
								onChange={event => setProfileForm({ ...profileForm, configDir: event.target.value })}
								placeholder={t("agents.localAgentProfileDirAuto")}
								data-local-agent-profile-form-dir=""
							/>
						</label>
					</div>
					<div className="local-agent-form-actions">
						<Button
							type="submit"
							variant="primary"
							size="xs"
							disabled={busy}
							data-local-agent-profile-form-save=""
						>
							{t("agents.localAgentsSave")}
						</Button>
						<Button
							size="xs"
							disabled={busy}
							onClick={() => setProfileForm(null)}
							data-local-agent-profile-form-cancel=""
						>
							{t("agents.localAgentsCancel")}
						</Button>
					</div>
				</form>
			) : null}

			{guidedLogin.state ? (
				<GuidedLoginPanel
					state={guidedLogin.state}
					onSubmit={value => guidedLogin.submit(value)}
					onCancel={() => guidedLogin.cancel()}
					onRetry={id => guidedLogin.begin(id)}
					onDismiss={() => {
						const completed = guidedLogin.state?.phase === "complete";
						guidedLogin.dismiss();
						if (completed) void load(true);
					}}
				/>
			) : null}

			<div className="local-agents-section-head">
				<h3 className="local-agents-section-title">{t("agents.localAgentsCustomSection")}</h3>
			</div>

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
							<span className="local-agent-preset-chip-cmd">{[preset.command, ...preset.args].join(" ")}</span>
						</button>
					))}
				</div>
			</div>

			{form ? (
				<form
					className="local-agent-form"
					data-local-agent-form=""
					onSubmit={event => {
						event.preventDefault();
						void saveCustom();
					}}
				>
					<div className="local-agent-form-grid">
						<label className="local-agent-field">
							<span>{t("agents.localAgentsName")}</span>
							<input
								className="gui-input"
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
					<div className="local-agent-form-actions">
						<Button type="submit" variant="primary" size="xs" disabled={busy} data-local-agent-form-save="">
							{t("agents.localAgentsSave")}
						</Button>
						<Button size="xs" disabled={busy} onClick={() => setForm(null)} data-local-agent-form-cancel="">
							{t("agents.localAgentsCancel")}
						</Button>
					</div>
				</form>
			) : null}

			{custom.length > 0 ? (
				<ul className="local-agent-list" data-local-agent-custom-rows="">
					{customRows.length > 0
						? custom.map(entry =>
								renderRow(
									customRows.find(row => row.id === entry.id) ?? {
										id: entry.id,
										name: entry.name,
										kind: entry.kind,
										detected: false,
										signedIn: null,
										loginState: null,
										drivable: false,
										custom: true,
									},
									entry,
								),
							)
						: custom.map(entry => (
								<li
									key={entry.id}
									className="local-agent-row"
									data-local-agent-row={entry.id}
									data-state="off"
									data-custom="true"
								>
									<span className="local-agent-dot" data-state="off" aria-hidden="true" />
									<BadgeChip />
									<div className="local-agent-main">
										<span className="local-agent-name">{entry.name}</span>
										<span className="local-agent-meta">
											<span>{kindLabel(entry.kind)}</span>
											<span>{t("agents.localAgentsNotFound")}</span>
										</span>
									</div>
									<div className="local-agent-side">
										<div className="local-agent-actions">
											<Button
												size="xs"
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
												{t("agents.localAgentsEdit")}
											</Button>
											<Button
												size="xs"
												disabled={busy}
												onClick={() => void removeCustom(entry.id)}
												data-local-agent-delete={entry.id}
											>
												{t("agents.localAgentsDelete")}
											</Button>
										</div>
									</div>
								</li>
							))}
				</ul>
			) : null}
		</div>
	);
}
