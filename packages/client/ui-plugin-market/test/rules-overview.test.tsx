import { afterEach, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { RpcClient } from "@musepi/client-core";
import { setLocale } from "@musepi/client-core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { RulesOverviewPane } from "../src/client/RulesOverviewPane";

if (typeof document === "undefined") {
	GlobalRegistrator.register();
}

describe("RulesOverviewPane", () => {
	let host: HTMLDivElement | null = null;
	let root: Root | null = null;

	afterEach(() => {
		if (root) {
			act(() => root!.unmount());
			root = null;
		}
		host?.remove();
		host = null;
		setLocale("en-US");
	});

	test("aggregates context.list files and plugin-declared rules with lazy fs.read preview", async () => {
		setLocale("zh-CN");
		const reads: string[] = [];
		const counts: number[] = [];
		const rpc = {
			request: async (method: string, params?: unknown) => {
				if (method === "context.list") {
					return {
						contexts: [
							{ path: "/repo/AGENTS.md", name: "AGENTS.md", rel: "AGENTS.md", level: "project", depth: 0 },
						],
					};
				}
				if (method === "extensions.list") {
					return {
						extensions: [
							{
								id: "re-craft",
								name: "re-craft",
								displayName: "RE & Craft Studio",
								declared: {
									items: { skills: [], mcpServers: [], rules: ["clean-room"] },
									ruleDetails: [
										{
											name: "clean-room",
											description: "No copied pseudocode",
											filePath: "/plugins/re-craft/rules/clean-room.md",
										},
									],
								},
							},
						],
						components: [],
					};
				}
				if (method === "fs.read") {
					const p = (params as { path: string }).path;
					reads.push(p);
					return { content: "# Repo Rules\nFollow strict checks." };
				}
				return {};
			},
			addEventListener: () => () => {},
		} as unknown as RpcClient;

		host = document.createElement("div");
		document.body.appendChild(host);
		root = createRoot(host);

		await act(async () => {
			root!.render(<RulesOverviewPane rpc={rpc} onCountChange={n => counts.push(n)} />);
		});
		await act(async () => {
			await new Promise(resolve => setTimeout(resolve, 20));
		});

		expect(host.textContent).toContain("AGENTS.md");
		expect(host.textContent).toContain("clean-room");
		expect(host.textContent).toContain("RE & Craft Studio");
		expect(counts.at(-1)).toBe(2);

		// Expand AGENTS.md card -> lazy fs.read fires once.
		const firstSummary = host.querySelector<HTMLButtonElement>(".gui-rule-summary")!;
		await act(async () => firstSummary.click());
		await act(async () => {
			await new Promise(resolve => setTimeout(resolve, 20));
		});
		expect(reads).toEqual(["/repo/AGENTS.md"]);
		expect(host.textContent).toContain("Follow strict checks.");
	});
});
