"use strict";
/*
 * Deterministic dictation post-processing for the main process (global
 * dictation into other apps). This mirrors apps/desktop/src/lib/
 * dictation-postprocess.ts — the Electron main process loads plain .cjs
 * and cannot import the renderer's TS, so the pure logic lives in both
 * places and test/dictation-postprocess-parity.test.ts pins them to the
 * same outputs. Keep the two in step.
 */

function parseWordReplacements(setting) {
	const pairs = [];
	if (typeof setting !== "string") return pairs;
	for (const rawLine of setting.split(/\r?\n/)) {
		const line = rawLine.trim();
		if (!line || line.startsWith("#")) continue;
		const sep = line.search(/=>|->|→/);
		if (sep < 0) continue;
		const from = line.slice(0, sep).trim();
		const sepLen = line.startsWith("=>", sep) || line.startsWith("->", sep) ? 2 : 1;
		const to = line.slice(sep + sepLen).trim();
		if (!from) continue;
		pairs.push({ from, to });
	}
	return pairs;
}

function applyWordReplacements(text, pairs) {
	let out = text;
	let count = 0;
	const ordered = [...pairs].sort((a, b) => b.from.length - a.from.length);
	for (const { from, to } of ordered) {
		if (!from) continue;
		const hits = out.split(from).length - 1;
		if (hits > 0) {
			count += hits;
			out = out.split(from).join(to);
		}
	}
	return { text: out, count };
}

const FILLER_CHARS = "嗯呃唔欸诶";
const SELF_CORRECTION_PIVOTS = "到的是成在给从为";

function applySelfCorrections(text) {
	const tokens = text.match(/[^，。；]+[，。；]?/g) ?? [];
	if (tokens.length < 2) return text;
	const marker = /^(?:不对(?:的|是)?|不是|改成|更正为?|应该是|no wait)(.+)?$/i;
	const coreOf = token => token.replace(/[，。；]+$/, "");
	const punctOf = token => token.slice(coreOf(token).length);
	const out = [];
	for (let i = 0; i < tokens.length; i++) {
		const token = tokens[i];
		const match = marker.exec(coreOf(token).trim());
		if (!match) {
			out.push(token);
			continue;
		}
		const rest = (match[1] ?? "").trim();
		if (out.length === 0) {
			if (rest) out.push(rest + punctOf(token));
			continue;
		}
		const prev = out.pop();
		const prevCore = coreOf(prev);
		let head = "";
		for (let j = prevCore.length - 1; j > 0; j--) {
			if (SELF_CORRECTION_PIVOTS.includes(prevCore[j])) {
				head = prevCore.slice(0, j + 1);
				break;
			}
		}
		if (rest) {
			out.push(head + rest + punctOf(token));
		} else if (i + 1 < tokens.length) {
			const next = tokens[i + 1];
			out.push(head + coreOf(next).trim() + punctOf(next));
			i++;
		} else {
			out.push(prev);
		}
	}
	return out.join("");
}

function cleanupDictationText(text) {
	let out = applySelfCorrections(text);
	out = out.replace(/(^|[，。；]\s*)那个[，,](?=\S)/g, "$1");
	const run = `[${FILLER_CHARS}]+`;
	out = out.replace(new RegExp(`(^|[，。；])${run}[，,]\\s*`, "g"), "$1");
	out = out.replace(new RegExp(`(^|[，。；、\\s])${run}(?=[，。；、\\s]|$)`, "g"), "$1");
	out = out.replace(/\b(?:um|uh|erm|hmm)\b[, ]*/gi, "");
	out = out.replace(/\b([A-Za-z][A-Za-z0-9']*|[0-9]+)(\s+\1\b)+/gi, "$1");
	out = out.replace(/([的了呢吧吗])\1+/g, "$1");
	out = out.replace(/[ \t]+([，。！？；：、,.!?;:])/g, "$1");
	out = out.replace(/([，。；：、])\s+/g, "$1");
	out = out.replace(/([，。、,])\1+/g, "$1");
	out = out.replace(/[ \t]{2,}/g, " ");
	out = out.replace(/[、，,]\s*$/, "");
	return out.trim();
}

function looksLikeCodeOrNumbers(text) {
	const t = String(text ?? "").trim();
	if (!t) return false;
	if (/^\d[\d\s.,，。:：%]*$/.test(t)) return true;
	if (t.includes("`")) return true;
	const lines = t.split(/\r?\n/);
	return (
		lines.length >= 2 &&
		lines.some(line => /^\s*(?:const|let|var|function|import|export|return|if\s*\(|for\s*\()/.test(line))
	);
}

function applyDictationPostprocess(text, options) {
	const original = String(text ?? "").trim();
	let out = original;
	let cleaned = false;
	if (options?.cleanup && !looksLikeCodeOrNumbers(original)) {
		out = cleanupDictationText(out);
		cleaned = out !== original;
	}
	const { text: replaced, count } = applyWordReplacements(out, parseWordReplacements(options?.replacements ?? ""));
	return { text: replaced.trim(), replacedCount: count, cleaned };
}

module.exports = {
	parseWordReplacements,
	applyWordReplacements,
	cleanupDictationText,
	looksLikeCodeOrNumbers,
	applyDictationPostprocess,
};
