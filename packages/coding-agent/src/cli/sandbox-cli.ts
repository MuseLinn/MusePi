/** `sandbox doctor`: reclaim crash-residue Windows ACL grants from the grant journal. */

import { cleanupGrantResidue } from "@musepi/sandbox-windows-acl";

export const SANDBOX_ACTIONS = ["doctor"] as const;
export type SandboxAction = (typeof SANDBOX_ACTIONS)[number];

export interface SandboxCommandArgs {
	action: SandboxAction;
	flags: {
		json?: boolean;
	};
}

export interface SandboxCommandResult {
	exitCode: number;
}

export async function runSandboxCommand(command: SandboxCommandArgs): Promise<SandboxCommandResult> {
	if (command.action !== "doctor") return { exitCode: 1 };
	if (process.platform !== "win32") {
		console.log("sandbox doctor: Windows ACL grants only exist on win32; nothing to clean.");
		return { exitCode: 0 };
	}
	const { revoked, retained } = cleanupGrantResidue();
	if (command.flags.json === true) {
		console.log(JSON.stringify({ revoked, retained }));
	} else {
		console.log(`sandbox doctor: revoked ${revoked} stale grant(s), ${retained} retained for retry`);
	}
	return { exitCode: retained > 0 ? 1 : 0 };
}
