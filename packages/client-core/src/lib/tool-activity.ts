/**
 * What a running tool is doing, in the status line's words.
 *
 * Neutral by design: this is the shared vocabulary the transcript's tail
 * presence reads, not any one renderer's state enum. The desktop companion
 * maps it onto its own verbs and the thinking-orb maps it onto its own
 * states — neither enum is imported here, and this one is never fed back
 * into the other (see `apps/desktop/src/lib/agent-signals.ts`).
 *
 * Two sources, in order:
 *   1. a structured kind the caller already holds (the transcript's
 *      `ToolKind`, or an ACP agent's own `kind`) — the engine's own
 *      declaration beats any guess from a name;
 *   2. the tool's wire name, matched against the families below.
 *
 * The name table follows OpenMausBot's `server/drivers/tool-progress.ts`
 * (`CLAUDE_TOOLS` / `ACP_KINDS`), widened with MusePi's own built-ins.
 */
export type ToolActivityKind =
	| "thinking"
	| "searching"
	| "reading"
	| "writing"
	| "running-commands"
	| "browsing"
	| "using-computer"
	| "messaging"
	| "waiting"
	| "working";

/** A structured kind a caller may already know: MusePi's `ToolKind`, or an
 *  ACP tool call's own `kind`. Anything else is ignored. */
export type StructuredToolKind =
	"diff" | "search" | "image" | "edit" | "delete" | "move" | "execute" | "read" | "fetch" | "other";

const STRUCTURED: Record<string, ToolActivityKind> = {
	diff: "writing",
	edit: "writing",
	delete: "writing",
	move: "writing",
	search: "searching",
	read: "reading",
	execute: "running-commands",
	fetch: "browsing",
	image: "working",
	other: "working",
};

/**
 * Ordered families: the first match wins, so the narrower patterns come
 * before the wider ones (an `astgrep` is a search, not a read; a
 * `websearch` is a search, not browsing). Patterns match the collapsed
 * spelling (`webfetch`, `astgrep`), so one entry covers `web_fetch`,
 * `WebFetch` and `web-fetch`.
 */
const FAMILIES: ReadonlyArray<readonly [RegExp, ToolActivityKind]> = [
	// searching — content and file lookup
	[/^(?:grep|glob|ls|find|astgrep|ripgrep|rg|websearch|search)$/, "searching"],
	[/^(?:recall|knowledge|listsecrets|listbots|listagents)$/, "searching"],
	// reading
	[/^(?:read|view|cat|inspect|inspectimage|openfile)$/, "reading"],
	// writing
	[/^(?:write|edit|multiedit|notebookedit|applypatch|patch|astedit|strreplace|replace|memoryedit)$/, "writing"],
	// running-commands
	[/^(?:bash|shell|exec|command|run|runcommand|terminal|eval|bashinteractive)$/, "running-commands"],
	// browsing
	[/^(?:browser|fetch|fetchurl|webfetch|http|navigate|openurl|readpage)$/, "browsing"],
	// using-computer
	[/^(?:computer|screenshot|screencapture|mouse|keyboard|click|type|keypress|press|scroll)$/, "using-computer"],
	// messaging
	[
		/^(?:message|messageperson|sendmessage|chat|reply|notifyuser|posttoroom|posttogroup|messagebot|askbot)$/,
		"messaging",
	],
	// waiting on the person
	[/^(?:ask|askuser|askuserquestion|approval|requestsecret|requestapproval|todo)$/, "waiting"],
];

const MCP_PREFIX = /^mcp__[^_]+(?:_[^_]+)*?__/;

/** Strip a `mcp__<server>__` prefix so a connector's tool classifies by its
 *  own name (`mcp__files__read` reads). */
function bareName(toolName: string): string {
	return toolName.replace(MCP_PREFIX, "");
}

/**
 * Compare in one spelling: `WebFetch` and `web_fetch` are the same family, so
 * both spellings collapse to `webfetch` before matching.
 */
function normalized(toolName: string): string {
	return bareName(toolName)
		.trim()
		.toLowerCase()
		.replace(/[_\-\s]+/g, "");
}

/**
 * Classify a tool call. `kind` is a structured kind the caller already has
 * (the transcript's `ToolKind`, an ACP call's `kind`); when present it wins
 * over the name. Unknown, empty and missing names classify as `working` —
 * the tail presence then says "正在处理" rather than guessing.
 */
export function toolActivityKind(
	toolName: string | null | undefined,
	kind?: StructuredToolKind | string | null,
): ToolActivityKind {
	if (typeof kind === "string" && kind in STRUCTURED) return STRUCTURED[kind]!;
	const name = normalized(toolName ?? "");
	if (!name) return "working";
	for (const [pattern, activity] of FAMILIES) {
		if (pattern.test(name)) return activity;
	}
	return "working";
}

/** Lightweight view of an active `run_code` nested sub-call for live status piercing. */
export interface LiveSubCallSignal {
	name: string;
	running?: boolean;
	args?: unknown;
}

/** Extract `run_code` sub-calls from explicit input or streaming `partialResult.details.subCalls`. */
export function extractLiveRunCodeSubCalls(
	partialResult: unknown,
	explicitSubCalls?: readonly LiveSubCallSignal[],
): LiveSubCallSignal[] {
	const raw =
		Array.isArray(explicitSubCalls) && explicitSubCalls.length > 0
			? explicitSubCalls
			: (() => {
					if (!partialResult || typeof partialResult !== "object") return undefined;
					const details = (partialResult as { details?: unknown }).details;
					if (!details || typeof details !== "object") return undefined;
					const subCalls = (details as { subCalls?: unknown }).subCalls;
					return Array.isArray(subCalls) ? subCalls : undefined;
				})();
	if (!raw) return [];
	const out: LiveSubCallSignal[] = [];
	for (const item of raw) {
		if (!item || typeof item !== "object") continue;
		const rec = item as { name?: unknown; running?: unknown; args?: unknown };
		if (typeof rec.name !== "string" || !rec.name.trim()) continue;
		out.push({
			name: rec.name.trim(),
			running: rec.running === true,
			...(rec.args !== undefined ? { args: rec.args } : {}),
		});
	}
	return out;
}

/** Extract non-control `run_code` status events from streaming `partialResult.details.statusEvents`. */
export function extractLiveRunCodeStatusEvents(partialResult: unknown): LiveSubCallSignal[] {
	if (!partialResult || typeof partialResult !== "object") return [];
	const details = (partialResult as { details?: unknown }).details;
	if (!details || typeof details !== "object") return [];
	const events = (details as { statusEvents?: unknown }).statusEvents;
	if (!Array.isArray(events)) return [];
	const out: LiveSubCallSignal[] = [];
	for (const item of events) {
		if (!item || typeof item !== "object") continue;
		const rec = item as { tool?: unknown; op?: unknown; status?: unknown };
		const rawName =
			typeof rec.tool === "string" && rec.tool.trim()
				? rec.tool.trim()
				: typeof rec.op === "string" && rec.op.trim()
					? rec.op.trim()
					: "";
		if (!rawName || rawName === "__subcall__" || rawName === "timeout-pause" || rawName === "timeout-resume") {
			continue;
		}
		out.push({
			name: rawName,
			running: rec.status === "running",
		});
	}
	return out;
}

/**
 * When `toolName` is `run_code` with streaming `subCalls` or `statusEvents`,
 * return the latest running inner tool call (falling back to the latest entry)
 * so islands, orbs, and live presence lines name the actual step instead of
 * generic code execution.
 */
export function resolveActiveRunCodeSubCall(
	toolName: string | null | undefined,
	partialResult: unknown,
	explicitSubCalls?: readonly LiveSubCallSignal[],
): LiveSubCallSignal | null {
	if (normalized(toolName ?? "") !== "runcode") return null;
	const subs = extractLiveRunCodeSubCalls(partialResult, explicitSubCalls);
	const statusCalls = extractLiveRunCodeStatusEvents(partialResult);
	const all = [...subs, ...statusCalls];
	if (all.length === 0) return null;
	for (let i = statusCalls.length - 1; i >= 0; i--) {
		if (statusCalls[i]!.running) return statusCalls[i]!;
	}
	for (let i = subs.length - 1; i >= 0; i--) {
		if (subs[i]!.running) return subs[i]!;
	}
	return all[all.length - 1] ?? null;
}
