/**
 * Mobile / responsive Agent Capabilities & Encrypted Sync panels backed by real
 * daemon RPCs (`approval.rules.*`, `settings.set`, `presets.*`, `memory.*`,
 * `plugins.*`, `connectors.*`, `mcp.servers.*`, and `MobileSyncPanel`).
 *
 * Mirrors HarmonyOS native `MuseCapabilities.ets` so Android, Web mobile, and
 * HarmonyOS share identical capabilities against both local runtime and remote
 * connected daemons.
 */
import {
	AlertCircle,
	Check,
	Pin,
	PinOff,
	Plug,
	RefreshCw,
	ShieldAlert,
	ShieldCheck,
	Trash2,
	Wand2,
} from "lucide-react";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { t } from "../../i18n/index.js";
import type { SessionClient } from "../../lib/client";
import { hapticSemantic } from "../../lib/haptics";
import { MobileSyncPanel } from "./MobileSyncPanel";
import { pressableProps } from "./Pressable";

export type MobileCapabilitiesMode = "permissions" | "presets" | "extensions" | "sync";

type ApprovalMode = "always-ask" | "write" | "review" | "yolo";
type ApprovalPolicy = "allow" | "prompt" | "deny";

interface ApprovalRuleRow {
	tool: string;
	policy: ApprovalPolicy;
}

interface PresetRow {
	id: string;
	label: string;
	description?: string;
}

interface MemoryEntryRow {
	id: string;
	text: string;
	pinned?: boolean;
}

interface PluginPackageRow {
	name: string;
	version?: string;
	enabled: boolean;
	description?: string;
}

interface ConnectorRow {
	id: string;
	name: string;
	description?: string;
	kind?: string;
	enabled: boolean;
	readOnly?: boolean;
	status?: string;
}

interface McpServerRow {
	name: string;
	transport: string;
	source?: string;
}

const APPROVAL_MODES: ReadonlyArray<{ id: ApprovalMode; labelKey: Parameters<typeof t>[0]; warn?: boolean }> = [
	{ id: "always-ask", labelKey: "shell.capModeAlwaysAsk" },
	{ id: "write", labelKey: "shell.capModeWrite" },
	{ id: "review", labelKey: "shell.capModeReview" },
	{ id: "yolo", labelKey: "shell.capModeYolo", warn: true },
];

export function MobileCapabilitiesPanel({
	mode,
	client,
	onOpenLocalLinux,
	onOpenComputers,
}: {
	mode: MobileCapabilitiesMode;
	client?: SessionClient | null;
	onOpenLocalLinux?(): void;
	onOpenComputers?(): void;
}): ReactNode {
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [notice, setNotice] = useState<string | null>(null);

	const [approvalMode, setApprovalMode] = useState<ApprovalMode>("write");
	const [rules, setRules] = useState<ApprovalRuleRow[]>([]);
	const [newTool, setNewTool] = useState("");
	const [newPolicy, setNewPolicy] = useState<ApprovalPolicy>("allow");

	const [presets, setPresets] = useState<PresetRow[]>([]);
	const [defaultPresetId, setDefaultPresetId] = useState("");
	const [memoryEntries, setMemoryEntries] = useState<MemoryEntryRow[]>([]);

	const [plugins, setPlugins] = useState<PluginPackageRow[]>([]);
	const [connectors, setConnectors] = useState<ConnectorRow[]>([]);
	const [mcpServers, setMcpServers] = useState<McpServerRow[]>([]);
	const [probeResults, setProbeResults] = useState<Record<string, string>>({});

	const loadMode = useCallback(async (): Promise<void> => {
		if (!client || mode === "sync") return;
		setBusy(true);
		setError(null);
		try {
			if (mode === "permissions") {
				const snap = await client.rpc<{ mode?: ApprovalMode; entries?: ApprovalRuleRow[] }>("approval.rules.list");
				if (snap?.mode) setApprovalMode(snap.mode);
				setRules(Array.isArray(snap?.entries) ? snap.entries : []);
			} else if (mode === "presets") {
				const [listRes, defRes, memRes] = await Promise.all([
					client.rpc<{ modes?: PresetRow[] }>("presets.list").catch(() => ({ modes: [] })),
					client.rpc<{ id?: string }>("presets.getDefault").catch(() => ({ id: "" })),
					client
						.rpc<{ entries?: Array<{ id?: string; text?: string; content?: string; pinned?: boolean }> }>(
							"memory.entries",
						)
						.catch(() => ({ entries: [] })),
				]);
				setPresets(Array.isArray(listRes?.modes) ? listRes.modes : []);
				setDefaultPresetId(typeof defRes?.id === "string" ? defRes.id : "");
				const rawMem = Array.isArray(memRes?.entries) ? memRes.entries : [];
				setMemoryEntries(
					rawMem
						.filter(item => typeof item?.id === "string" && (item.text || item.content))
						.map(item => ({
							id: item.id as string,
							text: String(item.text ?? item.content ?? ""),
							pinned: item.pinned === true,
						})),
				);
			} else if (mode === "extensions") {
				const [plugRes, connRes, mcpRes] = await Promise.all([
					client.rpc<{ plugins?: PluginPackageRow[] }>("plugins.packages").catch(() => ({ plugins: [] })),
					client.rpc<{ connectors?: ConnectorRow[] }>("connectors.catalog.list").catch(() => ({ connectors: [] })),
					client.rpc<{ servers?: McpServerRow[] }>("mcp.servers.list").catch(() => ({ servers: [] })),
				]);
				setPlugins(Array.isArray(plugRes?.plugins) ? plugRes.plugins : []);
				setConnectors(Array.isArray(connRes?.connectors) ? connRes.connectors : []);
				setMcpServers(Array.isArray(mcpRes?.servers) ? mcpRes.servers : []);
			}
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy(false);
		}
	}, [client, mode]);

	useEffect(() => {
		setError(null);
		setNotice(null);
		void loadMode();
	}, [loadMode]);

	if (!client) {
		return (
			<div className="sh-mobile-settings-section" data-cap-disconnected={mode}>
				<div
					className="sh-setting-group"
					style={{ padding: 16, display: "flex", flexDirection: "column", gap: 12 }}
				>
					<div style={{ display: "flex", alignItems: "center", gap: 8, color: "var(--muted)", fontSize: 13 }}>
						<AlertCircle size={16} aria-hidden="true" />
						<span>{t("shell.capHostRequired")}</span>
					</div>
					<div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
						{onOpenLocalLinux && (
							<button type="button" className="ms-action-pill" onClick={onOpenLocalLinux} {...pressableProps()}>
								{t("settings.localLinux.navTitle")}
							</button>
						)}
						{onOpenComputers && (
							<button type="button" className="ms-action-pill" onClick={onOpenComputers} {...pressableProps()}>
								{t("shell.settingsComputersSecurity")}
							</button>
						)}
					</div>
				</div>
			</div>
		);
	}

	if (mode === "sync") {
		return (
			<div className="sh-mobile-settings-section" data-cap-panel="sync">
				<MobileSyncPanel client={client} />
			</div>
		);
	}

	const selectApprovalMode = async (next: ApprovalMode): Promise<void> => {
		if (next === approvalMode) return;
		if (next === "yolo" && typeof window !== "undefined" && !window.confirm(t("shell.capModeYoloWarn"))) return;
		setBusy(true);
		setError(null);
		try {
			await client.rpc("settings.set", { key: "tools.approvalMode", value: next });
			setApprovalMode(next);
			hapticSemantic("confirm");
			setNotice(
				t(
					next === "always-ask"
						? "shell.capModeAlwaysAsk"
						: next === "write"
							? "shell.capModeWrite"
							: next === "review"
								? "shell.capModeReview"
								: "shell.capModeYolo",
				),
			);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy(false);
		}
	};

	const saveRule = async (): Promise<void> => {
		const tool = newTool.trim();
		if (!tool) return;
		setBusy(true);
		setError(null);
		try {
			const res = await client.rpc<{ entries?: ApprovalRuleRow[] }>("approval.rules.set", {
				tool,
				policy: newPolicy,
			});
			setRules(Array.isArray(res?.entries) ? res.entries : []);
			setNewTool("");
			hapticSemantic("confirm");
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy(false);
		}
	};

	const removeRule = async (tool: string): Promise<void> => {
		setBusy(true);
		try {
			const res = await client.rpc<{ entries?: ApprovalRuleRow[] }>("approval.rules.remove", { tool });
			setRules(Array.isArray(res?.entries) ? res.entries : []);
			hapticSemantic("tick");
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy(false);
		}
	};

	return (
		<div
			className="sh-mobile-settings-section"
			data-cap-panel={mode}
			style={{ display: "flex", flexDirection: "column", gap: 12 }}
		>
			<div style={{ display: "flex", justifyContent: "flex-end" }}>
				<button
					type="button"
					className="ms-action-pill"
					disabled={busy}
					onClick={() => void loadMode()}
					{...pressableProps()}
				>
					<RefreshCw size={13} className={busy ? "lr-spin" : ""} aria-hidden="true" />
					<span>{t("shell.capRefresh")}</span>
				</button>
			</div>
			{notice && (
				<div
					style={{
						fontSize: 12,
						color: "#10b981",
						padding: "6px 10px",
						borderRadius: "var(--radius-lg)",
						background: "rgba(16,185,129,0.12)",
					}}
				>
					{notice}
				</div>
			)}
			{error && (
				<div
					style={{
						fontSize: 12,
						color: "#ef4444",
						padding: "6px 10px",
						borderRadius: "var(--radius-lg)",
						background: "rgba(239,68,68,0.12)",
					}}
				>
					{error}
				</div>
			)}

			{mode === "permissions" && (
				<>
					<div className="sh-setting-group" style={{ padding: 14, display: "flex", flexWrap: "wrap", gap: 8 }}>
						{APPROVAL_MODES.map(item => (
							<button
								key={item.id}
								type="button"
								className={`ss-status-chip${approvalMode === item.id ? " ss-status-chip--on" : ""}${item.warn ? " ss-status-chip--danger" : ""}`}
								aria-pressed={approvalMode === item.id}
								disabled={busy}
								onClick={() => void selectApprovalMode(item.id)}
							>
								{item.warn ? (
									<ShieldAlert size={13} aria-hidden="true" />
								) : (
									<ShieldCheck size={13} aria-hidden="true" />
								)}
								<span>{t(item.labelKey)}</span>
							</button>
						))}
					</div>
					<div
						className="sh-setting-group"
						style={{ padding: 14, display: "flex", flexDirection: "column", gap: 10 }}
					>
						<strong>{t("shell.capRulesTitle")}</strong>
						<div style={{ display: "flex", gap: 8 }}>
							<input
								type="text"
								value={newTool}
								placeholder={t("shell.capRuleToolHint")}
								onChange={e => setNewTool(e.target.value)}
								style={{
									flex: 1,
									minWidth: 0,
									padding: "6px 10px",
									borderRadius: "var(--radius-lg)",
									border: "1px solid var(--border)",
								}}
							/>
							<select
								value={newPolicy}
								onChange={e => setNewPolicy(e.target.value as ApprovalPolicy)}
								style={{
									padding: "6px 8px",
									borderRadius: "var(--radius-lg)",
									border: "1px solid var(--border)",
								}}
							>
								<option value="allow">{t("shell.capPolicyAllow")}</option>
								<option value="prompt">{t("shell.capPolicyPrompt")}</option>
								<option value="deny">{t("shell.capPolicyDeny")}</option>
							</select>
							<button
								type="button"
								className="ms-action-pill"
								disabled={busy || !newTool.trim()}
								onClick={() => void saveRule()}
							>
								{t("shell.capSaveRule")}
							</button>
						</div>
						{rules.length === 0 ? (
							<span style={{ fontSize: 12.5, color: "var(--muted)" }}>{t("shell.capRulesEmpty")}</span>
						) : (
							rules.map(rule => (
								<div key={rule.tool} style={{ display: "flex", alignItems: "center", gap: 8 }}>
									<code style={{ flex: 1, fontSize: 12.5 }}>{rule.tool}</code>
									<span style={{ fontSize: 12, color: "var(--muted)" }}>{rule.policy}</span>
									<button type="button" className="ms-action-pill" onClick={() => void removeRule(rule.tool)}>
										<Trash2 size={13} aria-hidden="true" />
									</button>
								</div>
							))
						)}
					</div>
				</>
			)}

			{mode === "presets" && (
				<>
					<div
						className="sh-setting-group"
						style={{ padding: 14, display: "flex", flexDirection: "column", gap: 8 }}
					>
						<strong>{t("shell.capPresetsListTitle")}</strong>
						{presets.map(preset => (
							<button
								key={preset.id}
								type="button"
								style={{
									display: "flex",
									alignItems: "center",
									gap: 8,
									padding: "10px 12px",
									borderRadius: "var(--radius-xl)",
									border: "1px solid var(--border)",
									textAlign: "left",
									background:
										preset.id === defaultPresetId
											? "color-mix(in srgb, var(--accent) 16%, transparent)"
											: "transparent",
								}}
								onClick={() => {
									setError(null);
									void client
										.rpc("presets.setDefault", { id: preset.id })
										.then(() => {
											setDefaultPresetId(preset.id);
											hapticSemantic("confirm");
										})
										.catch(err => {
											setError(err instanceof Error ? err.message : String(err));
											hapticSemantic("error");
										});
								}}
							>
								<Wand2 size={15} aria-hidden="true" />
								<span style={{ flex: 1 }}>
									<div style={{ fontWeight: 500, fontSize: 13.5 }}>{preset.label}</div>
									{preset.description && (
										<div style={{ fontSize: 11.5, color: "var(--muted)" }}>{preset.description}</div>
									)}
								</span>
								{preset.id === defaultPresetId && <Check size={16} aria-hidden="true" />}
							</button>
						))}
					</div>
					<div
						className="sh-setting-group"
						style={{ padding: 14, display: "flex", flexDirection: "column", gap: 8 }}
					>
						<div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
							<strong>{t("shell.capMemoryTitle")}</strong>
							{memoryEntries.length > 0 && (
								<button
									type="button"
									className="ms-action-pill"
									onClick={() => {
										setError(null);
										void client
											.rpc("memory.clear", {})
											.then(() => {
												setMemoryEntries([]);
												hapticSemantic("confirm");
											})
											.catch(err => {
												setError(err instanceof Error ? err.message : String(err));
												hapticSemantic("error");
											});
									}}
								>
									{t("shell.capClearMemory")}
								</button>
							)}
						</div>
						{memoryEntries.length === 0 ? (
							<span style={{ fontSize: 12.5, color: "var(--muted)" }}>{t("shell.capMemoryEmpty")}</span>
						) : (
							memoryEntries.map(entry => (
								<div key={entry.id} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5 }}>
									<span style={{ flex: 1 }}>{entry.text}</span>
									<button
										type="button"
										className="ms-action-pill"
										aria-label={entry.pinned ? t("shell.capUnpin") : t("shell.capPin")}
										onClick={() => {
											setError(null);
											void client
												.rpc("memory.entryEdit", { op: entry.pinned ? "unpin" : "pin", id: entry.id })
												.then(() => {
													hapticSemantic("tick");
													void loadMode();
												})
												.catch(err => {
													setError(err instanceof Error ? err.message : String(err));
													hapticSemantic("error");
												});
										}}
									>
										{entry.pinned ? (
											<PinOff size={13} aria-hidden="true" />
										) : (
											<Pin size={13} aria-hidden="true" />
										)}
									</button>
									<button
										type="button"
										className="ms-action-pill"
										aria-label={t("shell.capForget")}
										onClick={() => {
											setError(null);
											void client
												.rpc("memory.entryEdit", { op: "forget", id: entry.id })
												.then(() => {
													hapticSemantic("tick");
													void loadMode();
												})
												.catch(err => {
													setError(err instanceof Error ? err.message : String(err));
													hapticSemantic("error");
												});
										}}
									>
										<Trash2 size={13} aria-hidden="true" />
									</button>
								</div>
							))
						)}
					</div>
				</>
			)}

			{mode === "extensions" && (
				<>
					<div
						className="sh-setting-group"
						style={{ padding: 14, display: "flex", flexDirection: "column", gap: 8 }}
					>
						<strong>{t("shell.capPluginsTitle")}</strong>
						{plugins.length === 0 ? (
							<span style={{ fontSize: 12.5, color: "var(--muted)" }}>{t("shell.capPluginsEmpty")}</span>
						) : (
							plugins.map(plug => (
								<label key={plug.name} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
									<span style={{ flex: 1 }}>
										{plug.name}
										{plug.version ? ` · ${plug.version}` : ""}
									</span>
									<input
										type="checkbox"
										checked={plug.enabled}
										onChange={e => {
											setError(null);
											void client
												.rpc("plugins.setEnabled", { name: plug.name, enabled: e.target.checked })
												.then(() => {
													hapticSemantic("confirm");
													void loadMode();
												})
												.catch(err => {
													setError(err instanceof Error ? err.message : String(err));
													hapticSemantic("error");
												});
										}}
									/>
								</label>
							))
						)}
					</div>
					<div
						className="sh-setting-group"
						style={{ padding: 14, display: "flex", flexDirection: "column", gap: 8 }}
					>
						<strong>{t("shell.capConnectorsTitle")}</strong>
						{connectors.length === 0 ? (
							<span style={{ fontSize: 12.5, color: "var(--muted)" }}>{t("shell.capConnectorsEmpty")}</span>
						) : (
							connectors.map(conn => (
								<div key={conn.id} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
									<Plug size={14} aria-hidden="true" />
									<span style={{ flex: 1 }}>
										{conn.name}{" "}
										<small style={{ color: "var(--muted)" }}>
											({conn.status ?? t("shell.capDisconnected")})
										</small>
									</span>
									<button
										type="button"
										className={`ss-status-chip${conn.readOnly ? " ss-status-chip--on" : ""}`}
										onClick={() => {
											setError(null);
											void client
												.rpc("connectors.setReadOnly", { id: conn.id, readOnly: !conn.readOnly })
												.then(() => {
													hapticSemantic("tick");
													void loadMode();
												})
												.catch(err => {
													setError(err instanceof Error ? err.message : String(err));
													hapticSemantic("error");
												});
										}}
									>
										{t("shell.capReadOnly")}
									</button>
									<input
										type="checkbox"
										checked={conn.enabled}
										onChange={e => {
											const nextEnabled = e.target.checked;
											void client
												.rpc<{
													ok?: boolean;
													needsAuth?: boolean;
													needsTokenConfig?: boolean;
													needsApproval?: boolean;
												}>("connectors.setEnabled", { id: conn.id, enabled: nextEnabled })
												.then(res => {
													if (res?.needsTokenConfig) {
														setNotice(`${conn.name}: requires token configuration on desktop`);
													} else if (res?.needsAuth) {
														setNotice(`${conn.name}: requires OAuth sign-in on desktop`);
													} else if (res?.needsApproval) {
														setNotice(`${conn.name}: requires command approval on desktop`);
													}
													void loadMode();
												})
												.catch(err => setError(err instanceof Error ? err.message : String(err)));
										}}
									/>
								</div>
							))
						)}
					</div>
					<div
						className="sh-setting-group"
						style={{ padding: 14, display: "flex", flexDirection: "column", gap: 8 }}
					>
						<strong>{t("shell.capMcpTitle")}</strong>
						{mcpServers.length === 0 ? (
							<span style={{ fontSize: 12.5, color: "var(--muted)" }}>{t("shell.capMcpEmpty")}</span>
						) : (
							mcpServers.map(srv => (
								<div key={srv.name} style={{ display: "flex", flexDirection: "column", gap: 4 }}>
									<div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
										<span style={{ flex: 1 }}>
											{srv.name} <small style={{ color: "var(--muted)" }}>({srv.transport})</small>
										</span>
										<button
											type="button"
											className="ms-action-pill"
											onClick={() => {
												setError(null);
												void client
													.rpc<{ ok?: boolean; error?: string; toolNames?: string[]; tools?: unknown[] }>(
														"mcp.servers.probe",
														{ name: srv.name },
													)
													.then(res => {
														const count = res?.toolNames?.length ?? res?.tools?.length ?? 0;
														setProbeResults(prev => ({
															...prev,
															[srv.name]: res?.ok ? `OK (${count} tools)` : String(res?.error ?? "ERR"),
														}));
														hapticSemantic(res?.ok ? "confirm" : "error");
													})
													.catch(err => {
														const msg = err instanceof Error ? err.message : String(err);
														setProbeResults(prev => ({ ...prev, [srv.name]: msg }));
														setError(msg);
														hapticSemantic("error");
													});
											}}
										>
											{t("shell.capProbe")}
										</button>
									</div>
									{probeResults[srv.name] && (
										<code
											style={{
												fontSize: 11,
												color: probeResults[srv.name].startsWith("OK") ? "#10b981" : "#ef4444",
											}}
										>
											{probeResults[srv.name]}
										</code>
									)}
								</div>
							))
						)}
					</div>
				</>
			)}
		</div>
	);
}
