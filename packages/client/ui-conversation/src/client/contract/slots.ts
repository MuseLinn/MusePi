import { defineSlot } from "@musepi/client-ui-slots";

// Composer/input slot contracts moved to @musepi/client-ui-composer at
// dsh package granularity; re-exported here so existing imports keep
// working (new code imports the composer package directly).
export * from "@musepi/client-ui-composer/client";

/** Welcome (hero) slots. */
export const HERO_FRAME_SLOT = defineSlot("conversation.hero.frame");
export const HERO_BRAND_MARK_SLOT = defineSlot("conversation.hero.brand.mark");
export const HERO_WORKSPACE_SLOT = defineSlot("conversation.hero.workspace");
export const HERO_AGENT_PRESET_SLOT = defineSlot("conversation.hero.agentPreset");
export const HERO_OPTIONS_SLOT = defineSlot("conversation.hero.options");

/** One chat-node slot, dispatched by node kind. */
export const CONVERSATION_CHAT_NODE_SLOT = defineSlot("conversation.chat.node");

/** Session-info card sections (`chat.session-info.<id>`). */
export const SESSION_INFO_SLOT_PREFIX = "chat.session-info.";
export const SESSION_INFO_SLOT = `${SESSION_INFO_SLOT_PREFIX}plugins`;
export const SESSION_INFO_AGENTS_SLOT = `${SESSION_INFO_SLOT_PREFIX}agents`;
