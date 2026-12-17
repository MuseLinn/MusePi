/**
 * `musepi://app/<id>`: the single parser for an installed app's deep link.
 *
 * A launcher adds `?window=1` so the link opens the app in a window of its
 * own. OAuth callbacks use a different path (`musepi://oauth/...`) and must
 * keep flowing to `oauth-deep-link.cjs` untouched.
 */
"use strict";

const APP_LINK_PREFIX = "musepi://app/";
/** `la_` + 16 URL-safe characters — must match LIBRARY_APP_ID. */
const LOCAL_APP_ID = /^la_[A-Za-z0-9_-]{16}$/;
const MAX_LINK = 256;

function validAppId(id) {
	return typeof id === "string" && LOCAL_APP_ID.test(id);
}

function appLink(id) {
	if (!validAppId(id)) throw new Error("invalid app id");
	return `${APP_LINK_PREFIX}${id}`;
}

function launcherLink(id) {
	return `${appLink(id)}?window=1`;
}

/** Return `{ id, window }` for `musepi://app/<id>` (optional trailing slash,
 *  `?window=1` the only query); null for anything else, including OAuth. */
function parseAppLink(value) {
	if (typeof value !== "string" || value.length > MAX_LINK) return null;
	const link = value.trim();
	if (link.slice(0, APP_LINK_PREFIX.length).toLowerCase() !== APP_LINK_PREFIX) return null;
	const match = /^([^/?#]+)\/?(\?window=1)?$/.exec(link.slice(APP_LINK_PREFIX.length));
	return match && validAppId(match[1]) ? { id: match[1], window: Boolean(match[2]) } : null;
}

/** First app link in a command line argument list, or null. */
function appLinkFromCommandLine(argv) {
	for (const value of Array.isArray(argv) ? argv : []) {
		const parsed = parseAppLink(value);
		if (parsed) return parsed;
	}
	return null;
}

module.exports = {
	APP_LINK_PREFIX,
	LOCAL_APP_ID,
	appLink,
	appLinkFromCommandLine,
	launcherLink,
	parseAppLink,
	validAppId,
};
