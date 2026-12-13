import { readFileSync } from "node:fs";

const src = readFileSync("packages/client-core/src/tool-render/card-tools.ts", "utf8");
const toolsBlock = src.slice(src.indexOf("TOOL_RENDER_CARD_TOOLS"), src.indexOf("];", src.indexOf("TOOL_RENDER_CARD_TOOLS")));
const tools = [...toolsBlock.matchAll(/"([a-z0-9_]+)"/g)].map((m) => m[1]);
const labelsBlock = src.slice(src.indexOf("TOOL_RENDER_CARD_LABELS"));
const labels = new Set([...labelsBlock.matchAll(/^\t([a-z0-9_]+):/gm)].map((m) => m[1]));
const missing = tools.filter((t) => !labels.has(t));
console.log("tools:", tools.length, "labels:", labels.size);
console.log("missing labels:", missing.join(", ") || "(none)");
const extra = [...labels].filter((l) => !tools.includes(l));
console.log("labels without tool entry:", extra.join(", ") || "(none)");
