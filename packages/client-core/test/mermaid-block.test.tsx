import { afterAll, afterEach, describe, expect, it, vi } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { type MarkdownBlockLabels, MarkdownMermaidBlock } from "@musepi/client-markdown";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

afterAll(() => {
	GlobalRegistrator.unregister();
});

const LABELS: MarkdownBlockLabels = {
	close: "Close",
	copied: "Copied",
	copy: "Copy",
	download: "Download",
	expand: "Expand",
	lineNumbers: "Line numbers",
	moreFormats: "More formats",
	renderingDiagram: "Rendering diagram",
	resetWidth: "Reset width",
	widen: "Widen",
	wrapLines: "Wrap lines",
	zoomIn: "Zoom in",
	zoomOut: "Zoom out",
	resetZoom: "Switch to 100%",
};

const SAMPLE_SVG =
	'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 200" width="800" height="200"><rect width="800" height="200" /></svg>';
const SAMPLE_ASCII = '<pre class="tr-mermaid-ascii">A --&gt; B</pre>';

let mountedRoot: Root | null = null;
let mountedHost: HTMLDivElement | null = null;

afterEach(() => {
	vi.restoreAllMocks();
	if (mountedRoot) {
		act(() => {
			mountedRoot?.unmount();
		});
		mountedRoot = null;
	}
	if (mountedHost) {
		mountedHost.remove();
		mountedHost = null;
	}
	document.body.innerHTML = "";
});

function mountBlock(props: {
	svg: string;
	diagram?: string;
	fly?: (
		element: HTMLElement,
		from: DOMRect,
		to: DOMRect,
		options?: { reverse?: boolean; fill?: FillMode },
	) => Animation | null;
	motionDisabled?: () => boolean;
}): HTMLDivElement {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	mountedHost = host;
	mountedRoot = root;
	act(() => {
		root.render(
			<MarkdownMermaidBlock
				source={props.diagram ?? "flowchart LR\nA-->B"}
				diagram={props.diagram ?? "flowchart LR\nA-->B"}
				html={null}
				svg={props.svg}
				usable={true}
				hash="mm-test"
				streaming={false}
				labels={LABELS}
				fly={props.fly}
				motionDisabled={props.motionDisabled}
			/>,
		);
	});
	return host;
}

describe("MarkdownMermaidBlock", () => {
	it("zooms the inner SVG canvas via --tr-mm-w instead of applying zoom to the outer scroll container", () => {
		const host = mountBlock({ svg: SAMPLE_SVG });
		const scrollBox = host.querySelector<HTMLElement>(".tr-mermaid");
		const canvas = host.querySelector<HTMLElement>(".tr-mermaid-canvas");
		const svg = canvas?.querySelector<SVGElement>("svg");
		expect(scrollBox).not.toBeNull();
		expect(canvas).not.toBeNull();
		expect(svg).not.toBeNull();

		vi.spyOn(svg!, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 500, 125));

		const zoomIn = host.querySelector<HTMLButtonElement>(`button[aria-label="${LABELS.zoomIn}"]`);
		const zoomOut = host.querySelector<HTMLButtonElement>(`button[aria-label="${LABELS.zoomOut}"]`);
		expect(zoomIn).not.toBeNull();
		expect(zoomOut).not.toBeNull();

		// Zoom in: inner canvas carries --tr-mm-w, outer scroll container stays unzoomed.
		act(() => {
			zoomIn!.click();
		});
		expect(scrollBox!.style.zoom).toBe("");
		expect(canvas!.dataset.zoomed).toBe("true");
		expect(canvas!.style.getPropertyValue("--tr-mm-w")).toBe("600px");

		const pctBtn = host.querySelector<HTMLButtonElement>(".tr-mermaid-pct");
		expect(pctBtn?.textContent).toBe("120%");

		// Zoom back out once: snaps cleanly to exact 100% responsive fit.
		act(() => {
			zoomOut!.click();
		});
		expect(canvas!.dataset.zoomed).toBeUndefined();
		expect(canvas!.style.getPropertyValue("--tr-mm-w")).toBe("");
		expect(host.querySelector(".tr-mermaid-pct")).toBeNull();

		// Zoom out from fit: shrinks below resting width.
		act(() => {
			zoomOut!.click();
		});
		expect(canvas!.dataset.zoomed).toBe("true");
		expect(canvas!.style.getPropertyValue("--tr-mm-w")).toBe("417px");

		// Clicking the percentage pill resets to 100%.
		act(() => {
			host.querySelector<HTMLButtonElement>(".tr-mermaid-pct")!.click();
		});
		expect(canvas!.dataset.zoomed).toBeUndefined();
		expect(host.querySelector(".tr-mermaid-pct")).toBeNull();
	});

	it("applies ASCII zoom on the inner canvas instead of shrinking the outer card", () => {
		const host = mountBlock({ svg: SAMPLE_ASCII });
		const scrollBox = host.querySelector<HTMLElement>(".tr-mermaid");
		const canvas = host.querySelector<HTMLElement>(".tr-mermaid-canvas");
		const zoomIn = host.querySelector<HTMLButtonElement>(`button[aria-label="${LABELS.zoomIn}"]`);

		act(() => {
			zoomIn!.click();
		});
		expect(scrollBox!.style.zoom).toBe("");
		expect(canvas!.style.zoom).toBe("1.2");
		expect(canvas!.dataset.zoomed).toBeUndefined();
	});

	it("portals fullscreen to document.body with backdrop, independent zoom bar, Escape close, and fly motion", () => {
		const fly = vi.fn(() => null);
		const host = mountBlock({ svg: SAMPLE_SVG, fly, motionDisabled: () => false });
		const inlineBox = host.querySelector<HTMLElement>(".tr-mermaid")!;
		vi.spyOn(inlineBox, "getBoundingClientRect").mockReturnValue(new DOMRect(100, 120, 500, 140));

		const expandBtn = host.querySelector<HTMLButtonElement>(`button[aria-label="${LABELS.expand}"]`)!;
		act(() => {
			expandBtn.click();
		});

		// Must be portaled directly under document.body, NOT inside the bubble host.
		expect(host.querySelector(".tr-widget-fs")).toBeNull();
		const overlay = document.body.querySelector<HTMLElement>(".tr-widget-fs.tr-mm-lb");
		expect(overlay).not.toBeNull();
		expect(overlay!.parentElement).toBe(document.body);
		expect(overlay!.querySelector(".tr-widget-fs-backdrop")).not.toBeNull();
		expect(overlay!.querySelector(".tr-mm-lb-actions")).not.toBeNull();
		expect(overlay!.querySelector(".tr-mm-lb-zoombar")).not.toBeNull();
		expect(fly).toHaveBeenCalledTimes(1);

		// Fullscreen zoom operates independently from the inline block.
		const fsSvg = overlay!.querySelector<SVGElement>(".tr-mm-lb-svg svg")!;
		vi.spyOn(fsSvg, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 800, 200));
		const fsZoomIn = overlay!.querySelector<HTMLButtonElement>(
			`.tr-mm-lb-zoombar button[aria-label="${LABELS.zoomIn}"]`,
		)!;
		act(() => {
			fsZoomIn.click();
		});
		expect(overlay!.querySelector<HTMLElement>(".tr-mm-lb-svg")!.style.getPropertyValue("--tr-mm-w")).toBe("960px");
		expect(host.querySelector<HTMLElement>(".tr-mermaid-canvas")!.dataset.zoomed).toBeUndefined();

		// Escape closes the fullscreen overlay.
		act(() => {
			window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
		});
		expect(document.body.querySelector(".tr-mm-lb")).toBeNull();

		// Re-open and close by clicking the backdrop.
		act(() => {
			expandBtn.click();
		});
		const backdrop = document.body.querySelector<HTMLElement>(".tr-mm-lb .tr-widget-fs-backdrop")!;
		act(() => {
			backdrop.click();
		});
		expect(document.body.querySelector(".tr-mm-lb")).toBeNull();
	});

	it("downloads from the block's own SVG container instead of matching globally by diagram length", () => {
		const hostA = mountBlock({ svg: SAMPLE_SVG, diagram: "flowchart LR\nA-->B" });
		const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
		const createUrlSpy = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:test");
		const revokeSpy = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
		const origSerializer = globalThis.XMLSerializer;
		const serializeSpy = vi.fn(() => "<svg></svg>");
		globalThis.XMLSerializer = class {
			serializeToString = serializeSpy;
		} as unknown as typeof XMLSerializer;

		try {
			const dlBtn = hostA.querySelector<HTMLButtonElement>(`button[aria-label="${LABELS.download}"]`)!;
			act(() => {
				dlBtn.click();
			});
			expect(serializeSpy).toHaveBeenCalledTimes(1);
			expect(serializeSpy).toHaveBeenCalledWith(hostA.querySelector(".tr-mermaid-canvas svg"));
			expect(createUrlSpy).toHaveBeenCalledTimes(1);
			expect(clickSpy).toHaveBeenCalledTimes(1);
			expect(revokeSpy).toHaveBeenCalledTimes(1);
		} finally {
			globalThis.XMLSerializer = origSerializer;
		}
	});
});
