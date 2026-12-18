#!/usr/bin/env node
/**
 * Deterministic validator and packer for MusePi agent companion designs
 * (W556, `format: "svgset"`). Self-contained Node ESM: no dependencies.
 *
 * Usage:
 *   node pack-companion-design.mjs <design-dir> [--id slug] [--name "..."]
 *        [--description "..."] [--width N] [--height N]
 *   node pack-companion-design.mjs <design-dir> --check
 *
 * Pack mode reads `<state>.svg` files (or paths from an existing pet.json),
 * validates them against the safe SVG subset/limits, and writes pet.json
 * deterministically. The daemon re-validates and sanitizes on read; this
 * script catches mistakes before the user sees a broken candidate.
 */
import * as fs from "node:fs";
import * as path from "node:path";

const STATES = [
	"idle",
	"working",
	"waiting",
	"failed",
	"running_left",
	"running_right",
	"idle_random_1",
	"idle_random_2",
];
const MAX_STATE_BYTES = 256 * 1024;
const MAX_PACKAGE_BYTES = 1024 * 1024;
const MAX_DIMENSION = 2048;
const MAX_ELEMENTS = 5000;
const MAX_PATH_COMMANDS = 200_000;
const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const WINDOWS_RESERVED = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

const ALLOWED_TAGS = new Set(
	"svg g path rect circle ellipse line polyline polygon text tspan textpath title desc defs lineargradient radialgradient stop clippath mask symbol use pattern marker filter fegaussianblur feoffset fedropshadow fecolormatrix feblend fecomposite feflood femergenode".split(
		" ",
	),
);
const FORBIDDEN_TAGS = new Set(
	"script foreignobject iframe object embed image style link meta base audio video canvas animate animatetransform animatemotion set handler listener".split(
		" ",
	),
);
const ALLOWED_ATTRS = new Set(
	"id class style transform transform-origin fill fill-opacity fill-rule stroke stroke-width stroke-opacity stroke-linecap stroke-linejoin stroke-miterlimit stroke-dasharray stroke-dashoffset opacity color display visibility overflow clip-path clip-rule mask filter vector-effect paint-order shape-rendering text-rendering image-rendering color-interpolation color-interpolation-filters isolation mix-blend-mode pointer-events d cx cy r rx ry x y x1 y1 x2 y2 width height points pathlength viewbox preserveaspectratio dx dy rotate textlength lengthadjust text-anchor dominant-baseline alignment-baseline baseline-shift font-family font-size font-weight font-style font-variant letter-spacing word-spacing text-decoration writing-mode direction unicode-bidi startoffset method spacing side kerning gradientunits gradienttransform spreadmethod fx fy fr offset stop-color stop-opacity patternunits patterncontentunits patterntransform clippathunits maskunits maskcontentunits markerwidth markerheight markerunits refx refy orient primitiveunits filterunits stddeviation in in2 result mode type values operator k1 k2 k3 k4 flood-color flood-opacity xchannelselector ychannelselector edgemode preservealpha href xlink:href xmlns xmlns:xlink version baseprofile role aria-label aria-hidden focusable lang xml:space xml:lang".split(
		" ",
	),
);

function isSafeSlug(slug) {
	return typeof slug === "string" && slug.length <= 64 && SLUG_RE.test(slug) && !WINDOWS_RESERVED.test(slug);
}

function fail(message) {
	throw new Error(message);
}

function parseAttrs(raw) {
	const attrs = [];
	let i = 0;
	while (i < raw.length) {
		while (i < raw.length && /\s/.test(raw[i])) i++;
		if (i >= raw.length) break;
		const m = /^([A-Za-z_][A-Za-z0-9_.:-]*)/.exec(raw.slice(i));
		if (!m) fail("malformed attribute");
		const name = m[1];
		const lower = name.toLowerCase();
		i += name.length;
		while (i < raw.length && /\s/.test(raw[i])) i++;
		if (raw[i] !== "=") fail(`attribute ${name} has no value`);
		i++;
		while (i < raw.length && /\s/.test(raw[i])) i++;
		const quote = raw[i];
		if (quote !== '"' && quote !== "'") fail(`attribute ${name} is not quoted`);
		i++;
		const end = raw.indexOf(quote, i);
		if (end < 0) fail(`attribute ${name} is unterminated`);
		const value = raw.slice(i, end);
		i = end + 1;
		attrs.push({ name, lower, value });
	}
	return attrs;
}

function checkAttrSecurity(name, lower, value) {
	if (/^on/i.test(name)) fail(`event handler attribute not allowed: ${name}`);
	if (lower === "xmlns" || lower === "xmlns:xlink") {
		if (value !== "http://www.w3.org/2000/svg" && value !== "http://www.w3.org/1999/xlink") {
			fail("unsupported namespace declaration");
		}
		return;
	}
	if (lower === "href" || lower === "xlink:href") {
		if (!/^#[A-Za-z_][A-Za-z0-9_.:-]*$/.test(value.trim())) fail("only local #id href is allowed");
		return;
	}
	if (lower === "style") {
		if (/@import|expression\s*\(|javascript:|vbscript:|-moz-binding|behavior\s*:/i.test(value)) {
			fail("unsafe inline style");
		}
		if (/url\s*\(/i.test(value)) fail("url() is not allowed in style attributes");
		return;
	}
	if (/javascript:|vbscript:|data:/i.test(value)) fail("active or data URL in attribute");
	const urlRe = /url\s*\(([^)]*)\)/gi;
	let m;
	while ((m = urlRe.exec(value)) !== null) {
		const target = (m[1] ?? "").trim().replace(/^["']|["']$/g, "");
		if (!/^#[A-Za-z_][A-Za-z0-9_.:-]*$/.test(target)) fail("external url() reference");
	}
	if (/(?:https?:\/\/|file:\/\/|\/\/[a-z0-9.-]+\.[a-z]{2,})/i.test(value.replace(urlRe, ""))) {
		fail("external URL in attribute");
	}
}

function parseNumeric(value) {
	if (typeof value !== "string") return null;
	const m = /^([+-]?(?:\d+\.?\d*|\.\d+))(?:px)?$/i.exec(value.trim());
	if (!m) return null;
	const n = Number(m[1]);
	return Number.isFinite(n) ? n : null;
}

function checkSvg(text, label) {
	const bytes = Buffer.byteLength(text, "utf8");
	if (bytes > MAX_STATE_BYTES) fail(`${label}: SVG exceeds ${MAX_STATE_BYTES} bytes`);
	if (!/<svg[\s>]/i.test(text)) fail(`${label}: missing <svg> root`);
	if (/<!DOCTYPE|<!ENTITY|<!\[CDATA\[/i.test(text)) fail(`${label}: DOCTYPE/ENTITY/CDATA is not allowed`);
	if (!text.replace(/^\uFEFF/, "").trimStart().startsWith("<?xml") && /<\?/.test(text)) {
		fail(`${label}: processing instructions are not allowed`);
	}
	const cleaned = text.replace(/<!--[\s\S]*?-->/g, "");
	// Require every & to be a known XML entity/numeric reference.
	for (let i = 0; i < cleaned.length; i++) {
		if (cleaned[i] !== "&") continue;
		const end = cleaned.indexOf(";", i + 1);
		if (end < 0) fail(`${label}: unterminated entity`);
		const entity = cleaned.slice(i + 1, end);
		if (!/^(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-f]+)$/i.test(entity)) {
			fail(`${label}: unknown entity &${entity};`);
		}
		i = end;
	}
	const tagRe = /<\/?([A-Za-z_][A-Za-z0-9_.:-]*)([^>]*?)(\/?)>/g;
	const stack = [];
	let rootAttrs = null;
	let elements = 0;
	let pathCommands = 0;
	let lastIndex = 0;
	let match;
	while ((match = tagRe.exec(cleaned)) !== null) {
		const between = cleaned.slice(lastIndex, match.index);
		if (between.includes("<")) fail(`${label}: malformed markup`);
		lastIndex = tagRe.lastIndex;
		const full = match[0];
		const tag = match[1];
		const rawAttrs = match[2] ?? "";
		const selfClosing = match[3] === "/" || /\/\s*$/.test(rawAttrs);
		const lower = tag.toLowerCase();
		if (tag.includes(":")) fail(`${label}: prefixed element <${tag}> is not allowed`);
		const closing = full.startsWith("</");
		if (closing) {
			if (rawAttrs.trim() !== "") fail(`${label}: malformed closing tag </${tag}>`);
			const open = stack.pop();
			if (open !== tag) fail(`${label}: mismatched closing tag </${tag}>`);
			continue;
		}
		if (FORBIDDEN_TAGS.has(lower) || !ALLOWED_TAGS.has(lower)) {
			fail(`${label}: element <${tag}> is not allowed`);
		}
		elements++;
		if (elements > MAX_ELEMENTS) fail(`${label}: more than ${MAX_ELEMENTS} elements`);
		const attrs = parseAttrs(rawAttrs.replace(/\/\s*$/, ""));
		for (const attr of attrs) {
			if (/^on/i.test(attr.name)) fail(`${label}: event handler attribute ${attr.name}`);
			if (ALLOWED_ATTRS.has(attr.lower)) checkAttrSecurity(attr.name, attr.lower, attr.value);
			if (attr.lower === "d") {
				pathCommands += (attr.value.match(/[a-zA-Z]/g) ?? []).length;
				if (pathCommands > MAX_PATH_COMMANDS) fail(`${label}: too many path commands`);
			}
			if (attr.name.includes("<")) fail(`${label}: '<' in attribute`);
		}
		if (stack.length === 0) {
			if (rootAttrs !== null) fail(`${label}: multiple root elements`);
			if (lower !== "svg") fail(`${label}: root element must be <svg>`);
			rootAttrs = attrs;
		}
		if (!selfClosing) stack.push(tag);
	}
	if (rootAttrs === null) fail(`${label}: no <svg> element`);
	if (stack.length > 0) fail(`${label}: unclosed element <${stack[stack.length - 1]}>`);
	if (cleaned.slice(lastIndex).includes("<")) fail(`${label}: trailing markup`);
	const get = lower => rootAttrs.find(attr => attr.lower === lower)?.value;
	const rawW = parseNumeric(get("width"));
	const rawH = parseNumeric(get("height"));
	const vb = (get("viewbox") ?? "")
		.trim()
		.split(/[\s,]+/)
		.map(Number);
	const vbOk = vb.length === 4 && vb.every(Number.isFinite) && vb[2] > 0 && vb[3] > 0;
	for (const [n, name] of [
		[rawW, "width"],
		[rawH, "height"],
	]) {
		if (n !== null && (n <= 0 || n > MAX_DIMENSION)) fail(`${label}: ${name} must be 1..${MAX_DIMENSION}`);
	}
	if (vbOk && (vb[2] > MAX_DIMENSION || vb[3] > MAX_DIMENSION)) {
		fail(`${label}: viewBox must be 1..${MAX_DIMENSION}`);
	}
	const width = rawW ?? (vbOk ? vb[2] : null);
	const height = rawH ?? (vbOk ? vb[3] : null);
	if (width === null || height === null || width <= 0 || height <= 0) {
		fail(`${label}: SVG must declare width/height or a valid viewBox`);
	}
	return { width, height, bytes };
}

function safeStatePath(dir, relative) {
	if (typeof relative !== "string" || relative === "") return null;
	if (relative.includes("\\") || relative.startsWith("/") || path.isAbsolute(relative)) return null;
	if (/^[A-Za-z]:/.test(relative)) return null;
	const segments = relative.split("/");
	if (segments.some(s => s === "" || s === "." || s === "..")) return null;
	const root = path.resolve(dir);
	const abs = path.resolve(root, relative);
	if (abs !== root && !abs.startsWith(root + path.sep)) return null;
	return abs;
}

function validateDesign(dir, manifest) {
	if (typeof manifest !== "object" || manifest === null || Array.isArray(manifest)) fail("pet.json must be an object");
	if (manifest.format !== "svgset") fail('pet.json format must be "svgset"');
	if (!isSafeSlug(manifest.id)) fail("invalid id/slug (lowercase letters, digits, _ or -, max 64, no Windows reserved names)");
	const base = path.basename(dir);
	if (manifest.id !== base) fail(`pet.json id "${manifest.id}" must match directory name "${base}"`);
	const name = typeof manifest.name === "string" ? manifest.name.trim() : "";
	if (!name || name.length > 80) fail("name must be 1..80 characters");
	if (manifest.description !== undefined && (typeof manifest.description !== "string" || manifest.description.length > 300)) {
		fail("description must be a string of at most 300 characters");
	}
	if (typeof manifest.states !== "object" || manifest.states === null || Array.isArray(manifest.states)) {
		fail("states must be an object");
	}
	if (typeof manifest.states.idle !== "string") fail("states.idle is required");
	const widthOpt = manifest.width;
	const heightOpt = manifest.height;
	for (const [v, key] of [
		[widthOpt, "width"],
		[heightOpt, "height"],
	]) {
		if (v !== undefined && (typeof v !== "number" || !Number.isFinite(v) || v <= 0 || v > MAX_DIMENSION)) {
			fail(`${key} must be a number in 1..${MAX_DIMENSION}`);
		}
	}
	const checkedStates = {};
	let totalBytes = 0;
	let idleDims = null;
	for (const state of STATES) {
		const rel = manifest.states[state];
		if (rel === undefined) continue;
		if (typeof rel !== "string") fail(`states.${state} must be a relative file path`);
		const abs = safeStatePath(dir, rel.trim());
		if (!abs) fail(`states.${state}: unsafe relative path "${rel}"`);
		let stat;
		try {
			stat = fs.lstatSync(abs);
		} catch {
			fail(`states.${state}: missing file ${rel}`);
		}
		if (stat.isSymbolicLink()) fail(`states.${state}: symlinks are not allowed`);
		if (!stat.isFile()) fail(`states.${state}: not a regular file`);
		if (stat.size > MAX_STATE_BYTES) fail(`states.${state}: exceeds ${MAX_STATE_BYTES} bytes`);
		totalBytes += stat.size;
		if (totalBytes > MAX_PACKAGE_BYTES) fail(`package exceeds ${MAX_PACKAGE_BYTES} raw bytes`);
		const res = checkSvg(fs.readFileSync(abs, "utf8"), `states.${state}`);
		if (state === "idle") idleDims = res;
		checkedStates[state] = rel.trim();
	}
	if (!checkedStates.idle) fail("states.idle is required");
	const width = widthOpt ?? Math.trunc(idleDims.width);
	const height = heightOpt ?? Math.trunc(idleDims.height);
	if (width < 1 || width > MAX_DIMENSION || height < 1 || height > MAX_DIMENSION) {
		fail(`dimensions must be 1..${MAX_DIMENSION}`);
	}
	return { states: checkedStates, width, height, name, description: manifest.description };
}

function parseArgs(argv) {
	const args = { flags: {}, positional: [] };
	for (let i = 0; i < argv.length; i++) {
		const token = argv[i];
		if (token.startsWith("--")) {
			const key = token.slice(2);
			if (key === "check" || key === "help") {
				args.flags[key] = true;
				continue;
			}
			const value = argv[i + 1];
			if (value === undefined) fail(`missing value for --${key}`);
			args.flags[key] = value;
			i++;
		} else {
			args.positional.push(token);
		}
	}
	return args;
}

function main() {
	let args;
	try {
		args = parseArgs(process.argv.slice(2));
	} catch (err) {
		console.error(String(err.message ?? err));
		process.exit(1);
	}
	if (args.flags.help || args.positional.length !== 1) {
		console.log(
			'Usage: node pack-companion-design.mjs <design-dir> [--id slug] [--name "Name"] [--description "..."] [--width N] [--height N] [--check]',
		);
		process.exit(args.flags.help ? 0 : 1);
	}
	const dir = path.resolve(args.positional[0]);
	try {
		const stat = fs.lstatSync(dir);
		if (stat.isSymbolicLink()) fail("design directory must not be a symlink");
		if (!stat.isDirectory()) fail("design path must be a directory");
		const manifestPath = path.join(dir, "pet.json");
		const existingRaw = fs.existsSync(manifestPath) ? fs.readFileSync(manifestPath, "utf8") : null;
		let existing = null;
		if (existingRaw !== null) {
			try {
				existing = JSON.parse(existingRaw);
			} catch {
				fail("existing pet.json is not valid JSON");
			}
		}
		if (args.flags.check) {
			if (!existing) fail("pet.json not found");
			const checked = validateDesign(dir, existing);
			console.log(
				JSON.stringify(
					{ ok: true, checked: true, dir, id: existing.id, name: checked.name, width: checked.width, height: checked.height, states: checked.states },
					null,
					2,
				),
			);
			return;
		}
		const id = String(args.flags.id ?? existing?.id ?? path.basename(dir));
		if (!isSafeSlug(id)) fail("invalid --id/slug (lowercase letters, digits, _ or -, max 64, no Windows reserved names)");
		if (id !== path.basename(dir)) fail(`--id "${id}" must match the directory name "${path.basename(dir)}"`);
		const name = String(args.flags.name ?? existing?.name ?? id).trim();
		const description = args.flags.description ?? existing?.description;
		const states = {};
		const existingStates =
			existing && typeof existing.states === "object" && existing.states !== null ? existing.states : {};
		for (const state of STATES) {
			const rel = typeof existingStates[state] === "string" ? existingStates[state] : `${state}.svg`;
			const abs = safeStatePath(dir, rel);
			if (!abs || !fs.existsSync(abs)) continue;
			states[state] = rel;
		}
		if (!states.idle) fail("idle.svg is required (or states.idle in pet.json)");
		const widthArg = args.flags.width !== undefined ? Number(args.flags.width) : existing?.width;
		const heightArg = args.flags.height !== undefined ? Number(args.flags.height) : existing?.height;
		const candidate = {
			schemaVersion: 1,
			id,
			name,
			...(typeof description === "string" && description.trim() !== "" ? { description: description.trim() } : {}),
			format: "svgset",
			...(widthArg !== undefined ? { width: widthArg } : {}),
			...(heightArg !== undefined ? { height: heightArg } : {}),
			states,
		};
		const checked = validateDesign(dir, candidate);
		const manifest = {
			schemaVersion: 1,
			id,
			name: checked.name,
			...(checked.description !== undefined ? { description: checked.description } : {}),
			format: "svgset",
			width: checked.width,
			height: checked.height,
			states: checked.states,
		};
		fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
		console.log(
			JSON.stringify({ ok: true, dir, manifestPath, id, name: manifest.name, width: manifest.width, height: manifest.height, states: Object.keys(manifest.states) }, null, 2),
		);
	} catch (err) {
		console.error(`companion-design: ${err.message ?? err}`);
		process.exit(1);
	}
}

main();
