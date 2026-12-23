import { describe, expect, it } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { scanPluginSlots, scanSlotSource } from "./slot-static-scanner";

describe("slot-static-scanner", () => {
	it("ignores JSDoc comments, line comments, ordinary dotted strings, and TS type declarations", () => {
		const source = `
			/**
			 * Registers via ctx.tools.register and mounts panel.tab.fake
			 * @example ctx.slots.register({ slot: "comment.fake.slot" })
			 */
			// ctx.slots.inject("line.comment.slot", () => null);
			export type FakeType = "foo.bar" | "other.host.slot";
			export interface FakeInterface {
				target: "interface.fake.slot";
			}
			const fileName = "config.json";
			const nested = "a.b.c";
			const re = /slots\\.register\\("regex.fake"\\)/g;
			export function apply(ctx: any) {
				ctx.tools.register({ name: "my_tool", description: "uses settings.foo" });
				return fileName + nested + String(re);
			}
		`;
		const result = scanSlotSource(source);
		expect(result.slots).toEqual([]);
		expect(result.uiModules).toEqual([]);
		expect(result.dynamicSlotCalls).toBe(0);
	});

	it("extracts literal slots and uiModules from register, inject, registerComponent, and registerView", () => {
		const source = `
			export function apply(ctx: any) {
				ctx?.slots?.register({
					slot: "panel.tab.re-craft",
					label: "逆向复现",
					moduleUrl: "./ui/re-craft-panel.tsx",
				});
				ctx.slots.inject("settings.tab.demo", () => null);
				ctx.registerComponent({ slot: "otherhost.sidebar.main", moduleUrl: "./ui/other.tsx" });
				ctx.tools.registerView("re_craft_doctor", { moduleUrl: "./ui/tool-view.tsx" });
			}
		`;
		const result = scanSlotSource(source);
		expect(result.slots).toEqual(["panel.tab.re-craft", "settings.tab.demo", "otherhost.sidebar.main"]);
		expect(result.uiModules).toEqual(["./ui/re-craft-panel.tsx", "./ui/other.tsx", "./ui/tool-view.tsx"]);
		expect(result.dynamicSlotCalls).toBe(0);
	});

	it("counts dynamic template-string slot calls without emitting fake static names", () => {
		const source = `
			export function apply(ctx: any, id: string) {
				ctx.slots.register({ slot: \`panel.tab.\${id}\`, moduleUrl: "./ui/dyn.tsx" });
				ctx.slots.inject(computeSlot(id), () => null);
			}
		`;
		const result = scanSlotSource(source);
		expect(result.slots).toEqual([]);
		expect(result.uiModules).toEqual(["./ui/dyn.tsx"]);
		expect(result.dynamicSlotCalls).toBe(2);
	});

	it("follows one hop of contained relative imports without escaping package root", async () => {
		const dir = await mkdtemp(path.join(tmpdir(), "slot-scanner-"));
		const entry = path.join(dir, "src", "index.ts");
		await Bun.write(
			entry,
			`
			import { mountUi } from "./mount-ui";
			export function apply(ctx: any) { mountUi(ctx); }
		`,
		);
		await Bun.write(
			path.join(dir, "src", "mount-ui.ts"),
			`
			export function mountUi(ctx: any) {
				ctx.slots.register({ slot: "panel.tab.helper", moduleUrl: "./ui/helper.tsx" });
			}
		`,
		);
		const res = await scanPluginSlots(entry, dir);
		expect(res.slots).toEqual(["panel.tab.helper"]);
		expect(res.uiModules).toEqual(["./ui/helper.tsx"]);
	});
});
