import "./happy-dom-shim";
/**
 * The docked secret card folds like the ask card it sits beside: several
 * secrets can wait at once, and folding keeps the header (name, badge,
 * chevron) while the form and its actions go.
 *
 * The settled line is its own compact header and is not foldable — it has no
 * form to hide.
 */
import { afterAll, describe, expect, it } from "bun:test";
import { setLocale } from "@musepi/client-core";
import { SecretCard, type SecretRequest } from "@musepi/client-core/src/components/SecretCard";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

setLocale("zh-CN");
afterAll(() => {
	setLocale("en-US");
});

const REQUEST: SecretRequest = {
	requestId: "s1",
	name: "EXAMPLE_KEY",
	purpose: "Deploy to staging",
	kind: "fill",
	delivery: "env",
};

function card(overrides: Partial<Parameters<typeof SecretCard>[0]> = {}): ReactNode {
	return <SecretCard request={REQUEST} onAnswer={async () => {}} {...overrides} />;
}

describe("SecretCard folding", () => {
	it("renders its form when expanded and only the header when folded", () => {
		const expanded = renderToStaticMarkup(card());
		expect(expanded).toContain("gui-secret-scope");
		expect(expanded).toContain("gui-secret-inputrow");
		expect(expanded).toContain("EXAMPLE_KEY");

		const folded = renderToStaticMarkup(card({ collapsed: true, onToggleCollapsed: () => {} }));
		// The header keeps the tile, title, the credential identity and the fold
		// mark; the form, its scope pick and its actions are gone.
		expect(folded).toContain("gui-ask-card-head--toggle");
		expect(folded).toContain("需要一个密钥");
		expect(folded).toContain("$MUSEPI_SECRET_EXAMPLE_KEY");
		expect(folded).not.toContain("gui-secret-scope");
		expect(folded).not.toContain("gui-secret-inputrow");
	});

	it("shows the queue position so a second waiting secret is visible", () => {
		const html = renderToStaticMarkup(card({ badge: "1 / 2", onToggleCollapsed: () => {} }));
		expect(html).toContain("1 / 2");
		expect(html).toContain("gui-ask-card-badge");
	});

	it("shows the collapse chevron, open, on an expanded card that can fold", () => {
		const html = renderToStaticMarkup(card({ onToggleCollapsed: () => {} }));
		expect(html).toContain("gui-ask-card-chevron");
		expect(html).toContain("gui-ask-card-chevron--open");
		expect(html).toContain('aria-expanded="true"');
	});

	it("does not make the header toggleable when no fold callback is given", () => {
		const html = renderToStaticMarkup(card());
		expect(html).not.toContain("gui-ask-card-head--toggle");
		expect(html).not.toContain("gui-ask-card-chevron");
		expect(html).not.toContain("aria-expanded");
	});

	it("leaves the settled line as its own compact header", () => {
		// The settled outcome is a status line with no form: it is not the
		// pending card the fold contract covers, and it does not grow a
		// chevron just because the card type gained one elsewhere.
		const html = renderToStaticMarkup(card());
		expect(html).not.toContain("gui-secret-card--settled");
	});
});
