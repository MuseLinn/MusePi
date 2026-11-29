/** The session info card's "subagents" section — the sibling of the plugins
 *  section, in the same package for the same reason (see `plugins/entry.ts`). */
interface SessionInfoSectionApi {
	readonly slots: {
		register(component: { slot: string; moduleUrl: string; label: string }): void;
	};
}

export default function agentsSection(ctx: SessionInfoSectionApi): void {
	ctx.slots.register({
		slot: "chat.session-info.agents",
		moduleUrl: "./page.tsx",
		label: "子代理",
	});
}
