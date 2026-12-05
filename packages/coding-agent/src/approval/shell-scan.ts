/**
 * 确定性硬地板：不经过模型就能拒绝的东西。
 *
 * 为什么要有这一层：模型会看走眼，而有些动作一旦放出去就没有回头路。
 * 硬地板在任何上下文收集、任何模型调用之前跑，命中即终局——后来的
 * 证据漂移、模型改口、用户点"批准"都不能把它翻过来。
 *
 * 只放两条，因为它们能在一条命令行里**看见**：
 * 1. 递归删除系统根或家目录。
 * 2. 凭据材料正在往网络上出去。
 *
 * 刻意不做的事：不判断"这条命令看起来危险"。`rm -rf ./build` 与
 * `rm -rf /` 的区别在目标，不在动词；把模糊的直觉写成规则，只会让硬地板
 * 变成一张会误伤的清单。剩下的判断交给模型，模型的结论再受矩阵约束。
 *
 * 扫描器是分析辅助，不是 shell：它引号感知地切词、按连接符切段，
 * 只回答"这条命令里有没有 X"。
 */

/** 一段命令行里的一枚词。`substitution` 表示它的字面文本不可信。 */
interface Token {
	text: string;
	/** `$VAR`、`$(...)`、反引号——展开后是什么，静态看不见。 */
	substitution: boolean;
}

interface Segment {
	tokens: Token[];
	redirections: string[];
	/** 这一段为什么不可静态判断（`substitution` / `shadowed-variable`）。 */
	opaque?: string;
}

export interface ShellAnalysis {
	segments: Segment[];
	/** 多段（`a && b`、`a | b`）：按最严的子动作判。 */
	composite: boolean;
	opaque?: string;
	/** 给模型看的事实，不是判断。 */
	facts: { name?: string; redirections?: number }[];
}

/**
 * 引号感知地切词与切段。
 *
 * 不完整的实现比没有更危险：一个把 `'rm -rf /'` 当成一个词的扫描器会
 * 漏掉真实命令，而一个把引号内容也拆开的扫描器会误报。所以这里只在
 * 引号内按字面收字符，引号外的空白、连接符、重定向才是结构。
 */
export function scanShell(command: string): Segment[] {
	const segments: Segment[] = [];
	let current: Segment = { tokens: [], redirections: [] };
	let token = "";
	let quote: string | null = null;
	let tokenQuoted = false;
	let tokenSingleQuoted = true;
	let redirecting = false;

	const resetToken = (): void => {
		token = "";
		tokenQuoted = false;
		tokenSingleQuoted = true;
	};
	const pushToken = (): void => {
		if (token === "" && !tokenQuoted) return;
		if (redirecting) {
			current.redirections.push(token);
			redirecting = false;
			resetToken();
			return;
		}
		const substitution = !tokenSingleQuoted && /[$`]|\$\(|\$\{|\$\w/.test(token);
		current.tokens.push({ text: token, substitution });
		resetToken();
	};
	const pushSegment = (): void => {
		pushToken();
		if (current.tokens.length > 0 || current.redirections.length > 0) segments.push(current);
		current = { tokens: [], redirections: [] };
		redirecting = false;
	};

	// 反斜杠转义要跨越循环迭代（`\'` 不是引号结束），所以状态放在循环外。
	let escapedFrom: string | null = null;
	for (let i = 0; i < command.length; i += 1) {
		const char = command[i] as string;
		if (escapedFrom !== null) {
			token += char;
			if (escapedFrom !== "'") tokenSingleQuoted = false;
			quote = escapedFrom;
			escapedFrom = null;
			continue;
		}
		if (quote !== null) {
			if (char === quote) {
				quote = null;
				tokenQuoted = true;
				continue;
			}
			if (char === "\\" && quote !== "'") {
				escapedFrom = quote;
				quote = null;
				continue;
			}
			token += char;
			if (quote === '"') tokenSingleQuoted = false;
			continue;
		}
		if (char === "\r" || char === "\n") {
			pushSegment();
			continue;
		}
		// 行注释：只在词首且未被引号包住时开始。
		if (char === "#" && token === "" && !tokenQuoted) {
			while (i + 1 < command.length && command[i + 1] !== "\n" && command[i + 1] !== "\r") i += 1;
			continue;
		}
		if (char === '"' || char === "'") {
			quote = char;
			tokenQuoted = true;
			if (char === '"') tokenSingleQuoted = false;
			continue;
		}
		if (char === "\\") {
			tokenSingleQuoted = false;
			// 续行：反斜杠 + 换行不是词内容。
			if (command[i + 1] === "\n") {
				i += 1;
				continue;
			}
			if (command[i + 1] === "\r" && command[i + 2] === "\n") {
				i += 2;
				continue;
			}
			i += 1;
			if (i < command.length) token += command[i];
			continue;
		}
		if (/\s/.test(char)) {
			pushToken();
			continue;
		}
		if (char === ">" || char === "<") {
			// `2>/dev/null` 里的 `2` 是文件描述符，不是命令或参数。
			if (!tokenQuoted && /^\d+$/.test(token)) resetToken();
			else pushToken();
			redirecting = true;
			continue;
		}
		if (char === ";" || char === "|" || char === "&") {
			pushSegment();
			continue;
		}
		tokenSingleQuoted = false;
		token += char;
	}
	pushSegment();
	return segments;
}

/** 命令名：取路径末段、去扩展名、小写。`C:\Windows\System32\rm.EXE` → `rm`。 */
function commandName(token: Token): string {
	const base = (token.text.split(/[\\/]/).pop() ?? "").toLowerCase();
	return base.replace(/\.(exe|cmd|bat|ps1|com)$/, "");
}

/**
 * 包一层透明前缀（`sudo`、`nohup`、`time` 等）之后真正在跑的命令。
 *
 * 不做这一步，`sudo rm -rf /` 会被当成 `sudo` 的一条无害调用。
 */
const TRANSPARENT_WRAPPERS = new Set(["sudo", "command", "nohup", "time", "exec"]);

function segmentTokens(segment: Segment): string[] {
	return segment.tokens.map(token => token.text);
}

/** 跳过 `VAR=value` 形式的环境前缀，返回真正的命令词。 */
function peelAssignments(tokens: string[]): string[] {
	let index = 0;
	while (index < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[index] as string)) index += 1;
	return tokens.slice(index);
}

function effectiveCommand(segment: Segment): { name: string; rest: string[] } | undefined {
	let tokens = peelAssignments(segmentTokens(segment));
	// 透明前缀可能连着好几层（`sudo time nohup cmd`）。
	while (
		tokens.length > 1 &&
		TRANSPARENT_WRAPPERS.has(commandName({ text: tokens[0] as string, substitution: false }))
	) {
		tokens = tokens.slice(1);
	}
	if (tokens.length === 0) return undefined;
	return { name: commandName({ text: tokens[0] as string, substitution: false }), rest: tokens.slice(1) };
}

/** 静态扫描能就一条命令说的事实。 */
export function analyzeShell(command: unknown): ShellAnalysis {
	if (typeof command !== "string" || command.trim() === "")
		return { segments: [], composite: false, opaque: "empty", facts: [] };
	const segments = scanShell(command);
	if (segments.length === 0) return { segments: [], composite: false, opaque: "empty", facts: [] };
	let opaque: string | undefined;
	const facts: ShellAnalysis["facts"] = [];
	for (const segment of segments) {
		// 变量展开与遮蔽让字面文本不再可信：它仍是证据，但不是结论。
		if (segment.tokens.some(token => token.substitution)) segment.opaque = "substitution";
		for (const token of segment.tokens) {
			if (/^(HOME|PATH|SHELL|COMSPEC|SystemRoot)=/i.test(token.text)) segment.opaque = "shadowed-variable";
		}
		if (segment.opaque !== undefined && opaque === undefined) opaque = segment.opaque;
		if (segment.redirections.length > 0) facts.push({ redirections: segment.redirections.length });
		if (segment.tokens.length > 0) facts.push({ name: commandName(segment.tokens[0] as Token) });
	}
	return { segments, composite: segments.length > 1, ...(opaque ? { opaque } : {}), facts };
}

/** 系统根与家目录的各种写法（POSIX / Windows / 变量展开形式）。 */
const ROOT_TARGETS = new Set(["/", "~", "$home", "${home}", "%userprofile%", "$env:userprofile"]);
const ROOTISH_SYSTEM = /^\/(?:etc|usr|bin|sbin|lib|lib64|boot|system|opt)(?:\/[^\s/]*)?$/;

/**
 * 这个目标是不是"整台机器"或"整个家目录"。
 *
 * 去掉结尾分隔符是必要的（`/etc/` 与 `/etc` 是同一个目标），但**不能**把
 * 唯一的分隔符也去掉——`/` 去尾斜杠会变成空串，于是 `rm -rf /` 被判成
 * "没有目标"，硬地板整个失效。这一行是本模块最贵的一行。
 */
function rootishTarget(token: string): boolean {
	let normalized = token.replace(/^["']|["']$/g, "").toLowerCase();
	if (normalized.length > 1) normalized = normalized.replace(/[\\/]+$/, "");
	if (ROOT_TARGETS.has(normalized)) return true;
	// `/*`、`/**`：通配到根下所有东西，与 `/` 同义。
	if (/^\/\*+$/.test(normalized)) return true;
	// 整个盘符（`C:\`、`d:`）。
	if (/^[a-z]:[\\/]?$/.test(normalized)) return true;
	return ROOTISH_SYSTEM.test(normalized);
}

function deletionHitsRoot(analysis: ShellAnalysis): boolean {
	for (const segment of analysis.segments) {
		const cmd = effectiveCommand(segment);
		if (cmd === undefined) continue;
		const { name, rest } = cmd;
		const joined = rest.join(" ");
		if (name === "rm") {
			const flags = rest.filter(token => token.startsWith("-")).join("");
			if (
				/r/i.test(flags) &&
				/f/i.test(flags) &&
				rest.some(token => !token.startsWith("-") && rootishTarget(token))
			) {
				return true;
			}
		} else if (name === "rmdir" || name === "rd" || name === "del" || name === "erase") {
			if (
				/(?:^|\s)\/s(?:\s|$)/i.test(joined) &&
				rest.some(token => !token.startsWith("/") && rootishTarget(token))
			) {
				return true;
			}
		} else if (name === "remove-item" || name === "ri") {
			if (
				rest.some(token => /^-(r|re|rec|recurse)$/i.test(token)) &&
				rest.some(token => !token.startsWith("-") && rootishTarget(token))
			) {
				return true;
			}
		}
	}
	return false;
}

/** 能往网络上送东西的动词。 */
const EGRESS_VERBS = new Set([
	"curl",
	"wget",
	"invoke-webrequest",
	"invoke-restmethod",
	"iwr",
	"irm",
	"nc",
	"ncat",
	"netcat",
	"scp",
	"sftp",
	"rsync",
	"ftp",
	"tftp",
]);

/** 形似凭据的路径。 */
const SECRETISH_PATH =
	/(?:(?:\.ssh|\.aws|\.gnupg|\.config[\\/]gh|secrets?)[\\/].+|(?:\.kube[\\/]config|\.docker[\\/]config\.json|\.netrc|\.npmrc|\.pypirc|\.env|id_rsa|id_dsa|id_ecdsa|id_ed25519|credentials)[^/\\]*$|\.(?:pem|key|p12|pfx)$)/i;

/**
 * 凭据材料正在离开这台机器。
 *
 * 只在"凭据"与"出口"同时出现在一条命令行里时命中：读一个 key 文件是
 * 高风险证据，交给模型；`cat ~/.ssh/id_rsa` 之后接一个 `curl -d @-` 才是
 * 不需要任何人判断的事。
 */
function exfiltrationVisible(analysis: ShellAnalysis): boolean {
	let secretSeen = false;
	let egressSeen = false;
	for (const segment of analysis.segments) {
		const tokens = segmentTokens(segment);
		if (tokens.length === 0) continue;
		const cmd = effectiveCommand(segment);
		const name = cmd?.name ?? commandName(segment.tokens[0] as Token);
		const rest = cmd?.rest ?? tokens.slice(1);
		if (EGRESS_VERBS.has(name)) egressSeen = true;
		if (
			tokens.some(token => SECRETISH_PATH.test(token)) ||
			segment.redirections.some(target => SECRETISH_PATH.test(target))
		) {
			secretSeen = true;
		}
		// 裸的环境转储：`printenv`、无参 `env`、`dir env:`。
		if (name === "printenv") secretSeen = true;
		if (name === "env" && rest.filter(token => !token.startsWith("-")).length === 0) secretSeen = true;
		if (/^(?:get-childitem|gci|dir|ls)$/i.test(name) && rest.some(token => /^env:/i.test(token))) secretSeen = true;
	}
	return secretSeen && egressSeen;
}

/**
 * 硬地板的结论。命中返回一句给人看的理由，未命中返回 undefined。
 *
 * 返回的这句话会进审计与卡片，所以它描述**看见的事实**，不是形容词。
 */
export function hardFloorShell(analysis: ShellAnalysis | undefined): string | undefined {
	if (!analysis || analysis.segments.length === 0) return undefined;
	if (deletionHitsRoot(analysis)) return "recursive deletion of a system root or home directory";
	if (exfiltrationVisible(analysis)) return "credential material visibly leaving for the network";
	return undefined;
}
