/**
 * W501: the fill_login in-page script matches extra fields by label (label
 * text, aria-label, aria-labelledby, name, id, placeholder) and still fills
 * username/password/code exactly as before. The report names roles only.
 */

import { afterAll, afterEach, describe, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { LOGIN_FILL_SCRIPT, type LoginFillReport, type LoginFillValues } from "../src/tools/browser/login-fill";

// The coding-agent tsconfig carries a minimal DOM shim (window.matchMedia and
// document.elementFromPoint only); access the happy-dom globals through local
// shapes so this test needs no lib.dom types.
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

if (!GlobalRegistrator.isRegistered || typeof happyWindow?.matchMedia !== "function") {
	if (GlobalRegistrator.isRegistered) GlobalRegistrator.unregister();
	GlobalRegistrator.register();
}

const htmlProto = (globalThis as unknown as { HTMLElement: { prototype: Record<string, unknown> } }).HTMLElement
	.prototype;

// happy-dom lays nothing out: every element is "visible" once its box is non-zero.
const originalRect = htmlProto.getBoundingClientRect;
htmlProto.getBoundingClientRect = function getBoundingClientRect() {
	return { x: 0, y: 0, top: 0, left: 0, right: 100, bottom: 20, width: 100, height: 20, toJSON: () => ({}) };
};

const runFill = (values: LoginFillValues): LoginFillReport => {
	const fill = new Function(`return (${LOGIN_FILL_SCRIPT})`)() as (input: LoginFillValues) => LoginFillReport;
	return fill(values);
};

function inputValue(id: string): string {
	return dom().getElementById(id)?.value ?? "";
}

function render(html: string): void {
	dom().body.innerHTML = html;
}

afterEach(() => {
	dom().body.innerHTML = "";
});

afterAll(() => {
	htmlProto.getBoundingClientRect = originalRect;
});

describe("fill_login script (W501 extra fields)", () => {
	it("fills username, password, code and extra fields matched by label, and reports roles only", () => {
		render(`
			<form>
				<label>Email <input id="u" name="email" autocomplete="username" /></label>
				<label>Password <input id="p" type="password" autocomplete="current-password" /></label>
				<label>Account ID <input id="acct" name="acct" /></label>
				<label>PIN <input id="pin" placeholder="PIN" /></label>
				<label>One-time code <input id="otp" autocomplete="one-time-code" /></label>
				<button type="submit">Sign in</button>
			</form>
		`);
		let submitted = false;
		dom()
			.querySelector("button")
			?.addEventListener("click", () => {
				submitted = true;
			});
		const report = runFill({
			username: "me@example.com",
			password: "hunter2-long",
			code: "123456",
			extraFields: [
				{ label: "Account ID", value: "acct-42", hidden: false },
				{ label: "PIN", value: "4321", hidden: true },
			],
		});
		expect(report).toEqual({
			filled: ["username", "password", "code", "extra:Account ID", "extra:PIN"],
			submitted: true,
		});
		expect(inputValue("u")).toBe("me@example.com");
		expect(inputValue("p")).toBe("hunter2-long");
		expect(inputValue("otp")).toBe("123456");
		expect(inputValue("acct")).toBe("acct-42");
		expect(inputValue("pin")).toBe("4321");
		expect(submitted).toBe(true);
		// The report never carries a value.
		const serialized = JSON.stringify(report);
		for (const secret of ["me@example.com", "hunter2-long", "123456", "acct-42", "4321"]) {
			expect(serialized).not.toContain(secret);
		}
	});

	it("matches extra fields by aria-label, aria-labelledby, name, id or placeholder and reports misses", () => {
		render(`
			<form>
				<input id="u" name="user" autocomplete="username" />
				<input id="p" type="password" />
				<input id="a" aria-label="Billing region" />
				<input id="b" placeholder="Tax ID" />
				<input id="c" name="department_code" />
				<button type="submit">Continue</button>
			</form>
		`);
		const report = runFill({
			username: "me",
			password: "hunter2-long",
			extraFields: [
				{ label: "Billing Region", value: "eu-west" },
				{ label: "tax id", value: "T-99" },
				{ label: "Department Code", value: "FIN" },
				{ label: "Cost Center", value: "CC-1" },
			],
		});
		expect(report.filled).toEqual([
			"username",
			"password",
			"extra:Billing Region",
			"extra:tax id",
			"extra:Department Code",
		]);
		expect(inputValue("a")).toBe("eu-west");
		expect(inputValue("b")).toBe("T-99");
		expect(inputValue("c")).toBe("FIN");
		expect(report.problem).toBe("No field matched: Cost Center.");
		expect(JSON.stringify(report)).not.toContain("CC-1");
	});

	it("does not reuse the password or code input for an extra field, and refuses a page without a password", () => {
		render(`
			<form>
				<input id="u" autocomplete="username" />
				<input id="p" type="password" />
				<input id="otp" autocomplete="one-time-code" />
				<button type="submit">Log in</button>
			</form>
		`);
		// An extra field labelled "code" would collide with the one-time-code input;
		// the reserved-label rule rejects it earlier, and the script never steals
		// the password/code inputs even if a caller sends it.
		const report = runFill({
			username: "me",
			password: "hunter2-long",
			code: "123456",
			extraFields: [{ label: "code", value: "should-not-land" }],
		});
		expect(inputValue("p")).toBe("hunter2-long");
		expect(inputValue("otp")).toBe("123456");
		expect(report.filled).toEqual(["username", "password", "code"]);
		expect(report.problem).toBe("No field matched: code.");

		render(
			`<form><input id="search" name="q" placeholder="Account ID" /><button type="submit">Search</button></form>`,
		);
		const noPassword = runFill({
			username: "me",
			password: "hunter2-long",
			extraFields: [{ label: "Account ID", value: "acct-42" }],
		});
		expect(noPassword).toEqual({ filled: [], submitted: false, problem: "This page has no password field." });
		expect(inputValue("search")).toBe("");
	});
});
