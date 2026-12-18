/**
 * W515 background helper card (`HelperCard`), real component + real stylesheet
 * in headless Chromium. Scenarios:
 *
 * - collapsed: running helper folded to the header row + truncated task line
 * - running: expanded with a long task and live progress (+ Stop helper)
 * - completed: expanded with a long result in the bounded scroll area
 * - failed: expanded with the error text
 * - stopped: expanded with the stopped note (result/progress ignored)
 * - stop-busy: Stop helper clicked, pending promise → disabled "Stopping…"
 * - stop-error: Stop helper rejects → role="alert", running status unchanged
 *
 * `--width 1180` is the desktop run; `--width 860` is the narrow run where the
 * root is capped at 320px so the card renders at the narrow column width.
 */
import { HelperCard, type HelperCardData } from "@musepi/client-core/src/components/HelperCard";
import {
	type GuiScenario,
	clickText,
	countAll,
	measure,
	mount,
} from "../gui-probe-helpers";

const SELECTORS = {
	card: ".gui-helper-card",
	tile: ".gui-cred-tile",
	name: ".gui-helper-name",
	status: ".gui-helper-status",
	statusText: ".gui-helper-status-text",
	chevron: ".gui-helper-chevron",
	toggle: ".gui-helper-toggle",
	summary: ".gui-helper-summary",
	body: ".gui-helper-body",
	task: ".gui-helper-task",
	progress: ".gui-helper-progress",
	result: ".gui-helper-result",
	note: ".gui-helper-note",
	fallback: ".gui-helper-fallback",
	stop: ".gui-helper-stop",
	error: ".gui-helper-error",
};

const noop = async (): Promise<void> => {};

const LONG_TASK = [
	"先在发布日历里找出最近三次桌面端发布，整理每一个涉及安全修复的条目。",
	"对每个条目记录：版本号、修复摘要、受影响的通道（稳定版或测试版）、是否需要重启，以及在升级说明里应该怎么写。",
	"注意：只报告能从变更记录和发布说明中互相印证的结论；找不到证据的猜测不要写进最终清单。",
	"最后按版本从新到旧排列，附一段不超过三行的摘要，并给出你最不确定的一项和原因。",
	"参考地址：https://example.com/releases/notes/security/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
].join("\n");

const RUNNING_PROGRESS = "已核对 3 / 5 个发布页面，正在比对安全修复的 CVE 引用与受影响通道…";

const SHORT_TASK = "整理最近三次发布说明里的安全修复条目，并标注版本与影响范围。";

const LONG_RESULT = [
	"已完成整理，共找到 4 项需要关注的安全修复：",
	"",
	"1. 0.8.3 · 稳定版 · 修复会话恢复时的权限校验遗漏，需要重启；升级说明建议单独成段。",
	"2. 0.8.2 · 稳定版 · 修复凭据请求卡在窄屏下的键盘焦点问题，无需重启。",
	"3. 0.8.2-beta.2 · 测试版 · 修复后台任务结果回注时的重复通知，无需重启。",
	"4. 0.8.1 · 稳定版 · 修复导出 HTML 时路径转义不完整，需要重启。",
	"",
	"最不确定的一项：0.8.2-beta.2 的修复是否合入了 0.8.3 的稳定版分支，现有发布说明没有明确写出，建议查看分支差异确认。",
	"补充细节：".concat(
		"该项同时涉及桌面端与移动端的会话缓存，需要分别核对两边的发布页面；".repeat(8),
	),
	"https://example.com/releases/notes/security/RRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRRR",
].join("\n");

function sizeRoot(root: HTMLElement): void {
	root.style.width = "100%";
	if (typeof window !== "undefined" && window.innerWidth < 1000) root.style.maxWidth = "320px";
}

function cardOverflow(body: ParentNode): number {
	const card = body.querySelector<HTMLElement>(".gui-helper-card");
	if (!card) return 0;
	return Math.max(card.scrollWidth - card.clientWidth, 0);
}

function snap(body: ParentNode): Record<string, unknown> {
	const card = body.querySelector<HTMLElement>(".gui-helper-card");
	const toggle = body.querySelector<HTMLButtonElement>(".gui-helper-toggle");
	const summary = body.querySelector<HTMLElement>(".gui-helper-summary");
	const status = body.querySelector<HTMLElement>(".gui-helper-status");
	const statusIcon = body.querySelector<SVGElement>(".gui-helper-status-icon");
	const stop = body.querySelector<HTMLButtonElement>(".gui-helper-stop");
	const alert = body.querySelector('[role="alert"]');
	const summaryStyle = summary ? getComputedStyle(summary) : null;
	const bodyNode = body.querySelector<HTMLElement>(".gui-helper-body");
	return {
		elements: measure(body, SELECTORS),
		nameText: body.querySelector(".gui-helper-name")?.textContent ?? null,
		tileIconHref: body.querySelector(".gui-cred-tile use")?.getAttribute("href") ?? null,
		statusLabel: body.querySelector(".gui-helper-status-text")?.textContent ?? null,
		bodyPresent: bodyNode !== null,
		statusIconHref: body.querySelector(".gui-helper-status-icon use")?.getAttribute("href") ?? null,
		statusModifier: status?.classList.contains("gui-helper-status--running")
			? "running"
			: status?.classList.contains("gui-helper-status--completed")
				? "completed"
				: status?.classList.contains("gui-helper-status--failed")
					? "failed"
					: status?.classList.contains("gui-helper-status--stopped")
						? "stopped"
						: null,
		statusAnimation: statusIcon ? getComputedStyle(statusIcon).animationName : null,
		chevronHref: body.querySelector(".gui-helper-chevron use")?.getAttribute("href") ?? null,
		chevronOpen: body.querySelector(".gui-helper-chevron")?.classList.contains("gui-ask-card-chevron--open") ?? false,
		expanded: toggle?.getAttribute("aria-expanded") ?? null,
		ariaControlsMatches: bodyNode !== null && toggle?.getAttribute("aria-controls") === bodyNode.id,
		summaryText: summary?.textContent ?? null,
		summaryTruncated: summary !== null && summary.scrollWidth > summary.clientWidth,
		summaryWhiteSpace: summaryStyle?.whiteSpace ?? null,
		summaryTextOverflow: summaryStyle?.textOverflow ?? null,
		taskText: body.querySelector(".gui-helper-task")?.textContent ?? null,
		progressText: body.querySelector(".gui-helper-progress")?.textContent ?? null,
		resultText: body.querySelector(".gui-helper-result")?.textContent ?? null,
		noteText: body.querySelector(".gui-helper-note")?.textContent ?? null,
		fallbackText: body.querySelector(".gui-helper-fallback")?.textContent ?? null,
		labels: [...body.querySelectorAll(".gui-helper-label")].map(label => label.textContent),
		stopText: stop?.textContent ?? null,
		stopDisabled: stop?.disabled ?? false,
		stopCount: countAll(body, ".gui-helper-stop"),
		primaryCount: countAll(body, ".gui-btn-primary"),
		buttonCount: countAll(body, "button"),
		titleAttrs: countAll(body, "[title]"),
		errorText: alert?.textContent ?? null,
		errorRole: alert?.getAttribute("role") ?? null,
		errorCount: countAll(body, '[role="alert"]'),
		helperStatus: card?.getAttribute("data-helper-status") ?? null,
		cardWidth: card ? Math.round(card.getBoundingClientRect().width) : 0,
		cardHeight: card ? Math.round(card.getBoundingClientRect().height) : 0,
		overflowPx: cardOverflow(body),
		// Text inside the bounded scroll area must wrap, not get clipped sideways.
		textClipPx: Math.max(
			0,
			...Array.from(
				body.querySelectorAll<HTMLElement>(".gui-helper-text"),
				el => el.scrollWidth - el.clientWidth,
			),
		),
	};
}

async function mountHelper(
	root: HTMLElement,
	helper: HelperCardData,
	onStop?: () => Promise<void>,
): Promise<void> {
	sizeRoot(root);
	await mount(<HelperCard helper={helper} onStop={onStop} />, root);
}

async function expand(root: HTMLElement): Promise<void> {
	await clickText(root, ".gui-helper-toggle", "");
}

export default {
	collapsed: {
		capture: ".gui-helper-card",
		async render(root) {
			await mountHelper(
				root,
				{
					helperId: "w515-collapsed",
					name: "Research helper",
					task: LONG_TASK,
					status: "running",
					progress: RUNNING_PROGRESS,
				},
				noop,
			);
		},
		async measure(body) {
			return snap(body);
		},
		expect: {
			card: { "box.w": { min: 280, max: 470 }, "box.h": { min: 130, max: 200 } },
			tile: { "box.w": { min: 34, max: 38 }, "box.h": { min: 34, max: 38 } },
			nameText: "Research helper",
			statusLabel: "运行中",
			statusModifier: "running",
			statusIconHref: "#oc-loader",
			statusAnimation: "gui-helper-pulse",
			tileIconHref: "#oc-robot",
			chevronHref: "#oc-arrow-down-s",
			chevronOpen: false,
			expanded: "false",
			ariaControlsMatches: false,
			summaryText: LONG_TASK,
			summaryTruncated: true,
			summaryWhiteSpace: "nowrap",
			summaryTextOverflow: "ellipsis",
			bodyPresent: false,
			stopText: "停止帮手",
			stopDisabled: false,
			stopCount: 1,
			primaryCount: 0,
			buttonCount: 2,
			titleAttrs: 0,
			errorCount: 0,
			overflowPx: 0,
			textClipPx: 0,
		},
	},

	running: {
		capture: ".gui-helper-card",
		async render(root) {
			await mountHelper(
				root,
				{
					helperId: "w515-running",
					name: "Research helper",
					task: LONG_TASK,
					status: "running",
					progress: RUNNING_PROGRESS,
				},
				noop,
			);
			await expand(root);
		},
		async measure(body) {
			return snap(body);
		},
		expect: {
			card: { "box.w": { min: 280, max: 470 }, "box.h": { min: 220, max: 520 } },
			statusLabel: "运行中",
			statusModifier: "running",
			statusIconHref: "#oc-loader",
			statusAnimation: "gui-helper-pulse",
			expanded: "true",
			ariaControlsMatches: true,
			summaryText: null,
			bodyPresent: true,
			body: { display: "flex" },
			taskText: LONG_TASK,
			progressText: RUNNING_PROGRESS,
			labels: ["任务", "进度"],
			resultText: null,
			stopText: "停止帮手",
			stopDisabled: false,
			stopCount: 1,
			primaryCount: 0,
			titleAttrs: 0,
			overflowPx: 0,
			textClipPx: 0,
		},
	},

	completed: {
		capture: ".gui-helper-card",
		async render(root) {
			await mountHelper(root, {
				helperId: "w515-completed",
				name: "Research helper",
				task: SHORT_TASK,
				status: "completed",
				result: LONG_RESULT,
			});
			await expand(root);
		},
		async measure(body) {
			return snap(body);
		},
		expect: {
			card: { "box.w": { min: 280, max: 470 }, "box.h": { min: 280, max: 560 } },
			statusLabel: "已完成",
			statusModifier: "completed",
			statusIconHref: "#oc-check",
			statusAnimation: "none",
			expanded: "true",
			ariaControlsMatches: true,
			taskText: SHORT_TASK,
			resultText: LONG_RESULT,
			progressText: null,
			labels: ["任务", "结果"],
			stopCount: 0,
			primaryCount: 0,
			titleAttrs: 0,
			errorCount: 0,
			overflowPx: 0,
			textClipPx: 0,
		},
	},

	failed: {
		capture: ".gui-helper-card",
		async render(root) {
			await mountHelper(root, {
				helperId: "w515-failed",
				name: "Research helper",
				task: SHORT_TASK,
				status: "failed",
				result: "Error: 浏览器页面超时（第 2 步），没有拿到发布说明。\n请稍后重试。",
			});
			await expand(root);
		},
		async measure(body) {
			return snap(body);
		},
		expect: {
			statusLabel: "已失败",
			statusModifier: "failed",
			statusIconHref: "#oc-alert",
			statusAnimation: "none",
			expanded: "true",
			taskText: SHORT_TASK,
			resultText: "Error: 浏览器页面超时（第 2 步），没有拿到发布说明。\n请稍后重试。",
			labels: ["任务", "错误信息"],
			stopCount: 0,
			fallbackText: null,
			overflowPx: 0,
			textClipPx: 0,
		},
	},

	stopped: {
		capture: ".gui-helper-card",
		async render(root) {
			await mountHelper(root, {
				helperId: "w515-stopped",
				name: "Research helper",
				task: SHORT_TASK,
				status: "stopped",
				progress: "ignored progress",
				result: "stopped",
			});
			await expand(root);
		},
		async measure(body) {
			return snap(body);
		},
		expect: {
			statusLabel: "已停止",
			statusModifier: "stopped",
			statusIconHref: "#oc-stop",
			statusAnimation: "none",
			expanded: "true",
			noteText: "帮手在完成前被停止了，没有返回结果。",
			progressText: null,
			resultText: null,
			labels: ["任务"],
			stopCount: 0,
			overflowPx: 0,
			textClipPx: 0,
		},
	},

	"stop-busy": {
		capture: ".gui-helper-card",
		async render(root) {
			await mountHelper(
				root,
				{
					helperId: "w515-stop-busy",
					name: "Research helper",
					task: SHORT_TASK,
					status: "running",
					progress: RUNNING_PROGRESS,
				},
				() => new Promise<void>(() => {}),
			);
			await expand(root);
			await clickText(root, "button", "停止帮手");
		},
		async measure(body) {
			return snap(body);
		},
		expect: {
			statusLabel: "运行中",
			statusModifier: "running",
			statusAnimation: "gui-helper-pulse",
			expanded: "true",
			stopText: "停止中…",
			stopDisabled: true,
			stopCount: 1,
			primaryCount: 0,
			errorCount: 0,
			progressText: RUNNING_PROGRESS,
			overflowPx: 0,
			textClipPx: 0,
		},
	},

	"stop-error": {
		capture: ".gui-helper-card",
		async render(root) {
			await mountHelper(
				root,
				{
					helperId: "w515-stop-error",
					name: "Research helper",
					task: SHORT_TASK,
					status: "running",
					progress: RUNNING_PROGRESS,
				},
				async () => {
					throw new Error("Could not stop the helper — request timed out.");
				},
			);
			await expand(root);
			await clickText(root, "button", "停止帮手");
		},
		async measure(body) {
			return snap(body);
		},
		expect: {
			statusLabel: "运行中",
			statusModifier: "running",
			helperStatus: "running",
			expanded: "true",
			stopText: "停止帮手",
			stopDisabled: false,
			stopCount: 1,
			errorText: "Could not stop the helper — request timed out.",
			errorRole: "alert",
			errorCount: 1,
			progressText: RUNNING_PROGRESS,
			overflowPx: 0,
			textClipPx: 0,
		},
	},
} satisfies Record<string, GuiScenario>;
