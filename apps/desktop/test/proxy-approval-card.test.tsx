import "./happy-dom-shim"; // MUST be first: installs the DOM globals.
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { setLocale, t } from "@musepi/client-core";
import {
	ProxyApprovalCard,
	type SecretProxyApprovalDecision,
	type SecretProxyApprovalRequest,
	secretProxyApprovalFromPayload,
} from "@musepi/client-core/src/components/ProxyApprovalCard";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

setLocale("zh-CN");
afterAll(() => {
	setLocale("en-US");
});

const roots = new Set<Root>();
afterEach(async () => {
	for (const root of roots) await act(async () => root.unmount());
	roots.clear();
	document.body.innerHTML = "";
});

async function flush(ms = 0): Promise<void> {
	await act(async () => {
		await Bun.sleep(ms);
	});
}

async function mount(node: ReactNode): Promise<HTMLDivElement> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	roots.add(root);
	await act(async () => root.render(node));
	await flush();
	return host;
}

function request(overrides: Partial<SecretProxyApprovalRequest> = {}): SecretProxyApprovalRequest {
	return {
		requestId: "req-proxy-1",
		botName: "Hagen",
		entryName: "GITHUB_TOKEN",
		entryPurpose: "拉取私有仓库",
		method: "POST",
		host: "api.github.com",
		path: "/v1/items",
		proposedRule: { host: "api.github.com", pathPrefix: "/v1", methods: ["POST"] },
		existingRules: [{ host: "api.github.com", pathPrefix: "/v1", methods: ["GET"] }],
		timeoutMs: 120_000,
		...overrides,
	};
}

describe("W537 secretProxyApprovalFromPayload", () => {
	test("strips query/fragment from the display path and normalizes rule fields", () => {
		const parsed = secretProxyApprovalFromPayload({
			requestId: "r1",
			botId: "hagen",
			botName: "Hagen",
			entryName: "GITHUB_TOKEN",
			entryPurpose: "拉取私有仓库",
			method: "post",
			host: "API.GitHub.com",
			path: "/v1/items?token=SECRET#frag",
			proposedRule: { host: "api.github.com", pathPrefix: "/v1?x=1", methods: ["POST", "BOGUS"] },
			existingRules: [{ host: "api.github.com", pathPrefix: "/search?q=secret", methods: ["GET"] }],
			timeoutMs: 120_000,
			value: "ghp_SECRET",
			query: "token=SECRET",
			headers: { Authorization: "Bearer SECRET" },
		});
		expect(parsed?.path).toBe("/v1/items");
		expect(parsed?.method).toBe("POST");
		expect(parsed?.host).toBe("api.github.com");
		expect(parsed?.proposedRule).toEqual({ host: "api.github.com", pathPrefix: "/v1", methods: ["POST"] });
		expect(parsed?.existingRules).toEqual([{ host: "api.github.com", pathPrefix: "/search", methods: ["GET"] }]);
		const text = JSON.stringify(parsed);
		expect(text).not.toContain("SECRET");
		expect(text).not.toContain("token=");
		expect(text).not.toContain("Bearer");
	});

	test("accepts the W536 daemon payload: purpose and createdAt + timeoutMs become the card purpose and expiry", () => {
		const createdAt = 1_700_000_000_000;
		const parsed = secretProxyApprovalFromPayload({
			requestId: "req-wire-1",
			grantId: "grant-1",
			sessionId: "session-a",
			botId: "hagen",
			botName: "Hagen",
			entryName: "GITHUB_TOKEN",
			purpose: "拉取私有仓库与提交发布状态",
			method: "POST",
			host: "api.github.com",
			path: "/v1/items?token=SHOULD_NOT_SURVIVE",
			proposedRule: { host: "api.github.com", pathPrefix: "/v1", methods: ["POST"] },
			timeoutMs: 120_000,
			createdAt,
		});
		expect(parsed?.entryPurpose).toBe("拉取私有仓库与提交发布状态");
		expect(parsed?.expiresAt).toBe(createdAt + 120_000);
		expect(parsed?.timeoutMs).toBe(120_000);
		expect(parsed?.grantId).toBe("grant-1");
		expect(parsed?.sessionId).toBe("session-a");
		expect(parsed?.botId).toBe("hagen");
		expect(parsed?.path).toBe("/v1/items");
		expect(parsed?.proposedRule).toEqual({ host: "api.github.com", pathPrefix: "/v1", methods: ["POST"] });
		expect(JSON.stringify(parsed)).not.toContain("SHOULD_NOT_SURVIVE");
	});

	test("rejects a payload without the essential request identity and caps existing rules", () => {
		expect(secretProxyApprovalFromPayload(null)).toBeNull();
		expect(secretProxyApprovalFromPayload({ entryName: "X", host: "api.example.com", method: "GET" })).toBeNull();
		expect(
			secretProxyApprovalFromPayload({ requestId: "r", entryName: "X", host: "api.example.com", method: "CONNECT" }),
		).toBeNull();
		const many = Array.from({ length: 26 }, (_, index) => ({
			host: `api${index}.example.com`,
			pathPrefix: "/v1",
			methods: ["GET"],
		}));
		const parsed = secretProxyApprovalFromPayload({
			requestId: "r",
			entryName: "X",
			host: "api.example.com",
			method: "GET",
			proposedRule: { host: "api.example.com", pathPrefix: "/v1", methods: ["GET"] },
			existingRules: many,
		});
		expect(parsed?.existingRules).toHaveLength(20);
	});
});

describe("W537 ProxyApprovalCard", () => {
	test("bot card shows title, credential/purpose, method+host+path, proposed/existing rules and safety notes", async () => {
		const scope = await mount(<ProxyApprovalCard request={request()} />);
		const card = scope.querySelector<HTMLElement>("[data-proxy-approval-card]")!;
		expect(card).toBeTruthy();
		expect(card.getAttribute("role")).toBe("alert");
		expect(card.textContent).toContain(
			t("tools.proxyApprovalTitleBot", { bot: "Hagen", entry: "GITHUB_TOKEN", host: "api.github.com" }),
		);
		expect(card.textContent).toContain(t("tools.proxyApprovalCredential"));
		expect(card.textContent).toContain("GITHUB_TOKEN");
		expect(card.textContent).toContain("拉取私有仓库");
		expect(card.querySelector("[data-proxy-request]")?.textContent).toContain("POST");
		expect(card.querySelector("[data-proxy-request]")?.textContent).toContain("https://api.github.com/v1/items");
		expect(card.querySelector("[data-proxy-proposed-rule]")?.textContent).toContain("api.github.com");
		expect(card.querySelector("[data-proxy-proposed-path]")?.textContent).toBe("/v1");
		expect(card.querySelector("[data-proxy-proposed-methods]")?.textContent).toBe("POST");
		expect(card.querySelector("[data-proxy-existing-rules]")?.textContent).toContain("GET");
		expect(card.textContent).toContain(t("tools.proxyApprovalExplanation"));
		expect(card.textContent).toContain(t("tools.proxyApprovalDenyNote"));
		const buttons = [...card.querySelectorAll<HTMLButtonElement>("[data-proxy-approval-action]")];
		expect(buttons.map(button => button.dataset.proxyApprovalAction)).toEqual(["once", "add", "deny"]);
		expect(buttons.map(button => button.textContent?.trim())).toEqual(["仅本次", "加入白名单", "拒绝"]);
		expect(card.querySelectorAll(".gui-btn-primary").length).toBe(1);
	});

	test("each of the three buttons resolves once with the matching decision and disables the rest", async () => {
		for (const decision of ["once", "add", "deny"] as const) {
			const answers: SecretProxyApprovalDecision[] = [];
			const scope = await mount(<ProxyApprovalCard request={request()} onAnswer={value => answers.push(value)} />);
			const button = scope.querySelector<HTMLButtonElement>(`[data-proxy-approval-action="${decision}"]`)!;
			await act(async () => button.click());
			expect(answers).toEqual([decision]);
			const all = [...scope.querySelectorAll<HTMLButtonElement>("[data-proxy-approval-action]")];
			expect(all.every(item => item.disabled)).toBe(true);
			await act(async () => button.click());
			expect(answers).toEqual([decision]);
			for (const root of roots) await act(async () => root.unmount());
			roots.clear();
			document.body.innerHTML = "";
		}
	});

	test("user-session card omits the bot name and shows the live countdown", async () => {
		const scope = await mount(
			<ProxyApprovalCard
				request={request({ botName: undefined, botId: "hagen", expiresAt: 1000 + 90_000 })}
				now={() => 1000}
			/>,
		);
		const text = scope.textContent ?? "";
		expect(text).toContain(t("tools.proxyApprovalTitleUser", { entry: "GITHUB_TOKEN", host: "api.github.com" }));
		expect(text).not.toContain(
			t("tools.proxyApprovalTitleBot", { bot: "Hagen", entry: "GITHUB_TOKEN", host: "api.github.com" }),
		);
		expect(scope.querySelector("[data-proxy-countdown]")?.getAttribute("data-proxy-countdown")).toBe("1:30");
		expect(scope.querySelector("[data-proxy-countdown]")?.textContent).toContain("1:30");
	});

	test("busy disables the choices without calling onAnswer", async () => {
		let calls = 0;
		const scope = await mount(<ProxyApprovalCard request={request()} busy onAnswer={() => calls++} />);
		const button = scope.querySelector<HTMLButtonElement>('[data-proxy-approval-action="once"]')!;
		expect(button.disabled).toBe(true);
		await act(async () => button.click());
		expect(calls).toBe(0);
	});

	test("past-due request renders the timeout state with no actions; live expiry fires onTimeout once", async () => {
		const expired = await mount(
			<ProxyApprovalCard request={request({ expiresAt: 1000 })} now={() => 1000} onTimeout={() => {}} />,
		);
		expect(expired.querySelectorAll("[data-proxy-approval-action]").length).toBe(0);
		expect(expired.querySelector("[data-proxy-timeout]")?.textContent).toContain(t("tools.proxyApprovalTimeout"));
		expect(expired.querySelector("[data-proxy-approval-card]")?.getAttribute("data-proxy-approval-expired")).toBe(
			"true",
		);
		expect(expired.querySelector("[data-proxy-countdown]")?.textContent).toBe(t("tools.proxyApprovalTimesUp"));

		let timeouts = 0;
		const live = await mount(
			<ProxyApprovalCard request={request({ timeoutMs: 40, expiresAt: undefined })} onTimeout={() => timeouts++} />,
		);
		expect(live.querySelectorAll("[data-proxy-approval-action]").length).toBe(3);
		await flush(400);
		expect(timeouts).toBe(1);
		expect(live.querySelectorAll("[data-proxy-approval-action]").length).toBe(0);
		expect(live.querySelector("[data-proxy-timeout]") !== null).toBe(true);
		await flush(300);
		expect(timeouts).toBe(1);
	});

	test("long host, path and credential name wrap without truncating the text nodes", async () => {
		const longHost = "api.very-long-subdomain.enterprise-routing.example.com";
		const longPath = `/v1/organizations/${"segment-".repeat(14)}items`;
		const scope = await mount(
			<ProxyApprovalCard
				request={request({
					botName: "Hagen·统筹·一个很长很长的 Bot 名字用来检查标题折行",
					entryName: "VERY_LONG_CREDENTIAL_NAME_FOR_PRIVATE_REPO_READ_AND_WRITE_ACCESS",
					entryPurpose: "一个很长很长的用途说明，用来检查卡片里正文换行之后是否仍然完整且不横向溢出。",
					host: longHost,
					path: longPath,
					method: "PATCH",
					proposedRule: { host: longHost, pathPrefix: "/v1/organizations", methods: ["PATCH"] },
				})}
			/>,
		);
		const card = scope.querySelector<HTMLElement>("[data-proxy-approval-card]")!;
		expect(card.textContent).toContain(longHost);
		expect(card.textContent).toContain(longPath);
		expect(card.textContent).toContain("VERY_LONG_CREDENTIAL_NAME_FOR_PRIVATE_REPO_READ_AND_WRITE_ACCESS");
		expect(card.querySelector("[data-proxy-request]")?.textContent).toContain(`https://${longHost}${longPath}`);
	});
});
