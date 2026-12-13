import { readFileSync } from "node:fs";

const cardSrc = readFileSync("packages/client-core/src/tool-render/card-tools.ts", "utf8");
const toolsBlock = cardSrc.slice(
	cardSrc.indexOf("TOOL_RENDER_CARD_TOOLS"),
	cardSrc.indexOf("];", cardSrc.indexOf("TOOL_RENDER_CARD_TOOLS")),
);
const tools = new Set([...toolsBlock.matchAll(/"([a-z0-9_]+)"/g)].map((m) => m[1]));

const regSrc = readFileSync("packages/client-core/src/tool-render/registry.ts", "utf8");
const inRenderers = regSrc.slice(regSrc.indexOf("RENDERERS"));
const keys = new Set(
	[...inRenderers.matchAll(/^\t([a-z0-9_]+):/gm)].map((m) => m[1]),
);
console.log("renderers:", keys.size, "tools:", tools.size);
console.log("in renderers not in tools:", [...keys].filter((k) => !tools.has(k)).sort().join(", "));
console.log("in tools not in renderers:", [...tools].filter((k) => !keys.has(k)).sort().join(", "));
