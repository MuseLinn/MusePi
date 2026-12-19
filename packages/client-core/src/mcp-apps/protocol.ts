/**
 * SEP-1865 MCP Apps (`io.modelcontextprotocol/ui`) client-side JSON-RPC 2.0
 * `postMessage` bridge protocol.
 *
 * Pure and DOM-optional so it can be thoroughly unit-tested without jsdom and
 * reused across desktop, mobile, and web hosts.
 */

export type MCPAppSurface = "inline" | "aux_pane" | "global";

export type MCPAppDisplayMode = "inline" | "fullscreen" | "pip";

export const MCP_APP_PROTOCOL_VERSION = "2026-01-26";
export const MCP_APP_INLINE_MAX_HEIGHT_PX = 800;
export const MCP_APP_INLINE_FALLBACK_HEIGHT_PX = 150;

export interface MCPAppHostContext {
	readonly theme?: "light" | "dark";
	readonly displayMode?: MCPAppDisplayMode;
	readonly containerDimensions?: {
		readonly width?: number;
		readonly height?: number;
		readonly maxHeight?: number;
	};
	readonly styles?: {
		readonly variables?: Readonly<Record<string, string>>;
	};
}

export interface MCPAppHostCapabilities {
	readonly openLinks?: Record<string, never>;
	readonly serverTools?: Record<string, never>;
	readonly serverResources?: Record<string, never>;
	/** Omitted on `global` surface because no conversation is attached. */
	readonly message?: Record<string, never>;
	/** Omitted on `global` surface because no conversation is attached. */
	readonly updateModelContext?: Record<string, never>;
}

export interface MCPAppJsonRpcRequest {
	readonly jsonrpc: "2.0";
	readonly id: string | number;
	readonly method: string;
	readonly params?: Record<string, unknown>;
}

export interface MCPAppJsonRpcNotification {
	readonly jsonrpc: "2.0";
	readonly method: string;
	readonly params?: Record<string, unknown>;
}

export interface MCPAppJsonRpcResponse {
	readonly jsonrpc: "2.0";
	readonly id: string | number;
	readonly result?: unknown;
	readonly error?: { readonly code: number; readonly message: string };
}

export type MCPAppBridgeCallbacks = {
	callTool?: (name: string, args: Record<string, unknown>) => Promise<unknown>;
	readResource?: (uri: string) => Promise<unknown>;
	sendMessage?: (payload: {
		readonly role: string;
		readonly content: unknown;
		readonly meta?: Record<string, unknown>;
	}) => Promise<unknown>;
	updateModelContext?: (payload: {
		readonly content?: unknown;
		readonly structuredContent?: unknown;
	}) => Promise<unknown>;
	openLink?: (url: string) => Promise<unknown> | void;
	requestDisplayMode?: (mode: MCPAppDisplayMode) => Promise<MCPAppDisplayMode> | MCPAppDisplayMode;
	onSizeChange?: (height: number) => void;
	onInitialized?: () => void;
};

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Build the SEP-1865 host capabilities advertised for a given surface. */
export function buildMCPAppHostCapabilities(surface: MCPAppSurface): MCPAppHostCapabilities {
	const conversationBound = surface !== "global";
	return {
		openLinks: {},
		serverTools: {},
		serverResources: {},
		...(conversationBound ? { message: {}, updateModelContext: {} } : {}),
	};
}

/** Narrow check for incoming JSON-RPC 2.0 request objects from the sandboxed iframe. */
export function isMCPAppRequest(value: unknown): value is MCPAppJsonRpcRequest {
	if (!isRecord(value)) return false;
	return (
		value.jsonrpc === "2.0" &&
		typeof value.method === "string" &&
		(typeof value.id === "string" || typeof value.id === "number")
	);
}

/** Narrow check for incoming JSON-RPC 2.0 notification objects from the sandboxed iframe. */
export function isMCPAppNotification(value: unknown): value is MCPAppJsonRpcNotification {
	if (!isRecord(value)) return false;
	return value.jsonrpc === "2.0" && typeof value.method === "string" && !("id" in value);
}

/** Validate external URLs before forwarding `ui/open-link` to the host. */
export function sanitizeExternalLinkUrl(raw: unknown): string | undefined {
	if (typeof raw !== "string" || raw.trim().length === 0) return undefined;
	try {
		const parsed = new URL(raw.trim());
		if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
		return parsed.toString();
	} catch {
		return undefined;
	}
}

/**
 * Handle a single JSON-RPC 2.0 notification from the MCP App iframe.
 */
export function handleMCPAppNotification(
	notification: MCPAppJsonRpcNotification,
	callbacks: MCPAppBridgeCallbacks,
): void {
	switch (notification.method) {
		case "ui/notifications/initialized": {
			callbacks.onInitialized?.();
			break;
		}
		case "ui/notifications/size-change": {
			const height = notification.params?.height;
			if (typeof height === "number" && Number.isFinite(height) && height > 0) {
				callbacks.onSizeChange?.(height);
			}
			break;
		}
		default:
			break;
	}
}

/**
 * Handle a single JSON-RPC 2.0 request from the MCP App iframe and return the
 * matching JSON-RPC 2.0 response payload.
 */
export async function handleMCPAppRequest(
	request: MCPAppJsonRpcRequest,
	surface: MCPAppSurface,
	hostContext: MCPAppHostContext,
	callbacks: MCPAppBridgeCallbacks,
): Promise<MCPAppJsonRpcResponse> {
	const params = isRecord(request.params) ? request.params : {};
	const ok = (result: unknown): MCPAppJsonRpcResponse => ({ jsonrpc: "2.0", id: request.id, result });
	const fail = (code: number, message: string): MCPAppJsonRpcResponse => ({
		jsonrpc: "2.0",
		id: request.id,
		error: { code, message },
	});

	try {
		switch (request.method) {
			case "ping":
				return ok({});
			case "ui/initialize":
				return ok({
					protocolVersion: MCP_APP_PROTOCOL_VERSION,
					hostCapabilities: buildMCPAppHostCapabilities(surface),
					hostContext,
				});
			case "tools/call": {
				if (!callbacks.callTool) return fail(-32601, "tools/call is not supported by this host");
				const name = typeof params.name === "string" ? params.name.trim() : "";
				if (!name) return fail(-32602, "tools/call requires a non-empty tool name");
				const args = isRecord(params.arguments) ? params.arguments : {};
				return ok(await callbacks.callTool(name, args));
			}
			case "resources/read": {
				if (!callbacks.readResource) return fail(-32601, "resources/read is not supported by this host");
				const uri = typeof params.uri === "string" ? params.uri.trim() : "";
				if (!uri) return fail(-32602, "resources/read requires a non-empty uri");
				return ok(await callbacks.readResource(uri));
			}
			case "ui/message": {
				if (surface === "global" || !callbacks.sendMessage) {
					return fail(-32601, "ui/message is not available on this surface");
				}
				const role = typeof params.role === "string" ? params.role : "user";
				const meta = isRecord(params._meta) ? params._meta : undefined;
				return ok((await callbacks.sendMessage({ role, content: params.content, meta })) ?? {});
			}
			case "ui/update-model-context": {
				if (surface === "global" || !callbacks.updateModelContext) {
					return fail(-32601, "ui/update-model-context is not available on this surface");
				}
				await callbacks.updateModelContext({
					content: params.content,
					structuredContent: params.structuredContent,
				});
				return ok({});
			}
			case "ui/open-link": {
				if (!callbacks.openLink) return fail(-32601, "ui/open-link is not supported by this host");
				const url = sanitizeExternalLinkUrl(params.url);
				if (!url) return fail(-32602, "ui/open-link requires a valid http(s) URL");
				await callbacks.openLink(url);
				return ok({});
			}
			case "ui/request-display-mode": {
				const rawMode = params.mode;
				const mode: MCPAppDisplayMode =
					rawMode === "inline" || rawMode === "fullscreen" || rawMode === "pip" ? rawMode : "inline";
				const actualMode = callbacks.requestDisplayMode ? await callbacks.requestDisplayMode(mode) : mode;
				return ok({ mode: actualMode });
			}
			default:
				return fail(-32601, `Unsupported MCP App method: ${request.method}`);
		}
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return fail(-32603, message);
	}
}

/**
 * Default-deny CSP injected into sandboxed `ui://` HTML documents that do not
 * already declare a `Content-Security-Policy` meta tag.
 */
export const DEFAULT_MCP_APP_CSP =
	"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";

export function injectMCPAppCspMeta(html: string, csp = DEFAULT_MCP_APP_CSP): string {
	if (/http-equiv\s*=\s*["']?content-security-policy["']?/i.test(html)) {
		return html;
	}
	const metaTag = `<meta http-equiv="Content-Security-Policy" content="${csp}">`;
	if (/<head(\s[^>]*)?>/i.test(html)) {
		return html.replace(/<head(\s[^>]*)?>/i, match => `${match}${metaTag}`);
	}
	return `<!doctype html><html><head>${metaTag}</head><body>${html}</body></html>`;
}

/** Read MusePi's active theme CSS variables into a SEP-1865 `hostContext`. */
export function readMCPAppHostContext(
	surface: MCPAppSurface,
	displayMode: MCPAppDisplayMode = surface === "inline" ? "inline" : "fullscreen",
): MCPAppHostContext {
	if (typeof window === "undefined" || typeof document === "undefined") {
		return { displayMode };
	}
	const root = document.documentElement;
	const computed = window.getComputedStyle(root);
	const themeAttr = root.getAttribute("data-theme");
	const theme: "light" | "dark" =
		themeAttr === "light" || themeAttr === "dark"
			? themeAttr
			: window.matchMedia?.("(prefers-color-scheme: light)").matches
				? "light"
				: "dark";

	const vars = [
		"--color-bg",
		"--color-text",
		"--color-text-muted",
		"--color-text-faint",
		"--color-accent",
		"--color-border",
		"--color-danger",
		"--color-ok",
		"--color-warning",
		"--gui-tone-step",
	] as const;

	const variables: Record<string, string> = {};
	for (const key of vars) {
		const value = computed.getPropertyValue(key).trim();
		if (value) variables[key] = value;
	}

	return {
		theme,
		displayMode,
		...(surface === "inline" ? { containerDimensions: { maxHeight: MCP_APP_INLINE_MAX_HEIGHT_PX } } : {}),
		...(Object.keys(variables).length > 0 ? { styles: { variables } } : {}),
	};
}
