import { beforeEach, describe, expect, it } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ModelBrandIcon, providerInitials } from "@musepi/client-core/src/components/model-brand-icon";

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
