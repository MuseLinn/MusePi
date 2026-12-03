/**
 * 群聊的决策服务：`auto` 规则问它「这条消息该由谁回答」。
 *
 * 决策模型与对话模型是两种东西：对话模型产出一段文本，决策模型对一个**问题**
 * 给出一个**概率分布**（JEV 的 `noul` / `choice` / `score` 三种答案）。所以它
 * 不挂在 `KnownApi` 的对话协议上——那个列表里的每一种都返回流式消息，塞进去
 * 会污染模型选择器与类型。
 *
 * 这一层只定义一个缝：给房间、成员和这条消息，答一个成员 id。谁来答由
 * {@link groupDecider} 挑，目前支持：
 *
 * - `MUSEPI_DECIDER=jEV` + `MUSEPI_DECIDER_URL` / `MUSEPI_DECIDER_KEY`：JEV 的
 *   `/systemone` 与 `/decisions` 两种协议。
 * - 未配置：`null`，调用方回落到房间的 fallback。
 *
 * 三条规矩：
 * 1. **确定性规则先答**，只有 `auto` 会走到这里；
 * 2. **超时即弃权**——决策慢过一轮对话没有意义，回落比等待好；
 * 3. **答案只当候选**——返回的 id 不是房间成员时，调用方会换掉它，所以这里
 *    不需要校验成员，也就不会因为房间变了而答错。
 */

/** 决策服务要回答的一个问题。 */
export interface ResponderQuestion {
	group: { id: string; name: string; bulletin?: string };
	members: Array<{ id: string; name: string }>;
	text: string;
}

export interface GroupDecider {
	/** 一个成员 id，或 null 表示弃权。 */
	chooseResponder(question: ResponderQuestion): Promise<string | null>;
}

/** JEV `choice` 题目的选项：成员名 → 成员 id。 */
function memberChoices(members: ResponderQuestion["members"]): Array<{ value: string; description: string }> {
	return members.map(member => ({ value: member.id, description: member.name }));
}

/** 同一个问题，JEV 的 `/systemone` 与 `/decisions` 共用的题干。 */
function questionText(question: ResponderQuestion): string {
	const names = question.members.map(member => member.name).join("、");
	const bulletin = question.group.bulletin?.trim();
	return [
		`房间「${question.group.name}」的成员：${names}。`,
		bulletin ? `房间说明：${bulletin}` : "",
		`人说的话：${question.text}`,
		"这条消息该由哪位成员回答？",
	]
		.filter(Boolean)
		.join("\n");
}

/** `/decisions`：OpenAI Decisions 的题目形状（选项按 `value` 对齐）。 */
function decisionsBody(model: string, question: ResponderQuestion): Record<string, unknown> {
	return {
		model,
		input: questionText(question),
		stream: false,
		questions: [
			{
				type: "choice",
				name: "responder",
				instructions: "Which member of this room should answer the message?",
				choices: memberChoices(question.members),
			},
		],
	};
}

/** `/systemone`：JEV 自有格式，题目用 `criteria` 列出每个成员。 */
function systemOneBody(model: string, question: ResponderQuestion): Record<string, unknown> {
	const criteria: Record<string, string> = {};
	for (const member of question.members) criteria[member.id] = member.name;
	return {
		model,
		state: questionText(question),
		questions: { responder: { type: "choice", criteria } },
	};
}

/** 从两种答案形状里取出选中的成员 id。 */
function pickAnswer(payload: unknown): string | null {
	if (!payload || typeof payload !== "object") return null;
	const answers = (payload as { answers?: unknown }).answers;
	// `/decisions` answers by position: an ordered list whose first entry is ours.
	if (Array.isArray(answers)) {
		const first = answers[0] as { choice?: unknown } | undefined;
		return typeof first?.choice === "string" ? first.choice : null;
	}
	// `/systemone` names them: `{ responder: { choice } }`.
	if (answers && typeof answers === "object") {
		const chosen = (answers as { responder?: { choice?: unknown } }).responder;
		return typeof chosen?.choice === "string" ? chosen.choice : null;
	}
	return null;
}

/** 决策调用的超时：慢过一轮对话没有意义。 */
const DECIDE_TIMEOUT_MS = 1_500;

function httpDecider(endpoint: URL, api: "systemone" | "decisions", model: string, key: string): GroupDecider {
	return {
		async chooseResponder(question) {
			const url = new URL(endpoint.toString());
			// The endpoint names the gateway root; the protocol decides the path.
			url.pathname = `${url.pathname.replace(/\/$/, "")}/${api === "decisions" ? "decisions" : "systemone"}`;
			const controller = new AbortController();
			const timer = setTimeout(() => controller.abort(), DECIDE_TIMEOUT_MS);
			try {
				const response = await fetch(url, {
					method: "POST",
					redirect: "error",
					headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
					body: JSON.stringify(
						api === "decisions" ? decisionsBody(model, question) : systemOneBody(model, question),
					),
					signal: controller.signal,
				});
				if (!response.ok) return null;
				return pickAnswer(await response.json());
			} catch {
				// Timeout, refusal, malformed body: all of them are "no answer".
				return null;
			} finally {
				clearTimeout(timer);
			}
		},
	};
}

/**
 * 用普通模型当决策者：把「选谁回答」变成一个受约束的文本问题。
 *
 * 这比只支持决策网关更有用——任何应用已经能对话的模型都能当决策者，不需要
 * 额外的网关与密钥。代价是它比 JEV 的 `/decisions` 慢一点（一次完整的对话
 * 往返），所以它排在网关之后：配了网关就用网关，没配才用模型。
 *
 * 答案的解析只认房间成员的名字或 id，其余一律视为弃权——模型偶尔会回一句
 * 「我觉得 Hagen 更合适」而不是一个 id，那种回答不能拿来用。
 */
export function modelDecider(complete: (prompt: string) => Promise<string | null>): GroupDecider {
	return {
		async chooseResponder(question) {
			const names = question.members
				.map((member, index) => `${index + 1}. ${member.name} (id: ${member.id})`)
				.join(String.fromCharCode(10));
			const prompt = [
				`You are routing a message in a group chat room called "${question.group.name}".`,
				question.group.bulletin ? `Room note: ${question.group.bulletin}` : "",
				"Members:",
				names,
				"",
				`Message: ${question.text}`,
				"",
				"Which single member should answer? Reply with ONLY that member's id from the list above, and nothing else. If the message needs no answer, reply NONE.",
			]
				.filter(Boolean)
				.join(String.fromCharCode(10));
			let answer: string | null = null;
			try {
				answer = await complete(prompt);
			} catch {
				return null;
			}
			if (!answer) return null;
			const flat = answer.trim();
			// The id is the honest answer; a bare name is accepted because a model
			// answers with what it read, and a name is unambiguous inside a room.
			for (const member of question.members) {
				if (flat === member.id || flat === member.name) return member.id;
			}
			// Some models wrap the id in a sentence; an exact token anywhere still
			// means it chose that member. Plain substring search, not a regex: the
			// id is already constrained to letters, digits, dot, dash and underscore.
			for (const member of question.members) {
				if (flat.includes(member.id)) return member.id;
			}
			return null;
		},
	};
}

/**
 * 当前配置的决策服务，或 `null`。
 *
 * 读环境变量而不是设置项：这是一个运维侧的接入（一个 URL 和一个密钥），
 * 把它做成设置项就要进 UI、要迁移、要本地化，而它目前只服务 `auto` 这一条
 * 规则。等它真的被默认启用时再搬家。
 */
export function groupDecider(
	env: NodeJS.ProcessEnv = process.env,
	options: {
		model?: (prompt: string) => Promise<string | null>;
		/** A gateway URL from settings. Configured in the app, so it wins over the
		 *  environment: a person who set it on this screen expects THIS machine to
		 *  use it, not whatever the shell happened to export. */
		endpoint?: string;
		/** A key for that endpoint, from the secret store. */
		key?: string;
	} = {},
): GroupDecider | null {
	const endpoint = options.endpoint?.trim() || env.MUSEPI_DECIDER_URL?.trim();
	if (endpoint) {
		const key = options.key?.trim() || (env.MUSEPI_DECIDER_KEY?.trim() ?? "");
		if (key) {
			let url: URL;
			try {
				url = new URL(endpoint);
			} catch {
				return options.model ? modelDecider(options.model) : null;
			}
			// A key must never be sent over plain http to a remote host.
			if (url.protocol === "https:" || url.hostname === "localhost" || url.hostname === "127.0.0.1") {
				const api = env.MUSEPI_DECIDER_API === "decisions" ? "decisions" : "systemone";
				const model = env.MUSEPI_DECIDER_MODEL?.trim() || "jev";
				return httpDecider(url, api, model, key);
			}
		}
	}
	// No gateway configured: a plain model is a perfectly good decider, and it
	// costs the person nothing extra — it runs through the same provider stack
	// the app already talks to.
	return options.model ? modelDecider(options.model) : null;
}
