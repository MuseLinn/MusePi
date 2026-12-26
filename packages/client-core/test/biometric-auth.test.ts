import { afterAll, afterEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ConnectScreen } from "../src/components/shell/ConnectScreen";
import { MOBILE_ONBOARDING_DONE_KEY } from "../src/components/shell/MobileOnboarding";
import { MobileSettings } from "../src/components/shell/MobileSettings";
import { setLocale } from "../src/i18n/index.js";
import {
	authenticateSystem,
	getSystemAuthAvailability,
	isSystemAuthAvailable,
	REQUIRE_AUTH_PREF_KEY,
	readRequireAuthPref,
	requireSystemAuthIfEnabled,
	writeRequireAuthPref,
} from "../src/lib/biometric-auth";

GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

let mountedRoot: Root | null = null;

afterAll(() => {
	GlobalRegistrator.unregister();
});

afterEach(async () => {
	if (mountedRoot) await act(async () => mountedRoot?.unmount());
	mountedRoot = null;
	localStorage.clear();
	document.body.innerHTML = "";
	setLocale("en-US");
	delete (window as unknown as { harmonyNative?: unknown }).harmonyNative;
	delete (window as unknown as { Capacitor?: unknown }).Capacitor;
	Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 390 });
});

async function mount(element: React.ReactElement): Promise<HTMLDivElement> {
	if (mountedRoot) await act(async () => mountedRoot?.unmount());
	mountedRoot = null;
	document.body.innerHTML = "";
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	mountedRoot = root;
	await act(async () => {
		root.render(element);
		await Bun.sleep(15);
	});
	return host;
}

describe("biometric-auth preference storage", () => {
	it("defaults to false and round-trips through versioned storage-keys", () => {
		expect(readRequireAuthPref()).toBe(false);
		writeRequireAuthPref(true);
		expect(localStorage.getItem(REQUIRE_AUTH_PREF_KEY.key)).toBe("1");
		expect(readRequireAuthPref()).toBe(true);

		writeRequireAuthPref(false);
		expect(localStorage.getItem(REQUIRE_AUTH_PREF_KEY.key)).toBe("0");
		expect(readRequireAuthPref()).toBe(false);
	});

	it("migrates legacy musepi-mobile-requireAuth key forward on first read", () => {
		localStorage.setItem("musepi-mobile-requireAuth", "1");
		expect(readRequireAuthPref()).toBe(true);
		expect(localStorage.getItem(REQUIRE_AUTH_PREF_KEY.key)).toBe("1");
		expect(localStorage.getItem("musepi-mobile-requireAuth")).toBeNull();
	});

	it("mirrors writes to window.harmonyNative.setPref when inside HarmonyOS shell", () => {
		const writes: Array<{ key: string; value: string }> = [];
		(window as unknown as { harmonyNative?: unknown }).harmonyNative = {
			setPref: (key: string, value: string) => writes.push({ key, value }),
		};
		writeRequireAuthPref(true);
		expect(writes).toEqual([{ key: "requireAuth", value: "1" }]);
	});
});

describe("biometric-auth cross-platform bridge routing", () => {
	it("returns unavailable and passes through gracefully in plain browsers", async () => {
		expect(await isSystemAuthAvailable()).toBe(false);
		expect(await getSystemAuthAvailability()).toEqual({
			available: false,
			biometric: false,
			deviceCredential: false,
			platform: "web",
		});

		writeRequireAuthPref(true);
		const result = await requireSystemAuthIfEnabled({ title: "Verify to connect" });
		expect(result).toEqual({ authenticated: true, skipped: true });
	});

	it("routes to HarmonyOS window.harmonyNative.authenticate first", async () => {
		const calls: Array<{ title?: string; subtitle?: string }> = [];
		(window as unknown as { harmonyNative?: unknown }).harmonyNative = {
			authenticate: async (title?: string, subtitle?: string) => {
				calls.push({ title, subtitle });
				return true;
			},
		};
		// Even if Capacitor is also present, HarmonyOS takes priority.
		(window as unknown as { Capacitor?: unknown }).Capacitor = {
			isNativePlatform: () => true,
			Plugins: {
				MuseBiometricAuth: {
					isAvailable: async () => ({ available: true, biometric: true, deviceCredential: true }),
					authenticate: async () => ({ authenticated: false, error: "should-not-run" }),
				},
			},
		};

		expect(await isSystemAuthAvailable()).toBe(true);
		writeRequireAuthPref(true);
		const ok = await requireSystemAuthIfEnabled({ title: "Verify", subtitle: "Confirm identity" });
		expect(ok).toEqual({ authenticated: true });
		expect(calls).toEqual([{ title: "Verify", subtitle: "Confirm identity" }]);
	});

	it("routes to Android Capacitor.Plugins.MuseBiometricAuth and handles cancel/failure", async () => {
		let nextOutcome: { authenticated: boolean; error?: string } = { authenticated: true };
		const prompts: Array<{ title: string; subtitle?: string }> = [];
		(window as unknown as { Capacitor?: unknown }).Capacitor = {
			isNativePlatform: () => true,
			Plugins: {
				MuseBiometricAuth: {
					isAvailable: async () => ({ available: true, biometric: false, deviceCredential: true }),
					authenticate: async (options: { title: string; subtitle?: string }) => {
						prompts.push(options);
						return nextOutcome;
					},
				},
			},
		};

		const status = await getSystemAuthAvailability();
		expect(status).toEqual({
			available: true,
			biometric: false,
			deviceCredential: true,
			platform: "android",
		});

		// Disabled pref skips native prompt entirely.
		const skipped = await requireSystemAuthIfEnabled({ title: "Verify" });
		expect(skipped).toEqual({ authenticated: true, skipped: true });
		expect(prompts.length).toBe(0);

		// Enabled pref invokes native plugin.
		writeRequireAuthPref(true);
		const passed = await requireSystemAuthIfEnabled({ title: "Verify to connect", subtitle: "Work Mac" });
		expect(passed).toEqual({ authenticated: true });
		expect(prompts).toEqual([{ title: "Verify to connect", subtitle: "Work Mac" }]);

		nextOutcome = { authenticated: false, error: "User cancelled" };
		const denied = await authenticateSystem({ title: "Verify to connect" });
		expect(denied).toEqual({ authenticated: false, error: "User cancelled" });
	});

	it("falls back to Capacitor.nativePromise when Plugins.MuseBiometricAuth proxy is absent", async () => {
		const calls: Array<{ plugin: string; method: string }> = [];
		(window as unknown as { Capacitor?: unknown }).Capacitor = {
			isNativePlatform: () => true,
			nativePromise: async (plugin: string, method: string) => {
				calls.push({ plugin, method });
				if (method === "isAvailable") {
					return { available: true, biometric: true, deviceCredential: true };
				}
				return { authenticated: true };
			},
		};

		expect(await isSystemAuthAvailable()).toBe(true);
		writeRequireAuthPref(true);
		const res = await requireSystemAuthIfEnabled({ title: "Unlock" });
		expect(res).toEqual({ authenticated: true });
		expect(calls).toEqual([
			{ plugin: "MuseBiometricAuth", method: "isAvailable" },
			{ plugin: "MuseBiometricAuth", method: "authenticate" },
		]);
	});
});

describe("MobileSettings Require authentication & How MusePi works UI", () => {
	it("shows Require authentication toggle on native shells with system auth and persists toggles", async () => {
		(window as unknown as { Capacitor?: unknown }).Capacitor = {
			isNativePlatform: () => true,
			Plugins: {
				MuseBiometricAuth: {
					isAvailable: async () => ({ available: true, biometric: true, deviceCredential: true }),
				},
			},
		};

		const host = await mount(createElement(MobileSettings, {}));
		const authSwitch = host.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Require authentication"]');
		expect(authSwitch === null).toBe(false);
		expect(authSwitch?.getAttribute("aria-checked")).toBe("false");
		expect(host.textContent ?? "").toContain(
			"Ask for your screen lock or biometric verification before connecting to your computers",
		);

		await act(async () => {
			authSwitch?.click();
		});
		expect(authSwitch?.getAttribute("aria-checked")).toBe("true");
		expect(readRequireAuthPref()).toBe(true);
	});

	it("renders warm How MusePi works / 使用指南 guide entry and replays MobileOnboarding", async () => {
		const host = await mount(createElement(MobileSettings, {}));
		const guideBtn = [...host.querySelectorAll<HTMLButtonElement>("button")].find(btn =>
			btn.textContent?.includes("How MusePi works"),
		);
		expect(guideBtn === undefined).toBe(false);
		expect(guideBtn?.querySelectorAll("svg").length).toBeGreaterThanOrEqual(1);

		await act(async () => {
			guideBtn?.click();
		});
		expect(host.querySelectorAll(".mobo-stage").length).toBe(1);

		// Verify About sub-page also offers the warm How MusePi works entry & opens onboarding.
		const aboutHost = await mount(createElement(MobileSettings, {}));
		const aboutRow = [...aboutHost.querySelectorAll<HTMLButtonElement>("button")].find(btn =>
			btn.textContent?.includes("About"),
		);
		expect(aboutRow === undefined).toBe(false);
		await act(async () => {
			aboutRow?.click();
		});
		const aboutGuideBtn = [...aboutHost.querySelectorAll<HTMLButtonElement>("button")].find(btn =>
			btn.textContent?.includes("How MusePi works"),
		);
		expect(aboutGuideBtn === undefined).toBe(false);
		await act(async () => {
			aboutGuideBtn?.click();
		});
		expect(aboutHost.querySelectorAll(".mobo-stage").length).toBe(1);

		// Verify zh-CN localized label too.
		if (mountedRoot) await act(async () => mountedRoot?.unmount());
		mountedRoot = null;
		setLocale("zh-CN");
		const zhHost = await mount(createElement(MobileSettings, {}));
		expect(zhHost.textContent ?? "").toContain("使用指南");
	});
});

describe("ConnectScreen biometric authentication guard", () => {
	it("blocks remote link connection when auth is denied and allows when auth succeeds", async () => {
		localStorage.setItem(MOBILE_ONBOARDING_DONE_KEY, "1");
		writeRequireAuthPref(true);

		let allowAuth = false;
		let authCalls = 0;
		(window as unknown as { Capacitor?: unknown }).Capacitor = {
			isNativePlatform: () => true,
			Plugins: {
				MuseBiometricAuth: {
					isAvailable: async () => ({ available: true, biometric: true, deviceCredential: true }),
					authenticate: async () => {
						authCalls += 1;
						return allowAuth ? { authenticated: true } : { authenticated: false, error: "cancelled" };
					},
				},
			},
		};

		const connected: Array<{ link: string; name: string }> = [];
		const host = await mount(
			createElement(ConnectScreen, {
				defaultName: "Pixel 9",
				defaultLink: "wss://relay.example.com/r/abc.key",
				error: null,
				onConnect: (link, name) => connected.push({ link, name }),
				localRuntimeAutoProbe: false,
			}),
		);

		// Open Remote Link panel and submit.
		const linkTile = host.querySelector<HTMLButtonElement>('[data-connect-method="link"]');
		await act(async () => {
			linkTile?.click();
		});
		const submitBtn = host.querySelector<HTMLButtonElement>(".sh-connect-submit");
		expect(submitBtn === null).toBe(false);

		// First attempt: biometric denied -> connection blocked + error shown.
		await act(async () => {
			submitBtn?.click();
			await Bun.sleep(15);
		});
		expect(authCalls).toBe(1);
		expect(connected.length).toBe(0);
		expect(host.textContent ?? "").toContain("Authentication cancelled or failed");

		// Second attempt: biometric succeeds -> connection proceeds.
		allowAuth = true;
		await act(async () => {
			submitBtn?.click();
			await Bun.sleep(15);
		});
		expect(authCalls).toBe(2);
		expect(connected).toEqual([{ link: "wss://relay.example.com/r/abc.key", name: "Pixel 9" }]);
	});

	it("does not block on-device 127.0.0.1 Local Linux connections behind remote biometric auth", async () => {
		localStorage.setItem(MOBILE_ONBOARDING_DONE_KEY, "1");
		writeRequireAuthPref(true);

		let authCalls = 0;
		(window as unknown as { Capacitor?: unknown }).Capacitor = {
			isNativePlatform: () => true,
			Plugins: {
				MuseBiometricAuth: {
					isAvailable: async () => ({ available: true, biometric: true, deviceCredential: true }),
					authenticate: async () => {
						authCalls += 1;
						return { authenticated: false, error: "cancelled" };
					},
				},
			},
		};

		const connected: Array<{ link: string; name: string }> = [];
		const host = await mount(
			createElement(ConnectScreen, {
				defaultName: "Pixel 9",
				error: null,
				onConnect: (link, name) => connected.push({ link, name }),
				localRuntimePorts: [3113],
				localRuntimeFetch: async () => new Response(JSON.stringify({ ok: true }), { status: 200 }),
			}),
		);

		const localBtn = host.querySelector<HTMLButtonElement>("[data-local-connect]");
		expect(localBtn === null).toBe(false);
		await act(async () => {
			localBtn?.click();
		});
		expect(authCalls).toBe(0);
		expect(connected).toEqual([{ link: "http://127.0.0.1:3113", name: "Local Linux Runtime" }]);
	});
});

describe("Android BiometricAuthPlugin native source contract", () => {
	it("registers MuseBiometricAuth in MainActivity and uses only Android framework APIs", () => {
		const javaDir = path.resolve(import.meta.dir, "../../../apps/mobile/android/app/src/main/java/com/musepi/mobile");
		const pluginSource = fs.readFileSync(path.join(javaDir, "BiometricAuthPlugin.java"), "utf8");
		const mainActivitySource = fs.readFileSync(path.join(javaDir, "MainActivity.java"), "utf8");

		expect(pluginSource).toContain('@CapacitorPlugin(name = "MuseBiometricAuth")');
		expect(pluginSource).toContain("import android.hardware.biometrics.BiometricPrompt;");
		expect(pluginSource).toContain("import android.hardware.biometrics.BiometricManager;");
		expect(pluginSource).toContain("import android.app.KeyguardManager;");
		expect(pluginSource).toContain("public void isAvailable(PluginCall call)");
		expect(pluginSource).toContain("public void authenticate(PluginCall call)");
		expect(pluginSource).toContain("BIOMETRIC_STRONG");
		expect(pluginSource).toContain("BIOMETRIC_WEAK");
		expect(pluginSource).toContain("DEVICE_CREDENTIAL");
		expect(pluginSource).toContain("setDeviceCredentialAllowed(true)");
		expect(pluginSource).toContain("isDeviceSecure()");
		// Zero external androidx.biometric Maven dependencies.
		expect(pluginSource.includes("androidx.biometric")).toBe(false);
		expect(mainActivitySource).toContain("registerPlugin(BiometricAuthPlugin.class);");
	});
});
