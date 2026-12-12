import type { MailOAuthProvider, MailSendDecision, MailSendRequestView } from "./types";

export type { MailOAuthProvider };

/**
 * The daemon bridge side of a send confirmation: the approval bridge
 * implements this on the session UI context (parked record, card event,
 * timeout-decline), the GUI answers through `mail.sendAnswer`, and the
 * tool awaits the decision here. Duck-typed onto ToolSession.uiContext
 * exactly like the secret bridge's requestSecret.
 */
export interface AgentMailUIContext {
	requestMailSend?(request: Omit<MailSendRequestView, "requestId">): Promise<MailSendDecision>;
	/**
	 * Park a conversational connect: the person signs in (OAuth browser) or
	 * types credentials (password card) on a chat/centre surface; the
	 * account write itself happens daemon-side before this settles
	 * "connected". Absent → the tool reports the settings-page path.
	 */
	requestMailConnect?(request: {
		mode: "oauth" | "password";
		provider?: MailOAuthProvider;
		kind?: "user" | "bot";
		botId?: string;
		clientId?: string;
	}): Promise<{ status: "connected"; accountId: string; address: string } | { status: "cancelled" }>;
}
