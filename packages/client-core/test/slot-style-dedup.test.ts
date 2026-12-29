import { afterEach, beforeAll, describe, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { acquireSlotStyle } from "../src/lib/slot-host-engine";

beforeAll(() => {
	GlobalRegistrator.register();
});

afterEach(() => {
	for (const el of Array.from(document.head.querySelectorAll("style"))) el.remove();
});

const SHARED_PREFIX = `.gui-pbtn{display:inline-flex;padding:0 12px;border:0;border-radius:8px;${"color:var(--fg);".repeat(25)}}`;

describe("acquireSlotStyle deduplication", () => {
	it("reuses one <style> element for identical stylesheets and removes on last release", () => {
		const r1 = acquireSlotStyle(SHARED_PREFIX, "a:slot");
		const r2 = acquireSlotStyle(SHARED_PREFIX, "b:slot");
		expect(document.head.querySelectorAll("style").length).toBe(1);
		r1();
		expect(document.head.querySelectorAll("style").length).toBe(1);
		r2();
		expect(document.head.querySelectorAll("style").length).toBe(0);
	});

	it("splits and shares a brace-closed common prefix when a larger sheet mounts first", () => {
		const rA = acquireSlotStyle(`${SHARED_PREFIX}.plugin-a{color:red}`, "a:slot");
		const rB = acquireSlotStyle(`${SHARED_PREFIX}.plugin-b{color:blue}`, "b:slot");
		const styles = Array.from(document.head.querySelectorAll("style"));
		expect(styles.length).toBe(3);
		expect(styles[0]?.textContent).toBe(SHARED_PREFIX);
		expect(styles[1]?.textContent).toBe(".plugin-a{color:red}");
		expect(styles[2]?.textContent).toBe(".plugin-b{color:blue}");

		rA();
		const afterA = Array.from(document.head.querySelectorAll("style"));
		expect(afterA.length).toBe(2);
		expect(afterA[0]?.textContent).toBe(SHARED_PREFIX);
		expect(afterA[1]?.textContent).toBe(".plugin-b{color:blue}");

		rB();
		expect(document.head.querySelectorAll("style").length).toBe(0);
	});

	it("shares an exact prefix-only sheet when a larger sheet mounts second", () => {
		const rBase = acquireSlotStyle(SHARED_PREFIX, "base:slot");
		const rBig = acquireSlotStyle(`${SHARED_PREFIX}.plugin-c{color:green}`, "c:slot");
		const styles = Array.from(document.head.querySelectorAll("style"));
		expect(styles.length).toBe(2);
		expect(styles[0]?.textContent).toBe(SHARED_PREFIX);
		expect(styles[1]?.textContent).toBe(".plugin-c{color:green}");

		rBase();
		const afterBase = Array.from(document.head.querySelectorAll("style"));
		expect(afterBase.length).toBe(2);
		rBig();
		expect(document.head.querySelectorAll("style").length).toBe(0);
	});

	it("keeps unrelated sheets independent", () => {
		const r1 = acquireSlotStyle(".alpha{color:red}", "a:slot");
		const r2 = acquireSlotStyle(".beta{color:blue}", "b:slot");
		expect(document.head.querySelectorAll("style").length).toBe(2);
		r1();
		r2();
		expect(document.head.querySelectorAll("style").length).toBe(0);
	});
});
