import "./happy-dom-shim"; // MUST be first: component module graphs touch DOM globals at evaluation time.
import { afterEach, describe, expect, it } from "bun:test";
import { BotEngineBadge, engineBadgeId, engineMonogram } from "@musepi/client-ui-agents/src/client/bot-engine-badge";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";

/**
 * Engine badge: the inline 15px mark naming the local agent bound to a
 * bot (`engine: "local:<id>"`). Built-in bots (no engine field) render
 * nothing; bound bots render the vendor mark when the vendored
 * simple-icons collection carries one, else a two-letter monogram.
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
	});
});

describe("BotEngineBadge", () => {
	it("renders nothing for a built-in bot", async () => {
		const plain = await mount(<BotEngineBadge engine={undefined} />);
		expect(plain.querySelector("[data-bot-engine-badge]") === null).toBe(true);
	});

	it("renders a vendor glyph for engines in the vendored collection", async () => {
		const claude = await mount(<BotEngineBadge engine="local:claude" />);
		const badge = claude.querySelector<HTMLElement>("[data-bot-engine-badge='claude']");
		expect(badge === null).toBe(false);
		expect(badge?.querySelector("svg path") === null).toBe(false);
		expect(badge?.querySelector(".gui-bot-engine-badge-mono") === null).toBe(true);
		// Glyph at the enlarged 11px (19px disc) — the component's one size
		// across tile name lines, list rows and the chat-head pill.
		expect(badge?.querySelector("svg")?.getAttribute("width")).toBe("11");
	});

	it("renders the monogram fallback where no mark ships (codex/antigravity/custom)", async () => {
		for (const [engine, mono] of [
			["local:codex", "CO"],
			["local:antigravity", "AN"],
			["local:my-agent", "MA"],
		] as const) {
			const mounted = await mount(<BotEngineBadge engine={engine} />);
			const badge = mounted.querySelector<HTMLElement>("[data-bot-engine-badge]");
			expect(badge?.querySelector(".gui-bot-engine-badge-mono")?.textContent).toBe(mono);
		}
	});
});
