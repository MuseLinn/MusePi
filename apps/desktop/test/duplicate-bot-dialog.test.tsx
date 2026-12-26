import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { setLocale } from "@musepi/client-core";
import { PromptProvider } from "@musepi/client-core/src/lib/prompt-dialog";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { DuplicateBotDialog } from "../src/plugins/bot-lane/DuplicateBotDialog";

const mounted = new Set<Root>();

async function flush(frames = 4): Promise<void> {
	for (let i = 0; i < frames; i += 1) {
		await act(async () => {
			await Promise.resolve();
			await new Promise(resolve => setTimeout(resolve, 0));
		});
	}
}

async function mount(node: ReactNode): Promise<HTMLDivElement> {
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	mounted.add(root);
	await act(async () => {
		root.render(<PromptProvider>{node}</PromptProvider>);
	});
	await flush();
	return container;
}

afterEach(async () => {
	for (const root of mounted) {
		await act(async () => root.unmount());
	}
	mounted.clear();
	document.body.innerHTML = "";
	setLocale("en-US");
});

describe("Wave 11A — DuplicateBotDialog normalization (docs/gui/dialogs.md)", () => {
	it("uses compound .gui-dialog.gui-dialog--duplicate-bot with fixed head, scrollable body, pinned foot, and zero uncompiled Tailwind spacing utilities", async () => {
		let closed = 0;
		await mount(
			<DuplicateBotDialog
				open={true}
				source={{ id: "momo", name: "Momo" }}
				existingNames={["Momo"]}
				busy={false}
				onClose={() => {
					closed += 1;
				}}
				onConfirm={() => {}}
			/>,
		);

		const dialog = document.querySelector<HTMLElement>(".gui-dialog.gui-dialog--duplicate-bot");
		const head = document.querySelector<HTMLElement>(".gui-duplicate-bot-head");
		const body = document.querySelector<HTMLElement>(".gui-duplicate-bot-body");
		const foot = document.querySelector<HTMLElement>(".gui-duplicate-bot-foot");
		const closeBtn = document.querySelector<HTMLButtonElement>("[data-duplicate-close='true']");

		expect(dialog !== null).toBe(true);
		expect(head !== null).toBe(true);
		expect(body !== null).toBe(true);
		expect(foot !== null).toBe(true);
		expect(closeBtn !== null).toBe(true);

		// Footer buttons live outside the scrollable body per docs/gui/dialogs.md.
		const cancelBtn = document.querySelector<HTMLButtonElement>("[data-duplicate-cancel='true']");
		const submitBtn = document.querySelector<HTMLButtonElement>("[data-duplicate-submit='true']");
		expect(cancelBtn?.closest(".gui-duplicate-bot-foot") === foot).toBe(true);
		expect(submitBtn?.closest(".gui-duplicate-bot-foot") === foot).toBe(true);
		expect(submitBtn?.closest(".gui-duplicate-bot-body") === null).toBe(true);

		// Header close button dismisses cleanly when not busy.
		await act(async () => {
			closeBtn?.click();
		});
		expect(closed).toBe(1);

		// Verify TSX dropped legacy uncompiled Tailwind spacing hacks and gui-dialog--room-create.
		const tsx = fs.readFileSync(
			path.join(import.meta.dir, "..", "src", "plugins", "bot-lane", "DuplicateBotDialog.tsx"),
			"utf8",
		);
		expect(tsx).not.toContain("gui-dialog--room-create");
		expect(tsx).not.toMatch(/\b(?:px-3|py-2\.5|gap-3|mt-0\.5)\b/);

		// Verify compound CSS modifier & tokenised spacing live in gui-chat.css.
		const css = fs.readFileSync(path.join(import.meta.dir, "..", "src", "styles", "gui-chat.css"), "utf8");
		expect(css).toContain(".gui-dialog.gui-dialog--duplicate-bot");
		expect(css).toContain(".gui-dialog.gui-dialog--duplicate-bot > .gui-dialog-morph");
		expect(css).toContain("--gui-space-5");
		expect(css).toContain("--gui-space-6");
		expect(css).toContain("--gui-space-4");
	});
});
