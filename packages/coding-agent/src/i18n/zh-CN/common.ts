export const common = {
	// ── Common ───────────────────────────────────────────────
	// The approval dialog's two answers. Keys are the English source text, so the
	// same dialog reads correctly in either language without a second key set.
	Approve: "批准",
	Deny: "拒绝",
	// Approval prompt labels. The value after each colon is data (a tool name, a
	// command, a reason) and is never translated.
	"Allow tool": "允许工具",
	// Detail-line labels the tools emit (`Command: …`, `File: …`); only the label
	// is translated, the value after the colon is data.
	Command: "命令",
	File: "文件",
	Action: "操作",
	Agent: "子智能体",
	Name: "名称",
	Task: "任务",
	Path: "路径",
	Query: "查询",
	Tool: "工具",
	URL: "地址",
	Server: "服务器",
	Reason: "原因",
	"Origin: MCP server tool": "来源：MCP 服务器工具",
	"Allow computer use to access": "允许电脑操作访问",
	"Allow for this session": "仅本次会话允许",
	"Always allow": "始终允许",
	"Always deny": "始终拒绝",
	"New feature: computer use": "新功能：电脑操作",
	"Got it": "知道了",
	"Not now": "暂不",
	"Computer access lets the agent observe this app and send it input while the task runs. This decision is separate from tool approval.":
		"电脑操作允许代理在任务运行期间观察这个应用并向它发送输入；此决定与工具审批分开。",
	"Computer use can observe desktop apps and send input. You will be asked to approve each app before the agent accesses it; pressing Stop ends the run. In computer settings you can switch this feature off.":
		"电脑操作可以观察桌面应用并发送输入。代理访问每个应用前都会先征得你的同意；按「停止」会结束本轮运行。你可以在电脑设置中关闭此功能。",
	"common.commonYes": "是",
	"common.commonNo": "否",
	"common.commonOn": "开启",
	"common.commonOff": "关闭",
	"common.commonEnabled": "已启用",
	"common.commonDisabled": "已禁用",
	"common.commonSave": "保存",
	"common.commonCancel": "取消",
	"common.commonClose": "关闭",
	"common.commonLoading": "加载中…",
	"common.commonError": "错误",
	"common.commonWarning": "警告",
	"common.commonSuccess": "成功",
	"common.commonSearch": "搜索",
	"common.commonFilter": "筛选",
	"common.commonClear": "清除",
	"common.commonCopy": "复制",
	"common.commonPaste": "粘贴",

	// ── Values ──────────────────────────────────────────────
	"common.apply": "应用",

	"common.text": "（会话默认）",
	"common.text2": "（未设置）",
	"common.text3": "（当前）",
	"common.allEnabled": "全部启用",

	"common.oneTime": "逐一",

	"common.text4": "（无）",
	"common.unknown": "未知",
	"common.loaded": "已加载",
	"common.useAgentsBrowse": "使用 /agents 浏览",
	"common.useAgentsManage": "使用 /agents 管理",
	"common.tipUseHelp.info": "提示：使用 /help 查看所有命令",
	"(session default)": "（会话默认）",
	"(unset)": "（未设置）",
	"(current)": "（当前）",
	"all enabled": "全部启用",
	"one-at-a-time": "逐一",
	"(none)": "（无）",
	"Use /agents to browse": "使用 /agents 浏览",
	"Use /agents to manage": "使用 /agents 管理",
	"Tip: Use /help to see all commands": "提示：使用 /help 查看所有命令",
	"Reviewing {0}…": "正在审查 {0}…",
	"Reviewing {0} ({1})…": "正在审查 {0}（{1}）…",
	Review: "自动审查",
	"Review suggested deny": "审查建议拒绝",
	"low risk": "低风险",
	"medium risk": "中风险",
	"high risk": "高风险",
	"critical risk": "极高风险",
	"The risk review approved this action once.": "风险审查已单次放行此操作。",
	"The approval policy denied this action.": "审批策略拒绝了此操作。",
	"This kind of request is always yours to decide.": "此类请求始终需要由你决定。",
	"A hard safety rule denied this action.": "硬性安全规则已拦截此操作。",
	"This is a high-risk action without enough trusted user authorization.":
		"这是高风险操作，且缺少足够的可信用户授权。",
	"The action or its context is not completely known, so it needs your review.":
		"操作或其上下文信息不完整，需要由你确认。",
	"The target or destination of this action could not be confirmed, so it needs your review.":
		"无法确认此操作的目标或去向，需要由你确认。",
	"The evidence contains protected information that cannot be sent to the review model.":
		"上下文包含受保护信息，无法发送给审查模型。",
	"The action is too large for automatic review.": "操作内容过大，无法自动审查。",
	"No usable approval model is configured.": "未配置可用的审批模型。",
	"The approval model failed or did not finish its review.": "审批模型调用失败或未能完成审查。",
	"The approval model returned an invalid response.": "审批模型返回了无效响应。",
	"The automatic review timed out.": "自动审查已超时。",
	"The conversation changed during the review.": "审查期间对话内容已发生变化。",
	"The action evidence changed during the review.": "审查期间操作证据已发生变化。",
	"The approval was cancelled.": "审批已取消。",
	"The automatic review was withdrawn.": "自动审查已撤回。",
} as const;

/** Key union for the common domain (mirrors the peer-client locale split). */
export type CommonKey = keyof typeof common;
