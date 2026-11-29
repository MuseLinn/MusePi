/**
 * The session info card's "resources" section.
 *
 * Same package as the plugin and subagent sections: one card, three sections,
 * one lifecycle. It keeps its own fiber so its 2s sampling stops the moment the
 * section is switched off, without touching the other two.
 */
interface SessionInfoSectionApi {
	readonly slots: {
		register(component: { slot: string; moduleUrl: string; label: string }): void;
	};
	readonly logger: { info(message: string): void };
}

export default function resourcesSection(ctx: SessionInfoSectionApi): void {
	// The `chat.session-info.` prefix family accepts any id; the card mounts
	// contributions by prefix except `plugins`/`agents`, which have their own
	// seats and built-in fallbacks.
	ctx.slots.register({
		slot: "chat.session-info.resources",
		moduleUrl: "./ui/resources-section.tsx",
		label: "资源",
	});
	ctx.logger.info("[session-info] resources section registered");
}
