/**
 * W533: local coding engines report per-turn usage, timing and context window
 * into the transcript usage footer and the composer ContextRing / /context
 * card. Scenarios compare a local-engine reply (provider `local`, model
 * `custom-fake`) with a built-in reply carrying the same numbers, and render
 * the ring popover and /context card fed by engine-reported local readings.
 */
import { Transcript } from "@musepi/client-core/src/components/transcript/Transcript";
import { ContextUsageCard } from "@musepi/client-ui-composer/src/composer/context-dialog";
import { ContextRing } from "@musepi/client-ui-composer/src/composer/ContextRing";
import type { AssistantMessage, SessionEntry } from "@musepi/pi-wire";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, sleep } from "../gui-probe-helpers";

const T = Date.UTC(2026, 11, 19, 0, 30, 0);
const ISO = new Date(T).toISOString();

function usage(): AssistantMessage["usage"] {
	return {
		input: 1400,
		output: 341,
		cacheRead: 82700,
		cacheWrite: 1200,
		totalTokens: 85641,
		cost: { total: 0.0123 },
	};
}

function entries(provider: string, model: string): SessionEntry[] {
	return [
		{
			type: "message",
			id: "w533-u1",
			parentId: null,
			timestamp: ISO,
			message: { role: "user", content: "帮我看看这个本地引擎这一轮用了多少 token 和多久", timestamp: T },
		} as unknown as SessionEntry,
		{
			type: "message",
			id: "w533-a1",
			parentId: null,
			timestamp: new Date(T + 5000).toISOString(),
			message: {
				role: "assistant",
				provider,
				model,
				content: [{ type: "text", text: "这一轮已经完成：读完了配置并检查了当前上下文占用，下面是用量与耗时。" }],
				usage: usage(),
				stopReason: "stop",
				timestamp: T + 5000,
				duration: 4600,
				ttft: 320,
			},
		} as unknown as SessionEntry,
	];
}

function transcriptScene(provider: string, model: string) {
	const list = entries(provider, model);
	return (
		<div
			className="gui-transcript"
			style={{ width: "100%", height: "100%", boxSizing: "border-box", overflow: "auto", padding: "12px 20px" }}
		>
			<div className="tr-root" data-message-layout="flat">
				<Transcript
					entries={list}
					stream={null}
					streamDone
					activeTools={new Map()}
					working={false}
					sessionKey={`w533-${provider}`}
					lane="bot"
					botChat
					userGutter=""
					agentGutter=""
					hideBotToolActivity
					showTokenUsage
					onOpenTrace={() => {}}
				/>
			</div>
		</div>
	);
}

function usageMetrics(body: ParentNode) {
	const usageEl = body.querySelector<HTMLElement>(".tr-usage");
	const text = (usageEl?.textContent ?? "").replace(/\s+/g, " ").trim();
	const transcript = body.querySelector<HTMLElement>(".gui-transcript");
	const replyRow = usageEl?.closest<HTMLElement>(".tr-row") ?? null;
	return {
		usagePresent: usageEl !== null,
		usageText: text,
		usageHasInput: text.includes("输入") && text.includes("2.6K"),
		usageHasOutput: text.includes("输出") && text.includes("341"),
		usageHasCache: text.includes("缓存") && text.includes("98%"),
		usageHasDuration: text.includes("4.6s"),
		usageHasSpeed: text.includes("74.1 tok/s"),
		usageHasClock: /\b\d{1,2}:\d{2}\b/.test(text),
		replyHasBotTime: replyRow?.querySelector(".tr-usage-wrap > .tr-bot-time") !== null,
		replyClockCount: replyRow?.querySelectorAll(".tr-bot-time").length ?? 0,
		overflowX: transcript ? Math.max(transcript.scrollWidth - transcript.clientWidth, 0) : -1,
	};
}

function popMetrics(body: ParentNode) {
	const pop = body.querySelector<HTMLElement>(".tr-usage-pop");
	if (!pop) return { popPresent: false };
	const rect = pop.getBoundingClientRect();
	const rows = [...pop.querySelectorAll<HTMLElement>(".tr-usage-pop-row")].map(
		row =>
			`${row.querySelector(".tr-usage-pop-label")?.textContent?.trim() ?? ""}=${row.querySelector(".tr-usage-pop-value")?.textContent?.trim() ?? ""}`,
	);
	return {
		popPresent: true,
		popWidth: Math.round(rect.width),
		popHeight: Math.round(rect.height),
		popViewportOk:
			rect.left >= 0 && rect.right <= window.innerWidth && rect.top >= 0 && rect.bottom <= window.innerHeight,
		popOverflowX: Math.max(pop.scrollWidth - pop.clientWidth, 0),
		popGroups: pop.querySelectorAll(".tr-usage-pop-group").length,
		popGroupLabels: [...pop.querySelectorAll(".tr-usage-pop-group-label")].map(
			node => node.textContent?.trim() ?? "",
		),
		popRows: rows,
		popTotal: pop.querySelector(".tr-usage-pop-total-value")?.textContent?.trim() ?? null,
		popHasLocalProvider: rows.includes("提供方=local"),
		popHasLocalModel: rows.includes("模型=custom-fake"),
		popHasBuiltinProvider: rows.includes("提供方=openrouter"),
		popHasBuiltinModel: rows.includes("模型=deepseek/deepseek-v4.1-flash"),
	};
}

interface RingReadings {
	tokens: number;
	contextWindow: number;
	model: string;
	usage: {
		input: number;
		output: number;
		cacheRead: number;
		cacheWrite: number;
		totalTokens: number;
		cost: number;
		cacheHitRate: number;
	};
}

const LOCAL_RING: RingReadings = {
	tokens: 9000,
	contextWindow: 128000,
	model: "local/custom-fake",
	usage: {
		input: 1000,
		output: 300,
		cacheRead: 200,
		cacheWrite: 50,
		totalTokens: 1550,
		cost: 0.0123,
		cacheHitRate: (200 / (200 + 50 + 1000)) * 100,
	},
};

const BUILTIN_RING: RingReadings = {
	tokens: 85641,
	contextWindow: 200000,
	model: "openrouter/deepseek/deepseek-v4.1-flash",
	usage: {
		input: 1400,
		output: 341,
		cacheRead: 82700,
		cacheWrite: 1200,
		totalTokens: 85641,
		cost: 0.25,
		cacheHitRate: (82700 / (82700 + 1200 + 1400)) * 100,
	},
};

function ringScene(reading: RingReadings, anchored = true) {
	const percent = (reading.tokens / reading.contextWindow) * 100;
	return (
		<div
			style={{
				width: "100%",
				height: "100%",
				boxSizing: "border-box",
				background: "var(--color-background)",
				display: "flex",
				alignItems: "center",
				justifyContent: "center",
				padding: 24,
			}}
		>
			<ContextRing
				percent={percent}
				tokens={reading.tokens}
				contextWindow={reading.contextWindow}
				usage={reading.usage}
				anchored={anchored}
				snapcompact={null}
			/>
		</div>
	);
}

function ringMetrics(body: ParentNode) {
	const pop = body.querySelector<HTMLElement>(".gui-context-pop");
	if (!pop) return { ringPopPresent: false };
	const rect = pop.getBoundingClientRect();
	const text = (pop.textContent ?? "").replace(/\s+/g, " ").trim();
	return {
		ringPopPresent: true,
		ringPopWidth: Math.round(rect.width),
		ringPopViewportOk:
			rect.left >= 0 && rect.right <= window.innerWidth && rect.top >= 0 && rect.bottom <= window.innerHeight,
		ringPopOverflowX: Math.max(pop.scrollWidth - pop.clientWidth, 0),
		ringPopText: text,
		ringHasWindow: text.includes("128K") || text.includes("200K"),
		ringHasTokens: text.includes("9K") || text.includes("86K"),
		ringHasCacheHit: text.includes("16.0%") || text.includes("97.0%"),
		ringHasSpend: text.includes("$0.012") || text.includes("$0.250"),
		ringHasEstimated: pop.querySelector("[data-context-estimated]") !== null,
	};
}

function contextCardScene(reading: RingReadings, anchored = true) {
	return (
		<div
			style={{
				width: "100%",
				height: "100%",
				boxSizing: "border-box",
				background: "var(--color-background)",
				display: "flex",
				alignItems: "flex-start",
				justifyContent: "center",
				padding: 24,
				overflow: "auto",
			}}
		>
			<ContextUsageCard
				loading={false}
				onClose={() => {}}
				data={{
					tokens: reading.tokens,
					contextWindow: reading.contextWindow,
					percent: (reading.tokens / reading.contextWindow) * 100,
					model: reading.model,
					usage: reading.usage,
					breakdown: {
						contextWindow: reading.contextWindow,
						usedTokens: reading.tokens,
						anchored,
						systemPromptTokens: 2000,
						systemToolsTokens: 1000,
						systemContextTokens: 0,
						skillsTokens: 0,
						messagesTokens: reading.tokens - 3000,
					},
				}}
			/>
		</div>
	);
}

function cardMetrics(body: ParentNode) {
	const panel = body.querySelector<HTMLElement>(".gui-quota-panel");
	if (!panel) return { cardPresent: false };
	const text = (panel.textContent ?? "").replace(/\s+/g, " ").trim();
	return {
		cardPresent: true,
		cardWidth: Math.round(panel.getBoundingClientRect().width),
		cardHasModel: text.includes("local/custom-fake") || text.includes("openrouter/deepseek/deepseek-v4.1-flash"),
		cardHasWindow: text.includes("128K") || text.includes("200K"),
		cardHasCacheHit: text.includes("16.0%") || text.includes("97.0%"),
		cardHasSpend: text.includes("$0.012") || text.includes("$0.250"),
		cardHasEstimated: panel.querySelector("[data-context-estimated]") !== null,
		cardOverflowX: Math.max(panel.scrollWidth - panel.clientWidth, 0),
		viewportOverflowX: Math.max(document.documentElement.scrollWidth - window.innerWidth, 0),
	};
}

export default {
	"w533-transcript-local": {
		capture: ".gui-transcript",
		async render(root) {
			await mount(<div style={{ width: "100%", height: 620 }}>{transcriptScene("local", "custom-fake")}</div>, root);
			await sleep(400);
		},
		measure: usageMetrics,
		expect: {
			usagePresent: true,
			usageHasInput: true,
			usageHasOutput: true,
			usageHasCache: true,
			usageHasDuration: true,
			usageHasSpeed: true,
			usageHasClock: false,
			replyHasBotTime: true,
			replyClockCount: 1,
			overflowX: 0,
		},
	},
	"w533-transcript-local-usage-open": {
		capture: "viewport",
		async render(root) {
			await mount(<div style={{ width: "100%", height: 620 }}>{transcriptScene("local", "custom-fake")}</div>, root);
			await sleep(400);
			root.querySelector<HTMLButtonElement>(".tr-usage--button")?.click();
			await sleep(420);
		},
		measure(body: ParentNode) {
			return { ...usageMetrics(body), ...popMetrics(body) };
		},
		expect: {
			usagePresent: true,
			usageHasClock: false,
			popPresent: true,
			popGroups: 4,
			popGroupLabels: ["输入", "输出", "耗时与速度", "模型与提供方"],
			popTotal: "85,641 tok",
			popHasLocalProvider: true,
			popHasLocalModel: true,
			popHasBuiltinProvider: false,
			popHasBuiltinModel: false,
			popOverflowX: 0,
			popViewportOk: true,
		},
	},
	"w533-transcript-builtin-usage-open": {
		capture: "viewport",
		async render(root) {
			await mount(
				<div style={{ width: "100%", height: 620 }}>
					{transcriptScene("openrouter", "deepseek/deepseek-v4.1-flash")}
				</div>,
				root,
			);
			await sleep(400);
			root.querySelector<HTMLButtonElement>(".tr-usage--button")?.click();
			await sleep(420);
		},
		measure(body: ParentNode) {
			return { ...usageMetrics(body), ...popMetrics(body) };
		},
		expect: {
			usagePresent: true,
			usageHasClock: false,
			popPresent: true,
			popGroups: 4,
			popTotal: "85,641 tok",
			popHasLocalProvider: false,
			popHasLocalModel: false,
			popHasBuiltinProvider: true,
			popHasBuiltinModel: true,
			popOverflowX: 0,
			popViewportOk: true,
		},
	},
	"w533-context-ring-local-open": {
		capture: "viewport",
		async render(root) {
			await mount(ringScene(LOCAL_RING), root);
			await sleep(300);
			root.querySelector<HTMLButtonElement>(".gui-context-ring-btn")?.click();
			await sleep(420);
		},
		measure: ringMetrics,
		expect: {
			ringPopPresent: true,
			ringPopViewportOk: true,
			ringPopOverflowX: 0,
			ringHasWindow: true,
			ringHasTokens: true,
			ringHasCacheHit: true,
			ringHasSpend: true,
			ringHasEstimated: false,
		},
	},
	"w533-context-ring-local-estimated-open": {
		capture: "viewport",
		async render(root) {
			await mount(ringScene(LOCAL_RING, false), root);
			await sleep(300);
			root.querySelector<HTMLButtonElement>(".gui-context-ring-btn")?.click();
			await sleep(420);
		},
		measure: ringMetrics,
		expect: {
			ringPopPresent: true,
			ringPopViewportOk: true,
			ringPopOverflowX: 0,
			ringHasEstimated: true,
		},
	},
	"w533-context-ring-builtin-open": {
		capture: "viewport",
		async render(root) {
			await mount(ringScene(BUILTIN_RING), root);
			await sleep(300);
			root.querySelector<HTMLButtonElement>(".gui-context-ring-btn")?.click();
			await sleep(420);
		},
		measure: ringMetrics,
		expect: {
			ringPopPresent: true,
			ringPopViewportOk: true,
			ringPopOverflowX: 0,
			ringHasWindow: true,
			ringHasTokens: true,
			ringHasCacheHit: true,
			ringHasSpend: true,
			ringHasEstimated: false,
		},
	},
	"w533-context-card-local": {
		capture: ".gui-quota-panel",
		async render(root) {
			await mount(contextCardScene(LOCAL_RING), root);
			await sleep(320);
		},
		measure: cardMetrics,
		expect: {
			cardPresent: true,
			cardHasModel: true,
			cardHasWindow: true,
			cardHasCacheHit: true,
			cardHasSpend: true,
			cardHasEstimated: false,
			cardOverflowX: 0,
			viewportOverflowX: 0,
		},
	},
	"w533-context-card-local-estimated": {
		capture: ".gui-quota-panel",
		async render(root) {
			await mount(contextCardScene(LOCAL_RING, false), root);
			await sleep(320);
		},
		measure: cardMetrics,
		expect: {
			cardPresent: true,
			cardHasEstimated: true,
			cardOverflowX: 0,
			viewportOverflowX: 0,
		},
	},
} satisfies Record<string, GuiScenario>;
