import type { SessionSummary, SessionSummaryIntent } from "@musepi/pi-wire";

/**
 * 会话意图摘要的数据侧：把模型的一次自由文本回复归整成落盘形状，决定什么时候
 * 值得花一次调用，以及一份缓存什么时候算过期。
 *
 * 两侧对齐 KiroCrew 的 `session_summary.py` / `chat_summary.py`，但只取它真正
 * 承重的部分——那边 1300 行里有一半是它自己的 dashboard 状态机与 sidecar 轮转，
 * 这里没有对应物。纯函数，不碰网络、不碰磁盘，所以每条规则都能单测。
 *
 * 三条判断贯穿整份文件：
 *
 * 1. **归整失败返回 null，不返回空摘要。** 调用方据此保留上一份缓存，而不是
 *    用一份空的东西覆盖掉它。空摘要读起来像"这个会话什么都没发生"，而真相是
 *    "这次生成失败了"。
 * 2. **闸门返回原因而不是布尔。** 一个悄悄不跑的定时任务和一个坏掉的任务在
 *    日志里长得一样；带上原因就能分开。
 * 3. **摘要是派生物，不是必需品。** 任何一步失败都不该冒到用户的那一轮对话里。
 */

/** 一次生成最多保留的意图与项目笔记条数。到达即截断，被丢弃的那部分不会
 *  出现在记录里——不是折叠在界面里。 */
const MAX_INTENTS = 50;
const MAX_CONSTRAINTS = 20;

/** 一份摘要最多引用多少轮用户发言之后就该重新生成。 */
export const DEFAULT_REGENERATE_AFTER_TURNS = 5;
/** 少于这么多轮用户发言就没有意图结构可找，花一次调用去发现这件事才是浪费。 */
export const DEFAULT_MIN_USER_TURNS = 3;

function str(value: unknown): string {
	return typeof value === "string" ? value.trim() : "";
}

function strList(value: unknown): string[] {
	if (!Array.isArray(value)) return [];
	return value.map(str).filter(Boolean);
}

function intOrNull(value: unknown): number | null {
	return typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : null;
}

/** `[firstUserTurn, lastUserTurn]` 区间。列表而不是单值：一个意图可以休眠后再
 *  续上，而且一个意图可以整个落在另一个意图的跨度里——强行拆开就是把会话描述
 *  错了。所以这里只校验、不合并、不去重。 */
function ranges(value: unknown): [number, number][] {
	if (!Array.isArray(value)) return [];
	const out: [number, number][] = [];
	for (const entry of value) {
		if (!Array.isArray(entry) || entry.length < 2) continue;
		const from = intOrNull(entry[0]);
		const to = intOrNull(entry[1]);
		if (from === null || to === null || to < from) continue;
		out.push([from, to]);
	}
	return out;
}

function coerceIntent(raw: unknown): SessionSummaryIntent | null {
	if (!raw || typeof raw !== "object") return null;
	const o = raw as Record<string, unknown>;
	const title = str(o.title);
	// 没有标题的意图在界面上没有身份——它无法被读、无法被排序，也无法被
	// 引用。丢掉而不是编一个标题。
	if (!title) return null;
	const spans = ranges(o.ranges);
	const status = o.status === "completed" || o.status === "abandoned" ? o.status : "active";
	// `verified` 与 `status` 是两条轴，必须分开存。最有用的一条事实恰恰是它们
	// 不一致的时候：讨论结束了、但结果从没被确认过（合并了没跑过，修了没看过）。
	const verified = o.verified === true ? true : o.verified === false ? false : null;
	const nextSteps = Array.isArray(o.next_steps)
		? o.next_steps
				.map(step => {
					if (!step || typeof step !== "object") return null;
					const s = step as Record<string, unknown>;
					const what = str(s.what);
					if (!what) return null;
					return { what, why: str(s.why), expect: str(s.expect) };
				})
				.filter((s): s is { what: string; why: string; expect: string } => s !== null)
		: [];
	// 排序与展示都用它：区间里最高的那一轮。缺失时回落到最早起点，再缺就是 0,
	// 这样"没给轮次"的意图不会被排到最前面冒充最新。
	const lastTouched = intOrNull(o.last_touched_turn) ?? spans.at(-1)?.[1] ?? 0;
	return {
		title,
		initialIntent: str(o.initial_intent),
		progress: strList(o.progress),
		nextSteps,
		ranges: spans,
		status,
		verified,
		lastTouchedTurn: lastTouched,
		originTurn: intOrNull(o.origin_turn),
	};
}

/**
 * 校验并夹取模型的输出。活不下来就返回 null。
 *
 * 排序是"最近触动的在前"——面板就是这么渲染的，所以落盘时已经是展示顺序，
 * 读的一方不需要再排一次。
 */
export function normalizeSummaryPayload(raw: unknown): SessionSummary | null {
	if (!raw || typeof raw !== "object") return null;
	const o = raw as Record<string, unknown>;
	const list = Array.isArray(o.intents) ? o.intents : [];
	const intents = list.map(coerceIntent).filter((i): i is SessionSummaryIntent => i !== null);
	if (intents.length === 0) return null;
	intents.sort((a, b) => b.lastTouchedTurn - a.lastTouchedTurn);
	const constraints = strList(o.constraints).slice(0, MAX_CONSTRAINTS);
	return {
		intents: intents.slice(0, MAX_INTENTS),
		constraints,
	};
}

/**
 * 从模型回复里取出那个 JSON 对象，容忍代码围栏与前后散文。
 *
 * 不用 `indexOf("{") .. lastIndexOf("}")` 那种最外层切片：回复里只要提到一个
 * 花括号（举例、占位符），切片就会跨到别的对象上，解析失败或者更糟——解析出
 * 一个"看起来合法"的错误对象。这里按顺序尝试每个可解析的 `{...}`，只接受
 * **带有 `intents` 数组**的那个。两个不同的合格对象同时出现时返回 null：猜错
 * 的代价是一份错的摘要，而拒绝的代价只是这一轮没有摘要。
 */
export function extractSummaryJson(text: string): SessionSummary | null {
	const raw = (text ?? "").trim();
	if (!raw) return null;
	const candidates: SessionSummary[] = [];
	for (let start = raw.indexOf("{"); start >= 0; start = raw.indexOf("{", start + 1)) {
		// 逐字符配对花括号，跳过字符串字面量里的括号。
		let depth = 0;
		let inString = false;
		let escaped = false;
		for (let i = start; i < raw.length; i++) {
			const ch = raw[i];
			if (escaped) {
				escaped = false;
				continue;
			}
			if (ch === "\\" && inString) {
				escaped = true;
				continue;
			}
			if (ch === '"') {
				inString = !inString;
				continue;
			}
			if (inString) continue;
			if (ch === "{") depth++;
			else if (ch === "}") {
				depth--;
				if (depth === 0) {
					const slice = raw.slice(start, i + 1);
					try {
						const parsed = JSON.parse(slice) as unknown;
						const normalized = normalizeSummaryPayload(parsed);
						if (normalized) {
							// 同一份 payload 被不同外层包了两遍时不要算成两个候选。
							if (!candidates.some(c => JSON.stringify(c) === JSON.stringify(normalized))) {
								candidates.push(normalized);
							}
						}
					} catch {
						// 不是 JSON 就继续往后找下一个开括号。
					}
					break;
				}
			}
		}
		if (candidates.length > 1) return null;
	}
	return candidates[0] ?? null;
}

/** 一次生成该不该跑。空字符串表示"该跑"，否则是跳过原因。 */
export type SummarySkip = "disabled" | "in-flight" | "running" | "too-few-turns" | "cadence" | "unchanged";

export interface SummaryGateInput {
	enabled: boolean;
	/** 同一会话已有一趟在跑。防两次触发都花钱。 */
	inFlight: boolean;
	/** 那一轮还在流式输出。中途的快照会被当成整轮缓存下来。 */
	running: boolean;
	userTurns: number;
	minUserTurns?: number;
	/** 上次生成时覆盖到的轮次。0/缺省表示从未生成过。 */
	turnMark: number;
	regenerateAfterTurns?: number;
	/** 这一趟是用户点名要的：放宽"冷却"这一条（用户点击本身就是它代表的
	 *  同意），但不放宽"还在跑""太少轮次""已在跑"——那几条防的是花冤枉钱和
	 *  缓存半截数据，用户点击并不改变它们。 */
	forced?: boolean;
}

export function summaryGate(input: SummaryGateInput): SummarySkip | "" {
	if (!input.enabled) return "disabled";
	if (input.inFlight) return "in-flight";
	// 流式中不摘要是硬条件，`forced` 也不放宽：中途快照会被缓存成"整轮"。
	if (input.running) return "running";
	const min = input.minUserTurns ?? DEFAULT_MIN_USER_TURNS;
	if (input.userTurns < min) return "too-few-turns";
	if (input.forced) return "";
	const cadence = input.regenerateAfterTurns ?? DEFAULT_REGENERATE_AFTER_TURNS;
	if (input.turnMark > 0 && input.userTurns - input.turnMark < cadence) return "cadence";
	return "";
}

/**
 * 缓存是否覆盖了当前转录。
 *
 * 签名是"读取那一刻的转录指纹"，写入时再比一次：两次之间转录又长了，就说明
 * 这份摘要是对着旧转录生成的，拒绝写入。**先取签名再读转录**是必须的顺序——
 * 反过来的话，读取与取签名之间落进来的一条消息会让旧内容配上新签名，存下一份
 * 不完整却被当成最新的摘要。
 */
export interface SummarySignature {
	/** 转录文件的修改时间；文件不存在时 null，表示没有可挂缓存的载体。 */
	mtimeMs: number | null;
	/** 转录内容代数（重写/回退/轮转会让它变，而 mtime 可能不变）。 */
	generation: number;
}

export function isSummaryStale(cached: SummarySignature | null, current: SummarySignature): boolean {
	if (!cached) return true;
	if (cached.mtimeMs === null || current.mtimeMs === null) return true;
	if (cached.mtimeMs !== current.mtimeMs) return true;
	return cached.generation !== current.generation;
}
