import type { MailSendDecision, MailSendRequestView } from "./types";

/**
 * The daemon bridge side of a send confirmation: the approval bridge
 * implements this on the session UI context (parked record, card event,
 * timeout-decline), the GUI answers through `mail.sendAnswer`, and the
 * tool awaits the decision here. Duck-typed onto ToolSession.uiContext
 * exactly like the secret bridge's requestSecret.
 */
export interface AgentMailUIContext {
	requestMailSend?(request: Omit<MailSendRequestView, "requestId">): Promise<MailSendDecision>;
}
