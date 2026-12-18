import "./happy-dom-shim"; // MUST be first: installs the DOM globals.
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { setLocale } from "@musepi/client-core";
import { PromptProvider } from "@musepi/client-core/src/lib/prompt-dialog";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { RpcClient } from "../src/lib/rpc";
import { resolveActiveSection } from "../src/lib/settings-nav";
import { navGroups } from "../src/plugins/settings-shell/SettingsNav";
import SecretsSettingsPage from "../src/plugins/ui-secrets/page";
import { setFieldValue } from "./input-driver";

setLocale("zh-CN");
afterAll(() => {
	setLocale("en-US");
});

class FakeRpc {
	requests: { method: string; params: unknown }[] = [];
	responses = new Map<string, unknown>();
	failures = new Map<string, Error>();

	request<T>(method: string, params?: unknown): Promise<T> {
		this.requests.push({ method, params: params ?? {} });
		const failure = this.failures.get(method);
		if (failure) return Promise.reject(failure);
		return Promise.resolve(this.responses.get(method) as T);
	}

	calls(method: string): unknown[] {
		return this.requests.filter(request => request.method === method).map(request => request.params);
	}
}

let root: Root | null = null;
let host: HTMLDivElement | null = null;

afterEach(async () => {
	if (root) await act(async () => root?.unmount());
	root = null;
	host?.remove();
	host = null;
	document.body.innerHTML = "";
});

async function flush(): Promise<void> {
	await act(async () => {
		await new Promise(resolve => setTimeout(resolve, 0));
	});
}

/** Drain updates scheduled by a dialog exit or request continuation. */
async function settle(): Promise<void> {
	await act(async () => {
		await Bun.sleep(30);
	});
}

/** Poll a UI/request condition in short act ticks so every state update that
 *  the condition depends on stays inside act(). */
async function waitFor(check: () => boolean, label: string): Promise<void> {
	for (let attempt = 0; attempt < 100; attempt++) {
		if (check()) {
			await settle();
			return;
		}
		await act(async () => {
			await Bun.sleep(10);
		});
	}
	throw new Error(`timed out waiting for ${label}`);
}

async function mountRpc(rpc: RpcClient | null): Promise<HTMLDivElement> {
	const element = document.createElement("div");
	document.body.appendChild(element);
	root = createRoot(element);
	await act(async () => {
		root?.render(createElement(PromptProvider, null, createElement(SecretsSettingsPage, { rpc })));
	});
	await flush();
	host = element;
	return element;
}

async function mount(fake: FakeRpc): Promise<HTMLDivElement> {
	return mountRpc(fake as unknown as RpcClient);
}

function setInput(input: HTMLInputElement, value: string): void {
	setFieldValue(input, value);
}

function secretEntry(overrides: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		name: "GITHUB_TOKEN",
		purpose: "拉取私有仓库",
		scope: "all",
		createdAt: 1,
		updatedAt: 1,
		...overrides,
	};
}

function buttonByText(scope: HTMLElement, text: string): HTMLButtonElement {
	const button = [...scope.querySelectorAll("button")].find(candidate => (candidate.textContent ?? "").includes(text));
	if (!button) throw new Error(`button "${text}" did not render`);
	return button;
}

async function openDeleteConfirm(scope: HTMLElement, name: string): Promise<void> {
	const row = scope.querySelector<HTMLElement>(`[data-secret-name="${name}"]`);
	const button = row?.querySelector<HTMLButtonElement>('[data-secret-action="delete"]');
	if (!button) throw new Error("delete button did not render");
	await act(async () => button.click());
	await act(async () => Bun.sleep(90));
}

describe("设置页密钥", () => {
	test("导航在插件认领后出现保险库页，并可按 section id 解析", () => {
		// The page body ships with the secrets plugin only, so the row follows
		// the contribution: claimed → present, absent → no row (never a blank page).
		const unclaimed = navGroups([]).flatMap(group => group.items);
		expect(unclaimed.some(item => item.id === "secrets")).toBe(false);

		const items = navGroups([{ id: "secrets", label: "保险库" }]).flatMap(group => group.items);
		const row = items.find(item => item.id === "secrets");
		expect(row?.label).toBe("保险库");
		expect(resolveActiveSection("secrets", new Set(items.map(item => item.id)))).toBe("secrets");
	});

	test("空态：保护状态即标题，连接器是副行事实，空态解释请求卡片，计数与添加动作并列", async () => {
		const fake = new FakeRpc();
		fake.responses.set("secret.status", {
			mode: "encrypted",
			count: 0,
			protectedBy: "key-file",
			connectors: { protectedBy: "key-file", locked: false },
		});
		fake.responses.set("secret.list", { entries: [], count: 0 });

		const scope = await mount(fake);

		// 状态本身就是标题：页面说的是「现在由什么保护主密钥」，不是一张并列三行的说明卡。
		expect(scope.textContent).toContain("本机密钥文件");
		expect(scope.textContent).toContain("保险库、连接器凭据与 MCP 登录共用本机一个密钥文件");
		expect(scope.textContent).not.toContain("连接器凭据使用独立的本机密钥文件");
		// 「静态加密」是恒为真的性质，不再冒充一个可选状态。
		expect(scope.textContent).not.toContain("静态加密");
		expect(buttonByText(scope, "用口令保护").type).toBe("button");
		// 空态不是一句灰字：标题 + 说明请求卡片怎么来。
		expect(scope.textContent).toContain("还没有保存任何内容。");
		expect(scope.textContent).toContain("Agent 索取密钥时会在这里出现");
		// 列头是「已保存 · N」并带一个添加动作。
		expect(scope.textContent).toContain("已保存 · 0");
		expect(buttonByText(scope, "添加密钥").type).toBe("button");
		// 存储事实收在页脚一句话里。
		expect(scope.textContent).toContain("值在本机加密保存");
		expect(fake.calls("secret.status")).toEqual([{}]);
		expect(fake.calls("secret.list")).toEqual([{}]);
		// 行内要说出哪些 MCP server 获了授权，所以授权表也是本页自己的读取。
		expect(fake.calls("secret.mcpGrants")).toEqual([{}]);
	});

	test("后台未连接时不把「未读取」当成空列表", async () => {
		const scope = await mountRpc(null);

		expect(scope.textContent).toContain("后台服务未连接");
		expect(scope.textContent).not.toContain("还没有保存任何内容");
		expect(scope.textContent).not.toContain("已保存 · 0");
		// 存储事实与后台可用性无关，离线时仍然显示。
		expect(scope.textContent).toContain("值在本机加密保存");
	});

	test("list 失败时隐藏数量与空态，只保留读取失败回退", async () => {
		const fake = new FakeRpc();
		fake.responses.set("secret.status", { mode: "encrypted", count: 3 });
		fake.failures.set("secret.list", new Error("list unavailable"));

		const scope = await mount(fake);

		expect(scope.textContent).toContain("无法加载密钥列表：list unavailable");
		expect(scope.textContent).not.toContain("还没有保存任何内容");
		expect(scope.textContent).not.toContain("已保存 · 0");
		expect(scope.textContent).not.toContain("已保存 · 3");
		expect(scope.textContent).toContain("值在本机加密保存");
	});

	test("列表显示名字、用途、scope 和最后使用时间，且永不渲染值", async () => {
		const fake = new FakeRpc();
		fake.responses.set("secret.status", { mode: "encrypted", count: 2 });
		fake.responses.set("secret.list", {
			entries: [
				// A value in the payload would be a daemon contract violation;
				// the page must still never put it in the DOM.
				secretEntry({ lastUsedAt: Date.now() - 5 * 60_000, value: "sk-live-LEAKED" }),
				secretEntry({ name: "STRIPE_KEY", purpose: "", createdAt: 1, updatedAt: 1 }),
			],
			count: 2,
		});

		const scope = await mount(fake);

		expect(scope.textContent).toContain("GITHUB_TOKEN");
		expect(scope.textContent).toContain("拉取私有仓库");
		expect(scope.textContent).toContain("最后使用");
		expect(scope.textContent).toContain("STRIPE_KEY");
		expect(scope.textContent).toContain("已保存 · 2");
		expect(scope.textContent).not.toContain("sk-live-LEAKED");
		// 默认值不复述：「所有会话」是常态，不占行内元信息。
		expect(scope.textContent).not.toContain("所有会话");
		// 行不再靠悬停才出现动作：替换与删除始终在 DOM 里可点。
		const row = scope.querySelector<HTMLElement>('[data-secret-name="GITHUB_TOKEN"]');
		expect(row?.querySelector('[data-secret-action="delete"]') !== null).toBe(true);

		// Replace opens a masked field with no stored value echoed back.
		const replace = row?.querySelector<HTMLButtonElement>('[data-secret-action="replace"]');
		await act(async () => replace?.click());
		const valueInput = scope.querySelector<HTMLInputElement>('[data-secret-field="value"]');
		expect(valueInput?.type).toBe("password");
		expect(valueInput?.value).toBe("");
		expect(valueInput?.getAttribute("autocomplete")).toBe("new-password");
	});

	test("删除先二次确认：取消不发请求，确认后调用 secret.delete", async () => {
		const fake = new FakeRpc();
		fake.responses.set("secret.status", { mode: "encrypted", count: 1 });
		fake.responses.set("secret.list", { entries: [secretEntry()], count: 1 });

		const scope = await mount(fake);

		await openDeleteConfirm(scope, "GITHUB_TOKEN");
		const dialog = document.querySelector<HTMLElement>(".gui-dialog--confirm");
		expect(dialog?.textContent).toContain("删除密钥 GITHUB_TOKEN？");
		await act(async () => dialog?.querySelector<HTMLElement>(".gui-btn:not(.gui-btn-primary)")?.click());
		await waitFor(() => document.querySelector(".gui-dialog--confirm") === null, "cancel to close");
		expect(fake.calls("secret.delete")).toEqual([]);

		await openDeleteConfirm(scope, "GITHUB_TOKEN");
		const confirm = document.querySelector<HTMLElement>(".gui-dialog--confirm .gui-btn-primary");
		await act(async () => confirm?.click());
		await waitFor(() => fake.calls("secret.delete").length === 1, "secret.delete");
		expect(fake.calls("secret.delete")).toEqual([{ name: "GITHUB_TOKEN" }]);
		expect(scope.querySelector('[data-secret-name="GITHUB_TOKEN"]') === null).toBe(true);
	});

	test("状态模型：表单打开时独占正文，不与行列表或空态并存", async () => {
		// 已存 + 打开表单：只有表单，列表行和空态都不渲染。
		const withRows = new FakeRpc();
		withRows.responses.set("secret.status", { mode: "encrypted", count: 2 });
		withRows.responses.set("secret.list", {
			entries: [secretEntry(), secretEntry({ name: "STRIPE_KEY" })],
			count: 2,
		});
		const storedScope = await mount(withRows);
		expect(storedScope.querySelectorAll("[data-secret-name]")).toHaveLength(2);

		await act(async () => buttonByText(storedScope, "添加密钥").click());
		expect(storedScope.querySelector("form[data-secret-form]") !== null).toBe(true);
		expect(storedScope.querySelectorAll("[data-secret-name]")).toHaveLength(0);
		// 计数行仍可见（列表事实），但添加动作在表单打开时禁用，避免叠出第二个表单。
		expect(storedScope.textContent).toContain("已保存 · 2");
		expect(buttonByText(storedScope, "添加密钥").disabled).toBe(true);

		// 空库 + 打开表单：只有表单，不再出现「还没有密钥」。
		const empty = new FakeRpc();
		empty.responses.set("secret.status", { mode: "encrypted", count: 0 });
		empty.responses.set("secret.list", { entries: [], count: 0 });
		const emptyScope = await mount(empty);
		expect(emptyScope.textContent).toContain("还没有保存任何内容。");

		await act(async () => buttonByText(emptyScope, "添加密钥").click());
		expect(emptyScope.querySelector("form[data-secret-form]") !== null).toBe(true);
		expect(emptyScope.textContent).not.toContain("还没有保存任何内容。");
		expect(emptyScope.querySelector(".gui-secret-empty") === null).toBe(true);
		// 关闭表单后回到空态，两种正文不会同时存在。
		await act(async () => buttonByText(emptyScope, "取消").click());
		expect(emptyScope.querySelector("form[data-secret-form]") === null).toBe(true);
		expect(emptyScope.textContent).toContain("还没有保存任何内容。");
	});

	test("表单字段行消费共享的 gui-settings-field 原语，交付方式是真的控件而不是一行说明", async () => {
		const fake = new FakeRpc();
		fake.responses.set("secret.status", { mode: "encrypted", count: 0 });
		fake.responses.set("secret.list", { entries: [], count: 0 });

		const scope = await mount(fake);
		await act(async () => buttonByText(scope, "添加密钥").click());

		// 每一行都是共享原语；输入与交付方式有控件，范围只陈述当前事实。
		// 名称、值、用途，再加上范围（只读）与交付方式（Segmented）：五行各一件事。
		const fields = [...scope.querySelectorAll(".gui-secret-form .gui-settings-field")];
		expect(fields.length).toBe(5);
		for (const field of fields) {
			expect(field.querySelector(".gui-settings-field-label") !== null).toBe(true);
		}
		expect(fields.filter(field => field.querySelector(".gui-settings-field-control") !== null).length).toBe(4);
		// 前 3 行是真输入框；范围是只读事实，交付方式是分段控件。
		expect(scope.querySelectorAll(".gui-secret-form .gui-settings-field-control input").length).toBe(3);
		const scopeField = fields.find(field => field.textContent?.includes("所有会话"));
		expect(scopeField?.querySelector("input, button, [role='radiogroup']") === null).toBe(true);
		// 交付方式此前只是一行不可编辑的文字，而 daemon 一直支持这个参数。
		const delivery = scope.querySelector('.gui-secret-form [role="radiogroup"]');
		expect(delivery?.querySelectorAll('[role="radio"]').length).toBe(4);
		expect(delivery?.textContent).toContain("本地代理");
		// 页面私有的那套字段类不得再出现（否则就是第二份近似语法）。
		expect(scope.querySelector(".gui-secret-field") === null).toBe(true);
		expect(scope.querySelector(".gui-secret-field-label") === null).toBe(true);
	});

	test("选「文件」后提交带着 delivery: file，替换时保留原交付方式", async () => {
		const fake = new FakeRpc();
		fake.responses.set("secret.status", { mode: "encrypted", count: 1 });
		fake.responses.set("secret.list", {
			entries: [secretEntry({ delivery: "file" })],
			count: 1,
		});
		fake.responses.set("secret.set", { entry: secretEntry({ delivery: "file" }) });

		const scope = await mount(fake);

		// 替换窗口打开时，分段控件必须落在已存的交付方式上，而不是默认 env。
		const row = scope.querySelector<HTMLElement>('[data-secret-name="GITHUB_TOKEN"]')!;
		await act(async () => row.querySelector<HTMLButtonElement>('[data-secret-action="replace"]')?.click());
		const delivery = scope.querySelector<HTMLElement>('.gui-secret-form [role="radiogroup"]')!;
		const fileRadio = [...delivery.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(button =>
			(button.textContent ?? "").includes("文件"),
		)!;
		expect(fileRadio.getAttribute("aria-checked")).toBe("true");
		// 说明句跟着选择走，说的是这一种交付方式怎么到达 Agent。
		expect(scope.textContent).toContain("写成仅本人可读的文件");

		setInput(scope.querySelector<HTMLInputElement>('[data-secret-field="value"]')!, "ghp_new_value_123");
		await act(async () => scope.querySelector<HTMLFormElement>("form")?.requestSubmit());
		await waitFor(() => fake.calls("secret.set").length === 1, "secret.set");
		// 交付方式随替换一起送回去：省略它会把一个文件型条目悄悄改成环境变量。
		expect(fake.calls("secret.set")).toEqual([
			{ name: "GITHUB_TOKEN", value: "ghp_new_value_123", delivery: "file" },
		]);
	});

	test("行内说出哪些 MCP server 获了授权，没授权就说没有这一行", async () => {
		const fake = new FakeRpc();
		fake.responses.set("secret.status", { mode: "encrypted", count: 2 });
		fake.responses.set("secret.list", {
			entries: [secretEntry(), secretEntry({ name: "STRIPE_KEY", purpose: "" })],
			count: 2,
		});
		fake.responses.set("secret.mcpGrants", {
			servers: [
				{ server: "github", target: "url:https://mcp.github.example/api", keys: ["GITHUB_TOKEN"] },
				{ server: "local", target: "stdio:node", keys: ["GITHUB_TOKEN", "OTHER_TOKEN"] },
			],
		});

		const scope = await mount(fake);

		const granted = scope.querySelector<HTMLElement>('[data-secret-name="GITHUB_TOKEN"] .gui-secret-row-grants');
		expect(granted?.textContent).toContain("MCP 授权");
		expect(granted?.textContent).toContain("github");
		expect(granted?.textContent).toContain("local");
		// 只有真正被授权的条目才有这一行：授权表里没提到的名字不能凭空长出来。
		expect(scope.querySelector('[data-secret-name="STRIPE_KEY"] .gui-secret-row-grants') === null).toBe(true);
	});

	test("授权表读取失败时不谎称「没有服务器可读」", async () => {
		const fake = new FakeRpc();
		fake.responses.set("secret.status", { mode: "encrypted", count: 1 });
		fake.responses.set("secret.list", { entries: [secretEntry()], count: 1 });
		fake.failures.set("secret.mcpGrants", new Error("grants unavailable"));

		const scope = await mount(fake);

		// 「读不到」与「没人被授权」是两个事实；前者不能渲染成后者。
		expect(scope.textContent).toContain("GITHUB_TOKEN");
		expect(scope.querySelector(".gui-secret-row-grants") === null).toBe(true);
	});

	test("添加表单提交名字、值和用途，值输入已遮罩且提交后不回显", async () => {
		const fake = new FakeRpc();
		fake.responses.set("secret.status", { mode: "encrypted", count: 0 });
		fake.responses.set("secret.list", { entries: [], count: 0 });
		fake.responses.set("secret.set", { entry: secretEntry({ name: "OPENAI_API_KEY" }) });

		const scope = await mount(fake);
		await act(async () => buttonByText(scope, "添加密钥").click());

		const name = scope.querySelector<HTMLInputElement>('[data-secret-field="name"]')!;
		const value = scope.querySelector<HTMLInputElement>('[data-secret-field="value"]')!;
		const purpose = scope.querySelector<HTMLInputElement>('[data-secret-field="purpose"]')!;
		expect(value.type).toBe("password");
		setInput(name, "OPENAI_API_KEY");
		setInput(value, "sk-test-123456");
		setInput(purpose, "模型调用");
		await act(async () => scope.querySelector<HTMLFormElement>("form")?.requestSubmit());
		await waitFor(() => fake.calls("secret.set").length === 1, "secret.set");

		expect(fake.calls("secret.set")).toEqual([
			{ name: "OPENAI_API_KEY", value: "sk-test-123456", purpose: "模型调用", delivery: "env" },
		]);
		expect(scope.textContent).not.toContain("sk-test-123456");
		expect(scope.querySelector('[data-secret-field="value"]') === null).toBe(true);
		expect(scope.textContent).toContain("OPENAI_API_KEY");
	});

	test("过短的值在本地拦截，不发 secret.set", async () => {
		const fake = new FakeRpc();
		fake.responses.set("secret.status", { mode: "encrypted", count: 0 });
		fake.responses.set("secret.list", { entries: [], count: 0 });

		const scope = await mount(fake);
		await act(async () => buttonByText(scope, "添加密钥").click());
		setInput(scope.querySelector<HTMLInputElement>('[data-secret-field="name"]')!, "OPENAI_API_KEY");
		setInput(scope.querySelector<HTMLInputElement>('[data-secret-field="value"]')!, "abc");
		await act(async () => scope.querySelector<HTMLFormElement>("form")?.requestSubmit());
		await waitFor(() => (scope.textContent ?? "").includes("至少 4 个字符。"), "value length error");

		expect(fake.calls("secret.set")).toEqual([]);
	});

	test("写入失败时在表单里显示 daemon 的原因，而不是静默无动作", async () => {
		const fake = new FakeRpc();
		fake.responses.set("secret.status", { mode: "encrypted", count: 0 });
		fake.responses.set("secret.list", { entries: [], count: 0 });
		// The store refuses (e.g. an unwritable master-key directory); the
		// reason it gives is the only thing that tells the user what to fix.
		fake.failures.set("secret.set", new Error("secret master key is invalid"));

		const scope = await mount(fake);
		await act(async () => buttonByText(scope, "添加密钥").click());
		setInput(scope.querySelector<HTMLInputElement>('[data-secret-field="name"]')!, "OPENAI_API_KEY");
		setInput(scope.querySelector<HTMLInputElement>('[data-secret-field="value"]')!, "sk-test-123456");
		await act(async () => scope.querySelector<HTMLFormElement>("form")?.requestSubmit());
		await waitFor(() => (scope.textContent ?? "").includes("secret master key is invalid"), "daemon reason");

		expect(scope.textContent).toContain("保存密钥失败：secret master key is invalid");
		// The form stays open with the reason inside it, so the value is not lost.
		expect(scope.querySelector<HTMLFormElement>("form") !== null).toBe(true);
		// A failed write must not fabricate a row or a count.
		expect(scope.textContent).toContain("已保存 · 0");
		expect(scope.querySelector('[data-secret-name="OPENAI_API_KEY"]') === null).toBe(true);
		expect(scope.textContent).not.toContain("sk-test-123456");
	});

	test("取消表单丢弃输入的值，不保留在组件状态里", async () => {
		const fake = new FakeRpc();
		fake.responses.set("secret.status", { mode: "encrypted", count: 0 });
		fake.responses.set("secret.list", { entries: [], count: 0 });

		const scope = await mount(fake);
		await act(async () => buttonByText(scope, "添加密钥").click());
		setInput(scope.querySelector<HTMLInputElement>('[data-secret-field="value"]')!, "sk-test-123456");
		await act(async () => buttonByText(scope, "取消").click());

		expect(scope.querySelector('[data-secret-field="value"]') === null).toBe(true);
		expect(scope.textContent).not.toContain("sk-test-123456");
		expect(fake.calls("secret.set")).toEqual([]);
	});

	test("状态读取失败时给出明确回退文案和重试入口", async () => {
		const fake = new FakeRpc();
		fake.failures.set("secret.status", new Error("local master key unavailable"));
		fake.responses.set("secret.list", { entries: [], count: 0 });

		const scope = await mount(fake);

		expect(scope.textContent).toContain("无法读取密钥库状态：local master key unavailable");
		expect(scope.textContent).toContain("重试");
		// The invariant encryption line stays visible; only availability failed.
		expect(scope.textContent).toContain("值在本机加密保存");
		// Without a readable status the protection row would guess wrong.
		expect(scope.querySelector("[data-secret-protection]") === null).toBe(true);
	});
});

describe("保险库静态加密", () => {
	test("口令加密：两次一致才提交 secret.encrypt，成功后换成口令保护态", async () => {
		const fake = new FakeRpc();
		fake.responses.set("secret.status", { mode: "encrypted", count: 0 });
		fake.responses.set("secret.list", { entries: [], count: 0 });
		fake.responses.set("secret.encrypt", {
			mode: "encrypted",
			count: 0,
			protectedBy: "passphrase",
			locked: false,
		});

		const scope = await mount(fake);
		await act(async () => buttonByText(scope, "用口令保护").click());

		const form = scope.querySelector<HTMLFormElement>("[data-secret-protection-form]")!;
		expect(form.getAttribute("data-secret-protection-form")).toBe("protect");
		expect(scope.querySelectorAll('input[type="password"]')).toHaveLength(2);

		setInput(scope.querySelector<HTMLInputElement>('[data-secret-field="passphrase"]')!, "correct horse battery");
		setInput(scope.querySelector<HTMLInputElement>('[data-secret-field="confirm"]')!, "correct horse batteru");
		await act(async () => form.requestSubmit());
		await waitFor(() => (scope.textContent ?? "").includes("两次输入的口令不一致。"), "mismatch");
		expect(fake.calls("secret.encrypt")).toEqual([]);

		setInput(scope.querySelector<HTMLInputElement>('[data-secret-field="confirm"]')!, "correct horse battery");
		await act(async () => form.requestSubmit());
		await waitFor(() => fake.calls("secret.encrypt").length === 1, "secret.encrypt");
		expect(fake.calls("secret.encrypt")).toEqual([{ passphrase: "correct horse battery" }]);
		await waitFor(() => (scope.textContent ?? "").includes("口令保护"), "passphrase state");
		expect(scope.querySelector('input[type="password"]') === null).toBe(true);
		expect(scope.innerHTML).not.toContain("correct horse battery");
	});

	test("锁定态只说原因与解锁动作，读写动作全部禁用", async () => {
		const fake = new FakeRpc();
		fake.responses.set("secret.status", {
			mode: "encrypted",
			count: 1,
			protectedBy: "passphrase",
			locked: true,
			reason: "missing-passphrase",
		});
		fake.responses.set("secret.list", { entries: [secretEntry()], count: 1 });
		fake.responses.set("secret.unlock", {
			mode: "encrypted",
			count: 1,
			protectedBy: "passphrase",
			locked: false,
		});

		const scope = await mount(fake);

		expect(scope.textContent).toContain("保险库已锁定");
		expect(scope.textContent).toContain("输入口令解锁");
		expect(buttonByText(scope, "添加密钥").disabled).toBe(true);
		expect(scope.querySelector<HTMLButtonElement>('[data-secret-action="replace"]')?.disabled).toBe(true);
		expect(scope.querySelector<HTMLButtonElement>('[data-secret-action="delete"]')?.disabled).toBe(true);

		await act(async () => buttonByText(scope, "解锁").click());
		const form = scope.querySelector<HTMLFormElement>("[data-secret-protection-form]")!;
		expect(form.getAttribute("data-secret-protection-form")).toBe("unlock");
		setInput(scope.querySelector<HTMLInputElement>('[data-secret-field="passphrase"]')!, "correct horse battery");
		await act(async () => form.requestSubmit());
		await waitFor(() => fake.calls("secret.unlock").length === 1, "secret.unlock");
		expect(fake.calls("secret.unlock")).toEqual([{ passphrase: "correct horse battery" }]);
		await waitFor(() => !(scope.textContent ?? "").includes("保险库已锁定"), "unlocked");
		expect(buttonByText(scope, "添加密钥").disabled).toBe(false);
		expect(scope.innerHTML).not.toContain("correct horse battery");
	});

	test("更换口令：当前与新口令都要输齐才提交 secret.rephrase", async () => {
		const fake = new FakeRpc();
		fake.responses.set("secret.status", {
			mode: "encrypted",
			count: 0,
			protectedBy: "passphrase",
			locked: false,
		});
		fake.responses.set("secret.list", { entries: [], count: 0 });
		fake.responses.set("secret.rephrase", {
			mode: "encrypted",
			count: 0,
			protectedBy: "passphrase",
			locked: false,
		});

		const scope = await mount(fake);
		await act(async () => buttonByText(scope, "更换口令").click());
		const form = scope.querySelector<HTMLFormElement>('[data-secret-protection-form="change"]');
		expect(form !== null).toBe(true);
		expect(scope.querySelectorAll('input[type="password"]')).toHaveLength(3);

		setInput(scope.querySelector<HTMLInputElement>('[data-secret-field="passphrase"]')!, "correct horse battery");
		setInput(scope.querySelector<HTMLInputElement>('[data-secret-field="next"]')!, "another passphrase");
		setInput(scope.querySelector<HTMLInputElement>('[data-secret-field="confirm"]')!, "another passphras");
		await act(async () => form?.requestSubmit());
		await waitFor(() => (scope.textContent ?? "").includes("两次输入的口令不一致。"), "new mismatch");
		expect(fake.calls("secret.rephrase")).toEqual([]);

		setInput(scope.querySelector<HTMLInputElement>('[data-secret-field="confirm"]')!, "another passphrase");
		await act(async () => form?.requestSubmit());
		await waitFor(() => fake.calls("secret.rephrase").length === 1, "secret.rephrase");
		expect(fake.calls("secret.rephrase")).toEqual([{ current: "correct horse battery", next: "another passphrase" }]);
		// The form closes on success and no passphrase is left in any text node.
		expect(scope.querySelector("[data-secret-protection-form]") === null).toBe(true);
		expect(scope.textContent).not.toContain("correct horse battery");
	});

	test("MCP 授权：按 server 与端点勾选，只写真正变化的 server", async () => {
		const fake = new FakeRpc();
		fake.responses.set("secret.status", { mode: "encrypted", count: 1, protectedBy: "key-file", locked: false });
		fake.responses.set("secret.list", { entries: [secretEntry()], count: 1 });
		fake.responses.set("mcp.servers.list", {
			servers: [
				{ name: "github", target: "url:https://mcp.github.example/api", transport: "http" },
				{ name: "local", target: 'stdio:["node","server.js"]', transport: "stdio" },
			],
		});
		fake.responses.set("secret.mcpGrants", {
			servers: [{ server: "local", target: 'stdio:["node","server.js"]', keys: ["GITHUB_TOKEN", "OTHER_TOKEN"] }],
		});
		fake.responses.set("secret.setMcpGrant", { servers: [] });

		const scope = await mount(fake);
		const row = scope.querySelector<HTMLElement>('[data-secret-name="GITHUB_TOKEN"]')!;
		await act(async () => row.querySelector<HTMLButtonElement>('[data-secret-action="mcp"]')?.click());
		await waitFor(() => scope.querySelector("[data-secret-grant-form]") !== null, "grant form");

		const local = scope.querySelector<HTMLElement>('[data-mcp-server="local"]')!;
		const github = scope.querySelector<HTMLElement>('[data-mcp-server="github"]')!;
		// The already-granted endpoint starts checked; the other does not.
		expect(local.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked).toBe(true);
		expect(github.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked).toBe(false);
		// The endpoint is the thing being approved, so it is visible.
		expect(github.textContent).toContain("https://mcp.github.example/api");

		await act(async () => github.querySelector<HTMLInputElement>('input[type="checkbox"]')?.click());
		await act(async () => scope.querySelector<HTMLFormElement>("[data-secret-grant-form]")?.requestSubmit());
		await waitFor(() => fake.calls("secret.setMcpGrant").length === 1, "setMcpGrant");

		// `local` learned nothing new, so only `github` is written.
		expect(fake.calls("secret.setMcpGrant")).toEqual([
			{ server: "github", target: "url:https://mcp.github.example/api", keys: ["GITHUB_TOKEN"] },
		]);
		expect(scope.querySelector("[data-secret-grant-form]") === null).toBe(true);
	});

	test("关闭口令走 secret.decrypt，失败原因留在卡里可重试", async () => {
		const fake = new FakeRpc();
		fake.responses.set("secret.status", {
			mode: "encrypted",
			count: 0,
			protectedBy: "passphrase",
			locked: false,
		});
		fake.responses.set("secret.list", { entries: [], count: 0 });
		fake.failures.set("secret.decrypt", new Error("The passphrase did not unlock the secret store"));

		const scope = await mount(fake);
		await act(async () => buttonByText(scope, "关闭口令").click());
		const form = scope.querySelector<HTMLFormElement>("[data-secret-protection-form]")!;
		setInput(scope.querySelector<HTMLInputElement>('[data-secret-field="passphrase"]')!, "wrong passphrase!");
		await act(async () => form.requestSubmit());
		await waitFor(() => (scope.textContent ?? "").includes("无法修改口令保护"), "decrypt failure");
		expect(scope.textContent).toContain("The passphrase did not unlock the secret store");
		// The typed passphrase is not echoed into any text node.
		expect(scope.textContent).not.toContain("wrong passphrase!");
	});
});

function loginEntry(overrides: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		name: "ACME_PORTAL",
		purpose: "团队门户",
		scope: "all",
		kind: "login",
		login: {
			site: "example.com",
			hosts: [],
			exactHost: false,
			username: "me@example.com",
			hasTotp: false,
		},
		delivery: "env",
		createdAt: 1,
		updatedAt: 1,
		...overrides,
	};
}

describe("保险库：添加登录与类型筛选（W500）", () => {
	test("添加登录：站点/用户名/遮罩密码/可选 2FA/可用范围/仅限确切地址，提交 kind:login 并刷新列表", async () => {
		const fake = new FakeRpc();
		fake.responses.set("secret.status", {
			mode: "encrypted",
			count: 1,
			protectedBy: "key-file",
			locked: false,
		});
		fake.responses.set("secret.list", { entries: [secretEntry({ kind: "secret" })], count: 1 });
		fake.responses.set("secret.mcpGrants", { servers: [] });
		fake.responses.set("secret.set", {
			entry: loginEntry({
				login: {
					site: "example.com",
					hosts: ["example.com"],
					exactHost: true,
					username: "me@example.com",
					hasTotp: true,
				},
			}),
		});

		const scope = await mount(fake);
		const addLogin = scope.querySelector<HTMLButtonElement>('[data-secret-action="add-login"]');
		expect(addLogin?.textContent).toContain("添加登录");
		await act(async () => addLogin?.click());

		const form = scope.querySelector<HTMLFormElement>('form[data-secret-form="login"]');
		expect(form !== null).toBe(true);
		// 表单打开时独占正文，列表行不渲染。
		expect(scope.querySelectorAll("[data-secret-name]")).toHaveLength(0);
		expect(buttonByText(scope, "添加登录").disabled).toBe(true);
		expect(scope.textContent).toContain("对所有会话生效");
		expect(form?.textContent).toContain("仅限这个确切地址");

		const name = form!.querySelector<HTMLInputElement>('[data-secret-field="login-name"]')!;
		const site = form!.querySelector<HTMLInputElement>('[data-secret-field="login-site"]')!;
		const username = form!.querySelector<HTMLInputElement>('[data-secret-field="login-username"]')!;
		const password = form!.querySelector<HTMLInputElement>('[data-secret-field="login-password"]')!;
		const totp = form!.querySelector<HTMLInputElement>('[data-secret-field="login-totp"]')!;
		const purpose = form!.querySelector<HTMLInputElement>('[data-secret-field="login-purpose"]')!;
		const exactHost = form!.querySelector<HTMLButtonElement>('[data-secret-field="exact-host"]')!;
		expect(password.type).toBe("password");
		expect(totp.type).toBe("password");
		expect(exactHost.getAttribute("role")).toBe("checkbox");
		expect(exactHost.getAttribute("aria-checked")).toBe("false");

		setInput(name, "ACME_PORTAL");
		setInput(site, "Example.com");
		setInput(username, "me@example.com");
		setInput(password, "hunter2-long");
		setInput(totp, "JBSWY3DPEHPK3PXP");
		setInput(purpose, "团队门户");
		await act(async () => exactHost.click());
		expect(exactHost.getAttribute("aria-checked")).toBe("true");

		// The reload after saving reads the fresh list from the daemon.
		fake.responses.set("secret.list", {
			entries: [secretEntry({ kind: "secret" }), loginEntry()],
			count: 2,
		});
		await act(async () => form!.requestSubmit());
		await waitFor(() => fake.calls("secret.set").length === 1, "secret.set login");
		expect(fake.calls("secret.set")).toEqual([
			{
				name: "ACME_PORTAL",
				value: "hunter2-long",
				purpose: "团队门户",
				kind: "login",
				login: {
					site: "example.com",
					username: "me@example.com",
					exactHost: true,
					hosts: ["example.com"],
					totp: "JBSWY3DPEHPK3PXP",
				},
			},
		]);
		await waitFor(() => scope.querySelector('form[data-secret-form="login"]') === null, "login form closed");
		await waitFor(() => fake.calls("secret.list").length >= 2, "list refreshed");
		await waitFor(() => scope.querySelector('[data-secret-name="ACME_PORTAL"]') !== null, "login row");
		// The password and TOTP key are not retained in DOM or text after saving.
		expect(scope.innerHTML).not.toContain("hunter2-long");
		expect(scope.innerHTML).not.toContain("JBSWY3DPEHPK3PXP");
		expect(scope.textContent).toContain("已保存 · 2");
	});

	test("添加登录本地校验：名称/站点/用户名/密码/重名，取消与失败不残留明文", async () => {
		const fake = new FakeRpc();
		fake.responses.set("secret.status", { mode: "encrypted", count: 1, protectedBy: "key-file", locked: false });
		fake.responses.set("secret.list", {
			entries: [secretEntry({ name: "GITHUB_TOKEN", kind: "secret" })],
			count: 1,
		});
		fake.responses.set("secret.mcpGrants", { servers: [] });

		const scope = await mount(fake);
		await act(async () => buttonByText(scope, "添加登录").click());
		const form = scope.querySelector<HTMLFormElement>('form[data-secret-form="login"]')!;

		await act(async () => form.requestSubmit());
		await waitFor(() => (scope.textContent ?? "").includes("名称需以字母开头"), "invalid name");

		setInput(form.querySelector<HTMLInputElement>('[data-secret-field="login-name"]')!, "ACME_PORTAL");
		await act(async () => form.requestSubmit());
		await waitFor(() => (scope.textContent ?? "").includes("请输入站点。"), "site required");

		setInput(form.querySelector<HTMLInputElement>('[data-secret-field="login-site"]')!, "example.com");
		await act(async () => form.requestSubmit());
		await waitFor(() => (scope.textContent ?? "").includes("请输入用户名。"), "username required");

		setInput(form.querySelector<HTMLInputElement>('[data-secret-field="login-username"]')!, "me@example.com");
		await act(async () => form.requestSubmit());
		await waitFor(() => (scope.textContent ?? "").includes("请输入值。"), "password required");

		setInput(form.querySelector<HTMLInputElement>('[data-secret-field="login-password"]')!, "abc");
		await act(async () => form.requestSubmit());
		await waitFor(() => (scope.textContent ?? "").includes("至少 4 个字符。"), "password floor");

		setInput(form.querySelector<HTMLInputElement>('[data-secret-field="login-name"]')!, "GITHUB_TOKEN");
		setInput(form.querySelector<HTMLInputElement>('[data-secret-field="login-password"]')!, "hunter2-long");
		await act(async () => form.requestSubmit());
		await waitFor(() => (scope.textContent ?? "").includes("同名密钥已存在"), "duplicate name");
		expect(fake.calls("secret.set")).toEqual([]);

		// Cancel drops the masked password and the form from the DOM.
		await act(async () => buttonByText(form, "取消").click());
		expect(scope.querySelector('form[data-secret-form="login"]') === null).toBe(true);
		expect(scope.innerHTML).not.toContain("hunter2-long");
		expect(scope.textContent).not.toContain("hunter2-long");

		// A daemon refusal keeps the form open with its reason; the password
		// stays only in the masked control.
		fake.failures.set("secret.set", new Error("secret master key is invalid"));
		await act(async () => buttonByText(scope, "添加登录").click());
		const failing = scope.querySelector<HTMLFormElement>('form[data-secret-form="login"]')!;
		setInput(failing.querySelector<HTMLInputElement>('[data-secret-field="login-name"]')!, "ACME_PORTAL");
		setInput(failing.querySelector<HTMLInputElement>('[data-secret-field="login-site"]')!, "example.com");
		setInput(failing.querySelector<HTMLInputElement>('[data-secret-field="login-username"]')!, "me@example.com");
		setInput(failing.querySelector<HTMLInputElement>('[data-secret-field="login-password"]')!, "hunter2-long");
		await act(async () => failing.requestSubmit());
		await waitFor(
			() => (scope.textContent ?? "").includes("保存登录失败：secret master key is invalid"),
			"login failure",
		);
		expect(scope.querySelector('form[data-secret-form="login"]') !== null).toBe(true);
		expect(scope.textContent).not.toContain("hunter2-long");
		// The password stays only in the masked control for retry.
		const failingPassword = scope.querySelector<HTMLInputElement>('[data-secret-field="login-password"]')!;
		expect(failingPassword.type).toBe("password");
	});

	test("类型筛选与搜索：全部/登录/密钥计数，搜索匹配名称/站点/用户名/用途，行 meta 克制清楚", async () => {
		const fake = new FakeRpc();
		fake.responses.set("secret.status", { mode: "encrypted", count: 4, protectedBy: "key-file", locked: false });
		fake.responses.set("secret.list", {
			entries: [
				secretEntry({ name: "GITHUB_TOKEN", purpose: "拉取私有仓库", kind: "secret", delivery: "env" }),
				secretEntry({ name: "STRIPE_KEY", purpose: "收款", kind: "secret", delivery: "file", scope: ["D:\\work"] }),
				loginEntry({
					name: "ACME_PORTAL",
					purpose: "团队门户",
					login: { site: "example.com", hosts: [], exactHost: false, username: "me@example.com", hasTotp: true },
				}),
				loginEntry({
					name: "GITLAB_LOGIN",
					purpose: "代码托管",
					login: { site: "gitlab.com", hosts: [], exactHost: true, username: "octo", hasTotp: false },
				}),
			],
			count: 4,
		});
		fake.responses.set("secret.mcpGrants", { servers: [] });

		const scope = await mount(fake);
		const radios = [...scope.querySelectorAll<HTMLButtonElement>('.gui-secret-filter [role="radio"]')];
		expect(radios.map(radio => radio.textContent?.trim())).toEqual([
			"全部 · 4",
			"登录 · 2",
			"密钥 · 2",
			"卡片 · 0",
			"联系人 · 0",
		]);
		const names = (): Array<string | undefined> =>
			[...scope.querySelectorAll<HTMLElement>("[data-secret-name]")].map(node => node.dataset.secretName);
		expect(names()).toEqual(["GITHUB_TOKEN", "STRIPE_KEY", "ACME_PORTAL", "GITLAB_LOGIN"]);

		await act(async () => radios[1]?.click());
		expect(names()).toEqual(["ACME_PORTAL", "GITLAB_LOGIN"]);
		await act(async () => radios[2]?.click());
		expect(names()).toEqual(["GITHUB_TOKEN", "STRIPE_KEY"]);
		await act(async () => radios[0]?.click());
		expect(names()).toHaveLength(4);

		// Row metadata: login says site · username + 2FA; secret says delivery.
		const acme = scope.querySelector<HTMLElement>('[data-secret-name="ACME_PORTAL"]')!;
		expect(acme.dataset.secretKind).toBe("login");
		expect(acme.querySelector(".gui-secret-row-meta-line")?.textContent).toContain("example.com · me@example.com");
		expect(acme.querySelector('[data-secret-2fa="true"]')?.textContent).toBe("2FA");
		const gitlab = scope.querySelector<HTMLElement>('[data-secret-name="GITLAB_LOGIN"]')!;
		expect(gitlab.querySelector("[data-secret-2fa]") === null).toBe(true);
		const github = scope.querySelector<HTMLElement>('[data-secret-name="GITHUB_TOKEN"]')!;
		expect(github.dataset.secretKind).toBe("secret");
		expect(github.querySelector(".gui-secret-row-meta-line")?.textContent).toContain("环境变量");
		expect(github.querySelector(".gui-secret-row-meta-line")?.textContent).toContain("拉取私有仓库");
		const stripe = scope.querySelector<HTMLElement>('[data-secret-name="STRIPE_KEY"]')!;
		expect(stripe.querySelector(".gui-secret-row-meta-line")?.textContent).toContain("文件");
		expect(stripe.querySelector(".gui-secret-row-meta-line")?.textContent).toContain("仅 1 个工作区");
		// All-session scope stays silent in the row metadata (the narrowed row's
		// "允许所有会话" action is a different fact and stays visible).
		expect(github.querySelector(".gui-secret-row-meta-line")?.textContent).not.toContain("所有会话");
		expect(acme.querySelector(".gui-secret-row-meta-line")?.textContent).not.toContain("所有会话");

		const search = scope.querySelector<HTMLInputElement>(".gui-search-input")!;
		await act(async () => setInput(search, "gitlab"));
		expect(names()).toEqual(["GITLAB_LOGIN"]);
		await act(async () => setInput(search, "me@example"));
		expect(names()).toEqual(["ACME_PORTAL"]);
		await act(async () => setInput(search, "收款"));
		expect(names()).toEqual(["STRIPE_KEY"]);
		await act(async () => setInput(search, "GITHUB_TOKEN"));
		expect(names()).toEqual(["GITHUB_TOKEN"]);
		await act(async () => setInput(search, "no-such-entry"));
		expect(names()).toEqual([]);
		expect(scope.textContent).toContain("没有匹配的条目。");
		await act(async () => setInput(search, ""));
		expect(names()).toHaveLength(4);
	});

	test("锁定态添加登录与添加密钥同样禁用，解锁后恢复", async () => {
		const fake = new FakeRpc();
		fake.responses.set("secret.status", {
			mode: "encrypted",
			count: 2,
			protectedBy: "passphrase",
			locked: true,
			reason: "missing-passphrase",
		});
		fake.responses.set("secret.list", {
			entries: [loginEntry(), secretEntry({ kind: "secret" })],
			count: 2,
		});
		fake.responses.set("secret.mcpGrants", { servers: [] });
		fake.responses.set("secret.unlock", {
			mode: "encrypted",
			count: 2,
			protectedBy: "passphrase",
			locked: false,
		});

		const scope = await mount(fake);
		expect(buttonByText(scope, "添加登录").disabled).toBe(true);
		expect(buttonByText(scope, "添加密钥").disabled).toBe(true);
		expect(scope.textContent).toContain("保险库已锁定");

		await act(async () => buttonByText(scope, "解锁").click());
		const form = scope.querySelector<HTMLFormElement>("[data-secret-protection-form]")!;
		setInput(scope.querySelector<HTMLInputElement>('[data-secret-field="passphrase"]')!, "correct horse battery");
		await act(async () => form.requestSubmit());
		await waitFor(() => !(scope.textContent ?? "").includes("保险库已锁定"), "unlocked");
		expect(buttonByText(scope, "添加登录").disabled).toBe(false);
		await act(async () => buttonByText(scope, "添加登录").click());
		expect(scope.querySelector('form[data-secret-form="login"]') !== null).toBe(true);
		expect(scope.innerHTML).not.toContain("correct horse battery");
	});
});

describe("保险库：Bot 授权与登录扩展（W501）", () => {
	test("添加登录：更多字段（标签/遮罩值/隐藏）与其他站点随 secret.set 提交", async () => {
		const fake = new FakeRpc();
		fake.responses.set("secret.status", { mode: "encrypted", count: 0, protectedBy: "key-file", locked: false });
		fake.responses.set("secret.list", { entries: [], count: 0 });
		fake.responses.set("secret.mcpGrants", { servers: [] });
		fake.responses.set("bot.list", [
			{ id: "bot-a", name: "鲸娘" },
			{ id: "bot-b", name: "画师" },
		]);
		fake.responses.set("secret.set", {
			entry: loginEntry({
				login: {
					site: "example.com",
					hosts: [],
					exactHost: false,
					username: "me@example.com",
					hasTotp: false,
					alsoOn: ["https://accounts.example.com"],
					extraFields: [
						{ label: "Account ID", hidden: false },
						{ label: "PIN", hidden: true },
					],
				},
			}),
		});

		const scope = await mount(fake);
		await act(async () => buttonByText(scope, "添加登录").click());
		const form = scope.querySelector<HTMLFormElement>('form[data-secret-form="login"]')!;
		setInput(form.querySelector<HTMLInputElement>('[data-secret-field="login-name"]')!, "ACME_PORTAL");
		setInput(form.querySelector<HTMLInputElement>('[data-secret-field="login-site"]')!, "example.com");
		setInput(form.querySelector<HTMLInputElement>('[data-secret-field="login-username"]')!, "me@example.com");
		setInput(form.querySelector<HTMLInputElement>('[data-secret-field="login-password"]')!, "hunter2-long");

		// Extra fields: two rows; the first value is unmasked, the second stays masked.
		await act(async () => form.querySelector<HTMLButtonElement>('[data-secret-action="login-extra-add"]')?.click());
		await act(async () => form.querySelector<HTMLButtonElement>('[data-secret-action="login-extra-add"]')?.click());
		let rows = [...form.querySelectorAll<HTMLElement>("[data-secret-extra-row]")];
		expect(rows).toHaveLength(2);
		setInput(rows[0]!.querySelector<HTMLInputElement>('[data-secret-field="login-extra-label"]')!, "Account ID");
		const firstValue = rows[0]!.querySelector<HTMLInputElement>('[data-secret-field="login-extra-value"]')!;
		expect(firstValue.type).toBe("password");
		setInput(firstValue, "acct-42");
		await act(async () =>
			rows[0]!.querySelector<HTMLButtonElement>('[data-secret-field="login-extra-hidden"]')?.click(),
		);
		expect(
			rows[0]!
				.querySelector<HTMLButtonElement>('[data-secret-field="login-extra-hidden"]')
				?.getAttribute("aria-checked"),
		).toBe("false");
		setInput(rows[1]!.querySelector<HTMLInputElement>('[data-secret-field="login-extra-label"]')!, "PIN");
		setInput(rows[1]!.querySelector<HTMLInputElement>('[data-secret-field="login-extra-value"]')!, "4321");
		expect(
			rows[1]!
				.querySelector<HTMLButtonElement>('[data-secret-field="login-extra-hidden"]')
				?.getAttribute("aria-checked"),
		).toBe("true");

		// Also on: one origin; the daemon normalises it to its origin.
		await act(async () => form.querySelector<HTMLButtonElement>('[data-secret-action="login-also-on-add"]')?.click());
		rows = [...form.querySelectorAll<HTMLElement>("[data-secret-extra-row]")];
		const alsoInput = form.querySelector<HTMLInputElement>('[data-secret-field="login-also-on"]')!;
		setInput(alsoInput, "https://accounts.example.com/login?next=x");

		await act(async () => form.requestSubmit());
		await waitFor(() => fake.calls("secret.set").length === 1, "secret.set login extras");
		expect(fake.calls("secret.set")).toEqual([
			{
				name: "ACME_PORTAL",
				value: "hunter2-long",
				kind: "login",
				login: {
					site: "example.com",
					username: "me@example.com",
					alsoOn: ["https://accounts.example.com"],
					extraFields: [
						{ label: "Account ID", value: "acct-42", hidden: false },
						{ label: "PIN", value: "4321", hidden: true },
					],
				},
			},
		]);
		await waitFor(() => scope.querySelector('form[data-secret-form="login"]') === null, "login form closed");
		// Typed extra values are not left behind in text.
		expect(scope.textContent).not.toContain("acct-42");
		expect(scope.textContent).not.toContain("4321");
	});

	test("添加登录本地校验：额外字段缺值/重名与非法其他站点都不发 secret.set", async () => {
		const fake = new FakeRpc();
		fake.responses.set("secret.status", { mode: "encrypted", count: 0, protectedBy: "key-file", locked: false });
		fake.responses.set("secret.list", { entries: [], count: 0 });
		fake.responses.set("secret.mcpGrants", { servers: [] });

		const scope = await mount(fake);
		await act(async () => buttonByText(scope, "添加登录").click());
		const form = scope.querySelector<HTMLFormElement>('form[data-secret-form="login"]')!;
		setInput(form.querySelector<HTMLInputElement>('[data-secret-field="login-name"]')!, "ACME_PORTAL");
		setInput(form.querySelector<HTMLInputElement>('[data-secret-field="login-site"]')!, "example.com");
		setInput(form.querySelector<HTMLInputElement>('[data-secret-field="login-username"]')!, "me@example.com");
		setInput(form.querySelector<HTMLInputElement>('[data-secret-field="login-password"]')!, "hunter2-long");

		await act(async () => form.querySelector<HTMLButtonElement>('[data-secret-action="login-extra-add"]')?.click());
		const row = form.querySelector<HTMLElement>("[data-secret-extra-row]")!;
		setInput(row.querySelector<HTMLInputElement>('[data-secret-field="login-extra-label"]')!, "Account ID");
		await act(async () => form.requestSubmit());
		await waitFor(() => (scope.textContent ?? "").includes("请填写「Account ID」的值。"), "extra value required");
		expect(fake.calls("secret.set")).toEqual([]);

		setInput(row.querySelector<HTMLInputElement>('[data-secret-field="login-extra-value"]')!, "acct-42");
		await act(async () => form.querySelector<HTMLButtonElement>('[data-secret-action="login-extra-add"]')?.click());
		const second = [...form.querySelectorAll<HTMLElement>("[data-secret-extra-row]")][1]!;
		setInput(second.querySelector<HTMLInputElement>('[data-secret-field="login-extra-label"]')!, "account id");
		setInput(second.querySelector<HTMLInputElement>('[data-secret-field="login-extra-value"]')!, "dup");
		await act(async () => form.requestSubmit());
		await waitFor(() => (scope.textContent ?? "").includes("重复了"), "duplicate extra label");
		expect(fake.calls("secret.set")).toEqual([]);
		await act(async () =>
			second.querySelector<HTMLButtonElement>('[data-secret-action="login-extra-remove"]')?.click(),
		);
		expect(form.querySelectorAll("[data-secret-extra-row]")).toHaveLength(1);

		await act(async () => form.querySelector<HTMLButtonElement>('[data-secret-action="login-also-on-add"]')?.click());
		setInput(
			form.querySelector<HTMLInputElement>('[data-secret-field="login-also-on"]')!,
			"http://accounts.example.com",
		);
		await act(async () => form.requestSubmit());
		await waitFor(() => (scope.textContent ?? "").includes("不是有效的 https 地址"), "alsoOn validation");
		expect(fake.calls("secret.set")).toEqual([]);
		// Correcting the origin lets the same form submit.
		setInput(
			form.querySelector<HTMLInputElement>('[data-secret-field="login-also-on"]')!,
			"https://accounts.example.com",
		);
		fake.responses.set("secret.set", { entry: loginEntry() });
		await act(async () => form.requestSubmit());
		await waitFor(() => fake.calls("secret.set").length === 1, "secret.set after fix");
		const payload = fake.calls("secret.set")[0] as { login?: { alsoOn?: string[]; extraFields?: unknown[] } };
		expect(payload.login?.alsoOn).toEqual(["https://accounts.example.com"]);
		expect(payload.login?.extraFields).toEqual([{ label: "Account ID", value: "acct-42", hidden: true }]);
	});

	test("行 meta：受限 Bot 显示标签，登录行展示其他站点与额外字段标签", async () => {
		const fake = new FakeRpc();
		fake.responses.set("secret.status", { mode: "encrypted", count: 3, protectedBy: "key-file", locked: false });
		fake.responses.set("secret.list", {
			entries: [
				secretEntry({ name: "BOT_SECRET", kind: "secret", bots: ["bot-a"] }),
				loginEntry({
					name: "ACME_PORTAL",
					bots: ["bot-a", "bot-b"],
					login: {
						site: "example.com",
						hosts: [],
						exactHost: false,
						username: "me@example.com",
						hasTotp: false,
						alsoOn: ["https://accounts.example.com", "https://sso.example.org:8443"],
						extraFields: [
							{ label: "Account ID", hidden: true },
							{ label: "PIN", hidden: true },
						],
					},
				}),
				loginEntry({
					name: "OPEN_LOGIN",
					bots: "all",
					login: {
						site: "open.example.com",
						hosts: [],
						exactHost: false,
						username: "u",
						hasTotp: false,
						alsoOn: [],
						extraFields: [],
					},
				}),
			],
			count: 3,
		});
		fake.responses.set("secret.mcpGrants", { servers: [] });
		fake.responses.set("bot.list", [
			{ id: "bot-a", name: "鲸娘" },
			{ id: "bot-b", name: "画师" },
		]);

		const scope = await mount(fake);
		const botSecret = scope.querySelector<HTMLElement>('[data-secret-name="BOT_SECRET"]')!;
		expect(botSecret.dataset.secretBots).toBe("bot-a");
		expect(botSecret.querySelector("[data-secret-bots-tag]")?.textContent).toBe("仅 鲸娘");
		expect(botSecret.querySelector(".gui-secret-row-meta-line")?.textContent).toContain("仅 鲸娘");

		const acme = scope.querySelector<HTMLElement>('[data-secret-name="ACME_PORTAL"]')!;
		expect(acme.dataset.secretBots).toBe("bot-a,bot-b");
		expect(acme.querySelector("[data-secret-bots-tag]")?.textContent).toBe("仅 2 个 Bot");
		const detail = acme.querySelector<HTMLElement>("[data-secret-login-detail]")?.textContent ?? "";
		expect(detail).toContain("另在 https://accounts.example.com、https://sso.example.org:8443");
		expect(detail).toContain("额外字段：Account ID、PIN");

		const open = scope.querySelector<HTMLElement>('[data-secret-name="OPEN_LOGIN"]')!;
		expect(open.dataset.secretBots).toBe("all");
		expect(open.querySelector("[data-secret-bots-tag]") === null).toBe(true);
		expect(open.querySelector("[data-secret-login-detail]") === null).toBe(true);
		expect(open.querySelector(".gui-secret-row-meta-line")?.textContent).not.toContain("Bot");

		// Search also finds a login by its extra origin and extra-field label.
		const search = scope.querySelector<HTMLInputElement>(".gui-search-input")!;
		await act(async () => setInput(search, "sso.example.org"));
		expect(
			[...scope.querySelectorAll<HTMLElement>("[data-secret-name]")].map(node => node.dataset.secretName),
		).toEqual(["ACME_PORTAL"]);
		await act(async () => setInput(search, "PIN"));
		expect(
			[...scope.querySelectorAll<HTMLElement>("[data-secret-name]")].map(node => node.dataset.secretName),
		).toEqual(["ACME_PORTAL"]);
	});

	test("编辑/授权面板：改 Bot 授权与登录元数据，旧字段留空保留值、新字段要值、删字段即删", async () => {
		const fake = new FakeRpc();
		const original = loginEntry({
			name: "ACME_PORTAL",
			bots: ["bot-b"],
			login: {
				site: "example.com",
				hosts: [],
				exactHost: false,
				username: "me@example.com",
				hasTotp: true,
				alsoOn: ["https://accounts.example.com"],
				extraFields: [
					{ label: "Account ID", hidden: false },
					{ label: "PIN", hidden: true },
				],
			},
		});
		const updated = loginEntry({
			name: "ACME_PORTAL",
			bots: ["bot-a"],
			login: {
				site: "example.org",
				hosts: [],
				exactHost: true,
				username: "ops@example.org",
				hasTotp: true,
				alsoOn: ["https://login.example.org"],
				extraFields: [
					{ label: "Account ID", hidden: false },
					{ label: "Region", hidden: true },
				],
			},
		});
		fake.responses.set("secret.status", { mode: "encrypted", count: 1, protectedBy: "key-file", locked: false });
		fake.responses.set("secret.list", { entries: [original], count: 1 });
		fake.responses.set("secret.mcpGrants", { servers: [] });
		fake.responses.set("bot.list", [
			{ id: "bot-a", name: "鲸娘" },
			{ id: "bot-b", name: "画师" },
		]);
		fake.responses.set("secret.update", { entry: updated });

		const scope = await mount(fake);
		const row = scope.querySelector<HTMLElement>('[data-secret-name="ACME_PORTAL"]')!;
		await act(async () => row.querySelector<HTMLButtonElement>('[data-secret-action="edit"]')?.click());
		const panel = scope.querySelector<HTMLFormElement>('form[data-secret-edit-form="ACME_PORTAL"]')!;
		expect(panel !== null).toBe(true);
		// One body: the list rows are replaced by the panel.
		expect(scope.querySelectorAll("[data-secret-name]")).toHaveLength(0);
		// The panel never offers a password field; the password stays on Replace value.
		expect(panel.querySelector('[data-secret-field="login-password"]') === null).toBe(true);
		expect(panel.textContent).toContain("密码不在这里修改");

		// Bots: currently restricted to bot-b -> "指定 Bot" with bot-b checked.
		const modeRadios = [...panel.querySelectorAll<HTMLButtonElement>('[data-secret-bots-block] [role="radio"]')];
		expect(modeRadios.map(radio => radio.textContent?.trim())).toEqual(["所有 Bot", "指定 Bot"]);
		expect(modeRadios[1]?.getAttribute("aria-checked")).toBe("true");
		const botA = panel.querySelector<HTMLButtonElement>('[data-secret-bot="bot-a"]')!;
		const botB = panel.querySelector<HTMLButtonElement>('[data-secret-bot="bot-b"]')!;
		expect(botA.textContent).toContain("鲸娘");
		expect(botA.getAttribute("aria-checked")).toBe("false");
		expect(botB.getAttribute("aria-checked")).toBe("true");
		await act(async () => botA.click());
		await act(async () => botB.click());

		// Login metadata.
		setInput(panel.querySelector<HTMLInputElement>('[data-secret-field="edit-site"]')!, "Example.org");
		setInput(panel.querySelector<HTMLInputElement>('[data-secret-field="edit-username"]')!, "ops@example.org");
		await act(async () => panel.querySelector<HTMLButtonElement>('[data-secret-field="edit-exact-host"]')?.click());
		expect(
			panel.querySelector<HTMLButtonElement>('[data-secret-field="edit-exact-host"]')?.getAttribute("aria-checked"),
		).toBe("true");
		setInput(
			panel.querySelector<HTMLInputElement>('[data-secret-field="edit-also-on"]')!,
			"https://login.example.org",
		);
		// Existing extra row 0: leave its value blank -> keeps the stored value.
		const editRows = () => [...panel.querySelectorAll<HTMLElement>("[data-secret-extra-row]")];
		expect(editRows()).toHaveLength(2);
		expect(
			editRows()[0]!.querySelector<HTMLInputElement>('[data-secret-field="edit-extra-value"]')?.placeholder,
		).toBe("留空保留原值");
		// Remove PIN (row 1) and add a new field "Region" with a value.
		await act(async () =>
			editRows()[1]!.querySelector<HTMLButtonElement>('[data-secret-action="edit-extra-remove"]')?.click(),
		);
		await act(async () => panel.querySelector<HTMLButtonElement>('[data-secret-action="edit-extra-add"]')?.click());
		const newRow = editRows()[1]!;
		setInput(newRow.querySelector<HTMLInputElement>('[data-secret-field="edit-extra-label"]')!, "Region");
		setInput(newRow.querySelector<HTMLInputElement>('[data-secret-field="edit-extra-value"]')!, "eu-west");

		await act(async () => panel.requestSubmit());
		await waitFor(() => fake.calls("secret.update").length === 1, "secret.update");
		expect(fake.calls("secret.update")).toEqual([
			{
				name: "ACME_PORTAL",
				bots: ["bot-a"],
				login: {
					site: "example.org",
					username: "ops@example.org",
					exactHost: true,
					alsoOn: ["https://login.example.org"],
					extraFields: [
						// Existing label without a value keeps the stored value.
						{ label: "Account ID", hidden: false },
						// New label carries its value; PIN was dropped from the list.
						{ label: "Region", hidden: true, value: "eu-west" },
					],
				},
			},
		]);
		await waitFor(() => scope.querySelector("[data-secret-edit-form]") === null, "panel closed");
		const updatedRow = scope.querySelector<HTMLElement>('[data-secret-name="ACME_PORTAL"]')!;
		expect(updatedRow.dataset.secretBots).toBe("bot-a");
		expect(updatedRow.querySelector("[data-secret-bots-tag]")?.textContent).toBe("仅 鲸娘");
		expect(updatedRow.querySelector("[data-secret-login-detail]")?.textContent).toContain(
			"另在 https://login.example.org",
		);
		expect(updatedRow.querySelector("[data-secret-login-detail]")?.textContent).toContain(
			"额外字段：Account ID、Region",
		);
		expect(scope.textContent).not.toContain("eu-west");
	});

	test("编辑/授权面板：普通密钥只改 Bot 授权；校验与失败保留面板", async () => {
		const fake = new FakeRpc();
		const secret = secretEntry({ name: "GITHUB_TOKEN", kind: "secret", bots: "all" });
		fake.responses.set("secret.status", { mode: "encrypted", count: 1, protectedBy: "key-file", locked: false });
		fake.responses.set("secret.list", { entries: [secret], count: 1 });
		fake.responses.set("secret.mcpGrants", { servers: [] });
		fake.responses.set("bot.list", [{ id: "bot-a", name: "鲸娘" }]);

		const scope = await mount(fake);
		await act(async () =>
			scope
				.querySelector<HTMLButtonElement>('[data-secret-name="GITHUB_TOKEN"] [data-secret-action="edit"]')
				?.click(),
		);
		let panel = scope.querySelector<HTMLFormElement>('form[data-secret-edit-form="GITHUB_TOKEN"]')!;
		// A plain secret has no login metadata fields, only the bot grant.
		expect(panel.querySelector('[data-secret-field="edit-site"]') === null).toBe(true);
		const radios = [...panel.querySelectorAll<HTMLButtonElement>('[data-secret-bots-block] [role="radio"]')];
		expect(radios[0]?.getAttribute("aria-checked")).toBe("true");
		// Switch to specific bots with none selected: refused locally.
		await act(async () => radios[1]?.click());
		await act(async () => panel.requestSubmit());
		await waitFor(() => (scope.textContent ?? "").includes("至少选择一个 Bot。"), "bots required");
		expect(fake.calls("secret.update")).toEqual([]);
		// Check bot-a; a daemon refusal keeps the panel open with the reason.
		await act(async () => panel.querySelector<HTMLButtonElement>('[data-secret-bot="bot-a"]')?.click());
		fake.failures.set("secret.update", new Error("secret master key is invalid"));
		await act(async () => panel.requestSubmit());
		await waitFor(
			() => (scope.textContent ?? "").includes("保存修改失败：secret master key is invalid"),
			"update failure",
		);
		expect(scope.querySelector('form[data-secret-edit-form="GITHUB_TOKEN"]') !== null).toBe(true);
		expect(scope.querySelector<HTMLButtonElement>('[data-secret-bot="bot-a"]')?.getAttribute("aria-checked")).toBe(
			"true",
		);

		// Retry succeeds: payload carries bots only (no login key).
		fake.failures.delete("secret.update");
		fake.responses.set("secret.update", {
			entry: secretEntry({ name: "GITHUB_TOKEN", kind: "secret", bots: ["bot-a"] }),
		});
		panel = scope.querySelector<HTMLFormElement>('form[data-secret-edit-form="GITHUB_TOKEN"]')!;
		await act(async () => panel.requestSubmit());
		// One failed attempt plus the successful retry.
		await waitFor(() => fake.calls("secret.update").length === 2, "secret.update bots only");
		expect(fake.calls("secret.update").at(-1)).toEqual({ name: "GITHUB_TOKEN", bots: ["bot-a"] });
		await waitFor(() => scope.querySelector("[data-secret-edit-form]") === null, "panel closed");
		expect(scope.querySelector<HTMLElement>('[data-secret-name="GITHUB_TOKEN"]')?.dataset.secretBots).toBe("bot-a");
	});

	test("编辑/授权面板：新增字段缺值与非法其他站点被本地拦截", async () => {
		const fake = new FakeRpc();
		const original = loginEntry({
			bots: "all",
			login: {
				site: "example.com",
				hosts: [],
				exactHost: false,
				username: "me@example.com",
				hasTotp: false,
				alsoOn: [],
				extraFields: [{ label: "Account ID", hidden: true }],
			},
		});
		fake.responses.set("secret.status", { mode: "encrypted", count: 1, protectedBy: "key-file", locked: false });
		fake.responses.set("secret.list", { entries: [original], count: 1 });
		fake.responses.set("secret.mcpGrants", { servers: [] });
		fake.responses.set("bot.list", []);

		const scope = await mount(fake);
		await act(async () => scope.querySelector<HTMLButtonElement>('[data-secret-action="edit"]')?.click());
		const panel = scope.querySelector<HTMLFormElement>('form[data-secret-edit-form="ACME_PORTAL"]')!;
		// A new field without a value is refused.
		await act(async () => panel.querySelector<HTMLButtonElement>('[data-secret-action="edit-extra-add"]')?.click());
		const newRow = [...panel.querySelectorAll<HTMLElement>("[data-secret-extra-row]")][1]!;
		setInput(newRow.querySelector<HTMLInputElement>('[data-secret-field="edit-extra-label"]')!, "Region");
		await act(async () => panel.requestSubmit());
		await waitFor(() => (scope.textContent ?? "").includes("请填写「Region」的值。"), "new extra value required");
		expect(fake.calls("secret.update")).toEqual([]);
		setInput(newRow.querySelector<HTMLInputElement>('[data-secret-field="edit-extra-value"]')!, "eu-west");
		// Invalid alsoOn is refused.
		await act(async () => panel.querySelector<HTMLButtonElement>('[data-secret-action="edit-also-on-add"]')?.click());
		setInput(panel.querySelector<HTMLInputElement>('[data-secret-field="edit-also-on"]')!, "ftp://bad.example");
		await act(async () => panel.requestSubmit());
		await waitFor(() => (scope.textContent ?? "").includes("不是有效的 https 地址"), "edit alsoOn validation");
		expect(fake.calls("secret.update")).toEqual([]);
		// Cancel closes the panel and drops typed values.
		await act(async () => buttonByText(panel, "取消").click());
		expect(scope.querySelector("[data-secret-edit-form]") === null).toBe(true);
		expect(scope.textContent).not.toContain("eu-west");
	});

	test("锁定态：编辑/授权按钮禁用，解锁后可用", async () => {
		const fake = new FakeRpc();
		fake.responses.set("secret.status", {
			mode: "encrypted",
			count: 1,
			protectedBy: "passphrase",
			locked: true,
			reason: "missing-passphrase",
		});
		fake.responses.set("secret.list", { entries: [loginEntry({ bots: "all" })], count: 1 });
		fake.responses.set("secret.mcpGrants", { servers: [] });
		fake.responses.set("secret.unlock", { mode: "encrypted", count: 1, protectedBy: "passphrase", locked: false });

		const scope = await mount(fake);
		expect(scope.querySelector<HTMLButtonElement>('[data-secret-action="edit"]')?.disabled).toBe(true);
		await act(async () => buttonByText(scope, "解锁").click());
		const form = scope.querySelector<HTMLFormElement>("[data-secret-protection-form]")!;
		setInput(scope.querySelector<HTMLInputElement>('[data-secret-field="passphrase"]')!, "correct horse battery");
		await act(async () => form.requestSubmit());
		await waitFor(() => !(scope.textContent ?? "").includes("保险库已锁定"), "unlocked");
		expect(scope.querySelector<HTMLButtonElement>('[data-secret-action="edit"]')?.disabled).toBe(false);
	});
});

describe("保险库：HTTP 注入（W503）", () => {
	test("行 meta 显示 HTTP 注入方式与 origins，不含任何值", async () => {
		const fake = new FakeRpc();
		fake.responses.set("secret.status", { mode: "encrypted", count: 2, protectedBy: "key-file", locked: false });
		fake.responses.set("secret.list", {
			entries: [
				secretEntry({
					name: "HTTP_API",
					kind: "secret",
					delivery: "http",
					purpose: "调用接口",
					http: { scheme: "bearer", origins: ["https://api.example.com", "https://admin.example.com"] },
				}),
				secretEntry({
					name: "HTTP_HEADER",
					kind: "secret",
					delivery: "http",
					purpose: "自定义头",
					http: { scheme: "header", header: "X-API-Key", origins: ["https://widgets.example.com:8443"] },
				}),
			],
			count: 2,
		});
		fake.responses.set("secret.mcpGrants", { servers: [] });

		const scope = await mount(fake);
		const api = scope.querySelector<HTMLElement>('[data-secret-name="HTTP_API"]')!;
		const header = scope.querySelector<HTMLElement>('[data-secret-name="HTTP_HEADER"]')!;
		expect(api.dataset.secretDelivery).toBe("http");
		expect(api.dataset.secretHttp).toBe("true");
		expect(header.dataset.secretHttpOrigins).toBe("https://widgets.example.com:8443");
		const apiMeta = api.querySelector(".gui-secret-row-meta-line")?.textContent ?? "";
		expect(apiMeta).toContain("HTTP 注入（Bearer）");
		expect(apiMeta).toContain("https://api.example.com、https://admin.example.com");
		const headerMeta = header.querySelector(".gui-secret-row-meta-line")?.textContent ?? "";
		expect(headerMeta).toContain("HTTP 注入（Header）");
		expect(headerMeta).toContain("https://widgets.example.com:8443");
		expect(scope.textContent).not.toContain("sk-live-LEAKED");
	});

	test("添加 HTTP 密钥：选择 Header 方案、填写 header 与 origins 并提交完整 http 配置", async () => {
		const fake = new FakeRpc();
		const entry = secretEntry({
			name: "HTTP_API",
			purpose: "",
			kind: "secret",
			delivery: "http",
			http: {
				scheme: "header",
				header: "X-API-Key",
				origins: ["https://api.example.com", "https://admin.example.com"],
			},
		});
		fake.responses.set("secret.status", { mode: "encrypted", count: 0, protectedBy: "key-file", locked: false });
		fake.responses.set("secret.list", { entries: [], count: 0 });
		fake.responses.set("secret.mcpGrants", { servers: [] });
		fake.responses.set("secret.set", { entry });

		const scope = await mount(fake);
		await act(async () => buttonByText(scope, "添加密钥").click());
		const form = scope.querySelector<HTMLFormElement>('form[data-secret-form="add"]')!;
		setInput(form.querySelector<HTMLInputElement>('[data-secret-field="name"]')!, "HTTP_API");
		setInput(form.querySelector<HTMLInputElement>('[data-secret-field="value"]')!, "sk-http-value-1234");
		// Switch the shared Segmented delivery picker to the new HTTP option.
		await act(async () => buttonByText(form, "HTTP 注入").click());
		await flush();
		expect(form.querySelector('[data-secret-field="http-origins"]') !== null).toBe(true);
		expect(form.querySelector('[data-secret-field="http-header"]') === null).toBe(true);
		await act(async () => buttonByText(form, "Header").click());
		await flush();
		const header = form.querySelector<HTMLInputElement>('[data-secret-field="http-header"]')!;
		const origins = form.querySelector<HTMLInputElement>('[data-secret-field="http-origins"]')!;
		setInput(header, "X-API-Key");
		setInput(origins, "https://api.example.com, https://admin.example.com");
		await act(async () => form.requestSubmit());
		await waitFor(() => fake.calls("secret.set").length === 1, "secret.set http");
		expect(fake.calls("secret.set")).toEqual([
			{
				name: "HTTP_API",
				value: "sk-http-value-1234",
				delivery: "http",
				http: {
					scheme: "header",
					header: "X-API-Key",
					origins: ["https://api.example.com", "https://admin.example.com"],
				},
			},
		]);
		await waitFor(() => scope.querySelector('form[data-secret-form="add"]') === null, "form closed");
		const row = scope.querySelector<HTMLElement>('[data-secret-name="HTTP_API"]')!;
		expect(row.querySelector(".gui-secret-row-meta-line")?.textContent).toContain("HTTP 注入（Header）");
		expect(scope.innerHTML).not.toContain("sk-http-value-1234");
	});

	test("添加 Basic HTTP 密钥发送 username，Bearer 不发送多余用户名", async () => {
		const fake = new FakeRpc();
		fake.responses.set("secret.status", { mode: "encrypted", count: 0, protectedBy: "key-file", locked: false });
		fake.responses.set("secret.list", { entries: [], count: 0 });
		fake.responses.set("secret.mcpGrants", { servers: [] });
		fake.responses.set("secret.set", {
			entry: secretEntry({ name: "HTTP_BASIC" }),
		});
		const scope = await mount(fake);
		await act(async () => buttonByText(scope, "添加密钥").click());
		const form = scope.querySelector<HTMLFormElement>('form[data-secret-form="add"]')!;
		setInput(form.querySelector<HTMLInputElement>('[data-secret-field="name"]')!, "HTTP_BASIC");
		setInput(form.querySelector<HTMLInputElement>('[data-secret-field="value"]')!, "sk-http-value-1234");
		await act(async () => buttonByText(form, "HTTP 注入").click());
		await flush();
		await act(async () => buttonByText(form, "Basic").click());
		await flush();
		setInput(form.querySelector<HTMLInputElement>('[data-secret-field="http-username"]')!, "alice");
		setInput(form.querySelector<HTMLInputElement>('[data-secret-field="http-origins"]')!, "https://api.example.com");
		await act(async () => form.requestSubmit());
		await waitFor(() => fake.calls("secret.set").length === 1, "secret.set basic");
		expect(fake.calls("secret.set")[0]).toMatchObject({
			delivery: "http",
			http: { scheme: "basic", username: "alice", origins: ["https://api.example.com"] },
		});
	});

	test("锁定态下添加/编辑动作禁用，HTTP 配置表单不可进入", async () => {
		const fake = new FakeRpc();
		fake.responses.set("secret.status", {
			mode: "encrypted",
			count: 1,
			protectedBy: "passphrase",
			locked: true,
			reason: "missing-passphrase",
		});
		fake.responses.set("secret.list", {
			entries: [
				secretEntry({
					name: "HTTP_API",
					kind: "secret",
					delivery: "http",
					http: { scheme: "bearer", origins: ["https://api.example.com"] },
				}),
			],
			count: 1,
		});
		fake.responses.set("secret.mcpGrants", { servers: [] });
		const scope = await mount(fake);
		expect(buttonByText(scope, "添加密钥").disabled).toBe(true);
		expect(buttonByText(scope, "添加登录").disabled).toBe(true);
		expect(scope.querySelector<HTMLButtonElement>('[data-secret-action="replace"]')?.disabled).toBe(true);
		expect(scope.querySelector('form[data-secret-form="add"]') === null).toBe(true);
	});
});

function cardEntry(overrides: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		name: "VISA_PERSONAL",
		purpose: "买书",
		scope: "all",
		kind: "card",
		bots: "all",
		card: { brand: "visa", last4: "4242", expMonth: 12, expYear: 2028, name: "LI LEI", billing: "HOME" },
		delivery: "env",
		createdAt: 1,
		updatedAt: 1,
		...overrides,
	};
}

function contactEntry(overrides: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		name: "HOME_ADDRESS",
		purpose: "收货",
		scope: "all",
		kind: "contact",
		bots: "all",
		contact: { name: "Li Lei", hasAddress: true, hasPhone: false, hasEmail: true },
		delivery: "env",
		createdAt: 1,
		updatedAt: 1,
		...overrides,
	};
}

describe("保险库：支付卡与联系人（W510）", () => {
	test("添加支付卡：Luhn 本地校验、品牌随号显示、选择账单联系人后提交 kind:card", async () => {
		const fake = new FakeRpc();
		fake.responses.set("secret.status", { mode: "encrypted", count: 1, protectedBy: "key-file", locked: false });
		fake.responses.set("secret.list", { entries: [contactEntry()], count: 1 });
		fake.responses.set("secret.mcpGrants", { servers: [] });
		fake.responses.set("secret.set", { entry: cardEntry() });

		const scope = await mount(fake);
		await act(async () => scope.querySelector<HTMLButtonElement>('[data-secret-action="add-card"]')?.click());
		const form = scope.querySelector<HTMLFormElement>('form[data-secret-form="card"]')!;
		expect(form !== null).toBe(true);
		expect(scope.querySelectorAll("[data-secret-name]")).toHaveLength(0);
		expect(buttonByText(scope, "添加支付卡").disabled).toBe(true);
		// Number and CVC are masked inputs; there is no reveal toggle on this page.
		expect(form.querySelector<HTMLInputElement>('[data-secret-field="card-number"]')?.type).toBe("password");
		expect(form.querySelector<HTMLInputElement>('[data-secret-field="card-cvc"]')?.type).toBe("password");
		setInput(form.querySelector<HTMLInputElement>('[data-secret-field="card-name"]')!, "VISA_PERSONAL");
		setInput(form.querySelector<HTMLInputElement>('[data-secret-field="card-exp-month"]')!, "12");
		setInput(form.querySelector<HTMLInputElement>('[data-secret-field="card-exp-year"]')!, "2028");
		setInput(form.querySelector<HTMLInputElement>('[data-secret-field="card-purpose"]')!, "买书");

		// A Luhn-invalid number is refused locally without a request.
		setInput(form.querySelector<HTMLInputElement>('[data-secret-field="card-number"]')!, "4242 4242 4242 4241");
		await act(async () => form.requestSubmit());
		await waitFor(() => (scope.textContent ?? "").includes("请输入有效卡号"), "luhn error");
		expect(fake.calls("secret.set")).toEqual([]);

		// A valid number shows the detected brand.
		setInput(form.querySelector<HTMLInputElement>('[data-secret-field="card-number"]')!, "4242 4242 4242 4242");
		expect(form.textContent).toContain("识别为 Visa");
		setInput(form.querySelector<HTMLInputElement>('[data-secret-field="card-cvc"]')!, "123");
		setInput(form.querySelector<HTMLInputElement>('[data-secret-field="card-holder"]')!, "LI LEI");
		// Pick the billing contact from the shared select (HOME is the one saved contact).
		// With one saved contact the shared picker is a two-option Segmented toggle.
		const billingRadio = [...form.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(radio =>
			(radio.textContent ?? "").includes("HOME_ADDRESS"),
		);
		expect(billingRadio !== undefined).toBe(true);
		await act(async () => billingRadio?.click());
		expect(billingRadio?.getAttribute("aria-checked")).toBe("true");
		await act(async () => form.requestSubmit());
		await waitFor(() => fake.calls("secret.set").length === 1, "secret.set card");
		expect(fake.calls("secret.set")).toEqual([
			{
				name: "VISA_PERSONAL",
				purpose: "买书",
				kind: "card",
				card: {
					number: "4242424242424242",
					expMonth: 12,
					expYear: 2028,
					cvc: "123",
					name: "LI LEI",
					billing: "HOME_ADDRESS",
				},
			},
		]);
		await waitFor(() => scope.querySelector('form[data-secret-form="card"]') === null, "card form closed");
		expect(scope.innerHTML).not.toContain("4242424242424242");
		expect(scope.textContent).not.toContain("4242 4242");
	});

	test("添加支付卡本地校验：有效期、CVC 与空字段都不发 secret.set", async () => {
		const fake = new FakeRpc();
		fake.responses.set("secret.status", { mode: "encrypted", count: 0, protectedBy: "key-file", locked: false });
		fake.responses.set("secret.list", { entries: [], count: 0 });
		fake.responses.set("secret.mcpGrants", { servers: [] });
		const scope = await mount(fake);
		await act(async () => scope.querySelector<HTMLButtonElement>('[data-secret-action="add-card"]')?.click());
		const form = scope.querySelector<HTMLFormElement>('form[data-secret-form="card"]')!;
		// No billing contacts: the select only offers None.
		expect(form.querySelector(".gui-select-trigger")?.textContent).toContain("不使用");
		setInput(form.querySelector<HTMLInputElement>('[data-secret-field="card-name"]')!, "VISA_PERSONAL");
		setInput(form.querySelector<HTMLInputElement>('[data-secret-field="card-number"]')!, "4242424242424242");
		await act(async () => form.requestSubmit());
		await waitFor(() => (scope.textContent ?? "").includes("请填写有效期"), "expiry required");
		setInput(form.querySelector<HTMLInputElement>('[data-secret-field="card-exp-month"]')!, "12");
		setInput(form.querySelector<HTMLInputElement>('[data-secret-field="card-exp-year"]')!, "2028");
		setInput(form.querySelector<HTMLInputElement>('[data-secret-field="card-cvc"]')!, "12");
		await act(async () => form.requestSubmit());
		await waitFor(() => (scope.textContent ?? "").includes("安全码应为 3–4 位数字"), "cvc invalid");
		expect(fake.calls("secret.set")).toEqual([]);
		setInput(form.querySelector<HTMLInputElement>('[data-secret-field="card-cvc"]')!, "1234");
		fake.responses.set("secret.set", { entry: cardEntry() });
		await act(async () => form.requestSubmit());
		await waitFor(() => fake.calls("secret.set").length === 1, "secret.set card after fix");
		expect((fake.calls("secret.set")[0] as { card?: { cvc?: string } }).card?.cvc).toBe("1234");
	});

	test("添加联系人：九字段、至少一项非空、提交 kind:contact 并刷新列表", async () => {
		const fake = new FakeRpc();
		fake.responses.set("secret.status", { mode: "encrypted", count: 0, protectedBy: "key-file", locked: false });
		fake.responses.set("secret.list", { entries: [], count: 0 });
		fake.responses.set("secret.mcpGrants", { servers: [] });
		fake.responses.set("secret.set", { entry: contactEntry() });
		const scope = await mount(fake);
		await act(async () => scope.querySelector<HTMLButtonElement>('[data-secret-action="add-contact"]')?.click());
		const form = scope.querySelector<HTMLFormElement>('form[data-secret-form="contact"]')!;
		expect(form !== null).toBe(true);
		for (const key of ["name", "line1", "line2", "city", "region", "postalCode", "country", "phone", "email"]) {
			expect(form.querySelector(`[data-secret-field="contact-${key}"]`) !== null).toBe(true);
		}
		setInput(form.querySelector<HTMLInputElement>('[data-secret-field="contact-entry-name"]')!, "HOME_ADDRESS");
		await act(async () => form.requestSubmit());
		await waitFor(() => (scope.textContent ?? "").includes("至少填写一项联系人信息"), "contact needs one");
		expect(fake.calls("secret.set")).toEqual([]);

		setInput(form.querySelector<HTMLInputElement>('[data-secret-field="contact-name"]')!, "Li Lei");
		setInput(form.querySelector<HTMLInputElement>('[data-secret-field="contact-line1"]')!, "No. 1 Main Street");
		setInput(form.querySelector<HTMLInputElement>('[data-secret-field="contact-city"]')!, "Beijing");
		setInput(form.querySelector<HTMLInputElement>('[data-secret-field="contact-postalCode"]')!, "100000");
		setInput(form.querySelector<HTMLInputElement>('[data-secret-field="contact-email"]')!, "lilei@example.com");
		setInput(form.querySelector<HTMLInputElement>('[data-secret-field="contact-purpose"]')!, "收货");
		await act(async () => form.requestSubmit());
		await waitFor(() => fake.calls("secret.set").length === 1, "secret.set contact");
		expect(fake.calls("secret.set")).toEqual([
			{
				name: "HOME_ADDRESS",
				purpose: "收货",
				kind: "contact",
				contact: {
					name: "Li Lei",
					line1: "No. 1 Main Street",
					city: "Beijing",
					postalCode: "100000",
					email: "lilei@example.com",
				},
			},
		]);
		await waitFor(() => scope.querySelector('form[data-secret-form="contact"]') === null, "contact form closed");
	});

	test("筛选、行摘要与搜索：全部/登录/密钥/卡片/联系人计数，卡片行 brand·last4·有效期，联系人行摘要", async () => {
		const fake = new FakeRpc();
		fake.responses.set("secret.status", { mode: "encrypted", count: 4, protectedBy: "key-file", locked: false });
		fake.responses.set("secret.list", {
			entries: [
				secretEntry({ name: "GITHUB_TOKEN", kind: "secret" }),
				loginEntry({ name: "ACME_PORTAL", bots: "all" }),
				cardEntry(),
				contactEntry(),
			],
			count: 4,
		});
		fake.responses.set("secret.mcpGrants", { servers: [] });
		const scope = await mount(fake);
		const radios = [...scope.querySelectorAll<HTMLButtonElement>('.gui-secret-filter [role="radio"]')];
		expect(radios.map(radio => radio.textContent?.trim())).toEqual([
			"全部 · 4",
			"登录 · 1",
			"密钥 · 1",
			"卡片 · 1",
			"联系人 · 1",
		]);
		const names = (): Array<string | undefined> =>
			[...scope.querySelectorAll<HTMLElement>("[data-secret-name]")].map(node => node.dataset.secretName);
		await act(async () => radios[3]?.click());
		expect(names()).toEqual(["VISA_PERSONAL"]);
		const cardRow = scope.querySelector<HTMLElement>('[data-secret-name="VISA_PERSONAL"]')!;
		expect(cardRow.dataset.secretKind).toBe("card");
		expect(cardRow.dataset.secretBrand).toBe("visa");
		expect(cardRow.dataset.secretLast4).toBe("4242");
		const cardMeta = cardRow.querySelector(".gui-secret-row-meta-line")?.textContent ?? "";
		expect(cardMeta).toContain("Visa •••• 4242 · 有效至 12/2028");
		expect(cardMeta).toContain("LI LEI");
		expect(cardMeta).toContain("账单：HOME");
		expect(scope.textContent).not.toContain("4242424242424242");
		await act(async () => radios[4]?.click());
		expect(names()).toEqual(["HOME_ADDRESS"]);
		const contactRow = scope.querySelector<HTMLElement>('[data-secret-name="HOME_ADDRESS"]')!;
		expect(contactRow.dataset.secretKind).toBe("contact");
		expect(contactRow.querySelector(".gui-secret-row-meta-line")?.textContent).toContain("Li Lei · 有地址 · 有邮箱");
		await act(async () => radios[0]?.click());
		expect(names()).toHaveLength(4);

		const search = scope.querySelector<HTMLInputElement>(".gui-search-input")!;
		await act(async () => setInput(search, "4242"));
		expect(names()).toEqual(["VISA_PERSONAL"]);
		await act(async () => setInput(search, "HOME"));
		expect(names()).toEqual(["VISA_PERSONAL", "HOME_ADDRESS"]);
		await act(async () => setInput(search, "Li Lei"));
		// The card's holder name and the contact's name both match "Li Lei".
		expect(names()).toEqual(["VISA_PERSONAL", "HOME_ADDRESS"]);
		await act(async () => setInput(search, "HOME_ADDRESS"));
		expect(names()).toEqual(["HOME_ADDRESS"]);
		await act(async () => setInput(search, "有地址"));
		expect(names()).toEqual(["HOME_ADDRESS"]);
		await act(async () => setInput(search, "Visa"));
		expect(names()).toEqual(["VISA_PERSONAL"]);
		await act(async () => setInput(search, ""));
		expect(names()).toHaveLength(4);
	});

	test("编辑/授权面板：支付卡改有效期/持卡人/账单联系人（非敏感元数据），不改卡号与安全码", async () => {
		const fake = new FakeRpc();
		fake.responses.set("secret.status", { mode: "encrypted", count: 2, protectedBy: "key-file", locked: false });
		fake.responses.set("secret.list", { entries: [cardEntry(), contactEntry()], count: 2 });
		fake.responses.set("secret.mcpGrants", { servers: [] });
		fake.responses.set("secret.update", {
			entry: cardEntry({
				card: { brand: "visa", last4: "4242", expMonth: 5, expYear: 2031, name: "", billing: "HOME" },
			}),
		});
		const scope = await mount(fake);
		await act(async () =>
			scope
				.querySelector<HTMLButtonElement>('[data-secret-name="VISA_PERSONAL"] [data-secret-action="edit"]')
				?.click(),
		);
		const panel = scope.querySelector<HTMLFormElement>('form[data-secret-edit-form="VISA_PERSONAL"]')!;
		expect(panel !== null).toBe(true);
		expect(panel.querySelector<HTMLInputElement>('[data-secret-field="edit-card-exp-month"]')?.value).toBe("12");
		expect(panel.querySelector<HTMLInputElement>('[data-secret-field="edit-card-exp-year"]')?.value).toBe("2028");
		expect(panel.querySelector<HTMLInputElement>('[data-secret-field="edit-card-holder"]')?.value).toBe("LI LEI");
		expect(panel.querySelector(".gui-select-trigger")?.textContent).toContain("HOME");
		// No card number / CVC field in the edit panel — those change via Replace value.
		expect(panel.querySelector('[data-secret-field="card-number"]') === null).toBe(true);
		expect(panel.textContent).toContain("卡号与安全码不在这里修改");
		setInput(panel.querySelector<HTMLInputElement>('[data-secret-field="edit-card-exp-month"]')!, "5");
		setInput(panel.querySelector<HTMLInputElement>('[data-secret-field="edit-card-exp-year"]')!, "2031");
		setInput(panel.querySelector<HTMLInputElement>('[data-secret-field="edit-card-holder"]')!, "");
		await act(async () => panel.requestSubmit());
		await waitFor(() => fake.calls("secret.update").length === 1, "secret.update card");
		expect(fake.calls("secret.update")).toEqual([
			{ name: "VISA_PERSONAL", bots: "all", card: { expMonth: 5, expYear: 2031, name: "", billing: "HOME" } },
		]);
		await waitFor(() => scope.querySelector("[data-secret-edit-form]") === null, "panel closed");
		expect(
			scope.querySelector<HTMLElement>('[data-secret-name="VISA_PERSONAL"] .gui-secret-row-meta-line')?.textContent,
		).toContain("有效至 05/2031");
	});

	test("编辑/授权面板：联系人字段留空保留、勾选清除即删、全部清除被本地拦截", async () => {
		const fake = new FakeRpc();
		fake.responses.set("secret.status", { mode: "encrypted", count: 1, protectedBy: "key-file", locked: false });
		fake.responses.set("secret.list", { entries: [contactEntry()], count: 1 });
		fake.responses.set("secret.mcpGrants", { servers: [] });
		fake.responses.set("secret.update", {
			entry: contactEntry({ contact: { name: "Li Lei", hasAddress: true, hasPhone: false, hasEmail: true } }),
		});
		const scope = await mount(fake);
		await act(async () =>
			scope
				.querySelector<HTMLButtonElement>('[data-secret-name="HOME_ADDRESS"] [data-secret-action="edit"]')
				?.click(),
		);
		const panel = scope.querySelector<HTMLFormElement>('form[data-secret-edit-form="HOME_ADDRESS"]')!;
		expect(panel.querySelectorAll("[data-secret-contact-row]")).toHaveLength(9);
		expect(panel.querySelector<HTMLInputElement>('[data-secret-field="edit-contact-city"]')?.placeholder).toBe(
			"保留原值",
		);
		setInput(panel.querySelector<HTMLInputElement>('[data-secret-field="edit-contact-city"]')!, "Shanghai");
		await act(async () =>
			panel.querySelector<HTMLButtonElement>('[data-secret-field="edit-contact-clear-phone"]')?.click(),
		);
		expect(
			panel
				.querySelector<HTMLButtonElement>('[data-secret-field="edit-contact-clear-phone"]')
				?.getAttribute("aria-checked"),
		).toBe("true");
		await act(async () => panel.requestSubmit());
		await waitFor(() => fake.calls("secret.update").length === 1, "secret.update contact");
		expect(fake.calls("secret.update")).toEqual([
			{ name: "HOME_ADDRESS", bots: "all", contact: { city: "Shanghai", phone: "" } },
		]);
		await waitFor(() => scope.querySelector("[data-secret-edit-form]") === null, "panel closed");
		expect(scope.textContent).not.toContain("Shanghai");
	});

	test("编辑/授权面板：联系人把九项全部勾选清除时本地拒绝，不发 secret.update", async () => {
		const fake = new FakeRpc();
		fake.responses.set("secret.status", { mode: "encrypted", count: 1, protectedBy: "key-file", locked: false });
		fake.responses.set("secret.list", { entries: [contactEntry()], count: 1 });
		fake.responses.set("secret.mcpGrants", { servers: [] });
		const scope = await mount(fake);
		await act(async () =>
			scope
				.querySelector<HTMLButtonElement>('[data-secret-name="HOME_ADDRESS"] [data-secret-action="edit"]')
				?.click(),
		);
		const panel = scope.querySelector<HTMLFormElement>('form[data-secret-edit-form="HOME_ADDRESS"]')!;
		for (const key of ["name", "line1", "line2", "city", "region", "postalCode", "country", "phone", "email"]) {
			await act(async () =>
				panel.querySelector<HTMLButtonElement>(`[data-secret-field="edit-contact-clear-${key}"]`)?.click(),
			);
		}
		await act(async () => panel.requestSubmit());
		await waitFor(() => (scope.textContent ?? "").includes("至少填写一项联系人信息"), "contact all cleared");
		expect(fake.calls("secret.update")).toEqual([]);
	});

	test("替换值：支付卡打开卡表单（预填有效期/持卡人/账单联系人）、联系人打开九字段表单", async () => {
		const fake = new FakeRpc();
		fake.responses.set("secret.status", { mode: "encrypted", count: 2, protectedBy: "key-file", locked: false });
		fake.responses.set("secret.list", { entries: [cardEntry(), contactEntry()], count: 2 });
		fake.responses.set("secret.mcpGrants", { servers: [] });
		fake.responses.set("secret.set", { entry: cardEntry() });
		const scope = await mount(fake);
		await act(async () =>
			scope
				.querySelector<HTMLButtonElement>('[data-secret-name="VISA_PERSONAL"] [data-secret-action="replace"]')
				?.click(),
		);
		let form = scope.querySelector<HTMLFormElement>('form[data-secret-form="card"]')!;
		expect(form !== null).toBe(true);
		expect(form.querySelector<HTMLInputElement>('[data-secret-field="card-exp-month"]')?.value).toBe("12");
		expect(form.querySelector<HTMLInputElement>('[data-secret-field="card-holder"]')?.value).toBe("LI LEI");
		expect(form.querySelector<HTMLInputElement>('[data-secret-field="card-name"]') === null).toBe(true);
		setInput(form.querySelector<HTMLInputElement>('[data-secret-field="card-number"]')!, "4111 1111 1111 1111");
		setInput(form.querySelector<HTMLInputElement>('[data-secret-field="card-cvc"]')!, "456");
		await act(async () => form.requestSubmit());
		await waitFor(() => fake.calls("secret.set").length === 1, "secret.set replace card");
		expect(fake.calls("secret.set")[0]).toMatchObject({
			name: "VISA_PERSONAL",
			kind: "card",
			purpose: "买书",
			card: { number: "4111111111111111", expMonth: 12, expYear: 2028, cvc: "456", name: "LI LEI", billing: "HOME" },
		});
		await waitFor(() => scope.querySelector('form[data-secret-form="card"]') === null, "card form closed");

		await act(async () =>
			scope
				.querySelector<HTMLButtonElement>('[data-secret-name="HOME_ADDRESS"] [data-secret-action="replace"]')
				?.click(),
		);
		form = scope.querySelector<HTMLFormElement>('form[data-secret-form="contact"]')!;
		expect(form !== null).toBe(true);
		expect(form.textContent).toContain("整组联系人字段会用这里填写的值替换");
		setInput(form.querySelector<HTMLInputElement>('[data-secret-field="contact-city"]')!, "Shanghai");
		await act(async () => form.requestSubmit());
		await waitFor(() => fake.calls("secret.set").length === 2, "secret.set replace contact");
		expect(fake.calls("secret.set")[1]).toEqual({
			name: "HOME_ADDRESS",
			purpose: "收货",
			kind: "contact",
			contact: { city: "Shanghai" },
		});
	});

	test("锁定态：添加支付卡、添加联系人与编辑按钮一并禁用", async () => {
		const fake = new FakeRpc();
		fake.responses.set("secret.status", {
			mode: "encrypted",
			count: 2,
			protectedBy: "passphrase",
			locked: true,
			reason: "missing-passphrase",
		});
		fake.responses.set("secret.list", { entries: [cardEntry(), contactEntry()], count: 2 });
		fake.responses.set("secret.mcpGrants", { servers: [] });
		const scope = await mount(fake);
		expect(scope.querySelector<HTMLButtonElement>('[data-secret-action="add-card"]')?.disabled).toBe(true);
		expect(scope.querySelector<HTMLButtonElement>('[data-secret-action="add-contact"]')?.disabled).toBe(true);
		expect(scope.querySelector<HTMLButtonElement>('[data-secret-action="add-login"]')?.disabled).toBe(true);
		const editButtons = [...scope.querySelectorAll<HTMLButtonElement>('[data-secret-action="edit"]')];
		expect(editButtons).toHaveLength(2);
		expect(editButtons.every(button => button.disabled)).toBe(true);
	});
});

describe("保险库：本地代理（W537）", () => {
	const proxyConfig = {
		scheme: "bearer" as const,
		rules: [
			{ host: "api.github.com", pathPrefix: "/v1", methods: ["GET", "POST"] },
			{ host: "uploads.example.com", methods: ["PUT"] },
		],
	};

	test("行显示本地代理交付、规则摘要，不含值", async () => {
		const fake = new FakeRpc();
		fake.responses.set("secret.status", { mode: "encrypted", count: 1, protectedBy: "key-file", locked: false });
		fake.responses.set("secret.list", {
			entries: [
				secretEntry({
					name: "GITHUB_TOKEN",
					kind: "secret",
					delivery: "proxy",
					purpose: "拉取私有仓库",
					proxy: proxyConfig,
				}),
			],
			count: 1,
		});
		fake.responses.set("secret.mcpGrants", { servers: [] });
		const scope = await mount(fake);
		const row = scope.querySelector<HTMLElement>('[data-secret-name="GITHUB_TOKEN"]')!;
		expect(row.dataset.secretDelivery).toBe("proxy");
		expect(row.dataset.secretProxy).toBe("true");
		expect(row.dataset.secretProxyRules).toBe("api.github.com /v1/* · GET,POST +1");
		const meta = row.querySelector(".gui-secret-row-meta-line")?.textContent ?? "";
		expect(meta).toContain("本地代理");
		expect(meta).toContain("拉取私有仓库");
		expect(row.querySelector("[data-secret-proxy-rules-line]")?.textContent).toBe(
			"规则：api.github.com /v1/* · GET,POST +1",
		);
		expect(scope.innerHTML).not.toContain("ghp_SECRET");
	});

	test("添加本地代理密钥：规则多选、增删规则、说明文字与完整 proxy 配置提交", async () => {
		const fake = new FakeRpc();
		const entry = secretEntry({
			name: "GITHUB_TOKEN",
			kind: "secret",
			delivery: "proxy",
			proxy: {
				scheme: "bearer",
				rules: [
					{ host: "api.github.com", pathPrefix: "/v1", methods: ["GET", "POST"] },
					{ host: "uploads.example.com", methods: ["GET"] },
				],
			},
		});
		fake.responses.set("secret.status", { mode: "encrypted", count: 0, protectedBy: "key-file", locked: false });
		fake.responses.set("secret.list", { entries: [], count: 0 });
		fake.responses.set("secret.mcpGrants", { servers: [] });
		fake.responses.set("secret.set", { entry });
		const scope = await mount(fake);
		await act(async () => buttonByText(scope, "添加密钥").click());
		const form = scope.querySelector<HTMLFormElement>('form[data-secret-form="add"]')!;
		expect(form.querySelector("[data-secret-proxy-editor]") === null).toBe(true);
		setInput(form.querySelector<HTMLInputElement>('[data-secret-field="name"]')!, "GITHUB_TOKEN");
		setInput(form.querySelector<HTMLInputElement>('[data-secret-field="value"]')!, "ghp_proxy_value_1234");
		await act(async () => buttonByText(form, "本地代理").click());
		await flush();
		const editor = form.querySelector<HTMLElement>('[data-secret-proxy-editor="add"]')!;
		expect(editor !== null).toBe(true);
		expect(editor.textContent).toContain("HTTPS_PROXY");
		expect(editor.textContent).toContain("mTLS");
		expect(editor.querySelector("[data-secret-proxy-note]")?.textContent).toContain("不改系统信任库");
		// Rule 0: host + path + GET (default) + POST.
		setInput(
			editor.querySelector<HTMLInputElement>('[data-secret-field="add-proxy-rule-0-host"]')!,
			"API.GitHub.com.",
		);
		setInput(editor.querySelector<HTMLInputElement>('[data-secret-field="add-proxy-rule-0-path"]')!, "/v1/");
		await act(async () => editor.querySelector<HTMLButtonElement>('[data-secret-proxy-method="POST"]')!.click());
		await flush();
		// Add a second rule, then remove it and add it again to exercise both controls.
		await act(async () => editor.querySelector<HTMLButtonElement>("[data-secret-proxy-add-rule]")!.click());
		await flush();
		expect(editor.querySelectorAll("[data-secret-proxy-rule]").length).toBe(2);
		await act(async () => editor.querySelector<HTMLButtonElement>('[data-secret-proxy-remove-rule="1"]')!.click());
		await flush();
		expect(editor.querySelectorAll("[data-secret-proxy-rule]").length).toBe(1);
		await act(async () => editor.querySelector<HTMLButtonElement>("[data-secret-proxy-add-rule]")!.click());
		await flush();
		setInput(
			editor.querySelector<HTMLInputElement>('[data-secret-field="add-proxy-rule-1-host"]')!,
			"uploads.example.com",
		);
		await act(async () => form.requestSubmit());
		await waitFor(() => fake.calls("secret.set").length === 1, "secret.set proxy");
		expect(fake.calls("secret.set")).toEqual([
			{
				name: "GITHUB_TOKEN",
				value: "ghp_proxy_value_1234",
				delivery: "proxy",
				proxy: {
					scheme: "bearer",
					rules: [
						{ host: "api.github.com", pathPrefix: "/v1", methods: ["GET", "POST"] },
						{ host: "uploads.example.com", methods: ["GET"] },
					],
				},
			},
		]);
		await waitFor(() => scope.querySelector('form[data-secret-form="add"]') === null, "form closed");
		expect(scope.innerHTML).not.toContain("ghp_proxy_value_1234");
		const row = scope.querySelector<HTMLElement>('[data-secret-name="GITHUB_TOKEN"]')!;
		expect(row.dataset.secretProxy).toBe("true");
	});

	test("代理配置本地校验：host/路径/方法/Header 行内报错并阻止提交，修正后提交 Header 方案", async () => {
		const fake = new FakeRpc();
		const entry = secretEntry({
			name: "API_TOKEN",
			kind: "secret",
			delivery: "proxy",
			proxy: { scheme: "header", header: "X-API-Key", rules: [{ host: "api.github.com", methods: ["GET"] }] },
		});
		fake.responses.set("secret.status", { mode: "encrypted", count: 0, protectedBy: "key-file", locked: false });
		fake.responses.set("secret.list", { entries: [], count: 0 });
		fake.responses.set("secret.mcpGrants", { servers: [] });
		fake.responses.set("secret.set", { entry });
		const scope = await mount(fake);
		await act(async () => buttonByText(scope, "添加密钥").click());
		const form = scope.querySelector<HTMLFormElement>('form[data-secret-form="add"]')!;
		setInput(form.querySelector<HTMLInputElement>('[data-secret-field="name"]')!, "API_TOKEN");
		setInput(form.querySelector<HTMLInputElement>('[data-secret-field="value"]')!, "api_proxy_value_1234");
		await act(async () => buttonByText(form, "本地代理").click());
		await flush();
		const editor = form.querySelector<HTMLElement>('[data-secret-proxy-editor="add"]')!;
		setInput(
			editor.querySelector<HTMLInputElement>('[data-secret-field="add-proxy-rule-0-host"]')!,
			"https://api.github.com",
		);
		setInput(editor.querySelector<HTMLInputElement>('[data-secret-field="add-proxy-rule-0-path"]')!, "v1");
		await act(async () => editor.querySelector<HTMLButtonElement>('[data-secret-proxy-method="GET"]')!.click());
		await flush();
		await act(async () => form.requestSubmit());
		await flush();
		expect(fake.calls("secret.set").length).toBe(0);
		const rowError = editor.querySelector("[data-secret-proxy-rule-error='0']")?.textContent ?? "";
		expect(rowError).toContain("精确的公共域名");
		expect(rowError).toContain("路径前缀要以 / 开头");
		expect(rowError).toContain("至少选择一种方法");
		expect(editor.querySelector('[data-secret-field="add-proxy-rule-0-host"]')?.getAttribute("aria-invalid")).toBe(
			"true",
		);
		expect(form.querySelector(".gui-secret-form-error")?.textContent).not.toBe("");

		// Fix the rule, switch to Header, submit without the header name → inline error.
		setInput(
			editor.querySelector<HTMLInputElement>('[data-secret-field="add-proxy-rule-0-host"]')!,
			"api.github.com",
		);
		setInput(editor.querySelector<HTMLInputElement>('[data-secret-field="add-proxy-rule-0-path"]')!, "/v1");
		await act(async () => editor.querySelector<HTMLButtonElement>('[data-secret-proxy-method="GET"]')!.click());
		await flush();
		await act(async () => buttonByText(editor, "Header").click());
		await flush();
		await act(async () => form.requestSubmit());
		await flush();
		expect(fake.calls("secret.set").length).toBe(0);
		expect(editor.querySelector("[data-secret-proxy-error='header']")?.textContent).toContain("请填写 Header 名");
		setInput(editor.querySelector<HTMLInputElement>('[data-secret-field="add-proxy-header"]')!, "X-API-Key");
		await act(async () => form.requestSubmit());
		await waitFor(() => fake.calls("secret.set").length === 1, "secret.set header proxy");
		expect(fake.calls("secret.set")[0]).toMatchObject({
			name: "API_TOKEN",
			delivery: "proxy",
			proxy: {
				scheme: "header",
				header: "X-API-Key",
				rules: [{ host: "api.github.com", pathPrefix: "/v1", methods: ["GET"] }],
			},
		});
	});

	test("替换预填与编辑/授权面板改 proxy 配置不改值；登录与外部来源条目不出现代理选项", async () => {
		const fake = new FakeRpc();
		fake.responses.set("secret.status", { mode: "encrypted", count: 1, protectedBy: "key-file", locked: false });
		fake.responses.set("secret.list", {
			entries: [
				secretEntry({ name: "GITHUB_TOKEN", kind: "secret", delivery: "proxy", proxy: proxyConfig }),
				secretEntry({
					name: "CORP_SSO",
					kind: "login",
					delivery: "env",
					login: {
						site: "sso.example.com",
						hosts: ["sso.example.com"],
						exactHost: false,
						username: "alice",
						hasTotp: false,
					},
				}),
				secretEntry({
					name: "OP_SECRET",
					kind: "secret",
					delivery: "env",
					readOnly: true,
					source: { provider: "onepassword", label: "1Password", vault: "Private" },
				}),
			],
			count: 3,
		});
		fake.responses.set("secret.mcpGrants", { servers: [] });
		fake.responses.set("bot.list", [{ id: "hagen", name: "Hagen" }]);
		const updated = secretEntry({
			name: "GITHUB_TOKEN",
			kind: "secret",
			delivery: "proxy",
			proxy: {
				...proxyConfig,
				rules: [
					{ host: "api.github.com", pathPrefix: "/v2", methods: ["GET", "POST"] },
					{ host: "uploads.example.com", methods: ["PUT"] },
				],
			},
		});
		fake.responses.set("secret.update", { entry: updated });
		const scope = await mount(fake);

		// Replace form prefilled from the stored proxy config.
		const row = scope.querySelector<HTMLElement>('[data-secret-name="GITHUB_TOKEN"]')!;
		await act(async () => row.querySelector<HTMLButtonElement>('[data-secret-action="replace"]')!.click());
		await flush();
		const replaceForm = scope.querySelector<HTMLFormElement>('form[data-secret-form="replace"]')!;
		expect(
			replaceForm.querySelector<HTMLInputElement>('[data-secret-field="replace-proxy-rule-0-host"]')?.value,
		).toBe("api.github.com");
		expect(
			replaceForm.querySelector<HTMLInputElement>('[data-secret-field="replace-proxy-rule-0-path"]')?.value,
		).toBe("/v1");
		await act(async () => buttonByText(replaceForm, "取消").click());
		await flush();

		// Edit panel: change path, add POST, save → secret.update carries proxy only (no value).
		const editRow = scope.querySelector<HTMLElement>('[data-secret-name="GITHUB_TOKEN"]')!;
		await act(async () => editRow.querySelector<HTMLButtonElement>('[data-secret-action="edit"]')!.click());
		await flush();
		const editForm = scope.querySelector<HTMLFormElement>('form[data-secret-edit-form="GITHUB_TOKEN"]')!;
		expect(editForm !== null).toBe(true);
		const editor = editForm.querySelector<HTMLElement>('[data-secret-proxy-editor="edit"]')!;
		expect(editor !== null).toBe(true);
		expect(editor.querySelector<HTMLInputElement>('[data-secret-field="edit-proxy-rule-0-host"]')?.value).toBe(
			"api.github.com",
		);
		setInput(editor.querySelector<HTMLInputElement>('[data-secret-field="edit-proxy-rule-0-path"]')!, "/v2");
		await flush();
		await act(async () => editForm.requestSubmit());
		await waitFor(() => fake.calls("secret.update").length === 1, "secret.update proxy");
		expect(fake.calls("secret.update")).toEqual([
			{
				name: "GITHUB_TOKEN",
				bots: "all",
				proxy: {
					scheme: "bearer",
					rules: [
						{ host: "api.github.com", pathPrefix: "/v2", methods: ["GET", "POST"] },
						{ host: "uploads.example.com", methods: ["PUT"] },
					],
				},
			},
		]);
		expect("value" in (fake.calls("secret.update")[0] as Record<string, unknown>)).toBe(false);

		// Login edit and provider edit never grow a proxy editor.
		const loginRow = scope.querySelector<HTMLElement>('[data-secret-name="CORP_SSO"]')!;
		await act(async () => loginRow.querySelector<HTMLButtonElement>('[data-secret-action="edit"]')!.click());
		await flush();
		const loginEdit = scope.querySelector<HTMLFormElement>('form[data-secret-edit-form="CORP_SSO"]')!;
		expect(loginEdit.querySelector("[data-secret-proxy-editor]") === null).toBe(true);
		await act(async () => buttonByText(loginEdit, "取消").click());
		await flush();
		const providerRow = scope.querySelector<HTMLElement>('[data-secret-name="OP_SECRET"]')!;
		await act(async () => providerRow.querySelector<HTMLButtonElement>('[data-secret-action="edit"]')!.click());
		await flush();
		const providerEdit = scope.querySelector<HTMLFormElement>('form[data-secret-edit-form="OP_SECRET"]')!;
		expect(providerEdit.querySelector("[data-secret-proxy-editor]") === null).toBe(true);
		expect(providerEdit.textContent).not.toContain("本地代理配置");
	});

	test("代理使用记录：调用 secret.proxyUses，仅显示时间/凭证/host/方法/结果/来源摘要，不泄露额外字段", async () => {
		const fake = new FakeRpc();
		fake.responses.set("secret.status", { mode: "encrypted", count: 1, protectedBy: "key-file", locked: false });
		fake.responses.set("secret.list", { entries: [], count: 0 });
		fake.responses.set("secret.mcpGrants", { servers: [] });
		fake.responses.set("secret.proxyUses", {
			uses: [
				{
					ts: Date.UTC(2026, 11, 19, 1, 2, 3),
					entryName: "GITHUB_TOKEN",
					host: "api.github.com",
					method: "GET",
					outcome: "injected",
					botName: "Hagen",
					sessionId: "abcdef1234567890",
					path: "/v1/secret?token=QUERY_LEAK",
					query: "token=QUERY_LEAK",
					value: "ghp_VALUE_LEAK",
					headers: { Authorization: "Bearer HEADER_LEAK" },
					body: "BODY_LEAK",
				},
				{
					ts: Date.UTC(2026, 11, 19, 1, 3, 4),
					entryName: "API_TOKEN",
					host: "uploads.example.com",
					method: "POST",
					outcome: "denied",
					actorKind: "user",
					sessionId: "sess-99",
				},
			],
		});
		const scope = await mount(fake);
		expect(fake.calls("secret.proxyUses")).toEqual([{ limit: 50 }]);
		const panel = scope.querySelector<HTMLElement>("[data-secret-proxy-uses]")!;
		expect(panel !== null).toBe(true);
		expect(panel.textContent).toContain("代理使用记录");
		expect(panel.textContent).toContain("只读");
		const rows = [...panel.querySelectorAll<HTMLElement>(".gui-secret-proxy-use")];
		expect(rows).toHaveLength(2);
		expect(rows[0]?.dataset.proxyUseEntry).toBe("GITHUB_TOKEN");
		expect(rows[0]?.dataset.proxyUseHost).toBe("api.github.com");
		expect(rows[0]?.dataset.proxyUseMethod).toBe("GET");
		expect(rows[0]?.dataset.proxyUseOutcome).toBe("injected");
		expect(rows[0]?.textContent).toContain("已注入");
		expect(rows[0]?.textContent).toContain("Bot Hagen");
		expect(rows[0]?.textContent).toContain("abcdef12");
		expect(rows[1]?.textContent).toContain("已拒绝");
		expect(rows[1]?.textContent).toContain("我的会话");
		expect(rows[1]?.querySelector("time")?.getAttribute("dateTime")).toBe("2026-12-19T01:03:04.000Z");
		const all = scope.innerHTML;
		expect(all).not.toContain("QUERY_LEAK");
		expect(all).not.toContain("ghp_VALUE_LEAK");
		expect(all).not.toContain("HEADER_LEAK");
		expect(all).not.toContain("BODY_LEAK");
		expect(all).not.toContain("/v1/secret");
	});

	test("使用记录空态与后端未提供时隐藏；编辑/添加表单打开时不显示使用记录", async () => {
		const empty = new FakeRpc();
		empty.responses.set("secret.status", { mode: "encrypted", count: 0, protectedBy: "key-file", locked: false });
		empty.responses.set("secret.list", { entries: [], count: 0 });
		empty.responses.set("secret.mcpGrants", { servers: [] });
		empty.responses.set("secret.proxyUses", { uses: [] });
		const emptyScope = await mount(empty);
		expect(emptyScope.querySelector("[data-secret-proxy-uses]")?.textContent).toContain("还没有代理请求记录");
		await act(async () => buttonByText(emptyScope, "添加密钥").click());
		await flush();
		expect(emptyScope.querySelector("[data-secret-proxy-uses]") === null).toBe(true);

		const legacy = new FakeRpc();
		legacy.responses.set("secret.status", { mode: "encrypted", count: 0, protectedBy: "key-file", locked: false });
		legacy.responses.set("secret.list", { entries: [], count: 0 });
		legacy.responses.set("secret.mcpGrants", { servers: [] });
		const legacyScope = await mount(legacy);
		expect(legacyScope.querySelector("[data-secret-proxy-uses]") === null).toBe(true);
	});
});
