/** Small host helpers shared by external provider adapters. */

const MULTI_PART_SUFFIXES = new Set([
	"co.uk",
	"org.uk",
	"ac.uk",
	"gov.uk",
	"com.cn",
	"net.cn",
	"org.cn",
	"com.au",
	"net.au",
	"org.au",
	"co.jp",
	"ne.jp",
	"or.jp",
	"com.br",
	"com.hk",
	"com.tw",
	"com.sg",
	"co.in",
	"co.nz",
	"co.za",
]);

/** Lower-cased hostname without a trailing dot, or undefined for non-HTTP(S) URLs. */
export function providerHostFromUrl(raw: unknown): string | undefined {
	if (typeof raw !== "string" || raw.trim() === "") return undefined;
	try {
		const url = new URL(raw.trim());
		if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
		const host = url.hostname.toLowerCase().replace(/\.$/u, "");
		return host === "" ? undefined : host;
	} catch {
		return undefined;
	}
}

/** Rough registrable site for matching: last two labels, with common multi-part suffixes. */
export function providerSiteFromHost(host: string): string {
	const normalized = host.toLowerCase().replace(/\.$/u, "");
	if (normalized === "" || normalized.includes(":") || /^[\d.]+$/u.test(normalized)) return normalized;
	const labels = normalized.split(".").filter(Boolean);
	if (labels.length <= 2) return normalized;
	const lastTwo = labels.slice(-2).join(".");
	const take = MULTI_PART_SUFFIXES.has(lastTwo) ? 3 : 2;
	return labels.slice(-take).join(".");
}

export function providerLoginLocationFromUrls(
	urls: readonly string[],
): { readonly site: string; readonly hosts: string[] } | undefined {
	const hosts: string[] = [];
	for (const raw of urls) {
		const host = providerHostFromUrl(raw);
		if (host !== undefined && !hosts.includes(host)) hosts.push(host);
	}
	if (hosts.length === 0) return undefined;
	return { site: providerSiteFromHost(hosts[0]!), hosts };
}
