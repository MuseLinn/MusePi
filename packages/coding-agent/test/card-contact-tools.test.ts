/**
 * W510 backend contract: request_card / request_contact forms, card and
 * contact metadata in list_secrets (never values), fill_card / fill_contact
 * gated by the per-use confirmation (every call; deny touches nothing),
 * billing postal code from the bound contact, and the approval bridge /
 * service credential-use flow.
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	createApprovalBridge,
	credentialUseRequestPayload,
	type PendingCredentialUse,
} from "../src/daemon/approval-bridge";
import { ApprovalService } from "../src/daemon/services/approval-service";
import { SecretService } from "../src/daemon/services/secret-service";
import type { ExtensionUIContext } from "../src/extensibility/extensions/types";
import { agentSecretSnapshot } from "../src/secrets/agent-runtime";
import {
	type AgentSecretAnswer,
	type AgentSecretRequest,
	AgentSecretStore,
	type AgentSecretUIContext,
} from "../src/secrets/agent-store";
import { BrowserTool } from "../src/tools/browser";
import * as cardFill from "../src/tools/browser/card-fill";
import * as contactFill from "../src/tools/browser/contact-fill";
import type { CredentialUseAsk, CredentialUseDecision } from "../src/tools/browser/credential-use-ui";
import { getTabsMapForTest } from "../src/tools/browser/tab-supervisor";
import type { ToolSession } from "../src/tools/contract";
import { ListSecretsTool } from "../src/tools/list-secrets";
import { RequestCardTool } from "../src/tools/request-card";
import { RequestContactTool } from "../src/tools/request-contact";
import { ToolError } from "../src/tools/tool-errors";

const noop = (): void => {};
const VISA_NUMBER = "4242 4242 4242 4242";
const VISA_CVC = "123";
const CONTACT_POSTAL = "100000";
const CONTACT_EMAIL = "lilei@example.com";

function makeDir(): string {
	return mkdtempSync(join(tmpdir(), "musepi-card-contact-tools-"));
}

function textOf(result: { content: Array<{ type: string; text?: string }> }): string {
	return result.content.find(block => block.type === "text")?.text ?? "";
}

function makeSession(
	agentDir: string,
	uiContext?: unknown,
	extra: { botId?: string; botLane?: boolean; cwd?: string } = {},
): ToolSession {
	return {
		cwd: extra.cwd ?? agentDir,
		hasUI: uiContext !== undefined,
		uiContext,
		...(extra.botId ? { botId: extra.botId } : {}),
		...(extra.botLane !== undefined ? { botLane: extra.botLane } : {}),
		getSessionId: () => "s1",
		getSessionFile: () => null,
		settings: {
			getAgentDir: () => agentDir,
			get: () => undefined,
			getBashInterceptorRules: () => [],
		},
	} as unknown as ToolSession;
}

function secretUi(handler: (request: AgentSecretRequest) => Promise<AgentSecretAnswer | undefined>) {
	return { requestSecret: handler } as unknown as ExtensionUIContext & AgentSecretUIContext;
}

function cardUi(handler: (ask: CredentialUseAsk) => Promise<CredentialUseDecision>) {
	return { requestCredentialUse: handler } as unknown as ExtensionUIContext;
}

const TAB = "w510-card-tab";

function seedTab(url = "https://shop.example.com/checkout"): Map<string, unknown> {
	const tabs = getTabsMapForTest() as unknown as Map<string, unknown>;
	tabs.set(TAB, {
		name: TAB,
		state: "alive",
		ownerSessionId: "s1",
		ownerAgentId: "Main",
		info: { url },
		browser: { kind: { kind: "connected", cdpUrl: "http://127.0.0.1:9222" } },
	});
	return tabs;
}

let cleanupTabs: Map<string, unknown> | undefined;
let restoreSpies: Array<() => void> = [];

beforeEach(() => {
	cleanupTabs = undefined;
});

afterEach(() => {
	cleanupTabs?.delete(TAB);
	for (const restore of restoreSpies) restore();
	restoreSpies = [];
});

describe("request_card tool", () => {
	test("collects a card, saves it as kind card with the asking bot, and returns metadata only", async () => {
		const dir = makeDir();
		const store = new AgentSecretStore(dir);
		let asked: AgentSecretRequest | undefined;
		const tool = new RequestCardTool(
			makeSession(
				dir,
				secretUi(async request => {
					asked = request;
					// What secret-service.answer does for a save: persist the card.
					await store.setCard(
						request.name,
						{ number: VISA_NUMBER, expMonth: 12, expYear: 2028, cvc: VISA_CVC, name: "LI LEI" },
						request.purpose,
						"all",
						request.botId ? [request.botId] : "all",
					);
					return { action: "save" };
				}),
				{ botId: "bot-a", botLane: true },
			),
		);
		const result = await tool.execute("1", { name: "VISA_PERSONAL", purpose: "buy a book" });
		expect(asked?.kind).toBe("card");
		expect(asked?.botId).toBe("bot-a");
		expect(result.details).toEqual({
			name: "VISA_PERSONAL",
			kind: "card",
			status: "saved",
			brand: "visa",
			last4: "4242",
			expMonth: 12,
			expYear: 2028,
		});
		const text = textOf(result);
		expect(text).toContain("4242");
		expect(text).toContain("fill_card");
		expect(text).not.toContain(VISA_NUMBER);
		expect(text).not.toContain("4242424242424242");
		expect(text).not.toContain(VISA_CVC);
		expect(JSON.stringify(result)).not.toContain("4242424242424242");
		expect(JSON.stringify(result)).not.toContain(VISA_CVC);
		// Bot session card defaults to that bot's grant.
		expect((await store.getEntry("VISA_PERSONAL"))?.bots).toEqual(["bot-a"]);
		expect(JSON.stringify(await store.list())).not.toContain("4242424242424242");
	});

	test("an existing usable card answers without a card; one blocked by the bot grant opens an allow card", async () => {
		const dir = makeDir();
		const store = new AgentSecretStore(dir);
		await store.setCard("VISA_PERSONAL", { number: VISA_NUMBER, expMonth: 12, expYear: 2028 }, "pay", "all", [
			"bot-a",
		]);
		const own = new RequestCardTool(
			makeSession(
				dir,
				{
					requestSecret: () => {
						throw new Error("card must not open for a usable card");
					},
				} as unknown as ExtensionUIContext & AgentSecretUIContext,
				{ botId: "bot-a" },
			),
		);
		const usable = await own.execute("1", { name: "VISA_PERSONAL", purpose: "pay" });
		expect(usable.details).toMatchObject({ status: "available", brand: "visa", last4: "4242" });

		let asked: AgentSecretRequest | undefined;
		const blocked = new RequestCardTool(
			makeSession(
				dir,
				secretUi(async request => {
					asked = request;
					const entry = await store.getEntry(request.name);
					if (request.botId && entry?.bots !== "all") {
						await store.setBots(request.name, [...entry!.bots, request.botId]);
					}
					return { action: "allow" };
				}),
				{ botId: "bot-b" },
			),
		);
		const allowed = await blocked.execute("1", { name: "VISA_PERSONAL", purpose: "pay" });
		expect(asked?.kind).toBe("allow");
		expect(asked?.botId).toBe("bot-b");
		expect(allowed.details).toMatchObject({ status: "available", last4: "4242" });
		expect((await store.getEntry("VISA_PERSONAL"))?.bots).toEqual(["bot-a", "bot-b"]);
	});

	test("billing contacts are limited to usable contacts; an unknown billing name is refused before the card", async () => {
		const dir = makeDir();
		const store = new AgentSecretStore(dir);
		await store.setContact("HOME", { postalCode: CONTACT_POSTAL });
		await store.setContact("WORK", { postalCode: "200000" }, "office", "all", ["bot-b"]);
		let asked: AgentSecretRequest | undefined;
		const tool = new RequestCardTool(
			makeSession(
				dir,
				secretUi(async request => {
					asked = request;
					return { action: "cancel" };
				}),
				{ botId: "bot-a" },
			),
		);
		await tool.execute("1", { name: "VISA_PERSONAL", purpose: "pay", billing: "HOME" });
		expect(asked?.kind).toBe("card");
		expect(asked?.billingContacts).toEqual(["HOME"]);
		expect(asked?.billing).toBe("HOME");
		// WORK exists but is granted only to bot-b, so bot-a cannot bind it.
		await expect(tool.execute("1", { name: "VISA_PERSONAL", purpose: "pay", billing: "WORK" })).rejects.toThrow(
			/No saved contact named "WORK" is available/u,
		);
		await expect(tool.execute("1", { name: "VISA_PERSONAL", purpose: "pay", billing: "NOPE" })).rejects.toThrow(
			/No saved contact named "NOPE" is available/u,
		);
		// A name already used by another kind is refused clearly.
		await store.set("GITHUB_TOKEN", "value-1234", "curl");
		await expect(tool.execute("1", { name: "GITHUB_TOKEN", purpose: "pay" })).rejects.toThrow(
			/ToolError|already a saved secret/u,
		);
	});

	test("without the interactive channel the card tool refuses instead of pretending to save", async () => {
		const dir = makeDir();
		const tool = new RequestCardTool(makeSession(dir));
		await expect(tool.execute("1", { name: "VISA_PERSONAL", purpose: "pay" })).rejects.toBeInstanceOf(ToolError);
	});
});

describe("request_contact tool", () => {
	test("collects contact fields, saves as kind contact, and returns only the overview flags", async () => {
		const dir = makeDir();
		const store = new AgentSecretStore(dir);
		let asked: AgentSecretRequest | undefined;
		const tool = new RequestContactTool(
			makeSession(
				dir,
				secretUi(async request => {
					asked = request;
					await store.setContact(
						request.name,
						{
							name: "Li Lei",
							line1: "No. 1 Main Street",
							city: "Beijing",
							postalCode: CONTACT_POSTAL,
							email: CONTACT_EMAIL,
						},
						request.purpose,
						"all",
						request.botId ? [request.botId] : "all",
					);
					return { action: "save" };
				}),
				{ botId: "bot-a", botLane: true },
			),
		);
		const result = await tool.execute("1", { name: "HOME_ADDRESS", purpose: "shipping form" });
		expect(asked?.kind).toBe("contact");
		expect(asked?.botId).toBe("bot-a");
		expect(result.details).toEqual({
			name: "HOME_ADDRESS",
			kind: "contact",
			status: "saved",
			contact: { name: "Li Lei", hasAddress: true, hasPhone: false, hasEmail: true },
		});
		const serialized = JSON.stringify(result);
		for (const secret of ["No. 1 Main Street", "Beijing", CONTACT_POSTAL, CONTACT_EMAIL]) {
			expect(serialized).not.toContain(secret);
		}
		expect(textOf(result)).toContain("fill_contact");
		expect((await store.getEntry("HOME_ADDRESS"))?.bots).toEqual(["bot-a"]);
	});

	test("an existing usable contact answers without a card; one blocked by scope opens an allow card", async () => {
		const dir = makeDir();
		const store = new AgentSecretStore(dir);
		await store.setContact("HOME_ADDRESS", { city: "Beijing" }, "shipping", ["/elsewhere"]);
		let asked: AgentSecretRequest | undefined;
		const tool = new RequestContactTool(
			makeSession(
				dir,
				secretUi(async request => {
					asked = request;
					// What secret-service.answer does on allow: extend the scope here.
					await store.setScope(request.name, "all");
					return { action: "allow" };
				}),
			),
		);
		// The workspace is the temp dir; the stored scope is /elsewhere.
		const result = await tool.execute("1", { name: "HOME_ADDRESS", purpose: "shipping" });
		expect(asked?.kind).toBe("allow");
		expect(asked?.name).toBe("HOME_ADDRESS");
		expect(result.details).toMatchObject({ status: "available" });
		// The allow widened the scope: the next call answers directly.
		const direct = await new RequestContactTool(
			makeSession(dir, {
				requestSecret: () => {
					throw new Error("card must not open for a usable contact");
				},
			} as unknown as ExtensionUIContext & AgentSecretUIContext),
		).execute("1", { name: "HOME_ADDRESS", purpose: "shipping" });
		expect(direct.details).toMatchObject({ status: "available", contact: { hasAddress: true, hasEmail: false } });
	});
});

describe("card/contact visibility in list_secrets and bash snapshot", () => {
	test("list_secrets shows card brand/last4/expiry and contact flags only, with bot usability", async () => {
		const dir = makeDir();
		const store = new AgentSecretStore(dir);
		await store.setCard(
			"VISA_PERSONAL",
			{ number: VISA_NUMBER, expMonth: 12, expYear: 2028, cvc: VISA_CVC, name: "LI LEI" },
			"pay",
			"all",
			["bot-a"],
		);
		await store.setContact(
			"HOME_ADDRESS",
			{ name: "Li Lei", line1: "No. 1 Main Street", email: CONTACT_EMAIL },
			"ship",
			"all",
			"all",
		);
		await store.set("API_TOKEN", "api-value-1234", "curl");
		await store.setCard("OTHER_CARD", { number: "4111111111111111", expMonth: 1, expYear: 2030 }, "other", "all", [
			"bot-b",
		]);

		const asBotA = await new ListSecretsTool(makeSession(dir, undefined, { botId: "bot-a" })).execute();
		const entries = asBotA.details?.entries ?? [];
		const card = entries.find(entry => entry.name === "VISA_PERSONAL");
		expect(card).toMatchObject({
			kind: "card",
			available: true,
			usable: true,
			card: { brand: "visa", last4: "4242", expMonth: 12, expYear: 2028, name: "LI LEI" },
		});
		expect(entries.find(entry => entry.name === "OTHER_CARD")).toMatchObject({ available: true, usable: false });
		expect(entries.find(entry => entry.name === "HOME_ADDRESS")).toMatchObject({
			kind: "contact",
			usable: true,
			contact: { name: "Li Lei", hasAddress: true, hasPhone: false, hasEmail: true },
		});
		expect(entries.find(entry => entry.name === "API_TOKEN")).toMatchObject({ kind: "secret", usable: true });
		const serialized = JSON.stringify(asBotA);
		const text = textOf(asBotA);
		for (const secret of ["4242424242424242", VISA_CVC, "No. 1 Main Street", CONTACT_EMAIL]) {
			expect(serialized).not.toContain(secret);
			expect(text).not.toContain(secret);
		}
		expect(text).toContain('fill with browser action "fill_card", card "VISA_PERSONAL"');
		expect(text).toContain('fill with browser action "fill_contact", contact "HOME_ADDRESS"');
		expect(text).toContain("ask with request_card");
	});

	test("bash snapshot never injects or lists cards/contacts; plain secrets still inject", async () => {
		const dir = makeDir();
		const store = new AgentSecretStore(dir);
		await store.setCard("VISA_PERSONAL", { number: VISA_NUMBER, expMonth: 12, expYear: 2028 }, "pay");
		await store.setContact("HOME_ADDRESS", { email: CONTACT_EMAIL });
		await store.set("API_TOKEN", "api-value-1234", "curl");
		const snapshot = await agentSecretSnapshot(dir, dir);
		expect(Object.keys(snapshot.env)).toEqual(["MUSEPI_SECRET_API_TOKEN"]);
		const serialized = JSON.stringify(snapshot.env);
		expect(serialized).not.toContain("4242");
		expect(serialized).not.toContain(CONTACT_EMAIL);
		expect((await store.values()).map(value => value.name)).toEqual(["API_TOKEN"]);
	});
});

describe("fill_card / fill_contact (per-use confirmation)", () => {
	test("fill_card denies without touching the page; allow fills via CDP; every call asks again", async () => {
		const dir = makeDir();
		const store = new AgentSecretStore(dir);
		await store.setContact("HOME", { postalCode: CONTACT_POSTAL });
		await store.setCard(
			"VISA_PERSONAL",
			{ ...{ number: VISA_NUMBER, expMonth: 12, expYear: 2028, cvc: VISA_CVC, name: "LI LEI" }, billing: "HOME" },
			"pay",
		);
		cleanupTabs = seedTab();
		const asks: CredentialUseAsk[] = [];
		const decisions: CredentialUseDecision[] = ["deny", "allow", "deny"];
		const calls: unknown[] = [];
		const cardSpy = spyOn(cardFill, "fillCardIntoPage").mockImplementation(async (_cdp, values) => {
			calls.push(values);
			return {
				filled: ["Card number", "Expiry", "Security code", "Name on card", "Billing postal code"],
				missed: [],
			};
		});
		restoreSpies.push(() => cardSpy.mockRestore());
		const tool = new BrowserTool(
			makeSession(
				dir,
				cardUi(async ask => {
					asks.push(ask);
					return decisions.shift() ?? "deny";
				}),
			),
		);

		// First call: deny — nothing reaches the page.
		const denied = await tool.execute("1", { action: "fill_card", name: TAB, card: "VISA_PERSONAL" });
		expect(textOf(denied)).toContain("did not allow");
		expect(textOf(denied)).not.toContain(VISA_CVC);
		expect(calls).toEqual([]);
		expect(asks[0]).toEqual({
			kind: "card",
			name: "VISA_PERSONAL",
			origin: "https://shop.example.com",
			summary: "Visa •••• 4242 · 12/2028",
			fields: ["Card number", "Expiry", "Security code", "Name on card", "Billing postal code"],
		});

		// Second call: allow — the daemon types the card and reports roles only.
		const allowed = await tool.execute("2", { action: "fill_card", name: TAB, card: "VISA_PERSONAL" });
		expect(asks).toHaveLength(2);
		expect(calls).toHaveLength(1);
		expect(calls[0]).toMatchObject({
			origin: "https://shop.example.com",
			number: "4242424242424242",
			expMonth: 12,
			expYear: 2028,
			cvc: VISA_CVC,
			name: "LI LEI",
			postalCode: CONTACT_POSTAL,
		});
		const text = textOf(allowed);
		expect(text).toContain("Filled Card number, Expiry, Security code, Name on card, Billing postal code");
		expect(text).toContain("Nothing was submitted or paid");
		expect(text).not.toContain("4242424242424242");
		expect(text).not.toContain(VISA_CVC);
		expect(JSON.stringify(allowed)).not.toContain("4242424242424242");

		// Third call asks a third time (no always-allow); here it is denied again.
		const third = await tool.execute("3", { action: "fill_card", name: TAB, card: "VISA_PERSONAL" });
		expect(asks).toHaveLength(3);
		expect(calls).toHaveLength(1);
		expect(textOf(third)).toContain("did not allow");
	});

	test("fill_card refuses when the bound billing contact is gone or has no postal code, before asking", async () => {
		const dir = makeDir();
		const store = new AgentSecretStore(dir);
		await store.setContact("HOME", { postalCode: CONTACT_POSTAL });
		await store.setCard(
			"VISA_PERSONAL",
			{ number: VISA_NUMBER, expMonth: 12, expYear: 2028, billing: "HOME" },
			"pay",
		);
		cleanupTabs = seedTab();
		let asked = 0;
		const spy = spyOn(cardFill, "fillCardIntoPage").mockResolvedValue({ filled: [], missed: [] });
		restoreSpies.push(() => spy.mockRestore());
		const tool = new BrowserTool(
			makeSession(
				dir,
				cardUi(async () => {
					asked++;
					return "allow";
				}),
			),
		);
		await store.delete("HOME");
		await expect(tool.execute("1", { action: "fill_card", name: TAB, card: "VISA_PERSONAL" })).rejects.toThrow(
			/no longer available/u,
		);
		await store.setContact("HOME", { city: "Beijing" });
		await expect(tool.execute("1", { action: "fill_card", name: TAB, card: "VISA_PERSONAL" })).rejects.toThrow(
			/has no postal code/u,
		);
		expect(asked).toBe(0);
		expect(spy).not.toHaveBeenCalled();
	});

	test("fill_card enforces bot grant, workspace scope and kind; fill_contact does the same", async () => {
		const dir = makeDir();
		const store = new AgentSecretStore(dir);
		await store.setCard("VISA_PERSONAL", { number: VISA_NUMBER, expMonth: 12, expYear: 2028 }, "pay", "all", [
			"bot-b",
		]);
		await store.setContact("HOME_ADDRESS", { city: "Beijing" }, "ship", ["/elsewhere"]);
		cleanupTabs = seedTab();
		const spyCard = spyOn(cardFill, "fillCardIntoPage").mockResolvedValue({ filled: [], missed: [] });
		const spyContact = spyOn(contactFill, "fillContactIntoPage").mockResolvedValue({ filled: [], missed: [] });
		restoreSpies.push(
			() => spyCard.mockRestore(),
			() => spyContact.mockRestore(),
		);
		const tool = new BrowserTool(
			makeSession(
				dir,
				cardUi(async () => "allow"),
				{ botId: "bot-a" },
			),
		);
		await expect(tool.execute("1", { action: "fill_card", name: TAB, card: "VISA_PERSONAL" })).rejects.toThrow(
			/not granted to this bot/u,
		);
		await expect(tool.execute("1", { action: "fill_contact", name: TAB, contact: "HOME_ADDRESS" })).rejects.toThrow(
			/not allowed in this workspace/u,
		);
		await expect(tool.execute("1", { action: "fill_card", name: TAB })).rejects.toThrow(/requires 'card'/u);
		await expect(tool.execute("1", { action: "fill_contact", name: TAB })).rejects.toThrow(/requires 'contact'/u);
		await expect(tool.execute("1", { action: "fill_card", name: TAB, card: "HOME_ADDRESS" })).rejects.toThrow(
			/is not a saved card/u,
		);
		await expect(tool.execute("1", { action: "fill_contact", name: TAB, contact: "VISA_PERSONAL" })).rejects.toThrow(
			/is not a saved contact/u,
		);
		expect(spyCard).not.toHaveBeenCalled();
		expect(spyContact).not.toHaveBeenCalled();
	});

	test("fill_card refuses a non-https tab before asking", async () => {
		const dir = makeDir();
		const store = new AgentSecretStore(dir);
		await store.setCard("VISA_PERSONAL", { number: VISA_NUMBER, expMonth: 12, expYear: 2028 }, "pay");
		cleanupTabs = seedTab("http://shop.example.com/checkout");
		let asked = 0;
		const tool = new BrowserTool(
			makeSession(
				dir,
				cardUi(async () => {
					asked++;
					return "allow";
				}),
			),
		);
		await expect(tool.execute("1", { action: "fill_card", name: TAB, card: "VISA_PERSONAL" })).rejects.toThrow(
			/only types into an https page/u,
		);
		expect(asked).toBe(0);
	});

	test("fill_contact asks each time, types name/email/phone/address via CDP after allow, and reports roles only", async () => {
		const dir = makeDir();
		const store = new AgentSecretStore(dir);
		await store.setContact("HOME_ADDRESS", {
			name: "Li Lei",
			line1: "No. 1 Main Street",
			city: "Beijing",
			postalCode: CONTACT_POSTAL,
			phone: "+86 138 0000 0000",
			email: CONTACT_EMAIL,
		});
		cleanupTabs = seedTab("https://shop.example.com/shipping");
		const asks: CredentialUseAsk[] = [];
		const decisions: CredentialUseDecision[] = ["allow", "deny"];
		const calls: unknown[] = [];
		const spy = spyOn(contactFill, "fillContactIntoPage").mockImplementation(async (_cdp, values) => {
			calls.push(values);
			return { filled: ["Name", "Email", "Phone", "Address line 1", "City", "Postal code"], missed: ["Country"] };
		});
		restoreSpies.push(() => spy.mockRestore());
		const tool = new BrowserTool(
			makeSession(
				dir,
				cardUi(async ask => {
					asks.push(ask);
					return decisions.shift() ?? "deny";
				}),
			),
		);
		const result = await tool.execute("1", { action: "fill_contact", name: TAB, contact: "HOME_ADDRESS" });
		expect(asks[0]).toEqual({
			kind: "contact",
			name: "HOME_ADDRESS",
			origin: "https://shop.example.com",
			summary: "Li Lei · address · phone · email",
			fields: ["Name", "Email", "Phone", "Address line 1", "City", "Postal code"],
		});
		expect(calls).toHaveLength(1);
		expect(calls[0]).toMatchObject({
			origin: "https://shop.example.com",
			fields: {
				name: "Li Lei",
				email: CONTACT_EMAIL,
				phone: "+86 138 0000 0000",
				line1: "No. 1 Main Street",
				city: "Beijing",
				postalCode: CONTACT_POSTAL,
			},
		});
		const text = textOf(result);
		expect(text).toContain("Filled Name, Email, Phone, Address line 1, City, Postal code");
		expect(text).toContain("The page had no matching field for: Country.");
		expect(text).toContain("Nothing was submitted");
		expect(JSON.stringify(result)).not.toContain(CONTACT_EMAIL);
		expect(JSON.stringify(result)).not.toContain("No. 1 Main Street");
		// A second call asks again and can be denied.
		const second = await tool.execute("2", { action: "fill_contact", name: TAB, contact: "HOME_ADDRESS" });
		expect(asks).toHaveLength(2);
		expect(calls).toHaveLength(1);
		expect(textOf(second)).toContain("did not allow");
	});
});

describe("credential-use confirmation bridge and service route", () => {
	function hookBridge(options: Parameters<typeof createApprovalBridge>[4] = {}) {
		const requests: ReturnType<typeof credentialUseRequestPayload>[] = [];
		const ends: string[] = [];
		const bridge = createApprovalBridge(noop, noop, undefined, undefined, {
			timeoutMs: 0,
			...options,
			onCredentialUseRequest: record => {
				options.onCredentialUseRequest?.(record);
				requests.push(credentialUseRequestPayload(record));
			},
			onCredentialUseResolved: requestId => {
				options.onCredentialUseResolved?.(requestId);
				ends.push(requestId);
			},
		});
		return { bridge, requests, ends };
	}

	test("a fresh pending record is created per call, carries no values, and is answered via credential.useAnswer", async () => {
		const { bridge, requests, ends } = hookBridge();
		const ui = bridge.uiContext as unknown as { requestCredentialUse(ask: CredentialUseAsk): Promise<string> };
		const first = ui.requestCredentialUse({
			kind: "card",
			name: "VISA_PERSONAL",
			origin: "https://shop.example.com",
			summary: "Visa •••• 4242 · 12/2028",
			fields: ["Card number", "Expiry"],
			botId: "bot-a",
		});
		const second = ui.requestCredentialUse({
			kind: "card",
			name: "VISA_PERSONAL",
			origin: "https://shop.example.com",
			summary: "Visa •••• 4242 · 12/2028",
			fields: ["Card number", "Expiry"],
			botId: "bot-a",
		});
		expect(requests).toHaveLength(2);
		expect(requests[0]?.requestId).not.toBe(requests[1]?.requestId);
		expect(requests[0]).toEqual({
			requestId: expect.any(String),
			kind: "card",
			name: "VISA_PERSONAL",
			origin: "https://shop.example.com",
			summary: "Visa •••• 4242 · 12/2028",
			fields: ["Card number", "Expiry"],
			botId: "bot-a",
		});
		expect(JSON.stringify(requests)).not.toContain("4242424242424242");

		const service = new ApprovalService({ get: () => undefined, allSessions: () => [{ approvals: bridge }] });
		const firstId = requests[0]!.requestId;
		expect(service.credentialUseAnswer({ requestId: firstId, decision: "allow" })).toEqual({ ok: true });
		expect(await first).toBe("allow");
		expect(ends).toEqual([firstId]);
		expect(bridge.pendingCredentialUses?.size).toBe(1);
		// The answer settles once; a second answer for the same id is unknown.
		expect(() => service.credentialUseAnswer({ requestId: firstId, decision: "deny" })).toThrow(
			/Unknown credential use/u,
		);
		expect(service.credentialUseAnswer({ requestId: requests[1]!.requestId, decision: "deny" })).toEqual({
			ok: true,
		});
		expect(await second).toBe("deny");
		expect(bridge.recentResolutions().credentialUses.sort()).toEqual(requests.map(r => r.requestId).sort());
	});

	test("timeout resolves as deny (never an implicit allow) and records the resolution", async () => {
		const records: PendingCredentialUse[] = [];
		const ends: string[] = [];
		const bridge = createApprovalBridge(noop, noop, undefined, undefined, {
			timeoutMs: 25,
			onCredentialUseRequest: record => records.push(record),
			onCredentialUseResolved: requestId => ends.push(requestId),
		});
		const ui = bridge.uiContext as unknown as { requestCredentialUse(ask: CredentialUseAsk): Promise<string> };
		const decision = await ui.requestCredentialUse({
			kind: "contact",
			name: "HOME_ADDRESS",
			origin: "https://shop.example.com",
			summary: "Li Lei · address",
			fields: ["Name", "Address line 1"],
		});
		expect(decision).toBe("deny");
		expect(ends).toEqual([records[0]!.requestId]);
		expect(bridge.pendingCredentialUses?.size).toBe(0);
		expect(bridge.recentResolutions().credentialUses).toEqual([records[0]!.requestId]);
	});
});

describe("SecretService card/contact RPC", () => {
	function setup() {
		const dir = makeDir();
		const store = new AgentSecretStore(dir);
		const bridge = createApprovalBridge(noop, noop);
		const live = { approvals: bridge };
		const service = new SecretService({
			agentDir: () => dir,
			get: sessionId => (sessionId === "session-1" ? live : undefined),
			allSessions: () => [live][Symbol.iterator](),
		});
		return { dir, store, bridge, service };
	}

	test("secret.set / secret.update store and edit cards without exposing number or CVC", async () => {
		const { service, store } = setup();
		await service.set({ name: "HOME", value: undefined, kind: "contact", contact: { postalCode: CONTACT_POSTAL } });
		const card = await service.set({
			name: "VISA_PERSONAL",
			kind: "card",
			card: { number: VISA_NUMBER, expMonth: 12, expYear: 2028, cvc: VISA_CVC, name: "LI LEI", billing: "HOME" },
			bots: ["bot-a"],
		});
		expect(card.entry).toMatchObject({
			name: "VISA_PERSONAL",
			kind: "card",
			bots: ["bot-a"],
			card: { brand: "visa", last4: "4242", expMonth: 12, expYear: 2028, name: "LI LEI", billing: "HOME" },
		});
		const serialized = JSON.stringify({ card, list: await service.list() });
		expect(serialized).not.toContain("4242424242424242");
		expect(serialized).not.toContain(VISA_CVC);
		expect(await store.cardFill("VISA_PERSONAL")).toMatchObject({
			number: "4242424242424242",
			cvc: VISA_CVC,
			postalCode: CONTACT_POSTAL,
		});

		const updated = await service.update({
			name: "VISA_PERSONAL",
			bots: "all",
			card: { expMonth: 5, expYear: 2031, name: "", billing: "" },
		});
		expect(updated.entry).toMatchObject({
			bots: "all",
			card: { brand: "visa", last4: "4242", expMonth: 5, expYear: 2031 },
		});
		expect((await store.cardFill("VISA_PERSONAL"))?.number).toBe("4242424242424242");

		const contact = await service.set({
			name: "WORK",
			kind: "contact",
			contact: { name: "Li Lei", line1: "No. 2 Street", email: CONTACT_EMAIL },
			bots: ["bot-a"],
		});
		expect(contact.entry).toMatchObject({
			kind: "contact",
			contact: { name: "Li Lei", hasAddress: true, hasPhone: false, hasEmail: true },
		});
		expect(JSON.stringify(contact)).not.toContain(CONTACT_EMAIL);
		// updateContact: empty deletes, omitted keeps, non-empty sets.
		const edited = await service.update({
			name: "WORK",
			contact: { line1: "", phone: "+86 138 0000 0000", email: CONTACT_EMAIL },
		});
		expect(edited.entry.contact).toEqual({ name: "Li Lei", hasAddress: false, hasPhone: true, hasEmail: true });
		expect(JSON.stringify(edited)).not.toContain(CONTACT_EMAIL);
		await expect(service.update({ name: "WORK" })).rejects.toThrow(
			/needs scope, bots, login, card, contact or proxy metadata/u,
		);
	});

	test("secret.answer save persists cards/contacts from a card, defaulting the grant like other kinds", async () => {
		const { service, bridge, store } = setup();
		const ui = bridge.uiContext as unknown as AgentSecretUIContext;
		const cardPending = ui.requestSecret!({
			name: "VISA_PERSONAL",
			purpose: "pay",
			kind: "card",
			botId: "bot-a",
		});
		const cardId = [...bridge.pendingSecrets.keys()][0]!;
		await service.answer({
			requestId: cardId,
			action: "save",
			card: { number: VISA_NUMBER, expMonth: 12, expYear: 2028, cvc: VISA_CVC },
		});
		expect(await cardPending).toEqual({ action: "save" });
		expect(await store.getEntry("VISA_PERSONAL")).toMatchObject({
			kind: "card",
			bots: ["bot-a"],
			card: { brand: "visa", last4: "4242", expMonth: 12, expYear: 2028 },
		});
		// Answering a card request without card details fails clearly and leaves it pending.
		const failPending = ui.requestSecret!({ name: "CARD_2", purpose: "pay", kind: "card" });
		const failId = [...bridge.pendingSecrets.keys()][0]!;
		await expect(service.answer({ requestId: failId, action: "save" })).rejects.toThrow(/needs card details/u);
		expect(bridge.pendingSecrets.has(failId)).toBe(true);
		await service.answer({ requestId: failId, action: "cancel" });
		expect(await failPending).toEqual({ action: "cancel" });

		// A contact saved from a user session defaults to "all".
		const contactPending = ui.requestSecret!({ name: "HOME_ADDRESS", purpose: "ship", kind: "contact" });
		const contactId = [...bridge.pendingSecrets.keys()][0]!;
		await service.answer({
			requestId: contactId,
			action: "save",
			contact: { name: "Li Lei", email: CONTACT_EMAIL },
		});
		await contactPending;
		expect(await store.getEntry("HOME_ADDRESS")).toMatchObject({
			kind: "contact",
			bots: "all",
			contact: { name: "Li Lei", hasEmail: true },
		});
		expect(JSON.stringify(await service.list())).not.toContain(CONTACT_EMAIL);
	});
});
