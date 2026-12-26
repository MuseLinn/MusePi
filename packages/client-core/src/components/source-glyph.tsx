import ClaudeColor from "@lobehub/icons/es/Claude/components/Color";
import ClaudeMono from "@lobehub/icons/es/Claude/components/Mono";
import ClaudeCodeColor from "@lobehub/icons/es/ClaudeCode/components/Color";
import ClaudeCodeMono from "@lobehub/icons/es/ClaudeCode/components/Mono";
import CodeBuddyColor from "@lobehub/icons/es/CodeBuddy/components/Color";
import CodeBuddyMono from "@lobehub/icons/es/CodeBuddy/components/Mono";
import CodexColor from "@lobehub/icons/es/Codex/components/Color";
import CodexMono from "@lobehub/icons/es/Codex/components/Mono";
import DeepSeekColor from "@lobehub/icons/es/DeepSeek/components/Color";
import DeepSeekMono from "@lobehub/icons/es/DeepSeek/components/Mono";
import GithubMono from "@lobehub/icons/es/Github/components/Mono";
import GrokMono from "@lobehub/icons/es/Grok/components/Mono";
import KimiColor from "@lobehub/icons/es/Kimi/components/Color";
import KimiMono from "@lobehub/icons/es/Kimi/components/Mono";
import McpMono from "@lobehub/icons/es/MCP/components/Mono";
import OpenCodeMono from "@lobehub/icons/es/OpenCode/components/Mono";
import PiMono from "@lobehub/icons/es/Pi/components/Mono";
import WorkBuddyColor from "@lobehub/icons/es/WorkBuddy/components/Color";
import WorkBuddyMono from "@lobehub/icons/es/WorkBuddy/components/Mono";
import { useBrandIconStyle } from "@musepi/client-core/src/lib/brand-icon-style";
import type { FOREIGN_SESSION_SOURCE_IDS } from "@musepi/pi-wire";
import { Bot } from "lucide";
import { MorphIcon } from "morphicons/react";
import type { ComponentType, ReactNode } from "react";

type IconComponent = ComponentType<{ size?: number }>;
type SourceBrand = { mono: IconComponent; color?: IconComponent };

function brand(mono: IconComponent, color?: IconComponent): SourceBrand {
	return color ? { mono, color } : { mono };
}

export const SOURCE_BRANDS = {
	omp: brand(PiMono),
	pi: brand(PiMono),
	opencode: brand(OpenCodeMono),
	grok: brand(GrokMono),
	kimicode: brand(KimiMono, KimiColor),
	workbuddy: brand(WorkBuddyMono, WorkBuddyColor),
	codebuddy: brand(CodeBuddyMono, CodeBuddyColor),
	dsh: brand(DeepSeekMono, DeepSeekColor),
	deepseek: brand(DeepSeekMono, DeepSeekColor),
	claude: brand(ClaudeMono, ClaudeColor),
	codex: brand(CodexMono, CodexColor),
} as const;

type SourceWithoutMark = Exclude<(typeof FOREIGN_SESSION_SOURCE_IDS)[number], keyof typeof SOURCE_BRANDS>;
const _everySourceHasAMark: SourceWithoutMark extends never ? true : never = true;

/** Source mark in the active style, or the generic bot for an unknown source. */
export function SourceGlyph({ source, size }: { source: string; size: number }): ReactNode {
	const style = useBrandIconStyle();
	const sourceBrand = SOURCE_BRANDS[source as keyof typeof SOURCE_BRANDS];
	const Brand = style === "color" ? (sourceBrand?.color ?? sourceBrand?.mono) : sourceBrand?.mono;
	if (Brand) return <Brand size={size} />;
	return <MorphIcon icon={Bot} size={size} spring="snappy" />;
}

/** Exact simple-icons v16 single-path marks for non-LLM plugin ecosystems. */
const SIMPLE_PLUGIN_BRANDS: Readonly<Record<string, { color: string; path: string }>> = {
	android: {
		color: "#3DDC84",
		path: "M18.4395 5.5586c-.675 1.1664-1.352 2.3318-2.0274 3.498-.0366-.0155-.0742-.0286-.1113-.043-1.8249-.6957-3.484-.8-4.42-.787-1.8551.0185-3.3544.4643-4.2597.8203-.084-.1494-1.7526-3.021-2.0215-3.4864a1.1451 1.1451 0 0 0-.1406-.1914c-.3312-.364-.9054-.4859-1.379-.203-.475.282-.7136.9361-.3886 1.5019 1.9466 3.3696-.0966-.2158 1.9473 3.3593.0172.031-.4946.2642-1.3926 1.0177C2.8987 12.176.452 14.772 0 18.9902h24c-.119-1.1108-.3686-2.099-.7461-3.0683-.7438-1.9118-1.8435-3.2928-2.7402-4.1836a12.1048 12.1048 0 0 0-2.1309-1.6875c.6594-1.122 1.312-2.2559 1.9649-3.3848.2077-.3615.1886-.7956-.0079-1.1191a1.1001 1.1001 0 0 0-.8515-.5332c-.5225-.0536-.9392.3128-1.0488.5449zm-.0391 8.461c.3944.5926.324 1.3306-.1563 1.6503-.4799.3197-1.188.0985-1.582-.4941-.3944-.5927-.324-1.3307.1563-1.6504.4727-.315 1.1812-.1086 1.582.4941zM7.207 13.5273c.4803.3197.5506 1.0577.1563 1.6504-.394.5926-1.1038.8138-1.584.4941-.48-.3197-.5503-1.0577-.1563-1.6504.4008-.6021 1.1087-.8106 1.584-.4941z",
	},
	blender: {
		color: "#E87D0D",
		path: "M12.51 13.214c.046-.8.438-1.506 1.03-2.006a3.424 3.424 0 0 1 2.212-.79c.85 0 1.631.3 2.211.79.592.5.983 1.206 1.028 2.005.045.823-.285 1.586-.865 2.153a3.389 3.389 0 0 1-2.374.938 3.393 3.393 0 0 1-2.376-.938c-.58-.567-.91-1.33-.865-2.152M7.35 14.831c.006.314.106.922.256 1.398a7.372 7.372 0 0 0 1.593 2.757 8.227 8.227 0 0 0 2.787 2.001 8.947 8.947 0 0 0 3.66.76 8.964 8.964 0 0 0 3.657-.772 8.285 8.285 0 0 0 2.785-2.01 7.428 7.428 0 0 0 1.592-2.762 6.964 6.964 0 0 0 .25-3.074 7.123 7.123 0 0 0-1.016-2.779 7.764 7.764 0 0 0-1.852-2.043h.002L13.566 2.55l-.02-.015c-.492-.378-1.319-.376-1.86.002-.547.382-.609 1.015-.123 1.415l-.001.001 3.126 2.543-9.53.01h-.013c-.788.001-1.545.518-1.695 1.172-.154.665.38 1.217 1.2 1.22V8.9l4.83-.01-8.62 6.617-.034.025c-.813.622-1.075 1.658-.563 2.313.52.667 1.625.668 2.447.004L7.414 14s-.069.52-.063.831zm12.09 1.741c-.97.988-2.326 1.548-3.795 1.55-1.47.004-2.827-.552-3.797-1.538a4.51 4.51 0 0 1-1.036-1.622 4.282 4.282 0 0 1 .282-3.519 4.702 4.702 0 0 1 1.153-1.371c.942-.768 2.141-1.183 3.396-1.185 1.256-.002 2.455.41 3.398 1.175.48.391.87.854 1.152 1.367a4.28 4.28 0 0 1 .522 1.706 4.236 4.236 0 0 1-.239 1.811 4.54 4.54 0 0 1-1.035 1.626",
	},
};

const EXTRA_PLUGIN_BRANDS: Readonly<Record<string, SourceBrand>> = {
	"claude-code": brand(ClaudeCodeMono, ClaudeCodeColor),
	github: brand(GithubMono),
	mcp: brand(McpMono),
};

export function hasPluginBrandGlyph(brand: string): boolean {
	const key = brand.trim().toLowerCase();
	return (
		key in SIMPLE_PLUGIN_BRANDS ||
		key in EXTRA_PLUGIN_BRANDS ||
		key in SOURCE_BRANDS
	);
}

/**
 * Brand mark for plugins declaring `icon: "brand:<id>"`.
 * Reuses `SOURCE_BRANDS` (`@lobehub/icons`) plus `claude-code`, `github`, `mcp`,
 * and exact `simple-icons` v16 paths for `android` / `blender`. Returns `null`
 * for unknown ids so `PluginIcon` falls back to its deterministic tile.
 */
export function PluginBrandGlyph({ brand: id, size }: { brand: string; size: number }): ReactNode {
	const style = useBrandIconStyle();
	const key = id.trim().toLowerCase();
	const simple = SIMPLE_PLUGIN_BRANDS[key];
	if (simple) {
		return (
			<svg
				viewBox="0 0 24 24"
				width={size}
				height={size}
				fill={style === "color" ? simple.color : "currentColor"}
				aria-hidden="true"
			>
				<path d={simple.path} />
			</svg>
		);
	}
	const entry =
		EXTRA_PLUGIN_BRANDS[key] ?? SOURCE_BRANDS[key as keyof typeof SOURCE_BRANDS];
	const Brand = style === "color" ? (entry?.color ?? entry?.mono) : entry?.mono;
	if (!Brand) return null;
	return <Brand size={size} />;
}
