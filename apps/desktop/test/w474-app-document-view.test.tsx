import "./happy-dom-shim";
import { afterEach, describe, expect, it } from "bun:test";
import { AppDocumentView } from "@musepi/client-core/src/components/app-document-view";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const roots = new Set<Root>();
afterEach(async () => {
	for (const root of roots) await act(async () => root.unmount());
	roots.clear();
	document.body.innerHTML = "";
});

async function mount(renderer: string, content: string, title?: string): Promise<HTMLElement> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	roots.add(root);
	await act(async () => root.render(<AppDocumentView renderer={renderer} content={content} title={title} />));
	return host;
}

describe("AppDocumentView renderer semantics", () => {
	it("renders html and deck-html in a sandboxed iframe with srcdoc", async () => {
		for (const renderer of ["html", "deck-html"]) {
			const content = `<h1>${renderer} hello</h1><script>window.x=1</script>`;
			const host = await mount(renderer, content, "My App");
			const iframe = host.querySelector<HTMLIFrameElement>("iframe");
			expect(iframe !== null).toBe(true);
			expect(iframe?.getAttribute("sandbox")).toBe("allow-scripts");
			expect(iframe?.getAttribute("srcdoc")).toBe(content);
			expect(iframe?.getAttribute("title")).toBe("My App");
			expect(iframe?.getAttribute("sandbox")).not.toContain("allow-same-origin");
			expect(host.querySelector("[data-app-doc-renderer]")?.getAttribute("data-app-doc-renderer")).toBe(renderer);
		}
	});

	it("renders markdown through the shared Markdown component", async () => {
		const host = await mount("markdown", "# Heading\n\nSome **bold** text.", "Doc");
		expect(host.querySelector(".gui-app-doc--markdown") !== null).toBe(true);
		expect(host.querySelector("h1")?.textContent).toContain("Heading");
		expect(host.textContent).toContain("bold");
		expect(host.querySelector("iframe") === null).toBe(true);
	});

	it("renders react-component and unknown/other renderers as source pre", async () => {
		const code = "export default function App() { return <div>hi</div>; }";
		const component = await mount("react-component", code);
		expect(component.querySelector("[data-app-doc-renderer='react-component'] pre")?.textContent).toContain(code);
		expect(component.querySelector(".gui-app-doc-note") !== null).toBe(true);
		expect(component.querySelector("iframe") === null).toBe(true);

		for (const renderer of ["poster", "", "unknown"]) {
			const host = await mount(renderer, "plain source body", "X");
			expect(host.querySelector("pre.gui-app-doc-source")?.textContent).toBe("plain source body");
			expect(host.querySelector("iframe") === null).toBe(true);
		}
	});
});
