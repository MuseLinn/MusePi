/**
 * The real mail transport: IMAP for reading (imapflow) and SMTP for sending
 * (nodemailer), one short-lived connection per operation. The seam is
 * {@link MailTransport} so services and tools test against in-memory fakes;
 * this module is the only place the wire protocols exist.
 *
 * Bodies are capped (40k chars of text, OMB parity) and attachments are
 * listed, never downloaded inline — `read` returns names+sizes; saving an
 * attachment into a bot workspace is a separate, explicit step.
 */
import { ImapFlow } from "imapflow";
import nodemailer from "nodemailer";
import type {
	MailDetail,
	MailMessageInput,
	MailSearchQuery,
	MailSummary,
	MailTransport,
	ResolvedMailAccount,
} from "./types";

const MAX_TEXT_CHARS = 40_000;
const SUMMARY_SCAN_LIMIT = 200;
/** Per-attachment download ceiling (also the tool's total budget). */
const MAX_ATTACHMENT_DOWNLOAD_BYTES = 25 * 1024 * 1024;

function decodeBody(raw: string, encoding: string): string {
	if (encoding === "base64") return Buffer.from(raw.replace(/\s+/g, ""), "base64").toString("utf8");
	if (encoding === "quoted-printable") {
		const bytes = Buffer.from(
			raw
				.replace(/=\r?\n/g, "")
				.replace(/=([0-9A-Fa-f]{2})/g, (_m, hex: string) => String.fromCharCode(Number.parseInt(hex, 16))),
			"binary",
		);
		return bytes.toString("utf8");
	}
	return raw;
}

/** Minimal RFC822 text extraction: headers, then the first text/plain part. */
export function extractMailText(source: Buffer, contentTypeHint = ""): string {
	const raw = source.toString("utf8");
	const splitAt = raw.search(/\r?\n\r?\n/);
	const head = splitAt >= 0 ? raw.slice(0, splitAt) : "";
	const body = splitAt >= 0 ? raw.slice(splitAt).replace(/^\r?\n\r?\n/, "") : raw;
	const header = (name: string): string => {
		const match = new RegExp(`^${name}:\\s*(.+)$`, "im").exec(head.replace(/\r?\n[ \t]+/g, " "));
		return match?.[1]?.trim().toLowerCase() ?? "";
	};
	const contentType = header("content-type") || contentTypeHint.toLowerCase();
	const encoding = header("content-transfer-encoding");
	const boundary = /boundary="?([^";]+)"?/i.exec(contentType)?.[1];
	if (boundary) {
		for (const part of body.split(`--${boundary}`)) {
			const partHead = part.slice(0, Math.max(0, part.search(/\r?\n\r?\n/)));
			const partType = /^content-type:\s*([^\s;]+)/im.exec(partHead)?.[1]?.toLowerCase() ?? "";
			if (partType === "text/plain" || (partType === "" && !partHead.includes("attachment"))) {
				const partBody = part.slice(partHead.length).replace(/^\r?\n\r?\n/, "");
				const partEncoding =
					/^content-transfer-encoding:\s*(.+)$/im.exec(partHead)?.[1]?.trim().toLowerCase() ?? "";
				const decoded = decodeBody(partBody, partEncoding);
				if (decoded.trim()) return truncateText(decoded);
			}
		}
		return "";
	}
	if (contentType.startsWith("text/html")) {
		return truncateText(
			decodeBody(body, encoding)
				.replace(/<[^>]+>/g, " ")
				.replace(/\s+/g, " "),
		);
	}
	return truncateText(decodeBody(body, encoding));
}

function truncateText(text: string): string {
	return text.length > MAX_TEXT_CHARS ? `${text.slice(0, MAX_TEXT_CHARS)}…` : text;
}

interface EnvelopeAddress {
	address?: string;
	name?: string;
}

function formatAddresses(list: EnvelopeAddress[] | undefined): string[] {
	return (list ?? []).flatMap(entry => (entry.address ? [entry.address] : []));
}

function envelopeToSummary(
	mailbox: string,
	uid: number,
	envelope:
		| {
				subject?: string;
				from?: EnvelopeAddress[];
				to?: EnvelopeAddress[];
				cc?: EnvelopeAddress[];
				date?: Date | string;
				messageId?: string;
		  }
		| undefined,
	size?: number,
): MailSummary {
	const date = envelope?.date instanceof Date ? envelope.date.toISOString() : (envelope?.date ?? null);
	return {
		uid,
		mailbox,
		from: formatAddresses(envelope?.from).join(", "),
		to: formatAddresses(envelope?.to),
		cc: formatAddresses(envelope?.cc),
		subject: envelope?.subject ?? "",
		date: typeof date === "string" ? date : null,
		unread: false,
		size,
	};
}

function matchesQuery(summary: MailSummary, query: MailSearchQuery): boolean {
	if (query.unreadOnly && !summary.unread) return false;
	if (query.tag) {
		const suffix = `+${query.tag.toLowerCase()}@`;
		const routed = [...summary.to, ...(summary.cc ?? [])].some(address => address.toLowerCase().includes(suffix));
		if (!routed) return false;
	}
	const needle = query.text?.toLowerCase();
	if (needle) {
		const haystack = `${summary.subject} ${summary.from} ${summary.to.join(" ")}`.toLowerCase();
		if (!haystack.includes(needle)) return false;
	}
	if (query.from && !summary.from.toLowerCase().includes(query.from.toLowerCase())) return false;
	if (query.to && !summary.to.join(" ").toLowerCase().includes(query.to.toLowerCase())) return false;
	if (query.subject && !summary.subject.toLowerCase().includes(query.subject.toLowerCase())) return false;
	if (query.since && (!summary.date || summary.date < query.since)) return false;
	if (query.before && (!summary.date || summary.date >= query.before)) return false;
	return true;
}

async function withImap<T>(account: ResolvedMailAccount, run: (client: ImapFlow) => Promise<T>): Promise<T> {
	const { imap } = account.record;
	const auth =
		account.auth.kind === "oauth"
			? { user: imap.username, accessToken: account.auth.accessToken }
			: { user: imap.username, pass: account.auth.password };
	const client = new ImapFlow({
		host: imap.host,
		port: imap.port,
		secure: imap.secure,
		auth,
		logger: false,
	});
	await client.connect();
	try {
		return await run(client);
	} finally {
		try {
			await client.logout();
		} catch {
			// already gone; the operation result stands
		}
	}
}

function smtpTransport(account: ResolvedMailAccount): ReturnType<typeof nodemailer.createTransport> {
	const { smtp } = account.record;
	const auth =
		account.auth.kind === "oauth"
			? {
					type: "OAuth2" as const,
					user: smtp.username,
					clientId: account.auth.clientId,
					accessToken: account.auth.accessToken,
					refreshToken: account.auth.refreshToken,
				}
			: { user: smtp.username, pass: account.auth.smtpPassword };
	return nodemailer.createTransport({
		host: smtp.host,
		port: smtp.port,
		secure: smtp.secure,
		auth,
	});
}

async function draftsMailbox(client: ImapFlow): Promise<string> {
	const boxes = await client.list();
	const marked = boxes.find(box => (box.specialUse ?? "").toLowerCase().includes("\\drafts"));
	const named = boxes.find(box => /drafts/i.test(box.path));
	return marked?.path ?? named?.path ?? "Drafts";
}

export class ImapSmtpMailTransport implements MailTransport {
	async testConnection(account: ResolvedMailAccount): Promise<{ messages: number }> {
		return withImap(account, async client => {
			await client.list();
			const status = await client.status("INBOX", { messages: true }).catch(() => false);
			return {
				messages: status && typeof status === "object" && "messages" in status ? (status.messages ?? 0) : 0,
			};
		});
	}

	async verifySending(account: ResolvedMailAccount): Promise<{ ok: true } | { ok: false; problem: string }> {
		try {
			await smtpTransport(account).verify();
			return { ok: true };
		} catch (error) {
			return { ok: false, problem: error instanceof Error ? error.message : String(error) };
		}
	}

	async listMailboxes(account: ResolvedMailAccount): Promise<string[]> {
		return withImap(account, async client => {
			const listed = await client.list();
			return listed.map(box => box.path);
		});
	}

	async search(account: ResolvedMailAccount, query: MailSearchQuery): Promise<MailSummary[]> {
		const mailbox = query.mailbox ?? "INBOX";
		return withImap(account, async client => {
			const lock = await client.getMailboxLock(mailbox);
			try {
				const found = await client.search({}, { uid: true });
				const uids = found === false ? [] : (found ?? []);
				const recent = uids.slice(-SUMMARY_SCAN_LIMIT);
				const summaries: MailSummary[] = [];
				for await (const message of client.fetch(
					recent,
					{ envelope: true, flags: true, size: true },
					{ uid: true },
				)) {
					const summary = envelopeToSummary(mailbox, message.uid, message.envelope, message.size);
					const flags = Array.isArray(message.flags) ? message.flags : [...(message.flags ?? [])];
					summary.unread = !flags.includes("\\Seen");
					if (matchesQuery(summary, query)) summaries.push(summary);
				}
				summaries.sort((a, b) => b.uid - a.uid);
				return summaries.slice(0, Math.min(Math.max(query.limit ?? 20, 1), 50));
			} finally {
				lock.release();
			}
		});
	}

	async read(account: ResolvedMailAccount, uid: number, mailbox = "INBOX"): Promise<MailDetail> {
		return withImap(account, async client => {
			const lock = await client.getMailboxLock(mailbox);
			try {
				const message = await client.fetchOne(
					uid,
					{ envelope: true, source: true, bodyStructure: true },
					{ uid: true },
				);
				if (!message) throw new Error(`message ${uid} not found in ${mailbox}`);
				const summary = envelopeToSummary(mailbox, uid, message.envelope, message.size);
				const attachments: MailDetail["attachments"] = [];
				const walk = (node: unknown): void => {
					if (!node || typeof node !== "object") return;
					const part = node as {
						dispositionParameters?: { filename?: string };
						parameters?: { name?: string };
						size?: number;
						childNodes?: unknown[];
					};
					const filename = part.dispositionParameters?.filename ?? part.parameters?.name;
					if (filename) attachments.push({ filename, size: part.size });
					for (const child of part.childNodes ?? []) walk(child);
				};
				walk(message.bodyStructure);
				return {
					...summary,
					text: message.source ? extractMailText(message.source) : "",
					attachments,
				};
			} finally {
				lock.release();
			}
		});
	}

	async downloadAttachment(
		account: ResolvedMailAccount,
		uid: number,
		filename: string,
		mailbox = "INBOX",
	): Promise<{ filename: string; content: Buffer } | null> {
		return withImap(account, async client => {
			const lock = await client.getMailboxLock(mailbox);
			try {
				const message = await client.fetchOne(uid, { bodyStructure: true }, { uid: true });
				const structure = message ? message.bodyStructure : undefined;
				if (!structure) return null;
				let partId: string | undefined;
				const findPart = (node: unknown): void => {
					if (partId || !node || typeof node !== "object") return;
					const part = node as {
						part?: string;
						dispositionParameters?: { filename?: string };
						parameters?: { name?: string };
						childNodes?: unknown[];
					};
					const name = part.dispositionParameters?.filename ?? part.parameters?.name;
					if (name === filename && part.part) partId = part.part;
					for (const child of part.childNodes ?? []) findPart(child);
				};
				findPart(structure);
				if (!partId) return null;
				const download = await client.download(uid, partId, { uid: true });
				if (!download || !("content" in download) || !download.content) return null;
				const chunks: Buffer[] = [];
				let total = 0;
				for await (const chunk of download.content as AsyncIterable<Buffer>) {
					total += chunk.length;
					if (total > MAX_ATTACHMENT_DOWNLOAD_BYTES) {
						throw new Error(`attachment "${filename}" exceeds the 25 MB download cap`);
					}
					chunks.push(chunk);
				}
				return { filename, content: Buffer.concat(chunks) };
			} finally {
				lock.release();
			}
		});
	}

	async saveDraft(
		account: ResolvedMailAccount,
		message: MailMessageInput & { from: string },
		replaceUid?: number,
	): Promise<{ uid: number }> {
		const raw = await composeRawMessage(message);
		return withImap(account, async client => {
			const drafts = await draftsMailbox(client);
			const lock = await client.getMailboxLock(drafts);
			try {
				const appended = await client.append(drafts, raw, ["\\Draft", "\\Seen"]);
				if (appended === false) throw new Error("the server refused to save the draft (APPEND failed)");
				const uid = appended.uid ?? 0;
				if (replaceUid !== undefined) {
					await client.messageDelete(replaceUid, { uid: true }).catch(() => {});
				}
				return { uid };
			} finally {
				lock.release();
			}
		});
	}

	async send(
		account: ResolvedMailAccount,
		message: MailMessageInput & { from: string },
	): Promise<{ messageId?: string }> {
		const info = await smtpTransport(account).sendMail({
			from: message.from,
			to: message.to.join(", "),
			subject: message.subject,
			text: message.text,
			attachments: (message.attachments ?? []).map(attachment => ({
				filename: attachment.filename,
				content: attachment.content,
			})),
		});
		return { messageId: info.messageId };
	}
}

async function composeRawMessage(message: MailMessageInput & { from: string }): Promise<string> {
	const transport = nodemailer.createTransport({ streamTransport: true, newline: "unix", buffer: true });
	const info = await transport.sendMail({
		from: message.from,
		to: message.to.join(", "),
		subject: message.subject,
		text: message.text,
		attachments: (message.attachments ?? []).map(attachment => ({
			filename: attachment.filename,
			content: attachment.content,
		})),
	});
	return info.message.toString();
}
