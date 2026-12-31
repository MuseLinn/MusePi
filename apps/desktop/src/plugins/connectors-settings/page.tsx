/**
 * Settings → 智能体 → 连接器: the connector catalog page.
 *
 * Rows are a two-column index of the catalog; anything longer than a name and
 * one sentence — the long description, examples, the credential form, CLI
 * authorization, the local-process approval — opens in the detail dialog.
 * Enablement and live status come from the daemon
 * (`connectors.catalog.list`); connecting writes the enablement state and, for
 * an OAuth connector, immediately starts the same browser flow the MCP section
 * uses. The page never renders an authorization URL, token, or static header.
 */

import type { RpcClient } from "@musepi/client-core";
import { pushActionToast, SearchField, t, useLocale } from "@musepi/client-core";
import { tapFeedback } from "@musepi/client-core/src/lib/haptic";
import { DeviceCode } from "@musepi/client-ui-composer/src/composer/DeviceCode";
import { Button, Card, DialogFrame, Disclosure, MenuPopup } from "@musepi/client-ui-primitives";
import { McpServersSection } from "@musepi/client-ui-settings-form/src/client/mcp-servers";
import { useMcpOAuth } from "@musepi/client-ui-settings-form/src/client/use-mcp-oauth";
import { Copy, CornerDownLeft, ExternalLink, Eye, MoreVertical, Plus, Unplug } from "lucide-react";
import type { ReactNode } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { copyToClipboard, openExternalUrl } from "../../lib/electron";

/** The members this contribution renders with; declared here so the plugin
 *  depends on what it uses, not on the host's whole slot interface. */
interface SlotProps {
	rpc?: RpcClient | null;
	onApplyPrompt?: (arg: string) => void;
	/** Rendered inside Capability Center rather than as a standalone Settings page. */
	embedded?: boolean;
	/** Embedded slice: `connected` (Plugins manage tab), `catalog` (Marketplace), or `all`. */
	embeddedMode?: "all" | "connected" | "catalog";
	/** Shared search query supplied by Capability Center's single top toolbar. */
	searchQuery?: string;
	/** Shared category filter id supplied by Marketplace's category dropdown. */
	selectedCategory?: string | null;
	/** Increment to re-fetch catalog when parent toolbar triggers Refresh. */
	refreshToken?: number;
	/** Reports available category options and match status to the unified Marketplace toolbar. */
	onCatalogMetaChange?(meta: { categories: Array<{ id: string; label: string }>; hasMatches: boolean }): void;
}

import { morphSurfaceBack, morphSurfaceFrom } from "@musepi/client-core/src/lib/view-transition";
import { CONNECTOR_BRAND_GLYPHS } from "./connector-brand-icons.generated";
import { ConnectorImportDialog } from "./connector-import-dialog";
import { DeviceGrantPanel } from "./device-grant-panel";
import { MailAccountsSection } from "./mail-accounts-section";

interface CatalogConnector {
	id: string;
	name: string;
	description: string;
	category?: string;
	icon?: string;
	descriptionZh?: string;
	details?: string;
	detailsZh?: string;
	featured?: boolean;
	verified?: "oauth" | "none" | "token" | "needs-app";
	docsUrl?: string;
	examples?: string[];
	examplesZh?: string[];
	skills?: Array<{
		id: string;
		name?: string;
		description?: string;
		descriptionZh?: string;
		sourceUrl?: string;
		installSpec?: string;
	}>;
	kind: "mcp" | "cli";
	cliAuth: boolean;
	/** Managed CLI account state (prepare/link/sign-in), when the row declares one. */
	cliAccount?: {
		state: "unprepared" | "prepared" | "unconfigured" | "signed-out" | "unverified" | "connected";
		binaryPath?: string;
		appId?: string;
		userName?: string;
		checkedAt?: number;
	};
	server?: { transport: "http" | "sse" | "stdio"; url?: string; command?: string };
	authMode: "oauth" | "none" | "token";
	/** The device grant is this row's sign-in path (pinned client id, no secret). */
	deviceAuth?: boolean;
	tokenSet: boolean;
	tokenSchema?: {
		title?: string;
		description?: string;
		docUrl?: string;
		/** A pasted personal access token, offered alongside the browser sign-in. */
		personalAccessToken?: { field: string; label?: string; docUrl?: string };
		fields: Array<{
			key: string;
			label: string;
			type: "password" | "text";
			required?: boolean;
			placeholder?: string;
			description?: string;
		}>;
	};
	enabled: boolean;
	/** Mount only the tools the server marks read-only. */
	readOnly: boolean;
	status: "connected" | "connecting" | "disconnected";
}

interface ConnectResult {
	serverName: string;
	needsAuth: boolean;
	/** The browser exchange cannot complete; use the device grant. */
	needsDeviceAuth?: boolean;
	needsTokenConfig?: boolean;
	needsApproval?: boolean;
	command?: string;
	args?: string[];
	envKeys?: string[];
	needsCliAuth?: boolean;
	flowId?: string;
	authorizationUrl?: string;
	userCode?: string;
	installCommand?: string;
	authCommand?: string;
	status: CatalogConnector["status"];
}

/** `mcp.servers.probe` verdict: a failed handshake is reported, never thrown. */
interface ProbeResult {
	name: string;
	ok: boolean;
	serverInfo?: { name?: string };
	toolNames?: string[];
	error?: string;
}

interface ProbeOutcome {
	pending: boolean;
	ok?: boolean;
	text?: string;
	/** Raw failure text, shown behind the details disclosure. */
	detail?: string;
}

/**
 * Server name a probe targets. The daemon resolves the installed config by
 * name and injects stored credentials, so stdio, token, and OAuth rows all
 * work — and the wire never carries `args`, headers, or a secret. Managed CLI
 * rows have no MCP server behind them.
 */
function probeName(connector: CatalogConnector): string | null {
	if (connector.kind === "cli") return null;
	return `connector:${connector.id}`;
}

/**
 * Report an action's outcome.
 *
 * The page already shows a row's live status, so a toast is for the result of
 * something the user just pressed: it stays visible when the row that changed
 * is scrolled out of view, which a single error line at the top does not.
 */
function reportOutcome(
	outcome: { kind: "success" | "info" | "warning" | "error"; message: string; details?: string },
	connectorId: string,
): void {
	pushActionToast({ ...outcome, dedupeKey: `connector:${connectorId}:outcome` });
}

/** Notify right-panel MCP Apps discovery & file viewers that live servers changed. */
function notifyMcpServersChanged(): void {
	if (typeof window !== "undefined") {
		window.dispatchEvent(new CustomEvent("musepi-mcp-servers-changed"));
	}
}

/** The connector row a dialog grows out of, when it is on screen. */
function connectorRowElement(id: string): HTMLElement | null {
	return document.querySelector<HTMLElement>(`[data-connector-id="${id}"]`);
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/**
 * Turn a transport or auth failure into the next step a person can take. The
 * raw text — an HTTP status and a `WWW-Authenticate` header, usually — is kept
 * for the details disclosure; it is not the sentence to read first.
 */
function connectorError(raw: string): { text: string; raw?: string } {
	const message = raw.trim();
	if (!message) return { text: t("settings.connectorsErrorUnknown") };
	if (
		/redirect uri|invalid_client|invalid_request|unauthorized|401|no access token|www-authenticate|incorrect_client/i.test(
			message,
		)
	) {
		return { text: t("settings.connectorsErrorSignIn"), raw: message };
	}
	if (/enotfound|econnrefused|fetch failed|network|socket|timed? ?out|etimedout/i.test(message)) {
		return { text: t("settings.connectorsErrorNetwork"), raw: message };
	}
	return { text: message };
}

/** Failure line plus the raw response behind a disclosure. */
function ConnectorFailure({ message, detail }: { message: string; detail?: string }): ReactNode {
	const failure = connectorError(message);
	const raw = detail ?? failure.raw;
	return (
		<>
			<div className="text-[12px] text-[var(--color-danger)]">{failure.text}</div>
			{raw && raw !== failure.text && (
				<Disclosure className="gui-connector-failure-details" summary={t("settings.connectorsErrorDetails")}>
					<pre>{raw}</pre>
				</Disclosure>
			)}
		</>
	);
}

/**
 * Category ids the bundled catalog uses, in render order. Shared with
 * `packages/coding-agent/src/connectors/bundled-catalog.ts`; a catalog that
 * names something else still renders, under 其他.
 */
const CONNECTOR_CATEGORY_ORDER: readonly string[] = ["dev", "docs", "ai", "design", "data", "business"];

/** Rows a category shows before offering its own filter, so six categories do not become one long page. */
const CONNECTOR_GROUP_PREVIEW = 6;

/** Category heading, falling back to the raw id so an unknown one stays legible. */
function categoryLabel(key: string): string {
	if (key === "") return t("settings.connectorsCategoryOther");
	const known: Record<string, string> = {
		dev: t("settings.connectorsCategoryDev"),
		docs: t("settings.connectorsCategoryDocs"),
		ai: t("settings.connectorsCategoryAi"),
		design: t("settings.connectorsCategoryDesign"),
		data: t("settings.connectorsCategoryData"),
		business: t("settings.connectorsCategoryBusiness"),
	};
	return known[key] ?? key;
}

function statusLabel(status: CatalogConnector["status"]): string {
	if (status === "connected") return t("settings.connectorsStatusConnected");
	if (status === "connecting") return t("settings.connectorsStatusConnecting");
	return t("settings.connectorsStatusDisconnected");
}

/** How a row signs in, in the one word that fits beside its name. */
function connectorAuthLabel(connector: CatalogConnector): string {
	if (connector.kind === "cli") {
		return connector.cliAuth ? t("settings.connectorsAuthCli") : t("settings.connectorsAuthNone");
	}
	if (connector.authMode === "oauth") return t("settings.connectorsAuthOauth");
	if (connector.authMode === "token") return t("settings.connectorsAuthToken");
	return t("settings.connectorsAuthNone");
}

export default function ConnectorsSettingsPage({
	rpc,
	onApplyPrompt,
	embedded = false,
	embeddedMode = "all",
	searchQuery,
	selectedCategory,
	refreshToken = 0,
	onCatalogMetaChange,
}: SlotProps): ReactNode {
	const [connectors, setConnectors] = useState<CatalogConnector[] | null>(null);
	const [query, setQuery] = useState("");
	const effectiveQuery = embedded && searchQuery !== undefined ? searchQuery : query;
	const [detailId, setDetailId] = useState<string | null>(null);
	const [detailConnector, setDetailConnector] = useState<CatalogConnector | null>(null);
	const [rowMenuId, setRowMenuId] = useState<string | null>(null);
	const rowMenuAnchorRef = useRef<HTMLButtonElement | null>(null);
	const [alternativesOpen, setAlternativesOpen] = useState(false);
	const [pending, setPending] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [tokenTarget, setTokenTarget] = useState<string | null>(null);
	const [tokenValues, setTokenValues] = useState<Record<string, string>>({});
	const [approvalTarget, setApprovalTarget] = useState<string | null>(null);
	const [approvalArgs, setApprovalArgs] = useState<string[]>([]);
	const [approvalEnvKeys, setApprovalEnvKeys] = useState<string[]>([]);
	const [approvalInstall, setApprovalInstall] = useState<string | undefined>();
	const [approvalAuth, setApprovalAuth] = useState<string | undefined>();
	const [cliFlow, setCliFlow] = useState<{ connectorId: string; flowId: string; url?: string; code?: string } | null>(
		null,
	);
	/** Setup/login URL claimed by the last account link/sign-in, shown until dismissed. */
	const [accountLink, setAccountLink] = useState<{ connectorId: string; url: string } | null>(null);
	const [probes, setProbes] = useState<Record<string, ProbeOutcome>>({});
	const [warnings, setWarnings] = useState<string[]>([]);
	const [category, setCategory] = useState<string | null>(null);
	const effectiveCategory = embedded && selectedCategory !== undefined ? selectedCategory : category;
	const [importOpen, setImportOpen] = useState(false);
	const [deviceTarget, setDeviceTarget] = useState<string | null>(null);
	const locale = useLocale();
	const useChineseDescription = locale.toLowerCase().startsWith("zh");

	/**
	 * The detail dialog keeps the last connector it showed. `DialogFrame` runs
	 * a 180ms exit, and a shell keyed to the current id would go blank during it.
	 */
	const openDetail = useCallback((connector: CatalogConnector): void => {
		morphSurfaceFrom(connectorRowElement(connector.id), "connector-surface", () => {
			setDetailConnector(connector);
			setDetailId(connector.id);
			setAlternativesOpen(false);
		});
	}, []);

	const importButtonRef = useRef<HTMLButtonElement | null>(null);

	useEffect(() => {
		const onFocus = (event: Event): void => {
			const detail = (event as CustomEvent<{ kind?: string; id?: string }>).detail;
			if (detail?.kind !== "mcp" || !detail.id) return;
			const targetId = detail.id.startsWith("connector:") ? detail.id.slice("connector:".length) : detail.id;
			const match = connectors?.find(item => item.id === targetId);
			if (match) {
				setDetailId(match.id);
				setDetailConnector(match);
			}
		};
		window.addEventListener("musepi-focus-extension", onFocus);
		return () => window.removeEventListener("musepi-focus-extension", onFocus);
	}, [connectors]);

	/** Closing is the same shared surface travelling back to the card. */
	const closeDetail = useCallback((): void => {
		const dialog = document.querySelector(".gui-dialog--connector");
		const row = detailId ? connectorRowElement(detailId) : null;
		morphSurfaceBack(dialog, row, "connector-surface", () => setDetailId(null));
	}, [detailId]);

	const closeImport = useCallback((): void => {
		morphSurfaceBack(
			document.querySelector(".gui-dialog--connector-import"),
			importButtonRef.current,
			"connector-import",
			() => setImportOpen(false),
		);
	}, []);

	const closeDevice = useCallback((): void => {
		const row = deviceTarget ? connectorRowElement(deviceTarget) : null;
		morphSurfaceBack(document.querySelector(".gui-dialog--device"), row, "device-signin", () =>
			setDeviceTarget(null),
		);
	}, [deviceTarget]);

	useEffect(() => {
		if (detailId === null) return;
		const fresh = connectors?.find(item => item.id === detailId);
		if (fresh) setDetailConnector(fresh);
	}, [connectors, detailId]);

	const load = useCallback(async (): Promise<void> => {
		if (!rpc) return;
		try {
			const result = await rpc.request<{ connectors?: CatalogConnector[]; warnings?: string[] }>(
				"connectors.catalog.list",
				{},
			);
			setConnectors(Array.isArray(result?.connectors) ? result.connectors : []);
			setWarnings(Array.isArray(result?.warnings) ? result.warnings : []);
		} catch (loadError) {
			setError(t("settings.connectorsLoadFailed", { error: errorMessage(loadError) }));
			setConnectors([]);
			setWarnings([]);
		}
	}, [rpc]);

	useEffect(() => {
		void load();
	}, [load]);

	const refreshTokenRef = useRef(refreshToken);
	useEffect(() => {
		if (refreshToken === refreshTokenRef.current) return;
		refreshTokenRef.current = refreshToken;
		void load();
	}, [refreshToken, load]);

	/**
	 * A row becomes enabled only after its sign-in lands: the daemon answers
	 * `needsAuth` without touching enablement, and this runs when the browser
	 * or device flow settles. A failed or abandoned login therefore leaves the
	 * row where it started instead of enabled with a "disconnect" action.
	 */
	const enableAfterLogin = useCallback(
		async (serverName: string): Promise<void> => {
			const id = serverName.startsWith("connector:") ? serverName.slice("connector:".length) : "";
			if (!id || !rpc) return;
			try {
				await rpc.request("connectors.setEnabled", { id, enabled: true });
				reportOutcome(
					{
						kind: "success",
						message: t("settings.connectorsConnected", {
							name: connectors?.find(item => item.id === id)?.name ?? id,
						}),
					},
					id,
				);
			} catch (enableError) {
				reportOutcome({ kind: "error", message: connectorError(errorMessage(enableError)).text }, id);
			}
			await load();
		},
		[connectors, load, rpc],
	);

	const { flows, login, cancel, reset } = useMcpOAuth(rpc ?? null, name => void enableAfterLogin(name));

	useEffect(() => {
		if (!cliFlow || !rpc) return;
		let cancelled = false;
		const timer = setInterval(() => {
			void rpc
				.request<{ status: "pending" | "success" | "error"; error?: string }>("connectors.cli.status", {
					flowId: cliFlow.flowId,
				})
				.then(result => {
					if (cancelled) return;
					if (result.status === "success") {
						setCliFlow(null);
						void load();
						notifyMcpServersChanged();
					} else if (result.status === "error") {
						setError(t("settings.connectorsCliAuthFailed", { error: result.error ?? "" }));
						setCliFlow(null);
					}
				})
				.catch(error => {
					if (cancelled) return;
					setError(t("settings.connectorsCliAuthFailed", { error: errorMessage(error) }));
					setCliFlow(null);
				});
		}, 1000);
		return () => {
			cancelled = true;
			clearInterval(timer);
		};
	}, [cliFlow, load, rpc]);

	const cancelCli = useCallback(async (): Promise<void> => {
		if (!cliFlow || !rpc) return;
		const flowId = cliFlow.flowId;
		setCliFlow(null);
		await rpc.request("connectors.cli.cancel", { flowId }).catch(() => {});
	}, [cliFlow, rpc]);

	const searchable = (connector: CatalogConnector): string =>
		`${connector.id}
${connector.name}
${connector.description}
${connector.descriptionZh ?? ""}
${connector.category ?? ""}`.toLowerCase();

	const isConnectedMode = embedded && embeddedMode === "connected";
	const isCatalogMode = embedded && embeddedMode === "catalog";

	const visible = useMemo(() => {
		if (!connectors) return [];
		if (isCatalogMode && effectiveCategory === "packages") return [];
		const needle = effectiveQuery.trim().toLowerCase();
		return connectors.filter(connector => {
			if (isConnectedMode && !connector.enabled && connector.status === "disconnected") return false;
			const catMatch = effectiveCategory === null || (connector.category ?? "") === effectiveCategory;
			return catMatch && (needle === "" || searchable(connector).includes(needle));
		});
	}, [connectors, effectiveQuery, effectiveCategory, isConnectedMode, isCatalogMode]);

	/**
	 * The page's opening section. A catalog that marks nothing falls back to
	 * the groups alone rather than inventing a recommendation.
	 */
	const featured = useMemo(
		() => (isConnectedMode || isCatalogMode ? [] : visible.filter(connector => connector.featured === true)),
		[visible, isConnectedMode, isCatalogMode],
	);

	/** Live connections sit above the taxonomy in standalone mode. */
	const connected = useMemo(
		() => (isCatalogMode ? [] : visible.filter(connector => connector.enabled || connector.status === "connected")),
		[visible, isCatalogMode],
	);

	/**
	 * Groups in the fixed order the bundled catalog uses. A category this build
	 * does not know keeps its own heading after the known ones, so a user index
	 * with its own taxonomy is grouped rather than dropped.
	 */
	const groups = useMemo(() => {
		if (isConnectedMode) return [];
		const grouped = new Map<string, CatalogConnector[]>();
		for (const connector of visible) {
			if (!isCatalogMode && effectiveCategory === null && connector.featured === true) continue;
			const key = connector.category ?? "";
			const bucket = grouped.get(key);
			if (bucket) bucket.push(connector);
			else grouped.set(key, [connector]);
		}
		const known = CONNECTOR_CATEGORY_ORDER.filter(key => grouped.has(key));
		const other = [...grouped.keys()].filter(key => !known.includes(key)).sort((a, b) => a.localeCompare(b));
		return [...known, ...other].map(key => ({ key, items: grouped.get(key) ?? [] }));
	}, [visible, effectiveCategory, isConnectedMode, isCatalogMode]);

	const categories = useMemo(() => {
		if (!connectors) return [];
		const present = new Set(connectors.map(connector => connector.category ?? ""));
		const known = CONNECTOR_CATEGORY_ORDER.filter(key => present.has(key));
		const other = [...present].filter(key => !known.includes(key)).sort((a, b) => a.localeCompare(b));
		return [...known, ...other];
	}, [connectors]);

	useEffect(() => {
		if (!onCatalogMetaChange) return;
		onCatalogMetaChange({
			categories: categories.map(id => ({ id, label: categoryLabel(id) })),
			hasMatches: visible.length > 0,
		});
	}, [categories, visible.length, onCatalogMetaChange]);

	const refresh = useCallback(async (): Promise<void> => {
		if (!rpc) return;
		tapFeedback();
		setError(null);
		try {
			const result = await rpc.request<{ count?: number; warnings?: string[] }>("connectors.catalog.refresh", {});
			await load();
			const count = typeof result?.count === "number" ? result.count : 0;
			const warnings = Array.isArray(result?.warnings) ? result.warnings : [];
			pushActionToast({
				kind: warnings.length > 0 ? "warning" : "success",
				message: t("settings.connectorsRefreshed", { count: String(count) }),
				...(warnings.length > 0
					? { details: t("settings.connectorsWarnings", { count: String(warnings.length) }) }
					: {}),
				dedupeKey: "connector:catalog:refresh",
			});
		} catch (refreshError) {
			pushActionToast({
				kind: "error",
				message: t("settings.connectorsRefreshFailed", { error: errorMessage(refreshError) }),
				dedupeKey: "connector:catalog:refresh",
			});
		}
	}, [load, rpc]);

	/**
	 * Handshake without mounting: `mcp.servers.probe` never joins a session, so
	 * the result line can be shown before the user commits the connector. The
	 * daemon resolves the installed config by name and injects its stored
	 * credentials, so the form carries no command, args, or header.
	 */
	const testConnection = useCallback(
		async (connector: CatalogConnector): Promise<void> => {
			const name = probeName(connector);
			if (!rpc || !name) return;
			tapFeedback();
			setProbes(current => ({ ...current, [connector.id]: { pending: true } }));
			try {
				const result = await rpc.request<ProbeResult>("mcp.servers.probe", { name });
				if (result.ok) {
					const text = t("{server} · {count} tools", {
						server: result.serverInfo?.name ?? connector.name,
						count: result.toolNames?.length ?? 0,
					});
					setProbes(current => ({ ...current, [connector.id]: { pending: false, ok: true, text } }));
				} else {
					const failure = connectorError(result.error ?? "");
					setProbes(current => ({
						...current,
						[connector.id]: {
							pending: false,
							ok: false,
							text: failure.text,
							...(failure.raw ? { detail: failure.raw } : {}),
						},
					}));
				}
			} catch (probeError) {
				const failure = connectorError(errorMessage(probeError));
				setProbes(current => ({
					...current,
					[connector.id]: {
						pending: false,
						ok: false,
						text: failure.text,
						...(failure.raw ? { detail: failure.raw } : {}),
					},
				}));
			}
		},
		[rpc],
	);

	const connect = useCallback(
		async (connector: CatalogConnector, approve = false): Promise<void> => {
			if (!rpc) return;
			tapFeedback();
			setError(null);
			setPending(connector.id);
			try {
				const result = await rpc.request<ConnectResult>("connectors.connect", {
					id: connector.id,
					...(approve ? { approve: true } : {}),
				});
				await load();
				notifyMcpServersChanged();
				if (result.needsApproval) {
					setApprovalTarget(connector.id);
					setApprovalArgs(result.args ?? []);
					setApprovalEnvKeys(result.envKeys ?? []);
					setApprovalInstall(result.installCommand);
					setApprovalAuth(result.authCommand);
					openDetail(connector);
					return;
				}
				if (result.needsCliAuth && result.flowId) {
					setCliFlow({
						connectorId: connector.id,
						flowId: result.flowId,
						...(result.authorizationUrl ? { url: result.authorizationUrl } : {}),
						...(result.userCode ? { code: result.userCode } : {}),
					});
					openDetail(connector);
					return;
				}
				if (result.needsTokenConfig) {
					setTokenTarget(connector.id);
					setTokenValues({});
					openDetail(connector);
					return;
				}
				if (result.needsAuth && connector.authMode === "oauth") {
					if (result.needsDeviceAuth) {
						// This row has a pinned client id but no secret, so the browser
						// exchange cannot finish. The dialog opens at once — it renders the
						// same skeleton it will show with the code, so the one-take never
						// grows mid-flight and the click never waits on the daemon.
						const origin = document.querySelector(".gui-dialog--connector") ?? connectorRowElement(connector.id);
						morphSurfaceFrom(origin, "device-signin", () => {
							setDeviceTarget(connector.id);
							setDetailId(null);
						});
						return;
					}
					// The detail dialog carries the authorization link, so it has to
					// be on screen before the browser flow turns into a waiting state.
					openDetail(connector);
					await login(result.serverName);
					return;
				}
				if (result.status === "connected") {
					reportOutcome(
						{ kind: "success", message: t("settings.connectorsConnected", { name: connector.name }) },
						connector.id,
					);
				}
			} catch (connectError) {
				reportOutcome(
					{
						kind: "error",
						message: t("settings.connectorsConnectFailed", {
							error: connectorError(errorMessage(connectError)).text,
						}),
					},
					connector.id,
				);
			} finally {
				setPending(null);
			}
		},
		[load, login, openDetail, rpc],
	);

	/**
	 * One managed-CLI account operation (prepare/link/sign-in/sign-out/check).
	 * Link and sign-in run to completion daemon-side; a claimed URL comes back
	 * with the result and stays on screen below until dismissed.
	 */
	const cliAccountOp = useCallback(
		async (connector: CatalogConnector, op: "prepare" | "link" | "signIn" | "signOut" | "check"): Promise<void> => {
			if (!rpc) return;
			tapFeedback();
			setError(null);
			setPending(connector.id);
			try {
				const result = await rpc.request<{ linkUrl?: string }>(`connectors.cliAccount.${op}`, {
					id: connector.id,
				});
				if (result.linkUrl) setAccountLink({ connectorId: connector.id, url: result.linkUrl });
				await load();
			} catch (opError) {
				reportOutcome(
					{
						kind: "error",
						message: t("settings.connectorsConnectFailed", {
							error: connectorError(errorMessage(opError)).text,
						}),
					},
					connector.id,
				);
			} finally {
				setPending(null);
			}
		},
		[load, rpc],
	);

	const saveToken = useCallback(
		async (connector: CatalogConnector): Promise<void> => {
			if (!rpc) return;
			tapFeedback();
			setError(null);
			setPending(connector.id);
			try {
				await rpc.request("connectors.token.save", { id: connector.id, values: tokenValues });
				setTokenTarget(null);
				setTokenValues({});
				const result = await rpc.request<ConnectResult>("connectors.connect", { id: connector.id });
				await load();
				notifyMcpServersChanged();
				if (result.needsApproval) {
					setApprovalTarget(connector.id);
					setApprovalArgs(result.args ?? []);
					setApprovalEnvKeys(result.envKeys ?? []);
					setApprovalInstall(result.installCommand);
					setApprovalAuth(result.authCommand);
					openDetail(connector);
					return;
				}
				if (result.needsCliAuth && result.flowId) {
					setCliFlow({
						connectorId: connector.id,
						flowId: result.flowId,
						...(result.authorizationUrl ? { url: result.authorizationUrl } : {}),
						...(result.userCode ? { code: result.userCode } : {}),
					});
					openDetail(connector);
					return;
				}
				if (result.needsAuth && connector.authMode === "oauth") {
					openDetail(connector);
					await login(result.serverName);
				} else {
					reportOutcome(
						{ kind: "success", message: t("settings.connectorsTokenSaved", { name: connector.name }) },
						connector.id,
					);
				}
			} catch (saveError) {
				reportOutcome(
					{
						kind: "error",
						message: t("settings.connectorsConnectFailed", {
							error: connectorError(errorMessage(saveError)).text,
						}),
					},
					connector.id,
				);
			} finally {
				setPending(null);
			}
		},
		[load, login, openDetail, rpc, tokenValues],
	);

	/**
	 * Flip the read-only switch. The daemon remounts an enabled connector, so
	 * the tool list a session sees changes on the next turn.
	 */
	const setReadOnly = useCallback(
		async (connector: CatalogConnector, readOnly: boolean): Promise<void> => {
			if (!rpc) return;
			tapFeedback();
			setPending(connector.id);
			try {
				await rpc.request("connectors.setReadOnly", { id: connector.id, readOnly });
				await load();
			} catch (toggleError) {
				reportOutcome({ kind: "error", message: connectorError(errorMessage(toggleError)).text }, connector.id);
			} finally {
				setPending(null);
			}
		},
		[load, rpc],
	);

	const disconnect = useCallback(
		async (connector: CatalogConnector): Promise<void> => {
			if (!rpc) return;
			tapFeedback();
			setError(null);
			setPending(connector.id);
			const flow = flows[`connector:${connector.id}`];
			if (flow?.kind === "waiting") await cancel(`connector:${connector.id}`, flow.flowId);
			reset(`connector:${connector.id}`);
			if (cliFlow?.connectorId === connector.id) {
				await rpc.request("connectors.cli.cancel", { flowId: cliFlow.flowId }).catch(() => {});
				setCliFlow(null);
			}
			setApprovalTarget(null);
			setApprovalArgs([]);
			setApprovalEnvKeys([]);
			try {
				await rpc.request("connectors.disconnect", { id: connector.id });
				await load();
				notifyMcpServersChanged();
				reportOutcome(
					{ kind: "info", message: t("settings.connectorsDisconnected", { name: connector.name }) },
					connector.id,
				);
			} catch (disconnectError) {
				reportOutcome(
					{
						kind: "error",
						message: t("settings.connectorsDisconnectFailed", {
							error: connectorError(errorMessage(disconnectError)).text,
						}),
					},
					connector.id,
				);
			} finally {
				setPending(null);
			}
		},
		[cancel, cliFlow, flows, load, reset, rpc],
	);

	/** Brand mark from the bundled vector set; no network request per row. */
	const renderGlyph = (connector: CatalogConnector, size: "row" | "detail"): ReactNode => {
		const glyph = CONNECTOR_BRAND_GLYPHS[connector.id];
		const box = size === "detail" ? "h-6 w-6" : "h-5 w-5";
		if (glyph) {
			if ("src" in glyph) {
				return <img src={glyph.src} alt="" className={`${box} object-contain`} />;
			}
			return (
				<svg viewBox={glyph.viewBox} className={box} role="presentation">
					{glyph.paths.map((path, index) => (
						<path key={index} d={path.d} fill={path.fill ?? "currentColor"} />
					))}
				</svg>
			);
		}
		if (connector.icon) {
			return <img src={connector.icon} alt="" className={`${box} object-contain`} loading="lazy" />;
		}
		return connector.name.slice(0, 1).toUpperCase();
	};

	/**
	 * One catalog row. The row opens the detail dialog; the trailing control is
	 * the single action taken from the list. A connect that turns out to need a
	 * credential, a local-process approval, or a browser hand-off opens that
	 * dialog, so the flow is never left behind a row the user cannot see.
	 */
	const renderRow = (connector: CatalogConnector): ReactNode => {
		const flow = flows[`connector:${connector.id}`];
		const busy =
			pending === connector.id ||
			connector.status === "connecting" ||
			flow?.kind === "starting" ||
			flow?.kind === "waiting";
		const description =
			useChineseDescription && connector.descriptionZh ? connector.descriptionZh : connector.description;
		const statusChips = (
			<>
				{connector.verified === "needs-app" && (
					<span className="gui-provider-chip gui-connector-pill--warn">{t("settings.connectorsNeedsApp")}</span>
				)}
				{connector.skills && connector.skills.length > 0 && (
					<span className="gui-provider-chip">
						{t("marketplace.skillCountChip", { count: connector.skills.length })}
					</span>
				)}
				{connector.status !== "disconnected" && (
					<span
						className={`gui-provider-chip${connector.status === "connected" ? " gui-connector-pill--ok" : " gui-connector-pill--warn"}`}
					>
						{statusLabel(connector.status)}
					</span>
				)}
				{isCatalogMode && connector.enabled && connector.status === "disconnected" && (
					<span className="gui-provider-chip">{t("peer.pluginInstalledBadge")}</span>
				)}
			</>
		);
		if (embedded) {
			const menuOpen = rowMenuId === connector.id;
			return (
				<Card
					key={connector.id}
					data-connector-id={connector.id}
					variant="interactive"
					padding="sm"
					className={`gui-plugin-card gui-connector-card${isCatalogMode && connector.enabled ? " mp-card--installed" : ""}`}
				>
					<button type="button" className="gui-connector-main" onClick={() => openDetail(connector)}>
						<span className="gui-plugin-card-icon" aria-hidden="true">
							{renderGlyph(connector, "row")}
						</span>
						<span className="gui-plugin-card-content">
							<span className="gui-plugin-card-name">{connector.name}</span>
							<span className="gui-plugin-card-desc">{description}</span>
							{(connector.verified === "needs-app" ||
								connector.status !== "disconnected" ||
								(connector.skills && connector.skills.length > 0) ||
								(isCatalogMode && connector.enabled)) && (
								<span className="gui-plugin-card-foot">{statusChips}</span>
							)}
						</span>
					</button>
					<div className="gui-plugin-card-actions">
						{isCatalogMode ? (
							connector.enabled ? (
								<>
									<button
										ref={el => {
											if (menuOpen) rowMenuAnchorRef.current = el;
										}}
										type="button"
										className="mp-icon-btn mp-btn mp-btn--ghost"
										aria-label={t("marketplace.pluginMoreActions")}
										title={t("marketplace.pluginMoreActions")}
										aria-haspopup="menu"
										aria-expanded={menuOpen}
										onClick={event => {
											rowMenuAnchorRef.current = event.currentTarget;
											setRowMenuId(menuOpen ? null : connector.id);
										}}
									>
										<MoreVertical size={15} strokeWidth={1.9} aria-hidden="true" />
									</button>
									<MenuPopup
										open={menuOpen}
										anchor={rowMenuAnchorRef.current}
										onOpenChange={open => {
											if (!open && rowMenuId === connector.id) setRowMenuId(null);
										}}
										align="right"
										flipMode="overflow"
										className="gui-context-menu mp-card-menu"
									>
										<button
											type="button"
											role="menuitem"
											className="gui-context-item"
											onClick={() => {
												setRowMenuId(null);
												openDetail(connector);
											}}
										>
											<Eye size={13} strokeWidth={1.8} aria-hidden="true" />
											<span>{t("marketplace.pluginViewDetails")}</span>
										</button>
										<button
											type="button"
											role="menuitem"
											className="gui-context-item mp-menu-item--danger"
											onClick={() => {
												setRowMenuId(null);
												void disconnect(connector);
											}}
										>
											<Unplug size={13} strokeWidth={1.8} aria-hidden="true" />
											<span>{t("settings.connectorsDisconnect")}</span>
										</button>
									</MenuPopup>
								</>
							) : (
								<button
									type="button"
									className="mp-icon-btn mp-btn mp-btn--accent"
									disabled={busy}
									aria-label={busy ? t("settings.connectorsStatusConnecting") : t("marketplace.addPlugin")}
									title={busy ? t("settings.connectorsStatusConnecting") : t("marketplace.addPlugin")}
									onClick={() => void connect(connector)}
								>
									<Plus size={15} strokeWidth={2.1} aria-hidden="true" />
								</button>
							)
						) : connector.enabled ? (
							<Button variant="ghost" size="sm" onClick={() => openDetail(connector)}>
								{t("settings.connectorsManage")}
							</Button>
						) : (
							<Button variant="ghost" size="sm" disabled={busy} onClick={() => void connect(connector)}>
								{busy ? t("settings.connectorsStatusConnecting") : t("settings.connectorsConnect")}
							</Button>
						)}
					</div>
				</Card>
			);
		}
		return (
			<div key={connector.id} data-connector-id={connector.id} className="gui-agent-card gui-connector-card">
				<button type="button" className="gui-connector-main" onClick={() => openDetail(connector)}>
					<span className="gui-connector-icon" aria-hidden="true">
						{renderGlyph(connector, "row")}
					</span>
					<span className="gui-connector-text">
						<span className="gui-connector-title">
							<span className="gui-connector-name">{connector.name}</span>
							{statusChips}
						</span>
						<span className="gui-connector-desc">{description}</span>
					</span>
				</button>
				<div className="gui-connector-action">
					{connector.enabled ? (
						<Button size="sm" onClick={() => openDetail(connector)}>
							{t("settings.connectorsManage")}
						</Button>
					) : (
						<Button size="sm" disabled={busy} onClick={() => void connect(connector)}>
							{busy ? t("settings.connectorsStatusConnecting") : t("settings.connectorsConnect")}
						</Button>
					)}
				</div>
			</div>
		);
	};

	/**
	 * Second-level connector detail. Everything that used to expand inside the
	 * row lives here — what the connector reaches, examples, the credential
	 * form, CLI authorization, the local-process approval, and the probe
	 * verdict — so the list stays scannable at 60 entries.
	 */
	const renderDetail = (connector: CatalogConnector): ReactNode => {
		const flow = flows[`connector:${connector.id}`];
		const probeState = probes[connector.id];
		const probeable = probeName(connector) !== null;
		const isPending = pending === connector.id;
		const details = useChineseDescription ? (connector.detailsZh ?? connector.details) : connector.details;
		const description =
			useChineseDescription && connector.descriptionZh ? connector.descriptionZh : connector.description;
		const exampleList =
			useChineseDescription && connector.examplesZh?.length ? connector.examplesZh : connector.examples;
		const copyExample = (example: string): void => {
			void copyToClipboard(example).then(copied => {
				if (copied) {
					pushActionToast({ kind: "success", message: t("settings.copied"), dedupeKey: "connector:example" });
				}
			});
		};
		const probeButton = probeable ? (
			<Button disabled={probeState?.pending} onClick={() => void testConnection(connector)}>
				{probeState?.pending ? t("settings.testing") : t("Test connection")}
			</Button>
		) : null;
		return (
			<div className="gui-connector-detail">
				<div className="gui-connector-detail-head">
					<span className="gui-connector-detail-icon" aria-hidden="true">
						{renderGlyph(connector, "detail")}
					</span>
					<div className="min-w-0 flex-1">
						<div className="flex flex-wrap items-center gap-1.5">
							<h3 className="gui-settings-page-title">{connector.name}</h3>
							<span className="gui-provider-chip">{connectorAuthLabel(connector)}</span>
							{connector.verified === "needs-app" && (
								<span className="gui-provider-chip">{t("settings.connectorsNeedsApp")}</span>
							)}
							<span className="gui-provider-chip">{statusLabel(connector.status)}</span>
						</div>
						<div className="gui-settings-page-desc">
							{categoryLabel(connector.category ?? "")} · {description}
						</div>
					</div>
					<Button onClick={closeDetail}>{t("settings.close")}</Button>
				</div>
				<div className="gui-connector-detail-body">
					<div className="gui-connector-detail-actions">
						{flow?.kind === "waiting" ? (
							<>
								<Button
									variant="primary"
									onClick={() => void openExternalUrl(flow.authorizationUrl).catch(() => {})}
								>
									{t("settings.mcpOpenAuthorization")}
								</Button>
								<Button onClick={() => void cancel(`connector:${connector.id}`, flow.flowId)}>
									{t("settings.cancel")}
								</Button>
							</>
						) : connector.enabled ? (
							<>
								<Button disabled={isPending} onClick={() => void disconnect(connector)}>
									{t("settings.connectorsDisconnect")}
								</Button>
								<Button
									aria-pressed={connector.readOnly}
									disabled={isPending}
									onClick={() => void setReadOnly(connector, !connector.readOnly)}
								>
									{connector.readOnly
										? t("settings.connectorsReadOnlyOn")
										: t("settings.connectorsReadOnlyOff")}
								</Button>
								{probeButton}
							</>
						) : (
							<>
								<Button variant="primary" disabled={isPending} onClick={() => void connect(connector)}>
									{t("settings.connectorsConnect")}
								</Button>
								{probeButton}
								{connector.tokenSchema?.personalAccessToken && (
									<Button aria-expanded={alternativesOpen} onClick={() => setAlternativesOpen(open => !open)}>
										{t("settings.connectorsOtherSignIn")}
									</Button>
								)}
							</>
						)}
					</div>
					{connector.deviceAuth && !connector.enabled && (
						<div className="text-[11.5px] text-[var(--color-text-muted)]">
							{t("settings.connectorsDeviceHint")}
						</div>
					)}
					{alternativesOpen && connector.tokenSchema?.personalAccessToken && !connector.enabled && (
						<div className="gui-connector-detail-block">
							<Button
								className="self-start"
								disabled={isPending}
								onClick={() => {
									setTokenTarget(connector.id);
									setTokenValues({});
								}}
							>
								{t("settings.connectorsPatButton")}
							</Button>
							<div className="text-[11.5px] text-[var(--color-text-muted)]">
								{t("settings.connectorsPatHint")}
							</div>
						</div>
					)}
					{flow?.kind === "starting" && (
						<div className="text-[12px] text-[var(--color-text-muted)]">
							{t("settings.mcpOauthLoginStarting")}
						</div>
					)}
					{flow?.kind === "waiting" && (
						<div className="text-[12px] text-[var(--color-text-muted)]">{t("settings.mcpOauthLoginWaiting")}</div>
					)}
					{flow?.kind === "error" && <ConnectorFailure message={flow.message} />}
					{probeState?.text &&
						(probeState.ok ? (
							<div className="text-[12px] text-[var(--color-success)]">{probeState.text}</div>
						) : (
							<ConnectorFailure message={probeState.text} detail={probeState.detail} />
						))}
					{cliFlow?.connectorId === connector.id && (
						<div className="gui-connector-detail-block">
							<div className="text-[12px] font-medium">{t("settings.connectorsCliAuthTitle")}</div>
							<div className="text-[11.5px] text-[var(--color-text-muted)]">
								{t("settings.connectorsCliAuthHint")}
							</div>
							{cliFlow.url && (
								<>
									<Button onClick={() => void openExternalUrl(cliFlow.url!).catch(() => {})}>
										{t("settings.mcpOpenAuthorization")}
									</Button>
									<code className="break-all text-[11px] text-[var(--color-text-muted)]">{cliFlow.url}</code>
								</>
							)}
							{cliFlow.code && (
								<div className="flex flex-wrap items-center gap-2 text-[12px]">
									<span className="text-[var(--color-text-muted)]">{t("settings.connectorsCliAuthCode")}</span>
									<DeviceCode code={cliFlow.code} />
								</div>
							)}
							<div className="flex items-center gap-1.5">
								<span className="text-[11.5px] text-[var(--color-text-muted)]">
									{t("settings.connectorsCliAuthWaiting")}
								</span>
								<Button onClick={() => void cancelCli()}>{t("settings.cancel")}</Button>
							</div>
						</div>
					)}
					{connector.cliAccount && (
						<div className="gui-connector-detail-block">
							<div className="text-[12px] font-medium">{t("settings.connectorsCliAccountTitle")}</div>
							<div className="text-[11.5px] text-[var(--color-text-muted)]">
								{t(
									(
										{
											unprepared: "settings.connectorsCliAccountUnprepared",
											prepared: "settings.connectorsCliAccountPrepared",
											unconfigured: "settings.connectorsCliAccountUnconfigured",
											"signed-out": "settings.connectorsCliAccountSignedOut",
											unverified: "settings.connectorsCliAccountUnverified",
											connected: "settings.connectorsCliAccountConnected",
										} as const
									)[connector.cliAccount.state],
								)}
								{connector.cliAccount.state === "connected" && connector.cliAccount.userName
									? ` · ${t("settings.connectorsCliAccountUser", { name: connector.cliAccount.userName })}`
									: ""}
							</div>
							{accountLink?.connectorId === connector.id && (
								<div className="flex flex-wrap items-center gap-2">
									<Button onClick={() => void openExternalUrl(accountLink.url).catch(() => {})}>
										{t("settings.mcpOpenAuthorization")}
									</Button>
									<code className="break-all text-[11px] text-[var(--color-text-muted)]">
										{accountLink.url}
									</code>
									<Button onClick={() => setAccountLink(null)}>{t("settings.cancel")}</Button>
								</div>
							)}
							<div className="flex flex-wrap items-center gap-1.5">
								{connector.cliAccount.state === "unprepared" && (
									<Button
										variant="primary"
										disabled={isPending}
										onClick={() => void cliAccountOp(connector, "prepare")}
									>
										{t("settings.connectorsCliAccountPrepare")}
									</Button>
								)}
								{connector.cliAccount.state !== "unprepared" && connector.cliAccount.state !== "connected" && (
									<Button
										variant="primary"
										disabled={isPending}
										onClick={() => void cliAccountOp(connector, "signIn")}
									>
										{t("settings.connectorsCliAccountSignIn")}
									</Button>
								)}
								{connector.cliAccount.state !== "unprepared" && (
									<Button disabled={isPending} onClick={() => void cliAccountOp(connector, "link")}>
										{t("settings.connectorsCliAccountLink")}
									</Button>
								)}
								{connector.cliAccount.state !== "unprepared" && (
									<Button disabled={isPending} onClick={() => void cliAccountOp(connector, "check")}>
										{t("settings.connectorsCliAccountCheck")}
									</Button>
								)}
								{connector.cliAccount.state === "connected" && (
									<Button disabled={isPending} onClick={() => void cliAccountOp(connector, "signOut")}>
										{t("settings.connectorsCliAccountSignOut")}
									</Button>
								)}
							</div>
						</div>
					)}
					{approvalTarget === connector.id && (
						<div className="gui-connector-detail-block">
							<div className="text-[12px] font-medium">
								{connector.kind === "cli"
									? t("settings.connectorsCliApprovalTitle")
									: t("settings.connectorsApprovalTitle")}
							</div>
							<div className="text-[11.5px] text-[var(--color-text-muted)]">
								{connector.kind === "cli"
									? t("settings.connectorsCliApprovalHint")
									: t("settings.connectorsApprovalHint")}
							</div>
							{connector.kind === "cli" ? (
								<div className="space-y-1 text-[11.5px]">
									{approvalInstall && (
										<div className="break-all">
											<span className="text-[var(--color-text-muted)]">
												{t("settings.connectorsCliInstallLabel")}
											</span>
											<code>{approvalInstall}</code>
										</div>
									)}
									{approvalAuth && (
										<div className="break-all">
											<span className="text-[var(--color-text-muted)]">
												{t("settings.connectorsCliAuthLabel")}
											</span>
											<code>{approvalAuth}</code>
										</div>
									)}
								</div>
							) : (
								<pre className="overflow-x-auto rounded-md bg-[var(--color-bg-elevated)] px-2 py-1 text-[11.5px]">
									{[connector.server?.command, ...approvalArgs].filter(Boolean).join(" ")}
								</pre>
							)}
							{approvalEnvKeys.length > 0 && (
								<div className="text-[11px] text-[var(--color-text-muted)]">
									{t("settings.connectorsApprovalEnv", { keys: approvalEnvKeys.join(", ") })}
								</div>
							)}
							<div className="flex items-center gap-1.5 pt-1">
								<Button
									variant="primary"
									disabled={pending === connector.id}
									onClick={() => {
										setApprovalTarget(null);
										setApprovalArgs([]);
										setApprovalEnvKeys([]);
										void connect(connector, true);
									}}
								>
									{t("settings.connectorsApprovalConnect")}
								</Button>
								<Button onClick={() => setApprovalTarget(null)}>{t("settings.cancel")}</Button>
							</div>
						</div>
					)}
					{tokenTarget === connector.id && connector.tokenSchema && (
						<div className="gui-connector-detail-block">
							{connector.tokenSchema.title && (
								<div className="text-[12px] font-medium">{connector.tokenSchema.title}</div>
							)}
							{connector.tokenSchema.description && (
								<div className="text-[11.5px] text-[var(--color-text-muted)]">
									{connector.tokenSchema.description}
								</div>
							)}
							{connector.tokenSchema.personalAccessToken && (
								<label className="block">
									<span className="text-[11.5px] text-[var(--color-text-muted)]">
										{connector.tokenSchema.personalAccessToken.label ?? t("settings.connectorsPatLabel")}
									</span>
									<input
										className="gui-input mt-1 w-full"
										type="password"
										value={tokenValues[connector.tokenSchema.personalAccessToken.field] ?? ""}
										placeholder={connector.tokenSet ? t("settings.connectorsTokenExisting") : undefined}
										onChange={event =>
											setTokenValues(current => ({
												...current,
												[connector.tokenSchema!.personalAccessToken!.field]: event.target.value,
											}))
										}
									/>
									{connector.tokenSchema.personalAccessToken.docUrl && (
										<Button
											variant="ghost"
											size="sm"
											className="mt-1"
											onClick={() =>
												void openExternalUrl(connector.tokenSchema!.personalAccessToken!.docUrl!).catch(
													() => {},
												)
											}
										>
											{t("settings.connectorsPatWhere")}
										</Button>
									)}
								</label>
							)}
							{connector.tokenSchema.fields.map(field => (
								<label key={field.key} className="block">
									<span className="text-[11.5px] text-[var(--color-text-muted)]">
										{field.label}
										{field.required ? " *" : ""}
									</span>
									<input
										className="gui-input mt-1 w-full"
										type={field.type}
										value={tokenValues[field.key] ?? ""}
										placeholder={
											connector.tokenSet && field.type === "password"
												? t("settings.connectorsTokenExisting")
												: field.placeholder
										}
										onChange={event =>
											setTokenValues(current => ({ ...current, [field.key]: event.target.value }))
										}
									/>
									{field.description && (
										<span className="text-[11px] text-[var(--color-text-muted)]">{field.description}</span>
									)}
								</label>
							))}
							<div className="flex items-center gap-1.5">
								<Button
									variant="primary"
									disabled={pending === connector.id}
									onClick={() => void saveToken(connector)}
								>
									{t("settings.connectorsTokenSave")}
								</Button>
								<Button
									onClick={() => {
										setTokenTarget(null);
										setTokenValues({});
									}}
								>
									{t("settings.cancel")}
								</Button>
							</div>
						</div>
					)}
					{details && <p className="text-[12px] leading-relaxed text-[var(--color-text-muted)]">{details}</p>}
					{connector.skills && connector.skills.length > 0 && (
						<div className="gui-connector-detail-block">
							<div className="text-[11.5px] font-medium text-[var(--color-text-muted)]">
								{t("marketplace.skillsSectionTitle")}
							</div>
							<ul className="gui-connector-examples">
								{connector.skills.map(skill => {
									const skillDesc = useChineseDescription
										? (skill.descriptionZh ?? skill.description)
										: skill.description;
									return (
										<li key={skill.id} className="gui-connector-example">
											<div className="min-w-0 flex-1">
												<div className="text-[12px] font-medium text-[var(--color-text)]">
													{skill.name ?? skill.id}
												</div>
												{skillDesc && (
													<div className="text-[11px] text-[var(--color-text-muted)]">{skillDesc}</div>
												)}
											</div>
											<span className="gui-connector-example-actions">
												{skill.installSpec && (
													<button
														type="button"
														className="gui-connector-example-action"
														title={t("marketplace.copySkillInstall")}
														aria-label={t("marketplace.copySkillInstall")}
														onClick={() => copyExample(`npx skills add ${skill.installSpec}`)}
													>
														<Copy size={13} />
													</button>
												)}
												{skill.sourceUrl && (
													<button
														type="button"
														className="gui-connector-example-action"
														title={t("marketplace.openSkillSource")}
														aria-label={t("marketplace.openSkillSource")}
														onClick={() => void openExternalUrl(skill.sourceUrl!).catch(() => {})}
													>
														<ExternalLink size={13} />
													</button>
												)}
											</span>
										</li>
									);
								})}
							</ul>
						</div>
					)}
					{exampleList?.length ? (
						<div className="gui-connector-detail-block">
							<div className="text-[11.5px] text-[var(--color-text-muted)]">
								{t("settings.connectorsExamples")}
							</div>
							<ul className="gui-connector-examples">
								{exampleList.map(example => (
									<li key={example} className="gui-connector-example">
										<span className="gui-connector-example-text">{example}</span>
										<span className="gui-connector-example-actions">
											{onApplyPrompt && (
												<button
													type="button"
													className="gui-connector-example-action"
													title={t("settings.connectorsUseExample")}
													aria-label={t("settings.connectorsUseExample")}
													onClick={() => onApplyPrompt(example)}
												>
													<CornerDownLeft size={13} />
												</button>
											)}
											<button
												type="button"
												className="gui-connector-example-action"
												title={t("settings.connectorsCopyExample")}
												aria-label={t("settings.connectorsCopyExample")}
												onClick={() => copyExample(example)}
											>
												<Copy size={13} />
											</button>
										</span>
									</li>
								))}
							</ul>
						</div>
					) : null}
					{connector.docsUrl && (
						<Button
							variant="ghost"
							size="sm"
							className="self-start"
							onClick={() => void openExternalUrl(connector.docsUrl!).catch(() => {})}
						>
							{t("settings.connectorsDocs")}
						</Button>
					)}
				</div>
			</div>
		);
	};
	return (
		<>
			{!isConnectedMode && !isCatalogMode && (
				<div className={embedded ? "gui-settings-section-divider min-w-0" : "min-w-0"}>
					{embedded && (
						<div className="mb-1 flex items-center justify-between gap-2">
							<h3 className="gui-settings-section-title m-0">{t("settings.connectors")}</h3>
							<Button variant="ghost" size="sm" onClick={() => void refresh()}>
								{t("settings.connectorsRefresh")}
							</Button>
						</div>
					)}
					<p className="gui-settings-page-desc">{t("settings.connectorsDesc")}</p>
				</div>
			)}

			{/* The device sign-in owns its own dialog so it cannot hide behind a
			    row; closing it cancels the pending flow rather than stranding it. */}
			{deviceTarget !== null && (
				<DeviceGrantPanel
					rpc={rpc ?? null}
					serverName={`connector:${deviceTarget}`}
					open={deviceTarget !== null}
					autoStart
					onClose={closeDevice}
					onDone={() => {
						const id = deviceTarget;
						if (!id) return;
						setDeviceTarget(null);
						void enableAfterLogin(`connector:${id}`);
					}}
				/>
			)}

			{!embedded && (
				<div className="gui-search-row flex items-center gap-2">
					<SearchField
						className="min-w-0 flex-1"
						value={query}
						onChange={setQuery}
						placeholder={t("settings.connectorsSearch")}
						ariaLabel={t("settings.connectorsSearch")}
					/>
					<Button
						ref={importButtonRef}
						onClick={event => {
							morphSurfaceFrom(event.currentTarget, "connector-import", () => setImportOpen(true));
						}}
					>
						{t("settings.connectorsImport")}
					</Button>
					<Button onClick={() => void refresh()}>{t("settings.connectorsRefresh")}</Button>
				</div>
			)}

			{!isConnectedMode && !isCatalogMode && categories.length > 1 && (
				<div className="gui-skill-market-chips" role="group" aria-label={t("settings.connectorsCategoryFilter")}>
					<button
						type="button"
						className={`gui-skill-market-chip${category === null ? " gui-skill-market-chip--on" : ""}`}
						aria-pressed={category === null}
						onClick={() => setCategory(null)}
					>
						{t("settings.connectorsAll")}
					</button>
					{categories.map(key => (
						<button
							key={key || "other"}
							type="button"
							className={`gui-skill-market-chip${category === key ? " gui-skill-market-chip--on" : ""}`}
							aria-pressed={category === key}
							onClick={() => setCategory(category === key ? null : key)}
						>
							{categoryLabel(key)}
						</button>
					))}
				</div>
			)}

			{error && <div className="gui-settings-row text-[12px] text-[var(--color-danger)]">{error}</div>}

			{!isCatalogMode && warnings.length > 0 && (
				<div className="gui-settings-row text-[12px] text-[var(--color-text-muted)]">
					<div>{t("settings.connectorsWarnings", { count: String(warnings.length) })}</div>
					<ul className="mt-1 list-disc pl-5">
						{warnings.slice(0, 5).map((warning, index) => (
							<li key={`${index}-${warning}`} className="break-all">
								{warning}
							</li>
						))}
					</ul>
				</div>
			)}

			{connectors === null ? null : visible.length === 0 ? (
				isConnectedMode || isCatalogMode ? null : (
					<div className="gui-settings-row">{t("settings.connectorsEmpty")}</div>
				)
			) : (
				<>
					{connected.length > 0 &&
						(isConnectedMode || (effectiveCategory === null && effectiveQuery.trim() === "")) && (
							<div className="gui-connector-section">
								<h3 className="gui-settings-section-title">
									{isConnectedMode
										? t("marketplace.connectedServices")
										: t("settings.connectorsStatusConnected")}
								</h3>
								<div className="gui-connector-grid">{connected.map(renderRow)}</div>
							</div>
						)}
					{featured.length > 0 && effectiveCategory === null && (
						<div className="gui-connector-section">
							<h3 className="gui-settings-section-title">{t("settings.connectorsFeatured")}</h3>
							<div className="gui-connector-grid">{featured.map(renderRow)}</div>
						</div>
					)}
					{groups.map(group => {
						const preview = !isCatalogMode && effectiveCategory === null && effectiveQuery.trim() === "";
						const rows = preview ? group.items.slice(0, CONNECTOR_GROUP_PREVIEW) : group.items;
						return (
							<div key={group.key || "other"} className="gui-connector-section">
								<h3 className={isCatalogMode ? "mp-section-title" : "gui-settings-section-title"}>
									{categoryLabel(group.key)}
								</h3>
								<div className="gui-connector-grid">{rows.map(renderRow)}</div>
								{preview && group.items.length > CONNECTOR_GROUP_PREVIEW && (
									<Button variant="ghost" size="sm" className="mt-1" onClick={() => setCategory(group.key)}>
										{t("settings.connectorsViewAll", { count: String(group.items.length) })}
									</Button>
								)}
							</div>
						);
					})}
				</>
			)}
			{!isCatalogMode && (
				<ConnectorImportDialog
					rpc={rpc ?? null}
					open={importOpen}
					onClose={closeImport}
					onImported={() => void load()}
				/>
			)}
			<DialogFrame
				open={detailId !== null}
				onClose={closeDetail}
				label={detailConnector?.name ?? t("settings.connectors")}
				className="gui-dialog--connector"
				morphKey={
					detailConnector
						? `${detailConnector.id}:${alternativesOpen}:${tokenTarget === detailConnector.id}:${
								approvalTarget === detailConnector.id
							}:${cliFlow?.connectorId === detailConnector.id ? cliFlow.flowId : ""}:${
								flows[`connector:${detailConnector.id}`]?.kind ?? ""
							}:${probes[detailConnector.id]?.text ?? ""}`
						: ""
				}
			>
				{detailConnector && renderDetail(detailConnector)}
			</DialogFrame>
			{!isCatalogMode && <MailAccountsSection rpc={rpc ?? null} />}
			{!isCatalogMode && (
				<McpServersSection rpc={rpc ?? null} defaultOpen={!embedded} onImport={() => setImportOpen(true)} />
			)}
		</>
	);
}
