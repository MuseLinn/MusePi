import type { RpcClient } from "@musepi/client-core";
import { Segmented, t } from "@musepi/client-core";
import { copyToClipboard, openExternalUrl } from "@musepi/client-core/src/lib/electron";
import { tapFeedback } from "@musepi/client-core/src/lib/haptic";
import { useExtensionRegistry } from "@musepi/client-core/src/lib/slot-registry";
import { Button, DialogFrame } from "@musepi/client-ui-primitives";
import { Reveal } from "@musepi/client-ui-primitives/client";
import { Switch } from "@musepi/client-ui-settings-form";
import type { McpItem } from "@musepi/client-ui-settings-form/src/client/shared";
import { Check, ChevronDown, Copy, Download, Plus } from "lucide-react";
import type { ReactNode } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMcpOAuth } from "./use-mcp-oauth";

/** One row of daemon `mcp.servers.list` (headers/tokens never cross the wire). */
interface ConfiguredMcpServer {
	name: string;
	transport: "stdio" | "http" | "sse";
	url?: string;
	command?: string;
	auth?: "oauth" | "apikey";
	enabled?: boolean;
	/** `mcp.json` for the file this app owns; otherwise the agent that declared it. */
	source?: string;
}

/** One server row: the extension entry (state + toggle) merged with its config. */
interface ServerRow {
	name: string;
	displayName: string;
	description?: string;
	transport?: ConfiguredMcpServer["transport"];
	url?: string;
	command?: string;
	auth?: ConfiguredMcpServer["auth"];
	source?: string;
	state?: McpItem["state"];
	extension?: McpItem;
	/** No extension entry (rare): keep the row readable, without a toggle. */
	enabled?: boolean;
}

type AddTransport = "http" | "stdio";
type AddAuth = "none" | "oauth" | "apikey";

/**
 * Custom MCP servers outside the connector catalog.
 *
 * Merges `extensions.list` (enable toggle + live state) with `mcp.servers.list`
 * (transport, URL, auth kind, and config file path) into one collapsible section
 * with header actions to copy the config path, import from other agents, or add
 * a new HTTP / stdio server directly.
 */
export function McpServersSection({
	rpc,
	defaultOpen = true,
	onImport,
}: {
	rpc: RpcClient | null;
	defaultOpen?: boolean;
	onImport?: () => void;
}): ReactNode {
	const data = useExtensionRegistry(rpc);
	const mcps = useMemo(() => (data?.extensions ?? []).filter(e => e.kind === "mcp"), [data]);
	const [servers, setServers] = useState<ConfiguredMcpServer[] | null>(null);
	const [configPath, setConfigPath] = useState<string | null>(null);
	const [open, setOpen] = useState(defaultOpen);
	const [copied, setCopied] = useState(false);
	const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

	const [addOpen, setAddOpen] = useState(false);
	const [addName, setAddName] = useState("");
	const [addTransport, setAddTransport] = useState<AddTransport>("http");
	const [addUrl, setAddUrl] = useState("");
	const [addCommand, setAddCommand] = useState("");
	const [addArgs, setAddArgs] = useState("");
	const [addAuth, setAddAuth] = useState<AddAuth>("none");
	const [addBusy, setAddBusy] = useState(false);
	const [addError, setAddError] = useState<string | null>(null);

	useEffect(
		() => () => {
			if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
		},
		[],
	);

	const loadServers = useCallback(async (): Promise<void> => {
		if (!rpc) return;
		try {
			const res = await rpc.request<{ configPath?: string; servers?: ConfiguredMcpServer[] }>(
				"mcp.servers.list",
				{},
			);
			setServers(Array.isArray(res?.servers) ? res.servers : []);
			setConfigPath(typeof res?.configPath === "string" && res.configPath ? res.configPath : null);
		} catch {
			// A malformed mcp.json rejects the RPC; the extension rows below still
			// describe what discovery found, instead of pretending nothing exists.
			setServers([]);
		}
	}, [rpc]);

	useEffect(() => {
		void loadServers();
	}, [loadServers]);

	const { flows, login, cancel: cancelLogin } = useMcpOAuth(rpc ?? null, () => void loadServers());

	/** One row per server name; the config enriches, the extension decides state. */
	const rows = useMemo<ServerRow[]>(() => {
		const byName = new Map<string, ServerRow>();
		for (const server of servers ?? []) {
			byName.set(server.name, {
				name: server.name,
				displayName: server.name,
				transport: server.transport,
				...(server.url ? { url: server.url } : {}),
				...(server.command ? { command: server.command } : {}),
				...(server.auth ? { auth: server.auth } : {}),
				...(server.source ? { source: server.source } : {}),
				...(server.enabled !== undefined ? { enabled: server.enabled } : {}),
			});
		}
		for (const item of mcps) {
			const existing = byName.get(item.name);
			if (existing) {
				existing.extension = item;
				existing.state = item.state;
				existing.displayName = item.displayName || item.name;
				if (item.description) existing.description = item.description;
			} else {
				byName.set(item.name, {
					name: item.name,
					displayName: item.displayName || item.name,
					...(item.description ? { description: item.description } : {}),
					state: item.state,
					extension: item,
				});
			}
		}
		return [...byName.values()].sort((a, b) => a.displayName.localeCompare(b.displayName));
	}, [mcps, servers]);

	const toggle = (row: ServerRow, next: boolean): void => {
		if (!row.extension) return;
		// daemon 广播 extensions.changed → 单例重拉,不本地乐观更新。
		void rpc?.request("extensions.setEnabled", { id: row.extension.id, enabled: next });
	};

	const handleCopyPath = async (): Promise<void> => {
		if (!configPath) return;
		const ok = await copyToClipboard(configPath);
		if (!ok) return;
		setCopied(true);
		if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
		copyTimerRef.current = setTimeout(() => setCopied(false), 1600);
	};

	const resetAddForm = (): void => {
		setAddName("");
		setAddTransport("http");
		setAddUrl("");
		setAddCommand("");
		setAddArgs("");
		setAddAuth("none");
		setAddError(null);
	};

	const submitAdd = async (): Promise<void> => {
		if (!rpc || addBusy) return;
		const name = addName.trim();
		if (!name) return;
		setAddBusy(true);
		setAddError(null);
		try {
			const args = addArgs.trim().split(/\s+/).filter(Boolean);
			const params =
				addTransport === "http"
					? {
							name,
							url: addUrl.trim(),
							...(addAuth !== "none" ? { auth: { type: addAuth } } : {}),
						}
					: {
							name,
							command: addCommand.trim(),
							...(args.length > 0 ? { args } : {}),
						};
			await rpc.request("mcp.servers.add", params);
			resetAddForm();
			setAddOpen(false);
			setOpen(true);
			await loadServers();
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			setAddError(t("settings.mcpAddFailed", { error: message }));
		} finally {
			setAddBusy(false);
		}
	};

	const canSubmitAdd =
		addName.trim().length > 0 && (addTransport === "http" ? addUrl.trim().length > 0 : addCommand.trim().length > 0);

	return (
		<section className="gui-settings-section-divider" data-mcp-servers-section="">
			<div className="flex items-center justify-between gap-2">
				<button
					type="button"
					className="flex min-w-0 flex-1 items-center gap-1.5 border-0 bg-transparent p-0 text-left"
					aria-expanded={open}
					onClick={() => setOpen(current => !current)}
				>
					<h3 className="gui-settings-section-title m-0">{t("settings.mcpServers")}</h3>
					<span className="gui-provider-chip">{rows.length}</span>
					<ChevronDown
						size={14}
						aria-hidden
						className="text-[var(--color-text-muted)] transition-transform"
						style={{ transform: open ? "rotate(0deg)" : "rotate(-90deg)" }}
					/>
				</button>
				<div className="flex flex-shrink-0 items-center gap-1">
					{configPath && (
						<Button
							variant="ghost"
							size="sm"
							title={copied ? t("settings.mcpConfigPathCopied") : t("settings.mcpCopyConfigPath")}
							aria-label={copied ? t("settings.mcpConfigPathCopied") : t("settings.mcpCopyConfigPath")}
							onClick={() => void handleCopyPath()}
						>
							{copied ? <Check size={14} aria-hidden /> : <Copy size={14} aria-hidden />}
						</Button>
					)}
					{onImport && (
						<Button
							variant="ghost"
							size="sm"
							title={t("settings.mcpImport")}
							aria-label={t("settings.mcpImport")}
							onClick={onImport}
						>
							<Download size={14} aria-hidden />
						</Button>
					)}
					<Button
						variant="ghost"
						size="sm"
						title={t("settings.mcpAddServer")}
						aria-label={t("settings.mcpAddServer")}
						data-mcp-add-button=""
						onClick={() => {
							setAddError(null);
							setAddOpen(true);
						}}
					>
						<Plus size={14} aria-hidden />
					</Button>
				</div>
			</div>
			<Reveal open={open}>
				<div className="mt-2">
					<p className="gui-settings-page-desc">{t("settings.mcpSettings")}</p>
					{rows.length === 0 ? (
						<div className="gui-settings-row">{t("settings.noMcpServers")}</div>
					) : (
						rows.map(row => {
							const flow = flows[row.name];
							// OAuth is the only browser flow; a token-auth server keeps its
							// token in mcp.json, and stdio servers own their credentials.
							const canLogin =
								row.state !== "discovered" &&
								row.transport !== undefined &&
								row.transport !== "stdio" &&
								row.auth !== "apikey";
							const active = row.state ? row.state === "active" : row.enabled !== false;
							return (
								<div key={row.name} className="gui-agent-card">
									<div className="min-w-0 flex-1">
										<div className="flex flex-wrap items-center gap-1.5">
											<span className="truncate text-[13px] font-medium">{row.displayName}</span>
											{row.transport && <span className="gui-provider-chip">{row.transport}</span>}
											{row.source && row.source !== "mcp.json" && (
												<span className="gui-provider-chip">{row.source}</span>
											)}
											{row.auth && (
												<span className="gui-provider-chip">
													{row.auth === "oauth" ? t("settings.mcpAuthOauth") : t("settings.mcpAuthToken")}
												</span>
											)}
											<span className="gui-provider-chip">
												{row.state === "discovered"
													? t("tools.extDiscovered")
													: active
														? t("settings.mcpAvailable")
														: t("settings.disabled")}
											</span>
										</div>
										<div className="truncate font-mono text-[11.5px] text-[var(--color-text-muted)]">
											{row.url ?? row.command ?? row.description ?? ""}
										</div>
										{row.auth === "apikey" && (
											<div className="text-[12px] text-[var(--color-text-muted)]">
												{t("settings.mcpTokenManagedByConfig")}
											</div>
										)}
										{flow?.kind === "starting" && (
											<div className="text-[12px] text-[var(--color-text-muted)]">
												{t("settings.mcpOauthLoginStarting")}
											</div>
										)}
										{flow?.kind === "waiting" && (
											<div className="text-[12px] text-[var(--color-text-muted)]">
												{t("settings.mcpOauthLoginWaiting")}
											</div>
										)}
										{flow?.kind === "success" && (
											<div className="text-[12px] text-[var(--color-success)]">
												{t("settings.authorizationDone")}
											</div>
										)}
										{flow?.kind === "error" && (
											<div className="text-[12px] text-[var(--color-danger)]">{flow.message}</div>
										)}
									</div>
									<div className="flex flex-shrink-0 items-center gap-1.5">
										{canLogin &&
											(flow?.kind === "waiting" ? (
												<>
													<button
														type="button"
														className="gui-btn"
														onClick={() => void openExternalUrl(flow.authorizationUrl).catch(() => {})}
													>
														{t("settings.mcpOpenAuthorization")}
													</button>
													<button
														type="button"
														className="gui-btn"
														onClick={() => void cancelLogin(row.name, flow.flowId)}
													>
														{t("settings.cancel")}
													</button>
												</>
											) : (
												<button
													type="button"
													className="gui-btn"
													disabled={flow?.kind === "starting"}
													onClick={() => void login(row.name)}
												>
													{t("settings.login")}
												</button>
											))}
										{row.extension && row.state !== "discovered" ? (
											<Switch
												checked={row.state === "active"}
												onChange={next => {
													tapFeedback();
													toggle(row, next);
												}}
											/>
										) : null}
									</div>
								</div>
							);
						})
					)}
				</div>
			</Reveal>
			<DialogFrame
				open={addOpen}
				onClose={() => {
					setAddOpen(false);
					resetAddForm();
				}}
				label={t("settings.mcpAddServer")}
				className="gui-dialog--connector"
			>
				<div className="flex flex-col gap-3 p-4">
					<h3 className="gui-settings-page-title m-0 text-[15px]">{t("settings.mcpAddServer")}</h3>
					<label className="block">
						<span className="text-[11.5px] text-[var(--color-text-muted)]">{t("settings.mcpAddName")}</span>
						<input
							className="gui-input mt-1 w-full"
							value={addName}
							placeholder={t("settings.mcpAddNamePlaceholder")}
							onChange={event => setAddName(event.target.value)}
						/>
					</label>
					<Segmented<AddTransport>
						value={addTransport}
						options={[
							{ value: "http", label: t("settings.mcpTransportHttp") },
							{ value: "stdio", label: t("settings.mcpTransportStdio") },
						]}
						onChange={setAddTransport}
						ariaLabel={t("settings.mcpAddServer")}
					/>
					{addTransport === "http" ? (
						<>
							<label className="block">
								<span className="text-[11.5px] text-[var(--color-text-muted)]">{t("settings.mcpAddUrl")}</span>
								<input
									className="gui-input mt-1 w-full"
									value={addUrl}
									placeholder="https://example.com/mcp"
									onChange={event => setAddUrl(event.target.value)}
								/>
							</label>
							<Segmented<AddAuth>
								value={addAuth}
								options={[
									{ value: "none", label: t("settings.mcpAuthNone") },
									{ value: "oauth", label: t("settings.mcpAuthOauth") },
									{ value: "apikey", label: t("settings.mcpAuthToken") },
								]}
								onChange={setAddAuth}
								ariaLabel={t("settings.mcpAuthOauth")}
							/>
						</>
					) : (
						<>
							<label className="block">
								<span className="text-[11.5px] text-[var(--color-text-muted)]">
									{t("settings.mcpAddCommand")}
								</span>
								<input
									className="gui-input mt-1 w-full"
									value={addCommand}
									placeholder="npx"
									onChange={event => setAddCommand(event.target.value)}
								/>
							</label>
							<label className="block">
								<span className="text-[11.5px] text-[var(--color-text-muted)]">{t("settings.mcpAddArgs")}</span>
								<input
									className="gui-input mt-1 w-full"
									value={addArgs}
									placeholder="-y @modelcontextprotocol/server-filesystem ."
									onChange={event => setAddArgs(event.target.value)}
								/>
							</label>
						</>
					)}
					{addError && (
						<div className="gui-mcp-auth-error" role="alert">
							{addError}
						</div>
					)}
					<div className="flex items-center justify-end gap-2">
						<Button
							variant="ghost"
							size="sm"
							onClick={() => {
								setAddOpen(false);
								resetAddForm();
							}}
						>
							{t("settings.cancel")}
						</Button>
						<Button
							variant="primary"
							size="sm"
							disabled={addBusy || !canSubmitAdd}
							onClick={() => void submitAdd()}
						>
							{t("settings.mcpAddSubmit")}
						</Button>
					</div>
				</div>
			</DialogFrame>
		</section>
	);
}
