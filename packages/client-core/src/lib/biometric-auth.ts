/**
 * Cross-platform biometric / screen-lock authentication bridge.
 *
 * Routes verification requests in shell-capability priority order:
 *   1. HarmonyOS `window.harmonyNative.authenticate` (`@kit.UserAuthenticationKit`)
 *   2. Android Capacitor `MuseBiometricAuth` (`BiometricAuthPlugin.java`)
 *   3. Graceful browser fallback (non-blocking when no native auth bridge exists)
 */

import { isHarmonyShell } from "./capacitor";
import { getBiometricAuthPlugin } from "./capacitor-plugins";
import { readVersioned, type VersionedKey, writeVersioned } from "./storage-keys";

/** Versioned preference key controlling whether remote connections require system auth. */
export const REQUIRE_AUTH_PREF_KEY: VersionedKey = {
	key: "musepi.security.requireAuth.v1",
	legacy: ["musepi-mobile-requireAuth"],
};

export interface SystemAuthAvailability {
	available: boolean;
	biometric: boolean;
	deviceCredential: boolean;
	platform: "harmony" | "android" | "web";
}

export interface SystemAuthRequest {
	title: string;
	subtitle?: string;
}

export interface SystemAuthResult {
	authenticated: boolean;
	/** True when verification was bypassed because the pref is off or the shell has no native auth. */
	skipped?: boolean;
	error?: string;
}

interface HarmonyAuthBridge {
	authenticate?: (title?: string, subtitle?: string) => unknown;
	isAuthAvailable?: () => unknown;
	isSystemAuthAvailable?: () => unknown;
	setPref?: (key: string, value: string) => void;
}

interface CapacitorBiometricAvailability {
	available?: boolean;
	biometric?: boolean;
	deviceCredential?: boolean;
}

interface CapacitorBiometricResult {
	authenticated?: boolean;
	error?: string;
}

interface CapacitorBiometricPlugin {
	isAvailable?: () => Promise<CapacitorBiometricAvailability> | CapacitorBiometricAvailability;
	authenticate?: (options: {
		title: string;
		subtitle?: string;
	}) => Promise<CapacitorBiometricResult> | CapacitorBiometricResult;
}

interface CapacitorAuthBridge {
	isNativePlatform?: () => boolean;
	nativePromise?: <T = unknown>(
		pluginName: string,
		methodName: string,
		options?: Record<string, unknown>,
	) => Promise<T>;
	Plugins?: {
		MuseBiometricAuth?: CapacitorBiometricPlugin;
	};
}

function readHarmonyBridge(): HarmonyAuthBridge | undefined {
	if (typeof window === "undefined") return undefined;
	return (window as unknown as { harmonyNative?: HarmonyAuthBridge }).harmonyNative;
}

function readCapacitorBridge(): CapacitorAuthBridge | undefined {
	if (typeof window === "undefined") return undefined;
	return (window as unknown as { Capacitor?: CapacitorAuthBridge }).Capacitor;
}

/** Read whether the user enabled biometric / screen-lock auth before connecting. */
export function readRequireAuthPref(): boolean {
	const raw = readVersioned(REQUIRE_AUTH_PREF_KEY);
	return raw === "1" || raw === "true";
}

/** Persist the biometric / screen-lock preference and mirror it to HarmonyOS when present. */
export function writeRequireAuthPref(enabled: boolean): void {
	const raw = enabled ? "1" : "0";
	writeVersioned(REQUIRE_AUTH_PREF_KEY, raw);
	if (isHarmonyShell()) {
		try {
			readHarmonyBridge()?.setPref?.("requireAuth", raw);
		} catch {
			// Bridge absent — localStorage remains the source of truth.
		}
	}
}

function parseBooleanish(value: unknown): boolean | null {
	if (typeof value === "boolean") return value;
	if (typeof value === "number") return value !== 0;
	if (typeof value === "string") {
		const trimmed = value.trim().toLowerCase();
		if (trimmed === "true" || trimmed === "1") return true;
		if (trimmed === "false" || trimmed === "0" || trimmed === "") return false;
		try {
			const parsed = JSON.parse(value) as { available?: unknown; authenticated?: unknown };
			if (typeof parsed?.available === "boolean") return parsed.available;
			if (typeof parsed?.authenticated === "boolean") return parsed.authenticated;
		} catch {
			return null;
		}
	}
	if (typeof value === "object" && value !== null) {
		const record = value as { available?: unknown; authenticated?: unknown };
		if (typeof record.available === "boolean") return record.available;
		if (typeof record.authenticated === "boolean") return record.authenticated;
	}
	return null;
}

function normalizeAuthResult(raw: unknown): SystemAuthResult {
	if (typeof raw === "boolean") {
		return raw ? { authenticated: true } : { authenticated: false, error: "cancelled" };
	}
	if (typeof raw === "string") {
		const trimmed = raw.trim();
		if (trimmed.toLowerCase() === "true" || trimmed === "1") return { authenticated: true };
		if (trimmed.toLowerCase() === "false" || trimmed === "0" || trimmed === "") {
			return { authenticated: false, error: "cancelled" };
		}
		try {
			return normalizeAuthResult(JSON.parse(trimmed));
		} catch {
			return { authenticated: false, error: trimmed };
		}
	}
	if (typeof raw === "object" && raw !== null) {
		const record = raw as { authenticated?: unknown; error?: unknown };
		const authenticated = Boolean(record.authenticated);
		const error = typeof record.error === "string" && record.error.trim() !== "" ? record.error.trim() : undefined;
		return authenticated ? { authenticated: true } : { authenticated: false, error: error ?? "cancelled" };
	}
	return { authenticated: false, error: "cancelled" };
}

const DEFAULT_NATIVE_AUTH_TTL_MS = 15_000;
let nativeAuthVerifiedUntil = 0;

/**
 * Record that the native shell just verified the user (e.g. HarmonyOS
 * `submitPairSheet` / `connectHostGuarded`) so the immediate follow-up
 * page-side `requireSystemAuthIfEnabled()` does not prompt a second time.
 */
export function markNativeAuthVerified(ttlMs = DEFAULT_NATIVE_AUTH_TTL_MS): void {
	const safeTtl = Number.isFinite(ttlMs) && ttlMs > 0 ? ttlMs : DEFAULT_NATIVE_AUTH_TTL_MS;
	const now = Date.now();
	nativeAuthVerifiedUntil = now + safeTtl;
	if (typeof window !== "undefined") {
		(window as unknown as { __musepiNativeAuthVerified?: number }).__musepiNativeAuthVerified = now;
	}
}

/**
 * Consume a short-lived native-auth verification marker if it is still fresh.
 * Returns `true` at most once per mark.
 */
export function consumeNativeAuthVerified(ttlMs = DEFAULT_NATIVE_AUTH_TTL_MS): boolean {
	const now = Date.now();
	let verified = nativeAuthVerifiedUntil > 0 && now <= nativeAuthVerifiedUntil;
	nativeAuthVerifiedUntil = 0;
	if (typeof window !== "undefined") {
		const win = window as unknown as { __musepiNativeAuthVerified?: number };
		const ts = win.__musepiNativeAuthVerified;
		delete win.__musepiNativeAuthVerified;
		if (
			!verified &&
			typeof ts === "number" &&
			Number.isFinite(ts) &&
			ts > 0 &&
			now - ts <= ttlMs &&
			ts <= now + 5_000
		) {
			verified = true;
		}
	}
	return verified;
}

/** Query detailed native biometric / device credential availability across shells. */
export async function getSystemAuthAvailability(): Promise<SystemAuthAvailability> {
	const harmony = readHarmonyBridge();
	if (harmony) {
		try {
			const probe = harmony.isAuthAvailable ?? harmony.isSystemAuthAvailable;
			if (typeof probe === "function") {
				const raw = await Promise.resolve(probe.call(harmony));
				const available = parseBooleanish(raw) ?? false;
				return {
					available,
					biometric: available,
					deviceCredential: available,
					platform: "harmony",
				};
			}
			if (typeof harmony.authenticate === "function") {
				return {
					available: true,
					biometric: true,
					deviceCredential: true,
					platform: "harmony",
				};
			}
		} catch {
			return { available: false, biometric: false, deviceCredential: false, platform: "harmony" };
		}
	}

	const cap = readCapacitorBridge();
	const plugin = getBiometricAuthPlugin();
	if (typeof plugin?.isAvailable === "function") {
		try {
			const res = await Promise.resolve(plugin.isAvailable());
			const biometric = Boolean(res?.biometric);
			const deviceCredential = Boolean(res?.deviceCredential);
			const available = Boolean(res?.available ?? (biometric || deviceCredential));
			return { available, biometric, deviceCredential, platform: "android" };
		} catch {
			return { available: false, biometric: false, deviceCredential: false, platform: "android" };
		}
	}
	if (cap?.isNativePlatform?.() === true && typeof cap.nativePromise === "function") {
		try {
			const res = await cap.nativePromise<CapacitorBiometricAvailability>("MuseBiometricAuth", "isAvailable", {});
			const biometric = Boolean(res?.biometric);
			const deviceCredential = Boolean(res?.deviceCredential);
			const available = Boolean(res?.available ?? (biometric || deviceCredential));
			return { available, biometric, deviceCredential, platform: "android" };
		} catch {
			return { available: false, biometric: false, deviceCredential: false, platform: "android" };
		}
	}

	return { available: false, biometric: false, deviceCredential: false, platform: "web" };
}

/** True when the active mobile shell can prompt for biometric or screen-lock verification. */
export async function isSystemAuthAvailable(): Promise<boolean> {
	const status = await getSystemAuthAvailability();
	return status.available;
}

/** Invoke the active shell's biometric / screen-lock prompt directly, or pass through in browsers. */
export async function authenticateSystem(options: SystemAuthRequest): Promise<SystemAuthResult> {
	const title = options.title.trim() || "Verify identity";
	const subtitle = options.subtitle?.trim() || undefined;

	const harmony = readHarmonyBridge();
	if (typeof harmony?.authenticate === "function") {
		try {
			const raw = await Promise.resolve(harmony.authenticate(title, subtitle));
			return normalizeAuthResult(raw);
		} catch (err) {
			return {
				authenticated: false,
				error: err instanceof Error ? err.message : String(err),
			};
		}
	}

	const cap = readCapacitorBridge();
	const plugin = getBiometricAuthPlugin();
	if (typeof plugin?.authenticate === "function") {
		try {
			const raw = await Promise.resolve(plugin.authenticate({ title, subtitle }));
			return normalizeAuthResult(raw);
		} catch (err) {
			return {
				authenticated: false,
				error: err instanceof Error ? err.message : String(err),
			};
		}
	}
	if (cap?.isNativePlatform?.() === true && typeof cap.nativePromise === "function") {
		try {
			const raw = await cap.nativePromise<CapacitorBiometricResult>("MuseBiometricAuth", "authenticate", {
				title,
				...(subtitle !== undefined ? { subtitle } : {}),
			});
			return normalizeAuthResult(raw);
		} catch (err) {
			return {
				authenticated: false,
				error: err instanceof Error ? err.message : String(err),
			};
		}
	}

	// Graceful browser fallback: never block connections when no native auth exists.
	return { authenticated: true, skipped: true };
}

/**
 * Guard a sensitive action (such as connecting to a computer) behind system auth
 * when the user enabled "Require authentication".
 */
export async function requireSystemAuthIfEnabled(options: SystemAuthRequest): Promise<SystemAuthResult> {
	if (!readRequireAuthPref()) {
		return { authenticated: true, skipped: true };
	}
	if (consumeNativeAuthVerified()) {
		return { authenticated: true, skipped: true };
	}
	return authenticateSystem(options);
}
