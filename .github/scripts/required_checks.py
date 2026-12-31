#!/usr/bin/env python3
"""Fail unless every job feeding the `CI required` gate succeeded.

A heavy job may be skipped only when the `changes` gate reported that its
surface did not change: `check` and `docs_spec` always run, the rest are matched
to the surface that owns them. Any other skipped, failed or cancelled dependency
fails the gate, so a job that never ran cannot look like a pass to branch
protection.

The surface names must match `scripts/ci-change-surfaces.ts`, which decides them
from the changed paths; `scripts/ci-contract.test.ts` fails when a job here is
not wired into the workflow.
"""

from __future__ import annotations

import json
import os
import sys

# Job → the surface whose flag decides whether skipping it is legitimate.
SURFACE = {
    "rust_platform_check": "rust",
    # Merged validate+addon job: legitimately skipped only when none of its
    # surfaces changed.
    "native_addons_x64": ("native", "engine", "gui", "tui", "rust"),
    "native_addons_arm64": "native",
    "native_addons_musl_arm64": "native",
    "native_addons_musl": "native",
    "native_addons_win": "native",
    "native_addons": "native",
    "test_workspace": "engine",
    "test_client": "gui",
    "test_mobile": "mobile",
    "test_coding_agent_singleton": "engine",
    "test_ts_native": ("native", "tui"),
    "test_coding_agent_ui": "engine",
    "test_coding_agent_runtime": "engine",
    "test_coding_agent_native": "engine",
    "test_smoke": "engine",
    "test_desktop_smoke": "desktop_pet",
    "install_methods": "engine",
}


def surfaces_of(entry: dict[str, object]) -> frozenset[str]:
    """The surface flags the changes gate reported for this run."""
    outputs = entry.get("outputs") or {}
    if not isinstance(outputs, dict):
        return frozenset()
    return frozenset(key for key, value in outputs.items() if str(value) == "true")


def failures(needs: dict[str, dict[str, object]]) -> list[tuple[str, object]]:
    bad: list[tuple[str, object]] = []
    changes = needs.get("changes", {})
    if changes.get("result") != "success":
        bad.append(("changes", changes.get("result")))
        return bad

    # `code` is reported alongside the surfaces: a docs-only push sets it false
    # and every surface false, which is the one case where every heavy job is
    # legitimately skipped.
    outputs = changes.get("outputs") or {}
    changed_surfaces = surfaces_of(changes)
    code_changed = str(outputs.get("code")) == "true" if isinstance(outputs, dict) else False
    for job, entry in needs.items():
        if job == "changes":
            continue
        result = entry.get("result")
        if result == "success":
            continue
        if result == "skipped" and job in SURFACE:
            wanted = SURFACE[job]
            wanted = (wanted,) if isinstance(wanted, str) else wanted
            if not code_changed or not any(name in changed_surfaces for name in wanted):
                continue
        bad.append((job, result))
    return bad


def main() -> int:
    needs = json.loads(os.environ["NEEDS"])
    bad = failures(needs)
    if bad:
        for job, result in bad:
            print(f"::error title=CI required::{job}: {result}")
        return 1
    print("required checks passed")
    return 0


if __name__ == "__main__":
    sys.exit(main())