/**
 * Mail connector vocabulary shared by the daemon service, the bot tools and
 * the GUI. Two account kinds, mirroring the reference products:
 *
 * - `user` — the person's own mailbox, connected by address + app password.
 *   Bots read it and draft as the person; sending is confirmed per
 *   recipient (see service.ts).
 * - `bot` — the team's shared bot address (`<local>+<tag>@<domain>`): opened
 *   once, its address can never be renamed or deleted, and `+tag` routing
 *   distinguishes which bot/purpose a message belongs to. For registrations
 *   and notifications rather than person-to-person mail.
 */

export type MailAccountKind = "user" | "bot";

export interface MailServerFields {
	host: string;
	port: number;
	secure: boolean;
	username: string;
}

/** What a connect call may leave blank and let discovery fill in. */
export interface MailConnectServers {
	imap?: Partial<MailServerFields>;
	smtp?: Partial<MailServerFields>;
}

export type MailOAuthProvider = "google" | "microsoft";

export interface MailAccountRecord {
	id: string;
	kind: MailAccountKind;
	/** Full address. For the bot account the local part is immutable once opened. */
	address: string;
	imap: MailServerFields;
	smtp: MailServerFields;
	/** Credential shape; absent means app-password (the original path). */
	authMethod?: "password" | "oauth";
	/** Present iff authMethod is oauth. Client id is not secret; tokens are vault-only. */
	oauth?: { provider: MailOAuthProvider; clientId: string };
	createdAt: number;
	updatedAt: number;
}

/** Account as the GUI sees it: everything except credentials. */
export interface MailAccountView extends MailAccountRecord {
	/** Why sending currently fails, when the last verify found a problem. */
	sendingProblem?: string;
}

export interface MailSummary {
	uid: number;
	mailbox: string;
	from: string;
	to: string[];
	cc?: string[];
	subject: string;
	date: string | null;
	unread: boolean;
	size?: number;
}

export interface MailDetail extends MailSummary {
	text: string;
	attachments: Array<{ filename: string; size?: number }>;
}

export interface MailSearchQuery {
	mailbox?: string;
	text?: string;
	from?: string;
	to?: string;
	subject?: string;
	since?: string;
	before?: string;
	unreadOnly?: boolean;
	/** Bot-track routing filter: only mail addressed to `+<tag>@`. */
	tag?: string;
	limit?: number;
}

export interface MailMessageInput {
	to: string[];
	subject: string;
	text: string;
	attachments?: Array<{ filename: string; content: Buffer }>;
}

export type ResolvedMailAuth =
	| { kind: "password"; password: string; smtpPassword: string }
	| {
			kind: "oauth";
			provider: MailOAuthProvider;
			clientId: string;
			accessToken: string;
			refreshToken: string;
			accessExpiresAt: number;
	  };

export interface ResolvedMailAccount {
	record: MailAccountRecord;
	auth: ResolvedMailAuth;
}

/** The transport seam: real IMAP/SMTP in production, fakes in tests. */
export interface MailTransport {
	testConnection(account: ResolvedMailAccount): Promise<{ messages: number }>;
	verifySending(account: ResolvedMailAccount): Promise<{ ok: true } | { ok: false; problem: string }>;
	listMailboxes(account: ResolvedMailAccount): Promise<string[]>;
	search(account: ResolvedMailAccount, query: MailSearchQuery): Promise<MailSummary[]>;
	read(account: ResolvedMailAccount, uid: number, mailbox?: string): Promise<MailDetail>;
	/** One attachment's bytes by filename (first match), or null when absent. */
	downloadAttachment(
		account: ResolvedMailAccount,
		uid: number,
		filename: string,
		mailbox?: string,
	): Promise<{ filename: string; content: Buffer } | null>;
	saveDraft(
		account: ResolvedMailAccount,
		message: MailMessageInput & { from: string },
		replaceUid?: number,
	): Promise<{ uid: number }>;
	send(account: ResolvedMailAccount, message: MailMessageInput & { from: string }): Promise<{ messageId?: string }>;
}

/** A send waiting on the person's confirmation card. */
export interface MailSendRequestView {
	requestId: string;
	accountKind: MailAccountKind;
	from: string;
	to: string[];
	subject: string;
	text: string;
	tag?: string;
	attachmentNames: string[];
	botId?: string;
}

export type MailSendDecision = "send" | "decline";
