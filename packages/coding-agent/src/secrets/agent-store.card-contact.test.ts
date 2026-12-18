import { describe, expect, it } from "bun:test";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { AgentSecretStore, detectCardBrand, luhnValid, normalizeCardNumber } from "./agent-store";

async function tempStore(): Promise<AgentSecretStore> {
	const dir = await fs.mkdtemp(path.join(tmpdir(), "musepi-card-contact-"));
	return new AgentSecretStore(dir);
}

const VISA = {
	number: "4242 4242 4242 4242",
	expMonth: 12,
	expYear: 2028,
	cvc: "123",
	name: "LI LEI",
};

describe("payment cards (store)", () => {
	it("validates the number with Luhn, strips spaces/hyphens and detects the brand", () => {
		expect(luhnValid("4242424242424242")).toBe(true);
		expect(luhnValid("4242424242424241")).toBe(false);
		expect(normalizeCardNumber("4242-4242 4242 4242")).toBe("4242424242424242");
		expect(() => normalizeCardNumber("4242424242424241")).toThrow(/Luhn/u);
		expect(() => normalizeCardNumber("42424242424")).toThrow(/12–19/u);
		expect(() => normalizeCardNumber("42424242424242424242")).toThrow(/12–19/u);
		expect(() => normalizeCardNumber("abc")).toThrow(/12–19/u);
		expect(detectCardBrand("4111111111111111")).toBe("visa");
		expect(detectCardBrand("5555555555554444")).toBe("mastercard");
		expect(detectCardBrand("2221000000000009")).toBe("mastercard");
		expect(detectCardBrand("378282246310005")).toBe("amex");
		expect(detectCardBrand("6011111111111117")).toBe("discover");
		expect(detectCardBrand("6200000000000005")).toBe("unionpay");
		expect(detectCardBrand("9999999999999999")).toBe("other");
	});

	it("stores the number and CVC only in the encrypted envelope; the view carries brand/last4/expiry/holder/billing", async () => {
		const store = await tempStore();
		await store.setContact("HOME", { postalCode: "100000", city: "Beijing" });
		const entry = await store.setCard("VISA_PERSONAL", { ...VISA, billing: "HOME" }, "checkout");
		expect(entry).toMatchObject({
			name: "VISA_PERSONAL",
			kind: "card",
			purpose: "checkout",
			bots: "all",
			card: { brand: "visa", last4: "4242", expMonth: 12, expYear: 2028, name: "LI LEI", billing: "HOME" },
		});
		const serialized = JSON.stringify({ entry, list: await store.list() });
		expect(serialized).not.toContain("4242424242424242");
		expect(serialized).not.toContain("4242 4242");
		expect(serialized).not.toContain("cvc");
		expect(serialized).not.toContain("123");
		const metaText = await fs.readFile(path.join(store.dir, "metadata.json"), "utf8");
		expect(metaText).not.toContain("4242424242424242");
		expect(metaText).not.toContain('"cvc"');
		// A card is never a bash value and getValue refuses it.
		expect(await store.getValue("VISA_PERSONAL")).toBeUndefined();
		expect(await store.available("VISA_PERSONAL")).toBe(true);
		expect((await store.values()).map(value => value.name)).toEqual([]);
		const fill = await store.cardFill("VISA_PERSONAL");
		expect(fill).toMatchObject({
			brand: "visa",
			last4: "4242",
			number: "4242424242424242",
			cvc: "123",
			expMonth: 12,
			expYear: 2028,
			name: "LI LEI",
			billing: "HOME",
			postalCode: "100000",
		});
	});

	it("validates expiry month/year, optional CVC digits, holder length and the billing contact reference", async () => {
		const store = await tempStore();
		const attempt = (overrides: Record<string, unknown>) => store.setCard("C", { ...VISA, ...overrides } as never);
		await expect(attempt({ expMonth: 0 })).rejects.toThrow(/month must be 1–12/u);
		await expect(attempt({ expMonth: 13 })).rejects.toThrow(/month must be 1–12/u);
		await expect(attempt({ expYear: 1999 })).rejects.toThrow(/year must be 2000–2100/u);
		await expect(attempt({ expYear: 2101 })).rejects.toThrow(/year must be 2000–2100/u);
		await expect(attempt({ cvc: "12" })).rejects.toThrow(/3 or 4 digits/u);
		await expect(attempt({ cvc: "12345" })).rejects.toThrow(/3 or 4 digits/u);
		await expect(attempt({ name: "x".repeat(201) })).rejects.toThrow(/at most 200/u);
		await expect(attempt({ billing: "MISSING" })).rejects.toThrow(/does not exist/u);
		// A plain secret or login is not a contact either.
		await store.set("API_TOKEN", "value-1234");
		await expect(attempt({ billing: "API_TOKEN" })).rejects.toThrow(/does not exist/u);
		// Optional CVC and holder: a card without them still saves and fills.
		const minimal = await store.setCard("MINIMAL_CARD", {
			number: "5555555555554444",
			expMonth: 1,
			expYear: 2031,
		});
		expect(minimal.card).toEqual({ brand: "mastercard", last4: "4444", expMonth: 1, expYear: 2031 });
		expect(await store.cardFill("MINIMAL_CARD")).toMatchObject({ number: "5555555555554444" });
		expect((await store.cardFill("MINIMAL_CARD"))?.cvc).toBeUndefined();
	});

	it("replacing a card rewrites the envelope (old number/CVC gone) and keeps/overrides bots only when asked", async () => {
		const store = await tempStore();
		await store.setCard("CARD", VISA, "first", "all", ["bot-a"]);
		const replaced = await store.setCard(
			"CARD",
			{ number: "4111111111111111", expMonth: 6, expYear: 2030 },
			"second",
		);
		expect(replaced.card).toEqual({ brand: "visa", last4: "1111", expMonth: 6, expYear: 2030 });
		// Omitting bots on a replacement keeps the stored grant.
		expect(replaced.bots).toEqual(["bot-a"]);
		const fill = await store.cardFill("CARD");
		expect(fill?.number).toBe("4111111111111111");
		expect(fill?.cvc).toBeUndefined();
		expect(JSON.stringify(replaced)).not.toContain("4242");
		// A card can only be replaced through its own kind, not as a plain secret.
		await expect(store.set("CARD", "value-1234")).rejects.toThrow(/through its own card form/u);
	});

	it("updates non-sensitive card metadata without touching the number or CVC; number/CVC edits are refused by omission", async () => {
		const store = await tempStore();
		await store.setContact("HOME", { postalCode: "100000" });
		await store.setCard("CARD", VISA, "checkout");
		const updated = await store.updateCard("CARD", { expMonth: 3, expYear: 2033, name: "WANG WU", billing: "HOME" });
		expect(updated.card).toEqual({
			brand: "visa",
			last4: "4242",
			expMonth: 3,
			expYear: 2033,
			name: "WANG WU",
			billing: "HOME",
		});
		expect(await store.cardFill("CARD")).toMatchObject({
			number: "4242424242424242",
			cvc: "123",
			postalCode: "100000",
		});
		// Empty holder clears the name; empty billing clears the binding.
		const cleared = await store.updateCard("CARD", { name: "", billing: "" });
		expect(cleared.card).toEqual({ brand: "visa", last4: "4242", expMonth: 3, expYear: 2033 });
		expect((await store.cardFill("CARD"))?.postalCode).toBeUndefined();
		await expect(store.updateCard("CARD", { expMonth: 14 })).rejects.toThrow(/1–12/u);
		await expect(store.updateCard("CARD", { billing: "MISSING" })).rejects.toThrow(/does not exist/u);
		await store.set("PLAIN", "value-1234");
		await expect(store.updateCard("PLAIN", { expMonth: 1 })).rejects.toThrow(/not a saved card/u);
		await expect(store.updateCard("MISSING", { expMonth: 1 })).rejects.toThrow(/not stored/u);
	});

	it("refuses to guess a billing postal code: a missing contact or one without postalCode throws", async () => {
		const store = await tempStore();
		await store.setContact("HOME", { postalCode: "100000" });
		await store.setCard("CARD", { ...VISA, billing: "HOME" });
		await store.delete("HOME");
		await expect(store.cardFill("CARD")).rejects.toThrow(/no longer available/u);
		await store.setContact("HOME", { city: "Beijing" });
		await expect(store.cardFill("CARD")).rejects.toThrow(/has no postal code/u);
	});
});

describe("contacts (store)", () => {
	it("seals the nine fields; the view lists only name + has-address/phone/email", async () => {
		const store = await tempStore();
		const entry = await store.setContact(
			"HOME",
			{
				name: "Li Lei",
				line1: "No. 1 Main Street",
				city: "Beijing",
				postalCode: "100000",
				country: "CN",
				phone: "+86 138 0000 0000",
				email: "lilei@example.com",
			},
			"shipping",
		);
		expect(entry).toMatchObject({
			name: "HOME",
			kind: "contact",
			purpose: "shipping",
			contact: { name: "Li Lei", hasAddress: true, hasPhone: true, hasEmail: true },
		});
		const serialized = JSON.stringify({ entry, list: await store.list() });
		for (const secret of ["No. 1 Main Street", "Beijing", "100000", "+86 138 0000 0000", "lilei@example.com"]) {
			expect(serialized).not.toContain(secret);
		}
		const metaText = await fs.readFile(path.join(store.dir, "metadata.json"), "utf8");
		for (const secret of ["No. 1 Main Street", "lilei@example.com", "+86 138"]) {
			expect(metaText).not.toContain(secret);
		}
		expect(await store.getValue("HOME")).toBeUndefined();
		expect(await store.available("HOME")).toBe(true);
		expect((await store.values()).map(value => value.name)).toEqual([]);
		expect(await store.contactFill("HOME")).toEqual({
			name: "Li Lei",
			line1: "No. 1 Main Street",
			city: "Beijing",
			postalCode: "100000",
			country: "CN",
			phone: "+86 138 0000 0000",
			email: "lilei@example.com",
		});
		// A contact with only an email has no address/phone flags.
		const emailOnly = await store.setContact("EMAIL_ONLY", { email: "a@example.com" });
		expect(emailOnly.contact).toEqual({ hasEmail: true, hasAddress: false, hasPhone: false });
		expect(emailOnly.contact?.name).toBeUndefined();
	});

	it("validates field lengths and requires at least one non-empty field", async () => {
		const store = await tempStore();
		await expect(store.setContact("EMPTY", {})).rejects.toThrow(/at least one non-empty field/u);
		await expect(store.setContact("EMPTY", { name: "   ", city: "" })).rejects.toThrow(
			/at least one non-empty field/u,
		);
		await expect(store.setContact("BAD", { name: "x".repeat(201) })).rejects.toThrow(/at most 200/u);
		await expect(store.setContact("BAD", { line1: "x".repeat(301) })).rejects.toThrow(/at most 300/u);
		await expect(store.setContact("BAD", { city: "x".repeat(121) })).rejects.toThrow(/at most 120/u);
		await expect(store.setContact("BAD", { postalCode: "x".repeat(41) })).rejects.toThrow(/at most 40/u);
		await expect(store.setContact("BAD", { country: "x".repeat(81) })).rejects.toThrow(/at most 80/u);
		await expect(store.setContact("BAD", { phone: "x".repeat(61) })).rejects.toThrow(/at most 60/u);
		await expect(store.setContact("BAD", { email: "x".repeat(255) })).rejects.toThrow(/at most 254/u);
		// Replacing through the plain-secret path is refused.
		await store.setContact("HOME", { city: "Beijing" });
		await expect(store.set("HOME", "value-1234")).rejects.toThrow(/through its own contact form/u);
	});

	it("updateContact: omitted keeps, empty deletes, non-empty sets, and clearing everything is refused", async () => {
		const store = await tempStore();
		await store.setContact("HOME", {
			name: "Li Lei",
			line1: "No. 1 Main Street",
			city: "Beijing",
			postalCode: "100000",
			phone: "+86 138 0000 0000",
		});
		const updated = await store.updateContact("HOME", {
			city: "Shanghai",
			phone: "",
			email: "new@example.com",
			// name/line1/postalCode omitted: kept.
		});
		expect(updated.contact).toEqual({ name: "Li Lei", hasAddress: true, hasPhone: false, hasEmail: true });
		const fill = await store.contactFill("HOME");
		expect(fill).toEqual({
			name: "Li Lei",
			line1: "No. 1 Main Street",
			city: "Shanghai",
			postalCode: "100000",
			email: "new@example.com",
		});
		expect(JSON.stringify(updated)).not.toContain("Shanghai");
		expect(JSON.stringify(updated)).not.toContain("new@example.com");
		// Clearing all remaining fields is refused and changes nothing.
		await expect(
			store.updateContact("HOME", { name: "", line1: "", city: "", postalCode: "", email: "" }),
		).rejects.toThrow(/at least one non-empty field/u);
		expect((await store.contactFill("HOME"))?.city).toBe("Shanghai");
		await expect(store.updateContact("HOME", { city: "x".repeat(121) })).rejects.toThrow(/at most 120/u);
		await store.set("PLAIN", "value-1234");
		await expect(store.updateContact("PLAIN", { city: "Beijing" })).rejects.toThrow(/not a saved contact/u);
		await expect(store.updateContact("MISSING", { city: "Beijing" })).rejects.toThrow(/not stored/u);
	});
});
