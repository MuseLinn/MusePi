#!/usr/bin/env bun
/**
 * Keep the website's hard-coded release version in step with the *public*
 * release, not with an unpublished desktop package bump.
 *
 * The landing page is a zero-build static site: `pages.yml` copies `web/`
 * verbatim, so nothing rewrites the version at publish time. The page shows
 * the current release in two places, and main.js replaces both from the
 * GitHub Releases API at runtime — but only when that request succeeds. On a
 * blocked, rate-limited or offline visitor the page keeps whatever the markup
 * says.
 *
 * `apps/desktop/package.json` can advance ahead of the public channel (for
 * example during a draft republish). The fallback visitors see must track
 * `web/public-release.json` instead, which is the public marketing version.
 *
 * The API refresh stays in place: it lets a site published between releases
 * still show the newest tag, and it self-corrects the moment the release
 * workflow publishes.
 */

import * as fs from "node:fs";
import * as path from "node:path";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const INDEX_HTML = path.join(REPO_ROOT, "web", "index.html");
const PUBLIC_RELEASE = path.join(REPO_ROOT, "web", "public-release.json");

if (!fs.existsSync(INDEX_HTML) || !fs.existsSync(PUBLIC_RELEASE)) {
	console.error("[web-version] missing web/index.html or web/public-release.json");
	process.exit(2);
}

const publicVersion = (JSON.parse(fs.readFileSync(PUBLIC_RELEASE, "utf8")) as { version?: string }).version;
if (!publicVersion) {
	console.error("[web-version] web/public-release.json has no version");
	process.exit(2);
}

const html = fs.readFileSync(INDEX_HTML, "utf8");

// Every version the page can show before the runtime refresh lands.
const fallbacks = [...html.matchAll(/data-release-version[^>]*>(v?\d+\.\d+\.\d+)</g)].map(m => m[1]);

if (fallbacks.length === 0) {
	console.error("[web-version] no [data-release-version] placeholders found in web/index.html");
	process.exit(1);
}

const expected = `v${publicVersion}`;
const stale = fallbacks.filter(v => v !== expected);

if (stale.length > 0) {
	console.error(
		`[web-version] web/index.html advertises ${stale.join(", ")} but the public release is ${expected}.\n` +
			"  The runtime refresh only replaces these when the GitHub API answers, so a stale\n" +
			"  fallback is what visitors see when it does not. Update the placeholders to\n" +
			`  ${expected} (web/public-release.json is the source of truth for public marketing).`,
	);
	process.exit(1);
}

// Guard against leftover draft version strings in the landing markup.
if (/\bv0\.8\.0\b/.test(html)) {
	console.error(
		"[web-version] web/index.html still mentions v0.8.0. Public pages must not advertise an unpublished draft as the current download.",
	);
	process.exit(1);
}

console.log(`[web-version] OK  (${fallbacks.length} placeholders, ${expected} from web/public-release.json)`);
