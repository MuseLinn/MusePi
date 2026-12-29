import { pathField, z } from "@musepi/pi-coding-agent/plugin-config";

/**
 * The plugin's declared config (the declared config): the host validates the
 * effective values through this schema, fills defaults, and derives the
 * management form from `toJsonSchema()`. The manifest no longer carries a
 * parallel field table.
 */
export interface Config {
	adbPath: string;
	emulatorPath: string;
	androidCliPath: string;
}

export const Config = z.object({
	adbPath: pathField(
		z.string().default("").describe("Optional absolute path to adb. Uses PATH and ANDROID_HOME when empty."),
		{ kind: "executable", advanced: true, placeholder: "自动从 PATH / ANDROID_HOME 检测" },
	),
	emulatorPath: pathField(
		z.string().default("").describe("Optional absolute path to emulator. Uses PATH and ANDROID_HOME when empty."),
		{ kind: "executable", advanced: true, placeholder: "自动从 PATH / ANDROID_HOME 检测" },
	),
	androidCliPath: pathField(
		z.string().default("").describe("Optional absolute path to android CLI. Uses PATH and ANDROID_HOME when empty."),
		{ kind: "executable", advanced: true, placeholder: "自动从 PATH / ANDROID_HOME 检测" },
	),
});
