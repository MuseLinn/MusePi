/**
 * Example plugin: contributes a renderer-side component to the
 * "conversation.chat.node" seat slot — the DSH `conversation.chat.node` counterpart.
 * The daemon compiles ui/user-note.tsx to self-contained ESM; the GUI
 * dispatches transcripts by node kind (transcriptNodeKind) and hands this
 * component the entry it OWNS (entryKinds: ["message:user"]).
 *
 * A plugin is a named Cordis entry; structural UI comes from `ctx.slots`.
 *
 * Install: copy this directory to
 * ~/.musepi/agent/extensions/extension-transcript-node/
 * (or symlink it), then open a session in the desktop GUI.
 */
import type { PluginAPI } from "../../src/extensibility/extensions/types";

export const name = "extension-transcript-node";
export const inject = [] as const;

export function apply(ctx: PluginAPI): void {
	ctx.slots.register({
		slot: "conversation.chat.node",
		moduleUrl: "./ui/user-note.tsx",
		label: "User-note node",
		// Dispatch key(s): which transcriptNodeKind entries this renderer owns.
		// Unregistered kinds fall through to the built-in rendering (DSH fallback).
		entryKinds: ["message:user"],
	});
}
