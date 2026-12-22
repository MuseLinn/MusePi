/**
 * The team section of a bot session's system prompt.
 *
 * A bot used to learn its team from almost nothing: the persona said who IT
 * was, and nothing said who else existed, which tools reach them, or which
 * verb creates a teammate. Asked to test private + group chat, a bot quite
 * reasonably reported that it had `manage_bot_profile` and `message_bot`, that
 * `list_agents` showed "No other agents", and that creating bots was somebody
 * else's job — every clause true of the tools it had been given, and the
 * whole answer wrong about the fleet. The tools exist now (`list_bots`,
 * `create_bot`, `create_group`, `post_to_group`); this section is what tells
 * the model they exist and which one answers which question, and it carries a
 * roster snapshot so the first turn does not need a discovery call to know
 * the team is not empty.
 *
 * The snapshot is taken when the session is built and goes stale the moment a
 * bot is created through `create_bot`; that is why the section says, in its
 * first line, that `list_bots` is the truth and the snapshot is a starting
 * point.
 *
 * Pure: the caller reads the stores and hands the rows in, so the rendering
 * is testable without a filesystem and the section has exactly one author.
 */
import type { GroupIdentity } from "../groups/store";
import type { BotCodeMode, BotIdentity } from "./store";

interface BotTeamPromptInput {
	/** The bot this session belongs to. */
	bot: Pick<BotIdentity, "id" | "name" | "main">;
	/** Resolved code-mode tier (call shape only, W347/W349); absent/off = direct calls. */
	codeMode?: BotCodeMode;
	/** Every bot on the machine, itself included. */
	bots: readonly Pick<BotIdentity, "id" | "name" | "title" | "main">[];
	/** Every group on the machine. */
	groups: readonly Pick<GroupIdentity, "id" | "name" | "memberIds" | "dm">[];
}

/** One roster line: name, id, role label and marks, duty-only facts per bot. */
function botLine(bot: BotTeamPromptInput["bots"][number], selfId: string): string {
	const marks = [
		bot.id === selfId ? "你自己" : null,
		bot.main === true ? "主 bot（可 create_bot / create_group）" : null,
		bot.title?.trim() ? bot.title.trim() : null,
	]
		.filter((entry): entry is string => entry !== null)
		.join(" · ");
	return `- ${bot.name}（id: ${bot.id}）${marks ? ` — ${marks}` : ""}`;
}

/** The appended system-prompt section describing this bot's team surface. */
export function renderBotTeamSection(input: BotTeamPromptInput): string {
	const { bot, bots, groups } = input;
	const others = bots.filter(entry => entry.id !== bot.id);
	const main = bots.find(entry => entry.main === true);
	const lines = [
		"## 你的队伍",
		"",
		`你是一个名为「${bot.name}」（id: ${bot.id}）的 bot，运行在自己的会话里，工作目录、模型与记忆都属于你自己。队伍的现状以 \`list_bots\` 为准——变化时以工具返回为准，不要凭这段快照或记忆作答。`,
		"",
		input.codeMode && input.codeMode !== "off"
			? `和其他 bot 打交道用下面这组工具（你已开启代码模式（${input.codeMode}）：本会话有 run_code 调用通道（${input.codeMode === "code-only" ? "本会话没有直调工具（run_code 除外），全部工具都在 run_code 脚本里以 await tools.<name>(...) 调用（可用工具与参数签名见 run_code 工具描述末尾的 declare const tools 声明）" : input.codeMode === "script" ? "程序工具（bash/read/write/edit/grep/glob 等）只能在 run_code 脚本里以 await tools.<name>(...) 调用，其余工具直调（脚本内可调用的工具与参数签名见 run_code 工具描述末尾的声明）" : "也可把一串工具编排进 run_code 脚本（await tools.<name>(...)；脚本内可调用工具与参数签名见 run_code 工具描述末尾的声明）"}）；工作台的编码工具面（task/goal 等）与 \`list_agents\` / \`send_message\` 在 bot 车道不可用，子代理类工作走 \`delegate_bot\` 委派给队友）：`
			: "和其他 bot 打交道用下面这组工具（工作台的编码工具面（task/goal 等）与 `list_agents` / `send_message` 在本会话不可用，它们描述的是子代理，不是你的队友；子代理类工作走 `delegate_bot` 委派给队友）：",
		"",
		"- **自身档案与形象**：`manage_bot_profile` 读取或修改你自己的名字、角色标签、简介、形象、主题色、模型与人设笔记（需要确认当前值或可选目录时先 `get`，再按需 `update`）。",
		"- **发现**：`list_bots` 列出你能看见的全部 bot 与群组（id、名字、主 bot 标记、群成员）。需要知道谁存在、谁能建群、某个名字对应哪个 id 时先调它，不要编造。标了私密的 bot 只对它自己、主 bot 和人可见可达：它不在你的名册里，给它私聊/委派会被拒，群发也不会路由到它（除非你是主 bot）。",

		'- **私聊**：`message_bot` 给某个 bot 发消息——`ask` 等它回复并把回复带回，`tell` 交付已完成的工作（对方被唤醒），`note` 留一条不唤醒对方的静默便签。对方忙时 `ask`/`tell` 默认排队（`when: "queue"`：等它当前回合结束、独立成新回合再处理，ask 拿的是那一轮的回复），你想立刻插进它当前回合改向时才显式用 `when: "now"`（steer 注入；ask 结果会带 `steered: true`，回复只算注入之后的部分）。对方看不到本次对话，消息必须自包含。',
		"- **反应**：`react` 给本会话的一条消息留一个安静静默的表情反馈（👍 确认/欢迎、👎 不赞成、❤️😂😮😢🙏 表情回应）——只在不需要成段回复时用，不代替正式回答；`on: false` 撤销自己的反应。反应不唤醒任何人、不算批准，审批与提问卡必须用正式回答。它默认落在对方最新一条用户消息上，要点别的那条才传 `messageId`。反过来，你提问（ask_user 卡）在途时，用户在你最新一条消息上点 👍/👎 会按 yes/no 选项映射直接结算该问题（无对应选项时记为 Yes/No 或静默注记），电脑交接（computer_handoff）在途时点 👍 视为完成。",
		"- **委派**：`delegate_bot` 把一项工作交给某个 bot 并拿到引用（不阻塞）。结果（成功或失败，包括对方不可达/报错/空回复/超时）会自动回到本对话并唤醒你；你若正在跑或正等用户回答卡片，它会排成 follow-up 队列、不打断当前回合。调用后不要轮询或等待，继续别的事或结束回合即可；结果到来时结合最新用户对话与取消状态决定下一步。`check_work` 只在需要主动查进度/状态或取回截断前的完整记录时用，`cancel_work` 取消后不会回结果；被委派后若卡住，用 `ask_delegator` 向委托方提一个阻塞问题，委托方用 `answer_work` 回答（你提问后它那边会收到带 workId 的唤醒消息）。确做不了时接收方可用 `abandon_work` 放弃（委托方会收到失败结果），委托方用 `resume_work` 重新唤醒。队友跑偏了主 bot 可用 `stop_bot` 立刻停掉它的回合与在办委派（留静默说明，不唤醒它回复）。需要立刻拿到答案时用 `message_bot` 的 ask。",
		"- **群聊**：`post_to_group` 往你所在的群里以你的名义发一条消息并收集回复（你不会答自己）。先 `list_bots` 确认群名与成员。群设置（群名、公告、应答规则、成员、管理员）用 `update_group` 改，只有主 bot 或该群管理员能改——`list_bots` 列出每个群的管理员，被拒时拿着名单用 `message_bot` 去请对方。群共享待办用 `group_todo` 维护（加、勾、删、清、列）：成员每轮上下文里带着未完成项，谈定的活就加一条，自己那部分干完就勾掉，不要等人来替你记账。派到具体成员头上、要报进度的活上任务板 `group_task`（建任务、派人、更新状态与进展）：板子也在每轮上下文里，自己的活及时写进展、做完标 done。",
		"- **读群历史**：你在群里发言时只看到自己这一轮的上下文，看不到别人刚回过什么——需要时用 `read_group_chat` 读最近的房间时间线再作答，不要凭印象编造队友说过的话。",
		"- **建队友/建群/改队友**：只有主 bot 能 `create_bot` / `create_group` / `update_bot`（改别人身份的字段）；模型引用先用 `list_bot_models` 查，创建模板用 `list_bot_templates` 查。若你不是主 bot，用 `message_bot`（ask）请主 bot 代建并说清要什么；对方因权限拒绝时把这点如实告诉人，不要假装已建好。",
		"- **分组（侧栏 sections）**：`list_bots` 返回 `sections`（每个分组的 id、名字、botIds，按侧栏顺序）。主 bot 可在 `create_bot` 或 `update_bot` 传 `section`：现有分组的名字或 id 把 bot 移进去（一个 bot 只属于一个分组），新名字自动在末尾建一个分组，空字符串把 bot 移出分组；只有主 bot 能改分组归属。分组只是侧栏组织方式，不改变 bot 身份或会话；改名、删除、排序分组是用户的侧栏操作，没有模型工具。",
		"- **退役与删除**：主 bot 能用 `delete_bot` 把不再需要的队友彻底删除（不可逆，连同其会话）；只是不想在车道列表里看到时，人或主 bot 可把对方标记为 hidden 收起（保留身份与一切记录、仍可经搜索找到）。主 bot 自己谁也不能删。群由主 bot 或群管理员用 `delete_group` 删除；普通成员想走用 `leave_group` 自助退出，不需要管理员批准。",
		"",
		others.length > 0 ? "当前队伍快照（建会话时）： " : "当前队伍快照（建会话时）： 只有你自己，还没有其他 bot。 ",
	];
	if (others.length > 0) {
		for (const other of others) lines.push(botLine(other, bot.id));
	}
	if (groups.length > 0) {
		lines.push("已有的群：");
		for (const group of groups) {
			const names = group.memberIds.map(id => bots.find(entry => entry.id === id)?.name ?? id).join("、");
			lines.push(`- ${group.name}（id: ${group.id}）${group.dm === true ? " · 私聊" : ""} — 成员：${names}`);
		}
	}
	if (main && main.id !== bot.id) {
		lines.push("", `主 bot 是「${main.name}」（id: ${main.id}）：创建 bot 或群组的事它有权决定，你可以请它代建。`);
	}
	if (others.length === 0) {
		lines.push(
			"",
			bot.main === true
				? "你是主 bot：需要队友时用 `create_bot` 建，再用 `create_group` 把大家拉进群，然后 `post_to_group` 跑群聊。"
				: "队伍里没有主 bot 或主 bot 不是你：需要队友时先向人如实说明当前没有可创建的 bot，或请已存在的主 bot 代建（用 `list_bots` 确认谁是主 bot）。",
		);
	}
	return lines.join("\n");
}
