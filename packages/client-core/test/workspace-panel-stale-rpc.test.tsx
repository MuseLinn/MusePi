import { afterAll, afterEach, describe, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { WorkspacePanel } from "../src/components/panels/WorkspacePanel";
import type { SessionClient } from "../src/lib/client";

GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

afterAll(() => {
	void GlobalRegistrator.unregister();
});

const roots: Root[] = [];

afterEach(() => {
	while (roots.length > 0) {
		const root = roots.pop();
		if (root) act(() => root.unmount());
	}
	document.body.innerHTML = "";
});

describe("WorkspacePanel stale RPC", () => {
	it("ignores a late git.status result after cwd changes", async () => {
		let releaseFirst: ((value: unknown) => void) | undefined;
		const first = new Promise(resolve => {
			releaseFirst = resolve;
		});
		const client = {
			rpc: async (method: string, params?: { cwd?: string | null }) => {
				if (method !== "git.status") return {};
				if (params?.cwd === "/old") {
					await first;
					return { branch: "stale-branch", staged: [], unstaged: [], untracked: [] };
				}
				return { branch: "fresh-branch", staged: [], unstaged: [], untracked: [] };
			},
		} as unknown as SessionClient;

		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		roots.push(root);

		await act(async () => {
			root.render(<WorkspacePanel client={client} cwd="/old" readOnly={false} />);
		});
		await act(async () => {
			root.render(<WorkspacePanel client={client} cwd="/new" readOnly={false} />);
		});
		await act(async () => {
			await new Promise(resolve => setTimeout(resolve, 20));
		});
		expect(host.textContent).toContain("fresh-branch");
		expect(host.textContent?.includes("stale-branch")).toBe(false);

		await act(async () => {
			releaseFirst?.({});
			await new Promise(resolve => setTimeout(resolve, 20));
		});
		expect(host.textContent).toContain("fresh-branch");
		expect(host.textContent?.includes("stale-branch")).toBe(false);
	});
});
