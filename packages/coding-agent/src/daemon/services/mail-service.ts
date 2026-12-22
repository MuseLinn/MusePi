/**
 * MailService（邮箱连接器）：账号连接 + 视图。搜索/阅读/起草/发送走 bot
 * 工具直连 `mail/service.ts`（同进程），RPC 面只管账号管理——设置页连
 * 账号、看发送健康度，凭据永远只在 connector vault 里经服务读写。
 *
 * 接缝：
 * - 输入：`mail.accounts` / `mail.connect` / `mail.disconnect` / `mail.test` /
 *   `mail.oauthBegin` / `mail.oauthResult` / `mail.connectOAuth`；
 * - 输出：账号视图（无凭据）；连接失败以错误文本回给调用方，不落半截账号；
 * - 生命周期：无常驻连接（每次操作短连 IMAP/SMTP），stop 无副作用。
 */

import { MailAccountService } from "../../mail/service";
import type { MailAccountKind, MailSendDecision, MailServerFields } from "../../mail/types";
import type { ApprovalBridge } from "../approval-bridge";
import type { DaemonService } from "./types";

export interface MailLiveSession {
	approvals: ApprovalBridge;
}

export interface MailServiceHostAccess {
	/** Live session by id (for sendAnswer's fast path); absent in tests. */
	get?(sessionId: string): MailLiveSession | undefined;
	/** Every live session (sendAnswer's scan path). */
	allSessions?(): Iterable<MailLiveSession>;
}

function text(value: unknown): string | undefined {
	return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

function serverFields(value: unknown): Partial<MailServerFields> {
	if (value === null || typeof value !== "object") return {};
	const row = value as Record<string, unknown>;
	return {
		...(typeof row.host === "string" ? { host: row.host } : {}),
		...(typeof row.port === "number" ? { port: row.port } : {}),
		...(typeof row.secure === "boolean" ? { secure: row.secure } : {}),
		...(typeof row.username === "string" ? { username: row.username } : {}),
	};
}

export class MailDaemonService implements DaemonService {
	readonly key = "mail";
	readonly routes = {
		"mail.accounts": "accounts",
		"mail.connect": "connect",
		"mail.disconnect": "disconnect",
		"mail.test": "test",
		"mail.sendAnswer": "sendAnswer",
		"mail.oauthBegin": "oauthBegin",
		"mail.oauthResult": "oauthResult",
		"mail.connectOAuth": "connectOAuth",
		"mail.connectPassword": "connectPassword",
		"mail.connectResolve": "connectResolve",
	} as const;

	readonly #resolveDir: () => string;
	readonly #host: MailServiceHostAccess;

	constructor(agentDir: string | (() => string), host: MailServiceHostAccess = {}) {
		// Resolve per call (the daemon's other services take getters): a
		// frozen snapshot dir would strand accounts if the profile moved.
		this.#resolveDir = typeof agentDir === "function" ? agentDir : () => agentDir;
		this.#host = host;
	}

	readonly #cache = new Map<string, MailAccountService>();

	#svc(): MailAccountService {
		// One service per agent dir: OAuth flows are instance state, and a
		// per-call instance would drop a sign-in between begin and result.
		const dir = this.#resolveDir();
		let svc = this.#cache.get(dir);
		if (!svc) {
			svc = new MailAccountService(dir);
			this.#cache.set(dir, svc);
		}
		return svc;
	}

	accounts() {
		return {
			accounts: this.#svc().listAccounts(),
			// Which OAuth providers already have a client id from the
			// environment, so the connect form can hide its Client ID field
			// instead of asking for what the daemon already has.
			oauthConfigured: {
				google: Boolean(process.env.MUSEPI_MAIL_GOOGLE_CLIENT_ID?.trim()),
				microsoft: Boolean(process.env.MUSEPI_MAIL_MICROSOFT_CLIENT_ID?.trim()),
			},
		};
	}

	/**
	 * Recent mail summaries for the routine mail trigger's incremental
	 * check. Read-only: one short-lived IMAP search per matching account
	 * (the transport's existing polling path). `account` matches an account
	 * id or kind; absent reads every connected account.
	 */
	async recentMessages(query: { account?: string; mailbox?: string; limit?: number } = {}) {
		const svc = this.#svc();
		const accounts = svc
			.listAccounts()
			.filter(account => !query.account || account.id === query.account || account.kind === query.account);
		const out: Array<{
			account: string;
			mailbox: string;
			uid: number;
			from: string;
			subject: string;
			to: string[];
			text: string;
		}> = [];
		for (const account of accounts) {
			const rows = await svc.search(
				account.kind,
				{ mailbox: query.mailbox ?? "INBOX", limit: Math.min(Math.max(query.limit ?? 20, 1), 50) },
				account.id,
			);
			for (const row of rows) {
				out.push({
					account: account.id,
					mailbox: row.mailbox,
					uid: row.uid,
					from: row.from,
					subject: row.subject,
					to: row.to,
					text: `${row.subject}\n${row.from}`,
				});
			}
		}
		return out;
	}

	async connect(params: Record<string, unknown> = {}) {
		const kind = params.kind === "bot" ? "bot" : "user";
		const address = text(params.address);
		if (!address) throw new Error("mail.connect: address is required");
		const password = text(params.password);
		if (!password) throw new Error("mail.connect: password is required");
		return this.#svc().connect({
			kind: kind as MailAccountKind,
			address,
			password,
			smtpPassword: text(params.smtpPassword),
			imap: serverFields(params.imap),
			smtp: serverFields(params.smtp),
		});
	}

	async disconnect(params: { id?: unknown } = {}): Promise<{ ok: true }> {
		const id = text(params.id);
		if (!id) throw new Error("mail.disconnect: id is required");
		await this.#svc().disconnect(id);
		return { ok: true };
	}

	async oauthBegin(params: Record<string, unknown> = {}) {
		const provider = params.provider === "microsoft" ? "microsoft" : "google";
		return this.#svc().oauthBegin(provider, text(params.clientId));
	}

	oauthResult(params: { flowId?: unknown } = {}) {
		const flowId = text(params.flowId);
		if (!flowId) throw new Error("mail.oauthResult: flowId is required");
		return this.#svc().oauthResult(flowId);
	}

	/** Find the live bridge holding a mail-connect request (session-scoped fast path). */
	#findMailConnect(requestId: string, sessionId?: string): MailLiveSession | undefined {
		if (sessionId && this.#host.get) {
			const live = this.#host.get(sessionId);
			return live?.approvals.pendingMailConnects.has(requestId) ? live : undefined;
		}
		for (const live of this.#host.allSessions?.() ?? []) {
			if (live.approvals.pendingMailConnects.has(requestId)) return live;
		}
		return undefined;
	}

	/**
	 * Password-mode conversational connect: the card/centre collected the
	 * credentials; store the account first (proven login), then settle the
	 * parked tool call so the bot wakes to a connected mailbox. The
	 * credentials travel GUI → daemon RPC only, never through the tool.
	 */
	async connectPassword(params: Record<string, unknown> = {}) {
		const requestId = text(params.requestId);
		if (!requestId) throw new Error("mail.connectPassword: requestId is required");
		const live = this.#findMailConnect(requestId, text(params.sessionId));
		if (!live) throw new Error(`Unknown mail connect request: ${requestId}`);
		const address = text(params.address);
		if (!address) throw new Error("mail.connectPassword: address is required");
		const password = text(params.password);
		if (!password) throw new Error("mail.connectPassword: password is required");
		const view = await this.#svc().connect({
			kind: params.kind === "bot" ? "bot" : "user",
			address,
			password,
			smtpPassword: text(params.smtpPassword),
			imap: serverFields(params.imap),
			smtp: serverFields(params.smtp),
		});
		live.approvals.resolveMailConnect(requestId, {
			status: "connected",
			accountId: view.id,
			address: view.address,
		});
		return view;
	}

	/** Settle a mail-connect wait from the OAuth path (or cancel it). */
	async connectResolve(params: Record<string, unknown> = {}): Promise<{ ok: true }> {
		const requestId = text(params.requestId);
		if (!requestId) throw new Error("mail.connectResolve: requestId is required");
		const live = this.#findMailConnect(requestId, text(params.sessionId));
		if (!live) throw new Error(`Unknown mail connect request: ${requestId}`);
		if (params.status === "connected") {
			const accountId = text(params.accountId);
			const address = text(params.address);
			if (!accountId || !address) throw new Error("mail.connectResolve: accountId and address are required");
			live.approvals.resolveMailConnect(requestId, { status: "connected", accountId, address });
		} else {
			live.approvals.resolveMailConnect(requestId, { status: "cancelled" });
		}
		return { ok: true };
	}

	async connectOAuth(params: Record<string, unknown> = {}) {
		const flowId = text(params.flowId);
		if (!flowId) throw new Error("mail.connectOAuth: flowId is required");
		return this.#svc().connectOAuth({
			flowId,
			kind: params.kind === "bot" ? "bot" : "user",
			imap: serverFields(params.imap),
			smtp: serverFields(params.smtp),
		});
	}

	async test(params: { id?: unknown } = {}) {
		const id = text(params.id);
		if (!id) throw new Error("mail.test: id is required");
		return this.#svc().refreshSendingProblem(id);
	}

	/**
	 * Settle a parked send confirmation. The record's own resolve() deletes
	 * it from the bridge table before settling the tool's wait, and the
	 * mail service performs the actual send only after this returns — so a
	 * decline (or a timeout, same path in the bridge) sends nothing.
	 */
	async sendAnswer(
		params: { requestId?: unknown; decision?: unknown; sessionId?: unknown } = {},
	): Promise<{ ok: true }> {
		const requestId = text(params.requestId);
		if (!requestId) throw new Error("mail.sendAnswer: requestId is required");
		const decision: MailSendDecision = params.decision === "send" ? "send" : "decline";
		const sessionId = text(params.sessionId);
		if (sessionId && this.#host.get) {
			const live = this.#host.get(sessionId);
			if (!live) throw new Error(`Unknown session: ${sessionId}`);
			if (!live.approvals.resolveMailSend(requestId, decision)) {
				throw new Error(`Unknown mail send request: ${requestId}`);
			}
			return { ok: true };
		}
		for (const live of this.#host.allSessions?.() ?? []) {
			if (live.approvals.resolveMailSend(requestId, decision)) return { ok: true };
		}
		throw new Error(`Unknown mail send request: ${requestId}`);
	}
}
