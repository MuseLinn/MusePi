/**
 * External coding-agent session source supported by MusePi imports.
 *
 * The ids live in one list so the runtime catalogue and the client icon table
 * agree without client packages reaching into `@musepi/pi-coding-agent`.
 */
export const FOREIGN_SESSION_SOURCE_IDS = [
	"omp",
	"pi",
	"opencode",
	"grok",
	"kimicode",
	"workbuddy",
	"codebuddy",
	"dsh",
	"deepseek",
	"claude",
	"codex",
] as const;

/** External coding-agent session source supported by MusePi imports. */
export type ForeignSessionSource = (typeof FOREIGN_SESSION_SOURCE_IDS)[number];
