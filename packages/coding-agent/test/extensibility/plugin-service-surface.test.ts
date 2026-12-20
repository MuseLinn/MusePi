/**
 * The contribution seams that used to be flat fa莽ade verbs are Cordis services
 * now: a plugin holding the real Context reaches `ctx.ui` / `ctx.files` /
 * `ctx.services` / `ctx.modes` / `ctx.designSystems` / `ctx.mediaProviders`,
 * and every registration lands on the calling plugin's record with its label.
 */
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { disposePluginPrimitives } from "../../src/extensibility/plugins/runtime/cordis-primitives";
import { loadSessionPlugins } from "../../src/extensibility/plugins/runtime/session-loader";
import { EventBus } from "../../src/utils/event-bus";

const SURFACE_PLUGIN = `
export const name = "surface";
export const inject = [
	"ui",
	"files",
	"services",
	"modes",
	"designSystems",
	"mediaProviders",
	"flags",
	"credentials",
	"subagents",
	"agent",
] as const;

export function apply(ctx) {
	ctx.ui.message("surface-message", async () => ({ content: [] }));
	ctx.ui.assistantThinking(async () => []);
	ctx.ui.composerShape({ label: "Surface", style: { id: "surface-shape" } });
	ctx.ui.notificationChannel("surface-channel", { label: "Surface" });
	ctx.ui.themeToken("surface-token", "#123456");
	ctx.ui.theme({
		id: "surface-theme",
		label: "Surface Dusk",
		mode: "dark",
		seeds: { background: "#14121c", foreground: "#ece8f5", primary: "#9d7cf5" },
		syntax: { className: "#7dcfff" },
	});
	ctx.ui.statusBarSegment("surface-seg", { label: "Surface" });
	ctx.files.onWrite(async () => undefined);
	ctx.files.onDelete(async () => undefined);
	ctx.services.register("surface-service", { start() {}, stop() {} });
	ctx.modes.register({ id: "surface-mode", label: "Surface" });
	ctx.designSystems.register({ id: "surface-design" });
	ctx.mediaProviders.register({ id: "surface-media" });
	ctx.flags.register("surface-flag", { type: "boolean", default: true });
	globalThis.__surfaceFlag = ctx.flags.get("surface-flag");
	if (!ctx.credentials || typeof ctx.credentials.get !== "function") throw new Error("ctx.credentials missing");
	const registration = ctx.subagents.register({ name: "surface-agent", description: "Surface", systemPrompt: "surface" });
	if (typeof registration.dispose !== "function") throw new Error("subagents.register missed its disposer");
	registration.dispose();
	if (ctx.subagents.unregister("surface-agent") !== false) throw new Error("dispose did not remove the definition");
	if (!ctx.agent || typeof ctx.agent.getThinkingLevel !== "function") throw new Error("ctx.agent missing");
}
`;

describe("plugin service surface", () => {
	let dir = "";

	beforeAll(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-service-surface-"));
		fs.writeFileSync(path.join(dir, "index.ts"), SURFACE_PLUGIN, "utf8");
	});

	afterAll(() => {
		fs.rmSync(dir, { recursive: true, force: true });
	});

	it("writes every contribution to the calling plugin's record", async () => {
		const global = globalThis as { __surfaceFlag?: boolean | string };
		delete global.__surfaceFlag;
		const result = await loadSessionPlugins([path.join(dir, "index.ts")], dir, new EventBus());
		expect(result.errors).toEqual([]);
		const extension = result.extensions[0];
		expect(extension).toBeDefined();
		if (!extension) return;

		expect(extension.messageRenderers.has("surface-message")).toBe(true);
		expect(extension.assistantThinkingRenderers).toHaveLength(1);
		expect(extension.composerShapes.has("surface-shape")).toBe(true);
		expect(extension.notificationChannels.map(channel => channel.channel)).toEqual(["surface-channel"]);
		expect(extension.themeTokens).toEqual([{ key: "surface-token", value: "#123456" }]);
		expect(extension.uiThemes).toHaveLength(1);
		expect(extension.uiThemes[0]?.id).toBe("surface-theme");
		expect(extension.uiThemes[0]?.syntax?.type).toBe("#7dcfff");
		expect(extension.statusBarSegments.map(segment => segment.id)).toEqual(["surface-seg"]);
		expect(extension.fileWriteFallbackHandlers).toHaveLength(1);
		expect(extension.fileDeleteFallbackHandlers).toHaveLength(1);
		expect(extension.services.map(service => service.name)).toEqual(["surface-service"]);
		expect(extension.modes.map(mode => mode.id)).toEqual(["surface-mode"]);
		expect(extension.designSystems.map(system => system.config.id)).toEqual(["surface-design"]);
		expect(extension.mediaProviders.map(provider => provider.config.id)).toEqual(["surface-media"]);
		expect(extension.flags.has("surface-flag")).toBe(true);
		expect(global.__surfaceFlag as boolean | string | undefined).toBe(true);
		expect(extension.subagents.size).toBe(0);

		await disposePluginPrimitives(extension);
	});

	it("refuses a contribution from outside a plugin mount", async () => {
		// A service resolved on a bare Context has no plugin record: the failure names
		// the seam instead of silently dropping the registration.
		const { Context } = await import("@deepseek-ai/cordis");
		const { UiService } = await import("../../src/extensibility/plugins/services/ui-service");
		const ctx = new Context();
		const service = new UiService(ctx as never);
		expect(() => service.message("x", (() => ({})) as never)).toThrow(/outside a plugin mount/);
	});
});
