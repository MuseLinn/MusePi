import "./happy-dom-shim"; // MUST be first: component module graphs define DOM-backed modules at evaluation time.
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { setLocale } from "@musepi/client-core";
import {
	type SecretAnswer,
	SecretCard,
	type SecretRequest,
	secretHelpUrl,
	secretHttpFromPayload,
	secretSiteHost,
	secretSiteMonogram,
} from "@musepi/client-core/src/components/SecretCard";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

// 密钥请求卡契约（W499）：值只用于一次 secret.answer，输入始终遮罩，
// 提交后不留在任何可读取的 DOM 文本里；已决收成一行紧凑状态条，取消即时清。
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

/** happy-dom does not always surface native input events to React's delegated
 *  listener; drive the wired onChange through React props with the native
 *  setter (the pattern capability-panel.test.tsx uses). */
async function typeInput(input: HTMLInputElement, value: string): Promise<HTMLInputElement> {
	const propsKey = Object.keys(input).find(key => key.startsWith("__reactProps$"));
	const props = (input as unknown as Record<string, { onChange?: (e: { target: Element }) => void }>)[propsKey!];
	if (!props?.onChange) throw new Error("input has no React onChange");
	Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set?.call(input, value);
	await act(async () => props.onChange!({ target: input }));
	await flush();
	return input;
}

async function typeSecret(host: HTMLElement, value: string): Promise<HTMLInputElement> {
	const input = host.querySelector<HTMLInputElement>("input");
	if (!input) throw new Error("secret input not rendered");
	return typeInput(input, value);
}

function button(host: HTMLElement, text: string): HTMLButtonElement {
	const found = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
		candidate => candidate.textContent?.trim() === text,
	);
	if (!found) throw new Error(`no button ${text}`);
	return found;
}

function isMasked(input: HTMLInputElement): boolean {
	return input.type === "password" && (input.getAttribute("style") ?? "").includes("-webkit-text-security: disc");
}

/** A rejected answer must reach the card as an Error carrying the daemon's
 *  message; the value itself is never part of the failure text. */
async function rejectWith(message: string): Promise<never> {
	throw new Error(message);
}

describe("SecretCard 头部与视觉层级", () => {
	test("头部是图标块 + 标题 + 第二行等宽身份码，关闭按钮在右上角", async () => {
		const { host } = await renderCard();
		const tile = host.querySelector(".gui-secret-tile");
		expect(tile !== null).toBe(true);
		expect(tile!.querySelector("svg") !== null).toBe(true);
		expect(host.querySelector(".gui-secret-title")?.textContent).toBe("需要一个密钥");
		const identity = host.querySelector(".gui-secret-identity");
		expect(identity?.textContent).toBe("$MUSEPI_SECRET_EXAMPLE_KEY");
		// The name no longer shares the title row: the title row carries only the title.
		expect(host.querySelector(".gui-secret-title")?.textContent?.includes("EXAMPLE_KEY")).toBe(false);
		const close = host.querySelector<HTMLButtonElement>(".gui-ask-card-x");
		expect(close?.getAttribute("aria-label")).toBe("取消");
	});

	test("purpose 以 13px 正文层级呈现，不再只是 11px 灰字", async () => {
		const { host } = await renderCard({ purpose: "Read the ticket that reported this failure." });
		const purpose = host.querySelector(".gui-secret-purpose");
		expect(purpose?.textContent).toBe("Read the ticket that reported this failure.");
		expect(host.querySelector(".gui-note") === null).toBe(true);
	});

	test("登录卡用站点 monogram 块 + 标题 + 主机身份行；monogram 由站点推导", async () => {
		const { host } = await renderCard({
			name: "IEEE_ACCOUNT",
			purpose: "Sign in to check the submission status.",
			kind: "login",
			site: "author.ieee.org",
		});
		expect(host.querySelector(".gui-secret-tile--site .gui-secret-monogram")?.textContent).toBe("IE");
		expect(host.querySelector(".gui-secret-title")?.textContent).toBe("需要登录");
		expect(host.querySelector(".gui-secret-identity")?.textContent).toBe("author.ieee.org");
		expect(secretSiteHost("https://www.Author.ieee.org/login?next=/")).toBe("author.ieee.org");
		expect(secretSiteMonogram("author.ieee.org")).toBe("IE");
		expect(secretSiteMonogram("github.com")).toBe("GI");
		expect(secretSiteMonogram("localhost:5173")).toBe("LO");
		expect(secretSiteMonogram("127.0.0.1")).toBe("12");
		expect(secretSiteMonogram("")).toBe("?");
	});

	test("登录页地址改动时身份行与 monogram 一起更新", async () => {
		const { host } = await renderCard({
			name: "IEEE_ACCOUNT",
			purpose: "Sign in.",
			kind: "login",
			site: "author.ieee.org",
		});
		const site = host.querySelectorAll<HTMLInputElement>("input")[0]!;
		await typeInput(site, "login.github.com");
		expect(host.querySelector(".gui-secret-identity")?.textContent).toBe("login.github.com");
		expect(host.querySelector(".gui-secret-monogram")?.textContent).toBe("GI");
	});
});

describe("SecretCard 遮罩与说明", () => {
	test("输入同时使用 password 字段与 -webkit-text-security: disc，并关闭自动填充", async () => {
		const { host } = await renderCard();
		const input = host.querySelector<HTMLInputElement>("input")!;
		expect(isMasked(input)).toBe(true);
		expect(input.type).toBe("password");
		expect(input.getAttribute("style")).toContain("-webkit-text-security: disc");
		expect(input.getAttribute("autocomplete")).toBe("off");
		expect(input.hasAttribute("data-1p-ignore")).toBe(true);
		expect(input.getAttribute("data-lpignore")).toBe("true");
		expect(input.getAttribute("data-bwignore")).toBe("true");
	});

	test("底部锁说明带上环境变量名；范围由共享 Segmented 表达，不再手写两枚按钮", async () => {
		const { host } = await renderCard();
		expect(host.textContent).toContain("$MUSEPI_SECRET_EXAMPLE_KEY");
		expect(host.textContent).toContain("Agent 看不到这个值");
		expect(host.textContent).toContain("Deploy to staging");
		// One lock-note line carries the delivery fact; the short-value complaint
		// folds into the same line only while the value is too short.
		expect(host.querySelectorAll(".gui-secret-private-note").length).toBe(1);
		expect(host.querySelectorAll(".gui-secret-private-note .gui-error").length).toBe(0);
		// The scope pick is the shared Segmented control (role=radiogroup with
		// .gui-seg items), not two hand-rolled .gui-btn radios.
		const scope = host.querySelector(".gui-secret-scope");
		expect(scope?.querySelector('[role="radiogroup"]') !== null).toBe(true);
		expect(scope?.querySelectorAll(".gui-seg-item").length).toBe(2);
		expect(scope?.querySelectorAll(".gui-btn").length).toBe(0);
		expect(host.textContent).toContain("仅本工作区");
		expect(host.textContent).toContain("所有会话");
		// One primary action per state: Cancel is quiet, Save is the only primary.
		expect(host.querySelectorAll(".gui-btn-primary").length).toBe(1);
		expect(host.querySelectorAll(".gui-secret-inputactions .gui-btn").length).toBe(2);
	});

	test("文件交付使用文件说明；替代项带一句可复用说明", async () => {
		const { host } = await renderCard({
			name: "DEPLOY_KEY",
			purpose: "Sign the release.",
			delivery: "file",
			alternatives: [{ name: "DEPLOY_KEY_OLD", purpose: "older key", site: undefined }],
		});
		expect(host.textContent).toContain("私密文件路径");
		const alts = host.querySelector(".gui-secret-alts");
		expect(alts?.querySelectorAll(".gui-secret-alt-chip").length).toBe(1);
		expect(alts?.querySelector(".gui-secret-alts-hint")?.textContent).toBe(
			"选中后，Agent 之后可以直接使用你选的那个。",
		);
	});
});

describe("SecretCard 提交与已决态", () => {
	test("保存后值不回显：整卡收成一行紧凑状态条（图标 + 已保存 · 名称 + 关闭）", async () => {
		const calls: SecretAnswer[] = [];
		const { host } = await renderCard({}, async answer => {
			calls.push(answer);
		});
		const secret = "s3cret-value-xyz";
		await typeSecret(host, secret);
		await act(async () => button(host, "保存").click());
		await flush();
		expect(calls).toEqual([{ requestId: "r1", action: "save", value: secret, scope: "all" }]);
		expect(host.querySelector("input") === null).toBe(true);
		const bar = host.querySelector(".gui-secret-card--settled");
		expect(bar !== null).toBe(true);
		expect(bar?.getAttribute("role")).toBe("status");
		expect(bar?.getAttribute("aria-live")).toBe("polite");
		expect(bar?.querySelector(".gui-secret-settled-icon") !== null).toBe(true);
		expect(bar?.querySelector(".gui-secret-settled-text")?.textContent).toBe("已保存 · EXAMPLE_KEY");
		// The full form is gone; the bar is compact and one row.
		expect(host.querySelector(".gui-secret-purpose") === null).toBe(true);
		expect(host.querySelector(".gui-secret-inputrow") === null).toBe(true);
		// Without onOpenVault there is no Vault link; the close X is the only control.
		expect(host.querySelector(".gui-secret-settled-link") === null).toBe(true);
		expect(bar?.querySelector(".gui-secret-settled-close") !== null).toBe(true);
		expect(host.innerHTML).not.toContain(secret);
	});

	test("成功状态条带「在保险库中查看」与关闭：分别调用 onOpenVault / onSettled", async () => {
		let opened = 0;
		const settled: string[] = [];
		const { host } = await renderCard({}, async () => {}, {
			onOpenVault: () => {
				opened += 1;
			},
			onSettled: id => settled.push(id),
		});
		await typeSecret(host, "s3cret-value-xyz");
		await act(async () => button(host, "保存").click());
		await flush();
		const link = host.querySelector<HTMLButtonElement>(".gui-secret-settled-link");
		expect(link?.textContent).toBe("在保险库中查看");
		await act(async () => link!.click());
		expect(opened).toBe(1);
		const close = host.querySelector<HTMLButtonElement>(".gui-secret-settled-close");
		expect(close?.getAttribute("aria-label")).toBe("关闭");
		await act(async () => close!.click());
		expect(settled).toEqual(["r1"]);
	});

	test("取消路径不带值：即时清空，不留下状态条，并通知宿主收卡", async () => {
		const calls: SecretAnswer[] = [];
		const settled: string[] = [];
		const { host } = await renderCard(
			{},
			async answer => {
				calls.push(answer);
			},
			{ onSettled: id => settled.push(id) },
		);
		await typeSecret(host, "s3cret-value-xyz");
		await act(async () => button(host, "取消").click());
		await flush();
		expect(calls).toEqual([{ requestId: "r1", action: "cancel" }]);
		expect(host.querySelector("input") === null).toBe(true);
		expect(host.querySelector(".gui-secret-card") === null).toBe(true);
		expect(settled).toEqual(["r1"]);
	});

	test("allow 形态没有输入框，只回传 allow；成功收成已允许状态条", async () => {
		const calls: SecretAnswer[] = [];
		const { host } = await renderCard({ kind: "allow" }, async answer => {
			calls.push(answer);
		});
		expect(host.querySelector("input") === null).toBe(true);
		expect(host.querySelector(".gui-secret-alreadysaved")?.textContent).toBe("已保存，可直接允许 Agent 使用。");
		await act(async () => button(host, "允许").click());
		await flush();
		expect(calls).toEqual([{ requestId: "r1", action: "allow" }]);
		expect(host.querySelector(".gui-secret-settled-text")?.textContent).toBe("已允许 · EXAMPLE_KEY");
	});

	test("选择仅本工作区时把 scope 一起提交（共享 Segmented 的点击）", async () => {
		const calls: SecretAnswer[] = [];
		const { host } = await renderCard({}, async answer => {
			calls.push(answer);
		});
		const secret = "s3cret-value-xyz";
		await typeSecret(host, secret);
		await act(async () => button(host, "仅本工作区").click());
		await flush();
		expect(button(host, "仅本工作区").getAttribute("aria-checked")).toBe("true");
		await act(async () => button(host, "保存").click());
		await flush();
		expect(calls).toEqual([{ requestId: "r1", action: "save", value: secret, scope: "workspace" }]);
	});

	test("替换已保存的值时边界不变：标题改为替换、不带 scope、不出现范围选择", async () => {
		const calls: SecretAnswer[] = [];
		const { host } = await renderCard({ kind: "allow" }, async answer => {
			calls.push(answer);
		});
		await act(async () => button(host, "替换值").click());
		await flush();
		expect(host.querySelector(".gui-secret-title")?.textContent).toBe("替换已保存的密钥");
		expect(host.querySelector(".gui-secret-identity")?.textContent).toBe("$MUSEPI_SECRET_EXAMPLE_KEY");
		// Replacing touches the value only: no scope pick appears, so no scope is
		// sent and the entry keeps the grant it already had.
		expect(host.querySelector(".gui-secret-scope") === null).toBe(true);
		expect(host.querySelector(".gui-seg") === null).toBe(true);
		const secret = "replacement-value";
		await typeSecret(host, secret);
		await act(async () => button(host, "保存").click());
		await flush();
		expect(calls).toEqual([{ requestId: "r1", action: "save", value: secret }]);
	});

	test("保存中显示明确态：按钮禁用并显示保存中", async () => {
		let release!: () => void;
		const pending = new Promise<void>(resolve => {
			release = resolve;
		});
		const { host } = await renderCard({}, () => pending);
		await typeSecret(host, "s3cret-value-xyz");
		await act(async () => button(host, "保存").click());
		await flush();
		expect(button(host, "保存中…").disabled).toBe(true);
		expect(host.querySelector("input")?.hasAttribute("disabled")).toBe(true);
		expect(host.querySelector<HTMLInputElement>(".gui-secret-scope .gui-seg-item")?.disabled).toBe(true);
		await act(async () => {
			release();
			await pending;
		});
		await flush();
		expect(host.querySelector(".gui-secret-settled-text")?.textContent).toBe("已保存 · EXAMPLE_KEY");
	});
});

describe("SecretCard 校验与错误", () => {
	test("长度不足：保存禁用，最短长度并入底部锁说明，不发请求", async () => {
		const calls: SecretAnswer[] = [];
		const { host } = await renderCard({}, async answer => {
			calls.push(answer);
		});
		await typeSecret(host, "abc");
		expect(button(host, "保存").disabled).toBe(true);
		expect(host.querySelectorAll(".gui-secret-private-note").length).toBe(1);
		expect(host.querySelector(".gui-secret-private-note .gui-error")?.textContent).toContain("至少 4 个字符");
		expect(calls).toHaveLength(0);
	});

	test("daemon 错误原样显示（role=alert），输入保持遮罩可重试", async () => {
		const secret = "s3cret-value-xyz";
		const message = "Secret value must be at least 4 characters";
		const { host } = await renderCard({}, () => rejectWith(message));
		await typeSecret(host, secret);
		await act(async () => button(host, "保存").click());
		await flush();
		expect(host.querySelector('[role="alert"]')?.textContent).toContain(message);
		// The full card stays; it does not collapse into a status bar on failure.
		expect(host.querySelector(".gui-secret-card--settled") === null).toBe(true);
		const input = host.querySelector<HTMLInputElement>("input");
		expect(input !== null).toBe(true);
		expect(isMasked(input!)).toBe(true);
		expect(input!.value).toBe(secret);
		// 值只存在于输入框属性里，不进入任何文本节点。
		expect(host.textContent).not.toContain(secret);
	});

	test("点替代项失败后错误可见且 chips 回来，可改选其他项或重试", async () => {
		const calls: SecretAnswer[] = [];
		let fail = true;
		const { host } = await renderCard(
			{
				kind: "allow",
				alternatives: [
					{ name: "OLD_KEY", purpose: "old" },
					{ name: "OTHER_KEY", purpose: "other" },
				],
			},
			async answer => {
				calls.push(answer);
				if (fail) throw new Error("nope");
			},
		);
		const chip = host.querySelector<HTMLButtonElement>(".gui-secret-alt-chip");
		expect(chip?.textContent).toContain("OLD_KEY");
		await act(async () => chip!.click());
		await flush();
		expect(calls).toEqual([{ requestId: "r1", action: "allow", picked: "OLD_KEY" }]);
		expect(host.querySelector('[role="alert"]')?.textContent).toContain("nope");
		expect(host.querySelectorAll(".gui-secret-alt-chip").length).toBe(2);
		fail = false;
		await act(async () => host.querySelectorAll<HTMLButtonElement>(".gui-secret-alt-chip")[1]!.click());
		await flush();
		expect(calls[1]).toEqual({ requestId: "r1", action: "allow", picked: "OTHER_KEY" });
		expect(host.querySelector(".gui-secret-settled-text")?.textContent).toBe("已允许 · EXAMPLE_KEY");
	});
});

describe("SecretCard 登录表单", () => {
	const loginRequest: Partial<SecretRequest> = {
		name: "IEEE_ACCOUNT",
		purpose: "Sign in to check the submission status.",
		kind: "login",
		site: "author.ieee.org",
	};

	test("分组表单：站点 + 共享 Checkbox（仅限确切地址）+ 用户名 + 密码 + 可选两步验证；scope 用 Segmented", async () => {
		const { host } = await renderCard(loginRequest);
		expect(host.querySelectorAll(".gui-secret-field").length).toBe(4);
		expect(host.querySelectorAll("input").length).toBe(4);
		// The exact-host opt-out is the shared Checkbox control, not a native input.
		const checkbox = host.querySelector<HTMLButtonElement>('.gui-secret-exact [role="checkbox"]');
		expect(checkbox !== null).toBe(true);
		expect(checkbox?.getAttribute("aria-checked")).toBe("false");
		expect(checkbox?.textContent).toContain("仅限这个确切地址");
		expect(host.querySelectorAll('.gui-secret-exact input[type="checkbox"]').length).toBe(0);
		// One quiet hint remains (2FA); the old site hint paragraph is gone.
		expect(host.querySelectorAll(".gui-secret-field-hint").length).toBe(1);
		expect(host.querySelectorAll(".gui-secret-private-note").length).toBe(1);
		expect(host.querySelector(".gui-secret-scope .gui-seg") !== null).toBe(true);
		// Only one primary button and it says "保存登录".
		expect(host.querySelectorAll(".gui-btn-primary").length).toBe(1);
		expect(button(host, "保存登录").disabled).toBe(true);
	});

	test("保存登录回传站点 / 用户名 / 密码 / TOTP，勾选仅限确切地址时带 exactHost", async () => {
		const calls: SecretAnswer[] = [];
		const { host } = await renderCard(loginRequest, async answer => {
			calls.push(answer);
		});
		const inputs = [...host.querySelectorAll<HTMLInputElement>("input")];
		await typeInput(inputs[1]!, "linm@example.com");
		await typeInput(inputs[2]!, "p@ssword-value");
		await typeInput(inputs[3]!, "JBSWY3DPEHPK3PXP");
		await act(async () => host.querySelector<HTMLButtonElement>('.gui-secret-exact [role="checkbox"]')!.click());
		await flush();
		expect(host.querySelector('.gui-secret-exact [role="checkbox"]')?.getAttribute("aria-checked")).toBe("true");
		await act(async () => button(host, "仅本工作区").click());
		await flush();
		await act(async () => button(host, "保存登录").click());
		await flush();
		expect(calls).toEqual([
			{
				requestId: "r1",
				action: "save",
				value: "p@ssword-value",
				scope: "workspace",
				login: {
					site: "author.ieee.org",
					username: "linm@example.com",
					exactHost: true,
					hosts: ["author.ieee.org"],
					totp: "JBSWY3DPEHPK3PXP",
				},
			},
		]);
		expect(host.querySelector(".gui-secret-settled-text")?.textContent).toBe("已保存 · IEEE_ACCOUNT");
		expect(host.querySelector(".gui-secret-card input") === null).toBe(true);
	});
});

describe("SecretCard 去哪里获取（helpUrl）", () => {
	test("fill 与 login 卡底部渲染低调外链；无值或非 http(s) 不显示", async () => {
		const withHelp = await renderCard({ helpUrl: "https://example.com/docs/key" });
		const link = withHelp.host.querySelector<HTMLAnchorElement>(".gui-secret-help");
		expect(link?.textContent).toContain("去哪里获取？");
		expect(link?.getAttribute("href")).toBe("https://example.com/docs/key");
		expect(link?.getAttribute("target")).toBe("_blank");
		expect(link?.getAttribute("rel")).toBe("noopener noreferrer");

		const without = await renderCard({});
		expect(without.host.querySelector(".gui-secret-help") === null).toBe(true);

		const bad = await renderCard({ helpUrl: "javascript:alert(1)" });
		expect(bad.host.querySelector(".gui-secret-help") === null).toBe(true);
		expect(secretHelpUrl("javascript:alert(1)")).toBe(undefined);
		expect(secretHelpUrl("data:text/html,hi")).toBe(undefined);
		expect(secretHelpUrl("not a url")).toBe(undefined);
		expect(secretHelpUrl("https://example.com/help")).toBe("https://example.com/help");

		const login = await renderCard({
			name: "IEEE_ACCOUNT",
			purpose: "Sign in.",
			kind: "login",
			site: "author.ieee.org",
			helpUrl: "https://example.com/login-help",
		});
		const loginLink = login.host.querySelector<HTMLAnchorElement>(".gui-secret-help");
		expect(loginLink?.textContent).toContain("去哪里获取？");
		expect(loginLink?.getAttribute("rel")).toBe("noopener noreferrer");
	});

	test("allow 卡不渲染帮助外链（仅 fill / login / replace 是填写卡）", async () => {
		const { host } = await renderCard({ kind: "allow", helpUrl: "https://example.com/help" });
		expect(host.querySelector(".gui-secret-help") === null).toBe(true);
		await act(async () => button(host, "替换值").click());
		await flush();
		expect(host.querySelector(".gui-secret-help") !== null).toBe(true);
	});
});

describe("SecretCard HTTP 注入（W503）", () => {
	test("fill 卡以 origins 为身份行，底部说明本机只在允许站点请求时加头、Agent 看不到值", async () => {
		const { host } = await renderCard({
			name: "HTTP_API",
			delivery: "http",
			http: { scheme: "bearer", origins: ["https://api.example.com", "https://admin.example.com"] },
		});
		expect(host.querySelector(".gui-secret-title")?.textContent).toBe("需要一个密钥");
		expect(host.querySelector(".gui-secret-identity")?.textContent).toBe(
			"https://api.example.com、https://admin.example.com",
		);
		const note = host.querySelector(".gui-secret-private-note")?.textContent ?? "";
		expect(note).toContain(
			"值只由这台电脑在请求 https://api.example.com、https://admin.example.com 时放进请求头（Bearer）",
		);
		expect(note).toContain("Agent 看不到它");
		expect(host.textContent).not.toContain("$MUSEPI_SECRET_HTTP_API");
		// Minimal change: still the same fill body and one masked input/primary action.
		expect(host.querySelectorAll(".gui-secret-card input").length).toBe(1);
		expect(host.querySelectorAll(".gui-btn-primary").length).toBe(1);
	});

	test("secretHttpFromPayload accepts only well-formed non-secret HTTP metadata", () => {
		expect(
			secretHttpFromPayload({
				scheme: "header",
				header: "X-API-Key",
				origins: ["https://api.example.com"],
			}),
		).toEqual({ scheme: "header", header: "X-API-Key", origins: ["https://api.example.com"] });
		expect(secretHttpFromPayload({ scheme: "bearer", origins: ["https://api.example.com"] })).toEqual({
			scheme: "bearer",
			origins: ["https://api.example.com"],
		});
		expect(secretHttpFromPayload(null)).toBeUndefined();
		expect(secretHttpFromPayload({ scheme: "digest", origins: ["https://api.example.com"] })).toBeUndefined();
		expect(secretHttpFromPayload({ scheme: "bearer", origins: [] })).toBeUndefined();
		expect(secretHttpFromPayload({ scheme: "bearer", origins: [123] })).toBeUndefined();
	});
});
