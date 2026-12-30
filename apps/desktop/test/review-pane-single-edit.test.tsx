import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import type { RpcClient } from "@musepi/client-core";
import { setLocale, t } from "@musepi/client-core";
import type { SessionEntry } from "@musepi/pi-wire";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ReviewPane } from "../src/plugins/panel-review/ReviewPane";

let root: Root | null = null;
let container: HTMLDivElement | null = null;

function mount(node: React.ReactNode): HTMLDivElement {
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
	act(() => {
		root!.render(node);
	});
	return container;
}

afterEach(() => {
	if (root) {
		act(() => {
			root!.unmount();
		});
		root = null;
	}
	container?.remove();
	container = null;
});

const stubRpc = {
	request: async () => ({}),
} as unknown as RpcClient;

const turnEntries: SessionEntry[] = [
	{
		type: "message",
		id: "u1",
		parentId: null,
		timestamp: "2026-12-30T00:00:00.000Z",
		message: { role: "user", content: [{ type: "text", text: "edit" }], timestamp: 1_700_000_000_000 },
	},
	{
		type: "message",
		id: "a1",
		parentId: "u1",
		timestamp: "2026-12-30T00:00:01.000Z",
		message: {
			role: "assistant",
			content: [{ type: "toolCall", id: "c1", name: "edit", arguments: { content: "[src/foo.ts]\nreplace" } }],
			api: "anthropic-messages",
			provider: "test",
			model: "test",
			usage: {
				input: 0,
				output: 0,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 0,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			},
			stopReason: "toolUse",
			timestamp: 1_700_000_001_000,
		},
	},
	{
		type: "message",
		id: "t1",
		parentId: "a1",
		timestamp: "2026-12-30T00:00:02.000Z",
		message: {
			role: "toolResult",
			toolCallId: "c1",
			toolName: "edit",
			content: [{ type: "text", text: "ok" }],
			details: { path: "src/foo.ts", diff: "@@ -1,1 +1,2 @@\n-a\n+b\n+c" },
			isError: false,
			timestamp: 1_700_000_002_000,
		},
	},
];

describe("ReviewPane single-edit mode", () => {
	it("shows single-edit diff, reveals file at line, and returns to turn review", async () => {
		setLocale("zh-CN");
		const fileEvents: Record<string, unknown>[] = [];
		const onFile = (ev: Event): void => {
			fileEvents.push((ev as CustomEvent<Record<string, unknown>>).detail);
		};
		window.addEventListener("musepi-open-file", onFile);
		try {
			const el = mount(
				<ReviewPane
					rpc={stubRpc}
					cwd="/repo"
					sessionId={null}
					entries={turnEntries}
					reviewRequest={{
						path: "src/bar.ts",
						diff: "@@ -12,1 +12,2 @@\n-old\n+new1\n+new2",
						line: 12,
						nonce: 1,
					}}
					onOpenFile={() => {}}
				/>,
			);
			expect(el.textContent).toContain("bar.ts");
			expect(el.textContent).toContain(`(${t("tools.singleEdit")})`);
			expect(el.textContent).toContain("+2");
			expect(el.textContent).toContain("−1");

			const openBtn = el.querySelector<HTMLButtonElement>(
				`button[aria-label="${t("transcript.turnFilesOpenFile")}"]`,
			);
			expect(openBtn !== null).toBe(true);
			act(() => {
				openBtn!.click();
			});
			expect(fileEvents).toEqual([{ path: "src/bar.ts", line: 12 }]);

			const backBtn = [...el.querySelectorAll<HTMLButtonElement>("button")].find(
				b => b.textContent === t("tools.backToTurnReview"),
			);
			expect(backBtn !== undefined).toBe(true);
			act(() => {
				backBtn!.click();
			});
			expect(el.textContent).toContain("foo.ts");
			expect(el.textContent).not.toContain(`(${t("tools.singleEdit")})`);
		} finally {
			window.removeEventListener("musepi-open-file", onFile);
		}
	});
});
