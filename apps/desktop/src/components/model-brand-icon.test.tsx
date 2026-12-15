import { beforeEach, describe, expect, it } from "bun:test";
import { ModelBrandIcon, providerInitials } from "@musepi/client-core/src/components/model-brand-icon";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const store = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", {
	value: {
		getItem: (key: string) => store.get(key) ?? null,
		setItem: (key: string, value: string) => void store.set(key, value),
		clear: () => store.clear(),
	},
	writable: true,
});

beforeEach(() => store.clear());

const render = (provider: string, modelId: string): string =>
	renderToStaticMarkup(createElement(ModelBrandIcon, { provider, modelId }));

describe("ModelBrandIcon style", () => {
	it("renders Mono by default", () => {
		const html = render("claude", "claude-sonnet-4");
		expect(html).toContain('fill="currentColor"');
	});

	it("renders a colour mark when the preference is colour", () => {
		store.set("musepi-gui-brand-icons", "color");
		const html = render("claude", "claude-sonnet-4");
		expect(html).not.toContain('fill="currentColor"');
		expect(/d="[^"]{6,}"/.test(html)).toBe(true);
	});

	it("falls back to Mono for a brand with no colour variant", () => {
		store.set("musepi-gui-brand-icons", "color");
		const html = render("opencode", "opencode-x");
		expect(html).toContain('fill="currentColor"');
	});

	it("renders an initials chip for an unknown custom provider", () => {
		const html = render("my-provider", "some-custom-model");
		expect(html).toContain("gui-model-brand-initials");
		expect(html).toContain(">MP<");
	});

	it("still resolves a known family token in the model id before initials", () => {
		const html = render("my-gateway", "claude-sonnet-4");
		expect(html).toContain('fill="currentColor"');
		expect(html).not.toContain("gui-model-brand-initials");
	});

	// #W351: Codex has its own Lobe asset — the `codex` source key must not
	// render the OpenAI glyph (path data verified different).
	it("renders the Codex mark for the codex source, distinct from OpenAI's", () => {
		const codex = render("codex", "");
		const openai = render("openai", "");
		expect(codex).toContain('fill="currentColor"');
		expect(codex).not.toBe(openai);
		// Mono path head of the dedicated Codex asset.
		expect(codex).toContain("M8.086.457");
		expect(openai).not.toContain("M8.086.457");
	});

	// grok (model brand) and grokbot (app source) are different keys with
	// different marks — neither falls through to the other's glyph.
	it("keeps grok and grokbot on separate marks", () => {
		const grok = render("grok", "");
		const grokbot = render("grokbot", "");
		expect(grok).not.toBe(grokbot);
		expect(grok).toContain('fill="currentColor"');
		// The OMB port draws on a 70×70 canvas; Lobe's Grok is 24×24.
		expect(grokbot).toContain('viewBox="0 0 70 70"');
		expect(grok).toContain('viewBox="0 0 24 24"');
	});
});

describe("providerInitials", () => {
	it("takes the first letters of the first two words", () => {
		expect(providerInitials("my-provider")).toBe("MP");
		expect(providerInitials("Acme AI")).toBe("AA");
		expect(providerInitials("acme")).toBe("A");
	});

	it("keeps a CJK name to its first character", () => {
		expect(providerInitials("智谱")).toBe("智");
	});

	it("falls back to ? for empty names", () => {
		expect(providerInitials("")).toBe("?");
		expect(providerInitials("  --  ")).toBe("?");
	});
});
