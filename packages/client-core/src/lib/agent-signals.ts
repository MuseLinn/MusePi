/**
 * AgentSignals — the upstream presence contract for every agent renderer.
 *
 * The facts arrive in three layers:
 *   1. session   what the daemon/session is doing (phase, activity, attention,
 *                subagents, context, goal)
 *   2. outcome   the one-shot result of a turn
 *   3. interaction/persona  UI gestures and relationship signals
 *
 * Renderers project this contract into their own vocabularies:
 *   - CompanionState (the built-in vector companion)
 *   - AoraState (the Aora character engine)
 *   - OrbState (ThinkingOrb)
 * Never feed one renderer's state enum into another.
 */
import { resolveActiveRunCodeSubCall, toolActivityKind } from "@musepi/client-core/src/lib/tool-activity";
import { entryStartMs, type SessionEntry } from "@musepi/pi-wire";
import type { OrbState } from "../vendor/thinking-orbs";

export type AgentPhase =
	"starting" | "idle" | "thinking" | "streaming" | "tool" | "awaiting-user" | "done" | "error" | "paused" | "closing";

/** The verbs Aora's adapter vocabulary already speaks. */
export type AgentActivityVerb =
	| "thinking"
	| "searching"
	| "browsing"
	| "reading"
	| "connecting"
	| "writing"
	| "coding"
	| "running-commands"
	| "using-computer"
	| "working"
	| "generating"
	| "messaging"
	| "waiting"
	| "sending"
	| "uploading"
	| "dictating";

export type AgentOutcomeKind = "success" | "failure" | "cancelled" | "refused";

export interface AgentOutcome {
	kind: AgentOutcomeKind;
	at: number;
	summary?: string;
}

export type AgentPresence = "visible" | "hidden" | "waking" | "closing" | "starting";

export type AgentInteraction = "hover" | "drag" | "poke" | "praise" | "deny" | "play" | "bounce" | "hum" | "listening";

export type AgentPersonaMood =
	| "happy"
	| "excited"
	| "laughing"
	| "playful"
	| "proud"
	| "shy"
	| "sad"
	| "angry"
	| "suspicious"
	| "surprised"
	| "scared"
	| "bored";

export interface AgentSubagentCounts {
	running: number;
	parked: number;
	completed: number;
	failed: number;
}

export interface AgentContextFacts {
	tokens: number | null;
	window: number | null;
	percent: number | null;
	compacting?: boolean;
}

export interface AgentGoalFacts {
	enabled: boolean;
	status?: string;
	done: number;
	total: number;
}

/**
 * The full contract. Legacy compact fields stay optional so older call sites
 * (and the pet window's partial IPC pushes) keep working unchanged.
 */
export interface AgentSignals {
	// ── legacy compact facts ──────────────────────────────────────────────
	dragging?: boolean;
	spawning?: boolean;
	toolFailed?: boolean;
	ambiguous?: boolean;
	working?: boolean;
	streaming?: boolean;
	unread?: number;
	approvals?: number;
	awaitingInput?: boolean;
	sending?: boolean;
	receiving?: boolean;
	idleMs?: number;
	justFinished?: boolean;

	// ── richer session facts ─────────────────────────────────────────────
	phase?: AgentPhase;
	activity?: AgentActivityVerb;
	toolName?: string | null;
	startedAt?: number;
	outcome?: AgentOutcome | null;
	questions?: number;
	queue?: number;
	subagents?: AgentSubagentCounts;
	context?: AgentContextFacts;
	goal?: AgentGoalFacts | null;
	historyLoading?: boolean;

	// ── presence / interaction / persona ─────────────────────────────────
	presence?: AgentPresence;
	interaction?: AgentInteraction | null;
	personaMood?: AgentPersonaMood | null;
	visible?: boolean;
	focused?: boolean;
	now?: number;
}

export const DROWSY_AFTER_MS = 90_000;
export const SLEEPING_AFTER_MS = 5 * 60_000;
export const BORED_AFTER_MS = 30_000;

/** Map a tool name to the closest Aora activity verb.
 *
 *  The common families live in the shared classifier (`toolActivityKind`),
 *  which the transcript's tail presence also reads. This adapter keeps only
 *  the three verbs that exist in the companion's vocabulary and nowhere
 *  else — uploading, dictating, connecting — and delegates the rest, so the
 *  two surfaces can never disagree about what "reading" means. */
export function activityVerbForTool(toolName: string | null | undefined): AgentActivityVerb {
	const name = (toolName ?? "").trim().toLowerCase();
	if (!name) return "working";
	if (name.includes("upload") || name.includes("attach")) return "uploading";
	if (name.includes("tts") || name.includes("voice") || name.includes("dictat") || name.includes("speech"))
		return "dictating";
	if (name.includes("connect") || name.includes("oauth") || name.includes("auth")) return "connecting";
	return toolActivityKind(name) as AgentActivityVerb;
}

/**
 * The subset of a GUI session snapshot the adapter needs. Structural on
 * purpose: `session-store.ts` can pass `GuiSessionState` without importing
 * this module (and without a cycle).
 */
export interface AgentSignalSource {
	working?: boolean;
	streaming?: boolean;
	activeTools?: ReadonlyMap<string, { toolName: string; partialResult?: unknown; startedAt?: number }>;
	approvals?: readonly unknown[];
	agents?: readonly { status?: string; kind?: string }[];
	state?: {
		paused?: boolean;
		pausedAt?: number | null;
		queuedMessageCount?: number;
		contextUsage?: { tokens: number | null; contextWindow: number | null; percent: number | null } | null;
		goalMode?: { enabled: boolean; objective?: string; status?: string } | null;
		todo?: readonly { name: string; done: number; total: number }[];
	} | null;
	entries?: readonly SessionEntry[];
	historyLoading?: boolean;
}

export interface AgentSignalExtras {
	now?: number;
	unread?: number;
	questions?: number;
	presence?: AgentPresence;
	visible?: boolean;
	focused?: boolean;
	interaction?: AgentInteraction | null;
	personaMood?: AgentPersonaMood | null;
	outcome?: AgentOutcome | null;
	justFinished?: boolean;
	sending?: boolean;
	receiving?: boolean;
	toolFailed?: boolean;
	ambiguous?: boolean;
	awaitingInput?: boolean;
}

/**
 * Project a GUI session snapshot into the shared contract. Only facts the
 * snapshot owns are derived; transient one-shots (sending/receiving/outcome/
 * interaction) come from the caller through `extras`.
 */
export function agentSignalsFromSnapshot(
	snap: AgentSignalSource | null | undefined,
	extras: AgentSignalExtras = {},
): AgentSignals {
	if (!snap) {
		return { ...extras, phase: extras.presence === "starting" ? "starting" : "idle", idleMs: 0 };
	}

	const tools = [...(snap.activeTools?.values() ?? [])];
	const lastTool = tools[tools.length - 1];
	const effectiveToolName = lastTool
		? (resolveActiveRunCodeSubCall(lastTool.toolName, lastTool.partialResult)?.name ?? lastTool.toolName)
		: null;
	const approvals = snap.approvals?.length ?? 0;
	const questions = extras.questions ?? 0;
	const paused = snap.state?.paused === true;
	const phase: AgentPhase = paused
		? "paused"
		: approvals > 0 || questions > 0 || extras.awaitingInput === true
			? "awaiting-user"
			: snap.streaming
				? "streaming"
				: tools.length > 0
					? "tool"
					: snap.working
						? "thinking"
						: "idle";

	const subs = (snap.agents ?? []).filter(agent => agent.kind !== "main");
	const subagents: AgentSubagentCounts = {
		running: subs.filter(agent => agent.status === "running").length,
		parked: subs.filter(agent => agent.status === "parked").length,
		completed: subs.filter(agent => agent.status === "idle").length,
		failed: subs.filter(agent => agent.status === "aborted").length,
	};

	const todo = snap.state?.todo ?? [];
	const done = todo.reduce((sum, item) => sum + item.done, 0);
	const total = todo.reduce((sum, item) => sum + item.total, 0);
	const goalMode = snap.state?.goalMode;
	const goal: AgentGoalFacts | null = goalMode
		? { enabled: goalMode.enabled, status: goalMode.status, done, total }
		: todo.length > 0
			? { enabled: false, done, total }
			: null;

	const context = snap.state?.contextUsage;
	let lastAt = 0;
	if (lastTool?.startedAt) lastAt = Math.max(lastAt, lastTool.startedAt);
	if (typeof snap.state?.pausedAt === "number") lastAt = Math.max(lastAt, snap.state.pausedAt);
	const entries = snap.entries ?? [];
	for (let i = entries.length - 1; i >= 0; i--) {
		try {
			const at = entryStartMs(entries[i]!);
			if (Number.isFinite(at)) {
				lastAt = Math.max(lastAt, at);
				break;
			}
		} catch {
			// malformed journal row: skip the timestamp, keep the facts
		}
	}
	const idleMs = extras.now && lastAt > 0 ? Math.max(0, extras.now - lastAt) : undefined;

	return {
		...extras,
		phase,
		activity: effectiveToolName ? activityVerbForTool(effectiveToolName) : undefined,
		toolName: effectiveToolName,
		startedAt: lastTool?.startedAt,
		approvals,
		questions: extras.questions ?? 0,
		unread: extras.unread ?? 0,
		queue: snap.state?.queuedMessageCount ?? 0,
		subagents,
		context: context
			? {
					tokens: context.tokens,
					window: context.contextWindow,
					percent: context.percent,
				}
			: undefined,
		goal,
		historyLoading: snap.historyLoading === true,
		idleMs,
		working: snap.working === true,
		streaming: snap.streaming === true,
		awaitingInput: extras.awaitingInput === true,
		justFinished: extras.justFinished,
	};
}

/**
 * Project the daemon's public presence contract onto the shared signals.
 *
 * The bot lane's rows hold a `SessionPresence`, not a full GUI snapshot: it is
 * the only live state the daemon sends for a bot whose session this window does
 * not stream. The richer avatar presets (Aora) answer from `AgentSignals`, so
 * without this bridge they would fall back to the seven-state orb vocabulary and
 * a bot parked on an approval would look exactly like one that is merely busy.
 *
 * Only the presence's own facts are projected — the phase, the active tool name
 * and the two attention counts. Anything a snapshot would add (transcript,
 * subagents, context, queue) is genuinely unknown here, and inventing a default
 * would make the face claim something the daemon never said.
 */
export function agentSignalsFromPresence(
	presence:
		| {
				phase?: string;
				working?: boolean;
				paused?: boolean;
				activeTool?: string | null;
				pendingApprovals?: number;
				pendingQuestions?: number;
		  }
		| null
		| undefined,
	extras: AgentSignalExtras = {},
): AgentSignals {
	if (!presence) return { ...extras, phase: "idle", idleMs: 0 };
	const approvals = presence.pendingApprovals ?? 0;
	const questions = presence.pendingQuestions ?? 0;
	const tool = presence.activeTool ?? null;
	// The daemon's phase name and this module's are the same words for the same
	// states; the cast is the contract, not a guess.
	const phase = (presence.phase ?? "idle") as AgentPhase;
	return {
		...extras,
		phase,
		activity: tool ? activityVerbForTool(tool) : undefined,
		toolName: tool,
		approvals,
		questions: extras.questions ?? questions,
		awaitingInput: presence.paused === true || questions > 0,
		working: presence.working === true,
		streaming: phase === "streaming",
	};
}

/**
 * The compact orb/companion vocabulary (`ThinkingOrb` and the built-in
 * companion both draw from it). One projection for every avatar host.
 *
 * Before this existed each call site improvised: the chat island asked a
 * three-flag helper about `working`/`streaming`/approvals and therefore never
 * drew `searching`/`solving`/`shaping`, the subagent panel had a second
 * hand-written switch, and the bot lane a third. Tool kind is the fact that
 * split them, and `AgentSignals.activity` already carries it.
 */
export function orbStateFromSignals(signals: AgentSignals = {}): OrbState {
	if (signals.approvals || signals.phase === "awaiting-user" || signals.awaitingInput) return "waiting";
	if (signals.toolFailed || signals.phase === "error") return "solving";
	if (signals.phase === "paused") return "waiting";
	if (signals.streaming || signals.phase === "streaming") return "composing";
	if (signals.working || signals.phase === "tool") {
		switch (signals.activity) {
			case "searching":
			case "browsing":
			case "reading":
				return "searching";
			case "writing":
			case "coding":
			case "generating":
				return "composing";
			case "waiting":
				return "waiting";
			default:
				// "working" is the generic verb: a tool is running, but nothing
				// about it says search or write, so it keeps the working orbit
				// instead of inventing one.
				return "working";
		}
	}
	if (signals.phase === "thinking") return "solving";
	if (signals.goal?.enabled && signals.goal.total > 0 && signals.goal.done >= signals.goal.total) return "shaping";
	return "listening";
}
