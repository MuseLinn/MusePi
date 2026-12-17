import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import { setLocale } from "@musepi/client-core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { RpcClient } from "../src/lib/rpc";
import { ArtifactsPage } from "../src/plugins/panel-artifacts/page";

const roots: Array<{ root: Root; host: HTMLElement }> = [];

afterEach(async () => {
	for (const { root, host } of roots.splice(0)) {
		await act(async () => root.unmount());
		host.remove();
	}
});

const ARTIFACTS = [
	{
		dir: "artifacts/release-notes",
		dirName: "release-notes",
		title: "Release notes",
		entry: "index.md",
		kind: "page",
		renderer: "markdown",
		description: "December release notes",
	},
	{
		dir: "artifacts/dashboard",
		dirName: "dashboard",
		title: "Team dashboard",
		entry: "index.html",
		kind: "page",
		renderer: "html",
		description: "Team status at a glance",
	},
];

function makeRpc(
	list: typeof ARTIFACTS,
	calls: Array<{ method: string; params?: Record<string, unknown> }> = [],
): RpcClient {
	return {
		request: async (method: string, params?: Record<string, unknown>) => {
			calls.push({ method, params });
			if (method === "artifact.list") return { rootPath: "/w", truncated: false, artifacts: list };
			if (method === "artifact.read") return { text: "# Release notes\n\nBody text.", truncated: false };
			return {};
		},
	} as unknown as RpcClient;
}

async function flush(): Promise<void> {
	await act(async () => {
		await Bun.sleep(5);
	});
}

async function until(probe: () => boolean, label: string): Promise<void> {
	for (let index = 0; index < 100; index++) {
		if (probe()) return;
		await flush();
	}
	throw new Error(`until(${label}): condition never became true`);
}

async function renderPage(list: typeof ARTIFACTS, calls?: Array<{ method: string; params?: Record<string, unknown> }>) {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	roots.push({ root, host });
	await act(async () => {
		root.render(<ArtifactsPage rpc={makeRpc(list, calls)} cwd="/w" onBack={() => {}} />);
	});
	await flush();
	return host;
}

describe("ArtifactsPage library layout", () => {
	it("keeps the list column and the detail column as the only two children of the body (empty state)", async () => {
		setLocale("en-US");
		const host = await renderPage([]);
		await until(() => host.querySelector(".gui-art-page-body") !== null, "artifacts body");
		const body = host.querySelector<HTMLElement>(".gui-art-page-body")!;
		expect(body.children.length).toBe(2);
		expect(body.children[0]?.classList.contains("gui-art-page-list")).toBe(true);
		expect(body.children[1]?.classList.contains("gui-art-page-detail")).toBe(true);
		// Empty list state lives in the list column; the detail column offers its own hint.
		expect(host.querySelector(".gui-art-page-list .gui-art-session-empty") !== null).toBe(true);
		expect(host.querySelector(".gui-art-page-detail .gui-art-page-empty") !== null).toBe(true);
		expect(host.querySelectorAll(".gui-art-card").length).toBe(0);
	});

	it("lists artifacts beside the detail column and opens a preview without adding a gutter element", async () => {
		setLocale("en-US");
		const calls: Array<{ method: string; params?: Record<string, unknown> }> = [];
		const host = await renderPage(ARTIFACTS, calls);
		await until(() => host.querySelector(".gui-art-card") !== null, "artifact cards");
		expect(host.querySelectorAll(".gui-art-card").length).toBe(2);
		const body = host.querySelector<HTMLElement>(".gui-art-page-body")!;
		expect(body.children.length).toBe(2);

		await act(async () => host.querySelector<HTMLElement>(".gui-art-card")!.click());
		await until(() => host.querySelector(".gui-art-viewer-title") !== null, "artifact viewer");
		expect(
			calls.some(call => call.method === "artifact.read" && call.params?.dir === "artifacts/release-notes"),
		).toBe(true);
		expect(host.querySelector(".gui-art-page-detail .gui-art-viewer") !== null).toBe(true);
		expect(host.querySelector(".gui-art-viewer-title")?.textContent).toBe("Release notes");
		// Selecting an artifact never inserts a spacer/gutter node between the columns.
		expect(body.children.length).toBe(2);
	});
});
