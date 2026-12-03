#!/usr/bin/env node
/**
 * Build, sign and install the app on a HarmonyOS device, without ever leaving
 * signing credentials in a tracked file.
 *
 * Why this exists. `devecocli signature generate` writes the generated
 * `.p12`/`.p7b` paths AND their passwords into `apps/harmony/build-profile.json5`
 * — a file this repository tracks. Building therefore required editing a tracked
 * file to contain secrets, and one `git add -A` would have published a developer
 * signing key. The rest of the project already treats per-machine material as
 * untracked (`local.properties`, `~/.ohos/config`), so the fix is the same shape:
 * keep the credential-bearing profile outside the tree and mount it only for the
 * length of a build.
 *
 * Usage:
 *   1. `devecocli auth login`                                   (once)
 *   2. `devecocli signature generate --type debug`              (once)
 *   3. `cp apps/harmony/build-profile.json5 .tmp/harmony-signing.json5`
 *      then `git checkout apps/harmony/build-profile.json5`      (once)
 *   4. `node scripts/deploy-harmony.mjs --device 127.0.0.1:5557` (every time)
 *
 * Step 3 is the one-time capture: `signature generate` has to write somewhere,
 * and the tracked file is the only place it knows. Copying that result to
 * `.tmp/` and restoring the tracked file is what turns a one-time accident into
 * a repeatable path.
 *
 * The script restores the tracked file in a `finally`, so a failed build leaves
 * the tree exactly as it found it.
 */
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const harmonyRoot = fileURLToPath(new URL("..", import.meta.url));
const repoRoot = resolve(harmonyRoot, "../..");
const profile = join(harmonyRoot, "build-profile.json5");
/** The credential-bearing copy, kept out of the tree (`.tmp/` is ignored). */
const stashed = join(repoRoot, ".tmp", "harmony-signing.json5");

const args = process.argv.slice(2);
const flag = (name, fallback) => {
	const index = args.indexOf(name);
	return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};
const device = flag("--device", "127.0.0.1:5557");
const buildMode = flag("--build-mode", "debug");
const hdc = join(
	process.env.DEVECO_CLI_CLT_PATH ?? join(process.env.USERPROFILE ?? "", "deveco-clt", "command-line-tools"),
	"sdk",
	"default",
	"openharmony",
	"toolchains",
	process.platform === "win32" ? "hdc.exe" : "hdc",
);

if (!existsSync(stashed)) {
	console.error(`deploy-harmony: no signing profile at ${stashed}`);
	console.error("");
	console.error("  Run once, with a logged-in Huawei developer account:");
	console.error("    devecocli auth login");
	console.error("    cd apps/harmony && devecocli signature generate --type debug");
	console.error("  Then stash what it wrote and restore the tracked file:");
	console.error("    cp build-profile.json5 ../../.tmp/harmony-signing.json5");
	console.error("    git checkout build-profile.json5");
	process.exit(2);
}

/** A copy of the tracked file, so it can be put back byte-for-byte. */
const original = readFileSync(profile, "utf8");
let exitCode = 0;

try {
	// Mount the credentials for the length of this build only.
	copyFileSync(stashed, profile);

	// The Web bundle first: `devecocli build` only packages what is already in
	// `rawfile/`, so a CSS or TS change that is not rebuilt and copied here is
	// silently absent from the HAP — the build "succeeds" against stale assets.
	console.log("deploy-harmony: rebuilding the web bundle");
	execFileSync("bun", ["run", "build"], { cwd: join(repoRoot, "packages", "client-core"), stdio: "inherit", shell: process.platform === "win32" });
	execFileSync("node", ["scripts/copy-web-assets.js"], { cwd: harmonyRoot, stdio: "inherit" });

	console.log("deploy-harmony: building");
	execFileSync("devecocli", ["build", "--build-mode", buildMode], {
		cwd: harmonyRoot,
		stdio: "inherit",
		shell: process.platform === "win32",
	});

	const signed = join(harmonyRoot, "entry", "build", "default", "outputs", "default", `entry-default-signed.hap`);
	if (!existsSync(signed)) throw new Error(`no signed HAP at ${signed}`);

	// `hdc` reports success on stdout; a non-zero exit is the only failure signal
	// it gives, so the message is printed rather than parsed.
	console.log("deploy-harmony: installing");
	const out = execFileSync(hdc, ["-t", device, "install", signed], { encoding: "utf8" });
	console.log(out.trim());

	console.log("deploy-harmony: launching");
	execFileSync(hdc, ["-t", device, "shell", "aa", "force-stop", "com.musepi.mobile"], { stdio: "ignore" });
	execFileSync(hdc, ["-t", device, "shell", "aa", "start", "-a", "EntryAbility", "-b", "com.musepi.mobile"], {
		stdio: "inherit",
	});
} catch (error) {
	console.error(`deploy-harmony: ${error instanceof Error ? error.message : String(error)}`);
	exitCode = 1;
} finally {
	// Always put the tracked file back: a tree that contains a signing password
	// after a failed build is worse than a failed build.
	writeFileSync(profile, original);
	console.log("deploy-harmony: tracked build-profile.json5 restored (no credentials in the tree)");
}

process.exit(exitCode);
