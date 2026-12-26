import type { PluginAPI } from "@musepi/pi-coding-agent/extensibility/extensions/types";

export const name = "musepi-product-skills";
export const inject = [] as const;
export const provide = [] as const;

/** Built-in product skills shipped in this plugin's `skills/` directory. */
export const PRODUCT_SKILL_NAMES: readonly string[] = [
	"widget-design",
	"musepi-help",
	"musepi-plugin-dev",
	"ui-ux-pro-max",
	"board-design",
	"companion-design",
	"office",
	"musepi-migrate",
	"musepi-automation",
	"musepi-customizations",
	"musepi-theme",
];

/** Package marker: the discovery provider owns this package's file skills. */
export function apply(ctx: PluginAPI): void {}
