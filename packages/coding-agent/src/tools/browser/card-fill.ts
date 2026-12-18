/**
 * Type a saved payment card into the checkout page — from the daemon's own CDP
 * connection so the number and CVC never enter model code, run results, the
 * worker channel or logs. It fills the card fields only: it never clicks a
 * submit / pay button and never submits a form.
 */

export interface CardFillValues {
	/** Exact https origin the confirmation was shown for (re-checked in the page). */
	origin: string;
	number: string;
	expMonth: number;
	expYear: number;
	cvc?: string;
	name?: string;
	/** Postal code of the bound billing contact, when the card has one. */
	postalCode?: string;
}

export interface CardFillReport {
	/** Field roles actually typed, e.g. "Card number", "Expiry". Never values. */
	filled: string[];
	/** Field roles the page had no matching input for. */
	missed: string[];
	/** A page-level refusal (wrong origin, no card-number field). */
	problem?: string;
}

/** Human label for a card brand, used in the confirmation summary. */
export function cardBrandLabel(brand: string): string {
	switch (brand) {
		case "visa":
			return "Visa";
		case "mastercard":
			return "Mastercard";
		case "amex":
			return "Amex";
		case "discover":
			return "Discover";
		case "unionpay":
			return "UnionPay";
		default:
			return "Card";
	}
}

export const CARD_FILL_SCRIPT = `(values) => {
	if (location.protocol !== "https:" || location.origin !== values.origin) {
		return { filled: [], missed: [], problem: "The page origin changed before the card could be filled." };
	}
	const isVisible = el => {
		const rect = el.getBoundingClientRect();
		const style = getComputedStyle(el);
		return rect.width > 0 && rect.height > 0 && style.visibility !== "hidden" && style.display !== "none";
	};
	const inputs = [...document.querySelectorAll("input")].filter(el => isVisible(el) && !el.disabled && !el.readOnly);
	const fillable = el => ["text", "tel", "number", "email", "password", "search", ""].includes((el.getAttribute("type") ?? "text").toLowerCase());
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
	const pick = find => {
		const el = pool.find(candidate => !used.has(candidate) && find(candidate));
		if (el) used.add(el);
		return el;
	};
	const numberInput = pick(el => autocomplete(el).includes("cc-number") || has(el, ["card number", "cardnumber", "card-number", "card no", "卡号", "信用卡"]));
	if (!numberInput) {
		return { filled: [], missed: ["Card number", "Expiry", "Security code", "Name on card", "Billing postal code"], problem: "This page has no card-number field." };
	}
	if (set(numberInput, values.number)) filled.push("Card number"); else missed.push("Card number");

	const monthInput = pick(el => autocomplete(el).includes("cc-exp-month") || has(el, ["exp-month", "expmonth", "exp month", "expiry month", "有效期月"]));
	const yearInput = pick(el => autocomplete(el).includes("cc-exp-year") || has(el, ["exp-year", "expyear", "exp year", "expiry year", "有效期年"]));
	if (monthInput || yearInput) {
		const mm = String(values.expMonth).padStart(2, "0");
		const monthEl = monthInput ?? pick(el => autocomplete(el).includes("cc-exp-month") || has(el, ["month", "月"]));
		const yearEl = yearInput ?? pick(el => autocomplete(el).includes("cc-exp-year") || has(el, ["year", "年"]));
		const monthOk = set(monthEl, monthEl && monthEl.getAttribute("maxlength") === "1" ? String(values.expMonth) : mm);
		let yearOk = false;
		if (yearEl) {
			const max = Number(yearEl.getAttribute("maxlength") ?? "0");
			yearOk = set(yearEl, max === 2 ? String(values.expYear % 100).padStart(2, "0") : String(values.expYear));
		}
		if (monthOk && yearOk) filled.push("Expiry"); else missed.push("Expiry");
	} else {
		const expInput = pick(el => autocomplete(el).includes("cc-exp") || has(el, ["expiry", "expiration", "exp date", "exp-date", "expires", "有效期", "到期"]));
		if (expInput) {
			const h = hay(expInput);
			const max = Number(expInput.getAttribute("maxlength") ?? "0");
			const fourDigit = max >= 7 || h.includes("yyyy") || h.includes("mm/yyyy");
			const mm = String(values.expMonth).padStart(2, "0");
			const yy = String(values.expYear % 100).padStart(2, "0");
			if (set(expInput, fourDigit ? mm + "/" + String(values.expYear) : mm + "/" + yy)) filled.push("Expiry"); else missed.push("Expiry");
		} else missed.push("Expiry");
	}

	if (values.cvc) {
		const cvcInput = pick(el => autocomplete(el).includes("cc-csc") || has(el, ["cvc", "cvv", "csc", "security code", "card security", "安全码"]));
		if (cvcInput && set(cvcInput, values.cvc)) filled.push("Security code"); else missed.push("Security code");
	}
	if (values.name) {
		const nameInput = pick(el => autocomplete(el).includes("cc-name") || has(el, ["name on card", "cardholder", "card holder", "持卡人"]));
		if (nameInput && set(nameInput, values.name)) filled.push("Name on card"); else missed.push("Name on card");
	}
	if (values.postalCode) {
		const scope = numberInput.form ?? document;
		const candidates = [...scope.querySelectorAll("input")].filter(el => !used.has(el) && fillable(el) && isVisible(el) && !el.disabled && !el.readOnly);
		const postal = candidates.find(el => autocomplete(el).includes("postal-code") || autocomplete(el).includes("billing-postal") || has(el, ["postal", "zip", "postcode", "邮编", "邮政编码"]));
		if (postal && set(postal, values.postalCode)) filled.push("Billing postal code"); else missed.push("Billing postal code");
	}
	// Deliberately nothing else: no click, no form submit, no Enter.
	return { filled, missed };
}`;

/**
 * Connect to the tab's CDP endpoint, pick the page at the exact bound https
 * origin, run {@link CARD_FILL_SCRIPT} and disconnect. The values live only in
 * this process and in the page's DOM.
 */
export async function fillCardIntoPage(cdpUrl: string, values: CardFillValues): Promise<CardFillReport> {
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
				problem: `No open https page at ${values.origin}; navigate the tab there before filling the card.`,
			};
		}
		const report = (await page.evaluate(
			CARD_FILL_SCRIPT,
			values as unknown as Record<string, unknown>,
		)) as CardFillReport;
		return {
			filled: Array.isArray(report?.filled) ? report.filled : [],
			missed: Array.isArray(report?.missed) ? report.missed : [],
			...(report?.problem ? { problem: report.problem } : {}),
		};
	} finally {
		await browser.disconnect().catch(() => {});
	}
}
