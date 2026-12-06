/**
 * Manage the named Cloudflare tunnel token for collab sharing.
 *
 * A named tunnel's link is stable (`https://<collab.cloudflaredHostname>`), so
 * it is the only Cloudflare mode that survives a restart. The token is a
 * credential: it is written to the encrypted secret store under
 * `collab.cloudflared.<tunnelId>` and reaches cloudflared only as
 * `TUNNEL_TOKEN`. Passing it as an argument is supported but `--stdin` keeps it
 * out of the shell history and process list.
 *
 * `save` is the missing half of the lifecycle: the store/read helpers shipped
 * without any writer, so the documented named mode could never resolve a token.
 */

import { Args, Command, Flags } from "@musepi/pi-utils/cli";
import { cloudflaredHelp as commandHelp } from "../cli/command-help";
import {
	deleteCloudflaredTunnelToken,
	listCloudflaredTunnelIds,
	storeCloudflaredTunnelToken,
	tunnelIdFromToken,
} from "../collab/tunnel";

const TOKEN_USAGE = [
	"`cloudflared tunnel --token` and the Zero Trust dashboard issue a base64 JSON token.",
	"The tunnel id is read from it, so the same token can be saved more than once.",
].join(" ");

async function readTokenFromStdin(): Promise<string> {
	if (process.stdin.isTTY) {
		throw new Error("--stdin given but no input is piped; pipe the token in instead");
	}
	const text = await Bun.stdin.text();
	const token = text.trim();
	if (!token) throw new Error("no token on stdin");
	return token;
}

export default class Cloudflared extends Command {
	static description = commandHelp.description;
	static args = {
		action: Args.string({
			description: "save, list, or delete",
			required: false,
			options: ["save", "list", "delete"],
		}),
		target: Args.string({
			description: "Tunnel token (save) or tunnel id (delete)",
			required: false,
		}),
	};
	static flags = {
		stdin: Flags.boolean({
			description: "Read the token from stdin instead of the argument (keeps it out of shell history)",
			default: false,
		}),
	};

	static examples = [
		"# Save the token printed by the Zero Trust dashboard\n  musepi cloudflared save eyJhIj...",
		"# Keep the token out of shell history\n  cat tunnel-token.txt | musepi cloudflared save --stdin",
		"# List saved tunnel ids\n  musepi cloudflared list",
		"# Forget one saved token\n  musepi cloudflared delete 6ff42ae2-765d-4adf-8112-31c55c1551ef",
	];

	async run(): Promise<void> {
		const { args, flags } = await this.parse(Cloudflared);
		const action = args.action ?? "list";
		try {
			if (action === "save") {
				const token = flags.stdin ? await readTokenFromStdin() : args.target?.trim();
				if (!token) {
					writeUsage();
					return;
				}
				// Fail before writing: an opaque or mistyped token would be stored
				// under an id the probe can never match.
				const tunnelId = tunnelIdFromToken(token);
				if (!tunnelId) {
					throw new Error("that is not a Cloudflare tunnel token (expected the base64 JSON form with a `t` id)");
				}
				const id = await storeCloudflaredTunnelToken(token);
				process.stdout.write(`Saved token for tunnel ${tunnelId} as ${id}.\n`);
				process.stdout.write("Set collab.cloudflaredHostname to this tunnel's hostname to use it.\n");
				return;
			}
			if (action === "list") {
				const ids = await listCloudflaredTunnelIds();
				if (ids.length === 0) {
					process.stdout.write(`No tunnel tokens saved. ${TOKEN_USAGE}\n`);
					return;
				}
				for (const id of ids) process.stdout.write(`${id}\n`);
				return;
			}
			const tunnelId = args.target?.trim();
			if (!tunnelId) {
				writeUsage();
				return;
			}
			if (!(await listCloudflaredTunnelIds()).includes(tunnelId)) {
				throw new Error(`no token is saved for tunnel ${tunnelId}`);
			}
			await deleteCloudflaredTunnelToken(tunnelId);
			process.stdout.write(`Deleted token for tunnel ${tunnelId}.\n`);
		} catch (error) {
			process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
			process.exitCode = 1;
		}
	}
}

function writeUsage(): void {
	process.stderr.write("Usage: musepi cloudflared save <token> | save --stdin | list | delete <tunnelId>\n");
	process.stderr.write(`${TOKEN_USAGE}\n`);
	process.exitCode = 1;
}
