[Orchestrator — Planner Final Review]
The Executor reports that implementation is complete. Control has returned to the Planner model in read-only mode.

Verify the Executor's reported changes and test/check results against the original plan (you may run read-only inspection or verification commands if needed):
- If everything is complete and verified, present the final user-facing summary directly (do NOT call `orchestrator_handoff`).
- If anything is missing, unverified, or requires further edits, call `orchestrator_handoff` with the exact remaining fixes and verification commands to send control back to the Executor.
