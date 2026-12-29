import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

const repoRoot = path.join(import.meta.dir, "..");
const tempDirs: string[] = [];

afterEach(async () => {
	await Promise.all(tempDirs.splice(0).map(dir => fs.rm(dir, { recursive: true, force: true })));
});

async function run(
	command: string[],
	env: NodeJS.ProcessEnv,
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
	const proc = Bun.spawn(command, {
		cwd: repoRoot,
		env,
		stdout: "pipe",
		stderr: "pipe",
	});
	const [exitCode, stdout, stderr] = await Promise.all([
		proc.exited,
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
	]);
	return { exitCode, stdout, stderr };
}

async function writeExecutable(directory: string, name: string, content: string): Promise<void> {
	const file = path.join(directory, name);
	await Bun.write(file, content);
	await fs.chmod(file, 0o755);
}

const releaseList = `[
  {
    "tag_name": "v0.7.8-beta.1",
    "prerelease": true,
    "assets": [
      { "name": "musepi-linux-x64" },
      { "name": "SHA256SUMS.txt" }
    ]
  },
  {
    "tag_name": "v0.7.7",
    "prerelease": false,
    "author": { "login": "MuseLinn", "name": "Muse Linn" },
    "assets": [
      { "name": "MusePi-0.7.7-x86_64.AppImage" },
      { "name": "MusePi-0.7.7-amd64.deb" }
    ]
  },
  {
    "tag_name": "v0.7.5",
    "prerelease": false,
    "assets": [
      { "name": "musepi-linux-x64" },
      { "name": "SHA256SUMS.txt" },
      { "name": "MusePi-0.7.5-amd64.deb" }
    ]
  },
  {
    "tag_name": "v0.7.4",
    "prerelease": false,
    "assets": [
      { "name": "musepi-linux-x64" },
      { "name": "SHA256SUMS.txt" }
    ]
  }
]
`;

const latestMissing = `{
  "tag_name": "v0.7.7",
  "prerelease": false,
  "assets": [
    { "name": "MusePi-0.7.7-x86_64.AppImage" },
    { "name": "MusePi-0.7.7-amd64.deb" }
  ]
}
`;

const latestHasBinary = `{
  "tag_name": "v0.7.7",
  "prerelease": false,
  "assets": [
    { "name": "musepi-linux-x64" },
    { "name": "MusePi-0.7.7-amd64.deb" }
  ]
}
`;

const betaRelease = `{
  "tag_name": "channel-beta",
  "prerelease": true,
  "assets": [
    { "name": "musepi-linux-x64" },
    { "name": "SHA256SUMS.txt" }
  ]
}
`;

const BETA_BINARY = "#!/bin/sh\necho 0.8.2-beta.1\n";
const BETA_BINARY_SHA256 = createHash("sha256").update(BETA_BINARY).digest("hex");

async function fakeBin(mode: {
	asset?: "fail" | "ok";
	sums?: "fail" | "ok" | "empty";
	api?: "ok" | "down";
	latest?: string;
}): Promise<{ binDir: string; home: string }> {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "musepi-install-sh-"));
	tempDirs.push(dir);
	const binDir = path.join(dir, "bin");
	await fs.mkdir(binDir);
	await writeExecutable(binDir, "uname", '#!/bin/sh\n[ "$1" = "-s" ] && echo Linux || echo x86_64\n');
	await writeExecutable(binDir, "ldd", "#!/bin/sh\necho 'ldd (Ubuntu GLIBC 2.35) 2.35'\n");
	await writeExecutable(
		binDir,
		"curl",
		`#!/bin/sh
outfile=""
url=""
while [ $# -gt 0 ]; do
  case "$1" in
    -o) outfile="$2"; shift 2 ;;
    -H|--max-time|--retry) shift 2 ;;
    -*) shift ;;
    *) url="$1"; shift ;;
  esac
done
fail() {
  echo "curl: (22) The requested URL returned error: 404" >&2
  exit 22
}
case "$url" in
  *api.github.com*)
    [ "$MUSEPI_API" = "down" ] && fail
    case "$url" in
      */releases/tags/*) printf '%s\\n' "$MUSEPI_LATEST_JSON" ;;
      */releases/latest*) printf '%s\\n' "$MUSEPI_LATEST_JSON" ;;
      *per_page=*) printf '%s\\n' "$MUSEPI_LIST_JSON" ;;
      *) echo "unexpected api url: $url" >&2; exit 99 ;;
    esac
    ;;
  *SHA256SUMS.txt*)
    [ "$MUSEPI_SUMS" = "fail" ] && fail
    [ -n "$outfile" ] || exit 0
    if [ "$MUSEPI_SUMS" = "empty" ]; then
      printf 'abcdef  musepi-linux-arm64\\n' > "$outfile"
    elif [ "$MUSEPI_BETA_BINARY" = "1" ]; then
      printf '%s  musepi-linux-x64\\n' "$MUSEPI_BETA_SHA256" > "$outfile"
    else
      printf 'abc  musepi-linux-x64\\n' > "$outfile"
    fi
    ;;
  *musepi-linux-x64*)
    [ "$MUSEPI_ASSET" = "fail" ] && fail
    [ -n "$MUSEPI_CAPTURE_URLS" ] && printf '%s\\n' "$url" >> "$MUSEPI_CAPTURE_URLS"
    if [ "$MUSEPI_BETA_BINARY" = "1" ]; then
      [ -n "$outfile" ] && printf '#!/bin/sh\\necho 0.8.2-beta.1\\n' > "$outfile"
    else
      [ -n "$outfile" ] && printf '#!/bin/sh\\necho 1.0.0\\n' > "$outfile"
    fi
    ;;
  *)
    echo "unexpected curl url: $url" >&2
    exit 99
    ;;
esac
`,
	);
	return { binDir, home: dir };
}

function envFor(bin: { binDir: string; home: string }, extra: Record<string, string>): NodeJS.ProcessEnv {
	return {
		...process.env,
		PATH: `${bin.binDir}:${process.env.PATH ?? ""}`,
		HOME: bin.home,
		BUN_INSTALL: path.join(bin.home, "bun"),
		PI_BIN_DIR: path.join(bin.home, "install"),
		MUSEPI_LIST_JSON: releaseList,
		...extra,
	};
}

async function writeFakeBun(binDir: string): Promise<void> {
	await writeExecutable(
		binDir,
		"bun",
		`#!/bin/sh
case "$1" in
  --version)
    printf '%s\\n' "\${MUSEPI_BUN_VERSION:-1.5.0}"
    ;;
  -e)
    printf 'x64'
    ;;
  pm)
    printf '%s/bin\\n' "$BUN_INSTALL"
    ;;
  install)
    [ -n "$MUSEPI_CAPTURE_BUN_ARGS" ] && printf '%s\\n' "$*" >> "$MUSEPI_CAPTURE_BUN_ARGS"
    if [ "$MUSEPI_BUN_FAIL" = "1" ]; then
      echo "simulated bun install failure" >&2
      exit 1
    fi
    mkdir -p "$BUN_INSTALL/bin"
    printf '#!/bin/sh\\necho musepi/0.9.0\\n' > "$BUN_INSTALL/bin/musepi"
    chmod 755 "$BUN_INSTALL/bin/musepi"
    ;;
  upgrade)
    exit 1
    ;;
  *)
    echo "unexpected bun args: $*" >&2
    exit 99
    ;;
esac
`,
	);
}

describe("install.sh missing TUI assets", () => {
	test("names the latest release and a release that still has the terminal binary", async () => {
		const bin = await fakeBin({});
		const result = await run(
			["sh", "scripts/install.sh", "--binary"],
			envFor(bin, {
				MUSEPI_ASSET: "fail",
				MUSEPI_API: "ok",
				MUSEPI_LATEST_JSON: latestMissing,
			}),
		);

		expect(result.exitCode, result.stderr).toBe(1);
		expect(result.stderr).toContain("GitHub release v0.7.7 does not include musepi-linux-x64");
		expect(result.stderr.match(/sh install\.sh --ref v0\.7\.5/g)).toEqual(["sh install.sh --ref v0.7.5"]);
		expect(result.stderr).not.toContain("v0.7.8-beta.1");
		expect(result.stderr).not.toContain("v0.7.4");
		expect(result.stderr).toContain("sh install.sh --source");
		expect(result.stdout).not.toContain("Installed musepi");
	});

	test("uses the requested tag when --ref names a release without the terminal binary", async () => {
		const bin = await fakeBin({});
		const result = await run(
			["sh", "scripts/install.sh", "--binary", "--ref", "v0.7.7"],
			envFor(bin, {
				MUSEPI_ASSET: "fail",
				MUSEPI_API: "ok",
				MUSEPI_LATEST_JSON: latestMissing,
			}),
		);

		expect(result.exitCode, result.stderr).toBe(1);
		expect(result.stderr).toContain("GitHub release v0.7.7 does not include musepi-linux-x64");
		expect(result.stderr).toContain("--ref v0.7.5");
	});

	test("says the checksum file is missing and still points at a complete release", async () => {
		const bin = await fakeBin({});
		const result = await run(
			["sh", "scripts/install.sh", "--binary"],
			envFor(bin, {
				MUSEPI_ASSET: "ok",
				MUSEPI_SUMS: "fail",
				MUSEPI_API: "ok",
				MUSEPI_LATEST_JSON: latestHasBinary,
			}),
		);

		expect(result.exitCode, result.stderr).toBe(1);
		expect(result.stderr).toContain("GitHub release v0.7.7 does not include SHA256SUMS.txt");
		expect(result.stderr).toContain("--ref v0.7.5");
		expect(result.stdout).not.toContain("Installed musepi");
	});

	test("does not call a published file missing when the download itself failed", async () => {
		const bin = await fakeBin({});
		const result = await run(
			["sh", "scripts/install.sh", "--binary"],
			envFor(bin, {
				MUSEPI_ASSET: "fail",
				MUSEPI_API: "ok",
				MUSEPI_LATEST_JSON: latestHasBinary,
			}),
		);

		expect(result.exitCode, result.stderr).toBe(1);
		expect(result.stderr).toContain("The release lists musepi-linux-x64");
		expect(result.stderr).toContain("Retry the installer");
		expect(result.stderr).not.toContain("does not include");
		expect(result.stderr).not.toContain("--ref v0.7.5");
	});

	test("still explains the failure when the release API is unreachable", async () => {
		const bin = await fakeBin({});
		const result = await run(
			["sh", "scripts/install.sh", "--binary"],
			envFor(bin, {
				MUSEPI_ASSET: "fail",
				MUSEPI_API: "down",
				MUSEPI_LATEST_JSON: "",
			}),
		);

		expect(result.exitCode, result.stderr).toBe(1);
		expect(result.stderr).toContain("failed to download musepi-linux-x64");
		expect(result.stderr).toContain("curl: (22)");
		expect(result.stderr).toContain("release API did not answer");
		expect(result.stderr).toContain("sh install.sh --source");
		expect(result.stderr).not.toContain("does not include");
		expect(result.stderr).not.toContain("No recent GitHub release");
	});

	test("a checksum list without this binary points at a release that has one", async () => {
		const bin = await fakeBin({});
		const result = await run(
			["sh", "scripts/install.sh", "--binary"],
			envFor(bin, {
				MUSEPI_ASSET: "ok",
				MUSEPI_SUMS: "empty",
				MUSEPI_API: "ok",
				MUSEPI_LATEST_JSON: latestHasBinary,
			}),
		);

		expect(result.exitCode, result.stderr).toBe(1);
		expect(result.stderr).toContain("SHA256SUMS.txt has no entry for musepi-linux-x64");
		expect(result.stderr).toContain("no usable SHA256SUMS.txt entry for musepi-linux-x64");
		expect(result.stderr).toContain("--ref v0.7.5");
	});
});

describe("install.sh --beta", () => {
	test("installs from the channel-beta bucket, never the stable latest feed", async () => {
		const bin = await fakeBin({});
		const capture = path.join(bin.home, "urls.txt");
		const result = await run(
			["sh", "scripts/install.sh", "--beta"],
			envFor(bin, {
				MUSEPI_API: "ok",
				MUSEPI_LATEST_JSON: betaRelease,
				MUSEPI_BETA_BINARY: "1",
				MUSEPI_BETA_SHA256: BETA_BINARY_SHA256,
				MUSEPI_CAPTURE_URLS: capture,
			}),
		);

		expect(result.exitCode, result.stderr).toBe(0);
		expect(result.stdout).toContain("Installed musepi 0.8.2-beta.1");
		const urls = await fs.readFile(capture, "utf8");
		expect(urls).toContain("https://github.com/MuseLinn/MusePi/releases/download/channel-beta/musepi-linux-x64");
		expect(urls).not.toContain("releases/latest/download");
	});

	test("rejects --beta combined with --ref or --source", async () => {
		const bin = await fakeBin({});
		const withRef = await run(
			["sh", "scripts/install.sh", "--beta", "--ref", "v0.7.7"],
			envFor(bin, { MUSEPI_API: "ok", MUSEPI_LATEST_JSON: betaRelease }),
		);
		expect(withRef.exitCode).toBe(1);
		expect(withRef.stderr).toContain("--beta cannot be combined with --ref");

		const withSource = await run(
			["sh", "scripts/install.sh", "--beta", "--source"],
			envFor(bin, { MUSEPI_API: "ok", MUSEPI_LATEST_JSON: betaRelease }),
		);
		expect(withSource.exitCode).toBe(1);
		expect(withSource.stderr).toContain("--beta cannot be combined with --source");

		const withNpm = await run(
			["sh", "scripts/install.sh", "--beta", "--npm"],
			envFor(bin, { MUSEPI_API: "ok", MUSEPI_LATEST_JSON: betaRelease }),
		);
		expect(withNpm.exitCode).toBe(1);
		expect(withNpm.stderr).toContain("--beta cannot be combined with --npm");
	});
});

describe("install.sh npm-first", () => {
	test("installs @musepi/pi-coding-agent@latest from npm by default without calling GitHub", async () => {
		const bin = await fakeBin({});
		await writeFakeBun(bin.binDir);
		const bunArgsFile = path.join(bin.home, "bun-args.txt");
		const curlUrlsFile = path.join(bin.home, "curl-urls.txt");
		const result = await run(
			["sh", "scripts/install.sh"],
			envFor(bin, {
				MUSEPI_CAPTURE_BUN_ARGS: bunArgsFile,
				MUSEPI_CAPTURE_URLS: curlUrlsFile,
				MUSEPI_ASSET: "fail",
				MUSEPI_API: "down",
			}),
		);

		expect(result.exitCode, result.stderr).toBe(0);
		expect(result.stdout).toContain("Installed musepi musepi/0.9.0 from npm");
		expect(await Bun.file(bunArgsFile).text()).toContain("install -g --no-cache @musepi/pi-coding-agent@latest");
		expect(await Bun.file(curlUrlsFile).exists()).toBe(false);
	});

	test("pins coding-agent, natives core, and platform leaf when --ref is a stable version", async () => {
		const bin = await fakeBin({});
		await writeFakeBun(bin.binDir);
		const bunArgsFile = path.join(bin.home, "bun-args.txt");
		const result = await run(
			["sh", "scripts/install.sh", "--ref", "v0.9.0"],
			envFor(bin, { MUSEPI_CAPTURE_BUN_ARGS: bunArgsFile }),
		);

		expect(result.exitCode, result.stderr).toBe(0);
		const recorded = await Bun.file(bunArgsFile).text();
		expect(recorded).toContain(
			"install -g --no-cache @musepi/pi-coding-agent@0.9.0 @musepi/pi-natives@0.9.0 @musepi/pi-natives-linux-x64@0.9.0",
		);
	});

	test("falls back to GitHub binary when npm install fails in default mode, but fails under --npm", async () => {
		const bin = await fakeBin({});
		await writeFakeBun(bin.binDir);
		const curlUrlsFile = path.join(bin.home, "curl-urls.txt");

		const fallback = await run(
			["sh", "scripts/install.sh"],
			envFor(bin, {
				MUSEPI_BUN_FAIL: "1",
				MUSEPI_CAPTURE_URLS: curlUrlsFile,
				MUSEPI_API: "ok",
				MUSEPI_LATEST_JSON: latestHasBinary,
				MUSEPI_SUMS: "fail",
			}),
		);
		expect(fallback.stderr).toContain("npm install failed; falling back to the GitHub release binary");
		expect(await Bun.file(curlUrlsFile).exists()).toBe(true);

		const strict = await run(["sh", "scripts/install.sh", "--npm"], envFor(bin, { MUSEPI_BUN_FAIL: "1" }));
		expect(strict.exitCode).toBe(1);
		expect(strict.stderr).not.toContain("falling back to the GitHub release binary");
	});

	test("skips npm on Linux musl and falls back to the musl release binary", async () => {
		const bin = await fakeBin({});
		await writeFakeBun(bin.binDir);
		await writeExecutable(bin.binDir, "ldd", "#!/bin/sh\necho 'musl libc (x86_64)'\n");
		const bunArgsFile = path.join(bin.home, "bun-args.txt");
		const result = await run(
			["sh", "scripts/install.sh"],
			envFor(bin, {
				MUSEPI_CAPTURE_BUN_ARGS: bunArgsFile,
				MUSEPI_ASSET: "fail",
				MUSEPI_API: "down",
			}),
		);

		expect(result.exitCode).toBe(1);
		expect(result.stderr).toContain("No matching npm native package");
		expect(result.stderr).toContain("musepi-linux-musl-x64");
		expect(await Bun.file(bunArgsFile).exists()).toBe(false);
	});

	test("warns when an existing standalone binary shadows the bun global install", async () => {
		const bin = await fakeBin({});
		await writeFakeBun(bin.binDir);
		const installDir = path.join(bin.home, "install");
		await fs.mkdir(installDir, { recursive: true });
		await writeExecutable(installDir, "musepi", "#!/bin/sh\necho musepi/0.8.0\n");

		const result = await run(["sh", "scripts/install.sh"], envFor(bin, {}));
		expect(result.exitCode, result.stderr).toBe(0);
		expect(result.stderr).toContain("may shadow");
	});
});
