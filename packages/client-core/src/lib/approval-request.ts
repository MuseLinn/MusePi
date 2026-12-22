/** One pending tool approval awaiting a GUI decision. */
export interface ApprovalRequest {
	requestId: string;
	tool: string;
	/** Full approval prompt body (Allow tool / Reason / command+args) —
	 *  present on daemon >= 2026-08-20; older daemons omit it. */
	prompt?: string;
	/** Persistent folder-grant offer (#W360 item 1): present only for a direct
	 *  bot/group file-tool request escaping the workspace roots. */
	alwaysAllow?: { dirs: string[]; scope: "bot" | "group"; roomId?: string };
	/** Optional automatic-review diagnostic shown on the manual approval card. */
	review?: {
		decision: "manual" | "reject";
		reasonCode: string;
		reason: string;
		riskLevel?: "low" | "medium" | "high" | "critical" | null;
		model?: string;
	};
}
