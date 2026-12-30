import { PromptProvider } from "@musepi/client-core/src/lib/prompt-dialog";
/**
 * W543: Settings → Git repository identity bindings with the real GitSection
 * and CSS.
 *
 *  - before: one repo binding (acme/repo → human) over the active bot account,
 *    showing the override hint, the bound account noreply identity and the
 *    host-active fallback;
 *  - bind: filling the repo URL + account form and clicking "Bind repository"
 *    adds remote:github.com/acme/new;
 *  - clear: clicking "Clear binding" removes the existing binding and shows
 *    the empty state.
 */
import { act } from "react";
import GitSection from "../../src/plugins/settings-git/page";
import type { GuiScenario } from "../gui-probe-helpers";
import { mount, sleep } from "../gui-probe-helpers";

interface Account {
	id: string;
	host: string;
	kind: string;
	apiBase: string | null;
	login?: string;
	userId?: number;
	updatedAt: string;
	active: boolean;
	tokenTail: string;
}

interface Binding {
	key: string;
	kind: "remote" | "path";
	host: string;
	accountId: string;
	createdAt: string;
}

function canonicalKey(repo: string): string {
	const withoutScheme = repo
		.trim()
		.replace(/^(?:https?:\/\/|ssh:\/\/|git:\/\/|git@)/i, "")
		.replace(/^[^@/]+@/, "")
		.replace(/^([^/:]+):\d*/, "$1:");
	const [host, ...rest] = withoutScheme.split("/");
	return `remote:${(host ?? "github.com").replace(/:$/, "").toLowerCase()}/${rest
		.join("/")
		.replace(/\.git$/i, "")
		.toLowerCase()}`;
}

function makeRpc() {
	const accounts: Account[] = [
		{
			id: "github.com/bot",
			host: "github.com",
			kind: "github",
			apiBase: null,
			login: "bot",
			userId: 42,
			updatedAt: "2026-12-19T00:00:00.000Z",
			active: true,
			tokenTail: "…b0t1",
		},
		{
			id: "github.com/human",
			host: "github.com",
			kind: "github",
			apiBase: null,
			login: "human",
			userId: 7,
			updatedAt: "2026-12-18T00:00:00.000Z",
			active: false,
			tokenTail: "…h2m3",
		},
	];
	const activeId = "github.com/bot";
	let bindings: Binding[] = [
		{
			key: "remote:github.com/acme/repo",
			kind: "remote",
			host: "github.com",
			accountId: "github.com/human",
			createdAt: "2026-12-19T00:00:00.000Z",
		},
	];
	const calls: string[] = [];
	const list = () => accounts.map(a => ({ ...a, active: a.id === activeId }));
	const bindingList = () =>
		bindings.map(b => {
			const account = accounts.find(a => a.id === b.accountId);
			return {
				...b,
				accountLogin: account?.login,
				accountActive: account?.id === activeId,
			};
		});
	const rpc = {
		request: async (method: string, params: Record<string, unknown> = {}) => {
			calls.push(method);
			const active = accounts.find(a => a.id === activeId);
			if (method === "github.authStatus") {
				return {
					installed: true,
					authenticated: true,
					login: active?.login,
					email: `${active?.login}@example.com`,
					avatarUrl: `https://github.com/${active?.login}.png`,
					source: "oauth",
					updatedAt: active?.updatedAt,
				};
			}
			if (method === "github.accountList") return { accounts: list() };
			if (method === "github.repoBindingList") return { bindings: bindingList() };
			if (method === "github.repoBindingSet") {
				const account = accounts.find(a => a.id === params.accountId);
				const key = canonicalKey(String(params.repo ?? ""));
				if (account && !bindings.some(b => b.key === key)) {
					bindings.push({
						key,
						kind: "remote",
						host: account.host,
						accountId: account.id,
						createdAt: "2026-12-19T01:00:00.000Z",
					});
				}
				return { ok: true, bindings: bindingList() };
			}
			if (method === "github.repoBindingClear") {
				bindings = bindings.filter(b => b.key !== params.key);
				return { ok: true, cleared: true, key: params.key, bindings: bindingList() };
			}
			if (method === "git.identity") return { name: "Alice", email: "alice@example.com", source: "local" };
			return { ok: true };
		},
	};
	return { rpc: rpc as never, calls };
}

function setNativeValue(input: HTMLInputElement, value: string): void {
	const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
	setter?.call(input, value);
	input.dispatchEvent(new window.Event("input", { bubbles: true }));
}

async function renderScene(root: HTMLElement, action: "none" | "bind" | "clear"): Promise<void> {
	localStorage.clear();
	const ctx = makeRpc();
	(window as unknown as { __W543?: unknown }).__W543 = ctx;
	await mount(
		<PromptProvider>
			<div
				data-w543-git
				style={{
					width: 860,
					padding: "20px 26px 28px",
					background: "var(--color-background)",
					color: "var(--color-text)",
				}}
			>
				<GitSection rpc={ctx.rpc} />
			</div>
		</PromptProvider>,
		root,
	);
	await sleep(260);
	if (action === "bind") {
		await act(async () => {
			const input = root.querySelector<HTMLInputElement>("[data-git-repo-binding-repo]");
			const accountControl = root.querySelector<HTMLElement>("[data-git-repo-binding-account]");
			if (input) setNativeValue(input, "https://github.com/acme/new.git");
			if (accountControl) {
				const humanRadio = [...accountControl.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(r =>
					r.textContent?.includes("human"),
				);
				if (humanRadio) {
					humanRadio.click();
				} else {
					accountControl.querySelector<HTMLButtonElement>("button.gui-select-trigger")?.click();
					await sleep(40);
					const opt = [...document.body.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(o =>
						o.textContent?.includes("human"),
					);
					opt?.click();
				}
			}
			await sleep(60);
			root.querySelector<HTMLButtonElement>("[data-git-repo-binding-set]")?.click();
			await sleep(280);
		});
	}
	if (action === "clear") {
		await act(async () => {
			root.querySelector<HTMLButtonElement>('[data-git-repo-binding-clear="remote:github.com/acme/repo"]')?.click();
			await sleep(260);
		});
	}
}

function readBindings(body: ParentNode) {
	return [...body.querySelectorAll<HTMLElement>("[data-git-repo-binding]")].map(row => ({
		key: row.getAttribute("data-git-repo-binding") ?? "",
		kind: row.getAttribute("data-git-repo-binding-kind") ?? "",
		text: row.textContent?.replace(/\s+/g, " ").trim() ?? "",
		box: row.getBoundingClientRect().toJSON(),
	}));
}

function measure(body: ParentNode) {
	const ctx = (window as unknown as { __W543?: ReturnType<typeof makeRpc> }).__W543;
	const rows = readBindings(body);
	const input = body.querySelector<HTMLInputElement>("[data-git-repo-binding-repo]");
	const select = body.querySelector<HTMLSelectElement>("[data-git-repo-binding-account]");
	const button = body.querySelector<HTMLButtonElement>("[data-git-repo-binding-set]");
	return {
		bindings: rows,
		bindingCount: rows.length,
		boundAccount: rows[0]?.text.includes("@human") ? "human" : "",
		overrideVisible: rows.some(
			row => row.text.includes("Overrides host active @bot") || row.text.includes("主机当前账号 @bot"),
		),
		noreplyVisible: rows.some(row => row.text.includes("7+human@users.noreply.github.com")),
		emptyState:
			body.textContent?.includes("No repository bindings yet") ||
			body.textContent?.includes("还没有仓库绑定") ||
			false,
		fallbackText:
			[...body.querySelectorAll<HTMLElement>(".gui-settings-row-desc")]
				.map(node => node.textContent?.replace(/\s+/g, " ").trim() ?? "")
				.find(text => text.includes("@bot")) ?? "",
		form: {
			hasInput: input !== null,
			hasSelect: select !== null,
			selectOptions: select ? [...select.options].map(option => option.value) : [],
			buttonBox: button?.getBoundingClientRect().toJSON(),
		},
		calls: ctx?.calls ?? [],
	};
}

export default {
	"w543-repo-bindings-before": {
		capture: "[data-w543-git]",
		render: (root: HTMLElement) => renderScene(root, "none"),
		measure,
		expect: {
			bindingCount: 1,
			boundAccount: "human",
			overrideVisible: true,
			noreplyVisible: true,
			emptyState: false,
		},
	},
	"w543-repo-bindings-bind": {
		capture: "[data-w543-git]",
		render: (root: HTMLElement) => renderScene(root, "bind"),
		measure,
		expect: {
			bindingCount: 2,
			boundAccount: "human",
			noreplyVisible: true,
			calls: [
				"github.authStatus",
				"github.accountList",
				"github.repoBindingList",
				"git.identity",
				"github.repoBindingSet",
			],
		},
	},
	"w543-repo-bindings-clear": {
		capture: "[data-w543-git]",
		render: (root: HTMLElement) => renderScene(root, "clear"),
		measure,
		expect: {
			bindingCount: 0,
			emptyState: true,
			calls: [
				"github.authStatus",
				"github.accountList",
				"github.repoBindingList",
				"git.identity",
				"github.repoBindingClear",
			],
		},
	},
} satisfies Record<string, GuiScenario>;
