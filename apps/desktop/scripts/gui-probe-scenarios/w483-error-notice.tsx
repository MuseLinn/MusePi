/**
 * W483 failed-turn copy + technical details (desktop 860 and narrow 390).
 *
 * Renders the real Transcript with real transcript.css: an interrupted turn
 * with an original error (collapsed + expanded), an interrupted turn with no
 * original text, and a failed model request with short and long original text.
 * The old surface showed a short "request interrupted/failed" label (or nothing
 * at all when errorMessage was empty); the new one always shows the humanized
 * sentence and keeps code + original behind the shared Disclosure.
 */
import { setLocale, t } from "@musepi/client-core/src/i18n/index.js";
import { Transcript } from "@musepi/client-core/src/components/transcript/Transcript";
import type { SessionEntry } from "@musepi/pi-wire";
import type { CSSProperties, ReactNode } from "react";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, sleep } from "../gui-probe-helpers";

setLocale("zh-CN");

function userMessage(): SessionEntry {
	return {
		type: "message",
		id: "w483-user",
		parentId: null,
		timestamp: "2026-10-05T00:00:00.000Z",
		message: { role: "user", content: "帮我看一下这个结论是否落地。", timestamp: 1 },
	} as unknown as SessionEntry;
}

function assistantMessage(input: {
	id: string;
	text?: string;
	stopReason: "aborted" | "error";
	errorMessage?: string;
}): SessionEntry {
	return {
		type: "message",
		id: input.id,
		parentId: null,
		timestamp: "2026-10-05T00:00:01.000Z",
		message: {
			role: "assistant",
			content: input.text ? [{ type: "text", text: input.text }] : [],
			stopReason: input.stopReason,
			...(input.errorMessage === undefined ? {} : { errorMessage: input.errorMessage }),
			timestamp: 2,
		},
	} as unknown as SessionEntry;
}

const SHORT_ORIGINAL = "429 rate limited: the request was rejected before a reply started";
const LONG_ORIGINAL = `${"provider failure body line. ".repeat(140)}ENDTAIL`;
const ABORTED_TEXT = "我已经检查完配色，正在整理关键结论……";

const abortedWithOriginal = [
	userMessage(),
	assistantMessage({
		id: "w483-a-aborted",
		text: ABORTED_TEXT,
		stopReason: "aborted",
		errorMessage: "aborted by user",
	}),
];
const abortedWithoutOriginal = [
	userMessage(),
	assistantMessage({ id: "w483-a-empty", stopReason: "aborted" }),
];
const errorShort = [
	userMessage(),
	assistantMessage({ id: "w483-a-err-short", stopReason: "error", errorMessage: SHORT_ORIGINAL }),
];
const errorLong = [
	userMessage(),
	assistantMessage({ id: "w483-a-err-long", stopReason: "error", errorMessage: LONG_ORIGINAL }),
];

function frame(entries: SessionEntry[]): ReactNode {
	return (
		<div
			className="gui-transcript"
			style={
				{
					width: "min(820px, calc(100vw - 40px))",
					padding: "16px 20px",
					boxSizing: "border-box",
				} as CSSProperties
			}
		>
			<Transcript
				entries={entries}
				stream={null}
				streamDone={true}
				activeTools={new Map()}
				working={false}
				messageLayout="flat"
			/>
		</div>
	);
}

async function renderEntries(root: HTMLElement, entries: SessionEntry[], expand: boolean): Promise<void> {
	setLocale("zh-CN");
	await mount(frame(entries), root);
	if (expand) {
		root.querySelector<HTMLButtonElement>(".tr-error-details-summary")?.click();
		await sleep(450);
	} else {
		await sleep(250);
	}
}

function boxOf(el: Element | null | undefined) {
	const rect = el?.getBoundingClientRect();
	return rect ? { w: Math.round(rect.width), h: Math.round(rect.height) } : null;
}

function measure(body: ParentNode) {
	const stage = body.querySelector<HTMLElement>(".gui-transcript");
	const errorBody = body.querySelector<HTMLElement>(".tr-error-body");
	const summary = body.querySelector<HTMLButtonElement>(".tr-error-details-summary");
	const details = body.querySelector<HTMLElement>(".tr-error-details");
	const detailsBody = body.querySelector<HTMLElement>(".tr-error-details .gui-collapse");
	const original = body.querySelector<HTMLElement>(".tr-error-details-original");
	const copy = body.querySelector<HTMLButtonElement>(".tr-error-details-copy");
	const status = body.querySelector<HTMLElement>(".tr-error-details-status");
	const text = body.textContent ?? "";
	const originalStyle = original ? getComputedStyle(original) : null;
	return {
		errorBodyCount: body.querySelectorAll(".tr-error-body").length,
		message: body.querySelector(".tr-error-body-message")?.textContent ?? null,
		oldLabelAbsent: !/请求已中断|请求失败|Request interrupted|Request failed/.test(text),
		code: body.querySelector(".tr-error-details-code")?.textContent ?? null,
		errorCodeAttr: errorBody?.getAttribute("data-error-code") ?? null,
		summaryText: summary?.textContent ?? null,
		summaryExpanded: summary?.getAttribute("aria-expanded") ?? null,
		detailsOpen: details?.getAttribute("data-open") ?? null,
		detailsBodyHidden: detailsBody?.getAttribute("aria-hidden") ?? null,
		summaryHeight: boxOf(summary)?.h ?? 0,
		copyHeight: boxOf(copy)?.h ?? 0,
		copyLabel: copy?.textContent ?? null,
		copyAriaLabel: copy?.getAttribute("aria-label") ?? null,
		statusText: status?.textContent ?? null,
		statusRole: status?.getAttribute("role") ?? null,
		statusLive: status?.getAttribute("aria-live") ?? null,
		originalLength: original?.textContent?.length ?? 0,
		originalTail: original?.textContent?.includes("ENDTAIL") ?? false,
		originalHeight: boxOf(original)?.h ?? 0,
		originalOverflowY: originalStyle?.overflowY ?? null,
		originalScrolls: original ? original.scrollHeight > original.clientHeight + 1 : false,
		emptyText: body.querySelector(".tr-error-details-empty")?.textContent ?? null,
		nestedButtonCount: body.querySelectorAll("button button").length,
		horizontalOverflow: stage ? stage.scrollWidth > stage.clientWidth + 1 : false,
		coarse: typeof matchMedia === "function" ? matchMedia("(pointer: coarse)").matches : false,
	};
}

const collapsedBase = {
	errorBodyCount: 1,
	oldLabelAbsent: true,
	code: "INTERRUPTED",
	errorCodeAttr: "INTERRUPTED",
	summaryText: "技术详情",
	summaryExpanded: "false",
	detailsOpen: null,
	detailsBodyHidden: "true",
	copyLabel: "复制",
	statusText: "",
	statusRole: "status",
	statusLive: "polite",
	nestedButtonCount: 0,
	horizontalOverflow: false,
	summaryHeight: { min: 32 },
	copyHeight: { min: 32 },
} as const;

const expandedBase = {
	...collapsedBase,
	summaryExpanded: "true",
	detailsOpen: "true",
	detailsBodyHidden: "false",
	copyAriaLabel: "复制技术详情",
} as const;

export default {
	"w483-error-aborted-collapsed": {
		capture: ".gui-transcript",
		async render(root: HTMLElement) {
			await renderEntries(root, abortedWithOriginal, false);
		},
		measure(body: ParentNode) {
			return measure(body);
		},
		expect: {
			...collapsedBase,
			message: t("general.turnInterruptedMessage"),
			originalTail: false,
		},
	},
	"w483-error-aborted-expanded": {
		capture: ".gui-transcript",
		async render(root: HTMLElement) {
			await renderEntries(root, abortedWithOriginal, true);
		},
		measure(body: ParentNode) {
			return measure(body);
		},
		expect: {
			...expandedBase,
			message: t("general.turnInterruptedMessage"),
			originalLength: "aborted by user".length,
			emptyText: null,
		},
	},
	"w483-error-aborted-empty": {
		capture: ".gui-transcript",
		async render(root: HTMLElement) {
			await renderEntries(root, abortedWithoutOriginal, false);
		},
		measure(body: ParentNode) {
			return measure(body);
		},
		expect: {
			...collapsedBase,
			message: t("general.turnInterruptedMessage"),
			originalLength: 0,
			emptyText: t("general.errorNoTechnicalInfo"),
		},
	},
	"w483-error-short": {
		capture: ".gui-transcript",
		async render(root: HTMLElement) {
			await renderEntries(root, errorShort, false);
		},
		measure(body: ParentNode) {
			return measure(body);
		},
		expect: {
			...collapsedBase,
			message: t("general.turnFailedMessage"),
			code: "ERROR",
			errorCodeAttr: "ERROR",
			originalLength: SHORT_ORIGINAL.length,
			emptyText: null,
		},
	},
	"w483-error-long-collapsed": {
		capture: ".gui-transcript",
		async render(root: HTMLElement) {
			await renderEntries(root, errorLong, false);
		},
		measure(body: ParentNode) {
			return measure(body);
		},
		expect: {
			...collapsedBase,
			message: t("general.turnFailedMessage"),
			code: "ERROR",
			errorCodeAttr: "ERROR",
			originalLength: LONG_ORIGINAL.length,
			originalTail: true,
		},
	},
	"w483-error-long-expanded": {
		capture: ".gui-transcript",
		async render(root: HTMLElement) {
			await renderEntries(root, errorLong, true);
		},
		measure(body: ParentNode) {
			return measure(body);
		},
		expect: {
			...expandedBase,
			message: t("general.turnFailedMessage"),
			code: "ERROR",
			errorCodeAttr: "ERROR",
			originalLength: LONG_ORIGINAL.length,
			originalTail: true,
			originalOverflowY: "auto",
			originalScrolls: true,
			originalHeight: { min: 40, max: 200 },
			emptyText: null,
		},
	},
} satisfies Record<string, GuiScenario>;
