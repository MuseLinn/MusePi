import { PromptProvider } from "@musepi/client-core/src/lib/prompt-dialog";
/**
 * W528: Settings → Git connected-account rows with the real GitSection and CSS.
 *
 *  - before: bot account active, human row offers "Set active" and every row
 *    has the new "Use for commits" / "Remove" actions;
 *  - after: clicking "Set active" on human moved the active badge and the
 *    header auth card followed the new login;
 *  - identity: clicking "Use for commits" on bot generated the noreply
 *    identity (`42+bot@users.noreply.github.com`) in the identity list.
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

function makeRpc() {
	let accounts: Account[] = [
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
	let activeId = "github.com/bot";
	const calls: string[] = [];
	const list = () => accounts.map(a => ({ ...a, active: a.id === activeId }));
	const rpc = {
		request: async (method: string, params: Record<string, unknown> = {}) => {
			calls.push(method);
			const active = accounts.find(a => a.id === activeId);
			if (method === "github.authStatus") {
				return active
					? {
							installed: true,
							authenticated: true,
							login: active.login,
							email: `${active.login}@example.com`,
							avatarUrl: `https://github.com/${active.login}.png`,
							source: "oauth",
							updatedAt: active.updatedAt,
						}
					: { installed: true, authenticated: false };
			}
			if (method === "github.accountList") return { accounts: list() };
			if (method === "github.accountSetActive") {
				activeId = String(params.id);
				return { ok: true, id: activeId, accounts: list() };
			}
			if (method === "git.identity") return { name: "Alice", email: "alice@example.com", source: "local" };
			return { ok: true };
		},
	};
	return { rpc: rpc as never, calls, getActiveId: () => activeId };
}

async function renderScene(root: HTMLElement, action: "none" | "switch" | "identity"): Promise<void> {
	localStorage.clear();
	const ctx = makeRpc();
	(window as unknown as { __W528?: unknown }).__W528 = ctx;
	await mount(
		<PromptProvider>
			<div
				data-w528-git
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
	if (action === "switch") {
		await act(async () => {
			root.querySelector<HTMLButtonElement>('[data-git-account-set-active="github.com/human"]')?.click();
			await sleep(320);
		});
	}
	if (action === "identity") {
		await act(async () => {
			root.querySelector<HTMLButtonElement>('[data-git-account-use-identity="github.com/bot"]')?.click();
			await sleep(140);
		});
	}
}

function readRows(body: ParentNode) {
	return [...body.querySelectorAll<HTMLElement>("[data-git-account]")].map(row => ({
		id: row.getAttribute("data-git-account") ?? "",
		active: row.getAttribute("data-git-account-active") === "true",
		hasSetActive: row.querySelector("[data-git-account-set-active]") !== null,
		hasUseIdentity: row.querySelector("[data-git-account-use-identity]") !== null,
		text: row.textContent?.replace(/\s+/g, " ").trim() ?? "",
		box: row.getBoundingClientRect().toJSON(),
	}));
}

function measure(body: ParentNode) {
	const ctx = (window as unknown as { __W528?: ReturnType<typeof makeRpc> }).__W528;
	const rows = readRows(body);
	const identities = JSON.parse(localStorage.getItem("musepi-gui-git-identities") ?? "[]") as Array<{
		name: string;
		email: string;
	}>;
	return {
		rows,
		rowCount: rows.length,
		activeRow: rows.find(row => row.active)?.id ?? "",
		setActiveTargets: rows.filter(row => row.hasSetActive).map(row => row.id),
		activeId: ctx?.getActiveId() ?? "",
		calls: ctx?.calls ?? [],
		identities,
		identityEmails: identities.map(identity => `${identity.name} <${identity.email}>`),
		topCardText:
			body.querySelector(".gui-github-card")?.parentElement?.textContent?.replace(/\s+/g, " ").trim() ?? "",
	};
}

export default {
	"w528-github-accounts-before": {
		capture: "[data-w528-git]",
		render: (root: HTMLElement) => renderScene(root, "none"),
		measure,
		expect: {
			rowCount: 2,
			activeRow: "github.com/bot",
			setActiveTargets: ["github.com/human"],
			activeId: "github.com/bot",
		},
	},
	"w528-github-accounts-after": {
		capture: "[data-w528-git]",
		render: (root: HTMLElement) => renderScene(root, "switch"),
		measure,
		expect: {
			rowCount: 2,
			activeRow: "github.com/human",
			setActiveTargets: ["github.com/bot"],
			activeId: "github.com/human",
			calls: [
				"github.authStatus",
				"github.accountList",
				"github.repoBindingList",
				"git.identity",
				"github.accountSetActive",
				"github.authStatus",
				"github.repoBindingList",
			],
		},
	},
	"w528-github-accounts-identity": {
		capture: "[data-w528-git]",
		render: (root: HTMLElement) => renderScene(root, "identity"),
		measure,
		expect: {
			rowCount: 2,
			activeRow: "github.com/bot",
			identityEmails: ["bot <42+bot@users.noreply.github.com>"],
		},
	},
} satisfies Record<string, GuiScenario>;
