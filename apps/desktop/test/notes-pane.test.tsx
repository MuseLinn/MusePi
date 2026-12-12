import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import { setLocale, t } from "@musepi/client-core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { RpcClient } from "../src/lib/rpc";
import { NotesPane } from "../src/plugins/panel-notes/NotesPane";

const roots: Array<{ root: Root; host: HTMLElement }> = [];

afterEach(async () => {
	for (const { root, host } of roots.splice(0)) {
		await act(async () => root.unmount());
		host.remove();
	}
});

function makeRpc(): RpcClient {
	return {
		request: async (method: string) => {
			if (method === "notes.list") return { notes: [] };
			if (method === "plans.list") return { plans: [] };
			if (method === "todos.list") return { todos: [] };
			if (method === "memory.entries") return { supported: false, entries: [] };
			if (method === "memory.journal") return { supported: false, batches: [] };
			return {};
		},
	} as unknown as RpcClient;
}

async function flush(): Promise<void> {
	await act(async () => {
		await Promise.resolve();
		await Promise.resolve();
	});
}

describe("NotesPane empty project", () => {
	it("hides zero count badges and centers the empty desk", async () => {
		setLocale("en-US");
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		roots.push({ root, host });
		await act(async () => {
			root.render(<NotesPane rpc={makeRpc()} cwd="/w" sessionId={null} />);
		});
		await flush();

		// Zero badges are noise in the narrow tab strip: with every section
		// empty, no count pill renders at all.
		expect(host.querySelectorAll(".gui-knowledge-tab-count").length).toBe(0);
		// The empty desk is the shared pane-empty shape, not a bordered strip.
		expect(host.querySelectorAll(".gui-knowledge-empty").length).toBe(1);
		expect(host.textContent).toContain(t("general.noNotesYet"));
		// The composer is a one-line auto-growing field now, not a fixed box.
		const composer = host.querySelector<HTMLTextAreaElement>(".gui-notes-composer-input");
		expect(composer === null).toBe(false);
		expect(composer?.getAttribute("rows")).toBe("1");
		expect(host.querySelectorAll(".gui-notes-resize-y").length).toBe(0);
	});
});
