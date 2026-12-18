import "./happy-dom-shim"; // MUST be first: component module graphs define DOM-backed modules at evaluation time.
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { setLocale } from "@musepi/client-core";
import {
	BrowserHandoffCard,
	type BrowserHandoffDecision,
	type BrowserHandoffRequest,
} from "@musepi/client-core/src/components/BrowserHandoffCard";
import { CREDENTIAL_CARD_SETTLED_LINGER_MS } from "@musepi/client-core/src/components/credential-card-shared";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

setLocale("zh-CN");
afterAll(() => {
	setLocale("en-US");
});

const DEFAULT_REQUEST: BrowserHandoffRequest = {
	requestId: "h1",
	reason: "请在浏览器里完成两步验证后继续。",
	origin: "https://accounts.example.com:8443/login",
	botId: "bot-a",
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
	request: Partial<BrowserHandoffRequest> = {},
	opts: {
		onTakeOver?: () => Promise<void>;
		onAnswer?: (decision: BrowserHandoffDecision) => Promise<void>;
		onSettled?: (requestId: string) => void;
	} = {},
): Promise<{
	root: Root;
	host: HTMLElement;
	takeOvers: number[];
	answers: BrowserHandoffDecision[];
}> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	mounted.add(root);
	const full = { ...DEFAULT_REQUEST, ...request };
	const takeOvers: number[] = [];
	const answers: BrowserHandoffDecision[] = [];
	await act(async () =>
		root.render(
			<BrowserHandoffCard
				request={full}
				onTakeOver={async () => {
					takeOvers.push(1);
					await opts.onTakeOver?.();
				}}
				onAnswer={async decision => {
					answers.push(decision);
					await opts.onAnswer?.(decision);
				}}
				onSettled={opts.onSettled}
			/>,
		),
	);
	await flush();
	return { root, host, takeOvers, answers };
}

function button(host: HTMLElement, text: string): HTMLButtonElement {
	const found = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
		candidate => candidate.textContent?.trim() === text,
	);
	if (!found) throw new Error(`no button ${text}`);
	return found;
}

describe("BrowserHandoffCard 待接管", () => {
	test("待接管：tile + 标题 + 待接管 chip + origin host 身份行 + reason 原文；唯一主按钮与弱跳过；无冗余 title", async () => {
		const { host } = await renderCard();
		expect(host.querySelector(".gui-cred-tile svg") !== null).toBe(true);
		expect(host.querySelector(".gui-cred-title")?.textContent).toBe("需要接管浏览器");
		expect(host.querySelector(".gui-cred-chip")?.textContent).toBe("待接管");
		expect(host.querySelector(".gui-cred-chip")?.classList.contains("gui-cred-chip--active")).toBe(false);
		expect(host.querySelector(".gui-cred-identity")?.textContent).toBe("accounts.example.com:8443");
		expect(host.querySelector(".gui-cred-purpose")?.textContent).toBe("请在浏览器里完成两步验证后继续。");
		expect(host.querySelector(".gui-cred-instruction") === null).toBe(true);
		expect(host.querySelector<HTMLButtonElement>(".gui-cred-skip")?.textContent).toBe("跳过");
		expect(host.querySelectorAll(".gui-btn-primary").length).toBe(1);
		expect(host.querySelector(".gui-btn-primary")?.textContent).toBe("接管浏览器");
		expect(host.querySelector("[title]") === null).toBe(true);
		expect(host.querySelector(".gui-cred-note")?.textContent).toContain("Agent 会暂停操作");
		expect(host.querySelector('[role="alert"]') === null).toBe(true);
	});

	test("没有 origin 时不渲染身份行，仍显示标题与 reason 原文（含多行）", async () => {
		const { host } = await renderCard({ origin: undefined, reason: "第一行\n第二行：完成后继续。" });
		expect(host.querySelector(".gui-cred-identity") === null).toBe(true);
		expect(host.querySelector(".gui-cred-title")?.textContent).toBe("需要接管浏览器");
		expect(host.querySelector(".gui-cred-purpose")?.textContent).toBe("第一行\n第二行：完成后继续。");
		expect(button(host, "接管浏览器").disabled).toBe(false);
	});

	test("接管中：主按钮显示正在接管并禁用，跳过同样禁用，重复点击不会再次调用 onTakeOver", async () => {
		let release!: () => void;
		const pending = new Promise<void>(resolve => {
			release = resolve;
		});
		const { host, takeOvers } = await renderCard({}, { onTakeOver: () => pending });
		const takeOver = button(host, "接管浏览器");
		await act(async () => takeOver.click());
		await flush();
		const busyButton = button(host, "正在接管…");
		expect(busyButton.disabled).toBe(true);
		expect(host.querySelector<HTMLButtonElement>(".gui-cred-skip")?.disabled).toBe(true);
		await act(async () => busyButton.click());
		await flush();
		expect(takeOvers).toHaveLength(1);
		await act(async () => {
			release();
			await pending;
		});
		await flush();
		expect(host.querySelector(".gui-cred-title")?.textContent).toBe("已接管浏览器");
	});

	test("onTakeOver 失败：role=alert 显示错误并停留在待接管态，不出现已接管；重试成功进入已接管", async () => {
		let fail = true;
		const { host, takeOvers } = await renderCard(
			{},
			{
				onTakeOver: async () => {
					if (fail) throw new Error("Could not open the browser panel");
				},
			},
		);
		await act(async () => button(host, "接管浏览器").click());
		await flush();
		expect(host.querySelector('[role="alert"]')?.textContent).toContain("Could not open the browser panel");
		// A failed take-over must not pretend the browser is in the reader's hands.
		expect(host.querySelector(".gui-cred-title")?.textContent).toBe("需要接管浏览器");
		expect(host.querySelector(".gui-cred-chip")?.textContent).toBe("待接管");
		expect(host.querySelector(".gui-cred-instruction") === null).toBe(true);
		expect(button(host, "接管浏览器").disabled).toBe(false);
		fail = false;
		await act(async () => button(host, "接管浏览器").click());
		await flush();
		expect(takeOvers).toHaveLength(2);
		expect(host.querySelector('[role="alert"]') === null).toBe(true);
		expect(host.querySelector(".gui-cred-title")?.textContent).toBe("已接管浏览器");
		expect(host.querySelector(".gui-cred-chip")?.textContent).toBe("已接管");
		expect(host.querySelector(".gui-cred-chip")?.classList.contains("gui-cred-chip--active")).toBe(true);
	});
});

describe("BrowserHandoffCard 已接管与交还", () => {
	test("已接管态：说明去浏览器面板操作，主按钮「处理完了，交还」、弱按钮「跳过这次」", async () => {
		const { host, takeOvers, answers } = await renderCard();
		await act(async () => button(host, "接管浏览器").click());
		await flush();
		expect(takeOvers).toHaveLength(1);
		expect(host.querySelector(".gui-cred-title")?.textContent).toBe("已接管浏览器");
		expect(host.querySelector(".gui-cred-chip")?.textContent).toBe("已接管");
		expect(host.querySelector(".gui-cred-instruction")?.textContent).toContain("浏览器面板");
		expect(host.querySelector(".gui-cred-purpose")?.textContent).toBe("请在浏览器里完成两步验证后继续。");
		expect(host.querySelector(".gui-cred-note")?.textContent).toContain("交还后 Agent 会从交接处继续");
		expect(host.querySelectorAll(".gui-btn-primary").length).toBe(1);
		expect(host.querySelector(".gui-btn-primary")?.textContent).toBe("处理完了，交还");
		expect(host.querySelector<HTMLButtonElement>(".gui-cred-skip")?.textContent).toBe("跳过这次");
		expect(answers).toEqual([]);
	});

	test("交还（done）：回传 done，成功后收成一行「已交还控制 · Agent 会继续」，短留后 onSettled", async () => {
		const settled: string[] = [];
		const { host, answers } = await renderCard({ requestId: "h2" }, { onSettled: id => settled.push(id) });
		await act(async () => button(host, "接管浏览器").click());
		await flush();
		await act(async () => button(host, "处理完了，交还").click());
		await flush();
		expect(answers).toEqual(["done"]);
		// The line lingers: onSettled has not fired yet when the bar first shows.
		expect(settled).toEqual([]);
		const bar = host.querySelector(".gui-cred-card--settled");
		expect(bar !== null).toBe(true);
		expect(bar?.getAttribute("role")).toBe("status");
		expect(bar?.getAttribute("aria-live")).toBe("polite");
		expect(bar?.querySelector(".gui-cred-status-text")?.textContent).toBe("已交还控制 · Agent 会继续");
		expect(host.querySelector("button") === null).toBe(true);
		await act(async () => {
			await Bun.sleep(CREDENTIAL_CARD_SETTLED_LINGER_MS + 200);
		});
		expect(settled).toEqual(["h2"]);
	});

	test("交还失败：role=alert 显示错误，仍留在已接管态可重试；再次交还成功", async () => {
		let fail = true;
		const { host, answers } = await renderCard(
			{},
			{
				onAnswer: async () => {
					if (fail) throw new Error("Handoff already closed");
				},
			},
		);
		await act(async () => button(host, "接管浏览器").click());
		await flush();
		await act(async () => button(host, "处理完了，交还").click());
		await flush();
		expect(host.querySelector('[role="alert"]')?.textContent).toContain("Handoff already closed");
		expect(host.querySelector(".gui-cred-title")?.textContent).toBe("已接管浏览器");
		expect(host.querySelector(".gui-cred-instruction") !== null).toBe(true);
		expect(button(host, "处理完了，交还").disabled).toBe(false);
		fail = false;
		await act(async () => button(host, "处理完了，交还").click());
		await flush();
		expect(answers).toEqual(["done", "done"]);
		expect(host.querySelector(".gui-cred-status-text")?.textContent).toBe("已交还控制 · Agent 会继续");
	});

	test("交还/跳过提交中：按钮禁用并显示对应忙文案，不重复回传", async () => {
		let release!: () => void;
		const pending = new Promise<void>(resolve => {
			release = resolve;
		});
		const { host, answers } = await renderCard({}, { onAnswer: () => pending });
		await act(async () => button(host, "接管浏览器").click());
		await flush();
		await act(async () => button(host, "处理完了，交还").click());
		await flush();
		const busy = button(host, "正在交还…");
		expect(busy.disabled).toBe(true);
		expect(host.querySelector<HTMLButtonElement>(".gui-cred-skip")?.disabled).toBe(true);
		await act(async () => busy.click());
		await flush();
		expect(answers).toEqual(["done"]);
		await act(async () => {
			release();
			await pending;
		});
		await flush();
		expect(host.querySelector(".gui-cred-status-text")?.textContent).toBe("已交还控制 · Agent 会继续");
	});

	test("待接管时点「跳过」：直接回传 decline，收成「已跳过这次」状态条，短留后 onSettled", async () => {
		const settled: string[] = [];
		const { host, takeOvers, answers } = await renderCard({ requestId: "h3" }, { onSettled: id => settled.push(id) });
		await act(async () => button(host, "跳过").click());
		await flush();
		expect(takeOvers).toEqual([]);
		expect(answers).toEqual(["decline"]);
		// The line lingers: onSettled has not fired yet when the bar first shows.
		expect(settled).toEqual([]);
		expect(host.querySelector(".gui-cred-card--settled")?.getAttribute("role")).toBe("status");
		expect(host.querySelector(".gui-cred-status-text")?.textContent).toBe("已跳过这次");
		await act(async () => {
			await Bun.sleep(CREDENTIAL_CARD_SETTLED_LINGER_MS + 200);
		});
		expect(settled).toEqual(["h3"]);
	});

	test("已接管时点「跳过这次」：回传 decline 并收成「已跳过这次」", async () => {
		const { host, answers } = await renderCard();
		await act(async () => button(host, "接管浏览器").click());
		await flush();
		await act(async () => button(host, "跳过这次").click());
		await flush();
		expect(answers).toEqual(["decline"]);
		expect(host.querySelector(".gui-cred-status-text")?.textContent).toBe("已跳过这次");
	});

	test("新请求重置回待接管态并清掉上一个错误", async () => {
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		mounted.add(root);
		await act(async () =>
			root.render(
				<BrowserHandoffCard
					request={DEFAULT_REQUEST}
					onTakeOver={async () => {
						throw new Error("boom");
					}}
					onAnswer={async () => {}}
				/>,
			),
		);
		await flush();
		await act(async () => button(host, "接管浏览器").click());
		await flush();
		expect(host.querySelector('[role="alert"]')?.textContent).toContain("boom");
		await act(async () =>
			root.render(
				<BrowserHandoffCard
					request={{ ...DEFAULT_REQUEST, requestId: "h9", reason: "新的接管请求" }}
					onTakeOver={async () => {}}
					onAnswer={async () => {}}
				/>,
			),
		);
		await flush();
		expect(host.querySelector('[role="alert"]') === null).toBe(true);
		expect(host.querySelector(".gui-cred-title")?.textContent).toBe("需要接管浏览器");
		expect(host.querySelector(".gui-cred-purpose")?.textContent).toBe("新的接管请求");
	});
});
