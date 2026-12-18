import "./happy-dom-shim"; // MUST be first: component module graphs define DOM-backed modules at evaluation time.
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { setLocale } from "@musepi/client-core";
import {
	type SecretAnswer,
	SecretCard,
	type SecretRequest,
	secretHttpSchemeLabel,
} from "@musepi/client-core/src/components/SecretCard";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

// W518: SecretCard fields borrowed from the daemon payload — login extra
// fields / alsoOn, the per-bot grant pick, login/bot allow wording, HTTP header
// injection notes and provider hints.
setLocale("zh-CN");
afterAll(() => {
	setLocale("en-US");
});

const DEFAULT_REQUEST: SecretRequest = {
	requestId: "r1",
	name: "EXAMPLE_KEY",
	purpose: "Deploy to staging",
	kind: "fill",
};

const LOGIN: Partial<SecretRequest> = {
	name: "IEEE_ACCOUNT",
	purpose: "Sign in to check the submission status.",
	kind: "login",
	site: "author.ieee.org",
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

type ExtraProps = Partial<
	Pick<Parameters<typeof SecretCard>[0], "onOpenVault" | "onSettled" | "collapsed" | "onToggleCollapsed" | "badge">
>;

async function renderCard(
	request: Partial<SecretRequest> = {},
	onAnswer: (answer: SecretAnswer) => Promise<void> = async () => {},
	props: ExtraProps = {},
): Promise<{ root: Root; host: HTMLElement; request: SecretRequest }> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	mounted.add(root);
	const full = { ...DEFAULT_REQUEST, ...request };
	await act(async () => root.render(<SecretCard request={full} onAnswer={onAnswer} {...props} />));
	await flush();
	return { root, host, request: full };
}

type InputProps = {
	onChange?: (e: { target: Element }) => void;
};

function reactProps(node: Element): InputProps {
	const key = Object.keys(node).find(name => name.startsWith("__reactProps$"));
	return (node as unknown as Record<string, InputProps>)[key!] ?? {};
}

async function typeInput(field: HTMLInputElement, value: string): Promise<HTMLInputElement> {
	const props = reactProps(field);
	if (!props.onChange) throw new Error("input has no React onChange");
	Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set?.call(field, value);
	await act(async () => props.onChange!({ target: field }));
	await flush();
	return field;
}

function input(host: HTMLElement, selector: string): HTMLInputElement {
	const found = host.querySelector<HTMLInputElement>(selector);
	if (!found) throw new Error(`no input ${selector}`);
	return found;
}

async function typeField(host: HTMLElement, selector: string, value: string): Promise<void> {
	await typeInput(input(host, selector), value);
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

function allowButtons(host: HTMLElement): string[] {
	return [...host.querySelectorAll<HTMLButtonElement>(".gui-ask-summary-actions button")].map(
		candidate => candidate.textContent?.trim() ?? "",
	);
}

describe("SecretCard 登录额外字段（extraFields）", () => {
	test("按 payload 顺序渲染在用户名/密码/2FA 之后：默认遮罩（带按住显示）、hidden:false 明文；全部必填才可保存并按序回传", async () => {
		const calls: SecretAnswer[] = [];
		const { host } = await renderCard(
			{ ...LOGIN, extraFields: [{ label: "PIN" }, { label: "会员号", hidden: false }] },
			async answer => {
				calls.push(answer);
			},
		);
		expect([...host.querySelectorAll(".gui-secret-field-label")].map(label => label.textContent)).toEqual([
			"登录页地址",
			"用户名或邮箱",
			"密码",
			"两步验证设置密钥（可选）",
			"PIN",
			"会员号",
		]);
		const pin = input(host, '[data-secret-field="extra-0"]');
		const member = input(host, '[data-secret-field="extra-1"]');
		// hidden defaults to true: password field + -webkit-text-security + reveal control.
		expect(pin.getAttribute("type")).toBe("password");
		expect(pin.getAttribute("style")).toContain("-webkit-text-security: disc");
		expect(host.querySelector('[data-secret-extra-field="PIN"] .gui-secret-reveal') !== null).toBe(true);
		expect(pin.getAttribute("placeholder")).toBe("输入PIN");
		// hidden: false is a plain text input without a reveal button.
		expect(member.getAttribute("type")).toBe("text");
		expect(member.getAttribute("style")).toBe(null);
		expect(host.querySelector('[data-secret-extra-field="会员号"] .gui-secret-reveal') === null).toBe(true);

		const inputs = [...host.querySelectorAll<HTMLInputElement>("input")];
		expect(inputs.length).toBe(6);
		await typeInput(inputs[1]!, "linm@example.com");
		await typeInput(inputs[2]!, "p@ssword-value");
		// Password is valid but both extra fields are still empty -> primary disabled.
		expect(button(host, "保存登录").disabled).toBe(true);
		await typeInput(pin, "4821");
		expect(button(host, "保存登录").disabled).toBe(true);
		await typeInput(member, "MEM-8842");
		expect(button(host, "保存登录").disabled).toBe(false);
		expect(host.textContent).not.toContain("4821");
		expect(host.textContent).not.toContain("MEM-8842");

		await act(async () => button(host, "保存登录").click());
		await flush();
		expect(calls).toEqual([
			{
				requestId: "r1",
				action: "save",
				value: "p@ssword-value",
				scope: "all",
				login: {
					site: "author.ieee.org",
					username: "linm@example.com",
					extraFields: [
						{ label: "PIN", value: "4821", hidden: true },
						{ label: "会员号", value: "MEM-8842", hidden: false },
					],
				},
			},
		]);
		expect(host.querySelector("input") === null).toBe(true);
	});

	test("extraFields 为空/缺失时不改变现有登录卡：只有四个字段，答案里不出现 extraFields/alsoOn 键", async () => {
		const calls: SecretAnswer[] = [];
		const { host } = await renderCard(LOGIN, async answer => {
			calls.push(answer);
		});
		expect(host.querySelectorAll(".gui-secret-field").length).toBe(4);
		const inputs = [...host.querySelectorAll<HTMLInputElement>("input")];
		expect(inputs.length).toBe(4);
		await typeInput(inputs[1]!, "linm@example.com");
		await typeInput(inputs[2]!, "p@ssword-value");
		await act(async () => button(host, "保存登录").click());
		await flush();
		expect(calls).toEqual([
			{
				requestId: "r1",
				action: "save",
				value: "p@ssword-value",
				scope: "all",
				login: { site: "author.ieee.org", username: "linm@example.com" },
			},
		]);
		const savedLogin = calls[0]?.login as unknown as Record<string, unknown>;
		expect("extraFields" in savedLogin).toBe(false);
		expect("alsoOn" in savedLogin).toBe(false);
	});

	test("alsoOn 以只读 host chips 展示，保存时按原顺序回传完整 origin；没有则不显示", async () => {
		const calls: SecretAnswer[] = [];
		const alsoOn = ["https://pay.example.org:8443/login", "https://billing.example.net/portal"];
		const { host } = await renderCard({ ...LOGIN, alsoOn }, async answer => {
			calls.push(answer);
		});
		const row = host.querySelector("[data-secret-also-on]");
		expect(row !== null).toBe(true);
		expect(row?.textContent).toContain("也会在这些站点填入：");
		expect([...(row?.querySelectorAll(".gui-secret-alsoon-chip") ?? [])].map(chip => chip.textContent)).toEqual([
			"pay.example.org:8443",
			"billing.example.net",
		]);
		// Read-only: no inputs and no editable controls were added.
		expect(row?.querySelector("input") === null).toBe(true);
		expect(host.querySelectorAll("input").length).toBe(4);
		const inputs = [...host.querySelectorAll<HTMLInputElement>("input")];
		await typeInput(inputs[2]!, "p@ssword-value");
		await act(async () => button(host, "保存登录").click());
		await flush();
		expect(calls[0]?.login?.alsoOn).toEqual(alsoOn);
		const plain = await renderCard(LOGIN);
		expect(plain.host.querySelector("[data-secret-also-on]") === null).toBe(true);
	});
});

describe("SecretCard Bot 授权控件", () => {
	test('fill + botId：显示「哪些 Bot 可以使用」Segmented，默认仅 <botName>；保存回传 [botId]；切到所有 Bot 回传 "all"；botName 缺省回退 botId', async () => {
		const calls: SecretAnswer[] = [];
		const one = await renderCard({ botId: "nova", botName: "Nova" }, async answer => {
			calls.push(answer);
		});
		const row = one.host.querySelector("[data-secret-bot-row]");
		expect(row !== null).toBe(true);
		expect(row?.textContent).toContain("哪些 Bot 可以使用");
		// W521: a bot session's card shows only the bot grant — never the
		// workbench scope picker beside it.
		expect(one.host.querySelector(".gui-secret-scope-row") === null).toBe(true);
		expect(one.host.querySelector(".gui-secret-scope") === null).toBe(true);
		expect(one.host.textContent).not.toContain("可用范围");
		expect(one.host.textContent).not.toContain("仅本工作区");
		expect(botOption(one.host, "仅 Nova").getAttribute("aria-checked")).toBe("true");
		expect(botOption(one.host, "所有 Bot").getAttribute("aria-checked")).toBe("false");
		await typeField(one.host, ".gui-secret-masked input", "s3cret-value");
		await act(async () => button(one.host, "保存").click());
		await flush();
		expect(calls).toEqual([{ requestId: "r1", action: "save", value: "s3cret-value", scope: "all", bots: ["nova"] }]);

		const callsAll: SecretAnswer[] = [];
		const all = await renderCard({ botId: "nova", botName: "Nova" }, async answer => {
			callsAll.push(answer);
		});
		await act(async () => botOption(all.host, "所有 Bot").click());
		await flush();
		expect(botOption(all.host, "所有 Bot").getAttribute("aria-checked")).toBe("true");
		expect(all.host.querySelector(".gui-secret-scope-row") === null).toBe(true);
		await typeField(all.host, ".gui-secret-masked input", "s3cret-value");
		await act(async () => button(all.host, "保存").click());
		await flush();
		expect(callsAll[0]?.bots).toBe("all");
		expect(callsAll[0]?.action).toBe("save");

		const fallback = await renderCard({ botId: "nova-7" });
		expect(botOption(fallback.host, "仅 nova-7").getAttribute("aria-checked")).toBe("true");
	});

	test("无 botId 不显示控件且不传 bots；login + botId 同样显示控件并随保存回传 bots", async () => {
		const calls: SecretAnswer[] = [];
		const user = await renderCard({}, async answer => {
			calls.push(answer);
		});
		expect(user.host.querySelector("[data-secret-bot-row]") === null).toBe(true);
		// Workbench card: scope row stays, bot control never appears.
		expect(user.host.querySelector(".gui-secret-scope-row") !== null).toBe(true);
		expect(user.host.querySelector(".gui-secret-scope") !== null).toBe(true);
		expect(user.host.textContent).toContain("可用范围");
		expect(user.host.textContent).toContain("仅本工作区");
		await typeField(user.host, ".gui-secret-masked input", "s3cret-value");
		await act(async () => button(user.host, "保存").click());
		await flush();
		expect(calls).toEqual([{ requestId: "r1", action: "save", value: "s3cret-value", scope: "all" }]);
		expect("bots" in calls[0]!).toBe(false);

		const loginCalls: SecretAnswer[] = [];
		const login = await renderCard({ ...LOGIN, botId: "nova", botName: "Nova" }, async answer => {
			loginCalls.push(answer);
		});
		expect(login.host.querySelector("[data-secret-bot-row]") !== null).toBe(true);
		// Bot login card: only the bot grant row, no login scope picker.
		expect(login.host.querySelector(".gui-secret-scope-row") === null).toBe(true);
		expect(login.host.querySelector(".gui-secret-scope") === null).toBe(true);
		expect(login.host.textContent).not.toContain("谁可以使用");
		expect(login.host.textContent).not.toContain("仅本工作区");
		const inputs = [...login.host.querySelectorAll<HTMLInputElement>("input")];
		await typeInput(inputs[1]!, "linm@example.com");
		await typeInput(inputs[2]!, "p@ssword-value");
		await act(async () => button(login.host, "保存登录").click());
		await flush();
		expect(loginCalls).toEqual([
			{
				requestId: "r1",
				action: "save",
				value: "p@ssword-value",
				scope: "all",
				bots: ["nova"],
				login: { site: "author.ieee.org", username: "linm@example.com" },
			},
		]);
	});

	test("workbench（无 botId）fill/login：保留可用范围、不显示 Bot 控件；默认 scope all，选「仅本工作区」后回传 workspace 且不带 bots", async () => {
		const fillCalls: SecretAnswer[] = [];
		const fill = await renderCard({}, async answer => {
			fillCalls.push(answer);
		});
		expect(fill.host.querySelector(".gui-secret-scope-row") !== null).toBe(true);
		expect(fill.host.querySelector(".gui-secret-scope") !== null).toBe(true);
		expect(fill.host.querySelector("[data-secret-bot-row]") === null).toBe(true);
		expect(fill.host.textContent).toContain("可用范围");
		expect(fill.host.textContent).toContain("仅本工作区");
		await typeField(fill.host, ".gui-secret-masked input", "s3cret-value");
		await act(async () => button(fill.host, "仅本工作区").click());
		await flush();
		expect(button(fill.host, "仅本工作区").getAttribute("aria-checked")).toBe("true");
		await act(async () => button(fill.host, "保存").click());
		await flush();
		expect(fillCalls).toEqual([{ requestId: "r1", action: "save", value: "s3cret-value", scope: "workspace" }]);
		expect("bots" in fillCalls[0]!).toBe(false);

		const loginCalls: SecretAnswer[] = [];
		const login = await renderCard(LOGIN, async answer => {
			loginCalls.push(answer);
		});
		expect(login.host.querySelector(".gui-secret-scope-row") !== null).toBe(true);
		expect(login.host.querySelector(".gui-secret-scope") !== null).toBe(true);
		expect(login.host.querySelector("[data-secret-bot-row]") === null).toBe(true);
		expect(login.host.textContent).toContain("谁可以使用");
		await typeField(login.host, 'input[id$="-username"]', "linm@example.com");
		await typeField(login.host, 'input[id$="-password"]', "p@ssword-value");
		await act(async () => button(login.host, "仅本工作区").click());
		await flush();
		expect(button(login.host, "仅本工作区").getAttribute("aria-checked")).toBe("true");
		await act(async () => button(login.host, "保存登录").click());
		await flush();
		expect(loginCalls).toEqual([
			{
				requestId: "r1",
				action: "save",
				value: "p@ssword-value",
				scope: "workspace",
				login: { site: "author.ieee.org", username: "linm@example.com" },
			},
		]);
		expect("bots" in loginCalls[0]!).toBe(false);
	});
});

describe("SecretCard allow 文案与机器人授权说明", () => {
	test("allow + botName：保持「允许使用这个密钥」标题与已保存说明，并补一句「允许后 Nova 也可以使用它。」；无 Bot 选择、允许不带 bots", async () => {
		const calls: SecretAnswer[] = [];
		const { host } = await renderCard(
			{ kind: "allow", name: "ACME_TOKEN", purpose: "Read the issue.", botId: "nova", botName: "Nova" },
			async answer => {
				calls.push(answer);
			},
		);
		expect(host.querySelector(".gui-secret-title")?.textContent).toBe("允许使用这个密钥");
		expect(host.querySelector(".gui-secret-alreadysaved")?.textContent).toBe("已保存，可直接允许 Agent 使用。");
		expect(host.querySelector("[data-secret-allow-bot]")?.textContent).toBe("允许后 Nova 也可以使用它。");
		expect(host.querySelector("[data-secret-bot-row]") === null).toBe(true);
		expect(host.querySelector(".gui-seg") === null).toBe(true);
		expect(allowButtons(host)).toEqual(["替换值", "取消", "允许"]);
		await act(async () => button(host, "允许").click());
		await flush();
		expect(calls).toEqual([{ requestId: "r1", action: "allow" }]);
		expect("bots" in calls[0]!).toBe(false);
	});

	test("allow 有 botId 但无 botName 时不猜测说明文字；仍不显示 Bot 选择", async () => {
		const { host } = await renderCard({ kind: "allow", botId: "nova" });
		expect(host.querySelector("[data-secret-allow-bot]") === null).toBe(true);
		expect(host.querySelector("[data-secret-bot-row]") === null).toBe(true);
		expect(host.querySelector(".gui-secret-alreadysaved")?.textContent).toBe("已保存，可直接允许 Agent 使用。");
	});

	test("allow + login：标题、已保存说明、站点 monogram 与身份行走登录语境；机器人说明用登录措辞；无替换值按钮与 Bot 选择，允许不带 bots", async () => {
		const calls: SecretAnswer[] = [];
		const { host } = await renderCard(
			{
				kind: "allow",
				name: "IEEE_ACCOUNT",
				purpose: "Sign in to check the submission status.",
				site: "author.ieee.org",
				botId: "nova",
				botName: "Nova",
			},
			async answer => {
				calls.push(answer);
			},
		);
		expect(host.querySelector(".gui-secret-title")?.textContent).toBe("允许使用这个已保存的登录");
		expect(host.querySelector(".gui-secret-tile")?.classList.contains("gui-secret-tile--site")).toBe(true);
		expect(host.querySelector(".gui-secret-monogram")?.textContent).toBe("IE");
		expect(host.querySelector(".gui-secret-identity")?.textContent).toBe("author.ieee.org");
		expect(host.querySelector(".gui-secret-alreadysaved")?.textContent).toBe("已保存的登录，可直接允许 Agent 使用。");
		expect(host.querySelector("[data-secret-allow-bot]")?.textContent).toBe("允许后 Nova 也可以使用这个登录。");
		const note = host.querySelector(".gui-secret-private-note")?.textContent ?? "";
		expect(note).toContain("Agent 会自行填入登录页");
		expect(note).not.toContain("密钥值");
		expect(allowButtons(host)).toEqual(["取消", "允许"]);
		expect([...host.querySelectorAll("button")].some(item => item.textContent?.trim() === "替换值")).toBe(false);
		expect(host.querySelector("[data-secret-bot-row]") === null).toBe(true);
		expect(host.querySelector("input") === null).toBe(true);
		await act(async () => button(host, "允许").click());
		await flush();
		expect(calls).toEqual([{ requestId: "r1", action: "allow" }]);
		expect("bots" in calls[0]!).toBe(false);
	});

	test("allow → 替换值：不显示 Bot 选择也不带 bots/scope，显示「保存后 Nova 也能使用它。」；保存只回传 value；无 botId 时不显示该句", async () => {
		const calls: SecretAnswer[] = [];
		const { host } = await renderCard(
			{ kind: "allow", name: "ACME_TOKEN", purpose: "Read the issue.", botId: "nova", botName: "Nova" },
			async answer => {
				calls.push(answer);
			},
		);
		expect(host.querySelector("[data-secret-bot-row]") === null).toBe(true);
		await act(async () => button(host, "替换值").click());
		await flush();
		expect(host.querySelector(".gui-secret-title")?.textContent).toBe("替换已保存的密钥");
		expect(host.querySelector("[data-secret-bot-row]") === null).toBe(true);
		expect(host.querySelector(".gui-secret-scope") === null).toBe(true);
		expect(host.querySelector(".gui-secret-scope-row") === null).toBe(true);
		expect(host.querySelector("[data-secret-replace-bot]")?.textContent).toBe("保存后 Nova 也能使用它。");
		// Bot replace state: no scope wording in the lock line either.
		const replaceNote = host.querySelector(".gui-secret-private-note")?.textContent ?? "";
		expect(replaceNote).toBe("只改值，仍加密保存在本机。");
		expect(replaceNote).not.toContain("可用范围");
		await typeField(host, ".gui-secret-masked input", "replacement-value");
		await act(async () => button(host, "保存").click());
		await flush();
		expect(calls).toEqual([{ requestId: "r1", action: "save", value: "replacement-value" }]);
		expect("bots" in calls[0]!).toBe(false);
		expect("scope" in calls[0]!).toBe(false);

		const plain = await renderCard({ kind: "allow", name: "ACME_TOKEN", purpose: "Read the issue." });
		await act(async () => button(plain.host, "替换值").click());
		await flush();
		expect(plain.host.querySelector("[data-secret-replace-bot]") === null).toBe(true);
		// Workbench replace keeps the scope-unchanged wording.
		expect(plain.host.querySelector(".gui-secret-private-note")?.textContent).toBe(
			"只改值，可用范围不变；仍加密保存在本机。",
		);
	});
});

describe("SecretCard HTTP 注入说明与 providerHint", () => {
	test("HTTP 交付说明列出 origins 与 scheme（Bearer / Header 名 / Basic），不再出现 env/file 文案", async () => {
		const bearer = await renderCard({
			name: "HTTP_API",
			delivery: "http",
			http: { scheme: "bearer", origins: ["https://api.example.com", "https://admin.example.com"] },
		});
		expect(bearer.host.querySelector(".gui-secret-title")?.textContent).toBe("需要一个密钥");
		expect(bearer.host.querySelector(".gui-secret-identity")?.textContent).toBe(
			"https://api.example.com、https://admin.example.com",
		);
		const note = bearer.host.querySelector(".gui-secret-private-note")?.textContent ?? "";
		expect(note).toBe(
			"值只由这台电脑在请求 https://api.example.com、https://admin.example.com 时放进请求头（Bearer），Agent 看不到它。",
		);
		expect(bearer.host.textContent).not.toContain("$MUSEPI_SECRET_HTTP_API");
		expect(bearer.host.textContent).not.toContain("私密文件");
		expect(bearer.host.querySelectorAll(".gui-secret-card input").length).toBe(1);
		expect(bearer.host.querySelectorAll(".gui-btn-primary").length).toBe(1);

		const header = await renderCard({
			name: "HTTP_API",
			delivery: "http",
			http: { scheme: "header", header: "X-API-Key", origins: ["https://api.example.com"] },
		});
		expect(header.host.querySelector(".gui-secret-private-note")?.textContent).toContain("（X-API-Key）");

		const fallbackHeader = await renderCard({
			name: "HTTP_API",
			delivery: "http",
			http: { scheme: "header", origins: ["https://api.example.com"] },
		});
		expect(fallbackHeader.host.querySelector(".gui-secret-private-note")?.textContent).toContain("（自定义请求头）");

		const basic = await renderCard({
			name: "HTTP_API",
			delivery: "http",
			http: { scheme: "basic", username: "alice", origins: ["https://api.example.com"] },
		});
		expect(basic.host.querySelector(".gui-secret-private-note")?.textContent).toContain("（Basic · alice）");

		expect(secretHttpSchemeLabel({ scheme: "bearer", origins: ["https://a.example"] })).toBe("Bearer");
		expect(secretHttpSchemeLabel({ scheme: "header", header: "X-Key", origins: ["https://a.example"] })).toBe(
			"X-Key",
		);
		expect(secretHttpSchemeLabel({ scheme: "header", origins: ["https://a.example"] })).toBe("自定义请求头");
		expect(secretHttpSchemeLabel({ scheme: "basic", username: "alice", origins: ["https://a.example"] })).toBe(
			"Basic · alice",
		);
		expect(secretHttpSchemeLabel({ scheme: "basic", origins: ["https://a.example"] })).toBe("Basic");
	});

	test("旧数据 delivery:http 但缺少 http 配置时不崩：用通用 HTTP 说明，不出现 undefined/空括号/env 文案", async () => {
		const { host } = await renderCard({ name: "HTTP_OLD", delivery: "http" });
		expect(host.querySelector(".gui-secret-title")?.textContent).toBe("需要一个密钥");
		expect(host.querySelector(".gui-secret-identity")?.textContent).toBe("HTTP_OLD");
		const note = host.querySelector(".gui-secret-private-note")?.textContent ?? "";
		expect(note).toBe("值只由这台电脑在请求允许的站点时放进请求头，Agent 看不到它。");
		expect(note).not.toContain("undefined");
		expect(note).not.toContain("（）");
		expect(note).not.toContain("$MUSEPI_SECRET_HTTP_OLD");
		expect(host.querySelectorAll(".gui-btn-primary").length).toBe(1);
	});

	test("providerHint 以一行弱提示（data-secret-provider-hint）显示；无值不显示", async () => {
		const { host } = await renderCard({
			providerHint: "还没有保存的密钥。可在 设置 → 智能体 → 保险库 添加。",
		});
		const hint = host.querySelector("[data-secret-provider-hint]");
		expect(hint?.textContent).toBe("还没有保存的密钥。可在 设置 → 智能体 → 保险库 添加。");
		expect(hint?.classList.contains("gui-secret-alts-hint")).toBe(true);
		const without = await renderCard({});
		expect(without.host.querySelector("[data-secret-provider-hint]") === null).toBe(true);
	});
});
