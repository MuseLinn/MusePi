/**
 * Names and identities for an installed saved-app launcher on this computer.
 * Launchers live in the user's applications/Start Menu folder, are named
 * after the app, and embed the `la_…` app id so the installer can prove a
 * file is its own before replacing or removing it.
 */
"use strict";

const { createHash } = require("node:crypto");
const { launcherLink, validAppId } = require("../app-link.cjs");

const FOLDER_NAME = "MusePi Apps";
const HOST_BUNDLE_ID = "com.musepi.gui";

const RESERVED_WINDOWS = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)$/i;
const MAX_GRAPHEMES = 64;
const MAX_BYTES = 180;
const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function shorten(name) {
	let out = "";
	let count = 0;
	for (const { segment } of segmenter.segment(name)) {
		if (count === MAX_GRAPHEMES || Buffer.byteLength(out + segment) > MAX_BYTES) break;
		out += segment;
		count += 1;
	}
	return out;
}

/** One file name all three target filesystems accept, never empty. */
function launcherName(raw) {
	let name = (typeof raw === "string" ? raw : "")
		.normalize("NFC")
		.replace(/[\t\n\v\f\r\u0085\u2028\u2029]/gu, " ")
		.replace(/[\p{Cc}\p{Cf}]/gu, "")
		.replace(/[\\/:*?"<>|]/g, " ")
		.replace(/\s+/gu, " ")
		.trim()
		.replace(/^[.\s]+/u, "");
	name = shorten(name).replace(/[.\s]+$/u, "");
	const dot = name.indexOf(".");
	const stem = dot === -1 ? name : name.slice(0, dot);
	if (RESERVED_WINDOWS.test(stem.trimEnd())) name = `${stem.trimEnd()}_${dot === -1 ? "" : name.slice(dot)}`;
	return name || "App";
}

/** macOS/Windows compare names case-insensitively (and macOS without Unicode normalization). */
const nameKey = name => name.normalize("NFD").toLocaleLowerCase("en-US");

/** 16 hex chars derived from the app id; used in bundle ids and window AppUserModelIds. */
const appKey = id => createHash("sha256").update(`musepi-local-app\n${id}`).digest("hex").slice(0, 16);

function validBundleId(value) {
	return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9.-]{0,154}$/.test(value) && !value.includes("..");
}

const launcherBundleId = (id, host = HOST_BUNDLE_ID) =>
	`${validBundleId(host) ? host : HOST_BUNDLE_ID}.localapp.${appKey(id)}`;

const windowsAppUserModelId = id => `${HOST_BUNDLE_ID}.localapp.${appKey(id)}`;

/** `base`, then `base 2`, `base 3`… until free(candidate) says yes. */
async function firstFreeName(base, free) {
	for (let n = 1; n < 100; n += 1) {
		const candidate = n === 1 ? base : `${base} ${n}`;
		if (await free(candidate)) return candidate;
	}
	return null;
}

module.exports = {
	FOLDER_NAME,
	HOST_BUNDLE_ID,
	appKey,
	firstFreeName,
	launcherBundleId,
	launcherLink,
	launcherName,
	nameKey,
	validAppId,
	validBundleId,
	windowsAppUserModelId,
};
