/**
 * Feishu (lark-cli) managed connector guide.
 *
 * The executable and its account lifecycle live in the connector catalog
 * (`feishu-cli` entry) and the CLI account service; this package contributes
 * only the usage guide a session loads before a Feishu task. Mounting it
 * never installs or signs in to anything — prepare/link/sign-in are explicit
 * actions on the Connectors page.
 */
import type { PluginAPI } from "@musepi/pi-coding-agent/extensibility/extensions/types";

export const name = "musepi-feishu-cli";
export const inject = ["skills"] as const;

const SKILL_CONTENT = `# Feishu through lark-cli

The vendor-pinned \`lark-cli\` is installed by the managed CLI account service
(Connectors page, 飞书 (CLI) row). Run it by the **absolute path** recorded in
the connector state (\`connectors/feishu-cli.cliAccount.binaryPath\` under the
agent dir), not by bare name and not a copy you install yourself. It uses
lark-cli's default configuration and sign-in, shared with the user's own
terminal: do not remove, switch, or sign out of apps or profiles unless the
user asks.

When a command reports a missing app configuration or sign-in, ask the user
to connect Feishu on the Connectors page (Prepare → Link app → Sign in)
instead of running setup yourself, unless they ask you to finish it in this
conversation. Never ask for or print app secrets or tokens.

## Account commands

- Status: \`auth status --verify --json\` — \`connected\`, \`signed-out\`,
  \`unconfigured\`, or \`unverified\`.
- Sign in: \`auth login --json\` — device grant; exit code 3 with listed
  missing scopes still means the sign-in completed.
- Sign out: \`auth logout --json\`.
- Link an app: \`config init --new\` — claims a setup URL on stderr
  (feishu.cn / larksuite.com only).

## Domain guides

lark-cli ships its own per-domain guides; open one with
\`lark-cli skills read <name>\` (not the skill tool): \`lark-doc\`, \`lark-wiki\`,
\`lark-drive\`, \`lark-base\`, \`lark-sheets\`, \`lark-slides\`, \`lark-im\`,
\`lark-mail\`, \`lark-calendar\`, \`lark-meeting\`, \`lark-task\`, \`lark-approval\`,
\`lark-contact\`, \`lark-okr\`, \`lark-attendance\`, \`lark-event\`, \`lark-shared\`.
`;

export function apply(ctx: PluginAPI): void {
	ctx.skills.register({
		name: "feishu-cli",
		description:
			"Feishu and Lark through the managed lark-cli connector: account status, sign-in, documents/wiki, Drive, Base, sheets, messages, calendar, meetings, tasks, approvals, mail, contacts, and events. Load before any Feishu or Lark task.",
		content: SKILL_CONTENT,
	});
}
