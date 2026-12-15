import AgnesAI from "@lobehub/icons/es/AgnesAI";
import Alibaba from "@lobehub/icons/es/Alibaba";
import Anthropic from "@lobehub/icons/es/Anthropic";
import Azure from "@lobehub/icons/es/Azure";
import BaiduCloud from "@lobehub/icons/es/BaiduCloud";
import Baseten from "@lobehub/icons/es/Baseten";
import Bedrock from "@lobehub/icons/es/Bedrock";
import Cerebras from "@lobehub/icons/es/Cerebras";
import Claude from "@lobehub/icons/es/Claude";
import Cloudflare from "@lobehub/icons/es/Cloudflare";
import Codex from "@lobehub/icons/es/Codex";
import Cohere from "@lobehub/icons/es/Cohere";
import Cursor from "@lobehub/icons/es/Cursor";
import DeepSeek from "@lobehub/icons/es/DeepSeek";
import Devin from "@lobehub/icons/es/Devin";
import Doubao from "@lobehub/icons/es/Doubao";
import Fireworks from "@lobehub/icons/es/Fireworks";
import Gemini from "@lobehub/icons/es/Gemini";
import GeminiCLI from "@lobehub/icons/es/GeminiCLI";
import GithubCopilot from "@lobehub/icons/es/GithubCopilot";
import GmiCloud from "@lobehub/icons/es/GmiCloud";
import Google from "@lobehub/icons/es/Google";
import Grok from "@lobehub/icons/es/Grok";
import Groq from "@lobehub/icons/es/Groq";
import HuggingFace from "@lobehub/icons/es/HuggingFace";
import Hunyuan from "@lobehub/icons/es/Hunyuan";
import InternLM from "@lobehub/icons/es/InternLM";
import KiloCode from "@lobehub/icons/es/KiloCode";
import Kimi from "@lobehub/icons/es/Kimi";
import Meta from "@lobehub/icons/es/Meta";
import Microsoft from "@lobehub/icons/es/Microsoft";
import Minimax from "@lobehub/icons/es/Minimax";
import Mistral from "@lobehub/icons/es/Mistral";
import Moonshot from "@lobehub/icons/es/Moonshot";
import Novita from "@lobehub/icons/es/Novita";
import Nvidia from "@lobehub/icons/es/Nvidia";
import Ollama from "@lobehub/icons/es/Ollama";
import OpenAI from "@lobehub/icons/es/OpenAI";
import OpenCode from "@lobehub/icons/es/OpenCode";
import OpenRouter from "@lobehub/icons/es/OpenRouter";
import Perplexity from "@lobehub/icons/es/Perplexity";
import Qwen from "@lobehub/icons/es/Qwen";
import Sakana from "@lobehub/icons/es/Sakana";
import SenseNova from "@lobehub/icons/es/SenseNova";
import SiliconCloud from "@lobehub/icons/es/SiliconCloud";
import Spark from "@lobehub/icons/es/Spark";
import Stepfun from "@lobehub/icons/es/Stepfun";
import Together from "@lobehub/icons/es/Together";
import Upstage from "@lobehub/icons/es/Upstage";
import Venice from "@lobehub/icons/es/Venice";
import Vercel from "@lobehub/icons/es/Vercel";
import VertexAI from "@lobehub/icons/es/VertexAI";
import Volcengine from "@lobehub/icons/es/Volcengine";
import Wafer from "@lobehub/icons/es/Wafer";
import Wenxin from "@lobehub/icons/es/Wenxin";
import Windsurf from "@lobehub/icons/es/Windsurf";
import XAI from "@lobehub/icons/es/XAI";
import XiaomiMiMo from "@lobehub/icons/es/XiaomiMiMo";
import Yi from "@lobehub/icons/es/Yi";
import ZenMux from "@lobehub/icons/es/ZenMux";
import Zhipu from "@lobehub/icons/es/Zhipu";
import type { ReactNode } from "react";
import { memo } from "react";
import { useBrandIconStyle } from "../lib/brand-icon-style";

/**
 * Provider → Lobe Icons brand component mapping. Renders the brand logo
 * (Mono variant) for known providers, or an initials chip derived from
 * the provider name when it is unknown/custom. Used in the model selector
 * capsule segment, the filter rail and the model menu rows.
 *
 * Memoised: a catalog list mounts one per row, and re-rendering a row must not
 * re-run the preference store read behind every brand mark.
 *
 * Resolution is two-layer: exact provider name first (covers every provider
 * in the bundled catalog that has a Lobe brand), then a model-id pattern
 * fallback so custom providers (models.yml) and bare SKUs that carry no
 * family token (e.g. kimi-code's `k3`/`k3-256k`) still resolve.
 *
 * @param provider - The WireModel.provider string (e.g. "openai", "opencode-go").
 * @param modelId - The WireModel.id string; used as a secondary match when the
 *                  provider is not in the known map.
 * @param size - Icon size in px (default 14).
 */
export const ModelBrandIcon = memo(function ModelBrandIcon({
	provider,
	modelId,
	size = 14,
}: {
	provider: string;
	modelId: string;
	size?: number;
}): ReactNode {
	const style = useBrandIconStyle();
	const pair = brandFor(provider, modelId);
	const BrandIcon = style === "color" ? (pair?.color ?? pair?.mono) : pair?.mono;
	if (BrandIcon) return <BrandIcon size={size} className="flex-shrink-0" />;
	// Unknown/custom provider: an initials chip derived from the provider
	// name instead of one generic glyph shared by every custom provider —
	// in the rail the letters are the only identity a custom entry has.
	// (The pattern fallback above already claimed every model-id family
	// token, so what reaches here is genuinely unbranded.)
	return (
		<span
			className="gui-model-brand-initials"
			style={{ width: size, height: size, fontSize: Math.max(8, Math.round(size * 0.58)) }}
			aria-hidden="true"
		>
			{providerInitials(provider)}
		</span>
	);
});

/** Whether a provider/model pair resolves to a real brand glyph in the
 *  catalog above — the exact predicate `ModelBrandIcon` falls back from.
 *  Corner-disc hosts (the provider model badge on bot faces) gate on this
 *  so an unbranded provider renders no disc instead of an initials chip
 *  pretending to be a brand. */
export function hasBrandIcon(provider: string, modelId: string): boolean {
	return brandFor(provider, modelId) !== null;
}

/** Up to two initials from a provider name: first letter of the first two
 *  separator-delimited words, uppercased ("my-provider" → "MP", "acme" →
 *  "A"). A name with no separators (incl. CJK) contributes its first
 *  character. Empty/degenerate names fall back to "?". */
export function providerInitials(provider: string): string {
	const parts = provider
		.trim()
		.split(/[\s\-_/.]+/)
		.filter(Boolean);
	if (parts.length === 0) return "?";
	const initials = parts
		.slice(0, 2)
		.map(part => [...part][0] ?? "")
		.join("");
	return initials ? initials.toLocaleUpperCase() : "?";
}

type BrandComponent = (props: { size?: number; className?: string }) => ReactNode;
interface BrandPair {
	mono: BrandComponent;
	color?: BrandComponent;
}

/** A default deep import is the Mono component; `.Color` is on the same function. */
function pair(component: unknown): BrandPair {
	const mono = component as BrandComponent;
	const colour = (component as { Color?: unknown }).Color;
	return colour ? { mono, color: colour as BrandComponent } : { mono };
}

/**
 * The Grok Bot mark — path data ported from OpenMausBot's `GrokBotMark`
 * (src/components/GrokBotMark.tsx, Apache-2.0), itself traced from the
 * symbol in the "Grok Bot" wordmark on x.ai's public share pages. Kept as
 * a local component because no Lobe icon carries this mark (theirs is the
 * xAI Grok glyph, a different product's identity).
 */
const GROK_BOT_MARK_PATH =
	"M69.7784 34.9999C69.7784 39.871 68.7523 44.7296 66.7851 49.1832C64.9333 53.3744 62.2559 57.1874 58.9467 60.3483C55.8445 63.3119 52.1983 65.6915 48.2409 67.3356C44.5469 68.8705 40.5934 69.7611 36.6016 69.9583C32.8943 70.1403 29.1612 69.7256 25.5837 68.7326C22.2821 67.8153 19.1179 66.4087 16.2238 64.5701C6.14513 58.167 0 46.9674 0 34.9999C0 30.1288 1.0261 25.2701 2.99334 20.8165C7.82793 9.87552 17.9696 2.13463 29.7702 0.378474C33.1587 -0.126158 36.6197 -0.126158 40.0082 0.378474C43.6802 0.925238 47.2606 2.06281 50.5756 3.73662C54.1464 5.5397 57.4013 7.96136 60.157 10.8656C63.1112 13.9777 65.4831 17.6355 67.122 21.6056C68.8707 25.8408 69.7784 30.416 69.7784 34.9999ZM45.0815 25.5794C45.4136 26.1492 45.6484 26.7544 45.7315 27.4122C46.0379 29.8319 44.3112 32.0065 41.8829 32.2163C41.3665 32.2613 40.8425 32.2134 40.3414 32.0803C39.3229 31.8093 38.4123 31.185 37.7852 30.3366C37.496 29.9449 37.2574 29.5121 36.9996 29.1013C35.8351 27.2465 34.6239 25.4224 33.361 23.6346C32.9707 23.0802 32.5745 22.5296 32.1727 21.9829C31.8825 21.5864 31.5647 21.2024 31.347 20.7581C30.8163 19.679 30.845 18.3997 31.4282 17.3473C32.7244 15.008 36.0136 14.5091 38.1575 15.9273C38.8008 16.3534 39.2408 16.9404 39.6904 17.5532C40.0417 18.031 40.3881 18.5117 40.7308 18.9953C41.7388 20.4163 42.7133 21.8603 43.6583 23.3234C44.1403 24.0694 44.6348 24.8124 45.0815 25.5794ZM60.3288 19.2126C60.6056 19.7766 60.8261 20.3636 60.933 20.9851C61.1697 22.3515 60.786 24.0856 59.1232 24.1718C58.8398 24.1862 58.5553 24.1469 58.2814 24.0732C57.8595 23.9583 57.4624 23.762 57.0968 23.5216C56.2464 22.9634 55.5515 22.1686 55.0418 21.2905C54.8432 20.9468 54.6724 20.5867 54.4853 20.2363C54.1951 19.6905 53.8925 19.1514 53.5795 18.618C52.2536 16.3677 50.7092 14.2956 49.0159 12.3134C48.2838 11.4564 47.2348 9.80561 48.1426 8.71974C48.5234 8.26395 49.1429 8.11553 49.7118 8.11457C50.8963 8.11361 52.0685 8.64601 53.0306 9.30194C54.2037 10.1034 55.0971 11.2448 55.9667 12.3537C57.6323 14.4775 59.1385 16.7843 60.3288 19.2126Z";

function GrokBotMark({ size = 16, className }: { size?: number; className?: string }): ReactNode {
	return (
		<svg width={size} height={size} viewBox="0 0 70 70" className={className} fill="currentColor" aria-hidden="true">
			<path fillRule="evenodd" clipRule="evenodd" d={GROK_BOT_MARK_PATH} />
		</svg>
	);
}

/** Map a provider (or model id) to a Lobe Icons brand component, or null. */
function brandFor(provider: string, modelId: string): BrandPair | null {
	// 1. Exact provider name match
	const exact = PROVIDER_MAP.get(provider.toLowerCase().trim());
	if (exact) return exact;

	// 2. Fallback: match by model id patterns (custom providers, bare SKUs)
	const model = modelId.toLowerCase();
	if (model.includes("claude")) return pair(Claude);
	if (model.includes("gpt") || model.includes("o1") || model.includes("o3") || model.includes("o4"))
		return pair(OpenAI);
	if (model.includes("gemini")) return pair(Gemini);
	if (model.includes("grok")) return pair(Grok);
	if (model.includes("deepseek")) return pair(DeepSeek);
	if (model.includes("qwen") || model.includes("qwq") || model.includes("qvq")) return pair(Qwen);
	// kimi-code serves bare SKUs (`k3`, `k3-256k`) with no family token in the id.
	if (model.includes("kimi") || model.includes("moonshot") || /^k[23](?:\.\d)?(?:-|$)/.test(model)) return pair(Kimi);
	if (model.includes("glm")) return pair(Zhipu);
	if (/^step[-_.]/.test(model)) return pair(Stepfun);
	if (model.includes("minimax") || model.includes("abab")) return pair(Minimax);
	if (model.includes("mimo")) return pair(XiaomiMiMo);
	if (model.includes("hunyuan") || model.includes("hy3")) return pair(Hunyuan);
	if (model.includes("llama")) return pair(Meta);
	if (
		model.includes("mistral") ||
		model.includes("mixtral") ||
		model.includes("codestral") ||
		model.includes("magistral") ||
		model.includes("devstral") ||
		model.includes("pixtral")
	)
		return pair(Mistral);
	if (model.includes("doubao")) return pair(Doubao);
	if (model.includes("ernie") || model.includes("wenxin")) return pair(Wenxin);
	if (/(^|[/_])yi[-_.]/.test(model)) return pair(Yi);
	if (model.includes("internlm")) return pair(InternLM);
	if (model.includes("sensenova")) return pair(SenseNova);
	if (model.includes("cohere") || /(^|[/_])command[-_.+]/.test(model)) return pair(Cohere);
	if (model.includes("nemotron")) return pair(Nvidia);
	if (/(^|[/_])phi[-_.]/.test(model)) return pair(Microsoft);
	if (/(^|[/_])solar[-_.]/.test(model)) return pair(Upstage);

	return null;
}

const PROVIDER_MAP = new Map<string, BrandPair>([
	["agnes", pair(AgnesAI)],
	["agnes-global", pair(AgnesAI)],
	["alibaba", pair(Alibaba)],
	["alibaba-coding-plan", pair(Alibaba)],
	["alibaba-token-plan", pair(Alibaba)],
	["amazon-bedrock", pair(Bedrock)],
	["anthropic", pair(Anthropic)],
	["azure", pair(Azure)],
	["baseten", pair(Baseten)],
	["bedrock-mantle", pair(Bedrock)],
	["cerebras", pair(Cerebras)],
	["claude", pair(Claude)],
	// Codex has its own Lobe asset (verified ≠ OpenAI's path data, #W351):
	// the source key takes the dedicated component, as SOURCE_BRANDS does.
	// `openai-codex` below stays on OpenAI — that key names the provider.
	["codex", pair(Codex)],
	["cloudflare-ai-gateway", pair(Cloudflare)],
	["cursor", pair(Cursor)],
	["deepseek", pair(DeepSeek)],
	["devin", pair(Devin)],
	["doubao", pair(Doubao)],
	["fireworks", pair(Fireworks)],
	["gemini", pair(Gemini)],
	["github-copilot", pair(GithubCopilot)],
	["gmi-cloud", pair(GmiCloud)],
	["google", pair(Google)],
	["google-antigravity", pair(Google)],
	["google-gemini-cli", pair(GeminiCLI)],
	["google-vertex", pair(VertexAI)],
	["grok", pair(Grok)],
	["grokbot", pair(GrokBotMark)],
	["groq", pair(Groq)],
	["huggingface", pair(HuggingFace)],
	["hunyuan", pair(Hunyuan)],
	["kilo", pair(KiloCode)],
	["kimi", pair(Kimi)],
	["kimi-code", pair(Kimi)],
	["meta", pair(Meta)],
	["minimax", pair(Minimax)],
	["minimax-cn", pair(Minimax)],
	["minimax-code", pair(Minimax)],
	["minimax-code-cn", pair(Minimax)],
	["mistral", pair(Mistral)],
	["moonshot", pair(Moonshot)],
	["novita", pair(Novita)],
	["nvidia", pair(Nvidia)],
	["ollama", pair(Ollama)],
	["ollama-cloud", pair(Ollama)],
	["openai", pair(OpenAI)],
	["openai-codex", pair(OpenAI)],
	["opencode", pair(OpenCode)],
	["opencode-go", pair(OpenCode)],
	["opencode-zen", pair(OpenCode)],
	["openrouter", pair(OpenRouter)],
	["perplexity", pair(Perplexity)],
	["qianfan", pair(BaiduCloud)],
	["qwen", pair(Qwen)],
	["qwen-portal", pair(Qwen)],
	["sakana", pair(Sakana)],
	["siliconcloud", pair(SiliconCloud)],
	["siliconflow", pair(SiliconCloud)],
	["spark", pair(Spark)],
	["stepplan", pair(Stepfun)],
	["stepplan-global", pair(Stepfun)],
	["together", pair(Together)],
	["venice", pair(Venice)],
	["vercel-ai-gateway", pair(Vercel)],
	["vertexai", pair(VertexAI)],
	["volcengine", pair(Volcengine)],
	["wafer-serverless", pair(Wafer)],
	["windsurf", pair(Windsurf)],
	["xai", pair(XAI)],
	["xai-oauth", pair(XAI)],
	["xiaomi", pair(XiaomiMiMo)],
	["xiaomi-token-plan-ams", pair(XiaomiMiMo)],
	["xiaomi-token-plan-cn", pair(XiaomiMiMo)],
	["xiaomi-token-plan-sgp", pair(XiaomiMiMo)],
	["zai", pair(Zhipu)],
	["zenmux", pair(ZenMux)],
	["zhipu", pair(Zhipu)],
	["zhipu-coding-plan", pair(Zhipu)],
]);
