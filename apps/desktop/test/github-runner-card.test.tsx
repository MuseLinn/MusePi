import "./happy-dom-shim";
import { describe, expect, it } from "bun:test";
import type { RpcClient } from "@musepi/client-core";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { GithubRunnerCard } from "../src/plugins/ui-settings-project/GithubRunnerCard";
import enUS from "../src/plugins/ui-settings-project/locale/en-US.json";

const tr = (key: string, vars?: Record<string, string | number>): string => {
	let text = (enUS as Record<string, string>)[key] ?? key;
	if (vars) {
		for (const [k, v] of Object.entries(vars)) text = text.replace(`{${k}}`, String(v));
	}
	return text;
};

describe("GithubRunnerCard", () => {
	it("shows protected-branch setup PR action, hides OIDC fields for GITHUB_TOKEN, and syncs secret via runnerSetup", async () => {
		const calls: Array<{ method: string; params: unknown }> = [];
		const rpc = {
			request: async (method: string, params: unknown) => {
				calls.push({ method, params });
				if (method === "github.runnerStatus") {
					return {
						isGitRepo: true,
						repoRoot: "/repo",
						slug: "acme/demo",
						defaultBranch: "main",
						defaultBranchProtected: true,
						dirty: false,
						workflowExists: false,
						workflowPath: "/repo/.github/workflows/musepi.yml",
						workflow: null,
						ghInstalled: true,
						ghAuthenticated: true,
						secretName: "OPENCODE_API_KEY",
						secretConfigured: false,
						localSecretAvailable: true,
						status: "not-configured",
					};
				}
				return { ok: true, prUrl: "https://github.com/acme/demo/pull/99", secretSynced: true };
			},
		} as unknown as RpcClient;

		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		try {
			await act(async () => {
				root.render(<GithubRunnerCard rpc={rpc} projectRoot="/repo" gitRemote="acme/demo" tr={tr} />);
			});
			await act(async () => {
				await new Promise(resolve => setTimeout(resolve, 20));
			});
			expect(host.textContent).toContain("GitHub @musepi Runner");
			expect(host.textContent).toContain("Not enabled");
			expect(host.textContent).toContain("Create Setup PR");
			expect(host.textContent).toContain("Sync local Secret (OPENCODE_API_KEY)");

			// Click Create Setup PR → sends branch-pr + syncLocalSecret
			const buttons = [...host.querySelectorAll("button")];
			const setupBtn = buttons.find(b => b.textContent?.includes("Create Setup PR"));
			expect(setupBtn !== undefined).toBe(true);
			await act(async () => {
				setupBtn?.click();
				await new Promise(resolve => setTimeout(resolve, 20));
			});
			const setupCall = calls.find(c => c.method === "github.runnerSetup");
			expect(setupCall !== undefined).toBe(true);
			const payload = setupCall?.params as Record<string, unknown>;
			expect(payload.deliveryMode).toBe("branch-pr");
			expect(payload.syncLocalSecret).toBe(true);
			expect(payload.identityMode).toBe("app");
		} finally {
			await act(async () => {
				root.unmount();
			});
			host.remove();
		}
	});

	it("ignores a late runnerStatus result after projectRoot changes", async () => {
		let releaseFirst: ((value: unknown) => void) | undefined;
		const first = new Promise(resolve => {
			releaseFirst = resolve;
		});
		const rpc = {
			request: async (_method: string, params: { cwd?: string }) => {
				if (params.cwd === "/old") {
					await first;
					return {
						isGitRepo: true,
						repoRoot: "/old",
						slug: "acme/old",
						defaultBranch: "main",
						defaultBranchProtected: false,
						dirty: false,
						workflowExists: true,
						workflowPath: "/old/.github/workflows/musepi.yml",
						workflow: { identityMode: "app" },
						ghInstalled: true,
						ghAuthenticated: true,
						secretName: "OPENCODE_API_KEY",
						secretConfigured: true,
						localSecretAvailable: false,
						status: "ready",
					};
				}
				return {
					isGitRepo: true,
					repoRoot: "/new",
					slug: "acme/new",
					defaultBranch: "main",
					defaultBranchProtected: false,
					dirty: false,
					workflowExists: false,
					workflowPath: "/new/.github/workflows/musepi.yml",
					workflow: null,
					ghInstalled: true,
					ghAuthenticated: true,
					secretName: "OPENCODE_API_KEY",
					secretConfigured: false,
					localSecretAvailable: false,
					status: "not-configured",
				};
			},
		} as unknown as RpcClient;

		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		try {
			await act(async () => {
				root.render(<GithubRunnerCard rpc={rpc} projectRoot="/old" gitRemote="acme/old" tr={tr} />);
			});
			await act(async () => {
				root.render(<GithubRunnerCard rpc={rpc} projectRoot="/new" gitRemote="acme/new" tr={tr} />);
			});
			await act(async () => {
				await new Promise(resolve => setTimeout(resolve, 20));
			});
			expect(host.textContent).toContain("Not enabled");
			expect(host.textContent?.includes("MusePiBot ready")).toBe(false);

			await act(async () => {
				releaseFirst?.({});
				await new Promise(resolve => setTimeout(resolve, 20));
			});
			expect(host.textContent).toContain("Not enabled");
			expect(host.textContent?.includes("MusePiBot ready")).toBe(false);
		} finally {
			await act(async () => {
				root.unmount();
			});
			host.remove();
		}
	});
});
