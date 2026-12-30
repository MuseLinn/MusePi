/**
 * HTML extraction for `mcp.apps.readResource` contents.
 *
 * Prefers `text/html;profile=mcp-app`, then any `text/html`, then the first
 * text item. Shared by the mobile inline host; desktop keeps its own adapter.
 */

export interface McpAppResourceContent {
	readonly uri?: string;
	readonly mimeType?: string;
	readonly text?: string;
	readonly blob?: string;
}

export function extractMcpAppHtml(contents: readonly McpAppResourceContent[]): string | undefined {
	const withText = contents.filter(item => typeof item.text === "string");
	const preferred = withText.find(item => item.mimeType?.toLowerCase().includes("profile=mcp-app"));
	if (preferred?.text !== undefined) return preferred.text;
	const html = withText.find(item => item.mimeType?.toLowerCase().includes("text/html"));
	if (html?.text !== undefined) return html.text;
	return withText[0]?.text;
}
