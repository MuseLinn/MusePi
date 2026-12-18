/**
 * CUA identity surfaces (#W326): the holders indicator bar (real
 * indicatorHtml output over a busy backdrop) and the glow corner bot
 * label (the real glow.html page in an iframe, fed a fake bridge theme
 * + target — the harness has no Electron main to drive it).
 */
import type { GuiScenario } from "../gui-probe-helpers";
import { countAll, mount, sleep } from "../gui-probe-helpers";
import glowHtmlBundle from "../../electron/glow.html" with { type: "text" };
// @ts-expect-error -- main-process CJS carries no type declarations
import indicatorCjs from "../../electron/computer-indicator.cjs";

const glowHtml = glowHtmlBundle as unknown as string;

const { indicatorHtml } = indicatorCjs as {
	indicatorHtml(entries: unknown[], labels: Record<string, string>): string;
};

const BUSY =
	"repeating-linear-gradient(45deg, #b3543f 0 26px, #3f6db3 26px 52px, #e0a94a 52px 78px)";

const entry = {
	botId: "bot-1",
	name: "鲸娘",
	appKey: "chrome",
	appName: "Chrome",
	sinceTs: Date.now() - 125_000,
	level: "holding",
};

export default {
	"cua-indicator-bar": {
		capture: "viewport",
		async render(root) {
			await mount(
				<div
					style={{
						position: "relative",
						width: 900,
						height: 300,
						background: BUSY,
						overflow: "hidden",
					}}
				>
					<div
						// The bar page is a full document; mount its body markup.
						dangerouslySetInnerHTML={{
							__html: indicatorHtml([entry], {
								stop: "停止",
								stopAll: "停止全部",
								letGo: "让它继续",
								state: "AI 正在操作桌面",
								waiting: "AI 正在等待",
							}).replace(/<script>[\s\S]*?<\/script>/, ""),
						}}
					/>
				</div>,
				root,
			);
			await sleep(300);
			return undefined;
		},
		async measure(body) {
			return {
				bars: countAll(body, ".bar"),
				stops: countAll(body, ".stop"),
				status: body.querySelector(".status")?.textContent?.trim() ?? "",
				live: countAll(body, ".bar .live"),
			};
		},
		expect: {
			bars: 1,
			stops: 1,
			status: "AI 正在操作桌面",
			live: 1,
		},
	},
	"cua-glow-target": {
		capture: "viewport",
		async render(root) {
			await mount(
				<div style={{ width: 900, height: 520 }}>
					<iframe
						title="glow"
						style={{ width: "100%", height: "100%", border: 0, background: "#20242e" }}
						srcDoc={glowHtml}
					/>
				</div>,
				root,
			);
			await sleep(300);
			const frame = root.querySelector<HTMLIFrameElement>("iframe");
			const win = frame?.contentWindow;
			if (!win) return undefined;
			const cbs: { theme: ((payload: unknown) => void) | null; target: ((ev: unknown) => void) | null } = {
				theme: null,
				target: null,
			};
			(win as unknown as { glowBridge: unknown }).glowBridge = {
				onTheme: (cb: (p: unknown) => void) => {
					cbs.theme = cb;
				},
				onTarget: (cb: (e: never) => void) => {
					cbs.target = cb as (e: unknown) => void;
				},
				onEnding: () => {},
				onRestart: () => {},
			};
			await sleep(250);
			cbs.theme?.({ accent: "#4c8dff" });
			cbs.target?.({
				kind: "click",
				rect: { x: 300, y: 180, width: 260, height: 120 },
				point: { x: 430, y: 240 },
				title: "Save",
			});
			await sleep(600);
			return undefined;
		},
		async measure(body) {
			const doc = body.querySelector<HTMLIFrameElement>("iframe")?.contentDocument;
			return {
				badge: doc?.querySelectorAll(".badge").length ?? -1,
				botLabel: doc?.querySelectorAll(".bot-label").length ?? -1,
				targetLabel: doc?.querySelector(".target-label")?.textContent?.trim() ?? "",
				cursorLabel: doc?.querySelector(".agent-cursor-label")?.textContent?.trim() ?? "",
				edges: doc && (getComputedStyle(doc.body, "::before").backgroundImage || "").includes("gradient") ? 1 : 0,
			};
		},
		expect: {
			badge: 0,
			botLabel: 0,
			targetLabel: "点击 · Save",
			cursorLabel: "点击",
			edges: 1,
		},
	},
} satisfies Record<string, GuiScenario>;
