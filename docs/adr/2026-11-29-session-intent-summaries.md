# ADR: Session intent summaries

- Status: accepted

## English

## Session intent summaries

A session browses as a list, but the only way to know what one is *for* was to open it and reread the transcript. Intent summaries close that: after a turn ends one background pass reads the session and records what the person is pursuing, what is now true, and what is still open. The sidebar hover card's 概要 line reads it (see `docs/gui-design.md` §5i).

- **An intent is a goal, not a message.** `prompts/system/session-summary.md` asks the model to segment the conversation by what the person was trying to achieve. One session with a pivot has several, and an intent may sit entirely inside another's span. `ranges` is a **list** of `[firstTurn, lastTurn]` pairs for exactly that reason: an intent can go dormant and resume, and forcing the spans apart would misdescribe the session. The turns referenced are **user** turns, which is why `summary-transcript.ts` numbers user rows and leaves assistant rows unnumbered — two coordinate systems would make every quoted range ambiguous.

- **`status` and `verified` are two axes, and their disagreement is the point.** `status` is about the work (active / completed / abandoned); `verified` is about the result (was the outcome ever actually confirmed). Work whose discussion ended while the goal was never reached — merged but never run, diagnosed but never fixed — is exactly what a person forgets, so `completed` + `verified: false` must be expressible, and the prompt says to prefer that over a tidy story.

- **Nine traps are in the prompt because each produced a confidently wrong summary.** An automation row is not the person; a resend is not insistence; a later message can retract an earlier one; an offer is mostly declined; a merged change is not a verified one; a question is not a work order; facts go stale inside one session; a compaction is not a topic boundary; and the session title covers only its beginning. These are not hypothetical — they are the shapes that read as correct while being wrong.

- **One pass, gated, never on the critical path.** `summaryGate` returns a *reason* rather than a boolean, because a job that silently declines and a job that is broken look identical in a log. The gates: disabled; already in flight (two triggers must not both spend); still streaming (a mid-turn snapshot cached as the whole session); fewer than three user turns (no intent structure to look for, so paying a call to discover that is the waste); and five turns since the last mark. A pass the person explicitly asks for lifts **only** the cadence gate — not "still streaming" and not "too few turns", because neither of those is about spending consent.

- **The cache can prove its own freshness.** It lives in a sidecar beside the journal (`<sessionId>.summary.json`), never inside the transcript: a summary is not something either side said, and writing it there would surface it in export, search, branch and compaction. It stores the transcript's signature (mtime + size), and the write re-checks that signature — an append landing during the model call makes the payload stale, so the write is refused and the next pass retries. The signature is captured **before** generation for the same reason: captured after, a message arriving in between would pair old records with a new signature and store an incomplete summary that the cache then serves as current.

- **Nothing overwrites a good summary with a worse one.** An unparseable reply, a provider error and a model that returns nothing all leave the previous cache in place. `extractSummaryJson` refuses to guess when two different payload-shaped objects appear in one reply, because the cost of a wrong summary is higher than the cost of a missing one: it walks balanced braces, skips braces inside JSON strings, and requires an `intents` array, so a `{placeholder}` in the surrounding prose cannot steer it. A stale summary reads as `null` rather than its old value — an out-of-date recap presented as current state is worse than no recap.

- **The card chooses between two sources; it never stitches them.** `recapFromSummary` takes the newest non-abandoned intent's title plus its progress; only when no summary exists does `recapSentence` fold the last assistant reply into a preview. Half a summary beside half a reply reads as a fault. This is KiroCrew's `pickRecap` priority exactly, which is why the subsystem replaced a data source without moving the card.

- **The summary does not share the title's model chain, and that is deliberate.** Every background job in this repo picks its own role chain by what it needs (`title-generator.ts` uses `tiny → commit → smol`; the auto-thinking classifier `tiny → smol`; edit auto-repair `smol`), so "share one config with titles" would put opposite requirements on one setting: a title extracts a few words, a summary reads a whole transcript and segments it, where a small model invents confidently. The chain here is therefore `smol → tiny → the session model`, and `session.summary.model` overrides it with a role alias or `provider/id`. `sideChannelModel` was the wrong first choice: it is the follow-the-session side channel for `/btw` and prompt enhance, not a fit for a background extraction task. An override that resolves to nothing falls through to the role chain with a warning rather than silently following the session model, because silence would make a mistyped config look like "summaries are just expensive".

- **Both settings are reachable from Settings → Tasks.** The on/off switch needs no custom row: the schema renderer already draws every boolean in that tab as a toggle, and the key carries `ui.tab: "tasks"`. The model choice does need one — its options are the role table plus the live catalog, which `settingsControl` can only fall back to a free-text box for. That picker was extracted into `ModelPickerRow` on its second use (the subagent model was the first), keeping three rules the subagent row had established: the empty option is named by the caller because "follow the default" means a different chain per setting, a stored selector the lists no longer offer stays selectable so the row never reports a choice the user did not make, and a refused write rolls back with its reason rather than appearing saved. The component also covers the segmented form `GuiSelect` uses at exactly two options, so a two-choice row is still usable.

- **The prompt is the model-facing half of the contract.** Changing the payload shape means changing `normalizeSummaryPayload`, the schema in `packages/sdk/src/methods/session.ts` and the prompt together; the prompt names its own failure modes and is checked by `scripts/check-tool-prompts.ts`.

Contracts: `packages/coding-agent/test/session-summary.test.ts` (payload normalization, JSON extraction, gates, staleness, transcript rendering) and `summary-sidecar.test.ts` (the write guard, and that a broken cache never becomes an error).

## 中文

## 会话意图摘要

会话是以列表形态浏览的，但要弄清某一个会话**是干什么的**，此前只有打开它重读转录一条路。意图摘要补上这一步：轮次结束后一趟后台读一遍会话，记下这个人正在追什么、现在实际为真的是什么、还有什么没关掉。侧栏悬浮卡的「概要」行读的就是它（见 `docs/gui-design.md` §5i）。

- **意图是一件事，不是一条消息。** `prompts/system/session-summary.md` 要求模型按"这个人想达成什么"切分对话。有转折的会话会有好几个意图，而且一个意图可以整个落在另一个的跨度里。`ranges` 是 `[首轮, 末轮]` 的**列表**，正是为此：一个意图可以休眠后再续上，把跨度强行拆开就是把会话描述错了。引用的轮次是**用户**轮次，所以 `summary-transcript.ts` 给用户发言编号、给助手行不编号——两套坐标系会让每一个被引用的区间都变得有歧义。

- **`status` 与 `verified` 是两条轴，它们不一致的时候恰恰最有价值。** `status` 说的是工作（进行 / 完成 / 放弃）；`verified` 说的是结果（成果到底有没有被确认过）。讨论结束了但目标从没达成——合并了没跑过、诊断了没修好——正是人会忘掉的那部分，所以 `completed` + `verified: false` 必须能被表达，提示词也明确要求优先给这件事而不是给一个圆满的故事。

- **提示词里九条 trap，每一条都曾经产出过一份自信的错误摘要。** 自动化发的行不是这个人；重发不是坚持；后面一条消息可以撤回前面一条；给出的选项多数是被拒绝的；合并了不等于验证过；提问不是工作指令；同一会话内的事实会过时；压缩不是话题边界；会话标题只覆盖开头。这些都不是假想——它们是"读起来正确、实际是错的"的那些形状。

- **一趟生成，过闸门，永不在关键路径上。** `summaryGate` 返回**原因**而不是布尔，因为一个悄悄不跑的任务和一个坏掉的任务在日志里长得一模一样。闸门：功能关闭；已有一趟在跑（两次触发不该都花钱）；仍在流式输出（中途快照会被缓存成整轮）；用户发言不足三轮（没有意图结构可找，花一次调用去发现这件事才是浪费）；以及距上次标记未满五轮。用户点名要的那一趟**只**放宽冷却——不放宽"仍在流式输出"和"轮次太少"，因为这两条防的不是花钱的同意。

- **缓存能自证新鲜。** 它落在 journal 旁边的 sidecar（`<sessionId>.summary.json`），绝不写进转录：摘要不是任何一方说过的话，写进去会漏到导出、搜索、分支与压缩里。它存转录的签名（mtime + size），写入时会再比一次——模型调用期间落进来的一次追加会让载荷过期，于是拒绝写入，由下一趟重试。签名必须**先于**生成获取，理由相同：反过来取的话，两者之间到达的一条消息会让旧记录配上新签名，存下一份不完整、却被缓存当成最新的摘要。

- **绝不拿更差的摘要覆盖更好的。** 回复解析不出来、provider 报错、模型什么都没返回，三种情况都保留上一份缓存。`extractSummaryJson` 在一条回复里出现两个不同的合格对象时拒绝猜测，因为一份错的摘要代价高于一份没有的：它沿配平的花括号走、跳过 JSON 字符串内部的括号、并要求带 `intents` 数组，所以周围散文里的 `{占位符}` 带不偏它。过期摘要读作 `null` 而不是它的旧值——把过时的概要当成当前状态展示，比没有概要更糟。

- **卡片在两条来源之间**选择**，从不拼接。** `recapFromSummary` 取最近一个未放弃意图的标题加上它的 progress；只有在没有摘要时，`recapSentence` 才把最后一条助手回复折成预览。半摘要半回复读起来像故障。这正是 KiroCrew `pickRecap` 的优先级，也是这个子系统替换了数据源却没有挪动卡片的原因。

- **摘要不与标题共用模型链，这是刻意的。** 这个仓库里每个后台任务都按自己的需要挑角色链（`title-generator.ts` 是 `tiny → commit → smol`；自动思考分类是 `tiny → smol`；编辑自动修复是 `smol`），所以"与标题共用一个配置"会把相反的要求压到同一项设置上：标题是抽取几个词，摘要是读整段转录再切分意图，小模型会自信地编。这里的链于是是 `smol → tiny → 会话模型`，并由 `session.summary.model` 用角色别名或 `provider/id` 覆盖。`sideChannelModel` 是错误的第一选择：那是 `/btw` 与 prompt enhance 的"跟随会话"侧信道，不适合一个后台抽取任务。解析不出来的覆盖值会带着告警落回角色链，而不是静默沿用会话模型——沉默会让一个填错的配置看起来像"摘要本来就这么贵"。

- **两项设置都在「设置 → 任务与子智能体」可达。** 开关不需要自定义行：schema 渲染器已经把那个 tab 里所有布尔项画成开关，而这个 key 带着 `ui.tab: "tasks"`。模型选择需要——它的选项是角色表加上运行期 catalog，`settingsControl` 只能退化成自由文本框。这个选择器在**第二次**出现时提取成了 `ModelPickerRow`（子代理模型是第一次），继承子代理那行立下的三条规则：空值选项的文案由调用方给（"跟随默认"在每个设置里表示不同的链）、两张表都不再提供的已存值保持可选（否则这一行会报一个用户没做过的选择）、写入被拒时回滚并显示原因（而不是看起来已保存）。组件同时覆盖 `GuiSelect` 在恰好两个选项时的分段形态，所以两个选项的行也依然可用。

- **提示词是契约里面向模型的那一半。** 改载荷形状就要同时改 `normalizeSummaryPayload`、`packages/sdk/src/methods/session.ts` 里的 schema 和提示词；提示词自己声明失败模式，并由 `scripts/check-tool-prompts.ts` 检查。

契约：`packages/coding-agent/test/session-summary.test.ts`（载荷归整、JSON 提取、闸门、过期判定、转录渲染）与 `summary-sidecar.test.ts`（写入守卫，以及损坏的缓存永远不会变成错误）。
