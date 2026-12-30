import type { RpcClient } from "@musepi/client-core";
import { pushActionToast, Segmented, useLocale } from "@musepi/client-core";
import { useConfirm } from "@musepi/client-core/src/lib/prompt-dialog";
import { IconSwap, InspectorCard, Switch } from "@musepi/client-ui-primitives";
import { Disclosure } from "@musepi/client-ui-primitives/src/client/Disclosure";
import type {
	ExternalApiAuditEntry,
	ExternalApiRunRecord,
	ExternalApiScope,
	ExternalApiStatus,
	ExternalApiTargetScope,
	ExternalApiTokenMeta,
} from "@musepi/pi-wire";
import { EXTERNAL_API_HIGH_RISK_SCOPES, EXTERNAL_API_SCOPES } from "@musepi/pi-wire";
import { Check, ChevronDown, Copy, Plus, RefreshCw, Trash2 } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import enUS from "./locale/en-US.json";
import zhCN from "./locale/zh-CN.json";
import "./external-api.css";

interface SlotProps {
	rpc?: RpcClient | null;
}

interface BotSummary {
	id: string;
	name: string;
	private?: boolean;
}

interface GroupSummary {
	id: string;
	name: string;
}

type CopyKey = Exclude<keyof typeof enUS, "meta">;
type SnippetKind = "mcp" | "claude" | "codex" | "curl";

function useCopy(): (key: CopyKey, vars?: Record<string, string | number>) => string {
	const locale = useLocale();
	const dict = locale.startsWith("zh") ? zhCN : enUS;
	return useCallback(
		(key: CopyKey, vars?: Record<string, string | number>): string => {
			let text: string = dict[key] ?? enUS[key] ?? key;
			if (vars) {
				for (const [k, v] of Object.entries(vars)) text = text.replace(`{${k}}`, String(v));
			}
			return text;
		},
		[dict],
	);
}

function isLoopbackHost(host: string): boolean {
	const clean = host.trim().toLowerCase();
	return (
		clean === "" ||
		clean === "127.0.0.1" ||
		clean === "localhost" ||
		clean === "::1" ||
		clean === "[::1]" ||
		clean.startsWith("127.")
	);
}

function formatTime(ms: number | undefined, locale: string, neverLabel: string): string {
	if (!ms) return neverLabel;
	try {
		return new Date(ms).toLocaleString(locale, {
			month: "short",
			day: "numeric",
			hour: "2-digit",
			minute: "2-digit",
		});
	} catch {
		return String(ms);
	}
}

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

const DEFAULT_STATUS: ExternalApiStatus = {
	enabled: false,
	running: false,
	host: "127.0.0.1",
	port: 17830,
	boundPort: null,
	openaiCompat: true,
	baseUrl: null,
	mcpUrl: null,
	openaiUrl: null,
	openapiUrl: null,
	lanExposed: false,
	tokens: [],
};

export function ExternalApiSettingsPage({ rpc }: SlotProps): ReactNode {
	const tr = useCopy();
	const locale = useLocale();
	const { confirm } = useConfirm();

	const [status, setStatus] = useState<ExternalApiStatus>(DEFAULT_STATUS);
	const [bots, setBots] = useState<BotSummary[]>([]);
	const [groups, setGroups] = useState<GroupSummary[]>([]);
	const [host, setHost] = useState("127.0.0.1");
	const [port, setPort] = useState("17830");
	const [confirmLan, setConfirmLan] = useState(false);
	const [busy, setBusy] = useState(false);
	const [snippetKind, setSnippetKind] = useState<SnippetKind>("mcp");
	const [copiedKey, setCopiedKey] = useState<string | null>(null);
	const copyTimerRef = useRef<number | null>(null);

	// New token creation form state.
	const [creating, setCreating] = useState(false);
	const [tokenName, setTokenName] = useState("");
	const [targetScope, setTargetScope] = useState<ExternalApiTargetScope>("selected");
	const [botIds, setBotIds] = useState<string[]>([]);
	const [groupIds, setGroupIds] = useState<string[]>([]);
	const [privateBotIds, setPrivateBotIds] = useState<string[]>([]);
	const [confirmPrivate, setConfirmPrivate] = useState(false);
	const [scopes, setScopes] = useState<ExternalApiScope[]>(["read", "message"]);
	const [confirmHighRisk, setConfirmHighRisk] = useState(false);
	const [expireDays, setExpireDays] = useState("");
	const [maxConcurrent, setMaxConcurrent] = useState("");
	const [rateLimit, setRateLimit] = useState("");
	const [createdToken, setCreatedToken] = useState<{ token: string; name: string } | null>(null);

	// Runs & Audit state (loaded lazily when opened).
	const [runsOpen, setRunsOpen] = useState(false);
	const [runs, setRuns] = useState<ExternalApiRunRecord[]>([]);
	const [auditOpen, setAuditOpen] = useState(false);
	const [audit, setAudit] = useState<{ entries: ExternalApiAuditEntry[]; total: number }>({ entries: [], total: 0 });

	const flashCopy = useCallback(
		(key: string, text: string): void => {
			if (!navigator.clipboard?.writeText) {
				pushActionToast({ kind: "error", message: tr("copyFailed") });
				return;
			}
			void navigator.clipboard
				.writeText(text)
				.then(() => {
					setCopiedKey(key);
					if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
					copyTimerRef.current = window.setTimeout(() => {
						setCopiedKey(current => (current === key ? null : current));
					}, 1800);
				})
				.catch(() => pushActionToast({ kind: "error", message: tr("copyFailed") }));
		},
		[tr],
	);

	useEffect(() => {
		return () => {
			if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
		};
	}, []);

	const loadAll = useCallback(async (): Promise<void> => {
		if (!rpc) return;
		try {
			const [st, botList, groupList] = await Promise.all([
				rpc.request<ExternalApiStatus>("externalApi.status", {}),
				rpc.request<BotSummary[]>("bot.list", {}).catch(() => [] as BotSummary[]),
				rpc.request<GroupSummary[]>("group.list", {}).catch(() => [] as GroupSummary[]),
			]);
			setStatus(st);
			setHost(st.host);
			setPort(String(st.port));
			setConfirmLan(false);
			setBots(Array.isArray(botList) ? botList : []);
			setGroups(Array.isArray(groupList) ? groupList : []);
		} catch (error) {
			pushActionToast({ kind: "error", message: tr("loadFailed"), details: errorText(error) });
		}
	}, [rpc, tr]);

	useEffect(() => {
		void loadAll();
	}, [loadAll]);

	const loadRuns = useCallback(async (): Promise<void> => {
		if (!rpc) return;
		try {
			const res = await rpc.request<{ runs: ExternalApiRunRecord[] }>("externalApi.runs", { limit: 40 });
			setRuns(res.runs ?? []);
		} catch (error) {
			pushActionToast({ kind: "error", message: tr("actionFailed"), details: errorText(error) });
		}
	}, [rpc, tr]);

	const loadAudit = useCallback(async (): Promise<void> => {
		if (!rpc) return;
		try {
			const res = await rpc.request<{ entries: ExternalApiAuditEntry[]; total: number }>("externalApi.audit", {
				limit: 60,
			});
			setAudit(res);
		} catch (error) {
			pushActionToast({ kind: "error", message: tr("actionFailed"), details: errorText(error) });
		}
	}, [rpc, tr]);

	useEffect(() => {
		if (runsOpen) void loadRuns();
	}, [runsOpen, loadRuns]);

	useEffect(() => {
		if (auditOpen) void loadAudit();
	}, [auditOpen, loadAudit]);

	const updateConfig = async (patch: Record<string, unknown>): Promise<void> => {
		if (!rpc || busy) return;
		setBusy(true);
		try {
			const next = await rpc.request<ExternalApiStatus>("externalApi.updateConfig", patch);
			setStatus(next);
			setHost(next.host);
			setPort(String(next.port));
			setConfirmLan(false);
			pushActionToast({ kind: "success", message: tr("saved") });
		} catch (error) {
			pushActionToast({ kind: "error", message: tr("actionFailed"), details: errorText(error) });
		} finally {
			setBusy(false);
		}
	};

	const publicBots = useMemo(() => bots.filter(b => b.private !== true), [bots]);
	const privateBots = useMemo(() => bots.filter(b => b.private === true), [bots]);
	const needsLanConfirm = !isLoopbackHost(host) && host.trim() !== status.host;
	const bindDirty = host.trim() !== status.host || Number(port) !== status.port;
	const hasHighRisk = scopes.some(s => EXTERNAL_API_HIGH_RISK_SCOPES.includes(s));

	const toggleString = (list: string[], setter: (next: string[]) => void, id: string): void => {
		setter(list.includes(id) ? list.filter(x => x !== id) : [...list, id]);
	};

	const toggleScope = (scope: ExternalApiScope): void => {
		setScopes(prev => (prev.includes(scope) ? prev.filter(x => x !== scope) : [...prev, scope]));
	};

	const handleCreateToken = async (): Promise<void> => {
		if (!rpc || busy) return;
		setBusy(true);
		try {
			const payload: Record<string, unknown> = {
				name: tokenName.trim(),
				scopes,
				targetScope,
				botIds,
				groupIds,
				privateBotIds,
				confirmPrivate,
				confirmHighRisk,
			};
			if (expireDays.trim() !== "") {
				payload.expiresAt = Date.now() + Number(expireDays) * 86_400_000;
			}
			if (maxConcurrent.trim() !== "") payload.maxConcurrentRuns = Number(maxConcurrent);
			if (rateLimit.trim() !== "") payload.rateLimitPerMin = Number(rateLimit);
			const res = await rpc.request<{ token: string; meta: ExternalApiTokenMeta }>(
				"externalApi.createToken",
				payload,
			);
			setCreatedToken({ token: res.token, name: res.meta.name });
			setStatus(prev => ({ ...prev, tokens: [res.meta, ...prev.tokens] }));
			setCreating(false);
			setTokenName("");
			setBotIds([]);
			setGroupIds([]);
			setPrivateBotIds([]);
			setConfirmPrivate(false);
			setScopes(["read", "message"]);
			setConfirmHighRisk(false);
			setExpireDays("");
			setMaxConcurrent("");
			setRateLimit("");
		} catch (error) {
			pushActionToast({ kind: "error", message: tr("actionFailed"), details: errorText(error) });
		} finally {
			setBusy(false);
		}
	};

	const handleTogglePause = async (meta: ExternalApiTokenMeta): Promise<void> => {
		if (!rpc || busy) return;
		setBusy(true);
		try {
			const res = await rpc.request<{ ok: true; meta: ExternalApiTokenMeta }>("externalApi.updateToken", {
				id: meta.id,
				paused: !meta.paused,
			});
			setStatus(prev => ({
				...prev,
				tokens: prev.tokens.map(tok => (tok.id === meta.id ? res.meta : tok)),
			}));
		} catch (error) {
			pushActionToast({ kind: "error", message: tr("actionFailed"), details: errorText(error) });
		} finally {
			setBusy(false);
		}
	};

	const handleRevoke = async (meta: ExternalApiTokenMeta): Promise<void> => {
		if (!rpc || busy) return;
		const ok = await confirm(tr("revokeConfirmTitle", { name: meta.name }), tr("revoke"), {
			body: tr("revokeConfirmBody"),
			destructive: true,
		});
		if (!ok) return;
		setBusy(true);
		try {
			await rpc.request("externalApi.revokeToken", { id: meta.id });
			setStatus(prev => ({ ...prev, tokens: prev.tokens.filter(tok => tok.id !== meta.id) }));
		} catch (error) {
			pushActionToast({ kind: "error", message: tr("actionFailed"), details: errorText(error) });
		} finally {
			setBusy(false);
		}
	};

	const handleClearAudit = async (): Promise<void> => {
		if (!rpc || busy) return;
		const ok = await confirm(tr("clearAuditConfirmTitle"), tr("clearAudit"), {
			body: tr("clearAuditConfirmBody"),
			destructive: true,
		});
		if (!ok) return;
		try {
			await rpc.request("externalApi.auditClear", {});
			setAudit({ entries: [], total: 0 });
		} catch (error) {
			pushActionToast({ kind: "error", message: tr("actionFailed"), details: errorText(error) });
		}
	};

	const targetSummary = (meta: ExternalApiTokenMeta): string => {
		const parts: string[] = [];
		if (meta.targetScope === "all_public") {
			parts.push(tr("allPublicSummary"));
		} else {
			if (meta.botIds.length > 0) parts.push(tr("botCountSummary", { count: meta.botIds.length }));
			if (meta.groupIds.length > 0) parts.push(tr("groupCountSummary", { count: meta.groupIds.length }));
			if (parts.length === 0 && meta.privateBotIds.length === 0) parts.push(tr("noTargetSummary"));
		}
		if (meta.privateBotIds.length > 0) {
			parts.push(tr("privateCountSummary", { count: meta.privateBotIds.length }));
		}
		return parts.join(" · ");
	};

	const snippetText = useMemo(() => {
		const mcpUrl = status.mcpUrl ?? `http://${status.host}:${status.port}/mcp`;
		const baseUrl = status.baseUrl ?? `http://${status.host}:${status.port}`;
		const placeholder = createdToken?.token ?? "<mp_live_token>";
		if (snippetKind === "claude") {
			return `claude mcp add --transport http musepi ${mcpUrl} --header "Authorization: Bearer ${placeholder}"`;
		}
		if (snippetKind === "codex") {
			return `codex mcp add musepi --url ${mcpUrl} --bearer-token-env-var MUSEPI_API_TOKEN`;
		}
		if (snippetKind === "curl") {
			return `curl -H "Authorization: Bearer ${placeholder}" ${baseUrl}/v1/bots`;
		}
		return JSON.stringify(
			{
				mcpServers: {
					musepi: {
						type: "http",
						url: mcpUrl,
						headers: { Authorization: `Bearer ${placeholder}` },
					},
				},
			},
			null,
			2,
		);
	}, [createdToken?.token, snippetKind, status.baseUrl, status.host, status.mcpUrl, status.port]);

	const stateKind = status.error ? "error" : status.running ? "running" : "off";
	const stateLabel = status.error ? tr("statusError") : status.running ? tr("statusRunning") : tr("statusOff");

	return (
		<div className="gui-extapi-page" data-external-api-page="">
			<div className="gui-extapi-header">
				<div>
					<h2 className="gui-extapi-title">{tr("title")}</h2>
					<p className="gui-extapi-subtitle">{tr("subtitle")}</p>
				</div>
				<span className="gui-extapi-badge" data-state={stateKind} data-external-api-status="">
					<span className="gui-extapi-dot" aria-hidden />
					<span>{stateLabel}</span>
				</span>
			</div>

			<InspectorCard>
				<div className="gui-extapi-card-head">
					<h3 className="gui-extapi-card-title">{tr("serviceTitle")}</h3>
				</div>
				<div className="gui-extapi-row">
					<div className="gui-extapi-row-copy">
						<span className="gui-extapi-row-label">{tr("enableLabel")}</span>
						<span className="gui-extapi-row-hint">{status.error || tr("enableHint")}</span>
					</div>
					<Switch
						checked={status.enabled}
						disabled={!rpc || busy}
						ariaLabel={tr("enableLabel")}
						dataAttrs={{ "data-external-api-enable": "" }}
						onChange={enabled => void updateConfig({ enabled })}
					/>
				</div>
				<div className="gui-extapi-row">
					<div className="gui-extapi-row-copy">
						<span className="gui-extapi-row-label">{tr("openaiCompatLabel")}</span>
						<span className="gui-extapi-row-hint">{tr("openaiCompatHint")}</span>
					</div>
					<Switch
						checked={status.openaiCompat}
						disabled={!rpc || busy}
						ariaLabel={tr("openaiCompatLabel")}
						onChange={openaiCompat => void updateConfig({ openaiCompat })}
					/>
				</div>
				<div className="gui-extapi-bind">
					<label className="gui-extapi-field">
						<span>{tr("hostLabel")}</span>
						<input
							className="gui-extapi-input"
							value={host}
							placeholder="127.0.0.1"
							spellCheck={false}
							disabled={!rpc || busy}
							onChange={e => {
								setHost(e.target.value);
								setConfirmLan(false);
							}}
						/>
					</label>
					<label className="gui-extapi-field gui-extapi-field--port">
						<span>{tr("portLabel")}</span>
						<input
							className="gui-extapi-input"
							type="number"
							min={0}
							max={65535}
							placeholder="17830"
							value={port}
							disabled={!rpc || busy}
							onChange={e => setPort(e.target.value)}
						/>
					</label>
					<button
						type="button"
						className="gui-btn gui-btn--sm"
						disabled={!rpc || busy || !bindDirty || (needsLanConfirm && !confirmLan)}
						onClick={() =>
							void updateConfig({
								host: host.trim() || "127.0.0.1",
								port: Number(port),
								...(needsLanConfirm ? { confirmLan } : {}),
							})
						}
					>
						{tr("saveBind")}
					</button>
				</div>
				{needsLanConfirm ? (
					<label className="gui-extapi-warn">
						<input type="checkbox" checked={confirmLan} onChange={e => setConfirmLan(e.target.checked)} />
						<span>{tr("lanWarn")}</span>
					</label>
				) : null}
			</InspectorCard>

			{status.running && status.baseUrl ? (
				<InspectorCard>
					<div className="gui-extapi-card-head">
						<h3 className="gui-extapi-card-title">{tr("endpointsTitle")}</h3>
					</div>
					<div className="gui-extapi-endpoints">
						{[
							{ key: "base", label: tr("endpointBase"), value: status.baseUrl },
							{ key: "mcp", label: tr("endpointMcp"), value: status.mcpUrl },
							...(status.openaiUrl
								? [{ key: "openai", label: tr("endpointOpenai"), value: status.openaiUrl }]
								: []),
							{ key: "openapi", label: tr("endpointOpenapi"), value: status.openapiUrl },
						]
							.filter((row): row is { key: string; label: string; value: string } => Boolean(row.value))
							.map(row => (
								<div key={row.key} className="gui-extapi-endpoint">
									<span className="gui-extapi-endpoint-label">{row.label}</span>
									<code title={row.value}>{row.value}</code>
									<button
										type="button"
										className="gui-btn gui-btn--sm"
										data-external-api-copy={row.key}
										onClick={() => flashCopy(row.key, row.value)}
									>
										<IconSwap
											swapped={copiedKey === row.key}
											primary={
												<span className="gui-extapi-btn-inline">
													<Copy size={12} aria-hidden />
													<span>{tr("copy")}</span>
												</span>
											}
											secondary={
												<span className="gui-extapi-btn-inline">
													<Check size={12} aria-hidden />
													<span>{tr("copied")}</span>
												</span>
											}
										/>
									</button>
								</div>
							))}
					</div>
					<div className="gui-extapi-snippets">
						<div className="gui-extapi-snippet-head">
							<Segmented
								value={snippetKind}
								onChange={value => setSnippetKind(value as SnippetKind)}
								options={[
									{ value: "mcp", label: tr("snippetMcpJson") },
									{ value: "claude", label: tr("snippetClaude") },
									{ value: "codex", label: tr("snippetCodex") },
									{ value: "curl", label: tr("snippetCurl") },
								]}
							/>
							<button
								type="button"
								className="gui-btn gui-btn--sm"
								data-external-api-copy-snippet=""
								onClick={() => flashCopy("snippet", snippetText)}
							>
								<IconSwap
									swapped={copiedKey === "snippet"}
									primary={
										<span className="gui-extapi-btn-inline">
											<Copy size={12} aria-hidden />
											<span>{tr("copy")}</span>
										</span>
									}
									secondary={
										<span className="gui-extapi-btn-inline">
											<Check size={12} aria-hidden />
											<span>{tr("copied")}</span>
										</span>
									}
								/>
							</button>
						</div>
						<pre className="gui-extapi-pre">{snippetText}</pre>
					</div>
				</InspectorCard>
			) : null}

			{createdToken ? (
				<div className="gui-extapi-reveal" role="status" data-external-api-token-reveal="">
					<div className="gui-extapi-reveal-head">
						<strong>{tr("tokenCreatedTitle", { name: createdToken.name })}</strong>
						<button type="button" className="gui-btn gui-btn--sm" onClick={() => setCreatedToken(null)}>
							{tr("dismiss")}
						</button>
					</div>
					<span className="gui-extapi-row-hint">{tr("tokenCreatedWarn")}</span>
					<div className="gui-extapi-reveal-code">
						<code>{createdToken.token}</code>
						<button
							type="button"
							className="gui-btn gui-btn--sm"
							onClick={() => flashCopy("created", createdToken.token)}
						>
							{copiedKey === "created" ? tr("copied") : tr("copy")}
						</button>
					</div>
				</div>
			) : null}

			<InspectorCard>
				<div className="gui-extapi-card-head">
					<h3 className="gui-extapi-card-title">{tr("tokensTitle")}</h3>
					{!creating ? (
						<button
							type="button"
							className="gui-btn gui-btn--sm"
							data-external-api-new-token=""
							disabled={!rpc}
							onClick={() => setCreating(true)}
						>
							<span className="gui-extapi-btn-inline">
								<Plus size={13} aria-hidden />
								<span>{tr("newToken")}</span>
							</span>
						</button>
					) : null}
				</div>

				{creating ? (
					<div className="gui-extapi-form" data-external-api-token-form="">
						<label className="gui-extapi-field">
							<span>{tr("tokenName")}</span>
							<input
								className="gui-extapi-input"
								value={tokenName}
								placeholder={tr("tokenNamePlaceholder")}
								onChange={e => setTokenName(e.target.value)}
							/>
						</label>
						<div className="gui-extapi-group">
							<span className="gui-extapi-group-label">{tr("targetScope")}</span>
							<Segmented
								value={targetScope}
								onChange={value => setTargetScope(value as ExternalApiTargetScope)}
								options={[
									{ value: "selected", label: tr("targetSelected") },
									{ value: "all_public", label: tr("targetAllPublic") },
								]}
							/>
						</div>
						{targetScope === "selected" ? (
							<>
								{publicBots.length > 0 ? (
									<div className="gui-extapi-group">
										<span className="gui-extapi-group-label">{tr("botsLabel")}</span>
										<div className="gui-extapi-chips">
											{publicBots.map(bot => (
												<label key={bot.id} className="gui-extapi-chip">
													<input
														type="checkbox"
														checked={botIds.includes(bot.id)}
														onChange={() => toggleString(botIds, setBotIds, bot.id)}
													/>
													<span>{bot.name}</span>
												</label>
											))}
										</div>
									</div>
								) : null}
								{groups.length > 0 ? (
									<div className="gui-extapi-group">
										<span className="gui-extapi-group-label">{tr("groupsLabel")}</span>
										<div className="gui-extapi-chips">
											{groups.map(group => (
												<label key={group.id} className="gui-extapi-chip">
													<input
														type="checkbox"
														checked={groupIds.includes(group.id)}
														onChange={() => toggleString(groupIds, setGroupIds, group.id)}
													/>
													<span>{group.name}</span>
												</label>
											))}
										</div>
									</div>
								) : null}
							</>
						) : null}
						{privateBots.length > 0 ? (
							<div className="gui-extapi-group">
								<span className="gui-extapi-group-label">{tr("privateBotsLabel")}</span>
								<div className="gui-extapi-chips">
									{privateBots.map(bot => (
										<label key={bot.id} className="gui-extapi-chip" data-warn="true">
											<input
												type="checkbox"
												checked={privateBotIds.includes(bot.id)}
												onChange={() => toggleString(privateBotIds, setPrivateBotIds, bot.id)}
											/>
											<span>{bot.name}</span>
										</label>
									))}
								</div>
								{privateBotIds.length > 0 ? (
									<label className="gui-extapi-warn">
										<input
											type="checkbox"
											checked={confirmPrivate}
											onChange={e => setConfirmPrivate(e.target.checked)}
										/>
										<span>{tr("confirmPrivate")}</span>
									</label>
								) : null}
							</div>
						) : null}
						<div className="gui-extapi-group">
							<span className="gui-extapi-group-label">{tr("scopesLabel")}</span>
							<div className="gui-extapi-chips">
								{EXTERNAL_API_SCOPES.map(scope => (
									<label
										key={scope}
										className="gui-extapi-chip"
										data-warn={EXTERNAL_API_HIGH_RISK_SCOPES.includes(scope) ? "true" : undefined}
									>
										<input
											type="checkbox"
											checked={scopes.includes(scope)}
											onChange={() => toggleScope(scope)}
										/>
										<span>{scope}</span>
									</label>
								))}
							</div>
							{hasHighRisk ? (
								<label className="gui-extapi-warn">
									<input
										type="checkbox"
										checked={confirmHighRisk}
										onChange={e => setConfirmHighRisk(e.target.checked)}
									/>
									<span>{tr("confirmHighRisk")}</span>
								</label>
							) : null}
						</div>
						<Disclosure
							lazy
							summary={
								<span className="gui-extapi-btn-inline" style={{ fontSize: 12, color: "var(--fg-muted)" }}>
									<ChevronDown size={13} aria-hidden />
									<span>{tr("advancedLimits")}</span>
								</span>
							}
						>
							<div className="gui-extapi-limits">
								<label className="gui-extapi-field">
									<span>{tr("expireDays")}</span>
									<input
										className="gui-extapi-input"
										type="number"
										min={1}
										max={3650}
										placeholder={tr("expireNever")}
										value={expireDays}
										onChange={e => setExpireDays(e.target.value)}
									/>
								</label>
								<label className="gui-extapi-field">
									<span>{tr("maxConcurrent")}</span>
									<input
										className="gui-extapi-input"
										type="number"
										min={1}
										max={500}
										placeholder="∞"
										value={maxConcurrent}
										onChange={e => setMaxConcurrent(e.target.value)}
									/>
								</label>
								<label className="gui-extapi-field">
									<span>{tr("rateLimit")}</span>
									<input
										className="gui-extapi-input"
										type="number"
										min={1}
										max={10000}
										placeholder="∞"
										value={rateLimit}
										onChange={e => setRateLimit(e.target.value)}
									/>
								</label>
							</div>
						</Disclosure>
						<div className="gui-extapi-form-actions">
							<button type="button" className="gui-btn gui-btn--sm" onClick={() => setCreating(false)}>
								{tr("cancel")}
							</button>
							<button
								type="button"
								className="gui-btn gui-btn--sm gui-btn--primary"
								data-external-api-submit-token=""
								disabled={
									busy ||
									!tokenName.trim() ||
									scopes.length === 0 ||
									(privateBotIds.length > 0 && !confirmPrivate) ||
									(hasHighRisk && !confirmHighRisk)
								}
								onClick={() => void handleCreateToken()}
							>
								{tr("createToken")}
							</button>
						</div>
					</div>
				) : null}

				{status.tokens.length === 0 ? (
					<div className="gui-extapi-empty">{tr("noTokens")}</div>
				) : (
					status.tokens.map(tok => (
						<div key={tok.id} className="gui-extapi-token-row" data-external-api-token={tok.id}>
							<div className="gui-extapi-token-main">
								<div className="gui-extapi-token-title">
									<span>{tok.name}</span>
									<span className="gui-extapi-tag">{tok.prefix}…</span>
									{tok.paused ? <span className="gui-extapi-tag">{tr("paused")}</span> : null}
								</div>
								<span className="gui-extapi-row-hint">
									{targetSummary(tok)} · {tok.scopes.join(", ")} ·{" "}
									{formatTime(tok.lastUsedAt, locale, tr("neverUsed"))}
								</span>
							</div>
							<div className="gui-extapi-token-actions">
								<button
									type="button"
									className="gui-btn gui-btn--sm"
									disabled={busy}
									onClick={() => void handleTogglePause(tok)}
								>
									{tok.paused ? tr("resume") : tr("pause")}
								</button>
								<button
									type="button"
									className="gui-btn gui-btn--sm"
									data-external-api-revoke={tok.id}
									disabled={busy}
									onClick={() => void handleRevoke(tok)}
								>
									<span className="gui-extapi-btn-inline">
										<Trash2 size={12} aria-hidden />
										<span>{tr("revoke")}</span>
									</span>
								</button>
							</div>
						</div>
					))
				)}
			</InspectorCard>

			<InspectorCard>
				<Disclosure
					lazy
					open={runsOpen}
					onOpenChange={setRunsOpen}
					summaryClassName="gui-extapi-disclosure-head"
					summary={
						<>
							<span>{tr("runsTitle")}</span>
							<ChevronDown size={15} aria-hidden />
						</>
					}
				>
					<div className="gui-extapi-disclosure-body">
						<div className="gui-extapi-disclosure-tools">
							<span className="gui-extapi-row-hint">{runs.length}</span>
							<button type="button" className="gui-btn gui-btn--sm" onClick={() => void loadRuns()}>
								<span className="gui-extapi-btn-inline">
									<RefreshCw size={12} aria-hidden />
									<span>{tr("refresh")}</span>
								</span>
							</button>
						</div>
						{runs.length === 0 ? (
							<div className="gui-extapi-empty">{tr("noRuns")}</div>
						) : (
							runs.map(run => (
								<div key={run.id} className="gui-extapi-token-row">
									<div className="gui-extapi-token-main">
										<span className="gui-extapi-row-label">
											{run.targetName} ({run.kind})
										</span>
										<span className="gui-extapi-row-hint">
											{run.id} · {formatTime(run.updatedAt, locale, "")}
										</span>
									</div>
									<span
										className={`gui-extapi-tag${
											run.status === "failed"
												? " gui-extapi-tag--err"
												: run.status === "completed"
													? " gui-extapi-tag--ok"
													: ""
										}`}
									>
										{run.status}
									</span>
								</div>
							))
						)}
					</div>
				</Disclosure>
			</InspectorCard>

			<InspectorCard>
				<Disclosure
					lazy
					open={auditOpen}
					onOpenChange={setAuditOpen}
					summaryClassName="gui-extapi-disclosure-head"
					summary={
						<>
							<span>{tr("auditTitle")}</span>
							<ChevronDown size={15} aria-hidden />
						</>
					}
				>
					<div className="gui-extapi-disclosure-body">
						<div className="gui-extapi-disclosure-tools">
							<span className="gui-extapi-row-hint">{tr("auditHint")}</span>
							<div className="gui-extapi-token-actions">
								<button type="button" className="gui-btn gui-btn--sm" onClick={() => void loadAudit()}>
									<span className="gui-extapi-btn-inline">
										<RefreshCw size={12} aria-hidden />
										<span>{tr("refresh")}</span>
									</span>
								</button>
								{audit.entries.length > 0 ? (
									<button
										type="button"
										className="gui-btn gui-btn--sm"
										onClick={() => void handleClearAudit()}
									>
										{tr("clearAudit")}
									</button>
								) : null}
							</div>
						</div>
						{audit.entries.length === 0 ? (
							<div className="gui-extapi-empty">{tr("noAudit")}</div>
						) : (
							audit.entries.map((entry, idx) => (
								<div key={`${entry.time}-${idx}`} className="gui-extapi-token-row">
									<div className="gui-extapi-token-main">
										<span className="gui-extapi-row-label">
											{entry.method} {entry.path}
											{entry.targetName ? ` → ${entry.targetName}` : ""}
										</span>
										<span className="gui-extapi-row-hint">
											{entry.tokenName ?? tr("unauthenticated")} · {formatTime(entry.time, locale, "")} ·{" "}
											{entry.durationMs}ms
										</span>
									</div>
									<span
										className={`gui-extapi-tag${entry.status >= 400 ? " gui-extapi-tag--err" : " gui-extapi-tag--ok"}`}
									>
										{entry.status}
									</span>
								</div>
							))
						)}
					</div>
				</Disclosure>
			</InspectorCard>
		</div>
	);
}

export default ExternalApiSettingsPage;
