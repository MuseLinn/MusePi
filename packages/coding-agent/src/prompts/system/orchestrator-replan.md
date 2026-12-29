[Orchestrator — Return to Planner for Re-plan]
Control has returned to the Planner model in read-only mode.

Inspect what the Executor already accomplished (and any new user request or checkpoint finding), diagnose the blocker or drift, and either:
1. Summarize and finish directly (do NOT call `orchestrator_handoff`) if all goals are complete and verified, or
2. Call `orchestrator_handoff` with a revised plan covering the remaining steps, verification commands, and updated `replan_if` conditions to resume execution.
