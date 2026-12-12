/**
 * Mail operations over the account store + transport seam. The daemon
 * service (RPC surface) and the bot tools both go through here so account
 * resolution, the bot-address rules and the send-confirmation memory exist
 * exactly once.
 *
 * Send policy (the low-burden core): reads and drafts never prompt. A send
 * prompts only when at least one recipient is new to this actor on this
 * account — approval remembers the address, later sends to it go direct.
 * Declining (or no confirmation surface at all) sends nothing and says so;
 * the caller can always fall back to a draft.
 */

import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	buildAuthUrl,
	exchangeOAuthCode,
	fetchOAuthEmail,
	type LoopbackOAuthFlow,
	type OAuthTokenSet,
	oauthClientId,
	pkcePair,
	refreshOAuthToken,
	startLoopbackOAuthFlow,
} from "./oauth";
import {
	addMailAccount,
	findMailAccountByKind,
	getMailAccount,
	listMailAccounts,
	recordSendingProblem,
	rememberedRecipients,
	rememberRecipients,
	removeMailAccount,
	resolveMailAccount,
	saveOAuthTokens,
} from "./store";
import { ImapSmtpMailTransport } from "./transport";
import type {
	MailAccountKind,
	MailAccountView,
	MailConnectServers,
	MailDetail,
	MailMessageInput,
	MailOAuthProvider,
	MailSearchQuery,
	MailSendRequestView,
	MailServerFields,
	MailSummary,
	MailTransport,
	ResolvedMailAccount,
} from "./types";

export type MailTransportFactory = () => MailTransport;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const TAG_RE = /^[a-z0-9][a-z0-9-]{0,40}$/;

/** Well-known provider guesses; anything else gets imap./smtp. subdomains. */
const KNOWN_SERVERS: Record<string, { imap: string; smtp: string }> = {
	"gmail.com": { imap: "imap.gmail.com", smtp: "smtp.gmail.com" },
	"googlemail.com": { imap: "imap.gmail.com", smtp: "smtp.gmail.com" },
	"outlook.com": { imap: "outlook.office365.com", smtp: "smtp.office365.com" },
	"hotmail.com": { imap: "outlook.office365.com", smtp: "smtp.office365.com" },
	"office365.com": { imap: "outlook.office365.com", smtp: "smtp.office365.com" },
};

export function guessMailServers(
	address: string,
	overrides: MailConnectServers = {},
): { imap: MailServerFields; smtp: MailServerFields } {
	const domain = address.slice(address.lastIndexOf("@") + 1).toLowerCase();
	const known = KNOWN_SERVERS[domain];
	const imap: MailServerFields = {
		host: overrides.imap?.host ?? known?.imap ?? `imap.${domain}`,
		port: overrides.imap?.port ?? 993,
		secure: overrides.imap?.secure ?? true,
		username: overrides.imap?.username ?? address,
	};
	const smtp: MailServerFields = {
		host: overrides.smtp?.host ?? known?.smtp ?? `smtp.${domain}`,
		port: overrides.smtp?.port ?? 587,
		secure: overrides.smtp?.secure ?? false,
		username: overrides.smtp?.username ?? address,
	};
	return { imap, smtp };
}

/** Sanitize a +tag: lowercase alnum/hyphen, else empty (caller supplies a default). */
export function sanitizeMailTag(tag: string | undefined): string {
	const clean = (tag ?? "").trim().toLowerCase();
	return TAG_RE.test(clean) ? clean : "";
}

interface OAuthFlow {
	provider: MailOAuthProvider;
	clientId: string;
	verifier: string;
	redirectUri: string;
	loopback: LoopbackOAuthFlow;
	status: "pending" | "done" | "error";
	address?: string;
	tokens?: OAuthTokenSet;
	error?: string;
}

export class MailAccountService {
	readonly #flows = new Map<string, OAuthFlow>();

	constructor(
		private readonly agentDir: string,
		private readonly makeTransport: MailTransportFactory = () => new ImapSmtpMailTransport(),
		private readonly fetchFn: typeof fetch = fetch,
	) {}

	listAccounts(): MailAccountView[] {
		return listMailAccounts(this.agentDir);
	}

	async connect(input: {
		kind: MailAccountKind;
		address: string;
		password: string;
		smtpPassword?: string;
		imap?: Partial<MailServerFields>;
		smtp?: Partial<MailServerFields>;
	}): Promise<MailAccountView> {
		const address = input.address.trim().toLowerCase();
		if (!EMAIL_RE.test(address)) throw new Error(`"${input.address}" is not a valid email address`);
		if (!input.password) throw new Error("an app password is required to connect a mailbox");
		const servers = guessMailServers(address, { imap: input.imap, smtp: input.smtp });
		const candidate: ResolvedMailAccount = {
			record: {
				id: "candidate",
				kind: input.kind,
				address,
				imap: servers.imap,
				smtp: servers.smtp,
				createdAt: Date.now(),
				updatedAt: Date.now(),
			},
			auth: {
				kind: "password",
				password: input.password,
				smtpPassword: input.smtpPassword ?? input.password,
			},
		};
		// Prove the mailbox signs in before anything is stored; a failed
		// connect leaves no half-account behind.
		await this.makeTransport().testConnection(candidate);
		const record = await addMailAccount(
			{
				kind: input.kind,
				address,
				password: input.password,
				smtpPassword: input.smtpPassword,
				imap: servers.imap,
				smtp: servers.smtp,
			},
			this.agentDir,
		);
		const view = await this.refreshSendingProblem(record.id);
		return view;
	}

	async disconnect(id: string): Promise<void> {
		await removeMailAccount(id, this.agentDir);
	}

	/** Re-verify SMTP sending for one account and record the outcome on its view. */
	async refreshSendingProblem(id: string): Promise<MailAccountView> {
		const record = getMailAccount(id, this.agentDir);
		if (!record) throw new Error(`no mail account "${id}"`);
		const resolved = await this.ensureFresh(await resolveMailAccount(record, this.agentDir));
		const verdict = await this.makeTransport().verifySending(resolved);
		await recordSendingProblem(id, verdict.ok ? undefined : verdict.problem, this.agentDir);
		return this.listAccounts().find(account => account.id === id) ?? record;
	}

	private async resolveAccount(kind: MailAccountKind, accountId?: string): Promise<ResolvedMailAccount> {
		const record = accountId
			? getMailAccount(accountId, this.agentDir)
			: kind === "bot"
				? findMailAccountByKind("bot", this.agentDir)
				: listMailAccounts(this.agentDir).find(account => account.kind === "user");
		if (!record) {
			throw new Error(
				kind === "bot"
					? "no bot address is open yet; open one in Settings → Connectors → Email first"
					: "no mailbox is connected yet; connect one in Settings → Connectors → Email first",
			);
		}
		return this.ensureFresh(await resolveMailAccount(record, this.agentDir));
	}

	/**
	 * Refresh an OAuth access token when it is missing or expiring within a
	 * minute, persisting the rotation; password accounts pass straight
	 * through. Every transport operation resolves through here so an
	 * expired token never reaches the wire.
	 */
	async ensureFresh(resolved: ResolvedMailAccount): Promise<ResolvedMailAccount> {
		if (resolved.auth.kind !== "oauth") return resolved;
		if (resolved.auth.accessToken && resolved.auth.accessExpiresAt > Date.now() + 60_000) return resolved;
		if (!resolved.auth.refreshToken) throw new Error("mail account needs re-sign-in (no refresh token stored)");
		const fresh = await refreshOAuthToken(
			resolved.auth.provider,
			{ clientId: resolved.auth.clientId, refreshToken: resolved.auth.refreshToken },
			this.fetchFn,
		);
		await saveOAuthTokens(
			resolved.record.id,
			{
				accessToken: fresh.accessToken,
				refreshToken: fresh.refreshToken || resolved.auth.refreshToken,
				expiresAt: fresh.expiresAt,
			},
			this.agentDir,
		);
		return {
			record: resolved.record,
			auth: {
				...resolved.auth,
				accessToken: fresh.accessToken,
				refreshToken: fresh.refreshToken || resolved.auth.refreshToken,
				accessExpiresAt: fresh.expiresAt,
			},
		};
	}

	/**
	 * Begin a browser OAuth sign-in (PKCE + loopback redirect). The caller
	 * opens `authUrl`; `oauthResult` reports the outcome, and
	 * `connectOAuth` finishes the account with the flow's tokens — tokens
	 * never travel through the GUI.
	 */
	async oauthBegin(
		provider: MailOAuthProvider,
		clientIdOverride?: string,
	): Promise<{ flowId: string; authUrl: string }> {
		const clientId = oauthClientId(provider, clientIdOverride);
		const loopback = await startLoopbackOAuthFlow();
		const { verifier, challenge } = pkcePair();
		const flowId = `oauth-${randomBytes(4).toString("hex")}`;
		const flow: OAuthFlow = {
			provider,
			clientId,
			verifier,
			redirectUri: loopback.redirectUri,
			loopback,
			status: "pending",
		};
		this.#flows.set(flowId, flow);
		void loopback
			.waitForCode()
			.then(async ({ code }) => {
				try {
					const tokens = await exchangeOAuthCode(
						provider,
						{ clientId, code, verifier, redirectUri: loopback.redirectUri },
						this.fetchFn,
					);
					const address = await fetchOAuthEmail(provider, tokens.accessToken, this.fetchFn);
					flow.tokens = tokens;
					flow.address = address;
					flow.status = "done";
				} catch (error) {
					flow.status = "error";
					flow.error = error instanceof Error ? error.message : String(error);
				}
			})
			.catch((error: unknown) => {
				flow.status = "error";
				flow.error = error instanceof Error ? error.message : String(error);
			});
		return {
			flowId,
			authUrl: buildAuthUrl({
				provider,
				clientId,
				redirectUri: loopback.redirectUri,
				state: loopback.state,
				challenge,
			}),
		};
	}

	oauthResult(
		flowId: string,
	): { status: "pending" } | { status: "done"; address: string } | { status: "error"; error: string } {
		const flow = this.#flows.get(flowId);
		if (!flow) throw new Error(`unknown OAuth flow "${flowId}"`);
		if (flow.status === "done") return { status: "done", address: flow.address ?? "" };
		if (flow.status === "error") return { status: "error", error: flow.error ?? "sign-in failed" };
		return { status: "pending" };
	}

	async connectOAuth(input: {
		flowId: string;
		kind: MailAccountKind;
		imap?: Partial<MailServerFields>;
		smtp?: Partial<MailServerFields>;
	}): Promise<MailAccountView> {
		const flow = this.#flows.get(input.flowId);
		if (!flow) throw new Error(`unknown OAuth flow "${input.flowId}"`);
		if (flow.status !== "done" || !flow.tokens || !flow.address) {
			throw new Error(flow.status === "error" ? (flow.error ?? "sign-in failed") : "sign-in is not complete yet");
		}
		this.#flows.delete(input.flowId);
		const address = flow.address.toLowerCase();
		const servers = guessMailServers(address, { imap: input.imap, smtp: input.smtp });
		const candidate: ResolvedMailAccount = {
			record: {
				id: "candidate",
				kind: input.kind,
				address,
				imap: servers.imap,
				smtp: servers.smtp,
				authMethod: "oauth",
				oauth: { provider: flow.provider, clientId: flow.clientId },
				createdAt: Date.now(),
				updatedAt: Date.now(),
			},
			auth: {
				kind: "oauth",
				provider: flow.provider,
				clientId: flow.clientId,
				accessToken: flow.tokens.accessToken,
				refreshToken: flow.tokens.refreshToken,
				accessExpiresAt: flow.tokens.expiresAt,
			},
		};
		await this.makeTransport().testConnection(candidate);
		const record = await addMailAccount(
			{
				kind: input.kind,
				address,
				password: "",
				imap: servers.imap,
				smtp: servers.smtp,
				authMethod: "oauth",
				oauth: { provider: flow.provider, clientId: flow.clientId },
				oauthTokens: flow.tokens,
			},
			this.agentDir,
		);
		return this.refreshSendingProblem(record.id);
	}

	/** The From address a send leaves with: the bot address gains its +tag. */
	fromAddress(account: ResolvedMailAccount, tag: string | undefined, actorBotId?: string): string {
		const { address, kind } = account.record;
		if (kind !== "bot") return address;
		const effectiveTag = sanitizeMailTag(tag) || sanitizeMailTag(actorBotId) || "bot";
		const at = address.indexOf("@");
		const local = address.slice(0, at).replace(/\+.*$/, "");
		return `${local}+${effectiveTag}@${address.slice(at + 1)}`;
	}

	async search(kind: MailAccountKind, query: MailSearchQuery, accountId?: string): Promise<MailSummary[]> {
		const account = await this.resolveAccount(kind, accountId);
		return this.makeTransport().search(account, query);
	}

	async read(kind: MailAccountKind, uid: number, mailbox?: string, accountId?: string): Promise<MailDetail> {
		const account = await this.resolveAccount(kind, accountId);
		return this.makeTransport().read(account, uid, mailbox);
	}

	async listMailboxes(kind: MailAccountKind, accountId?: string): Promise<string[]> {
		const account = await this.resolveAccount(kind, accountId);
		return this.makeTransport().listMailboxes(account);
	}

	/**
	 * Download a message's attachments into `destDir` (the caller owns the
	 * directory choice — the tool passes `<cwd>/.mail-attachments/<uid>`).
	 * Filenames are flattened to basenames so a hostile `../` name can never
	 * escape the destination; per-file failures are collected, not thrown.
	 */
	async saveAttachments(
		kind: MailAccountKind,
		uid: number,
		destDir: string,
		opts: { mailbox?: string; accountId?: string } = {},
	): Promise<{
		saved: Array<{ filename: string; path: string }>;
		errors: Array<{ filename: string; error: string }>;
	}> {
		const account = await this.resolveAccount(kind, opts.accountId);
		const transport = this.makeTransport();
		const detail = await transport.read(account, uid, opts.mailbox);
		const saved: Array<{ filename: string; path: string }> = [];
		const errors: Array<{ filename: string; error: string }> = [];
		for (const attachment of detail.attachments) {
			try {
				const downloaded = await transport.downloadAttachment(account, uid, attachment.filename, opts.mailbox);
				if (!downloaded) {
					errors.push({ filename: attachment.filename, error: "attachment vanished before download" });
					continue;
				}
				const safeName = attachment.filename.replace(/[\\/]+/g, "_");
				const target = join(destDir, safeName);
				mkdirSync(destDir, { recursive: true });
				writeFileSync(target, downloaded.content);
				saved.push({ filename: attachment.filename, path: target });
			} catch (error) {
				errors.push({
					filename: attachment.filename,
					error: error instanceof Error ? error.message : String(error),
				});
			}
		}
		return { saved, errors };
	}

	async saveDraft(
		kind: MailAccountKind,
		message: MailMessageInput,
		opts?: { tag?: string; actorBotId?: string; replaceUid?: number; accountId?: string },
	): Promise<{ uid: number; from: string }> {
		const account = await this.resolveAccount(kind, opts?.accountId);
		const from = this.fromAddress(account, opts?.tag, opts?.actorBotId);
		const saved = await this.makeTransport().saveDraft(account, { ...message, from }, opts?.replaceUid);
		return { ...saved, from };
	}

	async send(
		kind: MailAccountKind,
		message: MailMessageInput,
		opts: {
			tag?: string;
			actorBotId?: string;
			accountId?: string;
			/** Confirmation surface; absent means no card can be shown. */
			confirm?: (request: Omit<MailSendRequestView, "requestId">) => Promise<"send" | "decline">;
		} = {},
	): Promise<{ status: "sent"; messageId?: string; from: string } | { status: "declined"; from: string }> {
		const account = await this.resolveAccount(kind, opts.accountId);
		const from = this.fromAddress(account, opts.tag, opts.actorBotId);
		const actorKey = opts.actorBotId ?? "user";
		const remembered = new Set(rememberedRecipients(account.record.id, actorKey, this.agentDir));
		const newRecipients = message.to.filter(address => !remembered.has(address.toLowerCase()));
		if (newRecipients.length > 0) {
			if (!opts.confirm) {
				throw new Error(
					"sending needs a confirmation card, which this host cannot show here; save it as a draft instead",
				);
			}
			const decision = await opts.confirm({
				accountKind: kind,
				from,
				to: message.to,
				subject: message.subject,
				text: message.text,
				tag: opts.tag,
				attachmentNames: (message.attachments ?? []).map(attachment => attachment.filename),
				botId: opts.actorBotId,
			});
			if (decision !== "send") return { status: "declined", from };
		}
		const sent = await this.makeTransport().send(account, { ...message, from });
		await rememberRecipients(account.record.id, actorKey, message.to, this.agentDir);
		return { status: "sent", messageId: sent.messageId, from };
	}
}

// Re-exported for callers that only need the store's list (keeps the
// service module the single import site for mail operations).
export { listMailAccounts };
