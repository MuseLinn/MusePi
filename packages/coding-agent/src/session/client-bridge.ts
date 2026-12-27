/**
 * ClientBridge — abstraction over capabilities provided by an external client
 * (e.g. ACP editor host) that the agent can route through instead of operating
 * directly on the local filesystem / spawning local subprocesses.
 *
 * When `undefined`, tools fall back to local IO. When populated (currently
 * only by `AcpAgent`), tools route requests through the client so it can
 * surface unsaved buffer state, render terminals in the IDE, or gate
 * destructive operations behind user permission prompts.
 */

export interface ClientBridgeCapabilities {
	/** Client implements `fs/read_text_file`. */
	readTextFile?: boolean;
	/** Client implements `fs/write_text_file`. */
	writeTextFile?: boolean;
	/** Client implements the `terminal/*` family. */
	terminal?: boolean;
	/** Client implements `session/request_permission`. */
	requestPermission?: boolean;
	/** Client implements `elicitation/create` (form/url interactive prompts). */
	elicitation?: boolean;
}

export interface ClientBridgePermissionToolCall {
	toolCallId: string;
	toolName: string;
	title: string;
	kind?: string;
	status?: "pending" | "in_progress" | "completed" | "failed";
	rawInput?: unknown;
	content?: unknown[];
	locations?: { path: string; line?: number }[];
}

export type ClientBridgePermissionOptionKind = "allow_once" | "allow_always" | "reject_once" | "reject_always";

export interface ClientBridgePermissionOption {
	optionId: string;
	name: string;
	kind: ClientBridgePermissionOptionKind;
}

export type ClientBridgePermissionOutcome =
	| { outcome: "cancelled" }
	| { outcome: "selected"; optionId: string; kind?: ClientBridgePermissionOptionKind };

export interface ClientBridgeTerminalExitStatus {
	exitCode?: number | null;
	signal?: string | null;
}

export interface ClientBridgeTerminalOutput {
	output: string;
	truncated: boolean;
	exitStatus?: ClientBridgeTerminalExitStatus | null;
}

export interface ClientBridgeTerminalHandle {
	terminalId: string;
	waitForExit(): Promise<ClientBridgeTerminalExitStatus>;
	currentOutput(): Promise<ClientBridgeTerminalOutput>;
	kill(): Promise<void>;
	release(): Promise<void>;
}

export interface ClientBridgeCreateTerminalParams {
	command: string;
	args?: string[];
	env?: Array<{ name: string; value: string }>;
	cwd?: string;
	outputByteLimit?: number;
}

export type ClientBridgeElicitationValue = string | number | boolean | string[];

export interface ClientBridgeElicitationPropertySchema extends Record<string, unknown> {
	type: string;
	title?: string;
	description?: string;
}

export type ClientBridgeElicitationRequest =
	| {
			mode: "form";
			sessionId: string;
			message: string;
			requestedSchema: {
				type: "object";
				properties: Record<string, ClientBridgeElicitationPropertySchema>;
				required?: string[];
			};
	  }
	| { mode: "url"; sessionId: string; message: string; url: string; elicitationId: string }
	| {
			mode: string;
			sessionId: string;
			message: string;
			requestedSchema?: {
				type: "object";
				properties: Record<string, ClientBridgeElicitationPropertySchema>;
				required?: string[];
			};
			url?: string;
			elicitationId?: string;
	  };

export type ClientBridgeElicitationResponse =
	| { action: "accept"; content: Record<string, ClientBridgeElicitationValue> }
	| { action: "decline" | "cancel"; content?: never }
	| { action: string; content?: Record<string, ClientBridgeElicitationValue> };

export interface ClientBridge {
	readonly capabilities: ClientBridgeCapabilities;
	/** ACP v1 clients cannot show server-initiated turns as busy after prompt response. */
	readonly deferAgentInitiatedTurns?: boolean;
	readTextFile?(params: { path: string; line?: number; limit?: number }): Promise<string>;
	writeTextFile?(params: { path: string; content: string }): Promise<void>;
	createTerminal?(params: ClientBridgeCreateTerminalParams): Promise<ClientBridgeTerminalHandle>;
	requestPermission?(
		toolCall: ClientBridgePermissionToolCall,
		options: ClientBridgePermissionOption[],
		signal?: AbortSignal,
	): Promise<ClientBridgePermissionOutcome>;
	requestElicitation?(
		request: ClientBridgeElicitationRequest,
		signal?: AbortSignal,
	): Promise<ClientBridgeElicitationResponse>;
}
