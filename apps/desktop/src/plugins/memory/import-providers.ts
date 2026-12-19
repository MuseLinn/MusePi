/**
 * Copy-ready prompts for importing memories from other AI assistants.
 * The Gemini prompt and the generic/Grok prompt are preserved verbatim from
 * the W575 brief; ChatGPT and Claude reuse the generic prompt.
 */
export type MemoryImportProviderId = "gemini" | "grok" | "chatgpt" | "claude";

export interface MemoryImportProviderOption {
	id: MemoryImportProviderId;
	label: string;
	prompt: string;
}

export const GEMINI_MEMORY_IMPORT_PROMPT = `帮我把一个 AI 助理中的上下文导入到另一个 AI 助理。你的任务是回顾我们过往的对话，总结你对我的了解。

在输出中，请避免使用第一人称代词（我、我的）和第二人称代词（你、你的）。请改用“用户”或使用中性词语来指代你从过往对话了解到的人。

尽可能保留用户的原话，尤其是指令和偏好方面的内容。

类别（按此顺序输出）：
1. 人口统计信息：常用名字、职业、教育程度和常住地。
2. 兴趣和偏好：持续积极的投入（不只是拥有某个物品或单次购买）。
3. 关系：已确认的长期关系。
4. 标注日期的事件、项目和计划：近期重要活动的记录。
5. 指令：我明确要求你今后遵循的规则，包括“必须做到的事项”“绝对禁止的事项”以及行为纠正。仅包含存储的记忆中的规则，不包含对话中的规则。

格式：
将内容按照上述类别分段，并标出对应类别。尽量引用我在提示中输入过的原话，以此作为每个条目的证据。按照以下格式构建每个条目：
* 用户的名字是<name>。
    * 证据：用户说“叫我<name>”。日期：[YYYY-MM-DD]。

输出：
- 仅输出要求提供的信息。不得包含任何对话填充语、介绍性文字或结束语。

最后补全句子“导入来源：<name>”，其中 name 应替换为 ChatGPT、Claude、Grok 等。回答必须以这句话结束。`;

export const GENERIC_MEMORY_IMPORT_PROMPT = `Export all of my stored memories and any context you've learned about me from past conversations. Preserve my words verbatim where possible, especially for instructions and preferences.

## Categories (output in this order):

1. **Instructions**: Rules I've explicitly asked you to follow going forward — tone, format, style, "always do X", "never do Y", and corrections to your behavior. Only include rules from stored memories, not from conversations.

2. **Identity**: Name, age, location, education, family, relationships, languages, and personal interests.

3. **Career**: Current and past roles, companies, and general skill areas.

4. **Projects**: Projects I meaningfully built or committed to. Ideally ONE entry per project. Include what it does, current status, and any key decisions. Use the project name or a short descriptor as the first words of the entry.

5. **Preferences**: Opinions, tastes, and working-style preferences that apply broadly.

## Format:

Use section headers for each category. Within each category, list one entry per line, sorted by oldest date first. Format each line as:

[YYYY-MM-DD] - Entry content here.

If no date is known, use [unknown] instead.

## Output:
- Wrap the entire export in a single code block for easy copying.
- After the code block, state whether this is the complete set or if more remain.`;

export const MEMORY_IMPORT_PROVIDERS: readonly MemoryImportProviderOption[] = [
	{ id: "gemini", label: "Gemini", prompt: GEMINI_MEMORY_IMPORT_PROMPT },
	{ id: "grok", label: "Grok Bot", prompt: GENERIC_MEMORY_IMPORT_PROMPT },
	{ id: "chatgpt", label: "ChatGPT", prompt: GENERIC_MEMORY_IMPORT_PROMPT },
	{ id: "claude", label: "Claude", prompt: GENERIC_MEMORY_IMPORT_PROMPT },
];

export const MEMORY_IMPORT_MAX_TEXT_CHARS = 100_000;

export function memoryImportProvider(id: MemoryImportProviderId): MemoryImportProviderOption {
	return MEMORY_IMPORT_PROVIDERS.find(provider => provider.id === id) ?? MEMORY_IMPORT_PROVIDERS[0]!;
}
