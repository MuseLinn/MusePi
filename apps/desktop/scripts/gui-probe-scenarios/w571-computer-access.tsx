/**
 * W571: Settings → Tools per-app computer-use access decisions.
 *
 * Scenes: empty state, grouped allow/deny list (two resolved bots + an
 * unresolved owner + a title-scoped redacted grant), revoke confirmation
 * dialog, revoke failure banner with retry, and the list after a successful
 * revoke + refresh. The real ToolsSettingsPage and CSS are mounted inside
 * PromptProvider so the shared confirm dialog is the production one.
 */
import { PromptProvider } from "@musepi/client-core/src/lib/prompt-dialog";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import ToolsSettingsPage from "../../src/plugins/ui-settings-tools/page";
import type { GuiScenario } from "../gui-probe-helpers";

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

interface AccessRow {
	key: string;
	app: string;
	decision: "allow" | "deny";
	updatedAt: number;
	[key: string]: unknown;
}
type OwnerMap = Record<string, AccessRow[]>;

const TS_CHROME = Date.UTC(2026, 11, 19, 2, 30);
const TS_STEAM = Date.UTC(2026, 11, 18, 9, 5);
const TS_NOTEPAD = Date.UTC(2026, 11, 17, 6, 12);

const BOTS = [
	{ id: "alice", name: "Alice" },
	{ id: "zoe", name: "Zoe" },
];

function listOwners(): OwnerMap {
	return {
		"bot:zoe": [{ key: "microsoft-edge", app: "Microsoft Edge", decision: "allow", updatedAt: TS_CHROME }],
		"bot:alice": [
			{
				key: "steam",
				app: "Steam",
				decision: "deny",
				updatedAt: TS_STEAM,
				title: "Steam Library — never rendered",
				windowTitle: "Steam Window (private)",
				screenshot: "data:image/png;base64,PRIVATE",
			},
			{
				key: "notepad",
				app: "Notepad",
				decision: "allow",
				updatedAt: TS_NOTEPAD,
			},
			{
				key: "title:quarterly report - private client",
				app: "Quarterly Report - Private Client",
				decision: "deny",
				updatedAt: TS_STEAM,
			},
		],
		"bot:retired": [
			{
				key: "company-portal-for-windows-enterprise",
				app: "Company Portal for Windows Enterprise",
				decision: "allow",
				updatedAt: 0,
			},
		],
	};
}

type Scene = "empty" | "list" | "confirm" | "error" | "revoked";

function makeRpc(scene: Scene) {
	const owners: OwnerMap = scene === "empty" ? {} : listOwners();
	const calls: string[] = [];
	const rpc = {
		request: async (method: string, params: Record<string, unknown> = {}) => {
			calls.push(method);
			if (method === "computer.accessList") {
				const clone = Object.fromEntries(
					Object.entries(owners).map(([owner, rows]) => [owner, rows.map(row => ({ ...row }))]),
				);
				return { owners: clone };
			}
			if (method === "computer.accessRevoke") {
				if (scene === "error") throw new Error("disk full while writing computer-access.json");
				const owner = String(params.owner ?? "");
				const key = String(params.app ?? "");
				const rows = owners[owner];
				if (rows) {
					const remaining = rows.filter(row => row.key !== key);
					if (remaining.length === 0) delete owners[owner];
					else owners[owner] = remaining;
				}
				return { ok: true, owner, grants: owners[owner] ?? [] };
			}
			if (method === "bot.list") return BOTS;
			if (method === "computer.capabilities") return {};
			if (method === "settings.schema") {
				return {
					tools: [],
					interaction: [
						{
							key: "tools.approvalMode",
							type: "enum",
							values: ["always-ask", "write", "review", "yolo"],
							default: "yolo",
							ui: {
								tab: "interaction",
								group: "Approvals",
								label: "工具审批模式",
								description: "选择工具调用前如何征求你的批准。",
								options: [
									{ value: "always-ask", label: "每次都询问" },
									{ value: "write", label: "写入前询问" },
									{ value: "review", label: "审阅模式" },
									{ value: "yolo", label: "自动批准" },
								],
							},
						},
					],
				};
			}
			if (method === "settings.get") return { "tools.approvalMode": "yolo" };
			return {};
		},
	};
	return { rpc: rpc as never, calls };
}

async function mountPage(rootEl: HTMLElement, element: ReactNode): Promise<void> {
	const reactRoot = createRoot(rootEl);
	reactRoot.render(element);
	await sleep(280);
}

async function renderScene(root: HTMLElement, scene: Scene): Promise<void> {
	const ctx = makeRpc(scene);
	(window as unknown as { __W571?: ReturnType<typeof makeRpc> }).__W571 = ctx;
	await mountPage(
		root,
		<PromptProvider>
			<div data-w571-access="" className="gui-settings-page">
				<ToolsSettingsPage rpc={ctx.rpc} />
			</div>
		</PromptProvider>,
	);
	if (scene === "confirm") {
		root.querySelector<HTMLButtonElement>('[data-computer-access-revoke="notepad"]')?.click();
		await sleep(260);
	}
	if (scene === "error" || scene === "revoked") {
		root.querySelector<HTMLButtonElement>('[data-computer-access-revoke="notepad"]')?.click();
		await sleep(260);
		document.querySelector<HTMLButtonElement>(".gui-dialog--confirm .gui-btn-primary")?.click();
		await sleep(620);
	}
}

function measure() {
	const ctx = (window as unknown as { __W571?: ReturnType<typeof makeRpc> }).__W571;
	const page = document.querySelector<HTMLElement>("[data-w571-access]");
	const roots = [...document.querySelectorAll<HTMLElement>("[data-computer-access-owner]")].map(owner => ({
		owner: owner.getAttribute("data-computer-access-owner") ?? "",
		name: owner.querySelector(".gui-computer-access-owner-name")?.textContent ?? "",
		key: owner.querySelector(".gui-computer-access-owner-key")?.textContent ?? "",
		count: owner.querySelector(".gui-computer-access-owner-count")?.textContent ?? "",
		grants: [...owner.querySelectorAll<HTMLElement>("[data-computer-access-grant]")].map(row => ({
			key: row.getAttribute("data-computer-access-grant") ?? "",
			decision: row.getAttribute("data-computer-access-decision") ?? "",
			text: row.textContent?.replace(/\s+/g, " ").trim() ?? "",
			box: row.getBoundingClientRect().toJSON(),
		})),
	}));
	const cards = [...document.querySelectorAll<HTMLElement>(".gui-computer-access-card")];
	const pageRect = page?.getBoundingClientRect();
	const bodyOverflowX = document.documentElement.scrollWidth - window.innerWidth;
	const overflowRows = [...document.querySelectorAll<HTMLElement>("[data-computer-access-grant]")].filter(
		row => row.scrollWidth > row.clientWidth + 1,
	).length;
	const overflowCards = cards.filter(card => card.scrollWidth > card.clientWidth + 1).length;
	const overflowPage = page ? page.scrollWidth - page.clientWidth : 0;
	const confirm = document.querySelector<HTMLElement>(".gui-dialog--confirm");
	return {
		title: document.querySelector(".gui-computer-access .gui-settings-section-title")?.textContent ?? "",
		empty: document.querySelector("[data-computer-access-empty]") !== null,
		ownerCount: roots.length,
		grantCount: roots.reduce((sum, owner) => sum + owner.grants.length, 0),
		owners: roots,
		confirmOpen: confirm !== null,
		confirmTitle: confirm?.querySelector("h3")?.textContent ?? "",
		confirmBody: confirm?.querySelector(".gui-dialog-body")?.textContent?.replace(/\s+/g, " ").trim() ?? "",
		errorBanner:
			document.querySelector('[data-computer-access-error="revoke"]')?.textContent?.replace(/\s+/g, " ").trim() ??
			"",
		retryPresent: document.querySelector('[data-computer-access-retry="revoke"]') !== null,
		privateTextVisible:
			(document.body.textContent ?? "").includes("never rendered") ||
			(document.body.textContent ?? "").includes("Quarterly Report") ||
			(document.body.textContent ?? "").includes("PRIVATE"),
		calls: ctx?.calls ?? [],
		overflowRows,
		overflowCards,
		overflowPage,
		bodyOverflowX,
		pageWidth: pageRect ? Math.round(pageRect.width) : 0,
		pageHeight: pageRect ? Math.round(pageRect.height) : 0,
	} as Record<string, unknown>;
}

export default {
	"w571-access-empty": {
		capture: "#root",
		render: (root: HTMLElement) => renderScene(root, "empty"),
		measure,
		expect: {
			empty: true,
			ownerCount: 0,
			grantCount: 0,
			errorBanner: "",
			overflowRows: 0,
			overflowCards: 0,
			overflowPage: 0,
		},
	},
	"w571-access-list": {
		capture: "#root",
		render: (root: HTMLElement) => renderScene(root, "list"),
		measure,
		expect: {
			empty: false,
			ownerCount: 3,
			grantCount: 5,
			privateTextVisible: false,
			overflowRows: 0,
			overflowCards: 0,
			overflowPage: 0,
		},
	},
	"w571-access-confirm": {
		capture: "viewport",
		render: (root: HTMLElement) => renderScene(root, "confirm"),
		measure,
		expect: {
			ownerCount: 3,
			grantCount: 5,
			confirmOpen: true,
			confirmTitle: "撤销对 Notepad 的访问授权？",
		},
	},
	"w571-access-error": {
		capture: "#root",
		render: (root: HTMLElement) => renderScene(root, "error"),
		measure,
		expect: {
			ownerCount: 3,
			grantCount: 5,
			confirmOpen: false,
			retryPresent: true,
			overflowRows: 0,
			overflowCards: 0,
			overflowPage: 0,
		},
	},
	"w571-access-revoked": {
		capture: "#root",
		render: (root: HTMLElement) => renderScene(root, "revoked"),
		measure,
		expect: {
			ownerCount: 3,
			grantCount: 4,
			confirmOpen: false,
			errorBanner: "",
			overflowRows: 0,
			overflowCards: 0,
			overflowPage: 0,
		},
	},
} satisfies Record<string, GuiScenario>;
