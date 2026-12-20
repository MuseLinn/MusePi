import { describe, expect, test } from "bun:test";
import { normalizeInterfaceLayout, readInterfaceLayout, setInterfaceLayout } from "./interface-layout";

describe("interface-layout", () => {
	test("defaults unknown values to engineering to protect existing workflows", () => {
		expect(normalizeInterfaceLayout("knowledge")).toBe("knowledge");
		expect(normalizeInterfaceLayout("engineering")).toBe("engineering");
		expect(normalizeInterfaceLayout(null)).toBe("engineering");
		expect(normalizeInterfaceLayout("unexpected")).toBe("engineering");
	});

	test("persists and updates dataset.interfaceLayout when switched", () => {
		const store = new Map<string, string>();
		const prevLs = globalThis.localStorage;
		const prevDoc = globalThis.document;
		const fakeRoot = { dataset: {} as Record<string, string> };
		Object.defineProperty(globalThis, "localStorage", {
			configurable: true,
			value: {
				getItem: (k: string) => store.get(k) ?? null,
				setItem: (k: string, v: string) => store.set(k, v),
			},
		});
		Object.defineProperty(globalThis, "document", {
			configurable: true,
			value: { documentElement: fakeRoot },
		});
		try {
			setInterfaceLayout("knowledge");
			expect(readInterfaceLayout()).toBe("knowledge");
			expect(fakeRoot.dataset.interfaceLayout).toBe("knowledge");

			setInterfaceLayout("engineering");
			expect(readInterfaceLayout()).toBe("engineering");
			expect(fakeRoot.dataset.interfaceLayout).toBe("engineering");
		} finally {
			Object.defineProperty(globalThis, "localStorage", { configurable: true, value: prevLs });
			Object.defineProperty(globalThis, "document", { configurable: true, value: prevDoc });
		}
	});
});
