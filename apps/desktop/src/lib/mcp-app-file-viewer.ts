/**
 * Adapt MCP Apps declaring `type: "file"` entrypoints into desktop `FileViewer`
 * entries so opening a matching file extension in the file pane renders the
 * app's `ui://` HTML (declining cleanly on RPC error so the next viewer runs).
 */
import { type FileViewer, registerFileViewer, VIEWER_PRIORITY } from "./file-viewers";
import {
	extractMcpAppHtml,
	listMcpApps,
	type McpAppDescriptor,
	type McpAppsRpc,
	matchMcpAppsForFile,
	readMcpAppResource,
} from "./mcp-apps-client";

export interface McpAppFileViewerOptions {
	readonly sessionId?: string;
	readonly cwd?: string;
	/** Priority in the viewer table; defaults to `override` so custom viewers beat plain text. */
	readonly priority?: number;
}

/** Build one `FileViewer` backed by a `file`-entrypoint MCP App descriptor. */
function createMcpAppFileViewer(
	app: McpAppDescriptor,
	rpc: McpAppsRpc,
	options: McpAppFileViewerOptions = {},
): FileViewer | undefined {
	const resourceUri = app.ui?.resourceUri;
	if (!resourceUri) return undefined;
	const hasFileEntrypoint = app.ui?.entrypoints?.some(ep => ep.type === "file" && (ep.extensions?.length ?? 0) > 0);
	if (!hasFileEntrypoint) return undefined;

	return {
		id: `mcp-app:${app.serverName}/${app.toolName}`,
		priority: options.priority ?? VIEWER_PRIORITY.override,
		matches(input) {
			return matchMcpAppsForFile([app], input.path || input.name).length > 0;
		},
		async render(input) {
			try {
				const res = await readMcpAppResource(rpc, {
					serverName: app.serverName,
					uri: resourceUri,
					sessionId: options.sessionId,
					cwd: options.cwd,
				});
				const html = extractMcpAppHtml(res.contents);
				if (html === undefined) return undefined;
				const epLabel = app.ui?.entrypoints?.find(ep => ep.type === "file")?.label;
				return {
					kind: "mcp-app",
					html,
					serverName: app.serverName,
					toolName: app.toolName,
					title: epLabel || app.toolName,
					filePath: input.path,
					fileName: input.name,
				};
			} catch {
				return undefined;
			}
		},
	};
}

/**
 * Discover all live `file`-entrypoint MCP Apps and register them into the
 * desktop `file-viewers` registry. Returns a disposer that removes them.
 */
export async function syncMcpAppFileViewers(
	rpc: McpAppsRpc,
	options: McpAppFileViewerOptions = {},
): Promise<() => void> {
	const { apps } = await listMcpApps(rpc, { sessionId: options.sessionId, cwd: options.cwd });
	const disposers: Array<() => void> = [];
	for (const app of apps) {
		const viewer = createMcpAppFileViewer(app, rpc, options);
		if (viewer) {
			disposers.push(registerFileViewer(viewer));
		}
	}
	return () => {
		for (const dispose of disposers) {
			dispose();
		}
	};
}
