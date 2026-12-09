/**
 * MusePi's domain events, declared on the Cordis bus.
 *
 * dsh's plugins subscribe with `ctx.on('session/created', …)` because the harness puts its
 * domain events on the same `Events` interface Cordis dispatches. MusePi already dispatches its
 * lifecycle events through the Cordis bus (`runner.#serial` / `#parallel` call `bus.serial` /
 * `bus.parallel`), but the names were typed only on the façade's `ExtensionAPI.on` overloads.
 * That is why a plugin holding the real `Context` could not subscribe: `ctx.on('session_start',
 * …)` failed with "not assignable to keyof Events".
 *
 * This module closes that gap without changing dispatch: each entry names the payload the
 * event already carries and the extension context the runner already passes as the second
 * argument, so a listener written against `ExtensionAPI.on` receives exactly the same values
 * through `Context.on`.
 *
 * Keep this list equal to the events the runner dispatches (`EVENT_DISPATCH` plus the
 * pre-events). A missing entry is a plugin that cannot subscribe; an entry with the wrong
 * payload is a listener reading the wrong fields.
 */

import type {
	AfterProviderResponseEvent,
	AgentEndEvent,
	AgentStartEvent,
	AutoCompactionEndEvent,
	AutoCompactionStartEvent,
	AutoRetryEndEvent,
	AutoRetryStartEvent,
	BeforeAgentStartEvent,
	BeforeProviderRequestEvent,
	CacheWarmingDecisionEvent,
	ContextEvent,
	CredentialDisabledEvent,
	ExtensionContext,
	InputEvent,
	McpNotificationEvent,
	MessageEndEvent,
	MessageStartEvent,
	MessageUpdateEvent,
	ResourcesDiscoverEvent,
	RetryFallbackAppliedEvent,
	RetryFallbackSucceededEvent,
	SessionBeforeBranchEvent,
	SessionBeforeCompactEvent,
	SessionBeforeSwitchEvent,
	SessionBeforeTreeEvent,
	SessionBranchEvent,
	SessionCompactEvent,
	SessionCompactingEvent,
	SessionShutdownEvent,
	SessionStartEvent,
	SessionStopEvent,
	SessionSwitchEvent,
	SessionTreeEvent,
	TodoReminderEvent,
	ToolApprovalRequestedEvent,
	ToolApprovalResolvedEvent,
	ToolCallEvent,
	ToolExecutionEndEvent,
	ToolExecutionStartEvent,
	ToolExecutionUpdateEvent,
	ToolResultEvent,
	TtsrTriggeredEvent,
	TurnEndEvent,
	TurnStartEvent,
	UserBashEvent,
	UserPythonEvent,
} from "../extensions/types";
import type { GoalUpdatedEvent } from "../shared-events";

declare module "@deepseek-ai/cordis" {
	interface Events {
		resources_discover(event: ResourcesDiscoverEvent, ctx: ExtensionContext): unknown;
		session_start(event: SessionStartEvent, ctx: ExtensionContext): unknown;
		session_shutdown(event: SessionShutdownEvent, ctx: ExtensionContext): unknown;
		session_before_switch(event: SessionBeforeSwitchEvent, ctx: ExtensionContext): unknown;
		session_switch(event: SessionSwitchEvent, ctx: ExtensionContext): unknown;
		session_before_branch(event: SessionBeforeBranchEvent, ctx: ExtensionContext): unknown;
		session_branch(event: SessionBranchEvent, ctx: ExtensionContext): unknown;
		session_before_compact(event: SessionBeforeCompactEvent, ctx: ExtensionContext): unknown;
		"session.compacting"(event: SessionCompactingEvent, ctx: ExtensionContext): unknown;
		cache_warming_decision(event: CacheWarmingDecisionEvent, ctx: ExtensionContext): unknown;
		session_compact(event: SessionCompactEvent, ctx: ExtensionContext): unknown;
		session_stop(event: SessionStopEvent, ctx: ExtensionContext): unknown;
		session_before_tree(event: SessionBeforeTreeEvent, ctx: ExtensionContext): unknown;
		session_tree(event: SessionTreeEvent, ctx: ExtensionContext): unknown;
		goal_updated(event: GoalUpdatedEvent, ctx: ExtensionContext): unknown;
		agent_start(event: AgentStartEvent, ctx: ExtensionContext): unknown;
		agent_end(event: AgentEndEvent, ctx: ExtensionContext): unknown;
		before_agent_start(event: BeforeAgentStartEvent, ctx: ExtensionContext): unknown;
		before_provider_request(event: BeforeProviderRequestEvent, ctx: ExtensionContext): unknown;
		after_provider_response(event: AfterProviderResponseEvent, ctx: ExtensionContext): unknown;
		context(event: ContextEvent, ctx: ExtensionContext): unknown;
		input(event: InputEvent, ctx: ExtensionContext): unknown;
		message_start(event: MessageStartEvent, ctx: ExtensionContext): unknown;
		message_update(event: MessageUpdateEvent, ctx: ExtensionContext): unknown;
		message_end(event: MessageEndEvent, ctx: ExtensionContext): unknown;
		turn_start(event: TurnStartEvent, ctx: ExtensionContext): unknown;
		turn_end(event: TurnEndEvent, ctx: ExtensionContext): unknown;
		tool_execution_start(event: ToolExecutionStartEvent, ctx: ExtensionContext): unknown;
		tool_execution_update(event: ToolExecutionUpdateEvent, ctx: ExtensionContext): unknown;
		tool_execution_end(event: ToolExecutionEndEvent, ctx: ExtensionContext): unknown;
		tool_call(event: ToolCallEvent, ctx: ExtensionContext): unknown;
		tool_result(event: ToolResultEvent, ctx: ExtensionContext): unknown;
		tool_approval_requested(event: ToolApprovalRequestedEvent, ctx: ExtensionContext): unknown;
		tool_approval_resolved(event: ToolApprovalResolvedEvent, ctx: ExtensionContext): unknown;
		auto_compaction_start(event: AutoCompactionStartEvent, ctx: ExtensionContext): unknown;
		auto_compaction_end(event: AutoCompactionEndEvent, ctx: ExtensionContext): unknown;
		auto_retry_start(event: AutoRetryStartEvent, ctx: ExtensionContext): unknown;
		auto_retry_end(event: AutoRetryEndEvent, ctx: ExtensionContext): unknown;
		retry_fallback_applied(event: RetryFallbackAppliedEvent, ctx: ExtensionContext): unknown;
		retry_fallback_succeeded(event: RetryFallbackSucceededEvent, ctx: ExtensionContext): unknown;
		ttsr_triggered(event: TtsrTriggeredEvent, ctx: ExtensionContext): unknown;
		todo_reminder(event: TodoReminderEvent, ctx: ExtensionContext): unknown;
		credential_disabled(event: CredentialDisabledEvent, ctx: ExtensionContext): unknown;
		mcp_notification(event: McpNotificationEvent, ctx: ExtensionContext): unknown;
		user_bash(event: UserBashEvent, ctx: ExtensionContext): unknown;
		user_python(event: UserPythonEvent, ctx: ExtensionContext): unknown;
	}
}
