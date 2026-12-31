import { MCPManager } from "../mcp/manager";
import type { InternalResource, InternalUrl, ProtocolHandler } from "./types";

function escapeRegex(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function getUriTemplateMatchScore(
	uri: string,
	uriTemplate: string,
): { literalChars: number; expressionCount: number } | undefined {
	const expressionPattern = /\{[^}]+\}/g;
	const literalSegments = uriTemplate.split(expressionPattern);
	const expressionCount = (uriTemplate.match(expressionPattern) ?? []).length;
	const pattern = literalSegments.map(escapeRegex).join("(.*?)");
	const regex = new RegExp(`^${pattern}$`);
	if (!regex.test(uri)) return undefined;
	const literalChars = literalSegments.reduce((total, segment) => total + segment.length, 0);
	return { literalChars, expressionCount };
}

function extractResourceUri(url: InternalUrl): string {
	const scheme = url.protocol.replace(/:$/, "").toLowerCase();
	if (scheme !== "mcp") {
		// Server-advertised native URI (hierarchical or opaque). Preserve the
		// input byte-for-byte: `resolveTargetServer` matches by exact string
		// equality, so e.g. `catalog://root/` must keep its trailing slash.
		return url.rawHref ?? url.href;
	}
	// Legacy `mcp://<resource-uri>` wrapper: reconstruct the wrapped URI and
	// elide a bare trailing `/` that URL parsing adds to host-only forms.
	const host = url.rawHost || url.hostname;
	const rawPathname = url.rawPathname ?? url.pathname;
	const hasPath = rawPathname && rawPathname !== "/";
	const uri = `${host}${hasPath ? rawPathname : ""}${url.search}${url.hash}`.trim();
	if (!uri) {
		throw new Error("mcp:// URL requires a resource URI: mcp://<resource-uri>");
	}
	return uri;
}

function resolveTargetServer(mcpManager: MCPManager, uri: string): string | undefined {
	const servers = mcpManager.getConnectedServers();
	for (const name of servers) {
		const serverResources = mcpManager.getServerResources(name);
		if (serverResources?.resources.some(r => r.uri === uri)) {
			return name;
		}
	}

	let bestTemplateMatch:
		| {
				serverName: string;
				literalChars: number;
				expressionCount: number;
				serverIndex: number;
				templateIndex: number;
		  }
		| undefined;

	for (const [serverIndex, name] of servers.entries()) {
		const serverResources = mcpManager.getServerResources(name);
		if (!serverResources) continue;

		for (const [templateIndex, template] of serverResources.templates.entries()) {
			const match = getUriTemplateMatchScore(uri, template.uriTemplate);
			if (!match) continue;

			const isBetterMatch =
				!bestTemplateMatch ||
				match.literalChars > bestTemplateMatch.literalChars ||
				(match.literalChars === bestTemplateMatch.literalChars &&
					(match.expressionCount < bestTemplateMatch.expressionCount ||
						(match.expressionCount === bestTemplateMatch.expressionCount &&
							(serverIndex < bestTemplateMatch.serverIndex ||
								(serverIndex === bestTemplateMatch.serverIndex &&
									templateIndex < bestTemplateMatch.templateIndex)))));

			if (isBetterMatch) {
				bestTemplateMatch = {
					serverName: name,
					literalChars: match.literalChars,
					expressionCount: match.expressionCount,
					serverIndex,
					templateIndex,
				};
			}
		}
	}

	return bestTemplateMatch?.serverName;
}

function formatAvailableResources(mcpManager: MCPManager): string {
	const available = mcpManager
		.getConnectedServers()
		.flatMap(name => {
			const serverResources = mcpManager.getServerResources(name);
			if (!serverResources) return [];
			const concrete = serverResources.resources.map(r => `  ${r.uri} (${name})`);
			const templates = serverResources.templates.map(t => `  ${t.uriTemplate} (${name}, template)`);
			return [...concrete, ...templates];
		})
		.join("\n");
	return available || "  (none)";
}

export interface ResolvedMcpResource {
	serverName: string;
	uri: string;
	content: string;
}

type McpResourceOutcome =
	{ kind: "not_found" } | { kind: "empty"; serverName: string } | { kind: "ok"; resource: ResolvedMcpResource };

async function resolveMcpResourceOutcome(
	mcpManager: MCPManager,
	uri: string,
	options?: { allowedServers?: ReadonlySet<string> },
): Promise<McpResourceOutcome> {
	const allowed = options?.allowedServers;
	const matchServer = (): string | undefined => {
		const candidate = resolveTargetServer(mcpManager, uri);
		if (!candidate) return undefined;
		if (allowed && !allowed.has(candidate)) return undefined;
		return candidate;
	};
	let targetServer = matchServer();
	if (!targetServer) {
		const servers = mcpManager.getConnectedServers().filter(name => !allowed || allowed.has(name));
		await Promise.allSettled(servers.map(name => mcpManager.ensureServerResources(name)));
		targetServer = matchServer();
	}
	if (!targetServer) return { kind: "not_found" };

	const result = await mcpManager.readServerResource(targetServer, uri);
	if (!result) return { kind: "empty", serverName: targetServer };

	const textParts: string[] = [];
	for (const item of result.contents) {
		if (item.text !== undefined && item.text !== null) {
			textParts.push(item.text);
		} else if (item.blob) {
			textParts.push(`[Binary content: ${item.mimeType ?? "unknown"}, base64 length ${item.blob.length}]`);
		}
	}
	return {
		kind: "ok",
		resource: {
			serverName: targetServer,
			uri,
			content: textParts.length > 0 ? textParts.join("\n---\n") : "(empty resource)",
		},
	};
}

/**
 * Resolve a resource URI against the supplied MCPManager, optionally scoped
 * to a session's active connector allowlist (`allowedServers`). Shared by
 * `McpProtocolHandler` and `@mcp://` prompt mention auto-injection so both
 * paths enforce identical lookup and allowlist rules.
 */
export async function resolveMcpResourceContent(
	mcpManager: MCPManager,
	uri: string,
	options?: { allowedServers?: ReadonlySet<string> },
): Promise<ResolvedMcpResource | null> {
	const outcome = await resolveMcpResourceOutcome(mcpManager, uri, options);
	return outcome.kind === "ok" ? outcome.resource : null;
}

/**
 * Protocol handler for MCP resources.
 *
 * URL forms:
 * - mcp://<resource-uri> (e.g. mcp://test://notes, mcp://ibkr://portfolio/positions)
 * - A resource's native URI when its scheme has no MusePi handler (e.g. ags://capabilities/current-host)
 */
export class McpProtocolHandler implements ProtocolHandler {
	readonly scheme = "mcp";
	readonly immutable = true;

	async resolve(url: InternalUrl): Promise<InternalResource> {
		const mcpManager = MCPManager.instance();
		if (!mcpManager) {
			throw new Error("No MCP manager available. MCP servers may not be configured.");
		}

		const uri = extractResourceUri(url);
		let outcome: McpResourceOutcome;
		try {
			outcome = await resolveMcpResourceOutcome(mcpManager, uri);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			throw new Error(`MCP resource read error: ${message}`);
		}
		if (outcome.kind === "empty") {
			throw new Error(`Server "${outcome.serverName}" returned no content for "${uri}".`);
		}
		if (outcome.kind === "not_found") {
			throw new Error(
				`No MCP server has resource "${uri}".\n\nAvailable resources:\n${formatAvailableResources(mcpManager)}`,
			);
		}

		const resolved = outcome.resource;
		return {
			url: url.href,
			content: resolved.content,
			contentType: "text/plain",
			size: Buffer.byteLength(resolved.content, "utf-8"),
			notes: [`MCP server: ${resolved.serverName}`],
		};
	}
}
