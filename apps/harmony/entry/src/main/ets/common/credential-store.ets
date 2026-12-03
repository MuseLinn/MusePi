/**
 * Credential storage for the HarmonyOS shell, backed by the system Asset Store
 * instead of the WebView's localStorage.
 *
 * The web `secure-store.ts` picks its backend from `isNativeShell()`, which
 * only answers true inside a Capacitor shell. HarmonyOS is not Capacitor, so
 * every room link — and the E2E key it carries — was written to localStorage
 * in plaintext. Android has had Android Keystore all along; this closes the
 * gap on the other native shell.
 *
 * The page keeps calling `secureSet`/`secureGet`; ArkTS installs the three
 * functions on `harmonyNative` (see `credentialBridge` in Index.ets) and the
 * web layer prefers them when present. Nothing above that seam changes.
 */
import { util } from '@kit.ArkTS';
import { asset } from '@kit.AssetStoreKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { hilog } from '@kit.PerformanceAnalysisKit';

const DOMAIN = 0x0001;
const TAG = 'musepi-credential';

/** Asset Store keys are UTF-8 bytes, and the secret is the room link itself. */
function bytesOf(value: string): Uint8Array {
	// ArkTS has no web TextEncoder; the ArkTS runtime ships its own, and the
	// Asset Store takes exactly the Uint8Array it returns.
	return new util.TextEncoder().encodeInto(value);
}

function textOf(value: Uint8Array): string {
	return util.TextDecoder.create('utf-8').decodeToString(value);
}

/**
 * Store (or replace) one credential.
 *
 * `add` fails when the alias exists, so a replace is a remove-then-add rather
 * than an update: the asset API's update path takes a second attribute map and
 * a different error surface, and a credential write is rare enough (one per
 * saved computer) that the simple pair is worth more than a saved round trip.
 *
 * Returns false rather than throwing so the caller can decide whether a failed
 * write is fatal; the page treats it as "not saved" and stops mirroring the
 * link.
 */
export async function putCredential(key: string, secret: string): Promise<boolean> {
	try {
		await deleteCredential(key);
		const attributes: asset.AssetMap = new Map();
		attributes.set(asset.Tag.ALIAS, bytesOf(key));
		attributes.set(asset.Tag.SECRET, bytesOf(secret));
		// Readable after the first unlock, so a scheduled reconnect still works
		// while the screen is locked — but never before the user has unlocked
		// the device since boot.
		attributes.set(asset.Tag.ACCESSIBILITY, asset.Accessibility.DEVICE_FIRST_UNLOCKED);
		// Label only; nothing queries by it. It keeps the stored rows
		// identifiable to the user in any system-level credential view.
		attributes.set(asset.Tag.DATA_LABEL_NORMAL_1, bytesOf(TAG));
		await asset.add(attributes);
		return true;
	} catch (e) {
		hilog.warn(DOMAIN, TAG, 'put failed: %{public}s', JSON.stringify(e));
		return false;
	}
}

/** Read one credential, or null when it is absent (or unreadable). */
export async function getCredential(key: string): Promise<string | null> {
	try {
		const query: asset.AssetMap = new Map();
		query.set(asset.Tag.ALIAS, bytesOf(key));
		query.set(asset.Tag.RETURN_TYPE, asset.ReturnType.ALL);
		const rows = await asset.query(query);
		if (rows.length === 0) {
			return null;
		}
		const secret = rows[0].get(asset.Tag.SECRET);
		return secret instanceof Uint8Array ? textOf(secret) : null;
	} catch (e) {
		// NOT_FOUND is the ordinary "never saved" case, not an error worth
		// logging at warn level.
		if ((e as BusinessError).code !== asset.ErrorCode.NOT_FOUND) {
			hilog.warn(DOMAIN, TAG, 'get failed: %{public}s', JSON.stringify(e));
		}
		return null;
	}
}

/** Remove one credential. Absent is success: the caller wanted it gone. */
export async function deleteCredential(key: string): Promise<boolean> {
	try {
		const query: asset.AssetMap = new Map();
		query.set(asset.Tag.ALIAS, bytesOf(key));
		await asset.remove(query);
		return true;
	} catch (e) {
		if ((e as BusinessError).code === asset.ErrorCode.NOT_FOUND) {
			return true;
		}
		hilog.warn(DOMAIN, TAG, 'delete failed: %{public}s', JSON.stringify(e));
		return false;
	}
}
