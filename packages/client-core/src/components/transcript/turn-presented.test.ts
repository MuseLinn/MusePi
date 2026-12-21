import { describe, expect, it } from "bun:test";
import { PRESENTED_DELIVERABLES_TYPE } from "../../tool-render/presented.js";
import { collectTurnPresented, mergePresentedFiles, presentedEntryFiles } from "./turn-presented.js";

describe("collectTurnPresented", () => {
	it("collects successful present results and keeps the last duplicate description", () => {
		const blocks = [
			{ type: "text", text: "working" },
			{ type: "toolCall", id: "a", name: "present", arguments: { files: [] } },
			{ type: "toolCall", id: "b", name: "present", arguments: { files: [] } },
			{ type: "toolCall", id: "c", name: "write", arguments: { file_path: "x" } },
		];
		const results = new Map([
			["a", { details: { files: [{ path: "/w/a.md", description: "First" }, { path: "/w/b.md" }] } }],
			["b", { details: { files: [{ path: "/w/a.md", description: "Updated" }] } }],
		]);
		expect(collectTurnPresented(blocks, id => results.get(id))).toEqual([
			{ path: "/w/a.md", description: "Updated" },
			{ path: "/w/b.md" },
		]);
	});

	it("ignores failed results and non-present tools", () => {
		const blocks = [
			{ type: "toolCall", id: "a", name: "present", arguments: { files: [{ path: "/w/a.md" }] } },
			{ type: "toolCall", id: "b", name: "write", arguments: { file_path: "/w/b.md" } },
		];
		const results = new Map([["a", { isError: true, details: { files: [{ path: "/w/a.md" }] } }]]);
		expect(collectTurnPresented(blocks, id => results.get(id))).toEqual([]);
	});

	it("collects present files from run_code subCalls (and legacy presentedFiles) while ignoring failed calls", () => {
		const blocks = [
			{ type: "toolCall", id: "rc-sub", name: "run_code", arguments: { code: "await tools.present(...)" } },
			{ type: "toolCall", id: "rc-legacy", name: "run_code", arguments: { code: "await tools.present(...)" } },
			{ type: "toolCall", id: "rc-err", name: "run_code", arguments: { code: "throw new Error()" } },
		];
		const results = new Map([
			[
				"rc-sub",
				{
					details: {
						subCalls: [
							{
								toolCallId: "js-present-1",
								name: "present",
								args: { files: [{ path: "D:\\Projects\\usagi-avatars\\usagi-1.png" }] },
								result: {
									isError: false,
									details: {
										files: [{ path: "D:\\Projects\\usagi-avatars\\usagi-1.png", description: "Happy" }],
									},
								},
							},
							{
								toolCallId: "js-present-err",
								name: "present",
								args: { files: [{ path: "D:\\Projects\\usagi-avatars\\bad.png" }] },
								result: {
									isError: true,
									details: { files: [{ path: "D:\\Projects\\usagi-avatars\\bad.png" }] },
								},
							},
						],
					},
				},
			],
			[
				"rc-legacy",
				{
					details: {
						presentedFiles: [{ path: "D:\\Projects\\usagi-avatars\\usagi-2.png" }],
					},
				},
			],
			[
				"rc-err",
				{
					isError: true,
					details: { presentedFiles: [{ path: "D:\\Projects\\usagi-avatars\\ignored.png" }] },
				},
			],
		]);
		expect(collectTurnPresented(blocks, id => results.get(id))).toEqual([
			{ path: "D:\\Projects\\usagi-avatars\\usagi-1.png", description: "Happy" },
			{ path: "D:\\Projects\\usagi-avatars\\usagi-2.png" },
		]);
	});
});

describe("presentedEntryFiles", () => {
	it("reads a durable declaration and ignores other custom entries", () => {
		const entry = {
			type: "custom",
			customType: PRESENTED_DELIVERABLES_TYPE,
			data: { files: [{ path: "/w/a.md", description: "Delivered" }] },
		};
		expect(presentedEntryFiles(entry)).toEqual([{ path: "/w/a.md", description: "Delivered" }]);
		expect(presentedEntryFiles({ type: "custom", customType: "recap", data: { files: [] } })).toEqual([]);
		expect(presentedEntryFiles({ type: "message" })).toEqual([]);
	});

	it("merges declarations across entries, keeping the last description", () => {
		expect(
			mergePresentedFiles([
				{ path: "/w/a.md", description: "First" },
				{ path: "/w/b.md" },
				{ path: "/w/a.md", description: "Updated" },
			]),
		).toEqual([{ path: "/w/a.md", description: "Updated" }, { path: "/w/b.md" }]);
	});
});

describe("PresentFilesCard token scope", () => {
	it("carries the tv-scope token class so it styles outside a tool card", async () => {
		// The delivery card mounts at the turn tail, not inside `.tv-card`, where
		// the `--tv-*` tokens are declared. Without the scope class every var()
		// resolves to nothing and the card renders as unstyled text.
		const { renderToStaticMarkup } = await import("react-dom/server");
		const { createElement } = await import("react");
		const { PresentFilesCard } = await import("../../tool-render/presented.js");
		const html = renderToStaticMarkup(
			createElement(PresentFilesCard, { files: [{ path: "/w/a.ts", description: "x" }], note: false }),
		);
		expect(html).toContain("tv-scope");
		expect(html).toContain("tv-present");
	});
});

describe("PresentFilesCard actions", () => {
	// The desktop transcript host defines neither openFile nor revealFile, and
	// the card used to hide the whole action row when both were missing — the
	// delivery card then had no way to open anything. "Open" now always exists.
	it("renders an open action in a browser host even without host.openFile", async () => {
		const saved = Object.getOwnPropertyDescriptor(globalThis, "window");
		// happy-dom provides a window with dispatchEvent; ensure it is present.
		if (saved === undefined) {
			Object.defineProperty(globalThis, "window", {
				value: { dispatchEvent: () => true },
				configurable: true,
			});
		}
		try {
			const { renderToStaticMarkup } = await import("react-dom/server");
			const { createElement } = await import("react");
			const { PresentFilesCard } = await import("../../tool-render/presented.js");
			const html = renderToStaticMarkup(
				createElement(PresentFilesCard, { files: [{ path: "/w/a.ts" }], note: false }),
			);
			expect(html).toContain("tv-present-action");
			expect(html).toContain("Open");
		} finally {
			if (saved === undefined) Reflect.deleteProperty(globalThis, "window");
		}
	});

	it("omits actions when there is no event target at all", async () => {
		const saved = Object.getOwnPropertyDescriptor(globalThis, "window");
		Reflect.deleteProperty(globalThis, "window");
		try {
			const { renderToStaticMarkup } = await import("react-dom/server");
			const { createElement } = await import("react");
			const { PresentFilesCard } = await import("../../tool-render/presented.js");
			const html = renderToStaticMarkup(
				createElement(PresentFilesCard, { files: [{ path: "/w/a.ts" }], note: false }),
			);
			expect(html).not.toContain("tv-present-action");
		} finally {
			if (saved) Object.defineProperty(globalThis, "window", saved);
		}
	});

	it("dispatches musepi-open-file with the delivered path", async () => {
		const seen: string[] = [];
		const saved = Object.getOwnPropertyDescriptor(globalThis, "window");
		Object.defineProperty(globalThis, "window", {
			value: {
				dispatchEvent: (event: unknown) => {
					const detail = (event as { detail?: { path?: string } }).detail;
					if (detail?.path) seen.push(detail.path);
					return true;
				},
			},
			configurable: true,
		});
		try {
			const { openFileInPanel } = await import("../../lib/open-file-panel.js");
			await expect(openFileInPanel("/w/a.ts")).resolves.toEqual({ ok: true });
			expect(seen).toEqual(["/w/a.ts"]);
		} finally {
			if (saved === undefined) Reflect.deleteProperty(globalThis, "window");
			else Object.defineProperty(globalThis, "window", saved);
		}
	});
});
