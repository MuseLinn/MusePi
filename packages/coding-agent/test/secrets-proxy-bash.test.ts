import { describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { AsyncJobManager } from "../src/async/job-manager";
import { getAgentSecretStore } from "../src/secrets/agent-store";
import { shutdownSecretProxyService } from "../src/secrets/proxy";
import type { ToolSession } from "../src/tools";
import { BashTool } from "../src/tools/bash";
import { ListSecretsTool } from "../src/tools/list-secrets";
import { RequestSecretTool } from "../src/tools/request-secret";

const REAL = "sk-proxy-real-bash-secret-7890";

function makeSession(agentDir: string, settings: Record<string, unknown> = {}): ToolSession {
	return {
		cwd: agentDir,
		hasUI: false,
		skills: [],
		getSessionFile: () => null,
		getSessionId: () => "session-proxy-bash",
		settings: {
			getAgentDir: () => agentDir,
			get(key: string) {
				if (key in settings) return settings[key];
				if (key === "async.enabled") return false;
				if (key === "bash.autoBackground.enabled") return false;
				if (key === "bash.autoBackground.thresholdMs") return 60_000;
				if (key === "bashInterceptor.enabled") return false;
				if (key === "astGrep.enabled") return false;
				if (key === "astEdit.enabled") return false;
				if (key === "grep.enabled") return false;
				if (key === "glob.enabled") return false;
				return undefined;
			},
			getBashInterceptorRules() {
				return [];
			},
		},
		getClientBridge: () => undefined,
	} as unknown as ToolSession;
}

function textOf(result: { content: Array<{ type: string; text?: string }> }): string {
	return result.content.find(block => block.type === "text")?.text ?? "";
}

describe("bash proxy delivery wiring (W536)", () => {
	it("gives the child only a fake, injects proxy env last, scrubs fake/real/grant token and disposes the grant", async () => {
		const agentDir = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-proxy-bash-"));
		try {
			await getAgentSecretStore(agentDir).set("GOOD_TOKEN", REAL, "", "all", "proxy", {
				proxy: { scheme: "bearer", rules: [{ host: "api.good.test", methods: ["GET"] }] },
			});
			const beforeHttpsProxy = process.env.HTTPS_PROXY;
			const beforeNodeProxy = process.env.NODE_USE_ENV_PROXY;
			const tool = new BashTool(makeSession(agentDir, { "secrets.bashInjection": "all" }));
			const result = await tool.execute("call-proxy", {
				command: `printf 'token=%s\\nhome=%s\\nlen=%s\\nnoproxy=%s\\nnode=%s\\nproxy=%s\\ncurlrc=%s\\n' "$MUSEPI_SECRET_GOOD_TOKEN" "$CURL_HOME" "\${#MUSEPI_SECRET_GOOD_TOKEN}" "$NO_PROXY" "$NODE_USE_ENV_PROXY" "$HTTPS_PROXY" "$(test -f "$CURL_HOME/.curlrc" && echo yes || echo no)"`,
				env: {
					HTTPS_PROXY: "http://evil.invalid:1",
					NO_PROXY: "*",
					NODE_USE_ENV_PROXY: "0",
					MUSEPI_SECRET_GOOD_TOKEN: "caller-supplied",
				},
			});
			const text = textOf(result);
			expect(text).toContain("token=[secret:GOOD_TOKEN]");
			expect(text).toContain("len=29");
			expect(text).toContain("noproxy=localhost,127.0.0.1,::1");
			expect(text).toContain("node=1");
			expect(text).toContain("proxy=http://[secret:PROXY_GRANT]@127.0.0.1:");
			expect(text).toContain("curlrc=yes");
			expect(text).not.toContain(REAL);
			expect(text).not.toContain("caller-supplied");
			expect(JSON.stringify(result)).not.toContain(REAL);
			const home = /home=([^\r\n]+)/u.exec(text)?.[1] ?? "";
			expect(home).not.toBe("");
			// The grant temp dir (only CA config) is removed when the command ends.
			expect(fs.existsSync(home)).toBe(false);
			expect(process.env.HTTPS_PROXY).toBe(beforeHttpsProxy);
			expect(process.env.NODE_USE_ENV_PROXY).toBe(beforeNodeProxy);
			expect(process.env.MUSEPI_SECRET_GOOD_TOKEN ?? "").not.toBe("caller-supplied");
		} finally {
			await shutdownSecretProxyService(agentDir);
			fs.rmSync(agentDir, { recursive: true, force: true });
		}
	});

	it("does not start a proxy or alter parent proxy env when referencedOnly skips an unreferenced proxy entry", async () => {
		const agentDir = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-proxy-bash-ref-"));
		const previous = process.env.HTTPS_PROXY;
		try {
			await getAgentSecretStore(agentDir).set("GOOD_TOKEN", REAL, "", "all", "proxy", {
				proxy: { scheme: "bearer", rules: [{ host: "api.good.test", methods: ["GET"] }] },
			});
			const tool = new BashTool(makeSession(agentDir, { "secrets.bashInjection": "referenced" }));
			const skipped = await tool.execute("call-ref-skip", {
				command: `printf '%s' "$HTTPS_PROXY"`,
			});
			const skippedText = textOf(skipped);
			// The command never names the env var, so referencedOnly must not mint a
			// proxy grant / inject the grant proxy URL.
			expect(skippedText).not.toContain("[secret:PROXY_GRANT]");
			expect(skippedText).not.toContain(REAL);
			expect(process.env.HTTPS_PROXY).toBe(previous);

			const referenced = await tool.execute("call-ref-hit", {
				command: `printf '%s' "$MUSEPI_SECRET_GOOD_TOKEN"`,
			});
			const text = textOf(referenced);
			expect(text).toContain("[secret:GOOD_TOKEN]");
			expect(text).not.toContain(REAL);
		} finally {
			if (previous === undefined) delete process.env.HTTPS_PROXY;
			else process.env.HTTPS_PROXY = previous;
			await shutdownSecretProxyService(agentDir);
			fs.rmSync(agentDir, { recursive: true, force: true });
		}
	});

	it("keeps an async job's grant alive while running and disposes it when the job finishes", async () => {
		const agentDir = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-proxy-bash-async-"));
		const manager = new AsyncJobManager({ onJobComplete: () => {} });
		try {
			await getAgentSecretStore(agentDir).set("GOOD_TOKEN", REAL, "", "all", "proxy", {
				proxy: { scheme: "bearer", rules: [{ host: "api.good.test", methods: ["GET"] }] },
			});
			const session = makeSession(agentDir, { "async.enabled": true });
			(session as unknown as { asyncJobManager: AsyncJobManager }).asyncJobManager = manager;
			const tool = new BashTool(session);
			const started = await tool.execute("call-proxy-async", {
				command: `printf '%s' "$CURL_HOME" > grant-home.txt; sleep 0.6`,
				async: true,
			});
			expect(textOf(started)).toContain("Background");
			const homeFile = path.join(agentDir, "grant-home.txt");
			let home = "";
			for (let i = 0; i < 100; i++) {
				if (fs.existsSync(homeFile)) {
					home = fs.readFileSync(homeFile, "utf8").trim();
					break;
				}
				await Bun.sleep(10);
			}
			expect(home).not.toBe("");
			expect(fs.existsSync(home)).toBe(true);
			let removed = false;
			for (let i = 0; i < 200; i++) {
				if (!fs.existsSync(home) && manager.getRunningJobs().length === 0) {
					removed = true;
					break;
				}
				await Bun.sleep(20);
			}
			expect(removed).toBe(true);
			expect(fs.existsSync(home)).toBe(false);
		} finally {
			manager.cancelAll();
			await shutdownSecretProxyService(agentDir);
			fs.rmSync(agentDir, { recursive: true, force: true });
		}
	});

	it("list_secrets and request_secret expose proxy metadata/env placeholder without the real value", async () => {
		const agentDir = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-proxy-bash-meta-"));
		try {
			await getAgentSecretStore(agentDir).set("GOOD_TOKEN", REAL, "API token", "all", "proxy", {
				proxy: { scheme: "bearer", rules: [{ host: "api.good.test", pathPrefix: "/v1", methods: ["GET"] }] },
			});
			const list = await new ListSecretsTool(makeSession(agentDir)).execute();
			const listed = list.details?.entries[0];
			expect(listed?.delivery).toBe("proxy");
			expect(listed?.proxy).toEqual({
				scheme: "bearer",
				rules: [{ host: "api.good.test", pathPrefix: "/v1", methods: ["GET"] }],
			});
			const listText = textOf(list);
			expect(listText).toContain("local credential proxy");
			expect(listText).toContain("api.good.test/v1");
			expect(listText).not.toContain(REAL);

			const req = await new RequestSecretTool(makeSession(agentDir)).execute("call-request-secret", {
				name: "GOOD_TOKEN",
				purpose: "call the API",
			});
			expect(req.details?.delivery).toBe("proxy");
			expect(req.details?.envName).toBe("MUSEPI_SECRET_GOOD_TOKEN");
			expect(textOf(req)).toContain("local credential proxy");
			expect(textOf(req)).toContain("MUSEPI_SECRET_GOOD_TOKEN");
			expect(JSON.stringify(req)).not.toContain(REAL);
		} finally {
			await shutdownSecretProxyService(agentDir);
			fs.rmSync(agentDir, { recursive: true, force: true });
		}
	});

	it("fails closed with a ToolError when proxy metadata is invalid and never runs the command", async () => {
		const agentDir = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-proxy-bash-fail-"));
		try {
			const store = getAgentSecretStore(agentDir);
			await store.set("GOOD_TOKEN", REAL, "", "all", "proxy", {
				proxy: { scheme: "bearer", rules: [{ host: "api.good.test", methods: ["GET"] }] },
			});
			const metadata = JSON.parse(fs.readFileSync(store.metadataFile, "utf8"));
			delete metadata.entries.GOOD_TOKEN.proxy;
			fs.writeFileSync(store.metadataFile, JSON.stringify(metadata, null, 2));
			const tool = new BashTool(makeSession(agentDir));
			await expect(tool.execute("call-proxy-fail", { command: `printf ran > ran-marker.txt` })).rejects.toThrow(
				/proxy/i,
			);
			expect(fs.existsSync(path.join(agentDir, "ran-marker.txt"))).toBe(false);
		} finally {
			await shutdownSecretProxyService(agentDir);
			fs.rmSync(agentDir, { recursive: true, force: true });
		}
	});
});
