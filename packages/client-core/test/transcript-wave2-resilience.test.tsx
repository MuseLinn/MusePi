import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { ToolResultMessage } from "@musepi/pi-wire";
import { FileCards } from "../src/components/transcript/FileCards";
import { breakUnbrokenLongStrings, isExternalMarkdownImageUrl, Markdown } from "../src/components/transcript/Markdown";
import { ToolCard } from "../src/components/transcript/ToolCard";
import { setLocale, t } from "../src/i18n/index.js";
import * as surface from "../src/lib/surface";

let createRoot: typeof import("react-dom/client").createRoot;
let act: typeof import("react").act;

beforeAll(async () => {
	GlobalRegistrator.register();
	(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
	setLocale("en-US");
	({ createRoot } = await import("react-dom/client"));
	act = (await import("react")).act;
});

afterAll(() => {
	GlobalRegistrator.unregister();
});

afterEach(() => {
	vi.restoreAllMocks();
	document.body.innerHTML = "";
	delete (window as unknown as { harmonyNative?: unknown }).harmonyNative;
});

async function renderInto(node: React.ReactNode): Promise<{
	container: HTMLDivElement;
	unmount(): Promise<void>;
}> {
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	await act(async () => {
		root.render(node);
	});
	return {
		container,
		async unmount() {
			await act(async () => {
				root.unmount();
			});
			container.remove();
		},
	};
}

describe("Wave 2 transcript payload resilience", () => {
	it("breaks unbroken strings longer than 2000 chars with hair-space while keeping entities intact", () => {
		const short = "a".repeat(2000);
		expect(breakUnbrokenLongStrings(short)).toBe(short);

		const long = "x".repeat(4505);
		const broken = breakUnbrokenLongStrings(long);
		const parts = broken.split("\u200A");
		expect(parts.length).toBe(3);
		expect(parts[0]?.length).toBe(2000);
		expect(parts[1]?.length).toBe(2000);
		expect(parts[2]?.length).toBe(505);

		const withEntity = `${"z".repeat(1999)}&amp;tail`;
		const entityBroken = breakUnbrokenLongStrings(withEntity);
		expect(entityBroken.includes("&amp;")).toBe(true);
		expect(entityBroken.includes("\u200A")).toBe(true);
	});

	it("classifies external markdown image URLs accurately", () => {
		expect(isExternalMarkdownImageUrl("https://cdn.example.com/a.png")).toBe(true);
		expect(isExternalMarkdownImageUrl("http://img.example.org/b.webp")).toBe(true);
		expect(isExternalMarkdownImageUrl("http://127.0.0.1:8080/x.png")).toBe(false);
		expect(isExternalMarkdownImageUrl("http://localhost:3000/y.png")).toBe(false);
		expect(isExternalMarkdownImageUrl("http://mac.local/z.png")).toBe(false);
		expect(isExternalMarkdownImageUrl("data:image/png;base64,AAAA")).toBe(false);
		expect(isExternalMarkdownImageUrl("blob:https://example.com/1")).toBe(false);
	});

	it("gates external markdown images behind tap-to-load on mobile and loads on click", async () => {
		vi.spyOn(surface, "isMobileSurface").mockReturnValue(true);
		const mounted = await renderInto(
			<Markdown text="![chart](https://cdn.example.com/chart.png) ![local](http://127.0.0.1:8080/ok.png)" />,
		);
		const gate = mounted.container.querySelector<HTMLButtonElement>(".tr-md-ext-img");
		expect(gate === null).toBe(false);
		expect(gate?.dataset.extImgSrc).toBe("https://cdn.example.com/chart.png");
		const imgsBefore = mounted.container.querySelectorAll("img");
		expect(imgsBefore.length).toBe(1);
		expect(imgsBefore[0]?.getAttribute("src")).toBe("http://127.0.0.1:8080/ok.png");

		await act(async () => {
			gate?.click();
		});
		expect(mounted.container.querySelector(".tr-md-ext-img") === null).toBe(true);
		const imgsAfter = mounted.container.querySelectorAll("img");
		expect(imgsAfter.length).toBe(2);
		expect(imgsAfter[0]?.getAttribute("src")).toBe("https://cdn.example.com/chart.png");
		await mounted.unmount();
	});

	it("caps long inline error tool summaries at 1000 chars with expand toggle", async () => {
		const longError = `ERR:${"E".repeat(1400)}`;
		const result: ToolResultMessage = {
			role: "toolResult",
			toolCallId: "tc-1",
			toolName: "bash",
			content: [{ type: "text", text: longError }],
			isError: true,
			timestamp: Date.now(),
		};
		const mounted = await renderInto(
			<ToolCard toolCallId="tc-1" name="bash" args={{ command: "fail" }} result={result} />,
		);
		const toggle = mounted.container.querySelector<HTMLButtonElement>(".tr-tool-sum-toggle");
		expect(toggle === null).toBe(false);
		expect(toggle?.textContent).toBe(t("tools.toolSummaryShowMore"));
		const errNodesBefore = mounted.container.querySelectorAll(".tv-sum > .tv-err-text");
		const errTextBefore = errNodesBefore[errNodesBefore.length - 1]?.textContent ?? "";
		expect(errTextBefore.length).toBe(1001);

		await act(async () => {
			toggle?.click();
		});
		expect(toggle?.textContent).toBe(t("tools.toolSummaryShowLess"));
		const errNodesAfter = mounted.container.querySelectorAll(".tv-sum > .tv-err-text");
		const errTextAfter = errNodesAfter[errNodesAfter.length - 1]?.textContent ?? "";
		expect(errTextAfter.length).toBe(longError.length);
		await mounted.unmount();
	});

	it("caps inline tool image grids at 12 with a +N overflow badge", async () => {
		const content = Array.from({ length: 15 }, (_, idx) => ({
			type: "image" as const,
			mimeType: "image/png",
			data: `IMG${idx}`,
		}));
		const result: ToolResultMessage = {
			role: "toolResult",
			toolCallId: "tc-img",
			toolName: "read",
			content,
			isError: false,
			timestamp: Date.now(),
		};
		let openedIndex = -1;
		let openedTotal = 0;
		const mounted = await renderInto(
			<ToolCard
				toolCallId="tc-img"
				name="read"
				args={{ path: "album" }}
				result={result}
				onPreviewImage={(list, idx) => {
					openedTotal = list.length;
					openedIndex = idx;
				}}
			/>,
		);
		const cards = mounted.container.querySelectorAll(".tr-img-stack-card");
		expect(cards.length).toBe(12);
		const badge = mounted.container.querySelector<HTMLButtonElement>(".tr-img-overflow-badge");
		expect(badge === null).toBe(false);
		expect(badge?.textContent).toBe("+3");

		await act(async () => {
			badge?.click();
		});
		expect(openedTotal).toBe(15);
		expect(openedIndex).toBe(12);
		await mounted.unmount();
	});

	it("uses HarmonyOS native clipboard bridge when copying from FileCards", async () => {
		const setClipboard = vi.fn(async (_text: string) => true);
		(window as unknown as { harmonyNative?: { setClipboard(text: string): Promise<boolean> } }).harmonyNative = {
			setClipboard,
		};
		const mounted = await renderInto(<FileCards items={[{ id: "f1", path: "src/example.ts" }]} />);
		const copyBtn = [...mounted.container.querySelectorAll<HTMLButtonElement>(".tr-file-card-btn")].find(
			btn => btn.textContent === t("settings.copyPath"),
		);
		expect(copyBtn === null).toBe(false);
		await act(async () => {
			copyBtn?.click();
			await Promise.resolve();
		});
		expect(setClipboard).toHaveBeenCalledWith("src/example.ts");
		await mounted.unmount();
	});
});
