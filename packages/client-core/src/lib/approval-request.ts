/** One pending tool approval awaiting a GUI decision. */
export interface ApprovalRequest {
	requestId: string;
	tool: string;
	/** Full approval prompt body (Allow tool / Reason / command+args) —
	 *  present on daemon >= 2026-08-20; older daemons omit it. */
	prompt?: string;
}
