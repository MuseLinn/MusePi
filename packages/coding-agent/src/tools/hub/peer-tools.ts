/**
 * `list_agents` and `check_inbox` — the other two peer verbs, split out of `send_message`.
 *
 * `send_message` briefly carried `list` and `inbox` as boolean fields. That is the same
 * shape the whole `hub` refactor is undoing: a tool whose name describes one of its
 * several jobs. dsh keeps one tool per verb (`send_message`, `list_agents`,
 * `wait_agent`), and these follow it.
 *
 * `check_inbox` is the one place MusePi genuinely differs. dsh has no
 * drain-without-blocking call because its messages are injected automatically at each
 * step boundary and stranded ones wake a turn on their own — an agent never has to ask.
 * MusePi has the same automatic delivery AND a `peek` mode that reads the mailbox
 * without consuming it, so a message can stay queued for the normal injection path.
 * That capability has no dsh equivalent, so it keeps its own tool instead of becoming
 * a flag on a tool named for a different verb.
 */

import type { AgentTool, AgentToolResult } from "@musepi/pi-agent-core";
import { type } from "@musepi/musepi-type";
import type { ToolSession } from "../contract";
import { executeInbox, executeList } from "./messaging";
import { messagingDepsOf, noPeerMessagingResult } from "./send-message";
import type { CoordinationDetails } from "./types";

const listAgentsSchema = type({});

const checkInboxSchema = type({
	"peek?": type("boolean").describe("read the mailbox without consuming it, so the messages still inject normally"),
});

/** `list_agents` — discover peers and what each is doing now. */
export class ListAgentsTool implements AgentTool<typeof listAgentsSchema, CoordinationDetails> {
	readonly name = "list_agents";
	readonly label = "List agents";
	readonly summary = "List visible peer agents and their current activity.";
	readonly description =
		"List the agents you can message: id, status, unread count, and what each is doing now. Address peers by the exact id shown here — never invent names. Read-only.";
	readonly parameters = listAgentsSchema;
	readonly strict = true;
	readonly approval = "read" as const;
	readonly loadMode = "essential";

	constructor(private readonly session: ToolSession) {}

	async execute(): Promise<AgentToolResult<CoordinationDetails>> {
		const deps = messagingDepsOf(this.session);
		if (!deps) return noPeerMessagingResult("list");
		return executeList(deps.registry, deps.senderId);
	}
}

/**
 * `check_inbox` — read queued peer messages.
 *
 * Consuming (`peek` omitted) removes them so the normal step-boundary injection will not
 * deliver them again; `peek` leaves them queued.
 */
export class CheckInboxTool implements AgentTool<typeof checkInboxSchema, CoordinationDetails> {
	readonly name = "check_inbox";
	readonly label = "Check inbox";
	readonly summary = "Read queued peer messages without blocking.";
	readonly description =
		"Read peer messages waiting in your mailbox without blocking. Messages also inject automatically at each step boundary, so this is for inspecting the mailbox deliberately: omit `peek` to consume them now, or set `peek: true` to read without consuming so they still deliver normally.";
	readonly parameters = checkInboxSchema;
	readonly strict = true;
	readonly approval = "read" as const;
	readonly loadMode = "essential";

	constructor(private readonly session: ToolSession) {}

	async execute(
		_toolCallId: string,
		params: { peek?: boolean } = {},
	): Promise<AgentToolResult<CoordinationDetails>> {
		const deps = messagingDepsOf(this.session);
		if (!deps) return noPeerMessagingResult("inbox");
		return executeInbox(deps.registry, deps.senderId, params.peek);
	}
}
