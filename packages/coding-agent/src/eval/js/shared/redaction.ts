/**
 * Pure output redaction helpers shared between L1 `eval/js/tool-bridge.ts`
 * and L3 `tools/run-code-output.ts`.
 */

/** Collapse long inline base64 image payloads so output/preview logs stay bounded. */
export function redactInlineBase64(text: string): string {
	if (text.length < 140) return text;
	return text
		.replace(/("data"\s*:\s*")[A-Za-z0-9+/=]{120,}("?)/g, "$1[base64 omitted]$2")
		.replace(/(data:image\/[a-zA-Z0-9.+-]+;base64,)[A-Za-z0-9+/=]{120,}/g, "$1[base64 omitted]");
}
