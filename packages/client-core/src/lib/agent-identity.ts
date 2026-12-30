/**
 * The agent identity as both the chat island and the Agent tab read it.
 *
 * Status, orb state and role/name projection used to be duplicated between
 * `ChatView` and `AgentInfoPane`, which is how the two surfaces drifted. They
 * now call this hook: the daemon's role row is the identity, the snapshot's
 * approvals/working flags are the live state, and the avatar's animation is
 * derived once from the same facts.
 */

import type { RpcClient } from "@musepi/client-core";
import { t } from "@musepi/client-core";
import {
	type AgentRole,
	agentDisplayName,
	agentRoleLabel,
	DEFAULT_AGENT_ROLE,
	useAgentRole,
} from "@musepi/client-core/src/lib/agent-role";
import { type AgentSignals, orbStateFromSignals } from "@musepi/client-core/src/lib/agent-signals";
import { thinkingOrbStateFromSession } from "@musepi/client-core/src/lib/companion";
import { TOOL_RENDER_CARD_LABELS } from "@musepi/client-core/src/tool-render/card-tools";
import type { OrbState } from "@musepi/client-core/src/vendor/thinking-orbs/index";
import { entryStartMs, type SessionEntry } from "@musepi/pi-wire";
import type { GuiSessionState } from "./session-store";

/** CSS `view-transition-name` shared by the island (old snapshot) and the
 *  Agent tab's identity head (new snapshot) for the one-take morph. */
export const AGENT_ISLAND_TRANSITION = "agent-island-surface";

type AgentRunStatusKey = "waiting" | "working" | "idle";

interface AgentRunStatus {
	key: AgentRunStatusKey;
	label: string;
}

/** The island/head's one live-state line. Approvals lead: the agent is
 *  parked on a decision, which is the one state the human can act on.
 *  Working names the tool the turn is running when the caller has signals:
 *  "Working" alone says nothing a glance at the transcript wouldn't, while
 *  the tool name is the realtime activity the island exists to surface. */
function agentRunStatus(
	snap: Pick<GuiSessionState, "approvals" | "working"> | null | undefined,
	signals?: Pick<AgentSignals, "toolName" | "questions">,
): AgentRunStatus {
	if ((snap?.approvals.length ?? 0) > 0) {
		return { key: "waiting", label: t("general.agentIslandWaiting") };
	}
	if ((signals?.questions ?? 0) > 0) {
		return { key: "waiting", label: t("agents.asksWaiting") };
	}
	if (snap?.working === true) {
		const rawTool = signals?.toolName?.trim();
		const labelKey = rawTool ? TOOL_RENDER_CARD_LABELS[rawTool] : undefined;
		const tool = labelKey ? t(labelKey) : rawTool;
		return {
			key: "working",
			label: tool ? t("general.agentIslandRunningTool", { tool }) : t("general.agentIslandWorking"),
		};
	}
	return { key: "idle", label: t("general.agentIslandIdle") };
}

export interface AgentIdentity {
	role: AgentRole;
	displayName: string;
	roleLabel: string;
	status: AgentRunStatus;
	orb: OrbState;
}

export function formatAgentLastActivity(entries: readonly SessionEntry[] | undefined, nowMs: number): string | null {
	const last = entries?.[entries.length - 1];
	if (!last) return null;
	let at = 0;
	try {
		at = entryStartMs(last);
	} catch {
		return null;
	}
	if (!Number.isFinite(at) || at <= 0) return null;
	const diff = Math.max(0, nowMs - at);
	if (diff < 60_000) return t("transcript.justNow");
	if (diff < 3_600_000) return t("transcript.minAgoWithCount", { count: String(Math.floor(diff / 60_000)) });
	if (diff < 86_400_000) return t("transcript.hAgoWithCount", { count: String(Math.floor(diff / 3_600_000)) });
	if (diff < 30 * 86_400_000)
		return t("transcript.daysAgoWithCount", { count: String(Math.floor(diff / 86_400_000)) });
	const date = new Date(at);
	return Number.isNaN(date.getTime())
		? null
		: t("transcript.activityDate", { date: `${date.getMonth() + 1}/${date.getDate()}` });
}

export function useAgentIdentity(
	rpc: RpcClient | null | undefined,
	sessionId: string | null | undefined,
	snap: Pick<GuiSessionState, "approvals" | "working" | "streaming"> | null | undefined,
	fallback: AgentRole = DEFAULT_AGENT_ROLE,
	/** The full presence contract when the caller holds it. Without it the orb
	 *  can only say waiting / composing / working / listening; with it the face
	 *  also reaches `searching` and `solving`, which is what makes it track the
	 *  tool the turn is actually running. */
	signals?: AgentSignals,
): AgentIdentity {
	const role = useAgentRole(rpc, sessionId, fallback);
	return {
		role,
		displayName: agentDisplayName(role),
		roleLabel: agentRoleLabel(role),
		status: agentRunStatus(snap, signals),
		orb: signals ? orbStateFromSignals(signals) : thinkingOrbStateFromSession(snap),
	};
}
