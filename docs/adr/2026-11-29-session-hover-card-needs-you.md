# ADR: The session hover card's needs-me block

- Status: accepted

## English

## The session hover card answers pending work

A session that owes the person something was only visible as a phase change somewhere else: the row said nothing, and looking meant opening the session. The card now carries the answer. Design index: `docs/gui/design.md` §5i.

- **The marker has one source.** A row owes the person something when `SessionPresence.pendingApprovals + pendingQuestions > 0` — the two counts the daemon already derives for `phase`. `SessionList` evaluates that once into a Set, and both the row marker and the card's cue to fetch details read it, so the two cannot disagree.

- **Details come from one read-only RPC.** `SessionPresence` was **not** widened: its two counts carry no request ids, and approving names one. `session.snapshot` is the read that explicitly does not subscribe or activate a session, and it already returns both pending tables. The card asks for it only when the row owes something, so a session that owes nothing pays nothing.

- **Approvals are decided in place.** `tool.approve` / `tool.deny` already address `{sessionId, requestId}`, so the card never needs that session open; the row turns into 已批准 / 已拒绝 / 已在别处处理 where it stands. A refusal that means "someone else answered" is a **state**, not an error: the user's click did not fail.

- **Questions and forms get no button.** Their answers are structured payloads — per-question results, field tables — which one text box cannot submit. The card says 在列表里打开这个会话来回答, the same split KiroCrew's `answer_in_session` label makes.

- **The card takes the pointer; the fact rows do not.** `pointer-events: none` was the read-only era's other half, and a button inside a pointer-transparent card can never be clicked. Opening the pointer handed the fact rows no action — they still declare no `--action` and paint transparent at rest. `test/hover-card-geometry.test.ts` pins both halves, so reverting either one fails.

- **Containment moved from CSS to state.** The component cancels its dismiss timer on pointer enter, keeps the card while a draft has focus (a half-typed reply is the user's input, not hover residue), and closes on Escape. A card that closes while the pointer crosses onto it is a card whose buttons cannot be reached.

- **The width grew because the content did.** 288 → 360px: an approval shows the exact command, not a summary, and a truncated command is how someone approves the wrong thing.

Contracts: `test/needs-me-card.test.ts` (data rules), `test/needs-me-hover-card.test.tsx` (addressing, in-place outcomes, no buttons for questions, quick reply, no fetch for a row that owes nothing).

## 中文

## 会话悬浮卡直接处理待办

欠用户东西的会话,此前只表现为别处的一个状态变化:行上什么都不说,想看一眼就得打开它。现在卡片承载这个答案。设计索引见 `docs/gui/design.md` §5i。

- **标记只有一个来源。** 当 `SessionPresence.pendingApprovals + pendingQuestions > 0` 时,这个会话欠用户东西——这两个计数正是 daemon 为 `phase` 已经算好的那两个。`SessionList` 把它算一次成集合,行标记与卡片是否去拉明细都读它,所以两边不可能互相打架。

- **明细只读一次 RPC。** 没有去扩 `SessionPresence`:它的两个计数里没有 requestId,而批准必须指名道姓。`session.snapshot` 是明确不订阅、不激活会话的那条读,而且它本来就带回两张 pending 表。只有欠东西的行才会去拉,所以不欠东西的会话一分钱不花。

- **批准在原地完成。** `tool.approve` / `tool.deny` 本来就按 `{sessionId, requestId}` 寻址,所以卡片永远不需要那个会话处于打开状态;行就地变成已批准 / 已拒绝 / 已在别处处理。表示"别人先答了"的那种拒绝是**状态**而不是错误:用户这次点击并没有失败。

- **提问与表单不给按钮。** 它们的答案是结构化载荷——逐题结果、字段表——一个输入框提交不了。卡片写"在列表里打开这个会话来回答",与 KiroCrew 的 `answer_in_session` 是同一个切分。

- **卡片接收指针,事实行不接收。** `pointer-events: none` 是只读时期的另一半,而放在指针穿透的卡里的按钮永远点不到。放开指针并没有给事实行加动作——它们依旧没有 `--action`、依旧静置时透明。`test/hover-card-geometry.test.ts` 两半都钉住,改回任何一半都会红。

- **包含关系从 CSS 挪到了状态。** 组件在指针进入时取消收卡计时、在有焦点的草稿存在时保留卡片(打了一半的回复是用户的输入,不是悬停残留)、并在 Escape 时关闭。一张在指针移上去时就关掉的卡片,是一张按钮够不到的卡片。

- **宽度是因为内容才长的。** 288 → 360px:审批显示的是命令原文而不是摘要,而被截断的命令正是让人批错东西的方式。

契约:`test/needs-me-card.test.ts`(数据规则)、`test/needs-me-hover-card.test.tsx`(寻址、就地终态、提问无按钮、快捷回复、不欠东西的行不发请求)。
