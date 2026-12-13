import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { get as httpGet } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readConnectorSecrets } from "../connectors/secrets";
import { startLoopbackOAuthFlow } from "./oauth";
import { guessMailServers, MailAccountService } from "./service";
import {
	addMailAccount,
	listMailAccounts,
	removeMailAccount,
	resolveMailAccount,
	saveOAuthTokens,
	updateMailAccount,
} from "./store";
import { extractMailText } from "./transport";
import type { MailDetail, MailMessageInput, MailTransport, ResolvedMailAccount } from "./types";

function tempAgentDir(): string {
	return mkdtempSync(join(tmpdir(), "mail-svc-"));
}

class FakeTransport implements MailTransport {
	sent: Array<{ from: string; to: string[]; subject: string }> = [];
	drafts: Array<{ from: string; subject: string }> = [];
	failLogin = false;

	async testConnection(_account: ResolvedMailAccount): Promise<{ messages: number }> {
		if (this.failLogin) throw new Error("login failed");
		return { messages: 2 };
	}
	async verifySending(): Promise<{ ok: true }> {
		return { ok: true };
	}
	async listMailboxes(): Promise<string[]> {
		return ["INBOX", "Drafts"];
	}
	async search(): Promise<never[]> {
		return [];
	}
	async read(): Promise<MailDetail> {
		return {
			uid: 9,
			mailbox: "INBOX",
			from: "a@x.io",
			to: ["me@example.org"],
			subject: "带附件",
			date: null,
			unread: true,
			text: "见附件",
			attachments: [
				{ filename: "ok.pdf", size: 4 },
				{ filename: "../evil.txt", size: 4 },
			],
		};
	}
	async downloadAttachment(
		_account: ResolvedMailAccount,
		_uid: number,
		filename: string,
	): Promise<{ filename: string; content: Buffer } | null> {
		const contents: Record<string, string> = { "ok.pdf": "PDF!", "../evil.txt": "EVIL" };
		const text = contents[filename];
		return text ? { filename, content: Buffer.from(text) } : null;
	}
	async saveDraft(
		_account: ResolvedMailAccount,
		message: MailMessageInput & { from: string },
	): Promise<{ uid: number }> {
		this.drafts.push({ from: message.from, subject: message.subject });
		return { uid: 7 };
	}
	async send(
		_account: ResolvedMailAccount,
		message: MailMessageInput & { from: string },
	): Promise<{ messageId?: string }> {
		this.sent.push({ from: message.from, to: message.to, subject: message.subject });
		return { messageId: "m-1" };
	}
}

function service(agentDir: string, transport: FakeTransport): MailAccountService {
	return new MailAccountService(agentDir, () => transport);
}

describe("guessMailServers", () => {
	test("known providers get their endpoints; unknown domains get imap./smtp. guesses", () => {
		expect(guessMailServers("a@gmail.com")).toMatchObject({
			imap: { host: "imap.gmail.com", port: 993, secure: true, username: "a@gmail.com" },
			smtp: { host: "smtp.gmail.com", port: 587, secure: false },
		});
		expect(guessMailServers("me@example.org")).toMatchObject({
			imap: { host: "imap.example.org" },
			smtp: { host: "smtp.example.org" },
		});
	});
});

describe("MailAccountService", () => {
	test("connect stores the account, keeps the password out of accounts.json, and refuses a bad login", async () => {
		const agentDir = tempAgentDir();
		const transport = new FakeTransport();
		const svc = service(agentDir, transport);
		const view = await svc.connect({ kind: "user", address: "Me@Example.org", password: "app-secret-1" });
		expect(view.address).toBe("me@example.org");
		expect(view.imap.host).toBe("imap.example.org");
		const onDisk = readFileSync(join(agentDir, "mail", "accounts.json"), "utf8");
		expect(onDisk).not.toContain("app-secret-1");

		transport.failLogin = true;
		await expect(svc.connect({ kind: "user", address: "x@example.org", password: "app-secret-2" })).rejects.toThrow(
			/login failed/,
		);
		// Nothing half-stored behind the failed login.
		expect(listMailAccounts(agentDir).map(account => account.address)).toEqual(["me@example.org"]);
	});

	test("the bot address is opened once and can be neither renamed nor deleted", async () => {
		const agentDir = tempAgentDir();
		const svc = service(agentDir, new FakeTransport());
		const bot = await svc.connect({ kind: "bot", address: "hagen@mail.example.com", password: "pw-bot-1" });
		await expect(
			svc.connect({ kind: "bot", address: "other@mail.example.com", password: "pw-bot-2" }),
		).rejects.toThrow(/already open/);
		await expect(updateMailAccount(bot.id, { address: "renamed@mail.example.com" }, agentDir)).rejects.toThrow(
			/cannot be renamed/,
		);
		await expect(removeMailAccount(bot.id, agentDir)).rejects.toThrow(/cannot be deleted/);
		// Server fields stay editable on the bot account.
		const patched = await updateMailAccount(bot.id, { smtp: { ...bot.smtp, port: 465, secure: true } }, agentDir);
		expect(patched.smtp.port).toBe(465);
	});

	test("send confirms only for new recipients, then remembers them", async () => {
		const agentDir = tempAgentDir();
		const transport = new FakeTransport();
		const svc = service(agentDir, transport);
		await svc.connect({ kind: "user", address: "me@example.org", password: "app-secret-1" });

		let confirmations = 0;
		const confirm = async (): Promise<"send" | "decline"> => {
			confirmations += 1;
			return "send";
		};
		const first = await svc.send("user", { to: ["a@x.io"], subject: "hi", text: "body" }, { confirm });
		expect(first.status).toBe("sent");
		expect(confirmations).toBe(1);

		// Same recipient again: no card.
		await svc.send("user", { to: ["a@x.io"], subject: "again", text: "body" }, { confirm });
		expect(confirmations).toBe(1);

		// A new recipient asks again; declining sends nothing.
		const declined = await svc.send(
			"user",
			{ to: ["b@x.io"], subject: "no", text: "body" },
			{
				confirm: async () => {
					confirmations += 1;
					return "decline";
				},
			},
		);
		expect(declined.status).toBe("declined");
		expect(transport.sent.map(message => message.subject)).toEqual(["hi", "again"]);

		// No confirmation surface + new recipient: refuse, point at drafts.
		await expect(svc.send("user", { to: ["c@x.io"], subject: "x", text: "y" })).rejects.toThrow(/draft instead/);
	});

	test("bot-track sends carry the +tag address; drafts never prompt", async () => {
		const agentDir = tempAgentDir();
		const transport = new FakeTransport();
		const svc = service(agentDir, transport);
		await svc.connect({ kind: "bot", address: "hagen@mail.example.com", password: "pw-bot-1" });
		await svc.connect({ kind: "user", address: "me@example.org", password: "app-secret-1" });

		const draft = await svc.saveDraft(
			"bot",
			{ to: ["shop@x.io"], subject: "order", text: "draft" },
			{ tag: "shop", actorBotId: "writer" },
		);
		expect(draft.from).toBe("hagen+shop@mail.example.com");
		expect(transport.drafts).toEqual([{ from: "hagen+shop@mail.example.com", subject: "order" }]);

		const sent = await svc.send(
			"bot",
			{ to: ["shop@x.io"], subject: "order2", text: "hi" },
			{ actorBotId: "writer", confirm: async () => "send" },
		);
		expect(sent.status).toBe("sent");
		expect(transport.sent[0]?.from).toBe("hagen+writer@mail.example.com");
	});

	test("saveAttachments flattens hostile names into the destination dir", async () => {
		const agentDir = tempAgentDir();
		const transport = new FakeTransport();
		const svc = service(agentDir, transport);
		await svc.connect({ kind: "user", address: "me@example.org", password: "app-secret-1" });
		const destDir = join(agentDir, "dl");
		const { saved, errors } = await svc.saveAttachments("user", 9, destDir);
		expect(errors).toEqual([]);
		expect(saved.map(entry => entry.filename)).toEqual(["ok.pdf", "../evil.txt"]);
		expect(await Bun.file(join(destDir, "ok.pdf")).text()).toBe("PDF!");
		// The traversal name landed INSIDE the destination, flattened.
		expect(await Bun.file(join(destDir, ".._evil.txt")).text()).toBe("EVIL");
		expect(await Bun.file(join(agentDir, "evil.txt")).exists()).toBe(false);
	});

	test("user-track From is the account address itself (no tag games)", async () => {
		const agentDir = tempAgentDir();
		const transport = new FakeTransport();
		const svc = service(agentDir, transport);
		await svc.connect({ kind: "user", address: "me@example.org", password: "app-secret-1" });
		await svc.send("user", { to: ["a@x.io"], subject: "hi", text: "t" }, { confirm: async () => "send" });
		expect(transport.sent[0]?.from).toBe("me@example.org");
	});
});

describe("ImapSmtpMailTransport text extraction", () => {
	test("extracts the text/plain part of a multipart message", () => {
		const raw = Buffer.from(
			[
				"From: a@x.io",
				"Subject: hi",
				"MIME-Version: 1.0",
				'Content-Type: multipart/alternative; boundary="B"',
				"",
				"--B",
				"Content-Type: text/plain; charset=utf-8",
				"Content-Transfer-Encoding: base64",
				"",
				Buffer.from("hello plain").toString("base64"),
				"--B",
				"Content-Type: text/html",
				"",
				"<p>hello html</p>",
				"--B--",
			].join("\r\n"),
		);
		expect(extractMailText(raw)).toBe("hello plain");
	});

	test("addMailAccount round-trips through the store file", async () => {
		const agentDir = tempAgentDir();
		const record = await addMailAccount(
			{
				kind: "user",
				address: "round@trip.io",
				password: "pw-round-1",
				imap: { host: "imap.round.io", port: 993, secure: true, username: "round@trip.io" },
				smtp: { host: "smtp.round.io", port: 587, secure: false, username: "round@trip.io" },
			},
			agentDir,
		);
		expect(listMailAccounts(agentDir).map(account => account.id)).toEqual([record.id]);
	});
});

/** Raw HTTP GET (not global fetch: happy-dom's shim replaces fetch with a
 *  CORS-enforcing one when desktop tests share the process). */
function loopbackGet(url: string): Promise<number> {
	return new Promise((resolve, reject) => {
		httpGet(url, response => {
			response.resume();
			response.on("end", () => resolve(response.statusCode ?? 0));
		}).on("error", reject);
	});
}

describe("OAuth plumbing", () => {
	test("loopback flow resolves on matching state and rejects on mismatch", async () => {
		const flow = await startLoopbackOAuthFlow(2000);
		const { port } = new URL(flow.redirectUri);
		const bad = await loopbackGet(`http://127.0.0.1:${port}/callback?code=x&state=wrong`);
		expect(bad).toBe(400);
		await expect(flow.waitForCode()).rejects.toThrow(/did not match/);
		flow.close();

		const good = await startLoopbackOAuthFlow(2000);
		const goodPort = new URL(good.redirectUri).port;
		const ok = await loopbackGet(`http://127.0.0.1:${goodPort}/callback?code=abc&state=${good.state}`);
		expect(ok).toBe(200);
		await expect(good.waitForCode()).resolves.toEqual({ code: "abc" });
	});

	test("oauthBegin → browser redirect → connectOAuth stores tokens in the vault only", async () => {
		const agentDir = tempAgentDir();
		const transport = new FakeTransport();
		const tokenBodies: string[] = [];
		const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
			const href = String(url);
			if (href.includes("oauth2.googleapis.com/token")) {
				tokenBodies.push(String(init?.body ?? ""));
				return {
					ok: true,
					json: async () => ({ access_token: "at-1", refresh_token: "rt-1", expires_in: 3600 }),
				} as Response;
			}
			if (href.includes("openidconnect.googleapis.com")) {
				return { ok: true, json: async () => ({ email: "Me@Gmail.com" }) } as Response;
			}
			throw new Error(`unexpected fetch ${href}`);
		}) as typeof fetch;
		const svc = new MailAccountService(agentDir, () => transport, fakeFetch);
		const { flowId, authUrl } = await svc.oauthBegin("google", "test-client-id");
		const auth = new URL(authUrl);
		expect(auth.searchParams.get("code_challenge_method")).toBe("S256");
		expect(auth.searchParams.get("client_id")).toBe("test-client-id");
		const redirectUri = auth.searchParams.get("redirect_uri")!;
		const state = auth.searchParams.get("state")!;
		// Simulate the browser coming back from Google.
		await loopbackGet(`${redirectUri}?code=code-1&state=${state}`);
		// Poll until the exchange lands.
		let result: ReturnType<MailAccountService["oauthResult"]> = { status: "pending" };
		for (let i = 0; i < 50 && result.status === "pending"; i++) {
			result = svc.oauthResult(flowId);
			if (result.status === "pending") await new Promise(resolve => setTimeout(resolve, 20));
		}
		expect(result).toEqual({ status: "done", address: "Me@Gmail.com" });
		// PKCE verifier travelled, no client_secret anywhere.
		expect(tokenBodies[0]).toContain("code_verifier=");
		expect(tokenBodies[0]).not.toContain("client_secret");

		const view = await svc.connectOAuth({ flowId, kind: "user" });
		expect(view.address).toBe("me@gmail.com");
		expect(view.authMethod).toBe("oauth");
		expect(view.imap.host).toBe("imap.gmail.com");
		const secrets = await readConnectorSecrets(`mail:${view.id}`, agentDir);
		expect(secrets?.refreshToken).toBe("rt-1");
		expect(secrets?.password).toBeUndefined();
		const onDisk = readFileSync(join(agentDir, "mail", "accounts.json"), "utf8");
		expect(onDisk).not.toContain("rt-1");
	});

	test("an expired OAuth access token refreshes before use and persists", async () => {
		const agentDir = tempAgentDir();
		const transport = new FakeTransport();
		let refreshes = 0;
		const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
			const href = String(url);
			if (href.includes("oauth2.googleapis.com/token")) {
				refreshes += 1;
				expect(String(init?.body ?? "")).toContain("grant_type=refresh_token");
				return {
					ok: true,
					json: async () => ({ access_token: "at-fresh", refresh_token: "rt-2", expires_in: 3600 }),
				} as Response;
			}
			throw new Error(`unexpected fetch ${href}`);
		}) as typeof fetch;
		const svc = new MailAccountService(agentDir, () => transport, fakeFetch);
		const record = await addMailAccount(
			{
				kind: "user",
				address: "me@gmail.com",
				password: "",
				imap: { host: "imap.gmail.com", port: 993, secure: true, username: "me@gmail.com" },
				smtp: { host: "smtp.gmail.com", port: 587, secure: false, username: "me@gmail.com" },
				authMethod: "oauth",
				oauth: { provider: "google", clientId: "test-client-id" },
				oauthTokens: { accessToken: "at-stale", refreshToken: "rt-1", expiresAt: Date.now() - 1000 },
			},
			agentDir,
		);
		const resolved = await resolveMailAccount(record, agentDir);
		expect(resolved.auth.kind).toBe("oauth");
		const fresh = await svc.ensureFresh(resolved);
		expect(refreshes).toBe(1);
		expect(fresh.auth.kind === "oauth" && fresh.auth.accessToken).toBe("at-fresh");
		const secrets = await readConnectorSecrets(`mail:${record.id}`, agentDir);
		expect(secrets?.refreshToken).toBe("rt-2");
		// Expire it again in the vault; ensureFresh on a re-read refreshes again.
		await saveOAuthTokens(
			record.id,
			{ accessToken: "at-fresh", refreshToken: "rt-2", expiresAt: Date.now() - 1000 },
			agentDir,
		);
		const again = await svc.ensureFresh(await resolveMailAccount(record, agentDir));
		expect(again.auth.kind === "oauth" && again.auth.accessToken).toBe("at-fresh");
		expect(refreshes).toBe(2);
	});
});
