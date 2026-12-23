import { afterAll, afterEach, describe, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { WorkspaceEntry } from "@musepi/pi-wire";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { FilePanel } from "../src/components/panels/FilePanel";
import { WorkspacePanel } from "../src/components/panels/WorkspacePanel";
import type { SessionClient } from "../src/lib/client";

GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;

afterEach(async () => {
	if (root) await act(async () => root?.unmount());
	root = null;
	document.body.innerHTML = "";
});

afterAll(() => {
	void GlobalRegistrator.unregister();
});

async function mount(node: ReturnType<typeof FilePanel> | ReturnType<typeof WorkspacePanel>): Promise<HTMLElement> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
	await act(async () => {
		root?.render(node);
	});
	await act(async () => {});
	return host;
}

describe("workspace list windowing", () => {
	it("mounts only a window of a long peer file tree", async () => {
		const entries: WorkspaceEntry[] = Array.from({ length: 80 }, (_, index) => ({
			name: `file-${index + 1}.txt`,
			path: `file-${index + 1}.txt`,
			isDir: false,
			size: 1,
			mtime: 1,
			depth: 0,
		}));
		const client = {
			rpc: async (method: string) => {
				if (method === "workspace.tree") return { rootPath: "/work", truncated: false, entries };
				return {};
			},
		} as unknown as SessionClient;
		const host = await mount(<FilePanel client={client} cwd="/work" readOnly />);
		const labels = [...host.querySelectorAll("button")].map(node => node.textContent);
		expect(labels.includes("file-1.txt")).toBe(true);
		expect(labels.includes("file-80.txt")).toBe(false);
		expect(labels.filter(label => label?.startsWith("file-")).length).toBeLessThan(40);
	});

	it("mounts only a window of a long changes list", async () => {
		const unstaged = Array.from({ length: 80 }, (_, index) => ({
			path: `src/file-${index + 1}.ts`,
			status: "M",
		}));
		const client = {
			rpc: async (method: string) => {
				if (method === "git.status") {
					return { branch: "main", staged: [], unstaged, untracked: [], added: 1, deleted: 0 };
				}
				return {};
			},
		} as unknown as SessionClient;
		const host = await mount(<WorkspacePanel client={client} cwd="/work" readOnly />);
		const paths = [...host.querySelectorAll(".sh-changes-path")].map(node => node.textContent);
		expect(paths.includes("src/file-1.ts")).toBe(true);
		expect(paths.includes("src/file-80.ts")).toBe(false);
		expect(paths.length).toBeLessThan(40);
	});
});
