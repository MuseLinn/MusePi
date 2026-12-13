import { TOOL_RENDER_CARD_TOOLS } from "./packages/client-core/src/tool-render/card-tools.ts";
import { builtinRendererToolNames } from "./packages/client-core/src/tool-render/registry.ts";

const tools = new Set(TOOL_RENDER_CARD_TOOLS);
const builtin = new Set(builtinRendererToolNames());
console.log("in builtin not in tools:", [...builtin].filter((k) => !tools.has(k)).sort().join(", "));
console.log("in tools not in builtin:", [...tools].filter((k) => !builtin.has(k)).sort().join(", "));
