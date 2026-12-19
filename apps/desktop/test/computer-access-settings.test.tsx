import "./happy-dom-shim";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "bun:test";
import { getLocaleSnapshot, setLocale, t } from "@musepi/client-core";
import { PromptProvider } from "@musepi/client-core/src/lib/prompt-dialog";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
	ComputerAccessSection,
	formatComputerAccessTime,
	parseComputerAccessList,
} from "../src/plugins/ui-settings-tools/computer-access-section";
import ToolsSettingsPage from "../src/plugins/ui-settings-tools/page";

const previousLocale = getLocaleSnapshot();
const roots = new Set<Root>();

beforeEach(() => {
	localStorage.clear();
	setLocale("zh-CN");
});
afterEach(async () => {
	for (const root of roots) await act(async () => root.unmount());
	roots.clear();
	document.body.innerHTML = "";
});
afterAll(() => setLocale(previousLocale));

async function flush(frames = 8): Promise<void> {
	await act(async () => {
		for (let i = 0; i < frames; i++) await Bun.sleep(10);
	});
}

async function until(probe: () => boolean, label: string, ticks = 160): Promise<void> {
	for (let i = 0; i < ticks; i++) {
		if (probe()) return;
		await act(async () => {
			await Bun.sleep(10);
		});
	}
	throw new Error(`until(${label}): condition never became true`);
}

interface AccessRow {
	key: string;
	app: string;
	decision: "allow" | "deny";
	updatedAt: number;
	[key: string]: unknown;
}
type OwnerMap = Record<string, AccessRow[]>;

interface BotRow {
	id: string;
	name: string;
}

interface RpcOptions {
	listFailures?: number;
	listError?: string;
	listMissing?: boolean;
	listRaw?: unknown;
	revokeFailures?: number;
	revokeError?: string;
	revokeMissing?: boolean;
	revokeReturnsFalse?: boolean;
	bots?: BotRow[];
	botsError?: string;
	delayRevokeMs?: number;
}

function cloneOwners(owners: OwnerMap): OwnerMap {
	return Object.fromEntries(Object.entries(owners).map(([owner, rows]) => [owner, rows.map(row => ({ ...row }))]));
}

function makeRpc(initial: OwnerMap, options: RpcOptions = {}) {
	const owners = cloneOwners(initial);
	let listFailures = options.listFailures ?? 0;
	let revokeFailures = options.revokeFailures ?? 0;
	const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
	const rpc = {
		request: async (method: string, params: Record<string, unknown> = {}) => {
			calls.push({ method, params });
			if (method === "computer.accessList") {
				if (options.listMissing) throw new Error("Unknown method: computer.accessList");
				if ("listRaw" in options) return options.listRaw;
				if (listFailures > 0) {
					listFailures--;
					throw new Error(options.listError ?? "daemon offline");
				}
				return { owners: cloneOwners(owners) };
			}
			if (method === "computer.accessRevoke") {
				if (options.revokeMissing) throw new Error("Unknown method: computer.accessRevoke");
				if (options.delayRevokeMs) await Bun.sleep(options.delayRevokeMs);
				if (revokeFailures > 0) {
					revokeFailures--;
					throw new Error(options.revokeError ?? "disk full");
				}
				if (options.revokeReturnsFalse) return { ok: false, error: "locked by policy" };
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
			if (method === "bot.list") {
				if (options.botsError) throw new Error(options.botsError);
				return options.bots ?? [];
			}
			if (method === "computer.capabilities") return {};
			if (method === "settings.schema") return { tools: [], interaction: [] };
			if (method === "settings.get") return {};
			return {};
		},
	};
	return { rpc: rpc as never, calls, owners: () => owners };
}

async function mountSection(rpc: never): Promise<HTMLElement> {
	const container = document.createElement("div");
	document.body.append(container);
	const root = createRoot(container);
	roots.add(root);
	await act(async () =>
		root.render(
			<PromptProvider>
				<ComputerAccessSection rpc={rpc} />
			</PromptProvider>,
		),
	);
	await flush(8);
	return container;
}

async function confirmDialog(primary: boolean): Promise<void> {
	await act(async () => {
		const button = document.querySelector<HTMLButtonElement>(
			primary ? ".gui-dialog--confirm .gui-btn-primary" : ".gui-dialog--confirm .gui-btn:not(.gui-btn-primary)",
		);
		button?.click();
		await Bun.sleep(260);
	});
	await flush(10);
}

const TS_CHROME = Date.UTC(2026, 11, 19, 2, 30);
const TS_STEAM = Date.UTC(2026, 11, 18, 9, 5);

const BASE_OWNERS: OwnerMap = {
	"bot:zoe": [
		{ key: "steam", app: "Steam", decision: "deny", updatedAt: TS_STEAM },
		{ key: "notepad", app: "Notepad", decision: "allow", updatedAt: TS_STEAM },
	],
	"bot:alice": [{ key: "chrome", app: "Google Chrome", decision: "allow", updatedAt: TS_CHROME }],
};
const BASE_BOTS: BotRow[] = [
	{ id: "zoe", name: "Zoe" },
	{ id: "alice", name: "Alice" },
];

describe("computer access response parsing (W571)", () => {
	it("accepts the owners map and keeps only the five displayable fields", () => {
		const parsed = parseComputerAccessList({
			owners: {
				"bot:alice": [
					{
						key: "Notepad",
						app: "notepad",
						decision: "allow",
						updatedAt: 1234,
						title: "Secret bank tab",
						windowTitle: "Secret bank window",
						screenshot: "data:image/png;base64,AAAA",
					},
					{ key: "missing-decision", app: "Nope" },
					{ app: "No key", decision: "deny" },
					"not a row",
				],
				"bot:broken": "not an array",
			},
		});
		expect(parsed.kind).toBe("ok");
		if (parsed.kind !== "ok") return;
		expect(parsed.owners).toEqual([
			{
				owner: "bot:alice",
				grants: [{ key: "Notepad", app: "notepad", decision: "allow", updatedAt: 1234 }],
			},
		]);
	});

	it("degrades missing app/time fields without dropping usable rows", () => {
		const parsed = parseComputerAccessList({
			owners: {
				"bot:alice": [{ key: "chrome", decision: "deny", updatedAt: "yesterday" }],
			},
		});
		expect(parsed.kind).toBe("ok");
		if (parsed.kind !== "ok") return;
		expect(parsed.owners[0]?.grants[0]).toEqual({
			key: "chrome",
			app: "chrome",
			decision: "deny",
			updatedAt: 0,
		});
	});

	it("marks missing or malformed owner maps as invalid while an empty map is valid", () => {
		expect(parseComputerAccessList(null).kind).toBe("invalid");
		expect(parseComputerAccessList([]).kind).toBe("invalid");
		expect(parseComputerAccessList({}).kind).toBe("invalid");
		expect(parseComputerAccessList({ owners: [] }).kind).toBe("invalid");
		expect(parseComputerAccessList({ owners: "x" }).kind).toBe("invalid");
		expect(parseComputerAccessList({ owners: {} })).toEqual({ kind: "ok", owners: [] });
	});

	it("formats timestamps and leaves unknown times empty", () => {
		expect(formatComputerAccessTime(TS_CHROME, "zh-CN")).not.toBe("");
		expect(formatComputerAccessTime(TS_CHROME, "en-US")).not.toBe("");
		expect(formatComputerAccessTime(0, "zh-CN")).toBe("");
		expect(formatComputerAccessTime(Number.NaN, "zh-CN")).toBe("");
	});
});

describe("computer access settings section (W571)", () => {
	it("shows the empty state with session-only and trigger guidance", async () => {
		const { rpc } = makeRpc({}, { bots: BASE_BOTS });
		const container = await mountSection(rpc);
		await until(() => container.querySelector("[data-computer-access-empty]") !== null, "empty state");
		const empty = container.querySelector("[data-computer-access-empty]")!;
		expect(empty.textContent).toContain(t("tools.computerAccessEmptyTitle"));
		expect(empty.textContent).toContain(t("tools.computerAccessEmptyBody"));
		expect(empty.textContent).toContain(t("tools.computerAccessEmptyTrigger"));
		// Explains where session-only grants live and that they never persist.
		expect(empty.textContent).toContain("仅本次会话");
		expect(empty.textContent).toContain("工作台");
		expect(container.querySelector('[data-computer-access-error="load"]') === null).toBe(true);
	});

	it("groups by resolved bot name, sorts owners and rows, and shows allow/deny badges with time", async () => {
		const { rpc } = makeRpc(BASE_OWNERS, { bots: BASE_BOTS });
		const container = await mountSection(rpc);
		await until(() => container.querySelector('[data-computer-access-owner="bot:zoe"]') !== null, "owner groups");
		await until(() => container.textContent?.includes("Alice") === true, "bot names resolved");

		const groupNodes = [...container.querySelectorAll<HTMLElement>("[data-computer-access-owner]")];
		expect(groupNodes.map(node => node.getAttribute("data-computer-access-owner"))).toEqual(["bot:alice", "bot:zoe"]);

		const alice = container.querySelector('[data-computer-access-owner="bot:alice"]')!;
		expect(alice.querySelector(".gui-computer-access-owner-name")?.textContent).toBe("Alice");
		expect(alice.querySelector(".gui-computer-access-owner-key")?.textContent).toBe("bot:alice");
		expect(alice.querySelector(".gui-computer-access-owner-count")?.textContent).toBe("1 项");

		const zoe = container.querySelector('[data-computer-access-owner="bot:zoe"]')!;
		const rows = [...zoe.querySelectorAll<HTMLElement>("[data-computer-access-grant]")];
		expect(rows.map(row => row.getAttribute("data-computer-access-grant"))).toEqual(["notepad", "steam"]);
		expect(rows.map(row => row.getAttribute("data-computer-access-decision"))).toEqual(["allow", "deny"]);
		expect(rows[0]?.querySelector(".gui-computer-access-app")?.textContent).toBe("Notepad");
		expect(rows[0]?.querySelector(".gui-computer-access-decision")?.textContent).toContain(
			t("tools.computerAccessAllow"),
		);
		expect(rows[1]?.querySelector(".gui-computer-access-decision")?.textContent).toContain(
			t("tools.computerAccessDeny"),
		);
		expect(rows[0]?.querySelector(".gui-computer-access-key")?.textContent).toBe("notepad");

		const time = rows[0]?.querySelector("time");
		expect(time?.getAttribute("datetime")).toBe(new Date(TS_STEAM).toISOString());
		expect(time?.textContent).toBe(
			t("tools.computerAccessUpdatedAt", { time: formatComputerAccessTime(TS_STEAM, "zh-CN") }),
		);
		expect(rows[0]?.querySelector("button")?.disabled).toBe(false);
	});

	it("never renders privacy fields or title-scoped window titles", async () => {
		const owners: OwnerMap = {
			"bot:alice": [
				{
					key: "chrome",
					app: "Google Chrome",
					decision: "allow",
					updatedAt: TS_CHROME,
					title: "Private Bank Tab — Balance",
					windowTitle: "Private Bank Window",
					screenshot: "data:image/png;base64,SUPERPRIVATE",
					query: "token=should-not-render",
					body: "account-password-field",
				},
				{
					key: "title:secret bank account",
					app: "Secret Bank Account",
					decision: "deny",
					updatedAt: TS_STEAM,
					title: "Secret Bank Account",
				},
				{ key: "window:998877", app: "window:998877", decision: "allow", updatedAt: 0 },
			],
		};
		const { rpc } = makeRpc(owners, { bots: [{ id: "alice", name: "Alice" }] });
		const container = await mountSection(rpc);
		await until(() => container.querySelector('[data-computer-access-owner="bot:alice"]') !== null, "owner group");

		const html = container.innerHTML;
		const text = container.textContent ?? "";
		for (const secret of [
			"Private Bank",
			"SUPERPRIVATE",
			"should-not-render",
			"account-password-field",
			"Secret Bank Account",
			"secret bank account",
		]) {
			expect(html.includes(secret)).toBe(false);
			expect(text.includes(secret)).toBe(false);
		}
		expect(text).toContain(t("tools.computerAccessTitleScoped"));
		expect(text).toContain(t("tools.computerAccessTitleScopedKey"));
		expect(text).toContain(t("tools.computerAccessWindowScoped"));
		// A window-scoped grant keeps its numeric key (not a title) and shows the
		// explicit unknown time instead of a forged date.
		expect(text).toContain("window:998877");
		expect(text).toContain(t("tools.computerAccessTimeUnknown"));
		// The title-scoped row still offers revoke with a redacted DOM key.
		expect(container.querySelector('[data-computer-access-revoke="title:redacted"]') !== null).toBe(true);
		const chromeRow = container.querySelector('[data-computer-access-grant="chrome"]');
		expect(chromeRow?.getAttribute("data-computer-access-decision")).toBe("allow");
		expect(container.querySelector('[data-computer-access-grant="title:redacted"]') !== null).toBe(true);
	});

	it("revokes a grant only after confirmation, then refreshes and drops the owner group when emptied", async () => {
		const { rpc, calls } = makeRpc(BASE_OWNERS, { bots: BASE_BOTS });
		const container = await mountSection(rpc);
		await until(() => container.querySelector('[data-computer-access-revoke="notepad"]') !== null, "grant rows");

		const revokeButton = container.querySelector<HTMLButtonElement>('[data-computer-access-revoke="notepad"]')!;
		expect(revokeButton.getAttribute("aria-label")).toBe(
			t("tools.computerAccessRevokeAria", { owner: "Zoe", app: "Notepad" }),
		);

		await act(async () => revokeButton.click());
		await flush(6);
		expect(document.querySelector(".gui-dialog--confirm h3")?.textContent).toBe(
			t("tools.computerAccessRevokeConfirmTitle", { app: "Notepad" }),
		);
		expect(document.querySelector(".gui-dialog--confirm .gui-dialog-body")?.textContent).toContain(
			t("tools.computerAccessRevokeConfirmBody", { owner: "Zoe", app: "Notepad" }),
		);
		expect(calls.some(call => call.method === "computer.accessRevoke")).toBe(false);

		await confirmDialog(true);
		await until(
			() => container.querySelector('[data-computer-access-grant="notepad"]') === null,
			"revoked row removed",
		);
		expect(calls.filter(call => call.method === "computer.accessRevoke")).toEqual([
			{ method: "computer.accessRevoke", params: { owner: "bot:zoe", app: "notepad" } },
		]);
		expect(calls.filter(call => call.method === "computer.accessList").length).toBeGreaterThanOrEqual(2);
		expect(
			container.querySelector('[data-computer-access-owner="bot:zoe"] .gui-computer-access-owner-count')
				?.textContent,
		).toBe("1 项");
		expect(container.querySelector('[data-computer-access-grant="steam"]') !== null).toBe(true);
		expect(container.querySelector('[data-computer-access-grant="chrome"]') !== null).toBe(true);

		// Revoking the last grant of an owner removes its heading + card entirely.
		await act(async () =>
			container.querySelector<HTMLButtonElement>('[data-computer-access-revoke="steam"]')?.click(),
		);
		await flush(6);
		await confirmDialog(true);
		await until(
			() => container.querySelector('[data-computer-access-owner="bot:zoe"]') === null,
			"empty owner group removed",
		);
		expect(container.querySelector('[data-computer-access-owner="bot:alice"]') !== null).toBe(true);
	});

	it("cancelling the confirmation keeps the grant and sends no revoke", async () => {
		const { rpc, calls } = makeRpc(BASE_OWNERS, { bots: BASE_BOTS });
		const container = await mountSection(rpc);
		await until(() => container.querySelector('[data-computer-access-revoke="notepad"]') !== null, "grant rows");
		await act(async () =>
			container.querySelector<HTMLButtonElement>('[data-computer-access-revoke="notepad"]')?.click(),
		);
		await flush(6);
		expect(document.querySelector(".gui-dialog--confirm") !== null).toBe(true);
		await confirmDialog(false);
		await until(() => document.querySelector(".gui-dialog--confirm") === null, "confirm dialog closed");
		expect(calls.some(call => call.method === "computer.accessRevoke")).toBe(false);
		expect(container.querySelector('[data-computer-access-grant="notepad"]') !== null).toBe(true);
	});

	it("shows a visible revoke error with retry, and the retry succeeds without a second confirm", async () => {
		const { rpc, calls } = makeRpc(BASE_OWNERS, { bots: BASE_BOTS, revokeFailures: 1, revokeError: "disk full" });
		const container = await mountSection(rpc);
		await until(() => container.querySelector('[data-computer-access-revoke="notepad"]') !== null, "grant rows");
		await act(async () =>
			container.querySelector<HTMLButtonElement>('[data-computer-access-revoke="notepad"]')?.click(),
		);
		await flush(6);
		await confirmDialog(true);
		await until(
			() => container.querySelector('[data-computer-access-error="revoke"]') !== null,
			"revoke error banner",
		);
		const banner = container.querySelector('[data-computer-access-error="revoke"]')!;
		expect(banner.getAttribute("role")).toBe("alert");
		expect(banner.textContent).toContain(
			t("tools.computerAccessRevokeFailed", { app: "Notepad", error: "disk full" }),
		);
		expect(container.querySelector('[data-computer-access-grant="notepad"]') !== null).toBe(true);
		expect(container.querySelector('[data-computer-access-revoke="notepad"]')?.hasAttribute("disabled")).toBe(false);

		await act(async () =>
			container.querySelector<HTMLButtonElement>('[data-computer-access-retry="revoke"]')?.click(),
		);
		await flush(10);
		await until(
			() => container.querySelector('[data-computer-access-grant="notepad"]') === null,
			"retried revoke succeeded",
		);
		expect(container.querySelector('[data-computer-access-error="revoke"]') === null).toBe(true);
		expect(document.querySelector(".gui-dialog--confirm") === null).toBe(true);
		expect(calls.filter(call => call.method === "computer.accessRevoke")).toHaveLength(2);
	});

	it("treats an explicit ok:false revoke answer as a visible failure", async () => {
		const { rpc } = makeRpc(BASE_OWNERS, { bots: BASE_BOTS, revokeReturnsFalse: true });
		const container = await mountSection(rpc);
		await until(() => container.querySelector('[data-computer-access-revoke="chrome"]') !== null, "grant rows");
		await act(async () =>
			container.querySelector<HTMLButtonElement>('[data-computer-access-revoke="chrome"]')?.click(),
		);
		await flush(6);
		await confirmDialog(true);
		await until(
			() => container.querySelector('[data-computer-access-error="revoke"]') !== null,
			"revoke failure banner",
		);
		expect(container.querySelector('[data-computer-access-error="revoke"]')?.textContent).toContain(
			"locked by policy",
		);
		expect(container.querySelector('[data-computer-access-grant="chrome"]') !== null).toBe(true);
	});

	it("disables revoke controls and marks the row busy while a revoke is in flight", async () => {
		const { rpc } = makeRpc(BASE_OWNERS, { bots: BASE_BOTS, delayRevokeMs: 900 });
		const container = await mountSection(rpc);
		await until(() => container.querySelector('[data-computer-access-revoke="notepad"]') !== null, "grant rows");
		await act(async () =>
			container.querySelector<HTMLButtonElement>('[data-computer-access-revoke="notepad"]')?.click(),
		);
		await flush(6);
		await confirmDialog(true);
		await until(
			() =>
				container.querySelector('[data-computer-access-revoke="notepad"]')?.textContent ===
				t("tools.computerAccessRevoking"),
			"busy label",
		);
		const buttons = [...container.querySelectorAll<HTMLButtonElement>("[data-computer-access-revoke]")];
		expect(buttons.every(button => button.disabled)).toBe(true);
		await until(() => container.querySelector('[data-computer-access-grant="notepad"]') === null, "revoke completed");
	});

	it("shows a load error with retry and recovers on the next read", async () => {
		const { rpc } = makeRpc(BASE_OWNERS, { bots: BASE_BOTS, listFailures: 1, listError: "daemon offline" });
		const container = await mountSection(rpc);
		await until(() => container.querySelector('[data-computer-access-error="load"]') !== null, "load error banner");
		const banner = container.querySelector('[data-computer-access-error="load"]')!;
		expect(banner.getAttribute("role")).toBe("alert");
		expect(banner.textContent).toContain(t("tools.computerAccessLoadFailed", { error: "daemon offline" }));
		expect(container.querySelector("[data-computer-access-empty]") === null).toBe(true);
		await act(async () => container.querySelector<HTMLButtonElement>('[data-computer-access-retry="load"]')?.click());
		await until(
			() => container.querySelector('[data-computer-access-grant="notepad"]') !== null,
			"grants after retry",
		);
		expect(container.querySelector('[data-computer-access-error="load"]') === null).toBe(true);
	});

	it("hides silently when the daemon lacks computer.accessList or returns an unexpected shape", async () => {
		const missing = makeRpc({}, { listMissing: true });
		const hiddenForMissing = await mountSection(missing.rpc);
		await flush(12);
		expect(hiddenForMissing.querySelector("[data-computer-access]") === null).toBe(true);
		expect(hiddenForMissing.textContent).toBe("");

		const malformed = makeRpc({}, { listRaw: { unexpected: true } });
		const hiddenForShape = await mountSection(malformed.rpc);
		await flush(12);
		expect(hiddenForShape.querySelector("[data-computer-access]") === null).toBe(true);
		expect(hiddenForShape.querySelector('[role="alert"]') === null).toBe(true);
	});

	it("falls back to the raw owner key when bot.list fails and the list still works", async () => {
		const { rpc } = makeRpc(BASE_OWNERS, { botsError: "Unknown method: bot.list" });
		const container = await mountSection(rpc);
		await until(() => container.querySelector('[data-computer-access-owner="bot:zoe"]') !== null, "owner groups");
		await flush(8);
		const zoe = container.querySelector('[data-computer-access-owner="bot:zoe"]')!;
		expect(zoe.querySelector(".gui-computer-access-owner-name")?.textContent).toBe("bot:zoe");
		expect(zoe.querySelector(".gui-computer-access-owner-key") === null).toBe(true);
		expect(zoe.querySelector('[data-computer-access-revoke="notepad"]') !== null).toBe(true);
		expect(zoe.querySelector('[data-computer-access-revoke="notepad"]')?.getAttribute("aria-label")).toContain(
			"bot:zoe",
		);
	});

	it("wires the section into the Tools settings page (and hides it from that page on an old daemon)", async () => {
		const live = makeRpc(BASE_OWNERS, { bots: BASE_BOTS });
		const container = document.createElement("div");
		document.body.append(container);
		const root = createRoot(container);
		roots.add(root);
		await act(async () =>
			root.render(
				<PromptProvider>
					<ToolsSettingsPage rpc={live.rpc} />
				</PromptProvider>,
			),
		);
		await flush(10);
		await until(() => container.querySelector("[data-computer-access]") !== null, "page section");
		expect(container.querySelector(".gui-computer-access")?.textContent).toContain(t("tools.computerAccessTitle"));
		expect(container.querySelector('[data-computer-access-grant="notepad"]') !== null).toBe(true);

		await act(async () => root.unmount());
		roots.delete(root);
		document.body.innerHTML = "";
		const old = makeRpc({}, { listMissing: true });
		const container2 = document.createElement("div");
		document.body.append(container2);
		const root2 = createRoot(container2);
		roots.add(root2);
		await act(async () =>
			root2.render(
				<PromptProvider>
					<ToolsSettingsPage rpc={old.rpc} />
				</PromptProvider>,
			),
		);
		await flush(10);
		expect(container2.querySelector("[data-computer-access]") === null).toBe(true);
		expect(container2.querySelector('[role="alert"]') === null).toBe(true);
	});
});
