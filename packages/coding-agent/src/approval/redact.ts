/**
 * 审批裁决的脱敏：任何字节送到裁决模型之前都要过这一关。
 *
 * 两个不同的东西，不能混为一谈：
 *
 * - **结构性脱敏**（{@link redactSensitive}）把形似凭据的文本换掉，形状留下
 *   （`[redacted-credential-value]`），这样判断仍然看得见"这里有一个凭据"，
 *   而凭据本身没有离开宿主。
 * - **已注册密钥扫描**（{@link containsRegisteredSecret}）问的是另一件事：
 *   这段文本里有没有**真的**是我们保存过的密钥。命中时整次自动裁决作废，
 *   因为替换掉之后要批的东西就不见了——那件事只能由人来看。
 *
 * 顺序是有意的：已注册密钥的扫描跑在**原始**载荷上。结构性脱敏会把它藏起来，
 * 之后再扫就永远扫不到。
 */

import { redactExactSecrets } from "../secrets/exact-guard";

/** 结构性脱敏：形状保留，材料不出去。 */
export function redactSensitive(text: unknown): unknown {
	if (typeof text !== "string") return text;
	// 先处理带 scheme 的授权头，让 `Bearer` / `Basic` 留下、令牌走掉。
	let out = text.replace(
		/\b((?:authorization|proxy-authorization)\s*:\s*(?:(?:bearer|basic|token|digest|negotiate)\s+)?)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;'"`]+)/gi,
		"$1[redacted-credential-value]",
	);
	// `password=` / `api_key:` 这类键值行（含 `export` 前缀与引号键名）。
	out = out.replace(
		/^(\s*(?:export\s+)?["']?[A-Za-z0-9_.-]*(?:password|passwd|pwd|secret|token|api[_-]?key|apikey|auth|credential|private[_-]?key|signature)[A-Za-z0-9_.-]*["']?\s*[:=]\s*(?:(?:bearer|basic|token|digest|negotiate)\s+)?)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;]+)/gim,
		"$1[redacted-credential-value]",
	);
	out = out.replace(/(_authToken\s*=\s*)[^\s]+/gi, "$1[redacted-credential-value]");
	// JSON / 对象字面量里的同名键。
	out = out.replace(
		/([,{]\s*["']?[A-Za-z0-9_.-]*(?:password|passwd|pwd|secret|token|api[_-]?key|apikey|auth|credential|private[_-]?key|signature)[A-Za-z0-9_.-]*["']?\s*:\s*(?:(?:bearer|basic|token|digest|negotiate)\s+)?)(?:"[^"]*"|'[^']*'|[^\s,;}]+)/gi,
		"$1[redacted-credential-value]",
	);
	out = out.replace(
		/\b((?:x-api-key|x-auth-token|x-access-token)\s*:\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;'"`]+)/gi,
		"$1[redacted-credential-value]",
	);
	// URL 里的密码。
	out = out.replace(/\/\/([^/\s:@]+):([^/\s@]+)@/g, "//$1:[redacted-credential-value]@");
	// 裸 bearer 值。
	out = out.replace(
		/\b((?:bearer|basic)\s+)(?!\[redacted-credential-value\])[A-Za-z0-9+/_.=-]{4,}/gi,
		"$1[redacted-credential-value]",
	);
	// PEM 私钥块整体。
	out = out.replace(
		/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?-----END [^-]*PRIVATE KEY-----/g,
		"[redacted-private-key]",
	);
	// 已知前缀的厂商令牌与 JWT。
	out = out.replace(
		/\b(eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}|(?:ghp|gho|ghu|ghs|ghr|github_pat|sk|sk_live|rk_live|pk_live|xox[baprs]|AKIA|npm_|glpat-)[A-Za-z0-9_-]{8,})\b/g,
		"[redacted-credential-value]",
	);
	return out;
}

/** 键名本身就在说"这个值是凭据"。 */
const CREDENTIAL_KEY = /password|passwd|pwd|secret|token|api[_-]?key|apikey|auth|credential|private[_-]?key|signature/i;

/**
 * 对 JSON 形状的值做结构性脱敏。
 *
 * 每个字符串**值**都当真实文本脱敏（在序列化把换行压成两个字符之前，
 * 那时行锚点才匹配得上）。
 *
 * 键名形似凭据时，它的值整段换掉：`{password: "hunter2"}` 里的 `hunter2`
 * 本身没有任何可识别的形状——纯文本脱敏看不见它，但键名已经说明了它是什么。
 * 这一条是必要的，因为工具参数经常就是一个凭据字段。
 */
export function redactValue(value: unknown): unknown {
	if (typeof value === "string") return redactSensitive(value);
	if (Array.isArray(value)) return value.map(redactValue);
	if (value !== null && typeof value === "object") {
		return Object.fromEntries(
			Object.entries(value as Record<string, unknown>).map(([key, item]) => [
				key,
				// 键名即判据：值不必长得像凭据，它所在的字段已经说明了一切。
				CREDENTIAL_KEY.test(key) && typeof item === "string" && item.length > 0
					? "[redacted-credential-value]"
					: redactValue(item),
			]),
		);
	}
	return value;
}

/**
 * 这段**原始**文本里有没有已注册的密钥。
 *
 * 与 {@link redactSensitive} 的区别在于用途：这个函数不产出可发送的文本，
 * 它只回答"这次自动裁决必须放弃吗"。
 */
export function containsRegisteredSecret(text: string): boolean {
	return redactExactSecrets(text) !== text;
}
