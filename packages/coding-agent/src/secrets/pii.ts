/**
 * 明文 PII 检测：把用户随手贴进消息里的身份证号、银行卡号、手机号认出来。
 *
 * 为什么需要它，而不是靠已有的秘密机制：那套机制只认**已登记**的值——
 * 用户手动加的秘密、`request_secret` 收下的凭据、用户配的正则。一个在对话里
 * 顺手粘上的身份证号不属于其中任何一类，于是 `hasSecrets()` 为假，整条脱敏
 * 链路直接短路，原文照发。这不是漏洞，是范围之外——而"范围之外"正是要补的。
 *
 * ## 分寸
 *
 * 这一层最大的风险不是漏检，是**误伤**。把订单号认成手机号、把时间戳认成
 * 卡号，会让每一次正常对话都被打上占位符，比不检测更糟：用户会直接关掉它。
 * 所以每条规则的取向都是"宁可漏，不可错"：
 *
 * - **手机号**要求独立的词边界，且前后不能紧邻数字/字母（订单号、user_id 常是
 *   一长串数字的一部分）。magpie 的 `phone.go` 为此写了大段注释，直接引用过
 *   误判投诉——这是被验证过的教训，不是过度谨慎。
 * - **银行卡**必须过 Luhn。Luhn 把随机 16 位数字的误判率压到约 1/10。
 * - **身份证**必须过 GB 11643 的校验位，并对出生日期做真实性检查。
 * - 所有规则都**跳过代码围栏与行内代码**：README、日志、测试里到处是长得像
 *   数字的东西，把它们打码等于毁掉这个工具最常用的场景。
 *
 * ## 它不做什么
 *
 * 不判断"这是不是敏感语境"。`13800138000` 在"我的手机号是…"里和在"这个号码
 * 是测试数据"里长得一样，前者要遮、后者不该遮，而静态规则分不出来。这一层
 * 只负责**认出来**，遮不遮由上层决定（默认遮，用户可关）。
 */

/** 一种可识别的高风险明文。 */
export type PiiKind = "cn-id" | "bank-card" | "phone" | "email" | "ipv4";

export interface PiiMatch {
	readonly kind: PiiKind;
	/** 命中的原文。 */
	readonly text: string;
	/** 在输入里的起点（含）。 */
	readonly start: number;
	/** 在输入里的终点（不含）。 */
	readonly end: number;
}

/**
 * 手机号：中国大陆 11 位，1 开头，第二位 3-9。内部分隔符（`-` / 空格）允许，
 * 因为人写号码时习惯分组。
 *
 * 边界条件是这个正则的全部难点。前后都不许紧邻字母或数字——`订单号
 * 2024111300013800138000` 里的那一段不是手机号，而 `手机：13800138000，`
 * 里的才是。`.` 出现**内部**时也要挡住（`v1.13800138000` 是版本号后缀），
 * 所以分隔符只收 `-` 与空白。
 */
const PHONE = /(?<![\p{L}\p{N}_.-])1[3-9]\d(?:[\s-]?\d){8}(?![\p{L}\p{N}_.])/gu;

/**
 * 邮箱。不需要校验合法性，只需要不误伤：要求本地部分与域名都非空，
 * 且域名至少有一个点。
 */
const EMAIL = /(?<![\p{L}\p{N}_.+-])[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+(?![\p{L}\p{N}_.-])/gu;

/**
 * IPv4。
 *
 * 只在四段都 ≤ 255 时算命中——`1.2.3.4` 是地址，`1.2.3.999` 不是。版本号
 * `10.0.0.1` 和地址长得一样，这一层分不出来，所以默认**不**把它当 PII 处理
 * （见 DEFAULT_PII_KINDS）：版本号比内网地址常见得多。
 */
const IPV4 = /(?<![\p{L}\p{N}_.])(?:\d{1,3}\.){3}\d{1,3}(?![\p{L}\p{N}_.])/gu;

/** 一段候选数字串。身份证与银行卡都从它出发，再各自校验。 */
const DIGIT_RUN = /(?<![\p{L}\p{N}_])\d[\d -]{14,22}\d(?![\p{L}\p{N}_])/gu;

/** GB 11643 的加权因子与校验码表。 */
const ID_WEIGHTS = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2] as const;
const ID_CHECK = ["1", "0", "X", "9", "8", "7", "6", "5", "4", "3", "2"] as const;

/** 18 位身份证的校验位是否对得上。 */
export function isValidChineseId(value: string): boolean {
	const id = value.replace(/[\s-]/g, "").toUpperCase();
	if (!/^\d{17}[\dX]$/.test(id)) return false;
	// 出生日期必须真实存在：`20241301` 过不了校验位那关通常也能过，但先挡住。
	const year = Number(id.slice(6, 10));
	const month = Number(id.slice(10, 12));
	const day = Number(id.slice(12, 14));
	if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return false;
	let sum = 0;
	for (let index = 0; index < 17; index += 1) {
		sum += Number(id[index]) * (ID_WEIGHTS[index] as number);
	}
	return ID_CHECK[sum % 11] === id[17];
}

/** Luhn 校验：银行卡号的唯一廉价判据。 */
export function passesLuhn(value: string): boolean {
	const digits = value.replace(/[\s-]/g, "");
	if (!/^\d{13,19}$/.test(digits)) return false;
	let sum = 0;
	let double = false;
	for (let index = digits.length - 1; index >= 0; index -= 1) {
		let digit = Number(digits[index]);
		if (double) {
			digit *= 2;
			if (digit > 9) digit -= 9;
		}
		sum += digit;
		double = !double;
	}
	return sum % 10 === 0;
}

/** 四段都 ≤ 255 才算地址。 */
function isRealIpv4(value: string): boolean {
	const parts = value.split(".");
	return parts.length === 4 && parts.every(part => Number(part) <= 255);
}

/**
 * 去掉代码区域，返回"可以安全扫描"的区间。
 *
 * 省略的是围栏代码块与行内代码：README、日志片段、测试数据里到处是形似数字的
 * 东西，把它们打码会毁掉这个工具最常用的场景。
 */
function codeFreeSpans(text: string): Array<{ start: number; end: number }> {
	const spans: Array<{ start: number; end: number }> = [];
	const ranges: Array<[number, number]> = [];

	// 围栏代码块：``` 或 ~~~ 到同长度的收尾。
	const fence = /(^|\n)(`{3,}|~{3,})[\s\S]*?(?:\n\2[^\n]*(?=\n|$)|$)/g;
	for (const match of text.matchAll(fence)) {
		const start = (match.index ?? 0) + (match[1]?.length ?? 0);
		ranges.push([start, start + match[0].length - (match[1]?.length ?? 0)]);
	}
	// 行内代码：单反引号包住、不跨行。
	for (const match of text.matchAll(/(?<!`)`[^`\n]+`(?!`)/g)) {
		ranges.push([match.index ?? 0, (match.index ?? 0) + match[0].length]);
	}
	ranges.sort((left, right) => left[0] - right[0]);

	// 合并后的补集就是可扫描区。
	let cursor = 0;
	for (const [start, end] of ranges) {
		if (start > cursor) spans.push({ start: cursor, end: start });
		cursor = Math.max(cursor, end);
	}
	if (cursor < text.length) spans.push({ start: cursor, end: text.length });
	return spans;
}

/** 默认检测哪些种类。IPv4 不在内：版本号比内网地址常见，误伤率不值得。 */
export const DEFAULT_PII_KINDS: readonly PiiKind[] = ["cn-id", "bank-card", "phone", "email"];

/**
 * 扫一段文本，返回所有命中的明文 PII（按位置升序，互不重叠）。
 *
 * 重叠优先级：身份证 > 银行卡 > 手机号 > 邮箱 > IPv4。一条 18 位数字既可能
 * 被手机号规则切走一截，也满足银行卡的长度，所以必须先让最长的、校验最严的
 * 规则占位。
 */
export function detectPii(text: string, kinds: readonly PiiKind[] = DEFAULT_PII_KINDS): PiiMatch[] {
	if (!text) return [];
	const wanted = new Set(kinds);
	const found: PiiMatch[] = [];
	const taken: Array<{ start: number; end: number }> = [];
	const overlaps = (start: number, end: number): boolean => taken.some(span => start < span.end && end > span.start);
	/** 认出一段 PII 就登记；已占位的段落跳过。 */
	const pushAt = (kind: PiiKind, text: string, start: number): void => {
		const end = start + text.length;
		if (overlaps(start, end)) return;
		taken.push({ start, end });
		found.push({ kind, text, start, end });
	};

	for (const span of codeFreeSpans(text)) {
		const slice = text.slice(span.start, span.end);

		// 身份证：校验位最严，先占位。
		if (wanted.has("cn-id")) {
			for (const match of slice.matchAll(/\d{17}[\dXx]/g)) {
				if (!isValidChineseId(match[0])) continue;
				pushAt("cn-id", match[0], (match.index ?? 0) + span.start);
			}
		}

		// 银行卡：长数字串过 Luhn。
		if (wanted.has("bank-card")) {
			for (const match of slice.matchAll(DIGIT_RUN)) {
				if (!passesLuhn(match[0])) continue;
				pushAt("bank-card", match[0], (match.index ?? 0) + span.start);
			}
		}

		if (wanted.has("phone")) {
			for (const match of slice.matchAll(PHONE)) pushAt("phone", match[0], (match.index ?? 0) + span.start);
		}

		if (wanted.has("email")) {
			for (const match of slice.matchAll(EMAIL)) pushAt("email", match[0], (match.index ?? 0) + span.start);
		}

		if (wanted.has("ipv4")) {
			for (const match of slice.matchAll(IPV4)) {
				if (isRealIpv4(match[0])) pushAt("ipv4", match[0], (match.index ?? 0) + span.start);
			}
		}
	}

	return found.sort((left, right) => left.start - right.start);
}

/**
 * 把命中的 PII 换成占位符，返回文本与被替换的映射。
 *
 * 映射是必要的：这些值没有被登记成秘密，模型看不到它们就不会去找它们，
 * 但用户自己后续要能看到原文（比如在本地记录里）。调用方拿它做什么由上层定。
 *
 * 占位符带上种类名（`[身份证号]` 一类），这样模型仍然知道"这里有一个身份
 * 证件号"，只是不知道号码本身——遮住值而不遮住形状，判断力才留得住。
 */
export function maskPii(
	text: string,
	kinds: readonly PiiKind[] = DEFAULT_PII_KINDS,
): { text: string; masked: PiiMatch[] } {
	const matches = detectPii(text, kinds);
	if (matches.length === 0) return { text, masked: [] };
	let out = "";
	let cursor = 0;
	for (const match of matches) {
		out += text.slice(cursor, match.start);
		out += placeholderFor(match.kind);
		cursor = match.end;
	}
	out += text.slice(cursor);
	return { text: out, masked: matches };
}

/** 每种 PII 的占位符。形状留下，值不留。 */
export function placeholderFor(kind: PiiKind): string {
	switch (kind) {
		case "cn-id":
			return "[身份证号]";
		case "bank-card":
			return "[银行卡号]";
		case "phone":
			return "[手机号]";
		case "email":
			return "[邮箱]";
		case "ipv4":
			return "[IP 地址]";
		default:
			return "[已隐藏]";
	}
}

/** 出站消息的最小形状。只读这三个字段，不依赖 pi-ai 的类型。 */
interface OutboundMessage {
	role?: string;
	content?: unknown;
	/** `user` | `agent` — who this line is from, in MusePi's own vocabulary. */
	attribution?: string;
}

/**
 * 这条出站消息里有没有**人**写的文本。
 *
 * `user` 一直是，但 `developer` 是混的，不能一刀切：
 *
 * - `synthetic: true` 的提示词续跑、todo 提醒、压缩后的恢复提示会被写成
 *   `developer` 且 `attribution: "agent"`——那是 agent 给自己的话，扫它没有
 *   意义，还可能把提示词里的示例号码打成占位符。
 * - 一条带图的消息在转成 provider 消息时会被**拆成两半**：文字块落进
 *   `developer`，图片块落进 `user`（`session/messages.ts`）。于是同一句用户
 *   原话，有没有配图决定了它的角色名。按角色名排除 `developer` 就会漏掉
 *   每个带图消息里的文字。
 *
 * 所以判据是 `attribution`，不是 `role`：`agent` 明确标了，其余（含缺席）
 * 都按人写的算——默认保护，而不是默认放行。
 */
function isHumanAuthored(message: OutboundMessage): boolean {
	if (message.role !== "user" && message.role !== "developer") return false;
	return message.attribution !== "agent";
}

/** 一个设置读取面，与 `Settings.get` 同形；避免把整份 Settings 类型带进来。 */
interface PiiSettings {
	get(key: string): unknown;
}

/**
 * 走出站消息，把 user / developer 文本里的明文 PII 换成占位符。
 *
 * 三条边界，每条都有代价考虑：
 *
 * - **只碰人写的文本**。判据是 `attribution` 而不是角色名，原因见
 *   {@link isHumanAuthored}：`developer` 既承载 agent 自己的续跑提示，也承载
 *   一条带图消息被拆出来的用户原文。助手自己写的、工具返回的都跳过：工具
 *   结果里常出现日志与测试数据，扫它等于把整个输出打满占位符，而那是模型
 *   推理的原料。
 * - **不经 `obfuscator`**。那些值没有被登记成秘密，模型看不到就不需要还原；
 *   走秘密通道会在一次会话里累积出几百个"秘密"，把真正的凭据淹没。
 * - **开关默认开，但可关**。隐私默认应该是保护，而误伤需要出口。
 *
 * 没有命中时原样返回同一个数组引用：这是热路径（每次 provider 请求都过），
 * 一个无谓的拷贝会让消息数组在下游看起来"变了"，触发不必要的重算。
 */
export function redactPlaintextPii<T extends OutboundMessage>(messages: T[], settings: PiiSettings | undefined): T[] {
	if (!settings) return messages;
	if (settings.get("privacy.redactPii") === false) return messages;
	const configured = settings.get("privacy.redactPiiKinds");
	// An unset (or malformed) value means "the defaults", not "nothing": a
	// missing setting must not silently turn protection off.
	const kinds =
		Array.isArray(configured) && configured.every(item => typeof item === "string")
			? (configured as readonly PiiKind[])
			: DEFAULT_PII_KINDS;
	if (kinds.length === 0) return messages;

	let changed = false;
	const out = messages.map(message => {
		if (!message || typeof message.role !== "string" || !isHumanAuthored(message)) return message;
		const content = message.content;
		if (typeof content === "string") {
			const masked = maskPii(content, kinds);
			if (masked.masked.length === 0) return message;
			changed = true;
			return { ...message, content: masked.text };
		}
		if (!Array.isArray(content)) return message;
		let touched = false;
		const blocks = content.map(block => {
			if (!block || typeof block !== "object") return block;
			const record = block as { type?: unknown; text?: unknown };
			// Only text blocks: an image's data URL is not prose, and rewriting
			// base64 would corrupt the picture.
			if (record.type !== "text" || typeof record.text !== "string") return block;
			const masked = maskPii(record.text, kinds);
			if (masked.masked.length === 0) return block;
			touched = true;
			return { ...record, text: masked.text };
		});
		if (!touched) return message;
		changed = true;
		return { ...message, content: blocks };
	});
	return changed ? out : messages;
}
