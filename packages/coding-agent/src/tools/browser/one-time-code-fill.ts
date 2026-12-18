/**
 * Type a daemon-held one-time code into the page at its exact bound origin —
 * from the daemon's own CDP connection so the value never enters model code,
 * run results, the worker channel or logs.
 */

export interface OneTimeCodeFillReport {
	filled: boolean;
	submitted: boolean;
}

/**
 * A fill failure with an explicit execution verdict:
 * - `retryable: true` — the page definitely did not receive the code (no
 *   matching page, origin changed, no input field), so the caller may return
 *   the claim to held.
 * - `retryable: false` — the outcome is uncertain (CDP dropped mid-call);
 *   caller must keep the code used and never replay it.
 */
export class OneTimeCodeFillError extends Error {
	readonly retryable: boolean;
	constructor(message: string, retryable: boolean) {
		super(message);
		this.name = "OneTimeCodeFillError";
		this.retryable = retryable;
	}
}

const FILL_CODE_SCRIPT = `({ code, origin }) => {
	// Page-side re-check: the document that actually runs the script must still
	// be an https page at the exact bound origin (the tab could have navigated
	// between page selection and evaluation).
	if (location.protocol !== "https:" || location.origin !== origin) {
		return { filled: false, submitted: false, problem: "The page origin changed before the code could be filled." };
	}
	const isVisible = el => {
		const rect = el.getBoundingClientRect();
		const style = getComputedStyle(el);
		return rect.width > 0 && rect.height > 0 && style.visibility !== "hidden" && style.display !== "none";
	};
	const inputs = [...document.querySelectorAll("input")].filter(el => isVisible(el) && !el.disabled && !el.readOnly);
	const fillable = el => {
		const type = (el.getAttribute("type") ?? "text").toLowerCase();
		return ["text", "tel", "number", "password", "email", ""].includes(type);
	};
	const autocomplete = el => (el.getAttribute("autocomplete") ?? "").toLowerCase();
	const byAutocomplete = inputs.find(el => fillable(el) && autocomplete(el).includes("one-time-code"));
	const hay = el => [el.name, el.id, el.placeholder, el.getAttribute("aria-label"), el.getAttribute("inputmode"), autocomplete(el)]
		.filter(Boolean).join(" ").toLowerCase();
	const words = ["one-time", "one time", "onetime", "otp", "totp", "2fa", "mfa", "verification code", "verify code", "auth code", "security code", "passcode", "code", "验证码", "动态码", "校验码", "验证"];
	const looksLike = el => { const h = hay(el); return words.some(w => h.includes(w)); };
	const input = byAutocomplete ?? inputs.find(el => fillable(el) && looksLike(el));
	if (!input) return { filled: false, submitted: false, problem: "This page has no one-time-code input field." };
	const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
	setter.call(input, code);
	input.dispatchEvent(new Event("input", { bubbles: true }));
	input.dispatchEvent(new Event("change", { bubbles: true }));
	input.focus?.();
	let submitted = false;
	const submit = input.form?.querySelector('button[type="submit"], input[type="submit"]') ??
		[...document.querySelectorAll("button")].find(b => isVisible(b) && !b.disabled && /verify|continue|submit|confirm|next|sign in|log in|验证|继续|提交|确认|下一步|登录/i.test(b.textContent ?? ""));
	if (submit) {
		submit.click();
		submitted = true;
	} else if (input.form && typeof input.form.requestSubmit === "function") {
		input.form.requestSubmit();
		submitted = true;
	}
	return { filled: true, submitted };
}`;

/** Connect to the tab's CDP endpoint, pick the exact https-origin page, run
 *  {@link FILL_CODE_SCRIPT}, and disconnect. */
export async function fillOneTimeCodeIntoPage(
	cdpUrl: string,
	origin: string,
	code: string,
): Promise<OneTimeCodeFillReport> {
	const { default: puppeteer } = await import("puppeteer-core");
	let browser: Awaited<ReturnType<typeof puppeteer.connect>>;
	try {
		browser = await puppeteer.connect({ browserURL: cdpUrl, defaultViewport: null });
	} catch {
		// Never connected: no page was touched.
		throw new OneTimeCodeFillError("Could not connect to the browser tab; nothing was filled.", true);
	}
	try {
		const pages = await browser.pages();
		const page = pages.find(candidate => {
			const url = candidate.url();
			if (!url || url === "about:blank") return false;
			try {
				const parsed = new URL(url);
				return parsed.protocol === "https:" && parsed.origin === origin;
			} catch {
				return false;
			}
		});
		if (!page) {
			throw new OneTimeCodeFillError(
				`No open https page at ${origin}; navigate the tab to that origin before filling the code.`,
				true,
			);
		}
		let report: { filled?: boolean; submitted?: boolean; problem?: string };
		try {
			report = (await page.evaluate(FILL_CODE_SCRIPT, { code, origin })) as typeof report;
		} catch {
			// Evaluation failed mid-call: the field may already hold the code.
			throw new OneTimeCodeFillError(
				"The page did not confirm the one-time-code fill; the code was kept used and will not be replayed.",
				false,
			);
		}
		if (!report?.filled) {
			throw new OneTimeCodeFillError(report?.problem ?? "This page has no one-time-code input field.", true);
		}
		return { filled: true, submitted: report.submitted === true };
	} finally {
		await browser.disconnect().catch(() => {});
	}
}
