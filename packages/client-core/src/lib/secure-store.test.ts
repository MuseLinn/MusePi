import { beforeEach, describe, expect, test } from "bun:test";

/**
 * Credential routing: a native shell that is NOT Capacitor must not fall
 * through to plaintext.
 *
 * HarmonyOS exposes `harmonyNative` with the Asset Store behind it, but
 * `isNativeShell()` only answers for Capacitor — so before this branch existed
 * every room link, E2E key included, was written to localStorage in the clear.
 * These cases pin the routing rather than the crypto: the byte-level behaviour
 * of the OS store is the platform's to prove, and it was verified on a device.
 */

class MemoryStorage {
	#map = new Map<string, string>();
	getItem(key: string): string | null {
		return this.#map.get(key) ?? null;
	}
	setItem(key: string, value: string): void {
		this.#map.set(key, value);
	}
	removeItem(key: string): void {
		this.#map.delete(key);
	}
}

type HarmonyBridge = {
	putCredential(key: string, secret: string): Promise<boolean>;
	getCredential(key: string): Promise<string | null>;
	deleteCredential(key: string): Promise<boolean>;
};

const installed = { map: new Map<string, string>() };

function installHarmony(options: { failWrites?: boolean } = {}): void {
	installed.map = new Map();
	const bridge: HarmonyBridge = {
		async putCredential(key, secret) {
			if (options.failWrites) return false;
			installed.map.set(key, secret);
			return true;
		},
		async getCredential(key) {
			return installed.map.get(key) ?? null;
		},
		async deleteCredential(key) {
			installed.map.delete(key);
			return true;
		},
	};
	(globalThis as unknown as { window: { harmonyNative?: Partial<HarmonyBridge> } }).window = {
		harmonyNative: bridge,
	};
}

function uninstallHarmony(): void {
	(globalThis as unknown as { window: { harmonyNative?: Partial<HarmonyBridge> } }).window = {};
}

const storage = new MemoryStorage();
Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true });

// Imported after the globals exist: the module reads `window` at call time,
// but the import graph touches it on evaluation.
const { secureGet, secureRemove, secureSet } = await import("./secure-store");

describe("secure-store on the HarmonyOS shell", () => {
	beforeEach(() => {
		storage.setItem("sentinel", "keep");
		for (const key of ["cred-a", "cred-b"]) storage.removeItem(key);
	});

	test("a credential write goes to the Asset Store, not localStorage", async () => {
		installHarmony();
		const ok = await secureSet("cred-a", "musepi://room#key", { mirror: false });

		expect(ok).toBe(true);
		expect(installed.map.get("cred-a")).toBe("musepi://room#key");
		expect(storage.getItem("cred-a")).toBeNull();
		uninstallHarmony();
	});

	test("reading prefers the Asset Store", async () => {
		installHarmony();
		await secureSet("cred-a", "from-asset", { mirror: false });
		await expect(secureGet("cred-a")).resolves.toBe("from-asset");
		uninstallHarmony();
	});

	test("a failed native write does not quietly leave plaintext behind", async () => {
		installHarmony({ failWrites: true });
		const ok = await secureSet("cred-b", "musepi://room#key", { mirror: false });

		expect(ok).toBe(false);
		expect(storage.getItem("cred-b")).toBeNull();
		uninstallHarmony();
	});

	test("remove clears both layers", async () => {
		installHarmony();
		await secureSet("cred-a", "value", { mirror: true });
		await secureRemove("cred-a");

		expect(installed.map.get("cred-a")).toBeUndefined();
		expect(storage.getItem("cred-a")).toBeNull();
		uninstallHarmony();
	});

	test("without the bridge, storage keeps its previous plaintext behaviour", async () => {
		uninstallHarmony();
		await secureSet("cred-a", "web-only", { mirror: true });

		// This is the desktop-web path, not a regression: it is the case the
		// HarmonyOS branch deliberately excludes.
		expect(storage.getItem("cred-a")).toBe("web-only");
	});
});
