---
title: computer_handoff
status: living
summary: Hand a computer step to the person and park here until they hand back. Use it only when the step genuinely needs a human — sign-in, a physical device, a judgeme
scope:
  - packages/coding-agent/src/tools/computer-handoff.ts
---

# computer_handoff

> Hand a computer step to the person and park here until they hand back. Use it only when the step genuinely needs a human — sign-in, a physical device, a judgeme

## Source

- Model-facing prompt: `packages/coding-agent/src/prompts/tools/computer-handoff.md`

## Behavior

Hand a computer step to the person and park here until they hand back. Use it only when the step genuinely needs a human — sign-in, a physical device, a judgement call on screen — not for anything you can do yourself. Say exactly what to do in `reason`. While parked you do nothing; the person acts in the computer pane and hands back (or declines/times out, which resumes you with the plain fact the step was not done — re-plan around that, never pretend it happened).
