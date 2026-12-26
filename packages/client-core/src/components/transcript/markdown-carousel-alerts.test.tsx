import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, describe, expect, it } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { setLocale } from "../../i18n/index.js";
import { Markdown, renderStreamingMarkdown } from "./Markdown";
import { extractSingleImageAlt, splitCarouselSlides } from "./markdown-shared";

afterAll(() => {
	setLocale("en-US");
	void GlobalRegistrator.unregister();
});

let root: Root | null = null;
let host: HTMLDivElement | null = null;

afterEach(() => {
	act(() => root?.unmount());
	host?.remove();
	root = null;
	host = null;
});

function mountMarkdown(text: string, onImagePreview?: (img: HTMLImageElement) => void): HTMLDivElement {
	host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
	act(() => {
		root?.render(<Markdown text={text} repair="off" onImagePreview={onImagePreview} />);
	});
	return host;
}

describe("markdown-shared carousel helpers", () => {
	it("splits slides by <!-- slide --> while ignoring delimiters inside nested code fences", () => {
		const raw = [
			"![First shot](https://example.com/1.png)",
			"<!-- slide -->",
			"```html",
			"<!-- slide -->",
			"<div>keep intact</div>",
			"```",
			"<!-- slide -->",
			"Final slide",
		].join("\n");
		const slides = splitCarouselSlides(raw);
		expect(slides.length).toBe(3);
		expect(slides[0]).toBe("![First shot](https://example.com/1.png)");
		expect(slides[1]).toContain("<!-- slide -->");
		expect(slides[2]).toBe("Final slide");
	});

	it("extracts automatic alt caption only for standalone single-image slides", () => {
		expect(extractSingleImageAlt("![Before polish](https://example.com/a.png)")).toBe("Before polish");
		expect(extractSingleImageAlt("![Before polish](https://example.com/a.png)\n*Custom caption*")).toBeNull();
		expect(extractSingleImageAlt("![](https://example.com/a.png)")).toBeNull();
	});
});

describe("Native Markdown multi-image carousel blocks", () => {
	const fourTickCarousel = [
		"````carousel",
		"![Dark mode overview](https://example.com/dark.png)",
		"<!-- slide -->",
		"![Light mode overview](https://example.com/light.png)",
		"<!-- slide -->",
		"```ts",
		"export const ok = true;",
		"```",
		"````",
	].join("\n");

	it("renders 4-backtick carousel blocks with Prev/Next pills, dots, counter, and auto alt caption", () => {
		setLocale("zh-CN");
		const div = mountMarkdown(fourTickCarousel);

		const carousel = div.querySelector<HTMLElement>(".tr-md-carousel");
		expect(carousel !== null).toBe(true);
		expect(div.querySelector(".tr-md-carousel-counter")?.textContent).toBe("1 / 3");
		expect(div.querySelector(".tr-md-carousel-btn--prev")?.textContent).toContain("上一张");
		expect(div.querySelector(".tr-md-carousel-btn--next")?.textContent).toContain("下一张");
		expect(div.querySelectorAll(".tr-md-carousel-dot").length).toBe(3);
		expect(div.querySelector(".tr-md-carousel-caption")?.textContent).toBe("Dark mode overview");

		// Next button advances to slide 2
		const nextBtn = div.querySelector<HTMLButtonElement>(".tr-md-carousel-btn--next")!;
		act(() => nextBtn.click());
		expect(div.querySelector(".tr-md-carousel-counter")?.textContent).toBe("2 / 3");
		expect(div.querySelector(".tr-md-carousel-caption")?.textContent).toBe("Light mode overview");

		// Clicking dot 3 jumps directly to the code slide
		const dots = div.querySelectorAll<HTMLButtonElement>(".tr-md-carousel-dot");
		act(() => dots[2]?.click());
		expect(div.querySelector(".tr-md-carousel-counter")?.textContent).toBe("3 / 3");
		expect(div.querySelector(".tr-md-carousel-caption") === null).toBe(true);
		expect(div.textContent).toContain("export const ok = true;");

		// Prev wraps back to slide 2
		const prevBtn = div.querySelector<HTMLButtonElement>(".tr-md-carousel-btn--prev")!;
		act(() => prevBtn.click());
		expect(div.querySelector(".tr-md-carousel-counter")?.textContent).toBe("2 / 3");
	});

	it("supports 3-backtick carousel blocks, keyboard Left/Right navigation, and touch swipe", () => {
		setLocale("en-US");
		const threeTick = [
			"```carousel",
			"![Slide A](https://example.com/a.png)",
			"<!-- slide -->",
			"![Slide B](https://example.com/b.png)",
			"```",
		].join("\n");
		const div = mountMarkdown(threeTick);
		const carousel = div.querySelector<HTMLElement>(".tr-md-carousel")!;
		expect(div.querySelector(".tr-md-carousel-btn--prev")?.textContent).toContain("Prev");
		expect(div.querySelector(".tr-md-carousel-btn--next")?.textContent).toContain("Next");
		expect(div.querySelector(".tr-md-carousel-counter")?.textContent).toBe("1 / 2");

		// Keyboard ArrowRight -> slide 2, ArrowLeft -> slide 1
		act(() => {
			carousel.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
		});
		expect(div.querySelector(".tr-md-carousel-counter")?.textContent).toBe("2 / 2");
		act(() => {
			carousel.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
		});
		expect(div.querySelector(".tr-md-carousel-counter")?.textContent).toBe("1 / 2");

		// Horizontal touch swipe left -> slide 2
		const startEvt = new Event("touchstart", { bubbles: true });
		Object.defineProperty(startEvt, "touches", { value: [{ clientX: 240, clientY: 120 }] });
		const endEvt = new Event("touchend", { bubbles: true });
		Object.defineProperty(endEvt, "changedTouches", { value: [{ clientX: 160, clientY: 124 }] });
		act(() => {
			carousel.dispatchEvent(startEvt);
			carousel.dispatchEvent(endEvt);
		});
		expect(div.querySelector(".tr-md-carousel-counter")?.textContent).toBe("2 / 2");
	});

	it("invokes onImagePreview exactly once when clicking an image inside a carousel slide", () => {
		const previews: HTMLImageElement[] = [];
		const div = mountMarkdown(fourTickCarousel, img => previews.push(img));
		const img = div.querySelector<HTMLImageElement>(".tr-md-carousel-slide img");
		expect(img !== null).toBe(true);
		act(() => {
			img?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
		});
		expect(previews.length).toBe(1);
		expect(previews[0] === img).toBe(true);
	});

	it("keeps 4-backtick carousel blocks with nested 3-backtick code fences balanced during streaming", () => {
		const partial = "Intro\n\n````carousel\n```ts\nconst a = 1;\n```\n<!-- slide -->\nNext";
		const mid = renderStreamingMarkdown(partial, true, null);
		expect(mid.html).toContain("<p>Intro</p>");
		expect(mid.tail).toContain("````carousel");

		const settled = renderStreamingMarkdown(`${partial}\n\`\`\`\`\n\nAfter`, false, mid.state);
		expect(settled.html).toContain("data-carousel-block=");
		expect(settled.html).toContain("<p>After</p>");
	});
});

describe("GitHub-style semantic alerts (> [!NOTE]..[!CAUTION])", () => {
	it("renders all 5 alert kinds with Lucide SVG icons, semantic classes, and no stray leading <br>", () => {
		setLocale("en-US");
		const doc = [
			"> [!NOTE]",
			"> Context detail here.",
			"",
			"> [!TIP]",
			"> Helpful shortcut.",
			"",
			"> [!IMPORTANT]",
			"> Essential requirement.",
			"",
			"> [!WARNING]",
			"> Potential pitfall.",
			"",
			"> [!CAUTION]",
			"> Destructive operation.",
		].join("\n");

		const html = renderToStaticMarkup(<Markdown text={doc} />);
		for (const [kind, label] of [
			["note", "Note"],
			["tip", "Tip"],
			["important", "Important"],
			["warning", "Warning"],
			["caution", "Caution"],
		] as const) {
			expect(html).toContain(`tr-md-alert--${kind}`);
			expect(html).toContain(`data-alert-kind="${kind}"`);
			expect(html).toContain(`<span>${label}</span>`);
		}
		expect(html).toContain("tr-md-alert-icon");
		expect(html).toContain("<svg ");
		expect(html).not.toContain("<p><br>");
		expect(html).not.toContain("[!NOTE]");
		expect(html).not.toContain("[!CAUTION]");
	});

	it("renders localized Chinese alert labels when locale is zh-CN", () => {
		setLocale("zh-CN");
		const html = renderToStaticMarkup(<Markdown text={"> [!TIP]\n> 试试键盘左右方向键。"} />);
		expect(html).toContain("tr-md-alert--tip");
		expect(html).toContain("<span>提示</span>");
		expect(html).toContain("试试键盘左右方向键。");
	});
});
