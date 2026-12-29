import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { RpcClient } from "@musepi/client-core";
import { t } from "@musepi/client-core";
import { BotLibraryPane } from "@musepi/client-ui-agents/src/client/BotLibraryPane";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const REPO_ROOT = resolve(import.meta.dir, "../../..");
const mounted = new Set<Root>();

async function until(probe: () => boolean, label: string, ticks = 120): Promise<void> {
	for (let index = 0; index < ticks; index++) {
		if (probe()) return;
		await act(async () => {
			await Bun.sleep(10);
		});
	}
	throw new Error(`until(${label}): condition never became true`);
}

function fileNamesInOrder(host: HTMLElement): string[] {
	return [...host.querySelectorAll<HTMLElement>("[data-library-file]")].map(
		node => node.getAttribute("data-library-file") ?? "",
	);
}

async function chooseSort(host: HTMLElement, optionLabel: string): Promise<void> {
	const trigger = host.querySelector<HTMLButtonElement>("[data-library-sort] .gui-select-trigger");
	if (!trigger) throw new Error("sort GuiSelect trigger missing");
	await act(async () => {
		trigger.click();
	});
	await until(() => document.querySelectorAll('[role="listbox"] [role="option"]').length === 3, "sort menu opens");
	const opt = [...document.querySelectorAll<HTMLButtonElement>('[role="listbox"] [role="option"]')].find(
		node => node.textContent?.trim() === optionLabel,
	);
	if (!opt) throw new Error(`sort option not found: ${optionLabel}`);
	await act(async () => {
		opt.click();
	});
}

afterEach(async () => {
	for (const root of mounted) await act(async () => root.unmount());
	mounted.clear();
	document.body.innerHTML = "";
});

async function mount(node: React.ReactNode): Promise<HTMLElement> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	mounted.add(root);
	await act(async () => {
		root.render(node);
	});
	return host;
}

describe("bot right-panel primitives migration", () => {
	it("contains zero raw <select elements in BotLibraryPane, BotPermissionPane, and RoomSettingsPane", () => {
		for (const rel of [
			"packages/client/ui-agents/src/client/BotLibraryPane.tsx",
			"packages/client/ui-agents/src/client/BotPermissionPane.tsx",
			"packages/client/ui-agents/src/client/RoomSettingsPane.tsx",
		]) {
			const source = readFileSync(resolve(REPO_ROOT, rel), "utf8");
			expect(/<select\b/.test(source)).toBe(false);
		}
	});

	it("renders BotLibraryPane sort GuiSelect and switches sort order cleanly", async () => {
		const baseDay = Date.now() - 3 * 86_400_000;
		const rpc = {
			request: async (method: string) => {
				if (method === "memory.workspace") {
					return {
						supported: true,
						files: [
							{ name: "charlie.md", mtimeMs: baseDay + 2_000 },
							{ name: "alpha.md", mtimeMs: baseDay + 1_000 },
							{ name: "bravo.md", mtimeMs: baseDay + 3_000 },
						],
					};
				}
				if (method === "bot.skills") {
					return { approved: [], pending: [] };
				}
				return {};
			},
		} as unknown as RpcClient;

		const host = await mount(<BotLibraryPane rpc={rpc} botId="bot-1" />);
		await until(() => fileNamesInOrder(host).length === 3, "library files loaded");

		// Default: newest first (date-desc)
		expect(fileNamesInOrder(host)).toEqual(["bravo.md", "charlie.md", "alpha.md"]);
		expect(host.querySelectorAll("select").length).toBe(0);
		expect(host.querySelector("[data-library-sort] .gui-select-trigger")?.getAttribute("aria-haspopup")).toBe(
			"listbox",
		);

		// Oldest first (date-asc)
		await chooseSort(host, t("agents.botLibrarySortDateAsc"));
		expect(fileNamesInOrder(host)).toEqual(["alpha.md", "charlie.md", "bravo.md"]);

		// Alphabetical (name)
		await chooseSort(host, t("agents.botLibrarySortName"));
		expect(fileNamesInOrder(host)).toEqual(["alpha.md", "bravo.md", "charlie.md"]);
	});

	it("polishes .bm-library-search without :focus-within or literal px radii", () => {
		const css = readFileSync(resolve(REPO_ROOT, "apps/desktop/src/styles/gui-side-panel.css"), "utf8");
		const pillRule = css.match(/\.bm-library-search\{[^}]*\}/);
		expect(pillRule !== null).toBe(true);
		expect(pillRule?.[0].includes("border-radius:var(--radius-full)")).toBe(true);
		expect(css.includes(".bm-library-search:has(input:focus-visible)")).toBe(true);
		expect(css.includes(".bm-library-search .bm-input:focus-visible{padding:0;border:0;background:none;")).toBe(true);
		expect(css.includes(".bm-library-search:focus-within")).toBe(false);
	});
});

describe("transcript bubble elevation & entrance motion", () => {
	it('defines layered bubble shadows with light overrides and guards [data-enter="true"] motion', () => {
		const css = readFileSync(
			resolve(REPO_ROOT, "packages/client-core/src/components/transcript/transcript.css"),
			"utf8",
		);

		// User and assistant bubble elevation + light-mode overrides
		expect(css.includes("box-shadow: var(--tr-u-sh,")).toBe(true);
		expect(css.includes("box-shadow: var(--tr-a-sh,")).toBe(true);
		expect(css.includes("inset 0 1px 0 rgb(255 255 255/")).toBe(true);
		expect(css.includes(":is(.tr-body, .tr-room-main) > :where(.tr-prose, .tr-markdown, .tr-text, .tr-md)")).toBe(
			true,
		);
		expect(css.includes('[data-color-scheme="light"] .tr-root')).toBe(true);
		expect(css.includes('[data-theme="light"] .tr-root')).toBe(true);

		// First-appearance entrance gated on [data-enter="true"]
		expect(css.includes('.tr-vrow[data-enter="true"] .tr-row--user:not([data-flight-landing="1"]) .tr-body')).toBe(
			true,
		);
		expect(
			css.includes('.tr-root[data-message-layout="bubble"] .tr-vrow[data-enter="true"] .tr-row--assistant .tr-body'),
		).toBe(true);
		expect(css.includes("transform: translateY(8px) scale(var(--tr-s, 0.985))")).toBe(true);
		expect(css.includes("--tr-s: 0.988")).toBe(true);

		// Reduced motion & .gui-motion-off disable entrance on both user and assistant bubbles
		const reducedBlock = css.match(/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*?animation:\s*none;/);
		expect(reducedBlock !== null).toBe(true);
		expect(
			reducedBlock?.[0].includes('.tr-vrow[data-enter="true"] :is(.tr-row--user, .tr-row--assistant) .tr-body'),
		).toBe(true);
		expect(
			css.includes('.gui-motion-off .tr-vrow[data-enter="true"] :is(.tr-row--user, .tr-row--assistant) .tr-body'),
		).toBe(true);
	});
});
