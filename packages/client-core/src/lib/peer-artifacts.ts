/**
 * How a peer app mounts the host's plugin components.
 *
 * Verified before writing this:
 *
 * 1. `apps/mobile` and `apps/harmony` ship the UI INSIDE the app — the APK and
 *    the HarmonyOS rawfile carry `client-core/dist`. The app therefore works with
 *    no host reachable, and that floor must survive: a peer that cannot reach its
 *    host still shows its own UI.
 * 2. `CompatSlotHost` renders whatever is in `window.MusePiCompatHost`. Today only
 *    the daemon's injected script fills it (`static-web.ts:105-149`), and that file
 *    says it plainly: "peers in a plain browser have no registry and render
 *    nothing".
 * 3. dsh-mobile's peer pulls plugin bundles from the HOST over `/plugins/*`
 *    (`auth-failure-log.ts:45-47` calls them one of "the two paths a mobile page
 *    re-requests constantly"). The host owns the bundles.
 *
 * So the peer needs a REGISTRY, not a page. This module is that registry: the same
 * compile → Blob → dynamic import → `register` sequence the daemon's script runs,
 * moved into the app where the app can run it against its own RPC client. A
 * component that fails to load leaves the built-in rendering in place, which is
 * the behaviour the injected script already has.
 */

import type { ComponentType } from "react";
import type { MusePiCompatHost } from "../components/transcript/Transcript";

/** One compiled slot contribution as `extensions.list` serves it. */
export interface ExtensionArtifact {
	extensionId: string;
	slot: string;
	label?: string;
	order?: number;
	/** Compiled ESM body (inline delivery), or empty when `url` carries it. */
	code?: string;
	/** Absolute URL of the compiled ESM (url delivery). */
	url?: string;
	/** Stylesheet body or URL, served beside the module. */
	css?: string;
	cssUrl?: string;
	/** Transcript node kinds this component owns; empty for ordinary slots. */
	entryKinds?: readonly string[];
}

/** What `extensions.list` answers with. */
export interface ExtensionsListAnswer {
	components?: readonly ExtensionArtifact[];
	version?: string;
}

/** The RPC shape this module needs; the app's client satisfies it. */
export type ArtifactRpc = <T>(method: string, params?: unknown) => Promise<T>;

export interface MountResult {
	/** Slot contributions that mounted, by extension id. */
	readonly mounted: readonly string[];
	/** Slot contributions that failed, with the reason kept for diagnostics. */
	readonly failed: ReadonlyArray<{ extensionId: string; reason: string }>;
}

const EMPTY: MountResult = { mounted: [], failed: [] };

/** Whether a stylesheet for this contribution is already in the document. */
function hasStyle(extensionId: string, slot: string): boolean {
	return document.head.querySelector(`style[data-slot-css="${extensionId}:${slot}"]`) !== null;
}

/** Add a contribution's stylesheet once. Its bytes come from the host either
 *  inline or as a URL, and both end up as one `<style>` the slot can rely on. */
async function addStyle(rpc: ArtifactRpc, artifact: ExtensionArtifact): Promise<void> {
	if (hasStyle(artifact.extensionId, artifact.slot)) return;
	let css = artifact.css ?? "";
	if (css.trim() === "" && artifact.cssUrl) css = (await fetchArtifactText(rpc, artifact.cssUrl)) ?? "";
	if (css.trim() === "") return;
	const style = document.createElement("style");
	style.setAttribute("data-slot-css", `${artifact.extensionId}:${artifact.slot}`);
	style.textContent = css;
	document.head.appendChild(style);
}

const ARTIFACT_PATH_PREFIX = "/extensions/artifacts/";
const ARTIFACT_KEY = /^[A-Za-z0-9_.-]+$/;
/** Matches the host page size for `extensions.artifact`. */
const ARTIFACT_PAGE_BYTES = 512 * 1024;

/** Artifact key from a published module or stylesheet URL, or null when the URL is not an artifact. */
function artifactKey(rawUrl: string): string | null {
	try {
		const pathname = new URL(rawUrl, "https://localhost").pathname;
		if (!pathname.startsWith(ARTIFACT_PATH_PREFIX)) return null;
		const key = pathname.slice(ARTIFACT_PATH_PREFIX.length);
		return ARTIFACT_KEY.test(key) ? key : null;
	} catch {
		return null;
	}
}

function decodeBase64(body: string): Uint8Array {
	const binary = atob(body);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
	return bytes;
}

/**
 * Read one published artifact over the peer RPC.
 *
 * The phone page origin does not serve `/extensions/artifacts/*`, and the host
 * artifact server listens on loopback, so an HTTP fetch of the published URL
 * fails on device. The collab lane pages the same bytes.
 */
async function readArtifact(rpc: ArtifactRpc, key: string): Promise<string | null> {
	const chunks: Uint8Array[] = [];
	let offset = 0;
	for (let page = 0; page < 64; page++) {
		const answer = await rpc<{
			body?: string;
			nextOffset?: number;
			done?: boolean;
		}>("extensions.artifact", { key, offset, limit: ARTIFACT_PAGE_BYTES });
		if (typeof answer?.body !== "string") return null;
		chunks.push(decodeBase64(answer.body));
		const next = typeof answer.nextOffset === "number" ? answer.nextOffset : offset;
		if (answer.done === true || next <= offset) break;
		offset = next;
	}
	const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
	const joined = new Uint8Array(total);
	let cursor = 0;
	for (const chunk of chunks) {
		joined.set(chunk, cursor);
		cursor += chunk.length;
	}
	return new TextDecoder().decode(joined);
}

async function fetchArtifactText(rpc: ArtifactRpc, rawUrl: string): Promise<string | null> {
	try {
		const response = await fetch(rawUrl);
		if (response.ok) return await response.text();
	} catch {
		// Loopback artifact URLs are rewritten by the desktop shell; a phone
		// page cannot fetch them. The RPC below is the reachable path.
	}
	const key = artifactKey(rawUrl);
	if (!key) return null;
	try {
		return await readArtifact(rpc, key);
	} catch {
		return null;
	}
}

/**
 * The module body to import.
 *
 * Inline delivery ships the source. URL delivery ships a location: try HTTP
 * first (desktop web, same origin), then `extensions.artifact` when that fetch
 * cannot reach the host.
 */
async function moduleSource(rpc: ArtifactRpc, artifact: ExtensionArtifact): Promise<string | null> {
	if (artifact.code && artifact.code.trim() !== "") return artifact.code;
	if (!artifact.url) return null;
	return await fetchArtifactText(rpc, artifact.url);
}

/**
 * Mount every slot contribution the host publishes.
 *
 * `host` defaults to the registry `CompatSlotHost` already reads, so callers do not
 * thread it through. Running twice is safe: a component already registered for the
 * same extension and slot is replaced rather than duplicated, because a registry
 * that appended would double every slot after a reconnect.
 */
export async function mountHostExtensions(
	rpc: ArtifactRpc,
	options: {
		host?: MusePiCompatHost;
		/** Restrict to these slots; absent means every slot the host publishes. */
		slots?: readonly string[];
		/**
		 * Ask for URLs instead of inline source. The collab shell sets this:
		 * inlining every compiled module exceeds the relay frame cap and drops
		 * the host. Module bodies then load over `extensions.artifact` when the
		 * page cannot fetch the published URL.
		 */
		preferUrl?: boolean;
	} = {},
): Promise<MountResult> {
	const host = options.host ?? (globalThis as { MusePiCompatHost?: MusePiCompatHost }).MusePiCompatHost;
	if (!host || typeof host.register !== "function") {
		// NOT the unreachable-host floor below: a missing registry is a broken
		// entry point (mobile.tsx once shipped without initializing it), and
		// it must never fail silently again — that exact silence is how host
		// plugins vanished from the mobile surface with no trace. The return
		// stays EMPTY (built-ins still render), but the log names the defect.
		console.error(
			"[musepi] compat host missing: window.MusePiCompatHost is not initialized — host extension components cannot mount on this surface",
		);
		return EMPTY;
	}

	let answer: ExtensionsListAnswer | null = null;
	try {
		answer = await rpc<ExtensionsListAnswer>("extensions.list", options.preferUrl ? { delivery: "url" } : {});
	} catch {
		// Host unreachable: the built-in UI is the whole answer, by design.
		return EMPTY;
	}

	const wanted = options.slots ? new Set(options.slots) : null;
	const items = (answer?.components ?? []).filter(item => item && (wanted === null || wanted.has(item.slot)));

	// Whole-host replace on a full mount: this answer describes the CURRENT
	// host, so registrations (and their styles) from the previous host are
	// dropped before mounting — otherwise the old host's components render
	// beside the new host's indefinitely. A subset mount keeps other slots'
	// entries; register()'s replace-by-extension still dedupes within it.
	// An unreachable host never reaches here (the early return above), so
	// its previously mounted components stay as the offline floor.
	if (wanted === null) {
		host.reset?.();
		if (typeof document !== "undefined") {
			for (const node of document.head.querySelectorAll("style[data-slot-css]")) node.remove();
		}
	}

	const mounted: string[] = [];
	const failed: Array<{ extensionId: string; reason: string }> = [];
	for (const item of items) {
		try {
			const source = await moduleSource(rpc, item);
			if (source === null) {
				failed.push({ extensionId: item.extensionId, reason: "no module source" });
				continue;
			}
			await addStyle(rpc, item);
			// A blob URL per attempt: the module is evaluated once, then the URL is
			// released. Keeping it alive would leak one entry per contribution per
			// reconnect.
			const url = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
			try {
				const mod = (await import(/* @vite-ignore */ url)) as { default?: unknown };
				if (typeof mod.default !== "function") {
					failed.push({ extensionId: item.extensionId, reason: "no default export" });
					continue;
				}
				host.register(
					item.slot,
					[...(item.entryKinds ?? [])],
					mod.default as ComponentType<Record<string, unknown>>,
					item.extensionId,
				);
				mounted.push(item.extensionId);
			} finally {
				URL.revokeObjectURL(url);
			}
		} catch (error) {
			// One broken plugin must not cost the peer the others, and the built-in
			// rendering for this slot stays — same rule the injected script follows.
			failed.push({
				extensionId: item.extensionId,
				reason: error instanceof Error ? error.message : String(error),
			});
		}
	}
	if (failed.length > 0) {
		// The caller discards this result, so the failure must leave a trace
		// here: a plugin that silently never appears is indistinguishable
		// from a host that published nothing. Built-ins still render.
		console.error(
			`[musepi] ${failed.length} host extension(s) failed to mount: ${failed
				.map(f => `${f.extensionId} (${f.reason})`)
				.join(", ")}`,
		);
	}
	return { mounted, failed };
}
