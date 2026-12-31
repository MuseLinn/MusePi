import type { RpcClient } from "@musepi/client-core";
import { Markdown, t, useThemeCatalog, useUiThemePreferences } from "@musepi/client-core";
import { pushActionToast } from "@musepi/client-core/src/lib/action-toast";
import { dispatchDeepLink } from "@musepi/client-core/src/lib/deep-link/registry";
import { copyToClipboard, openPathInFileManager } from "@musepi/client-core/src/lib/electron";
import { Disclosure, Reveal } from "@musepi/client-ui-primitives";
import type {
	PluginStaticAgentSummary,
	PluginStaticHookSummary,
	PluginStaticInventory,
	PluginStaticMcpSummary,
} from "@musepi/pi-wire";
import {
	Check as CheckIconData,
	ChevronDown as ChevronDownIconData,
	ChevronRight as ChevronRightIconData,
	Copy as CopyIconData,
} from "lucide";
import { AlertTriangle, ExternalLink, FolderOpen, PanelRightOpen, RefreshCw, Sparkles } from "lucide-react";
import { MorphIcon } from "morphicons/react";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import {
	type LiveMcpServerInfo,
	matchPluginMcpServers,
	matchPluginThemes,
	parseMarkdownFrontmatter,
} from "./plugin-detail-tabs";

const MARKDOWN_CACHE_LIMIT = 48;
const markdownFileCache = new Map<string, string | null>();
const markdownMetaCache = new Map<string, Record<string, string>>();

export function markdownCacheGet(key: string): string | null | undefined {
	if (!markdownFileCache.has(key)) return undefined;
	const value = markdownFileCache.get(key) ?? null;
	markdownFileCache.delete(key);
	markdownFileCache.set(key, value);
	return value;
}

export function markdownCacheSet(key: string, value: string | null, meta?: Record<string, string>): void {
	markdownFileCache.set(key, value);
	if (meta && Object.keys(meta).length > 0) markdownMetaCache.set(key, meta);
	else markdownMetaCache.delete(key);
	if (markdownFileCache.size > MARKDOWN_CACHE_LIMIT) {
		const oldest = markdownFileCache.keys().next().value;
		if (oldest !== undefined) {
			markdownFileCache.delete(oldest);
			markdownMetaCache.delete(oldest);
		}
	}
}

export function parentDirOf(filePath: string): string | undefined {
	const idx = Math.max(filePath.lastIndexOf("/"), filePath.lastIndexOf("\\"));
	return idx > 0 ? filePath.slice(0, idx) : undefined;
}

function DisclosureChevron({ open }: { open: boolean }): ReactNode {
	return (
		<MorphIcon
			icon={open ? ChevronDownIconData : ChevronRightIconData}
			size={13}
			spring="snappy"
			reducedMotion="user"
			className="gui-plugin-disclosure-chevron"
		/>
	);
}

/** Tactile copy icon button with `Copy` ↔ `Check` morph feedback and auto-reset. */
export function CopyTextButton({
	text,
	ariaLabel,
	toastKey,
	className,
	size = 12,
}: {
	text: string;
	ariaLabel: string;
	toastKey: string;
	className?: string;
	size?: number;
}): ReactNode {
	const [copied, setCopied] = useState(false);

	useEffect(() => {
		if (!copied) return;
		const id = window.setTimeout(() => setCopied(false), 1600);
		return () => window.clearTimeout(id);
	}, [copied]);

	return (
		<button
			type="button"
			className={className ?? "gui-plugin-inline-icon-btn"}
			title={ariaLabel}
			aria-label={ariaLabel}
			onClick={e => {
				e.stopPropagation();
				void copyToClipboard(text).then(ok => {
					if (ok) {
						setCopied(true);
						pushActionToast({ kind: "success", message: t("settings.copied"), dedupeKey: toastKey });
					}
				});
			}}
		>
			<MorphIcon icon={copied ? CheckIconData : CopyIconData} size={size} spring="snappy" reducedMotion="user" />
		</button>
	);
}

/** Displays a backing file path with copy-path and reveal-in-folder actions. */
export function PluginFilePathBar({ filePath }: { filePath: string }): ReactNode {
	return (
		<div className="gui-plugin-path-bar">
			<code className="gui-plugin-path-text" title={filePath}>
				{filePath}
			</code>
			<div className="gui-plugin-path-actions">
				<CopyTextButton text={filePath} ariaLabel={t("marketplace.pluginCopyPath")} toastKey="plugin:path" />
				<button
					type="button"
					className="gui-plugin-inline-icon-btn"
					title={t("marketplace.pluginRevealInFolder")}
					aria-label={t("marketplace.pluginRevealInFolder")}
					onClick={e => {
						e.stopPropagation();
						void openPathInFileManager(filePath);
					}}
				>
					<FolderOpen size={12} aria-hidden="true" />
				</button>
			</div>
		</div>
	);
}

/**
 * Shared lazy-loading expandable Markdown row used for Skills, Rules, and Agents.
 * Summary shows name, description, optional token pill, and hover-reveal copy-path button.
 */
export function PluginMarkdownInspectorRow({
	name,
	displayPrefix = "",
	description,
	filePath,
	tokens,
	rpc,
	fallbackRead,
}: {
	name: string;
	displayPrefix?: string;
	description?: string;
	filePath?: string;
	tokens?: number;
	rpc: RpcClient | null;
	fallbackRead?: () => Promise<{ content: string | null }>;
}): ReactNode {
	const [open, setOpen] = useState(false);
	const cacheKey = filePath ?? `md:${displayPrefix}${name}`;
	const [body, setBody] = useState<string | null>(() => (filePath ? (markdownCacheGet(filePath) ?? null) : null));
	const [meta, setMeta] = useState<Record<string, string>>(() => markdownMetaCache.get(cacheKey) ?? {});
	const [loading, setLoading] = useState(false);

	useEffect(() => {
		if (!open || !rpc) return;
		const cached = markdownCacheGet(cacheKey);
		if (cached !== undefined) {
			setBody(cached);
			setMeta(markdownMetaCache.get(cacheKey) ?? {});
			return;
		}
		if (!filePath && !fallbackRead) return;
		let alive = true;
		setLoading(true);
		const req = filePath ? rpc.request<{ content: string | null }>("fs.read", { path: filePath }) : fallbackRead!();
		void req
			.then(res => {
				const parsed = res?.content ? parseMarkdownFrontmatter(res.content) : null;
				const text = parsed ? parsed.body : null;
				markdownCacheSet(cacheKey, text, parsed?.meta);
				if (alive) {
					setBody(text);
					setMeta(parsed?.meta ?? {});
				}
			})
			.catch(() => {
				if (alive) {
					setBody(null);
					setMeta({});
				}
			})
			.finally(() => {
				if (alive) setLoading(false);
			});
		return () => {
			alive = false;
		};
	}, [open, rpc, filePath, cacheKey, fallbackRead]);

	const metaEntries = Object.entries(meta).filter(([k]) => k === "trigger" || k === "globs" || k === "alwaysApply");

	return (
		<div className="gui-plugin-skill-item gui-plugin-md-row" data-open={open ? "true" : undefined}>
			<div className="gui-plugin-md-head">
				<button
					type="button"
					className="gui-disclosure-summary gui-plugin-skill-summary"
					aria-expanded={open}
					onClick={() => setOpen(v => !v)}
				>
					<DisclosureChevron open={open} />
					<span className="gui-plugin-skill-main">
						<span className="gui-plugin-skill-title-row">
							<code className="gui-plugin-cap-name">
								{displayPrefix}
								{name}
							</code>
							{typeof tokens === "number" && tokens > 0 && (
								<span className="gui-plugin-cap-tokens">~{tokens} tok</span>
							)}
						</span>
						{description ? <span className="gui-plugin-cap-desc">{description}</span> : null}
					</span>
				</button>
				{filePath && (
					<CopyTextButton
						text={filePath}
						ariaLabel={t("marketplace.pluginCopyPath")}
						toastKey="plugin:path"
						className="gui-plugin-inline-icon-btn gui-plugin-row-hover-action gui-plugin-md-copy"
					/>
				)}
			</div>
			<Reveal open={open}>
				<div className="gui-plugin-skill-body">
					{filePath && <PluginFilePathBar filePath={filePath} />}
					{metaEntries.length > 0 && (
						<div className="gui-plugin-md-meta">
							{metaEntries.map(([k, v]) => (
								<span key={k} className="gui-ext-item-tag">
									{k}: {v}
								</span>
							))}
						</div>
					)}
					{loading ? (
						<div className="gui-plugin-cap-desc">{t("marketplace.pluginMarkdownLoading")}</div>
					) : body ? (
						<div className="gui-plugin-md-content">
							<Markdown text={body} basePath={filePath ? parentDirOf(filePath) : undefined} allowHtml />
						</div>
					) : (
						<div className="gui-plugin-cap-desc">{description ?? t("tools.noContent")}</div>
					)}
				</div>
			</Reveal>
		</div>
	);
}

/** Dedicated Agents tab inspector: expandable `agents/*.md` specs + extra runtime subagents. */
export function PluginAgentsList({
	declared,
	runtimeSubagents,
	rpc,
}: {
	declared?: PluginStaticInventory | null;
	runtimeSubagents?: readonly string[];
	rpc: RpcClient | null;
}): ReactNode {
	const list: readonly PluginStaticAgentSummary[] =
		declared?.agentDetails && declared.agentDetails.length > 0
			? declared.agentDetails
			: (declared?.items.agents ?? []).map(name => ({ name }));

	const declaredNames = new Set(list.map(a => a.name));
	const extraRuntime = (runtimeSubagents ?? []).filter(name => !declaredNames.has(name));

	if (list.length === 0 && extraRuntime.length === 0) {
		if ((declared?.counts.agents ?? 0) > 0) {
			return (
				<div className="gui-ext-plugins-desc">
					{t("tools.pluginGroupDeclaredCount", { count: declared!.counts.agents })}
				</div>
			);
		}
		return null;
	}

	return (
		<div className="gui-plugin-tab-stack">
			{list.length > 0 && (
				<div className="gui-plugin-cap-list">
					{list.map(agent => (
						<PluginMarkdownInspectorRow
							key={agent.name}
							name={agent.name}
							description={agent.description}
							filePath={agent.filePath}
							rpc={rpc}
						/>
					))}
				</div>
			)}
			{extraRuntime.length > 0 && (
				<section className="gui-plugin-cap-section">
					<div className="gui-ext-detail-label">{t("marketplace.pluginAgentExtraRuntime")}</div>
					<div className="gui-plugin-named-list">
						{extraRuntime.map(name => (
							<span key={name} className="gui-plugin-named-chip">
								{name}
							</span>
						))}
					</div>
				</section>
			)}
		</div>
	);
}

function hookEventDescription(event: string | undefined): string | null {
	switch (event) {
		case "PreToolUse":
			return t("marketplace.pluginHookEventPreToolUse");
		case "PostToolUse":
			return t("marketplace.pluginHookEventPostToolUse");
		case "UserPromptSubmit":
			return t("marketplace.pluginHookEventUserPromptSubmit");
		case "Stop":
			return t("marketplace.pluginHookEventStop");
		case "SessionStart":
			return t("marketplace.pluginHookEventSessionStart");
		default:
			return null;
	}
}

function HookRow({ hook, rpc }: { hook: PluginStaticHookSummary; rpc: RpcClient | null }): ReactNode {
	const [open, setOpen] = useState(false);
	const [scriptBody, setScriptBody] = useState<string | null>(() =>
		hook.filePath && !hook.rawDefinition ? (markdownCacheGet(`hook:${hook.filePath}`) ?? null) : null,
	);
	const [loading, setLoading] = useState(false);

	useEffect(() => {
		if (!open || !rpc || hook.rawDefinition || !hook.filePath) return;
		const key = `hook:${hook.filePath}`;
		const cached = markdownCacheGet(key);
		if (cached !== undefined) {
			setScriptBody(cached);
			return;
		}
		let alive = true;
		setLoading(true);
		void rpc
			.request<{ content: string | null }>("fs.read", { path: hook.filePath })
			.then(res => {
				const text = res?.content ?? null;
				markdownCacheSet(key, text);
				if (alive) setScriptBody(text);
			})
			.catch(() => {
				if (alive) setScriptBody(null);
			})
			.finally(() => {
				if (alive) setLoading(false);
			});
		return () => {
			alive = false;
		};
	}, [open, rpc, hook.filePath, hook.rawDefinition]);

	const eventDesc = hookEventDescription(hook.event);
	return (
		<Disclosure
			open={open}
			onOpenChange={setOpen}
			className="gui-plugin-skill-item"
			summaryClassName="gui-plugin-skill-summary"
			summary={
				<>
					<DisclosureChevron open={open} />
					<span className="gui-plugin-hook-summary-main">
						<span className="gui-plugin-hook-head">
							<code className="gui-plugin-cap-name">{hook.name}</code>
							{hook.event && <span className="gui-ext-item-tag">{hook.event}</span>}
						</span>
						{hook.command && <code className="gui-plugin-hook-cmd-preview">{hook.command}</code>}
					</span>
				</>
			}
		>
			<div className="gui-plugin-skill-body">
				{hook.filePath && <PluginFilePathBar filePath={hook.filePath} />}
				<dl className="gui-plugin-hook-kv">
					{hook.event && (
						<div>
							<dt>{t("marketplace.pluginHookEvent")}</dt>
							<dd>
								<code>{hook.event}</code>
								{eventDesc ? <span className="gui-plugin-hook-event-desc">{eventDesc}</span> : null}
							</dd>
						</div>
					)}
					{hook.matcher && (
						<div>
							<dt>{t("marketplace.pluginHookMatcher")}</dt>
							<dd>
								<code>{hook.matcher}</code>
							</dd>
						</div>
					)}
					{hook.command && (
						<div>
							<dt>{t("marketplace.pluginHookCommand")}</dt>
							<dd className="gui-plugin-hook-cmd-row">
								<code className="gui-plugin-hook-cmd-box">{hook.command}</code>
								<CopyTextButton
									text={hook.command}
									ariaLabel={t("marketplace.pluginCopyCommand")}
									toastKey="plugin:hook-cmd"
								/>
							</dd>
						</div>
					)}
					{typeof hook.timeout === "number" && (
						<div>
							<dt>{t("marketplace.pluginHookTimeout")}</dt>
							<dd>{`${hook.timeout}s`}</dd>
						</div>
					)}
				</dl>
				{hook.rawDefinition ? (
					<div className="gui-plugin-hook-def-block">
						<div className="gui-ext-detail-label">{t("marketplace.pluginHookDefinition")}</div>
						<pre className="gui-plugin-hook-json">{hook.rawDefinition}</pre>
					</div>
				) : hook.filePath ? (
					<div className="gui-plugin-hook-def-block">
						<div className="gui-ext-detail-label">{t("marketplace.pluginHookScript")}</div>
						{loading ? (
							<div className="gui-plugin-cap-desc">{t("marketplace.pluginMarkdownLoading")}</div>
						) : scriptBody ? (
							<pre className="gui-plugin-hook-json">{scriptBody}</pre>
						) : (
							<div className="gui-plugin-cap-desc">{t("tools.noContent")}</div>
						)}
					</div>
				) : null}
			</div>
		</Disclosure>
	);
}

/** Dedicated Hooks tab panel with amber security banner and structured hook inspectors. */
export function PluginHooksPanel({
	declared,
	rpc,
}: {
	declared?: PluginStaticInventory | null;
	rpc: RpcClient | null;
}): ReactNode {
	const list: readonly PluginStaticHookSummary[] =
		declared?.hookDetails && declared.hookDetails.length > 0
			? declared.hookDetails
			: (declared?.items.hooks ?? []).map(name => ({ name }));

	if (list.length === 0) {
		if ((declared?.counts.hooks ?? 0) > 0) {
			return (
				<div className="gui-ext-plugins-desc">
					{t("tools.pluginGroupDeclaredCount", { count: declared!.counts.hooks })}
				</div>
			);
		}
		return null;
	}

	return (
		<div className="gui-plugin-tab-stack">
			<div className="gui-plugin-alert-banner gui-plugin-alert-banner--warn" role="note">
				<AlertTriangle size={14} className="shrink-0" aria-hidden="true" />
				<span>{t("marketplace.pluginHookSecurityWarning")}</span>
			</div>
			<div className="gui-plugin-cap-list">
				{list.map((hook, i) => (
					<HookRow key={`${hook.name}:${hook.event ?? ""}:${hook.matcher ?? ""}:${i}`} hook={hook} rpc={rpc} />
				))}
			</div>
		</div>
	);
}

/** Overview alert banner when one or more declared MCP servers are disconnected. */
export function PluginMcpErrorBanner({
	errorCount,
	onViewServers,
}: {
	errorCount: number;
	onViewServers(): void;
}): ReactNode {
	if (errorCount <= 0) return null;
	return (
		<div className="gui-plugin-alert-banner gui-plugin-alert-banner--error" role="alert">
			<AlertTriangle size={14} className="shrink-0" aria-hidden="true" />
			<span className="min-w-0 flex-1">{t("marketplace.pluginMcpErrorBanner", { count: errorCount })}</span>
			<button type="button" className="gui-btn gui-btn--sm" onClick={onViewServers}>
				{t("marketplace.pluginMcpViewServers")}
			</button>
		</div>
	);
}

interface ProbeState {
	readonly status: "idle" | "probing" | "ok" | "error";
	readonly message?: string;
}

export function dispatchPluginFixPrompt(prompt: string): void {
	if (typeof window === "undefined") return;
	window.dispatchEvent(new CustomEvent("musepi-fix-plugin", { detail: { prompt } }));
}

/** Upgraded MCP tab panel showing live connection state, transport, command/URL, probe, fix-with-agent jump, and connector link. */
export function PluginMcpPanel({
	declaredNames,
	declaredDetails,
	liveServers,
	pluginActive,
	pluginName,
	rpc,
	onViewAccounts,
	onClose,
}: {
	declaredNames?: readonly string[];
	declaredDetails?: readonly PluginStaticMcpSummary[];
	liveServers: readonly LiveMcpServerInfo[] | null;
	pluginActive: boolean;
	pluginName?: string;
	rpc: RpcClient | null;
	onViewAccounts?(): void;
	onClose(): void;
}): ReactNode {
	const [probeByServer, setProbeByServer] = useState<Record<string, ProbeState>>({});
	const matched = useMemo(
		() => matchPluginMcpServers(declaredNames, declaredDetails, liveServers, pluginActive),
		[declaredNames, declaredDetails, liveServers, pluginActive],
	);

	if (matched.servers.length === 0) return null;

	const runProbe = (name: string): void => {
		if (!rpc) return;
		setProbeByServer(prev => ({ ...prev, [name]: { status: "probing" } }));
		void rpc
			.request<{ ok?: boolean; error?: string }>("mcp.servers.probe", { name })
			.then(res => {
				if (res?.ok) {
					setProbeByServer(prev => ({
						...prev,
						[name]: { status: "ok", message: t("marketplace.pluginMcpProbeOk") },
					}));
				} else {
					setProbeByServer(prev => ({
						...prev,
						[name]: {
							status: "error",
							message: t("marketplace.pluginMcpProbeFailed", { error: res?.error ?? "unknown error" }),
						},
					}));
				}
			})
			.catch((err: unknown) => {
				setProbeByServer(prev => ({
					...prev,
					[name]: {
						status: "error",
						message: t("marketplace.pluginMcpProbeFailed", {
							error: err instanceof Error ? err.message : String(err),
						}),
					},
				}));
			});
	};

	const statusLabel = (srv: (typeof matched.servers)[number]): string => {
		if (srv.needsSetup) return t("marketplace.pluginAuthNeedsSetup");
		if (srv.authRequired) return t("marketplace.pluginAuthUnauthenticated");
		switch (srv.status) {
			case "connected":
				return t("marketplace.pluginMcpStatusConnected");
			case "connecting":
				return t("marketplace.pluginMcpStatusConnecting");
			case "disconnected":
				return t("marketplace.pluginMcpStatusDisconnected");
			default:
				return t("marketplace.pluginMcpStatusDeclared");
		}
	};

	return (
		<div className="gui-plugin-tab-stack">
			{matched.servers.map(srv => {
				const probe = probeByServer[srv.name] ?? { status: "idle" };
				const target = srv.command ?? srv.url;
				const needsAuth = srv.authRequired || srv.needsSetup;
				const hasFailure = srv.isError || probe.status === "error";
				const fixErrorText = probe.status === "error" && probe.message ? probe.message : statusLabel(srv);
				return (
					<div
						key={srv.name}
						className={`gui-plugin-mcp-card${srv.isError ? " gui-plugin-mcp-card--error" : needsAuth ? " gui-plugin-mcp-card--warn" : ""}`}
					>
						<div className="gui-plugin-mcp-head">
							<span
								className={`gui-ext-dot${
									srv.status === "connected"
										? ""
										: needsAuth
											? " gui-ext-dot--warn"
											: srv.status === "disconnected"
												? " gui-ext-dot--error"
												: " gui-ext-dot--off"
								}`}
							/>
							<code className="gui-plugin-cap-name">{srv.name}</code>
							{srv.transport && <span className="gui-ext-item-tag">{srv.transport}</span>}
							<span
								className={`gui-ext-item-tag${
									srv.isError ? " gui-ext-item-tag--err" : needsAuth ? " gui-ext-item-tag--warn" : ""
								}`}
							>
								{statusLabel(srv)}
							</span>
						</div>
						{target && (
							<div className="gui-plugin-path-bar">
								<code className="gui-plugin-path-text" title={target}>
									{target}
								</code>
								<CopyTextButton
									text={target}
									ariaLabel={
										srv.command ? t("marketplace.pluginCopyCommand") : t("marketplace.pluginCopyPath")
									}
									toastKey="plugin:mcp-target"
								/>
							</div>
						)}
						{probe.status !== "idle" && probe.message && (
							<div
								className={`gui-plugin-mcp-probe-msg${
									probe.status === "error" ? " gui-plugin-mcp-probe-msg--error" : ""
								}`}
								role="status"
							>
								{probe.message}
							</div>
						)}
						<div className="gui-plugin-mcp-actions">
							{needsAuth && onViewAccounts && (
								<button type="button" className="gui-btn gui-btn--sm gui-btn-primary" onClick={onViewAccounts}>
									{t("marketplace.pluginAuthGoToAccounts")}
								</button>
							)}
							<button
								type="button"
								className="gui-btn gui-btn--sm"
								disabled={!rpc || probe.status === "probing"}
								onClick={() => runProbe(srv.name)}
							>
								<RefreshCw
									size={12}
									className={probe.status === "probing" ? "gui-spin" : undefined}
									aria-hidden="true"
								/>
								{probe.status === "probing"
									? t("marketplace.pluginMcpProbing")
									: t("marketplace.pluginMcpProbe")}
							</button>
							{hasFailure && (
								<button
									type="button"
									className="gui-btn gui-btn--sm"
									onClick={() => {
										const prompt = t("marketplace.pluginMcpFixPrompt", {
											plugin: pluginName ?? srv.name,
											server: srv.name,
											error: fixErrorText,
										});
										dispatchPluginFixPrompt(prompt);
										onClose();
									}}
								>
									<Sparkles size={12} aria-hidden="true" />
									{t("marketplace.pluginFixWithAgent")}
								</button>
							)}
							<button
								type="button"
								className="gui-btn gui-btn--sm"
								onClick={() => {
									dispatchDeepLink(`app://mcp/${encodeURIComponent(srv.name)}`);
									onClose();
								}}
							>
								<span>{t("marketplace.pluginMcpManageInConnectors")}</span>
								<ExternalLink size={11} aria-hidden="true" />
							</button>
						</div>
					</div>
				);
			})}
		</div>
	);
}

interface DiscoveredMcpApp {
	readonly serverName: string;
	readonly toolName: string;
	readonly title?: string;
	readonly description?: string;
	readonly ui?: { readonly resourceUri?: string };
}

/** Discovers live MCP Apps exposed by a plugin's declared MCP servers and offers one-click sidebar launch. */
export function PluginMcpAppsList({
	serverNames,
	rpc,
	enabled,
	onClose,
}: {
	serverNames: readonly string[] | undefined;
	rpc: RpcClient | null;
	enabled: boolean;
	onClose(): void;
}): ReactNode {
	const [apps, setApps] = useState<readonly DiscoveredMcpApp[]>([]);
	const serverKey = (serverNames ?? []).join(",");

	useEffect(() => {
		if (!rpc || !enabled || !serverNames || serverNames.length === 0) {
			setApps([]);
			return;
		}
		const wanted = new Set(serverNames.map(n => n.toLowerCase()));
		let alive = true;
		let cwd = "";
		try {
			cwd = typeof localStorage !== "undefined" ? (localStorage.getItem("musepi-gui-project") ?? "") : "";
		} catch {
			cwd = "";
		}
		void rpc
			.request<{ apps?: DiscoveredMcpApp[] }>("mcp.apps.list", cwd ? { cwd } : {})
			.then(res => {
				if (!alive) return;
				const filtered = (res?.apps ?? []).filter(
					app => typeof app.ui?.resourceUri === "string" && wanted.has(app.serverName.toLowerCase()),
				);
				setApps(filtered);
			})
			.catch(() => {
				if (alive) setApps([]);
			});
		return () => {
			alive = false;
		};
	}, [rpc, enabled, serverKey]);

	if (apps.length === 0) return null;

	return (
		<section className="gui-plugin-cap-section">
			<div className="gui-ext-detail-label">
				{t("marketplace.pluginMcpApps")} · {apps.length}
			</div>
			<div className="gui-plugin-cap-list">
				{apps.map(app => {
					const appKey = `${app.serverName}/${app.toolName}`;
					return (
						<div key={appKey} className="gui-plugin-cap-row">
							<div className="gui-plugin-cap-row-head">
								<span className="gui-plugin-cap-name">{app.title || app.toolName}</span>
								<code className="gui-plugin-cap-code">{appKey}</code>
								<button
									type="button"
									className="gui-btn gui-btn--sm gui-plugin-ui-open-btn"
									onClick={() => {
										dispatchDeepLink(`app://panel/mcp-app:${appKey}?focus=1`);
										onClose();
									}}
								>
									<PanelRightOpen size={12} aria-hidden="true" />
									<span>{t("marketplace.pluginOpenInSidebar")}</span>
								</button>
							</div>
							{app.description ? <div className="gui-plugin-cap-desc">{app.description}</div> : null}
						</div>
					);
				})}
			</div>
		</section>
	);
}

/**
 * Antigravity-style Themes overview block for theme plugins:
 * displays mini palette swatches, mode pills, one-click Apply / Applied, and Open Appearance CTA.
 */
export function PluginThemesSection({
	identifiers,
	onClose,
}: {
	identifiers: readonly (string | null | undefined)[];
	onClose(): void;
}): ReactNode {
	const catalog = useThemeCatalog();
	const { lightThemeId, darkThemeId, unifiedMode, unifiedThemeId, setUnifiedMode, setLightTheme, setDarkTheme } =
		useUiThemePreferences();
	const [open, setOpen] = useState(true);
	const matched = useMemo(
		() => matchPluginThemes(catalog.pluginThemes, identifiers),
		[catalog.pluginThemes, identifiers],
	);

	if (matched.length === 0) return null;

	const isApplied = (themeId: string, mode: "light" | "dark"): boolean => {
		if (unifiedMode && unifiedThemeId === themeId) return true;
		return mode === "dark" ? darkThemeId === themeId : lightThemeId === themeId;
	};

	const applyTheme = (themeId: string, mode: "light" | "dark"): void => {
		setUnifiedMode(false);
		if (mode === "dark") setDarkTheme(themeId);
		else setLightTheme(themeId);
	};

	return (
		<section className="gui-plugin-cap-section">
			<Disclosure
				open={open}
				onOpenChange={setOpen}
				summaryClassName="gui-plugin-cap-group-head"
				summary={
					<>
						<DisclosureChevron open={open} />
						<span className="gui-plugin-cap-group-title">{t("marketplace.pluginThemes")}</span>
						<span className="gui-plugin-tab-count">{matched.length}</span>
						<span
							role="button"
							tabIndex={0}
							className="gui-plugin-cap-more"
							onClick={e => {
								e.stopPropagation();
								window.dispatchEvent(
									new CustomEvent("musepi-gui-open-settings-section", { detail: "appearance" }),
								);
								onClose();
							}}
							onKeyDown={e => {
								if (e.key === "Enter" || e.key === " ") {
									e.preventDefault();
									e.stopPropagation();
									window.dispatchEvent(
										new CustomEvent("musepi-gui-open-settings-section", { detail: "appearance" }),
									);
									onClose();
								}
							}}
						>
							{t("marketplace.pluginOpenAppearance")}
						</span>
					</>
				}
			>
				<div className="gui-plugin-theme-list">
					{matched.map(theme => {
						const applied = isApplied(theme.id, theme.mode);
						return (
							<div key={theme.id} className="gui-plugin-theme-row">
								<span
									className="gui-plugin-theme-swatch"
									style={{
										backgroundColor: theme.swatches.bg,
										borderColor: theme.swatches.accent,
									}}
									aria-hidden="true"
								>
									<span
										className="gui-plugin-theme-swatch-dot"
										style={{ backgroundColor: theme.swatches.accent }}
									/>
								</span>
								<span className="gui-plugin-theme-info">
									<span className="gui-plugin-theme-label">{theme.label}</span>
									<code className="gui-plugin-theme-id">{theme.rawId}</code>
								</span>
								<span className="gui-ext-item-tag">
									{theme.mode === "dark"
										? t("marketplace.pluginThemeDark")
										: t("marketplace.pluginThemeLight")}
								</span>
								<button
									type="button"
									className={`gui-btn gui-btn--sm${applied ? " gui-plugin-theme-apply--active" : ""}`}
									aria-pressed={applied}
									onClick={() => applyTheme(theme.id, theme.mode)}
								>
									{applied ? `✓ ${t("marketplace.pluginThemeApplied")}` : t("marketplace.pluginThemeApply")}
								</button>
							</div>
						);
					})}
				</div>
			</Disclosure>
		</section>
	);
}
