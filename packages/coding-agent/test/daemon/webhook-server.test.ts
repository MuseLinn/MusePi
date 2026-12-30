import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { createHmac } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rotateBotWebhookSecret, writeBot } from "../../src/bots/store";
import {
	type BotWebhookServerHandle,
	hasValidGithubSignature,
	hasValidWebhookSignature,
	startBotWebhookServer,
	WEBHOOK_MAX_BODY_BYTES,
} from "../../src/daemon/webhook-server";

let agentDir: string;
let server: BotWebhookServerHandle | null = null;
let secret = "";
const deliveries: Array<{ botId?: string; kind: string; note: string }> = [];

function signSvix(id: string, timestamp: string, body: string, key: string | Buffer): string {
	const mac = createHmac("sha256", key).update(`${id}.${timestamp}.`).update(body).digest("base64");
	return `v1,${mac}`;
}

function signGithub(body: string, key: string): string {
	return `sha256=${createHmac("sha256", key).update(body).digest("hex")}`;
}

async function post(
	path: string,
	body: string,
	headers: Record<string, string> = {},
	method = "POST",
): Promise<{ status: number; json: any }> {
	const res = await fetch(`${server!.url}${path}`, {
		method,
		headers: { "content-type": "application/json", ...headers },
		body: method === "POST" ? body : undefined,
	});
	return { status: res.status, json: await res.json().catch(() => null) };
}

beforeEach(async () => {
	agentDir = mkdtempSync(join(tmpdir(), "musepi-webhook-srv-"));
	writeBot({ id: "hagen", name: "Hagen" }, agentDir);
	secret = rotateBotWebhookSecret("hagen", agentDir);
	deliveries.length = 0;
	server = await startBotWebhookServer(
		{
			agentDir: () => agentDir,
			deliver: input => {
				deliveries.push({ botId: input.botId, kind: input.kind, note: input.note });
				return ["task-1"];
			},
		},
		{ portFile: join(agentDir, "webhook.port") },
	);
	expect(server).not.toBeNull();
});

afterEach(async () => {
	await server?.close();
	server = null;
	rmSync(agentDir, { recursive: true, force: true });
});

describe("bot webhook server", () => {
	it("accepts a Bearer delivery and fires; wrong bearer is the unified 401", async () => {
		const ok = await post("/api/v1/bots/hagen/webhook", JSON.stringify({ text: "hello" }), {
			authorization: `Bearer ${secret}`,
		});
		expect(ok.status).toBe(200);
		expect(deliveries).toHaveLength(1);

		const bad = await post("/api/v1/bots/hagen/webhook", "{}", { authorization: "Bearer wrong" });
		expect(bad.status).toBe(401);
		expect(bad.json).toEqual({ error: "Unauthorized" });

		const ghost = await post("/api/v1/bots/ghost/webhook", "{}", { authorization: `Bearer ${secret}` });
		expect(ghost.status).toBe(401);
		expect(ghost.json).toEqual(bad.json);
	});

	it("accepts a Svix-signed delivery; tampered body and stale timestamps fail", async () => {
		const body = JSON.stringify({ event: "deploy" });
		const ts = String(Math.floor(Date.now() / 1000));
		const headers = {
			"svix-id": "msg_1",
			"svix-timestamp": ts,
			"svix-signature": signSvix("msg_1", ts, body, secret),
		};
		const ok = await post("/api/v1/bots/hagen/webhook", body, headers);
		expect(ok.status).toBe(200);

		const tampered = await post("/api/v1/bots/hagen/webhook", `${body} `, headers);
		expect(tampered.status).toBe(401);

		const staleTs = String(Math.floor(Date.now() / 1000) - 3600);
		const stale = await post("/api/v1/bots/hagen/webhook", body, {
			"svix-id": "msg_2",
			"svix-timestamp": staleTs,
			"svix-signature": signSvix("msg_2", staleTs, body, secret),
		});
		expect(stale.status).toBe(401);
	});

	it("signed duplicates collapse; bearer idempotency-key duplicates collapse too", async () => {
		const body = JSON.stringify({ event: "deploy" });
		const ts = String(Math.floor(Date.now() / 1000));
		const headers = {
			"svix-id": "msg_dup",
			"svix-timestamp": ts,
			"svix-signature": signSvix("msg_dup", ts, body, secret),
		};
		await post("/api/v1/bots/hagen/webhook", body, headers);
		const again = await post("/api/v1/bots/hagen/webhook", body, headers);
		expect(again.json).toMatchObject({ ok: true, duplicate: true });
		expect(deliveries).toHaveLength(1);

		const bearer = { authorization: `Bearer ${secret}`, "idempotency-key": "k-1" };
		await post("/api/v1/bots/hagen/webhook", "{}", bearer);
		const bearerAgain = await post("/api/v1/bots/hagen/webhook", "{}", bearer);
		expect(bearerAgain.json).toMatchObject({ ok: true, duplicate: true });
		expect(deliveries).toHaveLength(2);
	});

	it("GitHub route verifies HMAC, narrows events, and tolerates unlisted names as 'event'", async () => {
		const body = JSON.stringify({ action: "created", repository: { full_name: "acme/widgets" } });
		const ok = await post("/api/v1/bots/hagen/github", body, {
			"x-hub-signature-256": signGithub(body, secret),
			"x-github-event": "issues",
		});
		expect(ok.status).toBe(200);
		expect(deliveries.at(-1)?.note).toContain("github issues");

		const bad = await post("/api/v1/bots/hagen/github", body, {
			"x-hub-signature-256": signGithub(body, "other-secret"),
			"x-github-event": "issues",
		});
		expect(bad.status).toBe(401);

		const unlistedBody = JSON.stringify({ action: "created", repository: { full_name: "acme/other" } });
		const unlisted = await post("/api/v1/bots/hagen/github", unlistedBody, {
			"x-hub-signature-256": signGithub(unlistedBody, secret),
			"x-github-event": "some_future_event",
		});
		expect(unlisted.status).toBe(200);
		expect(deliveries.at(-1)?.note).toContain("github event:");
	});

	it("oversized bodies answer 413 before any bot lookup; non-POST is refused", async () => {
		const big = "x".repeat(WEBHOOK_MAX_BODY_BYTES + 1);
		const tooBig = await post("/api/v1/bots/ghost/webhook", big, {});
		expect(tooBig.status).toBe(413);
		const get = await post("/api/v1/bots/hagen/webhook", "", {}, "GET");
		expect(get.status).toBe(405);
	});

	it("a redelivery after a restart still collapses as duplicate, and health answers on the same listener", async () => {
		const health = await post("/api/v1/health", "", {}, "GET");
		expect(health.status).toBe(200);
		expect(health.json).toEqual({ ok: true, service: "musepi-webhook" });

		const body = JSON.stringify({ event: "deploy" });
		const ts = String(Math.floor(Date.now() / 1000));
		const headers = {
			"svix-id": "msg_restart",
			"svix-timestamp": ts,
			"svix-signature": signSvix("msg_restart", ts, body, secret),
		};
		await post("/api/v1/bots/hagen/webhook", body, headers);
		expect(deliveries).toHaveLength(1);

		// Restart the listener over the same agent dir: the persisted seen
		// store must still claim the delivery id, so the redelivery the
		// sender retries after the outage does not fire a second time.
		await server?.close();
		server = await startBotWebhookServer(
			{
				agentDir: () => agentDir,
				deliver: input => {
					deliveries.push({ botId: input.botId, kind: input.kind, note: input.note });
					return ["task-1"];
				},
			},
			{ portFile: join(agentDir, "webhook.port") },
		);
		expect(server).not.toBeNull();
		const again = await post("/api/v1/bots/hagen/webhook", body, headers);
		expect(again.json).toMatchObject({ ok: true, duplicate: true });
		expect(deliveries).toHaveLength(1);
	});

	it("signature helpers match their documented vectors", () => {
		const body = Buffer.from('{"a":1}');
		expect(hasValidGithubSignature(signGithub(body.toString(), "s3cr3t"), "s3cr3t", body)).toBe(true);
		expect(hasValidGithubSignature(signGithub(body.toString(), "wrong"), "s3cr3t", body)).toBe(false);
		const now = 1_700_000_000_000;
		const ts = String(Math.floor(now / 1000));
		expect(
			hasValidWebhookSignature(
				{ id: "m1", timestamp: ts, signature: signSvix("m1", ts, body.toString(), "s3cr3t") },
				"s3cr3t",
				body,
				now,
			),
		).toBe(true);
		const standardSecret = `whsec_${Buffer.from("standard-webhooks-key").toString("base64")}`;
		const standardSig = signSvix("m1", ts, body.toString(), Buffer.from("standard-webhooks-key"));
		expect(
			hasValidWebhookSignature({ id: "m1", timestamp: ts, signature: standardSig }, standardSecret, body, now),
		).toBe(true);
	});
});

describe("webhook secret sidecar", () => {
	it("never appears in the bot identity or package export surface", async () => {
		const { readBot } = await import("../../src/bots/store");
		const identity = readBot("hagen", agentDir);
		expect(JSON.stringify(identity)).not.toContain(secret);
		const { BotService } = await import("../../src/daemon/services/bot-service");
		const svc = new BotService(agentDir);
		const packed = svc.exportPackage({ id: "hagen" });
		expect(JSON.stringify(packed)).not.toContain(secret);
		const revealed = svc.webhookSecret({ id: "hagen" });
		expect(revealed.secret).toBe(secret);
		expect(revealed.path).toBe("/api/v1/bots/hagen/webhook");
		svc.webhookSecretRevoke({ id: "hagen" });
		expect(svc.webhookSecret({ id: "hagen" }).secret).toBeNull();
	});

	it("workbench webhook routes verify workbench secret, extract event/label fields, and build structured GitHub context", async () => {
		const {
			formatGithubPromptContext,
			githubEventFields,
			readWorkbenchWebhookSecret,
			revokeWorkbenchWebhookSecret,
			rotateWorkbenchWebhookSecret,
		} = await import("../../src/daemon/webhook-server");
		expect(readWorkbenchWebhookSecret(agentDir)).toBeNull();
		const wbSecret = rotateWorkbenchWebhookSecret(agentDir);
		expect(readWorkbenchWebhookSecret(agentDir)).toBe(wbSecret);

		const ghPayload = {
			action: "created",
			repository: { full_name: "acme/widgets" },
			sender: { login: "alice" },
			issue: {
				number: 42,
				title: "Fix webhook routing",
				state: "open",
				body: "Detailed issue description.",
				pull_request: { merged_at: null },
				labels: [{ name: "automation" }, { name: "priority:high" }],
			},
			comment: {
				user: { login: "alice" },
				body: "@musepi please implement this",
			},
		};
		const body = JSON.stringify(ghPayload);
		const fields = githubEventFields(ghPayload, "issue_comment");
		expect(fields.get("event")).toEqual(["issue_comment", "pull_request_comment"]);
		expect(fields.get("label")).toEqual(["automation", "priority:high"]);
		expect(fields.get("pull_request")).toEqual([42]);

		const ctx = formatGithubPromptContext("issue_comment", ghPayload);
		expect(ctx).toContain("issue_comment (pull_request) (created)");
		expect(ctx).toContain("Repository: acme/widgets");
		expect(ctx).toContain("Labels: automation, priority:high");
		expect(ctx).toContain("@musepi please implement this");

		const ok = await post("/api/v1/workbench/github", body, {
			"x-hub-signature-256": signGithub(body, wbSecret),
			"x-github-event": "issue_comment",
		});
		expect(ok.status).toBe(200);
		expect(deliveries.at(-1)?.botId).toBeUndefined();
		expect(deliveries.at(-1)?.kind).toBe("git");

		const wbBearer = await post("/api/v1/workbench/webhook", JSON.stringify({ text: "ci-ok" }), {
			authorization: `Bearer ${wbSecret}`,
		});
		expect(wbBearer.status).toBe(200);
		expect(deliveries.at(-1)?.botId).toBeUndefined();
		expect(deliveries.at(-1)?.kind).toBe("webhook");

		revokeWorkbenchWebhookSecret(agentDir);
		expect(readWorkbenchWebhookSecret(agentDir)).toBeNull();
		const revoked = await post("/api/v1/workbench/webhook", JSON.stringify({ text: "after-revoke" }), {
			authorization: `Bearer ${wbSecret}`,
		});
		expect(revoked.status).toBe(401);
	});
});
