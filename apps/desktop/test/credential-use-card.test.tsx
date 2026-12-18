import "./happy-dom-shim"; // MUST be first: component module graphs define DOM-backed modules at evaluation time.
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { setLocale } from "@musepi/client-core";
import {
	CredentialUseCard,
	type CredentialUseDecision,
	type CredentialUseRequest,
} from "@musepi/client-core/src/components/CredentialUseCard";
import { CREDENTIAL_CARD_SETTLED_LINGER_MS } from "@musepi/client-core/src/components/credential-card-shared";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

setLocale("zh-CN");
afterAll(() => {
	setLocale("en-US");
});

const CARD_REQUEST: CredentialUseRequest = {
	requestId: "u1",
	kind: "card",
	name: "VISA_PERSONAL",
	origin: "https://shop.example.com:8443/checkout",
	summary: "Visa •••• 4242 · 12/2028",
	fields: ["卡号", "有效期", "安全码"],
};

const CONTACT_REQUEST: CredentialUseRequest = {
	requestId: "u2",
	kind: "contact",
	name: "HOME_ADDRESS",
	origin: "https://checkout.example.org/pay",
	summary: "联系人 · 李雷",
	fields: ["姓名", "邮箱", "电话"],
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

type CardProps = {
	onClick?: (e?: unknown) => void;
	onKeyDown?: (e: { key: string; preventDefault?: () => void; stopPropagation?: () => void }) => void;
};

function reactProps(node: Element): CardProps {
	const key = Object.keys(node).find(name => name.startsWith("__reactProps$"));
	return (node as unknown as Record<string, CardProps>)[key!] ?? {};
}

async function renderCard(
	request: Partial<CredentialUseRequest> = {},
	opts: {
		onAnswer?: (decision: CredentialUseDecision) => Promise<void>;
		onSettled?: (requestId: string) => void;
	} = {},
): Promise<{
	root: Root;
	host: HTMLElement;
	calls: CredentialUseDecision[];
	request: CredentialUseRequest;
}> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	mounted.add(root);
	const full = { ...CARD_REQUEST, ...request };
	const calls: CredentialUseDecision[] = [];
	await act(async () =>
		root.render(
			<CredentialUseCard
				request={full}
				onAnswer={async decision => {
					calls.push(decision);
					await opts.onAnswer?.(decision);
				}}
				onSettled={opts.onSettled}
			/>,
		),
	);
	await flush();
	return { root, host, calls, request: full };
}

function button(host: HTMLElement, text: string): HTMLButtonElement {
	const found = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
		candidate => candidate.textContent?.trim() === text,
	);
	if (!found) throw new Error(`no button ${text}`);
	return found;
}

/** Invoke the card root's real keydown handler (events bubble here from focus inside the card). */
async function pressCardKey(host: HTMLElement, key: string): Promise<void> {
	const card = host.querySelector<HTMLElement>(".gui-cred-card");
	if (!card) throw new Error("card not rendered");
	const props = reactProps(card);
	if (!props.onKeyDown) throw new Error("card has no keydown handler");
	await act(async () => {
		props.onKeyDown!({ key, preventDefault: () => {}, stopPropagation: () => {} });
	});
	await flush();
}

async function waitPastLinger(): Promise<void> {
	await act(async () => {
		await Bun.sleep(CREDENTIAL_CARD_SETTLED_LINGER_MS + 200);
	});
}

describe("CredentialUseCard 待确认态", () => {
	test("支付卡：briefcase tile、标题「使用这张卡？」、等宽 origin host、条目名/摘要/字段行、锁说明、唯一主按钮与弱「不用了」，无冗余 title、无总是允许", async () => {
		const { host } = await renderCard(CARD_REQUEST);
		expect(host.querySelector(".gui-cred-card")?.getAttribute("role")).toBe("group");
		expect(host.querySelector(".gui-cred-card")?.getAttribute("aria-label")).toBe("使用这张卡？");
		expect(host.querySelector(".gui-cred-tile use")?.getAttribute("href")).toBe("#oc-briefcase");
		expect(host.querySelector(".gui-cred-title")?.textContent).toBe("使用这张卡？");
		expect(host.querySelector(".gui-cred-identity")?.textContent).toBe("shop.example.com:8443");
		expect(host.querySelector(".gui-cred-use-name")?.textContent).toBe("VISA_PERSONAL");
		expect(host.querySelector(".gui-cred-use-summary")?.textContent).toBe("Visa •••• 4242 · 12/2028");
		expect(host.querySelector(".gui-cred-use-fields")?.textContent).toBe("将填入：卡号 · 有效期 · 安全码");
		expect(host.querySelector(".gui-cred-note")?.textContent).toBe("只填入当前浏览器页面，不会自动提交或支付。");
		// Exactly two answers: quiet "Not now" and the one primary allow.
		expect(host.querySelectorAll("button").length).toBe(2);
		expect(host.querySelectorAll(".gui-btn-primary").length).toBe(1);
		expect(host.querySelector(".gui-btn-primary")?.textContent).toBe("允许这次使用");
		expect(host.querySelector(".gui-cred-skip")?.textContent).toBe("不用了");
		expect(host.querySelector(".gui-cred-skip")?.classList.contains("gui-cred-cancel")).toBe(true);
		expect(host.querySelector(".gui-cred-skip")?.classList.contains("gui-btn-primary")).toBe(false);
		// No always-allow choice anywhere, and no redundant title tooltips.
		expect(host.textContent?.includes("总是")).toBe(false);
		expect(host.textContent?.includes("Always")).toBe(false);
		expect(host.querySelector("[title]") === null).toBe(true);
		expect(host.querySelector('[role="alert"]') === null).toBe(true);
	});

	test("联系人：user tile、标题「使用联系人信息？」、摘要与字段行、同样的锁说明与按钮", async () => {
		const { host } = await renderCard(CONTACT_REQUEST);
		expect(host.querySelector(".gui-cred-card")?.getAttribute("aria-label")).toBe("使用联系人信息？");
		expect(host.querySelector(".gui-cred-tile use")?.getAttribute("href")).toBe("#oc-user");
		expect(host.querySelector(".gui-cred-title")?.textContent).toBe("使用联系人信息？");
		expect(host.querySelector(".gui-cred-identity")?.textContent).toBe("checkout.example.org");
		expect(host.querySelector(".gui-cred-use-name")?.textContent).toBe("HOME_ADDRESS");
		expect(host.querySelector(".gui-cred-use-summary")?.textContent).toBe("联系人 · 李雷");
		expect(host.querySelector(".gui-cred-use-fields")?.textContent).toBe("将填入：姓名 · 邮箱 · 电话");
		expect(host.querySelector(".gui-cred-note")?.textContent).toBe("只填入当前浏览器页面，不会自动提交。");
		expect(host.querySelectorAll(".gui-btn-primary").length).toBe(1);
		expect(host.querySelector(".gui-btn-primary")?.textContent).toBe("允许这次使用");
		expect(host.querySelector(".gui-cred-skip")?.textContent).toBe("不用了");
		expect(host.querySelector("[title]") === null).toBe(true);
	});

	test("空字段列表不渲染「将填入」空行；长 name/summary/fields 原样显示不被截断", async () => {
		const empty = await renderCard({ fields: [] });
		expect(empty.host.querySelector(".gui-cred-use-fields") === null).toBe(true);

		const longName = "CORPORATE_TRAVEL_CARD_FOR_INTERNATIONAL_BOOKINGS_2028_PRIMARY";
		const longSummary = "Visa •••• 4242 · 12/2028 · 旅行与差旅专用卡，仅用于公司预订";
		const longFields = ["卡号", "有效期（月/年）", "安全码（卡片背面 3–4 位）", "持卡人姓名", "账单邮寄地址"];
		const { host } = await renderCard({
			requestId: "u-long",
			name: longName,
			summary: longSummary,
			fields: longFields,
		});
		expect(host.querySelector(".gui-cred-use-name")?.textContent).toBe(longName);
		expect(host.querySelector(".gui-cred-use-summary")?.textContent).toBe(longSummary);
		expect(host.querySelector(".gui-cred-use-fields")?.textContent).toBe(`将填入：${longFields.join(" · ")}`);
		expect(host.querySelector("[title]") === null).toBe(true);
		expect(host.querySelectorAll(".gui-btn-primary").length).toBe(1);
	});
});

describe("CredentialUseCard 决定与已决态", () => {
	test("允许：提交中显示处理中并禁用两个按钮，成功后收成 42px 状态条「已允许 · 仅填入当前页面」，短留后才 onSettled", async () => {
		let release!: () => void;
		const pending = new Promise<void>(resolve => {
			release = resolve;
		});
		const settled: string[] = [];
		const { host, calls } = await renderCard(
			{ requestId: "u-allow" },
			{
				onAnswer: () => pending,
				onSettled: id => settled.push(id),
			},
		);
		const allow = button(host, "允许这次使用");
		await act(async () => allow.click());
		await flush();
		expect(calls).toEqual(["allow"]);
		// While in flight: both buttons disabled and the chosen one reads "Working…".
		const busy = button(host, "处理中…");
		expect(busy.disabled).toBe(true);
		expect(host.querySelector<HTMLButtonElement>(".gui-cred-skip")?.disabled).toBe(true);
		expect(
			busy.getAttribute("aria-busy") === null ||
				host.querySelector(".gui-cred-card")?.getAttribute("aria-busy") === "true",
		).toBe(true);
		// Invoking the busy button's handler again must not send a second answer.
		const busyProps = reactProps(busy);
		await act(async () => busyProps.onClick?.({}));
		await flush();
		expect(calls).toEqual(["allow"]);
		await act(async () => {
			release();
			await pending;
		});
		await flush();
		const bar = host.querySelector(".gui-cred-card--settled");
		expect(bar !== null).toBe(true);
		expect(bar?.getAttribute("role")).toBe("status");
		expect(bar?.getAttribute("aria-live")).toBe("polite");
		expect(bar?.querySelector(".gui-cred-status-icon use")?.getAttribute("href")).toBe("#oc-check");
		expect(bar?.querySelector(".gui-cred-status-text")?.textContent).toBe("已允许 · 仅填入当前页面");
		expect(host.querySelectorAll("button").length).toBe(0);
		expect(host.querySelector(".gui-cred-use-summary") === null).toBe(true);
		expect(settled).toEqual([]);
		await waitPastLinger();
		expect(settled).toEqual(["u-allow"]);
	});

	test("拒绝：点「不用了」只回传 deny，收成「已拒绝 · 不会写入页面」，短留后 onSettled", async () => {
		const settled: string[] = [];
		const { host, calls } = await renderCard({ requestId: "u-deny" }, { onSettled: id => settled.push(id) });
		await act(async () => button(host, "不用了").click());
		await flush();
		expect(calls).toEqual(["deny"]);
		const bar = host.querySelector(".gui-cred-card--settled");
		expect(bar?.getAttribute("role")).toBe("status");
		expect(bar?.getAttribute("aria-live")).toBe("polite");
		expect(bar?.querySelector(".gui-cred-status-icon use")?.getAttribute("href")).toBe("#oc-close");
		expect(bar?.querySelector(".gui-cred-status-text")?.textContent).toBe("已拒绝 · 不会写入页面");
		expect(host.querySelectorAll("button").length).toBe(0);
		expect(settled).toEqual([]);
		await waitPastLinger();
		expect(settled).toEqual(["u-deny"]);
	});

	test("失败重试：role=alert 显示 daemon 错误并保留全卡可重试；再次允许成功", async () => {
		let fail = true;
		const { host, calls } = await renderCard(
			{ requestId: "u-retry" },
			{
				onAnswer: async () => {
					if (fail) throw new Error("This card could not be used right now.");
				},
			},
		);
		await act(async () => button(host, "允许这次使用").click());
		await flush();
		expect(host.querySelector('[role="alert"]')?.textContent).toContain("This card could not be used right now.");
		expect(host.querySelector(".gui-cred-card--settled") === null).toBe(true);
		expect(host.querySelector(".gui-cred-use-summary")?.textContent).toBe("Visa •••• 4242 · 12/2028");
		expect(host.querySelector<HTMLButtonElement>(".gui-btn-primary")?.disabled).toBe(false);
		expect(host.querySelector<HTMLButtonElement>(".gui-cred-skip")?.disabled).toBe(false);
		expect(host.querySelector(".gui-btn-primary")?.textContent).toBe("允许这次使用");
		fail = false;
		await act(async () => button(host, "允许这次使用").click());
		await flush();
		expect(calls).toEqual(["allow", "allow"]);
		expect(host.querySelector('[role="alert"]') === null).toBe(true);
		expect(host.querySelector(".gui-cred-status-text")?.textContent).toBe("已允许 · 仅填入当前页面");
	});

	test("拒绝失败同样保留全卡可重试", async () => {
		let fail = true;
		const { host, calls } = await renderCard(
			{ requestId: "u-deny-fail" },
			{
				onAnswer: async () => {
					if (fail) throw new Error("Could not record the decision");
				},
			},
		);
		await act(async () => button(host, "不用了").click());
		await flush();
		expect(host.querySelector('[role="alert"]')?.textContent).toContain("Could not record the decision");
		expect(host.querySelector(".gui-cred-card--settled") === null).toBe(true);
		expect(button(host, "不用了").disabled).toBe(false);
		fail = false;
		await act(async () => button(host, "不用了").click());
		await flush();
		expect(calls).toEqual(["deny", "deny"]);
		expect(host.querySelector(".gui-cred-status-text")?.textContent).toBe("已拒绝 · 不会写入页面");
	});
});

describe("CredentialUseCard 键盘与新请求", () => {
	test("Escape 在卡内焦点时视为拒绝；卡外按 Escape 不触发；busy 时按 Escape 不触发", async () => {
		// Inside the card: Escape declines.
		const inside = await renderCard({ requestId: "u-esc-in" });
		await pressCardKey(inside.host, "Escape");
		expect(inside.calls).toEqual(["deny"]);
		expect(inside.host.querySelector(".gui-cred-status-text")?.textContent).toBe("已拒绝 · 不会写入页面");

		// Outside the card: an Escape on the page never reaches the card handler.
		const outside = await renderCard({ requestId: "u-esc-out" });
		await act(async () => {
			document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
		});
		await flush();
		expect(outside.calls).toEqual([]);
		expect(outside.host.querySelector(".gui-cred-use-summary") !== null).toBe(true);

		// Busy: Escape is ignored while an answer is already in flight.
		let release!: () => void;
		const pending = new Promise<void>(resolve => {
			release = resolve;
		});
		const busy = await renderCard({ requestId: "u-esc-busy" }, { onAnswer: () => pending });
		await act(async () => button(busy.host, "允许这次使用").click());
		await flush();
		expect(busy.calls).toEqual(["allow"]);
		await pressCardKey(busy.host, "Escape");
		expect(busy.calls).toEqual(["allow"]);
		expect(busy.host.querySelector(".gui-cred-card--settled") === null).toBe(true);
		await act(async () => {
			release();
			await pending;
		});
		await flush();
		expect(busy.host.querySelector(".gui-cred-status-text")?.textContent).toBe("已允许 · 仅填入当前页面");
	});

	test("Enter 不绑定提交：卡内按 Enter（发给卡或焦点按钮）都不调用 allow / deny，也没有表单", async () => {
		const { host, calls } = await renderCard({ requestId: "u-enter" });
		await pressCardKey(host, "Enter");
		expect(calls).toEqual([]);
		expect(host.querySelector(".gui-cred-use-summary") !== null).toBe(true);
		// A dispatching Enter keydown on the primary button is not a native click.
		const primary = button(host, "允许这次使用");
		await act(async () => {
			primary.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
		});
		await flush();
		expect(calls).toEqual([]);
		expect(host.querySelector("form") === null).toBe(true);
		expect(host.querySelector(".gui-cred-card--settled") === null).toBe(true);
	});

	test("新 requestId 重置：清掉上一个错误并切到新的卡片/联系人内容", async () => {
		const host = document.createElement("div");
		document.body.appendChild(host);
		const root = createRoot(host);
		mounted.add(root);
		await act(async () =>
			root.render(
				<CredentialUseCard
					request={CARD_REQUEST}
					onAnswer={async () => {
						throw new Error("boom");
					}}
				/>,
			),
		);
		await flush();
		await act(async () => button(host, "允许这次使用").click());
		await flush();
		expect(host.querySelector('[role="alert"]')?.textContent).toContain("boom");
		await act(async () =>
			root.render(
				<CredentialUseCard request={{ ...CONTACT_REQUEST, requestId: "u-new" }} onAnswer={async () => {}} />,
			),
		);
		await flush();
		expect(host.querySelector('[role="alert"]') === null).toBe(true);
		expect(host.querySelector(".gui-cred-title")?.textContent).toBe("使用联系人信息？");
		expect(host.querySelector(".gui-cred-use-name")?.textContent).toBe("HOME_ADDRESS");
		expect(host.querySelector(".gui-cred-use-summary")?.textContent).toBe("联系人 · 李雷");
		expect(button(host, "允许这次使用").disabled).toBe(false);
	});
});
