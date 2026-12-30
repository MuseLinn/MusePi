/**
 * Widget fullscreen: the open flight must run ONCE (a ticking parent
 * re-rendered the card every 400ms; keying the flight on the fresh
 * originRect closure re-flew it forever — visible flicker), and a tall
 * HTML face must be capped by the viewport so its own scrollbar takes
 * over instead of the panel clipping it unreachable / scrolling an
 * outer phantom scrollbar.
 */
import { useEffect, useState } from "react";
import { WidgetCard } from "../../../../packages/client-core/src/components/transcript/widget-standalone";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, sleep } from "../gui-probe-helpers";
// The greeting page from the reported session, verbatim (fixture so the
// scenario is self-contained).
import greetingHtml from "./widget-fullscreen-greeting.txt" with { type: "text" };

const TALL_HTML =
	"<!doctype html><html><head><meta charset='utf-8'><style>body{margin:0;font-family:sans-serif}</style></head><body><div style='height:2000px;background:linear-gradient(#234,#456)'>tall</div></body></html>";

function TickingCard({ html }: { html: string }) {
	const [, setTick] = useState(0);
	useEffect(() => {
		const id = setInterval(() => setTick(t => t + 1), 400);
		return () => clearInterval(id);
	}, []);
	return (
		<div style={{ width: 720, padding: 20 }}>
			<WidgetCard payload={{ type: "html", data: { html }, title: "打个招呼" }} />
		</div>
	);
}

async function openFs(root: HTMLElement, html: string, sampleMs: number, closeAfter = false): Promise<void> {
	await mount(<TickingCard html={html} />, root);
	for (let i = 0; i < 80; i++) {
		const f = root.querySelector<HTMLIFrameElement>("iframe.gui-widget-html");
		if (f?.style.height) break;
		await sleep(50);
	}
	await sleep(300);
	const inlineFrame = root.querySelector<HTMLIFrameElement>("iframe.gui-widget-html");
	root.dataset.inlineHeight = inlineFrame?.style.height ?? "none";
	const maximize = [...root.querySelectorAll<HTMLButtonElement>(".tv-widget-fs-btn")].find(b =>
		b.querySelector("svg.lucide-maximize-2, svg[class*=maximize]"),
	);
	maximize?.click();
	for (let i = 0; i < 80; i++) {
		if (document.querySelector(".tr-widget-fs-body")) break;
		await sleep(25);
	}
	const transforms: string[] = [];
	const scrollExtras: number[] = [];
	const flying: string[] = [];
	const frames: string[] = [];
	for (let i = 0; i < sampleMs / 50; i++) {
		const body = document.querySelector<HTMLElement>(".tr-widget-fs-body");
		const frame = document.querySelector<HTMLIFrameElement>(".tr-widget-fs-body iframe.gui-widget-html");
		const fs = document.querySelector<HTMLElement>(".tr-widget-fs");
		if (body && frame) {
			transforms.push(getComputedStyle(body).transform);
			scrollExtras.push(body.scrollHeight - body.clientHeight);
			flying.push(fs?.dataset.flying ?? "?");
			frames.push(frame.style.height);
		}
		await sleep(50);
	}
	root.dataset.transforms = JSON.stringify(transforms);
	root.dataset.scrollExtras = JSON.stringify(scrollExtras);
	root.dataset.flying = JSON.stringify(flying);
	root.dataset.frames = JSON.stringify(frames);
	if (closeAfter) {
		document.querySelector<HTMLElement>(".tr-widget-fs-x")?.click();
		await sleep(700);
		const inline = root.querySelector<HTMLIFrameElement>("iframe.gui-widget-html");
		root.dataset.closedInline = inline?.style.height ?? "none";
		root.dataset.closedLive = String(document.querySelectorAll("iframe.gui-widget-html").length);
	}
}

function metrics(): Record<string, unknown> {
	const root = document.getElementById("root");
	const body = document.querySelector<HTMLElement>(".tr-widget-fs-body");
	const frame = document.querySelector<HTMLIFrameElement>(".tr-widget-fs-body iframe.gui-widget-html");
	const transforms = (JSON.parse(root?.dataset.transforms ?? "[]") as string[]) ?? [];
	const frames = (JSON.parse(root?.dataset.frames ?? "[]") as string[]) ?? [];
	const flying = (JSON.parse(root?.dataset.flying ?? "[]") as string[]) ?? [];
	const late = transforms.slice(12); // after ~600ms settle
	return {
		inlineHeight: root?.dataset.inlineHeight ?? "none",
		fsIframeStyleHeight: frame?.style.height ?? "none",
		liveFrames: document.querySelectorAll("iframe.gui-widget-html").length,
		closedInlineHeight: root?.dataset.closedInline ?? "none",
		closedLiveFrames: Number(root?.dataset.closedLive ?? -1),
		fsIframeRectHeight: frame ? Math.round(frame.getBoundingClientRect().height) : -1,
		fsBodyScrollExtra: body ? body.scrollHeight - body.clientHeight : -1,
		fsBodyScrollExtraMax: Math.max(0, ...(JSON.parse(root?.dataset.scrollExtras ?? "[0]") as number[])),
		lateTransformSamples: late.filter(t => t !== "none").length,
		lateFlyingTrue: flying.slice(12).filter(t => t === "true").length,
		iframeHeightValues: [...new Set(frames)].join(","),
	};
}

export default {
	"widget-fs-flight-once": {
		capture: "viewport",
		render: (root: HTMLElement) => openFs(root, greetingHtml as unknown as string, 3000),
		measure: metrics,
		expect: {
			lateFlyingTrue: 0,
			lateTransformSamples: 0,
			fsBodyScrollExtraMax: 0,
			liveFrames: 1,
		},
	} satisfies GuiScenario,
	"widget-fs-tall-face-capped": {
		capture: "viewport",
		render: (root: HTMLElement) => openFs(root, TALL_HTML, 1500),
		measure: metrics,
		expect: {
			liveFrames: 1,
			fsBodyScrollExtraMax: 0,
		},
	} satisfies GuiScenario,
	"widget-fs-close-restores-inline": {
		capture: "viewport",
		render: (root: HTMLElement) => openFs(root, greetingHtml as unknown as string, 800, true),
		measure: metrics,
		expect: {
			closedLiveFrames: 1,
		},
	} satisfies GuiScenario,
};
