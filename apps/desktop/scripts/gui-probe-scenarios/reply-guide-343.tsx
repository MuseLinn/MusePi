/**
 * Reply reading guide (#W343): floating capsule over a long assistant reply
 * with a heading outline — collapsed label tracks the scroll position, the
 * menu lists sections with the current one marked, clicking a section
 * scrolls to it. The no-outline form degrades to a back-to-start pill.
 */
import { ReplyGuide } from "@musepi/client-core/src/components/transcript/ReplyGuide";
import { useEffect, useRef } from "react";
import { countAll, mount, sleep, type GuiScenario } from "../gui-probe-helpers";

function Section({ title, blocks = 6 }: { title: string; blocks?: number }) {
	return (
		<section>
			<h2>{title}</h2>
			{Array.from({ length: blocks }, (_, i) => (
				<p key={i} style={{ height: 44, margin: "0 0 10px" }}>
					{title} 正文段落 {i + 1}。这是一段用于撑高回复长度的占位文本，模拟长回复的滚动距离。
				</p>
			))}
		</section>
	);
}

function Harness({ withHeadings, scrollTo }: { withHeadings: boolean; scrollTo: number }) {
	const boxRef = useRef<HTMLDivElement | null>(null);
	const scrollRef = useRef<HTMLDivElement | null>(null);
	useEffect(() => {
		const el = scrollRef.current;
		if (el) el.scrollTop = scrollTo;
	}, [scrollTo]);
	return (
		<div
			ref={scrollRef}
			className="gui-transcript"
			data-guide-scroller=""
			style={{ height: 480, overflowY: "auto", padding: "0 24px", position: "relative" }}
		>
			<div ref={boxRef}>
				{withHeadings ? (
					<>
						<Section title="第一章 背景" />
						<Section title="第二章 方案" />
						<Section title="第三章 验证" />
					</>
				) : (
					<>
						<p style={{ height: 900, margin: 0 }}>无标题长回复正文，持续填充高度。</p>
					</>
				)}
			</div>
			<ReplyGuide boxRef={boxRef} />
		</div>
	);
}

export default {
	"reply-guide-outline": {
		capture: "viewport",
		async render(root) {
			await mount(
				<div style={{ width: 640, padding: 16 }}>
					<Harness withHeadings scrollTo={520} />
				</div>,
				root,
			);
			await sleep(500);
			root.querySelector<HTMLElement>(".gui-reply-guide-section")?.click();
			await sleep(400);
			return undefined;
		},
		async measure(body) {
			const guide = body.querySelector<HTMLElement>("[data-reply-guide]");
			const scroller = body.querySelector<HTMLElement>("[data-guide-scroller]");
			const current = body.querySelector<HTMLElement>('[aria-current="true"]');
			return {
				guide: guide ? 1 : 0,
				label: guide?.querySelector(".gui-reply-guide-label")?.textContent?.trim() ?? "",
				menuItems: countAll(body, ".gui-reply-guide-menu button"),
				currentText: current?.textContent?.trim() ?? "",
				scrollTop: scroller ? Math.round(scroller.scrollTop) : -1,
			};
		},
		expect: {
			guide: 1,
			menuItems: 3,
		},
	},
	"reply-guide-jump": {
		capture: "viewport",
		async render(root) {
			await mount(
				<div style={{ width: 640, padding: 16 }}>
					<Harness withHeadings scrollTo={900} />
				</div>,
				root,
			);
			await sleep(500);
			root.querySelector<HTMLElement>(".gui-reply-guide-section")?.click();
			await sleep(300);
			const items = root.querySelectorAll<HTMLElement>(".gui-reply-guide-menu button");
			items[0]?.click();
			await sleep(800);
			return undefined;
		},
		async measure(body) {
			const scroller = body.querySelector<HTMLElement>("[data-guide-scroller]");
			return {
				scrollTopAfterJump: scroller ? Math.round(scroller.scrollTop) : -1,
				guideStillThere: countAll(body, "[data-reply-guide]"),
			};
		},
		expect: {
			scrollTopAfterJump: { max: 120 },
		},
	},
	"reply-guide-start-only": {
		capture: "viewport",
		async render(root) {
			await mount(
				<div style={{ width: 640, padding: 16 }}>
					<Harness withHeadings={false} scrollTo={400} />
				</div>,
				root,
			);
			await sleep(500);
			return undefined;
		},
		async measure(body) {
			return {
				startPill: countAll(body, ".gui-reply-guide-start"),
				sectionBtn: countAll(body, ".gui-reply-guide-section"),
			};
		},
		expect: {
			startPill: 1,
			sectionBtn: 0,
		},
	},
} satisfies Record<string, GuiScenario>;
