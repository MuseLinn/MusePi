/**
 * Glow overlay trigger: a computer run lights the OS glow only after it
 * performs real input. Read-only inspection (windows/screenshots/AX reads)
 * never emits input events and must stay visually quiet.
 */
export interface ComputerGlowToolState {
	toolName: string;
	partialResult?: unknown;
}

export function hasComputerGlowActivity(tools: readonly ComputerGlowToolState[]): boolean {
	for (const tool of tools) {
		if (tool.toolName !== "computer") continue;
		if (typeof tool.partialResult !== "object" || tool.partialResult === null) continue;
		const details = (tool.partialResult as { details?: unknown }).details;
		if (typeof details !== "object" || details === null) continue;
		const record = details as { readOnly?: unknown; inputEvents?: unknown };
		if (record.readOnly === true) continue;
		if (!Array.isArray(record.inputEvents) || record.inputEvents.length === 0) continue;
		if (record.inputEvents.some(event => typeof event === "object" && event !== null)) return true;
	}
	return false;
}
