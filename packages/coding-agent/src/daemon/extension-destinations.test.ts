/**
 * End-to-end guard for the destination pipeline.
 *
 * `ctx.destinations.register` writes into the daemon-side registry, and
 * `collectDestinations` is what `extensions.list` serves. A registration that
 * never reaches the projection would leave a plugin's rail button missing with
 * nothing to point at, so this loads a real plugin entry and reads back what
 * the GUI would receive.
 */
import { afterAll, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { PLUGIN_MODULE_KIND } from "../capability/extension-module";
import { collectDestinations } from "./extension-artifact-compiler";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "destinations-"));

afterAll(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

function writePlugin(name: string, body: string): string {
	const root = path.join(dir, name);
	fs.mkdirSync(root, { recursive: true });
	fs.writeFileSync(path.join(root, "index.ts"), body, "utf8");
	return path.join(root, "index.ts");
}

describe("collectDestinations (extensions.list.destinations)", () => {
	test("carries a registered destination with its contributing entry", async () => {
		const entry = writePlugin(
			"bot",
			`export function apply(ctx) {
				ctx.destinations.register({
					id: "bot",
					label: "rail bot",
					icon: "robot-2",
					morphIcon: { idle: "RobotIdle", current: "RobotActive" },
					panelId: "bot",
					order: 7,
				});
			}
			export const name = "bot";
			export const inject = ["destinations"] as const;`,
		);

		const items = await collectDestinations([{ kind: PLUGIN_MODULE_KIND, state: "active", path: entry }], dir);
		expect(items).toHaveLength(1);
		expect(items[0]).toMatchObject({
			id: "bot",
			label: "rail bot",
			icon: "robot-2",
			morphIcon: { idle: "RobotIdle", current: "RobotActive" },
			panelId: "bot",
			order: 7,
			extensionPath: entry,
		});
	});

	test("a destination without a panel carries no panelId", async () => {
		const entry = writePlugin(
			"bare",
			`export function apply(ctx) {
				ctx.destinations.register({ id: "bare", label: "rail bare", icon: "circle" });
			}
			export const name = "bare";
			export const inject = ["destinations"] as const;`,
		);

		const items = await collectDestinations([{ kind: PLUGIN_MODULE_KIND, state: "active", path: entry }], dir);
		expect(items.map(item => item.id)).toEqual(["bare"]);
		expect(items[0]?.panelId).toBeUndefined();
	});

	test("ignores an entry that is not active", async () => {
		const entry = writePlugin(
			"idle",
			`export function apply(ctx) {
				ctx.destinations.register({ id: "idle", label: "rail idle", icon: "circle" });
			}
			export const name = "idle";
			export const inject = ["destinations"] as const;`,
		);

		expect(await collectDestinations([{ kind: PLUGIN_MODULE_KIND, state: "unloaded", path: entry }], dir)).toEqual(
			[],
		);
	});
});
