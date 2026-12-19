import "./happy-dom-shim"; // MUST be first: component module graphs touch DOM globals at evaluation time.
import { afterEach, describe, expect, it } from "bun:test";
import { BotEngineBadge, engineBadgeId, engineMonogram } from "@musepi/client-ui-agents/src/client/bot-engine-badge";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";

/**
 * Engine badge: the inline 19px disc (11px glyph) naming the local agent bound
 * to a bot (`engine: "local:<id>"`). Built-in bots (no engine field) render
 * nothing; bound bots render the @lobehub/icons Mono brand mark (same family
 * as ModelBrandIcon) for every mapped built-in engine, and keep the two-letter
 * monogram for custom engines, named-account profile bindings and built-ins
 * with no LobeHub mark in the pinned icons version.
 */

const roots = new Set<Root>();

afterEach(async () => {
	for (const root of roots) await act(async () => root.unmount());
	roots.clear();
	document.body.innerHTML = "";
});

async function mount(element: ReactElement): Promise<HTMLElement> {
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	roots.add(root);
	await act(async () => root.render(element));
	return container;
}

describe("engineBadgeId (the render gate)", () => {
	it("extracts the id from a local binding", () => {
		expect(engineBadgeId("local:codex")).toBe("codex");
		expect(engineBadgeId("local:claude")).toBe("claude");
		expect(engineBadgeId("local: my-agent ")).toBe("my-agent");
	});

	it("built-in bots (no valid binding) get no badge", () => {
		expect(engineBadgeId(undefined)).toBeNull();
		expect(engineBadgeId(null)).toBeNull();
		expect(engineBadgeId("")).toBeNull();
		expect(engineBadgeId("claude")).toBeNull();
		expect(engineBadgeId("local:")).toBeNull();
	});
});

describe("engineMonogram", () => {
	it("takes two letters from a single word, initials from two words", () => {
		expect(engineMonogram("codex")).toBe("CO");
		expect(engineMonogram("antigravity")).toBe("AN");
		expect(engineMonogram("my-agent")).toBe("MA");
		expect(engineMonogram("x")).toBe("X");
		expect(engineMonogram("codex@work")).toBe("CO");
		expect(engineMonogram("")).toBe("?");
	});
});

/** Built-in local agent engine id → LobeHub Mono title. Mirrors the daemon's
 *  BUILTIN_LOCAL_AGENTS registry that ships with 0.8.3-beta.1. */
const BRANDED_ENGINES: ReadonlyArray<readonly [string, string]> = [
	["claude", "Claude Code"],
	["codex", "Codex"],
	["devin", "Devin"],
	["cursor", "Cursor"],
	["copilot", "GithubCopilot"],
	["gemini", "Gemini CLI"],
	["antigravity", "Antigravity"],
	["opencode", "opencode"],
	["cline", "Cline"],
	["kilo", "Kilo Code"],
	["goose", "Goose"],
	["grok", "Grok"],
	["kimi", "Kimi"],
	["qwen", "Qwen"],
	["codebuddy", "CodeBuddy"],
	["qoder", "Qoder"],
	["minimax", "Minimax"],
	["glm", "Zhipu"],
	["kiro", "Kiro"],
	["mistral-vibe", "Mistral"],
	["junie", "Junie"],
	["windsurf", "Windsurf"],
];

describe("BotEngineBadge", () => {
	it("renders nothing for a built-in bot", async () => {
		const plain = await mount(<BotEngineBadge engine={undefined} />);
		expect(plain.querySelector("[data-bot-engine-badge]") === null).toBe(true);
	});

	it("renders the LobeHub brand glyph for every mapped built-in local engine", async () => {
		for (const [engine, title] of BRANDED_ENGINES) {
			const mounted = await mount(<BotEngineBadge engine={`local:${engine}`} />);
			const badge = mounted.querySelector<HTMLElement>("[data-bot-engine-badge]");
			expect(badge === null).toBe(false);
			expect(badge?.dataset.botEngineBadge).toBe(engine);
			expect(badge?.getAttribute("role")).toBe("img");
			expect(badge?.getAttribute("aria-label")).toBe(engine);
			expect(badge?.getAttribute("title")).toBe(engine);
			expect(badge?.querySelector(".gui-bot-engine-badge-mono") === null).toBe(true);
			const glyph = badge?.querySelector<HTMLElement>(".gui-bot-engine-badge-glyph");
			expect(glyph?.getAttribute("aria-hidden")).toBe("true");
			const svg = glyph?.querySelector<SVGSVGElement>("svg");
			expect(svg !== null).toBe(true);
			expect(svg?.getAttribute("width")).toBe("11");
			expect(svg?.getAttribute("height")).toBe("11");
			expect(svg?.querySelector("path") !== null).toBe(true);
			// The nested LobeHub <title> is our proof the imported brand
			// component is the mapped one (not a hand-drawn path/monogram).
			const expectedTitle = mounted.querySelector(".gui-bot-engine-badge-glyph svg title")?.textContent;
			expect(expectedTitle).toBe(title);
		}
	});

	it("keeps the two-letter monogram for custom engines, profile bindings and icons without a LobeHub mark", async () => {
		for (const [engine, mono] of [
			["local:my-agent", "MA"],
			["local:codex@work", "CO"],
			["local:factory-droid", "FD"],
			["local:auggie", "AU"],
			["local:iflow", "IF"],
		] as const) {
			const mounted = await mount(<BotEngineBadge engine={engine} />);
			const badge = mounted.querySelector<HTMLElement>("[data-bot-engine-badge]");
			expect(badge?.querySelector(".gui-bot-engine-badge-mono")?.textContent).toBe(mono);
			expect(badge?.querySelector("svg") === null).toBe(true);
			expect(badge?.querySelector(".gui-bot-engine-badge-glyph") === null).toBe(true);
		}
	});
});
