import "./happy-dom-shim"; // MUST be first: component module graphs define DOM-backed modules at evaluation time.
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { setLocale } from "@musepi/client-core";
import {
	CREDENTIAL_CARD_SETTLED_LINGER_MS,
	isValidOneTimeCode,
	normalizeOneTimeCode,
} from "@musepi/client-core/src/components/credential-card-shared";
import {
	type OneTimeCodeAnswer,
	OneTimeCodeCard,
	type OneTimeCodeRequest,
} from "@musepi/client-core/src/components/OneTimeCodeCard";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

setLocale("zh-CN");
afterAll(() => {
	setLocale("en-US");
});

const DEFAULT_REQUEST: OneTimeCodeRequest = {
	requestId: "c1",
	purpose: "登录时填写邮箱收到的验证码。",
	origin: "https://author.ieee.org/login",
};

const mounted = new Set<Root>();

async function flush(frames = 6): Promise<void> {
	await act(async () => {
		for (let index = 0; index < frames; index++) await Bun.sleep(5);
	});
}

afterEach(async () => {
	for (const root of mounted) await act(async () => root.unmount());
	mounted.clear();
	document.body.innerHTML = "";
});

async function renderCard(
	request: Partial<OneTimeCodeRequest> = {},
	onAnswer: (answer: OneTimeCodeAnswer) => Promise<void> = async () => {},
	onSettled?: (requestId: string) => void,
): Promise<{ root: Root; host: HTMLElement; request: OneTimeCodeRequest }> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	mounted.add(root);
	const full = { ...DEFAULT_REQUEST, ...request };
	await act(async () => root.render(<OneTimeCodeCard request={full} onAnswer={onAnswer} onSettled={onSettled} />));
	await flush();
	return { root, host, request: full };
}

type InputProps = {
	onChange?: (e: { target: Element }) => void;
	onKeyDown?: (e: {
		key: string;
		shiftKey?: boolean;
		nativeEvent?: { isComposing?: boolean };
		preventDefault?: () => void;
		stopPropagation?: () => void;
	}) => void;
};

function reactProps(input: HTMLElement): InputProps {
	const key = Object.keys(input).find(name => name.startsWith("__reactProps$"));
	return (input as unknown as Record<string, InputProps>)[key!] ?? {};
}

async function typeCode(host: HTMLElement, value: string): Promise<HTMLInputElement> {
	const input = host.querySelector<HTMLInputElement>(".gui-cred-code-input");
	if (!input) throw new Error("code input not rendered");
	const props = reactProps(input);
	if (!props.onChange) throw new Error("code input has no React onChange");
	Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set?.call(input, value);
	await act(async () => props.onChange!({ target: input }));
	await flush();
	return input;
}

async function pressKey(input: HTMLInputElement, key: string, shiftKey = false): Promise<void> {
	const props = reactProps(input);
	if (!props.onKeyDown) throw new Error("code input has no React onKeyDown");
	await act(async () => {
		props.onKeyDown!({
			key,
			shiftKey,
			nativeEvent: { isComposing: false },
			preventDefault: () => {},
			stopPropagation: () => {},
		});
	});
	await flush();
}

function button(host: HTMLElement, text: string): HTMLButtonElement {
	const found = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
		candidate => candidate.textContent?.trim() === text,
	);
	if (!found) throw new Error(`no button ${text}`);
	return found;
}

function rejectWith(message: string): Promise<never> {
	return Promise.reject(new Error(message));
}

describe("OneTimeCodeCard 结构与输入", () => {
	test("tile + 标题 + 等宽 origin host + 用途正文；autocomplete=one-time-code、唯一主按钮、弱取消、锁说明、无冗余 title", async () => {
		const { host } = await renderCard();
		expect(host.querySelector(".gui-cred-tile svg") !== null).toBe(true);
		expect(host.querySelector(".gui-cred-title")?.textContent).toBe("需要一次性验证码");
		expect(host.querySelector(".gui-cred-identity")?.textContent).toBe("author.ieee.org");
		expect(host.querySelector(".gui-cred-purpose")?.textContent).toBe("登录时填写邮箱收到的验证码。");
		const input = host.querySelector<HTMLInputElement>(".gui-cred-code-input")!;
		expect(input.getAttribute("autocomplete")).toBe("one-time-code");
		expect(input.getAttribute("type")).toBe("text");
		expect(input.getAttribute("aria-label")).toBe("一次性验证码");
		expect(input.getAttribute("spellcheck")).toBe("false");
		// The field takes focus as soon as the pending card mounts.
		expect(document.activeElement === input).toBe(true);
		// No redundant title tooltips anywhere on the card.
		expect(host.querySelector("[title]") === null).toBe(true);
		// One primary action; Cancel is the quiet button paired with it.
		expect(host.querySelectorAll(".gui-btn-primary").length).toBe(1);
		expect(host.querySelector(".gui-cred-inputactions .gui-btn-primary")?.textContent).toBe("填入并继续");
		expect(host.querySelector(".gui-cred-inputactions .gui-cred-cancel")?.textContent).toBe("取消");
		expect(host.querySelector(".gui-cred-note")?.textContent).toContain("不会出现在对话或日志里");
		expect(host.querySelectorAll(".gui-cred-note").length).toBe(1);
		expect(host.querySelector('[role="alert"]') === null).toBe(true);
	});

	test("规范化与校验：忽略空格/连字符，仅接受 4–12 位数字或字母", () => {
		expect(normalizeOneTimeCode("12 34-56")).toBe("123456");
		expect(normalizeOneTimeCode("  A1b2-C3 ")).toBe("A1b2C3");
		expect(isValidOneTimeCode("1234")).toBe(true);
		expect(isValidOneTimeCode("12 34-56")).toBe(true);
		expect(isValidOneTimeCode("A1b2-C3")).toBe(true);
		expect(isValidOneTimeCode("123456789012")).toBe(true);
		expect(isValidOneTimeCode("123")).toBe(false);
		expect(isValidOneTimeCode("1234567890123")).toBe(false);
		expect(isValidOneTimeCode("12!4")).toBe(false);
		expect(isValidOneTimeCode("    ")).toBe(false);
	});

	test("非法输入：role=alert 显示格式错误、aria-invalid 标出、主按钮禁用；合法后恢复", async () => {
		const { host } = await renderCard();
		await typeCode(host, "12");
		expect(host.querySelector('[role="alert"]')?.textContent).toBe("验证码应为 4–12 位数字或字母。");
		expect(host.querySelector<HTMLInputElement>(".gui-cred-code-input")?.getAttribute("aria-invalid")).toBe("true");
		expect(host.querySelector<HTMLButtonElement>(".gui-cred-inputactions .gui-btn-primary")?.disabled).toBe(true);
		await typeCode(host, "1234567890123");
		expect(host.querySelector('[role="alert"]')?.textContent).toContain("4–12");
		expect(host.querySelector<HTMLButtonElement>(".gui-cred-inputactions .gui-btn-primary")?.disabled).toBe(true);
		await typeCode(host, "12!4");
		expect(host.querySelector<HTMLButtonElement>(".gui-cred-inputactions .gui-btn-primary")?.disabled).toBe(true);
		await typeCode(host, "12-34 56");
		expect(host.querySelector('[role="alert"]') === null).toBe(true);
		expect(host.querySelector<HTMLInputElement>(".gui-cred-code-input")?.getAttribute("aria-invalid")).toBe(null);
		expect(host.querySelector<HTMLButtonElement>(".gui-cred-inputactions .gui-btn-primary")?.disabled).toBe(false);
	});
});

describe("OneTimeCodeCard 提交与已决态", () => {
	test("提交规范化后的值；成功后清空输入、收成一行状态条（不宣称已填），短留后才 onSettled", async () => {
		const calls: OneTimeCodeAnswer[] = [];
		const settled: string[] = [];
		const { host, root } = await renderCard(
			{ requestId: "c2" },
			async answer => {
				calls.push(answer);
			},
			id => settled.push(id),
		);
		await typeCode(host, "12-34 56");
		await act(async () => button(host, "填入并继续").click());
		await flush();
		expect(calls).toEqual([{ action: "save", value: "123456" }]);
		// The line lingers: onSettled has not fired yet when the bar first shows.
		expect(settled).toEqual([]);
		expect(host.querySelector("input") === null).toBe(true);
		const bar = host.querySelector(".gui-cred-card--settled");
		expect(bar !== null).toBe(true);
		expect(bar?.getAttribute("role")).toBe("status");
		expect(bar?.getAttribute("aria-live")).toBe("polite");
		expect(bar?.querySelector(".gui-cred-status-icon") !== null).toBe(true);
		const text = bar?.querySelector(".gui-cred-status-text")?.textContent ?? "";
		expect(text).toBe("已收到验证码 · 将填入 author.ieee.org");
		// The settled line never claims the code was already typed into the page.
		expect(text.includes("已填入")).toBe(false);
		expect((host as HTMLElement).innerHTML.includes("123456")).toBe(false);
		await act(async () => {
			await Bun.sleep(CREDENTIAL_CARD_SETTLED_LINGER_MS + 200);
		});
		expect(settled).toEqual(["c2"]);
		await act(async () => root.unmount());
		mounted.delete(root);
	});

	test("提交失败：daemon 错误进入 role=alert，保留输入并保持全卡可重试；再次提交成功", async () => {
		const calls: OneTimeCodeAnswer[] = [];
		let fail = true;
		const { host } = await renderCard({}, async answer => {
			calls.push(answer);
			if (fail) throw new Error("Unknown code request: c1");
		});
		await typeCode(host, "123 456");
		await act(async () => button(host, "填入并继续").click());
		await flush();
		expect(host.querySelector('[role="alert"]')?.textContent).toContain("Unknown code request: c1");
		expect(host.querySelector(".gui-cred-card--settled") === null).toBe(true);
		const input = host.querySelector<HTMLInputElement>(".gui-cred-code-input");
		expect(input !== null).toBe(true);
		expect(input!.value).toBe("123 456");
		expect(input!.disabled).toBe(false);
		fail = false;
		await act(async () => button(host, "填入并继续").click());
		await flush();
		expect(calls).toEqual([
			{ action: "save", value: "123456" },
			{ action: "save", value: "123456" },
		]);
		expect(host.querySelector(".gui-cred-status-text")?.textContent).toBe("已收到验证码 · 将填入 author.ieee.org");
	});

	test("提交中禁用输入与按钮并显示提交中；重复点击不会重复提交", async () => {
		let release!: () => void;
		const pending = new Promise<void>(resolve => {
			release = resolve;
		});
		const calls: OneTimeCodeAnswer[] = [];
		const { host } = await renderCard({}, answer => {
			calls.push(answer);
			return pending;
		});
		await typeCode(host, "123456");
		const save = button(host, "填入并继续");
		await act(async () => save.click());
		await flush();
		const busyButton = button(host, "提交中…");
		expect(busyButton.disabled).toBe(true);
		expect(host.querySelector<HTMLInputElement>(".gui-cred-code-input")?.disabled).toBe(true);
		expect(host.querySelector<HTMLButtonElement>(".gui-cred-cancel")?.disabled).toBe(true);
		await act(async () => busyButton.click());
		await flush();
		expect(calls).toHaveLength(1);
		await act(async () => {
			release();
			await pending;
		});
		await flush();
		expect(host.querySelector(".gui-cred-card--settled") !== null).toBe(true);
	});

	test("取消：不传值、即时清卡并立即调用 onSettled（不等待 linger）", async () => {
		const calls: OneTimeCodeAnswer[] = [];
		const settled: string[] = [];
		const { host } = await renderCard(
			{ requestId: "c3" },
			async answer => {
				calls.push(answer);
			},
			id => settled.push(id),
		);
		await typeCode(host, "123456");
		await act(async () => button(host, "取消").click());
		await flush();
		expect(calls).toEqual([{ action: "cancel" }]);
		expect(settled).toEqual(["c3"]);
		expect(host.querySelector(".gui-cred-card") === null).toBe(true);
		expect(host.querySelector("input") === null).toBe(true);
	});

	test("取消失败显示 role=alert 并留在填写态；onSettled 不被调用", async () => {
		const settled: string[] = [];
		const { host } = await renderCard(
			{},
			async () => rejectWith("Cancel failed"),
			id => settled.push(id),
		);
		await typeCode(host, "123456");
		await act(async () => button(host, "取消").click());
		await flush();
		expect(host.querySelector('[role="alert"]')?.textContent).toContain("Cancel failed");
		expect(host.querySelector(".gui-cred-code-input") !== null).toBe(true);
		expect(settled).toEqual([]);
	});

	test("Enter 提交合法验证码，Escape 取消请求", async () => {
		const calls: OneTimeCodeAnswer[] = [];
		const settled: string[] = [];
		const { host } = await renderCard(
			{ requestId: "c4" },
			async answer => {
				calls.push(answer);
			},
			id => settled.push(id),
		);
		const input = await typeCode(host, "ab12");
		await pressKey(input, "Enter");
		expect(calls).toEqual([{ action: "save", value: "ab12" }]);
		expect(host.querySelector(".gui-cred-card--settled") !== null).toBe(true);

		const second = await renderCard(
			{ requestId: "c5" },
			async answer => {
				calls.push(answer);
			},
			id => settled.push(id),
		);
		const input2 = await typeCode(second.host, "1234");
		await pressKey(input2, "Escape");
		expect(calls[1]).toEqual({ action: "cancel" });
		expect(settled).toEqual(["c5"]);
		expect(second.host.querySelector(".gui-cred-card") === null).toBe(true);
	});

	test("新请求重置输入与已决状态", async () => {
		const hostA = document.createElement("div");
		document.body.appendChild(hostA);
		const root = createRoot(hostA);
		mounted.add(root);
		await act(async () =>
			root.render(<OneTimeCodeCard request={{ ...DEFAULT_REQUEST, requestId: "n1" }} onAnswer={async () => {}} />),
		);
		await flush();
		const input = await typeCode(hostA, "1234");
		expect(input.value).toBe("1234");
		await act(async () =>
			root.render(
				<OneTimeCodeCard
					request={{ ...DEFAULT_REQUEST, requestId: "n2", purpose: "新的验证码请求" }}
					onAnswer={async () => {}}
				/>,
			),
		);
		await flush();
		expect(hostA.querySelector<HTMLInputElement>(".gui-cred-code-input")?.value).toBe("");
		expect(hostA.querySelector(".gui-cred-purpose")?.textContent).toBe("新的验证码请求");
	});
});
