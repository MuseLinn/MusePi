/**
 * `credentials` as a Cordis service — dsh's name for the secret slots a plugin owns.
 *
 * The store is per plugin, not per process: the namespace comes from the calling fiber's
 * plugin record, so two plugins cannot see each other's slots and a plugin never names itself.
 * The namespace is the nearest `package.json` name, never the path: a path would hand back an
 * empty store after the plugin is reinstalled somewhere else, and a label can be changed at will.
 *
 * Slots are stored as the id's `scope`, not its `name`. That is what the store's key format
 * means by a two-part id: `plugin::scope` parses back as a scope, and `plugin::name` parses back
 * as one too — a slot written as a name would be read back under a field nothing here reads, so
 * `list()` would come back empty while `get()` and `delete()` kept working.
 */

import * as path from "node:path";
import type { Context } from "@deepseek-ai/cordis";
import { Service } from "@deepseek-ai/cordis";
import { getExtensionNameFromPath } from "../../../discovery/helpers";
import type { StoredPluginCredential } from "../../../plugin-credentials";
import { getPluginCredentialManager } from "../../../plugin-credentials";
import type { Extension, ExtensionCredential, ExtensionCredentialStore } from "../../extensions/types";
import { pluginOf } from "./plugin-carrier";

/** The `credentials` service a plugin resolves. */
export class CredentialsService extends Service implements ExtensionCredentialStore {
	/**
	 * Namespace per plugin record: a reload keeps its slots, a sibling keeps its own.
	 *
	 * TypeScript-private rather than `#private`: Cordis hands method calls a traced shadow of
	 * the service, and a native private member is unreachable through it.
	 */
	private readonly namespaces = new WeakMap<Extension, Promise<string>>();

	constructor(ctx: Context) {
		super(ctx, "credentials");
	}

	async get(name: string): Promise<ExtensionCredential | null> {
		const stored = await getPluginCredentialManager().get({
			pluginId: await this.pluginId(),
			scope: name,
		});
		return stored ? toExtensionCredential(stored) : null;
	}

	async set(name: string, credential: ExtensionCredential): Promise<void> {
		await getPluginCredentialManager().set(
			{ pluginId: await this.pluginId(), scope: name },
			{
				value: credential.value,
				refreshToken: credential.refreshToken,
				expiresAt: credential.expiresAt,
				clientId: credential.clientId,
				clientSecret: credential.clientSecret,
				metadata: credential.metadata,
			},
		);
	}

	async delete(name: string): Promise<boolean> {
		return getPluginCredentialManager().delete({ pluginId: await this.pluginId(), scope: name });
	}

	async list(): Promise<string[]> {
		const ids = await getPluginCredentialManager().list({ pluginId: await this.pluginId() });
		return ids.map(id => id.scope).filter((scope): scope is string => typeof scope === "string");
	}

	async health(): Promise<{ healthy: boolean; issues: readonly { message: string }[] }> {
		const status = await getPluginCredentialManager().health();
		return { healthy: status.healthy, issues: status.issues.map(issue => ({ message: issue.message })) };
	}

	/**
	 * Stable per-plugin namespace for credential slots.
	 *
	 * Read once per plugin record and cached: it is on the credential path, which a login flow
	 * calls several times. A single-file plugin with no manifest still needs a namespace that is
	 * stable across restarts, and its directory name is.
	 */
	private pluginId(): Promise<string> {
		const plugin = pluginOf(this.ctx, "credentials");
		let promise = this.namespaces.get(plugin);
		if (promise === undefined) {
			promise = readPackageNameNear(plugin.path).then(name => name ?? getExtensionNameFromPath(plugin.path));
			this.namespaces.set(plugin, promise);
		}
		return promise;
	}
}

/** Map a stored credential onto the shape a plugin sees. */
function toExtensionCredential(stored: StoredPluginCredential): ExtensionCredential {
	return {
		value: stored.value,
		...(stored.refreshToken === undefined ? {} : { refreshToken: stored.refreshToken }),
		...(stored.expiresAt === undefined ? {} : { expiresAt: stored.expiresAt }),
		...(stored.clientId === undefined ? {} : { clientId: stored.clientId }),
		...(stored.clientSecret === undefined ? {} : { clientSecret: stored.clientSecret }),
		...(stored.metadata === undefined ? {} : { metadata: stored.metadata }),
	};
}

/**
 * The `name` of the nearest `package.json` above a plugin entry.
 *
 * Walks up rather than reading one fixed level, because a plugin may be a single file dropped
 * into a directory that is not itself a package. Stops at the first manifest that actually
 * declares a name — a `package.json` with no `name` is not the plugin's identity and keeps the
 * walk going. Returns `null` for an unpackaged single-file plugin; the caller falls back to the
 * directory name. Eight levels covers a pnpm store layout with room to spare, and the bound also
 * keeps a malformed path from walking to the filesystem root forever.
 */
async function readPackageNameNear(entryPath: string): Promise<string | null> {
	let dir = path.dirname(entryPath);
	for (let depth = 0; depth < 8; depth++) {
		const manifest = path.join(dir, "package.json");
		if (await Bun.file(manifest).exists()) {
			try {
				const parsed = JSON.parse(await Bun.file(manifest).text()) as { name?: unknown };
				if (typeof parsed.name === "string" && parsed.name.trim() !== "") return parsed.name.trim();
			} catch {
				// An unreadable manifest is not this plugin's identity; keep walking rather than
				// failing a credential read over it.
			}
		}
		const parent = path.dirname(dir);
		if (parent === dir) break;
		dir = parent;
	}
	return null;
}

export default CredentialsService;
