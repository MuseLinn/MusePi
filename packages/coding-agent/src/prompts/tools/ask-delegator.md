Ask the delegating bot one blocking question about a delegation it handed you, and wait for its answer.

- **`workId`** — the delegation reference from your prompt header (`[Delegate w3-1a2b from Chief]`).
- **`question`** — self-contained; the delegator does not see this conversation.

Use only when you are genuinely blocked on something only the delegator knows (a missing input, a choice only they can make). The question and the answer are recorded on the work, visible via the delegator's `check_work`. One question per blockage; batch everything you need into it. The delegator usually answers with its `answer_work` tool, which lands here cleanly; a plain chat reply there also reaches you.
