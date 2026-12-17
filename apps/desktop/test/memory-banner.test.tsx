import "./happy-dom-shim";
import { afterAll, afterEach, describe, expect, it } from "bun:test";
import { getLocaleSnapshot, setLocale } from "@musepi/client-core";
import { PromptProvider } from "@musepi/client-core/src/lib/prompt-dialog";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import MemorySettingsPage from "../src/plugins/memory/page";

/**
 * W466: the memory tab's live status is a top banner (icon, backend/state,
 * key numbers, meta, maintenance actions) above the backend schema and
 * workspace browser. Every previously shown fact/action stays reachable and
 * the old separate counter grid is gone; a view action still runs its RPC and
 * prints its output in place.
 */

const previousLocale = getLocaleSnapshot();
setLocale("zh-CN");

const mounted = new Set<Root>();

afterAll(() => setLocale(previousLocale));

async function flush(frames = 8): Promise<void> {
	await act(async () => {
		for (let index = 0; index < frames; index++) await Bun.sleep(10);
	});
}

afterEach(async () => {
	for (const root of mounted) await act(async () => root.unmount());
	mounted.clear();
	document.body.innerHTML = "";
});

const status = {
	id: "local",
	status: {
		backend: "local",
		active: true,
		writable: true,
		searchable: true,
		scope: "workspace",
		workingCount: 42,
		episodicCount: 128,
		tripleCount: 7,
		projectLessons: 3,
		globalLessons: 4,
		lastMemory: "today 10:24 · release checklist",
		lastRecall: true,
		summaryBytes: 18_432,
		database: "/home/universe/.musepi/memory/local.db",
		message: "local memory backend ready",
		error: "",
		capabilities: { stats: true, diagnose: true, queue: true, clearGlobal: true },
	},
};

function makeRpc(calls: Array<{ method: string; params: unknown }>) {
	return {
		request: async (method: string, params?: unknown) => {
			calls.push({ method, params });
			if (method === "memory.status") return status;
			if (method === "settings.schema") {
				return {
					memory: [
						{
							key: "memory.backend",
							type: "enum",
							default: "local",
							ui: {
								tab: "memory",
								group: "后端",
								label: "记忆后端",
								description: "选择记忆存储后端。",
								options: [
									{ value: "local", label: "本地摘要" },
									{ value: "off", label: "已关闭" },
								],
							},
						},
					],
				};
			}
			if (method === "settings.get") return { "memory.backend": "local" };
			if (method === "memory.workspace")
				return {
					root: "/home/universe/.musepi/memory/workspace",
					slug: "app",
					workspaces: ["app"],
					files: [{ name: "MEMORY.md", size: 120, mtimeMs: Date.now() - 60_000 }],
				};
			if (method === "memory.view") return { text: "working memory\n- release checklist" };
			return {};
		},
		addEventListener: () => () => {},
	} as never;
}

async function mount(ui: React.ReactNode): Promise<HTMLElement> {
	const container = document.createElement("div");
	document.body.append(container);
	const root = createRoot(container);
	mounted.add(root);
	await act(async () => root.render(ui));
	await flush();
	return container;
}

describe("memory settings status banner (W466)", () => {
	it("renders live status as the top banner above backend schema and workspace browser", async () => {
		const calls: Array<{ method: string; params: unknown }> = [];
		const container = await mount(
			<PromptProvider>
				<MemorySettingsPage rpc={makeRpc(calls)} />
			</PromptProvider>,
		);
		const banner = container.querySelector<HTMLElement>("[data-memory-banner]")!;
		expect(banner !== null).toBe(true);
		const maintenance = container.querySelector<HTMLElement>(".gui-memory-maintenance")!;
		const backend = container.querySelector<HTMLElement>(".gui-memory-backend-page")!;
		const workspace = container.querySelector<HTMLElement>(".gui-memory-workspace")!;
		expect(Boolean(maintenance.compareDocumentPosition(backend) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
		expect(Boolean(backend.compareDocumentPosition(workspace) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
		expect(container.querySelector(".gui-memory-status-grid") === null).toBe(true);
		// Icon + backend + state pills.
		expect(banner.querySelector(".gui-memory-banner-icon svg") !== null).toBe(true);
		expect(banner.querySelector(".gui-memory-backend")?.textContent).toBe("本地摘要");
		expect(banner.textContent).toContain("运行中");
		expect(banner.dataset.memoryActive).toBe("true");
		// Every previously displayed fact/metric is still present, as compact
		// label/value pairs rather than a grid table.
		const metrics = [...banner.querySelectorAll<HTMLElement>("[data-memory-metric]")].map(node => node.textContent);
		expect(metrics.length).toBe(6);
		expect(metrics.join(" ")).toContain("18.0 KB");
		expect(metrics.join(" ")).toContain("42");
		expect(metrics.join(" ")).toContain("128");
		expect(metrics.join(" ")).toContain("7");
		const meta = [...banner.querySelectorAll<HTMLElement>("[data-memory-meta]")].map(node => node.textContent);
		expect(meta.join(" ")).toContain("today 10:24");
		expect(meta.join(" ")).toContain("workspace");
		expect(meta.join(" ")).toContain("/home/universe/.musepi/memory/local.db");
		// Every original maintenance action is present and keyboard-reachable.
		const actions = [...banner.querySelectorAll<HTMLButtonElement>("button.gui-memory-action")];
		expect(actions.length).toBe(6);
		expect(actions.map(button => button.textContent?.trim())).toEqual([
			"立即整合",
			"查看说明",
			"统计",
			"诊断",
			"清空跨项目经验",
			"清空记忆",
		]);
		expect(actions[0]?.classList.contains("gui-memory-action--primary")).toBe(true);
		// The banner is accessible as a labelled status action group; the icon
		// is decorative.
		expect(banner.querySelector(".gui-memory-banner-icon")?.getAttribute("aria-hidden")).toBe("true");
		expect(banner.querySelector("[role='group']") !== null).toBe(true);
		// Schema card follows inside the page, not swallowed by the banner.
		expect(backend.querySelector("[data-setting-key='memory.backend']") !== null).toBe(true);
	});

	it("runs a maintenance view action and prints its output below the banner", async () => {
		const calls: Array<{ method: string; params: unknown }> = [];
		const container = await mount(
			<PromptProvider>
				<MemorySettingsPage rpc={makeRpc(calls)} />
			</PromptProvider>,
		);
		const view = [...container.querySelectorAll<HTMLButtonElement>("button.gui-memory-action")].find(
			button => button.textContent?.trim() === "查看说明",
		)!;
		await act(async () => view.click());
		await flush(8);
		expect(calls.some(call => call.method === "memory.view")).toBe(true);
		const output = container.querySelector<HTMLElement>(".gui-memory-output");
		expect(output !== null).toBe(true);
		expect(output?.textContent).toContain("working memory");
	});

	it("shows the error state instead of a stale/blank card when memory.status fails", async () => {
		const failing = {
			request: async (method: string) => {
				if (method === "memory.status") throw new Error("backend offline");
				return {};
			},
			addEventListener: () => () => {},
		} as never;
		const container = await mount(
			<PromptProvider>
				<MemorySettingsPage rpc={failing} />
			</PromptProvider>,
		);
		await flush(8);
		expect(container.querySelector("[data-memory-banner]") === null).toBe(true);
		expect(container.querySelector(".gui-memory-banner-error")?.textContent).toContain("backend offline");
	});
});
