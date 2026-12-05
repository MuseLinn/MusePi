/**
 * 明文 PII 检测。
 *
 * 这份测试的重心不是"能不能认出来"——那是最容易的部分。重心是**不误伤**：
 * 一个把订单号当手机号、把版本号当 IP 的检测器会让每次正常对话都布满占位符，
 * 用户第一次遇到就会把它关掉，从此等于不存在。所以每条规则都配了反例，
 * 而且反例都取自真实世界里最容易撞车的东西。
 */
import { describe, expect, test } from "bun:test";
import { detectPii, isValidChineseId, maskPii, passesLuhn, redactPlaintextPii } from "../../src/secrets/pii";

/** 一个最小的设置读取面。 */
function settings(overrides: Record<string, unknown> = {}) {
	return { get: (key: string) => overrides[key] };
}

const userText = (text: string) => ({ role: "user", content: [{ type: "text", text }] });

describe("校验", () => {
	test("a real Chinese ID passes and a one-digit change fails", () => {
		// 11010519491231002X 是 GB 11643 的经典示例。
		expect(isValidChineseId("11010519491231002X")).toBe(true);
		expect(isValidChineseId("110105194912310021")).toBe(false);
	});

	test("an impossible birth date is refused", () => {
		// 校验位对得上、日期不存在的号码仍是无效的证件号。
		expect(isValidChineseId("11010519491331002X")).toBe(false);
	});

	test("Luhn accepts a known card and rejects a transposition", () => {
		expect(passesLuhn("4111111111111111")).toBe(true);
		expect(passesLuhn("4111111111111112")).toBe(false);
	});

	test("Luhn refuses wrong lengths", () => {
		expect(passesLuhn("4111111")).toBe(false);
		expect(passesLuhn("41111111111111111111")).toBe(false);
	});
});

describe("手机号", () => {
	test("recognises a bare number", () => {
		expect(detectPii("我的手机号是 13800138000，随时联系")).toEqual([
			{ kind: "phone", text: "13800138000", start: expect.any(Number), end: expect.any(Number) },
		]);
	});

	test("ignores a digit run that contains it", () => {
		// 订单号、user_id 常是长数字串；切走一截当手机号是最典型的误伤。
		expect(detectPii("订单号 20241113000138001380000 已发货")).toEqual([]);
	});

	test("ignores a version-suffix that looks like one", () => {
		expect(detectPii("构建 v1.13800138000 完成")).toEqual([]);
	});

	test("recognises a separator-grouped number", () => {
		expect(detectPii("＋86 138-0013-8000 打这个")).toEqual([
			{ kind: "phone", text: "138-0013-8000", start: expect.any(Number), end: expect.any(Number) },
		]);
	});
});

describe("银行卡", () => {
	test("recognises a Luhn-valid number with spaces", () => {
		const hit = detectPii("卡号 4111 1111 1111 1111 谢谢");
		expect(hit.map(match => match.kind)).toEqual(["bank-card"]);
	});

	test("ignores a long number that fails Luhn", () => {
		expect(detectPii("凭证 4111 1111 1111 1112 已入账")).toEqual([]);
	});

	test("a timestamp is not a card", () => {
		expect(detectPii("时间戳 20241113000138001")).toEqual([]);
	});
});

describe("邮箱", () => {
	test("recognises an address", () => {
		expect(detectPii("发到 someone@example.com").map(match => match.kind)).toEqual(["email"]);
	});

	test("ignores an @ that is not an address", () => {
		expect(detectPii("@mention 和 foo@ 都不算")).toEqual([]);
	});
});

describe("代码区域", () => {
	test("a fenced block is not scanned", () => {
		const text = ["看这段：", "```", "phone: 13800138000", "```"].join("\n");
		expect(detectPii(text)).toEqual([]);
	});

	test("inline code is not scanned", () => {
		expect(detectPii("用 `13800138000` 当示例")).toEqual([]);
	});

	test("text outside the fence still is", () => {
		const text = ["我的 13800138000", "```", "13800138000", "```"].join("\n");
		expect(detectPii(text).map(match => match.kind)).toEqual(["phone"]);
	});
});

describe("遮蔽", () => {
	test("replaces with a shape-preserving placeholder", () => {
		const { text, masked } = maskPii("手机 13800138000 和 someone@example.com");
		// 形状留下，值不留：模型仍然知道"这里有一个手机号"。
		expect(text).toBe("手机 [手机号] 和 [邮箱]");
		expect(masked.map(match => match.kind)).toEqual(["phone", "email"]);
	});

	test("leaves clean text untouched", () => {
		const input = "把 tests 跑一遍然后提交";
		expect(maskPii(input)).toEqual({ text: input, masked: [] });
	});

	test("keeps the original values so the caller can show them locally", () => {
		const { masked } = maskPii("卡号 4111 1111 1111 1111");
		expect(masked[0]?.text).toBe("4111 1111 1111 1111");
	});

	test("masking is idempotent on the placeholders it produced", () => {
		// A second pass must not mangle its own output — the boundary can be
		// re-entered when a message is resent.
		const once = maskPii("手机 13800138000").text;
		expect(maskPii(once).text).toBe(once);
	});
});

describe("种类开关", () => {
	test("an empty list scans nothing", () => {
		expect(detectPii("手机 13800138000", [])).toEqual([]);
	});

	test("IP is opt-in and stays off by default", () => {
		// Version numbers outnumber intranet addresses, so the default set leaves
		// it out.
		expect(detectPii("server 10.0.0.1 up")).toEqual([]);
		expect(detectPii("server 10.0.0.1 up", ["ipv4"]).map(match => match.kind)).toEqual(["ipv4"]);
	});

	test("an out-of-range dotted quad is not an address even when asked", () => {
		expect(detectPii("build 999.0.0.1", ["ipv4"])).toEqual([]);
	});
});

describe("redactPlaintextPii（出站消息）", () => {
	test("masks a user message before it can leave", () => {
		const messages = [userText("我的身份证 11010519491231002X 和手机 13800138000")];
		const out = redactPlaintextPii(messages, settings());
		const text = (out[0]!.content as Array<{ text: string }>)[0]!.text;
		expect(text).not.toContain("11010519491231002X");
		expect(text).not.toContain("13800138000");
		expect(text).toContain("[身份证号]");
		expect(text).toContain("[手机号]");
	});

	test("leaves assistant messages alone", () => {
		// The model's own words are not the user's data, and rewriting them would
		// make the transcript disagree with what was actually said.
		const messages = [{ role: "assistant", content: [{ type: "text", text: "call 13800138000" }] }];
		expect(redactPlaintextPii(messages, settings())).toBe(messages);
	});

	test("leaves tool results alone — they are reasoning input, not prose", () => {
		const messages = [{ role: "toolResult", content: [{ type: "text", text: "13800138000" }] }];
		expect(redactPlaintextPii(messages, settings())).toBe(messages);
	});

	test("never rewrites an image block", () => {
		// A base64 data URL contains digit runs; masking one would corrupt the
		// picture.
		const messages = [
			{
				role: "user",
				content: [
					{ type: "image", data: "1380013800013800138000", mimeType: "image/png" },
					{ type: "text", text: "看这张" },
				],
			},
		];
		const out = redactPlaintextPii(messages, settings());
		const blocks = out[0]!.content as Array<{ type: string; data?: string }>;
		expect(blocks[0]!.data).toBe("1380013800013800138000");
	});

	test("returns the same reference when nothing matched", () => {
		// Hot path: an identity-preserving return keeps downstream from thinking
		// the message list changed.
		const messages = [userText("把这几个测试跑一遍")];
		expect(redactPlaintextPii(messages, settings())).toBe(messages);
	});

	test("the switch turns it off", () => {
		const messages = [userText("手机 13800138000")];
		expect(redactPlaintextPii(messages, settings({ "privacy.redactPii": false }))).toBe(messages);
	});

	test("an empty kind list turns detection off", () => {
		const messages = [userText("手机 13800138000")];
		expect(redactPlaintextPii(messages, settings({ "privacy.redactPiiKinds": [] }))).toBe(messages);
	});

	test("a malformed kind setting falls back to the defaults, not to nothing", () => {
		// A garbled setting must not be read as "protect nothing".
		const messages = [userText("手机 13800138000")];
		const out = redactPlaintextPii(messages, settings({ "privacy.redactPiiKinds": "phone" }));
		const text = (out[0]!.content as Array<{ text: string }>)[0]!.text;
		expect(text).toContain("[手机号]");
	});

	test("no settings at all leaves the messages untouched", () => {
		const messages = [userText("手机 13800138000")];
		expect(redactPlaintextPii(messages, undefined)).toBe(messages);
	});

	test("a plain string content is handled too", () => {
		const messages = [{ role: "user", content: "手机 13800138000" }];
		const out = redactPlaintextPii(messages, settings());
		expect(out[0]!.content).toBe("手机 [手机号]");
	});
});

/**
 * `developer` 是混的角色，判据必须是 `attribution` 而不是角色名。
 *
 * 这两条测试是同一件事的两半：一刀切排除 `developer` 会漏掉带图消息里的
 * 文字（一条带图消息被拆成 developer 文字块 + user 图片块），一刀切包含
 * 它又会去改 agent 自己的续跑提示。
 */
describe("developer 消息按 attribution 判", () => {
	test("an agent-authored developer line is left alone", () => {
		// Synthetic prompts, todo reminders and post-compaction nudges carry
		// `attribution: "agent"` — they are the agent talking to itself.
		const messages = [
			{ role: "developer", content: [{ type: "text", text: "call 13800138000" }], attribution: "agent" },
		];
		expect(redactPlaintextPii(messages, settings())).toBe(messages);
	});

	test("a user-authored developer line IS masked", () => {
		// `messages.ts` splits an image message: text → developer, image → user.
		// The same sentence therefore changes role depending on whether it had a
		// picture attached, so excluding by role name would miss every one of them.
		const messages = [
			{ role: "developer", content: [{ type: "text", text: "这是我手机 13800138000" }], attribution: "user" },
		];
		const out = redactPlaintextPii(messages, settings());
		const text = (out[0]!.content as Array<{ text: string }>)[0]!.text;
		expect(text).toBe("这是我手机 [手机号]");
	});

	test("a developer line with no attribution is treated as human", () => {
		// Absent attribution is the conservative case: protect, do not pass.
		const messages = [{ role: "developer", content: [{ type: "text", text: "手机 13800138000" }] }];
		const out = redactPlaintextPii(messages, settings());
		const text = (out[0]!.content as Array<{ text: string }>)[0]!.text;
		expect(text).toContain("[手机号]");
	});
});
