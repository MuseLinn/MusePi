/**
 * Mail tools over the connected accounts (`mail/service`): list/search/read
 * are silent, drafts save without asking, and sending asks exactly once
 * per new recipient through the session's confirmation card (the service
 * remembers approved recipients per actor, so repeats go direct).
 *
 * Two tracks share the tools: `account: "user"` (default) is the person's
 * own mailbox; `account: "bot"` is the team's shared bot address, sent
 * from `<local>+<tag>@…` where the tag defaults to this bot's id.
 */
import { readFileSync, statSync } from "node:fs";
import * as path from "node:path";
import { type } from "@musepi/musepi-type";
import type { AgentTool, AgentToolResult } from "@musepi/pi-agent-core";
import { MailAccountService } from "../mail/service";
import type { MailMessageInput } from "../mail/types";
import type { AgentMailUIContext } from "../mail/ui-context";
import mailConnectDescription from "../prompts/tools/mail-connect.md" with { type: "text" };
import mailDraftDescription from "../prompts/tools/mail-draft.md" with { type: "text" };
import mailListDescription from "../prompts/tools/mail-list.md" with { type: "text" };
import mailReadDescription from "../prompts/tools/mail-read.md" with { type: "text" };
import mailSearchDescription from "../prompts/tools/mail-search.md" with { type: "text" };
import mailSendDescription from "../prompts/tools/mail-send.md" with { type: "text" };
import type { ToolSession } from "./contract";

const MAX_ATTACHMENTS = 10;
const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;

function service(session: ToolSession): MailAccountService {
	return new MailAccountService(session.settings.getAgentDir());
}

function hasAccounts(session: ToolSession): boolean {
	try {
		return service(session).listAccounts().length > 0;
	} catch {
		return false;
	}
}

function accountKind(params: { account?: string }): "user" | "bot" {
	return params.account === "bot" ? "bot" : "user";
}

function textResult(value: unknown): AgentToolResult {
	return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }] };
}

function readAttachments(session: ToolSession, paths: readonly string[] | undefined): MailMessageInput["attachments"] {
	if (!paths?.length) return undefined;
	if (paths.length > MAX_ATTACHMENTS) throw new Error(`at most ${MAX_ATTACHMENTS} attachments per message`);
	const cwd = path.resolve(session.cwd);
	let total = 0;
	return paths.map(given => {
		const resolved = path.resolve(cwd, given);
		const relative = path.relative(cwd, resolved);
		if (relative.startsWith("..") || path.isAbsolute(relative)) {
			throw new Error(`attachment "${given}" is outside the working folder`);
		}
		const stat = statSync(resolved);
		if (!stat.isFile()) throw new Error(`attachment "${given}" is not a file`);
		total += stat.size;
		if (total > MAX_ATTACHMENT_BYTES) throw new Error("attachments together exceed 25 MB");
		return { filename: path.basename(resolved), content: readFileSync(resolved) };
	});
}

const accountParam = type("'user' | 'bot'")
	.describe("which mailbox: your person's own (default) or the shared bot address")
	.optional();

const mailListSchema = type({
	"account?": accountParam,
});

export class MailListTool implements AgentTool<typeof mailListSchema> {
	readonly name = "mail_list";
	readonly approval = "read" as const;
	readonly label = "List mailboxes";
	readonly summary = "List the connected mailbox's folders";
	readonly description = mailListDescription.trim();
	readonly parameters = mailListSchema;
	readonly strict = true;
	readonly loadMode = "essential" as const;

	constructor(private readonly session: ToolSession) {}

	static createIf(session: ToolSession): MailListTool | null {
		return hasAccounts(session) ? new MailListTool(session) : null;
	}

	async execute(_id: string, params: { account?: "user" | "bot" }): Promise<AgentToolResult> {
		const mailboxes = await service(this.session).listMailboxes(accountKind(params));
		return textResult({ mailboxes });
	}
}

const mailSearchSchema = type({
	"account?": accountParam,
	"mailbox?": type("string").describe("folder name; default INBOX"),
	"text?": type("string").describe("free text matched against subject, from and recipients"),
	"from?": type("string").describe("sender substring"),
	"subject?": type("string").describe("subject substring"),
	"tag?": type("string").describe("bot track only: routing tag; only mail addressed to +<tag> matches"),
	"unread?": type("boolean").describe("only unread messages"),
	"since?": type("string").describe("ISO date; only mail on/after it"),
	"limit?": type("number").describe("max results, default 20, cap 50"),
});

export class MailSearchTool implements AgentTool<typeof mailSearchSchema> {
	readonly name = "mail_search";
	readonly approval = "read" as const;
	readonly label = "Search mail";
	readonly summary = "Search the connected mailbox";
	readonly description = mailSearchDescription.trim();
	readonly parameters = mailSearchSchema;
	readonly strict = true;
	readonly loadMode = "essential" as const;

	constructor(private readonly session: ToolSession) {}

	static createIf(session: ToolSession): MailSearchTool | null {
		return hasAccounts(session) ? new MailSearchTool(session) : null;
	}

	async execute(_id: string, params: Record<string, unknown>): Promise<AgentToolResult> {
		const kind = accountKind(params as { account?: string });
		const messages = await service(this.session).search(kind, {
			mailbox: typeof params.mailbox === "string" ? params.mailbox : undefined,
			text: typeof params.text === "string" ? params.text : undefined,
			from: typeof params.from === "string" ? params.from : undefined,
			subject: typeof params.subject === "string" ? params.subject : undefined,
			tag: kind === "bot" && typeof params.tag === "string" ? params.tag : undefined,
			unreadOnly: params.unread === true,
			since: typeof params.since === "string" ? params.since : undefined,
			limit: typeof params.limit === "number" ? params.limit : undefined,
		});
		return textResult({ messages });
	}
}

const mailReadSchema = type({
	"account?": accountParam,
	uid: type("number").describe("message uid from mail_search"),
	"mailbox?": type("string").describe("folder the uid lives in; default INBOX"),
	"saveAttachments?": type("boolean").describe(
		"download this message's attachments into .mail-attachments/<uid>/ under the working folder and return their paths",
	),
});

export class MailReadTool implements AgentTool<typeof mailReadSchema> {
	readonly name = "mail_read";
	readonly approval = "read" as const;
	readonly label = "Read mail";
	readonly summary = "Read one message full";
	readonly description = mailReadDescription.trim();
	readonly parameters = mailReadSchema;
	readonly strict = true;
	readonly loadMode = "essential" as const;

	constructor(private readonly session: ToolSession) {}

	static createIf(session: ToolSession): MailReadTool | null {
		return hasAccounts(session) ? new MailReadTool(session) : null;
	}

	async execute(
		_id: string,
		params: { account?: "user" | "bot"; uid: number; mailbox?: string; saveAttachments?: boolean },
	): Promise<AgentToolResult> {
		const svc = service(this.session);
		const detail = await svc.read(accountKind(params), params.uid, params.mailbox);
		if (!params.saveAttachments || detail.attachments.length === 0) return textResult(detail);
		const destDir = path.join(this.session.cwd, ".mail-attachments", String(params.uid));
		const { saved, errors } = await svc.saveAttachments(accountKind(params), params.uid, destDir, {
			mailbox: params.mailbox,
		});
		return textResult({
			...detail,
			savedAttachments: saved.map(entry => entry.path),
			...(errors.length > 0 ? { attachmentErrors: errors } : {}),
		});
	}
}

const mailComposeSchema = {
	account: accountParam,
	to: type("string[]").describe("recipient addresses"),
	subject: type("string").describe("subject line"),
	text: type("string").describe("plain-text body"),
	"tag?": type("string").describe("bot track: +tag purpose label (defaults to your bot id)"),
	"attachments?": type("string[]").describe("workspace-relative file paths to attach (max 10, 25 MB total)"),
};

const mailDraftSchema = type({
	...mailComposeSchema,
	"replaceUid?": type("number").describe(
		"uid of an existing draft this save replaces (the old draft is removed after the new one lands)",
	),
});
const mailSendSchema = type(mailComposeSchema);

type MailComposeParams = typeof mailSendSchema.infer;

export class MailDraftTool implements AgentTool<typeof mailDraftSchema> {
	readonly name = "mail_draft";
	readonly approval = "read" as const;
	readonly label = "Draft mail";
	readonly summary = "Save a draft (sends nothing)";
	readonly description = mailDraftDescription.trim();
	readonly parameters = mailDraftSchema;
	readonly strict = true;
	readonly loadMode = "essential" as const;

	constructor(private readonly session: ToolSession) {}

	static createIf(session: ToolSession): MailDraftTool | null {
		return hasAccounts(session) ? new MailDraftTool(session) : null;
	}

	async execute(_id: string, params: MailComposeParams & { replaceUid?: number }): Promise<AgentToolResult> {
		const kind = accountKind(params);
		const saved = await service(this.session).saveDraft(
			kind,
			{
				to: params.to,
				subject: params.subject,
				text: params.text,
				attachments: readAttachments(this.session, params.attachments),
			},
			{
				tag: params.tag,
				actorBotId: this.session.botLane ? this.session.botId : undefined,
				replaceUid: params.replaceUid,
			},
		);
		return textResult({ ok: true, draftUid: saved.uid, from: saved.from });
	}
}

const mailConnectSchema = type({
	"mode?": type("'oauth' | 'password'").describe(
		"oauth (default): the person signs in in the browser on a card here; password: the card collects address + app password",
	),
	"provider?": type("'google' | 'microsoft'").describe("OAuth provider; only for mode oauth"),
	"kind?": type("'user' | 'bot'").describe(
		"which mailbox to connect: the person's own (default) or the shared bot address (opened at most once)",
	),
	"clientId?": type("string").describe("your own OAuth client id to use instead of the built-in one (advanced)"),
});

export class MailConnectTool implements AgentTool<typeof mailConnectSchema> {
	readonly name = "mail_connect";
	readonly approval = "read" as const;
	readonly label = "Connect mail";
	readonly summary = "Connect a mailbox conversationally (browser sign-in or password card)";
	readonly description = mailConnectDescription.trim();
	readonly parameters = mailConnectSchema;
	readonly strict = true;
	readonly loadMode = "essential" as const;

	constructor(private readonly session: ToolSession) {}

	async execute(
		_id: string,
		params: {
			mode?: "oauth" | "password";
			provider?: "google" | "microsoft";
			kind?: "user" | "bot";
			clientId?: string;
		},
	): Promise<AgentToolResult> {
		const ui = this.session.uiContext as AgentMailUIContext | undefined;
		if (!ui?.requestMailConnect) {
			return textResult({
				ok: false,
				sent: false,
				error: "this host cannot connect a mailbox from chat; the person can connect one in Settings → Connectors → Email",
			});
		}
		const result = await ui.requestMailConnect({
			mode: params.mode ?? "oauth",
			provider: params.provider ?? "google",
			kind: params.kind ?? "user",
			...(this.session.botLane && this.session.botId ? { botId: this.session.botId } : {}),
			...(params.clientId?.trim() ? { clientId: params.clientId.trim() } : {}),
		});
		if (result.status !== "connected") {
			return textResult({
				ok: false,
				sent: false,
				error: "the person cancelled (or the sign-in timed out); no mailbox was connected. Offer the settings page instead.",
			});
		}
		return textResult({
			ok: true,
			connected: true,
			accountId: result.accountId,
			address: result.address,
			note: "Connected. The mail_* tools join from the next session — tell the person to open a new chat (or continue in Settings → Connectors → Email to manage it).",
		});
	}
}

export class MailSendTool implements AgentTool<typeof mailSendSchema> {
	readonly name = "mail_send";
	readonly approval = "read" as const;
	readonly label = "Send mail";
	readonly summary = "Send mail (first send to a recipient asks for confirmation)";
	readonly description = mailSendDescription.trim();
	readonly parameters = mailSendSchema;
	readonly strict = true;
	readonly loadMode = "essential" as const;

	constructor(private readonly session: ToolSession) {}

	static createIf(session: ToolSession): MailSendTool | null {
		return hasAccounts(session) ? new MailSendTool(session) : null;
	}

	async execute(_id: string, params: MailComposeParams): Promise<AgentToolResult> {
		const ui = this.session.uiContext as (AgentMailUIContext & object) | undefined;
		const confirm = ui?.requestMailSend
			? (request: Parameters<NonNullable<AgentMailUIContext["requestMailSend"]>>[0]) => ui.requestMailSend!(request)
			: undefined;
		const result = await service(this.session).send(
			accountKind(params),
			{
				to: params.to,
				subject: params.subject,
				text: params.text,
				attachments: readAttachments(this.session, params.attachments),
			},
			{
				tag: params.tag,
				actorBotId: this.session.botLane ? this.session.botId : undefined,
				...(confirm ? { confirm } : {}),
			},
		);
		if (result.status === "declined") {
			return textResult({
				ok: false,
				sent: false,
				error: "the person declined this send; nothing was sent. Save it as a draft with mail_draft if it should wait.",
			});
		}
		return textResult({ ok: true, sent: true, from: result.from, messageId: result.messageId });
	}
}
