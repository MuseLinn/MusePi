import { randomBytes } from "node:crypto";
import { logger } from "@musepi/pi-utils";
import type { ChannelAdapter, ChannelCapabilities, ChannelSendPayload, ChannelStatus } from "./types";

/** Official HarmonyOS 负一屏 today-task upload endpoint (production). */
export const HUAWEI_TODAY_DEFAULT_URL =
	"https://hiboard-claw-drcn.ai.dbankcloud.cn/distribution/message/cloud/claw/msg/upload";
export const HUAWEI_TODAY_CONTENT_LIMIT = 5000;
export const HUAWEI_TODAY_TITLE_LIMIT = 64;
export const HUAWEI_TODAY_USER_AGENT = "OpenClaw-TaskPusher/2.0";

export interface HuaweiTodayMessage {
	msgId: string;
	scheduleTaskId: string;
	scheduleTaskName: string;
	summary: string;
	result: string;
	content: string;
	source: "MusePi";
	taskFinishTime: number;
}

export interface HuaweiTodayPayload {
	data: {
		authCode: string;
		msgContent: HuaweiTodayMessage[];
	};
}

/** Truncate on a character budget, preferring a nearby newline so a card
 *  body does not end mid-line. */
export function truncateHuaweiTodayText(text: string, limit: number): string {
	const trimmed = text.trim();
	if (trimmed.length <= limit) return trimmed;
	const budget = Math.max(limit - 1, 1);
	const slice = trimmed.slice(0, budget);
	const breakAt = Math.max(slice.lastIndexOf("\n"), slice.lastIndexOf(" "));
	const head = (breakAt >= budget * 0.6 ? slice.slice(0, breakAt) : slice).trimEnd();
	return `${head}…`;
}

export function buildHuaweiTodayPayload(
	authCode: string,
	payload: ChannelSendPayload,
	nowMs = Date.now(),
): HuaweiTodayPayload {
	const name = truncateHuaweiTodayText(payload.taskName?.trim() || "MusePi task", HUAWEI_TODAY_TITLE_LIMIT);
	const body = payload.markdown?.trim() || payload.text;
	return {
		data: {
			authCode,
			msgContent: [
				{
					msgId: `musepi_${Math.floor(nowMs / 1000)}_${randomBytes(4).toString("hex")}`,
					scheduleTaskId: payload.taskName?.trim() || "musepi-task",
					scheduleTaskName: name,
					summary: name,
					result: payload.taskResult?.trim() || "completed",
					content: truncateHuaweiTodayText(body, HUAWEI_TODAY_CONTENT_LIMIT),
					source: "MusePi",
					taskFinishTime: Math.floor(nowMs / 1000),
				},
			],
		},
	};
}

/** Huawei today-screen (负一屏) push channel — official today-task protocol.
 *  POST a task-result card with the association authCode. Push-only: no
 *  incoming messages.
 *
 *  Enable: 负一屏 → 动态管理 → 关联账号 → 开启 Claw 关联, then paste the
 *  generated authCode here. */
const HUAWEI_TODAY_CAPABILITIES: ChannelCapabilities = {
	mode: "push-only",
	streaming: "none",
	interactiveActions: "none",
	messageMutation: { edit: false, recall: false },
	threads: false,
	inbound: { images: false, files: false, voice: false },
	outbound: { markdown: true, images: false, files: false },
};

export class HuaweiTodayChannel implements ChannelAdapter {
	readonly kind = "huawei-today" as const;
	readonly capability = "push-only" as const;
	readonly capabilities: ChannelCapabilities = HUAWEI_TODAY_CAPABILITIES;
	#config: { authCode: string; apiUrl?: string } = { authCode: "" };
	#state: ChannelStatus["state"] = "off";
	#detail: string | undefined;

	static readonly DEFAULT_URL = HUAWEI_TODAY_DEFAULT_URL;

	async configure(config: Record<string, unknown>): Promise<void> {
		this.#config = {
			authCode: typeof config.authCode === "string" ? config.authCode.trim() : "",
			apiUrl: typeof config.apiUrl === "string" && config.apiUrl.trim() ? config.apiUrl.trim() : undefined,
		};
	}

	async start(): Promise<void> {
		if (!this.#config.authCode) {
			this.#state = "error";
			this.#detail = "missing authCode — configure the channel first";
			throw new Error(this.#detail);
		}
		this.#state = "connected";
		this.#detail = "ready — task results push to the today screen";
	}

	async stop(): Promise<void> {
		this.#state = "off";
		this.#detail = undefined;
	}

	status(): ChannelStatus {
		return {
			kind: this.kind,
			state: this.#state,
			detail: this.#detail,
			capability: "push-only",
			capabilities: this.capabilities,
			config: {
				authCode: this.#config.authCode ? `••••${this.#config.authCode.slice(-4)}` : "",
				apiUrl: this.#config.apiUrl ?? HuaweiTodayChannel.DEFAULT_URL,
			},
		};
	}

	async send(payload: ChannelSendPayload): Promise<void> {
		if (this.#state !== "connected") throw new Error("huawei-today channel not connected");
		if (!this.#config.authCode) throw new Error("huawei-today channel missing authCode");
		const url = this.#config.apiUrl ?? HuaweiTodayChannel.DEFAULT_URL;
		const traceId = `task-push-${Date.now()}-${randomBytes(3).toString("hex")}`;
		const body = buildHuaweiTodayPayload(this.#config.authCode, payload);
		const headers = {
			"Content-Type": "application/json; charset=utf-8",
			"User-Agent": HUAWEI_TODAY_USER_AGENT,
			"x-trace-id": traceId,
		};
		logger.info(`huawei-today push → ${url}`, { task: body.data.msgContent[0]?.scheduleTaskName, traceId });
		const res = await fetch(url, { method: "POST", headers, body: JSON.stringify(body) });
		const text = await res.text().catch(() => "");
		if (!res.ok) {
			throw new Error(`huawei-today push failed: ${res.status} ${text.slice(0, 200)}`);
		}
		if (text) {
			try {
				const parsed = JSON.parse(text) as { code?: string; ret?: string };
				const code = parsed.code ?? parsed.ret;
				if (code && code !== "0000000000" && code !== "0") {
					throw new Error(`huawei-today push rejected: ${code}`);
				}
			} catch (err) {
				if (err instanceof Error && err.message.startsWith("huawei-today push rejected")) throw err;
			}
		}
	}
}
