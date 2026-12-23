import { createGithubTokenBrokerHandler } from "../../packages/coding-agent/src/github/broker";

export interface Env {
	GITHUB_APP_ID?: string;
	GITHUB_APP_PRIVATE_KEY?: string;
	MUSEPI_GITHUB_APP_SLUG?: string;
	MUSEPI_GITHUB_OIDC_AUDIENCE?: string;
}

let cachedKey: string | undefined;
let cachedHandler: ((request: Request) => Promise<Response>) | undefined;

function getHandler(env: Env): (request: Request) => Promise<Response> {
	const key = [
		env.GITHUB_APP_ID ?? "",
		env.GITHUB_APP_PRIVATE_KEY ? "set" : "missing",
		env.MUSEPI_GITHUB_APP_SLUG ?? "",
		env.MUSEPI_GITHUB_OIDC_AUDIENCE ?? "",
	].join("|");
	if (cachedHandler && cachedKey === key) {
		return cachedHandler;
	}
	cachedKey = key;
	cachedHandler = createGithubTokenBrokerHandler({
		appId: env.GITHUB_APP_ID,
		privateKeyPem: env.GITHUB_APP_PRIVATE_KEY,
		appSlug: env.MUSEPI_GITHUB_APP_SLUG,
		expectedAudience: env.MUSEPI_GITHUB_OIDC_AUDIENCE,
	});
	return cachedHandler;
}

export default {
	async fetch(request: Request, env: Env): Promise<Response> {
		return getHandler(env)(request);
	},
};
