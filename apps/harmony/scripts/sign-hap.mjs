#!/usr/bin/env node
/**
 * Sign the built HAP for a local HarmonyOS emulator or a connected device.
 *
 * Two paths, tried in order, neither depending on this script having a network
 * login:
 *
 * 1. **Reuse this machine's DevEco signing material.** `~/.ohos/config` holds
 *    what `devecocli signature generate` (or DevEco Studio) produced the first
 *    time this project was signed: a developer profile (`.p7b`) whose
 *    `bundle-name` is this app's and whose `device-ids` name the target device,
 *    plus its `.p12`/`.cer`. That is the only combination a device will accept,
 *    because the app's signing key must be the one Huawei certified.
 *
 * 2. **The SDK's OpenHarmony demo material**, for a bundle and device the demo
 *    profile can be retargeted at. This proves the build is signable without an
 *    account but is not accepted by a Huawei-signed device.
 *
 * The `.p12` password is not stored in plaintext anywhere; DevEco keeps it in
 * its encrypted credential store. Set `HARMONY_STORE_PASSWORD` (and
 * `HARMONY_KEY_PASSWORD` if it differs) to supply it, and this script does the
 * rest.
 *
 * Usage:
 *   node scripts/sign-hap.mjs --device 127.0.0.1:5557 [--product default]
 *
 * Prints the signed HAP's absolute path on its own last line.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const harmonyRoot = fileURLToPath(new URL("..", import.meta.url));
const args = process.argv.slice(2);
const flag = (name, fallback) => {
	const index = args.indexOf(name);
	return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};

const product = flag("--product", "default");
const device = flag("--device", "");

function toolchainRoot() {
	const fromEnv = process.env.DEVECO_CLI_CLT_PATH ?? process.env.DEVECO_CLI_STUDIO_PATH;
	if (fromEnv) return fromEnv;
	try {
		const text = readFileSync(join(harmonyRoot, "local.properties"), "utf8");
		const match = /^\s*devecocli\.(?:clt|studio)\.path\s*=\s*(.+?)\s*$/m.exec(text);
		if (match?.[1]) return match[1].replace(/\\\\/g, "\\");
	} catch {
		// no local.properties — fall through
	}
	return join("C:", "Program Files", "Huawei", "DevEco Studio");
}

const root = toolchainRoot();
const toolchains = join(root, "sdk", "default", "openharmony", "toolchains");
const libDir = join(toolchains, "lib");
const signer = join(libDir, "hap-sign-tool.jar");

if (!existsSync(signer)) {
	console.error(`sign-hap: hap-sign-tool.jar not found under ${libDir}`);
	console.error("  set DEVECO_CLI_CLT_PATH, or devecocli.clt.path in local.properties");
	process.exit(2);
}

const java = signArgs =>
	execFileSync("java", ["-jar", signer, ...signArgs], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

function bundleName() {
	const text = readFileSync(join(harmonyRoot, "AppScope", "app.json5"), "utf8");
	const match = /"bundleName"\s*:\s*"([^"]+)"/.exec(text);
	if (!match) throw new Error("sign-hap: no bundleName in AppScope/app.json5");
	return match[1];
}

function deviceUdid() {
	if (!device) throw new Error("sign-hap: --device <serial> is required");
	const hdc = join(toolchains, "hdc.exe");
	const out = execFileSync(hdc, ["-t", device, "shell", "bm", "get", "--udid"], { encoding: "utf8" });
	const udid = out
		.split("\n")
		.map(line => line.trim())
		.find(line => /^[0-9A-Fa-f]{32,}$/.test(line));
	if (!udid) throw new Error(`sign-hap: could not read a UDID from ${device}:\n${out}`);
	return udid;
}

const unsignedHap = join(harmonyRoot, "entry", "build", product, "outputs", product, `entry-${product}-unsigned.hap`);
if (!existsSync(unsignedHap)) {
	console.error(`sign-hap: ${unsignedHap} is missing — run \`bun run build:hap\` first`);
	process.exit(2);
}

const outDir = join(harmonyRoot, ".cache", "sign");
mkdirSync(outDir, { recursive: true });
const signedHap = join(harmonyRoot, "entry", "build", product, "outputs", product, `entry-${product}-signed.hap`);

const name = bundleName();
const udid = deviceUdid();

/** PEM chain out of a keystore alias, in the order `sign-app` wants (leaf → root). */
function exportChain(keystore, password, alias, outFile) {
	const text = execFileSync(
		"keytool",
		["-list", "-rfc", "-alias", alias, "-keystore", keystore, "-storepass", password],
		{ encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
	);
	const blocks = text.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g) ?? [];
	if (blocks.length === 0) throw new Error(`sign-hap: alias "${alias}" has no certificate`);
	writeFileSync(outFile, `${blocks.join("\n")}\n`);
	return blocks.length;
}

/** Read a profile's own JSON without verifying it (it is our own input). */
function verifiedProfile(p7b) {
	const raw = join(outDir, "verify.json");
	java(["verify-profile", "-inFile", p7b, "-outFile", raw]);
	return JSON.parse(readFileSync(raw, "utf8")).content;
}

// ── Path 1: this machine's own DevEco material ─────────────────────────────
const ohosConfig = join(homedir(), ".ohos", "config");
let used = "";
const storePassword = process.env.HARMONY_STORE_PASSWORD;
if (storePassword && existsSync(ohosConfig)) {
	const files = readdirSync(ohosConfig);
	const p12 = files.find(file => file.endsWith(".p12"));
	const p7b = files.find(file => file.endsWith(".p7b"));
	if (p12 && p7b) {
		const profilePath = join(ohosConfig, p7b);
		const content = verifiedProfile(profilePath);
		const matchesBundle = content["bundle-info"]?.["bundle-name"] === name;
		const matchesDevice = (content["debug-info"]?.["device-ids"] ?? []).includes(udid);
		if (matchesBundle && matchesDevice) {
			const keystore = join(ohosConfig, p12);
			// The signing certificate lives inside the profile; its chain comes
			// from the keystore entry with the same developer.
			const devCert = content["bundle-info"]["development-certificate"];
			const certFile = join(outDir, "device-app.cer");
			writeFileSync(certFile, devCert);
			const alias = process.env.HARMONY_KEY_ALIAS ?? "debugKey";
			const chainFile = join(outDir, "device-chain.cer");
			const depth = exportChain(keystore, storePassword, alias, chainFile);
			java([
				"sign-app",
				"-mode",
				"localSign",
				"-keyAlias",
				alias,
				"-keyPwd",
				process.env.HARMONY_KEY_PASSWORD ?? storePassword,
				"-appCertFile",
				depth > 1 ? chainFile : certFile,
				"-profileFile",
				profilePath,
				"-inFile",
				unsignedHap,
				"-signAlg",
				"SHA256withECDSA",
				"-keystoreFile",
				keystore,
				"-keystorePwd",
				storePassword,
				"-outFile",
				signedHap,
			]);
			used = `this machine's DevEco profile (${p7b})`;
		}
	}
}

// ── No usable material: say what is missing, and why the SDK's own is not it
//
// The SDK ships `OpenHarmony.p12`, an unsigned debug profile template and
// `hap-sign-tool`, which looks like enough for an account-free signature. It is
// not: the key alias `openharmony application release` holds a SELF-SIGNED
// certificate (owner equals issuer), so there is no chain to verify and
// `sign-app` rejects it with "verify certificate chain failed". Only a
// certificate Huawei issued to this developer chains to a root a device trusts.
if (!used) {
	console.error(`sign-hap: no usable signing material for ${name}`);
	console.error("");
	console.error("  A device only installs a HAP signed with the certificate issued to");
	console.error("  this developer. That material already exists on this machine:");
	console.error(`    ${join(homedir(), ".ohos", "config")}/*.p12 + *.p7b`);
	console.error("  Its password lives in DevEco's encrypted credential store, not in the");
	console.error("  repository, so pass it in:");
	console.error("");
	console.error("    HARMONY_STORE_PASSWORD=… bun run sign:hap -- --device <serial>");
	console.error("");
	console.error("  The SDK's OpenHarmony.p12 cannot stand in: its app key is self-signed,");
	console.error("  so sign-app has no chain to verify. Generating fresh material needs");
	console.error("  `devecocli auth login` with a Huawei developer account.");
	process.exit(2);
}

console.log(`sign-hap: signed ${name} for ${device} (udid ${udid.slice(0, 12)}…) via ${used}`);
console.log(resolve(signedHap));
