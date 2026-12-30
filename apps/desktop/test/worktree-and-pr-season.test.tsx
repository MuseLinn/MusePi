import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import type { RpcClient } from "@musepi/client-core";
import { writeSeasonalEnabled, writeSeasonalMode } from "@musepi/client-ui-primitives/client";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { clearPrBoardCaches, PrCenter } from "../src/plugins/pr-board/pr-center";
import { PrBoardPage } from "../src/plugins/pr-board/PrBoardPage";

afterEach(() => {
	document.body.innerHTML = "";
	localStorage.clear();
	clearPrBoardCaches();
});

describe("PrBoardPage seasonal icon, single-row Segmented tabs, and SWR cache", () => {
	it("renders icon-only seasonal glyph and header-row Segmented tabs without redundant toolbar", async () => {
		const rpc = {
			request: async (method: string) => {
				if (method === "workspace.list") return { workspaces: [] };
				if (method === "github.repoList") return { repos: [] };
				return {};
			},
		} as unknown as RpcClient;

		const container = document.createElement("div");
		document.body.appendChild(container);
		const root = createRoot(container);

		writeSeasonalEnabled(true);
		writeSeasonalMode("winter");
		await act(async () => {
			root.render(<PrBoardPage rpc={rpc} onBack={() => {}} />);
		});

		const shell = container.querySelector<HTMLElement>(".gui-prboard-shell");
		const body = container.querySelector<HTMLElement>(".gui-prboard-body");
		const seasonIcon = container.querySelector<HTMLElement>(".gui-prboard-season-icon");
		expect(shell?.dataset.season).toBe("winter");
		expect(body?.dataset.season).toBe("winter");
		expect(Boolean(seasonIcon)).toBe(true);
		// Icon-only: zero text clutter
		expect(seasonIcon?.textContent?.trim()).toBe("");
		// Single header row carries the Segmented PR/Issues switcher
		expect(Boolean(container.querySelector(".gui-workspace-header-actions"))).toBe(true);
		expect(container.querySelector(".gui-pr-toolbar") === null).toBe(true);

		await act(async () => {
			writeSeasonalEnabled(false);
		});
		expect(shell?.dataset.season).toBeUndefined();
		expect(body?.dataset.season).toBeUndefined();
		expect(container.querySelector(".gui-prboard-season-icon") === null).toBe(true);

		await act(async () => {
			root.unmount();
		});
	});

	it("renders cached PR list immediately on remount while revalidating in the background", async () => {
		let resolveSecond: ((v: unknown) => void) | null = null;
		let callCount = 0;
		const rpc = {
			request: (method: string) => {
				if (method === "github.prs") {
					callCount++;
					if (callCount === 1) {
						return Promise.resolve({
							prs: [
								{
									number: 101,
									title: "Cached instant PR",
									state: "OPEN",
									isDraft: false,
									author: { login: "MuseLinn" },
									headRefName: "feat/cache",
									baseRefName: "main",
									createdAt: "2026-12-23T09:00:00Z",
									updatedAt: "2026-12-23T11:00:00Z",
									url: "https://github.com/acme/demo/pull/101",
								},
							],
						});
					}
					return new Promise(resolve => {
						resolveSecond = resolve;
					});
				}
				if (method === "github.prView") return Promise.resolve({ pr: null });
				if (method === "github.authStatus") return Promise.resolve({ authenticated: true, login: "MuseLinn" });
				return Promise.resolve({});
			},
		} as unknown as RpcClient;

		const container = document.createElement("div");
		document.body.appendChild(container);
		const root = createRoot(container);

		await act(async () => {
			root.render(<PrCenter rpc={rpc} cwd="/repo" repoSlug="acme/demo" hideToolbar />);
			await Promise.resolve();
			await Promise.resolve();
		});
		expect(container.textContent).toContain("Cached instant PR");

		await act(async () => {
			root.unmount();
		});
		const root2 = createRoot(container);
		// Second mount receives a pending RPC, yet MUST display the cached row instantly!
		await act(async () => {
			root2.render(<PrCenter rpc={rpc} cwd="/repo" repoSlug="acme/demo" hideToolbar />);
		});
		expect(container.textContent).toContain("Cached instant PR");

		resolveSecond?.({ prs: [] });
		await act(async () => {
			await Promise.resolve();
			root2.unmount();
		});
	});

	it("renders GitHub user avatar img and MusePi brand mark for musepibot[bot]", async () => {
		const rpc = {
			request: (method: string) => {
				if (method === "github.prs") {
					return Promise.resolve({
						prs: [
							{
								number: 1,
								title: "Bot PR",
								state: "OPEN",
								isDraft: false,
								author: { login: "musepibot[bot]" },
								headRefName: "bot/fix",
								baseRefName: "main",
								createdAt: "2026-12-23T09:00:00Z",
								updatedAt: "2026-12-23T11:00:00Z",
								url: "https://github.com/acme/demo/pull/1",
							},
							{
								number: 2,
								title: "Human PR",
								state: "OPEN",
								isDraft: false,
								author: { login: "MuseLinn" },
								headRefName: "feat/human",
								baseRefName: "main",
								createdAt: "2026-12-23T09:00:00Z",
								updatedAt: "2026-12-23T10:00:00Z",
								url: "https://github.com/acme/demo/pull/2",
							},
						],
					});
				}
				if (method === "github.prView") return Promise.resolve({ pr: null });
				if (method === "github.authStatus") return Promise.resolve({ authenticated: true, login: "MuseLinn" });
				return Promise.resolve({});
			},
		} as unknown as RpcClient;

		const container = document.createElement("div");
		document.body.appendChild(container);
		const root = createRoot(container);

		await act(async () => {
			root.render(<PrCenter rpc={rpc} cwd="/repo" repoSlug="acme/demo" hideToolbar />);
			await Promise.resolve();
			await Promise.resolve();
		});

		const botAvatar = container.querySelector<HTMLImageElement>("img.gui-pr-avatar--bot-img");
		const humanAvatar = [...container.querySelectorAll<HTMLImageElement>("img.gui-pr-avatar--img")].find(
			img => img.getAttribute("src") === "https://github.com/MuseLinn.png?size=64",
		);
		expect(Boolean(botAvatar)).toBe(true);
		expect(botAvatar?.getAttribute("src")).toBe("https://avatars.githubusercontent.com/in/6286636?v=4");
		expect(Boolean(humanAvatar)).toBe(true);

		// Error fallback degrades cleanly to the MusePi brand badge (π).
		await act(async () => {
			botAvatar?.dispatchEvent(new Event("error"));
		});
		const fallbackBot = container.querySelector(".gui-pr-avatar--bot");
		expect(Boolean(fallbackBot)).toBe(true);
		expect(fallbackBot?.textContent?.trim()).toBe("π");

		await act(async () => {
			root.unmount();
		});
	});

	test("classifies review agents, test file paths, and check elapsed durations", async () => {
		const { formatElapsedDuration, isReviewAgentLogin, isTestFilePath } =
			await import("../src/plugins/pr-board/pr-center");
		expect(isReviewAgentLogin("musepibot[bot]")).toBe(true);
		expect(isReviewAgentLogin("copilot-pull-request-reviewer")).toBe(true);
		expect(isReviewAgentLogin("chatgpt-codex-connector")).toBe(true);
		expect(isReviewAgentLogin("MuseLinn")).toBe(false);

		expect(isTestFilePath("apps/desktop/test/foo.test.tsx")).toBe(true);
		expect(isTestFilePath("packages/core/src/__tests__/bar.ts")).toBe(true);
		expect(isTestFilePath("scripts/helper_test.go")).toBe(true);
		expect(isTestFilePath("apps/desktop/src/app.tsx")).toBe(false);

		expect(
			formatElapsedDuration([
				{ startedAt: "2026-12-23T12:00:00Z", completedAt: "2026-12-23T12:00:40Z" },
				{ startedAt: "2026-12-23T12:00:10Z", completedAt: "2026-12-23T12:01:37Z" },
			]),
		).toBe("01:37");
		expect(formatElapsedDuration([])).toBeNull();
	});
});
