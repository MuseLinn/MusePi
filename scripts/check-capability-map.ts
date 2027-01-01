#!/usr/bin/env bun
/**
 * Anti-drift capability map check.
 *
 * Verifies that:
 * 1. Every `BUILTIN_TOOL_NAMES` entry has a matching factory in `BUILTIN_TOOLS` (and vice versa).
 * 2. Every `HIDDEN_TOOL_NAMES` entry has a matching factory in `HIDDEN_TOOLS` (and vice versa).
 * 3. Every `BOT_DENIED_TOOL_NAMES` entry belongs to the known built-in/hidden vocabulary.
 * 4. Built-in slash command names and aliases have no collisions.
 * 5. Prints live User-side and Model-side capability counts for auditing.
 */
import { BOT_DENIED_TOOL_NAMES, BOT_HELPER_DENIED_TOOL_NAMES } from "../packages/coding-agent/src/bots/lane-policy";
import { BUILTIN_SLASH_COMMAND_DEFS } from "../packages/coding-agent/src/slash-commands/builtin-registry";
import {
	BOT_TOOL_NAMES,
	BUILTIN_TOOL_NAMES,
	HIDDEN_TOOL_NAMES,
	KNOWN_BUILTIN_TOOL_NAMES,
	PLUGIN_TOOL_NAMES,
} from "../packages/coding-agent/src/tools/builtin-names";
import { BUILTIN_TOOLS, HIDDEN_TOOLS } from "../packages/coding-agent/src/tools/index";

const errors: string[] = [];

const builtinNameSet = new Set<string>(BUILTIN_TOOL_NAMES);
const builtinFactoryKeys = Object.keys(BUILTIN_TOOLS);
const builtinFactorySet = new Set<string>(builtinFactoryKeys);

for (const name of builtinNameSet) {
	if (!builtinFactorySet.has(name)) {
		errors.push(`BUILTIN_TOOL_NAMES entry "${name}" is missing a factory in BUILTIN_TOOLS.`);
	}
}
for (const key of builtinFactorySet) {
	if (!builtinNameSet.has(key)) {
		errors.push(`BUILTIN_TOOLS factory "${key}" is missing from BUILTIN_TOOL_NAMES.`);
	}
}

const hiddenNameSet = new Set<string>(HIDDEN_TOOL_NAMES);
const hiddenFactorySet = new Set<string>(Object.keys(HIDDEN_TOOLS));
for (const name of hiddenNameSet) {
	if (!hiddenFactorySet.has(name)) {
		errors.push(`HIDDEN_TOOL_NAMES entry "${name}" is missing a factory in HIDDEN_TOOLS.`);
	}
}
for (const key of hiddenFactorySet) {
	if (!hiddenNameSet.has(key)) {
		errors.push(`HIDDEN_TOOLS factory "${key}" is missing from HIDDEN_TOOL_NAMES.`);
	}
}

const fullVocab = new Set<string>([...KNOWN_BUILTIN_TOOL_NAMES, ...HIDDEN_TOOL_NAMES]);
for (const name of BOT_DENIED_TOOL_NAMES) {
	if (!fullVocab.has(name)) {
		errors.push(`BOT_DENIED_TOOL_NAMES entry "${name}" is not in KNOWN_BUILTIN_TOOL_NAMES or HIDDEN_TOOL_NAMES.`);
	}
}
for (const name of BOT_HELPER_DENIED_TOOL_NAMES) {
	if (!fullVocab.has(name)) {
		errors.push(
			`BOT_HELPER_DENIED_TOOL_NAMES entry "${name}" is not in KNOWN_BUILTIN_TOOL_NAMES or HIDDEN_TOOL_NAMES.`,
		);
	}
}

const seenSlash = new Map<string, string>();
for (const cmd of BUILTIN_SLASH_COMMAND_DEFS) {
	const existing = seenSlash.get(cmd.name);
	if (existing) {
		errors.push(`Slash command "/${cmd.name}" collides with "${existing}".`);
	}
	seenSlash.set(cmd.name, `/${cmd.name}`);
	for (const alias of cmd.aliases ?? []) {
		const aliasOwner = seenSlash.get(alias);
		if (aliasOwner) {
			errors.push(`Slash command alias "/${alias}" (on /${cmd.name}) collides with "${aliasOwner}".`);
		}
		seenSlash.set(alias, `/${cmd.name} (alias)`);
	}
}

const REQUIRED_L3_ORCHESTRATION_MODES = ["run-workflow", "boost", "swarm", "teamwork"] as const;
for (const modeName of REQUIRED_L3_ORCHESTRATION_MODES) {
	if (!seenSlash.has(modeName)) {
		errors.push(`Required L3 orchestration slash command "/${modeName}" is missing from BUILTIN_SLASH_COMMAND_DEFS.`);
	}
}

console.log(
	[
		"MusePi Capability Map Check",
		`  Model-side tools: ${BUILTIN_TOOL_NAMES.length} built-in, ${PLUGIN_TOOL_NAMES.length} plugin, ${BOT_TOOL_NAMES.length} bot-lane, ${HIDDEN_TOOL_NAMES.length} hidden`,
		`  Bot lane denials: ${BOT_DENIED_TOOL_NAMES.length} session-level, ${BOT_HELPER_DENIED_TOOL_NAMES.length} helper-level`,
		`  User-side slash commands: ${BUILTIN_SLASH_COMMAND_DEFS.length} commands (${seenSlash.size} total names+aliases)`,
	].join("\n"),
);

if (errors.length > 0) {
	console.error("\nCapability map drift detected:");
	for (const err of errors) {
		console.error(`  - ${err}`);
	}
	process.exit(1);
}

console.log("OK: capability registries are consistent.");
