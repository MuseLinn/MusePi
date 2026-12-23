import { expect, test } from "bun:test";
import { TempDir } from "@musepi/pi-utils";

test("subcommand --help does not load native addons or the agent runtime", async () => {
	using tempDir = TempDir.createSync("@musepi-cli-help-lazy-");
	const cliUrl = new URL("../src/cli.ts", import.meta.url).href;
	const probePath = tempDir.join("probe.ts");
	await Bun.write(
		probePath,
		[
			`import { runCli } from ${JSON.stringify(cliUrl)};`,
			"process.stdout.write = () => true;",
			'await runCli(["config", "--help"]);',
			'await runCli(["models", "--help"]);',
			'await runCli(["launch", "--help"]);',
			'await runCli(["token", "--help"]);',
		].join("\n"),
	);

	// `--no-addons` fails any graph that loads pi-natives. Help must render from
	// the command class metadata alone.
	const child = Bun.spawn([process.execPath, "--no-addons", probePath], { stdout: "pipe", stderr: "pipe" });
	const [exitCode, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
	expect(exitCode, stderr).toBe(0);
});
