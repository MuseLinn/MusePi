/**
 * W510: the fill_card / fill_contact in-page scripts fill the fields they can
 * match by autocomplete / type / label, never click a submit or pay button,
 * never submit a form, re-check the bound https origin, and report roles only.
 */

import { afterAll, afterEach, describe, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { CARD_FILL_SCRIPT, type CardFillReport, type CardFillValues } from "../src/tools/browser/card-fill";
import { CONTACT_FILL_SCRIPT, type ContactFillReport, type ContactFillValues } from "../src/tools/browser/contact-fill";

interface DomInput {
	value: string;
}
interface DomDocument {
	body: { innerHTML: string };
	querySelector(selector: string): { addEventListener(type: string, handler: () => void): void } | null;
	getElementById(id: string): DomInput | null;
}
const dom = (): DomDocument => document as unknown as DomDocument;
const happyWindow = (globalThis as unknown as { window?: { matchMedia?: unknown } }).window;
const happyLocation = (globalThis as unknown as { location?: { origin?: string } }).location;

// The scripts re-check the bound https origin in the page. Register happy-dom
// on the shop origin so the positive cases run as a real https checkout page.
if (
	!GlobalRegistrator.isRegistered ||
	happyLocation?.origin !== "https://shop.example.com" ||
	typeof happyWindow?.matchMedia !== "function"
) {
	if (GlobalRegistrator.isRegistered) GlobalRegistrator.unregister();
	GlobalRegistrator.register({ url: "https://shop.example.com/" });
}

const htmlProto = (globalThis as unknown as { HTMLElement: { prototype: Record<string, unknown> } }).HTMLElement
	.prototype;

const originalRect = htmlProto.getBoundingClientRect;
htmlProto.getBoundingClientRect = function getBoundingClientRect() {
	return { x: 0, y: 0, top: 0, left: 0, right: 100, bottom: 20, width: 100, height: 20, toJSON: () => ({}) };
};

const runCard = (values: CardFillValues): CardFillReport => {
	const fill = new Function(`return (${CARD_FILL_SCRIPT})`)() as (input: CardFillValues) => CardFillReport;
	return fill(values);
};
const runContact = (values: ContactFillValues): ContactFillReport => {
	const fill = new Function(`return (${CONTACT_FILL_SCRIPT})`)() as (input: ContactFillValues) => ContactFillReport;
	return fill(values);
};
const inputValue = (id: string): string => dom().getElementById(id)?.value ?? "";
const render = (html: string): void => {
	dom().body.innerHTML = html;
};

afterEach(() => {
	dom().body.innerHTML = "";
});
afterAll(() => {
	htmlProto.getBoundingClientRect = originalRect;
});

const CARD_VALUES: CardFillValues = {
	origin: "https://shop.example.com",
	number: "4242424242424242",
	expMonth: 12,
	expYear: 2028,
	cvc: "123",
	name: "LI LEI",
	postalCode: "100000",
};

describe("fill_card script (W510)", () => {
	it("fills number, split expiry, CVC, holder and billing postal code; never clicks submit", () => {
		render(`
			<form id="checkout">
				<label>Card number <input id="num" autocomplete="cc-number" /></label>
				<label>Month <input id="mm" autocomplete="cc-exp-month" /></label>
				<label>Year <input id="yy" autocomplete="cc-exp-year" /></label>
				<label>CVC <input id="cvc" name="cvc" maxlength="4" /></label>
				<label>Name on card <input id="holder" autocomplete="cc-name" /></label>
				<label>ZIP <input id="zip" autocomplete="postal-code" /></label>
				<button type="submit" id="pay">Pay now</button>
			</form>
		`);
		let clicks = 0;
		let submits = 0;
		for (const button of [dom().getElementById("pay")]) {
			// addEventListener through the typed shim (querySelector by id for happy-dom).
			void button;
		}
		dom()
			.querySelector("#pay")
			?.addEventListener("click", () => {
				clicks++;
			});
		dom()
			.querySelector("#checkout")
			?.addEventListener("submit", () => {
				submits++;
			});
		const report = runCard(CARD_VALUES);
		expect(report).toEqual({
			filled: ["Card number", "Expiry", "Security code", "Name on card", "Billing postal code"],
			missed: [],
		});
		expect(inputValue("num")).toBe("4242424242424242");
		expect(inputValue("mm")).toBe("12");
		expect(inputValue("yy")).toBe("2028");
		expect(inputValue("cvc")).toBe("123");
		expect(inputValue("holder")).toBe("LI LEI");
		expect(inputValue("zip")).toBe("100000");
		expect(clicks).toBe(0);
		expect(submits).toBe(0);
		const serialized = JSON.stringify(report);
		for (const secret of ["4242424242424242", "123", "LI LEI", "100000"]) {
			expect(serialized).not.toContain(secret);
		}
	});

	it("fills a combined expiry field in MM/YY, skips optional fields that are absent, and reports misses", () => {
		render(`
			<form>
				<label>Card number <input id="num" name="cardnumber" /></label>
				<label>Expiry <input id="exp" name="expiry" maxlength="5" /></label>
				<button type="submit">Pay</button>
			</form>
		`);
		const report = runCard({ ...CARD_VALUES, cvc: undefined, name: undefined, postalCode: undefined });
		expect(report.filled).toEqual(["Card number", "Expiry"]);
		expect(report.missed).toEqual([]);
		expect(inputValue("exp")).toBe("12/28");
		// Asking for fields the page does not have reports them as missed, not guessed.
		const withExtras = runCard(CARD_VALUES);
		expect(withExtras.filled).toEqual(["Card number", "Expiry"]);
		expect(withExtras.missed).toEqual(["Security code", "Name on card", "Billing postal code"]);
	});

	it("refuses a page with no card-number field (types nothing) and a different origin", () => {
		render(`<form><input id="search" name="q" placeholder="Search" /><button type="submit">Go</button></form>`);
		const noField = runCard(CARD_VALUES);
		expect(noField.filled).toEqual([]);
		expect(noField.problem).toBe("This page has no card-number field.");
		expect(inputValue("search")).toBe("");

		render(`<form><label>Card number <input id="num" autocomplete="cc-number" /></label></form>`);
		// In happy-dom location.origin is http://localhost, never the bound https origin.
		const wrongOrigin = runCard({ ...CARD_VALUES, origin: "https://other.example" });
		expect(wrongOrigin).toEqual({
			filled: [],
			missed: [],
			problem: "The page origin changed before the card could be filled.",
		});
		expect(inputValue("num")).toBe("");
	});
});

describe("fill_contact script (W510)", () => {
	it("fills name, email, phone and address fields; never clicks submit; does not take the cardholder name", () => {
		render(`
			<form>
				<input id="holder" autocomplete="cc-name" placeholder="Name on card" />
				<label>Full name <input id="name" autocomplete="name" /></label>
				<label>Email <input id="email" type="email" /></label>
				<label>Phone <input id="phone" type="tel" /></label>
				<label>Street <input id="line1" autocomplete="address-line1" /></label>
				<label>Apt <input id="line2" autocomplete="address-line2" /></label>
				<label>City <input id="city" autocomplete="address-level2" /></label>
				<label>State <input id="region" autocomplete="address-level1" /></label>
				<label>ZIP <input id="zip" autocomplete="postal-code" /></label>
				<label>Country <input id="country" autocomplete="country-name" /></label>
				<button type="submit" id="save">Save address</button>
			</form>
		`);
		let clicks = 0;
		dom()
			.querySelector("#save")
			?.addEventListener("click", () => {
				clicks++;
			});
		const report = runContact({
			origin: "https://shop.example.com",
			fields: {
				name: "Li Lei",
				email: "lilei@example.com",
				phone: "+86 138 0000 0000",
				line1: "No. 1 Main Street",
				line2: "Room 5",
				city: "Beijing",
				region: "Beijing",
				postalCode: "100000",
				country: "CN",
			},
		});
		expect(report.missed).toEqual([]);
		expect(report.filled).toEqual([
			"Name",
			"Email",
			"Phone",
			"Address line 1",
			"Address line 2",
			"City",
			"Region",
			"Postal code",
			"Country",
		]);
		expect(inputValue("name")).toBe("Li Lei");
		expect(inputValue("email")).toBe("lilei@example.com");
		expect(inputValue("phone")).toBe("+86 138 0000 0000");
		expect(inputValue("line1")).toBe("No. 1 Main Street");
		expect(inputValue("line2")).toBe("Room 5");
		expect(inputValue("city")).toBe("Beijing");
		expect(inputValue("region")).toBe("Beijing");
		expect(inputValue("zip")).toBe("100000");
		expect(inputValue("country")).toBe("CN");
		// The cardholder field is never used for the contact's name.
		expect(inputValue("holder")).toBe("");
		expect(clicks).toBe(0);
		const serialized = JSON.stringify(report);
		for (const secret of ["Li Lei", "lilei@example.com", "+86 138 0000 0000", "No. 1 Main Street"]) {
			expect(serialized).not.toContain(secret);
		}
	});

	it("matches by aria-label/placeholder/name and reports unmatched roles", () => {
		render(`
			<form>
				<input id="n" aria-label="Your name" />
				<input id="e" placeholder="Email address" />
				<input id="p" name="mobile" />
				<input id="a" placeholder="Street address" />
			</form>
		`);
		const report = runContact({
			origin: "https://shop.example.com",
			fields: { name: "Li Lei", email: "lilei@example.com", phone: "12345", line1: "No. 1", city: "Beijing" },
		});
		expect(report.filled).toEqual(["Name", "Email", "Phone", "Address line 1"]);
		expect(report.missed).toEqual(["City"]);
		expect(inputValue("n")).toBe("Li Lei");
		expect(inputValue("e")).toBe("lilei@example.com");
		expect(inputValue("p")).toBe("12345");
		expect(inputValue("a")).toBe("No. 1");
	});

	it("refuses a different origin and fills nothing", () => {
		render(`<form><input id="name" autocomplete="name" /></form>`);
		const report = runContact({ origin: "https://other.example", fields: { name: "Li Lei" } });
		expect(report).toEqual({
			filled: [],
			missed: [],
			problem: "The page origin changed before the contact could be filled.",
		});
		expect(inputValue("name")).toBe("");
	});
});
