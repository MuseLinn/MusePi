import "./happy-dom-shim"; // shared wiring imports the card module graph, which touches DOM at evaluation time.
import { describe, expect, test } from "bun:test";
import type { SecretAnswer, SecretRequest } from "@musepi/client-core/src/components/SecretCard";
import {
	secretAnswerToParams,
	secretRequestFromPayload,
} from "@musepi/client-ui-conversation/src/client/secret-wiring";
import type { SecretAnswerParams, SecretRequestPayload } from "@musepi/pi-wire";

const MINIMAL: SecretRequestPayload = {
	requestId: "r1",
	name: "EXAMPLE_KEY",
	purpose: "Deploy to staging",
	kind: "fill",
	delivery: "env",
};

function keysOf(value: object): string[] {
	return Object.keys(value).sort();
}

describe("secretRequestFromPayload — shape guard and kinds", () => {
	test("rejects non-objects, missing required fields and unknown kinds", () => {
		expect(secretRequestFromPayload(null)).toBeUndefined();
		expect(secretRequestFromPayload(undefined)).toBeUndefined();
		expect(secretRequestFromPayload([])).toBeUndefined();
		expect(secretRequestFromPayload("secret")).toBeUndefined();
		for (const bad of [
			{ ...MINIMAL, requestId: 1 },
			{ ...MINIMAL, name: null },
			{ ...MINIMAL, purpose: undefined },
			{ ...MINIMAL, kind: "replace" },
			{ ...MINIMAL, kind: undefined },
		]) {
			expect(secretRequestFromPayload(bad)).toBeUndefined();
		}
	});

	test("accepts all five kinds and forwards only the required fields on a minimal push", () => {
		for (const kind of ["fill", "allow", "login", "card", "contact"] as const) {
			const mapped = secretRequestFromPayload({ ...MINIMAL, kind });
			expect(mapped).toEqual({
				requestId: "r1",
				name: "EXAMPLE_KEY",
				purpose: "Deploy to staging",
				kind,
				delivery: "env",
			});
			expect(keysOf(mapped!)).toEqual(["delivery", "kind", "name", "purpose", "requestId"]);
		}
	});

	test("defaults missing or unknown delivery to env", () => {
		const { delivery: _omitted, ...withoutDelivery } = MINIMAL;
		expect(secretRequestFromPayload(withoutDelivery)?.delivery).toBe("env");
		expect(secretRequestFromPayload({ ...MINIMAL, delivery: "carrier-pigeon" })?.delivery).toBe("env");
		expect(secretRequestFromPayload({ ...MINIMAL, delivery: "file" })?.delivery).toBe("file");
	});
});

describe("secretRequestFromPayload — every payload field", () => {
	test("maps a complete login push without dropping or inventing fields", () => {
		const payload: SecretRequestPayload = {
			requestId: "r-login",
			name: "IEEE_ACCOUNT",
			purpose: "Sign in to check the submission status.",
			kind: "login",
			delivery: "file",
			site: "author.ieee.org",
			helpUrl: "https://author.ieee.org/login",
			providerHint: "No saved login yet.",
			extraFields: [{ label: "PIN" }, { label: "会员号", hidden: false }, { label: "区域", hidden: true }],
			alsoOn: ["https://sso.example.org", "https://accounts.example.org:8443"],
			billingContacts: ["HOME", "WORK"],
			billing: "HOME",
			botId: "bot-researcher",
			botName: "Researcher",
			alternatives: [
				{ name: "IEEE_OLD", purpose: "older login", site: "author.ieee.org", username: "li" },
				{
					name: "OP_IEEE",
					purpose: "provider login",
					source: { provider: "onepassword", label: "1Password", vault: "Work" },
					readOnly: true,
				},
			],
		};
		const mapped = secretRequestFromPayload(payload);
		expect(mapped).toEqual({
			requestId: "r-login",
			name: "IEEE_ACCOUNT",
			purpose: "Sign in to check the submission status.",
			kind: "login",
			delivery: "file",
			site: "author.ieee.org",
			helpUrl: "https://author.ieee.org/login",
			providerHint: "No saved login yet.",
			extraFields: [{ label: "PIN" }, { label: "会员号", hidden: false }, { label: "区域", hidden: true }],
			alsoOn: ["https://sso.example.org", "https://accounts.example.org:8443"],
			billingContacts: ["HOME", "WORK"],
			billing: "HOME",
			botId: "bot-researcher",
			botName: "Researcher",
			alternatives: payload.alternatives,
		});
		expect("http" in mapped!).toBe(false);
		// `hidden: undefined` must stay absent rather than being materialized.
		expect(Object.keys(mapped!.extraFields![0]!)).toEqual(["label"]);
	});

	test("validates HTTP delivery metadata and keeps it only for delivery http", () => {
		const withHttp: SecretRequestPayload = {
			...MINIMAL,
			name: "HTTP_API",
			delivery: "http",
			http: {
				scheme: "header",
				header: "X-API-Key",
				origins: ["https://api.example.com", "https://admin.example.com"],
			},
		};
		expect(secretRequestFromPayload(withHttp)?.http).toEqual({
			scheme: "header",
			header: "X-API-Key",
			origins: ["https://api.example.com", "https://admin.example.com"],
		});

		// Non-http delivery never carries the HTTP block.
		const envWithHttp = secretRequestFromPayload({
			...withHttp,
			delivery: "env",
		});
		expect(envWithHttp?.delivery).toBe("env");
		expect("http" in envWithHttp!).toBe(false);

		// An http delivery with a broken block keeps the delivery (generic note)
		// but drops the unusable config.
		for (const bad of [
			undefined,
			{ scheme: "digest", origins: ["https://api.example.com"] },
			{ scheme: "bearer", origins: [] },
			{ scheme: "bearer", origins: [123] },
		]) {
			const mapped = secretRequestFromPayload({ ...withHttp, http: bad });
			expect(mapped?.delivery).toBe("http");
			expect("http" in mapped!).toBe(false);
		}
	});

	test("forwards string fields only when they are strings; empty bot ids stay absent", () => {
		const mapped = secretRequestFromPayload({
			...MINIMAL,
			site: "author.ieee.org",
			helpUrl: "https://example.com/help",
			providerHint: "hint",
			billing: "HOME",
			botId: "bot-1",
			botName: "Researcher",
		});
		expect(mapped).toMatchObject({
			site: "author.ieee.org",
			helpUrl: "https://example.com/help",
			providerHint: "hint",
			billing: "HOME",
			botId: "bot-1",
			botName: "Researcher",
		});

		const wrongTypes = secretRequestFromPayload({
			...MINIMAL,
			site: 12,
			helpUrl: null,
			providerHint: false,
			billing: [],
			botId: "",
			botName: "",
		});
		for (const key of ["site", "helpUrl", "providerHint", "billing", "botId", "botName"]) {
			expect(key in wrongTypes!).toBe(false);
		}
	});

	test("validates login extraFields: preserves order/hidden, skips malformed entries, omits empty lists", () => {
		const mapped = secretRequestFromPayload({
			...MINIMAL,
			extraFields: [
				{ label: "PIN" },
				{ label: "会员号", hidden: false },
				{ label: 7, hidden: true },
				null,
				{ hidden: true },
				{ label: "" },
				{ label: "区域", hidden: "yes" },
			],
		});
		expect(mapped?.extraFields).toEqual([{ label: "PIN" }, { label: "会员号", hidden: false }, { label: "区域" }]);
		expect(Object.keys(mapped!.extraFields![0]!)).toEqual(["label"]);

		for (const extraFields of [[], "PIN", undefined]) {
			const result = secretRequestFromPayload({ ...MINIMAL, extraFields });
			expect("extraFields" in result!).toBe(false);
		}
	});

	test("validates alsoOn and billingContacts string lists, omitting empty alsoOn", () => {
		const mapped = secretRequestFromPayload({
			...MINIMAL,
			alsoOn: ["https://a.example", 3, null, "", "https://b.example:8443"],
			billingContacts: ["HOME", 7, "WORK"],
		});
		expect(mapped?.alsoOn).toEqual(["https://a.example", "", "https://b.example:8443"]);
		expect(mapped?.billingContacts).toEqual(["HOME", "WORK"]);

		const emptyAlsoOn = secretRequestFromPayload({ ...MINIMAL, alsoOn: [] });
		expect("alsoOn" in emptyAlsoOn!).toBe(false);

		// Mirrors the previous main-chat mapping: an explicit (even empty)
		// billingContacts array survives; a non-array does not.
		const emptyBilling = secretRequestFromPayload({ ...MINIMAL, billingContacts: [] });
		expect(emptyBilling?.billingContacts).toEqual([]);
		for (const bad of ["HOME", 4]) {
			const result = secretRequestFromPayload({ ...MINIMAL, alsoOn: bad, billingContacts: bad });
			expect("alsoOn" in result!).toBe(false);
			expect("billingContacts" in result!).toBe(false);
		}
	});

	test("forwards non-empty alternatives (with source/readOnly) and omits empty or invalid ones", () => {
		const alternatives: NonNullable<SecretRequest["alternatives"]> = [
			{
				name: "OP_KEY",
				purpose: "provider key",
				source: { provider: "bitwarden", label: "Bitwarden" },
				readOnly: true,
			},
		];
		expect(secretRequestFromPayload({ ...MINIMAL, alternatives })?.alternatives).toEqual(alternatives);
		for (const bad of [[], undefined, "OP_KEY"]) {
			expect("alternatives" in secretRequestFromPayload({ ...MINIMAL, alternatives: bad })!).toBe(false);
		}
	});
});

describe("secretAnswerToParams — every answer field", () => {
	test("minimal cancel carries only requestId and action", () => {
		const params = secretAnswerToParams({ requestId: "r1", action: "cancel" });
		expect(params).toEqual({ requestId: "r1", action: "cancel" });
		expect(keysOf(params)).toEqual(["action", "requestId"]);
	});

	test("fill save forwards value, scope, delivery, http and bot grant", () => {
		const answer: SecretAnswer = {
			requestId: "r-http",
			action: "save",
			value: "s3cret-value",
			scope: "workspace",
			delivery: "http",
			http: {
				scheme: "basic",
				username: "alice",
				origins: ["https://api.example.com", "https://admin.example.com"],
			},
			bots: ["bot-researcher"],
		};
		const params: SecretAnswerParams = secretAnswerToParams(answer);
		expect(params).toEqual({
			requestId: "r-http",
			action: "save",
			value: "s3cret-value",
			scope: "workspace",
			delivery: "http",
			http: {
				scheme: "basic",
				username: "alice",
				origins: ["https://api.example.com", "https://admin.example.com"],
			},
			bots: ["bot-researcher"],
		});
		expect(keysOf(params)).toEqual(["action", "bots", "delivery", "http", "requestId", "scope", "value"]);
	});

	test("bots: all and scope: all pass through unchanged", () => {
		expect(
			secretAnswerToParams({
				requestId: "r1",
				action: "save",
				value: "v",
				scope: "all",
				delivery: "env",
				bots: "all",
			}),
		).toEqual({ requestId: "r1", action: "save", value: "v", scope: "all", delivery: "env", bots: "all" });
	});

	test("login save forwards login extras/alsoOn and leaves unrelated answer fields out", () => {
		const login: NonNullable<SecretAnswer["login"]> = {
			site: "author.ieee.org",
			username: "li@example.com",
			exactHost: true,
			hosts: ["author.ieee.org"],
			totp: "JBSWY3DPEHPK3PXP",
			extraFields: [
				{ label: "PIN", value: "4321", hidden: true },
				{ label: "会员号", value: "M-7788", hidden: false },
			],
			alsoOn: ["https://sso.example.org", "https://accounts.example.org:8443"],
		};
		const params = secretAnswerToParams({
			requestId: "r-login",
			action: "save",
			value: "pw-value",
			scope: "all",
			bots: ["bot-researcher"],
			login,
		});
		expect(params).toEqual({
			requestId: "r-login",
			action: "save",
			value: "pw-value",
			scope: "all",
			bots: ["bot-researcher"],
			login,
		});
		for (const key of ["delivery", "http", "card", "contact", "picked"]) {
			expect(key in params).toBe(false);
		}
	});

	test("card save forwards the card object; contact save forwards the contact object", () => {
		const card: NonNullable<SecretAnswer["card"]> = {
			number: "4242424242424242",
			expMonth: 12,
			expYear: 2028,
			cvc: "123",
			name: "LI LEI",
			billing: "HOME",
		};
		const cardParams = secretAnswerToParams({
			requestId: "r-card",
			action: "save",
			scope: "all",
			card,
		});
		expect(cardParams).toEqual({ requestId: "r-card", action: "save", scope: "all", card });
		for (const key of ["value", "delivery", "http", "contact", "login", "bots", "picked"]) {
			expect(key in cardParams).toBe(false);
		}

		const contact: NonNullable<SecretAnswer["contact"]> = {
			name: "Li Lei",
			line1: "No. 1 Main Street",
			email: "lilei@example.com",
		};
		const contactParams = secretAnswerToParams({
			requestId: "r-contact",
			action: "save",
			scope: "workspace",
			contact,
		});
		expect(contactParams).toEqual({ requestId: "r-contact", action: "save", scope: "workspace", contact });
	});

	test("allow with picked forwards picked; invalid delivery/http are dropped", () => {
		expect(secretAnswerToParams({ requestId: "r1", action: "allow", picked: "IEEE_OLD" })).toEqual({
			requestId: "r1",
			action: "allow",
			picked: "IEEE_OLD",
		});
		expect(secretAnswerToParams({ requestId: "r1", action: "allow" })).toEqual({
			requestId: "r1",
			action: "allow",
		});

		const bad = secretAnswerToParams({
			requestId: "r1",
			action: "save",
			value: "v",
			delivery: "smoke-signal" as never,
			http: { scheme: "digest", origins: ["https://api.example.com"] } as never,
		});
		expect(bad).toEqual({ requestId: "r1", action: "save", value: "v" });
		expect("delivery" in bad).toBe(false);
		expect("http" in bad).toBe(false);

		// A valid delivery stays while a malformed http block is omitted.
		const deliveryOnly = secretAnswerToParams({
			requestId: "r1",
			action: "save",
			value: "v",
			delivery: "http",
			http: { scheme: "bearer", origins: [] },
		});
		expect(deliveryOnly).toEqual({ requestId: "r1", action: "save", value: "v", delivery: "http" });
	});
});
