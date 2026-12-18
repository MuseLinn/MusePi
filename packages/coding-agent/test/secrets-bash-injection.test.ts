import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setActiveGitAccount, upsertGitAccount } from "../src/daemon/git-accounts";
import { setGitTokenVaultForTests } from "../src/daemon/git-token-vault";
import { AgentSecretStore } from "../src/secrets/agent-store";
import type { ToolSession } from "../src/tools";
import { BashTool } from "../src/tools/bash";
import { createMemoryGitTokenVault } from "./helpers/memory-git-token-vault";

beforeAll(() => {
	setGitTokenVaultForTests(createMemoryGitTokenVault());
});

afterAll(() => {
	setGitTokenVaultForTests(null);
});

const VALUE = "sk-super-secret-123";

function makeSession(agentDir: string, cwd: string = agentDir): ToolSession {
	return {
		cwd,
		hasUI: false,
		skills: [],
		getSessionFile: () => null,
		getSessionId: () => "session-1",
		settings: {
			getAgentDir: () => agentDir,
			get(key: string) {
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

describe("bash agent-secret injection", () => {
	it("injects stored values into the child env and scrubs them from the result", async () => {
		const dir = mkdtempSync(join(tmpdir(), "musepi-agent-bash-"));
		const store = new AgentSecretStore(dir);
		await store.set("API_TOKEN", VALUE, "curl the API");

		const tool = new BashTool(makeSession(dir));
		const result = await tool.execute("call-secret-env", {
			command: `printf '%s' "$MUSEPI_SECRET_API_TOKEN"`,
		});
		const text = textOf(result);

		expect(text).toContain("[secret:API_TOKEN]");
		expect(text).not.toContain(VALUE);
		expect(JSON.stringify(result)).not.toContain(VALUE);
		// The value never enters the daemon process environment.
		expect(process.env.MUSEPI_SECRET_API_TOKEN).toBeUndefined();
	});

	it("stored values win over a model-supplied env entry of the same name", async () => {
		const dir = mkdtempSync(join(tmpdir(), "musepi-agent-bash-"));
		const store = new AgentSecretStore(dir);
		await store.set("API_TOKEN", VALUE, "curl the API");

		const tool = new BashTool(makeSession(dir));
		const result = await tool.execute("call-secret-override", {
			command: `printf '%s' "$MUSEPI_SECRET_API_TOKEN"`,
			env: { MUSEPI_SECRET_API_TOKEN: "caller-supplied-value" },
		});
		const text = textOf(result);

		expect(text).toContain("[secret:API_TOKEN]");
		expect(text).not.toContain("caller-supplied-value");
		expect(text).not.toContain(VALUE);
	});

	it("injects the active GitHub account for the origin host into bash without leaking it (W528)", async () => {
		const agentDir = mkdtempSync(join(tmpdir(), "musepi-agent-bash-gh-"));
		const repo = mkdtempSync(join(tmpdir(), "musepi-agent-bash-repo-"));
		spawnSync("git", ["init", "-q"], { cwd: repo });
		spawnSync("git", ["remote", "add", "origin", "https://github.com/acme/repo.git"], { cwd: repo });
		const activeToken = "ghp_active_bot_token_1234567890";
		const otherToken = "ghp_other_human_token_999999";
		const bot = upsertGitAccount(
			{ host: "github.com", kind: "github", token: activeToken, login: "bot", userId: 42 },
			agentDir,
		);
		upsertGitAccount({ host: "github.com", kind: "github", token: otherToken, login: "human" }, agentDir);
		setActiveGitAccount(bot.id, agentDir);

		const envBefore = process.env.GH_TOKEN;
		const tool = new BashTool(makeSession(agentDir, repo));
		const result = await tool.execute("call-gh-env", { command: `printf '%s' "$GH_TOKEN"` });
		const text = textOf(result);
		expect(text).toContain("[secret:GITHUB_TOKEN]");
		expect(text).not.toContain(activeToken);
		expect(text).not.toContain(otherToken);
		// The value never enters the daemon process environment.
		expect(process.env.GH_TOKEN).toBe(envBefore);

		// Active account wins over a model-supplied GH_TOKEN, and only the
		// active token's length is visible.
		const lenResult = await tool.execute("call-gh-env-len", {
			command: `printf 'len=%s' "\${#GH_TOKEN}"`,
			env: { GH_TOKEN: "caller-wrong-token-123" },
		});
		expect(textOf(lenResult)).toContain(`len=${activeToken.length}`);

		// git HTTPS auth rides GIT_CONFIG_* in the same child env, and its
		// base64 value is redacted from output too.
		const gitResult = await tool.execute("call-gh-git-env", {
			command: `printf '%s|%s' "$GIT_CONFIG_KEY_0" "$GIT_CONFIG_VALUE_0"`,
		});
		const gitText = textOf(gitResult);
		expect(gitText).toContain("http.https://github.com/.extraheader");
		expect(gitText).toContain("[secret:GITHUB_TOKEN]");
		expect(gitText).not.toContain(Buffer.from(`x-access-token:${activeToken}`, "utf8").toString("base64"));
	});
});
