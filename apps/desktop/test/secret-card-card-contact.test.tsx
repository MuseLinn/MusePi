import "./happy-dom-shim"; // MUST be first: component module graphs define DOM-backed modules at evaluation time.
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { setLocale } from "@musepi/client-core";
import { type SecretAnswer, SecretCard, type SecretRequest } from "@musepi/client-core/src/components/SecretCard";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

setLocale("zh-CN");
afterAll(() => {
	setLocale("en-US");
});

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
	request: Partial<SecretRequest>,
	onAnswer: (answer: SecretAnswer) => Promise<void> = async () => {},
): Promise<{ host: HTMLElement; answers: SecretAnswer[]; request: SecretRequest }> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	mounted.add(root);
	const answers: SecretAnswer[] = [];
	const full: SecretRequest = {
		requestId: "r1",
		name: "VISA_PERSONAL",
		purpose: "buy a book",
		kind: "card",
		...request,
	};
	const answer = async (value: SecretAnswer): Promise<void> => {
		answers.push(value);
		await onAnswer(value);
	};
	await act(async () => root.render(<SecretCard request={full} onAnswer={answer} />));
	await flush();
	return { host, answers, request: full };
}

async function typeInput(input: HTMLInputElement, value: string): Promise<HTMLInputElement> {
	const propsKey = Object.keys(input).find(key => key.startsWith("__reactProps$"));
	const props = (input as unknown as Record<string, { onChange?: (e: { target: Element }) => void }>)[propsKey!];
	if (!props?.onChange) throw new Error("input has no React onChange");
	Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set?.call(input, value);
	await act(async () => props.onChange!({ target: input }));
	await flush(2);
	return input;
}

function button(host: HTMLElement, text: string): HTMLButtonElement {
	const found = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
		candidate => candidate.textContent?.trim() === text,
	);
	if (!found) throw new Error(`no button ${text}`);
	return found;
}

function botOption(host: HTMLElement, label: string): HTMLButtonElement {
	const row = host.querySelector("[data-secret-bot-row]");
	if (!row) throw new Error("bot row not rendered");
	const found = [...row.querySelectorAll<HTMLButtonElement>(".gui-seg-item")].find(
		item => item.textContent?.trim() === label,
	);
	if (!found) throw new Error(`no bot option ${label}`);
	return found;
}

function field(host: HTMLElement, name: string): HTMLInputElement {
	const input = host.querySelector<HTMLInputElement>(`[data-secret-field="${name}"]`);
	if (!input) throw new Error(`no field ${name}`);
	return input;
}

function isMasked(input: HTMLInputElement): boolean {
	return input.type === "password" && (input.getAttribute("style") ?? "").includes("-webkit-text-security: disc");
}

describe("SecretCard 支付卡与联系人表单（W510）", () => {
	test("支付卡：卡号/CVC 遮罩、品牌随号显示、字段校验、提交只带一次答案且值不回显", async () => {
		const { host, answers } = await renderCard({
			kind: "card",
			billingContacts: ["HOME", "WORK"],
			billing: "HOME",
		});
		expect(host.querySelector(".gui-secret-title")?.textContent).toBe("保存支付卡");
		expect(host.querySelector(".gui-secret-identity")?.textContent).toBe("支付卡");
		// Workbench card (no botId): scope row present, no bot control.
		expect(host.querySelector(".gui-secret-scope-row") !== null).toBe(true);
		expect(host.querySelector("[data-secret-bot-row]") === null).toBe(true);
		const form = host.querySelector<HTMLElement>('[data-secret-form="card"]');
		expect(form !== null).toBe(true);
		expect(host.querySelectorAll('[data-secret-field="card-number"]').length).toBe(1);
		expect(isMasked(field(host, "card-number"))).toBe(true);
		expect(isMasked(field(host, "card-cvc"))).toBe(true);
		// Billing contact select preselects the request's proposed contact.
		const billingTrigger = host.querySelector<HTMLButtonElement>(".gui-select-trigger");
		expect(billingTrigger?.textContent).toContain("HOME");

		// Empty/invalid fields are refused locally, without answering.
		await act(async () => button(host, "保存支付卡").click());
		await flush();
		expect(host.textContent).toContain("请输入有效卡号");
		expect(answers).toEqual([]);

		await typeInput(field(host, "card-number"), "4242 4242 4242 4241");
		await typeInput(field(host, "card-exp-month"), "12");
		await typeInput(field(host, "card-exp-year"), "2028");
		await typeInput(field(host, "card-cvc"), "123");
		await act(async () =>
			host.querySelector<HTMLButtonElement>(".gui-secret-save, .gui-secret-actions .gui-btn-primary")?.click(),
		);
		await flush();
		// Luhn check catches the bad check digit.
		expect(host.textContent).toContain("请输入有效卡号");
		expect(answers).toEqual([]);

		await typeInput(field(host, "card-number"), "4242 4242 4242 4242");
		expect(host.textContent).toContain("识别为 Visa");
		await typeInput(field(host, "card-name"), "LI LEI");
		await act(async () => host.querySelector<HTMLButtonElement>(".gui-secret-actions .gui-btn-primary")?.click());
		await flush();
		expect(answers).toEqual([
			{
				requestId: "r1",
				action: "save",
				scope: "all",
				card: {
					number: "4242424242424242",
					expMonth: 12,
					expYear: 2028,
					cvc: "123",
					name: "LI LEI",
					billing: "HOME",
				},
			},
		]);
		expect("bots" in answers[0]!).toBe(false);
		// Settled status bar replaces the form; no typed value remains in the DOM.
		expect(host.textContent).toContain("已保存 · VISA_PERSONAL");
		expect(host.querySelector('[data-secret-form="card"]') === null).toBe(true);
		expect(host.innerHTML).not.toContain("4242424242424242");
		expect(host.textContent).not.toContain("LI LEI");
		expect(host.textContent).not.toContain("123");
	});

	test("支付卡：选择仅本工作区会把 scope: workspace 带入答案", async () => {
		const { host, answers } = await renderCard({ kind: "card" });
		await typeInput(field(host, "card-number"), "4242424242424242");
		await typeInput(field(host, "card-exp-month"), "12");
		await typeInput(field(host, "card-exp-year"), "2028");
		const workspace = [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(radio =>
			(radio.textContent ?? "").includes("仅本工作区"),
		)!;
		await act(async () => workspace.click());
		await act(async () => host.querySelector<HTMLButtonElement>(".gui-secret-actions .gui-btn-primary")?.click());
		await flush();
		expect(answers).toHaveLength(1);
		expect(answers[0]?.scope).toBe("workspace");
		expect(answers[0]?.card).toMatchObject({ number: "4242424242424242", expMonth: 12, expYear: 2028 });
		expect(answers[0]?.card?.cvc).toBeUndefined();
		expect(answers[0]?.card?.name).toBeUndefined();
	});

	test("联系人：九字段、至少一项非空、提交只带一次答案且保存后不残留输入", async () => {
		const { host, answers } = await renderCard({ kind: "contact", name: "HOME_ADDRESS", purpose: "shipping" });
		expect(host.querySelector(".gui-secret-title")?.textContent).toBe("保存联系人信息");
		expect(host.querySelector(".gui-secret-identity")?.textContent).toBe("联系人信息");
		// Workbench contact (no botId): scope row present, no bot control.
		expect(host.querySelector(".gui-secret-scope-row") !== null).toBe(true);
		expect(host.querySelector("[data-secret-bot-row]") === null).toBe(true);
		expect(host.querySelector('[data-secret-form="contact"]') !== null).toBe(true);
		for (const key of ["name", "line1", "line2", "city", "region", "postalCode", "country", "phone", "email"]) {
			expect(field(host, `contact-${key}`) !== null).toBe(true);
		}
		// Empty contact is refused locally.
		await act(async () => host.querySelector<HTMLButtonElement>(".gui-secret-actions .gui-btn-primary")?.click());
		await flush();
		expect(host.textContent).toContain("至少填写一项联系人信息");
		expect(answers).toEqual([]);

		await typeInput(field(host, "contact-name"), "Li Lei");
		await typeInput(field(host, "contact-email"), "lilei@example.com");
		await typeInput(field(host, "contact-line1"), "No. 1 Main Street");
		await typeInput(field(host, "contact-postalCode"), "100000");
		await act(async () => host.querySelector<HTMLButtonElement>(".gui-secret-actions .gui-btn-primary")?.click());
		await flush();
		expect(answers).toEqual([
			{
				requestId: "r1",
				action: "save",
				scope: "all",
				contact: {
					name: "Li Lei",
					email: "lilei@example.com",
					line1: "No. 1 Main Street",
					postalCode: "100000",
				},
			},
		]);
		expect(host.textContent).toContain("已保存 · HOME_ADDRESS");
		expect(host.querySelector('[data-secret-form="contact"]') === null).toBe(true);
		expect("bots" in answers[0]!).toBe(false);
		expect(host.textContent).not.toContain("Li Lei");
		expect(host.textContent).not.toContain("lilei@example.com");
		expect(host.textContent).not.toContain("No. 1 Main Street");
	});

	test("卡号被拒绝（onAnswer 抛错）时整张卡保留、输入仍在遮罩框里且值出现在错误文案之外", async () => {
		const { host, answers } = await renderCard({ kind: "card" }, async () => {
			throw new Error("Card number is not valid (failed the Luhn check)");
		});
		await typeInput(field(host, "card-number"), "4242424242424242");
		await typeInput(field(host, "card-exp-month"), "12");
		await typeInput(field(host, "card-exp-year"), "2028");
		await typeInput(field(host, "card-cvc"), "999");
		await act(async () => host.querySelector<HTMLButtonElement>(".gui-secret-actions .gui-btn-primary")?.click());
		await flush();
		expect(answers).toHaveLength(1);
		expect(host.querySelector('[role="alert"]')?.textContent).toContain("failed the Luhn check");
		expect(host.querySelector('[data-secret-form="card"]') !== null).toBe(true);
		// The masked fields keep their value for a retry, but no text node leaks it.
		expect(field(host, "card-number").value).toBe("4242424242424242");
		expect(host.textContent).not.toContain("4242424242424242");
		expect(host.textContent).not.toContain("999");
	});

	test("取消支付卡/联系人请求立即应答 cancel，不保存任何内容", async () => {
		const { host, answers } = await renderCard({ kind: "contact", name: "HOME_ADDRESS" });
		await typeInput(field(host, "contact-email"), "x@example.com");
		await act(async () => button(host, "取消").click());
		await flush();
		expect(answers).toEqual([{ requestId: "r1", action: "cancel" }]);
		expect(host.textContent ?? "").not.toContain("x@example.com");
	});

	test('bot 支付卡：无可用范围行，只显示「哪些 Bot 可以使用」（默认仅 <botName>）；保存回传 scope all 与 bots [botId]，全选所有 Bot 回传 "all"', async () => {
		const first = await renderCard({
			kind: "card",
			billingContacts: ["HOME", "WORK"],
			billing: "HOME",
			botId: "nova",
			botName: "Nova",
		});
		expect(first.host.querySelector(".gui-secret-scope-row") === null).toBe(true);
		expect(first.host.querySelector(".gui-secret-scope") === null).toBe(true);
		expect(first.host.textContent).not.toContain("可用范围");
		expect(first.host.textContent).not.toContain("仅本工作区");
		const row = first.host.querySelector("[data-secret-bot-row]");
		expect(row?.textContent).toContain("哪些 Bot 可以使用");
		expect(botOption(first.host, "仅 Nova").getAttribute("aria-checked")).toBe("true");
		expect(botOption(first.host, "所有 Bot").getAttribute("aria-checked")).toBe("false");
		await typeInput(field(first.host, "card-number"), "4242424242424242");
		await typeInput(field(first.host, "card-exp-month"), "12");
		await typeInput(field(first.host, "card-exp-year"), "2028");
		await act(async () =>
			first.host.querySelector<HTMLButtonElement>(".gui-secret-actions .gui-btn-primary")?.click(),
		);
		await flush();
		expect(first.answers).toEqual([
			{
				requestId: "r1",
				action: "save",
				scope: "all",
				bots: ["nova"],
				card: { number: "4242424242424242", expMonth: 12, expYear: 2028, billing: "HOME" },
			},
		]);

		const all = await renderCard({ kind: "card", botId: "nova", botName: "Nova" });
		expect(all.host.querySelector(".gui-secret-scope-row") === null).toBe(true);
		await act(async () => botOption(all.host, "所有 Bot").click());
		await flush();
		expect(botOption(all.host, "所有 Bot").getAttribute("aria-checked")).toBe("true");
		await typeInput(field(all.host, "card-number"), "4242424242424242");
		await typeInput(field(all.host, "card-exp-month"), "12");
		await typeInput(field(all.host, "card-exp-year"), "2028");
		await act(async () => all.host.querySelector<HTMLButtonElement>(".gui-secret-actions .gui-btn-primary")?.click());
		await flush();
		expect(all.answers).toEqual([
			{
				requestId: "r1",
				action: "save",
				scope: "all",
				bots: "all",
				card: { number: "4242424242424242", expMonth: 12, expYear: 2028 },
			},
		]);
	});

	test('bot 联系人：无可用范围行、有「哪些 Bot 可以使用」（默认仅 <botName>）；保存回传 scope all 与 bots [botId]，全选所有 Bot 回传 "all"', async () => {
		const one = await renderCard({
			kind: "contact",
			name: "HOME_ADDRESS",
			purpose: "shipping",
			botId: "nova",
			botName: "Nova",
		});
		expect(one.host.querySelector(".gui-secret-scope-row") === null).toBe(true);
		expect(one.host.querySelector(".gui-secret-scope") === null).toBe(true);
		expect(one.host.textContent).not.toContain("可用范围");
		expect(one.host.textContent).not.toContain("仅本工作区");
		const row = one.host.querySelector("[data-secret-bot-row]");
		expect(row?.textContent).toContain("哪些 Bot 可以使用");
		expect(botOption(one.host, "仅 Nova").getAttribute("aria-checked")).toBe("true");
		expect(botOption(one.host, "所有 Bot").getAttribute("aria-checked")).toBe("false");
		await typeInput(field(one.host, "contact-name"), "Li Lei");
		await typeInput(field(one.host, "contact-email"), "lilei@example.com");
		await act(async () => one.host.querySelector<HTMLButtonElement>(".gui-secret-actions .gui-btn-primary")?.click());
		await flush();
		expect(one.answers).toEqual([
			{
				requestId: "r1",
				action: "save",
				scope: "all",
				bots: ["nova"],
				contact: { name: "Li Lei", email: "lilei@example.com" },
			},
		]);

		const all = await renderCard({ kind: "contact", name: "HOME_ADDRESS", botId: "nova", botName: "Nova" });
		expect(all.host.querySelector(".gui-secret-scope-row") === null).toBe(true);
		await act(async () => botOption(all.host, "所有 Bot").click());
		await flush();
		expect(botOption(all.host, "所有 Bot").getAttribute("aria-checked")).toBe("true");
		await typeInput(field(all.host, "contact-name"), "Li Lei");
		await act(async () => all.host.querySelector<HTMLButtonElement>(".gui-secret-actions .gui-btn-primary")?.click());
		await flush();
		expect(all.answers).toEqual([
			{
				requestId: "r1",
				action: "save",
				scope: "all",
				bots: "all",
				contact: { name: "Li Lei" },
			},
		]);
	});
});
