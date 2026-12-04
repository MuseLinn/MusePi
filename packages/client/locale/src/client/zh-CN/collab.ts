export const collab = {
	// ── Collab link ───────────────────────────────────────────────────────────
	"collab.invalidRelayUrlWithUrl": "无效的中继 URL：{url}",
	"collab.unsupportedRelayUrlSchemeWithScheme": "不支持的中继 URL 协议：{scheme}",
	"collab.relayLinkMustWss": "中继链接必须为 wss://（纯 ws:// 仅允许用于 localhost）",
	"collab.invalidCollabLinkWithUrl": "无效的远程访问链接：{url}",
	"collab.collabLinkMustContain": "链接格式不正确，请从电脑端重新复制",
	"collab.collabLinkMissingKey": "远程访问链接缺少 <key> 部分",
	"collab.collabLinkKeyMust": "远程访问链接密钥必须为 32（只读）或 48（完整）个 base64url 字节",
	"collab.browserCryptoUnavailable.info":
		"当前页面无法执行浏览器加密（需 https 或 localhost）。本机请访问 localhost:端口；跨机请使用远程访问公网隧道的 https 链接",
	"collab.plaintextSessionNot.info": "明文会话：未加密——同网段内的任何人都可以读取本会话",
	"Invalid relay URL: {url}": "无效的中继 URL：{url}",
	"Unsupported relay URL scheme: {scheme}": "不支持的中继 URL 协议：{scheme}",
	"relay link must be wss:// (plain ws:// is only allowed for localhost)":
		"中继链接必须是 wss://（明文 ws:// 仅允许 localhost）",
	"Invalid collab link: {url}": "无效的远程访问链接：{url}",
	"Collab link must contain a /r/<roomId> path": "链接格式不正确，请从电脑端重新复制",
	"Collab link is missing the <key> part": "远程访问链接缺少 <key> 部分",
	"Collab link key must be 32 (view) or 48 (full) base64url bytes":
		"远程访问链接密钥必须为 32（只读）或 48（完整）个 base64url 字节",
	"browser crypto unavailable on insecure http: use localhost or the tunnel wss link":
		"不安全的 http 下浏览器加密不可用：请用 localhost 或隧道的 wss 链接",
	"plaintext session: not encrypted — anyone on this network can read it":
		"明文会话：未加密——同一网络上任何人都能读取",
} as const;

/** Key union for the collab domain (source of truth). */
export type CollabKey = keyof typeof collab;
