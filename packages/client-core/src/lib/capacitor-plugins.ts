/**
 * Central Capacitor 8 custom plugin registration for MusePi's Android shell.
 *
 * Capacitor 8 only exposes native `notifyListeners` / `addListener` events on
 * proxies returned by `registerPlugin()`. Reading `window.Capacitor.Plugins`
 * without registering first returns `undefined` on real Android WebViews.
 *
 * All calls are guarded so SSR, plain browsers, and unit tests that stub
 * `window.Capacitor` directly stay safe and never hit unimplemented-web errors.
 */
import { registerPlugin } from "@capacitor/core";

export interface CapacitorPluginListenerHandle {
	remove(): Promise<void>;
}

export interface LanDiscoveryPlugin {
	addListener(event: "found", listener: (event: unknown) => void): Promise<CapacitorPluginListenerHandle>;
	startScan(): Promise<void>;
	stopScan(): Promise<void>;
}

export interface MuseNativeSpeechCapabilitiesRaw {
	recognitionAvailable?: boolean;
	synthesisAvailable?: boolean;
	ttsStatus?: string;
	voices?: Array<{ id?: string; name?: string; locale?: string; networkRequired?: boolean }>;
	locales?: string[];
}

export interface MuseNativeSpeechPlugin {
	getCapabilities(): Promise<MuseNativeSpeechCapabilitiesRaw>;
	startDictation(options?: { locale?: string }): Promise<{ started?: boolean; locale?: string }>;
	stopDictation(options?: { abort?: boolean }): Promise<{ stopped?: boolean }>;
	speak(options: {
		text: string;
		locale?: string;
		rate?: number;
		pitch?: number;
		voiceId?: string;
	}): Promise<{ started?: boolean; utteranceId?: string }>;
	stopSpeaking(): Promise<{ stopped?: boolean }>;
	addListener(
		eventName: string,
		listener: (payload: Record<string, unknown>) => void,
	): Promise<CapacitorPluginListenerHandle>;
}

export interface LocalRuntimePlugin {
	getEnvironment(): Promise<Record<string, unknown>>;
	probeMirrors(options: {
		urls: ReadonlyArray<{ id: string; url: string }>;
		timeoutMs?: number;
	}): Promise<{ results?: Array<Record<string, unknown>> }>;
	downloadAndInstall(options: {
		urls: ReadonlyArray<{ id: string; url: string }>;
		sha256?: string;
		version?: string;
		fileName?: string;
		expectedBytes?: number;
	}): Promise<Record<string, unknown>>;
	removeRuntime(): Promise<{ removed?: boolean; freedBytes?: number }>;
	cancelDownload(): Promise<{ cancelled?: boolean }>;
	startRuntime?(options?: { port?: number; mirrorId?: string | null }): Promise<Record<string, unknown>>;
	stopRuntime?(): Promise<{ stopped?: boolean; running?: boolean }>;
	getRuntimeLogs?(options?: { limit?: number }): Promise<{ lines?: string[]; logs?: string[] }>;
	execCommand?(options: { command: string; timeoutMs?: number }): Promise<Record<string, unknown>>;
	addListener(
		eventName: "runtimeDownloadProgress" | "runtimeStateChanged" | "runtimeLog",
		listenerFunc: (event: never) => void,
	): Promise<CapacitorPluginListenerHandle>;
}

export interface MuseHapticsPlugin {
	trigger(options: { kind: string }): Promise<void>;
}

export interface MuseBiometricAuthPlugin {
	isAvailable(): Promise<{ available?: boolean; biometric?: boolean; deviceCredential?: boolean }>;
	authenticate(options: { title: string; subtitle?: string }): Promise<{ authenticated?: boolean; error?: string }>;
}

export interface MuseLiveActivityPlugin {
	update(options: Record<string, unknown>): Promise<unknown>;
	consumePendingAction(): Promise<{ action?: { requestId?: unknown; approve?: unknown } | null }>;
	addListener?(
		eventName: "approvalAction",
		listener: (payload: Record<string, unknown>) => void,
	): Promise<CapacitorPluginListenerHandle>;
}

export interface InsetsPlugin {
	getSystemBars(): Promise<{ top: number; bottom: number; left?: number; right?: number; ime?: number }>;
	getDisplayMetrics?(): Promise<{ xdpi: number; ydpi: number; density: number; densityDpi: number }>;
	setBackDepth?(options: { depth: number }): Promise<void>;
	setSystemBarLight?(options: { light: boolean }): Promise<void>;
	addListener?(
		eventName: "insetsChanged",
		listener: (insets: { top: number; bottom: number; left: number; right: number; ime: number }) => void,
	): Promise<CapacitorPluginListenerHandle>;
}

export interface ShareTargetPlugin {
	consumePendingShare(): Promise<{ items?: unknown[] }>;
	addListener?(
		eventName: "shareReceived",
		listener: (payload: Record<string, unknown>) => void,
	): Promise<CapacitorPluginListenerHandle>;
}

export const CAPACITOR_CUSTOM_PLUGIN_NAMES = [
	"LanDiscovery",
	"MuseNativeSpeech",
	"LocalRuntime",
	"MuseHaptics",
	"MuseBiometricAuth",
	"MuseLiveActivity",
	"Insets",
	"ShareTarget",
] as const;

export type CapacitorCustomPluginName = (typeof CAPACITOR_CUSTOM_PLUGIN_NAMES)[number];

interface PluginHeaderEntry {
	name?: string;
}

interface CapacitorRuntimeShape {
	isNativePlatform?: () => boolean;
	PluginHeaders?: PluginHeaderEntry[];
	Plugins?: Record<string, unknown>;
	registerPlugin?: <T>(pluginName: string) => T;
	nativePromise?: <O = unknown, R = unknown>(pluginName: string, methodName: string, options?: O) => Promise<R>;
}

function readCapacitorRuntime(): CapacitorRuntimeShape | undefined {
	if (typeof window === "undefined") return undefined;
	return (window as unknown as { Capacitor?: CapacitorRuntimeShape }).Capacitor;
}

function hasNativePluginHeader(cap: CapacitorRuntimeShape | undefined, name: string): boolean {
	if (!cap || !Array.isArray(cap.PluginHeaders)) return false;
	return cap.PluginHeaders.some(header => header?.name === name);
}

function isRealCapacitorNativeBridge(): boolean {
	if (typeof window === "undefined") return false;
	const win = window as unknown as {
		androidBridge?: unknown;
		webkit?: { messageHandlers?: { bridge?: unknown } };
	};
	const cap = readCapacitorRuntime();
	return Boolean(
		win.androidBridge !== undefined ||
			win.webkit?.messageHandlers?.bridge !== undefined ||
			(cap && Array.isArray(cap.PluginHeaders) && cap.PluginHeaders.length > 0),
	);
}

const registeredProxies = new Map<CapacitorCustomPluginName, unknown>();

function registerOne<T>(name: CapacitorCustomPluginName): T | null {
	if (registeredProxies.has(name)) {
		return registeredProxies.get(name) as T;
	}
	const cap = readCapacitorRuntime();
	const registrar = typeof cap?.registerPlugin === "function" ? cap.registerPlugin : registerPlugin;
	try {
		const proxy = registrar<T>(name);
		registeredProxies.set(name, proxy);
		return proxy;
	} catch {
		return null;
	}
}

/**
 * Eagerly register every MusePi custom plugin when running inside a real
 * Capacitor native WebView so event listeners work from the first frame.
 * Safe no-op in browsers, SSR, and unit-test environments.
 */
export function ensureCapacitorPluginsRegistered(): void {
	if (!isRealCapacitorNativeBridge()) return;
	for (const name of CAPACITOR_CUSTOM_PLUGIN_NAMES) {
		const cap = readCapacitorRuntime();
		if (cap?.Plugins?.[name]) continue;
		if (hasNativePluginHeader(cap, name)) {
			registerOne(name);
		}
	}
}

// Register immediately when imported inside a real Android/iOS Capacitor WebView.
ensureCapacitorPluginsRegistered();

/**
 * Resolve a custom Capacitor plugin proxy.
 *
 * Resolution order:
 *  1. Existing `window.Capacitor.Plugins[name]` (already registered proxy or test stub)
 *  2. Lazy `registerPlugin(name)` when running in a native shell with matching `PluginHeaders`
 *  3. `null` otherwise (callers may still fall back to `nativePromise` for request/response methods)
 */
export function getCapacitorPlugin<T>(name: CapacitorCustomPluginName): T | null {
	if (typeof window === "undefined") return null;
	const cap = readCapacitorRuntime();
	if (!cap) return null;
	const existing = cap.Plugins?.[name];
	if (existing && typeof existing === "object") {
		return existing as T;
	}
	if (cap.isNativePlatform?.() !== true) return null;
	if (registeredProxies.has(name)) {
		return registeredProxies.get(name) as T;
	}
	if (hasNativePluginHeader(cap, name) || isRealCapacitorNativeBridge()) {
		return registerOne<T>(name);
	}
	return null;
}

export function getLanDiscoveryPlugin(): LanDiscoveryPlugin | null {
	return getCapacitorPlugin<LanDiscoveryPlugin>("LanDiscovery");
}

export function getNativeSpeechPlugin(): MuseNativeSpeechPlugin | null {
	return getCapacitorPlugin<MuseNativeSpeechPlugin>("MuseNativeSpeech");
}

export function getLocalRuntimePlugin(): LocalRuntimePlugin | null {
	return getCapacitorPlugin<LocalRuntimePlugin>("LocalRuntime");
}

export function getHapticsPlugin(): MuseHapticsPlugin | null {
	return getCapacitorPlugin<MuseHapticsPlugin>("MuseHaptics");
}

export function getBiometricAuthPlugin(): MuseBiometricAuthPlugin | null {
	return getCapacitorPlugin<MuseBiometricAuthPlugin>("MuseBiometricAuth");
}

export function getLiveActivityPlugin(): MuseLiveActivityPlugin | null {
	return getCapacitorPlugin<MuseLiveActivityPlugin>("MuseLiveActivity");
}

export function getInsetsPlugin(): InsetsPlugin | null {
	return getCapacitorPlugin<InsetsPlugin>("Insets");
}

export function getShareTargetPlugin(): ShareTargetPlugin | null {
	return getCapacitorPlugin<ShareTargetPlugin>("ShareTarget");
}
