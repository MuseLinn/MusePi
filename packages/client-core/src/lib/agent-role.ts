/**
 * The role a session's agent sits in, as the GUI needs it.
 *
 * The daemon owns the fact: every `session.list` row carries `agentRole`
 * (`{ id, name? }`), derived from the transcript's own identity — a main
 * workbench session is the `coder`, a task subagent keeps its definition name,
 * an advisor transcript is the `advisor`, and a bot session is the `bot` with
 * its name resolved daemon-side at listing time. `id` is the contract (it
 * becomes the `data-agent-role` hook); the readable name is localized here, so
 * the two never collapse into one string.
 *
 * The card and the agent tab read it through {@link useAgentRole} with a
 * synchronous fallback: the workbench's own `coder`, or `advisor` when the app
 * already opened a read-only advisor transcript. A failed or unknown read
 * keeps that fallback instead of blanking the identity, and a facet the daemon
 * may add later still renders — an id without a localized name falls back to
 * its own name/id.
 *
 * The role also decides the transcript's LANE ({@link toolLaneOf}), which is
 * the one place the desktop maps a role to how much of a conversation's work is
 * shown.
 */

import type { RpcClient } from "@musepi/client-core";
import { t } from "@musepi/client-core";
import type { ToolLane } from "@musepi/client-core/src/components/transcript/tool-activity-policy";
import { useEffect, useState } from "react";

export interface AgentRole {
	/** Stable role id (never a display string). */
	id: string;
	/** The lane's own agent name (`session_init.agent` for a subagent, the bot
	 *  name for a bot), when the row has one. */
	name?: string;
	/** The bot's id, when this row is a bot. The address a surface needs to act
	 *  on the bot — a name identifies it on screen, an id addresses it. */
	ownerId?: string;
	/** True on a group-lane role whose room is a two-bot direct message: the
	 *  bot-lane header tab strip hides those sessions (W447). */
	dm?: boolean;
}

/** The workbench lane's agent; also the fallback for a session with no role. */
export const DEFAULT_AGENT_ROLE: AgentRole = { id: "coder" };

/** A read-only advisor transcript, known before any read lands. */
export const ADVISOR_AGENT_ROLE: AgentRole = { id: "advisor" };

/** Readable name for the lane a role runs in. Short by design — it rides
 *  beside the live state in the island as a tag. Known ids are localized; a
 *  subagent lane reads as its lane (its definition name is the agent's NAME,
 *  see {@link agentDisplayName}); anything else falls back to the name/id the
 *  daemon sent so a future lane still renders. */
export function agentRoleLabel(role: AgentRole): string {
	switch (role.id) {
		case "coder":
			return t("general.agentRoleCoder");
		case "advisor":
			return t("general.agentRoleAdvisor");
		case "subagent":
			return t("general.agentRoleSubagent");
		case "bot":
			return t("general.agentRoleBot");
		case "group":
			return t("agents.groupsTitle");
		default:
			return role.name ?? role.id;
	}
}

/** The agent's own name in this conversation: the assistant for the workbench
 *  lane, the definition name for a subagent, the advisor's label for an
 *  advisor transcript, the bot's own name for a bot lane, and whatever name a
 *  future lane sends. */
export function agentDisplayName(role: AgentRole): string {
	switch (role.id) {
		case "subagent":
			return role.name ?? t("general.agentRoleSubagent");
		case "advisor":
			return t("general.agentRoleAdvisor");
		case "bot":
			return role.name ?? t("general.agentRoleBot");
		case "group":
			// The room's own name is its display name; the lane label above says
			// "Groups", which would repeat itself beside it.
			return role.name ?? t("agents.groupsTitle");
		default:
			return role.name ?? t("general.assistant");
	}
}

/**
 * The lane a role's transcript renders in.
 *
 * The transcript hides tool activity per lane, and only the daemon's role row
 * knows which lane a session is; this is the one place that maps the two, so a
 * host picks the lane with a function call instead of an inline comparison.
 * Every role but `bot` reads as the workbench: a subagent and an advisor are
 * the coding lane's own children, and a role the daemon adds later starts on
 * the workbench's behaviour rather than on the bot's hidden one.
 */
export function toolLaneOf(role: AgentRole): ToolLane {
	// A room's transcript reads like a bot's: several identities talking, with
	// their tool work folded away. Only the workbench lane shows tool cards.
	return role.id === "bot" || role.id === "group" ? "bot" : "workbench";
}

/** Validate one `agentRole` payload from a session row.
 *
 *  `ownerId` is part of the contract, not decoration: a bot session's right
 *  pane, its first-run intro and its private-chat chip all key on the BOT ID.
 *  Dropping it here left every bot chat reading as a nameless lane with a
 *  generic workbench inspector — the identity was published and discarded. */
function readAgentRole(value: unknown): AgentRole | null {
	if (!value || typeof value !== "object") return null;
	const { id, name, ownerId, dm } = value as { id?: unknown; name?: unknown; ownerId?: unknown; dm?: unknown };
	if (typeof id !== "string" || !id) return null;
	return {
		id,
		...(typeof name === "string" && name ? { name } : {}),
		...(typeof ownerId === "string" && ownerId ? { ownerId } : {}),
		...(dm === true ? { dm: true } : {}),
	};
}

/**
 * Synchronous role seeds, keyed by session id.
 *
 * A surface that opens a bot conversation already knows the lane before the
 * daemon's `session.list` row can answer (the bot id is in hand at
 * `session.create` time). Seeding that one fact — exact session id, short
 * TTL — lets the first frame render the bot lane instead of flashing the
 * workbench (`coder`) chrome: default bubble layout, visible thinking,
 * compaction marks, the Canvas switcher, the session-info toggle and the
 * tool cards all key off this role. The row still wins when it lands; an
 * unseeded or expired seed falls back exactly as before. Ordinary workbench
 * sessions are never seeded, so their coder fallback is correct by
 * construction, and a seed can only match the session it was minted for.
 */
const ROLE_SEED_TTL_MS = 30_000;
const roleSeeds = new Map<string, { role: AgentRole; seededAt: number }>();

/** Seed the role one session will read before its row lands. */
export function seedAgentRole(sessionId: string, role: AgentRole): void {
	const now = Date.now();
	for (const [id, seed] of roleSeeds) {
		if (now - seed.seededAt > ROLE_SEED_TTL_MS) roleSeeds.delete(id);
	}
	roleSeeds.set(sessionId, { role, seededAt: now });
}

/** The fresh seed for `sessionId`, if any (expired seeds are dropped). */
export function peekAgentRoleSeed(sessionId: string | null | undefined): AgentRole | undefined {
	if (!sessionId) return undefined;
	const seed = roleSeeds.get(sessionId);
	if (!seed) return undefined;
	if (Date.now() - seed.seededAt > ROLE_SEED_TTL_MS) {
		roleSeeds.delete(sessionId);
		return undefined;
	}
	return seed.role;
}

/**
 * Roles the daemon row itself resolved, remembered for the process
 * lifetime (#W407). A session's role is derived from its transcript
 * identity at creation and never changes for that session id, so a
 * row-landed role stays true on every revisit — unlike the 30s click
 * seed above, which expires and sent revisits back to the coder
 * fallback frame until the row re-landed. Bounded FIFO: a long-lived
 * shell opening hundreds of sessions evicts the oldest resolutions
 * (an evicted session simply re-reads its row, the pre-cache behavior).
 */
const RESOLVED_ROLE_CACHE_MAX = 128;
const resolvedRoles = new Map<string, AgentRole>();

function rememberResolvedRole(sessionId: string, role: AgentRole): void {
	resolvedRoles.delete(sessionId);
	resolvedRoles.set(sessionId, role);
	while (resolvedRoles.size > RESOLVED_ROLE_CACHE_MAX) {
		const oldest = resolvedRoles.keys().next().value as string | undefined;
		if (oldest === undefined) break;
		resolvedRoles.delete(oldest);
	}
}

function peekResolvedRole(sessionId: string | null | undefined): AgentRole | undefined {
	if (!sessionId) return undefined;
	return resolvedRoles.get(sessionId);
}

/** Drop every remembered resolved role (tests; a fresh GUI lifetime). */
export function resetResolvedRoles(): void {
	resolvedRoles.clear();
}

/**
 * The session's role, read once per session from its `session.list` row.
 *
 * Scoping the list to one id keeps this to a single small row instead of the
 * whole workspace; the daemon's listing scan is cached, so opening sessions
 * back to back costs nothing extra.
 *
 * The state carries the session it was read FOR, so a switch reads as the
 * fallback in the same render rather than as the previous session's role for a
 * frame. That matters beyond the identity tag: a transcript derives its lane
 * from this, and a stored role would paint a bot session's tool cards in the
 * workbench lane before the row lands.
 */
export function useAgentRole(
	rpc: RpcClient | null | undefined,
	sessionId: string | null | undefined,
	fallback: AgentRole = DEFAULT_AGENT_ROLE,
): AgentRole {
	const fallbackId = fallback.id;
	const fallbackName = fallback.name;
	// The synchronous answer for a session: its fresh seed, else the role
	// its row already resolved earlier this process (#W407 — seeds expire,
	// resolved roles do not), else the caller's fallback. All are keyed by
	// exact session id, so this can never lend one session's lane to another.
	const syncRole = (id: string | null | undefined): AgentRole =>
		peekAgentRoleSeed(id) ??
		peekResolvedRole(id) ?? { id: fallbackId, ...(fallbackName ? { name: fallbackName } : {}) };
	const [read, setRead] = useState<{ key: string | null; role: AgentRole }>(() => ({
		key: sessionId ?? null,
		role: syncRole(sessionId),
	}));
	useEffect(() => {
		// Session switch (or a different fallback): show the synchronous answer
		// until the row lands, never the previous session's role.
		setRead({ key: sessionId ?? null, role: syncRole(sessionId) });
		if (!rpc || !sessionId) return;
		let cancelled = false;
		void rpc
			.request<Array<{ agentRole?: unknown }> | null>("session.list", { sessionId })
			.then(rows => {
				if (cancelled) return;
				const next = readAgentRole(rows?.[0]?.agentRole);
				if (next) {
					rememberResolvedRole(sessionId, next);
					setRead({ key: sessionId, role: next });
				}
			})
			.catch(() => {
				// The fallback already stands; a failed read must not blank the
				// identity or turn the card into an error surface.
			});
		return () => {
			cancelled = true;
		};
	}, [rpc, sessionId, fallbackId, fallbackName]);
	// A role read for another session is not this session's answer — not even
	// for the render that discovers the switch.
	return read.key === (sessionId ?? null) ? read.role : syncRole(sessionId);
}
