/**
 * Desktop RPC client adapter and `aux_pane` tab store for SEP-1865 MCP Apps.
 *
 * Connects `@musepi/client-core`'s `McpAppFrame` callbacks directly to the
 * daemon `mcp.apps.*` RPC routes (`McpAppsService`).
 */
import type { McpAppFrameProps } from "@musepi/client-core";

/** Minimal structural RPC surface satisfied by `RpcClient` and test fakes. */
export interface McpAppsRpc {
	request<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T>;
}

/** One MCP App descriptor returned by `mcp.apps.list`. */
export interface McpAppDescriptor {
	readonly serverName: string;
	readonly toolName: string;
	readonly description?: string;
	readonly ui?: {
		readonly resourceUri?: string;
		readonly visibility?: readonly ("model" | "app")[];
		readonly entrypoints?: readonly {
			readonly type: string;
			readonly label?: string;
			readonly extensions?: readonly string[];
		}[];
	};
}

/** One resource item returned by `mcp.apps.readResource`. */
export interface McpAppResourceContent {
	readonly uri?: string;
	readonly mimeType?: string;
	readonly text?: string;
	readonly blob?: string;
}

/** One silent model-context snapshot returned by `mcp.apps.getModelContext`. */
export interface McpAppModelContextSnapshot {
	readonly appKey: string;
	readonly serverName?: string;
	readonly toolName?: string;
	readonly content?: readonly unknown[];
	readonly structuredContent?: unknown;
	readonly updatedAt: number;
}

/** One tab entry displayed inside the `aux_pane` MCP Apps host. */
export interface McpAppTabEntry {
	/** Stable key deduplicating tabs per `(serverName, toolName)`. */
	readonly appKey: string;
	readonly serverName: string;
	readonly toolName: string;
	readonly resourceUri: string;
	readonly title?: string;
	readonly toolInput?: Record<string, unknown>;
	readonly toolResult?: unknown;
	readonly html?: string;
	readonly updatedAt: number;
}

export function makeMcpAppKey(serverName: string, toolName: string): string {
	return `${serverName}/${toolName}`;
}

/** List tools declaring valid `ui://` MCP App metadata across live servers. */
export function listMcpApps(
	rpc: McpAppsRpc,
	options: { readonly sessionId?: string; readonly cwd?: string } = {},
): Promise<{ apps: McpAppDescriptor[] }> {
	return rpc.request("mcp.apps.list", {
		...(options.sessionId ? { sessionId: options.sessionId } : {}),
		...(options.cwd ? { cwd: options.cwd } : {}),
	});
}

/** Read a `ui://` resource from a connected MCP server (10 MiB server cap). */
export function readMcpAppResource(
	rpc: McpAppsRpc,
	options: {
		readonly serverName: string;
		readonly uri: string;
		readonly sessionId?: string;
		readonly cwd?: string;
	},
): Promise<{ contents: McpAppResourceContent[] }> {
	return rpc.request("mcp.apps.readResource", {
		serverName: options.serverName,
		uri: options.uri,
		...(options.sessionId ? { sessionId: options.sessionId } : {}),
		...(options.cwd ? { cwd: options.cwd } : {}),
	});
}

/** Execute an app-originated `tools/call` gated by `_meta.ui.visibility`. */
export function callMcpAppTool(
	rpc: McpAppsRpc,
	options: {
		readonly serverName: string;
		readonly toolName: string;
		readonly arguments: Record<string, unknown>;
		readonly sessionId?: string;
		readonly cwd?: string;
	},
): Promise<unknown> {
	return rpc.request("mcp.apps.callTool", {
		serverName: options.serverName,
		toolName: options.toolName,
		arguments: options.arguments,
		...(options.sessionId ? { sessionId: options.sessionId } : {}),
		...(options.cwd ? { cwd: options.cwd } : {}),
	});
}

/** Silently store the latest UI state for the next turn (last-call-wins). */
export function updateMcpAppModelContext(
	rpc: McpAppsRpc,
	options: {
		readonly sessionId: string;
		readonly serverName: string;
		readonly toolName: string;
		readonly appKey?: string;
		readonly content?: unknown;
		readonly structuredContent?: unknown;
	},
): Promise<{ ok: true; updatedAt: number; appKey: string }> {
	return rpc.request("mcp.apps.updateModelContext", {
		sessionId: options.sessionId,
		serverName: options.serverName,
		toolName: options.toolName,
		appKey: options.appKey ?? makeMcpAppKey(options.serverName, options.toolName),
		...(options.content !== undefined ? { content: options.content } : {}),
		...(options.structuredContent !== undefined ? { structuredContent: options.structuredContent } : {}),
	});
}

/** Read silent UI snapshots for a session; pass `consume: true` to clear atomically. */
export function getMcpAppModelContext(
	rpc: McpAppsRpc,
	options: { readonly sessionId: string; readonly consume?: boolean },
): Promise<{ entries: McpAppModelContextSnapshot[] }> {
	return rpc.request("mcp.apps.getModelContext", {
		sessionId: options.sessionId,
		...(options.consume === true ? { consume: true } : {}),
	});
}

/** Clear one app's or an entire session's silent UI snapshots. */
export function clearMcpAppModelContext(
	rpc: McpAppsRpc,
	options: { readonly sessionId: string; readonly appKey?: string },
): Promise<{ ok: true }> {
	return rpc.request("mcp.apps.clearModelContext", {
		sessionId: options.sessionId,
		...(options.appKey ? { appKey: options.appKey } : {}),
	});
}

/**
 * Extract HTML text from `mcp.apps.readResource` contents.
 * Prefers `text/html;profile=mcp-app`, then any `text/html`, then the first text item.
 */
export function extractMcpAppHtml(contents: readonly McpAppResourceContent[]): string | undefined {
	const withText = contents.filter(item => typeof item.text === "string");
	const preferred = withText.find(item => item.mimeType?.toLowerCase().includes("profile=mcp-app"));
	if (preferred?.text !== undefined) return preferred.text;
	const html = withText.find(item => item.mimeType?.toLowerCase().includes("text/html"));
	if (html?.text !== undefined) return html.text;
	return withText[0]?.text;
}

export interface CreateMcpAppCallbacksOptions {
	readonly rpc: McpAppsRpc;
	readonly serverName: string;
	readonly toolName: string;
	readonly sessionId?: string;
	readonly cwd?: string;
	readonly onSendMessage?: (payload: {
		readonly role: string;
		readonly content: unknown;
		readonly meta?: Record<string, unknown>;
	}) => Promise<unknown>;
	readonly onOpenLink?: (url: string) => Promise<unknown> | void;
}

/** Build `McpAppFrameProps["callbacks"]` wired to `mcp.apps.*` daemon RPCs. */
export function createMcpAppCallbacks(
	options: CreateMcpAppCallbacksOptions,
): NonNullable<McpAppFrameProps["callbacks"]> {
	const { rpc, serverName, toolName, sessionId, cwd, onSendMessage, onOpenLink } = options;
	const appKey = makeMcpAppKey(serverName, toolName);
	return {
		callTool: (name, args) =>
			callMcpAppTool(rpc, {
				serverName,
				toolName: name,
				arguments: args,
				sessionId,
				cwd,
			}),
		readResource: uri =>
			readMcpAppResource(rpc, {
				serverName,
				uri,
				sessionId,
				cwd,
			}),
		...(sessionId
			? {
					updateModelContext: payload =>
						updateMcpAppModelContext(rpc, {
							sessionId,
							serverName,
							toolName,
							appKey,
							content: payload.content,
							structuredContent: payload.structuredContent,
						}),
				}
			: {}),
		...(onSendMessage ? { sendMessage: onSendMessage } : {}),
		openLink:
			onOpenLink ??
			(url => {
				if (typeof window !== "undefined") {
					window.open(url, "_blank", "noopener,noreferrer");
				}
			}),
	};
}

/**
 * Observable store enforcing single-tab-per-`(serverName, toolName)` in-place
 * refresh for the right side panel (`aux_pane`).
 */
export class McpAppTabStore {
	readonly #tabs = new Map<string, McpAppTabEntry>();
	readonly #listeners = new Set<() => void>();
	#activeKey: string | undefined;

	list(): readonly McpAppTabEntry[] {
		return Array.from(this.#tabs.values());
	}

	getActiveKey(): string | undefined {
		return this.#activeKey;
	}

	getActive(): McpAppTabEntry | undefined {
		return this.#activeKey ? this.#tabs.get(this.#activeKey) : undefined;
	}

	openOrRefresh(input: Omit<McpAppTabEntry, "appKey" | "updatedAt">): McpAppTabEntry {
		const appKey = makeMcpAppKey(input.serverName, input.toolName);
		const prev = this.#tabs.get(appKey);
		const entry: McpAppTabEntry = {
			appKey,
			serverName: input.serverName,
			toolName: input.toolName,
			resourceUri: input.resourceUri,
			title: input.title ?? prev?.title,
			toolInput: input.toolInput !== undefined ? input.toolInput : prev?.toolInput,
			toolResult: input.toolResult !== undefined ? input.toolResult : prev?.toolResult,
			html: input.html !== undefined ? input.html : prev?.html,
			updatedAt: Date.now(),
		};
		this.#tabs.set(appKey, entry);
		this.#activeKey = appKey;
		this.#emit();
		return entry;
	}

	setActive(appKey: string): void {
		if (!this.#tabs.has(appKey) || this.#activeKey === appKey) return;
		this.#activeKey = appKey;
		this.#emit();
	}

	close(appKey: string): void {
		if (!this.#tabs.delete(appKey)) return;
		if (this.#activeKey === appKey) {
			const remaining = Array.from(this.#tabs.keys());
			this.#activeKey = remaining[remaining.length - 1];
		}
		this.#emit();
	}

	subscribe(listener: () => void): () => void {
		this.#listeners.add(listener);
		return () => {
			this.#listeners.delete(listener);
		};
	}

	#emit(): void {
		for (const listener of this.#listeners) {
			listener();
		}
	}
}

/** Match MCP App descriptors declaring a `file` entrypoint for the given path/extension. */
export function matchMcpAppsForFile(apps: readonly McpAppDescriptor[], filePathOrExt: string): McpAppDescriptor[] {
	const trimmed = filePathOrExt.trim();
	if (!trimmed) return [];
	const base = trimmed.split(/[\\/]/).pop() ?? "";
	const dot = base.lastIndexOf(".");
	if (dot < 0 || dot === base.length - 1) return [];
	const ext = base.slice(dot).toLowerCase();
	return apps.filter(app =>
		app.ui?.entrypoints?.some(
			ep => ep.type === "file" && ep.extensions?.some(candidate => candidate.toLowerCase() === ext),
		),
	);
}

/** Shared singleton store for the active desktop window's `aux_pane` MCP App tabs. */
export const mcpAppTabStore = new McpAppTabStore();
