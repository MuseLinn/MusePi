/**
 * Pure prompt-truncation helper shared by approval prompts and task descriptions.
 */

export const DEFAULT_PROMPT_TRUNCATE_CHARS = 2000;

export function truncateForPrompt(value: string, maxChars = DEFAULT_PROMPT_TRUNCATE_CHARS): string {
	if (value.length <= maxChars) return value;
	const omitted = value.length - maxChars;
	return `${value.slice(0, maxChars)}[…${omitted}ch elided…]`;
}
