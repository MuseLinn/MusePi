/**
 * Type a saved contact into a web form — from the daemon's own CDP connection
 * so the stored values never enter model code, run results or logs. It fills
 * the matched fields only: it never clicks a submit button or submits a form.
 */

import type { SecretContactFields } from "@musepi/pi-wire";

export interface ContactFillValues {
	/** Exact https origin the confirmation was shown for (re-checked in the page). */
	origin: string;
	fields: SecretContactFields;
}

export interface ContactFillReport {
	/** Field roles actually typed, e.g. "Name", "Email". Never values. */
	filled: string[];
	/** Field roles the page had no matching input for. */
	missed: string[];
	/** A page-level refusal (wrong origin). */
	problem?: string;
}

/** The field roles in fill order, with the label shown on the confirmation card. */
export const CONTACT_FILL_ROLES: ReadonlyArray<{ key: keyof SecretContactFields; role: string }> = [
	{ key: "name", role: "Name" },
	{ key: "email", role: "Email" },
	{ key: "phone", role: "Phone" },
	{ key: "line1", role: "Address line 1" },
	{ key: "line2", role: "Address line 2" },
	{ key: "city", role: "City" },
	{ key: "region", role: "Region" },
	{ key: "postalCode", role: "Postal code" },
	{ key: "country", role: "Country" },
];

export const CONTACT_FILL_SCRIPT = `(values) => {
	if (location.protocol !== "https:" || location.origin !== values.origin) {
		return { filled: [], missed: [], problem: "The page origin changed before the contact could be filled." };
	}
	const isVisible = el => {
		const rect = el.getBoundingClientRect();
		const style = getComputedStyle(el);
		return rect.width > 0 && rect.height > 0 && style.visibility !== "hidden" && style.display !== "none";
	};
	const inputs = [...document.querySelectorAll("input")].filter(el => isVisible(el) && !el.disabled && !el.readOnly);
	const fillable = el => ["text", "tel", "number", "email", "search", ""].includes((el.getAttribute("type") ?? "text").toLowerCase());
	const autocomplete = el => (el.getAttribute("autocomplete") ?? "").toLowerCase();
	const labelText = el => {
		const parts = [];
		if (el.labels) for (const label of el.labels) parts.push(label.textContent ?? "");
		const aria = el.getAttribute("aria-label"); if (aria) parts.push(aria);
		const labelledby = el.getAttribute("aria-labelledby");
		if (labelledby) for (const id of labelledby.split(/\\s+/)) { const n = document.getElementById(id); if (n) parts.push(n.textContent ?? ""); }
		return parts.join(" ").toLowerCase();
	};
	const hay = el => [el.name, el.id, el.placeholder, el.getAttribute("aria-label"), autocomplete(el), labelText(el)].filter(Boolean).join(" ").toLowerCase();
	const has = (el, words) => { const h = hay(el); return words.some(w => h.includes(w)); };
	const pool = inputs.filter(fillable);
	const used = new Set();
	const filled = [];
	const missed = [];
	const set = (el, value) => {
		if (!el || value === undefined || value === null || value === "") return false;
		const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
		setter.call(el, String(value));
		el.dispatchEvent(new Event("input", { bubbles: true }));
		el.dispatchEvent(new Event("change", { bubbles: true }));
		el.dispatchEvent(new Event("blur", { bubbles: true }));
		return true;
	};
	const pick = (role, find) => {
		const el = pool.find(candidate => !used.has(candidate) && find(candidate));
		if (!el) { missed.push(role); return undefined; }
		used.add(el);
		return el;
	};
	const fields = values.fields || {};

	if (fields.name) {
		const el = pick("Name", candidate => {
			const ac = autocomplete(candidate);
			if (ac.includes("cc-name") || ac.includes("username") || ac.includes("organization") || ac.includes("company")) return false;
			if (has(candidate, ["cardholder", "card holder", "company", "organization", "username", "user name", "卡组织", "公司"])) return false;
			return ac === "name" || ac.includes(" name") || has(candidate, ["full name", "your name", "name", "姓名", "联系人"]);
		});
		if (el && !set(el, fields.name)) missed.push("Name");
		else if (el) filled.push("Name");
	}
	if (fields.email) {
		const el = pick("Email", candidate => candidate.type === "email" || autocomplete(candidate).includes("email") || has(candidate, ["email", "e-mail", "邮箱", "邮件"]));
		if (el && !set(el, fields.email)) missed.push("Email");
		else if (el) filled.push("Email");
	}
	if (fields.phone) {
		const el = pick("Phone", candidate => candidate.type === "tel" || autocomplete(candidate).includes("tel") || has(candidate, ["phone", "mobile", "tel", "手机", "电话"]));
		if (el && !set(el, fields.phone)) missed.push("Phone");
		else if (el) filled.push("Phone");
	}
	if (fields.line1) {
		const el = pick("Address line 1", candidate => {
			if (has(candidate, ["address line 2", "address-line2", "address2", "line 2", "apt", "suite", "unit", "门牌", "楼层"])) return false;
			return autocomplete(candidate).includes("address-line1") || has(candidate, ["address line 1", "address-line1", "address1", "street address", "street", "address", "街道", "详细地址", "地址"]);
		});
		if (el && !set(el, fields.line1)) missed.push("Address line 1");
		else if (el) filled.push("Address line 1");
	}
	if (fields.line2) {
		const el = pick("Address line 2", candidate => autocomplete(candidate).includes("address-line2") || has(candidate, ["address line 2", "address-line2", "address2", "line 2", "apt", "suite", "unit", "门牌", "楼层"]));
		if (el && !set(el, fields.line2)) missed.push("Address line 2");
		else if (el) filled.push("Address line 2");
	}
	if (fields.city) {
		const el = pick("City", candidate => autocomplete(candidate).includes("address-level2") || has(candidate, ["city", "town", "城市"]));
		if (el && !set(el, fields.city)) missed.push("City");
		else if (el) filled.push("City");
	}
	if (fields.region) {
		const el = pick("Region", candidate => autocomplete(candidate).includes("address-level1") || has(candidate, ["state", "province", "region", "省", "州"]));
		if (el && !set(el, fields.region)) missed.push("Region");
		else if (el) filled.push("Region");
	}
	if (fields.postalCode) {
		const el = pick("Postal code", candidate => autocomplete(candidate).includes("postal-code") || has(candidate, ["postal", "zip", "postcode", "邮编"]));
		if (el && !set(el, fields.postalCode)) missed.push("Postal code");
		else if (el) filled.push("Postal code");
	}
	if (fields.country) {
		const el = pick("Country", candidate => autocomplete(candidate).includes("country") || has(candidate, ["country", "国家"]));
		if (el && !set(el, fields.country)) missed.push("Country");
		else if (el) filled.push("Country");
	}
	// Deliberately nothing else: no click, no form submit, no Enter.
	return { filled, missed };
}`;

/** Connect to the tab's CDP endpoint, pick the page at the exact bound https
 *  origin, run {@link CONTACT_FILL_SCRIPT} and disconnect. */
export async function fillContactIntoPage(cdpUrl: string, values: ContactFillValues): Promise<ContactFillReport> {
	const { default: puppeteer } = await import("puppeteer-core");
	const browser = await puppeteer.connect({ browserURL: cdpUrl, defaultViewport: null });
	try {
		const pages = await browser.pages();
		const page = pages.find(candidate => {
			const url = candidate.url();
			if (!url || url === "about:blank") return false;
			try {
				const parsed = new URL(url);
				return parsed.protocol === "https:" && parsed.origin === values.origin;
			} catch {
				return false;
			}
		});
		if (!page) {
			return {
				filled: [],
				missed: [],
				problem: `No open https page at ${values.origin}; navigate the tab there before filling the contact.`,
			};
		}
		const report = (await page.evaluate(
			CONTACT_FILL_SCRIPT,
			values as unknown as Record<string, unknown>,
		)) as ContactFillReport;
		return {
			filled: Array.isArray(report?.filled) ? report.filled : [],
			missed: Array.isArray(report?.missed) ? report.missed : [],
			...(report?.problem ? { problem: report.problem } : {}),
		};
	} finally {
		await browser.disconnect().catch(() => {});
	}
}
