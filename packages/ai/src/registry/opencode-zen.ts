import type { OAuthCredentials, OAuthLoginCallbacks } from "./oauth/types";
import type { ProviderDefinition } from "./types";

export const opencodeZenProvider = {
	id: "opencode-zen",
	name: "OpenCode Zen",
	loginKind: "oauth",
	login: async (cb: OAuthLoginCallbacks) => {
		// Lazy import: keep heavy OAuth flow modules out of the eager registry graph.
		const { loginOpenCodeConsole } = await import("./oauth/opencode-console");
		return loginOpenCodeConsole(cb);
	},
	refreshToken: async (credentials: OAuthCredentials) => {
		// Lazy import: keep heavy OAuth flow modules out of the eager registry graph.
		const { refreshOpenCodeConsole } = await import("./oauth/opencode-console");
		return refreshOpenCodeConsole(credentials);
	},
} as const satisfies ProviderDefinition;
